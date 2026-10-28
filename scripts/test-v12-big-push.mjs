// R13 author fixtures. NOT RUN. This replaces invalid R12 API/field assumptions.
// Fake storage is not native IDB; no PostgreSQL17/browser/provider coverage is implied.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {compileStyleTaskContext,checkCandidateAgainstHardConstraints,checkAssembledOutfitAgainstHardConstraints} from '../lib/style-profile-context.mjs';
const require=createRequire(import.meta.url);
const defs=require('../preference-definitions.js');
const {createStyleProfileStore}=require('../style-profile-client.js');
const receipt=(id,n)=>({committed:true,user:id?{id}:null,authSwitch:n});
const storage=()=>{const map=new Map();return {getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};};
const create=(id='synthetic-A')=>{const store=createStyleProfileStore({storage:storage()});store.setOwner(id,receipt(id,1));return store;};
const mutate=(store,updates,key)=>store.mutatePreferences({...store.captureScope(),ownerId:store.getOwner(),idempotencyKey:key,updates});
test('full registry and maximum15 remain intact',()=>{
 assert.equal(defs.PREFERENCE_REGISTRY.length,120);
 assert.equal(new Set(defs.PREFERENCE_REGISTRY.map(p=>p.id)).size,120);
 assert.equal(defs.ONBOARDING_MAX_PROMPTS,15);
 assert.equal(defs.PREFERENCE_BY_ID.P052.category,'fit_size');
});
test('missing owner/generation or wrong owner fails before effect, including A-B-A',()=>{
 const s=create(),a=s.captureScope();
 assert.equal(s.mutatePreferences({updates:[]}).error,'AUTH_SCOPE_MISMATCH');
 s.setOwner('synthetic-B',receipt('synthetic-B',2));
 assert.equal(s.mutatePreferences({...s.captureScope(),ownerId:'synthetic-A',updates:[]}).ok,false);
 s.setOwner('synthetic-A',receipt('synthetic-A',3));
 assert.equal(s.mutatePreferences({...a,updates:[]}).ok,false);
 assert.equal(s.startOrResumeOnboarding('synthetic-A').ok,false);
 assert.equal(s.startOrResumeOnboarding('synthetic-B',s.captureScope()).ok,false);
 assert.equal(s.startOrResumeOnboarding('synthetic-A','shoes',{...s.captureScope(),operationId:'onboarding-start'}).ok,true);
});
test('same-owner refreshed authSwitch fences no-op and subscriber callbacks',()=>{
 const s=create(),scope=s.captureScope();let called=0;
 s.subscribe(()=>called++,scope);
 s.setOwner('synthetic-A',receipt('synthetic-A',2));
 const before=called;
 mutate(s,[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'L'},provenance:'explicit'}],'new');
 assert.equal(called,before);
 assert.equal(s.pauseOrCompleteOnboarding('paused','synthetic-A',scope).ok,false);
});
test('operation failed disk persistence retries same idempotency work, never claims account ACK',()=>{
 let fail=true;const disk=storage();const store=createStyleProfileStore({storage:{...disk,setItem:(k,v)=>{if(fail)throw Error('synthetic quota');disk.setItem(k,v);}}});
 store.setOwner('synthetic-A',receipt('synthetic-A',1));
 const req={...store.captureScope(),ownerId:store.getOwner(),idempotencyKey:'disk-1',updates:[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'L'},provenance:'explicit'}]};
 const first=store.mutatePreferences(req);assert.equal(first.ok,true);assert.equal(first.storagePersisted,false);assert.equal(first.durable,false);assert.equal(store.getPendingMutations().length,1);
 fail=false;const second=store.mutatePreferences(req);assert.equal(second.replayed,true);assert.equal(second.receipt.localDisk,true);assert.equal(second.receipt.serverCommitted,false);assert.equal(second.receipt.completeAccountRecovery,false);assert.equal(store.getPendingMutations().length,0);
});
test('equal-revision different field values retain both and block canonical export',()=>{
 const a=create(),b=create();
 mutate(a,[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'L'},provenance:'explicit'}],'a');
 mutate(b,[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'M'},provenance:'explicit'}],'b');
 const remote={styleProfileV12:b.getProfile()};const merged=a.importCloudProfilePayload(a.getOwner(),remote,{...a.captureScope(),operationId:'merge'});
 assert.ok(merged.mergeConflicts.some(c=>c.parameterId==='P052'));
 assert.equal(a.exportCloudProfilePayload(a.getOwner(),{},{...a.captureScope(),operationId:'export'}).error,'CANONICAL_MERGE_CONFLICT');
 assert.equal(a.getProfile().preferences.P052.value.size,'L');
});
test('canonical local winner projects before unrelated legacy save; clear budget lossless',()=>{
 const s=create();mutate(s,[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'L'},provenance:'explicit'}],'size');
 const remote=s.getProfile();remote.preferences.P052.updatedRevision=0;remote.preferences.P052.value={system:'alpha',size:'M'};
 const merged=s.importCloudProfilePayload(s.getOwner(),{styleProfileV12:remote},{...s.captureScope(),operationId:'import'});
 assert.equal(s.mapCanonicalToLegacyStudio(merged,{topSize:'M'}).topSize,'L');
 s.syncFromLegacyStudio({topSize:'M',occasion:'work'},s.getOwner(),['occasion'],{...s.captureScope(),operationId:'occasion'});
 assert.equal(s.getProfile().preferences.P052.value.size,'L');
 mutate(s,[{parameterId:'P087',state:'clear',value:null,provenance:'explicit'}],'clear');
 assert.equal(s.mapCanonicalToLegacyStudio(s.getProfile(),{budget:'200'}).budget,'');
 assert.ok(s.getProfile().preferences.P087.clearCause);
});
test('actual fit_size is protected from auto inference; pending suggestion not explicit answer',()=>{
 const s=create();s.mutatePreferences({...s.captureScope(),idempotencyKey:'inference-mode',inferenceMode:'auto_apply_high_confidence',updates:[]});
 mutate(s,[{parameterId:'P052',state:'answered',value:{system:'alpha',size:'S'},provenance:'proposed_inferred',confidence:0.99}],'suggest');
 assert.equal(s.getProfile().preferences.P052.state,'unknown');
 assert.ok(s.getProfile().suggestions.some(x=>x.parameterId==='P052'));
});
test('correct semantic size IDs, missing market and material provenance fail closed',()=>{
 const s=create();mutate(s,[{parameterId:'P053',state:'answered',value:{system:'alpha',size:'M'},provenance:'explicit'},{parameterId:'P056',state:'answered',value:{system:'EU',size:'42'},provenance:'explicit'},{parameterId:'P091',state:'answered',value:'CA',provenance:'explicit'},{parameterId:'P064',state:'answered',value:['wool'],provenance:'explicit'}],'hard');
 const c=compileStyleTaskContext(s.getProfile());
 assert.equal(c.hardConstraints.sizesBySlot.pants.size,'M');assert.equal(c.hardConstraints.sizesBySlot.shoes.size,'42');assert.equal(c.hardConstraints.sizesBySlot.jacket,null);
 const result=checkCandidateAgainstHardConstraints({id:'synthetic-shoe',slot:'shoes',size:'42',sizeSystem:'EU',price:40,currency:'USD',available:true,shippingUsEligible:true,material:'cotton',materialVerified:true},c);
 assert.equal(result.eligible,false);assert.ok(result.reasons.includes('shipping_market_evidence_missing:CA'));assert.ok(result.reasons.includes('unverified_material_provenance_P064'));
 assert.equal(checkAssembledOutfitAgainstHardConstraints([{id:'synthetic-shoe',price:40}],c).eligible,false);
});
test('foreign helper scope never mutates owner A with B current generation',()=>{
 const s=create();s.setOwner('synthetic-B',receipt('synthetic-B',2));
 const result=s.syncFromLegacyStudio({occasion:'work'},'synthetic-A',['occasion'],{...s.captureScope(),operationId:'occasion'});assert.equal(result.ok,false);
});
// Excluded from this Node fixture vehicle: real library IDB tx abort/error/17 native
// scenarios, nativePG17 role/concurrency, deployed CAS, provider/model and account recovery.
// Retained originals and genuine reviewer counterexamples are preserved, not called PASS.

test('Q11 explicit shoes maps P056, Q7 remains unordered max3',()=>{
 const s=create();const scope={...s.captureScope(),operationId:'start-shoes'};
 s.startOrResumeOnboarding(s.getOwner(),'shoes',scope);
 const size=s.answerOnboardingPrompt({...s.captureScope(),operationId:'answer-shoes',promptId:'Q11',system:'EU',size:'42'});
 assert.equal(size.ok,true);assert.equal(s.getProfile().preferences.P056.value.size,'42');assert.equal(s.getProfile().preferences.P052.state,'unknown');
 const tooMany=s.answerOnboardingPrompt({...s.captureScope(),operationId:'q7-too-many',promptId:'Q7',value:['soft','breathable','stretchy','lightweight']});assert.equal(tooMany.ok,false);
 const q7=s.answerOnboardingPrompt({...s.captureScope(),operationId:'q7-valid',promptId:'Q7',value:['stretchy','soft']});assert.equal(q7.ok,true);assert.deepEqual(s.getProfile().preferences.P062.value,['soft','stretchy']);
});
