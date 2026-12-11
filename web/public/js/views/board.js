// 掲示板 (2ch-style). Thread list and thread view.
import { h, mount, toast, confirmDialog, fmtDate } from '../dom.js';
import { api } from '../api.js';
import { wsState, prefs } from '../store.js';
import { navigate, isCurrent, routeToken } from '../router.js';
import { renderPostBody } from '../lib/resbody.js';
import { formatResDate } from '../lib/datefmt.js';

const POLL_MS = 10_000;
const MAX_RES = 1000;

const isAdmin = (wid) => {
  const ws = wsState(wid).workspace;
  return !!ws && (ws.role === 'owner' || ws.role === 'admin');
};

function threadFields(t) {
  return {
    id: t.id,
    title: t.title ?? '',
    postCount: Number(t.postCount ?? t.post_count ?? 0),
    bumpedAt: t.bumpedAt ?? t.bumped_at ?? null,
    createdAt: t.createdAt ?? t.created_at ?? null,
    locked: !!Number(t.locked ?? 0) || t.locked === true,
  };
}

function nameField(idp) {
  const name = h('input.b-input', {
    id: `${idp}-name`, type: 'text', maxLength: 32, autocomplete: 'off', value: prefs.get('boardName', ''),
    placeholder: '名無しさん',
  });
  name.addEventListener('change', () => prefs.set('boardName', name.value));
  return name;
}

// ---------------- thread list ----------------
export async function renderBoardList(container, wid) {
  const token = routeToken();
  const ws = wsState(wid).workspace;
  const wrap = h('div.board');
  mount(container, wrap);
  mount(wrap, h('p.b-loading', '読み込み中…'));
  let threads = [];
  try {
    const res = await api.listThreads(wid);
    threads = (res.threads || []).map(threadFields);
  } catch {
    if (isCurrent(token)) mount(wrap, h('p', 'スレッド一覧を読み込めませんでした。'));
    return;
  }
  if (!isCurrent(token)) return;

  const list = threads.length ? h('ol.b-thread-list',
    threads.map((t, i) => h('li',
      h('a.b-thread-link', { href: `#/w/${wid}/board/${t.id}` },
        `${i + 1}: ${t.title} (${t.postCount})`),
      t.locked ? h('span.b-locked', ' [スレスト]') : null,
      t.bumpedAt ? h('span.b-small', ` ${fmtDate(t.bumpedAt)}`) : null)))
    : h('p.b-empty', 'まだスレッドがありません。最初のスレッドを立てましょう。');

  // new thread form
  const title = h('input.b-input.b-input-wide', { id: 'nt-title', type: 'text', maxLength: 100, required: true, autocomplete: 'off' });
  const name = nameField('nt');
  const body = h('textarea.b-textarea', { id: 'nt-body', rows: 5, maxLength: 4000, required: true });
  const submit = h('button.b-btn', { type: 'submit' }, '新規スレッド作成');
  const form = h('form.b-form', { 'aria-labelledby': 'nt-heading' },
    h('h3#nt-heading.b-form-title', '新規スレッド作成'),
    h('div.b-row', h('label', { for: 'nt-title' }, 'タイトル：'), title),
    h('div.b-row', h('label', { for: 'nt-name' }, '名前：'), name),
    h('div.b-row.b-row-top', h('label', { for: 'nt-body' }, '本文：'), body),
    h('div.b-row', submit, h('span.b-small', '名前の後ろに「#キー」でトリップ。')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = title.value.trim();
    const b = body.value;
    if (!t) { toast('タイトルを入力してください。', 'error'); title.focus(); return; }
    if (!b.trim()) { toast('本文を入力してください。', 'error'); body.focus(); return; }
    submit.disabled = true;
    try {
      const data = { title: t, body: b };
      if (name.value.trim()) data.name = name.value.trim();
      prefs.set('boardName', name.value);
      const res = await api.createThread(wid, data);
      const th = (res && (res.thread || res)) || {};
      if (th.id) navigate(`/w/${wid}/board/${th.id}`);
      else navigate(`/w/${wid}/board`);
    } catch { submit.disabled = false; }
  });
  body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });

  mount(wrap,
    h('div.b-header',
      h('h2.b-board-title', `${ws ? ws.name : ''} 掲示板`),
      h('p.b-small', 'このグループのメンバーだけが読み書きできます。書き込みは匿名（IDはスレッドと日付ごとに変わります）。')),
    h('section.b-box', { 'aria-label': 'スレッド一覧' }, list),
    h('section.b-box', form));
}

