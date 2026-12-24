/* ==========================================================================
 * chat.js ｜ 控制层：一次问答的完整流程
 * --------------------------------------------------------------------------
 * 发送前校验 → 写入 pending → 联网搜索 → 流式接收 → 落盘 → 失败重试 / 停止 / 放弃
 * 视图刷新调用 render.js，网络请求调用 api.js，自己不留 HTTP 细节
 * ========================================================================== */
'use strict';
async function performRequest(opts) {
  const auto = !!(opts && opts.auto);
  if (isRequesting) return;
  const pending = state.pending;
  if (!pending) {
    updateBanner();
    updateComposerState();
    return;
  }

  const conv = getConv(pending.conversationId);
  if (!conv) {
    state.pending = null;
    saveState();
    renderAll();
    return;
  }

  if (!state.apiKey) {
    openApiModal();
    updateBanner();
    updateComposerState();
    return;
  }

  clearReloadTimers();
  isRequesting = true;
  isStreaming = false;
  isSearching = false;
  userAborted = false;
  pending.attempt = (Number(pending.attempt) || 0) + 1;

  if (!auto) {
    pending.autoRetrying = false;
    pending.lastError = '';
  }

  let placeholder = conv.messages.find(function (m) {
    return m.role === 'assistant' && m.replyTo === pending.userMessageId;
  });
  const createdPlaceholder = !placeholder;
  const quiet = auto && !!placeholder;

  if (!placeholder) {
    placeholder = {
      id: uid('msg'),
      role: 'assistant',
      content: '',
      reasoning: '',
      ts: Date.now(),
      replyTo: pending.userMessageId,
      model: state.model
    };
    conv.messages.push(placeholder);
  }

  if (!auto) {
    placeholder.content = '';
    placeholder.reasoning = '';
    placeholder.reasoningStartedAt = 0;
    placeholder.reasoningEndedAt = 0;
    placeholder.error = null;
    placeholder.stopped = false;
    placeholder.model = state.model;
    placeholder.pending = true;
  } else if (!quiet) {
    placeholder.content = '';
    placeholder.reasoning = '';
    placeholder.reasoningStartedAt = 0;
    placeholder.reasoningEndedAt = 0;
    placeholder.error = null;
    placeholder.stopped = false;
    placeholder.model = state.model;
    placeholder.pending = true;
  }

  if (!quiet) {
    const viewIndex = paneIndexOfConv(conv.id);
    if (viewIndex >= 0) {
      if (createdPlaceholder) {
        // 首次请求：只把“正在输入”的新助手节点追加到发送它的窗格。
        if (!appendMessageToPane(viewIndex, placeholder, conv)) renderMessages(conv);
      } else if (!updateAssistantElementInPane(viewIndex, placeholder, conv)) {
        // 手动重试已有占位：原地重绘该节点，不重建整个对话。
        renderMessages(conv);
      }
    }
    renderConversationList();
  }
  updateComposerForConv(conv.id);
  updateBanner();

  const controller = new AbortController();
  currentAbort = controller;

  // 本轮生成的自动滚动策略：从当前位置起最多跟随约一屏
  beginStreamFollow(conv.id);

  try {
    // ---- 联网搜索阶段（仅第一次尝试时执行，重试复用结果） ----
    // 模型先规划“搜什么、每个查询几个网页”，搜完再判断够不够，最多 3 轮；
    // 具体搜几个由模型在 count 里决定，客户端只负责执行与总预算。
    const userMsg = conv.messages.find(function (m) { return m.id === pending.userMessageId; });
    const searchQuery = userMsg ? String(userMsg.content || '').trim() : '';
    if (state.webSearchEnabled && userMsg && searchQuery &&
        !userMsg.searchAttempted &&
        !(Array.isArray(userMsg.searchSources) && userMsg.searchSources.length)) {
      userMsg.searchAttempted = true;
      isSearching = true;
      placeholder.phase = 'searching';
      placeholder.searchInfo = { round: 1, pages: 0, text: '正在规划搜索…' };
      if (paneIndexOfConv(conv.id) >= 0) updateAssistantElement(placeholder);
      updateComposerForConv(conv.id);
      updateBanner();

      const reportSearch = function (info) {
        placeholder.searchInfo = info;
        if (paneIndexOfConv(conv.id) >= 0) updateAssistantElement(placeholder);
      };

      try {
        const searchRun = await runAgenticSearch(
          searchQuery,
          userMsg.searchSources || [],
          controller.signal,
          reportSearch
        );
        userMsg.searchSources = searchRun.sources;
        userMsg.searchError = (!searchRun.sources.length && searchRun.errors.length)
          ? searchRun.errors[0]
          : null;
        if (searchRun.sources.length) {
          toast('已联网搜索 ' + searchRun.sources.length + ' 个网页');
        } else if (searchRun.errors.length) {
          toast('联网搜索失败，改为直接回答');
        } else {
          toast('没有找到相关网页，改为直接回答');
        }
      } catch (searchErr) {
        if (searchErr && searchErr.name === 'AbortError') throw searchErr;
        userMsg.searchSources = userMsg.searchSources || [];
        userMsg.searchError = (searchErr && searchErr.message) ? searchErr.message : '搜索失败';
        toast('联网搜索失败，改为直接回答');
      }

      isSearching = false;
      placeholder.phase = 'generating';
      placeholder.searchInfo = null;
      saveState();
      if (paneIndexOfConv(conv.id) >= 0) renderMessages(conv);
      updateComposerForConv(conv.id);
      updateBanner();
    }

    // ---- 正常对话阶段 ----
    let content = '';
    let reasoning = '';
    let lastPaint = 0;
    let streamPaintRaf = 0;

    const onDelta = function (nextContent, nextReasoning) {
      content = nextContent;
      reasoning = nextReasoning;
      placeholder.content = content;
      placeholder.reasoning = reasoning;

      if (reasoning && !placeholder.reasoningStartedAt) {
        placeholder.reasoningStartedAt = Date.now();
        startReasoningTimer();
      }
      if (content && placeholder.reasoningStartedAt && !placeholder.reasoningEndedAt) {
        placeholder.reasoningEndedAt = Date.now();
        stopReasoningTimer();
      }

      if (!isStreaming) {
        isStreaming = true;
        updateBanner();
        updateComposerForConv(conv.id);
      }

      if (placeholder.error || !placeholder.pending) {
        placeholder.error = null;
        placeholder.stopped = false;
        placeholder.pending = true;
        if (paneIndexOfConv(conv.id) >= 0) updateAssistantElement(placeholder);
      }

      const now = performance.now();
      if (now - lastPaint > 60 && !streamPaintRaf) {
        // 流式 Markdown 的重解析/高亮对齐到浏览器绘制帧：一帧最多绘制一次，
        // 不会在高频 token 回调里反复同步排版；最终结果在 await 之后仍会同步补画。
        streamPaintRaf = requestAnimationFrame(function () {
          streamPaintRaf = 0;
          lastPaint = performance.now();
          if (!isStreaming || !placeholder.pending) return;
          if (paneIndexOfConv(conv.id) >= 0) {
            updateAssistantElement(placeholder);
            streamFollowTick();
          }
        });
      }
    };

    const payload = buildRequestPayload(conv, pending.userMessageId);
    const result = await callChatApi(payload, controller.signal, onDelta);
    content = result.content || content;
    reasoning = result.reasoning || reasoning;
    placeholder.content = content;
    placeholder.reasoning = reasoning;

    if (!content && !reasoning) {
      throw new Error('接口返回了空内容（可能被网络设备拦截）');
    }

    placeholder.pending = false;
    placeholder.error = null;
    placeholder.stopped = false;
    placeholder.ts = Date.now();
    if (placeholder.reasoningStartedAt && !placeholder.reasoningEndedAt) {
      placeholder.reasoningEndedAt = placeholder.ts;
    }
    conv.updatedAt = Date.now();
    state.pending = null;
    isStreaming = false;
    autoFollow = false;          // 结束时不强制跳到底部
    stopReasoningTimer();
    saveState();

    if (paneIndexOfConv(conv.id) >= 0) {
      updateAssistantElement(placeholder);
      renderHeader(conv);
    }
    renderConversationList();
    updateBanner();
    updateComposerForConv(conv.id);
  } catch (err) {
    isStreaming = false;
    isSearching = false;
    autoFollow = false;

    if (userAborted) {
      placeholder.pending = false;
      placeholder.stopped = true;
      placeholder.error = null;
      placeholder.ts = Date.now();
      if (placeholder.reasoningStartedAt && !placeholder.reasoningEndedAt) {
        placeholder.reasoningEndedAt = placeholder.ts;
      }
      conv.updatedAt = Date.now();
      state.pending = null;
      stopReasoningTimer();
      saveState();
      if (paneIndexOfConv(conv.id) >= 0) updateAssistantElement(placeholder);
      renderConversationList();
      updateBanner();
      toast('已停止生成');
    } else {
      const message = (err && err.message) ? err.message : '网络请求失败';
      const prevError = placeholder.error;

      placeholder.pending = false;
      placeholder.error = message;
      placeholder.stopped = false;
      placeholder.ts = Date.now();
      if (placeholder.reasoningStartedAt && !placeholder.reasoningEndedAt) {
        placeholder.reasoningEndedAt = placeholder.ts;
      }
      pending.lastError = message;
      pending.lastErrorAt = Date.now();

      if (paneIndexOfConv(conv.id) >= 0) {
        if (prevError !== message) updateAssistantElement(placeholder);
      }
      if (!quiet) renderConversationList();

      if (state.autoRetry && !pending.autoPaused && isRetryableError(err)) {
        scheduleAutoRetry();
      } else {
        pending.autoRetrying = false;
        stopReasoningTimer();
        updateBanner();
      }
    }
  } finally {
    currentAbort = null;
    isStreaming = false;
    isSearching = false;
    isRequesting = false;
    const activeConv = getActiveConv();
    const stillActive = activeConv && activeConv.messages.some(function (m) {
      return m.role === 'assistant' && m.pending && m.reasoningStartedAt && !m.reasoningEndedAt;
    });
    if (!stillActive) stopReasoningTimer();
    updateComposerForConv(conv.id);
    updateBanner();
  }
}

