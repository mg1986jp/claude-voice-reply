#!/usr/bin/env node
/**
 * UserPromptSubmit フック: 作業が始まったことを、使う声のエンジンの見張り役（engines/keeper.js）に知らせる
 *
 * hooks/hooks.json で UserPromptSubmit に async: true で登録する（入力を Claude に送るのを待たせない）。
 * 利用者が入力して送ったときに動き、次のことをする（engines/keeper-client.js）:
 *   - 取り残されたエンジン（見張り役が強制終了されて、動き続けているもの。Mac）があれば止め、終わるのを待つ（sweepOrphans()）。
 *     取り残しがポートで応答している間は、利用者が起動したエンジンと見分けられず、起動を頼めないため。ここで片付けておけば、
 *     読み上げのときに片付けてから起動し直すのを待たずに済む
 *   - 使う声のエンジンでない見張り役に、このセッションはもう使わないと知らせる（使う声が、ほかのエンジンの声や OS の声に変わったとき）
 *   - 使う声のエンジンの見張り役に、作業が始まったと知らせる（作業が終わるまで、止めるまでの時間を数えない）。
 *     見張り役がいなければ、setup で入れたエンジンのときだけ、見張り役ごと裏で起動する（起動し終わるのは待たない。
 *     Claude が返事を書いている間に起動が進み、返事が終わったときには、その声で読める）
 * 使う声のエンジンは、読み上げと同じく、VOICE_REPLY_ENGINE と選んだ声で決める（voices/index.js の chosenEngine()）。
 *
 * 読み上げがオフのとき、データフォルダがないとき、読み上げが動かない OS では、何もしない。
 * 何も出力しない（UserPromptSubmit フックの標準出力は、Claude に渡す文脈に足されるため）。どんなときも終了コード 0 で終わる。
 */
'use strict';

const fs = require('node:fs');
const { getDataDir } = require('./lib/paths');
const { isEnabled } = require('./lib/state');
const { readVoice } = require('./lib/voice-settings');
const { getOsVoice, chosenEngine } = require('./voices');
const { ORPHAN_WAIT_MS, beginWork, releaseOthers, sweepOrphans } = require('./engines/keeper-client');

function readHookInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function main() {
  // 入力を送った時刻（見張り役は、この時刻より前に終わった返事の知らせでは、この作業を終わらせない）
  const promptedAt = Date.now();
  const dataDir = getDataDir();
  if (!dataDir || !isEnabled(dataDir) || !getOsVoice()) return;
  const input = readHookInput();
  const session = typeof input.session_id === 'string' ? input.session_id : '';
  const choice = chosenEngine(process.env, readVoice(dataDir));
  await sweepOrphans(dataDir, ORPHAN_WAIT_MS);
  await releaseOthers(dataDir, choice?.engine.name ?? null, session);
  if (choice !== null) await beginWork(choice.engine, dataDir, process.env, session, promptedAt);
}

main().catch(() => {
  // 何があっても、入力の送信は止めない
});
