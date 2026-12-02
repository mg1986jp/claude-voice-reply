/**
 * 読み上げの間、ターミナルでのコピーを見張る（声に依存しない。見張り方は OS ごとに違う）
 *
 *   startTerminalCopyWatcher(onCopy, platform)  見張りの子プロセスを起動して、見張りを返す。対応していない OS では null
 *
 * 返す見張りは、次の 2 つを持つ:
 *   ready   見張りの準備ができたら解決する Promise（失敗にはしない）。次のどれかで解決する:
 *             見張りが「ready」の行を書いた / 起動できなかった（spawn の例外、error）/ 子プロセスが終わった /
 *             stop() が呼ばれた / READY_TIMEOUT_MS が過ぎた
 *           解決したら、上限のタイマーは消す（タイマーが残って、プロセスが上限まで終われなくならないため）
 *   stop()  見張りの子プロセスを止める（何度呼んでもよい）
 *
 * 見張りの子プロセスは、クリップボードの番号の初期値と、前に出ている窓（Mac は前のアプリ）を読んだ直後に「ready」の 1 行を書く。
 * そのあとは 0.2 秒ごとに番号と前に出ている窓を読み、番号が変わったら「changed <アプリ>」の 1 行を標準出力に書く。
 * 前に出ている窓が前の回と同じなら、その窓のアプリを書く。窓が前の回から変わっていたら、「changed」だけ書く
 * （コピーしたのは、切り替える前のアプリかもしれないため）。アプリが取れなかったときも「changed」だけ。クリップボードの中身は読まない。
 * 初期値を読む前のコピーは、初期値に入ってしまい気づけない。読み上げる側は、ready を待ってから読み始める。
 * 前のアプリがターミナル（TERMINAL_APPS）なら、見張りを止めてから onCopy() を 1 回だけ呼ぶ。
 * 1 回のコピーで番号が何回か変わっても、止めたあとは見ない。
 * ターミナルでないアプリでのコピーや、アプリが書かれていないとき（窓が変わった、前に出ている窓が一瞬ないときなど）は、止めずに見張り続ける。
 *
 * Windows: Windows PowerShell 5.1 に -EncodedCommand で渡す。番号は GetClipboardSequenceNumber、前に出ている窓は GetForegroundWindow、
 *          前のアプリは GetWindowThreadProcessId で分かるプロセスの名前（.exe を除いたもの）。
 *          標準入力が閉じられたら終わる（Node が止めずに落ちたときも、パイプが閉じて終わる）
 * Mac:     osascript（JavaScript for Automation）で動かす。番号は NSPasteboard の changeCount、前のアプリは
 *          NSWorkspace の frontmostApplication（前の回と比べるのは processIdentifier、書くのは bundleIdentifier）。
 *          1 秒ごとに alive と書く。Node が止めずに落ちたときは、パイプが閉じていて書けずに終わる
 *
 * 前の回と比べるのは、すぐ読める値（Windows は窓の値、Mac はプロセス ID）にする。Windows のプロセスの名前は、
 * 番号が変わって窓が前の回と同じ回にだけ引く（引くのに約 6 ミリ秒かかるため）。
 * 見張りが起動できない、途中で落ちたときは、何もしない（読み上げはそのまま続き、コピーで止まらなくなるだけ）。
 */
'use strict';

const { spawn } = require('node:child_process');
const { WIN_POWERSHELL } = require('./windows');

/**
 * 見張りの準備（ready）を待つ上限（ミリ秒）。過ぎたら、準備ができていなくても ready を解決する（読み上げをそれ以上待たせない）。
 * Windows の PowerShell は、起動して API の準備（Add-Type）を終え、ready を書くまでに約 0.4 秒かかる（Core i7-14650HX で測った値）
 */
const READY_TIMEOUT_MS = 1000;

/**
 * ターミナルとして扱うアプリ。ターミナルの見分けは、ここだけで決める（足すときは、ここに足す）。
 *   win32   プロセスの名前（.exe を除いたもの。大文字と小文字は区別しない）
 *   darwin  バンドル ID
 */
