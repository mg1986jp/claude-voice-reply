/**
 * テスト用: 声を選ぶ画面の係（scripts/voice-picker.js）を、本物の見張り役、エンジン、OS の声、音を使わずに動かす（node --require で読み込む）
 *
 * - 動いている OS を FAKE_PLATFORM（初期値は darwin）にする。OS の声は偽の say で、どの OS でも同じに確かめる
 * - 見張り役を呼ぶ部品（scripts/engines/keeper-client.js）の startEngines()、keepOnly()、restartEngine() を差し替える（係は、読み込んだときに受け取る）
 *     FAKE_STARTS        エンジンの名前ごとの startEngines() の結果（StartResult の値）の JSON。表にないエンジンは ready。
 *                        wait なら、取りやめる（signal）まで待って cancelled
 *     FAKE_KEEP_ONLY_MS  keepOnly() が終わるまでのミリ秒（初期値 0）
 *     FAKE_KEEP_ONLY_AFTER_LIST  を付けると、keepOnly() は、係が問い合わせているエンジンの声の一覧が全部届き、係がそれを受け取り終えてから終わる
 *                        （save か close の片付けの途中に一覧が届いたときを、時間に頼らずに起こす）
 *     FAKE_RESTART       restartEngine() の結果。fail なら false（エンジンが動かなかった）。初期値は true
 * - 読み上げの順番待ち（scripts/lib/speech-queue.js の acquire()）を、待ち続けるかを確かめるときだけ、時計を FAKE_CLOCK_AHEAD_MS ミリ秒
 *   進める（片付けが順番を待つ上限を、そのとおりの時間を待たずに確かめるため。ほかのタブの生存の合図が古いとみなされないよう、ほかでは進めない）
 * - fetch の行き先を差し替える（test/fixtures/route-fetch.js。本物のエンジンにつながないため）
 *     FAKE_ROUTES        origin から行き先の URL（偽のエンジン）への表の JSON。表にない origin には、つながらない
 * - child_process.spawn を偽物にする（test/fixtures/fake-spawn.js）
 *     say -v ?           FAKE_OS_VOICES（say -v '?' の出力）を書いて終わる。FAKE_OS_LIST が fail なら、終了コード 1 で終わる（一覧を取れない）。
 *                        FAKE_OS_LIST_AFTER_ABORT を付けると、startEngines() の signal で取りやめたあと（係が save か close に入ったあと）に終わる
 *     say -o（ファイル）  文を受け取ったら、ファイルに「WAV:（声）:（文）」を書いて終わる。取りやめたら（signal。偽の spawn が止める）、書かずに終わる。
 *                        FAKE_OS_RENDER が fail なら、書かずに終了コード 1 で終わる
 *     osascript          再生のプロセス（test/fixtures/fake-osascript.js）。鳴らす WAV の中身に、FAKE_PLAY（文字から応え方の名前への表の JSON。
 *                        HOLD、FAIL、EXIT_AFTER_START など）の文字が入っていれば、その応え方で応える。なければ PLAY
 *     PowerShell         FAKE_M4A（yes か no）を付けたときの再生のプロセス。再生のプロセスだけを Windows の鳴らし方にする（Mac では、m4a を
 *                        鳴らせるかを聞かないため）。聞かれたら、FAKE_M4A の答えを書く。ほかは osascript と同じに応える
 *                        FAKE_M4A_GATE（ファイルのパス）を付けると、そのファイルができるまで、答えない
 * - 出来事を FAKE_LOG に、1 行に 1 つの JSON で書き足す
 *     { event: 'startEngines', engines }  startEngines() に渡したエンジンの名前
 *     { event: 'abort' }                  startEngines() の signal で取りやめた
 *     { event: 'keepOnly', keep, reason } keepOnly() に渡したもの
 *     { event: 'restartEngine', engine, reason }  restartEngine() に渡したもの
 *     { event: 'request', method, path, speaker }  係が、エンジンか AivisHub に要求を送った（speaker は、クエリーのスタイル ID。なければ null）
 *     { event: 'render', voice, text }    say -o で書いた
 *     { event: 'spawnPlayer' }            再生のプロセスを起動した
 *     { event: 'play', wav }              再生のプロセスが WAV を鳴らし始めた（中身）
 *     { event: 'stopPlaying' }            再生のプロセスに stop と書いた（鳴っている音だけを止めた）
 *     { event: 'askM4a' }                 再生のプロセスに m4a と書いた（m4a を鳴らせるかを聞いた）
 *     { event: 'killPlayer', signal }     再生のプロセスを強制終了した
 *     { event: 'listed', engine }         係が、エンジンの声の一覧（scripts/voices/engine-voice.js の listSpeakers()）を受け取った
 *     { event: 'preload', engine, styleId }  係が、その声を前もって読み込ませた（engine-voice.js の createWithStyle() の preload()）
 *     { event: 'sleep', ms }              係が、node:timers/promises の setTimeout() で待ち始めた（試し聞きを読み始めるまでの待ちは、
 *                                         その場で作る声が 150、続けて押したときが 300）
 * - FAKE_SIGTERM_ON_PLAY を付けると、WAV を鳴らし始めたときに、プロセスに SIGTERM が届いたことにする
 *   （Windows では外から送るとハンドラーが動かずに終わるため、process.emit で起こす）
 * - FAKE_STDOUT_ERROR を付けると、標準出力に最初に書いたあとで、標準出力の error を起こす（画面が先に閉じたとき）
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const fs = require('node:fs');
const timersPromises = require('node:timers/promises');
const { lookup } = require('../helpers');

Object.defineProperty(process, 'platform', { value: process.env.FAKE_PLATFORM || 'darwin' });
const fake = require('./fake-spawn').install();
const osascript = require('./fake-osascript');
const { routedFetch } = require('./route-fetch');
const { WIN_POWERSHELL } = require('../../scripts/lib/windows');
const wavPlayer = require('../../scripts/lib/wav-player');
const { SpeechQueue } = require('../../scripts/lib/speech-queue');

const env = process.env;
// 再生のプロセスの OS（使う側は読み込んだ時点で createWavPlayer() を受け取るので、使う側より先に差し替える）
const realCreateWavPlayer = wavPlayer.createWavPlayer;
wavPlayer.createWavPlayer = () => realCreateWavPlayer(lookup({ true: 'win32' }, String('FAKE_M4A' in env), process.platform));
const keeperClient = require('../../scripts/engines/keeper-client');
const engineVoice = require('../../scripts/voices/engine-voice');

const log = (event) => fs.appendFileSync(env.FAKE_LOG, `${JSON.stringify(event)}\n`);
// 待ち（係は読み込んだ時点で setTimeout を受け取るので、係より先に差し替える）
const realSleep = timersPromises.setTimeout;
timersPromises.setTimeout = (ms, ...rest) => {
  log({ event: 'sleep', ms });
  return realSleep(ms, ...rest);
};
const has = (name) => String(name in env);
/** startEngines() の signal で取りやめたら resolve する */
let markAborted;
const aborted = new Promise((resolve) => {
  markAborted = resolve;
});

