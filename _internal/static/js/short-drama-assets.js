/* Shared controls for the short-drama asset and shot workspaces. */
let scriptScenes = [];

function renderSceneFilter(select = $('#sceneFilter')){
  const selected = select.value;
  const episodes = Number(stateConfig().episodes || 1);
  scriptScenes = [];
  for(let ep = 1; ep <= episodes; ep++){
    const text = epText(ep);
    if(!text.trim()) continue;
    const headings = [...text.matchAll(/^[ \t]*(?:#{1,6}[ \t]*)?(?:场次|场景|第[一二三四五六七八九十\d]+场)[^\n]*/gm)];
    if(!headings.length) scriptScenes.push({ep, number:1, title:'场次 1', body:text});
    headings.forEach((heading,i) => scriptScenes.push({
      ep, number:i+1, title:heading[0].trim(), body:text.slice(heading.index, headings[i+1]?.index)
    }));
  }
  const options = [['','全部场次']];
  // 分镜页 / 文本分镜页：多集时每集加一个「第 N 集（整集）」选项，值 "N:0"，
  // 重新编写分镜时只更新该集，其他剧集保留。资产页的场次筛选不加。
  const wholeEpisode = episodes > 1 && (select.id === 'shotScene' || select.id === 'boardScene' || select.id === 'sceneFilter');
  for(let ep = 1; ep <= episodes; ep++){
    if(wholeEpisode) options.push([ep+':0', '第 '+ep+' 集（整集）']);
    for(const scene of scriptScenes.filter(item => item.ep === ep)){
      options.push([scene.ep+':'+scene.number, (episodes>1?'第 '+scene.ep+' 集 · ':'')+scene.title]);
    }
  }
  if(JSON.stringify(options)!==JSON.stringify(Array.from(select.options,o=>[o.value,o.text]))){
    fillChoices(select,options,selected);
  }
}

function scopedAssets(){
  const value = $('#sceneFilter').value || '';
  const all = allAssets();
  if(!value) return all;
  const whole = /^(\d+):0$/.exec(value);
  if(whole){
    const ep = Number(whole[1]);
    const draftRefs = new Set((state.storyboard_draft || [])
      .filter(row => Number(row.episode || 1) === ep)
      .flatMap(row => row.refs || []));
    const shotRefs = new Set((state.shots || [])
      .filter(shot => Number(shot.episode || 1) === ep)
      .flatMap(shot => shot.refs || []));
    return all.filter(asset => draftRefs.has(asset.id) || shotRefs.has(asset.id) ||
      (!asset.usage.length || asset.usage.includes(ep)));
  }
  const scene = scriptScenes.find(item => item.ep+':'+item.number === value);
  if(!scene) return all;
  const refs = new Set((state.shots || []).filter(shot =>
    shot.episode === scene.ep && shotSceneNumber(shot) === scene.number).flatMap(shot => shot.refs || []));
  return all.filter(asset => refs.has(asset.id) ||
    ((!asset.usage.length || asset.usage.includes(scene.ep)) && asset.name && scene.body.includes(asset.name)));
}

function fillChoices(select, pairs, current){
  select.replaceChildren(...pairs.map(([key,label]) => new Option(label,key)));
  if(pairs.some(([key]) => key === current)) select.value = current;
}

function selectedModel(select, options){
  return select.value === '' ? null : options[Number(select.value)];
}

function fillModelChoices(select, options, generation){
  const index = options.findIndex(model => model.provider === generation?.provider && model.model === generation?.model);
  fillChoices(select,[['','请选择模型'],...options.map((model,i)=>[String(i),model.label])], index<0?'':String(index));
}

function updateAssetPreview(){
  const asset = allAssets().find(item => item.id === sel);
  if(!asset)return;
  const variant=asset.variants.find(item=>item.id===activeAppearance);
  const preview = $('#drImg'), src = variant ? variant.url : imgOf(asset);
  if(!$('#drTitle').querySelector('.inline-asset-name'))$('#drTitle').textContent=variant?asset.name+' ｜ '+variant.name:asset.name;
  preview.hidden = !src;
  if(src && preview.getAttribute('src') !== src){$('#drPixels').hidden=true;preview.src=src}
  if(!src) preview.removeAttribute('src');
  $('#drImageEmpty').hidden=Boolean(src);
  const skipped=Boolean(asset.not_needed);
  $('#drRedo').disabled=state.status==='running'||skipped||Boolean(variant&&(!asset.src||variant.not_needed));
  const skip=$('#drSkipVariant');skip.hidden=false;skip.disabled=state.status==='running';
  skip.textContent=variant?(variant.not_needed?'恢复生成':'标为不需要'):(skipped?'恢复制作':'不需要制作');
  $('#drRedo').textContent=variant?(asset.k==='r'?'用主形象生成变体':'用主图生成变体'):'生成'+asset.role;
  $('#drRedo').title=skipped?'已标为不需要制作，请先恢复制作':(variant&&!asset.src?'请先生成或上传主图':'');
  $('#drReplace').disabled=state.status==='running';
  $('#drDelete').hidden=!src&&!variant;
  $('#drDelete').disabled=state.status==='running';
  if(!src)$('#drPixels').hidden=true;
  else if(preview.complete)updateAssetPixels();
}

function updateAssetPixels(){
  const image=$('#drImg'),label=$('#drPixels');
  label.hidden=image.hidden||!image.naturalWidth;
  label.textContent=image.naturalWidth+' × '+image.naturalHeight;
}

let assetModelOptions=[];
let assetWorkflowModes={};
const workflowMenusRequest=new WeakMap();
const workflowMenuPanels=new WeakMap();

function bindWorkflowFloatDismiss(){
  if(window.__workflowFloatBound)return;
  window.__workflowFloatBound=true;
  document.addEventListener('click',event=>{
    if(event.target.closest('.asset-dropdown-float,.asset-dropdown-trigger'))return;
    document.querySelectorAll('.asset-dropdown-float.is-open').forEach(panel=>{
      panel.classList.remove('is-open');
      panel.hidden=true;
      panel.style.display='';
    });
    document.querySelectorAll('.asset-dropdown-trigger[aria-expanded="true"]').forEach(btn=>btn.setAttribute('aria-expanded','false'));
  });
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape')return;
    document.querySelectorAll('.asset-dropdown-float.is-open').forEach(panel=>{
      panel.classList.remove('is-open');
      panel.hidden=true;
      panel.style.display='';
    });
    document.querySelectorAll('.asset-dropdown-trigger[aria-expanded="true"]').forEach(btn=>btn.setAttribute('aria-expanded','false'));
  });
}

function appearanceSettings(asset,variant){
  const canvasNode=state.nodes?.find(node=>node.id===(variant?variant.node:asset.node));
  const mainNode=state.nodes?.find(node=>node.id===asset.node);
  const native=canvasNode?.runSettings||mainNode?.runSettings||{};
  const fallback=variant?.generation||asset.generation||models.image||state.config?.image||{};
  return {
    provider:native.engine==='comfy'?'comfy':native.provider_id||fallback.provider,
    model:native.engine==='comfy'?native.comfyWorkflow:native.model||fallback.model,
    ratio:(!variant&&asset.sheetRatio)||native.ratio||fallback.ratio||stateConfig().ratio,
    resolution:String(native.resolution||fallback.resolution||'1K').toUpperCase(),
    quality:native.quality||fallback.quality||'auto',
    fields:native.comfyParams||fallback.fields||{},
    modes:native.comfyModes?.[native.comfyWorkflow]||fallback.modes||{},
    prompt:variant?(canvasNode?.promptDraftText||variant.prompt||('以 '+asset.name+' 的主图为准，仅改为 '+variant.name+'。')):(canvasNode?.promptDraftText||asset.prompt||'')
  };
}

function loadAssetParameters(asset){
  const variant=asset.variants.find(item=>item.id===activeAppearance);
  const settings=appearanceSettings(asset,variant);
  $('#drPrompt').value=settings.prompt;
  assetModelOptions=modelOpts('image_models');
  if(variant)assetModelOptions=assetModelOptions.filter(option=>providers.some(provider=>
    provider.id===option.provider&&(provider.reference_image_models||[]).includes(option.model)));
  const chosen=assetModelOptions.some(option=>option.provider===settings.provider&&option.model===settings.model);
  fillModelChoices($('#drModel'),assetModelOptions,variant&&!chosen?assetModelOptions[0]:settings);
  $('#drModel').setAttribute('aria-label',variant?'图生图模型':'生图模型');
  CanvasSpecControls.configure({tr:key=>({
    'smart.qualityAuto':'自动','smart.qualityLow':'低','smart.qualityMid':'中','smart.qualityHigh':'高'
  })[key]||key,sourceImageRatioLabel:()=>''});
  const spec=CanvasSpecControls.imageSpecOptions();
  const ratios=spec.ratios.filter(([id])=>id!=='source'&&id!=='custom');
  const ratio=ratios.find(([id])=>id===settings.ratio)?.[1]||settings.ratio||'1:1';
  fillChoices($('#drRatio'),ratios.map(([,label])=>[label,label]),ratio);
  fillChoices($('#drResolution'),spec.resolutions.filter(([id])=>id!=='custom').map(([,label])=>[label,label]),settings.resolution);
  fillChoices($('#drQuality'),Object.entries(spec.qualityLabels),settings.quality);
  showAssetFields(chosen?settings.fields:{},chosen?settings.modes:{});
}

function showAssetFields(saved={},modes={}){
  const model=selectedModel($('#drModel'),assetModelOptions);
  const comfy=model?.provider==='comfy';
  $('#drRatio').closest('label').hidden=comfy;
  $('#drResolutionLabel').hidden=comfy;
  $('#drQualityLabel').hidden=comfy;
  return showWorkflowMenus($('#drFields'),model,saved,modes,value=>{assetWorkflowModes=value});
}

/* 参数区依赖：放在 assets 内，避免 menus 跑到时 shots.js 辅助函数尚未可用导致字段全空 */
function shotFormatSlider(value,step=1){
  const num=Number(value);
  if(!Number.isFinite(num))return value??'';
  const t=String(step??1);
  const decimals=t.includes('.')?Math.min(6,t.split('.')[1].length):0;
  return num.toFixed(decimals).replace(/\.?0+$/,'');
}
function shotComfyFieldKind(field,workflow){
  if(['image','video','audio'].includes(field?.type))return field.type;
  if(String(field?.id||'').startsWith('auto_prompt_'))return 'prompt';
  const wfNode=(workflow?.workflow||{})[field?.node]||{};
  const classType=String(wfNode.class_type||'').toLowerCase();
  const nodeTitle=String(wfNode._meta?.title||'').toLowerCase();
  const inputKey=String(field?.input||'').toLowerCase();
  const fieldName=String(field?.name||'').toLowerCase();
  const fullText=`${classType} ${nodeTitle} ${inputKey} ${fieldName}`.trim();
  if(/previewany|preview|save\s*text|savetext|save_text/.test(classType)
     ||/预览|保存文本|保存文件|输出/.test(nodeTitle)
     ||/preview|markdown|output|save|file|path|name/.test(inputKey))return 'setting';
  const promptNode=/cliptextencode|primitivestringmultiline|prompt|\btext\b/.test(classType)
    ||/提示词|正向|负向|prompt/.test(nodeTitle);
  const promptField=/(^|[\s_-])(prompt|positive|negative)([\s_-]|$)|提示词|正向|负向/.test(fullText);
  if(promptNode&&(inputKey==='text'||inputKey==='value'||String(field?.type||'').toLowerCase()==='textarea'||promptField))return 'prompt';
  if(promptField)return 'prompt';
  return 'setting';
}

async function showWorkflowMenus(target,model,saved,modes,setModes,seconds){
  saved=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};
  modes=modes&&typeof modes==='object'&&!Array.isArray(modes)?modes:{};
  const sequence=(workflowMenusRequest.get(target)||0)+1;
  workflowMenusRequest.set(target,sequence);
  setModes({});
  bindWorkflowFloatDismiss();
  for(const panel of (workflowMenuPanels.get(target)||[]))panel.remove();
  workflowMenuPanels.delete(target);
  if(target.id){
    document.querySelectorAll('.asset-dropdown-float[data-workflow-host="'+CSS.escape(target.id)+'"]').forEach(el=>el.remove());
  }
  target.replaceChildren();
  if(model?.provider!=='comfy')return;
  try{
    const workflow=await request('/api/workflows/'+encodeURIComponent(model.model));
    if(sequence!==workflowMenusRequest.get(target))return;
    const config=workflow.config||{}, fields=config.fields||[];
    const defaults=Object.fromEntries(Object.entries(config.default_modes||{}).filter(([,value])=>[2,4].includes(Number(value))).map(([id,value])=>[id,Number(value)===4?'bypass':'mute']));
    const selectedModes={...defaults,...((state&&state.comfyModes)||{})[model.model]||{},...modes};
    setModes(selectedModes);
    function dropdown(id,label){
      const trigger=node('button'),panel=node('div');
      trigger.type='button';trigger.className='btn asset-dropdown-trigger';trigger.textContent=label;
      trigger.setAttribute('aria-expanded','false');
      panel.id=id;
      panel.className='asset-dropdown asset-dropdown-float';
      panel.hidden=true;
      panel.dataset.workflowHost=target.id||'';
      // 挂到 body，避免落在 .rmenu.acfg（overflow/display:none）里被裁切或一起关掉
      document.body.appendChild(panel);
      const placePanel=()=>{
        if(panel.hidden||!panel.classList.contains('is-open'))return;
        const rect=trigger.getBoundingClientRect(),edge=8;
        const roomBelow=Math.max(0,innerHeight-rect.bottom-edge-4);
        const roomAbove=Math.max(0,rect.top-edge-4);
        panel.style.visibility='hidden';
        panel.style.display='block';
        const content=Math.max(panel.scrollHeight||0,1);
        const need=Math.min(Math.max(content,200),320);
        const above=roomBelow<need && roomAbove>roomBelow;
        const avail=Math.max(120, above?roomAbove:roomBelow, Math.min(200,innerHeight-edge*2));
        panel.style.maxHeight=Math.min(320,avail)+'px';
        panel.style.overflow='auto';
        const width=Math.min(Math.max(320,280),innerWidth-edge*2);
        panel.style.width=width+'px';
        panel.style.left=Math.max(edge,Math.min(rect.left,innerWidth-width-edge))+'px';
        const height=Math.min(Math.max(panel.offsetHeight||need, Math.min(need,avail)), parseFloat(panel.style.maxHeight)||need);
        let top=above?rect.top-height-4:rect.bottom+4;
        top=Math.max(edge,Math.min(top,innerHeight-edge-height));
        panel.style.top=top+'px';
        panel.style.visibility='';
      };
      const closePanel=()=>{
        panel.classList.remove('is-open');
        panel.hidden=true;
        panel.style.display='';
        trigger.setAttribute('aria-expanded','false');
      };
      const openPanel=()=>{
        document.querySelectorAll('.asset-dropdown-float.is-open').forEach(el=>{
          if(el===panel)return;
          el.classList.remove('is-open');
          el.hidden=true;
          el.style.display='';
        });
        document.querySelectorAll('.asset-dropdown-trigger[aria-expanded="true"]').forEach(btn=>{
          if(btn!==trigger)btn.setAttribute('aria-expanded','false');
        });
        panel.hidden=false;
        panel.classList.add('is-open');
        trigger.setAttribute('aria-expanded','true');
        placePanel();
        requestAnimationFrame(()=>{placePanel();requestAnimationFrame(placePanel);});
      };
      trigger.addEventListener('click',event=>{
        event.preventDefault();
        event.stopPropagation();
        if(panel.classList.contains('is-open'))closePanel();
        else openPanel();
      });
      panel.addEventListener('click',event=>event.stopPropagation());
      panel._closeWorkflowFloat=closePanel;
      return {trigger,panel,closePanel,openPanel};
    }
    
    
    const {trigger:switchTitle,panel:switches}=dropdown(target.id==='drFields'?'assetNodeModesMenu':target.id==='shotFields'?'shotNodeModesMenu':target.id+'Modes','节点开关');
    const {trigger:paramTitle,panel:params}=dropdown(target.id==='drFields'?'assetParamsMenu':target.id==='shotFields'?'shotParamsMenu':target.id+'Params','参数调整');
    const buttons=[],settingRows=[];
    const off=id=>['bypass','mute'].includes(selectedModes[id]);
    function refresh(){
      for(const [el,id] of settingRows)el.hidden=off(id);
      for(const [input,ids] of buttons)input.checked=ids.filter(off).length*2<=ids.length;
      const visible=settingRows.filter(([,id])=>!off(id)).length;
      paramTitle.textContent='参数调整 '+visible;
      let empty=params.querySelector('.asset-dropdown-empty');
      if(!visible){
        if(!empty){empty=node('p');empty.className='asset-dropdown-empty';empty.textContent='暂无可用参数';params.appendChild(empty)}
      }else if(empty)empty.remove();
    }
    function addSwitch(name,ids){
      if(!ids.length)return;
      const label=node('label'),input=node('input');
      input.type='checkbox';input.setAttribute('aria-label',name);
      label.textContent=name;label.appendChild(input);switches.appendChild(label);
      buttons.push([input,ids]);
      input.onchange=()=>{
        for(const id of ids)selectedModes[id]=input.checked?'run':'bypass';
        refresh();
      };
    }
    for(const group of config.groups||[])addSwitch(group.name,(group.nodes||[]).map(String));
    const exposed=new Map();
    for(const field of fields)if(field.node&&!exposed.has(String(field.node)))exposed.set(String(field.node),field.name);
    for(const [id,name] of exposed)addSwitch(name||workflow.workflow?.[id]?._meta?.title||id,[id]);
    if(buttons.length)target.append(switchTitle);
    target.append(paramTitle);
    const floatPanels=[switches,params];
    workflowMenuPanels.set(target,floatPanels);
    try{
    for(const field of fields){
      const type=String(field.type||'').toLowerCase(),name=String(field.name||'');
      if(!field.id||shotComfyFieldKind(field,workflow)!=='setting')continue;
      const isDur=/^(时长|视频时长|duration)$/i.test(name.trim());
      /* 时长以镜头分镜秒数为准：批量把整套参数写进镜头后，generation 里会残留一个统一时长，
         打开单镜头时若沿用这个残值会显示成 10 之类、和分镜不符。有秒数就用秒数盖掉它。 */
      const savedValue=saved[field.id]??saved[`${field.node}::${field.input}`];
      const value=isDur&&seconds!=null?seconds:(savedValue??field.default);
      const aspect=['aspect_ratio','aspectRatio'].includes(String(field.input||'').trim())||
        /^(视频?比例|图片比例|比例|宽高比|画面比例)$/.test(name.trim());
      let options=Array.isArray(field.options)?field.options.slice():[];
      if(aspect&&!options.length){
        options=['1:1 (Square)','2:3 (Portrait Photo)','3:2 (Photo)','3:4 (Portrait Standard)',
          '4:3 (Standard)','9:16 (Portrait Widescreen)','16:9 (Widescreen)','21:9 (Ultrawide)'];
        if(value&&!options.includes(value))options.push(value);
      }
      const input=node(options.length?'select':type==='textarea'?'textarea':'input');
      for(const option of options)input.add(new Option(String(option.label??option.value??option),String(option.value??option)));
      if(type==='boolean')input.type='checkbox';
      if(type==='number'||type==='slider'){
        input.type=type==='slider'?'range':'number';input.step=field.step??(type==='slider'?1:'any');
        if(field.min!=null)input.min=field.min;
        if(field.max!=null)input.max=field.max;
      }
      if(input.type==='checkbox')input.checked=value===true||value===1||value==='true';
      else if(value!=null)input.value=value;
      input.dataset.workflowField=field.id;
      if(isDur)input.dataset.workflowDuration="true";
      const label=node('label');label.textContent=name||field.id;label.appendChild(input);
      if(input.type==='range'){
        const output=node('output');
        const update=()=>{output.textContent=shotFormatSlider(input.value,field.step)};
        update();input.addEventListener('input',update);label.appendChild(output);
      }
      params.appendChild(label);settingRows.push([label,String(field.node||'')]);
    }
    }finally{refresh()}
  }catch(error){notice(error.message)}
}

