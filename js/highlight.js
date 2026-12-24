/* ==========================================================================
 * highlight.js ｜ 代码高亮：把代码块文本切成带颜色的片段
 * --------------------------------------------------------------------------
 * 1. 零依赖：纯正则 + 少量手写解析，双击 file:// 打开也能工作（和其它脚本一样）
 * 2. 输出的 class 与 highlight.js 同名（hljs-keyword / hljs-string …），
 *    真正的颜色写在 css/components.css，换配色不用改这里
 * 3. 安全：先 escapeHtml 再包 <span>，模型输出永远只当文本
 * 4. 支持语言见 CODE_LANG_ALIASES；不认识的语言退化成纯文本，不会报错
 * ========================================================================== */
'use strict';

// 超过这个长度就只转义、不上色：超长输出（几十万字符）高亮会明显卡顿
const CODE_HIGHLIGHT_MAX = 120000;

// 每种语言的正则只编译一次（spec 对象是常量，用 WeakMap 缓存）
const codeRegexCache = typeof WeakMap === 'function' ? new WeakMap() : null;

// ---------- 语言别名：代码块里写的语言名 → 用哪个解析器 ----------
const CODE_LANG_ALIASES = {
  c: 'c', h: 'c',
  cpp: 'cpp', 'c++': 'cpp', cxx: 'cpp', cc: 'cpp', hpp: 'cpp', hxx: 'cpp', hh: 'cpp',
  java: 'java',
  cs: 'csharp', csharp: 'csharp', 'c#': 'csharp',
  js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', node: 'js',
  ts: 'ts', typescript: 'ts', tsx: 'ts',
  json: 'json', jsonc: 'jsonc', json5: 'jsonc',
  py: 'python', python: 'python', python3: 'python',
  go: 'go', golang: 'go',
  rust: 'rust', rs: 'rust',
  kt: 'kotlin', kotlin: 'kotlin',
  swift: 'swift',
  php: 'php',
  html: 'html', htm: 'html', xml: 'html', svg: 'html', xhtml: 'html', vue: 'html',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash', console: 'bash',
  terminal: 'bash', shellscript: 'bash',
  ps1: 'powershell', powershell: 'powershell', pwsh: 'powershell',
  bat: 'cmd', cmd: 'cmd', batch: 'cmd',
  sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql', oracle: 'sql', sqlite: 'sql',
  yaml: 'yaml', yml: 'yaml',
  diff: 'diff', patch: 'diff',
  dockerfile: 'dockerfile', docker: 'dockerfile',
  text: 'text', plaintext: 'text', txt: 'text'
};

// ---------- 词表 ----------
// 用空格分隔写在一起，省得一行一行打引号；加载时切成数组
function codeWords(text) {
  return String(text || '').split(/\s+/).filter(Boolean);
}

