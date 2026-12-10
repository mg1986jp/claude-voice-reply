/**
 * WAV ファイルを鳴らす（声に依存しない。鳴らし方は OS ごとに違う）
 *
 *   createWavPlayer(platform, { holdDeviceMs })  OS に合う鳴らし方を返す。対応していない OS では null。
 *                 holdDeviceMs  Mac で、温めたあと、音の装置をつかんでおく時間（ミリ秒。初期値 0 は、温めたらすぐに離す）。
 *                               声を選ぶ画面の試し聞きで、先に起動しておく控え（lib/spare-players.js）が使う。Windows では使わない
 *
 * 返すものは、次の 4 つを持つ:
 *   play(file): Promise<{ played, started }>  reject せず、次の 2 つで resolve する
 *                 played   最後まで鳴らしたか（止められたときや失敗したときは false）
 *                 started  音を鳴らし始めたか（音を出す処理が実際に始まったか。false なら、まだ何も聞こえていない）
 *   stop(): void  鳴っている音をすぐに止め、このあとの play() も鳴らさない（自分の子プロセスだけを止める）
 *   close(): void もう鳴らさないことを伝え、子プロセスを終わらせる（鳴っている音は最後まで鳴らす）
 *   usable: boolean  まだ鳴らせるか（stop() していない、子プロセスが終わっていない）。先に起動しておいた控え（lib/spare-players.js）が、
 *                 渡す前に、起動に失敗したものや ready を待ちきれずに止めたものを除くのに使う
 *
 * Windows: Windows PowerShell 5.1 を 1 つ起動したままにし、標準入力で受け取った WAV を System.Media.SoundPlayer で順に鳴らす。
 *          文ごとに PowerShell を起動すると、起動にかかる時間（0.2〜1 秒）が文と文の間に挟まるため。
 *          音は PowerShell のプロセスの中で鳴るので、プロセスを止めれば音も止まる。
 *          WAV を読み込めて、WAV の形をしていることを確かめてから、鳴らし始める（started）
 * Mac:     osascript（JavaScript for Automation）を 1 つ起動したままにし、標準入力で受け取った WAV を
 *          AVFoundation の AVAudioPlayer で順に鳴らす。WAV ごとに再生のプロセスを起動すると、1 回ごとに約 1 秒、
 *          音を鳴らす準備と片付けの時間が文と文の間に挟まるため（起動したままなら、1 回ごとに増えるのは約 0.1 秒）。
 *          音は osascript のプロセスの中で鳴るので、プロセスを止めれば音も止まる。
 *          WAV を読み込めてから、鳴らし始める（started）。読み込めない（ない、音声のファイルでない）ときは、何も鳴らさない。
 *          温めたあと、音を鳴らさずに 1.2〜3 秒たつと、OS が音の装置を止め、次に鳴らし始めるのに約 60 ミリ秒よけいにかかる
 *          （2026-12-10 に Intel の Mac で測ると、AVAudioPlayer の play の中で、待ちが 1.2 秒までは 5〜14 ミリ秒、3 秒では約 62 ミリ秒）。
 *          holdDeviceMs を渡すと、その時間は音量 0 の無音を鳴らし続けて、装置を止めさせない（同じ測り方で、3 秒待っても約 7 ミリ秒）。
 *          無音を鳴らしている間は、使っていないときの Mac のスリープを OS（coreaudiod）が止める
 *
 * どちらも、作った時点で再生のプロセスを起動しておく（最初の WAV ができるまでの間に、起動の時間を済ませるため）。
 * 共通の作りは PersistentPlayer にまとめ、OS ごとのクラス（PowerShellPlayer、OsascriptPlayer）は、起動するものと止め方などだけを決める。
 */
'use strict';

const { spawn } = require('node:child_process');
const { WIN_POWERSHELL } = require('./windows');

/** 鳴らさなかったとき（止めたあと、子プロセスが終わったあと） */
const NOT_PLAYED = Object.freeze({ played: false, started: false });

/** 子プロセスがまだ動いているか */
function isRunning(proc) {
  return proc.exitCode === null && proc.signalCode === null;
}

