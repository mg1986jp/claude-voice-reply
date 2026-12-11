/**
 * エンジンを入れる処理（scripts/engines/installer.js）のテスト: 前提の確かめ、落とす、照らす、展開する、起動して確かめる、止める、失敗したときの片付け
 *   node --test test/*.test.js
 *
 * 本物の GitHub やエンジンにはつながない。
 * - fetch の行き先を差し替え（test/fixtures/route-fetch.js）、https://github.com への要求は偽の GitHub（test/fixtures/fake-github.js）に、
 *   エンジンのポートへの要求は、エンジンを起動したことにしてから偽のエンジン（test/fixtures/fake-engine.js）に届ける。
 *   表にない行き先への要求は、何も待ち受けていないポートに送る（つながらずに失敗する）
 * - tar とエンジンは、child_process.spawn を偽物（test/fixtures/fake-spawn.js）にして、起動したことにする
 * - 待ち時間の上限（何も届かない、展開が終わらない、エンジンが応答しない・止まらない）は、t.mock.timers で進める
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const { startFakeEngine, closedUrl, fail, AIVISSPEECH_UUID, DEFAULT_SPEAKERS } = require('./fixtures/fake-engine');
const github = require('./fixtures/fake-github');
const { routedFetch } = require('./fixtures/route-fetch');
const { ENGINES, GITHUB_URL } = require('../scripts/engines/catalog');
const { enginePaths, isInstalled, readState } = require('../scripts/engines/engine-files');
const { WIN_TAR } = require('../scripts/lib/windows');
const { findProblems, install, assetFor, formatGb, startTimeoutMs } = require('../scripts/engines/installer');

const [AIVISSPEECH] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const OLD = h.olderVersion(AIVISSPEECH.version);
const ENGINE_ORIGIN = `http://127.0.0.1:${AIVISSPEECH.port}`;
const VOICEVOX_UUID = '074fc39e-678b-4c13-8916-ffca8d505d1d';
const GB = 1000 ** 3;

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');
/** 本物の fetch（1 つのテストで setUp を何回呼んでも、差し替えた fetch を重ねずに、本物の fetch に送るため） */
const REAL_FETCH = globalThis.fetch;

/** テスト用の配布物（分かれた 2 つのファイル。偽の GitHub が何回かに分けて送るよう、CHUNK_BYTES より大きくする） */
const PARTS = [
  ['fake-engine.7z.001', Buffer.alloc(3 * github.CHUNK_BYTES + 100, 'a')],
  ['fake-engine.7z.002', Buffer.alloc(github.CHUNK_BYTES + 7, 'b')],
];
/** 偽の tar が作るエンジンのフォルダの中身（[フォルダの中のパス, 中身]） */
const ENGINE_FILES = [
  ['run', 'engine'],
  ['run.exe', 'engine'],
  [path.join('lib', 'model.bin'), Buffer.alloc(1000)],
];
const ENGINE_BYTES = 6 + 6 + 1000;

/** 表の AivisSpeech Engine の、配布物だけをテスト用にしたもの */
function testEngine(parts = PARTS) {
  const asset = { root: 'fake-root', files: parts.map(([name, content]) => ({ name, size: content.length, sha256: sha256(content) })) };
  return { ...AIVISSPEECH, assets: { 'darwin-x64': asset, 'win32-x64': asset } };
}

/** 偽の GitHub での、配布物の path */
const releasePath = (engine, name) => `/${engine.repository}/releases/download/${engine.version}/${name}`;

/** 偽の tar: -C のフォルダに、展開したことにしてエンジンのフォルダを作り、終了コード 0 で終わる。展開を頼まれた配布物の中身を archives に入れる */
const extract = (archives) => (child) => {
  const [, archive, , dir] = child.args;
  archives.push(fs.readFileSync(archive));
  for (const [name, content] of ENGINE_FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, 'fake-root', name)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'fake-root', name), content);
  }
  setImmediate(() => child.finish(0));
};

/** 偽のエンジンを起動したことにする: エンジンのポートへの要求を server に届け、止めたら届かなくする */
const launch = (ctx, server) => (child) => {
  ctx.routes[ENGINE_ORIGIN] = server.url;
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    delete ctx.routes[ENGINE_ORIGIN];
    return kill(signal);
  };
};

/** 起動を頼まれていないコマンド */
const unexpected = (child) => assert.fail(`思いがけない spawn: ${child.command}`);

/**
 * 入れる処理を動かす用意をする
 * @param {object} options
 *   platform     入れる OS（'darwin' か 'win32'）
 *   parts        配布物
 *   engine       表のエンジンを変える関数（大きさや sha256 を変えるとき）
 *   plan         偽の GitHub の応え方（fake-github.js）
 *   server       起動したことにしたときに応える偽のエンジン（startFakeEngine の options。/version の版は、初期値を表の版にする）
 *   running      install の前から、エンジンのポートで応える偽のエンジン（startFakeEngine の options）。null なら何も応えない
 *   spawns       コマンドの名前ごとの、偽の子プロセスの動き（tar と、エンジンの実行ファイル）。表にない名前は、ふつうの動き
 */
