/**
 * 見張り役（scripts/engines/keeper.js）のテスト: 動かせるか、待ち受け、エンジンの起動、命令、時間の数え方、止め方、記録、取り残しの片付け
 *   npm test
 *
 * 見張り役は、テストのプロセスの中で動かす（EngineKeeper を作って run() を呼ぶ）。待ち受けは本物と同じ場所（Mac はデータフォルダの中の
 * ソケット、Windows は名前付きパイプ）で、データフォルダはテストごとの一時フォルダ（test/fixtures/keeper-env.js）。
 * 本物のエンジンは起動しない。
 * - エンジンは、child_process.spawn を偽物（test/fixtures/fake-spawn.js）にして、起動したことにする。起動したら、エンジンのポートへの要求を
 *   偽のエンジン（test/fixtures/fake-engine.js）に届け（test/fixtures/route-fetch.js）、止めたら届かなくする。表にない行き先への要求は、
 *   どこにもつながずに、つながらない例外にする
 * - Mac の ps（child_process.spawnSync）は差し替える。取り残されたエンジンのプロセスは、process.kill を差し替えて決める
 * - 時間（5 秒ごとの確かめ、止めるまでの時間、作業中の知らせの上限、起動を待つ上限）は、t.mock.timers で進める
 * - 見張り役の OS は、テストを流している OS（Mac はソケット、Windows は名前付きパイプ）。Mac だけの動き（残ったソケットのファイルを消す、
 *   取り残されたエンジンを止める）は、見張り役に Mac を渡して、どの OS でも確かめる。そのときは、待ち受けの場所のファイルを消す処理を
 *   何もしないものにする（Windows で流すときの待ち受けは名前付きパイプ）。本物のソケットのファイルを消すことは、Mac でだけ確かめる
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { performance } = require('node:perf_hooks');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const { startFakeEngine } = require('./fixtures/fake-engine');
const { routedFetch } = require('./fixtures/route-fetch');
const { makeDataDir, installEngine, startFakeKeeper } = require('./fixtures/keeper-env');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { logsToCheck } = require('../scripts/engines/installer');
const { readRecord, writeRecord } = require('../scripts/engines/keeper-record');
const { EngineKeeper, KeeperState, keeperMinutes } = require('../scripts/engines/keeper');
const client = require('../scripts/engines/keeper-client');
const { readVoice, writeVoice } = require('../scripts/lib/voice-settings');
const { LostVoicePlace, takeLostVoiceLine } = require('../scripts/voices/lost-voice');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
const ORIGIN = `http://127.0.0.1:${VOICEVOX.port}`;
/** 本物の fetch（差し替えた fetch を重ねずに、本物の fetch に送るため） */
const REAL_FETCH = globalThis.fetch;
/** 時計を差し替えても待てるよう、読み込んだときの setImmediate を使う */
const realImmediate = setImmediate;
/** 偽のエンジンの話者（VOICEVOX ENGINE の初期の声、ずんだもん（ノーマル）、スタイル ID 3） */
const VOICEVOX_SPEAKERS = [{ name: 'ずんだもん', speaker_uuid: 'fake-zunda', styles: [{ name: 'ノーマル', id: 3, type: 'talk' }] }];
/** 偽のエンジンのプロセスの番号 */
const ENGINE_PID = 4321;
/** ps の lstart の形（LC_ALL=C） */
const LSTART = 'Thu Dec  3 19:01:02 2026';
/** テストを流している OS */
const PLATFORM = process.platform;
/** Mac だけの動きを確かめるテストの options（Mac でないときは飛ばす） */
const ONLY_MAC = { skip: PLATFORM !== 'darwin' && 'Mac だけの動き' };
const MINUTE = 60 * 1000;
/** 見張り役の入り口（keeper-client.js が起動するスクリプト） */
const KEEPER_SCRIPT = path.join(__dirname, '..', 'scripts', 'engine-keeper.js');
/** 見張り役が受けるシグナル */
const SIGNALS = ['SIGTERM', 'SIGHUP', 'SIGINT'];
const CHECK_MS = 5 * 1000;

const line = (value) => `${JSON.stringify(value)}\n`;

/** ほかの処理に順番を回す（時計を差し替えていても待てるよう、読み込んだときの setImmediate を使う） */
const yieldOnce = () => new Promise((resolve) => realImmediate(resolve));

/** condition() が true になるまで待つ（時計を差し替えていても待てるよう、performance.now() で数える） */
async function until(condition, label, timeoutMs = 5000) {
  const end = performance.now() + timeoutMs;
  while (!condition() && performance.now() < end) await yieldOnce();
  assert.ok(condition(), `timed out: ${label}`);
}

/** check() が true で resolve するまで待つ（見張り役に問い合わせて確かめるとき） */
async function untilAnswer(check, label, timeoutMs = 5000) {
  const end = performance.now() + timeoutMs;
  while (!(await check()) && performance.now() < end) await yieldOnce();
  assert.ok(await check(), `timed out: ${label}`);
}

/** ms ミリ秒、本物の時間で待つ（時計を差し替えていても待てる） */
async function pause(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) await yieldOnce();
}

/** 差し替えた時計を、ms だけ 5 秒ずつ進める（5 秒ごとの確かめを、本物と同じ間隔で動かす） */
function advance(t, ms) {
  for (let passed = 0; passed < ms; passed += CHECK_MS) t.mock.timers.tick(CHECK_MS);
}

/** 止めても終わらない偽のエンジン（SIGTERM では終わらず、SIGKILL か、テストが finish() を呼ぶと終わる） */
const ignoreTerm = (child) => {
  const kill = child.kill.bind(child);
  const ignore = (signal) => child.kills.push(signal) > 0;
  child.kill = (signal = 'SIGTERM') => h.lookup({ SIGKILL: kill }, signal, ignore)(signal);
};

/** 起動できなかった偽のエンジン（プロセスの番号がない） */
const withoutPid = (child) => {
  child.pid = undefined;
};

/**
 * 偽のエンジンの起動のしかた
 *   up       起動したら、すぐにポートで応答する
 *   later    起動しても、テストが ctx.up() を呼ぶまで応答しない（起動している途中のまま）
 */
const STARTS = {
  up: (ctx) => ctx.up(),
  later: () => {},
};

/**
 * 見張り役を動かす用意をする
 * @param {object} options
 *   engine    表のエンジン
 *   platform  見張り役に渡す OS（初期値は、テストを流している OS）。null なら渡さない（見張り役は、動いている OS を使う）
 *   env       見張り役に渡す環境変数
 *   server    偽のエンジンの options（startFakeEngine）
 *   start     偽のエンジンの起動のしかた（STARTS の名前）
 *   child     起動した偽の子プロセスに足す動き（ignoreTerm など）
 *   paths     エンジンの置き場所を変える関数
 */
