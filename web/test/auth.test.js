import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, CSP } from '../server/app.js';
import { sha256 } from '../server/lib/http.js';
import { BASE, startApp } from './helpers.js';

const quiet = { warn() {}, error() {} };

describe('起動設定', () => {
  test('本番で SESSION_SECRET / GOOGLE_CLIENT_ID が無ければ起動失敗', () => {
    assert.throws(() => createApp({ env: { NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'x' }, log: quiet }), /SESSION_SECRET/);
    assert.throws(() => createApp({ env: { NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40) }, log: quiet }), /GOOGLE_CLIENT_ID/);
  });

  test('開発では一時的なシークレットを生成して警告', () => {
    const warnings = [];
    createApp({ env: {}, log: { warn: (m) => warnings.push(m), error() {} } });
    assert.ok(warnings.some((m) => m.includes('SESSION_SECRET')));
  });
});

describe('認証・初回登録・CSRF', () => {
  let t;
  let googlePayload;
  before(async () => {
    t = await startApp({
      verifyGoogle: async (credential) => {
        if (credential === 'bad') throw new Error('invalid token');
        return googlePayload;
      },
    });
  });
  after(() => t.close());

  test('GET /api/config', async () => {
    const r = await t.client().get('/api/config');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { googleClientId: null, devLogin: true });
  });

  test('セキュリティヘッダー', async () => {
    for (const path of ['/api/config', '/']) {
      const r = await t.client().get(path);
      assert.equal(r.headers.get('content-security-policy'), CSP);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('referrer-policy'), 'same-origin');
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.equal(r.headers.get('x-powered-by'), null);
    }
  });

  test('SPA フォールバックは index.html、未知の /api は JSON 404', async () => {
    const c = t.client();
    const page = await c.get('/w/abc/board', { Accept: 'text/html' });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const login = await t.user('spa@example.com');
    const api = await login.get('/api/nope');
    assert.equal(api.status, 404);
    assert.equal(api.body.error, 'not_found');
  });

  test('未ログインは 401', async () => {
    const c = t.client();
    assert.equal((await c.get('/api/me')).status, 401);
    const r = await c.get('/api/workspaces/abc/nodes');
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'unauthorized');
    assert.ok(r.body.message);
  });

  test('dev ログインの Cookie 属性とセッション保存（ハッシュのみ）', async () => {
    const c = t.client();
    const r = await c.login('cookie@example.com', 'クッキー');
    assert.equal(r.status, 200);
    const sc = r.setCookie.find((s) => s.startsWith('sid='));
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Max-Age=2592000/);
    assert.doesNotMatch(sc, /Secure/); // 開発では Secure なし
    const token = c.cookie.slice(4);
    assert.ok(Buffer.from(token, 'base64url').length === 32);
    assert.ok(t.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(sha256(token)));
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash = ?').get(token).n, 0);
  });

  test('初回登録まで他APIは 403 registration_required', async () => {
    const c = t.client();
    await c.login('new@example.com', 'しんき');
    const me = await c.get('/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.registered, false);
    assert.deepEqual(me.body.workspaces, []);
    assert.equal((await c.get('/api/config')).status, 200);
    for (const [m, p] of [['POST', '/api/workspaces'], ['GET', '/api/workspaces/x'], ['GET', '/api/invites/abcdefghijkl']]) {
      const r = await c.req(m, p, m === 'GET' ? undefined : { name: 'x' });
      assert.equal(r.status, 403, `${m} ${p}`);
      assert.equal(r.body.error, 'registration_required');
    }
    // 検証
    assert.equal((await c.post('/api/register', { name: '', agree: true })).status, 400);
    assert.equal((await c.post('/api/register', { name: 'x'.repeat(33), agree: true })).status, 400);
    assert.equal((await c.post('/api/register', { name: 'ok' })).status, 400);
    assert.equal((await c.post('/api/register', { name: 'ok', agree: 'yes' })).status, 400);

    const reg = await c.post('/api/register', { name: '  とい太郎  ', agree: true });
    assert.equal(reg.status, 200);
    assert.equal(reg.body.user.registered, true);
    assert.equal(reg.body.user.name, 'とい太郎');
    assert.equal(reg.body.workspaces.length, 1);
    assert.equal(reg.body.workspaces[0].kind, 'personal');
    assert.equal(reg.body.workspaces[0].role, 'owner');
    // 二重登録しても個人WSは増えない
    const again = await c.post('/api/register', { name: '別名', agree: true });
    assert.equal(again.status, 200);
    assert.equal(again.body.workspaces.length, 1);
    assert.equal((await c.get(`/api/workspaces/${reg.body.workspaces[0].id}/nodes`)).status, 200);
  });

  test('CSRF: X-Requested-With なしの変更系は 403', async () => {
    const c = await t.user('csrf@example.com');
    const noHeader = t.client({ csrf: false });
    noHeader.cookie = c.cookie;
    const r = await noHeader.post('/api/workspaces', { name: 'x' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'csrf_rejected');
    const r2 = await noHeader.del('/api/me');
    assert.equal(r2.status, 403);
    // ログインも対象
    assert.equal((await t.client({ csrf: false }).login('z@example.com', 'z')).status, 403);
    // ヘッダーの値が違う
    const wrong = await c.post('/api/workspaces', { name: 'x' }, { 'X-Requested-With': 'XMLHttpRequest' });
    assert.equal(wrong.status, 403);
    // 削除されていない
    assert.equal((await c.get('/api/me')).status, 200);
  });

  test('CSRF: Origin が BASE_URL と違えば 403、一致すれば通る', async () => {
    const c = await t.user('origin@example.com');
    const evil = t.client({ origin: 'https://evil.example' });
    evil.cookie = c.cookie;
    const r = await evil.post('/api/workspaces', { name: 'x' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'csrf_rejected');
    const nul = t.client({ origin: 'null' });
    nul.cookie = c.cookie;
    assert.equal((await nul.post('/api/workspaces', { name: 'x' })).status, 403);
    const good = t.client({ origin: BASE });
    good.cookie = c.cookie;
    assert.equal((await good.post('/api/workspaces', { name: 'ok' })).status, 201);
  });

  test('JSON ボディ上限 64KB、壊れた JSON は 400', async () => {
    const c = await t.user('big@example.com');
    const big = await c.patch('/api/me', { name: 'a', pad: 'x'.repeat(70 * 1024) });
    assert.equal(big.status, 413);
    assert.equal(big.body.error, 'payload_too_large');
    const bad = await c.req('PATCH', '/api/me', '{"name":');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'invalid_json');
    assert.doesNotMatch(bad.text, /at .*\.js/); // スタックトレースを返さない
  });

  test('PATCH /api/me で表示名変更', async () => {
    const c = await t.user('rename@example.com');
    const r = await c.patch('/api/me', { name: '新しい名前' });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.name, '新しい名前');
    assert.equal((await c.patch('/api/me', { name: 'x'.repeat(33) })).status, 400);
    assert.equal((await c.patch('/api/me', { name: 123 })).status, 400);
  });

  test('ログアウトでセッション破棄', async () => {
    const c = await t.user('logout@example.com');
    const cookie = c.cookie;
    assert.equal((await c.post('/api/auth/logout')).status, 200);
    const stale = t.client();
    stale.cookie = cookie;
    assert.equal((await stale.get('/api/me')).status, 401);
  });

  test('期限切れセッションは拒否され、パージされる', async () => {
    const c = await t.user('expired@example.com');
    const hash = sha256(c.cookie.slice(4));
    t.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run('2000-01-01T00:00:00.000Z', hash);
    assert.equal((await c.get('/api/me')).status, 401);
    const purged = t.app.locals.ctx.sessions.purgeExpired(true);
    assert.ok(purged >= 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash = ?').get(hash).n, 0);
  });

  test('POST /auth/google: 検証OKでユーザー作成、email_verified=false は拒否', async () => {
    googlePayload = { sub: 'g-123', email: 'g@example.com', email_verified: true, name: 'Gさん', picture: 'https://lh3.googleusercontent.com/a/x' };
    const c = t.client();
    const r = await c.post('/api/auth/google', { credential: 'ok' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.user, { id: r.body.user.id, email: 'g@example.com', name: 'Gさん', picture: 'https://lh3.googleusercontent.com/a/x', registered: false });
    assert.ok(c.cookie);
    // 同じ sub で再ログイン → 同じユーザー、登録後の表示名は上書きしない
    await c.post('/api/register', { name: '自分で決めた名前', agree: true });
    googlePayload = { ...googlePayload, name: 'Google側の名前', email: 'g2@example.com' };
    const again = await t.client().post('/api/auth/google', { credential: 'ok' });
    assert.equal(again.body.user.id, r.body.user.id);
    assert.equal(again.body.user.name, '自分で決めた名前');
    assert.equal(again.body.user.email, 'g2@example.com');

    googlePayload = { sub: 'g-456', email: 'nv@example.com', email_verified: false, name: 'NV' };
    const nv = await t.client().post('/api/auth/google', { credential: 'ok' });
    assert.equal(nv.status, 403);
    assert.equal(nv.body.error, 'email_not_verified');
    assert.equal(nv.setCookie.length, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM users WHERE google_sub = ?').get('g-456').n, 0);

    const bad = await t.client().post('/api/auth/google', { credential: 'bad' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error, 'invalid_credential');
    assert.equal((await t.client().post('/api/auth/google', {})).status, 400);
  });
});

describe('DEV_LOGIN 無効時・本番時', () => {
  test('DEV_LOGIN 未設定なら /auth/dev は 404', async () => {
    const t = await startApp({ env: { DEV_LOGIN: '0' } });
    try {
      const r = await t.client().login('a@example.com', 'a');
      assert.equal(r.status, 404);
      assert.equal((await t.client().get('/api/config')).body.devLogin, false);
    } finally { await t.close(); }
  });

  test('NODE_ENV=production では DEV_LOGIN=1 でも 404、Cookie は Secure', async () => {
    let payload = { sub: 's1', email: 'p@example.com', email_verified: true, name: 'P' };
    const t = await startApp({
      env: { NODE_ENV: 'production', DEV_LOGIN: '1', GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com' },
      verifyGoogle: async () => payload,
    });
    try {
      assert.equal((await t.client().login('a@example.com', 'a')).status, 404);
      const cfg = await t.client().get('/api/config');
      assert.deepEqual(cfg.body, { googleClientId: 'cid.apps.googleusercontent.com', devLogin: false });
      const r = await t.client().post('/api/auth/google', { credential: 'x' });
      assert.equal(r.status, 200);
      assert.match(r.setCookie[0], /; Secure/);
    } finally { await t.close(); }
  });
});

describe('認証系レート制限', () => {
  test('IPあたり1分20回を超えると 429', async () => {
    const t = await startApp({ limits: { authPerMinute: 20 } });
    try {
      const c = t.client();
      for (let i = 0; i < 20; i++) assert.equal((await c.login(`r${i}@example.com`, 'r')).status, 200);
      const r = await c.login('over@example.com', 'r');
      assert.equal(r.status, 429);
      assert.equal(r.body.error, 'rate_limited');
    } finally { await t.close(); }
  });
});