const CODE_WORDS = {
  c: codeWords('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while'),
  cppExtra: codeWords('alignas alignof and and_eq asm bitand bitor bool catch char16_t char32_t class compl constexpr const_cast decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public reinterpret_cast static_assert static_cast template throw try typeid typename using virtual wchar_t xor xor_eq override final'),
  java: codeWords('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield'),
  js: codeWords('async await break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield get set static of'),
  tsExtra: codeWords('type interface enum namespace declare readonly abstract implements private protected public keyof infer is as asserts satisfies unknown any never'),
  csharp: codeWords('abstract as base bool byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using virtual void volatile while async await var nameof'),
  go: codeWords('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
  rust: codeWords('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'),
  kotlin: codeWords('abstract actual annotation as by catch class companion const constructor continue crossinline data delegate do dynamic else enum expect external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package param private property protected public receiver reified return sealed set super suspend tailrec this throw try typealias typeof val var vararg when where while'),
  swift: codeWords('associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch is nil super self Self throw throws try'),
  php: codeWords('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield'),
  bash: codeWords('if then elif else fi for while until do done case esac in function select return local export readonly declare unset shift source alias time set true false'),
  powershell: codeWords('if elseif else foreach for while do switch function filter param begin process end try catch finally throw return break continue in'),
  cmd: codeWords('echo off on set if not exist else goto call start pause exit for in do dir cd copy move del type ren mkdir rmdir cls title color setlocal endlocal shift'),
  sql: codeWords('select from where and or not insert into values update set delete create table drop alter add column primary key foreign references join left right inner outer full on group by order having limit offset union all distinct as case when then else end null is in like between exists if begin commit rollback transaction index view'),
  dockerfile: codeWords('FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS')
};

// 数字：0x1F、0b1010、1_000、3.14、6.02e23、10L、1.5f、123n
const CODE_NUMBER_RE = '\\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\\d[\\d_]*(?:\\.[\\d_]+)?(?:[eE][+-]?\\d+)?)(?:[uUlLfFdDn]+)?\\b|\\.\\d+(?:[eE][+-]?\\d+)?[fFdD]?';

// ---------- 语言配置 ----------
// line / block：注释；strings：字符串引号；preproc：C 的 #include；
// variables / annotations / tag：该语言特有的单个正则；ignoreCase：关键字不分大小写
const CODE_LANG_SPECS = {
  c: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"], preproc: true,
    keywords: CODE_WORDS.c,
    types: codeWords('size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t FILE bool'),
    literals: codeWords('true false NULL'),
    builtins: codeWords('printf scanf sprintf snprintf fprintf fopen fclose fread fwrite malloc calloc realloc free memcpy memset strlen strcpy strncpy strcmp puts gets')
  },
  cpp: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"], preproc: true,
    keywords: CODE_WORDS.c.concat(CODE_WORDS.cppExtra),
    types: codeWords('size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t FILE bool std string vector map unordered_map set unordered_set unique_ptr shared_ptr ostream istream ifstream ofstream string_view'),
    literals: codeWords('true false nullptr NULL'),
    builtins: codeWords('cout cin cerr endl printf scanf malloc free memcpy memset strlen')
  },
  java: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"], triple: true, annotations: true,
    keywords: CODE_WORDS.java,
    types: codeWords('String Integer Long Double Float Boolean Character Byte Short Object List Map Set ArrayList HashMap HashSet LinkedList StringBuilder StringBuffer Math System Thread Exception RuntimeException Optional Stream Collectors'),
    literals: codeWords('true false null'),
    builtins: []
  },
  js: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'", '`'],
    keywords: CODE_WORDS.js,
    types: codeWords('Array Boolean Date Error Function JSON Map Math Number Object Promise Proxy Reflect RegExp Set String Symbol WeakMap WeakSet BigInt Intl'),
    literals: codeWords('true false null undefined NaN Infinity'),
    builtins: codeWords('console document window localStorage sessionStorage fetch setTimeout setInterval clearTimeout clearInterval requestAnimationFrame queueMicrotask structuredClone')
  },
  ts: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'", '`'],
    keywords: CODE_WORDS.js.concat(CODE_WORDS.tsExtra),
    types: codeWords('string number boolean object symbol bigint void any unknown never Array Record Partial Pick Omit Readonly'),
    literals: codeWords('true false null undefined NaN Infinity'),
    builtins: codeWords('console document window localStorage fetch setTimeout setInterval clearTimeout clearInterval')
  },
  csharp: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"],
    keywords: CODE_WORDS.csharp,
    types: codeWords('String Int32 Int64 Double Decimal Boolean Object List Dictionary Task Exception DateTime'),
    literals: codeWords('true false null'),
    builtins: codeWords('Console Write Read WriteLine ReadLine Math DateTime')
  },
  go: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"], preproc: false,
    keywords: CODE_WORDS.go,
    types: codeWords('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any'),
    literals: codeWords('true false nil iota'),
    builtins: codeWords('append cap close copy delete len make new panic print println recover')
  },
  rust: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"],
    keywords: CODE_WORDS.rust,
    types: codeWords('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Some None Result Ok Err Box Rc RefCell HashMap HashSet BTreeMap'),
    literals: codeWords('true false'),
    builtins: codeWords('println print format vec assert assert_eq assert_ne panic todo unimplemented matches')
  },
  kotlin: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"],
    keywords: CODE_WORDS.kotlin,
    types: codeWords('String Int Long Double Float Boolean Char List MutableList Map MutableMap Set Array Any Unit Nothing'),
    literals: codeWords('true false null'),
    builtins: codeWords('println print toString listOf mutableListOf mapOf setOf')
  },
  swift: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"],
    keywords: CODE_WORDS.swift,
    types: codeWords('Int Double Float String Bool Array Dictionary Optional Set Any AnyObject Void'),
    literals: codeWords('true false nil'),
    builtins: codeWords('print String NSLog')
  },
  php: {
    line: '//', block: ['/*', '*/'], strings: ['"', "'"], tag: '<\\?php|<\\?=',
    keywords: CODE_WORDS.php,
    types: codeWords('int float string bool array object mixed void self parent'),
    literals: codeWords('true false null'),
    builtins: codeWords('strlen count explode implode json_encode json_decode array_map array_filter sprintf printf'),
    variables: '\\$[A-Za-z_][\\w]*'
  },
  python: {
    line: '#', block: [], strings: ['"', "'"], triple: true, annotations: true,
    keywords: codeWords('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'),
    types: codeWords('str int float list dict set tuple bool bytes bytearray'),
    literals: codeWords('True False None self cls'),
    builtins: codeWords('print len range open enumerate zip map filter sum min max sorted isinstance super Exception ValueError TypeError')
  },
  bash: {
    line: '#', block: [], strings: ['"', "'", '`'],
    keywords: CODE_WORDS.bash,
    types: [],
    literals: [],
    builtins: codeWords('echo printf read cd pwd ls mkdir rmdir rm cp mv cat touch grep sed awk find xargs head tail sort uniq wc chmod chown curl wget git npm node python python3 pip sudo apt yum systemctl docker kill ps top df du env which exit trap exec eval test'),
    variables: '\\$\\{[^}]*\\}|\\$[A-Za-z_][\\w]*|\\$[0-9@#?*!$-]'
  },
  powershell: {
    line: '#', block: ['<#', '#>'], strings: ['"', "'"],
    keywords: CODE_WORDS.powershell,
    types: [],
    literals: codeWords('$true $false $null'),
    builtins: codeWords('Write-Host Write-Output Get-ChildItem Set-Location Get-Content Set-Content Select-Object Where-Object ForEach-Object Measure-Object Start-Sleep Invoke-WebRequest Invoke-RestMethod ConvertTo-Json ConvertFrom-Json Import-Module Get-Command Test-Path New-Item Remove-Item Copy-Item Move-Item Get-Process Stop-Process'),
    variables: '\\$[A-Za-z_][\\w:]*'
  },
  cmd: {
    line: '::', block: [], strings: ['"'], ignoreCase: true,
    keywords: CODE_WORDS.cmd,
    types: [],
    literals: [],
    builtins: codeWords('powershell cmd ipconfig ping net tasklist taskkill reg sc whoami'),
    variables: '%[\\w]+%|![\\w]+!'
  },
  sql: {
    line: '--', block: ['/*', '*/'], strings: ['"', "'"],
    keywords: CODE_WORDS.sql,
    types: codeWords('int integer varchar char text date datetime timestamp decimal numeric float boolean bigint smallint'),
    literals: codeWords('true false null'),
    builtins: codeWords('count sum avg min max coalesce cast now current_date upper lower length substring trim round concat'),
    ignoreCase: true
  },
  dockerfile: {
    line: '#', block: [], strings: ['"', "'"], ignoreCase: true,
    keywords: CODE_WORDS.dockerfile,
    types: [],
    literals: [],
    builtins: codeWords('apt apk pip npm yarn go node python'),
    variables: '\\$\\{?[A-Za-z_][\\w]*\\}?'
  }
};

