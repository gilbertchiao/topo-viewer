# 貢獻指南

歡迎回報問題、提出建議或送 PR。這是個人維護的小專案，回覆可能不會很快，請見諒。

## 先讀這一段：不要貼真實的拓樸資料

這個 repo 是公開的。issue、PR、commit、截圖裡**都不要出現真實場站的資訊**：
場站名稱、真實 IP、MAC、主機名、設備清單、接線方式都算。

- 重現問題用的資料請改成虛構內容：IP 用 `192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`，
  MAC 用 `00:00:5E:00:53:xx`，網域用 `example.com`。
- 多半只需要描述資料的「形狀」就夠了，例如「16 個群組、巢狀 3 層、一台 switch 底下 9 個分區」。
- 截圖前請確認畫面上沒有真實資料，或改用 `examples/` 的範例重現。

不小心貼了真實資料，請立刻編輯或刪除，並告知維護者。

## 回報問題

開 issue 前請先：

1. 確認用的是最新的 Release。
2. 用 `node embed.js --check 資料.json` 檢查資料。多數「載不進去」的問題，錯誤訊息已經指出是哪個欄位。
3. 看一下 [資料格式說明](data-format.md)。

安全性問題請不要開公開 issue，見 [安全性政策](SECURITY.md)。

## 開發環境

需要 Node.js 24 以上。

```bash
npm install
npm run build        # 產生 dist/viewer.html、dist/embed.js、dist/topology.schema.json
npm test             # Jest
npm run format       # Prettier
```

用瀏覽器直接開 `dist/viewer.html`，把 `examples/` 裡的 JSON 拖進去就能看到結果。
各目錄的用途見 README 的「開發」一節。

## 送 PR

- 一個 PR 只做一件事。較大的改動請先開 issue 討論方向。
- 送出前在本機跑過 `npm run format`、`npm test`、`npm run build`。CI 會跑同一組檢查。
- 改到邏輯（`src/lib/`、`scripts/`）請補上或更新測試。
- 改到畫面請在 PR 裡說明怎麼驗證的，並附上用範例資料截的圖。
  檢視器必須維持用 `file://` 直接開啟、完全離線可用，不可以加入需要網路的資源。
- 改到資料格式（`schema/topology.schema.json`）時：
  - 只新增選填欄位是次版號變更（1.0 → 1.1）；會讓舊資料失效的是主版號變更，請先開 issue。
  - 同步更新 `docs/data-format.md`、範例與 `src/lib/validate.js` 的版本常數。
- 畫面上的取捨請記在 README 的「畫面上的設計取捨」。

### 程式風格

- JavaScript（不使用 TypeScript），格式交給 Prettier。
- 註解與文件用繁體中文，專業術語可以用英文。
- 可讀性優先於簡短；錯誤訊息要讓使用者知道是哪裡錯、怎麼修。
- 資料檔的內容放進 DOM 時一律用 `textContent`，不要用 `innerHTML`。
- 圖示用 Lucide 的 SVG，不用 emoji 或 unicode 符號。

### Commit 訊息

使用 [Conventional Commits](https://www.conventionalcommits.org/)：

```
<type>(<scope>): <簡短描述>
```

`type` 用 `feat`、`fix`、`refactor`、`chore`、`docs`；`scope` 選填（例如 `frontend`）。

## 授權

送出的貢獻會以本專案的 [MIT 授權](../LICENSE) 釋出。