// 見張り役を呼ぶ部品
const starts = JSON.parse(env.FAKE_STARTS || '{}');
/** startEngines() の結果の返し方 */
const startAs = (result, signal) =>
  lookup(
    { wait: () => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ result: 'cancelled', hold: null }))) },
    result,
    () => Promise.resolve({ result, hold: null }),
  )();
keeperClient.startEngines = (engines, _dataDir, _env, signal) => {
  log({ event: 'startEngines', engines: engines.map((engine) => engine.name) });
  signal.addEventListener('abort', () => {
    log({ event: 'abort' });
    markAborted();
  });
  return new Map(engines.map((engine) => [engine.name, startAs(lookup(starts, engine.name, 'ready'), signal)]));
};
// エンジンの声（係は engineVoice の関数を呼ぶたびに読むので、ここで差し替えたものを使う）
/** 係が問い合わせた声の一覧が届き、受け取ったことを書き留め終えたら resolve するもの */
const listing = [];
const realCreate = engineVoice.create;
engineVoice.create = (engine, ...rest) => {
  const voice = realCreate(engine, ...rest);
  const listSpeakers = voice.listSpeakers.bind(voice);
  voice.listSpeakers = () => {
    const speakers = listSpeakers();
    listing.push(speakers.then(() => log({ event: 'listed', engine: engine.name })));
    return speakers;
  };
  return voice;
};
const realCreateWithStyle = engineVoice.createWithStyle;
engineVoice.createWithStyle = (engine, voiceEnv, styleId, options) => {
  const voice = realCreateWithStyle(engine, voiceEnv, styleId, options);
  const preload = voice.preload.bind(voice);
  voice.preload = () => {
    log({ event: 'preload', engine: engine.name, styleId });
    return preload();
  };
  return voice;
};

/**
 * keepOnly() が終わるのを待つもの。FAKE_KEEP_ONLY_AFTER_LIST なら、問い合わせている声の一覧が全部届くまで待ち、係がそれを受け取ったあとの
 * 処理（一覧を書き換え、前もって読み込ませるかを決める）を終えるまで、もう 1 回り待つ
 */
const keepOnlyWaits = lookup(
  {
    true: async () => {
      await Promise.all(listing);
      await new Promise((resolve) => setImmediate(resolve));
    },
  },
  has('FAKE_KEEP_ONLY_AFTER_LIST'),
  () => new Promise((resolve) => setTimeout(resolve, Number(env.FAKE_KEEP_ONLY_MS || 0))),
);
keeperClient.keepOnly = (_dataDir, keep, reason) => {
  log({ event: 'keepOnly', keep, reason });
  return keepOnlyWaits();
};

/** restartEngine() の結果 */
const isRestarted = lookup({ fail: false }, env.FAKE_RESTART, true);
keeperClient.restartEngine = (engine, _dataDir, _env, reason) => {
  log({ event: 'restartEngine', engine: engine.name, reason });
  return Promise.resolve(isRestarted);
};

