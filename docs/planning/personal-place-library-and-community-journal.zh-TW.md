# 個人地點資料庫與旅人分享心得相簿：規劃書

**狀態：部分實作完成；Takeout 與行程候選整合尚未實作**
**檢視基準：2026-12-05；目前分支：`main`**

## 執行清單

- [x] 旅人分享詳情優先呈現作者心得，支援作者編輯、相簿上傳／刪除／排序與預設展開的行程。
- [x] 新增獨立的單一地點搜尋與個人清單頁；搜尋結果依瀏覽器當次定位由近到遠排序，並修正窄版搜尋結果跑版。
- [x] 新增 migration 020，為個人地點、心得與照片設定 RLS、容量限制及私有 Storage 權限。
- [x] 新增解析、防護與隔離 PostgreSQL migration 測試。
- [ ] Takeout CSV／ZIP 匯入。
- [ ] 將個人地點接入行程推薦候選池。
- [ ] Google Data Portability API 直接授權匯入。
- [ ] 真實 Supabase Storage 上傳／刪除與瀏覽器端照片 metadata 回歸測試。

## 1. 目標與建議決策

新增兩組彼此隔離的功能：

1. 使用者匯入並整理自己在 Google Maps 儲存的地點，之後可選擇把這些地點納入行程候選。
2. 旅人分享詳情以分享者心得為主，新增相簿，將詳細行程改為可展開／收合的清單。

