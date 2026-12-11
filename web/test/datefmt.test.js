// public/js/lib/datefmt.js（formatResDate）のテスト。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { formatResDate } from '../public/js/lib/datefmt.js';

describe('formatResDate', () => {
  test('UTC → JST、曜日、1/100秒', () => {
    assert.equal(formatResDate('2026-12-11T03:34:56.789Z'), '2026/12/11(金) 12:34:56.78');
  });

  test('JST で日付が繰り上がる', () => {
    assert.equal(formatResDate('2026-12-10T15:00:00.000Z'), '2026/12/11(金) 00:00:00.00');
    assert.equal(formatResDate('2026-12-10T14:59:59.999Z'), '2026/12/10(木) 23:59:59.99');
  });

  test('年またぎ・うるう日', () => {
    assert.equal(formatResDate('2026-12-31T15:00:00.000Z'), '2027/01/01(金) 00:00:00.00');
    assert.equal(formatResDate('2028-02-28T16:05:09.050Z'), '2028/02/29(火) 01:05:09.05');
  });

  test('全曜日', () => {
    const expected = ['日', '月', '火', '水', '木', '金', '土'];
    // 2026-12-06 は日曜日（JST）
    for (let i = 0; i < 7; i++) {
      const day = String(6 + i).padStart(2, '0');
      assert.equal(formatResDate(`2026-12-${day}T01:00:00.000Z`), `2026/12/${day}(${expected[i]}) 10:00:00.00`);
    }
  });

  test('ミリ秒なし・オフセット付きの ISO も受け付ける', () => {
    assert.equal(formatResDate('2026-01-01T00:00:00Z'), '2026/01/01(木) 09:00:00.00');
    assert.equal(formatResDate('2026-01-01T09:00:00+09:00'), '2026/01/01(木) 09:00:00.00');
  });

  test('ゼロ埋め', () => {
    assert.equal(formatResDate('2026-03-04T21:02:03.004Z'), '2026/03/05(木) 06:02:03.00');
  });

  test('不正な入力は空文字列（例外を投げない）', () => {
    for (const v of ['', 'not a date', null, undefined, 123, {}, '<script>alert(1)</script>']) {
      assert.equal(formatResDate(v), '');
    }
  });
});
