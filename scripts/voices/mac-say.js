/**
 * 声: macOS の say コマンド
 *
 * 設定（環境変数）:
 *   VOICE_REPLY_MAC_VOICE  声の名前（初期値: 選んだ声（データフォルダの current-voice.json の osVoice）、なければ Kyoko）
 *   VOICE_REPLY_OS_SPEED   速さの倍率（0.5〜2.0、初期値 1.4。Windows の声と共通）。lib/os-speed.js で 0.1 刻みに丸めて読み、
 *                          SAY_RATE_BY_SPEED で say -r の値と、速さの見積もりに使う段の速さを引く
 *
 * 声を選ぶ画面（voice-picker.js）には、say -v '?' の一覧のうち、日本語（ja_JP）の声を出す（listJapaneseVoices()）。
 * 画面の試し聞きは、say -o で先に WAV に書いておく（render()。voices/os-preview.js）。
 */
'use strict';

const { spawn } = require('node:child_process');
const { parseOsSpeed } = require('../lib/os-speed');
const { readCommandOutput } = require('../lib/command-output');

const DEFAULT_VOICE = 'Kyoko';

/** 声の一覧（say -v '?'）を待つ上限。ふつうは 0.1 秒ほどで終わる */
const LIST_TIMEOUT_MS = 10 * 1000;

/**
 * say -v '?' の 1 行のうち、日本語の声の行。1 行は「名前  地域  # 見本の文」の形で、列は空白でそろえてある。
 * 名前には空白とかっこが入り（Kyoko (Enhanced)、Eddy (日本語（日本）)）、全角の文字があると列の位置がずれるので、列の位置では切らず、
 * 「空白、ja_JP、空白、#」の前までを名前とする（2026-12-09 に macOS 26 で、日本語の声は 10 個あった）
 */
const JAPANESE_VOICE_LINE = /^(\S.*?)\s+ja_JP\s+#/;

/**
 * render() で書く WAV のデータの形（16 ビットの整数、リトルエンディアン。周波数は声のまま。日本語の声はどれも 22050 Hz）。
 * say -o は、拡張子が .wav でも、形を指定しないと書けない（「Opening output file failed: fmt?」。2026-12-09 に macOS 26 で確かめた）
 */
const WAV_DATA_FORMAT = 'LEI16';

/**
 * VOICE_REPLY_OS_SPEED の倍率（0.1 刻み）から、Kyoko の段を引く表。
 * 各行は、say -r に渡す値（rate。1分あたりの語数）と、その段で測った 1 秒あたりの文字数（stepCharsPerSecond。101 文字の文章で測った値）。
 *
 * 決め方: AivisSpeech の初期の声（まお）、Kyoko、Haruka を同じ 101 文字の文章で測り、倍率ごとに、まおのその倍率での 1 秒あたりの文字数に
 *   一番近い Kyoko の段を選んだ（まおは 3 回作った平均。Kyoko は compact（say -v Kyoko が使う声）で測った）。
 *   Kyoko の say -r は段に分かれていて、段の中では速さが変わらない。値は、段の端を避けて段の中ほどにした
 *   （185 と 215 は、5 刻みで測ると 1 つだけの段）。
 *   まおの速さは倍率に比例しない（2.0 でも 1.0 の約 1.75 倍）ので、計算式ではなく、この表で変える。
 * 同じ速さになる倍率: 0.5 と 0.6（Kyoko はこれより遅くできない。0.5 は、まおより約 21% 速い）、1.7 と 1.8（同じ段）。
 * 初期値 1.4 の 253 は、0.3.0 までの初期値 260 と同じ段（246〜260）で、同じ速さ。
 * ほかの声（VOICE_REPLY_MAC_VOICE）や enhanced の Kyoko は段が違う可能性があり、まおとのずれが大きくなることがある。
 * 測った値は issue #10 を参照。各行のコメントは、まおの 1 秒あたりの文字数と、選んだ段の say -r の範囲
 */
const SAY_RATE_BY_SPEED = new Map([
  [0.5, { rate: 5, stepCharsPerSecond: 3.59 }], //   まお 2.97、段 1〜10
  [0.6, { rate: 5, stepCharsPerSecond: 3.59 }], //   まお 3.51、段 1〜10
  [0.7, { rate: 60, stepCharsPerSecond: 4.14 }], //  まお 4.05、段 50〜75
  [0.8, { rate: 102, stepCharsPerSecond: 4.48 }], // まお 4.58、段 100〜105
  [0.9, { rate: 130, stepCharsPerSecond: 4.89 }], // まお 5.05、段 110〜150
  [1.0, { rate: 185, stepCharsPerSecond: 5.58 }], // まお 5.51、段 185
  [1.1, { rate: 205, stepCharsPerSecond: 6.03 }], // まお 5.98、段 200〜210
  [1.2, { rate: 215, stepCharsPerSecond: 6.36 }], // まお 6.45、段 215
  [1.3, { rate: 240, stepCharsPerSecond: 6.95 }], // まお 6.86、段 235〜245
  [1.4, { rate: 253, stepCharsPerSecond: 7.29 }], // まお 7.36、段 246〜260
  [1.5, { rate: 268, stepCharsPerSecond: 7.67 }], // まお 7.74、段 261〜275
  [1.6, { rate: 285, stepCharsPerSecond: 8.09 }], // まお 8.14、段 280〜290
  [1.7, { rate: 302, stepCharsPerSecond: 8.55 }], // まお 8.56、段 295〜310
  [1.8, { rate: 302, stepCharsPerSecond: 8.55 }], // まお 8.87、段 295〜310
  [1.9, { rate: 325, stepCharsPerSecond: 9.22 }], // まお 9.25、段 315〜335
  [2.0, { rate: 352, stepCharsPerSecond: 9.83 }], // まお 9.57、段 340〜365
]);

