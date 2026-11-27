
    (function () {
      "use strict";
      const $ = id => document.getElementById(id);
      const storedFields = ["look","fit","occasion","budget","notes","aesthetic","palette","coordination","climate","sizeAudience","topSystem","topSize","bottomSystem","bottomSize","waist","inseam","dressSystem","dressSize","suitJacketSystem","suitJacketSize","suitChest","suitJacketLength","suitSleeve","suitPantSystem","suitPantSize","suitPantWaist","suitPantInseam","shoeSystem","shoeSize","shoeWidth","hatSystem","hatSize","beltSystem","beltSize","gloveSize","ringSystem","ringSize"];
      let imageData = null;
      let imageUrl = null;
      let photoGeneration = 0;
      let profileRevision = 0;
      let analyzeTicket = 0;
      const defaults = {look:"Unisex",fit:"Relaxed",occasion:"Everyday",budget:"200",notes:"",aesthetic:"No preference",palette:"No preference",coordination:"Balance / let AI decide",climate:"Any season",sizeAudience:"Unisex",topSystem:"Unisex alpha",topSize:"",bottomSystem:"Unisex alpha",bottomSize:"",waist:"",inseam:"",dressSystem:"Unisex alpha",dressSize:"",suitJacketSystem:"Men's US chest (in)",suitJacketSize:"",suitChest:"",suitJacketLength:"",suitSleeve:"",suitPantSystem:"Men's waist (in)",suitPantSize:"",suitPantWaist:"",suitPantInseam:"",shoeSystem:"US men's",shoeSize:"",shoeWidth:"",hatSystem:"Unisex / adjustable",hatSize:"",beltSystem:"Unisex alpha",beltSize:"",gloveSize:"",ringSystem:"US",ringSize:""};

      function setStatus(message) {
        $("status").textContent = message;
        // Upload feedback must be visible on the first step, not hidden in Preferences.
        const page=$("screen-studio"),step=$("studio-flow-message");
        if(page?.dataset.studioView==="piece"&&step)step.textContent=message;
      }
      function money(value) { return new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}).format(value); }
      function profile() {
        return {look:$("look").value,fit:$("fit").value,occasion:$("occasion").value,budget:Math.max(25,Math.min(10000,Number($("budget").value)||200)),notes:$("notes").value.trim(),aesthetic:$("aesthetic").value,palette:$("palette").value,coordination:$("coordination").value,climate:$("climate").value,sizeAudience:$("sizeAudience").value,topSystem:$("topSystem").value,topSize:$("topSize").value,bottomSystem:$("bottomSystem").value,bottomSize:$("bottomSize").value,waist:$("waist").value,inseam:$("inseam").value,dressSystem:$("dressSystem").value,dressSize:$("dressSize").value,suitJacketSystem:$("suitJacketSystem").value,suitJacketSize:$("suitJacketSize").value,suitChest:$("suitChest").value,suitJacketLength:$("suitJacketLength").value,suitSleeve:$("suitSleeve").value,suitPantSystem:$("suitPantSystem").value,suitPantSize:$("suitPantSize").value,suitPantWaist:$("suitPantWaist").value,suitPantInseam:$("suitPantInseam").value,shoeSystem:$("shoeSystem").value,shoeSize:$("shoeSize").value,shoeWidth:$("shoeWidth").value,hatSystem:$("hatSystem").value,hatSize:$("hatSize").value,beltSystem:$("beltSystem").value,beltSize:$("beltSize").value,gloveSize:$("gloveSize").value,ringSystem:$("ringSystem").value,ringSize:$("ringSize").value};
      }
      // User-selected sizing systems are independent of style expression.
      // We do not automatically convert sizes between retailers or gendered charts.
      const alpha = ["XXS","XS","S","M","L","XL","XXL","2XL","3XL","4XL","5XL","6XL"];
      const numeric = (from,to,step=1) => Array.from({length:Math.round((to-from)/step)+1},(_,i)=>
        String(Number((from+i*step).toFixed(2))));
      const systems = {
        "Unisex alpha":alpha,"Men's alpha":alpha,"Women's alpha":alpha,
        "Men's US chest (in)":numeric(30,74,1),
        "Men's UK chest (in)":numeric(30,74,1),
        "Men's EU jacket numeric":numeric(40,84,2),
        "Men's waist (in)":numeric(22,70),
        "Women's US numeric":["00","0",...numeric(2,34,2)],
        "Women's UK numeric":numeric(4,36,2),
        "Women's EU numeric":numeric(32,62,2),
        "US numeric":["00","0",...numeric(2,34,2)],
        "UK numeric":numeric(4,36,2),"EU numeric":numeric(32,62,2),
        "US men's":numeric(3,18,.5),"US women's":numeric(4,18,.5),
        "US unisex (men's scale)":numeric(3,18,.5),
        "UK":numeric(2,16,.5),"EU":numeric(33,52),
        "JP / CM":numeric(20,33,.5),
        "Unisex / adjustable":["One size","Adjustable"],
        "Alpha":alpha,
        "Head circumference (cm)":numeric(48,66),
        "Head circumference (in)":numeric(19,26,.25),
        "Inches":numeric(24,60,2),"Centimeters":numeric(65,150,5),
        "US":numeric(3,16,.5),
        "EU circumference (mm)":numeric(44,76),
      };
      systems["US fitted"]=Array.from({length:19},(_,i)=>{
        const eighths=52+i; const whole=Math.floor(eighths/8);
        const remainder=eighths%8;
        const fractions=["","1/8","1/4","3/8","1/2","5/8","3/4","7/8"];
        return whole+(remainder?" "+fractions[remainder]:"");
      });
      // Ring UK uses alphabetical sizes, while UK footwear uses numeric.
      const optionsFor=(systemId,system)=>{
        if(systemId==="ringSystem"&&system==="UK")return "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
        return systems[system] || alpha;
      };
      const dynamicPairs=[
        ["topSystem","topSize"],["bottomSystem","bottomSize"],["dressSystem","dressSize"],
        ["suitJacketSystem","suitJacketSize"],["suitPantSystem","suitPantSize"],
        ["shoeSystem","shoeSize"],["hatSystem","hatSize"],["beltSystem","beltSize"],["ringSystem","ringSize"]
      ];
      const fillSizeOptions=(systemId,sizeId,previous="")=>{
        const sel=$(sizeId);
        sel.replaceChildren(new Option("Not specified",""));
        const system=$(systemId).value;
        for(const size of optionsFor(systemId,system))sel.add(new Option(size,size));
        if([...sel.options].some(o=>o.value===previous))sel.value=previous;
      };
      let saved={};
      // Legacy device profiles are only considered during explicit account migration.
      // Anonymous visitors start with neutral Studio defaults.
      saved={};
      const dynamicSizes=new Set(dynamicPairs.map(pair=>pair[1]));
      storedFields.filter(id=>!dynamicSizes.has(id)).forEach(id=>{
        const el=$(id);
        const value=saved[id]===undefined?defaults[id]:saved[id];
        el.value=Array.isArray(value)?(value.length===1?value[0]:""):el.tagName==="SELECT"&&![...el.options].some(o=>o.value===String(value))?"":value;
      });
      for(const [system,size] of dynamicPairs)fillSizeOptions(system,size,saved[size] || "");
      const saveProfile=(changedField)=>{
        try {
          if(window.MatchlatchCloud?.isSignedIn?.()){
            const rawProf=profile();
            if(changedField&&$(changedField))rawProf[changedField]=$(changedField).value;
            const payload=window.MatchlatchStyleProfileV12?.syncFromLegacyStudio
              ? window.MatchlatchStyleProfileV12.syncFromLegacyStudio(rawProf,window.MatchlatchLibrary?.getUserId?.(),[changedField],({...window.MatchlatchStyleProfileV12.store.captureScope(),operationId:"legacy-"+profileRevision}))
              : rawProf;
            if(payload?.styleProfileV12)window.MatchlatchCloud.updateProfile(payload,({...window.MatchlatchStyleProfileV12.store.captureScope(),operationId:"legacy-"+profileRevision}));
          }
          else return; // Browsing without an account never saves personal style preferences.
        }catch{}
      };
      // Existing device-only profile data remains available only for explicit legacy import.
      window.MatchlatchStyleProfile={
        get:profile,
        getGuest:()=>{
          try{return JSON.parse(localStorage.getItem("matchlatch-style-v1")||"null");}
          catch{return null;}
        },
        apply:(values,opts={})=>{
          profileRevision++;
          let incoming=values;
          if(!opts?.fromCanonicalSync&&values?.styleProfileV12){
            const api=window.MatchlatchStyleProfileV12,scope={...api?.store?.captureScope?.(),operationId:"hydrate-"+profileRevision};
            if(!scope?.ownerId)return;
            const merged=api?.importCloudProfilePayload?.(scope.ownerId,values,scope);
            if(merged?.preferences)incoming=api.mapCanonicalToLegacyStudio(merged,values);
          }
          const v=incoming&&typeof incoming==='object'?incoming:defaults;
          storedFields.filter(id=>!dynamicSizes.has(id)).forEach(id=>{
            const el=$(id),value=v[id]===undefined?defaults[id]:v[id];
            el.value=Array.isArray(value)?(value.length===1?value[0]:""):el.tagName==="SELECT"&&![...el.options].some(o=>o.value===String(value))?"":value;
          });
          for(const [system,size] of dynamicPairs)fillSizeOptions(system,size,v[size]||"");

        },
        restoreGuest:()=>{
          let guest={};
          try{guest=JSON.parse(localStorage.getItem("matchlatch-style-v1")||"{}")||{};}catch{}
          window.MatchlatchStyleProfile.apply(guest);
        }
      };
      storedFields.forEach(id=>$(id).addEventListener("change",()=>{profileRevision++;saveProfile(id);}));
      ["budget","notes"].forEach(id=>$(id).addEventListener("input",()=>{profileRevision++;saveProfile(id);}));
      dynamicPairs.forEach(([system,size])=>{
        $(system).addEventListener("change",()=>{
          profileRevision++;
          fillSizeOptions(system,size);
          saveProfile(system);
        });
      });
      ["itemtype","itemcolor","beta-code"].forEach(id=>{
        $(id)?.addEventListener("change",()=>{profileRevision++;});
        $(id)?.addEventListener("input",()=>{profileRevision++;});
      });
      $("photo-consent")?.addEventListener("change",()=>{
        if(!$("photo-consent").checked)photoGeneration++;
      });

      window.MatchlatchResetStudio=()=>{
        photoGeneration++;
        analyzeTicket++;
        window.MatchlatchShop?.reset?.();
        window.MatchlatchCamera?.close?.();
        imageData=null;
        if(imageUrl)URL.revokeObjectURL(imageUrl);
        imageUrl=null;
        $("photo").value="";
        if($("photo-consent"))$("photo-consent").checked=false;
        const analyzeBtn=$("analyze");
        if(analyzeBtn){analyzeBtn.disabled=false;analyzeBtn.textContent="Build my look with AI ↗";}
        $("preview").removeAttribute("src");
        $("preview-box").style.display="none";
        $("studio-photo-sources").hidden=false;
        $("drop").style.display="flex";
        $("change").hidden=true;
        $("retake-camera").hidden=true;
        $("result-photo").removeAttribute("src");
        $("result-photo").hidden=true;
        $("results").style.display="none";
        $("suggestions").replaceChildren();
        $("look-actions").replaceChildren();
        setStatus("");
      };
      window.addEventListener("matchlatch:auth-transition",()=>{
        photoGeneration++;
        analyzeTicket++;
        if($("photo-consent"))$("photo-consent").checked=false;
        const analyzeBtn=$("analyze");
        if(analyzeBtn){analyzeBtn.disabled=false;analyzeBtn.textContent="Build my look with AI ↗";}
      });

      async function loadImage(file,fromCamera=false) {
        if (!file || !file.type.startsWith("image/")) { setStatus("Please choose an image file."); return false; }
        if (file.size > 18 * 1024 * 1024) { setStatus("That image is too large. Choose one under 18 MB."); return false; }
        const decodeTicket = ++photoGeneration, decodeUser = window.MatchlatchLibrary?.getUserId?.() || null;
        if($("photo-consent"))$("photo-consent").checked=false;
        const candidate = URL.createObjectURL(file);
        const img = new Image();
        try {
          await new Promise((resolve,reject) => { img.onload=resolve; img.onerror=reject; img.src=candidate; });
          if (decodeTicket !== photoGeneration || (window.MatchlatchLibrary?.getUserId?.() || null) !== decodeUser) {
            URL.revokeObjectURL(candidate);
            return false;
          }
          const ratio = Math.min(1,1024/Math.max(img.naturalWidth,img.naturalHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1,Math.round(img.naturalWidth * ratio));
          canvas.height = Math.max(1,Math.round(img.naturalHeight * ratio));
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("No canvas");
          ctx.fillStyle="#ffffff";ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(img,0,0,canvas.width,canvas.height);
          const nextImageData = canvas.toDataURL("image/jpeg",0.76);
          if (decodeTicket !== photoGeneration || (window.MatchlatchLibrary?.getUserId?.() || null) !== decodeUser) {
            URL.revokeObjectURL(candidate);
            return false;
          }
          photoGeneration++;
          if($("photo-consent"))$("photo-consent").checked=false;
          imageData = nextImageData;
          if (imageUrl) URL.revokeObjectURL(imageUrl);
          imageUrl = candidate;
          $("preview").src = candidate;
          $("preview-box").style.display = "block";
          $("studio-photo-sources").hidden=true;
          $("drop").style.display = "none";
          $("change").hidden = false;
          $("retake-camera").hidden=false;
          $("retake-camera").textContent=fromCamera?"Retake photo":"Take a photo";
          $("results").style.display = "none";
          setStatus("Photo ready. Build your look with AI or choose Guided Styling.");
          return true;
        } catch {
          URL.revokeObjectURL(candidate);
          if (decodeTicket === photoGeneration && (window.MatchlatchLibrary?.getUserId?.() || null) === decodeUser) {
            setStatus("This image format could not be opened. Try a JPG or PNG.");
          }
          return false;
        }
      }

      window.MatchlatchStudioPhoto=Object.freeze({loadFile:file=>loadImage(file,true),getImage:()=>imageData});
      $("photo").addEventListener("change",event => {void loadImage(event.target.files && event.target.files[0]);});
      $("camera-fallback").addEventListener("change",event => {
        if(event.target.files?.[0])void loadImage(event.target.files[0],true);
        event.target.value="";
      });
      $("retake-camera").addEventListener("click",()=> $("open-camera").click());
      $("change").addEventListener("click",() => { $("photo").value="";$("photo").click(); });
      const drop = $("drop");
      drop.addEventListener("keydown",event=>{
        if(event.key!=="Enter"&&event.key!==" ")return;
        event.preventDefault();
        $("photo").click();
      });
      ["dragenter","dragover"].forEach(type => drop.addEventListener(type,event => { event.preventDefault();drop.classList.add("drag"); }));
      ["dragleave","drop"].forEach(type => drop.addEventListener(type,event => { event.preventDefault();drop.classList.remove("drag"); }));
      drop.addEventListener("drop",event => loadImage(event.dataTransfer && event.dataTransfer.files[0]));

      const palette = color => {
        const c = color.toLowerCase();
        if (/black|charcoal|dark/.test(c)) return ["stone","off-white","silver"];
        if (/blue|denim|navy/.test(c)) return ["cream","charcoal","tan"];
        if (/white|cream|beige|ivory/.test(c)) return ["dark navy","olive","brown"];
        if (/green|olive|sage/.test(c)) return ["ecru","black","tan"];
        if (/red|burgundy|maroon|pink/.test(c)) return ["charcoal","cream","black"];
        if (/brown|tan|camel|khaki/.test(c)) return ["off-white","navy","black"];
        return ["charcoal","cream","taupe"];
      };

      function guided() {
        const category = $("itemtype").value.split(":")[0];
        const itemName = $("itemtype").selectedOptions[0]?.textContent || "Item";
        const color = $("itemcolor").value.trim();
        if (!category || !color) {
          window.MatchlatchStudioFlow?.open("piece");
          document.querySelector(".manual-details").open=true;
          document.getElementById("studio-flow-message").textContent="Choose an item type and main color to use Guided Styling.";
          if(!category)$("itemtype").focus();else $("itemcolor").focus();
          setStatus("Choose an item type and main color first.");
          return;
        }
        photoGeneration++;
        analyzeTicket++;
        const analyzeBtn=$("analyze");
        if(analyzeBtn){analyzeBtn.disabled=false;analyzeBtn.textContent="Build my look with AI ↗";}
        const choices = {
          top:["bottoms","shoes","lightweight outerwear"],
          bottom:["top","shoes","accessory"],
          shoes:["top","bottoms","outerwear"],
          outerwear:["top","bottoms","shoes"],
          dress:["shoes","accessory","outerwear"],
          accessory:["top","bottoms","shoes"],
          other:["top","bottoms","shoes"]
        };
        const p = profile();
        // Coordinate tailored separates when the photographed piece is suit-related.
        if (/suit jacket|tuxedo jacket/i.test(itemName)) {
          choices[category] = ["suit trousers","dress shirt","dress shoes"];
        } else if (/suit trousers|suit pants|tuxedo trousers/i.test(itemName)) {
          choices[category] = ["suit jacket","dress shirt","dress shoes"];
        } else if (/^suit$|three-piece suit|tuxedo/i.test(itemName)) {
          choices[category] = ["dress shirt","dress shoes","belt"];
        }
        const colors = p.palette === "Monochrome" ? [color,color,color] :
          p.palette === "Earth tones" ? ["olive","sand","brown"] :
          p.palette === "Black and white" ? ["black","white","black"] :
          p.palette === "Pastels" ? ["sage","powder blue","cream"] :
          p.palette === "Bold colors" ? ["cobalt","red","black"] :
          p.coordination === "Match / tonal coordination" ? [color,color,color] :
          palette(color);
        const sizeForType = type => {
          if (/suit (?:jacket|blazer)|tuxedo jacket|blazer/i.test(type)) {
            return [p.suitJacketSize ? p.suitJacketSystem+" "+p.suitJacketSize : "",
              p.suitChest ? p.suitChest+'" chest' : "",p.suitJacketLength,p.suitSleeve ? p.suitSleeve+'" sleeve' : ""].filter(Boolean).join(" · ");
          }
          if (/suit (?:trouser|pant)|tuxedo trouser/i.test(type)) {
            return [p.suitPantSize ? p.suitPantSystem+" "+p.suitPantSize : "",
              p.suitPantWaist ? "W"+p.suitPantWaist : "",p.suitPantInseam ? "L"+p.suitPantInseam : ""].filter(Boolean).join(" · ");
          }
          if (/shoe/i.test(type)) return p.shoeSize ? p.shoeSystem+" "+p.shoeSize : "";
          if (/bottom/i.test(type)) return p.waist ? "W"+p.waist+(p.inseam? " L"+p.inseam:"") : p.bottomSize ? p.bottomSystem+" "+p.bottomSize : "";
          if (/dress|jumpsuit|one.piece/i.test(type)) return p.dressSize ? p.dressSystem+" "+p.dressSize : "";
          if (/top|outerwear|shirt/i.test(type)) return p.topSize ? p.topSystem+" "+p.topSize : "";
          if (/hat|cap|headwear/i.test(type)) return p.hatSize ? p.hatSystem+" "+p.hatSize : "";
          if (/belt/i.test(type)) return p.beltSize ? p.beltSystem+" "+p.beltSize : "";
          if (/glove/i.test(type)) return p.gloveSize ? "glove "+p.gloveSize : "";
          if (/ring/i.test(type)) return p.ringSize ? p.ringSystem+" ring "+p.ringSize : "";
          return "";
        };
        const pieces = choices[category].map((type,index) => ({
          type:type.charAt(0).toUpperCase()+type.slice(1),
          slot:/outerwear|jacket|blazer|coat/i.test(type)?"jacket":
            /pants|bottoms|trousers|jeans|skirt|shorts/i.test(type)?"pants":
            /shoe|sneaker|boot|loafer/i.test(type)?"shoes":
            /hat|cap/i.test(type)?"hat":/scarf/i.test(type)?"scarf":
            /watch/i.test(type)?"watch":/belt/i.test(type)?"belt":
            /sock/i.test(type)?"socks":"shirt",
          color:colors[index],
          description: colors[index]+" "+type+" · "+p.fit.toLowerCase()+" fit"+(sizeForType(type)?" · "+sizeForType(type):""),
          searchQuery:[colors[index],p.fit,p.aesthetic!=="No preference"?p.aesthetic:"",p.look,type,sizeForType(type),"fashion"].filter(Boolean).join(" ")
        }));
        render({
          mode:"guided",
          item:{label:color+" "+itemName.toLowerCase(),color,category,details:"Item type and color were entered by you; the photo has not been analyzed by AI."},
          styleNotes:"A "+p.occasion.toLowerCase()+" outfit with "+p.fit.toLowerCase()+" proportions, a "+p.look.toLowerCase()+" expression"+(p.aesthetic!=="No preference"?", and a "+p.aesthetic.toLowerCase()+" direction":"")+". Color pairing and size cues are style/search suggestions, not verified retailer fit or availability.",
          pieces
        });
        setStatus("Guided outfit built. Scroll down to see your look.");
      }

      function node(tag,className,content) {
        const element=document.createElement(tag);
        if(className) element.className=className;
        if(content !== undefined) element.textContent=content;
        return element;
      }

      function render(data,renderedProfile=profile(),renderedImage=imageData) {
        const isAI = data.mode === "ai";
        const p = renderedProfile || profile();
        $("result-title").textContent = isAI ? "Your photo, styled." : "Your guided look.";
        $("mode").textContent = isAI ? "AI PHOTO STYLING" : "GUIDED STYLING";
        $("found-title").textContent = data.item.label || "Your inspiration piece";
        $("found-meta").textContent = [data.item.color,data.item.category].filter(Boolean).join(" · ");
        $("found-details").textContent = data.item.details || "";
        $("style-notes").textContent = data.styleNotes || "";
        $("budget-message").textContent = "Your target budget for 3 new pieces: "+money(p.budget)+". Suggested per-piece targets shown below.";
        const resultPhoto=$("result-photo");
        if (imageUrl) { resultPhoto.src=imageUrl; resultPhoto.hidden=false; }
        else { resultPhoto.removeAttribute("src"); resultPhoto.hidden=true; }
        const stylingPanel=$("styling-suggestions");
        if(stylingPanel){stylingPanel.hidden=false;stylingPanel.open=false;}
        const list=$("suggestions");list.replaceChildren();
        const ratios=[.38,.37,.25];
        data.pieces.slice(0,3).forEach((piece,index) => {
          const row=node("div","result-item");
          const left=node("div","result-item-content");
          left.append(node("div","piece-label",piece.type || "Matching piece"));
          left.append(node("strong",null,piece.description || "Complementary piece"));
          left.append(node("small",null,"Target spend · "+money(Math.round(p.budget*ratios[index]))));
          const link=node("a",null,"Explore options ↗");
          const query=piece.searchQuery || piece.description || piece.type;
          link.href="https://www.google.com/search?tbm=shop&q="+encodeURIComponent(query);
          link.target="_blank";link.rel="noopener noreferrer";
          link.setAttribute("aria-label","Search shopping options for "+(piece.type || "this item"));
          row.append(left,link);list.append(row);
        });
        $("results").style.display="block";
        window.MatchlatchLibrary?.captureLook(data,renderedImage,p);
        window.MatchlatchShop?.init(data,p);
        window.MatchlatchStudioFlow?.open("look");
        window.scrollTo({top:0,behavior:"auto"});
      }

      $("guided").addEventListener("click",guided);
      $("analyze").addEventListener("click",async () => {
        if(window.MatchlatchCatalogStyle){window.MatchlatchCatalogStyle.fromPhoto();return;}
        if (!imageData) {
          window.MatchlatchStudioFlow?.open("piece");
          document.getElementById("studio-flow-message").textContent="Upload a photo to use AI styling.";
          $("drop").focus();
          return;
        }
        if (!$("beta-code").value) { document.querySelector(".beta-details").open=true; $("beta-code").focus(); setStatus("Enter your private beta access code for AI analysis."); return; }
        if (!$("photo-consent")?.checked) { document.querySelector(".beta-details").open=true; $("photo-consent")?.focus(); setStatus("Confirm photo consent before using AI photo styling."); return; }
        const requestTicket=++analyzeTicket,requestGeneration=photoGeneration,requestProfileRevision=profileRevision,requestImage=imageData,requestProfile=profile(),requestUser=window.MatchlatchLibrary?.getUserId?.()||null,requestAuthSwitch=window.MatchlatchLibrary?.getAuthSwitch?.();
        const isCurrent=()=>requestTicket===analyzeTicket&&requestGeneration===photoGeneration&&requestProfileRevision===profileRevision&&imageData===requestImage&&$("photo-consent")?.checked===true&&(window.MatchlatchLibrary?.getUserId?.()||null)===requestUser&&window.MatchlatchLibrary?.getAuthSwitch?.()===requestAuthSwitch;
        const button=$("analyze");
        button.disabled=true;button.textContent="CURATING YOUR LOOK…";
        setStatus("Styling your photo…");
        try {
          const token=(await window.MatchlatchAuth?.client?.auth.getSession())?.data?.session?.access_token;
          if (!isCurrent()) return;
          const response=await fetch("/api/analyze",{method:"POST",headers:{"content-type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify({image:requestImage,profile:requestProfile,betaCode:$("beta-code").value,consent:$("photo-consent").checked===true})});
          if (!isCurrent()) return;
          let data;
          try { data=await response.json(); } catch { throw new Error("Photo styling is temporarily unavailable. Try Guided Styling."); }
          if (!isCurrent()) return;
          if (!response.ok) {
            if (data.error === "AI_NOT_CONFIGURED") throw new Error("Photo styling is unavailable right now. Try Guided Styling.");
            if (data.error === "BETA_ACCESS_DENIED") throw new Error("That access code didn't work. Check it and try again.");
            if (data.error === "AI_USAGE_LIMITED" || response.status === 401 || response.status === 403 || response.status === 429) throw new Error(data.message || data.error || "Photo styling is unavailable for this request.");
            throw new Error("We couldn't style that photo right now. Please try again.");
          }
          if (!data.item || !Array.isArray(data.pieces)) throw new Error("We couldn't finish styling your photo. Please try again.");
          render(data,requestProfile,requestImage);
          setStatus("Your look is ready.");
        } catch (error) { if (isCurrent()) setStatus(error.message || "Analysis failed. Guided Styling is still available."); }
        finally { if (requestTicket === analyzeTicket) { button.disabled=false;button.textContent="Build my look with AI ↗"; } }
      });
    })();
  

  