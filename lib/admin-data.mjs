import {periodWindow,summarizeCatalog,summarizeAccounts,summarizeSaved,summarizeAI,summarizeImports,summarizeShopify,summarizeTraffic,summarizeSubscriptions,unavailableMetrics} from './admin-metrics.mjs';
import {createSyncStore,syncConfigurationDiagnostics} from './shopify-sync-store.mjs';
import {buildSupabaseServiceHeaders} from './customer-target-selector.mjs';
const MAX_ERROR_BYTES=16384;
async function readErrorCodeBounded(response){
 const declared=Number(response.headers?.get?.('content-length'));
 if(Number.isFinite(declared)&&declared>MAX_ERROR_BYTES){
  await response.body?.cancel?.().catch(()=>{});
  return {code:'',overflow:true};
 }
 const reader=response.body?.getReader?.();
 if(!reader){
  return {code:'',overflow:false};
 }
 let size=0,overflow=false;const chunks=[];
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   const chunk=value instanceof Uint8Array?value:new Uint8Array(value);
   size+=chunk.byteLength;
   if(size>MAX_ERROR_BYTES){overflow=true;break;}
   chunks.push(chunk);
  }
 }finally{
  await reader.cancel().catch(()=>{});
 }
 if(overflow)return {code:'',overflow:true};
 try{
  const text=Buffer.concat(chunks).toString('utf8');
  const parsed=text?JSON.parse(text):null;
  return {code:typeof parsed?.code==='string'?parsed.code:'',overflow:false};
 }catch{
  return {code:'',overflow:false};
 }
}
async function readJSON(response){
 if(!response.ok){
  const {code,overflow}=await readErrorCodeBounded(response);
  if(!overflow&&(response.status===404||code==='PGRST205'||code==='42P01'))throw Error('schema_absent');
  throw Error('source_unavailable');
 }
 const declared=Number(response.headers?.get?.('content-length'));
 if(Number.isFinite(declared)&&declared>2*1024*1024){
  await response.body?.cancel?.().catch(()=>{});
  throw Error('source_too_large');
 }
 const reader=response.body.getReader();let size=0;const chunks=[];try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024)throw Error('source_too_large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function collectMetrics({base,key,days=7,now=new Date(),fetcher=fetch,env={}}){
 const w=periodWindow(days,now),deadline=AbortSignal.timeout(14000),headers=buildSupabaseServiceHeaders(key);
 const request=path=>fetcher(base+path,{headers,cache:'no-store',redirect:'error',signal:deadline}).then(readJSON);
 const paged=async(path,auth=false)=>{let rows=[];const size=500;for(let page=0;page<10;page++){const data=await request(path+(path.includes('?')?'&':'?')+(auth?'page='+(page+1)+'&per_page='+size:'offset='+page*size+'&limit='+size));const part=auth?data.users:data;if(!Array.isArray(part)||part.length>size)throw Error('invalid_page');rows.push(...part);if(part.length<size)return rows;}throw Error('row_limit');};
 const stamp=encodeURIComponent(new Date(Math.min(w.previousStart,w.monthStart)).toISOString());
 let rawAccounts=null,rawSaved=null,rawAI=null,aiSchemaAbsent=false;
 const jobs={
  catalog:()=>paged('/rest/v1/matchlatch_awin_products?select=slot,merchant_name,is_public,available,shipping_us_eligible,valid_until,feed_imported_at,size,image_url&order=advertiser_id.asc,source_variant_id.asc').then(r=>summarizeCatalog(r,w)),
  accounts:()=>paged('/auth/v1/admin/users',true).then(r=>{rawAccounts=r;return summarizeAccounts(r,w);}),
  saved:()=>paged('/rest/v1/matchlatch_records?select=user_id,kind,is_deleted,updated_at&order=user_id.asc,kind.asc,record_id.asc').then(r=>{rawSaved=r;return summarizeSaved(r,w);}),
  ai:()=>paged('/rest/v1/matchlatch_ai_usage?select=created_at,reserved_usd,input_tokens,output_tokens,actual_usd,outcome,operation,search_calls&created_at=gte.'+stamp+'&order=created_at.asc,id.asc').then(r=>{rawAI=r;return summarizeAI(r,w);}),
  imports:()=>paged('/rest/v1/matchlatch_awin_import_runs?select=started_at,finished_at,status,total,inserted,updated,unchanged,removed,error&order=started_at.desc,id.desc').then(r=>summarizeImports(r,w))
 };
 const shopifyPromise=(async()=>{
  if(!syncConfigurationDiagnostics(env).configurationGuardPassed){
   return ['shopify',{status:'unavailable',reason:'Isolated Shopify Preview sync database is not configured in this environment; no zero total substituted.',metrics:[],series:[]}];
  }
  try{
   const statusData=await createSyncStore({env,fetcher}).status();
   return ['shopify',summarizeShopify(statusData,w)];
  }catch{
   return ['shopify',{status:'unavailable',reason:'Isolated Shopify Preview sync source unavailable; no zero total substituted.',metrics:[],series:[]}];
  }
 })();
 const [baseEntries,shopifyEntry]=await Promise.all([
  Promise.all(Object.entries(jobs).map(async([name,job])=>{try{return [name,await job()];}catch(e){if(e.message==='schema_absent'){if(name==='ai')aiSchemaAbsent=true;return [name,{status:'schema_absent',schemaAbsent:true,reason:'Metrics schema or table is absent on this customer target; no zero total substituted.',metrics:[],series:[]}];}return [name,{status:'unavailable',reason:e.message==='row_limit'?'Dataset exceeds 5,000-row reporting limit; aggregate source required.':'Source unavailable; no zero or partial total substituted.',metrics:[],series:[]}];}})),
  shopifyPromise
 ]);
 const sectionMap=Object.fromEntries(baseEntries);
 const trafficSummary=(rawAccounts&&rawSaved&&(rawAI!==null||aiSchemaAbsent))
  ?summarizeTraffic({users:rawAccounts,aiRows:rawAI||[],savedRows:rawSaved},w)
  :null;
 if(trafficSummary&&aiSchemaAbsent&&rawAI===null){
  trafficSummary.note='AI usage schema absent on this target; traffic reflects verified account and saved-record activity only (AI usage unavailable, not zeroed silently).';
  trafficSummary.aiSchemaAbsent=true;
 }
 const orderedSections={
  shopify:shopifyEntry[1],
  catalog:sectionMap.catalog,
  accounts:sectionMap.accounts,
  traffic:trafficSummary
   ||{status:'unavailable',reason:'Underlying account, saved-record, or AI usage source unavailable; no partial traffic total substituted.',metrics:[],series:[]},
  saved:sectionMap.saved,
  ai:sectionMap.ai,
  imports:sectionMap.imports,
  subscriptions:summarizeSubscriptions()
 };
 return {version:2,environment:'preview',generatedAt:now.toISOString(),period:{days,start:new Date(w.start).toISOString(),end:now.toISOString(),previousStart:new Date(w.previousStart).toISOString(),timezone:'UTC'},sections:orderedSections,unavailable:unavailableMetrics,note:'Read-only Preview metrics. Exports contain aggregates only. Future subscription metrics are labeled future and not billed. Current snapshots and latest-update timestamps are not historical event analytics.'};
}
