/* ==========================================================================
 * ui.js ｜ 交互层：弹窗、设置表单、数据管理、复制、事件绑定
 * --------------------------------------------------------------------------
 * 所有 addEventListener 都集中在这个文件里：想知道“点一下发生了什么”，
 * 从 bindEvents() 里按 id 找就行
 * ========================================================================== */
'use strict';
// ---------- 对话操作 ----------

function selectConversation(id) {
  if (!id) {
    closeSidebar();
    return;
  }
  saveVisibleDrafts();
  closeSidebar();

  // 已经在某个窗格里显示了：直接切焦点过去，不重复加载
  const existing = paneIndexOfConv(id);
  if (existing >= 0) {
    workspaceFocusPane(existing);
    loadComposer();
    scrollToBottomHard(existing);
    setTimeout(function () {
      const input = paneQueryIn(existing, '.pane-input');
      if (input) input.focus();
    }, 50);
    return;
  }

  // 否则放进当前焦点窗格；单窗口时就是原来的“切换对话”
  workspaceAssignConv(activePane, id);
  setTimeout(function () {
    const input = activePaneQuery('.pane-input');
    if (input) input.focus();
  }, 50);
}

function createNewConversation() {
  if (state.pending) {
    toast('请先完成或放弃当前请求');
    return;
  }
  // 只切到「草稿态」的新对话：不写进 state.conversations，
  // 侧边栏不会多出一条空记录，等真正发出第一条消息时才由 sendMessage 转正
  startNewChat();
  closeSidebar();
  clearPendingFiles();
  renderAll();
  loadComposer();
  scrollToBottom(true, activePane);
  setTimeout(function () {
    const input = activePaneQuery('.pane-input');
    if (input) input.focus();
  }, 50);
}

function togglePin(id) {
  const conv = getConv(id);
  if (!conv) return;
  conv.pinned = !conv.pinned;
  saveState();
  renderConversationList();
  if (paneIndexOfConv(conv.id) >= 0) renderHeader(conv);
  toast(conv.pinned ? '已置顶对话' : '已取消置顶');
}

function openRenameModal(id) {
  const conv = getConv(id || state.activeId);
  if (!conv) return;
  renameTargetId = conv.id;
  $('#renameInput').value = conv.title || '新对话';
  openModal('renameModal');
  setTimeout(function () {
    const input = $('#renameInput');
    input.focus();
    input.select();
  }, 60);
}

function saveRename() {
  const conv = renameTargetId ? getConv(renameTargetId) : null;
  if (!conv) {
    closeModal('renameModal');
    return;
  }
  const title = $('#renameInput').value.trim().slice(0, 80);
  if (!title) {
    toast('标题不能为空');
    return;
  }
  conv.title = title;
  conv.updatedAt = Date.now();
  saveState();
  closeModal('renameModal');
  renderConversationList();
  renderHeader(conv);
  toast('标题已更新');
}

function deleteConversationById(id) {
  const conv = getConv(id);
  if (!conv) return;
  if (state.pending && state.pending.conversationId === id) {
    toast('该对话有请求待处理，请先停止或放弃');
    return;
  }
  if (!confirm('删除对话“' + (conv.title || '新对话') + '”？此操作无法撤销。')) return;
  state.conversations = state.conversations.filter(function (c) { return c.id !== id; });
  for (let i = 0; i < PANE_COUNT; i++) {
    if (paneIds[i] === id) paneIds[i] = null;
  }
  if (draftConv && draftConv.id === id) {
    draftConv = null;
    draftPane = -1;
  }
  if (state.activeId === id) state.activeId = paneIds[activePane] || null;
  if (state.layout === 1 && activePane === 0 && !paneIds[0] && draftPane < 0) {
    draftPane = 0;
    draftConv = makeConversation();
    state.activeId = null;
  }
  ensureConversation();
  saveState();
  clearPendingFiles();
  renderAll();
  loadComposer();
}

