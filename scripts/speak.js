#!/usr/bin/env node
/**
 * Stop フック: Claude Code の返事を声で読み上げる
 *
 * hooks/hooks.json で Stop に async: true で登録し、バックグラウンドで動作する。
 *
 * 返事に <speak> タグがあれば、コードの外にある最後の <speak> から </speak> まで（なければ最後まで）の要約だけを読む。
 * </speak> の後ろの文章は読まない。タグがなければ、全文からタグの文字と Markdown を除去して読む（lib/text.js を参照）。
 * 環境変数 AI_NAME に名前があれば、頭で「はい、（名前）です。」と名乗る（どの PC の Claude の返事かを聞き分けるため。lib/ai-name.js を参照）。
 * 作業の場所が分かれば、続けて「（場所）の作業です。」と読む（どの作業の返事かを聞き分けるため）。場所は、その返事で Claude が
 * 読んだり直したりしたファイル（PostToolUse フックの record-touched-file.js が書き留めたもの）から 1 つだけ選び、最後のフォルダの名前だけを
 * 読む（lib/touched-files.js を参照）。
 * 場所を決められないときや失敗したときは、場所を読まずに、そのまま読み上げる。
 *
 * 排他制御:
 *   同じタブ（同一セッション）→ 読んでいる本人が新しい返事に気づいて自分の声を止め、新しい方に差し替え
 *   別のタブ（別セッション）→ 順番待ち
 *   ほかのプロセスは止めない（手動の say なども一切触らない）
 *   声が読む区切り（OS の声は全体、エンジンの声は文）ごとに、文字数と声の速さから決めた時間の上限があり、超えたら自分の声を止める
 *   自分の声を止めても読み上げが終わらないときは、少し待って、ロックを返して終わる
 *
 * ターミナルでコピーしたら止める:
 *   読み上げの間だけ、クリップボードの変化と前に出ているアプリを見張り、ターミナルのアプリが前に出ているときにコピーされたら、
 *   自分の声を止める（その返事の残りは読まない）。見張りの準備ができてから（長くても 1 秒待って）読み始める。
 *   見張りは、読み終わったとき、途中で止めて終わるとき、シグナルを受けたときの
 *   どの終わり方でも止める（見張りの子プロセスを残さないため。lib/terminal-copy-watcher.js を参照）
 *
 * 声の選択:
 *   順番待ちに並ぶ前に、使う声のエンジンを用意する（voices/index.js の prepareVoice()）。setup で入れたエンジンが止まっていれば、
 *   見張り役（engines/keeper.js）ごと起動し、起動の途中なら、表の startWaitSeconds まで待つ。並ぶ前に待つのは、ほかのタブの読み上げを
 *   待たせないため。読み上げの間は、見張り役につながったままにする（見張り役は、読み上げの途中でエンジンを止めない）。
 *   声はロックを取ってから選ぶ（選んだ声のエンジンが動いていればその声、起動を待つ上限を超えたとき、動いていないときは OS の声。
 *   voices/index.js を参照）。
 *   見張り役のいないエンジン（利用者が起動したもの）に問い合わせるとき、ほかのタブがエンジンで音声を作っている最中だと、
 *   応答が遅れて OS の声に切り替わるおそれがあるため
 *
 * 作業が終わった知らせ:
 *   返事が終わったので、読み終わったら（読まなかったときも）、このセッションの作業が終わったと、見張り役に知らせる
 *   （engines/keeper-client.js の endWork()）。見張り役は、ほかのタブも作業していなければ、ここから止めるまでの時間を数える。
 *   知らせには返事が終わった時刻を付ける（読み上げの途中に次の入力を送ったとき、その作業を、前の返事の知らせで終わらせないため）
 *
 * 構成:
 *   lib/text.js          読む文章を作る（OS 非依存）
 *   lib/ai-name.js       頭で名乗る文（AI_NAME の名前と、作業の場所）を組み立てる（OS 非依存）
 *   lib/touched-files.js 触ったファイルの書き留めを取り出し、その返事の作業の場所を決める（OS 非依存）
 *   lib/work-place.js    触ったファイルから作業の場所を 1 つ決める（OS 非依存）
 *   lib/place-reading.js 作業の場所を読む文字（最後のフォルダの名前）に直す（OS 非依存）
 *   lib/speech-queue.js  mkdir ベースの排他制御（OS 非依存）
 *   lib/speech-limit.js  読み上げの時間の上限と、そのタイマー、止めるときの時間の決まり（OS 非依存）
 *   lib/sentences.js     読む文章を文に分ける（OS 非依存。エンジンの声が使う）
 *   lib/wav-player.js    WAV を鳴らす（OS ごとの鳴らし方。エンジンの声が使う）
 *   lib/terminal-copy-watcher.js  ターミナルでのコピーを見張る（OS ごとの見張り方）
 *   voices/              声ごとの読み上げ処理と、使う声の選択
 *
 * 読み上げがオフ（/voice-reply:toggle off）のときは、何もせずにすぐ終わる。
 * 順番待ちのあいだにオフにされたときも、順番が来た時点で確かめ直して、読まずに終わる。
 * 一時ファイル（順番待ちのファイル、触ったファイルの書き留め、最後に分かった場所）はプラグインのデータフォルダ（CLAUDE_PLUGIN_DATA）の
 * tmp/ に置き、読み上げの最後に、古くなったものを片付ける。
 * エンジンの声の WAV は audio/ に置き、鳴らし終えたらすぐに消す。
 * 声と速さの設定は voices/ の各ファイルを参照。Node の標準モジュールだけで動く（npm パッケージ不要）。
 */
