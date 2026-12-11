# TOIDO Web 仕様書

問い（TOI）から始まるTODOアプリ「TOIDO」のWeb版。Googleログインで使い、個人版とグループ版がある。
グループは招待制で、グループごとに2ch風の掲示板を持つ。

## 1. 構成

- 自前サーバー1プロセス。Node.js 22.13以上、Express、SQLite（組み込みの `node:sqlite`）。
- フロントはビルド不要のバニラJS（ESモジュール）SPA。サーバーが `public/` を配信する。
- 依存は最小限: `express`, `google-auth-library` のみ（テストは `node:test`）。

```
web/
  server/        index.js(起動) app.js(createApp) db.js auth.js routes/*.js lib/*.js
  public/        index.html css/ js/（js/lib/ は下記「unsloth担当」）
  test/          APIテスト（node:test）
  unsloth/       unsloth担当モジュールの仕様・生成スクリプト
  .env.example  Dockerfile  README.md  package.json
```

環境変数: `PORT`(既定3000) `DATABASE_PATH`(既定 ./data/toido.db) `GOOGLE_CLIENT_ID` `SESSION_SECRET`
`BASE_URL`(招待URL生成とOrigin検証用) `NODE_ENV` `DEV_LOGIN`(=1で開発用ログインを有効化。`NODE_ENV=production` では必ず無効)。
`createApp({ dbPath, env })` はテストから `:memory:` DBで起動できること。

## 2. 認証と初回登録

1. フロントは Google Identity Services のボタンでIDトークン(credential)を得て `POST /api/auth/google` に送る。
2. サーバーは `google-auth-library` で検証（audience=GOOGLE_CLIENT_ID、`email_verified` 必須）。
3. `users` を `google_sub` で検索/作成し、セッションを発行。Cookie `sid`: HttpOnly, SameSite=Lax, 本番はSecure, 30日。
   セッショントークンは乱数32バイト、DBにはSHA-256だけ保存。
4. **初回登録**: `registered_at` がNULLのユーザーは、表示名の入力と利用規約・プライバシーポリシーへの同意
   (`POST /api/register`) を済ませるまで、`/api/me` `/api/register` `/api/auth/*` `/api/config` 以外はすべて
   `403 {error:"registration_required"}`。登録時に個人ワークスペースを1つ自動作成する。
5. 招待リンクから来た未登録者は、ログイン→初回登録→招待確認画面、の順に進む（招待トークンはフロントが sessionStorage に保持）。

### セキュリティ要件（監査項目）
- 変更系(GET/HEAD以外)は、ヘッダー `X-Requested-With: toido` 必須、かつ `Origin` があれば `BASE_URL` と一致必須（CSRF対策）。
- 全ワークスペース系ルートでメンバーシップを確認。非メンバーには存在を漏らさず `404`。
- SQLはすべてプレースホルダ。入力は型・長さを検証。JSONボディ上限 64KB。
- レスポンスヘッダー: CSP（下記）, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`。
  CSP: `default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data: https://*.googleusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  （インラインscript禁止。フロントは innerHTML にユーザー入力を入れない。唯一の例外は `renderPostBody` の戻り値）
- レート制限（ユーザー単位・メモリ内）: 掲示板書き込み 3秒に1回、認証系 IPあたり1分20回。
- エラーは `{error:"コード", message:"日本語の説明"}`。スタックトレースは返さない。

## 3. データモデル

```sql
users(id TEXT PK, google_sub TEXT UNIQUE, email TEXT, name TEXT, picture TEXT, registered_at TEXT NULL, created_at TEXT)
sessions(token_hash TEXT PK, user_id, expires_at, created_at)
workspaces(id TEXT PK, kind TEXT CHECK(kind IN('personal','group')), name TEXT, owner_id, created_at)
memberships(workspace_id, user_id, role TEXT CHECK(role IN('owner','admin','member')), joined_at, PRIMARY KEY(workspace_id,user_id))
invites(id TEXT PK, workspace_id, token_hash TEXT UNIQUE, created_by, expires_at, max_uses INT, uses INT DEFAULT 0, revoked_at NULL, created_at)
nodes(id TEXT PK, workspace_id, parent_id NULL REFERENCES nodes ON DELETE CASCADE,
      kind TEXT CHECK(kind IN('inbox','issue','task','schedule','todo')),
      title TEXT, note TEXT DEFAULT '', status TEXT CHECK(status IN('open','done','dropped')) DEFAULT 'open',
      start_date NULL, end_date NULL, due_date NULL,      -- 'YYYY-MM-DD'
      focus INT DEFAULT 0, sort REAL, assignee_id NULL, created_by, created_at, updated_at, completed_at NULL)
threads(id TEXT PK, workspace_id, title, created_by, created_at, bumped_at, post_count INT, locked INT DEFAULT 0)
posts(thread_id, no INT, user_id, name TEXT, poster_id TEXT, body TEXT, sage INT, created_at, deleted_at NULL, PRIMARY KEY(thread_id,no))
```
IDは `crypto.randomUUID()`。日時はISO8601(UTC)。外部キー有効化、ワークスペース削除で配下を全削除。

