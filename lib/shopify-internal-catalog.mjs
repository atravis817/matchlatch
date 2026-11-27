import {createSyncStore} from './shopify-sync-store.mjs';
import {publicationDecision} from './shopify-sync.mjs';
import {normalizeRecord,evaluateRecord,budgetToMinorUnits,makePriceBound,tighterPriceBound,extractBudgetBounds} from './unified-search-contract.mjs';
import {STORE_DOMAIN} from './shopify-storefront-adapter.mjs';
import {CATEGORIES,isCategoryBrowse} from './unified-discovery.mjs';
import {normalizeQuery,TAXONOMY,normalizeTerms,colorEvidence} from './fashion-taxonomy.mjs';

export const SHOPIFY_FRESHNESS_WINDOW_MS=26*3600000;
const COLOR_LIST='black|white|gray|blue|navy|green|olive|red|pink|brown|beige|silver|gold';
const escapeRegex=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const escapeIlike=s=>String(s).slice(0,100).replace(/[\\%_*]/g,'\\$&');
const STOPWORDS_RE=/\b(?:a|an|the|for|with|in|of|me|my|find|show|need|want|under|below|less|than|up|to|or|at|most|no|more|max|maximum|budget|dollars?|please)\b/gi;

function isValidCatalogRow(row){
 return Boolean(row&&typeof row==='object'&&!Array.isArray(row)&&row.data&&typeof row.data==='object'&&!Array.isArray(row.data));
}

function isValidCatalogPage(rows){
 return Array.isArray(rows)&&rows.every(isValidCatalogRow);
}

export function extractModifierTokens(rawText,productTypes=null,{includeColors=false}={}){
 let remaining=normalizeTerms(rawText);
 remaining=remaining.replace(new RegExp('\\b(?:no|avoid|not|without|exclude)\\s+('+COLOR_LIST+')\\b','gi'),' ');
 remaining=extractBudgetBounds(remaining).remaining;
 remaining=remaining.replace(/\b(?:(us|eu|uk)\s+)?size\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,' ');
 remaining=remaining.replace(/\bsize\s+(us|eu|uk)\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,' ');
 if(!includeColors){
  remaining=remaining.replace(new RegExp('\\b('+COLOR_LIST+')\\b','gi'),' ');
 }
 const typeList=(Array.isArray(productTypes)?productTypes:[productTypes]).filter(Boolean);
 if(typeList.length){
  const aliases=TAXONOMY.filter(t=>typeList.includes(t.productType)).flatMap(t=>t.aliases).sort((a,b)=>b.length-a.length);
  for(const alias of aliases)remaining=remaining.replace(new RegExp('\\b'+escapeRegex(alias)+'\\b','gi'),' ');
 }
 remaining=remaining.replace(STOPWORDS_RE,' ');
 return (remaining.match(/[\p{L}\p{N}]+/gu)||[]).map(t=>t.toLowerCase()).slice(0,12);
}

const ALL_TAXONOMY_WORDS=new Set(TAXONOMY.flatMap(t=>t.aliases.flatMap(a=>normalizeTerms(a).split(/\s+/))).filter(Boolean));

export function extractSlotScopedModifiers(rawText,slot){
 const slotRows=TAXONOMY.filter(t=>t.legacySlot===slot);
 const aliases=slotRows.flatMap(t=>t.aliases).sort((a,b)=>b.length-a.length);
 if(!aliases.length)return [];
 let cleaned=normalizeTerms(rawText);
 cleaned=cleaned.replace(new RegExp('\\b(?:no|avoid|not|without|exclude)\\s+('+COLOR_LIST+')\\b','gi'),' ');
 cleaned=extractBudgetBounds(cleaned).remaining;
 cleaned=cleaned.replace(/\b(?:(us|eu|uk)\s+)?size\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,' ');
 cleaned=cleaned.replace(/\bsize\s+(us|eu|uk)\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,' ');
 cleaned=cleaned.replace(/\s+/g,' ').trim();
 const re=new RegExp('(?:^|\\b)((?:[a-z0-9-]+\\s+){1,5})(?:'+aliases.map(escapeRegex).join('|')+')\\b','gi');
 const slotTypes=slotRows.map(t=>t.productType);
 const out=[];
 let m;
 while((m=re.exec(cleaned))!==null){
  const windowWords=m[1].trim().split(/\s+/);
  const clauseWords=[];
  for(let i=windowWords.length-1;i>=0;i--){
   const w=windowWords[i];
   if(/^(?:a|an|the|for|with|in|of|me|my|and|or|plus|complete|outfit|outfits|look|looks|style|styles|build|around)$/.test(w)||ALL_TAXONOMY_WORDS.has(w))break;
   clauseWords.unshift(w);
  }
  out.push(...extractModifierTokens(clauseWords.join(' '),slotTypes));
 }
 return [...new Set(out)].slice(0,6);
}

