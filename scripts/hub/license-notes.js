/**
 * AivisHub の声のライセンスの印（/voice-reply:fullvoice。#68）
 *
 *   licenseNoteOf(model)  { nonCommercial, points, unknownCustom } を返す（model は hub/models.js の「モデルの形」）
 *     nonCommercial  営利目的では使えないか。ライセンスの種類が ACML-NC のものと、表で nonCommercial にしたもの
 *     points         使うときに守ることの要点（表に書いたもの。なければ空）
 *     unknownCustom  表にない Custom の声か（画面は、全文と「使う条件が声ごとに違う」の 1 行を出す）
 *
 * 表（NOTES）は、モデルの UUID ごとに、AivisHub のライセンスの全文を読んで手で書く。要点は自動では作れないため（#68 で決めた）。
 * ACML-NC の声は、表に書くうえに、種類からも営利目的では使えないと決める（表を書き足す前に、AivisHub に新しい ACML-NC の声が出ても、
 * 印が抜けないように）。
 */
'use strict';

/** JVNV コーパスのライセンスを受け継ぐ声の要点 */
const JVNV_POINTS = ['JVNV コーパスの CC BY-SA 4.0 を受け継ぐ（クレジットと、同じライセンスで出すことが要る）'];
/** Tαkoe プロジェクトの声の要点 */
const TAKOE_POINTS = [
  '著作権の表示が要る（例「Tαkoe:火山夢」。プロジェクト、ソフト、キャラクターの名前が分かる形）',
  '宗教の活動、ギャンブル、反社会的な勢力での利用は禁止',
];
/** AI声優シリーズの声の要点（声の名前の表示のほかは同じ） */
const AISEIYOU_POINTS = ['変える、配り直すことは禁止（ほかの決まりは https://aiseiyou.com/ ）'];

/**
 * モデルの UUID ごとの印（2026-12-11 に、AivisHub の 78 件の全文を読んで書いた）。name は見分けるためだけに書く（画面には出さない）。
 * nonCommercial を書かないものは、営利目的でも使える。points は、使うときに守ることの要点（短く。全文は画面に出す）
 */
