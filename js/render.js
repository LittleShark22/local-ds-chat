/* ==========================================================================
 * render.js ｜ 视图层：把 state 里的数据变成页面上的 DOM
 * --------------------------------------------------------------------------
 * 只负责“显示”，不负责“发请求”。包含：
 *   - 列表 / 顶栏 / 消息 / Markdown 代码块的渲染
 *   - 右侧对话历史导航（高亮当前对话、随滚动更新）
 *   - 滚动跟随：用户在看底部时自动跟随，往上翻就暂停
 *   - 输入框右下角状态徽章：状态没变就不碰 DOM，避免重试时闪烁
 *   - 顶部提示条（失败 / 重试中）
 * ========================================================================== */
'use strict';
// ---------- 渲染 ----------

function renderAll(options) {
  ensureConversation();
  renderConversationList();
  renderWorkspace(options);
  updateComposerState();
  updateBanner();
  renderWebToggle();
  const api = activeApi();
  $('#apiDot').classList.toggle('on', !!api.apiKey);
  $('#apiCurrent').textContent = api.name;
  $('#apiSettingsBtn').title = api.name + ' / ' + api.model + (api.apiKey ? '' : '（未填密钥）');
  $$('.model-picker').forEach(function (btn) {
    btn.querySelector('.model-label').textContent = api.model;
    btn.title = api.name + ' · 切换模型或配置 API';
    btn.parentElement.querySelector('.setup-key').classList.toggle('hidden', !!api.apiKey);
  });
}

/* ---------- 多窗口 ---------- */

function renderWorkspace(options) {
  const ws = $('#workspace');
  if (!ws) return;
  const preserveMessages = !!(options && options.preserveMessages);
  const layout = Math.max(1, Math.min(4, Number(state.layout) || 1));
  ws.dataset.layout = String(layout);
  for (let i = 0; i < PANE_COUNT; i++) {
    const root = paneElOf(i);
    if (!root) continue;
    const visible = i < layout;
    root.classList.toggle('hidden', !visible);
    if (!visible) {
      // 缩减布局时同时释放已隐藏的消息、图表和输入草稿 DOM。
      if (root.querySelector('.pane-messages').firstChild) {
        root.querySelector('.pane-messages').replaceChildren();
        root.querySelector('.pane-input').value = '';
      }
      paneMessageWindows[i] = null;
      continue;
    }
    const conv = paneViewConv(i);
    renderPaneState(i, conv);
    if (!conv) {
      const box = root.querySelector('.pane-messages');
      if (box) box.innerHTML = '';
      paneMessageWindows[i] = null;
      continue;
    }
    renderPane(i, conv, preserveMessages);
  }
  workspaceRenderLayoutSwitcher();
}

// 只同步窗格的轻量状态（空/激活/草稿），不重建消息 DOM
function renderPaneState(index, conv) {
  const root = paneElOf(index);
  if (!root) return;
  root.classList.toggle('is-empty', !conv);
  root.classList.toggle('is-active', index === activePane);
  root.classList.toggle('is-draft', !!conv && !conv.messages.length);
}

function renderPane(index, conv, preserveMessages) {
  const root = paneElOf(index);
  if (!root || !conv) return;
  renderPaneHeader(index, conv);
  // 仅改变窗格排布时保留消息 DOM：既避免重建整段对话，也保住数据里的滚动位置和阅读锚点。
  const mounted = paneMessageWindows[index];
  if (!preserveMessages || !mounted || mounted.convId !== conv.id) renderPaneMessages(index, conv);
  renderPaneRail(index, conv);
  const input = root.querySelector('.pane-input');
  if (input) {
    input.value = conv.draft || '';
    autoGrow(input);
  }
}

function paneIndexesForConv(conv) {
  const out = [];
  if (!conv) return out;
  for (let i = 0; i < state.layout; i++) {
    const view = paneViewConv(i);
    if (view && view.id === conv.id) out.push(i);
  }
  return out;
}

function renderPaneHeader(index, conv) {
  const root = paneElOf(index);
  if (!root || !conv) return;
  const title = root.querySelector('.pane-title');
  if (title) {
    title.disabled = !conv.messages.length;
    title.textContent = conv.title || '新对话';
    title.title = title.disabled ? '' : '点击修改对话标题';
  }
  const pinBtn = root.querySelector('.pane-pin');
  if (pinBtn) {
    pinBtn.classList.toggle('active-pin', !!conv.pinned);
    pinBtn.title = conv.pinned ? '取消置顶当前对话' : '置顶当前对话';
  }
}

// 按对话复用侧栏节点。切窗、收发消息时，只重建内容有变化的行。
const conversationRows = new WeakMap();

