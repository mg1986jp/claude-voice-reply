/**
 * AivisHub の声を DL してエンジンに入れる処理（scripts/hub/installer.js）のテスト: 手順ごとの成功、失敗の種類ごとの英語の文、
 * 入れた記録（hub/installed.json）を書くときと書かないとき、記録の印（installed.json.lock）、取り消し、途中のファイルの片付け
 *   npm test
 *
 * 本物の AivisHub にも、本物のエンジンにもつながない。fetch の行き先を差し替え（test/fixtures/route-fetch.js）、AivisHub への要求は
 * 偽の AivisHub（test/fixtures/fake-aivishub.js）に、エンジンへの要求は偽のエンジン（test/fixtures/fake-engine.js）に届ける。
 * 待ち時間の上限は、t.mock.timers と、AbortSignal.timeout の差し替えで進める。/speakers を問い合わせる間隔は、待たずに飛ばす（skipWaits()）。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const h = require('./helpers');
const aivishub = require('./fixtures/fake-aivishub');
const { startFakeEngine, closedUrl, ...fakeEngine } = require('./fixtures/fake-engine');
const { routedFetch } = require('./fixtures/route-fetch');
const { findEngine } = require('../scripts/engines/catalog');
const { InstallStep, InstallFailure, installHubModel, partialFileOf } = require('../scripts/hub/installer');

const ENGINE = findEngine('aivisspeech');
/** 本物の fetch（setUp を何回呼んでも、差し替えた fetch を重ねないため） */
const REAL_FETCH = globalThis.fetch;
const HUB_API = 'https://api.aivis-project.com';
const ENGINE_ORIGIN = `http://127.0.0.1:${ENGINE.port}`;
const INSTALL_PATH = '/aivm_models/install';

/** 入れる声（コハク。話者は 2 人で、スタイルは 2 つと 1 つ） */
const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const CONTENT = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 253));
const SPEAKERS = [
  { uuid: 'spk-a', name: 'コハク', styles: ['ノーマル', 'ひそひそ'] },
  { uuid: 'spk-b', name: 'サンゴ', styles: ['ノーマル'] },
];
/** 入れたあとに、エンジンの /speakers に出る話者 */
const ENGINE_SPEAKERS = SPEAKERS.map((speaker, n) => ({ name: speaker.name, speaker_uuid: speaker.uuid, styles: [{ name: 'ノーマル', id: 100 + n }] }));
const DETAILS = aivishub.hubDetails({ uuid: UUID, name: 'コハク', content: CONTENT, speakers: SPEAKERS });
/** 同じ係で、続けて入れる声（話者はコハクと同じ） */
const NEXT_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const NEXT_DETAILS = aivishub.hubDetails({ uuid: NEXT_UUID, name: '次の声', content: CONTENT, speakers: SPEAKERS });
const DETAILS_PATH = aivishub.detailsPath(UUID);
const DOWNLOAD_PATH = aivishub.downloadPath(UUID);
const FILE_PATH = aivishub.filePath(UUID);

/**
 * 入れる用意をする（データフォルダ、コハクと次の声のある偽の AivisHub、偽のエンジン）。返すもの:
 *   dataDir, hub, engine, routes（origin から偽物への表。途中で書き換えてよい）, progress（onProgress で届いたもの）
 *   partial   DL の途中のファイル。record() は入れた記録の models（なければ null）、hubFiles() は hub フォルダの中身
 *   lockFile  入れた記録の印
 *   run(options)  installHubModel() を呼ぶ（初期値はコハク）
 * @param {object} options  details（声の情報の答え）、hubPlan と enginePlan（応え方）、installs（入れたあとに /speakers に足す話者）、
 *   freeBytes（ディスクの空き）
 */
async function setUp(t, { details = DETAILS, hubPlan = {}, enginePlan = {}, installs = ENGINE_SPEAKERS, freeBytes = CONTENT.length * 2 } = {}) {
  const dataDir = h.makeWorkDir(t);
  const hub = await aivishub.startFakeAivisHub(t, {
    details: { [UUID]: details, [NEXT_UUID]: NEXT_DETAILS },
    files: { [UUID]: CONTENT, [NEXT_UUID]: CONTENT },
    plan: hubPlan,
  });
  const engine = await startFakeEngine(t, { installs, plan: enginePlan });
  const routes = { [HUB_API]: hub.url, [aivishub.DOWNLOAD_ORIGIN]: hub.url, [ENGINE_ORIGIN]: engine.url };
  t.mock.method(globalThis, 'fetch', routedFetch(routes, await closedUrl(), REAL_FETCH));
  t.mock.method(fs, 'statfsSync', () => ({ bavail: freeBytes, bsize: 1 }));
  const recordFile = path.join(dataDir, 'hub', 'installed.json');
  const ctx = { dataDir, hub, engine, routes, progress: [], partial: partialFileOf(dataDir, UUID), lockFile: `${recordFile}.lock` };
  ctx.record = () => h.lookup({ false: () => null }, String(fs.existsSync(recordFile)), () => JSON.parse(fs.readFileSync(recordFile, 'utf8')).models)();
  ctx.hubFiles = () => fs.readdirSync(path.join(dataDir, 'hub'));
  ctx.hubRequests = () => hub.requests.map((request) => request.path);
  ctx.run = (options = {}) =>
    installHubModel({ uuid: UUID, styleIndex: 0, engine: ENGINE, env: {}, dataDir, onProgress: (step) => ctx.progress.push(step), ...options });
  return ctx;
}

/**
 * condition() が true になるまで、setImmediate で待つ（t.mock.timers で setTimeout を止めているとき用）。
 * 待つ上限は、回数ではなく本物の時間で数える（偽のサーバーへの要求が遅れても、届くまで待つため）
 */
async function waitWithMockedTimers(condition, label) {
  const end = performance.now() + 10 * 1000;
  while (!condition() && performance.now() < end) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(condition(), `timed out: ${label}`);
}

/**
 * delayMs の待ち（setTimeout）だけを、待たずにすぐ終わらせ、そのぶん時刻（Date.now()）を進める。ほかの待ちと時刻は、本物のまま。
 * 偽のサーバーとの本物の通信の間は、時刻を速く進めないので、通信が遅れても、答えを待つ上限や締め切りが先に過ぎない。
 * 返すもの: count()  待たずに終わらせた回数
 */
