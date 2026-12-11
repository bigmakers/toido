// Shared node UI: kind badge, mutations, detail dialog, "問いは？" parent picker.
import { h, openDialog, confirmDialog, toast, fmtDay } from '../dom.js';
import { api } from '../api.js';
import { wsState, putNode, removeNodeTree } from '../store.js';
import {
  KINDS, KIND_LABEL, KIND_SHORT, validParents, ancestors, subtreeIds, canParent,
} from '../tree.js';

export function kindBadge(kind, { short = true } = {}) {
  return h('span.kind', { class: `kind-${kind}`, title: KIND_LABEL[kind] || kind }, short ? KIND_SHORT[kind] : KIND_LABEL[kind]);
}

export function memberName(wid, uid) {
  if (!uid) return '';
  const m = wsState(wid).members.find((x) => x.id === uid);
  return m ? m.name : '';
}

export function breadcrumb(wid, node, { emptyText = '問いなし（浮遊）' } = {}) {
  const nodes = wsState(wid).nodes;
  const anc = ancestors(nodes, node);
  if (!anc.length) return h('span.crumbs.crumbs-empty', emptyText);
  const parts = [];
  anc.forEach((a, i) => {
    if (i) parts.push(h('span.crumb-sep', { 'aria-hidden': 'true' }, '›'));
    parts.push(h('span.crumb', { class: `crumb-${a.kind}` }, a.title));
  });
  return h('span.crumbs', { 'aria-label': `問い: ${anc.map((a) => a.title).join(' › ')}` }, parts);
}

export function metaChips(wid, n) {
  const chips = [];
  if (n.focus) chips.push(h('span.chip.chip-focus', { title: '今週のフォーカス' }, '★ フォーカス'));
  if (n.due_date) chips.push(h('span.chip.chip-due', { title: `期限 ${n.due_date}` }, `期限 ${fmtDay(n.due_date)}`));
  if (n.start_date || n.end_date) {
    chips.push(h('span.chip', { title: '期間' }, `${n.start_date ? fmtDay(n.start_date) : ''}〜${n.end_date ? fmtDay(n.end_date) : ''}`));
  }
  const ws = wsState(wid).workspace;
  if (ws && ws.kind === 'group' && n.assignee_id) {
    const name = memberName(wid, n.assignee_id);
    if (name) chips.push(h('span.chip.chip-person', { title: '担当者' }, `@${name}`));
  }
  if (n.note) chips.push(h('span.chip.chip-note', { title: 'メモあり', 'aria-label': 'メモあり' }, '✎'));
  return chips;
}

// ---- mutations (state is always updated from the server response) ----
export async function patchNode(wid, id, data) {
  const res = await api.updateNode(wid, id, data);
  if (res && res.node) return putNode(wid, res.node);
  return null;
}

export async function createNode(wid, data) {
  const res = await api.createNode(wid, data);
  if (res && res.node) return putNode(wid, res.node);
  return null;
}

export async function toggleDone(wid, n) {
  try { await patchNode(wid, n.id, { status: n.status === 'done' ? 'open' : 'done' }); return true; } catch { return false; }
}

export async function dropNode(wid, n) {
  try {
    await patchNode(wid, n.id, { status: 'dropped' });
    toast(`「${n.title}」を手放しました。完了／レビューのログから戻せます。`);
    return true;
  } catch { return false; }
}

export async function restoreNode(wid, n) {
  try { await patchNode(wid, n.id, { status: 'open' }); toast(`「${n.title}」を戻しました。`); return true; } catch { return false; }
}

