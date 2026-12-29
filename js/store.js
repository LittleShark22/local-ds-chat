/* ==========================================================================
 * store.js ｜ 数据层：持久化与数据结构
 * --------------------------------------------------------------------------
 * 1. IndexedDB 存取（openDB / idbGet / idbPut / idbDelete）
 * 2. 写入调度：120ms 合并 + 串行链，避免频繁写导致卡顿；失败回退 localStorage
 * 3. 启动读取：优先 IndexedDB，并把旧版 localStorage 数据一次性迁移过来
 * 4. 数据规范化 normalize*：补齐缺字段、收紧越界值，坏数据不能把页面搞崩
 * ========================================================================== */
'use strict';
/* =========================================================
 *  IndexedDB 存储层
 * ========================================================= */
const LEGACY_KEY = 'deepseek_flash_local_chat_v1';  // 旧版 localStorage 键（用于迁移）
const DB_NAME = 'deepseek_flash_local_chat';
const DB_VERSION = 1;
const DB_STORE = 'app_state';
const DB_KEY = 'state';

let dbPromise = null;
let idbBroken = false;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(function (resolve, reject) {
    if (!('indexedDB' in window)) {
      reject(new Error('当前浏览器不支持 IndexedDB'));
      return;
    }
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
    req.onblocked = function () { reject(new Error('IndexedDB 被其他标签页占用')); };
  });
  return dbPromise;
}

function idbGet(key) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      try {
        tx = db.transaction(DB_STORE, 'readonly');
      } catch (err) { reject(err); return; }
      const req = tx.objectStore(DB_STORE).get(key);
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  });
}

function idbPut(key, value) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      try {
        tx = db.transaction(DB_STORE, 'readwrite');
      } catch (err) { reject(err); return; }
      tx.objectStore(DB_STORE).put(value, key);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
  });
}

function idbDelete(key) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      let tx;
      try {
        tx = db.transaction(DB_STORE, 'readwrite');
      } catch (err) { reject(err); return; }
      tx.objectStore(DB_STORE).delete(key);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error); };
    });
  });
}

/* ---------- 写入调度（防抖 + 串行） ---------- */
let saveTimer = null;
let persistChain = Promise.resolve();
let persistQueued = false;

function persistFallback() {
  // IndexedDB 不可用时退回 localStorage（可能容量有限）
  try {
    localStorage.setItem(LEGACY_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('本地存储写入失败', err);
  }
}

function persistNow() {
  if (idbBroken) { persistFallback(); return; }
  // put 本身就会结构化克隆。繁忙时只排一次后续写入，执行时取最新状态，
  // 避免每个保存动作都在主线程把全部对话转成 JSON 再解析一遍。
  if (persistQueued) return;
  persistQueued = true;
  persistChain = persistChain.then(function () {
    persistQueued = false;
    if (idbBroken) { persistFallback(); return; }
    return idbPut(DB_KEY, state).catch(function (err) {
      console.warn('IndexedDB 写入失败，改用 localStorage', err);
      idbBroken = true;
      persistFallback();
    });
  });
}

function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(function () {
    saveTimer = null;
    persistNow();
  }, 120);
}

function flushState() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  persistNow();
}

const $ = (selector, root) => (root || document).querySelector(selector);
const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

// ---------- 数据规范化 ----------

function normalizeSettings(raw) {
  const s = Object.assign({}, DEFAULT_CONV_SETTINGS, raw || {});
  s.systemPrompt = String(s.systemPrompt || '');
  s.temperature = num(s.temperature, 1, 0, 2);
  s.topP = num(s.topP, 1, 0, 1);
  s.maxTokens = Math.round(num(s.maxTokens, DEFAULT_CONV_SETTINGS.maxTokens, 1, 131072));
  s.historyRounds = Math.round(num(s.historyRounds, DEFAULT_CONV_SETTINGS.historyRounds, 0, 200));
  if (!EFFORT_LABELS[s.reasoningEffort]) s.reasoningEffort = 'medium';
  return s;
}

function normalizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(Boolean).map(function (a) {
    return {
      id: String(a.id || uid('file')),
      name: String(a.name || '附件'),
      size: Number(a.size) || 0,
      lang: String(a.lang || 'text'),
      text: typeof a.text === 'string' ? a.text : ''
    };
  });
}

function normalizeSearchSources(raw) {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter(Boolean).slice(0, 40).map(function (r, i) {
    r = r || {};
    return {
      index: Number(r.index) || (i + 1),
      title: String(r.title || '').slice(0, 200),
      url: String(r.url || '').slice(0, 500),
      summary: String(r.summary || '').slice(0, 600),
      content: String(r.content || '').slice(0, 4000),
      site_name: r.site_name ? String(r.site_name).slice(0, 100) : null,
      date: typeof r.date === 'string' ? r.date : null,
      score: Number(r.score) || 0,
      query: String(r.query || '').slice(0, 120)
    };
  });
}