function deleteActiveConversation() {
  const conv = paneViewConv(activePane);
  if (!conv || !getConv(conv.id)) return;
  deleteConversationById(conv.id);
}

function closeSidebar() {
  $('#sidebar').classList.remove('open');
  $('#sidebarOverlay').classList.remove('show');
  syncSidebarToggle();
}

// ---------- 设置弹窗 ----------

function openModal(id) {
  const el = $('#' + id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = $('#' + id);
  if (el) el.classList.add('hidden');
  if (id === 'apiModal') {
    apiDrafts = [];
    editingApi = null;
    $('#apiKeyInput').value = '';
  }
}

// 切换服务只修改弹窗内的副本，取消时一起丢弃。
let apiDrafts = [];
let editingApi = null;

function openApiModal() {
  $('#toast').classList.remove('show');
  apiDrafts = state.apiProfiles.map(function (p) { return Object.assign({}, p); });
  showApiDraft(state.activeApiId);
  $('#retryDelayInput').value = state.retryDelaySec;
  $('#autoRetryInput').checked = !!state.autoRetry;
  $('#apiAdvanced').open = false;
  openModal('apiModal');
  $('#apiModal .modal-card').scrollTop = 0;
  $('#apiProvider').focus();
}

function showApiDraft(id) {
  editingApi = apiDrafts.find(function (p) { return p.id === id; });
  const preset = API_PRESETS.find(function (p) { return p.id === id; });
  const provider = $('#apiProvider');
  provider.replaceChildren();
  apiDrafts.forEach(function (p) {
    provider.add(new Option(p.name + (p.apiKey ? '  ·  已填密钥' : ''), p.id));
  });
  provider.value = id;
  $('#apiNameField').classList.toggle('hidden', !!preset);
  $('#apiNameInput').value = editingApi.name;
  const models = $('#modelPresets');
  models.replaceChildren();
  if (preset) preset.models.forEach(function (m) { models.add(new Option(m, m)); });
  models.add(new Option('自定义模型 ID…', ''));
  models.classList.toggle('hidden', !preset);
  const isPreset = preset && preset.models.includes(editingApi.model);
  models.value = isPreset ? editingApi.model : '';
  $('#modelInput').classList.toggle('hidden', !!isPreset);
  $('#modelInput').value = isPreset ? '' : editingApi.model;
  $('#providerHint').textContent = (preset && preset.hint) || '';
  $('#baseUrlInput').value = editingApi.baseUrl;
  $('#resetUrlBtn').classList.toggle('hidden', !preset);
  $('#apiUrlHint').textContent = supportsSearch(editingApi)
    ? '支持完整的 /chat/completions 地址。开启联网需接口支持 /v1/tools/search。'
    : '支持 OpenAI 兼容的 Base URL 或完整的 /chat/completions 地址。';
  $('#apiKeyInput').type = 'password';
  $('#apiKeyInput').value = editingApi.apiKey;
  $('#toggleKeyBtn').textContent = '显示';
  $('#sendReasoningInput').checked = editingApi.sendReasoningEffort;
}

function readApiDraft() {
  const preset = API_PRESETS.find(function (p) { return p.id === editingApi.id; });
  if (!preset) editingApi.name = $('#apiNameInput').value.trim() || '自定义接口';
  editingApi.model = $('#modelPresets').value || $('#modelInput').value.trim();
  editingApi.baseUrl = $('#baseUrlInput').value.trim() || (preset ? preset.baseUrl : '');
  editingApi.apiKey = $('#apiKeyInput').value.trim();
  editingApi.sendReasoningEffort = $('#sendReasoningInput').checked;
}

function checkApiOrigin() {
  // 换域名时不把已保存的密钥自动带给另一个服务。
  if (!editingApi.apiKey || $('#apiKeyInput').value !== editingApi.apiKey) return;
  const preset = API_PRESETS.find(function (p) { return p.id === editingApi.id; });
  const next = $('#baseUrlInput').value.trim() || (preset && preset.baseUrl);
  try {
    if (parseApiUrl(next).origin === parseApiUrl(editingApi.baseUrl).origin) return;
  } catch (e) {}
  $('#apiKeyInput').value = '';
  toast('接口域名或协议已变更，请重新填写密钥');
}

function saveApiSettings() {
  if (isRequesting) { toast('请等待当前请求结束或停止生成后再保存'); return; }
  readApiDraft();
  for (const profile of apiDrafts) {
    let field = '';
    try { parseApiUrl(profile.baseUrl); } catch (e) { field = '#baseUrlInput'; }
    if (!field && !profile.model) field = '#modelInput';
    if (field) {
      showApiDraft(profile.id);
      $(field).focus();
      toast(profile.name + (field === '#modelInput' ? '：请填写模型 ID' : '：请填写有效的接口地址'));
      return;
    }
  }
  const previous = activeApi();
  const switched = previous.id !== editingApi.id || previous.baseUrl !== editingApi.baseUrl ||
    previous.model !== editingApi.model;
  state.apiProfiles = apiDrafts;
  state.activeApiId = editingApi.id;
  state.retryDelaySec = Math.round(num($('#retryDelayInput').value, 0.2, 0.1, 60) * 10) / 10;
  state.autoRetry = $('#autoRetryInput').checked;
  if (state.pending && (switched || !editingApi.apiKey || !state.autoRetry)) {
    clearReloadTimers();
    state.pending.autoRetrying = false;
    state.pending.autoPaused = true;
  }
  flushState();
  closeModal('apiModal');
  renderAll({ preserveMessages: true });
  toast('已保存 · ' + activeApi().name + ' / ' + activeApi().model);

  if (state.pending && !state.pending.autoPaused && previous.apiKey !== activeApi().apiKey) {
    scheduleAutoRetry();
  }
}

function updateEffortButtons() {
  $$('#effortGroup button').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.effort === selectedEffort);
  });
}