function skipWaits(t, delayMs) {
  const realSetTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  let skipped = 0;
  const skip = (callback) =>
    realSetTimeout(() => {
      skipped += 1;
      callback();
    }, 0);
  t.mock.method(Date, 'now', () => realNow() + skipped * delayMs);
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => h.lookup({ [delayMs]: skip }, ms, realSetTimeout)(callback, ms, ...args));
  return { count: () => skipped };
}

/**
 * 時刻（Date）だけを速く進めながら、running（h.track() したもの）が終わるまで待つ。印を待つ上限（Date で数える）を過ぎさせるテストと、
 * 同じ相手に続けて何度もつなぐテストで使う。setTimeout は止めない。止めて速く進めると、偽のサーバーとの本物の通信が少し遅れただけで、
 * 答えを待つ上限（setTimeout で数える）が先に過ぎるため。Node.js の止めた時計が、fetch の中のタイマーを片付けるときに例外を投げることもある。
 * Date を止めている間は、ctx.run() をそのまま待たずに、これで待つ（時刻が進まないと、印を待つ上限が来ず、終わらないことがあるため）
 */
async function finishWithFastDate(t, running) {
  for (let i = 0; i < 1000 && !running.settled; i += 1) {
    t.mock.timers.tick(100);
    await h.sleep(10);
  }
  assert.ok(running.settled, '終わらない');
  return running.value;
}

/** path への要求だけ、respond() の答えを返すようにする（ほかは、setUp() の偽物に届ける） */
function answerAt(t, target, respond) {
  const routed = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => h.lookup({ [target]: respond }, new URL(input).pathname, () => routed(input, options))());
}

/** 本文を捨てるとき（cancel()）に onCancel を呼ぶ、429（30 秒後）の答え */
const busyAnswer = (onCancel) => async () => new Response(new ReadableStream({ cancel: onCancel }), { status: 429, headers: { 'Retry-After': '30' } });

/** 失敗の結果 */
const failed = (reason, message, rest = {}) => ({ outcome: 'failed', reason, message, recordError: null, leftover: null, ...rest });
/** 進み具合の段の並び（続けて同じ段は 1 つにまとめる） */
const steps = (progress) => progress.map(({ step }) => step).filter((step, i, all) => step !== all[i - 1]);

test('installHubModel: 声の情報を取り、DL して照らし、エンジンに multipart の file で渡し、記録を書き、/speakers に出たら、途中のファイルを消して done', async (t) => {
  const ctx = await setUp(t);
  const before = Date.now();
  // styleIndex は、話者ごとのスタイルを並んだ順につないで数える（2 番目は、2 人目の話者のスタイル）
  assert.deepEqual(await ctx.run({ styleIndex: 2 }), {
    outcome: 'done',
    target: { speakerUuid: 'spk-b', styleName: 'ノーマル' },
    name: 'コハク',
    recordError: null,
    leftover: null,
  });
  assert.deepEqual(ctx.hubRequests(), [DETAILS_PATH, DOWNLOAD_PATH, FILE_PATH], 'DL の入り口は、model_type=AIVMX で頼む（ほかは 404）');
  assert.equal(ctx.engine.received.length, 1);
  assert.equal(ctx.engine.received[0].name, `${UUID}.aivmx`);
  assert.ok(ctx.engine.received[0].content.equals(CONTENT), '落としたものを、そのまま渡す');
  const [{ installedAt, ...entry }, ...others] = ctx.record();
  assert.deepEqual([entry, others], [{ uuid: UUID, name: 'コハク', version: '1.0.0' }, []]);
  assert.ok(Date.parse(installedAt) >= before - 1000 && Date.parse(installedAt) <= Date.now() + 1000, `入れた時刻: ${installedAt}`);
  assert.deepEqual(ctx.hubFiles(), ['installed.json'], '途中のファイルも、書くときの別の名前のファイルも残さない');
  assert.deepEqual(steps(ctx.progress), [InstallStep.DOWNLOADING, InstallStep.VERIFYING, InstallStep.INSTALLING]);
  assert.deepEqual(ctx.progress[0], { step: 'downloading', downloaded: 0, total: CONTENT.length });
  assert.deepEqual(ctx.progress.at(-1), { step: 'installing', downloaded: CONTENT.length, total: CONTENT.length });
});

test('installHubModel: onProgress を渡さなくても入れられる。DL している間の進み具合は、500 ミリ秒より短い間には知らせない', async (t) => {
  const ctx = await setUp(t);
  assert.equal((await ctx.run({ onProgress: undefined })).outcome, 'done');

  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const fixed = await setUp(t);
  await fixed.run();
  const downloading = fixed.progress.filter(({ step }) => step === 'downloading').map(({ downloaded }) => downloaded);
  assert.equal(downloading.length, 2, '始まりと、初めて届いたとき（時計が進まない間は、それだけ）');
  assert.equal(downloading[0], 0);
  assert.ok(downloading[1] > 0);
});

test('installHubModel: 焦点を置くのは、開いていたスタイル。そのスタイルがなければ最初の話者（スタイルは決めない）、話者がいなければ null', async (t) => {
  // [説明, 声の情報の話者, styleIndex, 焦点]
  const cases = [
    ['開いていたスタイル', SPEAKERS, 1, { speakerUuid: 'spk-a', styleName: 'ひそひそ' }],
    ['番号のスタイルがない', SPEAKERS, 9, { speakerUuid: 'spk-a', styleName: null }],
    ['話者がいない', [], 0, null],
  ];
  for (const [label, speakers, styleIndex, target] of cases) {
    const ctx = await setUp(t, { details: aivishub.hubDetails({ uuid: UUID, name: 'コハク', content: CONTENT, speakers }) });
    assert.deepEqual((await ctx.run({ styleIndex })).target, target, label);
  }
  // speakers と styles のない答え（欠けた欄は、空とみなす）
  const { speakers: _none, ...noSpeakers } = DETAILS;
  assert.equal((await (await setUp(t, { details: noSpeakers })).run()).target, null, 'speakers がない');
  const noStyles = { ...DETAILS, speakers: [{ aivm_speaker_uuid: 'spk-a', name: 'コハク' }] };
  assert.deepEqual((await (await setUp(t, { details: noStyles })).run()).target, { speakerUuid: 'spk-a', styleName: null }, 'styles がない');
});