/**
 * 速さの見積もりの基準: -r 260 の段（246〜260）で、本物の返事の要約を 1 秒に何文字読むか。
 * Kyoko で測ると約 8.3 文字（一番遅いもので 7.78 文字）だった。上限を長めに見積もる向きに、少し小さい 8 にする。
 * 表の段の速さは 101 文字の文章で測ったもので、この段では 7.29 文字。読む文章が違うと 1 秒あたりの文字数も違うので、
 * 段の速さに「8 ÷ 7.29」を掛けて、要約を読むときの速さに合わせ直す（初期値 1.4 の段では、0.3.0 までと同じ 8 文字になる）。
 */
const REFERENCE_STEP_CHARS_PER_SECOND = 7.29;
const CHARS_PER_SECOND_AT_REFERENCE_STEP = 8;

/** macOS の say コマンドで読み上げる */
class MacSay {
  #voice;
  #rate;
  #stepCharsPerSecond;
  #proc = null;

  /**
   * @param {string} voice  声の名前
   * @param {{ rate: number, stepCharsPerSecond: number }} step  SAY_RATE_BY_SPEED の行（say -r の値と、その段の速さ）
   */
  constructor(voice, { rate, stepCharsPerSecond }) {
    this.#voice = voice;
    this.#rate = rate;
    this.#stepCharsPerSecond = stepCharsPerSecond;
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
   * 文を、鳴らさずに WAV のファイルに書く（声を選ぶ画面の試し聞き。voices/os-preview.js）。読み上げと同じ声と速さで書く。
   * 書けたら true。書けなかったとき、signal で取りやめたとき（say を止める）は false。reject しない
   */
  render(text, file, signal) {
    return new Promise((resolve) => {
      const proc = spawn('say', ['-v', this.#voice, '-r', String(this.#rate), '-o', file, `--data-format=${WAV_DATA_FORMAT}`], {
        stdio: ['pipe', 'ignore', 'ignore'],
        signal,
      });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
      proc.stdin.on('error', () => {}); // say が先に終了した場合の EPIPE を無視する
      proc.stdin.end(text, 'utf8');
    });
  }

  /**
   * 1 秒に読む文字数（速さの設定の段から見積もる）。8 × 段の 1 秒あたりの文字数 ÷ 7.29。
   * 101 文字の文章で測った段の速さを、-r 260 の段で要約を 1 秒 8 文字で読むことに合わせ直す（REFERENCE_STEP_CHARS_PER_SECOND を参照）。
   * Kyoko で測った値なので、VOICE_REPLY_MAC_VOICE でほかの声にしたときも、この見積もりを使う（実際の速さとずれることがある）。
   */
  charsPerSecond() {
    return (CHARS_PER_SECOND_AT_REFERENCE_STEP * this.#stepCharsPerSecond) / REFERENCE_STEP_CHARS_PER_SECOND;
  }
}

/**
 * 環境変数の設定から作る
 * @param {string|null} savedName  選んだ OS の声の名前（current-voice.json の osVoice）。環境変数のほうが先に効く
 */
function create(env, savedName = null) {
  return createNamed(env, env.VOICE_REPLY_MAC_VOICE || savedName || DEFAULT_VOICE);
}

/** 声の名前を決めて作る（声を選ぶ画面の試し聞きを書く render()。環境変数の声の設定は見ない）。速さは環境変数の設定を使う */
function createNamed(env, name) {
  return new MacSay(name, SAY_RATE_BY_SPEED.get(parseOsSpeed(env.VOICE_REPLY_OS_SPEED)));
}

/** say -v '?' の出力から、日本語の声の名前を、出てきた順に返す */
function parseJapaneseVoices(output) {
  return output
    .split('\n')
    .map((line) => JAPANESE_VOICE_LINE.exec(line)?.[1])
    .filter((name) => name !== undefined);
}

/**
 * 画面に出す名前。後ろの、言葉を示すかっこ（中にかっこがあるもの。「(日本語（日本）)」、英語の Mac では「(Japanese (Japan))」）を除く。
 * 「(Enhanced)」などの、声の種類を示すかっこは残す（Kyoko と Kyoko (Enhanced) を見分けるため）
 */
function displayName(name) {
  return name.replace(/\s+\([^()（）]*[(（][^()（）]*[)）]\)$/, '');
}

/** 試し聞きの「こんにちは、（名前）です。」で名乗る名前。後ろのかっこを全部除く（Kyoko (Enhanced) は Kyoko） */
function spokenName(name) {
  return name.replace(/\s+\(.*\)$/, '');
}

/**
 * 日本語の声の一覧（声を選ぶ画面）。{ name（say -v に渡す名前）, displayName（画面に出す名前）, spokenName（試し聞きで名乗る名前） } を、
 * say -v '?' に出てきた順に返す。一覧を取れなかったときは null
 */
async function listJapaneseVoices() {
  const output = await readCommandOutput('say', ['-v', '?'], { timeoutMs: LIST_TIMEOUT_MS });
  if (output === null) return null;
  return parseJapaneseVoices(output).map((name) => ({ name, displayName: displayName(name), spokenName: spokenName(name) }));
}

module.exports = { create, createNamed, listJapaneseVoices };
