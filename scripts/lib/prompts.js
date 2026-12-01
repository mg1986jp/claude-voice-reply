/**
 * Claude への指示（prompts/ の下のファイル）を読む
 *
 * Claude への指示はコードに書かず prompts/ に置く。指示を直すときにコードを触らずに済むようにするため。
 * フックがしたことを知らせる文（切り替えた、切り替えられなかった など）はコードに置く。引数やエラーの中身を埋め込むため。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROMPTS_DIR = path.join(__dirname, '..', '..', 'prompts');

/**
 * prompts/ の下のファイルを読み、改行を \n にそろえ、前後の空白を除いて返す。
 * 読めないとき、または空のときは空文字を返す（呼び出し側は指示を渡さないだけにする）。
 * @param {string} fileName  prompts/ の下のファイルの名前
 */
function readPrompt(fileName) {
  try {
    return fs.readFileSync(path.join(PROMPTS_DIR, fileName), 'utf8').replace(/\r\n?/g, '\n').trim();
  } catch {
    return '';
  }
}

/** 読み上げ用の要約の指示（prompts/speak.md）を返す。読めないとき、または空のときは空文字 */
function readSpeakPrompt() {
  return readPrompt('speak.md');
}

/**
 * 要約は付けなくてよいという指示（prompts/no-speak.md）を返す。読めないとき、または空のときは空文字。
 * 読み上げをオフにしたときと、オンにしたがこの OS に対応する声がないときに渡す。
 */
function readNoSpeakPrompt() {
  return readPrompt('no-speak.md');
}

module.exports = { readSpeakPrompt, readNoSpeakPrompt };
