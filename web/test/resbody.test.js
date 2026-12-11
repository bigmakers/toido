// public/js/lib/resbody.js（renderPostBody）のテスト。XSS ケースを含む。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { renderPostBody } from '../public/js/lib/resbody.js';

const A = (n, m = n, text = `&gt;&gt;${n}`) => `<a class="anchor" data-from="${n}" data-to="${m}" href="#r${n}">${text}</a>`;
const L = (url) => `<a href="${url}" rel="noopener noreferrer nofollow" target="_blank">${url}</a>`;

// 出力に許されるタグ（これ以外のタグ・生の引用符があればNG）
const ALLOWED_TAG = /<a class="anchor" data-from="\d+" data-to="\d+" href="#r\d+">|<a href="https?:\/\/[^"<>\s]+" rel="noopener noreferrer nofollow" target="_blank">|<\/a>|<br>/g;

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** 安全性の検査: 許可タグを除くと <, >, ", ' が残らず、テキストは元の入力（改行除く）に戻る。 */
function assertSafe(input) {
  const out = renderPostBody(input);
  assert.equal(typeof out, 'string');
  const stripped = out.replace(ALLOWED_TAG, '');
  assert.doesNotMatch(stripped, /[<>"']/, `危険な文字が残っている: ${out}`);
  assert.doesNotMatch(stripped, /&(?!amp;|lt;|gt;|quot;|#39;)/, `生の & が残っている: ${out}`);
  assert.equal(unescape(stripped), input.replace(/\r\n|\r|\n/g, ''), '本文が欠落・改変されている');
  for (const m of out.matchAll(/href="([^"]*)"/g)) {
    assert.match(m[1], /^(https?:\/\/|#r\d+$)/, `許可されないhref: ${m[1]}`);
  }
  for (const tag of out.match(/<[^>]*>/g) || []) assert.doesNotMatch(tag, /\son\w+=/i, `イベント属性: ${tag}`);
  return out;
}

const XSS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "'><svg onload=alert(1)>",
  'javascript:alert(1)',
  'JaVaScRiPt:alert(document.cookie)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:msgbox(1)',
  'http://example.com/"onmouseover="alert(1)',
  "http://example.com/'onmouseover='alert(1)",
  'http://example.com/<script>alert(1)</script>',
  'https://x.test/?q="><img src=x onerror=alert(1)>',
  'http://"onfocus="alert(1)" autofocus="',
  '>>1"><script>alert(1)</script>',
  '>>1 onmouseover=alert(1)',
  '<a href="javascript:alert(1)">click</a>',
  '&lt;script&gt;alert(1)&lt;/script&gt;',
  '&#x3C;script&#x3E;',
  '</a><script>alert(1)</script>',
  'http://example.com/&quot;onmouseover=alert(1)',
  '<<>>"\'&&;',
  '\u0000<script>',
  'http://example.com/\nonclick=alert(1)',
];

describe('renderPostBody: 安全性', () => {
  for (const input of XSS) {
    test(`XSS: ${JSON.stringify(input)}`, () => {
      const out = assertSafe(input);
      assert.doesNotMatch(out, /<script/i);
      assert.doesNotMatch(out, /<img|<svg/i);
      assert.doesNotMatch(out, /href="(?:javascript|data|vbscript):/i);
    });
  }

  test('javascript: 等は一切リンク化しない', () => {
    for (const s of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'ftp://example.com/', 'file:///etc/passwd', '//evil.example/']) {
      assert.doesNotMatch(renderPostBody(s), /<a /, s);
    }
  });

  test('エスケープの基本', () => {
    assert.equal(renderPostBody(`<b>"太字"</b> & 'x'`), '&lt;b&gt;&quot;太字&quot;&lt;/b&gt; &amp; &#39;x&#39;');
    assert.equal(renderPostBody('&amp;'), '&amp;amp;');
  });

  test('引用符の属性破りは href の外に出ない', () => {
    const out = renderPostBody('http://example.com/a"onmouseover="alert(1)');
    assert.equal(out, `${L('http://example.com/a')}&quot;onmouseover=&quot;alert(1)`);
  });

  test('空・null・undefined', () => {
    assert.equal(renderPostBody(''), '');
    assert.equal(renderPostBody(null), '');
    assert.equal(renderPostBody(undefined), '');
  });

  test('ランダム入力でも安全', () => {
    const chars = ['<', '>', '"', "'", '&', 'a', '1', '-', ':', '/', 'h', 't', 'p', 's', '\n', ' ', '#', ';', '>>', 'http://', 'https://x.y/', 'javascript:', 'あ'];
    let seed = 42;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let i = 0; i < 500; i++) {
      let s = '';
      const len = rnd() % 30;
      for (let j = 0; j < len; j++) s += chars[rnd() % chars.length];
      assertSafe(s);
    }
  });
});

describe('renderPostBody: 改行', () => {
  test('\\n, \\r\\n, \\r を <br> に', () => {
    assert.equal(renderPostBody('a\nb\r\nc\rd'), 'a<br>b<br>c<br>d');
    assert.equal(renderPostBody('\n\n'), '<br><br>');
  });
});

describe('renderPostBody: アンカー', () => {
  test('>>N', () => {
    assert.equal(renderPostBody('>>12'), A(12));
    assert.equal(renderPostBody('>>1 乙'), `${A(1)} 乙`);
    assert.equal(renderPostBody('それな>>3'), `それな${A(3)}`);
  });

  test('>>N-M', () => {
    assert.equal(renderPostBody('>>12-15'), A(12, 15, '&gt;&gt;12-15'));
  });

  test('複数・改行混在', () => {
    assert.equal(renderPostBody('>>1\n>>2-3 了解'), `${A(1)}<br>${A(2, 3, '&gt;&gt;2-3')} 了解`);
  });

  test('エスケープ後のテキスト上で動く（> は &gt; になる）', () => {
    const out = renderPostBody('<>>5');
    assert.equal(out, `&lt;${A(5)}`);
    assert.equal(renderPostBody('>>>5'), `&gt;${A(5)}`);
  });

  test('アンカーにならないもの', () => {
    assert.equal(renderPostBody('>>'), '&gt;&gt;');
    assert.equal(renderPostBody('>>abc'), '&gt;&gt;abc');
    assert.equal(renderPostBody('> >1'), '&gt; &gt;1');
    assert.equal(renderPostBody('>1'), '&gt;1');
    assert.equal(renderPostBody('>>0'), '&gt;&gt;0');
    assert.equal(renderPostBody('>>12345'), '&gt;&gt;12345');
  });

  test('先頭ゼロは数値に正規化', () => {
    assert.equal(renderPostBody('>>007'), A(7, 7, '&gt;&gt;007'));
  });
});

describe('renderPostBody: URL リンク', () => {
  test('http / https', () => {
    assert.equal(renderPostBody('http://example.com'), L('http://example.com'));
    assert.equal(renderPostBody('見て https://example.com/path?a=1 これ'), `見て ${L('https://example.com/path?a=1')} これ`);
  });

  test('& を含むURLは &amp; のまま href に入る', () => {
    assert.equal(renderPostBody('https://example.com/?a=1&b=2'), L('https://example.com/?a=1&amp;b=2'));
  });

  test('末尾の句読点は含めない', () => {
    assert.equal(renderPostBody('https://example.com.'), `${L('https://example.com')}.`);
    assert.equal(renderPostBody('https://example.com/a, b'), `${L('https://example.com/a')}, b`);
    assert.equal(renderPostBody('https://example.com/?q=1!?'), `${L('https://example.com/?q=1')}!?`);
    assert.equal(renderPostBody('https://example.com/?a=1&b=2.'), `${L('https://example.com/?a=1&amp;b=2')}.`);
  });

  test('日本語が続いたらそこでURLは終わる', () => {
    assert.equal(renderPostBody('https://example.com/abcを見て'), `${L('https://example.com/abc')}を見て`);
    assert.equal(renderPostBody('https://example.com/。'), `${L('https://example.com/')}。`);
  });

  test('括弧・引用符・タグ文字でURLは終わる', () => {
    assert.equal(renderPostBody('(https://example.com/x)'), `(${L('https://example.com/x')})`);
    assert.equal(renderPostBody('<https://example.com/x>'), `&lt;${L('https://example.com/x')}&gt;`);
    assert.equal(renderPostBody('"https://example.com/x"'), `&quot;${L('https://example.com/x')}&quot;`);
  });

  test('スキームだけはリンクにしない', () => {
    assert.equal(renderPostBody('http://'), 'http://');
  });

  test('URL とアンカーと改行の組み合わせ', () => {
    const out = renderPostBody('>>1 https://example.com/#frag\nhttp://a.test/?x=>>2');
    assert.equal(out, `${A(1)} ${L('https://example.com/#frag')}<br>${L('http://a.test/?x=')}${A(2)}`);
  });

  test('#r の href のアンカーは URL にならない', () => {
    assert.doesNotMatch(renderPostBody('>>5'), /target="_blank"/);
  });
});
