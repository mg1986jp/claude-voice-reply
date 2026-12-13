/**
 * テスト用の偽の声（node --require で読み込む）
 *
 * Mac として動いていることにして、say の代わりに、声を出さずに次の印を FAKE_VOICE_DIR に書く。
 *   <PID>.started  読み始めた（中身は読む文章）
 *   <PID>.done     最後まで読んだ（FAKE_VOICE_MS ミリ秒かかる）
 *   <PID>.killed   途中で止められた
 *
 * AivisSpeech の音を鳴らす osascript も偽物（fake-osascript.js）にする。鳴らした WAV の中身を、鳴らした順に 1 行ずつ <PID>.osascript に書き、
 * FAKE_VOICE_MS ミリ秒で鳴らし終えたことにする（stop で止められたら、そこで鳴らすのをやめる）。
 *
 * ターミナルでのコピーを見張る osascript（scripts/lib/terminal-copy-watcher.js）も偽物にする。どちらの osascript かは、
 * 渡されたスクリプト（最後の引数）で分ける（クリップボードを読む NSPasteboard があれば見張り）。偽の見張りは、起動したら
 * <PID>.watcher-started を書き、本物と同じくすぐに ready と書いて、動き続ける。止められたら <PID>.watcher-killed に、止めたシグナルを書く。
 * 次の環境変数で動きを変える:
 *   FAKE_WATCHER_READY_MS  起動してから ready と書くまでのミリ秒（初期値 0）。never なら ready と書かない
 *   FAKE_COPY_AT_SPAWN     起動してすぐ（ready より前に）、「changed <FAKE_COPY_APP>」を書く
 *   FAKE_COPY_AFTER_START  読み始めてからこのミリ秒後に、「changed <FAKE_COPY_APP>」を FAKE_COPY_TIMES 行（初期値 1）まとめて書く
 *   FAKE_WATCHER           error なら、起動できなかったことにする（error を出す）。exit なら、起動してすぐに終わる（終了コード 1）。
 *                          どちらも ready は書かない
 *
 * FAKE_SIGTERM_AFTER_START を付けると、読み始めてからそのミリ秒後に、プロセスに SIGTERM が届いたことにする
 * （Windows では外から送るとハンドラーが動かずに終わるため、process.emit で起こす）。
 * FAKE_SIGTERM_ON_FILE を付けると、そのファイルができたときに、プロセスに SIGTERM が届いたことにする（読み始める前に起こすため）。
 *
 * 読み上げの時間の決まり（scripts/lib/speech-limit.js）を、speak.js が読み込む前に差し替える（環境変数があるときだけ）:
 *   FAKE_TIME_LIMIT_MS  読み上げの時間の上限（声の速さによらず、このミリ秒にする）
 *   FAKE_STOP_GRACE_MS  声を止めてから、読み上げが終わるのを待つ上限
 *
 * FAKE_KILL_IGNORED を付けると、止めても声が終わらないことにする（止められたら <PID>.kill-ignored に止められた回数を書き、読み続ける）。
 * FAKE_VOICE_WITHOUT_SPEED を付けると、速さを見積もれない声（charsPerSecond() を持たない声）にする。
 *
 * プロセスが終わるときに、setTimeout() で作ったタイマーの長さ（ミリ秒）を、作った順に JSON の配列で <PID>.timers に書く。
 *
 * 止めるのは一度だけになる（読み終わったあとや、止めたあとは、声の側の kill() が子プロセスの状態を見て呼ばない）。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Writable } = require('node:stream');
const speechLimit = require('../../scripts/lib/speech-limit');
const { FakeChild } = require('./fake-spawn');
const { runOsascript, writeLines, finishPlaying, STOPPED } = require('./fake-osascript');

Object.defineProperty(process, 'platform', { value: 'darwin' });
const dir = process.env.FAKE_VOICE_DIR;
const duration = Number(process.env.FAKE_VOICE_MS || 0);
const mark = (name, content = '') => fs.writeFileSync(path.join(dir, `${process.pid}.${name}`), content);

// 読み始めたあと SIGTERM を起こすかどうか（環境変数があるときだけ）
const afterStart = {
  true: () => setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), Number(process.env.FAKE_SIGTERM_AFTER_START)),
  false: () => {},
}[String('FAKE_SIGTERM_AFTER_START' in process.env)];

// ファイルができたら SIGTERM を起こすかどうか（環境変数があるときだけ）
const sigtermOnFile = {
  true: () => setInterval(() => fs.existsSync(process.env.FAKE_SIGTERM_ON_FILE) && process.emit('SIGTERM', 'SIGTERM'), 20).unref(),
  false: () => {},
}[String('FAKE_SIGTERM_ON_FILE' in process.env)];
sigtermOnFile();

// 読み上げの時間の決まりの差し替え: [環境変数, 差し替える値を作る関数]（環境変数があるものだけ差し替える）
const SPEECH_LIMIT_OVERRIDES = [
  ['FAKE_TIME_LIMIT_MS', (ms) => ({ voiceTimeLimitMs: () => ms })],
  ['FAKE_STOP_GRACE_MS', (ms) => ({ STOP_GRACE_MS: ms })],
];
for (const [name, override] of SPEECH_LIMIT_OVERRIDES.filter(([envName]) => envName in process.env)) {
  Object.assign(speechLimit, override(Number(process.env[name])));
}

// setTimeout() で作ったタイマーの長さを記録し、終わるときに書く（process.exit() で終わるときも書く）
const realSetTimeout = globalThis.setTimeout;
const timerDelays = [];
globalThis.setTimeout = (callback, delay, ...args) => {
  timerDelays.push(delay);
  return realSetTimeout(callback, delay, ...args);
};
process.on('exit', () => mark('timers', JSON.stringify(timerDelays)));

/** 偽の見張り（最後に起動したもの）。読み始めてから、ここに「changed <アプリ>」を書く */
let watcherChild = null;
const copyLines = Array.from({ length: Number(process.env.FAKE_COPY_TIMES || 1) }, () => `changed ${process.env.FAKE_COPY_APP ?? ''}`);
// 読み始めたあと、偽の見張りにコピーされたことを書かせるかどうか（環境変数があるときだけ）。
// 待つタイマーは本物の setTimeout で作る（speak.js のタイマーとして <PID>.timers に書かないため）
const copyAfterStart = {
  true: () => realSetTimeout(() => writeLines(watcherChild, ...copyLines), Number(process.env.FAKE_COPY_AFTER_START)),
  false: () => {},
}[String('FAKE_COPY_AFTER_START' in process.env)];

