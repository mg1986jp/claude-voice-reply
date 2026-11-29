/**
 * OS の声の速さの倍率（scripts/lib/os-speed.js）のテスト: VOICE_REPLY_OS_SPEED の読み方
 *   node --test test/*.test.js
 *
 * 倍率から say -r・Rate への変換は、声ごとのテスト（mac-say.test.js、windows-sapi.test.js）で確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseOsSpeed } = require('../scripts/lib/os-speed');

test('VOICE_REPLY_OS_SPEED は 0.5〜2.0 の数だけを、0.1 刻みに四捨五入して使い、それ以外は初期値の 1.4 にする', () => {
  // [VOICE_REPLY_OS_SPEED の値, 使う倍率, 説明]
  //   assert.equal（strict）は Object.is で比べるので、丸めた倍率が 0.1 刻みの数（声ごとの表のキー）とまったく同じ数になることも確かめている
  const cases = [
    ['0.5', 0.5, '一番遅い（範囲に入る）'],
    ['2.0', 2, '一番速い（範囲に入る）'],
    ['1.25', 1.3, '0.05 は切り上げる'],
    ['1.15', 1.2, '2 進数では 1.1499… と表されるが、1.2 に切り上げる'],
    ['1.05', 1.1, '0.05 は切り上げる'],
    ['1.24', 1.2, '0.05 より小さい端数は切り捨てる'],
    ['0.54', 0.5, '丸めても範囲に収まる（下の端）'],
    ['1.96', 2, '丸めても範囲に収まる（上の端）'],
    [' 1.6', 1.6, '前の空白は無視する（Number.parseFloat と同じ）'],
    ['1.6x', 1.6, '数で始まっていれば、その数を使う（Number.parseFloat と同じ）'],
    ['0.46', 1.4, '範囲は丸める前の値で確かめる（0.5 にはしない）'],
    ['2.04', 1.4, '範囲は丸める前の値で確かめる（2.0 にはしない）'],
    ['0', 1.4, '範囲より小さい'],
    ['-1', 1.4, '負の数'],
    ['abc', 1.4, '数でない'],
    ['', 1.4, '空'],
    [undefined, 1.4, '設定なし'],
    ['NaN', 1.4, '数でない（NaN）'],
    ['Infinity', 1.4, '有限の数でない'],
  ];
  for (const [value, expected, label] of cases) {
    assert.equal(parseOsSpeed(value), expected, `${value}: ${label}`);
  }
});
