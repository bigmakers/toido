import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, makeGroup, startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(() => t.close());

describe('ワークスペースとメンバーシップ', () => {
  test('グループ作成・取得（email は返さない）', async () => {
    const a = await t.user('wa@example.com', 'A');
    const r = await a.post('/api/workspaces', { name: '読書会' });
    assert.equal(r.status, 201);
    assert.equal(r.body.workspace.kind, 'group');
    assert.equal(r.body.workspace.role, 'owner');
    assert.deepEqual(Object.keys(r.body.members[0]).sort(), ['id', 'name', 'picture', 'role']);
    assert.doesNotMatch(JSON.stringify(r.body), /@example\.com/);
    const me = await a.get('/api/me');
    assert.deepEqual(me.body.workspaces.map((w) => w.kind), ['personal', 'group']);
    assert.equal((await a.post('/api/workspaces', { name: '' })).status, 400);
    assert.equal((await a.post('/api/workspaces', { name: 'x'.repeat(51) })).status, 400);
  });

  test('他人のワークスペースは全ルートで 404（存在を漏らさない）', async () => {
    const a = await t.user('owner404@example.com');
    const b = await t.user('stranger@example.com');
    const wid = await makeGroup(a);
    const node = await a.post(`/api/workspaces/${wid}/nodes`, { kind: 'issue', title: '秘密' });
    const th = await a.post(`/api/workspaces/${wid}/threads`, { title: 'スレ', body: '本文' });
    const inv = await a.post(`/api/workspaces/${wid}/invites`, {});
    const nid = node.body.node.id;
    const tid = th.body.thread.id;
    const checks = [
      ['GET', `/api/workspaces/${wid}`], ['PATCH', `/api/workspaces/${wid}`, { name: 'x' }], ['DELETE', `/api/workspaces/${wid}`],
      ['PATCH', `/api/workspaces/${wid}/members/${a.me.user.id}`, { role: 'admin' }],
      ['DELETE', `/api/workspaces/${wid}/members/${a.me.user.id}`],
      ['POST', `/api/workspaces/${wid}/invites`, {}], ['GET', `/api/workspaces/${wid}/invites`],
      ['DELETE', `/api/workspaces/${wid}/invites/${inv.body.id}`],
      ['GET', `/api/workspaces/${wid}/nodes`], ['POST', `/api/workspaces/${wid}/nodes`, { kind: 'issue', title: 'x' }],
      ['PATCH', `/api/workspaces/${wid}/nodes/${nid}`, { title: 'x' }], ['DELETE', `/api/workspaces/${wid}/nodes/${nid}`],
      ['GET', `/api/workspaces/${wid}/threads`], ['POST', `/api/workspaces/${wid}/threads`, { title: 't', body: 'b' }],
      ['GET', `/api/workspaces/${wid}/threads/${tid}`], ['PATCH', `/api/workspaces/${wid}/threads/${tid}`, { locked: true }],
      ['POST', `/api/workspaces/${wid}/threads/${tid}/posts`, { body: 'x' }],
      ['DELETE', `/api/workspaces/${wid}/threads/${tid}/posts/1`],
      ['GET', `/api/workspaces/${a.personalId}/nodes`],
      ['GET', '/api/workspaces/00000000-0000-0000-0000-000000000000'],
    ];
    for (const [m, p, body] of checks) {
      const r = await b.req(m, p, body);
      assert.equal(r.status, 404, `${m} ${p} → ${r.status}`);
    }
    // 何も変わっていない
    const still = await a.get(`/api/workspaces/${wid}/nodes`);
    assert.equal(still.body.nodes[0].title, '秘密');
    assert.equal((await a.get(`/api/workspaces/${wid}/threads/${tid}`)).body.posts.length, 1);
  });

  test('役割ルール', async () => {
    const owner = await t.user('ro@example.com');
    const admin = await t.user('ra@example.com');
    const admin2 = await t.user('ra2@example.com');
    const m1 = await t.user('rm1@example.com');
    const m2 = await t.user('rm2@example.com');
    const wid = await makeGroup(owner, [admin, admin2, m1, m2]);
    const base = `/api/workspaces/${wid}`;
    const id = (c) => c.me.user.id;

    // 役割変更は owner のみ
    assert.equal((await admin.patch(`${base}/members/${id(m1)}`, { role: 'admin' })).status, 403);
    assert.equal((await owner.patch(`${base}/members/${id(admin)}`, { role: 'admin' })).status, 200);
    assert.equal((await owner.patch(`${base}/members/${id(admin2)}`, { role: 'admin' })).status, 200);
    assert.equal((await owner.patch(`${base}/members/${id(m1)}`, { role: 'owner' })).status, 400);
    assert.equal((await owner.patch(`${base}/members/${id(owner)}`, { role: 'member' })).body.error, 'cannot_change_owner');

    // 名前変更は owner/admin
    assert.equal((await m1.patch(base, { name: 'x' })).status, 403);
    assert.equal((await admin.patch(base, { name: '改名' })).body.workspace.name, '改名');

    // member は他人を除名できない
    assert.equal((await m1.del(`${base}/members/${id(m2)}`)).status, 403);
    // admin は admin / owner を除名できない
    assert.equal((await admin.del(`${base}/members/${id(admin2)}`)).status, 403);
    assert.equal((await admin.del(`${base}/members/${id(owner)}`)).status, 403);
    // admin は member を除名できる
    assert.equal((await admin.del(`${base}/members/${id(m2)}`)).status, 200);
    assert.equal((await m2.get(base)).status, 404);
    // owner は admin を除名できる
    assert.equal((await owner.del(`${base}/members/${id(admin2)}`)).status, 200);
    // owner は脱退不可
    const leave = await owner.del(`${base}/members/${id(owner)}`);
    assert.equal(leave.status, 400);
    assert.equal(leave.body.error, 'owner_cannot_leave');
    // 自分の脱退
    assert.equal((await m1.del(`${base}/members/${id(m1)}`)).status, 200);
    assert.equal((await admin.del(`${base}/members/${id(admin)}`)).status, 200);
    const ws = await owner.get(base);
    assert.deepEqual(ws.body.members.map((m) => m.role), ['owner']);
    // 存在しないメンバー
    assert.equal((await owner.del(`${base}/members/nobody`)).status, 404);

    // 削除は owner のみ・グループのみ
    const wid2 = await makeGroup(owner, [admin]);
    await owner.patch(`/api/workspaces/${wid2}/members/${id(admin)}`, { role: 'admin' });
    assert.equal((await admin.del(`/api/workspaces/${wid2}`)).status, 403);
    assert.equal((await owner.del(`/api/workspaces/${owner.personalId}`)).status, 400);
    assert.equal((await owner.del(`/api/workspaces/${wid2}`)).status, 200);
    assert.equal((await admin.get(`/api/workspaces/${wid2}`)).status, 404);
  });

  test('グループは1人20個まで', async () => {
    const u = await t.user('many@example.com');
    for (let i = 0; i < 20; i++) assert.equal((await u.post('/api/workspaces', { name: `g${i}` })).status, 201);
    const r = await u.post('/api/workspaces', { name: 'over' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'group_limit');
  });

  test('除名されたメンバーは担当者から外れる', async () => {
    const o = await t.user('asg-o@example.com');
    const m = await t.user('asg-m@example.com');
    const wid = await makeGroup(o, [m]);
    const n = await o.post(`/api/workspaces/${wid}/nodes`, { kind: 'todo', title: 'やる', assignee_id: m.me.user.id });
    assert.equal(n.body.node.assignee_id, m.me.user.id);
    await o.del(`/api/workspaces/${wid}/members/${m.me.user.id}`);
    const nodes = await o.get(`/api/workspaces/${wid}/nodes`);
    assert.equal(nodes.body.nodes[0].assignee_id, null);
  });
});

describe('招待', () => {
  test('発行・一覧・確認・参加（トークンは発行時のみ）', async () => {
    const o = await t.user('io@example.com', 'オーナー');
    const m = await t.user('im@example.com');
    const wid = await makeGroup(o, [], '招待テスト');
    const inv = await o.post(`/api/workspaces/${wid}/invites`, { expiresInDays: 3, maxUses: 2 });
    assert.equal(inv.status, 201);
    assert.deepEqual(Object.keys(inv.body).sort(), ['expiresAt', 'id', 'maxUses', 'token', 'url']);
    assert.equal(inv.body.url, `${BASE}/#/invite/${inv.body.token}`);
    assert.equal(inv.body.maxUses, 2);
    const days = (Date.parse(inv.body.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 2.9 && days <= 3);
    // DB にはハッシュのみ
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM invites WHERE token_hash = ?').get(inv.body.token).n, 0);

    const list = await o.get(`/api/workspaces/${wid}/invites`);
    assert.equal(list.body.invites.length, 1);
    assert.doesNotMatch(list.text, new RegExp(inv.body.token));
    assert.equal(list.body.invites[0].uses, 0);

    const info = await m.get(`/api/invites/${inv.body.token}`);
    assert.deepEqual(info.body, { workspace: { id: wid, name: '招待テスト' }, inviterName: 'オーナー', alreadyMember: false });
    const acc = await m.post(`/api/invites/${inv.body.token}/accept`);
    assert.equal(acc.status, 200);
    assert.equal(acc.body.workspaceId, wid);
    assert.equal((await m.get(`/api/workspaces/${wid}`)).body.workspace.role, 'member');
    assert.equal((await m.get(`/api/invites/${inv.body.token}`)).body.alreadyMember, true);

    // 二重参加は冪等で uses を消費しない
    const again = await m.post(`/api/invites/${inv.body.token}/accept`);
    assert.equal(again.status, 200);
    assert.equal(again.body.workspaceId, wid);
    assert.equal(t.db.prepare('SELECT uses FROM invites WHERE id = ?').get(inv.body.id).uses, 1);
    assert.equal((await o.get(`/api/workspaces/${wid}`)).body.members.length, 2);

    // member は招待を発行・閲覧できない
    assert.equal((await m.post(`/api/workspaces/${wid}/invites`, {})).status, 403);
    assert.equal((await m.get(`/api/workspaces/${wid}/invites`)).status, 403);
  });

  test('入力検証と既定値', async () => {
    const o = await t.user('iv@example.com');
    const wid = await makeGroup(o);
    for (const b of [{ expiresInDays: 0 }, { expiresInDays: 31 }, { maxUses: 0 }, { maxUses: 101 }, { maxUses: '5' }, { expiresInDays: 1.5 }]) {
      assert.equal((await o.post(`/api/workspaces/${wid}/invites`, b)).status, 400, JSON.stringify(b));
    }
    const d = await o.post(`/api/workspaces/${wid}/invites`, {});
    assert.equal(d.body.maxUses, 10);
    const days = (Date.parse(d.body.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 6.9 && days <= 7);
    // 個人WSには招待できない
    assert.equal((await o.post(`/api/workspaces/${o.personalId}/invites`, {})).status, 400);
  });

  test('上限・期限切れ・取り消し・不正トークンは 404 invite_invalid', async () => {
    const o = await t.user('il@example.com');
    const u1 = await t.user('il1@example.com');
    const u2 = await t.user('il2@example.com');
    const u3 = await t.user('il3@example.com');
    const wid = await makeGroup(o);

    // 上限
    const one = await o.post(`/api/workspaces/${wid}/invites`, { maxUses: 1 });
    assert.equal((await u1.post(`/api/invites/${one.body.token}/accept`)).status, 200);
    const full = await u2.post(`/api/invites/${one.body.token}/accept`);
    assert.equal(full.status, 404);
    assert.equal(full.body.error, 'invite_invalid');
    assert.equal((await u2.get(`/api/invites/${one.body.token}`)).status, 404);
    // 使い切った招待は一覧から消える
    assert.ok(!(await o.get(`/api/workspaces/${wid}/invites`)).body.invites.some((i) => i.id === one.body.id));

    // 期限切れ
    const exp = await o.post(`/api/workspaces/${wid}/invites`, {});
    t.db.prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', exp.body.id);
    assert.equal((await u2.get(`/api/invites/${exp.body.token}`)).body.error, 'invite_invalid');
    assert.equal((await u2.post(`/api/invites/${exp.body.token}/accept`)).status, 404);

    // 取り消し
    const rv = await o.post(`/api/workspaces/${wid}/invites`, {});
    assert.equal((await u1.del(`/api/workspaces/${wid}/invites/${rv.body.id}`)).status, 403);
    assert.equal((await o.del(`/api/workspaces/${wid}/invites/${rv.body.id}`)).status, 200);
    assert.equal((await u3.post(`/api/invites/${rv.body.token}/accept`)).status, 404);
    assert.equal((await o.del(`/api/workspaces/${wid}/invites/nonexistent`)).status, 404);

    // 不正トークン
    assert.equal((await u3.get('/api/invites/not-a-real-token-123')).status, 404);
    assert.equal((await u3.post('/api/invites/x/accept')).status, 404);
    assert.equal((await u3.get(`/api/workspaces/${wid}`)).status, 404);
  });

  test('未ログインで招待は見えない、未登録者は登録後に参加できる', async () => {
    const o = await t.user('ig@example.com');
    const wid = await makeGroup(o);
    const inv = await o.post(`/api/workspaces/${wid}/invites`, {});
    assert.equal((await t.client().get(`/api/invites/${inv.body.token}`)).status, 401);
    const c = t.client();
    await c.login('later@example.com', 'later');
    assert.equal((await c.get(`/api/invites/${inv.body.token}`)).body.error, 'registration_required');
    await c.post('/api/register', { name: 'later', agree: true });
    assert.equal((await c.post(`/api/invites/${inv.body.token}/accept`)).status, 200);
  });
});

describe('退会', () => {
  test('他メンバーのいるグループのオーナーは 409 owner_has_groups', async () => {
    const o = await t.user('del-o@example.com');
    const m = await t.user('del-m@example.com');
    const wid = await makeGroup(o, [m]);
    const r = await o.del('/api/me');
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'owner_has_groups');
    assert.equal((await o.get('/api/me')).status, 200);
    // グループを削除すれば退会できる
    await o.del(`/api/workspaces/${wid}`);
    assert.equal((await o.del('/api/me')).status, 200);
  });

  test('退会で個人WS・自分だけのグループ・セッションが消え、投稿は匿名で残る', async () => {
    const o = await t.user('bye-o@example.com');
    const m = await t.user('bye-m@example.com');
    const wid = await makeGroup(o, [m]);
    const solo = await makeGroup(m);
    const personal = m.personalId;
    await m.post(`/api/workspaces/${personal}/nodes`, { kind: 'issue', title: '個人の問い' });
    const th = await o.post(`/api/workspaces/${wid}/threads`, { title: 'スレ', body: '1' });
    const tid = th.body.thread.id;
    await m.post(`/api/workspaces/${wid}/threads/${tid}/posts`, { body: '退会予定' });
    const assigned = await o.post(`/api/workspaces/${wid}/nodes`, { kind: 'todo', title: 't', assignee_id: m.me.user.id });

    const cookie = m.cookie;
    const r = await m.del('/api/me');
    assert.equal(r.status, 200);
    assert.ok(r.setCookie.some((s) => s.startsWith('sid=;')));
    const stale = t.client();
    stale.cookie = cookie;
    assert.equal((await stale.get('/api/me')).status, 401);

    const uid = m.me.user.id;
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(uid).n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM workspaces WHERE id IN (?, ?)').get(personal, solo).n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM nodes WHERE workspace_id = ?').get(personal).n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM posts WHERE user_id = ?').get(uid).n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(uid).n, 0);

    const thread = await o.get(`/api/workspaces/${wid}/threads/${tid}`);
    assert.equal(thread.body.posts.length, 2);
    assert.equal(thread.body.posts[1].body, '退会予定');
    assert.equal(thread.body.posts[1].mine, false);
    assert.deepEqual((await o.get(`/api/workspaces/${wid}`)).body.members.length, 1);
    const n = (await o.get(`/api/workspaces/${wid}/nodes`)).body.nodes.find((x) => x.id === assigned.body.node.id);
    assert.equal(n.assignee_id, null);
  });
});
