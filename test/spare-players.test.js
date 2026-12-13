/**
 * 試し聞きで使い回す再生のプロセス（scripts/lib/spare-players.js）のテスト: 1 つだけ起動して使い回す、終わっていたら起動し直す、閉じたあと、
 * m4a を鳴らせるか、対応していない OS、初期の作り方
 *   npm test
 *
 * 再生のプロセスは、このテストの偽物（作った順の番号と、閉じた回数）にする。初期の作り方と、本物の鳴らし方（lib/wav-player.js）との組み合わせは、
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込んで確かめるので、本物の再生のプロセスは起動しない。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const osascript = require('./fixtures/fake-osascript');
// spawn を差し替えたあとに読み込む（lib/wav-player.js は読み込んだ時点で spawn を受け取る）
const { SparePlayers } = require('../scripts/lib/spare-players');
const { createWavPlayer } = require('../scripts/lib/wav-player');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** 子プロセスの標準出力が、読む側に届くまで待つ（イベントループを 1 回まわす） */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 偽の再生のプロセスを作る。made に、作った順に入る（usable を false にすると、終わったプロセスになる。close() でも終わる） */
function fakeCreate() {
  const made = [];
  const create = () => {
    const player = { id: made.length + 1, closes: 0, usable: true };
    player.close = () => {
      player.closes += 1;
      player.usable = false;
    };
    made.push(player);
    return player;
  };
  return { made, create };
}

test('fill() は再生のプロセスを 1 つだけ起動する。作っただけでは起動せず、鳴らせるプロセスがあれば、もう起動しない', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  assert.equal(made.length, 0, '作っただけでは起動しない');
  spares.fill();
  spares.fill();
  assert.equal(made.length, 1);
});

test('take() は、いつも同じプロセスを渡す（まだなければ、起動してから）。giveBack() で返したあとも、終わらせずに使い回す', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  for (const turn of ['1 回目（fill() の前）', '2 回目', '3 回目']) {
    const player = spares.take();
    assert.equal(player.id, 1, turn);
    spares.giveBack(player);
  }
  assert.deepEqual(made.map(({ id, closes }) => [id, closes]), [[1, 0]], '1 つだけ起動し、閉じない');
});

test('プロセスが終わっていたら（起動に失敗した、固まって強制終了した）、fill() と take() と giveBack() のどれでも、起動し直す', () => {
  // [説明, 起動し直すもの]
  const cases = [
    ['fill()', (spares) => spares.fill()],
    ['take()', (spares) => spares.take()],
    ['giveBack()', (spares) => spares.giveBack()],
  ];
  for (const [label, restart] of cases) {
    const { made, create } = fakeCreate();
    const spares = new SparePlayers(create);
    spares.take().usable = false;
    assert.equal(made.length, 1, `${label}: 終わっても、すぐには起動しない`);
    restart(spares);
    assert.equal(made.length, 2, `${label}: 起動し直す`);
    assert.equal(spares.take().id, 2, `${label}: そのあとは、起動し直したものを使い回す`);
    assert.equal(made.length, 2, `${label}: もう起動しない`);
  }
});

test('本物の鳴らし方（createWavPlayer()）と組み合わせると、fatal が届いたら、プロセスが終わるのを待たずに、次の take() か giveBack() で起動し直す。ふつうの failed では起動し直さない', async (t) => {
  t.after(() => {
    fake.onSpawn = () => {};
  });
  const responses = {
    'fatal.wav': (child) => osascript.writeLines(child, 'started', 'fatal waveOutReset 5'),
    'failed.wav': osascript.FAIL,
    'next.wav': osascript.PLAY,
  };
  fake.onSpawn = (child) => osascript.runOsascript(child, { onFile: (file) => responses[file] });
  // [説明, 先に鳴らす WAV, 鳴らしたあとにすること, そのときまでに起動した数, 次の take() までに起動した数]
  const cases = [
    ['fatal のあとの take()', 'fatal.wav', () => {}, 1, 2],
    ['fatal のあとの giveBack()', 'fatal.wav', (spares) => spares.giveBack(), 2, 2],
    ['failed のあとの take()', 'failed.wav', () => {}, 1, 1],
    ['failed のあとの giveBack()', 'failed.wav', (spares) => spares.giveBack(), 1, 1],
  ];
  for (const [label, file, after, spawnedAfter, spawnedByNext] of cases) {
    fake.spawned.length = 0;
    const spares = new SparePlayers(() => createWavPlayer('win32'));
    const first = h.track(spares.take().play(file));
    await h.waitFor(() => first.settled, 5000, `${label}: 1 つ目の WAV の play() が終わる`);
    assert.equal(first.value.played, false, label);
    after(spares);
    assert.equal(fake.spawned.length, spawnedAfter, label);
    const next = spares.take();
    assert.deepEqual([fake.spawned.length, fake.spawned[0].exitCode], [spawnedByNext, null], `${label}: 1 つ目のプロセスは、まだ終わっていない`);
    assert.deepEqual(await next.play('next.wav'), { played: true, started: true }, `${label}: 次の WAV は鳴る`);
    spares.close();
  }
});

