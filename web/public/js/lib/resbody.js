// 掲示板のレス本文を安全なHTMLに変換する（ブラウザ/Node 共通の ES モジュール。import なし）。
//
// 1. 全文をHTMLエスケープ（& < > " '）
// 2. エスケープ済みテキスト上で >>N / >>N-M をアンカーに、http(s):// URL をリンクに（1パスで処理）
// 3. 改行を <br> に
// http/https 以外のスキーム（javascript: 等）は絶対にリンク化しない。

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTMLエスケープ。 */
export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

// エスケープ後の文字列に対して適用する。
// - URL: ASCII のURL文字のみ。'&' は '&amp;' の形でだけ許す（&quot; &lt; &gt; &#39; でURLは終わる）。
//   括弧・引用符・空白・非ASCII（日本語など）でURLは終わる。
// - アンカー: &gt;&gt; + 1〜4桁、任意で -1〜4桁。直後に数字が続く場合（5桁以上）はアンカーにしない。
const TOKEN = /(https?:\/\/(?:&amp;|[A-Za-z0-9\-._~:/?#[\]@!$%+=,;*])+)|&gt;&gt;([0-9]{1,4})(?:-([0-9]{1,4}))?(?![0-9])/g;
const TRAILING = '.,!?:;';

function linkUrl(url) {
  // 末尾の句読点はURLに含めない（ただし &amp; の ; は残す）
  let tail = '';
  while (url.length > 0 && TRAILING.includes(url[url.length - 1]) && !url.endsWith('&amp;')) {
    tail = url[url.length - 1] + tail;
    url = url.slice(0, -1);
  }
  if (/^https?:\/\/$/.test(url)) return url + tail;
  return `<a href="${url}" rel="noopener noreferrer nofollow" target="_blank">${url}</a>${tail}`;
}

function linkAnchor(match, from, to) {
  const n = Number(from);
  const m = to === undefined ? n : Number(to);
  if (n < 1 || m < 1) return match;
  return `<a class="anchor" data-from="${n}" data-to="${m}" href="#r${n}">${match}</a>`;
}

/**
 * @param {string} text レス本文（プレーンテキスト）
 * @returns {string} innerHTML に入れてよい安全なHTML
 */
export function renderPostBody(text) {
  if (text === null || text === undefined) return '';
  const escaped = escapeHtml(text);
  const linked = escaped.replace(TOKEN, (match, url, from, to) => (url ? linkUrl(url) : linkAnchor(match, from, to)));
  return linked.replace(/\r\n|\r|\n/g, '<br>');
}
