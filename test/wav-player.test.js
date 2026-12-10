/**
 * WAV を鳴らす処理（scripts/lib/wav-player.js）のテスト
 *   node --test test/*.test.js
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込むので、本物の音は出ない。
 * Mac の osascript は、偽の osascript（test/fixtures/fake-osascript.js）に受け答えさせる。
 * Windows の鳴らし方も Mac の鳴らし方も、どちらの OS でも確かめられる。
 * 共通の作り（PersistentPlayer）は、Windows と Mac の両方で同じように動くことを、同じテストで確かめる。
 * Mac の再生のスクリプトの playFile と warmUp は、node:vm で読み込み、偽の JavaScript for Automation の上で動かして、書く行と、
 * 温めた無音の鳴らし方を確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const vm = require('node:vm');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
const osascript = require('./fixtures/fake-osascript');
// spawn を差し替えたあとに読み込む（wav-player.js は読み込んだ時点で spawn を受け取る）
const { createWavPlayer } = require('../scripts/lib/wav-player');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** 偽の子プロセスの記録を空にし、動きを決める */
function resetSpawn(onSpawn = () => {}) {
  fake.spawned.length = 0;
  fake.onSpawn = onSpawn;
}
/** 偽の osascript に受け答えさせる（options は runOsascript() に渡す） */
const asOsascript = (options) => (child) => osascript.runOsascript(child, options);
/** PowerShell に -EncodedCommand で渡した再生のスクリプト */
const decodeScript = (child) => Buffer.from(child.args[child.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
/** 子プロセスの標準出力が、読む側に届くまで待つ（イベントループを 1 回まわす） */
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** play() の結果: 鳴らさなかった（音を鳴らし始めてもいない） */
const NOT_PLAYED = { played: false, started: false };
/** script の中に steps がこの順に並んでいるか（それぞれ、前の手順より後ろから探す） */
const positionsInOrder = (script, steps) =>
  steps.reduce((positions, step) => [...positions, script.indexOf(step, (positions.at(-1) ?? -1) + 1)], []);

/**
 * OS ごとの違い（共通の作りを、両方の OS で確かめるため）:
 *   onSpawn          作った時点で起動した子プロセスの動き。Mac は偽の osascript が ready と書く（WAV には応えず、テストが標準出力に書く）
 *   stopSignal       stop() で子プロセスに送るシグナル（Windows は引数なしの kill()、Mac は SIGKILL）
 *   endAfterClose    close() のあとに、子プロセスが終わるまで（Windows はテストが終わらせ、Mac は偽の osascript が自分で終わる）
 */
const PLATFORMS = {
  win32: {
    onSpawn: () => {},
    stopSignal: 'SIGTERM',
    endAfterClose: async (child) => child.finish(0),
  },
  darwin: {
    onSpawn: asOsascript({ onFile: () => osascript.SILENT }),
    stopSignal: 'SIGKILL',
    endAfterClose: (child) => h.waitFor(() => child.exitCode === 0, 5000, '偽の osascript は、標準入力が閉じられたら終わる'),
  },
};
const BOTH = Object.keys(PLATFORMS);

/** その OS の鳴らし方を作り、作った時点で起動した子プロセスと一緒に返す（Mac は ready が届いてから返す） */
async function createOn(platform) {
  resetSpawn(PLATFORMS[platform].onSpawn);
  const player = createWavPlayer(platform);
  await flush();
  return { player, child: fake.spawned[0] };
}

/** JavaScript for Automation の nil（isNil() が true） */
const NIL = { isNil: () => true };
/**
 * 読み込めた AVAudioPlayer。results の prepareToPlay と play は、呼んだ結果
 * （JavaScript for Automation では、引数のないメソッドは、プロパティを読むと呼ばれる）。playing が false なので、鳴り終わっている
 */
const loadedPlayer = (results) => ({ isNil: () => false, playing: false, ...results });
/** 読み込めなかった理由が分かるときの NSError（ドメインと、4 文字 'wht?' を 1 つの数にしたコード） */
const WHT_ERROR = { isNil: () => false, domain: { js: 'NSOSStatusErrorDomain' }, code: Buffer.from('wht?', 'latin1').readUInt32BE(0) };

/**
 * Mac の再生のスクリプトを node:vm で読み込み、偽の JavaScript for Automation（ObjC.import、$、delay）の上で playFile('test.wav') を呼んで、書いた行を返す。
 *   loading.error   $() が返す NSError の受け取り口（読み込めなかった理由）
 *   loading.player  AVAudioPlayer の initWithContentsOfURLError が返すもの
 * writeLine は、書いた行を記録するものに差し替える。run() は呼ばない（呼ぶと標準入力を待つ）
 */
function runPlayFile(script, { error, player }) {
  const lines = [];
  scriptContext(script, { error, player, warm: NIL }).playFile('test.wav', lines);
  return lines;
}

/**
 * Mac の再生のスクリプトを node:vm で読み込んだもの。warm は、温めるときの AVAudioPlayer（initWithDataError が返すもの）。
 *   warmUp(holdMs)        warmUp を呼ぶ
 *   playFile(file, lines) playFile を呼び、書いた行を lines に足す
 *   holder()              スクリプトの holder（音の装置をつかんでおくために鳴らしている無音。なければ null）
 */
function scriptContext(script, { error = NIL, player = NIL, warm }) {
  const $ = Object.assign(() => error, {
    NSFileHandle: { fileHandleWithStandardOutput: {} },
    NSURL: { fileURLWithPath: (file) => ({ file }) },
    NSData: { alloc: { initWithBase64EncodedStringOptions: (base64) => ({ base64 }) } },
    AVAudioPlayer: { alloc: { initWithContentsOfURLError: () => player, initWithDataError: () => warm } },
  });
  const context = vm.createContext({ ObjC: { import: () => {} }, $, delay: () => {} });
  vm.runInContext(script, context);
  return {
    warmUp: (holdMs) => context.warmUp(holdMs),
    playFile: (file, lines) => {
      context.writeLine = (line) => lines.push(line);
      context.playFile(file);
    },
    holder: () => vm.runInContext('holder', context),
  };
}

/**
 * 温めるときの偽の AVAudioPlayer。play は、読むと呼んだことになり、canPlay を返す（JavaScript for Automation では、引数のないメソッドは、
 * プロパティを読むと呼ばれる）。stop も、読むと呼んだことになる。playing は false（鳴り終わっている）で、読んだ回数を polls に数える
 * （鳴り終わるのを待ったか）
 */
function warmPlayer(canPlay) {
  const warm = { isNil: () => false, volume: 1, numberOfLoops: 0, plays: 0, stops: 0, polls: 0 };
  Object.defineProperty(warm, 'playing', {
    get: () => {
      warm.polls += 1;
      return false;
    },
  });
  Object.defineProperty(warm, 'play', {
    get: () => {
      warm.plays += 1;
      return canPlay;
    },
  });
  Object.defineProperty(warm, 'stop', {
    get: () => {
      warm.stops += 1;
    },
  });
  return warm;
}

test('OS ごとの鳴らし方を返す。Windows は PowerShell を、Mac は osascript を、作った時点で起動する。ほかの OS では null', async () => {
  // [OS, 作った時点で起動したコマンド]
  const cases = [
    ['win32', [WIN_POWERSHELL]],
    ['darwin', ['osascript']],
  ];
  for (const [platform, commands] of cases) {
    const { player } = await createOn(platform);
    assert.deepEqual(fake.spawned.map((child) => child.command), commands, platform);
    player.close();
  }
  assert.equal(createWavPlayer('linux'), null);
});

test('Windows と Mac: WAV のパスを 1 行ずつ渡し、started のあとに played が返るたびに、1 つずつ最後まで鳴らしたことにする', async () => {
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);

    const first = h.track(player.play('データ/一.wav'));
    assert.equal(child.input, 'データ/一.wav\n', platform);
    child.stdout.write('started\n');
    child.stdout.write('noise\n');
    child.stdout.write('pla');
    await flush();
    assert.equal(first.settled, false, `${platform}: started や played 以外の行、途中までの行では、まだ鳴らし終えていない`);
    child.stdout.write('yed\n');
    assert.deepEqual(await first.promise, { played: true, started: true }, platform);

    const second = player.play('データ/二.wav');
    assert.equal(child.input, 'データ/一.wav\nデータ/二.wav\n', `${platform}: 次の WAV は、前の WAV を鳴らし終えてから渡す`);
    child.stdout.write('started\r\nplayed\r\n');
    assert.deepEqual(await second, { played: true, started: true }, `${platform}: Windows の改行（CRLF）でも読める`);
    player.close();
  }
});

