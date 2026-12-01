/**
 * Claude への指示を読む処理（scripts/lib/prompts.js）のテスト: 要約の指示（prompts/speak.md）と、要約は付けなくてよいという指示（prompts/no-speak.md）の読み方
 *   node --test test/*.test.js
 *
 * ファイルの中身は、fs.readFileSync() を差し替えて決める（本物のファイルの文章が変わっても、このテストは変えなくて済むため）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers');
const { readSpeakPrompt, readNoSpeakPrompt } = require('../scripts/lib/prompts');

const SPEAK_PROMPT = path.join(__dirname, '..', 'prompts', 'speak.md');
const NO_SPEAK_PROMPT = path.join(__dirname, '..', 'prompts', 'no-speak.md');

/** どちらの指示も同じ読み方で読むので、同じ表で確かめる。[説明, ファイルを読んだときの動き, 返す文章] */
const CASES = [
  ['改行（\\r\\n と \\r）を \\n にそろえ、前後の空白と改行を除く', () => '  一行目\r\n二行目\r三行目\n\n', '一行目\n二行目\n三行目'],
  ['読めないときは空文字', h.throws('ENOENT'), ''],
  ['空のときは空文字', () => '', ''],
];

/** file を読む動きを CASES のとおりに差し替えて、read() が返す文章を確かめる（ほかのファイルを読んでいれば、1つ目の説明で落ちる） */
function assertReads(read, file) {
  for (const [label, readFile, expected] of CASES) {
    const restore = h.hookFs('readFileSync', { [file]: { other: readFile } });
    try {
      assert.equal(read(), expected, label);
    } finally {
      restore();
    }
  }
}

test('readSpeakPrompt() は、speak.md の改行を \\n にそろえ、前後の空白を除いて返す。読めないときと空のときは空文字を返す', () => {
  assertReads(readSpeakPrompt, SPEAK_PROMPT);
});

test('readNoSpeakPrompt() は、no-speak.md の改行を \\n にそろえ、前後の空白を除いて返す。読めないときと空のときは空文字を返す', () => {
  assertReads(readNoSpeakPrompt, NO_SPEAK_PROMPT);
});
