#!/usr/bin/env node
'use strict';

/**
 * 建置腳本：把樣式、函式庫、schema、圖示、主程式全部塞進單一個 dist/viewer.html，
 * 並產生單檔、零相依的 dist/embed.js。
 *
 * 產出的 viewer.html 必須能用 file:// 直接開，所以：
 *   - 不用 ES module、不用 fetch，全部是一般的 inline script。
 *   - favicon 轉成 data URI。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

const pkg = JSON.parse(read('package.json'));
const schemaText = JSON.stringify(JSON.parse(read('schema', 'topology.schema.json')));

const ICONS = [
  'search',
  'folder-open',
  'sun',
  'moon',
  'zoom-in',
  'zoom-out',
  'maximize',
  'chevrons-down-up',
  'chevrons-up-down',
  'x',
  'map',
  'triangle-alert',
  'upload',
  'external-link',
  'locate-fixed',
  'wand-sparkles',
  'hand',
  'move',
  'download',
  'eraser',
  'check',
];

/**
 * 讀一個 Lucide 圖示，只取 <svg>…</svg> 本體並壓掉多餘空白。
 * 檔案開頭的授權註解不在取出的範圍內（授權資訊另外寫在 viewer.html 的函式庫註解裡）。
 * 取出的內容會以 innerHTML 放進頁面，所以這裡確認它只含預期的 SVG 標記。
 */
function loadIcon(name) {
  const file = path.join(ROOT, 'node_modules', 'lucide-static', 'icons', `${name}.svg`);
  if (!fs.existsSync(file)) {
    throw new Error(`找不到圖示 ${name}（${file}）`);
  }
  const match = /<svg[\s\S]*<\/svg>/.exec(fs.readFileSync(file, 'utf8'));
  if (!match) {
    throw new Error(`圖示 ${name} 的檔案裡找不到 <svg> 標記（${file}）`);
  }
  const svg = match[0];
  if (/<!--|<script|\son[a-z]+\s*=|javascript:/i.test(svg)) {
    throw new Error(`圖示 ${name} 含有不該出現的內容（註解、script 或事件屬性），拒絕內嵌`);
  }
  return svg
    .replace(/\s+/g, ' ')
    .replace(/> </g, '><')
    .replace('<svg', '<svg aria-hidden="true"')
    .trim();
}

/** 把 CommonJS 模組包成一個全域變數，讓它在沒有 module 系統的 inline script 裡可用。 */
function wrapModule(globalName, source) {
  return `var ${globalName} = (function () {\n  var module = { exports: {} };\n  var exports = module.exports;\n${source}\n  return module.exports;\n})();`;
}

/** inline script 裡不能出現 </script，否則 HTML 解析器會提早結束這個標籤。 */
function safeForInlineScript(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

/** 用函式當 replacement，避免內容裡的 $& 之類被 String.replace 當成特殊符號。 */
function fill(template, marker, content) {
  if (!template.includes(marker)) {
    throw new Error(`樣板裡找不到標記 ${marker}`);
  }
  return template.replace(marker, () => content);
}

function buildViewer() {
  const icons = Object.fromEntries(ICONS.map((name) => [name, loadIcon(name)]));

  const licenses = [
    `topo-viewer ${pkg.version}`,
    '內含的第三方函式庫（授權全文見各專案）：',
    `  Cytoscape.js ${pkg.devDependencies.cytoscape} - MIT License - https://js.cytoscape.org`,
    `  cytoscape-dagre ${pkg.devDependencies['cytoscape-dagre']} - MIT License - https://github.com/cytoscape/cytoscape.js-dagre`,
    `  dagre ${pkg.devDependencies.dagre} - MIT License - https://github.com/dagrejs/dagre`,
    `  Lucide icons ${pkg.devDependencies['lucide-static']} - ISC License - https://lucide.dev`,
  ].join('\n');

  const libs = [
    `/*\n${licenses}\n*/`,
    read('node_modules', 'cytoscape', 'dist', 'cytoscape.min.js'),
    read('node_modules', 'dagre', 'dist', 'dagre.min.js'),
    read('node_modules', 'cytoscape-dagre', 'dist', 'cytoscape-dagre.min.js'),
    `var TOPO_VERSION = ${JSON.stringify(pkg.version)};`,
    `var TOPO_SCHEMA = ${schemaText};`,
    `var TOPO_ICONS = ${JSON.stringify(icons)};`,
    wrapModule('TopoValidate', read('src', 'lib', 'validate.js')),
    wrapModule('TopoModel', read('src', 'lib', 'model.js')),
  ].join('\n;\n');

  const favicon = fs.readFileSync(path.join(ROOT, 'src', 'viewer', 'favicon.ico'));

  let html = read('src', 'viewer', 'template.html');
  html = html.replace(/<!--icon:([a-z0-9-]+)-->/g, (match, name) => {
    if (!icons[name]) throw new Error(`樣板用了沒列在 ICONS 裡的圖示：${name}`);
    return icons[name];
  });
  html = fill(html, '/*__FAVICON__*/', `data:image/x-icon;base64,${favicon.toString('base64')}`);
  html = fill(html, '/*__CSS__*/', read('src', 'viewer', 'style.css'));
  html = fill(html, '/*__LIBS__*/', safeForInlineScript(libs));
  html = fill(html, '/*__APP__*/', safeForInlineScript(read('src', 'viewer', 'app.js')));

  // embed.js 靠這個標籤找到放資料的位置；格式化工具若動到樣板，這裡要立刻發現
  const dataTags =
    html.match(/<script id="topo-data" type="application\/json">[\s\S]*?<\/script>/g) || [];
  if (
    dataTags.length !== 1 ||
    !/^<script id="topo-data" type="application\/json">\s*null\s*<\/script>$/.test(dataTags[0])
  ) {
    throw new Error(
      `viewer.html 裡應該恰有一個內容為 null 的 <script id="topo-data" type="application/json"> 標籤，實際找到 ${dataTags.length} 個`,
    );
  }
  return html;
}

function buildEmbed() {
  const source = read('scripts', 'embed.src.js');
  const start = '/*__BUNDLE_START__*/';
  const end = '/*__BUNDLE_END__*/';
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (from === -1 || to === -1) {
    throw new Error('embed.src.js 裡找不到 BUNDLE 標記');
  }
  const bundled = [
    `const TOPO_VIEWER_VERSION = ${JSON.stringify(pkg.version)};`,
    `const TOPO_SCHEMA = ${schemaText};`,
    wrapModule('TopoValidate', read('src', 'lib', 'validate.js')).replace(/^var /, 'const '),
  ].join('\n');
  return source.slice(0, from) + bundled + source.slice(to + end.length);
}

function main() {
  fs.mkdirSync(DIST, { recursive: true });
  const outputs = [
    ['viewer.html', buildViewer()],
    ['embed.js', buildEmbed()],
    ['topology.schema.json', read('schema', 'topology.schema.json')],
  ];
  for (const [name, content] of outputs) {
    fs.writeFileSync(path.join(DIST, name), content);
    console.log(`已產生 dist/${name}（${(Buffer.byteLength(content) / 1024).toFixed(0)} KB）`);
  }
}

try {
  main();
} catch (error) {
  console.error(`建置失敗：${error.message}`);
  process.exit(1);
}