function readWorkflowMenuFields(target){
  const fields={};
  const roots=[target,...(workflowMenuPanels.get(target)||[])];
  if(target?.id){
    document.querySelectorAll('.asset-dropdown-float[data-workflow-host="'+CSS.escape(target.id)+'"]').forEach(el=>{
      if(!roots.includes(el))roots.push(el);
    });
  }
  for(const root of roots){
    for(const input of root.querySelectorAll('[data-workflow-field]')){
      const numeric=input.type==='number'||input.type==='range';
      if(numeric&&input.value==='')continue;
      fields[input.dataset.workflowField]=input.type==='checkbox'?input.checked:numeric?Number(input.value):input.value;
    }
  }
  return fields;
}

async function deleteAppearance(asset,variant=''){
  if(!asset||!confirm(variant?'删除这个形象？':'删除当前图片？'))return;
  try{
    state=await api('delete-asset-image',{asset,variant:variant||undefined});
    if(sel===asset){
      activeAppearance='';
      if(allAssets().some(item=>item.id===asset))openDrawer(asset);
      else closeDrawer();
    }
    render();
    notice(variant?'形象已删除':'图片已删除');
  }catch(error){notice(error.message)}
}

async function retryAsset(){
  const model=selectedModel($('#drModel'),assetModelOptions);
  if(!model){notice('请先选择生图模型');return}
  const prompt=$('#drPrompt').value.trim();
  if(!prompt){notice('请输入生成提示词');return}
  const fields=readWorkflowMenuFields($('#drFields'));
  const generation={provider:model.provider,model:model.model,ratio:$('#drRatio').value,
    resolution:$('#drResolution').value,quality:$('#drQuality').value,fields,modes:assetWorkflowModes};
  $('#drRedo').disabled=true;
  try{
    state=await api('retry-asset',{asset:sel,variant:activeAppearance||undefined,prompt,generation,text:models.text||undefined});
    render();notice('已提交生成');
  }catch(error){notice(error.message);updateAssetPreview()}
}

