/**
 * 読み上げの頭で名乗る、その PC の Claude の名前（環境変数 AI_NAME）を読む
 *
 * 机に何台か PC を並べて声でやり取りしていると、読み上げを聞いても、どの PC の Claude の返事か分からない。
 * そこで、AI_NAME に名前（例：マイ）があれば、読み上げの頭で「はい、マイです。」と名乗る。
 * 頭の 2、3 文字が欠けることがあるので、名前の前に「はい、」を置き、欠けても名前が残るようにする。
 * AI_NAME は voice-reply の設定ではなく「その PC の Claude の名前」なので、VOICE_REPLY_ は付けない（持ち主は claude-sync）。
 * 名前は読み上げの文章にだけ使い、コマンドの引数には入れない（声へは、標準入力や環境変数で文章を渡す）。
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

/** 読み上げの頭の文（「はい、（名前）です。」）。名前を使えないときは空文字（何も付けない） */
function aiNameGreeting(value) {
  const name = parseAiName(value);
  return name === null ? '' : `はい、${name}です。`;
}

module.exports = { parseAiName, aiNameGreeting, AI_NAME_MAX_CHARS };
