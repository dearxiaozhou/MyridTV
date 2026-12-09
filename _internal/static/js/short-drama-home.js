function openShortDramaProject(id='',step=''){
  const params=new URLSearchParams();
  params.set('v','0.23.37');
  if(id)params.set('id',id);
  if(step)params.set('step',step);
  const query=params.toString(),url='/static/short-drama.html'+(query?'?'+query:'');
  if(window.parent!==window)window.parent.postMessage({type:'open-page',page:'short-drama',url},location.origin);
  else location.href=url;
}

function startProjectLibrary(){
  const library=document.querySelector('.project-library');
  const list=$('#projectCards'),search=$('#projectSearch');
  const filters=library.querySelectorAll('[data-project-filter]');
  const stages={script:'剧本',board:'文本分镜',asset:'资产',shot:'分镜',film:'短片'};
  let projects=[],filter='all',loading=false,error='',signature='';
  library.hidden=false;
  function message(text){
    const p=node('p');p.className='project-empty';p.textContent=text;list.replaceChildren(p);
  }
  function progress(project){
    const stage=stages[project.stage]||'剧本';
    if(project.status==='running')return stage+' · 执行中';
    if(project.status==='failed'){
      if(project.failed_shots)return stage+' · '+project.failed_shots+' 镜失败';
      return stage+' · 待处理';
    }
    if(project.exports)return '短片 · 已导出 '+project.exports+' 集';
    if(project.missing_assets)return '资产 · '+project.missing_assets+' 张缺图';
    if(project.shots)return '分镜 · '+project.finished_shots+'/'+project.shots+' 镜已生成';
    if(project.assets)return '资产 · '+project.assets+' 项';
    return '剧本 · 草稿';
  }
  function render(){
    const query=search.value.trim().toLowerCase();
    const visible=projects.filter(project=>project.title.toLowerCase().includes(query)&&(
      filter==='all'||filter==='running'&&project.status==='running'||
      filter==='attention'&&project.status!=='running'&&(project.status==='failed'||project.missing_assets>0)||
      filter==='exported'&&project.exports>0));
    if(!visible.length){
      message(error||(!projects.length?'还没有短剧项目。可以从上方输入剧本或想法。':'没有符合条件的项目'));
      return;
    }
    list.replaceChildren(...visible.map(project=>{
      const card=node('article');card.className='project-entry';
      const open=node('a');open.className='project-open';
      open.href='/static/short-drama.html?'+new URLSearchParams({v:'0.23.37',id:project.id});
      open.onclick=event=>{if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();openShortDramaProject(project.id)}};
      const cover=node('div');cover.className='project-cover';
      const fallback=()=>{cover.textContent=Array.from(project.title.trim()).slice(0,2).join('')||'短剧'};
      if(project.cover){
        const img=node('img');img.src=project.cover;img.alt='';img.loading='lazy';img.onerror=fallback;
        cover.appendChild(img);
      }else fallback();
      const copy=node('div');copy.className='project-copy';
      const name=node('strong');name.textContent=name.title=project.title;
      const status=node('span');status.className='project-progress';status.dataset.status=project.status;status.textContent=progress(project);status.dataset.complete=project.status!=='failed'&&project.status!=='running'&&(project.exports>0||project.status==='done'||(project.shots>0&&project.shots===project.finished_shots));
      copy.append(name,status);open.append(cover,copy);
      const actions=node('div');actions.className='project-actions';
      const date=node('time');date.className='project-date';
      if(project.updated_at){
        const time=new Date(project.updated_at);
        date.dateTime=time.toISOString();date.textContent=time.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
      }
      const canvas=node('button');canvas.type='button';canvas.className='btn';canvas.textContent='Story 画布';
      canvas.onclick=()=>{
        const url='/static/smart-canvas.html?id='+encodeURIComponent(project.id);
        if(window.parent!==window)window.parent.postMessage({type:'open-page',page:'smart-canvas',url},location.origin);
        else location.href=url;
      };
      const remove=node('button');remove.type='button';remove.className='btn project-remove';remove.textContent='删除';
      remove.setAttribute('aria-label','删除项目 '+project.title);
      remove.onclick=async()=>{
        if(!confirm('将「'+project.title+'」和对应的 Story 画布移到回收站？'))return;
        remove.disabled=true;
        try{
          try{
            await api('delete-project',{id:project.id});
          }catch(err){
            if(err.message!=='未知的短剧操作')throw err;
            const current=await api('read',{id:project.id});
            if(['running','paused'].includes(current.status))
              throw Error('请重启研发版，再删除运行中或暂停的项目');
            await request('/api/canvases/'+encodeURIComponent(project.id),{method:'DELETE'});
          }
          projects=projects.filter(item=>item.id!==project.id);
          signature='';
          render();
        }catch(err){alert(err.message)}
        finally{remove.disabled=false}
      };
      actions.append(date,canvas,remove);card.append(open,actions);return card;
    }));
  }
  async function load(){
    if(loading||cid)return;
    loading=true;
    try{
      const response=await api('list-projects');
      const next=JSON.stringify(response.projects);
      if(signature!==next||error){
        signature=next;projects=response.projects;error='';render();
      }
    }catch(err){if(!projects.length){error='无法读取短剧项目：'+err.message;render()}}
    finally{loading=false}
  }
  search.oninput=render;
  filters.forEach(button=>button.onclick=()=>{
    filter=button.dataset.projectFilter;
    filters.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    render();
  });
  message('正在读取项目…');
  load();
  window.addEventListener('focus',load);
  const timer=setInterval(()=>{
    if(cid){clearInterval(timer);return}
    if(document.visibilityState==='visible')load();
  },10000);
}
