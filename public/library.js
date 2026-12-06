/* MATCHLATCH personal library. Guest data remains on this browser. */
(function () {
  "use strict";
  const STORAGE_KEY = "matchlatch-library-v1";
  const $ = id => document.getElementById(id);
  const esc = value => String(value == null ? "" : value);
  const dateLabel = value => {
    try { return new Date(value).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"}); }
    catch { return ""; }
  };
  const money = value => new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2}).format(Number(value)||0);
  const uid = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now())+"-"+Math.random().toString(36).slice(2);
  const empty = () => ({inspirations:[],looks:[],favorites:[],cart:[],purchases:[],collections:[]});
  // Keep legacy device data for explicit opt-in import, not active guest state.
  let dbState = empty();
  let dbStateOwnerId = null;
  let localStoreWarning = false;
  let authSwitch = 0;
  let lastObservedAuthId;
  let lastAttemptedAuthId;
  let lastAttemptedSwitch = 0;
  let lastCommittedAuthId;
  let lastCommittedSwitch = 0;
  let pendingLogoutSwitch = null;
  let signOutInFlightSwitch = null;
  let inFlightAuthTransition = null;
  let lastCommittedAuthReceipt = null;
  const sameAuthSession=(ownerUid,ownerSwitch)=>(activeUser?.id||null)===ownerUid&&authSwitch===ownerSwitch&&lastAttemptedSwitch===ownerSwitch;
  let activePage="studio";
  let guestStudioLanding=false;
  let pendingProtectedAction=null;
  const loggedIn=()=>Boolean(activeUser?.id);
  function requireAccount(action){
    if(loggedIn())return true;
    if(typeof action==="function")pendingProtectedAction=action;
    window.dispatchEvent(new CustomEvent("matchlatch:account-required",{detail:{reason:"Sign in or create an account to save your looks, cart, preferences, favorites, folders and history."}}));
    return false;
  }
  function resumeProtectedAction(){
    if(!loggedIn()||!pendingProtectedAction)return;
    const action=pendingProtectedAction;pendingProtectedAction=null;
    queueMicrotask(()=>action());
  }
  let selectedTab="overview";
  let currentLookId=null;
  let selectedInspiration=null;
  let selectedLookDetail=null;
  let selectedCollectionId=null;
  let supabase=null;
  let activeUser=null;
  let cloudAdapter=null;
  const hasCommittedAuthFor=(targetId,targetSwitch)=>Boolean(
    lastCommittedAuthReceipt&&
    lastCommittedAuthReceipt.committed===true&&
    lastCommittedAuthReceipt.authSwitch===targetSwitch&&
    lastCommittedSwitch===targetSwitch&&
    lastCommittedAuthId===targetId&&
    (lastCommittedAuthReceipt.user?.id||null)===targetId&&
    (activeUser?.id||null)===targetId&&
    (!cloudAdapter||(cloudAdapter.getAccount?.()?.id||null)===targetId)
  );
  const photoCache = new Map();
  const accountOriginalsArchive = new Map();
  const retainedLocalAccountState = new Map();
  const clone=x=>JSON.parse(JSON.stringify(x));
  const localAccountKey=id=>"matchlatch-local-account-v1-"+id;
  const recoveryRecordKey=id=>"recovery-cloud-v1-"+id;
  const OPAQUE_LOOK_FIELDS=["styleNotes","historicalStyleNotes","derivedImage","derivedImages","generatedImage","productImage","merchantSnapshot"];
  const OPAQUE_ATTACHMENT_FIELDS=["derivedImage","derivedImages","generatedImage","productImage","merchantSnapshot"];
  const REVOCATION_REASONS=new Set(["delisted","permission_revoked","unresolved"]);
  function normalizeArchive(raw){
    const out={};
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return out;
    for(const [lookId,entry] of Object.entries(raw)){
      if(!lookId)continue;
      if(typeof entry==="string"&&entry){
        out[lookId]={currentNote:entry,notes:[entry],fields:{}};
      }else if(entry&&typeof entry==="object"&&!Array.isArray(entry)){
        const notes=[];
        for(const x of Array.isArray(entry.notes)?entry.notes:[]){
          if(typeof x==="string"&&x&&!notes.includes(x))notes.push(x);
        }
        if(typeof entry.currentNote==="string"&&entry.currentNote&&!notes.includes(entry.currentNote))notes.push(entry.currentNote);
        const currentNote=typeof entry.currentNote==="string"&&entry.currentNote?entry.currentNote:(notes[notes.length-1]||"");
        const fields={};
        if(entry.fields&&typeof entry.fields==="object"&&!Array.isArray(entry.fields)){
          for(const [k,arr] of Object.entries(entry.fields)){
            if(Array.isArray(arr)){
              const dedup=[];
              for(const x of arr)if(typeof x==="string"&&x&&!dedup.includes(x))dedup.push(x);
              fields[k]=dedup;
            }
          }
        }
        if(currentNote||notes.length||Object.keys(fields).length)out[lookId]={currentNote,notes,fields};
      }
    }
    return out;
  }
  function canonicalJson(val){
    if(val===null||typeof val!=="object")return JSON.stringify(val);
    if(Array.isArray(val))return "["+val.map(canonicalJson).join(",")+"]";
    const keys=Object.keys(val).sort();
    return "{"+keys.filter(k=>val[k]!==undefined).map(k=>JSON.stringify(k)+":"+canonicalJson(val[k])).join(",")+"}";
  }
  function mergeArchiveEntry(archive,lookId,noteList,fieldMap){
    if(!lookId)return;
    const existing=archive[lookId]||{currentNote:"",notes:[],fields:{}};
    for(const n of noteList){
      if(typeof n==="string"&&n){
        if(!existing.notes.includes(n)){
          existing.notes.push(n);
          existing.currentNote=n;
        }else if(!existing.currentNote){
          existing.currentNote=n;
        }
      }
    }
    for(const [f,vals] of Object.entries(fieldMap||{})){
      if(!Array.isArray(vals)||!vals.length)continue;
      if(!Array.isArray(existing.fields[f]))existing.fields[f]=[];
      const target=existing.fields[f];
      for(const serialized of vals){
        if(typeof serialized==="string"&&serialized&&!target.includes(serialized))target.push(serialized);
      }
    }
    if(existing.currentNote||existing.notes.length||Object.keys(existing.fields).length)archive[lookId]=existing;
  }
  function extractPureArchiveFromRoots(...roots){
    const archive={};
    for(const root of roots){
      if(!root||typeof root!=="object")continue;
      const nested=normalizeArchive(root.preservedHistoricalNotes||root.state?.preservedHistoricalNotes);
      for(const [lookId,entry] of Object.entries(nested)){
        mergeArchiveEntry(archive,lookId,entry.notes,entry.fields);
      }
      const looks=[
        ...(Array.isArray(root.looks)?root.looks:[]),
        ...(Array.isArray(root.state?.looks)?root.state.looks:[]),
        ...(Array.isArray(root.pending)?root.pending.filter(c=>c?.kind==="looks"&&c.payload&&typeof c.payload==="object").map(c=>c.payload):[])
      ];
      for(const look of looks){
        if(!look||typeof look!=="object"||typeof look.id!=="string"||!look.id)continue;
        const notes=[];
        if(typeof look.historicalStyleNotes==="string"&&look.historicalStyleNotes)notes.push(look.historicalStyleNotes);
        if(typeof look.styleNotes==="string"&&look.styleNotes)notes.push(look.styleNotes);
        const fields={};
        for(const f of OPAQUE_ATTACHMENT_FIELDS){
          if(look[f]!==undefined&&look[f]!==null&&look[f]!==""){
            try{fields[f]=[canonicalJson(look[f])];}catch{}
          }
        }
        mergeArchiveEntry(archive,look.id,notes,fields);
      }
    }
    return archive;
  }
  function captureAccountOriginals(uid,...roots){
    if(!uid)return {};
    const archive=normalizeArchive(accountOriginalsArchive.get(uid));
    for(const root of roots){
      if(!root||typeof root!=="object")continue;
      const nested=normalizeArchive(root.preservedHistoricalNotes);
      for(const [lookId,entry] of Object.entries(nested)){
        mergeArchiveEntry(archive,lookId,entry.notes,entry.fields);
      }
      for(const look of Array.isArray(root.looks)?root.looks:[]){
        if(!look||typeof look!=="object"||typeof look.id!=="string"||!look.id)continue;
        const notes=[];
        if(typeof look.historicalStyleNotes==="string"&&look.historicalStyleNotes)notes.push(look.historicalStyleNotes);
        if(typeof look.styleNotes==="string"&&look.styleNotes)notes.push(look.styleNotes);
        const fields={};
        for(const f of OPAQUE_ATTACHMENT_FIELDS){
          if(look[f]!==undefined&&look[f]!==null&&look[f]!==""){
            const s=canonicalJson(look[f]);
            if(s)fields[f]=[s];
          }
        }
        mergeArchiveEntry(archive,look.id,notes,fields);
      }
    }
    accountOriginalsArchive.set(uid,archive);
    return clone(archive);
  }
  function stripOpaqueLookFields(root){
    if(!root||typeof root!=="object")return root;
    for(const look of Array.isArray(root.looks)?root.looks:[]){
      if(look&&typeof look==="object")for(const f of OPAQUE_LOOK_FIELDS)delete look[f];
    }
    return root;
  }
  function revocationReason(v){
    for(const s of [v?.sourceState,v]){
      if(REVOCATION_REASONS.has(s?.reason))return s.reason;
      if(s?.revoked===true||s?.rightsState==="withdrawn"||s?.rights==="withdrawn"||s?.reason==="withdrawn")return "permission_revoked";
    }
    return null;
  }
  function productKey(model,v){
    const r=model?.reference?.(v);
    return r?JSON.stringify([r.provider,r.merchantId,r.productId]):null;
  }
  function setRevocation(map,k,reason){
    if(!k||!reason)return;
    const prev=map.get(k);
    if(!prev||reason==="permission_revoked"||(reason==="delisted"&&prev==="unresolved"))map.set(k,reason);
  }
  function walkRecords(v,fn,recId=""){
    if(!v||typeof v!=="object")return;
    if(Array.isArray(v)){v.forEach((x,i)=>walkRecords(x,fn,typeof x?.id==="string"&&x.id?recId:recId+"#"+i));return;}
    const ownId=typeof v.id==="string"&&v.id?v.id:"";
    const nextRec=ownId?(recId?recId+":"+ownId:ownId):recId;
    fn(v,nextRec);
    for(const [k,x] of Object.entries(v))if(!["shopRef","sourceState"].includes(k))walkRecords(x,fn,nextRec?nextRec+"."+k:k);
  }
  function restoreLocalRetained(incoming){
    const model=window.MatchlatchCheckoutModel;
    if(!activeUser?.id||!model?.sourceKey)return {next:stripOpaqueLookFields(clone(incoming||empty())),prev:empty()};
    const memPrev=dbStateOwnerId===activeUser.id?dbState:empty();
    let diskSaved=null;
    try{diskSaved=JSON.parse(localStorage.getItem(localAccountKey(activeUser.id))||"null");}catch{}
    const memSaved=retainedLocalAccountState.get(activeUser.id)||null;
    captureAccountOriginals(activeUser.id,diskSaved,memSaved,memPrev,incoming);
    const byRec=new Map(),revokedKeys=new Map(),revokedProducts=new Map();
    for(const root of [diskSaved,memSaved,memPrev,incoming])walkRecords(root,v=>{
      const r=revocationReason(v);
      if(!r)return;
      setRevocation(revokedKeys,model.sourceKey(v),r);
      setRevocation(revokedProducts,productKey(model,v),r);
    });
    const effectiveRevocation=v=>{
      const direct=revocationReason(v);
      if(direct)return direct;
      const key=model.sourceKey(v),prod=productKey(model,v);
      return (key&&revokedKeys.get(key))||(prod&&revokedProducts.get(prod))||null;
    };
    for(const root of [diskSaved,memSaved,memPrev]){
      walkRecords(root,(v,recId)=>{
        const key=model.sourceKey(v);
        if(recId&&key&&!effectiveRevocation(v)&&v.sourceState?.rights==="retained"&&v.sourceState?.redacted===false)byRec.set(recId,{key,value:clone(v)});
      });
    }
    const next=clone(incoming||empty()),prev=clone(memPrev||empty());
    for(const saved of [diskSaved,memSaved]){
      if(!saved||typeof saved!=="object")continue;
      for(const kind of Object.keys(empty())){
        if(!Array.isArray(prev[kind]))prev[kind]=[];
        const knownPrev=new Set(prev[kind].map(x=>x?.id).filter(Boolean));
        for(const item of Array.isArray(saved[kind])?saved[kind]:[]){
          if(item?.id&&!knownPrev.has(item.id)&&!cloudAdapter?.isPendingDelete?.(kind,item.id)){
            const copyItem=clone(item);
            if(kind==="looks")stripOpaqueLookFields({looks:[copyItem]});
            prev[kind].push(copyItem);knownPrev.add(item.id);
          }
        }
        if(!cloudAdapter?.isReady?.()){
          if(!Array.isArray(next[kind]))next[kind]=[];
          const knownNext=new Set(next[kind].map(x=>x?.id).filter(Boolean));
          for(const item of Array.isArray(saved[kind])?saved[kind]:[]){
            if(item?.id&&!knownNext.has(item.id)&&!cloudAdapter?.isPendingDelete?.(kind,item.id)){
              const copyItem=clone(item);
              if(kind==="looks")stripOpaqueLookFields({looks:[copyItem]});
              next[kind].push(copyItem);knownNext.add(item.id);
            }
          }
        }
      }
    }
    const userFields=["notes","userNotes","userPhoto","userPhotos","inspirationId","collectionId","quantity","wanted","owned","userIntent","userPurchase"];
    for(const root of [next,prev]){
      walkRecords(root,(v,recId)=>{
        const rev=effectiveRevocation(v);
        if(rev){
          v.sourceState={...(v.sourceState&&typeof v.sourceState==="object"?v.sourceState:{}),status:"unavailable",rights:"unresolved",redacted:true,reason:rev};
          return;
        }
        const key=model.sourceKey(v),cached=recId&&byRec.get(recId);
        if(key&&cached&&cached.key===key&&v.sourceState?.redacted===true){
          for(const f of userFields){
            if(v[f]===undefined&&cached.value[f]!==undefined)v[f]=clone(cached.value[f]);
          }
        }
      });
      stripOpaqueLookFields(root);
    }
    return {next,prev};
  }
  function inspectLocalAccountSnapshot(uid){
    if(!uid)return {ok:false,status:"failed",snapshot:null};
    let raw;
    try{
      raw=localStorage.getItem(localAccountKey(uid));
    }catch{
      return {ok:false,status:"failed",snapshot:null};
    }
    if(raw===null)return {ok:true,status:"empty",snapshot:null};
    if(typeof raw!=="string")return {ok:false,status:"failed",snapshot:null};
    try{
      const parsed=JSON.parse(raw);
      if(parsed===null)return {ok:true,status:"empty",snapshot:null};
      if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))return {ok:true,status:"ok",snapshot:parsed};
      return {ok:false,status:"failed",snapshot:null};
    }catch{
      return {ok:false,status:"failed",snapshot:null};
    }
  }
  function writeLocalAccountState(uid,state,writeMeta=null){
    if(!uid)return false;
    const diskCheck=inspectLocalAccountSnapshot(uid);
    const memPrior=retainedLocalAccountState.get(uid)||null;
    if(!diskCheck.ok){
      const preservedNotes=captureAccountOriginals(uid,memPrior,state);
      const stored=stripOpaqueLookFields(clone(state));
      stored.preservedHistoricalNotes=preservedNotes;
      retainedLocalAccountState.set(uid,clone(stored));
      localStoreWarning=true;
      feedback("Existing device account storage could not be read safely and was preserved without overwriting.");
      return false;
    }
    const prior=diskCheck.snapshot;
    const preservedNotes=captureAccountOriginals(uid,prior,memPrior,state);
    const stored=stripOpaqueLookFields(clone(state));
    stored.preservedHistoricalNotes=preservedNotes;
    retainedLocalAccountState.set(uid,clone(stored));
    try{
      const serialized=JSON.stringify(stored);
      localStorage.setItem(localAccountKey(uid),serialized);
      if(writeMeta&&typeof writeMeta==="object")writeMeta.serialized=serialized;
      localStoreWarning=false;
      return true;
    }catch{
      localStoreWarning=true;
      feedback("Browser storage is full or unavailable. Unverified merchant details may not stay saved after reload.");
      return false;
    }
  }
  function readLocalAccountSnapshot(uid){
    const res=inspectLocalAccountSnapshot(uid);
    return res.ok?res.snapshot:null;
  }
  function archiveOnlyAccountOriginals(uid,root){
    if(!uid||!root)return true;
    const diskCheck=inspectLocalAccountSnapshot(uid);
    const diskPrior=diskCheck.ok?diskCheck.snapshot:null;
    const memPrior=retainedLocalAccountState.get(uid)||null;
    const activePrior=dbStateOwnerId===uid?dbState:null;
    const preservedNotes=captureAccountOriginals(uid,diskPrior,memPrior,activePrior,root);
    const hasNotes=Object.keys(preservedNotes).length>0;
    if(memPrior&&typeof memPrior==="object"){
      const nextMem=clone(memPrior);
      nextMem.preservedHistoricalNotes=preservedNotes;
      retainedLocalAccountState.set(uid,nextMem);
    }
    if(!diskCheck.ok){
      localStoreWarning=true;
      return !hasNotes;
    }
    const baseDisk=(diskPrior&&typeof diskPrior==="object"&&!Array.isArray(diskPrior))
      ? clone(diskPrior)
      : (hasNotes?empty():null);
    if(baseDisk){
      baseDisk.preservedHistoricalNotes=preservedNotes;
      if(!memPrior)retainedLocalAccountState.set(uid,clone(baseDisk));
      try{
        localStorage.setItem(localAccountKey(uid),JSON.stringify(baseDisk));
        localStoreWarning=false;
        return true;
      }catch{
        localStoreWarning=true;
        return false;
      }
    }
    return true;
  }
  const guestState=()=>{
    const state=empty();
    try {
      const raw=JSON.parse(localStorage.getItem(STORAGE_KEY)||"null");
      if(raw&&typeof raw==="object")
        Object.keys(state).forEach(k=>{if(Array.isArray(raw[k]))state[k]=raw[k];});
    }catch{}
    return state;
  };
  const setState=state=>{
    const previousLook=currentLookId,previousCart=JSON.stringify(dbState.cart);
    const {next,prev}=restoreLocalRetained(state);
    dbState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(next,prev,{allowRetained:true}));
    dbStateOwnerId=activeUser?.id||null;
    if(activeUser?.id)writeLocalAccountState(activeUser.id,dbState);
    currentLookId=dbState.looks.some(x=>x.id===previousLook)?previousLook:null;
    if(selectedLookDetail&&!dbState.looks.some(x=>x.id===selectedLookDetail))selectedLookDetail=null;
    if(selectedCollectionId&&selectedCollectionId!=="__unfiled__"&&!dbState.collections.some(x=>x.id===selectedCollectionId))selectedCollectionId=null;
    if(previousCart!==JSON.stringify(dbState.cart))window.MatchlatchCheckout?.reconcile(dbState.cart);
    photoCache.clear();
    refreshCounts();
    if(activePage==="styles")renderStyles();
    if(activePage==="cart")renderCart();
    if(activePage==="account")renderAccount();
    window.dispatchEvent(new Event("matchlatch:library"));
  };
  const setGuest=()=>{
    activeUser=null;
    dbStateOwnerId=null;
    localStoreWarning=false;
    setState(empty()); // Never restore legacy personal library into a signed-out session.
    window.MatchlatchStyleProfileV12?.store?.suspendAuth?.(authSwitch);
    window.MatchlatchStyleProfileV12?.store?.setOwner?.(null);
    window.MatchlatchStyleProfile?.apply?.({}); // Neutral defaults after sign-out, not legacy guest preferences.
    if(activePage==="account")renderAccount();
  };

  let toastTimer;
  function feedback(message,actionText,action) {
    let toast=document.getElementById("library-feedback");
    if(!toast) {
      toast=node("div","feedback-toast");toast.id="library-feedback";
      toast.setAttribute("role","status");toast.setAttribute("aria-live","polite");
      document.body.append(toast);
    }
    const text=localStoreWarning&&activeUser?.id&&!String(message).includes("Browser storage is full or unavailable")
      ? String(message)+" (Browser storage is unavailable; device-only details may not persist after reload.)"
      : message;
    const actionOwnerId=activeUser?.id||null,actionSwitch=authSwitch;
    clearTimeout(toastTimer);toast.replaceChildren();toast.append(node("span",null,text));
    if(actionText && typeof action==="function")toast.append(btn(actionText,()=>{
      clearTimeout(toastTimer);toast.hidden=true;
      if(!sameAuthSession(actionOwnerId,actionSwitch))return;
      action();
    },"feedback-action"));
    toast.hidden=false;
    toastTimer=setTimeout(()=>toast.hidden=true,4500);
  }
  function persistWithDetail(rollbackCtx=null) {
    const uid=activeUser?.id||null;
    const targetUid=rollbackCtx?.ownerUid||uid;
    const entryOwnerMatches=Boolean(targetUid&&dbStateOwnerId===targetUid);
    const entryDbState=entryOwnerMatches?clone(dbState):null;
    const entryDbOwner=dbStateOwnerId;
    const preSnapshots=rollbackCtx&&rollbackCtx.ownerUid===targetUid?rollbackCtx:(targetUid?{
      ownerUid:targetUid,
      ownerSwitch:authSwitch,
      hasPrevDb:false,
      hadRetained:retainedLocalAccountState.has(targetUid),
      prevRetained:retainedLocalAccountState.has(targetUid)?clone(retainedLocalAccountState.get(targetUid)):null,
      hadArchive:accountOriginalsArchive.has(targetUid),
      prevArchive:accountOriginalsArchive.has(targetUid)?clone(accountOriginalsArchive.get(targetUid)):null,
      prevWarning:localStoreWarning
    }:null);
    const restorePriorMemory=({keepWarning=true,pre=preSnapshots,hadRawDisk=false,snapshot=null,diskRolledBack=false}={})=>{
      const ownerId=pre?.ownerUid||targetUid;
      if(ownerId&&rollbackCtx?.ownerUid&&rollbackCtx.ownerUid!==uid&&uid!==ownerId){
        // Never overwrite a newly switched account session with a prior account's rollback state.
        return;
      }
      if(ownerId&&pre){
        if(pre.hadRetained)retainedLocalAccountState.set(ownerId,clone(pre.prevRetained));
        else if(!keepWarning)retainedLocalAccountState.delete(ownerId);
        if(pre.hadArchive)accountOriginalsArchive.set(ownerId,clone(pre.prevArchive));
        else if(!keepWarning)accountOriginalsArchive.delete(ownerId);
      }
      if(rollbackCtx?.hasPrevDb){
        dbState=clone(rollbackCtx.prevDbState);
        dbStateOwnerId=rollbackCtx.prevDbOwner;
      }else if(diskRolledBack&&hadRawDisk&&snapshot&&!pre?.prevWarning){
        const restoredDisk=stripOpaqueLookFields(clone(snapshot));
        dbState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(restoredDisk,clone(restoredDisk),{allowRetained:true}));
        dbStateOwnerId=ownerId;
      }else if(entryOwnerMatches&&entryDbState){
        // Preserve loaded owner-scoped memory rather than equating missing rollback context or unreadable disk with empty().
        dbState=clone(entryDbState);
        dbStateOwnerId=entryDbOwner;
      }else if(ownerId&&pre?.hadRetained&&pre.prevRetained&&typeof pre.prevRetained==="object"){
        const retainedCopy=stripOpaqueLookFields(clone(pre.prevRetained));
        dbState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(retainedCopy,clone(retainedCopy),{allowRetained:true}));
        dbStateOwnerId=ownerId;
      }else if(ownerId&&retainedLocalAccountState.has(ownerId)){
        const retainedCopy=stripOpaqueLookFields(clone(retainedLocalAccountState.get(ownerId)));
        dbState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(retainedCopy,clone(retainedCopy),{allowRetained:true}));
        dbStateOwnerId=ownerId;
      }
      if(keepWarning&&ownerId&&dbStateOwnerId===ownerId&&!retainedLocalAccountState.has(ownerId)){
        const preservedNotes=captureAccountOriginals(ownerId,dbState);
        const recoveryCopy=stripOpaqueLookFields(clone(dbState));
        recoveryCopy.preservedHistoricalNotes=preservedNotes;
        retainedLocalAccountState.set(ownerId,recoveryCopy);
      }
      if(!keepWarning&&pre)localStoreWarning=Boolean(pre.prevWarning);
    };
    try {
      const expectedSwitch=rollbackCtx?rollbackCtx.ownerSwitch:authSwitch;
      if(uid&&cloudAdapter&&(cloudAdapter.getAccount?.()?.id||null)===uid&&sameAuthSession(uid,expectedSwitch)&&(!rollbackCtx?.ownerUid||rollbackCtx.ownerUid===uid)){
        const diskCheck=inspectLocalAccountSnapshot(uid);
        if(!diskCheck.ok){
          restorePriorMemory({keepWarning:true,pre:preSnapshots});
          localStoreWarning=true;
          refreshCounts();
          window.dispatchEvent(new Event("matchlatch:library"));
          if(!rollbackCtx)feedback("Existing device account storage could not be read safely and was preserved without overwriting.");
          return {ok:false,status:"rolled_back",outcome:"confirmed_rollback",reason:"unreadable_storage",rolledBack:true,candidatePersisted:false,cloudSyncConfirmed:false};
        }
        const hadRawDisk=diskCheck.status==="ok";
        let prevRawDisk=null;
        if(hadRawDisk){
          try{prevRawDisk=localStorage.getItem(localAccountKey(uid));}
          catch{
            restorePriorMemory({keepWarning:true,pre:preSnapshots,hadRawDisk,snapshot:diskCheck.snapshot});
            localStoreWarning=true;
            refreshCounts();
            window.dispatchEvent(new Event("matchlatch:library"));
            if(!rollbackCtx)feedback("Existing device account storage could not be read safely and was preserved without overwriting.");
            return {ok:false,status:"rolled_back",outcome:"confirmed_rollback",reason:"unreadable_storage",rolledBack:true,candidatePersisted:false,cloudSyncConfirmed:false};
          }
        }
        captureAccountOriginals(uid,dbState);
        const {next,prev}=dbStateOwnerId===uid
          ? {next:stripOpaqueLookFields(clone(dbState)),prev:stripOpaqueLookFields(clone(dbState))}
          : restoreLocalRetained(dbState);
        const candidateState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(next,prev,{allowRetained:true}));
        dbState=candidateState;
        dbStateOwnerId=uid;
        const writeMeta={serialized:null};
        const localSaved=writeLocalAccountState(uid,candidateState,writeMeta);
        if(!localSaved){
          let preWriteReadbackOk=false,curRaw=null;
          try {
            curRaw=localStorage.getItem(localAccountKey(uid));
            preWriteReadbackOk=curRaw===null||typeof curRaw==="string";
          } catch {
            preWriteReadbackOk=false;
          }
          const unchangedOnDisk=preWriteReadbackOk&&(hadRawDisk&&typeof prevRawDisk==="string"?curRaw===prevRawDisk:curRaw===null);
          restorePriorMemory({keepWarning:true,pre:preSnapshots,hadRawDisk,snapshot:diskCheck.snapshot,diskRolledBack:unchangedOnDisk});
          if(!unchangedOnDisk&&rollbackCtx?.hasPrevDb)retainedLocalAccountState.set(uid,clone(rollbackCtx.prevDbState));
          localStoreWarning=true;
          refreshCounts();
          window.dispatchEvent(new Event("matchlatch:library"));
          return unchangedOnDisk
            ? {ok:false,status:"rolled_back",outcome:"confirmed_rollback",rolledBack:true,candidatePersisted:false,cloudSyncConfirmed:false}
            : {ok:false,status:"unknown_outcome",outcome:"unknown_durability",rolledBack:false,candidatePersisted:false,cloudSyncConfirmed:false};
        }
        let cloudSaved=false,cloudThrew=false;
        try {
          cloudSaved=cloudAdapter.queueState(clone(candidateState));
        } catch (queueError) {
          cloudThrew=true;
          cloudSaved=false;
          console.warn("MATCHLATCH could not queue cloud library state",queueError);
        }
        if(cloudSaved!==false&&!cloudThrew&&sameAuthSession(uid,expectedSwitch)&&!localStoreWarning){
          dbState=candidateState;
          dbStateOwnerId=uid;
          localStoreWarning=false;
          refreshCounts();
          window.dispatchEvent(new Event("matchlatch:library"));
          return {ok:true,status:"committed",outcome:"committed",rolledBack:false,candidatePersisted:true,cloudSyncConfirmed:true};
        }
        const key=localAccountKey(uid);
        let compWriteSucceeded=false;
        try {
          if(hadRawDisk&&typeof prevRawDisk==="string"){
            localStorage.setItem(key,prevRawDisk);
          }else{
            localStorage.removeItem(key);
          }
          compWriteSucceeded=true;
        } catch {
          compWriteSucceeded=false;
        }
        let readbackSucceeded=false,postCompRawDisk=null;
        try {
          postCompRawDisk=localStorage.getItem(key);
          readbackSucceeded=postCompRawDisk===null||typeof postCompRawDisk==="string";
        } catch {
          readbackSucceeded=false;
          postCompRawDisk=undefined;
        }
        const diskRolledBackConfirmed=compWriteSucceeded&&readbackSucceeded&&(
          hadRawDisk&&typeof prevRawDisk==="string"
            ? postCompRawDisk===prevRawDisk
            : postCompRawDisk===null
        );
        const diskCandidateConfirmed=!compWriteSucceeded&&readbackSucceeded&&
          typeof writeMeta.serialized==="string"&&postCompRawDisk===writeMeta.serialized;
        if(diskRolledBackConfirmed){
          restorePriorMemory({keepWarning:false,pre:preSnapshots,hadRawDisk,snapshot:diskCheck.snapshot,diskRolledBack:true});
          let cloudCompensated=cloudThrew;
          if(cloudAdapter&&(cloudAdapter.getAccount?.()?.id||null)===uid&&sameAuthSession(uid,authSwitch)){
            try{cloudAdapter.queueState(clone(dbState));cloudCompensated=true;}
            catch{if(!cloudThrew)cloudCompensated=false;}
          }else if(!cloudThrew){
            cloudCompensated=false;
          }
          if(cloudCompensated){
            localStoreWarning=Boolean(preSnapshots.prevWarning);
            refreshCounts();
            window.dispatchEvent(new Event("matchlatch:library"));
            if(!rollbackCtx)feedback("Cloud sync could not confirm your update. Changes were rolled back.");
            return {ok:false,status:"rolled_back",outcome:"confirmed_rollback",rolledBack:true,candidatePersisted:false,cloudSyncConfirmed:false};
          }
          if(rollbackCtx?.hasPrevDb)retainedLocalAccountState.set(uid,clone(rollbackCtx.prevDbState));
          else if(dbStateOwnerId===uid&&!retainedLocalAccountState.has(uid))retainedLocalAccountState.set(uid,stripOpaqueLookFields(clone(dbState)));
          localStoreWarning=true;
          refreshCounts();
          window.dispatchEvent(new Event("matchlatch:library"));
          if(!rollbackCtx)feedback("Storage and cloud sync status could not be verified; neither save nor rollback could be confirmed.");
          return {ok:false,status:"unknown_outcome",outcome:"unknown_durability",rolledBack:false,candidatePersisted:false,cloudSyncConfirmed:false};
        }
        if(diskCandidateConfirmed){
          dbState=candidateState;
          dbStateOwnerId=uid;
          if(rollbackCtx?.hasPrevDb)retainedLocalAccountState.set(uid,clone(rollbackCtx.prevDbState));
          else if(dbStateOwnerId===uid&&!retainedLocalAccountState.has(uid))retainedLocalAccountState.set(uid,stripOpaqueLookFields(clone(dbState)));
          localStoreWarning=true;
          refreshCounts();
          window.dispatchEvent(new Event("matchlatch:library"));
          if(!rollbackCtx)feedback("Saved in local account storage, but cloud sync confirmation is incomplete (background sync may still run).");
          return {ok:false,status:"candidate_persisted_sync_unconfirmed",outcome:"confirmed_candidate_persistence",rolledBack:false,candidatePersisted:true,cloudSyncConfirmed:false};
        }
        restorePriorMemory({keepWarning:true,pre:preSnapshots,hadRawDisk,snapshot:diskCheck.snapshot});
        if(compWriteSucceeded&&cloudAdapter&&(cloudAdapter.getAccount?.()?.id||null)===uid&&sameAuthSession(uid,authSwitch)){
          try{cloudAdapter.queueState(clone(dbState));}catch{}
        }
        if(rollbackCtx?.hasPrevDb)retainedLocalAccountState.set(uid,clone(rollbackCtx.prevDbState));
        localStoreWarning=true;
        refreshCounts();
        window.dispatchEvent(new Event("matchlatch:library"));
        if(!rollbackCtx)feedback("Storage and cloud sync status could not be verified; neither save nor rollback could be confirmed.");
        return {ok:false,status:"unknown_outcome",outcome:"unknown_durability",rolledBack:false,candidatePersisted:false,cloudSyncConfirmed:false};
      }
      else {
        if(!rollbackCtx?.ownerUid||rollbackCtx.ownerUid===uid){
          restorePriorMemory({keepWarning:true,pre:preSnapshots});
        }
        requireAccount();
        return {ok:false,status:"auth_invalid",outcome:rollbackCtx?"confirmed_rollback":"auth_invalid",rolledBack:Boolean(rollbackCtx),candidatePersisted:false,cloudSyncConfirmed:false};
      }
    } catch (error) {
      console.warn("MATCHLATCH could not save local library",error);
      restorePriorMemory({keepWarning:true,pre:preSnapshots});
      if(rollbackCtx?.hasPrevDb&&uid&&(!rollbackCtx.ownerUid||rollbackCtx.ownerUid===uid))retainedLocalAccountState.set(uid,clone(rollbackCtx.prevDbState));
      localStoreWarning=true;
      refreshCounts();
      if(!rollbackCtx)feedback("Storage is unavailable. Your changes may not be saved.");
      return {ok:false,status:"unknown_outcome",outcome:"unknown_durability",rolledBack:false,candidatePersisted:false,cloudSyncConfirmed:false};
    }
  }
  function commitAccountMutation(mutateFn,{ownerUid=activeUser?.id||null,ownerSwitch=authSwitch,requireUiPrompt=true}={}){
    if(!ownerUid||(activeUser?.id||null)!==ownerUid||!cloudAdapter||(cloudAdapter.getAccount?.()?.id||null)!==ownerUid||!sameAuthSession(ownerUid,ownerSwitch)){
      if(requireUiPrompt)requireAccount();
      return {ok:false,status:"auth_invalid",outcome:"confirmed_rollback",rolledBack:true,candidatePersisted:false,cloudSyncConfirmed:false};
    }
    const hasMemOwner=dbStateOwnerId===ownerUid;
    const retainedOwner=retainedLocalAccountState.get(ownerUid);
    const prevDbState=hasMemOwner
      ? clone(dbState)
      : (retainedOwner&&typeof retainedOwner==="object"
        ? stripOpaqueLookFields(clone(retainedOwner))
        : empty());
    const prevDbOwner=hasMemOwner||retainedOwner?ownerUid:dbStateOwnerId;
    const hadRetained=retainedLocalAccountState.has(ownerUid);
    const prevRetained=hadRetained?clone(retainedLocalAccountState.get(ownerUid)):null;
    const hadArchive=accountOriginalsArchive.has(ownerUid);
    const prevArchive=hadArchive?clone(accountOriginalsArchive.get(ownerUid)):null;
    const prevWarning=localStoreWarning;
    if(!hasMemOwner&&prevDbOwner===ownerUid){
      dbState=clone(prevDbState);
      dbStateOwnerId=ownerUid;
    }
    const maybeNext=mutateFn(clone(prevDbState));
    if(maybeNext&&typeof maybeNext==="object")dbState=maybeNext;
    return persistWithDetail({
      ownerUid,
      ownerSwitch,
      hasPrevDb:true,
      prevDbState,
      prevDbOwner,
      hadRetained,
      prevRetained,
      hadArchive,
      prevArchive,
      prevWarning
    });
  }
  function reportGenericMutationFailure(outcome,actionLabel="Update",retryText=null,retryFn=null){
    if(!outcome||outcome.ok||outcome.status==="auth_invalid")return;
    if(outcome.outcome==="confirmed_rollback"){
      if(outcome.reason==="unreadable_storage"){
        feedback(actionLabel+" could not be saved because existing device account storage could not be read safely and was preserved without overwriting. Changes were rolled back.",retryText,retryFn);
      }else{
        feedback(actionLabel+" could not be saved because browser storage or cloud sync is unavailable. Changes were rolled back.",retryText,retryFn);
      }
    }else if(outcome.outcome==="confirmed_candidate_persistence"){
      feedback(actionLabel+" was saved in local account storage, but cloud sync confirmation is incomplete (background sync may still run).",retryText,retryFn);
    }else{
      feedback("Could not verify whether "+actionLabel.toLowerCase()+" was saved or rolled back. Check My Closet once storage recovers.",retryText,retryFn);
    }
  }
  function persist() {
    return persistWithDetail().ok===true;
  }

  function openImageDB() {
    return new Promise(resolve => {
      if (!("indexedDB" in window)) { resolve(null); return; }
      let req;
      try {req=indexedDB.open("matchlatch-photos-v1",1);} catch {resolve(null);return;}
      req.onupgradeneeded=()=>{
        if(!req.result.objectStoreNames.contains("photos"))req.result.createObjectStore("photos");
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>resolve(null);
      req.onblocked=()=>resolve(null);
    });
  }
  let databasePromise=openImageDB();
  function photoKey(id) {
    return activeUser?.id&&cloudAdapter
      ? cloudAdapter.accountPhotoKey(activeUser.id,id)
      : "guest-"+id;
  }
  async function writePhoto(key,data,ownerUid=activeUser?.id||null,ownerSwitch=authSwitch) {
    if(!key||!data)return false;
    if(sameAuthSession(ownerUid,ownerSwitch))photoCache.set(key,data);
    const db=await databasePromise;
    if(!db||!sameAuthSession(ownerUid,ownerSwitch))return false;
    return new Promise(resolve=>{
      let settled=false;
      const settle=v=>{if(settled)return;settled=true;resolve(v);};
      try{
        const tx=db.transaction("photos","readwrite");
        let putSucceeded=false;
        tx.oncomplete=()=>settle(putSucceeded);
        tx.onerror=()=>settle(false);
        tx.onabort=()=>settle(false);
        const putReq=tx.objectStore("photos").put(data,key);
        putReq.onsuccess=()=>{putSucceeded=true;};
        putReq.onerror=()=>settle(false);
      }catch{settle(false);}
    });
  }
  async function readPhoto(key,ownerUid=activeUser?.id||null,ownerSwitch=authSwitch) {
    if(!key)return null;
    if(sameAuthSession(ownerUid,ownerSwitch)&&photoCache.has(key))return photoCache.get(key);
    const db=await databasePromise;
    if(!db||!sameAuthSession(ownerUid,ownerSwitch))return null;
    return new Promise(resolve=>{
      let settled=false;
      const settle=v=>{if(settled)return;settled=true;resolve(v);};
      try{
        const tx=db.transaction("photos","readonly");
        tx.onerror=()=>settle(null);
        tx.onabort=()=>settle(null);
        const req=tx.objectStore("photos").get(key);
        req.onsuccess=()=>{
          try{
            const result=typeof req.result==="string"?req.result:null;
            if(result&&sameAuthSession(ownerUid,ownerSwitch))photoCache.set(key,result);
            settle(sameAuthSession(ownerUid,ownerSwitch)?result:null);
          }catch{settle(null);}
        };
        req.onerror=()=>settle(null);
      }catch{settle(null);}
    });
  }
  const isPlainObject=v=>Boolean(v&&typeof v==="object"&&!Array.isArray(v));
  const PROFILE_STATES=new Set(["omitted","remote_present","remote_empty","pending_edit","pending_clear","acked_edit","acked_clear"]);
  function isValidRecoverySnapshot(snap){
    if(!isPlainObject(snap))return false;
    const kinds=Object.keys(empty());
    if(!isPlainObject(snap.state))return false;
    for(const k of kinds){
      if(snap.state[k]!==undefined){
        if(!Array.isArray(snap.state[k]))return false;
        for(const item of snap.state[k]){
          if(!isPlainObject(item)||typeof item.id!=="string"||!item.id)return false;
        }
      }
    }
    if(snap.state.preservedHistoricalNotes!==undefined&&!isPlainObject(snap.state.preservedHistoricalNotes))return false;
    if(snap.pending!==undefined){
      if(!Array.isArray(snap.pending))return false;
      for(const x of snap.pending){
        if(!isPlainObject(x)||typeof x.kind!=="string"||!x.kind||typeof x.record_id!=="string"||!x.record_id)return false;
        if(x.is_deleted!==true&&!isPlainObject(x.payload))return false;
      }
    }
    if(snap.photos!==undefined){
      if(!Array.isArray(snap.photos))return false;
      for(const p of snap.photos)if(typeof p!=="string"||!p)return false;
    }
    if(Object.prototype.hasOwnProperty.call(snap,"profile")&&snap.profile!==undefined&&snap.profile!==null&&!isPlainObject(snap.profile)){
      return false;
    }
    if(snap.profileState!==undefined&&!PROFILE_STATES.has(snap.profileState))return false;
    if(snap.profileRevision!==undefined&&(!Number.isInteger(snap.profileRevision)||snap.profileRevision<0))return false;
    if(snap.profileUpdatedAt!==undefined&&(!Number.isInteger(snap.profileUpdatedAt)||snap.profileUpdatedAt<0))return false;
    if(snap.ackedProfileRevision!==undefined&&(!Number.isInteger(snap.ackedProfileRevision)||snap.ackedProfileRevision<0))return false;
    return true;
  }
  function collectSnapshotArchiveRoot(snap){
    if(!isPlainObject(snap))return null;
    const looks=[];
    let preserved=null;
    if(isPlainObject(snap.state)){
      if(Array.isArray(snap.state.looks)){
        for(const look of snap.state.looks)if(isPlainObject(look)&&typeof look.id==="string"&&look.id)looks.push(look);
      }
      if(isPlainObject(snap.state.preservedHistoricalNotes))preserved=snap.state.preservedHistoricalNotes;
    }
    if(Array.isArray(snap.pending)){
      for(const change of snap.pending){
        if(change?.kind==="looks"&&isPlainObject(change.payload)&&typeof change.payload.id==="string"&&change.payload.id){
          looks.push(change.payload);
        }
      }
    }
    if(!looks.length&&!preserved)return null;
    return {looks,...(preserved?{preservedHistoricalNotes:preserved}:{})};
  }
  const hasSnapshotPendingProfile=snap=>Array.isArray(snap?.pending)&&snap.pending.some(x=>x?.kind==="profile"&&x?.record_id==="preferences");
  const isSnapshotProfileEdited=snap=>Boolean(snap&&typeof snap==="object"&&(
    snap.profileEdited===true||
    hasSnapshotPendingProfile(snap)||
    ["pending_edit","pending_clear","acked_edit","acked_clear"].includes(snap.profileState)
  ));
  const hasSnapshotProfileField=snap=>Boolean(snap&&typeof snap==="object"&&(
    snap.profilePresent===true||
    isSnapshotProfileEdited(snap)||
    ["remote_present","remote_empty"].includes(snap.profileState)||
    (snap.profilePresent!==false&&Object.prototype.hasOwnProperty.call(snap,"profile")&&snap.profile!==undefined&&(snap.profile!==null||snap.profileEdited===true))
  ));
  function describeSnapshotProfile(snap){
    if(!isPlainObject(snap))return {state:"omitted",present:false,edited:false,pending:false,value:undefined,revision:0,pendingEntry:null,conflict:false};
    const pendingEntry=Array.isArray(snap.pending)
      ? (snap.pending.find(x=>x?.kind==="profile"&&x?.record_id==="preferences")||null)
      : null;
    const rawRev=Number.isInteger(snap.profileRevision)&&snap.profileRevision>0
      ? snap.profileRevision
      : (Number.isInteger(snap.profileUpdatedAt)&&snap.profileUpdatedAt>0
        ? snap.profileUpdatedAt
        : (Number.isInteger(pendingEntry?.profileRevision)&&pendingEntry.profileRevision>0?pendingEntry.profileRevision:0));
    let state=PROFILE_STATES.has(snap.profileState)?snap.profileState:null;
    if(!state){
      if(pendingEntry){
        state=pendingEntry.is_deleted===true?"pending_clear":"pending_edit";
      }else if(snap.profileEdited===true){
        const hasVal=isPlainObject(snap.profile);
        state=hasVal?"acked_edit":"acked_clear";
      }else if(snap.profilePresent===true||(snap.profilePresent!==false&&isPlainObject(snap.profile))){
        state=isPlainObject(snap.profile)?"remote_present":"remote_empty";
      }else{
        state="omitted";
      }
    }
    let value=undefined;
    if(state==="pending_clear"||state==="acked_clear"||state==="remote_empty"){
      value=null;
    }else if(state==="pending_edit"){
      value=isPlainObject(snap.profile)?clone(snap.profile):(isPlainObject(pendingEntry?.payload)?clone(pendingEntry.payload):null);
      if(value===null)state="pending_clear";
    }else if(state==="acked_edit"||state==="remote_present"){
      value=isPlainObject(snap.profile)?clone(snap.profile):(isPlainObject(pendingEntry?.payload)?clone(pendingEntry.payload):null);
      if(value===null)state=state==="acked_edit"?"acked_clear":"remote_empty";
    }
    const edited=["pending_edit","pending_clear","acked_edit","acked_clear"].includes(state);
    const present=state!=="omitted";
    const pending=state==="pending_edit"||state==="pending_clear";
    const normalizedPending=pending
      ? (pendingEntry?clone(pendingEntry):{
          kind:"profile",
          record_id:"preferences",
          payload:state==="pending_clear"?{}:clone(value),
          is_deleted:state==="pending_clear",
          ...(rawRev>0?{profileRevision:rawRev}:{})
        })
      : null;
    return {
      state,
      present,
      edited,
      pending,
      value,
      revision:edited?rawRev:0,
      pendingEntry:normalizedPending,
      conflict:snap.profileConflict===true
    };
  }
  function selectWinningProfile(baseDesc,newerDesc){
    const a=baseDesc||{state:"omitted",present:false,edited:false,pending:false,value:undefined,revision:0,pendingEntry:null,conflict:false};
    const b=newerDesc||{state:"omitted",present:false,edited:false,pending:false,value:undefined,revision:0,pendingEntry:null,conflict:false};
    const priorConflict=Boolean(a.conflict||b.conflict);
    if(!a.present&&!b.present)return {...b,conflict:priorConflict};
    if(a.present&&!b.present)return {...a,conflict:priorConflict};
    if(!a.present&&b.present)return {...b,conflict:priorConflict};
    if(a.edited&&!b.edited)return {...a,conflict:priorConflict};
    if(!a.edited&&b.edited)return {...b,conflict:priorConflict};
    if(!a.edited&&!b.edited){
      if(b.state==="remote_present")return {...b,conflict:priorConflict};
      if(a.state==="remote_present")return {...a,conflict:priorConflict};
      return {...b,conflict:priorConflict};
    }
    const sameClear=(a.value===null)&&(b.value===null);
    const sameValue=sameClear||(isPlainObject(a.value)&&isPlainObject(b.value)&&canonicalJson(a.value)===canonicalJson(b.value));
    if(a.revision>0&&b.revision>0){
      if(b.revision>a.revision)return {...b,conflict:priorConflict};
      if(a.revision>b.revision)return {...a,conflict:priorConflict};
      if(sameValue){
        if(!b.pending&&a.pending)return {...b,conflict:priorConflict};
        if(!a.pending&&b.pending)return {...a,conflict:priorConflict};
        return {...b,conflict:priorConflict};
      }
      return {...b,conflict:true};
    }
    if(b.revision>0&&a.revision===0)return {...b,conflict:priorConflict};
    if(a.revision>0&&b.revision===0)return {...a,conflict:priorConflict};
    if(a.edited&&b.edited&&!sameValue)return {...b,conflict:true};
    return {...b,conflict:priorConflict};
  }
  // Recovery conflict evidence is local metadata, excluded from KINDS uploads.
  function validCustodyConflictKey(value){
    if(value==='*')return true;
    if(typeof value!=='string')return false;
    const separator=value.indexOf(':');
    return separator>0&&Object.keys(empty()).includes(value.slice(0,separator))&&value.slice(separator+1).trim().length>0;
  }
  function mergeCustodyConflicts(...lists){
    const unique=new Map();
    for(const list of lists)for(const item of Array.isArray(list)?list:(list==null?[]:[list])){
      const evidence=item&&validCustodyConflictKey(item.key)?item:{key:'*',reason:'UNRECOGNIZED_CONFLICT_SHAPE',original:item??null};
      unique.set(canonicalJson(evidence),clone(evidence));
    }
    return [...unique.values()];
  }
  function discoverBeforePrune(snapshots,prior){
    const observed=new Map();let conflicts=mergeCustodyConflicts(prior);
    for(const snap of snapshots)for(const kind of Object.keys(empty())){
      for(const item of Array.isArray(snap?.state?.[kind])?snap.state[kind]:[]){
        if(!item?.id)continue;
        const entry=kind+':'+item.id;
        const rev=Math.max(Number(item._recordRevision)||0,Number(snap?.recordRevisions?.[entry])||0);
        for(const previous of observed.get(entry)||[]){
          if(previous.revision===rev&&canonicalJson(previous.value)!==canonicalJson(item))
            conflicts=mergeCustodyConflicts(conflicts,[{key:entry,local:clone(previous.value),remote:clone(item),reason:'pre_prune_equal_or_unversioned_state'}]);
        }
        const values=observed.get(entry)||[];values.push({revision:rev,value:clone(item)});observed.set(entry,values);
      }
    }
    return conflicts;
  }
  function retainConflictOperations(targetState,snapshots,pendingMap){
    const groups=new Map();
    for(const snap of snapshots)for(const operation of Array.isArray(snap?.pending)?snap.pending:[]){
      if(!Object.keys(empty()).includes(operation?.kind)||!operation.record_id)continue;
      const entry=operation.kind+':'+operation.record_id;
      const operations=groups.get(entry)||new Map();operations.set(canonicalJson(operation),clone(operation));groups.set(entry,operations);
    }
    let conflicts=mergeCustodyConflicts(targetState.recordConflicts);
    for(const [entry,operations] of groups){
      const values=[...operations.values()];const semantic=new Set(values.map(operation=>{
        const value=clone(operation);delete value.conflict;delete value.conflictHeld;return canonicalJson(value);
      }));
      if(semantic.size>1)conflicts=mergeCustodyConflicts(conflicts,[{key:entry,operations:values,reason:'distinct_pending_operations'}]);
      if(values.some(x=>x.conflict||x.conflictHeld))conflicts=mergeCustodyConflicts(conflicts,[{key:entry,reason:'pending_conflict_flag'}]);
    }
    const keys=new Set(conflicts.map(x=>x.key));
    for(const [entry,operations] of groups)if(keys.has('*')||keys.has(entry)){
      for(const operation of operations.values())conflicts=mergeCustodyConflicts(conflicts,[{key:entry,operation:clone(operation),reason:'pending_operation_custody'}]);
      const held=pendingMap.get(entry);
      if(held)pendingMap.set(entry,{...held,conflict:true,conflictHeld:true});
    }
    targetState.recordConflicts=conflicts;
    return keys;
  }
  function reconcileRecoverySnapshotsForStore(_uid,existingSnap,incomingSnap){
    if(!isValidRecoverySnapshot(incomingSnap))return isValidRecoverySnapshot(existingSnap)?existingSnap:null;
    const durableArchive=extractPureArchiveFromRoots(existingSnap,incomingSnap);
    const hasDurableArchive=Object.keys(durableArchive).length>0;
    if(!isValidRecoverySnapshot(existingSnap)){
      const first=clone(incomingSnap);
      if(first.state){
        if(Object.prototype.hasOwnProperty.call(first.state,'recordConflicts'))first.state.recordConflicts=mergeCustodyConflicts(first.state.recordConflicts);
        stripOpaqueLookFields(first.state);
        if(hasDurableArchive)first.state.preservedHistoricalNotes=clone(durableArchive);
      }
      return first;
    }
    const kinds=Object.keys(empty());
    const mergedState=empty();
    mergedState.recordConflicts=discoverBeforePrune([existingSnap,incomingSnap],mergeCustodyConflicts(existingSnap.state?.recordConflicts,incomingSnap.state?.recordConflicts));
    const pendingMap=new Map();
    for(const src of [existingSnap.pending,incomingSnap.pending]){
      for(const x of Array.isArray(src)?src:[]){
        if(x?.kind&&x.record_id){
          const k=x.kind+":"+x.record_id;
          const prev=pendingMap.get(k);
          const prevRev=Number.isInteger(prev?.recordRevision)&&prev.recordRevision>0?prev.recordRevision:0;
          const nextRev=Number.isInteger(x.recordRevision)&&x.recordRevision>0?x.recordRevision:0;
          if(prev&&nextRev===prevRev&&JSON.stringify(prev)!==JSON.stringify(x)){
            mergedState.recordConflicts.push({key:k,local:clone(prev),remote:clone(x),reason:'equal_pending_revision'});
            pendingMap.set(k,{...prev,conflict:true});
          }else if(!prev||nextRev>prevRev)pendingMap.set(k,clone(x));
        }
      }
    }
    const mergeNumericMap=(mapA,mapB)=>{
      const out={
        ...(isPlainObject(mapA)?mapA:{}),
        ...(isPlainObject(mapB)?mapB:{})
      };
      if(isPlainObject(mapA)&&isPlainObject(mapB)){
        for(const [k,v] of Object.entries(mapA)){
          const a=Number(v)||0,b=Number(mapB[k])||0;
          out[k]=Math.max(a,b);
        }
      }
      return out;
    };
    const ackedRevisions=mergeNumericMap(existingSnap.ackedRecordRevisions,incomingSnap.ackedRecordRevisions);
    const ackedDeleted=mergeNumericMap(existingSnap.ackedDeletedRecords,incomingSnap.ackedDeletedRecords);
    const recordRevs=mergeNumericMap(existingSnap.recordRevisions,incomingSnap.recordRevisions);
    const mergedByKind=new Map();
    for(const k of kinds){
      const byId=new Map();
      const itemRevOf=(item,snap)=>{
        const entryKey=k+":"+item?.id;
        return Math.max(Number(item?._recordRevision)||0,Number(snap?.recordRevisions?.[entryKey])||0);
      };
      const isTombstoned=(item,snap)=>{
        const entryKey=k+":"+item?.id;
        const delRev=Number(ackedDeleted[entryKey])||0;
        if(delRev<=0)return false;
        const itemRev=itemRevOf(item,snap);
        return delRev>=Math.max(1,itemRev);
      };
      for(const item of Array.isArray(existingSnap.state?.[k])?existingSnap.state[k]:[]){
        if(item?.id&&!pendingMap.get(k+":"+item.id)?.is_deleted&&!isTombstoned(item,existingSnap)){
          byId.set(item.id,clone(item));
        }
      }
      for(const item of Array.isArray(incomingSnap.state?.[k])?incomingSnap.state[k]:[]){
        if(item?.id&&!pendingMap.get(k+":"+item.id)?.is_deleted&&!isTombstoned(item,incomingSnap)){
          const prevItem=byId.get(item.id);
          const prevRev=prevItem?itemRevOf(prevItem,existingSnap):0;
          const nextRev=itemRevOf(item,incomingSnap);
          if(prevItem&&nextRev===prevRev&&JSON.stringify(prevItem)!==JSON.stringify(item)){
            mergedState.recordConflicts=mergedState.recordConflicts||[];
            mergedState.recordConflicts.push({key:k+':'+item.id,local:clone(prevItem),remote:clone(item),reason:'equal_or_unversioned_record'});
          }else if(!prevItem||nextRev>prevRev)byId.set(item.id,clone(item));
        }
      }
      mergedByKind.set(k,byId);
    }
    // Preserve full operation custody before evaluating any record ACK watermark.
    const conflictKeys=retainConflictOperations(mergedState,[existingSnap,incomingSnap],pendingMap);
    for(const [entry,change] of [...pendingMap.entries()]){
      if(entry==='profile:preferences'||conflictKeys.has('*')||conflictKeys.has(entry)||change.conflict||change.conflictHeld)continue;
      const cRev=Number.isInteger(change?.recordRevision)&&change.recordRevision>0?change.recordRevision:0;
      const aRev=Number(ackedRevisions[entry])||0;
      if(cRev>0&&aRev>=cRev)pendingMap.delete(entry);
    }
    for(const k of kinds){
      const byId=mergedByKind.get(k);
      for(const change of pendingMap.values()){
        if(change.kind===k){
          if(change.is_deleted)byId.delete(change.record_id);
          else if(change.payload?.id===change.record_id)byId.set(change.record_id,clone(change.payload));
        }
      }
      mergedState[k]=[...byId.values()];
    }
    stripOpaqueLookFields(mergedState);
    if(hasDurableArchive)mergedState.preservedHistoricalNotes=clone(durableArchive);
    const mergedPhotos=[...new Set([...(Array.isArray(existingSnap.photos)?existingSnap.photos:[]),...(Array.isArray(incomingSnap.photos)?incomingSnap.photos:[])])];
    const existingProf=describeSnapshotProfile(existingSnap);
    const incomingProf=describeSnapshotProfile(incomingSnap);
    const winningProf=selectWinningProfile(existingProf,incomingProf);
    const ackedProfileRevision=Math.max(
      Number(existingSnap.ackedProfileRevision||0),
      Number(incomingSnap.ackedProfileRevision||0),
      (!winningProf.pending&&winningProf.edited&&winningProf.revision>0)?winningProf.revision:0
    );
    if(winningProf.pending&&winningProf.pendingEntry){
      const entryCopy=clone(winningProf.pendingEntry);
      if(winningProf.conflict)entryCopy.conflict=true;
      pendingMap.set("profile:preferences",entryCopy);
    }else{
      pendingMap.delete("profile:preferences");
    }
    const updatedAt=Math.max(Number(existingSnap.updatedAt||0),Number(incomingSnap.updatedAt||0));
    const reconciled={
      state:mergedState,
      pending:[...pendingMap.values()],
      photos:mergedPhotos,
      profileState:winningProf.state,
      profilePresent:winningProf.present,
      profileEdited:winningProf.edited,
      ...(winningProf.revision>0?{profileRevision:winningProf.revision,profileUpdatedAt:winningProf.revision}:{}),
      ...(ackedProfileRevision>0?{ackedProfileRevision}:{}),
      ...(winningProf.conflict?{profileConflict:true}:{}),
      ...(Object.keys(ackedRevisions).length?{ackedRecordRevisions:ackedRevisions}:{}),
      ...(Object.keys(ackedDeleted).length?{ackedDeletedRecords:ackedDeleted}:{}),
      ...(Object.keys(recordRevs).length?{recordRevisions:recordRevs}:{}),
      ...(updatedAt>0?{updatedAt}:{}),
      hydrated:Boolean(existingSnap.hydrated||incomingSnap.hydrated),
      cacheFailed:Boolean(incomingSnap.cacheFailed??existingSnap.cacheFailed)
    };
    if(winningProf.present)reconciled.profile=winningProf.value===null?null:clone(winningProf.value);
    return reconciled;
  }
  async function saveAccountRecovery(uid,snapshot) {
    if(typeof uid!=="string"||!uid||!isValidRecoverySnapshot(snapshot))return false;
    const db=await databasePromise;
    if(!db)return false;
    return new Promise(resolve=>{
      let settled=false;
      const settle=v=>{if(settled)return;settled=true;resolve(v);};
      try{
        const tx=db.transaction("photos","readwrite");
        const store=tx.objectStore("photos");
        const recKey=recoveryRecordKey(uid);
        let putSucceeded=false;
        let archiveRoot=null;
        const failClosed=()=>{
          try{tx.abort();}catch{}
          settle(false);
        };
        tx.oncomplete=()=>{
          if(putSucceeded&&archiveRoot){
            try{archiveOnlyAccountOriginals(uid,archiveRoot);}catch{}
          }
          settle(putSucceeded);
        };
        tx.onerror=()=>settle(false);
        tx.onabort=()=>settle(false);
        const getReq=store.get(recKey);
        getReq.onerror=()=>failClosed();
        getReq.onsuccess=()=>{
          try{
            let existingSnap=null;
            if(getReq.result!==undefined){
              if(typeof getReq.result!=="string"){
                failClosed();
                return;
              }
              let parsed;
              try{parsed=JSON.parse(getReq.result);}catch{
                failClosed();
                return;
              }
              if(!isValidRecoverySnapshot(parsed)){
                failClosed();
                return;
              }
              existingSnap=parsed;
            }
            const reconciled=reconcileRecoverySnapshotsForStore(uid,existingSnap,snapshot);
            if(!isValidRecoverySnapshot(reconciled)){
              failClosed();
              return;
            }
            const requiredArchive=extractPureArchiveFromRoots(existingSnap,snapshot);
            const requiredIds=Object.keys(requiredArchive);
            if(requiredIds.length>0){
              const storedArchive=normalizeArchive(reconciled.state?.preservedHistoricalNotes);
              for(const lookId of requiredIds){
                const reqEntry=requiredArchive[lookId];
                const gotEntry=storedArchive[lookId];
                if(!gotEntry||reqEntry.notes.some(n=>!gotEntry.notes.includes(n))){
                  failClosed();
                  return;
                }
                for(const f of OPAQUE_ATTACHMENT_FIELDS){
                  const reqVals=Array.isArray(reqEntry.fields?.[f])?reqEntry.fields[f]:[];
                  const gotVals=Array.isArray(gotEntry.fields?.[f])?gotEntry.fields[f]:[];
                  if(reqVals.some(v=>!gotVals.includes(v))){
                    failClosed();
                    return;
                  }
                }
              }
            }
            const serialized=JSON.stringify(reconciled);
            archiveRoot={
              looks:[],
              preservedHistoricalNotes:requiredArchive
            };
            const putReq=store.put(serialized,recKey);
            putReq.onsuccess=()=>{putSucceeded=true;};
            putReq.onerror=()=>failClosed();
          }catch{
            failClosed();
          }
        };
      }catch{
        settle(false);
      }
    });
  }
  async function loadAccountRecovery(uid) {
    if(typeof uid!=="string"||!uid)return {ok:false,status:"failed",snapshot:null};
    const db=await databasePromise;
    if(!db)return {ok:false,status:"failed",snapshot:null};
    return new Promise(resolve=>{
      let settled=false;
      const settle=v=>{if(settled)return;settled=true;resolve(v);};
      try{
        const tx=db.transaction("photos","readonly");
        tx.onerror=()=>settle({ok:false,status:"failed",snapshot:null});
        tx.onabort=()=>settle({ok:false,status:"failed",snapshot:null});
        const req=tx.objectStore("photos").get(recoveryRecordKey(uid));
        req.onerror=()=>settle({ok:false,status:"failed",snapshot:null});
        req.onsuccess=()=>{
          try{
            if(req.result===undefined){
              settle({ok:true,status:"empty",snapshot:null});
              return;
            }
            if(typeof req.result!=="string"){
              settle({ok:false,status:"failed",snapshot:null});
              return;
            }
            let parsed;
            try{parsed=JSON.parse(req.result);}catch{
              settle({ok:false,status:"failed",snapshot:null});
              return;
            }
            if(!isValidRecoverySnapshot(parsed)){
              settle({ok:false,status:"failed",snapshot:null});
              return;
            }
            settle({ok:true,status:"ok",snapshot:parsed});
          }catch{
            settle({ok:false,status:"failed",snapshot:null});
          }
        };
      }catch{
        settle({ok:false,status:"failed",snapshot:null});
      }
    });
  }
  async function loadGuestPhoto(id) {
    return await readPhoto("guest-"+id,activeUser?.id||null,authSwitch) || await readPhoto(id,activeUser?.id||null,authSwitch);
  }
  async function savePhoto(id,data) {
    if(!id||!data)return;
    const ownerUid=activeUser?.id||null,ownerSwitch=authSwitch;
    const key=ownerUid&&cloudAdapter?cloudAdapter.accountPhotoKey(ownerUid,id):"guest-"+id;
    const saved=await writePhoto(key,data,ownerUid,ownerSwitch);
    if(saved&&ownerUid&&sameAuthSession(ownerUid,ownerSwitch)&&cloudAdapter){
      const queued=cloudAdapter.savePhoto(id);
      if(queued===false)localStoreWarning=true;
    }
  }
  async function loadPhoto(id) {
    if(!id)return null;
    const ownerUid=activeUser?.id||null,ownerSwitch=authSwitch;
    if(!ownerUid||!cloudAdapter)return loadGuestPhoto(id);
    const key=cloudAdapter.accountPhotoKey(ownerUid,id);
    const local=await readPhoto(key,ownerUid,ownerSwitch);
    if(!sameAuthSession(ownerUid,ownerSwitch))return null;
    if(local)return local;
    const fromCloud=await cloudAdapter.fetchPhoto(id);
    if(!sameAuthSession(ownerUid,ownerSwitch))return null;
    if(fromCloud){await writePhoto(key,fromCloud,ownerUid,ownerSwitch);return sameAuthSession(ownerUid,ownerSwitch)?fromCloud:null;}
    return null;
  }
  async function clearAccountPhotos(uid) {
    for(const key of photoCache.keys())if(key.startsWith("account-"+uid+"-"))photoCache.delete(key);
    // Device-copy deletion of localStorage/IndexedDB is unconditionally blocked
    // until complete category-specific account persistence and recovery exist.
    return false;
  }
  async function clearGuestPhotos() {
    for(const id of guestState().inspirations.map(x=>x.id)) {
      photoCache.delete("guest-"+id);photoCache.delete(id);
    }
    const db=await databasePromise;
    if(!db)return;
    try{
      const tx=db.transaction("photos","readwrite");
      for(const id of guestState().inspirations.map(x=>x.id)){
        tx.objectStore("photos").delete("guest-"+id);
        tx.objectStore("photos").delete(id);
      }
    }catch{}
  }
  async function attachPhoto(element,id) {
    const ownerUid=activeUser?.id||null,ownerSwitch=authSwitch;
    const data=await loadPhoto(id);
    if(!data||!element.isConnected||!sameAuthSession(ownerUid,ownerSwitch))return;
    element.src=data;
    element.alt="Original inspiration photo";
  }
  function safeCatalogImageUrl(value){
    return window.MatchlatchCheckoutModel?.safeUrl?.(value,{checkout:false})||"";
  }
  function imageFrame(id,cls="library-card-photo",productImage="") {
    const wrap=document.createElement("div");
    wrap.className=cls;
    const img=document.createElement("img");
    img.alt="Original inspiration photo";
    img.loading="lazy";
    wrap.append(img);
    const safeProductImage=!id&&productImage?safeCatalogImageUrl(productImage):"";
    if(safeProductImage){
      img.src=safeProductImage;
      img.alt="Saved catalog product";
      img.referrerPolicy="no-referrer";
      img.addEventListener("error",()=>{
        if(!img.isConnected)return;
        img.remove();
        const fallback=document.createElement("span");
        fallback.className="placeholder";
        fallback.textContent="Catalog product image unavailable";
        wrap.append(fallback);
      },{once:true});
      return wrap;
    }
    attachPhoto(img,id).then(()=>{
      if(!img.getAttribute("src")&&img.isConnected) {
        img.remove();
        const fallback=document.createElement("span");
        fallback.className="placeholder";
        fallback.textContent=!id?"Catalog outfit — no inspiration photo":activeUser?"Photo unavailable — reconnect to sync":"Photo unavailable on this device";
        wrap.append(fallback);
      }
    });
    return wrap;
  }
  function node(tag,cls,text) {
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(text!==undefined)n.textContent=esc(text);
    return n;
  }
  function btn(label,fn,cls="link-button") {
    const b=node("button",cls,label);
    b.type="button";
    b.addEventListener("click",fn);
    return b;
  }
  function link(query,label="Explore shopping ↗") {
    const a=node("a",null,label);
    a.href="https://www.google.com/search?tbm=shop&q="+encodeURIComponent(esc(query));
    a.rel="noopener noreferrer";
    a.target="_blank";
    return a;
  }
  function lookFor(id) {return dbState.looks.find(x=>x.id===id);}
  function inspirationFor(id) {return dbState.inspirations.find(x=>x.id===id);}
  function currentLook() {return lookFor(currentLookId);}
  function collectionFor(id){return dbState.collections.find(x=>x.id===id);}
  function collectionForInspiration(id){
    const inspiration=inspirationFor(id);
    return inspiration?.collectionId?collectionFor(inspiration.collectionId):null;
  }
  function collectionName(inspirationId){
    return collectionForInspiration(inspirationId)?.name||"Unfiled";
  }
  function createCollection(rawName){
    if(!requireAccount())return null;
    const name=esc(rawName).replace(/\s+/g," ").trim().slice(0,80);
    if(!name){feedback("Enter a collection name.");return null;}
    const existing=dbState.collections.find(x=>x.name.toLowerCase()===name.toLowerCase());
    if(existing){
      if(localStoreWarning){
        const retryRes=commitAccountMutation(()=>{});
        if(!retryRes.ok){
          reportGenericMutationFailure(retryRes,"Collection");
          return null;
        }
        feedback("Collection created: "+existing.name);
        return existing.id;
      }
      feedback("That collection already exists. You can add items to it.");
      return existing.id;
    }
    const collection={id:uid(),name,createdAt:new Date().toISOString()};
    const res=commitAccountMutation(()=>{
      dbState.collections.unshift(collection);
    });
    if(!res.ok){
      reportGenericMutationFailure(res,"Collection");
      return null;
    }
    feedback("Collection created: "+name);
    return collection.id;
  }
  function assignToCollection(inspirationId,collectionId){
    if(!requireAccount())return false;
    const inspiration=inspirationFor(inspirationId);
    if(!inspiration)return false;
    if(collectionId && !collectionFor(collectionId))return false;
    const res=commitAccountMutation(()=>{
      const inspiration=inspirationFor(inspirationId);
      if(!inspiration)return;
      if(collectionId)inspiration.collectionId=collectionId;
      else delete inspiration.collectionId;
    });
    if(res.ok||res.candidatePersisted){
      if(activePage==="styles")renderStyles();
      if(activePage==="studio")decorateResult(currentLook());
      if(activePage==="cart")renderCart();
    }
    if(!res.ok){
      reportGenericMutationFailure(res,"Collection update");
      return false;
    }
    feedback(collectionId?"Filed in "+collectionFor(collectionId).name+".":"Moved to Unfiled.");
    return true;
  }
  function collectionPicker(inspirationId){
    const container=node("div","collection-control");
    const toggle=btn("Folder: "+collectionName(inspirationId)+" ▾",()=>{
      const expanded=container.querySelector(".collection-editor");
      if(expanded){expanded.remove();toggle.setAttribute("aria-expanded","false");return;}
      const form=document.createElement("form");
      form.className="collection-editor";
      form.setAttribute("aria-label","Organize inspiration into collection");
      const select=document.createElement("select");
      select.setAttribute("aria-label","Choose collection");
      const choices=[
        ["","Unfiled (no folder)"],
        ...dbState.collections.map(x=>[x.id,x.name]),
        ["__new__","＋ New collection…"]
      ];
      for(const [id,title] of choices)select.add(new Option(title,id));
      const current=inspirationFor(inspirationId)?.collectionId||"";
      select.value=collectionFor(current)?current:"";
      const input=document.createElement("input");
      input.type="text";input.maxLength=80;input.placeholder="Collection name";
      input.setAttribute("aria-label","New collection name");
      input.hidden=true;
      select.addEventListener("change",()=>{
        input.hidden=select.value!=="__new__";
        input.required=select.value==="__new__";
        if(!input.hidden)input.focus();
      });
      const controls=node("div","collection-editor-actions");
      const save=node("button","library-primary","Save");
      save.type="submit";
      controls.append(save,btn("Cancel",()=>{form.remove();toggle.setAttribute("aria-expanded","false");},"quiet-button"));
      form.append(select,input,controls);
      form.addEventListener("submit",event=>{
        event.preventDefault();
        const id=select.value==="__new__"?createCollection(input.value):select.value;
        if(id===null)return;
        if(!assignToCollection(inspirationId,id))return;
        if(activePage!=="styles"){form.remove();toggle.textContent="Folder: "+collectionName(inspirationId)+" ▾";toggle.setAttribute("aria-expanded","false");}
      });
      container.append(form);toggle.setAttribute("aria-expanded","true");
      select.focus();
    },"collection-picker-button");
    toggle.setAttribute("aria-expanded","false");
    container.append(toggle);
    return container;
  }
  function refreshCounts() {
    const c=$("cart-count");
    if(c)c.textContent=dbState.cart.length?String(dbState.cart.length):"";
  }

  function showPage(page,updateHash=true,initialLanding=false) {
    // Keep old links valid while allowing focused, shareable Closet subpages.
    const path=(location.hash||"").slice(1).split("/");
    const closetPages=["overview","collections","wants","favorites","shortlist","checkout","outfits","purchases","inspirations"];
    if(!updateHash&&["closet","styles"].includes(page)&&path.length>1&&closetPages.includes(path[1]))
      selectedTab=path[1];
    if(page==="cart"){selectedTab="shortlist";page="styles";}
    if(page==="closet")page="styles";
    if(page==="me")page="account";
    if(!["mood","studio","store","styles","account"].includes(page))page="studio";
    if(!["store","studio"].includes(page)&&!loggedIn()) {
      requireAccount(()=>showPage(page,updateHash));
      return false;
    }
    guestStudioLanding=page==="studio"&&!loggedIn();
    activePage=page;
    document.querySelectorAll(".app-screen").forEach(section=>section.hidden=section.id!=="screen-"+page);
    document.querySelectorAll(".bottom-nav button").forEach(button=>{
      const active=button.dataset.page===(page==="styles"?"closet":page==="account"?"me":page);
      button.classList.toggle("active",active);
      if(active)button.setAttribute("aria-current","page");else button.removeAttribute("aria-current");
    });
    const destination=page==="styles"
      ? "closet"+(selectedTab==="overview"?"":"/"+selectedTab)
      : page==="account"?"me":page;
    if(updateHash && location.hash!=="#"+destination)history.pushState(null,"","#"+destination);
    if(page==="styles")renderStyles();
    if(page==="account")renderAccount();
    window.dispatchEvent(new CustomEvent("matchlatch:page",{detail:{page}}));
    window.scrollTo({top:0,behavior:"auto"});
    return true;
  }
  function readLocation() {
    const hash=(location.hash||"").replace("#","").split("?")[0].split("/")[0].toLowerCase();
    if(["mood","closet","studio","store","me","styles","cart","account"].includes(hash))return hash;
    return "studio";
  }
  window.addEventListener("matchlatch:account-ui-ready",()=>{if(!loggedIn()&&pendingProtectedAction)requireAccount(pendingProtectedAction);});
  window.addEventListener("matchlatch:account-dismissed",()=>{if(!loggedIn())pendingProtectedAction=null;});
  document.querySelectorAll(".bottom-nav button").forEach(b=>b.addEventListener("click",()=>{
    if(b.dataset.page==="closet"){selectedTab="overview";selectedLookDetail=null;selectedCollectionId=null;}
    showPage(b.dataset.page);
  }));
  document.querySelectorAll("[data-nav-page]").forEach(b=>b.addEventListener("click",()=>showPage(b.dataset.navPage)));
  window.addEventListener("hashchange",()=>showPage(readLocation(),false));
  window.addEventListener("popstate",()=>showPage(readLocation(),false));
  // The Studio landing is public, but photo intake starts a private look.
  // Gate before requesting camera access or opening a file picker.
  const guardedStudioInputs="#open-camera,#drop,#photo,#camera-fallback,#change,#retake-camera";
  function guardStudioIntake(event){
    if(loggedIn()||!event.target?.closest?.(guardedStudioInputs))return;
    event.preventDefault();
    event.stopImmediatePropagation();
    requireAccount(()=>showPage("studio"));
  }
  document.addEventListener("click",guardStudioIntake,true);
  document.addEventListener("drop",guardStudioIntake,true);
  document.addEventListener("change",guardStudioIntake,true);
  document.addEventListener("keydown",event=>{
    if(!loggedIn()&&["Enter"," "].includes(event.key)&&event.target?.matches?.("#drop"))guardStudioIntake(event);
  },true);
  refreshCounts();
  const initialDestination=readLocation();
  if(["studio","store"].includes(initialDestination))showPage(initialDestination,false,!location.hash);
  else{
    showPage("studio",false,true);
    pendingProtectedAction=()=>showPage(initialDestination,false);
  }

  function captureLook(input,photoData,profile) {
    if(!requireAccount(()=>showPage("studio")))return false;
    if(!input||!input.item||!Array.isArray(input.pieces))return false;
    const prevLookId=currentLookId;
    const now=new Date().toISOString();
    const inspirationId=uid();
    const lookId=uid();
    const label=esc(input.item.label || "Untitled inspiration").slice(0,150);
    const look={
      id:lookId,inspirationId,createdAt:now,label,
      mode:input.mode==="ai"?"ai":"guided",saved:false,
      item:{
        label,category:esc(input.item.category).slice(0,60),
        color:esc(input.item.color).slice(0,60),
        details:esc(input.item.details).slice(0,360)
      },
      budget:Number(profile.budget)||200,
      pieces:input.pieces.slice(0,3).map((piece,i)=>({
        type:esc(piece.type).slice(0,70),
        description:esc(piece.description).slice(0,220),
        searchQuery:esc(piece.searchQuery).slice(0,240),
        target:Math.round((Number(profile.budget)||200)*[.38,.37,.25][i])
      }))
    };
    const res=commitAccountMutation(()=>{
      dbState.inspirations.unshift({id:inspirationId,label,createdAt:now});
      if(activeUser?.id&&input.styleNotes){
        captureAccountOriginals(activeUser.id,{looks:[{id:lookId,styleNotes:esc(input.styleNotes).slice(0,450)}]});
      }
      dbState.looks.unshift(look);
    });
    if(!res.ok&&!res.candidatePersisted){
      currentLookId=prevLookId;
      decorateResult(currentLook());
      reportGenericMutationFailure(res,"Look generation");
      return false;
    }
    currentLookId=lookId;
    if(photoData)void savePhoto(inspirationId,photoData);
    decorateResult(look);
    if(!res.ok)reportGenericMutationFailure(res,"Look generation");
    return res.ok;
  }

  function favoriteExists(lookId,index) {
    return dbState.favorites.some(x=>x.lookId===lookId&&x.pieceIndex===index);
  }
  function cartExists(lookId,index) {
    return dbState.cart.some(x=>x.lookId===lookId&&x.pieceIndex===index);
  }
  function toggleFavorite(lookId,index) {
    if(!requireAccount(()=>toggleFavorite(lookId,index)))return false;
    const ownerId=activeUser?.id||null,ownerSwitch=authSwitch;
    const existing=dbState.favorites.find(x=>x.lookId===lookId&&x.pieceIndex===index);
    const removedCopy=existing?clone(existing):null;
    let candidateFav=null;
    if(!existing){
      const look=lookFor(lookId),piece=look?.pieces[index];
      if(!piece||piece.shopRef&&piece.sourceState?.status==="unavailable")return false;
      candidateFav={id:uid(),inspirationId:look.inspirationId,lookId,pieceIndex:index,...clone(piece),createdAt:new Date().toISOString()};
    }
    const restoreFavorite=()=>{
      if(!sameAuthSession(ownerId,ownerSwitch))return;
      const undoRes=commitAccountMutation(()=>{
        if(!dbState.favorites.some(x=>x.id===removedCopy.id))dbState.favorites.unshift(clone(removedCopy));
      },{ownerUid:ownerId,ownerSwitch});
      if(activePage==="styles")renderStyles();if(activePage==="studio")decorateResult(currentLook());
      if(undoRes.ok)feedback("Restored to favorites.");
      else reportGenericMutationFailure(undoRes,"Favorite restoration",!undoRes.candidatePersisted?"Undo":null,!undoRes.candidatePersisted?restoreFavorite:null);
    };
    const res=commitAccountMutation(()=>{
      if(removedCopy)dbState.favorites=dbState.favorites.filter(x=>x.id!==removedCopy.id);
      else if(candidateFav)dbState.favorites.unshift(candidateFav);
    },{ownerUid:ownerId,ownerSwitch});
    if(activePage==="styles")renderStyles();
    if(activePage==="studio")decorateResult(currentLook());
    if(!res.ok){
      reportGenericMutationFailure(
        res,
        removedCopy?"Favorite removal":"Favorite",
        removedCopy&&!res.rolledBack?"Undo":null,
        removedCopy&&!res.rolledBack?restoreFavorite:null
      );
      return false;
    }
    if(removedCopy)feedback("Removed from favorites.","Undo",restoreFavorite);
    else feedback("Saved to favorites.");
    return true;
  }
  function addToCart(lookId,index) {
    if(!requireAccount(()=>addToCart(lookId,index)))return false;
    const look=lookFor(lookId),piece=look?.pieces[index];
    if(!piece||piece.shopRef&&piece.sourceState?.status==="unavailable")return false;
    const key=window.MatchlatchCheckoutModel?.identity(piece);
    const existing=cartExists(lookId,index)||Boolean(key&&dbState.cart.some(x=>window.MatchlatchCheckoutModel.identity(x)===key));
    if(existing&&!localStoreWarning) {
      if(activePage==="studio")decorateResult(currentLook());
      if(activePage==="styles")renderStyles();
      if(activePage==="cart")renderCart();
      feedback("Already in your cart.","View cart",()=>showPage("cart"));
      return true;
    }
    const candidateCart=existing?null:{id:uid(),inspirationId:look.inspirationId,lookId,pieceIndex:index,...clone(piece),
      source:piece.shopRef&&secureProductUrl(piece.productUrl)?"retailer":"look",quantity:1,
      createdAt:new Date().toISOString()};
    const res=commitAccountMutation(()=>{
      if(candidateCart)dbState.cart.unshift(candidateCart);
    });
    if(activePage==="studio")decorateResult(currentLook());
    if(activePage==="styles")renderStyles();
    if(activePage==="cart")renderCart();
    if(!res.ok){
      reportGenericMutationFailure(res,"Cart item");
      return false;
    }
    feedback(existing?"Already in your cart.":"Added to cart.","View cart",()=>showPage("cart"));
    return true;
  }
  function toggleSaveLook(lookId) {
    if(!requireAccount(()=>toggleSaveLook(lookId)))return false;
    const look=lookFor(lookId);
    if(!look)return false;
    const ownerId=activeUser?.id||null,ownerSwitch=authSwitch;
    const nextSaved=!look.saved;
    const restoreSavedLook=()=>{
      if(!sameAuthSession(ownerId,ownerSwitch))return;
      const undoRes=commitAccountMutation(()=>{
        const target=lookFor(lookId);
        if(target)target.saved=true;
      },{ownerUid:ownerId,ownerSwitch});
      if(activePage==="studio")decorateResult(currentLook());if(activePage==="styles")renderStyles();
      if(undoRes.ok)feedback("Outfit saved.");
      else reportGenericMutationFailure(undoRes,"Outfit save",!undoRes.candidatePersisted?"Undo":null,!undoRes.candidatePersisted?restoreSavedLook:null);
    };
    const res=commitAccountMutation(()=>{
      const target=lookFor(lookId);
      if(target)target.saved=nextSaved;
    },{ownerUid:ownerId,ownerSwitch});
    if(activePage==="studio")decorateResult(currentLook());
    if(activePage==="styles")renderStyles();
    if(!res.ok){
      reportGenericMutationFailure(
        res,
        nextSaved?"Outfit save":"Outfit removal",
        !nextSaved&&!res.rolledBack?"Undo":null,
        !nextSaved&&!res.rolledBack?restoreSavedLook:null
      );
      return false;
    }
    if(nextSaved)feedback("Outfit saved.","My Closet",()=>{selectedTab="outfits";showPage("styles");});
    else feedback("Outfit removed from saved looks.","Undo",restoreSavedLook);
    return true;
  }
  function decorateResult(look) {
    if(!look)return;
    const root=$("look-actions");
    if(root){
      root.replaceChildren();
      root.append(btn(look.saved?"✓ Outfit saved":"♡ Save this outfit",()=>toggleSaveLook(look.id),
        look.saved?"look-action":"look-action primary"));
      root.append(btn("View My Closet ↗",()=>showPage("styles"),"look-action"));
      root.append(collectionPicker(look.inspirationId));
    }
    const items=document.querySelectorAll("#suggestions .result-item");
    items.forEach((row,index)=>{
      const left=row.querySelector(".result-item-content");
      if(!left)return;
      left.querySelector(".item-actions")?.remove();
      const actions=node("div","item-actions");
      actions.append(btn(favoriteExists(look.id,index)?"♥ Favorited":"♡ Favorite",()=>toggleFavorite(look.id,index)));
      actions.append(btn(cartExists(look.id,index)?"✓ In cart":"＋ Add to cart",()=>addToCart(look.id,index)));
      left.append(actions);
    });
  }

  function renderCollections(target){
    if(selectedCollectionId){
      const unfiled=selectedCollectionId==="__unfiled__";
      const folder=unfiled?null:collectionFor(selectedCollectionId);
      if(!unfiled&&!folder){selectedCollectionId=null;renderCollections(target);return;}
      const heading=node("div","collection-view-heading");
      const title=node("div");
      title.append(node("div","micro-title","Your personal collection"));
      title.append(node("h2",null,unfiled?"Unfiled":folder.name));
      const actions=node("div","library-actions");
      actions.append(btn("← All collections",()=>{selectedCollectionId=null;renderStyles();},"library-subtle"));
      heading.append(title,actions);target.append(heading);
      if(folder){
        const edit=document.createElement("form");edit.className="collection-rename";
        const input=document.createElement("input");input.type="text";input.value=folder.name;
        input.maxLength=80;input.required=true;input.setAttribute("aria-label","Rename collection");
        const save=node("button","library-subtle","Rename");save.type="submit";
        edit.append(input,save);
        edit.addEventListener("submit",event=>{
          event.preventDefault();
          const next=input.value.replace(/\s+/g," ").trim().slice(0,80);
          if(!next)return;
          if(dbState.collections.some(x=>x.id!==folder.id&&x.name.toLowerCase()===next.toLowerCase())){
            feedback("Another collection already has that name.");return;
          }
          const folderId=folder.id;
          const res=commitAccountMutation(()=>{
            const targetFolder=collectionFor(folderId);
            if(!targetFolder)return;
            targetFolder.name=next;targetFolder.updatedAt=new Date().toISOString();
          });
          if(!res.ok&&!res.candidatePersisted){
            reportGenericMutationFailure(res,"Collection rename");
            return;
          }
          renderStyles();
          if(res.ok)feedback("Collection renamed.");
          else reportGenericMutationFailure(res,"Collection rename");
        });
        actions.append(edit,btn("Delete folder",()=>{
          if(!confirm("Delete the collection “"+folder.name+"”? Photos, outfits, favorites and purchases will stay in Unfiled."))return;
          const folderId=folder.id;
          const res=commitAccountMutation(()=>{
            for(const insp of dbState.inspirations)if(insp.collectionId===folderId)delete insp.collectionId;
            dbState.collections=dbState.collections.filter(x=>x.id!==folderId);
          });
          if(!res.ok&&!res.candidatePersisted){
            renderStyles();
            reportGenericMutationFailure(res,"Collection deletion");
            return;
          }
          selectedCollectionId=null;renderStyles();
          if(res.ok)feedback("Collection removed. Your items are safe in Unfiled.");
          else reportGenericMutationFailure(res,"Collection deletion");
        },"quiet-button"));
      }
      const ids=new Set(dbState.inspirations.filter(x=>unfiled?!collectionFor(x.collectionId):x.collectionId===folder.id).map(x=>x.id));
      const counts=[
        ["Starting photos",dbState.inspirations.filter(x=>ids.has(x.id)).length,renderInspirations],
        ["Saved outfits",dbState.looks.filter(x=>x.saved&&ids.has(x.inspirationId)).length,renderOutfits],
        ["Favorite items",dbState.favorites.filter(x=>ids.has(x.inspirationId)).length,renderFavorites],
        ["Recorded purchases",dbState.purchases.filter(x=>ids.has(x.inspirationId)).length,renderPurchases]
      ];
      if(!ids.size){
        const empty=node("div","collection-empty");
        empty.append(node("h3",null,"Your collection is ready"));
        empty.append(node("p",null,"Find an inspiration or saved outfit and choose its Folder button to file it here."));
        empty.append(btn("Browse inspirations ↗",()=>{
          selectedTab="inspirations";renderStyles();
        },"library-primary"));
        target.append(empty);return;
      }
      for(const [name,count,render] of counts){
        if(!count)continue;
        const section=node("section","collection-section");
        section.append(node("h3",null,name+" · "+count));
        render(section,ids);target.append(section);
      }
      return;
    }
    const bar=node("div","collections-create");
    const intro=node("div");
    intro.append(node("h2",null,"Your collections"));
    intro.append(node("p",null,"Name a moment, trip, occasion, or idea. Everything attached to each inspiration stays together."));
    const form=document.createElement("form");form.className="collections-create-form";
    const input=document.createElement("input");input.type="text";input.maxLength=80;
    input.required=true;input.placeholder="e.g. Miami 2027 Ideas";
    input.setAttribute("aria-label","New collection name");
    const create=node("button","library-primary","＋ New collection");create.type="submit";
    form.append(input,create);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      const id=createCollection(input.value);
      if(!id)return;
      selectedCollectionId=id;renderStyles();
    });
    bar.append(intro,form);target.append(bar);
    const grid=node("div","collections-grid");
    const folderRows=[...dbState.collections,{id:"__unfiled__",name:"Unfiled",system:true}];
    for(const collection of folderRows){
      const ids=new Set(dbState.inspirations.filter(x=>collection.system?!collectionFor(x.collectionId):x.collectionId===collection.id).map(x=>x.id));
      const looks=dbState.looks.filter(x=>x.saved&&ids.has(x.inspirationId)).length;
      const favorites=dbState.favorites.filter(x=>ids.has(x.inspirationId)).length;
      const purchases=dbState.purchases.filter(x=>ids.has(x.inspirationId)).length;
      const card=btn("",()=>{selectedCollectionId=collection.id;renderStyles();},"collection-card");
      card.setAttribute("aria-label","Open collection "+collection.name);
      card.append(node("span","collection-icon","▣"));
      card.append(node("strong",null,collection.name));
      card.append(node("span","collection-card-meta",
        [ids.size+" inspiration"+(ids.size===1?"":"s"),
        looks+" saved look"+(looks===1?"":"s"),
        favorites+" favorite"+(favorites===1?"":"s"),
        purchases+" purchase"+(purchases===1?"":"s")].join(" · ")));
      card.append(node("span","collection-card-arrow","Open ↗"));
      grid.append(card);
    }
    target.append(grid);
  }

  function openClosetTab(tab){
    if(!requireAccount(()=>openClosetTab(tab)))return;
    const allowed=["overview","collections","wants","favorites","shortlist","checkout","outfits","purchases","inspirations"];
    selectedTab=allowed.includes(tab)?tab:"overview";
    selectedLookDetail=null;
    if(selectedTab!=="collections")selectedCollectionId=null;
    showPage("closet");
  }
  function renderClosetOverview(target){
    const wants=new Set([...dbState.favorites,...dbState.cart].map(x=>x.source==="retailer"
      ? "retailer:"+(window.MatchlatchCheckoutModel.sourceKey(x)||x.id)
      : x.lookId+":"+x.pieceIndex)).size;
    const sections=[
      ["Collections",dbState.collections.length,"collections","Your folders and saved ideas","folder","folders"],
      ["Saved looks",dbState.looks.filter(x=>x.saved).length,"outfits","Outfits you've kept","saved look","saved looks"],
      ["Favorites",dbState.favorites.length,"favorites","Pieces you love","piece","pieces"],
      ["Wants",wants,"wants","Pieces you want to explore","piece","pieces"],
      ["Shopping shortlist",dbState.cart.length,"shortlist","Pieces to shop later","piece","pieces"],
      ["Owned",dbState.purchases.length,"purchases","Purchases you've recorded","recorded purchase","recorded purchases"],
      ["Inspiration photos",dbState.inspirations.length,"inspirations","Your starting images","photo","photos"]
    ];
    const grid=node("div","closet-overview");
    for(const [title,count,tab,description,singular,plural] of sections){
      const entry=btn("",()=>openClosetTab(tab),"closet-summary-tile");
      const countLabel=count ? count+" "+(count===1?singular:plural) : "Nothing saved yet";
      entry.append(node("strong",null,title),
        node("span","closet-summary-metric",countLabel),
        node("small",null,description),
        node("span","closet-summary-arrow","Open ↗"));
      grid.append(entry);
    }
    target.append(grid);
  }
  function renderWants(target){
    target.append(node("p","library-caption","Favorites and your shopping shortlist, all in one place. Nothing here is a confirmed purchase."));
    if(!dbState.favorites.length&&!dbState.cart.length){
      showEmpty(target,"Your want list starts here.","Save a favorite or shortlist a piece from Studio to keep track of it here.");
      return;
    }
    if(dbState.favorites.length){
      const section=node("section","closet-subsection");
      section.append(node("h2",null,"Favorites"));
      renderFavorites(section);target.append(section);
    }
    if(dbState.cart.length){
      const section=node("section","closet-subsection");
      renderCart(section);
      section.prepend(node("h2",null,"Shopping shortlist"));
      target.append(section);
    }
  }
  function renderStyles() {
    const nav=$("styles-tabs");
    const content=$("styles-body");
    $("screen-styles").dataset.closetView=selectedTab==="overview"?"home":"detail";
    nav.replaceChildren();
    content.replaceChildren();
    const sections={
      overview:"My Closet",collections:"Collections",wants:"Wants",favorites:"Favorites",
      shortlist:"Shopping shortlist",checkout:"Checkout",outfits:"Saved looks",purchases:"Owned",inspirations:"Inspiration photos"
    };
    nav.removeAttribute("role");nav.removeAttribute("aria-label");
    content.removeAttribute("aria-labelledby");
    content.setAttribute("aria-label",sections[selectedTab]||"My Closet");
    if(selectedTab!=="overview"){
      const back=btn("← My Closet",()=>openClosetTab("overview"),"flow-back");
      const heading=node("h2","closet-page-title",sections[selectedTab]||"My Closet");
      nav.append(back,heading);
    }
    const caption=selectedTab==="collections"
      ? "Named folders keep your inspiration photos, looks and shopping items together."
      : selectedTab==="purchases"
        ? "Owned items are purchases you entered yourself, not retailer-verified orders."
        : selectedTab==="shortlist"
          ? "Your saved pieces, ready when you are."
          : selectedTab==="checkout"
            ? "Review your pieces before continuing to the retailer."
          : selectedTab==="wants"
            ? "Wants combines your favorite pieces and shopping shortlist."
            : activeUser?"Private closet · Syncs when connected. Under current retention rules, unverified merchant details and associated style notes may be removed on sync or reload.":"Sign in to save items. Previous device-only items stay on this device until you choose to move them.";
    if(selectedTab!=="overview")content.append(node("p","library-caption",caption));
    if(activeUser&&cloudAdapter){
      const syncText=cloudAdapter.getStatus?.()||"";
      if(syncText&&syncText!=="Your account is connected."){
        const syncRow=node("div","closet-sync-status");
        syncRow.append(node("span","library-meta",syncText),btn("Retry sync",()=>{void window.MatchlatchCloud?.retry?.();},"quiet-button"));
        content.append(syncRow);
      }
    }
    if(selectedLookDetail){renderLookDetails(content,selectedLookDetail);return;}
    if(selectedTab==="overview")renderClosetOverview(content);
    if(selectedTab==="collections")renderCollections(content);
    if(selectedTab==="wants")renderWants(content);
    if(selectedTab==="shortlist")renderCart(content);
    if(selectedTab==="checkout")renderCheckout(content);
    if(selectedTab==="inspirations")renderInspirations(content);
    if(selectedTab==="outfits")renderOutfits(content);
    if(selectedTab==="favorites")renderFavorites(content);
    if(selectedTab==="purchases")renderPurchases(content);
  }
  function openLookDetails(lookId) {
    selectedTab="outfits";
    selectedLookDetail=lookId;
    showPage("closet");
    const el=$("look-detail");
    if(el)el.scrollIntoView({behavior:"smooth",block:"start"});
  }
  async function reopenTree(lookId){
    const look=lookFor(lookId);
    if(!look)return;
    showPage("studio");
    window.MatchlatchResetStudio?.();
    currentLookId=look.id;
    $("result-title").textContent="Your saved outfit";
    $("mode").textContent=look.mode==="ai"?"AI-CURATED LOOK":"GUIDED LOOK";
    $("found-title").textContent=look.item?.label||look.label;
    $("found-meta").textContent=[look.item?.color,look.item?.category].filter(Boolean).join(" · ");
    $("found-details").textContent=look.item?.details||"";
    $("style-notes").textContent="";
    const photo=$("result-photo");
    const image=await loadPhoto(look.inspirationId);
    if(currentLookId!==lookId)return;
    if(image){photo.src=image;photo.hidden=false;}
    else{photo.removeAttribute("src");photo.hidden=true;}
    $("results").style.display="block";
    $("suggestions").replaceChildren();
    const legacy=$("styling-suggestions");
    if(legacy){legacy.hidden=true;legacy.open=false;}
    decorateResult(look);
    window.MatchlatchShop?.init({mode:look.mode,item:look.item,pieces:look.pieces},
      window.MatchlatchStyleProfile?.get?.()||{},look.shopSelections||{});
    window.MatchlatchStudioFlow?.open("look");
    $("results").scrollIntoView({behavior:"smooth",block:"start"});
  }
  function renderLookDetails(target,lookId) {
    const look=lookFor(lookId);
    if(!look){selectedLookDetail=null;return;}
    const detail=node("section","look-detail");
    detail.id="look-detail";
    const top=node("div","look-detail-heading");
    const headings=node("div");
    headings.append(node("div","micro-title","Inspired by your original photo"));
    headings.append(node("h2",null,look.label));
    top.append(headings,btn("Close details ×",()=>{selectedLookDetail=null;renderStyles();},"library-subtle"));
    detail.append(top);
    const detailPhoto=(look.pieces||[]).map(p=>safeCatalogImageUrl(p?.productImage)).find(Boolean)||"";
    detail.append(imageFrame(look.inspirationId,"look-detail-photo",detailPhoto));
    const list=node("div","look-detail-items");
    look.pieces.forEach((piece,index)=>{
      const item=node("div","look-detail-item");
      const text=node("div");
      text.append(node("div","library-meta",piece.type+" · Target "+money(piece.target)));
      text.append(node("strong",null,piece.description));
      const actions=node("div","library-actions");
      const directUrl=window.MatchlatchCheckoutModel?.destination?.(piece)||"";
      if(directUrl){
        const a=node("a",null,"Open retailer ↗");
        a.href=directUrl;a.target="_blank";a.rel="noopener noreferrer";
        actions.append(a);
      }else{
        actions.append(link(piece.searchQuery));
      }
      actions.append(btn(favoriteExists(look.id,index)?"Remove favorite":"Favorite",()=>{toggleFavorite(look.id,index);renderStyles();}));
      actions.append(btn(cartExists(look.id,index)?"In cart ✓":"Add to cart",()=>{addToCart(look.id,index);renderStyles();}));
      item.append(text,actions);list.append(item);
    });
    detail.append(list);
    const bottom=node("div","library-actions");
    bottom.append(btn("Shop this outfit ↗",()=>void reopenTree(look.id),"library-primary"));
    bottom.append(btn(look.saved?"Remove saved outfit":"Save outfit",()=>toggleSaveLook(look.id)));
    if(look.inspirationId)bottom.append(btn("View original photo ↗",()=>{selectedLookDetail=null;focusInspiration(look.inspirationId);}));
    bottom.append(collectionPicker(look.inspirationId));
    detail.append(bottom);
    target.append(detail);
  }

  function showEmpty(parent,heading,message,buttonLabel="Create a look") {
    const box=node("div","empty-state");
    box.append(node("h3",null,heading),node("p",null,message));
    box.append(btn(buttonLabel,()=>startFreshStudio(),"library-primary"));
    parent.append(box);
  }
  function makeCard(inspirationId,title,meta,description,productImage="") {
    const card=node("article","library-card");
    card.append(imageFrame(inspirationId,"library-card-photo",productImage));
    const body=node("div","library-card-body");
    body.append(node("div","library-meta",meta),node("h3","library-card-title",title));
    if(description)body.append(node("p",null,description));
    card.append(body);
    return {card,body};
  }
  function focusInspiration(id) {
    selectedTab="inspirations";selectedInspiration=id;
    showPage("styles");
    const el=document.getElementById("inspiration-"+id);
    if(el)el.scrollIntoView({behavior:"smooth",block:"center"});
  }
  function renderInspirations(target,ids=null) {
    const inspirations=ids?dbState.inspirations.filter(x=>ids.has(x.id)):dbState.inspirations;
    if(!inspirations.length){
      showEmpty(target,"Your inspiration library starts here.","Analyze or style your first photo to see it connected to outfits, favorites and purchases.");
      return;
    }
    const grid=node("div","library-grid");
    for(const insp of inspirations) {
      const count=dbState.looks.filter(x=>x.inspirationId===insp.id).length;
      const {card,body}=makeCard(insp.id,insp.label,
        dateLabel(insp.createdAt)+" · "+count+" curated look"+(count===1?"":"s"),
        selectedInspiration===insp.id?"This is the original photo linked to your saved looks and purchases.":"");
      card.id="inspiration-"+insp.id;
      const actions=node("div","library-actions");
      actions.append(btn("View related looks",()=>{
        const linked=dbState.looks.find(x=>x.inspirationId===insp.id);
        if(linked)openLookDetails(linked.id);
      }));
      actions.append(collectionPicker(insp.id));
      body.append(actions);
      grid.append(card);
    }
    target.append(grid);
  }
  function renderOutfits(target,ids=null) {
    const looks=dbState.looks.filter(x=>x.saved&&(!ids||ids.has(x.inspirationId)));
    if(!looks.length) {
      showEmpty(target,"No saved looks yet.","After MATCHLATCH builds a look, choose “Save this outfit.” Your original photo will stay connected.");
      return;
    }
    const grid=node("div","library-grid");
    for(const look of looks) {
      const lookImage=(look.pieces||[]).map(p=>safeCatalogImageUrl(p?.productImage)).find(Boolean)||"";
      const {card,body}=makeCard(look.inspirationId,look.label,
        (look.mode==="ai"?"AI curated":"Guided styling")+" · "+dateLabel(look.createdAt),
        [...(look.shopSelections?Object.values(look.shopSelections).map(x=>x.title):[]),
          ...look.pieces.slice(0,3).map(x=>x.description)].join(" · "),
        lookImage);
      const actions=node("div","library-actions");
      actions.append(btn("Open outfit ↗",()=>openLookDetails(look.id)));
      actions.append(btn("Private Shop ↗",()=>void reopenTree(look.id)));
      if(look.inspirationId)actions.append(btn("View inspiration ↗",()=>focusInspiration(look.inspirationId)));
      actions.append(btn("Remove saved outfit",()=>toggleSaveLook(look.id),"quiet-button"));
      actions.append(collectionPicker(look.inspirationId));
      body.append(actions);
      grid.append(card);
    }
    target.append(grid);
  }
  async function appendLiveShopLink(actions,item) {
    if(!item?.shopRef){actions.append(link(item.searchQuery));return;}
    if(!window.MatchlatchCheckoutModel.sourceKey(item)||item.sourceState?.status==="unavailable"){actions.append(node("span","library-meta","Unavailable merchant reference"));return;}
    const status=node("span","library-meta","Checking retailer price…");
    actions.append(status);
    try {
      const qs=new URLSearchParams({mode:"verify",id:item.shopRef.productId,
        variant:item.shopRef.variantId,max:"10000"});
      const response=await fetch("/api/shop?"+qs.toString(),{cache:"no-store"});
      const payload=await response.json();
      if(!actions.isConnected)return;
      status.remove();
      if(response.ok && window.MatchlatchCheckoutModel.sameSource(item,payload.item) && payload.item?.available && payload.item?.url){
        const a=node("a",null,money(payload.item.price)+" · Open retailer ↗");
        a.href=payload.item.merchantProductUrl||payload.item.url;a.target="_blank";a.rel="noopener noreferrer";
        actions.append(a);
        window.MatchlatchSavings?.attach?.(actions,payload.item);
      } else {

        actions.append(node("span","library-meta","Saved product is no longer available"));
      }
    }catch {
      if(!actions.isConnected)return;
      status.remove();

      actions.append(node("span","library-meta","Live price unavailable"));
    }
  }
  function renderFavorites(target,ids=null) {
    const favorites=ids?dbState.favorites.filter(x=>ids.has(x.inspirationId)):dbState.favorites;
    if(!favorites.length) {
      showEmpty(target,"No favorite items yet.","Favorite a suggested piece from any MATCHLATCH outfit to keep it here.");
      return;
    }
    const grid=node("div","library-grid");
    for(const fav of favorites){
      const {card,body}=makeCard(fav.inspirationId,fav.description,
        fav.type+" · "+(fav.shopRef?"Price when selected ":"Suggested target ")+money(fav.target),
        fav.inspirationId?"Inspired by "+(inspirationFor(fav.inspirationId)?.label||"your original photo"):"Saved from Studio catalog",
        fav.productImage||"");
      const actions=node("div","library-actions");
      void appendLiveShopLink(actions,fav);
      actions.append(btn("Add to cart",()=>addToCart(fav.lookId,fav.pieceIndex)));
      actions.append(btn("View outfit",()=>openLookDetails(fav.lookId)));
      actions.append(btn("View photo",()=>focusInspiration(fav.inspirationId)));
      actions.append(btn("Remove favorite",()=>toggleFavorite(fav.lookId,fav.pieceIndex),"quiet-button"));
      actions.append(collectionPicker(fav.inspirationId));
      body.append(actions);grid.append(card);
    }
    target.append(grid);
  }
  function commitOwnedMutation(ownerUid,ownerSwitch,mutateFn){
    return commitAccountMutation(mutateFn,{ownerUid,ownerSwitch,requireUiPrompt:false});
  }
  function openOwnedWardrobeForm(target){
    const prior=document.getElementById("owned-wardrobe-editor");
    if(prior){prior._cleanup?.();prior.remove();}
    const formOwnerId=activeUser?.id||null,formAuthSwitch=authSwitch;
    const draftId=uid();
    const panel=node("section","purchase-form");
    panel.id="owned-wardrobe-editor";
    panel.append(node("h3",null,"Add an item you already own"));
    panel.append(node("p",null,"Saved privately to your account; eligible as a $0 owned piece in Studio catalog outfit building. No photos are sent to AI while AI gates are held."));
    const form=document.createElement("form");
    const addField=(name,title,type,required,max,placeholder="")=>{
      const label=node("label",null,title);
      const input=document.createElement(type==="select"?"select":"input");
      input.name=name;
      if(type!=="select"){input.type=type;if(max)input.maxLength=max;if(placeholder)input.placeholder=placeholder;}
      input.required=Boolean(required);
      label.append(input);
      form.append(label);
      return input;
    };
    const slot=addField("slot","Category","select",true);
    for(const [val,lbl] of [["shirt","Shirt / Top"],["pants","Pants / Bottom"],["jacket","Jacket / Outerwear"],["shoes","Shoes / Footwear"],["hat","Hat"],["scarf","Scarf"],["watch","Watch"],["belt","Belt"],["socks","Socks"]])slot.add(new Option(lbl,val));
    const desc=addField("description","Item description","text",true,140,"e.g. Charcoal wool overshirt");
    const color=addField("color","Main color (optional)","text",false,40,"e.g. charcoal");
    const size=addField("size","Exact size (optional)","text",false,40,"e.g. M or 10");
    const fit=addField("fit","Fit (optional)","text",false,40,"e.g. relaxed");
    const notes=addField("notes","Notes (optional)","text",false,240);
    notes.parentElement.className="wide";
    let inspSelect=null;
    if(dbState.inspirations.length){
      inspSelect=addField("inspirationId","Link saved inspiration photo (optional)","select",false);
      inspSelect.add(new Option("None",""));
      for(const insp of dbState.inspirations)inspSelect.add(new Option(insp.label||"Saved inspiration",insp.id));
    }
    const statusMsg=node("p","library-meta","");
    statusMsg.setAttribute("role","status");
    statusMsg.setAttribute("aria-live","polite");
    statusMsg.hidden=true;
    const closePanel=()=>{
      window.removeEventListener("matchlatch:auth-transition",onFormAuthTransition);
      panel.remove();
    };
    const onFormAuthTransition=e=>{
      const nextUid=e?.detail?.user?.id||null;
      const nextSwitch=e?.detail?.authSwitch;
      if(nextUid!==formOwnerId||(formOwnerId!==null&&nextSwitch!==formAuthSwitch))closePanel();
    };
    panel._cleanup=closePanel;
    window.addEventListener("matchlatch:auth-transition",onFormAuthTransition);
    const actions=node("div","purchase-actions");
    const submit=node("button","library-primary","Save owned item");
    submit.type="submit";
    actions.append(submit,btn("Cancel",closePanel,"library-subtle"));
    form.append(statusMsg,actions);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(formOwnerId&&!sameAuthSession(formOwnerId,formAuthSwitch)){
        closePanel();
        if(!activeUser?.id)requireAccount();
        else feedback("Account changed; opened My Closet for the signed-in account.");
        return;
      }
      if(!requireAccount()){
        statusMsg.hidden=false;
        statusMsg.textContent="Sign in to save an owned item. Your entry is kept here.";
        return;
      }
      const cleanDesc=String(desc.value||"").trim().slice(0,140);
      if(cleanDesc.length<3){
        statusMsg.hidden=false;
        statusMsg.textContent="Enter at least 3 characters for the item description.";
        desc.focus();
        return;
      }
      const chosenSlot=slot.value||"shirt";
      const slotHints={shirt:/shirt|top|tee|sweater|hoodie|blouse/i,pants:/pants|trousers|jeans|shorts|chinos/i,jacket:/jacket|coat|blazer/i,shoes:/shoes|sneakers|boots|loafers/i,hat:/hat|cap|beanie/i,scarf:/scarf/i,watch:/watch|timepiece/i,belt:/belt/i,socks:/socks?/i};
      const normalizedTitle=slotHints[chosenSlot]?.test(cleanDesc)?cleanDesc:cleanDesc+" "+chosenSlot;
      const candidateItem={
        id:draftId,
        source:"user-entered",
        owned:true,
        slot:chosenSlot,
        type:chosenSlot,
        description:normalizedTitle.slice(0,155),
        color:String(color.value||"").trim().slice(0,40),
        size:String(size.value||"").trim().slice(0,40),
        fit:String(fit.value||"").trim().slice(0,40),
        notes:String(notes.value||"").trim().slice(0,240),
        inspirationId:inspSelect?.value||null,
        lookId:null,
        createdAt:new Date().toISOString()
      };
      const outcome=commitOwnedMutation(activeUser.id,authSwitch,state=>{
        state.purchases=[candidateItem,...state.purchases.filter(x=>x.id!==draftId)];
        return state;
      });
      if(!outcome.ok){
        if(outcome.outcome==="confirmed_rollback"){
          statusMsg.hidden=false;
          statusMsg.textContent="Could not save this owned item because browser storage or cloud sync cache is unavailable. Changes were rolled back; your input is kept so you can retry.";
          feedback("Owned item could not be saved. Changes were rolled back; your input is kept to retry.");
        }else if(outcome.outcome==="confirmed_candidate_persistence"){
          if(activePage==="styles"){
            renderStyles();
            target.prepend(panel);
          }
          statusMsg.hidden=false;
          statusMsg.textContent="Saved in local account storage, but cloud sync confirmation is incomplete (queued changes may still sync in the background). Your entry is kept here so you can retry once storage recovers.";
          feedback("Saved in local account storage, but cloud sync confirmation is incomplete (background sync may still run). Retry once storage recovers.");
        }else{
          if(activePage==="styles"){
            renderStyles();
            target.prepend(panel);
          }
          statusMsg.hidden=false;
          statusMsg.textContent="Could not verify whether this owned item was saved or rolled back (storage readback or cloud sync confirmation failed). Your entry is kept here so you can retry once storage recovers.";
          feedback("Could not verify whether this owned item was saved or rolled back. Your input is kept to retry.");
        }
        submit.focus();
        return;
      }
      statusMsg.hidden=true;
      statusMsg.textContent="";
      closePanel();
      selectedTab="purchases";
      selectedLookDetail=null;
      showPage("styles");
      feedback("Owned item saved to My Closet.");
    });
    panel.append(form);
    target.prepend(panel);
    desc.focus();
  }
  function removeOwnedItem(purchase){
    const ownerId=activeUser?.id||null,ownerSwitch=authSwitch,removedCopy=clone(purchase);
    const restoreRemovedPurchase=()=>{
      if(!sameAuthSession(ownerId,ownerSwitch))return;
      const undoRes=commitOwnedMutation(ownerId,ownerSwitch,state=>{
        if(!state.purchases.some(x=>x.id===removedCopy.id))state.purchases.unshift(clone(removedCopy));
        return state;
      });
      renderStyles();
      if(undoRes.ok){
        feedback("Restored to Owned.");
      }else if(undoRes.outcome==="confirmed_rollback"){
        feedback("Owned item could not be restored. Changes were rolled back; use Undo after storage recovers.","Undo",restoreRemovedPurchase);
      }else if(undoRes.outcome==="confirmed_candidate_persistence"){
        feedback("Restored in local account storage, but cloud sync confirmation is incomplete (background sync may still run).");
      }else{
        feedback("Could not verify whether restoration was saved or rolled back. Use Undo again once storage recovers.","Undo",restoreRemovedPurchase);
      }
    };
    const rmRes=commitOwnedMutation(ownerId,ownerSwitch,state=>{
      state.purchases=state.purchases.filter(x=>x.id!==removedCopy.id);
      return state;
    });
    renderStyles();
    if(rmRes.ok){
      feedback("Removed from Owned.","Undo",restoreRemovedPurchase);
    }else if(rmRes.outcome==="confirmed_rollback"){
      feedback("Owned item could not be removed. Changes were rolled back.");
    }else if(rmRes.outcome==="confirmed_candidate_persistence"){
      feedback("Removed in local account storage, but cloud sync confirmation is incomplete (background sync may still run). Use Undo to restore.","Undo",restoreRemovedPurchase);
    }else{
      feedback("Could not verify whether removal was saved or rolled back. Check My Closet once storage recovers, or use Undo to ensure the item is kept.","Undo",restoreRemovedPurchase);
    }
  }
  function renderPurchases(target,ids=null) {
    if(!ids){
      const controls=node("div","library-actions");
      controls.append(btn("Add an item you already own +",()=>openOwnedWardrobeForm(target),"library-primary"));
      target.append(controls);
    }
    const purchases=ids?dbState.purchases.filter(x=>ids.has(x.inspirationId)):dbState.purchases;
    if(!purchases.length){
      showEmpty(target,"No owned items or purchases recorded yet.","Add a piece you already wear, or record a purchase after buying from a retailer.");
      return;
    }
    for(const purchase of purchases) {
      const entry=node("article","purchase-summary");
      entry.append(imageFrame(purchase.inspirationId,"purchase-photo"));
      const content=node("div");
      const hasOrderDetails=Boolean(purchase.userPurchase||(Number.isFinite(Number(purchase.paid))&&Number(purchase.paid)>0)||purchase.retailer);
      content.append(node("div","library-meta",hasOrderDetails?"Self-reported purchase · "+dateLabel(purchase.userPurchase?.date||purchase.date||purchase.createdAt):"User-supplied wardrobe piece · "+dateLabel(purchase.createdAt)));
      content.append(node("h3",null,purchase.description));
      if(hasOrderDetails){
        content.append(node("p",null,((purchase.userPurchase?.retailer||purchase.retailer)?"Retailer: "+(purchase.userPurchase?.retailer||purchase.retailer)+" · ":"")+"Amount recorded: "+money(purchase.userPurchase?.paid??purchase.paid)));
      }else{
        const specs=[purchase.slot||purchase.type,purchase.color,purchase.size?"Size "+purchase.size:"",purchase.fit].filter(Boolean).join(" · ");
        content.append(node("p",null,"$0 owned wardrobe item"+(specs?" · "+specs:"")));
      }
      if(purchase.inspirationId)content.append(node("p",null,"Original inspiration: "+(inspirationFor(purchase.inspirationId)?.label||"Unavailable")));
      if(purchase.notes)content.append(node("p",null,"Notes: "+purchase.notes));
      const actions=node("div","library-actions");
      if(purchase.inspirationId)actions.append(btn("View original photo ↗",()=>focusInspiration(purchase.inspirationId)));
      if(purchase.lookId)actions.append(btn("View curated outfit",()=>openLookDetails(purchase.lookId)));
      actions.append(collectionPicker(purchase.inspirationId));
      actions.append(btn("Remove from Owned",()=>removeOwnedItem(purchase),"quiet-button"));
      content.append(actions);entry.append(content);target.append(entry);
    }
  }


  // Real catalog products use the existing Closet cart and persistence.
  // No parallel shopping bag and no inferred retailer checkout sessions.
  const secureProductUrl=value=>{
    return window.MatchlatchCheckoutModel?.safeUrl(value,{checkout:true})||"";
  };
  const moneyAmount=x=>Number.isFinite(Number(x))&&Number(x)>=0?Number(x):null;
  function addRetailProduct(item){
    if(!window.MatchlatchCheckoutModel.canSave(item)){feedback("This catalog is for owner Preview evaluation. Product data and imagery are not saved.");return false;}
    if(!requireAccount(()=>addRetailProduct(item)))return false;
    const price=moneyAmount(item?.price),url=window.MatchlatchCheckoutModel?.safeUrl(item?.merchantProductUrl||item?.url);
    const productId=String(item?.productId||""),variantId=String(item?.variantId||"");
    const shopify=/^gid:\/\/shopify\//.test(productId)&&/^gid:\/\/shopify\//.test(variantId);
    const awin=item?.source==="awin"&&/^awin:[1-9][0-9]{0,9}:.{1,200}$/.test(productId)
      &&/^awin:[1-9][0-9]{0,9}:.{1,200}$/.test(variantId)
      &&productId.split(":")[1]===variantId.split(":")[1]
      &&item.requiresMerchantVerification===true&&item.stockVerifiedLive===false;
    if(!item||item.available!==true||item.currency!=="USD"||!price||!url||
       (!shopify&&!awin)){
      feedback("This item is not available to add right now.");
      return false;
    }
    const selectionKey=window.MatchlatchCheckoutModel.identity({shopRef:{productId,variantId,provider:String(item.source||""),merchantId:String(item.merchantId||"")},merchantId:String(item.merchantId||""),merchantProductUrl:url});
    const alreadyInCart=dbState.cart.some(x=>window.MatchlatchCheckoutModel.identity(x)===selectionKey);
    if(alreadyInCart&&!localStoreWarning){
      feedback("Already in your cart.","View cart",()=>openClosetTab("shortlist"));
      return true;
    }
    const title=String(item.title||"Retailer item").trim().slice(0,155);
    const retailer=String(item.merchant||new URL(url).hostname).trim().slice(0,90);
    const candidateCart=alreadyInCart?null:{
      id:uid(),source:"retailer",lookId:null,inspirationId:null,sourceState:{status:"available",rights:"retained",redacted:false},
      type:String(item.slot||"Clothing").slice(0,36),description:title,target:price,
      currency:"USD",retailer,productUrl:url,merchantProductUrl:url,quantity:1,
      merchantId:String(item.merchantId||""),color:String(item.color||""),options:Array.isArray(item.options)?clone(item.options):[],userIntent:{options:Array.isArray(item.options)?clone(item.options):[],size:String(item.size||""),color:String(item.color||"")},
      productImage:secureProductUrl(item.image),imageAlt:String(item.imageAlt||title).slice(0,150),
      size:String(item.size||"").slice(0,36),variant:String(item.variant||"").slice(0,100),
      checkedAt:String(item.checkedAt||""),
      shopRef:{productId,variantId,merchantId:String(item.merchantId||""),slot:String(item.slot||"shirt"),provider:String(item.source||"")},
      createdAt:new Date().toISOString()
    };
    const res=commitAccountMutation(()=>{
      if(candidateCart)dbState.cart.unshift(candidateCart);
    });
    if(activePage==="styles")renderStyles();
    if(!res.ok){
      reportGenericMutationFailure(res,"Shortlist item");
      return false;
    }
    feedback(alreadyInCart?"Already in your cart.":"Added to cart.","View cart",()=>openClosetTab("shortlist"));
    return true;
  }
  function cartImage(item){
    if(item.source!=="retailer")return imageFrame(item.inspirationId,"cart-thumb");
    const frame=node("div","cart-thumb commerce-cart-photo");
    const url=secureProductUrl(item.productImage);
    if(url){
      const img=node("img");img.src=url;img.alt=String(item.imageAlt||item.description);
      img.loading="lazy";
      img.addEventListener("error",()=>{img.remove();frame.append(node("span","placeholder","Image unavailable"));},{once:true});
      frame.append(img);
    }else frame.append(node("span","placeholder","Image unavailable"));
    return frame;
  }
  function removeCartItem(item){
    if(!requireAccount(()=>removeCartItem(item)))return false;
    const ownerId=activeUser?.id||null,ownerSwitch=authSwitch,removedCopy=clone(item);
    const restoreRemovedCart=()=>{
      if(!sameAuthSession(ownerId,ownerSwitch))return;
      const undoRes=commitAccountMutation(()=>{
        if(!dbState.cart.some(x=>x.id===removedCopy.id))dbState.cart.unshift(clone(removedCopy));
      },{ownerUid:ownerId,ownerSwitch});
      if(activePage==="styles")renderStyles();else renderCart();
      if(undoRes.ok)feedback("Restored to cart.");
      else reportGenericMutationFailure(undoRes,"Cart restoration",!undoRes.candidatePersisted?"Undo":null,!undoRes.candidatePersisted?restoreRemovedCart:null);
    };
    const res=commitAccountMutation(()=>{
      dbState.cart=dbState.cart.filter(x=>x.id!==removedCopy.id);
    },{ownerUid:ownerId,ownerSwitch});
    if(activePage==="styles")renderStyles();else renderCart();
    if(!res.ok){
      reportGenericMutationFailure(res,"Cart removal",!res.rolledBack?"Undo":null,!res.rolledBack?restoreRemovedCart:null);
      return false;
    }
    feedback("Removed from cart.","Undo",restoreRemovedCart);
    return true;
  }
  async function verifyCheckoutItem(cartItem){
    const qs=new URLSearchParams({mode:"verify",id:cartItem.shopRef.productId,variant:cartItem.shopRef.variantId,max:"10000"});
    qs.set("provider",cartItem.shopRef.provider||"");qs.set("merchantId",cartItem.shopRef.merchantId||"");
    if(cartItem.size)qs.set("size",cartItem.size);
    if(cartItem.color)qs.set("color",cartItem.color);
    const response=await fetch("/api/shop?"+qs,{cache:"no-store",headers:await checkoutHeaders(),signal:AbortSignal.timeout(20000)});
    const body=await response.json();
    if(!response.ok||!body?.item)throw Error(body.error||"This retailer listing could not be verified.");
    window.MatchlatchCheckoutModel.matchVerified(cartItem,body.item);
    return body.item;
  }
  async function checkoutHeaders(){
    if(!activeUser||!supabase)throw Error("Sign in to check retailer availability.");
    const user=activeUser.id,{data}=await supabase.auth.getSession();
    if(activeUser?.id!==user||!data?.session?.access_token)throw Error("Account changed. Sign in again.");
    return {Authorization:"Bearer "+data.session.access_token};
  }
  function updateCartQuantity(id,value){
    if(!requireAccount())return false;
    const item=dbState.cart.find(x=>x.id===id),q=window.MatchlatchCheckoutModel.quantity(value);
    if(!item||q===null)return false;
    const res=commitAccountMutation(()=>{
      const target=dbState.cart.find(x=>x.id===id);
      if(target)target.quantity=q;
    });
    if(activePage==="styles")renderStyles();else renderCart();
    if(!res.ok){
      reportGenericMutationFailure(res,"Cart quantity");
      return false;
    }
    return true;
  }
  function checkoutHooks(){return {image:cartImage,remove:removeCartItem,quantity:updateCartQuantity,page:showPage,
    user:()=>activeUser?.id||null,headers:checkoutHeaders,verify:verifyCheckoutItem,
    record:openPurchaseForm,review:()=>openClosetTab("checkout"),cart:()=>openClosetTab("shortlist")};}
  function renderCheckout(target){
    window.MatchlatchCheckout.checkout(target,dbState.cart,checkoutHooks());
  }
  function renderCart(target=$("cart-body")) {
    document.getElementById("purchase-editor")?.remove();
    window.MatchlatchCheckout.cart(target,dbState.cart,checkoutHooks());
  }

  function openPurchaseForm(cartId) {
    const foundCart=dbState.cart.find(x=>x.id===cartId);
    if(!foundCart)return;
    document.getElementById("purchase-editor")?.remove();
    const formOwnerId=activeUser?.id||null,formAuthSwitch=authSwitch,draftPurchaseId=uid(),cart=clone(foundCart);
    const panel=node("section","purchase-form");
    panel.id="purchase-editor";
    panel.append(node("h3",null,"Record a purchase"));
    panel.append(node("p",null,"Only use this after you've bought the item elsewhere. This creates a manual record linked to your inspiration photo—not a verified order or MATCHLATCH payment."));
    const form=document.createElement("form");
    const addField=(name,title,type,required,max)=>{
      const label=node("label",null,title);
      const input=document.createElement("input");
      input.name=name;input.type=type;input.required=Boolean(required);
      if(max)input.maxLength=max;
      if(type==="number"){input.min="0";input.step=".01";}
      if(type==="date")input.value=new Date().toLocaleDateString("en-CA");
      label.append(input);
      form.append(label);
      return input;
    };
    const retailer=addField("retailer","Retailer / store","text",true,100);
    const paid=addField("paid","Amount paid (USD)","number",true);
    const purchased=addField("date","Date purchased","date",true);
    const notes=addField("notes","Notes (optional)","text",false,240);
    notes.parentElement.className="wide";
    const statusMsg=node("p","library-meta","");
    statusMsg.setAttribute("role","status");
    statusMsg.setAttribute("aria-live","polite");
    statusMsg.hidden=true;
    const actions=node("div","purchase-actions");
    const submit=node("button","library-primary","Save purchase record");
    submit.type="submit";
    actions.append(submit,btn("Cancel",()=>panel.remove(),"library-subtle"));
    form.append(statusMsg,actions);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(formOwnerId&&!sameAuthSession(formOwnerId,formAuthSwitch)){
        panel.remove();
        if(!activeUser?.id)requireAccount();
        else feedback("Account changed; purchase form closed without cross-account save.");
        return;
      }
      if(!requireAccount()){
        statusMsg.hidden=false;
        statusMsg.textContent="Sign in to record this purchase. Your entry is kept here.";
        return;
      }
      if(!retailer.value.trim()||!purchased.value||!Number.isFinite(Number(paid.value))||Number(paid.value)<0)return;
      const recorded=window.MatchlatchCheckoutModel.recordOwnedItem(cart,{
        retailer:retailer.value,paid:Number(paid.value),date:purchased.value,notes:notes.value
      },{id:draftPurchaseId});
      const res=commitAccountMutation(()=>{
        dbState.purchases=[recorded,...dbState.purchases.filter(x=>x.id!==draftPurchaseId)];
        dbState.cart=dbState.cart.filter(x=>x.id!==cart.id);
      },{ownerUid:activeUser.id,ownerSwitch:authSwitch});
      if(!res.ok){
        if(res.candidatePersisted){
          const host=activePage==="styles"?$("styles-body"):$("screen-cart")?.querySelector(".library-section");
          if(activePage==="styles")renderStyles();
          if(host&&!panel.isConnected)host.append(panel);
          statusMsg.textContent="Saved in local account storage, but cloud sync confirmation is incomplete. Your entry is kept here to retry once storage recovers.";
        }else if(res.outcome==="confirmed_rollback"){
          statusMsg.textContent="Could not save this purchase record because browser storage or cloud sync is unavailable. Changes were rolled back; your input is kept so you can retry.";
        }else{
          statusMsg.textContent="Could not verify whether this purchase record was saved or rolled back. Your entry is kept here to retry once storage recovers.";
        }
        statusMsg.hidden=false;
        reportGenericMutationFailure(res,"Purchase record");
        submit.focus();
        return;
      }
      panel.remove();
      selectedTab="purchases";
      selectedLookDetail=null;
      showPage("styles");
      feedback("Purchase recorded and linked to its inspiration.");
    });
    panel.append(form);
    (activePage==="styles"?$("styles-body"):$("screen-cart").querySelector(".library-section")).append(panel);
    panel.scrollIntoView({behavior:"smooth",block:"center"});
  }

  function renderAccount() {
    const status=$("account-status"),form=$("login-form"),logout=$("logout-button"),
      guest=$("account-guest"),importBox=$("account-import"),clear=$("clear-library");
    form.hidden=true;guest.hidden=true;
    const priorDeviceItems=Object.values(guestState()).reduce((n,a)=>n+a.length,0)+(window.MatchlatchStyleProfile?.getGuest?.()?1:0);
    importBox.hidden=!(activeUser&&cloudAdapter?.isReady?.()&&priorDeviceItems>0);
    logout.hidden=!activeUser;
    clear.textContent="Delete previous device-only library";
    status.textContent=activeUser
      ? (cloudAdapter?.getStatus?.()||"Your account is connected.")
      : (cloudAdapter?.getTransitionStorageState?.()&&cloudAdapter.getTransitionStorageState()!=="ok"&&cloudAdapter.getStatus?.())
        || "Sign in or create an account to save your looks, favorites, cart and preferences.";
  }

  $("login-form").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!supabase)return;
    const email=$("login-email").value.trim();
    if(!email)return;
    $("send-login").disabled=true;
    $("account-status").textContent="Requesting a sign-in link…";
    try {
      const {error}=await supabase.auth.signInWithOtp({
        email, options:{emailRedirectTo:location.origin+"/#account"}
      });
      if(error)throw error;
      $("account-status").textContent="Check your email for a secure sign-in link. Return to this browser to complete sign-in.";
    }catch(error){$("account-status").textContent=error.message||"Sign-in link could not be sent.";}
    finally{$("send-login").disabled=false;}
  });
  $("logout-button").addEventListener("click",async()=>{
    if(!supabase)return;
    if(cloudAdapter?.hasPending?.()&&!confirm("Some changes haven't synced yet. Signing out could lose them. Sign out anyway?"))return;
    const button=$("logout-button");button.disabled=true;
    const priorUser=activeUser,priorObservedId=lastObservedAuthId,priorAttemptedId=lastAttemptedAuthId,priorAttemptedSwitch=lastAttemptedSwitch,priorCommittedId=lastCommittedAuthId,priorCommittedSwitch=lastCommittedSwitch,priorCommittedReceipt=lastCommittedAuthReceipt;
    const logoutSwitch=++authSwitch;
    pendingLogoutSwitch=logoutSwitch;
    signOutInFlightSwitch=logoutSwitch;
    lastObservedAuthId=null;
    window.dispatchEvent(new CustomEvent("matchlatch:auth-transition",{detail:{user:null,authSwitch:logoutSwitch}}));
    try {
      const {error}=await supabase.auth.signOut();
      if(signOutInFlightSwitch===logoutSwitch)signOutInFlightSwitch=null;
      if(error)throw error;
      if(authSwitch!==logoutSwitch)return;
      const receipt=await applyAuth(null,logoutSwitch);
      if(!receipt?.committed||receipt.authSwitch!==logoutSwitch||authSwitch!==logoutSwitch||(activeUser?.id||null)!==null)return;
      const transitionStorage=receipt.storageState||"ok";
      feedback(transitionStorage==="failed"
        ? "Signed out of this view, but browser storage could not durably save pending account changes. Keep this tab open and sign back in to finish syncing."
        : transitionStorage==="fallback"
          ? "Signed out of this session. Browser localStorage was full; pending account recovery metadata was preserved in fallback device storage."
          : "Signed out of this session. Device copies of local-only or unverified items stay preserved on this browser until complete account recovery is verified.");
    }catch(error){
      if(signOutInFlightSwitch===logoutSwitch)signOutInFlightSwitch=null;
      if(authSwitch!==logoutSwitch)return;
      if(pendingLogoutSwitch===logoutSwitch)pendingLogoutSwitch=null;
      activeUser=priorUser;
      lastObservedAuthId=priorObservedId;
      lastAttemptedAuthId=priorAttemptedId;
      lastAttemptedSwitch=priorAttemptedSwitch===logoutSwitch-1?logoutSwitch:priorAttemptedSwitch;
      lastCommittedAuthId=priorCommittedId;
      lastCommittedSwitch=priorCommittedSwitch===logoutSwitch-1?logoutSwitch:priorCommittedSwitch;
      if(priorCommittedReceipt&&priorCommittedReceipt.authSwitch===logoutSwitch-1){
        lastCommittedAuthReceipt={...priorCommittedReceipt,authSwitch:logoutSwitch};
      }
      window.dispatchEvent(new CustomEvent("matchlatch:auth-transition",{detail:{user:priorUser,authSwitch:logoutSwitch}}));
      feedback(error?.message||"Couldn't sign out. Try again.");
    }
    finally{
      if(signOutInFlightSwitch===logoutSwitch)signOutInFlightSwitch=null;
      if(pendingLogoutSwitch===logoutSwitch)pendingLogoutSwitch=null;
      if(authSwitch===logoutSwitch){
        button.disabled=false;
        if(activePage==="account")renderAccount();
      }
    }
  });
  $("import-guest").addEventListener("click",async()=>{
    if(!cloudAdapter?.isReady())return;
    const button=$("import-guest");button.disabled=true;
    const result=await cloudAdapter.importGuest();
    feedback(result.message);
    if(activePage==="account")renderAccount();
    button.disabled=false;
  });
  $("clear-library").addEventListener("click",async()=>{
    const guest=guestState();
    if(!Object.values(guest).some(x=>x.length)) {
      feedback("There's no guest library to delete.");return;
    }
    feedback("Device-copy cleanup is blocked until complete account persistence and recovery are verified. Your original items remain preserved.");
  });

  async function applyAuth(user,transitionSwitch=null) {
    const nextId=user?.id||null;
    if(transitionSwitch!==null){
      if(transitionSwitch!==authSwitch){
        return {committed:false,stale:true,user:null,authSwitch:transitionSwitch,storageState:"stale"};
      }
      if(inFlightAuthTransition&&inFlightAuthTransition.run===transitionSwitch&&inFlightAuthTransition.nextId===nextId){
        return inFlightAuthTransition.promise;
      }
      if(hasCommittedAuthFor(nextId,transitionSwitch)){
        return lastCommittedAuthReceipt;
      }
    }
    lastObservedAuthId=nextId;
    // Supabase fires SIGNED_IN and TOKEN_REFRESHED for an existing session.
    // Reinitializing on every event can discard queued offline changes, but
    // only short-circuit when an in-flight transition or a verified committed
    // receipt already matches the active identity and authSwitch.
    if(transitionSwitch===null){
      if(inFlightAuthTransition&&inFlightAuthTransition.run===authSwitch&&inFlightAuthTransition.nextId===nextId){
        return inFlightAuthTransition.promise;
      }
      if(hasCommittedAuthFor(nextId,authSwitch)){
        return {...lastCommittedAuthReceipt,noop:true};
      }
    }
    const priorId=activeUser?.id||null;
    const switched=transitionSwitch!==null||nextId!==priorId||!hasCommittedAuthFor(nextId,authSwitch);
    const run=transitionSwitch!==null?transitionSwitch:(switched?++authSwitch:authSwitch);
    if(run!==authSwitch){
      return {committed:false,stale:true,user:null,authSwitch:run,storageState:"stale"};
    }
    const transitionPromise=(async()=>{
      lastAttemptedAuthId=nextId;
      lastAttemptedSwitch=run;
      try{
        if(switched) {
          if(priorId)pendingProtectedAction=null;
          clearTimeout(toastTimer);
          const toast=document.getElementById("library-feedback");
          if(toast){toast.replaceChildren();toast.hidden=true;}
          dbState=empty();
          dbStateOwnerId=null;
          localStoreWarning=false;
          photoCache.clear();
          window.MatchlatchResetStudio?.();
          currentLookId=null;
          selectedLookDetail=null;
        }
        activeUser=nextId?user:null;
        if(transitionSwitch===null||priorId!==nextId){
          window.dispatchEvent(new CustomEvent("matchlatch:auth-transition",{detail:{user:activeUser,authSwitch:run}}));
        }
        let cloudReceipt=null;
        if(!activeUser) {
          if(cloudAdapter)cloudReceipt=await cloudAdapter.setUser(null);
          else setGuest();
        } else if(cloudAdapter) {
          cloudReceipt=await cloudAdapter.setUser(activeUser);
        }
        if(run!==authSwitch||(cloudAdapter&&!cloudReceipt?.committed)){
          if(run===authSwitch){
            lastAttemptedAuthId=lastCommittedAuthId;
            lastAttemptedSwitch=lastCommittedSwitch;
          }
          return {
            committed:false,
            stale:run!==authSwitch||Boolean(cloudReceipt?.stale),
            failed:run===authSwitch&&!cloudReceipt?.stale,
            user:null,
            authSwitch:run,
            storageState:cloudReceipt?.storageState||(run===authSwitch?"failed":"stale")
          };
        }
        const receipt={
          committed:true,
          stale:false,
          user:activeUser,
          authSwitch:run,
          storageState:cloudReceipt?.storageState||(cloudAdapter?.getTransitionStorageState?.()||"ok")
        };
        lastCommittedAuthId=nextId;
        lastCommittedSwitch=run;
        lastCommittedAuthReceipt=receipt;
        if($("logout-button"))$("logout-button").disabled=false;
        window.dispatchEvent(new CustomEvent("matchlatch:auth-user",{detail:{user:activeUser,authSwitch:run}}));
        if(activeUser)resumeProtectedAction();
        else {
          if(!["store","studio"].includes(activePage))showPage("studio");
          if(pendingProtectedAction)requireAccount(pendingProtectedAction);
        }
        if(run===authSwitch && activePage==="account")renderAccount();
        return receipt;
      }catch(error){
        if(run===authSwitch){
          lastAttemptedAuthId=lastCommittedAuthId;
          lastAttemptedSwitch=lastCommittedSwitch;
        }
        return {
          committed:false,
          stale:run!==authSwitch,
          failed:run===authSwitch,
          user:null,
          authSwitch:run,
          storageState:run===authSwitch?(cloudAdapter?.getTransitionStorageState?.()||"failed"):"stale",
          error:error?.message||"Auth transition failed."
        };
      }
    })();
    inFlightAuthTransition={run,nextId,promise:transitionPromise};
    try{
      return await transitionPromise;
    }finally{
      if(inFlightAuthTransition?.promise===transitionPromise)inFlightAuthTransition=null;
    }
  }
  // The Confirm sign-up email links to Supabase's /verify endpoint, which
  // redirects back here with token_hash + type in the query. The Free-plan
  // template cannot carry {{ .Token }}, so the link is the only path a user gets.
  const VERIFY_TYPES=new Set(["email","sms","phone_change","email_change","email_change_current","email_change_new","recovery","invite","magiclink"]);
  async function consumeVerificationParams(supabaseClient){
    const params=new URLSearchParams(window.location.search);
    const strip=()=>{["token_hash","type","error","error_code","error_description"].forEach(key=>params.delete(key));window.history.replaceState(window.history.state,"",window.location.pathname+(params.toString()?"?"+params:"")+window.location.hash);};
    const tokenHash=params.get("token_hash"),type=params.get("type");
    if(tokenHash&&type&&VERIFY_TYPES.has(type)){
      const {error}=await supabaseClient.auth.verifyOtp({token_hash:tokenHash,type});
      if(error)console.warn("Account verification:",error.message);
      strip();
      return;
    }
    if(params.get("error")||params.get("error_code")||params.get("error_description")){
      console.warn("Account verification:",params.get("error_description")||params.get("error_code")||params.get("error"));
      strip();
    }
  }
  async function initAuth() {
    let sessionRevision=0;
    try{
      const response=await fetch("/api/auth-config",{cache:"no-store"});
      if(!response.ok)return;
      const cfg=await response.json();
      if(!cfg.enabled||!cfg.url||!cfg.publishableKey)return;
      const [module,cloudModule]=await Promise.all([
        import("/vendor/supabase-esm.mjs"),
        import("/cloud-sync.js")
      ]);
      supabase=module.createClient(cfg.url,cfg.publishableKey,{
        auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,...(cfg.passkeysEnabled?{experimental:{passkey:true}}:{})}
      });
      window.MatchlatchAuth={client:supabase,getUser:()=>supabase.auth.getUser(),passkeysEnabled:cfg.passkeysEnabled===true};
      await consumeVerificationParams(supabase);
      window.dispatchEvent(new Event("matchlatch:auth-ready"));
      let cloudSyncEventSeq=0;
      cloudAdapter=cloudModule.createCloudSync(supabase,{
        isSessionCurrent:expectedUid=>Boolean(expectedUid&&lastObservedAuthId===expectedUid&&sameAuthSession(expectedUid,authSwitch)),
        setState:value=>{
          if(!sameAuthSession(cloudAdapter?.getAccount?.()?.id||null,authSwitch))return;
          setState(value);
        },
        setGuest:()=>{
          if(!sameAuthSession(null,authSwitch)||(cloudAdapter?.getAccount?.()?.id||null)!==null)return;
          setGuest();
        },
        getGuestState:guestState,
        onStatus:()=>{
          if(!sameAuthSession(cloudAdapter?.getAccount?.()?.id||null,authSwitch))return;
          if(activePage==="account")renderAccount();
        },
        saveAccountPhoto:writePhoto,loadAccountPhoto:readPhoto,loadGuestPhoto,
        saveAccountRecovery,loadAccountRecovery,
        archiveImportedOriginals:(ownerId,root)=>{
          archiveOnlyAccountOriginals(ownerId,root);
        },
        clearAccountPhotos,
        getGuestProfile:()=>window.MatchlatchStyleProfile?.getGuest?.(),
        applyProfile:value=>{
          const ownerId=cloudAdapter?.getAccount?.()?.id||null;
          if(!sameAuthSession(ownerId,authSwitch))return;
          window.MatchlatchStyleProfile?.apply?.(value);
          return window.MatchlatchStyleProfileV12?.store?.getProfile?.(ownerId);
        },
        onProfileSyncChange:info=>{
          const ownerId=info?.ownerId||null;
          if(!ownerId||!sameAuthSession(ownerId,authSwitch))return;
          const store=window.MatchlatchStyleProfileV12?.store;
          const scope=store?.captureScope?.();
          if(!scope||scope.ownerId!==ownerId||scope.authSwitch!==authSwitch)return;
          const confirmedVersion=info.backendConfirmed&&info.casVerified&&Number.isSafeInteger(info.exportedProfileVersion)&&info.exportedProfileVersion>0
            ?info.exportedProfileVersion
            :Number(info.ackedProfileRevision||0);
          const mappedStatus=info.status||(
            info.failed?"cloud_failed"
            :info.conflict?"conflict_blocked"
            :info.holdReason==="cas_rpc_unavailable"?"held_cas_unavailable"
            :info.backendConfirmed&&info.casVerified?"backend_confirmed"
            :info.pending?"cloud_pending"
            :"local_only"
          );
          store.recordBackendProfileSync?.({
            ownerId,
            status:mappedStatus,
            confirmedProfileVersion:info.backendConfirmed&&info.casVerified?confirmedVersion:0,
            casVerified:Boolean(info.casVerified),
            holdReason:info.holdReason||null,
            remoteConflict:info.remoteConflict||null,
            conflictBlocked:Boolean(info.conflict),
            failed:Boolean(info.failed),
            error:info.error||null
          },{...scope,operationId:"cloud-sync-"+authSwitch+"-"+(++cloudSyncEventSeq)});
        }
      });
      window.MatchlatchCloud={
        isSignedIn:()=>Boolean(activeUser?.id&&cloudAdapter&&(cloudAdapter.getAccount?.()?.id||null)===activeUser.id&&sameAuthSession(activeUser.id,authSwitch)),
        getProfileSnapshot:()=>{if(!activeUser?.id||!sameAuthSession(activeUser.id,authSwitch))return null;return cloudAdapter?.getProfileSnapshot?.();},
        getProfileSyncStatus:()=>{if(!activeUser?.id||!sameAuthSession(activeUser.id,authSwitch))return null;return cloudAdapter?.getProfileSyncStatus?.();},
        getRetainedProfileConflict:()=>{if(!activeUser?.id||!sameAuthSession(activeUser.id,authSwitch))return null;return cloudAdapter?.getRetainedProfileConflict?.();},
        resolveProfileConflict:(resolution)=>{if(!activeUser?.id||!sameAuthSession(activeUser.id,authSwitch))return {ok:false,error:"AUTH_REQUIRED"};return cloudAdapter?.resolveProfileConflict?.(resolution);},
        updateProfile:(value,scope)=>{
          if(!scope||scope.ownerId!==activeUser?.id||scope.authSwitch!==authSwitch||scope.expectedOwnerId!==activeUser?.id||scope.expectedAuthGeneration!==window.MatchlatchStyleProfileV12?.store?.getAuthGeneration?.())return false;
          if(!activeUser?.id||!cloudAdapter||(cloudAdapter.getAccount?.()?.id||null)!==activeUser.id||!sameAuthSession(activeUser.id,authSwitch))return false;
          return cloudAdapter.queueProfile(value);
        },
        retry:()=>cloudAdapter?.retry()
      };
      // Subscribe before either initial lookup or hydration can wait. SDK callbacks
      // stay synchronous; cloud work runs outside the SDK's auth lock.
      const initialRevision=sessionRevision;
      supabase.auth.onAuthStateChange((_event,session)=>{
        const revision=++sessionRevision;
        // Fence old completion on receipt, before its hydration can settle.
        // Keep cloud work deferred and same-account refresh hydration intact,
        // while retrying if the active identity has neither an in-flight transition
        // nor a verified committed receipt for the current authSwitch.
        const nextObservedId=session?.user?.id||null;
        const inFlightMatches=Boolean(inFlightAuthTransition&&inFlightAuthTransition.run===authSwitch&&inFlightAuthTransition.nextId===nextObservedId);
        const committedMatches=hasCommittedAuthFor(nextObservedId,authSwitch);
        let scheduledSwitch=null;
        if(nextObservedId===null&&pendingLogoutSwitch!==null&&pendingLogoutSwitch===authSwitch){
          lastObservedAuthId=null;
          scheduledSwitch=pendingLogoutSwitch;
        }else if(nextObservedId!==lastObservedAuthId||(!inFlightMatches&&!committedMatches)){
          pendingLogoutSwitch=null;
          lastObservedAuthId=nextObservedId;
          scheduledSwitch=++authSwitch;
          window.dispatchEvent(new CustomEvent("matchlatch:auth-transition",{detail:{user:session?.user||null,authSwitch:scheduledSwitch}}));
        }
        const expectedSwitch=authSwitch;
        setTimeout(()=>{
          if(revision!==sessionRevision||expectedSwitch!==authSwitch||signOutInFlightSwitch===expectedSwitch)return;
          void applyAuth(session?.user||null,scheduledSwitch).catch(error=>{
            if(revision===sessionRevision)console.warn("Account sync:",error?.message||error);
          });
        },0);
      });
      const {data,error}=await supabase.auth.getUser();
      if(initialRevision!==sessionRevision)return;
      if(error)console.warn("Account session check:",error.message);
      await applyAuth(error?null:data?.user||null);
      if(initialRevision!==sessionRevision)return;
      if(activePage==="account")renderAccount();
    }catch(error){
      console.warn("MATCHLATCH secure login not initialized:",error?.message||error);
      if(sessionRevision===0)setGuest();
    }
  }

  function shopPiece(slot,item){
    if(!window.MatchlatchCheckoutModel.canSave(item))return -1;
    if(!requireAccount())return -1;
    const look=currentLook();
    if(!look||!item?.productId||!item?.variantId)return -1;
    // Keep source-qualified identities distinct; an ambiguous legacy reference
    // must not silently absorb a newly selected merchant variant.
    const provider=String(item.source||"");
    const merchantId=String(item.merchantId||"");
    let index=look.pieces.findIndex(p=>p.shopRef?.provider===provider&&
      p.shopRef?.merchantId===merchantId&&p.shopRef?.productId===String(item.productId)&&
      p.shopRef?.variantId===String(item.variantId));
    if(index>=0)return index;
    const targetLookId=look.id;
    const nextPiece={
      sourceState:{status:"available",rights:"retained",redacted:false},
      type:slot.charAt(0).toUpperCase()+slot.slice(1),
      description:String(item.title||slot).trim().slice(0,155),
      searchQuery:String(item.title||slot).slice(0,165),
      target:Number(item.price)||0,
      priceAtSelection:Number(item.price)||0,
      shopRef:{productId:String(item.productId),variantId:String(item.variantId),merchantId,slot,provider},
      retailer:String(item.merchant||"Retailer").slice(0,90),
      productUrl:window.MatchlatchCheckoutModel.safeUrl(item.merchantProductUrl||item.url),
      merchantProductUrl:window.MatchlatchCheckoutModel.safeUrl(item.merchantProductUrl||item.url),
      merchantId:String(item.merchantId||""),color:String(item.color||""),options:Array.isArray(item.options)?clone(item.options):[],userIntent:{options:Array.isArray(item.options)?clone(item.options):[],size:String(item.size||""),color:String(item.color||"")},quantity:1,
      productImage:secureProductUrl(item.image),imageAlt:String(item.imageAlt||item.title||slot).slice(0,150),
      size:String(item.size||"").slice(0,36),variant:String(item.variant||"").slice(0,100),
      currency:"USD",checkedAt:String(item.checkedAt||"")
    };
    const res=commitAccountMutation(()=>{
      const targetLook=lookFor(targetLookId);
      if(!targetLook)return;
      index=targetLook.pieces.length;
      targetLook.pieces.push(nextPiece);
    });
    if(!res.ok){
      reportGenericMutationFailure(res,"Selected piece");
      return -1;
    }
    return index;
  }
  function chooseShopItem(slot,item){
    if(!window.MatchlatchCheckoutModel.canSave(item))return false;
    if(!requireAccount(()=>chooseShopItem(slot,item)))return false;
    const look=currentLook();
    if(!look||!item?.variantId||!item?.productId)return false;
    const targetLookId=look.id;
    const selection={
      productId:String(item.productId),variantId:String(item.variantId),
      merchantId:String(item.merchantId||""),provider:String(item.source||""),
      options:Array.isArray(item.options)?clone(item.options):[],userIntent:{options:Array.isArray(item.options)?clone(item.options):[],size:String(item.size||""),color:String(item.color||"")},sourceState:{status:"available",rights:"retained",redacted:false},
      title:String(item.title||slot).slice(0,155),slot
    };
    const res=commitAccountMutation(()=>{
      const targetLook=lookFor(targetLookId);
      if(!targetLook)return;
      if(!targetLook.shopSelections)targetLook.shopSelections={};
      targetLook.shopSelections[slot]=selection;
    });
    if(!res.ok){
      reportGenericMutationFailure(res,"Outfit selection");
      return false;
    }
    return true;
  }
  function favoriteShopItem(slot,item){
    if(!requireAccount(()=>favoriteShopItem(slot,item)))return;
    const index=shopPiece(slot,item);
    if(index<0)return;
    if(!favoriteExists(currentLookId,index))toggleFavorite(currentLookId,index);
    else feedback("This item is already in your favorites.");
  }
  function cartShopItem(slot,item){
    if(!requireAccount(()=>cartShopItem(slot,item)))return;
    const index=shopPiece(slot,item);
    if(index>=0)addToCart(currentLookId,index);
  }
  function discoverySnapshot(){
    return {
      collections:dbState.collections.map(x=>({id:x.id,name:x.name,createdAt:x.createdAt})),
      inspirations:dbState.inspirations.map(x=>({id:x.id,label:x.label,createdAt:x.createdAt,collectionId:x.collectionId||""})),
      looks:dbState.looks.map(x=>({
        id:x.id,inspirationId:x.inspirationId,label:x.label,createdAt:x.createdAt,
        saved:Boolean(x.saved),mode:x.mode,styleNotes:"",
        item:x.item?{label:x.item.label,category:x.item.category,color:x.item.color}:null
      })),
      favorites:dbState.favorites.map(x=>({lookId:x.lookId,inspirationId:x.inspirationId})),
      cartCount:dbState.cart.length
    };
  }
  function openCollectionFromStudio(id){
    if(!requireAccount(()=>openCollectionFromStudio(id)))return;
    if(id!=="__unfiled__"&&!collectionFor(id))return;
    selectedTab="collections";selectedCollectionId=id;selectedLookDetail=null;showPage("closet");
  }
  function startFreshStudio(){
    if(!requireAccount(startFreshStudio))return;
    window.MatchlatchResetStudio?.();
    currentLookId=null;
    showPage("studio");
    window.MatchlatchStudioFlow?.open("piece");
    $("drop")?.focus();
  }
  function applySourceTransition(ref,decision){
    if(!loggedIn())return false;
    const res=commitAccountMutation(prevState=>window.MatchlatchCheckoutModel.sourceTransition(prevState,ref,decision),{requireUiPrompt:false});
    if(!res.ok){
      reportGenericMutationFailure(res,"Source status update");
      if(res.candidatePersisted){
        window.MatchlatchCheckout?.reconcile(dbState.cart);
        if(activePage==="styles")renderStyles();
        if(activePage==="cart")renderCart();
      }
      return false;
    }
    setState(dbState);
    return true;
  }
  function recordSavedLook(look,expectedUserId,expectedAuthSwitch=authSwitch){
    if(!loggedIn()||typeof look?.id!=="string"||!look.id.trim()||!Array.isArray(look.pieces))return false;
    if(typeof expectedUserId!=="string"||!expectedUserId.trim()||!sameAuthSession(expectedUserId,expectedAuthSwitch))return false;
    captureAccountOriginals(activeUser.id,{looks:[look]});
    const cleanLook=clone(look);
    stripOpaqueLookFields({looks:[cleanLook]});
    const prior=dbStateOwnerId===activeUser.id
      ? clone(dbState)
      : (retainedLocalAccountState.has(activeUser.id)
        ? stripOpaqueLookFields(clone(retainedLocalAccountState.get(activeUser.id)))
        : empty());
    const candidate={...prior,looks:[cleanLook,...prior.looks.filter(x=>x.id!==cleanLook.id)]};
    const {next,prev}=restoreLocalRetained(candidate);
    dbState=stripOpaqueLookFields(window.MatchlatchCheckoutModel.sanitizeState(next,prev,{allowRetained:true}));
    dbStateOwnerId=activeUser.id;
    const savedLocal=writeLocalAccountState(activeUser.id,dbState);
    refreshCounts();
    if(activePage==="styles")renderStyles();
    window.dispatchEvent(new Event("matchlatch:library"));
    return savedLocal;
  }
  window.MatchlatchLibrary={applySourceTransition,recordSavedLook,captureLook,showPage,renderStyles,renderCart,renderCheckout,addRetailProduct,
    chooseShopItem,favoriteShopItem,cartShopItem,
    discoverySnapshot,attachInspirationPhoto:attachPhoto,
    openLook:lookId=>void reopenTree(lookId),
    openCollection:openCollectionFromStudio,openClosetTab,startFreshStudio,requireAccount,isSignedIn:loggedIn,getUserId:()=>activeUser?.id||null,getAuthSwitch:()=>authSwitch,getCommittedAuthReceipt:()=>lastCommittedAuthReceipt?clone(lastCommittedAuthReceipt):null};
  void initAuth();
})();
