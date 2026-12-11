// 論点 tab: the 4-layer tree (すべて) and the GO list.
import { h, mount, toast } from '../dom.js';
import { wsState, prefs } from '../store.js';
import {
  KINDS, KIND_LABEL, buildTree, allowedChildKinds, defaultChildKind, isHidden, ancestors,
} from '../tree.js';
import {
  kindBadge, metaChips, breadcrumb, createNode, patchNode, toggleDone, dropNode,
  deleteNodeConfirm, openDetail, openParentPicker,
} from './nodeui.js';

const ADD_PLACEHOLDER = {
  issue: '問いを立てる（例: 引っ越し先はどこがいいだろうか？）',
  task: 'タスクを追加',
  schedule: 'スケジュールを追加',
  todo: '実行項目を追加（今日の一手）',
};

export function renderTree(container, wid) {
  const s = wsState(wid);
  const ui = {
    mode: prefs.get(`mode.${wid}`, 'all'),
    hideDone: prefs.get('hideDone', false),
    collapsed: new Set(prefs.get(`collapsed.${wid}`, [])),
    addingTo: null, // parent id for inline add
    addKind: {}, // parentId|'root' -> kind
    renaming: null,
    focusKey: null,
    menu: null,
  };

  const saveCollapsed = () => prefs.set(`collapsed.${wid}`, [...ui.collapsed]);

  function setFocus(key) { ui.focusKey = key; }
  function restoreFocus() {
    if (!ui.focusKey) return;
    const el = container.querySelector(`[data-fk="${CSS.escape(ui.focusKey)}"]`);
    ui.focusKey = null;
    if (el) el.focus({ preventScroll: false });
  }

  function draw() {
    closeMenu();
    const top = h('div.view-head',
      h('div.seg', { role: 'group', 'aria-label': '表示モード' },
        h('button.seg-btn', { type: 'button', 'aria-pressed': String(ui.mode === 'all'), 'data-fk': 'mode-all', on: { click: () => setMode('all') } }, 'すべて'),
        h('button.seg-btn', { type: 'button', 'aria-pressed': String(ui.mode === 'go'), 'data-fk': 'mode-go', on: { click: () => setMode('go') } }, 'GO')),
      ui.mode === 'all' ? h('label.toggle',
        h('input', { type: 'checkbox', checked: ui.hideDone, on: { change: (e) => { ui.hideDone = e.target.checked; prefs.set('hideDone', ui.hideDone); draw(); } } }),
        ' 完了を隠す') : null,
    );
    const body = ui.mode === 'go' ? drawGo() : drawAll();
    mount(container, top, body);
    restoreFocus();
  }

  function setMode(m) {
    ui.mode = m;
    prefs.set(`mode.${wid}`, m);
    setFocus(`mode-${m}`);
    draw();
  }

  // ---------- add forms ----------
  function addForm(parent) {
    const key = parent ? parent.id : 'root';
    const kinds = parent ? allowedChildKinds(parent.kind) : (ui.mode === 'go' ? ['todo'] : KINDS);
    let kind = ui.addKind[key] || (parent ? defaultChildKind(parent.kind) || kinds[0] : (ui.mode === 'go' ? 'todo' : 'issue'));
    if (!kinds.includes(kind)) kind = kinds[0];
    const selId = `add-kind-${key}`;
    const inpId = `add-title-${key}`;
    const sel = kinds.length > 1 ? h('select.select.add-kind', { id: selId, 'aria-label': '種類' },
      kinds.map((k) => h('option', { value: k }, KIND_LABEL[k]))) : null;
    if (sel) sel.value = kind;
    const input = h('input.input.add-input', {
      id: inpId, type: 'text', maxLength: 200, autocomplete: 'off', placeholder: ADD_PLACEHOLDER[kind],
      'data-fk': `add:${key}`, 'aria-label': `${KIND_LABEL[kind]}のタイトル`,
    });
    if (sel) {
      sel.addEventListener('change', () => {
        kind = sel.value; ui.addKind[key] = kind;
        input.placeholder = ADD_PLACEHOLDER[kind];
        input.setAttribute('aria-label', `${KIND_LABEL[kind]}のタイトル`);
      });
    }
    const form = h('form.add-form', { class: parent ? 'add-form-child' : 'add-form-root' },
      sel || kindBadge(kind),
      input,
      h('button.btn.btn-primary.btn-sm', { type: 'submit' }, '追加'),
      parent ? h('button.btn.btn-ghost.btn-sm', { type: 'button', on: { click: () => { ui.addingTo = null; setFocus(`add-btn:${parent.id}`); draw(); } } }, '閉じる') : null);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) { input.focus(); return; }
      input.disabled = true;
      try {
        const data = { kind, title };
        if (parent) data.parent_id = parent.id;
        await createNode(wid, data);
        ui.addKind[key] = kind;
        setFocus(`add:${key}`);
        draw();
      } catch {
        input.disabled = false;
        input.focus();
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (parent) { ui.addingTo = null; setFocus(`add-btn:${parent.id}`); draw(); } else { input.value = ''; }
      }
    });
    return form;
  }

  // ---------- すべて ----------
  function drawAll() {
    const { roots, children } = buildTree(s.nodes);
    const hasOpenMemo = new Map();
    const hasOpen = (n) => {
      if (hasOpenMemo.has(n.id)) return hasOpenMemo.get(n.id);
      const v = n.status === 'open' || (children.get(n.id) || []).some(hasOpen);
      hasOpenMemo.set(n.id, v);
      return v;
    };
    const visible = (n) => !ui.hideDone || hasOpen(n);

    const list = h('ul.tree', { 'aria-label': '論点ツリー' });
    const rootsShown = roots.filter(visible);
    for (const r of rootsShown) list.appendChild(drawNode(r, children, visible, 0));

    const issues = roots.filter((r) => r.kind === 'issue');
    return h('div.tree-wrap',
      h('div.card.add-card', addForm(null)),
      rootsShown.length ? list : h('div.empty',
        h('p.empty-title', roots.length ? 'すべて完了しています。' : 'まだ何もありません'),
        roots.length ? null : h('p.muted', '「〜だろうか？」と問い（論点）を立てて、タスク › スケジュール › 実行項目へ分解していきましょう。どの層から書き始めても大丈夫です。')),
      issues.length === 0 && roots.length ? h('p.muted.small.hint', 'ヒント: 浮遊している項目は「問いは？」で論点につなげられます。') : null,
    );
  }

  function drawNode(n, children, visible, depth) {
    const kids = (children.get(n.id) || []).filter(visible);
    const collapsed = ui.collapsed.has(n.id);
    const canAdd = allowedChildKinds(n.kind).length > 0;
    const titleId = `nt-${n.id}`;

    let titleEl;
    if (ui.renaming === n.id) {
      titleEl = renameInput(n);
    } else {
      titleEl = h('button.node-title', {
        id: titleId, type: 'button', 'data-fk': `title:${n.id}`, title: '詳細を開く',
        on: { click: () => openDetail(wid, n.id, { onChange: draw }), dblclick: (e) => { e.preventDefault(); startRename(n); } },
      }, n.title);
    }

    const row = h('div.node-row',
      kids.length
        ? h('button.twisty', {
          type: 'button', 'aria-expanded': String(!collapsed), 'aria-label': `${collapsed ? '開く' : '閉じる'}: ${n.title}`,
          'data-fk': `tw:${n.id}`,
          on: { click: () => { if (collapsed) ui.collapsed.delete(n.id); else ui.collapsed.add(n.id); saveCollapsed(); setFocus(`tw:${n.id}`); draw(); } },
        }, h('span.twisty-icon', { 'aria-hidden': 'true' }, '▸'))
        : h('span.twisty.twisty-empty', { 'aria-hidden': 'true' }),
      h('input.check', {
        type: 'checkbox', checked: n.status === 'done', 'aria-label': `完了: ${n.title}`, 'data-fk': `chk:${n.id}`,
        on: { change: async (e) => { e.target.disabled = true; await toggleDone(wid, n); setFocus(`chk:${n.id}`); draw(); } },
      }),
      kindBadge(n.kind),
      h('div.node-main', titleEl, h('div.node-meta', metaChips(wid, n), collapsed && kids.length ? h('span.chip', `${kids.length}件`) : null)),
      h('div.node-actions',
        canAdd ? h('button.icon-btn', {
          type: 'button', title: '下に追加', 'aria-label': `下に追加: ${n.title}`, 'data-fk': `add-btn:${n.id}`,
          on: { click: () => { ui.addingTo = n.id; ui.collapsed.delete(n.id); saveCollapsed(); setFocus(`add:${n.id}`); draw(); } },
        }, '＋') : null,
        h('button.btn.btn-ghost.btn-xs.toi-btn', {
          type: 'button', title: '接続先の問いを選ぶ', 'data-fk': `toi:${n.id}`,
          on: { click: () => openParentPicker(wid, n.id, { onChange: draw }) },
        }, '問いは？'),
        h('button.icon-btn.more-btn', {
          type: 'button', title: 'その他の操作', 'aria-label': `その他の操作: ${n.title}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
          'data-fk': `more:${n.id}`,
          on: { click: (e) => openMenu(e.currentTarget, n) },
        }, '⋯')),
    );

    const li = h('li.node', {
      class: `node-${n.kind}${n.status === 'done' ? ' is-done' : ''}${n.focus ? ' is-focus' : ''}`,
      'aria-labelledby': ui.renaming === n.id ? null : titleId,
      dataset: { id: n.id, depth: String(depth) },
    }, row);

    if ((kids.length && !collapsed) || ui.addingTo === n.id) {
      const ul = h('ul.tree-children');
      if (!collapsed) for (const k of kids) ul.appendChild(drawNode(k, children, visible, depth + 1));
      if (ui.addingTo === n.id) ul.appendChild(h('li.node-add', addForm(n)));
      li.appendChild(ul);
    }
    return li;
  }

  function startRename(n) {
    ui.renaming = n.id;
    setFocus(`rename:${n.id}`);
    draw();
  }

  function renameInput(n) {
    const inp = h('input.input.rename-input', {
      type: 'text', value: n.title, maxLength: 200, 'aria-label': `名前を変更: ${n.title}`, 'data-fk': `rename:${n.id}`,
    });
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (save && v && v !== n.title) {
        try { await patchNode(wid, n.id, { title: v }); } catch { /* toasted */ }
      } else if (save && !v) {
        toast('タイトルは空にできません。', 'error');
      }
      ui.renaming = null;
      setFocus(`title:${n.id}`);
      draw();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
    setTimeout(() => inp.select(), 0);
    return inp;
  }

  // ---------- ⋯ menu ----------
  function closeMenu(returnFocus = false) {
    if (!ui.menu) return;
    const { el, btn, onDoc } = ui.menu;
    document.removeEventListener('pointerdown', onDoc, true);
    el.remove();
    btn.setAttribute('aria-expanded', 'false');
    ui.menu = null;
    if (returnFocus && btn.isConnected) btn.focus();
  }

  function openMenu(btn, n) {
    if (ui.menu && ui.menu.btn === btn) { closeMenu(true); return; }
    closeMenu();
    const item = (label, fn, cls = '') => h('button.menu-item', {
      type: 'button', role: 'menuitem', class: cls,
      on: { click: async () => { closeMenu(); await fn(); } },
    }, label);
    const canAdd = allowedChildKinds(n.kind).length > 0;
    const items = [
      canAdd ? item('下に追加', () => { ui.addingTo = n.id; ui.collapsed.delete(n.id); saveCollapsed(); setFocus(`add:${n.id}`); draw(); }) : null,
      item('詳細・メモ・日付', () => openDetail(wid, n.id, { onChange: draw })),
      item('名前を変更', () => startRename(n)),
      item(n.status === 'done' ? '未完了に戻す' : '完了にする', async () => { await toggleDone(wid, n); setFocus(`more:${n.id}`); draw(); }),
      item('問いは？（つなぎ替え）', () => openParentPicker(wid, n.id, { onChange: draw })),
      item('手放す', async () => { if (await dropNode(wid, n)) draw(); }),
      item('削除…', async () => { if (await deleteNodeConfirm(wid, n)) draw(); }, 'text-danger'),
    ].filter(Boolean);
    const el = h('div.menu', { role: 'menu', 'aria-label': `${n.title} の操作` }, items);
    el.addEventListener('keydown', (e) => {
      const list = [...el.querySelectorAll('.menu-item')];
      const i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Tab') { closeMenu(); }
    });
    const onDoc = (e) => { if (!el.contains(e.target) && e.target !== btn) closeMenu(); };
    document.addEventListener('pointerdown', onDoc, true);
    btn.parentElement.appendChild(el);
    btn.setAttribute('aria-expanded', 'true');
    ui.menu = { el, btn, onDoc };
    items[0].focus();
  }

  // ---------- GO ----------
  function drawGo() {
    const todos = [...s.nodes.values()].filter((n) => n.kind === 'todo' && n.status === 'open' && !isHidden(s.nodes, n));
    todos.sort((a, b) => {
      const da = a.due_date || '9999-99-99';
      const db = b.due_date || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    const list = h('ul.go-list', { 'aria-label': '未完了の実行項目' },
      todos.map((n) => h('li.go-item', { class: n.focus ? 'is-focus' : '' },
        h('input.check', {
          type: 'checkbox', 'aria-label': `完了: ${n.title}`,
          on: { change: async (e) => { e.target.disabled = true; if (await toggleDone(wid, n)) toast(`「${n.title}」を完了しました。`); draw(); } },
        }),
        h('div.go-main',
          h('div.go-crumbs', breadcrumb(wid, n)),
          h('button.node-title', { type: 'button', on: { click: () => openDetail(wid, n.id, { onChange: draw }) } }, n.title),
          h('div.node-meta', metaChips(wid, n))),
        ancestors(s.nodes, n).length ? null : h('button.btn.btn-ghost.btn-xs.toi-btn', {
          type: 'button', on: { click: () => openParentPicker(wid, n.id, { onChange: draw }) },
        }, '問いは？'))));
    return h('div.go-wrap',
      h('p.muted.small.go-lead', 'GO: 未完了の実行項目だけを、ぶら下がる問いと一緒に表示します。'),
      h('div.card.add-card', addForm(null)),
      todos.length ? list : h('div.empty', h('p.empty-title', '未完了の実行項目はありません'), h('p.muted', '「すべて」で問いを分解して、今日の一手を作りましょう。')));
  }

  draw();
  return () => closeMenu();
}
