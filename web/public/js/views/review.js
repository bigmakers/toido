// 完了／レビュー tab: weekly focus, floating items, done list, dropped log.
import { h, mount, fmtDate } from '../dom.js';
import { wsState } from '../store.js';
import { isHidden, KIND_LABEL } from '../tree.js';
import {
  kindBadge, breadcrumb, metaChips, patchNode, toggleDone, restoreNode, deleteNodeConfirm,
  openParentPicker, openDetail,
} from './nodeui.js';

const FOCUS_MAX = 2;

export function renderReview(container, wid) {
  const s = wsState(wid);
  let focusKey = null;

  function section(id, title, desc, content) {
    return h('section.card.review-section', { 'aria-labelledby': id },
      h('h2.card-title', { id }, title),
      desc ? h('p.muted.small', desc) : null,
      content);
  }

  function draw() {
    const all = [...s.nodes.values()];
    const visibleOpen = (n) => n.status === 'open' && !isHidden(s.nodes, n);

    // focus issues
    const issues = all.filter((n) => n.kind === 'issue' && visibleOpen(n));
    issues.sort((a, b) => (b.focus - a.focus) || String(a.created_at).localeCompare(String(b.created_at)));
    const focusCount = all.filter((n) => n.kind === 'issue' && n.focus).length;
    const focusList = issues.length ? h('ul.plain-list',
      issues.map((n) => {
        const id = `focus-${n.id}`;
        const disabled = !n.focus && focusCount >= FOCUS_MAX;
        return h('li.review-item', { class: n.focus ? 'is-focus' : '' },
          h('input.check.check-star', {
            id, type: 'checkbox', checked: !!n.focus, disabled, 'data-fk': id,
            on: {
              change: async (e) => {
                e.target.disabled = true;
                try { await patchNode(wid, n.id, { focus: n.focus ? 0 : 1 }); } catch { /* focus_limit etc. */ }
                focusKey = id;
                draw();
              },
            },
          }),
          h('label', { for: id }, kindBadge('issue'), ' ', n.title),
          h('span.review-crumbs', breadcrumb(wid, n, { emptyText: '' })));
      }))
      : h('p.muted', '未完了の論点がありません。');

    // floating (no parent) task/schedule/todo
    const floating = all.filter((n) => ['task', 'schedule', 'todo'].includes(n.kind) && !n.parent_id && n.status === 'open');
    floating.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const floatList = floating.length ? h('ul.plain-list',
      floating.map((n) => h('li.review-item',
        kindBadge(n.kind),
        h('button.node-title', { type: 'button', on: { click: () => openDetail(wid, n.id, { onChange: draw }) } }, n.title),
        h('span.node-meta', metaChips(wid, n)),
        h('span.spacer'),
        h('button.btn.btn-secondary.btn-xs', { type: 'button', on: { click: () => openParentPicker(wid, n.id, { onChange: draw }) } }, '問いは？'))))
      : h('p.muted', '浮遊している項目はありません。すっきりしています。');

    // done
    const done = all.filter((n) => n.status === 'done');
    done.sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || '')));
    const doneList = done.length ? h('ul.plain-list',
      done.map((n) => h('li.review-item.is-done',
        h('input.check', {
          type: 'checkbox', checked: true, 'aria-label': `未完了に戻す: ${n.title}`,
          on: { change: async (e) => { e.target.disabled = true; await toggleDone(wid, n); draw(); } },
        }),
        kindBadge(n.kind),
        h('div.review-main',
          h('span.review-title', n.title),
          h('span.review-sub', breadcrumb(wid, n, { emptyText: '' }), n.completed_at ? h('span.muted.small', ` ${fmtDate(n.completed_at)} 完了`) : null)))))
      : h('p.muted', 'まだ完了した項目はありません。');

    // dropped log
    const dropped = all.filter((n) => n.status === 'dropped');
    dropped.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    const dropList = dropped.length ? h('ul.plain-list',
      dropped.map((n) => h('li.review-item.is-dropped',
        kindBadge(n.kind),
        h('div.review-main',
          h('span.review-title', n.title),
          h('span.review-sub', breadcrumb(wid, n, { emptyText: '' }), n.updated_at ? h('span.muted.small', ` ${fmtDate(n.updated_at)}`) : null)),
        h('span.spacer'),
        h('button.btn.btn-secondary.btn-xs', { type: 'button', on: { click: async () => { if (await restoreNode(wid, n)) draw(); } } }, '戻す'),
        h('button.icon-btn', {
          type: 'button', title: '削除', 'aria-label': `削除: ${n.title}`,
          on: { click: async () => { if (await deleteNodeConfirm(wid, n)) draw(); } },
        }, '🗑'))))
      : h('p.muted', '手放したものはありません。');

    mount(container,
      h('div.view-head', h('h2.view-title', '完了／レビュー')),
      h('div.review-grid',
        section('rv-focus', `今週のフォーカス論点（${focusCount}/${FOCUS_MAX}）`, '今週いちばん考えたい論点を最大2つ選びます。ツリーで★が付きます。', focusList),
        section('rv-float', `浮遊している項目（${floating.length}）`, `問いにつながっていない${KIND_LABEL.task}・${KIND_LABEL.schedule}・${KIND_LABEL.todo}です。「問いは？」でつなげましょう。`, floatList),
        section('rv-done', `完了（${done.length}）`, null, doneList),
        section('rv-dropped', `手放したログ（${dropped.length}）`, '手放したものは一覧から隠れますが、ここからいつでも戻せます。', dropList)));
    if (focusKey) {
      const el = container.querySelector(`[data-fk="${CSS.escape(focusKey)}"]`);
      focusKey = null;
      if (el && !el.disabled) el.focus();
    }
  }
  draw();
}
