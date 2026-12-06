# TripNeeder LINE 整合現況與建議

盤點日期：2026-12-06

## 摘要

目前 LINE 整合是「LINE 官方帳號聊天機器人＋TripNeeder 網站帳號連接」。LINE 聊天在 LINE App 內進行，網站提供 LINE 綁定、解除及已完成行程恢復頁；目前程式未見 LIFF SDK 初始化或專用 LIFF 應用，因此行程詳細連結是一般網站頁面，不是嵌入式 LIFF 畫面。

現有主要能力是：Google 帳號綁定、在 LINE 選擇行程時長與交通方式、分享目前位置、確認 20 點費用、生成最多三套 AI 行程、查看雨天備案，並可回網站恢復已付款行程；實際方案數以驗證結果為準。

## 畫面與程式位置

| 使用者看到的畫面 | 現有位置 | 作用 |
| --- | --- | --- |
| LINE 聊天室 | LINE 官方帳號對話（不是網站聊天室） | 歡迎訊息、圖文行程卡、快捷回覆、位置分享、費用確認、雨備 |
| LINE 帳號連接 | 網站 `/line-connect`，由首頁 LINE 連接卡引導 | 使用既有 Google 帳號登入，明確確認後轉到 LINE 官方帳號連接確認 |
| 連接狀態／解除 | 首頁中的 `LineAccountPanel` | 查看是否已連接；使用者可解除 |
| LINE 已完成行程恢復 | 網站 `/line-trip/:generationId` | 登入原綁定帳號後，從已保存快照恢復已付款行程；另可前往最近行程 |

主要實作檔案：

- `api/line-webhook.ts`：驗簽、接收 LINE 事件、處理文字／位置／按鈕事件、回覆與推送。
- `api/bind-line.ts`、`api/_lib/line-security.ts`：登入後連接／解除、LINE account link 及簽章、短效 nonce、身分和限流保護。
- `api/_lib/line-flex.ts`：歡迎、登入、點數不足、確認費用、行程方案及雨備圖文卡。
- `api/generate-trip.ts`：共用既有行程生成與點數流程。
- `src/pages/LineConnectPage.tsx`、`src/components/LineAccountPanel.tsx`、`src/pages/LineTripPage.tsx`：網站上的連接與恢復頁。
- `src/router.tsx`：註冊 `/line-connect`、`/line-trip/:generationId` 路由。

## LINE 使用流程

```mermaid
flowchart TD
  A[加 LINE 官方帳號好友／開啟聊天] --> B{已綁定 TripNeeder 帳號？}
  B -- 否 --> C[LINE 發送短效連接連結]
  C --> D[網站登入 Google 並確認連接]
  D --> E[LINE 官方帳號確認，Webhook 完成綁定]
  B -- 是 --> F[選時長]
  E --> F
  F --> G[選交通方式]
  G --> H[分享目前位置]
  H --> I[確認條件與 20 點費用]
  I -- 取消 --> J[不扣點]
  I -- 確認 --> K[共用生成／原子扣點並保存行程]
  K --> L[LINE 收到通過驗證的行程 Flex 卡與雨備入口]
  L --> M[網站登入原帳號恢復已完成行程]
```

聊天細節：

1. 尚未綁定時，Bot 提供專屬連接網址；已綁定但點數不足時，提示到網站點數中心。
2. 快捷回覆提供 2、3、6、10 小時；交通方式有機車、汽車、大眾運輸。
3. 使用者傳送 LINE 位置後，Bot 顯示規劃條件與 20 點費用，需再確認才生成；取消不扣點。
4. 成功後推送通過驗證的行程卡，可切換雨天室內備案，或開網站看完整時間軸／恢復行程。候選或條件不足時可能少於三案。
5. 付款、已完成快照和點數帳本共用現有生成管線；相同確認卡重送設計為冪等，避免重複扣點。

