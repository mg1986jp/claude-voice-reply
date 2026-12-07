/**
 * 入れ替え（scripts/engines/replacer.js）のテスト: やり直せる時刻、入れ替えの処理を起動するか（表の版のほうが新しいときだけ。issue #58）、
 * 入れ替えの流れ（前提を確かめる、
 * 新しい版を入れる、古い版が止まるのを待つ、表の版に切り替える、古い版のフォルダを消す、選んだ声）、失敗したときのやり直し、
 * 古い版のフォルダの消し直し、入れ替えを 2 つ同時に進めないこと
 *   node --test test/*.test.js
 *
 * 本物の GitHub やエンジンにはつながない（installer.test.js と同じ偽物を使う）。
 * - fetch の行き先を差し替え、https://github.com への要求は偽の GitHub（test/fixtures/fake-github.js）に、エンジンのポートへの要求は、
 *   エンジンを起動したことにしてから偽のエンジン（test/fixtures/fake-engine.js）に届ける
 * - tar とエンジンは、child_process.spawn を偽物（test/fixtures/fake-spawn.js）にして、起動したことにする
 * - この PC のこと（OS の版、ディスクの空き、tar --version）は、os.release、fs.statfsSync、child_process.spawnSync を偽物にして決める
 * - 古い版の見張り役は、本物と同じ場所（Mac はソケット、Windows は名前付きパイプ）で待ち受けるだけの偽物にする
 * - 古い版が止まるのを確かめ直す間隔（10 秒）は、t.mock.timers で進める
 * OS は、テストを流している OS にする（見張り役の待ち受けの場所が、OS で違うため）。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const { startFakeEngine, closedUrl } = require('./fixtures/fake-engine');
const github = require('./fixtures/fake-github');
const { routedFetch } = require('./fixtures/route-fetch');
const { makeDataDir } = require('./fixtures/keeper-env');
const { ENGINES, GITHUB_URL } = require('../scripts/engines/catalog');
const files = require('../scripts/engines/engine-files');
const { assetFor } = require('../scripts/engines/installer');
const { PortState } = require('../scripts/engines/probe');
const { canAutoStart } = require('../scripts/engines/keeper-client');
const { writeRecord } = require('../scripts/engines/keeper-record');
const text = require('../scripts/engines/setup-text');
const replacer = require('../scripts/engines/replacer');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const OLD = h.olderVersion(AIVISSPEECH.version);
// 古い版と表の版の間の版（前の版への入れ替えの記録に使う）
const BETWEEN = OLD.replace(/\.0$/, '.5');
const VOICEVOX_OLD = h.olderVersion(VOICEVOX.version);
// 表の版より新しい版（古いプラグインのタブから見た、新しいプラグインのタブが入れ替えた版）と、比べられない版（issue #58）
const NEWER = h.newerVersion(AIVISSPEECH.version);
const UNPARSABLE = h.unparsableVersion(AIVISSPEECH.version);
/** テストを流している OS（見張り役の待ち受けの場所を、本物と同じにするため） */
const PLATFORM = h.lookup({ '\\': 'win32' }, path.sep, 'darwin');
const MACHINE = { platform: PLATFORM, arch: 'x64' };
/** 本物の fetch（差し替えた fetch を重ねずに、本物の fetch に送るため） */
const REAL_FETCH = globalThis.fetch;
/** 時計を差し替えても待てるよう、読み込んだときの setImmediate を使う */
const realImmediate = setImmediate;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** 偽の tar --version の出力（7z を展開できる bsdtar） */
const TAR_VERSION = 'bsdtar 3.7.4 - libarchive 3.7.4 zlib/1.2.12 liblzma/5.4.3\n';

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');
/** テスト用の配布物（1 つのファイル） */
const ARCHIVE = Buffer.alloc(github.CHUNK_BYTES + 10, 'a');
const ARCHIVE_NAME = 'fake.7z.001';

/** 表のエンジン（base）の、配布物だけをテスト用にしたもの */
function testEngine(base) {
  const asset = { root: 'fake-root', files: [{ name: ARCHIVE_NAME, size: ARCHIVE.length, sha256: sha256(ARCHIVE) }] };
  return { ...base, assets: { 'darwin-x64': asset, 'win32-x64': asset } };
}

/** 偽の GitHub での、配布物の path */
const releasePath = (engine) => `/${engine.repository}/releases/download/${engine.version}/${ARCHIVE_NAME}`;

/** 偽の tar: -C のフォルダに、展開したことにしてエンジンのフォルダを作り、終了コード 0 で終わる */
const extract = (child) => {
  const [, , , dir] = child.args;
  fs.mkdirSync(path.join(dir, 'fake-root'), { recursive: true });
  for (const name of ['run', 'run.exe']) fs.writeFileSync(path.join(dir, 'fake-root', name), 'engine');
  realImmediate(() => child.finish(0));
};