export function canonicalizeCatalogSearch(input={}){
 const explicitSlot=String(input.slot||'all').trim()||'all';
 const rawQuery=String(input.query||'').trim();
 const normalizedInputMax=input.max===undefined||input.max===''?10000:Number(input.max);
 const rawInputMaxCents=budgetToMinorUnits(normalizedInputMax);
 const hasExplicitMaxCents=input.maxCents!==undefined&&input.maxCents!==null;
 const offset=Number(input.offset||0),purpose=input.purpose||'display';
 if(explicitSlot!=='all'&&!CATEGORIES.has(explicitSlot)||rawQuery.length>170||!Number.isFinite(normalizedInputMax)||rawInputMaxCents===null||rawInputMaxCents<100||rawInputMaxCents>1000000||(hasExplicitMaxCents&&(!Number.isSafeInteger(input.maxCents)||input.maxCents<100||input.maxCents>1000000))||!Number.isSafeInteger(offset)||offset<0||offset>100000||!['display','recommendation'].includes(purpose)){
  throw Error('invalid_catalog_search');
 }
 let explicitBound=makePriceBound(rawInputMaxCents,Boolean(input.maxExclusive&&!hasExplicitMaxCents));
 if(hasExplicitMaxCents){
  explicitBound=tighterPriceBound(explicitBound,makePriceBound(input.maxCents,Boolean(input.maxExclusive)));
 }
 if(!explicitBound||explicitBound.effectiveInclusiveCents<100){
  throw Error('invalid_catalog_search');
 }

 const explicitColor=String(input.color||'').trim().toLowerCase().replace(/grey/g,'gray');
 if(explicitColor&&!colorEvidence(explicitColor).exactSolid)throw Error('invalid_catalog_search');
 const explicitSize=String(input.size||'').trim().slice(0,40);
 const explicitSizeSystem=String(input.sizeSystem||'').trim().slice(0,40);
 const effectiveBrand=String(input.brand||'').trim().slice(0,100);
 const explicitExcluded=Array.isArray(input.excludedColors)?input.excludedColors.map(c=>String(c||'').trim().toLowerCase().replace(/grey/g,'gray')).filter(c=>colorEvidence(c).exactSolid):[];

 const normalizedText=normalizeTerms(rawQuery);
 const queryIntent=normalizeQuery(rawQuery);
 let remaining=normalizedText;

 const excludedFromPrompt=[];
 remaining=remaining.replace(new RegExp('\\b(?:no|avoid|not|without|exclude)\\s+('+COLOR_LIST+')\\b','gi'),(_,c)=>{
  excludedFromPrompt.push(c.toLowerCase());
  return ' ';
 });
 const excludedColors=[...new Set([...explicitExcluded,...excludedFromPrompt])];

 const promptBudget=extractBudgetBounds(remaining,{minCents:100,maxCents:1000000});
 remaining=promptBudget.remaining;
 // Text and explicit budget filters never relax each other; the tighter ceiling applies.
 const effectiveBound=tighterPriceBound(explicitBound,promptBudget.tightest);
 if(!effectiveBound||effectiveBound.effectiveInclusiveCents<100){
  throw Error('invalid_catalog_search');
 }
 const effectiveMaxCents=effectiveBound.limitCents;
 const maxExclusive=effectiveBound.exclusive;
 const effectiveMax=effectiveMaxCents/100;

 const promptSizes=[],promptSizeSystems=[];
 remaining=remaining.replace(/\b(?:(us|eu|uk)\s+)?size\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,(_,sys,sz)=>{
  if(sys)promptSizeSystems.push(sys.toUpperCase());
  promptSizes.push(sz);
  return ' ';
 });
 remaining=remaining.replace(/\bsize\s+(us|eu|uk)\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/gi,(_,sys,sz)=>{
  promptSizeSystems.push(sys.toUpperCase());
  promptSizes.push(sz);
  return ' ';
 });
 const uniquePromptSizes=[...new Set(promptSizes.map(s=>s.toLowerCase()))];
 const uniquePromptSizeSystems=[...new Set(promptSizeSystems.map(s=>s.toUpperCase()))];
 const sizeConflict=uniquePromptSizes.length>1||Boolean(explicitSize&&uniquePromptSizes.length===1&&explicitSize.toLowerCase()!==uniquePromptSizes[0]);
 const sizeSystemConflict=uniquePromptSizeSystems.length>1||Boolean(explicitSizeSystem&&uniquePromptSizeSystems.length===1&&explicitSizeSystem.toUpperCase()!==uniquePromptSizeSystems[0]);
 const effectiveSize=sizeConflict?'':(explicitSize||(promptSizes.length?promptSizes[0]:''));
 const effectiveSizeSystem=sizeSystemConflict?'':(explicitSizeSystem||(promptSizeSystems.length?promptSizeSystems[0]:''));

 const promptColors=[];
 remaining=remaining.replace(new RegExp('\\b('+COLOR_LIST+')\\b','gi'),(_,c)=>{
  promptColors.push(c.toLowerCase());
  return ' ';
 });
 const uniquePromptColors=[...new Set(promptColors)];
 let effectiveColor='',colorConflict=false;
 if(explicitColor){
  if(uniquePromptColors.some(c=>c!==explicitColor))colorConflict=true;
  effectiveColor=explicitColor;
 }else if(uniquePromptColors.length===1){
  effectiveColor=uniquePromptColors[0];
 }else if(uniquePromptColors.length>1){
  remaining=[remaining,...uniquePromptColors].join(' ').trim();
 }
 if(effectiveColor&&excludedColors.includes(effectiveColor))colorConflict=true;
 if(uniquePromptColors.some(c=>excludedColors.includes(c)))colorConflict=true;

 const slotFromPrompt=queryIntent.legacySlots.length===1?queryIntent.legacySlots[0]:'';
 const slotConflict=Boolean(explicitSlot!=='all'&&slotFromPrompt&&slotFromPrompt!==explicitSlot);
 const effectiveSlot=explicitSlot!=='all'?explicitSlot:(slotFromPrompt||'all');
 const productType=queryIntent.productTypes.length===1?queryIntent.productTypes[0]:null;
 if(productType){
  const aliases=TAXONOMY.filter(t=>t.productType===productType).flatMap(t=>t.aliases).sort((a,b)=>b.length-a.length);
  for(const alias of aliases)remaining=remaining.replace(new RegExp('\\b'+escapeRegex(alias)+'\\b','gi'),' ');
 }
 const broad=!rawQuery||isCategoryBrowse(normalizedText,effectiveSlot);
 remaining=remaining.replace(STOPWORDS_RE,' ');
 const titleTokens=(broad?[]:(remaining.match(/[\p{L}\p{N}]+/gu)||[])).map(t=>t.toLowerCase()).slice(0,12);
 if(!broad&&!productType&&!titleTokens.length&&!effectiveColor&&!effectiveSize&&!promptBudget.bounds.length&&!excludedColors.length){
  throw Error('invalid_search_query');
 }
 const evalQuery=broad?'':[productType||'',...titleTokens].filter(Boolean).join(' ');
 const canonicalQuery=[effectiveColor,productType||(effectiveSlot!=='all'?effectiveSlot:''),...titleTokens].filter(Boolean).join(' ');
 return {
  rawQuery,
  canonicalQuery,
  evalQuery,
  broad,
  explicitSlot,
  effectiveSlot,
  slotConflict,
  colorConflict,
  sizeConflict,
  sizeSystemConflict,
  ambiguous:Boolean(queryIntent.ambiguous),
  productType,
  effectiveColor,
  excludedColors,
  effectiveMax,
  effectiveMaxCents,
  maxExclusive,
  effectiveInclusiveMaxCents:effectiveBound.effectiveInclusiveCents,
  hasPromptBudget:promptBudget.bounds.length>0,
  effectiveSize,
  effectiveSizeSystem,
  effectiveBrand,
  titleTokens,
  offset,
  purpose
 };
}

