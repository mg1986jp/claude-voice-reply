/**
 * WAV ファイルを鳴らす（声に依存しない。鳴らし方は OS ごとに違う）
 *
 *   createWavPlayer(platform)  OS に合う鳴らし方を返す。対応していない OS では null
 *
 * 返すものは、次の 4 つを持つ:
 *   play(file): Promise<{ played, started }>  reject せず、次の 2 つで resolve する。同時に鳴らすのは 1 つ（前の play() が終わってから呼ぶ）
 *                 played   最後まで鳴らしたか（止められたときや失敗したときは false）
 *                 started  音を鳴らし始めたか（音を出す処理が実際に始まったか。false なら、まだ何も聞こえていない）
 *   stop(): void  鳴っている音を止める。再生のプロセスは残るので、そのあとの play() で、また鳴らせる。鳴らしていなければ何もしない
 *   close(): void もう鳴らさないことを伝え、再生のプロセスを終わらせる（鳴っている音も止まる）
 *   usable: boolean  まだ鳴らせるか（close() していない、再生のプロセスが終わっていない、強制終了していない）
 *
 * 再生のプロセスとのやり取り（Mac と Windows で同じ。どちらも 1 行ずつ、UTF-8）:
 *   標準入力   （WAV のパス）   その WAV を鳴らす
 *              stop             鳴っている音を止める
 *              （閉じる）       鳴っている音を止めて、終わる。このプログラムが終わったとき（強制終了されたときも）は、OS が閉じる
 *   標準出力   ready            鳴らす用意ができた（起動したあとに 1 回だけ）
 *              started          鳴らし始めた
 *              played           最後まで鳴らした
 *              failed （理由）  鳴らせなかった。プロセスは終わらず、次の行を待つ
 *              stopped          stop を読んだ。stop 1 つに、いつも 1 つ返す（読んだときに、もう鳴らし終えていても）
 *   WAV のパスを書くのは、ready が届いたあとで、stop の返事（stopped）を待っていないときだけ。鳴り終わりと stop がすれ違っても、
 *   前の WAV への返事を、次の WAV への返事と取り違えないため
 *
 * 強制終了（Mac は SIGKILL、Windows は TerminateProcess）は、プロセスが固まったときだけにする:
 *   stop を書いてから STOP_TIMEOUT_MS たっても stopped が届かないとき、起動してから上限（readyTimeoutMs）までに ready が届かないとき
 *   Mac で、音を鳴らしている途中のプロセスを強制終了すると、音の仕組み（coreaudiod）に、終わったプロセスの音の流れが残る。
 *   短い間に続くと、それが積み重なって、Mac 全体の音が途切れ、coreaudiod の CPU が上がったままになる（#82。2026-12-12 に、
 *   試し聞きを 0.15〜0.3 秒おきに続けて止めて起きた）。自分で音を止めたプロセスと、ふつうに終わったプロセスの流れは残らない
 *
 * Windows: Windows PowerShell 5.1 を 1 つ起動したままにし、標準入力で受け取った WAV を、1 つの System.Media.SoundPlayer を使い回して
 *          順に鳴らす（WAV だけ）。文ごとに PowerShell を起動すると、起動にかかる時間（0.2〜1 秒）が文と文の間に挟まり、1 回ごとに CPU を
 *          約 0.44 秒使うため。Play()（非同期）で鳴らし、鳴っている間も stop を読んで、Stop() で止める（PlaySync() は鳴らし終えるまで戻らず、
 *          その間に stop を読めない）。SoundPlayer は鳴り終わりを知らせないので、WAV の長さと余白で知る（PLAY_SCRIPT の上の説明）。
 *          WPF の MediaPlayer は使わない（2026-12-12 に測った値）。WAV を 1 回鳴らすごとに、音の仕組み（audiodg.exe）のハンドルが約 37 増え
 *          （SoundPlayer は約 10。どちらも、再生のプロセスを終えても戻らない）、開くのに時間がかかるので、文と文の間が約 370 ミリ秒空く
 *          （SoundPlayer は約 90 ミリ秒）
 * Mac:     osascript（JavaScript for Automation）を 1 つ起動したままにし、標準入力で受け取った WAV を
 *          AVFoundation の AVAudioPlayer で順に鳴らす。WAV ごとに再生のプロセスを起動すると、1 回ごとに約 1 秒、
 *          音を鳴らす準備と片付けの時間が文と文の間に挟まるため（起動したままなら、1 回ごとに増えるのは約 0.1 秒）。
 *          音を鳴らさずに 1.2〜3 秒たつと、OS が音の装置を止め、次に鳴らし始めるのに約 60 ミリ秒よけいにかかる
 *          （2026-12-10 に Intel の Mac で測ると、AVAudioPlayer の play の中で、待ちが 1.2 秒までは 5〜14 ミリ秒、3 秒では約 62 ミリ秒）。
 *          無音を鳴らし続ければ避けられるが、その間は Mac が自動でスリープしなくなるので、しない
 *
 * どちらも、作った時点で再生のプロセスを起動しておく（最初の WAV ができるまでの間に、起動の時間を済ませるため）。
 * 共通の作りは PersistentPlayer にまとめ、OS ごとに違うのは、起動するコマンド、スクリプト、ready を待つ上限だけにする。
 */