// ---------- 小工具 ----------
function codeEscapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function codeStringPattern(quote) {
  const esc = codeEscapeRe(quote);
  return esc + '(?:[^' + esc + '\\\\]|\\\\.)*' + esc;
}

// 把一段文本包成 <span class="hljs-xxx">，文本先转义
function codeSpan(cls, text) {
  return '<span class="' + cls + '">' + escapeHtml(text) + '</span>';
}

// ---------- 通用解析器（C 家族 / Python / Bash / SQL …） ----------
function codeBuildRegex(spec) {
  const parts = [];
  const classes = [];

  function add(pattern, cls) {
    parts.push('(' + pattern + ')');
    classes.push(cls);
  }

  if (spec.block && spec.block.length === 2) {
    add(codeEscapeRe(spec.block[0]) + '[\\s\\S]*?(?:' + codeEscapeRe(spec.block[1]) + '|$)', 'hljs-comment');
  }
  if (spec.line) {
    add(codeEscapeRe(spec.line) + '[^\\n]*', 'hljs-comment');
  }
  if (spec.preproc) {
    add('^[ \\t]*#[^\\n]*', 'hljs-meta');
  }
  if (spec.tag) {
    add('(?:' + spec.tag + ')', 'hljs-meta');
  }
  if (spec.triple) {
    add('"""[\\s\\S]*?(?:"""|$)', 'hljs-string');
    add("'''[\\s\\S]*?(?:'''|$)", 'hljs-string');
  }
  (spec.strings || []).forEach(function (quote) {
    add(codeStringPattern(quote), 'hljs-string');
  });
  add(CODE_NUMBER_RE, 'hljs-number');
  if (spec.annotations) {
    add('@[A-Za-z_][\\w.]*', 'hljs-meta');
  }
  if (spec.variables) {
    add(spec.variables, 'hljs-variable');
  }
  if (spec.literals && spec.literals.length) {
    add('\\b(?:' + spec.literals.map(codeEscapeRe).join('|') + ')\\b', 'hljs-literal');
  }
  if (spec.keywords && spec.keywords.length) {
    add('\\b(?:' + spec.keywords.map(codeEscapeRe).join('|') + ')\\b', 'hljs-keyword');
  }
  if (spec.types && spec.types.length) {
    add('\\b(?:' + spec.types.map(codeEscapeRe).join('|') + ')\\b', 'hljs-type');
  }
  if (spec.builtins && spec.builtins.length) {
    add('\\b(?:' + spec.builtins.map(codeEscapeRe).join('|') + ')\\b', 'hljs-built_in');
  }
  // 函数名：标识符后面紧跟 (，例如 println( / foo(
  add('[A-Za-z_$][\\w$]*(?=\\s*\\()', 'hljs-title');

  return {
    re: new RegExp(parts.join('|'), 'gm' + (spec.ignoreCase ? 'i' : '')),
    classes: classes
  };
}

