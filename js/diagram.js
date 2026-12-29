/* ==========================================================================
 * diagram.js ｜ Mermaid 流程图：把 ```mermaid 代码块渲染成图，并支持切换源码
 * --------------------------------------------------------------------------
 * 1. mermaid 本体在 vendor/mermaid.min.js（本地文件，双击 file:// 可用）
 * 2. 每个图表块由 markdown.js 生成：头部有 [图表 | 源码] 两个按钮 +
 *    一个 .diagram-preview（放 SVG）和一个 .diagram-source（放原始代码）
 * 3. 渲染结果按代码内容缓存：流式输出每 60ms 重画一次 DOM，重画时直接
 *    用缓存里的 SVG 填充，不会重复解析；同一个图一秒钟能重画几十次也不卡
 * 4. 解析失败 / 代码太长 / mermaid 没加载：显示错误并自动切到源码视图，
 *    绝不让一个坏图表把整条回复搞挂
 * 5. 图表可以点开放大看（遮罩层里滚轮缩放、拖动平移、Esc 关闭），也能
 *    导出 PNG。导出时把 svg 画到 canvas 再存文件，纯本地，不联网
 * ========================================================================== */
'use strict';

const DIAGRAM_MAX_CODE = 30000;   // 超过这个长度的 mermaid 源码直接不渲染
const DIAGRAM_OPEN_HINT = '等待代码块输入完成…';
const DIAGRAM_LOADING_HINT = '正在渲染图表…';
const DIAGRAM_EXPORT_SCALE = 4;      // 4 倍分辨率：放大看文字边缘依然清楚
const DIAGRAM_ZOOM_MIN = 0.2;
const DIAGRAM_ZOOM_MAX = 5;

const diagramSvgCache = new Map();    // 代码指纹 -> { svg } 或 { error }
const diagramViewCache = new Map();   // 代码指纹 -> 'preview' | 'source'
const diagramPending = new Set();     // 正在渲染的代码指纹
let diagramSeq = 0;
let diagramMermaidInited = false;
let mermaidLoad = null;
let diagramThemeVersion = 0;

// 放大预览用的小状态：当前看着哪个块、缩放比例、平移量、拖动起点
let diagramLbBlock = null;
let diagramLbZoom = 1;
let diagramLbPan = { x: 0, y: 0 };
let diagramLbDrag = null;

function diagramKey(code) {
  let hash = 5381;
  for (let i = 0; i < code.length; i++) {
    hash = ((hash << 5) + hash + code.charCodeAt(i)) | 0;
  }
  return 'd' + (hash >>> 0).toString(36) + '-' + code.length;
}

function diagramMermaidReady() {
  return typeof window !== 'undefined' &&
    window.mermaid &&
    typeof window.mermaid.render === 'function';
}

// 只有真正需要画图才解析本地库。多个图表共享一次加载，失败时允许下次重试。
function loadMermaid() {
  if (diagramMermaidReady()) return Promise.resolve();
  if (!mermaidLoad) {
    mermaidLoad = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = 'vendor/mermaid.min.js';
      script.onload = script.onerror = function () {
        if (diagramMermaidReady()) resolve();
        else {
          mermaidLoad = null;
          script.remove();
          reject(new Error('无法加载本地图库 vendor/mermaid.min.js'));
        }
      };
      document.head.appendChild(script);
    });
  }
  return mermaidLoad;
}

// 当前是不是深色主题（theme.js 里定义 themeCurrent；没加载时按浅色算）
function diagramThemeIsDark() {
  return typeof themeCurrent === 'function' && themeCurrent() === 'dark';
}

