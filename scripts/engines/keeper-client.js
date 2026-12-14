/**
 * 見張り役（engines/keeper.js）を呼ぶ部品。命令を送る、見張り役を起動する、取り残されたエンジンを片付ける
 *
 * 呼ぶところ:
 *   UserPromptSubmit フック（work-start.js）   beginWork()     作業が始まったと知らせる。止まっていれば、見張り役ごと裏で起動する（起動し終わるのは待たない）
 *                                              releaseOthers() 使う声のエンジンでない見張り役に、このセッションはもう使わないと知らせる
 *                                              sweepOrphans()（取り残されたエンジンを片付ける。Mac。起動を頼む前に、止まるまで待つ）
 *   読み上げ（speak.js）                       holdEngine()    読み上げの間、使う声のエンジンの見張り役につながったままにする。
 *                                                              止まっていれば起動し、起動の途中なら、表の startWaitSeconds まで待つ
 *                                              releaseOthers()、endWork()（作業が終わったと、すべての見張り役に知らせる）、
 *                                              sweepOrphans()（取り残されたエンジンを片付ける。Mac）
 *   /voice-reply:toggle off（toggle.js）       stopAll()       すべての見張り役に、止めるように頼む（読み上げの途中なら、読み終わってから止まる）
 *   SessionStart（session-start.js）           sweepOrphans()
 *   SessionEnd（session-end.js）               endWork()       読み上げの知らせが、Claude Code を閉じたときに止められて届かなかったときのため
 *   setup の一覧と status（setup.js）          keeperStatus()
 *   声を選ぶ画面の係（voice-picker.js。#29）  startEngines()  渡したエンジンを、渡した順に 1 つずつ起動する（両方を起動するときは、
 *                                                              AivisSpeech Engine を先に渡す。startEngines() の説明）。読み上げがオフでも起動する。
 *                                                              エンジンごとに、起動し終わるのを待て、画面を開いている間、見張り役に
 *                                                              つながったままにする（pick。つながっている間は、オフでも時間でも止まらない）
 *                                              keepOnly()      指定したエンジンを残し、ほかの見張り役に止めるように頼む（ほかのタブが使っていても止める）
 *                                              restartEngine() 見張り役が起動したエンジンを、止め終えてから起動し直す（声を決めたあとに、使わない
 *                                                              声のモデルの分のメモリを空けるため。#79）
 *
 * beginWork() と holdEngine() は、入っている版と表の版を比べ、プラグインの更新で表の版が上がっていれば（表の版のほうが新しいときだけ。
 * 表の版より新しい版か、比べられない版が入っていれば、入れ替えない。issue #58）、入れ替えの処理
 * （setup-worker.js の replace。engines/replacer.js）を裏で起動する。見張り役を起動する前は startReplaceIfNeeded()、見張り役がもう
 * 動いているときは startReplaceIfOutdated()（state.json の版と表の版だけを比べる）。見張り役は、入れ替え終わるまで、入っている古い版を
 * 起動する（engine-files.js の runnableEngine()）。
 * 自動で起動するのは、setup で入れたエンジン（データフォルダの engines/ の中）だけ（canAutoStart()）。
 * ポートでエンジンが応答するのに見張り役につながらなければ、利用者が起動したエンジン（アプリ、手で起動するコマンド）か、
 * ほかのデータフォルダ（--plugin-dir とインストールしたプラグイン）の見張り役のエンジンなので、起動も停止もしない。
 * どの部品も reject しない（見張り役につながらない、起動できないときは、null や false で答える）。
 */
'use strict';

const childProcess = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { ENGINES } = require('./catalog');
const { platformOf } = require('./platforms');
const { PortState, probeEngine } = require('./probe');
const { enginePaths, keeperSocketUsable, runnableEngine, isInstalling, isAlive } = require('./engine-files');
const { readRecord, writeRecord, isOrphanedEngine, terminate } = require('./keeper-record');
const { KeeperState, FOR_PICKER_ARG } = require('./keeper');
const { replaceNeeded, replaceNeededWhileRunning } = require('./replacer');
const engineVoice = require('../voices/engine-voice');

