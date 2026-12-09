/**
 * 見張り役の入り口（scripts/engine-keeper.js）を実際に起動するテスト: 動かせないときは何もせずに終わり、思いがけない失敗では
 * エンジンを止めてから終わる。起動するエンジンの版（入れ替え終わるまでは古い版）
 *   node --test test/*.test.js
 *
 * エンジンは入れていないことにするので、エンジンを起動することはない（見張り方は keeper.test.js で確かめる）。
 * 思いがけない失敗は、test/fixtures/keeper-fails.js で起こす。読み上げが動かない OS は test/fixtures/platform.js で決める。
 * 見張り役に渡したエンジンの版と、run() に渡した引数は、test/fixtures/keeper-args.js で書き留める（見張らずに終わる）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runScript } = require('./fixtures/run-hook');
const { makeDataDir, installEngine } = require('./fixtures/keeper-env');
const h = require('./helpers');
const { ENGINES } = require('../scripts/engines/catalog');

const ENGINE_KEEPER = path.join(__dirname, '..', 'scripts', 'engine-keeper.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const KEEPER_FAILS = path.join(__dirname, 'fixtures', 'keeper-fails.js');
const KEEPER_ARGS = path.join(__dirname, 'fixtures', 'keeper-args.js');
const [, VOICEVOX] = ENGINES;

test('データフォルダがないとき、表にないエンジンのとき、エンジンを入れられない OS、エンジンが入っていないときは、何もせずに終了コード 0 で終わる', async (t) => {
  // [説明, 引数, 足す環境変数, 一緒に読み込む道具]
  const cases = [
    ['データフォルダがない', ['voicevox', 'S1'], { CLAUDE_PLUGIN_DATA: '' }, []],
    ['表にないエンジン', ['unknown', 'S1'], {}, []],
    ['エンジンを入れられない OS', ['voicevox', 'S1'], { FAKE_PLATFORM: 'linux' }, [PLATFORM]],
    ['エンジンが入っていない', ['voicevox', 'S1'], {}, []],
    ['エンジンが入っていない（セッションなし）', ['voicevox'], {}, []],
  ];
  for (const [label, args, env, requires] of cases) {
    const dataDir = makeDataDir(t);
    const result = await runScript(ENGINE_KEEPER, { args, env: { CLAUDE_PLUGIN_DATA: dataDir, ...env }, requires });
    assert.deepEqual(result, { status: 0, stdout: '', stderr: '' }, label);
    assert.deepEqual(fs.readdirSync(dataDir), [], `${label}: 何も作らない`);
  }
});

test('見張っている途中の思いがけない失敗（例外、reject）では、エンジンを止めてから（abort()）終了コード 1 で終わる。run() の失敗では終了コード 0', async (t) => {
  // [失敗のしかた, 終了コード, abort() を呼んだか]
  const cases = [
    ['exception', 1, true],
    ['rejection', 1, true],
    ['reject', 0, false],
  ];
  for (const [failure, status, aborted] of cases) {
    const dataDir = makeDataDir(t);
    const abortedFile = path.join(dataDir, 'aborted');
    const env = { CLAUDE_PLUGIN_DATA: dataDir, FAKE_KEEPER_FAILURE: failure, FAKE_KEEPER_ABORTED: abortedFile };
    const result = await runScript(ENGINE_KEEPER, { args: ['voicevox', 'S1'], env, requires: [KEEPER_FAILS] });
    assert.deepEqual([result.status, result.stdout, result.stderr], [status, '', ''], failure);
    assert.equal(fs.existsSync(abortedFile), aborted, `${failure}: abort()`);
  }
});

test('見張り役には、表の版が入っていれば表の版を、プラグインの更新で表の版が上がり、入れ替え終わるまでは、入っている古い版を渡す。表の版より新しい版か、比べられない版が入っていれば（古いプラグインのタブ。issue #58）、入っている版を渡す', async (t) => {
  // [説明, 入れたことにする版]
  const cases = [
    ['表の版', VOICEVOX.version],
    ['古い版', h.olderVersion(VOICEVOX.version)],
    ['表の版より新しい版', h.newerVersion(VOICEVOX.version)],
    ['比べられない版', h.unparsableVersion(VOICEVOX.version)],
  ];
  for (const [label, version] of cases) {
    const dataDir = makeDataDir(t);
    const paths = installEngine(dataDir, { ...VOICEVOX, version });
    const argsFile = path.join(dataDir, 'keeper-args.json');
    const result = await runScript(ENGINE_KEEPER, { args: ['voicevox'], env: { CLAUDE_PLUGIN_DATA: dataDir, FAKE_KEEPER_ARGS: argsFile }, requires: [KEEPER_ARGS] });
    assert.deepEqual(result, { status: 0, stdout: '', stderr: '' }, label);
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, 'utf8')), { version, executable: paths.executable, run: ['', { forPicker: false }] }, label);
  }
});

test('見張り役の run() には、2 つ目の引数がセッションならそのセッションを、--for-picker なら、セッションなしで、声を選ぶ画面から起動したこと（forPicker）を渡す', async (t) => {
  // [説明, 引数, run() に渡す引数]
  const cases = [
    ['セッションなし', ['voicevox'], ['', { forPicker: false }]],
    ['セッションあり', ['voicevox', 'S1'], ['S1', { forPicker: false }]],
    ['声を選ぶ画面から', ['voicevox', '--for-picker'], ['', { forPicker: true }]],
  ];
  for (const [label, args, expected] of cases) {
    const dataDir = makeDataDir(t);
    installEngine(dataDir, VOICEVOX);
    const argsFile = path.join(dataDir, 'keeper-args.json');
    const result = await runScript(ENGINE_KEEPER, { args, env: { CLAUDE_PLUGIN_DATA: dataDir, FAKE_KEEPER_ARGS: argsFile }, requires: [KEEPER_ARGS] });
    assert.deepEqual(result, { status: 0, stdout: '', stderr: '' }, label);
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, 'utf8')).run, expected, label);
  }
});