async function replaceAppearanceImage(input){
  const image=input.files[0];
  if(!image||!sel)return;
  const asset=sel,variant=activeAppearance;
  input.value='';
  $('#drReplace').disabled=true;
  try{
    const form=new FormData();form.append('files',image);
    const uploaded=await request('/api/ai/upload?scope=canvas&canvas_id='+encodeURIComponent(cid),{method:'POST',body:form});
    const url=uploaded.files[0]?.url;
    if(!url)throw Error('未收到上传图片');
    state=variant?await api('asset-details',{asset,variant,variant_url:url}):await api('replace-asset',{asset,url});
    render();notice('图片已替换');
  }catch(error){notice(error.message);updateAssetPreview()}
}

function openDrawer(id){
  const asset = allAssets().find(item => item.id === id);
  if(!asset) return;
  if(sel!==id)activeAppearance='';
  sel = id;
  renderAppearances(asset);
  loadAssetParameters(asset);
  $('#drawer').classList.add('on');
  $('#work').style.paddingRight = '12px';
  $('#drTitle').textContent = asset.name;
  $('#drEp').textContent = asset.usage.length ? '第'+asset.usage.join('、')+'集' : '未分配';
  updateAssetPreview();
  renderAssets();
}

let activeAppearance='';

function renderAppearances(asset){
  const strip=$('#drVariants'),scroll=strip.scrollLeft;
  strip.replaceChildren();

  for(const appearance of [{id:'',name:asset.k==='r'?'主形象':'主图',url:asset.src},...asset.variants]){
    const button=node('button');button.type='button';button.className='btn'+(appearance.not_needed?' variant-skipped':'');
    if(appearance.not_needed)button.title='已标为不需要';
    button.setAttribute('aria-pressed',appearance.id===activeAppearance);
    button.dataset.complete=Boolean(appearance.url&&!appearance.not_needed);
    if(appearance.url){
      const img=node('img');img.src=appearance.url;img.alt='';button.appendChild(img);
    }
    if(!appearance.url){const empty=node('span');empty.className='empty-appearance';empty.setAttribute('aria-hidden','true');empty.textContent='◌';button.appendChild(empty)}
    const label=node('span');label.textContent=appearance.name;button.appendChild(label);
    if(state.status==='running'&&(appearance.id?appearance.status:asset.status)==='running')showCardGeneration(button);
    button.onclick=()=>{activeAppearance=appearance.id;updateAssetPreview();loadAssetParameters(asset);renderAppearances(asset)};
    strip.appendChild(button);
  }
  const add=node('button');add.type='button';add.className='btn';add.textContent=asset.k==='r'?'＋ 添加形象':'＋ 添加变体';
  add.onclick=async()=>{
    add.disabled=true;
    try{
      state=await api('asset-details',{asset:asset.id,add_variant:true});
      activeAppearance=allAssets().find(item=>item.id===asset.id)?.variants.at(-1)?.id||'';
      openDrawer(asset.id);
      editAppearanceName(asset.id);
    }catch(error){notice(error.message);add.disabled=false}
  };
  strip.appendChild(add);
  strip.scrollLeft=scroll;
}

