/**
 * /voice-reply:voice の代わりのフック（scripts/voice-fallback.js）のテスト
 *   node --test test/*.test.js
 *
 * mod が動いていないときに、声を選ぶ画面を開けない理由を 1 行で返す。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const h = require('./helpers');

const { TOO_OLD_LINE } = require('../hooks/voice-pane-logic.ts');

const FALLBACK = path.join(__dirname, '..', 'scripts', 'voice-fallback.js');

test('画面を開けない理由（Claude Code の版、組織の設定）を、UserPromptExpansion の additionalContext で 1 行返し、終了コード 0 で終わる', () => {
  const result = spawnSync(process.execPath, [FALLBACK], {
    input: JSON.stringify({ hook_event_name: 'UserPromptExpansion', prompt: '/voice-reply:voice' }),
    encoding: 'utf8',
    env: h.envWithoutVoiceReply(),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    hookSpecificOutput: {
      hookEventName: 'UserPromptExpansion',
      additionalContext:
        "Voice picker: requires Claude Code v2.1.339 or later - run claude update. If it still won't open, your organization may have disabled mods.",
    },
  });
  // mod を読み込むが機能が足りない版で、mod が返す 1 行と同じ
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, TOO_OLD_LINE);
});