async function setUp(t, { platform = 'darwin', parts = PARTS, engine: change = (engine) => engine, plan = {}, server = {}, running = null, spawns = {} } = {}) {
  const engine = change(testEngine(parts));
  const paths = enginePaths(h.makeWorkDir(t), engine, platform);
  const files = Object.fromEntries(parts.map(([name, content]) => [releasePath(engine, name), content]));
  const ctx = { engine, paths, platform, archives: [], routes: {} };
  ctx.github = await github.startFakeGitHub(t, { files, plan });
  ctx.routes[GITHUB_URL] = ctx.github.url;
  ctx.server = await startFakeEngine(t, { version: engine.version, ...server });
  const runningServers = { true: async () => null, false: async () => startFakeEngine(t, running) };
  ctx.running = await runningServers[String(running === null)]();
  const startRunning = { true: () => {}, false: () => (ctx.routes[ENGINE_ORIGIN] = ctx.running.url) };
  startRunning[String(running === null)]();
  t.mock.method(globalThis, 'fetch', routedFetch(ctx.routes, await closedUrl(), REAL_FETCH));
  const behaviors = { tar: extract(ctx.archives), 'tar.exe': extract(ctx.archives), run: launch(ctx, ctx.server), 'run.exe': launch(ctx, ctx.server), ...spawns };
  fake.spawned.length = 0;
  fake.onSpawn = (child) => h.lookup(behaviors, path.basename(child.command), unexpected)(child);
  ctx.run = () => install(engine, paths, { platform, arch: 'x64' });
  /** 起動したエンジン（偽の子プロセス）。起動していなければ undefined */
  ctx.engineChild = () => fake.spawned.find((child) => child.command === paths.executable);
  return ctx;
}

/** state.json の、時刻を除いた中身（時刻は ISO 8601 の文字列であることだけを確かめる） */
function stateWithoutTimes(paths) {
  const { startedAt, updatedAt, finishedAt, ...rest } = readState(paths);
  for (const time of [startedAt, updatedAt, finishedAt]) assert.equal(new Date(time).toISOString(), time);
  return rest;
}

/** 失敗したときの state.json（時刻を除く） */
const failedState = (ctx, step, error, extra = {}) => ({
  engine: 'aivisspeech',
  version: AIVISSPEECH.version,
  port: AIVISSPEECH.port,
  status: 'failed',
  step,
  downloaded: PARTS[0][1].length + PARTS[1][1].length,
  total: PARTS[0][1].length + PARTS[1][1].length,
  error,
  cleanupError: null,
  ...extra,
});

/** データフォルダの engines/aivisspeech に残っているもの */
const leftovers = (ctx) => fs.readdirSync(ctx.paths.base).sort();

/** AivisSpeech Engine が、Mac で自分で書くログ */
const MAC_OWN_LOG = '~/Library/Application Support/AivisSpeech-Engine/Logs/AivisSpeech-Engine.log';
/** 起動に失敗したときに、Mac で確かめるログ（engine.log と、AivisSpeech Engine が自分で書くログ） */
const logsToCheck = (ctx) => `エンジンのログ（${ctx.paths.log} と、エンジンが自分で書く ${MAC_OWN_LOG}）`;

