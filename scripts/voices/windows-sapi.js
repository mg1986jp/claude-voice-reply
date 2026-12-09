/**
 * 声: Windows の SAPI の声（Windows PowerShell 5.1 の System.Speech で読む）
 *
 * 設定（環境変数）:
 *   VOICE_REPLY_WIN_VOICE  声の名前（初期値: 選んだ声（データフォルダの current-voice.json の osVoice）、なければ Microsoft Haruka Desktop）
 *                          指定した声が入っていなければ、日本語の声に切り替える
 *   VOICE_REPLY_OS_SPEED   速さの倍率（0.5〜2.0、初期値 1.4。Mac の声と共通）。lib/os-speed.js で 0.1 刻みに丸めて読み、
 *                          RATE_BY_SPEED で System.Speech の Rate に変える
 *
 * 声を選ぶ画面（voice-picker.js）には、読み上げと同じ仕組み（System.Speech の GetInstalledVoices()）で、
 * 使える（Enabled）日本語（ja-JP）の声を出す（listJapaneseVoices()）。
 * 画面の試し聞きは、読み上げと同じスクリプトで、先に WAV に書いておく（render()。voices/os-preview.js）。
 */
'use strict';

const { spawn } = require('node:child_process');
const { WIN_POWERSHELL } = require('../lib/windows');
const { parseOsSpeed } = require('../lib/os-speed');
const { readCommandOutput } = require('../lib/command-output');

const DEFAULT_VOICE = 'Microsoft Haruka Desktop';

/** 声の一覧を待つ上限（Windows PowerShell 5.1 の起動と、System.Speech の読み込みの分） */
const LIST_TIMEOUT_MS = 15 * 1000;

/**
 * VOICE_REPLY_OS_SPEED の倍率（0.1 刻み）から、System.Speech の Rate（-10〜10 の整数。0 が標準の速さ）を引く表。
 *
 * 決め方: AivisSpeech の初期の声（まお）、Kyoko、Haruka を同じ 101 文字の文章で測り、倍率ごとに、まおのその倍率での 1 秒あたりの文字数に
 *   一番近い Haruka（Microsoft Haruka Desktop）の Rate を選んだ（まおは 3 回作った平均。Haruka は Rate -10〜10 を 1 回ずつ測った）。
 *   まおの速さは倍率に比例しない（2.0 でも 1.0 の約 1.75 倍）ので、計算式ではなく、この表で変える。
 * Rate は整数で、1 段で約 11.6% 速くなる。そのため同じ速さになる倍率がある: 1.0 と 1.1、1.3 と 1.4、1.5 と 1.6、1.7 と 1.8 と 1.9。
 * SSML の prosody rate で指定しても Rate の段にそろえられ、細かくならない（issue #10）。
 * 初期値 1.4 は、0.3.0 までの初期値と同じ Rate 3。
 * ほかの日本語の声に切り替わったときは、段が違う可能性があり、まおとのずれが大きくなることがある。
 * 測った値は issue #10 を参照。各行のコメントは、まおの 1 秒あたりの文字数と、選んだ Rate の 1 秒あたりの文字数
 */
const RATE_BY_SPEED = new Map([
  [0.5, -5], // まお 2.97、Haruka 2.98
  [0.6, -4], // まお 3.51、Haruka 3.34
  [0.7, -2], // まお 4.05、Haruka 4.15
  [0.8, -1], // まお 4.58、Haruka 4.64
  [0.9, 0], //  まお 5.05、Haruka 5.18
  [1.0, 1], //  まお 5.51、Haruka 5.76
  [1.1, 1], //  まお 5.98、Haruka 5.76
  [1.2, 2], //  まお 6.45、Haruka 6.43
  [1.3, 3], //  まお 6.86、Haruka 7.18
  [1.4, 3], //  まお 7.36、Haruka 7.18
  [1.5, 4], //  まお 7.74、Haruka 8.01
  [1.6, 4], //  まお 8.14、Haruka 8.01
  [1.7, 5], //  まお 8.56、Haruka 8.94
  [1.8, 5], //  まお 8.87、Haruka 8.94
  [1.9, 5], //  まお 9.25、Haruka 8.94
  [2.0, 6], //  まお 9.57、Haruka 9.98
]);