'use strict';

const { spawn } = require('node:child_process');
const { WIN_POWERSHELL } = require('./windows');

/** 鳴らさなかったとき（close() したあと、再生のプロセスが終わったあと） */
const NOT_PLAYED = Object.freeze({ played: false, started: false });

/**
 * stop を書いてから、stopped を待つ上限。過ぎたら、再生のプロセスが固まったものとして、強制終了する。
 * 読み上げを止めるときは、声が止まるのを STOP_GRACE_MS（lib/speech-limit.js）まで待つので、それより短くする
 */
const STOP_TIMEOUT_MS = 1000;

/**
 * 起動したままの再生のプロセス 1 つで、WAV を順に鳴らす（Windows と Mac で共通の作り。やり取りの決まりは、ファイルの頭の説明）
 *
 * プロセスが終わったら（起動できなかったときも）、鳴らしている WAV は鳴らせなかったことにし、このあとの play() は鳴らさない。
 * タイマーは unref() しない（プロセスが動いている間は、どのみち Node は終わらない。プロセスが終われば止める）
 */
class PersistentPlayer {
  #proc;
  /** もう鳴らせないか（プロセスが終わった、強制終了した、close() した） */
  #ended = false;
  /**
   * プロセスの返事（起動したあとの ready か、stop を書いたあとの stopped）を待つタイマー。待っていなければ null。
   * 待っている間は、WAV のパスを書かない。2 つを同時に待つことはない（stop を書くのは、ready のあとにパスを書いてから）
   */
  #replyTimer = null;
  /** 鳴らしている WAV: { file, resolve（play() の resolve）, sent（パスを書いたか） }。なければ null */
  #playing = null;
  /** 最後の play() の WAV を、鳴らし始めたか（started が届いたか） */
  #started = false;