/** タイマーを偽物にしている間に、condition() が true になるまで待つ（setImmediate で、本物の入出力を進める） */
async function waitWithMockedTimers(condition, label) {
  for (let i = 0; i < 100000 && !condition(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(condition(), `timed out: ${label}`);
}

test('formatGb は、10 の 9 乗バイトを 1 GB として、10 GB より小さいときは小数 2 桁まで、それより大きいときは整数で書く', () => {
  // [バイト, 文字]
  const cases = [
    [0, '0 GB'],
    [0.52 * GB, '0.52 GB'],
    [3 * GB, '3 GB'],
    [1894043993, '1.89 GB'],
    [9.999 * GB, '10 GB'],
    [10 * GB, '10 GB'],
    [267.4 * GB, '267 GB'],
  ];
  for (const [bytes, expected] of cases) assert.equal(formatGb(bytes), expected, String(bytes));
});

test('assetFor は、この PC 向けの配布物を返し、ない組み合わせでは null を返す', () => {
  assert.equal(assetFor(AIVISSPEECH, 'darwin', 'x64'), AIVISSPEECH.assets['darwin-x64']);
  assert.equal(assetFor(AIVISSPEECH, 'win32', 'arm64'), null);
  assert.equal(assetFor(AIVISSPEECH, 'linux', 'x64'), null);
});

test('findProblems は、入れる前に足りないことを、何が足りないかと、どうすればよいかの文で返す。足りていれば空', () => {
  const ok = { platform: 'darwin', arch: 'x64', release: 22, freeBytes: 3 * GB, canExtract: true };
  const macPaths = enginePaths('/data', AIVISSPEECH, 'darwin');
  // 置き場所の一番長いパス = データフォルダ + 「/engines/aivisspeech/（表の版）.partial/Windows-x64」 + 表の longestPath。
  // 版の文字数と longestPath は表で変わるので、ちょうど上限（259 文字）になるデータフォルダの長さを、表の値から求める
  const winDir = (length) => `C:${'x'.repeat(length - 2)}`;
  const winPaths = (length) => enginePaths(winDir(length), AIVISSPEECH, 'win32');
  const winTail = path.join(winPaths(100).partial, AIVISSPEECH.assets['win32-x64'].root).length - 100;
  const fitLength = 259 - winTail - AIVISSPEECH.longestPath;
  const winOk = { ...ok, platform: 'win32', release: 10 };
  const TAR_MESSAGE = (tar) =>
    `${tar} で 7z を展開できない（展開に要る bsdtar と liblzma がない）。OS を新しくするか、エンジンを自分で入れて起動する（README の「setup を使わずに入れる」を参照）。`;
  // [説明, 置き場所, この PC のこと, 足りないこと]
  const cases = [
    ['足りている', macPaths, ok, []],
    ['配布物がない（ほかは確かめない）', macPaths, { ...ok, arch: 'ia32', release: 10, freeBytes: null, canExtract: false }, ['この PC（Mac、ia32）向けの AivisSpeech Engine の配布物はない（あるのは darwin-arm64、darwin-x64、win32-x64）。']],
    ['OS が古い', macPaths, { ...ok, release: 21 }, [`AivisSpeech Engine ${AIVISSPEECH.version} は macOS 13 以降で動く。OS を新しくしてから、もう一度入れる。`]],
    ['空きを確かめられない', macPaths, { ...ok, freeBytes: null }, ['ディスクの空きを確かめられなかった。Node.js が 18.15 より古いときは確かめられないので、新しくしてから、もう一度入れる。']],
    ['空きが足りない', macPaths, { ...ok, freeBytes: 2.5 * GB }, ['ディスクの空きが足りない（今の空きは 2.5 GB、要るのは 3 GB 以上）。空きを作ってから、もう一度入れる。']],
    ['tar で 7z を展開できない', macPaths, { ...ok, canExtract: false }, [TAR_MESSAGE('/usr/bin/tar')]],
    ['Windows で、パスがちょうど上限', winPaths(fitLength), winOk, []],
    [
      'Windows で、パスが上限を超える',
      winPaths(fitLength + 1),
      winOk,
      ['置き場所のパスが長すぎる（一番長いところで 260 文字になり、上限の 259 文字を超える）。エンジンを自分で短いパスの場所に入れて起動する（README の「setup を使わずに入れる」を参照）。'],
    ],
    [
      'いくつも足りない（OS、空き、tar の順）',
      macPaths,
      { ...ok, release: 21, freeBytes: 1 * GB, canExtract: false },
      [
        `AivisSpeech Engine ${AIVISSPEECH.version} は macOS 13 以降で動く。OS を新しくしてから、もう一度入れる。`,
        'ディスクの空きが足りない（今の空きは 1 GB、要るのは 3 GB 以上）。空きを作ってから、もう一度入れる。',
        TAR_MESSAGE('/usr/bin/tar'),
      ],
    ],
  ];
  for (const [label, paths, facts, expected] of cases) assert.deepEqual(findProblems(AIVISSPEECH, paths, facts), expected, label);
});

test('install は、分かれた配布物を順に落としてつなぎ、照らして展開し、エンジンを起動して確かめたら止めて、結果を書く', async (t) => {
  const ctx = await setUp(t);
  const { paths } = ctx;
  // 前の失敗で残った途中のファイルと、実行ファイルのないエンジンのフォルダ
  fs.mkdirSync(paths.partial, { recursive: true });
  fs.writeFileSync(paths.archive, 'old');
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(path.join(paths.install, 'old.txt'), 'old');

  assert.deepEqual(await ctx.run(), DEFAULT_SPEAKERS, '確かめたときの声の一覧（/speakers の中身）を返す（setup-worker.js が初期の声を選ぶのに使う）');

  const total = PARTS[0][1].length + PARTS[1][1].length;
  assert.deepEqual(stateWithoutTimes(paths), {
    engine: 'aivisspeech',
    version: AIVISSPEECH.version,
    port: AIVISSPEECH.port,
    status: 'done',
    step: 'start',
    downloaded: total,
    total,
    launched: true,
    installDir: paths.install,
    diskUsage: ENGINE_BYTES,
    voices: 1,
    sends: AIVISSPEECH.sends.summary,
  });
  assert.deepEqual(ctx.github.requests, PARTS.map(([name]) => releasePath(ctx.engine, name)));
  assert.deepEqual(ctx.archives, [Buffer.concat(PARTS.map(([, content]) => content))], 'つないだものを展開する');
  const [tar, engine] = fake.spawned;
  assert.deepEqual([tar.command, tar.args, tar.options], ['/usr/bin/tar', ['-xf', paths.archive, '-C', paths.partial], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }]);
  assert.deepEqual([engine.command, engine.args, engine.options.cwd, engine.options.stdio.slice(0, 2), engine.options.windowsHide], [paths.executable, AIVISSPEECH.args, paths.install, ['ignore', 'ignore'], true]);
  assert.equal(typeof engine.options.stdio[2], 'number', '標準エラー出力は engine.log に書く');
  assert.deepEqual(engine.kills, ['SIGTERM'], '確かめたら止める');
  assert.deepEqual(ctx.server.requests.map((request) => request.path), ['/version', '/engine_manifest', '/version', '/speakers']);
  assert.deepEqual(leftovers(ctx), [AIVISSPEECH.version, 'engine.log', 'state.json'], '途中のファイルは消す');
  assert.deepEqual(fs.readdirSync(paths.install).sort(), ['lib', 'run', 'run.exe'], '前のエンジンのフォルダの中身は残さない');
  assert.equal(isInstalled(paths, ctx.engine), true);
});

test('install は、前の実行が、展開したフォルダの名前を変えたあと、確かめ終える前に止まっていても（PC が落ちたなど）、入れ直せる', async (t) => {
  const ctx = await setUp(t);
  const { paths } = ctx;
  // 前の実行が残したもの: 実行ファイルのあるエンジンのフォルダと、確かめている途中の状態
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.executable, 'old');
  fs.writeFileSync(path.join(paths.install, 'old.txt'), 'old');
  fs.writeFileSync(paths.state, JSON.stringify({ engine: 'aivisspeech', version: AIVISSPEECH.version, status: 'installing', step: 'start' }));
  assert.equal(isInstalled(paths, ctx.engine), false, '確かめ終えていないエンジンは、入っていないとする');

  await ctx.run();

  assert.equal(readState(paths).status, 'done');
  assert.deepEqual(fs.readdirSync(paths.install).sort(), ['lib', 'run', 'run.exe'], '前の実行が残したエンジンのフォルダは、入れ直したものに替わる');
  assert.equal(isInstalled(paths, ctx.engine), true);
});

