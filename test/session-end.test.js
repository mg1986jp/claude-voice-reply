/**
 * SessionEnd フック（scripts/session-end.js）を実際に起動するテスト: セッションが終わったことを、すべての見張り役に end で知らせる
 *   node --test test/*.test.js
 *
 * 見張り役は、偽の見張り役（test/fixtures/keeper-env.js）を、本物と同じ場所（データフォルダはテストごとの一時フォルダ）で待ち受けさせる。
 * 思いがけない例外は、test/fixtures/keeper-client-rejects.js で起こす。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runScript } = require('./fixtures/run-hook');
const { makeDataDir, startFakeKeeper } = require('./fixtures/keeper-env');
const { ENGINES } = require('../scripts/engines/catalog');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
const SESSION_END = path.join(__dirname, '..', 'scripts', 'session-end.js');
const REJECTS = path.join(__dirname, 'fixtures', 'keeper-client-rejects.js');

/** データフォルダと、2 つのエンジンの偽の見張り役を用意する */
async function setUp(t) {
  const dataDir = makeDataDir(t);
  return { dataDir, aivis: await startFakeKeeper(t, dataDir, AIVISSPEECH), voicevox: await startFakeKeeper(t, dataDir, VOICEVOX) };
}

const runSessionEnd = (dataDir, input, requires = []) => runScript(SESSION_END, { env: { CLAUDE_PLUGIN_DATA: dataDir }, input, requires });

const endInput = (session) => JSON.stringify({ hook_event_name: 'SessionEnd', session_id: session, reason: 'prompt_input_exit' });

test('すべての見張り役に、そのセッションの作業が終わったと知らせる（end）。何も出力せず、終了コード 0 で終わる', async (t) => {
  const ctx = await setUp(t);
  const result = await runSessionEnd(ctx.dataDir, endInput('S1'));
  assert.deepEqual(result, { status: 0, stdout: '', stderr: '' });
  assert.deepEqual(ctx.aivis.messages, [{ type: 'end', session: 'S1' }]);
  assert.deepEqual(ctx.voicevox.messages, [{ type: 'end', session: 'S1' }]);
});

test('フックの入力が読めないとき、セッションが文字でないときは、セッションを空の文字として送る', async (t) => {
  for (const input of ['{', 'null', JSON.stringify({ session_id: 3 })]) {
    const ctx = await setUp(t);
    assert.equal((await runSessionEnd(ctx.dataDir, input)).status, 0, input);
    assert.deepEqual(ctx.voicevox.messages, [{ type: 'end', session: '' }], input);
  }
});

test('データフォルダがないときは、何も送らない', async (t) => {
  const ctx = await setUp(t);
  assert.deepEqual(await runSessionEnd('', endInput('S1')), { status: 0, stdout: '', stderr: '' });
  assert.deepEqual([...ctx.aivis.messages, ...ctx.voicevox.messages], []);
});

test('思いがけない例外が起きても、何も出さずに終了コード 0 で終わる（セッションの終わりを止めない）', async (t) => {
  const ctx = await setUp(t);
  assert.deepEqual(await runSessionEnd(ctx.dataDir, endInput('S1'), [REJECTS]), { status: 0, stdout: '', stderr: '' });
});
