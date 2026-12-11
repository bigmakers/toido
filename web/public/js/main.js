// Entry point: bootstraps config/session, guards routes, wires views.
import { h, mount, toast } from './dom.js';
import { api, onAuthEvent } from './api.js';
import {
  store, setMe, clearSession, pendingInvite, wsState, loadWorkspace, loadNodes, personalWorkspace,
} from './store.js';
import { route, fallback, start, navigate, setBeforeDispatch, currentPath, isCurrent, routeToken } from './router.js';
import { renderShell } from './views/shell.js';
import { renderLogin, renderRegister, homePath } from './views/auth.js';
import { renderTree } from './views/tree.js';
import { renderInbox } from './views/inbox.js';
import { renderReview } from './views/review.js';
import { renderBoardList, renderThread } from './views/board.js';
import { renderMembers } from './views/members.js';
import { renderInvite } from './views/invite.js';
import { renderSettings } from './views/settings.js';

const main = document.getElementById('main');
let sessionChecked = false;

// ---- global API events ----
onAuthEvent('unauthorized', () => {
  clearSession();
  sessionChecked = true;
  if (!currentPath().startsWith('/login')) navigate('/login');
});
onAuthEvent('registration', () => {
  if (store.user) store.user.registered = false;
  if (!currentPath().startsWith('/register')) navigate('/register');
});

// skip link must not change the hash route
document.getElementById('skip-link')?.addEventListener('click', (e) => {
  e.preventDefault();
  main.focus();
});

async function ensureSession() {
  if (sessionChecked) return;
  try {
    const data = await api.me({ noRedirect: true, quiet: true });
    setMe(data);
  } catch (e) {
    if (e.status !== 401) {
      // registration_required cannot happen for /me per spec; other errors: treat as logged out
      if (e.status !== 403) toast(e.message, 'error');
    }
    clearSession();
  }
  sessionChecked = true;
}

// Route guard: returns a redirect path or null.
setBeforeDispatch(async (path) => {
  if (!store.config) {
    try { store.config = await api.config(); } catch { store.config = { googleClientId: '', devLogin: false }; }
  }
  const inv = /^\/invite\/([^/]+)$/.exec(path);
  if (inv) pendingInvite.set(decodeURIComponent(inv[1]));
  await ensureSession();
  const u = store.user;
  if (path === '/login') {
    if (u) return homePath();
    return null;
  }
  if (!u) return '/login';
  if (!u.registered) return path === '/register' ? null : '/register';
  if (path === '/register') return homePath();
  if (path === '/' || path === '') return homePath();
  return null;
});

// ---- routes ----
route('/login', () => renderLogin(main));
route('/register', () => renderRegister(main));
route('/invite/:token', ({ token }) => renderInvite(main, token));
route('/settings', () => {
  const content = renderShell(main, {});
  renderSettings(content);
});

async function workspaceRoute(wid, tab, extra) {
  const tk = routeToken();
  const s = wsState(wid);
  const summary = store.workspaces.find((w) => w.id === wid);
  if (!summary) {
    toast('ワークスペースが見つかりません。', 'error');
    const p = personalWorkspace();
    navigate(p ? `/w/${p.id}` : '/settings', { replace: true });
    return undefined;
  }
  // render chrome immediately with what we know
  let content = renderShell(main, { wid, tab, workspace: s.workspace || summary, board: tab === 'board' });
  mount(content, h('p.muted.loading', '読み込み中…'));
  try {
    const needNodes = ['tree', 'inbox', 'review'].includes(tab);
    await Promise.all([loadWorkspace(wid), needNodes ? loadNodes(wid) : null]);
  } catch (e) {
    if (!isCurrent(tk)) return undefined;
    if (e.status === 404) {
      const p = personalWorkspace();
      navigate(p ? `/w/${p.id}` : '/settings', { replace: true });
    } else {
      mount(content, h('div.empty', h('p', '読み込めませんでした。'), h('button.btn.btn-secondary', { type: 'button', on: { click: () => location.reload() } }, '再読み込み')));
    }
    return undefined;
  }
  if (!isCurrent(tk)) return undefined;
  const ws = s.workspace;
  if ((tab === 'board' || tab === 'members') && ws.kind !== 'group') {
    navigate(`/w/${wid}`, { replace: true });
    return undefined;
  }
  content = renderShell(main, { wid, tab, workspace: ws, board: tab === 'board' });
  switch (tab) {
    case 'tree': return renderTree(content, wid);
    case 'inbox': return renderInbox(content, wid);
    case 'review': return renderReview(content, wid);
    case 'members': return renderMembers(content, wid);
    case 'board': return extra ? renderThread(content, wid, extra) : renderBoardList(content, wid);
    default: return undefined;
  }
}

route('/w/:wid', ({ wid }) => workspaceRoute(wid, 'tree'));
route('/w/:wid/inbox', ({ wid }) => workspaceRoute(wid, 'inbox'));
route('/w/:wid/review', ({ wid }) => workspaceRoute(wid, 'review'));
route('/w/:wid/members', ({ wid }) => workspaceRoute(wid, 'members'));
route('/w/:wid/board', ({ wid }) => workspaceRoute(wid, 'board'));
route('/w/:wid/board/:tid', ({ wid, tid }) => workspaceRoute(wid, 'board', tid));

fallback(() => {
  navigate(store.user ? homePath() : '/login', { replace: true });
});

start();
