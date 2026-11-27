import { isForbiddenNonproductionProjectRef, resolveBrowserCustomerAuthConfig } from "../lib/customer-target-selector.mjs";
const PRODUCTION_FALLBACK_URL = "https://odxqxymwlwnbqginqems.supabase.co";
const PRODUCTION_FALLBACK_KEY = "sb_publishable_-sWs8xMX6F2r9nZOMJk6oA_9Wxyt5DZ";
const CANONICAL_PREVIEW_URL_RE = /^https:\/\/([a-z0-9-]+)\.supabase\.co$/;
const CANONICAL_PUBLISHABLE_KEY_RE = /^sb_publishable_[A-Za-z0-9_-]+$/;

function json(body,status=200) {
  return new Response(JSON.stringify(body),{
    status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
  });
}
function isPublicKey(key) {
  if(typeof key!=="string"||/\s/.test(key))return false;
  if(CANONICAL_PUBLISHABLE_KEY_RE.test(key))return true;
  // Support the older Supabase anon JWT, but NEVER expose a service-role JWT.
  if(key.startsWith("eyJ")){
    try {
      const payload=JSON.parse(Buffer.from(key.split(".")[1]||"","base64url").toString("utf8"));
      return payload.role==="anon";
    }catch{return false;}
  }
  return false;
}
export function isCanonicalPreviewSupabaseConfig({url,publishableKey}) {
  if(typeof url!=="string"||/\s/.test(url))return false;
  const match=CANONICAL_PREVIEW_URL_RE.exec(url);
  if(!match||isForbiddenNonproductionProjectRef(match[1]))return false;
  if(typeof publishableKey!=="string"||/\s/.test(publishableKey)||!CANONICAL_PUBLISHABLE_KEY_RE.test(publishableKey))return false;
  return publishableKey.length>"sb_publishable_".length&&isPublicKey(publishableKey);
}
export function resolveAuthConfig(env=process.env,options=undefined) {
  // Outside Production (Preview, Development, unset), delegate fail-closed to unified customer target selector.
  if(env?.VERCEL_ENV!=="production") {
    return resolveBrowserCustomerAuthConfig(env,options);
  }

  // Production defaults preserved unchanged; this endpoint exposes ONLY a project's public browser key.
  // Never set SUPABASE_PUBLISHABLE_KEY to a service-role or sb_secret_ key.
  const url=(env.MATCHLATCH_SUPABASE_URL||env.SUPABASE_URL||PRODUCTION_FALLBACK_URL).trim();
  const key=(env.MATCHLATCH_SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_PUBLISHABLE_KEY||PRODUCTION_FALLBACK_KEY).trim();
  if(!/^https:\/\/[A-Za-z0-9.-]+\.supabase\.co$/.test(url)||!isPublicKey(key)){
    return {enabled:false};
  }
  return {enabled:true,url,publishableKey:key,passkeysEnabled:env.MATCHLATCH_PASSKEYS_ENABLED==="true"};
}
export function GET(_request,{env=process.env,reviewedBinding}={}) {
  return json(resolveAuthConfig(env,reviewedBinding!==undefined?{reviewedBinding}:undefined));
}