test('installHubModel: AIVMX のファイルがいくつかあれば、一番新しい版の大きさと checksum で照らす。checksum の大文字と小文字は区別しない', async (t) => {
  const older = { model_type: 'AIVMX', version: '1.2.0', file_size: 1, checksum: '0'.repeat(64) };
  const details = aivishub.hubDetails({ uuid: UUID, name: 'コハク', content: CONTENT, speakers: SPEAKERS, version: '1.10.0', others: [older, { ...older, version: '1.9.0' }] });
  const newest = details.model_files.at(-1);
  newest.checksum = newest.checksum.toUpperCase();
  // 一番新しい版が、並びの終わりでないときも
  details.model_files.push({ ...older, version: '1.0.0' });
  const ctx = await setUp(t, { details });
  assert.equal((await ctx.run()).outcome, 'done');
  assert.equal(ctx.record()[0].version, '1.10.0');
});

test('installHubModel: 声の UUID の形でないもの（../ など）は、何も問い合わせず、何も書かずに invalidModel。partialFileOf も投げる', async (t) => {
  const message = 'malformed voice UUID; the AivisHub list format may have changed. Update the plugin.';
  for (const uuid of ['../../evil', '', null, `${UUID}x`]) {
    const ctx = await setUp(t);
    assert.deepEqual(await ctx.run({ uuid }), failed(InstallFailure.INVALID_MODEL, message), String(uuid));
    assert.deepEqual([ctx.hubRequests(), fs.readdirSync(ctx.dataDir)], [[], []], String(uuid));
    assert.throws(() => partialFileOf(ctx.dataDir, uuid), { message, reason: 'invalidModel' }, String(uuid));
  }
  assert.equal(partialFileOf('/data', UUID), path.join('/data', 'hub', `${UUID}.aivmx.download`));
});

test('installHubModel: エンジンの URL が自分の PC でなければ、問い合わせずに remoteEngine。localhost なら入れる', async (t) => {
  const remote = await setUp(t);
  assert.deepEqual(
    await remote.run({ env: { VOICE_REPLY_AIVIS_URL: 'http://192.0.2.1:10101/' } }),
    failed(InstallFailure.REMOTE_ENGINE, 'engine URL http://192.0.2.1:10101 is not on this PC. Unset VOICE_REPLY_AIVIS_URL or use 127.0.0.1 or localhost.'),
  );
  assert.deepEqual(remote.hubRequests(), []);
  const local = await setUp(t);
  local.routes['http://localhost:50100'] = local.engine.url;
  assert.equal((await local.run({ env: { VOICE_REPLY_AIVIS_URL: 'http://localhost:50100' } })).outcome, 'done');
});

test('installHubModel: 声の情報を取れない、使えない答えのときの英語の文（429 で Retry-After から秒数が分かれば、その秒数）。DL しない', async (t) => {
  const retry = (value) => aivishub.fail(429, { 'Retry-After': value });
  const [aivm, aivmx] = DETAILS.model_files;
  const withFile = (file) => ({ ...DETAILS, model_files: [aivm, { ...aivmx, ...file }] });
  const invalid = 'AivisHub returned no valid SHA-256 checksum or size. Try again later.';
  const noFile = 'AivisHub has no file the engine can install. Pick another voice.';
  // [説明, setUp の options, 失敗の種類, 文]
  const cases = [
    ['500', { hubPlan: { [DETAILS_PATH]: aivishub.fail(500) } }, 'fetch', 'HTTP 500. Try again later.'],
    ['500 では Retry-After を見ない', { hubPlan: { [DETAILS_PATH]: aivishub.fail(503, { 'Retry-After': '30' }) } }, 'fetch', 'HTTP 503. Try again later.'],
    ['429 と秒数', { hubPlan: { [DETAILS_PATH]: retry('30') } }, 'fetch', 'HTTP 429. Retry in 30s.'],
    ['429 と、過ぎた日付', { hubPlan: { [DETAILS_PATH]: retry('Sat, 01 Jan 2000 00:00:00 GMT') } }, 'fetch', 'HTTP 429. Retry in 0s.'],
    ['429 で、Retry-After がない', { hubPlan: { [DETAILS_PATH]: aivishub.fail(429) } }, 'fetch', 'HTTP 429. Try again later.'],
    ['429 で、Retry-After を読めない', { hubPlan: { [DETAILS_PATH]: retry('soon') } }, 'fetch', 'HTTP 429. Try again later.'],
    ['答えが null', { details: null }, 'noAivmx', noFile],
    ['AIVMX のファイルがない', { details: { ...DETAILS, model_files: [aivm] } }, 'noAivmx', noFile],
    ['checksum がない', { details: withFile({ checksum: undefined }) }, 'invalidModel', invalid],
    ['checksum が SHA-256 の形でない', { details: withFile({ checksum: 'abc' }) }, 'invalidModel', invalid],
    ['大きさが整数でない', { details: withFile({ file_size: '1' }) }, 'invalidModel', invalid],
    ['大きさが 0', { details: withFile({ file_size: 0 }) }, 'invalidModel', invalid],
  ];
  for (const [label, options, reason, message] of cases) {
    const ctx = await setUp(t, options);
    assert.deepEqual(await ctx.run(), failed(reason, message), label);
    assert.deepEqual([ctx.hubRequests(), ctx.progress, ctx.record()], [[DETAILS_PATH], [], null], `${label}: DL しない、記録を書かない`);
  }
});

test('installHubModel: 声の情報の答えを JSON として読めなければ、ネットワークの失敗（fetch）でなく invalidModel。DL しない', async (t) => {
  const unreadable = failed('invalidModel', 'AivisHub returned an unreadable response. Try again later.');
  // [説明, 届いた本文]
  const cases = [
    ['HTML', '<!doctype html><title>Maintenance</title>'],
    ['途中までの JSON', JSON.stringify(DETAILS).slice(0, -10)],
    ['空', ''],
  ];
  for (const [label, text] of cases) {
    const ctx = await setUp(t, { hubPlan: { [DETAILS_PATH]: ({ res }) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(text) } });
    assert.deepEqual(await ctx.run(), unreadable, label);
    assert.deepEqual([ctx.hubRequests(), ctx.progress, ctx.record()], [[DETAILS_PATH], [], null], `${label}: DL しない、記録を書かない`);
  }

  const broken = await setUp(t, { hubPlan: { [DETAILS_PATH]: aivishub.cut(Buffer.from(JSON.stringify(DETAILS))) } });
  const result = await broken.run();
  assert.equal(result.reason, 'fetch', '本文の途中でつながりが切れたときは、今のとおり');
  assert.match(result.message, /^.+\. Check your network and try again\.$/);
});