function isSyncStateRow(row){
 return Boolean(row&&typeof row==='object'&&!('variant_id' in row)&&('last_full_run' in row||'watermark' in row||'last_successful_run' in row));
}

function validIsoTimestamp(raw,now){
 const ms=Date.parse(String(raw||''));
 if(!Number.isFinite(ms)||ms>now+60000)return null;
 return new Date(ms).toISOString();
}

export function buildShopperSafeFreshness({status='unknown',now=Date.now(),lastFullRunAt=null,observedTimestamps=[],withheldByDeadline=false,incompletePagination=false,scanStalled=false,malformedResponse=false,searchExhaustive=true}={}){
 const allowed=new Set(['recent_verified_full_sync','stale','unknown','service_unavailable','genuine_no_match']);
 const normalizedStatus=allowed.has(status)?status:'unknown';
 const safeStatus=(scanStalled||malformedResponse)&&normalizedStatus==='genuine_no_match'?'unknown':normalizedStatus;
 const assessedAt=new Date(now).toISOString();
 const lastSuccessfulFullSyncAt=validIsoTimestamp(lastFullRunAt,now);
 const parsedObserved=observedTimestamps.map(v=>Date.parse(String(v||''))).filter(ms=>Number.isFinite(ms)&&ms<=now+60000);
 const oldestDisplayedObservedAt=parsedObserved.length?new Date(Math.min(...parsedObserved)).toISOString():null;
 const newestDisplayedObservedAt=parsedObserved.length?new Date(Math.max(...parsedObserved)).toISOString():null;
 const fullSyncVerified=Boolean(lastSuccessfulFullSyncAt&&now-Date.parse(lastSuccessfulFullSyncAt)<=SHOPIFY_FRESHNESS_WINDOW_MS);
 const shopperMessages={
  recent_verified_full_sync:withheldByDeadline
   ?'Matching Shopify products are withheld because delivery deadlines are not independently verified.'
   :incompletePagination
    ?'Verified full Shopify sync within the last 26 hours is active. No eligible listings matched in this scanned catalog batch, and additional catalog pages remain.'
    :'Approved Shopify snapshot comes from a verified full sync within the last 26 hours. Prices and inventory remain snapshots; confirm at checkout.',
  stale:'Approved Shopify catalog snapshot is stale (older than 26 hours); stale listings are withheld until a fresh sync completes.',
  unknown:malformedResponse
   ?'Catalog provider returned a malformed page before all listings could be checked; completeness is unverified and eligible products may remain unseen.'
   :scanStalled
    ?'Catalog pagination stalled on a repeated page before all listings could be checked; completeness is unverified and eligible products may remain unseen.'
    :parsedObserved.length
     ?'Approved Shopify product rows shown are within 26 hours, but full catalog sync completeness has not been verified yet.'
     :'Full Shopify catalog sync completeness has not been verified yet.',
  service_unavailable:'Approved Shopify catalog snapshot is temporarily unavailable.',
  genuine_no_match:'Verified full Shopify sync within the last 26 hours completed, and 0 approved listings matched your selected constraints.'
 };
 return {
  status:safeStatus,
  assessedAt,
  windowHours:26,
  lastSuccessfulFullSyncAt,
  oldestDisplayedObservedAt,
  newestDisplayedObservedAt,
  productObservationFresh:parsedObserved.length>0,
  fullSyncVerified,
  scanStalled:Boolean(scanStalled),
  malformedResponse:Boolean(malformedResponse),
  searchExhaustive:Boolean(!scanStalled&&!malformedResponse&&searchExhaustive&&safeStatus!=='service_unavailable'&&safeStatus!=='unknown'),
  schedulerVerifiedLive:false,
  shopperMessage:shopperMessages[safeStatus]
 };
}

