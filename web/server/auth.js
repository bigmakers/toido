// セッション管理と認証ミドルウェア。
import { OAuth2Client } from 'google-auth-library';
import { HttpError, nowIso, randomToken, sha256 } from './lib/http.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 10 * 60 * 1000;
export const COOKIE_NAME = 'sid';

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k || k in out) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

/** google-auth-library による IDトークン検証器を作る。payload を返す。 */
export function createGoogleVerifier(clientId) {
  const client = new OAuth2Client();
  return async (credential) => {
    if (!clientId) throw new HttpError(503, 'google_not_configured', 'Googleログインが設定されていません。');
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    return ticket.getPayload();
  };
}

export function createSessionStore(db, { secure }) {
  const stmts = {
    insert: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'),
    lookup: db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                        WHERE s.token_hash = ? AND s.expires_at > ?`),
    del: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  };
  let lastPurge = 0;

  function purgeExpired(force = false) {
    const now = Date.now();
    if (!force && now - lastPurge < PURGE_INTERVAL_MS) return 0;
    lastPurge = now;
    return Number(stmts.purge.run(new Date(now).toISOString()).changes);
  }

  function cookieAttrs(maxAgeSec) {
    const attrs = [`Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age=${maxAgeSec}`];
    if (secure) attrs.push('Secure');
    return attrs.join('; ');
  }

  return {
    purgeExpired,
    create(res, userId) {
      const token = randomToken();
      const now = Date.now();
      stmts.insert.run(sha256(token), userId, new Date(now + SESSION_TTL_MS).toISOString(), nowIso());
      res.append('Set-Cookie', `${COOKIE_NAME}=${token}; ${cookieAttrs(Math.floor(SESSION_TTL_MS / 1000))}`);
      return token;
    },
    destroy(req, res) {
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      if (token) stmts.del.run(sha256(token));
      res.append('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttrs(0)}`);
    },
    clearCookie(res) {
      res.append('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttrs(0)}`);
    },
    /** req.user をセット（期限切れは無視）。 */
    middleware(req, _res, next) {
      purgeExpired();
      req.user = null;
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      if (token && token.length <= 128) {
        const user = stmts.lookup.get(sha256(token), nowIso());
        if (user) req.user = user;
      }
      next();
    },
  };
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthorized', 'ログインしてください。'));
  next();
}

/** 初回登録が済むまで許可するパス（/api 配下の相対パス）。 */
function isRegistrationExempt(path) {
  return path === '/me' || path === '/register' || path === '/config' || path.startsWith('/auth/');
}

export function registrationGate(req, _res, next) {
  if (req.user && !req.user.registered_at && !isRegistrationExempt(req.path)) {
    return next(new HttpError(403, 'registration_required', '初回登録を完了してください。'));
  }
  next();
}

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, picture: u.picture || null, registered: !!u.registered_at };
}