const KEEPER = path.join(__dirname, '..', 'engine-keeper.js');
const WORKER = path.join(__dirname, '..', 'setup-worker.js');

/** 見張り役につながり、答えが届くまで待つ上限 */
const REQUEST_TIMEOUT_MS = 3 * 1000;
/** 起動した見張り役が、待ち受けを始めるまで待つ上限 */
const LISTEN_WAIT_MS = 5 * 1000;
/** 見張り役が止め終わったかを確かめ直す間隔（restartEngine()） */
const STOP_POLL_MS = 250;
/** 起動した見張り役に、つながるかを確かめ直す間隔 */
const LISTEN_POLL_MS = 50;
/** startEngines() で、エンジンごとに起動し終わるのを待つ上限（見張り役が /version を待つ 5 分と、前もって読み込む 1 分） */
const START_ALL_WAIT_MS = 6 * 60 * 1000;
/** 見張り役が止めている途中のとき、止め終わるのを待つ上限（見張り役は、エンジンが終わるのを最長 15 秒待つ） */
const STOPPING_WAIT_MS = 20 * 1000;
/**
 * 入力を送ったときと読み上げの前に、取り残されたエンジンを止めてから、終わるのを待つ上限（そのあとで、同じエンジンを起動し直すため。
 * 取り残しがポートで応答している間は、利用者のエンジンと見分けられず、起動を頼めない）
 */
const ORPHAN_WAIT_MS = 5 * 1000;

/**
 * hold のつながりで、見張り役がもういない（つながりが切れた）ときの状態。見張り役の状態（KeeperState）に足して使う
 */
const GONE = 'gone';

/**
 * startEngines() の結果
 *   ready          見張り役が起動したエンジンが動いている
 *   running        利用者が起動したエンジン（アプリなど）が、ポートで動いている（見張り役は起動しない）
 *   not-installed  入っていない（setup で入れていない）
 *   port-in-use    エンジンのポートを、ほかのものが使っている（表のエンジンではないものが応答した）
 *   failed         起動できなかった（理由は、見張り役の記録 keeper.json）
 *   unavailable    入れている途中、URL を変えている、ソケットのパスが長すぎるなどで、自動では起動できない
 *   cancelled      起動し終わる前に、取りやめた（startEngines() の signal）
 */
const StartResult = Object.freeze({
  READY: 'ready',
  RUNNING: 'running',
  NOT_INSTALLED: 'not-installed',
  PORT_IN_USE: 'port-in-use',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
  CANCELLED: 'cancelled',
});

/** ms ミリ秒待つ */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 1 行の JSON を読む。読めなければ null */
function parseLine(line) {
  try {
    const message = JSON.parse(line);
    return message !== null && typeof message === 'object' ? message : null;
  } catch {
    return null;
  }
}

/** address につなぐ。timeoutMs のうちにつながらなければ null */
function connect(address, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.createConnection(address);
    const finish = (connected) => {
      clearTimeout(timer);
      socket.removeAllListeners('connect');
      socket.removeAllListeners('error');
      if (!connected) socket.destroy();
      resolve(connected ? socket : null);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * つながりに命令を送り、届いた行を 1 行ずつ onLine に渡す。onLine が true を返すか、つながりが切れたら（onClose）終える
 * @param {net.Socket} socket
 * @param {object} message
 */
function exchange(socket, message, onLine, onClose) {
  socket.setEncoding('utf8');
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk;
    let end = buffer.indexOf('\n');
    while (end !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      onLine(parseLine(line));
      end = buffer.indexOf('\n');
    }
  });
  socket.on('error', () => {});
  socket.on('close', onClose);
  socket.write(`${JSON.stringify(message)}\n`);
}

