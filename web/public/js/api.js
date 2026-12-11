// API client. Same-origin JSON with the CSRF header required by the server.
import { toast } from './dom.js';

export class ApiError extends Error {
  constructor(status, code, message, data) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const listeners = { unauthorized: [], registration: [] };
export function onAuthEvent(kind, fn) { listeners[kind].push(fn); }

/**
 * request(method, path, body?, opts?)
 * opts.quiet: do not toast errors
 * opts.noRedirect: do not redirect on 401 / registration_required
 */
export async function request(method, path, body, opts = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'toido', Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch (e) {
    if (!opts.quiet) toast('サーバーに接続できませんでした。通信環境を確認してください。', 'error');
    throw new ApiError(0, 'network', 'network error');
  }
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (res.ok) return data ?? {};

  const code = data && data.error;
  const message = (data && data.message) || defaultMessage(res.status);
  const err = new ApiError(res.status, code, message, data);
  if (res.status === 401 && !opts.noRedirect) {
    listeners.unauthorized.forEach((fn) => fn(err));
    throw err;
  }
  if (res.status === 403 && code === 'registration_required' && !opts.noRedirect) {
    listeners.registration.forEach((fn) => fn(err));
    throw err;
  }
  if (!opts.quiet) toast(message, 'error');
  throw err;
}

function defaultMessage(status) {
  if (status === 404) return '見つかりませんでした。';
  if (status === 429) return '操作が多すぎます。少し待ってからもう一度お試しください。';
  if (status >= 500) return 'サーバーでエラーが発生しました。';
  return `エラーが発生しました（${status}）。`;
}

const enc = encodeURIComponent;

export const api = {
  config: () => request('GET', '/config'),
  me: (opts) => request('GET', '/me', undefined, opts),
  loginGoogle: (credential) => request('POST', '/auth/google', { credential }),
  loginDev: (email, name) => request('POST', '/auth/dev', { email, name }),
  logout: () => request('POST', '/auth/logout', {}),
  register: (name) => request('POST', '/register', { name, agree: true }),
  updateMe: (name) => request('PATCH', '/me', { name }),
  deleteMe: () => request('DELETE', '/me'),

  createWorkspace: (name) => request('POST', '/workspaces', { name }),
  getWorkspace: (wid, opts) => request('GET', `/workspaces/${enc(wid)}`, undefined, opts),
  updateWorkspace: (wid, name) => request('PATCH', `/workspaces/${enc(wid)}`, { name }),
  deleteWorkspace: (wid) => request('DELETE', `/workspaces/${enc(wid)}`),
  setRole: (wid, uid, role) => request('PATCH', `/workspaces/${enc(wid)}/members/${enc(uid)}`, { role }),
  removeMember: (wid, uid) => request('DELETE', `/workspaces/${enc(wid)}/members/${enc(uid)}`),

  createInvite: (wid, expiresInDays, maxUses) => request('POST', `/workspaces/${enc(wid)}/invites`, { expiresInDays, maxUses }),
  listInvites: (wid) => request('GET', `/workspaces/${enc(wid)}/invites`),
  revokeInvite: (wid, id) => request('DELETE', `/workspaces/${enc(wid)}/invites/${enc(id)}`),
  getInvite: (token) => request('GET', `/invites/${enc(token)}`, undefined, { quiet: true }),
  acceptInvite: (token) => request('POST', `/invites/${enc(token)}/accept`, {}),

  listNodes: (wid) => request('GET', `/workspaces/${enc(wid)}/nodes`),
  createNode: (wid, data) => request('POST', `/workspaces/${enc(wid)}/nodes`, data),
  updateNode: (wid, id, data) => request('PATCH', `/workspaces/${enc(wid)}/nodes/${enc(id)}`, data),
  deleteNode: (wid, id) => request('DELETE', `/workspaces/${enc(wid)}/nodes/${enc(id)}`),

  listThreads: (wid) => request('GET', `/workspaces/${enc(wid)}/threads`),
  createThread: (wid, data) => request('POST', `/workspaces/${enc(wid)}/threads`, data),
  getThread: (wid, tid, after, opts) => request('GET',
    `/workspaces/${enc(wid)}/threads/${enc(tid)}${after ? `?after=${enc(after)}` : ''}`, undefined, opts),
  createPost: (wid, tid, data) => request('POST', `/workspaces/${enc(wid)}/threads/${enc(tid)}/posts`, data),
  deletePost: (wid, tid, no) => request('DELETE', `/workspaces/${enc(wid)}/threads/${enc(tid)}/posts/${enc(no)}`),
  setThreadLocked: (wid, tid, locked) => request('PATCH', `/workspaces/${enc(wid)}/threads/${enc(tid)}`, { locked }),
};
