import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearch} from '../lib/commerce-discovery.mjs';
import {parseCommerceCriteria} from '../lib/commerce-intelligence.mjs';
import {paidAIAccountingState,isReviewedAccountingClearance,paidAIUnavailable} from '../lib/ai-accounting-gate.mjs';

const CLEARED_VERSION='2026-12-04-openai-private-preview-v1';
const usageId='00000000-0000-0000-0000-000000000002';
const criteria=parseCommerceCriteria({query:'white shoes',size:'10',max:100});
const provider=()=>({status:'completed',usage:{input_tokens:200,output_tokens:30},output:[
 {type:'web_search_call',status:'completed',action:{type:'search',sources:[{url:'https://www.gap.com/browse/product.do?pid=123',title:'Fixture Gap reference'}]}},    {type:'message',content:[{type:'output_text',text:'Untrusted prose',annotations:[{type:'url_citation',url:'https://nordstrom.com/s/fixture/123',title:'Fixture citation'}]}]}
]});
const clearedEnv=()=>({VERCEL_ENV:'preview',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture-development-only',MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION:CLEARED_VERSION});

function fixtureResearch(env,override={}){
 const calls=[];let providerCalls=0;
 const research=createResearch({
  env:()=>typeof env==='function'?env():env,
  fetcher:async()=>{providerCalls++;calls.push({via:'provider'});return Response.json(provider());},
  call:async(name,body,options)=>{calls.push({via:name,body,options});if(name==='matchlatch_commerce_reserve')return override.reserve??{allowed:true,usage_id:usageId,alert:false};return override.meter??{settled:true};}
 });
 return {research,calls,get providerCalls(){return providerCalls;},get settlements(){return calls.filter(c=>c.via!=='provider').map(c=>c);}};
}

test('paid AI accounting is disabled by default and fails closed',()=>{
 const original={...process.env};delete process.env.MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION;
 try{
  const state=paidAIAccountingState();
  assert.equal(state.cleared,false);
  const hold=paidAIUnavailable();
  assert.ok(hold);
  assert.equal(hold.code,'ACCOUNTING_NOT_CLEARED');
  assert.equal(hold.status,503);
  assert.equal(hold.message,'AI accounting is not ready. Catalog search remains available.');
 }finally{Object.assign(process.env,original);}
});

test('reviewed accounting version clears only with reconciled billing and approved facts',()=>{
 const state=paidAIAccountingState(CLEARED_VERSION);
 assert.ok(state.integration);
 assert.equal(state.cleared,true);
 assert.equal(state.integration.billing.reconciled,true);
 assert.equal(paidAIUnavailable(CLEARED_VERSION),null);
});

test('unreviewed, unreconciled or fact-mismatched accounting states stay held',()=>{
 assert.equal(paidAIAccountingState('not-a-reviewed-version').cleared,false);
 const approved={provider:'openai',integration:'responses-private-preview-key',model:'gpt-5.4-mini',apiKeyEnv:'MATCHLATCH_PREVIEW_OPENAI_API_KEY',scope:'preview',budgetUsd:5,alertUsd:3,billing:{provider:'openai',projectBudgetUsd:5,alertUsd:3,reconciled:true},reviewedAt:'2026-12-04'};
 assert.equal(isReviewedAccountingClearance(approved),true);
 assert.equal(isReviewedAccountingClearance({...approved,billing:{...approved.billing,reconciled:false}}),false);
 assert.equal(isReviewedAccountingClearance({...approved,budgetUsd:4}),false);
 assert.equal(isReviewedAccountingClearance({...approved,model:'gpt-4o'}),false);
 assert.equal(isReviewedAccountingClearance({...approved,scope:'production'}),false);
});

test('cleared reviewed accounting holds fail closed before provider, reservation, meter or settlement',async()=>{
 const fx=fixtureResearch({VERCEL_ENV:'preview',MATCHLATCH_PREVIEW_OPENAI_API_KEY:'fixture-development-only'});
 const r=await fx.research(criteria,'gate-failure-user');
 assert.equal(r.status,'accounting_unavailable');
 assert.equal(r.code,'ACCOUNTING_NOT_CLEARED');
 assert.deepEqual(r.references,[]);
 assert.equal(r.cost,null);
 assert.equal(fx.providerCalls,0);
 assert.equal(fx.calls.filter(c=>c.via==='matchlatch_commerce_reserve'||c.via==='matchlatch_commerce_meter').length,0);
});

test('cleared reviewed accounting happy path runs one reservation, one settlement and one fixture provider search',async()=>{
 const fx=fixtureResearch(clearedEnv());
 const r=await fx.research(criteria,'happy-user');
 assert.equal(r.status,'searched');
 assert.ok(r.cost>0);
 assert.equal(fx.providerCalls,1);
 assert.equal(fx.settlements.length,2);
 assert.equal(fx.settlements[0].via,'matchlatch_commerce_reserve');
 assert.equal(fx.settlements[1].via,'matchlatch_commerce_meter');
 assert.equal(fx.settlements[1].body.p_outcome,'completed');
 assert.ok(r.references.length>0);
});

test('cleared reviewed accounting reuses the bounded fixture cache without a second provider call',async()=>{
 const fx=fixtureResearch(clearedEnv());
 assert.equal((await fx.research(criteria,'happy-user')).status,'searched');
 assert.equal((await fx.research(criteria,'happy-user')).status,'cache_hit');
 assert.equal(fx.providerCalls,1);
});

test('cleared reviewed accounting reservation denial halts before provider call and settlement',async()=>{
 const fx=fixtureResearch(clearedEnv,{reserve:{allowed:false,alert:false}});
 const r=await fx.research(criteria,'denied-user');
 assert.equal(r.status,'budget_or_rate_limit');
 assert.equal(fx.providerCalls,0);
 assert.equal(fx.calls.filter(c=>c.via==='matchlatch_commerce_meter').length,0);
});

test('cleared reviewed accounting budget alert halts before provider call with one settlement',async()=>{
 const fx=fixtureResearch(clearedEnv,{reserve:{allowed:true,usage_id:usageId,alert:true}});
 const r=await fx.research(criteria,'alert-user');
 assert.equal(r.status,'budget_alert_halt');
 assert.equal(r.code,'AI_BUDGET_ALERT_HALT');
 assert.equal(r.cost,0);
 assert.equal(fx.providerCalls,0);
 assert.equal(fx.calls.filter(c=>c.via==='matchlatch_commerce_meter').length,1);
 assert.equal(fx.calls.find(c=>c.via==='matchlatch_commerce_meter').body.p_outcome,'halted_budget_alert');
});

test('cleared reviewed accounting settlement failure withholds references and cache',async()=>{
 const fx=fixtureResearch(clearedEnv,{meter:{settled:false}});
 const r=await fx.research(criteria,'settle-fail-user');
 assert.equal(r.status,'settlement_failed');
 assert.deepEqual(r.references,[]);
 assert.equal(fx.calls.filter(c=>c.via==='provider').length,1);
});

test('cleared reviewed accounting missing or unapplied metering schema holds before any provider call',async()=>{
 const fx=fixtureResearch(clearedEnv,{reserve:async()=>{throw Error('metering schema not applied');}});
 const r=await fx.research(criteria,'meter-missing-user');
 assert.equal(r.status,'meter_unavailable');
 assert.equal(fx.providerCalls,0);
 assert.equal(fx.calls.filter(c=>c.via==='matchlatch_commerce_meter').length,0);
});
