/**
 * 見張り役（エンジン 1 つにつき 1 つ。scripts/engine-keeper.js が動かす）
 *
 * しばらく使わなければエンジンを止めるには、時間を数えて止める役が要る。エンジン自身は使われなくても止まらず、
 * 読み上げ（speak.js）は返事を読むときだけ動いて終わり、Claude Code を全部閉じると何も動かない。
 * そこで、エンジン 1 つにつき、小さな見張り役を 1 つ置く（issue #42）。見張り役は、エンジンを自分の子として起動し、止めるのもいつも見張り役。
 * 見張り役は、フックから切り離して起動される（engines/keeper-client.js）ので、Claude Code を全部閉じても残り、時間が来たらエンジンを止めて、自分も終わる。
 *
 * 流れ（run()）:
 *   1. 入っていて（engine-files.js の isInstalled()）、入れている途中でなく、読み上げがオンで、エンジンの URL を環境変数で変えていない
 *      ときだけ動く（canKeep()）。声を選ぶ画面から起動したとき（forPicker）は、読み上げがオフでも動く（#29。画面を開いたら、
 *      オン・オフに関係なく、入っているエンジンを全部起動する）。動かすエンジンの版は、scripts/engine-keeper.js が決める（表の版が入っていればそれ、新しい版に入れ替え終わる
 *      までは、入っている古い版。engine-files.js の runnableEngine()）。
 *   2. 待ち受けを始める（Mac は Unix ドメインソケット、Windows は名前付きパイプ。engine-files.js の keeperSocket）。待ち受けられるのは
 *      1 つだけなので、タブがいくつあっても、1 つのエンジンの見張り役は 1 つだけになる。ほかの見張り役が待ち受けていれば、何もせずに終わる。
 *      Mac では、強制終了された見張り役のソケットのファイルが残るので、つながらないことを確かめてから消して、待ち受ける。
 *      2 つの見張り役が同時に消して、両方が待ち受けることがないよう、ここまでを keeper.lock の印の中で行う（engine-files.js の acquireLockFile()）。
 *   3. 取り残されたエンジン（前の見張り役が強制終了されて、動き続けているもの。Mac）があれば止める（engines/keeper-record.js）。
 *   4. エンジンのポートを見る。表のエンジンが応答すれば、利用者が起動したもの（アプリ、手で起動するコマンド）か、ほかのデータフォルダの
 *      見張り役のものなので、起動も停止もせずに終わる（読み上げは、そのエンジンを使う）。ほかのものが応答したときも終わる。
 *      ポートが空くのを見てから起動するのは、エンジンが、起動の準備をすべて終えてからポートを取りにいくため
 *      （VOICEVOX ENGINE 0.26.2 で、ポートが使われていると、約 1.4 秒の準備のあとで終了コード 3 で終わった。2026-12-03 に Mac で確かめた）。
 *   5. エンジンを自分の子として起動し（engines/launched-engine.js。標準出力は捨て、標準エラー出力だけを engine.log に書く）、
 *      /version が応答するまで待つ。応答したら、ポートの uuid が表のエンジンかを確かめ、使う声を前もって読み込ませる
 *      （voices/engine-voice.js の preload()。どのエンジンでも行う。選んだ声がなくなっていれば、初期の声に戻す。voices/lost-voice.js）。ここまでが「起動している途中」（starting）。
 *   6. 動いている間（ready）は、命令を受け、使われなくなってからの時間を数える。
 *
 * 命令（1 つのつながりで、1 行の JSON を 1 つ受ける。答えも 1 行の JSON）:
 *   { type: 'status' }                    状態を返す（#status()）
 *   { type: 'begin', session, at }        作業が始まった（UserPromptSubmit フック）。作業が終わるまで、時間を数えない。
 *                                         at は入力を送った時刻（ミリ秒。ないときは、受けた時刻）
 *   { type: 'end', session, at }          作業が終わった（読み上げが終わった）。ほかのタブも作業していなければ、ここから時間を数える。
 *                                         このエンジンを使っていないセッションからは受けない（どのタブの返事でも、全部の見張り役に送られるため）。
 *                                         at は返事が終わった時刻で、それより後に始まった作業（読み上げの途中に送った次の入力）は終わらせない。
 *                                         at のない end（セッションが終わった）は、そのセッションの作業を終わらせる
 *   { type: 'hold', session, at }         読み上げの間、つながったままにする。begin と同じく作業中とし、つながりが切れたら end と同じにする
 *                                         （ただし、そのあとに begin が来ていれば、その作業は終わらせない）。at は返事が終わった時刻で、
 *                                         それより後に始まった作業（次の入力の begin が、hold より先に届いたとき）があれば、上書きも終わらせもしない。
 *                                         止めている途中なら、止め終えるまでつないでおく（読み上げは、切れたのを見てから起動し直す）。
 *                                         状態が変わるたびに、{ state } の行を送る。読み上げのプロセスが落ちても、OS がつながりを切るので残らない
 *   { type: 'release', session }          そのセッションは、もうこのエンジンを使わない（使う声が、ほかのエンジンの声に変わった）。
 *                                         ほかのタブが、作業中でなく、止めるまでの時間のうちにこのエンジンを使ってもいなければ、すぐ止める。
 *                                         このエンジンを使ったことのないセッションからも受ける（新しいタブで声を変えたときも、
 *                                         ほかに使っているタブがなければ止めるため）
 *   { type: 'stop', reason }              止める（/voice-reply:toggle off、声を選ぶ画面で声を決めたとき（ほかのエンジンを止めるときと、エンジンを
 *                                         立ち上げ直すとき。#79）。ほかのタブが使っていても止める）
 *   { type: 'pick' }                      声を選ぶ画面を開いている間、つながったままにする（#29。voice-picker.js が、engines/keeper-client.js の
 *                                         startEngines() でつなぐ）。つながっている間は、読み上げがオフでも、使われない時間が過ぎても止めず、
 *                                         stop を受けても、切れてから止める（release では止めない）。作業中としては数えない。
 *                                         切れたら、そこから止めるまでの時間を数える（読み上げがオフなら、次の時間の確かめで止める）。
 *                                         止めている途中なら、止め終えるまでつないでおく（画面は、切れたのを見てから起動し直す）。
 *                                         状態が変わるたびに、{ state } の行を送る。画面の係のプロセスが落ちても、OS がつながりを切るので残らない
 *
 * 時間の数え方:
 *   作業中のセッション（begin から end まで）も、読み上げ（hold）も、声を選ぶ画面（pick）もないときだけ、最後に使った時刻から、壁時計で数える
 *   （長いスリープから戻ったあとは、すぐ止まってよい）。止めるまでの時間は、表の idleMinutes（VOICE_REPLY_ENGINE_IDLE_MINUTES で変えられる）。
 *   end が来ないまま（Claude Code を閉じた、落ちた、Esc で作業を止めたなど）でも止まるよう、作業中の知らせは、begin から
 *   作業の上限の時間（VOICE_REPLY_ENGINE_MAX_WORK_MINUTES、初期値 60 分）が過ぎたら、作業が終わったものとする。
 *
 * 止めるとき:
 *   止めている途中も待ち受けを続け、エンジンが終わって記録を書いてから閉じる（#stop()）。
 *   止めることが決まっても、読み上げの途中（hold がある）か、声を選ぶ画面を開いている（pick がある）なら、切れてから止める。
 *   起動している途中なら、起動し終えてから止める
 *   （AivisSpeech Engine の初めての起動は、声やモデルを落としている途中なので、Windows の強制終了で壊さないため）。
 *   読み上げがオフになったとき（データフォルダの disabled）も、時間の確かめのついでに止める（toggle off の stop が、
 *   見張り役が待ち受けを始める前に届いたときのため）。ただし、声を選ぶ画面を開いている間は止めない。
 *   SIGTERM・SIGHUP・SIGINT を受けたら、すぐにエンジンを止めてから終わる。強制終了されたときは、Mac ではエンジンが取り残されるので、
 *   次の見張り役か、SessionStart か、読み上げが片付ける（engines/keeper-record.js）。Windows では、見張り役が終わると OS がエンジンも
 *   終わらせる。AivisSpeech Engine が起動の途中に動かす子のプロセスは、このジョブの外にあるかもしれないが、約 4.4 秒で自分で終わり、
 *   見張り役を強制終了したあとも残らなかった（2026-12-03 に Windows 11 で確かめた）。エンジンの版を上げたら確かめ直す。
 *
 * 記録（keeper.json）は engines/keeper-record.js。止めるまでの時間の初期値と、起動を待つ上限は、エンジンの表（engines/catalog.js）に書く。
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const { PortState, probeEngine, engineUrl } = require('./probe');
const { isInstalled, isInstalling, keeperSocketUsable, acquireLockFile, releaseLockFile } = require('./engine-files');
const { LaunchedEngine, STOP_TIMEOUT_MS } = require('./launched-engine');
const { logsToCheck } = require('./installer');
const { readRecord, writeRecord, processInfo, isOrphanedEngine, terminate } = require('./keeper-record');
const engineVoice = require('../voices/engine-voice');
const { createChosenVoice } = require('../voices/lost-voice');
const { readVoice } = require('../lib/voice-settings');
const { isEnabled } = require('../lib/state');

/** 見張り役の状態（命令の答えの state） */
const KeeperState = Object.freeze({
  STARTING: 'starting',
  READY: 'ready',
  STOPPING: 'stopping',
});

