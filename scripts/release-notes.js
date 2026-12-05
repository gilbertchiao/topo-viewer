#!/usr/bin/env node
'use strict';

/**
 * 從 CHANGELOG.md 擷取某個版本的段落，當成 GitHub Release 的說明。
 *
 * 用法：node scripts/release-notes.js <版本> [CHANGELOG 路徑]
 *   版本可以寫 0.1.4 或 v0.1.4。結果印到 stdout。
 *   找不到該版本的段落、或段落是空的，會以非 0 結束，讓發布流程停下來，
 *   避免發出沒有說明的 Release。
 */

const fs = require('fs');
const path = require('path');

/**
 * @param {string} changelog CHANGELOG.md 的內容
 * @param {string} version 版本號，可帶或不帶 v 前綴
 * @returns {string} 該版本的段落內容（不含標題那一行）
 */
function extractNotes(changelog, version) {
  const wanted = String(version).replace(/^v/, '');
  const lines = changelog.split(/\r?\n/);

  // 版本標題的格式是「## [0.1.4] - 2026-12-05」；用字串比對，版本號裡的點不會被當成萬用字元
  const isHeading = (line) => /^## \[/.test(line);
  const start = lines.findIndex((line) => line.startsWith(`## [${wanted}]`));
  if (start === -1) {
    throw new Error(`CHANGELOG 裡找不到版本 ${wanted} 的段落（應有一行以「## [${wanted}]」開頭）`);
  }

  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (isHeading(line)) break;
    // 檔案最後的連結定義（[0.1.4]: https://…）不屬於任何版本的內容
    if (/^\[[^\]]+\]:\s/.test(line)) break;
    body.push(line);
  }

  const notes = body.join('\n').trim();
  if (!notes) {
    throw new Error(`CHANGELOG 裡版本 ${wanted} 的段落是空的，請先寫上這一版的變更`);
  }
  return notes;
}

if (require.main === module) {
  const [version, file] = process.argv.slice(2);
  if (!version) {
    console.error('用法：node scripts/release-notes.js <版本> [CHANGELOG 路徑]');
    process.exit(2);
  }
  const changelogPath = path.resolve(file || path.join(__dirname, '..', 'CHANGELOG.md'));
  try {
    process.stdout.write(`${extractNotes(fs.readFileSync(changelogPath, 'utf8'), version)}\n`);
  } catch (error) {
    console.error(`擷取 Release 說明失敗：${error.message}`);
    process.exit(1);
  }
} else {
  module.exports = { extractNotes };
}
