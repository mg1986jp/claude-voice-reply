/**
 * 読み上げの頭で名乗る文（その PC の Claude の名前と、作業の場所）を組み立てる
 *
 * 机に何台か PC を並べて声でやり取りしていると、読み上げを聞いても、どの PC の Claude の返事か分からない。
 * そこで、AI_NAME に名前（例：マイ）があれば、読み上げの頭で「はい、マイです。」と名乗る。
 * 頭の 2、3 文字が欠けることがあるので、名前の前に「はい、」を置き、欠けても名前が残るようにする。
 * AI_NAME は voice-reply の設定ではなく「その PC の Claude の名前」なので、VOICE_REPLY_ は付けない（持ち主は claude-sync）。
 * 名前は読み上げの文章にだけ使い、コマンドの引数には入れない（声へは、標準入力や環境変数で文章を渡す）。
 *
 * いくつかの作業を並べて進めていると、どの作業の返事かも分からないので、作業の場所が分かれば「（場所）の作業です。」と続ける
 * （場所の決め方は lib/work-place.js、読み方は lib/place-reading.js を参照）。
 * 名前と場所は役目が別なので、それぞれ別に読み、空のほうだけ省く。
 */
'use strict';

/** 名前の長さの上限（文字数）。これを超える名前は使わない */
const AI_NAME_MAX_CHARS = 20;
/** 取り除く文字: 制御文字（改行・タブなど）、見えない書式の文字、行と段落の区切り */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** 文字数。絵文字などのサロゲートペアも 1 文字と数える（lib/speech-limit.js と同じ数え方） */
function countChars(text) {
  return [...text].length;
}

/**
 * 名前。改行・タブなどの制御文字を取り除き、前後の空白を除いたもの。
 * 書かれていない、取り除いたあとに空、AI_NAME_MAX_CHARS 文字を超えるときは null（名乗らない）
 */
function parseAiName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(INVISIBLE, '').trim();
  if (name === '' || countChars(name) > AI_NAME_MAX_CHARS) return null;
  return name;
}

/**
 * 読み上げの頭の文
 *   名前と場所がある  「はい、（名前）です。（場所）の作業です。」
 *   名前だけ          「はい、（名前）です。」
 *   場所だけ          「（場所）の作業です。」
 *   どちらもない      空文字（何も付けない）
 * @param {unknown} aiName AI_NAME の値
 * @param {string} place   場所の読み方（lib/place-reading.js の joinPlaces() の結果）。分からないときは空文字
 */
function buildGreeting(aiName, place = '') {
  const name = parseAiName(aiName);
  const nameSentence = name === null ? '' : `はい、${name}です。`;
  const placeSentence = place === '' ? '' : `${place}の作業です。`;
  return nameSentence + placeSentence;
}

module.exports = { parseAiName, buildGreeting, AI_NAME_MAX_CHARS };
