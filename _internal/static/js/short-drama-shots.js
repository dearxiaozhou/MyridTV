function shotReferenceAssets(){
  return allAssets().flatMap(asset=>[asset,...asset.variants.filter(variant=>variant.url).map(variant=>({
    ...asset,id:variant.id,parentId:asset.id,name:asset.name.split('·')[0]+' · '+variant.name,
    imgKey:variant.url,src:variant.url,variants:[],node:variant.node,
  }))]);
}

let activeShot = null;
let shotModelOptions = [];
let shotDraftRefs = [];
let shotAssetPicker = null;
let draggedShotRef = "";
const shotGroups = [['r','出镜角色'],['s','分镜场景'],['d','镜头道具']];

function shotSceneNumber(shot){
  if(shot.scene) return Number(shot.scene);
  const scenes = scriptScenes.filter(scene => scene.ep === shot.episode);
  if(scenes.length === 1) return scenes[0].number;
  const names = shotReferenceAssets().filter(asset=>asset.k==='s' && (shot.refs||[]).includes(asset.id)).map(asset=>asset.name);
  const matches = scenes.filter(scene=>names.some(name=>name && scene.body.includes(name)));
  return matches.length === 1 ? matches[0].number : 0;
}

function shotLabel(shot, all){
  return shot.episode + '-' + (all.filter(row=>row.episode===shot.episode).findIndex(row=>row.id===shot.id)+1);
}

/* ---------- 提示词富文本：行内 @资产 token ---------- */

function shotPromptEl(){return $('#shotPrompt')}

/* 从提示词 DOM 读出被引用的资产 id（token 上带的 data-ref） */
function shotPromptText(text, refs){
  const assets=shotReferenceAssets();
  const known=refs.map(id=>assets.find(asset=>asset.id===id)?.name)
    .filter(Boolean).sort((a,b)=>b.length-a.length);
  return String(text||'').replace(/@/g,(marker,index,value)=>{
    const asset=known.some(item=>value.startsWith(item,index+1));
    return asset?'':marker;
  });
}

function shotPromptPlain(){
  const box=shotPromptEl();
  return (box?.innerText||'').replace(/ /g,' ').trim();
}
function shotBindPromptEvents(){
  const box=shotPromptEl();if(!box||box.__bound)return;
  box.__bound=true;
  /* 粘贴只保留纯文本，避免带进来一堆样式 */
  box.addEventListener('paste',event=>{
    event.preventDefault();
    const text=event.clipboardData?.getData('text/plain')||'';
    document.execCommand('insertText',false,text);
  });
}

/* ---------- 左栏：当前镜头所需资产 ---------- */

