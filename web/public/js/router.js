// Minimal hash router. Only hashes starting with "#/" are routes; other hashes
// (e.g. in-page anchors) are ignored.

const routes = [];
let notFound = null;
let current = null; // {cleanup}
let onChange = null;
let seq = 0;

/** Token identifying the current dispatch; stale async renders can check it. */
export function routeToken() { return seq; }
export function isCurrent(token) { return token === seq; }

export function route(pattern, handler) {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/\//g, '\\/').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}\\/?$`);
  routes.push({ re, keys, handler });
}

export function fallback(handler) { notFound = handler; }

export function navigate(path, { replace = false } = {}) {
  const hash = `#${path}`;
  if (location.hash === hash) { dispatch(); return; }
  if (replace) {
    history.replaceState(null, '', hash);
    dispatch();
  } else {
    location.hash = hash; // triggers hashchange
  }
}

export function currentPath() {
  const h = location.hash;
  return h.startsWith('#/') ? h.slice(1) : '/';
}

export function setBeforeDispatch(fn) { onChange = fn; }

export async function dispatch() {
  if (location.hash && !location.hash.startsWith('#/')) return; // in-page anchor
  const path = currentPath().split('?')[0];
  const my = ++seq;
  if (current && typeof current.cleanup === 'function') {
    try { current.cleanup(); } catch { /* ignore */ }
  }
  current = null;
  if (onChange) {
    const redirect = await onChange(path);
    if (my !== seq) return;
    if (redirect && redirect !== path) { navigate(redirect, { replace: true }); return; }
  }
  for (const r of routes) {
    const m = r.re.exec(path);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      const res = await r.handler(params, path);
      const cleanup = typeof res === 'function' ? res : null;
      if (my !== seq) { if (cleanup) cleanup(); return; }
      current = { cleanup };
      return;
    }
  }
  if (notFound) notFound(path);
}

export function start() {
  window.addEventListener('hashchange', dispatch);
  dispatch();
}
