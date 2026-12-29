/* ==========================================================================
 * utils.js ｜ 工具层：与业务无关的小函数
 * --------------------------------------------------------------------------
 * 时间 / 字节 / token 格式化、HTML 转义、随机 id、toast 提示、思考计时
 * 这些函数不直接操作对话数据，所以放在最底层，谁都可以调用
 * ========================================================================== */
'use strict';
// ---------- 基础工具 ----------

function uid(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function num(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function escapeHtml(value) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return map[ch];
  });
}

function makeTitle(text) {
  let title = String(text || '').replace(/\s+/g, ' ').trim();
  if (!title) return '新对话';
  if (title.length > 24) title = title.slice(0, 24) + '…';
  return title;
}

function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/[#>*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return timeFormatter.format(d);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '/' + d.getDate();
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
}

function formatTokens(n) {
  n = Number(n) || 0;
  if (n >= 1024) return (Math.round(n / 1024 * 10) / 10) + 'K';
  return String(n);
}

function formatBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function formatDuration(ms) {
  ms = Math.max(0, Number(ms) || 0);
  if (ms < 1000) return '0.1 秒';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' 秒';
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return m + ' 分 ' + s + ' 秒';
}

function buildReasoningSummary(msg) {
  const started = Number(msg.reasoningStartedAt) || 0;
  const ended = Number(msg.reasoningEndedAt) || 0;
  const hasContent = !!msg.content;
  const isPending = !!msg.pending;

  if (!started) {
    return isPending ? (hasContent ? '正在回答…' : '思考中…') : '思考过程';
  }

  let duration;
  if (ended) {
    duration = Math.max(0, ended - started);
  } else if (isPending) {
    duration = Math.max(0, Date.now() - started);
  } else {
    duration = Math.max(0, (Number(msg.ts) || Date.now()) - started);
  }

  const durText = '用时 ' + formatDuration(duration);
  if (isPending && !hasContent) return '思考中… · ' + durText;
  if (isPending) return '思考完成 · ' + durText;
  return '思考过程 · ' + durText;
}

function startReasoningTimer() {
  if (reasoningTimer) return;
  reasoningTimer = setInterval(refreshReasoningTime, 100);
}

function stopReasoningTimer() {
  if (reasoningTimer) {
    clearInterval(reasoningTimer);
    reasoningTimer = null;
  }
}

function refreshReasoningTime() {
  if (document.hidden) return;
  const conv = state.pending && getConv(state.pending.conversationId);
  const active = conv && conv.messages[conv.messages.length - 1];
  if (!active || !active.pending || !active.reasoningStartedAt || active.reasoningEndedAt) {
    stopReasoningTimer();
    return;
  }
  const el = getMessageEl(active.id);
  if (!el) return;
  const summary = el.querySelector('.reasoning summary');
  if (!summary) return;
  const newText = buildReasoningSummary(active);
  if (summary.textContent !== newText) summary.textContent = newText;
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    el.classList.remove('show');
  }, 2400);
}