test('install は、Windows では System32 の tar で展開し、run.exe を起動する', async (t) => {
  const ctx = await setUp(t, { platform: 'win32' });
  await ctx.run();
  assert.equal(readState(ctx.paths).status, 'done');
  assert.deepEqual(fake.spawned.map((child) => child.command), [WIN_TAR, ctx.paths.executable]);
  assert.equal(path.basename(ctx.paths.executable), 'run.exe');
});

test('install は、起動する前にエンジンがほかで動き始めていたら、起動せずにそのエンジンを確かめ、止めない。版が違っても失敗にしない', async (t) => {
  const ctx = await setUp(t, { running: { version: OLD } });
  assert.deepEqual(await ctx.run(), DEFAULT_SPEAKERS, '動いていたエンジンの声の一覧を返す');
  const state = readState(ctx.paths);
  assert.deepEqual([state.status, state.launched, state.voices], ['done', false, 1]);
  assert.equal(ctx.running.count('/version'), 0, '版は確かめない（入れたファイルは、sha256 で照らしてある）');
  assert.equal(ctx.engineChild(), undefined, '起動しない');
  assert.equal(ctx.routes[ENGINE_ORIGIN], ctx.running.url, '止めない');
});

test('install は、展開し終えてから起動する前に beforeStart を呼び、渡した関数で状態に書き足せる（入れ替えで、古い版が止まるのを待つところ）', async (t) => {
  const ctx = await setUp(t);
  const seen = [];
  const speakers = await install(ctx.engine, ctx.paths, { platform: 'darwin', arch: 'x64' }, {
    beforeStart: async (write) => {
      seen.push([readState(ctx.paths).step, fs.existsSync(ctx.paths.executable), fs.existsSync(ctx.paths.partial), ctx.engineChild()]);
      write({ step: 'waiting' });
      seen.push(readState(ctx.paths).step);
    },
  });
  assert.deepEqual(speakers, DEFAULT_SPEAKERS);
  assert.deepEqual(seen, [['extract', true, false, undefined], 'waiting'], '展開したフォルダの名前を変えたあと、起動する前に呼ぶ');
  assert.deepEqual([readState(ctx.paths).status, readState(ctx.paths).step, readState(ctx.paths).launched], ['done', 'start', true]);
});

test('install は、mustLaunch のとき、起動する直前にエンジンがほかで動き始めていたら、そのエンジンを確かめずに失敗にし、展開したエンジンのフォルダを消す', async (t) => {
  const ctx = await setUp(t, { running: { version: AIVISSPEECH.version } });
  assert.equal(await install(ctx.engine, ctx.paths, { platform: 'darwin', arch: 'x64' }, { mustLaunch: true }), null);
  assert.deepEqual(
    stateWithoutTimes(ctx.paths),
    failedState(ctx, 'start', '起動する直前に、ポート 10101 でほかの AivisSpeech Engine が動き始めたので、新しい版を起動して確かめられなかった。'),
  );
  assert.equal(ctx.engineChild(), undefined, '起動しない');
  assert.equal(ctx.running.count('/speakers'), 0, '動いていたエンジンは確かめない');
  assert.deepEqual(leftovers(ctx), ['state.json']);
});

test('install は、ポートをほかのものが使っていたら止まり、展開したエンジンのフォルダを消す（次の install で入れ直せる）', async (t) => {
  const ctx = await setUp(t, { running: { uuid: VOICEVOX_UUID } });
  await ctx.run();
  assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'start', 'ポート 10101 をほかのものが使っている。それを止めてから、もう一度入れる。'));
  assert.equal(ctx.engineChild(), undefined);
  assert.deepEqual(leftovers(ctx), ['state.json']);
  assert.equal(isInstalled(ctx.paths, ctx.engine), false);
});

test('install は、起動したエンジンの確かめで失敗したら、エンジンを止めてから、展開したエンジンのフォルダを消す（次の install で入れ直せる）', async (t) => {
  // [説明, 起動したことにした偽のエンジン, 失敗の文]
  const cases = [
    ['uuid が違う', { uuid: VOICEVOX_UUID }, 'ポート 10101 で応答したのは AivisSpeech Engine ではなかった（/engine_manifest の uuid が違う）。'],
    [
      '版が違う',
      { version: OLD },
      `ポート 10101 で応答した AivisSpeech Engine の版が "${OLD}" で、入れた ${AIVISSPEECH.version} と違った。ほかで動いている AivisSpeech Engine（アプリなど）があれば止めてから、もう一度入れる。`,
    ],
    // 1 回目は、応答するまで待つときの問い合わせ
    ['版を取れない', { plan: { '/version': { 2: fail(500) } } }, '版（/version）を取れなかった（HTTP 500）。'],
    ['声の一覧を取れない', { plan: { '/speakers': { other: fail(500) } } }, '声の一覧（/speakers）を取れなかった（HTTP 500）。'],
    ['声が 1 つもない', { speakers: [] }, '声が 1 つも入っていなかった（/speakers が空）。'],
    ['声の一覧が並びでない', { speakers: {} }, '声が 1 つも入っていなかった（/speakers が空）。'],
  ];
  for (const [label, server, error] of cases) {
    const ctx = await setUp(t, { server });
    assert.equal(await ctx.run(), null, `${label}: 入れられなかったときは null を返す`);
    assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'start', error), label);
    assert.deepEqual(ctx.engineChild().kills, ['SIGTERM'], `${label}: エンジンを止める`);
    assert.deepEqual(leftovers(ctx), ['engine.log', 'state.json'], `${label}: エンジンのフォルダを消す`);
    assert.equal(isInstalled(ctx.paths, ctx.engine), false, label);
  }
});

