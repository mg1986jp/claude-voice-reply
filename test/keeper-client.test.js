/**
 * 見張り役を呼ぶ部品（scripts/engines/keeper-client.js）のテスト: 命令の送り方、見張り役の起動、読み上げの間のつながり、
 * 声を選ぶ画面のためにエンジンを順に起動すること（起動の結果、つながり、取りやめ）、声を決めたあとにエンジンを立ち上げ直すこと、
 * 取り残されたエンジンの片付け、
 * 表の版が上がったときの入れ替えの処理の起動
 *   npm test
 *
 * 見張り役は、偽の見張り役（test/fixtures/keeper-env.js）を、本物と同じ場所（データフォルダはテストごとの一時フォルダ）で待ち受けさせる。
 * 見張り役の起動（child_process.spawn）は偽物（test/fixtures/fake-spawn.js）にし、起動したら偽の見張り役を待ち受けさせる。
 * ポートで動いているエンジンは、エンジンのポートへの要求を偽のエンジン（test/fixtures/fake-engine.js）に届けて決める。
 * 本物の見張り役とエンジンは起動しない。
 * 待つ上限（答えを待つ 3 秒、待ち受けを待つ 5 秒、起動を待つ表の startWaitSeconds）は、t.mock.timers で進める。
 * 取り残されたエンジンの片付けは Mac だけの動きなので、process.platform を Mac にして確かめる（どの OS でも確かめるため）。
 * そのとき、Mac のソケットのパスへのつなぎ先は、偽の見張り役の待ち受けに向ける（test/fixtures/keeper-env.js の routeSockets()）。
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
const { EventEmitter, getEventListeners } = require('node:events');
const { performance } = require('node:perf_hooks');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const { startFakeEngine } = require('./fixtures/fake-engine');
const { routedFetch } = require('./fixtures/route-fetch');
const { makeDataDir, installEngine, startFakeKeeper, ANSWER, writeState, macRoutes, routeSockets } = require('./fixtures/keeper-env');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { readRecord, writeRecord } = require('../scripts/engines/keeper-record');
const client = require('../scripts/engines/keeper-client');

const { StartResult } = client;
const [AIVISSPEECH, VOICEVOX] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const VOICEVOX_OLD = h.olderVersion(VOICEVOX.version);
const KEEPER = path.join(__dirname, '..', 'scripts', 'engine-keeper.js');
const WORKER = path.join(__dirname, '..', 'scripts', 'setup-worker.js');
/** 本物の fetch（差し替えた fetch を重ねずに、本物の fetch に送るため） */
const REAL_FETCH = globalThis.fetch;
/** 時計を差し替えても待てるよう、読み込んだときの setImmediate を使う */
const realImmediate = setImmediate;
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const setPlatform = (value) => Object.defineProperty(process, 'platform', { ...realPlatform, value });
/** ps の lstart の形（LC_ALL=C） */
const LSTART = 'Thu Dec  3 19:01:02 2026';

const line = (value) => `${JSON.stringify(value)}\n`;
const yieldOnce = () => new Promise((resolve) => realImmediate(resolve));

/** condition() が true になるまで待つ（時計を差し替えていても待てるよう、performance.now() で数える） */
async function until(condition, label, timeoutMs = 5000) {
  const end = performance.now() + timeoutMs;
  while (!condition() && performance.now() < end) await yieldOnce();
  assert.ok(condition(), `timed out: ${label}`);
}

/** ms ミリ秒、本物の時間で待つ（時計を差し替えていても待てる） */
async function pause(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) await yieldOnce();
}

/** 差し替えた時計を stepMs ずつ進めながら、tracked（h.track() したもの）が終わるまで待ち、結果を返す */
async function drive(t, tracked, stepMs) {
  await pause(2);
  while (!tracked.settled) {
    t.mock.timers.tick(stepMs);
    await pause(2);
  }
  return tracked.promise;
}

/** 見張り役の起動（偽の子プロセス）が成功したことにする */
const spawned = (child) => realImmediate(() => child.emit('spawn'));
/** 見張り役を起動できなかったことにする（'error'） */
const spawnFails = (child) => realImmediate(() => child.emit('error', new Error('spawn EACCES: injected by test')));
/** 見張り役の起動が、その場で例外を投げたことにする */
const spawnThrows = () => {
  throw new Error('spawn EINVAL: injected by test');
};

/**
 * データフォルダを用意する
 * @param {object} options
 *   install  setup で入れたことにするエンジン（初期値は VOICEVOX ENGINE だけ）
 * @returns ctx
 *   dataDir, paths(engine)
 *   running(engine, uuid)  エンジンのポートで、偽のエンジンが応答するようにする（uuid を変えると、ほかのもの）
 *   onSpawn(behavior, answers)  見張り役を起動したら behavior を行い、起動できたことにしたときは、偽の見張り役を answers で待ち受けさせる
 *   keepers                     起動したことにした偽の見張り役（エンジンの名前ごと）
 */
async function setUp(t, { install = [VOICEVOX] } = {}) {
  const dataDir = makeDataDir(t);
  for (const engine of install) installEngine(dataDir, engine);
  const routes = {};
  t.mock.method(globalThis, 'fetch', routedFetch(routes, REAL_FETCH));
  const ctx = { dataDir, keepers: {} };
  ctx.paths = (engine) => enginePaths(dataDir, engine);
  ctx.running = async (engine, uuid = engine.uuid) => {
    routes[`http://127.0.0.1:${engine.port}`] = (await startFakeEngine(t, { uuid })).url;
  };
  fake.spawned.length = 0;
  fake.onSpawn = () => {};
  /** 見張り役を起動したら、behavior（spawned、spawnFails、spawnThrows）を行う。spawned なら、偽の見張り役を answers で待ち受けさせる */
  ctx.onSpawn = (behavior, answers = {}) => {
    const LISTEN = {
      true: (child) => {
        const engine = ENGINES.find((candidate) => candidate.name === child.args[1]);
        startFakeKeeper(t, dataDir, engine, answers).then((keeper) => {
          ctx.keepers[engine.name] = keeper;
        });
      },
      false: () => {},
    };
    fake.onSpawn = (child) => {
      behavior(child);
      LISTEN[String(behavior === spawned)](child);
    };
  };
  return ctx;
}

test('canAutoStart() は、入っていて、入れている途中でなく、ソケットのパスが長すぎず、URL を変えていないときだけ true', async (t) => {
  const ctx = await setUp(t);
  const paths = ctx.paths(VOICEVOX);
  assert.equal(client.canAutoStart(VOICEVOX, paths, {}), true);
  // [説明, エンジン, 置き場所, 環境変数]
  const cases = [
    ['入っていない', AIVISSPEECH, ctx.paths(AIVISSPEECH), {}],
    ['URL を変えている', VOICEVOX, paths, { VOICE_REPLY_VOICEVOX_URL: 'http://127.0.0.1:50022' }],
    ['ソケットのパスが長すぎる', VOICEVOX, { ...paths, keeperSocket: 'x'.repeat(104) }, {}],
  ];
  for (const [label, engine, enginePlace, env] of cases) assert.equal(client.canAutoStart(engine, enginePlace, env), false, label);
  fs.writeFileSync(paths.lock, String(process.pid));
  assert.equal(client.canAutoStart(VOICEVOX, paths, {}), false, '入れている途中');
});