function renderShotAssets(){
  const target=$('#shotRefs');if(!target)return;
  const assets=shotReferenceAssets();
  const scroll=target.scrollTop;
  target.replaceChildren();
  const picked=shotDraftRefs.map(id=>assets.find(item=>item.id===id)).filter(Boolean);
  if(!picked.length){
    const empty=node('div');empty.className='shot-asset-empty';
    empty.textContent='这个镜头还没有引用资产';
    target.appendChild(empty);
    const count=$('#shotRefCount');if(count)count.textContent='';
    return;
  }
  for(const [key,title] of shotGroups){
    const group=picked.filter(asset=>asset.k===key);
    if(!group.length)continue;
    const label=node('div');label.className='shot-asset-group';
    const name=node('span');name.textContent=title;
    const add=node('button');add.type='button';add.className='sag-add';add.textContent='+';
    add.title='添加'+title;
    add.onclick=()=>openShotAssetPicker();
    label.append(name,add);
    target.appendChild(label);
    for(const asset of group){
      const row=node('div');row.className='shot-asset-card';
      const thumb=node('button');thumb.type='button';thumb.className='sa-thumb';
      thumb.title='查看'+asset.name;thumb.setAttribute('aria-label',thumb.title);
      if(asset.src){const image=node('img');image.src=asset.src;image.alt='';thumb.appendChild(image)}
      else{thumb.classList.add('ph');thumb.textContent='◌'}
      thumb.onclick=()=>{
        go('asset');
        openDrawer(asset.parentId||asset.id);
        if(asset.parentId){
          activeAppearance=asset.id;
          const parent=allAssets().find(item=>item.id===asset.parentId);
          if(parent){updateAssetPreview();loadAssetParameters(parent);renderAppearances(parent)}
        }
      };
      const side=node('div');side.className='sa-side';
      const top=node('div');top.className='sa-pick';
      const pick=node('select');pick.className='sa-name-btn';pick.title='更换'+title;
      for(const item of shotReferenceAssets().filter(candidate=>candidate.k===asset.k)){
        const option=node('option');option.value=item.id;option.textContent=item.name;
        if(item.id===asset.id)option.selected=true;
        pick.appendChild(option);
      }
      pick.onchange=()=>shotSwapAsset(asset.id,pick.value);
      const remove=node('button');remove.type='button';remove.className='sa-x';
      remove.title='取消引用 '+asset.name;
      remove.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
      remove.onclick=()=>shotRemoveAsset(asset.id);
      top.append(pick,remove);
      side.appendChild(top);
      if(asset.k==='r'){
        const voice=node('button');voice.type='button';voice.className='shot-asset-voice'+(asset.voice?' on':'');
        voice.textContent=asset.voice?'▶ 已配音色 · 点击更换':'▶ 选择音色';
        voice.onclick=()=>configureAssetVoiceDirect(asset.id);
        side.appendChild(voice);
      }
      const number=node('span');number.className='sa-ref-number';
      number.textContent='图片 '+(shotDraftRefs.indexOf(asset.id)+1);
      thumb.appendChild(number);
      thumb.draggable=true;
      thumb.ondragstart=event=>{
        draggedShotRef=asset.id;
        event.dataTransfer.setData('text/plain',asset.id);
        event.dataTransfer.effectAllowed='move';
      };
      thumb.ondragend=()=>{draggedShotRef='';target.querySelectorAll('.ref-drop').forEach(item=>item.classList.remove('ref-drop'))};
      row.ondragover=event=>{
        if(!draggedShotRef||draggedShotRef===asset.id)return;
        event.preventDefault();event.dataTransfer.dropEffect='move';row.classList.add('ref-drop');
      };
      row.ondragleave=event=>{if(!row.contains(event.relatedTarget))row.classList.remove('ref-drop')};
      row.ondrop=event=>{
        if(!draggedShotRef)return;
        event.preventDefault();
        const from=shotDraftRefs.indexOf(draggedShotRef),to=shotDraftRefs.indexOf(asset.id);
        draggedShotRef='';
        if(from>=0&&to>=0&&from!==to){
          shotDraftRefs.splice(to,0,shotDraftRefs.splice(from,1)[0]);
          renderShotAssets();
        }else row.classList.remove('ref-drop');
      };
      row.append(thumb,side);
      target.appendChild(row);
    }
  }
  const count=$('#shotRefCount');
  if(count)count.textContent=picked.length+' 项';
  target.scrollTop=scroll;
}

function shotRemoveAsset(id){
  shotDraftRefs=shotDraftRefs.filter(ref=>ref!==id);
  renderShotAssets();
}

function shotSwapAsset(oldId,newId){
  if(oldId===newId||!shotReferenceAssets().some(item=>item.id===newId))return;
  const existing=shotDraftRefs.includes(newId);
  shotDraftRefs=shotDraftRefs.map(id=>id===oldId?newId:existing&&id===newId?oldId:id);
  renderShotAssets();
}

