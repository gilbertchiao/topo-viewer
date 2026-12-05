# 安全性政策

## 支援的版本

只有最新的 [Release](https://github.com/gilbertchiao/topo-viewer/releases/latest) 會收到安全性修正。回報前請先確認問題在最新版仍然存在。

## 回報漏洞

**請不要開公開的 issue 回報安全性問題。**

請用 GitHub 的私下回報功能：到這個 repo 的
[Security → Report a vulnerability](https://github.com/gilbertchiao/topo-viewer/security/advisories/new)
填寫表單。內容只有維護者看得到。

回報時請附上：

- 受影響的版本（`node embed.js --version` 的輸出，或下載的 Release 版本號）
- 重現步驟，以及能觸發問題的**虛構**資料檔
- 你認為的影響範圍

**請不要附上真實場站的拓樸資料。** 重現用的資料請改成虛構內容
（IP 用 192.0.2.0/24 這類文件保留位址）。

這是個人維護的專案，沒有承諾的回覆時限，會盡量在一週內回覆。
修正發布後，會在 Release 說明與 advisory 中公開說明，並依回報者意願列名致謝。

## 範圍

這個專案特別在意的問題：

- 資料檔的內容在 `viewer.html` 裡被當成 HTML 或程式執行（XSS）。
  檢視器會被內嵌資料後傳閱，資料裡的任何字串都不應該變成可執行的內容。
- `embed.js` 產生的 HTML 被資料內容破壞結構（例如資料裡的 `</script>`）。
- `embed.js` 讀寫到使用者沒有指定的檔案。
- 檢視器在載入資料後對外發出網路請求。設計上它完全離線，不應該連到任何地方。

不在範圍內：

- 內嵌資料的 HTML 被拿到的人看到資料內容。這是預期行為：內嵌後的檔案等同資料本身，
  請依資料的機敏程度管理它的傳閱。
- 只影響開發工具（測試、格式化）的相依套件漏洞，除非它能影響發布出去的檔案。
