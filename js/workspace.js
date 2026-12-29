/* ==========================================================================
 * workspace.js ｜ 多窗口布局：窗格的建立、焦点、对话分配与侧栏折叠
 * --------------------------------------------------------------------------
 * 1. 屏幕最多 4 个窗格，布局由 state.layout（1/2/3/4）决定
 * 2. 每个窗格显示哪个对话记在内存的 paneIds 数组里（不写进存档，
 *    所以刷新页面后窗格是空的，由用户拖入；单窗口时默认给一个新对话草稿）
 * 3. 桌面侧栏开关悬停时从边缘浮出，点击切换，收起状态记在 localStorage。
 *    窄屏使用左上角抽屉按钮，展开状态与桌面独立。
 * ========================================================================== */
'use strict';

const SIDEBAR_STORAGE_KEY = 'ds-sidebar-collapsed';
const drawerLayout = window.matchMedia('(max-width: 880px)');

function paneElOf(index) {
  return paneEls[index] || document.querySelector('.pane[data-pane="' + index + '"]');
}

function paneQueryIn(index, selector) {
  const root = paneElOf(index);
  return root ? root.querySelector(selector) : null;
}

function activePaneEl() {
  return paneElOf(activePane);
}

function activePaneQuery(selector) {
  return paneQueryIn(activePane, selector);
}

function paneConvOf(index) {
  return paneIds[index] ? getConv(paneIds[index]) : null;
}

// 窗格当前实际显示的对话（真实对话或新对话草稿）
function paneViewConv(index) {
  if (paneIds[index]) return getConv(paneIds[index]);
  if (draftPane === index) return ensureDraftConv();
  return null;
}

function paneConvId(index) {
  if (paneIds[index]) return paneIds[index];
  if (draftPane === index) return ensureDraftConv().id;
  return null;
}

function paneIndexOfConv(convId) {
  if (!convId) return -1;
  const limit = state ? state.layout : 1;
  for (let i = 0; i < limit; i++) {
    if (paneIds[i] === convId) return i;
  }
  if (draftConv && draftConv.id === convId && draftPane >= 0 && draftPane < limit) return draftPane;
  return -1;
}

function paneIndexFromEl(el) {
  const pane = el && el.closest ? el.closest('.pane') : null;
  return pane ? Number(pane.dataset.pane) : -1;
}

function convForElement(el) {
  const index = paneIndexFromEl(el);
  return index >= 0 ? paneViewConv(index) : null;
}

function workspaceInit() {
  const ws = $('#workspace');
  if (!ws) return;
  const tpl = $('#paneTemplate');
  const sections = $$('#workspace .pane');
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    section.innerHTML = '';
    if (tpl && tpl.content) section.appendChild(tpl.content.cloneNode(true));
  }
  paneEls = Array.prototype.slice.call(sections);
  try {
    sidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch (err) {
    sidebarCollapsed = false;
  }
  sidebarCollapsedApply();
  workspaceRenderLayoutSwitcher();
}

