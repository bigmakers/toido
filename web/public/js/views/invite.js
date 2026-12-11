// #/invite/:token — confirm and accept a group invitation.
import { h } from '../dom.js';
import { api } from '../api.js';
import { pendingInvite, refreshMe, personalWorkspace } from '../store.js';
import { navigate, isCurrent, routeToken } from '../router.js';
import { renderCenter } from './shell.js';

export async function renderInvite(main, token) {
  const tk = routeToken();
  renderCenter(main, h('section.card.auth-card', h('p.muted', '招待を確認しています…')));
  document.title = '招待 — TOIDO';
  let info;
  try {
    info = await api.getInvite(token);
  } catch (e) {
    if (!isCurrent(tk)) return;
    if (e && (e.status === 401 || e.code === 'registration_required')) return; // redirected
    pendingInvite.clear();
    const p = personalWorkspace();
    renderCenter(main, h('section.card.auth-card', { 'aria-labelledby': 'inv-h' },
      h('h2#inv-h.card-title', '招待リンクが無効です'),
      h('p', (e && e.status === 404) || (e && e.code === 'invite_invalid')
        ? 'このリンクは無効か、期限切れ、または使用回数の上限に達しています。招待した人に新しいリンクを依頼してください。'
        : (e && e.message) || '招待を確認できませんでした。'),
      h('p', h('a.btn.btn-secondary', { href: p ? `#/w/${p.id}` : '#/' }, 'ホームへ'))));
    return;
  }
  if (!isCurrent(tk)) return;

  const wsName = (info.workspace && info.workspace.name) || 'グループ';
  const wsId = info.workspace && info.workspace.id;

  if (info.alreadyMember) {
    pendingInvite.clear();
    renderCenter(main, h('section.card.auth-card', { 'aria-labelledby': 'inv-h' },
      h('h2#inv-h.card-title', `「${wsName}」`),
      h('p', 'あなたはすでにこのグループのメンバーです。'),
      h('p', h('a.btn.btn-primary', { href: wsId ? `#/w/${wsId}` : '#/' }, 'グループを開く'))));
    return;
  }

  const accept = h('button.btn.btn-primary', { type: 'button' }, '参加する');
  const decline = h('button.btn.btn-ghost', { type: 'button' }, '参加しない');
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    try {
      const res = await api.acceptInvite(token);
      pendingInvite.clear();
      await refreshMe();
      navigate(`/w/${(res && res.workspaceId) || wsId}`);
    } catch { accept.disabled = false; }
  });
  decline.addEventListener('click', () => {
    pendingInvite.clear();
    const p = personalWorkspace();
    navigate(p ? `/w/${p.id}` : '/settings');
  });

  renderCenter(main, h('section.card.auth-card', { 'aria-labelledby': 'inv-h' },
    h('h2#inv-h.card-title', 'グループへの招待'),
    h('p.invite-lead', h('strong', info.inviterName || '誰か'), ' さんから ', h('strong', `「${wsName}」`), ' に招待されています。'),
    h('p.muted.small', '参加すると、このグループの論点ツリーと掲示板をメンバーと共有します。掲示板への書き込みはグループ内で匿名表示です。'),
    h('div.row-actions', decline, accept)));
  accept.focus();
}