/**
 * Rate 3 のときに、1 秒に読む文字数（速さの見積もりの基準）。
 * Haruka で本物の返事の要約 14 件を測ると 7.91〜9.09 文字（中央値 8.36）だった。上限を長めに見積もる向きに、少し小さい 8 にする。
 */
const MEASURED_RATE = 3;
const CHARS_PER_SECOND_AT_MEASURED_RATE = 8;
/** Rate を 1 上げるごとに、1 秒に読む文字数が何倍になるか（Haruka で Rate -10〜10 を測った値） */
const SPEED_STEP = 1.116;

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す読み上げスクリプト
 *
 * - 文章は標準入力から UTF-8 のバイト列として読む
 *   （PowerShell 5.1 は標準入力を OEM コードページ（日本語環境では cp932）で解釈するため、そのままだと化ける）
 * - 声と速さは環境変数で受け取る（コマンドラインに埋め込むと引用符の扱いが必要になるため）
 * - 声は「指定した声 → 日本語の女性の声 → 日本語の声」の順に、入っているものを選ぶ
 * - Speak() は合成しながら再生し、読み終わるまで戻らない
 * - 環境変数 VOICE_REPLY_SAPI_OUTPUT にパスがあれば、鳴らさずに、そのパスに WAV で書く（render()。声を選ぶ画面の試し聞き）
 */
const SPEAK_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Speech
$buffer = New-Object System.IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($buffer)
$text = [System.Text.Encoding]::UTF8.GetString($buffer.ToArray())
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
  $japanese = @($voices | Where-Object { $_.Culture.Name -eq 'ja-JP' })
  $candidates = @($voices | Where-Object { $_.Name -eq $env:VOICE_REPLY_SAPI_VOICE }) + @($japanese | Where-Object { $_.Gender -eq 'Female' }) + $japanese
  if ($candidates.Count -gt 0) { $synth.SelectVoice($candidates[0].Name) }
  $synth.Rate = [int]$env:VOICE_REPLY_SAPI_RATE
  if ($env:VOICE_REPLY_SAPI_OUTPUT) { $synth.SetOutputToWaveFile($env:VOICE_REPLY_SAPI_OUTPUT) } else { $synth.SetOutputToDefaultAudioDevice() }
  $synth.Speak($text)
} finally {
  $synth.Dispose()
}
`;

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す、日本語の声の一覧を出すスクリプト（声を選ぶ画面）
 *
 * - 読み上げ（SPEAK_SCRIPT）と同じく、GetInstalledVoices() のうち Enabled で、Culture が ja-JP の声を選ぶ
 * - 名前を 1 行に 1 つ、UTF-8（BOM なし）で出す（PowerShell 5.1 の標準出力は、そのままでは OEM コードページになるため）
 */
const LIST_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo } |
    Where-Object { $_.Culture.Name -eq 'ja-JP' } | ForEach-Object { [Console]::Out.WriteLine($_.Name) }
} finally {
  $synth.Dispose()
}
`;