/* 「＋ 引用资产」：弹一个资产选择器 */
function openShotAssetPicker(){
  if(shotAssetPicker){shotAssetPicker.remove();shotAssetPicker=null}
  const assets=shotReferenceAssets();
  if(!assets.length){notice('还没有可引用的资产，先到设定页提取');return}
  const mask=node('div');mask.className='shot-picker-mask';
  const panel=node('div');panel.className='shot-picker';
  const title=node('div');title.className='shot-picker-title';title.textContent='引用资产';
  const list=node('div');list.className='shot-picker-list';
  for(const [key,groupTitle] of shotGroups){
    const group=assets.filter(asset=>asset.k===key);
    if(!group.length)continue;
    const label=node('div');label.className='shot-asset-group';label.textContent=groupTitle;
    list.appendChild(label);
    for(const asset of group){
      const on=shotDraftRefs.includes(asset.id);
      const row=node('button');row.type='button';row.className='shot-asset'+(on?' on':'');
      const thumb=node(asset.src?'img':'span');
      if(asset.src){thumb.className='sa-thumb';thumb.src=asset.src;thumb.alt=''}
      else{thumb.className='sa-thumb ph';thumb.textContent='◌'}
      const text=node('div');text.className='sa-txt';
      const name=node('div');name.className='sa-name';name.textContent=asset.name;
      const meta=node('div');meta.className='sa-meta';meta.textContent=on?'已引用':'点击引用';
      text.append(name,meta);
      row.append(thumb,text);
      row.onclick=()=>{
        if(shotDraftRefs.includes(asset.id))shotRemoveAsset(asset.id);
        else{
          if(shotDraftRefs.length>=9){meta.textContent='最多引用 9 张图';return}
          shotDraftRefs.push(asset.id);
          renderShotAssets();
        }
        const selected=shotDraftRefs.includes(asset.id);
        row.classList.toggle('on',selected);
        meta.textContent=selected?'已引用':'点击引用';
      };
      list.appendChild(row);
    }
  }
  const close=node('button');close.type='button';close.className='btn pri shot-picker-ok';close.textContent='完成';
  close.onclick=()=>{mask.remove();shotAssetPicker=null};
  panel.append(title,list,close);
  mask.appendChild(panel);
  mask.onclick=event=>{if(event.target===mask){mask.remove();shotAssetPicker=null}};
  document.body.appendChild(mask);
  shotAssetPicker=mask;
}

function loadShotEditor(shot){
  shotDraftRefs=[...(shot?.refs||[])];
  const box=shotPromptEl();
  if(box){
    box.textContent=shotPromptText(shot?.prompt||'',shotDraftRefs);
    shotBindPromptEvents();
  }
  /* 画面风格条：跟设定页同一套风格库，改了就写回 config */
  const styleSel=$('#shotStyle');
  if(styleSel){
    const styles=allStyles();
    styleSel.replaceChildren(...styles.map(item=>{
      const option=node('option');option.value=item.id;option.textContent=item.name;return option;
    }));
    const cfg=(state&&state.config)||{};
    /* 画面风格优先显示该镜头当初的风格（分镜时存下的 styleId/style），
       没有才回落到全局当前风格。切换镜头时下拉就跟着变。 */
    const hit=((shot?.styleId&&findStyle(shot.styleId))||(shot?.style&&styles.find(item=>item.name===shot.style)))
      ||((cfg.styleId&&findStyle(cfg.styleId))||styles.find(item=>item.name===cfg.style));
    if(hit)styleSel.value=hit.id;
  }
  $('#shotSeconds').value=shot?.seconds||5;
  shotModelOptions=modelOpts('video_models');
  const generation=shotGenerationSettings(shot);
  fillShotModelChoices($('#shotModel'),shotModelOptions,generation);
  shotSyncModelCapsules(selectedModel($('#shotModel'),shotModelOptions));
  const ratio=generation.ratio||stateConfig().ratio||'16:9';
  fillChoices($('#shotRatio'),RATIOS.map(([value])=>[value,value]),ratio);
  fillChoices($('#shotResolution'),[['','模型默认'],...['480p','720p','768p','1080p'].map(r=>[r,r])],generation.resolution||'');
  showShotFields(generation.fields||{},generation.modes||{},shot?.seconds);
  renderShotAssets();
}

/* 胶囊条随模型类型变化，与画布节点一致：
   - 本地 ComfyUI 工作流：比例/分辨率/时长都是工作流字段（参数区里已有，且后端
     comfy_request 的 fields.update(controls) 会用参数区值覆盖胶囊），胶囊不重复显示；
   - API 视频模型：这三个胶囊才是真正的可调项，显示出来（此时无参数调整面板）。
   隐藏只改显示、保留 input 的值，不影响提交与已保存的 generation 配置。 */
function shotSyncModelCapsules(model){
  const comfy=model?.provider==='comfy';
  /* $ 是 querySelector，必须带 # 前缀；用裸 id 会返回 null 导致隐藏逻辑从不执行 */
  for(const id of ['#shotRatio','#shotResolution','#shotSeconds']){
    const el=$(id);if(!el)continue;
    (el.closest('label')||el).style.display=comfy?'none':'';
  }
}