async function setUp(t, { engine = VOICEVOX, platform = PLATFORM, env = {}, server = {}, start = 'up', child: extra = () => {}, paths: change = (paths) => paths } = {}) {
  const dataDir = makeDataDir(t);
  const paths = change(installEngine(dataDir, engine));
  const ctx = { engine, dataDir, paths, routes: {}, psResults: {} };
  ctx.server = await startFakeEngine(t, { uuid: engine.uuid, version: engine.version, speakers: VOICEVOX_SPEAKERS, ...server });
  ctx.up = () => {
    ctx.routes[`http://127.0.0.1:${engine.port}`] = ctx.server.url;
  };
  t.mock.method(globalThis, 'fetch', routedFetch(ctx.routes, REAL_FETCH));
  ctx.ps = t.mock.method(childProcess, 'spawnSync', (_command, args) => h.lookup(ctx.psResults, Number(args.at(-1)), { status: 1, stdout: '' }));
  fake.spawned.length = 0;
  fake.onSpawn = (child) => {
    child.pid = ENGINE_PID;
    const kill = child.kill.bind(child);
    child.kill = (signal) => {
      delete ctx.routes[`http://127.0.0.1:${engine.port}`];
      return kill(signal);
    };
    extra(child);
    STARTS[start](ctx);
  };
  ctx.keeper = new EngineKeeper(engine, paths, dataDir, env, ...h.lookup({ null: [] }, String(platform), [platform]));
  ctx.child = () => fake.spawned[0];
  ctx.record = () => readRecord(paths);
  /** 記録の state（記録がなければ null） */
  ctx.state = () => ({ state: null, ...ctx.record() }).state;
  ctx.running = h.track(Promise.resolve());
  /** run() を呼ぶ（引数はそのまま渡す。渡さなければ、起動を頼んだセッションのない見張り役） */
  ctx.start = (...args) => {
    const known = Object.fromEntries(SIGNALS.map((name) => [name, new Set(process.listeners(name))]));
    /**
     * 見張り役が受けたことにするシグナル（この見張り役が受け取りに使う関数を、直接呼ぶ）。run() を呼んだあとに足された受け取りのうち、
     * 一番先のものが、この見張り役のもの（1 つのテストで見張り役をいくつか動かすときは、前の見張り役が待ち受けを始めてから、次を動かす）
     */
    ctx.signal = (name) => process.listeners(name).find((listener) => !known[name].has(listener))(name);
    ctx.running = h.track(ctx.keeper.run(...args));
    return ctx.running;
  };
  // テストが終わったときに動いていれば止める（待ち受けとエンジンを残さない）
  t.after(async () => {
    await yieldOnce();
    h.lookup({ false: () => ctx.signal('SIGHUP') }, String(ctx.running.settled), () => {})();
    await ctx.running.promise;
  });
  return ctx;
}

/** 見張り役につなぐ。届いた行（JSON）と、閉じられたかを書き留める */
async function connectTo(paths) {
  const socket = net.createConnection(paths.keeperSocket);
  await once(socket, 'connect');
  socket.setEncoding('utf8');
  const conn = { socket, lines: [], closed: false };
  let pending = '';
  socket.on('data', (chunk) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    conn.lines.push(...lines.map((text) => JSON.parse(text)));
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    conn.closed = true;
  });
  return conn;
}

/**
 * 見張り役が受け入れたつながり（見張り役の側のソケット）を、受け入れた順に書き留める（net.createServer を包む）。
 * 返す配列の server は、見張り役の待ち受け
 */
function acceptedSockets(t) {
  const accepted = [];
  const realCreateServer = net.createServer;
  t.mock.method(net, 'createServer', (listener) => {
    accepted.server = realCreateServer((socket) => {
      accepted.push(socket);
      listener(socket);
    });
    return accepted.server;
  });
  return accepted;
}

/** 1 行の命令を送り、見張り役が閉じるまで待って、届いた行を返す */
async function ask(paths, message) {
  const conn = await connectTo(paths);
  conn.socket.write(line(message));
  await until(() => conn.closed, `${message.type} の答え`);
  return conn.lines;
}

/** 見張り役の状態（status の答え） */
async function statusOf(ctx) {
  const [answer] = await ask(ctx.paths, { type: 'status' });
  return answer;
}

/** 見張り役が ready になるまで待つ */
const untilReady = (ctx) => until(() => ctx.state() === 'ready', 'ready');

/** 記録の、時刻を除いた中身（時刻は ISO 8601 の文字列か null であることだけを確かめる） */
function recordWithoutTimes(ctx) {
  const { startedAt, readyAt, endedAt, ...rest } = ctx.record();
  for (const time of [startedAt, readyAt, endedAt].filter((value) => value !== null && value !== undefined)) {
    assert.equal(new Date(time).toISOString(), time);
  }
  return rest;
}

/** 止めたあとの記録（時刻を除く） */
const stoppedRecord = (ctx, state, endReason, fields = {}) => ({
  engine: ctx.engine.name,
  keeperPid: process.pid,
  enginePid: null,
  engineStartedAt: null,
  executable: ctx.paths.executable,
  port: ctx.engine.port,
  state,
  idleMinutes: ctx.engine.idleMinutes,
  endReason,
  ...fields,
});

test('keeperMinutes() は、止めるまでの時間と作業中の知らせの上限を、環境変数から 1〜1440 分で読む。外れたら初期値（表の idleMinutes と 60 分）', () => {
  assert.deepEqual(keeperMinutes(VOICEVOX, {}), { idle: 10, maxWork: 60 });
  assert.deepEqual(keeperMinutes(AIVISSPEECH, {}), { idle: 30, maxWork: 60 });
  // [設定する値, 読んだ値（初期値に戻るときは null）]
  const cases = [
    ['1', 1],
    ['1440', 1440],
    ['2.5', 2.5],
    [' 3 ', 3],
    ['0.5', null],
    ['1441', null],
    ['0', null],
    ['-5', null],
    ['abc', null],
    ['', null],
  ];
  for (const [value, expected] of cases) {
    const minutes = keeperMinutes(VOICEVOX, { VOICE_REPLY_ENGINE_IDLE_MINUTES: value, VOICE_REPLY_ENGINE_MAX_WORK_MINUTES: value });
    assert.deepEqual(minutes, { idle: expected ?? 10, maxWork: expected ?? 60 }, value);
  }
});

test('入っているエンジンを、ポートが空いていれば起動し、/version が応答したら uuid を確かめ、使う声を前もって読み込んでから ready になる', async (t) => {
  const ctx = await setUp(t);
  ctx.psResults[ENGINE_PID] = { status: 0, stdout: `${LSTART} ${ctx.paths.executable} --port 50021\n` };
  ctx.start('S1');
  await untilReady(ctx);
  const child = ctx.child();
  assert.equal(child.command, ctx.paths.executable);
  assert.deepEqual(child.args, VOICEVOX.args);
  // 起動時刻は Mac でだけ読む（取り残されたエンジンを見分けるため）
  const startedAt = h.lookup({ darwin: LSTART }, PLATFORM, null);
  assert.deepEqual(recordWithoutTimes(ctx), { ...stoppedRecord(ctx, 'ready', null), enginePid: ENGINE_PID, engineStartedAt: startedAt });
  assert.equal(ctx.record().endedAt, null);
  // 起動する前にポートを見て、起動したら /version を待ち、もう一度ポートを見てから、声を読み込む
  const paths = ctx.server.requests.map((request) => request.path);
  assert.deepEqual(paths.slice(-4), ['/version', '/engine_manifest', '/speakers', '/initialize_speaker']);
  assert.equal(ctx.server.requests.at(-1).speaker, '3', '初期の声（ずんだもん）');
  const status = await statusOf(ctx);
  assert.deepEqual(status, {
    state: 'ready',
    engine: 'voicevox',
    keeperPid: process.pid,
    enginePid: ENGINE_PID,
    idleMinutes: 10,
    maxWorkMinutes: 60,
    working: 1,
    holds: 0,
    picks: 0,
    idleSeconds: null,
    readyAt: ctx.record().readyAt,
  });
  assert.equal(ctx.running.settled, false, '動いている間は、run() は終わらない');
});

