#!/usr/bin/env node
/**
 * 見張り役（エンジン 1 つにつき 1 つ。engines/keeper-client.js が、フックや読み上げから切り離して起動する）
 *
 *   node engine-keeper.js （エンジン名） [（セッション）]
 *
 * データフォルダは、起動したフックから受け継いだ環境変数 CLAUDE_PLUGIN_DATA。見張り方は engines/keeper.js。
 * セッションは、起動を頼んだタブのセッション（そのタブを、作業中として数える）。
 * 動かせないとき（入っていない、入れている途中、読み上げがオフ、ほかの見張り役が待ち受けているなど）は、何もせずに終わる。
 * 思いがけない失敗で落ちるときも、エンジンを止めてから終わる（エンジンを取り残さないため）。
 */
'use strict';

const { getDataDir } = require('./lib/paths');
const { findEngine } = require('./engines/catalog');
const { platformOf } = require('./engines/platforms');
const { enginePaths } = require('./engines/engine-files');
const { EngineKeeper } = require('./engines/keeper');

async function main() {
  const dataDir = getDataDir();
  const engine = findEngine(process.argv[2]);
  if (!dataDir || engine === null || platformOf() === null) return;
  const keeper = new EngineKeeper(engine, enginePaths(dataDir, engine), dataDir, process.env);
  const abort = () => {
    keeper.abort();
    process.exit(1);
  };
  process.on('uncaughtException', abort);
  process.on('unhandledRejection', abort);
  await keeper.run(process.argv[3] ?? '');
}

main()
  .catch(() => {
    // 見張り役の失敗は、記録（keeper.json）のほかに知らせる手段がない
  })
  .finally(() => process.exit(0));
