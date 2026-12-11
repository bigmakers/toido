// /api/config, /api/auth/*
import express from 'express';
import { ah, HttpError, newId, nowIso, notFound } from '../lib/http.js';
import * as v from '../lib/validate.js';
import { publicUser } from '../auth.js';

export function authRoutes(ctx) {
  const { db, sessions, authLimiter } = ctx;
  const r = express.Router();

  const findBySub = db.prepare('SELECT * FROM users WHERE google_sub = ?');
  const insertUser = db.prepare(`INSERT INTO users (id, google_sub, email, name, picture, registered_at, created_at)
                                 VALUES (?, ?, ?, ?, ?, NULL, ?)`);
  const updateProfile = db.prepare('UPDATE users SET email = ?, picture = ? WHERE id = ?');
  const getUser = db.prepare('SELECT * FROM users WHERE id = ?');

  /** google_sub で検索/作成。表示名は作成時のみ（登録後はユーザーが決めた名前を保持）。 */
  function upsertUser({ sub, email, name, picture }) {
    const existing = findBySub.get(sub);
    if (existing) {
      updateProfile.run(email, picture, existing.id);
      return getUser.get(existing.id);
    }
    const id = newId();
    insertUser.run(id, sub, email, name, picture, nowIso());
    return getUser.get(id);
  }

  const clip = (s, n) => (typeof s === 'string' ? [...s].slice(0, n).join('') : null);

  r.get('/config', (_req, res) => {
    res.json({ googleClientId: ctx.googleClientId || null, devLogin: ctx.devLogin });
  });

  r.use('/auth', (req, _res, next) => {
    if (!authLimiter.hit(`ip:${req.ip}`)) {
      return next(new HttpError(429, 'rate_limited', 'ログイン操作が多すぎます。1分ほど待ってからお試しください。'));
    }
    next();
  });

  r.post('/auth/google', ah(async (req, res) => {
    const b = v.body(req);
    const credential = v.str(b.credential, { min: 1, max: 4096, label: 'credential' });
    let payload;
    try {
      payload = await ctx.verifyGoogle(credential);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(401, 'invalid_credential', 'Googleの認証情報を確認できませんでした。');
    }
    if (!payload || typeof payload.sub !== 'string' || !payload.sub) {
      throw new HttpError(401, 'invalid_credential', 'Googleの認証情報を確認できませんでした。');
    }
    if (payload.email_verified !== true) {
      throw new HttpError(403, 'email_not_verified', 'メールアドレスが確認済みのGoogleアカウントでログインしてください。');
    }
    const user = upsertUser({
      sub: payload.sub,
      email: clip(payload.email, 254),
      name: clip(payload.name, 32) || clip(payload.email, 32),
      picture: typeof payload.picture === 'string' && /^https:\/\//.test(payload.picture) ? clip(payload.picture, 1000) : null,
    });
    sessions.create(res, user.id);
    res.json({ user: publicUser(user) });
  }));

  r.post('/auth/dev', (req, res) => {
    if (!ctx.devLogin) throw notFound();
    const b = v.body(req);
    const email = v.str(b.email, { min: 3, max: 254, label: 'メールアドレス' });
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new HttpError(400, 'invalid_input', 'メールアドレスが正しくありません。');
    const name = v.optStr(b.name, { min: 1, max: 32, label: '名前' }) || email.split('@')[0].slice(0, 32);
    const user = upsertUser({ sub: `dev:${email.toLowerCase()}`, email, name, picture: null });
    sessions.create(res, user.id);
    res.json({ user: publicUser(user) });
  });

  r.post('/auth/logout', (req, res) => {
    sessions.destroy(req, res);
    res.json({ ok: true });
  });

  return r;
}