test('起動したエンジンに、選んだ声も同じ話者もなければ、選んだ声を初期の声に戻して知らせを書き、初期の声を前もって読み込んで ready になる', async (t) => {
  const speakers = [{ name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: AIVISSPEECH.voice.defaultStyleId, type: 'talk' }] }];
  const ctx = await setUp(t, { engine: AIVISSPEECH, server: { speakers } });
  writeVoice(ctx.dataDir, { engine: 'aivisspeech', speakerUuid: 'fake-hana', styleId: 31, speakerName: '花', styleName: 'ノーマル', osVoice: null });
  ctx.start('S1');
  await untilReady(ctx);
  assert.deepEqual(readVoice(ctx.dataDir), {
    engine: 'aivisspeech',
    speakerUuid: 'fake-mao',
    styleId: AIVISSPEECH.voice.defaultStyleId,
    speakerName: 'まお',
    styleName: 'ノーマル',
    osVoice: null,
  });
  assert.equal(
    takeLostVoiceLine(ctx.dataDir, LostVoicePlace.PICKER),
    'Voice: 花 (ノーマル) was removed - switched to まお (ノーマル). Pick another.',
  );
  assert.deepEqual([...ctx.server.loaded], [String(AIVISSPEECH.voice.defaultStyleId)]);
});

test('stop を受けたら、エンジンを止めて待ち受けを閉じ、記録に止めた理由を書いて、run() を終える', async (t) => {
  const ctx = await setUp(t);
  ctx.start('S1');
  await untilReady(ctx);
  assert.deepEqual(await ask(ctx.paths, { type: 'stop', reason: '読み上げをオフにした' }), [{ state: 'stopping' }]);
  await ctx.running.promise;
  assert.deepEqual(ctx.child().kills, ['SIGTERM']);
  assert.deepEqual(recordWithoutTimes(ctx), stoppedRecord(ctx, 'stopped', '読み上げをオフにした'));
  await assert.rejects(connectTo(ctx.paths), '待ち受けを閉じた');
});

test('動かせないとき（入っていない、入れている途中、読み上げがオフ、ソケットのパスが長すぎる、URL を変えている）は、何もせずに終わる', async (t) => {
  // [説明, 用意する関数（ctx を受け取る）, 環境変数, 置き場所を変える関数]
  const cases = [
    ['入っていない', (ctx) => fs.rmSync(ctx.paths.executable), {}],
    ['入れている途中', (ctx) => fs.writeFileSync(ctx.paths.lock, String(process.pid)), {}],
    ['読み上げがオフ', (ctx) => fs.writeFileSync(path.join(ctx.dataDir, 'disabled'), ''), {}],
    ['ソケットのパスが長すぎる', () => {}, {}, (paths) => ({ ...paths, keeperSocket: path.join(paths.base, 'x'.repeat(120)) })],
    ['URL を変えている', () => {}, { VOICE_REPLY_VOICEVOX_URL: 'http://192.168.0.2:50021' }],
  ];
  for (const [label, prepare, env, change = (paths) => paths] of cases) {
    const ctx = await setUp(t, { env, paths: change });
    prepare(ctx);
    await ctx.start('S1').promise;
    assert.deepEqual(fake.spawned, [], label);
    assert.equal(ctx.record(), null, label);
    await assert.rejects(connectTo(ctx.paths), label);
  }
});

test('ほかの見張り役が待ち受けていれば、何もせずに終わる（1 つのエンジンの見張り役は 1 つだけ）', async (t) => {
  // OS を渡さずに作った見張り役（動いている OS を使う）
  const ctx = await setUp(t, { platform: null });
  await startFakeKeeper(t, ctx.dataDir, VOICEVOX);
  await ctx.start('S1').promise;
  assert.deepEqual(fake.spawned, []);
  assert.equal(ctx.record(), null);
});

test('つながるかを確かめて、時間内につながりも断りもしないときは、ほかの見張り役が待ち受けているものとして、何もせずに終わる', async (t) => {
  const ctx = await setUp(t);
  // 1 回目の net.createConnection（見張り役が確かめるとき）だけ、何も起きないつながりにする
  const silent = Object.assign(new EventEmitter(), { destroy: () => {} });
  t.mock.method(net, 'createConnection', () => silent, { times: 1 });
  const started = performance.now();
  await ctx.start('S1').promise;
  assert.ok(performance.now() - started >= 900, 'つながるのを 1 秒待つ');
  assert.deepEqual(fake.spawned, []);
});

test('見張り役の印（keeper.lock）を、ほかのプロセスが持っているとき、印を作れないときは、何もせずに終わる', async (t) => {
  const held = await setUp(t);
  fs.writeFileSync(held.paths.keeperLock, String(process.pid));
  await held.start('S1').promise;
  assert.deepEqual(fake.spawned, [], '印をほかのプロセスが持っている');
  assert.equal(fs.readFileSync(held.paths.keeperLock, 'utf8'), String(process.pid), 'ほかのプロセスの印は消さない');

  const broken = await setUp(t, { paths: (paths) => ({ ...paths, keeperLock: path.join(paths.executable, 'keeper.lock') }) });
  await broken.start('S1').promise;
  assert.deepEqual(fake.spawned, [], '印を作れない（置き場所がファイルの中）');
});

test('待ち受けを始められないとき（置き場所のフォルダがない、残ったソケットのファイルを消せない）は、何もせずに終わる。印は消す', async (t) => {
  // [説明, ソケットの置き場所を変える関数]
  const cases = [
    ['フォルダがない', (paths) => path.join(paths.base, 'missing', 'keeper.sock')],
    ['消せない（中身のあるフォルダ）', (paths) => paths.base],
  ];
  for (const [label, socketOf] of cases) {
    // 見張り役は Mac として、残ったソケットのファイルを消そうとする
    const ctx = await setUp(t, { platform: 'darwin', paths: (paths) => ({ ...paths, keeperSocket: socketOf(paths) }) });
    await ctx.start('S1').promise;
    assert.deepEqual(fake.spawned, [], label);
    assert.equal(fs.existsSync(ctx.paths.keeperLock), false, `${label}: 印を消す`);
  }

  const listened = await setUp(t);
  listened.start('S1');
  await untilReady(listened);
  assert.equal(fs.existsSync(listened.paths.keeperLock), false, '待ち受けを始めたら、印を消す');
});

