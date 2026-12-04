/**
 * 起動したエンジン（scripts/engines/launched-engine.js）のテスト: 起動のしかた、終わったときの様子、止め方
 *   node --test test/*.test.js
 *
 * エンジンは、child_process.spawn を偽物（test/fixtures/fake-spawn.js）にして、起動したことにする（本物のエンジンは起動しない）。
 * 止めてから終わるのを待つ上限（15 秒）は、t.mock.timers で進める。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { LaunchedEngine, STOP_TIMEOUT_MS } = require('../scripts/engines/launched-engine');

const [, VOICEVOX] = ENGINES;

/** SIGTERM では終わらず、SIGKILL で終わる偽のエンジン（止めても終わらないエンジン） */
const ignoreTerm = (child) => {
  child.kill = (signal = 'SIGTERM') => {
    child.kills.push(signal);
    h.lookup({ SIGKILL: () => child.finish(null, 'SIGKILL') }, signal, () => {})();
    return true;
  };
};

/** エンジンの置き場所を作り、偽のエンジンを起動する。behavior は、起動した偽の子プロセスの動き */
function launch(t, behavior = () => {}) {
  const paths = enginePaths(h.makeWorkDir(t), VOICEVOX);
  fs.mkdirSync(paths.install, { recursive: true });
  fake.spawned.length = 0;
  fake.onSpawn = behavior;
  return { paths, launched: new LaunchedEngine(VOICEVOX, paths), child: () => fake.spawned[0] };
}

test('エンジンを、エンジンのフォルダで、表の引数で起動し、標準出力は捨て、標準エラー出力だけを engine.log に書く（起動のたびに作り直す）', (t) => {
  const paths = enginePaths(h.makeWorkDir(t), VOICEVOX);
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.log, '前の起動のログ');
  fake.spawned.length = 0;
  fake.onSpawn = (child) => {
    child.pid = 4321;
  };
  const launched = new LaunchedEngine(VOICEVOX, paths);
  const [child] = fake.spawned;
  assert.equal(child.command, paths.executable);
  assert.deepEqual(child.args, ['--port', '50021']);
  assert.equal(child.options.cwd, paths.install);
  assert.equal(child.options.windowsHide, true);
  assert.deepEqual(child.options.stdio.slice(0, 2), ['ignore', 'ignore']);
  assert.equal(typeof child.options.stdio[2], 'number', '標準エラー出力は、engine.log のファイル');
  assert.equal(fs.readFileSync(paths.log, 'utf8'), '', '前のログは消す');
  assert.equal(launched.pid, 4321);
  assert.equal(launched.ended, null, '動いている間は null');
});

test('エンジンが自分で終わったら、終わったときの様子（終了コードかシグナル）を返し、止めていないこと（stopRequested が false）を出す', async (t) => {
  // [終わり方, 終了コード, シグナル, 終わった理由]
  const cases = [
    ['終了コード', 3, null, '起動の途中で終わった（終了コード 3）'],
    ['シグナル', null, 'SIGSEGV', '起動の途中で終わった（SIGSEGV）'],
  ];
  for (const [label, code, signal, ended] of cases) {
    const { launched, child } = launch(t);
    child().finish(code, signal);
    assert.deepEqual(await launched.exited, { error: null, code, signal, stopRequested: false, forced: false }, label);
    assert.equal(launched.ended, ended, label);
  }
});

test('起動できなかったら（error）、その失敗を返す。pid は undefined', async (t) => {
  const { launched, child } = launch(t);
  const error = new Error('spawn ENOENT: injected by test');
  child().emit('error', error);
  assert.deepEqual(await launched.exited, { error, code: null, signal: null, stopRequested: false, forced: false });
  assert.equal(launched.ended, '起動できなかった（spawn ENOENT: injected by test）');
  assert.equal(launched.pid, undefined);
});

test('stop() は、エンジンに終わるように頼み（kill()）、終わるのを待つ。終わったときの様子は、止めたこと（stopRequested）を出す', async (t) => {
  const { launched, child } = launch(t);
  await launched.stop();
  assert.deepEqual(child().kills, ['SIGTERM']);
  assert.deepEqual(await launched.exited, { error: null, code: null, signal: 'SIGTERM', stopRequested: true, forced: false });
  await launched.stop();
  assert.deepEqual(child().kills, ['SIGTERM'], '終わったあとの stop() は何もしない');
});

test('stop() で、15 秒たっても終わらなければ、強制的に終わらせる（forced が true）', async (t) => {
  const { launched, child } = launch(t, ignoreTerm);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stopping = h.track(launched.stop());
  t.mock.timers.tick(STOP_TIMEOUT_MS - 1);
  await h.sleep(0);
  assert.equal(stopping.settled, false, '15 秒までは待つ');
  assert.deepEqual(child().kills, ['SIGTERM']);
  t.mock.timers.tick(1);
  await stopping.promise;
  assert.deepEqual(child().kills, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(await launched.exited, { error: null, code: null, signal: 'SIGKILL', stopRequested: true, forced: true });
});

test('killNow() は、終わるのを待たずにすぐ止める（見張り役が落ちる直前に使う）。終わったあとは何もしない', async (t) => {
  const { launched, child } = launch(t, ignoreTerm);
  launched.killNow();
  assert.deepEqual(child().kills, ['SIGTERM']);
  assert.equal(launched.ended, null, '終わるのを待たない');
  child().finish(null, 'SIGTERM');
  assert.deepEqual(await launched.exited, { error: null, code: null, signal: 'SIGTERM', stopRequested: true, forced: false });
  launched.killNow();
  assert.deepEqual(child().kills, ['SIGTERM'], '終わったあとは送らない');
});
