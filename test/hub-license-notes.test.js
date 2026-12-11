/**
 * AivisHub の声のライセンスの印（scripts/hub/license-notes.js）のテスト
 *   npm test
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NOTES, licenseNoteOf } = require('../scripts/hub/license-notes');

/** 表の、その名前の声のモデルの UUID */
const uuidOf = (name) => [...NOTES].find(([, note]) => note.name === name)[0];

test('licenseNoteOf: 営利目的では使えない声は、表の 8 件（ACML-NC の 7 件と kuroike ai）。表にない声でも、ライセンスの種類が ACML-NC なら営利目的では使えない', () => {
  const nonCommercial = [...NOTES].filter(([uuid]) => licenseNoteOf({ uuid, licenseType: 'ACML 1.0' }).nonCommercial).map(([, note]) => note.name);
  assert.deepEqual(nonCommercial, ['Shinjou Tomoharu', '天深シノ', '様子ヶ丘シイナ', '亜空マオ', 'オレンジ', 'G59', 'akiRAM', 'kuroike ai']);
  assert.deepEqual(licenseNoteOf({ uuid: 'まだ表にない', licenseType: 'ACML-NC 1.0' }), { nonCommercial: true, points: [], unknownCustom: false });
  assert.equal(licenseNoteOf({ uuid: 'まだ表にない', licenseType: 'ACML-NCX' }).nonCommercial, false, 'ACML-NC の後ろが続く別の名前は当てない');
});

test('licenseNoteOf: 表に書いた声は、その要点を返す。表にない Custom の声は unknownCustom（画面は全文と 1 行を出す）。表にない、ほかの種類の声は、印も要点もない', () => {
  // [説明, モデル, 答え]
  const cases = [
    ['表にある Custom', { uuid: uuidOf('Amene Lila'), licenseType: 'Custom' }, { nonCommercial: false, points: ['見える所に「音声モデル：Amene Lila」などと書く', '18 禁・アダルトへの利用は禁止'], unknownCustom: false }],
    ['表にない Custom', { uuid: 'まだ表にない', licenseType: 'Custom' }, { nonCommercial: false, points: [], unknownCustom: true }],
    ['表にない ACML', { uuid: 'まだ表にない', licenseType: 'ACML 1.0' }, { nonCommercial: false, points: [], unknownCustom: false }],
    ['表にない CC0', { uuid: 'まだ表にない', licenseType: 'CC0' }, { nonCommercial: false, points: [], unknownCustom: false }],
  ];
  for (const [label, model, note] of cases) assert.deepEqual(licenseNoteOf(model), note, label);
  assert.ok(licenseNoteOf({ uuid: uuidOf('kuroike ai'), licenseType: 'Custom' }).points.length > 0, 'kuroike ai は、営利目的では使えないうえに要点もある');
});