test('installHubModel: 失敗の答えの本文を捨てられなくても、状態の番号と待つ秒数を知らせる（声の情報を取るときと、DL のとき）。捨てている間に取り消したら cancelled', async (t) => {
  // [説明, 429 を返す path, 失敗の種類]
  const cases = [
    ['声の情報', DETAILS_PATH, 'fetch'],
    ['DL の入り口', DOWNLOAD_PATH, 'download'],
  ];
  for (const [label, target, reason] of cases) {
    const ctx = await setUp(t);
    answerAt(t, target, busyAnswer(() => {
      throw h.fsError('ECONNRESET');
    }));
    assert.deepEqual(await ctx.run(), failed(reason, 'HTTP 429. Retry in 30s.'), label);
  }

  for (const [label, target] of cases) {
    const ctx = await setUp(t);
    const abort = new AbortController();
    answerAt(t, target, busyAnswer(() => abort.abort()));
    assert.deepEqual(await ctx.run({ signal: abort.signal }), { outcome: 'cancelled', leftover: null }, label);
  }
});

test('installHubModel: 声の情報を取るときに、つながらない、15 秒のあいだ答えないときの英語の文', async (t) => {
  const refused = await setUp(t);
  delete refused.routes[HUB_API];
  const result = await refused.run();
  assert.equal(result.reason, 'fetch');
  assert.match(result.message, /^connect ECONNREFUSED 127\.0\.0\.1:\d+\. Check your network and try again\.$/);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [説明, 偽の AivisHub の応え]
  const cases = [
    ['答えない', aivishub.hold],
    ['本文の途中で止まる', aivishub.stall(Buffer.from(JSON.stringify(DETAILS)))],
  ];
  for (const [label, answer] of cases) {
    const slow = await setUp(t, { hubPlan: { [DETAILS_PATH]: answer } });
    const running = h.track(slow.run());
    await waitWithMockedTimers(() => slow.hubRequests().length === 1, `${label}: 問い合わせる`);
    t.mock.timers.tick(15 * 1000 - 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(running.settled, false, `${label}: 15 秒までは待つ`);
    t.mock.timers.tick(1);
    assert.deepEqual(await running.promise, failed('fetch', 'no response in 15s. Check your network and try again.'), label);
  }
});

test('installHubModel: ディスクの空きが、大きさの 2 倍より少なければ DL しない。空きを確かめられない（古い Node.js）ときも DL しない', async (t) => {
  const details = { ...DETAILS, model_files: [{ ...DETAILS.model_files[1], file_size: 250_000_000 }] };
  const short = await setUp(t, { details, freeBytes: 499_999_999 });
  assert.equal((await short.run()).reason, 'diskSpace', '2 倍に 1 バイト足りない（ちょうど 2 倍なら入れる。setUp の初期値）');
  const tight = await setUp(t, { details, freeBytes: 120_000_000 });
  assert.deepEqual(await tight.run(), failed('diskSpace', '0.12 GB free, 0.5 GB needed. Free up space and try again.'));
  const unknown = await setUp(t);
  t.mock.method(fs, 'statfsSync', () => {
    throw new TypeError('fs.statfsSync is not a function');
  });
  assert.deepEqual(await unknown.run(), failed('diskCheck', 'needs Node.js 18.15 or later. Update Node.js.'));
  for (const ctx of [short, tight, unknown]) assert.deepEqual([ctx.hubRequests(), ctx.record()], [[DETAILS_PATH], null]);
});

test('installHubModel: DL の失敗の種類ごとの英語の文。エンジンには渡さず、記録を書かず、途中のファイルを消す', async (t) => {
  const { redirect, fail } = aivishub;
  const wrongSize = { ...DETAILS, model_files: [{ ...DETAILS.model_files[1], file_size: CONTENT.length + 1 }] };
  const wrongSum = { ...DETAILS, model_files: [{ ...DETAILS.model_files[1], checksum: '0'.repeat(64) }] };
  // [説明, setUp の options, 失敗の種類, 文]
  const cases = [
    ['404', { hubPlan: { [FILE_PATH]: fail(404) } }, 'download', 'HTTP 404. Try again later.'],
    ['入り口の 429 と秒数', { hubPlan: { [DOWNLOAD_PATH]: fail(429, { 'Retry-After': '45' }) } }, 'download', 'HTTP 429. Retry in 45s.'],
    ['入り口の 429 で、Retry-After がない', { hubPlan: { [DOWNLOAD_PATH]: fail(429) } }, 'download', 'HTTP 429. Try again later.'],
    ['転送先がない', { hubPlan: { [DOWNLOAD_PATH]: redirect(null) } }, 'download', 'HTTP 307 redirect without a Location header. Try again later.'],
    [
      '転送先が http',
      { hubPlan: { [DOWNLOAD_PATH]: redirect('http://assets.aivis-project.com/x') } },
      'download',
      'redirected to a non-HTTPS URL (http:). Try again later.',
    ],
    ['転送が多すぎる', { hubPlan: { [DOWNLOAD_PATH]: redirect(`${HUB_API}${DOWNLOAD_PATH}`) } }, 'download', 'more than 5 redirects. Try again later.'],
    ['大きさが違う', { details: wrongSize, freeBytes: 1e9 }, 'size', `got ${CONTENT.length} bytes, expected ${CONTENT.length + 1}. Try again.`],
    ['checksum が違う', { details: wrongSum }, 'checksum', 'the file may be corrupted. Try again.'],
  ];
  for (const [label, options, reason, message] of cases) {
    const ctx = await setUp(t, options);
    assert.deepEqual(await ctx.run(), failed(reason, message), label);
    assert.deepEqual([ctx.engine.requests, ctx.hubFiles()], [[], []], `${label}: 渡さない、途中のファイルも記録も残さない`);
  }

  const broken = await setUp(t, { hubPlan: { [FILE_PATH]: aivishub.cut(CONTENT) } });
  const result = await broken.run();
  assert.equal(result.reason, 'download');
  assert.match(result.message, /^.+\. Check your network and try again\.$/, '途中で切れた');
  assert.deepEqual(broken.hubFiles(), []);
});

test('installHubModel: DL の途中で 60 秒のあいだ何も届かなければ downloadTimeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await setUp(t, { hubPlan: { [FILE_PATH]: aivishub.hold } });
  const running = ctx.run();
  await waitWithMockedTimers(() => ctx.hubRequests().length === 3, 'DL し始める');
  t.mock.timers.tick(60 * 1000);
  assert.deepEqual(await running, failed('downloadTimeout', 'no data for 60s. Check your network and try again.'));
  assert.deepEqual(ctx.hubFiles(), []);
});

