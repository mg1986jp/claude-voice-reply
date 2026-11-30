/**
 * 読み上げの頭で名乗る名前（scripts/lib/ai-name.js）のテスト: 環境変数 AI_NAME の値の扱いと、頭の文
 *   node --test test/*.test.js
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAiName, aiNameGreeting } = require('../scripts/lib/ai-name');

/** ちょうど 20 文字の名前（上限の文字数） */
const NAME_20 = 'アイウエオカキクケコサシスセソタチツテト';

test('AI_NAME から、制御文字と見えない文字を取り除き、前後の空白を除いた名前と、頭の文「はい、（名前）です。」を作る。使えない値では名乗らない', () => {
  // [説明, AI_NAME の値, parseAiName の結果, aiNameGreeting の結果]
  const cases = [
    ['ふつうの名前', 'マイ', 'マイ', 'はい、マイです。'],
    ['前後の空白は除く', ' ウイ ', 'ウイ', 'はい、ウイです。'],
    ['途中の改行は取り除く', 'マ\nイ', 'マイ', 'はい、マイです。'],
    ['空文字は名乗らない', '', null, ''],
    ['書かれていない（undefined）は名乗らない', undefined, null, ''],
    ['21 文字は長すぎるので名乗らない', `${NAME_20}ナ`, null, ''],
    ['ちょうど 20 文字は名乗る', NAME_20, NAME_20, `はい、${NAME_20}です。`],
    ['英字の名前もそのまま使う', 'Mai', 'Mai', 'はい、Maiです。'],
    ['途中のタブは取り除く', 'マ\tイ', 'マイ', 'はい、マイです。'],
    ['前後の全角の空白も除く', '　ウイ　', 'ウイ', 'はい、ウイです。'],
    ['見えない文字（ゼロ幅スペース）は取り除く', 'マ​イ', 'マイ', 'はい、マイです。'],
  ];
  for (const [label, value, name, greeting] of cases) {
    assert.equal(parseAiName(value), name, `${label}: parseAiName`);
    assert.equal(aiNameGreeting(value), greeting, `${label}: aiNameGreeting`);
  }
});