// mermaid 只认自己的一套变量，所以主题色要在这里再写一遍。
// 浅色 / 深色两套值，和 css/base.css 里的设计令牌保持同一色系。
function diagramThemeVariables() {
  const dark = diagramThemeIsDark();
  const fontFamily = '"Segoe UI",system-ui,-apple-system,"Microsoft YaHei",sans-serif';
  if (dark) {
    return {
      background: 'transparent',
      fontSize: '16px',
      fontFamily: fontFamily,
      primaryColor: '#1f2533',
      primaryTextColor: '#e6e8ec',
      primaryBorderColor: '#3c4a6b',
      secondaryColor: '#232833',
      secondaryTextColor: '#e6e8ec',
      secondaryBorderColor: '#3c4a6b',
      tertiaryColor: '#1a1d24',
      tertiaryTextColor: '#e6e8ec',
      tertiaryBorderColor: '#333b48',
      mainBkg: '#1f2533',
      nodeBorder: '#3c4a6b',
      lineColor: '#8b93a1',
      clusterBkg: '#1a1d24',
      clusterBorder: '#333b48',
      edgeLabelBackground: '#17181a',
      titleColor: '#e6e8ec'
    };
  }
  return {
    background: 'transparent',
    fontSize: '16px',
    fontFamily: fontFamily,
    primaryColor: '#eef3ff',
    primaryTextColor: '#1f2329',
    primaryBorderColor: '#b9c7f5',
    secondaryColor: '#f4f6fb',
    tertiaryColor: '#fbfcfe',
    mainBkg: '#eef3ff',
    nodeBorder: '#b9c7f5',
    lineColor: '#6b7280',
    clusterBkg: '#f7f8fa',
    clusterBorder: '#e6e8ec',
    edgeLabelBackground: '#ffffff',
    titleColor: '#1f2329'
  };
}

function diagramInitMermaid() {
  if (diagramMermaidInited || !diagramMermaidReady()) return;
  try {
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: '"Segoe UI",system-ui,-apple-system,"Microsoft YaHei",sans-serif',
      // 流程图默认用 foreignObject 画文字，canvas 导出 PNG 时会丢字；关掉后改用 <text>
      flowchart: { htmlLabels: false, useMaxWidth: false, padding: 12, nodeSpacing: 46, rankSpacing: 46 },
      class: { htmlLabels: false, useMaxWidth: false },
      // 字号、节点间距都比默认大一点，图看起来更「饱」、缩略图也清楚
      themeVariables: diagramThemeVariables()
    });
    diagramMermaidInited = true;
  } catch (err) {
    console.warn('[diagram] mermaid.initialize 失败：', err);
  }
}

function diagramCodeOf(block) {
  const codeEl = block.querySelector('.diagram-source code');
  return codeEl ? codeEl.textContent : '';
}

function diagramSetView(block, view) {
  block.classList.toggle('view-source', view === 'source');
  const tabs = block.querySelectorAll('.diagram-tab');
  for (let i = 0; i < tabs.length; i++) {
    const isActive = tabs[i].getAttribute('data-view') === view;
    tabs[i].classList.toggle('is-active', isActive);
    tabs[i].setAttribute('aria-pressed', isActive ? 'true' : 'false');
  }
}

function diagramShowHint(block, html) {
  const preview = block.querySelector('.diagram-preview');
  if (preview) preview.innerHTML = html;
}

function diagramShowError(block, message) {
  block.classList.add('diagram-failed');
  block.dataset.diagramState = 'error';
  diagramShowHint(block,
    '<div class="diagram-error">' +
      '<div class="diagram-error-title">图表渲染失败</div>' +
      '<div class="diagram-error-msg">' + escapeHtml(message) + '</div>' +
      '<div class="diagram-error-tip">已经切到源码视图，可以直接修改或复制下面的代码。</div>' +
    '</div>');
  diagramSetView(block, 'source');
}

function diagramApply(block) {
  const code = diagramCodeOf(block);
  const key = diagramKey(code);
  block.dataset.diagramKey = key;

  // 用户手动选过“源码/图表”就记住；没选过时，未闭合的块先看源码
  const stored = diagramViewCache.get(key);
  if (stored) {
    diagramSetView(block, stored);
  } else {
    diagramSetView(block, block.dataset.diagram === 'ready' ? 'preview' : 'source');
  }

  const hit = diagramSvgCache.get(key);
  if (hit) {
    if (hit.svg) {
      diagramShowHint(block, hit.svg);
      block.classList.add('diagram-done');
      block.dataset.diagramState = 'done';
    } else {
      diagramShowError(block, hit.error);
    }
    return;
  }

  if (block.dataset.diagram !== 'ready') {
    diagramShowHint(block, '<div class="diagram-hint">' + DIAGRAM_OPEN_HINT + '</div>');
    return;
  }
  if (!code.trim()) {
    diagramShowError(block, '代码块是空的，没有可渲染的内容。');
    return;
  }
  if (code.length > DIAGRAM_MAX_CODE) {
    diagramShowError(block, '代码超过 ' + (DIAGRAM_MAX_CODE / 1000) + ' 千字符，为了不卡界面已跳过渲染。');
    return;
  }
  if (diagramPending.has(key)) {
    diagramShowHint(block, '<div class="diagram-hint">' + DIAGRAM_LOADING_HINT + '</div>');
    return;
  }

  diagramStartRender(block, code, key);
}