  /**
   * @param {{ command: string, args: string[], options?: object, readyTimeoutMs: number }} settings
   *   command と args と options は、起動するコマンドとその引数と、spawn() の options に足すもの。readyTimeoutMs は、ready を待つ上限（ミリ秒）
   */
  constructor({ command, args, options, readyTimeoutMs }) {
    this.#proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], ...options });
    this.#awaitReply(readyTimeoutMs);
    let pending = '';
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) this.#read(line.trim());
    });
    const onExit = () => {
      this.#ended = true;
      this.#clearReplyTimer();
      this.#settle(false);
    };
    this.#proc.on('error', onExit);
    this.#proc.on('close', onExit);
    this.#proc.stdin.on('error', () => {}); // プロセスが先に終了した場合の EPIPE を無視する
  }

  play(file) {
    if (this.#ended) return Promise.resolve(NOT_PLAYED);
    this.#started = false;
    return new Promise((resolve) => {
      this.#playing = { file, resolve, sent: false };
      this.#sendFile();
    });
  }

  stop() {
    if (this.#playing === null) return;
    if (!this.#playing.sent) {
      // まだパスを書いていない（ready か、前の stop の返事を待っている）。書くのをやめるだけで、鳴らない
      this.#settle(false);
      return;
    }
    if (this.#replyTimer !== null) return; // もう stop を書いて、返事を待っている
    this.#writeLine('stop');
    this.#awaitReply(STOP_TIMEOUT_MS);
  }

  get usable() {
    return !this.#ended;
  }

  close() {
    this.#ended = true;
    this.#proc.stdin.end();
  }

  /** プロセスが標準出力に書いた 1 行（前後の空白を除いたもの）を読む。知らない行は読み飛ばす */
  #read(message) {
    switch (message.split(' ', 1)[0]) {
      case 'started':
        this.#started = true;
        break;
      case 'played':
        this.#settle(true);
        break;
      case 'failed':
        this.#settle(false);
        break;
      case 'ready':
      case 'stopped':
        this.#clearReplyTimer();
        // 止めた WAV を終わらせる。まだ書いていない WAV（stop が鳴り終わりとすれ違ったあとの、次の WAV など）は、ここで書く
        if (this.#playing?.sent) this.#settle(false);
        this.#sendFile();
    }
  }

  /** 鳴らす WAV のパスを書く。返事を待っている間は書かない（ready か stopped が届いたときに、もう一度呼ばれる） */
  #sendFile() {
    if (this.#playing === null || this.#replyTimer !== null) return;
    this.#playing.sent = true;
    this.#writeLine(this.#playing.file);
  }

  #writeLine(line) {
    this.#proc.stdin.write(`${line}\n`, 'utf8');
  }

  /**
   * プロセスの返事を待ち始める。timeoutMs までに届かなければ、固まったものとして強制終了する（Windows では、どのシグナルでも
   * TerminateProcess になる）。終わると close が来て、鳴らしている WAV は鳴らせなかったことになる
   */
  #awaitReply(timeoutMs) {
    this.#replyTimer = setTimeout(() => {
      this.#replyTimer = null;
      this.#ended = true;
      this.#proc.kill('SIGKILL');
    }, timeoutMs);
  }

  /**
   * 返事を待つのをやめる。タイマーがないときは clearTimeout() を呼ばない
   * （Node のモックの時計は、古い版では止めるタイマーがないときの clearTimeout() で TypeError を投げるため。
   *  lib/speech-limit.js の SpeechLimitTimer と同じ）
   */
  #clearReplyTimer() {
    if (this.#replyTimer !== null) clearTimeout(this.#replyTimer);
    this.#replyTimer = null;
  }

  /** 鳴らしている WAV の play() を終わらせる。鳴らしている WAV がなければ、何もしない */
  #settle(played) {
    const playing = this.#playing;
    this.#playing = null;
    if (playing !== null) playing.resolve({ played, started: this.#started });
  }
}

/**
 * Windows の PowerShell が、起動してから ready と書くまでを待つ上限。起動は、ふだん 0.2〜1 秒。PC を起動した直後などは、もっとかかることが
 * あるので、Mac より長くする（過ぎると、エンジンの声を OS の声で読み直すため、遅いだけのときに切り替えないように）
 */
