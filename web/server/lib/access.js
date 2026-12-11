// ワークスペースのメンバーシップ確認。非メンバーには存在を漏らさず 404。
import { forbidden, notFound } from './http.js';

export function createAccess(db) {
  const stmt = db.prepare(`SELECT w.id, w.kind, w.name, w.owner_id, w.created_at, m.role
                           FROM workspaces w JOIN memberships m ON m.workspace_id = w.id
                           WHERE w.id = ? AND m.user_id = ?`);
  return {
    /** メンバーなら {id,kind,name,owner_id,role}、それ以外は 404 を投げる。 */
    workspace(req, wid = req.params.wid) {
      if (typeof wid !== 'string' || wid.length > 64) throw notFound();
      const ws = stmt.get(wid, req.user.id);
      if (!ws) throw notFound();
      return ws;
    },
    requireRole(ws, ...roles) {
      if (!roles.includes(ws.role)) throw forbidden();
    },
    /** グループ専用ルート用。個人WSは 404。 */
    group(req, wid) {
      const ws = this.workspace(req, wid);
      if (ws.kind !== 'group') throw notFound();
      return ws;
    },
  };
}

export const wsView = (ws) => ({ id: ws.id, kind: ws.kind, name: ws.name, role: ws.role });
