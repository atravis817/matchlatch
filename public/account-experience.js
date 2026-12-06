/* MATCHLATCH account flow: no card-number collection, no biometric storage. */
(()=>{
"use strict";
const $=id=>document.getElementById(id);
const getAuthClient=()=>(typeof window==="object"&&window?.MatchlatchAuth?.client)||null;
let activeUi=null;
const questions=[
 ["Your everyday vibe?",["Minimal","Classic","Streetwear","Sporty"]],
 ["Preferred silhouette?",["Relaxed","Tailored","Oversized","Fitted"]],
 ["Color palette?",["Neutrals","Earth tones","Bright","Monochrome"]],
 ["Favorite pattern?",["Solid","Stripes","Plaid","Prints"]],
 ["Ideal layering?",["Light","Structured","Cozy","Statement"]],
 ["Primary occasion?",["Everyday","Work","Going out","Active"]],
 ["Preferred footwear?",["Sneakers","Boots","Loafers","Dress shoes"]],
 ["Shopping priority?",["Fit","Quality","Value","Uniqueness"]],
 ["Accessories?",["Minimal","Practical","Bold","Layered"]],
 ["Fabric feel?",["Cotton","Linen","Denim","Technical"]],
 ["Denim cut?",["Straight","Wide","Slim","Relaxed"]],
 ["Preferred top?",["T-shirt","Button-down","Knit","Hoodie"]],
 ["Jacket style?",["Blazer","Bomber","Overshirt","Coat"]],
 ["How often try trends?",["Rarely","Sometimes","Often","Always"]],
 ["Style inspiration?",["Modern","Vintage","Outdoor","Luxury"]],
 ["Preferred contrast?",["Low","Medium","High","Color-blocked"]],
 ["Favorite season to dress?",["Spring","Summer","Fall","Winter"]],
 ["Outfit complexity?",["Simple","Balanced","Layered","Expressive"]],
 ["Brand preference?",["Flexible","Independent","Established","Designer"]],
 ["What should AI optimize?",["Comfort","Versatility","Occasion","Personal expression"]]
];
const field=(name,label,type="text",required=false)=>{
 const wrap=document.createElement("label");wrap.className="ml-account-field";
 const text=document.createElement("span");text.textContent=label;
 const input=document.createElement("input");input.name=name;input.type=type;input.required=required;
 input.autocomplete=({email:"email",password:"new-password",first:"given-name",last:"family-name",phone:"tel",ship1:"shipping address-line1",ship2:"shipping address-line2",shipCity:"shipping address-level2",shipState:"shipping address-level1",shipZip:"shipping postal-code",bill1:"billing address-line1",billCity:"billing address-level2",billState:"billing address-level1",billZip:"billing postal-code"})[name]||"off";
 wrap.append(text,input);return wrap;
};
const section=(title)=>{const el=document.createElement("h3");el.textContent=title;return el;};
const btn=(label,type="button")=>{const b=document.createElement("button");b.type=type;b.textContent=label;return b;};
const QUIZ_STORAGE_PREFIX="matchlatch-style-quiz-v1-";
const VALID_QUIZ_STATUSES=Object.freeze(["not_started","draft","skipped","in_progress","completed"]);
const FORBIDDEN_QUIZ_KEYS=new Set(["__proto__","constructor","prototype"]);
const retainedDraftsByOwner=new Map();
function isPlainSafeQuizObj(val){
 return Boolean(val)&&typeof val==="object"&&!Array.isArray(val);
}
function hasForbiddenQuizKeys(obj){
 if(!isPlainSafeQuizObj(obj))return false;
 return Object.keys(obj).some(k=>FORBIDDEN_QUIZ_KEYS.has(k));
}
function cloneQuiz(obj){
 return obj===undefined||obj===null?obj:JSON.parse(JSON.stringify(obj));
}
function resolveQuizStorage(storage){
 if(storage!==undefined)return storage;
 try{
  if(typeof localStorage!=="undefined"&&localStorage)return localStorage;
  if(typeof window==="object"&&window?.localStorage)return window.localStorage;
  return null;
 }catch{return null;}
}
function sanitizeQuizAnswers(rawAnswers){
 const cleanAnswers={};
 if(!isPlainSafeQuizObj(rawAnswers)||hasForbiddenQuizKeys(rawAnswers))return cleanAnswers;
 for(const [k,v] of Object.entries(rawAnswers)){
  if(FORBIDDEN_QUIZ_KEYS.has(k))continue;
  const idx=Number(k);
  if(Number.isInteger(idx)&&idx>=0&&idx<questions.length&&typeof v==="string"&&questions[idx][1].includes(v)){
   cleanAnswers[String(idx)]=v;
  }
 }
 return cleanAnswers;
}
/* Synchronous same-tab / sequential localStorage helper ONLY.
 * localStorage getItem + compare + setItem is NOT atomic across concurrent tabs
 * (two tabs reading revision N can both write N+1 and lose an update) and must
 * NEVER be described as cross-tab atomic CAS without Web Locks or server DB CAS. */
const quizApi={
 STORAGE_PREFIX:QUIZ_STORAGE_PREFIX,
 SCHEMA_VERSION:1,
 QUESTION_COUNT:questions.length,
 VALID_STATUSES:VALID_QUIZ_STATUSES,
 CONCURRENCY_GUARANTEE:"best_effort_same_tab_revision_check_non_atomic_across_tabs",
 getQuestions:()=>questions.map(([prompt,opts],index)=>({index,prompt,options:[...opts]})),
 getRetainedDraft:uid=>uid&&retainedDraftsByOwner.has(String(uid))?cloneQuiz(retainedDraftsByOwner.get(String(uid))):null,
 clearRetainedDraft:uid=>{if(uid)retainedDraftsByOwner.delete(String(uid));},
 clearAllRetainedDrafts:()=>retainedDraftsByOwner.clear(),
 inspectQuiz:(uid,storage)=>{
  const uidStr=uid?String(uid):"";
  const store=resolveQuizStorage(storage);
  const retained=uidStr&&retainedDraftsByOwner.has(uidStr)?cloneQuiz(retainedDraftsByOwner.get(uidStr)):null;
  if(!uidStr){
   return {ok:false,status:"unauthenticated",storageAvailable:Boolean(store),record:null,retainedDraft:null};
  }
  if(!store){
   return {ok:false,status:"storage_unavailable",error:"STORAGE_UNAVAILABLE",storageAvailable:false,record:null,retainedDraft:retained};
  }
  let raw=null;
  try{
   raw=store.getItem(QUIZ_STORAGE_PREFIX+uidStr);
  }catch{
   return {ok:false,status:"storage_failed",error:"STORAGE_READ_FAILED",storageAvailable:false,record:null,retainedDraft:retained};
  }
  if(raw===null||raw===undefined||raw===""){
   return {ok:true,status:"empty",storageAvailable:true,record:null,currentRevision:0,retainedDraft:retained};
  }
  if(typeof raw!=="string"){
   return {ok:false,status:"corrupted",corrupted:true,error:"MALFORMED_QUIZ_DATA",storageAvailable:true,record:null,currentRevision:0,retainedDraft:retained};
  }
  let parsed;
  try{
   parsed=JSON.parse(raw);
  }catch{
   return {ok:false,status:"corrupted",corrupted:true,error:"MALFORMED_QUIZ_DATA",storageAvailable:true,record:null,currentRevision:0,retainedDraft:retained};
  }
  if(!isPlainSafeQuizObj(parsed)||hasForbiddenQuizKeys(parsed)){
   return {ok:false,status:"corrupted",corrupted:true,error:"MALFORMED_QUIZ_DATA",storageAvailable:true,record:null,currentRevision:0,retainedDraft:retained};
  }
  if(parsed.answers!==undefined&&(!isPlainSafeQuizObj(parsed.answers)||hasForbiddenQuizKeys(parsed.answers))){
   return {ok:false,status:"corrupted",corrupted:true,error:"MALFORMED_QUIZ_DATA",storageAvailable:true,record:null,currentRevision:0,retainedDraft:retained};
  }
  if(parsed.version!==1){
   return {ok:false,status:"version_quarantined",versionQuarantined:true,observedVersion:parsed.version??null,error:"UNSUPPORTED_QUIZ_VERSION",storageAvailable:true,record:null,retainedDraft:retained};
  }
  const answers=sanitizeQuizAnswers(parsed.answers||{});
  const answeredCount=Object.keys(answers).length;
  const isSkipped=parsed.status==="skipped"||(parsed.paused===true&&parsed.status!=="in_progress"&&parsed.status!=="completed");
  const hasExplicitCompletedAt=typeof parsed.completedAt==="string"&&parsed.completedAt.length>0;
  const isExplicitlyCompleted=!isSkipped&&answeredCount===questions.length&&hasExplicitCompletedAt&&(parsed.status!==undefined?parsed.status==="completed":parsed.paused!==true);
  let normStatus="not_started",normPaused=false,completedAt=null,skippedAt=null;
  if(isSkipped){
   normStatus="skipped";normPaused=true;completedAt=null;
   skippedAt=typeof parsed.skippedAt==="string"&&parsed.skippedAt?parsed.skippedAt:(typeof parsed.updatedAt==="string"&&parsed.updatedAt?parsed.updatedAt:null);
  }else if(isExplicitlyCompleted){
   normStatus="completed";normPaused=false;
   completedAt=parsed.completedAt;
  }else if(answeredCount>0){
   normStatus="in_progress";normPaused=false;completedAt=null;
  }else{
   normStatus="not_started";normPaused=false;completedAt=null;
  }
  const revision=Number.isSafeInteger(parsed.revision)&&parsed.revision>=1?parsed.revision:1;
  const record={
   version:1,
   answers,
   status:normStatus,
   paused:normPaused,
   answeredCount,
   totalQuestions:questions.length,
   revision,
   startedAt:typeof parsed.startedAt==="string"&&parsed.startedAt?parsed.startedAt:null,
   skippedAt,
   updatedAt:typeof parsed.updatedAt==="string"&&parsed.updatedAt?parsed.updatedAt:null,
   completedAt
  };
  return {ok:true,status:normStatus,storageAvailable:true,record,currentRevision:revision,retainedDraft:retained};
 },
 loadQuiz:(uid,storage)=>{
  const inspected=quizApi.inspectQuiz(uid,storage);
  return inspected.ok?inspected.record:null;
 },
 saveQuiz:(uid,answers,{action="save",paused=false,storage,nowIso,expectedRevision,sourceSurface=null,forceOverwriteUnsupportedVersion=false}={})=>{
  if(!uid){
   return {ok:false,storagePersisted:false,durable:false,error:"AUTH_REQUIRED",errorCategory:"auth_required"};
  }
  const uidStr=String(uid);
  const existingInspect=quizApi.inspectQuiz(uidStr,storage);
  const existing=existingInspect.ok?existingInspect.record:null;
  const cleanAnswers=sanitizeQuizAnswers(answers);
  if(expectedRevision!==undefined&&expectedRevision!==null&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)){
   return {ok:false,storagePersisted:false,durable:false,conflict:true,error:"QUIZ_REVISION_CONFLICT",errorCategory:"conflict",expectedRevision,currentRevision:existing?existing.revision:0,currentRecord:cloneQuiz(existing),proposedAnswers:cloneQuiz(cleanAnswers),retryable:false,message:"Invalid expected quiz revision."};
  }
  const count=Object.keys(cleanAnswers).length;
  const ts=typeof nowIso==="function"?nowIso():new Date().toISOString();
  const effectiveAction=(action==="skip"||paused===true)?"skip":(action==="autosave"?"autosave":"save");
  let quizStatus="not_started",isPaused=false,completedAt=null,skippedAt=null;
  if(effectiveAction==="skip"){
   quizStatus="skipped";isPaused=true;completedAt=null;skippedAt=ts;
  }else if(effectiveAction==="autosave"){
   quizStatus=count>0?"in_progress":"not_started";
   isPaused=false;
   completedAt=null;skippedAt=null;
  }else if(count===questions.length){
   quizStatus="completed";isPaused=false;
   completedAt=(existing?.status==="completed"&&existing?.completedAt)?existing.completedAt:ts;
   skippedAt=null;
  }else if(count>0){
   quizStatus="in_progress";isPaused=false;completedAt=null;skippedAt=null;
  }else{
   quizStatus="not_started";isPaused=false;completedAt=null;skippedAt=null;
  }
  const baseRevFallback=(Number.isSafeInteger(expectedRevision)&&expectedRevision>=0)?expectedRevision:0;
  const startedAt=count>0?(existing?.startedAt||ts):(quizStatus==="skipped"?(existing?.startedAt||null):null);
  const nextRevision=(existing?.revision&&Number.isSafeInteger(existing.revision)?existing.revision:baseRevFallback)+1;
  const candidatePayload={
   version:1,
   answers:cleanAnswers,
   status:quizStatus,
   paused:isPaused,
   answeredCount:count,
   totalQuestions:questions.length,
   revision:nextRevision,
   startedAt,
   skippedAt,
   updatedAt:ts,
   completedAt
  };
  if(existingInspect.versionQuarantined&&!forceOverwriteUnsupportedVersion){
   retainedDraftsByOwner.set(uidStr,cloneQuiz(candidatePayload));
   return {ok:false,storagePersisted:false,durable:false,versionQuarantined:true,observedVersion:existingInspect.observedVersion,error:"UNSUPPORTED_QUIZ_VERSION",errorCategory:"version_quarantined",message:"Stored personality test uses an unsupported version and was left untouched.",retainedInMemory:true,retryable:false,record:cloneQuiz(candidatePayload)};
  }
  const store=resolveQuizStorage(storage);
  if(existingInspect.status==="storage_unavailable"||!store){
   retainedDraftsByOwner.set(uidStr,cloneQuiz(candidatePayload));
   return {ok:false,storagePersisted:false,durable:false,error:"STORAGE_UNAVAILABLE",errorCategory:"unavailable",message:"Browser storage is unavailable (for example, private mode). Answers are retained in this tab only and were NOT saved to device storage.",retainedInMemory:true,retryable:true,record:cloneQuiz(candidatePayload)};
  }
  if(existingInspect.status==="storage_failed"||existingInspect.error==="STORAGE_READ_FAILED"){
   retainedDraftsByOwner.set(uidStr,cloneQuiz(candidatePayload));
   return {ok:false,storagePersisted:false,durable:false,error:"STORAGE_READ_FAILED",errorCategory:"read_failed",message:"Could not read existing device storage to verify quiz version or revision; answers were NOT written to storage and remain preserved in this tab.",retainedInMemory:true,retryable:true,record:cloneQuiz(candidatePayload)};
  }
  if(expectedRevision!==undefined&&expectedRevision!==null){
   const actualRevision=existing?existing.revision:0;
   if(actualRevision!==expectedRevision){
    return {ok:false,storagePersisted:false,durable:false,conflict:true,error:"QUIZ_REVISION_CONFLICT",errorCategory:"conflict",expectedRevision,currentRevision:actualRevision,currentRecord:cloneQuiz(existing),proposedAnswers:cloneQuiz(cleanAnswers),retryable:false,message:"Newer style personality test answers were saved in this browser (revision "+actualRevision+"). Load the latest saved answers or explicitly overwrite with your draft."};
   }
  }
  if(existingInspect.ok&&existing&&!retainedDraftsByOwner.has(uidStr)&&JSON.stringify(existing.answers)===JSON.stringify(cleanAnswers)&&existing.status===quizStatus&&existing.paused===isPaused){
   return {ok:true,replayed:true,storagePersisted:true,durable:false,record:cloneQuiz(existing)};
  }
  const serialized=JSON.stringify(candidatePayload);
  try{
   store.setItem(QUIZ_STORAGE_PREFIX+uidStr,serialized);
   if(store.getItem(QUIZ_STORAGE_PREFIX+uidStr)!==serialized){
    throw new Error("Storage readback mismatch");
   }
  }catch(err){
   const errMsg=String(err?.message||err?.name||"");
   const isQuota=err?.name==="QuotaExceededError"||err?.name==="NS_ERROR_DOM_QUOTA_REACHED"||err?.code===22||err?.code===1014||/quota/i.test(errMsg);
   retainedDraftsByOwner.set(uidStr,cloneQuiz(candidatePayload));
   return {ok:false,storagePersisted:false,durable:false,error:isQuota?"STORAGE_QUOTA_EXCEEDED":"STORAGE_FAILED",errorCategory:isQuota?"quota_exceeded":"write_failed",message:isQuota?"Device storage quota exceeded; answers were NOT saved on this device but remain preserved in this tab.":"Could not verify storage write on this device; answers remain preserved in this tab.",retainedInMemory:true,retryable:true,record:cloneQuiz(candidatePayload)};
  }
  retainedDraftsByOwner.delete(uidStr);
  if(typeof window!=="undefined"){
   const detail={...cloneQuiz(candidatePayload),sourceSurface};
   const evt=typeof CustomEvent==="function"?new CustomEvent("matchlatch:style-quiz",{detail}):{type:"matchlatch:style-quiz",detail};
   try{window.dispatchEvent(evt);}catch{}
  }
  return {ok:true,replayed:false,storagePersisted:true,durable:false,record:cloneQuiz(candidatePayload)};
 }
};
function launch(){
 if($("ml-account-screen"))return activeUi;
 const shell=document.createElement("section");shell.id="ml-account-screen";shell.className="ml-account-screen";shell.hidden=true;
 shell.setAttribute("role","dialog");shell.setAttribute("aria-modal","true");shell.setAttribute("aria-label","MATCHLATCH login and signup");
 const box=document.createElement("div");box.className="ml-account-box";
 const brand=document.createElement("div");brand.className="ml-account-brand";brand.setAttribute("role","img");brand.setAttribute("aria-label","MATCHLATCH animated unlock logo");
 brand.innerHTML="<svg class=\"ml-account-logo-svg\" viewBox=\"0 0 252 170\" fill=\"none\" aria-hidden=\"true\">\n        \n        <path class=\"ml-shackle\" d=\"M55 59V40C55 22.3 68.7 11 86 11C104.3 11 119 25.7 119 44V52\"\n              stroke=\"currentColor\" stroke-width=\"12.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n        \n        <rect x=\"34\" y=\"67\" width=\"106\" height=\"93\" rx=\"12\" fill=\"currentColor\"/>\n        \n        <path d=\"M52 145V89H66L87 110L108 89H122V145H105V115L87 131L69 115V145H52Z\" fill=\"var(--surface,#fff)\"/>\n        \n        <g class=\"ml-tag-group\">\n        <path d=\"M139 80C153 89 160 91 172 83C186 73 190 70 199 80C204 86 206 96 210 106\"\n              stroke=\"currentColor\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n        \n        <path d=\"M208 96L228 91C231.9 90 234.3 91.9 235.5 95.6L246 125.5C247.2 129 245.6 132 241.9 133.5L221 143.8C217.4 145.6 214.4 144.4 212.8 140.6L198.2 110.7C196.6 107 198 103.9 201.2 101.4L208 96Z\" fill=\"currentColor\"/>\n        <circle cx=\"208\" cy=\"106\" r=\"3\" fill=\"var(--surface,#fff)\"/>\n        \n        <path d=\"M216 110L223.2 128L233 123.9\" stroke=\"var(--surface,#fff)\" stroke-width=\"4.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n      </g>\n      </svg>";
 const close=btn("✕ Close");close.className="ml-account-close";close.onclick=()=>show(false);
 const h=document.createElement("h2");h.textContent="Your MATCHLATCH";h.id="ml-account-title";
 const greeting=document.createElement("p");greeting.id="ml-account-greeting";greeting.textContent="Welcome back. Your style starts here.";
 const status=document.createElement("p");status.id="ml-account-status";status.setAttribute("role","status");
 const form=document.createElement("form");form.id="ml-account-form";
 const extra=document.createElement("div");extra.id="ml-account-extra";
 const switchMode=btn("Sign up");switchMode.className="ml-account-switch";
 const quizWrap=document.createElement("section");quizWrap.id="ml-account-quiz";quizWrap.hidden=true;
 quizWrap.setAttribute("aria-label","Optional 20-question style personality test");
 const quizButton=btn("Take optional 20-question style quiz");quizButton.className="ml-account-quiz-button";
 quizButton.setAttribute("aria-controls","ml-account-quiz");quizButton.setAttribute("aria-expanded","false");
 const normEmail=val=>typeof val==="string"?val.trim().toLowerCase():"";
 let mode="login",pendingEmail="",pendingSignupUserId=null,pendingSignupDraftAction="autosave",pendingAnswers={},pendingBaseRevision=0,pendingDirty=false,pendingConflict=null,pendingAddresses=null,currentQuizUserId=null,lastQuizError=null,lastQuizAction="save",internalQuizWriteDepth=0,openQuizSeq=0,authGeneration=0,authProbeSeq=0,authOpSeq=0,inFlightAuthOp=null,pendingAuthCancellation=null;
 const client=getAuthClient;
 const authPasskey=()=>client()?.auth?.signInWithPasskey;
 function renderGreetingDom(user){
  const first=String(user?.user_metadata?.first_name||"").trim().slice(0,60);
  const header=$("matchlatch-login-entry");if(header)header.textContent=first?first:user?"My account":"Log in";
  const splash=document.querySelector("#screen-studio h1,#screen-mood h1");
  if(user&&first){greeting.textContent="Great to see you, "+first+"!";
   let hello=$("ml-personal-greeting");if(!hello){hello=document.createElement("p");hello.id="ml-personal-greeting";hello.className="ml-personal-greeting";const target=document.querySelector("#screen-studio .container,#screen-mood .container");if(target)target.prepend(hello);}
   if(hello)hello.textContent=(new Date().getHours()<12?"Good morning":new Date().getHours()<17?"Good afternoon":"Good evening")+", "+first+"!";
  }else{greeting.textContent="Welcome back. Your style starts here.";$("ml-personal-greeting")?.remove();}
 }
 function clearSignedOutAccountState({resetModeToLogin=true}={}){
  pendingAuthCancellation=null;
  quizApi.clearAllRetainedDrafts();
  pendingAnswers={};pendingBaseRevision=0;pendingDirty=false;pendingConflict=null;
  pendingEmail="";pendingSignupUserId=null;pendingSignupDraftAction="autosave";
  currentQuizUserId=null;lastQuizError=null;
  if(resetModeToLogin){setStatus("");mode="login";drawForm();}else{updateQuizButtonLabel();}
  renderGreetingDom(null);
 }
 function cancelInFlightAuthOp(reason="cancelled",{retainForCommittedCleanup=false}={}){
  if(inFlightAuthOp){
   if(retainForCommittedCleanup&&!inFlightAuthOp.invalidated){
    pendingAuthCancellation={opId:inFlightAuthOp.opId,kind:inFlightAuthOp.kind,reason};
   }
   inFlightAuthOp.invalidated=true;inFlightAuthOp.invalidationReason=reason;inFlightAuthOp=null;
  }
 }
 function beginAuthOp(kind,{expectedEmail="",expectedUserId=null,preserveSignupDraft=false}={}){
  cancelInFlightAuthOp("superseded");
  pendingAuthCancellation=null;
  authGeneration+=1;openQuizSeq+=1;
  const cleanDraft=preserveSignupDraft?sanitizeQuizAnswers(pendingAnswers):{};
  const hasDraft=Boolean(preserveSignupDraft&&(Object.keys(cleanDraft).length>0||pendingSignupDraftAction==="skip"));
  const op={opId:++authOpSeq,kind,expectedEmail:normEmail(expectedEmail),expectedUserId:expectedUserId?String(expectedUserId):null,observedOwnerId:null,invalidated:false,invalidationReason:null,preserveSignupDraft:hasDraft,draftAnswers:cleanDraft,signupDraftAction:pendingSignupDraftAction,sawOwnAuthUser:false,pendingAutoClose:false,deferredSameUser:undefined};
  inFlightAuthOp=op;
  return op;
 }
 function isAuthOpActive(op){
  return Boolean(op&&inFlightAuthOp===op&&!op.invalidated&&shell.isConnected);
 }
 function doesEventMatchAuthOp(op,hasUserProp,eventUser){
  if(!op||op.invalidated)return false;
  if(op.kind==="signout"){
   return Boolean(hasUserProp&&(eventUser===null||!eventUser?.id));
  }
  if(!hasUserProp||!eventUser?.id)return false;
  const uid=String(eventUser.id);
  const uEmail=normEmail(eventUser.email);
  if(op.expectedUserId&&uid!==op.expectedUserId)return false;
  if(op.observedOwnerId&&uid!==op.observedOwnerId)return false;
  if(op.expectedEmail&&uEmail&&uEmail!==op.expectedEmail)return false;
  op.observedOwnerId=uid;
  return true;
 }
 function doesResolvedUserMatchOp(op,user){
  if(!op||op.invalidated||!user?.id)return false;
  const uid=String(user.id);
  const uEmail=normEmail(user.email);
  if(op.expectedUserId&&uid!==op.expectedUserId)return false;
  if(op.observedOwnerId&&uid!==op.observedOwnerId)return false;
  if(op.expectedEmail&&uEmail&&uEmail!==op.expectedEmail)return false;
  return true;
 }
 function applyCommittedAuthUserView(nextUser,{wasInvalidatedOp=false}={}){
  const shouldClearForSignOut=currentQuizUserId!==null||mode==="account"||mode==="verify"||wasInvalidatedOp||Boolean(pendingAuthCancellation);
  pendingAuthCancellation=null;
  if(nextUser?.id){
   pendingSignupUserId=null;pendingSignupDraftAction="autosave";
   mode="account";drawForm();updateGreeting(nextUser);
   if(!shell.hidden&&!pendingConflict&&!lastQuizError)show(false,true);
  }else if(shouldClearForSignOut){
   clearSignedOutAccountState({resetModeToLogin:true});
  }else{
   renderGreetingDom(null);updateQuizButtonLabel();
  }
 }
 function invalidateAndFlushDeferred(op,reason="owner_mismatch"){
  const deferredUser=op?.deferredSameUser;
  const shouldAutoClose=Boolean(op?.pendingAutoClose);
  if(op){op.invalidated=true;op.invalidationReason=reason;if(inFlightAuthOp===op)inFlightAuthOp=null;}
  if(deferredUser?.id){
   pendingAuthCancellation=null;
   pendingSignupUserId=null;pendingSignupDraftAction="autosave";
   mode="account";drawForm();updateGreeting(deferredUser);
   if(shouldAutoClose&&!shell.hidden&&!pendingConflict&&!lastQuizError)show(false,true);
  }
 }
 function persistVerifiedSignupDraft(verifiedUserId,op){
  const uidStr=verifiedUserId?String(verifiedUserId):"";
  let quizWriteFailed=false,quizConflict=false;
  if(uidStr&&op.preserveSignupDraft){
   openQuizSeq+=1;
   currentQuizUserId=uidStr;
   pendingAnswers={...op.draftAnswers};
   const act=op.signupDraftAction==="skip"?"skip":(op.signupDraftAction==="save"?"save":"autosave");
   internalQuizWriteDepth+=1;
   let quizRes;
   try{quizRes=quizApi.saveQuiz(uidStr,op.draftAnswers,{action:act,expectedRevision:0,sourceSurface:"account"});}
   finally{internalQuizWriteDepth-=1;}
   if(quizRes.conflict){
    pendingDirty=true;pendingBaseRevision=0;
    pendingConflict={expectedRevision:quizRes.expectedRevision,currentRevision:quizRes.currentRevision,currentRecord:quizRes.currentRecord};
    lastQuizError=quizRes;quizConflict=true;quizWriteFailed=true;
   }else if(!quizRes.storagePersisted){
    pendingDirty=true;pendingBaseRevision=0;lastQuizError=quizRes;quizWriteFailed=true;
   }else{
    pendingDirty=false;pendingConflict=null;lastQuizError=null;
    pendingBaseRevision=quizRes.record.revision;pendingAnswers={...quizRes.record.answers};
   }
   pendingSignupDraftAction="autosave";
   updateQuizButtonLabel();
  }else{
   pendingSignupDraftAction="autosave";
   syncQuizAnswersForUser(uidStr||null);
  }
  return {quizWriteFailed,quizConflict};
 }
 function hydratePendingFromStorage(uid,{forceDiscardDirty=false}={}){
  if(!uid){
   pendingAnswers={};pendingBaseRevision=0;pendingDirty=false;pendingConflict=null;lastQuizError=null;
   return null;
  }
  const inspected=quizApi.inspectQuiz(uid);
  const latestRec=inspected.record||null;
  const latestRev=latestRec?latestRec.revision:0;
  if(inspected.status==="storage_failed"&&!forceDiscardDirty&&pendingDirty){
   return inspected;
  }
  if(forceDiscardDirty||!pendingDirty){
   pendingAnswers={};
   const sourceAnswers=(!forceDiscardDirty&&inspected.retainedDraft?.answers)||latestRec?.answers||null;
   if(sourceAnswers){
    for(const [k,v] of Object.entries(sourceAnswers)){if(typeof v==="string"&&v)pendingAnswers[k]=v;}
   }
   pendingBaseRevision=latestRev;
   pendingDirty=Boolean(!forceDiscardDirty&&inspected.retainedDraft);
   pendingConflict=null;
   if(forceDiscardDirty){quizApi.clearRetainedDraft(uid);lastQuizError=null;}
  }else if((inspected.ok||inspected.corrupted)&&latestRev!==pendingBaseRevision){
   pendingConflict={expectedRevision:pendingBaseRevision,currentRevision:latestRev,currentRecord:latestRec?cloneQuiz(latestRec):null};
  }
  return inspected;
 }
 function syncQuizAnswersForUser(uid){
  const nextUid=uid||null;
  if(nextUid!==currentQuizUserId){
   if(currentQuizUserId!==null){
    authGeneration+=1;
    openQuizSeq+=1;
   }
   quizApi.clearAllRetainedDrafts();
   currentQuizUserId=nextUid;
   pendingConflict=null;
   lastQuizError=null;
   quizWrap.hidden=true;
   quizButton.setAttribute("aria-expanded","false");
   hydratePendingFromStorage(nextUid,{forceDiscardDirty:true});
  }else if(nextUid){
   hydratePendingFromStorage(nextUid,{forceDiscardDirty:false});
  }
  updateQuizButtonLabel();
 }
 function updateQuizButtonLabel(){
  const answeredCount=Object.values(pendingAnswers).filter(Boolean).length;
  const inspected=currentQuizUserId?quizApi.inspectQuiz(currentQuizUserId):null;
  if(pendingConflict){
   quizButton.textContent="Resolve conflict on style personality test ("+answeredCount+"/"+questions.length+")";
  }else if(inspected?.retainedDraft||lastQuizError){
   quizButton.textContent="Retry saving style personality test (unsaved in tab · "+answeredCount+"/"+questions.length+")";
  }else if(inspected?.versionQuarantined){
   quizButton.textContent="Style personality test paused (unsupported stored version)";
  }else if(answeredCount>=questions.length&&inspected?.record?.status==="completed"){
   quizButton.textContent="Update completed 20-question style personality test ("+questions.length+"/"+questions.length+")";
  }else if(answeredCount>0){
   quizButton.textContent="Resume optional 20-question style personality test ("+answeredCount+"/"+questions.length+")";
  }else{
   quizButton.textContent="Take optional 20-question style quiz (or skip & return later)";
  }
 }
 function setStatus(message){status.textContent=message;}
 function drawForm(){
  form.replaceChildren();extra.replaceChildren();quizWrap.hidden=true;quizButton.setAttribute("aria-expanded","false");updateQuizButtonLabel();
  if(mode==="login"){
   h.textContent="Welcome back";
   form.append(field("email","Email","email",true),field("password","Password","password",true));
   form.elements.password.autocomplete="current-password";
   const go=btn("Log in","submit");go.className="ml-account-primary";form.append(go);
   extra.append(switchMode);switchMode.textContent="Sign up";
   const passkey=btn("Sign in with Face ID / passkey");passkey.className="ml-account-secondary";
   passkey.onclick=async()=>{const auth=client();if(!auth){setStatus("Account service unavailable.");return;}
    const op=beginAuthOp("passkey_signin");
    try{
     const res=await auth.auth.signInWithPasskey();
     if(!isAuthOpActive(op))return;
     if(res?.error)throw res.error;
     const pkUser=res?.data?.user||null;
     if(pkUser&&!doesResolvedUserMatchOp(op,pkUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     let resolvedUser=pkUser;
     if(typeof auth.auth.getUser==="function"){
      const {data:userData}=await auth.auth.getUser();
      if(!isAuthOpActive(op))return;
      const fetchedUser=userData?.user||null;
      if(pkUser?.id&&!fetchedUser?.id){inFlightAuthOp=null;clearSignedOutAccountState({resetModeToLogin:true});return;}
      if(pkUser?.id&&fetchedUser?.id&&String(pkUser.id)!==String(fetchedUser.id)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
      resolvedUser=fetchedUser||pkUser;
     }else if(!resolvedUser&&op.deferredSameUser?.id){
      resolvedUser=op.deferredSameUser;
     }
     if(resolvedUser&&!doesResolvedUserMatchOp(op,resolvedUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     if(inFlightAuthOp===op)inFlightAuthOp=null;
     pendingAuthCancellation=null;
     if(resolvedUser?.id){syncQuizAnswersForUser(resolvedUser.id);mode="account";drawForm();renderGreetingDom(resolvedUser);}
     setStatus("Signed in securely.");
     if(op.sawOwnAuthUser&&op.pendingAutoClose&&!pendingConflict&&!lastQuizError&&!shell.hidden)show(false,true);
    }catch(e){
     if(op.deferredSameUser?.id){invalidateAndFlushDeferred(op,"auth_error");return;}
     if(isAuthOpActive(op)){inFlightAuthOp=null;if(op.sawOwnAuthUser&&!currentQuizUserId)renderGreetingDom(null);setStatus(e.message||"Passkey sign-in is not yet available on this device.");}
    }};
   // Passkey API is experimental and needs explicit provider configuration before display.
   passkey.hidden=!(window.MatchlatchAuth?.passkeysEnabled&&typeof authPasskey()==="function");extra.append(passkey);
  }else if(mode==="signup"){
   h.textContent="Create your account";
   form.append(section("Your details"),field("first","First name","text",true),field("last","Last name"),field("email","Email","email",true),field("password","Create password","password",true));
   const hint=document.createElement("p");hint.className="ml-account-hint";hint.textContent="Your wardrobe stays private. Add style details or skip the optional 20-question Style Personality Test until later.";
   form.append(hint);
   const go=btn("Create account & send confirmation email","submit");go.className="ml-account-primary";form.append(go);
   extra.append(quizButton,quizWrap,switchMode);switchMode.textContent="Already have an account? Log in";
  }else if(mode==="verify"){
   h.textContent="Verify your email";
   const notice=document.createElement("p");notice.textContent="Open the confirmation link we sent to "+pendingEmail+" to finish creating your account. If the email shows a code instead, enter it below.";
   form.append(notice,field("otp","Email verification code","text",true));
   const go=btn("Verify email","submit");go.className="ml-account-primary";form.append(go);
   extra.append(switchMode);switchMode.textContent="Back to login";
  }else{
   h.textContent="Your account";
   const signout=btn("Sign out");signout.className="ml-account-secondary";
   signout.onclick=async()=>{
    const auth=client();if(!auth?.auth?.signOut)return;
    const op=beginAuthOp("signout");
    try{
     const res=await auth.auth.signOut();
     if(!isAuthOpActive(op))return;
     if(inFlightAuthOp===op)inFlightAuthOp=null;
     if(res?.error)setStatus(res.error.message);
     else{clearSignedOutAccountState({resetModeToLogin:true});setStatus("Signed out.");}
    }catch(e){
     if(op.deferredSameUser?.id){invalidateAndFlushDeferred(op,"auth_error");return;}
     if(isAuthOpActive(op)){inFlightAuthOp=null;setStatus(e?.message||"Sign out could not be completed.");}
    }
   };
   form.append(signout);
   const passkey=btn("Enable Face ID / passkey");passkey.className="ml-account-secondary";
   passkey.hidden=!window.MatchlatchAuth?.passkeysEnabled;passkey.onclick=async()=>{
    const auth=client();if(!auth?.auth?.registerPasskey){setStatus("Passkey registration unavailable.");return;}
    const op=beginAuthOp("passkey_register",{expectedUserId:currentQuizUserId});
    try{const res=await auth.auth.registerPasskey();if(!isAuthOpActive(op))return;if(res?.error)throw res.error;if(inFlightAuthOp===op)inFlightAuthOp=null;setStatus("Passkey registered.");}
    catch(e){if(op.deferredSameUser?.id)invalidateAndFlushDeferred(op,"auth_error");else if(isAuthOpActive(op)){inFlightAuthOp=null;setStatus(e.message||"Passkey registration unavailable.");}}
   };
   form.append(passkey);
   extra.append(quizButton,quizWrap,switchMode);switchMode.textContent="Return to account";
  }
 }
 function renderQuizWrapContents(){
  quizWrap.replaceChildren();
  const inspected=currentQuizUserId?quizApi.inspectQuiz(currentQuizUserId):null;
  const versionQuarantined=Boolean(inspected?.versionQuarantined);
  const intro=document.createElement("p");
  intro.className="ml-account-hint";
  intro.textContent="Optional 20-question Style Personality Test (separate from quick 'This or That' photo comparisons). Answer any subset now, or skip and return anytime.";
  quizWrap.append(intro);
  const inlineStatus=document.createElement("p");
  inlineStatus.className="ml-quiz-inline-status";
  inlineStatus.setAttribute("role","status");
  inlineStatus.setAttribute("aria-live","polite");
  if(versionQuarantined){
   inlineStatus.textContent="Your stored style quiz uses an unsupported format (version "+String(inspected.observedVersion)+"). Saving is paused to protect existing data.";
  }else if(inspected?.error==="STORAGE_READ_FAILED"){
   inlineStatus.textContent="Device storage could not be read to verify saved quiz answers. Edits remain in tab memory only until storage can be read.";
  }else if(inspected?.corrupted){
   inlineStatus.textContent="Previously stored quiz data was unreadable. Save fresh answers to repair device storage.";
  }else if(pendingConflict){
   inlineStatus.textContent="Newer quiz answers were saved in another view (revision "+pendingConflict.currentRevision+"). Your draft is preserved here — load the latest saved answers or overwrite with your draft.";
  }else if(lastQuizError){
   inlineStatus.textContent=lastQuizError.message||"Storage write failed; your answers are preserved in this tab.";
  }else if(inspected?.record){
   inlineStatus.textContent=inspected.record.status==="completed"
    ?"Completed ("+questions.length+"/"+questions.length+") saved on this device."
    :inspected.record.status==="skipped"
     ?"Skipped for now ("+inspected.record.answeredCount+"/"+questions.length+" saved on this device)."
     :"In progress ("+inspected.record.answeredCount+"/"+questions.length+" saved on this device).";
  }
  quizWrap.append(inlineStatus);
  questions.forEach(([prompt,opts],i)=>{
   const label=document.createElement("label");label.className="ml-quiz-question";
   const strong=document.createElement("strong");strong.textContent=(i+1)+". "+prompt;
   const select=document.createElement("select");select.name="quiz-"+i;select.disabled=versionQuarantined;
   select.append(new Option("Skip this question",""));
   opts.forEach(x=>select.append(new Option(x,x)));
   select.value=pendingAnswers[i]||"";
   select.onchange=()=>{
    if(select.value)pendingAnswers[i]=select.value;else delete pendingAnswers[i];
    pendingDirty=true;
    if(!currentQuizUserId)pendingSignupDraftAction="autosave";
    if(currentQuizUserId){
     internalQuizWriteDepth+=1;
     let res;
     try{res=quizApi.saveQuiz(currentQuizUserId,pendingAnswers,{action:"autosave",expectedRevision:pendingBaseRevision,sourceSurface:"account"});}
     finally{internalQuizWriteDepth-=1;}
     if(res.conflict){
      pendingConflict={expectedRevision:res.expectedRevision,currentRevision:res.currentRevision,currentRecord:res.currentRecord};
      lastQuizError=res;lastQuizAction="save";
      setStatus(res.message);
      updateQuizButtonLabel();
      renderQuizWrapContents();
      return;
     }
     if(!res.storagePersisted){
      lastQuizError=res;lastQuizAction="save";
      inlineStatus.textContent=res.message||"Could not auto-save to device storage; answers remain in tab memory.";
      retryQuizBtn.hidden=res.retryable===false;closeMemoryBtn.hidden=false;
     }else{
      pendingBaseRevision=res.record.revision;
      pendingAnswers={...res.record.answers};
      pendingDirty=false;pendingConflict=null;lastQuizError=null;
      retryQuizBtn.hidden=true;closeMemoryBtn.hidden=true;
     }
    }
    updateQuizButtonLabel();
   };
   label.append(strong,select);quizWrap.append(label);
  });
  const quizControls=document.createElement("div");quizControls.className="ml-quiz-controls";
  const saveQuizBtn=btn("Save personality test answers");saveQuizBtn.className="ml-account-secondary";saveQuizBtn.dataset.quizAction="save";saveQuizBtn.disabled=versionQuarantined||Boolean(pendingConflict);
  const skipQuizBtn=btn("Skip for now — return later");skipQuizBtn.className="ml-account-switch";skipQuizBtn.dataset.quizAction="skip-later";skipQuizBtn.disabled=versionQuarantined||Boolean(pendingConflict);
  const reloadLatestBtn=btn("Load latest saved answers");reloadLatestBtn.className="ml-account-primary";reloadLatestBtn.dataset.quizAction="reload-latest";reloadLatestBtn.hidden=!pendingConflict;
  const overwriteConflictBtn=btn("Overwrite with my current draft");overwriteConflictBtn.className="ml-account-secondary";overwriteConflictBtn.dataset.quizAction="overwrite-conflict";overwriteConflictBtn.hidden=!pendingConflict;
  const retryQuizBtn=btn("Retry saving answers");retryQuizBtn.className="ml-account-primary";retryQuizBtn.dataset.quizAction="retry-save";retryQuizBtn.hidden=!(!pendingConflict&&lastQuizError&&lastQuizError.retryable!==false);
  const closeMemoryBtn=btn("Close (keep in tab memory only)");closeMemoryBtn.className="ml-account-switch";closeMemoryBtn.dataset.quizAction="close-memory-only";closeMemoryBtn.hidden=!(!pendingConflict&&lastQuizError);
  const commitQuizAction=(actionName,{expectedRevOverride}={})=>{
   lastQuizAction=actionName;
   if(!currentQuizUserId){
    pendingSignupDraftAction=actionName==="skip"?"skip":"save";
    updateQuizButtonLabel();
    setStatus("Draft retained until email verification — you can skip or return anytime.");
    quizWrap.hidden=true;quizButton.setAttribute("aria-expanded","false");
    return;
   }
   const expectedRev=expectedRevOverride!==undefined?expectedRevOverride:pendingBaseRevision;
   internalQuizWriteDepth+=1;
   let res;
   try{res=quizApi.saveQuiz(currentQuizUserId,pendingAnswers,{action:actionName,expectedRevision:expectedRev,sourceSurface:"account"});}
   finally{internalQuizWriteDepth-=1;}
   if(res.conflict){
    pendingDirty=true;
    pendingConflict={expectedRevision:res.expectedRevision,currentRevision:res.currentRevision,currentRecord:res.currentRecord};
    lastQuizError=res;
    quizWrap.hidden=false;quizButton.setAttribute("aria-expanded","true");
    setStatus(res.message);
    updateQuizButtonLabel();
    renderQuizWrapContents();
    return;
   }
   if(!res.ok||!res.storagePersisted){
    lastQuizError=res;
    quizWrap.hidden=false;quizButton.setAttribute("aria-expanded","true");
    inlineStatus.textContent=res.message||"Could not save to device storage; answers are preserved in this tab.";
    setStatus(inlineStatus.textContent);
    retryQuizBtn.hidden=res.retryable===false;closeMemoryBtn.hidden=false;
    updateQuizButtonLabel();
    if(!retryQuizBtn.hidden)retryQuizBtn.focus();
    return;
   }
   pendingBaseRevision=res.record.revision;
   pendingAnswers={...res.record.answers};
   pendingDirty=false;pendingConflict=null;
   lastQuizError=null;retryQuizBtn.hidden=true;closeMemoryBtn.hidden=true;
   quizWrap.hidden=true;quizButton.setAttribute("aria-expanded","false");
   const r=res.record;
   const msg=actionName==="skip"
    ?"Style personality test skipped for now ("+r.answeredCount+"/"+questions.length+" saved on this device). Return anytime from Account or Feel You."
    :r.status==="completed"
     ?"Style personality test completed ("+questions.length+"/"+questions.length+") and saved on this device (not account-cloud synced)."
     :"Style personality test progress saved on this device ("+r.answeredCount+"/"+questions.length+"). Return anytime to finish.";
   setStatus(msg);
   updateQuizButtonLabel();
   quizButton.focus();
  };
  saveQuizBtn.onclick=()=>commitQuizAction("save");
  skipQuizBtn.onclick=()=>commitQuizAction("skip");
  reloadLatestBtn.onclick=()=>{
   if(currentQuizUserId)hydratePendingFromStorage(currentQuizUserId,{forceDiscardDirty:true});
   updateQuizButtonLabel();
   renderQuizWrapContents();
   setStatus("Loaded latest saved style personality test answers.");
  };
  overwriteConflictBtn.onclick=()=>{if(pendingConflict)commitQuizAction(lastQuizAction||"save",{expectedRevOverride:pendingConflict.currentRevision});};
  retryQuizBtn.onclick=()=>commitQuizAction(lastQuizAction||"save");
  closeMemoryBtn.onclick=()=>{quizWrap.hidden=true;quizButton.setAttribute("aria-expanded","false");setStatus("Answers remain in tab memory only for this session; device storage write has not succeeded.");quizButton.focus();};
  quizControls.append(saveQuizBtn,skipQuizBtn,reloadLatestBtn,overwriteConflictBtn,retryQuizBtn,closeMemoryBtn);
  quizWrap.append(quizControls);
 }
 quizButton.onclick=()=>{
  quizWrap.hidden=!quizWrap.hidden;
  quizButton.setAttribute("aria-expanded",String(!quizWrap.hidden));
  if(quizWrap.hidden)return;
  if(currentQuizUserId)hydratePendingFromStorage(currentQuizUserId,{forceDiscardDirty:false});
  renderQuizWrapContents();
 };
 switchMode.onclick=()=>{
  const wasVerify=mode==="verify";
  cancelInFlightAuthOp("mode_switch");
  pendingAuthCancellation=null;
  authGeneration+=1;openQuizSeq+=1;
  if(wasVerify){pendingEmail="";pendingSignupUserId=null;}
  mode=mode==="login"?"signup":"login";
  drawForm();setStatus("");
 };
 form.onsubmit=async event=>{
  event.preventDefault();const auth=client();if(!auth){setStatus("Secure sign-in is unavailable. Please retry.");return;}
  const data=Object.fromEntries(new FormData(form));const submit=form.querySelector('[type="submit"]');submit.disabled=true;
  let activeOp=null;
  try{
   if(mode==="login"){
    const email=String(data.email||"").trim();
    const op=beginAuthOp("login",{expectedEmail:email,preserveSignupDraft:false});activeOp=op;
    const signInRes=await auth.auth.signInWithPassword({email,password:data.password});
    if(!isAuthOpActive(op))return;
    if(signInRes?.error)throw signInRes.error;
    const loginUser=signInRes?.data?.user||null;
    if(loginUser&&!doesResolvedUserMatchOp(op,loginUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
    let resolvedUser=loginUser;
    if(typeof auth.auth.getUser==="function"){
     const {data:accountData}=await auth.auth.getUser();
     if(!isAuthOpActive(op))return;
     const fetchedUser=accountData?.user||null;
     if(loginUser?.id&&!fetchedUser?.id){inFlightAuthOp=null;clearSignedOutAccountState({resetModeToLogin:true});return;}
     if(loginUser?.id&&fetchedUser?.id&&String(loginUser.id)!==String(fetchedUser.id)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     resolvedUser=fetchedUser||loginUser;
    }else if(!resolvedUser&&op.deferredSameUser?.id){
     resolvedUser=op.deferredSameUser;
    }
    if(resolvedUser&&!doesResolvedUserMatchOp(op,resolvedUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
    if(inFlightAuthOp===op)inFlightAuthOp=null;
    pendingAuthCancellation=null;
    pendingSignupUserId=null;pendingSignupDraftAction="autosave";
    syncQuizAnswersForUser(resolvedUser?.id||null);
    mode="account";drawForm();if(resolvedUser)renderGreetingDom(resolvedUser);setStatus("Signed in.");
    if(op.sawOwnAuthUser&&op.pendingAutoClose&&!pendingConflict&&!lastQuizError&&!shell.hidden)show(false,true);
   }else if(mode==="signup"){
    if(String(data.password||"").length<8)throw Error("Use a password of at least eight characters.");
    const email=String(data.email||"").trim();pendingEmail=email;pendingSignupUserId=null;
    const op=beginAuthOp("signup",{expectedEmail:email,preserveSignupDraft:true});activeOp=op;
    const signUpRes=await auth.auth.signUp({email,password:data.password,options:{data:{first_name:String(data.first||"").trim().slice(0,80),last_name:String(data.last||"").trim().slice(0,80),phone:""}}});
    if(!isAuthOpActive(op))return;
    if(signUpRes?.error)throw signUpRes.error;
    // Never persist addresses locally or through editable auth metadata.
    // Private address profile table + RLS is a separate required provisioning step.
    const createdUser=signUpRes?.data?.user||null;
    if(createdUser?.id){
     if(!doesResolvedUserMatchOp(op,createdUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     op.observedOwnerId=String(createdUser.id);
     pendingSignupUserId=String(createdUser.id);
    }
    if(signUpRes?.data?.session&&createdUser?.id){
     let resolvedUser=createdUser;
     if(typeof auth.auth.getUser==="function"){
      const {data:accountData}=await auth.auth.getUser();
      if(!isAuthOpActive(op))return;
      const fetchedUser=accountData?.user||null;
      if(!fetchedUser?.id){inFlightAuthOp=null;clearSignedOutAccountState({resetModeToLogin:true});return;}
      if(String(createdUser.id)!==String(fetchedUser.id)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
      resolvedUser=fetchedUser;
     }
     if(!doesResolvedUserMatchOp(op,resolvedUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     const {quizWriteFailed,quizConflict}=persistVerifiedSignupDraft(resolvedUser.id,op);
     if(inFlightAuthOp===op)inFlightAuthOp=null;
     pendingAuthCancellation=null;
     pendingSignupUserId=null;
     mode="account";drawForm();renderGreetingDom(resolvedUser);
     if(quizConflict)setStatus("Account verified. Existing style quiz answers were found on this device — open Account to load them or overwrite with your draft.");
     else if(quizWriteFailed)setStatus("Account verified. Device storage could not save your style quiz — open Account to retry saving.");
     else setStatus("Account created and signed in. Welcome to MATCHLATCH!");
     if(op.sawOwnAuthUser&&op.pendingAutoClose&&!quizConflict&&!quizWriteFailed&&!shell.hidden)show(false,true);
    }else{
     if(inFlightAuthOp===op)inFlightAuthOp=null;
     pendingAuthCancellation=null;
     if(op.preserveSignupDraft){pendingAnswers={...op.draftAnswers};pendingDirty=true;}
     mode="verify";drawForm();
     setStatus("Check your inbox for the confirmation email.");
    }
   }else if(mode==="verify"){
    const op=beginAuthOp("verify",{expectedEmail:pendingEmail,expectedUserId:pendingSignupUserId,preserveSignupDraft:true});activeOp=op;
    const verifyRes=await auth.auth.verifyOtp({email:pendingEmail,token:String(data.otp||"").trim(),type:"email"});
    if(!isAuthOpActive(op))return;
    if(verifyRes?.error)throw verifyRes.error;
    const verifyUser=verifyRes?.data?.user||null;
    if(verifyUser&&!doesResolvedUserMatchOp(op,verifyUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
    let resolvedUser=verifyUser;
    if(typeof auth.auth.getUser==="function"){
     const {data:accountData}=await auth.auth.getUser();
     if(!isAuthOpActive(op))return;
     const fetchedUser=accountData?.user||null;
     if(verifyUser?.id&&!fetchedUser?.id){inFlightAuthOp=null;clearSignedOutAccountState({resetModeToLogin:true});return;}
     if(verifyUser?.id&&fetchedUser?.id&&String(verifyUser.id)!==String(fetchedUser.id)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
     resolvedUser=fetchedUser||verifyUser;
    }else if(!resolvedUser&&op.deferredSameUser?.id){
     resolvedUser=op.deferredSameUser;
    }
    if(resolvedUser&&!doesResolvedUserMatchOp(op,resolvedUser)){invalidateAndFlushDeferred(op,"owner_mismatch");return;}
    let profileErrorOccurred=false;
    if(resolvedUser?.id&&pendingAddresses){
      const {error:profileError}=await auth.from("matchlatch_private_profiles").upsert({user_id:resolvedUser.id,shipping_address:pendingAddresses.shipping,billing_address:pendingAddresses.billing},{onConflict:"user_id"});
      if(!isAuthOpActive(op))return;
      if(profileError){profileErrorOccurred=true;setStatus("Email verified. Secure address saving is not configured yet; please add addresses later.");}
      pendingAddresses=null;
    }
    const {quizWriteFailed,quizConflict}=persistVerifiedSignupDraft(resolvedUser?.id||null,op);
    if(inFlightAuthOp===op)inFlightAuthOp=null;
    pendingAuthCancellation=null;
    pendingSignupUserId=null;
    mode="account";drawForm();
    if(resolvedUser)renderGreetingDom(resolvedUser);
    if(quizConflict)setStatus("Email verified. Existing style quiz answers were found on this device — open Account to load them or overwrite with your draft.");
    else if(quizWriteFailed)setStatus("Email verified. Device storage could not save your style quiz — open Account to retry saving.");
    else if(!profileErrorOccurred&&!status.textContent.includes("not configured"))setStatus("Email verified. Welcome to MATCHLATCH!");
    if(op.sawOwnAuthUser&&op.pendingAutoClose&&!quizConflict&&!quizWriteFailed&&!profileErrorOccurred&&!shell.hidden)show(false,true);
   }
  }catch(e){
   if(activeOp?.deferredSameUser?.id){invalidateAndFlushDeferred(activeOp,"auth_error");return;}
   if(!activeOp||isAuthOpActive(activeOp)){
    if(activeOp&&inFlightAuthOp===activeOp)inFlightAuthOp=null;
    if(activeOp?.sawOwnAuthUser&&!currentQuizUserId)renderGreetingDom(null);
    if(shell.isConnected)setStatus(e.message||"Authentication could not be completed.");
   }
  }
  finally{if(submit.isConnected)submit.disabled=false;}
 };
 box.append(close,brand,h,greeting,status,form,extra);shell.append(box);document.body.append(shell);drawForm();
 const updateGreeting=user=>{
  syncQuizAnswersForUser(user?.id||null);
  renderGreetingDom(user);
 };
 const onAuthTransition=event=>{
  authGeneration+=1;openQuizSeq+=1;
  if(inFlightAuthOp&&!inFlightAuthOp.invalidated){
   const detail=event?.detail;
   const hasUserProp=Boolean(detail&&typeof detail==="object"&&Object.prototype.hasOwnProperty.call(detail,"user"));
   const transUser=hasUserProp?detail.user||null:null;
   if(!doesEventMatchAuthOp(inFlightAuthOp,hasUserProp,transUser)){
    cancelInFlightAuthOp("conflicting_auth_transition",{retainForCommittedCleanup:true});
   }
  }
 };
 const onAuthUser=event=>{
  authGeneration+=1;openQuizSeq+=1;
  const detail=event?.detail;
  const hasUserProp=Boolean(detail&&typeof detail==="object"&&Object.prototype.hasOwnProperty.call(detail,"user"));
  const nextUser=hasUserProp?detail.user||null:null;
  if(inFlightAuthOp&&!inFlightAuthOp.invalidated){
   const op=inFlightAuthOp;
   if(!doesEventMatchAuthOp(op,hasUserProp,nextUser)){
    cancelInFlightAuthOp("conflicting_auth_user",{retainForCommittedCleanup:true});
    applyCommittedAuthUserView(nextUser,{wasInvalidatedOp:true});
    return;
   }
   op.sawOwnAuthUser=true;
   if(!shell.hidden)op.pendingAutoClose=true;
   if(op.kind==="signout"){
    renderGreetingDom(null);
    return;
   }
   op.deferredSameUser=nextUser;
   renderGreetingDom(nextUser);
   if(op.preserveSignupDraft){
    pendingAnswers={...op.draftAnswers};
    pendingDirty=true;
    updateQuizButtonLabel();
   }else if(nextUser?.id){
    syncQuizAnswersForUser(nextUser.id);
   }
   return;
  }
  applyCommittedAuthUserView(nextUser,{wasInvalidatedOp:Boolean(pendingAuthCancellation)});
 };
 const syncSignedInView=data=>{
  if(!shell.isConnected)return;
  if(data?.user)pendingAuthCancellation=null;
  updateGreeting(data?.user);
  if(data?.user){
   const keepOpen=!quizWrap.hidden&&!shell.hidden&&mode==="account";
   mode="account";drawForm();
   if(keepOpen){quizWrap.hidden=false;quizButton.setAttribute("aria-expanded","true");renderQuizWrapContents();}
  }
 };
 const runPassiveAuthHydration=()=>{
  const auth=client();
  if(!auth?.auth||typeof auth.auth.getUser!=="function")return;
  const capturedGen=authGeneration;
  const probeSeq=++authProbeSeq;
  void auth.auth.getUser().then(res=>{
   const payload=res?.data&&Object.prototype.hasOwnProperty.call(res.data,"user")?res.data:res;
   const resolvedUid=payload?.user?.id||null;
   if(inFlightAuthOp||capturedGen!==authGeneration||probeSeq!==authProbeSeq||!shell.isConnected)return;
   if(currentQuizUserId!==null&&resolvedUid!==currentQuizUserId)return;
   syncSignedInView(payload);
  }).catch(()=>{});
 };
 const onAuthReady=()=>{if(!inFlightAuthOp)drawForm();runPassiveAuthHydration();};
 const onExternalQuizUpdate=event=>{
  if(internalQuizWriteDepth>0||!currentQuizUserId)return;
  if(event?.type==="storage"&&event.key&&event.key!==QUIZ_STORAGE_PREFIX+currentQuizUserId)return;
  hydratePendingFromStorage(currentQuizUserId,{forceDiscardDirty:false});
  updateQuizButtonLabel();
  if(!quizWrap.hidden)renderQuizWrapContents();
 };
 if(typeof window==="object"&&window?.addEventListener){
  window.addEventListener("matchlatch:auth-transition",onAuthTransition);
  window.addEventListener("matchlatch:auth-user",onAuthUser);
  window.addEventListener("matchlatch:auth-ready",onAuthReady);
  window.addEventListener("matchlatch:style-quiz",onExternalQuizUpdate);
  window.addEventListener("storage",onExternalQuizUpdate);
 }
 if(client())runPassiveAuthHydration();
 let returnFocus=null;
 shell.addEventListener("keydown",event=>{
  if(event.key==="Escape"){event.preventDefault();show(false);return;}
  if(event.key!=="Tab")return;
  const items=[...shell.querySelectorAll("button:not([disabled]),input:not([disabled]),select:not([disabled]),a[href]")].filter(el=>!el.hidden&&el.getClientRects().length);
  if(!items.length)return;
  if(event.shiftKey&&document.activeElement===items[0]){event.preventDefault();items[items.length-1].focus();}
  else if(!event.shiftKey&&document.activeElement===items[items.length-1]){event.preventDefault();items[0].focus();}
 });
 async function openQuizForSession(){
  const seq=++openQuizSeq;
  const capturedGen=authGeneration;
  const auth=client();
  let resolvedUser=null;
  if(auth?.auth&&typeof auth.auth.getUser==="function"){
   try{const {data}=await auth.auth.getUser();resolvedUser=data?.user||null;}catch{resolvedUser=null;}
  }
  if(seq!==openQuizSeq||capturedGen!==authGeneration||!shell.isConnected||inFlightAuthOp)return false;
  syncQuizAnswersForUser(resolvedUser?.id||null);
  mode=resolvedUser?"account":"signup";
  drawForm();
  activeUi.openQuiz();
  return true;
 }
 function destroy(){
  cancelInFlightAuthOp("destroyed");
  pendingAuthCancellation=null;
  authGeneration+=1;authProbeSeq+=1;openQuizSeq+=1;
  if(typeof window==="object"&&window?.removeEventListener){
   window.removeEventListener("matchlatch:auth-transition",onAuthTransition);
   window.removeEventListener("matchlatch:auth-user",onAuthUser);
   window.removeEventListener("matchlatch:auth-ready",onAuthReady);
   window.removeEventListener("matchlatch:style-quiz",onExternalQuizUpdate);
   window.removeEventListener("storage",onExternalQuizUpdate);
  }
  document.querySelector("main")?.removeAttribute("inert");
  document.querySelector(".bottom-nav")?.removeAttribute("inert");
  shell.remove();
  if(activeUi===handle)activeUi=null;
 }
 const handle={show,modeTo(next){cancelInFlightAuthOp("mode_to");pendingAuthCancellation=null;authGeneration+=1;openQuizSeq+=1;if(mode==="verify"&&next!=="verify"){pendingEmail="";pendingSignupUserId=null;}mode=next;drawForm();show(true);},openQuiz(){quizWrap.hidden=true;quizButton.click();show(true);},openQuizForSession,destroy};
 activeUi=handle;
 return handle;
 function animateLogo(){
  if(shell.hidden||window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)return;
  brand.classList.remove("is-unlocking");
  void brand.offsetWidth;
  brand.classList.add("is-unlocking");
 }
 function show(open,authenticated=false){
  shell.hidden=!open;
  if(open){
   if(!returnFocus)returnFocus=document.activeElement;
   document.querySelector("main")?.setAttribute("inert","");
   document.querySelector(".bottom-nav")?.setAttribute("inert","");
   setStatus("");close.focus();brand.classList.remove("is-unlocking");animateLogo();
  }else{
   openQuizSeq+=1;
   brand.classList.remove("is-unlocking");
   document.querySelector("main")?.removeAttribute("inert");
   document.querySelector(".bottom-nav")?.removeAttribute("inert");
   if(returnFocus?.isConnected)returnFocus.focus();else $("matchlatch-login-entry")?.focus();
   returnFocus=null;
   if(!authenticated){
    const dismissEvt=typeof Event==="function"?new Event("matchlatch:account-dismissed"):{type:"matchlatch:account-dismissed"};
    window.dispatchEvent(dismissEvt);
   }
  }
 }
}
quizApi.mountAccountExperience=(...args)=>init(...args);
if(typeof window==="object"&&window){
 window.MatchlatchStylePersonalityQuiz=Object.freeze(quizApi);
}
if(typeof module==="object"&&module.exports){
 module.exports=Object.freeze({questions:quizApi.getQuestions(),...quizApi});
}
let ui=null,uiListeners=null;
function init(){
 if(uiListeners){
  uiListeners.loginEntry?.removeEventListener("click",uiListeners.onLoginClick);
  if(typeof window==="object"&&window?.removeEventListener){
   window.removeEventListener("matchlatch:open-style-quiz",uiListeners.onOpenStyleQuiz);
   window.removeEventListener("matchlatch:account-required",uiListeners.onAccountRequired);
  }
  uiListeners=null;
 }
 ui?.destroy?.();
 ui=launch();
 const loginEntry=$("matchlatch-login-entry");
 const onLoginClick=()=>ui?.show(true);
 const onOpenStyleQuiz=()=>{if(!ui)return;void ui.openQuizForSession();};
 const onAccountRequired=event=>{
  if(!ui)return;
  ui.modeTo("login");
  const status=$("ml-account-status");
  if(status&&event.detail?.reason)status.textContent=event.detail.reason;
 };
 loginEntry?.addEventListener("click",onLoginClick);
 if(typeof window==="object"&&window?.addEventListener){
  window.addEventListener("matchlatch:open-style-quiz",onOpenStyleQuiz);
  window.addEventListener("matchlatch:account-required",onAccountRequired);
 }
 uiListeners={loginEntry,onLoginClick,onOpenStyleQuiz,onAccountRequired};
 const destroyMount=()=>{
  if(uiListeners){
   uiListeners.loginEntry?.removeEventListener("click",uiListeners.onLoginClick);
   if(typeof window==="object"&&window?.removeEventListener){
    window.removeEventListener("matchlatch:open-style-quiz",uiListeners.onOpenStyleQuiz);
    window.removeEventListener("matchlatch:account-required",uiListeners.onAccountRequired);
   }
   uiListeners=null;
  }
  ui?.destroy?.();
  ui=null;
 };
 if(typeof window==="object"&&window?.dispatchEvent){
  const readyEvt=typeof Event==="function"?new Event("matchlatch:account-ui-ready"):{type:"matchlatch:account-ui-ready"};
  window.dispatchEvent(readyEvt);
 }
 return {destroy:destroyMount,get ui(){return ui;}};
}
if(typeof document==="object"&&document?.body){
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
}
})();
