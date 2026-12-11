# TOIDO Web

問い（TOI）から始まるTODOアプリ「TOIDO」のWeb版です。Googleアカウントでログインし、個人ワークスペースと招待制のグループ（2ch風の掲示板つき）で使います。
仕様は [SPEC.md](./SPEC.md) を参照してください。

- サーバー: Node.js 22.13 以上 / Express / SQLite（組み込みの `node:sqlite`）の1プロセス
- フロント: ビルド不要のバニラJS（ESモジュール）SPA。サーバーが `public/` を配信します
- 依存パッケージ: `express`, `google-auth-library` のみ

## ローカルで動かす

```sh
cd web
npm install
npm run dev        # DEV_LOGIN=1 で起動（node --watch でファイル変更時に自動再起動）
```

ブラウザで http://localhost:3000 を開きます。`npm run dev` では「開発用ログイン」フォームが表示され、
メールアドレスと名前だけでログインできます（Googleのクライアントは不要）。複数ユーザーを試すときは
別のブラウザ／シークレットウィンドウで別のメールアドレスを使ってください。

`.env` があれば起動時に読み込みます（既に設定済みの環境変数が優先）。

```sh
cp .env.example .env
```

### テスト

```sh
npm test
```

`node:test` による APIテスト（インメモリDB）と、掲示板の本文整形（`public/js/lib/resbody.js`）・日時整形（`public/js/lib/datefmt.js`）のテストが走ります。

## 環境変数

| 変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` | `3000` | 待ち受けポート |
| `DATABASE_PATH` | `./data/toido.db` | SQLite ファイルのパス（ディレクトリは自動作成） |
| `GOOGLE_CLIENT_ID` | なし | Google OAuth クライアントID。**本番では必須** |
| `SESSION_SECRET` | なし | トリップ・投稿者IDの署名鍵（32文字以上の乱数）。**本番では必須**。開発で未設定なら起動ごとに一時的な値を生成します（警告が出ます） |
| `BASE_URL` | なし | 公開URL（例 `https://toido.example.com`）。招待URLの生成と、変更系リクエストの `Origin` 検証に使います。未設定時はリクエストの Host を基準にします（本番では設定してください） |
| `NODE_ENV` | なし | `production` で Secure Cookie・HSTS・必須設定チェックが有効になり、`DEV_LOGIN` は強制的に無効 |
| `DEV_LOGIN` | なし | `1` で開発用ログイン `POST /api/auth/dev` を有効化（本番では常に無効） |
| `TRUST_PROXY` | なし | リバースプロキシ配下で設定（Express の `trust proxy`。例 `1`）。下記参照 |

`SESSION_SECRET` の生成例:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

本番（`NODE_ENV=production`）で `SESSION_SECRET` か `GOOGLE_CLIENT_ID` が無い場合、サーバーは起動せずに終了します。

## Google OAuth クライアントIDの取得

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成（または選択）します。
2. 「APIとサービス」→「OAuth 同意画面」を設定します。
   - ユーザーの種類: 外部
   - アプリ名、サポートメール、デベロッパーの連絡先を入力
   - スコープは既定（`openid` `email` `profile`）のままで構いません
   - 利用規約・プライバシーポリシーのURLには `https://あなたのドメイン/terms.html` `https://あなたのドメイン/privacy.html` を指定
   - 公開ステータスを「本番環境」にすると、テストユーザー以外もログインできます
3. 「APIとサービス」→「認証情報」→「認証情報を作成」→「OAuth クライアント ID」。
   - アプリケーションの種類: **ウェブ アプリケーション**
   - **承認済みの JavaScript 生成元** に、アプリを開くオリジンをすべて追加します（パスや末尾スラッシュは付けない）。
     - 本番: `https://toido.example.com`
     - ローカルでGoogleログインを試す場合: `http://localhost:3000` と `http://localhost`
       （Google Identity Services のボタンはローカルでは両方の登録が必要です）
   - 「承認済みのリダイレクト URI」は不要です（IDトークンをフロントで受け取り、サーバーで検証する方式のため）。
4. 表示された「クライアント ID」（`xxxx.apps.googleusercontent.com`）を `GOOGLE_CLIENT_ID` に設定します。
   クライアントシークレットは使いません。

サーバーは受け取ったIDトークンを `google-auth-library` で検証し（audience = `GOOGLE_CLIENT_ID`）、
`email_verified` が true でないアカウントは拒否します。

## 本番デプロイ

### 直接起動

```sh
npm ci --omit=dev
NODE_ENV=production \
GOOGLE_CLIENT_ID=... \
SESSION_SECRET=... \
BASE_URL=https://toido.example.com \
TRUST_PROXY=1 \
npm start
```