function updateTokenPresets() {
  const value = String(parseInt($('#convMaxTokens').value, 10) || '');
  $$('#tokenPresets button').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.token === value);
  });
}

function openConvSettings() {
  const conv = getViewConv();
  if (!conv) return;
  const s = conv.settings;
  $('#convModalScope').textContent = '「' + (conv.title || '新对话') + '」';
  $('#convSystem').value = s.systemPrompt || '';
  $('#convTemp').value = s.temperature;
  $('#convTopP').value = s.topP;
  $('#convMaxTokens').value = s.maxTokens;
  $('#convHistory').value = s.historyRounds;
  selectedEffort = s.reasoningEffort || 'medium';
  updateEffortButtons();
  updateTokenPresets();
  openModal('convModal');
}

function saveConvSettings() {
  const conv = getViewConv();
  if (!conv) return;
  conv.settings = normalizeSettings({
    systemPrompt: $('#convSystem').value,
    temperature: $('#convTemp').value,
    topP: $('#convTopP').value,
    maxTokens: $('#convMaxTokens').value,
    historyRounds: $('#convHistory').value,
    reasoningEffort: selectedEffort
  });
  saveState();
  closeModal('convModal');
  renderHeader(conv);
  renderConversationList();
  toast('已保存「' + (conv.title || '新对话') + '」的对话参数');
}

function resetConvSettingsForm() {
  $('#convSystem').value = DEFAULT_CONV_SETTINGS.systemPrompt;
  $('#convTemp').value = DEFAULT_CONV_SETTINGS.temperature;
  $('#convTopP').value = DEFAULT_CONV_SETTINGS.topP;
  $('#convMaxTokens').value = DEFAULT_CONV_SETTINGS.maxTokens;
  $('#convHistory').value = DEFAULT_CONV_SETTINGS.historyRounds;
  selectedEffort = DEFAULT_CONV_SETTINGS.reasoningEffort;
  updateEffortButtons();
  updateTokenPresets();
}

// ---------- 数据管理 ----------

