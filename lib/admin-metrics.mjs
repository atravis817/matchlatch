// Server-only aggregation. Never return emails, user IDs, payloads or raw import errors.
export const DAY=86400000;
export function periodWindow(days,now=new Date()){if(![1,7,30,90].includes(days))throw Error('Invalid period');const end=now.getTime(),start=end-days*DAY;return {days,start,end,previousStart:start-days*DAY,monthStart:Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)};}
const at=v=>Date.parse(v),inside=(v,a,b)=>Number.isFinite(at(v))&&at(v)>=a&&at(v)<b;
export const rate=(n,d)=>d?100*n/d:null;
export function metric(id,label,current,{previous=null,unit='count',note='',direction='neutral'}={}){return {id,label,current,previous,change:current===null||previous===null?null:current-previous,changePercent:current===null||previous===null||previous===0?null:100*(current-previous)/Math.abs(previous),unit,note,direction};}
const compare=(id,label,rows,key,w,opt={})=>metric(id,label,rows.filter(r=>inside(r[key],w.start,w.end)).length,{...opt,previous:rows.filter(r=>inside(r[key],w.previousStart,w.start)).length});
function series(rows,key,w){const map=new Map();for(let t=Math.floor(w.start/DAY)*DAY;t<w.end;t+=DAY)map.set(new Date(t).toISOString().slice(0,10),0);for(const r of rows)if(inside(r[key],w.start,w.end)){const d=new Date(r[key]).toISOString().slice(0,10);map.set(d,(map.get(d)||0)+1);}return [...map].map(([date,value])=>({date,value}));}
const group=(rows,key)=>{const map=new Map();for(const r of rows){const label=String(r[key]||'Unknown').slice(0,100);map.set(label,(map.get(label)||0)+1);}return [...map].map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value||a.label.localeCompare(b.label)).slice(0,40);};
const amount=(rows,key)=>rows.reduce((n,r)=>{const v=Number(r[key]??0);if(!Number.isFinite(v)||v<0)throw Error('Invalid meter');return n+v;},0);
export function summarizeCatalog(rows,w){const available=rows.filter(r=>r.available===true),pub=rows.filter(r=>r.is_public===true),fresh=hours=>rows.filter(r=>at(r.feed_imported_at)>=w.end-hours*3600000&&at(r.feed_imported_at)<=w.end);return {status:'ok',scope:'Current snapshot. The period filter does not reconstruct historical catalog totals.',metrics:[metric('imported','Catalog records',rows.length),metric('private','Private records',rows.filter(r=>r.is_public===false).length),metric('public','Public records',pub.length),metric('available','Advertised in stock',available.length,{note:'Feed snapshot, not live retailer stock.'}),metric('eligible','Public eligibility flags',rows.filter(r=>r.is_public&&r.shipping_us_eligible&&r.available&&at(r.valid_until)>w.end&&at(r.feed_imported_at)>=w.end-DAY&&at(r.feed_imported_at)<=w.end).length,{note:'Public, US, available, unexpired and feed ≤24h; not a verified exact-size shopping offer.'}),metric('availability','Advertised availability',rate(available.length,rows.length),{unit:'percent'}),metric('unexpired','Unexpired records',rows.filter(r=>at(r.valid_until)>w.end).length),metric('stockFresh','Stock snapshots ≤24h',fresh(24).length),metric('priceFresh','Price snapshots ≤1h',fresh(1).length),metric('sizeCoverage','Size coverage',rate(rows.filter(r=>String(r.size||'').trim()).length,rows.length),{unit:'percent'}),metric('imageCoverage','Image URL coverage',rate(rows.filter(r=>/^https:\/\//.test(r.image_url||'')).length,rows.length),{unit:'percent',note:'HTTPS URL presence; not an image retrieval test.'})],breakdowns:{category:group(rows,'slot'),retailer:group(rows,'merchant_name')},series:[]};}
export function summarizeAccounts(rows,w){return {status:'ok',scope:'Supabase accounts. Latest sign-in timestamps are not a session history or DAU/MAU.',metrics:[metric('registered','Registered accounts',rows.length),metric('verified','Email-verified accounts',rows.filter(r=>r.email_confirmed_at).length),metric('verificationRate','Email verification rate',rate(rows.filter(r=>r.email_confirmed_at).length,rows.length),{unit:'percent'}),metric('nonAnonymous','Non-anonymous accounts',rows.filter(r=>!r.is_anonymous).length),compare('signups','New registrations',rows,'created_at',w,{direction:'higher'}),compare('verifications','Email confirmations',rows,'email_confirmed_at',w,{direction:'higher'}),compare('recentSignIns','Latest sign-in within period',rows,'last_sign_in_at',w,{note:'Accounts, not sign-in events. Each user has one latest timestamp.'})],series:[{id:'signups',label:'Registrations by UTC day',points:series(rows,'created_at',w)}]};}
export function summarizeSaved(rows,w){const active=rows.filter(r=>!r.is_deleted);return {status:'ok',scope:'Current saved rows. Latest update is not original creation or number of save actions.',metrics:[metric('records','Saved records',active.length),metric('looks','Saved look records',active.filter(r=>r.kind==='looks').length),metric('contributors','Accounts with saved records',new Set(active.map(r=>r.user_id)).size),compare('updated','Saved records last updated',active,'updated_at',w)],breakdowns:{kind:group(active,'kind')},series:[{id:'updated',label:'Records by latest update · UTC',points:series(active,'updated_at',w)}]};}
export function summarizeAI(rows,w){const current=rows.filter(r=>inside(r.created_at,w.start,w.end)),previous=rows.filter(r=>inside(r.created_at,w.previousStart,w.start)),completed=current.filter(r=>r.outcome==='completed'),monthly=rows.filter(r=>inside(r.created_at,w.monthStart,w.end));const held=amount(monthly.map(r=>({held:Math.max(Number(r.reserved_usd||0),Number(r.actual_usd||0))})),'held');return {status:'ok',scope:'Application cost estimates, not provider invoices. Reservations share the existing development budget.',metrics:[compare('requests','AI requests',rows,'created_at',w),metric('completed','Completed requests',completed.length,{previous:previous.filter(r=>r.outcome==='completed').length,direction:'higher'}),metric('failed','Failed requests',current.filter(r=>r.outcome==='failed').length,{previous:previous.filter(r=>r.outcome==='failed').length,direction:'lower'}),metric('pending','Reserved / unfinished',current.filter(r=>r.outcome==='reserved').length),metric('successRate','Completion rate',rate(completed.length,current.length),{unit:'percent',previous:rate(previous.filter(r=>r.outcome==='completed').length,previous.length),direction:'higher'}),metric('estimatedCost','Metered estimated cost',amount(current,'actual_usd'),{unit:'usd',previous:amount(previous,'actual_usd'),note:'Unknown costs may remain held as reservations.'}),metric('averageCost','Estimated cost / completed request',completed.length?amount(completed,'actual_usd')/completed.length:null,{unit:'usd'}),metric('inputTokens','Input tokens',amount(current,'input_tokens')),metric('outputTokens','Output tokens',amount(current,'output_tokens')),metric('searchCalls','Search tool calls',amount(current,'search_calls')),metric('monthBudgetUsed','Monthly budget held',held,{unit:'usd',note:'Sum of max(reserved, metered), not billed cost.'}),metric('monthBudgetRemaining','Monthly budget remaining',Math.max(0,5-held),{unit:'usd',note:'$5 cap; $3 alert. No spending settings changed.'})],budget:{cap:5,alert:3,held,alertReached:held>=3},breakdowns:{outcome:group(current,'outcome'),operation:group(current,'operation')},series:[{id:'requests',label:'AI requests by UTC day',points:series(rows,'created_at',w)}]};}
export function summarizeImports(rows,w){const current=rows.filter(r=>inside(r.started_at,w.start,w.end));return {status:'ok',scope:'Import log. Operation counts across runs are not distinct product counts.',metrics:[compare('runs','Import runs',rows,'started_at',w),metric('succeeded','Successful runs',current.filter(r=>r.status==='succeeded').length),metric('failed','Failed runs',current.filter(r=>r.status==='failed').length),metric('successRate','Import success rate',rate(current.filter(r=>r.status==='succeeded').length,current.length),{unit:'percent'}),...['inserted','updated','unchanged','removed'].map(key=>metric(key,key[0].toUpperCase()+key.slice(1)+' operations',amount(current,key)))],latest:[...rows].sort((a,b)=>at(b.started_at)-at(a.started_at)).slice(0,10).map(r=>({startedAt:r.started_at,finishedAt:r.finished_at,status:r.status,total:r.total,inserted:r.inserted,updated:r.updated,unchanged:r.unchanged,removed:r.removed,hasError:Boolean(r.error),durationSeconds:r.finished_at?Math.max(0,(at(r.finished_at)-at(r.started_at))/1000):null})),series:[{id:'runs',label:'Import runs by UTC day',points:series(rows,'started_at',w)}]};}
export function summarizeShopify({counts={},state=[],jobs=[]}={},w){
 const c=counts&&typeof counts==='object'?counts:{};
 const stateRow=Array.isArray(state)&&state[0]?state[0]:null;
 const lastFullRunAt=stateRow?.last_full_run||null;
 const lastFullMs=Date.parse(String(lastFullRunAt||''));
 const hoursSinceFullSync=Number.isFinite(lastFullMs)&&lastFullMs<=w.end?Math.max(0,Math.round(((w.end-lastFullMs)/3600000)*10)/10):null;
 const safeJobs=Array.isArray(jobs)?jobs:[];
 const currentJobs=safeJobs.filter(j=>inside(j.started_at,w.start,w.end));
 const succeeded=currentJobs.filter(j=>j.status==='succeeded').length;
 const failed=currentJobs.filter(j=>j.status==='failed').length;
 const staleVariants=Number(c.stale||0);
 const freshnessStatus=hoursSinceFullSync!==null&&hoursSinceFullSync<=26?'recent_verified_full_sync':(staleVariants>0||Number.isFinite(lastFullMs))?'stale':'unknown';
 return {
  status:'ok',
  freshnessStatus,
  scope:'Isolated Shopify Preview sync database (pfcdgt-is.myshopify.com). Sync snapshots are not live checkout stock or proof of an active nightly scheduler.',
  metrics:[
   metric('shopifyProducts','Shopify products synced',Number(c.totalProducts??0)),
   metric('shopifyVariants','Shopify variants synced',Number(c.totalVariants??0)),
   metric('shopifyPublic','Publicly approved variants',Number(c.public??0)),
   metric('shopifyPrivate','Private / unapproved variants',Number(c.private??0)),
   metric('shopifyApproved','Variants with publication approval',Number(c.approved??0)),
   metric('shopifyBlocked','Variants with policy warnings',Number(c.blocked??0),{direction:'lower'}),
   metric('staleVariants','Stale variants (>26h)',staleVariants,{direction:'lower',note:'Withheld from public browse and recommendation when observed_at exceeds 26h.'}),
   metric('shopifyRetired','Retired variants',Number(c.retired??0)),
   metric('hoursSinceFullSync','Hours since verified full sync',hoursSinceFullSync,{direction:'lower',note:'Null when no completed non-dry-run full sync has been recorded.'}),
   metric('shopifySyncRuns','Recorded sync runs in window',currentJobs.length,{note:'Up to latest 10 jobs fetched for Preview overview.'}),
   metric('shopifySyncSuccessRate','Recorded sync completion rate',rate(succeeded,currentJobs.length),{unit:'percent',direction:'higher'}),
   metric('shopifySyncFailed','Recorded failed sync runs',failed,{direction:'lower'})
  ],
  series:[{id:'shopifyRuns',label:'Shopify sync runs by UTC day',points:series(safeJobs,'started_at',w)}]
 };
}
export function summarizeTraffic({users=[],aiRows=[],savedRows=[]}={},w){
 const activeSaved=Array.isArray(savedRows)?savedRows.filter(r=>!r.is_deleted):[];
 const safeUsers=Array.isArray(users)?users:[];
 const safeAi=Array.isArray(aiRows)?aiRows:[];
 return {
  status:'ok',
  scope:'Observed authenticated account sign-in timestamps and server-metered API requests only. Anonymous visitors, page views, and DAU/MAU are not collected.',
  metrics:[
   compare('trafficRecentSignIns','Accounts with latest sign-in in window',safeUsers,'last_sign_in_at',w,{direction:'higher',note:'Each user record retains only one latest sign-in timestamp, not full session history.'}),
   compare('trafficSignups','New registrations in window',safeUsers,'created_at',w,{direction:'higher'}),
   compare('trafficMeteredApi','Metered AI & research requests',safeAi,'created_at',w,{note:'Includes matchlatch_ai_usage rows only; un-metered catalog GETs and page loads are excluded.'}),
   compare('trafficSavedUpdates','Saved closet/profile record updates',activeSaved,'updated_at',w),
   metric('trafficPageViews','Visitors, page views & DAU/MAU',null,{note:'Unavailable — no page/session analytics integration in V1.2 Preview.'})
  ],
  series:[{id:'meteredTraffic',label:'Metered API requests by UTC day',points:series(safeAi,'created_at',w)}]
 };
}
export function summarizeSubscriptions(){
 return {
  status:'unavailable',
  future:true,
  availabilityClass:'future_not_live',
  scope:'Future capability (V1.3+): subscriptions are not enabled in V1.2.',
  reason:'Future capability (not live in V1.2): paid subscription tiers, trials, active subscribers, MRR, and subscription churn are not implemented or billed. Zero subscriber metrics are fabricated.',
  metrics:[],
  series:[]
 };
}
export const unavailableMetrics=[
 {label:'Visitors, page views, DAU / MAU',reason:'No page/session analytics integration.'},
 {label:'Conversion funnel and cart abandonment',reason:'No validated funnel event history.'},
 {label:'Sales, revenue, AOV, affiliate commission',reason:'No reconciled order or affiliate conversion integration.'},
 {label:'Retention, churn, LTV, acquisition cost',reason:'Insufficient cohort, transaction and acquisition data.'},
 {label:'Errors, latency, uptime and SLA',reason:'No aggregated monitoring integration.'},
 {label:'Historical catalog growth',reason:'No original product creation history or saved catalog snapshots.'},
 {label:'Subscription tiers, active subscribers, MRR & trial conversion (future)',reason:'Future V1.3+ capability; no subscription billing integration is live in V1.2.'}
];