export function shopifyCatalogUnavailablePayload({now=Date.now(),query='',slot='all',max=10000,size='',malformedResponse=false,errorCode=null}={}){
 const isMalformed=Boolean(malformedResponse);
 const resolvedCode=errorCode||(isMalformed?'malformed_catalog_response':'catalog_unavailable');
 const freshness=buildShopperSafeFreshness({status:'service_unavailable',now,scanStalled:false,malformedResponse:isMalformed,searchExhaustive:false});
 return {
  items:[],
  nextOffset:null,
  offset:0,
  limit:60,
  criteria:{query,slot,max,size,currency:'USD'},
  errorCode:resolvedCode,
  scanState:'failed_unavailable',
  incompleteReason:resolvedCode,
  freshness,
  sources:{
   shopifyInternal:{status:'unavailable',count:0,live:false,scope:'owner_approved_internal_inventory'},
   shopify:{status:'disabled',count:0,live:false,scope:'global_discovery_requires_separate_permission'},
   awin:{status:'disabled',count:0,live:false,scope:'frozen_shopify_first_phase'}
  },
  allFailed:true,
  partial:false,
  scanStalled:false,
  malformedResponse:isMalformed,
  model:null,
  aiProcessing:false,
  deliveryFilter:{active:false,withheld:0},
  limitations:[freshness.shopperMessage],
  message:freshness.shopperMessage,
  checkedAt:freshness.assessedAt
 };
}