test('installHubModel: DL したものを書けないときの英語の文（空きがなくなった、書けない、進まない）', async (t) => {
  const throwing = (code) => async () => {
    throw h.fsError(code);
  };
  // [説明, 書き込み, 失敗の種類, 文]
  const cases = [
    ['ENOSPC', throwing('ENOSPC'), 'diskFull', 'the disk filled up during the download. Free up space and try again.'],
    ['EIO', throwing('EIO'), 'write', 'EIO: injected by test. Check that the data folder is writable.'],
    ['進まない', async () => ({ bytesWritten: 0 }), 'write', 'a write made no progress. Check that the data folder is writable.'],
  ];
  for (const [label, write, reason, message] of cases) {
    const ctx = await setUp(t);
    const open = t.mock.method(fs.promises, 'open', async () => ({ write, close: async () => {} }));
    const result = await ctx.run();
    open.mock.restore();
    assert.deepEqual(result, failed(reason, message), label);
    assert.deepEqual(ctx.engine.requests, [], label);
  }
});

test('installHubModel: 途中のファイルのフォルダを作れない、ファイルを開けないときは write。DL し始めない', async (t) => {
  const denied = failed('write', 'EACCES: injected by test. Check that the data folder is writable.');
  const noFolder = await setUp(t);
  const restore = h.hookFs('mkdirSync', { [path.dirname(noFolder.partial)]: { other: h.throws('EACCES') } });
  const result = await noFolder.run();
  restore();
  assert.deepEqual(result, denied, 'フォルダを作れない');

  const notOpened = await setUp(t);
  const open = t.mock.method(fs.promises, 'open', async () => {
    throw h.fsError('EACCES');
  });
  assert.deepEqual(await notOpened.run(), denied, 'ファイルを開けない');
  open.mock.restore();

  // hub がフォルダでなくファイルなので、その下に書けない（理由の文は OS が決める）
  const blocked = await setUp(t);
  fs.writeFileSync(path.join(blocked.dataDir, 'hub'), '');
  const { reason, message } = await blocked.run();
  assert.equal(reason, 'write');
  assert.match(message, /^E[A-Z]+: .+\. Check that the data folder is writable\.$/);

  for (const ctx of [noFolder, notOpened, blocked]) assert.deepEqual([ctx.hubRequests(), ctx.engine.requests], [[DETAILS_PATH], []]);
});

test('installHubModel: 途中のファイルを閉じられないときは write。DL がもう失敗している（取り消した）ときは、その理由のまま', async (t) => {
  const realOpen = fs.promises.open;
  // 閉じるときに失敗するファイル（開いたものを残さないよう、本当に閉じてから失敗させる）
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await realOpen(...args);
    return {
      write: (...rest) => handle.write(...rest),
      close: async () => {
        await handle.close();
        throw h.fsError('EIO');
      },
    };
  });
  // [説明, setUp の options, 結果]
  const cases = [
    ['DL は成功した', {}, failed('write', 'EIO: injected by test. Check that the data folder is writable.')],
    ['DL も失敗した', { hubPlan: { [FILE_PATH]: aivishub.fail(503) } }, failed('download', 'HTTP 503. Try again later.')],
  ];
  for (const [label, options, expected] of cases) {
    const ctx = await setUp(t, options);
    assert.deepEqual(await ctx.run(), expected, label);
    assert.deepEqual([ctx.engine.requests, ctx.hubFiles()], [[], []], `${label}: 渡さない、途中のファイルも記録も残さない`);
  }

  const ctx = await setUp(t, { hubPlan: { [FILE_PATH]: aivishub.stall(CONTENT) } });
  const abort = new AbortController();
  const running = ctx.run({ signal: abort.signal });
  await h.waitFor(() => ctx.hubRequests().length === 3, 5000, 'DL の途中');
  abort.abort();
  assert.deepEqual(await running, { outcome: 'cancelled', leftover: null }, '取り消した');
});

test('installHubModel: エンジンがはっきり失敗を返した、エンジンにつながらないときの英語の文。入っていないので、記録を書かない', async (t) => {
  const { json, fail } = fakeEngine;
  // [説明, エンジンの応え, 文]
  const cases = [
    ['422 と detail', json(422, { detail: 'Invalid AIVMX file.' }), 'engine returned HTTP 422: Invalid AIVMX file.'],
    ['422 で、detail が文字でない', json(422, { detail: [{ msg: 'field required' }] }), 'engine returned HTTP 422. Try again.'],
    ['答えが null', json(403, null), 'engine returned HTTP 403. Try again.'],
    ['500 で、JSON でない答え', fail(500), 'engine returned HTTP 500. Try again.'],
  ];
  for (const [label, answer, message] of cases) {
    const ctx = await setUp(t, { enginePlan: { [INSTALL_PATH]: { 1: answer } } });
    assert.deepEqual(await ctx.run(), failed('install', message), label);
    assert.deepEqual([ctx.record(), ctx.hubFiles(), ctx.engine.count('/speakers')], [null, [], 0], label);
  }
  const refused = await setUp(t);
  delete refused.routes[ENGINE_ORIGIN];
  const result = await refused.run();
  assert.equal(result.reason, 'install');
  assert.match(result.message, /^cannot reach the engine: connect ECONNREFUSED 127\.0\.0\.1:\d+\. Check that it is running\.$/);
  assert.deepEqual([refused.record(), refused.hubFiles()], [null, []], '送れなかったので、記録を書かない');
});

test('installHubModel: POST を送ったあとに、答えが途中で切れたか、3 分のあいだ答えなければ、入ったかもしれないので、失敗として知らせ、記録を書く', async (t) => {
  const cut = await setUp(t, { enginePlan: { [INSTALL_PATH]: { 1: fakeEngine.cut } } });
  const result = await cut.run();
  assert.equal(result.reason, 'install');
  assert.match(result.message, /^the engine's response was cut off: .+\. It may be installed; reopen to check\.$/);
  assert.deepEqual([cut.record().map(({ uuid }) => uuid), cut.hubFiles()], [[UUID], ['installed.json']]);

  // 3 分の AbortSignal.timeout() だけを、届いたらすぐに時間切れになるものにする
  const slow = await setUp(t, { enginePlan: { [INSTALL_PATH]: { 1: fakeEngine.hold } } });
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const expired = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms) => h.lookup({ [3 * 60 * 1000]: () => expired.signal }, ms, () => realTimeout(ms))());
  const running = slow.run();
  await h.waitFor(() => slow.engine.count(INSTALL_PATH) === 1, 5000, 'エンジンに渡す');
  expired.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  assert.deepEqual(await running, failed('installTimeout', 'no response in 3 min. It may be installed; reopen to check.'));
  timeout.mock.restore();
  assert.deepEqual([slow.record().map(({ uuid }) => uuid), slow.hubFiles()], [[UUID], ['installed.json']]);
});

