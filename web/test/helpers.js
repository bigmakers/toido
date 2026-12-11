// テスト用ヘルパー: :memory: DB でアプリを起動し、Cookie を保持する簡易クライアントを作る。
import { createApp } from '../server/app.js';

export const BASE = 'http://toido.test';
const quietLog = { warn() {}, error() {}, log() {} };

export async function startApp({ env = {}, limits = {}, verifyGoogle } = {}) {
  const app = createApp({
    dbPath: ':memory:',
    env: { DEV_LOGIN: '1', SESSION_SECRET: 'test-secret-'.padEnd(40, 'x'), BASE_URL: BASE, ...env },
    limits: { boardIntervalMs: 0, authPerMinute: 10_000, ...limits },
    verifyGoogle,
    log: quietLog,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    db: app.locals.db,
    url,
    client: (opts) => new Client(url, opts),
    /** dev ログイン + 初回登録済みのクライアント。 */
    async user(email, name = email.split('@')[0]) {
      const c = new Client(url);
      await c.login(email, name);
      await c.post('/api/register', { name, agree: true });
      c.me = (await c.get('/api/me')).body;
      return c;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export class Client {
  constructor(url, { csrf = true, origin } = {}) {
    this.url = url;
    this.csrf = csrf;
    this.origin = origin;
    this.cookie = null;
  }

  async req(method, path, body, headers = {}) {
    const h = { ...headers };
    if (this.csrf && method !== 'GET' && method !== 'HEAD' && !('X-Requested-With' in h)) h['X-Requested-With'] = 'toido';
    if (this.origin) h.Origin = this.origin;
    if (this.cookie) h.Cookie = this.cookie;
    let payload;
    if (body !== undefined) {
      h['Content-Type'] = h['Content-Type'] || 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(this.url + path, { method, headers: h, body: payload });
    const setCookie = res.headers.getSetCookie();
    for (const sc of setCookie) {
      const [pair] = sc.split(';');
      const [k, v] = pair.split('=');
      if (k === 'sid') this.cookie = v ? `sid=${v}` : null;
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, body: json, text, headers: res.headers, setCookie };
  }

  get(p, h) { return this.req('GET', p, undefined, h); }
  post(p, b = {}, h) { return this.req('POST', p, b, h); }
  patch(p, b = {}, h) { return this.req('PATCH', p, b, h); }
  del(p, h) { return this.req('DELETE', p, undefined, h); }

  login(email, name) { return this.post('/api/auth/dev', { email, name }); }

  get personalId() { return this.me.workspaces.find((w) => w.kind === 'personal').id; }
}

/** グループを作り、member を招待で参加させる。 */
export async function makeGroup(owner, members = [], name = 'グループ') {
  const ws = await owner.post('/api/workspaces', { name });
  const wid = ws.body.workspace.id;
  for (const m of members) {
    const inv = await owner.post(`/api/workspaces/${wid}/invites`, {});
    const acc = await m.post(`/api/invites/${inv.body.token}/accept`);
    if (acc.status !== 200) throw new Error(`accept failed: ${acc.status} ${acc.text}`);
  }
  return wid;
}
