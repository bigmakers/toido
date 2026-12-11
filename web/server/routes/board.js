// /api/workspaces/:wid/threads — グループごとの2ch風掲示板
import crypto from 'node:crypto';
import express from 'express';
import { tx } from '../db.js';
import { badRequest, conflict, forbidden, HttpError, newId, notFound, nowIso } from '../lib/http.js';
import * as v from '../lib/validate.js';

export const MAX_POSTS = 1000;
export const MAX_THREADS = 500; // グループあたりのスレッド数の上限
export const DEFAULT_NAME = '名無しさん';
export const DELETED_TEXT = 'あぼーん';

const hmacB64 = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64');

/** JST の日付 'YYYY-MM-DD'。 */
export const jstDate = (ms = Date.now()) => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** `名前#キー` を {name, trip} に。キーは保存しない。 */
export function parseName(raw, secret) {
  let input = typeof raw === 'string' ? raw : '';
  let trip = null;
  const i = input.indexOf('#');
  if (i >= 0) {
    const key = input.slice(i + 1);
    input = input.slice(0, i);
    if (key.length > 0) trip = `◆${hmacB64(secret, key).slice(0, 10)}`;
  }
  // トリップの偽装防止（2ch同様 ◆ を ◇ に置換）
  const name = input.trim().replace(/◆/g, '◇');
  return { name: name || DEFAULT_NAME, trip };
}

export const posterIdFor = (secret, userId, threadId, ms = Date.now()) =>
  hmacB64(secret, `${userId}${threadId}${jstDate(ms)}`).slice(0, 8);

