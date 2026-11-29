/**
 * 声: macOS の say コマンド
 *
 * 設定（環境変数）:
 *   VOICE_REPLY_MAC_VOICE  声の名前（初期値: Kyoko）
 *   VOICE_REPLY_OS_SPEED   速さの倍率（0.5〜2.0、初期値 1.4。Windows の声と共通）。lib/os-speed.js で 0.1 刻みに丸めて読み、
 *                          SAY_RATE_BY_SPEED で say -r の値に変える
 */
'use strict';

const { spawn } = require('node:child_process');
const { parseOsSpeed } = require('../lib/os-speed');

const DEFAULT_VOICE = 'Kyoko';

/**
 * VOICE_REPLY_OS_SPEED の倍率（0.1 刻み）から、say -r に渡す値（1分あたりの語数）を引く表。
 *
 * 決め方: AivisSpeech のまお、Kyoko、Haruka を同じ 101 文字の文章で測り、倍率ごとに、まおのその倍率での 1 秒あたりの文字数に
 *   一番近い Kyoko の段を選んだ（まおは 3 回作った平均。Kyoko は compact（say -v Kyoko が使う声）で測った）。
 *   Kyoko の say -r は段に分かれていて、段の中では速さが変わらない。値は、段の端を避けて段の中ほどにした
 *   （185 と 215 は、5 刻みで測ると 1 つだけの段）。
 *   まおの速さは倍率に比例しない（2.0 でも 1.0 の約 1.75 倍）ので、計算式ではなく、この表で変える。
 * 同じ速さになる倍率: 0.5 と 0.6（Kyoko はこれより遅くできない。0.5 は、まおより約 21% 速い）、1.7 と 1.8（同じ段）。
 * 初期値 1.4 の 253 は、0.3.0 までの初期値 260 と同じ段（246〜260）で、同じ速さ。
 * ほかの声（VOICE_REPLY_MAC_VOICE）や enhanced の Kyoko は段が違う可能性があり、まおとのずれが大きくなることがある。
 * 測った値は issue #10 を参照。各行のコメントは、まおの 1 秒あたりの文字数と、選んだ段（その段の 1 秒あたりの文字数）
 */
const SAY_RATE_BY_SPEED = new Map([
  [0.5, 5], //   まお 2.97、段 1〜10（3.59）
  [0.6, 5], //   まお 3.51、段 1〜10（3.59）
  [0.7, 60], //  まお 4.05、段 50〜75（4.14）
  [0.8, 102], // まお 4.58、段 100〜105（4.48）
  [0.9, 130], // まお 5.05、段 110〜150（4.89）
  [1.0, 185], // まお 5.51、段 185（5.58）
  [1.1, 205], // まお 5.98、段 200〜210（6.03）
  [1.2, 215], // まお 6.45、段 215（6.36）
  [1.3, 240], // まお 6.86、段 235〜245（6.95）
  [1.4, 253], // まお 7.36、段 246〜260（7.29）
  [1.5, 268], // まお 7.74、段 261〜275（7.67）
  [1.6, 285], // まお 8.14、段 280〜290（8.09）
  [1.7, 302], // まお 8.56、段 295〜310（8.55）
  [1.8, 302], // まお 8.87、段 295〜310（8.55）
  [1.9, 325], // まお 9.25、段 315〜335（9.22）
  [2.0, 352], // まお 9.57、段 340〜365（9.83）
]);

/**
 * -r 260 のときに、1 秒に読む文字数（速さの見積もりの基準）。
 * Kyoko で本物の返事の要約を測ると約 8.3 文字（一番遅いもので 7.78 文字）だった。上限を長めに見積もる向きに、少し小さい 8 にする。
 * 初期値の 253 は 260 と同じ段で、実際の速さは同じ。見積もりは -r に比例させるので約 3% 遅め（上限が長くなる向き）になる。
 */
const MEASURED_RATE = 260;
const CHARS_PER_SECOND_AT_MEASURED_RATE = 8;
/**
 * これより大きい -r を指定しても、声は速くならない（Kyoko で測ると、-r 200〜700 では速さが -r にほぼ比例し、770 より上は頭打ちだった）。
 * 見積もりもここで頭打ちにする。頭打ちにしないと、770 より上の -r で実際より速く見積もり、上限が短くなりすぎて、ふつうの読み上げを途中で止めてしまう
 * （SAY_RATE_BY_SPEED の値は 352 までなので、今の表では頭打ちにならない）。
 * なお -r 200 より下は、設定ほど遅くならない（実際は見積もりより速く読み終わる）ので、比例のまま見積もっても上限が短くなる向きにはずれない。
 */
const MAX_EFFECTIVE_RATE = 770;

/** macOS の say コマンドで読み上げる */
class MacSay {
  #voice;
  #rate;
  #proc = null;

  constructor(voice, rate) {
    this.#voice = voice;
    this.#rate = rate;
  }

  speak(text, { onSegment = () => {} } = {}) {
    // 全体を1つの区切りとして読む（読み上げの時間の上限は、全体に1つ）
    onSegment(text, this);
    return new Promise((resolve) => {
      this.#proc = spawn('say', ['-v', this.#voice, '-r', String(this.#rate)], {
        stdio: ['pipe', 'inherit', 'inherit'],
      });
      this.#proc.on('error', () => resolve());
      this.#proc.on('close', () => resolve());
      this.#proc.stdin.on('error', () => {}); // say が先に終了した場合の EPIPE を無視する
      this.#proc.stdin.end(text, 'utf8');
    });
  }

  kill() {
    if (this.#proc && this.#proc.exitCode === null && this.#proc.signalCode === null) {
      this.#proc.kill('SIGKILL');
    }
  }

  /**
   * 1 秒に読む文字数（速さの設定から見積もる）。-r にほぼ比例し、MAX_EFFECTIVE_RATE で頭打ちにする。
   * Kyoko で測った値なので、VOICE_REPLY_MAC_VOICE でほかの声にしたときは、実際の速さとずれることがある。
   */
  charsPerSecond() {
    return (CHARS_PER_SECOND_AT_MEASURED_RATE * Math.min(this.#rate, MAX_EFFECTIVE_RATE)) / MEASURED_RATE;
  }
}

/** 環境変数の設定から作る */
function create(env) {
  return new MacSay(env.VOICE_REPLY_MAC_VOICE || DEFAULT_VOICE, SAY_RATE_BY_SPEED.get(parseOsSpeed(env.VOICE_REPLY_OS_SPEED)));
}

module.exports = { create };
