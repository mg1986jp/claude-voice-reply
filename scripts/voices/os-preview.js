/**
 * 声を選ぶ画面（voice-picker.js）の、OS の声の試し聞き
 *
 * OS の声は、読み始めてから鳴り始めるまでに時間がかかる。2026-12-09 に、macOS 26 の Intel の Mac で測った値は次のとおり
 *   say を起動してから鳴り始めるまで：約 1.9 秒（エンジンが合成で CPU を使っている間は約 2.2 秒）
 *   say を先に起動しておき、文を渡してから鳴り始めるまで：約 1.3 秒
 *   起動したままの NSSpeechSynthesizer で鳴り始めるまで：約 0.7 秒
 * どれも、声を速く切り替えて聞くと、次の試し聞きが来るまでに、ほとんど聞こえない。
 *
 * 試し聞きの文は声ごとに決まっているので、次のようにする
 *   1. 画面を開いたら、声ごとの試し聞きを、鳴らさずに WAV に書いておく（prepare()）
 *      - 書くのは声の render()（mac-say.js、windows-sapi.js）
 *      - 読み上げと同じコマンド、声、速さで書くので、聞こえる声は読み上げと同じになる
 *   2. 選ばれたら、先に起動しておいた再生のプロセス（lib/spare-players.js）で鳴らす
 *      - 頼んでから鳴り始めるまで、約 0.02〜0.03 秒
 *
 *   new OsPreviewAudio({ parentDir, makeVoice, players })
 *       parentDir の下の preview-（pid）に WAV を書く。makeVoice(name) は、render() を持つ OS の声を作る
 *       （voices/index.js の getOsVoice()）。players は、再生のプロセスを受け取って返す所（lib/spare-players.js）。
 *       前に落ちた係が残したフォルダ（pid のプロセスがもういないもの）は、ここで消す
 *   prepare(items)     [{ name, text }] を、RENDER_CONCURRENCY ずつ、並んだ順に書く
 *   voice(name, text)  その声の試し聞きを鳴らす声（RenderedVoice）。鳴らすとき（speak()）に、まだ書き始めていなければ、書き始める
 *                      （並んだ順を待たない）。声を作っただけでは書き始めない（続けて押して通り過ぎた行の声を、待っている間に書き始めないため）
 *   canRender(name, text)  その声の試し聞きを WAV に書けるか（まだなら書いてみる）。声を決めたあとに、その声で読めるかを確かめるのに使う（#79）
 *   close()            書いている途中のものを取りやめ、フォルダを消す
 *
 * RenderedVoice は、AivisHub の声の試し聞きの音声（hub/sample-audio.js が落として取っておいた WAV か m4a）を鳴らすのにも使う（voice-picker.js）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isAlive } = require('../engines/engine-files');
const { SpeakOutcome } = require('./engine-voice');

/**
 * 同時に書く数。2026-12-09 に macOS 26 で、10 の声を 2 つずつ書くと全部で約 8 秒、1 つにつき CPU は約 0.5 秒だった
 * （say は待ち時間が長く、CPU はあまり使わない）
 */
const RENDER_CONCURRENCY = 2;

/** 係ごとのフォルダの名前（preview-（pid）） */
const DIR_PATTERN = /^preview-(\d+)$/;

/** 用意した音声のファイルを鳴らす声。OS の声なら書いておいた WAV（OsPreviewAudio の voice()）、AivisHub の声なら落とした WAV か m4a */
class RenderedVoice {
  #file;
  #players;
  #isRendered;
  /** 鳴らしている間だけ持つ、再生のプロセス（鳴らしていなければ null） */
  #player = null;
  #killed = false;
  #started = false;
  /** 音声のファイルができるのを待っている間に止められたら、待つのをやめる */
  #stopWaiting = () => {};

  /**
   * @param {() => Promise<string|null>} file    音声のファイル（WAV か m4a）のパス（用意できなかったときは null）を返す。まだ書き始めて（落とし
   *                                              始めて）いなければ始める（speak() で呼ぶ）
   * @param {{ take: () => object|null, giveBack: () => void }} players  再生のプロセスを受け取り、鳴らし終えたら（止められたときも）、
   *                                              終わらせずに返す所（lib/spare-players.js）。受け取るのは、音声のファイルができてから
   * @param {() => boolean} isRendered            音声のファイルができているか（canPlayAtOnce()）
   */
  constructor(file, players, isRendered) {
    this.#file = file;
    this.#players = players;
    this.#isRendered = isRendered;
  }

  /** 作らずに、すぐ鳴らせるか（音声のファイルができているか。引数は、ほかの声とそろえるために受けるだけ）。reject しない */
  async canPlayAtOnce() {
    return this.#isRendered();
  }

  /** 音を鳴らし始めたか（声を選ぶ画面で、止めたのが鳴り始める前か後かを見分ける） */
  get started() {
    return this.#started;
  }

