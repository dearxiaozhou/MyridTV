let filmEpisode=1;
let filmSelection='';
let filmStripKey='';
let filmReviewHistory=false;
let filmDragId="";
const filmDurations=new Map();

function filmVideoSource(node){
  return (node?.images||[]).find(item=>item.url&&(item.kind==='video'||
    item.type==='video'||/\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(item.url)))?.url||'';
}

function episodeFilmShots(){
  const nodes=new Map((state?.nodes||[]).map(item=>[item.id,item]));
  let time=0;
  const rows=filmReviewHistory?state?.shot_history:state?.shots;
  const episodeRows=(rows||[]).filter(shot=>Number(shot.episode)===filmEpisode);
  if(!filmReviewHistory){
    const rank=new Map((state?.film_order?.[String(filmEpisode)]||[]).map((id,index)=>[id,index]));
    episodeRows.sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity));
  }
  return episodeRows.map((shot,index)=>{
    const src=shot.media_url||filmVideoSource(nodes.get(shot.node));
    const actual=filmDurations.get(src);
    const duration=actual??(Number(shot.seconds)||0);
    const result={...shot,index:index+1,time,src,actual,duration};
    time+=duration;
    return result;
  });
}

function chooseFilmEpisode(value){
  filmEpisode=value;
  filmSelection='';filmReviewHistory=false;
  renderFilm();
}

function selectFilmMedia(id){
  filmSelection=id;
  renderFilm();
}

function moveFilmClip(direction){
  const playable=episodeFilmShots().filter(shot=>shot.src);
  const index=playable.findIndex(shot=>shot.id===filmSelection);
  const target=playable[index<0?(direction<0?playable.length-1:0):index+direction];
  if(target)selectFilmMedia(target.id);
}

function filmTime(seconds){
  return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(Math.floor(seconds%60)).padStart(2,'0');
}

