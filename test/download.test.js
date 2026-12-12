/**
 * 1 つのファイルを落として、開いたファイルに書き足す部品（scripts/lib/download.js）のテスト: 転送、止まった、大きさの違い、書けない、取り消し、
 * HTTP の失敗、Retry-After
 *   npm test
 *
 * 本物の GitHub や AivisHub にはつながない。落とす先は偽の AivisHub（test/fixtures/fake-aivishub.js の plan）で、転送先の https の URL も、
 * fetch の行き先を差し替えて（test/fixtures/route-fetch.js）、そこに届ける。60 秒の待ちは、t.mock.timers で進める。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeAivisHub, fail, redirect, hold, cut, stall } = require('./fixtures/fake-aivishub');
const { closedUrl } = require('./fixtures/fake-engine');
const { routedFetch } = require('./fixtures/route-fetch');
const { STALL_TIMEOUT_MS, DownloadErrorKind, DownloadError, downloadFile, retryAfterSeconds } = require('../scripts/lib/download');

/** 本物の fetch（setUp を何回呼んでも、差し替えた fetch を重ねないため） */
const REAL_FETCH = globalThis.fetch;
/** 落とす先の場所（https。偽の AivisHub に届ける） */
const ORIGIN = 'https://download.example';
/** 落とす中身（何回かに分かれて届くよう、大きくする） */
const CONTENT = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251));
const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');

/**
 * 落とす用意をする（偽の AivisHub と、書くファイル）。返すもの:
 *   url(path)  落とす先の URL。file は書くファイル、handle は開いたもの
 *   requests() 届いた要求の path
 *   failure(options)  /file.bin を落として、投げられた DownloadError の、種類と値
 */
async function setUp(t, { plan = {}, files = { '/file.bin': CONTENT } } = {}) {
  const hub = await startFakeAivisHub(t, { samples: files, plan });
  t.mock.method(globalThis, 'fetch', routedFetch({ [ORIGIN]: hub.url }, await closedUrl(), REAL_FETCH));
  const file = path.join(h.makeWorkDir(t), 'downloaded.bin');
  const handle = await fs.promises.open(file, 'w');
  t.after(() => handle.close());
  const ctx = { file, handle, url: (target) => `${ORIGIN}${target}`, requests: () => hub.requests.map((request) => request.path) };
  ctx.failure = async ({ target = '/file.bin', size = CONTENT.length, to = handle, ...options } = {}) => {
    let error;
    await assert.rejects(downloadFile(ctx.url(target), size, to, options), (err) => {
      error = err;
      return err instanceof DownloadError;
    });
    return { ...error };
  };
  return ctx;
}