function codeHighlightWithSpec(code, spec) {
  // 正则只跟 spec 有关；流式渲染会反复重画同一个代码块，缓存一次，别每次都重新编译
  let built = codeRegexCache ? codeRegexCache.get(spec) : null;
  if (!built) {
    built = codeBuildRegex(spec);
    if (codeRegexCache) codeRegexCache.set(spec, built);
  }
  const re = built.re;
  const classes = built.classes;
  let out = '';
  let last = 0;
  re.lastIndex = 0;

  let m = re.exec(code);
  while (m !== null) {
    if (m.index > last) out += escapeHtml(code.slice(last, m.index));

    let cls = '';
    for (let k = 0; k < classes.length; k++) {
      if (m[k + 1] !== undefined) {
        cls = classes[k];
        break;
      }
    }
    out += cls ? codeSpan(cls, m[0]) : escapeHtml(m[0]);
    last = re.lastIndex;

    if (m[0] === '') re.lastIndex++; // 防御零宽匹配，避免死循环
    m = re.exec(code);
  }

  out += escapeHtml(code.slice(last));
  return out;
}

// ---------- JSON / JSONC ----------
function codeHighlightJson(code, allowComment) {
  const tokenRe = new RegExp(
    allowComment
      ? '("(?:[^"\\\\]|\\\\.)*")|(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)|\\b(true|false|null)\\b|(\\/\\/[^\\n]*)|(\\/\\*[\\s\\S]*?\\*\\/)'
      : '("(?:[^"\\\\]|\\\\.)*")|(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)|\\b(true|false|null)\\b',
    'g'
  );

  let out = '';
  let last = 0;
  let m = tokenRe.exec(code);
  while (m !== null) {
    if (m.index > last) out += escapeHtml(code.slice(last, m.index));

    if (m[1] !== undefined) {
      // 后面紧跟冒号的就是键，否则是普通字符串（不用 slice，直接跳到下一个非空白字符）
      let at = tokenRe.lastIndex;
      while (at < code.length && /\s/.test(code.charAt(at))) at++;
      out += codeSpan(code.charAt(at) === ':' ? 'hljs-attr' : 'hljs-string', m[1]);
    } else if (m[2] !== undefined) {
      out += codeSpan('hljs-number', m[2]);
    } else if (m[3] !== undefined) {
      out += codeSpan('hljs-literal', m[3]);
    } else if (m[4] !== undefined || m[5] !== undefined) {
      out += codeSpan('hljs-comment', m[0]);
    } else {
      out += escapeHtml(m[0]);
    }

    last = tokenRe.lastIndex;
    if (m[0] === '') tokenRe.lastIndex++;
    m = tokenRe.exec(code);
  }

  out += escapeHtml(code.slice(last));
  return out;
}

