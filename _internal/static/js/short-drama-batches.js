function batchEntries(video){
  if(video){
    const shots=realShots();
    return shots.map(shot=>{
      const scene=scriptScenes.find(item=>item.ep===shot.episode&&item.number===shotSceneNumber(shot));
      return {
        id:shot.id,name:'镜头 '+shotLabel(shot,shots)+' · '+shot.name,detail:shot.seconds+' 秒',
        group:'第 '+shot.episode+' 集 · '+(scene?.title||'未标注场次'),
        status:shot.status,checked:shot.status!=='done'||shot.needs_regeneration||shot.stale,
      };
    });
  }
  const nodes=new Map((state.nodes||[]).map(item=>[item.id,item]));
  return state.assets.flatMap(asset=>{
    const canvasNode=nodes.get(asset.node);
    const image=canvasNode?.images?.find(item=>item.url)?.url;
    const prompt=asset.prompt||canvasNode?.promptDraftText||'';
    const skipped=Boolean(asset.not_needed);
    const main={id:asset.id,name:asset.name,detail:prompt,src:image,status:skipped?'skipped':image?'done':asset.status==='done'?'queued':asset.status,
      checked:Boolean(asset.prompt)&&!skipped,disabled:!asset.prompt||skipped};
    return [main];
  });
}