function inlineAssetName(container, value, asset, variant){
  if(container.querySelector('input'))return;
  const input=node('input');
  input.className='inline-asset-name';
  input.setAttribute('aria-label','图片名称');
  input.maxLength=80;
  input.value=value;
  const previous=container.textContent;
  container.replaceChildren(input);
  input.focus();input.select();
  let finishing=false;
  async function finish(save){
    if(finishing)return;
    finishing=true;
    const name=input.value.trim();
    try{
      if(save && name && name!==value)state=await api('asset-details',{asset,name,variant});
    }catch(error){notice(error.message)}
    finally{
      container.textContent=previous;
      render();
      const selected=allAssets().find(item=>item.id===sel);
      if(selected)renderAppearances(selected);
    }
  }
  input.onclick=event=>event.stopPropagation();
  input.onkeydown=event=>{
    if(event.key==='Enter'||event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      finish(event.key==='Enter');
    }
  };
  input.onblur=()=>finish(true);
}

function editCardName(button){
  const asset=allAssets().find(item=>item.id===button.dataset.renameAsset);
  if(asset)inlineAssetName(button.parentElement.querySelector('.nm'),asset.name,asset.id);
}

function editAppearanceName(id){
  const asset=allAssets().find(item=>item.id===id);
  if(!asset)return;
  const variant=asset.variants.find(item=>item.id===activeAppearance);
  inlineAssetName($('#drTitle'),variant?.name||asset.name,id,variant?.id);
}

