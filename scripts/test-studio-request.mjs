import {test} from 'node:test';
import assert from 'node:assert/strict';
import normalizer from '../studio-request.js';
import handoff from '../studio-discovery-handoff.js';
import {researchRequest,researchInput} from '../lib/research-route.mjs';
import {requestResearch} from '../research-client.mjs';
import {POST as style} from '../api/style.mjs';
import {installSyntheticTestBindingHookOnce,sha256Hex} from '../lib/customer-target-selector.mjs';
const syntheticBinding={bindingId:'synthetic-studio-request-binding-v1',environment:'preview',projectRef:'fixture',supabaseUrl:'https://fixture.supabase.co',publishableKeySha256:sha256Hex('sb_publishable_synthetic'),serviceKeySha256:sha256Hex('sb_secret_mockonly'),allowedPurposes:['customer_public','customer_accounting_rpc']};
installSyntheticTestBindingHookOnce({getActiveBinding:()=>syntheticBinding,isBrandedSyntheticBinding:b=>b===syntheticBinding});
const {normalizeStudioRequest:n,studioSearchInput:resolve}=normalizer;
const manualPreferences={slot:'shoes',max:100,size:'10'};
// Contract v2 (Patch A3, 84df52d): "under $100" is an exclusive bound (limit 10000¢,
// inclusive cap 9999¢) and prompt/manual budgets intersect instead of conflicting;
// provenance for two-sided budgets is 'prompt_and_manual_intersection'.
test('prompt and manual inputs resolve to the same supported search; strict budget stays strict',()=>{
 const p=resolve({prompt:'white shoes under $100 size 10'}).normalized.effectiveConstraints;
 const m=resolve({manualPreferences:{...manualPreferences,color:'white',max:99.99}}).normalized.effectiveConstraints;
 // Same effective ceiling: prompt exclusive $100 caps at 9999¢, manual 99.99 is 9999¢ inclusive.
 assert.equal(p.effectiveMaxInclusiveCents,9999);assert.equal(p.max,100);assert.equal(p.maxExclusive,true);
 assert.equal(m.effectiveMaxInclusiveCents,9999);
 assert.deepEqual({...p,max:p.effectiveMaxInclusiveCents/100,maxCents:p.effectiveMaxInclusiveCents,maxExclusive:false},{...m});
});
test('combined explicit inputs override saved defaults and preserve provenance',()=>{
 const r=resolve({prompt:'white shoes under $100',manualPreferences:{size:'10'},savedDefaults:{max:50,size:'8',color:'black'}});
 assert.equal(r.max,100);assert.equal(r.maxExclusive,true);assert.equal(r.effectiveMaxInclusiveCents,9999);
 assert.equal(r.size,'10');assert.equal(r.normalized.effectiveConstraints.color,'white');assert.equal(r.normalized.provenance.max,'prompt');
});
test('conflicts require an editable resolution chosen from actual explicit alternatives',()=>{
 const raw={prompt:'shoes size 10 up to $100',manualPreferences:{...manualPreferences,size:'9',max:80}};
 // Patch A3: budgets intersect (100 ∩ 80 = 80), so only the size field still conflicts.
 assert.equal(n(raw).conflicts.length,1);assert.deepEqual(n(raw).conflicts,[{field:'size',prompt:'10',manual:'9'}]);
 assert.throws(()=>resolve(raw));
 const resolved=resolve({...raw,confirmedResolutions:{size:'10',max:80}});assert.equal(resolved.size,'10');assert.equal(resolved.max,80);
 assert.throws(()=>resolve({...raw,confirmedResolutions:{size:'12',max:1000}}));
});
test('empty, rich unknown constraints, required delivery, fit and photo context block before search',()=>{
 for(const raw of [{},{prompt:'silk waterproof shoes under $100'},{manualPreferences:{...manualPreferences,needBy:'2026-12-01'}},{manualPreferences:{...manualPreferences,fit:'wide'}},{manualPreferences,photoContext:'private image'}])assert.throws(()=>resolve(raw));
 assert.throws(()=>resolve({prompt:'no shoes under $100'}));
 assert.throws(()=>resolve({prompt:'white shoes without white under $100'}));
});
test('handoff and actual research input use the shared parser with exclusions intact',()=>{
 const studioRequest={prompt:'shoes without black up to $100',manualPreferences:{size:'10'}};
 const a=handoff.handoffCombined(studioRequest),b=researchInput({studioRequest,consent:true});
 assert.equal(a.query,b.query);assert.equal(b.max,100);assert.match(b.query,/without black/);
});
test('actual research route stops conflicts before auth, quota or provider',async()=>{
 const env=process.env.VERCEL_ENV;process.env.VERCEL_ENV='preview';let calls=0;
 try{const r=await researchRequest(new Request('https://fixture.test/api/discover',{method:'POST',body:JSON.stringify({studioRequest:{prompt:'shoes size 9 up to $100',manualPreferences}})}),{authenticate:async()=>{calls++;},discover:async()=>{calls++;},limit:()=>true});assert.equal(r.status,422);
 }finally{if(env===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=env;}
 assert.equal(calls,0);
});
test('actual style route rejects unsupported combined input before catalog/model calls',async()=>{
 const env={...process.env},oldFetch=globalThis.fetch;let calls=0;
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 globalThis.fetch=async url=>{const u=String(url);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});calls++;return Response.json({id:'fixture-user'});};
 try{const r=await style(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+ 'a'.repeat(60),'x-vercel-forwarded-for':'192.0.2.71'},body:JSON.stringify({consent:true,studioRequest:{prompt:'silk shoes under $100'}})}));assert.equal(r.status,422);assert.equal(calls,1);}finally{process.env=env;globalThis.fetch=oldFetch;}
});
test('consumer retains original request on failure, refinement resolves afresh and sends actual supported constraints',async()=>{
 const studioRequest={prompt:'shoes size 10 up to $100',manualPreferences:{max:100,slot:'shoes'}};
 const before=JSON.stringify(studioRequest);let calls=0;
 const session=async()=>({user:{id:'one'},access_token:'fixture-token'});
 const fetcher=async(_,opts)=>{calls++;const b=JSON.parse(opts.body);assert.equal(b.size,'10');assert.equal(b.max,100);return Response.json({researchStatus:'failed_catalog_fallback'},{status:503});};
 await assert.rejects(requestResearch({studioRequest,consent:true},{session,fetcher}),/provider/);assert.equal(JSON.stringify(studioRequest),before);
 const refined={...studioRequest,prompt:'shoes size 9 up to $80',manualPreferences:{max:80,slot:'shoes'}};
 assert.equal(resolve(refined).max,80);assert.equal(resolve(refined).size,'9');assert.equal(calls,1);
});
test('actual route passes resolved budget, size and exclusions to tool path and returns provenance',async()=>{
 const env={...process.env};Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_BETA_CODE:'synthetic-beta-long-code'});
 let count=0;
 try{const r=await researchRequest(new Request('https://fixture.test/api/discover',{method:'POST',body:JSON.stringify({betaCode:'synthetic-beta-long-code',consent:true,studioRequest:{prompt:'shoes without black under $100',manualPreferences:{size:'10'},savedDefaults:{max:50}}})}),{limit:()=>true,authenticate:async()=>({user:{id:'fixture'}}),discover:async(input)=>{count++;assert.equal(input.max,100);assert.equal(input.size,'10');assert.equal(input.query,'shoes without black');return {research:[],researchStatus:'searched'};}});assert.equal(r.status,200);const d=await r.json();assert.equal(d.normalized.provenance.max,'prompt');assert.equal(d.canAddToCart,false);assert.equal(count,1);}finally{process.env=env;}
});
test('resolved hard constraints filter real styling candidates without relaxing budget, size or exclusions',async()=>{
 const {intentFromText,rankCandidates}=await import('../lib/styling-engine.mjs');
 const r=resolve({prompt:'shoes without black under $100 size 10'});
 // Fixture shape: the exclusive prompt bound is carried into the tool path as its
 // inclusive effective cap (9999¢), and catalog candidates now carry variant identity.
 const intent=intentFromText(r.query,{budget:r.effectiveMaxInclusiveCents/100,size:r.size});
 const good={id:'good',variantId:'v-good',slot:'shoes',available:true,currency:'USD',price:99.99,size:'10',color:'white',title:'White shoes',brand:'Fixture',description:'',fit:''};
 const result=rankCandidates([good,{...good,id:'expensive',variantId:'v-expensive',price:100},{...good,id:'wrong-size',variantId:'v-wrong',size:'9'},{...good,id:'excluded',variantId:'v-excluded',color:'black',title:'Black shoes'}],intent);
 assert.deepEqual(result.map(p=>p.id),['good']);
});

