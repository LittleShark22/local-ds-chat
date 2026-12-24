/* ==========================================================================
 * markdown.js ｜ 渲染工具：把模型返回的 Markdown 转成安全的 HTML
 * --------------------------------------------------------------------------
 * 所有文本先 escapeHtml 再拼标签，模型输出一律当“文本”处理，防止 XSS
 * 支持：标题 / 列表 / 引用 / 表格 / 代码块 / 行内代码 / 粗斜体 / 链接
 * ========================================================================== */
'use strict';
// ---------- Markdown ----------

// 代码块头部的小工具：语言名 + 右侧按钮组
function codeLangHTML(lang) {
  return '<span class="code-lang"><i></i>' + escapeHtml(lang || 'code') + '</span>';
}

function codeToolHTML(opts) {
  const cls = ['code-tool'];
  if (opts.cls) cls.push(opts.cls);
  let attrs = ' type="button" class="' + cls.join(' ') + '"';
  if (opts.action) attrs += ' data-action="' + opts.action + '"';
  attrs += ' title="' + escapeHtml(opts.title) + '" aria-label="' + escapeHtml(opts.title) + '"';
  return '<button' + attrs + '>' + opts.icon +
    (opts.label ? '<span class="code-tool-label">' + escapeHtml(opts.label) + '</span>' : '') +
    '</button>';
}

function codeBlockHTML(language, code, closed) {
  const lang = String(language || '').trim();
  if (lang.toLowerCase() === 'mermaid' || lang.toLowerCase() === 'mmd') {
    return diagramBlockHTML(lang, code, closed !== false);
  }
  // 代码高亮交给 highlight.js；万一它没加载成功，就退回纯文本，正文照样能看
  const body = typeof highlightCode === 'function' ? highlightCode(code, lang) : escapeHtml(code);
  return '<div class="code-block">' +
    '<div class="code-head">' + codeLangHTML(lang) +
      '<div class="code-tools">' +
        codeToolHTML({ icon: ICON_COPY, label: '复制', title: '复制代码', cls: 'copy-code' }) +
      '</div>' +
    '</div>' +
    '<pre><code class="language-' + escapeHtml((lang || 'text').toLowerCase()) + '">' + body + '</code></pre>' +
    '</div>';
}

// mermaid 图表块：头部「图表 | 源码」分段按钮 + 放大 / 下载 / 复制，正文同时准备 SVG 容器和源码
function diagramBlockHTML(language, code, closed) {
  const src = String(code == null ? '' : code).replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
  return '<div class="code-block diagram-block" data-diagram="' + (closed ? 'ready' : 'open') + '">' +
    '<div class="code-head">' + codeLangHTML(language || 'mermaid') +
      '<div class="code-tools">' +
        '<div class="code-seg" role="group" aria-label="切换图表与源码">' +
          '<button type="button" class="code-seg-btn diagram-tab is-active" data-view="preview" aria-pressed="true" title="显示图表">图表</button>' +
          '<button type="button" class="code-seg-btn diagram-tab" data-view="source" aria-pressed="false" title="显示源码">源码</button>' +
        '</div>' +
        codeToolHTML({ action: 'diagram-zoom', icon: ICON_EXPAND, title: '放大预览' }) +
        codeToolHTML({ action: 'diagram-png', icon: ICON_DOWNLOAD, title: '下载 PNG 图片' }) +
        codeToolHTML({ icon: ICON_COPY, label: '复制', title: '复制 Mermaid 代码', cls: 'copy-code' }) +
      '</div>' +
    '</div>' +
    '<div class="diagram-preview" title="点击图片可放大预览"><div class="diagram-hint">' + (closed ? '正在渲染图表…' : '等待代码块输入完成…') + '</div></div>' +
    '<pre class="diagram-source"><code class="language-mermaid">' + escapeHtml(src) + '</code></pre>' +
    '</div>';
}

