import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeGroup, startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(() => t.close());

async function setup(email) {
  const u = await t.user(email);
  const wid = u.personalId;
  const base = `/api/workspaces/${wid}/nodes`;
  const add = async (kind, title, extra = {}) => {
    const r = await u.post(base, { kind, title, ...extra });
    if (r.status !== 201) throw new Error(`create ${kind} failed: ${r.status} ${r.text}`);
    return r.body.node;
  };
  const patch = (id, b) => u.patch(`${base}/${id}`, b);
  return { u, wid, base, add, patch };
}

describe('ツリー規則', () => {
  test('作成と取得（フラット）', async () => {
    const { u, base, add } = await setup('n1@example.com');
    const issue = await add('issue', '問い', { note: 'メモ\n2行目', due_date: '2026-12-31' });
    assert.equal(issue.kind, 'issue');
    assert.equal(issue.status, 'open');
    assert.equal(issue.note, 'メモ\n2行目');
    assert.equal(issue.due_date, '2026-12-31');
    assert.equal(issue.parent_id, null);
    assert.equal(issue.completed_at, null);
    await add('task', 'タスク', { parent_id: issue.id });
    const r = await u.get(base);
    assert.equal(r.body.nodes.length, 2);
  });

  test('入力検証', async () => {
    const { u, base } = await setup('n2@example.com');
    const bad = [
      { kind: 'nope', title: 'x' }, { kind: 'issue', title: '' }, { kind: 'issue', title: 'x'.repeat(201) },
      { kind: 'issue', title: 'x', note: 'x'.repeat(5001) }, { kind: 'issue', title: 'x', due_date: '2026-13-01' },
      { kind: 'issue', title: 'x', start_date: '2026/01/01' }, { kind: 'issue', title: 'x', end_date: '2026-02-30' },
      { kind: 'issue', title: 42 }, { kind: 'issue', title: 'a\nb' },
    ];
    for (const b of bad) assert.equal((await u.post(base, b)).status, 400, JSON.stringify(b));
    assert.equal((await u.post(base, { kind: 'issue', title: 'x'.repeat(200), note: 'x'.repeat(5000) })).status, 201);
  });

  test('層の順位: 親 < 子、issue の入れ子は可', async () => {
    const { add, base, u } = await setup('n3@example.com');
    const issue = await add('issue', 'I');
    const sub = await add('issue', 'サブ論点', { parent_id: issue.id });
    const task = await add('task', 'T', { parent_id: sub.id });
    const sched = await add('schedule', 'S', { parent_id: task.id });
    await add('todo', 'D', { parent_id: sched.id });
    await add('todo', 'D2', { parent_id: issue.id }); // 層を飛ばすのは可
    const todo = await add('todo', 'D3');
    const cases = [
      ['task', task.id], ['issue', task.id], ['task', sched.id], ['todo', todo.id], ['issue', todo.id], ['schedule', todo.id],
    ];
    for (const [kind, parent] of cases) {
      const r = await u.post(base, { kind, title: 'x', parent_id: parent });
      assert.equal(r.status, 400, `${kind} under ${parent}`);
      assert.equal(r.body.error, 'invalid_parent');
    }
    // 存在しない親
    assert.equal((await u.post(base, { kind: 'todo', title: 'x', parent_id: 'missing' })).body.error, 'invalid_parent');
    // どの層もルートに置ける
    for (const k of ['issue', 'task', 'schedule', 'todo', 'inbox']) await add(k, `root-${k}`);
  });

  test('inbox は常にルート・子を持てない、PATCH で各層へ変換', async () => {
    const { add, patch, u, base } = await setup('n4@example.com');
    const issue = await add('issue', 'I');
    const inbox = await add('inbox', '思いつき');
    assert.equal((await u.post(base, { kind: 'inbox', title: 'x', parent_id: issue.id })).body.error, 'invalid_parent');
    assert.equal((await u.post(base, { kind: 'todo', title: 'x', parent_id: inbox.id })).body.error, 'invalid_parent');
    // kind を変えずに親だけ付けるのは不可
    assert.equal((await patch(inbox.id, { parent_id: issue.id })).body.error, 'invalid_parent');
    // 変換
    const conv = await patch(inbox.id, { kind: 'task', parent_id: issue.id });
    assert.equal(conv.status, 200);
    assert.equal(conv.body.node.kind, 'task');
    assert.equal(conv.body.node.parent_id, issue.id);
    // 子を持つノードは inbox に戻せない
    await add('todo', 'child', { parent_id: inbox.id });
    assert.equal((await patch(inbox.id, { kind: 'inbox', parent_id: null })).body.error, 'invalid_parent');
    // 親のある issue を inbox にするには親を外す必要がある
    const lone = await add('task', 'lone', { parent_id: issue.id });
    assert.equal((await patch(lone.id, { kind: 'inbox' })).body.error, 'invalid_parent');
    assert.equal((await patch(lone.id, { kind: 'inbox', parent_id: null })).status, 200);
  });

  test('kind 変更で子と層が合わなければ拒否', async () => {
    const { add, patch } = await setup('n5@example.com');
    const task = await add('task', 'T');
    await add('schedule', 'S', { parent_id: task.id });
    const r = await patch(task.id, { kind: 'todo' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_parent');
    assert.equal((await patch(task.id, { kind: 'issue' })).status, 200);
  });

  test('循環は拒否', async () => {
    const { add, patch } = await setup('n6@example.com');
    const a = await add('issue', 'A');
    const b = await add('issue', 'B', { parent_id: a.id });
    const c = await add('issue', 'C', { parent_id: b.id });
    assert.equal((await patch(a.id, { parent_id: c.id })).body.error, 'invalid_parent');
    assert.equal((await patch(a.id, { parent_id: a.id })).body.error, 'invalid_parent');
    assert.equal((await patch(b.id, { parent_id: c.id })).body.error, 'invalid_parent');
    // 浮遊させて再接続はOK
    assert.equal((await patch(c.id, { parent_id: null })).body.node.parent_id, null);
    assert.equal((await patch(a.id, { parent_id: c.id })).body.node.parent_id, c.id);
  });

  test('別ワークスペースの親は拒否', async () => {
    const { u, add, base, patch } = await setup('n7@example.com');
    const gid = await makeGroup(u);
    const foreign = (await u.post(`/api/workspaces/${gid}/nodes`, { kind: 'issue', title: 'G' })).body.node;
    const r = await u.post(base, { kind: 'task', title: 'x', parent_id: foreign.id });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_parent');
    const mine = await add('task', 'mine');
    assert.equal((await patch(mine.id, { parent_id: foreign.id })).body.error, 'invalid_parent');
    // 他WSのノードをこのWSのパスで操作することもできない
    assert.equal((await u.patch(`${base}/${foreign.id}`, { title: 'x' })).status, 404);
    assert.equal((await u.del(`${base}/${foreign.id}`)).status, 404);
  });

  test('status: done で completed_at、open で NULL、dropped は戻せる', async () => {
    const { add, patch } = await setup('n8@example.com');
    const n = await add('todo', 'やる');
    const done = await patch(n.id, { status: 'done' });
    assert.ok(done.body.node.completed_at);
    assert.ok(!Number.isNaN(Date.parse(done.body.node.completed_at)));
    const reopen = await patch(n.id, { status: 'open' });
    assert.equal(reopen.body.node.completed_at, null);
    const dropped = await patch(n.id, { status: 'dropped' });
    assert.equal(dropped.body.node.status, 'dropped');
    assert.equal(dropped.body.node.completed_at, null);
    assert.equal((await patch(n.id, { status: 'open' })).body.node.status, 'open');
    assert.equal((await patch(n.id, { status: 'finished' })).status, 400);
  });

  test('focus: issue のみ・WSあたり最大2件', async () => {
    const { add, patch } = await setup('n9@example.com');
    const [a, b, c] = [await add('issue', 'A'), await add('issue', 'B'), await add('issue', 'C')];
    const task = await add('task', 'T');
    assert.equal((await patch(a.id, { focus: true })).body.node.focus, 1);
    assert.equal((await patch(b.id, { focus: 1 })).body.node.focus, 1);
    const over = await patch(c.id, { focus: true });
    assert.equal(over.status, 400);
    assert.equal(over.body.error, 'focus_limit');
    assert.equal((await patch(a.id, { focus: true })).status, 200); // 既にフォーカスなら再設定OK
    assert.equal((await patch(task.id, { focus: true })).status, 400);
    assert.equal((await patch(a.id, { focus: false })).body.node.focus, 0);
    assert.equal((await patch(c.id, { focus: true })).body.node.focus, 1);
    // issue 以外に変えるとフォーカスは外れる
    assert.equal((await patch(c.id, { kind: 'task' })).body.node.focus, 0);
  });

  test('sort・付け替え時は末尾へ、部分更新', async () => {
    const { add, patch } = await setup('n10@example.com');
    const p = await add('issue', 'P');
    const x = await add('task', 'X', { parent_id: p.id });
    const y = await add('task', 'Y', { parent_id: p.id });
    assert.ok(y.sort > x.sort);
    const r = await patch(y.id, { sort: x.sort - 0.5, title: '新Y', note: 'n' });
    assert.equal(r.body.node.sort, x.sort - 0.5);
    assert.equal(r.body.node.title, '新Y');
    assert.equal(r.body.node.kind, 'task');
    assert.equal((await patch(y.id, { sort: 'a' })).status, 400);
    assert.equal((await patch(y.id, { due_date: null })).body.node.due_date, null);
  });

  test('配下ごと削除', async () => {
    const { u, add, base } = await setup('n11@example.com');
    const a = await add('issue', 'A');
    const b = await add('task', 'B', { parent_id: a.id });
    await add('todo', 'C', { parent_id: b.id });
    const keep = await add('todo', 'keep');
    assert.equal((await u.del(`${base}/${a.id}`)).status, 200);
    const left = (await u.get(base)).body.nodes;
    assert.deepEqual(left.map((n) => n.id), [keep.id]);
    assert.equal((await u.del(`${base}/${a.id}`)).status, 404);
  });

  test('assignee: グループのメンバーのみ、個人版は無視', async () => {
    const { u, add } = await setup('n12@example.com');
    const other = await t.user('n12-other@example.com');
    const outsider = await t.user('n12-out@example.com');
    const gid = await makeGroup(u, [other]);
    const gbase = `/api/workspaces/${gid}/nodes`;
    const ok = await u.post(gbase, { kind: 'todo', title: 'x', assignee_id: other.me.user.id });
    assert.equal(ok.body.node.assignee_id, other.me.user.id);
    const bad = await u.post(gbase, { kind: 'todo', title: 'x', assignee_id: outsider.me.user.id });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'invalid_assignee');
    // 個人版では無視される
    const p = await add('todo', 'p', { assignee_id: other.me.user.id });
    assert.equal(p.assignee_id, null);
    // メンバーもグループのノードを編集できる
    assert.equal((await other.patch(`${gbase}/${ok.body.node.id}`, { status: 'done' })).status, 200);
  });
});
