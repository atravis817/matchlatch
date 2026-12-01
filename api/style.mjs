import {paidAIUnavailable} from '../lib/ai-accounting-gate.mjs';
import {acceptsCode} from '../lib/research-route.mjs';
import studioRequest from '../studio-request.js';
import checkoutModel from '../checkout-model.js';
import {validateSaveSelection} from '../lib/style-save-selection.mjs';
import {STUDIO_PERMISSIONS} from '../lib/shopify-discovery.mjs';
import {allowRequestDurable} from '../lib/request-limits.mjs';
import {json,session,staffAccess,retrieveCatalog,database,clean,SLOTS} from '../lib/catalog-server.mjs';
import {intentFromText,constrainIntent,rankCandidates,groundedLook,modelJSON,catalogEmptyMessage} from '../lib/styling-engine.mjs';
import {rpc} from '../scripts/awin-bulk.mjs';
import {normalizeQuery,TAXONOMY,colorEvidence} from '../lib/fashion-taxonomy.mjs';
import {makePriceBound,tighterPriceBound,budgetToMinorUnits} from '../lib/unified-search-contract.mjs';
import {internalShopifySearch,buildShopperSafeFreshness,shopifyCatalogUnavailablePayload,extractModifierTokens,extractSlotScopedModifiers} from '../lib/shopify-internal-catalog.mjs';
import {ownedCandidates} from '../lib/shopify-owned-candidates.mjs';
import {compileStyleTaskContext,filterAndRankByStyleProfile,checkAssembledOutfitAgainstHardConstraints,buildGroundedExplainability} from '../lib/style-profile-context.mjs';
function applyOutfitBudgetCeiling(intent,outfitBudget){
 const obCents=budgetToMinorUnits(outfitBudget);
 if(obCents===null)return;
 const currentExclusive=Boolean(intent.budgetExclusive&&!intent.outfit);
 const currentBound=makePriceBound(Number.isSafeInteger(intent.budgetCents)?intent.budgetCents:budgetToMinorUnits(intent.budget),currentExclusive);
 const tight=tighterPriceBound(currentBound,makePriceBound(obCents,false));
 if(tight){
  intent.budget=tight.limitCents/100;
  intent.budgetCents=tight.limitCents;
  intent.budgetExclusive=tight.exclusive;
  intent.effectiveMaxCents=tight.effectiveInclusiveCents;
 }
}
export async function POST(request){
 let usageId=null,usage={input_tokens:0,output_tokens:0},meterAttempted=false,usageKnown=false;
 const meter=async(outcome)=>{if(usageId&&!meterAttempted){meterAttempted=true;const res=await rpc('matchlatch_ai_meter',{p_id:usageId,p_input:usage.input_tokens,p_output:usage.output_tokens,p_outcome:usageKnown?outcome:'failed_usage_unknown'},{retries:0});const row=Array.isArray(res)?res[0]:res;if(!row||typeof row!=='object'||Array.isArray(row)||row?.settled!==true)throw Error('AI usage settlement not confirmed');}};
 const recordUsage=value=>{usage.input_tokens+=value.input_tokens;usage.output_tokens+=value.output_tokens;usageKnown=true;};
 try{
  if(process.env.VERCEL_ENV!=='preview')return json({error:'Styling is available in Preview only.'},503);
  if(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Cross-origin request denied.'},403);
  let account;try{account=await session(request);}catch(err){if(err?.code==='CUSTOMER_TARGET_DENIED')return json({error:'Styling is temporarily unavailable.'},503);throw err;}if(!account||typeof account.user?.id!=='string'||!account.user.id.trim())return json({error:'Sign in to personalize or save a look.'},401);
  // SEC-09: Mandatory fail-closed durable rate limit bound strictly to verified project-bound principal (zero Studio IP fallback).
  const rl=await allowRequestDurable(request,'style',20,{principalId:account.user.id,requirePrincipal:true,failClosed:true});if(!rl.allowed)return json({error:rl.status===429?'Too many styling requests. Retry shortly.':'Rate-limit protection is temporarily unavailable.',code:rl.reason},rl.status);
  const raw=await request.text();if(raw.length>2250000)return json({error:'Request too large.'},413);
  let input;try{input=JSON.parse(raw);}catch{return json({error:'Invalid request.'},400);}
  if(!input||typeof input!=='object'||Array.isArray(input))return json({error:'Invalid request.'},400);
  if(input.personalize!==undefined&&typeof input.personalize!=='boolean')return json({error:'Choose whether to use your style preferences explicitly.'},400);
  if(input.includeOwned!==undefined&&typeof input.includeOwned!=='boolean')return json({error:'Choose whether to include My Closet Owned items explicitly.'},400);
  const rawPrompt=clean(input.studioRequest?.prompt??input.query,500);
  let normalized=null;
  if(input.studioRequest!==undefined){try{const resolved=studioRequest.studioSearchInput(input.studioRequest);normalized=resolved.normalized;input={...input,query:resolved.query,max:resolved.max,size:resolved.size,sizeSystem:resolved.sizeSystem||input.sizeSystem,preferences:{}};}catch(e){return json({error:e.message,normalized:e.normalized},422);}}
  if(input.source==='shopify'||input.provider==='shopify_catalog'||input.source==='fixture'||input.provider==='fixture'||input.demo===true)return json({error:STUDIO_PERMISSIONS.reason,permissionStatus:STUDIO_PERMISSIONS,model:null,aiSkipped:'permission_unverified'},403);
  if(input.consent!==true)return json({error:'Choose whether to use your style preferences for this request.'},400);
  if(input.ai===true){const hold=paidAIUnavailable();return json({error:hold.message,code:hold.code,aiSkipped:'accounting_unavailable',aiProcessing:false,model:null},hold.status);}

  const privateInventory=input.private===true;if(privateInventory&&!await staffAccess(account))return json({error:'Staff access required.'},403);
  let profile={};
  let canonicalStyleProfile=input.styleProfileV12&&typeof input.styleProfileV12==='object'?input.styleProfileV12:null;
  if(input.personalize===true&&!normalized){
   const rows=await database('matchlatch_records?select=payload&kind=eq.profile&record_id=eq.preferences&is_deleted=eq.false&user_id=eq.'+encodeURIComponent(account.user.id),{token:account.token});
   const saved=rows[0]?.payload||{};for(const key of ['aesthetic','palette','fit','occasion','climate','budget','notes','topSize','bottomSize','shoeSize','preferredBrands'])profile[key]=clean(saved[key],key==='notes'?210:80);
   if(!canonicalStyleProfile&&saved.styleProfileV12&&typeof saved.styleProfileV12==='object')canonicalStyleProfile=saved.styleProfileV12;
  }
  if(canonicalStyleProfile&&canonicalStyleProfile.ownerId!==account.user.id)return json({error:"Profile owner does not match current account."},403);
  if(input.preferences&&typeof input.preferences==='object'&&!Array.isArray(input.preferences)){for(const key of ['topSize','bottomSize','shoeSize','fit','climate','aesthetic','palette','coordination'])if(typeof input.preferences[key]==='string')profile[key]=clean(input.preferences[key],80);}
  // These are request constraints, not persistent profile updates.
  if(input.max!==undefined){const n=Number(input.max);if(!Number.isFinite(n)||n<1||n>10000)return json({error:'Invalid budget.'},400);profile.budget=n;}
  if(input.size)profile.size=clean(input.size,40);
  let inputSizeSystem='';
  if(input.sizeSystem!==undefined&&input.sizeSystem!==null){
   if(typeof input.sizeSystem!=='string'||input.sizeSystem.length>40||/[\u0000-\u001f\u007f]/.test(input.sizeSystem)||(input.sizeSystem&&!input.sizeSystem.trim()))return json({error:'Choose a valid exact sizing-system label.'},400);
   inputSizeSystem=input.sizeSystem.trim();
   if(inputSizeSystem&&!/^[a-z][a-z0-9 .-]{0,39}$/i.test(inputSizeSystem))return json({error:'Choose a valid exact sizing-system label.'},400);
  }
  let inputColor='';
  if(input.color!==undefined&&input.color!==null){
   if(typeof input.color!=='string'||input.color.length>40||/[\u0000-\u001f\u007f]/.test(input.color)||(input.color&&!input.color.trim()))return json({error:'Choose one supported solid color.'},400);
   inputColor=input.color.trim().toLowerCase().replace(/grey/g,'gray');
   if(inputColor&&(!/^[a-z]+$/i.test(inputColor)||!colorEvidence(inputColor).exactSolid))return json({error:'Choose one supported solid color.'},400);
  }
  const query=clean(input.query,500);let intent;try{intent=intentFromText(query,profile);}catch(e){return json({error:e.message},400);}
  if(normalized&&Number.isSafeInteger(normalized.effectiveConstraints?.maxCents)){
   const nb=makePriceBound(normalized.effectiveConstraints.maxCents,Boolean(normalized.effectiveConstraints.maxExclusive));
   if(nb){
    intent.budget=nb.limitCents/100;
    intent.budgetCents=nb.limitCents;
    intent.budgetExclusive=nb.exclusive;
    intent.effectiveMaxCents=nb.effectiveInclusiveCents;
   }
  }
  const compiledStyleContext=canonicalStyleProfile?compileStyleTaskContext(canonicalStyleProfile,{consent:input.consent===true,sessionConstraints:{query,max:input.max!==undefined?Number(input.max):null,size:input.size?clean(input.size,40):'',explicitSessionFit:typeof input.preferences?.fit==='string'?clean(input.preferences.fit,80):'',preferences:input.preferences,intent,normalized}}):null;
  if(compiledStyleContext?.hardConstraints?.outfitBudget){profile.budget=profile.budget?Math.min(Number(profile.budget),compiledStyleContext.hardConstraints.outfitBudget):compiledStyleContext.hardConstraints.outfitBudget;applyOutfitBudgetCeiling(intent,compiledStyleContext.hardConstraints.outfitBudget);}
  if(Array.isArray(compiledStyleContext?.hardConstraints?.excludedCategories)&&compiledStyleContext.hardConstraints.excludedCategories.length){
   intent.excludedSlots=[...new Set([...(intent.excludedSlots||[]),...compiledStyleContext.hardConstraints.excludedCategories])];
   intent.slots=(intent.slots||[]).filter(s=>!intent.excludedSlots.includes(s));
  }
  const shopifyFirst=process.env.MATCHLATCH_SHOPIFY_FIRST_PHASE==='true';
  if(normalized&&input.image)return json({error:'Photo interpretation is unsupported for combined search. Describe the garment instead.'},422);
  if(shopifyFirst&&input.image)return json({error:'Shopify-derived candidate processing with an external model is not enabled.'},403);
  let model=null,visionUsed=false;const image=input.image;
  if(image!==undefined&&image!==null&&(typeof image!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)||image.length>2200000))return json({error:'Choose a valid resized JPEG.'},400);
  if(image){const signature=Buffer.from(image.split(',')[1],'base64');if(signature[0]!==255||signature[1]!==216||signature[2]!==255)return json({error:'Choose a valid resized JPEG.'},400);}
  // Authentication and consent do not establish private-beta membership.
  if(shopifyFirst&&normalized&&input.ai===true&&!acceptsCode(input.betaCode,process.env.MATCHLATCH_BETA_CODE))return json({error:'Private beta access is required.'},403);
  // Establish usable, authenticated catalog coverage before reserving money or
  // sending preferences/photos to a model. This endpoint recommends products;
  // general styling conversation continues through its existing separate path.
  let latestShopifyPages=[];
  const retrieve=async()=>{
   if(!shopifyFirst){
    return retrieveCatalog({max:intent.budget,slot:intent.slots.length===1?intent.slots[0]:'',size:intent.size,brand:intent.hardBrands&&intent.brands.length===1?intent.brands[0]:'',colors:intent.hardColors?intent.colors:[],productType:!intent.outfit&&/\bsneaker\b/.test(intent.query)?'sneaker':'',privateInventory,account});
   }
   const targetSlots=intent.slots.length?intent.slots:SLOTS;
   const effectiveColor=inputColor||normalized?.effectiveConstraints.color||(intent.hardColors&&Array.isArray(intent.colors)&&intent.colors.length===1?intent.colors[0]:'');
   const excludedColors=[...new Set([...(normalized?.effectiveConstraints.excludedColors||[]),...(intent.excludedColors||[])])];
   const parsedPrompt=normalizeQuery(rawPrompt);
   const buildStudioSlotQuery=(slot)=>{
    const slotSubtypes=TAXONOMY.filter(t=>t.legacySlot===slot&&t.productType!=='shoe'&&parsedPrompt.productTypes.includes(t.productType)).map(t=>t.productType);
    if(normalized){
     const c=normalized.effectiveConstraints;
     const mods=Array.isArray(c.modifiers)&&c.modifiers.length?c.modifiers:extractModifierTokens(rawPrompt,slotSubtypes);
     return [c.color,c.productType||slotSubtypes[0]||c.slot,...mods,...(c.excludedColors||[]).map(col=>'without '+col)].filter(Boolean).join(' ').slice(0,170);
    }
    if(!intent.outfit){
     const rawNormalizedQuery=clean(rawPrompt||query,500);
     if(rawNormalizedQuery&&rawNormalizedQuery.length<=170)return rawNormalizedQuery;
     const modifiers=extractModifierTokens(rawNormalizedQuery,slotSubtypes);
     return [effectiveColor,slotSubtypes[0]||slot,...modifiers,...(excludedColors||[]).map(col=>'without '+col)].filter(Boolean).join(' ').slice(0,170);
    }
    const slotMods=extractSlotScopedModifiers(rawPrompt,slot);
    return [slotSubtypes[0]||'',...slotMods].filter(Boolean).join(' ').slice(0,170);
   };
   const maxExclusive=Boolean(!intent.outfit&&intent.budgetExclusive);
   try{
    latestShopifyPages=await Promise.all(targetSlots.map(slot=>{
     const searchQuery=buildStudioSlotQuery(slot);
     return internalShopifySearch({
      ...(searchQuery?{query:searchQuery}:{}),
      slot,
      max:intent.budget,
      maxCents:intent.budgetCents,
      maxExclusive,
      size:intent.size||intent.sizes?.[slot]||compiledStyleContext?.hardConstraints?.sizesBySlot?.[slot]?.size||'',
      sizeSystem:inputSizeSystem||compiledStyleContext?.hardConstraints?.sizesBySlot?.[slot]?.system||'',
      ...(effectiveColor?{color:effectiveColor}:{}),
      ...(excludedColors.length?{excludedColors}:{}),
      brand:intent.hardBrands&&intent.brands.length===1?intent.brands[0]:'',
      purpose:'recommendation'
     });
    }));
   }catch(err){
    if(['invalid_catalog_search','invalid_search_query'].includes(err?.message)){const bad=Error('Choose valid styling filters and a supported category.');bad.status=400;throw bad;}
    const unavail=shopifyCatalogUnavailablePayload({query,slot:targetSlots.length===1?targetSlots[0]:'all',max:intent.budget,size:intent.size||'',malformedResponse:err?.message==='malformed_catalog_response',errorCode:err?.message==='malformed_catalog_response'?'malformed_catalog_response':'catalog_unavailable'});
    const unavailableErr=Error(unavail.message);unavailableErr.status=503;unavailableErr.shopifyUnavailable=unavail;throw unavailableErr;
   }
   return latestShopifyPages.flatMap(page=>page.items);
  };
  const useOwned=Boolean(shopifyFirst&&!normalized&&(input.includeOwned!==undefined?input.includeOwned===true:input.personalize===true));
  const owned=useOwned?ownedCandidates(await database('matchlatch_records?select=record_id,payload&kind=eq.purchases&is_deleted=eq.false&user_id=eq.'+encodeURIComponent(account.user.id)+'&order=updated_at.desc&limit=100',{token:account.token})):[];
  const rankedRaw=rankCandidates([...owned,...await retrieve()],intent).sort((a,b)=>Number(Boolean(b.owned))-Number(Boolean(a.owned)));
  const ranked=compiledStyleContext?filterAndRankByStyleProfile(rankedRaw,compiledStyleContext,{enforceSlotSize:true,sessionIntent:intent}).items:rankedRaw;
  let candidates=ranked.slice(0,20);
  if(shopifyFirst){candidates=(intent.slots.length?intent.slots:SLOTS).flatMap(slot=>ranked.filter(p=>p.slot===slot).slice(0,3));}
  // Deny an unpersistable selection before reserving usage or sending data to
  // the model. Revalidate below against any subsequently constrained result.
  if(input.save===true){const selection=validateSaveSelection(input.ids,candidates,intent,{maxItems:shopifyFirst?9:6});if(selection.error)return json({error:selection.error},409);}
  const userInputOnly=Boolean(normalized);
  const aiSkipped=input.ai===true?(!candidates.length?'no_eligible_catalog':shopifyFirst&&!userInputOnly?'shopify_ai_processing_not_authorized':null):null;
  if(input.ai===true&&candidates.length&&(!shopifyFirst||userInputOnly)){
   if(!process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY)return json({error:'AI is unavailable in Preview. Use catalog search while credentials are configured.'},503);
   const quota=await rpc('matchlatch_ai_reserve',{p_user:account.user.id},{retries:0,signal:request.signal});
   if(quota?.allowed===false)return json({error:'Today’s styling limit is reached. Catalog search remains available.'},429);
   if(quota?.allowed!==true||typeof quota.usage_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(quota.usage_id))return json({error:'AI usage reservation could not be confirmed. Use catalog search.',code:'AI_ACCOUNTING_INVALID'},503);
   usageId=quota.usage_id;
   if(typeof quota.alert!=='boolean'){
    usageKnown=true;
    await meter('invalid_reserve_contract');
    return json({error:'AI usage reservation could not be confirmed. Use catalog search.',code:'AI_ACCOUNTING_INVALID'},503);
   }
   if(quota.alert!==false){
    console.warn('Development AI budget alert: reserved usage reached $3 — halting new paid AI calls for reconciliation');
    usageKnown=true;
    await meter('halted_budget_alert');
    return json({error:'Development AI budget alert ($3) reached; paused for reconciliation. Catalog search remains available.',code:'AI_BUDGET_ALERT_HALT'},503);
   }
   const result=await modelJSON({query,profile,image,signal:request.signal,onUsage:recordUsage,requireUsage:userInputOnly,studioContext:userInputOnly?{prompt:input.studioRequest.prompt||'',effectiveConstraints:normalized.effectiveConstraints,softPreferences:normalized.softPreferences,provenance:normalized.provenance}:null});model=result.model;visionUsed=Boolean(image);intent=constrainIntent(intent,result.result,profile);
   if(compiledStyleContext?.hardConstraints?.outfitBudget)applyOutfitBudgetCeiling(intent,compiledStyleContext.hardConstraints.outfitBudget);
  }
  if(model&&!userInputOnly){const postRaw=rankCandidates(await retrieve(),intent);candidates=(compiledStyleContext?filterAndRankByStyleProfile(postRaw,compiledStyleContext,{enforceSlotSize:true,sessionIntent:intent}).items:postRaw).slice(0,20);}
  let order=(shopifyFirst||compiledStyleContext)?candidates.map(p=>p.id):[];
  if(model&&candidates.length&&!userInputOnly){const result=await modelJSON({query:intent.query,profile,candidates,signal:request.signal,onUsage:recordUsage});order=result.result.ids;}
  let look=groundedLook(candidates,intent,order);
  if(compiledStyleContext&&Array.isArray(look.products)){
   const outfitCheck=checkAssembledOutfitAgainstHardConstraints(look.products,compiledStyleContext);
   look.products=outfitCheck.products.map(p=>({...p,whyThisMatches:buildGroundedExplainability(p,compiledStyleContext)}));
   look.total=outfitCheck.total;
   if((intent.slots||[]).some(slot=>!look.products.some(p=>p.slot===slot)))look.complete=false;
   if(!outfitCheck.eligible||outfitCheck.trimmed.length){look.complete=false;look.message='Only the validated subset is shown; this is not a complete outfit.';}
  }
  let shopifyFreshness=null,shopifyLimitations=[],anyConflict=false,anyMalformed=false,anyStalled=false,anyIncomplete=false;
  if(shopifyFirst){
   const shownShopify=(look.products||[]).filter(p=>!p?.owned);
   const lastFullRunAt=latestShopifyPages.map(p=>p?.freshness?.lastSuccessfulFullSyncAt).find(Boolean)||null;
   anyConflict=latestShopifyPages.some(p=>p?.constraintConflict===true);
   anyStalled=latestShopifyPages.some(p=>p?.scanStalled===true||p?.freshness?.scanStalled===true);
   anyMalformed=latestShopifyPages.some(p=>p?.malformedResponse===true||p?.freshness?.malformedResponse===true);
   anyIncomplete=latestShopifyPages.some(p=>p?.nextOffset!==null||p?.partial===true||p?.scanStalled===true||p?.malformedResponse===true||p?.freshness?.searchExhaustive===false);
   const anyStale=latestShopifyPages.some(p=>p?.freshness?.status==='stale');
   const allRecentVerified=latestShopifyPages.length>0&&latestShopifyPages.every(p=>p?.freshness?.fullSyncVerified===true);
   const aggStatus=anyStale?'stale'
    :(anyStalled||anyMalformed)?'unknown'
    :shownShopify.length>0
     ?(allRecentVerified?'recent_verified_full_sync':'unknown')
     :anyIncomplete?(allRecentVerified?'recent_verified_full_sync':'unknown')
     :allRecentVerified?'genuine_no_match':'unknown';
   shopifyFreshness=buildShopperSafeFreshness({
    status:aggStatus,
    now:Date.now(),
    lastFullRunAt,
    observedTimestamps:shownShopify.map(p=>p.checkedAt).filter(Boolean),
    incompletePagination:shownShopify.length===0&&anyIncomplete&&!anyStalled&&!anyMalformed,
    scanStalled:anyStalled,
    malformedResponse:anyMalformed,
    searchExhaustive:!anyIncomplete&&!anyStalled&&!anyMalformed
   });
   shopifyLimitations=[...new Set(latestShopifyPages.flatMap(p=>Array.isArray(p?.limitations)?p.limitations:[]))];
   if(anyStale&&!shopifyLimitations.some(x=>x.includes('older than 26 hours'))){
    shopifyLimitations.push('Approved Shopify catalog snapshot is stale (older than 26 hours); stale listings are withheld until a fresh sync completes.');
   }
   if(anyMalformed&&!shopifyLimitations.some(x=>x.includes('malformed page'))){
    shopifyLimitations.push('Catalog provider returned a malformed page before scan completion; only already-verified listings are shown and completeness is unverified.');
   }
   if(anyStalled&&!shopifyLimitations.some(x=>x.includes('pagination stalled'))){
    shopifyLimitations.push('Catalog pagination stalled on a repeated page before scan completion; exhaustive results could not be verified.');
   }
   if(aggStatus==='unknown'&&!anyStalled&&!anyMalformed&&!shopifyLimitations.some(x=>x.includes('completeness has not been verified'))){
    shopifyLimitations.push('Full Shopify catalog sync completeness has not been verified yet.');
   }
   if(shownShopify.length===0&&anyIncomplete&&!anyStalled&&!anyMalformed&&!shopifyLimitations.some(x=>x.includes('additional catalog pages')||x.includes('load more'))){
    shopifyLimitations.push('No eligible listings matched in this scanned catalog batch; load more to check remaining catalog pages.');
   }
  }
  if(!look.products.length){
   look.message=shopifyFirst
    ?(anyConflict
      ?'Your selected filters conflict with your request; neither text nor explicit constraints were widened or relaxed.'
      :shopifyFreshness?.status==='stale'
       ?'Approved Shopify catalog snapshot is stale (older than 26 hours); stale products are withheld until a fresh sync completes.'
       :shopifyFreshness?.malformedResponse
        ?'Catalog provider returned a malformed response before all approved Shopify listings could be checked; completeness is unverified.'
        :shopifyFreshness?.scanStalled
         ?'Catalog pagination stalled before all approved Shopify listings could be checked; completeness is unverified and eligible products may remain unseen.'
         :shopifyFreshness?.searchExhaustive===false
          ?'No eligible Shopify products matched in this scanned catalog batch; additional catalog pages remain.'
          :shopifyFreshness?.status==='unknown'
           ?'No approved Shopify products shown; full catalog sync completeness has not been verified yet.'
           :'No approved Shopify products meet your outfit constraints.')
    :catalogEmptyMessage(intent,{privateInventory});
  }
  if(input.save===true){
   const selection=validateSaveSelection(input.ids,candidates,intent,{maxItems:shopifyFirst?9:6});
   if(selection.error)return json({error:selection.error},409);
   look=selection.look;
   if(compiledStyleContext){
    const check=checkAssembledOutfitAgainstHardConstraints(look.products,compiledStyleContext);
    if(!check.eligible||check.trimmed.length)return json({error:'Selected products do not meet the current profile constraints.'},409);
    look.products=check.products;look.total=check.total;
   }
   const id=crypto.randomUUID();
   const payload={id,label:query.slice(0,150),createdAt:new Date().toISOString(),saved:true,mode:model?'ai':'guided',item:{label:query.slice(0,150),category:'catalog',color:''},styleNotes:look.message,budget:intent.budget,pieces:look.products.map(p=>({type:p.slot,slot:p.slot,description:p.title,searchQuery:p.title,target:p.price,priceAtSelection:p.price,shopRef:p.owned?null:{productId:p.productId,variantId:p.variantId,slot:p.slot,provider:p.source,merchantId:p.merchantId},sourceState:p.owned?undefined:{status:'available',rights:'retained',redacted:false},owned:p.owned===true,merchantId:p.merchantId,options:Array.isArray(p.options)?p.options:[],userIntent:{options:Array.isArray(p.options)?p.options:[],size:p.size||"",color:p.color||""},color:p.color,variant:p.variant,merchantProductUrl:p.merchantProductUrl||p.url,retailer:p.merchant,productUrl:p.url,productImage:p.image,currency:p.currency,size:p.size,checkedAt:p.checkedAt})),privateInventory};
   const cloudPayload=checkoutModel.sanitizeState({looks:[payload]},undefined,{allowRetained:false}).looks[0];
   await database('matchlatch_records?on_conflict=user_id,kind,record_id',{method:'POST',token:account.token,body:{user_id:account.user.id,kind:'looks',record_id:id,payload:cloudPayload,is_deleted:false}});
   look.savedId=id;look.savedLook=payload;look.savedUserId=account.user.id;
  }
  await meter('completed');
  const anyPaginated=shopifyFirst&&latestShopifyPages.some(p=>p?.scanState==='paginated'||p?.nextOffset!==null);
  const anomalousScan=Boolean(anyStalled||anyMalformed);
  const shopifyScanState=anomalousScan?'incomplete_anomalous':anyPaginated?'paginated':(!look.products.length&&shopifyFreshness?.status==='genuine_no_match'?'exhausted_empty':'complete');
  const shopifyIncompleteReason=anomalousScan?(anyMalformed?'malformed_catalog_response':'catalog_scan_stalled'):null;
  const noMatchReason=look.products.length
   ?null
   :shopifyFirst
    ?(anyConflict?'filter_conflict'
     :shopifyFreshness?.status==='stale'?'catalog_stale'
     :shopifyFreshness?.malformedResponse?'catalog_malformed_response'
     :shopifyFreshness?.scanStalled?'catalog_scan_stalled'
     :shopifyFreshness?.searchExhaustive===false?'catalog_scan_partial'
     :shopifyFreshness?.status==='unknown'?'catalog_completeness_unverified'
     :'no_eligible_catalog_matches')
    :'no_eligible_catalog_matches';
  return json({...look,...(normalized?{normalized,capabilities:{scope:'single_category_search',aiScope:model?'user_input_only':null,merchantDataSentToModel:false,photo:false,fit:false,delivery:false,softPreferencesApplied:false},...(model?{message:'AI checked your reviewed search constraints. '+look.message}: {})}:{}),...(shopifyFirst?{outfitSlots:SLOTS.map(slot=>({slot,product:look.products.find(p=>p.slot===slot)||null})),ownedMerchandiseSpend:0,ownedIncluded:useOwned,freshness:shopifyFreshness,limitations:shopifyLimitations,scanState:shopifyScanState,incompleteReason:shopifyIncompleteReason,partial:Boolean(anomalousScan||(!look.products.length&&anyIncomplete)),malformedResponse:anyMalformed}:{ownedIncluded:false}),intent,private:privateInventory,source:shopifyFirst?'shopify_internal':'qualified_awin_catalog',retailerSearchIncluded:false,noMatchReason,mode:model?'ai':'catalog',model,visionUsed,aiSkipped,aiProcessing:Boolean(model),personalized:Boolean(input.personalize===true||canonicalStyleProfile)});
 }catch(e){let settlementFailed=meterAttempted;try{await meter('failed');}catch{settlementFailed=true;}console.warn('Styling request failed:',e.name);if(!settlementFailed&&e?.shopifyUnavailable)return json({error:e.message,errorCode:e.shopifyUnavailable.errorCode,scanState:e.shopifyUnavailable.scanState,incompleteReason:e.shopifyUnavailable.incompleteReason,freshness:e.shopifyUnavailable.freshness,limitations:e.shopifyUnavailable.limitations,malformedResponse:Boolean(e.shopifyUnavailable.malformedResponse),aiProcessing:false,model:null},503);return json({error:settlementFailed?'AI usage could not be confirmed. Your choices are kept; use catalog search.':e.status===503?e.message:'Styling is temporarily unavailable. Try catalog search.'},settlementFailed?503:e.status||502);}
}
export const GET=()=>json({error:'Method not allowed'},405);