test('印を消せなくても、待ち受けを始める（印の pid のプロセスが終われば、次の見張り役が回収する）', async (t) => {
  const ctx = await setUp(t);
  const restore = h.hookFs('rmSync', { [ctx.paths.keeperLock]: { 1: h.throws('EPERM') } });
  t.after(restore);
  ctx.start('S1');
  await untilReady(ctx);
  assert.equal(restore.counts[ctx.paths.keeperLock], 1);
  assert.equal(fs.readFileSync(ctx.paths.keeperLock, 'utf8'), String(process.pid), '印は残る');
});

/** Mac として動かす見張り役のために、待ち受けの場所のファイルを消す処理を、何もせずに数えるだけのものにする（Windows の名前付きパイプを消さないため） */
function keepSocketFile(t, ctx) {
  const restore = h.hookFs('rmSync', { [ctx.paths.keeperSocket]: { other: () => {} } });
  t.after(restore);
  return restore;
}

test('Mac では、待ち受ける前に、強制終了された見張り役が残したソケットのファイルを消す。Windows では消さない', async (t) => {
  // [見張り役の OS, ソケットのパスを消した回数]
  const cases = [
    ['darwin', 1],
    ['win32', undefined],
  ];
  for (const [platform, removed] of cases) {
    const ctx = await setUp(t, { platform });
    const restore = keepSocketFile(t, ctx);
    ctx.start('S1');
    await untilReady(ctx);
    restore();
    assert.equal(restore.counts[ctx.paths.keeperSocket], removed, platform);
  }
});

test('Mac で、残ったソケットのファイル（つながらない）を消して、ソケットを作り直す', ONLY_MAC, async (t) => {
  const ctx = await setUp(t);
  fs.writeFileSync(ctx.paths.keeperSocket, '');
  ctx.start('S1');
  await untilReady(ctx);
  assert.equal(fs.statSync(ctx.paths.keeperSocket).isSocket(), true);
});
test('ポートで表のエンジンが応答すれば（ほかで起動したもの）、ほかのものが応答すれば、起動せずに終わり、その理由を記録に書く', async (t) => {
  // [説明, ポートで応答する偽のエンジンの uuid, 理由]
  const cases = [
    ['表のエンジン', VOICEVOX.uuid, 'ポート 50021 で、ほかで起動した VOICEVOX ENGINE が動いていたので、起動しなかった（読み上げはそれを使う）'],
    ['ほかのもの', 'other', 'ポート 50021 をほかのものが使っていたので、起動しなかった'],
  ];
  for (const [label, uuid, reason] of cases) {
    const ctx = await setUp(t);
    // 前の見張り役の記録は、この見張り役の記録で置き換える
    writeRecord(ctx.paths, { engine: 'voicevox', state: 'stopped', idleMinutes: 30, executable: 'old' });
    const running = await startFakeEngine(t, { uuid });
    ctx.routes[ORIGIN] = running.url;
    await ctx.start('S1').promise;
    assert.deepEqual(fake.spawned, [], label);
    const { endedAt, ...rest } = ctx.record();
    assert.deepEqual(rest, { engine: 'voicevox', keeperPid: process.pid, port: 50021, state: 'failed', enginePid: null, endReason: reason }, label);
    assert.equal(new Date(endedAt).toISOString(), endedAt);
  }
});

test('ポートを見ている間にシグナルを受けたら、起動せずに終わる', async (t) => {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  // ポートを見る問い合わせを止めておき、シグナルのあとで、つながらなかったことにする
  const ctx = await setUp(t, { server: { plan: { '/engine_manifest': { 1: ({ res }) => gate.then(() => res.destroy()) } } } });
  ctx.up();
  ctx.start('S1');
  await until(() => ctx.server.count('/engine_manifest') === 1, 'ポートを見る');
  const status = await statusOf(ctx);
  assert.deepEqual([status.state, status.enginePid, status.working, status.idleSeconds], ['starting', null, 1, null], '起動する前');
  ctx.signal('SIGHUP');
  await ctx.running.promise;
  open();
  // ポートを見終えて、起動の続きが（起動せずに）終わるまで待つ
  await pause(300);
  assert.deepEqual(fake.spawned, [], 'ポートを見終えても、起動しない');
  assert.equal(ctx.record().endReason, '見張り役が SIGHUP を受けた');
  assert.equal(ctx.record().state, 'failed');
});

test('エンジンを起動できないとき（engine.log を作れない）は、思いがけない失敗として、その理由を記録に書いて終わる', async (t) => {
  const ctx = await setUp(t);
  fs.mkdirSync(ctx.paths.log);
  await ctx.start('S1').promise;
  assert.match(ctx.record().endReason, /^思いがけない失敗（.+）$/);
  assert.equal(ctx.record().state, 'failed');
});

test('起動の途中でエンジンが終わったら（終了コード、シグナル、起動できない）、その様子とログの場所を記録に書いて終わる', async (t) => {
  const logs = (ctx) => logsToCheck(VOICEVOX, ctx.paths, PLATFORM);
  // [説明, 偽のエンジンの終わらせ方, 理由の中ほど]
  const cases = [
    ['終了コード', (child) => child.finish(3, null), '終了コード 3 で終わった'],
    ['シグナル', (child) => child.finish(null, 'SIGSEGV'), 'シグナル SIGSEGV で終わった'],
    ['起動できない', (child) => child.emit('error', new Error('spawn EACCES')), '起動できなかった（spawn EACCES）'],
  ];
  for (const [label, end, middle] of cases) {
    // 起動できなかったときは、プロセスの番号がない
    const ctx = await setUp(t, { start: 'later', child: h.lookup({ 起動できない: withoutPid }, label, () => {}) });
    ctx.start('S1');
    await until(() => ctx.child() !== undefined, '起動');
    assert.equal(ctx.record().enginePid, h.lookup({ 起動できない: null }, label, ENGINE_PID), `${label}: 記録の pid`);
    end(ctx.child());
    await ctx.running.promise;
    assert.deepEqual(recordWithoutTimes(ctx), stoppedRecord(ctx, 'failed', `VOICEVOX ENGINE が起動の途中で${middle}。${logs(ctx)}を確かめる`), label);
  }
});

test('動いている途中でエンジンが終わったら、その様子を記録に書いて、見張り役も終わる', async (t) => {
  const ctx = await setUp(t);
  ctx.start('S1');
  await untilReady(ctx);
  ctx.child().finish(null, 'SIGKILL');
  await ctx.running.promise;
  assert.deepEqual(recordWithoutTimes(ctx), stoppedRecord(ctx, 'stopped', 'VOICEVOX ENGINE がシグナル SIGKILL で終わった'));
});