function renderConversationList() {
  const list = $('#conversationList');
  const query = $('#searchInput').value.trim().toLowerCase();
  const sorted = state.conversations.slice().sort(function (a, b) {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
  const filtered = !query ? sorted : sorted.filter(function (c) {
    if (c.title.toLowerCase().indexOf(query) >= 0) return true;
    return c.messages.some(function (m) {
      if (m.content && m.content.toLowerCase().indexOf(query) >= 0) return true;
      return (m.attachments || []).some(function (a) {
        return a.name && a.name.toLowerCase().indexOf(query) >= 0;
      });
    });
  });

  if (!filtered.length) {
    list.innerHTML = '<div class="list-empty">' +
      '<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linejoin="round"><path d="M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2Z"/><path d="M7 9h10M7 13h6"/></svg>' +
      (query ? '没有匹配的对话' : '暂无对话') + '</div>';
    return;
  }

  let cursor = list.firstElementChild;
  filtered.forEach(function (c) {
    let last;
    for (let i = c.messages.length - 1; i >= 0; i--) {
      const m = c.messages[i];
      if ((m.content && m.content.trim()) || (m.attachments && m.attachments.length)) {
        last = m;
        break;
      }
    }
    const pending = !!state.pending && state.pending.conversationId === c.id;
    const time = formatTime(c.updatedAt);
    let row = conversationRows.get(c);
    if (!row || row.title !== c.title || row.pinned !== c.pinned || row.pending !== pending ||
        row.time !== time || row.last !== last || row.content !== (last && last.content)) {
      if (row && row.el.parentNode === list) {
        if (cursor === row.el) cursor = cursor.nextElementSibling;
        row.el.remove();
      }
      row = {
        el: createConversationRow(c, last, time, pending),
        title: c.title, pinned: c.pinned, time, pending, last, content: last && last.content
      };
      conversationRows.set(c, row);
    }
    row.el.classList.toggle('active', c.id === state.activeId);
    if (cursor === row.el) cursor = cursor.nextElementSibling;
    else list.insertBefore(row.el, cursor);
  });
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}

function createConversationRow(c, last, time, pending) {
  let preview = '暂无消息';
  if (last) {
    if (last.content && last.content.trim()) preview = stripMarkdown(last.content);
    else preview = '📎 ' + last.attachments.map(function (a) { return a.name; }).join('、');
  }
  const pinned = !!c.pinned;
  const el = document.createElement('div');
  el.className = 'conv-item' + (pinned ? ' pinned' : '');
  el.dataset.id = c.id;
  el.draggable = true;
  el.innerHTML =
      '<div class="conv-title">' +
        (pinned ? '<span class="conv-pin-badge" title="已置顶">' + ICON_PIN + '</span>' : '') +
        '<span class="conv-title-text">' + escapeHtml(c.title || '新对话') + '</span>' +
        (pending ? '<span class="pending-dot" title="有请求待重试"></span>' : '') +
        '<span class="conv-time">' + escapeHtml(time) + '</span>' +
      '</div>' +
      '<div class="conv-preview-row">' +
        '<div class="conv-preview">' + escapeHtml(preview || '暂无消息') + '</div>' +
        '<div class="conv-actions">' +
          '<button class="conv-act' + (pinned ? ' on' : '') + '" type="button" data-pin="' + escapeHtml(c.id) + '" title="' + (pinned ? '取消置顶' : '置顶对话') + '">' + ICON_PIN + '</button>' +
          '<button class="conv-act" type="button" data-rename="' + escapeHtml(c.id) + '" title="重命名对话">' + ICON_PENCIL + '</button>' +
          '<button class="conv-act del" type="button" data-del="' + escapeHtml(c.id) + '" title="删除对话">' + ICON_TRASH + '</button>' +
        '</div>' +
      '</div>';
  return el;
}

function renderHeader(conv) {
  if (!conv) return;
  paneIndexesForConv(conv).forEach(function (index) {
    renderPaneHeader(index, conv);
  });
}

/* ---------- 右侧历史导航 ---------- */

function renderHistoryRail(conv) {
  if (!conv) return;
  paneIndexesForConv(conv).forEach(function (index) {
    renderPaneRail(index, conv);
  });
}

function renderPaneRail(index, conv) {
  const root = paneElOf(index);
  if (!root) return;
  const rail = root.querySelector('.pane-rail');
  const box = root.querySelector('.pane-rail-items');
  if (!rail || !box) return;

  const userMsgs = conv ? conv.messages.filter(function (m) { return m.role === 'user'; }) : [];
  const recent = userMsgs.slice(-RAIL_MAX_ITEMS);

  if (recent.length < 2) {
    rail.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  rail.classList.remove('hidden');

  const offset = userMsgs.length - recent.length;
  box.innerHTML = recent.map(function (m, i) {
    const idx = offset + i + 1;
    const label = stripMarkdown(m.content || '') || '附件';
    return '<button type="button" class="rail-item" data-msgid="' + escapeHtml(m.id) + '" ' +
      'title="第 ' + idx + ' 轮 · ' + escapeHtml(label.slice(0, 40)) + '"></button>';
  }).join('');

  updateRailActiveForPane(index);
}

function updateRailActiveForPane(index) {
  const root = paneElOf(index);
  if (!root) return;
  const vp = root.querySelector('.pane-viewport');
  const items = $$('.rail-item', root);
  if (!vp || !items.length) return;
  const vpTop = vp.getBoundingClientRect().top;
  const box = root.querySelector('.pane-messages');
  if (!box) return;
  // 每次滚动只建一次「消息 id → 元素」索引，避免为每个导航点反复扫描整个窗格。
  const rendered = new Map();
  const mounted = box.querySelectorAll('.msg[data-id]');
  for (let i = 0; i < mounted.length; i++) rendered.set(mounted[i].dataset.id, mounted[i]);
  let current = null;
  items.forEach(function (btn) {
    const el = rendered.get(btn.dataset.msgid);
    if (!el) return;
    if (el.getBoundingClientRect().top - vpTop <= 64) current = btn;
  });
  items.forEach(function (btn) {
    const active = btn === current;
    if (btn.classList.contains('active') !== active) btn.classList.toggle('active', active);
  });
}

function updateRailActive() {
  for (let i = 0; i < state.layout; i++) updateRailActiveForPane(i);
}

function onPaneScroll(index) {
  if (index < 0 || index >= PANE_COUNT || paneRailRafs[index]) return;
  paneRailRafs[index] = requestAnimationFrame(function () {
    paneRailRafs[index] = null;
    let allowAutoLoad = true;
    // 平滑滚动靠近顶部、以及到达后浏览器补发的 scroll 都由导航接管，不补载更早的消息。
    // 锁一直保留到用户下一次滚轮/触摸/拖动/键盘操作（或新的导航/重绘），因此到达顶部也不会误触发。
    if (paneNavigationLocks[index]) allowAutoLoad = false;
    if (allowAutoLoad) maybeLoadOlderMessages(index);
    updateRailActiveForPane(index);
  });
}

/* ---------- 消息渲染 ---------- */

function renderMessages(conv) {
  if (!conv) return;
  paneIndexesForConv(conv).forEach(function (index) {
    renderPaneMessages(index, conv);
  });
}

/*
 * 长对话只挂载最近一批消息。state 与 IndexedDB 始终保留完整内容：
 *   - 映射保存在 paneMessageWindows：每窗独立，不随对话数据持久化；
 *   - from 指向当前 DOM 的第一条消息。滚到顶部时向前补一批，已加载的不重复建立；
 *   - 从这批中间开始时往前对齐到「用户提问」，避免第一条回答没有上文。
 */
function normalizedMessageStart(messages, index) {
  const len = messages.length;
  let from = Math.max(0, Math.min(len, Math.floor(Number(index) || 0)));
  if (from > 0 && from < len && messages[from] && messages[from].role !== 'user') {
    for (let i = from - 1; i >= 0; i--) {
      if (messages[i].role === 'user') { from = i; break; }
    }
  }
  return from;
}

function initialMessageWindowStart(conv) {
  return normalizedMessageStart(conv.messages, conv.messages.length - MESSAGE_RENDER_BATCH);
}

function renderPaneMessages(index, conv, options) {
  const root = paneElOf(index);
  const box = root && root.querySelector('.pane-messages');
  if (!box) return;
  if (!conv) {
    paneMessageWindows[index] = null;
    box.innerHTML = '';
    return;
  }
  const len = conv.messages.length;
  paneNavigationLocks[index] = null;
  const viewport = root.querySelector('.pane-viewport');
  const prevScrollTop = viewport ? viewport.scrollTop : 0;
  const wasAtBottom = viewport
    ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) - viewport.scrollTop <= 2
    : false;
  let rs = paneMessageWindows[index];
  const fresh = !rs || rs.convId !== conv.id || !!(options && options.resetWindow);
  if (fresh) {
    rs = { convId: conv.id, from: initialMessageWindowStart(conv), epoch: 0 };
    paneMessageWindows[index] = rs;
  } else if (rs.from < 0 || (len > 0 && rs.from >= len)) {
    rs.from = initialMessageWindowStart(conv);
  }
  // 重建这个窗格时让还在做异步锚点补偿的旧巡检自行退出。
  rs.epoch++;
  box.innerHTML = '';
  if (!len) {
    rs.from = 0;
    return;
  }
  const frag = document.createDocumentFragment();
  for (let i = rs.from; i < len; i++) frag.appendChild(createMessageElement(conv.messages[i], conv));
  box.appendChild(frag);
  if (fresh) {
    // 初次挂载（切换/新建布局/搜索打开）直接定位到最新；后续同窗重绘仍交给调用方与锚点逻辑。
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
    // 若最近一批内容很短、整个窗格还不够滚动，用户无法用滚轮触发加载：先静默向前补足。
    if (typeof maybeLoadOlderMessages === 'function') maybeLoadOlderMessages(index);
  } else if (viewport) {
    // 同窗重绘（搜索结束、取消待重试、重命名等）不移走读者的位置；原本在底部就继续贴底。
    viewport.scrollTop = wasAtBottom ? viewport.scrollHeight : Math.min(prevScrollTop, Math.max(0, viewport.scrollHeight - viewport.clientHeight));
  }
  // 不在这里自动滚动，由调用方决定
}

// 增量追加一条消息：只插入新节点，不重建这个窗格里已有的消息（发送时不会闪屏）
function appendMessageToPane(index, msg, conv) {
  const root = paneElOf(index);
  const box = root && root.querySelector('.pane-messages');
  if (!box || !conv || !msg) return false;
  const rs = paneMessageWindows[index];
  if (!rs || rs.convId !== conv.id) return false;
  box.appendChild(createMessageElement(msg, conv));
  // 新消息追加在后，最旧的节点会随着发送逐步移出 DOM；下滚/上翻加载的历史不会被无故清掉，
  // 只有它落在最新一个批次之外时才修剪，这样窗口有界而完整数据不受影响。
  const desired = initialMessageWindowStart(conv);
  while (rs.from < desired && box.firstElementChild && box.firstElementChild.classList.contains('msg')) {
    box.firstElementChild.remove();
    rs.from++;
  }
  return true;
}

/*
 * 向前补载一批，并把正在阅读的那条消息钉在原高度。
 * 旧批里的 Mermaid / 图片可能异步变高，因此补载后的短时间用 rAF 巡检锚点；
 * 检测到 scrollTop 被用户或其它流程改动就立即退出，绝不抢滚动。
 */
function loadOlderMessagesInPane(index) {
  const root = paneElOf(index);
  const box = root && root.querySelector('.pane-messages');
  const viewport = root && root.querySelector('.pane-viewport');
  const conv = paneViewConv(index);
  const rs = paneMessageWindows[index];
  if (!box || !viewport || !conv || !rs || rs.convId !== conv.id || rs.loadingOlder || rs.from <= 0) return false;
  const oldFrom = rs.from;
  const nextFrom = normalizedMessageStart(conv.messages, oldFrom - MESSAGE_RENDER_BATCH);
  if (nextFrom >= oldFrom) { rs.from = 0; return false; }

  const anchor = box.querySelector('.msg');
  const anchorTop = anchor ? anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top : 0;
  rs.loadingOlder = true;
  rs.epoch++;
  const epoch = rs.epoch;
  try {
    const frag = document.createDocumentFragment();
    for (let i = nextFrom; i < oldFrom; i++) {
      const el = createMessageElement(conv.messages[i], conv);
      // 补载旧消息时不播放上移动画，避免定位坐标在滚动期间变化。
      el.style.animation = 'none';
      frag.appendChild(el);
    }
    box.insertBefore(frag, box.firstElementChild);
    rs.from = nextFrom;
    if (anchor) {
      const delta = anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchorTop;
      if (Math.abs(delta) > 0.5) viewport.scrollTop = Math.max(0, viewport.scrollTop + delta);
      keepPaneAnchorDuringSettle(index, viewport, anchor, anchorTop, rs, epoch);
    }
    return true;
  } finally {
    rs.loadingOlder = false;
  }
}

function keepPaneAnchorDuringSettle(index, viewport, anchor, anchorTop, rs, epoch) {
  if (typeof requestAnimationFrame !== 'function') return;
  let expectedTop = viewport.scrollTop;
  const deadline = performance.now() + 2400;
  function tick() {
    if (paneNavigationLocks[index] || paneMessageWindows[index] !== rs || rs.epoch !== epoch ||
        !anchor.isConnected || !viewport.isConnected) return;
    // 用户滚轮/拖动/导航已改变位置：放弃补偿，不能和用户抢滚动条。
    if (Math.abs(viewport.scrollTop - expectedTop) > 1) return;
    const top = anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    const delta = top - anchorTop;
    if (Math.abs(delta) > 0.5) {
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollTop = Math.min(maxScroll, Math.max(0, viewport.scrollTop + delta));
      expectedTop = viewport.scrollTop;
    }
    if (performance.now() < deadline) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function maybeLoadOlderMessages(index) {
  const root = paneElOf(index);
  const viewport = root && root.querySelector('.pane-viewport');
  const conv = paneViewConv(index);
  const rs = paneMessageWindows[index];
  if (!viewport || !conv || !rs || rs.convId !== conv.id || rs.from <= 0) return false;
  let loaded = false;
  // 内容尚不足一屏时顶部=底部；先静默补足可滚动，避免出现“想上翻却无从滚起”。
  while (rs.from > 0) {
    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const nearTop = viewport.scrollTop <= MESSAGE_LOAD_THRESHOLD;
    const notAtBottom = maxScroll <= 1 || viewport.scrollTop < maxScroll - 1;
    if (!nearTop || !notAtBottom) break;
    if (!loadOlderMessagesInPane(index)) break;
    loaded = true;
    if (viewport.scrollTop > MESSAGE_LOAD_THRESHOLD) break;
  }
  return loaded;
}

// 右侧导航点到未挂载的更早提问时，按批补载到目标出现（导航只列最近 20 个提问，不会加载全部历史）。
function ensureMessageRendered(index, conv, msgId) {
  const root = paneElOf(index);
  if (!root || !conv) return null;
  let el = getMessageElIn(root, msgId);
  if (el) return el;
  let targetIndex = -1;
  for (let i = 0; i < conv.messages.length; i++) {
    if (conv.messages[i].id === msgId) { targetIndex = i; break; }
  }
  if (targetIndex < 0) return null;
  let guard = 0;
  while (guard++ < 10000) {
    const rs = paneMessageWindows[index];
    if (!rs || rs.convId !== conv.id || rs.from <= targetIndex) break;
    if (!loadOlderMessagesInPane(index)) break;
  }
  el = getMessageElIn(root, msgId);
  return el || null;
}

function messageActionsHTML(role) {
  let html = '<div class="msg-actions">' +
    '<button type="button" class="msg-action-btn" data-copy-msg="1" ' +
      'title="复制这条消息的完整内容（保留 Markdown 原文）">' +
      ICON_COPY + '<span>复制</span>' +
    '</button>';
  if (role === 'assistant') {
    html += '<button type="button" class="msg-action-btn" data-jump-top="1" ' +
      'title="回到这条回答的开头">' +
      ICON_TOP + '<span>回到开头</span>' +
    '</button>';
  }
  html += '</div>';
  return html;
}

function createMessageElement(msg, conv) {
  const el = document.createElement('div');
  el.className = 'msg ' + msg.role;
  el.dataset.id = msg.id;

  if (msg.role === 'user') {
    el.innerHTML = '<div class="bubble"><div class="search-refs"></div><div class="attach-chips"></div><div class="msg-content"></div></div>' +
      messageActionsHTML('user');
    const bubble = el.querySelector('.bubble');
    const chips = el.querySelector('.attach-chips');
    const refs = el.querySelector('.search-refs');
    const atts = Array.isArray(msg.attachments) ? msg.attachments : [];

    const sources = Array.isArray(msg.searchSources) && msg.searchSources.length
      ? msg.searchSources
      : (Array.isArray(msg.searchResults) ? msg.searchResults : []);

    if (sources.length) {
      refs.innerHTML = '<details class="search-ref-chip">' +
        '<summary><span class="src-count">已搜索 ' + sources.length + ' 个网页</span>' +
        '<span class="src-hint">点击展开来源</span></summary>' +
        '<ol class="search-ref-list">' + sources.map(function (s, i) {
          const n = Number(s.index) || (i + 1);
          const title = escapeHtml(s.title || s.url || '未命名');
          const host = escapeHtml(s.site_name ||
            (typeof searchHostOf === 'function' ? searchHostOf(s.url) : ''));
          return '<li><a href="' + escapeHtml(s.url || '#') + '" target="_blank" rel="noopener noreferrer" title="' + escapeHtml(s.url || '') + '">' +
            '<span class="src-idx">' + n + '</span>' +
            '<span class="src-title">' + title + '</span>' +
            (host ? '<span class="src-host">' + host + '</span>' : '') +
            '</a></li>';
        }).join('') + '</ol></details>';
    } else if (msg.searchError) {
      refs.innerHTML = '<div class="search-fail">🌐 联网搜索失败：' +
        escapeHtml(msg.searchError) + '</div>';
    } else {
      refs.remove();
    }

    if (atts.length) {
      chips.innerHTML = atts.map(function (a) {
        return '<details class="attach-chip">' +
          '<summary><span class="aname">' + escapeHtml(a.name) + '</span>' +
          '<span class="asize">' + escapeHtml(formatBytes(a.size)) + '</span></summary>' +
          '<pre>' + escapeHtml(String(a.text || '').slice(0, 20000)) + '</pre>' +
          '</details>';
      }).join('');
      bubble.classList.add('has-files');
    } else {
      chips.remove();
    }
    const contentEl = el.querySelector('.msg-content');
    contentEl.textContent = msg.content;
    if (!msg.content) contentEl.classList.add('hidden');
    if (!msg.content && !atts.length && !sources.length) {
      bubble.classList.add('hidden');
      const actionsEl = el.querySelector('.msg-actions');
      if (actionsEl) actionsEl.classList.add('hidden');
    }
  } else {
    el.innerHTML = '' +
      '<div class="msg-body">' +
        '<div class="msg-name"><span class="provider-name"></span> <span class="model-tag"></span></div>' +
        '<details class="reasoning hidden"><summary>思考过程</summary><div class="reasoning-body"></div></details>' +
        '<div class="msg-content"></div>' +
        '<div class="msg-status"></div>' +
        messageActionsHTML('assistant') +
      '</div>';
    paintAssistant(el, msg, conv);
  }
  return el;
}

// 同一个助手节点只在正文 HTML 真的变化时才重解析 Markdown；只多了思考文字、
// 状态变化或重复绘制时不会重置正文里的代码块、图表和打字动画。
const assistantHtmlCache = new WeakMap();
function paintAssistant(el, msg, conv) {
  const provider = msg.provider || (/^deepseek-/i.test(msg.model || '') ? 'DeepSeek' : 'AI');
  const name = el.querySelector('.provider-name');
  if (name.textContent !== provider) name.textContent = provider;
  const modelTag = el.querySelector('.model-tag');
  if (modelTag.textContent !== (msg.model || '')) modelTag.textContent = msg.model || '';

  const reasoning = el.querySelector('.reasoning');
  const reasoningBody = el.querySelector('.reasoning-body');
  const hasReasoning = !!(msg.reasoning && msg.reasoning.trim());

  if (hasReasoning) {
    reasoning.classList.remove('hidden');
    const isThinking = !!(msg.pending && msg.reasoningStartedAt && !msg.reasoningEndedAt && !msg.content);
    reasoning.classList.toggle('is-thinking', isThinking);
    if (reasoningBody.textContent !== msg.reasoning) {
      reasoningBody.textContent = msg.reasoning;
    }
    const summaryEl = reasoning.querySelector('summary');
    const summaryText = buildReasoningSummary(msg);
    if (summaryEl.textContent !== summaryText) summaryEl.textContent = summaryText;

    if (msg.pending && !msg.content) {
      if (!reasoning.open) reasoning.setAttribute('open', '');
    } else if (msg.content) {
      if (reasoning.open) reasoning.removeAttribute('open');
    }

    reasoningBody.classList.toggle('streaming', !!msg.pending && !msg.content);
    if (msg.pending && !msg.content) {
      reasoningBody.scrollTop = reasoningBody.scrollHeight;
    }

    if (msg.pending && msg.reasoningStartedAt && !msg.reasoningEndedAt) {
      startReasoningTimer();
    }
  } else {
    reasoning.classList.add('hidden');
    reasoning.classList.remove('is-thinking');
    reasoningBody.textContent = '';
    reasoningBody.classList.remove('streaming');
  }

  const contentEl = el.querySelector('.msg-content');
  contentEl.classList.toggle('streaming', !!msg.pending);
  const htmlKey = msg.content ? 'content:' + msg.content
    : msg.pending ? 'pending' : msg.error ? 'error' : msg.stopped ? 'stopped' : 'empty';
  if (assistantHtmlCache.get(contentEl) !== htmlKey) {
    assistantHtmlCache.set(contentEl, htmlKey);
    if (msg.content) {
      // 流式半截内容不进入 Markdown 缓存，只缓存完成后的回答供补载/重排复用。
      contentEl.innerHTML = renderMarkdown(msg.content, !!msg.pending);
      // 代码块里可能有 mermaid 图，交给 diagram.js 渲染（有缓存，重复重画不会重复渲染）
      if (typeof diagramRenderIn === 'function') diagramRenderIn(contentEl);
    } else if (msg.pending) {
      contentEl.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    } else if (msg.error) {
      contentEl.innerHTML = '';
    } else if (msg.stopped) {
      contentEl.innerHTML = '';
    } else {
      contentEl.innerHTML = '<span class="muted">（无内容）</span>';
    }
  }

  const status = el.querySelector('.msg-status');
  let statusHtml = '';
  if (msg.pending) {
    if (msg.phase === 'searching') {
      const info = msg.searchInfo || {};
      statusHtml = '<span class="search-live"><i></i>' +
        escapeHtml(info.text || '正在联网搜索…') + '</span>';
    } else {
      statusHtml = '正在生成…';
    }
  } else if (msg.error) {
    statusHtml = '<span class="error-text">✕ ' + escapeHtml(msg.error) + '</span>';
  } else if (msg.stopped) {
    statusHtml = '已停止生成';
  }
  if (assistantHtmlCache.get(status) !== 'status:' + statusHtml) {
    assistantHtmlCache.set(status, 'status:' + statusHtml);
    status.innerHTML = statusHtml;
  }

  const actions = el.querySelector('.msg-actions');
  if (actions) {
    actions.classList.toggle('hidden', !!msg.pending || !msg.content);
  }
}

function getMessageEl(id) {
  return getMessageElIn(document, id);
}

function getMessageElIn(root, id) {
  if (!root) return null;
  return root.querySelector('.pane-messages .msg[data-id="' + CSS.escape(id) + '"]');
}

function updateAssistantElement(msg) {
  const el = getMessageEl(msg.id);
  if (!el) return;
  paintAssistant(el, msg, convForElement(el) || getActiveConv());
}

// 只更新指定窗格里的助手消息；找不到节点时返回 false，由调用方决定是否重建
function updateAssistantElementInPane(index, msg, conv) {
  const root = paneElOf(index);
  const el = root && getMessageElIn(root, msg.id);
  if (!el) return false;
  paintAssistant(el, msg, conv || convForElement(el) || getActiveConv());
  return true;
}

/* ---------- 滚动控制 ---------- */

function paneViewportOf(index) {
  return paneQueryIn(typeof index === 'number' ? index : activePane, '.pane-viewport');
}

function scrollToBottom(force, paneIndex) {
  const viewport = paneViewportOf(paneIndex);
  if (!viewport) return;
  if (force) {
    const targetPane = typeof paneIndex === 'number' ? paneIndex : activePane;
    paneNavigationLocks[targetPane] = null;
    viewport.scrollTop = viewport.scrollHeight;
    return;
  }
  const maxScroll = viewport.scrollHeight - viewport.clientHeight;
  if (maxScroll <= 0) return;
  if (maxScroll - viewport.scrollTop > 150) return; // 用户已上滚，不打扰
  viewport.scrollTop = maxScroll;
}

/**
 * 切换对话时「一定要」滚到底部：先立即滚一次，再在下一帧 / 80ms / 420ms 各补一次。
 * 后两次是给异步内容（mermaid 图表、字体、代码块）留的余量——
 * 它们渲染完会把页面撑高，只滚一次的话就会停在半截。
 */
function scrollToBottomHard(paneIndex) {
  const viewport = paneViewportOf(paneIndex);
  if (!viewport) return;
  paneNavigationLocks[paneIndex] = null;
  function stick() {
    viewport.scrollTop = viewport.scrollHeight;
  }
  stick();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(stick);
  setTimeout(stick, 80);
  setTimeout(stick, 420);
}

/**
 * 开始一轮「跟随式滚动」：从当前滚动位置起，最多再跟随约一屏的距离，
 * 超过后就固定在原地，让用户安静地读。回答结束后也绝不会强制跳到最底部。
 */
function beginStreamFollow(convId) {
  let index = activePane;
  if (convId) {
    const found = paneIndexOfConv(convId);
    if (found >= 0) index = found;
  }
  followPane = index;
  const viewport = paneViewportOf(index);
  autoFollow = true;
  if (!viewport) { followLimit = Infinity; return; }
  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  followLimit = maxScroll + viewport.clientHeight;
}

function streamFollowTick() {
  if (!autoFollow) return;
  const viewport = paneViewportOf(followPane);
  if (!viewport) return;
  const maxScroll = viewport.scrollHeight - viewport.clientHeight;
  if (maxScroll <= 0) return;

  // 用户自己往上滚了 → 立即放弃跟随
  if (maxScroll - viewport.scrollTop > 150) {
    autoFollow = false;
    return;
  }

  const target = Math.min(maxScroll, followLimit);
  viewport.scrollTop = target;
  if (target < maxScroll) {
    // 已经跟够一屏了，停下来
    autoFollow = false;
  }
}

function scrollToMessage(msgEl) {
  const index = paneIndexFromEl(msgEl);
  const targetPane = index >= 0 ? index : activePane;
  const viewport = paneViewportOf(targetPane);
  if (!viewport || !msgEl) return;
  const rect = msgEl.getBoundingClientRect();
  const vRect = viewport.getBoundingClientRect();
  const inset = viewport.parentElement.querySelector('.pane-head').offsetHeight + 14;
  const target = viewport.scrollTop + rect.top - vRect.top - inset;
  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const destination = Math.min(maxScroll, Math.max(0, target));
  if (Math.abs(viewport.scrollTop - destination) > 1) {
    paneNavigationLocks[targetPane] = { el: msgEl, to: destination, inset };
  } else {
    paneNavigationLocks[targetPane] = null;
  }
  if (typeof viewport.scrollTo === 'function') {
    viewport.scrollTo({ top: destination, behavior: 'smooth' });
  } else {
    viewport.scrollTop = destination;
  }
  if (paneNavigationLocks[targetPane]) keepNavigationTargetDuringSettle(targetPane, viewport, paneNavigationLocks[targetPane]);
}

// 导航目标是刚插入的消息时，Markdown/代码高亮可能让目标位置在平滑滚动期间再偏移几像素。
// 到达后短暂巡检并校正；锁被用户操作或下一次导航替换时立即退出，绝不和用户抢滚动。
function keepNavigationTargetDuringSettle(index, viewport, lock) {
  if (typeof requestAnimationFrame !== 'function' || !lock.el) return;
  const deadline = performance.now() + 5000;
  let stableFrames = 0;
  function tick() {
    if (paneNavigationLocks[index] !== lock || !lock.el.isConnected || !viewport.isConnected) return;
    if (Math.abs(viewport.scrollTop - lock.to) <= 1) {
      const delta = lock.el.getBoundingClientRect().top - viewport.getBoundingClientRect().top - lock.inset;
      if (Math.abs(delta) > 0.5) {
        const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        const next = Math.min(maxScroll, Math.max(0, viewport.scrollTop + delta));
        if (Math.abs(next - viewport.scrollTop) > 0.5) {
          viewport.scrollTop = next;
          lock.to = next;
          stableFrames = 0;
        } else if (++stableFrames >= 20) return;
      } else if (++stableFrames >= 20) {
        return;
      }
    } else {
      stableFrames = 0;
    }
    if (performance.now() < deadline) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/*
 * 布局宽度变化（例如侧栏开合）会重新换行：文字通常变矮，但图片、图表等
 * 按比例伸缩的内容反而可能变高。不能依赖浏览器的滚动锚定来猜位置：
 *   - 原来就在底部 → 继续钉在底部，别因为内容变高而露出一截空白；
 *   - 原来在读中间 → 记住视口顶部那块正文的位置，重排后把它放回原处。
 * 「底部」和「正文锚点」都由每个窗格在变化前独立判断，互不影响。
 */
const PANE_SCROLL_ANCHOR_SELECTOR = [
  '.pane-messages .msg-content p',
  '.pane-messages .msg-content h1',
  '.pane-messages .msg-content h2',
  '.pane-messages .msg-content h3',
  '.pane-messages .msg-content h4',
  '.pane-messages .msg-content h5',
  '.pane-messages .msg-content h6',
  '.pane-messages .msg-content li',
  '.pane-messages .msg-content pre',
  '.pane-messages .msg-content tr',
  '.pane-messages .msg-content blockquote',
  '.pane-messages .msg-content .code-block',
  '.pane-messages .msg-content .table-wrap',
  '.pane-messages .msg-content .diagram-preview',
  '.pane-messages .msg-content img',
  '.pane-messages .msg.user .msg-content',
  '.pane-messages .msg-name',
  '.pane-messages .msg-status',
  '.pane-messages .msg-actions'
].join(',');

function paneScrollSnapshot(viewport) {
  if (!viewport || !viewport.isConnected) return null;
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return null;

  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const snap = { viewport: viewport, atBottom: maxScroll - viewport.scrollTop <= 2, el: null, top: 0 };
  if (snap.atBottom) return snap;

  // 窗格顶部有一条悬浮标题栏；以它下沿作为「正在读的第一行」。
  const pane = viewport.closest('.pane');
  const head = pane && pane.querySelector('.pane-head');
  const headBottom = head ? head.getBoundingClientRect().bottom : vpRect.top;
  const readingY = Math.max(vpRect.top, headBottom) + 1;
  const box = viewport.querySelector('.pane-messages');
  if (!box) return snap;

  let containing = null;
  let containingArea = Infinity;
  let firstBelow = null;
  let lastAbove = null;
  const candidates = box.querySelectorAll(PANE_SCROLL_ANCHOR_SELECTOR);
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.bottom <= readingY) { lastAbove = el; continue; }
    if (rect.top >= vpRect.bottom) continue;
    if (rect.top <= readingY) {
      // 嵌套时（例如 li 里还有 p）选最贴近当前行的那块正文。
      const area = rect.width * rect.height;
      if (area < containingArea) { containing = el; containingArea = area; }
    } else if (!firstBelow || rect.top < firstBelow.getBoundingClientRect().top) {
      firstBelow = el;
    }
  }
  snap.el = containing || firstBelow || lastAbove;
  if (snap.el) snap.top = snap.el.getBoundingClientRect().top - vpRect.top;
  return snap;
}

function capturePaneScrollAnchors() {
  const list = [];
  for (let i = 0; i < PANE_COUNT; i++) {
    const viewport = paneViewportOf(i);
    const snap = paneScrollSnapshot(viewport);
    if (snap) list.push(snap);
  }
  return list;
}

function restorePaneScrollAnchors(snapshots) {
  if (!Array.isArray(snapshots)) return;
  snapshots.forEach(function (snap) {
    const viewport = snap && snap.viewport;
    if (!viewport || !viewport.isConnected) return;
    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (snap.atBottom) {
      viewport.scrollTop = maxScroll;
      return;
    }
    if (snap.el && viewport.contains(snap.el)) {
      const top = snap.el.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      const delta = top - snap.top;
      if (Math.abs(delta) > 0.5) {
        viewport.scrollTop = Math.min(maxScroll, Math.max(0, viewport.scrollTop + delta));
      }
    }
  });
}

// 原生按内容撑高时，不在每个输入事件中强制读取布局。
const nativeAutoGrow = CSS.supports('field-sizing', 'content');
function autoGrow(target) {
  if (nativeAutoGrow) return;
  const input = target && target.style ? target : activePaneQuery('.pane-input');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 180) + 'px';
}

/* =========================================================
 *  底部按钮 / 状态徽章：单一状态源，彻底杜绝闪烁
 * ========================================================= */

function computeComposerStatus() {
  if (isSearching) {
    return { key: 'searching', text: '联网搜索中…' };
  }
  if (isStreaming) {
    return { key: 'streaming', text: '正在生成…' };
  }

  const p = state && state.pending;
  if (p) {
    if (p.autoPaused) {
      return { key: 'paused', text: p.lastError ? '已暂停 · 可继续重试' : '重试已暂停' };
    }
    if (p.autoRetrying) {
      const n = Number(p.attempt) || 0;
      return { key: 'retrying', text: n > 1 ? '正在重试 · 第 ' + n + ' 次' : '正在重试…' };
    }
    if (isRequesting) {
      return { key: 'sending', text: '正在发送…' };
    }
    if (p.lastError) {
      return { key: 'error', text: '发送失败' };
    }
    return { key: 'idle', text: '' };
  }

  if (isRequesting) {
    return { key: 'sending', text: '正在发送…' };
  }
  return { key: 'idle', text: '' };
}

function renderPaneComposerStatus(index, convId) {
  const root = paneElOf(index);
  const el = root && root.querySelector('.pane-status');
  if (!el) return;
  const p = state && state.pending;
  const relevant = (p && p.conversationId === convId) || (!p && isRequesting && index === activePane);
  const s = relevant ? computeComposerStatus() : { key: 'idle', text: '' };
  const prevKey = el.dataset.statusKey || '';
  const prevText = el.dataset.statusText || '';

  if (s.key === 'idle' || !s.text) {
    if (prevKey !== 'idle') {
      el.dataset.statusKey = 'idle';
      el.dataset.statusText = '';
      el.className = 'pane-status composer-status hidden';
      el.innerHTML = '';
    }
    return;
  }

  if (s.key === prevKey) {
    if (s.text !== prevText) {
      el.dataset.statusText = s.text;
      const t = el.querySelector('.status-text');
      if (t) t.textContent = s.text;
    }
    return;
  }

  el.dataset.statusKey = s.key;
  el.dataset.statusText = s.text;
  el.className = 'pane-status composer-status ' + s.key;
  el.innerHTML = '<span class="status-dot"></span><span class="status-text">' + escapeHtml(s.text) + '</span>';
}

function renderComposerStatus() {
  for (let i = 0; i < state.layout; i++) {
    renderPaneComposerStatus(i, paneConvId(i));
  }
}

/**
 * 底部停止按钮三态：
 *  - 正在生成 / 首次请求中    → 「停止」（红色，可点击，只 abort 当前请求）
 *  - 自动重试循环中           → 「重试中」（淡黄色，不可点击）
 *  - 暂停 / 失败等待用户处理  → 隐藏（取消/恢复完全交给顶部提示条）
 */
function updatePaneStopButton(index, convId) {
  const root = paneElOf(index);
  const stopBtn = root && root.querySelector('.pane-stop');
  if (!stopBtn) return;

  const p = state && state.pending;
  const mine = !!p && p.conversationId === convId;
  const retrying = !!(mine && p.autoRetrying && !p.autoPaused && !isStreaming);
  const canStop = mine && (isStreaming || (isRequesting && !retrying));

  if (canStop) {
    stopBtn.classList.remove('hidden');
    stopBtn.classList.remove('retrying');
    stopBtn.disabled = false;
    if (stopBtn.textContent !== '停止') stopBtn.textContent = '停止';
    stopBtn.title = '停止生成';
  } else if (retrying) {
    stopBtn.classList.remove('hidden');
    stopBtn.classList.add('retrying');
    stopBtn.disabled = true;
    if (stopBtn.textContent !== '重试中') stopBtn.textContent = '重试中';
    stopBtn.title = '正在自动重试，请使用顶部的提示条暂停或放弃';
  } else {
    stopBtn.classList.add('hidden');
    stopBtn.classList.remove('retrying');
    stopBtn.disabled = false;
  }
}

function updateStopButton() {
  for (let i = 0; i < state.layout; i++) {
    updatePaneStopButton(i, paneConvId(i));
  }
}

// 只同步一个窗格的输入区控件；发送/流式期间只调用目标窗格，其他窗格保持原样。
function updatePaneComposer(index) {
  const root = paneElOf(index);
  if (!root) return;
  const p = state && state.pending;
  const conv = paneViewConv(index);
  const input = root.querySelector('.pane-input');
  const sendBtn = root.querySelector('.pane-send');
  if (!input || !sendBtn) return;
  const convId = conv ? conv.id : paneConvId(index);
  const hasDraft = !!input.value.trim() || (index === activePane && pendingFiles.length > 0);
  // 一次只允许一个请求；其他窗格仍保留自己的草稿与可输入外观，
  // 点击发送时由 sendMessage 的 pending 守卫提示，不再让整个工作区一起变灰。
  const busy = (!!p && p.conversationId === convId) || (!p && isRequesting && index === activePane);
  const disabled = busy || !hasDraft;
  if (sendBtn.disabled !== disabled) sendBtn.disabled = disabled;
  updatePaneStopButton(index, convId);
  renderPaneComposerStatus(index, convId);
}

function updateComposerForConv(convId) {
  if (!convId) return;
  const index = paneIndexOfConv(convId);
  if (index >= 0) updatePaneComposer(index);
}

function updateComposerState() {
  for (let i = 0; i < state.layout; i++) {
    updatePaneComposer(i);
  }
}

function loadComposer() {
  const conv = paneViewConv(activePane);
  const input = activePaneQuery('.pane-input');
  if (!input) return;
  input.value = conv ? (conv.draft || '') : '';
  autoGrow(input);
  updatePaneComposer(activePane);
}

function scheduleDraftSave(conv, value) {
  if (conv) conv.draft = typeof value === 'string' ? value : '';
  // 未发送的新对话仅存于内存，输入时无需反复写入整份历史。
  if (!conv || conv === draftConv) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveState, 300);
}

function saveVisibleDrafts() {
  for (let i = 0; i < state.layout; i++) {
    const root = paneElOf(i);
    const input = root && root.querySelector('.pane-input');
    const conv = paneViewConv(i);
    if (input && conv) conv.draft = input.value;
  }
}

// ---------- 顶部状态提示条 ----------

function setBanner(kind, message, actions, count) {
  const el = $('#retryBanner');
  const list = actions || [];
  if (!message) {
    bannerSig = '';
    el.className = 'hidden';
    el.innerHTML = '';
    el.title = '';
    return;
  }
  const sig = (kind || 'info') + '|' + message + '|' +
    list.map(function (a) { return a.action + ':' + a.label; }).join(',');
  if (sig !== bannerSig) {
    bannerSig = sig;
    el.className = 'banner ' + (kind || 'info');
    el.innerHTML =
      '<div class="banner-text">' + message + '</div>' +
      (count != null ? '<span class="banner-count"></span>' : '') +
      list.map(function (a) {
        return '<button type="button" class="banner-btn" data-banner="' + a.action + '">' +
          escapeHtml(a.label) + '</button>';
      }).join('');
  }
  if (count != null) {
    const c = el.querySelector('.banner-count');
    const t = '第 ' + count + ' 次';
    if (c && c.textContent !== t) c.textContent = t;
  }
}

function updateBanner() {
  const p = state.pending;
  if (!p) {
    clearReloadTimers();
    setBanner('', '');
    return;
  }

  if (isStreaming) {
    setBanner('', '');
    return;
  }

  if (!activeApi().apiKey) {
    setBanner('warn', '检测到未完成的请求，请先配置 API Key。', [
      { label: '去配置', action: 'settings' },
      { label: '放弃', action: 'abandon' }
    ]);
    return;
  }

  if (isSearching) {
    setBanner('info', '<span class="banner-spinner"></span>正在联网搜索网页…', [
      { label: '停止', action: 'abandon' }
    ]);
    return;
  }

  if (p.autoRetrying && !p.autoPaused) {
    setBanner(
      'warn',
      '<span class="banner-spinner"></span>正在自动重试 /chat/completions（不刷新页面）',
      [
        { label: '立即重试', action: 'retry' },
        { label: '暂停', action: 'pause' },
        { label: '放弃', action: 'abandon' }
      ],
      p.attempt || 1
    );
    const el = $('#retryBanner');
    if (el) el.title = p.lastError ? '上次错误：' + p.lastError : '连接被重置或中断';
    return;
  }

  if (isRequesting) {
    setBanner('info', '<span class="banner-spinner"></span>正在发送请求…', []);
    return;
  }

  if (p.autoPaused) {
    setBanner('warn', '自动重试已暂停：' + escapeHtml(p.lastError || '等待重试') + '。', [
      { label: '继续重试', action: 'retry' },
      { label: '放弃', action: 'abandon' }
    ]);
    return;
  }

  if (p.lastError) {
    setBanner('error', '发送失败：' + escapeHtml(p.lastError) + '。', [
      { label: '重试', action: 'retry' },
      { label: '放弃', action: 'abandon' }
    ]);
  } else {
    setBanner('info', '检测到未完成的请求，正在准备重试…', [
      { label: '立即重试', action: 'retry' },
      { label: '放弃', action: 'abandon' }
    ]);
  }
}

function renderWebToggle() {
  const api = activeApi();
  const on = api.webSearchEnabled;
  const title = on
    ? '联网搜索已开启：AI 会自己决定搜什么、每个查询搜几个网页，最多 3 轮'
    : '开启联网搜索：让 AI 自己决定搜什么、搜几个网页';
  $$('.pane-web').forEach(function (btn) {
    btn.classList.toggle('hidden', !supportsSearch(api));
    btn.classList.toggle('on', on);
    btn.title = title;
  });
}