test('keeperStatus() は、見張り役に status を送り、答えを返す。見張り役がいないときは null', async (t) => {
  const ctx = await setUp(t);
  assert.equal(await client.keeperStatus(VOICEVOX, ctx.dataDir), null, 'いない');
  const status = { state: 'ready', working: 0 };
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { status: ANSWER.lines(line(status)) });
  assert.deepEqual(await client.keeperStatus(VOICEVOX, ctx.dataDir), status);
  assert.deepEqual(keeper.messages, [{ type: 'status' }]);
  await until(() => keeper.closed.length === 1, '答えを受けたら切る');
});

test('答えが読めないとき（JSON でない、オブジェクトでない）、答えずに切られたときは null。1 度に 2 行届いたら、1 行目を答えとする', async (t) => {
  // [説明, 見張り役の応え方, 答え]
  const cases = [
    ['JSON でない', ANSWER.lines('{\n'), null],
    ['null', ANSWER.lines('null\n'), null],
    ['数', ANSWER.lines('3\n'), null],
    ['答えずに切る', ANSWER.close, null],
    ['2 行', ANSWER.lines(`${line({ state: 'ready' })}${line({ state: 'stopping' })}`), { state: 'ready' }],
  ];
  for (const [label, answer, expected] of cases) {
    const ctx = await setUp(t);
    await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { status: answer });
    assert.deepEqual(await client.keeperStatus(VOICEVOX, ctx.dataDir), expected, label);
  }
});

test('つながったあとで失敗しても（ECONNRESET など）、例外を投げず、切れたものとして null', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { status: ANSWER.silent });
  const sockets = [];
  const realCreateConnection = net.createConnection;
  t.mock.method(net, 'createConnection', (...args) => {
    const socket = realCreateConnection(...args);
    sockets.push(socket);
    return socket;
  });
  const status = h.track(client.keeperStatus(VOICEVOX, ctx.dataDir));
  await until(() => keeper.messages.length === 1, '命令が届く');
  sockets[0].emit('error', new Error('ECONNRESET: injected by test'));
  sockets[0].destroy();
  assert.equal(await status.promise, null);
});

test('見張り役が 3 秒たっても答えないとき、つながりも断りもしないときは null', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { status: ANSWER.silent });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const silent = h.track(client.keeperStatus(VOICEVOX, ctx.dataDir));
  await until(() => keeper.messages.length === 1, '命令が届く');
  t.mock.timers.tick(3000);
  assert.equal(await silent.promise, null, '答えない');
  await until(() => keeper.closed.length === 1, '待つのをやめたら切る');

  const hanging = Object.assign(new EventEmitter(), { destroyed: 0 });
  hanging.destroy = () => {
    hanging.destroyed += 1;
  };
  t.mock.method(net, 'createConnection', () => hanging);
  const connecting = h.track(client.keeperStatus(VOICEVOX, ctx.dataDir));
  t.mock.timers.tick(3000);
  assert.equal(await connecting.promise, null, 'つながらない');
  assert.equal(hanging.destroyed, 1, 'つなぐのをやめる');
});

test('beginWork() は、見張り役がいれば begin を送り、見張り役の状態を返す（起動はしない）', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { begin: ANSWER.reply('starting') });
  assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, {}, 'S1'), 'starting');
  assert.deepEqual(keeper.messages, [{ type: 'begin', session: 'S1' }]);
  assert.deepEqual(fake.spawned, []);
});

test('beginWork() は、見張り役がいなければ、自動で起動できて、ポートが空いているときだけ、見張り役を切り離して起動し、待ち受けたら begin を送り直して、その状態を返す', async (t) => {
  const ctx = await setUp(t);
  ctx.onSpawn(spawned, { begin: ANSWER.reply('starting') });
  const env = { PATH: process.env.PATH };
  assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, env, 'S1', 1234), 'starting');
  const [child] = fake.spawned;
  assert.equal(child.command, process.execPath);
  assert.deepEqual(child.args, [KEEPER, 'voicevox', 'S1'], '起動を頼んだセッションを渡す');
  assert.deepEqual(child.options, { cwd: ctx.dataDir, detached: true, stdio: 'ignore', windowsHide: true, env });
  // 同時にほかのタブも起動を頼み、そちらの見張り役が待ち受けていても、このタブを作業中として数えてもらう
  assert.deepEqual(ctx.keepers.voicevox.messages, [{ type: 'begin', session: 'S1', at: 1234 }]);
});

test('beginWork() は、見張り役がいなくて、起動しないとき（自動では起動できない、ポートで動いている、起動できない）と、起動しても 5 秒のうちに待ち受けないときは null', async (t) => {
  // [説明, 用意（ctx を受け取る）, 見張り役の起動を試すか]
  const cases = [
    ['入っていない', (ctx) => fs.rmSync(ctx.paths(VOICEVOX).executable), 0],
    ['ポートで動いている', (ctx) => ctx.running(VOICEVOX), 0],
    ['ポートでほかのものが動いている', (ctx) => ctx.running(VOICEVOX, 'other'), 0],
    ['起動できない（error）', (ctx) => ctx.onSpawn(spawnFails), 1],
    ['起動できない（例外）', (ctx) => ctx.onSpawn(spawnThrows), 1],
  ];
  for (const [label, prepare, spawns] of cases) {
    const ctx = await setUp(t);
    await prepare(ctx);
    assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, {}, 'S1'), null, label);
    assert.equal(fake.spawned.length, spawns, label);
  }
  const ctx = await setUp(t);
  // 起動できたことにするが、待ち受けない
  ctx.onSpawn((child) => spawned(child));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  assert.equal(await drive(t, h.track(client.beginWork(VOICEVOX, ctx.dataDir, {}, 'S1')), 50), null, '待ち受けない');
  assert.equal(fake.spawned.length, 1);
});

test('holdEngine() は、見張り役に hold を送ってつながったままにし、動いていればすぐ返す。close() で切る', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.send('ready') });
  const hold = await client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1', 1234);
  assert.equal(hold.state, 'ready');
  assert.deepEqual(keeper.messages, [{ type: 'hold', session: 'S1', at: 1234 }], '返事が終わった時刻を付ける');
  await pause(20);
  assert.deepEqual(keeper.closed, [], 'つながったまま');
  hold.close();
  await until(() => keeper.closed.length === 1, 'close() で切る');
  assert.equal(hold.state, 'gone', '切れたら gone');
});

