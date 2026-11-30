/**
 * Claude に渡す文章を読む処理（scripts/lib/prompts.js）のテスト: 要約の指示（prompts/speak.md）の読み方
 *   node --test test/*.test.js
 *
 * speak.md の中身は、fs.readFileSync() を差し替えて決める（本物の speak.md の文章が変わっても、このテストは変えなくて済むため）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers');
const { readSpeakPrompt } = require('../scripts/lib/prompts');

const SPEAK_PROMPT = path.join(__dirname, '..', 'prompts', 'speak.md');

test('readSpeakPrompt() は、speak.md の改行を \\n にそろえ、前後の空白を除いて返す。読めないときと空のときは空文字を返す', () => {
  // [説明, speak.md を読んだときの動き, 返す文章]
  const cases = [
    ['改行（\\r\\n と \\r）を \\n にそろえ、前後の空白と改行を除く', () => '  一行目\r\n二行目\r三行目\n\n', '一行目\n二行目\n三行目'],
    ['読めないときは空文字', h.throws('ENOENT'), ''],
    ['空のときは空文字', () => '', ''],
  ];
  for (const [label, read, expected] of cases) {
    const restore = h.hookFs('readFileSync', { [SPEAK_PROMPT]: { other: read } });
    try {
      assert.equal(readSpeakPrompt(), expected, label);
    } finally {
      restore();
    }
  }
});