test('installHubModel: 古い Node.js（fs.openAsBlob がない）でも、読んでから渡す。fetch の失敗に理由（cause）がなくても、その文を添える', async (t) => {
  const old = await setUp(t);
  const { openAsBlob } = fs;
  fs.openAsBlob = undefined;
  t.after(() => {
    fs.openAsBlob = openAsBlob;
  });
  assert.equal((await old.run()).outcome, 'done');
  assert.ok(old.engine.received[0].content.equals(CONTENT));

  // [説明, 失敗させる要求, 失敗の種類, 文]
  const cases = [
    ['声の情報', (url) => url.pathname === DETAILS_PATH, 'fetch', 'fetch failed. Check your network and try again.'],
    ['エンジンの install', (url) => url.pathname === INSTALL_PATH, 'install', "the engine's response was cut off: fetch failed. It may be installed; reopen to check."],
  ];
  for (const [label, isTarget, reason, message] of cases) {
    const ctx = await setUp(t);
    const routed = globalThis.fetch;
    const answers = {
      true: async () => {
        throw new TypeError('fetch failed');
      },
      false: routed,
    };
    t.mock.method(globalThis, 'fetch', (input, options) => answers[String(isTarget(new URL(input)))](input, options));
    assert.deepEqual(await ctx.run(), failed(reason, message), label);
  }
});

test('installHubModel: /speakers に話者が全員出るまで、1 秒おきに問い合わせる（取れない、答えの形が違うときも続ける）。30 秒たっても出なければ notListed で、記録は書いたまま', async (t) => {
  const waits = skipWaits(t, 1000);
  const answers = { 1: fakeEngine.fail(500), 2: fakeEngine.json(200, { speakers: [] }), 3: fakeEngine.json(200, [null, ENGINE_SPEAKERS[0]]), 4: fakeEngine.cut };
  const late = await setUp(t, { enginePlan: { '/speakers': answers } });
  assert.equal((await late.run()).outcome, 'done');
  assert.deepEqual([late.engine.count('/speakers'), waits.count()], [5, 4], '4 回は、出ていないか、取れなかったので、そのたびに 1 秒待つ');

  const never = await setUp(t, { installs: [ENGINE_SPEAKERS[0]] });
  assert.deepEqual(await never.run(), failed('notListed', 'not in the voice list after 30s. Restart the engine and reopen.'), '2 人目の話者が出ない');
  assert.deepEqual([never.record().length, never.hubFiles()], [1, ['installed.json']], 'エンジンは 2xx を返したので、記録は残す');
});

