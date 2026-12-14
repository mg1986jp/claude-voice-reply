#!/usr/bin/env node
/**
 * SessionStart フック: 読み上げ用の要約（<speak>）の指示を Claude に渡す。選んでいた声がなくなっていれば、1 行で知らせる
 *
 * hooks/hooks.json で SessionStart に登録する（matcher なし）。新しいセッション、再開、/clear、
 * 圧縮、フォークのたびに動くので、圧縮や /clear のあとも指示が届く。
 * 指示の文章は prompts/speak.md に置き、ここでは読み込んで additionalContext として出すだけにする。
 *
 * 読み上げがオフのときは指示を渡さない（オンに切り替えたときは、次の返事のときに渡る。toggle.js）。
 *
 * 選んでいた声がエンジンからなくなり、初期の声に戻したこと（voices/lost-voice.js）を、まだセッションの始めに出していなければ、
 * systemMessage（Claude Code が使う人に見せる 1 行。Claude には渡らない）で 1 回だけ出す。圧縮（source が compact）は、セッションの途中なので
 * 出さずに、次のセッションの始めに回す。読み上げがオフのときも出さない（オンにしたあとの、次のセッションの始めに出す）。
 *
 * 取り残されたエンジン（見張り役が強制終了されて、動き続けているもの。Mac だけ）があれば止める（engines/keeper-client.js の sweepOrphans()。
 * 止めるだけで、終わるのは待たない）。読み上げがオフのときも片付ける。
 *
 * どんなときも終了コード 0 で終わる。指示を読めないときは、何も出さずに終わる（Claude の動きを止めない）。
 */
'use strict';

const fs = require('node:fs');
const { getDataDir } = require('./lib/paths');
const { isEnabled } = require('./lib/state');
const { readSpeakPrompt } = require('./lib/prompts');
const { getOsVoice } = require('./voices');
const { LostVoicePlace, takeLostVoiceLine } = require('./voices/lost-voice');
const { sweepOrphans } = require('./engines/keeper-client');

/** 圧縮のときに動いたか（フックの入力の source）。入力を読めなければ、セッションの始めとして扱う */
function isCompaction() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'))?.source === 'compact';
  } catch {
    return false;
  }
}

async function main() {
  // データフォルダがないときや、OS に合う声がないときは、読み上げ（speak.js）も動かないので渡さない
  const dataDir = getDataDir();
  if (!dataDir || !getOsVoice()) return;
  await sweepOrphans(dataDir);
  if (!isEnabled(dataDir)) return;
  const prompt = readSpeakPrompt();
  const lostVoice = isCompaction() ? null : takeLostVoiceLine(dataDir, LostVoicePlace.SESSION);
  if (!prompt && lostVoice === null) return;
  process.stdout.write(JSON.stringify({
    ...(lostVoice === null ? {} : { systemMessage: lostVoice }),
    ...(prompt ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: prompt } } : {}),
  }));
}

main().catch(() => {
  // 何があってもセッションの開始は止めない
});