// 読み上げの順番待ち
const realNow = Date.now;
const clockAheadMs = Number(env.FAKE_CLOCK_AHEAD_MS || 0);
/** 時計を進めて check() を呼ぶ */
const withClockAhead = (check) => {
  Date.now = () => realNow() + clockAheadMs;
  try {
    return check();
  } finally {
    Date.now = realNow;
  }
};
const realAcquire = SpeechQueue.prototype.acquire;
SpeechQueue.prototype.acquire = function acquire(shouldStop) {
  return realAcquire.call(this, () => withClockAhead(shouldStop));
};

// エンジンと AivisHub への要求
const sendRouted = routedFetch(JSON.parse(env.FAKE_ROUTES || '{}'));
globalThis.fetch = (url, init) => {
  const { pathname, searchParams } = new URL(url);
  const { method } = { method: 'GET', ...init };
  log({ event: 'request', method, path: pathname, speaker: searchParams.get('speaker') });
  return sendRouted(url, init);
};

// 偽の子プロセス
const isRunning = (child) => child.exitCode === null && child.signalCode === null;

/** say -v ? が終わるまで待つもの */
const listWaits = lookup({ true: () => aborted }, has('FAKE_OS_LIST_AFTER_ABORT'), () => Promise.resolve());
/** say -v ? の動き: 一覧を書いて終わる（一覧を取れないことにするときは、終了コード 1） */
const listVoices = (child) =>
  listWaits().then(() =>
    setImmediate(() =>
      lookup({ fail: () => child.finish(1) }, env.FAKE_OS_LIST, () => {
        child.stdout.write(env.FAKE_OS_VOICES || '');
        setImmediate(() => child.finish(0));
      })(),
    ),
  );

/** say -o の動き: 文を受け取ったら、WAV のつもりのファイルを書いて終わる（その前に取りやめられていたら（偽の spawn が止める）、本物と同じく、書かない） */
const renderWav = (child) => {
  const write = () => {
    const voice = child.args[1];
    const file = child.args[child.args.indexOf('-o') + 1];
    log({ event: 'render', voice, text: child.input });
    fs.writeFileSync(file, `WAV:${voice}:${child.input}`);
    child.finish(0);
  };
  const render = lookup({ fail: () => child.finish(1) }, env.FAKE_OS_RENDER, write);
  child.once('input-end', () => setImmediate(() => lookup({ true: render }, String(isRunning(child)), () => {})()));
};

const plays = Object.entries(JSON.parse(env.FAKE_PLAY || '{}'));
/** 鳴らし始めたときに SIGTERM を起こすか */
const sigtermOnPlay = lookup({ true: () => setImmediate(() => process.emit('SIGTERM', 'SIGTERM')) }, has('FAKE_SIGTERM_ON_PLAY'), () => {});

/** m4a を鳴らせるかに答えるまで待つもの（FAKE_M4A_GATE のファイルができるまで。付けていなければ、待たない） */
const m4aGate = lookup(
  {
    true: async () => {
      while (!fs.existsSync(env.FAKE_M4A_GATE)) await realSleep(10);
    },
  },
  has('FAKE_M4A_GATE'),
  () => Promise.resolve(),
);

/** osascript と PowerShell の動き: 再生のプロセス。WAV の中身で応え方を決める */
const playWav = (child) => {
  log({ event: 'spawnPlayer' });
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    log({ event: 'killPlayer', signal });
    return kill(signal);
  };
  // 書いたときに書き留める（シグナルを受けたときは、偽の osascript が読む前に、係が終わることがある）
  child.on('input', (text) => lookup({ 'stop\n': () => log({ event: 'stopPlaying' }), 'm4a\n': () => log({ event: 'askM4a' }) }, text, () => {})());
  osascript.runOsascript(child, {
    onM4a: () => m4aGate().then(() => osascript.writeLines(child, `m4a ${env.FAKE_M4A}`)),
    onFile: (file) => {
      const wav = fs.readFileSync(file, 'utf8');
      log({ event: 'play', wav });
      sigtermOnPlay();
      const [, answer] = plays.find(([part]) => wav.includes(part)) ?? [null, 'PLAY'];
      return osascript[answer];
    },
  });
};

fake.onSpawn = (child) => lookup({ say: () => lookup({ '?': listVoices }, child.args[1], renderWav)(child), osascript: playWav, [WIN_POWERSHELL]: playWav }, child.command, () => {})(child);

// 標準出力の error
const stdoutError = () => {
  const realWrite = process.stdout.write.bind(process.stdout);
  let afterWrite = () => {
    afterWrite = () => {};
    process.nextTick(() => process.stdout.emit('error', new Error('EPIPE: injected by test')));
  };
  process.stdout.write = (...args) => {
    const written = realWrite(...args);
    afterWrite();
    return written;
  };
};
lookup({ true: stdoutError }, has('FAKE_STDOUT_ERROR'), () => {})();