test('holdEngine() は、起動の途中なら、起動し終わる（ready）まで待つ。途中で届いた starting では返さない', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.send('starting') });
  const holding = h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1'));
  await until(() => keeper.connections.length === 1, 'hold');
  // 読み上げの側が、起動し終わるのを待ち始めてから送る
  await pause(100);
  writeState(keeper.connections[0], 'starting');
  await pause(100);
  assert.equal(holding.settled, false, 'starting では返さない');
  writeState(keeper.connections[0], 'ready');
  const hold = await holding.promise;
  assert.equal(hold.state, 'ready');
  hold.close();
});

test('holdEngine() は、起動の途中で、表の startWaitSeconds を過ぎたら、starting のまま返す（見張り役は起動を続ける）', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.send('starting') });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const started = Date.now();
  const holding = h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1'));
  await until(() => keeper.connections.length === 1, 'hold');
  // 最初の答え（starting）を受けて、起動し終わるのを待ち始めるまで待ってから、時計を進める
  await pause(100);
  const hold = await drive(t, holding, 1000);
  assert.equal(hold.state, 'starting');
  assert.equal(Date.now() - started, VOICEVOX.startWaitSeconds * 1000, `${VOICEVOX.startWaitSeconds} 秒まで待つ`);
  hold.close();
});

test('holdEngine() は、最初の答えが届いたときに startWaitSeconds を過ぎていれば、待たずに返す', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.silent });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const holding = h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1'));
  await until(() => keeper.connections.length === 1, 'hold');
  t.mock.timers.tick(VOICEVOX.startWaitSeconds * 1000);
  writeState(keeper.connections[0], 'starting');
  const hold = await holding.promise;
  assert.equal(hold.state, 'starting');
  hold.close();
});

test('holdEngine() は、見張り役が止めている途中なら、止め終わる（つながりが切れる）のを待ってから、見張り役を起動し直す', async (t) => {
  const ctx = await setUp(t);
  const stopping = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.send('stopping') });
  ctx.onSpawn(spawned, { hold: ANSWER.send('ready') });
  const holding = h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1', 1234));
  await until(() => stopping.connections.length === 1, 'hold');
  await pause(20);
  assert.deepEqual(fake.spawned, [], '止め終わるまでは起動しない');
  await stopping.close();
  const hold = await holding.promise;
  assert.equal(hold.state, 'ready');
  assert.deepEqual(fake.spawned[0].args, [KEEPER, 'voicevox'], '読み上げからは、セッションを付けずに起動する（作業は hold が始める）');
  assert.deepEqual(ctx.keepers.voicevox.messages, [{ type: 'hold', session: 'S1', at: 1234 }], '起動し直した見張り役にも、返事が終わった時刻を付ける');
  hold.close();
});

test('holdEngine() は、見張り役がいなくて、起動しないとき、起動しても 5 秒のうちに待ち受けないときは null', async (t) => {
  // [説明, 用意（ctx を受け取る）]
  const cases = [
    ['入っていない', (ctx) => fs.rmSync(ctx.paths(VOICEVOX).executable)],
    ['ポートで動いている', (ctx) => ctx.running(VOICEVOX)],
    ['起動できない', (ctx) => ctx.onSpawn(spawnFails)],
    ['hold に答えずに切る（起動できない）', async (ctx) => {
      await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.close });
      ctx.onSpawn(spawnFails);
    }],
  ];
  for (const [label, prepare] of cases) {
    const ctx = await setUp(t);
    await prepare(ctx);
    assert.equal(await client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1'), null, label);
  }
  const ctx = await setUp(t);
  // 起動できたことにするが、待ち受けない
  ctx.onSpawn((child) => spawned(child));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  assert.equal(await drive(t, h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1')), 50), null, '待ち受けない');
  assert.equal(fake.spawned.length, 1);
});

test('holdEngine() は、hold に 3 秒たっても答えがなければ、見張り役がいないものとする', async (t) => {
  const ctx = await setUp(t);
  fs.rmSync(ctx.paths(VOICEVOX).executable);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.silent });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const holding = h.track(client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1'));
  await until(() => keeper.connections.length === 1, 'hold');
  t.mock.timers.tick(3000);
  assert.equal(await holding.promise, null);
  await until(() => keeper.closed.length === 1, '待つのをやめたら切る');
});

test('holdEngine() は、hold の答えが読めなければ、見張り役がいなくなったもの（gone）として返す', async (t) => {
  const ctx = await setUp(t);
  await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { hold: ANSWER.lines('null\n') });
  const hold = await client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1');
  assert.equal(hold.state, 'gone');
  hold.close();
});

test('endWork()、releaseOthers()、stopAll()、keepOnly() は、それぞれの見張り役に命令を送る', async (t) => {
  // [説明, 呼ぶ関数, AivisSpeech Engine の見張り役に届く命令, VOICEVOX ENGINE の見張り役に届く命令]
  const end = { type: 'end', session: 'S1' };
  const release = { type: 'release', session: 'S1' };
  const stop = { type: 'stop', reason: 'オフにした' };
  const cases = [
    ['endWork', (dataDir) => client.endWork(dataDir, 'S1'), [end], [end]],
    ['releaseOthers（VOICEVOX を残す）', (dataDir) => client.releaseOthers(dataDir, 'voicevox', 'S1'), [release], []],
    ['releaseOthers（OS の声）', (dataDir) => client.releaseOthers(dataDir, null, 'S1'), [release], [release]],
    ['stopAll', (dataDir) => client.stopAll(dataDir, 'オフにした'), [stop], [stop]],
    ['keepOnly（AivisSpeech を残す）', (dataDir) => client.keepOnly(dataDir, 'aivisspeech', 'オフにした'), [], [stop]],
  ];
  for (const [label, call, toAivis, toVoicevox] of cases) {
    const ctx = await setUp(t);
    const aivis = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH);
    const voicevox = await startFakeKeeper(t, ctx.dataDir, VOICEVOX);
    await call(ctx.dataDir);
    assert.deepEqual(aivis.messages, toAivis, `${label}: AivisSpeech Engine`);
    assert.deepEqual(voicevox.messages, toVoicevox, `${label}: VOICEVOX ENGINE`);
  }
});

test('エンジンを入れられない OS では、どの見張り役にも命令を送らない', async (t) => {
  const ctx = await setUp(t);
  const voicevox = await startFakeKeeper(t, ctx.dataDir, VOICEVOX);
  setPlatform('linux');
  t.after(() => Object.defineProperty(process, 'platform', realPlatform));
  await client.endWork(ctx.dataDir, 'S1');
  await client.stopAll(ctx.dataDir, 'オフにした');
  assert.equal(await client.sweepOrphans(ctx.dataDir), 0);
  Object.defineProperty(process, 'platform', realPlatform);
  assert.deepEqual(voicevox.messages, []);
});

/** 声を選ぶ画面のつもりで startEngines() を呼ぶ。取りやめに使う AbortController と、エンジンの名前ごとの結果（Map）を返す */
function pickAll(ctx, engines, env = {}) {
  const controller = new AbortController();
  return { controller, results: client.startEngines(engines, ctx.dataDir, env, controller.signal) };
}