### 4層ツリーのルール
層の順位: issue(論点)=0 < task(タスク)=1 < schedule(スケジュール)=2 < todo(実行項目)=3。
- 親子は「親の順位 < 子の順位」。例外として issue の下に issue を入れ子にできる。
- どの層もルート（親なし=浮遊）に置ける。あとから `parent_id` を付けて問いに接続する。
- `inbox` は常にルートで子を持てない。`PATCH` で `kind` と `parent_id` を変えると各層に変換できる。
- 親の付け替えは同一ワークスペース内のみ。循環は拒否。違反は `400 invalid_parent`。
- `status=done` にすると `completed_at` を記録、`open` に戻すとNULL。`dropped`(手放した) は一覧から隠れログに残り、戻せる。
- `focus=1` は今週のフォーカス論点（issueのみ、ワークスペースあたり最大2件。超過は `400 focus_limit`）。
- `assignee_id` はグループのメンバーのみ指定可（個人版では無視）。

## 4. API（すべて `/api` 配下、JSON）

| メソッド | パス | 説明 |
|---|---|---|
| GET | /config | `{googleClientId, devLogin}` |
| POST | /auth/google | `{credential}` → `{user}` |
| POST | /auth/dev | `{email,name}`（DEV_LOGIN=1時のみ。それ以外は404） |
| POST | /auth/logout | セッション破棄 |
| GET | /me | `{user:{id,email,name,picture,registered}, workspaces:[{id,kind,name,role}]}`、未ログインは401 |
| POST | /register | `{name(1-32字), agree:true}` → /me と同じ形 |
| PATCH | /me | `{name}` |
| DELETE | /me | 退会。自分の個人WS・投稿者情報を削除。他メンバーのいるグループのオーナーなら `409 owner_has_groups` |
| POST | /workspaces | `{name(1-50字)}` グループ作成（作成者=owner）。1人が作れるグループは20まで |
| GET | /workspaces/:wid | `{workspace:{id,kind,name,role}, members:[{id,name,picture,role}]}`（emailは返さない） |
| PATCH | /workspaces/:wid | `{name}` owner/admin |
| DELETE | /workspaces/:wid | ownerのみ・グループのみ |
| PATCH | /workspaces/:wid/members/:uid | `{role:'admin'|'member'}` ownerのみ |
| DELETE | /workspaces/:wid/members/:uid | 除名(owner/admin。adminはmemberのみ除名可) または自分の脱退。ownerは脱退不可 |
| POST | /workspaces/:wid/invites | `{expiresInDays(1-30,既定7), maxUses(1-100,既定10)}` → `{id,token,url,expiresAt,maxUses}` owner/admin。トークンはこの応答でのみ返す |
| GET | /workspaces/:wid/invites | 有効な招待一覧（トークンは含まない） owner/admin |
| DELETE | /workspaces/:wid/invites/:id | 取り消し |
| GET | /invites/:token | `{workspace:{id,name}, inviterName, alreadyMember}`。無効/期限切れ/上限は `404 invite_invalid` |
| POST | /invites/:token/accept | member として参加、`uses+1`（トランザクション）。→ `{workspaceId}` |
| GET | /workspaces/:wid/nodes | `{nodes:[...]}` 全ノード（フラット。フロントでツリー化） |
| POST | /workspaces/:wid/nodes | `{kind,title(1-200字),parent_id?,note?(〜5000字),start_date?,end_date?,due_date?,assignee_id?}` → `{node}` |
| PATCH | /workspaces/:wid/nodes/:id | 上記＋`status,focus,sort,kind` の部分更新 → `{node}` |
| DELETE | /workspaces/:wid/nodes/:id | 配下ごと削除 |
| GET | /workspaces/:wid/threads | グループのみ（個人WSは404）。`{threads:[{id,title,postCount,bumpedAt,createdAt,locked}]}` bumped_at降順 |
| POST | /workspaces/:wid/threads | `{title(1-100字), name?, body}` スレ立て（>>1 も同時作成） |
| GET | /workspaces/:wid/threads/:tid | `{thread, posts:[{no,name,trip,posterId,body,sage,createdAt,deleted,mine}]}`、`?after=N` でN番より後だけ |
| POST | /workspaces/:wid/threads/:tid/posts | `{name?(〜32字), body(1-4000字), sage?}` → `{post}` |
| DELETE | /workspaces/:wid/threads/:tid/posts/:no | 本人またはowner/admin。論理削除（本文は「あぼーん」として返す） |
| PATCH | /workspaces/:wid/threads/:tid | `{locked}` owner/admin（スレスト） |

## 5. 掲示板（2ch風）

- 名前欄が空なら「名無しさん」。`名前#キー` と書くとトリップ `◆xxxxxxxxxx`（HMAC-SHA256(SESSION_SECRET, キー) のbase64先頭10字）。キーは保存しない。
- 投稿者ID: `HMAC(SESSION_SECRET, user_id + thread_id + JSTの日付)` のbase64先頭8字。同じ人でもスレと日付が変わればIDが変わる。
  **APIは posts の `user_id` を返さない**（`mine` の真偽値だけ返す）。グループ内では匿名で書ける。
