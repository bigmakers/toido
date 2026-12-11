// Express アプリ本体。createApp({ dbPath, env }) はテストから :memory: で起動できる。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { openDatabase } from './db.js';
import { createGoogleVerifier, createSessionStore, registrationGate, requireUser } from './auth.js';
import { createAccess } from './lib/access.js';
import { HttpError } from './lib/http.js';
import { createLimiter } from './lib/ratelimit.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { nodeRoutes } from './routes/nodes.js';
import { boardRoutes } from './routes/board.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  'frame-src https://accounts.google.com/gsi/',
  "connect-src 'self' https://accounts.google.com/gsi/",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data: https://*.googleusercontent.com",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** 設定を検証して正規化する。本番で必須値が無ければ例外（起動失敗）。 */
export function resolveConfig(env = {}, { log = console } = {}) {
  const production = env.NODE_ENV === 'production';
  const missing = [];
  if (production && !env.SESSION_SECRET) missing.push('SESSION_SECRET');
  if (production && !env.GOOGLE_CLIENT_ID) missing.push('GOOGLE_CLIENT_ID');
  if (missing.length) throw new Error(`本番環境では次の環境変数が必須です: ${missing.join(', ')}`);
  if (production && env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET は32文字以上にしてください。');

  let secret = env.SESSION_SECRET;
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    log.warn?.('[toido] SESSION_SECRET 未設定のため一時的な値を生成しました（再起動でトリップ・投稿者IDが変わります）。開発専用です。');
  }
  let baseUrl = null;
  if (env.BASE_URL) {
    try {
      baseUrl = new URL(env.BASE_URL).origin;
    } catch {
      throw new Error('BASE_URL が正しいURLではありません。');
    }
  } else if (production) {
    log.warn?.('[toido] BASE_URL 未設定です。Origin 検証はリクエストの Host ヘッダーを基準にします。');
  }
  let trustProxy = false;
  if (env.TRUST_PROXY) {
    trustProxy = /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY)
      : env.TRUST_PROXY === 'true' ? true : env.TRUST_PROXY;
  }
  return {
    production,
    secret,
    baseUrl,
    trustProxy,
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    devLogin: !production && env.DEV_LOGIN === '1',
  };
}

/**
 * @param {object} opts
 * @param {string} opts.dbPath  ':memory:' 可
 * @param {object} opts.env     process.env 相当
 * @param {(credential:string)=>Promise<object>} [opts.verifyGoogle]  IDトークン検証（テストで差し替え）
 * @param {{boardIntervalMs?:number, authPerMinute?:number}} [opts.limits]
 * @param {object} [opts.log]
 */
export function createApp({ dbPath = ':memory:', env = {}, verifyGoogle, limits = {}, log = console } = {}) {
  const config = resolveConfig(env, { log });
  const db = openDatabase(dbPath);
  const sessions = createSessionStore(db, { secure: config.production });

  const ctx = {
    db,
    sessions,
    access: createAccess(db),
    secret: config.secret,
    googleClientId: config.googleClientId,
    devLogin: config.devLogin,
    verifyGoogle: verifyGoogle || createGoogleVerifier(config.googleClientId),
    boardLimiter: createLimiter({ windowMs: limits.boardIntervalMs ?? 3000, max: 1 }),
    authLimiter: createLimiter({ windowMs: 60_000, max: limits.authPerMinute ?? 20 }),
    baseUrlFor: (req) => config.baseUrl || `${req.protocol}://${req.get('host')}`,
  };

  const app = express();
  app.locals.db = db;
  app.locals.ctx = ctx;
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('etag', false);

  // セキュリティヘッダー（全レスポンス）
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // ---- API ----
  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // CSRF: 変更系は X-Requested-With: toido 必須、Origin があれば BASE_URL と一致必須
  api.use((req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('x-requested-with') !== 'toido') {
      return next(new HttpError(403, 'csrf_rejected', '不正なリクエストです（CSRF対策ヘッダーがありません）。'));
    }
    const origin = req.get('origin');
    if (origin !== undefined && origin !== ctx.baseUrlFor(req)) {
      return next(new HttpError(403, 'csrf_rejected', '不正なリクエストです（Originが一致しません）。'));
    }
    next();
  });

  api.use(express.json({ limit: '64kb', strict: true, type: ['application/json', 'application/*+json'] }));
  api.use((req, _res, next) => {
    // JSON以外のボディは受け付けない（空ボディはOK）
    if (!['GET', 'HEAD', 'DELETE'].includes(req.method) && req.headers['content-length'] && req.headers['content-length'] !== '0'
        && !req.is('application/json') && !req.is('application/*+json')) {
      return next(new HttpError(415, 'unsupported_media_type', 'Content-Type: application/json で送ってください。'));
    }
    next();
  });
  api.use(sessions.middleware);

  api.use(authRoutes(ctx));
  api.use(requireUser, registrationGate);
  api.use(meRoutes(ctx));
  api.use(workspaceRoutes(ctx));
  api.use(nodeRoutes(ctx));
  api.use(boardRoutes(ctx));
  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', '見つかりませんでした。')));

  app.use('/api', api);

  // ---- 静的ファイル + SPA フォールバック ----
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', dotfiles: 'ignore', etag: true }));
  const indexHtml = path.join(PUBLIC_DIR, 'index.html');
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.accepts('html')) return next();
    if (!fs.existsSync(indexHtml)) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });

  // ---- エラーハンドラ（スタックトレースは返さない） ----
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    let status = 500;
    let code = 'internal_error';
    let message = 'サーバーでエラーが発生しました。';
    if (err instanceof HttpError) {
      ({ status, code, message } = err);
    } else if (err && err.type === 'entity.too.large') {
      status = 413; code = 'payload_too_large'; message = 'リクエストが大きすぎます（上限64KB）。';
    } else if (err && err.type === 'entity.parse.failed') {
      status = 400; code = 'invalid_json'; message = 'JSONの形式が正しくありません。';
    } else if (err && typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
      status = err.status; code = 'bad_request'; message = 'リクエストが正しくありません。';
    } else {
      log.error?.('[toido] unhandled error', req.method, req.originalUrl, err);
    }
    if (res.headersSent) return;
    res.status(status).json({ error: code, message });
  });

  return app;
}