/** 取りやめたときの結果 */
const CANCELLED = { result: StartResult.CANCELLED, hold: null };

test('startEngines() は、見張り役がいれば pick でつなぎ、起動し終わったら、ready と、つながったままの hold を返す。取りやめたら（signal）hold を切る', async (t) => {
  const ctx = await setUp(t);
  const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { pick: ANSWER.send('starting') });
  const { controller, results } = pickAll(ctx, [VOICEVOX]);
  assert.deepEqual([...results.keys()], ['voicevox']);
  const picking = h.track(results.get('voicevox'));
  await until(() => keeper.connections.length === 1, 'pick');
  // 起動し終わるのを待ち始めてから送る
  await pause(100);
  assert.equal(picking.settled, false, '起動の途中は返さない');
  writeState(keeper.connections[0], 'ready');
  const { result, hold } = await picking.promise;
  assert.deepEqual([result, hold.state], [StartResult.READY, 'ready']);
  assert.deepEqual(keeper.messages, [{ type: 'pick' }]);
  assert.deepEqual(fake.spawned, [], '見張り役がいれば起動しない');
  await pause(20);
  assert.deepEqual(keeper.closed, [], '画面を開いている間は、つながったまま');
  controller.abort();
  await until(() => keeper.closed.length === 1, '取りやめたら切る');
  assert.equal(hold.state, 'gone');
});

test('startEngines() は、見張り役がいなければ、読み上げがオフでも、声を選ぶ画面から起動したことにして（--for-picker）見張り役を起動し、pick でつなぐ', async (t) => {
  const ctx = await setUp(t);
  fs.writeFileSync(path.join(ctx.dataDir, 'disabled'), '');
  ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
  const { controller, results } = pickAll(ctx, [VOICEVOX]);
  const { result, hold } = await results.get('voicevox');
  assert.deepEqual([result, hold.state], [StartResult.READY, 'ready']);
  assert.deepEqual(fake.spawned[0].args, [KEEPER, 'voicevox', '--for-picker'], 'セッションを付けない');
  assert.deepEqual(ctx.keepers.voicevox.messages, [{ type: 'pick' }]);
  controller.abort();
  await until(() => ctx.keepers.voicevox.closed.length === 1, '取りやめたら切る');
});

test('startEngines() は、見張り役が止めている途中なら、止め終わる（つながりが切れる）のを待ってから、見張り役を起動し直す', async (t) => {
  const ctx = await setUp(t);
  const stopping = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { pick: ANSWER.send('stopping') });
  ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
  const { controller, results } = pickAll(ctx, [VOICEVOX]);
  const picking = h.track(results.get('voicevox'));
  await until(() => stopping.connections.length === 1, 'pick');
  await pause(20);
  assert.deepEqual(fake.spawned, [], '止め終わるまでは起動しない');
  await stopping.close();
  assert.equal((await picking.promise).result, StartResult.READY);
  assert.deepEqual(fake.spawned[0].args, [KEEPER, 'voicevox', '--for-picker']);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1, '止め終わるのを待つ間の取りやめの見張りは外す（残るのは、起動し直した見張り役への pick を切るものだけ）');
  controller.abort();
});

test('startEngines() は、見張り役が止め終わるのを待っている間に取りやめたら（signal）、止め終わるのを待たずにつながりを切り、見張り役を起動し直さずに cancelled を返す', async (t) => {
  // [説明, 見張り役の pick への答え方（取りやめる controller を受け取る）, pick が届いたあとの取りやめ方]
  const cases = [
    [
      '止め終わるのを待っている途中',
      () => ANSWER.send('stopping'),
      async (controller) => {
        // 止め終わるのを待ち始めてから取りやめる
        await pause(100);
        controller.abort();
      },
    ],
    [
      'stopping の答えが届く前（待ち始めたときには、もう取りやめている）',
      (controller) => (socket) => {
        controller.abort();
        writeState(socket, 'stopping');
      },
      async () => {},
    ],
  ];
  for (const [label, answer, abort] of cases) {
    const ctx = await setUp(t);
    const controller = new AbortController();
    // 見張り役は、止め終わらない（つながりを切らない）。止め終わるのを待つ上限（20 秒）より早く返れば、待たずに返している
    const stopping = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { pick: answer(controller) });
    ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
    const picking = h.track(client.startEngines([VOICEVOX], ctx.dataDir, {}, controller.signal).get('voicevox'));
    await until(() => stopping.connections.length === 1, `${label}: pick`);
    await abort(controller);
    await until(() => picking.settled, `${label}: すぐに返る`);
    assert.deepEqual(await picking.promise, CANCELLED, label);
    await until(() => stopping.closed.length === 1, `${label}: つながりを切る`);
    assert.deepEqual(fake.spawned, [], `${label}: 見張り役を起動し直さない`);
  }
});

test('startEngines() は、渡した順に 1 つずつ起動する（前のエンジンが起動し終わってから、次を起動する）', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH, VOICEVOX] });
  ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
  const { controller, results } = pickAll(ctx, [AIVISSPEECH, VOICEVOX]);
  const first = h.track(results.get('aivisspeech'));
  const firstDoneAtSecond = [];
  const listen = fake.onSpawn;
  fake.onSpawn = (child) => {
    firstDoneAtSecond.push(first.settled);
    listen(child);
  };
  const answers = await Promise.all([first.promise, results.get('voicevox')]);
  assert.deepEqual(answers.map((answer) => answer.result), [StartResult.READY, StartResult.READY]);
  assert.deepEqual(fake.spawned.map((child) => child.args[1]), ['aivisspeech', 'voicevox']);
  assert.deepEqual(firstDoneAtSecond, [false, true], '2 つ目は、1 つ目が終わってから起動する');
  controller.abort();
  await until(() => ctx.keepers.aivisspeech.closed.length === 1 && ctx.keepers.voicevox.closed.length === 1, '取りやめたら、どちらも切る');
});