LINE 官方帳號連接採 Messaging API 的一次性 link token 與 account link webhook 流程，網站帳號身分由登入 session 確認，而非由前端任意指定。LINE 平台的帳號連接機制說明：[LINE 帳號連接](https://developers.line.biz/en/docs/messaging-api/linking-accounts/)。

## 設定配置

`.env.example` 列出的 LINE server-side 設定名稱：

| 變數 | 用途 | 設定注意事項 |
| --- | --- | --- |
| `LINE_CHANNEL_SECRET` | 驗證 LINE webhook 簽章 | 必須和 Messaging API channel 的 access token 同一個 channel |
| `LINE_CHANNEL_ACCESS_TOKEN` | Bot 回覆、推送及發出帳號連接 token | 僅 server-side，不能加 `VITE_` |
| `LINE_APP_URL` | LINE 連接與行程卡的網站根網址 | 必須是實際部署的 HTTPS origin，不含路徑、query 或 hash |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | server 端 LINE 身分、點數、快照等受控資料操作 | service role key 僅放 server environment，不可放前端或提交到 Git |

短期對話選擇另需套用 `supabase/migrations/022_line_chat_preferences.sql`。此表只保存帳號識別、時長、交通方式與有效期限，不保存訊息內容或位置座標；過期資料不再使用，實體資料仍需定期清理。資料庫不支援時維持原有單一執行個體的暫存退路，確認卡仍顯示實際選項。實際部署前須確認 migration 狀態，勿假設已套用。

另外沿用既有 Supabase Auth 與行程生成服務設定。此程式盤點只能確認變數名稱與程式讀取位置，不能證明 Vercel Production／Preview 已填入正確值，也不能讀取或驗證秘密內容。

部署端還需要 LINE Developers 將 Webhook URL 指向該環境的 `/api/line-webhook` 並啟用 Use webhook；Supabase OAuth Redirect URLs 要包含實際部署域名下的 `/line-connect` 及 `/line-trip/*`。實際 channel、網域、Vercel raw request body、LINE Verify 與真人帳號往返仍須到部署環境確認。完整安全交接紀錄見 [`line-integration-safe-20261112.zh-TW.md`](security/line-integration-safe-20261112.zh-TW.md)。

## 目前功能狀態與缺口

| 項目 | 程式現況 | 判斷／需注意 |
| --- | --- | --- |
| 帳號連接與解除 | 已有網站連接頁、狀態顯示、解除 API；使用 LINE 官方 account link | 程式流程完整；外部 channel 與正式環境需真人驗收 |
| 聊天規劃 | 文字快捷回覆、位置分享、費用確認、取消；時長與交通暫存 15 分鐘 | 資料庫 migration 套用後可跨執行個體讀取；資料庫未更新時仍使用記憶體退路。確認卡可再調整，不依賴暫存作為扣點憑證 |
| 行程結果 | Flex 圖文卡、三套方案、雨天備案、網站恢復快照 | LINE 卡目前只顯示「天氣請至網站查看即時預報」提示，並未附上實際區域天氣／降雨數值 |
| 點數 | 可輸入「查詢點數」；生成成功後扣 20 點 | 不足時導向網站點數中心；LINE 尚未提供交易明細或點數購買流程 |
| 收藏／我的地點／分享社群 | 最近行程、收藏及地點清單可在聊天室查看；輸入「搜尋地點 關鍵字」可選擇加入 | 地點先存入未分類；旅人分享仍前往網站；僅讀取已綁定會員的雲端資料 |
| 天氣與個人偏好 | 已移除 LINE 查詢與設定入口 | 網站上的天氣儀表板和個人偏好維持原有功能 |
| 快捷選單／LIFF | 提供六格 Rich Menu 與快捷回覆 | 新版需先部署 webhook 再更新測試帳號選單；LIFF 尚未整合：[Rich Menu](https://developers.line.biz/en/docs/messaging-api/using-rich-menus/)、[LIFF](https://developers.line.biz/en/docs/liff/overview/) |
| Webhook 重送 | 程式使用 `webhookEventId` 產生穩定生成識別，生成付款流程設計冪等 | LINE 可重送 webhook，且可能改變事件順序；部署 Console 的 redelivery 設定及端到端驗收仍要確認：[Webhook 接收與重送](https://developers.line.biz/en/docs/messaging-api/receiving-messages/) |

**正式上線前的重點驗收：** 真實帳號登入、連接、解除與跨帳號拒絕；LINE Verify／Webhook 原始簽章驗證；一筆成功生成及重送不重複扣點；結果卡可由原帳號恢復；低點數與 LINE API 失敗時的訊息正確；確認 Vercel 同步生成耗時及 webhook redelivery 行為。安全交接文件也明確記錄這些外部人工驗收尚未完成，因此此報告不把它們描述成已在線上驗證。

## 建議整合進 LINE 的功能

依照低風險、和目前流程接近的順序：

### 優先做：LINE 快速入口與狀態查詢

- 新版 Rich Menu 提供排行程、點數、最近行程、收藏、我的地點及旅人分享。
- 最近行程、收藏與我的地點直接在 LINE 顯示；旅人分享開啟網站。
- 連接後顯示簡單帳號狀態；未連接時只引導綁定，不洩漏會員資料。

### 第二階段：讓 LINE 行程卡更有用

- 將首頁已存在的天氣 API 用於行程區域，補上當下天氣、接下來數小時降雨機率；若資料無法取得就清楚顯示「暫無資料」，不要使用假數值。
- 在 Flex 卡加入收藏／取消收藏、分享行程到 LINE、開啟網站完整行程等入口；收藏與分享需要以綁定會員身份呼叫既有 API，維持原有權限規則。
- 加入「下次出發／常用地點」快捷選擇，但讓使用者明確選擇分享位置或已保存地點，避免暗中持續追蹤 GPS。

### 第三階段：LINE 內的輕量規劃與社群

- 以 LIFF／LINE MINI App 提供較豐富的地點搜尋、預算、標籤、天氣和分享行程詳情；不必把整個網站 UI 搬進聊天室。
- 旅人分享的熱門行程通知、留言／按讚通知、行前提醒（須由使用者主動訂閱並可關閉）。
- 點數不足時提供明確選項：查看明細、前往網站處理；付款或點數增加仍應沿用已驗證的 server-side 帳務，不在聊天訊息直接改點數。

## 建議優先順序

1. 先完成外部部署驗收與失敗訊息／Webhook 重送核對。
2. 驗收 Rich Menu，並按需求擴充既有網站入口。
3. 將真實區域天氣與短時降雨放進結果卡。
4. 增加點數、最近行程、收藏查詢等低風險查詢功能。
5. 再評估收藏／分享互動、通知與 LIFF 迷你介面。

## 圖文選單設定

先確認已套用 `023_line_account_binding.sql`、`024_line_save_personal_place.sql`，其中 024 僅供已驗證綁定的 LINE 使用者新增自己的地點；新增資料仍遵守原本 500 筆上限。未套用 024 時無法在 LINE 加入新地點。

`docs/line-rich-menu.png` 為 2500 × 1686 圖片，頂部吉祥物及標題區連往網站首頁，下方保留六個功能；`scripts/line-rich-menu.mjs` 透過 LINE Messaging API 設定。先部署支援新版按鈕的 webhook，確認 `.env.local` 中的 `LINE_CHANNEL_ACCESS_TOKEN` 是目標帳號的 token，再於專案目錄執行（請自行替換帳號 ID 和網站網址）：

```powershell
node scripts/line-rich-menu.mjs inspect '@官方帳號ID' https://網站網域
node scripts/line-rich-menu.mjs apply '@官方帳號ID' https://網站網域
```

若已存在預設選單，先用 `inspect` 查詢目前 ID，再把該 ID 放在 `apply` 最後作為取代參數。工具會核對帳號與舊選單 ID，舊選單不會被刪除；圖片上傳失敗也不會啟用未完成的選單。官方帳號管理後台或個別使用者的選單可能有不同優先順序，需在手機 LINE 實測。`scripts/create-line-rich-menu-image.ps1` 可在 Windows PowerShell 7 重新產生圖片。

這份文件主要依工作區 source 與既有安全交接文件整理；部署狀態仍應實際確認。