/** 偽のエンジンを起動したことにする: エンジンのポートへの要求を偽のエンジンに届け、止めたら届かなくする */
const launch = (ctx) => (child) => {
  ctx.routes[ctx.origin] = ctx.server.url;
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    delete ctx.routes[ctx.origin];
    return kill(signal);
  };
};

/** 起動を頼まれていないコマンド */
const unexpected = (child) => assert.fail(`思いがけない spawn: ${child.command}`);

/** ms ミリ秒、本物の時間で待つ（時計を差し替えていても待てる） */
async function pause(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) await new Promise((resolve) => realImmediate(resolve));
}

/** condition() が true になるまで待つ（時計を差し替えていても待てるよう、performance.now() で数える） */
async function until(condition, label, timeoutMs = 5000) {
  const end = performance.now() + timeoutMs;
  while (!condition() && performance.now() < end) await new Promise((resolve) => realImmediate(resolve));
  assert.ok(condition(), `timed out: ${label}`);
}

/** 差し替えた時計を、古い版を確かめ直す間隔（10 秒）ずつ進めながら、condition() が true になるまで待つ */
async function tickUntil(t, condition, label) {
  const end = performance.now() + 5000;
  while (!condition() && performance.now() < end) {
    t.mock.timers.tick(10 * 1000);
    await pause(5);
  }
  assert.ok(condition(), `timed out: ${label}`);
}

/**
 * 古い版を入れたデータフォルダと、入れ替えを動かす用意をする
 * @param {object} options
 *   base       表のエンジン（初期値は AivisSpeech Engine）
 *   old        入っている古い版
 *   freeBytes  ディスクの空き
 *   speakers   新しい版の偽のエンジンが返す声の一覧（初期値は fake-engine.js のもの）
 */
async function setUp(t, { base = AIVISSPEECH, old = OLD, freeBytes = 500e9, speakers } = {}) {
  const engine = testEngine(base);
  const dataDir = makeDataDir(t);
  const paths = files.enginePaths(dataDir, engine, PLATFORM);
  const ctx = { engine, dataDir, paths, routes: {}, plan: {}, origin: `http://127.0.0.1:${engine.port}` };
  ctx.oldEngine = { ...engine, version: old };
  ctx.oldPaths = files.pathsForVersion(paths, ctx.oldEngine);
  fs.mkdirSync(ctx.oldPaths.install, { recursive: true });
  fs.writeFileSync(ctx.oldPaths.executable, 'old engine');
  ctx.oldState = { engine: engine.name, version: old, port: engine.port, status: 'done', installDir: ctx.oldPaths.install, voice: { result: 'already-chosen' } };
  files.writeState(paths, ctx.oldState);
  ctx.github = await github.startFakeGitHub(t, { files: { [releasePath(engine)]: ARCHIVE }, plan: ctx.plan });
  ctx.routes[GITHUB_URL] = ctx.github.url;
  ctx.server = await startFakeEngine(t, { version: engine.version, uuid: engine.uuid, ...h.lookup({ true: {} }, String(speakers === undefined), { speakers }) });
  t.mock.method(globalThis, 'fetch', routedFetch(ctx.routes, await closedUrl(), REAL_FETCH));
  t.mock.method(os, 'release', () => '30.0.0');
  t.mock.method(fs, 'statfsSync', () => ({ bavail: freeBytes, bsize: 1 }));
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0, stdout: TAR_VERSION }));
  const behaviors = { tar: extract, 'tar.exe': extract, run: launch(ctx), 'run.exe': launch(ctx) };
  fake.spawned.length = 0;
  fake.onSpawn = (child) => h.lookup(behaviors, path.basename(child.command), unexpected)(child);
  ctx.run = () => replacer.replace(engine, dataDir, MACHINE);
  ctx.replaceState = () => replacer.readReplaceState(paths);
  /** 起動したことにしたエンジン（表の版の実行ファイル） */
  ctx.launched = () => fake.spawned.filter((child) => child.command === paths.executable);
  return ctx;
}

/** 表の版を入れて確かめ終えたことにする */
function plantCurrent(ctx) {
  fs.mkdirSync(ctx.paths.install, { recursive: true });
  fs.writeFileSync(ctx.paths.executable, 'engine');
  files.writeState(ctx.paths, { engine: ctx.engine.name, version: ctx.engine.version, status: 'done', installDir: ctx.paths.install });
}

