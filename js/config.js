/* ==========================================================================
 * config.js ｜ 配置层：常量、默认值、运行时状态
 * --------------------------------------------------------------------------
 * 1. 常量：参数选项、SVG 图标、附件与历史导航的数量上限、文本扩展名白名单
 * 2. 默认值：新用户默认配置（模型 / Base URL / 自动重试）、对话级默认参数
 * 3. 运行时状态：state 及各种开关、计时器、缓存标记
 * 存储相关的常量（IndexedDB 名称、旧 localStorage 键）在 store.js
 * ========================================================================== */
'use strict';
const EFFORT_LABELS = { off: '关闭', low: '低', medium: '中', high: '高' };

const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 17v5"></path><path d="M9.5 3h5l-.7 5.4 2.7 2.7V13H7.5v-1.9l2.7-2.7L9.5 3Z"></path></svg>';
const ICON_PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4l10-10-4-4L4 16v4Z"></path><path d="m13.5 5.5 4 4"></path></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16"></path><path d="M9 7V5h6v2"></path><path d="M6.5 7 7.4 20h9.2l.9-13"></path><path d="M10 11v5M14 11v5"></path></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg>';
const ICON_TOP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 20V6"></path><path d="m6 12 6-6 6 6"></path><path d="M5 4h14"></path></svg>';
const ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 4H4v5"></path><path d="M15 20h5v-5"></path><path d="M20 9V4h-5"></path><path d="M4 15v5h5"></path></svg>';
const ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 4v11"></path><path d="m7 10 5 5 5-5"></path><path d="M4 20h16"></path></svg>';
const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.7 6.7 0 0 0 9.8 9.8Z"></path></svg>';
const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>';

const MAX_FILES = 5;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 768 * 1024;
const RAIL_MAX_ITEMS = 20;
const MESSAGE_RENDER_BATCH = 20;  // 每窗先挂载最近 20 条消息；滚到顶部再分批补载
const MESSAGE_LOAD_THRESHOLD = 72; // 距顶部多少像素内开始加载更早的消息
const TEXT_EXT = {
  txt: 1, text: 1, md: 1, markdown: 1, mdx: 1, json: 1, json5: 1, jsonl: 1,
  js: 1, mjs: 1, cjs: 1, jsx: 1, ts: 1, tsx: 1, vue: 1, svelte: 1,
  html: 1, htm: 1, css: 1, scss: 1, sass: 1, less: 1, styl: 1,
  py: 1, java: 1, c: 1, h: 1, cc: 1, cpp: 1, hpp: 1, cs: 1, go: 1, rs: 1,
  php: 1, rb: 1, swift: 1, kt: 1, scala: 1, lua: 1, pl: 1, r: 1, dart: 1,
  sql: 1, sh: 1, bash: 1, zsh: 1, bat: 1, cmd: 1, ps1: 1,
  yml: 1, yaml: 1, toml: 1, ini: 1, conf: 1, cfg: 1, properties: 1, env: 1,
  xml: 1, svg: 1, csv: 1, tsv: 1, log: 1, tex: 1, diff: 1, patch: 1, gitignore: 1
};

const DEFAULT_CONV_SETTINGS = Object.freeze({
  systemPrompt: '',
  temperature: 1,
  topP: 1,
  maxTokens: 8192,
  historyRounds: 20,
  reasoningEffort: 'medium'
});

const DEFAULT_STATE = Object.freeze({
  version: 2,
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  sendReasoningEffort: true,
  autoRetry: true,
  retryDelaySec: 0.2,
  webSearchEnabled: false,
  theme: 'light',
  layout: 1,
  conversations: [],
  activeId: null,
  pending: null
});

let state = null;
// 「新对话」草稿：还没发第一条消息的对话只是内存里的临时对象，
// 不进 state.conversations，所以侧边栏不会出现空记录；发出第一条消息时才转正
let draftConv = null;
let isRequesting = false;
let isStreaming = false;
let isSearching = false;
let currentAbort = null;
let userAborted = false;
let retryTimer = null;
let retryDeadline = 0;
let bannerSig = '';
let draftTimer = null;
let toastTimer = null;
let reasoningTimer = null;
let selectedEffort = 'medium';
let renameTargetId = null;
let modalDownTarget = null;
let pendingFiles = [];
let dragDepth = 0;

/* ---------- 滚动跟随控制 ---------- */
let autoFollow = true;      // 本轮生成是否自动跟随滚动
let followLimit = 0;        // 允许自动滚动的 scrollTop 上限
let paneRailRafs = [null, null, null, null];
// 导航跳转期间暂缓自动补载：平滑滚动经过顶部时，不能把刚定位到的消息又顶走。
let paneNavigationLocks = [null, null, null, null];

/* ---------- 多窗口（窗格）状态 ---------- */
const PANE_COUNT = 4;
let paneEls = [];              // 4 个 <section class="pane">
let paneIds = [null, null, null, null]; // 每个窗格显示的对话 id（null = 空）
let activePane = 0;            // 当前焦点窗格序号 0-3
let draftPane = -1;            // 哪个窗格在显示「新对话草稿」，-1 = 没有
let dragConvId = null;         // 侧边栏正在拖动的对话 id
let sidebarCollapsed = false;  // 侧边栏是否收起
let followPane = 0;            // 流式生成时自动滚动的窗格

/* ---------- 消息分批挂载（只控制 DOM，不改 state 中的完整消息数据） ---------- */
// 每窗独立记录：显示的对话与当前已挂载的最早消息下标。
let paneMessageWindows = [null, null, null, null];

/* ---------- 输入框状态徽章缓存（避免闪烁） ---------- */
let lastStatusKey = '';
let lastStatusText = '';
