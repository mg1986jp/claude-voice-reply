/**
 * SessionStart フック（scripts/session-start.js）を実際に起動するテスト: 読み上げが動く OS でだけ、要約の指示を渡す
 *   node --test test/*.test.js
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