// ---------- HTML / XML ----------
function codeHighlightHtml(code) {
  const out = [];
  const len = code.length;
  let i = 0;

  while (i < len) {
    const lt = code.indexOf('<', i);
    if (lt < 0) {
      out.push(escapeHtml(code.slice(i)));
      break;
    }
    if (lt > i) out.push(escapeHtml(code.slice(i, lt)));

    // <!-- 注释 -->
    if (code.startsWith('<!--', lt)) {
      const end = code.indexOf('-->', lt + 4);
      const stop = end < 0 ? len : end + 3;
      out.push(codeSpan('hljs-comment', code.slice(lt, stop)));
      i = stop;
      continue;
    }

    // <!DOCTYPE>、<?xml ?> 之类
    if (code.charAt(lt + 1) === '!' || code.charAt(lt + 1) === '?') {
      const gt = code.indexOf('>', lt);
      const stop = gt < 0 ? len : gt + 1;
      out.push(codeSpan('hljs-meta', code.slice(lt, stop)));
      i = stop;
      continue;
    }

    const head = /^<\/?([A-Za-z][\w:.-]*)/.exec(code.slice(lt));
    if (!head) {
      out.push(escapeHtml(code.charAt(lt)));
      i++;
      continue;
    }

    const isClose = code.charAt(lt + 1) === '/';
    out.push(escapeHtml(isClose ? '</' : '<'));
    out.push(codeSpan('hljs-name', head[1]));
    let pos = lt + head[0].length;
    const tagLower = head[1].toLowerCase();

    // 属性名 + 属性值
    while (pos < len) {
      const ch = code.charAt(pos);
      if (ch === '>') break;
      if (ch === '/' && code.charAt(pos + 1) === '>') break;

      if (/\s/.test(ch)) {
        out.push(escapeHtml(ch));
        pos++;
        continue;
      }

      const attr = /^[^\s=>/]+/.exec(code.slice(pos));
      if (!attr) {
        out.push(escapeHtml(ch));
        pos++;
        continue;
      }
      out.push(codeSpan('hljs-attr', attr[0]));
      pos += attr[0].length;

      let j = pos;
      while (j < len && /\s/.test(code.charAt(j))) j++;
      if (code.charAt(j) === '=') {
        j++;
        while (j < len && /\s/.test(code.charAt(j))) j++;
        out.push(escapeHtml(code.slice(pos, j)));
        const q = code.charAt(j);
        if (q === '"' || q === "'") {
          let k = j + 1;
          while (k < len && code.charAt(k) !== q) k++;
          k = Math.min(k + 1, len);
          out.push(codeSpan('hljs-string', code.slice(j, k)));
          pos = k;
        } else {
          const val = /^[^\s>]+/.exec(code.slice(j));
          if (val) {
            out.push(codeSpan('hljs-string', val[0]));
            pos = j + val[0].length;
          } else {
            pos = j;
          }
        }
      }
    }

    // 结束符 > 或 />
    if (code.startsWith('/>', pos)) {
      out.push(escapeHtml('/>'));
      pos += 2;
    } else {
      out.push(escapeHtml('>'));
      pos += 1;
    }
    i = pos;

    // <script> / <style> 里的内容分别按 JS / CSS 上色
    if (!isClose && (tagLower === 'script' || tagLower === 'style')) {
      const closeTag = '</' + tagLower;
      const closeIndex = code.toLowerCase().indexOf(closeTag, i);
      const stop = closeIndex < 0 ? len : closeIndex;
      const inner = code.slice(i, stop);
      out.push(tagLower === 'script' ? highlightCode(inner, 'js') : highlightCode(inner, 'css'));
      i = stop;
    }
  }

  return out.join('');
}