function inlineFormat(escaped) {
  let s = String(escaped || '');
  const slots = [];

  // 已生成的标签和行内代码先收进占位符，避免后续的星号配对跑进它们的内容里
  function stash(html) {
    const index = slots.push(html) - 1;
    return '\u0000' + index + '\u0000';
  }

  s = s.replace(/`([^`\n]+)`/g, function (m, code) {
    return stash('<code>' + code + '</code>');
  });

  // 粗体内容里可以出现字面星号（例如 **ams_*.xlsx 3件の一時格納**）：
  // 双星号之间允许单个 *，成对标签交给占位符保护，再递归处理内层的斜体 / 删除线。
  function inlineEmphasis(text, depth) {
    if (depth > 8) return text;
    text = text.replace(/\*\*\*(?![\s*])([\s\S]*?[^\s*])\*\*\*(?!\*)/g, function (m, inner) {
      return stash('<em><strong>' + inlineEmphasis(inner, depth + 1) + '</strong></em>');
    });
    text = text.replace(/\*\*(?![\s*])([\s\S]*?[^\s*])\*\*/g, function (m, inner) {
      return stash('<strong>' + inlineEmphasis(inner, depth + 1) + '</strong>');
    });
    text = text.replace(/(^|[^*])\*(?![\s*])([^*\n]*?[^\s*])\*(?!\*)/g, function (m, before, inner) {
      return before + stash('<em>' + inlineEmphasis(inner, depth + 1) + '</em>');
    });
    text = text.replace(/~~([^~]+)~~/g, function (m, inner) {
      return stash('<del>' + inlineEmphasis(inner, depth + 1) + '</del>');
    });
    return text;
  }

  s = inlineEmphasis(s, 0);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  // 嵌套的标签会留下占位符里再套占位符，逐轮还原到没有占位符为止
  let guard = 0;
  while (/\u0000\d+\u0000/.test(s) && guard++ < 50) {
    s = s.replace(/\u0000(\d+)\u0000/g, function (m, i) {
      return Object.prototype.hasOwnProperty.call(slots, Number(i)) ? slots[Number(i)] : m;
    });
  }
  return s;
}

function splitTableRow(line) {
  let s = String(line || '').trim();
  if (s.charAt(0) === '|') s = s.slice(1);
  if (s.length && s.charAt(s.length - 1) === '|' && s.charAt(s.length - 2) !== '\\') {
    s = s.slice(0, -1);
  }
  const cells = [];
  let buf = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s.charAt(k);
    if (ch === '\\' && s.charAt(k + 1) === '|') {
      buf += '|';
      k++;
    } else if (ch === '|') {
      cells.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  cells.push(buf);
  return cells;
}

function isTableSeparator(line) {
  if (String(line).indexOf('|') < 0) return false;
  const cells = splitTableRow(line).map(function (c) { return c.trim(); });
  if (!cells.length) return false;
  return cells.every(function (c) { return /^:?-+:?$/.test(c); });
}

function parseTableAt(lines, startIndex) {
  const headerCells = splitTableRow(lines[startIndex]).map(function (c) { return c.trim(); });
  const sepCells = splitTableRow(lines[startIndex + 1]).map(function (c) { return c.trim(); });
  const colCount = headerCells.length;
  if (colCount === 0) return { html: '', next: startIndex + 1 };

  const aligns = [];
  for (let c = 0; c < colCount; c++) {
    const sc = sepCells[c] || '';
    const left = sc.charAt(0) === ':';
    const right = sc.charAt(sc.length - 1) === ':';
    aligns.push(left && right ? 'center' : (right ? 'right' : (left ? 'left' : '')));
  }

  let html = '<div class="table-wrap"><table><thead><tr>';
  for (let c = 0; c < colCount; c++) {
    const align = aligns[c];
    const style = align ? ' style="text-align:' + align + '"' : '';
    html += '<th' + style + '>' + inlineFormat(escapeHtml(headerCells[c])) + '</th>';
  }
  html += '</tr></thead><tbody>';

  let i = startIndex + 2;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) break;
    if (line.indexOf('|') < 0) break;
    if (isTableSeparator(line)) break;
    const cells = splitTableRow(line).map(function (c) { return c.trim(); });
    html += '<tr>';
    for (let c = 0; c < colCount; c++) {
      const align = aligns[c];
      const style = align ? ' style="text-align:' + align + '"' : '';
      html += '<td' + style + '>' + inlineFormat(escapeHtml(cells[c] || '')) + '</td>';
    }
    html += '</tr>';
    i++;
  }

  html += '</tbody></table></div>';
  return { html: html, next: i };
}

function renderMarkdownUncached(raw) {
  const lines = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let listType = null;
  let listStart = 1;
  let listItems = [];
  let listBlank = false;
  let paragraph = [];

  function flushParagraph() {
    if (paragraph.length) {
      html += '<p>' + paragraph.join('<br>') + '</p>';
      paragraph = [];
    }
  }

  function closeList() {
    if (listType) {
      const itemsHtml = listItems.map(function (parts) {
        return '<li>' + parts.join('<br>') + '</li>';
      }).join('');
      if (listType === 'ol') {
        html += '<ol' + (listStart !== 1 ? ' start="' + listStart + '"' : '') + '>' + itemsHtml + '</ol>';
      } else {
        html += '<ul>' + itemsHtml + '</ul>';
      }
      listType = null;
      listItems = [];
      listStart = 1;
      listBlank = false;
    }
  }

  function startList(type, start) {
    if (listType !== type) {
      closeList();
      listType = type;
      listItems = [];
      listStart = start || 1;
      listBlank = false;
    }
  }

  function addListItem(text) {
    listItems.push([inlineFormat(escapeHtml(text))]);
    listBlank = false;
  }

  // 列表中间隔了一行普通文字时（常见于「1. 内容 / test / 2. 内容」），
  // 向后看一行：如果后面还会接着同类型列表项，就把它当当前列表项的续行，
  // 否则结束列表，让这段文字成为普通段落。
  function continuesListAfter(fromIndex) {
    let j = fromIndex;
    while (j < lines.length) {
      const next = lines[j];
      if (!next.trim()) {
        j++;
        continue;
      }
      if (/^\s{0,3}([-*+]|\d+[.)])\s+/.test(next)) return true;
      if (/^\s{0,3}(`{3,}|~{3,})/.test(next)) return false;
      if (/^\s{0,3}#{1,6}\s+/.test(next)) return false;
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(next)) return false;
      if (/^\s{0,3}>\s?/.test(next)) return false;
      if (next.indexOf('|') >= 0 && j + 1 < lines.length && isTableSeparator(lines[j + 1])) return false;
      j++;
    }
    return false;
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const fenceOpen = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceOpen && !(fenceOpen[1].charAt(0) === '`' && fenceOpen[2].indexOf('`') >= 0)) {
      const markerChar = fenceOpen[1].charAt(0);
      const markerLen = fenceOpen[1].length;
      const lang = (fenceOpen[2] || '').trim().split(/\s+/)[0];
      const buf = [];
      let closed = false;
      i++;
      while (i < lines.length) {
        const fenceClose = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (fenceClose && fenceClose[1].charAt(0) === markerChar && fenceClose[1].length >= markerLen) {
          i++;
          closed = true;
          break;
        }
        buf.push(lines[i]);
        i++;
      }
      flushParagraph();
      closeList();
      html += codeBlockHTML(lang, buf.join('\n'), closed);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      if (listType) listBlank = true;
      i++;
      continue;
    }

    if (i + 1 < lines.length && line.indexOf('|') >= 0) {
      const sepLine = lines[i + 1];
      if (sepLine.indexOf('|') >= 0 && isTableSeparator(sepLine)) {
        flushParagraph();
        closeList();
        const result = parseTableAt(lines, i);
        html += result.html;
        i = result.next;
        continue;
      }
    }

    let m;

    if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/))) {
      flushParagraph();
      closeList();
      const level = m[1].length;
      html += '<h' + level + '>' + inlineFormat(escapeHtml(m[2])) + '</h' + level + '>';
      i++;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flushParagraph();
      closeList();
      html += '<hr>';
      i++;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      flushParagraph();
      closeList();
      const quote = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quote.push(inlineFormat(escapeHtml(lines[i].replace(/^\s{0,3}>\s?/, ''))));
        i++;
      }
      html += '<blockquote>' + quote.join('<br>') + '</blockquote>';
      continue;
    }

    if ((m = line.match(/^\s{0,3}[-*+]\s+(.*)$/))) {
      flushParagraph();
      startList('ul', 1);
      addListItem(m[1]);
      i++;
      continue;
    }

    if ((m = line.match(/^\s{0,3}(\d+)[.)]\s+(.*)$/))) {
      flushParagraph();
      startList('ol', parseInt(m[1], 10));
      addListItem(m[2]);
      i++;
      continue;
    }

    if (listType && (!listBlank || continuesListAfter(i + 1))) {
      listItems[listItems.length - 1].push(inlineFormat(escapeHtml(line.trim())));
      listBlank = false;
      i++;
      continue;
    }

    closeList();
    paragraph.push(inlineFormat(escapeHtml(line.trim())));
    i++;
  }

  flushParagraph();
  closeList();
  return html || '<span class="muted">（无内容）</span>';
}

