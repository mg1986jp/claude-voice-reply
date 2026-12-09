#!/usr/bin/env node
/**
 * 見張り役（エンジン 1 つにつき 1 つ。engines/keeper-client.js が、フックや読み上げから切り離して起動する）
 *
 *   node engine-keeper.js （エンジン名） [（セッション） | --for-picker]
 *
 * データフォルダは、起動したフックから受け継いだ環境変数 CLAUDE_PLUGIN_DATA。見張り方は engines/keeper.js。
 * 起動するエンジンの版は、表の版が入っていればそれ、プラグインの更新で表の版が上がり、新しい版に入れ替え終わるまでは、入っている古い版
 * （engines/engine-files.js の runnableEngine()。入れ替えは engines/replacer.js）。古いプラグインのセッションでは、表の版より新しい版が
 * 入っていれば、それを起動する（自動では古い版に戻さない。issue #58）。
 * セッションは、起動を頼んだタブのセッション（そのタブを、作業中として数える）。読み上げから起動したときは付けない（作業は hold が始める）。
 * 声を選ぶ画面から起動したときは、セッションの代わりに --for-picker を付ける（読み上げがオフでも動く。engines/keeper.js の流れの 1）。
 * 動かせないとき（入っていない、入れている途中、読み上げがオフ、ほかの見張り役が待ち受けているなど）は、何もせずに終わる。
 * 思いがけない失敗で落ちるときは、エンジンに止める知らせ（Mac は SIGTERM。Windows はそのまま強制終了）を送り、終わるのを待たずに終わる
 * （落ちる途中では、待つ間に何が起きるか分からないため）。Mac でエンジンが残ったときは、記録が残っているので、
 * 次の取り残しの片付け（engines/keeper-client.js の sweepOrphans()）で止める。
 */
'use strict';

const { getDataDir } = require('./lib/paths');
const { findEngine } = require('./engines/catalog');
const { platformOf } = require('./engines/platforms');
const { enginePaths, runnableEngine } = require('./engines/engine-files');
const { EngineKeeper, FOR_PICKER_ARG } = require('./engines/keeper');

async function main() {
  const dataDir = getDataDir();
  const engine = findEngine(process.argv[2]);
  if (!dataDir || engine === null || platformOf() === null) return;
  const paths = enginePaths(dataDir, engine);
  const runnable = runnableEngine(engine, paths) ?? { engine, paths };
  const keeper = new EngineKeeper(runnable.engine, runnable.paths, dataDir, process.env);
  const abort = () => {
    keeper.abort();
    process.exit(1);
  };
  process.on('uncaughtException', abort);
  process.on('unhandledRejection', abort);
  const forPicker = process.argv[3] === FOR_PICKER_ARG;
  await keeper.run(forPicker ? '' : (process.argv[3] ?? ''), { forPicker });
}

main()
  .catch(() => {
    // 見張り役の失敗は、記録（keeper.json）のほかに知らせる手段がない
  })
  .finally(() => process.exit(0));