// ---------- CSS ----------
function codeHighlightCssChunk(chunk) {
  // 选择器：@media / .class / #id / [attr] / :pseudo / 标签名
  const re = /(@[\w-]+)|([.#][\w-]+)|(\[[^\]]*\])|(::?[\w-]+(?:\([^)]*\))?)|([A-Za-z][\w-]*)/g;
  let out = '';
  let last = 0;
  let m = re.exec(chunk);
  while (m !== null) {
    if (m.index > last) out += escapeHtml(chunk.slice(last, m.index));
    if (m[1] !== undefined) out += codeSpan('hljs-keyword', m[1]);
    else if (m[2] !== undefined) out += codeSpan('hljs-selector-class', m[2]);
    else if (m[3] !== undefined) out += codeSpan('hljs-attr', m[3]);
    else if (m[4] !== undefined) out += codeSpan('hljs-selector-pseudo', m[4]);
    else out += codeSpan('hljs-selector-tag', m[0]);
    last = re.lastIndex;
    if (m[0] === '') re.lastIndex++;
    m = re.exec(chunk);
  }
  out += escapeHtml(chunk.slice(last));
  return out;
}

function codeHighlightCss(code) {
  const out = [];
  const len = code.length;
  let i = 0;
  let depth = 0;
  let stmtStart = true;

  while (i < len) {
    const rest = code.slice(i);

    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? len : end + 2;
      out.push(codeSpan('hljs-comment', code.slice(i, stop)));
      i = stop;
      continue;
    }

    const ch = code.charAt(i);

    if (ch === '"' || ch === "'") {
      let k = i + 1;
      while (k < len && code.charAt(k) !== ch && code.charAt(k) !== '\n') {
        if (code.charAt(k) === '\\') k++;
        k++;
      }
      k = Math.min(k + 1, len);
      out.push(codeSpan('hljs-string', code.slice(i, k)));
      i = k;
      continue;
    }

    if (ch === '{') {
      out.push(escapeHtml('{'));
      depth++;
      stmtStart = true;
      i++;
      continue;
    }

    if (ch === '}') {
      out.push(escapeHtml('}'));
      depth = Math.max(0, depth - 1);
      stmtStart = true;
      i++;
      continue;
    }

    if (depth === 0) {
      // 选择器部分：一直吃到 { 或 } 为止
      let j = i;
      while (j < len && code.charAt(j) !== '{' && code.charAt(j) !== '}') j++;
      out.push(codeHighlightCssChunk(code.slice(i, j)));
      i = j;
      continue;
    }

    // 块内：属性名
    if (stmtStart) {
      const prop = /^([ \t]*)([A-Za-z-]+)([ \t]*:)/.exec(rest);
      if (prop) {
        out.push(escapeHtml(prop[1]));
        out.push(codeSpan('hljs-attribute', prop[2]));
        out.push(escapeHtml(prop[3]));
        i += prop[0].length;
        stmtStart = false;
        continue;
      }
      stmtStart = false;
    }

    // 块内：值
    const important = /^!\s*important\b/.exec(rest);
    if (important) {
      out.push(codeSpan('hljs-keyword', important[0]));
      i += important[0].length;
      continue;
    }

    const hex = /^#[0-9a-fA-F]{3,8}\b/.exec(rest);
    if (hex) {
      out.push(codeSpan('hljs-number', hex[0]));
      i += hex[0].length;
      continue;
    }

    const num = /^-?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|fr|deg|turn|dpi)?\b/.exec(rest);
    if (num) {
      out.push(codeSpan('hljs-number', num[0]));
      i += num[0].length;
      continue;
    }

    const url = /^url\([^)]*\)/.exec(rest);
    if (url) {
      out.push(codeSpan('hljs-string', url[0]));
      i += url[0].length;
      continue;
    }

    const fn = /^[A-Za-z-]+(?=\()/.exec(rest);
    if (fn) {
      out.push(codeSpan('hljs-built_in', fn[0]));
      i += fn[0].length;
      continue;
    }

    const word = /^[A-Za-z-]+/.exec(rest);
    if (word) {
      out.push(escapeHtml(word[0]));
      i += word[0].length;
      continue;
    }

    if (ch === ';') {
      out.push(escapeHtml(';'));
      stmtStart = true;
      i++;
      continue;
    }

    out.push(escapeHtml(ch));
    i++;
  }

  return out.join('');
}