/** 古い版の見張り役のかわりに、本物と同じ場所で待ち受ける（つながれたら、数えて切る） */
async function listenAsKeeper(t, paths) {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  server.listen(paths.keeperSocket);
  await once(server, 'listening');
  const keeper = { connections: () => connections, close: () => new Promise((resolve) => server.close(() => resolve())) };
  t.after(() => server.close());
  return keeper;
}

/** fs で消したパス（rmSync、unlinkSync、rmdirSync に渡されたもの）を、消した順に記録する */
function recordRemovals(t) {
  const removed = [];
  for (const name of ['rmSync', 'unlinkSync', 'rmdirSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (target, ...rest) => {
      removed.push(String(target));
      return real.call(fs, target, ...rest);
    });
  }
  return removed;
}

/** setup.js と同じく、データフォルダのファイルから集めたエンジンの様子（setup-text.js の EngineView） */
const viewFromFiles = (ctx) => {
  const replace = replacer.readReplaceState(ctx.paths);
  return {
    engine: ctx.engine,
    paths: ctx.paths,
    asset: assetFor(ctx.engine, PLATFORM, 'x64'),
    installing: files.isInstalling(ctx.paths),
    installed: files.isInstalled(ctx.paths, ctx.engine),
    current: files.runnableEngine(ctx.engine, ctx.paths),
    replacing: files.isReplacing(ctx.paths),
    replace,
    replaceRetryAt: replacer.retryAt(replace),
    state: files.readState(ctx.paths),
    port: PortState.NONE,
    keeper: null,
    autoStart: true,
    record: null,
    idleMinutes: ctx.engine.idleMinutes,
  };
};
const LIST_MACHINE = { platform: PLATFORM, platformName: 'テストの PC', arch: 'x64', freeBytes: 500e9, totalMemory: 64 * 1024 ** 3 };

test('retryAt は、失敗したあとは続けて失敗した回数に応じて（すぐ、1 時間、6 時間、24 時間）、前提が足りなかったあとは 10 分あけた時刻を返す。ほかは null', () => {
  const finishedAt = '2026-12-04T00:00:00.000Z';
  const at = Date.parse(finishedAt);
  const failed = (failures) => ({ status: 'failed', failures, finishedAt });
  // [説明, 入れ替えの状態, やり直せる時刻]
  const cases = [
    ['記録がない', null, null],
    ['終わった時刻がない', { status: 'failed', failures: 2 }, null],
    ['入れ替えた', { status: 'done', finishedAt }, null],
    ['入れている途中の記録', { status: 'installing', finishedAt }, null],
    ['1 回目の失敗は、すぐ', failed(1), at],
    ['2 回目は 1 時間', failed(2), at + HOUR],
    ['3 回目は 6 時間', failed(3), at + 6 * HOUR],
    ['4 回目は 24 時間', failed(4), at + 24 * HOUR],
    ['5 回目からも 24 時間', failed(9), at + 24 * HOUR],
    ['回数が読めないときは 1 回目', failed('x'), at],
    ['回数が 1 より小さいときは 1 回目', failed(-3), at],
    ['前提が足りなかったときは 10 分', { status: 'blocked', finishedAt }, at + 10 * MINUTE],
  ];
  for (const [label, state, expected] of cases) assert.equal(replacer.retryAt(state), expected, label);
  assert.deepEqual([replacer.RETRY_DELAYS_MS, replacer.BLOCKED_RECHECK_MS], [[0, HOUR, 6 * HOUR, 24 * HOUR], 10 * MINUTE]);
});

