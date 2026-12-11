// メンバー tab (groups only): members, roles, invites, group settings.
import { h, mount, toast, confirmDialog, promptDialog, copyText, fmtDate } from '../dom.js';
import { api } from '../api.js';
import { store, wsState, loadWorkspace, refreshMe, personalWorkspace } from '../store.js';
import { navigate, isCurrent, routeToken } from '../router.js';

const ROLE_LABEL = { owner: 'オーナー', admin: '管理者', member: 'メンバー' };

export async function renderMembers(container, wid) {
  const token = routeToken();
  const s = wsState(wid);
  let invites = null; // null = not loaded / not permitted
  let created = null; // last created invite (token only available now)

  const myRole = () => (s.workspace && s.workspace.role) || 'member';
  const canManage = () => myRole() === 'owner' || myRole() === 'admin';

  async function loadInvites() {
    if (!canManage()) { invites = null; return; }
    try {
      const res = await api.listInvites(wid);
      invites = res.invites || [];
    } catch { invites = []; }
  }

  await loadInvites();
  if (!isCurrent(token)) return;

  function avatar(m) {
    return m.picture
      ? h('img.avatar', { src: m.picture, alt: '', referrerpolicy: 'no-referrer', width: 36, height: 36 })
      : h('span.avatar.avatar-fallback.avatar-lg', { 'aria-hidden': 'true' }, (m.name || '?').slice(0, 1));
  }

  function memberRow(m) {
    const me = store.user && m.id === store.user.id;
    const role = myRole();
    const actions = [];
    if (role === 'owner' && !me && m.role !== 'owner') {
      const selId = `role-${m.id}`;
      const sel = h('select.select.select-sm', { id: selId },
        h('option', { value: 'member' }, ROLE_LABEL.member),
        h('option', { value: 'admin' }, ROLE_LABEL.admin));
      sel.value = m.role;
      sel.addEventListener('change', async () => {
        sel.disabled = true;
        try {
          await api.setRole(wid, m.id, sel.value);
          await loadWorkspace(wid);
          toast(`${m.name} を${ROLE_LABEL[sel.value]}にしました。`);
          draw();
        } catch { sel.value = m.role; sel.disabled = false; }
      });
      actions.push(h('label.sr-only', { for: selId }, `${m.name} の役割`), sel);
    }
    const canRemove = !me && m.role !== 'owner' && (role === 'owner' || (role === 'admin' && m.role === 'member'));
    if (canRemove) {
      actions.push(h('button.btn.btn-ghost.btn-xs.text-danger', {
        type: 'button',
        on: {
          click: async () => {
            const ok = await confirmDialog({ title: '除名', message: `${m.name} をこのグループから外しますか？`, okLabel: '除名する', danger: true });
            if (!ok) return;
            try {
              await api.removeMember(wid, m.id);
              await loadWorkspace(wid);
              toast(`${m.name} を除名しました。`);
              draw();
            } catch { /* toasted */ }
          },
        },
      }, '除名'));
    }
    if (me && m.role !== 'owner') {
      actions.push(h('button.btn.btn-ghost.btn-xs.text-danger', { type: 'button', on: { click: leave } }, '脱退する'));
    }
    return h('li.member',
      avatar(m),
      h('div.member-main',
        h('span.member-name', m.name, me ? h('span.muted.small', '（あなた）') : null),
        h('span.role-badge', { class: `role-${m.role}` }, ROLE_LABEL[m.role] || m.role)),
      h('div.member-actions', actions));
  }

  async function leave() {
    const ok = await confirmDialog({
      title: 'グループから脱退',
      message: `「${s.workspace.name}」から脱退しますか？ 再び参加するには招待リンクが必要です。`,
      okLabel: '脱退する', danger: true,
    });
    if (!ok) return;
    try {
      await api.removeMember(wid, store.user.id);
      store.ws.delete(wid);
      await refreshMe();
      toast('グループから脱退しました。');
      const p = personalWorkspace();
      navigate(p ? `/w/${p.id}` : '/settings');
    } catch { /* toasted */ }
  }

  function inviteSection() {
    if (!canManage()) return null;
    const days = h('input.input.input-num', { id: 'inv-days', type: 'number', min: 1, max: 30, value: '7', required: true });
    const uses = h('input.input.input-num', { id: 'inv-uses', type: 'number', min: 1, max: 100, value: '10', required: true });
    const btn = h('button.btn.btn-primary', { type: 'submit' }, '招待リンクを発行');
    const form = h('form.inline-form',
      h('div.field', h('label.label', { for: 'inv-days' }, '有効期限（日）'), days),
      h('div.field', h('label.label', { for: 'inv-uses' }, '最大使用回数'), uses),
      btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Number(days.value);
      const u = Number(uses.value);
      if (!Number.isInteger(d) || d < 1 || d > 30) { toast('有効期限は1〜30日で指定してください。', 'error'); days.focus(); return; }
      if (!Number.isInteger(u) || u < 1 || u > 100) { toast('最大使用回数は1〜100回で指定してください。', 'error'); uses.focus(); return; }
      btn.disabled = true;
      try {
        created = await api.createInvite(wid, d, u);
        await loadInvites();
        draw();
        const out = container.querySelector('#inv-url');
        if (out) { out.focus(); out.select(); }
      } catch { btn.disabled = false; }
    });

    let createdBox = null;
    if (created) {
      const url = created.url || `${location.origin}/#/invite/${encodeURIComponent(created.token)}`;
      const out = h('input.input.mono', { id: 'inv-url', type: 'text', readOnly: true, value: url });
      out.addEventListener('focus', () => out.select());
      const copy = h('button.btn.btn-secondary', {
        type: 'button',
        on: { click: async () => { if (await copyText(url)) { toast('招待リンクをコピーしました。'); copy.textContent = 'コピーしました'; } else { out.select(); toast('コピーできませんでした。手動でコピーしてください。', 'error'); } } },
      }, 'コピー');
      createdBox = h('div.invite-created', { role: 'region', 'aria-label': '発行した招待リンク' },
        h('label.label', { for: 'inv-url' }, '招待リンク'),
        h('div.copy-row', out, copy),
        h('p.notice.notice-warn.small', 'このリンクは今だけ表示されます。閉じると再表示できないので、いまコピーして相手に送ってください。'),
        h('p.muted.small', `有効期限: ${fmtDate(created.expiresAt)} ／ 最大 ${created.maxUses} 回`));
    }

    let list;
    if (!invites || !invites.length) {
      list = h('p.muted', '有効な招待リンクはありません。');
    } else {
      list = h('ul.plain-list.invite-list', invites.map((inv) => {
        const exp = inv.expiresAt ?? inv.expires_at;
        const used = inv.uses ?? 0;
        const max = inv.maxUses ?? inv.max_uses;
        const by = inv.createdByName ?? inv.created_by_name ?? inv.inviterName ?? '';
        const createdAt = inv.createdAt ?? inv.created_at;
        return h('li.invite-item',
          h('div.invite-main',
            h('span', `使用 ${used}/${max ?? '?'} 回`),
            h('span.muted.small', `期限 ${fmtDate(exp)}${createdAt ? ` ／ 発行 ${fmtDate(createdAt)}` : ''}${by ? ` ／ ${by}` : ''}`)),
          h('button.btn.btn-ghost.btn-xs.text-danger', {
            type: 'button',
            on: {
              click: async () => {
                const ok = await confirmDialog({ title: '招待の取り消し', message: 'この招待リンクを取り消しますか？ 以後このリンクでは参加できなくなります。', okLabel: '取り消す', danger: true });
                if (!ok) return;
                try {
                  await api.revokeInvite(wid, inv.id);
                  if (created && created.id === inv.id) created = null;
                  await loadInvites();
                  toast('招待を取り消しました。');
                  draw();
                } catch { /* toasted */ }
              },
            },
          }, '取り消す'));
      }));
    }

    return h('section.card', { 'aria-labelledby': 'inv-title' },
      h('h2#inv-title.card-title', '招待'),
      h('p.muted.small', '招待リンクを知っている人は、Googleでログインしてこのグループに参加できます。信頼できる相手にだけ送ってください。'),
      form,
      createdBox,
      h('h3.sub-title', '有効な招待リンク'),
      list);
  }

  function groupSettings() {
    const role = myRole();
    if (role !== 'owner' && role !== 'admin') return null;
    return h('section.card', { 'aria-labelledby': 'gs-title' },
      h('h2#gs-title.card-title', 'グループ設定'),
      h('div.row-actions',
        h('button.btn.btn-secondary', {
          type: 'button',
          on: {
            click: async () => {
              const name = await promptDialog({ title: 'グループ名を変更', label: 'グループ名（50文字まで）', value: s.workspace.name, maxLength: 50, okLabel: '変更' });
              if (!name || name === s.workspace.name) return;
              try {
                await api.updateWorkspace(wid, name);
                await loadWorkspace(wid);
                await refreshMe();
                toast('グループ名を変更しました。');
                navigate(`/w/${wid}/members`, { replace: true });
              } catch { /* toasted */ }
            },
          },
        }, 'グループ名を変更'),
        role === 'owner' ? h('button.btn.btn-danger', {
          type: 'button',
          on: {
            click: async () => {
              const ok = await confirmDialog({
                title: 'グループを削除',
                message: `「${s.workspace.name}」を削除します。論点・掲示板などグループ内のデータはすべて消え、元に戻せません。`,
                okLabel: '削除する', danger: true,
              });
              if (!ok) return;
              try {
                await api.deleteWorkspace(wid);
                store.ws.delete(wid);
                await refreshMe();
                toast('グループを削除しました。');
                const p = personalWorkspace();
                navigate(p ? `/w/${p.id}` : '/settings');
              } catch { /* toasted */ }
            },
          },
        }, 'グループを削除') : null));
  }

  function draw() {
    const members = [...s.members].sort((a, b) => {
      const order = { owner: 0, admin: 1, member: 2 };
      return (order[a.role] ?? 3) - (order[b.role] ?? 3) || String(a.name).localeCompare(String(b.name), 'ja');
    });
    mount(container,
      h('div.view-head', h('h2.view-title', 'メンバー'), h('span.muted.small', `${members.length}人 ／ あなたは${ROLE_LABEL[myRole()]}`)),
      h('div.members-grid',
        h('section.card', { 'aria-labelledby': 'mem-title' },
          h('h2#mem-title.card-title', 'メンバー一覧'),
          h('ul.member-list', members.map(memberRow))),
        inviteSection(),
        groupSettings()));
  }
  draw();
}