function diagramStartRender(block, code, key) {
  const version = diagramThemeVersion;
  diagramPending.add(key);
  block.dataset.diagramState = 'pending';
  diagramShowHint(block, '<div class="diagram-hint">' + DIAGRAM_LOADING_HINT + '</div>');

  let renderId = 'mmd-' + (++diagramSeq);
  loadMermaid()
    .then(function () {
      if (version !== diagramThemeVersion) return;
      diagramInitMermaid();
      return window.mermaid.render(renderId, code);
    })
    .then(function (result) {
      if (version !== diagramThemeVersion) return;
      const svg = result && typeof result === 'object' ? result.svg : result;
      if (!svg) throw new Error('mermaid 没有返回 SVG');
      diagramSvgCache.set(key, { svg: String(svg) });
    })
    .catch(function (err) {
      if (version !== diagramThemeVersion) return;
      const message = (err && (err.message || err.str)) ? (err.message || err.str) : '未知错误';
      diagramSvgCache.set(key, { error: message });
    })
    .then(function () {
      if (version !== diagramThemeVersion) return;
      if (diagramSvgCache.size > 48) diagramSvgCache.delete(diagramSvgCache.keys().next().value);
      diagramPending.delete(key);
      diagramRefreshKey(key);
    });
}

// 重画之后 DOM 是新的，按代码指纹把缓存里的结果填进去
function diagramRefreshKey(key) {
  const blocks = document.querySelectorAll('.diagram-block[data-diagram-key="' + key + '"]');
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const hit = diagramSvgCache.get(key);
    if (!hit) continue;
    if (hit.svg) {
      diagramShowHint(block, hit.svg);
      block.classList.add('diagram-done');
      block.dataset.diagramState = 'done';
    } else {
      diagramShowError(block, hit.error);
    }
  }
}

// 对外入口：render.js 每次把 Markdown 写进 DOM 之后调用
function diagramRenderIn(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const blocks = root.querySelectorAll('.diagram-block');
  for (let i = 0; i < blocks.length; i++) {
    try {
      diagramApply(blocks[i]);
    } catch (err) {
      console.warn('[diagram] 处理图表块失败：', err);
    }
  }
}

// 亮 / 深色切换后调用：mermaid 的 SVG 是 JS 画的可内联 HTML，CSS 直接改不了颜色，
// 所以清掉缓存、用新主题重新初始化，再把页面上已有的图表全部重画一遍
function diagramOnThemeChange() {
  if (!diagramMermaidReady()) return;
  diagramThemeVersion++;
  diagramSvgCache.clear();
  diagramPending.clear();
  diagramMermaidInited = false;
  diagramInitMermaid();

  const blocks = $$('.diagram-block');
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    block.classList.remove('diagram-done', 'diagram-failed');
    block.dataset.diagramState = 'ready';
    diagramShowHint(block, DIAGRAM_LOADING_HINT);
    try {
      diagramApply(block);
    } catch (err) {
      console.warn('[diagram] 主题切换后重画失败：', err);
    }
  }
}

/* ---------- 放大预览 ---------- */

// 量一个 SVG 的原始尺寸：优先 viewBox，其次 width/height 属性，最后量实际像素
function diagramSvgSize(svg) {
  if (!svg) return null;
  const vb = svg.getAttribute('viewBox');
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { w: parts[2], h: parts[3] };
    }
  }
  const w = parseFloat(svg.getAttribute('width'));
  const h = parseFloat(svg.getAttribute('height'));
  if (w > 0 && h > 0) return { w: w, h: h };
  const box = svg.getBoundingClientRect();
  if (box.width > 0 && box.height > 0) return { w: box.width, h: box.height };
  return null;
}

function diagramLbApply() {
  const canvas = document.getElementById('diagramLbCanvas');
  const zoomEl = document.getElementById('diagramLbZoom');
  if (!canvas) return;
  canvas.style.transform = 'translate(' + diagramLbPan.x + 'px,' + diagramLbPan.y + 'px) scale(' + diagramLbZoom + ')';
  if (zoomEl) zoomEl.textContent = Math.round(diagramLbZoom * 100) + '%';
}