test('install は、確かめで失敗したあと、もう一度 install すれば入れ直せる', async (t) => {
  const ctx = await setUp(t, { server: { uuid: VOICEVOX_UUID } });
  await ctx.run();
  assert.equal(readState(ctx.paths).status, 'failed');
  const good = await startFakeEngine(t, { version: ctx.engine.version });
  fake.onSpawn = (child) => h.lookup({ tar: extract(ctx.archives), run: launch(ctx, good) }, path.basename(child.command), unexpected)(child);
  await ctx.run();
  assert.equal(readState(ctx.paths).status, 'done');
  assert.equal(isInstalled(ctx.paths, ctx.engine), true);
});

test('install は、起動したエンジンが応答する前に終わったら、その理由を書いて、展開したエンジンのフォルダを消す', async (t) => {
  // [説明, 偽のエンジンの動き, 失敗の理由]
  const cases = [
    ['終了コードで終わった', (child) => setImmediate(() => child.finish(1)), '起動の途中で終わった（終了コード 1）'],
    ['シグナルで終わった', (child) => setImmediate(() => child.finish(null, 'SIGSEGV')), '起動の途中で終わった（SIGSEGV）'],
    ['起動できなかった', (child) => setImmediate(() => child.emit('error', new Error('spawn EACCES'))), '起動できなかった（spawn EACCES）'],
  ];
  for (const [label, behavior, reason] of cases) {
    const ctx = await setUp(t, { spawns: { run: behavior } });
    await ctx.run();
    const error = `AivisSpeech Engine が${reason}。${logsToCheck(ctx)}を確かめてから、もう一度入れる。`;
    assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'start', error), label);
    assert.deepEqual(ctx.engineChild().kills, [], `${label}: 終わったエンジンは止めない`);
    assert.deepEqual(leftovers(ctx), ['engine.log', 'state.json'], label);
  }
});

test('起動に失敗したときの文は、engine.log と、エンジンが自分で書くログを、OS ごとの場所で出す。自分で書かないエンジンは engine.log だけを出す', async (t) => {
  const exitEarly = (child) => setImmediate(() => child.finish(1));
  /** ログを自分で書かないエンジン（VOICEVOX ENGINE など。表に logFiles がない） */
  const withoutOwnLog = ({ logFiles, ...engine }) => engine;
  // [説明, 入れる OS, 表のエンジンを変える関数, 確かめるログ]
  const cases = [
    ['Mac', 'darwin', (engine) => engine, (ctx) => logsToCheck(ctx)],
    [
      'Windows',
      'win32',
      (engine) => engine,
      (ctx) => `エンジンのログ（${ctx.paths.log} と、エンジンが自分で書く %APPDATA%\\AivisSpeech-Engine\\Logs\\AivisSpeech-Engine.log）`,
    ],
    ['ログを自分で書かないエンジン', 'darwin', withoutOwnLog, (ctx) => `エンジンのログ（${ctx.paths.log}）`],
  ];
  for (const [label, platform, change, logs] of cases) {
    const ctx = await setUp(t, { platform, engine: change, spawns: { run: exitEarly, 'run.exe': exitEarly } });
    await ctx.run();
    assert.equal(readState(ctx.paths).error, `AivisSpeech Engine が起動の途中で終わった（終了コード 1）。${logs(ctx)}を確かめてから、もう一度入れる。`, label);
  }
});

test('install は、起動したエンジンが 5 分たっても応答しなければ止めて、展開したエンジンのフォルダを消す', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const ctx = await setUp(t, { spawns: { run: () => {} } });
  const running = h.track(ctx.run());
  await waitWithMockedTimers(() => ctx.engineChild() !== undefined, 'エンジンを起動する');
  for (let i = 0; i < 1000 && !running.settled; i += 1) {
    t.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await running.promise;
  const error = `AivisSpeech Engine が5 分たっても応答しなかった。${logsToCheck(ctx)}を確かめてから、もう一度入れる。`;
  assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'start', error));
  assert.deepEqual(ctx.engineChild().kills, ['SIGTERM']);
  assert.deepEqual(leftovers(ctx), ['engine.log', 'state.json']);
});

