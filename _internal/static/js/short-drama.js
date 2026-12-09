(() => {
    const $ = id => document.getElementById(id);
    const cid = new URLSearchParams(location.search).get('id');
    const labels = {idle:'未开始',running:'生成中',review:'等待确认分镜',paused:'已暂停',failed:'待处理',done:'已完成',queued:'待生成'};
    const stages = [['plan','剧本与分镜'],['assets','角色、场景与道具'],['shots','镜头生成'],['export','成片合成']];
    const types = [['all','全部素材'],['角色','人物'],['场景','场景'],['道具','道具'],['未分类','画布未分类']];
    let state, providers = [], models = {}, view = 'production', category = 'all', page = 1, busy = false, reading = false, formTouched = false;
    let inspectorState;
    const pageSize = 24;
    const request = async (url, options) => {
        const response = await fetch(url, options);
        const result = await response.json();
        if (!response.ok || result.ok === false) throw Error(result.error || result.detail || result.message || '请求失败');
        return result;
    };
    const api = (action, values = {}) => request('/api/short-drama', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({id:cid,action,...values})
    });

    function notice(message = '') {}
    function node(tag, text, className) {
        const item = document.createElement(tag);
        if (text) item.textContent = text;
        if (className) item.className = className;
        return item;
    }
    function openCanvas(focus = '') {
        const url = '/static/smart-canvas.html?id=' + encodeURIComponent(cid) +
            (focus ? '&focus_node=' + encodeURIComponent(focus) : '');
        if (window.parent !== window) window.parent.postMessage({type:'open-page',page:'smart-canvas',url}, location.origin);
        else location.href = url;
    }
    function selectView(next) {
        view = next;
        closeInspector();
        $('production').hidden = next !== 'production';
        $('assets').hidden = next !== 'assets';
        document.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed',button.dataset.view === next));
        if (state) render();
    }
    function openInspector(title, fill) {
        $('inspectTitle').textContent = title;
        $('inspectBody').replaceChildren();
        fill($('inspectBody'));
        $('inspector').hidden = false;
        $('inspectTitle').focus({preventScroll:true});
        if (matchMedia('(max-width:760px)').matches) $('inspector').scrollIntoView({block:'nearest'});
    }
    function closeInspector() {
        inspectorState = null;
        $('inspector').hidden = true;
    }
    function option(select, value, label) { select.add(new Option(label, value)); }
    function modelSelector(body, title, kind, field) {
        const label = node('label',title);
        const select = node('select');
        const available = providers.flatMap(provider => (provider[field] || []).map(model => ({provider:provider.id,model,label:(provider.name || provider.id) + ' · ' + model})));
        option(select,'','请选择已配置的模型');
        available.forEach((model,i) => option(select,String(i),model.label));
        const chosen = available.findIndex(model => model.provider === models[kind]?.provider && model.model === models[kind]?.model);
        if (chosen >= 0) select.value = String(chosen);
        select.addEventListener('change', () => { formTouched = true; models[kind] = select.value === '' ? null : available[Number(select.value)]; });
        label.append(select);
        body.append(label);
    }
    function openModels() {
        inspectorState = {kind:'models'};
        openInspector('生成设置', body => {
            body.append(node('p','复用画布「API 配置」中的服务商和模型。'));
            modelSelector(body,'剧本模型','text','chat_models');
            modelSelector(body,'生图模型','image','image_models');
            modelSelector(body,'生视频模型','video','video_models');
        });
    }
    function renderForm() {
        const locked = state.status !== 'idle';
        // 所有设置都不再锁定：人工选择优先，提交时随 start/resume 一并生效
        for (const id of ['story','episodes','seconds','ratio','style','review']) {
            $(id).disabled = false;
            $(id).oninput = () => { formTouched = true; };
        }
        if (state.config.story && !formTouched) {
            for (const name of ['story','episodes','seconds','ratio','style']) $(name).value = state.config[name];
            $('review').checked = state.config.review;
            models = state.config;
        }
        const button = $('submit');
        button.textContent = {idle:'开始生成',running:'暂停生成',review:'确认并继续',paused:'继续生成',failed:'重试并继续',done:'已完成'}[state.status];
        button.disabled = busy || state.status === 'done';
        $('status').textContent = labels[state.status] + (state.error ? ' · ' + state.error : '');
        const active = stages.findIndex(([key]) => key === state.stage);
        $('stages').replaceChildren(...stages.map(([key,label],i) => {
            const done = state.status === 'done' || i < active;
            const item = node('li',(done ? '✓ ' : '') + label);
            if (i === active && !done && locked) item.setAttribute('aria-current','step');
            if (key === 'assets' || key === 'shots') {
                const rows = state[key];
                if (rows.length) item.append(node('small',' · ' + rows.filter(row => row.status === 'done').length + ' / ' + rows.length));
            }
            return item;
        }));
    }
    function imageItem(row) {
        const associated = state.nodes.find(n => n.id === row.node);
        return associated?.images?.find(item => item.url);
    }
    function appendPreview(parent, item, playable = false) {
        if (!item?.url) { parent.append(node('span','待生成','thumb')); return; }
        const video = item.kind === 'video';
        if (video && !playable) {
            const preview = node('span','▶ 视频','thumb');
            parent.append(preview);
            return;
        }
        const element = node(video ? 'video' : 'img');
        if (video) { element.controls = true; element.preload = 'metadata'; }
        else { element.alt = ''; element.loading = 'lazy'; }
        element.src = item.url;
        parent.append(element);
    }
    function card(row, subtitle, kind) {
        const button = node('button',null,'card');
        button.type = 'button';
        appendPreview(button,imageItem(row));
        button.append(node('strong',row.name),node('small',subtitle));
        button.addEventListener('click', () => showDetails(row,kind));
        return button;
    }
    function showDetails(row, kind) {
        inspectorState = {kind,id:row.id};
        openInspector(row.name, body => {
            appendPreview(body,imageItem(row),true);
            if (kind === 'shot') {
                const label = node('label','镜头提示词');
                const prompt = node('textarea');
                prompt.value = row.prompt;
                label.append(prompt);
                body.append(label);
                if (row.error || row.stale) body.append(node('p',row.error || '参考素材已有新版。'));
                if (['done','failed'].includes(row.status)) {
                    const retry = node('button','用当前画布素材重做','primary');
                    retry.disabled = state.status === 'running';
                    retry.addEventListener('click',async () => {
                        retry.disabled = true;
                        notice();
                        try { state = await api('retry-shot',{shot:row.id,prompt:prompt.value}); render(); closeInspector(); }
                        catch (error) { notice(error.message); retry.disabled = false; }
                    });
                    body.append(retry);
                }
            } else {
                body.append(node('p',row.group + ' · ' + (row.usage.length ? '使用于 ' + row.usage.map(n => '第 ' + n + ' 集').join('、') : '项目通用')));
            }
            if (row.node) {
                const link = node('button','在画布中定位 ↗');
                link.addEventListener('click',() => openCanvas(row.node));
                body.append(link);
            }
        });
    }
    function episodes(select, count, hasAll) {
        if (Number(select.dataset.count) === count) return;
        const current = select.value;
        select.replaceChildren();
        if (hasAll) {
            option(select,'all','全部剧集');
            option(select,'shared','跨集复用');
            option(select,'general','项目通用');
        }
        for (let i=1;i<=count;i++) option(select,String(i),'第 '+i+' 集');
        if (Array.from(select.options).some(o => o.value === current)) select.value = current;
        select.dataset.count = count;
    }
    function renderShots() {
        episodes($('shotEpisode'),state.config.episodes || 1,false);
        const shots = state.shots.filter(row => row.episode === Number($('shotEpisode').value));
        $('shots').replaceChildren(...(shots.length ? shots.map((row,i) =>
            card(row,String(i+1).padStart(2,'0') + ' · ' + row.seconds + ' 秒 · ' + (row.stale ? '参考素材已更新' : labels[row.status] || ''),'shot')
        ) : [node('div','生成分镜后会显示在这里','empty')]));
        $('exports').replaceChildren(...Object.entries(state.exports).map(([ep,url]) => {
            const link = node('a','下载第 '+ep+' 集 MP4');
            link.href=url;link.download='';
            return link;
        }));
    }
    function allAssets() {
        const linked = new Set([...state.assets,...state.shots].map(row => row.node));
        const native = state.nodes.filter(n => !linked.has(n.id) && n.outputKind !== 'video' &&
            n.images?.some(img => img.kind !== 'video' && img.kind !== 'audio' && img.url));
        return [...state.assets,...native.map(n => ({id:n.id,node:n.id,name:n.title || '画布素材',group:'未分类',source:'canvas',usage:[],status:'done'}))];
    }
    function renderAssets() {
        episodes($('assetEpisode'), state.config.episodes || 1,true);
        const ep = $('assetEpisode').value;
        const source = $('source').value;
        const search = $('search').value.trim().toLocaleLowerCase();
        const assets = allAssets().filter(row =>
            (source === 'all' || source === row.source) && (!search || row.name.toLocaleLowerCase().includes(search)) &&
            (ep === 'all' || (ep === 'shared' ? row.usage.length > 1 : ep === 'general' ? row.usage.length === 0 : row.usage.includes(Number(ep)))));
        $('categories').replaceChildren(...types.map(([key,label]) => {
            const button = node('button',label);
            button.setAttribute('aria-pressed',key === category);
            button.append(node('small',String(key === 'all' ? assets.length : assets.filter(row => row.group === key).length)));
            button.addEventListener('click', () => { category=key;page=1;renderAssets(); });
            return button;
        }));
        const filtered = assets.filter(row => category === 'all' || category === row.group);
        const maxPage = Math.max(1, Math.ceil(filtered.length/pageSize));
        page = Math.min(page,maxPage);
        const cards = filtered.slice((page-1)*pageSize,page*pageSize).map(row =>
            card(row,row.group + ' · ' + ({uploaded:'上传',generated:'自动生成',canvas:'画布素材'}[row.source]) +
                (row.usage.length > 1 ? ' · 跨集复用' : ''),'asset'));
        $('assetCards').replaceChildren(...(cards.length ? cards : [node('div','没有符合条件的素材，可上传素材或从画布添加图片。','empty')]));
        $('assetCount').textContent = '共 ' + filtered.length + ' 项';
        $('page').textContent = page + ' / ' + maxPage;
        $('prev').disabled=page <= 1;
        $('next').disabled=page >= maxPage;
    }
    function render() {
        $('title').textContent=state.title;
        document.title=state.title+' · 自动短剧';
        document.querySelector('[data-view=assets]').textContent='项目素材 '+allAssets().length;
        renderForm();
        if (view === 'assets') renderAssets();
        else renderShots();
    }
    function openUpload() {
        inspectorState={kind:'upload'};
        openInspector('上传参考素材',body => {
            const form=node('form');
            const label=node('label','分类');
            const group=node('select');
            types.slice(1,-1).forEach(([key,title]) => option(group,key,title));
            label.append(group);
            const fileLabel=node('label','选择本地图片');
            const file=node('input');
            file.type='file';file.accept='image/*';file.multiple=true;file.required=true;
            fileLabel.append(file);
            const add=node('button','添加到当前画布','primary');
            add.type='submit';
            form.append(label,fileLabel,node('p','图片会出现在同名画布与项目素材中。'),add);
            form.addEventListener('submit',async event => {
                event.preventDefault();
                const payload = new FormData();
                for (const image of file.files) payload.append('files',image);
                add.disabled=true;
                try {
                    const uploaded = await request('/api/ai/upload?scope=canvas&canvas_id='+encodeURIComponent(cid),{method:'POST',body:payload});
                    for (const item of uploaded.files) state = await api('upload',{url:item.url,name:item.original_name || item.name,group:group.value});
                    category='all';page=1;$('search').value='';$('assetEpisode').value='all';$('source').value='all';
                    selectView('assets');
                    notice();
                } catch (error) { notice(error.message); }
                finally { add.disabled=false; }
            });
            body.append(form);
        });
    }
    async function submit(event) {
        event.preventDefault();
        if (busy || !state) return;
        busy=true;renderForm();notice();
        try {
            const action=state.status==='idle'?'start':state.status==='running'?'pause':'resume';
            if (action==='start' && ['text','image','video'].some(kind => !models[kind])) {
                openModels();
                throw Error('请先选择画布已配置的剧本、生图与生视频模型。');
            }
            const config={...models,story:$('story').value,episodes:$('episodes').value,seconds:$('seconds').value,
                ratio:$('ratio').value,style:$('style').value,review:$('review').checked};
            state=await api(action,{config});
            closeInspector();
        } catch (error) { notice(error.message); }
        finally { busy=false;render(); }
    }
    async function refresh() {
        if (busy || reading) return;
        reading=true;
        try {
            const next=await api('read');
            if (JSON.stringify(state) !== JSON.stringify(next)) {
                state=next;render();
                if (inspectorState && ['asset','shot'].includes(inspectorState.kind)) {
                    const {kind,id}=inspectorState;
                    const row=(kind==='asset'?allAssets():state.shots).find(item => item.id===id);
                    if (row) showDetails(row,kind);
                }
            }
        } catch (error) { if (!state) notice(error.message); }
        finally { reading=false; }
    }
    if (!cid) { notice('从画布列表新建或打开一个自动短剧项目。'); return; }
    $('canvas').addEventListener('click',() => openCanvas());
    $('models').addEventListener('click',() => state && openModels());
    $('close').addEventListener('click',closeInspector);
    $('upload').addEventListener('click',openUpload);
    $('projectForm').addEventListener('submit',submit);
    $('shotEpisode').addEventListener('change',renderShots);
    ['search','assetEpisode','source'].forEach(id => $(id).addEventListener(id==='search'?'input':'change',() => {page=1;renderAssets();}));
    $('prev').addEventListener('click',() => {page--;renderAssets();});
    $('next').addEventListener('click',() => {page++;renderAssets();});
    document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click',() => selectView(button.dataset.view)));
    document.addEventListener('keydown',event => {if(event.key==='Escape') closeInspector();});
    api('models').then(data => {providers=data.providers.filter(p => p.enabled !== false);}).catch(error => notice(error.message));
    refresh();
    setInterval(() => {if(document.visibilityState==='visible') refresh();},2000);
    window.addEventListener('focus',refresh);
})();