/** condition() が true になるまで、setImmediate で待つ（t.mock.timers で setTimeout を止めているとき用） */
async function waitWithMockedTimers(condition, label) {
  for (let i = 0; i < 100000 && !condition(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(condition(), `timed out: ${label}`);
}

test('downloadFile: 落としたものを全部書き、sha256 を返す。届いたバイト数を onBytes に知らせる（渡さなくてもよい）。一度に書けなくても、残りを続けて書く', async (t) => {
  const ctx = await setUp(t);
  const received = [];
  assert.equal(await downloadFile(ctx.url('/file.bin'), CONTENT.length, ctx.handle, { onBytes: (bytes) => received.push(bytes) }), sha256(CONTENT));
  assert.equal(sha256(fs.readFileSync(ctx.file)), sha256(CONTENT));
  assert.equal(received.reduce((sum, bytes) => sum + bytes, 0), CONTENT.length);

  // 毎回、頼まれた量の半分（端数は切り上げ）だけを書けるディスク
  const half = await setUp(t);
  const slow = { write: (buffer, offset, length) => half.handle.write(buffer, offset, Math.ceil(length / 2)) };
  assert.equal(await downloadFile(half.url('/file.bin'), CONTENT.length, slow), sha256(CONTENT));
  assert.equal(sha256(fs.readFileSync(half.file)), sha256(CONTENT), '欠けずに、順番どおりに書く');
});

test('downloadFile: 転送（301、302、303、307、308）をたどる。Location は、今の URL からの相対でもよい。5 回までたどる', async (t) => {
  const plan = {
    '/hop1': redirect(`${ORIGIN}/hop2`, 301),
    '/hop2': redirect('/hop3', 302),
    '/hop3': redirect('hop4', 303),
    '/hop4': redirect(`${ORIGIN}/hop5`, 307),
    '/hop5': redirect(`${ORIGIN}/file.bin`, 308),
  };
  const ctx = await setUp(t, { plan });
  assert.equal(await downloadFile(ctx.url('/hop1'), CONTENT.length, ctx.handle), sha256(CONTENT));
  assert.deepEqual(ctx.requests(), ['/hop1', '/hop2', '/hop3', '/hop4', '/hop5', '/file.bin'], 'ちょうど 5 回');
});

test('downloadFile: 転送先が https でない、Location がない、転送が 5 回を超えたら、たどらずに redirect の失敗にする。転送でない 3xx は http の失敗', async (t) => {
  // [説明, /file.bin の応え, 失敗, 届いた要求の数]
  const cases = [
    [
      '転送先が http',
      redirect('http://download.example/file.bin'),
      { kind: 'redirect', redirect: 'notHttps', protocol: 'http:', reason: '転送先が https でない（http:）' },
      1,
    ],
    [
      '転送先が file',
      redirect('file:///etc/hosts'),
      { kind: 'redirect', redirect: 'notHttps', protocol: 'file:', reason: '転送先が https でない（file:）' },
      1,
    ],
    ['Location がない', redirect(null, 302), { kind: 'redirect', redirect: 'noLocation', status: 302, reason: 'HTTP 302 で、転送先（Location）がない' }, 1],
    ['ずっと転送する', redirect(`${ORIGIN}/file.bin`), { kind: 'redirect', redirect: 'tooMany', limit: 5, reason: '転送が 5 回を超えた' }, 6],
    ['304', redirect(`${ORIGIN}/other`, 304), { kind: 'http', status: 304, retryAfter: null }, 1],
  ];
  for (const [label, answer, failure, requests] of cases) {
    const ctx = await setUp(t, { plan: { '/file.bin': answer } });
    assert.deepEqual(await ctx.failure(), failure, label);
    assert.equal(ctx.requests().length, requests, label);
    assert.equal(fs.statSync(ctx.file).size, 0, `${label}: 何も書かない`);
  }
});

test('downloadFile: 2xx でない答えは http の失敗。Retry-After があれば、その値をそのまま添える（なければ null）。転送のあとの答えも同じ', async (t) => {
  // [説明, 応え方の表, 失敗]
  const cases = [
    ['500', { '/file.bin': fail(500) }, { kind: 'http', status: 500, retryAfter: null }],
    ['429 と秒数', { '/file.bin': fail(429, { 'Retry-After': '30' }) }, { kind: 'http', status: 429, retryAfter: '30' }],
    [
      '転送のあとの 429 と HTTP の日付',
      { '/file.bin': redirect(`${ORIGIN}/real`), '/real': fail(429, { 'Retry-After': 'Sat, 12 Dec 2026 00:00:00 GMT' }) },
      { kind: 'http', status: 429, retryAfter: 'Sat, 12 Dec 2026 00:00:00 GMT' },
    ],
  ];
  for (const [label, plan, failure] of cases) {
    const ctx = await setUp(t, { plan });
    assert.deepEqual(await ctx.failure(), failure, label);
  }
});

test('downloadFile: 2xx でない答えと転送の答えの本文は、読まずに捨てる（つないだ線を放す）', async (t) => {
  // [説明, 答え, 失敗の種類]
  const cases = [
    ['失敗', { status: 503 }, DownloadErrorKind.HTTP],
    ['転送', { status: 307 }, DownloadErrorKind.REDIRECT],
  ];
  for (const [label, init, kind] of cases) {
    let cancelled = 0;
    // 終わらない本文（捨てなければ、つないだ線が残る）
    const body = new ReadableStream({
      cancel() {
        cancelled += 1;
      },
    });
    t.mock.method(globalThis, 'fetch', async () => new Response(body, init));
    await assert.rejects(downloadFile('https://hub.example/file.bin', 1, null), { kind }, label);
    assert.equal(cancelled, 1, label);
  }
});

test('downloadFile: 答えの本文を捨てられなくても、network の失敗に変えない。2xx でない答えは状態の番号と Retry-After、転送の答えは転送の失敗を知らせ、転送先があればたどる', async (t) => {
  /** 本文を捨てられない（cancel() が失敗する）答え */
  const uncancellable = (status, headers = {}) => {
    const body = new ReadableStream({
      cancel() {
        throw h.fsError('ECONNRESET');
      },
    });
    return new Response(body, { status, headers });
  };
  // [説明, 答え, 失敗]
  const cases = [
    ['429', uncancellable(429, { 'Retry-After': '30' }), { kind: 'http', status: 429, retryAfter: '30' }],
    ['転送先がない', uncancellable(307), { kind: 'redirect', reason: 'HTTP 307 で、転送先（Location）がない', redirect: 'noLocation', status: 307 }],
  ];
  for (const [label, answer, failure] of cases) {
    const ctx = await setUp(t);
    t.mock.method(globalThis, 'fetch', async () => answer);
    assert.deepEqual(await ctx.failure(), failure, label);
  }

  const ctx = await setUp(t);
  const routed = globalThis.fetch;
  const entry = ctx.url('/entry');
  const redirecting = { [entry]: async () => uncancellable(307, { Location: ctx.url('/file.bin') }) };
  t.mock.method(globalThis, 'fetch', (input, options) => h.lookup(redirecting, String(input), routed)(input, options));
  assert.equal(await downloadFile(entry, CONTENT.length, ctx.handle), sha256(CONTENT), '転送先をたどる');
});

test('downloadFile: 60 秒のあいだ何も届かなければ stalled。答え（転送も）や中身が届くたびに、数え直す', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(STALL_TIMEOUT_MS, 60 * 1000);
  const half = CONTENT.length / 2;
  // [説明, 1 つ目の要求に、59.999 秒たってから返す応え, そのあとに届いたと分かること（受け取ったバイト数と、届いた要求の数）]
  const cases = [
    ['転送のあとで、答えが来ない', redirect(`${ORIGIN}/real`), 0, 2],
    ['中身の途中で止まった', stall(CONTENT), half, 1],
  ];
  for (const [label, answer, bytes, requests] of cases) {
    let open;
    const opened = new Promise((resolve) => {
      open = resolve;
    });
    const ctx = await setUp(t, { plan: { '/file.bin': (args) => opened.then(() => answer(args)), '/real': hold } });
    let received = 0;
    const running = h.track(
      ctx.failure({
        onBytes: (count) => {
          received += count;
        },
      }),
    );
    /** 59.999 秒進めて、まだ待っていることを確かめる */
    const almost = async (step) => {
      t.mock.timers.tick(STALL_TIMEOUT_MS - 1);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(running.settled, false, `${label}: ${step}`);
    };
    await waitWithMockedTimers(() => ctx.requests().length === 1, `${label}: 問い合わせる`);
    await almost('答えを 60 秒までは待つ');
    open();
    await waitWithMockedTimers(() => received === bytes && ctx.requests().length === requests, `${label}: 届く`);
    await almost('届いてから、また 60 秒までは待つ');
    t.mock.timers.tick(1);
    assert.deepEqual(await running.promise, { kind: 'stalled' }, label);
  }
});

test('downloadFile: つながらない、途中で切れたときは network の失敗で、わけ（reason）を添える', async (t) => {
  const refused = await setUp(t);
  t.mock.method(globalThis, 'fetch', routedFetch({}, await closedUrl(), REAL_FETCH));
  const { kind, reason } = await refused.failure();
  assert.equal(kind, 'network');
  assert.match(reason, /ECONNREFUSED/);

  const broken = await setUp(t, { plan: { '/file.bin': cut(CONTENT) } });
  const failure = await broken.failure();
  assert.equal(failure.kind, 'network');
  assert.notEqual(failure.reason, '', '途中で切れたわけ');

  // fetch の失敗は TypeError であることだけが決まっていて、理由（cause）が付くとは限らない
  const noCause = await setUp(t);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed');
  });
  assert.deepEqual(await noCause.failure(), { kind: 'network', reason: 'fetch failed' });
});