// ---------------- thread view ----------------
export async function renderThread(container, wid, tid) {
  const token = routeToken();
  const wrap = h('div.board');
  mount(container, wrap);
  mount(wrap, h('p.b-loading', '読み込み中…'));

  let thread = null;
  const posts = new Map(); // no -> post
  let lastNo = 0;
  let timer = null;
  let stopped = false;
  let polling = false;

  try {
    const res = await api.getThread(wid, tid);
    thread = threadFields(res.thread || {});
    for (const p of res.posts || []) addPost(p);
  } catch (e) {
    if (isCurrent(token)) {
      mount(wrap, h('p', 'スレッドを読み込めませんでした。'), h('p', h('a', { href: `#/w/${wid}/board` }, '■掲示板に戻る■')));
    }
    return undefined;
  }
  if (!isCurrent(token)) return undefined;

  function addPost(p) {
    const no = Number(p.no);
    posts.set(no, { ...p, no });
    if (no > lastNo) lastNo = no;
  }

  const list = h('dl.b-posts');
  const statusLine = h('p.b-small.b-status', { role: 'status', 'aria-live': 'polite' });
  const notices = h('div.b-notices');
  const formBox = h('div.b-formbox');
  const lockBtn = isAdmin(wid) ? h('button.b-btn.b-btn-small', { type: 'button', on: { click: toggleLock } }) : null;
  const titleEl = h('h2.b-thread-title');

  function postEl(p) {
    const deleted = !!p.deleted;
    const nameText = deleted ? 'あぼーん' : (p.name || '名無しさん');
    const trip = !deleted && p.trip ? (String(p.trip).startsWith('◆') ? p.trip : `◆${p.trip}`) : '';
    const canDelete = !deleted && (p.mine || isAdmin(wid));
    const dt = h('dt.b-post-head', { id: `r${p.no}` },
      h('span.b-no', String(p.no)), ' ：',
      h('b.b-name', { class: p.sage ? 'b-sage' : '', title: p.sage ? 'sage' : null }, nameText, trip ? h('span.b-trip', ` ${trip}`) : null),
      ' ：',
      h('span.b-date', deleted ? 'あぼーん' : safeDate(p.createdAt ?? p.created_at)),
      !deleted && (p.posterId || p.poster_id) ? h('span.b-id', ` ID:${p.posterId ?? p.poster_id}`) : null,
      p.mine && !deleted ? h('span.b-mine', ' (自分)') : null,
      canDelete ? h('button.b-del', {
        type: 'button', 'aria-label': `${p.no}番を削除`,
        on: { click: () => deletePost(p.no) },
      }, '削除') : null);
    const dd = h('dd.b-post-body', { class: deleted ? 'b-deleted' : '' });
    // The ONLY innerHTML use in the app: renderPostBody escapes everything itself.
    dd.innerHTML = renderPostBody(String(p.body ?? ''));
    return [dt, dd];
  }

  function safeDate(iso) {
    try { return formatResDate(iso); } catch { return String(iso || ''); }
  }

  function drawPosts() {
    while (list.firstChild) list.removeChild(list.firstChild);
    const nos = [...posts.keys()].sort((a, b) => a - b);
    for (const no of nos) for (const el of postEl(posts.get(no))) list.appendChild(el);
  }

  function appendNew(newNos) {
    for (const no of newNos.sort((a, b) => a - b)) {
      const existing = list.querySelector(`#r${no}`);
      if (existing) {
        const dd = existing.nextElementSibling;
        const [dt2, dd2] = postEl(posts.get(no));
        existing.replaceWith(dt2);
        if (dd) dd.replaceWith(dd2);
      } else {
        for (const el of postEl(posts.get(no))) list.appendChild(el);
      }
    }
  }

  const full = () => lastNo >= MAX_RES || thread.postCount >= MAX_RES;

  function drawChrome() {
    titleEl.textContent = thread.title;
    document.title = `${thread.title} — 掲示板 — TOIDO`;
    if (lockBtn) lockBtn.textContent = thread.locked ? 'スレストを解除' : 'スレスト（ロック）';
    while (notices.firstChild) notices.removeChild(notices.firstChild);
    if (full()) {
      notices.appendChild(h('p.b-notice', `このスレッドは${MAX_RES}を超えました。もう書けないので、新しいスレッドを立ててください。`));
    }
    if (thread.locked) notices.appendChild(h('p.b-notice', 'このスレッドはストッパーがかかっています（ロック中）。もう書けません。'));
    drawForm();
  }

  let formState = null;
  function drawForm() {
    const canPost = !full() && !thread.locked;
    if (!canPost) {
      formState = null;
      while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
      formBox.appendChild(h('p.b-small', h('a', { href: `#/w/${wid}/board` }, '■掲示板に戻る■')));
      return;
    }
    if (formState) return; // keep the user's typing intact
    const name = nameField('pf');
    const sage = h('input', { id: 'pf-sage', type: 'checkbox', checked: prefs.get('boardSage', false) });
    sage.addEventListener('change', () => prefs.set('boardSage', sage.checked));
    const body = h('textarea.b-textarea', { id: 'pf-body', rows: 5, maxLength: 4000, required: true });
    const submit = h('button.b-btn', { type: 'submit' }, '書き込む');
    const form = h('form.b-form', { 'aria-label': '書き込みフォーム' },
      h('div.b-row',
        h('label', { for: 'pf-name' }, '名前：'), name,
        h('span.b-sagebox', sage, h('label', { for: 'pf-sage' }, ' sage'))),
      h('div.b-row.b-row-top', h('label.sr-only', { for: 'pf-body' }, '本文'), body),
      h('div.b-row', submit, h('span.b-small', 'Ctrl+Enter でも書き込めます。')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!body.value.trim()) { toast('本文を入力してください。', 'error'); body.focus(); return; }
      submit.disabled = true;
      try {
        const data = { body: body.value, sage: sage.checked };
        if (name.value.trim()) data.name = name.value.trim();
        prefs.set('boardName', name.value);
        const res = await api.createPost(wid, tid, data);
        body.value = '';
        if (res && res.post) {
          const prev = lastNo;
          addPost(res.post);
          thread.postCount = Math.max(thread.postCount, lastNo);
          if (lastNo > prev + 1) await poll(); // fill the gap posted by others
          else appendNew([Number(res.post.no)]);
        } else {
          await poll();
        }
        drawChrome();
        const el = list.querySelector(`#r${lastNo}`);
        if (el) el.scrollIntoView({ block: 'nearest' });
      } catch (err) {
        if (err && (err.code === 'thread_locked' || err.code === 'thread_full')) {
          if (err.code === 'thread_locked') thread.locked = true;
          else thread.postCount = MAX_RES;
          drawChrome();
        }
      } finally {
        submit.disabled = false;
      }
    });
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
    formState = { form };
    while (formBox.firstChild) formBox.removeChild(formBox.firstChild);
    formBox.appendChild(form);
  }

  async function poll() {
    if (polling || stopped) return;
    polling = true;
    try {
      const res = await api.getThread(wid, tid, lastNo, { quiet: true });
      if (stopped) return;
      if (res.thread) {
        const t = threadFields(res.thread);
        const changed = t.locked !== thread.locked || t.title !== thread.title;
        thread = { ...thread, ...t, id: thread.id };
        if (changed) { formState = thread.locked ? null : formState; drawChrome(); }
      }
      const newNos = [];
      for (const p of res.posts || []) {
        if (Number(p.no) > lastNo || !posts.has(Number(p.no))) newNos.push(Number(p.no));
        addPost(p);
      }
      if (newNos.length) {
        appendNew(newNos);
        statusLine.textContent = `新着 ${newNos.length} 件`;
        thread.postCount = Math.max(thread.postCount, lastNo);
        if (full()) drawChrome();
      }
    } catch { /* transient; next tick retries */ } finally {
      polling = false;
    }
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      if (!document.hidden) await poll();
      schedule();
    }, POLL_MS);
  }

  async function deletePost(no) {
    const ok = await confirmDialog({ title: 'レスの削除', message: `${no} 番のレスを削除しますか？（「あぼーん」になります）`, okLabel: '削除する', danger: true });
    if (!ok) return;
    try {
      await api.deletePost(wid, tid, no);
      const p = posts.get(no);
      if (p) {
        posts.set(no, { ...p, deleted: true, body: 'あぼーん' });
        appendNew([no]);
      }
      toast('削除しました。');
    } catch { /* toasted */ }
  }

  async function toggleLock() {
    lockBtn.disabled = true;
    try {
      const res = await api.setThreadLocked(wid, tid, !thread.locked);
      if (res && res.thread) thread = { ...thread, ...threadFields(res.thread) };
      else thread.locked = !thread.locked;
      formState = null;
      drawChrome();
      toast(thread.locked ? 'スレッドをロックしました。' : 'ロックを解除しました。');
    } catch { /* toasted */ } finally { lockBtn.disabled = false; }
  }

  // ---- anchors: hover popup & click-to-scroll ----
  let popup = null;
  let hideTimer = null;
  function hidePopup() {
    clearTimeout(hideTimer);
    if (popup) { popup.remove(); popup = null; }
  }
  function showPopup(a) {
    clearTimeout(hideTimer);
    const from = Number(a.dataset.from);
    const to = Number(a.dataset.to || a.dataset.from) || from;
    if (!from) return;
    const lo = Math.min(from, to);
    const hi = Math.min(Math.max(from, to), lo + 9); // cap at 10 posts
    const dl = h('dl.b-posts');
    let any = false;
    for (let n = lo; n <= hi; n++) {
      const p = posts.get(n);
      if (!p) continue;
      const [dt, dd] = postEl(p);
      dt.removeAttribute('id');
      dt.querySelectorAll('.b-del').forEach((b) => b.remove());
      dl.appendChild(dt);
      dl.appendChild(dd);
      any = true;
    }
    if (!any) dl.appendChild(h('dd', `>>${lo} は見つかりません。`));
    hidePopup();
    popup = h('div.b-popup', { role: 'tooltip' }, dl);
    popup.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    popup.addEventListener('mouseleave', () => { hideTimer = setTimeout(hidePopup, 200); });
    wrap.appendChild(popup);
    const r = a.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const maxLeft = Math.max(0, wrap.clientWidth - popup.offsetWidth - 4);
    popup.style.left = `${Math.min(Math.max(0, r.left - wr.left), maxLeft)}px`;
    // prefer above the anchor; fall back below
    const above = r.top - wr.top - popup.offsetHeight - 4;
    popup.style.top = `${above >= wrap.scrollTop && r.top - popup.offsetHeight > 8 ? above : r.bottom - wr.top + 4}px`;
  }

  wrap.addEventListener('mouseover', (e) => {
    const a = e.target.closest && e.target.closest('a.anchor');
    if (a && wrap.contains(a)) showPopup(a);
  });
  wrap.addEventListener('mouseout', (e) => {
    const a = e.target.closest && e.target.closest('a.anchor');
    if (a) { clearTimeout(hideTimer); hideTimer = setTimeout(hidePopup, 250); }
  });
  wrap.addEventListener('focusin', (e) => {
    if (e.target.matches && e.target.matches('a.anchor')) showPopup(e.target);
  });
  wrap.addEventListener('focusout', (e) => {
    if (e.target.matches && e.target.matches('a.anchor')) { hideTimer = setTimeout(hidePopup, 150); }
  });
  wrap.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a.anchor');
    if (!a) return;
    e.preventDefault(); // href="#rN" must not touch the hash router
    hidePopup();
    const n = Number(a.dataset.from);
    const target = list.querySelector(`#r${n}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('b-flash');
      setTimeout(() => target.classList.remove('b-flash'), 1600);
    } else {
      toast(`>>${n} はこのスレッドにありません。`);
    }
  });
  const onKey = (e) => { if (e.key === 'Escape') hidePopup(); };
  document.addEventListener('keydown', onKey);

  mount(wrap,
    h('nav.b-nav', { 'aria-label': '掲示板ナビゲーション' },
      h('a', { href: `#/w/${wid}/board` }, '■掲示板に戻る■'), ' ',
      h('a', { href: '#', on: { click: (e) => { e.preventDefault(); formBox.scrollIntoView({ block: 'end' }); const b = formBox.querySelector('textarea'); if (b) b.focus(); } } }, '■書き込む■'),
      lockBtn),
    titleEl,
    list,
    statusLine,
    notices,
    h('hr.b-hr'),
    formBox);
  drawPosts();
  drawChrome();
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    hidePopup();
    document.removeEventListener('keydown', onKey);
  };
}