systemd などのプロセスマネージャーで1プロセスだけ起動してください（レート制限はメモリ内のため、
複数プロセスに分けると正しく効きません。SQLite も1プロセス前提です）。

### VPS（Ubuntu系）に設置する手順の例

`deploy/` に systemd と nginx の設定例があります。`YOUR_HOST` は公開ホスト名（独自ドメイン、またはVPS事業者が割り当てたホスト名）に読み替えてください。
この手順は実機では未検証の例です。OSやディストリビューションに合わせて調整してください。

```bash
# 1. Node.js 22 と nginx, certbot を入れる（Node は NodeSource など 22.13 以上が入る方法で）
sudo apt install -y nginx certbot python3-certbot-nginx git

# 2. 専用ユーザーと配置
sudo useradd -r -m -d /opt/toido -s /usr/sbin/nologin toido
sudo -u toido git clone https://github.com/bigmakers/toido.git /opt/toido/src
sudo ln -s /opt/toido/src/web /opt/toido/web
cd /opt/toido/web && sudo -u toido npm ci --omit=dev

# 3. 設定（.env）: NODE_ENV=production / GOOGLE_CLIENT_ID / SESSION_SECRET /
#    BASE_URL=https://YOUR_HOST / TRUST_PROXY=1 / DEV_LOGIN は書かない
sudo -u toido cp .env.example .env && sudo -u toido nano .env && sudo chmod 600 .env

# 4. 常駐
sudo cp deploy/toido.service /etc/systemd/system/ && sudo systemctl enable --now toido

# 5. nginx と HTTPS
sudo cp deploy/nginx.conf /etc/nginx/sites-available/toido   # YOUR_HOST を書き換える
sudo ln -s /etc/nginx/sites-available/toido /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d YOUR_HOST
```

最後に Google Cloud Console の OAuth クライアントで「承認済みの JavaScript 生成元」に `https://YOUR_HOST` を追加します。
ファイアウォールは 80/443 だけ開け、3000 番は外に出さないでください。

### Docker

```sh
docker build -t toido-web .
docker run -d --name toido \
  -p 127.0.0.1:3000:3000 \
  -v toido-data:/app/data \
  -e GOOGLE_CLIENT_ID=... \
  -e SESSION_SECRET=... \
  -e BASE_URL=https://toido.example.com \
  -e TRUST_PROXY=1 \
  toido-web
```

データは `/app/data/toido.db`（ボリューム）に保存されます。

### HTTPS リバースプロキシの後ろで動かす

本番の Cookie は `Secure` 属性付きなので、**必ず HTTPS で公開**してください。TLS は nginx / Caddy などの
リバースプロキシで終端し、アプリは `127.0.0.1:3000` で待ち受けるのがおすすめです。

- `TRUST_PROXY=1` を設定すると、プロキシが付ける `X-Forwarded-For` / `X-Forwarded-Proto` を信頼し、
  認証系のレート制限（IPあたり1分20回）が実際のクライアントIPで効くようになります。
  プロキシを通さず直接公開する場合は設定しないでください（IPを偽装されます）。
- `BASE_URL` には利用者がブラウザで開くURL（`https://...`）を設定してください。`Origin` ヘッダーと
  一致しない変更系リクエストは `403 csrf_rejected` になります。
- プロキシ側で `Host` と `X-Forwarded-Proto` を渡してください。

nginx の例:

```nginx
server {
    listen 443 ssl http2;
    server_name toido.example.com;
    # ssl_certificate ... / ssl_certificate_key ...

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy の例:

```
toido.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

セキュリティヘッダー（CSP など）はアプリ側で付けているので、プロキシ側で上書きしないでください。

### バックアップ

データはすべて SQLite ファイル（`DATABASE_PATH`）1つに入っています。WALモードで動くため、
稼働中にファイルを `cp` するのではなく、SQLite のオンラインバックアップを使ってください。

```sh
# sqlite3 コマンドがある場合（稼働中でも安全）
sqlite3 ./data/toido.db ".backup './backup/toido-$(date +%F).db'"

# sqlite3 が無い場合は Node で
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('./data/toido.db').exec(\"VACUUM INTO './backup/toido-$(date +%F).db'\")"
```

cron で毎日実行し、別のマシンやストレージにコピーしておくと安心です。
復元はサーバーを止めてからファイルを差し替え（`-wal` `-shm` ファイルがあれば削除して）起動します。

`SESSION_SECRET` を変えると、既存の掲示板のトリップと投稿者IDの計算結果が変わります（過去のレスの表示は保存済みの値のままです）。

## ディレクトリ構成

```
web/
  server/   index.js(起動) app.js(createApp) db.js auth.js routes/*.js lib/*.js
  public/   フロント（index.html, css/, js/）
  test/     node:test のテスト
```