const NOTES = new Map([
  // ACML-NC 1.0（ACML 1.0 に、営利目的で使わないことを足したもの）
  ['098d4e66-2faf-4a00-889c-a1d2f05bde78', { name: 'Shinjou Tomoharu', nonCommercial: true, points: [] }],
  ['0f6821f4-9f86-4da1-a41a-fbe6fff9ca88', { name: '天深シノ', nonCommercial: true, points: [] }],
  ['d6bfe943-6903-491f-8d01-454ad8f88c14', { name: '様子ヶ丘シイナ', nonCommercial: true, points: [] }],
  ['9e9f84bd-05cd-4476-b47e-ad34264b2a03', { name: '亜空マオ', nonCommercial: true, points: [] }],
  ['6e60c40a-6d0f-4d86-9d97-61c11402058a', { name: 'オレンジ', nonCommercial: true, points: [] }],
  ['83f2930e-4697-4265-822c-04d7337b3047', { name: 'G59', nonCommercial: true, points: [] }],
  ['1112959e-bb11-4a61-8c07-ebea8ea568cc', { name: 'akiRAM', nonCommercial: true, points: [] }],
  // Custom の中身が ACML - Non Commercial 1.1（#68 の 2026-12-10 の追記で、営利で使えない声を 8 件とした）
  [
    'ebd755af-392e-44ac-a523-53a1b1fa1377',
    {
      name: 'kuroike ai',
      nonCommercial: true,
      points: ['モデルそのものを配るのは禁止', 'なりすまし、誹謗中傷、政治・宗教・陰謀論の賛否を広める目的での利用は禁止'],
    },
  ],
  // Custom：JVNV コーパスの CC BY-SA 4.0 を受け継ぐ（4 件とも同じ全文）
  ['d1a7446f-230d-4077-afdf-923eddabe53c', { name: 'M2', points: JVNV_POINTS }],
  ['d7255c2c-ddd0-425a-808c-662cd94c7f41', { name: 'M1', points: JVNV_POINTS }],
  ['25b39db7-5757-47ef-9fe4-2b7aff328a18', { name: 'F2', points: JVNV_POINTS }],
  ['6acf95e8-11a9-414e-aa9c-6dbebf9113ca', { name: 'F1', points: JVNV_POINTS }],
  // Custom：Tαkoe プロジェクトの利用規約（T2 の 8 件と T3 の 8 件。見出しの書き方のほかは同じ中身）
  ['55696911-05cb-4cd2-bdb9-dbc8bfe6e5c7', { name: '水巻咲_T2モデル', points: TAKOE_POINTS }],
  ['baa6d55a-d751-49b8-bafb-b3a6555a100c', { name: '七日週_T2モデル', points: TAKOE_POINTS }],
  ['fb04b883-13cb-40ef-b0ea-fad060a408e8', { name: '大日椛_T2モデル', points: TAKOE_POINTS }],
  ['d0471c7d-3adc-4c99-b7b7-0e91c4d9d96f', { name: '木角空_T2モデル', points: TAKOE_POINTS }],
  ['734c12b6-eaf2-4dbd-8596-8663c72d2afa', { name: '黄金笑_T2モデル', points: TAKOE_POINTS }],
  ['f13c2ec8-1069-403f-a23e-503b3a270c57', { name: '矢月舞_T2モデル', points: TAKOE_POINTS }],
  ['d200a39c-7c0f-4e03-a947-b3f0cb8d3d6b', { name: '葉土此_T2モデル', points: TAKOE_POINTS }],
  ['e4ee047d-3af4-4936-90eb-29a3c9104709', { name: '火山夢_T2モデル', points: TAKOE_POINTS }],
  ['0e8ea44c-d904-467d-a0e6-81d52b1db098', { name: '楽町音穏_T3モデル', points: TAKOE_POINTS }],
  ['33090ea6-7696-491b-afb9-86fdbc4c2e51', { name: '鰻川叶恵_T3モデル', points: TAKOE_POINTS }],
  ['9badaf1f-f664-47de-9754-51ad6936d693', { name: '地良谷詩_T3モデル', points: TAKOE_POINTS }],
  ['7ac45cff-1e2f-4545-91bb-e7b2cc67649b', { name: '蝶舞和香_T3モデル', points: TAKOE_POINTS }],
  ['37e49039-522f-4608-b8d6-fc6716ada80e', { name: '雪降白華_T3モデル', points: TAKOE_POINTS }],
  ['9f0d1fba-3acd-439a-8446-ea94e8ca6985', { name: '騾馬原杏_T3モデル', points: TAKOE_POINTS }],
  ['53c4bdca-992e-4289-8cf7-1338b11eb567', { name: '夢咲舞空_T3モデル', points: TAKOE_POINTS }],
  ['1f677b65-741e-4ba4-b029-d5525deb82b8', { name: '梅𡵅弓哥_T3モデル', points: TAKOE_POINTS }],
  // Custom：声ごとの規約
  [
    '1a322ad9-6b7e-4a6d-8d0b-c4cd264538dc',
    { name: '金苗(かなえ)', points: ['作中か概要欄に「AI声優-金苗」と書く', 'ゾーニングの要る成人向けの作品には使えない', ...AISEIYOU_POINTS] },
  ],
  [
    '052bb693-112b-45be-b498-8e05aa9d6e5e',
    { name: '銀芽(ぎんが)', points: ['作中か概要欄に「AI声優-銀芽」と書く', 'ゾーニングの要る成人向けの作品には使えない', ...AISEIYOU_POINTS] },
  ],
  [
    '446d2053-14ca-4b68-897c-380faf555b59',
    {
      name: 'リダ / Lida（感情表現モデル）',
      points: ['使うときは、キャラクター名（「リダ」か「Lida」）と URL を書く', '学習の素材、暴力的・性的な利用、配り直すことは禁止'],
    },
  ],
  [
    'eefe1fbd-d15a-49ae-bc83-fc4aaad680e1',
    {
      name: '蒼月ハヤテ',
      points: ['「AivisSpeech: 蒼月ハヤテ」と書く（動画や音楽のサイトでは必ず）', '政治・宗教の活動、情報商材、なりすまし、風俗営業での利用は禁止'],
    },
  ],
  [
    '76a774e4-cc4d-4d8c-879e-8d2be3d30dad',
    {
      name: 'Flow',
      points: ['ACML 1.0 を元にした別のライセンス', 'モデルを配る、変える、学習に使うことは、作者の許しなしには禁止'],
    },
  ],
  [
    'ddbea2e2-e51f-48da-ace1-197b2c6a77bb',
    { name: 'Amene Lila', points: ['見える所に「音声モデル：Amene Lila」などと書く', '18 禁・アダルトへの利用は禁止'] },
  ],
  [
    '657f4f16-3cf5-4048-9a98-00987038ebf0',
    {
      name: 'RakumaYue',
      points: ['キャラクター名を書く', '配り直す、学習に使う、出した音声を素材として配ることは禁止。刺激の強い表現はゾーニングが要る'],
    },
  ],
]);

/** ライセンスの種類が、営利目的での使用を禁じる ACML（ACML-NC）か */
const NON_COMMERCIAL_TYPE = /^ACML-NC\b/;

function licenseNoteOf(model) {
  const note = NOTES.get(model.uuid);
  return {
    nonCommercial: NON_COMMERCIAL_TYPE.test(model.licenseType) || note?.nonCommercial === true,
    points: note?.points ?? [],
    unknownCustom: model.licenseType === 'Custom' && note === undefined,
  };
}

module.exports = { NOTES, licenseNoteOf };
