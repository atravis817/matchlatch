import test from 'node:test';
import assert from 'node:assert/strict';
import {POST} from '../api/style.mjs';
import {modelJSON} from '../lib/styling-engine.mjs';
import {normalizeProduct} from '../lib/shopify-sync.mjs';
import {product} from './shopify-sync-fixture.mjs';
import {installSyntheticTestBindingHookOnce,sha256Hex} from '../lib/customer-target-selector.mjs';
import {acceptsCode} from '../lib/research-route.mjs';
const syntheticBinding={bindingId:'synthetic-studio-user-ai-binding-v1',environment:'preview',projectRef:'fixture',supabaseUrl:'https://fixture.supabase.co',publishableKeySha256:sha256Hex('sb_publishable_synthetic'),serviceKeySha256:sha256Hex('sb_secret_mockonly'),allowedPurposes:['customer_public','customer_accounting_rpc']};
installSyntheticTestBindingHookOnce({getActiveBinding:()=>syntheticBinding,isBrandedSyntheticBinding:b=>b===syntheticBinding});
// Prop-P0 contract (84df52d "accounting is not cleared"; owner-named in b94a468 as the
// "503 ACCOUNTING_NOT_CLEARED contract"): paidAIUnavailable() holds every ai:true Studio
// request fail-closed until a separately reviewed provider/billing accounting integration
// is cleared. The hold fires after input normalization and before catalog retrieval,
// beta evaluation, reservation, provider and settlement. ai:false catalog requests are
// unaffected and still exercise the deterministic catalog path.