// ---------- YAML ----------
function codeHighlightYaml(code) {
  const lines = code.split('\n');
  const rendered = lines.map(function (line) {
    if (/^\s*#/.test(line)) return codeSpan('hljs-comment', line);
    if (/^\s*(---|\.\.\.)\s*$/.test(line)) return codeSpan('hljs-meta', line);

    let main = line;
    let comment = '';
    // 找不在引号里的行尾注释
    let quote = '';
    for (let k = 0; k < line.length; k++) {
      const ch = line.charAt(k);
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '#' && (k === 0 || /\s/.test(line.charAt(k - 1)))) {
        main = line.slice(0, k);
        comment = line.slice(k);
        break;
      }
    }

    const m = /^(\s*(?:-\s+)?)([^:\s][^:]*?)(\s*:)(\s*)(.*)$/.exec(main);
    if (!m) {
      // 纯文本 / 列表项：只转义，行尾注释照旧上色
      return escapeHtml(main) + (comment ? codeSpan('hljs-comment', comment) : '');
    }

    let out = escapeHtml(m[1]);
    out += codeSpan('hljs-attr', m[2]);
    out += escapeHtml(m[3]);
    out += escapeHtml(m[4]);
    out += codeHighlightYamlValue(m[5]);
    if (comment) out += codeSpan('hljs-comment', comment);
    return out;
  });
  return rendered.join('\n');
}

function codeHighlightYamlValue(value) {
  const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(true|false|null|yes|no|on|off)\b|\b-?\d+(?:\.\d+)?\b|(&[\w]+|\*[\w]+)/g;
  let out = '';
  let last = 0;
  let m = re.exec(value);
  while (m !== null) {
    if (m.index > last) out += escapeHtml(value.slice(last, m.index));
    if (m[1] !== undefined) out += codeSpan('hljs-string', m[1]);
    else if (m[2] !== undefined) out += codeSpan('hljs-literal', m[2]);
    else if (m[3] !== undefined) out += codeSpan('hljs-number', m[3]);
    else out += codeSpan('hljs-symbol', m[0]);
    last = re.lastIndex;
    if (m[0] === '') re.lastIndex++;
    m = re.exec(value);
  }
  out += escapeHtml(value.slice(last));
  return out;
}

// ---------- diff ----------
function codeHighlightDiff(code) {
  return code.split('\n').map(function (line) {
    if (/^(\+\+\+|---|@@)/.test(line)) return codeSpan('hljs-meta', line);
    if (line.charAt(0) === '+') return codeSpan('hljs-addition', line);
    if (line.charAt(0) === '-') return codeSpan('hljs-deletion', line);
    return escapeHtml(line);
  }).join('\n');
}

// ---------- 入口 ----------
function normalizeCodeLang(language) {
  const key = String(language == null ? '' : language).trim().toLowerCase();
  return CODE_LANG_ALIASES[key] || '';
}

function highlightCode(code, language) {
  const text = String(code == null ? '' : code);
  const lang = normalizeCodeLang(language);
  if (!text || !lang || lang === 'text' || text.length > CODE_HIGHLIGHT_MAX) {
    return escapeHtml(text);
  }

  try {
    if (lang === 'json') return codeHighlightJson(text, false);
    if (lang === 'jsonc') return codeHighlightJson(text, true);
    if (lang === 'html') return codeHighlightHtml(text);
    if (lang === 'css') return codeHighlightCss(text);
    if (lang === 'yaml') return codeHighlightYaml(text);
    if (lang === 'diff') return codeHighlightDiff(text);

    const spec = CODE_LANG_SPECS[lang];
    if (!spec) return escapeHtml(text);
    return codeHighlightWithSpec(text, spec);
  } catch (err) {
    // 高亮只是锦上添花，任何意外都不能影响正文渲染
    return escapeHtml(text);
  }
}