test('replaceNeeded は、表の版より古い版が入っていれば true（入れ替えの処理が動いているとき、やり直せる時刻の前は false）。表の版が入っていれば、古い版のフォルダを消し直すときだけ true', async (t) => {
  const now = Date.now();
  const failedTwice = (version) => ({ version, status: 'failed', failures: 2, finishedAt: new Date(now).toISOString() });
  const blocked = { version: AIVISSPEECH.version, status: 'blocked', finishedAt: new Date(now).toISOString() };
  const leftover = { version: AIVISSPEECH.version, status: 'done', oldRemoveError: 'EBUSY' };
  const lock = (ctx) => fs.writeFileSync(ctx.paths.replaceLock, `${process.pid}`);
  const none = () => {};
  // [説明, 表の版も入れるか, 用意（ctx を受け取る）, 入れ替えの状態, 比べる時刻, 起動するか]
  const cases = [
    ['古い版が入っている', false, none, null, now, true],
    ['古い版、入れ替えの処理が動いている', false, lock, null, now, false],
    ['古い版、2 回続けて失敗した直後', false, none, failedTwice(AIVISSPEECH.version), now, false],
    ['古い版、2 回続けて失敗して 1 時間たった', false, none, failedTwice(AIVISSPEECH.version), now + HOUR, true],
    ['古い版、ほかの版への入れ替えに失敗した記録', false, none, failedTwice(BETWEEN), now, true],
    ['古い版、前提が足りなかった直後', false, none, blocked, now, false],
    ['古い版、前提が足りなくて 10 分たった', false, none, blocked, now + 10 * MINUTE, true],
    ['表の版が入っている', true, none, null, now, false],
    ['表の版、古い版のフォルダを消せなかった', true, none, leftover, now, true],
    ['表の版、古い版のフォルダを消せなかったが、入れ替えの処理が動いている', true, lock, leftover, now, false],
    ['表の版、古い版のフォルダを消せた', true, none, { ...leftover, oldRemoveError: null }, now, false],
  ];
  const PLANT = { true: plantCurrent, false: none };
  for (const [label, current, prepare, replaceState, at, expected] of cases) {
    const ctx = await setUp(t);
    PLANT[String(current)](ctx);
    prepare(ctx);
    files.writeState(files.replacePaths(ctx.paths), replaceState);
    assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, at), expected, label);
  }
  const empty = files.enginePaths(makeDataDir(t), AIVISSPEECH);
  assert.equal(replacer.replaceNeeded(AIVISSPEECH, empty), false, '何も入っていない（入れるのは setup の install）');
});

test('replaceNeededWhileRunning は、state.json の版と表の版だけを比べ（実行ファイルは見ない）、表の版のほうが新しければ true。入れ替えの処理が動いているとき、やり直せる時刻の前は false', async (t) => {
  const now = Date.now();
  // [説明, 用意（ctx を受け取る）, 起動するか]
  const cases = [
    ['版が違う', () => {}, true],
    ['版が違う（実行ファイルがなくても、確かめない）', (ctx) => fs.rmSync(ctx.oldPaths.executable), true],
    ['表の版', plantCurrent, false],
    ['確かめ終えていない', (ctx) => files.writeState(ctx.paths, { ...ctx.oldState, status: 'installing' }), false],
    ['state.json がない', (ctx) => fs.rmSync(ctx.paths.state), false],
    ['入れ替えの処理が動いている', (ctx) => fs.writeFileSync(ctx.paths.replaceLock, `${process.pid}`), false],
    [
      'やり直せる時刻の前',
      (ctx) => files.writeState(files.replacePaths(ctx.paths), { version: AIVISSPEECH.version, status: 'failed', failures: 3, finishedAt: new Date(now).toISOString() }),
      false,
    ],
  ];
  for (const [label, prepare, expected] of cases) {
    const ctx = await setUp(t);
    prepare(ctx);
    assert.equal(replacer.replaceNeededWhileRunning(ctx.engine, ctx.paths, now), expected, label);
  }
  const ctx = await setUp(t);
  assert.equal(replacer.replaceNeededWhileRunning(ctx.engine, ctx.paths), true, '時刻を渡さなければ、今の時刻で比べる');
});

test('replaceNeeded と replaceNeededWhileRunning は、表の版より新しい版か、比べられない版が入っていれば、入れ替えの処理を起動しない（古いプラグインのタブが、新しい版を古い版に戻さない。issue #58）', async (t) => {
  const now = Date.now();
  const failed = { version: AIVISSPEECH.version, status: 'failed', failures: 1, finishedAt: new Date(now - HOUR).toISOString() };
  const none = () => {};
  const writeFailed = (ctx) => files.writeState(files.replacePaths(ctx.paths), failed);
  // [説明, 入っている版, 用意（ctx を受け取る）, 起動するか]
  const cases = [
    ['表の版より古い版', OLD, none, true],
    ['表の版より新しい版', NEWER, none, false],
    ['表の版より新しい版（表の版への入れ替えに失敗して、やり直せる時刻を過ぎた）', NEWER, writeFailed, false],
    ['比べられない版（プレリリース）', UNPARSABLE, none, false],
    ['比べられない版（数字が 2 つ）', AIVISSPEECH.version.split('.').slice(0, 2).join('.'), none, false],
  ];
  for (const [label, version, prepare, expected] of cases) {
    const ctx = await setUp(t, { old: version });
    prepare(ctx);
    assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, now), expected, `${label}: 見張り役がいないとき`);
    assert.equal(replacer.replaceNeededWhileRunning(ctx.engine, ctx.paths, now), expected, `${label}: 見張り役がもう動いているとき`);
    assert.equal(files.runnableEngine(ctx.engine, ctx.paths).engine.version, version, `${label}: 見張り役は入っている版を起動する`);
  }
});

