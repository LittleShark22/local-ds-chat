/* ==========================================================================
 * theme.js ｜ 深色 / 浅色主题切换
 * --------------------------------------------------------------------------
 * 1. 主题值只存两个地方：
 *    - state.theme（跟着对话数据存在 IndexedDB 里，换浏览器也记得）
 *    - localStorage 的 ds-theme（给 index.html 头部那段内联脚本读，
 *      这样页面第一帧就是正确颜色，不会先白一下再变黑）
 * 2. 真正换色靠 CSS：给 <html> 加 data-theme="dark"，
 *    css/base.css 里的 [data-theme="dark"] 会把整套设计令牌换掉
 * 3. mermaid 画出来的 SVG 是 JS 生成的，CSS 管不到，所以切换后要通知
 *    diagram.js 重新初始化并重画所有图表
 * ========================================================================== */
'use strict';

const THEME_STORAGE_KEY = 'ds-theme';
const THEME_LABEL_LIGHT = '深色模式';
const THEME_LABEL_DARK = '浅色模式';

function themeNormalize(value) {
  return value === 'dark' ? 'dark' : 'light';
}

function themeCurrent() {
  return themeNormalize(state && state.theme);
}

// 侧栏左下角那个按钮：深色时显示太阳 + “浅色模式”，浅色时显示月亮 + “深色模式”
function themeSyncButton() {
  const btn = $('#themeToggleBtn');
  if (!btn) return;
  const dark = themeCurrent() === 'dark';
  const icon = btn.querySelector('.theme-icon');
  const label = btn.querySelector('.theme-label');
  if (icon) icon.innerHTML = dark ? ICON_SUN : ICON_MOON;
  if (label) label.textContent = dark ? THEME_LABEL_DARK : THEME_LABEL_LIGHT;
  btn.title = dark ? '切换到浅色模式' : '切换到深色模式';
  btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
}

function themeApply(value, persist) {
  const theme = themeNormalize(value);
  if (state) state.theme = theme;

  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;

  // 手机浏览器地址栏 / 桌面浏览器边条的颜色，也跟着换
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#17181a' : '#ffffff');

  try { localStorage.setItem(THEME_STORAGE_KEY, theme); } catch (err) { /* file:// 下可能被禁，忽略 */ }

  themeSyncButton();
  if (persist && typeof saveState === 'function') saveState();

  // mermaid 的图是 JS 画的，CSS 换不到，需要重画一遍
  if (typeof diagramOnThemeChange === 'function') diagramOnThemeChange();
}

function themeToggle() {
  const next = themeCurrent() === 'dark' ? 'light' : 'dark';
  themeApply(next, true);
  toast(next === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
}