/* 分镜页模型下拉：与画布一致按 provider 分组，选项文字用别名（modelOpts 已解析），
   value 仍用 options 下标，兼容 selectedModel(select,shotModelOptions) */
function fillShotModelChoices(select, options, generation){
  select.replaceChildren();
  const groups=new Map();
  options.forEach((m,i)=>{
    const key=m.prov||m.provider||'模型';
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push([String(i),m.label||m.model]);
  });
  for(const [name,pairs] of groups){
    const og=node('optgroup');og.label=name;
    for(const [value,label] of pairs)og.appendChild(new Option(label,value));
    select.appendChild(og);
  }
  const current=options.findIndex(m=>m.provider===generation?.provider&&m.model===generation?.model);
  select.value=current<0?'':String(current);
}

/* providers 异步加载完成后重填模型下拉：只动模型/画幅/分辨率/参数区，
   不碰提示词和资产卡，避免丢失正在编辑的内容 */
function shotModelsReady(){
  if(!activeShot||!$('#shotModel'))return;
  const shot=(state?.shots||[]).find(item=>item.id===activeShot);
  shotModelOptions=modelOpts('video_models');
  const generation=shotGenerationSettings(shot);
  fillShotModelChoices($('#shotModel'),shotModelOptions,generation);
  shotSyncModelCapsules(selectedModel($('#shotModel'),shotModelOptions));
  showShotFields(generation.fields||{},generation.modes||{},shot?.seconds);
}

/* 与画布 formatComfySliderValue 同款：按 step 小数位格式化，去掉末尾 0 */
function shotFormatSlider(value,step=1){
  const num=Number(value);
  if(!Number.isFinite(num))return value??'';
  const t=String(step??1);
  const decimals=t.includes('.')?Math.min(6,t.split('.')[1].length):0;
  return num.toFixed(decimals).replace(/\.?0+$/,'');
}

/* 与画布 comfyFieldNodeIsOff 同口径：节点被关（bypass/mute）的字段不暴露。
   modes 来自 state.comfyModes[workflow名]，与画布读的是同一份 settings.comfyModes。 */
/* 与画布 comfyFieldKind 同口径：只有 setting 类字段才暴露成可调参数，
   提示词槽（auto_prompt_* / class_type=Text / inputKey=text/value）一律不进参数区 */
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

/* 按所选模型暴露工作流可调参数（与画布节点同一套字段定义） */
let shotWorkflowModes={};
function shotGenerationSettings(shot){
  const fallback=shot?.generation||models.video||state?.config?.video||{};
  const native=state?.nodes?.find(item=>item.id===shot?.node)?.runSettings;
  if(!native||shot?.needs_regeneration)return fallback;
  const comfy=native.engine==='comfy';
  const model=(comfy?native.comfyWorkflow:native.videoModel)||fallback.model;
  return {...fallback,model,provider:(comfy?'comfy':native.videoProvider)||fallback.provider,
    ratio:native.videoAspect||fallback.ratio,resolution:native.videoResolution||fallback.resolution,
    fields:native.comfyParams||fallback.fields,modes:native.comfyModes?.[model]||fallback.modes};
}

function showShotFields(saved={},modes={},seconds){
  const model=selectedModel($('#shotModel'),shotModelOptions);
  return showWorkflowMenus($('#shotFields'),model,saved,modes,value=>{shotWorkflowModes=value},seconds);
}

