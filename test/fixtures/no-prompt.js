/**
 * テスト用: 要約の指示（prompts/speak.md）を読めないことにする（node --require で読み込む）
 *
 * speak.md を読む fs.readFileSync() だけを ENOENT で失敗させる（ほかのファイルは本物を読む）。
 * scripts/lib/prompts.js の readSpeakPrompt() は空文字を返すようになる。
 */
'use strict';

const path = require('node:path');
const { hookFs, throws } = require('../helpers');

hookFs('readFileSync', { [path.join(__dirname, '..', '..', 'prompts', 'speak.md')]: { other: throws('ENOENT') } });
