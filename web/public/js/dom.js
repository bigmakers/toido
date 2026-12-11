// DOM helpers. Everything is built with createElement/textContent.
// Never pass user-controlled strings as HTML.

/**
 * h('div.cls#id', {attrs, on:{click}}, ...children)
 * - children: Node | string | number | null | false | arrays
 * - attrs: class, dataset, style (object), aria-*, boolean props, etc.
 */
export function h(tag, attrs, ...children) {
  let [name, ...rest] = tag.split(/(?=[.#])/);
  const el = document.createElement(name || 'div');
  for (const part of rest) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else if (part[0] === '#') el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'on') {
        for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      } else if (k === 'class') {
        for (const c of String(v).split(/\s+/)) if (c) el.classList.add(c);
      } else if (k === 'dataset') {
        Object.assign(el.dataset, v);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(el.style, v);
      } else if (k === 'text') {
        el.textContent = v;
      } else if (k in el && typeof v !== 'string' && k !== 'list') {
        el[k] = v;
      } else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') {
        el[k] = v;
      } else {
        el.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

// ---- toasts ----
export function toast(message, kind = 'info') {
  const box = document.getElementById('toasts');
  if (!box || !message) return;
  const t = h('div.toast', { class: `toast-${kind}` }, String(message));
  box.appendChild(t);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, kind === 'error' ? 6000 : 3500);
}

// ---- dialogs (native <dialog>; Esc closes) ----
export function openDialog({ title, body, actions = [], className = '', onClose, labelledBy } = {}) {
  const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const closeBtn = h('button.icon-btn.dlg-close', { type: 'button', 'aria-label': '閉じる', title: '閉じる' }, '×');
  const dlg = h('dialog.dlg', { class: className, 'aria-labelledby': labelledBy || titleId },
    h('div.dlg-head', h('h2.dlg-title', { id: titleId }, title || ''), closeBtn),
    h('div.dlg-body', body),
    actions.length ? h('div.dlg-actions', actions) : null,
  );
  closeBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { dlg.remove(); onClose && onClose(dlg.returnValue); });
  document.body.appendChild(dlg);
  dlg.showModal();
  return dlg;
}

export function confirmDialog({ title = '確認', message, okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    const ok = h('button.btn', { type: 'button', class: danger ? 'btn-danger' : 'btn-primary' }, okLabel);
    const cancel = h('button.btn.btn-ghost', { type: 'button' }, 'キャンセル');
    const dlg = openDialog({
      title,
      body: h('p.dlg-msg', message),
      actions: [cancel, ok],
      onClose: () => resolve(result),
    });
    ok.addEventListener('click', () => { result = true; dlg.close(); });
    cancel.addEventListener('click', () => dlg.close());
    cancel.focus();
  });
}

export function promptDialog({ title, label, value = '', maxLength = 200, okLabel = 'OK', placeholder = '' }) {
  return new Promise((resolve) => {
    let result = null;
    const inputId = `p-${Math.random().toString(36).slice(2, 8)}`;
    const input = h('input.input', { id: inputId, type: 'text', value, maxLength, placeholder, required: true, autocomplete: 'off' });
    const form = h('form.stack', { novalidate: true },
      h('label.label', { for: inputId }, label),
      input,
      h('div.dlg-actions',
        h('button.btn.btn-ghost', { type: 'button', on: { click: () => dlg.close() } }, 'キャンセル'),
        h('button.btn.btn-primary', { type: 'submit' }, okLabel)),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) { input.focus(); return; }
      result = v;
      dlg.close();
    });
    const dlg = openDialog({ title, body: form, onClose: () => resolve(result) });
    input.focus();
    input.select();
  });
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtDay(ymd) {
  if (!ymd) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!m) return String(ymd);
  return `${Number(m[2])}/${Number(m[3])}`;
}

export function todayYmd() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback: select a temporary textarea
    const ta = h('textarea', { readOnly: true, class: 'sr-only' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}