test('/version が 5 分たっても応答しなければ、エンジンを止めて、ログの場所を記録に書く', async (t) => {
  const ctx = await setUp(t, { start: 'later' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  ctx.start('S1');
  await until(() => ctx.child() !== undefined, '起動');
  t.mock.timers.tick(5 * MINUTE);
  await ctx.running.promise;
  assert.deepEqual(ctx.child().kills, ['SIGTERM']);
  const reason = `VOICEVOX ENGINE が 5 分たっても応答しなかった。${logsToCheck(VOICEVOX, ctx.paths, PLATFORM)}を確かめる`;
  assert.deepEqual(recordWithoutTimes(ctx), stoppedRecord(ctx, 'failed', reason));
});

test('/version が応答しても、ポートの uuid が表のエンジンでなければ、止めてその理由を書く', async (t) => {
  const ctx = await setUp(t, { server: { uuid: 'other' } });
  await ctx.start('S1').promise;
  assert.deepEqual(ctx.child().kills, ['SIGTERM']);
  assert.equal(ctx.record().endReason, 'ポート 50021 で応答したのが VOICEVOX ENGINE ではなかった（/engine_manifest の uuid が違う）');
  assert.equal(ctx.record().state, 'failed');
});

test('/version が応答するのを待っている間（次に確かめるまでの間）にシグナルを受けたら、もう確かめずに終わる', async (t) => {
  const ctx = await setUp(t, { start: 'later' });
  ctx.start('S1');
  await until(() => ctx.child() !== undefined, '起動');
  // 起動しても応答しない（/version はつながらずに終わり、250 ミリ秒ごとに確かめ直す）
  await pause(50);
  ctx.signal('SIGTERM');
  await ctx.running.promise;
  ctx.up();
  // 確かめ直す間隔（250 ミリ秒）より十分に長く待つ
  await pause(750);
  assert.equal(ctx.server.count('/version'), 0, 'シグナルのあとは確かめない');
  assert.equal(ctx.record().endReason, '見張り役が SIGTERM を受けた');
});

test('/version や声の読み込みの答えを待っている間にシグナルを受けたら、ready にならずに終わる', async (t) => {
  // [説明, 止めておく path]
  const cases = [
    ['/version', '/version'],
    ['声の読み込み', '/initialize_speaker'],
  ];
  for (const [label, target] of cases) {
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    const ctx = await setUp(t, { server: { plan: { [target]: { 1: ({ res }) => gate.then(() => res.writeHead(200).end('"0.0.0"')) } } } });
    ctx.start('S1');
    await until(() => ctx.server.count(target) === 1, label);
    ctx.signal('SIGTERM');
    await ctx.running.promise;
    open();
    // 止めておいた答えを受けて、起動の続きが（ready にならずに）終わるまで待つ
    await pause(300);
    assert.equal(ctx.record().endReason, '見張り役が SIGTERM を受けた', label);
    assert.equal(ctx.record().state, 'failed', label);
    assert.equal(ctx.record().readyAt, null, label);
  }
});

test('シグナル（SIGTERM、SIGHUP、SIGINT）を受けたら、エンジンを止めてから終わり、終わったらシグナルの受け取りを外す', async (t) => {
  for (const name of SIGNALS) {
    const before = process.listenerCount(name);
    const ctx = await setUp(t);
    ctx.start('S1');
    await untilReady(ctx);
    assert.equal(process.listenerCount(name), before + 1, name);
    ctx.signal(name);
    await ctx.running.promise;
    assert.deepEqual(ctx.child().kills, ['SIGTERM'], name);
    assert.equal(ctx.record().endReason, `見張り役が ${name} を受けた`, name);
    assert.equal(process.listenerCount(name), before, `${name}: 受け取りを外す`);
  }
});

test('エンジンを止めている途中に、もう一度シグナルを受けても、止め直さない。記録の理由は、最初に受けたシグナルのまま', async (t) => {
  const ctx = await setUp(t, { child: ignoreTerm });
  ctx.start('S1');
  await untilReady(ctx);
  ctx.signal('SIGHUP');
  ctx.signal('SIGTERM');
  assert.deepEqual(ctx.child().kills, ['SIGTERM'], 'エンジンを止めるのは 1 回だけ');
  ctx.child().finish(null, 'SIGTERM');
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '見張り役が SIGHUP を受けた');
});

test('abort() は、エンジンを起動していれば、終わるのを待たずにすぐ止める（起動する前は何もしない）', async (t) => {
  const ctx = await setUp(t, { child: ignoreTerm });
  ctx.keeper.abort();
  ctx.start('S1');
  await untilReady(ctx);
  ctx.keeper.abort();
  assert.deepEqual(ctx.child().kills, ['SIGTERM']);
  ctx.child().finish(null, 'SIGTERM');
  await ctx.running.promise;
});

test('止めても 15 秒たってもエンジンが終わらなければ、強制的に終わらせ、そのことを理由に足す', async (t) => {
  const ctx = await setUp(t, { child: ignoreTerm });
  ctx.start('S1');
  await untilReady(ctx);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  ctx.signal('SIGHUP');
  t.mock.timers.tick(15 * 1000);
  await ctx.running.promise;
  assert.deepEqual(ctx.child().kills, ['SIGTERM', 'SIGKILL']);
  assert.equal(ctx.record().endReason, '見張り役が SIGHUP を受けた（止めた（15 秒たっても終わらなかったので、強制的に終わらせた））');
});

test('作業中は時間を数えず、作業が終わってから、止めるまでの時間（VOICE_REPLY_ENGINE_IDLE_MINUTES）を数えて止める', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' } });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('S1');
  await untilReady(ctx);
  advance(t, 3 * MINUTE);
  assert.equal(ctx.running.settled, false, '作業中は止めない');
  assert.deepEqual((await statusOf(ctx)).working, 1);
  assert.deepEqual(await ask(ctx.paths, { type: 'end', session: 'S1' }), [{ state: 'ready' }]);
  advance(t, 55 * 1000);
  assert.equal((await statusOf(ctx)).idleSeconds, 55);
  assert.equal(ctx.running.settled, false);
  advance(t, CHECK_MS);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
  assert.equal(ctx.record().idleMinutes, 1);
});

test('作業が終わった知らせ（end）が来なくても、作業中の知らせの上限（VOICE_REPLY_ENGINE_MAX_WORK_MINUTES）を過ぎたら、そこから数える', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1', VOICE_REPLY_ENGINE_MAX_WORK_MINUTES: '2' } });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('S1');
  await untilReady(ctx);
  advance(t, 2 * MINUTE - CHECK_MS);
  assert.equal((await statusOf(ctx)).working, 1);
  advance(t, CHECK_MS);
  const status = await statusOf(ctx);
  assert.deepEqual([status.working, status.idleSeconds, status.maxWorkMinutes], [0, 0, 2]);
  advance(t, MINUTE);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
});

test('読み上げから見張り役を起動したとき（keeper-client.js の holdEngine()）、読み終わって hold が切れたら作業を残さず、止めるまでの時間で止める', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' } });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  // 見張り役の起動（engine-keeper.js）は、このプロセスの中で、起動に渡された引数のまま run() を呼んで代わりにする。
  // エンジンの起動は、今までどおり偽の子プロセスにする
  const startEngine = fake.onSpawn;
  const startKeeper = (child) => {
    realImmediate(() => child.emit('spawn'));
    ctx.start(...child.args.slice(2));
  };
  fake.onSpawn = (child) => h.lookup({ true: startKeeper }, String(child.args[0] === KEEPER_SCRIPT), startEngine)(child);
  // 返事が終わってから、見張り役を起動するまでに時間がたつ
  const repliedAt = Date.now();
  t.mock.timers.tick(1000);
  const hold = await client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1', repliedAt);
  assert.equal(hold.state, 'ready');
  assert.deepEqual([(await statusOf(ctx)).working, (await statusOf(ctx)).holds], [1, 1], '読み上げの間は作業中');
  hold.close();
  await untilAnswer(async () => (await statusOf(ctx)).holds === 0, 'hold が切れる');
  assert.equal((await statusOf(ctx)).working, 0, '読み終わったら、作業を残さない');
  advance(t, MINUTE - CHECK_MS);
  assert.equal((await statusOf(ctx)).state, 'ready', '止めるまでの時間がたつまでは止めない');
  advance(t, CHECK_MS);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
});