test('startTimeoutMs は、VOICE_REPLY_INSTALL_START_SECONDS が 1 以上の整数ならその秒数、ほかは 5 分（CI の real-engine だけが渡す）', () => {
  const FIVE_MINUTES = 5 * 60 * 1000;
  // [説明, 環境変数, 待つ上限（ミリ秒）]
  const cases = [
    ['ない', {}, FIVE_MINUTES],
    ['600 秒', { VOICE_REPLY_INSTALL_START_SECONDS: '600' }, 600 * 1000],
    ['1 秒', { VOICE_REPLY_INSTALL_START_SECONDS: '1' }, 1000],
    ['空', { VOICE_REPLY_INSTALL_START_SECONDS: '' }, FIVE_MINUTES],
    ['0', { VOICE_REPLY_INSTALL_START_SECONDS: '0' }, FIVE_MINUTES],
    ['負の数', { VOICE_REPLY_INSTALL_START_SECONDS: '-600' }, FIVE_MINUTES],
    ['整数でない', { VOICE_REPLY_INSTALL_START_SECONDS: '1.5' }, FIVE_MINUTES],
    ['数でない', { VOICE_REPLY_INSTALL_START_SECONDS: '10m' }, FIVE_MINUTES],
  ];
  for (const [label, env, expected] of cases) assert.equal(startTimeoutMs(env), expected, label);
});

test('install は、options の env の VOICE_REPLY_INSTALL_START_SECONDS があれば、その秒数（600 秒）まで起動を待ってから止める', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const ctx = await setUp(t, { spawns: { run: () => {} } });
  const running = h.track(install(ctx.engine, ctx.paths, { platform: ctx.platform, arch: 'x64' }, { env: { VOICE_REPLY_INSTALL_START_SECONDS: '600' } }));
  await waitWithMockedTimers(() => ctx.engineChild() !== undefined, 'エンジンを起動する');
  const tick = async (seconds) => {
    for (let i = 0; i < seconds && !running.settled; i += 1) {
      t.mock.timers.tick(1000);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await tick(5 * 60 + 10);
  assert.equal(running.settled, false, '5 分では止めない');
  await tick(1000);
  await running.promise;
  const error = `AivisSpeech Engine が10 分たっても応答しなかった。${logsToCheck(ctx)}を確かめてから、もう一度入れる。`;
  assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'start', error));
  const { startedAt, finishedAt } = readState(ctx.paths);
  assert.ok(Date.parse(finishedAt) - Date.parse(startedAt) >= 600 * 1000, `600 秒は待った（${startedAt} 〜 ${finishedAt}）`);
  assert.deepEqual(ctx.engineChild().kills, ['SIGTERM']);
});

test('install は、止めたエンジンが 15 秒のうちに終わらなければ、強制的に終わらせる', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stubborn = (ctx) => (child) => {
    launch(ctx, ctx.server)(child);
    const kill = child.kill;
    // SIGTERM では終わらず、SIGKILL で終わる
    const signals = { SIGKILL: (signal) => kill(signal) };
    child.kill = (signal = 'SIGTERM') => h.lookup(signals, signal, () => child.kills.push(signal))(signal);
  };
  const ctx = await setUp(t);
  fake.onSpawn = (child) => h.lookup({ tar: extract(ctx.archives), run: stubborn(ctx) }, path.basename(child.command), unexpected)(child);
  const running = h.track(ctx.run());
  await waitWithMockedTimers(() => fake.spawned.some((child) => child.kills.length === 1), 'SIGTERM を送る');
  t.mock.timers.tick(14999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ctx.engineChild().kills, ['SIGTERM'], '15 秒までは待つ');
  t.mock.timers.tick(1);
  await running.promise;
  assert.deepEqual(ctx.engineChild().kills, ['SIGTERM', 'SIGKILL']);
  assert.equal(readState(ctx.paths).status, 'done');
});

test('install は、落とすところで失敗したら、その理由を書き、途中のファイルを消す（エンジンのフォルダはまだ作っていない）', async (t) => {
  const size = PARTS[0][1].length;
  const wrongSha = '0'.repeat(64);
  // [説明, setUp の options, 失敗の文]
  const cases = [
    ['HTTP 404', { plan: { [releasePath(AIVISSPEECH, PARTS[1][0])]: github.fail(404) } }, 'fake-engine.7z.002 を落とせなかった（HTTP 404）。しばらくしてから、もう一度入れる。'],
    [
      '大きさが合わない',
      { engine: (engine) => ({ ...engine, assets: { 'darwin-x64': { ...engine.assets['darwin-x64'], files: [{ ...engine.assets['darwin-x64'].files[0], size: size + 1 }, engine.assets['darwin-x64'].files[1]] } } }) },
      `fake-engine.7z.001 の大きさが、このプラグインに書いてある大きさと合わない（落としたのは ${size} バイト、書いてあるのは ${size + 1} バイト）。もう一度入れる。`,
    ],
    [
      'sha256 が合わない',
      { engine: (engine) => ({ ...engine, assets: { 'darwin-x64': { ...engine.assets['darwin-x64'], files: [{ ...engine.assets['darwin-x64'].files[0], sha256: wrongSha }, engine.assets['darwin-x64'].files[1]] } } }) },
      `fake-engine.7z.001 の sha256 が、このプラグインに書いてある値と合わない（落としたものは ${sha256(PARTS[0][1])}）。落とす途中で壊れたか、配布物が差し替えられた。もう一度入れても合わないときは、このプラグインの更新を待つ。`,
    ],
  ];
  for (const [label, options, error] of cases) {
    const ctx = await setUp(t, options);
    assert.equal(await ctx.run(), null, `${label}: 落とすところで失敗したときも null を返す`);
    const state = stateWithoutTimes(ctx.paths);
    assert.deepEqual([state.status, state.step, state.error, state.cleanupError], ['failed', 'download', error, null], label);
    assert.deepEqual(leftovers(ctx), ['state.json'], label);
    assert.deepEqual(fake.spawned, [], `${label}: 展開しない`);
  }
});

