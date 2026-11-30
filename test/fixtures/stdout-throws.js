/**
 * テスト用: 標準出力に書くと例外が起きることにする（node --require で読み込む）
 *
 * フックの一番外の try/catch が、思いがけない例外でもフックを止めずに終了コード 0 で終わることを確かめるために使う。
 */
'use strict';

process.stdout.write = () => {
  throw new Error('stdout: injected by test');
};