test('Windows と Mac: started の前にプロセスが失敗したら（起動できない、started を書く前に終わる）started は false、started のあとなら true。どちらも played は false で、このあとも鳴らさない', async () => {
  // [説明, 失敗のしかた, play() の結果]
  const cases = [
    ['起動できない', async (child) => child.emit('error', new Error('ENOENT: injected by test')), NOT_PLAYED],
    ['started を書く前に終わる', async (child) => child.finish(1), NOT_PLAYED],
    ['started を書いたあとに終わる（鳴らしている途中の失敗）', async (child) => {
      child.stdout.write('started\n');
      await flush();
      child.finish(1);
    }, { played: false, started: true }],
  ];
  for (const platform of BOTH) {
    for (const [label, failure, expected] of cases) {
      const { player, child } = await createOn(platform);
      const playing = player.play('x.wav');
      await failure(child);
      assert.deepEqual(await playing, expected, `${platform}: ${label}`);
      assert.deepEqual(await player.play('y.wav'), NOT_PLAYED, `${platform}: ${label}: このあとも鳴らさない`);
      // プロセスが先に終わって、標準入力に書けなかったとき（EPIPE）も、例外にしない
      child.stdin.emit('error', new Error('EPIPE: injected by test'));
    }
  }
});

test('Windows と Mac: stop() はプロセスを止めて音をすぐに止め（Windows は kill()、Mac は SIGKILL）、このあとの play() は鳴らさない。止まっていれば、もう止めない', async () => {
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);
    const playing = player.play('a.wav');
    child.stdout.write('started\n');
    await flush();
    player.stop();
    assert.deepEqual(child.kills, [PLATFORMS[platform].stopSignal], platform);
    assert.deepEqual(await playing, { played: false, started: true }, `${platform}: 鳴らし始めていた音を止めた`);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, platform);
    assert.equal(child.input, 'a.wav\n', `${platform}: stop() のあとは WAV を渡さない`);
    player.stop();
    assert.deepEqual(child.kills, [PLATFORMS[platform].stopSignal], `${platform}: 2 回目の stop() では止めない`);
  }
});