export function boardRoutes(ctx) {
  const { db, access, boardLimiter, secret } = ctx;
  const r = express.Router();

  const getThread = db.prepare('SELECT * FROM threads WHERE id = ? AND workspace_id = ?');
  const insertPost = db.prepare(`INSERT INTO posts (thread_id, no, user_id, name, trip, poster_id, body, sage, created_at, deleted_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`);
  const getPost = db.prepare('SELECT * FROM posts WHERE thread_id = ? AND no = ?');

  const threadView = (t) => ({
    id: t.id, title: t.title, postCount: t.post_count, bumpedAt: t.bumped_at, createdAt: t.created_at, locked: !!t.locked,
  });

  // user_id は絶対に返さない（mine の真偽値のみ）
  const postView = (p, me) => {
    const deleted = !!p.deleted_at;
    return {
      no: p.no,
      name: deleted ? DELETED_TEXT : p.name,
      trip: deleted ? null : p.trip,
      posterId: deleted ? '' : p.poster_id,
      body: deleted ? DELETED_TEXT : p.body,
      sage: !!p.sage,
      createdAt: p.created_at,
      deleted,
      mine: p.user_id !== null && p.user_id === me,
    };
  };

  function rateLimit(req) {
    if (!boardLimiter.hit(`user:${req.user.id}`)) {
      throw new HttpError(429, 'rate_limited', '連続投稿はできません。少し待ってから書き込んでください。');
    }
  }

  function parsePostInput(b) {
    const nameRaw = b.name === undefined || b.name === null ? '' : v.str(b.name, { max: 32, label: '名前' });
    const body = v.str(b.body, { min: 1, max: 4000, multiline: true, label: '本文' });
    const sage = b.sage === undefined || b.sage === null ? false : v.bool(b.sage, 'sage');
    return { ...parseName(nameRaw, secret), body, sage };
  }

  /** 採番してレスを追加（呼び出し側でトランザクション）。 */
  function appendPost(thread, userId, { name, trip, body, sage }) {
    if (thread.post_count >= MAX_POSTS) throw conflict('thread_full', `このスレッドは${MAX_POSTS}に達したため書き込めません。`);
    if (thread.locked) throw conflict('thread_locked', 'このスレッドはロックされています。');
    const now = nowIso();
    const no = thread.post_count + 1;
    insertPost.run(thread.id, no, userId, name, trip, posterIdFor(secret, userId, thread.id), body, sage ? 1 : 0, now);
    if (sage) db.prepare('UPDATE threads SET post_count = ? WHERE id = ?').run(no, thread.id);
    else db.prepare('UPDATE threads SET post_count = ?, bumped_at = ? WHERE id = ?').run(no, now, thread.id);
    return getPost.get(thread.id, no);
  }

  function loadThread(ws, tid) {
    const t = getThread.get(String(tid), ws.id);
    if (!t) throw notFound('スレッドが見つかりません。');
    return t;
  }

  r.get('/workspaces/:wid/threads', (req, res) => {
    const ws = access.group(req);
    const rows = db.prepare('SELECT * FROM threads WHERE workspace_id = ? ORDER BY bumped_at DESC, created_at DESC').all(ws.id);
    res.json({ threads: rows.map(threadView) });
  });

  r.post('/workspaces/:wid/threads', (req, res) => {
    const ws = access.group(req);
    const b = v.body(req);
    const title = v.str(b.title, { min: 1, max: 100, label: 'スレタイ' });
    const input = parsePostInput(b);
    if (db.prepare('SELECT COUNT(*) AS n FROM threads WHERE workspace_id = ?').get(ws.id).n >= MAX_THREADS) {
      throw conflict('thread_limit', `スレッドは1グループにつき${MAX_THREADS}本までです。`);
    }
    rateLimit(req);
    const id = newId();
    const thread = tx(db, () => {
      const now = nowIso();
      db.prepare(`INSERT INTO threads (id, workspace_id, title, created_by, created_at, bumped_at, post_count, locked)
                  VALUES (?, ?, ?, ?, ?, ?, 0, 0)`).run(id, ws.id, title, req.user.id, now, now);
      appendPost(getThread.get(id, ws.id), req.user.id, { ...input, sage: false });
      return getThread.get(id, ws.id);
    });
    res.status(201).json({ thread: threadView(thread) });
  });

  r.get('/workspaces/:wid/threads/:tid', (req, res) => {
    const ws = access.group(req);
    const t = loadThread(ws, req.params.tid);
    let after = 0;
    if (req.query.after !== undefined) {
      if (typeof req.query.after !== 'string' || !/^\d{1,5}$/.test(req.query.after)) throw badRequest('after は0以上の整数で指定してください。');
      after = Number(req.query.after);
    }
    const posts = db.prepare('SELECT * FROM posts WHERE thread_id = ? AND no > ? ORDER BY no').all(t.id, after);
    res.json({ thread: threadView(t), posts: posts.map((p) => postView(p, req.user.id)) });
  });

  r.patch('/workspaces/:wid/threads/:tid', (req, res) => {
    const ws = access.group(req);
    const t = loadThread(ws, req.params.tid);
    access.requireRole(ws, 'owner', 'admin');
    const locked = v.bool(v.body(req).locked, 'locked');
    db.prepare('UPDATE threads SET locked = ? WHERE id = ?').run(locked ? 1 : 0, t.id);
    res.json({ thread: threadView(getThread.get(t.id, ws.id)) });
  });

  r.post('/workspaces/:wid/threads/:tid/posts', (req, res) => {
    const ws = access.group(req);
    loadThread(ws, req.params.tid);
    const input = parsePostInput(v.body(req));
    rateLimit(req);
    const post = tx(db, () => appendPost(getThread.get(String(req.params.tid), ws.id), req.user.id, input));
    res.status(201).json({ post: postView(post, req.user.id) });
  });

  r.delete('/workspaces/:wid/threads/:tid/posts/:no', (req, res) => {
    const ws = access.group(req);
    const t = loadThread(ws, req.params.tid);
    if (!/^\d{1,5}$/.test(req.params.no)) throw notFound('レスが見つかりません。');
    const p = getPost.get(t.id, Number(req.params.no));
    if (!p) throw notFound('レスが見つかりません。');
    const isMod = ws.role === 'owner' || ws.role === 'admin';
    if (!isMod && p.user_id !== req.user.id) throw forbidden('自分のレスだけ削除できます。');
    if (!p.deleted_at) db.prepare('UPDATE posts SET deleted_at = ? WHERE thread_id = ? AND no = ?').run(nowIso(), t.id, p.no);
    res.json({ post: postView(getPost.get(t.id, p.no), req.user.id) });
  });

  return r;
}
