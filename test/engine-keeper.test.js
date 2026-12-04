/**
 * 見張り役の入り口（scripts/engine-keeper.js）を実際に起動するテスト: 動かせないときは何もせずに終わり、思いがけない失敗では
 * エンジンを止めてから終わる
 *   node --test test/*.test.js
 *
 * エンジンは入れていないことにするので、エンジンを起動することはない（見張り方は keeper.test.js で確かめる）。
 * 思いがけない失敗は、test/fixtures/keeper-fails.js で起こす。読み上げが動かない OS は test/fixtures/platform.js で決める。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runScript } = require('./fixtures/run-hook');
const { makeDataDir } = require('./fixtures/keeper-env');

const ENGINE_KEEPER = path.join(__dirname, '..', 'scripts', 'engine-keeper.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const KEEPER_FAILS = path.join(__dirname, 'fixtures', 'keeper-fails.js');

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
