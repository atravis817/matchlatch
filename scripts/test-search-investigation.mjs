import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {intentFromText,rankCandidates,normalizeSearch} from '../lib/styling-engine.mjs';
import {retrieveCatalog,mapCatalog} from '../lib/catalog-server.mjs';
import {POST} from '../api/style.mjs';
import {GET} from '../api/catalog.mjs';
import {installSyntheticTestBindingHookOnce,sha256Hex} from '../lib/customer-target-selector.mjs';
const syntheticBinding={bindingId:'synthetic-search-investigation-v1',environment:'preview',projectRef:'fixture',supabaseUrl:'https://fixture.supabase.co',publishableKeySha256:sha256Hex('sb_publishable_fixture'),serviceKeySha256:sha256Hex('sb_secret_mockonly'),allowedPurposes:['customer_public','customer_accounting_rpc']};
installSyntheticTestBindingHookOnce({getActiveBinding:()=>syntheticBinding,isBrandedSyntheticBinding:b=>b===syntheticBinding});
let ipSerial=0;const xfwd=()=>({'x-vercel-forwarded-for':'192.0.2.'+(70+ipSerial++)});
const row={advertiser_id:116479,source_variant_id:'fixture',source_product_id:'fixture',slot:'watch',title:'Fictional Black Watch',description:'Watch fixture, not real inventory',brand:'Fixture',color:'',size:'',fit:'',material:'',image_url:'https://watchesofusa.com/fixture.jpg',product_url:'https://watchesofusa.com/products/fixture',affiliate_url:'https://www.awin1.com/pclick.php?p=1&a=3118944&m=116479&ued=https%3A%2F%2Fwatchesofusa.com%2Fproducts%2Ffixture',merchant_host:'watchesofusa.com',merchant_name:'Fictional test retailer',price_usd:100,currency:'USD',available:true,stock_status:'available',is_public:false,shipping_us_eligible:false,feed_imported_at:new Date().toISOString(),valid_until:new Date(Date.now()+3600000).toISOString(),source_updated_at:new Date().toISOString()};
test('singular/plural footwear synonyms, Unicode and grey normalize without relaxing exclusions',()=>{
 for(const q of ['black sneaker','BLACK SNEAKERS','black trainers','black tennis shoes']){const i=intentFromText(q);assert.equal(i.query,'black sneaker');assert.deepEqual(i.slots,['shoes']);assert.deepEqual(i.colors,['black']);}
 assert.equal(normalizeSearch('ＧＲＥＹ trainers'),'gray sneaker');assert.deepEqual(intentFromText('black timepieces').slots,['watch']);assert.deepEqual(intentFromText('no trainers black watch').slots,['watch']);
});
test('sneaker subtype cannot match boots or watches; legacy watch shirts are withheld',()=>{
 const watch=mapCatalog(row,{privateInventory:true});const sneaker={...watch,id:'fixture-sneaker',title:'Fictional black trainers',description:'Synthetic sneaker fixture',slot:'shoes'};
 assert.deepEqual(rankCandidates([watch,{...watch,slot:'shirt'},sneaker,{...sneaker,id:'boot',title:'Black boots',description:'Boot fixture'}],intentFromText('black sneaker')).map(p=>p.id),['fixture-sneaker']);
 assert.equal(rankCandidates([{...watch,slot:'shirt'}],intentFromText('black shirt')).length,0);
 assert.equal(rankCandidates([watch],intentFromText('black watch')).length,1);
 assert.equal(rankCandidates([watch],intentFromText('black watch',{size:'M'})).length,0);
});
test('public color/type filters run before page cap, retain visibility/US gates and reject injected vocabulary',async()=>{
 // 84df52d rejects feed-catalog retrieval outside Production, so the filter pipeline is only
 // reachable in a Production environment; run the unit probe there with the synthetic binding
 // to keep the exact request-shape assertions (no fixture weakening).
 const env={...process.env},f=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'production',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'});
 try{globalThis.fetch=async url=>{const p=new URL(url).searchParams;assert.equal(p.get('is_public'),'eq.true');assert.equal(p.get('shipping_us_eligible'),'eq.true');assert.equal(p.get('slot'),'eq.shoes');assert.equal(p.get('limit'),'60');assert.match(p.get('and'),/title.ilike.\*black\*/);assert.match(p.get('and'),/title.ilike.\*trainer\*/);assert.ok(!p.get('and').includes('injected'));return Response.json([]);};assert.deepEqual(await retrieveCatalog({slot:'shoes',colors:['black','injected)'],productType:'sneaker'}),[]);}finally{process.env=env;globalThis.fetch=f;}
});
test('black sneaker and present-type black watch both fail closed with zero AI/quota calls',async()=>{
 const env={...process.env},f=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture-not-a-secret',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 try{for(const q of ['black sneaker','black watch']){
   const calls=[];globalThis.fetch=async url=>{const u=String(url);calls.push(u);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});if(u.endsWith('/auth/v1/user'))return Response.json({id:'fixture-user'});throw Error('Unexpected model, quota or retailer call');};
   const post=ai=>POST(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+'z'.repeat(60),'x-forwarded-for':q,...xfwd()},body:JSON.stringify({query:q,consent:true,ai})}));
   // Prop-P0 (84df52d; b94a468 "503 ACCOUNTING_NOT_CLEARED contract"): the paid path is held
   // fail-closed before catalog retrieval, model, quota or retailer traffic.
   let r=await post(true);assert.equal(r.status,503);const d=await r.json();
   assert.equal(d.code,'ACCOUNTING_NOT_CLEARED');assert.equal(d.aiSkipped,'accounting_unavailable');assert.equal(d.model,null);assert.equal(d.products,undefined);
   assert.equal(calls.filter(u=>!u.includes('rate_limit')&&!u.endsWith('/auth/v1/user')).length,0,'zero catalog, model or quota calls');
   // Catalog-only: 84df52d rejects feed catalog retrieval outside Production, so the request
   // fails closed (502) before any catalog read instead of returning a public empty state.
   // Coverage note: the 200 honest-empty-state contract (noMatchReason, store handoff copy,
   // two-call auth+catalog shape) is unreachable until feed retrieval is enabled.
   calls.length=0;r=await post(false);assert.equal(r.status,502);assert.equal((await r.json()).error,'Styling is temporarily unavailable. Try catalog search.');
   assert.equal(calls.filter(u=>!u.includes('rate_limit')&&!u.endsWith('/auth/v1/user')).length,0);
  }}finally{process.env=env;globalThis.fetch=f;}
});
test('owner UUID alone does not grant real private catalog; staff retrieval stays closed outside Production',async()=>{
 const env={...process.env},f=globalThis.fetch;Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',MATCHLATCH_ADMIN_USER_ID:'00000000-0000-4000-8000-000000000001',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 try{let staff=false;globalThis.fetch=async(url,opts)=>{const u=String(url);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});if(u.endsWith('/auth/v1/user'))return Response.json({id:process.env.MATCHLATCH_ADMIN_USER_ID,email_confirmed_at:'2026-10-11'});if(u.includes('/matchlatch_catalog_staff?'))return Response.json(staff?[{role:'catalog'}]:[]);if(u.endsWith('/rpc/matchlatch_staff_catalog_search')){assert.equal(opts.method,'POST');return Response.json([row]);}throw Error('Unexpected external call');};const req=q=>new Request('https://fixture.test/api/catalog?private=1&q='+encodeURIComponent(q),{headers:{authorization:'Bearer '+'a'.repeat(60),...xfwd()}});
 assert.equal((await GET(req('black watch'))).status,403);
 // 84df52d: awin_staff_access is a deferred purpose, so an authorized staff role cannot reach
 // the private catalog in any non-production environment either: 403 with zero staff-row or
 // catalog reads. Coverage note: the positive staff result (items[0].private, withheld
 // shipping flags) is unreachable until the deferred purpose is enabled.
 staff=true;const r=await GET(req('black watch'));assert.equal(r.status,403);assert.match((await r.json()).error,/Staff access is required/);
 assert.equal((await GET(req('black sneaker'))).status,403);
 assert.equal(row.is_public,false);
 }finally{process.env=env;globalThis.fetch=f;}
});
test('Studio offers an explicit user-driven retailer handoff, not hidden AI/provider fallback',()=>{
 const studio=readFileSync(new URL('../catalog-experience.js',import.meta.url),'utf8'),shell=readFileSync(new URL('../app-shell.js',import.meta.url),'utf8');assert.ok(studio.includes('Search can check eligible products for your supported request. Fit, delivery and current stock may be unknown.'));assert.ok(!studio.includes('We’ll look for available products that fit your request'));assert.ok(!studio.includes('Search this request in Store'));assert.match(studio,/Find my outfit/);assert.match(shell,/matchlatch:retailer-search/);assert.match(shell,/storeState.provider="unified"/);assert.match(shell,/storeState.exactSize=String\(d.size/);
});
