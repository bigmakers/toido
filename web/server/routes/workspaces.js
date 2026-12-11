// /api/workspaces（作成・取得・変更・削除・メンバー・招待）と /api/invites/:token
import express from 'express';
import { tx } from '../db.js';
import { badRequest, conflict, forbidden, HttpError, newId, notFound, nowIso, randomToken, sha256 } from '../lib/http.js';
import * as v from '../lib/validate.js';
import { wsView } from '../lib/access.js';

export const MAX_OWNED_GROUPS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export function workspaceRoutes(ctx) {
  const { db, access } = ctx;
  const r = express.Router();

  const listMembers = db.prepare(`SELECT u.id, u.name, u.picture, m.role FROM memberships m
                                  JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?
                                  ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.joined_at`);
  const getMember = db.prepare('SELECT * FROM memberships WHERE workspace_id = ? AND user_id = ?');

  function workspaceView(req, wid) {
    const ws = access.workspace(req, wid);
    return {
      workspace: wsView(ws),
      members: listMembers.all(ws.id).map((m) => ({ id: m.id, name: m.name, picture: m.picture || null, role: m.role })),
    };
  }

  // ---- ワークスペース ----
  r.post('/workspaces', (req, res) => {
    const b = v.body(req);
    const name = v.str(b.name, { min: 1, max: 50, label: 'グループ名' });
    const owned = db.prepare(`SELECT COUNT(*) AS n FROM workspaces WHERE owner_id = ? AND kind = 'group'`).get(req.user.id).n;
    if (owned >= MAX_OWNED_GROUPS) throw conflict('group_limit', `作成できるグループは${MAX_OWNED_GROUPS}個までです。`);
    const wid = newId();
    tx(db, () => {
      const now = nowIso();
      db.prepare(`INSERT INTO workspaces (id, kind, name, owner_id, created_at) VALUES (?, 'group', ?, ?, ?)`)
        .run(wid, name, req.user.id, now);
      db.prepare(`INSERT INTO memberships (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`)
        .run(wid, req.user.id, now);
    });
    res.status(201).json(workspaceView(req, wid));
  });

  r.get('/workspaces/:wid', (req, res) => res.json(workspaceView(req)));

  r.patch('/workspaces/:wid', (req, res) => {
    const ws = access.workspace(req);
    access.requireRole(ws, 'owner', 'admin');
    const name = v.str(v.body(req).name, { min: 1, max: 50, label: '名前' });
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, ws.id);
    res.json(workspaceView(req));
  });

  r.delete('/workspaces/:wid', (req, res) => {
    const ws = access.workspace(req);
    access.requireRole(ws, 'owner');
    if (ws.kind !== 'group') throw badRequest('個人ワークスペースは削除できません。', 'personal_workspace');
    db.prepare('DELETE FROM workspaces WHERE id = ?').run(ws.id);
    res.json({ ok: true });
  });

  // ---- メンバー ----
  r.patch('/workspaces/:wid/members/:uid', (req, res) => {
    const ws = access.workspace(req);
    access.requireRole(ws, 'owner');
    const role = v.body(req).role;
    if (role !== 'admin' && role !== 'member') throw badRequest('役割は admin か member を指定してください。');
    const target = getMember.get(ws.id, req.params.uid);
    if (!target) throw notFound('メンバーが見つかりません。', 'member_not_found');
    if (target.role === 'owner') throw badRequest('オーナーの役割は変更できません。', 'cannot_change_owner');
    db.prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, ws.id, target.user_id);
    res.json(workspaceView(req));
  });

  r.delete('/workspaces/:wid/members/:uid', (req, res) => {
    const ws = access.workspace(req);
    const target = getMember.get(ws.id, req.params.uid);
    if (!target) throw notFound('メンバーが見つかりません。', 'member_not_found');
    const self = target.user_id === req.user.id;
    if (self) {
      if (target.role === 'owner') throw badRequest('オーナーは脱退できません。グループを削除してください。', 'owner_cannot_leave');
    } else if (ws.role === 'owner') {
      // owner は自分以外を除名できる（target が owner になることはない）
    } else if (ws.role === 'admin') {
      if (target.role !== 'member') throw forbidden('管理者が除名できるのはメンバーのみです。');
    } else {
      throw forbidden();
    }
    tx(db, () => {
      db.prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?').run(ws.id, target.user_id);
      db.prepare('UPDATE nodes SET assignee_id = NULL WHERE workspace_id = ? AND assignee_id = ?').run(ws.id, target.user_id);
    });
    res.json({ ok: true });
  });

  // ---- 招待（管理側） ----
  function inviteAdmin(req) {
    const ws = access.workspace(req);
    access.requireRole(ws, 'owner', 'admin');
    if (ws.kind !== 'group') throw badRequest('個人ワークスペースには招待できません。', 'personal_workspace');
    return ws;
  }

  r.post('/workspaces/:wid/invites', (req, res) => {
    const ws = inviteAdmin(req);
    const b = v.body(req);
    const days = b.expiresInDays === undefined ? 7 : v.int(b.expiresInDays, { min: 1, max: 30, label: '有効日数' });
    const maxUses = b.maxUses === undefined ? 10 : v.int(b.maxUses, { min: 1, max: 100, label: '使用回数の上限' });
    const token = randomToken();
    const id = newId();
    const expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
    db.prepare(`INSERT INTO invites (id, workspace_id, token_hash, created_by, expires_at, max_uses, uses, revoked_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)`)
      .run(id, ws.id, sha256(token), req.user.id, expiresAt, maxUses, nowIso());
    res.status(201).json({ id, token, url: `${ctx.baseUrlFor(req)}/#/invite/${token}`, expiresAt, maxUses });
  });

  r.get('/workspaces/:wid/invites', (req, res) => {
    const ws = inviteAdmin(req);
    const rows = db.prepare(`SELECT i.id, i.expires_at, i.max_uses, i.uses, i.created_at, u.name AS creator
                             FROM invites i LEFT JOIN users u ON u.id = i.created_by
                             WHERE i.workspace_id = ? AND i.revoked_at IS NULL AND i.expires_at > ? AND i.uses < i.max_uses
                             ORDER BY i.created_at DESC`).all(ws.id, nowIso());
    res.json({
      invites: rows.map((i) => ({
        id: i.id, expiresAt: i.expires_at, maxUses: i.max_uses, uses: i.uses, createdAt: i.created_at, createdByName: i.creator ?? null,
      })),
    });
  });

  r.delete('/workspaces/:wid/invites/:id', (req, res) => {
    const ws = inviteAdmin(req);
    const result = db.prepare(`UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND workspace_id = ?`)
      .run(nowIso(), String(req.params.id), ws.id);
    if (Number(result.changes) === 0) throw notFound('招待が見つかりません。');
    res.json({ ok: true });
  });

  // ---- 招待（受ける側） ----
  const findInvite = db.prepare(`SELECT i.*, w.name AS ws_name, w.kind AS ws_kind, u.name AS inviter
                                 FROM invites i JOIN workspaces w ON w.id = i.workspace_id
                                 LEFT JOIN users u ON u.id = i.created_by WHERE i.token_hash = ?`);
  const invalid = () => new HttpError(404, 'invite_invalid', '招待リンクが無効か、期限切れか、上限に達しています。');
  const isUsable = (inv) => inv && !inv.revoked_at && inv.expires_at > nowIso() && inv.uses < inv.max_uses && inv.ws_kind === 'group';
  const tokenOf = (req) => {
    const t = req.params.token;
    if (typeof t !== 'string' || t.length < 10 || t.length > 128) throw invalid();
    return t;
  };

  r.get('/invites/:token', (req, res) => {
    const inv = findInvite.get(sha256(tokenOf(req)));
    if (!isUsable(inv)) throw invalid();
    res.json({
      workspace: { id: inv.workspace_id, name: inv.ws_name },
      inviterName: inv.inviter ?? null,
      alreadyMember: !!getMember.get(inv.workspace_id, req.user.id),
    });
  });

  r.post('/invites/:token/accept', (req, res) => {
    const hash = sha256(tokenOf(req));
    const result = tx(db, () => {
      const inv = findInvite.get(hash);
      if (!inv) throw invalid();
      // 既にメンバーなら何も消費せず成功扱い（二重参加・二重クリック対策）
      if (getMember.get(inv.workspace_id, req.user.id)) return { workspaceId: inv.workspace_id, alreadyMember: true };
      if (!isUsable(inv)) throw invalid();
      const upd = db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses').run(inv.id);
      if (Number(upd.changes) === 0) throw invalid();
      db.prepare(`INSERT INTO memberships (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`)
        .run(inv.workspace_id, req.user.id, nowIso());
      return { workspaceId: inv.workspace_id, alreadyMember: false };
    });
    res.json(result);
  });

  return r;
}
