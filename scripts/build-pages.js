#!/usr/bin/env node
'use strict';

/**
 * 產生 GitHub Pages 的示範網站（dist/site）。
 * 先跑過 `npm run build`；這支腳本用建置出來的 embed.js 把範例內嵌成示範頁，
 * 所以示範頁和使用者自己用 embed.js 產生的檔案是同一條路徑做出來的。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const SITE = path.join(DIST, 'site');
const SAMPLES = ['network-sample', 'service-sample'];

function main() {
  for (const name of ['viewer.html', 'embed.js']) {
    if (!fs.existsSync(path.join(DIST, name))) {
      throw new Error(`找不到 dist/${name}，請先執行 npm run build`);
    }
  }

  fs.rmSync(SITE, { recursive: true, force: true });
  fs.mkdirSync(SITE, { recursive: true });

  fs.copyFileSync(path.join(DIST, 'viewer.html'), path.join(SITE, 'viewer.html'));
  fs.copyFileSync(path.join(ROOT, 'src', 'pages', 'index.html'), path.join(SITE, 'index.html'));
  fs.copyFileSync(path.join(ROOT, 'src', 'viewer', 'favicon.ico'), path.join(SITE, 'favicon.ico'));

  for (const name of SAMPLES) {
    // embed.js 會先檢查資料；沒通過會以非 0 結束，execFileSync 就會丟錯讓建置失敗
    execFileSync(
      process.execPath,
      [
        path.join(DIST, 'embed.js'),
        path.join(ROOT, 'examples', `${name}.json`),
        '-o',
        path.join(SITE, `${name}.html`),
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
  }

  for (const name of fs.readdirSync(SITE).sort()) {
    const size = fs.statSync(path.join(SITE, name)).size;
    console.log(`已產生 dist/site/${name}（${(size / 1024).toFixed(0)} KB）`);
  }
}

try {
  main();
} catch (error) {
  console.error(`產生示範網站失敗：${error.message}`);
  process.exit(1);
}