test('startEngines() は、見張り役がいなくて起動しないとき、起動できないときに、その理由（StartResult）を返す（hold は null）', async (t) => {
  // 起動した見張り役が、ready にならずに終わる（起動に失敗して止めた）
  const keeperEnds = { pick: ANSWER.lines(line({ state: 'starting' })) };
  // [説明, 用意（ctx を受け取る）, 環境変数, 結果]
  const cases = [
    ['ポートで利用者のエンジンが動いている', (ctx) => ctx.running(VOICEVOX), {}, StartResult.RUNNING],
    ['ポートでほかのものが動いている', (ctx) => ctx.running(VOICEVOX, 'other'), {}, StartResult.PORT_IN_USE],
    ['入っていない', (ctx) => fs.rmSync(ctx.paths(VOICEVOX).executable), {}, StartResult.NOT_INSTALLED],
    ['入れている途中', (ctx) => fs.writeFileSync(ctx.paths(VOICEVOX).lock, String(process.pid)), {}, StartResult.UNAVAILABLE],
    [
      '初めて入れている途中（実行ファイルがまだなく、install.lock がある。入っていないとは答えない）',
      (ctx) => {
        fs.rmSync(ctx.paths(VOICEVOX).executable);
        fs.writeFileSync(ctx.paths(VOICEVOX).lock, String(process.pid));
      },
      {},
      StartResult.UNAVAILABLE,
    ],
    ['URL を変えている', () => {}, { VOICE_REPLY_VOICEVOX_URL: 'http://127.0.0.1:50022' }, StartResult.UNAVAILABLE],
    ['見張り役を起動できない', (ctx) => ctx.onSpawn(spawnFails), {}, StartResult.FAILED],
    ['起動した見張り役が、ready にならずに終わった', (ctx) => ctx.onSpawn(spawned, keeperEnds), {}, StartResult.FAILED],
    [
      '起動した見張り役が、ポートで利用者のエンジンを見つけて終わった',
      (ctx) => {
        // 見張り役が起動を確かめている間に、利用者がエンジンを起動したことにする
        ctx.onSpawn(spawned, {
          pick: async (socket) => {
            await ctx.running(VOICEVOX);
            keeperEnds.pick(socket);
          },
        });
      },
      {},
      StartResult.RUNNING,
    ],
  ];
  for (const [label, prepare, env, expected] of cases) {
    const ctx = await setUp(t);
    await prepare(ctx);
    assert.deepEqual(await pickAll(ctx, [VOICEVOX], env).results.get('voicevox'), { result: expected, hold: null }, label);
  }
});

test('startEngines() は、起動した見張り役が 5 秒のうちに待ち受けなければ failed', async (t) => {
  const ctx = await setUp(t);
  ctx.onSpawn((child) => spawned(child));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const result = h.track(pickAll(ctx, [VOICEVOX]).results.get('voicevox'));
  assert.deepEqual(await drive(t, result, 50), { result: StartResult.FAILED, hold: null });
});

test('startEngines() は、取りやめたら（signal）、そのときのつながりを切り、まだ起動していない見張り役は起動せずに、cancelled を返す', async (t) => {
  // 始める前に取りやめていれば、見張り役に何も送らない
  const before = await setUp(t);
  const idle = await startFakeKeeper(t, before.dataDir, VOICEVOX);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await client.startEngines([VOICEVOX], before.dataDir, {}, aborted.signal).get('voicevox'), CANCELLED, '始める前');
  assert.deepEqual(idle.messages, [], '始める前: 何も送らない');

  // 起動し終わるのを待っている途中に取りやめたら、pick を切る。次のエンジンは起動しない
  const waiting = await setUp(t, { install: [AIVISSPEECH, VOICEVOX] });
  const starting = await startFakeKeeper(t, waiting.dataDir, AIVISSPEECH, { pick: ANSWER.send('starting') });
  const halfway = pickAll(waiting, [AIVISSPEECH, VOICEVOX]);
  await until(() => starting.connections.length === 1, 'pick');
  // 起動し終わるのを待ち始めてから取りやめる
  await pause(100);
  halfway.controller.abort();
  const answers = await Promise.all([halfway.results.get('aivisspeech'), halfway.results.get('voicevox')]);
  assert.deepEqual(answers, [CANCELLED, CANCELLED], '待っている途中');
  await until(() => starting.closed.length === 1, '待っている途中: pick を切る');
  assert.deepEqual(fake.spawned, [], '待っている途中: 次のエンジンの見張り役は起動しない');

  // [説明, 見張り役の pick への答え方（取りやめる controller を受け取る）]
  const cases = [
    [
      'pick の答えを待っている途中（起動し終えていても、つながりを切る）',
      (controller) => (socket) => {
        controller.abort();
        writeState(socket, 'ready');
      },
    ],
    [
      '見張り役がいないのを確かめている途中（見張り役を起動しない）',
      (controller) => (socket) => {
        controller.abort();
        socket.destroy();
      },
    ],
  ];
  for (const [label, answer] of cases) {
    const ctx = await setUp(t);
    const controller = new AbortController();
    const keeper = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { pick: answer(controller) });
    ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
    assert.deepEqual(await client.startEngines([VOICEVOX], ctx.dataDir, {}, controller.signal).get('voicevox'), CANCELLED, label);
    await until(() => keeper.closed.length === 1, `${label}: 切る`);
    assert.deepEqual(fake.spawned, [], `${label}: 見張り役を起動しない`);
  }
});

/** 見張り役の status の答え（本物と同じく、見張り役の番号を付ける） */
const statusOf = (state, keeperPid) => ANSWER.lines(line({ state, keeperPid }));
/** 立ち上げ直すときに、見張り役に送る stop */
const RESTART_STOP = { type: 'stop', reason: 'メモリを空ける' };
const restart = (ctx) => client.restartEngine(AIVISSPEECH, ctx.dataDir, {}, RESTART_STOP.reason);
/** 届いた命令のうち、状態の問い合わせ（status）を除いたもの */
const orders = (keeper) => keeper.messages.filter(({ type }) => type !== 'status');

test('restartEngine() は、見張り役に stop を送り、いなくなってから、見張り役を起動し直し、起動し終わったら true を返して、つながり（pick）を切る', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH] });
  const old = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH, { status: statusOf('ready', 101) });
  ctx.onSpawn(spawned, { pick: ANSWER.send('starting') });
  const restarting = h.track(restart(ctx));
  await until(() => orders(old).length === 1, 'stop');
  assert.deepEqual(old.messages[0], { type: 'status' }, '見張り役がいるかを先に確かめる');
  assert.deepEqual(orders(old), [RESTART_STOP]);
  await pause(600);
  assert.deepEqual(fake.spawned, [], 'いなくなるまでは起動しない');
  await old.close();
  await until(() => ctx.keepers.aivisspeech?.connections.length === 1, 'pick');
  assert.deepEqual(fake.spawned.map((child) => child.args), [[KEEPER, 'aivisspeech', '--for-picker']]);
  await pause(100);
  assert.equal(restarting.settled, false, '起動し終わるまで待つ');
  writeState(ctx.keepers.aivisspeech.connections[0], 'ready');
  assert.equal(await restarting.promise, true);
  assert.deepEqual(ctx.keepers.aivisspeech.messages, [{ type: 'pick' }]);
  await until(() => ctx.keepers.aivisspeech.closed.length === 1, 'つながりを切る（見張り役が、止めるまでの時間を数え始める）');
});

test('restartEngine() は、見張り役がいなければ、何も送らず、起動もせずに true を返す（利用者が起動したエンジンには触らない）', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH, VOICEVOX] });
  await ctx.running(AIVISSPEECH);
  const voicevox = await startFakeKeeper(t, ctx.dataDir, VOICEVOX);
  assert.equal(await restart(ctx), true);
  assert.deepEqual([fake.spawned, voicevox.messages], [[], []]);
});