function openGenerationBatch(video){
  if(!state||busy||document.querySelector('.batch-picker[open]'))return;
  const entries=batchEntries(video);
  if(!entries.length){notice(video?'请先提取分镜':'请先提取资产');return}
  const kind=video?'video':'image';
  const options=modelOpts(video?'video_models':'image_models');
  const dialog=node('dialog');dialog.className='batch-picker';
  dialog.setAttribute('aria-labelledby','batchTitle');
  const form=node('form');form.className='batch-frame';
  const heading=node('div');heading.className='batch-heading';
  const title=node('h2');title.id='batchTitle';title.textContent=video?'批量生成镜头视频':'批量生图';
  const close=node('button');close.type='button';close.className='btn';close.textContent='×';close.setAttribute('aria-label','关闭');
  close.onclick=()=>dialog.close();
  heading.append(title,close);
  const bar=node('div');bar.className='batch-bar';
  const all=node('button'),none=node('button'),count=node('span');
  all.type=none.type='button';all.className=none.className='btn';
  all.textContent='全选';none.textContent='取消全选';count.className='batch-count';count.setAttribute('aria-live','polite');
  bar.append(all,none,count);

  const list=node('div');list.className='batch-list'+(video?'':' image-batch');
  const inputs=[];
  let previousGroup='';
  for(const item of entries){
    if(video&&item.group!==previousGroup){
      const section=node('h3');section.textContent=item.group;list.appendChild(section);previousGroup=item.group;
    }
    const label=node('label');label.className='batch-choice';
    const check=node('input');check.type='checkbox';check.value=item.id;check.checked=Boolean(item.checked);check.disabled=Boolean(item.disabled);
    if(!video){
      const thumb=node(item.src?'img':'span');
      if(item.src){thumb.src=item.src;thumb.loading='lazy';thumb.alt=''}
      else thumb.className='batch-thumb';
      label.appendChild(thumb);
    }
    const name=node('span');name.className='batch-name';
    const strong=node('strong');strong.textContent=item.name;strong.title=item.name;
    const description=node('small');description.textContent=item.disabled?'缺少提示词':item.detail;
    name.append(strong,description);
    const status=node('span');status.className='batch-status';
    status.textContent={done:'已生成',failed:'失败',running:'生成中',skipped:'不制作'}[item.status]||'待生成';
    label.append(name,status,check);list.appendChild(label);inputs.push(check);
  }

  const footer=node('div');footer.className='batch-footer';
  const model=node('select'),ratio=node('select'),resolution=node('select'),quality=node('select'),preset=node('select');
  model.setAttribute('aria-label',video?'视频模型':'生图模型');
  ratio.setAttribute('aria-label','画幅');resolution.setAttribute('aria-label','分辨率');
  quality.setAttribute('aria-label','画质');preset.setAttribute('aria-label','生图预设');
  const storageKey='myridtv:short-drama:batch:'+cid+':'+kind;
  let draft={};
  try{draft=JSON.parse(localStorage.getItem(storageKey)||'{}')||{}}catch{}
  const available=options.some(item=>item.provider===draft.model?.provider&&item.model===draft.model?.model);
  const initial=available?draft.model:models[kind]||state.config?.[kind];
  fillModelChoices(model,options,initial);
  const ratios=RATIOS.map(([value])=>[value,value]);
  fillChoices(ratio,ratios,draft.ratio||stateConfig().ratio||'16:9');
  fillChoices(resolution,video?[['','模型默认'],...['480p','720p','768p','1080p'].map(v=>[v,v])]
    :['1K','2K','4K'].map(v=>[v,v]),draft.resolution??(video?'':'1K'));
  fillChoices(quality,[['auto','自动画质'],['low','低画质'],['medium','中画质'],['high','高画质']],draft.quality||'auto');
  fillChoices(preset,[['','沿用资产提示词'],['character-turnaround','角色三视图']],draft.preset||'');
  preset.hidden=video;
  const fields=node('div');fields.id='batchWorkflowFields';fields.className='asset-workflow';
  let modes={}, loading=false, submitting=false;
  const progress=node('span');progress.className='batch-progress';
  const error=node('p');error.className='batch-error';error.hidden=true;error.setAttribute('role','alert');
  const submit=node('button');submit.type='submit';submit.className='btn pri';
  footer.append(model,preset,ratio,resolution,quality,fields,progress,submit);
  form.append(heading,bar,list,error,footer);dialog.appendChild(form);
  const selected=()=>inputs.filter(input=>input.checked&&!input.disabled).map(input=>input.value);
  function sync(){
    const amount=selected().length;
    count.textContent='已选择 '+amount+' 项';
    submit.textContent='开始生成（'+amount+'）';
    submit.disabled=submitting||loading||!amount||!selectedModel(model,options);
    close.disabled=submitting;
  }
  all.onclick=()=>{for(const input of inputs)if(!input.disabled)input.checked=true;sync()};
  none.onclick=()=>{for(const input of inputs)input.checked=false;sync()};
  list.onchange=sync;
  const workflowKey=choice=>JSON.stringify([choice.provider,choice.model]);
  function saveDraft(includeFields=true){
    const choice=selectedModel(model,options);
    draft={...draft,model:choice?{provider:choice.provider,model:choice.model}:null,
      ratio:ratio.value,resolution:resolution.value,quality:quality.value,preset:preset.value};
    if(choice?.provider==='comfy'&&includeFields&&!loading&&fields.childElementCount){
      const key=workflowKey(choice);
      draft.workflows={...draft.workflows,[key]:{fields:readWorkflowMenuFields(fields),modes:{...modes}}};
    }
    try{localStorage.setItem(storageKey,JSON.stringify(draft))}catch{}
  }
  footer.addEventListener('input',event=>{if(event.target!==model)saveDraft()});
  footer.addEventListener('change',event=>{if(event.target!==model)saveDraft()});
  let loadId=0;
  async function updateModel(){
    const id=++loadId;
    const selected=selectedModel(model,options),comfy=selected?.provider==='comfy';
    ratio.hidden=resolution.hidden=comfy;
    quality.hidden=video||comfy;
    loading=Boolean(comfy);progress.textContent=loading?'读取工作流参数…':'';sync();
    const previous=selected?draft.workflows?.[workflowKey(selected)]:null;
    await showWorkflowMenus(fields,selected,previous?.fields||{},previous?.modes||{},value=>{modes=value});
    if(id!==loadId)return;
    /* 时长由每个镜头的分镜秒数决定，批量这里只有一个框、填了会把各镜头时长统一覆盖掉，
       所以直接隐藏它（后端也已以镜头秒数为准，这里隐藏只是不让它误导） */
    if(video){fields.querySelectorAll('[data-workflow-field]').forEach(inp=>{
      const lab=inp.closest('label');if(lab&&/^(时长|视频时长|duration)$/i.test((lab.textContent||'').trim()))lab.hidden=true;
    });}
    loading=false;progress.textContent='';sync();
  }
  model.onchange=()=>{saveDraft(false);updateModel()};
  dialog.oncancel=event=>{if(submitting||dialog.querySelector(':popover-open'))event.preventDefault()};
  dialog.onclose=()=>dialog.remove();
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submitting||submit.disabled)return;
    saveDraft();
    const choice=selectedModel(model,options),ids=selected();
    const generation={provider:choice.provider,model:choice.model,ratio:ratio.value,resolution:resolution.value,
      quality:quality.value,fields:readWorkflowMenuFields(fields),modes};
    const action=video?'generate-shots':'generate-assets';
    const key=video?'shot_ids':'asset_ids';
    const config={[kind]:{provider:choice.provider,model:choice.model}};
    submitting=true;error.hidden=true;sync();
    try{
      state=await api(action,{config,generation,[key]:ids,preset:preset.value});
      dialog.close();render();notice('已提交 '+ids.length+(video?' 个镜头':' 项资产'));
    }catch(err){error.hidden=false;error.textContent=err.message}
    finally{submitting=false;sync()}
  };
  document.body.appendChild(dialog);
  dialog.showModal();
  updateModel();
}
