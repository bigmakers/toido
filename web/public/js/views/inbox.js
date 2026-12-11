// Inbox tab: one-line capture and conversion via 問いは？
import { h, mount, fmtDate } from '../dom.js';
import { wsState } from '../store.js';
import { createNode, deleteNodeConfirm, openParentPicker, openDetail } from './nodeui.js';

export function renderInbox(container, wid) {
  const s = wsState(wid);
  let focusAdd = false;

  function draw() {
    const items = [...s.nodes.values()].filter((n) => n.kind === 'inbox' && n.status !== 'dropped');
    items.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

    const input = h('input.input.add-input', {
      id: 'inbox-input', type: 'text', maxLength: 200, autocomplete: 'off',
      placeholder: '思いついたことを1行で（Enterで追加）',
    });
    const form = h('form.add-form.add-form-root',
      h('label.sr-only', { for: 'inbox-input' }, 'Inboxに追加'),
      input,
      h('button.btn.btn-primary.btn-sm', { type: 'submit' }, '追加'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      input.disabled = true;
      try {
        await createNode(wid, { kind: 'inbox', title });
        focusAdd = true;
        draw();
      } catch { input.disabled = false; input.focus(); }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') input.value = ''; });

    const list = h('ul.inbox-list', { 'aria-label': 'Inboxの項目' },
      items.map((n) => h('li.inbox-item',
        h('div.inbox-main',
          h('button.node-title', { type: 'button', title: '詳細を開く', on: { click: () => openDetail(wid, n.id, { onChange: draw }) } }, n.title),
          h('span.muted.small', fmtDate(n.created_at))),
        h('div.node-actions',
          h('button.btn.btn-secondary.btn-xs', { type: 'button', on: { click: () => openParentPicker(wid, n.id, { onChange: draw }) } }, '問いは？'),
          h('button.icon-btn', {
            type: 'button', title: '削除', 'aria-label': `削除: ${n.title}`,
            on: { click: async () => { if (await deleteNodeConfirm(wid, n)) draw(); } },
          }, '🗑')))));

    mount(container,
      h('div.view-head', h('h2.view-title', 'Inbox'), h('span.muted.small', `${items.length}件`)),
      h('p.muted.small', '思いつきはまずここへ。あとで「問いは？」で層（論点・タスク・スケジュール・実行項目）とつなげ先を選んで変換します。'),
      h('div.card.add-card', form),
      items.length ? list : h('div.empty', h('p.empty-title', 'Inboxは空です'), h('p.muted', '頭に浮かんだことを気軽に放り込みましょう。')));
    if (focusAdd) { focusAdd = false; input.focus(); }
  }
  draw();
}