test('restartEngine() は、ほかのエンジンの見張り役が止めている途中なら、それも止め終わるのを待ってから起動する。止めていなければ待たない。ほかの見張り役には stop を送らない', async (t) => {
  const notStarted = async (label) => {
    await pause(600);
    assert.deepEqual(fake.spawned, [], `${label}: 止め終わるまでは起動しない`);
  };
  const startsAtOnce = (label) => until(() => fake.spawned.length === 1, `${label}: 待たずに起動する`);
  // [説明, ほかのエンジンの見張り役の状態, その見張り役がいる間の確かめ]
  const cases = [
    ['止めている途中', 'stopping', notStarted],
    ['動いている', 'ready', startsAtOnce],
  ];
  for (const [label, state, whileOtherIsUp] of cases) {
    const ctx = await setUp(t, { install: [AIVISSPEECH, VOICEVOX] });
    const old = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH, { status: statusOf('ready', 101) });
    const other = await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { status: statusOf(state, 202) });
    ctx.onSpawn(spawned, { pick: ANSWER.send('ready') });
    const restarting = h.track(restart(ctx));
    await until(() => orders(old).length === 1 && other.messages.length > 0, `${label}: stop と status`);
    await old.close();
    await whileOtherIsUp(label);
    await other.close();
    assert.equal(await restarting.promise, true, label);
    assert.deepEqual(fake.spawned.map((child) => child.args[1]), ['aivisspeech'], label);
    assert.deepEqual(orders(other), [], `${label}: 止めるように頼むのは keepOnly()`);
  }
});

test('restartEngine() は、20 秒のうちに見張り役がいなくならなければ（ほかのタブの読み上げの途中）、起動し直さずに true を返す（見張り役は、読み終わってから止める）', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH] });
  const old = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH, { status: statusOf('ready', 101) });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const started = Date.now();
  const restarting = h.track(restart(ctx));
  await until(() => orders(old).length === 1, 'stop');
  assert.equal(await drive(t, restarting, 50), true);
  const waited = Date.now() - started;
  assert.ok(waited >= 20 * 1000 && waited < 22 * 1000, `20 秒待つ（${waited} ミリ秒）`);
  assert.deepEqual([fake.spawned, orders(old)], [[], [RESTART_STOP]]);
});

test('restartEngine() は、待っている間に、ほかの処理が次の見張り役を起動していたら（番号が変わった）、前の見張り役はいなくなったものとして、その見張り役につなぐ', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH] });
  const keeperPids = [101, 102];
  const next = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH, {
    status: (socket) => statusOf('ready', keeperPids.shift())(socket),
    pick: ANSWER.send('ready'),
  });
  assert.equal(await restart(ctx), true);
  assert.deepEqual(next.messages, [{ type: 'status' }, RESTART_STOP, { type: 'status' }, { type: 'pick' }]);
  assert.deepEqual(fake.spawned, []);
});

test('restartEngine() は、起動し直してエンジンが動かなければ false を返す。止めたあとに、利用者のエンジンがポートで動いていれば true', async (t) => {
  // [説明, 用意（ctx を受け取る）, 結果]
  const cases = [
    ['見張り役を起動できない', (ctx) => ctx.onSpawn(spawnFails), false],
    ['起動の途中で終わった', (ctx) => ctx.onSpawn(spawned, { pick: ANSWER.lines(line({ state: 'starting' })) }), false],
    ['ほかのものがポートで動いている', (ctx) => ctx.running(AIVISSPEECH, 'other'), false],
    ['利用者のエンジンがポートで動いている', (ctx) => ctx.running(AIVISSPEECH), true],
  ];
  for (const [label, prepare, expected] of cases) {
    const ctx = await setUp(t, { install: [AIVISSPEECH] });
    await prepare(ctx);
    const old = await startFakeKeeper(t, ctx.dataDir, AIVISSPEECH, { status: statusOf('ready', 101) });
    const restarting = h.track(restart(ctx));
    await until(() => orders(old).length === 1, `${label}: stop`);
    await old.close();
    assert.equal(await restarting.promise, expected, label);
  }
});

test('sweepOrphans() は、Mac でなければ何もせずに 0 を返す。入力を送ったときと読み上げの前に待つ上限（ORPHAN_WAIT_MS）は 5 秒', async (t) => {
  const ctx = await setUp(t);
  setPlatform('win32');
  t.after(() => Object.defineProperty(process, 'platform', realPlatform));
  const kill = t.mock.method(process, 'kill', () => true);
  assert.equal(await client.sweepOrphans(ctx.dataDir, client.ORPHAN_WAIT_MS), 0);
  assert.equal(kill.mock.callCount(), 0);
  assert.equal(client.ORPHAN_WAIT_MS, 5000);
});

/** Mac のエンジンの実行ファイルのパス（Mac の形で / でつなぐ。取り残されたエンジンの見分け方は Mac のパスで確かめる） */
const macExecutable = (ctx, engine) => `${ctx.paths(engine).base}/${engine.version}/run`;

/**
 * Mac として動かす（process.platform を Mac にし、Mac のソケットのパスへのつなぎ先を、偽の見張り役の待ち受けに向ける）。
 * テストが終わったら、OS を戻す
 */
function actAsMac(t, ctx) {
  setPlatform('darwin');
  t.after(() => Object.defineProperty(process, 'platform', realPlatform));
  routeSockets(t, macRoutes(ctx.dataDir));
}

/**
 * 取り残されたエンジン（見張り役が強制終了されて、動き続けているもの）の記録を置く（Mac）。
 * process.kill と ps を差し替え、動いているプロセス（alive）と、送ったシグナルを書き留める。SIGTERM を受けたら終わり、onTerm(pid) を呼ぶ
 */
function plantOrphans(t, ctx, records, onTerm = () => {}) {
  const alive = new Set();
  const signalled = [];
  const ps = {};
  for (const [engine, fields] of records) {
    const executable = macExecutable(ctx, engine);
    const record = { engine: engine.name, enginePid: 7000 + engine.port % 100, engineStartedAt: LSTART, executable, state: 'ready', ...fields };
    writeRecord(ctx.paths(engine), record);
    alive.add(record.enginePid);
    ps[record.enginePid] = { status: 0, stdout: `${LSTART} ${executable} --port ${engine.port}\n` };
  }
  const missing = () => {
    throw h.fsError('ESRCH');
  };
  t.mock.method(process, 'kill', (pid, signal) => {
    signalled.push([pid, signal]);
    const answer = h.lookup({ true: () => true }, String(alive.has(pid)), missing);
    h.lookup({ SIGTERM: () => alive.delete(pid) && onTerm(pid) }, signal, () => {})();
    return answer();
  });
  t.mock.method(childProcess, 'spawnSync', (_command, args) => h.lookup(ps, Number(args.at(-1)), { status: 1, stdout: '' }));
  return { alive, signalled, ps };
}