test('どれか 1 つのタブが作業中なら数えず、使ったことのないセッションの end では数え直さない', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' } });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('S1');
  await untilReady(ctx);
  await ask(ctx.paths, { type: 'begin', session: 'S2' });
  await ask(ctx.paths, { type: 'end', session: 'S1' });
  advance(t, 2 * MINUTE);
  assert.equal((await statusOf(ctx)).working, 1, 'S2 が作業中');
  await ask(ctx.paths, { type: 'end', session: 'S2' });
  advance(t, 30 * 1000);
  await ask(ctx.paths, { type: 'end', session: 'S9' });
  advance(t, 30 * 1000);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった', 'S9 の end では数え直さない');
});

test('hold は、つながっている間は作業中とし、状態が変わるたびに知らせ、切れたら作業が終わったものとして数え始める', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' }, start: 'later' });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('');
  await until(() => ctx.child() !== undefined, '起動');
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => hold.lines.length === 1, '最初の状態');
  assert.deepEqual(hold.lines, [{ state: 'starting' }]);
  ctx.up();
  await until(() => hold.lines.length === 2, 'ready の知らせ');
  assert.deepEqual(hold.lines, [{ state: 'starting' }, { state: 'ready' }]);
  advance(t, 2 * MINUTE);
  const status = await statusOf(ctx);
  assert.deepEqual([status.working, status.holds, status.idleSeconds], [1, 1, null]);
  hold.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).holds === 0, 'hold が切れる');
  advance(t, 55 * 1000);
  assert.equal((await statusOf(ctx)).idleSeconds, 55);
  assert.equal(ctx.running.settled, false);
  advance(t, CHECK_MS);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
});

test('読み上げの途中に同じセッションの次の作業が始まったら、前の読み上げの hold が切れても、前の返事の end（at が次の入力より前）でも終わらせない。at のない end で終わらせる', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' } });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('S1');
  await untilReady(ctx);
  // 前の返事が終わって、読み上げている
  const repliedAt = Date.now();
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => hold.lines.length === 1, 'hold');
  advance(t, CHECK_MS);
  // 読み上げの途中に、次の入力を送った
  await ask(ctx.paths, { type: 'begin', session: 'S1', at: Date.now() });
  hold.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).holds === 0, 'hold が切れる');
  assert.equal((await statusOf(ctx)).working, 1, '前の読み上げの hold が切れても、次の作業は続く');
  await ask(ctx.paths, { type: 'end', session: 'S1', at: repliedAt });
  advance(t, 2 * MINUTE);
  assert.equal((await statusOf(ctx)).working, 1, '前の返事の end でも、次の作業は続く');
  assert.equal(ctx.running.settled, false);
  // セッションが終わった（at のない end）
  await ask(ctx.paths, { type: 'end', session: 'S1' });
  assert.equal((await statusOf(ctx)).working, 0);
  advance(t, MINUTE);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
});

test('前の返事の hold が、次の入力の begin より後に届いたら（at が作業の始まりより前なら）、その作業を上書きせず、hold が切れても終わらせない', async (t) => {
  const ctx = await setUp(t);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('');
  await untilReady(ctx);
  // 返事が終わって、読み上げがエンジンの用意を待っている間に、次の入力を送った
  const repliedAt = Date.now();
  advance(t, CHECK_MS);
  await ask(ctx.paths, { type: 'begin', session: 'S1', at: Date.now() });
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1', at: repliedAt }));
  await until(() => hold.lines.length === 1, 'hold');
  assert.deepEqual([(await statusOf(ctx)).working, (await statusOf(ctx)).holds], [1, 1]);
  hold.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).holds === 0, 'hold が切れる');
  assert.equal((await statusOf(ctx)).working, 1, '次の作業は続く');
  await ask(ctx.paths, { type: 'end', session: 'S1', at: repliedAt });
  assert.equal((await statusOf(ctx)).working, 1, '前の返事の end でも、次の作業は続く');
  // 次の返事が終わった
  advance(t, CHECK_MS);
  await ask(ctx.paths, { type: 'end', session: 'S1', at: Date.now() });
  assert.equal((await statusOf(ctx)).working, 0);
});

test('begin の at（入力を送った時刻）が届いた時刻より前でも、そのあとに終わった返事の end で終わらせる。at が数でなければ、ないものとする', async (t) => {
  const ctx = await setUp(t);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('');
  await untilReady(ctx);
  const promptedAt = Date.now();
  advance(t, CHECK_MS);
  // 入力の begin が、読み上げの hold より遅れて届いた
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => hold.lines.length === 1, 'hold');
  await ask(ctx.paths, { type: 'begin', session: 'S1', at: promptedAt });
  hold.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).holds === 0, 'hold が切れる');
  assert.equal((await statusOf(ctx)).working, 1, 'hold が始めた作業ではないので、hold が切れても終わらせない');
  await ask(ctx.paths, { type: 'end', session: 'S1', at: Date.now() });
  assert.equal((await statusOf(ctx)).working, 0, '入力より後に終わった返事の end で終わらせる');
  await ask(ctx.paths, { type: 'end', session: 'S1', at: Date.now() });
  assert.equal((await statusOf(ctx)).working, 0, '作業のないセッションの end は、何も変えない');

  // at が数でない begin は、届いた時刻に始まったものとする。at が数でない end は、at のない end と同じにする
  await ask(ctx.paths, { type: 'begin', session: 'S2', at: 'x' });
  await ask(ctx.paths, { type: 'end', session: 'S2', at: promptedAt });
  assert.equal((await statusOf(ctx)).working, 1, '届いた時刻より前に終わった返事の end では終わらせない');
  await ask(ctx.paths, { type: 'end', session: 'S2', at: 'x' });
  assert.equal((await statusOf(ctx)).working, 0);
});

test('読み上げがオフになったら、5 秒ごとの確かめのついでに止める（読み上げの途中なら、読み終わってから）', async (t) => {
  const ctx = await setUp(t);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('S1');
  await untilReady(ctx);
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => hold.lines.length === 1, 'hold');
  fs.writeFileSync(path.join(ctx.dataDir, 'disabled'), '');
  advance(t, CHECK_MS);
  assert.equal(ctx.running.settled, false, '読み上げの途中は止めない');
  hold.socket.destroy();
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '読み上げがオフになった');
});

