import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeGroup, startApp } from './helpers.js';
import { jstDate, posterIdFor } from '../server/routes/board.js';

const SECRET = 'test-secret-'.padEnd(40, 'x');
let t;
before(async () => { t = await startApp(); });
after(() => t.close());

/** レスポンス全体に user_id / userId / メールが含まれないこと。 */
function assertNoUserIds(res, users) {
  const s = res.text;
  assert.doesNotMatch(s, /user_?id/i);
  for (const u of users) {
    assert.ok(!s.includes(u.me.user.id), 'ユーザーIDが漏れている');
    assert.ok(!s.includes(u.me.user.email), 'メールが漏れている');
  }
}

async function group(prefix, n = 2) {
  const users = [];
  for (let i = 0; i < n; i++) users.push(await t.user(`${prefix}${i}@example.com`, `${prefix}${i}`));
  const wid = await makeGroup(users[0], users.slice(1));
  return { users, wid, base: `/api/workspaces/${wid}/threads` };
}

describe('掲示板', () => {
  test('個人ワークスペースには掲示板がない（404）', async () => {
    const u = await t.user('b-personal@example.com');
    const base = `/api/workspaces/${u.personalId}/threads`;
    assert.equal((await u.get(base)).status, 404);
    assert.equal((await u.post(base, { title: 't', body: 'b' })).status, 404);
  });

  test('スレ立て（>>1 同時作成）と一覧・取得、user_id を返さない', async () => {
    const { users: [a, b], base } = await group('bt');
    const th = await a.post(base, { title: '雑談スレ', body: 'よろしく\n2行目' });
    assert.equal(th.status, 201);
    assert.equal(th.body.thread.title, '雑談スレ');
    assert.equal(th.body.thread.postCount, 1);
    assert.equal(th.body.thread.locked, false);
    assertNoUserIds(th, [a, b]);
    const tid = th.body.thread.id;

    await b.post(`${base}/${tid}/posts`, { body: 'こんにちは' });
    const list = await b.get(base);
    assert.deepEqual(Object.keys(list.body.threads[0]).sort(), ['bumpedAt', 'createdAt', 'id', 'locked', 'postCount', 'title']);
    assertNoUserIds(list, [a, b]);

    const got = await b.get(`${base}/${tid}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.thread.postCount, 2);
    assert.deepEqual(got.body.posts.map((p) => p.no), [1, 2]);
    const p1 = got.body.posts[0];
    assert.deepEqual(Object.keys(p1).sort(), ['body', 'createdAt', 'deleted', 'mine', 'name', 'no', 'posterId', 'sage', 'trip']);
    assert.equal(p1.name, '名無しさん');
    assert.equal(p1.trip, null);
    assert.equal(p1.body, 'よろしく\n2行目');
    assert.equal(p1.mine, false);
    assert.equal(got.body.posts[1].mine, true);
    assertNoUserIds(got, [a, b]);

    // ?after=N
    const after1 = await b.get(`${base}/${tid}?after=1`);
    assert.deepEqual(after1.body.posts.map((p) => p.no), [2]);
    assert.equal((await b.get(`${base}/${tid}?after=2`)).body.posts.length, 0);
    assert.equal((await b.get(`${base}/${tid}?after=-1`)).status, 400);
    assert.equal((await b.get(`${base}/${tid}?after=abc`)).status, 400);

    // 検証
    assert.equal((await a.post(base, { title: '', body: 'x' })).status, 400);
    assert.equal((await a.post(base, { title: 'x'.repeat(101), body: 'x' })).status, 400);
    assert.equal((await a.post(base, { title: 't', body: '' })).status, 400);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: 'x'.repeat(4001) })).status, 400);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: '   ' })).status, 400);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: 'x', name: 'n'.repeat(33) })).status, 400);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: 'x'.repeat(4000) })).status, 201);
    assert.equal((await a.get(`${base}/nonexistent`)).status, 404);
  });

  test('連番、sage は上げない、通常レスは上げる', async () => {
    const { users: [a], base } = await group('bs', 1);
    const t1 = (await a.post(base, { title: '古いスレ', body: '1' })).body.thread;
    await new Promise((r) => setTimeout(r, 5));
    const t2 = (await a.post(base, { title: '新しいスレ', body: '1' })).body.thread;
    let list = (await a.get(base)).body.threads;
    assert.deepEqual(list.map((x) => x.id), [t2.id, t1.id]);

    await new Promise((r) => setTimeout(r, 5));
    const sage = await a.post(`${base}/${t1.id}/posts`, { body: 'さげ', sage: true });
    assert.equal(sage.body.post.no, 2);
    assert.equal(sage.body.post.sage, true);
    list = (await a.get(base)).body.threads;
    assert.deepEqual(list.map((x) => x.id), [t2.id, t1.id]);
    assert.equal(list[1].postCount, 2);

    await new Promise((r) => setTimeout(r, 5));
    const age = await a.post(`${base}/${t1.id}/posts`, { body: 'あげ' });
    assert.equal(age.body.post.no, 3);
    list = (await a.get(base)).body.threads;
    assert.deepEqual(list.map((x) => x.id), [t1.id, t2.id]);
  });

  test('1000 に達したら 409 thread_full', async () => {
    const { users: [a], base } = await group('bf', 1);
    const tid = (await a.post(base, { title: '埋め', body: '1' })).body.thread.id;
    // 2〜998 を直接投入
    const ins = t.db.prepare(`INSERT INTO posts (thread_id, no, user_id, name, trip, poster_id, body, sage, created_at)
                              VALUES (?, ?, NULL, '名無しさん', NULL, 'x', 'うめ', 1, ?)`);
    const now = new Date().toISOString();
    for (let no = 2; no <= 998; no++) ins.run(tid, no, now);
    t.db.prepare('UPDATE threads SET post_count = 998 WHERE id = ?').run(tid);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: '999' })).body.post.no, 999);
    assert.equal((await a.post(`${base}/${tid}/posts`, { body: '1000' })).body.post.no, 1000);
    const full = await a.post(`${base}/${tid}/posts`, { body: '1001' });
    assert.equal(full.status, 409);
    assert.equal(full.body.error, 'thread_full');
    assert.equal((await a.get(`${base}/${tid}?after=999`)).body.posts.length, 1);
  });

  test('スレスト（ロック）は owner/admin のみ、ロック中は 409 thread_locked', async () => {
    const { users: [o, m], base } = await group('bl');
    const tid = (await m.post(base, { title: 'ロック', body: '1' })).body.thread.id;
    assert.equal((await m.patch(`${base}/${tid}`, { locked: true })).status, 403);
    const lock = await o.patch(`${base}/${tid}`, { locked: true });
    assert.equal(lock.status, 200);
    assert.equal(lock.body.thread.locked, true);
    const r = await m.post(`${base}/${tid}/posts`, { body: 'x' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'thread_locked');
    assert.equal((await o.patch(`${base}/${tid}`, { locked: 'yes' })).status, 400);
    await o.patch(`${base}/${tid}`, { locked: false });
    assert.equal((await m.post(`${base}/${tid}/posts`, { body: 'x' })).status, 201);
  });

  test('論理削除は「あぼーん」、本人または owner/admin のみ', async () => {
    const { users: [o, m, m2], base } = await group('bd', 3);
    const tid = (await o.post(base, { title: '削除', body: '1' })).body.thread.id;
    await m.post(`${base}/${tid}/posts`, { body: '消すレス', name: '名前#key' });
    await m.post(`${base}/${tid}/posts`, { body: '管理者に消される' });
    assert.equal((await m2.del(`${base}/${tid}/posts/2`)).status, 403);
    const del = await m.del(`${base}/${tid}/posts/2`);
    assert.equal(del.status, 200);
    assert.equal((await o.del(`${base}/${tid}/posts/3`)).status, 200);
    assert.equal((await o.del(`${base}/${tid}/posts/3`)).status, 200); // 冪等
    assert.equal((await o.del(`${base}/${tid}/posts/99`)).status, 404);
    const got = await m2.get(`${base}/${tid}`);
    for (const p of got.body.posts.slice(1)) {
      assert.equal(p.deleted, true);
      assert.equal(p.body, 'あぼーん');
      assert.equal(p.name, 'あぼーん');
      assert.equal(p.trip, null);
    }
    assert.ok(!got.text.includes('消すレス'));
    assert.equal(got.body.posts[0].deleted, false);
    assert.equal(got.body.thread.postCount, 3); // 番号は詰めない
  });

  test('投稿者ID: スレ・日付内で安定、スレが違えば変わる、人が違えば変わる', async () => {
    const { users: [a, b], base } = await group('bi');
    const t1 = (await a.post(base, { title: 'スレ1', body: 'a1' })).body.thread.id;
    const t2 = (await a.post(base, { title: 'スレ2', body: 'a1' })).body.thread.id;
    await a.post(`${base}/${t1}/posts`, { body: 'a2' });
    await b.post(`${base}/${t1}/posts`, { body: 'b1' });
    const p1 = (await a.get(`${base}/${t1}`)).body.posts;
    const p2 = (await a.get(`${base}/${t2}`)).body.posts;
    assert.equal(p1[0].posterId.length, 8);
    assert.equal(p1[0].posterId, p1[1].posterId);
    assert.notEqual(p1[0].posterId, p1[2].posterId);
    assert.notEqual(p1[0].posterId, p2[0].posterId);
    // 仕様どおりの計算式（HMAC(SESSION_SECRET, user_id + thread_id + JST日付) の base64 先頭8字）
    const expected = crypto.createHmac('sha256', SECRET).update(`${a.me.user.id}${t1}${jstDate()}`).digest('base64').slice(0, 8);
    assert.equal(p1[0].posterId, expected);
    // 日付が変われば変わる
    const tomorrow = Date.now() + 86400000;
    assert.notEqual(posterIdFor(SECRET, a.me.user.id, t1, tomorrow), expected);
  });

  test('JST 日付の境界', () => {
    assert.equal(jstDate(Date.parse('2026-12-10T14:59:59Z')), '2026-12-10');
    assert.equal(jstDate(Date.parse('2026-12-10T15:00:00Z')), '2026-12-11');
  });

  test('トリップ: 名前#キー → ◆10字、キーは保存しない、◆の偽装を防ぐ', async () => {
    const { users: [a, b], base } = await group('bp');
    const tid = (await a.post(base, { title: 'トリップ', body: '1', name: '太郎#ひみつ' })).body.thread.id;
    await b.post(`${base}/${tid}/posts`, { body: '2', name: '花子#ひみつ' });
    await b.post(`${base}/${tid}/posts`, { body: '3', name: '#別キー' });
    await b.post(`${base}/${tid}/posts`, { body: '4', name: '偽◆abcdefghij' });
    await b.post(`${base}/${tid}/posts`, { body: '5', name: '  ' });
    const posts = (await b.get(`${base}/${tid}`)).body.posts;
    const expected = `◆${crypto.createHmac('sha256', SECRET).update('ひみつ').digest('base64').slice(0, 10)}`;
    assert.equal(posts[0].name, '太郎');
    assert.equal(posts[0].trip, expected);
    assert.equal(posts[1].trip, expected); // 同じキーなら同じトリップ
    assert.equal(posts[1].name, '花子');
    assert.equal(posts[2].name, '名無しさん');
    assert.notEqual(posts[2].trip, expected);
    assert.match(posts[2].trip, /^◆.{10}$/);
    assert.equal(posts[3].name, '偽◇abcdefghij');
    assert.equal(posts[3].trip, null);
    assert.equal(posts[4].name, '名無しさん');
    const raw = JSON.stringify(t.db.prepare('SELECT * FROM posts WHERE thread_id = ?').all(tid));
    assert.ok(!raw.includes('ひみつ'));
    assert.ok(!raw.includes('別キー'));
  });

  test('user_id はどの掲示板レスポンスにも含まれない', async () => {
    const { users: [o, m], base } = await group('bu');
    const users = [o, m];
    const th = await m.post(base, { title: 'x', body: 'y' });
    const tid = th.body.thread.id;
    const responses = [
      th,
      await m.post(`${base}/${tid}/posts`, { body: 'z', name: 'n#k' }),
      await o.get(base),
      await o.get(`${base}/${tid}`),
      await m.get(`${base}/${tid}?after=0`),
      await o.patch(`${base}/${tid}`, { locked: false }),
      await m.del(`${base}/${tid}/posts/2`),
    ];
    for (const r of responses) {
      assert.ok(r.status < 300, `${r.status} ${r.text}`);
      assertNoUserIds(r, users);
    }
  });
});

describe('掲示板の連投制限', () => {
  test('ユーザーごと 3秒に1回（429）', async () => {
    const t2 = await startApp({ limits: { boardIntervalMs: 3000 } });
    try {
      const a = await t2.user('rl-a@example.com');
      const b = await t2.user('rl-b@example.com');
      const wid = await makeGroup(a, [b]);
      const base = `/api/workspaces/${wid}/threads`;
      const tid = (await a.post(base, { title: 't', body: '1' })).body.thread.id;
      const r = await a.post(`${base}/${tid}/posts`, { body: '連投' });
      assert.equal(r.status, 429);
      assert.equal(r.body.error, 'rate_limited');
      // 他のユーザーは書ける
      assert.equal((await b.post(`${base}/${tid}/posts`, { body: 'OK' })).status, 201);
      // 検証エラーは制限を消費しない
      assert.equal((await b.post(`${base}/${tid}/posts`, { body: '' })).status, 400);
    } finally { await t2.close(); }
  });
});