/**
 * 起動したままの再生のプロセス 1 つで、WAV を順に鳴らす（Windows と Mac で共通の作り）
 *
 * - 作った時点で再生のプロセスを起動しておく
 * - play(file) は、WAV のパスを 1 行、標準入力に書く。プロセスは標準出力に、鳴らし始めたら started、鳴らし終えたら played と書く
 * - プロセスが終わったら（起動できなかったときも）、鳴らしている WAV は鳴らせなかったことにし、このあとの play() は鳴らさない
 *
 * OS ごとのクラスが決めること（コンストラクターに渡す）:
 *   command, args, options  起動するコマンドと、その引数と、spawn() の options
 *   stopProcess(proc)       stop() の止め方
 *   readyTimeoutMs          ready を待つ上限（ミリ秒）。上限までに ready が来なければ、stop() と同じ止め方で止める。
 *                           null（初期値）なら ready を待たない
 *   readsFailed             failed で始まる行を、鳴らせなかった知らせとして読むか（初期値 false）。
 *                           started の前に届けば、started は false のまま
 */
class PersistentPlayer {
  #proc;
  #stopProcess;
  #readsFailed;
  #exited = false;
  #stopped = false;
  /** ready を待つタイマー。ready を待たないとき、ready が来たとき、タイマーが切れたとき、プロセスが終わったときは null */
  #readyTimer = null;
  /** 鳴らしている WAV: { resolve（play() の resolve）, started（started が届いたか） }。鳴らしていなければ null */
  #playing = null;