/*
 * 重绘历史消息（补载/切换布局）时 Markdown 原文没变，没必要重新解析和高亮。
 * 只缓存已经完成的消息；流式中的半截内容每次都在变，不占缓存。
 * 双重上限避免多篇长回答长期占用内存。
 */
const MARKDOWN_CACHE_MAX_ENTRIES = 80;
const MARKDOWN_CACHE_MAX_CHARS = 2 * 1024 * 1024;
const markdownHtmlCache = new Map();
let markdownHtmlCacheChars = 0;

function renderMarkdown(raw, skipCache) {
  const key = raw == null ? '' : String(raw);
  if (!skipCache && markdownHtmlCache.has(key)) {
    const cached = markdownHtmlCache.get(key);
    // 最近用过的移到队尾，淘汰最久未用的历史回答。
    markdownHtmlCache.delete(key);
    markdownHtmlCache.set(key, cached);
    return cached;
  }
  const html = renderMarkdownUncached(key);
  const weight = key.length + html.length;
  if (!skipCache && weight <= MARKDOWN_CACHE_MAX_CHARS) {
    while (markdownHtmlCache.size >= MARKDOWN_CACHE_MAX_ENTRIES ||
           markdownHtmlCacheChars + weight > MARKDOWN_CACHE_MAX_CHARS) {
      const oldest = markdownHtmlCache.keys().next();
      if (oldest.done) break;
      const oldKey = oldest.value;
      const oldHtml = markdownHtmlCache.get(oldKey);
      markdownHtmlCache.delete(oldKey);
      markdownHtmlCacheChars -= oldKey.length + oldHtml.length;
    }
    markdownHtmlCache.set(key, html);
    markdownHtmlCacheChars += weight;
  }
  return html;
}
