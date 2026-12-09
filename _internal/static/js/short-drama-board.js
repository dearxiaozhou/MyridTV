const boardState={selectedId:'', scene:''};

function boardStoredDraft(){
  return Array.isArray(state?.storyboard_draft)?state.storyboard_draft:[];
}

function boardEpisodeOf(row){
  return Math.max(1, Number(row?.episode)||1);
}

function boardEpisodeHasDraft(ep){
  return boardStoredDraft().some(row=>boardEpisodeOf(row)===ep);
}

function boardEpisodeHasShots(ep){
  return (state?.shots||[]).some(row=>boardEpisodeOf(row)===ep);
}

/* 某一集：草稿已定稿进 shots、且该集不再留在 storyboard_draft 里 → 只读。 */
function boardEpisodeFinalized(ep){
  return !boardEpisodeHasDraft(ep) && boardEpisodeHasShots(ep);
}

function boardFilterEpisode(){
  if(!boardState.scene)return null;
  const ep=Number(String(boardState.scene).split(':')[0]);
  return Number.isFinite(ep)&&ep>0?ep:null;
}

function boardRowFinalized(row){
  if(!row)return false;
  if(row._finalized)return true;
  return boardEpisodeFinalized(boardEpisodeOf(row));
}

/* 仍有可编辑草稿，或当前筛选集尚未定稿时，允许新增/保存。 */
function boardCanEdit(){
  if(boardStoredDraft().length)return true;
  const ep=boardFilterEpisode();
  if(ep)return !boardEpisodeFinalized(ep);
  // 全部场次且草稿已清空：整板只读（请先选「第 N 集（整集）」续写）。
  return !(Boolean(state?.storyboard_first)&&Array.isArray(state?.shots)&&state.shots.length>0);
}

function boardFinalized(){
  // 兼容旧调用：整板是否全部只读（无任何可编辑集）。
  return !boardCanEdit();
}

function boardAssetNeedsFromRefs(row){
  const byId=new Map((state?.assets||[]).map(a=>[a.id,a]));
  const out=[];
  for(const ref of row.refs||[]){
    const a=byId.get(ref);
    if(!a)continue;
    const parent=a.appearance_of?byId.get(a.appearance_of):null;
    if(parent){
      const prefix=(parent.name||'')+'·';
      const variant=String(a.name||'').startsWith(prefix)?String(a.name).slice(prefix.length):String(a.name||'');
      out.push({group:parent.group||'角色',name:parent.name||'',variant});
    }else{
      out.push({group:a.group||'角色',name:a.name||'',variant:''});
    }
  }
  return out;
}

function boardSortRows(rows){
  return rows.slice().sort((a,b)=>{
    const ae=boardEpisodeOf(a), be=boardEpisodeOf(b);
    const as=Number(a.scene)||0, bs=Number(b.scene)||0;
    return ae-be||as-bs||String(a.name||'').localeCompare(String(b.name||''),'zh');
  });
}

/* 可编辑草稿 + 已定稿镜头（按集回退展示）。同一集若仍有草稿，以草稿为准。 */
function boardDraft(){
  const stored=boardStoredDraft();
  const draftEps=new Set(stored.map(boardEpisodeOf));
  const fromShots=(state?.shots||[])
    .filter(row=>!draftEps.has(boardEpisodeOf(row)))
    .map(row=>({
      ...row,
      asset_needs:Array.isArray(row.asset_needs)?row.asset_needs:boardAssetNeedsFromRefs(row),
      _finalized:true,
    }));
  return boardSortRows([...stored, ...fromShots]);
}

function boardEditableDraft(rows){
  return (rows||boardDraft()).filter(row=>!boardRowFinalized(row)).map(row=>{
    const copy={...row};
    delete copy._finalized;
    return copy;
  });
}

function boardUsesFlow(){
  return Boolean(state?.storyboard_first || boardDraft().length);
}

function flowViews(){
  return boardUsesFlow()?['script','board','asset','shot','film']:['script','asset','shot','film'];
}

function syncFlowSteps(){
  const flow=flowViews();
  const boardBtn=$('.stp[data-v="board"]');
  if(boardBtn)boardBtn.hidden=!flow.includes('board');
  const steps=$('#steps');
  if(steps){
    const n=flow.length;
    steps.style.gridTemplateColumns=`repeat(${n},minmax(0,var(--step-chip-w,192px)))`;
  }
  const row=$('#stepsRow'),nav=$('#stepsNav');
  if(row&&nav){
    const syncNavWidth=()=>row.style.setProperty('--steps-nav-w',Math.ceil(nav.getBoundingClientRect().width)+'px');
    syncNavWidth();
    if(!row._navWidthObserver&&typeof ResizeObserver==='function'){
      row._navWidthObserver=new ResizeObserver(syncNavWidth);
      row._navWidthObserver.observe(nav);
    }
  }
}

