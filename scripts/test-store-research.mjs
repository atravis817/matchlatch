import {test} from 'node:test';
import assert from 'node:assert/strict';
import {POST} from '../api/discover.mjs';
import {POST as commercePOST} from '../api/commerce.mjs';
import {createResearch,extractResearch} from '../lib/commerce-discovery.mjs';
import {parseCommerceCriteria} from '../lib/commerce-intelligence.mjs';
import {researchInput} from '../lib/research-route.mjs';
import {requestResearch} from '../research-client.mjs';
import {installSyntheticTestBindingHookOnce,sha256Hex} from '../lib/customer-target-selector.mjs';
const syntheticBinding={bindingId:'synthetic-store-research-v1',environment:'preview',projectRef:'fixture',supabaseUrl:'https://fixture.supabase.co',publishableKeySha256:sha256Hex('sb_publishable_synthetic'),serviceKeySha256:sha256Hex('sb_secret_mockonly'),allowedPurposes:['customer_public','customer_accounting_rpc']};
installSyntheticTestBindingHookOnce({getActiveBinding:()=>syntheticBinding,isBrandedSyntheticBinding:b=>b===syntheticBinding});
let ipSerial=0;const xfwd=()=>({'x-vercel-forwarded-for':'192.0.2.'+(100+ipSerial++)});
const code='synthetic-beta-code-only',id='00000000-0000-0000-0000-000000000001';
const query={q:'white shoes',max:100,size:'10',slot:'shoes',consent:true,betaCode:code};
const account={user:{id:'synthetic-account'},access_token:'a'.repeat(60)};
const criteria=parseCommerceCriteria({query:'white shoes',size:'10',max:100});
const provider=()=>({status:'completed',usage:{input_tokens:200,output_tokens:30},output:[
 {type:'web_search_call',status:'completed',action:{type:'search',sources:[{url:'https://www.gap.com/browse/product.do?pid=123&utm_source=x',title:'Fixture Gap reference'}]}},
 {type:'message',content:[{type:'output_text',text:'Untrusted prose',annotations:[{type:'url_citation',url:'https://nordstrom.com/s/fixture/123',title:'Fixture citation'}]}]}
]});
function request(body=query,headers={}){return new Request('https://fixture.test/api/discover',{method:'POST',headers:{authorization:'Bearer '+account.access_token,'x-forwarded-for':'research-'+(++request.count),...xfwd(),...headers},body:JSON.stringify(body)});}
request.count=0;
async function isolated(fn){
 const env={...process.env},fetcher=globalThis.fetch;
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_BETA_CODE:code,MATCHLATCH_PREVIEW_OPENAI_API_KEY:'synthetic-key',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 try{await fn();}finally{process.env=env;globalThis.fetch=fetcher;}
}
function transport({auth=true,quota={allowed:true,usage_id:id},meterError=false,data=provider(),providerError=false}={}){
 const calls=[];
 globalThis.fetch=async(url,options={})=>{
  calls.push({url:String(url),options});
  if(String(url).includes('matchlatch_rate_limit_check'))return Response.json({allowed:true});
  if(String(url).endsWith('/auth/v1/user'))return Response.json(auth?{id:account.user.id}:{error:'denied'},{status:auth?200:401});
  if(String(url).includes('matchlatch_commerce_reserve')){if(quota instanceof Error)throw quota;return Response.json(quota);}
  if(String(url).includes('matchlatch_commerce_meter')){if(meterError)throw Error('private database error');return Response.json(null);}
  if(String(url)==='https://api.openai.com/v1/responses'){if(providerError)throw Error('private upstream error');return Response.json(data);}
  if(String(url).includes('/matchlatch_awin_products?'))return Response.json([]);
  throw Error('Unexpected endpoint '+url);
 };return calls;
}
test('actual Store route rejects origin, environment, beta, auth and consent before any paid request',()=>isolated(async()=>{
 for(const [kind,status]of [['origin',403],['production',503],['beta',403],['auth',401],['consent',400]]){
  process.env.VERCEL_ENV=kind==='production'?'production':'preview';
  const calls=transport({auth:kind!=='auth'});
  const r=await POST(request({...query,...(kind==='beta'?{betaCode:'wrong'}:{}),...(kind==='consent'?{consent:false}:{})},kind==='origin'?{origin:'https://other.test'}:{}));
  assert.equal(r.status,status,kind);assert.ok(calls.every(c=>c.url.endsWith('/auth/v1/user')));
 }
}));
test('actual route rejects malformed and oversized bodies without a provider call',()=>isolated(async()=>{
 const calls=transport();
 for(const body of [null,[],{...query,q:'a'},{...query,max:-1},{...query,size:{private:'data'}}])assert.equal((await POST(request(body))).status,400);
 assert.equal((await POST(request({...query,profile:'x'.repeat(4500)}))).status,413);
 assert.equal(calls.length,0);
}));
test('actual Store route fails closed before provider input, reservation or citation handling',()=>isolated(async()=>{
 const calls=transport();const r=await POST(request({...query,q:'white shoes route integration',profile:{notes:'PRIVATE_NOTES'},image:'PRIVATE_IMAGE',zip:'12345',country:'CA',model:'unapproved'}));
 // Prop-P0 (84df52d; b94a468 "503 ACCOUNTING_NOT_CLEARED contract"): paid research is held
 // fail-closed before any provider request, reservation, meter or catalog read.
 // Coverage note: the single indexed policy request shape (model, max_tool_calls, allowed
 // domains, exact input bytes) and C3 citation retention are unreachable until accounting
 // is cleared; private-extra stripping stays covered by the researchInput unit test below.
 assert.equal(r.status,503);const data=await r.json();
 assert.equal(data.mode,'research_only');assert.equal(data.researchStatus,'accounting_unavailable');assert.equal(data.code,'ACCOUNTING_NOT_CLEARED');
 assert.deepEqual(data.sources,[]);assert.deepEqual(data.retailResearch,[]);assert.equal(data.canAddToCart,false);assert.equal(data.summary,'');
 assert.ok(!JSON.stringify(data).includes('PRIVATE'));
 assert.equal(calls.filter(c=>c.url.includes('api.openai.com')).length,0);
 assert.equal(calls.filter(c=>c.url.includes('reserve')).length,0);
 assert.equal(calls.filter(c=>c.url.includes('meter')).length,0);
 assert.equal(calls.some(c=>c.url.includes('matchlatch_awin_products')),false);
}));
test('actual commerce route fails closed before the bounded research path',()=>isolated(async()=>{
 const calls=transport();const r=await commercePOST(new Request('https://fixture.test/api/commerce',{method:'POST',headers:{authorization:'Bearer '+account.access_token,'x-forwarded-for':'commerce-path',...xfwd()},body:JSON.stringify({query:'white shoes commerce integration',max:100,allowExternal:true,consent:true,betaCode:code})}));
 // 84df52d: paid research/accounting is held and feed catalog retrieval is rejected outside
 // Production, so the combined route fails closed with zero provider, reserve or meter traffic.
 // Coverage note: researchStatus 'searched' with one reservation is unreachable until cleared.
 assert.equal(r.status,503);const d=await r.json();assert.equal(d.error,'Shopping intelligence is unavailable. Catalog search remains available.');
 assert.equal(calls.filter(c=>c.url.includes('api.openai.com')||c.url.includes('reserve')||c.url.includes('meter')||c.url.includes('matchlatch_awin_products')).length,0);
}));
test('actual Store route fails closed before reservation, provider or settlement while accounting is held',()=>isolated(async()=>{
 for(const [index,opts]of [
  [1,{quota:{allowed:false}}],
  [2,{quota:Error('private meter detail')}],
  [3,{quota:{allowed:true}}],
  [4,{meterError:true}]
 ]){
  const calls=transport(opts);const r=await POST(request({...query,q:'white shoes failure '+index}));
  // Prop-P0 (84df52d): reservation denial/error, malformed quota and settlement failure are
  // all unreachable behind the accounting hold — every variant fails closed with zero paid
  // traffic. Coverage note: 429 budget_or_rate_limit, meter_unavailable and settlement_failed
  // route states are unreachable until accounting is cleared.
  assert.equal(r.status,503);const d=await r.json();
  assert.equal(d.researchStatus,'accounting_unavailable');assert.equal(d.code,'ACCOUNTING_NOT_CLEARED');assert.deepEqual(d.sources,[]);
  assert.equal(calls.filter(c=>c.url.includes('api.openai.com')).length,0);
  assert.equal(calls.filter(c=>c.url.includes('reserve')).length,0);
  assert.equal(calls.filter(c=>c.url.includes('meter')).length,0);
  assert.ok(!JSON.stringify(d).includes('private'));
 }
}));
test('provider configuration state stays behind the accounting hold and still fails closed',()=>isolated(async()=>{
 delete process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY;let calls=transport();let r=await POST(request({...query,q:'white shoes unconfigured'}));assert.equal(r.status,503);let d=await r.json();assert.equal(d.researchStatus,'accounting_unavailable');assert.equal(d.code,'ACCOUNTING_NOT_CLEARED');assert.equal(calls.filter(c=>c.url.includes('api.openai.com')).length,0);
 process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY='synthetic-key';
 calls=transport({providerError:true});r=await POST(request({...query,q:'white shoes provider error'}));assert.equal(r.status,503);d=await r.json();assert.equal(d.researchStatus,'accounting_unavailable');assert.equal(calls.filter(c=>c.url.includes('api.openai.com')||c.url.includes('meter')).length,0);
 const empty=provider();empty.output[0].action.sources=[];empty.output[1].content[0].annotations=[];
 transport({data:empty});r=await POST(request({...query,q:'white shoes empty result'}));assert.equal(r.status,503);d=await r.json();assert.equal(d.researchStatus,'accounting_unavailable');
 // Coverage note: the not_configured vs failed_catalog_fallback vs searched distinction is
 // unreachable until paid accounting is cleared.
}));
test('invalid usage/tool responses never settle, cache or charge while accounting is held',async()=>{
 for(const mutate of [d=>delete d.usage,d=>d.usage.output_tokens=-1,d=>d.usage.output_tokens=301,d=>d.output[0].status='failed',d=>d.output.push(d.output[0]),d=>d.status='incomplete',d=>d.error={message:'private'}]){
  const data=provider();mutate(data);let paid=0;const settlements=[];
  const research=createResearch({env:()=>({VERCEL_ENV:'preview',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture'}),fetcher:async()=>{paid++;return Response.json(data);},call:async(name,body,options)=>{assert.equal(options.retries,0);if(name.endsWith('reserve'))return {allowed:true,usage_id:id};settlements.push(body);return null;}});
  // Prop-P0 (84df52d): no provider request and no settlement occurs under the accounting hold,
  // for valid or invalid usage/tool responses alike. Coverage note: the one-settlement-
  // per-invalid-response sequencing is unreachable until accounting is cleared.
  for(let i=0;i<2;i++)assert.equal((await research(criteria,'fixture-user')).status,'accounting_unavailable');
  assert.equal(paid,0);assert.equal(settlements.length,0);
 }
});
test('research cache and reservations stay closed while accounting is held',async()=>{
 let paid=0,reserved=0;
 const research=createResearch({env:()=>({VERCEL_ENV:'preview',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture'}),fetcher:async()=>{paid++;return Response.json(provider());},call:async(name)=>name.endsWith('reserve')?(reserved++,{allowed:true,usage_id:id}):null});
 // Prop-P0 (84df52d): no search, no cache population and no reservation under the hold.
 // Coverage note: searched→cache_hit identity bounding is unreachable until accounting clears.
 assert.equal((await research(criteria,'one')).status,'accounting_unavailable');
 assert.equal((await research(criteria,'one')).status,'accounting_unavailable');
 assert.equal((await research(criteria,'two')).status,'accounting_unavailable');
 assert.equal(paid,0);assert.equal(reserved,0);
});
test('source policy rejects spoofed/unapproved and non-product citations; message without observed tool is empty',()=>{
 const d=provider();d.output[0].action.sources.push(...['https://uniqlo.com/us/product/1','https://evil.test/p/1','https://nordstrom.com.evil.test/s/a','https://gap.com/browse/search.do?pid=1','https://nordstrom.com/checkout/1'].map(url=>({url})));
 assert.equal(extractResearch(d).length,2);d.output.shift();assert.deepEqual(extractResearch(d),[]);
 const input=researchInput({...query,profile:{notes:'private'},image:'private',zip:'12345'});assert.equal(input.profile,undefined);assert.equal(input.zip,undefined);assert.equal(input.image,undefined);
});
test('Store consumer requires consent and auth and sends no profile, ZIP or image fields',async()=>{
 let calls=0;const options={session:async()=>account,fetcher:async(url,opts)=>{calls++;assert.equal(url,'/api/discover');assert.equal(opts.headers.Authorization,'Bearer '+account.access_token);assert.deepEqual(Object.keys(JSON.parse(opts.body)).sort(),['betaCode','consent','max','q','size','slot']);return Response.json({mode:'research_only',canAddToCart:false,sources:[]});}};
 await assert.rejects(requestResearch({...query,query:query.q,consent:false},options),/consent/);assert.equal(calls,0);
 await assert.rejects(requestResearch({...query,query:query.q},{...options,session:async()=>null}),/Sign in/);assert.equal(calls,0);
 await requestResearch({...query,query:query.q,profile:'private',image:'private',zip:'12345'},options);assert.equal(calls,1);
});
test('Store consumer discards stale search/account results and never reflects private upstream errors',async()=>{
 let reads=0;const opts={session:async()=>++reads===1?account:{...account,user:{id:'other-account'}},fetcher:async()=>Response.json({mode:'research_only',canAddToCart:false})};
 assert.equal(await requestResearch({...query,query:query.q},opts),null);
 await assert.rejects(requestResearch({...query,query:query.q},{session:async()=>account,fetcher:async()=>Response.json({error:'private stack key'},{status:503})}),e=>!e.message.includes('private stack'));
});

test('selected category never reaches the provider while accounting is held',()=>isolated(async()=>{
 const calls=transport();
 for(const slot of ['shirt','jacket']){
  const r=await POST(request({...query,q:'oversized relaxed',slot}));assert.equal(r.status,503);
  assert.equal((await r.json()).researchStatus,'accounting_unavailable');
 }
 // Coverage note: per-category provider input and cache identity separation is unreachable
 // until accounting is cleared; under the hold there is zero provider traffic at all.
 assert.equal(calls.filter(c=>c.url.includes('api.openai.com')).length,0);
}));

test('commerce cannot bypass research beta gate with a valid account and consent',()=>isolated(async()=>{
 for(const betaCode of [undefined,'wrong']){const calls=transport();
 const r=await commercePOST(new Request('https://fixture.test/api/commerce',{method:'POST',headers:{authorization:'Bearer '+account.access_token,'x-forwarded-for':'beta-bypass-'+betaCode,...xfwd()},body:JSON.stringify({query:'oversized relaxed',max:100,allowExternal:true,consent:true,betaCode})}));
 assert.equal(r.status,403);assert.equal(calls.length,0,'beta denial occurs before auth/catalog/quota/provider');}
}));