**建議先以 Google Takeout 匯入作為台灣使用者的第一版入口。**Google Maps Platform Places API 用來查地點資料，不是讀取使用者 Google Maps 收藏清單的 API；官方另有 Data Portability API 匯出流程，但 Google 目前列出的「將資料分享給第三方」支援地區不含台灣。若日後台灣支援且 TripNeeder 完成 Google OAuth 應用程式審核，再加上直接授權匯入。台灣使用者仍可用 Google Takeout 產生 Saved 匯出檔並匯入。[Google Maps 匯出 Saved 清單說明](https://support.google.com/maps/answer/7280933)；[第三方資料移轉支援地區](https://support.google.com/accounts/answer/14452558)；[Data Portability API 開發流程](https://developers.google.com/data-portability/user-guide/introduction)

兩項功能都應採**新增資料表、服務與獨立 UI**方式，維持現有收藏、最近生成、行程候選預設流程、分享列表、按讚、留言、瀏覽數與非分享詳情頁原樣運作。

## 2. 目前專案基礎與影響邊界

- Supabase 用戶端目前採公開 anon key、PKCE 登入：[supabaseClient.ts](../../src/services/auth/supabaseClient.ts)。新功能的使用者資料仍須由 RLS 限制到登入者本人；不可把 service role key 放進前端。
- 收藏與最近生成行程存在 `trip_records`，並有使用者範圍的 RLS：[003_trip_records.sql](../../supabase/migrations/003_trip_records.sql)、[tripRecordService.ts](../../src/services/tripRecords/tripRecordService.ts)。個人地點需另存，不併入或改寫這張表。
- 旅人分享透過 `shared_trip_feed` 等 RPC 讀取，前端另做格式驗證；分享方案會經白名單清理，公開資料不含原始 `input`、地址或座標：[communityService.ts](../../src/services/community/communityService.ts)、[communityData.ts](../../src/services/community/communityData.ts)、[019_weather_integration_forward_repair.sql](../../supabase/migrations/019_weather_integration_forward_repair.sql)。心得與相簿不可繞過此公開資料邊界。
- 分享詳情目前由 [DetailPage.tsx](../../src/pages/DetailPage.tsx) 依 `source=community` 分流；可只改分享詳情區塊，不改收藏、最近行程與一般生成詳情。
- 已新增私有 Supabase Storage 相簿與分享心得 migration 020；仍須在目標 Supabase 專案套用 migration 才能使用。

## 3. 個人地點資料庫

### 3.1 使用者流程

1. 在主選單開啟獨立的「我的地點」頁，輸入地名、地址或關鍵字；Takeout 上傳入口尚未實作。
2. 伺服器端以 Places Text Search 回傳最多 10 筆；使用者勾選單筆或多筆結果後確認匯入，搜尋本身不會保存或公開。
3. 個人清單保存 Place ID，並支援去重與移除；地點名稱與分類會在頁面載入時向 Places 取得，不寫入資料庫。
4. 搜尋及 Places 回傳資料都經前後端格式檢查；搜尋限流；不得把個人清單內容傳入旅人分享。
5. Takeout 匯入與行程篩選「納入我的地點」仍待後續實作。

Google 的 `saved.collections` 匯出可能包含清單與收藏項目的標題、URL、備註、標籤及圖片；不同資料動作產生的欄位可能不同，因此匯入器要採欄位白名單與容錯解析，不能假設每列欄位齊全。[Saved 資料格式](https://developers.google.com/data-portability/schema-reference/save)

### 3.2 單一地點搜尋與選取匯入

此入口已實作，適用於使用者只記得一個地標、店名、地址或搜尋詞，想從相關結果挑選地點的情境；Takeout 清單匯入尚未實作。

1. 使用者輸入地點名稱、地址或簡短關鍵字；目前入口只接受文字搜尋，尚未解析 Google Maps 分享連結。前端限制輸入長度，不直接抓取使用者提供的網址。
2. 前端把查詢送到專用服務端搜尋端點；服務端重新驗證登入狀態、查詢長度與速率，再呼叫 Google Places Text Search。端點重用 `api/_lib/google-places.ts` 的 Places 能力，並與行程候選 API 分開。
3. 目前最多回傳 10 筆搜尋結果，顯示地點名稱、類別、地址、Google Maps 連結與直線距離；允許瀏覽器定位時，伺服器從 Google Places 回傳候選中按距離排序。名稱等 Places 資料及定位只在本次操作中使用，不寫入資料庫；尚未提供分頁或營業資訊。
4. 使用者勾選想保存的結果並確認。只保存選取項目的 Place ID；未選結果不進資料庫，結果依使用者與 Place ID 去重，已有項目標示「已收藏」。目前個人清單尚未支援命名分類、備註與標籤。
5. Places 名稱、地址、類別及 Maps URL 只保留在前端記憶體，重新載入時按已保存 Place ID 重新查詢；資料庫不保存 Places 詳情。
6. 搜尋結果若缺少有效 Place ID 或名稱，前端會略過，不加入清單。匯入完成會回報新增數量與已存在數量。

搜尋的結果是 Google Places 依查詢相關性回傳的候選，不代表使用者 Google Maps 收藏，也不會自動匯入他人的地點清單。使用者仍要逐筆選取；行程生成時還要經過既有地點、營業時間、距離與路線驗收。

### 3.3 匯入流程與檔案格式

#### 建議載入流程

1. 使用者選擇「上傳收藏清單」或「搜尋地點」；兩條流程共用同一套預覽、去重、選清單與匯入結果介面。
2. CSV／ZIP 檔案先在瀏覽器檢查副檔名、大小及可讀性，再解析至暫存預覽；原始檔不上傳、不持久化。ZIP 只解開符合白名單的 Saved CSV，不自動匯入檔案中的照片或整份帳戶其他資料。
3. 解析器採欄位白名單，只讀清單描述、地點標題、Maps URL、備註、標籤及 comment；不認得的欄位忽略。符合 Google Maps 地點網址的列才進入地點配對；其他網址或非地點收藏列顯示略過原因。
4. 使用者在預覽頁可取消勾選、改清單、查看重複與未配對項目；只有按下「確認匯入」才寫入所選列。寫入以批次／冪等方式執行，避免網路重試重複新增。
5. 結果頁列出新增、已存在、未配對、非地點／格式錯誤及失敗數量，並提供下載錯誤摘要（不得包含敏感原始資料）。匯入完成後可刪除個人地點庫及其備註。

#### 第一版檔案格式

- **支援 `.csv`**：對應 Google Saved collections 匯出；建議以 UTF-8／UTF-8 BOM 讀取，使用標準 CSV parser 支援引號、逗號及欄位內換行。欄位可能因服務或使用者操作而缺漏，不能用固定欄位位置解析。
- **可選支援 `.zip` 作為 Takeout 容器**：若開發樣本確認目錄結構，僅解開白名單路徑下的 Saved CSV；限制壓縮檔大小、解壓總大小、檔案數與壓縮比，拒絕巢狀壓縮、路徑穿越及非預期檔案。未完成 ZIP 安全測試前，先只開放 CSV。
- **欄位對應**：`collection_description` 可出現在 CSV 開頭，後接空白列；收藏項目可包含 `title`、`item_content_url`、`note`、`tags`、`comment`。欄位存在與內容型態依 Google 匯出而變；解析前以標題列／schema 對應，不依賴固定排序。[Google Saved schema](https://developers.google.com/data-portability/schema-reference/save)
- **暫不接受**任意 JSON、KML／KMZ、PDF、截圖或整份 Google 帳戶任意格式匯出；未來若擴充，每種格式需各自建立驗證器與匿名化測試樣本。
- **建議初始上限**：CSV 10 MiB、10,000 列；ZIP 若啟用，壓縮檔 10 MiB、解壓後 50 MiB、最多 100 個檔案。這些是產品端防護值，可依真實測試調整；超限時在上傳前清楚告知，不送到伺服器。

#### Google Maps 分享連結的定位

Google Maps 的自訂清單可設為 `Shared`，讓持有連結者查看；清單擁有者也能另行邀請協作者編輯。系統預設清單中的「已加星號地點」不能直接分享。Google 文件也指出，能查看清單的人可能看到加入清單者的姓名與個人照片，以及誰新增或編輯了地點／備註，所以分享者要先確認清單內容與可見範圍。[Google Maps 清單分享說明](https://support.google.com/maps/answer/7280933?hl=en_)；[協作者與可見資訊](https://support.google.com/maps/answer/7280933?co=GENIE.Platform%3DAndroid&hl=en-419)

**這種連結適合讓人直接在 Google Maps 查看／協作，不等於授權 TripNeeder 以 API 讀取整份清單。**第一版不應以伺服器爬取分享頁面或把分享連結當成匯入 API；可把它當外部參考連結，真正匯入仍使用使用者自己的 Takeout CSV／ZIP，或使用者逐筆搜尋並選取。若未來驗證 Google 匯出可帶入其追蹤清單，仍需用測試匯出檔確認行為後再承諾支援。

### 3.4 資料模型與來源處理

已新增而非改造 `trip_records`：

- `user_saved_places`：目前僅保存 `user_id`、`place_id`、`created_at`，並以使用者／Place ID 去重；目前尚未建立自訂收藏分類或 Takeout 清單匯入。
- Google 地點名稱、地址、分類與 Maps URL 不持久化；清單載入時只向伺服器請求前 10 個已收藏 Place ID 的最新 Places 資料，其他項目可按「載入地點名稱」。
- 個人清單目前尚未進入行程推薦候選池；這是刻意分開的後續階段，避免更動現有生成流程。

行程生成時只載入**目前登入者選取的清單**。伺服器以 Google Places 重新確認地點狀態、類型、營業時間與路線；再將有效候選接到既有候選驗收流程。個人地點是候選來源／偏好，不是跳過營業時間、距離、導航或資料驗證的捷徑。關閉選項時，不送出、不讀取個人地點，並維持原候選流程。

Google Places 內容另受快取限制：Places 的 place ID 可長期保存；商家名稱、地址、評價與座標不能一律當作自有資料長期複製到資料庫。建議資料庫保存使用者自己的清單、備註、來源 URL 及 place ID，需顯示的 Google 地點資料則使用服務端即時查詢並遵守欄位與期限規範。[Places API 資料儲存政策](https://developers.google.com/maps/documentation/places/web-service/policies)

### 3.5 Google 連線的分期方式

**尚未實作：Takeout 匯入。**後續可解析 Saved CSV；若支援 ZIP，盡量在瀏覽器端解壓與解析，只保存使用者確認的 Place ID。不得保存整份 Takeout 檔案。

**後續：Data Portability API。**若台灣支援與 Google 審核條件改變，再評估 `dataportability.saved.collections` 或更窄的 Maps scope。此流程是 OAuth 同意、啟動 archive job、輪詢狀態、短時效簽署網址下載與解析，不是把一般 Google 登入權限當作讀取收藏。官方要求應用程式審核，部分 scope 可能要求額外安全審查；使用者可選擇一次或限期授權，匯入目的、隱私權政策、刪除能力都要先完成。[Data Portability API 審核與政策](https://developers.google.com/data-portability/user-guide/overview)；[scope 分級](https://developers.google.com/data-portability/user-guide/scopes)

## 4. 旅人分享心得與相簿

### 4.1 詳情頁面

分享詳情頁建議改成以下順序：

1. 行程標題、分享者名稱與分享日期。
2. **分享者心得**作為主要閱讀區，支援段落、字數提示與編輯；公開前顯示預覽。心得是作者公開內容，不把生成摘要、私人輸入或住址混進心得欄位。
3. **相簿**以響應式縮圖呈現，支援放大檢視、順序調整、替代文字／說明，以及作者刪除。
4. **行程安排**以可收合清單呈現，預設展開，讓讀者一進頁面就能看到行程站點；仍可手動收合。展開後保留每站時間、地點與地圖／導航入口。雨備行程若存在，可作另一個收合區塊。
5. 既有按讚、瀏覽數、留言與分享者管理功能保持可用；留言置於行程資訊之後。

僅 `source=community` 使用此版面。舊分享若沒有心得或相片，須正常顯示，不因缺欄位崩潰；分享列表卡片不需變更。

### 4.2 建議資料與檔案安全

- 新增 `shared_trip_journals`，以 `shared_trip_id` 關聯分享行程，保存作者心得與更新時間；最大字數在前端與資料庫雙重驗證。另新增 `shared_trip_photos` 保存分享 ID、物件路徑、順序、作者說明、替代文字、狀態與建立時間。
- 新增私有 Storage bucket。作者上傳、讀取、刪除都須經 Storage RLS 驗證 `auth.uid()` 與分享擁有者；讀者只可讀仍公開分享的相簿照片。Storage RLS 可控制每種物件操作；私有 bucket 可用短效簽署 URL 提供公開分享頁閱覽。[Supabase Storage 存取控制](https://supabase.com/docs/guides/storage/security/access-control)；[公開／私有 bucket 差異](https://supabase.com/docs/guides/storage/buckets/fundamentals)
- 建議每分享最多 12 張、單張原檔上限 8 MiB；接受 JPEG／PNG／WebP，伺服器或可信任影像流程重新編碼、縮圖並移除 EXIF／GPS；不可只信任瀏覽器提供的 MIME type。
- 檔案名稱使用隨機 ID，不使用原檔名；驗證實際檔案簽章、像素尺寸、總上傳量、檔案數與每使用者速率。照片附說明使用純文字，避免 HTML／腳本注入。
- 取消分享時要立即停止新簽署公開照片 URL，並安排 Storage 物件刪除。資料表 FK cascade 不會自行刪除 Storage 檔案；需有可重試的清理佇列／服務。簽署網址採短效，降低取消分享後舊網址存活時間。
- 不把 service role key 放到前端；新增資料及檔案操作依賴使用者 JWT 與 RLS，只有無法由使用者權限安全完成的背景清理才由服務端處理。

## 5. 建議實作順序

| 階段 | 工作內容 | 可驗收結果 |
|---|---|---|
| 0. 可行性與資料規範 | 確認 Google Takeout 測試檔、CSV 欄位、Place ID／URL 命中率、單一搜尋結果品質與 API 額度、資料保留說明及刪除流程；確認台灣的 Data Portability API 支援狀態。 | 有匿名化匯入樣本與搜尋測試案例；未核准 OAuth 前不依賴直接連線。 |
| 1. 個人地點庫 | **部分完成**：新增 Place ID 表與 RLS、單一搜尋、勾選匯入、列表與刪除；Takeout 未實作。 | 只能讀寫自己的 Place ID；只匯入使用者確認的搜尋結果；不改收藏與最近行程。 |
| 2. 行程候選接入 | **未完成**：尚未把個人地點納入行程篩選或生成。 | 後續獨立 opt-in 並通過原本營業／距離／路線驗收。 |
| 3. 心得資料 | **已完成**：作者心得可新增／修改，RLS 只允許分享作者管理；分享 feed 契約不變。 | 舊分享無心得仍可讀；非作者不可修改。 |
| 4. 相簿與收合行程 | **已完成**：私有 Storage、照片上傳／刪除／排序、心得優先與收合行程。 | 只有公開分享可讀；取消分享先清檔；相片限制與前端 WebP 重編碼生效。 |
| 5. 回歸與分批開放 | 本機／隔離資料庫測試，先讓測試帳號啟用，再逐步開放。 | 所有新增測試通過；舊版分享資料可相容；可關閉新功能旗標回到舊行為。 |

資料庫只新增後續 migration，不改寫既有 migration。建議地點庫、心得與相簿 schema 分開遷移，方便逐階段回復；Storage 清理與 DB 刪除行為需在隔離資料庫及測試 bucket 實測。

## 6. 自動化測試與「其他功能不變」守門

### 個人地點匯入與隱私

- Takeout CSV／ZIP 樣本測試：欄位缺失、非 UTF-8、重複列、錯誤 URL、超大檔、錯誤副檔名、ZIP 路徑穿越／壓縮炸彈、空清單與部分成功；每筆不合法資料只被略過並回報原因，不造成整頁錯誤。
- 已完成：單一搜尋回傳格式／Place ID 驗證、重複項目清理、相片格式／大小驗證、migration 020 在隔離 PGlite 中測試 RLS、心得照片可見與作者權限。
- 後續測試：搜尋 API 空白／超長輸入、未登入／限流、未選取項目不保存、只保存勾選項目、重複匯入與 API 錯誤時頁面穩定性。
- 分享清單連結測試：辨識為外部參考網址，不會由服務端抓取任意 URL；不將分享連結誤當成 OAuth 授權或可程式化的清單匯出。
- RLS 整合測試：使用者 A 不得讀取、修改、刪除使用者 B 的清單或地點；匿名帳號不可存取個人資料；清單刪除與地點刪除符合預期。
- 候選流程測試：opt-in 關閉時輸入、候選清單、查詢呼叫數與既有基準一致；開啟時測試合法 Place ID、無法配對、停業、營業時間未知、超距、重複及跨使用者 ID；新增候選仍須通過既有營業時間與交通驗收。
- 測試個人收藏永不出現在公開分享 RPC、分享卡片、其他使用者候選或日誌明文中；刪除帳號／地點庫時依政策刪除匯入資料。

### 心得、照片與分享相容性

- 心得欄位的空值、最大長度、HTML／腳本內容、作者／非作者讀寫權限測試。
- Storage 測試：檔案型別偽裝、過大檔案、超過張數、錯誤 owner path、未公開分享、簽署網址過期、取消分享後清理重試；EXIF GPS 不得出現在處理後檔案。
- 分享投影測試：新欄位只從指定 RPC 回傳；feed 還是原 schema；相簿 URL、心得與圖片 metadata 不得把住址、起點座標、原始行程輸入或使用者 email 一起公開。
- UI 測試：分享心得優先、無心得舊資料相容、相簿空狀態、放大／關閉、鍵盤操作、收合行程、手機窄版；一般 `generated`／`recent`／`favorites` 詳情路由快照不變。

### 專案回歸門檻

- 執行新增單元測試、社群安全測試、migration 相容測試、收藏／最近行程測試、候選搜尋／營業時間／路線測試、`npm run build` 與 `git diff --check`。
- 避免只靠完整頁面快照：再加 API/RPC contract 測試，確認 `shared_trip_feed`、按讚、留言、瀏覽計數與分頁行為不變。
- 新候選來源與分享 UI 各用 feature flag；測試「旗標關閉」結果與基準一致。凡沒有明確新增入口的流程，不讀取個人地點、不上傳照片、不更改資料。
- 任何既有測試基準如需變動，必須有新需求對應的原因；不得為了讓新功能測試通過而放寬既有行程營業時間、路線與分享隱私驗收。

## 7. 主要風險與待決條件

1. **Google 直接匯入可用性：**目前官方支援第三方移轉的地區名單不含台灣，因此第一版應以 Takeout 檔案匯入為主，直接 API 授權列為未來條件式功能。[Google 支援地區清單](https://support.google.com/accounts/answer/14452558)
2. **欄位與地點配對品質：**Takeout 匯出格式會依資料而異；匯入先做預覽與人工確認，Place ID 配對失敗不得自動建立虛構座標。
3. **分享清單連結不是匯入授權：**自訂清單連結可讓持有者在 Google Maps 查看（若擁有者開啟分享），但 TripNeeder 不應因此推定可抓取清單；「已加星號地點」也不能直接分享。先用使用者自己的匯出檔或逐筆 Places 搜尋匯入。
4. **Places 使用條款：**匯入個人資料與 Places API 回傳資料要分開記錄來源；保存與顯示 Google 資料前需依現行政策確認允許欄位與期限。
5. **公開照片與分享撤下：**分享照片本身就是公開內容，介面要有清楚的公開提示；私有 bucket、短效簽署網址和刪檔佇列需一起設計，不能只有資料列刪除。
6. **成本與濫用：**設匯入大小、解析列數、單帳號候選查詢量、照片張數與流量上限；上傳重試要冪等，避免重複扣費或產生孤兒物件。

## 8. 本次範圍與完成標準

**本機已修改，未更動遠端分支。**新增單一地點搜尋匯入與旅人心得／相簿／預設展開行程；搜尋結果會在取得瀏覽器定位後由近到遠排序；Takeout 匯入及行程候選接入仍待實作。新增定向測試 17 項全數通過，`npm run lint` 通過。`npm run build` 尚未通過：目前工作目錄缺少已列於 `package.json` 的 `@line/bot-sdk`，TypeScript 在三個既有 LINE 檔案無法解析該套件；需安裝專案依賴後再重跑。新 migration 020 尚須套用到目標 Supabase，Storage 實際上傳／刪除仍未用真實 Supabase 專案驗收。

## 參考來源

- [Google Maps 說明：匯出 Saved 清單](https://support.google.com/maps/answer/7280933)
- [Google 帳戶說明：分享資料給第三方及支援地區](https://support.google.com/accounts/answer/14452558)
- [Google Data Portability API：流程總覽](https://developers.google.com/data-portability/user-guide/introduction)
- [Google Data Portability API：Saved schema](https://developers.google.com/data-portability/schema-reference/save)
- [Google Maps 說明：建立及分享地點清單](https://support.google.com/maps/answer/7280933?hl=en_)
- [Google Data Portability API：審核與資料政策](https://developers.google.com/data-portability/user-guide/overview)
- [Google Places API：資料儲存與快取政策](https://developers.google.com/maps/documentation/places/web-service/policies)
- [Supabase Storage：RLS 存取控制](https://supabase.com/docs/guides/storage/security/access-control)
- [Supabase Storage：私有與公開 bucket](https://supabase.com/docs/guides/storage/buckets/fundamentals)