function boardScenes(draft){
  const set=new Set();
  for(const row of draft){
    const ep=boardEpisodeOf(row);
    const sc=row.scene||0;
    set.add(ep+':'+sc);
  }
  return [...set].sort((a,b)=>{
    const [ae,as]=a.split(':').map(Number),[be,bs]=b.split(':').map(Number);
    return ae-be||as-bs;
  });
}

function boardFiltered(){
  const draft=boardDraft();
  if(!boardState.scene)return draft;
  const [ep,scene]=String(boardState.scene).split(':').map(Number);
  return draft.filter(row=>{
    if(boardEpisodeOf(row)!==ep)return false;
    return scene===0 || Number(row.scene||0)===scene;
  });
}

function boardDialogueText(dialogue){
  if(!Array.isArray(dialogue)||!dialogue.length)return '';
  return dialogue.map(line=>{
    const speaker=line.speaker||'旁白';
    const text=line.text||'';
    return speaker+'：'+text;
  }).join('\n');
}

function parseBoardDialogue(text){
  const lines=String(text||'').split(/\n+/).map(s=>s.trim()).filter(Boolean);
  const out=[];
  for(const line of lines){
    const m=line.match(/^([^：:]{1,40})[：:]([\s\S]*)$/);
    if(m)out.push({speaker:m[1].trim(),text:m[2].trim(),delivery:''});
    else out.push({speaker:'旁白',text:line,delivery:''});
  }
  return out;
}

function boardNeedsText(needs){
  if(!Array.isArray(needs)||!needs.length)return '无';
  return needs.map(n=>{
    const base=(n.group||'')+'·'+(n.name||'');
    return n.variant?base+'/'+n.variant:base;
  }).join('、');
}

function renderBoardStats(){
  const draft=boardDraft();
  const rows=boardFiltered();
  const el=$('#boardStats');
  if(!el)return;
  const source=boardState.scene?rows:draft;
  const secs=source.reduce((s,row)=>s+(Number(row.seconds)||0),0);
  const ep=boardFilterEpisode();
  let suffix='';
  if(ep){
    if(boardEpisodeFinalized(ep))suffix=' · 本集已定稿，只读';
    else if(boardEpisodeHasDraft(ep))suffix=' · 可编辑';
    else if(!rows.length)suffix=' · 本集尚未编写';
  }else if(draft.length && boardStoredDraft().length===0 && (state?.shots||[]).length){
    suffix=' · 已定稿，只读（续写请选整集）';
  }else if(boardStoredDraft().length){
    const locked=[...new Set(draft.filter(boardRowFinalized).map(boardEpisodeOf))];
    if(locked.length)suffix=' · 第 '+locked.join('/')+' 集只读';
  }
  el.textContent=source.length?(source.length+' 镜 · 约 '+secs+' 秒'+suffix):(ep?'本集尚未编写':'尚未编写');
}

function renderBoardSceneFilter(){
  const sel=$('#boardScene');
  if(!sel)return;
  const draft=boardDraft();
  const scenes=boardScenes(draft);
  const prev=boardState.scene;
  sel.innerHTML='<option value="">全部场次</option>';
  const episodes=Number(stateConfig().episodes||1);
  if(episodes>1){
    for(let ep=1;ep<=episodes;ep++){
      const opt=document.createElement('option');
      opt.value=ep+':0';
      opt.textContent='第'+ep+' 集（整集）';
      sel.appendChild(opt);
    }
  }
  for(const key of scenes){
    if(episodes>1&&key.endsWith(':0'))continue;
    const [ep,sc]=key.split(':');
    const opt=document.createElement('option');
    opt.value=key;
    opt.textContent=sc==='0'?('第'+ep+'集'):('第'+ep+'集 · 场次'+sc);
    sel.appendChild(opt);
  }
  if(prev&&[...sel.options].some(o=>o.value===prev))sel.value=prev;
  else{boardState.scene='';sel.value='';}
}