function workspaceRenderLayoutSwitcher() {
  const buttons = $$('#layoutSwitcher .layout-btn');
  for (let i = 0; i < buttons.length; i++) {
    const active = Number(buttons[i].dataset.layout) === state.layout;
    buttons[i].classList.toggle('is-active', active);
    buttons[i].setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

// 只负责“焦点”和轻量状态，不重建消息 DOM（拖动/点击时调用很频繁）
function workspaceFocusPane(index) {
  const limit = state ? state.layout : 1;
  if (index < 0 || index >= limit) return;
  const changed = activePane !== index;
  if (!changed && state.activeId === (paneIds[index] || null)) return;
  activePane = index;
  state.activeId = paneIds[index] || null;
  for (let i = 0; i < PANE_COUNT; i++) {
    const el = paneElOf(i);
    if (el) el.classList.toggle('is-active', i === index);
  }
  const items = $$('#conversationList .conv-item');
  for (let i = 0; i < items.length; i++) {
    items[i].classList.toggle('active', !!state.activeId && items[i].dataset.id === state.activeId);
  }
  if (changed && typeof clearPendingFiles === 'function') clearPendingFiles();
  if (typeof renderPendingFiles === 'function') renderPendingFiles();
  if (typeof updateComposerState === 'function') updateComposerState();
}

function workspaceAssignConv(paneIndex, convId) {
  if (paneIndex < 0 || paneIndex >= state.layout || !convId) return false;
  const conv = getConv(convId);
  if (!conv) return false;

  // 同一个对话只能在一个窗格里显示：先把它从其他窗格移除
  for (let i = 0; i < PANE_COUNT; i++) {
    if (paneIds[i] === convId) paneIds[i] = null;
  }
  if (draftPane === paneIndex) {
    draftPane = -1;
    draftConv = null;
  }
  paneIds[paneIndex] = convId;
  activePane = paneIndex;
  state.activeId = convId;
  if (typeof clearPendingFiles === 'function') clearPendingFiles();
  saveState();
  if (typeof renderAll === 'function') renderAll({ preserveMessages: true });
  if (typeof loadComposer === 'function') loadComposer();
  if (typeof scrollToBottomHard === 'function') scrollToBottomHard(paneIndex);
  const input = paneQueryIn(paneIndex, '.pane-input');
  if (input) input.focus();
  return true;
}

function workspaceClearPane(index) {
  if (paneIds[index]) paneIds[index] = null;
  if (draftPane === index) {
    draftPane = -1;
    draftConv = null;
  }
  if (state.layout === 1 && index === 0) {
    draftPane = 0;
    draftConv = makeConversation();
    state.activeId = null;
  } else if (activePane === index) {
    state.activeId = null;
  }
  if (typeof clearPendingFiles === 'function') clearPendingFiles();
  saveState();
  if (typeof renderAll === 'function') renderAll({ preserveMessages: true });
  if (typeof loadComposer === 'function') loadComposer();
}

function workspaceSetLayout(value) {
  const next = Math.max(1, Math.min(4, Math.round(Number(value) || 1)));
  // 换列数/行数会让各窗格重新换行，消息总高度随之变化：
  // 先记下每个窗格是「贴底」还是「停在正文某处」，把变更前的状态带到新布局里。
  const scrollSnapshots = typeof capturePaneScrollAnchors === 'function'
    ? capturePaneScrollAnchors()
    : null;
  state.layout = next;
  // 被隐藏的窗格不再保留对话，否则同一个对话会“藏在”看不见的格子里
  for (let i = next; i < PANE_COUNT; i++) {
    paneIds[i] = null;
    paneMessageWindows[i] = null;
    if (paneRailRafs[i] && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paneRailRafs[i]);
    paneRailRafs[i] = null;
    paneNavigationLocks[i] = null;
  }
  if (draftPane >= next) {
    draftPane = -1;
    draftConv = null;
  }
  if (activePane >= next) activePane = next - 1;
  state.activeId = paneIds[activePane] || null;
  if (draftPane === activePane) state.activeId = null;
  // 只剩一个窗口、里面又没内容时，给一个新的空白对话（欢迎页 + 输入框）
  if (next === 1 && !paneIds[0] && draftPane < 0) {
    draftPane = 0;
    draftConv = makeConversation();
    state.activeId = null;
  }
  saveState();
  // 布局切换不会改对话内容；保留消息 DOM，避免滚动位置归零或流式更新的节点被替换。
  if (typeof renderAll === 'function') renderAll({ preserveMessages: true });
  if (typeof loadComposer === 'function') loadComposer();
  if (scrollSnapshots) restorePaneScrollAnchors(scrollSnapshots);
  if (typeof updateRailActive === 'function') updateRailActive();
  const input = activePaneQuery('.pane-input');
  if (input) input.focus();
}

// 导入 / 清空 / 换数据后，把窗格恢复成初始状态
function workspaceResetForState() {
  paneIds = [null, null, null, null];
  paneMessageWindows = [null, null, null, null];
  paneNavigationLocks = [null, null, null, null];
  for (let i = 0; i < PANE_COUNT; i++) {
    if (paneRailRafs[i] && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paneRailRafs[i]);
  }
  paneRailRafs = [null, null, null, null];
  activePane = 0;
  draftPane = -1;
  draftConv = null;
  state.activeId = null;
  if (state.layout === 1) {
    draftPane = 0;
    ensureDraftConv();
  }
}

function sidebarCollapsedApply() {
  const app = $('#app');
  if (app) {
    // 宽度一变，各窗格都会重排。先记下「贴底」还是「正在读哪块正文」，
    // 切换 class 触发重排后立刻还原，避免浏览器滚动锚定把底部对话顶上去。
    const layoutWillChange = app.classList.contains('sidebar-collapsed') !== sidebarCollapsed;
    const scrollSnapshots = layoutWillChange && typeof capturePaneScrollAnchors === 'function'
      ? capturePaneScrollAnchors()
      : null;
    app.classList.toggle('sidebar-collapsed', sidebarCollapsed);
    if (scrollSnapshots) restorePaneScrollAnchors(scrollSnapshots);
  }
  syncSidebarToggle();
}

function syncSidebarToggle() {
  const btn = $('#sidebarToggle');
  const open = drawerLayout.matches ? $('#sidebar').classList.contains('open') : !sidebarCollapsed;
  btn.setAttribute('aria-label', open ? '收起侧边栏' : '展开侧边栏');
  btn.setAttribute('aria-expanded', String(open));
}

function sidebarToggleClick() {
  if (drawerLayout.matches) {
    const sidebar = $('#sidebar');
    const overlay = $('#sidebarOverlay');
    if (sidebar && sidebar.classList.contains('open')) {
      if (typeof closeSidebar === 'function') closeSidebar();
    } else {
      if (sidebar) sidebar.classList.add('open');
      if (overlay) overlay.classList.add('show');
      syncSidebarToggle();
    }
    return;
  }
  sidebarCollapsed = !sidebarCollapsed;
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
  } catch (err) { /* file:// 下可能被禁，忽略 */ }
  sidebarCollapsedApply();
}