test('Windows と Mac: close() は標準入力を閉じる。プロセスが終わったあとは鳴らさない。鳴らしていないときに started が届いても困らない', async () => {
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);
    child.stdout.write('started\n');
    await flush();
    const ended = once(child, 'input-end');
    player.close();
    await ended;
    await PLATFORMS[platform].endAfterClose(child); // 鳴らしている WAV がないときに終わっても困らない
    assert.deepEqual(await player.play('c.wav'), NOT_PLAYED, platform);
    assert.equal(child.input, '', `${platform}: 終わったあとは WAV を渡さない`);
  }
});

test('Windows と Mac: usable は、まだ鳴らせるか。起動したあとは true、stop() のあとと、プロセスが終わったあと（起動できない、ready を待ちきれずに止めた、落ちた）は false', async () => {
  for (const platform of BOTH) {
    const stopped = await createOn(platform);
    assert.equal(stopped.player.usable, true, `${platform}: 起動したあと`);
    stopped.player.stop();
    assert.equal(stopped.player.usable, false, `${platform}: stop() のあと`);
    const ended = await createOn(platform);
    ended.child.finish(1);
    assert.equal(ended.player.usable, false, `${platform}: プロセスが終わったあと`);
  }
});

test('Windows: Windows PowerShell 5.1 を窓を出さずに起動し、標準入力から 1 行ずつ WAV のパスを読んで SoundPlayer で鳴らすスクリプトを渡す', () => {
  resetSpawn();
  const player = createWavPlayer('win32');
  const child = fake.spawned[0];
  assert.deepEqual(child.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.deepEqual(child.options, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const script = decodeScript(child);
  // [スクリプトに入っているはずのもの, 説明]
  const expectations = [
    ['[System.Text.UTF8Encoding]::new($false)', '標準入力を UTF-8 で読む（日本語のパスが化けないように）'],
    ['$reader.ReadLine()', '1 行ずつ読む'],
    ['New-Object System.Media.SoundPlayer $file', 'SoundPlayer で鳴らす'],
    ["$ascii.GetString($header, 0, 4) -ne 'RIFF'", 'WAV の形（先頭の RIFF）を確かめる'],
    ["$ascii.GetString($header, 8, 4) -ne 'WAVE'", 'WAV の形（WAVE）を確かめる'],
  ];
  for (const [fragment, label] of expectations) {
    assert.ok(script.includes(fragment), label);
  }
  // 読み込む → WAV の形を確かめる → started と書く → 鳴らす → played と書く、の順
  const steps = ['$player.Load()', "-ne 'WAVE'", "[Console]::Out.WriteLine('started')", '$player.PlaySync()', "[Console]::Out.WriteLine('played')"];
  const positions = steps.map((step) => script.indexOf(step));
  assert.ok(positions.every((position) => position >= 0), 'どの手順もスクリプトにある');
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, '手順がこの順に並んでいる');
  player.close();
});

test('Windows: ready は待たない（何秒たっても PowerShell を止めない）。failed と書かれても読まない（PowerShell の再生のスクリプトは、どちらも書かない）', async (t) => {
  t.mock.timers.enable();
  resetSpawn();
  const player = createWavPlayer('win32');
  const child = fake.spawned[0];
  t.mock.timers.tick(60 * 1000);
  assert.deepEqual(child.kills, [], 'ready を待たないので、止めない');

  const playing = h.track(player.play('a.wav'));
  const delivered = once(child.stdout, 'data');
  osascript.writeLines(child, osascript.FAILED_LINE);
  await delivered;
  assert.equal(playing.settled, false, 'failed の行は読まない');
  child.stdout.write('started\nplayed\n');
  assert.deepEqual(await playing.promise, { played: true, started: true });
  player.close();
});

test('Mac: osascript を -l JavaScript -e で起動し、温めてから ready、読み込めたら started、鳴らし終えたら played、読み込めなければ failed と書くスクリプトを渡す', () => {
  resetSpawn(asOsascript());
  const player = createWavPlayer('darwin');
  const child = fake.spawned[0];
  assert.equal(child.command, 'osascript');
  assert.deepEqual(child.args.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.deepEqual([child.args.length, child.args[4]], [5, '0'], 'スクリプトは 1 つの引数で渡し、そのあとに音の装置をつかんでおく時間（初期値は 0）を渡す');
  assert.deepEqual(child.options, { stdio: ['pipe', 'pipe', 'ignore'] });
  const script = child.args[3];
  // [スクリプトに入っているはずのもの, 説明]
  const expectations = [
    ["ObjC.import('AVFoundation')", 'AVFoundation を使う'],
    ['player.volume = 0', '温めるときは音を出さない'],
    ['$.NSFileHandle.fileHandleWithStandardOutput', '標準出力には NSFileHandle で書く（console.log は標準エラーに出る）'],
    ['$.NSUTF8StringEncoding', '標準入力を UTF-8 で読む'],
    ['text.isNil()) continue;', '文字の途中で区切られて届いたら、続きを待つ'],
    ["line.replace(/\\r$/, '')", '行の終わりの CR を除く'],
  ];
  for (const [fragment, label] of expectations) {
    assert.ok(script.includes(fragment), label);
  }
  // 温める → ready と書く → 標準入力を読む → 読み込む → 読み込めなければ failed → started と書く → 鳴り終わるのを待つ → played と書く、の順
  const steps = [
    'warmUp(Number(argv[0]) || 0);', "writeLine('ready');", 'stdin.availableData', 'initWithContentsOfURLError',
    "'failed '", "writeLine('started');", 'waitUntilDone(player);', "writeLine('played');",
  ];
  const positions = positionsInOrder(script, steps.slice(0, 3)).concat(positionsInOrder(script.slice(script.indexOf('function playFile')), steps.slice(3)));
  assert.ok(positions.every((position) => position >= 0), '手順がこの順に並んでいる');
  player.close();
});

test('Mac: 再生のスクリプトの playFile を動かすと、鳴らし始める前の失敗（読み込めない、prepareToPlay か play が false）では started を書かずに failed <理由> だけを書き、鳴らせたら started、鳴り終わったら played と書く', async () => {
  const { player, child } = await createOn('darwin');
  const script = child.args[child.args.indexOf('-e') + 1];
  player.close();

  // [説明, 読み込みの結果, 書く行, 鳴らし始めるか]
  const cases = [
    ['読み込めない（理由が分からない）', { error: NIL, player: NIL }, ['failed unknown error'], false],
    ['読み込めない（理由が分かる）', { error: WHT_ERROR, player: NIL }, ["failed NSOSStatusErrorDomain 'wht?'"], false],
    ['読み込めたが、prepareToPlay が false', { error: NIL, player: loadedPlayer({ prepareToPlay: false, play: true }) }, ['failed play() returned false'], false],
    ['prepareToPlay は true だが、play が false', { error: NIL, player: loadedPlayer({ prepareToPlay: true, play: false }) }, ['failed play() returned false'], false],
    ['鳴らせて、鳴り終わる', { error: NIL, player: loadedPlayer({ prepareToPlay: true, play: true }) }, ['started', 'played'], true],
  ];
  for (const [label, loading, expected, starts] of cases) {
    const lines = runPlayFile(script, loading);
    assert.deepEqual(lines, expected, label);
    assert.equal(lines.includes('started'), starts, `${label}: started を書くのは、鳴らし始めたときだけ（鳴らし始める前の失敗では、OS の声に切り替わるように書かない）`);
  }
});

test('Mac: 音の装置をつかんでおく時間（holdDeviceMs）を渡すと、osascript の引数に、その時間（ミリ秒）を渡す', () => {
  resetSpawn(asOsascript());
  const player = createWavPlayer('darwin', { holdDeviceMs: 60000 });
  assert.equal(fake.spawned[0].args[4], '60000');
  player.close();
});

test('Mac: 再生のスクリプトの warmUp は、音量 0 の無音を鳴らす。つかんでおく時間がなければ鳴り終わるのを待ち、あれば繰り返し鳴らしたままにして、WAV を鳴らし始めたら止める。鳴らせなければ、待たず、つかまない', async () => {
  const { player, child } = await createOn('darwin');
  const script = child.args[child.args.indexOf('-e') + 1];
  player.close();

  // つかんでおく時間がない（0）: 鳴らし終えるのを待ち、つかんだままにしない
  const quick = warmPlayer(true);
  const once0 = scriptContext(script, { warm: quick });
  once0.warmUp(0);
  assert.deepEqual([quick.volume, quick.numberOfLoops, quick.plays, quick.polls, once0.holder()], [0, 0, 1, 1, null], '0 ミリ秒');

  // つかんでおく時間がない（0）で、無音を鳴らせなかった: 鳴り終わるのを待たず、つかんだままにしない
  const quickRefused = warmPlayer(false);
  const quickNotHeld = scriptContext(script, { warm: quickRefused });
  quickNotHeld.warmUp(0);
  assert.deepEqual([quickRefused.plays, quickRefused.polls, quickRefused.stops, quickNotHeld.holder()], [1, 0, 0, null], '0 ミリ秒で鳴らせなかった');

  // 60 秒: 20 ミリ秒の無音を 3000 回鳴らす（numberOfLoops は、くり返す回数なので 1 少ない）。鳴らしたまま、holder に持つ
  const held = warmPlayer(true);
  const holding = scriptContext(script, { warm: held, error: NIL, player: loadedPlayer({ prepareToPlay: true, play: true }) });
  holding.warmUp(60000);
  assert.deepEqual([held.volume, held.numberOfLoops, held.plays, held.stops, held.polls], [0, 2999, 1, 0, 0], '60 秒（鳴り終わるのを待たない）');
  assert.equal(holding.holder(), held, 'つかんだまま持っておく');
  const lines = [];
  holding.playFile('test.wav', lines);
  assert.deepEqual([lines, held.stops, holding.holder()], [['started', 'played'], 1, null], 'WAV を鳴らし始めたら、無音を止めて離す');
  holding.playFile('test.wav', lines);
  assert.equal(held.stops, 1, '離したあとは、もう止めない');

  // 無音を鳴らせなかった: 持たない（WAV を鳴らしても止めない）
  const refused = warmPlayer(false);
  const notHeld = scriptContext(script, { warm: refused, player: loadedPlayer({ prepareToPlay: true, play: true }) });
  notHeld.warmUp(60000);
  notHeld.playFile('test.wav', []);
  assert.deepEqual([refused.plays, refused.stops, notHeld.holder()], [1, 0, null], '鳴らせなかった');

  // 温める無音を作れなかった（initWithDataError が nil）: 何もしない
  const nothing = scriptContext(script, { warm: NIL });
  nothing.warmUp(60000);
  assert.equal(nothing.holder(), null, '作れなかった');
});

test('Mac: 偽の osascript が応えるとおりに結果を返す。failed が started より前なら started は false で、osascript はそのまま次の WAV を鳴らす', async () => {
  // [WAV, 偽の osascript の応え方, play() の結果, 説明]
  const cases = [
    ['ok.wav', osascript.PLAY, { played: true, started: true }, '最後まで鳴らした'],
    ['missing.wav', osascript.FAIL, NOT_PLAYED, '読み込めない（started の前に failed）'],
    ['next.wav', osascript.PLAY, { played: true, started: true }, '読み込めなかったあとも、次の WAV を鳴らす'],
  ];
  const responses = Object.fromEntries(cases.map(([file, response]) => [file, response]));
  resetSpawn(asOsascript({ onFile: (file) => responses[file] }));
  const player = createWavPlayer('darwin');
  for (const [file, , expected, label] of cases) {
    assert.deepEqual(await player.play(file), expected, label);
  }
  assert.equal(fake.spawned.length, 1, 'osascript は 1 つだけ起動する');
  assert.equal(fake.spawned[0].input, 'ok.wav\nmissing.wav\nnext.wav\n');
  player.close();
});

test('Mac: osascript が途中で終わったら、鳴らし始める前なら started は false、鳴らし始めたあとなら true。このあとは鳴らさない', async () => {
  // [説明, 偽の osascript の応え方, play() の結果]
  const cases = [
    ['started を書く前に終わる', osascript.EXIT_BEFORE_START, NOT_PLAYED],
    ['started を書いたあとに終わる', osascript.EXIT_AFTER_START, { played: false, started: true }],
  ];
  for (const [label, response, expected] of cases) {
    resetSpawn(asOsascript({ onFile: () => response }));
    const player = createWavPlayer('darwin');
    assert.deepEqual(await player.play('a.wav'), expected, label);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, `${label}: このあとは鳴らさない`);
    assert.deepEqual(fake.spawned[0].kills, [], `${label}: 自分で終わったので、止めない`);
  }
});

test('Mac: ready が 5 秒のうちに来なければ osascript を SIGKILL で止め、鳴らそうとしていた WAV は started: false。このあとも鳴らさない', async (t) => {
  t.mock.timers.enable();
  resetSpawn(asOsascript({ ready: false }));
  const player = createWavPlayer('darwin');
  const child = fake.spawned[0];
  const playing = h.track(player.play('a.wav'));

  t.mock.timers.tick(4999);
  await Promise.resolve();
  assert.equal(playing.settled, false, '5 秒たつまでは待つ');
  assert.deepEqual(child.kills, []);

  t.mock.timers.tick(1);
  assert.deepEqual(child.kills, ['SIGKILL'], '5 秒で止める');
  assert.deepEqual(await playing.promise, NOT_PLAYED, '鳴らし始めていない');
  assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, 'このあとも鳴らさない');
  assert.equal(child.input, 'a.wav\n', '止めたあとは WAV を渡さない');
});

test('Mac: ready が来たら、5 秒たっても osascript を止めない', async (t) => {
  t.mock.timers.enable();
  resetSpawn(asOsascript({ ready: false })); // ready はテストが書く
  const player = createWavPlayer('darwin');
  const child = fake.spawned[0];
  const delivered = once(child.stdout, 'data');
  osascript.writeLines(child, 'ready');
  await delivered;

  t.mock.timers.tick(5000);
  assert.deepEqual(child.kills, []);
  player.close();
});