'use strict';

const fs = require('node:fs');
const { buildSpeechText, extractLastTurnText } = require('./lib/text');
const { buildGreeting } = require('./lib/ai-name');
const { replyPlace, cleanupPlaceFiles } = require('./lib/touched-files');
const { SpeechQueue } = require('./lib/speech-queue');
const { getDataDir, getWorkDir } = require('./lib/paths');
const { voiceTimeLimitMs, SpeechLimitTimer, STOP_GRACE_MS } = require('./lib/speech-limit');
const { isEnabled } = require('./lib/state');
const { startTerminalCopyWatcher } = require('./lib/terminal-copy-watcher');
const { getOsVoice, prepareVoice, chooseVoice } = require('./voices');
const { endWork } = require('./engines/keeper-client');

function readHookInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

async function main() {
  // 返事が終わった時刻（見張り役は、この時刻より後に始まった作業（読み上げの途中に送った次の入力）を、この知らせでは終わらせない）
  const repliedAt = Date.now();
  const dataDir = getDataDir();
  // オフのときは、返事を読む前にすぐ終わる（見張り役は、オフになったことに自分で気づいて、エンジンを止める）
  if (!dataDir || !isEnabled(dataDir)) return;

  const input = readHookInput();
  if (!input) return;

  const sessionId = typeof input.session_id === 'string' ? input.session_id : '';

  // 読み上げが動かない OS では、何もせずに終わる（使う声を選ぶのは、ロックを取ってから）
  if (!getOsVoice()) return;
  try {
    await readReply(dataDir, input, sessionId, repliedAt);
  } finally {
    // 返事が終わった。読まなかったときも、このセッションの作業が終わったと、見張り役に知らせる
    await endWork(dataDir, sessionId, repliedAt);
  }
}