const TERMINAL_APPS = {
  win32: [
    'WindowsTerminal', // Windows Terminal
    'Code', //            Visual Studio Code
    'Cursor', //          Cursor
  ],
  darwin: [
    'com.apple.Terminal', //             ターミナル
    'com.googlecode.iterm2', //          iTerm2
    'com.microsoft.VSCode', //           Visual Studio Code
    'com.todesktop.230313mzl4w4u92', //  Cursor
  ],
};

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す見張りのスクリプト
 *
 * - 標準入力を 1 バイト読む処理を、先に裏で始めておく。標準入力が閉じられると（Node が止めずに落ちたときも）その処理が終わるので、
 *   見張るたびにそれを確かめ、終わっていたら見張りをやめる
 * - クリップボードの番号の初期値と、前に出ている窓を読んだ直後に、ready と書く
 * - 0.2 秒ごとに番号と前に出ている窓を読み、窓は毎回、今の値で置き換える。番号が変わったら、窓が前の回と同じで 0 でないときだけ、
 *   その窓のプロセスの名前を引いて書く（ProcessNameIfSameWindow。窓が変わった、窓がない、名前を引けないときは空）
 * - 標準出力には UTF-8 で書く（PowerShell 5.1 は、そのままだと OEM コードページで書くため）
 */
const WINDOWS_WATCH_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class VoiceReplyCopyWatch {
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  public static string ProcessNameIfSameWindow(IntPtr previous, IntPtr current) {
    if (current == IntPtr.Zero) return "";
    if (current != previous) return "";
    uint processId;
    GetWindowThreadProcessId(current, out processId);
    if (processId == 0) return "";
    try {
      using (Process process = Process.GetProcessById((int)processId)) { return process.ProcessName; }
    } catch (Exception) {
      return "";
    }
  }
}
'@
$out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding $false))
$out.AutoFlush = $true
$stdinClosed = [Console]::OpenStandardInput().ReadAsync((New-Object byte[] 1), 0, 1)
$last = [VoiceReplyCopyWatch]::GetClipboardSequenceNumber()
$lastWindow = [VoiceReplyCopyWatch]::GetForegroundWindow()
$out.WriteLine('ready')
while (-not $stdinClosed.IsCompleted) {
  Start-Sleep -Milliseconds 200
  $current = [VoiceReplyCopyWatch]::GetClipboardSequenceNumber()
  $window = [VoiceReplyCopyWatch]::GetForegroundWindow()
  if ($current -ne $last) {
    $last = $current
    $out.WriteLine('changed ' + [VoiceReplyCopyWatch]::ProcessNameIfSameWindow($lastWindow, $window))
  }
  $lastWindow = $window
}
`;

/**
 * osascript -l JavaScript -e に渡す見張りのスクリプト（JavaScript for Automation）
 *
 * - クリップボードの番号の初期値と、前のアプリのプロセス ID を読んだ直後に、ready と書く
 * - 0.2 秒待つたびに、実行ループを少しだけ回す。前のアプリが切り替わった知らせは実行ループで届くので、
 *   回さないと frontmostApplication が古いままになるおそれがある
 * - 0.2 秒ごとに番号と前のアプリを読み、プロセス ID は毎回、今の値で置き換える。番号が変わったら、プロセス ID が前の回と同じときだけ
 *   バンドル ID を書く（違えば空。前に出ているアプリがないときのプロセス ID は -1 とする）
 * - 番号が変わらなかったときは、5 回に 1 回（1 秒ごとに）alive と書く。Node が止めずに落ちていると書けずに終わる
 *
 * JavaScript for Automation の注意（lib/wav-player.js の再生のスクリプトと同じ）:
 *   - 標準出力には NSFileHandle で書く（console.log は標準エラーに出る）
 * String.raw で書くので、スクリプトの中では、バッククォートと「$」に続く「{」を使わない（文字列は + でつなぐ）
 */
const MAC_WATCH_SCRIPT = String.raw`
ObjC.import('AppKit');

const INTERVAL_SECONDS = 0.2;
const RUN_LOOP_SECONDS = 0.01;
const ALIVE_EVERY_TICKS = 5;