test('release は、ほかのタブが作業中でなく、止めるまでの時間のうちに使ってもいなければ止める。使ったことのないセッションからも受ける', async (t) => {
  // 起動を頼んだセッションのない見張り役（声を選ぶ画面などから起動したもの）は、使ったことのないセッションの release で止まる
  const fresh = await setUp(t);
  fresh.start();
  await untilReady(fresh);
  assert.deepEqual(await ask(fresh.paths, { type: 'release', session: 'S9' }), [{ state: 'ready', stopping: true }]);
  await fresh.running.promise;
  assert.equal(fresh.record().endReason, '使う声が、ほかのエンジンの声に変わった');

  // ほかのタブが、止めるまでの時間のうちに使っていれば止めない
  const used = await setUp(t);
  used.start('S1');
  await untilReady(used);
  await ask(used.paths, { type: 'end', session: 'S1' });
  assert.deepEqual(await ask(used.paths, { type: 'release', session: 'S9' }), [{ state: 'ready', stopping: false }]);
  // ほかのタブが作業中なら止めない
  await ask(used.paths, { type: 'begin', session: 'S2' });
  assert.deepEqual(await ask(used.paths, { type: 'release', session: 'S1' }), [{ state: 'ready', stopping: false }]);
  // 使っているタブが自分だけなら止める
  assert.deepEqual(await ask(used.paths, { type: 'release', session: 'S2' }), [{ state: 'ready', stopping: true }]);
  await used.running.promise;
});

test('release で止めることにしても、読み上げの途中なら、読み終わってから止める', async (t) => {
  const ctx = await setUp(t);
  ctx.start('');
  await untilReady(ctx);
  const hold = await connectTo(ctx.paths);
  hold.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => hold.lines.length === 1, 'hold');
  assert.deepEqual(await ask(ctx.paths, { type: 'release', session: 'S2' }), [{ state: 'ready', stopping: false }], 'S1 が読み上げの途中');
  await ask(ctx.paths, { type: 'stop', reason: 'オフ' });
  assert.equal(ctx.running.settled, false, '読み上げの途中は止めない');
  hold.socket.destroy();
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, 'オフ');
});

test('起動している途中に stop を受けたら、起動し終えてから止める。理由は最初に頼まれたもので、文でなければ決まりの文、長ければ 200 文字まで', async (t) => {
  // [説明, 送る理由, 記録の理由]
  const cases = [
    ['文でない', 3, 'ほかの処理から止めるように頼まれた'],
    ['長い', 'あ'.repeat(250), 'あ'.repeat(200)],
  ];
  for (const [label, reason, expected] of cases) {
    const ctx = await setUp(t, { start: 'later' });
    ctx.start('S1');
    await until(() => ctx.child() !== undefined, '起動');
    assert.deepEqual(await ask(ctx.paths, { type: 'stop', reason }), [{ state: 'starting' }], label);
    await ask(ctx.paths, { type: 'stop', reason: '2 回目' });
    assert.equal(ctx.running.settled, false, `${label}: 起動の途中は止めない`);
    ctx.up();
    await ctx.running.promise;
    assert.equal(ctx.record().endReason, expected, label);
    assert.equal(ctx.record().state, 'stopped', `${label}: 起動し終えてから止めた`);
  }
});

/** 声を選ぶ画面のつもりで、pick を送ってつながったままにし、最初の状態が届くまで待つ */
async function openPick(ctx) {
  const pick = await connectTo(ctx.paths);
  pick.socket.write(line({ type: 'pick' }));
  await until(() => pick.lines.length === 1, 'pick の最初の状態');
  return pick;
}

test('pick は、つながっている間は使われている途中として（作業中とは数えない）、状態が変わるたびに知らせ、切れたところから止めるまでの時間を数える', async (t) => {
  const ctx = await setUp(t, { env: { VOICE_REPLY_ENGINE_IDLE_MINUTES: '1' }, start: 'later' });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('');
  await until(() => ctx.child() !== undefined, '起動');
  const pick = await openPick(ctx);
  assert.deepEqual(pick.lines, [{ state: 'starting' }]);
  ctx.up();
  await until(() => pick.lines.length === 2, 'ready の知らせ');
  assert.deepEqual(pick.lines, [{ state: 'starting' }, { state: 'ready' }]);
  // 止めるまでの時間（1 分）を過ぎても止めない
  advance(t, 5 * MINUTE);
  const status = await statusOf(ctx);
  assert.deepEqual([status.working, status.holds, status.picks, status.idleSeconds], [0, 0, 1, null]);
  assert.equal(ctx.running.settled, false, 'pick の間は止めない');
  pick.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).picks === 0, 'pick が切れる');
  assert.equal((await statusOf(ctx)).idleSeconds, 0, '切れたところから数える（つないでいた 5 分は数えない）');
  advance(t, 55 * 1000);
  assert.equal((await statusOf(ctx)).idleSeconds, 55);
  assert.equal(ctx.running.settled, false);
  advance(t, CHECK_MS);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '1 分のあいだ使われなかった');
});

test('pick の間は、stop を受けても、切れてから止める。release では止めない（ほかのタブが作業中のときと同じ）', async (t) => {
  const ctx = await setUp(t);
  ctx.start('S1');
  await untilReady(ctx);
  const pick = await openPick(ctx);
  assert.deepEqual(await ask(ctx.paths, { type: 'release', session: 'S1' }), [{ state: 'ready', stopping: false }]);
  assert.deepEqual(await ask(ctx.paths, { type: 'stop', reason: 'オフ' }), [{ state: 'ready' }]);
  await pause(20);
  assert.equal(ctx.running.settled, false, 'pick の間は止めない');
  pick.socket.destroy();
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, 'オフ');
});

test('声を選ぶ画面から起動したとき（run() の forPicker）は、読み上げがオフでも起動し、pick の間は止めない。pick が切れたら、次の確かめで止める', async (t) => {
  // 入っていないときなど、ほかの動かせないときは、画面から起動しても何もせずに終わる
  const missing = await setUp(t);
  fs.rmSync(missing.paths.executable);
  await missing.start('', { forPicker: true }).promise;
  assert.deepEqual(fake.spawned, [], '入っていない');

  const ctx = await setUp(t);
  fs.writeFileSync(path.join(ctx.dataDir, 'disabled'), '');
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  ctx.start('', { forPicker: true });
  await untilReady(ctx);
  const pick = await openPick(ctx);
  advance(t, CHECK_MS);
  assert.equal(ctx.running.settled, false, 'pick の間は、読み上げがオフでも止めない');
  pick.socket.destroy();
  await untilAnswer(async () => (await statusOf(ctx)).picks === 0, 'pick が切れる');
  assert.equal(ctx.running.settled, false, '切れたときには止めない');
  advance(t, CHECK_MS);
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '読み上げがオフになった');
});

