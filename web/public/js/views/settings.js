// #/settings — display name, logout, account deletion.
import { h, mount, toast } from '../dom.js';
import { api } from '../api.js';
import { store, clearSession } from '../store.js';
import { navigate } from '../router.js';

const CONFIRM_WORD = '退会する';

export function renderSettings(container) {
  const u = store.user || {};

  // display name
  const name = h('input.input', { id: 'st-name', type: 'text', maxLength: 32, required: true, value: u.name || '', autocomplete: 'nickname' });
  const saveBtn = h('button.btn.btn-primary', { type: 'submit' }, '変更');
  const nameForm = h('form.inline-form',
    h('div.field.grow', h('label.label', { for: 'st-name' }, '表示名（1〜32文字）'), name),
    saveBtn);
  nameForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = name.value.trim();
    if (!v || v.length > 32) { toast('表示名は1〜32文字で入力してください。', 'error'); name.focus(); return; }
    saveBtn.disabled = true;
    try {
      const res = await api.updateMe(v);
      if (res && res.user) store.user = { ...store.user, ...res.user };
      else store.user = { ...store.user, name: v };
      toast('表示名を変更しました。');
      const chip = document.querySelector('.user-name');
      if (chip) chip.textContent = store.user.name;
    } catch { /* toasted */ } finally { saveBtn.disabled = false; }
  });

  // logout
  const logoutBtn = h('button.btn.btn-secondary', { type: 'button' }, 'ログアウト');
  logoutBtn.addEventListener('click', async () => {
    logoutBtn.disabled = true;
    try { await api.logout(); } catch { /* ignore */ }
    clearSession();
    toast('ログアウトしました。');
    navigate('/login');
  });

  // delete account
  const confirmInp = h('input.input', { id: 'st-del', type: 'text', autocomplete: 'off', 'aria-describedby': 'st-del-help' });
  const delBtn = h('button.btn.btn-danger', { type: 'submit', disabled: true }, 'アカウントを削除する');
  confirmInp.addEventListener('input', () => { delBtn.disabled = confirmInp.value.trim() !== CONFIRM_WORD; });
  const delForm = h('form.stack',
    h('p.small', '退会すると、個人ワークスペースのデータは完全に削除されます。掲示板への書き込みは投稿者情報が削除されます。メンバーがいるグループのオーナーの場合は、先にグループを削除するかメンバーを外してください。'),
    h('label.label', { for: 'st-del' }, `確認のため「${CONFIRM_WORD}」と入力してください`),
    h('p#st-del-help.sr-only', `${CONFIRM_WORD} と入力するとボタンが押せるようになります。`),
    confirmInp,
    h('div', delBtn));
  delForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (confirmInp.value.trim() !== CONFIRM_WORD) return;
    delBtn.disabled = true;
    try {
      await api.deleteMe();
      clearSession();
      toast('退会しました。ご利用ありがとうございました。');
      navigate('/login');
    } catch { delBtn.disabled = false; }
  });

  mount(container,
    h('div.view-head', h('h2.view-title', '設定')),
    h('div.settings-grid',
      h('section.card', { 'aria-labelledby': 'st-prof' },
        h('h2#st-prof.card-title', 'プロフィール'),
        h('p.muted.small', u.email ? `ログイン中: ${u.email}` : ''),
        nameForm),
      h('section.card', { 'aria-labelledby': 'st-acc' },
        h('h2#st-acc.card-title', 'アカウント'),
        h('div.row-actions', logoutBtn),
        h('p.small', h('a', { href: '/terms.html' }, '利用規約'), ' · ', h('a', { href: '/privacy.html' }, 'プライバシーポリシー'))),
      h('section.card.card-danger', { 'aria-labelledby': 'st-del-title' },
        h('h2#st-del-title.card-title', '退会（アカウント削除）'),
        delForm)));
  document.title = '設定 — TOIDO';
}
