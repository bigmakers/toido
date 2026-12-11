// Application state. Kept deliberately small: session info + per-workspace caches.
import { api } from './api.js';

export const store = {
  config: null, // {googleClientId, devLogin}
  user: null, // {id,email,name,picture,registered}
  workspaces: [], // [{id,kind,name,role}]
  ws: new Map(), // wid -> {workspace, members, nodes: Map, loadedNodes}
};

const PENDING_INVITE = 'toido.pendingInvite';
export const pendingInvite = {
  get: () => { try { return sessionStorage.getItem(PENDING_INVITE); } catch { return null; } },
  set: (t) => { try { sessionStorage.setItem(PENDING_INVITE, t); } catch { /* ignore */ } },
  clear: () => { try { sessionStorage.removeItem(PENDING_INVITE); } catch { /* ignore */ } },
};

export function setMe(data) {
  store.user = data.user || null;
  store.workspaces = Array.isArray(data.workspaces) ? data.workspaces : [];
}

export function clearSession() {
  store.user = null;
  store.workspaces = [];
  store.ws.clear();
}

export async function refreshMe() {
  const data = await api.me();
  setMe(data);
  return data;
}

export function personalWorkspace() {
  return store.workspaces.find((w) => w.kind === 'personal') || store.workspaces[0] || null;
}

export function workspaceSummary(wid) {
  return store.workspaces.find((w) => w.id === wid) || null;
}

// --- nodes: normalize snake/camel so the UI works with either response style ---
const pick = (o, a, b) => (o[a] !== undefined ? o[a] : o[b]);
export function normalizeNode(n) {
  return {
    ...n,
    id: n.id,
    kind: n.kind,
    title: n.title ?? '',
    note: n.note ?? '',
    status: n.status || 'open',
    parent_id: pick(n, 'parent_id', 'parentId') ?? null,
    start_date: pick(n, 'start_date', 'startDate') ?? null,
    end_date: pick(n, 'end_date', 'endDate') ?? null,
    due_date: pick(n, 'due_date', 'dueDate') ?? null,
    assignee_id: pick(n, 'assignee_id', 'assigneeId') ?? null,
    completed_at: pick(n, 'completed_at', 'completedAt') ?? null,
    created_at: pick(n, 'created_at', 'createdAt') ?? null,
    updated_at: pick(n, 'updated_at', 'updatedAt') ?? null,
    focus: Number(n.focus) ? 1 : 0,
    sort: n.sort == null ? null : Number(n.sort),
  };
}

export function wsState(wid) {
  let s = store.ws.get(wid);
  if (!s) {
    s = { workspace: null, members: [], nodes: new Map(), loadedNodes: false };
    store.ws.set(wid, s);
  }
  return s;
}

export async function loadWorkspace(wid) {
  const s = wsState(wid);
  const data = await api.getWorkspace(wid);
  s.workspace = data.workspace;
  s.members = Array.isArray(data.members) ? data.members : [];
  // keep summary list in sync (name / role may have changed)
  const sum = workspaceSummary(wid);
  if (sum && data.workspace) Object.assign(sum, data.workspace);
  return s;
}

export async function loadNodes(wid) {
  const s = wsState(wid);
  const data = await api.listNodes(wid);
  s.nodes = new Map();
  for (const n of data.nodes || []) s.nodes.set(n.id, normalizeNode(n));
  s.loadedNodes = true;
  return s;
}

export function putNode(wid, node) {
  const n = normalizeNode(node);
  wsState(wid).nodes.set(n.id, n);
  return n;
}

export function removeNodeTree(wid, id) {
  const s = wsState(wid);
  const kill = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of s.nodes.values()) {
      if (!kill.has(n.id) && n.parent_id && kill.has(n.parent_id)) { kill.add(n.id); changed = true; }
    }
  }
  for (const k of kill) s.nodes.delete(k);
}

// --- small persisted UI prefs ---
export const prefs = {
  get(key, def) {
    try { const v = localStorage.getItem(`toido.${key}`); return v == null ? def : JSON.parse(v); } catch { return def; }
  },
  set(key, v) {
    try { localStorage.setItem(`toido.${key}`, JSON.stringify(v)); } catch { /* ignore */ }
  },
};
