// 4-layer tree rules (spec 3: 論点 > タスク > スケジュール > 実行項目).

export const KINDS = ['issue', 'task', 'schedule', 'todo'];
export const RANK = { issue: 0, task: 1, schedule: 2, todo: 3 };
export const KIND_LABEL = { issue: '論点', task: 'タスク', schedule: 'スケジュール', todo: '実行項目', inbox: 'Inbox' };
export const KIND_SHORT = { issue: '論点', task: 'タスク', schedule: '予定', todo: '実行', inbox: 'IN' };

/** Can a node of kind `child` hang under a node of kind `parent`? */
export function canParent(parent, child) {
  if (!(parent in RANK) || !(child in RANK)) return false;
  if (parent === 'issue' && child === 'issue') return true;
  return RANK[parent] < RANK[child];
}

export function allowedChildKinds(parentKind) {
  return KINDS.filter((k) => canParent(parentKind, k));
}

/** Default kind for an inline-added child: the next layer down. */
export function defaultChildKind(parentKind) {
  const kinds = allowedChildKinds(parentKind).filter((k) => k !== parentKind);
  return kinds[0] || null;
}

function bySort(a, b) {
  const sa = a.sort ?? Infinity;
  const sb = b.sort ?? Infinity;
  if (sa !== sb) return sa < sb ? -1 : 1;
  return String(a.created_at || '').localeCompare(String(b.created_at || ''));
}

/**
 * Build children index over non-inbox nodes.
 * Returns {roots, children: Map<id, node[]>}.
 * Dropped nodes (and therefore their subtrees) are excluded unless includeDropped.
 * A node whose parent is unknown is treated as a root.
 */
export function buildTree(nodesMap, { includeDropped = false } = {}) {
  const children = new Map();
  const roots = [];
  for (const n of nodesMap.values()) {
    if (n.kind === 'inbox') continue;
    if (!includeDropped && n.status === 'dropped') continue;
    const p = n.parent_id ? nodesMap.get(n.parent_id) : null;
    if (!p) { roots.push(n); continue; }
    if (!includeDropped && p.status === 'dropped') continue;
    if (!children.has(p.id)) children.set(p.id, []);
    children.get(p.id).push(n);
  }
  roots.sort(bySort);
  for (const list of children.values()) list.sort(bySort);
  return { roots, children };
}

/** Ancestors from root to direct parent. */
export function ancestors(nodesMap, node) {
  const out = [];
  const seen = new Set([node.id]);
  let cur = node.parent_id ? nodesMap.get(node.parent_id) : null;
  while (cur && !seen.has(cur.id)) {
    out.unshift(cur);
    seen.add(cur.id);
    cur = cur.parent_id ? nodesMap.get(cur.parent_id) : null;
  }
  return out;
}

/** True if a node or any ancestor is dropped (=hidden from the main list). */
export function isHidden(nodesMap, node) {
  if (node.status === 'dropped') return true;
  return ancestors(nodesMap, node).some((a) => a.status === 'dropped');
}

export function subtreeIds(nodesMap, id) {
  const ids = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodesMap.values()) {
      if (!ids.has(n.id) && n.parent_id && ids.has(n.parent_id)) { ids.add(n.id); changed = true; }
    }
  }
  return ids;
}

/**
 * Candidate parents for a node of `kind` (optionally an existing node `self`,
 * whose own subtree is excluded). Inbox and dropped/hidden nodes are never offered.
 */
export function validParents(nodesMap, kind, self) {
  const exclude = self ? subtreeIds(nodesMap, self.id) : new Set();
  const out = [];
  for (const n of nodesMap.values()) {
    if (n.kind === 'inbox' || exclude.has(n.id)) continue;
    if (isHidden(nodesMap, n)) continue;
    if (!canParent(n.kind, kind)) continue;
    out.push(n);
  }
  out.sort((a, b) => RANK[a.kind] - RANK[b.kind] || pathText(nodesMap, a).localeCompare(pathText(nodesMap, b), 'ja'));
  return out;
}

export function pathText(nodesMap, node) {
  return [...ancestors(nodesMap, node), node].map((n) => n.title).join(' › ');
}

export function nextSort(siblings) {
  let max = 0;
  for (const s of siblings) if (s.sort != null && s.sort > max) max = s.sort;
  return max + 1;
}