test('install は、落とす途中でつながりが切れたとき、ディスクに書けないときは、その理由と直し方を書く', async (t) => {
  const cut = await setUp(t, { plan: { [releasePath(AIVISSPEECH, PARTS[0][0])]: github.cut } });
  await cut.run();
  assert.match(readState(cut.paths).error, /^fake-engine\.7z\.001 を落とせなかった（.+）。ネットワークを確かめてから、もう一度入れる。$/);
  assert.deepEqual(leftovers(cut), ['state.json']);

  // fetch の失敗は TypeError であることだけが決まっていて、理由（cause）が付くとは限らない
  const noCause = await setUp(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed');
  });
  try {
    await noCause.run();
  } finally {
    fetch.mock.restore();
  }
  assert.equal(readState(noCause.paths).error, 'fake-engine.7z.001 を落とせなかった（fetch failed）。ネットワークを確かめてから、もう一度入れる。');

  // [説明, 書くときの失敗の code, 失敗の文]
  const cases = [
    [
      'ディスクの空きがなくなった',
      'ENOSPC',
      (ctx) => `fake-engine.7z.001 を落とす途中で、ディスクの空きがなくなった。${ctx.paths.base} のあるディスクに空きを作ってから、もう一度入れる。`,
    ],
    [
      'ほかの理由で書けない',
      'EIO',
      (ctx) =>
        `fake-engine.7z.001 を ${ctx.paths.base} に書けなかった（EIO: injected by test）。データフォルダ（${ctx.paths.base}）に書き込めるかを確かめてから、もう一度入れる。`,
    ],
  ];
  for (const [label, code, error] of cases) {
    const ctx = await setUp(t);
    const open = t.mock.method(fs.promises, 'open', async () => ({
      write: async () => {
        throw h.fsError(code);
      },
      close: async () => {},
    }));
    try {
      await ctx.run();
    } finally {
      open.mock.restore();
    }
    assert.equal(readState(ctx.paths).error, error(ctx), label);
  }
});

test('install は、落としたものを一度に書けなくても、残りを続けて書く。1 回の書き込みで 1 バイトも進まなければ、書き込みの失敗にする', async (t) => {
  // 毎回、頼まれた量の半分（端数は切り上げ）だけを書けるディスク
  const realOpen = fs.promises.open;
  const half = await setUp(t);
  const openHalf = t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await realOpen(...args);
    return {
      write: (buffer, offset = 0, length = buffer.length - offset) => handle.write(buffer, offset, Math.ceil(length / 2)),
      close: () => handle.close(),
    };
  });
  try {
    await half.run();
  } finally {
    openHalf.mock.restore();
  }
  assert.equal(readState(half.paths).status, 'done');
  // 違うときに、大きな Buffer どうしの差分を作らないよう、大きさと sha256 で比べる
  const digest = (buffer) => ({ bytes: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') });
  assert.deepEqual(half.archives.map(digest), [digest(Buffer.concat(PARTS.map(([, content]) => content)))], '落としたものを、欠けずに書いてから展開する');

  // 書き込みが 1 バイトも進まないディスク（止まらずに書き続けない）
  const stuck = await setUp(t);
  const openStuck = t.mock.method(fs.promises, 'open', async () => ({ write: async () => ({ bytesWritten: 0 }), close: async () => {} }));
  try {
    await stuck.run();
  } finally {
    openStuck.mock.restore();
  }
  assert.equal(
    readState(stuck.paths).error,
    `fake-engine.7z.001 を ${stuck.paths.base} に書けなかった（1 回の書き込みで、1 バイトも進まなかった）。データフォルダ（${stuck.paths.base}）に書き込めるかを確かめてから、もう一度入れる。`,
  );
  assert.deepEqual(stuck.archives, [], '展開しない');
});

test('install は、落とす途中で 60 秒のあいだ何も届かなければやめる', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await setUp(t, { plan: { [releasePath(AIVISSPEECH, PARTS[0][0])]: github.hold } });
  const running = h.track(ctx.run());
  await waitWithMockedTimers(() => ctx.github.requests.length === 1, '落とし始める');
  t.mock.timers.tick(59999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(running.settled, false, '60 秒までは待つ');
  t.mock.timers.tick(1);
  await running.promise;
  assert.equal(readState(ctx.paths).error, 'fake-engine.7z.001 を落とす途中で、60 秒のあいだ何も届かなかった。ネットワークを確かめてから、もう一度入れる。');
  assert.deepEqual(leftovers(ctx), ['state.json']);
});

test('install は、展開するところで失敗したら、その理由を書き、途中のファイルを消す', async (t) => {
  const longError = `${'x'.repeat(100)}${'y'.repeat(500)}\n`;
  // [説明, 偽の tar の動き, 失敗の文]
  const cases = [
    [
      'tar が失敗した（エラーの出力は、終わりの 500 文字だけを添える）',
      (child) => {
        child.stderr.write(longError);
        setImmediate(() => child.finish(2));
      },
      `配布物を展開できなかった（終了コード 2）。${'y'.repeat(499)}`,
    ],
    ['tar が失敗した（エラーの出力がない）', (child) => setImmediate(() => child.finish(2)), '配布物を展開できなかった（終了コード 2）。'],
    ['tar を起動できなかった', (child) => setImmediate(() => child.emit('error', new Error('spawn ENOENT'))), '/usr/bin/tar を起動できなかった（spawn ENOENT）。'],
    ['展開したものに実行ファイルがない', (child) => setImmediate(() => child.finish(0)), '展開したものの中に fake-root/run がなかった。配布物の形が変わった。このプラグインの更新を待つ。'],
  ];
  for (const [label, behavior, error] of cases) {
    const ctx = await setUp(t, { spawns: { tar: behavior } });
    await ctx.run();
    assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'extract', error), label);
    assert.deepEqual(leftovers(ctx), ['state.json'], label);
  }
});

