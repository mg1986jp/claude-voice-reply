/**
 * エンジンの版の読み方と比べ方（scripts/engines/versions.js）のテスト: 数字.数字.数字 だけを読むこと、版の数字で比べること、
 * 比べられない版を新しいとは言わないこと（issue #58）
 *   node --test test/*.test.js
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseVersion, compareVersions, isNewerVersion } = require('../scripts/engines/versions');

test('parseVersion は、数字.数字.数字 の文字だけを数の並びにし、ほかは null を返す', () => {
  // [説明, 渡すもの, 返すもの]
  const cases = [
    ['数字.数字.数字', '1.3.1', [1, 3, 1]],
    ['桁が多い数字', '0.26.10', [0, 26, 10]],
    ['頭の 0 は数として読む', '01.02.03', [1, 2, 3]],
    ['頭に v が付いている', 'v1.3.1', null],
    ['プレリリース', '1.4.0-dev', null],
    ['数字が 2 つ', '1.3', null],
    ['数字が 4 つ', '1.3.1.0', null],
    ['前後に空白がある', ' 1.3.1 ', null],
    ['空の文字', '', null],
    ['数', 1.3, null],
    ['null', null, null],
    ['undefined', undefined, null],
    ['オブジェクト', { version: '1.3.1' }, null],
  ];
  for (const [label, version, expected] of cases) assert.deepEqual(parseVersion(version), expected, label);
});

test('compareVersions は、版を数字ごとに比べ（文字としては比べない）、数字.数字.数字 でない版があれば例外を投げる', () => {
  // [a, b, 比べた結果の符号]
  const cases = [
    ['1.3.1', '1.3.1', 0],
    ['1.3.2', '1.3.1', 1],
    ['1.3.1', '1.3.2', -1],
    ['0.26.10', '0.26.9', 1],
    ['0.10.0', '0.9.10', 1],
    ['1.2.3', '1.10.0', -1],
    ['2.0.0', '1.999.999', 1],
  ];
  for (const [a, b, sign] of cases) assert.equal(Math.sign(compareVersions(a, b)), sign, `${a} と ${b}`);
  // [説明, a, b]
  const unparsable = [
    ['a が 数字.数字.数字 でない', '1.4.0-dev', '1.3.1'],
    ['b が 数字.数字.数字 でない', '1.3.1', 'v1.3.2'],
    ['b がない', '1.3.1', undefined],
  ];
  for (const [label, a, b] of unparsable) assert.throws(() => compareVersions(a, b), /数字\.数字\.数字 の形でない/, label);
});

test('isNewerVersion は、version が than より新しいときだけ true。同じ版、古い版、比べられない版のときは false（例外を投げない）', () => {
  // [説明, version, than, 返すもの]
  const cases = [
    ['3 つ目の数が大きい', '1.3.1', '1.3.0', true],
    ['数字で比べると新しい（文字で比べると古い）', '0.26.10', '0.26.9', true],
    ['同じ版', '1.3.1', '1.3.1', false],
    ['古い版', '1.3.0', '1.3.1', false],
    ['数字で比べると古い（文字で比べると新しい）', '0.26.9', '0.26.10', false],
    ['version が比べられない', '1.4.0-dev', '1.3.1', false],
    ['than が比べられない', '1.3.1', '1.4.0-dev', false],
    ['どちらも比べられない', 'dev', 'latest', false],
    ['than がない（state.json に版がない）', '1.3.1', undefined, false],
  ];
  for (const [label, version, than, expected] of cases) assert.equal(isNewerVersion(version, than), expected, label);
});
