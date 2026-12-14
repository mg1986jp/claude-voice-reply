/**
 * SessionStart フック（scripts/session-start.js）を実際に起動するテスト: 読み上げが動く OS でだけ、要約の指示を渡す。
 * 選んでいた声がなくなった知らせ（lost-voice.json）があれば、使う人に 1 行で見せる
 *   npm test
 *
 * OS は test/fixtures/platform.js で決める（どの OS でも、Mac・Windows・それ以外のふるまいを確かめるため）。
 * 指示を読めないときと、思いがけない例外が起きたときは、test/fixtures/ の道具（no-prompt.js、stdout-throws.js）で起こす。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { readSpeakPrompt } = require('../scripts/lib/prompts');

const SESSION_START = path.join(__dirname, '..', 'scripts', 'session-start.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const NO_PROMPT = path.join(__dirname, 'fixtures', 'no-prompt.js');
const STDOUT_THROWS = path.join(__dirname, 'fixtures', 'stdout-throws.js');

test('読み上げが動く OS（Mac・Windows）では要約の指示を渡し、それ以外の OS では何も渡さない', (t) => {
  const dataDir = h.makeWorkDir(t);
  const prompt = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: readSpeakPrompt() } });
  // [OS, 標準出力]
  const cases = [
    ['darwin', prompt],
    ['win32', prompt],
    ['linux', ''],
  ];
  for (const [platform, expected] of cases) {
    const result = spawnSync(process.execPath, ['--require', PLATFORM, SESSION_START], {
      env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: platform },
      input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, platform);
    assert.equal(result.stdout, expected, platform);
  }
});

test('要約の指示を読めないときと、思いがけない例外が起きたときは、何も出さずに終了コード 0 で終わる（セッションの開始を止めない）', (t) => {
  const dataDir = h.makeWorkDir(t);
  // [説明, 一緒に読み込む道具]
  const cases = [
    ['要約の指示（speak.md）を読めない', NO_PROMPT],
    ['標準出力に書くと例外が起きる', STDOUT_THROWS],
  ];
  for (const [label, fixture] of cases) {
    const result = spawnSync(process.execPath, ['--require', PLATFORM, '--require', fixture, SESSION_START], {
      env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: 'darwin' },
      input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stderr, '', `${label}: 例外を外に出さない`);
  }
});

/** 選んでいた声がなくなった知らせ（scripts/voices/lost-voice.js が書く形）と、その 1 行 */
const LOST = { lost: { speakerName: '花', styleName: 'ノーマル' }, restored: { speakerName: 'まお', styleName: 'ノーマル' }, places: ['session', 'picker'] };
const LOST_LINE = 'Voice: 花 (ノーマル) was removed - switched to まお (ノーマル). Run /voice-reply:voice to pick another.';
const hookOutput = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: readSpeakPrompt() } };

/** 知らせのあるデータフォルダを作る。返すもの: dataDir、places()（まだ出していない場所）、start(input, fixtures)（フックを起動して、標準出力を返す） */
function withLostVoice(t) {
  const dataDir = h.makeWorkDir(t);
  const file = path.join(dataDir, 'lost-voice.json');
  fs.writeFileSync(file, JSON.stringify(LOST));
  return {
    dataDir,
    places: () => JSON.parse(fs.readFileSync(file, 'utf8')).places,
    start: (input, fixtures = []) => {
      const requires = [PLATFORM, ...fixtures].flatMap((fixture) => ['--require', fixture]);
      const result = spawnSync(process.execPath, [...requires, SESSION_START], {
        env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: 'darwin' },
        input,
        encoding: 'utf8',
      });
      assert.deepEqual([result.status, result.stderr], [0, '']);
      return result.stdout;
    },
  };
}
const startedBy = (source) => JSON.stringify({ hook_event_name: 'SessionStart', source });

test('選んでいた声がなくなった知らせがあれば、systemMessage（使う人に見せる 1 行）で 1 回だけ出す。要約の指示は、いつもどおり渡す', (t) => {
  for (const source of ['startup', 'resume', 'clear']) {
    const ctx = withLostVoice(t);
    assert.deepEqual(JSON.parse(ctx.start(startedBy(source))), { systemMessage: LOST_LINE, ...hookOutput }, source);
    assert.deepEqual(ctx.places(), ['picker'], `${source}: 声を選ぶ画面には、まだ出していない`);
    assert.deepEqual(JSON.parse(ctx.start(startedBy(source))), hookOutput, `${source}: 2 回目は出さない`);
  }
});

test('圧縮のとき（source が compact）は、知らせを出さずに残し、次のセッションの始めに出す', (t) => {
  const ctx = withLostVoice(t);
  assert.deepEqual(JSON.parse(ctx.start(startedBy('compact'))), hookOutput);
  assert.deepEqual(ctx.places(), ['session', 'picker']);
  assert.equal(JSON.parse(ctx.start(startedBy('startup'))).systemMessage, LOST_LINE);
});

test('フックの入力を読めなければ、セッションの始めとして知らせを出す。要約の指示を読めなければ、知らせだけを出す', (t) => {
  // [説明, 標準入力, 一緒に読み込む道具, 標準出力]
  const cases = [
    ['入力が空', '', [], { systemMessage: LOST_LINE, ...hookOutput }],
    ['入力が null', 'null', [], { systemMessage: LOST_LINE, ...hookOutput }],
    ['要約の指示を読めない', startedBy('startup'), [NO_PROMPT], { systemMessage: LOST_LINE }],
  ];
  for (const [label, input, fixtures, expected] of cases) assert.deepEqual(JSON.parse(withLostVoice(t).start(input, fixtures)), expected, label);
});

test('読み上げがオフのときは、知らせを出さずに残す（オンにしたあとの、次のセッションの始めに出す）', (t) => {
  const ctx = withLostVoice(t);
  const disabled = path.join(ctx.dataDir, 'disabled');
  fs.writeFileSync(disabled, '');
  assert.equal(ctx.start(startedBy('startup')), '');
  assert.deepEqual(ctx.places(), ['session', 'picker']);
  fs.rmSync(disabled);
  assert.equal(JSON.parse(ctx.start(startedBy('startup'))).systemMessage, LOST_LINE);
});

test('読み上げがオフのときは、要約の指示を渡さない', (t) => {
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(path.join(dataDir, 'disabled'), '');
  const result = spawnSync(process.execPath, ['--require', PLATFORM, SESSION_START], {
    env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: 'darwin' },
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});