function openDataModal() {
  let bytes = 0;
  try {
    bytes = new Blob([JSON.stringify(state)]).size;
  } catch (err) {}
  const messageCount = state.conversations.reduce(function (sum, c) {
    return sum + c.messages.length;
  }, 0);
  $('#dataStat').innerHTML = '' +
    '<div class="data-cell"><b>' + state.conversations.length + '</b><span>个对话</span></div>' +
    '<div class="data-cell"><b>' + messageCount + '</b><span>条消息</span></div>' +
    '<div class="data-cell"><b>' + (bytes / 1024).toFixed(1) + '</b><span>KB 数据体积</span></div>';
  openModal('dataModal');
}

function exportData() {
  const copy = JSON.parse(JSON.stringify(state));
  copy.pending = null;
  const blob = new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'deepseek-chat-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  toast('备份已导出（包含全部 API Key）');
}

async function importDataFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.conversations)) {
      throw new Error('文件格式不正确：缺少 conversations');
    }
    if (!confirm('导入将覆盖当前所有对话、参数和 API Key，是否继续？')) return;
    state = normalizeState(parsed, false);
    flushState();
    workspaceResetForState();
    ensureConversation();
    renderAll();
    loadComposer();
    closeModal('dataModal');
    toast('数据导入成功');
  } catch (err) {
    alert('导入失败：' + (err.message || err));
  }
}

async function clearAllData() {
  if (!confirm('确定清空全部对话、参数和 API Key 吗？此操作无法撤销。')) return;
  clearTimeout(draftTimer);
  clearTimeout(saveTimer);
  saveTimer = null;
  await persistChain;
  try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}
  try { await idbDelete(DB_KEY); } catch (e) { console.warn(e); }
  state = normalizeState({}, false);
  workspaceResetForState();
  ensureConversation();
  clearPendingFiles();
  renderAll();
  loadComposer();
  closeModal('dataModal');
  toast('本地数据已清空');
}

// ---------- 复制 ----------

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    return ok;
  }
}

// ---------- 事件绑定 ----------

function hasFileDrag(e) {
  const dt = e.dataTransfer;
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  return types.indexOf('Files') >= 0;
}

// 右侧迷你历史点：整条 rail 是一个连续区域，按鼠标 Y 位置找最近的点
function railNearestItem(rail, clientY) {
  if (!rail) return null;
  const items = $$('.rail-item', rail);
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const dist = Math.abs((r.top + r.height / 2) - clientY);
    if (dist < bestDist) { bestDist = dist; best = items[i]; }
  }
  return best;
}

let hoveredRail = null;
let hoveredItem = null;

function railSetHover(rail, item) {
  if (hoveredItem === item && hoveredRail === rail) return;
  if (hoveredItem) hoveredItem.classList.remove('is-hover');
  if (hoveredRail !== rail && hoveredRail) hoveredRail.classList.remove('has-hover');
  hoveredRail = rail;
  hoveredItem = item;
  if (rail) rail.classList.toggle('has-hover', !!item);
  if (item) item.classList.add('is-hover');
}

function railClearHover() {
  railSetHover(null, null);
}

