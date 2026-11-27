
    (function(){
      "use strict";
      const key="matchlatch-appearance-v1";
      const allowed=["system","light","dark"];
      // Same-tab navigation carries appearance only, never account identity or data.
      const sessionKey="matchlatch-appearance-session-v1";
      let preference="system";
      try{const saved=sessionStorage.getItem(sessionKey);if(allowed.includes(saved))preference=saved;}catch{}
      let accountId=null;
      // Appearance changes by signed-out visitors are session-only; signed-in choices are account-scoped on this device.
      const device=()=>window.matchMedia?.("(prefers-color-scheme: dark)")?.matches?"dark":"light";
      const update=()=>{
        try{sessionStorage.setItem(sessionKey,preference);}catch{}
        const theme=preference==="system"?device():preference;
        document.documentElement.setAttribute("data-theme",theme);
        document.documentElement.style.colorScheme=theme;
        const meta=document.querySelector('meta[name="theme-color"]');
        if(meta)meta.content=theme==="dark"?"#141714":"#f8f8f6";
      };
      window.MatchlatchAppearance={
        get:()=>preference,
        effective:()=>document.documentElement.getAttribute("data-theme"),
        set:next=>{
          if(!allowed.includes(next))return;
          preference=next;
          if(accountId)try{localStorage.setItem(key+"-"+accountId,next);}catch{}
          update();
          window.dispatchEvent(new CustomEvent("matchlatch:appearance",{detail:{preference,effective:window.MatchlatchAppearance.effective()}}));
        }
      };
      update();
      window.addEventListener("pageshow",()=>{
        try{const saved=sessionStorage.getItem(sessionKey);if(allowed.includes(saved))preference=saved;}catch{}
        update();
      });
      window.addEventListener("matchlatch:auth-user",event=>{
        accountId=event.detail?.user?.id||null;
        preference="system";
        if(accountId)try{
          const stored=localStorage.getItem(key+"-"+accountId);
          if(allowed.includes(stored))preference=stored;
        }catch{}
        update();
        window.dispatchEvent(new CustomEvent("matchlatch:appearance",{detail:{preference,effective:window.MatchlatchAppearance.effective()}}));
      });
      try{
        const media=window.matchMedia?.("(prefers-color-scheme: dark)");
        const onSystemChange=()=>{
          if(preference!=="system")return;
          update();
          window.dispatchEvent(new CustomEvent("matchlatch:appearance",{
            detail:{preference,effective:window.MatchlatchAppearance.effective()}
          }));
        };
        if(media?.addEventListener)media.addEventListener("change",onSystemChange);
        else if(media?.addListener)media.addListener(onSystemChange);
      }catch{}
    })();
  