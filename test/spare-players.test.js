/**
 * 再生のプロセスの控え（scripts/lib/spare-players.js）のテスト: 控えの数、渡す順、代わりの起動、閉じたあと、対応していない OS、
 * 初期の作り方（Mac では音の装置を 60 秒つかむ。Windows ではつかまない）
 *   node --test test/*.test.js
 *
 * 控えは、このテストの偽物（作った順の番号と、閉じたか）にする。初期の作り方は、child_process.spawn を偽物（test/fixtures/fake-spawn.js）に
 * 差し替えてから読み込んで確かめるので、本物の再生のプロセスは起動しない。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fake = require('./fixtures/fake-spawn').install();
// spawn を差し替えたあとに読み込む（lib/wav-player.js は読み込んだ時点で spawn を受け取る）
const { SparePlayers } = require('../scripts/lib/spare-players');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** 偽の控えを作る。made に、作った順に入る（usable を false にすると、終わった控えになる） */
function fakeCreate() {
  const made = [];
  const create = () => {
    const player = { id: made.length + 1, closed: false, usable: true };
    player.close = () => {
      player.closed = true;
    };
    made.push(player);
    return player;
  };
  return { made, create };
}

test('fill() は控えを 2 つ起動し、2 つあれば起動しない', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  assert.equal(made.length, 0, '作っただけでは起動しない');
  spares.fill();
  spares.fill();
  assert.deepEqual(made.map(({ id }) => id), [1, 2]);
});

test('take() は一番先に起動した控えを渡し、代わりを起動する。控えがなければ、その場で起動して渡し、そのあと控えを 2 つにする', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  assert.equal(spares.take().id, 1, '控えがないので、その場で起動したもの');
  assert.equal(made.length, 3, 'その場の 1 つと、控えの 2 つ');
  assert.equal(spares.take().id, 2, '一番先に起動した控え');
  assert.equal(spares.take().id, 3);
  assert.equal(made.length, 5, '渡すたびに代わりを起動する');
  assert.equal(made.some(({ closed }) => closed), false, '渡したものも、控えも、閉じない');
});

test('take() は、終わった控え（起動に失敗した、ready を待ちきれずに止めた）を閉じて捨て、使える控えを渡す。使える控えがなければ、その場で起動して渡す', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  spares.fill();
  made[0].usable = false;
  assert.equal(spares.take().id, 2, '終わった 1 つ目を飛ばす');
  assert.deepEqual(made.map(({ id, closed }) => [id, closed]), [[1, true], [2, false], [3, false], [4, false]], '終わった控えは閉じ、代わりを 2 つにする');
  made[2].usable = false;
  made[3].usable = false;
  assert.equal(spares.take().id, 5, '使える控えがないので、その場で起動したもの');
  assert.deepEqual(made.slice(2).map(({ id, closed }) => [id, closed]), [[3, true], [4, true], [5, false], [6, false], [7, false]]);
});

test('close() は控えを全部閉じる（渡したものは、受け取った側が閉じる）。そのあとは控えを起動せず、take() はその場で起動して渡す', () => {
  const { made, create } = fakeCreate();
  const spares = new SparePlayers(create);
  const taken = spares.take();
  spares.close();
  assert.deepEqual(made.map(({ id, closed }) => [id, closed]), [[1, false], [2, true], [3, true]]);
  spares.fill();
  assert.equal(made.length, 3, 'fill() は何もしない');
  assert.equal(spares.take().id, 4, 'その場で起動したもの');
  assert.equal(made.length, 4, '代わりは起動しない');
  assert.equal(taken.closed, false);
});

test('対応していない OS（作り方が null を返す）では、控えも渡すものも null で、close() は何もしない', () => {
  const spares = new SparePlayers(() => null);
  spares.fill();
  assert.equal(spares.take(), null);
  spares.close();
  assert.equal(spares.take(), null);
});

test('初期の作り方: Mac では、起動してから 60 秒、音の装置をつかむ再生のプロセス。Windows では、つかまない再生のプロセス。ほかの OS では null', async (t) => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', realPlatform));
  // [OS, 起動するコマンド, 音の装置をつかむ時間（60000）を、再生のスクリプトに渡すか]
  const cases = [
    ['darwin', 'osascript', true],
    ['win32', WIN_POWERSHELL, false],
  ];
  for (const [platform, command, holds] of cases) {
    Object.defineProperty(process, 'platform', { value: platform });
    fake.spawned.length = 0;
    const spares = new SparePlayers();
    spares.fill();
    assert.deepEqual(fake.spawned.map((child) => [child.command, child.args.includes('60000')]), [[command, holds], [command, holds]], platform);
    const ended = fake.spawned.map((child) => once(child, 'input-end'));
    spares.close();
    // 標準入力を閉じる（再生のプロセスは、閉じられたら終わる）
    await Promise.all(ended);
    // 終わったことにして、ready を待つタイマーを止める
    for (const child of fake.spawned) child.finish(0, null);
  }
  Object.defineProperty(process, 'platform', { value: 'linux' });
  const spares = new SparePlayers();
  spares.fill();
  assert.equal(spares.take(), null, 'linux');
});