function shotErrorBrief(raw){
  const text=String(raw||'').trim();
  if(!text)return '';
  const head=text.split(/[{[]/)[0].replace(/[:：]\s*$/,'').trim();
  return head||text.slice(0,60);
}

function renderShotEmpty(shot){
  const box=$('#shotEmpty');if(!box)return;
  box.replaceChildren();
  const error=String(shot?.error||'').trim();
  if(!shot){box.textContent='请选择镜头';return}
  if(!error){box.textContent='此镜头还没有生成视频';return}
  const title=node('span');title.className='se-title';title.textContent='生成失败';
  const brief=node('span');brief.textContent=shotErrorBrief(error);
  box.append(title,brief);
  const actions=node('div');actions.className='se-actions';
  const toggle=node('button');toggle.type='button';toggle.className='btn';toggle.textContent='查看详情';
  const detail=node('pre');detail.className='se-detail';detail.hidden=true;detail.textContent=error;
  toggle.onclick=()=>{detail.hidden=!detail.hidden;toggle.textContent=detail.hidden?'查看详情':'收起详情'};
  actions.append(toggle);
  box.append(actions,detail);
}

function refreshShotMedia(shot){
  const video=$('#shotVideo'),empty=$('#shotEmpty');
  const src=shot?.src||'';
  if(src && video.getAttribute('src')!==src) video.src=src;
  if(!src && video.hasAttribute('src')){video.removeAttribute('src');video.load()}
  video.hidden=!src;
  empty.hidden=Boolean(src)&&!shot?.error;
  renderShotEmpty(shot);
  $('#shotCanvas').hidden=!shot?.node;
  $('#shotState').dataset.complete=Boolean(shot?.status==='done'&&!shot.needs_regeneration&&!shot.stale);
  const dead=shotDeadNotice(shot);
  const fail=shotAutoFailure(shot);
  $('#shotState').textContent=fail?('已跳过 · 留给人工重试'+(fail.error?(' · '+fail.error):'')):dead?('异常任务 · '+(dead.cancelled?'已取消':'处理中')+' · 进度'+(dead.progress||0)+'%'):shot?.needs_regeneration||shot?.stale?'有修改待生成':shot?.status==='done'?'已生成':shot?.status==='running'?'生成中':shot?.status==='failed'?'生成失败':shot?'待生成':'';
  $('#shotSave').disabled=$('#shotRun').disabled=!shot||state.status==='running';
  $('#shotRun').textContent=src?'重新生成':'生成此镜';
}

const SHOT_ST_LABEL={done:'已完成',running:'生成中',failed:'失败',queued:'待生成'};

function shotDeadNotice(shot){
  if(!shot)return null;
  // job_alerts 里 reason=active 只是「正在正常生成」的实时任务（后端为顶栏透明度附带），不是异常；
  // 否则正在生成的镜头会同时出现「生成中」和红色「异常任务」。
  const rows=[...(state?.dead_jobs||[]),...(state?.job_alerts||[])].filter(row=>row && row.reason!=='active');
  const hit=rows.find(row=>(row.row_id&&row.row_id===shot.id) || (row.row_name&&row.row_name===shot.name) || (shot.task&&row.job_id===shot.task))||null;
  // 镜头已经生成成功时，早先取消掉的死任务只是历史记录，不再标成异常。
  if(hit && shot.status==='done' && (hit.cancelled || hit.status==='cancelled')) return null;
  return hit;
}
function shotAutoFailure(shot){
  if(!shot)return null;
  const hit=(state?.auto_failures||[]).find(row=>row && (row.id===shot.id || row.name===shot.name))||null;
  if(hit && shot.status==='done' && hit.passed) return null;
  return hit;
}

function bindShotStripWheel(){
  const strip=$('#shotStrip');
  const host=strip&&(strip.closest('.shot-strip-wrap')||strip);
  if(!host||host.__wheelBound)return;
  host.__wheelBound=true;
  host.addEventListener('wheel',event=>{
    if(event.ctrlKey||event.metaKey)return;
    if(strip.scrollWidth-strip.clientWidth<=1)return;
    let dx=event.deltaX, dy=event.deltaY;
    if(event.deltaMode===1){dx*=16;dy*=16}
    else if(event.deltaMode===2){dx*=strip.clientWidth;dy*=strip.clientWidth}
    const delta=Math.abs(dx)>=Math.abs(dy)?dx:dy;
    if(!delta)return;
    strip.scrollLeft+=delta;
    event.preventDefault();
    event.stopPropagation();
  },{passive:false});
}

/* 筛选值 "ep:scene"；"ep:0" 表示第 ep 集整集 */
function shotInFilterScope(shot,scope){
  if(!scope)return true;
  const [ep,scene]=String(scope).split(':').map(Number);
  if(Number(shot.episode)!==ep)return false;
  return scene===0 || shotSceneNumber(shot)===scene;
}

function renderShots(){
  bindShotStripWheel();
  const all=realShots();
  const filter=$('#shotScene');
  renderSceneFilter(filter);
  const scope=filter.value;
  const visible=scope ? all.filter(shot=>shotInFilterScope(shot,scope)) : all;
  const previous=activeShot;
  const selected=visible.find(shot=>shot.id===activeShot)||visible[0];
  activeShot=selected?.id||null;
  const box=shotPromptEl();
  const hadEditor=Boolean(box&&box.dataset.shotId);
  if(previous!==activeShot||hadEditor!==Boolean(selected)){
    loadShotEditor(selected);
    if(box)box.dataset.shotId=selected?.id||'';
  }
  $('#shotHeading').textContent=selected?'镜头号 '+shotLabel(selected,all):'镜头号';
  const groupCount=new Set(visible.map(shot=>shot.episode+':'+shotSceneNumber(shot)).filter(key=>!key.endsWith(':0'))).size;
  $('#shotCnt').textContent=(groupCount?groupCount+' 个场次 · ':'')+visible.length+' 个镜头';
  const strip=$('#shotStrip'), scroll=strip.scrollLeft;
  const assets=shotReferenceAssets();
  strip.replaceChildren(...visible.map(shot=>{
    const button=node('button');button.type='button';button.className='shot-thumb';
    button.setAttribute('aria-pressed',shot.id===activeShot);
    button.dataset.complete=shot.status==='done'&&!shot.needs_regeneration&&!shot.stale;
    const reference=assets.find(asset=>(shot.refs||[]).includes(asset.id)&&asset.k==='s'&&asset.src);
    const tile=node(reference?'img':'span');
    if(reference){tile.src=reference.src;tile.alt=''}
    const running=state.status==='running'&&shot.status==='running';
    const dead=shotDeadNotice(shot);
    const fail=shotAutoFailure(shot);
    if(!reference){tile.className='shot-tile';tile.textContent=running?'':shot.src?'▶':'待生成'}
    const number=node('div');number.className='shot-no';
    number.textContent='镜头号 '+shotLabel(shot,all)+' · '+shot.seconds+'s'
      +(shot.stale||shot.needs_regeneration?' · 待重生成':'')
      +(fail?' · 已跳过':'')
      +(dead?' · 异常任务':'');
    button.append(tile,number);
    if(fail){
      const mark=node('span');mark.className='sd-st dead';mark.textContent='已跳过·人工';
      button.append(mark);
    }else if(dead){
      const mark=node('span');mark.className='sd-st dead';mark.textContent=dead.cancelled?'已取消死任务':'异常任务';
      button.append(mark);
    }
    if(running)showCardGeneration(button,"生成中");
    button.onclick=()=>{activeShot=shot.id;loadShotEditor(shot);const box2=shotPromptEl();if(box2)box2.dataset.shotId=shot.id;renderShots()};
    return button;
  }));
  strip.scrollLeft=scroll;
  refreshShotMedia(selected);
}

async function submitShot(action){
  if(!activeShot) return;
  const text=shotPromptPlain();
  const model=selectedModel($('#shotModel'),shotModelOptions);
  const duration=model?.provider==='comfy'
    ? $('#shotFields').querySelector('[data-workflow-duration]')
    : null;
  const seconds=Number(duration?.value??$('#shotSeconds').value);
  if(!text){notice('请输入镜头提示词');return}
  if(!Number.isInteger(seconds)||seconds<4||seconds>30){notice('镜头时长须在 4 至 30 秒之间');return}
  if(action==='retry-shot'&&!model){notice('请选择生视频模型');return}
  const values={shot:activeShot,prompt:text,seconds,refs:[...shotDraftRefs]};
  /* 把当前下拉选中的画面风格一并写入该镜头（镜头级风格） */
  const styleSel=$('#shotStyle');
  const picked=styleSel?findStyle(styleSel.value):null;
  if(picked){values.styleId=picked.id;values.style=picked.name;values.stylePrompt=picked.text||''}
  if(model){
    const fields=readWorkflowMenuFields($('#shotFields'));
    values.generation={provider:model.provider,model:model.model,ratio:$('#shotRatio').value,resolution:$('#shotResolution').value,fields,modes:shotWorkflowModes};
  }
  $('#shotSave').disabled=$('#shotRun').disabled=true;
  try{
    state=await api(action,values);
    render();
    notice(action==='edit-shot'?'镜头修改已保存':'已提交镜头生成');
  }catch(error){notice(error.message)}
  finally{refreshShotMedia(realShots().find(shot=>shot.id===activeShot))}
}
