/**
 * テスト用: 見張り役を呼ぶ部品（scripts/engines/keeper-client.js）が、思いがけない例外で失敗することにする（node --require で読み込む）
 *
 * フック（work-start.js、session-end.js）の main() が思いがけない例外で終わっても、何も出さずに終了コード 0 で終わることを確かめるために使う。
 * フックは、読み込んだときに keeper-client.js の関数を受け取るので、ここで差し替えた関数を使う。
 */
'use strict';

const keeperClient = require('../../scripts/engines/keeper-client');

const rejects = async () => {
  throw new Error('keeper-client: injected by test');
};

for (const name of ['sweepOrphans', 'releaseOthers', 'beginWork', 'endWork']) keeperClient[name] = rejects;
