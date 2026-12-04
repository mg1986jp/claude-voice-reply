/**
 * 起動したエンジン（起動した処理の子プロセス）
 *
 * 起動するのは、入れる処理（engines/installer.js。確かめたら止める）と、見張り役（engines/keeper.js。使われなくなったら止める）。
 * 標準出力は捨て、標準エラー出力だけを engine.log に書く（起動のたびに作り直す）。
 * 標準出力には、読んだ文章の入ったアクセスログが出るため（どちらのエンジンも、アクセスログは標準出力に出る。2026-12-03 に確かめた）
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');

/** 止めてから、エンジンが終わるのを待つ上限。過ぎたら強制的に終わらせる */
const STOP_TIMEOUT_MS = 15 * 1000;

class LaunchedEngine {
  #child;
  /** エンジンが終わったら（起動できなかったときも）resolve する */
  #exited;
  /** エンジンが終わった理由。動いている間は null */
  #ended = null;
  /** エンジンが終わったときの様子（ExitInfo）。動いている間は null */
  #exitInfo = null;
  /** stop() で止めたか */
  #stopRequested = false;
  /** stop() で、STOP_TIMEOUT_MS のうちに終わらず、強制的に終わらせたか */
  #forced = false;

  /**
   * @param {object} engine  表のエンジン（args を使う）
   * @param {object} paths   engine-files.js の enginePaths() が返すもの（executable、install、log を使う）
   */
  constructor(engine, paths) {
    const log = fs.openSync(paths.log, 'w');
    try {
      this.#child = childProcess.spawn(paths.executable, engine.args, {
        cwd: paths.install,
        stdio: ['ignore', 'ignore', log],
        windowsHide: true,
      });
    } finally {
      fs.closeSync(log);
    }
    this.#exited = new Promise((resolve) => {
      this.#child.once('error', (error) => {
        this.#ended = `起動できなかった（${error.message}）`;
        this.#exitInfo = { error, code: null, signal: null, stopRequested: this.#stopRequested, forced: this.#forced };
        resolve();
      });
      this.#child.once('exit', (code, signal) => {
        this.#ended = `起動の途中で終わった（${signal === null ? `終了コード ${code}` : signal}）`;
        this.#exitInfo = { error: null, code, signal, stopRequested: this.#stopRequested, forced: this.#forced };
        resolve();
      });
    });
  }

  /** エンジンが終わった理由。動いている間は null */
  get ended() {
    return this.#ended;
  }

  /** エンジンのプロセスの番号。起動できなかったときは undefined */
  get pid() {
    return this.#child.pid;
  }

  /**
   * エンジンが終わったら（起動できなかったときも）、終わったときの様子で resolve する。
   * ExitInfo: { error（起動できなかったときの Error。ほかは null）, code, signal, stopRequested（stop() で止めたか）,
   *             forced（stop() で、時間内に終わらず強制的に終わらせたか） }。
   * Windows では、stop() の kill() で強制終了しても、signal は SIGTERM と出る（Node の決まり。2026-12-03 に Windows 11 で確かめた）。
   * signal から「シグナルを受けて自分で終わった」と読み取らず、stopRequested で、止めたのかを見分ける
   */
  get exited() {
    return this.#exited.then(() => this.#exitInfo);
  }

  /**
   * すぐに止める（終わるのを待たない。Mac は SIGTERM、Windows は強制終了）。見張り役が思いがけない失敗で落ちる直前に、
   * エンジンを取り残さないために使う
   */
  killNow() {
    if (this.#ended !== null) return;
    this.#stopRequested = true;
    this.#child.kill();
  }

  /**
   * 止めて、終わるのを待つ。STOP_TIMEOUT_MS のうちに終わらなければ、強制的に終わらせる。reject しない。
   * Mac では kill() が SIGTERM を送り、エンジンが自分で終わる。Windows には POSIX のシグナルがないので、
   * kill() はシグナルの名前によらず、そのまま強制終了になる（Node の決まり）。
   * AivisSpeech Engine は、起動の途中の約 3 秒だけ子のプロセスを動かし、その子は自分で終わるので、止める時点ではいない。
   * そのため、Windows で親のプロセスだけを強制終了しても、プロセスは残らない（2026-12-03 に Windows 11 で確かめた）。
   * エンジンの版を上げたら、止めたあとにプロセスが残らないかを確かめ直す
   */
  async stop() {
    if (this.#ended !== null) return;
    this.#stopRequested = true;
    this.#child.kill();
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS);
    });
    const exited = await Promise.race([this.#exited.then(() => true), timedOut]);
    clearTimeout(timer);
    if (exited) return;
    this.#forced = true;
    this.#child.kill('SIGKILL');
    await this.#exited;
  }
}

module.exports = { LaunchedEngine, STOP_TIMEOUT_MS };
