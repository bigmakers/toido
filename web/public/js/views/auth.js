// #/login and #/register
import { h, toast } from '../dom.js';
import { api } from '../api.js';
import { store, setMe, refreshMe, pendingInvite } from '../store.js';
import { navigate } from '../router.js';
import { renderCenter } from './shell.js';

const GSI_SRC = 'https://accounts.google.com/gsi/client';
let gsiPromise = null;

function loadGsi() {
  if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
  if (gsiPromise) return gsiPromise;
  gsiPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GSI_SRC;
    s.async = true;
    s.defer = true;
    s.addEventListener('load', () => resolve());
    s.addEventListener('error', () => { gsiPromise = null; reject(new Error('gsi load failed')); });
    document.head.appendChild(s);
  });
  return gsiPromise;
}

/** Where to go after successful authentication. */
export function homePath() {
  if (store.user && !store.user.registered) return '/register';
  const t = pendingInvite.get();
  if (t) return `/invite/${encodeURIComponent(t)}`;
  const p = store.workspaces.find((w) => w.kind === 'personal') || store.workspaces[0];
  return p ? `/w/${p.id}` : '/settings';
}

async function afterLogin() {
  await refreshMe();
  navigate(homePath());
}

export function renderLogin(main) {
  const cfg = store.config || {};
  const gBox = h('div.gsi-box', { id: 'gsi-button' });
  const status = h('p.muted.small', { role: 'status' });
  const parts = [];

  parts.push(h('section.card.auth-card', { 'aria-labelledby': 'login-title' },
    h('h2#login-title.card-title', 'ログイン'),
    h('p.muted', 'Googleアカウントでログインしてください。はじめての方も同じボタンから始められます。'),
    cfg.googleClientId ? gBox
      : h('p.notice', 'Googleログインは現在設定されていません（サーバーに GOOGLE_CLIENT_ID が未設定です）。'),
    status,
    pendingInvite.get() ? h('p.notice.notice-info', '招待リンクから来ました。ログイン後に招待の確認画面へ進みます。') : null,
  ));

  if (cfg.devLogin) {
    const email = h('input.input', { id: 'dev-email', type: 'email', required: true, autocomplete: 'email', placeholder: 'dev@example.com' });
    const name = h('input.input', { id: 'dev-name', type: 'text', required: true, maxLength: 32, autocomplete: 'name', placeholder: '開発 太郎' });
    const btn = h('button.btn.btn-secondary', { type: 'submit' }, '開発用ログイン');
    const form = h('form.stack', { 'aria-labelledby': 'dev-title' },
      h('label.label', { for: 'dev-email' }, 'メールアドレス'), email,
      h('label.label', { for: 'dev-name' }, '名前'), name,
      btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!email.value.trim() || !name.value.trim()) { toast('メールアドレスと名前を入力してください。', 'error'); return; }
      btn.disabled = true;
      try {
        await api.loginDev(email.value.trim(), name.value.trim());
        await afterLogin();
      } catch { /* toasted */ } finally { btn.disabled = false; }
    });
    parts.push(h('section.card.auth-card.dev-card', { 'aria-labelledby': 'dev-title' },
      h('h2#dev-title.card-title', '開発用ログイン'),
      h('p.muted.small', 'DEV_LOGIN が有効なときだけ表示されます。本番では使えません。'),
      form));
  }

  renderCenter(main, ...parts);
  document.title = 'ログイン — TOIDO';

  if (cfg.googleClientId) {
    status.textContent = 'Googleログインを読み込み中…';
    loadGsi().then(() => {
      status.textContent = '';
      window.google.accounts.id.initialize({
        client_id: cfg.googleClientId,
        callback: async (resp) => {
          if (!resp || !resp.credential) { toast('ログインできませんでした。', 'error'); return; }
          status.textContent = 'ログイン中…';
          try {
            await api.loginGoogle(resp.credential);
            await afterLogin();
          } catch { status.textContent = ''; }
        },
        ux_mode: 'popup',
      });
      const width = Math.min(320, Math.max(200, gBox.clientWidth || 280));
      window.google.accounts.id.renderButton(gBox, {
        type: 'standard', theme: 'filled_black', size: 'large', text: 'signin_with', shape: 'pill', locale: 'ja', width,
      });
    }).catch(() => {
      status.textContent = 'Googleログインを読み込めませんでした。通信環境を確認して再読み込みしてください。';
    });
  }
}

export function renderRegister(main) {
  const u = store.user || {};
  const name = h('input.input', {
    id: 'reg-name', type: 'text', required: true, maxLength: 32, value: (u.name || '').slice(0, 32), autocomplete: 'nickname',
    'aria-describedby': 'reg-name-help',
  });
  const agree = h('input', { id: 'reg-agree', type: 'checkbox' });
  const btn = h('button.btn.btn-primary.btn-block', { type: 'submit' }, '登録してはじめる');
  const form = h('form.stack',
    h('label.label', { for: 'reg-name' }, '表示名'),
    name,
    h('p#reg-name-help.muted.small', '1〜32文字。グループのメンバーに表示されます（あとで変更できます）。'),
    h('div.check-row',
      agree,
      h('label', { for: 'reg-agree' },
        h('a', { href: '/terms.html', target: '_blank', rel: 'noopener' }, '利用規約'), ' と ',
        h('a', { href: '/privacy.html', target: '_blank', rel: 'noopener' }, 'プライバシーポリシー'),
        ' に同意します')),
    btn,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = name.value.trim();
    if (!v || v.length > 32) { toast('表示名は1〜32文字で入力してください。', 'error'); name.focus(); return; }
    if (!agree.checked) { toast('利用規約とプライバシーポリシーへの同意が必要です。', 'error'); agree.focus(); return; }
    btn.disabled = true;
    try {
      const data = await api.register(v);
      if (data && data.user) setMe(data); else await refreshMe();
      toast('登録が完了しました。ようこそ！');
      navigate(homePath());
    } catch { /* toasted */ } finally { btn.disabled = false; }
  });

  renderCenter(main, h('section.card.auth-card', { 'aria-labelledby': 'reg-title' },
    h('h2#reg-title.card-title', 'はじめに'),
    h('p.muted', u.email ? `${u.email} でログインしています。` : ''),
    pendingInvite.get() ? h('p.notice.notice-info', '登録が終わると、招待の確認画面に進みます。') : null,
    form,
    h('p.small', h('a', { href: '#/login', on: { click: logoutClick } }, '別のアカウントでログイン'))));
  document.title = '初回登録 — TOIDO';
  name.focus();
}

async function logoutClick(e) {
  e.preventDefault();
  try { await api.logout(); } catch { /* ignore */ }
  store.user = null;
  store.workspaces = [];
  navigate('/login');
}