function normalizeConversation(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const conv = {
    id: String(c.id || uid('conv')),
    title: String(c.title || '新对话').slice(0, 80),
    createdAt: Number(c.createdAt) || Date.now(),
    updatedAt: Number(c.updatedAt) || Number(c.createdAt) || Date.now(),
    pinned: !!c.pinned,
    draft: typeof c.draft === 'string' ? c.draft : '',
    settings: normalizeSettings(c.settings),
    messages: []
  };

  if (Array.isArray(c.messages)) {
    conv.messages = c.messages
      .filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant'); })
      .map(function (m) {
        const msg = {
          id: String(m.id || uid('msg')),
          role: m.role,
          content: typeof m.content === 'string' ? m.content : '',
          reasoning: typeof m.reasoning === 'string' ? m.reasoning : '',
          attachments: normalizeAttachments(m.attachments),
          ts: Number(m.ts) || Date.now(),
          replyTo: m.replyTo ? String(m.replyTo) : undefined,
          error: m.error ? String(m.error) : undefined,
          stopped: !!m.stopped,
          provider: m.provider ? String(m.provider).slice(0, 60) : undefined,
          model: m.model ? String(m.model) : undefined
        };
        if (m.reasoningStartedAt) msg.reasoningStartedAt = Number(m.reasoningStartedAt) || 0;
        if (m.reasoningEndedAt) msg.reasoningEndedAt = Number(m.reasoningEndedAt) || 0;
        if (m.searchAttempted) msg.searchAttempted = true;
        if (m.searchError) msg.searchError = String(m.searchError).slice(0, 300);
        const ss = normalizeSearchSources(m.searchSources || m.searchResults);
        if (ss) msg.searchSources = ss;
        return msg;
      });
  }

  return conv;
}

function activeApi() {
  return state.apiProfiles.find(function (p) { return p.id === state.activeApiId; });
}

function supportsSearch(profile) {
  return profile.id === 'deepseek' || profile.id.startsWith('custom_');
}

function normalizeApiProfile(raw, preset) {
  const custom = !preset;
  const id = custom ? raw.id : preset.id;
  const profile = {
    id: id,
    name: custom ? String(raw.name || '自定义接口').trim().slice(0, 40) : preset.name,
    baseUrl: (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) || (custom ? '' : preset.baseUrl),
    model: (typeof raw.model === 'string' && raw.model.trim()) || (custom ? '' : preset.models[0]),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    sendReasoningEffort: typeof raw.sendReasoningEffort === 'boolean' ? raw.sendReasoningEffort : id === 'deepseek'
  };
  profile.webSearchEnabled = supportsSearch(profile) && !!raw.webSearchEnabled;
  return profile;
}

function normalizeApis(raw) {
  // 旧版只有一组顶层字段。独立保留原网关，避免把它的密钥带到官方地址。
  let saved = raw.apiProfiles;
  let activeId = raw.activeApiId;
  if (!Array.isArray(saved)) {
    const base = String(raw.baseUrl || '').trim();
    const gateway = base && !/^(?:https:\/\/)?api\.deepseek\.com(?:\/|$)/i.test(base);
    activeId = gateway ? 'custom_legacy' : 'deepseek';
    saved = [Object.assign({}, raw, {
      id: activeId, name: '原有网关', model: raw.model || API_PRESETS[0].models[0],
      sendReasoningEffort: raw.sendReasoningEffort !== false
    })];
  }
  const profiles = API_PRESETS.map(function (preset) {
    const match = saved.find(function (p) { return p && p.id === preset.id; });
    return normalizeApiProfile(match || {}, preset);
  });
  saved.forEach(function (p) {
    if (!p || typeof p.id !== 'string' || !p.id.startsWith('custom_')) return;
    if (profiles.some(function (item) { return item.id === p.id; })) return;
    const profile = normalizeApiProfile(p);
    if (profile.baseUrl && profile.model) profiles.push(profile);
  });
  if (!profiles.some(function (p) { return p.id === activeId; })) activeId = profiles[0].id;
  return { apiProfiles: profiles, activeApiId: activeId };
}