test('Q-C7-01 subtype nouns narrow to a specific supported product type and never silently broaden',()=>{
 // Contract v2 (Patch A3): garment subtype nouns are supported and narrow to a specific
 // product type; they are no longer 422 rejections. Narrowing (never broadening to the
 // bare slot) is asserted by exact query equality across manual/default/resolution inputs.
 const cases={polo:'blue shirt',hoodie:'blue hoodie',hoodies:'blue hoodie',jeans:'blue jeans',boots:'blue boot',sneakers:'blue sneaker',blazer:'blue jacket',beanie:'blue hat',tee:'blue t_shirt',shorts:'blue shorts'};
 for(const [noun,expected] of Object.entries(cases)){
  for(const extra of [{},{manualPreferences:{max:100}},{savedDefaults:{max:50}},{confirmedResolutions:{max:100}}]){
   const raw={prompt:`blue ${noun} size M up to $100`,...extra};
   assert.deepEqual(n(raw).unsupportedOrUnknown,[],noun);
   assert.equal(resolve(raw).query,expected,noun);
  }
 }
 // Unrecognized nouns and conflicting categories still block before search.
 assert.ok(n({prompt:'blue polos size M up to $100'}).unsupportedOrUnknown.includes('unparsed_prompt_requires_clarification'));
 assert.throws(()=>resolve({prompt:'blue polos size M up to $100'}));
 for(const prompt of ['polo hoodie under $100','t-shirt sweater under $100','boots loafers under $100','polo shoes under $100'])assert.throws(()=>resolve({prompt}),prompt);
 // Same-subtype synonyms resolve (polo and shirt are the same supported subtype).
 assert.equal(resolve({prompt:'shirt polo under $100'}).query,'shirt');
 assert.equal(resolve({prompt:'blue shirts size M up to $100'}).query,'blue shirt');
});
test('Q-C7-01 actual style and research routes stop ambiguous subtypes before retrieval/model/assembly and narrow supported subtypes',async()=>{
 const env={...process.env},oldFetch=globalThis.fetch;let authCalls=0,otherCalls=0;
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly',MATCHLATCH_BETA_CODE:'synthetic-beta-long-code'});
 globalThis.fetch=async(url)=>{const u=String(url);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});if(u==='https://fixture.supabase.co/auth/v1/user'){authCalls++;return Response.json({id:'fixture-user'});}otherCalls++;throw Error('Unexpected downstream call');};
 try{
  // Patch A3: supported subtype nouns no longer 422; ambiguous subtype/category
  // combinations still stop both routes before any retrieval or model assembly.
  for(const prompt of ['blue hoodie polo size M up to $100','blue boots loafers size M up to $100']){
   const studioRequest={prompt};
   const result=await style(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(60),'x-vercel-forwarded-for':'192.0.2.72'},body:JSON.stringify({consent:true,studioRequest})}));
   assert.equal(result.status,422);const body=await result.json();assert.ok(body.normalized.unsupportedOrUnknown.includes('ambiguous_subtype'));
   const research=await researchRequest(new Request('https://fixture.test/api/discover',{method:'POST',body:JSON.stringify({consent:true,studioRequest})}),{authenticate:async()=>{otherCalls++;},discover:async()=>{otherCalls++;},limit:()=>true});
   assert.equal(research.status,422);
  }
  assert.equal(authCalls,2);assert.equal(otherCalls,0);
  // A supported subtype narrows the actual research tool path to the specific product type.
  let seen=null;
  const narrow=await researchRequest(new Request('https://fixture.test/api/discover',{method:'POST',body:JSON.stringify({betaCode:'synthetic-beta-long-code',consent:true,studioRequest:{prompt:'blue polo size M up to $100'}})}),{limit:()=>true,authenticate:async()=>({user:{id:'fixture'}}),discover:async(input)=>{seen=input.query;return {research:[],researchStatus:'searched'};}});
  assert.equal(narrow.status,200);assert.equal(seen,'blue shirt');
 }finally{process.env=env;globalThis.fetch=oldFetch;}
});


