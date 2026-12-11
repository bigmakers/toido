// /api/me, /api/register
import express from 'express';
import { tx } from '../db.js';
import { badRequest, conflict, newId, nowIso } from '../lib/http.js';
import * as v from '../lib/validate.js';
import { publicUser } from '../auth.js';

export function meRoutes(ctx) {
  const { db, sessions } = ctx;
  const r = express.Router();

  const getUser = db.prepare('SELECT * FROM users WHERE id = ?');
  const listWs = db.prepare(`SELECT w.id, w.kind, w.name, m.role FROM memberships m
                             JOIN workspaces w ON w.id = m.workspace_id
                             WHERE m.user_id = ?
                             ORDER BY CASE w.kind WHEN 'personal' THEN 0 ELSE 1 END, m.joined_at, w.created_at`);

  function meView(userId) {
    const u = getUser.get(userId);
    return {
      user: publicUser(u),
      workspaces: listWs.all(userId).map((w) => ({ id: w.id, kind: w.kind, name: w.name, role: w.role })),
    };
  }

  r.get('/me', (req, res) => res.json(meView(req.user.id)));

  r.post('/register', (req, res) => {
    const b = v.body(req);
    const name = v.str(b.name, { min: 1, max: 32, label: '表示名' });
    if (b.agree !== true) throw badRequest('利用規約とプライバシーポリシーへの同意が必要です。', 'agreement_required');
    if (req.user.registered_at) return res.json(meView(req.user.id)); // 二重送信は無害に
    tx(db, () => {
      const now = nowIso();
      const done = db.prepare('UPDATE users SET name = ?, registered_at = ? WHERE id = ? AND registered_at IS NULL')
        .run(name, now, req.user.id);
      if (Number(done.changes) === 0) return;
      const wid = newId();
      db.prepare(`INSERT INTO workspaces (id, kind, name, owner_id, created_at) VALUES (?, 'personal', ?, ?, ?)`)
        .run(wid, '個人', req.user.id, now);
      db.prepare(`INSERT INTO memberships (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`)
        .run(wid, req.user.id, now);
    });
    res.json(meView(req.user.id));
  });

  r.patch('/me', (req, res) => {
    const b = v.body(req);
    const name = v.str(b.name, { min: 1, max: 32, label: '表示名' });
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
    res.json(meView(req.user.id));
  });

  r.delete('/me', (req, res) => {
    const uid = req.user.id;
    const blocking = db.prepare(`SELECT COUNT(*) AS n FROM workspaces w
                                 WHERE w.owner_id = ? AND w.kind = 'group'
                                   AND EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND m.user_id <> ?)`)
      .get(uid, uid).n;
    if (blocking > 0) {
      throw conflict('owner_has_groups', '他のメンバーがいるグループのオーナーです。先にグループを削除してから退会してください。');
    }
    tx(db, () => {
      // 自分が所有する（個人・自分だけの）ワークスペースは配下ごと削除。
      db.prepare('DELETE FROM workspaces WHERE owner_id = ?').run(uid);
      // 投稿者情報（user_id）を切り離す。本文・表示名・IDは掲示板の文脈として残る。
      db.prepare('UPDATE posts SET user_id = NULL WHERE user_id = ?').run(uid);
      // 残りは ON DELETE CASCADE / SET NULL（sessions, memberships, nodes.assignee_id 等）。
      db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    });
    sessions.clearCookie(res);
    res.json({ ok: true });
  });

  return r;
}
