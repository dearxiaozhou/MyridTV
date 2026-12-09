/* 重新提取分镜 · 生成方式预设弹窗
 * 画面风格/滤镜与画布同一套选择方式：pill 下拉，点开面板选（数据源
 * canvas-style-catalog.js / canvas-filter-presets.js，「我的风格」同一存储键）。
 * 出片模型用原生 select：默认「自动匹配（按文/武戏）」，永远可选，后端兜底校验。
 * 选择打包成 shot_preset：画面风格+滤镜全文合成统一风格词【风格锁定】，
 * 强制出现在每条提示词末尾。
 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PROJECT_STYLE_KEY = '__project';
  const USER_STYLE_KEY = 'smart_canvas_style_presets_v1';   // 与画布「我的风格」同一个键

  let PRESETS = null;           // {durations, modes}
  let pick = null;              // 当前选择
  let open = false;
  let styleTab = 'all';
  let styleQuery = '';
  let openPanelName = null;      // 'visual' | 'filter' | null（当前打开的弹窗）

  const FALLBACK = {
    durations: [
      { key: 'auto', label: '自动规划' },
      { key: '120', label: '2分钟', seconds: 120 },
      { key: '180', label: '3分钟', seconds: 180 },
    ],
    modes: [
      { key: 'standard', label: '标准分镜', max: 15 },
      { key: 'adaptive', label: '自适应分镜', max: 30 },
    ],
  };

  function lastPreset() {
    try { return JSON.parse(localStorage.getItem('sd_shot_preset_v2') || 'null'); }
    catch (e) { return null; }
  }
  function remember(value) {
    try { localStorage.setItem('sd_shot_preset_v2', JSON.stringify(value)); } catch (e) {}
  }

  function canvasStyles() {
    const lib = (typeof CanvasStyleCatalog !== 'undefined' && CanvasStyleCatalog && CanvasStyleCatalog.presets) || [];
    let mine = [];
    try {
      const raw = JSON.parse(localStorage.getItem(USER_STYLE_KEY) || '[]');
      mine = Array.isArray(raw) ? raw.filter((s) => s && s.id && s.name)
        .map((s) => ({ id: s.id, name: s.name, category: 'mine', text: s.text || s.prompt || s.desc || '' })) : [];
    } catch (e) { mine = []; }
    return [...lib, ...mine];
  }
  function canvasFilters() {
    return (typeof CanvasFilterPresets !== 'undefined' && CanvasFilterPresets && CanvasFilterPresets.presets) || [];
  }
  function styleById(id) {
    return canvasStyles().find((s) => s.id === id) || null;
  }
  function filterById(id) {
    return canvasFilters().find((f) => f.id === id) || null;
  }

  function ensurePresets() {
    if (PRESETS) return Promise.resolve(PRESETS);
    return apiAction('shot-presets').then((data) => {
      PRESETS = data && Array.isArray(data.durations) ? data : FALLBACK;
      return PRESETS;
    }).catch(() => { PRESETS = FALLBACK; return PRESETS; });
  }
  function apiAction(action, values) {
    const id = new URLSearchParams(location.search).get('id');
    return fetch('/api/short-drama', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, action, ...(values || {}) }),
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || data?.ok === false) throw Error(data?.detail || data?.error || '请求失败');
      return data;
    });
  }

  function modal() { return $('#mask'); }
  function openDialog() {
    $('#vtabs').style.display = 'none';
    $('#mdOk').style.display = '';
    $('#modalTitle').textContent = '选择分镜生成方式';
    $('#mdOk').disabled = false;
    modal().classList.add('on');
    open = true;
  }
  function closeDialog() {
    if (!open) return;
    modal().classList.remove('on');
    open = false;
    pick = null;
    closePanel();
  }

  function defaults() {
    const saved = lastPreset() || {};
    return {
      visualId: saved.visualId || PROJECT_STYLE_KEY,
      filterId: saved.filterId || 'ft-none',
      duration: saved.duration || 'auto',
      custom: saved.custom || 60,
      mode: saved.mode || 'standard',
      textChoice: models.text ? JSON.stringify([models.text.provider, models.text.model]) : '',
      videoChoice: saved.videoChoice || 'auto',
    };
  }

  function chip(group, key, title, on) {
    return '<button type="button" class="sdp-chip' + (on ? ' on' : '') +
      '" data-group="' + group + '" data-key="' + esc(key) + '">' + esc(title) + '</button>';
  }

  function stylePanelHtml() {
    const cats = [
      { id: 'all', name: '全部' },
      { id: 'live', name: '真人' }, { id: '3d', name: '3D' }, { id: '2d', name: '2D' },
      { id: 'mine', name: '我的风格' },
    ];
    const tabs = cats.map((c) =>
      '<button type="button" class="sdp-tab' + (styleTab === c.id ? ' on' : '') + '" data-style-tab="' + c.id + '">' +
      esc(c.name) + '</button>').join('');
    const chips = [chip('visual', PROJECT_STYLE_KEY, '跟随项目设置', pick.visualId === PROJECT_STYLE_KEY)]
      .concat(canvasStyles().map((s) => chip('visual', s.id, s.name, pick.visualId === s.id)));
    return '<div class="sdp-tabs">' + tabs + '</div>' +
      '<input id="sdpStyleSearch" class="sdp-search" type="search" placeholder="搜索风格" value="' + esc(styleQuery) + '">' +
      '<div class="sdp-scroll" id="sdpStyleScroll"><div class="sdp-chip-grid">' + chips.join('') + '</div></div>';
  }

  function filterPanelHtml() {
    const chips = canvasFilters().map((f) => chip('filter', f.id, f.name, pick.filterId === f.id));
    return '<div class="sdp-chip-grid">' + chips.join('') + '</div>';
  }

  function textSelectHtml() {
    const options = modelOpts('chat_models');
    return '<select id="sdpText" aria-label="剧本模型"><option value="">' +
      (options.length ? '请选择剧本模型' : '没有已启用的剧本模型') + '</option>' +
      options.map(option => {
        const key = JSON.stringify([option.provider, option.model]);
        return '<option value="' + esc(key) + '"' + (pick.textChoice === key ? ' selected' : '') + '>' +
          esc(option.label) + '</option>';
      }).join('') + '</select>';
  }

  function videoSelectHtml() {
    const videoOpts = (typeof modelOpts === 'function') ? modelOpts('video_models') : [];
    let html = '<select id="sdpVideo"><option value="auto"' +
      (pick.videoChoice === 'auto' ? ' selected' : '') + '>自动匹配（按文/武戏）</option>';
    videoOpts.forEach((o) => {
      const key = o.provider + '|' + o.model;
      html += '<option value="' + esc(key) + '"' + (pick.videoChoice === key ? ' selected' : '') + '>' +
        esc(o.label) + '</option>';
    });
    return html + '</select>';
  }

  function overlay() {
    let o = document.getElementById('sdpOverlay');
    if (!o) {
      o = document.createElement('div');
      o.className = 'sdp-overlay';
      o.id = 'sdpOverlay';
      o.innerHTML = '<div class="sdp-overlay-card"><div class="sdp-overlay-h">' +
        '<span class="t" id="sdpOverlayTitle"></span>' +
        '<button type="button" class="sdp-overlay-x" id="sdpOverlayClose" aria-label="关闭">×</button>' +
        '</div><div class="sdp-overlay-b" id="sdpOverlayBody"></div></div>';
      document.body.appendChild(o);
      o.addEventListener('click', (e) => { if (e.target === o) closePanel(); });
      document.getElementById('sdpOverlayClose').onclick = closePanel;
    }
    return o;
  }
  function openPanel(name) {
    const body = overlay().querySelector('#sdpOverlayBody');
    document.getElementById('sdpOverlayTitle').textContent = name === 'visual' ? '选择画面风格' : '选择滤镜';
    body.innerHTML = name === 'visual' ? stylePanelHtml() : filterPanelHtml();
    openPanelName = name;
    bindPanel(name, body);
    overlay().classList.add('on');
    $$('#mbody .sdp-pill').forEach((p) => p.classList.toggle('on', p.dataset.panel === name));
  }
  function closePanel() {
    const o = document.getElementById('sdpOverlay');
    if (o) o.classList.remove('on');
    openPanelName = null;
    $$('#mbody .sdp-pill').forEach((p) => p.classList.remove('on'));
  }
  function togglePanel(name) {
    if (openPanelName === name) closePanel(); else openPanel(name);
  }
  function applyStyleFilter(body) {
    const q = styleQuery.trim().toLocaleLowerCase();
    [...body.querySelectorAll('[data-group="visual"]')].forEach((el) => {
      const id = el.dataset.key;
      const item = id !== PROJECT_STYLE_KEY ? styleById(id) : null;
      const text = item ? (item.name + ' ' + (item.text || '')) : '跟随项目设置';
      const catOk = styleTab === 'all' || id === PROJECT_STYLE_KEY
        || (styleTab === 'mine' ? (item && item.category === 'mine') : (item && item.category === styleTab));
      el.style.display = (catOk && (!q || text.toLocaleLowerCase().includes(q))) ? '' : 'none';
    });
  }
  function bindPanel(name, body) {
    if (name === 'visual') {
      [...body.querySelectorAll('[data-style-tab]')].forEach((b) => {
        b.onclick = () => {
          styleTab = b.dataset.styleTab;
          [...body.querySelectorAll('[data-style-tab]')].forEach((x) => x.classList.toggle('on', x === b));
          applyStyleFilter(body);
        };
      });
      const search = body.querySelector('#sdpStyleSearch');
      if (search) {
        search.onclick = (e) => e.stopPropagation();
        search.oninput = () => { styleQuery = search.value; applyStyleFilter(body); };
      }
      applyStyleFilter(body);
    }
    [...body.querySelectorAll('[data-group="' + name + '"]')].forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        pick[name + 'Id'] = b.dataset.key;
        const pill = $('#mbody .sdp-pill[data-panel="' + name + '"] span');
        if (pill) pill.textContent = pillText(name);
        closePanel();
      };
    });
  }
  function pillText(group) {
    if (group === 'visual') {
      const s = pick.visualId === PROJECT_STYLE_KEY ? null : styleById(pick.visualId);
      return s ? '画面风格·' + s.name : '画面风格';
    }
    const f = filterById(pick.filterId);
    return f && f.text ? '滤镜·' + f.name : '滤镜';
  }

  function render() {
    if (!open || !pick) return;
    const m = $('#mbody');
    if (!m) return;
    closePanel();

    const durations = (PRESETS || FALLBACK).durations.map((d) =>
      '<button type="button" class="sdp-opt' + (pick.duration === String(d.key) ? ' on' : '') +
      '" data-group="duration" data-key="' + esc(d.key) + '"><b>' + esc(d.label) + '</b></button>').join('') +
      '<button type="button" class="sdp-opt' + (pick.duration === 'custom' ? ' on' : '') +
      '" data-group="duration" data-key="custom"><b>自定义</b></button>';
    const modes = (PRESETS || FALLBACK).modes.map((d) =>
      '<button type="button" class="sdp-opt' + (pick.mode === d.key ? ' on' : '') +
      '" data-group="mode" data-key="' + esc(d.key) + '"><b>' + esc(d.label) +
      ' ≤' + Number(d.max || 15) + '秒</b></button>').join('');

    m.innerHTML =
      '<div class="sdp-block"><div class="sdp-h">AI 拆解分镜</div></div>' +
      '<div class="sdp-grid"><div class="sdp-block"><div class="sdp-h">画面风格</div>' +
      '<div class="sdp-dd"><button type="button" class="sdp-pill" data-panel="visual"><span>' +
      esc(pillText('visual')) + '</span><i class="sdp-caret"></i></button></div></div>' +
      '<label class="sdp-block"><span class="sdp-h">剧本模型</span>' + textSelectHtml() + '</label></div>' +
      '<div class="sdp-block"><div class="sdp-h">滤镜</div>' +
      '<div class="sdp-dd"><button type="button" class="sdp-pill" data-panel="filter"><span>' +
      esc(pillText('filter')) + '</span><i class="sdp-caret"></i></button></div></div>' +
      '<div class="sdp-block"><div class="sdp-h">本集目标时长</div><div class="sdp-grid">' + durations + '</div>' +
      (pick.duration === 'custom'
        ? '<label class="sdp-custom">自定义秒数<input id="sdpCustom" type="number" min="20" max="180" step="5" value="' + Number(pick.custom) + '"></label>'
        : '') +
      '</div>' +
      '<div class="sdp-block"><div class="sdp-h">镜头时长模式</div><div class="sdp-grid">' + modes + '</div></div>' +
      '<div class="sdp-block"><div class="sdp-h">出片模型</div>' + videoSelectHtml() + '</div>';

    // pill：点开独立弹窗选画面风格 / 滤镜
    $$('#mbody .sdp-pill').forEach((p) => {
      p.onclick = (e) => { e.stopPropagation(); togglePanel(p.dataset.panel); };
    });

    // 时长 / 模式
    const mark = (group, key) => {
      $$('#mbody [data-group="' + group + '"]').forEach((el) => {
        el.classList.toggle('on', el.dataset.key === key);
      });
    };
    $$('#mbody [data-group="duration"]').forEach((b) => {
      b.onclick = () => {
        pick.duration = b.dataset.key;
        mark('duration', b.dataset.key);
        if (pick.duration === 'custom') render();
        else { const label = $('#sdpCustom'); if (label) label.closest('.sdp-custom').remove(); }
      };
    });
    $$('#mbody [data-group="mode"]').forEach((b) => {
      b.onclick = () => { pick.mode = b.dataset.key; mark('mode', b.dataset.key); };
    });

    // 出片模型：原生 select，自动匹配永远可选
    const text = $('#sdpText');
    const updateText = () => {
      pick.textChoice = text.value;
      $('#mdOk').disabled = !text.value;
    };
    text.onchange = updateText;
    updateText();
    const vsel = $('#sdpVideo');
    if (vsel) vsel.onchange = () => { pick.videoChoice = vsel.value; };
  }

  function collect() {
    if (!pick?.textChoice) return null;
    const text = modelOpts('chat_models').find(option => JSON.stringify([option.provider, option.model]) === pick.textChoice);
    if (!text) return null;
    const customEl = $('#sdpCustom');
    const custom = customEl ? (Number(customEl.value) || 60) : pick.custom;
    const duration = (PRESETS || FALLBACK).durations.find((d) => String(d.key) === pick.duration);
    const target = pick.duration === 'custom' ? custom : (duration ? (duration.seconds || 0) : 0);
    const mode = (PRESETS || FALLBACK).modes.find((d) => d.key === pick.mode) || (PRESETS || FALLBACK).modes[0];
    const style = pick.visualId === PROJECT_STYLE_KEY ? null : styleById(pick.visualId);
    const filter = filterById(pick.filterId);
    const single = pick.videoChoice !== 'auto';
    const idx = pick.videoChoice.indexOf('|');
    const result = {
      text,
      cast: single ? 'single' : 'auto',
      video: single ? { provider: pick.videoChoice.slice(0, idx), model: pick.videoChoice.slice(idx + 1) } : null,
      visual: style ? { id: style.id, name: style.name, text: style.text || '' } : null,
      filterPreset: (filter && filter.text) ? { id: filter.id, name: filter.name, text: filter.text } : null,
      duration: pick.duration,
      target: target,
      mode: pick.mode,
      maxSeconds: mode.max,
    };
    remember({ visualId: pick.visualId, filterId: pick.filterId, duration: pick.duration,
               custom: custom, mode: pick.mode, videoChoice: pick.videoChoice });
    return result;
  }

  function bindConfirm() {
    // 只接管一次：mdOk 的其它分支（音色/生成模型/剧本模型）保持原样。
    const original = $('#mdOk').onclick;
    $('#mdOk').onclick = (event) => {
      if (open && $('#modalTitle').textContent === '选择分镜生成方式') {
        const chosen = collect();
        if (!chosen) return;
        closeDialog();
        if (typeof window.sdApplyShotPreset === 'function') window.sdApplyShotPreset(chosen);
        return;
      }
      if (original) original.call($('#mdOk'), event);
    };
    const originalClose = $('#mdClose').onclick;
    $('#mdClose').onclick = (event) => {
      if (open) { closeDialog(); return; }
      if (originalClose) originalClose.call($('#mdClose'), event);
    };
    const mask = modal();
    mask.addEventListener('click', (event) => {
      if (open && event.target === mask) closeDialog();
    });
    document.addEventListener('keydown', (event) => {
      if (openPanelName) { closePanel(); return; }
      if (open && event.key === 'Escape') closeDialog();
    });
  }

  window.sdOpenShotPreset = function () {
    pick = defaults();
    openDialog();
    render();
    ensurePresets().then(() => { if (open && pick) render(); });
  };
  window.sdCloseShotPresets = closeDialog;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindConfirm);
  } else {
    bindConfirm();
  }
})();
