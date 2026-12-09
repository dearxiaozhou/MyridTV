/* MyridTV 统一设置面板（2026-11-15 精简版）
 * 左菜单（平台 / 数据 / 通用）+ 右内容。轻量项原生渲染；重配置页以 iframe 复用原有页面。
 *
 * 三个必须小心的点：
 *  1) 本页是弹窗 iframe，孙级 iframe 的 shell-forward / assets-dir-picked 需要在这里做消息中继，
 *     否则「浏览文件夹」等原生能力失效（外壳只监听自己文档里的直接子 iframe）。
 *  2) 主题不在本页跑 theme.js（避免它注入 application-palette.css 的 !important 覆盖），
 *     只挂 data-studio-theme 让 design-tokens.css 生效；写入 localStorage 后调外壳 tbSetTheme 广播。
 *  3) 孙级 iframe 的主题要发 themeId（不是 dark/light），否则 obsidian 等会退回默认配色。
 *
 * 2026-11-15 老王版：不自绘顶栏/底栏（外壳 .tb-page-head 负责关闭与拖动），
 * 左菜单按 平台-数据-通用 分组，图标代替圆点，外观/语言/版本合并成一页，主题按深浅分区。
 */
(function () {
  'use strict';

  var THEMES = [
    { id: 'dark', zh: '石墨青绿', mode: 'dark', color: '#1D9E75' },
    { id: 'light', zh: '雾白青绿', mode: 'light', color: '#9FE1CB' },
    { id: 'champagne', zh: '暖灰香槟', mode: 'dark', color: '#BA7517' },
    { id: 'obsidian', zh: '黑曜电紫', mode: 'dark', color: '#B474FF' },
    { id: 'sakura', zh: '樱雪莓粉', mode: 'light', color: '#ED93B1' },
    { id: 'taiyuan-yeyu', zh: '苔原夜语', mode: 'dark', color: '#5F5E5A' },
    { id: 'nuanxuan-liujin', zh: '暖宣流金', mode: 'light', color: '#EF9F27' }
  ];
  var LIGHT_IDS = ['light', 'sakura', 'nuanxuan-liujin'];

  /* 菜单项图标：内联 SVG，颜色跟 currentColor（选中态随主题强调色）。 */
  var ICONS = {
    cloud: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15.4 15H5.8a3.3 3.3 0 0 1-.4-6.6 4.8 4.8 0 0 1 9.2-.3 3.1 3.1 0 0 1 .8 6.9Z"/></svg>',
    workflow: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="6" height="5" rx="1"/><rect x="11.5" y="12" width="6" height="5" rx="1"/><path d="M5.5 8v4.5A1.5 1.5 0 0 0 7 14h4.5"/></svg>',
    folder: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6A1.5 1.5 0 0 1 4 4.5h3.1l1.6 2H16A1.5 1.5 0 0 1 17.5 8v7a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 15Z"/></svg>',
    sliders: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h14M3 10h14M3 14h14"/><circle cx="7" cy="6" r="1.7" fill="currentColor" stroke="none"/><circle cx="13" cy="10" r="1.7" fill="currentColor" stroke="none"/><circle cx="8.5" cy="14" r="1.7" fill="currentColor" stroke="none"/></svg>',
    image: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><circle cx="7" cy="8" r="1.3"/><path d="M3 14l4.2-4 3 2.6 2.8-2.6 4 4"/></svg>',
    keyboard: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="16" height="10" rx="1.5"/><path d="M5 8.5h.01M8 8.5h.01M11 8.5h.01M14 8.5h.01M5 11.5h.01M8 11.5h.01M11 11.5h.01M14 11.5h.01M7.5 13.5h5"/></svg>'
  };

  var GROUPS = [
    { label: '平台', items: [
      { key: 'provider', name: '平台与模型', icon: 'cloud', kw: 'api key 平台 provider 模型 密钥 验证' },
      { key: 'comfy', name: '本地工作流', icon: 'workflow', kw: 'comfyui 工作流 节点 路径 本地 启动' }
    ]},
    { label: '数据', items: [
      { key: 'storage', name: '资产目录', icon: 'folder', kw: '资产 目录 路径 存储 搬迁 重启' }
    ]},
    { label: '通用', items: [
      { key: 'general', name: '常规设置', icon: 'sliders', kw: '主题 外观 皮肤 深色 浅色 语言 版本 关于 更新' },
      { key: 'homebg', name: '主页背景', icon: 'image', kw: '背景 壁纸 轮播 卡片 透明度 素材' },
      { key: 'shortcut', name: '快捷键', icon: 'keyboard', kw: '快捷键 键盘 kbd 操作' }
    ]}
  ];

  /* 复用原有页面：comfy / storage / homebg 的版本戳须与对应 html 内资源戳、舞台 data-src 对齐；
   * 每次改本地工作流页都要同步抬这里的戳，并在 ensureFrame 里硬刷新，避免 WebView2 吃旧文档。 */
  var FRAMES = {
    provider: { name: '平台与模型', src: '/static/api-settings.html?v=2026.11.15.simplify3' },
    comfy: { name: '本地工作流', src: '/static/comfyui-settings.html?v=2026.12.06.comfy-ux3&embed=settings' },
    storage: { name: '资产目录', src: '/static/assets-root.html?v=2026.11.16.cardbg&embed=settings' },
    homebg: { name: '主页背景', src: '/static/home-background.html?v=2026.11.16.nobg3' }
  };

  /* 老入口（菜单里带 tab=appearance / lang / about）统一落到合并后的常规设置页。 */
  var ALIAS = { appearance: 'general', lang: 'general', about: 'general' };

  /* 老王 2026-11-15：首次打开设置默认落在「平台」分组第一项，不再是常规设置。 */
  var DEFAULT_KEY = 'provider';
  var nav = document.getElementById('stNav');
  var native = document.getElementById('stNative');
  var frames = document.getElementById('stFrames');
  var currentKey = DEFAULT_KEY;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isStandalone() {
    try { return new URLSearchParams(location.search).get('standalone') === '1'; } catch (e) { return false; }
  }
  /* 宿主：内嵌弹窗 → 父文档；独立原生窗口（standalone=1）→ window.opener（主窗口）。
     单独打开时 parent === self，必须返回 null，否则消息会自己发给自己形成循环。 */
  function host() {
    try {
      if (isStandalone()) return (window.opener && !window.opener.closed) ? window.opener : null;
      var p = window.parent;
      return (p && p !== window) ? p : null;
    } catch (e) { return null; }
  }
  function findMeta(key) {
    for (var i = 0; i < GROUPS.length; i++) {
      for (var j = 0; j < GROUPS[i].items.length; j++) {
        if (GROUPS[i].items[j].key === key) return GROUPS[i].items[j];
      }
    }
    return null;
  }
  function head(title) { return '<div class="st-head"><h2>' + esc(title) + '</h2></div>'; }
  function pills(list, current, attr) {
    return '<div class="st-pills">' + list.map(function (o) {
      return '<button type="button" class="st-pill' + (o.v === current ? ' on' : '') + '" ' + attr + '="' + esc(o.v) + '">' + esc(o.t) + '</button>';
    }).join('') + '</div>';
  }

  /* ---------- 主题 / 语言 ---------- */
  function currentThemeId() { try { return localStorage.getItem('studio_theme_id') || 'dark'; } catch (e) { return 'dark'; } }
  function currentLang() { try { return localStorage.getItem('studio_lang') || 'zh'; } catch (e) { return 'zh'; } }
  function currentScale() { try { return localStorage.getItem('studio_ui_scale_mode') || 'auto'; } catch (e) { return 'auto'; } }

  function applyLocalTheme(id) {
    var light = LIGHT_IDS.indexOf(id) >= 0;
    var nodes = [document.documentElement, document.body].filter(Boolean);
    nodes.forEach(function (n) {
      n.dataset.studioTheme = id;
      n.classList.toggle('theme-light', light);
      n.classList.toggle('theme-dark', !light);
      n.classList.toggle('studio-theme-dark', !light);
    });
  }
  function broadcastToFrames(msg) {
    Array.prototype.forEach.call(frames.querySelectorAll('iframe'), function (f) {
      try { if (f.contentWindow) f.contentWindow.postMessage(msg, '*'); } catch (e) {}
    });
  }
  function syncOneFrame(f) {
    try {
      var w = f.contentWindow; if (!w) return;
      w.postMessage({ type: 'studio-theme', theme: currentThemeId() }, '*');
      w.postMessage({ type: 'studio-lang', lang: currentLang() }, '*');
      w.postMessage({ type: 'studio-language', lang: currentLang() }, '*');
      w.postMessage({ type: 'studio-ui-scale', mode: currentScale() }, '*');
    } catch (e) {}
  }
  function setTheme(id) {
    var t = THEMES.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    try {
      localStorage.setItem('studio_theme_id', id);
      localStorage.setItem('studio_theme', t.mode);
      localStorage.setItem('canvas_theme', t.mode);
    } catch (e) {}
    applyLocalTheme(id);
    broadcastToFrames({ type: 'studio-theme', theme: id });
    var p = host();
    if (p && typeof p.tbSetTheme === 'function') { try { p.tbSetTheme(id); } catch (e) {} }
    renderGeneral();
  }
  function setLang(lang) {
    try { localStorage.setItem('studio_lang', lang); } catch (e) {}
    broadcastToFrames({ type: 'studio-lang', lang: lang });
    broadcastToFrames({ type: 'studio-language', lang: lang });
    var p = host();
    if (p && typeof p.tbSetLang === 'function') { try { p.tbSetLang(lang); } catch (e) {} }
    renderGeneral();
  }

  /* ---------- 原生内容页 ---------- */
  function themeGroup(label, mode) {
    var cur = currentThemeId();
    return '<div class="st-theme-group"><div class="st-group-label">' + label + '</div><div class="st-themes">'
      + THEMES.filter(function (t) { return t.mode === mode; }).map(function (t) {
          return '<div class="st-theme' + (t.id === cur ? ' on' : '') + '" data-theme="' + t.id + '">'
            + '<i style="background:' + t.color + '"></i><span>' + esc(t.zh) + '</span></div>';
        }).join('')
      + '</div></div>';
  }

  function readVersion() {
    var v = 'V0.16.8';
    try {
      var p = host();
      var el = p && p.document && p.document.querySelector('.app-version');
      if (el) { var t = (el.textContent || '').replace(/版本[:：]/, '').trim(); if (t) v = t; }
    } catch (e) {}
    return v;
  }

  /* 常规设置 = 外观（主题，深/浅分区）+ 语言 + 版本，合并为一页。 */
  function renderGeneral() {
    if (currentKey !== 'general') return;
    native.innerHTML = head('常规设置')
      + '<section class="st-card"><h3>主题</h3>'
      + themeGroup('深色', 'dark') + themeGroup('浅色', 'light')
      + '</section>'
      + '<section class="st-card"><h3>界面</h3>'
      + '<div class="st-row"><span class="st-label">界面语言</span><span class="st-ctrl">'
      + pills([{ v: 'zh', t: '简体中文' }, { v: 'en', t: 'English' }], currentLang(), 'data-lang')
      + '</span></div></section>'
      + '<section class="st-card"><h3>关于</h3>'
      + '<div class="st-row"><span class="st-label">当前版本</span><span class="st-ctrl st-code">' + esc(readVersion()) + '</span></div>'
      + '</section>';
    Array.prototype.forEach.call(native.querySelectorAll('[data-theme]'), function (el) {
      el.addEventListener('click', function () { setTheme(el.dataset.theme); });
    });
    Array.prototype.forEach.call(native.querySelectorAll('[data-lang]'), function (b) {
      b.addEventListener('click', function () { setLang(b.dataset.lang); });
    });
  }

  function renderShortcuts() {
    var rows = [
      ['框选节点', ['空白拖拽']], ['移动节点；拖到素材库可保存素材', ['节点拖拽']],
      ['拖动画布视图', ['中键拖拽']], ['缩放画布或预览图片', ['滚轮']],
      ['在当前位置打开新建菜单', ['右键', '双击']], ['创建或重连节点连接', ['端口拖拽']],
      ['拖过连线可切断连接', ['Alt', '右键']], ['把图片、视频或文件拖入画布/节点', ['拖放']],
      ['打开/关闭素材库', ['A']], ['缩小/恢复画布概览', ['Z']],
      ['合并选中的图片为组', ['Ctrl', 'G']], ['拆分选中的图片组', ['Ctrl', 'Shift', 'G']],
      ['撤销上一步操作', ['Ctrl', 'Z']], ['复制选中的节点', ['Ctrl', 'C']],
      ['粘贴节点或剪贴板图片', ['Ctrl', 'V']], ['删除选中节点', ['Del', 'Backspace']]
    ];
    native.innerHTML = head('快捷键')
      + '<section class="st-card"><h3>画布操作</h3>'
      + rows.map(function (r) {
        return '<div class="st-kv"><span>' + esc(r[0]) + '</span><span>' + r[1].map(function (k) { return '<kbd>' + esc(k) + '</kbd>'; }).join('') + '</span></div>';
      }).join('') + '</section>';
  }

  var RENDER = { general: renderGeneral, shortcut: renderShortcuts };

  /* ---------- 导航 / 内容切换 ---------- */
  function renderNav() {
    var html = '';
    GROUPS.forEach(function (g) {
      html += '<div class="st-group">' + esc(g.label) + '</div>';
      g.items.forEach(function (it) {
        html += '<div class="st-nav-item' + (it.key === currentKey ? ' on' : '') + '" data-k="' + it.key + '" tabindex="0">'
          + '<span class="st-nav-ico">' + (ICONS[it.icon] || '') + '</span>'
          + '<span>' + esc(it.name) + '</span></div>';
      });
    });
    nav.innerHTML = html;
    Array.prototype.forEach.call(nav.querySelectorAll('[data-k]'), function (el) {
      el.addEventListener('click', function () { select(el.dataset.k); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(el.dataset.k); } });
    });
  }

  function applyEmbedSkin(f) {
    try {
      var doc = f.contentDocument;
      if (!doc || !doc.documentElement) return;
      doc.documentElement.classList.add('st-embed-bg');
      if (doc.getElementById('__stEmbedBg')) return;
      var host = doc.body || doc.head;
      if (!host) return;
      var st = doc.createElement('style');
      st.id = '__stEmbedBg';
      /* 双写 class 把特异性抬到 (0,2,2)，稳压子页面里 html.studio-theme-dark body
         这类同特异性 !important；挂 body 末尾保证同特异性下最后声明。 */
      st.textContent = 'html.st-embed-bg.st-embed-bg, html.st-embed-bg.st-embed-bg body,'
        + 'html.st-embed-bg.st-embed-bg .page, html.st-embed-bg.st-embed-bg .ar-page {'
        + 'background: var(--x-card) !important; }';
      host.appendChild(st);
    } catch (e) {}
  }

  function ensureFrame(key) {
    var f = frames.querySelector('iframe[data-k="' + key + '"]');
    if (!f) {
      f = document.createElement('iframe');
      f.className = 'st-frame';
      f.dataset.k = key;
      f.setAttribute('title', FRAMES[key].name);
      f.src = FRAMES[key].src;
      f.addEventListener('load', function () {
        applyEmbedSkin(f);
        syncOneFrame(f);
        /* 首次 load 偶尔落在 about:blank，延迟补一次，确保真正文档也吃到 */
        window.setTimeout(function () { applyEmbedSkin(f); }, 80);
      });
      frames.appendChild(f);
    } else if (key === 'storage' || key === 'homebg' || key === 'comfy') {
      /* 资产目录 / 主页背景 / 本地工作流：每次进入硬刷新。WebView2 会缓存旧文档，只靠版本戳不够，
         带时间戳强制重新拉取，保证拿到的永远是最新底色/样式。 */
      f.src = FRAMES[key].src + '&t=' + Date.now();
    } else if (f.getAttribute('src') !== FRAMES[key].src) {
      /* 复用的旧 iframe 还挂着老地址（比如没带 embed=settings），必须重载一次。 */
      f.src = FRAMES[key].src;
    }
    return f;
  }
  function select(key) {
    key = ALIAS[key] || key;
    if (!findMeta(key)) key = DEFAULT_KEY;
    currentKey = key;
    renderNav();
    var isFrame = !!FRAMES[key];
    native.hidden = isFrame;
    frames.hidden = !isFrame;
    if (isFrame) {
      var f = ensureFrame(key);
      Array.prototype.forEach.call(frames.children, function (x) { x.hidden = (x !== f); });
    } else {
      native.innerHTML = '';
      (RENDER[key] || renderGeneral)();
    }
  }

  /* ---------- 消息中继（孙级 iframe ↔ 外壳） ---------- */
  window.addEventListener('message', function (e) {
    var d = e.data || {};
    var p = host();
    var up = ['shell-forward', 'asset_library_updated', 'prompt_library_updated', 'home-bg-config-changed', 'open-page'];
    var down = ['assets-dir-picked', 'comfy-dir-picked', 'studio-lang', 'studio-language', 'studio-ui-scale', 'studio-theme', 'home-bg-config-changed'];
    if (p && e.source !== p && up.indexOf(d.type) >= 0) {
      try { p.postMessage(d, '*'); } catch (err) {}
      return;
    }
    if (p && e.source === p && down.indexOf(d.type) >= 0) {
      broadcastToFrames(d);
      /* 主窗口（系统菜单）改主题时，独立窗口也要即时换肤：本页不引 theme.js，
         不会自己响应 storage 事件，必须显式应用。 */
      if (d.type === 'studio-theme' && d.theme) {
        applyLocalTheme(d.theme);
        if (currentKey === 'general') renderGeneral();
      }
    }
  });

  /* 独立窗口用系统标题栏的 × 关闭；iframe 内 Esc 不冒泡到外壳，需自己转发关闭。 */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (isStandalone()) { try { window.close(); return; } catch (err) {} }
    var p = host();
    if (p && typeof p.closePagePopup === 'function') { try { p.closePagePopup(); return; } catch (err) {} }
    if (p) { try { p.postMessage({ type: 'settings-close' }, '*'); } catch (err) {} }
  });

  /* ---------- 启动 ---------- */
  applyLocalTheme(currentThemeId());
  var params = new URLSearchParams(location.search);
  /* 无 tab（菜单「全部设置」/ 画布内跳转 / 被拦时兜底内嵌）→ 默认平台与模型。 */
  select(params.get('tab') || DEFAULT_KEY);
})();