export async function deleteNodeConfirm(wid, n) {
  const count = subtreeIds(wsState(wid).nodes, n.id).size - 1;
  const ok = await confirmDialog({
    title: '削除の確認',
    message: count > 0
      ? `「${n.title}」と、その下の ${count} 件をすべて削除します。元に戻せません。`
      : `「${n.title}」を削除します。元に戻せません。`,
    okLabel: '削除する',
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.deleteNode(wid, n.id);
    removeNodeTree(wid, n.id);
    toast('削除しました。');
    return true;
  } catch { return false; }
}

// ---- detail dialog ----
export function openDetail(wid, nodeId, { onChange } = {}) {
  const s = wsState(wid);
  const n = s.nodes.get(nodeId);
  if (!n) return;
  const isGroup = s.workspace && s.workspace.kind === 'group';
  const uid = (x) => `d-${x}`;

  const title = h('input.input', { id: uid('title'), type: 'text', value: n.title, maxLength: 200, required: true });
  const note = h('textarea.input.textarea', { id: uid('note'), maxLength: 5000, rows: 6, placeholder: '背景、考えたこと、リンクなど' });
  note.value = n.note || '';
  const dateInput = (key, label) => {
    const inp = h('input.input', { id: uid(key), type: 'date', value: n[key] || '' });
    return [inp, h('div.field', h('label.label', { for: uid(key) }, label), inp)];
  };
  const [start, startF] = dateInput('start_date', '開始日');
  const [end, endF] = dateInput('end_date', '終了日');
  const [due, dueF] = dateInput('due_date', '期限');
  let assignee = null;
  if (isGroup) {
    assignee = h('select.select', { id: uid('assignee') },
      h('option', { value: '' }, '（未設定）'),
      s.members.map((m) => h('option', { value: m.id }, m.name)));
    assignee.value = n.assignee_id || '';
  }

  const anc = ancestors(s.nodes, n);
  const save = h('button.btn.btn-primary', { type: 'submit' }, '保存');
  const form = h('form.stack.detail-form', { novalidate: true },
    h('div.detail-kind', kindBadge(n.kind, { short: false }),
      n.status === 'done' ? h('span.chip.chip-done', '完了') : null,
      n.status === 'dropped' ? h('span.chip', '手放し中') : null),
    h('p.detail-crumbs', anc.length ? breadcrumb(wid, n) : h('span.crumbs.crumbs-empty', '問いなし（浮遊）')),
    h('div.field', h('label.label', { for: uid('title') }, 'タイトル'), title),
    h('div.field', h('label.label', { for: uid('note') }, 'メモ'), note),
    h('div.grid-3', startF, endF, dueF),
    isGroup ? h('div.field', h('label.label', { for: uid('assignee') }, '担当者'), assignee) : null,
    h('div.dlg-actions.detail-actions',
      h('div.detail-danger',
        n.status !== 'dropped' ? h('button.btn.btn-ghost.btn-sm', { type: 'button', on: { click: async () => { if (await dropNode(wid, n)) { dlg.close(); onChange && onChange(); } } } }, '手放す') : null,
        h('button.btn.btn-ghost.btn-sm.text-danger', { type: 'button', on: { click: async () => { if (await deleteNodeConfirm(wid, n)) { dlg.close(); onChange && onChange(); } } } }, '削除')),
      h('button.btn.btn-ghost', { type: 'button', on: { click: () => dlg.close() } }, 'キャンセル'),
      save),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = title.value.trim();
    if (!t) { toast('タイトルを入力してください。', 'error'); title.focus(); return; }
    const data = {};
    if (t !== n.title) data.title = t;
    if (note.value !== (n.note || '')) data.note = note.value;
    for (const [key, inp] of [['start_date', start], ['end_date', end], ['due_date', due]]) {
      const v = inp.value || null;
      if (v !== (n[key] || null)) data[key] = v;
    }
    if (assignee) {
      const v = assignee.value || null;
      if (v !== (n.assignee_id || null)) data.assignee_id = v;
    }
    if (!Object.keys(data).length) { dlg.close(); return; }
    save.disabled = true;
    try {
      await patchNode(wid, n.id, data);
      toast('保存しました。');
      dlg.close();
      onChange && onChange();
    } catch { save.disabled = false; }
  });
  const dlg = openDialog({ title: '詳細', body: form, className: 'dlg-drawer' });
  title.focus();
}

// ---- "問いは？" picker ----
/**
 * Re-parent an existing node, or convert an Inbox item (choose kind + parent).
 * Only parents valid under the rank rules are offered; the node's own subtree is excluded.
 */