function bindEvents() {
  function syncMotion() {
    document.documentElement.classList.toggle('motion-paused', document.hidden || !document.hasFocus());
  }
  document.addEventListener('visibilitychange', syncMotion);
  window.addEventListener('blur', syncMotion);
  window.addEventListener('focus', syncMotion);
  syncMotion();
  const newChatBtn = $('#newChatBtn');
  if (newChatBtn) newChatBtn.addEventListener('click', createNewConversation);
  const searchInput = $('#searchInput');
  let searchTimer;
  if (searchInput) searchInput.addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderConversationList, 120);
  });

  const convList = $('#conversationList');
  convList.addEventListener('click', function (e) {
    const pinBtn = e.target.closest('[data-pin]');
    if (pinBtn) { e.stopPropagation(); togglePin(pinBtn.dataset.pin); return; }
    const renameBtn = e.target.closest('[data-rename]');
    if (renameBtn) { e.stopPropagation(); openRenameModal(renameBtn.dataset.rename); return; }
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); deleteConversationById(del.dataset.del); return; }
    const item = e.target.closest('.conv-item');
    if (item) selectConversation(item.dataset.id);
  });
  // 侧栏对话拖到窗格
  convList.addEventListener('dragstart', function (e) {
    const item = e.target.closest('.conv-item');
    if (!item) return;
    dragConvId = item.dataset.id;
    item.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', dragConvId);
      e.dataTransfer.effectAllowed = 'copy';
    }
  });
  convList.addEventListener('dragend', function (e) {
    const item = e.target.closest('.conv-item');
    if (item) item.classList.remove('dragging');
    dragConvId = null;
  });

  const apiBtn = $('#apiSettingsBtn');
  if (apiBtn) apiBtn.addEventListener('click', openApiModal);
  const dataBtn = $('#dataSettingsBtn');
  if (dataBtn) dataBtn.addEventListener('click', openDataModal);
  const themeBtn = $('#themeToggleBtn');
  if (themeBtn) themeBtn.addEventListener('click', themeToggle);
  const sidebarToggle = $('#sidebarToggle');
  if (sidebarToggle) sidebarToggle.addEventListener('click', sidebarToggleClick);
  drawerLayout.addEventListener('change', closeSidebar);
  const overlay = $('#sidebarOverlay');
  if (overlay) overlay.addEventListener('click', closeSidebar);

  const layoutSwitcher = $('#layoutSwitcher');
  if (layoutSwitcher) {
    layoutSwitcher.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-layout]');
      if (!btn) return;
      workspaceSetLayout(btn.dataset.layout);
    });
  }

  const ws = $('#workspace');
  if (ws) {
    ws.addEventListener('pointerdown', function (e) {
      const index = paneIndexFromEl(e.target);
      if (index >= 0) paneNavigationLocks[index] = null;
      if (index >= 0 && index !== activePane) workspaceFocusPane(index);
    });
    ws.addEventListener('wheel', function (e) {
      const index = paneIndexFromEl(e.target);
      if (index >= 0) paneNavigationLocks[index] = null;
    }, { passive: true });
    ws.addEventListener('touchstart', function (e) {
      const index = paneIndexFromEl(e.target);
      if (index >= 0) paneNavigationLocks[index] = null;
    }, { passive: true });
    ws.addEventListener('pointermove', function (e) {
      const rail = e.target.closest ? e.target.closest('.pane-rail') : null;
      if (!rail) { railClearHover(); return; }
      railSetHover(rail, railNearestItem(rail, e.clientY));
    });
    ws.addEventListener('pointerleave', railClearHover);
    ws.addEventListener('pointercancel', railClearHover);
    ws.addEventListener('pointerup', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') railClearHover();
    });
    ws.addEventListener('focusin', function (e) {
      const index = paneIndexFromEl(e.target);
      if (index >= 0 && index !== activePane) workspaceFocusPane(index);
    });
    ws.addEventListener('input', function (e) {
      const input = e.target.closest('.pane-input');
      if (!input) return;
      const index = paneIndexFromEl(input);
      if (index >= 0 && index !== activePane) workspaceFocusPane(index);
      autoGrow(input);
      const conv = paneViewConv(index >= 0 ? index : activePane);
      scheduleDraftSave(conv, input.value);
      updatePaneComposer(index >= 0 ? index : activePane);
    });
    ws.addEventListener('keydown', function (e) {
      const keyPane = paneIndexFromEl(e.target);
      if (keyPane >= 0) paneNavigationLocks[keyPane] = null;
      if (!e.target.closest('.pane-input')) return;
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        sendMessage(e.target.value);
      }
    });
    ws.addEventListener('click', async function (e) {
      const paneRoot = e.target.closest('.pane');
      const paneIdx = paneRoot ? Number(paneRoot.dataset.pane) : -1;

      const titleBtn = e.target.closest('.pane-title');
      if (titleBtn) {
        const conv = paneIds[paneIdx] ? getConv(paneIds[paneIdx]) : null;
        if (conv) openRenameModal(conv.id);
        return;
      }
      const pinBtn = e.target.closest('.pane-pin');
      if (pinBtn) {
        const conv = paneIds[paneIdx] ? getConv(paneIds[paneIdx]) : null;
        if (conv) togglePin(conv.id);
        return;
      }
      const settingsBtn = e.target.closest('.pane-settings');
      if (settingsBtn) {
        workspaceFocusPane(paneIdx);
        openConvSettings();
        return;
      }
      const delBtn = e.target.closest('.pane-delete');
      if (delBtn) {
        const conv = paneIds[paneIdx] ? getConv(paneIds[paneIdx]) : null;
        if (conv) deleteConversationById(conv.id);
        return;
      }
      const clearBtn = e.target.closest('.pane-clear');
      if (clearBtn) {
        if (paneIds[paneIdx] || draftPane === paneIdx) workspaceClearPane(paneIdx);
        return;
      }
      const webBtn = e.target.closest('.pane-web');
      if (webBtn) {
        const api = activeApi();
        if (!supportsSearch(api)) return;
        api.webSearchEnabled = !api.webSearchEnabled;
        saveState();
        renderWebToggle();
        renderHeader(getViewConv());
        toast(api.webSearchEnabled ? '联网搜索已开启' : '联网搜索已关闭');
        return;
      }
      const sendBtn = e.target.closest('.pane-send');
      if (sendBtn) {
        workspaceFocusPane(paneIdx);
        const input = paneQueryIn(paneIdx, '.pane-input');
        sendMessage(input ? input.value : '');
        return;
      }
      const stopBtn = e.target.closest('.pane-stop');
      if (stopBtn) {
        cancelPending(stopBtn.dataset.action);
        return;
      }
      const attachBtn = e.target.closest('.pane-attach');
      if (attachBtn) {
        workspaceFocusPane(paneIdx);
        $('#fileInput').click();
        return;
      }
      const removeBtn = e.target.closest('[data-remove-file]');
      if (removeBtn) {
        pendingFiles = pendingFiles.filter(function (f) { return f.id !== removeBtn.dataset.removeFile; });
        renderPendingFiles();
        return;
      }
      const rail = e.target.closest('.pane-rail');
      if (rail) {
        const railBtn = e.target.closest('.pane-rail [data-msgid]') || railNearestItem(rail, e.clientY);
        if (!railBtn) return;
        const conv = paneIdx >= 0 ? paneViewConv(paneIdx) : null;
        const wasMounted = !!getMessageElIn(paneRoot, railBtn.dataset.msgid);
        // 导航列出全部（最近 20 个）提问，其中较早的节点可能尚未挂载：按批补载到目标出现。
        const el = wasMounted
          ? getMessageElIn(paneRoot, railBtn.dataset.msgid)
          : ensureMessageRendered(paneIdx, conv, railBtn.dataset.msgid);
        if (!el) return;
        autoFollow = false;
        if (wasMounted) {
          scrollToMessage(el);
        } else if (typeof requestAnimationFrame === 'function') {
          // 让新插入的一批先完成一次布局（含同步 Markdown/代码块），再计算跳转目标。
          requestAnimationFrame(function () {
            requestAnimationFrame(function () {
              if (el.isConnected) scrollToMessage(el);
            });
          });
        } else {
          scrollToMessage(el);
        }
        $$('.rail-item', paneRoot).forEach(function (b) {
          b.classList.toggle('active', b === railBtn);
        });
        return;
      }
      const copyBtn = e.target.closest('.copy-code');
      if (copyBtn) {
        const block = copyBtn.closest('.code-block');
        const codeEl = block && block.querySelector('pre code');
        const code = codeEl ? codeEl.textContent : '';
        const label = copyBtn.querySelector('.code-tool-label');
        const original = label ? label.textContent : '';
        const ok = await copyText(code);
        if (label) {
          label.textContent = ok ? '已复制' : '失败';
          setTimeout(function () { label.textContent = original; }, 1200);
        } else {
          copyBtn.textContent = ok ? '已复制' : '复制失败';
          setTimeout(function () { copyBtn.textContent = '复制'; }, 1200);
        }
        return;
      }
      const jumpBtn = e.target.closest('[data-jump-top]');
      if (jumpBtn) {
        const msgEl = jumpBtn.closest('.msg');
        if (msgEl) scrollToMessage(msgEl);
        return;
      }
      const copyMsgBtn = e.target.closest('[data-copy-msg]');
      if (copyMsgBtn) {
        e.preventDefault();
        const msgEl = copyMsgBtn.closest('.msg');
        const conv = paneIdx >= 0 ? paneViewConv(paneIdx) : getActiveConv();
        const msg = (msgEl && conv)
          ? conv.messages.find(function (m) { return m.id === msgEl.dataset.id; })
          : null;
        if (!msg) return;

        const raw = msg.role === 'user'
          ? (userMessageForApi(msg) || String(msg.content || ''))
          : String(msg.content || '');
        if (!raw.trim()) { toast('没有可复制的内容'); return; }

        const ok = await copyText(raw);
        const label = copyMsgBtn.querySelector('span');
        if (label) label.textContent = ok ? '已复制' : '复制失败';
        copyMsgBtn.classList.toggle('copied', ok);
        if (!ok) toast('复制失败，请手动选择文本');
        setTimeout(function () {
          if (label) label.textContent = '复制';
          copyMsgBtn.classList.remove('copied');
        }, 1500);
        return;
      }
      const suggestion = e.target.closest('[data-prompt]');
      if (suggestion) {
        if (paneIdx >= 0) workspaceFocusPane(paneIdx);
        if (!activeApi().apiKey) { openApiModal(); return; }
        sendMessage(suggestion.dataset.prompt);
        return;
      }
      const setup = e.target.closest('[data-action="open-api"]');
      if (setup) openApiModal();
    });
    ws.addEventListener('scroll', function (e) {
      const vp = e.target && e.target.closest ? e.target.closest('.pane-viewport') : null;
      if (!vp) return;
      const index = paneIndexFromEl(vp);
      onPaneScroll(index);
      if (!isStreaming) return;
      if (index !== followPane) return;
      const maxScroll = vp.scrollHeight - vp.clientHeight;
      if (maxScroll > 0 && maxScroll - vp.scrollTop > 150) autoFollow = false;
    }, true);

    // 把侧栏的对话拖进窗格
    ws.addEventListener('dragover', function (e) {
      if (hasFileDrag(e) || !dragConvId) return;
      const pane = e.target.closest('.pane');
      if (!pane) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      pane.classList.add('drop-target');
    });
    ws.addEventListener('dragleave', function (e) {
      const pane = e.target.closest('.pane');
      if (!pane) return;
      if (e.relatedTarget && pane.contains(e.relatedTarget)) return;
      pane.classList.remove('drop-target');
    });
    ws.addEventListener('drop', function (e) {
      if (hasFileDrag(e)) return;
      const pane = e.target.closest('.pane');
      if (!pane) return;
      const index = Number(pane.dataset.pane);
      const id = dragConvId || (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '');
      if (!id || !getConv(id)) return;
      e.preventDefault();
      e.stopPropagation();
      dragConvId = null;
      $$('.pane.drop-target').forEach(function (p) { p.classList.remove('drop-target'); });
      workspaceAssignConv(index, id);
    });
  }

  $('#fileInput').addEventListener('change', function (e) {
    const files = e.target.files;
    addFiles(files);
    e.target.value = '';
  });

  window.addEventListener('dragenter', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    if (!document.querySelector('.modal:not(.hidden)')) {
      $('#dropOverlay').classList.remove('hidden');
    }
  });
  window.addEventListener('dragover', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', function (e) {
    if (!hasFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('#dropOverlay').classList.add('hidden');
  });
  window.addEventListener('drop', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#dropOverlay').classList.add('hidden');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      addFiles(e.dataTransfer.files);
    }
  });

  $('#apiProvider').addEventListener('change', function () {
    readApiDraft();
    showApiDraft(this.value);
  });
  $('#modelPresets').addEventListener('change', function () {
    $('#modelInput').classList.toggle('hidden', !!this.value);
    if (!this.value) $('#modelInput').focus();
  });
  $('#addApiBtn').addEventListener('click', function () {
    readApiDraft();
    const custom = normalizeApiProfile({ id: uid('custom') });
    apiDrafts.push(custom);
    showApiDraft(custom.id);
    $('#apiNameInput').select();
  });
  $('#removeApiBtn').addEventListener('click', function () {
    if (!editingApi.id.startsWith('custom_')) return;
    apiDrafts = apiDrafts.filter(function (p) { return p !== editingApi; });
    const current = apiDrafts.find(function (p) { return p.id === state.activeApiId; });
    showApiDraft((current || apiDrafts[0]).id);
  });
  $('#baseUrlInput').addEventListener('change', checkApiOrigin);
  $('#resetUrlBtn').addEventListener('click', function () {
    const preset = API_PRESETS.find(function (p) { return p.id === editingApi.id; });
    $('#baseUrlInput').value = preset.baseUrl;
    checkApiOrigin();
  });
  $('#toggleKeyBtn').addEventListener('click', function () {
    const keyInput = $('#apiKeyInput');
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    this.textContent = show ? '隐藏' : '显示';
  });
  $('#saveApiBtn').addEventListener('click', saveApiSettings);

  $('#effortGroup').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-effort]');
    if (!btn) return;
    selectedEffort = btn.dataset.effort;
    updateEffortButtons();
  });
  $('#tokenPresets').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-token]');
    if (!btn) return;
    $('#convMaxTokens').value = btn.dataset.token;
    updateTokenPresets();
  });
  $('#convMaxTokens').addEventListener('input', updateTokenPresets);
  $('#saveConvBtn').addEventListener('click', saveConvSettings);
  $('#resetConvBtn').addEventListener('click', resetConvSettingsForm);

  $('#renameSaveBtn').addEventListener('click', saveRename);
  $('#renameInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); saveRename(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeModal('renameModal'); }
  });

  $('#exportDataBtn').addEventListener('click', exportData);
  $('#importFile').addEventListener('change', function (e) {
    const file = e.target.files && e.target.files[0];
    importDataFile(file);
    e.target.value = '';
  });
  $('#clearDataBtn').addEventListener('click', clearAllData);

  // 顶部重试提示条：所有与重试相关的操作（立即重试 / 暂停 / 放弃）都在这里
  $('#retryBanner').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-banner]');
    if (!btn) return;
    const action = btn.dataset.banner;
    if (action === 'pause') {
      if (state.pending) {
        state.pending.autoPaused = true;
        state.pending.autoRetrying = false;
        clearReloadTimers();
        saveState();
        updateBanner();
        updateComposerState();
      }
    } else if (action === 'retry') {
      retryPending();
    } else if (action === 'abandon' || action === 'stop') {
      cancelPending(action);
    } else if (action === 'settings') {
      openApiModal();
    }
  });

  document.addEventListener('mousedown', function (e) { modalDownTarget = e.target; });

  document.addEventListener('click', function (e) {
    const closeTarget = e.target.closest('[data-close]');
    if (closeTarget) {
      closeModal(closeTarget.dataset.close);
      modalDownTarget = null;
      return;
    }
    if (e.target.classList && e.target.classList.contains('modal') && modalDownTarget === e.target) {
      closeModal(e.target.id);
    }
    modalDownTarget = null;
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      $$('.modal').forEach(function (m) { closeModal(m.id); });
      closeSidebar();
    }
  });

  window.addEventListener('pagehide', function () {
    saveVisibleDrafts();
    flushState();
  });

  window.addEventListener('beforeunload', function () {
    saveVisibleDrafts();
    flushState();
  });

  // Ctrl/Cmd + S 快速保存
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushState();
      toast('已保存到本地');
    }
  });
}