test('本物の鳴らし方と組み合わせると、m4a を鳴らせるかの答えが 5 秒届かず、固まったプロセスを強制終了したら、次の take() で起動し直し、次の音声は鳴る', async (t) => {
  t.after(() => {
    fake.onSpawn = () => {};
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fake.spawned.length = 0;
  fake.onSpawn = (child) => osascript.runOsascript(child, { onM4a: osascript.SILENT });
  const spares = new SparePlayers(() => createWavPlayer('win32'));
  spares.fill();
  const asked = h.track(spares.canPlayM4a());
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual([asked.settled, asked.value], [true, false], '鳴らせないものとして扱う');
  assert.deepEqual(fake.spawned.map((child) => child.kills), [['SIGKILL']], '強制終了しても、すぐには起動しない');
  const next = spares.take();
  assert.equal(fake.spawned.length, 2, '起動し直す');
  assert.deepEqual(await next.play('next.wav'), { played: true, started: true });
  spares.close();
});

test('close() は、プロセスを終わらせる（受け取ったままの声があっても）。このあとは起動せず、take() は終わらせたものを渡す。起動する前に close() したら、take() は null', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  const taken = spares.take();
  spares.close();
  assert.equal(taken.closes, 1);
  spares.giveBack(taken);
  spares.fill();
  assert.equal(spares.take(), taken, '終わらせたもの（play() は、鳴らさずに終わる）');
  assert.equal(made.length, 1, '起動しない');

  const unused = fakeCreate();
  const neverFilled = new SparePlayers(unused.create);
  neverFilled.close();
  assert.equal(neverFilled.take(), null);
  assert.equal(unused.made.length, 0, '起動する前に閉じた');
});

test('canPlayM4a() は、起動しておいたプロセスの答えをそのまま返す。対応していない OS（プロセスがない）では false', async () => {
  // [説明, 作り方, canPlayM4a() の結果]
  const cases = [
    ['鳴らせる', () => ({ usable: true, canPlayM4a: async () => true }), true],
    ['鳴らせない', () => ({ usable: true, canPlayM4a: async () => false }), false],
    ['対応していない OS', () => null, false],
  ];
  for (const [label, create, expected] of cases) {
    const spares = new SparePlayers(create);
    spares.fill();
    assert.equal(await spares.canPlayM4a(), expected, label);
  }
});

test('対応していない OS（作り方が null を返す）では、渡すものも null で、close() は何もしない', () => {
  const spares = new SparePlayers(() => null);
  spares.fill();
  assert.equal(spares.take(), null);
  spares.close();
  assert.equal(spares.take(), null);
});

test('初期の作り方は、その OS の再生のプロセス（createWavPlayer()）。ほかの OS では null', async (t) => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', realPlatform));
  // [OS, 起動するコマンド]
  const cases = [
    ['darwin', 'osascript'],
    ['win32', WIN_POWERSHELL],
  ];
  for (const [platform, command] of cases) {
    Object.defineProperty(process, 'platform', { value: platform });
    fake.spawned.length = 0;
    const spares = new SparePlayers();
    spares.fill();
    assert.deepEqual(fake.spawned.map((child) => child.command), [command], platform);
    const [child] = fake.spawned;
    const ended = once(child, 'input-end');
    spares.close();
    // 標準入力を閉じる（再生のプロセスは、閉じられたら終わる）
    await ended;
    // 終わったことにして、ready を待つタイマーを止める
    child.finish(0, null);
  }
  Object.defineProperty(process, 'platform', { value: 'linux' });
  const spares = new SparePlayers();
  spares.fill();
  assert.equal(spares.take(), null, 'linux');
});