/** 作業中の知らせの上限（分）の初期値 */
const DEFAULT_MAX_WORK_MINUTES = 60;
/** 止めるまでの時間と、作業中の知らせの上限に書ける範囲（分） */
const MINUTES_MIN = 1;
const MINUTES_MAX = 24 * 60;
/** 時間を確かめる間隔 */
const CHECK_INTERVAL_MS = 5 * 1000;
/** 起動してから /version が応答するまで待つ上限（初めての起動で、声やモデルを落とすエンジンがあるので、入れる処理と同じにする） */
const START_TIMEOUT_MS = 5 * 60 * 1000;
/** /version を問い合わせる間隔 */
const POLL_INTERVAL_MS = 250;
/** /version の 1 回の問い合わせを待つ上限 */
const VERSION_TIMEOUT_MS = 1500;
/** ほかの見張り役が待ち受けているかを確かめるとき、つながるのを待つ上限 */
const CONNECT_TIMEOUT_MS = 1000;
/** つながってから、命令の行が届くまで待つ上限 */
const REQUEST_TIMEOUT_MS = 5 * 1000;
/** 命令の 1 行の長さの上限（文字） */
const MAX_REQUEST_CHARS = 4096;
/** 止める理由として受ける文の長さの上限（文字） */
const MAX_REASON_CHARS = 200;
/** 取り残されたエンジンに SIGTERM を送ってから、終わるのを待つ上限。過ぎたら SIGKILL を送る */
const ORPHAN_STOP_MS = STOP_TIMEOUT_MS;
/** 見張り役が受けたら、エンジンを止めて終わるシグナル */
const STOP_SIGNALS = ['SIGTERM', 'SIGHUP', 'SIGINT'];
/** scripts/engine-keeper.js の引数で、声を選ぶ画面から起動したことを示すもの（読み上げがオフでも動く。ファイルの頭の流れの 1） */
const FOR_PICKER_ARG = '--for-picker';

