/**
 * UserPromptSubmit フック（scripts/work-start.js）を実際に起動するテスト: 使う声のエンジンの見張り役に作業の始まりを知らせ、
 * ほかの見張り役に、このセッションはもう使わないと知らせる
 *   node --test test/*.test.js
 *
 * 見張り役は、偽の見張り役（test/fixtures/keeper-env.js）を、本物と同じ場所（データフォルダはテストごとの一時フォルダ）で待ち受けさせる。
 * エンジンは入れていないことにするので、見張り役を起動することはない（見張り役の起動は keeper-client.test.js で確かめる）。
 * OS は、テストを流している OS（偽の見張り役と同じ場所で待ち受けるため）。読み上げが動かない OS は test/fixtures/platform.js で決める。
 * 思いがけない例外は、test/fixtures/keeper-client-rejects.js で起こす。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runScript } = require('./fixtures/run-hook');
const { makeDataDir, startFakeKeeper, ANSWER } = require('./fixtures/keeper-env');
const { ENGINES } = require('../scripts/engines/catalog');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
const WORK_START = path.join(__dirname, '..', 'scripts', 'work-start.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const REJECTS = path.join(__dirname, 'fixtures', 'keeper-client-rejects.js');

/** 選んだ声（current-voice.json の中身） */
const VOICES = {
  voicevox: { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 1, speakerName: 'ずんだもん', styleName: 'あまあま' },
  aivisspeech: { engine: 'aivisspeech', speakerUuid: 'mao-uuid', styleId: 888753760, speakerName: 'まお', styleName: 'ノーマル' },
  os: { engine: 'os', osVoice: 'Kyoko' },
};

/** データフォルダと、2 つのエンジンの偽の見張り役を用意する。saved は選んだ声（null なら current-voice.json を書かない） */
async function setUp(t, saved = VOICES.voicevox) {
  const dataDir = makeDataDir(t);
  const writeVoice = { true: () => fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(saved)), false: () => {} };
  writeVoice[String(saved !== null)]();
  const aivis = await startFakeKeeper(t, dataDir, AIVISSPEECH);
  const voicevox = await startFakeKeeper(t, dataDir, VOICEVOX, { begin: ANSWER.reply('starting') });
  return { dataDir, aivis, voicevox };
}

/** フックを起動する。input はフックの入力（文字列）。env は足す環境変数 */
const runWorkStart = (dataDir, input, env = {}, requires = []) =>
  runScript(WORK_START, { env: { CLAUDE_PLUGIN_DATA: dataDir, ...env }, input, requires });

const promptInput = (session) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'こんにちは' });

/** 届いた命令から、begin に付けた入力の時刻（at）を除く */
const withoutTime = (messages) => messages.map(({ at, ...message }) => message);

/** begin に、入力を送った時刻（フックを起動してから、終わるまでの間の時刻）が付いているか確かめる */
function assertPromptTime(messages, started, label) {
  for (const { at } of messages.filter((message) => message.type === 'begin')) {
    assert.ok(started <= at && at <= Date.now(), `${label}: 入力を送った時刻（${at}）`);
  }
}

test('選んだ声のエンジンの見張り役に begin を、ほかの見張り役に release を送る。何も出力せず、終了コード 0 で終わる', async (t) => {
  // [説明, 選んだ声, 足す環境変数, AivisSpeech Engine の見張り役に届く命令, VOICEVOX ENGINE の見張り役に届く命令]
  const cases = [
    ['VOICEVOX の声', VOICES.voicevox, {}, [{ type: 'release', session: 'S1' }], [{ type: 'begin', session: 'S1' }]],
    ['AivisSpeech の声', VOICES.aivisspeech, {}, [{ type: 'begin', session: 'S1' }], [{ type: 'release', session: 'S1' }]],
    ['OS の声', VOICES.os, {}, [{ type: 'release', session: 'S1' }], [{ type: 'release', session: 'S1' }]],
    ['選んでいない（初期の AivisSpeech Engine）', null, {}, [{ type: 'begin', session: 'S1' }], [{ type: 'release', session: 'S1' }]],
    ['外した VOICE_REPLY_ENGINE を書いても、選んだ声で決める', VOICES.voicevox, { VOICE_REPLY_ENGINE: 'os' }, [{ type: 'release', session: 'S1' }], [{ type: 'begin', session: 'S1' }]],
  ];
  for (const [label, saved, env, toAivis, toVoicevox] of cases) {
    const ctx = await setUp(t, saved);
    const started = Date.now();
    const result = await runWorkStart(ctx.dataDir, promptInput('S1'), env);
    assert.deepEqual(result, { status: 0, stdout: '', stderr: '' }, label);
    assert.deepEqual(withoutTime(ctx.aivis.messages), toAivis, `${label}: AivisSpeech Engine`);
    assert.deepEqual(withoutTime(ctx.voicevox.messages), toVoicevox, `${label}: VOICEVOX ENGINE`);
    assertPromptTime([...ctx.aivis.messages, ...ctx.voicevox.messages], started, label);
  }
});

test('フックの入力が読めないとき、セッションが文字でないときは、セッションを空の文字として送る', async (t) => {
  for (const input of ['{', 'null', JSON.stringify({ session_id: 3 })]) {
    const ctx = await setUp(t);
    const result = await runWorkStart(ctx.dataDir, input);
    assert.equal(result.status, 0, input);
    assert.deepEqual(withoutTime(ctx.voicevox.messages), [{ type: 'begin', session: '' }], input);
  }
});

test('読み上げがオフのとき、データフォルダがないとき、読み上げが動かない OS では、何も送らない', async (t) => {
  // [説明, 用意（データフォルダを受け取る）, 足す環境変数, 一緒に読み込む道具]
  const cases = [
    ['オフ', (dataDir) => fs.writeFileSync(path.join(dataDir, 'disabled'), ''), {}, []],
    ['データフォルダがない', () => {}, { CLAUDE_PLUGIN_DATA: '' }, []],
    ['読み上げが動かない OS', () => {}, { FAKE_PLATFORM: 'linux' }, [PLATFORM]],
  ];
  for (const [label, prepare, env, requires] of cases) {
    const ctx = await setUp(t);
    prepare(ctx.dataDir);
    const result = await runWorkStart(ctx.dataDir, promptInput('S1'), env, requires);
    assert.deepEqual(result, { status: 0, stdout: '', stderr: '' }, label);
    assert.deepEqual([...ctx.aivis.messages, ...ctx.voicevox.messages], [], label);
  }
});

test('思いがけない例外が起きても、何も出さずに終了コード 0 で終わる（入力の送信を止めない）', async (t) => {
  const ctx = await setUp(t);
  const result = await runWorkStart(ctx.dataDir, promptInput('S1'), {}, [REJECTS]);
  assert.deepEqual(result, { status: 0, stdout: '', stderr: '' });
});