test('replace は、新しい版を入れて確かめ、state.json を表の版にし、古い版のフォルダだけを消す（AivisSpeech のデータの場所など、engines/（名前）/ の外には触らない）', async (t) => {
  const ctx = await setUp(t);
  fs.writeFileSync(path.join(ctx.paths.base, 'notes.txt'), 'ほかのファイル');
  const removed = recordRemovals(t);
  await ctx.run();

  const state = files.readState(ctx.paths);
  assert.deepEqual([state.status, state.version, state.installDir, state.launched, state.voice], ['done', AIVISSPEECH.version, ctx.paths.install, true, { result: 'already-chosen' }], '入れ終えたときの声の記録は引き継ぐ');
  assert.equal(files.isInstalled(ctx.paths, ctx.engine), true);
  const { status, version, from, oldInstallDir, failures, voice, oldRemoveError } = ctx.replaceState();
  assert.deepEqual({ status, version, from, oldInstallDir, failures, voice, oldRemoveError }, {
    status: 'done',
    version: AIVISSPEECH.version,
    from: OLD,
    oldInstallDir: ctx.oldPaths.install,
    failures: 0,
    voice: null,
    oldRemoveError: null,
  });
  assert.deepEqual(fs.readdirSync(ctx.paths.base).sort(), [AIVISSPEECH.version, 'engine.log', 'notes.txt', 'replace.json', 'state.json'], '古い版のフォルダを消し、印は残さない');
  assert.deepEqual(ctx.launched().map((child) => child.kills), [['SIGTERM']], '新しい版を起動して確かめ、止める');
  assert.ok(removed.includes(ctx.oldPaths.install), '古い版のフォルダを消した');
  assert.deepEqual(removed.filter((target) => !target.startsWith(`${ctx.paths.base}${path.sep}`)), [], '消したのは engines/aivisspeech/ の下だけ');
  assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths), false, 'もう入れ替えは要らない');
});

test('replace は、表の版より新しい版か、比べられない版が入っていても、表の版に入れ直す（どちらが新しいかは確かめない。自動では起動せず、/voice-reply:setup の install から起動したとき。issue #58）', async (t) => {
  // [説明, 入っている版]
  const cases = [
    ['表の版より新しい版', NEWER],
    ['比べられない版', UNPARSABLE],
  ];
  for (const [label, version] of cases) {
    const ctx = await setUp(t, { old: version });
    await ctx.run();
    const state = files.readState(ctx.paths);
    assert.deepEqual([state.status, state.version, state.installDir], ['done', AIVISSPEECH.version, ctx.paths.install], label);
    const { status, from, oldInstallDir, failures } = ctx.replaceState();
    assert.deepEqual({ status, from, oldInstallDir, failures }, { status: 'done', from: version, oldInstallDir: ctx.oldPaths.install, failures: 0 }, label);
    assert.deepEqual(fs.readdirSync(ctx.paths.base).sort(), [AIVISSPEECH.version, 'engine.log', 'replace.json', 'state.json'], `${label}: 入っていた版のフォルダを消す`);
  }
});

test('replace は、選んだ声（current-voice.json）を書き換えず、新しい版でどの声で読むかを #39 の探し方で決めて記録し、変わるときは一覧に出す', async (t) => {
  const zundamon = {
    name: 'ずんだもん',
    speaker_uuid: 'zundamon-uuid',
    styles: [
      { name: 'ノーマル', id: 3, type: 'streaming_talk' },
      { name: 'ささやき', id: 22, type: 'streaming_talk' },
    ],
  };
  const voice = (fields) => ({ engine: 'voicevox', speakerUuid: 'zundamon-uuid', speakerName: 'ずんだもん', ...fields });
  const changedLine = (from) => `  選んだ声の${from}は ${VOICEVOX.version} にないので、ずんだもん（ノーマル）で読む`;
  // [説明, current-voice.json の中身（null なら置かない）, 新しい版の声の一覧, replace.json の voice, 一覧に出る声の行]
  const cases = [
    ['スタイルが新しい版にもある', voice({ styleId: 22, styleName: 'ささやき' }), [zundamon], { result: 'kept' }, []],
    [
      'スタイルがない（同じ話者の最初のスタイルで読む）',
      voice({ styleId: 1, styleName: 'あまあま' }),
      [zundamon],
      { result: 'changed', from: 'ずんだもん（あまあま）', to: 'ずんだもん（ノーマル）' },
      [changedLine('ずんだもん（あまあま）')],
    ],
    [
      'スタイルがなく、選んだ声の名前も書いていない',
      { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 1 },
      [zundamon],
      { result: 'changed', from: '名前の分からない声（名前の分からないスタイル）', to: 'ずんだもん（ノーマル）' },
      [changedLine('名前の分からない声（名前の分からないスタイル）')],
    ],
    ['ほかのエンジンの声を選んでいる', { engine: 'aivisspeech', speakerUuid: 'mao', styleId: 1 }, [zundamon], null, []],
    ['OS の声を選んでいる', { engine: 'os' }, [zundamon], null, []],
    ['新しい版に、読み上げに使える声がない', voice({ styleId: 22, styleName: 'ささやき' }), [{ ...zundamon, styles: [{ name: '歌', id: 9, type: 'sing' }] }], null, []],
  ];
  for (const [label, saved, speakers, expected, lines] of cases) {
    const ctx = await setUp(t, { base: VOICEVOX, old: VOICEVOX_OLD, speakers });
    const voiceFile = path.join(ctx.dataDir, 'current-voice.json');
    fs.writeFileSync(voiceFile, JSON.stringify(saved));
    await ctx.run();
    assert.deepEqual(ctx.replaceState().voice, expected, label);
    assert.equal(fs.readFileSync(voiceFile, 'utf8'), JSON.stringify(saved), `${label}: current-voice.json は書き換えない`);
    const list = text.listText([viewFromFiles(ctx)], LIST_MACHINE).split('\n');
    assert.deepEqual(list.filter((line) => line.includes('にないので、')), lines, label);
  }
});

