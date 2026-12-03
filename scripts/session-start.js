#!/usr/bin/env node
/**
 * SessionStart フック: 読み上げ用の要約（<speak>）の指示を Claude に渡す
 *
 * hooks/hooks.json で SessionStart に登録する（matcher なし）。新しいセッション、再開、/clear、
 * 圧縮、フォークのたびに動くので、圧縮や /clear のあとも指示が届く。
 * 指示の文章は prompts/speak.md に置き、ここでは読み込んで additionalContext として出すだけにする。
 *
 * 読み上げがオフのときは指示を渡さない（オンに切り替えたときは、toggle.js がその場で渡す）。
 *
 * 取り残されたエンジン（見張り役が強制終了されて、動き続けているもの。Mac だけ）があれば止める（engines/keeper-client.js の sweepOrphans()。
 * 止めるだけで、終わるのは待たない）。読み上げがオフのときも片付ける。
 *
 * どんなときも終了コード 0 で終わる。指示を読めないときは、何も出さずに終わる（Claude の動きを止めない）。
 */
'use strict';

const { getDataDir } = require('./lib/paths');
const { isEnabled } = require('./lib/state');
const { readSpeakPrompt } = require('./lib/prompts');
const { getOsVoice } = require('./voices');
const { sweepOrphans } = require('./engines/keeper-client');

async function main() {
  // データフォルダがないときや、OS に合う声がないときは、読み上げ（speak.js）も動かないので渡さない
  const dataDir = getDataDir();
  if (!dataDir || !getOsVoice()) return;
  await sweepOrphans(dataDir);
  if (!isEnabled(dataDir)) return;
  const prompt = readSpeakPrompt();
  if (!prompt) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: prompt },
  }));
}

main().catch(() => {
  // 何があってもセッションの開始は止めない
});
