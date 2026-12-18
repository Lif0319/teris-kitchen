# てりずキッチン (`teris-kitchen`)

毎日の家庭料理レシピの検索・お気に入り・買い物リスト作成・おまかせガチャができる静的Webアプリです。

## ファイル構成

- `index.html` / `style.css` / `app.js` / `manifest.json` — フロントエンド本体（GitHub Pages 配信）
- `recipes.json` — 配信用レシピデータ（Googleスプレッドシートと同期）
- `update_recipe.mjs` — 自動取得・整形・Sheets同期の司令スクリプト
- `scripts/fetch_rakuten.mjs` — 楽天レシピAPI取得モジュール
- `scripts/fetch_youtube.mjs` — YouTube Data API v3 取得モジュール
- `scripts/normalize_gemini.mjs` — Gemini API による15列統一フォーマット整形・AIレシピ生成
- `scripts/sheets_sync.mjs` — Google Sheets API v4 連携（「シート1」同期・「実行ログ」記録）
- `.github/workflows/daily-recipe.yml` — 毎日 08:00 JST 実行の GitHub Actions ワークフロー

## GitHub Secrets 設定（Settings → Secrets and variables → Actions）

| Secret名 | 必須/任意 | 用途 |
| --- | --- | --- |
| `GEMINI_API_KEY` | 推奨（必須） | 外部レシピの整形・AIレシピ生成 |
| `RAKUTEN_APP_ID` | 任意 | 楽天レシピAPIからの取得 |
| `YOUTUBE_API_KEY` | 任意 | YouTube Data API v3 からの取得 |
| `GOOGLE_SPREADSHEET_ID` | 任意 | 台帳スプレッドシートID（`14QmP3E0_cRphT5AugAei9txWkvgY0YVmK-2F8Mxx8DI`） |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | 任意 | 台帳スプレッドシートへ編集権限を持つサービスアカウントのJSON全文 |
