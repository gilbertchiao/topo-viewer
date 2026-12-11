# 變更紀錄

格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，
版本號遵循 [Semantic Versioning](https://semver.org/lang/zh-TW/)。
資料格式另有自己的版本（`schemaVersion`），規則見 [資料格式說明](docs/data-format.md)。

## [Unreleased]

## [0.2.0] - 2026-12-11

資料格式 `schemaVersion` 升為 1.1（新增選填的 `layout`，1.0 的資料不用改）。

### 新增

- 微調排版：按「調整排版」後可以拖曳節點與收合的群組。
- 可以隨時在「自動排版」與「調整後排版」之間切換。
- 「匯出 JSON」：下載原本的資料加上排版調整（`layout`）。這份檔案再載入或用 `embed.js` 內嵌後，
  會直接顯示調整後的排版。含 `layout` 的檔案需要 0.2.0 以上的檢視器才能開啟。

### 變更

- 在展開的群組內的空白處拖曳，現在也會平移畫面（以前只有群組外的空白處可以）。
- Release 說明改為取自 `CHANGELOG.md` 裡該版本的段落。
- 以 npm `overrides` 將測試工具相依的 glob、minimatch 升到已修補的版本。

## [0.1.4] - 2026-12-05

檢視器的行為與資料格式都沒有變。這是第一個由 GitHub Actions 自動建置並發布的版本。

### 新增

- MIT 授權、安全性政策、貢獻指南、行為準則、issue 與 PR 範本。
- CI 與 Release 自動化（GitHub Actions）、Dependabot。
- GitHub Pages 線上示範（用範例資料）。

### 修正

- 建置時只取圖示的 `<svg>` 本體並檢查內容，不再用 regex 刪除註解（產出的檔案相同）。

## [0.1.3] - 2026-12-05

第一個公開版本。資料格式 `schemaVersion` 1.0。

### 新增

- `viewer.html`：單檔、離線可用的拓樸圖檢視器。群組收合展開、側欄詳細資料、搜尋、
  上下游路徑標示、圖例、深淺色。
- `embed.js`：檢查資料（`--check`），或把資料內嵌成可單獨傳閱的 HTML。
- `topology.schema.json`：資料格式的 JSON Schema。
- 兩份虛構範例：網路接線圖、服務流向圖。

[Unreleased]: https://github.com/gilbertchiao/topo-viewer/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/gilbertchiao/topo-viewer/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/gilbertchiao/topo-viewer/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/gilbertchiao/topo-viewer/releases/tag/v0.1.3
