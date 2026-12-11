// レス日時の整形（ブラウザ/Node 共通の ES モジュール。import なし）。
// ISO8601(UTC) → JST の `2026/12/11(金) 12:34:56.78`（秒の小数は1/100秒、切り捨て）。
// 解釈できない入力には空文字列を返す（例外は投げない）。

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

const pad = (n, width = 2) => String(n).padStart(width, '0');

/**
 * @param {string} iso 例: '2026-12-11T03:34:56.789Z'
 * @returns {string} 例: '2026/12/11(金) 12:34:56.78'
 */
export function formatResDate(iso) {
  if (typeof iso !== 'string' || iso.trim() === '') return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms + JST_OFFSET_MS);
  const y = d.getUTCFullYear();
  if (y < 0 || y > 9999) return '';
  return `${y}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}(${WEEKDAYS[d.getUTCDay()]}) `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(Math.floor(d.getUTCMilliseconds() / 10))}`;
}