test('replace は、ディスクの空きが足りないなど前提が足りなければ、落とさずに理由を replace.json に書き、古い版のまま残す', async (t) => {
  const ctx = await setUp(t, { freeBytes: 1e9 });
  await ctx.run();
  const { status, version, from, oldInstallDir, problems, finishedAt } = ctx.replaceState();
  assert.deepEqual({ status, version, from, oldInstallDir }, { status: 'blocked', version: AIVISSPEECH.version, from: OLD, oldInstallDir: ctx.oldPaths.install });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^ディスクの空きが足りない（今の空きは 1 GB、要るのは 3 GB 以上）。/);
  assert.deepEqual(ctx.github.requests, [], '落とさない');
  assert.deepEqual(files.readState(ctx.paths), ctx.oldState, 'state.json は古い版のまま');
  assert.equal(files.runnableEngine(ctx.engine, ctx.paths).paths.executable, ctx.oldPaths.executable, '古い版で起動する');
  assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, Date.parse(finishedAt) + 10 * MINUTE - 1), false, '10 分は確かめ直さない');
  assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, Date.parse(finishedAt) + 10 * MINUTE), true, '10 分たったら確かめ直す');
  const list = text.listText([viewFromFiles(ctx)], LIST_MACHINE).split('\n');
  assert.ok(list.includes(`    - ${problems[0]}`), '一覧に理由を出す');
});

test('replace は、失敗したら古い版を残して古い版で起動できるようにし、続けて失敗した回数を数え、間をあけてやり直す。入れ替えられたら数え直す', async (t) => {
  const ctx = await setUp(t);
  ctx.plan[releasePath(ctx.engine)] = github.fail(503);
  // [何回目, 失敗したあとにあける時間]
  const rounds = [
    [1, 0],
    [2, HOUR],
    [3, 6 * HOUR],
  ];
  for (const [failures, wait] of rounds) {
    await ctx.run();
    const replaced = ctx.replaceState();
    assert.deepEqual([replaced.status, replaced.step, replaced.from, replaced.failures], ['failed', 'download', OLD, failures], `${failures} 回目`);
    assert.match(replaced.error, /^fake\.7z\.001 を落とせなかった（HTTP 503）。/);
    assert.deepEqual(files.readState(ctx.paths), ctx.oldState, `${failures} 回目: state.json は古い版のまま`);
    assert.deepEqual(fs.readdirSync(ctx.paths.base).sort(), [OLD, 'replace.json', 'state.json'], `${failures} 回目: 新しい版のファイルと印は残さない`);
    assert.deepEqual(files.runnableEngine(ctx.engine, ctx.paths), { engine: ctx.oldEngine, paths: ctx.oldPaths }, `${failures} 回目: 古い版で起動する`);
    assert.equal(canAutoStart(ctx.engine, ctx.paths, {}), true, `${failures} 回目: 見張り役は古い版を自動で起動できる`);
    const finishedAt = Date.parse(replaced.finishedAt);
    assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, finishedAt + wait - 1), false, `${failures} 回目: あける時間の前はやり直さない`);
    assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths, finishedAt + wait), true, `${failures} 回目: あける時間がたったらやり直す`);
  }
  delete ctx.plan[releasePath(ctx.engine)];
  await ctx.run();
  assert.deepEqual([ctx.replaceState().status, ctx.replaceState().failures], ['done', 0]);
});

