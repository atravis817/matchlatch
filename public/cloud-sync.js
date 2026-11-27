// MATCHLATCH authenticated, owner-scoped cloud sync.
// Every write uses the logged-in user's own Supabase session and table/storage RLS.
// Saved state is per-record; a deletion is a tombstone so other devices don't resurrect it.
export function createCloudSync(supabase, hooks) {
  const lifecycle=window.MatchlatchCheckoutModel;
  if(!lifecycle?.sanitizeState)throw Error("Source lifecycle unavailable");
  const BUCKET="matchlatch-inspirations";
  const KINDS=["inspirations","looks","favorites","cart","purchases","collections"];
  const OPAQUE_LOOK_FIELDS=["styleNotes","historicalStyleNotes","derivedImage","derivedImages","generatedImage","productImage","merchantSnapshot"];
  const VALID_PROFILE_STATES=new Set(["omitted","remote_present","remote_empty","pending_edit","pending_clear","acked_edit","acked_clear"]);
  const blank=()=>Object.fromEntries(KINDS.map(k=>[k,[]]));
  const copy=value=>JSON.parse(JSON.stringify(value));
  const stripOpaqueLooks=s=>{
    for(const look of s?.looks||[])if(look&&typeof look==="object")for(const f of OPAQUE_LOOK_FIELDS)delete look[f];
    return s;
  };
  // Conflict originals stay in local recovery state, never ordinary record uploads.
  const mergeRecordConflicts=(...lists)=>mergeCustodyConflicts(...lists);
  const recordBlocked=(entry,source=state)=>Boolean(entry?.conflict||entry?.conflictHeld)||
    mergeRecordConflicts(source.recordConflicts).some(c=>c.key==='*'||c.key===key(entry?.kind,entry?.record_id));
  const cacheKey=id=>"matchlatch-cloud-cache-v1-"+id;
  const key=(kind,id)=>kind+":"+id;
  const retainedRecovery=new Map();
  const unreadableRecoveryOwners=new Set();
  const profileRevisions=new Map();
  const ackedProfileRevisions=new Map();
  const remoteObservedProfileRevisions=new Map();
  const casVerifiedProfileRevisions=new Map();
  const retainedProfileConflicts=new Map();
  const recordRevisions=new Map();
  const ackedRecordRevisions=new Map();
  const ackedDeletedRecords=new Map();
  const lastProfileMutationSeq=new Map();
  const recordMutationSeq=new Map();
  let snapshotRevision=0;
  let syncMutationSeq=0;
  const nextMutationSeq=()=>{
    syncMutationSeq+=1;
    return syncMutationSeq;
  };
  function canonicalJson(val){
    if(val===null||typeof val!=="object")return JSON.stringify(val);
    if(Array.isArray(val))return "["+val.map(canonicalJson).join(",")+"]";
    const keys=Object.keys(val).sort();
    return "{"+keys.filter(k=>val[k]!==undefined).map(k=>JSON.stringify(k)+":"+canonicalJson(val[k])).join(",")+"}";
  }
  const nextRevision=()=>{
    snapshotRevision+=1;
    return snapshotRevision;
  };
  const parsePositiveRevision=v=>{
    const n=Number(v);
    return Number.isSafeInteger(n)&&n>0?n:0;
  };
  const parseNonNegativeRevision=v=>{
    const n=Number(v);
    return Number.isSafeInteger(n)&&n>=0?n:0;
  };
  function observeProfileRevision(uid,rev){
    const r=parsePositiveRevision(rev);
    if(!uid||r<=0)return;
    const prev=profileRevisions.get(uid)||0;
    if(r>prev)profileRevisions.set(uid,r);
  }
  function observeRemoteProfileRevision(uid,rev){
    const r=parsePositiveRevision(rev);
    if(!uid||r<=0)return;
    observeProfileRevision(uid,r);
    const prev=remoteObservedProfileRevisions.get(uid)||0;
    if(r>prev)remoteObservedProfileRevisions.set(uid,r);
  }
  function observeCasVerifiedProfileRevision(uid,rev){
    const r=parsePositiveRevision(rev);
    if(!uid||r<=0)return;
    observeRemoteProfileRevision(uid,r);
    const prev=casVerifiedProfileRevisions.get(uid)||0;
    if(r>prev)casVerifiedProfileRevisions.set(uid,r);
  }
  function observeAckedProfileRevision(uid,rev){
    const r=parsePositiveRevision(rev);
    if(!uid||r<=0)return;
    observeProfileRevision(uid,r);
    const prev=ackedProfileRevisions.get(uid)||0;
    if(r>prev)ackedProfileRevisions.set(uid,r);
  }
  function getOwnerRecordMap(map,uid){
    if(!map.has(uid))map.set(uid,new Map());
    return map.get(uid);
  }
  function exportOwnerRecordMap(map,uid){
    if(!uid||!map.has(uid))return {};
    const out={};
    for(const [k,v] of map.get(uid).entries()){
      const r=parsePositiveRevision(v);
      if(r>0)out[k]=r;
    }
    return out;
  }
  function observeRecordRevision(uid,entryKey,rev){
    const r=parsePositiveRevision(rev);
    if(!uid||!entryKey||r<=0)return;
    const m=getOwnerRecordMap(recordRevisions,uid);
    const prev=m.get(entryKey)||0;
    if(r>prev)m.set(entryKey,r);
  }
  function observeAckedRecordRevision(uid,entryKey,rev,isDeleted=false){
    const r=parsePositiveRevision(rev);
    if(!uid||!entryKey||r<=0)return;
    observeRecordRevision(uid,entryKey,r);
    const m=getOwnerRecordMap(ackedRecordRevisions,uid);
    const prev=m.get(entryKey)||0;
    if(r>prev)m.set(entryKey,r);
    const delMap=getOwnerRecordMap(ackedDeletedRecords,uid);
    if(isDeleted){
      const prevDel=delMap.get(entryKey)||0;
      if(r>prevDel)delMap.set(entryKey,r);
    }else{
      const prevDel=delMap.get(entryKey)||0;
      if(r>=prevDel)delMap.delete(entryKey);
    }
  }
  function nextRecordRevision(uid,entryKey){
    if(!uid||!entryKey)return nextRevision();
    const m=getOwnerRecordMap(recordRevisions,uid);
    const a=getOwnerRecordMap(ackedRecordRevisions,uid);
    const d=getOwnerRecordMap(ackedDeletedRecords,uid);
    const diskSnap=loadCache(uid);
    const heldSnap=retainedRecovery.get(uid);
    const snapMax=snap=>{
      if(!snap||typeof snap!=="object")return 0;
      let max=Math.max(
        parsePositiveRevision(snap.recordRevisions?.[entryKey]),
        parsePositiveRevision(snap.ackedRecordRevisions?.[entryKey]),
        parsePositiveRevision(snap.ackedDeletedRecords?.[entryKey])
      );
      for(const p of Array.isArray(snap.pending)?snap.pending:[]){
        if(p?.kind&&p?.record_id&&key(p.kind,p.record_id)===entryKey){
          max=Math.max(max,parsePositiveRevision(p.recordRevision));
        }
      }
      const [kindPart,idPart]=entryKey.split(":");
      for(const item of Array.isArray(snap.state?.[kindPart])?snap.state[kindPart]:[]){
        if(item?.id===idPart)max=Math.max(max,parsePositiveRevision(item._recordRevision));
      }
      return max;
    };
    const knownMax=Math.max(
      m.get(entryKey)||0,
      a.get(entryKey)||0,
      d.get(entryKey)||0,
      parsePositiveRevision(pending.get(entryKey)?.recordRevision),
      snapMax(diskSnap),
      snapMax(heldSnap)
    );
    const next=knownMax+1;
    m.set(entryKey,next);
    return next;
  }
  function archiveSnapshotLooks(uid,snap){
    if(!uid||!snap||typeof snap!=="object"||!hooks.archiveImportedOriginals)return;
    const looks=[];
    if(Array.isArray(snap.state?.looks)){
      for(const l of snap.state.looks)if(l&&typeof l==="object"&&typeof l.id==="string"&&l.id)looks.push(l);
    }
    if(Array.isArray(snap.pending)){
      for(const c of snap.pending){
        if(c?.kind==="looks"&&c.payload&&typeof c.payload==="object"&&typeof c.payload.id==="string"&&c.payload.id)looks.push(c.payload);
      }
    }
    const preserved=snap.state?.preservedHistoricalNotes&&typeof snap.state.preservedHistoricalNotes==="object"
      ? snap.state.preservedHistoricalNotes
      : null;
    if(looks.length||preserved){
      hooks.archiveImportedOriginals(uid,{looks,...(preserved?{preservedHistoricalNotes:preserved}:{})});
    }
  }
  function isValidRecoverySnapshot(snap){
    if(!snap||typeof snap!=="object"||Array.isArray(snap))return false;
    if(!snap.state||typeof snap.state!=="object"||Array.isArray(snap.state))return false;
    for(const k of KINDS){
      if(snap.state[k]!==undefined){
        if(!Array.isArray(snap.state[k]))return false;
        for(const item of snap.state[k]){
          if(!item||typeof item!=="object"||Array.isArray(item)||typeof item.id!=="string"||!item.id||item.id.length>128)return false;
        }
      }
    }
    if(snap.state.preservedHistoricalNotes!==undefined&&(!snap.state.preservedHistoricalNotes||typeof snap.state.preservedHistoricalNotes!=="object"||Array.isArray(snap.state.preservedHistoricalNotes)))return false;
    if(snap.pending!==undefined){
      if(!Array.isArray(snap.pending))return false;
      for(const x of snap.pending){
        if(!x||typeof x!=="object"||Array.isArray(x)||typeof x.kind!=="string"||!x.kind||typeof x.record_id!=="string"||!x.record_id)return false;
        if(!x.is_deleted&&(!x.payload||typeof x.payload!=="object"||Array.isArray(x.payload)))return false;
      }
    }
    if(snap.photos!==undefined){
      if(!Array.isArray(snap.photos)||snap.photos.some(x=>typeof x!=="string"||!x))return false;
    }
    if(snap.profile!==undefined&&snap.profile!==null&&(typeof snap.profile!=="object"||Array.isArray(snap.profile)))return false;
    if(snap.profileState!==undefined&&!VALID_PROFILE_STATES.has(snap.profileState))return false;
    if(snap.profileRevision!==undefined&&snap.profileRevision!==0&&parsePositiveRevision(snap.profileRevision)===0)return false;
    if(snap.profileUpdatedAt!==undefined&&snap.profileUpdatedAt!==0&&parsePositiveRevision(snap.profileUpdatedAt)===0)return false;
    if(snap.ackedProfileRevision!==undefined&&snap.ackedProfileRevision!==0&&parsePositiveRevision(snap.ackedProfileRevision)===0)return false;
    return true;
  }
  let account=null;
  let epoch=0,ready=false,syncing=false,fetching=false,cacheFailed=false,cacheHydrated=false,dirtyBeforeHydration=false,profileEditedBeforeHydration=false,transitionStorageState="ok",status="idle";
  let state=blank(),lastSnapshot=blank(),profile=null,lastProfile=null;
  let currentProfileRevision=0,currentProfileState="omitted",currentProfileConflict=false,currentProfileHoldReason=null;
  let currentSessionAccessToken=null;
  let pending=new Map(),photos=new Set();
  let timer=null,interval=null;
  const notify=(message)=>{status=message;hooks.onStatus?.(message);};
  const mapState=(source)=>{
    const output=new Map();
    for(const kind of KINDS)for(const item of (source?.[kind]||[])){
      if(item&&typeof item.id==="string"&&item.id.length<=128)output.set(key(kind,item.id),{kind,record_id:item.id,payload:item,is_deleted:false});
    }
    return output;
  };
  const toState=(records)=>{
    const output=blank();
    for(const record of records.values()){
      if(record.kind==="profile"||record.is_deleted)continue;
      if(KINDS.includes(record.kind)&&record.payload&&typeof record.payload==="object"
        &&record.payload.id===record.record_id)output[record.kind].push(record.payload);
    }
    for(const k of KINDS)output[k].sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
    return output;
  };
  const hasPendingProfileEntry=snap=>Array.isArray(snap?.pending)&&snap.pending.some(x=>x?.kind==="profile"&&x?.record_id==="preferences");
  const isProfileEditedSnapshot=snap=>Boolean(snap&&typeof snap==="object"&&(
    snap.profileEdited===true||
    hasPendingProfileEntry(snap)||
    snap.profileState==="pending_edit"||
    snap.profileState==="pending_clear"||
    snap.profileState==="acked_edit"||
    snap.profileState==="acked_clear"
  ));
  const hasStoredProfileField=snap=>Boolean(snap&&typeof snap==="object"&&(
    snap.profileState==="omitted"&&!hasPendingProfileEntry(snap)&&snap.profilePresent!==true
      ? false
      : (snap.profilePresent===true||
         isProfileEditedSnapshot(snap)||
         snap.profileState==="remote_present"||
         snap.profileState==="remote_empty"||
         (snap.profilePresent!==false&&Object.prototype.hasOwnProperty.call(snap,"profile")&&snap.profile!==undefined&&(snap.profile!==null||isProfileEditedSnapshot(snap))))
  ));
  function describeSnapshotProfile(snap){
    if(!snap||typeof snap!=="object"||Array.isArray(snap)){
      return {present:false,edited:false,revision:0,state:"omitted",isClear:false,value:undefined,pendingEntry:null,conflict:false};
    }
    const profPending=Array.isArray(snap.pending)
      ? snap.pending.find(x=>x?.kind==="profile"&&x?.record_id==="preferences")||null
      : null;
    const rawState=VALID_PROFILE_STATES.has(snap.profileState)?snap.profileState:null;
    const explicitEdited=isProfileEditedSnapshot(snap);
    const hasOwnProfile=Object.prototype.hasOwnProperty.call(snap,"profile")&&snap.profile!==undefined;
    const present=hasStoredProfileField(snap);
    if(!present){
      return {present:false,edited:false,revision:0,state:"omitted",isClear:false,value:undefined,pendingEntry:null,conflict:false};
    }
    // Revision is strictly coupled to profile-specific revision metadata, never snap.updatedAt.
    const revision=Math.max(
      parsePositiveRevision(snap.profileRevision),
      parsePositiveRevision(snap.profileUpdatedAt),
      parsePositiveRevision(profPending?.profileRevision),
      parsePositiveRevision(profPending?.profileUpdatedAt)
    );
    const isClear=profPending
      ? Boolean(profPending.is_deleted)
      : (rawState==="pending_clear"||rawState==="acked_clear"||rawState==="remote_empty"||snap.profile===null||snap.profile===undefined);
    let value=null;
    if(!isClear){
      if(hasOwnProfile&&snap.profile&&typeof snap.profile==="object"&&!Array.isArray(snap.profile)){
        value=copy(snap.profile);
      }else if(profPending&&!profPending.is_deleted&&profPending.payload&&typeof profPending.payload==="object"&&!Array.isArray(profPending.payload)){
        value=stripProfileTransportMeta(profPending.payload);
      }else{
        value=null;
      }
    }
    const finalClear=isClear||value===null;
    let stateName;
    if(profPending){
      stateName=finalClear?"pending_clear":"pending_edit";
    }else if(explicitEdited){
      stateName=finalClear?"acked_clear":"acked_edit";
    }else{
      stateName=finalClear?"remote_empty":"remote_present";
    }
    const expectedRevision=profPending&&profPending.expectedRevision!==undefined
      ? parseNonNegativeRevision(profPending.expectedRevision)
      : (snap.expectedProfileRevision!==undefined?parseNonNegativeRevision(snap.expectedProfileRevision):null);
    const requiresConditionalCas=Boolean(
      profPending?.requiresConditionalCas||
      snap.requiresConditionalCas||
      stateName==="pending_edit"||
      stateName==="pending_clear"
    );
    const pendingEntry=(stateName==="pending_edit"||stateName==="pending_clear")
      ? {
          kind:"profile",
          record_id:"preferences",
          payload:finalClear?{}:copy(value),
          is_deleted:finalClear,
          ...(revision>0?{profileRevision:revision,profileUpdatedAt:revision}:{}),
          ...(expectedRevision!==null?{expectedRevision}:{}),
          ...(requiresConditionalCas?{requiresConditionalCas:true}:{}),
          ...(profPending?.conflictHeld?{conflictHeld:true}:{}),
          ...(profPending?.holdReason?{holdReason:profPending.holdReason}:{})
        }
      : null;
    return {
      present:true,
      edited:explicitEdited,
      revision,
      state:stateName,
      isClear:finalClear,
      value:finalClear?null:value,
      pendingEntry,
      requiresConditionalCas,
      conflict:Boolean(snap.profileConflict)
    };
  }
  function stripProfileTransportMeta(val){
    if(!val||typeof val!=="object"||Array.isArray(val))return val;
    const out=copy(val);
    delete out._profileRevision;
    return out;
  }
  function sameProfileSemanticValue(a,b){
    if(a.isClear&&b.isClear)return true;
    if(a.isClear!==b.isClear)return false;
    return canonicalJson(stripProfileTransportMeta(a.value))===canonicalJson(stripProfileTransportMeta(b.value));
  }
  function extractSnapshotPreservedNotes(...snaps){
    const out={};
    for(const snap of snaps){
      if(!snap||typeof snap!=="object")continue;
      const existing=snap.state?.preservedHistoricalNotes;
      if(existing&&typeof existing==="object"&&!Array.isArray(existing)){
        for(const [lookId,entry] of Object.entries(existing)){
          if(!lookId||!entry)continue;
          const target=out[lookId]||{currentNote:"",notes:[],fields:{}};
          const notes=Array.isArray(entry.notes)?entry.notes:(typeof entry==="string"?[entry]:[]);
          for(const n of notes){
            if(typeof n==="string"&&n){
              if(!target.notes.includes(n)){target.notes.push(n);target.currentNote=n;}
              else if(!target.currentNote)target.currentNote=n;
            }
          }
          if(typeof entry.currentNote==="string"&&entry.currentNote&&!target.notes.includes(entry.currentNote)){
            target.notes.push(entry.currentNote);
            target.currentNote=entry.currentNote;
          }
          if(entry.fields&&typeof entry.fields==="object"&&!Array.isArray(entry.fields)){
            for(const [f,vals] of Object.entries(entry.fields)){
              if(Array.isArray(vals)){
                if(!Array.isArray(target.fields[f]))target.fields[f]=[];
                for(const v of vals)if(typeof v==="string"&&v&&!target.fields[f].includes(v))target.fields[f].push(v);
              }
            }
          }
          if(target.currentNote||target.notes.length||Object.keys(target.fields).length)out[lookId]=target;
        }
      }
      const looks=[
        ...(Array.isArray(snap.state?.looks)?snap.state.looks:[]),
        ...(Array.isArray(snap.pending)?snap.pending.filter(c=>c?.kind==="looks"&&c.payload&&typeof c.payload==="object").map(c=>c.payload):[])
      ];
      for(const look of looks){
        if(!look||typeof look!=="object"||typeof look.id!=="string"||!look.id)continue;
        const target=out[look.id]||{currentNote:"",notes:[],fields:{}};
        for(const n of [look.historicalStyleNotes,look.styleNotes]){
          if(typeof n==="string"&&n){
            if(!target.notes.includes(n)){target.notes.push(n);target.currentNote=n;}
            else if(!target.currentNote)target.currentNote=n;
          }
        }
        for(const f of ["derivedImage","derivedImages","generatedImage","productImage","merchantSnapshot"]){
          if(look[f]!==undefined&&look[f]!==null&&look[f]!==""){
            if(!Array.isArray(target.fields[f]))target.fields[f]=[];
            const ser=canonicalJson(look[f]);
            if(ser&&!target.fields[f].includes(ser))target.fields[f].push(ser);
          }
        }
        if(target.currentNote||target.notes.length||Object.keys(target.fields).length)out[look.id]=target;
      }
    }
    return out;
  }
  function selectWinningProfile(baseDesc,newerDesc){
    if(!baseDesc.present&&!newerDesc.present)return baseDesc;
    if(newerDesc.present&&!baseDesc.present)return newerDesc;
    if(baseDesc.present&&!newerDesc.present)return baseDesc;
    if(baseDesc.edited!==newerDesc.edited){
      if(baseDesc.edited){
        if(newerDesc.revision>0&&baseDesc.revision>0&&newerDesc.revision>baseDesc.revision)return newerDesc;
        return baseDesc;
      }
      if(baseDesc.revision>0&&newerDesc.revision>0&&baseDesc.revision>newerDesc.revision)return baseDesc;
      return newerDesc;
    }
    if(baseDesc.revision>0&&newerDesc.revision>0){
      if(baseDesc.revision>newerDesc.revision)return baseDesc;
      if(newerDesc.revision>baseDesc.revision)return newerDesc;
      if(sameProfileSemanticValue(baseDesc,newerDesc)){
        const baseAcked=baseDesc.state==="acked_edit"||baseDesc.state==="acked_clear";
        const newerAcked=newerDesc.state==="acked_edit"||newerDesc.state==="acked_clear";
        if(baseAcked&&!newerAcked)return {...baseDesc,conflict:Boolean(baseDesc.conflict||newerDesc.conflict)};
        return {...newerDesc,conflict:Boolean(baseDesc.conflict||newerDesc.conflict)};
      }
      return {...newerDesc,conflict:true};
    }
    if(baseDesc.revision>0&&newerDesc.revision===0)return baseDesc;
    if(newerDesc.revision>0&&baseDesc.revision===0)return newerDesc;
    if(baseDesc.edited&&newerDesc.edited&&!sameProfileSemanticValue(baseDesc,newerDesc)){
      return {...newerDesc,conflict:true};
    }
    return newerDesc;
  }
  function mergeNumericRecordMap(mapA,mapB){
    const out={
      ...(mapA&&typeof mapA==="object"&&!Array.isArray(mapA)?mapA:{}),
      ...(mapB&&typeof mapB==="object"&&!Array.isArray(mapB)?mapB:{})
    };
    if(mapA&&typeof mapA==="object"&&mapB&&typeof mapB==="object"){
      for(const [k,v] of Object.entries(mapA)){
        out[k]=Math.max(parsePositiveRevision(v),parsePositiveRevision(mapB[k]));
      }
    }
    return out;
  }
  // Recovery conflict evidence is local metadata, excluded from KINDS uploads.
  function validCustodyConflictKey(value){
    if(value==='*')return true;
    if(typeof value!=='string')return false;
    const separator=value.indexOf(':');
    return separator>0&&KINDS.includes(value.slice(0,separator))&&value.slice(separator+1).trim().length>0;
  }
  function mergeCustodyConflicts(...lists){
    const unique=new Map();
    for(const list of lists)for(const item of Array.isArray(list)?list:(list==null?[]:[list])){
      const evidence=item&&validCustodyConflictKey(item.key)?item:{key:'*',reason:'UNRECOGNIZED_CONFLICT_SHAPE',original:item??null};
      unique.set(canonicalJson(evidence),copy(evidence));
    }
    return [...unique.values()];
  }
  function discoverBeforePrune(snapshots,prior){
    const observed=new Map();let conflicts=mergeCustodyConflicts(prior);
    for(const snap of snapshots)for(const kind of KINDS){
      for(const item of Array.isArray(snap?.state?.[kind])?snap.state[kind]:[]){
        if(!item?.id)continue;
        const entry=kind+':'+item.id;
        const rev=Math.max(Number(item._recordRevision)||0,Number(snap?.recordRevisions?.[entry])||0);
        for(const previous of observed.get(entry)||[]){
          if(previous.revision===rev&&canonicalJson(previous.value)!==canonicalJson(item))
            conflicts=mergeCustodyConflicts(conflicts,[{key:entry,local:copy(previous.value),remote:copy(item),reason:'pre_prune_equal_or_unversioned_state'}]);
        }
        const values=observed.get(entry)||[];values.push({revision:rev,value:copy(item)});observed.set(entry,values);
      }
    }
    return conflicts;
  }
  function retainConflictOperations(targetState,snapshots,pendingMap){
    const groups=new Map();
    for(const snap of snapshots)for(const rawOp of Array.isArray(snap?.pending)?snap.pending:[]){
      if(!KINDS.includes(rawOp?.kind)||!rawOp.record_id)continue;
      const opRev=parsePositiveRevision(rawOp.recordRevision);
      const operation=rawOp.is_deleted?{...copy(rawOp),payload:{id:rawOp.record_id,...(opRev>0?{_recordRevision:opRev}:{})}}:copy(rawOp);
      const entry=operation.kind+':'+operation.record_id;
      const operations=groups.get(entry)||new Map();operations.set(canonicalJson(operation),copy(operation));groups.set(entry,operations);
    }
    let conflicts=mergeCustodyConflicts(targetState.recordConflicts);
    for(const [entry,operations] of groups){
      const values=[...operations.values()];const semantic=new Set(values.map(operation=>{
        const value=copy(operation);delete value.conflict;delete value.conflictHeld;return canonicalJson(value);
      }));
      if(semantic.size>1)conflicts=mergeCustodyConflicts(conflicts,[{key:entry,operations:values,reason:'distinct_pending_operations'}]);
      if(values.some(x=>x.conflict||x.conflictHeld))conflicts=mergeCustodyConflicts(conflicts,[{key:entry,reason:'pending_conflict_flag'}]);
    }
    const keys=new Set(conflicts.map(x=>x.key));
    for(const [entry,operations] of groups)if(keys.has('*')||keys.has(entry)){
      for(const operation of operations.values())conflicts=mergeCustodyConflicts(conflicts,[{key:entry,operation:copy(operation),reason:'pending_operation_custody'}]);
      const held=pendingMap.get(entry);
      if(held)pendingMap.set(entry,{...held,conflict:true,conflictHeld:true});
    }
    targetState.recordConflicts=conflicts;
    return keys;
  }
  function mergeRecoverySnapshots(base,newer){
    if(!base&&!newer)return null;
    const mergedState=copy(newer?.state||base?.state||blank());
    mergedState.recordConflicts=discoverBeforePrune([base,newer],mergeRecordConflicts(base?.state?.recordConflicts,newer?.state?.recordConflicts));
    const pendingMap=new Map();
    for(const src of [base?.pending,newer?.pending]){
      for(const rawX of Array.isArray(src)?src:[]){
        if(rawX?.kind&&rawX.record_id&&!(rawX.kind==="profile"&&rawX.record_id==="preferences")){
          const nextRev=parsePositiveRevision(rawX.recordRevision);
          const x=rawX.is_deleted?{...copy(rawX),payload:{id:rawX.record_id,...(nextRev>0?{_recordRevision:nextRev}:{})}}:rawX;
          const entryKey=key(x.kind,x.record_id);
          const prev=pendingMap.get(entryKey);
          const prevRev=parsePositiveRevision(prev?.recordRevision);
          if(prev&&nextRev===prevRev&&canonicalJson(prev)!==canonicalJson(x)){
            mergedState.recordConflicts.push({key:entryKey,local:copy(prev),remote:copy(x),reason:'equal_pending_revision'});
            pendingMap.set(entryKey,{...prev,conflict:true});
          }else if(!prev||nextRev>prevRev){pendingMap.set(entryKey,copy(x));}
        }
      }
    }
    const ackedMap=mergeNumericRecordMap(base?.ackedRecordRevisions,newer?.ackedRecordRevisions);
    const ackedDeletedMap=mergeNumericRecordMap(base?.ackedDeletedRecords,newer?.ackedDeletedRecords);
    const recordRevMap=mergeNumericRecordMap(base?.recordRevisions,newer?.recordRevisions);
    const mergedByKind=new Map();
    for(const k of KINDS){
      const byId=new Map();
      const itemRevOf=(item,snap)=>{
        const entryKey=key(k,item?.id);
        return Math.max(parsePositiveRevision(item?._recordRevision),parsePositiveRevision(snap?.recordRevisions?.[entryKey]));
      };
      const isTombstoned=(item,snap)=>{
        const entryKey=key(k,item?.id);
        const delRev=parsePositiveRevision(ackedDeletedMap[entryKey]);
        if(delRev<=0)return false;
        const itemRev=itemRevOf(item,snap);
        return delRev>=Math.max(1,itemRev);
      };
      for(const item of Array.isArray(base?.state?.[k])?base.state[k]:[]){
        if(item?.id&&!pendingMap.get(key(k,item.id))?.is_deleted&&!isTombstoned(item,base)){
          const rev=itemRevOf(item,base);
          const itemCopy=copy(item);
          if(rev>0){
            itemCopy._recordRevision=rev;
            recordRevMap[key(k,item.id)]=Math.max(parsePositiveRevision(recordRevMap[key(k,item.id)]),rev);
          }
          byId.set(item.id,itemCopy);
        }
      }
      for(const item of Array.isArray(mergedState[k])?mergedState[k]:[]){
        if(item?.id&&!pendingMap.get(key(k,item.id))?.is_deleted&&!isTombstoned(item,newer)){
          const prevItem=byId.get(item.id);
          const prevRev=prevItem?itemRevOf(prevItem,base):0;
          const nextRev=itemRevOf(item,newer);
          if(prevItem&&nextRev===prevRev&&canonicalJson(prevItem)!==canonicalJson(item)){
            mergedState.recordConflicts=mergedState.recordConflicts||[];
            mergedState.recordConflicts.push({key:key(k,item.id),local:copy(prevItem),remote:copy(item),reason:'equal_or_unversioned_record'});
          }else if(!prevItem||nextRev>prevRev){
            const itemCopy=copy(item);
            if(nextRev>0){
              itemCopy._recordRevision=nextRev;
              recordRevMap[key(k,item.id)]=Math.max(parsePositiveRevision(recordRevMap[key(k,item.id)]),nextRev);
            }
            byId.set(item.id,itemCopy);
          }
        }
      }
      mergedByKind.set(k,byId);
    }
    // All raw/state/pending conflict discovery precedes ANY record ACK pruning.
    const conflictKeys=retainConflictOperations(mergedState,[base,newer],pendingMap);
    for(const [entryKey,change] of [...pendingMap.entries()]){
      if(conflictKeys.has('*')||conflictKeys.has(entryKey)||change.conflict||change.conflictHeld)continue;
      const cRev=parsePositiveRevision(change?.recordRevision),aRev=parsePositiveRevision(ackedMap[entryKey]);
      if(cRev>0&&aRev>=cRev)pendingMap.delete(entryKey);
    }
    for(const k of KINDS){
      const byId=mergedByKind.get(k);
      for(const change of pendingMap.values()){
        if(change.kind===k){
          if(change.is_deleted)byId.delete(change.record_id);
          else if(change.payload?.id===change.record_id){
            const itemCopy=copy(change.payload);
            const cRev=parsePositiveRevision(change.recordRevision);
            if(cRev>0){
              itemCopy._recordRevision=cRev;
              recordRevMap[key(k,change.record_id)]=Math.max(parsePositiveRevision(recordRevMap[key(k,change.record_id)]),cRev);
            }
            byId.set(change.record_id,itemCopy);
          }
        }
      }
      mergedState[k]=[...byId.values()];
    }
    const mergedPreservedNotes=extractSnapshotPreservedNotes(base,newer);
    stripOpaqueLooks(mergedState);
    if(Object.keys(mergedPreservedNotes).length)mergedState.preservedHistoricalNotes=mergedPreservedNotes;
    const mergedPhotos=[...new Set([...(Array.isArray(base?.photos)?base.photos:[]),...(Array.isArray(newer?.photos)?newer.photos:[])])];
    const winner=selectWinningProfile(describeSnapshotProfile(base),describeSnapshotProfile(newer));
    const ackedProfRev=Math.max(
      parsePositiveRevision(base?.ackedProfileRevision),
      parsePositiveRevision(newer?.ackedProfileRevision),
      (winner.state==="acked_edit"||winner.state==="acked_clear")?winner.revision:0
    );
    if(winner.present&&winner.pendingEntry){
      const entryCopy=copy(winner.pendingEntry);
      if(winner.conflict)entryCopy.conflict=true;
      pendingMap.set("profile:preferences",entryCopy);
    }else{
      pendingMap.delete("profile:preferences");
    }
    const updatedAt=Math.max(parsePositiveRevision(base?.updatedAt),parsePositiveRevision(newer?.updatedAt));
    const result={
      state:mergedState,
      pending:[...pendingMap.values()],
      photos:mergedPhotos,
      profilePresent:winner.present,
      profileEdited:winner.edited,
      profileState:winner.state,
      ...(winner.present&&winner.revision>0?{profileRevision:winner.revision,profileUpdatedAt:winner.revision}:{}),
      ...(ackedProfRev>0?{ackedProfileRevision:ackedProfRev}:{}),
      ...(winner.conflict?{profileConflict:true}:{}),
      ...(Object.keys(ackedMap).length?{ackedRecordRevisions:ackedMap}:{}),
      ...(Object.keys(ackedDeletedMap).length?{ackedDeletedRecords:ackedDeletedMap}:{}),
      ...(Object.keys(recordRevMap).length?{recordRevisions:recordRevMap}:{}),
      ...(updatedAt>0?{updatedAt}:{}),
      hydrated:Boolean(newer?.hydrated??base?.hydrated),
      cacheFailed:Boolean(newer?.cacheFailed??base?.cacheFailed)
    };
    if(winner.present)result.profile=winner.isClear?null:copy(winner.value);
    return result;
  }
  function reconcileStoredRecovery(diskCache,idbCache){
    if(!diskCache&&!idbCache)return null;
    if(!diskCache)return mergeRecoverySnapshots(null,idbCache);
    if(!idbCache)return mergeRecoverySnapshots(null,diskCache);
    const diskUpdated=parsePositiveRevision(diskCache.updatedAt);
    const idbUpdated=parsePositiveRevision(idbCache.updatedAt);
    const idbIsNewer=diskUpdated>0&&idbUpdated>0
      ? idbUpdated>=diskUpdated
      : (idbUpdated>0?true:diskUpdated>0?false:Boolean(idbCache.cacheFailed&&!diskCache.cacheFailed));
    return idbIsNewer
      ? mergeRecoverySnapshots(diskCache,idbCache)
      : mergeRecoverySnapshots(idbCache,diskCache);
  }
  function inspectDiskCache(userId){
    if(typeof userId!=="string"||!userId)return {ok:false,status:"failed",snapshot:null};
    let raw=null;
    try{
      raw=localStorage.getItem(cacheKey(userId));
    }catch{
      return {ok:false,status:"failed",snapshot:null};
    }
    if(raw===null||raw===undefined)return {ok:true,status:"empty",snapshot:null};
    try{
      const v=JSON.parse(raw);
      if(!isValidRecoverySnapshot(v))return {ok:false,status:"failed",snapshot:null};
      return {ok:true,status:"ok",snapshot:v};
    }catch{
      return {ok:false,status:"failed",snapshot:null};
    }
  }
  function loadCache(userId){
    const res=inspectDiskCache(userId);
    return res.ok?res.snapshot:null;
  }
  function unwrapRecoveryReadResult(raw){
    if(raw===null||raw===undefined)return {ok:true,status:"empty",snapshot:null};
    if(typeof raw==="object"&&!Array.isArray(raw)&&typeof raw.ok==="boolean"&&Object.prototype.hasOwnProperty.call(raw,"snapshot")){
      if(!raw.ok||raw.status==="failed")return {ok:false,status:"failed",snapshot:null};
      if(raw.snapshot===null||raw.snapshot===undefined)return {ok:true,status:"empty",snapshot:null};
      if(!isValidRecoverySnapshot(raw.snapshot))return {ok:false,status:"failed",snapshot:null};
      return {ok:true,status:"ok",snapshot:raw.snapshot};
    }
    if(isValidRecoverySnapshot(raw))return {ok:true,status:"ok",snapshot:raw};
    return {ok:false,status:"failed",snapshot:null};
  }
  function nextProfileRevision(uid){
    const diskSnap=loadCache(uid);
    const heldSnap=retainedRecovery.get(uid);
    const knownMax=Math.max(
      profileRevisions.get(uid)||0,
      currentProfileRevision,
      describeSnapshotProfile(diskSnap).revision,
      describeSnapshotProfile(heldSnap).revision
    );
    const next=knownMax+1;
    if(uid)profileRevisions.set(uid,next);
    return next;
  }
  function buildLiveDelta(failed=cacheFailed){
    const rev=nextRevision();
    const uid=account?.id||null;
    const hasPendingProf=pending.has("profile:preferences");
    const effectiveState=hasPendingProf
      ? (pending.get("profile:preferences")?.is_deleted?"pending_clear":"pending_edit")
      : (currentProfileState!=="omitted"
          ? currentProfileState
          : (profileEditedBeforeHydration?(profile===null?"pending_clear":"pending_edit"):(cacheHydrated&&profile!==null?"remote_present":"omitted")));
    const includeProfile=effectiveState!=="omitted";
    const profileEdited=effectiveState==="pending_edit"||effectiveState==="pending_clear"||effectiveState==="acked_edit"||effectiveState==="acked_clear";
    const profRev=includeProfile
      ? Math.max(currentProfileRevision,parsePositiveRevision(pending.get("profile:preferences")?.profileRevision??pending.get("profile:preferences")?.profileUpdatedAt))
      : 0;
    const ackedProfRev=uid?parsePositiveRevision(ackedProfileRevisions.get(uid)):0;
    const liveAckedRecords=exportOwnerRecordMap(ackedRecordRevisions,uid);
    const liveAckedDeleted=exportOwnerRecordMap(ackedDeletedRecords,uid);
    const liveRecordRevs=exportOwnerRecordMap(recordRevisions,uid);
    const delta={
      state:stripOpaqueLooks(copy(state)),
      pending:[...pending.values()].map(copy),
      photos:[...photos],
      profilePresent:includeProfile,
      profileEdited,
      profileState:effectiveState,
      ...(includeProfile&&profRev>0?{profileRevision:profRev,profileUpdatedAt:profRev}:{}),
      ...(ackedProfRev>0?{ackedProfileRevision:ackedProfRev}:{}),
      ...(currentProfileConflict?{profileConflict:true}:{}),
      ...(Object.keys(liveAckedRecords).length?{ackedRecordRevisions:liveAckedRecords}:{}),
      ...(Object.keys(liveAckedDeleted).length?{ackedDeletedRecords:liveAckedDeleted}:{}),
      ...(Object.keys(liveRecordRevs).length?{recordRevisions:liveRecordRevs}:{}),
      updatedAt:rev,
      hydrated:Boolean(cacheHydrated),
      cacheFailed:Boolean(failed)
    };
    if(includeProfile)delta.profile=effectiveState==="pending_clear"||effectiveState==="acked_clear"||effectiveState==="remote_empty"?null:copy(profile);
    return delta;
  }
  function buildUnhydratedHeldSnapshot(uid,failed=cacheFailed){
    if(!uid)return null;
    const held=mergeRecoverySnapshots(retainedRecovery.get(uid)||null,buildLiveDelta(failed));
    if(held){
      held.hydrated=false;
      held.cacheFailed=Boolean(failed);
    }
    return held;
  }
  function buildCurrentSnapshot(failed=cacheFailed){
    if(!account)return null;
    const uid=account.id;
    const diskRead=inspectDiskCache(uid);
    const diskBase=diskRead.ok?diskRead.snapshot:null;
    if(!cacheHydrated){
      const held=buildUnhydratedHeldSnapshot(uid,failed);
      const merged=mergeRecoverySnapshots(diskBase,held);
      if(merged){
        merged.hydrated=false;
        merged.cacheFailed=Boolean(failed);
      }
      return merged;
    }
    const liveHeld=mergeRecoverySnapshots(retainedRecovery.get(uid),buildLiveDelta(failed));
    const merged=mergeRecoverySnapshots(diskBase,liveHeld);
    if(merged){
      merged.hydrated=true;
      merged.cacheFailed=Boolean(failed);
    }
    return merged;
  }
  function serializeCacheSnapshot(snap){
    if(!isValidRecoverySnapshot(snap))throw Error("Invalid recovery snapshot");
    const profDesc=describeSnapshotProfile(snap);
    const ackedProfRev=parsePositiveRevision(snap.ackedProfileRevision);
    const record={
      state:snap.state,
      pending:snap.pending,
      photos:snap.photos,
      profilePresent:profDesc.present,
      profileEdited:profDesc.edited,
      profileState:profDesc.state,
      ...(profDesc.present&&profDesc.revision>0?{profileRevision:profDesc.revision,profileUpdatedAt:profDesc.revision}:{}),
      ...(ackedProfRev>0?{ackedProfileRevision:ackedProfRev}:{}),
      ...(profDesc.conflict?{profileConflict:true}:{}),
      ...(snap.ackedRecordRevisions&&typeof snap.ackedRecordRevisions==="object"&&Object.keys(snap.ackedRecordRevisions).length?{ackedRecordRevisions:snap.ackedRecordRevisions}:{}),
      ...(snap.ackedDeletedRecords&&typeof snap.ackedDeletedRecords==="object"&&Object.keys(snap.ackedDeletedRecords).length?{ackedDeletedRecords:snap.ackedDeletedRecords}:{}),
      ...(snap.recordRevisions&&typeof snap.recordRevisions==="object"&&Object.keys(snap.recordRevisions).length?{recordRevisions:snap.recordRevisions}:{}),
      ...(parsePositiveRevision(snap.updatedAt)>0?{updatedAt:parsePositiveRevision(snap.updatedAt)}:{}),
      hydrated:Boolean(snap.hydrated)
    };
    if(profDesc.present)record.profile=profDesc.isClear?null:profDesc.value;
    return JSON.stringify(record);
  }
  async function persistRecoveryToIdb(uid,snap){
    if(!hooks.saveAccountRecovery||!uid||!isValidRecoverySnapshot(snap))return false;
    try{
      const ok=(await hooks.saveAccountRecovery(uid,snap))===true;
      if(!ok){
        unreadableRecoveryOwners.add(uid);
        const failSnap=copy(snap);
        failSnap.cacheFailed=true;
        retainedRecovery.set(uid,failSnap);
        if(account?.id===uid){
          cacheFailed=true;
          transitionStorageState="failed";
          notify("Browser recovery storage could not be updated; original recovery data was preserved.");
        }
        return false;
      }
      return true;
    }catch{
      unreadableRecoveryOwners.add(uid);
      const failSnap=copy(snap);
      failSnap.cacheFailed=true;
      retainedRecovery.set(uid,failSnap);
      if(account?.id===uid){
        cacheFailed=true;
        transitionStorageState="failed";
        notify("Browser recovery storage could not be updated; original recovery data was preserved.");
      }
      return false;
    }
  }
  function saveCache(options={}){
    if(!account||(!cacheHydrated&&!dirtyBeforeHydration))return false;
    const uid=account.id;
    const diskRead=inspectDiskCache(uid);
    if(!diskRead.ok||unreadableRecoveryOwners.has(uid)){
      unreadableRecoveryOwners.add(uid);
      cacheFailed=true;
      transitionStorageState="failed";
      const held=!cacheHydrated?buildUnhydratedHeldSnapshot(uid,true):mergeRecoverySnapshots(retainedRecovery.get(uid),buildLiveDelta(true));
      if(held){
        held.hydrated=Boolean(cacheHydrated);
        held.cacheFailed=true;
        retainedRecovery.set(uid,held);
      }
      notify("Your browser has unreadable or limited recovery storage. Original recovery data was preserved; changes are held in memory for this session.");
      return false;
    }
    const unhydratedHeld=!cacheHydrated?buildUnhydratedHeldSnapshot(uid,false):null;
    const snap=!cacheHydrated
      ? mergeRecoverySnapshots(diskRead.snapshot,unhydratedHeld)
      : buildCurrentSnapshot(false);
    if(!isValidRecoverySnapshot(snap)){
      cacheFailed=true;
      transitionStorageState="failed";
      notify("Your browser has limited storage. Cloud changes may need to be retried.");
      return false;
    }
    snap.hydrated=Boolean(cacheHydrated);
    try{
      localStorage.setItem(cacheKey(uid),serializeCacheSnapshot(snap));
      cacheFailed=false;
      if(cacheHydrated){
        retainedRecovery.delete(uid);
        if(!options.skipIdbWrite)void persistRecoveryToIdb(uid,snap);
      }else if(unhydratedHeld){
        unhydratedHeld.cacheFailed=false;
        retainedRecovery.set(uid,unhydratedHeld);
      }
      return true;
    }catch{
      cacheFailed=true;
      if(cacheHydrated){
        snap.cacheFailed=true;
        retainedRecovery.set(uid,snap);
        if(!options.skipIdbWrite)void persistRecoveryToIdb(uid,snap);
      }else if(unhydratedHeld){
        unhydratedHeld.cacheFailed=true;
        retainedRecovery.set(uid,unhydratedHeld);
      }
      notify("Your browser has limited storage. Cloud changes may need to be retried.");
      return false;
    }
  }
  const accountPhotoKey=(uid,id)=>"account-"+uid+"-"+id;
  const photoPath=(uid,id)=>uid+"/"+encodeURIComponent(id)+".jpg";
  const current=(uid,token)=>(account?.id||null)===(uid||null) && epoch===token;

  function profileSyncStatusSnapshot(failed=false,errorMessage=null){
    const uid=account?.id||null;
    const hasRpc=typeof supabase?.rpc==="function";
    const ackedRev=uid?parsePositiveRevision(ackedProfileRevisions.get(uid)):0;
    const casRev=uid?parsePositiveRevision(casVerifiedProfileRevisions.get(uid)):0;
    const hasPendProf=pending.has("profile:preferences");
    const pendProf=hasPendProf?pending.get("profile:preferences"):null;
    const conflictDetail=uid?(retainedProfileConflicts.get(uid)||pendProf?.conflictDetail||null):null;
    const isConflict=Boolean(currentProfileConflict||pendProf?.conflict||conflictDetail);
    const heldCasUnavailable=!isConflict&&!failed&&(
      currentProfileHoldReason==="cas_rpc_unavailable"||
      pendProf?.holdReason==="cas_rpc_unavailable"
    );
    const isAckedState=currentProfileState==="acked_edit"||currentProfileState==="acked_clear";
    const isRemoteState=currentProfileState==="remote_present"||currentProfileState==="remote_empty";
    // Note: casVerified reflects session matchlatch_upsert_profile_cas RPC verification; zero client
    // direct matchlatch_records upserts remain for profile:preferences (paired with source-only DB migration guard).
    const casVerified=Boolean(
      uid&&!failed&&!hasPendProf&&!isConflict&&!heldCasUnavailable&&(
        isAckedState
          ? (currentProfileRevision>0&&casRev>=currentProfileRevision)
          : (isRemoteState&&hasRpc&&currentProfileRevision>0)
      )
    );
    const backendConfirmed=Boolean(
      uid&&!failed&&!hasPendProf&&!isConflict&&!heldCasUnavailable&&
      (isAckedState||isRemoteState)&&
      casVerified
    );
    const exportedProfileVersion=Number(profile?.styleProfileV12?.profileVersion||0);
    const confirmedProfileVersion=backendConfirmed?(exportedProfileVersion>0?exportedProfileVersion:ackedRev):0;
    const statusName=isConflict
      ? "conflict_blocked"
      : heldCasUnavailable
        ? "held_cas_unavailable"
        : failed
          ? "cloud_failed"
          : backendConfirmed
            ? "backend_confirmed"
            : hasPendProf
              ? "cloud_pending"
              : "local_only";
    const holdReason=isConflict
      ? (currentProfileHoldReason||pendProf?.holdReason||"stale_expected_revision")
      : heldCasUnavailable
        ? "cas_rpc_unavailable"
        : null;
    const outError=failed
      ? String(errorMessage||"Cloud sync failed")
      : (isConflict||heldCasUnavailable)
        ? String(errorMessage||pendProf?.conflictDetail?.reason||holdReason||"Cloud sync held")
        : null;
    return {
      ownerId:uid,
      token:epoch,
      state:currentProfileState,
      status:statusName,
      profileRevision:currentProfileRevision,
      ackedProfileRevision:ackedRev,
      casVerifiedRevision:casRev,
      exportedProfileVersion,
      confirmedProfileVersion,
      casVerified,
      holdReason,
      remoteConflict:conflictDetail?copy(conflictDetail):null,
      backendConfirmed,
      pending:hasPendProf,
      conflict:isConflict,
      failed:Boolean(failed),
      error:outError
    };
  }
  function refreshDisplay(){
    hooks.setState(copy(state));
    const canonical=hooks.applyProfile(profile?stripProfileTransportMeta(profile):null);
    if(canonical?.mergeConflicts?.length)currentProfileConflict=true;
    hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,null));
    hooks.onStatus?.(status);
  }
  function mergeWithPending(rows,pullStartSeq=syncMutationSeq){
    if(account?.id)hooks.archiveImportedOriginals?.(account.id,state);
    const uid=account?.id||null;
    const ownerRecSeq=uid?getOwnerRecordMap(recordMutationSeq,uid):null;
    const currentLocalMap=mapState(state);
    const merged=new Map();
    let remoteHasProfileRow=false;
    for(const row of rows){
      if(!["profile",...KINDS].includes(row.kind))continue;
      if(row.kind==="profile"&&row.record_id==="preferences")remoteHasProfileRow=true;
      if(account?.id&&row.kind==="looks"&&row.payload&&typeof row.payload==="object")hooks.archiveImportedOriginals?.(account.id,{looks:[row.payload]});
      const entryKey=key(row.kind,row.record_id);
      if(row.kind!=="profile"&&ownerRecSeq&&(ownerRecSeq.get(entryKey)||0)>pullStartSeq&&!pending.has(entryKey)){
        const localRec=currentLocalMap.get(entryKey);
        if(localRec)merged.set(entryKey,localRec);
        continue;
      }
      merged.set(entryKey,{
        kind:row.kind,record_id:row.record_id,
        payload:row.payload||{},is_deleted:Boolean(row.is_deleted)
      });
    }
    if(ownerRecSeq){
      for(const [entryKey,seq] of ownerRecSeq.entries()){
        if(seq>pullStartSeq&&!pending.has(entryKey)&&!merged.has(entryKey)){
          const localRec=currentLocalMap.get(entryKey);
          if(localRec)merged.set(entryKey,localRec);
        }
      }
    }
    for(const change of pending.values())merged.set(key(change.kind,change.record_id),change);
    const remote=toState(merged);
    const before=lifecycle.sanitizeState(state,lifecycle.sanitizeState(remote));
    const sanitizedRemote=lifecycle.sanitizeState(remote,before);
    const sanitizedMap=mapState(sanitizedRemote);
    const heldConflicts=copy(state.recordConflicts||[]);
    const heldNotes=extractSnapshotPreservedNotes({state});
    state=stripOpaqueLooks(copy(sanitizedRemote));
    if(heldConflicts.length)state.recordConflicts=heldConflicts;
    const mergedNotes=extractSnapshotPreservedNotes({state:{preservedHistoricalNotes:heldNotes}},{state});
    if(Object.keys(mergedNotes).length)state.preservedHistoricalNotes=mergedNotes;
    for(const [entry,record] of mapState(state)){
      if(JSON.stringify(sanitizedMap.get(entry)?.payload)!==JSON.stringify(merged.get(entry)?.payload)){
        const rev=nextRecordRevision(account.id,entry);
        if(!recordBlocked(pending.get(entry)||record))pending.set(entry,{...record,recordRevision:rev});
      }
    }
    const remoteRawProfileRow=rows.find(r=>r.kind==="profile"&&r.record_id==="preferences")||null;
    if(remoteRawProfileRow){
      const obsRemoteRev=parsePositiveRevision(remoteRawProfileRow.payload?._profileRevision??remoteRawProfileRow.profileRevision);
      if(uid&&obsRemoteRev>0)observeRemoteProfileRevision(uid,obsRemoteRev);
    }
    const p=merged.get("profile:preferences");
    if(pending.has("profile:preferences")){
      const pendProf=pending.get("profile:preferences");
      const pendRev=parsePositiveRevision(pendProf?.profileRevision??pendProf?.profileUpdatedAt);
      if(pendRev>0){
        currentProfileRevision=pendRev;
        if(account?.id)observeProfileRevision(account.id,pendRev);
      }
      if(pendProf?.conflict)currentProfileConflict=true;
      if(pendProf?.holdReason)currentProfileHoldReason=pendProf.holdReason;
      profile=pendProf&&!pendProf.is_deleted?stripProfileTransportMeta(pendProf.payload):null;
      currentProfileState=pendProf?.is_deleted?"pending_clear":"pending_edit";
    }else if(currentProfileState==="acked_edit"||currentProfileState==="acked_clear"){
      const lastProfSeq=uid?(lastProfileMutationSeq.get(uid)||0):0;
      if(lastProfSeq>pullStartSeq){
        // Ignore stale in-flight pull response that started before the latest local profile edit/ACK (D2).
        if(currentProfileState==="acked_clear")profile=null;
      }else if(remoteHasProfileRow){
        const rawRemoteVal=p&&!p.is_deleted&&p.payload&&typeof p.payload==="object"&&!Array.isArray(p.payload)?copy(p.payload):null;
        const remoteRev=parsePositiveRevision(p?.payload?._profileRevision??p?.profileRevision);
        if(uid&&remoteRev>0)observeRemoteProfileRevision(uid,remoteRev);
        const remoteVal=rawRemoteVal?stripProfileTransportMeta(rawRemoteVal):null;
        const localIsClear=currentProfileState==="acked_clear"||profile===null;
        const remoteIsClear=Boolean(p?.is_deleted)||remoteVal===null;
        const sameVal=(localIsClear&&remoteIsClear)||(!localIsClear&&!remoteIsClear&&canonicalJson(stripProfileTransportMeta(profile))===canonicalJson(remoteVal));
        if(sameVal){
          profile=localIsClear?null:stripProfileTransportMeta(profile);
          currentProfileState=localIsClear?"acked_clear":"acked_edit";
          if(remoteRev>0){
            currentProfileRevision=Math.max(currentProfileRevision,remoteRev);
            if(uid){
              observeProfileRevision(uid,remoteRev);
              observeAckedProfileRevision(uid,remoteRev);
              if(typeof supabase?.rpc==="function")observeCasVerifiedProfileRevision(uid,remoteRev);
            }
          }
        }else if(remoteRev>0&&currentProfileRevision>0){
          if(remoteRev>currentProfileRevision){
            profile=remoteIsClear?null:remoteVal;
            currentProfileRevision=remoteRev;
            if(uid){
              observeProfileRevision(uid,remoteRev);
              observeAckedProfileRevision(uid,remoteRev);
              if(typeof supabase?.rpc==="function")observeCasVerifiedProfileRevision(uid,remoteRev);
            }
            currentProfileState=remoteIsClear?"acked_clear":"acked_edit";
          }else if(remoteRev===currentProfileRevision){
            // Equal revision with divergent payload: hold acknowledged local value and flag conflict (D2/D3).
            currentProfileConflict=true;
            currentProfileHoldReason="equal_revision_divergence";
          }
          // If remoteRev < currentProfileRevision, retain higher-revision acknowledged local profile.
        }else if(currentProfileRevision>0&&remoteRev===0){
          // Never allow an unversioned divergent remote row to overwrite an acknowledged edit/clear or inherit its revision (D2).
          currentProfileConflict=true;
          currentProfileHoldReason="unversioned_remote_divergence";
        }else{
          profile=remoteIsClear?null:remoteVal;
          currentProfileState=profile?"acked_edit":"acked_clear";
        }
      }else if(currentProfileState==="acked_clear"){
        profile=null;
      }
    }else if(remoteHasProfileRow){
      const rawRemoteVal=p&&!p.is_deleted&&p.payload&&typeof p.payload==="object"&&!Array.isArray(p.payload)?copy(p.payload):null;
      const remoteRev=parsePositiveRevision(p?.payload?._profileRevision??p?.profileRevision);
      if(uid&&remoteRev>0)observeRemoteProfileRevision(uid,remoteRev);
      profile=rawRemoteVal?stripProfileTransportMeta(rawRemoteVal):null;
      if(remoteRev>0){
        currentProfileRevision=Math.max(currentProfileRevision,remoteRev);
        if(uid){
          observeProfileRevision(uid,remoteRev);
          observeAckedProfileRevision(uid,remoteRev);
          if(typeof supabase?.rpc==="function")observeCasVerifiedProfileRevision(uid,remoteRev);
        }
      }
      currentProfileState=profile?"remote_present":"remote_empty";
    }else{
      profile=null;
      currentProfileState="omitted";
    }
    lastSnapshot=copy(state);
    lastProfile=profile?copy(profile):null;
    saveCache();
    refreshDisplay();
  }
  async function pull(){
    if(!account||!cacheHydrated||fetching)return;
    const token=epoch,uid=account.id,wasReady=ready;
    const pullStartSeq=syncMutationSeq;
    fetching=true;
    const rows=[];
    try {
      for(let offset=0;;offset+=500){
        const {data,error}=await supabase.from("matchlatch_records")
          .select("kind,record_id,payload,is_deleted,updated_at")
          .eq("user_id",uid).order("record_id").order("kind").range(offset,offset+499);
        if(error)throw error;
        if(!current(uid,token))return;
        rows.push(...(data||[]));
        if(!data||data.length<500)break;
      }
      if(!current(uid,token))return;
      ready=true;
      mergeWithPending(rows,pullStartSeq);
      notify(state.recordConflicts?.length?"Record changes have unresolved conflicts; originals are retained and affected records will not sync.":currentProfileConflict?"Profile changes have an unresolved conflict across sessions; review and save your preferences to resolve before syncing.":pending.size||photos.size?"Syncing your changes…":cacheFailed?"Cloud synced for this session, but browser cache storage is unavailable.":"Cloud sync finished for your current permitted closet snapshot. Unverified merchant details may be removed on sync or reload.");
    }catch(e){
      if(current(uid,token)){
        ready=wasReady;
        notify("Cloud unavailable. Saved changes will retry when connected.");
      }
      console.warn("MATCHLATCH cloud read",e?.message||e);
    }finally{if(current(uid,token))fetching=false;}
  }
  const afterQueue=()=>{
    const saved=saveCache();
    clearTimeout(timer);
    if(cacheHydrated)timer=setTimeout(()=>void flush(),350);
    return saved;
  };
  function queueState(newState){
    if(!account)return false;
    hooks.archiveImportedOriginals?.(account.id,newState);
    const heldConflicts=mergeRecordConflicts(state.recordConflicts,newState?.recordConflicts);
    const heldNotes=extractSnapshotPreservedNotes({state},{state:newState});
    newState=stripOpaqueLooks(lifecycle.sanitizeState(newState,state,{allowRetained:false}));
    newState.recordConflicts=heldConflicts;
    const mergedNotes=extractSnapshotPreservedNotes({state:{preservedHistoricalNotes:heldNotes}},{state:newState});
    if(Object.keys(mergedNotes).length)newState.preservedHistoricalNotes=mergedNotes;
    const previous=mapState(lastSnapshot),next=mapState(newState);
    const allKeys=new Set([...previous.keys(),...next.keys()]);
    const mutSeq=nextMutationSeq();
    const ownerRecSeq=getOwnerRecordMap(recordMutationSeq,account.id);
    for(const entry of allKeys){
      const prev=previous.get(entry),now=next.get(entry);
      if(recordBlocked(pending.get(entry)||now||prev,newState)){
        const candidate=now||{...prev,is_deleted:true};
        newState.recordConflicts=mergeRecordConflicts(newState.recordConflicts,[{key:entry,local:copy(pending.get(entry)||prev||null),remote:copy(candidate),reason:"queued_while_unresolved"}]);
        continue;
      }
      if(now&&JSON.stringify(now.payload)!==JSON.stringify(prev?.payload)){
        const rev=nextRecordRevision(account.id,entry);
        ownerRecSeq.set(entry,mutSeq);
        const payloadWithRev={...now.payload,_recordRevision:rev};
        if(Array.isArray(newState?.[now.kind])){
          const idx=newState[now.kind].findIndex(item=>item?.id===now.record_id);
          if(idx>=0)newState[now.kind][idx]=payloadWithRev;
        }
        pending.set(entry,{...now,payload:payloadWithRev,recordRevision:rev});
      }else if(prev&&!now){
        const rev=nextRecordRevision(account.id,entry);
        ownerRecSeq.set(entry,mutSeq);
        pending.set(entry,{...prev,payload:{id:prev.record_id,_recordRevision:rev},is_deleted:true,recordRevision:rev});
      }
    }
    state=copy(newState);lastSnapshot=copy(newState);
    if(!cacheHydrated)dirtyBeforeHydration=true;
    return afterQueue();
  }
  const profileClockQuarantined=value=>{
    const profile=value?.styleProfileV12;
    if(!profile||!Object.prototype.hasOwnProperty.call(profile,'quarantinedRemoteClocks'))return false;
    const q=profile.quarantinedRemoteClocks;
    return !Array.isArray(q)||q.length>0;
  };
  const profileRoundVersionQuarantined=value=>{
    const profile=value?.styleProfileV12;
    if(!profile||typeof profile!=="object")return false;
    if(profile.storageHoldQuarantined===true)return true;
    const envs=profile.quarantinedRoundEnvelopes;
    if(envs&&typeof envs==="object"&&(Array.isArray(envs)||Object.keys(envs).length>0))return true;
    const rounds=profile.thisOrThatRounds;
    if(!rounds||typeof rounds!=="object"||Array.isArray(rounds))return false;
    return Object.values(rounds).some(r=>Boolean(r&&(r.versionQuarantined===true||r.unknownRoundId===true)));
  };
  function isMissingCasRpcError(err){
    if(!err)return false;
    const msg=String(err?.message||err?.details||err?.hint||"");
    return err.code==="PGRST202"||err.code==="42883"||err.status===404||
      (/matchlatch_upsert_profile_cas/i.test(msg)&&/(not found|does not exist|schema cache|undefined function|could not find|permission denied)/i.test(msg));
  }
  function queueProfile(newProfile,options={}){
    if(profileClockQuarantined(newProfile)||profileRoundVersionQuarantined(newProfile))return false;
    if(newProfile?.styleProfileV12&&(newProfile.styleProfileV12.ownerId!==account?.id||newProfile.styleProfileV12.mergeConflicts?.length))return false;
    if(!account)return false;
    const prevPending=pending.get("profile:preferences")||null;
    const activeCasConflict=retainedProfileConflicts.get(account.id)||prevPending?.conflictDetail||null;
    const next=newProfile&&typeof newProfile==="object"&&!Array.isArray(newProfile)?stripProfileTransportMeta(newProfile):null;
    if(next&&next.styleProfileV12===undefined&&profile&&typeof profile==="object"&&profile.styleProfileV12&&typeof profile.styleProfileV12==="object"){
      next.styleProfileV12=copy(profile.styleProfileV12);
    }
    const requiresConditionalCas=true;
    const hasExplicitState=currentProfileState==="pending_edit"||currentProfileState==="pending_clear"||currentProfileState==="acked_edit"||currentProfileState==="acked_clear"||currentProfileState==="remote_present";
    if(!currentProfileConflict&&(cacheHydrated||profileEditedBeforeHydration)&&hasExplicitState&&canonicalJson(next)===canonicalJson(stripProfileTransportMeta(lastProfile)))return !cacheFailed;
    const explicitExp=options&&options.expectedRevision!==undefined&&options.expectedRevision!==null
      ? parseNonNegativeRevision(options.expectedRevision)
      : null;
    const observedRemote=remoteObservedProfileRevisions.get(account.id)||0;
    const syncedBase=Math.max(
      parseNonNegativeRevision(ackedProfileRevisions.get(account.id)),
      parseNonNegativeRevision(observedRemote),
      (currentProfileState==="acked_edit"||currentProfileState==="acked_clear"||currentProfileState==="remote_present"||currentProfileState==="remote_empty")
        ? parseNonNegativeRevision(currentProfileRevision)
        : 0
    );
    let expectedRevision;
    if(explicitExp!==null){
      expectedRevision=explicitExp;
    }else if(activeCasConflict&&!options?.conflictResolved){
      expectedRevision=parseNonNegativeRevision(activeCasConflict.expectedRevision);
    }else if(prevPending&&prevPending.expectedRevision!==undefined){
      expectedRevision=parseNonNegativeRevision(prevPending.expectedRevision);
    }else{
      expectedRevision=syncedBase;
    }
    const rev=Math.max(nextProfileRevision(account.id),expectedRevision+1);
    const mutSeq=nextMutationSeq();
    lastProfileMutationSeq.set(account.id,mutSeq);
    profile=next;lastProfile=copy(next);
    currentProfileRevision=rev;
    currentProfileState=next?"pending_edit":"pending_clear";
    let retainedConflictEntry=null;
    if(activeCasConflict&&!options?.conflictResolved&&requiresConditionalCas){
      currentProfileConflict=true;
      currentProfileHoldReason="stale_expected_revision";
      retainedConflictEntry={
        ...activeCasConflict,
        failedAttempt:activeCasConflict.failedAttempt||activeCasConflict.local,
        local:{
          isDeleted:!next,
          revision:rev,
          payload:next?copy(next):null
        },
        detectedAt:rev
      };
      retainedProfileConflicts.set(account.id,retainedConflictEntry);
    }else{
      currentProfileConflict=false;
      currentProfileHoldReason=null;
      retainedProfileConflicts.delete(account.id);
    }
    pending.set("profile:preferences",{
      kind:"profile",record_id:"preferences",
      payload:next?{...next,_profileRevision:rev}:{},is_deleted:!next,
      profileRevision:rev,
      profileUpdatedAt:rev,
      expectedRevision,
      ...(requiresConditionalCas?{requiresConditionalCas:true}:{}),
      ...(retainedConflictEntry?{conflict:true,conflictHeld:true,holdReason:"stale_expected_revision",conflictDetail:retainedConflictEntry}:{})
    });
    if(!cacheHydrated){
      dirtyBeforeHydration=true;
      profileEditedBeforeHydration=true;
    }
    const canonical=hooks.applyProfile?.(profile?copy(profile):null);
    if(canonical?.mergeConflicts?.length){
      currentProfileConflict=true;
      currentProfileHoldReason="local_merge_conflict";
    }
    hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,null));
    return afterQueue();
  }
  async function verifyWriteFence(uid,token,expectedPayload=null){
    if(!uid||!current(uid,token))return {ok:false,accessToken:null};
    if(typeof hooks?.isSessionCurrent==="function"&&hooks.isSessionCurrent(uid)!==true){
      return {ok:false,accessToken:null};
    }
    if(expectedPayload?.styleProfileV12&&expectedPayload.styleProfileV12.ownerId!==uid){
      return {ok:false,accessToken:null};
    }
    let accessToken=currentSessionAccessToken;
    if(typeof supabase?.auth?.getSession==="function"){
      let sessRes=null;
      try{sessRes=await supabase.auth.getSession();}catch{return {ok:false,accessToken:null};}
      const sess=sessRes?.data?.session||null;
      if(!current(uid,token)||!sess?.user?.id||sess.user.id!==uid){
        return {ok:false,accessToken:null};
      }
      if(typeof hooks?.isSessionCurrent==="function"&&hooks.isSessionCurrent(uid)!==true){
        return {ok:false,accessToken:null};
      }
      if(typeof sess.access_token==="string"&&sess.access_token){
        accessToken=sess.access_token;
        currentSessionAccessToken=accessToken;
      }
    }
    return {ok:true,accessToken};
  }
  function bindBuilderAuth(req,accessToken){
    return accessToken&&req&&typeof req.setHeader==="function"?req.setHeader("Authorization","Bearer "+accessToken):req;
  }
  async function uploadPhotos(uid,token){
    for(const id of [...photos]){
      if(!current(uid,token))return;
      try {
        const data=await hooks.loadAccountPhoto(accountPhotoKey(uid,id));
        const photoFence=await verifyWriteFence(uid,token);
        if(!photoFence.ok)return;
        if(!data || !data.startsWith("data:image/jpeg;base64,"))continue;
        const blob=await(await fetch(data)).blob();
        const postBlobFence=await verifyWriteFence(uid,token);
        if(!postBlobFence.ok)return;
        const {error}=await supabase.storage.from(BUCKET)
          .upload(photoPath(uid,id),blob,{contentType:"image/jpeg",upsert:true,cacheControl:"3600"});
        if(error)throw error;
        if(current(uid,token)){
          photos.delete(id);
          const held=retainedRecovery.get(uid);
          if(held&&Array.isArray(held.photos))held.photos=held.photos.filter(x=>x!==id);
        }
      }catch(e){
        console.warn("MATCHLATCH photo sync",e?.message||e);
      }
    }
  }
  async function flush(){
    if(!account||!cacheHydrated||syncing)return;
    syncing=true;const uid=account.id,token=epoch;
    let fencedOut=false;
    try {
      const hasBlockedProfileConflict=pending.has("profile:preferences")&&(
        currentProfileConflict||Boolean(pending.get("profile:preferences")?.conflict)||profileClockQuarantined(pending.get("profile:preferences")?.payload)||profileRoundVersionQuarantined(pending.get("profile:preferences")?.payload)
      );
      const conflictKeys=new Set(mergeRecordConflicts(state.recordConflicts).map(c=>c.key));
      const batch=[...pending.values()].filter(x=>!x.conflict&&!x.conflictHeld&&!conflictKeys.has('*')&&!conflictKeys.has(key(x.kind,x.record_id))&&!profileClockQuarantined(x.payload)&&!profileRoundVersionQuarantined(x.payload)&&!(
        x.kind==="profile"&&x.record_id==="preferences"&&(currentProfileConflict||Boolean(x.conflict))
      ));
      if(batch.length) {
        const nonProfileBatch=batch.filter(x=>!(x.kind==="profile"&&x.record_id==="preferences"));
        const profileChange=batch.find(x=>x.kind==="profile"&&x.record_id==="preferences")||null;
        const markBatchAcked=ackedList=>{
          if(!current(uid,token)||!ackedList.length)return;
          const ackSeq=nextMutationSeq();
          const ownerRecSeq=getOwnerRecordMap(recordMutationSeq,uid);
          for(const change of ackedList){
            const k=key(change.kind,change.record_id);
            const changeRev=parsePositiveRevision(change.recordRevision);
            if(recordBlocked(pending.get(k)||change))continue;
            if(k!=="profile:preferences"){
              ownerRecSeq.set(k,ackSeq);
              if(changeRev>0)observeAckedRecordRevision(uid,k,changeRev,Boolean(change.is_deleted));
            }
            const currentPending=pending.get(k);
            const currentRev=parsePositiveRevision(currentPending?.recordRevision);
            const isExactOrOlderProfile=k==="profile:preferences"&&currentPending&&(
              currentPending===change||
              parsePositiveRevision(currentPending.profileRevision)<=parsePositiveRevision(change.profileRevision??change.profileUpdatedAt)
            );
            if(currentPending===change||isExactOrOlderProfile||(currentPending&&changeRev>0&&currentRev>0&&currentRev<=changeRev)){
              pending.delete(k);
              if(k==="profile:preferences"){
                lastProfileMutationSeq.set(uid,ackSeq);
                const ackRev=parsePositiveRevision(change.profileRevision??change.profileUpdatedAt)||currentProfileRevision;
                if(ackRev>0){
                  currentProfileRevision=ackRev;
                  observeProfileRevision(uid,ackRev);
                  observeAckedProfileRevision(uid,ackRev);
                }
                currentProfileState=change.is_deleted?"acked_clear":"acked_edit";
                currentProfileHoldReason=null;
              }
              const held=retainedRecovery.get(uid);
              if(held&&Array.isArray(held.pending)){
                held.pending=held.pending.filter(x=>key(x.kind,x.record_id)!==k);
                if(k==="profile:preferences"){
                  held.profileState=change.is_deleted?"acked_clear":"acked_edit";
                }else if(changeRev>0){
                  if(!held.ackedRecordRevisions||typeof held.ackedRecordRevisions!=="object")held.ackedRecordRevisions={};
                  held.ackedRecordRevisions[k]=Math.max(parsePositiveRevision(held.ackedRecordRevisions[k]),changeRev);
                  if(!held.recordRevisions||typeof held.recordRevisions!=="object")held.recordRevisions={};
                  held.recordRevisions[k]=Math.max(parsePositiveRevision(held.recordRevisions[k]),changeRev);
                  if(change.is_deleted){
                    if(!held.ackedDeletedRecords||typeof held.ackedDeletedRecords!=="object")held.ackedDeletedRecords={};
                    held.ackedDeletedRecords[k]=Math.max(parsePositiveRevision(held.ackedDeletedRecords[k]),changeRev);
                  }
                }
              }
            }
          }
        };

        if(nonProfileBatch.length){
          const nonProfFence=await verifyWriteFence(uid,token);
          if(!nonProfFence.ok){fencedOut=true;return;}
          const {error}=await bindBuilderAuth(supabase.from("matchlatch_records").upsert(
            nonProfileBatch.map(x=>({
              user_id:uid,kind:x.kind,record_id:x.record_id,
              payload:x.is_deleted
                ? {id:x.record_id,_recordRevision:x.recordRevision||0}
                : x.payload,
              is_deleted:x.is_deleted
            })),
            {onConflict:"user_id,kind,record_id"}
          ),nonProfFence.accessToken);
          if(error)throw error;
          markBatchAcked(nonProfileBatch);
        }

        if(profileChange){
          if(!current(uid,token)){fencedOut=true;return;}
          const expectedRev=parseNonNegativeRevision(profileChange.expectedRevision);
          const newRev=parsePositiveRevision(profileChange.profileRevision??profileChange.profileUpdatedAt)||Math.max(1,expectedRev+1);
          const wirePayload=profileChange.is_deleted
            ? {_profileRevision:newRev}
            : (profileChange.payload&&typeof profileChange.payload==="object"
                ? {...profileChange.payload,_profileRevision:newRev}
                : {_profileRevision:newRev});
          const hasRpc=typeof supabase?.rpc==="function";
          if(hasRpc){
            const profFence=await verifyWriteFence(uid,token,wirePayload);
            if(!profFence.ok){fencedOut=true;return;}
            const {data:casData,error:casErr}=await bindBuilderAuth(supabase.rpc("matchlatch_upsert_profile_cas",{
              p_expected_user_id:uid,
              p_expected_revision:expectedRev,
              p_new_revision:newRev,
              p_payload:wirePayload,
              p_is_deleted:Boolean(profileChange.is_deleted)
            }),profFence.accessToken);
            if(casErr){
              if(isMissingCasRpcError(casErr)){
                if(current(uid,token)){
                  currentProfileHoldReason="cas_rpc_unavailable";
                  const curPend=pending.get("profile:preferences");
                  if(curPend)curPend.holdReason="cas_rpc_unavailable";
                  saveCache();
                  hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,casErr.message||"Conditional profile CAS RPC unavailable"));
                  notify("Cloud profile save held on this device until conditional CAS RPC is available.");
                }
                if(current(uid,token))syncing=false;
                return;
              }
              throw casErr;
            }
            if(!casData||typeof casData!=="object"){
              throw new Error("Conditional profile CAS RPC returned invalid response");
            }
            if(casData.conflict===true){
              if(current(uid,token)){
                const remoteRev=parsePositiveRevision(casData.current_revision);
                if(remoteRev>0){
                  observeProfileRevision(uid,remoteRev);
                  observeRemoteProfileRevision(uid,remoteRev);
                  observeAckedProfileRevision(uid,remoteRev);
                }
                const remoteIsDeleted=Boolean(casData.current_is_deleted);
                const remotePayload=casData.current_payload&&typeof casData.current_payload==="object"&&!Array.isArray(casData.current_payload)
                  ? stripProfileTransportMeta(casData.current_payload)
                  : null;
                const curPend=pending.get("profile:preferences");
                const hasNewerPending=Boolean(
                  curPend&&curPend!==profileChange&&parsePositiveRevision(curPend.profileRevision)>newRev
                );
                const failedAttempt={
                  isDeleted:Boolean(profileChange.is_deleted),
                  revision:newRev,
                  expectedRevision:expectedRev,
                  payload:profileChange.is_deleted?null:stripProfileTransportMeta(profileChange.payload)
                };
                const activeLocalIsDeleted=hasNewerPending?Boolean(curPend.is_deleted):Boolean(profileChange.is_deleted);
                const activeLocalRevision=hasNewerPending?parsePositiveRevision(curPend.profileRevision):newRev;
                const activeLocalPayload=activeLocalIsDeleted
                  ? null
                  : stripProfileTransportMeta(hasNewerPending?curPend.payload:profileChange.payload);
                const conflictRecord={
                  reason:"stale_expected_revision",
                  expectedRevision:expectedRev,
                  currentRevision:remoteRev,
                  failedAttempt,
                  local:{
                    isDeleted:activeLocalIsDeleted,
                    revision:activeLocalRevision,
                    payload:activeLocalPayload
                  },
                  remote:{
                    isDeleted:remoteIsDeleted,
                    revision:remoteRev,
                    payload:remotePayload
                  },
                  detectedAt:activeLocalRevision
                };
                retainedProfileConflicts.set(uid,conflictRecord);
                currentProfileConflict=true;
                currentProfileHoldReason="stale_expected_revision";
                if(curPend){
                  curPend.conflict=true;
                  curPend.conflictHeld=true;
                  curPend.holdReason="stale_expected_revision";
                  curPend.conflictDetail=conflictRecord;
                }
                saveCache();
                hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,"Profile conflict: remote revision is "+remoteRev+" (expected "+expectedRev+")."));
                notify("Cloud save blocked: another session already updated your profile to revision "+remoteRev+". Local changes remain held safely for review.");
              }
              if(current(uid,token))syncing=false;
              return;
            }
            if(casData.ok!==true||casData.applied!==true){
              throw new Error("Conditional profile CAS write was not applied");
            }
            if(current(uid,token)){
              const confirmedRev=parsePositiveRevision(casData.current_revision)||newRev;
              observeCasVerifiedProfileRevision(uid,confirmedRev);
              retainedProfileConflicts.delete(uid);
              currentProfileConflict=false;
              currentProfileHoldReason=null;
              const curPend=pending.get("profile:preferences");
              if(curPend&&curPend!==profileChange&&parsePositiveRevision(curPend.profileRevision)>newRev&&
                 parseNonNegativeRevision(curPend.expectedRevision)===expectedRev){
                curPend.expectedRevision=confirmedRev;
              }
              markBatchAcked([{...profileChange,profileRevision:confirmedRev,profileUpdatedAt:confirmedRev}]);
            }
          }else{
            // Fail closed for ALL profile:preferences writes when conditional CAS RPC is unavailable
            // (eliminating the remaining legacy direct matchlatch_records profile upsert path).
            if(current(uid,token)){
              currentProfileHoldReason="cas_rpc_unavailable";
              const curPend=pending.get("profile:preferences");
              if(curPend)curPend.holdReason="cas_rpc_unavailable";
              saveCache();
              hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,"Conditional profile CAS RPC is unavailable"));
              notify("Cloud profile save held on this device until conditional CAS RPC is available.");
            }
            if(current(uid,token))syncing=false;
            return;
          }
        }
      }
      if(current(uid,token))await uploadPhotos(uid,token);
      if(current(uid,token)){
        saveCache();
        hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(false,null));
        notify(state.recordConflicts?.length
          ? "Record changes have unresolved conflicts; originals are retained and affected records will not sync."
          : hasBlockedProfileConflict||currentProfileConflict
          ? "Profile changes have an unresolved conflict across sessions; review and save your preferences to resolve before syncing."
          : currentProfileHoldReason==="cas_rpc_unavailable"
          ? "Cloud profile save held on this device until conditional CAS RPC is available."
          : pending.size||photos.size
            ? "Some changes are waiting to sync."
            : cacheFailed
              ? "Cloud synced for this session, but browser cache storage is unavailable."
              : "Cloud sync finished for your current permitted closet snapshot. Unverified merchant details may be removed on sync or reload.");
      }
    }catch(e){
      if(current(uid,token)){
        hooks.onProfileSyncChange?.(profileSyncStatusSnapshot(true,e?.message||"Cloud write failed"));
        notify("Cloud sync could not finish. Some changes may not be saved; keep this session open while retry continues.");
      }
      console.warn("MATCHLATCH cloud write",e?.message||e);
    }finally{
      if(current(uid,token)){
        syncing=false;
        const sessionOk=typeof hooks?.isSessionCurrent==="function"?hooks.isSessionCurrent(uid)===true:true;
        const hasRetryablePending=!fencedOut&&sessionOk&&[...pending.values()].some(x=>!recordBlocked(x)&&!profileClockQuarantined(x.payload)&&!(x.kind==="profile"&&x.record_id==="preferences"&&(currentProfileConflict||currentProfileHoldReason==="cas_rpc_unavailable")));
        if(!fencedOut&&sessionOk&&(hasRetryablePending||photos.size)) {
          // Retry later, not in a tight loop.
          clearTimeout(timer);timer=setTimeout(()=>void flush(),15000);
        }
      }
    }
  }
  async function setUser(user){
    const previous=account;
    const nextAccount=user?.id?{id:user.id,email:user.email}:null;
    const nextUid=nextAccount?.id||null;
    const wasHydrated=cacheHydrated;
    const hadLiveEdits=dirtyBeforeHydration||pending.size>0||photos.size>0||profileEditedBeforeHydration;
    let outgoingId=null,outgoingSnap=null;
    if(previous&&(wasHydrated||hadLiveEdits)){
      // Capture owner-bound delta into memory synchronously before clearing session visibility.
      outgoingId=previous.id;
      if(!wasHydrated)dirtyBeforeHydration=true;
      outgoingSnap=wasHydrated
        ? mergeRecoverySnapshots(retainedRecovery.get(outgoingId)||null,buildLiveDelta(cacheFailed))
        : buildUnhydratedHeldSnapshot(outgoingId,cacheFailed);
      if(outgoingSnap){
        outgoingSnap.hydrated=Boolean(wasHydrated);
        retainedRecovery.set(outgoingId,outgoingSnap);
      }
    }
    // Establish transition epoch and isolate session state BEFORE any await.
    const token=++epoch;
    clearTimeout(timer);clearInterval(interval);
    account=nextAccount;
    cacheHydrated=false;dirtyBeforeHydration=false;profileEditedBeforeHydration=false;
    transitionStorageState="ok";
    ready=false;syncing=false;fetching=false;cacheFailed=false;
    currentProfileRevision=0;currentProfileState="omitted";currentProfileConflict=false;currentProfileHoldReason=null;
    currentSessionAccessToken=typeof user?.access_token==="string"&&user.access_token?user.access_token:null;
    pending=new Map();photos=new Set();state=blank();lastSnapshot=blank();profile=null;lastProfile=null;
    if(outgoingId){
      const outgoingDiskRead=inspectDiskCache(outgoingId);
      let rawOutgoingIdb=null,outgoingIdbThrew=false;
      if(hooks.loadAccountRecovery){
        try{rawOutgoingIdb=await hooks.loadAccountRecovery(outgoingId);}catch{outgoingIdbThrew=true;}
      }
      const outgoingIdbRead=outgoingIdbThrew
        ? {ok:false,status:"failed",snapshot:null}
        : unwrapRecoveryReadResult(rawOutgoingIdb);
      if(!outgoingDiskRead.ok||!outgoingIdbRead.ok||unreadableRecoveryOwners.has(outgoingId)||!isValidRecoverySnapshot(outgoingSnap)){
        unreadableRecoveryOwners.add(outgoingId);
        const readableStored=reconcileStoredRecovery(
          outgoingDiskRead.ok?outgoingDiskRead.snapshot:null,
          outgoingIdbRead.ok?outgoingIdbRead.snapshot:null
        );
        const heldOutgoing=isValidRecoverySnapshot(outgoingSnap)
          ? (mergeRecoverySnapshots(readableStored,outgoingSnap)||outgoingSnap)
          : readableStored;
        if(heldOutgoing){
          heldOutgoing.cacheFailed=true;
          retainedRecovery.set(outgoingId,heldOutgoing);
          observeProfileRevision(outgoingId,describeSnapshotProfile(heldOutgoing).revision);
        }
        transitionStorageState="failed";
        if(!current(nextUid,token))return {committed:false,stale:true,uid:nextUid,token,storageState:transitionStorageState};
      }else{
        const storedOutgoing=reconcileStoredRecovery(outgoingDiskRead.snapshot,outgoingIdbRead.snapshot);
        const reconciledOutgoing=mergeRecoverySnapshots(storedOutgoing,outgoingSnap);
        if(!isValidRecoverySnapshot(reconciledOutgoing)){
          transitionStorageState="failed";
        }else{
          reconciledOutgoing.hydrated=Boolean(wasHydrated||outgoingIdbRead.snapshot?.hydrated);
          observeProfileRevision(outgoingId,describeSnapshotProfile(reconciledOutgoing).revision);
          let outgoingSavedLocal=false;
          try{
            localStorage.setItem(cacheKey(outgoingId),serializeCacheSnapshot(reconciledOutgoing));
            outgoingSavedLocal=true;
          }catch{
            outgoingSavedLocal=false;
          }
          let outgoingSavedIdb=true;
          if(hooks.saveAccountRecovery){
            try{outgoingSavedIdb=(await hooks.saveAccountRecovery(outgoingId,reconciledOutgoing))===true;}
            catch{outgoingSavedIdb=false;}
          }else{
            outgoingSavedIdb=outgoingSavedLocal;
          }
          if(!outgoingSavedIdb){
            unreadableRecoveryOwners.add(outgoingId);
            reconciledOutgoing.cacheFailed=true;
            retainedRecovery.set(outgoingId,reconciledOutgoing);
            transitionStorageState="failed";
          }else{
            archiveSnapshotLooks(outgoingId,outgoingDiskRead.snapshot);
            archiveSnapshotLooks(outgoingId,outgoingIdbRead.snapshot);
            archiveSnapshotLooks(outgoingId,outgoingSnap);
            archiveSnapshotLooks(outgoingId,reconciledOutgoing);
            if(!outgoingSavedLocal){
              reconciledOutgoing.cacheFailed=true;
              retainedRecovery.set(outgoingId,reconciledOutgoing);
              transitionStorageState="fallback";
            }else{
              reconciledOutgoing.cacheFailed=false;
              if(wasHydrated)retainedRecovery.delete(outgoingId);
              else retainedRecovery.set(outgoingId,reconciledOutgoing);
              transitionStorageState="ok";
            }
          }
        }
        if(!current(nextUid,token))return {committed:false,stale:true,uid:nextUid,token,storageState:transitionStorageState};
      }
    }
    if(previous&&previous.id!==nextUid){
      try{await hooks.clearAccountPhotos?.(previous.id);}catch{}
      if(!current(nextUid,token))return {committed:false,stale:true,uid:nextUid,token,storageState:transitionStorageState};
    }
    if(!account){
      if(!current(null,token))return {committed:false,stale:true,uid:null,token,storageState:transitionStorageState};
      const committedStorageState=transitionStorageState;
      notify(committedStorageState==="failed"
        ? "Session closed, but browser storage could not durably save pending account changes. Keep this tab open and sign back in to finish syncing."
        : committedStorageState==="fallback"
          ? "Session closed. Browser localStorage was full; pending account recovery metadata was preserved in fallback device storage."
          : "guest");
      hooks.setGuest();
      return {committed:true,stale:false,uid:null,token,storageState:committedStorageState};
    }
    const uid=account.id;
    if(!currentSessionAccessToken&&typeof supabase?.auth?.getSession==="function"){
      try{
        const sRes=await supabase.auth.getSession();
        if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
        const sess=sRes?.data?.session||null;
        if(sess?.user?.id===uid&&typeof sess.access_token==="string"&&sess.access_token){
          currentSessionAccessToken=sess.access_token;
        }
      }catch{}
      if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
    }
    let rawIdb=null,idbThrew=false;
    if(hooks.loadAccountRecovery){
      try{rawIdb=await hooks.loadAccountRecovery(uid);}catch{idbThrew=true;}
    }
    const idbRead=idbThrew
      ? {ok:false,status:"failed",snapshot:null}
      : unwrapRecoveryReadResult(rawIdb);
    if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
    const diskRead=inspectDiskCache(uid);
    const liveDelta=(dirtyBeforeHydration||pending.size>0||photos.size>0||profileEditedBeforeHydration)?buildLiveDelta(cacheFailed):null;
    const memCache=mergeRecoverySnapshots(retainedRecovery.get(uid)||null,liveDelta);
    const incomingReadFailed=!idbRead.ok||!diskRead.ok;
    const storedCache=reconcileStoredRecovery(
      diskRead.ok?diskRead.snapshot:null,
      idbRead.ok?idbRead.snapshot:null
    );
    const cache=mergeRecoverySnapshots(storedCache,memCache);
    if(cache){
      if(cache.recordRevisions&&typeof cache.recordRevisions==="object"){
        for(const [entryKey,rev] of Object.entries(cache.recordRevisions)){
          observeRecordRevision(uid,entryKey,rev);
        }
      }
      if(cache.ackedRecordRevisions&&typeof cache.ackedRecordRevisions==="object"){
        for(const [entryKey,rev] of Object.entries(cache.ackedRecordRevisions)){
          const isDel=parsePositiveRevision(cache.ackedDeletedRecords?.[entryKey])>=parsePositiveRevision(rev);
          observeAckedRecordRevision(uid,entryKey,rev,isDel);
        }
      }
      if(cache.ackedDeletedRecords&&typeof cache.ackedDeletedRecords==="object"){
        for(const [entryKey,rev] of Object.entries(cache.ackedDeletedRecords)){
          observeAckedRecordRevision(uid,entryKey,rev,true);
        }
      }
      if(parsePositiveRevision(cache.ackedProfileRevision)>0){
        observeAckedProfileRevision(uid,cache.ackedProfileRevision);
      }
      for(const k of KINDS)state[k]=Array.isArray(cache.state?.[k])?cache.state[k]:[];
      state=stripOpaqueLooks(lifecycle.sanitizeState(state));
      state.recordConflicts=mergeRecordConflicts(cache.state?.recordConflicts);
      const mergedNotes=extractSnapshotPreservedNotes(cache,{state});
      if(Object.keys(mergedNotes).length)state.preservedHistoricalNotes=mergedNotes;
      lastSnapshot=copy(state);
      pending=new Map((cache.pending||[]).filter(x=>x?.kind&&x.record_id).map(x=>[key(x.kind,x.record_id),x]));
      for(const [entryKey,change] of pending.entries()){
        if(change.kind!=="profile"){
          const existingRev=parsePositiveRevision(change.recordRevision);
          const rev=existingRev>0?existingRev:nextRecordRevision(uid,entryKey);
          observeRecordRevision(uid,entryKey,rev);
          change.recordRevision=rev;
        }
        if(change.is_deleted){
          change.payload={id:change.record_id};
        }else if(change.kind!=="profile"){
          const wrapped={[change.kind]:[change.payload]};
          change.payload=lifecycle.sanitizeState(wrapped,state,{allowRetained:false})[change.kind][0];
          if(change.kind==="looks")stripOpaqueLooks({looks:[change.payload]});
          if(change.recordRevision>0&&change.payload&&typeof change.payload==="object"){
            change.payload={...change.payload,_recordRevision:change.recordRevision};
          }
        }
      }
      photos=new Set(cache.photos||[]);
      const profDesc=describeSnapshotProfile(cache);
      if(profDesc.present){
        profile=profDesc.isClear?null:(profDesc.value&&typeof profDesc.value==="object"?profDesc.value:null);
        lastProfile=copy(profile);
        currentProfileRevision=profDesc.revision;
        currentProfileState=profDesc.state;
        currentProfileConflict=Boolean(profDesc.conflict);
        observeProfileRevision(uid,profDesc.revision);
        if(profDesc.state==="acked_edit"||profDesc.state==="acked_clear"){
          observeAckedProfileRevision(uid,profDesc.revision);
        }
      }else{
        profile=null;
        lastProfile=null;
        currentProfileRevision=0;
        currentProfileState="omitted";
        currentProfileConflict=false;
      }
    }
    cacheHydrated=true;dirtyBeforeHydration=false;profileEditedBeforeHydration=false;
    if(incomingReadFailed){
      unreadableRecoveryOwners.add(uid);
      cacheFailed=true;
      transitionStorageState="failed";
      const heldSnap=cache||buildLiveDelta(true);
      if(heldSnap){
        heldSnap.hydrated=true;
        heldSnap.cacheFailed=true;
        retainedRecovery.set(uid,heldSnap);
      }
    }else{
      unreadableRecoveryOwners.delete(uid);
      const hydratedSaved=saveCache({skipIdbWrite:true});
      const hydratedSnap=buildCurrentSnapshot(!hydratedSaved);
      let idbSaved=true;
      if(hooks.saveAccountRecovery&&isValidRecoverySnapshot(hydratedSnap)){
        try{idbSaved=(await hooks.saveAccountRecovery(uid,hydratedSnap))===true;}
        catch{idbSaved=false;}
      }else if(!hydratedSaved){
        idbSaved=false;
      }
      if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
      if(!idbSaved){
        unreadableRecoveryOwners.add(uid);
        cacheFailed=true;
        transitionStorageState="failed";
        if(hydratedSnap){
          hydratedSnap.cacheFailed=true;
          retainedRecovery.set(uid,hydratedSnap);
        }
      }else{
        if(diskRead.ok&&diskRead.snapshot)archiveSnapshotLooks(uid,diskRead.snapshot);
        if(idbRead.ok&&idbRead.snapshot)archiveSnapshotLooks(uid,idbRead.snapshot);
        if(retainedRecovery.has(uid))archiveSnapshotLooks(uid,retainedRecovery.get(uid));
        if(cache)archiveSnapshotLooks(uid,cache);
        if(!hydratedSaved){
          cacheFailed=true;
          if(transitionStorageState==="ok")transitionStorageState="fallback";
          if(hydratedSnap){
            hydratedSnap.cacheFailed=true;
            retainedRecovery.set(uid,hydratedSnap);
          }
        }
      }
    }
    if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
    notify(transitionStorageState==="failed"
      ? "Previous or existing account recovery data could not be verified in browser storage; original records were preserved and current changes remain held for that account."
      : cacheFailed
        ? "Connecting to your private library… Browser localStorage is unavailable; recovery metadata is held in fallback storage."
        : "Connecting to your private library…");
    refreshDisplay();
    await pull();
    if(!current(uid,token))return {committed:false,stale:true,uid,token,storageState:transitionStorageState};
    if(pending.size||photos.size)void flush();
    interval=setInterval(()=>{
      if(!current(uid,token)||document.visibilityState==="hidden"||!navigator.onLine)return;
      void flush().then(()=>pull());
    },60000);
    return {committed:true,stale:false,uid,token,storageState:transitionStorageState};
  }
  function savePhoto(id){
    if(!account)return false;
    photos.add(id);
    if(!cacheHydrated)dirtyBeforeHydration=true;
    return afterQueue();
  }
  async function fetchPhoto(id){
    if(!account)return null;
    const uid=account.id,token=epoch;
    try{
      const {data,error}=await supabase.storage.from(BUCKET).download(photoPath(uid,id));
      if(error)throw error;
      const base64=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(data);
      });
      return current(uid,token)&&typeof base64==="string"?base64:null;
    }catch{return null;}
  }
  async function importGuest(){
    if(!account||!ready)return {ok:false,message:"Cloud is not connected yet."};
    const uid=account.id,token=epoch;
    const guest=hooks.getGuestState();
    hooks.archiveImportedOriginals?.(uid,guest);
    const next=copy(state);
    let added=0;
    for(const kind of KINDS){
      const known=new Set(next[kind].map(x=>x.id));
      for(const item of guest[kind]||[]){
        if(!item?.id||known.has(item.id))continue;
        const cleanItem=copy(item);
        if(kind==="looks")stripOpaqueLooks({looks:[cleanItem]});
        next[kind].push(cleanItem);known.add(item.id);added++;
      }
    }
    if(added){
      queueState(next);
      hooks.setState(copy(state));
      for(const inspiration of guest.inspirations||[]){
        if(!current(uid,token))return {ok:false,message:"Account changed during guest import."};
        const photo=await hooks.loadGuestPhoto(inspiration.id);
        if(!current(uid,token))return {ok:false,message:"Account changed during guest import."};
        if(!photo)continue;
        await hooks.saveAccountPhoto(accountPhotoKey(uid,inspiration.id),photo);
        if(!current(uid,token))return {ok:false,message:"Account changed during guest import."};
        savePhoto(inspiration.id);
      }
    }
    if(!current(uid,token))return {ok:false,message:"Account changed during guest import."};
    const rawGuestProfile=hooks.getGuestProfile?.();
    const guestProfile=rawGuestProfile&&typeof rawGuestProfile==="object"&&!Array.isArray(rawGuestProfile)?copy(rawGuestProfile):null;
    if(guestProfile){
      // Never migrate guest/local visual preferences or canonical profiles across accounts silently.
      delete guestProfile.styleProfileV12;
      delete guestProfile.thisOrThatRounds;
    }
    let profileImported=false;
    if(!profile&&guestProfile&&typeof guestProfile==="object"&&Object.keys(guestProfile).length) {
      queueProfile(guestProfile);
      hooks.applyProfile(guestProfile);
      profileImported=true;
    }
    if(added||profileImported)await flush();
    if(!current(uid,token))return {ok:false,message:"Account changed during guest import."};
    if(!added&&!profileImported)return{ok:true,message:"Guest items are already in your account."};
    return{ok:true,message:(added?added+" guest items":"Your guest preferences")+
      " added to your private account. Cloud sync may continue."};
  }
  function resolveProfileConflict(resolution="accept_remote"){
    const uid=account?.id||null;
    if(!uid)return {ok:false,error:"AUTH_REQUIRED"};
    const conflictRecord=retainedProfileConflicts.get(uid)||pending.get("profile:preferences")?.conflictDetail||null;
    if(!conflictRecord)return {ok:false,error:"NO_PROFILE_CONFLICT"};
    const remoteRev=parsePositiveRevision(conflictRecord.currentRevision);
    if(resolution==="accept_remote"){
      pending.delete("profile:preferences");
      retainedProfileConflicts.delete(uid);
      currentProfileConflict=false;
      currentProfileHoldReason=null;
      profile=conflictRecord.remote?.isDeleted?null:(conflictRecord.remote?.payload?copy(conflictRecord.remote.payload):null);
      lastProfile=profile?copy(profile):null;
      currentProfileRevision=remoteRev;
      currentProfileState=conflictRecord.remote?.isDeleted?"acked_clear":"acked_edit";
      if(remoteRev>0){
        observeProfileRevision(uid,remoteRev);
        observeRemoteProfileRevision(uid,remoteRev);
        observeAckedProfileRevision(uid,remoteRev);
        observeCasVerifiedProfileRevision(uid,remoteRev);
      }
      saveCache();
      refreshDisplay();
      return {ok:true,resolution:"accept_remote",currentRevision:remoteRev,profile:copy(profile)};
    }
    if(resolution==="retry_local_on_remote"){
      const curPend=pending.get("profile:preferences");
      const usePending=Boolean(curPend&&parsePositiveRevision(curPend.profileRevision)>=parsePositiveRevision(conflictRecord.local?.revision));
      const localIsDeleted=usePending?Boolean(curPend.is_deleted):Boolean(conflictRecord.local?.isDeleted);
      const localPay=localIsDeleted?null:(usePending?copy(stripProfileTransportMeta(curPend.payload)):(conflictRecord.local?.payload?copy(stripProfileTransportMeta(conflictRecord.local.payload)):null));
      const requiresCas=true;
      const queued=queueProfile(localPay,{
        expectedRevision:remoteRev,
        conflictResolved:true,
        requiresConditionalCas:requiresCas
      });
      return {ok:Boolean(queued),resolution:"retry_local_on_remote",expectedRevision:remoteRev,isDeleted:localIsDeleted};
    }
    return {ok:false,error:"UNSUPPORTED_CONFLICT_RESOLUTION"};
  }
  function retry(){
    if(!account||!cacheHydrated)return Promise.resolve();
    return flush().then(()=>pull());
  }
  window.addEventListener("online",retry);
  window.addEventListener("focus",retry);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")retry();});
  return {
    setUser,queueState,queueProfile,savePhoto,fetchPhoto,importGuest,flush,retry,resolveProfileConflict,
    accountPhotoKey,getStatus:()=>status,isReady:()=>ready,isSignedIn:()=>Boolean(account),
    hasPending:()=>pending.size>0||photos.size>0||Boolean(account?.id&&((retainedRecovery.get(account.id)?.pending?.length||0)>0||(retainedRecovery.get(account.id)?.photos?.length||0)>0)),
    isPendingDelete:(kind,id)=>Boolean(pending.get(key(kind,id))?.is_deleted||(account?.id&&retainedRecovery.get(account.id)?.pending?.some(x=>x?.kind===kind&&x?.record_id===id&&x?.is_deleted))),
    getTransitionStorageState:()=>transitionStorageState,
    getProfileSnapshot:()=>copy(profile),
    getRetainedProfileConflict:()=>account?.id?copy(retainedProfileConflicts.get(account.id)||null):null,
    getProfileSyncStatus:()=>profileSyncStatusSnapshot(false,null),
    getAccount:()=>account
  };
}