test('sweepOrphans() は、取り残されたエンジン（Mac）を止め、記録を stopped に書き換えて、止めた数を返す', async (t) => {
  const ctx = await setUp(t, { install: [AIVISSPEECH, VOICEVOX] });
  actAsMac(t, ctx);
  const { signalled } = plantOrphans(t, ctx, [[AIVISSPEECH, {}], [VOICEVOX, { idleMinutes: 10 }]]);
  assert.equal(await client.sweepOrphans(ctx.dataDir), 2);
  assert.deepEqual(signalled.filter(([, signal]) => signal === 'SIGTERM').map(([pid]) => pid).sort(), [7001, 7021]);
  const { endedAt, ...rest } = readRecord(ctx.paths(VOICEVOX));
  assert.deepEqual(rest, {
    engine: 'voicevox',
    enginePid: null,
    engineStartedAt: LSTART,
    executable: macExecutable(ctx, VOICEVOX),
    state: 'stopped',
    idleMinutes: 10,
    endReason: '見張り役がいなくなっていたので、取り残されたエンジンを止めた',
  });
  assert.equal(new Date(endedAt).toISOString(), endedAt);
});

test('sweepOrphans() は、取り残されたエンジンでないものは止めない（記録がない、pid がおかしい、動いていない、見張り役がいる、ps が違う）', async (t) => {
  // [説明, 記録の欄, 用意（ctx と plantOrphans() の結果を受け取る）]
  const cases = [
    ['pid が数でない', { enginePid: 'x' }, () => {}],
    ['pid が 0', { enginePid: 0 }, () => {}],
    ['動いていない', {}, (_ctx, orphan) => orphan.alive.clear()],
    ['見張り役がいる', {}, (ctx) => startFakeKeeper(t, ctx.dataDir, VOICEVOX)],
    ['ps が違う（pid が使い回された）', {}, (_ctx, orphan) => {
      orphan.ps[7021] = { status: 0, stdout: `${LSTART} /usr/bin/other\n` };
    }],
  ];
  for (const [label, fields, prepare] of cases) {
    const ctx = await setUp(t);
    actAsMac(t, ctx);
    const orphan = plantOrphans(t, ctx, [[VOICEVOX, fields]]);
    await prepare(ctx, orphan);
    assert.equal(await client.sweepOrphans(ctx.dataDir), 0, label);
    assert.deepEqual(orphan.signalled.filter(([, signal]) => signal === 'SIGTERM'), [], label);
    assert.equal(readRecord(ctx.paths(VOICEVOX)).state, 'ready', `${label}: 記録はそのまま`);
    t.mock.restoreAll();
  }
  const empty = await setUp(t);
  actAsMac(t, empty);
  assert.equal(await client.sweepOrphans(empty.dataDir), 0, '記録がない');
});

test('sweepOrphans() は、止めたエンジンが待つ間に終わらなければ、数えず、記録の pid を残して、次の片付けで止め直す', async (t) => {
  const ctx = await setUp(t);
  actAsMac(t, ctx);
  // SIGTERM を受けても、すぐには終わらないエンジン
  const orphan = plantOrphans(t, ctx, [[VOICEVOX, {}]], (pid) => orphan.alive.add(pid));
  assert.equal(await client.sweepOrphans(ctx.dataDir), 0, 'SessionStart は待たないので、終わったのを確かめられない');
  assert.equal(readRecord(ctx.paths(VOICEVOX)).enginePid, 7021, '記録の pid を残す');
  assert.equal(readRecord(ctx.paths(VOICEVOX)).state, 'ready');
  assert.equal(await client.sweepOrphans(ctx.dataDir, 50), 0, '待つ間に終わらない');
  assert.deepEqual(orphan.signalled.filter(([, signal]) => signal === 'SIGTERM'), [[7021, 'SIGTERM'], [7021, 'SIGTERM']], '止め直す');
  // あとで終わったときは、次の片付けは何もしない（もう動いていないので、止めるものがない）
  orphan.alive.delete(7021);
  assert.equal(await client.sweepOrphans(ctx.dataDir), 0, 'もう終わっていれば、何もしない');
  assert.equal(orphan.signalled.filter(([, signal]) => signal === 'SIGTERM').length, 2, 'SIGTERM を送らない');
});

test('sweepOrphans() は、止めている間に新しい見張り役が記録を書いていれば、その記録を書き換えない', async (t) => {
  const ctx = await setUp(t);
  actAsMac(t, ctx);
  const newer = { engine: 'voicevox', enginePid: 9999, state: 'starting' };
  const orphan = plantOrphans(t, ctx, [[VOICEVOX, {}]], () => writeRecord(ctx.paths(VOICEVOX), newer));
  assert.equal(await client.sweepOrphans(ctx.dataDir, client.ORPHAN_WAIT_MS), 1);
  assert.deepEqual(orphan.signalled.filter(([, signal]) => signal === 'SIGTERM'), [[7021, 'SIGTERM']]);
  assert.deepEqual(readRecord(ctx.paths(VOICEVOX)), { engine: 'voicevox', enginePid: 9999, state: 'starting' });
});

/**
 * 入れ替えの処理の起動のテストの用意: 古い版を入れたことにし（old が null なら表の版）、起動を頼まれたら成功したことにする。
 * 見張り役（engine-keeper.js）を起動したときだけ、偽の見張り役を answers で待ち受けさせる（入れ替えの処理（setup-worker.js）は待ち受けない）
 */
async function setUpReplace(t, { old = VOICEVOX_OLD, answers = {} } = {}) {
  const ctx = await setUp(t, { install: [] });
  const installed = { true: VOICEVOX, false: { ...VOICEVOX, version: old } }[String(old === null)];
  ctx.oldPaths = installEngine(ctx.dataDir, installed);
  const LISTEN = {
    [KEEPER]: (child) => startFakeKeeper(t, ctx.dataDir, VOICEVOX, answers).then((keeper) => (ctx.keepers.voicevox = keeper)),
    [WORKER]: () => {},
  };
  fake.onSpawn = (child) => {
    spawned(child);
    LISTEN[child.args[0]](child);
  };
  return ctx;
}

/** 起動を頼まれたスクリプトと引数 */
const spawnedArgs = () => fake.spawned.map((child) => child.args);
const REPLACE_ARGS = [WORKER, 'voicevox', 'replace'];

test('beginWork() と holdEngine() は、表の版でない古い版が入っていれば、見張り役を起動する前に、入れ替えの処理を切り離して起動し、続けて起動した見張り役の状態を返す（beginWork() は starting、holdEngine() は ready）', async (t) => {
  const env = { PATH: process.env.PATH };
  // [説明, 呼んで、返したものを確かめる, 見張り役に渡すセッション]
  // 見張り役が古い版を起動することは、engine-keeper.test.js の、見張り役の入り口を通すテストで確かめる
  const cases = [
    ['beginWork()', async (ctx, label) => assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, env, 'S1'), 'starting', label), ['S1']],
    [
      'holdEngine()',
      async (ctx, label) => {
        const hold = await client.holdEngine(VOICEVOX, ctx.dataDir, env, 'S1', 1);
        assert.equal(hold?.state, 'ready', label);
        hold.close();
      },
      [],
    ],
  ];
  for (const [label, callAndCheck, session] of cases) {
    const ctx = await setUpReplace(t, { answers: { begin: ANSWER.reply('starting'), hold: ANSWER.send('ready') } });
    await callAndCheck(ctx, label);
    assert.deepEqual(spawnedArgs(), [REPLACE_ARGS, [KEEPER, 'voicevox', ...session]], label);
    assert.deepEqual(fake.spawned[0].options, { cwd: ctx.dataDir, detached: true, stdio: 'ignore', windowsHide: true, env }, label);
  }
});