  constructor({ command, args, options, stopProcess, readyTimeoutMs = null, readsFailed = false }) {
    this.#stopProcess = stopProcess;
    this.#readsFailed = readsFailed;
    this.#proc = spawn(command, args, options);
    if (readyTimeoutMs !== null) {
      // ready が来ないまま固まったプロセスは止める。止まると close が来て、鳴らしている WAV は鳴らせなかったことになる。
      // タイマーは unref() しない（プロセスが動いている間は、どのみち Node は終わらない。終われば clearTimeout() する）
      this.#readyTimer = setTimeout(() => {
        this.#readyTimer = null;
        this.#stopProcess(this.#proc);
      }, readyTimeoutMs);
    }
    let pending = '';
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) this.#read(line.trim());
    });
    const onExit = () => {
      this.#exited = true;
      this.#clearReadyTimer();
      this.#settle(false);
    };
    this.#proc.on('error', onExit);
    this.#proc.on('close', onExit);
    this.#proc.stdin.on('error', () => {}); // プロセスが先に終了した場合の EPIPE を無視する
  }

  play(file) {
    if (this.#stopped || this.#exited) return Promise.resolve(NOT_PLAYED);
    return new Promise((resolve) => {
      this.#playing = { resolve, started: false };
      // ready を待つプロセスにも、ready を待たずに書いてよい（プロセスは、ready と書いてから読む）
      this.#proc.stdin.write(`${file}\n`, 'utf8');
    });
  }

  stop() {
    this.#stopped = true;
    if (isRunning(this.#proc)) this.#stopProcess(this.#proc);
  }

  get usable() {
    return !this.#stopped && !this.#exited;
  }

  close() {
    this.#proc.stdin.end();
  }

  /** プロセスが標準出力に書いた 1 行（前後の空白を除いたもの）を読む。知らない行は読み飛ばす */
  #read(message) {
    if (message === 'ready') this.#clearReadyTimer();
    if (message === 'started') this.#markStarted();
    if (message === 'played') this.#settle(true);
    if (this.#readsFailed && message.startsWith('failed')) this.#settle(false);
  }

  /**
   * ready を待つのをやめる。タイマーがないときは clearTimeout() を呼ばない
   * （Node のモックの時計は、古い版では止めるタイマーがないときの clearTimeout() で TypeError を投げるため。
   *  lib/speech-limit.js の SpeechLimitTimer と同じ）
   */
  #clearReadyTimer() {
    if (this.#readyTimer !== null) clearTimeout(this.#readyTimer);
    this.#readyTimer = null;
  }

  /** プロセスが鳴らし始めた。鳴らしている WAV がないときに届いたら、何もしない */
  #markStarted() {
    if (this.#playing) this.#playing.started = true;
  }

  /** 鳴らしている WAV の play() を終わらせる。鳴らしている WAV がなければ、何もしない */
  #settle(played) {
    const playing = this.#playing;
    this.#playing = null;
    if (playing) playing.resolve({ played, started: playing.started });
  }
}

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す再生のスクリプト
 *
 * - WAV のパスを標準入力から 1 行ずつ、UTF-8 で読む
 *   （PowerShell 5.1 は標準入力を OEM コードページ（日本語環境では cp932）で解釈するため、そのままだと日本語のパスが化ける）
 * - Load() で読み込み、WAV の形（先頭の RIFF と WAVE）を確かめてから、標準出力に started と書いて、PlaySync() で鳴らす。
 *   SoundPlayer の Load() は、ファイルがあるかしか確かめない（WAV でなくても通り、PlaySync() の中で失敗する）。
 *   そのため、WAV の形を自分で確かめてから started と書く（WAV でなければ、何も鳴らさずに失敗する）
 * - 1 つ鳴らし終えるたびに、標準出力に played と書く
 * - 標準入力が閉じられたら終わる。読み込めない、WAV でないなど、失敗したときもそこで終わる
 */
const PLAY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
while ($null -ne ($file = $reader.ReadLine())) {
  $player = New-Object System.Media.SoundPlayer $file
  try {
    $player.Load()
    $header = [System.Byte[]]::new(12)
    $stream = [System.IO.File]::OpenRead($file)
    try { $count = $stream.Read($header, 0, 12) } finally { $stream.Dispose() }
    $ascii = [System.Text.Encoding]::ASCII
    if ($count -lt 12 -or $ascii.GetString($header, 0, 4) -ne 'RIFF' -or $ascii.GetString($header, 8, 4) -ne 'WAVE') { throw "not a WAV file: $file" }
    [Console]::Out.WriteLine('started')
    [Console]::Out.Flush()
    $player.PlaySync()
  } finally {
    $player.Dispose()
  }
  [Console]::Out.WriteLine('played')
  [Console]::Out.Flush()
}
`;

/**
 * Windows: 起動したままの PowerShell 1 つで、順に鳴らす。
 * ready は待たず、failed も読まない（PLAY_SCRIPT は ready も failed も書かない。失敗したら PowerShell が終わる）
 */
class PowerShellPlayer extends PersistentPlayer {
  constructor() {
    super({
      command: WIN_POWERSHELL,
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PLAY_SCRIPT, 'utf16le').toString('base64')],
      options: { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
      // 引数なしの kill()（Windows では TerminateProcess で強制的に終わる）
      stopProcess: (proc) => proc.kill(),
    });
  }
}

/**
 * Mac の osascript が、起動してから ready と書くまでを待つ上限。
 * ready は、音を鳴らす仕組みを温め終えてから書く（Intel の Mac、Core i9-9980HK で測ると 0.5〜0.6 秒）。
 * 上限を過ぎたら osascript を止めて、鳴らせなかったことにする（鳴らし始めていなければ、エンジンの声は OS の声で読み直す）
 */
const READY_TIMEOUT_MS = 5000;

/**
 * osascript -l JavaScript -e に渡す再生のスクリプト（JavaScript for Automation）
 *
 * - 起動したら、音を鳴らす仕組みを温めてから（無音を音量 0 で鳴らす）、標準出力に ready と書く
 *   （温めないと、1 つ目だけ鳴り始めるまでに約 0.3 秒かかる）
 * - 引数（ミリ秒）があれば、温めた無音を、その時間だけ繰り返し鳴らしておく（鳴らし終えるのは待たない。音の装置を止めさせないため）。
 *   WAV を鳴らし始めたら、繰り返しはやめる（鳴らしている音が装置を使う）
 * - WAV のパスを標準入力から 1 行ずつ、UTF-8 で読む（読んだバイトは改行までそろってから文字にし、日本語の途中で区切られて届いても化けさせない）
 * - AVAudioPlayer で読み込めたら、標準出力に started と書いて鳴らし、鳴らし終えたら played と書く
 * - 読み込めない（ない、音声のファイルでない）、鳴らせないときは、何も鳴らさずに failed <理由> と書き、次の行を待つ
 * - 標準入力が閉じられたら終わる
 *
 * JavaScript for Automation の注意:
 *   - 標準出力には NSFileHandle で書く（console.log は標準エラーに出る）
 *   - NSError の受け取り口は $() にする（Ref() を渡すと osascript が落ちる）
 *   - NSData の length は、数ではなく文字列で返る
 * String.raw で書くので、スクリプトの中では、バッククォートと「$」に続く「{」を使わない（文字列は + でつなぐ）
 */
const MAC_PLAY_SCRIPT = String.raw`
ObjC.import('Foundation');
ObjC.import('AVFoundation');

const POLL_SECONDS = 0.005;
const WARM_UP_SAMPLES = 441;
const WARM_UP_MS = 20;

let holder = null;

const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
function writeLine(line) {
  stdout.writeData($(line + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}

function statusText(code) {
  const chars = [24, 16, 8, 0].map((shift) => (code >>> shift) & 0xff);
  return chars.every((c) => c >= 0x20 && c < 0x7f) ? "'" + String.fromCharCode(...chars) + "'" : String(code);
}

function silentWav(samples) {
  const bytes = [];
  const u16 = (n) => bytes.push(n & 0xff, (n >>> 8) & 0xff);
  const u32 = (n) => bytes.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const ascii = (text) => [...text].forEach((c) => bytes.push(c.charCodeAt(0)));
  ascii('RIFF'); u32(36 + samples * 2); ascii('WAVE');
  ascii('fmt '); u32(16); u16(1); u16(1); u32(22050); u32(44100); u16(2); u16(16);
  ascii('data'); u32(samples * 2);
  for (let i = 0; i < samples * 2; i++) bytes.push(0);
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let base64 = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    base64 += table[(n >>> 18) & 63] + table[(n >>> 12) & 63];
    base64 += i + 1 < bytes.length ? table[(n >>> 6) & 63] : '=';
    base64 += i + 2 < bytes.length ? table[n & 63] : '=';
  }
  return $.NSData.alloc.initWithBase64EncodedStringOptions($(base64), 0);
}

function waitUntilDone(player) {
  while (player.playing) delay(POLL_SECONDS);
}

function warmUp(holdMs) {
  const player = $.AVAudioPlayer.alloc.initWithDataError(silentWav(WARM_UP_SAMPLES), $());
  if (player.isNil()) return;
  player.volume = 0;
  if (holdMs > 0) {
    player.numberOfLoops = Math.ceil(holdMs / WARM_UP_MS) - 1;
    if (player.play) holder = player;
    return;
  }
  if (player.play) waitUntilDone(player);
}

function releaseHolder() {
  if (holder === null) return;
  holder.stop;
  holder = null;
}

function playFile(file) {
  const error = $();
  const player = $.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(file), error);
  if (player.isNil()) {
    writeLine(error.isNil() ? 'failed unknown error' : 'failed ' + error.domain.js + ' ' + statusText(error.code));
    return;
  }
  if (!player.prepareToPlay || !player.play) {
    writeLine('failed play() returned false');
    return;
  }
  writeLine('started');
  releaseHolder();
  waitUntilDone(player);
  writeLine('played');
}

function run(argv) {
  warmUp(Number(argv[0]) || 0);
  writeLine('ready');
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  let pending = $.NSMutableData.data;
  for (;;) {
    const chunk = stdin.availableData;
    if (Number(chunk.length) === 0) break;
    pending.appendData(chunk);
    const text = $.NSString.alloc.initWithDataEncoding(pending, $.NSUTF8StringEncoding);
    if (text.isNil()) continue;
    const lines = text.js.split('\n');
    const rest = lines.pop();
    pending = $.NSMutableData.dataWithData($(rest).dataUsingEncoding($.NSUTF8StringEncoding));
    for (const line of lines) {
      const file = line.replace(/\r$/, '');
      if (file !== '') playFile(file);
    }
  }
}
`;

/**
 * Mac: 起動したままの osascript 1 つで、順に鳴らす。
 * ready を READY_TIMEOUT_MS まで待ち、failed も読む（MAC_PLAY_SCRIPT は、読み込めない WAV に started の前に failed と書き、次の行を待つ）。
 * holdDeviceMs は、MAC_PLAY_SCRIPT に引数で渡す（ファイルの頭の説明）
 */
class OsascriptPlayer extends PersistentPlayer {
  constructor({ holdDeviceMs = 0 } = {}) {
    super({
      command: 'osascript',
      args: ['-l', 'JavaScript', '-e', MAC_PLAY_SCRIPT, String(holdDeviceMs)],
      options: { stdio: ['pipe', 'pipe', 'ignore'] },
      // 音は osascript の中で鳴るので、SIGKILL で止めれば音もすぐに止まる
      stopProcess: (proc) => proc.kill('SIGKILL'),
      readyTimeoutMs: READY_TIMEOUT_MS,
      readsFailed: true,
    });
  }
}

/** OS に合う鳴らし方を返す。対応していない OS では null（options はファイルの頭の説明） */
function createWavPlayer(platform = process.platform, { holdDeviceMs = 0 } = {}) {
  switch (platform) {
    case 'win32':
      return new PowerShellPlayer();
    case 'darwin':
      return new OsascriptPlayer({ holdDeviceMs });
    default:
      return null;
  }
}

module.exports = { createWavPlayer };