test('入れた記録: 同じ声は置き換え、ほかの声は残す。読めない、形の違う記録は、空から書き直す。書けなくても入れ終え、理由を recordError に添える', async (t) => {
  const other = { uuid: 'other', name: 'ほかの声', version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z' };
  const old = { uuid: UUID, name: '前の名前', version: '0.9.0', installedAt: '2026-12-01T00:00:00.000Z' };
  // [説明, 前の記録の中身, 残っている記録の UUID]
  const cases = [
    ['同じ声とほかの声', JSON.stringify({ format: 1, models: [old, other, null] }), ['other', undefined, UUID]],
    ['JSON でない', '{', [UUID]],
    ['null', 'null', [UUID]],
    ['ほかの形の版', JSON.stringify({ format: 2, models: [other] }), [UUID]],
    ['models が配列でない', JSON.stringify({ format: 1, models: {} }), [UUID]],
  ];
  for (const [label, text, uuids] of cases) {
    const ctx = await setUp(t);
    fs.mkdirSync(path.join(ctx.dataDir, 'hub'), { recursive: true });
    fs.writeFileSync(path.join(ctx.dataDir, 'hub', 'installed.json'), text);
    assert.equal((await ctx.run()).outcome, 'done', label);
    const models = ctx.record();
    assert.deepEqual(models.map((model) => model?.uuid), uuids, label);
    assert.equal(models.at(-1).version, '1.0.0', `${label}: 今の版に書き換える`);
  }
  const unwritable = await setUp(t);
  // installed.json がフォルダなので、置き換えられない
  fs.mkdirSync(path.join(unwritable.dataDir, 'hub', 'installed.json', 'x'), { recursive: true });
  const result = await unwritable.run();
  assert.equal(result.outcome, 'done');
  assert.notEqual(result.recordError, null);
  assert.equal(typeof result.recordError, 'string');
});

/** 入れた記録の印（installed.json.lock）を、pid の動いているプロセス（初期値は、テストを起動した親）が持っていることにする。消す関数を返す */
function holdRecordLock(ctx, pid = process.ppid) {
  fs.mkdirSync(path.dirname(ctx.lockFile), { recursive: true });
  fs.writeFileSync(ctx.lockFile, String(pid));
  return () => fs.rmSync(ctx.lockFile);
}

test('入れた記録: ほかのプロセスが印（installed.json.lock）を持っていれば、放すまで待ってから読んで書く（先に書かれた声を消さない）', async (t) => {
  const ctx = await setUp(t);
  const release = holdRecordLock(ctx);
  const running = h.track(ctx.run());
  await h.waitFor(() => ctx.engine.count(INSTALL_PATH) === 1, 5000, 'エンジンに渡す');
  await h.sleep(300);
  assert.deepEqual([running.settled, ctx.record(), ctx.engine.count('/speakers')], [false, null, 0], '印が空くまで書かない');
  // 印を持っているプロセスが、ほかの声を書いて、印を放した
  const other = { uuid: 'other', name: 'ほかの声', version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z' };
  fs.writeFileSync(path.join(ctx.dataDir, 'hub', 'installed.json'), JSON.stringify({ format: 1, models: [other] }));
  release();
  const result = await running.promise;
  assert.deepEqual([result.outcome, result.recordError], ['done', null]);
  assert.deepEqual(ctx.record().map(({ uuid }) => uuid), ['other', UUID]);
  assert.deepEqual(ctx.hubFiles(), ['installed.json'], '書き終えたら、印を消す');
});

test('入れた記録: 印を 3 秒待っても取れなければ、書かずに理由を recordError に添える（入れ終えたときも、答えが途中で切れたときも）。持ち主のいない印は回収して書く', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const recordError = 'another process is still writing it';
  // [説明, エンジンの install の応え, 結果]
  const cases = [
    ['入れ終えた', {}, 'done'],
    ['答えが途中で切れた', { 1: fakeEngine.cut }, 'failed'],
  ];
  for (const [label, answers, outcome] of cases) {
    const ctx = await setUp(t, { enginePlan: { [INSTALL_PATH]: answers } });
    holdRecordLock(ctx);
    const result = await finishWithFastDate(t, h.track(ctx.run()));
    assert.deepEqual([result.outcome, result.recordError], [outcome, recordError], label);
    assert.deepEqual([ctx.record(), ctx.hubFiles()], [null, ['installed.json.lock']], `${label}: ほかのプロセスの印は消さない`);
  }

  const abandoned = await setUp(t);
  holdRecordLock(abandoned);
  // 印の pid のプロセスが、もう動いていない
  const realKill = process.kill.bind(process);
  const gone = () => {
    throw h.fsError('ESRCH');
  };
  t.mock.method(process, 'kill', (pid, signal) => h.lookup({ [process.ppid]: gone }, pid, () => realKill(pid, signal))());
  const result = await finishWithFastDate(t, h.track(abandoned.run()));
  assert.deepEqual([result.outcome, result.recordError, abandoned.record().length], ['done', null, 1]);
});

test('入れた記録: 書いたあとに印を消せなくても、書けたことにする。消せるようになったら、同じプロセスで次の声を入れるときに消し直して書く', async (t) => {
  const busy = h.throws('EBUSY');
  // [説明, 失敗させる fs の関数, 印に使った何回目を失敗させるか（1 回目は、コハクを書いたあと）]
  const cases = [
    ['消せなかった', 'rmSync', { 1: busy }],
    ['印の中身を読めず、自分の印か分からなかった', 'readFileSync', { 1: busy }],
    ['消し直しにも 2 回失敗し、待っている間に消せた', 'rmSync', { 1: busy, 2: busy, 3: busy }],
  ];
  for (const [label, name, calls] of cases) {
    const ctx = await setUp(t);
    const restore = h.hookFs(name, { [ctx.lockFile]: calls });
    const first = await ctx.run();
    assert.deepEqual([first.outcome, first.recordError, ctx.record().length, fs.existsSync(ctx.lockFile)], ['done', null, 1, true], `${label}: 印が残る`);
    const next = await ctx.run({ uuid: NEXT_UUID });
    restore();
    assert.deepEqual([next.outcome, next.recordError], ['done', null], label);
    assert.deepEqual(ctx.record().map(({ uuid }) => uuid), [UUID, NEXT_UUID], label);
    assert.deepEqual(ctx.hubFiles(), ['installed.json'], `${label}: 印を残さない`);
  }
});

test('入れた記録: 残った印の消し直しに失敗し続けたら、次の声は書けずに recordError。印は覚えたままなので、消せるようになれば、そのあとの声は書ける', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ctx = await setUp(t);
  const install = (uuid) => finishWithFastDate(t, h.track(ctx.run({ uuid })));
  const restore = h.hookFs('rmSync', { [ctx.lockFile]: { other: h.throws('EBUSY') } });
  assert.equal((await install(UUID)).recordError, null);
  const blocked = await install(NEXT_UUID);
  restore();
  assert.deepEqual([blocked.outcome, blocked.recordError], ['done', 'another process is still writing it']);
  assert.deepEqual([ctx.record().map(({ uuid }) => uuid), fs.existsSync(ctx.lockFile)], [[UUID], true]);

  assert.equal((await install(NEXT_UUID)).recordError, null);
  assert.deepEqual(ctx.record().map(({ uuid }) => uuid), [UUID, NEXT_UUID]);
  assert.deepEqual(ctx.hubFiles(), ['installed.json']);
});

test('入れた記録: 消せなかったと覚えていない自分の印（使っている途中のもの）は、消さずに待つ（再入しない）', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ctx = await setUp(t);
  const install = (uuid) => finishWithFastDate(t, h.track(ctx.run({ uuid })));
  // 一度残った印を消し直して書けたあとは、忘れている
  const restore = h.hookFs('rmSync', { [ctx.lockFile]: { 1: h.throws('EBUSY') } });
  await install(UUID);
  assert.equal((await install(UUID)).recordError, null);
  restore();
  holdRecordLock(ctx, process.pid);
  assert.equal((await install(NEXT_UUID)).recordError, 'another process is still writing it');
  assert.deepEqual([ctx.record().map(({ uuid }) => uuid), fs.readFileSync(ctx.lockFile, 'utf8')], [[UUID], String(process.pid)]);
});

test('入れた記録: 印を作るための作業用のファイルを消せなくても、記録を書いて印を消す。同じプロセスで次の声も書ける', async (t) => {
  const ctx = await setUp(t);
  const temp = `${ctx.lockFile}.${process.pid}.tmp`;
  const restore = h.hookFs('rmSync', { [temp]: { 1: h.throws('EBUSY') } });
  const first = await ctx.run();
  assert.deepEqual([first.outcome, first.recordError], ['done', null]);
  assert.deepEqual(ctx.hubFiles().sort(), ['installed.json', path.basename(temp)], '印は残らない');
  const next = await ctx.run({ uuid: NEXT_UUID });
  restore();
  assert.deepEqual([next.outcome, next.recordError], ['done', null]);
  assert.deepEqual(ctx.record().map(({ uuid }) => uuid), [UUID, NEXT_UUID]);
  assert.deepEqual(ctx.hubFiles(), ['installed.json'], '作業用のファイルも片付く');
});

test('入れた記録: 印を作れなければ（ハードリンクを作れないディスクなど）、その理由を recordError に添える', async (t) => {
  const noLink = await setUp(t);
  const restoreLink = h.hookFs('linkSync', { [noLink.lockFile]: { other: h.throws('ENOTSUP') } }, { argIndex: 1 });
  const result = await noLink.run();
  restoreLink();
  assert.deepEqual([result.outcome, result.recordError, noLink.record()], ['done', h.fsError('ENOTSUP').message, null]);
});