test('replace は、前の版への入れ替えに失敗した記録があっても、表の版への入れ替えの失敗は 1 回目から数える', async (t) => {
  const ctx = await setUp(t);
  files.writeState(files.replacePaths(ctx.paths), { version: BETWEEN, status: 'failed', failures: 3, finishedAt: new Date().toISOString() });
  ctx.plan[releasePath(ctx.engine)] = github.fail(503);
  await ctx.run();
  assert.deepEqual([ctx.replaceState().version, ctx.replaceState().failures], [AIVISSPEECH.version, 1]);
  files.writeState(files.replacePaths(ctx.paths), { ...ctx.replaceState(), failures: 'x' });
  await ctx.run();
  assert.equal(ctx.replaceState().failures, 1, '回数が読めないときは 0 回として数える');
});

test('replace は、古い版のフォルダを消せなかったら理由を書き、次の replace で消し直す', async (t) => {
  const ctx = await setUp(t);
  const restore = h.hookFs('rmSync', { [ctx.oldPaths.install]: { other: h.throws('EBUSY') } });
  try {
    await ctx.run();
  } finally {
    // 失敗しても、差し替えた fs.rmSync を残さない（2 回目の replace と、あとのテストは本物で消す）
    restore();
  }
  assert.equal(files.isInstalled(ctx.paths, ctx.engine), true, '表の版に切り替えた');
  assert.equal(ctx.replaceState().oldRemoveError, 'EBUSY: injected by test');
  assert.equal(fs.existsSync(ctx.oldPaths.install), true);
  assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths), true, '消し直す');
  const list = text.listText([viewFromFiles(ctx)], LIST_MACHINE).split('\n');
  assert.ok(list.includes(`  ${OLD} のフォルダ（${ctx.oldPaths.install}）を消せなかった（EBUSY: injected by test）。次に読み上げで使うときに、消し直す`), '一覧に出す');
  await ctx.run();
  assert.equal(fs.existsSync(ctx.oldPaths.install), false);
  assert.equal(ctx.replaceState().oldRemoveError, null);
  assert.equal(replacer.replaceNeeded(ctx.engine, ctx.paths), false);
});

test('replace は、表の版が入っているとき、古い版のフォルダを消し直すのは、古い版を見張り役が動かしていないときで、engines/（名前）/ の直下の、表の版でないフォルダだけ', async (t) => {
  const outside = (ctx) => path.join(ctx.dataDir, 'elsewhere');
  // [説明, 用意（ctx を受け取る）, 入れ替えの状態に足すもの（ctx を受け取る）, 消すか, 消し直したあとの oldRemoveError]
  const cases = [
    ['見張り役の記録がない', async () => {}, () => ({}), true, null],
    ['記録は古い版だが、見張り役がいない', async (ctx) => writeRecord(ctx.paths, { executable: ctx.oldPaths.executable }), () => ({}), true, null],
    [
      '見張り役が古い版を動かしている',
      async (ctx) => {
        writeRecord(ctx.paths, { executable: ctx.oldPaths.executable });
        await listenAsKeeper(t, ctx.paths);
      },
      () => ({}),
      false,
      'EBUSY',
    ],
    [
      '見張り役が表の版を動かしている',
      async (ctx) => {
        writeRecord(ctx.paths, { executable: ctx.paths.executable });
        await listenAsKeeper(t, ctx.paths);
      },
      () => ({}),
      true,
      null,
    ],
    ['入れ替えた記録でない', async () => {}, () => ({ status: 'failed' }), false, 'EBUSY'],
    ['古い版のフォルダが書いていない', async () => {}, () => ({ oldInstallDir: null }), false, 'EBUSY'],
    ['書いてあるフォルダが engines/（名前）/ の直下でない', async () => {}, (ctx) => ({ oldInstallDir: outside(ctx) }), false, null],
    ['書いてあるフォルダが表の版のもの', async () => {}, (ctx) => ({ oldInstallDir: ctx.paths.install }), false, null],
  ];
  for (const [label, prepare, fields, removes, error] of cases) {
    const ctx = await setUp(t);
    plantCurrent(ctx);
    fs.mkdirSync(outside(ctx));
    await prepare(ctx);
    const replaceState = { version: AIVISSPEECH.version, status: 'done', from: OLD, oldInstallDir: ctx.oldPaths.install, oldRemoveError: 'EBUSY', ...fields(ctx) };
    files.writeState(files.replacePaths(ctx.paths), replaceState);
    await ctx.run();
    assert.equal(fs.existsSync(ctx.oldPaths.install), !removes, `${label}: 古い版のフォルダ`);
    assert.equal(ctx.replaceState().oldRemoveError, error, label);
    assert.deepEqual([fs.existsSync(outside(ctx)), files.isInstalled(ctx.paths, ctx.engine)], [true, true], `${label}: ほかのフォルダと表の版は消さない`);
    assert.deepEqual(ctx.github.requests, [], `${label}: 落とさない`);
  }
});