test('downloadFile: 落とした大きさが、決めた大きさと違えば size の失敗（少なくても、多くても）', async (t) => {
  for (const expected of [CONTENT.length + 1, CONTENT.length - 1]) {
    const ctx = await setUp(t);
    assert.deepEqual(await ctx.failure({ size: expected }), { kind: 'size', actual: CONTENT.length, expected });
  }
});

test('downloadFile: ディスクの空きがなくなったら diskFull、ほかの理由で書けなければ write。1 回の書き込みで 1 バイトも進まなければ、書き続けずに write（noProgress）', async (t) => {
  const throwing = (code) => ({
    write: async () => {
      throw h.fsError(code);
    },
  });
  // [説明, 書く先, 失敗]
  const cases = [
    ['ENOSPC', throwing('ENOSPC'), { kind: 'diskFull' }],
    ['EIO', throwing('EIO'), { kind: 'write', reason: 'EIO: injected by test' }],
    ['進まない', { write: async () => ({ bytesWritten: 0 }) }, { kind: 'write', reason: '1 回の書き込みで、1 バイトも進まなかった', noProgress: true }],
  ];
  for (const [label, to, failure] of cases) {
    const ctx = await setUp(t);
    assert.deepEqual(await ctx.failure({ to }), failure, label);
  }
});