function renderBoardList(){
  const list=$('#boardList');
  if(!list)return;
  const rows=boardFiltered();
  list.replaceChildren();
  let lastGroup='';
  rows.forEach((row,index)=>{
    const group='第'+boardEpisodeOf(row)+'集'+(row.scene?(' · 场次'+row.scene):'');
    if(group!==lastGroup){
      const head=node('div');head.className='board-group';head.textContent=group;
      list.appendChild(head);lastGroup=group;
    }
    const locked=boardRowFinalized(row);
    const btn=node('button');
    btn.type='button';btn.className='board-item'+(row.id===boardState.selectedId?' on':'')+(locked?' locked':'');
    btn.innerHTML='<b>'+escapeHtml(row.name||('镜头'+(index+1)))+'</b>'
      +'<span>'+(Number(row.seconds)||0)+'s · '+escapeHtml(boardNeedsText(row.asset_needs).slice(0,28))+(locked?' · 只读':'')+'</span>';
    btn.onclick=()=>{boardState.selectedId=row.id;renderBoard();};
    list.appendChild(btn);
  });
}

function escapeHtml(value){
  return String(value||'').replace(/[&<>"']/g,ch=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
}

function selectedBoardRow(){
  return boardDraft().find(row=>row.id===boardState.selectedId)||null;
}

function renderBoardNeedsEditor(needs){
  const box=$('#boardNeeds');
  if(!box)return;
  box.replaceChildren();
  const ro=boardRowFinalized(selectedBoardRow());
  (needs||[]).forEach((need,index)=>{
    const row=node('div');row.className='board-need';
    const group=node('select');
    for(const g of ['角色','场景','道具']){
      const opt=document.createElement('option');opt.value=g;opt.textContent=g;if(need.group===g)opt.selected=true;group.appendChild(opt);
    }
    const name=node('input');name.type='text';name.placeholder='名称';name.value=need.name||'';
    const variant=node('input');variant.type='text';variant.placeholder='变体（可选）';variant.value=need.variant||'';
    const del=node('button');del.type='button';del.className='btn';del.textContent='删';
    del.disabled=ro;
    del.onclick=()=>{
      if(boardRowFinalized(selectedBoardRow()))return;
      const cur=selectedBoardRow();if(!cur)return;
      cur.asset_needs=(cur.asset_needs||[]).filter((_,i)=>i!==index);
      renderBoardNeedsEditor(cur.asset_needs);
    };
    group.disabled=ro;name.readOnly=ro;variant.readOnly=ro;
    group.onchange=()=>{need.group=group.value};
    name.oninput=()=>{need.name=name.value};
    variant.oninput=()=>{need.variant=variant.value};
    row.append(group,name,variant,del);
    box.appendChild(row);
  });
}

function fillBoardEditor(row){
  const empty=$('#boardEditorEmpty'), form=$('#boardEditorForm');
  if(!row){
    if(empty)empty.hidden=false;
    if(form)form.hidden=true;
    return;
  }
  if(empty)empty.hidden=true;
  if(form)form.hidden=false;
  $('#boardName').value=row.name||'';
  $('#boardEpisode').value=row.episode||1;
  $('#boardSceneNo').value=row.scene||'';
  $('#boardSeconds').value=row.seconds||5;
  $('#boardPrompt').value=row.prompt||'';
  $('#boardDialogue').value=boardDialogueText(row.dialogue);
  renderBoardNeedsEditor(row.asset_needs||[]);
  syncBoardReadonly();
}

function syncBoardReadonly(){
  const row=selectedBoardRow();
  const ro=boardRowFinalized(row);
  const canEdit=boardCanEdit();
  for(const id of ['boardName','boardEpisode','boardSceneNo','boardSeconds','boardPrompt','boardDialogue']){
    const el=$('#'+id);if(el)el.readOnly=ro;
  }
  for(const id of ['boardSave','boardDelete','boardAddNeed']){
    const el=$('#'+id);if(el){el.disabled=ro;el.title=ro?'本集文本分镜已定稿，只读':''}
  }
  const add=$('#boardAdd');
  if(add){
    add.disabled=!canEdit;
    add.title=canEdit?'':'请先选择尚未定稿的「第 N 集（整集）」再新增';
  }
  document.querySelectorAll('#boardNeeds button,#boardNeeds input,#boardNeeds select').forEach(el=>{el.disabled=ro});
}

function renderBoard(){
  if(!$('#v-board'))return;
  syncFlowSteps();
  const draft=boardDraft();
  const rows=boardFiltered();
  const empty=$('#boardEmpty'), body=$('#boardBody');
  renderBoardStats();
  renderBoardSceneFilter();
  const ep=boardFilterEpisode();
  const episodeEmpty=Boolean(ep)&&!rows.length;
  if(!draft.length || episodeEmpty){
    if(empty)empty.hidden=false;
    if(body)body.hidden=true;
    const writeEmpty=$('#boardWriteEmpty');
    if(writeEmpty){
      const locked=ep?boardEpisodeFinalized(ep):boardFinalized();
      writeEmpty.disabled=locked||state?.status==='running';
      writeEmpty.textContent=ep?('编写第 '+ep+' 集分镜脚本'):'编写分镜脚本';
      writeEmpty.title=locked?(ep?'本集已定稿，只读':'文本分镜已定稿，请选择新剧集续写'):'';
    }
    return;
  }
  if(empty)empty.hidden=true;
  if(body)body.hidden=false;
  if(!boardState.selectedId||!rows.some(r=>r.id===boardState.selectedId)){
    boardState.selectedId=rows[0]?.id||draft[0].id;
  }
  renderBoardList();
  fillBoardEditor(selectedBoardRow());
}

async function saveBoardDraft(draft){
  busy=true;
  try{
    // 只持久化未定稿行；已定稿镜头留在 shots，不写回 storyboard_draft。
    const payload=boardEditableDraft(draft);
    // 若当前筛选某一集，保留其他集仍在草稿里的行。
    const ep=boardFilterEpisode();
    let next=payload;
    if(ep){
      const others=boardStoredDraft().filter(row=>boardEpisodeOf(row)!==ep);
      next=boardSortRows([...others, ...payload.filter(row=>boardEpisodeOf(row)===ep)]);
    }
    state=await api('save-storyboard-draft',{draft:next});
    render();
    notice('文本分镜已保存');
  }catch(error){notice(error.message)}
  finally{busy=false}
}

function collectBoardEditor(){
  const row=selectedBoardRow();
  if(!row||boardRowFinalized(row))return null;
  row.name=$('#boardName').value.trim()||row.name;
  row.episode=Math.max(1,Number($('#boardEpisode').value)||1);
  const sceneRaw=$('#boardSceneNo').value.trim();
  if(sceneRaw)row.scene=Math.max(1,Number(sceneRaw)||1); else delete row.scene;
  row.seconds=Math.max(4,Math.min(30,Number($('#boardSeconds').value)||5));
  row.prompt=$('#boardPrompt').value.trim();
  row.dialogue=parseBoardDialogue($('#boardDialogue').value);
  row.asset_needs=(row.asset_needs||[]).filter(n=>String(n.name||'').trim()).map(n=>({
    name:String(n.name).trim().slice(0,60),
    group:['角色','场景','道具'].includes(n.group)?n.group:'角色',
    variant:String(n.variant||'').trim().slice(0,40),
  }));
  return boardDraft();
}

function boardAddEpisode(){
  const filtered=boardFilterEpisode();
  if(filtered)return filtered;
  const episodes=Number(stateConfig().episodes||1);
  for(let ep=1;ep<=episodes;ep++){
    if(!boardEpisodeFinalized(ep))return ep;
  }
  return 1;
}

function wireBoardPage(){
  $('#boardScene')?.addEventListener('change',e=>{boardState.scene=e.target.value;renderBoard()});
  $('#boardWrite')?.addEventListener('click',()=>{
    runPageStage('extract-shots');
  });
  $('#boardWriteEmpty')?.addEventListener('click',()=>runPageStage('extract-shots'));
  $('#boardAddNeed')?.addEventListener('click',()=>{
    const row=selectedBoardRow();if(!row||boardRowFinalized(row))return;
    row.asset_needs=row.asset_needs||[];
    row.asset_needs.push({name:'',group:'角色',variant:''});
    renderBoardNeedsEditor(row.asset_needs);
  });
  $('#boardSave')?.addEventListener('click',async()=>{
    if(boardRowFinalized(selectedBoardRow()))return;
    const draft=collectBoardEditor();
    if(!draft)return;
    await saveBoardDraft(draft);
  });
  $('#boardAdd')?.addEventListener('click',async()=>{
    if(!boardCanEdit())return;
    const ep=boardAddEpisode();
    if(boardEpisodeFinalized(ep)){
      notice('本集已定稿，请选择尚未定稿的剧集');
      return;
    }
    const draft=boardEditableDraft();
    const id='draft_'+Math.random().toString(16).slice(2,10);
    draft.push({id,episode:ep,name:'新镜头',prompt:'',seconds:5,refs:[],asset_needs:[],dialogue:[],status:'queued',kind:'drama'});
    boardState.selectedId=id;
    if(!boardState.scene && Number(stateConfig().episodes||1)>1){
      boardState.scene=ep+':0';
    }
    await saveBoardDraft(draft);
  });
  $('#boardDelete')?.addEventListener('click',async()=>{
    const row=selectedBoardRow();if(!row||boardRowFinalized(row))return;
    if(!confirm('删除镜头「'+(row.name||'')+'」？'))return;
    const draft=boardEditableDraft().filter(item=>item.id!==row.id);
    boardState.selectedId=draft[0]?.id||'';
    await saveBoardDraft(draft);
  });
}
