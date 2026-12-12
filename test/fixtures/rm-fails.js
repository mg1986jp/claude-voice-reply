/**
 * テスト用: 1 つのファイルを消せないことにする（node --require で読み込む）
 *
 * 環境変数 FAKE_RM_FAILS のパスを消す fs.rmSync() だけを EBUSY で失敗させる（Windows で、ほかのプロセスが開いているときなど）。
 * ほかのパスは、本物が消す。
 */
'use strict';

const { hookFs, throws } = require('../helpers');

hookFs('rmSync', { [process.env.FAKE_RM_FAILS]: { other: throws('EBUSY') } });
