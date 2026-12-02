/**
 * 読み上げの頭で名乗る文（scripts/lib/ai-name.js）のテスト: 環境変数 AI_NAME の値の扱いと、名前と作業の場所を合わせた頭の文
 *   node --test test/*.test.js
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAiName, buildGreeting } = require('../scripts/lib/ai-name');

/** ちょうど 20 文字の名前（上限の文字数） */
const NAME_20 = 'アイウエオカキクケコサシスセソタチツテト';
/** UTF-16 では 2 つ分（サロゲートペア）になる絵文字。文字数は 1 文字と数える（UTF-16 の長さで数えると 20 文字の名前を断ってしまう） */
const EMOJI = '\u{1F600}';
/** 空白と見えない文字だけの値（空白、改行、タブ、ゼロ幅スペース、全角の空白、行の区切り）。取り除くと空になる */
const ONLY_INVISIBLE = ' \n\t​　 ';

test('AI_NAME から、制御文字と見えない文字を取り除き、前後の空白を除いた名前と、頭の文「はい、（名前）です。」を作る。使えない値では名乗らない', () => {
  // [説明, AI_NAME の値, parseAiName の結果, buildGreeting の結果（場所を渡さないとき）]
  const cases = [
    ['ふつうの名前', 'マイ', 'マイ', 'はい、マイです。'],
    ['前後の空白は除く', ' ウイ ', 'ウイ', 'はい、ウイです。'],
    ['途中の改行は取り除く', 'マ\nイ', 'マイ', 'はい、マイです。'],
    ['空文字は名乗らない', '', null, ''],
    ['書かれていない（undefined）は名乗らない', undefined, null, ''],
    ['null は名乗らない', null, null, ''],
    ['空白と見えない文字だけで、取り除くと空になる値は名乗らない', ONLY_INVISIBLE, null, ''],
    ['絵文字だけの名前も、20 文字なら名乗る', EMOJI.repeat(20), EMOJI.repeat(20), `はい、${EMOJI.repeat(20)}です。`],
    ['絵文字だけの名前も、21 文字なら名乗らない', EMOJI.repeat(21), null, ''],
    ['21 文字は長すぎるので名乗らない', `${NAME_20}ナ`, null, ''],
    ['ちょうど 20 文字は名乗る', NAME_20, NAME_20, `はい、${NAME_20}です。`],
    ['英字の名前もそのまま使う', 'Mai', 'Mai', 'はい、Maiです。'],
    ['途中のタブは取り除く', 'マ\tイ', 'マイ', 'はい、マイです。'],
    ['前後の全角の空白も除く', '　ウイ　', 'ウイ', 'はい、ウイです。'],
    ['見えない文字（ゼロ幅スペース）は取り除く', 'マ​イ', 'マイ', 'はい、マイです。'],
  ];
  for (const [label, value, name, greeting] of cases) {
    assert.equal(parseAiName(value), name, `${label}: parseAiName`);
    assert.equal(buildGreeting(value), greeting, `${label}: buildGreeting（場所を渡さない）`);
    assert.equal(buildGreeting(value, ''), greeting, `${label}: buildGreeting（場所が空文字）`);
  }
});

test('名前と作業の場所は、それぞれ別に読み、空のほうだけ省く（issue #36 の名乗りの形の表）', () => {
  // [説明, AI_NAME の値, 場所の読み方, 頭の文]
  const cases = [
    ['名前あり・場所あり', 'マイ', 'projects、voice reply', 'はい、マイです。projects、voice replyの作業です。'],
    ['名前あり・場所なし', 'マイ', '', 'はい、マイです。'],
    ['名前なし・場所あり', undefined, 'グーグルドライブ、taro 1 2 3 4、家族共有、写真', 'グーグルドライブ、taro 1 2 3 4、家族共有、写真の作業です。'],
    ['名前なし・場所なし', undefined, '', ''],
    ['名前が使えない値（空白だけ）でも、場所は読む', '   ', 'Gドライブ、グーグルドライブ', 'Gドライブ、グーグルドライブの作業です。'],
    ['いくつもの場所（「と」でつないだもの）もそのまま読む', 'マイ', 'projects、voice replyとclaude', 'はい、マイです。projects、voice replyとclaudeの作業です。'],
  ];
  for (const [label, value, place, greeting] of cases) {
    assert.equal(buildGreeting(value, place), greeting, label);
  }
});