test('hard size and budget values cannot be erased, truncated or coerced by downstream routes',async()=>{
 const invalid=[...['   ','X'.repeat(41),'M\n'].map(size=>({size})),...[true,[100],{},'0x64','1e2'].map(max=>({max}))];
 const env={...process.env},oldFetch=globalThis.fetch;let auth=0,downstream=0;
 Object.assign(process.env,{VERCEL_ENV:'preview',MATCHLATCH_SUPABASE_URL:'https://fixture.supabase.co',MATCHLATCH_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_mockonly'});
 globalThis.fetch=async url=>{const u=String(url);if(u.includes('/rpc/matchlatch_rate_limit_check'))return Response.json({allowed:true});if(u==='https://fixture.supabase.co/auth/v1/user'){auth++;return Response.json({id:'fixture-user'});}downstream++;throw Error('Unexpected downstream call');};
 try{
  for(const values of invalid){
   for(const source of ['manualPreferences','savedDefaults']){
    const raw={[source]:{slot:'shirt',max:100,...values}},before=JSON.stringify(raw);
    assert.throws(()=>resolve(raw));assert.equal(JSON.stringify(raw),before);
   }
   const studioRequest={manualPreferences:{slot:'shirt',max:100,...values}};
   const body=JSON.stringify({consent:true,studioRequest});
   const research=await researchRequest(new Request('https://fixture.test/api/discover',{method:'POST',body}),{limit:()=>true,authenticate:async()=>{downstream++;},discover:async()=>{downstream++;}});
   assert.equal(research.status,422);
   const result=await style(new Request('https://fixture.test/api/style',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(60),'x-forwarded-for':'size-budget-'+auth,'x-vercel-forwarded-for':'192.0.2.'+(80+auth)},body}));
   assert.equal(result.status,422);
  }
  assert.equal(auth,invalid.length);assert.equal(downstream,0);
  for(const max of [100,'100','100.50']){
   const r=resolve({manualPreferences:{slot:'shirt',max,size:'M'}});
   assert.equal(r.max,Number(max));assert.equal(r.size,'M');
  }
  assert.equal(resolve({manualPreferences:{slot:'shirt',max:100,size:''}}).size,'');
 }finally{process.env=env;globalThis.fetch=oldFetch;}
});


