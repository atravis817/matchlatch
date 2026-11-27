/* Contract v2: pure, shared, bounded Studio input normalization (Patch A3). */
(function(root){
 'use strict';
 const slots=['hat','scarf','jacket','shirt','watch','belt','pants','socks','shoes'];
 const colors=['black','white','gray','navy','blue','green','olive','red','pink','brown','beige','gold','silver'];
 const subtypeSpecs=[
  ['shoes','sneaker',['sneakers','sneaker','trainers','trainer','tennis shoes','tennis shoe']],
  ['shoes','boot',['chelsea boot','ankle boot','boots','boot']],
  ['shoes','loafer',['oxford shoe','derby shoe','loafers','loafer']],
  ['shoes','heel',['heels','heel','pumps','pump']],
  ['shoes','sandal',['flip flops','sandals','sandal','slides']],
  ['shoes','shoe',['footwear','shoes','shoe']],
  ['pants','jeans',['denim trousers','jeans']],
  ['pants','trousers',['trousers','trouser','pants','chinos']],
  ['pants','shorts',['shorts']],
  ['pants',null,['leggings']],
  ['jacket','coat',['overcoats','overcoat','parkas','parka','coats','coat']],
  ['jacket','jacket',['blazers','blazer','jackets','jacket']],
  ['shirt','t_shirt',['t-shirts','t-shirt','t shirts','t shirt','tees','tee']],
  ['shirt','sweater',['cardigans','cardigan','pullovers','pullover','sweaters','sweater','jumpers','jumper']],
  ['shirt','hoodie',['sweatshirts','sweatshirt','hoodies','hoodie']],
  ['shirt','shirt',['blouses','blouse','shirts','shirt','tops','top','polo']],
  ['watch','watch',['wristwatches','wristwatch','timepieces','timepiece','chronographs','chronograph','watches','watch']],
  ['hat','hat',['beanies','beanie','hats','hat','caps','cap']],
  ['scarf','scarf',['scarves','scarf','wrap']],
  ['belt','belt',['belts','belt']],
  ['socks','socks',['socks','sock']]
 ];
 const garmentModifiers=new Set(['waterproof','leather','breathable','canvas','suede','knit','cotton','linen','wool','denim','slim','relaxed','oversized','cropped','insulated','lightweight','running','casual','formal','athletic','minimal','ribbed','pleated','quilted','matte','metallic','distressed','vintage','high-top','low-top','slip-on']);
 const fields=['max','size','sizeSystem','slot','productType','color','excludedColors','modifiers','needBy','fit','occasion','style'];
 const object=x=>x&&typeof x==='object'&&!Array.isArray(x)?x:{};
 const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 function makeBound(limitCents,exclusive=false){
  if(!Number.isSafeInteger(limitCents)||limitCents<100||limitCents>1000000)return null;
  const ex=Boolean(exclusive),eff=ex?limitCents-1:limitCents;
  if(eff<100)return null;
  return {limitCents,exclusive:ex,effectiveInclusiveCents:eff};
 }
 function intersectBounds(a,b){
  if(!a)return b||null;
  if(!b)return a;
  if(a.effectiveInclusiveCents<b.effectiveInclusiveCents)return a;
  if(b.effectiveInclusiveCents<a.effectiveInclusiveCents)return b;
  if(a.exclusive!==b.exclusive)return a.exclusive?a:b;
  return a;
 }
 function budgetValue(value,exclusive=false){
  if(!['number','string'].includes(typeof value)||typeof value==='string'&&!/^\d+(?:\.\d{1,2})?$/.test(value.trim()))return undefined;
  const number=Number(value);if(!Number.isFinite(number)||number<1||number>10000)return undefined;
  const cents=Math.floor(number*100+1e-6);
  return makeBound(cents,exclusive)?number:undefined;
 }
 function boundFromValue(value,exclusive=false){
  const n=budgetValue(value,exclusive);
  if(n===undefined)return null;
  return makeBound(Math.floor(n*100+1e-6),exclusive);
 }
 function normalizeStudioRequest(raw={}){
  raw=object(raw);const conflicts=[],unsupportedOrUnknown=[],provenance={},effectiveConstraints={},softPreferences={};
  const prompt=typeof raw.prompt==='string'?raw.prompt.trim():'';
  if(prompt.length>500||raw.prompt!==undefined&&typeof raw.prompt!=='string')unsupportedOrUnknown.push('prompt_length_or_type');
  if(raw.photoContext)unsupportedOrUnknown.push('photo_context_requires_existing_consented_image_path');
  const p={},manual=object(raw.manualPreferences),defaults=object(raw.savedDefaults),resolutions=object(raw.confirmedResolutions);
  let residue=prompt.normalize('NFKC').toLowerCase().replace(/grey/g,'gray');
  function remove(re,fn){residue=residue.replace(re,(...args)=>{fn?.(...args);return ' ';});}
  const budgetBounds=[];
  const recordBudget=(n,exclusive)=>{const b=boundFromValue(n,exclusive);if(!b)unsupportedOrUnknown.push('invalid_budget');else budgetBounds.push(b);};
  remove(/\b(?:under|below|less\s+than)\s*\$?\s*(\d+(?:\.\d{1,2})?)(?:\s+dollars?)?\b/g,(_,n)=>recordBudget(n,true));
  remove(/\$\s*(\d+(?:\.\d{1,2})?)\s+or\s+less\b/g,(_,n)=>recordBudget(n,false));
  remove(/\b(\d+(?:\.\d{1,2})?)\s*(?:dollars?\s+)?or\s+less\b/g,(_,n)=>recordBudget(n,false));
  remove(/\b(?:up\s+to|at\s+most|no\s+more\s+than|maximum|max|budget(?:\s+of)?)\s*\$?\s*(\d+(?:\.\d{1,2})?)(?:\s+dollars?)?\b/g,(_,n)=>recordBudget(n,false));
  remove(/\$\s*(\d+(?:\.\d{1,2})?)(?:\s+dollars?\b|\b)/g,(_,n)=>recordBudget(n,false));
  const promptBudgetBound=budgetBounds.reduce((acc,b)=>intersectBounds(acc,b),null);
  if(promptBudgetBound)p.max=promptBudgetBound.limitCents/100;

  const sizes=[],sizeSystems=[];
  remove(/\b(?:(us|eu|uk)\s+)?size\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/g,(_,sys,sz)=>{if(sys)sizeSystems.push(sys.toUpperCase());sizes.push(sz);});
  remove(/\bsize\s+(us|eu|uk)\s+(xxl|xl|xs|s|m|l|\d+(?:\.\d+)?)\b/g,(_,sys,sz)=>{sizeSystems.push(sys.toUpperCase());sizes.push(sz);});
  if(new Set(sizes).size>1)unsupportedOrUnknown.push('multiple_sizes');if(sizes.length)p.size=sizes[0];
  if(new Set(sizeSystems).size>1)unsupportedOrUnknown.push('multiple_size_systems');if(sizeSystems.length)p.sizeSystem=sizeSystems[0];

  const excluded=[];remove(new RegExp('\\b(?:no|avoid|not|without|exclude)\\s+('+colors.join('|')+')\\b','g'),(_,c)=>excluded.push(c));if(excluded.length)p.excludedColors=[...new Set(excluded)];
  const positive=[];remove(new RegExp('\\b('+colors.join('|')+')\\b','g'),(_,c)=>positive.push(c));
  if(new Set(positive).size>1)unsupportedOrUnknown.push('multiple_required_colors');if(positive.length)p.color=positive[0];

  const matchedSlots=[],matchedTypes=[];
  for(const [slot,productType,aliases]of subtypeSpecs){
   const sorted=[...aliases].sort((a,b)=>b.length-a.length);
   for(const alias of sorted){
    remove(new RegExp('\\b'+esc(alias)+'\\b','g'),()=>{matchedSlots.push(slot);if(productType)matchedTypes.push(productType);});
   }
  }
  const specificTypes=matchedTypes.filter(t=>!(t==='shoe'&&matchedTypes.some(x=>x!=='shoe'))&&!(t==='shirt'&&matchedTypes.includes('t_shirt')));
  const uniqueSlots=[...new Set(matchedSlots)],uniqueTypes=[...new Set(specificTypes)];
  if(uniqueSlots.length>1)unsupportedOrUnknown.push('multiple_categories_choose_one_for_search');
  if(uniqueSlots.length===1)p.slot=uniqueSlots[0];
  if(uniqueTypes.length>1)unsupportedOrUnknown.push('ambiguous_subtype');
  if(uniqueTypes.length===1&&uniqueTypes[0]!=='shoe')p.productType=uniqueTypes[0];

  remove(/\b(?:a|an|the|i|want|need|find|me|please|and|with|in|for|some|show|of)\b/g);
  const foundModifiers=[];
  residue=residue.replace(/\b([a-z]+(?:-[a-z]+)*)\b/g,(tok)=>{
   if(garmentModifiers.has(tok)){foundModifiers.push(tok);return ' ';}
   return tok;
  });
  if(foundModifiers.length)p.modifiers=[...new Set(foundModifiers)].slice(0,6);
  if(residue.replace(/[\s,.!?]/g,''))unsupportedOrUnknown.push('unparsed_prompt_requires_clarification');

  for(const source of [manual,defaults])for(const key of Object.keys(source))if(!fields.includes(key)&&source[key]!==''&&source[key]!=null)unsupportedOrUnknown.push('unsupported_field:'+key);
  const same=(a,b,key)=>key==='max'
   ?budgetValue(a)!==undefined&&budgetValue(b)!==undefined&&budgetValue(a)===budgetValue(b)
   :JSON.stringify(a).toLowerCase()===JSON.stringify(b).toLowerCase();

  let effectiveBudgetBound=null;
  for(const key of fields){
   const a=p[key],b=manual[key],d=defaults[key],has=x=>x!==undefined&&x!==null&&x!=='';
   if(key==='max'){
    const manualBound=has(b)?boundFromValue(b,false):null;
    const defaultBound=has(d)?boundFromValue(d,false):null;
    if(has(b)&&!manualBound){unsupportedOrUnknown.push('invalid_budget');continue;}
    if(has(d)&&!defaultBound&&!has(b)&&!promptBudgetBound){unsupportedOrUnknown.push('invalid_budget');continue;}
    if(promptBudgetBound&&manualBound){
     effectiveBudgetBound=intersectBounds(promptBudgetBound,manualBound);
     provenance.max='prompt_and_manual_intersection';
    }else if(manualBound){
     effectiveBudgetBound=manualBound;provenance.max='manual';
    }else if(promptBudgetBound){
     effectiveBudgetBound=promptBudgetBound;provenance.max='prompt';
    }else if(defaultBound){
     effectiveBudgetBound=defaultBound;provenance.max='savedDefault';
    }else continue;
    effectiveConstraints.max=effectiveBudgetBound.limitCents/100;
    effectiveConstraints.maxCents=effectiveBudgetBound.limitCents;
    effectiveConstraints.maxExclusive=effectiveBudgetBound.exclusive;
    effectiveConstraints.effectiveMaxInclusiveCents=effectiveBudgetBound.effectiveInclusiveCents;
    continue;
   }
   let value,from;
   if(has(a)&&has(b)&&!same(a,b,key)){
    const r=resolutions[key];if(r!==undefined&&(same(r,a,key)||same(r,b,key))){value=r;from='confirmedResolution';}
    else{conflicts.push({field:key,prompt:a,manual:b});continue;}
   }else if(has(b)){value=b;from='manual';}else if(has(a)){value=a;from='prompt';}else if(has(d)){value=d;from='savedDefault';}else continue;
   if(key==='excludedColors'){if(!Array.isArray(value)||value.some(c=>!colors.includes(c))){unsupportedOrUnknown.push('unsupported_exclusions');continue;}value=[...new Set(value)];}
   else if(key==='modifiers'){if(!Array.isArray(value)||value.some(m=>typeof m!=='string'||!garmentModifiers.has(m.toLowerCase()))){unsupportedOrUnknown.push('unsupported_modifiers');continue;}value=[...new Set(value.map(m=>m.toLowerCase()))].slice(0,6);}
   else if(typeof value!=='string'||value.length>80){unsupportedOrUnknown.push('invalid_'+key);continue;}
   if(key==='size'&&(!value.trim()||value.length>40||/[\x00-\x1f\x7f]/.test(value))){unsupportedOrUnknown.push('invalid_size');continue;}
   if(key==='sizeSystem'&&!/^[a-z][a-z0-9 .-]{0,39}$/i.test(value.trim())){unsupportedOrUnknown.push('invalid_sizeSystem');continue;}
   if(key==='slot'&&!slots.includes(value)||key==='color'&&!colors.includes(value)){unsupportedOrUnknown.push('invalid_'+key);continue;}
   if(['needBy','fit'].includes(key)){unsupportedOrUnknown.push('unverified_hard_constraint:'+key);continue;}
   if(['occasion','style'].includes(key))softPreferences[key]=value;else effectiveConstraints[key]=value;
   provenance[key]=from;
  }
  if(effectiveConstraints.excludedColors?.includes(effectiveConstraints.color))conflicts.push({field:'color',reason:'required_color_excluded'});
  if(!effectiveConstraints.slot)unsupportedOrUnknown.push('choose_category');
  if(!effectiveConstraints.max)unsupportedOrUnknown.push('choose_merchandise_budget');
  return {effectiveConstraints,softPreferences,conflicts,unsupportedOrUnknown:[...new Set(unsupportedOrUnknown)],provenance};
 }
 function studioSearchInput(raw){
  const normalized=normalizeStudioRequest(raw);
  if(normalized.conflicts.length||normalized.unsupportedOrUnknown.length){const e=Error('Clarify conflicting or unsupported Studio constraints before searching.');e.status=422;e.normalized=normalized;throw e;}
  const c=normalized.effectiveConstraints;
  const query=[c.color,c.productType||c.slot,...(c.modifiers||[]),...(c.excludedColors||[]).map(col=>'without '+col)].filter(Boolean).join(' ');
  return {query,max:c.max,maxCents:c.maxCents,maxExclusive:Boolean(c.maxExclusive),effectiveMaxInclusiveCents:c.effectiveMaxInclusiveCents,size:c.size||'',sizeSystem:c.sizeSystem||'',slot:c.slot,productType:c.productType||null,modifiers:c.modifiers||[],normalized};
 }
 const api=Object.freeze({normalizeStudioRequest,studioSearchInput});
 root.MatchlatchStudioRequest=api;
 if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='object'?window:globalThis);