/** 分の設定。MINUTES_MIN〜MINUTES_MAX の数でなければ fallback（設定がないときは NaN になり、fallback を使う） */
function parseMinutes(value, fallback) {
  const minutes = Number.parseFloat(value);
  return Number.isFinite(minutes) && minutes >= MINUTES_MIN && minutes <= MINUTES_MAX ? minutes : fallback;
}

/**
 * 止めるまでの時間と、作業中の知らせの上限（分）
 *   VOICE_REPLY_ENGINE_IDLE_MINUTES      使われなくなってから止めるまで。どのエンジンもまとめて変える（初期値は表の idleMinutes）
 *   VOICE_REPLY_ENGINE_MAX_WORK_MINUTES  作業が始まった知らせを、作業が終わった知らせが来なくても、終わったものとするまで（初期値 60）
 */
function keeperMinutes(engine, env) {
  return {
    idle: parseMinutes(env.VOICE_REPLY_ENGINE_IDLE_MINUTES, engine.idleMinutes),
    maxWork: parseMinutes(env.VOICE_REPLY_ENGINE_MAX_WORK_MINUTES, DEFAULT_MAX_WORK_MINUTES),
  };
}

/** 命令の時刻（at。送った側が、入力を送った時刻や、返事が終わった時刻）。数でないとき、ないときは null */
function requestTime(request) {
  return Number.isFinite(request.at) ? request.at : null;
}

