/**
 * テスト用: Claude への指示（prompts/speak.md と prompts/no-speak.md）を読めないことにする（node --require で読み込む）
 *
 * この2つを読む fs.readFileSync() だけを ENOENT で失敗させる（ほかのファイルは本物を読む）。
 * scripts/lib/prompts.js の readSpeakPrompt() と readNoSpeakPrompt() は空文字を返すようになる。
 */
'use strict';

const path = require('node:path');
const { hookFs, throws } = require('../helpers');

const PROMPTS_DIR = path.join(__dirname, '..', '..', 'prompts');

hookFs('readFileSync', {
  [path.join(PROMPTS_DIR, 'speak.md')]: { other: throws('ENOENT') },
  [path.join(PROMPTS_DIR, 'no-speak.md')]: { other: throws('ENOENT') },
});