const killIgnored = String('FAKE_KILL_IGNORED' in process.env);
let ignoredKills = 0;

/** 偽の say */
function fakeSay() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let timer = null;
  const stop = () => {
    clearTimeout(timer);
    child.signalCode = 'SIGKILL';
    mark('killed');
    child.emit('close', null, 'SIGKILL');
  };
  const ignore = () => {
    ignoredKills += 1;
    mark('kill-ignored', String(ignoredKills));
  };
  child.kill = { true: ignore, false: stop }[killIgnored];
  const chunks = [];
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
    final(callback) {
      mark('started', Buffer.concat(chunks).toString('utf8'));
      callback();
      afterStart();
      copyAfterStart();
      timer = setTimeout(() => {
        child.exitCode = 0;
        mark('done');
        child.emit('close', 0, null);
      }, duration);
    },
  });
  return child;
}

/**
 * 偽の osascript（AivisSpeech の音）。鳴らした WAV の中身を <PID>.osascript に書き足して started と書き、FAKE_VOICE_MS ミリ秒で played と書く
 * （stop で止められたら、代わりに stopped と書く）。
 * 待つタイマーは本物の setTimeout で作る（speak.js のタイマーとして <PID>.timers に書かないため）
 */
function fakeOsascript(args) {
  const child = new FakeChild('osascript', args, {});
  let timer;
  const playForDuration = () => {
    writeLines(child, 'started');
    timer = realSetTimeout(() => finishPlaying(child), duration);
  };
  runOsascript(child, {
    onFile: (file) => {
      fs.appendFileSync(path.join(dir, `${process.pid}.osascript`), `${fs.readFileSync(file, 'utf8')}\n`);
      return playForDuration;
    },
    onStop: () => {
      clearTimeout(timer);
      STOPPED(child);
    },
  });
  child.once('close', () => clearTimeout(timer));
  return child;
}

