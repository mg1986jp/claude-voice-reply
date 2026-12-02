/**
 * ターミナルでのコピーを見張る処理（scripts/lib/terminal-copy-watcher.js）のテスト
 *   node --test test/*.test.js
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込むので、本物の見張りは起動しない。
 * 本物のクリップボードは読まず、書き換えもしない。偽の見張りの標準出力に「changed <アプリ>」と書いて、コピーされたことにする。
 * Windows の見張り方も Mac の見張り方も、どちらの OS でも確かめられる。
 * Mac の見張りのスクリプトは、node:vm で読み込み、偽の JavaScript for Automation の上で run() を動かして、書く行を確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
// spawn を差し替えたあとに読み込む（terminal-copy-watcher.js は読み込んだ時点で spawn を受け取る）
const { startTerminalCopyWatcher, TERMINAL_APPS, READY_TIMEOUT_MS } = require('../scripts/lib/terminal-copy-watcher');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** 偽の子プロセスの記録を空にし、spawn されたときの動きを決める */
function resetSpawn(onSpawn = () => {}) {
  fake.spawned.length = 0;
  fake.onSpawn = onSpawn;
}
/** 子プロセスの標準出力が、読む側に届くまで待つ（イベントループを 1 回まわす） */
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** PowerShell に -EncodedCommand で渡した見張りのスクリプト */
const decodeScript = (child) => Buffer.from(child.args[child.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
/** script の中に steps がこの順に並んでいるか（それぞれ、前の手順より後ろから探す） */
const positionsInOrder = (script, steps) =>
  steps.reduce((positions, step) => [...positions, script.indexOf(step, (positions.at(-1) ?? -1) + 1)], []);

/** その OS で見張りを始め、見張りと、起動した偽の子プロセスと、onCopy が呼ばれた回数を返す */
function startOn(platform, onSpawn) {
  resetSpawn(onSpawn);
  const copies = { count: 0 };
  const watcher = startTerminalCopyWatcher(() => {
    copies.count += 1;
  }, platform);
  return { watcher, child: fake.spawned[0], copies };
}

/** その OS の、ターミナルの一覧の最初のアプリでコピーされた行 */
const terminalLine = (platform) => `changed ${TERMINAL_APPS[platform][0]}\n`;
/**
 * 動いているタイマーの数（ready を待つ上限のタイマーが残っていないかを確かめる）。
 * どのテストも、終わるまでに見張りを止めるか ready を解決して、上限のタイマーを残さない（数えるときに、前のテストのタイマーが混ざらないため）
 */
const activeTimeouts = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

test('ターミナルとして扱うアプリは、Mac と Windows で分けた一覧の 1 か所で決まっている', () => {
  assert.deepEqual(TERMINAL_APPS, {
    win32: ['WindowsTerminal', 'Code', 'Cursor'],
    darwin: ['com.apple.Terminal', 'com.googlecode.iterm2', 'com.microsoft.VSCode', 'com.todesktop.230313mzl4w4u92'],
  });
});

test('OS ごとに見張りの子プロセスを 1 つ起動する。Windows は PowerShell、Mac は osascript。ほかの OS では起動せず null を返す', () => {
  // [OS, 起動するコマンド, 引数の頭, spawn の options]
  const cases = [
    ['win32', WIN_POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }],
    ['darwin', 'osascript', ['-l', 'JavaScript', '-e'], { stdio: ['ignore', 'pipe', 'ignore'] }],
  ];
  for (const [platform, command, argsHead, options] of cases) {
    const { watcher } = startOn(platform);
    assert.equal(fake.spawned.length, 1, platform);
    assert.equal(fake.spawned[0].command, command, platform);
    assert.deepEqual(fake.spawned[0].args.slice(0, 3), argsHead, platform);
    assert.equal(fake.spawned[0].args.length, 4, `${platform}: スクリプトは 1 つの引数で渡す`);
    assert.deepEqual(fake.spawned[0].options, options, platform);
    watcher.stop();
  }

  resetSpawn();
  assert.equal(startTerminalCopyWatcher(() => {}, 'linux'), null, 'ほかの OS では見張らない');
  assert.equal(fake.spawned.length, 0, 'ほかの OS では何も起動しない');

  // OS を渡さなければ、動いている OS で見張る（テストは Mac と Windows で流す）
  resetSpawn();
  const watcher = startTerminalCopyWatcher(() => {});
  assert.equal(fake.spawned[0]?.command, h.lookup({ win32: WIN_POWERSHELL, darwin: 'osascript' }, process.platform, undefined));
  watcher?.stop();
});

test('Windows: 見張りのスクリプトは、番号の初期値と前に出ている窓を読んだ直後に ready と書き、0.2 秒ごとに番号と窓を読み、番号が変わって窓が前の回と同じときだけプロセスの名前を引いて書く。中身は読まない', () => {
  const { watcher, child } = startOn('win32');
  const script = decodeScript(child);
  watcher.stop();
  // [スクリプトに入っているはずのもの, 説明]
  const expectations = [
    ['GetClipboardSequenceNumber()', 'クリップボードの番号を読む'],
    ['public static extern IntPtr GetForegroundWindow()', '前に出ている窓を、PowerShell の側から読めるようにする'],
    ['GetWindowThreadProcessId(current, out processId)', '窓からプロセスを引く'],
    ['process.ProcessName', 'プロセスの名前（.exe を除いたもの）を書く'],
    ['if (current == IntPtr.Zero) return "";', '前に出ている窓がない（0）ときは、アプリの名前を空にする'],
    ['if (current != previous) return "";', '窓が前の回から変わっていたら、アプリの名前を空にする'],
    ['if (processId == 0) return "";', 'プロセスが分からないときは、アプリの名前を空にする'],
    ['catch (Exception) {\n      return "";', 'プロセスの名前を引けないときは、アプリの名前を空にする'],
    ['Start-Sleep -Milliseconds 200', '0.2 秒ごとに見る'],
    ['New-Object System.Text.UTF8Encoding $false', '標準出力に UTF-8 で書く'],
    ['while (-not $stdinClosed.IsCompleted)', '標準入力が閉じられたら、見張りをやめる'],
  ];
  for (const [fragment, label] of expectations) {
    assert.ok(script.includes(fragment), label);
  }
  // [スクリプトに入っていてはいけないもの, 説明]
  for (const fragment of ['GetClipboardData', 'OpenClipboard', 'Get-Clipboard', 'Windows.Forms.Clipboard']) {
    assert.equal(script.includes(fragment), false, `クリップボードの中身は読まない（${fragment}）`);
  }
  // 名前を引く前に、窓が 0 でないこと → 窓が前の回と同じこと、を確かめる
  const nameSteps = [
    'public static string ProcessNameIfSameWindow(IntPtr previous, IntPtr current) {',
    'if (current == IntPtr.Zero) return "";', 'if (current != previous) return "";',
    'GetWindowThreadProcessId(current, out processId);', 'Process.GetProcessById(',
  ];
  assert.ok(positionsInOrder(script, nameSteps).every((position) => position >= 0), '窓を確かめてから、名前を引く');
  // 標準入力を読み始める → 最初の番号と窓を読む → ready と書く → 待つ → 番号と窓を読む（毎回）→ 番号が変わったかを見る
  // → 変わっていたら、前の回の窓と今の窓を渡して名前を書く → if の外で、窓を今の値で置き換える（毎回）、の順
  const loopSteps = [
    '.ReadAsync(',
    '$last = [VoiceReplyCopyWatch]::GetClipboardSequenceNumber()',
    '$lastWindow = [VoiceReplyCopyWatch]::GetForegroundWindow()',
    "$out.WriteLine('ready')",
    'Start-Sleep',
    '$current = [VoiceReplyCopyWatch]::GetClipboardSequenceNumber()',
    '$window = [VoiceReplyCopyWatch]::GetForegroundWindow()',
    'if ($current -ne $last) {',
    "$out.WriteLine('changed ' + [VoiceReplyCopyWatch]::ProcessNameIfSameWindow($lastWindow, $window))",
    '  }\n  $lastWindow = $window\n}',
  ];
  assert.ok(positionsInOrder(script, loopSteps).every((position) => position >= 0), '手順がこの順に並んでいる');
  assert.equal(
    script.split('[VoiceReplyCopyWatch]::ProcessNameIfSameWindow(').length - 1,
    1,
    '名前を引くのは、番号が変わった回の 1 か所だけ（毎回読むのは窓だけ）',
  );
});

/** JavaScript for Automation の nil（isNil() が true） */
const NIL = { isNil: () => true };
/** frontmostApplication が返すアプリ（プロセス ID とバンドル ID を持つ。bundleIdentifier が nil のアプリも作れる） */
const appOf = (processIdentifier, bundleIdentifier) => ({ isNil: () => false, processIdentifier, bundleIdentifier });
const bundleId = (js) => ({ isNil: () => false, js });
/** 毎回、別のもの（同じプロセス ID を持つ別のもの）を作る。見張りは、ものが同じかではなく、プロセス ID で比べる */
const terminalApp = () => appOf(101, bundleId('com.apple.Terminal'));
const chromeApp = () => appOf(202, bundleId('com.google.Chrome'));
const noBundleIdApp = () => appOf(303, NIL);
/** run() の繰り返しを抜けるために、偽の delay() が投げるもの */
const STOP = new Error('stop the loop: injected by test');

/**
 * Mac の見張りのスクリプトを node:vm で読み込み、偽の JavaScript for Automation の上で run() を動かして、書いた行と様子を返す。
 *   counts  changeCount が返す値（読んだ順。最初の 1 つは見張りを始めたときの値で、そのあとは 0.2 秒ごとに 1 つずつ）
 *   apps    frontmostApplication が返すもの（読んだ順。counts と同じく、最初の 1 つは見張りを始めたときのもの）
 * delay() を counts の数だけ呼んだところで STOP を投げて、繰り返しを抜ける。
 * writeLine は、書いた行と、書いたときまでに番号を読んだ回数・前のアプリを読んだ回数・待った回数を記録するものに差し替える
 */
function runMacWatch(script, { counts, apps }) {
  const reads = { changeCount: 0, frontmostApplication: 0 };
  const delays = [];
  const runLoopSeconds = [];
  const pasteboard = {
    get changeCount() {
      reads.changeCount += 1;
      return counts[reads.changeCount - 1];
    },
  };
  const workspace = {
    get frontmostApplication() {
      reads.frontmostApplication += 1;
      return apps.shift();
    },
  };
  const $ = Object.assign((value) => value, {
    NSFileHandle: { fileHandleWithStandardOutput: {} },
    NSPasteboard: { generalPasteboard: pasteboard },
    NSWorkspace: { sharedWorkspace: workspace },
    NSRunLoop: { currentRunLoop: { runUntilDate: (date) => runLoopSeconds.push(date.seconds) } },
    NSDate: { dateWithTimeIntervalSinceNow: (seconds) => ({ seconds }) },
  });
  // counts を読み切ったら（delay() を counts.length 回呼んだら）、繰り返しを抜ける
  const stopAfter = [() => {}, () => {
    throw STOP;
  }];
  const delay = (seconds) => {
    delays.push(seconds);
    stopAfter[Number(delays.length >= counts.length)]();
  };
  const context = { ObjC: { import: () => {} }, $, delay };
  vm.runInNewContext(script, context);
  const written = [];
  context.writeLine = (line) =>
    written.push({ line, reads: reads.changeCount, appReads: reads.frontmostApplication, waits: delays.length });
  assert.throws(() => context.run(), (err) => err === STOP);
  return { lines: written.map((entry) => entry.line), written, delays, runLoopSeconds };
}

/** Mac の見張りのスクリプト */
function macScript() {
  const { watcher, child } = startOn('darwin');
  watcher.stop();
  return child.args[3];
}

test('Mac: 見張りのスクリプトを動かすと、番号の初期値と前のアプリを読んだ直後に ready と書き、0.2 秒ごとに番号と前のアプリを読み、番号が変わったら changed を、変わらなければ 1 秒ごとに alive を書く。中身は読まない', () => {
  const script = macScript();
  for (const fragment of ['stringForType', 'dataForType', 'readObjectsForClasses', 'pasteboardItems']) {
    assert.equal(script.includes(fragment), false, `クリップボードの中身は読まない（${fragment}）`);
  }

  // 見張りを始めたときの番号が 5。2 回目に 6、7 回目に 7、8 回目に 8、10 回目に 9 に変わる。前のアプリは、ずっとターミナル
  const counts = [5, 5, 6, 6, 6, 6, 6, 7, 8, 8, 9];
  const apps = counts.map(terminalApp);
  const result = runMacWatch(script, { counts, apps });
  assert.deepEqual(
    result.written[0],
    { line: 'ready', reads: 1, appReads: 1, waits: 0 },
    '番号の初期値と前のアプリを読んだ直後（待ち始める前）に ready と書く',
  );
  assert.deepEqual(result.lines, [
    'ready',
    'changed com.apple.Terminal', // 2 回目
    'alive', //                      5 回目: 変わらなかったので、1 秒ごとの alive
    'changed com.apple.Terminal', // 7 回目
    'changed com.apple.Terminal', // 8 回目
    'changed com.apple.Terminal', // 10 回目: 変わったときは、5 回ごとでも alive ではなく changed を書く
  ]);
  assert.deepEqual(result.delays, Array(11).fill(0.2), '0.2 秒ずつ待つ');
  assert.deepEqual(result.runLoopSeconds, Array(10).fill(0.01), '待つたびに、実行ループを少しだけ回す（前のアプリの切り替えの知らせを受け取るため）');
  assert.equal(apps.length, 0, '前のアプリは、番号を読むたびに毎回読む');
  assert.ok(result.written.every((entry) => entry.appReads === entry.reads), '前のアプリを読む回数は、番号を読む回数と同じ');
});

test('Mac: 番号が変わった回は、前のアプリのプロセス ID が前の回と同じならバンドル ID を書き、違えば空にする（前の回の値は毎回置き換える）', () => {
  const script = macScript();
  // [説明, changeCount が返す値, frontmostApplication が返すもの（どちらも、最初の 1 つは見張りを始めたとき）, ready のあとに書く行]
  const cases = [
    ['前の回と同じアプリ（ターミナル）', [5, 6], [terminalApp(), terminalApp()], ['changed com.apple.Terminal']],
    ['前の回と同じアプリ（ターミナルでないアプリ。止めるかは Node の側で決める）', [5, 6], [chromeApp(), chromeApp()], ['changed com.google.Chrome']],
    ['ほかのアプリでコピーしてすぐターミナルに切り替えた（見張りを始めたときの値と比べる）', [5, 6], [chromeApp(), terminalApp()], ['changed ']],
    ['ターミナルでコピーしてすぐほかのアプリに切り替えた', [5, 6], [terminalApp(), chromeApp()], ['changed ']],
    ['番号が変わらない回に切り替わっていたら、次の回は切り替えたあとのアプリと比べる', [5, 5, 6], [chromeApp(), terminalApp(), terminalApp()], ['changed com.apple.Terminal']],
    ['同じアプリに戻っても、間に別のアプリの回があれば、すぐあとの回は空にする', [5, 5, 6], [terminalApp(), chromeApp(), terminalApp()], ['changed ']],
    ['前に出ているアプリがない回が続いた', [5, 6], [NIL, NIL], ['changed ']],
    ['前に出ているアプリがない回から、アプリが出た回', [5, 6], [NIL, terminalApp()], ['changed ']],
    ['前の回と同じアプリでも、バンドル ID がない', [5, 6], [noBundleIdApp(), noBundleIdApp()], ['changed ']],
  ];
  for (const [label, counts, apps, lines] of cases) {
    const result = runMacWatch(script, { counts, apps });
    assert.deepEqual(result.lines, ['ready', ...lines], label);
    assert.equal(apps.length, 0, `${label}: 前のアプリは毎回読む`);
  }
});

test('前のアプリがターミナルのときにコピーされたら、見張りを止めて（SIGKILL）から、onCopy を 1 回だけ呼ぶ', async () => {
  // [OS, 見張りが書く行, 説明]
  const cases = [
    ...TERMINAL_APPS.win32.map((name) => ['win32', `changed ${name}\n`, `Windows: ${name}`]),
    ['win32', 'changed windowsterminal\n', 'Windows: プロセスの名前の大文字と小文字は区別しない'],
    ['win32', 'changed CURSOR\r\n', 'Windows: 改行が CRLF でも読む'],
    ...TERMINAL_APPS.darwin.map((id) => ['darwin', `changed ${id}\n`, `Mac: ${id}`]),
  ];
  for (const [platform, line, label] of cases) {
    const { child, copies } = startOn(platform);
    child.stdout.write(line);
    await flush();
    assert.equal(copies.count, 1, label);
    assert.deepEqual(child.kills, ['SIGKILL'], `${label}: 見張りを止める`);
  }
});

test('ターミナルでないアプリ、アプリが書かれていないとき、changed でない行では止めずに見張り続け、そのあとのターミナルでのコピーで止める', async () => {
  // [OS, 見張りが書く行, 説明]
  const cases = [
    ['win32', 'changed chrome\n', 'Windows: ターミナルでないアプリ'],
    ['win32', 'changed\n', 'Windows: アプリが書かれていない（名前がない）'],
    ['win32', 'changed \n', 'Windows: アプリが書かれていない（名前が空。窓が前の回から変わった、窓がない、名前を引けなかった）'],
    ['win32', 'changed Code - Insiders\n', 'Windows: 名前の頭がターミナルと同じでも、名前の全体が一覧になければ止めない'],
    ['win32', 'changedWindowsTerminal\n', 'Windows: changed の行でない'],
    ['darwin', 'alive\n', 'Mac: 1 秒ごとの alive の行'],
    ['darwin', 'changed com.google.Chrome\n', 'Mac: ターミナルでないアプリ'],
    ['darwin', 'changed com.apple.terminal\n', 'Mac: バンドル ID は大文字と小文字を区別する'],
    ['darwin', 'changed \n', 'Mac: アプリが書かれていない（前のアプリが前の回から変わった、取れなかった）'],
  ];
  for (const [platform, line, label] of cases) {
    const { child, copies } = startOn(platform);
    child.stdout.write(line);
    await flush();
    assert.equal(copies.count, 0, `${label}: 止めない`);
    assert.deepEqual(child.kills, [], `${label}: 見張りも止めない`);
    child.stdout.write(terminalLine(platform));
    await flush();
    assert.equal(copies.count, 1, `${label}: 見張り続けていて、そのあとのターミナルでのコピーで止める`);
  }
});

test('行は改行まで届いてから読む（途中で区切られて届いても、つなげて読む）', async () => {
  const { child, copies } = startOn('win32');
  child.stdout.write('changed Windows');
  await flush();
  assert.equal(copies.count, 0, '改行が届くまでは読まない');
  child.stdout.write('Terminal\n');
  await flush();
  assert.equal(copies.count, 1, 'つなげた行を読む');
});

test('止めたあとに届いた行は見ない（1 回のコピーで番号が何回か変わっても、onCopy は 1 回だけ。止めたあとの見張りの行も読まない）', async () => {
  // [説明, 止め方]
  const cases = [
    ['ターミナルでのコピーの行が、続けて届いた', (child) => child.stdout.write(terminalLine('win32').repeat(3))],
    ['読み上げが終わって、見張りを止めた', (_child, watcher) => watcher.stop()],
  ];
  for (const [label, stop] of cases) {
    const { watcher, child, copies } = startOn('win32');
    stop(child, watcher);
    await flush();
    const before = copies.count;
    child.stdout.write(terminalLine('win32'));
    await flush();
    assert.equal(copies.count, before, `${label}: 止めたあとは onCopy を呼ばない`);
    assert.ok(copies.count <= 1, `${label}: onCopy は多くても 1 回`);
    assert.deepEqual(child.kills, ['SIGKILL'], `${label}: 見張りを止めたのは 1 回`);
  }
});

test('見張りが起動できない（spawn が例外を投げる、error が来る）、途中で落ちたときは、例外を外に出さず onCopy も呼ばない。stop() も例外を出さない', async () => {
  // [説明, spawn されたときの動き, 起動したあとに起こすこと, stop() で子プロセスに送るシグナル]
  const cases = [
    ['spawn が例外を投げる', () => {
      throw new Error('spawn EINVAL: injected by test');
    }, () => {}, []],
    ['起動できない（error が来る）', () => {}, (child) => child.emit('error', new Error('spawn ENOENT: injected by test')), ['SIGKILL']],
    ['途中で落ちる', () => {}, (child) => child.finish(1), ['SIGKILL']],
  ];
  for (const [label, onSpawn, failure, kills] of cases) {
    const { watcher, child, copies } = startOn('win32', onSpawn);
    assert.notEqual(watcher, null, `${label}: 対応している OS なので、見張りは返す`);
    assert.doesNotThrow(() => failure(child), label);
    await flush();
    assert.doesNotThrow(() => watcher.stop(), `${label}: stop() は例外を出さない`);
    assert.equal(copies.count, 0, `${label}: onCopy は呼ばない`);
    assert.deepEqual(child.kills, kills, label);
  }
});

test('ready は、ready の行が届いたとき、起動できないとき、子プロセスが終わったとき、stop() のときに解決し（失敗にはしない）、上限のタイマーを消す', async () => {
  const throwing = () => {
    throw new Error('spawn EINVAL: injected by test');
  };
  // [説明, spawn されたときの動き, 解決させること, 見張りを始めた時点で解決しているか, 上限のタイマーを作るか（作る数）]
  const cases = [
    ['ready の行が届いた', undefined, (child) => child.stdout.write('ready\n'), false, 1],
    ['ready の行が CRLF の改行で届いた', undefined, (child) => child.stdout.write('ready\r\n'), false, 1],
    ['spawn が例外を投げた', throwing, () => {}, true, 0],
    ['起動できなかった（error が来た）', undefined, (child) => child.emit('error', new Error('spawn ENOENT: injected by test')), false, 1],
    ['子プロセスが終わった', undefined, (child) => child.finish(1), false, 1],
    ['stop() が呼ばれた', undefined, (_child, watcher) => watcher.stop(), false, 1],
    ['ターミナルでのコピーで止めた', undefined, (child) => child.stdout.write(terminalLine('win32')), false, 1],
  ];
  for (const [label, onSpawn, resolveBy, settledAtStart, timers] of cases) {
    const before = activeTimeouts();
    const { watcher, child } = startOn('win32', onSpawn);
    assert.equal(activeTimeouts(), before + timers, `${label}: 上限のタイマー`);
    const ready = h.track(watcher.ready);
    await flush();
    assert.equal(ready.settled, settledAtStart, `${label}: 見張りを始めた時点`);
    resolveBy(child, watcher);
    await flush();
    assert.equal(ready.settled, true, `${label}: 解決する`);
    assert.equal(activeTimeouts(), before, `${label}: 解決したら、上限のタイマーを消す`);
    watcher.stop();
  }
});

test('ready の行が上限（1 秒）までに届かなければ、上限で解決する', async (t) => {
  assert.equal(READY_TIMEOUT_MS, 1000, '上限は 1 秒');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watcher } = startOn('win32');
  const ready = h.track(watcher.ready);

  t.mock.timers.tick(READY_TIMEOUT_MS - 1);
  await flush();
  assert.equal(ready.settled, false, '上限までは待つ');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(ready.settled, true, '上限で解決する');
  watcher.stop();
});

test('ready より前に届いた changed の行も、今までどおり扱う（ターミナルでなければ止めずに ready を待ち、ターミナルなら止めて ready も解決する）', async () => {
  const { watcher, child, copies } = startOn('win32');
  const ready = h.track(watcher.ready);
  child.stdout.write('changed chrome\n');
  await flush();
  assert.equal(copies.count, 0, 'ターミナルでないアプリでは止めない');
  assert.equal(ready.settled, false, 'ready はまだ解決しない');
  child.stdout.write(terminalLine('win32'));
  await flush();
  assert.equal(copies.count, 1, 'ターミナルでのコピーで止める');
  assert.equal(ready.settled, true, '止めたので、ready も解決する');
  assert.deepEqual(child.kills, ['SIGKILL']);
});