/* 分镜页用：点「选择音色」直接开系统文件框，选完即上传，不弹中间层 */
function configureAssetVoiceDirect(id){
  const asset=allAssets().find(item=>item.id===id);
  if(!asset)return;
  const input=node('input');
  input.type='file';
  input.accept='.wav,.mp3,audio/wav,audio/mpeg';
  input.style.display='none';
  document.body.appendChild(input);
  input.onchange=async()=>{
    const audio=input.files&&input.files[0];
    input.remove();
    if(!audio)return;
    if(!/\.(wav|mp3)$/i.test(audio.name)||audio.size>15000000){notice('请选择 15 MB 以内的 WAV 或 MP3');return}
    notice('正在上传音色…');
    try{
      const fd=new FormData();fd.append('files',audio);
      const upload=await request('/api/ai/upload?scope=canvas&canvas_id='+encodeURIComponent(cid),{method:'POST',body:fd});
      state=await api('asset-details',{asset:id,voice_audio:{url:upload.files[0].url,name:audio.name}});
      render();notice('角色音色已保存');
    }catch(error){notice(error.message)}
  };
  input.click();
}

function configureAssetVoice(id){
  const asset=allAssets().find(item=>item.id===id);
  if(!asset)return;
  $('#modalTitle').textContent=asset.name+' · 音色';
  $('#vtabs').style.display='none';
  $('#mdOk').style.display='none';
  const body=$('#mbody');body.replaceChildren();
  const form=node('form'),label=node('label'),file=node('input'),save=node('button');
  label.textContent='上传本地音色（WAV 或 MP3）';
  file.type='file';file.accept='.wav,.mp3,audio/wav,audio/mpeg';file.required=true;
  file.style.cssText='display:block;margin:8px 0 12px;max-width:100%';
  label.appendChild(file);form.appendChild(label);
  const help=node('p');help.textContent='未上传音色时，由视频模型自行生成声音。';
  if(asset.voice){
    const preview=node('audio');preview.controls=true;preview.preload='metadata';preview.src=asset.voice.url;
    preview.style.cssText='width:100%;margin:8px 0';
    const name=node('div');name.textContent=asset.voice.name;
    form.append(name,preview);
  }
  save.type='submit';save.className='btn pri';save.textContent=asset.voice?'替换音频':'上传并保存';
  form.appendChild(save);
  if(asset.voice){
    const clear=node('button');clear.type='button';clear.className='btn';clear.textContent='清除音色';
    clear.style.marginLeft='8px';form.appendChild(clear);
    clear.onclick=async()=>{
      clear.disabled=save.disabled=true;
      try{state=await api('asset-details',{asset:id,voice_audio:null});closeVoice();render();notice('已恢复视频模型默认音色')}
      catch(error){notice(error.message)}
      finally{clear.disabled=save.disabled=false}
    };
  }
  form.appendChild(help);body.appendChild(form);$('#mask').classList.add('on');
  form.onsubmit=async event=>{
    event.preventDefault();
    const audio=file.files[0];
    if(!audio||!/\.(wav|mp3)$/i.test(audio.name)||audio.size>15000000){notice('请选择 15 MB 以内的 WAV 或 MP3');return}
    save.disabled=true;
    try{
      const fd=new FormData();fd.append('files',audio);
      const upload=await request('/api/ai/upload?scope=canvas&canvas_id='+encodeURIComponent(cid),{method:'POST',body:fd});
      state=await api('asset-details',{asset:id,voice_audio:{url:upload.files[0].url,name:audio.name}});
      closeVoice();render();notice('角色音色已保存');
    }catch(error){notice(error.message)}
    finally{save.disabled=false}
  };
}