const WIN_READY_TIMEOUT_MS = 15 * 1000;

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す再生のスクリプト（やり取りの決まりは、ファイルの頭の説明）
 *
 * - 標準入力は、自分で作った StreamReader で、UTF-8 として読む
 *   （PowerShell 5.1 は標準入力を OEM コードページ（日本語環境では cp932）で解釈するため、そのままだと日本語のパスが化ける）
 * - 次の 1 行を、いつも先に ReadLineAsync() で頼んでおく（$read）。鳴らしていない間は、$read.Result で、行が来るまで待つ。鳴らしている間は、
 *   $read が終わったかを見るだけで、待たない（[Console]::In の ReadLineAsync() と Peek() は、行が来るまで止まるので使わない）
 * - stop と、標準入力が閉じたことは、鳴らしている間に見つけても取り出さず、音を止めて戻る。stopped と書くのも、終わるのも、一番下のループだけ
 * - SoundPlayer は 1 つを使い回し、WAV ごとに SoundLocation を替えて Load() する。Play()（非同期）で鳴らし、Stop() で止める
 * - WAV の頭（RIFF と WAVE、fmt の形式と byteRate、data の大きさ）は自分で読む。WAV でないとき、SoundPlayer が鳴らせない形式（PCM、ADPCM、
 *   IEEE float のほか）のときは、鳴らさずに failed と書く。読めたら started と書いてから、Play() で鳴らす（Play() は、すぐに戻る）
 * - SoundPlayer は鳴り終わりを知らせないので、WAV の長さ（data の大きさ ÷ byteRate。ファイルが途中で切れていれば、ある分だけ）に、
 *   余白（$tailMarginMs、100 ミリ秒）を足した時間がたったら、played と書く。2026-12-12 に測ると、Play() が戻ってから音の流れが動き出すまで
 *   約 50 ミリ秒かかり、余白がないと、その分だけ played が早くなった。呼んだ側はすぐに次の WAV を鳴らすので、前の WAV の最後が切れる
 *   （1〜2 秒の WAV を続けて鳴らすと、余白なしでは 12 回すべてで切れ、100 ミリ秒の余白では 0 回）
 * - PlaySync() を別のスレッドで動かせば、鳴り終わりは分かるが、Stop() で止まらない（2026-12-12。stop のあと、WAV の終わりまで鳴り続けた）ので
 *   使わない
 * - 鳴らしている途中でも、played か stopped を書いたすぐあとでも、呼んだ側は WAV を消せる（2026-12-12 に確かめた）
 * スクリプトの中では、バッククォートと「$」に続く「{」を使わない（JavaScript のテンプレートの記号と重なるため）
 */
const PLAY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
$player = [System.Media.SoundPlayer]::new()
$ascii = [System.Text.Encoding]::ASCII
# played を書く前に、WAV の長さに足して待つ余白（ミリ秒）。Play() が戻ってから音が流れ出すまでの遅れの分、早く書くと、次の WAV が前の最後を切る
$tailMarginMs = 100

function Write-Message($message) {
  [Console]::Out.WriteLine($message)
  [Console]::Out.Flush()
}

function Test-StopRequested {
  return $read.IsCompleted -and ($null -eq $read.Result -or $read.Result -eq 'stop')
}

function Get-WavMilliseconds($file) {
  $stream = [System.IO.File]::Open($file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
  try {
    $wav = [System.IO.BinaryReader]::new($stream)
    $head = $wav.ReadBytes(12)
    if ($head.Length -lt 12 -or $ascii.GetString($head, 0, 4) -ne 'RIFF' -or $ascii.GetString($head, 8, 4) -ne 'WAVE') {
      throw [System.IO.InvalidDataException]::new()
    }
    $riffEnd = 8 + [long][BitConverter]::ToUInt32($head, 4)
    $byteRate = [long]0
    while ($stream.Position + 8 -le $stream.Length) {
      $id = $ascii.GetString($wav.ReadBytes(4))
      $size = [long]$wav.ReadUInt32()
      $start = $stream.Position
      if ($start + $size -gt $riffEnd) { throw [System.IO.InvalidDataException]::new() }
      if ($id -eq 'fmt ') {
        if ($size -lt 16) { throw [System.IO.InvalidDataException]::new() }
        $format = $wav.ReadUInt16()
        if ($format -ne 1 -and $format -ne 2 -and $format -ne 3) { throw [System.NotSupportedException]::new() }
        [void]$wav.ReadUInt16()
        [void]$wav.ReadUInt32()
        $byteRate = [long]$wav.ReadUInt32()
      } elseif ($id -eq 'data') {
        if ($byteRate -le 0) { throw [System.IO.InvalidDataException]::new() }
        $available = [Math]::Min($size, $stream.Length - $start)
        return [long][Math]::Ceiling($available * 1000.0 / $byteRate)
      }
      $stream.Position = $start + $size + ($size % 2)
    }
    throw [System.IO.InvalidDataException]::new()
  } finally {
    $stream.Dispose()
  }
}

function Invoke-Play($file) {
  $failure = $null
  try {
    $playMs = (Get-WavMilliseconds $file) + $tailMarginMs
    $player.SoundLocation = $file
    $player.Load()
    if (Test-StopRequested) { return }
    Write-Message 'started'
    $player.Play()
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    while ($clock.ElapsedMilliseconds -lt $playMs) {
      Start-Sleep -Milliseconds 5
      if (Test-StopRequested) {
        $player.Stop()
        return
      }
    }
  } catch {
    $failure = $_.Exception.GetBaseException()
  }
  if ($null -eq $failure) {
    Write-Message 'played'
  } else {
    Write-Message ('failed {0} 0x{1:X8}' -f $failure.GetType().Name, $failure.HResult)
  }
}

$read = $reader.ReadLineAsync()
Write-Message 'ready'
while ($null -ne ($line = $read.Result)) {
  $read = $reader.ReadLineAsync()
  if ($line -eq 'stop') {
    Write-Message 'stopped'
  } elseif ($line -ne '') {
    Invoke-Play $line
  }
}
`;

/**
 * Mac の osascript が、起動してから ready と書くまでを待つ上限。
 * ready は、音を鳴らす仕組みを温め終えてから書く（Intel の Mac、Core i9-9980HK で測ると 0.5〜0.6 秒）。
 * 上限を過ぎたら osascript を強制終了して、鳴らせなかったことにする（鳴らし始めていなければ、エンジンの声は OS の声で読み直す）
 */
const MAC_READY_TIMEOUT_MS = 5000;

/**
 * osascript -l JavaScript -e に渡す再生のスクリプト（JavaScript for Automation。やり取りの決まりは、ファイルの頭の説明）
 *
 * - 起動したら、音を鳴らす仕組みを温めてから（無音を音量 0 で 20 ミリ秒鳴らす）、標準出力に ready と書く
 *   （温めないと、1 つ目だけ鳴り始めるまでに約 0.3 秒かかる）
 * - 標準入力は、読んだバイトが改行までそろってから文字にする（日本語の途中で区切られて届いても化けさせない）
 * - 鳴らしていない間は、行が来るまで availableData で待つ。鳴らしている間は、読むものがあるかを poll(2) で待たずに確かめ（待つ時間は 0）、
 *   あるときだけ読む（availableData だけでは、行が来るまで戻らず、鳴り終わりに気づけない）。poll(2) は、JavaScript for Automation から
 *   ObjC.bindFunction で呼ぶ。標準入力が閉じたことも、読むものがあるとして返る
 * - stop と、標準入力が閉じたことは、鳴らしている間に見つけても取り出さず、音を止めて戻る。stopped と書くのも、終わるのも、run() のループだけ
 * - AVAudioPlayer で読み込めたら、標準出力に started と書いて鳴らし、鳴らし終えたら played と書く
 * - 読み込めない（ない、音声のファイルでない）、鳴らせないときは、何も鳴らさずに failed <理由> と書き、次の行を待つ
 *
 * JavaScript for Automation の注意:
 *   - 標準出力には NSFileHandle で書く（console.log は標準エラーに出る）
 *   - NSError の受け取り口は $() にする（Ref() を渡すと osascript が落ちる）
 *   - NSData の length は、数ではなく文字列で返る
 *   - 鳴り終わりを待つ間は、poll(2) の待つ時間を使わず、delay() で待つ（playing が false に変わるのに、delay() が回す処理が要る可能性があるため）
 * String.raw で書くので、スクリプトの中では、バッククォートと「$」に続く「{」を使わない（文字列は + でつなぐ）
 */
const MAC_PLAY_SCRIPT = String.raw`
ObjC.import('Foundation');
ObjC.import('AVFoundation');
ObjC.bindFunction('poll', ['int', ['pointer', 'unsigned int', 'int']]);

const POLL_SECONDS = 0.005;
const WARM_UP_SAMPLES = 441;
const STDIN_POLL_FD = $.NSMutableData.dataWithData($.NSData.alloc.initWithBase64EncodedStringOptions($('AAAAAAEAAAA='), 0));

const stdin = $.NSFileHandle.fileHandleWithStandardInput;
const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
const lines = [];
let pending = $.NSMutableData.data;
let closed = false;

function writeLine(line) {
  stdout.writeData($(line + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}

function readInput() {
  const chunk = stdin.availableData;
  if (Number(chunk.length) === 0) {
    closed = true;
    return;
  }
  pending.appendData(chunk);
  const text = $.NSString.alloc.initWithDataEncoding(pending, $.NSUTF8StringEncoding);
  if (text.isNil()) return;
  const parts = text.js.split('\n');
  pending = $.NSMutableData.dataWithData($(parts.pop()).dataUsingEncoding($.NSUTF8StringEncoding));
  lines.push(...parts.map((line) => line.replace(/\r$/, '')).filter((line) => line !== ''));
}

function stopRequested() {
  if (!closed && $.poll(STDIN_POLL_FD.mutableBytes, 1, 0) > 0) readInput();
  return closed || lines[0] === 'stop';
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

function warmUp() {
  const player = $.AVAudioPlayer.alloc.initWithDataError(silentWav(WARM_UP_SAMPLES), $());
  if (player.isNil()) return;
  player.volume = 0;
  if (!player.play) return;
  while (player.playing) delay(POLL_SECONDS);
}

function playFile(file) {
  const error = $();
  const player = $.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(file), error);
  if (player.isNil()) {
    writeLine(error.isNil() ? 'failed unknown error' : 'failed ' + error.domain.js + ' ' + statusText(error.code));
    return;
  }
  if (stopRequested()) return;
  if (!player.prepareToPlay || !player.play) {
    writeLine('failed play() returned false');
    return;
  }
  writeLine('started');
  while (player.playing) {
    if (stopRequested()) {
      player.stop;
      return;
    }
    delay(POLL_SECONDS);
  }
  writeLine('played');
}

function run() {
  warmUp();
  writeLine('ready');
  for (;;) {
    while (lines.length === 0 && !closed) readInput();
    if (closed) return;
    const line = lines.shift();
    if (line === 'stop') writeLine('stopped');
    else playFile(line);
  }
}
`;

/** OS に合う鳴らし方を返す。対応していない OS では null */
function createWavPlayer(platform = process.platform) {
  switch (platform) {
    case 'win32':
      return new PersistentPlayer({
        command: WIN_POWERSHELL,
        args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PLAY_SCRIPT, 'utf16le').toString('base64')],
        options: { windowsHide: true },
        readyTimeoutMs: WIN_READY_TIMEOUT_MS,
      });
    case 'darwin':
      return new PersistentPlayer({
        command: 'osascript',
        args: ['-l', 'JavaScript', '-e', MAC_PLAY_SCRIPT],
        readyTimeoutMs: MAC_READY_TIMEOUT_MS,
      });
    default:
      return null;
  }
}

module.exports = { createWavPlayer };