// 适应窗口：大图缩小到刚好放下，小图保持 100%，不放大到糊
function diagramLbFit() {
  const canvas = document.getElementById('diagramLbCanvas');
  const stage = document.getElementById('diagramLbStage');
  if (!canvas || !stage) return;
  const natural = diagramSvgSize(canvas.querySelector('svg'));
  const sw = stage.clientWidth - 32;
  const sh = stage.clientHeight - 32;
  if (natural && sw > 0 && sh > 0) {
    diagramLbZoom = Math.min(1, sw / natural.w, sh / natural.h) || 0.9;
  } else {
    diagramLbZoom = 1;
  }
  diagramLbPan = { x: 0, y: 0 };
}

function diagramLbZoomBy(factor) {
  const next = diagramLbZoom * factor;
  diagramLbZoom = Math.max(DIAGRAM_ZOOM_MIN, Math.min(DIAGRAM_ZOOM_MAX, next));
  diagramLbApply();
}

function diagramOpenLightbox(block) {
  const svg = block && block.querySelector('.diagram-preview svg');
  if (!svg) {
    toast('图表还没渲染完成，稍后再试');
    return;
  }
  const box = document.getElementById('diagramLightbox');
  const canvas = document.getElementById('diagramLbCanvas');
  if (!box || !canvas) return;

  diagramLbBlock = block;
  canvas.innerHTML = '';
  const clone = svg.cloneNode(true);
  const size = diagramSvgSize(svg);
  if (size) {
    clone.setAttribute('width', String(size.w));
    clone.setAttribute('height', String(size.h));
  }
  clone.style.maxWidth = 'none';
  canvas.appendChild(clone);

  box.classList.remove('hidden');
  diagramLbFit();
  diagramLbApply();
  const closeBtn = box.querySelector('[data-lb="close"]');
  if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
}

function diagramCloseLightbox() {
  const box = document.getElementById('diagramLightbox');
  if (!box) return;
  box.classList.add('hidden');
  const canvas = document.getElementById('diagramLbCanvas');
  if (canvas) canvas.innerHTML = '';
  diagramLbBlock = null;
}

/* ---------- 导出 PNG ---------- */

function diagramFileName() {
  const d = new Date();
  const pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return 'mermaid-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.png';
}

function diagramDownloadBlob(blob, name) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

// 导出 PNG 的底色：跟着当前主题走，浅色白底、深色近黑，贴到文档里都不突兀
function diagramExportBg() {
  return diagramThemeIsDark() ? '#17181a' : '#ffffff';
}

function diagramExportPng(block) {
  const svg = block && block.querySelector('.diagram-preview svg');
  if (!svg) {
    toast('图表还没渲染完成，稍后再试');
    return;
  }
  const size = diagramSvgSize(svg);
  if (!size) {
    toast('拿不到图表的尺寸，导出失败');
    return;
  }

  // 4 倍分辨率导出；超大图表按最长边 8000px 自动降倍，避免 canvas 内存爆掉
  const maxSide = Math.max(size.w, size.h);
  const scale = Math.max(2, Math.min(DIAGRAM_EXPORT_SCALE, 8000 / Math.max(1, maxSide)));
  const pad = 40;           // 四周留白，贴到文档里更好看
  const width = Math.round(size.w * scale + pad * 2);
  const height = Math.round(size.h * scale + pad * 2);

  // 克隆一份 SVG，补上 xmlns 和深色底：原 SVG 背景透明，直接导出会是白底
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(size.w));
  clone.setAttribute('height', String(size.h));
  clone.style.maxWidth = 'none';
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', diagramExportBg());
  clone.insertBefore(bg, clone.firstChild);

  let markup;
  try {
    markup = new XMLSerializer().serializeToString(clone);
  } catch (err) {
    console.warn('[diagram] 序列化 SVG 失败：', err);
    toast('图片导出失败');
    return;
  }
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
  const img = new Image();
  img.onload = function () {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = diagramExportBg();
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, pad, pad, size.w * scale, size.h * scale);
      const name = diagramFileName();
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob(function (blob) {
          if (blob) {
            diagramDownloadBlob(blob, name);
          } else {
            const a = document.createElement('a');
            a.href = canvas.toDataURL('image/png');
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
          }
          toast('图片已下载');
        }, 'image/png');
      } else {
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast('图片已下载');
      }
    } catch (err) {
      console.warn('[diagram] 导出 PNG 失败：', err);
      toast('图片导出失败');
    }
  };
  img.onerror = function () {
    console.warn('[diagram] SVG 转图片失败');
    toast('图片导出失败');
  };
  img.src = url;
}

