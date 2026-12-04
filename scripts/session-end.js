#!/usr/bin/env node
/**
 * SessionEnd フック: セッションが終わったことを、作業が終わった知らせ（end）で、すべての見張り役（engines/keeper.js）に伝える
 *
 * hooks/hooks.json で SessionEnd に登録する（matcher なし。Claude Code を閉じたとき、/clear、/resume でほかのセッションに移ったときなど）。
 * 作業が終わった知らせは、ふつうは読み上げ（speak.js）が送る。ただ、読み上げは Stop フックで裏で動くので、返事のすぐあとに
 * Claude Code を閉じると、見張り役に知らせる前に止められることがある（claude -p で、Claude Code が終わるときに止められた）。
 * そうなると、作業中の知らせの上限（VOICE_REPLY_ENGINE_MAX_WORK_MINUTES、初期値 60 分）まで、止めるまでの時間を数えない。
 * セッションが終わるときに、このフックが同じ知らせを送るので、そこから数える（そのセッションが使っていない見張り役は、受けても何もしない）。
 * SessionEnd フックは async にしない（裏で動くフックは、Claude Code が終わるときに止められるため）。Claude Code は、SessionEnd フックが
 * 終わるのを、全部で 1.5 秒まで待つ（プラグインのフックの timeout では延ばせない）。見張り役は、つながればすぐ答える。
 *
 * データフォルダがないときは、何もしない。何も出力しない。どんなときも終了コード 0 で終わる。
 */
'use strict';

const fs = require('node:fs');
const { getDataDir } = require('./lib/paths');
const { endWork } = require('./engines/keeper-client');

function readHookInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function main() {
  const dataDir = getDataDir();
  if (!dataDir) return;
  const input = readHookInput();
  const session = typeof input.session_id === 'string' ? input.session_id : '';
  await endWork(dataDir, session);
}

main().catch(() => {
  // 何があっても、セッションの終わりは止めない
});
