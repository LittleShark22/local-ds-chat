/* ==========================================================================
 * attachments.js ｜ 附件：把本地文本文件读进内存，随消息一起发给模型
 * --------------------------------------------------------------------------
 * 只接受文本类文件，受 config.js 里的数量与体积上限约束
 * 统一成 { id, name, size, lang, text } 结构，方便存盘和拼进 prompt
 * ========================================================================== */
'use strict';
// ---------- 附件 ----------

function fileExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function isTextFile(file) {
  const ext = fileExt(file.name);
  if (TEXT_EXT[ext]) return true;
  const type = String(file.type || '').toLowerCase();
  if (type.indexOf('text/') === 0) return true;
  return ['application/json', 'application/javascript', 'application/xml',
    'application/x-yaml', 'application/x-sh', 'application/sql'].indexOf(type) >= 0;
}

async function readFileAttachment(file) {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('超过单文件 ' + formatBytes(MAX_FILE_BYTES) + ' 限制');
  }
  if (!isTextFile(file)) {
    throw new Error('仅支持文本类文件（代码 / markdown / json / csv / 日志等）');
  }
  const text = await file.text();
  if (text.indexOf('\u0000') >= 0) {
    throw new Error('这看起来是二进制文件，暂不支持');
  }
  return {
    id: uid('file'),
    name: file.name || '附件',
    size: file.size,
    lang: fileExt(file.name) || 'text',
    text: text
  };
}

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (document.querySelector('.modal:not(.hidden)')) return;

  let added = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (pendingFiles.length >= MAX_FILES) {
      toast('最多添加 ' + MAX_FILES + ' 个附件');
      break;
    }
    const total = pendingFiles.reduce(function (sum, f) { return sum + f.size; }, 0) + file.size;
    if (total > MAX_TOTAL_BYTES) {
      toast('附件总大小不能超过 ' + formatBytes(MAX_TOTAL_BYTES));
      break;
    }
    try {
      pendingFiles.push(await readFileAttachment(file));
      added++;
    } catch (err) {
      toast('「' + file.name + '」：' + (err.message || '无法读取'));
    }
  }
  if (added) {
    renderPendingFiles();
    toast('已添加 ' + added + ' 个附件');
  }
}

function renderPendingFiles() {
  // 附件只属于当前焦点窗格的输入区
  $$('.pane-attachbar').forEach(function (b) {
    // 其他窗格通常已经干净，别为了“重置”而无条件写 DOM，避免多窗口时整屏跟着重绘。
    if (!b.classList.contains('hidden') || b.firstChild) {
      b.classList.add('hidden');
      b.innerHTML = '';
    }
  });
  const bar = activePaneQuery('.pane-attachbar');
  if (!bar) return;
  if (!pendingFiles.length) {
    if (!bar.classList.contains('hidden') || bar.firstChild) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
    }
    updatePaneComposer(activePane);
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = pendingFiles.map(function (f) {
    return '<div class="attach-pill">' +
      '<span class="name" title="' + escapeHtml(f.name) + '">' + escapeHtml(f.name) + '</span>' +
      '<span class="size">' + escapeHtml(formatBytes(f.size)) + '</span>' +
      '<button type="button" data-remove-file="' + escapeHtml(f.id) + '" title="移除附件">✕</button>' +
      '</div>';
  }).join('');
  updatePaneComposer(activePane);
}

function clearPendingFiles() {
  if (!pendingFiles.length) return;
  pendingFiles = [];
  renderPendingFiles();
}

function userMessageForApi(m) {
  let content = m.content || '';
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (atts.length) {
    const parts = atts.map(function (a) {
      return '【附件：' + a.name + '】\n```' + (a.lang || 'text') + '\n' + a.text + '\n```';
    });
    content = (content ? content + '\n\n' : '') + parts.join('\n\n');
  }
  return content;
}