function clearFilmDrag(){
  filmDragId='';
  $('#filmStrip').querySelectorAll('.film-dragging,.film-drop-before,.film-drop-after').forEach(clip=>
    clip.classList.remove('film-dragging','film-drop-before','film-drop-after'));
}
function filmDropAfter(event, clip){
  const bounds=clip.getBoundingClientRect();
  return event.clientX>bounds.left+bounds.width/2;
}
async function dropFilmClip(event, clip){
  if(!filmDragId)return;
  event.preventDefault();
  const source=filmDragId,target=clip.dataset.clip,after=filmDropAfter(event,clip);
  clearFilmDrag();
  if(busy||state.status==='running'||source===target)return;
  const order=episodeFilmShots().map(shot=>shot.id).filter(id=>id!==source);
  const index=order.indexOf(target);
  if(index<0)return;
  order.splice(index+Number(after),0,source);
  busy=true;
  try{state=await api('reorder-film',{episode:filmEpisode,order});renderFilm()}
  catch(error){const panel=$('#filmBlockers');panel.hidden=false;panel.textContent=error.message}
  finally{busy=false}
}
function renderFilm(){
  if(!state||cur!=='film')return;
  const allShots=state.shots||[];
  const episodeCount=Math.max(1,Number(stateConfig().episodes)||0,
    ...allShots.map(shot=>Number(shot.episode)||0),...Object.keys(state.exports||{}).map(Number));
  if(filmEpisode>episodeCount)filmEpisode=1;
  const episode=$('#filmEpisode');
  if(episode.options.length!==episodeCount){
    episode.replaceChildren(...Array.from({length:episodeCount},(_,i)=>new Option('第 '+(i+1)+' 集',String(i+1))));
  }
  episode.value=String(filmEpisode);
  const shots=episodeFilmShots();
  const playable=shots.filter(shot=>shot.src);
  const exported=filmReviewHistory?'':state.exports?.[String(filmEpisode)]||'';
  const history=$('#filmHistory');
  history.hidden=!(state.shot_history||[]).some(row=>Number(row.episode)===filmEpisode);
  history.textContent=filmReviewHistory?'返回当前镜头':'历史镜头';
  if(filmSelection==='episode'&&!exported)filmSelection='';
  if(filmSelection&&filmSelection!=='episode'&&!playable.some(shot=>shot.id===filmSelection))filmSelection='';
  if(!filmSelection)filmSelection=exported?'episode':playable[0]?.id||'';
  const current=playable.find(shot=>shot.id===filmSelection);
  const src=filmSelection==='episode'?exported:current?.src||'';
  const player=$('#filmVideo');
  if(src&&player.getAttribute('src')!==src)player.src=src;
  if(!src&&player.hasAttribute('src')){player.removeAttribute('src');player.load()}
  player.onloadedmetadata=()=>updateFilmDuration(src,player.duration);
  if(src&&player.readyState>=1)updateFilmDuration(src,player.duration);
  player.hidden=!src;
  $('#filmEmpty').hidden=Boolean(src);
  $('#filmNow').textContent=current?'镜头 '+filmEpisode+'-'+current.index+' · '+current.name:'第 '+filmEpisode+' 集';
  $('#filmNowKind').dataset.complete=Boolean(filmSelection==='episode'&&exported);
  $('#filmNowKind').textContent=filmSelection==='episode'?'整集成片':current?'镜头预览':'待生成';
  $('#filmProgress').textContent=playable.length+' / '+shots.length+' 镜可播放';
  const blockers=state.assembly_blockers||[],panel=$('#filmBlockers');
  panel.hidden=!blockers.length;
  panel.textContent=blockers.length?'合成前需处理 '+blockers.length+' 镜 · '+blockers.slice(0,5).map(item=>item.name+'（'+item.reason+'）').join('、')+(blockers.length>5?'…':'')+'。':'';
  $('#filmEpisodePreview').hidden=!exported||filmSelection==='episode';
  const download=$('#filmDownload');
  download.hidden=!src;
  if(src)download.href=src;
  else download.removeAttribute('href');
  download.textContent=filmSelection==='episode'?'下载本集成片':'下载当前镜头';
  const index=playable.findIndex(shot=>shot.id===filmSelection);
  $('#filmPrev').disabled=!playable.length||index===0;
  $('#filmNext').disabled=!playable.length||index===playable.length-1;
  const strip=$('#filmStrip');
  const reorderable=!filmReviewHistory&&state.status!=='running';
  const key=JSON.stringify([reorderable,shots.map(({id,name,src,seconds,status,stale,needs_regeneration})=>[id,name,src,seconds,status,stale,needs_regeneration])]);
  if(filmStripKey!==key){
    filmStripKey=key;
    const scroll=strip.scrollLeft;
    strip.replaceChildren(...shots.map(shot=>{
      const button=node('button');button.type='button';button.className='film-clip';
      button.dataset.clip=shot.id;
      button.dataset.complete=Boolean(shot.src&&shot.status==='done'&&!shot.stale&&!shot.needs_regeneration);
      button.draggable=reorderable;
      button.setAttribute('aria-disabled',String(!shot.src));
      if(reorderable){
        button.ondragstart=event=>{
          if(busy){event.preventDefault();return}
          filmDragId=shot.id;
          event.dataTransfer.setData('text/plain',shot.id);
          event.dataTransfer.effectAllowed='move';
          button.classList.add('film-dragging');
        };
        button.ondragover=event=>{
          if(!filmDragId||filmDragId===shot.id)return;
          event.preventDefault();
          event.dataTransfer.dropEffect='move';
          const after=filmDropAfter(event,button);
          button.classList.toggle('film-drop-before',!after);
          button.classList.toggle('film-drop-after',after);
        };
        button.ondragleave=()=>button.classList.remove('film-drop-before','film-drop-after');
        button.ondrop=event=>dropFilmClip(event,button);
        button.ondragend=clearFilmDrag;
      }
      button.setAttribute('aria-label','镜头 '+filmEpisode+'-'+shot.index+' '+shot.name);
      const time=node('time');time.textContent=filmTime(shot.time);
      let thumb;
      if(shot.src){
        thumb=node('video');thumb.src=shot.src+'#t=0.1';thumb.muted=true;thumb.preload='metadata';thumb.setAttribute('aria-hidden','true');
        thumb.onloadedmetadata=()=>updateFilmDuration(shot.src,thumb.duration);
      }else{
        thumb=node('span');thumb.className='film-no-clip';thumb.textContent=shot.src?'可播放':shot.status==='failed'?'生成失败':'待生成';
      }
      const foot=node('span');foot.className='film-clip-foot';
      const name=node('span');name.textContent='镜头 '+filmEpisode+'-'+shot.index;
      const duration=node('small');duration.className='film-duration';duration.textContent=(shot.actual?shot.duration.toFixed(2):shot.duration)+' 秒';
      foot.append(name,duration);
      button.append(time,thumb,foot);
      button.onclick=()=>{if(shot.src)selectFilmMedia(shot.id)};
      return button;
    }));
    strip.scrollLeft=scroll;
  }
  strip.querySelectorAll('.film-clip').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.clip===filmSelection)));
}


function updateFilmDuration(src,duration){
  if(!src||!Number.isFinite(duration)||duration<=0||filmDurations.get(src)===duration)return;
  filmDurations.set(src,duration);
  for(const shot of episodeFilmShots()){
    const item=$('#filmStrip').querySelector('[data-clip="'+CSS.escape(shot.id)+'"]');
    if(!item)continue;
    item.querySelector('time').textContent=filmTime(shot.time);
    item.querySelector('.film-duration').textContent=(shot.actual?shot.duration.toFixed(2):shot.duration)+' 秒';
  }
}