/** Windows の System.Speech（SAPI の声）で読み上げる */
class WindowsSapi {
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
      this.#proc = this.#spawn(text, '', { stdio: ['pipe', 'inherit', 'inherit'] });
      this.#proc.on('error', () => resolve());
      this.#proc.on('close', () => resolve());
    });
  }

  /**
   * 文を、鳴らさずに WAV のファイルに書く（声を選ぶ画面の試し聞き。voices/os-preview.js）。読み上げと同じ声と速さで書く。
   * 書けたら true。書けなかったとき、signal で取りやめたとき（PowerShell を止める）は false。reject しない
   */
  render(text, file, signal) {
    return new Promise((resolve) => {
      const proc = this.#spawn(text, file, { stdio: ['pipe', 'ignore', 'ignore'], signal });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    });
  }

  /** SPEAK_SCRIPT を起動し、文を標準入力に書く。output が '' なら鳴らし、パスなら WAV に書く */
  #spawn(text, output, options) {
    const encoded = Buffer.from(SPEAK_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn(WIN_POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      ...options,
      windowsHide: true,
      env: {
        ...process.env,
        VOICE_REPLY_SAPI_VOICE: this.#voice,
        VOICE_REPLY_SAPI_RATE: String(this.#rate),
        VOICE_REPLY_SAPI_OUTPUT: output,
      },
    });
    proc.stdin.on('error', () => {}); // PowerShell が先に終了した場合の EPIPE を無視する
    proc.stdin.end(text, 'utf8');
    return proc;
  }

  kill() {
    // 読み上げは PowerShell のプロセスの中で行うため、プロセスを終わらせれば声も止まる
    if (this.#proc && this.#proc.exitCode === null && this.#proc.signalCode === null) {
      this.#proc.kill();
    }
  }

  /**
   * 1 秒に読む文字数（速さの設定から見積もる）。
   * Haruka で測った値なので、ほかの日本語の声に切り替わったときは、実際の速さとずれることがある
   * （読み上げの時間の上限は、見積もりの 2.5 倍に 30 秒を足すので、2.5 倍までの遅さなら上限に届かない）。
   */
  charsPerSecond() {
    return CHARS_PER_SECOND_AT_MEASURED_RATE * SPEED_STEP ** (this.#rate - MEASURED_RATE);
  }
}

/**
 * 環境変数の設定から作る
 * @param {string|null} savedName  選んだ OS の声の名前（current-voice.json の osVoice）。環境変数のほうが先に効く
 */
function create(env, savedName = null) {
  return createNamed(env, env.VOICE_REPLY_WIN_VOICE || savedName || DEFAULT_VOICE);
}

/**
 * 声の名前を決めて作る（声を選ぶ画面の試し聞きを書く render()。環境変数の声の設定は見ない）。速さは環境変数の設定を使う。
 * 読み上げと同じく、その声が入っていなければ、日本語の声に切り替わる
 */
function createNamed(env, name) {
  return new WindowsSapi(name, RATE_BY_SPEED.get(parseOsSpeed(env.VOICE_REPLY_OS_SPEED)));
}

/**
 * 画面に出す名前。SAPI の声の名前の頭の「Microsoft 」と、後ろの「 Desktop」を除く（Microsoft Haruka Desktop は Haruka。
 * 試し聞きの「こんにちは、（名前）です。」で名乗る名前も、これにする）
 */
function displayName(name) {
  return name.replace(/^Microsoft\s+/, '').replace(/\s+Desktop$/, '');
}

/** 一覧のスクリプトの出力（1 行に 1 つの名前）から、声の名前を、出てきた順に返す（空の行と、同じ名前の 2 つ目からは除く） */
function parseVoiceNames(output) {
  const names = output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  return [...new Set(names)];
}

/**
 * 日本語の声の一覧（声を選ぶ画面）。{ name（声の名前）, displayName（画面に出す名前）, spokenName（試し聞きで名乗る名前） } を、
 * System.Speech が返した順に返す。一覧を取れなかったときは null
 */
async function listJapaneseVoices() {
  const encoded = Buffer.from(LIST_SCRIPT, 'utf16le').toString('base64');
  const output = await readCommandOutput(WIN_POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeoutMs: LIST_TIMEOUT_MS,
  });
  if (output === null) return null;
  return parseVoiceNames(output).map((name) => ({ name, displayName: displayName(name), spokenName: displayName(name) }));
}

module.exports = { create, createNamed, listJapaneseVoices };