export function openParentPicker(wid, nodeId, { onChange } = {}) {
  const s = wsState(wid);
  const n = s.nodes.get(nodeId);
  if (!n) return;
  const isInbox = n.kind === 'inbox';
  let kind = isInbox ? 'todo' : n.kind;
  let filter = '';

  const list = h('ul.picker-list', { role: 'list' });
  const search = h('input.input', { id: 'pk-search', type: 'search', placeholder: 'しぼりこみ', autocomplete: 'off' });
  const kindSel = isInbox ? h('select.select', { id: 'pk-kind' },
    KINDS.map((k) => h('option', { value: k }, KIND_LABEL[k]))) : null;
  if (kindSel) kindSel.value = kind;

  const choose = async (parentId) => {
    const data = { parent_id: parentId };
    if (isInbox) data.kind = kind;
    try {
      await patchNode(wid, n.id, data);
      const p = parentId ? s.nodes.get(parentId) : null;
      toast(isInbox
        ? `${KIND_LABEL[kind]}に変換しました${p ? `（${p.title} の下）` : ''}。`
        : p ? `「${p.title}」につなげました。` : '問いから外しました（浮遊）。');
      dlg.close();
      onChange && onChange();
    } catch { /* toasted (e.g. invalid_parent) */ }
  };

  const draw = () => {
    while (list.firstChild) list.removeChild(list.firstChild);
    const cands = validParents(s.nodes, kind, isInbox ? null : n).filter((p) => p.id !== n.id);
    const f = filter.toLowerCase();
    // "no parent" option
    const rootCurrent = !isInbox && !n.parent_id;
    list.appendChild(h('li', h('button.picker-item.picker-root', {
      type: 'button', disabled: rootCurrent, 'aria-current': rootCurrent ? 'true' : null,
      on: { click: () => choose(null) },
    }, h('span.picker-title', isInbox ? 'どこにもつなげない（浮遊）' : '問いから外す（浮遊にする）'),
    rootCurrent ? h('span.chip', '現在') : null)));
    let shown = 0;
    for (const p of cands) {
      const anc = ancestors(s.nodes, p);
      const path = anc.map((a) => a.title).join(' › ');
      if (f && !(`${path} ${p.title}`.toLowerCase().includes(f))) continue;
      const isCur = !isInbox && n.parent_id === p.id;
      list.appendChild(h('li', h('button.picker-item', {
        type: 'button', disabled: isCur, 'aria-current': isCur ? 'true' : null,
        on: { click: () => choose(p.id) },
      },
      kindBadge(p.kind),
      h('span.picker-text',
        path ? h('span.picker-path', path) : null,
        h('span.picker-title', p.title, p.status === 'done' ? '（完了）' : '')),
      isCur ? h('span.chip', '現在') : null)));
      shown++;
    }
    if (!shown) {
      list.appendChild(h('li.picker-empty.muted', cands.length
        ? '一致するものがありません。'
        : `${KIND_LABEL[kind]}をつなげられる親がまだありません。先に${kind === 'issue' || kind === 'task' ? '論点' : '論点やタスク'}を作りましょう。`));
    }
  };

  search.addEventListener('input', () => { filter = search.value.trim(); draw(); });
  if (kindSel) kindSel.addEventListener('change', () => { kind = kindSel.value; draw(); });

  const allowedNote = (k) => {
    const parents = KINDS.filter((pk) => canParent(pk, k)).map((pk) => KIND_LABEL[pk]);
    return parents.length ? `${KIND_LABEL[k]}は ${parents.join('・')} の下につなげられます。` : '';
  };
  const note = h('p.muted.small', allowedNote(kind));
  if (kindSel) kindSel.addEventListener('change', () => { note.textContent = allowedNote(kind); });

  const body = h('div.stack.picker',
    h('p.picker-target', kindBadge(n.kind), ' ', h('strong', n.title)),
    kindSel ? h('div.field', h('label.label', { for: 'pk-kind' }, 'どの層にしますか？'), kindSel) : null,
    note,
    h('div.field', h('label.label', { for: 'pk-search' }, isInbox ? 'どの問いにつなげますか？' : '接続先'), search),
    list);
  draw();
  const dlg = openDialog({ title: '問いは？', body, className: 'dlg-picker' });
  (kindSel || search).focus();
}