export async function internalShopifySearch(input,{store=createSyncStore(),now=Date.now(),maxScanPages=10}={}){
 const canonical=canonicalizeCatalogSearch(input);
 const q=canonical.rawQuery,slot=canonical.effectiveSlot,max=canonical.effectiveMax,offset=canonical.offset,purpose=canonical.purpose;
 const PAGE_SIZE=60;
 const scanCap=Number.isSafeInteger(maxScanPages)&&maxScanPages>=1&&maxScanPages<=25?maxScanPages:10;
 const cutoffIso=new Date(now-SHOPIFY_FRESHNESS_WINDOW_MS).toISOString();
 const params=new URLSearchParams({
  shop:'eq.'+STORE_DOMAIN,
  is_public:'eq.true',
  available:'eq.true',
  retired:'eq.false',
  price_usd:(canonical.maxExclusive?'lt.':'lte.')+(canonical.effectiveMaxCents/100).toFixed(2),
  observed_at:'gte.'+cutoffIso,
  order:'price_usd.'+(input.sort==='price-desc'?'desc':'asc')+',variant_id.asc',
  limit:String(PAGE_SIZE)
 });
 if(slot!=='all')params.set('slot','eq.'+slot);
 if(canonical.effectiveSize)params.set('size','ilike.'+escapeIlike(canonical.effectiveSize));
 if(canonical.effectiveColor)params.set('color','ilike.'+escapeIlike(canonical.effectiveColor));
 if(canonical.effectiveBrand)params.set('brand','ilike.'+escapeIlike(canonical.effectiveBrand));
 if(!canonical.broad&&canonical.productType&&canonical.productType!=='shoe')params.set('data->>productType','eq.'+canonical.productType);
 if(!canonical.broad&&canonical.titleTokens.length)params.set('data->>title','fts(english).'+canonical.titleTokens.join(' & '));

 let cursor=offset,pagesScanned=0,nextOffset=null,scanStalled=false,malformedPage=false,exhaustedDb=false,rawStateRows=[];
 const items=[],seenRowKeys=new Set();
 const hasConstraintConflict=canonical.slotConflict||canonical.colorConflict||canonical.sizeConflict||canonical.sizeSystemConflict||canonical.ambiguous;

 if(hasConstraintConflict){
  rawStateRows=await Promise.resolve().then(()=>store.db('matchlatch_shopify_sync_state?shop=eq.'+STORE_DOMAIN)).catch(()=>[]);
  exhaustedDb=offset===0;
  nextOffset=null;
 }else{
  while(pagesScanned<scanCap&&items.length<PAGE_SIZE){
   const pageParams=new URLSearchParams(params);
   pageParams.set('offset',String(cursor));
   let rows;
   if(pagesScanned===0){
    [rows,rawStateRows]=await Promise.all([
     store.db('matchlatch_shopify_products?'+pageParams),
     Promise.resolve().then(()=>store.db('matchlatch_shopify_sync_state?shop=eq.'+STORE_DOMAIN)).catch(()=>[])
    ]);
   }else{
    rows=await store.db('matchlatch_shopify_products?'+pageParams);
   }
   pagesScanned+=1;
   if(!isValidCatalogPage(rows)){
    if(items.length===0)throw Error('malformed_catalog_response');
    malformedPage=true;
    exhaustedDb=false;
    nextOffset=null;
    break;
   }
   const pageRows=rows;
   if(pageRows.length===0){
    exhaustedDb=true;
    nextOffset=null;
    break;
   }
   const rowKeys=pageRows.map(r=>String(r?.variant_id||r?.data?.id||'')).filter(Boolean);
   const newRowKeys=rowKeys.filter(k=>!seenRowKeys.has(k));
   if(pagesScanned>1&&(rowKeys.length===0||newRowKeys.length===0)){
    scanStalled=true;
    nextOffset=null;
    break;
   }
   let consumed=0;
   for(let i=0;i<pageRows.length;i++){
    consumed=i+1;
    const row=pageRows[i];
    const rk=String(row?.variant_id||row?.data?.id||'');
    if(rk){
     if(seenRowKeys.has(rk))continue;
     seenRowKeys.add(rk);
    }
    if(row?.available!==true||row?.retired===true)continue;
    if(!row?.is_public||!publicationDecision(row,row.approval,now,purpose).eligible)continue;
    const evidence=row.approval,raw={...row.data,private:false,checkedAt:row.observed_at,shippingUsEligible:true,shippingEvidence:{kind:'reviewed_merchant_shipping',evidenceRef:evidence.evidenceRef,country:'US'}};
    if(raw.available!==true||typeof raw.variantId!=='string'||!raw.variantId.trim())continue;
    if(canonical.effectiveSizeSystem&&(typeof raw.sizeSystem!=='string'||raw.sizeSystem.toLowerCase()!==canonical.effectiveSizeSystem.toLowerCase()))continue;
    const record=normalizeRecord(raw,{provider:'shopify_storefront',permissions:{...evidence,fresh:true}});
    if(canonical.excludedColors.length&&canonical.excludedColors.includes(record.color.normalized))continue;
    if(canonical.titleTokens.length){
     const haystack=normalizeTerms([raw.title,raw.description,raw.brand,raw.sourceProductType,raw.sourceCategory].filter(Boolean).join(' ')).replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
     if(canonical.titleTokens.some(tok=>!new RegExp('(?:^| )'+escapeRegex(tok)).test(haystack)))continue;
    }
    const decision=evaluateRecord(record,canonical.evalQuery,{purpose,max,maxCents:canonical.effectiveMaxCents,maxExclusive:canonical.maxExclusive,size:canonical.effectiveSize,color:canonical.effectiveColor});
    if(!decision.matched)continue;
    items.push({...raw,url:raw.merchantProductUrl,private:false,discoveryProvider:'shopify_internal',saveAllowed:true,evaluationOnly:false,affiliateTracked:false,requiresMerchantVerification:true,aiProcessingAuthorized:false,classification:record.classification});
    if(items.length>=PAGE_SIZE)break;
   }
   if(items.length>=PAGE_SIZE){
    const moreRemain=consumed<pageRows.length||pageRows.length===PAGE_SIZE;
    nextOffset=moreRemain?cursor+consumed:null;
    exhaustedDb=!moreRemain;
    break;
   }
   if(pageRows.length<PAGE_SIZE){
    exhaustedDb=true;
    nextOffset=null;
    break;
   }
   cursor+=pageRows.length;
   nextOffset=cursor;
  }
 }

 const stateRow=Array.isArray(rawStateRows)&&isSyncStateRow(rawStateRows[0])?rawStateRows[0]:null;
 const lastFullRunAt=stateRow?validIsoTimestamp(stateRow.last_full_run,now):null;
 const withheld=input.needBy?items.length:0;
 const displayedItems=input.needBy?[]:items;
 const fullSyncAge=lastFullRunAt?now-Date.parse(lastFullRunAt):NaN;
 const fullSyncRecent=Number.isFinite(fullSyncAge)&&fullSyncAge<=SHOPIFY_FRESHNESS_WINDOW_MS;
 const fullSyncStale=Number.isFinite(fullSyncAge)&&fullSyncAge>SHOPIFY_FRESHNESS_WINDOW_MS;
 const searchExhaustive=!scanStalled&&!malformedPage&&offset===0&&exhaustedDb&&nextOffset===null;
 const incompletePagination=!input.needBy&&!scanStalled&&!malformedPage&&displayedItems.length===0&&(nextOffset!==null||offset>0);
 let hasStalePublicRow=false;
 if(!scanStalled&&!malformedPage&&!items.length&&!fullSyncRecent&&!fullSyncStale&&searchExhaustive){
  const staleRows=await Promise.resolve().then(()=>store.db('matchlatch_shopify_products?shop=eq.'+STORE_DOMAIN+'&is_public=eq.true&retired=eq.false&observed_at=lt.'+cutoffIso+'&select=observed_at&order=observed_at.desc&limit=1')).catch(()=>[]);
  hasStalePublicRow=Array.isArray(staleRows)&&staleRows.some(r=>{const ms=Date.parse(String(r?.observed_at||''));return Number.isFinite(ms)&&ms<now-SHOPIFY_FRESHNESS_WINDOW_MS;});
 }
 let freshnessStatus='unknown';
 if(scanStalled||malformedPage){
  freshnessStatus=fullSyncStale?'stale':'unknown';
 }else if(items.length>0){
  freshnessStatus=fullSyncRecent?'recent_verified_full_sync':'unknown';
 }else if(nextOffset!==null||offset>0||!searchExhaustive){
  freshnessStatus=fullSyncRecent?'recent_verified_full_sync':(fullSyncStale||hasStalePublicRow?'stale':'unknown');
 }else if(fullSyncRecent&&searchExhaustive){
  freshnessStatus='genuine_no_match';
 }else if(fullSyncStale||hasStalePublicRow){
  freshnessStatus='stale';
 }
 const freshness=buildShopperSafeFreshness({status:freshnessStatus,now,lastFullRunAt,observedTimestamps:displayedItems.map(item=>item.checkedAt),withheldByDeadline:Boolean(input.needBy&&items.length),incompletePagination,scanStalled,malformedResponse:malformedPage,searchExhaustive});
 const limitations=[];
 if(hasConstraintConflict)limitations.push('Selected filters conflict with your search request; neither text nor explicit constraints were silently relaxed.');
 if(input.needBy)limitations.push('Delivery deadlines are not independently verified. Clear the deadline to browse.');
 if(malformedPage)limitations.push('Catalog provider returned a malformed page before scan completion; only already-verified listings are shown and completeness is unverified.');
 if(scanStalled)limitations.push('Catalog pagination stalled on a repeated page before scan completion; exhaustive results could not be verified.');
 if(!input.needBy&&!scanStalled&&!malformedPage&&!displayedItems.length&&nextOffset!==null)limitations.push('No eligible listings matched in this scanned catalog batch; load more to check remaining catalog pages.');
 if(freshnessStatus==='stale')limitations.push('Approved Shopify catalog snapshot is stale (older than 26 hours); stale listings are withheld until a fresh sync completes.');
 if(freshnessStatus==='unknown'&&!scanStalled&&!malformedPage)limitations.push('Full Shopify catalog sync completeness has not been verified yet.');
 const shopifyInternalStatus=scanStalled?'stalled':malformedPage?'partial':displayedItems.length?'results':input.needBy?'empty':nextOffset!==null?'partial':freshnessStatus==='stale'?'stale':freshnessStatus==='unknown'?'unknown':'empty';
 const anomalousScan=Boolean(scanStalled||malformedPage);
 const scanState=anomalousScan
  ?'incomplete_anomalous'
  :nextOffset!==null
   ?'paginated'
   :(displayedItems.length===0&&freshnessStatus==='genuine_no_match'?'exhausted_empty':'complete');
 const incompleteReason=anomalousScan?(malformedPage?'malformed_catalog_response':'catalog_scan_stalled'):null;
 const message=input.needBy
  ?'0 approved Shopify listings shown because delivery deadlines are withheld.'
  :hasConstraintConflict
   ?'0 approved Shopify listings shown because your selected filters conflict with the request.'
   :malformedPage
    ?(displayedItems.length+' approved Shopify listings shown before the catalog provider returned a malformed page; completeness is unverified.')
    :scanStalled
     ?(displayedItems.length
      ?displayedItems.length+' approved Shopify listings shown before catalog pagination stalled on a repeated page; completeness is unverified.'
      :'0 approved Shopify listings shown because catalog pagination stalled on a repeated page; completeness is unverified.')
     :displayedItems.length
      ?displayedItems.length+' approved Shopify listings in this page. Prices and stock are source snapshots; checkout revalidation is required.'
      :nextOffset!==null
       ?'0 approved Shopify listings matched in this scanned batch; additional catalog pages remain.'
       :offset>0
        ?'No additional approved Shopify listings on this page.'
        :freshnessStatus==='stale'
         ?'0 approved Shopify listings shown. Catalog snapshot is stale (older than 26 hours).'
         :freshnessStatus==='unknown'
          ?'0 approved Shopify listings shown. Full catalog sync completeness is unverified.'
          :'0 approved Shopify listings match your selected constraints in the latest verified full sync.';
 return {
  items:displayedItems,
  nextOffset,
  offset,
  limit:PAGE_SIZE,
  criteria:{
   query:q,
   canonicalQuery:canonical.canonicalQuery,
   slot,
   max,
   maxCents:canonical.effectiveMaxCents,
   maxExclusive:canonical.maxExclusive,
   effectiveMaxInclusiveCents:canonical.effectiveInclusiveMaxCents,
   size:canonical.effectiveSize,
   sizeSystem:canonical.effectiveSizeSystem,
   color:canonical.effectiveColor,
   brand:canonical.effectiveBrand,
   productType:canonical.productType,
   excludedColors:canonical.excludedColors,
   currency:'USD'
  },
  freshness,
  sources:{
   shopifyInternal:{status:shopifyInternalStatus,count:displayedItems.length,live:false,scope:'owner_approved_internal_inventory'},
   shopify:{status:'disabled',count:0,live:false,scope:'global_discovery_requires_separate_permission'},
   awin:{status:'disabled',count:0,live:false,scope:'frozen_shopify_first_phase'}
  },
  allFailed:false,
  scanState,
  incompleteReason,
  scanStalled:Boolean(scanStalled),
  malformedResponse:Boolean(malformedPage),
  constraintConflict:Boolean(hasConstraintConflict),
  partial:Boolean(scanStalled||malformedPage||(!displayedItems.length&&nextOffset!==null)),
  model:null,
  aiProcessing:false,
  deliveryFilter:{active:Boolean(input.needBy),withheld},
  limitations,
  message,
  checkedAt:freshness.assessedAt
 };
}