function sendMessage(raw) {
  const files = pendingFiles.slice();
  const text = String(raw || '').trim();
  if (!text && !files.length) return;

  if (state.pending) {
    toast('当前还有请求未完成，请先处理上方提示');
    return;
  }

  if (!state.apiKey) {
    toast('请先配置 API Key');
    openApiModal();
    return;
  }

  let conv = paneViewConv(activePane) || getActiveConv();
  // 草稿态的新对话：到这里（确认要发消息了）才写进列表
  if (!conv || (draftConv && conv.id === draftConv.id)) conv = promoteDraftConv();
  if (!conv) return;

  const userMessage = {
    id: uid('msg'),
    role: 'user',
    content: text,
    attachments: files,
    ts: Date.now()
  };

  conv.messages.push(userMessage);
  if (!conv.title || conv.title === '新对话') {
    conv.title = makeTitle(text || files.map(function (f) { return f.name; }).join('、'));
  }
  conv.draft = '';
  conv.updatedAt = Date.now();

  state.pending = {
    conversationId: conv.id,
    userMessageId: userMessage.id,
    attempt: 0,
    createdAt: Date.now(),
    lastError: '',
    autoPaused: false,
    autoRetrying: false
  };

  saveState();

  const targetPane = activePane;
  const input = paneQueryIn(targetPane, '.pane-input');
  if (input) input.value = '';
  pendingFiles = [];
  renderPendingFiles();
  autoGrow(input);

  // 多窗口时只更新发送消息的窗格：同步窗格状态/标题/导航，
  // 并追加用户消息节点；其余窗格保持原样，不触发整屏重绘。
  renderPaneState(targetPane, conv);
  renderPaneHeader(targetPane, conv);
  if (!appendMessageToPane(targetPane, userMessage, conv)) renderMessages(conv);
  renderPaneRail(targetPane, conv);

  // performRequest 会同步补上助手占位节点，并在该窗格里流式更新。
  performRequest();
  loadComposer();
  scrollToBottom(true, targetPane);
  updateRailActive();
}