test('downloadFile: signal でやめたら、どこまで進んでいても aborted（先にやめていれば、問い合わせない。答えを待つ途中、中身の途中、最後の書き込みの途中）', async (t) => {
  const before = await setUp(t);
  assert.deepEqual(await before.failure({ signal: AbortSignal.abort() }), { kind: 'aborted' });
  assert.deepEqual(before.requests(), [], '先にやめていれば、問い合わせない');

  // [説明, 応え方の表, やめるときまでに受け取るバイト数]
  const cases = [
    ['答えを待つ途中', { '/file.bin': hold }, 0],
    ['中身の途中', { '/file.bin': stall(CONTENT) }, CONTENT.length / 2],
  ];
  for (const [label, plan, bytes] of cases) {
    const ctx = await setUp(t, { plan });
    const abort = new AbortController();
    let received = 0;
    const failure = ctx.failure({
      signal: abort.signal,
      onBytes: (count) => {
        received += count;
      },
    });
    await h.waitFor(() => received === bytes && ctx.requests().length === 1, 5000, label);
    abort.abort();
    assert.deepEqual(await failure, { kind: 'aborted' }, label);
  }

  // 全部届き終えて、つないだ線ももう閉じているときの、最後の書き込みの途中でやめた（大きさは合っていても、やめたことにする）
  const writing = await setUp(t);
  t.mock.method(globalThis, 'fetch', async () => new Response('small'));
  const abort = new AbortController();
  const to = {
    write: async (_buffer, _offset, length) => {
      abort.abort();
      return { bytesWritten: length };
    },
  };
  assert.deepEqual(await writing.failure({ size: 5, to, signal: abort.signal }), { kind: 'aborted' });
});

test('downloadFile: やめなかった signal には、終わったあとに何も残さない。種類の名前は、DownloadErrorKind のとおり', async (t) => {
  const ctx = await setUp(t);
  const { signal } = new AbortController();
  const added = t.mock.method(signal, 'addEventListener');
  const removed = t.mock.method(signal, 'removeEventListener');
  await downloadFile(ctx.url('/file.bin'), CONTENT.length, ctx.handle, { signal });
  const listenersOf = (method) => method.mock.calls.map(({ arguments: [name, listener] }) => [name, listener]);
  assert.equal(added.mock.callCount(), 1);
  assert.deepEqual(listenersOf(removed), listenersOf(added), '付けたものを外す');
  assert.deepEqual(Object.values(DownloadErrorKind), ['http', 'redirect', 'stalled', 'network', 'size', 'diskFull', 'write', 'aborted']);
});

test('retryAfterSeconds: 秒数ならその秒数、HTTP の日付（IMF-fixdate、RFC 850、asctime の 3 つの形）なら今からの秒数（切り上げ。過ぎていれば 0）。ない、読めないときは null', (t) => {
  const now = Date.UTC(2026, 11, 12, 0, 0, 0);
  // [説明, 値, 秒数]
  const cases = [
    ['秒数', '30', 30],
    ['0 秒', '0', 0],
    ['前後に空白', ' 120 ', 120],
    ['IMF-fixdate', 'Sat, 12 Dec 2026 00:01:30 GMT', 90],
    ['RFC 850', 'Saturday, 12-Dec-26 00:01:30 GMT', 90],
    ['asctime（時間帯がない）', 'Sat Dec 12 00:01:30 2026', 90],
    ['asctime（1 桁の日）', 'Sun Dec  6 00:00:00 2026', 0],
    ['過ぎた日付', 'Fri, 11 Dec 2026 23:59:59 GMT', 0],
    ['ちょうど今', 'Sat, 12 Dec 2026 00:00:00 GMT', 0],
    ['ない', null, null],
    ['undefined', undefined, null],
    ['空', '', null],
    ['負の数', '-5', null],
    ['小数', '1.5', null],
    ['言葉', 'soon', null],
    ['ISO 8601 の日付（HTTP の日付でない）', '2026-12-12T00:01:30Z', null],
    ['曜日で始まるが、日付でない', 'Sat, nonsense', null],
  ];
  for (const [label, value, seconds] of cases) assert.equal(retryAfterSeconds(value, now), seconds, label);
  assert.equal(retryAfterSeconds('Sat, 12 Dec 2026 00:01:30 GMT', now + 500), 90, '1 秒に満たない分は切り上げる（早く頼み直さない）');
  // now を渡さなければ、今の時刻で決める
  t.mock.timers.enable({ apis: ['Date'], now });
  assert.equal(retryAfterSeconds('Sat, 12 Dec 2026 00:01:30 GMT'), 90);
});