/**
 * 偽の見張りが ready と書く（FAKE_WATCHER_READY_MS。never なら書かない）。
 * 待つタイマーは本物の setTimeout で作り（<PID>.timers に書かないため）、unref() する（このタイマーだけでプロセスを残さないため）
 */
const writeReady = {
  true: () => {},
  false: (child) => realSetTimeout(() => writeLines(child, 'ready'), Number(process.env.FAKE_WATCHER_READY_MS || 0)).unref(),
}[String(process.env.FAKE_WATCHER_READY_MS === 'never')];
/** 偽の見張りが、起動してすぐ（ready より前に）コピーされた行を書くか（FAKE_COPY_AT_SPAWN） */
const copyAtSpawn = {
  true: (child) => setImmediate(() => writeLines(child, ...copyLines)),
  false: () => {},
}[String('FAKE_COPY_AT_SPAWN' in process.env)];

/** 偽の見張りの、起動したあとの動き（FAKE_WATCHER）。spawn した側が error などを受け取れるのは spawn() から戻ったあとなので、setImmediate() で起こす */
const WATCHER_BEHAVIORS = {
  error: (child) => setImmediate(() => child.emit('error', new Error('spawn osascript ENOENT: injected by test'))),
  exit: (child) => setImmediate(() => child.finish(1)),
  run: (child) => {
    copyAtSpawn(child);
    writeReady(child);
  },
};

/** 偽の見張り（ターミナルでのコピーを見張る osascript）。起動したら <PID>.watcher-started、止められたら <PID>.watcher-killed に、止めたシグナルを書く */
function fakeWatcher(args) {
  const child = new FakeChild('osascript', args, {});
  mark('watcher-started');
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    mark('watcher-killed', signal);
    return kill(signal);
  };
  watcherChild = child;
  WATCHER_BEHAVIORS[process.env.FAKE_WATCHER ?? 'run'](child);
  return child;
}

/** osascript は、渡されたスクリプト（最後の引数）で分ける。クリップボードを読む NSPasteboard があれば偽の見張り、なければ偽の再生のプロセス */
const fakeOsascriptByScript = (args) => ({ true: fakeWatcher, false: fakeOsascript })[String(args.at(-1).includes('NSPasteboard'))](args);

/** コマンドごとの偽物。表にないコマンド（say）は偽の say にする */
const FAKE_COMMANDS = { osascript: fakeOsascriptByScript };
childProcess.spawn = (command, args) => ({ [command]: fakeSay, ...FAKE_COMMANDS })[command](args);

// 速さを見積もれない声にする（環境変数があるときだけ）。speak.js は voices/index.js を通して mac-say.create() を呼ぶ。
// mac-say.js は読み込んだ時点で spawn を受け取るので、spawn を偽物に差し替えたあとに読み込む
const macSay = require('../../scripts/voices/mac-say');
const createMacSay = macSay.create;
const withoutSpeed = (env) => {
  const voice = createMacSay(env);
  return { speak: (text) => voice.speak(text), kill: () => voice.kill() };
};
macSay.create = { true: withoutSpeed, false: createMacSay }[String('FAKE_VOICE_WITHOUT_SPEED' in process.env)];