test('止めている途中も待ち受けを続け、止め終えて記録を書いてから閉じる。読み上げの途中の hold、声を選ぶ画面の pick と、止めている途中に届いた hold、pick は、止め終えるまでつないでおく', async (t) => {
  const ctx = await setUp(t, { child: ignoreTerm });
  ctx.start('S1');
  await untilReady(ctx);
  const reading = await connectTo(ctx.paths);
  reading.socket.write(line({ type: 'hold', session: 'S1' }));
  await until(() => reading.lines.length === 1, '読み上げの途中');
  const picking = await openPick(ctx);
  ctx.signal('SIGHUP');
  await until(() => reading.lines.length === 2 && picking.lines.length === 2, '止め始めたことを知らせる');
  // 止めている途中（エンジンが終わるのを待っている間）に届いた命令
  const late = await connectTo(ctx.paths);
  late.socket.write(line({ type: 'hold', session: 'S2' }));
  await until(() => late.lines.length === 1, '止めている途中の hold');
  const latePick = await openPick(ctx);
  const answers = [];
  for (const message of [{ type: 'begin', session: 'S2' }, { type: 'release', session: 'S1' }, { type: 'stop', reason: '2 回目' }]) {
    answers.push(await ask(ctx.paths, message));
  }
  assert.deepEqual(answers, [[{ state: 'stopping' }], [{ state: 'stopping', stopping: false }], [{ state: 'stopping' }]]);
  for (const conn of [reading, picking]) assert.deepEqual(conn.lines, [{ state: 'ready' }, { state: 'stopping' }]);
  for (const conn of [late, latePick]) assert.deepEqual(conn.lines, [{ state: 'stopping' }]);
  const connections = [reading, picking, late, latePick];
  assert.equal(connections.some((conn) => conn.closed), false, '止め終えるまでつないでおく');
  ctx.child().finish(null, 'SIGTERM');
  await until(() => connections.every((conn) => conn.closed), '止め終えたら切る');
  assert.equal(ctx.state(), 'stopped', '記録を書いてから切る');
  await ctx.running.promise;
  assert.equal(ctx.record().endReason, '見張り役が SIGHUP を受けた');
  await assert.rejects(connectTo(ctx.paths), '止め終えたら、待ち受けを閉じる');
});

test('命令でないものは受けない: JSON でない行、知らない type、オブジェクトでないもの、長すぎる行、5 秒たっても終わらない行は、答えずに閉じる', async (t) => {
  const ctx = await setUp(t);
  const accepted = acceptedSockets(t);
  ctx.start('S1');
  await untilReady(ctx);
  // [説明, 送る文字]
  const cases = [
    ['JSON でない', '{\n'],
    ['知らない type', line({ type: 'restart' })],
    ['なくした type（wait。声を選ぶ画面は pick を使う）', line({ type: 'wait' })],
    ['オブジェクトでない', 'null\n'],
    ['長すぎる行', 'x'.repeat(5000)],
  ];
  for (const [label, text] of cases) {
    const conn = await connectTo(ctx.paths);
    conn.socket.write(text);
    await until(() => conn.closed, label);
    assert.deepEqual(conn.lines, [], label);
  }
  // 分けて届いた行は、つないでから読む
  const before = accepted.length;
  const split = await connectTo(ctx.paths);
  split.socket.write('{"type":');
  // 見張り役が前半を受け取ってから、後半を送る
  await until(() => accepted.length === before + 1 && accepted.at(-1).bytesRead === 8, '前半');
  split.socket.write('"status"}\n');
  await until(() => split.closed, '分けて届いた行');
  assert.equal(split.lines[0].state, 'ready');
  // 5 秒たっても行が終わらないつながりは閉じる（待ち受けの側のつながりに、時間切れを起こす）
  const slow = await connectTo(ctx.paths);
  await until(() => accepted.length === before + 2, 'つながり');
  accepted.at(-1).emit('timeout');
  await until(() => slow.closed, '時間切れ');
  // つながりや待ち受けの失敗では、見張り役は止まらない
  const broken = await connectTo(ctx.paths);
  await until(() => accepted.length === before + 3, 'つながり');
  accepted.at(-1).emit('error', new Error('ECONNRESET: injected by test'));
  broken.socket.destroy();
  accepted.server.emit('error', new Error('EMFILE: injected by test'));
  assert.equal((await statusOf(ctx)).state, 'ready');
});

/**
 * 取り残されたエンジン（前の見張り役が強制終了されて、動き続けているもの）の記録を置き、process.kill を差し替える。
 * answers は、送るシグナルごとの答え方（(pid) => true か、例外を投げる）。動いているかの確かめ（シグナル 0）は、lives 回まで動いていると答える
 */
function plantOrphan(t, ctx, { lives, answers = {} }) {
  const orphan = 7777;
  // 取り残されたエンジンの見分け方は Mac のパスで確かめるので、実行ファイルのパスは Mac の形（/ でつなぐ）にする
  const executable = `${ctx.paths.base}/${VOICEVOX.version}/run`;
  writeRecord(ctx.paths, { engine: 'voicevox', enginePid: orphan, engineStartedAt: LSTART, executable, state: 'ready' });
  ctx.psResults[orphan] = { status: 0, stdout: `${LSTART} ${executable} --port 50021\n` };
  // 新しく起動したエンジンの起動時刻も、Mac の ps で読む
  ctx.psResults[ENGINE_PID] = { status: 0, stdout: `${LSTART} ${ctx.paths.executable} --port 50021\n` };
  keepSocketFile(t, ctx);
  const signalled = [];
  let left = lives;
  const missing = () => {
    throw h.fsError('ESRCH');
  };
  const check = () => {
    left -= 1;
    return h.lookup({ true: () => true }, String(left >= 0), missing)();
  };
  t.mock.method(process, 'kill', (pid, signal) => {
    signalled.push(signal);
    return h.lookup({ 0: check, ...answers }, signal, () => true)(pid);
  });
  return signalled;
}

test('起動する前に、取り残されたエンジン（Mac）に SIGTERM を送り、終わるのを待ってから起動する', async (t) => {
  const ctx = await setUp(t, { platform: 'darwin' });
  // 記録と ps が同じと確かめる（1 回）、SIGTERM を送ったあとの確かめ（1 回）で動いていて、その次で終わる
  const signalled = plantOrphan(t, ctx, { lives: 2 });
  ctx.start('S1');
  // 置いた記録も ready なので、起動したのを見てから待つ
  await until(() => ctx.child() !== undefined, '起動');
  await untilReady(ctx);
  assert.deepEqual(signalled, [0, 'SIGTERM', 0, 0]);
  assert.deepEqual([ctx.record().enginePid, ctx.record().engineStartedAt], [ENGINE_PID, LSTART], '新しく起動したエンジンの記録に書き換える');
});

test('取り残されたエンジンが 15 秒たっても終わらなければ SIGKILL を送る。送る前に終わっていても、起動を続ける', async (t) => {
  // [説明, SIGKILL の答え]
  const cases = [
    ['SIGKILL を送る', () => true],
    ['SIGKILL を送る前に終わった', () => {
      throw h.fsError('ESRCH');
    }],
  ];
  for (const [label, answer] of cases) {
    const ctx = await setUp(t, { platform: 'darwin' });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const signalled = plantOrphan(t, ctx, { lives: Infinity, answers: { SIGKILL: answer } });
    ctx.start('S1');
    await until(() => signalled.length >= 3, `${label}: 止めて待つ`);
    t.mock.timers.tick(15 * 1000);
    await until(() => ctx.child() !== undefined, `${label}: 起動`);
    await untilReady(ctx);
    assert.equal(signalled.includes('SIGKILL'), true, label);
    t.mock.timers.reset();
    t.mock.reset();
  }
});