/** ms ミリ秒待つ */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** /version が応答するか */
async function respondsToVersion(engine) {
  try {
    const response = await fetch(`${engineUrl(engine)}/version`, { signal: AbortSignal.timeout(VERSION_TIMEOUT_MS) });
    await response.arrayBuffer();
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * address で、ほかの見張り役が待ち受けているか。つながれば true、つながらなければ false。
 * 時間内につながりも断りもしないときは、待ち受けているものとする（動いているかもしれない見張り役のソケットを消さないため）
 */
function isListening(address) {
  return new Promise((resolve) => {
    const socket = net.createConnection(address);
    const finish = (listening) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(listening);
    };
    const timer = setTimeout(() => finish(true), CONNECT_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * エンジンが終わったときの様子（launched-engine.js の ExitInfo）の文。
 * Windows では、止めるときの強制終了でも signal が SIGTERM と出るので、止めたかは stopRequested で見る（signal から読み取らない）
 */
function exitText(info) {
  if (info.error !== null) return `起動できなかった（${info.error.message}）`;
  if (info.stopRequested) {
    return info.forced ? `止めた（${STOP_TIMEOUT_MS / 1000} 秒たっても終わらなかったので、強制的に終わらせた）` : '止めた';
  }
  if (info.signal !== null) return `シグナル ${info.signal} で終わった`;
  return `終了コード ${info.code} で終わった`;
}

/** 1 行の JSON を送り、つながりを閉じる */
function reply(socket, message) {
  socket.end(`${JSON.stringify(message)}\n`);
}

/** 1 行の JSON を送る（つながりは閉じない） */
function send(socket, message) {
  socket.write(`${JSON.stringify(message)}\n`);
}

class EngineKeeper {
  #engine;
  #paths;
  #dataDir;
  #env;
  #minutes;
  #platform;
  #server = null;
  #launched = null;
  #state = KeeperState.STARTING;
  /** 作業中のセッションと、その作業（始まった時刻 since と、作業ごとの番号 id） */
  #work = new Map();
  /** 作業に付けた番号の最後（hold が、自分の始めた作業だけを終わらせるため） */
  #lastWorkId = 0;
  /** このエンジンを使ったセッションと、最後に使った時刻（end を受けるか、release のときに、ほかのタブが使っているかを見る） */
  #lastUse = new Map();
  /** 読み上げの間つながっている hold のつながり */
  #holds = new Set();
  /** 声を選ぶ画面を開いている間つながっている pick のつながり */
  #picks = new Set();
  /** 最後に使われた時刻（作業の始まりと終わり、作業中の知らせの上限が過ぎたとき） */
  #lastActivity = Date.now();
  /** 止めることが決まった理由（読み上げや起動が終わるのを待っている間）。決まっていなければ null */
  #pendingStop = null;
  #timer = null;
  #record = null;
  #readyAt = null;
  /** 見張りを終えたことを run() に知らせる（run() が決める） */
  #onFinished = null;

  /**
   * @param {object} engine   表のエンジン
   * @param {object} paths    engine-files.js の enginePaths() が返すもの
   * @param {string} dataDir  データフォルダ
   * @param {object} env      環境変数（起動したフックから受け継いだもの）
   */
  constructor(engine, paths, dataDir, env, platform = process.platform) {
    this.#engine = engine;
    this.#paths = paths;
    this.#dataDir = dataDir;
    this.#env = env;
    this.#minutes = keeperMinutes(engine, env);
    this.#platform = platform;
  }

  /**
   * 見張る。動かせないとき、ほかの見張り役がいるときはすぐに、動かしたときはエンジンを止めてから resolve する（reject しない）。
   * 見張っている間だけ、シグナル（STOP_SIGNALS）を受ける
   * @param {string} session  起動を頼んだセッション（作業中として数える）。ないときは ''（読み上げから起動したとき、声を選ぶ画面から全部起動したときなど）
   * @param {{ forPicker?: boolean }} options  forPicker は、声を選ぶ画面から起動したか（読み上げがオフでも動く）
   */
  async run(session = '', { forPicker = false } = {}) {
    if (!this.#canKeep(forPicker) || !(await this.#listen())) return;
    const finished = new Promise((resolve) => {
      this.#onFinished = resolve;
    });
    if (session !== '') this.#beginWork(session);
    const onSignal = (signal) => this.#stop(`見張り役が ${signal} を受けた`);
    for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
    this.#launch().catch((err) => this.#stop(`思いがけない失敗（${err.message}）`));
    await finished;
    for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
  }

  /** 思いがけない失敗で落ちる直前に呼ぶ。エンジンをすぐに止める（終わるのを待たない） */
  abort() {
    this.#launched?.killNow();
  }

  /** 見張り役が動けるか（ファイルの頭の流れの 1）。forPicker は、声を選ぶ画面から起動したか */
  #canKeep(forPicker) {
    return (
      isInstalled(this.#paths, this.#engine) &&
      !isInstalling(this.#paths) &&
      (forPicker || isEnabled(this.#dataDir)) &&
      keeperSocketUsable(this.#paths) &&
      !engineVoice.usesCustomUrl(this.#engine, this.#env)
    );
  }

  /** 待ち受けを始める（流れの 2）。待ち受けられたら true。ほかの見張り役が待ち受けているとき、待ち受けられないときは false */
  async #listen() {
    let locked;
    try {
      locked = acquireLockFile(this.#paths.keeperLock);
    } catch {
      return false;
    }
    if (!locked) return false;
    let server = null;
    try {
      server = await this.#openServer();
    } catch {
      // 待ち受けを始められなかった（残ったソケットのファイルを消せなかったなど）
    }
    try {
      releaseLockFile(this.#paths.keeperLock);
    } catch {
      // 印を消せなくても、印の pid のプロセス（この見張り役）が終われば、次の見張り役が回収する
    }
    if (server === null) return false;
    server.on('error', () => {});
    this.#server = server;
    return true;
  }

  /** 待ち受けを始める（#listen() が、見張り役の印を持っている間に呼ぶ）。ほかの見張り役が待ち受けているとき、始められなかったときは null */
  async #openServer() {
    if (await isListening(this.#paths.keeperSocket)) return null;
    // Mac で、強制終了された見張り役が残したソケットのファイル（つながらない）を消す。Windows のパイプは、見張り役が終われば消える
    if (this.#platform !== 'win32') fs.rmSync(this.#paths.keeperSocket, { force: true });
    const server = net.createServer((socket) => this.#accept(socket));
    const listening = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(this.#paths.keeperSocket, () => resolve(true));
    });
    return listening ? server : null;
  }

  /** 流れの 3〜5。どこで失敗しても、#stop() で終わる */
  async #launch() {
    await this.#stopOrphan();
    const port = await probeEngine(this.#engine);
    if (port !== PortState.NONE) {
      const reason =
        port === PortState.RUNNING
          ? `ポート ${this.#engine.port} で、ほかで起動した ${this.#engine.displayName} が動いていたので、起動しなかった（読み上げはそれを使う）`
          : `ポート ${this.#engine.port} をほかのものが使っていたので、起動しなかった`;
      await this.#stop(reason);
      return;
    }
    if (this.#state === KeeperState.STOPPING) return;
    this.#launched = new LaunchedEngine(this.#engine, this.#paths);
    this.#launched.exited.then((info) => this.#engineExited(info));
    const enginePid = this.#launched.pid ?? null;
    this.#writeRecord({
      engine: this.#engine.name,
      keeperPid: process.pid,
      enginePid,
      engineStartedAt: enginePid === null ? null : (processInfo(enginePid, this.#platform)?.startedAt ?? null),
      executable: this.#paths.executable,
      port: this.#engine.port,
      state: 'starting',
      idleMinutes: this.#minutes.idle,
      startedAt: new Date().toISOString(),
      readyAt: null,
      endedAt: null,
      endReason: null,
    });
    if (!(await this.#waitUntilReady())) return;
    if ((await probeEngine(this.#engine)) !== PortState.RUNNING) {
      await this.#stop(`ポート ${this.#engine.port} で応答したのが ${this.#engine.displayName} ではなかった（/engine_manifest の uuid が違う）`);
      return;
    }
    // 選んだ声が、エンジンからなくなっていれば（エンジンは起動のときに、声を自分で消すことがある）、ここで初期の声に戻す（voices/lost-voice.js）
    await createChosenVoice(this.#engine, this.#env, this.#dataDir, readVoice(this.#dataDir)).preload();
    if (this.#state === KeeperState.STOPPING) return;
    this.#readyAt = new Date().toISOString();
    this.#lastActivity = Date.now();
    this.#setState(KeeperState.READY);
    this.#writeRecord({ state: 'ready', readyAt: this.#readyAt });
    this.#timer = setInterval(() => this.#check(), CHECK_INTERVAL_MS);
    this.#stopIfPending();
  }

  /** 取り残されたエンジン（Mac）があれば止める（流れの 3）。この見張り役が待ち受けているので、記録のエンジンに見張り役はいない */
  async #stopOrphan() {
    const record = readRecord(this.#paths);
    if (!isOrphanedEngine(record, this.#paths, this.#platform)) return;
    if (await terminate(record.enginePid, ORPHAN_STOP_MS)) return;
    try {
      process.kill(record.enginePid, 'SIGKILL');
    } catch {
      // もう終わった
    }
  }

  /** /version が応答するまで待つ。応答したら true。エンジンが終わった、止めることになった、時間が来たときは false（時間が来たときは止める） */
  async #waitUntilReady() {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.#state === KeeperState.STOPPING) return false;
      if (await respondsToVersion(this.#engine)) return this.#state !== KeeperState.STOPPING;
      await sleep(POLL_INTERVAL_MS);
    }
    await this.#stop(`${this.#engine.displayName} が ${START_TIMEOUT_MS / 60000} 分たっても応答しなかった。${this.#logs()}を確かめる`);
    return false;
  }

  /** 起動に失敗したときに確かめるログの文 */
  #logs() {
    return logsToCheck(this.#engine, this.#paths, this.#platform);
  }

  /** エンジンが終わった（止めたときも）。止めている途中でなければ、見張り役も終わる */
  #engineExited(info) {
    if (this.#state === KeeperState.STOPPING) return;
    const reason =
      this.#readyAt === null
        ? `${this.#engine.displayName} が起動の途中で${exitText(info)}。${this.#logs()}を確かめる`
        : `${this.#engine.displayName} が${exitText(info)}`;
    this.#stop(reason);
  }

  /** つながりを受け、1 行の命令を読む */
  #accept(socket) {
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end === -1) {
        if (buffer.length > MAX_REQUEST_CHARS) socket.destroy();
        return;
      }
      socket.off('data', onData);
      socket.setTimeout(0);
      let request;
      try {
        request = JSON.parse(buffer.slice(0, end));
      } catch {
        socket.destroy();
        return;
      }
      this.#handle(request, socket);
    };
    socket.on('data', onData);
  }

  /** 命令を行う（ファイルの頭の「命令」） */
  #handle(request, socket) {
    const session = typeof request?.session === 'string' ? request.session : '';
    switch (request?.type) {
      case 'status':
        reply(socket, this.#status());
        return;
      case 'begin':
        this.#beginWork(session, requestTime(request) ?? Date.now());
        reply(socket, { state: this.#state });
        return;
      case 'end': {
        const before = requestTime(request) ?? Infinity;
        this.#endWork(session, (work) => work.since <= before);
        reply(socket, { state: this.#state });
        return;
      }
      case 'hold':
        this.#hold(session, socket, requestTime(request) ?? Infinity);
        return;
      case 'release':
        reply(socket, { state: this.#state, stopping: this.#release(session) });
        return;
      case 'stop':
        this.#requestStop(typeof request.reason === 'string' ? request.reason.slice(0, MAX_REASON_CHARS) : 'ほかの処理から止めるように頼まれた');
        reply(socket, { state: this.#state });
        return;
      case 'pick':
        this.#pick(socket);
        return;
      default:
        socket.destroy();
    }
  }

  /** 状態（status の答え） */
  #status() {
    const idle = this.#state === KeeperState.READY && !this.#inUse();
    return {
      state: this.#state,
      engine: this.#engine.name,
      keeperPid: process.pid,
      enginePid: this.#launched?.pid ?? null,
      idleMinutes: this.#minutes.idle,
      maxWorkMinutes: this.#minutes.maxWork,
      working: this.#work.size,
      holds: this.#holds.size,
      picks: this.#picks.size,
      idleSeconds: idle ? Math.floor((Date.now() - this.#lastActivity) / 1000) : null,
      readyAt: this.#readyAt,
    };
  }

  /** 作業が始まった（since は始まった時刻）。作業の番号を返す（止めている途中は受けず、null を返す） */
  #beginWork(session, since = Date.now()) {
    if (this.#state === KeeperState.STOPPING) return null;
    const id = ++this.#lastWorkId;
    const now = Date.now();
    this.#work.set(session, { since, id });
    this.#lastUse.set(session, now);
    this.#lastActivity = now;
    return id;
  }

  /**
   * 作業が終わった。このエンジンを使っていないセッションからは受けない（時間を数え直さない）。
   * そのセッションの作業は、ended(作業) が true のときだけ終わらせる（終わったのが、そのあとに始まった作業でないとき）
   */
  #endWork(session, ended) {
    if (!this.#lastUse.has(session)) return;
    const now = Date.now();
    const work = this.#work.get(session);
    if (work !== undefined && ended(work)) this.#work.delete(session);
    this.#lastUse.set(session, now);
    this.#lastActivity = now;
  }

  /**
   * 読み上げの間、つながったままにする。つながりが切れたら作業が終わったものとし、止めることが決まっていれば止める。
   * 止めている途中なら、stopping を知らせ、止め終えるまでつないでおく（読み上げは、切れたのを見てから起動し直す）。
   * at は返事が終わった時刻。読み上げは、エンジンの用意（取り残しの片付けなど）を待ってから hold を送るので、その間に
   * 次の入力の begin が先に届いていれば（作業が at より後に始まっていれば）、その作業を上書きせず、hold が切れても終わらせない
   */
  #hold(session, socket, at) {
    if (this.#state === KeeperState.STOPPING) {
      this.#holds.add(socket);
      send(socket, { state: this.#state });
      return;
    }
    const current = this.#work.get(session);
    const id = current !== undefined && current.since > at ? null : this.#beginWork(session);
    this.#holds.add(socket);
    send(socket, { state: this.#state });
    socket.once('close', () => {
      this.#holds.delete(socket);
      // 読み上げの途中に、同じセッションの次の作業（begin）が始まっていれば、その作業は終わらせない
      this.#endWork(session, (work) => work.id === id);
      this.#stopIfPending();
    });
  }

  /**
   * 声を選ぶ画面を開いている間、つながったままにする（ファイルの頭の「命令」の pick）。つながりが切れたら、そこから止めるまでの時間を数え、
   * 止めることが決まっていれば止める。止めている途中なら、stopping を知らせ、止め終えるまでつないでおく
   */
  #pick(socket) {
    this.#picks.add(socket);
    send(socket, { state: this.#state });
    socket.once('close', () => {
      this.#picks.delete(socket);
      this.#lastActivity = Date.now();
      this.#stopIfPending();
    });
  }

  /** 使われている途中か（作業中のセッション、読み上げの hold、声を選ぶ画面の pick のどれかがある） */
  #inUse() {
    return this.#work.size > 0 || this.#holds.size > 0 || this.#picks.size > 0;
  }

  /**
   * そのセッションは、もうこのエンジンを使わない。ほかのタブが作業中でなく、止めるまでの時間のうちに使ってもいなければ、止める
   * （読み上げの途中なら、読み終わってから）。声を選ぶ画面を開いている間は止めない。
   * このエンジンを使ったことのないセッションからも受ける。止めることにしたら true
   */
  #release(session) {
    if (this.#state === KeeperState.STOPPING) return false;
    this.#work.delete(session);
    this.#lastUse.delete(session);
    const now = Date.now();
    const idleMs = this.#minutes.idle * 60 * 1000;
    const othersUse =
      this.#work.size > 0 || this.#picks.size > 0 || [...this.#lastUse.values()].some((time) => now - time < idleMs);
    if (othersUse) return false;
    this.#requestStop('使う声が、ほかのエンジンの声に変わった');
    return true;
  }

  /** 止めることを決める。読み上げの途中、声を選ぶ画面を開いている途中、起動している途中なら、終わってから止める */
  #requestStop(reason) {
    if (this.#state === KeeperState.STOPPING) return;
    this.#pendingStop ??= reason;
    this.#stopIfPending();
  }

  /** 止めることが決まっていて、動いていて（起動し終えていて）、読み上げの途中でも、声を選ぶ画面を開いている途中でもなければ止める */
  #stopIfPending() {
    if (this.#pendingStop !== null && this.#state === KeeperState.READY && this.#holds.size === 0 && this.#picks.size === 0) {
      this.#stop(this.#pendingStop);
    }
  }

  /** 時間を確かめる（CHECK_INTERVAL_MS ごと） */
  #check() {
    const now = Date.now();
    const maxWorkMs = this.#minutes.maxWork * 60 * 1000;
    const idleMs = this.#minutes.idle * 60 * 1000;
    for (const [session, { since }] of this.#work) {
      if (now - since < maxWorkMs) continue;
      // 作業が終わった知らせが来ないまま、上限が過ぎた。ここから時間を数える
      this.#work.delete(session);
      this.#lastActivity = now;
    }
    for (const [session, time] of this.#lastUse) {
      if (!this.#work.has(session) && now - time >= idleMs) this.#lastUse.delete(session);
    }
    // 声を選ぶ画面を開いている間は、読み上げがオフでも止めない（画面を閉じたら、次の確かめで止める）
    if (this.#picks.size === 0 && !isEnabled(this.#dataDir)) this.#requestStop('読み上げがオフになった');
    if (this.#state !== KeeperState.READY || this.#inUse()) return;
    if (now - this.#lastActivity >= idleMs) this.#stop(`${this.#minutes.idle} 分のあいだ使われなかった`);
  }

  /** 状態を変え、hold と pick のつながりに知らせる */
  #setState(state) {
    this.#state = state;
    for (const socket of this.#holds) send(socket, { state });
    for (const socket of this.#picks) send(socket, { state });
  }

  /** 見張り役の記録に fields を足して書く */
  #writeRecord(fields) {
    this.#record = { ...this.#record, ...fields };
    writeRecord(this.#paths, this.#record);
  }

  /**
   * エンジンを止めて（終わるのを待って）、記録を書いてから、待ち受けを閉じ、hold を切って、見張り役を終える。2 回目からは何もしない。
   * 止めている途中も待ち受けを続ける（止めている途中のエンジンがポートで応答している間に、読み上げやフックが、見張り役のいない
   * 利用者のエンジンと読み違えないため。ほかの見張り役が待ち受けて、同じ記録を書くこともない）
   */
  async #stop(reason) {
    if (this.#state === KeeperState.STOPPING) return;
    this.#setState(KeeperState.STOPPING);
    clearInterval(this.#timer);
    let endReason = reason;
    if (this.#launched !== null) {
      await this.#launched.stop();
      const info = await this.#launched.exited;
      if (info.forced) endReason = `${reason}（${exitText(info)}）`;
    }
    // 起動する前に終わったとき（ポートでほかのものが動いていたなど）は、前の見張り役の記録を、この見張り役の記録で置き換える
    this.#writeRecord({
      ...(this.#record === null ? { engine: this.#engine.name, keeperPid: process.pid, port: this.#engine.port } : {}),
      state: this.#readyAt === null ? 'failed' : 'stopped',
      enginePid: null,
      endedAt: new Date().toISOString(),
      endReason,
    });
    this.#server.close();
    for (const socket of this.#holds) socket.destroy();
    for (const socket of this.#picks) socket.destroy();
    this.#onFinished();
  }
}

module.exports = { EngineKeeper, KeeperState, FOR_PICKER_ARG, keeperMinutes, isListening };