/**
 * 「停止」按钮只负责中止正在进行的请求。
 * 取消重试（暂停 / 放弃）统一交给顶部提示条处理。
 */
function stopGeneration() {
  if (!isRequesting || !currentAbort) return;
  userAborted = true;
  try { currentAbort.abort(); } catch (e) {}
  updateBanner();
  updateComposerForConv(state.pending && state.pending.conversationId);
}

function retryPending() {
  const pending = state.pending;
  if (!pending || isRequesting) return;
  clearReloadTimers();
  pending.autoPaused = false;
  pending.autoRetrying = false;
  pending.lastError = '';
  saveState();
  updateBanner();
  updateComposerForConv(pending.conversationId);
  performRequest();
}

function abandonPending() {
  const pending = state.pending;
  if (!pending) return;
  if (isRequesting) return;

  clearReloadTimers();
  const conv = getConv(pending.conversationId);
  if (conv) {
    const placeholder = conv.messages.find(function (m) {
      return m.role === 'assistant' && m.replyTo === pending.userMessageId;
    });
    if (placeholder) {
      if (!placeholder.content && !placeholder.reasoning) {
        conv.messages = conv.messages.filter(function (m) { return m.id !== placeholder.id; });
      } else {
        placeholder.pending = false;
        placeholder.error = '已放弃本次请求';
      }
    }
  }

  state.pending = null;
  isStreaming = false;
  isSearching = false;
  autoFollow = false;
  stopReasoningTimer();
  saveState();
  if (paneIndexOfConv(pending.conversationId) >= 0) {
    const target = getConv(pending.conversationId);
    if (target) renderMessages(target);
  }
  renderConversationList();
  updateBanner();
  updateComposerForConv(pending.conversationId);
  toast('已放弃本次请求');
}

function clearReloadTimers() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryDeadline = 0;
}

function scheduleAutoRetry() {
  const p = state.pending;
  if (!p) return;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const delay = Math.max(100, Math.round((Number(state.retryDelaySec) || 0.2) * 1000));
  p.autoRetrying = true;
  retryDeadline = Date.now() + delay;
  retryTimer = setTimeout(function () {
    retryTimer = null;
    retryDeadline = 0;
    if (!state.pending || isRequesting) return;
    if (state.pending.autoPaused) { updateBanner(); updateComposerForConv(state.pending.conversationId); return; }
    performRequest({ auto: true });
  }, delay);
  updateBanner();
  updateComposerForConv(p.conversationId);
}
