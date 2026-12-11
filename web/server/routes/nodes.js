// /api/workspaces/:wid/nodes — 4層ツリー（論点/タスク/スケジュール/実行項目 + inbox）
import express from 'express';
import { badRequest, conflict, newId, notFound, nowIso } from '../lib/http.js';
import * as v from '../lib/validate.js';

export const KINDS = ['inbox', 'issue', 'task', 'schedule', 'todo'];
const RANK = { issue: 0, task: 1, schedule: 2, todo: 3 };
export const MAX_FOCUS = 2;
export const MAX_NODES = 5000; // ワークスペースあたりの項目数の上限（全件取得のため）
const STATUSES = ['open', 'done', 'dropped'];

const invalidParent = (msg = 'その親には接続できません。') => badRequest(msg, 'invalid_parent');

/** 親 kind の下に子 kind を置けるか。 */
export function canNest(parentKind, childKind) {
  if (parentKind === 'inbox' || childKind === 'inbox') return false;
  if (parentKind === 'issue' && childKind === 'issue') return true;
  return RANK[parentKind] < RANK[childKind];
}

export function nodeRoutes(ctx) {
  const { db, access } = ctx;
  const r = express.Router();

  const getNode = db.prepare('SELECT * FROM nodes WHERE id = ? AND workspace_id = ?');
  const parentOf = db.prepare('SELECT parent_id FROM nodes WHERE id = ?');
  const childKinds = db.prepare('SELECT DISTINCT kind FROM nodes WHERE parent_id = ?');
  const maxSort = db.prepare(`SELECT MAX(sort) AS m FROM nodes WHERE workspace_id = ? AND parent_id IS ?`);
  const focusCount = db.prepare(`SELECT COUNT(*) AS n FROM nodes WHERE workspace_id = ? AND focus = 1 AND id <> ?`);
  const isMember = db.prepare('SELECT 1 FROM memberships WHERE workspace_id = ? AND user_id = ?');

  const nextSort = (wsId, parentId) => (maxSort.get(wsId, parentId ?? null).m ?? 0) + 1;

  function checkParent(ws, nodeId, kind, parentId) {
    if (parentId === null) return;
    if (kind === 'inbox') throw invalidParent('Inboxの項目は親を持てません。種類を変えてから接続してください。');
    const parent = getNode.get(parentId, ws.id);
    if (!parent) throw invalidParent('接続先が見つかりません。');
    if (!canNest(parent.kind, kind)) throw invalidParent('その層の下には置けません（論点 > タスク > スケジュール > 実行項目）。');
    if (nodeId) {
      // 循環チェック: 親から根へ辿って自分に当たったら拒否
      let cur = parentId;
      for (let i = 0; cur && i < 100000; i++) {
        if (cur === nodeId) throw invalidParent('自分の配下には接続できません。');
        cur = parentOf.get(cur)?.parent_id ?? null;
      }
    }
  }

  function checkChildren(nodeId, kind) {
    for (const { kind: ck } of childKinds.all(nodeId)) {
      if (!canNest(kind, ck)) throw invalidParent('配下の項目と層が合わないため、その種類には変更できません。');
    }
  }

  function parseAssignee(ws, value) {
    if (value === undefined) return undefined;
    if (ws.kind !== 'group') return null; // 個人版では無視
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || !isMember.get(ws.id, value)) {
      throw badRequest('担当者はグループのメンバーから選んでください。', 'invalid_assignee');
    }
    return value;
  }

  function parseParentId(value) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 64) throw invalidParent('接続先が見つかりません。');
    return value;
  }

  r.get('/workspaces/:wid/nodes', (req, res) => {
    const ws = access.workspace(req);
    const nodes = db.prepare('SELECT * FROM nodes WHERE workspace_id = ? ORDER BY sort, created_at').all(ws.id);
    res.json({ nodes });
  });

  r.post('/workspaces/:wid/nodes', (req, res) => {
    const ws = access.workspace(req);
    const b = v.body(req);
    if (!KINDS.includes(b.kind)) throw badRequest('種類が正しくありません。');
    const kind = b.kind;
    const title = v.str(b.title, { min: 1, max: 200, label: 'タイトル' });
    const note = b.note === undefined || b.note === null ? '' : v.str(b.note, { max: 5000, multiline: true, trim: false, label: 'メモ' });
    const parentId = parseParentId(b.parent_id) ?? null;
    const start = b.start_date === undefined ? null : v.date(b.start_date, '開始日');
    const end = b.end_date === undefined ? null : v.date(b.end_date, '終了日');
    const due = b.due_date === undefined ? null : v.date(b.due_date, '期日');
    const assignee = parseAssignee(ws, b.assignee_id) ?? null;
    checkParent(ws, null, kind, parentId);
    if (db.prepare('SELECT COUNT(*) AS n FROM nodes WHERE workspace_id = ?').get(ws.id).n >= MAX_NODES) {
      throw conflict('node_limit', `項目は1つのワークスペースにつき${MAX_NODES}件までです。完了・手放した項目を削除してください。`);
    }
    const id = newId();
    const now = nowIso();
    db.prepare(`INSERT INTO nodes (id, workspace_id, parent_id, kind, title, note, status, start_date, end_date, due_date,
                                   focus, sort, assignee_id, created_by, created_at, updated_at, completed_at)
                VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL)`)
      .run(id, ws.id, parentId, kind, title, note, start, end, due, nextSort(ws.id, parentId), assignee, req.user.id, now, now);
    res.status(201).json({ node: getNode.get(id, ws.id) });
  });

  r.patch('/workspaces/:wid/nodes/:id', (req, res) => {
    const ws = access.workspace(req);
    const cur = getNode.get(String(req.params.id), ws.id);
    if (!cur) throw notFound();
    const b = v.body(req);
    const next = { ...cur };

    if (b.kind !== undefined) {
      if (!KINDS.includes(b.kind)) throw badRequest('種類が正しくありません。');
      next.kind = b.kind;
    }
    if (b.title !== undefined) next.title = v.str(b.title, { min: 1, max: 200, label: 'タイトル' });
    if (b.note !== undefined) next.note = b.note === null ? '' : v.str(b.note, { max: 5000, multiline: true, trim: false, label: 'メモ' });
    if (b.start_date !== undefined) next.start_date = v.date(b.start_date, '開始日');
    if (b.end_date !== undefined) next.end_date = v.date(b.end_date, '終了日');
    if (b.due_date !== undefined) next.due_date = v.date(b.due_date, '期日');
    const assignee = parseAssignee(ws, b.assignee_id);
    if (assignee !== undefined) next.assignee_id = assignee;
    const parentId = parseParentId(b.parent_id);
    if (parentId !== undefined) next.parent_id = parentId;
    if (b.sort !== undefined) {
      if (typeof b.sort !== 'number' || !Number.isFinite(b.sort)) throw badRequest('並び順は数値で指定してください。');
      next.sort = b.sort;
    }
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) throw badRequest('状態が正しくありません。');
      next.status = b.status;
    }
    if (b.focus !== undefined) next.focus = v.bool(b.focus, 'focus') ? 1 : 0;

    // ツリー規則
    if (next.kind !== cur.kind || next.parent_id !== cur.parent_id) {
      checkParent(ws, cur.id, next.kind, next.parent_id);
    }
    if (next.kind !== cur.kind) {
      if (next.kind === 'inbox') {
        if (childKinds.all(cur.id).length > 0) throw invalidParent('配下の項目があるためInboxには戻せません。');
      } else {
        checkChildren(cur.id, next.kind);
      }
    }
    if (next.parent_id !== cur.parent_id && b.sort === undefined) next.sort = nextSort(ws.id, next.parent_id);

    // フォーカス（issueのみ・最大2）
    if (next.kind !== 'issue') {
      if (b.focus !== undefined && next.focus === 1) throw badRequest('フォーカスにできるのは論点だけです。', 'invalid_focus');
      next.focus = 0;
    } else if (next.focus === 1 && cur.focus !== 1) {
      if (focusCount.get(ws.id, cur.id).n >= MAX_FOCUS) {
        throw badRequest(`今週のフォーカス論点は最大${MAX_FOCUS}件です。`, 'focus_limit');
      }
    }

    // 完了日時
    if (next.status !== cur.status) {
      next.completed_at = next.status === 'done' ? nowIso() : null;
    }

    next.updated_at = nowIso();
    db.prepare(`UPDATE nodes SET parent_id = ?, kind = ?, title = ?, note = ?, status = ?, start_date = ?, end_date = ?,
                due_date = ?, focus = ?, sort = ?, assignee_id = ?, updated_at = ?, completed_at = ?
                WHERE id = ? AND workspace_id = ?`)
      .run(next.parent_id, next.kind, next.title, next.note, next.status, next.start_date, next.end_date,
        next.due_date, next.focus, next.sort, next.assignee_id, next.updated_at, next.completed_at, cur.id, ws.id);
    res.json({ node: getNode.get(cur.id, ws.id) });
  });

  r.delete('/workspaces/:wid/nodes/:id', (req, res) => {
    const ws = access.workspace(req);
    const result = db.prepare('DELETE FROM nodes WHERE id = ? AND workspace_id = ?').run(String(req.params.id), ws.id);
    if (Number(result.changes) === 0) throw notFound();
    res.json({ ok: true });
  });

  return r;
}