/** 見張り役に 1 つの命令を送り、答え（1 行の JSON）を返す。見張り役がいない、時間内に答えがないときは null */
async function request(paths, message, timeoutMs = REQUEST_TIMEOUT_MS) {
  const socket = await connect(paths.keeperSocket, Math.min(timeoutMs, REQUEST_TIMEOUT_MS));
  if (socket === null) return null;
  return new Promise((resolve) => {
    let done = false;
    const finish = (answer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    exchange(socket, message, finish, () => finish(null));
  });
}

/**
 * 見張り役につながったままにするもの（読み上げの間の hold は holdEngine() が、声を選ぶ画面を開いている間の pick は startEngines() が返す）。
 * state は見張り役の状態（starting、ready、stopping）か、見張り役がいなくなったら gone
 */
class EngineHold {
  #socket;
  #state;
  #listeners = new Set();

  constructor(socket, state) {
    this.#socket = socket;
    this.#state = state;
  }

  /** 見張り役から届いた行と、つながりが切れたことを受ける（openHold() がつなぐ） */
  update(state) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** 今の状態 */
  get state() {
    return this.#state;
  }

  /** 起動し終わるか（ready）、止まるか（stopping、gone）、timeoutMs が過ぎるまで待ち、そのときの状態を返す */
  waitReady(timeoutMs) {
    return this.#waitFor((state) => state !== KeeperState.STARTING, timeoutMs);
  }

  /** 見張り役がいなくなる（つながりが切れる）か、timeoutMs が過ぎるまで待ち、そのときの状態を返す */
  waitGone(timeoutMs) {
    return this.#waitFor((state) => state === GONE, timeoutMs);
  }

  /** 読み上げが終わった（声を選ぶ画面を閉じた）。つながりを切る（見張り役は、作業が終わったものとし、止めるまでの時間を数える） */
  close() {
    this.#socket.destroy();
  }

  #waitFor(done, timeoutMs) {
    if (done(this.#state) || timeoutMs <= 0) return Promise.resolve(this.#state);
    return new Promise((resolve) => {
      const listener = () => {
        if (!done(this.#state)) return;
        finish();
      };
      const finish = () => {
        clearTimeout(timer);
        this.#listeners.delete(listener);
        resolve(this.#state);
      };
      const timer = setTimeout(finish, timeoutMs);
      this.#listeners.add(listener);
    });
  }
}

/**
 * 見張り役に、つながったままにする命令（hold か pick）を送る。最初の答えが届いたら、EngineHold を返す。
 * 見張り役がいないとき、答えがないときは null
 */
async function openHold(paths, message) {
  const socket = await connect(paths.keeperSocket, REQUEST_TIMEOUT_MS);
  if (socket === null) return null;
  return new Promise((resolve) => {
    let hold = null;
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, REQUEST_TIMEOUT_MS);
    exchange(
      socket,
      message,
      (answer) => {
        const state = typeof answer?.state === 'string' ? answer.state : GONE;
        if (hold !== null) {
          hold.update(state);
          return;
        }
        clearTimeout(timer);
        hold = new EngineHold(socket, state);
        resolve(hold);
      },
      () => {
        clearTimeout(timer);
        if (hold === null) resolve(null);
        else hold.update(GONE);
      },
    );
  });
}

/**
 * このエンジンを自動で起動できるか（setup で入れたエンジンで、見張り役を使える PC と設定か）。
 * 入っていて（表の版か、入れ替え終わるまでの古い版。runnableEngine()）、入れている途中でなく、Mac ならソケットのパスが長すぎず、
 * エンジンの URL を環境変数で変えていないとき。読み上げがオンかは、呼ぶ側が確かめる
 */
function canAutoStart(engine, paths, env) {
  return keeperSocketUsable(paths) && !engineVoice.usesCustomUrl(engine, env) && runnableEngine(engine, paths) !== null && !isInstalling(paths);
}

/**
 * Node のスクリプトを、フックから切り離して起動する（フックや読み上げが終わっても、Claude Code を閉じても動き続ける。setup.js の startWorker() と同じ形）。
 * 起動できたら true。作業中のフォルダは、データフォルダにする（Windows では、プロセスが作業中のフォルダにしているフォルダを消せないため）
 */
async function startDetached(script, args, dataDir, env) {
  let child;
  try {
    child = childProcess.spawn(process.execPath, [script, ...args], {
      cwd: dataDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    });
  } catch {
    return false;
  }
  const started = await new Promise((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });
  child.unref();
  return started;
}

/**
 * 見張り役を、フックから切り離して起動する（startDetached()）。起動できたら true。
 * session が '' なら、セッションを付けない。forPicker なら、声を選ぶ画面から起動したことを伝える（読み上げがオフでも動く）
 */
async function startKeeper(engine, dataDir, env, session, forPicker = false) {
  const extra = forPicker ? [FOR_PICKER_ARG] : session === '' ? [] : [session];
  return startDetached(KEEPER, [engine.name, ...extra], dataDir, env);
}

/**
 * 入れ替えの処理（setup-worker.js の replace。engines/replacer.js）を、フックから切り離して起動する（startDetached()）。起動できたら true。
 * 表と違う版が入っているときの /voice-reply:setup （エンジン名） install（setup.js）も使う
 */
async function startReplace(engine, dataDir, env) {
  return startDetached(WORKER, [engine.name, 'replace'], dataDir, env);
}

/**
 * 見張り役を起動する前に、入っている版と表の版を比べ、入れ替えが要れば、入れ替えの処理を起動する（replacer.js の replaceNeeded()）。
 * 起動を待たずに見張り役を起動するので、見張り役は、入れ替え終わるまで古い版を起動する。入れ替えの処理を起動したら true
 */
async function startReplaceIfNeeded(engine, dataDir, env) {
  if (!replaceNeeded(engine, enginePaths(dataDir, engine))) return false;
  return startReplace(engine, dataDir, env);
}

/**
 * 見張り役がもう動いているときに、入っている版と表の版を比べ、入れ替えが要れば、入れ替えの処理を起動する
 * （replacer.js の replaceNeededWhileRunning()。入力と読み上げを遅くしないよう、state.json の版と表の版だけを比べる）。
 * エンジンの URL を環境変数で変えているときは比べない。入れ替えの処理を起動したら true
 */
async function startReplaceIfOutdated(engine, dataDir, env) {
  if (engineVoice.usesCustomUrl(engine, env) || !replaceNeededWhileRunning(engine, enginePaths(dataDir, engine))) return false;
  return startReplace(engine, dataDir, env);
}

/** 起動した見張り役が待ち受けを始めるのを待って、hold か pick を送る（openHold()）。LISTEN_WAIT_MS のうちにつながらなければ null */
async function openHoldWhenListening(paths, message) {
  const deadline = Date.now() + LISTEN_WAIT_MS;
  while (Date.now() < deadline) {
    const hold = await openHold(paths, message);
    if (hold !== null) return hold;
    await sleep(LISTEN_POLL_MS);
  }
  return null;
}

/** 起動した見張り役が待ち受けを始めるのを待って、命令を送る。LISTEN_WAIT_MS のうちにつながらなければ null */
async function requestWhenListening(paths, message, timeoutMs) {
  const deadline = Date.now() + LISTEN_WAIT_MS;
  while (Date.now() < deadline) {
    const answer = await request(paths, message, timeoutMs);
    if (answer !== null) return answer;
    await sleep(LISTEN_POLL_MS);
  }
  return null;
}

/** データフォルダの、表のすべてのエンジンの置き場所。エンジンを入れられない OS では空 */
function allPaths(dataDir) {
  if (platformOf() === null) return [];
  return ENGINES.map((engine) => ({ engine, paths: enginePaths(dataDir, engine) }));
}

/**
 * 作業が始まったと、使う声のエンジンの見張り役に知らせる（UserPromptSubmit フック）。見張り役がいなければ、自動で起動できるときだけ、
 * 見張り役ごと裏で起動し、待ち受けを始めたら begin を送り直す（起動し終わるのは待たない。Claude が返事を書いている間に起動が進む）。
 * 送り直すのは、ほかのタブも同時に起動を頼み、そちらの見張り役が待ち受けたとき（このタブの見張り役は抜ける）も、
 * このタブを作業中として数えてもらうため。
 * at は入力を送った時刻（ミリ秒）。見張り役は、それより後に終わった返事の end でだけ、この作業を終わらせる。
 * 見張り役の状態（starting、ready）を返す。起動しなかったとき（利用者のエンジンが動いている、自動では起動できないなど）と、
 * 起動しても LISTEN_WAIT_MS のうちに待ち受けなかったときは null
 */
async function beginWork(engine, dataDir, env, session, at) {
  const paths = enginePaths(dataDir, engine);
  const message = { type: 'begin', session, at };
  const answer = await request(paths, message);
  if (answer !== null) {
    await startReplaceIfOutdated(engine, dataDir, env);
    return answer.state;
  }
  if (!canAutoStart(engine, paths, env) || (await probeEngine(engine)) !== PortState.NONE) return null;
  await startReplaceIfNeeded(engine, dataDir, env);
  if (!(await startKeeper(engine, dataDir, env, session))) return null;
  return (await requestWhenListening(paths, message, REQUEST_TIMEOUT_MS))?.state ?? null;
}

/**
 * 読み上げの間、使う声のエンジンの見張り役につながったままにする（読み上げ）。見張り役がいなければ、自動で起動できるときだけ起動する。
 * 起動の途中なら、表の startWaitSeconds まで、起動し終わるのを待つ（読み上げの順番待ちに並ぶ前に呼ぶので、ほかのタブを待たせない）。
 * 見張り役が止めている途中なら、止め終わるのを待ってから起動し直す。
 * EngineHold を返す（待ったあとの状態は state。上限を超えたら starting のまま。見張り役は起動を続ける）。
 * 見張り役につながらないとき（利用者のエンジンが動いている、自動では起動できないなど）は null。
 * at は返事が終わった時刻（見張り役は、それより後に始まった作業を、この hold で上書きも終わらせもしない）。
 * 返した EngineHold は、読み上げが終わったら close() する
 */
async function holdEngine(engine, dataDir, env, session, at) {
  const paths = enginePaths(dataDir, engine);
  const deadline = Date.now() + engine.startWaitSeconds * 1000;
  const message = { type: 'hold', session, at };
  let hold = await openHold(paths, message);
  if (hold?.state === KeeperState.STOPPING) {
    await hold.waitGone(STOPPING_WAIT_MS);
    hold.close();
    hold = null;
  }
  if (hold === null) {
    if (!canAutoStart(engine, paths, env) || (await probeEngine(engine)) !== PortState.NONE) return null;
    await startReplaceIfNeeded(engine, dataDir, env);
    // 見張り役は、セッションを付けずに起動する（付けると、見張り役が起動した時刻でそのセッションの作業を始め、返事が終わった時刻より
    // 後なので、hold が切れても、読み上げの end でも終わらない）。作業は、hold が始め、hold が切れたら終わる
    if (!(await startKeeper(engine, dataDir, env, ''))) return null;
    hold = await openHoldWhenListening(paths, message);
    if (hold === null) return null;
  } else {
    await startReplaceIfOutdated(engine, dataDir, env);
  }
  await hold.waitReady(deadline - Date.now());
  return hold;
}

/**
 * 作業が終わったと、すべての見張り役に知らせる（そのセッションが使っていない見張り役は、受けても何もしない）。
 * at は返事が終わった時刻（読み上げが渡す）。それより後に始まった作業（読み上げの途中に送った次の入力）は終わらせない。
 * セッションが終わったとき（SessionEnd）は渡さず、そのセッションの作業を終わらせる
 */
async function endWork(dataDir, session, at) {
  await Promise.all(allPaths(dataDir).map(({ paths }) => request(paths, { type: 'end', session, at })));
}

/**
 * keepName のエンジンでない見張り役に、このセッションはもう使わないと知らせる（使う声が、ほかのエンジンの声に変わったとき）。
 * keepName が null なら、すべての見張り役に知らせる（OS の声で読むとき）
 */
async function releaseOthers(dataDir, keepName, session) {
  const others = allPaths(dataDir).filter(({ engine }) => engine.name !== keepName);
  await Promise.all(others.map(({ paths }) => request(paths, { type: 'release', session })));
}

/** すべての見張り役に、止めるように頼む（/voice-reply:toggle off。読み上げの途中なら、読み終わってから止まる） */
async function stopAll(dataDir, reason) {
  await Promise.all(allPaths(dataDir).map(({ paths }) => request(paths, { type: 'stop', reason })));
}

/** keepName のエンジンを残し、ほかの見張り役に止めるように頼む（声を選ぶ画面で、声を決めたとき、決めずに閉じたとき。#29） */
async function keepOnly(dataDir, keepName, reason) {
  const others = allPaths(dataDir).filter(({ engine }) => engine.name !== keepName);
  await Promise.all(others.map(({ paths }) => request(paths, { type: 'stop', reason })));
}

/** 見張り役の状態（keeper.js の status の答え）。見張り役がいないときは null */
async function keeperStatus(engine, dataDir) {
  return request(enginePaths(dataDir, engine), { type: 'status' });
}

/**
 * 見張り役がいないときに、起動しない理由（StartResult）。起動してよければ null。
 * 入れている途中かは、入っているかより先に見る（初めて入れている途中は、実行ファイルがまだないので、入っていないと答えると、
 * 画面が「入れられる」と案内してしまう）
 */
async function startBlocker(engine, paths, env) {
  const port = await probeEngine(engine);
  if (port === PortState.RUNNING) return StartResult.RUNNING;
  if (port === PortState.OTHER) return StartResult.PORT_IN_USE;
  if (isInstalling(paths)) return StartResult.UNAVAILABLE;
  if (runnableEngine(engine, paths) === null) return StartResult.NOT_INSTALLED;
  return canAutoStart(engine, paths, env) ? null : StartResult.UNAVAILABLE;
}

/** signal で取りやめたら fn を呼ぶ（もう取りやめていれば、すぐに呼ぶ）。返した関数を呼ぶと、取りやめを見るのをやめる */
function onAbort(signal, fn) {
  if (signal.aborted) {
    fn();
    return () => {};
  }
  signal.addEventListener('abort', fn, { once: true });
  return () => signal.removeEventListener('abort', fn);
}

/**
 * 1 つのエンジンの見張り役に pick でつなぎ、起動し終わるのを待つ（startEngines() の中身）。見張り役がいなければ、声を選ぶ画面から
 * 起動したことにして起動する（読み上げがオフでも動く）。見張り役が止めている途中なら、止め終わるのを待ってから起動し直す
 * （待っている間に取りやめたら、すぐに待つのをやめ、起動し直さない）。
 * { result: StartResult, hold: EngineHold|null } を返す。hold は、result が ready のときだけあり、signal で取りやめると切れる
 * （取りやめたあとに起動し終わったときは、cancelled で、hold は切ってから返す）
 */
async function pickEngine(engine, dataDir, env, signal) {
  const cancelled = { result: StartResult.CANCELLED, hold: null };
  if (signal.aborted) return cancelled;
  const paths = enginePaths(dataDir, engine);
  const message = { type: 'pick' };
  let hold = await openHold(paths, message);
  if (hold?.state === KeeperState.STOPPING) {
    const stopping = hold;
    // 止め終わるのを待っている間に取りやめたら、つながりを切って、待つのをやめる（切れると waitGone() が返る）
    const stopWatching = onAbort(signal, () => stopping.close());
    await stopping.waitGone(STOPPING_WAIT_MS);
    stopWatching();
    stopping.close();
    if (signal.aborted) return cancelled;
    hold = null;
  }
  if (hold === null) {
    const blocker = await startBlocker(engine, paths, env);
    if (blocker !== null) return { result: blocker, hold: null };
    if (signal.aborted) return cancelled;
    if (!(await startKeeper(engine, dataDir, env, '', true))) return { result: StartResult.FAILED, hold: null };
    hold = await openHoldWhenListening(paths, message);
    if (hold === null) return { result: StartResult.FAILED, hold: null };
  }
  const opened = hold;
  // 取りやめたら、つながりを切る（起動を待っている途中なら、待つのをやめる。起動し終えたあとなら、画面を閉じたことになる）
  onAbort(signal, () => opened.close());
  const state = await opened.waitReady(START_ALL_WAIT_MS);
  if (signal.aborted) return cancelled;
  if (state === KeeperState.READY) return { result: StartResult.READY, hold: opened };
  opened.close();
  // 見張り役が、ポートで利用者のエンジンを見つけて終わったときは、そのエンジンを使える
  return { result: (await probeEngine(engine)) === PortState.RUNNING ? StartResult.RUNNING : StartResult.FAILED, hold: null };
}

/**
 * 渡したエンジンを、渡した順に 1 つずつ起動する（声を選ぶ画面を開いたとき。#29）。読み上げがオフでも起動する。
 * エンジンの名前ごとに、起動し終わったら { result: StartResult, hold } で resolve する Promise を返す（前のエンジンが終わってから、次を起動する）。
 * 動いているエンジンの見張り役には、pick でつながったままにする（hold。見張り役は、つながっている間は、オフでも時間でも止めない）。
 * 画面を閉じるときは、signal で取りやめる（つながりを全部切り、まだ起動していないエンジンは起動しない）。取りやめたあとは、
 * 見張り役は、切れたところから止めるまでの時間を数える（読み上げがオフなら、すぐ止まる）。
 *
 * 両方を起動するときは、AivisSpeech Engine を先に起動する。VOICEVOX ENGINE が動いている間に AivisSpeech Engine を起動すると、
 * 起動が約 39 秒遅れた（2026-12-04 に Windows で 2 回中 2 回。原因は確かめていない）。この関数は渡された順を並べ替えないので、
 * AivisSpeech Engine を先にして渡すこと（表の ENGINES の順。1 つずつ起動するので、VOICEVOX ENGINE は、AivisSpeech Engine が
 * 起動し終わってから起動する）
 * @param {AbortSignal} signal
 * @returns {Map<string, Promise<{ result: string, hold: EngineHold|null }>>}
 */
function startEngines(engines, dataDir, env, signal) {
  const results = new Map();
  let previous = Promise.resolve();
  for (const engine of engines) {
    const result = previous.then(() => pickEngine(engine, dataDir, env, signal));
    results.set(engine.name, result);
    previous = result;
  }
  return results;
}

/**
 * 見張り役が止め終わる（いなくなる）まで待つ。deadline までにいなくなれば true。keeperPid は待つ見張り役の番号で、
 * ほかの処理が、もう次の見張り役を起動していたときも、いなくなったものとする
 */
async function waitKeeperGone(paths, keeperPid, deadline) {
  for (;;) {
    const status = await request(paths, { type: 'status' });
    if (status === null || status.keeperPid !== keeperPid) return true;
    if (Date.now() >= deadline) return false;
    await sleep(STOP_POLL_MS);
  }
}

/** 見張り役が止めている途中なら、止め終わるまで待つ（いない、止めていないときは、すぐに終わる） */
async function waitStoppingKeeper(paths, deadline) {
  const status = await request(paths, { type: 'status' });
  if (status?.state === KeeperState.STOPPING) await waitKeeperGone(paths, status.keeperPid, deadline);
}

/**
 * 見張り役が起動したエンジンを、止め終えてから起動し直す（声を選ぶ画面で、声を決めたあと。#79）。見張り役がいなければ（利用者が起動した
 * エンジンなど）何もしない。エンジンには立ち上げ直す API がない（AivisSpeech Engine 1.3.1 の API の説明）ので、見張り役に stop を送って
 * 止めさせ、いなくなってから、startEngines() と同じ形（pickEngine()）で起動する。
 *   - 呼ぶ前に、この画面の pick を切っておく（つながっている間は、見張り役が止めない）
 *   - ほかのエンジンの見張り役が止めている途中なら（keepOnly() のあと）、止め終わるのも待つ（VOICEVOX ENGINE が動いている間に AivisSpeech Engine を
 *     起動すると、起動が遅れたため。startEngines() の説明）
 *   - ほかのタブが読み上げの途中なら、見張り役は読み終わってから止める。STOPPING_WAIT_MS のうちに止まらなければ、起動し直さずに終わる
 *     （見張り役は読み終わったら止め、次に入力を送ったときか読み上げのときに、beginWork() か holdEngine() が起動する。メモリはそこで空く）
 * 起動し直そうとして、エンジンが動かなかったときだけ false で resolve する（理由は見張り役の記録 keeper.json）。reject しない
 */
async function restartEngine(engine, dataDir, env, reason) {
  const deadline = Date.now() + STOPPING_WAIT_MS;
  const paths = enginePaths(dataDir, engine);
  const keeper = await request(paths, { type: 'status' });
  if (keeper === null) return true;
  await request(paths, { type: 'stop', reason });
  const others = allPaths(dataDir).filter((item) => item.engine.name !== engine.name);
  const [gone] = await Promise.all([waitKeeperGone(paths, keeper.keeperPid, deadline), ...others.map((item) => waitStoppingKeeper(item.paths, deadline))]);
  if (!gone) return true;
  const { result, hold } = await pickEngine(engine, dataDir, env, new AbortController().signal);
  // つながりを切る（見張り役は、ここから止めるまでの時間を数える）
  hold?.close();
  return result === StartResult.READY || result === StartResult.RUNNING;
}

/** 取り残されたエンジンを止めたことを、記録に書く（ほかの見張り役が、もう新しい記録を書いていれば書かない） */
function markOrphanStopped(paths, pid) {
  const record = readRecord(paths);
  if (record?.enginePid !== pid) return;
  writeRecord(paths, {
    ...record,
    state: 'stopped',
    enginePid: null,
    endedAt: new Date().toISOString(),
    endReason: '見張り役がいなくなっていたので、取り残されたエンジンを止めた',
  });
}

/**
 * 取り残されたエンジン（見張り役が強制終了されて、動き続けているもの。Mac だけ）を止める（engines/keeper-record.js の説明）。
 * 見張り役につながるエンジンは止めない。waitMs まで、止めたエンジンが終わるのを待つ（SessionStart は待たない）。
 * 終わったのを確かめたら、記録にそのことを書く（記録が動いているエンジンを指したまま残らないように）。終わったのを確かめた数を返す。
 * 確かめられなかったときは、記録の pid を残す（まだ動いていれば、次の片付けで止め直す。もう終わっていれば、次の片付けは何もしない）
 */
async function sweepOrphans(dataDir, waitMs = 0) {
  if (process.platform !== 'darwin') return 0;
  const stopped = await Promise.all(
    allPaths(dataDir).map(async ({ paths }) => {
      const record = readRecord(paths);
      const pid = record?.enginePid;
      if (!Number.isSafeInteger(pid) || pid <= 0 || !isAlive(pid)) return false;
      if ((await request(paths, { type: 'status' })) !== null || !isOrphanedEngine(record, paths)) return false;
      if (!(await terminate(pid, waitMs))) return false;
      markOrphanStopped(paths, pid);
      return true;
    }),
  );
  return stopped.filter(Boolean).length;
}

module.exports = {
  ORPHAN_WAIT_MS,
  StartResult,
  canAutoStart,
  startReplace,
  beginWork,
  holdEngine,
  endWork,
  releaseOthers,
  stopAll,
  keepOnly,
  keeperStatus,
  startEngines,
  restartEngine,
  sweepOrphans,
};
