/**
 * テスト用: 見張り役（scripts/engines/keeper.js の EngineKeeper）を作るときに渡された、エンジンの版と実行ファイルを書き留め、
 * 見張らずに終わることにする（node --require で読み込む）
 *
 * 見張り役の入り口（scripts/engine-keeper.js）が、入れ替え終わるまでは古い版を起動する（engine-files.js の runnableEngine()）ことを
 * 確かめるために使う。
 *   FAKE_KEEPER_ARGS  書き留めるファイル（{ version, executable } の JSON）
 */
'use strict';

const fs = require('node:fs');
const keeper = require('../../scripts/engines/keeper');

const RealKeeper = keeper.EngineKeeper;
keeper.EngineKeeper = class extends RealKeeper {
  constructor(engine, paths, ...rest) {
    super(engine, paths, ...rest);
    fs.writeFileSync(process.env.FAKE_KEEPER_ARGS, JSON.stringify({ version: engine.version, executable: paths.executable }));
  }

  async run() {}
};