const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
function writeLine(line) {
  stdout.writeData($(line + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}

function frontmostApp() {
  return $.NSWorkspace.sharedWorkspace.frontmostApplication;
}

function processIdOf(app) {
  return app.isNil() ? -1 : Number(app.processIdentifier);
}

function bundleIdOf(app) {
  if (app.isNil()) return '';
  const id = app.bundleIdentifier;
  return id.isNil() ? '' : id.js;
}

function run() {
  const pasteboard = $.NSPasteboard.generalPasteboard;
  const runLoop = $.NSRunLoop.currentRunLoop;
  let last = Number(pasteboard.changeCount);
  let lastProcessId = processIdOf(frontmostApp());
  writeLine('ready');
  for (let tick = 1; ; tick++) {
    delay(INTERVAL_SECONDS);
    runLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(RUN_LOOP_SECONDS));
    const count = Number(pasteboard.changeCount);
    const app = frontmostApp();
    const processId = processIdOf(app);
    if (count !== last) {
      last = count;
      writeLine('changed ' + (processId === lastProcessId ? bundleIdOf(app) : ''));
    } else if (tick % ALIVE_EVERY_TICKS === 0) {
      writeLine('alive');
    }
    lastProcessId = processId;
  }
}
`;

/** OS ごとの見張り方: 起動するものと、前のアプリがターミナルかの見分け方 */
const WATCHES = new Map([
  [
    'win32',
    {
      command: WIN_POWERSHELL,
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_WATCH_SCRIPT, 'utf16le').toString('base64')],
      // 標準入力はパイプにする（見張りは、標準入力が閉じられたら終わる）
      options: { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
      isTerminal: (app) => TERMINAL_APPS.win32.some((name) => name.toLowerCase() === app.toLowerCase()),
    },
  ],
  [
    'darwin',
    {
      command: 'osascript',
      args: ['-l', 'JavaScript', '-e', MAC_WATCH_SCRIPT],
      options: { stdio: ['ignore', 'pipe', 'ignore'] },
      isTerminal: (app) => TERMINAL_APPS.darwin.includes(app),
    },
  ],
]);

/** 見張りの子プロセス 1 つで、ターミナルでのコピーを見張る */
class TerminalCopyWatcher {
  #proc = null;
  #stopped = false;
  #resolveReady;
  /** ready を待つ上限のタイマー。解決したら null */
  #readyTimer = null;
  /** 見張りの準備ができたら解決する Promise（失敗にはしない） */
  ready = new Promise((resolve) => {
    this.#resolveReady = resolve;
  });

  constructor({ command, args, options, isTerminal }, onCopy) {
    try {
      this.#proc = spawn(command, args, options);
    } catch {
      this.#markReady(); // 起動できなければ見張らず、読み上げを待たせない
      return;
    }
    this.#readyTimer = setTimeout(() => this.#markReady(), READY_TIMEOUT_MS);
    // 起動できなかったとき（コマンドがないときなど）や、子プロセスが終わったときは、見張らないだけにして、読み上げを待たせない
    this.#proc.on('error', () => this.#markReady());
    this.#proc.on('close', () => this.#markReady());
    let pending = '';
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (this.#stopped) return; // 止めたあとに届いた行は見ない
        const [kind, ...app] = line.trim().split(' ');
        if (kind === 'ready') this.#markReady();
        if (kind !== 'changed' || !isTerminal(app.join(' '))) continue;
        this.stop();
        onCopy();
      }
    });
  }

  stop() {
    this.#stopped = true;
    this.#markReady();
    this.#proc?.kill('SIGKILL');
  }

  /**
   * ready を解決し、上限のタイマーを消す（何度呼んでもよい）。タイマーがないときは clearTimeout() を呼ばない
   * （Node のモックの時計は、古い版では止めるタイマーがないときの clearTimeout() で TypeError を投げるため。lib/wav-player.js と同じ）
   */
  #markReady() {
    if (this.#readyTimer !== null) clearTimeout(this.#readyTimer);
    this.#readyTimer = null;
    this.#resolveReady();
  }
}

/**
 * ターミナルでのコピーを見張り始める。対応していない OS では null。
 * @param {() => void} onCopy  ターミナルでコピーされたときに 1 回だけ呼ぶ
 * @param {string} platform    OS（初期値は動いている OS）
 */
function startTerminalCopyWatcher(onCopy, platform = process.platform) {
  const watch = WATCHES.get(platform);
  return watch ? new TerminalCopyWatcher(watch, onCopy) : null;
}

module.exports = { startTerminalCopyWatcher, TERMINAL_APPS, READY_TIMEOUT_MS };