test('replace は、何も入っていなければ何もしない。ほかの入れ替えの処理が動いていれば（replace.lock）、何もせずに終わる', async (t) => {
  const ctx = await setUp(t);
  fs.writeFileSync(ctx.paths.replaceLock, `${process.pid}`);
  await ctx.run();
  assert.deepEqual([ctx.github.requests, ctx.replaceState(), fs.readFileSync(ctx.paths.replaceLock, 'utf8')], [[], null, `${process.pid}`], '入れ替えが動いている');
  const empty = makeDataDir(t);
  await replacer.replace(ctx.engine, empty, MACHINE);
  assert.deepEqual([ctx.github.requests, fs.readdirSync(path.join(empty, 'engines', 'aivisspeech'))], [[], []], '何も入っていない');
});

test('replace は、新しい版を起動して確かめる前に、古い版の見張り役がいなくなり、ポートが空き、install.lock を取れるまで待つ。待っている間も古い版を起動でき、2 つ目の入れ替えは何もしない', async (t) => {
  const ctx = await setUp(t);
  const keeper = await listenAsKeeper(t, ctx.paths);
  const oldEngine = await startFakeEngine(t, { uuid: ctx.engine.uuid, version: OLD });
  // install.lock を取れたときに、古い版がちょうど起動したことにする（取ってから確かめ直すと、ポートで動いている）
  const startOldOnLock = { armed: false };
  const ARM = { true: () => (ctx.routes[ctx.origin] = oldEngine.url), false: () => {} };
  const restore = h.hookFs(
    'linkSync',
    {
      [ctx.paths.lock]: {
        other: (real, args) => {
          const linked = real(...args);
          ARM[String(startOldOnLock.armed)]();
          startOldOnLock.armed = false;
          return linked;
        },
      },
    },
    { argIndex: 1 },
  );
  t.after(restore);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const running = h.track(ctx.run());
  await until(() => ctx.replaceState()?.step === 'waiting', '古い版が止まるのを待ち始める');

  await replacer.replace(ctx.engine, ctx.dataDir, MACHINE);
  assert.deepEqual(ctx.github.requests, [releasePath(ctx.engine)], '2 つ目の入れ替えは何もしない');
  assert.deepEqual([files.isReplacing(ctx.paths), files.isInstalling(ctx.paths)], [true, false], '待っている間は install.lock を持たない');
  assert.equal(canAutoStart(ctx.engine, ctx.paths, {}), true, '見張り役は古い版を起動できる');
  assert.equal(files.runnableEngine(ctx.engine, ctx.paths).paths.executable, ctx.oldPaths.executable);

  await tickUntil(t, () => keeper.connections() >= 2, '見張り役がいる間は、10 秒ごとに確かめ直す');
  await keeper.close();
  ctx.routes[ctx.origin] = oldEngine.url;
  await tickUntil(t, () => oldEngine.count('/engine_manifest') >= 2, 'ポートで古い版が動いている間も待つ');
  delete ctx.routes[ctx.origin];
  fs.writeFileSync(ctx.paths.lock, `${process.pid}`);
  await tickUntil(t, () => h.lookup(restore.counts, ctx.paths.lock, 0) >= 2, 'ほかの処理が install.lock を持っている間も待つ');
  const probes = oldEngine.count('/engine_manifest');
  startOldOnLock.armed = true;
  fs.rmSync(ctx.paths.lock);
  await tickUntil(t, () => oldEngine.count('/engine_manifest') > probes && !fs.existsSync(ctx.paths.lock), 'install.lock を取ってから確かめ直して動いていたら、印を戻して待つ');
  assert.deepEqual([ctx.launched(), files.readState(ctx.paths)], [[], ctx.oldState], 'ここまで、新しい版は起動していない');

  delete ctx.routes[ctx.origin];
  await tickUntil(t, () => running.settled, '空いたら、新しい版を起動して確かめる');
  assert.equal(ctx.launched().length, 1);
  assert.deepEqual([ctx.replaceState().status, files.readState(ctx.paths).version], ['done', AIVISSPEECH.version]);
  assert.deepEqual([fs.existsSync(ctx.paths.lock), fs.existsSync(ctx.paths.replaceLock), fs.existsSync(ctx.oldPaths.install)], [false, false, false]);
});
