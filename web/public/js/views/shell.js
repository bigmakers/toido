// App chrome: top bar with workspace switcher, user menu, and workspace tabs.
import { h, mount, promptDialog, toast } from '../dom.js';
import { api } from '../api.js';
import { store, refreshMe } from '../store.js';
import { navigate } from '../router.js';

const MAX_GROUPS_HINT = 20;

function logo() {
  return h('a.brand', { href: '#/', 'aria-label': 'TOIDO ホーム' },
    h('span.brand-icon', { 'aria-hidden': 'true' }, h('span.q', '?'), h('span.chk', '✓')),
    h('span.brand-name', 'TOIDO'));
}

function wsLabel(w) {
  if (w.kind !== 'personal') return w.name;
  return !w.name || w.name === '個人' ? '個人' : `個人: ${w.name}`;
}

export async function createGroupFlow() {
  const name = await promptDialog({
    title: 'グループを作成',
    label: 'グループ名（50文字まで）',
    maxLength: 50,
    okLabel: '作成',
    placeholder: '例: 家族、プロジェクトA',
  });
  if (!name) return null;
  try {
    const res = await api.createWorkspace(name);
    let ws = (res && (res.workspace || res)) || {};
    await refreshMe();
    if (!ws.id) {
      // Response shape is not fixed by the spec; fall back to the refreshed list.
      const cands = store.workspaces.filter((w) => w.kind === 'group' && w.name === name);
      ws = cands[cands.length - 1] || ws;
    }
    toast(`グループ「${ws.name || name}」を作成しました。`);
    if (ws.id) navigate(`/w/${ws.id}`);
    return ws;
  } catch {
    return null;
  }
}

function switcher(activeWid) {
  const id = 'ws-switch';
  const personal = store.workspaces.filter((w) => w.kind === 'personal');
  const groups = store.workspaces.filter((w) => w.kind !== 'personal');
  const sel = h('select.select.ws-select', { id },
    personal.map((w) => h('option', { value: w.id, selected: w.id === activeWid }, wsLabel(w))),
    groups.length ? h('optgroup', { label: 'グループ' },
      groups.map((w) => h('option', { value: w.id, selected: w.id === activeWid }, w.name))) : null,
    h('option', { value: '__new' }, '＋ グループを作成…'),
  );
  if (activeWid) sel.value = activeWid;
  if (!activeWid) {
    sel.insertBefore(h('option', { value: '', selected: true, disabled: true }, 'ワークスペースを選択'), sel.firstChild);
  }
  sel.addEventListener('change', async () => {
    const v = sel.value;
    if (v === '__new') {
      sel.value = activeWid || '';
      if (groups.length >= MAX_GROUPS_HINT) { /* the server enforces; still allow trying */ }
      await createGroupFlow();
      return;
    }
    if (v) navigate(`/w/${v}`);
  });
  return h('div.ws-switch', h('label.sr-only', { for: id }, 'ワークスペース切替'), sel);
}

function userMenu() {
  const u = store.user || {};
  return h('a.user-chip', { href: '#/settings', title: '設定', 'aria-label': `設定（${u.name || ''}）` },
    u.picture ? h('img.avatar', { src: u.picture, alt: '', referrerpolicy: 'no-referrer', width: 28, height: 28 })
      : h('span.avatar.avatar-fallback', { 'aria-hidden': 'true' }, (u.name || '?').slice(0, 1)),
    h('span.user-name', u.name || ''));
}

/**
 * Render the authenticated chrome into #main and return the content element.
 * opts: { wid?, tab?, workspace? }
 */
export function renderShell(main, { wid = null, tab = null, workspace = null, board = false } = {}) {
  const header = h('header.topbar',
    h('div.topbar-inner', logo(), switcher(wid), userMenu()));
  let tabs = null;
  if (wid && workspace) {
    const isGroup = workspace.kind === 'group';
    const items = [
      ['tree', '論点', `/w/${wid}`],
      ['inbox', 'Inbox', `/w/${wid}/inbox`],
      ['review', '完了／レビュー', `/w/${wid}/review`],
    ];
    if (isGroup) {
      items.push(['board', '掲示板', `/w/${wid}/board`]);
      items.push(['members', 'メンバー', `/w/${wid}/members`]);
    }
    tabs = h('nav.tabs', { 'aria-label': 'ワークスペースのタブ' },
      h('div.tabs-inner', items.map(([key, label, href]) => h('a.tab', {
        href: `#${href}`,
        class: key === tab ? 'active' : '',
        'aria-current': key === tab ? 'page' : null,
      }, label))));
  }
  const content = h('div.content', { class: board ? 'content-board' : '' });
  mount(main, header, tabs, content);
  main.className = board ? 'app board-mode' : 'app';
  document.title = workspace ? `${workspace.name} — TOIDO` : 'TOIDO';
  return content;
}

/** Simple centered layout for login/register/invite. */
export function renderCenter(main, ...children) {
  main.className = 'center-page';
  mount(main, h('div.center-wrap',
    h('div.hero',
      h('div.hero-icon', { 'aria-hidden': 'true' }, h('span.q', '?'), h('span.chk', '✓')),
      h('h1.hero-title', 'TOIDO'),
      h('p.hero-sub', '問いから始まるTODO')),
    ...children,
    h('p.legal-links',
      h('a', { href: '/terms.html' }, '利用規約'), ' · ',
      h('a', { href: '/privacy.html' }, 'プライバシーポリシー'))));
}