  /**
   * 用意した音声のファイルを鳴らす（読む文は、ファイルを作ったときに決まっている。引数は、ほかの声とそろえるために受けるだけ）。
   * まだ書いている（落としている）途中なら、終わるのを待つ。SpeakOutcome で resolve する（reject しない）
   */
  async speak() {
    if (this.#killed) return SpeakOutcome.STOPPED;
    const stopped = new Promise((resolve) => {
      this.#stopWaiting = () => resolve(null);
    });
    const file = await Promise.race([this.#file(), stopped]);
    if (this.#killed) return SpeakOutcome.STOPPED;
    if (file === null) return SpeakOutcome.FAILED_BEFORE_START;
    const player = this.#players.take();
    if (player === null) return SpeakOutcome.FAILED_BEFORE_START;
    this.#player = player;
    try {
      const { played, started } = await player.play(file);
      this.#started = started;
      if (this.#killed) return SpeakOutcome.STOPPED;
      if (played) return SpeakOutcome.FINISHED;
      return started ? SpeakOutcome.FAILED : SpeakOutcome.FAILED_BEFORE_START;
    } finally {
      // 返したあとは、ほかの声が使うので、あとから来た kill() で止めないよう手放す
      this.#player = null;
      this.#players.giveBack();
    }
  }

  /** すぐに止める（書き終わるのを待っているなら待つのをやめ、鳴っている音を止める） */
  kill() {
    this.#killed = true;
    this.#stopWaiting();
    this.#player?.stop();
  }
}

/** OS の声の試し聞きを、先に WAV に書いておくもの（ファイルの頭の説明） */
class OsPreviewAudio {
  #dir;
  #makeVoice;
  #players;
  #abort = new AbortController();
  /**
   * 声の名前ごとの { text, file（書く WAV のパス）, done（書き終わりの Promise。まだ書き始めていなければ null）,
   * rendered（書き終えたか） }
   */
  #renders = new Map();
  /** prepare() で並べた、まだ書き始めていない声の名前 */
  #queue = [];
  #running = 0;
  #closed = false;

  /**
   * @param {{ parentDir: string, makeVoice: (name: string) => { render: Function }, players: object }} options
   */
  constructor({ parentDir, makeVoice, players }) {
    this.#dir = path.join(parentDir, `preview-${process.pid}`);
    this.#makeVoice = makeVoice;
    this.#players = players;
    removeLeftovers(parentDir);
  }

  /** 声ごとの試し聞きを書き始める。close() のあとは何もしない */
  prepare(items) {
    if (this.#closed) return;
    for (const { name, text } of items) {
      if (this.#entry(name, text).done === null) this.#queue.push(name);
    }
    this.#pump();
  }

  /** その声の試し聞きを鳴らす声 */
  voice(name, text) {
    const entry = this.#entry(name, text);
    const file = () => {
      if (entry.done === null) this.#render(name);
      return entry.done;
    };
    return new RenderedVoice(file, this.#players, () => entry.rendered);
  }

  /** その声の試し聞きを WAV に書けるか（書いてあれば true。まだなら、書き終わるのを待つ）。reject しない */
  async canRender(name, text) {
    const entry = this.#entry(name, text);
    if (entry.done === null) this.#render(name);
    return (await entry.done) !== null;
  }

  /** 書いている途中のものを取りやめ、書き終わるのを待ってからフォルダを消す。reject しない */
  async close() {
    this.#closed = true;
    this.#abort.abort();
    this.#removeDir();
    // 取りやめた say（PowerShell）が終わるのを待って、もう一度消す（終わる前に書いたファイルが残らないように）
    await Promise.all([...this.#renders.values()].map((entry) => entry.done));
    this.#removeDir();
  }

  #entry(name, text) {
    if (!this.#renders.has(name)) {
      const file = path.join(this.#dir, `${this.#renders.size}.wav`);
      this.#renders.set(name, { text, file, done: null, rendered: false });
    }
    return this.#renders.get(name);
  }

  /** 並べた声を、RENDER_CONCURRENCY を超えないように書き始める */
  #pump() {
    while (!this.#closed && this.#running < RENDER_CONCURRENCY && this.#queue.length > 0) {
      const name = this.#queue.shift();
      if (this.#renders.get(name).done === null) this.#render(name);
    }
  }

  #render(name) {
    const entry = this.#renders.get(name);
    this.#running += 1;
    entry.done = this.#write(name, entry).then((file) => {
      entry.rendered = file !== null;
      this.#running -= 1;
      this.#pump();
      return file;
    });
  }

  /** WAV を書く。書けたらパス、書けなかったとき（取りやめたときも）は null。reject しない */
  async #write(name, entry) {
    if (this.#closed) return null;
    try {
      fs.mkdirSync(this.#dir, { recursive: true });
      return (await this.#makeVoice(name).render(entry.text, entry.file, this.#abort.signal)) ? entry.file : null;
    } catch {
      return null;
    }
  }

  #removeDir() {
    try {
      fs.rmSync(this.#dir, { recursive: true, force: true });
    } catch {
      // 消せなかったものは、次に画面を開いたときに removeLeftovers() で消す
    }
  }
}

/** 前に落ちた係が残したフォルダ（preview-（pid）で、pid のプロセスがもういないもの）を消す */
function removeLeftovers(parentDir) {
  let names;
  try {
    names = fs.readdirSync(parentDir);
  } catch {
    return;
  }
  for (const name of names) {
    const pid = Number(DIR_PATTERN.exec(name)?.[1]);
    if (!Number.isInteger(pid) || pid === process.pid || isAlive(pid)) continue;
    try {
      fs.rmSync(path.join(parentDir, name), { recursive: true, force: true });
    } catch {
      // 消せなければ、次の機会に消す
    }
  }
}

module.exports = { OsPreviewAudio, RenderedVoice };