async function toggleAssetNeeded(id){
  const asset=allAssets().find(item=>item.id===id);
  if(!asset||state.status==='running')return;
  try{
    state=await api('asset-details',{asset:id,skip_asset:!asset.not_needed});
    render();
    notice(asset.not_needed?'已恢复制作':'已标为不需要制作');
  }catch(error){notice(error.message);if(sel===id)updateAssetPreview()}
}

async function toggleVariantNeeded(){
  const asset=allAssets().find(item=>item.id===sel);
  const variant=asset?.variants.find(item=>item.id===activeAppearance);
  const button=$('#drSkipVariant');
  button.disabled=true;
  try{
    if(variant){
      state=await api('asset-details',{asset:asset.id,variant:variant.id,skip_variant:!variant.not_needed});
      render();
      notice(variant.not_needed?'已恢复生成':'已标为不需要');
    }else if(asset){
      await toggleAssetNeeded(asset.id);
    }
  }catch(error){notice(error.message);updateAssetPreview()}
}


function openAssetExtractionOptions(){
  const dialog=node('dialog');dialog.className='asset-extract-options';
  dialog.setAttribute('aria-labelledby','assetExtractTitle');
  const form=node('form'),title=node('h2'),label=node('label'),choice=node('select');
  title.id='assetExtractTitle';title.textContent='提取资产';
  label.textContent='主角色设定图';
  fillChoices(choice,[['landscape','16:9 横版三格'],['portrait','9:16 竖版四宫格']],state.config?.character_sheet==='portrait'?'portrait':'landscape');
  label.appendChild(choice);
  const buttons=node('div');buttons.className='asset-extract-actions';
  const cancel=node('button'),submit=node('button');
  cancel.className='btn';cancel.type='button';cancel.textContent='取消';cancel.onclick=()=>dialog.close();
  submit.className='btn pri';submit.type='submit';submit.textContent='开始提取';
  buttons.append(cancel,submit);form.append(title,label,buttons);dialog.appendChild(form);
  form.onsubmit=event=>{event.preventDefault();const layout=choice.value;dialog.close();runPageStage('extract-assets',null,layout)};
  dialog.onclose=()=>dialog.remove();
  document.body.appendChild(dialog);dialog.showModal();
}

async function deleteExtractedAsset(id){
  const asset=allAssets().find(item=>item.id===id);
  if(!asset||!confirm('从短剧中删除「'+asset.name+'」及其变体？画布上的图片文件会保留。引用它的镜头需重新提取。'))return;
  try{
    state=await api('delete-extracted-asset',{asset:id});
    if(sel===id)closeDrawer();
    render();notice('资产已删除，可重新提取');
  }catch(error){notice(error.message)}
}