/* ---------- 事件：切换 / 放大 / 下载 / 缩放拖动 ---------- */

document.addEventListener('click', function (e) {
  const target = e.target;
  if (!target || typeof target.closest !== 'function') return;

  // 1) 放大预览遮罩里的按钮
  const inLightbox = target.closest('#diagramLightbox');
  if (inLightbox) {
    const action = target.closest('[data-lb]');
    if (action) {
      e.preventDefault();
      const kind = action.getAttribute('data-lb');
      if (kind === 'in') {
        diagramLbZoomBy(1.25);
      } else if (kind === 'out') {
        diagramLbZoomBy(0.8);
      } else if (kind === 'fit') {
        diagramLbFit();
        diagramLbApply();
      } else if (kind === 'png') {
        if (diagramLbBlock) diagramExportPng(diagramLbBlock);
      } else if (kind === 'close') {
        diagramCloseLightbox();
      }
    } else if (target.id === 'diagramLightbox') {
      // 点遮罩空白处关闭
      diagramCloseLightbox();
    }
    return;
  }

  // 2) 图表 / 源码 切换
  const tab = target.closest('.diagram-tab');
  if (tab) {
    const block = tab.closest('.diagram-block');
    if (!block) return;
    e.preventDefault();
    e.stopPropagation();
    const view = tab.getAttribute('data-view') === 'source' ? 'source' : 'preview';
    diagramViewCache.set(block.dataset.diagramKey || diagramKey(diagramCodeOf(block)), view);
    diagramSetView(block, view);
    return;
  }

  // 3) 放大 / 下载 PNG 按钮
  const zoomBtn = target.closest('[data-action="diagram-zoom"]');
  if (zoomBtn) {
    const block = zoomBtn.closest('.diagram-block');
    if (block) diagramOpenLightbox(block);
    return;
  }
  const pngBtn = target.closest('[data-action="diagram-png"]');
  if (pngBtn) {
    const block = pngBtn.closest('.diagram-block');
    if (block) diagramExportPng(block);
    return;
  }

  // 4) 直接点图表也能放大
  const preview = target.closest('.diagram-preview');
  if (preview && preview.querySelector('svg')) {
    const block = preview.closest('.diagram-block');
    if (block) diagramOpenLightbox(block);
  }
});

// 滚轮缩放：只在遮罩打开、鼠标在舞台上时生效
document.addEventListener('wheel', function (e) {
  const box = document.getElementById('diagramLightbox');
  if (!box || box.classList.contains('hidden')) return;
  const stage = document.getElementById('diagramLbStage');
  if (!stage || !stage.contains(e.target)) return;
  e.preventDefault();
  diagramLbZoomBy(e.deltaY < 0 ? 1.12 : 0.89);
}, { passive: false });

// 拖动平移
document.addEventListener('pointerdown', function (e) {
  const target = e.target;
  if (!target || typeof target.closest !== 'function') return;
  const stage = target.closest('#diagramLbStage');
  if (!stage || target.closest('[data-lb]')) return;
  diagramLbDrag = { x: e.clientX, y: e.clientY, px: diagramLbPan.x, py: diagramLbPan.y, id: e.pointerId };
  stage.classList.add('dragging');
  if (typeof stage.setPointerCapture === 'function') {
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 某些浏览器不支持，忽略 */ }
  }
});

document.addEventListener('pointermove', function (e) {
  if (!diagramLbDrag || e.pointerId !== diagramLbDrag.id) return;
  diagramLbPan = {
    x: diagramLbDrag.px + (e.clientX - diagramLbDrag.x),
    y: diagramLbDrag.py + (e.clientY - diagramLbDrag.y)
  };
  diagramLbApply();
});

document.addEventListener('pointerup', function () {
  if (!diagramLbDrag) return;
  diagramLbDrag = null;
  const stage = document.getElementById('diagramLbStage');
  if (stage) stage.classList.remove('dragging');
});

// Esc 关闭预览
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  const box = document.getElementById('diagramLightbox');
  if (box && !box.classList.contains('hidden')) diagramCloseLightbox();
});
