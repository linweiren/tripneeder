# TripNeeder 部署檢查清單

本清單用於 Preview 與 Production 發布，涵蓋程式檢查、Supabase migration、Vercel 環境變數及登入與點數流程。

## 本機確認

- 執行 `npm run lint`。
- 執行 `npm run build`。
- 執行 `npm run test:unit`；此命令包含分享資料安全、行程多樣性、天氣解析與隔離 PostgreSQL migration 測試。
- 開啟 `http://localhost:5173/login`，確認登入頁可載入。
- 未登入呼叫 `/api/generate-trip` 應回 401。
- 登入後以模擬供應商送出 AI 分析，驗證成功時扣 20 點。
- 模擬 AI 分析失敗，確認顯示 `分析失敗不扣除點數`，且不扣點。
- `/points` 可顯示帳號、餘額與交易紀錄。
- `npm run points:manager` 可啟動本機點數管理器。

## 合併與 CI

- Pull request 必須通過 GitHub Actions 的 lint、production build 與 unit checks。
- 在 GitHub 分支保護設定中，將 `Lint, build, and unit tests` 設為必要檢查；workflow 本身不會自動設定分支保護。
- 程式碼若依賴新的資料表、函式或 RPC，先部署相容的 Supabase migration，再發布會呼叫它的前端/API。
- Production 僅由確認過的 `main` 版本部署；`weather` 上的修改需經 review 與 CI 後再合併。

## Supabase migrations

- 先在 Supabase Dashboard 備份或確認可用的還原點。
- 使用 Supabase CLI 確認連結的是正確專案，並檢查 `supabase migration list`。
- 執行 `supabase db push --dry-run`，確認待套用 migration 與預期一致，再執行 `supabase db push`。
- 套用完成後再次檢查 migration list，確認版本沒有缺漏或分歧。
- 本次使用者確認 011～018 尚未部署。若目標停在 010，應依序套用修正版 011～019；另保留 dev 的三個 20261027 時間戳 Migration。若 dev 時間戳版本已部署，先核對待套用順序與歷史，不能重跑已部署版本。
- 修正版不刪除或清洗寫回舊分享／互動／交通原文。原始資料由受限資料表保留，公開 feed 使用安全投影並隱藏異常資料。資料清理或復原須另行決定；已部署舊版請依 [安全升級路徑](docs/weather-integration-upgrade.md) 評估 019 向前修補。
- migration 執行失敗時先保留錯誤訊息並調查 schema 與 migration 紀錄；不要只修改 migration history 來標記成功。

### 新帳號初始 40 點

1. 核對目標環境的 migration 紀錄與 `initialize_user_profile()` 定義，確認已有每帳號交易鎖定。確認 `auth.users` 和 `profiles` 沒有另外發放點數的 trigger 或 Auth Hook。保存 `pg_get_functiondef('public.initialize_user_profile()'::regprocedure)` 的輸出作為回滾定義。
2. 先在測試環境驗證 `20261207024558_initial_points_40.sql`。初始點數由 RPC 發放並寫入交易紀錄，`profiles.points_balance` 的欄位預設值 0 用於尚未領點的資料列。已建立但尚未領點的帳號在首次完成初始化時也適用 40 點。
3. 正式發布獲確認後，先只套用此 migration，再發布相同版本的前端與 API。正式 migration 紀錄中，舊版 `020` 和 `021` 分別以 `20261207011733` 和 `20261207011757` 登記。若此差異阻擋 `db push --dry-run`，改以單檔套用並驗證函式，成功後登記本次版本。確認新帳號餘額為 40 點、LINE 與網頁共用餘額，重新登入或重新綁定後僅有一筆初始點數紀錄。
4. 回滾時以新的 forward migration 恢復步驟 1 保存的函式定義，並回復前一版前端與 API。若先前定義與 `20261027111646_initial_points_concurrency.sql` 相同，可用其中的函式定義。回滾只影響之後的首次領點，已取得 40 點的帳號餘額與交易紀錄按原值保留。

## Vercel Environment Variables

瀏覽器可讀取的變數僅限 Supabase URL 與 anon key：

```txt
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
```

Vercel server-side 需要設定：

```txt
SUPABASE_URL=...
SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
OPENAI_API_KEY=...
GOOGLE_PLACES_API_KEY=...
CWA_API_KEY=...
```

依功能選用：

```txt
OPENAI_MODEL=gpt-4.1-mini
MOENV_API_KEY=...
```

`SUPABASE_SERVICE_ROLE_KEY` 是 dev 的生成 Session、恢復與原子扣點保存所必需；缺少時付費生成會安全停止。只有持久限流可以在缺少此 key 或服務故障時退回執行個體內限流。此 key 只能放在 server-side 環境變數，不可加上 `VITE_` 前綴。`MOENV_API_KEY` 僅在啟用空氣品質資料時需要，缺少時天氣仍可顯示。私密 API key 絕不可放入任何 `VITE_` 變數。

## Vercel 專案設定

- 專案類型：Vite。
- Build Command：`npm run build`。
- Output Directory：`dist`。
- Install Command：預設 `npm install` 即可。
- 已加入 `vercel.json`，將 SPA 深層路由 rewrite 到 `/index.html`，避免 `/login`、`/points`、`/plans/:id` 重新整理時 404。

## Supabase

- 遠端 migration 狀態需依目標 Supabase 專案確認，不可假設所有環境都已套用相同版本。
- Authentication Provider：Google 已啟用。
- Authentication URL Configuration 本機已包含：

```txt
Site URL: http://localhost:5173
Redirect URLs: http://localhost:5173/**
```

- Vercel 網址確認後，補上正式網址：

```txt
Site URL: https://<vercel-domain>
Redirect URLs: https://<vercel-domain>/**
```

## Google Cloud OAuth

Google OAuth Client 的 Authorized redirect URI 應使用 Supabase callback：

```txt
https://<supabase-project-ref>.supabase.co/auth/v1/callback
```

部署到 Vercel 後，一般不需要把 Vercel 網址放進 Google OAuth callback；Vercel 網址需放在 Supabase URL Configuration。

## 試用前安全檢查

- production `dist` 不應出現 OpenAI、Google Places、CWA、MOENV 或 service role key。
- `.env` 不應提交。
- `.env.example` 只能放 placeholder。
- `點數管理器` 不放到使用者端導覽或 App UI。
- 部署後確認安全回應標頭存在，且 Google OAuth、地理定位與 SPA 深層路由仍正常。

## 組員試用驗收路徑

- 組員開啟正式網址。
- 點 `登入`，使用尚未建立 TripNeeder 帳號的 Google 帳號登入。
- 登入成功後回到首頁。
- `/points` 顯示 40 點、可生成 2 次及一筆 `初始點數` 紀錄。
- 在測試環境使用模擬供應商驗證兩次成功生成各扣 20 點，餘額依序顯示 20 和 0，第三次回覆點數不足。
- 重新登入或綁定、解除後重新綁定 LINE，確認點數與 `分析扣點` 紀錄一致。
- 收藏與最近生成只顯示該組員自己的資料。
