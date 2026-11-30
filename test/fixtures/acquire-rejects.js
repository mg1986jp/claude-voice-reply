/**
 * テスト用: 順番待ちのロックを取る処理（SpeechQueue の acquire()）が例外で失敗することにする（node --require で読み込む）
 *
 * speak.js の main() が思いがけない例外で終わっても、終了コード 0 で終わることを確かめるために使う。
 * speak.js は同じ scripts/lib/speech-queue.js を読み込むので、ここで差し替えた acquire() を使う。
 */
'use strict';

const { SpeechQueue } = require('../../scripts/lib/speech-queue');

SpeechQueue.prototype.acquire = async () => {
  throw new Error('acquire: injected by test');
};
