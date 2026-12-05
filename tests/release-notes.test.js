'use strict';

const fs = require('fs');
const path = require('path');
const { extractNotes } = require('../scripts/release-notes.js');

const SAMPLE = `# 變更紀錄

說明文字。

## [Unreleased]

## [0.2.0] - 2026-12-10

### 新增

- 功能甲
- 功能乙

### 修正

- 問題丙

## [0.1.10] - 2026-12-08

- 第十個修訂版

## [0.1.1] - 2026-12-06

- 第一個修訂版

[Unreleased]: https://example.com/compare/v0.2.0...HEAD
[0.2.0]: https://example.com/compare/v0.1.10...v0.2.0
`;

describe('extractNotes', () => {
  it('取出指定版本的段落，不含標題與下一個版本', () => {
    expect(extractNotes(SAMPLE, '0.2.0')).toBe(
      '### 新增\n\n- 功能甲\n- 功能乙\n\n### 修正\n\n- 問題丙',
    );
  });

  it('版本可以帶 v 前綴', () => {
    expect(extractNotes(SAMPLE, 'v0.1.10')).toBe('- 第十個修訂版');
  });

  it('0.1.1 不會誤取到 0.1.10', () => {
    expect(extractNotes(SAMPLE, '0.1.1')).toBe('- 第一個修訂版');
  });

  it('最後一個版本不會把檔尾的連結定義帶進來', () => {
    expect(extractNotes(SAMPLE, '0.1.1')).not.toMatch(/example\.com/);
  });

  it('版本號裡的點不會被當成萬用字元', () => {
    expect(() => extractNotes(SAMPLE, '0x2x0')).toThrow(/找不到版本/);
  });

  it('找不到版本時丟錯，訊息指出版本', () => {
    expect(() => extractNotes(SAMPLE, '9.9.9')).toThrow(/9\.9\.9/);
  });

  it('段落是空的時丟錯', () => {
    expect(() => extractNotes(SAMPLE, 'Unreleased')).toThrow(/空的/);
  });

  it('處理 CRLF 換行', () => {
    expect(extractNotes(SAMPLE.replace(/\n/g, '\r\n'), '0.1.10')).toBe('- 第十個修訂版');
  });
});

describe('專案的 CHANGELOG.md', () => {
  it('有 package.json 目前版本的段落', () => {
    const { version } = require('../package.json');
    const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    expect(extractNotes(changelog, version).length).toBeGreaterThan(0);
  });
});
