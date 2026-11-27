import {json} from '../lib/catalog-server.mjs';
import {resolveServerPublicCustomerTarget,resolveServerServiceCustomerTarget} from '../lib/customer-target-selector.mjs';
import {allowRequest} from '../lib/request-limits.mjs';
import {collectMetrics} from '../lib/admin-data.mjs';
import {privateCatalogFixtures} from '../lib/catalog-fixtures.mjs';
import {authorizeOwner} from '../lib/owner-authorization.mjs';
import {runShopifyDiagnostic} from '../lib/shopify-diagnostic.mjs';
import {runShippingDiagnostic} from '../lib/shopify-shipping-diagnostic.mjs';
import {GET as syncGET,POST as syncPOST} from '../lib/shopify-sync-route.mjs';
import {syncConfigurationDiagnostics} from '../lib/shopify-sync-store.mjs';
import {GET as feedbackGET,POST as feedbackPOST} from '../lib/feedback-route.mjs';
import {awinOwnerReport} from '../lib/awin-owner-report.mjs';
export const maxDuration=300;
const cache=new Map(),pending=new Map();
const isFeedbackRoute=request=>{const u=new URL(request.url);return u.searchParams.get('action')==='feedback'||u.pathname==='/api/feedback';};
export async function POST(request){
 if(process.env.VERCEL_ENV!=='preview')return json({error:'Not found'},404);
 if(isFeedbackRoute(request))return feedbackPOST(request);
 if(new URL(request.url).searchParams.get('action')?.startsWith('shopify-sync-'))return syncPOST(request);
 if(new URL(request.url).searchParams.get('action')==='shopify-shipping')return runShippingDiagnostic(request);
 if(new URL(request.url).searchParams.get('action')!=='shopify-diagnostic')return json({error:'Unknown action'},404);
 return runShopifyDiagnostic(request);
}
export async function GET(request){
 if(process.env.VERCEL_ENV!=='preview')return json({error:'Not found'},404);
 if(isFeedbackRoute(request))return feedbackGET(request);
 if(new URL(request.url).searchParams.get('action')?.startsWith('shopify-sync-'))return syncGET(request);
 if(!allowRequest(request,'admin-summary',30))return json({error:'Rate limited'},429);
 const gate=await authorizeOwner(request);if(gate.response)return gate.response;
 const action=new URL(request.url).searchParams.get('action');
 if(['awin-report','awin-feed-status'].includes(action))return awinOwnerReport(request,action);
 if(new URL(request.url).searchParams.get('fixtures')==='1')return json(privateCatalogFixtures());
 // Capability mode never loads metrics or uses a service-role credential.
 if(new URL(request.url).searchParams.get('capability')==='1')return json({commandCenter:true});
 const {owner}=gate;
 const days=Number(new URL(request.url).searchParams.get('days')||7);if(![1,7,30,90].includes(days))return json({error:'Choose 1, 7, 30 or 90 days'},400);
 try{
  const pubTarget=resolveServerPublicCustomerTarget(process.env);
  const svcTarget=resolveServerServiceCustomerTarget('admin_metrics',process.env);
  if(!pubTarget.ok||!svcTarget.ok||pubTarget.bindingId!==svcTarget.bindingId||pubTarget.policyDigest!==svcTarget.policyDigest||pubTarget.url!==svcTarget.url){
   return json({error:'Metrics service unavailable'},503);
  }
  const base=svcTarget.url,key=svcTarget.serviceKey;
  const shopifyKey=syncConfigurationDiagnostics(process.env).configurationGuardPassed?'shopify1':'shopify0';
  const cacheKey=svcTarget.policyDigest+':'+svcTarget.bindingId+':'+base+':'+shopifyKey+':'+owner.toLowerCase()+':'+days;
  const hit=cache.get(cacheKey);if(hit&&hit.until>Date.now())return json({...hit.data,cache:{hit:true,maxAgeSeconds:45}});
  if(!pending.has(cacheKey))pending.set(cacheKey,collectMetrics({base,key,days,env:process.env}).then(data=>{if(cache.size>=4)cache.delete(cache.keys().next().value);cache.set(cacheKey,{data,until:Date.now()+45000});return data;}).finally(()=>pending.delete(cacheKey)));
  return json({...await pending.get(cacheKey),cache:{hit:false,maxAgeSeconds:45}});
 }catch(e){console.warn('Admin aggregate unavailable',e.name);return json({error:'Metrics temporarily unavailable'},503);}
}