function normalizeState(raw, keepPending) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const apis = normalizeApis(r);
  const s = {
    version: 3,
    apiProfiles: apis.apiProfiles,
    activeApiId: apis.activeApiId,
    autoRetry: r.autoRetry !== false,
    retryDelaySec: Math.round(num(r.retryDelaySec, 0.2, 0.1, 60) * 10) / 10,
    theme: r.theme === 'dark' ? 'dark' : 'light',
    layout: Math.max(1, Math.min(4, Math.round(Number(r.layout) || 1))),
    conversations: Array.isArray(r.conversations) ? r.conversations.map(normalizeConversation) : [],
    activeId: r.activeId ? String(r.activeId) : null,
    pending: null
  };

  if (keepPending && r.pending && r.pending.conversationId && r.pending.userMessageId) {
    const target = s.conversations.find(function (c) { return c.id === r.pending.conversationId; });
    if (target && target.messages.some(function (m) {
      return m.id === r.pending.userMessageId && m.role === 'user';
    })) {
      s.pending = {
        conversationId: String(r.pending.conversationId),
        userMessageId: String(r.pending.userMessageId),
        attempt: Math.max(0, Number(r.pending.attempt) || 0),
        createdAt: Number(r.pending.createdAt) || Date.now(),
        lastError: r.pending.lastError ? String(r.pending.lastError) : '',
        autoPaused: !!r.pending.autoPaused,
        autoRetrying: false
      };
    }
  }

  if (!s.conversations.some(function (c) { return c.id === s.activeId; })) {
    s.activeId = s.conversations[0] ? s.conversations[0].id : null;
  }
  return s;
}

/* ---------- 读取状态（IndexedDB + 旧数据迁移） ---------- */
async function loadStateAsync() {
  let raw = null;

  try {
    raw = await idbGet(DB_KEY);
  } catch (err) {
    console.warn('IndexedDB 读取失败', err);
    idbBroken = true;
  }

  if (!raw) {
    // 尝试从旧版 localStorage 迁移
    try {
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (parsed && Array.isArray(parsed.conversations)) {
          raw = parsed;
          if (!idbBroken) {
            try {
              await idbPut(DB_KEY, parsed);
              localStorage.removeItem(LEGACY_KEY);
            } catch (e) { console.warn('迁移写入失败，保留本地副本', e); }
          }
        }
      }
    } catch (err) {
      console.warn('旧数据迁移失败', err);
    }
  }

  return normalizeState(raw || {}, true);
}

// ---------- 对话存取 ----------

function getActiveConv() {
  if (!state) return null;
  return state.conversations.find(function (c) { return c.id === state.activeId; }) || null;
}

function getConv(id) {
  return state.conversations.find(function (c) { return c.id === id; }) || null;
}

function makeConversation() {
  return {
    id: uid('conv'),
    title: '新对话',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pinned: false,
    draft: '',
    settings: normalizeSettings(DEFAULT_CONV_SETTINGS),
    messages: []
  };
}

// 只负责修正“activeId 指向一个不存在的对话”这种脏数据。
// 注意它不会再凭空创建对话：新对话的草稿由 draftConv 单独管理，
// 这样侧边栏不会出现「从没发过消息」的空记录。
function ensureConversation() {
  if (state.activeId && !getConv(state.activeId)) {
    state.activeId = null;
  }
}

// 取出「当前正在看的对话」：优先已选中的真实对话，其次新对话草稿。
// 视图层（render.js）和设置弹窗都用它，这样打开应用时没有对话也能正常渲染。
function ensureDraftConv() {
  if (!draftConv) draftConv = makeConversation();
  return draftConv;
}

function getViewConv() {
  return getActiveConv() || (draftPane === activePane && draftPane >= 0 ? ensureDraftConv() : null);
}

// 把草稿对话「转正」：加进列表、设为当前对话，并落盘。
// 由 sendMessage 在写入第一条用户消息时调用。
function promoteDraftConv() {
  const conv = ensureDraftConv();
  draftConv = null;
  const target = draftPane >= 0 ? draftPane : activePane;
  draftPane = -1;
  for (let i = 0; i < PANE_COUNT; i++) {
    if (paneIds[i] === conv.id) paneIds[i] = null;
  }
  paneIds[target] = conv.id;
  activePane = target;
  state.conversations.unshift(conv);
  state.activeId = conv.id;
  conv.updatedAt = Date.now();
  saveState();
  return conv;
}

// 进入「新对话」：只清空当前视图，不往列表里加任何记录。
function startNewChat() {
  const current = getActiveConv();
  const input = typeof activePaneEl === 'function' ? activePaneEl() && activePaneEl().querySelector('.pane-input') : null;
  if (current && input) current.draft = input.value;
  if (draftPane >= 0 && draftPane !== activePane) draftPane = -1;
  paneIds[activePane] = null;
  draftPane = activePane;
  state.activeId = null;
  draftConv = makeConversation();
  saveState();
}
