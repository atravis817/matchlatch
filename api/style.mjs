import {acceptsCode} from '../lib/research-route.mjs';
import studioRequest from '../studio-request.js';
import checkoutModel from '../checkout-model.js';
import {validateSaveSelection} from '../lib/style-save-selection.mjs';
import {STUDIO_PERMISSIONS} from '../lib/shopify-discovery.mjs';
import {allowRequest} from '../lib/request-limits.mjs';
import {json,session,staffAccess,retrieveCatalog,database,clean,SLOTS} from '../lib/catalog-server.mjs';
import {intentFromText,constrainIntent,rankCandidates,groundedLook,modelJSON,catalogEmptyMessage} from '../lib/styling-engine.mjs';
import {rpc} from '../scripts/awin-bulk.mjs';
import {internalShopifySearch} from '../lib/shopify-internal-catalog.mjs';
import {ownedCandidates} from '../lib/shopify-owned-candidates.mjs';
import {compileStyleTaskContext,filterAndRankByStyleProfile,checkAssembledOutfitAgainstHardConstraints,buildGroundedExplainability} from '../lib/style-profile-context.mjs';
export async function POST(request){
 if(!allowRequest(request,'style',20))return json({error:'Too many styling requests. Retry shortly.'},429);
 let usageId=null,usage={input_tokens:0,output_tokens:0},meterAttempted=false,usageKnown=false;
 const meter=async(outcome)=>{if(usageId&&!meterAttempted){meterAttempted=true;await rpc('matchlatch_ai_meter',{p_id:usageId,p_input:usage.input_tokens,p_output:usage.output_tokens,p_outcome:usageKnown?outcome:'failed_usage_unknown'},{retries:0});}};
 const recordUsage=value=>{usage.input_tokens+=value.input_tokens;usage.output_tokens+=value.output_tokens;usageKnown=true;};
 try{
  if(process.env.VERCEL_ENV!=='preview')return json({error:'Styling is available in Preview only.'},503);
  if(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Cross-origin request denied.'},403);
  const account=await session(request);if(!account)return json({error:'Sign in to personalize or save a look.'},401);
  const raw=await request.text();if(raw.length>2250000)return json({error:'Request too large.'},413);
  let input;try{input=JSON.parse(raw);}catch{return json({error:'Invalid request.'},400);}
  if(!input||typeof input!=='object'||Array.isArray(input))return json({error:'Invalid request.'},400);
  let normalized=null;
  if(input.studioRequest!==undefined){try{const resolved=studioRequest.studioSearchInput(input.studioRequest);normalized=resolved.normalized;input={...input,query:resolved.query,max:resolved.max,size:resolved.size,preferences:{}};}catch(e){return json({error:e.message,normalized:e.normalized},422);}}
  if(input.source==='shopify'||input.provider==='shopify_catalog'||input.source==='fixture'||input.provider==='fixture'||input.demo===true)return json({error:STUDIO_PERMISSIONS.reason,permissionStatus:STUDIO_PERMISSIONS,model:null,aiSkipped:'permission_unverified'},403);
  if(input.consent!==true)return json({error:'Choose whether to use your style preferences for this request.'},400);
  const privateInventory=input.private===true;if(privateInventory&&!await staffAccess(account))return json({error:'Staff access required.'},403);
  let profile={};
  let canonicalStyleProfile=input.styleProfileV12&&typeof input.styleProfileV12==='object'?input.styleProfileV12:null;
  if(input.personalize===true&&!normalized){
   const rows=await database('matchlatch_records?select=payload&kind=eq.profile&record_id=eq.preferences&is_deleted=eq.false&user_id=eq.'+encodeURIComponent(account.user.id),{token:account.token});
   const saved=rows[0]?.payload||{};for(const key of ['aesthetic','palette','fit','occasion','climate','budget','notes','topSize','bottomSize','shoeSize','preferredBrands'])profile[key]=clean(saved[key],key==='notes'?210:80);
   if(!canonicalStyleProfile&&saved.styleProfileV12&&typeof saved.styleProfileV12==='object')canonicalStyleProfile=saved.styleProfileV12;
  }
  if(canonicalStyleProfile&&canonicalStyleProfile.ownerId!==account.user.id)return json({error:"Profile owner does not match current account."},403);
  const compiledStyleContext=canonicalStyleProfile?compileStyleTaskContext(canonicalStyleProfile):null;
  if(input.preferences&&typeof input.preferences==='object'&&!Array.isArray(input.preferences)){for(const key of ['topSize','bottomSize','shoeSize','fit','climate','aesthetic','palette','coordination'])if(typeof input.preferences[key]==='string')profile[key]=clean(input.preferences[key],80);}
  // These are request constraints, not persistent profile updates.
  if(input.max!==undefined){const n=Number(input.max);if(!Number.isFinite(n)||n<1||n>10000)return json({error:'Invalid budget.'},400);profile.budget=n;}
  if(compiledStyleContext?.hardConstraints?.outfitBudget){profile.budget=profile.budget?Math.min(Number(profile.budget),compiledStyleContext.hardConstraints.outfitBudget):compiledStyleContext.hardConstraints.outfitBudget;}
  if(input.size)profile.size=clean(input.size,40);
  const query=clean(input.query,500);let intent;try{intent=intentFromText(query,profile);}catch(e){return json({error:e.message},400);}
  if(compiledStyleContext?.hardConstraints?.outfitBudget)intent.budget=Math.min(intent.budget,compiledStyleContext.hardConstraints.outfitBudget);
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
  const retrieve=async()=>shopifyFirst?(await Promise.all((intent.slots.length?intent.slots:SLOTS).map(slot=>internalShopifySearch({slot,max:intent.budget,size:intent.size||intent.sizes?.[slot]||compiledStyleContext?.hardConstraints?.sizesBySlot?.[slot]?.size||'',sizeSystem:compiledStyleContext?.hardConstraints?.sizesBySlot?.[slot]?.system||'',...(normalized?.effectiveConstraints.color?{color:normalized.effectiveConstraints.color}:{}),brand:intent.hardBrands&&intent.brands.length===1?intent.brands[0]:'',purpose:'recommendation'})))).flatMap(page=>page.items):retrieveCatalog({max:intent.budget,slot:intent.slots.length===1?intent.slots[0]:'',size:intent.size,brand:intent.hardBrands&&intent.brands.length===1?intent.brands[0]:'',colors:intent.hardColors?intent.colors:[],productType:!intent.outfit&&/\bsneaker\b/.test(intent.query)?'sneaker':'',privateInventory,account});
  const owned=shopifyFirst?ownedCandidates(await database('matchlatch_records?select=record_id,payload&kind=eq.purchases&is_deleted=eq.false&user_id=eq.'+encodeURIComponent(account.user.id)+'&order=updated_at.desc&limit=100',{token:account.token})):[];
  const rankedRaw=rankCandidates([...owned,...await retrieve()],intent).sort((a,b)=>Number(Boolean(b.owned))-Number(Boolean(a.owned)));
  const ranked=compiledStyleContext?filterAndRankByStyleProfile(rankedRaw,compiledStyleContext,{enforceSlotSize:true}).items:rankedRaw;
  let candidates=ranked.slice(0,20);
  if(shopifyFirst){candidates=(intent.slots.length?intent.slots:SLOTS).flatMap(slot=>ranked.filter(p=>p.slot===slot).slice(0,3));}
  // Deny an unpersistable selection before reserving usage or sending data to
  // the model. Revalidate below against any subsequently constrained result.
  if(input.save===true){const selection=validateSaveSelection(input.ids,candidates,intent,{maxItems:shopifyFirst?9:6});if(selection.error)return json({error:selection.error},409);}
  const userInputOnly=Boolean(normalized);
  const aiSkipped=input.ai===true?(!candidates.length?'no_eligible_catalog':shopifyFirst&&!userInputOnly?'shopify_ai_processing_not_authorized':null):null;
  if(input.ai===true&&candidates.length&&(!shopifyFirst||userInputOnly)){
   if(!process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY)return json({error:'AI is unavailable in Preview. Use catalog search while credentials are configured.'},503);
   const quota=await rpc('matchlatch_ai_reserve',{p_user:account.user.id},{retries:0,signal:request.signal});if(quota?.allowed!==true)return json({error:'Today’s styling limit is reached. Catalog search remains available.'},429);
   if(typeof quota.usage_id!=='string'||!quota.usage_id.trim())return json({error:'AI usage reservation could not be confirmed. Use catalog search.'},503);
   usageId=quota.usage_id;if(quota.alert)console.warn('Development AI budget alert: reserved usage reached $3');
   const result=await modelJSON({query,profile,image,signal:request.signal,onUsage:recordUsage,requireUsage:userInputOnly,studioContext:userInputOnly?{prompt:input.studioRequest.prompt||'',effectiveConstraints:normalized.effectiveConstraints,softPreferences:normalized.softPreferences,provenance:normalized.provenance}:null});model=result.model;visionUsed=Boolean(image);intent=constrainIntent(intent,result.result,profile);
   if(compiledStyleContext?.hardConstraints?.outfitBudget)intent.budget=Math.min(intent.budget,compiledStyleContext.hardConstraints.outfitBudget);
  }
  if(model&&!userInputOnly){const postRaw=rankCandidates(await retrieve(),intent);candidates=(compiledStyleContext?filterAndRankByStyleProfile(postRaw,compiledStyleContext,{enforceSlotSize:true}).items:postRaw).slice(0,20);}
  let order=shopifyFirst?candidates.map(p=>p.id):[];
  if(model&&candidates.length&&!userInputOnly){const result=await modelJSON({query:intent.query,profile,candidates,signal:request.signal,onUsage:recordUsage});order=result.result.ids;}
  let look=groundedLook(candidates,intent,order);
  if(compiledStyleContext&&Array.isArray(look.products)){
   const outfitCheck=checkAssembledOutfitAgainstHardConstraints(look.products,compiledStyleContext);
   look.products=outfitCheck.products.map(p=>({...p,whyThisMatches:buildGroundedExplainability(p,compiledStyleContext)}));
   look.total=outfitCheck.total;
   if((intent.slots||[]).some(slot=>!look.products.some(p=>p.slot===slot)))look.complete=false;
   if(!outfitCheck.eligible||outfitCheck.trimmed.length){look.complete=false;look.message='Only the validated subset is shown; this is not a complete outfit.';}
  }
  if(!look.products.length)look.message=shopifyFirst?'No approved Shopify products meet your outfit constraints.':catalogEmptyMessage(intent,{privateInventory});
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
  return json({...look,...(normalized?{normalized,capabilities:{scope:'single_category_search',aiScope:model?'user_input_only':null,merchantDataSentToModel:false,photo:false,fit:false,delivery:false,softPreferencesApplied:false},...(model?{message:'AI checked your reviewed search constraints. '+look.message}: {})}:{}),...(shopifyFirst?{outfitSlots:SLOTS.map(slot=>({slot,product:look.products.find(p=>p.slot===slot)||null})),ownedMerchandiseSpend:0}:{}),intent,private:privateInventory,source:shopifyFirst?'shopify_internal':'qualified_awin_catalog',retailerSearchIncluded:false,noMatchReason:look.products.length?null:'no_eligible_catalog_matches',mode:model?'ai':'catalog',model,visionUsed,aiSkipped,aiProcessing:Boolean(model),personalized:input.personalize===true});
 }catch(e){let settlementFailed=meterAttempted;try{await meter('failed');}catch{settlementFailed=true;}console.warn('Styling request failed:',e.name);return json({error:settlementFailed?'AI usage could not be confirmed. Your choices are kept; use catalog search.':e.status===503?e.message:'Styling is temporarily unavailable. Try catalog search.'},settlementFailed?503:e.status||502);}
}
export const GET=()=>json({error:'Method not allowed'},405);
