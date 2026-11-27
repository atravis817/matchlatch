import {merchantDestination} from './awin-tracking.mjs';
import {affiliateAllowed} from '../scripts/awin-import.mjs';
import {resolveServerPublicCustomerTarget,resolveDeferredCustomerTarget} from './customer-target-selector.mjs';
export const SLOTS=['hat','scarf','jacket','shirt','watch','belt','pants','socks','shoes'];
export const clean=(value,max=200)=>String(value??'').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max);
export const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
function isDeferredNonproductionDatabasePath(path){
 if(typeof path!=='string'||!path||/[\u0000-\u001f\\]/.test(path))return true;
 const rawPath=path.split('?')[0];
 let decoded;try{decoded=decodeURIComponent(rawPath);}catch{return true;}
 const segments=decoded.replace(/^\/+/,'').split('/');
 for(const seg of segments){
  const lower=seg.toLowerCase();
  if(!lower||lower==='.'||lower==='..')return true;
  if(lower==='matchlatch_catalog_staff'||lower==='matchlatch_staff_catalog_search'||lower.startsWith('matchlatch_awin_'))return true;
 }
 return false;
}
export function config(options){
 const target=resolveServerPublicCustomerTarget(process.env,options);
 if(!target.ok){const e=Error('Catalog unavailable');e.code='CUSTOMER_TARGET_DENIED';throw e;}
 return {base:target.url,key:target.publishableKey};
}
export async function database(path,{token='',method='GET',body,reviewedBinding}={}){
 const options=reviewedBinding!==undefined?{reviewedBinding}:undefined;
 if(process.env.VERCEL_ENV!=='production'&&isDeferredNonproductionDatabasePath(path)){
  resolveDeferredCustomerTarget('awin_catalog_retrieve',process.env,options);
  throw Error('Catalog unavailable');
 }
 const {base,key}=config(options);const r=await fetch(base+'/rest/v1/'+path,{method,headers:{apikey:key,...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('Catalog request failed');return r.json();
}
export async function session(request,options){
 const token=(request.headers.get('authorization')||'').match(/^Bearer ([A-Za-z0-9._-]{50,5000})$/)?.[1];
 if(!token)return null;
 const {base,key}=config(options);const r=await fetch(base+'/auth/v1/user',{headers:{apikey:key,Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)});
 if(!r.ok)return null;
 const user=await r.json();if(!user.id||user.is_anonymous)return null;
 return {user,token};
}
export async function staffAccess(account,options){
 if(process.env.VERCEL_ENV!=='preview'||!account)return false;
 const gate=resolveDeferredCustomerTarget('awin_staff_access',process.env,options);
 if(!gate.ok)return false;
 const rows=await database('matchlatch_catalog_staff?select=role&user_id=eq.'+encodeURIComponent(account.user.id),{token:account.token,...(options?.reviewedBinding!==undefined?{reviewedBinding:options.reviewedBinding}:{})});
 return rows.some(row=>row.role==='catalog');
}
export function mapCatalog(row,{privateInventory=false}={}){
 if(!row||row.currency!=='USD'||!row.available||!SLOTS.includes(row.slot))return null;
 if(!Number.isFinite(Date.parse(row.valid_until))||Date.parse(row.valid_until)<=Date.now()||!Number.isFinite(Date.parse(row.feed_imported_at)))return null;
 if(privateInventory?row.is_public!==false:row.is_public!==true||row.shipping_us_eligible!==true||Date.parse(row.valid_until)<=Date.now()||Date.parse(row.feed_imported_at)<Date.now()-86400000)return null;
 if(privateInventory&&(!Number.isFinite(Date.parse(row.source_updated_at))||Date.parse(row.source_updated_at)<Date.now()-48*3600000))return null;
 const safe=value=>{try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}};
 const image=safe(row.image_url),destination=merchantDestination(row.product_url)?.href,affiliate=row.affiliate_url,price=Number(row.price_usd);
 if(!image||!destination||!affiliate||!affiliateAllowed(affiliate,row.advertiser_id,destination)||new URL(destination).hostname.replace(/^www\./,'')!==row.merchant_host||!Number.isFinite(price)||price<=0)return null;
 return {id:'awin:'+row.advertiser_id+':'+row.source_variant_id,source:'awin',productId:'awin:'+row.advertiser_id+':'+row.source_product_id,variantId:'awin:'+row.advertiser_id+':'+row.source_variant_id,
  title:clean(row.title,250),description:clean(row.description,600),slot:row.slot,brand:clean(row.brand,150),color:clean(row.color,100),size:clean(row.size,100),fit:clean(row.fit,100),material:clean(row.material,100),
  price,currency:'USD',image,url:affiliate,merchantProductUrl:destination,merchant:clean(row.merchant_name,120),available:true,stockStatus:clean(row.stock_status,40),checkedAt:row.feed_imported_at,
  private:privateInventory,affiliateTracked:true,requiresMerchantVerification:true,stockVerifiedLive:false,shippingUsEligible:row.shipping_us_eligible===true};
}
export async function retrieveCatalog({max=10000,slot='',size='',brand='',offset=0,descending=false,privateInventory=false,account=null,colors=[],productType=''}={}){
 if(privateInventory){
  if(!await staffAccess(account)){const e=Error('Staff access required');e.status=403;throw e;}
  const rows=await database('rpc/matchlatch_staff_catalog_search',{method:'POST',token:account.token,body:{p_max:max,p_slot:slot,p_size:size,p_brand:brand,p_offset:offset,p_desc:descending}});
  return rows.map(row=>mapCatalog(row,{privateInventory:true})).filter(Boolean);
 }
 if(process.env.VERCEL_ENV!=='production'){
  resolveDeferredCustomerTarget('awin_catalog_retrieve',process.env);
  throw Error('Catalog unavailable');
 }
 const params=new URLSearchParams({select:'*',is_public:'eq.true',available:'eq.true',shipping_us_eligible:'eq.true',valid_until:'gt.'+new Date().toISOString(),price_usd:'lte.'+max,limit:'60',offset:String(offset),order:'price_usd.'+(descending?'desc':'asc')+',source_variant_id.asc'});
 if(slot)params.set('slot','eq.'+slot);if(size)params.set('size','eq.'+size);
 if(brand)params.set('brand','eq.'+brand);
 // Apply bounded, vocabulary-allowlisted evidence filters before the 60-row
 // public page. Never interpolate arbitrary input into PostgREST grammar.
 const allowedColors=new Set(['black','white','navy','blue','gray','green','olive','red','brown','beige','silver','gold','pink']);
 const terms=colors.filter(c=>allowedColors.has(c)).flatMap(c=>c==='gray'?['gray','grey']:[c]);
 const clauses=[];
 if(terms.length)clauses.push('or('+terms.flatMap(c=>['title.ilike.*'+c+'*','color.ilike.*'+c+'*']).join(',')+')');
 if(productType==='sneaker')clauses.push('or(title.ilike.*sneaker*,description.ilike.*sneaker*,title.ilike.*trainer*,description.ilike.*trainer*,title.ilike.*tennis shoe*,description.ilike.*tennis shoe*)');
 if(clauses.length)params.set('and','('+clauses.join(',')+')');
 const rows=await database('matchlatch_awin_products?'+params);return rows.map(row=>mapCatalog(row)).filter(Boolean);
}
