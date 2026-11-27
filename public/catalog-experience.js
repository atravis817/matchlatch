(()=>{'use strict';
const el=(tag,text,attrs={})=>{const n=document.createElement(tag);if(text)n.textContent=text;for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);return n;};
function safeHttpsUrl(raw){if(typeof raw!=='string'||!raw.trim())return null;try{const u=new URL(raw.trim());if(u.protocol!=='https:'||u.username||u.password)return null;return u.toString();}catch{return null;}}
function buildOutfitQuery(occasion,style,notes){return 'Complete outfit for '+occasion+'; style: '+style+'. '+String(notes||'').trim();}
let capabilities={staff:false,aiReady:false},last=null;
async function token(){return(await window.MatchlatchAuth?.client?.auth.getSession())?.data?.session?.access_token;}
// Never display server/provider internals or infer that a lost response was free.
function requestError(status,typed=null){
 if(status===503&&typed?.errorCode==='malformed_catalog_response')return 'Catalog provider returned an unexpected response; approved catalog search is temporarily unavailable. Your choices are kept; no retry was sent.';
 if(status===503&&typed?.errorCode==='catalog_unavailable')return 'Approved Shopify catalog is temporarily unavailable. Your choices are kept; no retry was sent.';
 const messages={400:'Check your input and explicit consent. Your choices are kept.',413:'This request is too large. Shorten it and review again.',401:'Sign in, then review your request again. Nothing will be submitted automatically.',403:'Private-beta authorization or account/source access is required. Check access, then review again.',409:'This exact selection can no longer be saved. Review your choices; no replacement was saved.',422:'Some requirements need clarification. Review the listed constraints before continuing.',429:'The request limit has been reached. Your choices are kept; no retry was sent.',502:'Search could not be confirmed. Usage may have occurred. Your choices are kept; no retry was sent.',503:'Search configuration or usage confirmation is unavailable. Usage may be held for reconciliation. No retry was sent.'};
 return messages[status]||'Search could not be confirmed. Your choices are kept; no retry was sent.';
}
const SAFE_503_CODES=new Set(['malformed_catalog_response','catalog_unavailable','ACCOUNTING_NOT_CLEARED']);
async function api(path,body,isCurrent=()=>true,signal=undefined){
 const t=await token();if(!isCurrent())throw Error('Your account or preferences changed. Review again.');
 let r,d;try{r=await fetch(path,{method:body?'POST':'GET',headers:{...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,...(signal?{signal}:{})});d=await r.json();}
 catch(e){if(!isCurrent()||e?.name==='AbortError'||signal?.aborted)throw Error('Your account or preferences changed. Review again.');throw Error('The response was lost or interrupted. Usage may have occurred. Your choices are kept; no retry was sent.');}
 if(!r.ok){const typed=r.status===503?{errorCode:SAFE_503_CODES.has(d?.errorCode)?d.errorCode:null,scanState:d?.scanState==='failed_unavailable'?'failed_unavailable':null,freshnessStatus:d?.freshness?.status==='service_unavailable'?'service_unavailable':null,malformedResponse:d?.malformedResponse===true}:null;const error=Error(requestError(r.status,typed));error.status=r.status;if(typed){error.typedState=typed;error.errorCode=typed.errorCode;error.scanState=typed.scanState;}if(r.status===422)error.normalized=d.normalized;throw error;}return d;
}
function studioDisclosureSuffix(d,baseText='',studioMode=true){
 const parts=[];
 const contradictsStudio=msg=>studioMode&&/\b(?:load more|additional catalog pages)\b/i.test(msg);
 const freshMsg=typeof d?.freshness?.shopperMessage==='string'?d.freshness.shopperMessage.trim():'';
 if(freshMsg&&!contradictsStudio(freshMsg)&&!baseText.includes(freshMsg))parts.push(freshMsg);
 if(Array.isArray(d?.limitations)){
  for(const raw of d.limitations){
   const m=String(raw||'').trim();
   if(m&&!contradictsStudio(m)&&!baseText.includes(m)&&!parts.some(p=>p.includes(m)||m.includes(p)))parts.push(m);
  }
 }
 return parts.length?' '+parts.join(' '):'';
}
function searchOutcomeSummary(d,studioMode=true){
 const count=(d?.products||d?.items||[]).length;
 const freshStatus=d?.freshness?.status;
 const anomalous=d?.scanState==='incomplete_anomalous'||d?.malformedResponse===true||d?.scanStalled===true||d?.freshness?.malformedResponse===true||d?.freshness?.scanStalled===true;
 const hasNumericCursor=typeof d?.nextOffset==='number'&&Number.isSafeInteger(d.nextOffset)&&d.nextOffset>=0;
 const paginated=!anomalous&&freshStatus!=='stale'&&freshStatus!=='service_unavailable'&&d?.scanState!=='failed_unavailable'&&d?.scanState!=='exhausted_empty'&&d?.hasMore!==false&&(hasNumericCursor||(d?.scanState==='paginated'&&d?.nextOffset!==null));
 const studioPartial=studioMode&&(d?.scanState==='paginated'||paginated);
 const verifiedExhaustedEmpty=!anomalous&&!paginated&&!(studioMode&&d?.scanState==='paginated')&&freshStatus==='genuine_no_match'&&d?.freshness?.searchExhaustive===true&&(d?.scanState===undefined||d?.scanState==='exhausted_empty');
 if(count>0){
  if(anomalous)return 'Verified product listings are shown, but catalog search ended before completion. ';
  if(studioPartial)return 'Verified product listings are shown. This search didn’t cover the full catalog. ';
  if(paginated)return 'Eligible product listings returned; more catalog pages are available. ';
  return 'Eligible product listings returned. ';
 }
 if(anomalous)return 'Catalog search ended before completion; eligible products may remain unseen. ';
 if(freshStatus==='stale')return 'Catalog snapshot is stale; stale listings are withheld until a fresh sync completes. ';
 if(d?.scanState==='failed_unavailable'||freshStatus==='service_unavailable')return 'Approved Shopify catalog is temporarily unavailable. ';
 if(studioPartial)return 'This search didn’t cover the full catalog; eligible products may remain unseen. ';
 if(paginated)return 'No eligible products matched in this scanned catalog batch; additional catalog pages remain. ';
 if(verifiedExhaustedEmpty)return 'No eligible products matched. ';
 return 'Catalog sync completeness is unverified; zero listings are shown. ';
}
function combinedMessage(d){
 const c=d.capabilities||{};
 const checked=d.mode==='ai'&&typeof d.model==='string'&&d.model.length>0&&d.aiProcessing===true&&d.visionUsed===false&&c.aiScope==='user_input_only'&&c.scope==='single_category_search'&&c.merchantDataSentToModel===false&&c.photo===false&&c.fit===false&&c.delivery===false&&c.softPreferencesApplied===false;
 const prefix=checked?'AI checked your reviewed search constraints. ':'No AI check was confirmed. ';
 const base=prefix+searchOutcomeSummary(d,true)+(d.complete===false?'This is not a complete outfit. ':'')+'Occasion and style are context only, not ranked. Photo, fit, delivery and current stock are not verified. Your preferences are kept.';
 return base+studioDisclosureSuffix(d,base,true);
}
function input(label,type,value){const wrap=el('label',label),n=el('input','',{type});n.value=value||'';wrap.append(n);return{wrap,n};}
function select(label,values){const wrap=el('label',label),n=el('select');values.forEach(([v,t])=>{const o=el('option',t,{value:v});n.append(o);});wrap.append(n);return{wrap,n};}
function check(label){const wrap=el('label'),n=el('input','',{type:'checkbox'});wrap.append(n,document.createTextNode(' '+label));return{wrap,n};}
function card(p){
 const isOwned=p.owned===true,isAffiliate=p.affiliateTracked===true||p.source==='awin';
 const n=el('article','',{class:'catalog-card'});
 const safeImg=safeHttpsUrl(p.image);
 if(safeImg){const img=el('img','',{src:safeImg,alt:p.title||'Product',loading:'lazy',referrerpolicy:'no-referrer'});img.onerror=()=>img.replaceWith(el('p','Image unavailable'));n.append(img);}
 else if(isOwned){n.append(el('p','From My Closet · Owned piece'));}
 n.append(el('h3',p.title),el('p',(p.brand?p.brand+' · ':'')+(p.merchant||'MATCHLATCH')),el('strong',isOwned?'$0.00 (Owned)':new Intl.NumberFormat('en-US',{style:'currency',currency:p.currency||'USD'}).format(p.price)),el('p',(p.size?'Size: '+p.size:'Size not supplied')+(isOwned?' · User-entered closet item':' · Source stock snapshot; confirm current availability')),el('small',isOwned?'Saved in your private Closet Owned list; not a retailer order.':p.private?'Private development inventory · retailer authorization and US eligibility unverified':'Confirm shipping, price and stock with retailer'));
 if(Array.isArray(p.whyThisMatches)&&p.whyThisMatches.length)n.append(el('small',p.whyThisMatches.join(' · '),{class:'catalog-match-reasons'}));
 if(!isOwned){
  const b=el('button','Product details');b.type='button';
  b.onclick=()=>{
   const d=el('dialog','',{class:'catalog-dialog'});
   d.append(el('h2',p.title),el('p',p.description||'Description not supplied.'),el('p','Source snapshot: '+(p.checkedAt?new Date(p.checkedAt).toLocaleString():'Timestamp unavailable')),el('p',isAffiliate?'This is an affiliate link. Availability and shipping must be confirmed with the retailer.':'Direct merchant product link (not an affiliate link). Availability, size and shipping must be confirmed with the retailer.'));
   const safeHref=safeHttpsUrl(p.url);
   const a=document.querySelector('meta[name="matchlatch-usability-beta"][content="purchases-disabled"]')?el('p','Retailer handoffs are disabled during the usability beta.'):safeHref?el('a','Visit retailer',{href:safeHref,target:'_blank',rel:isAffiliate?'sponsored nofollow noopener noreferrer':'noopener noreferrer'}):el('p','Retailer link unavailable.'),close=el('button','Close');
   close.onclick=()=>d.close();d.append(a,close);d.onclose=()=>{d.remove();if(b.isConnected)b.focus();};document.body.append(d);d.showModal();
  };
  n.append(b);
  if(!p.private&&p.saveAllowed!==false&&window.MatchlatchLibrary?.addRetailProduct){
   const shortlist=el('button','Add to shortlist',{type:'button',class:'commerce-secondary'});
   shortlist.onclick=()=>window.MatchlatchLibrary?.addRetailProduct?.(p);
   n.append(shortlist);
  }
 }
 return n;
}
function shoppingIntelligence(host,{q,max,size,priv,status,category,studio}){
 let generation=0;
 const details=el('details','',{class:'commerce-controls'});details.append(el('summary','Shopping intelligence'));
 const external=check('Allow indexed web research when the catalog cannot meet my request'),agree=check('I consent to send this product request for web research'),total=check('Compare totals with known shipping and verified advertised discounts'),first=check('This is my first order with the retailer'),zip=input('Destination ZIP (optional)','text',''),deadline=input('Arrive by (optional)','date','');zip.n.maxLength=5;
 const controls=el('div','',{class:'catalog-controls'});controls.append(zip.wrap,deadline.wrap,total.wrap,first.wrap,external.wrap,agree.wrap);const button=el('button','Compare & research',{type:'button'}),panel=el('div','',{class:'catalog-grid'});details.append(controls,button);host.append(details,panel);
 button.onclick=async()=>{if((studio||external.n.checked)&&!window.MatchlatchLibrary?.isSignedIn?.()){window.MatchlatchLibrary?.requireAccount?.(()=>button.click());status.textContent='Sign in to use web research.';return;}if(external.n.checked&&!agree.n.checked){status.textContent='Choose web-research consent first.';agree.n.focus();return;}const requestGeneration=++generation,requestUserId=window.MatchlatchLibrary?.getUserId?.()||null,requestAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();const isCurrentIntel=()=>requestGeneration===generation&&(window.MatchlatchLibrary?.getUserId?.()||null)===requestUserId&&window.MatchlatchLibrary?.getAuthSwitch?.()===requestAuthSwitch;button.disabled=true;panel.replaceChildren();status.textContent='Checking catalog evidence and supported shopping constraints…';try{const d=await api('/api/commerce',{query:q.n.value,max:Number(max.n.value),size:size.n.value,slot:studio?'':category.n.value,country:'US',zip:zip.n.value,needBy:deadline.n.value,compareTotal:total.n.checked,firstOrder:first.n.checked,allowExternal:external.n.checked,consent:agree.n.checked,private:priv.n.checked},isCurrentIntel);if(!isCurrentIntel())return;const holdNote=d.researchCode==='ACCOUNTING_NOT_CLEARED'?' · External AI research held (deterministic catalog only)':'';const limitsNote=Array.isArray(d.limitations)&&d.limitations.length?' · '+d.limitations.join(' '):'';status.textContent=d.recommendations.length+' eligible offers · '+d.research.length+' research references · '+d.researchStatus+holdNote+(d.criteria.needBy?' · Deadline: '+d.criteria.needBy:'')+limitsNote;
 for(const row of d.catalog){const p=row.product,info=row.intelligence,n=el('article','',{class:'catalog-card'});n.append(el('h3',p.fields.title?.value||'Catalog product'),el('p',p.retailer.name+(p.sponsored?' · Sponsored':'')),el('p',info.eligible?'Meets evidenced shopping constraints':'Not a verified shopping match'),el('strong',info.advertisedPrice!==null?'Advertised $'+Number(info.advertisedPrice).toFixed(2):'Price unknown'),el('p',info.estimatedTotal!==null?'Estimated total $'+info.estimatedTotal.toFixed(2)+'; tax excluded':'Destination shipping / total unknown'),el('small',info.reasons.join(' ')||'Stock is a source snapshot, not guaranteed live availability.'));const safeProdUrl=safeHttpsUrl(p.fields.productURL?.value);if(safeProdUrl)n.append(el('a','View source',{href:safeProdUrl,target:'_blank',rel:'noopener noreferrer'}));panel.append(n);}
 for(const p of d.research){const n=el('article','',{class:'catalog-card'});n.append(el('h3',p.fields.title?.value||'Retailer reference'),el('p','Unverified research link · '+p.retailer.name),el('p','Price, size-specific stock, shipping, promotions and publication permission are unverified.'));const safeResUrl=safeHttpsUrl(p.fields.productURL?.value);if(safeResUrl)n.append(el('a','Inspect retailer source',{href:safeResUrl,target:'_blank',rel:'noopener noreferrer'}));panel.append(n);}if(!d.catalog.length&&!d.research.length)panel.append(el('p','No evidenced matches. Adjust your constraints or inspect an authorized retailer directly.'));panel.append(el('small',d.note));}catch(e){if(isCurrentIntel())status.textContent=e.message;}finally{if(requestGeneration===generation)button.disabled=false;}};
 return {clear:()=>{generation++;button.disabled=false;panel.replaceChildren();}};
}
function mount(host,studio){if(!host)return;
host.classList.add('catalog-panel');host.append(el('h2','What are you dressing for?'),el('p','An outfit for your style, your plans, and your budget.'));
const form=el('form','',{class:'catalog-controls studio-outfit-controls'}),occasion=select('Occasion — required',[['','Choose an occasion'],...['Everyday','Work','Dinner','Special event'].map(v=>[v,v])]),style=select('Style — required',[['','Choose your style'],...['Casual','Business casual','Dressy','Help me choose'].map(v=>[v,v])]),q={wrap:el('label','Anything else? — optional'),n:el('textarea','',{placeholder:'e.g., Black sneakers, relaxed fit, nothing too formal.'})},max=input('Maximum merchandise spend (USD) — required','number','200'),category=select('Garment to browse',[['','Auto from notes'],...['hat','scarf','jacket','shirt','watch','belt','pants','socks','shoes'].map(v=>[v,v])]),size=input('Exact size (optional)','text',''),priv=check('Authorized private development catalog'),consent=check('I agree to use this request for styling'),personal=check('Use my saved style preferences'),includeOwned=check('Include My Closet Owned ($0) items'),photo=check('Use my uploaded photo for this request');
q.wrap.append(q.n);q.n.maxLength=350;max.n.min='1';max.n.max='10000';max.n.step='0.01';max.n.inputMode='decimal';max.n.required=occasion.n.required=style.n.required=true;
const preferences=el('details','',{class:'studio-more-preferences'}),preferenceFields=el('div','',{class:'catalog-controls'});preferences.append(el('summary','More preferences'),preferenceFields);
// Move existing controls, preserving IDs, values, listeners, and privacy protections.
for(const id of ['sizeAudience','topSystem','topSize','bottomSystem','bottomSize','waist','inseam','dressSystem','dressSize','suitJacketSystem','suitJacketSize','suitChest','suitJacketLength','suitSleeve','suitPantSystem','suitPantSize','suitPantWaist','suitPantInseam','shoeSystem','shoeSize','shoeWidth','hatSystem','hatSize','beltSystem','beltSize','gloveSize','ringSystem','ringSize','fit','climate','aesthetic','palette','coordination']){const field=document.getElementById(id)?.closest('label');if(field)preferenceFields.append(field);}
preferenceFields.append(size.wrap,category.wrap,personal.wrap,includeOwned.wrap,priv.wrap);priv.wrap.hidden=true;
for(const selector of ['#studio-photo-sources','#photo','#camera-fallback','#preview-box','.studio-photo-edit','#studio .privacy']){const node=document.querySelector(selector);if(node)preferences.append(node);}
preferences.append(photo.wrap);photo.wrap.classList.add('studio-photo-consent');const photoNote=el('small','Photo styling is unavailable right now. You can describe what you need instead.',{class:'studio-photo-note'});preferences.append(photoNote);photo.n.disabled=true;function updatePhotoAvailability(){const supported=false; // Combined Studio supports user inputs only, independently of legacy AI readiness.
photo.n.disabled=!supported;if(!supported)photo.n.checked=false;photoNote.hidden=supported;for(const selector of ['#studio-photo-sources','#photo','#camera-fallback','#preview-box','.studio-photo-edit']){const node=preferences.querySelector(selector);if(node)node.hidden=!supported;}return supported;}
form.append(occasion.wrap,style.wrap,max.wrap,el('small','Total merchandise budget for the whole outfit. Taxes and shipping are additional and may be unknown.',{class:'studio-budget-note'}),q.wrap,preferences,consent.wrap);
const search=el('button','Find my outfit',{type:'submit'});form.append(search);
const browse=el('button','Search products in Store',{type:'button',class:'commerce-secondary'});form.append(browse);
browse.onclick=()=>{try{const p=window.MatchlatchStyleProfile?.get?.()||{},d=window.MatchlatchStudioDiscovery.handoff({occasion:occasion.n.value,style:style.n.value,notes:q.n.value,slot:category.n.value,max:Number(max.n.value),size:size.n.value,profile:p});window.dispatchEvent(new CustomEvent('matchlatch:retailer-search',{detail:d}));}catch(e){status.textContent=e.message;preferences.open=true;}};
function request(){const values=window.MatchlatchStyleProfile?.get?.()||{};return {query:buildOutfitQuery(occasion.n.value,style.n.value,q.n.value),max:Number(max.n.value),size:size.n.value,private:priv.n.checked,personalize:personal.n.checked,includeOwned:includeOwned.n.checked===true,preferences:Object.fromEntries(['topSize','bottomSize','shoeSize','fit','climate','aesthetic','palette','coordination'].map(k=>[k,values[k]||''])),consent:true};}
const status=el('p','Checking outfit availability…',{role:'status','aria-live':'polite'}),results=el('div','',{class:'catalog-grid'}),more=el('button','Load more',{type:'button'}),save=el('button','Save this outfit',{type:'button'});more.hidden=save.hidden=save.disabled=true;host.append(form);let offset=0,busy=false,localLook=null,localLookOwnerId=null,localLookAuthSwitch=null,localLookTicket=null,localLookVerify=null,submittedRequest=null,activeController=null,buildBtnRef=null;
let generation=0;
// Account/capability freshness is independent of edits that revoke search/save authority.
let capabilityRevision=0;
let slotBreakdown=null;
const abortActive=()=>{if(activeController){try{activeController.abort();}catch{}activeController=null;}};
const nextController=()=>{abortActive();activeController=typeof AbortController==='function'?new AbortController():null;return activeController;};
const formSnapshot=()=>JSON.stringify({occasion:occasion.n.value,style:style.n.value,max:max.n.value,q:q.n.value,size:size.n.value,category:category.n.value,priv:priv.n.checked===true,personal:personal.n.checked===true,includeOwned:includeOwned.n.checked===true,consent:consent.n.checked===true});
function invalidateCombined(){generation++;abortActive();busy=false;form.setAttribute('aria-busy','false');search.disabled=Boolean(studio&&!capabilities.catalogAvailable&&!capabilities.staff);search.textContent=search.disabled?'Outfit generation unavailable':'Find my outfit';if(buildBtnRef){buildBtnRef.disabled=false;buildBtnRef.textContent='Build catalog outfit';}localLook=null;localLookOwnerId=null;localLookAuthSwitch=null;localLookTicket=null;localLookVerify=null;submittedRequest=null;save.hidden=true;save.disabled=true;results.replaceChildren();if(slotBreakdown)slotBreakdown.replaceChildren();}
if(studio){
 const builder=el('section','',{class:'studio-full-outfit-builder','aria-label':'Multi-category catalog outfit builder'});
 builder.append(el('h3','Build a multi-piece outfit from approved catalog & My Closet'),el('p','Deterministic catalog mode — choose separately whether to apply your Feel You preferences and whether to include $0 Owned pieces across the 9 outfit slots. Zero OpenAI calls while AI accounting is held.'));
 const outfitPrompt=input('Outfit request (9-slot catalog builder)','text','Complete outfit for work under $250');outfitPrompt.n.maxLength=350;
 const outfitBudget=input('Total outfit merchandise cap (USD)','number','250');outfitBudget.n.min='1';outfitBudget.n.max='10000';outfitBudget.n.step='0.01';
 const useFeelYou=check('Apply my saved Feel You style preferences');useFeelYou.n.checked=true;
 const useOwned=check('Include My Closet Owned ($0) items');useOwned.n.checked=true;
 const outfitConsent=check('I agree to use my request and any selected preferences or Owned items for deterministic catalog outfit building');
 const buildBtn=el('button','Build catalog outfit',{type:'button',class:'commerce-secondary'});
 buildBtnRef=buildBtn;
 slotBreakdown=el('div','',{class:'studio-slot-breakdown'});
 builder.append(outfitPrompt.wrap,outfitBudget.wrap,useFeelYou.wrap,useOwned.wrap,outfitConsent.wrap,buildBtn,slotBreakdown);
 host.append(builder);
 const builderSnapshot=()=>JSON.stringify({prompt:outfitPrompt.n.value,budget:outfitBudget.n.value,personalize:useFeelYou.n.checked===true,includeOwned:useOwned.n.checked===true,consent:outfitConsent.n.checked===true});
 for(const ctrl of [outfitPrompt.n,outfitBudget.n,useFeelYou.n,useOwned.n,outfitConsent.n]){ctrl.addEventListener('input',invalidateCombined);ctrl.addEventListener('change',invalidateCombined);}
 buildBtn.onclick=async()=>{
  if(busy)return;
  if(!window.MatchlatchLibrary?.isSignedIn?.()){window.MatchlatchLibrary?.requireAccount?.(()=>{});status.textContent='Sign in to build or save a catalog outfit.';return;}
  if(!outfitConsent.n.checked){status.textContent='Please consent to build a deterministic catalog outfit.';outfitConsent.n.focus();return;}
  const runUserId=window.MatchlatchLibrary?.getUserId?.()||null,runAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();
  if(typeof runUserId!=='string'||!runUserId||typeof runAuthSwitch!=='number'){status.textContent='Sign in to build or save a catalog outfit.';return;}
  const maxUsd=Number(outfitBudget.n.value);
  if(!Number.isFinite(maxUsd)||maxUsd<1||maxUsd>10000){status.textContent='Enter an outfit budget between $1 and $10,000.';outfitBudget.n.focus();return;}
  const ticket=++generation,startSnapshot=builderSnapshot(),verifyBuilderSnap=()=>outfitConsent.n.checked===true&&builderSnapshot()===startSnapshot;
  const isCurrentOutfitRun=()=>ticket===generation&&(window.MatchlatchLibrary?.getUserId?.()||null)===runUserId&&window.MatchlatchLibrary?.getAuthSwitch?.()===runAuthSwitch&&verifyBuilderSnap();
  const ctrl=nextController();
  busy=true;buildBtn.disabled=true;buildBtn.textContent='Building deterministic catalog outfit…';save.hidden=true;save.disabled=true;localLook=null;localLookOwnerId=null;localLookAuthSwitch=null;localLookTicket=null;localLookVerify=null;submittedRequest=null;results.replaceChildren();slotBreakdown.replaceChildren();
  try{
   const applyProfile=useFeelYou.n.checked===true,applyOwned=useOwned.n.checked===true;
   const storedV12=applyProfile?window.MatchlatchStyleProfileV12?.store?.read?.(runUserId):null;
   const reqBody={query:outfitPrompt.n.value.trim()||'Complete outfit for everyday',max:maxUsd,personalize:applyProfile,includeOwned:applyOwned,consent:true,ai:false,...(applyProfile&&storedV12?.ownerId===runUserId?{styleProfileV12:storedV12}:{})};
   submittedRequest=reqBody;
   const d=await api('/api/style',reqBody,isCurrentOutfitRun,ctrl?.signal);
   if(!isCurrentOutfitRun())return;
   localLook=d;localLookOwnerId=runUserId;localLookAuthSwitch=runAuthSwitch;localLookTicket=ticket;localLookVerify=verifyBuilderSnap;
   (d.products||[]).forEach(p=>results.append(card(p)));
   if(Array.isArray(d.outfitSlots)){
    for(const slotEntry of d.outfitSlots){
     const label=slotEntry.product?(slotEntry.product.owned?slotEntry.slot+': '+slotEntry.product.title+' (My Closet · $0)':slotEntry.slot+': '+slotEntry.product.title+' ($'+Number(slotEntry.product.price||0).toFixed(2)+')'):slotEntry.slot+': Missing / no eligible match';
     slotBreakdown.append(el('p',label,{class:'studio-slot-row'}));
    }
   }
   const disclosureText=studioDisclosureSuffix(d).trim();
   if(disclosureText)slotBreakdown.append(el('small',disclosureText,{class:'studio-freshness-disclosure'}));
   const baseStatus='Deterministic catalog outfit (no AI model used): '+(d.message||'Completed.')+(d.total!==null&&d.total!==undefined?' New merchandise total: $'+Number(d.total).toFixed(2)+(applyOwned?'; owned items $0':'; My Closet Owned items excluded')+'; taxes and shipping excluded.':'');
   status.textContent=baseStatus+studioDisclosureSuffix(d,baseStatus);
   const canSave=Boolean(d.products?.length);
   save.hidden=!canSave;save.disabled=!canSave;
  }catch(e){
   if(isCurrentOutfitRun())status.textContent=e.message;
  }finally{
   if(activeController===ctrl)activeController=null;
   if(ticket===generation){busy=false;buildBtn.disabled=false;buildBtn.textContent='Build catalog outfit';}
  }
 };
}
// SEC-06: Place status, results, pagination, and save directly below the builder so mobile 390px users see outputs immediately below controls.
host.append(status,results,more);if(studio)host.append(save);
const projects=document.getElementById('studio-workspace');if(projects){const archive=el('details','',{class:'studio-projects-details'});archive.append(el('summary','Saved looks and other styling tools'),projects);host.append(archive);}
const refresh=async()=>{const revision=++capabilityRevision,refreshUserId=window.MatchlatchLibrary?.getUserId?.()||null,refreshAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();const isCurrentRefresh=()=>revision===capabilityRevision&&(window.MatchlatchLibrary?.getUserId?.()||null)===refreshUserId&&window.MatchlatchLibrary?.getAuthSwitch?.()===refreshAuthSwitch;try{const fresh=await api('/api/catalog?mode=capabilities',undefined,isCurrentRefresh);if(!isCurrentRefresh())return;capabilities=fresh;window.dispatchEvent(new CustomEvent('matchlatch:studio-capabilities',{detail:{userInputAIConfigured:fresh.userInputAIConfigured===true}}));search.disabled=studio&&!fresh.catalogAvailable&&!fresh.staff;if(search.disabled)search.textContent="Outfit generation unavailable";else search.textContent="Find my outfit";updatePhotoAvailability();if(studio&&fresh.studioDemoAvailable&&!host.querySelector('[data-discovery-demo]'))host.append(el('a','Try fictional products in the Preview demo',{href:'/studio-discovery-demo.html','data-discovery-demo':'true',class:'studio-demo-link'}));priv.wrap.hidden=!capabilities.staff;if(!capabilities.staff)priv.n.checked=false;status.textContent=(capabilities.catalogAvailable?'Search can check eligible products for your supported request. Fit, delivery and current stock may be unknown.':fresh.catalogStatus==='stale'?'Approved Shopify catalog snapshot is stale (older than 26 hours); stale products are withheld from Studio until a fresh sync completes.':fresh.catalogStatus==='stalled_incomplete'?'Approved Shopify catalog scan ended before completion; eligible products may remain unseen.':fresh.catalogStatus==='partial_unexhausted'?'Approved Shopify catalog availability check covered a partial slice; retry to verify full coverage.':fresh.catalogStatus==='service_unavailable'?'Approved Shopify catalog is temporarily unavailable. Your preferences stay here; try again shortly.':'No products are currently eligible for Studio search. Your preferences stay here. You can open a separate Store search; it requires verified owner sign-in and does not receive these preferences.')+(capabilities.studioDemoAvailable?' The demo uses fictional products.':'')+(capabilities.aiConfigured&&!capabilities.aiConnectionVerified?' AI styling has not been verified; available catalog search does not establish that AI is working.':'');}catch{if(!isCurrentRefresh())return;capabilities={staff:false,aiReady:false,catalogAvailable:false};window.dispatchEvent(new CustomEvent('matchlatch:studio-capabilities',{detail:{userInputAIConfigured:false}}));updatePhotoAvailability();priv.wrap.hidden=true;priv.n.checked=false;status.textContent='We couldn’t check product availability. Your preferences stay here; try again later.';}};const resetForAuth=()=>{capabilityRevision++;invalidateCombined();intel.clear();more.hidden=true;priv.n.checked=false;void refresh();};void refresh();window.addEventListener('matchlatch:auth-transition',resetForAuth);window.addEventListener('matchlatch:auth-user',resetForAuth);window.addEventListener('matchlatch:auth-ready',refresh);
async function run(useAI=false,append=false,studioRequest,authorization={}){if(busy)return;if(!form.reportValidity())return;if(studio&&!window.MatchlatchLibrary?.requireAccount){status.textContent='Account tools are still loading. Please try again in a moment.';if(studioRequest)throw Error(status.textContent);return;}if(studio&&!window.MatchlatchLibrary?.isSignedIn?.()){window.MatchlatchLibrary?.requireAccount?.(()=>{});status.textContent='Sign in to build or save a look, then review your request again.';if(studioRequest)throw Error(status.textContent);return;}if(studio&&!consent.n.checked){status.textContent='Please agree to use this request for styling.';consent.n.focus();return;}const runUserId=window.MatchlatchLibrary?.getUserId?.()||null,runAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();if(studio&&(typeof runUserId!=='string'||!runUserId||typeof runAuthSwitch!=='number')){status.textContent='Sign in to build or save a look, then review your request again.';if(studioRequest)throw Error(status.textContent);return;}const ticket=++generation,startFormSnap=studio&&!studioRequest?formSnapshot():null,verifyRunSnap=()=>!studio||Boolean(studioRequest)||(consent.n.checked===true&&formSnapshot()===startFormSnap);const isCurrentRun=()=>ticket===generation&&(window.MatchlatchLibrary?.getUserId?.()||null)===runUserId&&window.MatchlatchLibrary?.getAuthSwitch?.()===runAuthSwitch&&verifyRunSnap();const ctrl=nextController();busy=true;search.disabled=true;search.textContent='Finding your outfit…';form.setAttribute('aria-busy','true');save.hidden=true;save.disabled=true;localLook=null;localLookOwnerId=null;localLookAuthSwitch=null;localLookTicket=null;localLookVerify=null;submittedRequest=null;results.replaceChildren();if(slotBreakdown)slotBreakdown.replaceChildren();status.textContent='Finding products for your outfit…';try{let d;if(studio){if(photo.n.checked&&(!useAI||!updatePhotoAvailability()))photo.n.checked=false;if(useAI&&photo.n.checked&&!window.MatchlatchStudioPhoto?.getImage?.()){status.textContent='Choose a photo in More preferences, or turn off photo use.';preferences.open=true;photo.n.focus();return;}submittedRequest=studioRequest?{studioRequest,personalize:false,consent:true}:request();d=await api('/api/style',{...submittedRequest,ai:useAI,...(studioRequest&&useAI?{betaCode:authorization.betaCode}:{}),...(useAI&&photo.n.checked?{image:window.MatchlatchStudioPhoto?.getImage?.()}:{} )},isCurrentRun,ctrl?.signal);if(!isCurrentRun())return;localLook=d;localLookOwnerId=runUserId;localLookAuthSwitch=runAuthSwitch;localLookTicket=ticket;localLookVerify=verifyRunSnap;last={host,q,photo,consent};}else{if(!append)offset=0;const params=new URLSearchParams({q:q.n.value,max:max.n.value,slot:category.n.value,size:size.n.value,brand:'',sort:'relevance',private:priv.n.checked?'1':'0',offset:String(offset)});d=await api('/api/catalog?'+params,undefined,isCurrentRun,ctrl?.signal);if(!isCurrentRun())return;offset=d.nextOffset;more.hidden=!d.hasMore;}if(!isCurrentRun())return;if(!append)results.replaceChildren();(d.products||d.items||[]).forEach(p=>results.append(card(p)));const itemCount=(d.products||d.items||[]).length;const anomalous=d?.scanState==='incomplete_anomalous'||d?.malformedResponse===true||d?.scanStalled===true||d?.freshness?.malformedResponse===true||d?.freshness?.scanStalled===true;const genuineEmpty=!itemCount&&(d?.noMatchReason==='no_eligible_catalog_matches'||d?.scanState==='exhausted_empty')&&d?.freshness?.status==='genuine_no_match'&&!anomalous;const rawOutcome=studio&&d?.scanState==='paginated'?searchOutcomeSummary(d,true).trim():(d.message||searchOutcomeSummary(d,studio).trim());const baseRunStatus=(!itemCount?(genuineEmpty?(capabilities.catalogAvailable?'No eligible products match this request. Your preferences are kept. Review them before choosing whether to change anything.':'No products are currently eligible for Studio search. Your preferences are kept. Store is a separate search for the verified owner; these preferences are not transferred.')+(d.aiSkipped==='no_eligible_catalog'?' No outfit was generated.':''):rawOutcome):rawOutcome)+(itemCount&&d.total!==null&&d.total!==undefined?' Merchandise total: $'+d.total.toFixed(2)+'; taxes and shipping not included.':'');status.textContent=studioRequest?combinedMessage(d):baseRunStatus+studioDisclosureSuffix(d,baseRunStatus,studio);const canSave=Boolean(studio&&d.products?.length);save.hidden=!canSave;save.disabled=!canSave;return {message:status.textContent,normalized:d.normalized};}catch(e){if(!isCurrentRun())return;if(!append)results.replaceChildren();status.textContent=e instanceof TypeError?'We couldn’t connect. Please check your connection and try again.':e.message;more.hidden=true;if(studioRequest)throw e;}finally{if(activeController===ctrl)activeController=null;if(ticket===generation){busy=false;search.disabled=studio&&!capabilities.catalogAvailable&&!capabilities.staff;search.textContent=search.disabled?'Outfit generation unavailable':'Find my outfit';form.setAttribute('aria-busy','false');}}}
form.onsubmit=e=>{e.preventDefault();void run(false);};more.onclick=()=>run(false,true);save.onclick=async()=>{if(save.disabled||save.hidden)return;const currentUserId=window.MatchlatchLibrary?.getUserId?.(),currentAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();if(!localLook?.products?.length||!window.MatchlatchLibrary?.isSignedIn?.()||typeof currentUserId!=='string'||!currentUserId||typeof currentAuthSwitch!=='number'||localLookOwnerId!==currentUserId||localLookAuthSwitch!==currentAuthSwitch||localLookTicket!==generation||typeof localLookVerify!=='function'||!localLookVerify()){save.disabled=true;save.hidden=true;return;}const ticket=generation,verifySaveSnap=localLookVerify,isCurrentSave=()=>ticket===generation&&window.MatchlatchLibrary?.getUserId?.()===currentUserId&&window.MatchlatchLibrary?.getAuthSwitch?.()===currentAuthSwitch&&verifySaveSnap();const saveCtrl=nextController();save.disabled=true;try{const d=await api('/api/style',{...submittedRequest,ai:false,save:true,ids:localLook.products.map(p=>p.id)},isCurrentSave,saveCtrl?.signal);if(!isCurrentSave())return;const receiptValid=Boolean(d&&typeof d.savedId==='string'&&d.savedId.trim()&&d.savedLook&&typeof d.savedLook==='object'&&d.savedLook.id===d.savedId&&Array.isArray(d.savedLook.pieces)&&typeof d.savedUserId==='string'&&d.savedUserId===currentUserId);if(!receiptValid){status.textContent='Save confirmation was incomplete. Check My Closet before retrying.';return;}const localSaved=window.MatchlatchLibrary?.recordSavedLook?.(d.savedLook,d.savedUserId,currentAuthSwitch)===true;status.textContent=localSaved?'Look saved to your private Closet.':'Look saved to your sanitized account snapshot, but device-local details could not be confirmed.';window.MatchlatchCloud?.retry?.();}catch(e){if(isCurrentSave())status.textContent=([400,401,403,409,413,422,429].includes(e?.status)?'This outfit was not saved. ':'Save could not be confirmed; check My Closet before retrying. ')+e.message;}finally{if(activeController===saveCtrl)activeController=null;if(isCurrentSave()&&localLook?.products?.length)save.disabled=false;}};
const intel=shoppingIntelligence(preferences,{q,max,size,priv,status,category,studio});
if(studio){
 form.addEventListener('input',invalidateCombined);form.addEventListener('change',invalidateCombined);
 for(const ctrl of [occasion.n,style.n,max.n,q.n,size.n,category.n,priv.n,personal.n,includeOwned.n,consent.n]){ctrl.addEventListener('input',invalidateCombined);ctrl.addEventListener('change',invalidateCombined);}
 window.MatchlatchCatalogStyle={getCapabilities:()=>({userInputAIConfigured:capabilities.userInputAIConfigured===true}),submitCombined:(input,authorization={})=>{
  window.MatchlatchStudioRequest.studioSearchInput(input);
  if(busy)throw Error('Your search is already running.');
  if(!window.MatchlatchLibrary?.isSignedIn?.())throw Error('Sign in to build or save a look, then review your request again.');
  if(!capabilities.catalogAvailable&&!capabilities.staff)throw Error('No products are currently eligible for this request. Your preferences are kept.');
  if(input.photoContext)throw Error('Photo interpretation is unavailable. Describe the product instead.');
  if(typeof authorization.ai!=='boolean')throw Error('Choose AI checking or catalog-only search explicitly.');
  if(authorization.consent!==true)throw Error('Explicit consent is required.');
  if(authorization.ai&&capabilities.userInputAIConfigured!==true)throw Error('User-input AI checking is not configured here. Catalog-only search is a separate choice.');
  if(authorization.ai&&(typeof authorization.betaCode!=='string'||!authorization.betaCode.length||authorization.betaCode.length>256))throw Error('Enter your existing private-beta code before AI checking.');
  const {prompt,manualPreferences,savedDefaults,confirmedResolutions}=JSON.parse(JSON.stringify(input));
  return run(authorization.ai,false,{prompt,manualPreferences,savedDefaults,confirmedResolutions},authorization);
 },fromPhoto:()=>{photo.n.checked=updatePhotoAvailability();preferences.open=true;window.MatchlatchStudioFlow?.open('home');host.scrollIntoView({behavior:'smooth'});status.textContent=photo.n.checked?'Choose your occasion, style and budget, then Find my outfit.':'Photo styling is unavailable right now. Describe your preferences in Anything else instead.';q.n.focus();}};
}
}
mount(document.getElementById('catalog-studio'),true);
})();