- レス番号は1から連番（トランザクションで採番）。1000に達したら書き込み不可（`409 thread_full`）。
- `sage` でないレスはスレを上げる（`bumped_at` 更新）。ロック中は `409 thread_locked`。
- 本文の `>>12` `>>12-15` はアンカー、URLはリンク化（表示側 `renderPostBody` が担当）。
- 見た目は昔の2ch: 背景 `#efefef`、スレタイは赤 `#ff0000`、名前は緑 `#008000` 太字、
  `1 ：名無しさん：2026/12/11(金) 12:34:56.78 ID:AbCdEf12` の体裁、等幅寄りのフォント、アンカーにホバーで該当レスをポップアップ。
  スレ一覧は「1: スレタイ (レス数)」形式。スレ内の投稿フォームは最下部。自動更新（10秒ごとに `?after=`）。

## 6. 画面（フロント）

配色はサポートページ(docs/index.html)に合わせたダークテーマ（背景 #14121C→#05050A、アクセント #5856D6/#AF52DE、リンク #A78BFA）。
掲示板画面だけ2ch風のライト配色。ハッシュルーティング。スマホ幅(375px)でも使えること。日本語UI。

- `#/login` Googleボタン（DEV_LOGIN時は開発用ログインフォームも）
- `#/register` 初回登録（表示名、規約とプライバシーポリシー同意チェック）
- `#/w/:wid` ワークスペース。上部にWS切替（個人 / 各グループ / ＋グループ作成）。タブ:
  - **論点**: 4層ツリー。折りたたみ、インライン追加、タイトル編集、完了チェック、手放す、削除、メモ・日付・担当者（グループ）の編集、
    親の付け替え（「問いは？」で接続先の論点/タスクを選ぶ）。上部「すべて／GO」切替。GO＝未完了の実行項目(todo)だけを、ぶら下がる問いのパンくず付きで一覧。
  - **Inbox**: 思いつきを1行で放り込む。各項目の「問いは？」で層と親を選んで変換。
  - **完了／レビュー**: 完了一覧、浮遊タスク（親のないtask/schedule/todo）一覧、今週のフォーカス論点の選択（最大2）、手放したログ（戻す）。
  - **掲示板**（グループのみ）: スレ一覧 `#/w/:wid/board`、スレ `#/w/:wid/board/:tid`。
  - **メンバー**（グループのみ）: 一覧、役割変更、除名、脱退、招待リンク発行（コピー）、招待一覧と取り消し。
- `#/invite/:token` 招待確認→参加
- `#/settings` 表示名変更、ログアウト、退会
- `terms.html` `privacy.html`（Web版用。保存する情報: Googleアカウントのメール・名前・アイコンURL、作成データ。iOS版のポリシーとは別ページ）

## 7. unsloth担当モジュール

小さく独立した純粋関数だけをunslothのモデルに書かせる。仕様とテストはこちらで用意し、**テストに通った出力だけ採用**する。

| ファイル | export | 内容 |
|---|---|---|
| `public/js/lib/resbody.js` | `renderPostBody(text: string): string` | 本文を安全なHTMLに。全文をHTMLエスケープ → `>>N` `>>N-M` を `<a class="anchor" data-from="N" data-to="M" href="#rN">`（各レス要素は `id="rN"`） に → `http(s)://` URLを `<a href rel="noopener noreferrer nofollow" target="_blank">` に → 改行を `<br>` に。`javascript:` 等は絶対にリンク化しない |
| `public/js/lib/datefmt.js` | `formatResDate(iso: string): string` | ISO8601(UTC) を JST の `2026/12/11(金) 12:34:56.78` 形式に |

- `unsloth/specs/*.md` に各モジュールの仕様、`unsloth/tests/*.test.mjs` に受け入れテスト（XSSケースを含む）。
- `unsloth/generate.mjs`: `UNSLOTH_BASE_URL`(既定 `http://127.0.0.1:8888/v1`) の OpenAI互換 `/chat/completions` に仕様を送り、
  返ったコードを一時ファイルに置いてテストし、通ったときだけ `public/js/lib/` に書き込む。`UNSLOTH_MODEL` 未指定なら `/models` の先頭を使う。
- unsloth実行前でもアプリが動くよう、同じexportを持つ**最小の仮実装**（エスケープ＋改行のみ／単純な日付整形）を置き、
  ファイル先頭に `// FALLBACK: unsloth未生成` と明記する。仮実装もXSSテストには通ること。

## 8. テストと完了条件

- `npm test` で APIテスト（認証・初回登録の強制・権限・招待・ツリー規則・掲示板・CSRF）が全通過。
- `npm run dev`（DEV_LOGIN=1）で起動し、ブラウザで 登録→論点作成→グループ作成→招待→別ユーザー参加→掲示板書き込み が通る。