test('install は、展開が 30 分たっても終わらなければ tar を止める', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await setUp(t, { spawns: { tar: () => {} } });
  const running = h.track(ctx.run());
  await waitWithMockedTimers(() => fake.spawned.length === 1, 'tar を起動する');
  t.mock.timers.tick(30 * 60 * 1000);
  await running.promise;
  assert.equal(readState(ctx.paths).error, '配布物を展開できなかった（30 分たっても終わらなかった）。');
  assert.deepEqual(fake.spawned[0].kills, ['SIGTERM']);
  assert.deepEqual(leftovers(ctx), ['state.json']);
});

test('install は、思いがけない失敗（エンジンのフォルダに名前を変えられないなど）でも、その理由を書いて片付ける', async (t) => {
  const ctx = await setUp(t);
  const restore = h.hookFs('renameSync', { [path.join(ctx.paths.partial, 'fake-root')]: { 1: h.throws('EPERM') } });
  t.after(restore);
  await ctx.run();
  assert.deepEqual(stateWithoutTimes(ctx.paths), failedState(ctx, 'extract', '思いがけない失敗（EPERM: injected by test）。もう一度入れる。'));
  assert.deepEqual(leftovers(ctx), ['state.json']);
});

test('install は、失敗したときに途中のファイルやエンジンのフォルダを消せなかったら、そのことを書く', async (t) => {
  const ctx = await setUp(t, { server: { uuid: VOICEVOX_UUID } });
  // 1 回目は展開したものに名前を変える前、2 回目は失敗したときの片付け
  const restore = h.hookFs('rmSync', { [ctx.paths.install]: { 2: h.throws('EBUSY') } });
  t.after(restore);
  await ctx.run();
  const state = readState(ctx.paths);
  assert.deepEqual([state.status, state.cleanupError], ['failed', 'EBUSY: injected by test']);
  assert.equal(fs.existsSync(ctx.paths.executable), true, '消せなかったエンジンのフォルダ');
  assert.equal(isInstalled(ctx.paths, ctx.engine), false, '消せずに残っても、入っていないとする（次の install で入れ直せる）');
});

test('install は、失敗したときの片付けで、1 つを消せなくても残りを消し、消せなかったものの理由をまとめて書く', async (t) => {
  // [説明, 消すのに失敗させるもの（パスの名前 → 何回目から）, 片付けで消せなかった理由, 残るもの]
  // 配布物を消すのは、1 回目が入れ始め、2 回目が名前を変えたあと（ここで失敗すると、片付けに進む）、3 回目が片付け。
  // エンジンのフォルダを消すのは、1 回目が名前を変える前、2 回目が片付け
  const cases = [
    [
      '名前を変えたあと、配布物を消せない（エンジンのフォルダは消す）',
      { archive: { 2: h.throws('EBUSY'), 3: h.throws('EBUSY') } },
      'EBUSY: injected by test',
      [`${AIVISSPEECH.version}.download`, 'state.json'],
    ],
    [
      '配布物も、エンジンのフォルダも消せない',
      { archive: { 2: h.throws('EBUSY'), 3: h.throws('EBUSY') }, install: { 2: h.throws('EPERM') } },
      'EBUSY: injected by test、EPERM: injected by test',
      [AIVISSPEECH.version, `${AIVISSPEECH.version}.download`, 'state.json'],
    ],
  ];
  for (const [label, plan, cleanupError, left] of cases) {
    const ctx = await setUp(t);
    const restore = h.hookFs('rmSync', Object.fromEntries(Object.entries(plan).map(([name, calls]) => [ctx.paths[name], calls])));
    try {
      await ctx.run();
    } finally {
      restore();
    }
    assert.deepEqual(
      stateWithoutTimes(ctx.paths),
      failedState(ctx, 'extract', '思いがけない失敗（EBUSY: injected by test）。もう一度入れる。', { cleanupError }),
      label,
    );
    assert.deepEqual(leftovers(ctx), left, label);
    assert.equal(isInstalled(ctx.paths, ctx.engine), false, label);
  }
});

test('install は、state.json を書けなくても reject しない。進み具合を書けないときは、入れるのを続ける', async (t) => {
  const never = await setUp(t);
  const restoreNever = h.hookFs('renameSync', { [`${never.paths.state}.${process.pid}.tmp`]: { other: h.throws('EACCES') } });
  try {
    await never.run();
  } finally {
    restoreNever();
  }
  assert.equal(fs.existsSync(never.paths.state), false);
  assert.deepEqual(leftovers(never), [], '途中のファイルと、state.json の書きかけのファイルを残さない');

  const progress = await setUp(t);
  // 1 回目は落とし始め、2 回目は最初の進み具合
  const restoreProgress = h.hookFs('renameSync', { [`${progress.paths.state}.${process.pid}.tmp`]: { 2: h.throws('EBUSY') } });
  try {
    await progress.run();
  } finally {
    restoreProgress();
  }
  assert.equal(readState(progress.paths).status, 'done');
});