/** 返事を読み上げる。repliedAt は返事が終わった時刻 */
async function readReply(dataDir, input, sessionId, repliedAt) {
  const workDir = getWorkDir(dataDir);

  // その返事の作業の場所。返事の文章がなくて読まないときも、書き留めは先に取り出す（次の返事の分に混ざらないため）。
  // 順番待ちの前に決める（待っている間に、次の返事の書き留めが始まるため）
  const place = replyPlace(workDir, sessionId);

  let message = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  if (!message.trim()) {
    message = extractLastTurnText(typeof input.transcript_path === 'string' ? input.transcript_path : '');
  }
  if (!message.trim()) return;

  let speechText = buildSpeechText(message);
  if (!speechText) return;

  // 頭で、その PC の Claude の名前（AI_NAME）と、作業の場所を名乗る。どちらもなければ何も付けない。頭の文も、読み上げの時間の上限の見積もりに入る
  const greeting = buildGreeting(process.env.AI_NAME, place);
  if (greeting) speechText = `${greeting}\n\n${speechText}`;

  const queue = new SpeechQueue(sessionId, workDir);
  let voice = null;
  // ターミナルでのコピーの見張り。読み上げの間だけ動かす
  let copyWatcher = null;

  // 見張りを止め、ロックを返し、後片付けをして、すぐに終わる。process.exit() は finally を飛ばすため、必ずその直前で行う
  const finishNow = () => {
    copyWatcher?.stop();
    queue.release();
    queue.cleanupTempFiles();
    cleanupPlaceFiles(workDir);
    process.exit(0);
  };
  const handleSignal = () => {
    // エンジンの声は、止める命令の返事を待たずに終わってよい（このプロセスが終わると標準入力が閉じ、再生のプロセスが自分で音を止めて終わる。
    // lib/wav-player.js のやり取りの決まり）
    voice?.kill();
    finishNow();
  };
  process.on('SIGTERM', handleSignal);
  process.on('SIGINT', handleSignal);

  // 自分の声だけを止める。ふつうは声が止まると読み上げが終わり、finally でロックを返す。
  // 止めても STOP_GRACE_MS のうちに読み上げが終わらないときは、待つのをやめて、ロックを返して終わる。
  // 声を選んでいる最中に呼ばれたときは、選び終えても読まずに終わる
  let stopped = false;
  let graceTimer = null;
  const stopVoice = () => {
    stopped = true;
    voice?.kill();
    graceTimer ??= setTimeout(finishNow, STOP_GRACE_MS).unref();
  };
  // 読み上げが時間の上限を超えたら、自分の声を止める（声だけが固まったときに、ほかのタブを待たせ続けないため）
  const limitTimer = new SpeechLimitTimer(stopVoice);

  // 先に、この返事をタブの最新の返事として登録する（エンジンの用意を待つ間に、同じタブの次の返事が来て先に読み終わっても、
  // そのあとでこの古い返事を読まないため。追い越されていれば、acquire() が false を返す）
  queue.register();
  // 使う声のエンジンを用意する（止まっていれば起動し、起動の途中なら待つ。reject しない）。順番待ちに並ぶ前に行う（ほかのタブの読み上げを
  // 待たせない）。読み上げの間、見張り役につながったままにする
  const prepared = await prepareVoice(process.env, sessionId, repliedAt);
  try {
    if (!(await queue.acquire())) return;
    // 順番待ちのあいだにオフにされていたら、読まずに終わる（ロックは finally で返す）。
    // 読み始めたあとにオフにされた場合は、確かめ直さずに最後まで読む
    if (!isEnabled(dataDir)) return;
    // 同じタブの新しい返事が来たとき、またはロックを失ったとき（合図が途切れた間にほかのタブに取られたとき）は、自分の声を止める
    queue.startWatching(stopVoice);
    // ターミナルでコピーされたら、自分の声を止める（その返事の残りは読まない）。見張りが動かなくても、読み上げは続ける
    copyWatcher = startTerminalCopyWatcher(stopVoice);
    // 読み上げが動く OS であることは確かめてあるので、ここで声が見つからないことはない
    voice = await chooseVoice(process.env, prepared);
    // 見張りの準備ができてから読み始める（読み始めた直後のコピーを見逃さないため）。見張りの起動は、声を選ぶ間に進めておく。
    // 見張りが起動できない、落ちたときや、上限（READY_TIMEOUT_MS）を過ぎたときは、それ以上待たずに読む。
    // 読み上げが動く OS は、見張りも動く OS なので、copyWatcher は null にならない
    await copyWatcher.ready;
    if (stopped) return;
    // 時間の上限は、声が区切り（OS の声は全体、エンジンの声は文）に取りかかるたびに、その区切りの文字数と、
    // その区切りを読む声の速さから決め直す（エンジンの声から OS の声に切り替わったときは、OS の声の速さで決める）。
    // 順番待ちの時間は数えない。速さを見積もれない声では上限を設けない
    await voice.speak(speechText, {
      onSegment: (segment, segmentVoice) => limitTimer.restart(voiceTimeLimitMs(segmentVoice, segment)),
    });
  } finally {
    // 読み終わった（読まなかったときも）。見張り役は、このつながりが切れたら、作業が終わったものとする
    prepared.hold?.close();
    copyWatcher?.stop();
    limitTimer.clear();
    clearTimeout(graceTimer);
    queue.release();
    queue.cleanupTempFiles();
    cleanupPlaceFiles(workDir);
  }
}

main().catch(() => process.exit(0));
