/* ==========================================================================
 * main.js ｜ 入口：整个应用从这里启动
 * --------------------------------------------------------------------------
 * 读取 IndexedDB 状态 → 清掉历史遗留的空对话 → 绑定事件 → 首次渲染
 * 打开页面时默认停在「新对话草稿」：不新建任何侧栏记录，等发消息才入列表
 * init 是 async 的，失败时降级到一份空状态，保证页面还能用
 * ========================================================================== */
'use strict';
// ---------- 启动 ----------

async function init() {
  state = await loadStateAsync();

  // 以前版本每进一次页面就会生成一条空的「新对话」，这里统一清掉；
  // 真正有消息（或存有草稿文字）的对话保留。有未完成请求时不能动它。
  state.conversations = state.conversations.filter(function (c) {
    return c.messages.length > 0 || (c.draft || '').trim() !== '';
  });
  if (state.pending && !getConv(state.pending.conversationId)) state.pending = null;

  // 窗格是运行时状态：刷新后先全部空着；单窗口给一个新对话草稿，
  // 上次请求没收尾时把它放回第一个窗格继续
  workspaceInit();
  paneIds = [null, null, null, null];
  activePane = 0;
  draftPane = -1;
  draftConv = null;
  if (state.pending) {
    paneIds[0] = state.pending.conversationId;
    state.activeId = state.pending.conversationId;
  } else {
    state.activeId = null;
    if (state.layout === 1) {
      draftPane = 0;
      ensureDraftConv();
    }
  }
  themeApply(state.theme, false);

  bindEvents();
  renderAll();
  loadComposer();
  renderPendingFiles();
  renderWebToggle();

  if (state.pending) {
    if (!activeApi().apiKey) {
      updateBanner();
      updateComposerState();
      setTimeout(openApiModal, 300);
    } else if (state.pending.autoPaused) {
      updateBanner();
      updateComposerState();
    } else {
      state.pending.autoRetrying = true;
      updateBanner();
      updateComposerState();
      setTimeout(function () {
        if (state.pending && !state.pending.autoPaused && !isRequesting) performRequest({ auto: true });
      }, 200);
    }
  } else {
    setTimeout(function () {
      const input = activePaneQuery('.pane-input');
      if (input) input.focus();
    }, 100);
  }
}

init().catch(function (err) {
  console.error('初始化失败', err);
  try {
    state = normalizeState({}, false);
    state.activeId = null;
    workspaceInit();
    paneIds = [null, null, null, null];
    activePane = 0;
    draftPane = -1;
    draftConv = null;
    if (state.layout === 1) {
      draftPane = 0;
      ensureDraftConv();
    }
    themeApply(state.theme, false);
    bindEvents();
    renderAll();
    loadComposer();
  } catch (e) {
    console.error(e);
  }
});
