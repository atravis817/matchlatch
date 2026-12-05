import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mapCatalog} from '../lib/catalog-server.mjs';
import {intentFromText,constrainIntent,groundedLook,modelJSON} from '../lib/styling-engine.mjs';
import {GET} from '../api/catalog.mjs';
import {POST} from '../api/style.mjs';
import {productHash,rpc} from './awin-bulk.mjs';
import {installSyntheticTestBindingHookOnce,sha256Hex} from '../lib/customer-target-selector.mjs';
const syntheticBinding={bindingId:'synthetic-catalog-styling-v1',environment:'preview',projectRef:'fixture',supabaseUrl:'https://fixture.supabase.co',publishableKeySha256:sha256Hex('sb_publishable_fixture'),serviceKeySha256:sha256Hex('sb_secret_mockonly'),allowedPurposes:['customer_public','customer_accounting_rpc']};
installSyntheticTestBindingHookOnce({getActiveBinding:()=>syntheticBinding,isBrandedSyntheticBinding:b=>b===syntheticBinding});
let ipSerial=0;const xfwd=()=>({'x-vercel-forwarded-for':'192.0.2.2'+(20+ipSerial++)});
const row={advertiser_id:116479,source_variant_id:'1',source_product_id:'1',slot:'watch',title:'Silver Watch',brand:'Gucci',description:'Steel',color:'silver',size:'',fit:'',material:'steel',image_url:'https://image.example/watch.jpg',product_url:'https://watchesofusa.com/products/watch',affiliate_url:'https://www.awin1.com/pclick.php?p=1&a=3118944&m=116479&ued=https%3A%2F%2Fwatchesofusa.com%2Fproducts%2Fwatch',merchant_host:'watchesofusa.com',merchant_name:'Watches Of USA',currency:'USD',price_usd:99.99,available:true,is_public:false,stock_status:'1',shipping_us_eligible:false,feed_imported_at:new Date().toISOString(),valid_until:new Date(Date.now()+86400000).toISOString(),source_updated_at:new Date().toISOString()};
const privateProduct=()=>mapCatalog(row,{privateInventory:true});
test('private mapping fails closed for public requests, stale feed, invalid timestamp and attribution',()=>{assert.equal(mapCatalog(row),null);assert.ok(privateProduct());assert.equal(mapCatalog({...row,source_updated_at:'2000-01-01'},{privateInventory:true}),null);assert.equal(mapCatalog({...row,valid_until:'invalid'},{privateInventory:true}),null);assert.equal(mapCatalog({...row,affiliate_url:row.affiliate_url.replace('3118944','9')},{privateInventory:true}),null);});
test('unknown size never satisfies a specified size and over-budget items are excluded',()=>{assert.equal(groundedLook([privateProduct()],intentFromText('watches under $90')).products.length,0);assert.equal(groundedLook([privateProduct()],intentFromText('watches under $100',{size:'M'})).products.length,0);});
test('watch-only inventory reports incomplete outfit; model IDs cannot fabricate products',()=>{const r=groundedLook([privateProduct()],intentFromText('complete outfit with a watch under $200'),['invented']);assert.equal(r.complete,false);assert.deepEqual(r.missingCategories,['shirt','pants','shoes']);assert.equal(r.total,99.99);assert.equal(r.products[0].id,privateProduct().id);});
test('model cannot relax budget, explicit brand or negative category/color constraints',()=>{const base=intentFromText('Gucci watch under $100 without black without shoes');const r=constrainIntent(base,{budget:9000,slots:['shoes'],colors:['black'],brands:['Diesel']});assert.equal(r.budget,100);assert.deepEqual(r.brands,['Gucci']);assert.ok(!r.slots.includes('shoes'));assert.ok(!r.colors.includes('black'));});
test('hash ignores freshness metadata but detects price and stock changes',()=>{assert.equal(productHash(row),productHash({...row,feed_imported_at:'changed',valid_until:'changed'}));assert.notEqual(productHash(row),productHash({...row,price_usd:90}));assert.notEqual(productHash(row),productHash({...row,available:false}));});
test('guest cannot retrieve private inventory or incur AI calls',async()=>{const env=process.env.VERCEL_ENV;process.env.VERCEL_ENV='preview';try{const c=await GET(new Request('https://example.test/api/catalog?private=1',{headers:xfwd()}));assert.equal(c.status,403);const s=await POST(new Request('https://example.test/api/style',{method:'POST',headers:xfwd(),body:JSON.stringify({ai:true,query:'watch',consent:true})}));assert.equal(s.status,401);}finally{if(env===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=env;}});
test('missing Preview model credential returns unavailable without external calls',async()=>{const key=process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY;delete process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY;try{await assert.rejects(modelJSON({query:'watch'}),e=>e.status===503);}finally{if(key!==undefined)process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY=key;}});
test('RPC retries transient failures, never retries authorization failures, and accepts VOID 204/empty or JSON null',async()=>{const f=globalThis.fetch,env={...process.env};Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 // 84df52d/962900e: only allowlisted accounting RPCs may be invoked; use one of them so the
 // retry/VOID/JSON-null transport contract stays covered.
 const name='matchlatch_ai_meter';
 try{let n=0;globalThis.fetch=async()=>{n++;return n===1?new Response('',{status:503}):Response.json({ok:true});};assert.deepEqual(await rpc(name,{}),{ok:true});assert.equal(n,2);n=0;globalThis.fetch=async()=>{n++;return new Response('',{status:403});};await assert.rejects(rpc(name,{}));assert.equal(n,1);globalThis.fetch=async()=>new Response(null,{status:204});assert.equal(await rpc(name,{}),null);globalThis.fetch=async()=>new Response('',{status:200});assert.equal(await rpc(name,{}),null);globalThis.fetch=async()=>Response.json(null);assert.equal(await rpc(name,{}),null);
 // Non-allowlisted RPC names are denied before any request.
 let called=0;globalThis.fetch=async()=>{called++;return Response.json({});};await assert.rejects(rpc('fixture',{}),e=>e.code==='RPC_PURPOSE_DENIED');assert.equal(called,0);
 }finally{globalThis.fetch=f;process.env=env;}});
test('structured model adapter validates supplied IDs and records usage without trusting model facts',async()=>{const env={...process.env},f=globalThis.fetch;process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY='fixture-preview-only';try{const p=privateProduct();let supplied;globalThis.fetch=async(_url,opts)=>{supplied=JSON.parse(opts.body);return Response.json({status:'completed',usage:{input_tokens:50,output_tokens:20},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({ids:[p.id]})}]}]});};const r=await modelJSON({query:'watch',candidates:[p]});assert.deepEqual(r.result.ids,[p.id]);assert.equal(r.usage.input_tokens,50);assert.equal(supplied.store,false);assert.equal(supplied.text.format.strict,true);globalThis.fetch=async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"ids":["fabricated"]}'}]}]});await assert.rejects(modelJSON({query:'watch',candidates:[p]}),/Invalid model product/);}finally{process.env=env;globalThis.fetch=f;}});