test('beginWork() と holdEngine() は、見張り役がもう動いていても、state.json の版が表の版でなければ、入れ替えの処理を起動する', async (t) => {
  // [説明, 呼び方]
  const cases = [
    ['beginWork()', (ctx) => client.beginWork(VOICEVOX, ctx.dataDir, {}, 'S1')],
    ['holdEngine()', (ctx) => client.holdEngine(VOICEVOX, ctx.dataDir, {}, 'S1', 1).then((hold) => hold.close())],
  ];
  for (const [label, call] of cases) {
    const ctx = await setUpReplace(t);
    await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { begin: ANSWER.reply('ready'), hold: ANSWER.send('ready') });
    await call(ctx);
    assert.deepEqual(spawnedArgs(), [REPLACE_ARGS], label);
  }
});

test('beginWork() と holdEngine() は、表の版が入っていれば、見張り役を起動する前も、もう動いているときも、入れ替えの処理を起動しない', async (t) => {
  const answers = { begin: ANSWER.reply('ready'), hold: ANSWER.send('ready') };
  const before = await setUpReplace(t, { old: null, answers });
  await client.beginWork(VOICEVOX, before.dataDir, {}, 'S1');
  assert.deepEqual(spawnedArgs(), [[KEEPER, 'voicevox', 'S1']], '起動する前');
  const running = await setUpReplace(t, { old: null });
  await startFakeKeeper(t, running.dataDir, VOICEVOX, answers);
  await client.beginWork(VOICEVOX, running.dataDir, {}, 'S1');
  (await client.holdEngine(VOICEVOX, running.dataDir, {}, 'S1', 1)).close();
  assert.deepEqual(spawnedArgs(), [], 'もう動いている');
});

test('beginWork() と holdEngine() は、表の版より新しい版か、比べられない版が入っていれば、見張り役を起動する前も、もう動いているときも、入れ替えの処理を起動しない（古いプラグインのタブが、新しい版を古い版に戻さない。issue #58）', async (t) => {
  const answers = { begin: ANSWER.reply('ready'), hold: ANSWER.send('ready') };
  // [説明, 入っている版]
  const cases = [
    ['表の版より新しい版', h.newerVersion(VOICEVOX.version)],
    ['比べられない版', h.unparsableVersion(VOICEVOX.version)],
  ];
  for (const [label, version] of cases) {
    const before = await setUpReplace(t, { old: version, answers });
    await client.beginWork(VOICEVOX, before.dataDir, {}, 'S1');
    assert.deepEqual(spawnedArgs(), [[KEEPER, 'voicevox', 'S1']], `${label}: 起動する前（見張り役だけを起動する）`);
    const running = await setUpReplace(t, { old: version });
    await startFakeKeeper(t, running.dataDir, VOICEVOX, answers);
    await client.beginWork(VOICEVOX, running.dataDir, {}, 'S1');
    (await client.holdEngine(VOICEVOX, running.dataDir, {}, 'S1', 1)).close();
    assert.deepEqual(spawnedArgs(), [], `${label}: もう動いている`);
  }
});

test('見張り役がもう動いているとき、入れ替えの処理がもう動いている、やり直す時刻の前、URL を変えている、確かめ終えていないときは、入れ替えの処理を起動しない', async (t) => {
  const failed = (finishedAt) => JSON.stringify({ version: VOICEVOX.version, status: 'failed', failures: 2, finishedAt });
  // [説明, 用意（ctx を受け取る）, 環境変数, 入れ替えの処理を起動するか]
  const cases = [
    ['入れ替えの処理がもう動いている', (ctx) => fs.writeFileSync(ctx.oldPaths.replaceLock, `${process.pid}`), {}, 0],
    ['やり直す時刻の前（2 回続けて失敗した 1 時間のうち）', (ctx) => fs.writeFileSync(ctx.oldPaths.replaceState, failed(new Date().toISOString())), {}, 0],
    ['やり直す時刻を過ぎた', (ctx) => fs.writeFileSync(ctx.oldPaths.replaceState, failed(new Date(Date.now() - 2 * 3600 * 1000).toISOString())), {}, 1],
    ['URL を変えている', () => {}, { VOICE_REPLY_VOICEVOX_URL: 'http://127.0.0.1:50099' }, 0],
    ['state.json が、確かめ終えたことを示さない', (ctx) => fs.writeFileSync(ctx.oldPaths.state, JSON.stringify({ status: 'installing', version: VOICEVOX_OLD })), {}, 0],
  ];
  for (const [label, prepare, env, spawns] of cases) {
    const ctx = await setUpReplace(t);
    prepare(ctx);
    await startFakeKeeper(t, ctx.dataDir, VOICEVOX, { begin: ANSWER.reply('ready') });
    await client.beginWork(VOICEVOX, ctx.dataDir, env, 'S1');
    assert.equal(fake.spawned.length, spawns, label);
  }
});

test('利用者が起動したエンジンがポートで動いているとき、URL を変えているときは、古い版が入っていても比べず、入れ替えの処理も見張り役も起動しない', async (t) => {
  // [説明, 用意（ctx を受け取る）, 環境変数]
  const cases = [
    ['利用者が起動したエンジン', (ctx) => ctx.running(VOICEVOX), {}],
    ['URL を変えている', async () => {}, { VOICE_REPLY_VOICEVOX_URL: 'http://127.0.0.1:50099' }],
  ];
  for (const [label, prepare, env] of cases) {
    const ctx = await setUpReplace(t);
    await prepare(ctx);
    assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, env, 'S1'), null, label);
    assert.equal(await client.holdEngine(VOICEVOX, ctx.dataDir, env, 'S1', 1), null, label);
    assert.deepEqual(spawnedArgs(), [], label);
  }
});

test('入れ替えの処理を起動できなくても、見張り役は起動する', async (t) => {
  const ctx = await setUpReplace(t, { answers: { begin: ANSWER.reply('starting') } });
  const BEHAVIOR = {
    [WORKER]: spawnFails,
    [KEEPER]: (child) => {
      spawned(child);
      startFakeKeeper(t, ctx.dataDir, VOICEVOX, { begin: ANSWER.reply('starting') });
    },
  };
  fake.onSpawn = (child) => BEHAVIOR[child.args[0]](child);
  assert.equal(await client.beginWork(VOICEVOX, ctx.dataDir, {}, 'S1'), 'starting');
  assert.deepEqual(spawnedArgs(), [REPLACE_ARGS, [KEEPER, 'voicevox', 'S1']]);
});