test('onSend: エンジンに POST を送るときに 1 回だけ呼び、記録をすぐ書く関数を渡す。呼ぶと答えを待たずに書き、そのあと答えが届いても書き直さない。送らなければ呼ばない', async (t) => {
  // [説明, エンジンに渡したあとの結果, 応え]
  const cases = [
    ['入れ終えた', 'done', ({ res, listed, installs }) => {
      listed.speakers = [...listed.speakers, ...installs];
      res.writeHead(204).end();
    }],
    ['答えが途中で切れた', 'failed', ({ res }) => res.socket.destroy()],
  ];
  for (const [label, outcome, respond] of cases) {
    const waiting = [];
    const ctx = await setUp(t, { enginePlan: { [INSTALL_PATH]: { 1: (args) => waiting.push(args) } } });
    const sent = [];
    const running = ctx.run({ onSend: (recordNow) => sent.push([recordNow, ctx.hubRequests().length]) });
    await h.waitFor(() => waiting.length === 1, 5000, label);
    assert.deepEqual(sent.map(([, requests]) => requests), [3], `${label}: DL し終えてから、1 回`);
    assert.equal(ctx.record(), null, `${label}: 呼ぶまでは書かない`);
    await sent[0][0]();
    const recorded = ctx.record();
    assert.deepEqual(recorded.map(({ uuid, name, version }) => [uuid, name, version]), [[UUID, 'コハク', '1.0.0']], label);
    await h.sleep(5);
    respond(waiting[0]);
    const result = await running;
    assert.deepEqual([result.outcome, result.recordError], [outcome, null], label);
    assert.deepEqual(ctx.record(), recorded, `${label}: 入れた時刻も変わらない`);
  }

  const notSent = await setUp(t, { hubPlan: { [FILE_PATH]: aivishub.fail(500) } });
  let calls = 0;
  await notSent.run({
    onSend: () => {
      calls += 1;
    },
  });
  assert.equal(calls, 0, 'DL に失敗した');
});

test('installHubModel: signal で取り消したら、エンジンに渡さず cancelled（記録を書かず、途中のファイルを消す）。エンジンに渡し始めたあとは取り消さずに入れ終える', async (t) => {
  const cancelled = { outcome: 'cancelled', leftover: null };
  const before = await setUp(t);
  assert.deepEqual(await before.run({ signal: AbortSignal.abort() }), cancelled, '先に取り消した');
  assert.deepEqual(before.hubRequests(), []);

  // [説明, 偽の AivisHub の応え, 取り消すまでに届く要求の数]
  const waiting = [
    ['声の情報を待つ途中', { [DETAILS_PATH]: aivishub.hold }, 1],
    ['DL を待つ途中', { [FILE_PATH]: aivishub.hold }, 3],
  ];
  for (const [label, hubPlan, requests] of waiting) {
    const ctx = await setUp(t, { hubPlan });
    const abort = new AbortController();
    const running = ctx.run({ signal: abort.signal });
    await h.waitFor(() => ctx.hubRequests().length === requests, 5000, label);
    abort.abort();
    assert.deepEqual(await running, cancelled, label);
    assert.deepEqual([ctx.engine.requests, ctx.record(), fs.existsSync(ctx.partial)], [[], null, false], label);
  }

  // [説明, 取り消す段, 結果, エンジンに渡したか]
  const atStep = [
    ['照らす段', InstallStep.VERIFYING, 'cancelled', 0],
    ['エンジンに渡し始めた', InstallStep.INSTALLING, 'done', 1],
  ];
  for (const [label, step, outcome, posts] of atStep) {
    const ctx = await setUp(t);
    const abort = new AbortController();
    const onProgress = (progress) => h.lookup({ [step]: () => abort.abort() }, progress.step, () => {})();
    assert.equal((await ctx.run({ signal: abort.signal, onProgress })).outcome, outcome, label);
    assert.deepEqual([ctx.engine.count(INSTALL_PATH), fs.existsSync(ctx.partial)], [posts, false], label);
  }

  // 声の情報を読み終えたところで取り消した（次の段の前に確かめる）
  const between = await setUp(t);
  const abort = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => {
    const response = new Response(null, { status: 200 });
    response.json = async () => {
      abort.abort();
      return DETAILS;
    };
    return response;
  });
  assert.deepEqual(await between.run({ signal: abort.signal }), cancelled, '声の情報を取ったあと');
  assert.deepEqual(between.progress, [], 'DL し始めない');
});

test('installHubModel: 途中のファイルを消せなければ、そのパスを leftover に添える（入れ終えたとき、取り消したとき、失敗したとき）', async (t) => {
  // [説明, setUp の options, 取り消すか, 結果]
  const cases = [
    ['入れ終えた', {}, false, 'done'],
    ['失敗した', { hubPlan: { [FILE_PATH]: aivishub.fail(500) } }, false, 'failed'],
    ['取り消した', { hubPlan: { [FILE_PATH]: aivishub.hold } }, true, 'cancelled'],
  ];
  for (const [label, options, cancels, outcome] of cases) {
    const ctx = await setUp(t, options);
    const abort = new AbortController();
    const restore = h.hookFs('rmSync', { [ctx.partial]: { other: h.throws('EBUSY') } });
    const running = ctx.run({ signal: abort.signal });
    const cancel = { true: () => h.waitFor(() => ctx.hubRequests().length === 3, 5000, label).then(() => abort.abort()), false: async () => {} };
    await cancel[String(cancels)]();
    const result = await running;
    restore();
    assert.deepEqual([result.outcome, result.leftover], [outcome, ctx.partial], label);
  }
});

test('installHubModel: 思いがけない失敗（DL したファイルが、エンジンに渡す前になくなったなど）は、reject せずに unexpected', async (t) => {
  const ctx = await setUp(t);
  const onProgress = ({ step }) => h.lookup({ [InstallStep.INSTALLING]: () => fs.rmSync(ctx.partial) }, step, () => {})();
  const result = await ctx.run({ onProgress });
  assert.deepEqual([result.outcome, result.reason], ['failed', InstallFailure.UNEXPECTED]);
  assert.match(result.message, /^unexpected error: .+\. Try again\.$/);
  assert.deepEqual([ctx.engine.requests, ctx.record()], [[], null], 'エンジンに渡していないので、記録を書かない');
});