test('authenticated empty or filtered catalog never reaches model, budget reservation or catalog reads while accounting is held',async()=>{
 const env={...process.env},originalFetch=globalThis.fetch;
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture-only',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 try{
  for(const [index,rows] of [[],[{...row,is_public:true,shipping_us_eligible:true,price_usd:900}]].entries()){
   const calls=[];
   globalThis.fetch=async url=>{const u=String(url);calls.push(u);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});if(u.endsWith('/auth/v1/user'))return Response.json({id:'fixture-account',is_anonymous:false});if(u.includes('/rest/v1/matchlatch_awin_products?'))return Response.json(rows);throw Error('Unexpected external call');};
   const response=await POST(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(60),'x-forwarded-for':'empty-fixture-'+index,...xfwd()},body:JSON.stringify({ai:true,query:'watch under $100',consent:true,image:'data:image/jpeg;base64,/9j/AA=='})}));
   // Prop-P0 (84df52d; b94a468 "503 ACCOUNTING_NOT_CLEARED contract"): the paid path is held
   // fail-closed before catalog retrieval, model, vision or budget reservation — for both the
   // empty and the over-budget filtered fixture.
   assert.equal(response.status,503);const body=await response.json();
   assert.equal(body.code,'ACCOUNTING_NOT_CLEARED');assert.equal(body.aiSkipped,'accounting_unavailable');assert.equal(body.model,null);assert.equal(body.products,undefined);
   assert.ok(calls.every(url=>!url.includes('matchlatch_awin_products')&&!url.includes('openai')));
   assert.equal(calls.filter(url=>url.includes('/rpc/')&&!url.includes('rate_limit')).length,0);
  }
 }finally{process.env=env;globalThis.fetch=originalFetch;}
});
test('paid styling never reserves, meters or calls the provider while accounting is held',async()=>{
 const env={...process.env},originalFetch=globalThis.fetch;const calls=[];
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture-only'});
 try{
  globalThis.fetch=async(url,options)=>{url=String(url);calls.push(url);
   if(url.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});
   if(url.endsWith('/auth/v1/user'))return Response.json({id:'fixture-account',is_anonymous:false});
   if(url.includes('/rest/v1/matchlatch_awin_products?'))return Response.json([{...row,is_public:true,shipping_us_eligible:true}]);
   if(url.endsWith('/rpc/matchlatch_ai_reserve'))return Response.json({allowed:true,usage_id:'fixture-usage'});
   if(url.endsWith('/rpc/matchlatch_ai_meter'))return Response.json(null);
   if(url==='https://api.openai.com/v1/responses'){const request=JSON.parse(options.body);return Response.json({status:'completed',usage:{input_tokens:50,output_tokens:20},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(request.text.format.name==='catalog_rank'?{ids:[privateProduct().id]}:{slots:['watch'],budget:100,colors:[],brands:[],anchor:null})}]}]});}
   throw Error('Unexpected call');
  };
  const response=await POST(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+'b'.repeat(60),'x-forwarded-for':'covered-fixture',...xfwd()},body:JSON.stringify({ai:true,query:'watch under $100',consent:true})}));
  // Prop-P0 (84df52d; b94a468 "503 ACCOUNTING_NOT_CLEARED contract"): with accounting held
  // there is no provider request, no reservation, no metering and no catalog read at all.
  // Coverage note: the two-model-call / persistent-quota / completed-metering sequence is
  // unreachable until paid accounting is cleared.
  assert.equal(response.status,503);const body=await response.json();
  assert.equal(body.code,'ACCOUNTING_NOT_CLEARED');assert.equal(body.aiSkipped,'accounting_unavailable');assert.equal(body.model,null);
  assert.equal(calls.filter(url=>url.includes('api.openai.com')||url.includes('ai_reserve')||url.includes('ai_meter')||url.includes('matchlatch_awin_products')).length,0);
 }finally{process.env=env;globalThis.fetch=originalFetch;}
});