function approvedRow(){
 // Fixture shape (b94a468 "fixture shapes"): a plain shirt listing so the studio
 // prompt "blue shirt" classifies to productType 'shirt' under the current taxonomy.
 const p=product();p.title='Blue Shirt 1';p.productType='shirt';p.description='Cotton shirt';
 const r=normalizeProduct(p,{observedAt:new Date().toISOString()})[0];
 r.is_public=true;r.approval={sourceAuthorized:true,displayAuthorized:true,recommendationAuthorized:true,imageRights:true,supplierVerified:true,channelVerified:true,usShippingVerified:true,supplierId:'synthetic-supplier',channelId:'synthetic-channel',evidenceRef:'synthetic-only',expiresAt:'2030-01-01T00:00:00Z',materialHash:r.material_hash,vendor:r.brand,productIds:[r.product_id]};return r;
}
const envelope=()=>({prompt:'blue shirt up to $100',manualPreferences:{size:'S'},savedDefaults:{max:200},confirmedResolutions:{}});
const interpretation=()=>({slots:['shirt'],budget:100,colors:['blue'],brands:[],anchor:null});
let serial=0;
async function scenario(body={},options={}){
 const env={...process.env},original=globalThis.fetch,calls=[];
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SHOPIFY_FIRST_PHASE:'true',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly',MATCHLATCH_SHOPIFY_PREVIEW_SUPABASE_URL:'https://lqxeizvrdxuhzvipmlkl.supabase.co',MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY:'synthetic',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'synthetic',MATCHLATCH_STYLING_MODEL:'gpt-5.4-mini',MATCHLATCH_BETA_CODE:'synthetic-private-beta-only',...options.config});
 globalThis.fetch=async(url,opts={})=>{
  url=String(url);const payload=opts.body?JSON.parse(opts.body):null;calls.push({url,payload,opts});
  if(url.endsWith('/auth/v1/user'))return Response.json({id:'synthetic-account',is_anonymous:false});
  if(url.endsWith('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});
  if(url.includes('matchlatch_records?'))return Response.json([]);
  if(url.includes('matchlatch_shopify_sync_state?'))return Response.json([]);
  if(url.includes('matchlatch_shopify_products?'))return url.includes('&limit=1')?Response.json([]):Response.json(options.rows??[approvedRow()]);
  if(url.endsWith('/rpc/matchlatch_ai_reserve'))return options.reserveError?new Response('',{status:503}):Response.json(options.quota??{allowed:true,usage_id:'synthetic-reservation'});
  if(url.endsWith('/rpc/matchlatch_ai_meter'))return options.meterError?new Response('',{status:503}):Response.json(null);
  if(url==='https://api.openai.com/v1/responses'){
   if(options.abort)throw new DOMException('Synthetic timeout','TimeoutError');
   if(options.providerError)return new Response('sensitive provider details',{status:429});
   return Response.json({status:options.status??'completed',...(options.noUsage?{}:{usage:{input_tokens:70,output_tokens:25}}),output:[{type:'message',content:[{type:'output_text',text:options.output??JSON.stringify(interpretation())}]}]});
  }
  throw Error('Unexpected external destination');
 };
 try{
  const raw=body.raw??JSON.stringify({consent:true,ai:true,betaCode:'synthetic-private-beta-only',studioRequest:envelope(),...body});
  const response=await POST(new Request('https://fixture.test/api/style',{method:'POST',headers:{...(options.guest?{}:{authorization:'Bearer '+'s'.repeat(60)}),'x-forwarded-for':'user-ai-'+serial++,origin:options.origin??'https://fixture.test'},body:raw}));
  return {status:response.status,data:await response.json(),calls};
 }finally{process.env=env;globalThis.fetch=original;}
}
const provider=r=>r.calls.filter(c=>c.url.includes('api.openai.com'));
const rpc=(r,name)=>r.calls.filter(c=>c.url.endsWith('/rpc/matchlatch_ai_'+name));
const catalogCalls=r=>r.calls.filter(c=>c.url.includes('matchlatch_shopify_products?')||c.url.includes('matchlatch_records?'));
// The accounting hold contract: fail-closed 503 with zero catalog reads, reservations,
// provider calls, settlement and payload egress for any ai:true request.
const held=r=>{
 assert.equal(r.status,503);
 assert.equal(r.data.code,'ACCOUNTING_NOT_CLEARED');
 assert.equal(r.data.aiSkipped,'accounting_unavailable');
 assert.equal(r.data.aiProcessing,false);
 assert.equal(r.data.model,null);
 assert.ok(!r.data.products);
 assert.equal(catalogCalls(r).length,0);
 assert.equal(provider(r).length,0);
 assert.equal(rpc(r,'reserve').length,0);
 assert.equal(rpc(r,'meter').length,0);
};

test('combined Shopify search is held fail-closed by the accounting gate before catalog, reservation, model or settlement',async()=>{
 const studioRequest=envelope(),before=structuredClone(studioRequest),r=await scenario({studioRequest});
 held(r);
 assert.deepEqual(studioRequest,before);
 assert.ok(!JSON.stringify(r.data).includes('Fixture supplier'));
 assert.ok(!JSON.stringify(r.data).includes('gid://'));
 assert.ok(!JSON.stringify(r.data).includes('shopify.com'));
 assert.ok(!JSON.stringify(r.data).includes('synthetic-private-beta-only'));
});
for(const [name,studioRequest] of Object.entries({prompt:{prompt:'blue shirt up to $100 size S'},manual:{manualPreferences:{slot:'shirt',color:'blue',max:'100',size:'S'}},defaults:{savedDefaults:{slot:'shirt',color:'blue',max:100,size:'S'}},override:{manualPreferences:{slot:'shirt',color:'blue',max:100,size:'S'},savedDefaults:{max:200,color:'red'}}}))test(`${name} input normalizes then holds fail-closed before reservation and model`,async()=>{
 const r=await scenario({studioRequest});held(r);
});
for(const [name,body,status] of [
 // Contract v2 (Patch A3, 84df52d): prompt/manual budget conflicts intersect and subtype nouns map to
 // supported product types, so these no longer raise 422 in normalization; the accounting hold (49)
 // then fails the request closed. Photo/deadline/fit remain normalization rejections (422).
 ['conflict',{studioRequest:{prompt:'shirt up to $100',manualPreferences:{max:90}}},503],
 ['photo',{studioRequest:{...envelope(),photoContext:{useUploadedPhoto:true}}},422],
 ['image',{image:'data:image/jpeg;base64,/9j/AA=='},503],
 ['deadline',{studioRequest:{...envelope(),manualPreferences:{needBy:'tomorrow'}}},422],
 ['fit',{studioRequest:{...envelope(),manualPreferences:{fit:'slim'}}},422],
 ['subtype',{studioRequest:{prompt:'blue polo up to $100'}},503],
 ['malformed',{raw:'{'},400],['null',{raw:'null'},400],['consent',{consent:false},400]
])test(`${name} blocks before reservation or model`,async()=>{const r=await scenario(body);assert.equal(r.status,status);assert.equal(provider(r).length,0);assert.equal(rpc(r,'reserve').length,0);});
test('guest, origin, empty inventory and AI opt-out never invoke the model',async()=>{
 assert.equal((await scenario({}, {guest:true})).status,401);assert.equal((await scenario({}, {origin:'https://other.test'})).status,403);
 const empty=await scenario({}, {rows:[]});held(empty);
 const guided=await scenario({ai:false});assert.equal(guided.status,200);assert.equal(guided.data.mode,'catalog');assert.equal(provider(guided).length,0);
});
test('reservation outcomes are never reached while the accounting hold precedes reserve; provider is never invoked',async()=>{
 for(const quota of [{allowed:false},{allowed:'true',usage_id:'fake'},{allowed:true}]){const r=await scenario({}, {quota});held(r);}
 const r=await scenario({}, {reserveError:true});held(r);
});
for(const [name,options] of Object.entries({malformed:{output:'{'},incomplete:{status:'incomplete'},wrongCategory:{output:JSON.stringify({...interpretation(),slots:['watch']})},relaxedBudget:{output:JSON.stringify({...interpretation(),budget:101})},inventedBrand:{output:JSON.stringify({...interpretation(),brands:['Gucci']})},missingUsage:{noUsage:true},timeout:{abort:true},provider:{providerError:true}}))test(`${name} is held fail-closed with zero provider and settlement activity`,async()=>{
 const r=await scenario({},options);held(r);assert.ok(!JSON.stringify(r.data).includes('sensitive'));
});
test('settlement is never attempted while accounting is not cleared',async()=>{const r=await scenario({}, {meterError:true});held(r);assert.ok(!/usage could not be confirmed/.test(r.data.error));});
test('untrusted provider schema variants never reach a model or metering while accounting is not cleared',async()=>{
 for(const value of [null,[],{...interpretation(),budget:'100'},{...interpretation(),extra:true},{...interpretation(),colors:['red']},{...interpretation(),slots:['shirt','shirt']},{...interpretation(),brands:[{}]},{...interpretation(),anchor:'invalid'}]){
  const r=await scenario({}, {output:JSON.stringify(value)});held(r);
 }
});
test('confirmed resolution and soft context stay input-side only; the request is held before transmission',async()=>{
 const studioRequest={prompt:'blue shirt up to $90',manualPreferences:{max:'100.00',size:'S',occasion:'Work',style:'Casual'},savedDefaults:{max:200},confirmedResolutions:{max:100}};
 const before=structuredClone(studioRequest),r=await scenario({studioRequest});
 held(r);assert.deepEqual(studioRequest,before);
 assert.ok(!JSON.stringify(r.data).includes('Work'));
});
test('denied source, stale/over-budget/wrong size/color variants cannot supply AI coverage',async()=>{
 // Exercises the deterministic catalog path (ai:false); under the accounting hold ai:true
 // requests never reach catalog retrieval at all (asserted by held() throughout).
 for(const transform of [r=>{r.approval.recommendationAuthorized=false;},r=>{r.observed_at='2000-01-01T00:00:00Z';},r=>{r.data.price=101;r.price_usd=101;},r=>{r.data.size='M';},r=>{r.data.color='Blue/Pink';}]){
  const row=approvedRow();transform(row);const r=await scenario({ai:false}, {rows:[row]});assert.equal(r.status,200);assert.equal(r.data.products.length,0);assert.equal(provider(r).length,0);
 }
});
test('pre-aborted model request never contacts provider',async()=>{
 const env={...process.env},f=globalThis.fetch;process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY='synthetic';let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Forbidden');};
 try{await assert.rejects(modelJSON({query:'shirt',signal:AbortSignal.abort()}));assert.equal(calls,0);}finally{process.env=env;globalThis.fetch=f;}
});

// The route evaluates the beta gate only for ai:true after the accounting hold, so these
// variants assert the reachable contract (hold precedes reserve/provider/catalog) and the
// strict beta-code validation itself is covered by the acceptsCode unit test below.
for(const [name,body,config] of [
 ['missing',{betaCode:undefined},{}],['wrong',{betaCode:'wrong'},{}],
 ['unconfigured',{}, {MATCHLATCH_BETA_CODE:undefined}],['empty configuration',{}, {MATCHLATCH_BETA_CODE:''}],
 ['short configuration',{betaCode:'short'}, {MATCHLATCH_BETA_CODE:'short'}],
 ['non-string',{betaCode:123},{}],['oversized',{betaCode:'x'.repeat(257)},{}],
 ['whitespace altered',{betaCode:' synthetic-private-beta-only'},{}]
])test(`private beta ${name} denies AI before reserve/provider`,async()=>{
 const r=await scenario(body,{config});held(r);
 assert.equal(rpc(r,'reserve').length,0);assert.equal(provider(r).length,0);assert.equal(rpc(r,'meter').length,0);
});
test('private beta validation remains strict for every malformed code and configuration (unit coverage for the held route gate)',()=>{
 const good='synthetic-private-beta-only';
 assert.equal(acceptsCode(good,good),true);
 for(const [given,expected] of [[undefined,good],[good,undefined],[good,''],['short',good],[good,'short'],[123,good],[good+'x',good],[good+' ',good],[' '+good,good],[good,good.toUpperCase()],['',good],[good,good+'x']])
  assert.equal(acceptsCode(given,expected),false,given+'|'+expected);
 assert.equal(acceptsCode(good.repeat(10),good),false);
});
test('explicit permitted beta code is still held fail-closed before reservation, model and settlement',async()=>{
 const r=await scenario({betaCode:'synthetic-private-beta-only'});held(r);
 assert.ok(!JSON.stringify(r.data).includes('synthetic-private-beta-only'));
});
test('explicit catalog-only choice needs no beta configuration or reservation',async()=>{
 const r=await scenario({ai:false,betaCode:undefined},{config:{MATCHLATCH_BETA_CODE:undefined}});
 assert.equal(r.status,200);assert.equal(r.data.mode,'catalog');assert.equal(r.data.products.length,1);
 assert.equal(rpc(r,'reserve').length,0);assert.equal(provider(r).length,0);
});
