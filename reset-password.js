(()=>{'use strict';
const $=id=>document.getElementById(id);
const form=$('reset-form'),password=$('password'),confirmPassword=$('confirm-password'),submit=$('reset-submit'),status=$('reset-status'),success=$('reset-success');
let client=null,linkReady=false,redirecting=false;

function setStatus(message,kind){status.textContent=message;status.className=kind||'';}
function fail(message){linkReady=false;form.hidden=true;setStatus(message||'This password reset link is invalid or has expired. Request a new reset email.','error');}
// Supabase auth messages are user-facing and contain no token material.
function messageFor(error,fallback){
  const text=typeof error?.message==='string'?error.message.trim():'';
  return text&&text.length<=300?text:fallback;
}

function readLink(){
  const hash=location.hash.startsWith('#')?location.hash.slice(1):'';
  const search=location.search.startsWith('?')?location.search.slice(1):'';
  return {hash:new URLSearchParams(hash),query:new URLSearchParams(search)};
}

async function init(){
  const {hash,query}=readLink();
  const accessToken=hash.get('access_token')||query.get('access_token');
  const refreshToken=hash.get('refresh_token')||query.get('refresh_token');
  const type=hash.get('type')||query.get('type');
  const errorCode=hash.get('error')||query.get('error');
  const errorDescription=hash.get('error_description')||query.get('error_description');
  // Remove the recovery token from the address bar and history before any await.
  if(location.hash)history.replaceState(null,'',location.pathname+location.search);

  if(errorDescription||errorCode){fail(errorDescription||'This reset link is no longer valid ('+errorCode+'). Request a new reset email.');return;}
  if(type&&type!=='recovery'){fail('This is not a password reset link. Open the link from your recovery email again.');return;}
  if(!accessToken){fail('No password reset token was found. Open the newest link from your recovery email.');return;}
  if(!refreshToken){fail('This reset link is incomplete. Request a new password reset email.');return;}

  setStatus('Verifying your reset link…');
  try{
    const response=await fetch('/api/auth-config',{cache:'no-store'});
    const cfg=await response.json().catch(()=>null);
    if(!response.ok||!cfg?.enabled||!cfg.url||!cfg.publishableKey)throw Error('Password reset is unavailable right now. Try again shortly.');
    const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
    client=createClient(cfg.url,cfg.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
    const {error}=await client.auth.setSession({access_token:accessToken,refresh_token:refreshToken});
    if(error)throw error;
    linkReady=true;
    form.hidden=false;
    setStatus('Reset link verified. Choose a new password.');
    password.focus();
  }catch(error){
    fail(messageFor(error,'This password reset link is invalid or has expired. Request a new reset email.'));
  }
}

function showSuccess(){
  form.hidden=true;
  submit.disabled=true;
  success.hidden=false;
  setStatus('Password updated.','success');
  if(!redirecting){
    redirecting=true;
    setTimeout(()=>location.replace('/admin.html'),1200);
  }
}

form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!linkReady||!client||submit.disabled)return;
  const next=password.value,again=confirmPassword.value;
  if(next.length<6){setStatus('Use at least 6 characters.','error');password.focus();return;}
  if(next!==again){setStatus('The two passwords do not match.','error');confirmPassword.focus();return;}
  submit.disabled=true;
  setStatus('Saving your new password…');
  try{
    const {error}=await client.auth.updateUser({password:next});
    if(error)throw error;
    password.value='';
    confirmPassword.value='';
    showSuccess();
  }catch(error){
    submit.disabled=false;
    setStatus(messageFor(error,'Your password could not be updated. Try again.'),'error');
  }
});

void init();
})();
