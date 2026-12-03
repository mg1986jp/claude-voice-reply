/**
 * テスト用: 見張り役（scripts/engines/keeper.js の EngineKeeper）が、思いがけない失敗をすることにする（node --require で読み込む）
 *
 * 見張り役の入り口（scripts/engine-keeper.js）が、見張っている途中の思いがけない失敗では、エンジンを止めてから（abort()）
 * 終了コード 1 で終わること、run() の失敗では終了コード 0 で終わることを確かめるために使う。
 *   FAKE_KEEPER_FAILURE  失敗のしかた
 *     exception  見張っている途中で、捕まえていない例外が起きる
 *     rejection  見張っている途中で、捕まえていない reject が起きる
 *     reject     run() が reject する
 *   FAKE_KEEPER_ABORTED  abort() が呼ばれたら、このファイルを書く
 */
'use strict';

const fs = require('node:fs');
const { EngineKeeper } = require('../../scripts/engines/keeper');

const injected = () => new Error('keeper: injected by test');
/** 見張っている途中（終わらない run()） */
const keeping = () => new Promise(() => {});

const FAILURES = {
  exception: () => {
    setImmediate(() => {
      throw injected();
    });
    return keeping();
  },
  rejection: () => {
    Promise.reject(injected());
    return keeping();
  },
  reject: async () => {
    throw injected();
  },
};

EngineKeeper.prototype.run = FAILURES[process.env.FAKE_KEEPER_FAILURE];

const realAbort = EngineKeeper.prototype.abort;
EngineKeeper.prototype.abort = function abort() {
  fs.writeFileSync(process.env.FAKE_KEEPER_ABORTED, 'aborted');
  realAbort.call(this);
};