test('DEP-UX-01 exact equal numeric/string ceiling reproducer accepts combined input',()=>{
 const raw={prompt:'blue shirt up to $100',manualPreferences:{max:'100'}};
 const before=structuredClone(raw),r=n(raw);
 assert.deepEqual(r.conflicts,[]);assert.deepEqual(r.unsupportedOrUnknown,[]);
 assert.equal(r.effectiveConstraints.max,100);
 // Patch A3: equal prompt/manual ceilings intersect instead of one side winning provenance.
 assert.equal(r.provenance.max,'prompt_and_manual_intersection');
 assert.equal(resolve(raw).max,100);assert.deepEqual(raw,before);
});
test('DEP-UX-01 valid numeric representations share a ceiling without rounding',()=>{
 for(const max of [100,'100','100.0','100.00','0100.00',' 100 ']){
  const r=resolve({prompt:'blue shirt up to $100',manualPreferences:{max}});
  assert.equal(r.max,100);assert.equal(r.query,'blue shirt');
 }
 // Exclusive prompt bounds keep their limit and inclusive cap through the intersection.
 const strict=resolve({prompt:'shirt under $100',manualPreferences:{max:'99.99'}});
 assert.equal(strict.max,100);assert.equal(strict.maxExclusive,true);assert.equal(strict.effectiveMaxInclusiveCents,9999);
 assert.equal(resolve({prompt:'shirt up to $1',manualPreferences:{max:'1.00'}}).max,1);
 assert.equal(resolve({prompt:'shirt up to $10000',manualPreferences:{max:'10000.00'}}).max,10000);
 // Patch A3: different valid budgets no longer conflict; the strictest ceiling wins.
 for(const [max,ceiling] of [[99.99,9999],['99.99',9999],[100.001,10000],['100.01',10000],[80,8000],['80',8000]]){
  const raw={prompt:'blue shirt up to $100',manualPreferences:{max}};
  assert.deepEqual(n(raw).conflicts,[],String(max));
  assert.equal(resolve(raw).effectiveMaxInclusiveCents,ceiling,String(max));
 }
});
test('DEP-UX-01 budget confirmations never override the prompt∩manual intersection; invalid coercions still cannot resolve',()=>{
 const raw={prompt:'shirt up to $100',manualPreferences:{max:'80'}};
 // Patch A3: budgets are intersected deterministically, so a confirmation cannot widen
 // the effective ceiling back to the looser value.
 for(const max of ['100.00',100,'80.00',80,'101']){
  const r=resolve({...raw,confirmedResolutions:{max}});
  assert.equal(r.max,80,max+'');
  assert.equal(r.effectiveMaxInclusiveCents,8000,max+'');
  assert.equal(r.normalized.provenance.max,'prompt_and_manual_intersection');
 }
 // Invalid coercions are never adopted: the intersection stands untouched.
 for(const max of [true,[100],{},'1e2','0x64','100.000',Infinity,NaN]){
  const r=resolve({...raw,confirmedResolutions:{max}});
  assert.equal(r.max,80,String(max));
  assert.equal(r.normalized.provenance.max,'prompt_and_manual_intersection',String(max));
 }
 // An invalid manual budget still blocks even when a confirmation is supplied.
 for(const max of [true,[100],{},'1e2','0x64','100.000'])assert.throws(()=>resolve({prompt:'shirt up to $100',manualPreferences:{max},confirmedResolutions:{max}}),String(max));
});
test('DEP-UX-01 malformed budgets remain guarded in combined/manual/default inputs',()=>{
 const invalid=[true,false,[100],{valueOf:()=>100},'0x64','1e2','100.000','100x','+100','100\n0','',null,undefined,NaN,Infinity,-1,0,0.99,10001,'10001','1,000'];
 for(const max of invalid){
  // Empty/null/absent manual values still mean untouched input; all other invalid values must block.
  if(max!==''&&max!=null){
   const raw={prompt:'blue shirt up to $100',manualPreferences:{max}};
   assert.throws(()=>resolve(raw),String(max));assert.ok(n(raw).conflicts.length||n(raw).unsupportedOrUnknown.length);
  }
  for(const source of ['manualPreferences','savedDefaults'])assert.throws(()=>resolve({[source]:{slot:'shirt',max}}));
 }
 for(const max of [true,[100],'1e2','100.000'])assert.throws(()=>resolve({prompt:'shirt up to $100',manualPreferences:{max},confirmedResolutions:{max}}));
});
test('DEP-UX-01 retained frozen input and downstream research/handoff use numeric ceiling',()=>{
 const raw=Object.freeze({prompt:'blue shirt up to $100',manualPreferences:Object.freeze({max:'100',size:'M'}),savedDefaults:Object.freeze({max:'50',color:'red'})});
 const before=structuredClone(raw);
 const r=resolve(raw),a=handoff.handoffCombined(raw),b=researchInput({studioRequest:raw,consent:true});
 assert.equal(r.max,100);assert.equal(a.max,100);assert.equal(b.max,100);assert.equal(b.size,'M');assert.equal(b.query,'blue shirt');assert.equal(b.consent,true);
 assert.deepEqual(raw,before);
 // Patch A3: a lower manual ceiling intersects instead of conflicting; frozen input is untouched.
 const conflict={...raw,manualPreferences:{max:'80'}};const retained=structuredClone(conflict);
 assert.equal(resolve(conflict).max,80);assert.deepEqual(conflict,retained);
 // Other field equality remains strict; budget equivalence does not broaden size or color contracts.
 assert.throws(()=>resolve({prompt:'shirt size 10 up to $100',manualPreferences:{max:'100',size:10}}));
});
