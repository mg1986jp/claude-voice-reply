/**
 * 音声（WAV と m4a）を鳴らす処理（scripts/lib/wav-player.js）のテスト
 *   npm test
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込むので、本物の音は出ない。
 * 再生のプロセスとのやり取りの決まりは、Windows の PowerShell と Mac の osascript で同じなので、どちらも偽の osascript
 * （test/fixtures/fake-osascript.js）に受け答えさせ、共通の作り（PersistentPlayer）が両方で同じように動くことを、同じテストで確かめる。
 *
 * 再生のスクリプトは、どの OS でも、本物のコマンドには渡さない。
 * - Mac のスクリプトは、node:vm で読み込み、偽の JavaScript for Automation の上で、標準入力が閉じるまで動かす（runMacScript()）
 * - Windows のスクリプトは、大事な手順が、決まった順に入っていることを確かめる
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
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
const { createWavPlayer, PLAY_SCRIPT, withoutComments } = require('../scripts/lib/wav-player');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** 子プロセスの標準出力が、読む側に届くまで待つ（イベントループを 1 回まわす） */
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** 再生のプロセスとして 1 行ずつ書き、読む側に届くまで待つ */
const reply = async (child, ...lines) => {
  osascript.writeLines(child, ...lines);
  await flush();
};
/** play() の結果: 最後まで鳴らした */
const PLAYED = { played: true, started: true };
/** play() の結果: 鳴らし始めたが、最後まで鳴らさなかった */
const CUT_SHORT = { played: false, started: true };
/** play() の結果: 鳴らさなかった（音を鳴らし始めてもいない） */
const NOT_PLAYED = { played: false, started: false };
/** script の中に steps がこの順に並んでいるか（それぞれ、前の手順より後ろから探す） */
const positionsInOrder = (script, steps) =>
  steps.reduce((positions, step) => [...positions, script.indexOf(step, (positions.at(-1) ?? -1) + 1)], []);

/** OS ごとの違い: 起動するコマンドと、ready を待つ上限（ミリ秒） */
const PLATFORMS = {
  win32: { command: WIN_POWERSHELL, readyTimeoutMs: 15000 },
  darwin: { command: 'osascript', readyTimeoutMs: 5000 },
};
const BOTH = Object.keys(PLATFORMS);

/**
 * その OS の鳴らし方を作り、作った時点で起動した子プロセスと一緒に返す。ready が届いてから返す（ready: false なら、書かせずに返す）。
 * options は runOsascript() に渡す。初期値では、WAV にも stop にも m4a にも応えない（テストが reply() で書く）
 */
async function createOn(platform, options = {}) {
  fake.spawned.length = 0;
  fake.onSpawn = (child) => osascript.runOsascript(child, { onFile: () => osascript.SILENT, onStop: osascript.SILENT, onM4a: osascript.SILENT, ...options });
  const player = createWavPlayer(platform);
  await flush();
  return { player, child: fake.spawned[0] };
}
/** 子プロセスが、標準入力を閉じられて、自分で終わるまで待つ */
const endsByItself = (child, label) => h.waitFor(() => child.exitCode === 0, 5000, `${label}: 標準入力が閉じられたら、自分で終わる`);

test('OS ごとの鳴らし方を返す。Windows は PowerShell を、Mac は osascript を、作った時点で 1 つ起動する。ほかの OS では null', async () => {
  for (const platform of BOTH) {
    const { player } = await createOn(platform);
    assert.deepEqual(fake.spawned.map((child) => child.command), [PLATFORMS[platform].command], platform);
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
    assert.deepEqual(await first.promise, PLAYED, platform);

    const second = player.play('データ/二.wav');
    assert.equal(child.input, 'データ/一.wav\nデータ/二.wav\n', `${platform}: 次の WAV は、前の WAV を鳴らし終えてから渡す`);
    child.stdout.write('started\r\nplayed\r\n');
    assert.deepEqual(await second, PLAYED, `${platform}: Windows の改行（CRLF）でも読める`);
    player.close();
  }
});

test('Windows と Mac: ready が届くまでは、WAV のパスを書かない。届いたら書く。届く前に stop() したら、書くのをやめる（stop も書かない）', async () => {
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform, { ready: false });
    const stopped = player.play('a.wav');
    player.stop();
    assert.deepEqual(await stopped, NOT_PLAYED, `${platform}: 書く前に止めた WAV は、返事を待たずに終わる`);
    const waiting = h.track(player.play('b.wav'));
    await flush();
    assert.deepEqual([child.input, waiting.settled], ['', false], `${platform}: ready の前`);
    await reply(child, 'ready');
    assert.equal(child.input, 'b.wav\n', `${platform}: ready のあと。止めた a.wav は書かない`);
    await reply(child, 'started', 'played');
    assert.deepEqual(await waiting.promise, PLAYED, platform);
    player.close();
    child.finish(0);
  }
});

test('Windows と Mac: failed が届いたら、その WAV は鳴らせなかったことにし、同じプロセスで次の WAV を鳴らす。started より前なら started は false', async () => {
  // [WAV, 再生のプロセスの応え方, play() の結果, 説明]
  const cases = [
    ['ok.wav', osascript.PLAY, PLAYED, '最後まで鳴らした'],
    ['missing.wav', osascript.FAIL, NOT_PLAYED, '読み込めない（started の前に failed）'],
    ['next.wav', osascript.PLAY, PLAYED, '読み込めなかったあとも、次の WAV を鳴らす'],
  ];
  const responses = Object.fromEntries(cases.map(([file, response]) => [file, response]));
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform, { onFile: (file) => responses[file] });
    for (const [file, , expected, label] of cases) {
      assert.deepEqual(await player.play(file), expected, `${platform}: ${label}`);
      assert.equal(player.usable, true, `${platform}: ${label}: まだ鳴らせる`);
    }
    assert.equal(fake.spawned.length, 1, `${platform}: 再生のプロセスは 1 つだけ起動する`);
    assert.equal(child.input, 'ok.wav\nmissing.wav\nnext.wav\n', platform);
    player.close();
  }
});

test('Windows: fatal（音の後始末に失敗した）が届いたら、プロセスが終わるのを待たずに、もう鳴らせないことにしてから play() を終わらせる。次の WAV は渡さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [説明, fatal の前にすること, play() の結果, fatal までに書いた行]
  const cases = [
    ['鳴らし終えたあと', (_player, child) => reply(child, 'started'), CUT_SHORT, 'a.wav\n'],
    ['stop で止めたあと（stopped は届かない）', async (player, child) => {
      await reply(child, 'started');
      player.stop();
    }, CUT_SHORT, 'a.wav\nstop\n'],
    ['鳴らし始める前の失敗のあと', async () => {}, NOT_PLAYED, 'a.wav\n'],
  ];
  for (const [label, before, expected, input] of cases) {
    const { player, child } = await createOn('win32');
    const playing = h.track(player.play('a.wav').then((result) => ({ result, usable: player.usable })));
    await before(player, child);
    assert.deepEqual([playing.settled, player.usable], [false, true], `${label}: fatal の前`);
    await reply(child, 'fatal waveOutReset 5');
    assert.deepEqual(playing.value, { result: expected, usable: false }, `${label}: play() が終わったときには、もう鳴らせない`);
    assert.equal(child.exitCode, null, `${label}: プロセスは、まだ終わっていない`);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, `${label}: 次の WAV は鳴らさない`);
    child.finish(1);
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual([child.input, child.kills], [input, []], `${label}: 次の WAV は渡さない。自分で終わったので、強制終了しない`);
  }
});

test('Windows と Mac: started の前にプロセスが失敗したら（起動できない、started を書く前に終わる）started は false、started のあとなら true。どちらも played は false で、このあとも鳴らさない', async () => {
  // [説明, 失敗のしかた, play() の結果]
  const cases = [
    ['起動できない', async (child) => child.emit('error', new Error('ENOENT: injected by test')), NOT_PLAYED],
    ['started を書く前に終わる', async (child) => child.finish(1), NOT_PLAYED],
    ['started を書いたあとに終わる（鳴らしている途中の失敗）', async (child) => {
      await reply(child, 'started');
      child.finish(1);
    }, CUT_SHORT],
  ];
  for (const platform of BOTH) {
    for (const [label, failure, expected] of cases) {
      const { player, child } = await createOn(platform);
      const playing = player.play('x.wav');
      assert.equal(player.usable, true, `${platform}: ${label}: 失敗する前`);
      await failure(child);
      assert.deepEqual(await playing, expected, `${platform}: ${label}`);
      assert.equal(player.usable, false, `${platform}: ${label}: もう鳴らせない`);
      assert.deepEqual(await player.play('y.wav'), NOT_PLAYED, `${platform}: ${label}: このあとも鳴らさない`);
      assert.deepEqual([child.input, child.kills], ['x.wav\n', []], `${platform}: ${label}: このあとの WAV は渡さない。自分で終わったので、強制終了しない`);
      // プロセスが先に終わって、標準入力に書けなかったとき（EPIPE）も、例外にしない
      child.stdin.emit('error', new Error('EPIPE: injected by test'));
    }
  }
});

test('Windows と Mac: stop() は、stop と 1 回だけ書いて音を止め、stopped が届いたら play() を終わらせる。プロセスは終わらせず、次の WAV も同じプロセスで鳴らす。鳴らしていなければ何もしない', async () => {
  // [説明, stop() の前に届く行, play() の結果]
  const cases = [
    ['鳴らし始めたあと', ['started'], CUT_SHORT],
    ['鳴らし始める前', [], NOT_PLAYED],
  ];
  for (const platform of BOTH) {
    for (const [label, before, expected] of cases) {
      const { player, child } = await createOn(platform);
      player.stop();
      assert.equal(child.input, '', `${platform}: 鳴らしていなければ、何も書かない`);

      const playing = h.track(player.play('a.wav'));
      await reply(child, ...before);
      player.stop();
      player.stop();
      await flush();
      assert.equal(child.input, 'a.wav\nstop\n', `${platform}: ${label}: 続けて止めても、stop は 1 回だけ書く`);
      assert.equal(playing.settled, false, `${platform}: ${label}: stopped が届くまでは、止まったことにしない`);
      await reply(child, 'stopped');
      assert.deepEqual(await playing.promise, expected, `${platform}: ${label}`);
      assert.deepEqual([child.kills, player.usable], [[], true], `${platform}: ${label}: 強制終了せず、まだ鳴らせる`);

      const next = player.play('b.wav');
      assert.equal(child.input, 'a.wav\nstop\nb.wav\n', `${platform}: ${label}: stopped のあとは、すぐに次の WAV を渡す`);
      await reply(child, 'started', 'played');
      assert.deepEqual(await next, PLAYED, `${platform}: ${label}: 止めたあとの WAV`);
      player.close();
    }
  }
});

test('Windows と Mac: 鳴り終わり（か、失敗）と stop がすれ違ったら、stopped が届くまで、次の WAV のパスを書かない。stopped を、次の WAV への返事と取り違えない', async () => {
  // [説明, stop を書いたあとに、stopped より先に届く行, すれ違った play() の結果]
  const cases = [
    ['鳴り終わり', ['started', 'played'], PLAYED],
    ['失敗', [osascript.FAILED_LINE], NOT_PLAYED],
  ];
  for (const platform of BOTH) {
    for (const [label, crossed, expected] of cases) {
      const { player, child } = await createOn(platform);
      const first = player.play('a.wav');
      player.stop();
      await reply(child, ...crossed);
      assert.deepEqual(await first, expected, `${platform}: ${label}: 届いたとおりの結果にする`);

      const dropped = player.play('b.wav');
      player.stop();
      assert.deepEqual(await dropped, NOT_PLAYED, `${platform}: ${label}: パスを書く前に止めた WAV は、すぐに終わる`);
      const last = h.track(player.play('c.wav'));
      await flush();
      assert.equal(child.input, 'a.wav\nstop\n', `${platform}: ${label}: stopped を待つ間は、パスも、2 つ目の stop も書かない`);
      await reply(child, 'stopped');
      assert.deepEqual([child.input, last.settled], ['a.wav\nstop\nc.wav\n', false], `${platform}: ${label}: stopped が届いたら、最後の WAV だけを書く`);
      await reply(child, 'started', 'played');
      assert.deepEqual(await last.promise, PLAYED, `${platform}: ${label}`);
      player.close();
    }
  }
});

test('Windows と Mac: stop に 1 秒答えなければ、固まったものとして強制終了する（SIGKILL）。このあとも鳴らさない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);
    const playing = h.track(player.play('a.wav'));
    await reply(child, 'started');
    player.stop();
    t.mock.timers.tick(999);
    await flush();
    assert.deepEqual([child.kills, playing.settled, player.usable], [[], false, true], `${platform}: 1 秒たつまでは待つ`);
    t.mock.timers.tick(1);
    assert.deepEqual([child.kills, player.usable], [['SIGKILL'], false], `${platform}: 1 秒で強制終了する`);
    assert.deepEqual(await playing.promise, CUT_SHORT, platform);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, `${platform}: このあとも鳴らさない`);
    assert.equal(child.input, 'a.wav\nstop\n', `${platform}: 強制終了したあとは WAV を渡さない`);
  }
});

test('Windows と Mac: stopped が 1 秒のうちに届いたら、そのあと何秒たっても強制終了しない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform, { onFile: () => osascript.HOLD, onStop: osascript.STOPPED });
    const playing = player.play('a.wav');
    await flush();
    player.stop();
    assert.deepEqual(await playing, CUT_SHORT, platform);
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual([child.kills, player.usable], [[], true], platform);
    player.close();
  }
});

test('Windows と Mac: ready が上限（Windows は 15 秒、Mac は 5 秒）までに届かなければ強制終了し（SIGKILL）、鳴らそうとしていた WAV は started: false。このあとも鳴らさない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform, { ready: false });
    const playing = h.track(player.play('a.wav'));
    t.mock.timers.tick(PLATFORMS[platform].readyTimeoutMs - 1);
    await flush();
    assert.deepEqual([child.kills, playing.settled, player.usable], [[], false, true], `${platform}: 上限までは待つ`);
    t.mock.timers.tick(1);
    assert.deepEqual([child.kills, player.usable], [['SIGKILL'], false], `${platform}: 上限で強制終了する`);
    assert.deepEqual(await playing.promise, NOT_PLAYED, `${platform}: 鳴らし始めていない`);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, `${platform}: このあとも鳴らさない`);
    assert.equal(child.input, '', `${platform}: WAV は 1 つも渡していない`);
  }
});

test('Windows と Mac: ready が届いたら、上限を過ぎても強制終了しない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual([child.kills, player.usable], [[], true], platform);
    player.close();
  }
});

test('Windows と Mac: 返事（ready か stopped）を待っている間にプロセスが終わったら、待つのをやめる（上限を過ぎても、終わったプロセスを止めようとしない）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [待っている返事, ready を書くか, 待ち始めるまでにすること]
  const cases = [
    ['ready', false, () => {}],
    ['stopped', true, (player) => player.stop()],
  ];
  for (const platform of BOTH) {
    for (const [label, ready, before] of cases) {
      const { player, child } = await createOn(platform, { ready });
      const playing = player.play('a.wav');
      before(player);
      child.finish(1);
      assert.deepEqual(await playing, NOT_PLAYED, `${platform}: ${label}`);
      t.mock.timers.tick(60 * 1000);
      assert.deepEqual(child.kills, [], `${platform}: ${label}`);
    }
  }
});

test('Windows と Mac: close() は標準入力を閉じ、プロセスが自分で終わるのに任せる（強制終了しない）。このあとは鳴らさない。鳴らしていないときに started や stopped が届いても困らない', async () => {
  for (const platform of BOTH) {
    const { player, child } = await createOn(platform);
    await reply(child, 'started', 'stopped');
    assert.equal(player.usable, true, `${platform}: close() の前`);
    const ended = once(child, 'input-end');
    player.close();
    assert.equal(player.usable, false, `${platform}: close() したら、終わるのを待たずに、もう鳴らせない`);
    await ended;
    assert.deepEqual(await player.play('c.wav'), NOT_PLAYED, platform);
    await endsByItself(child, platform);
    player.stop();
    assert.deepEqual([child.input, child.kills], ['', []], `${platform}: close() のあとは、WAV も stop も書かない`);
  }
});

test('Windows と Mac: 鳴らしている途中や、stop の返事を待っている間や、ready の前に close() したら、プロセスが終わったときに play() が終わる', async () => {
  // [説明, close() の前にすること, play() の結果]
  const cases = [
    ['鳴らしている途中', () => {}, CUT_SHORT],
    ['stop の返事を待っている間', (player) => player.stop(), CUT_SHORT],
  ];
  for (const platform of BOTH) {
    for (const [label, before, expected] of cases) {
      const { player, child } = await createOn(platform, { onFile: () => osascript.HOLD });
      const playing = h.track(player.play('a.wav'));
      await flush();
      before(player);
      player.close();
      assert.equal(playing.settled, false, `${platform}: ${label}: プロセスが終わるのを待つ`);
      assert.deepEqual(await playing.promise, expected, `${platform}: ${label}`);
      assert.deepEqual([child.exitCode, child.kills], [0, []], `${platform}: ${label}: 自分で終わった`);
    }
    // ready の前
    fake.onSpawn = (child) => osascript.runOsascript(child);
    const player = createWavPlayer(platform);
    const playing = player.play('a.wav');
    player.close();
    assert.deepEqual(await playing, NOT_PLAYED, `${platform}: ready の前`);
    assert.equal(fake.spawned.at(-1).input, '', `${platform}: ready の前に閉じたら、WAV は渡さない`);
  }
});

// ---- m4a を鳴らせるか ----

/**
 * canPlayM4a()（h.track() したもの）の答えが、もう届いているかを確かめる。答えを await で待つと、届かない間違いがあるときに、テストが失敗せずに
 * 待ち続けるため、待たずに見る
 */
async function assertAnswered(asked, expected, label) {
  await flush();
  assert.deepEqual([asked.settled, asked.value], [true, expected], label);
}

test('Windows: canPlayM4a() は、標準入力に m4a と書いて聞き、m4a yes なら true、m4a no なら false。答えが届いたら、上限を過ぎても何も起きず、続けて鳴らせる', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [再生のプロセスの答え, canPlayM4a() の結果]
  const cases = [
    [osascript.M4A_YES, true],
    [osascript.M4A_NO, false],
  ];
  for (const [onM4a, expected] of cases) {
    const { player, child } = await createOn('win32', { ready: false });
    const asked = h.track(player.canPlayM4a());
    assert.equal(child.input, 'm4a\n', `${expected}: ready の前でも、すぐに書く`);
    await reply(child, 'ready');
    assert.equal(asked.settled, false, `${expected}: ready は、答えではない`);
    onM4a(child);
    await assertAnswered(asked, expected, `${expected}: 答えが届いた`);
    t.mock.timers.tick(60 * 1000);
    assert.deepEqual([child.kills, player.usable], [[], true], `${expected}: 強制終了しない`);
    const playing = player.play('a.wav');
    await reply(child, 'started', 'played');
    assert.deepEqual(await playing, PLAYED, `${expected}: 続けて鳴らせる`);
    assert.equal(child.input, 'm4a\na.wav\n', `${expected}: 聞くのは 1 回だけ`);
    player.close();
  }
});

test('Windows: canPlayM4a() は、ready から 5 秒（ready のあとに聞いたときは、聞いたときから 5 秒）たっても答えがなければ、固まったものとして強制終了し（SIGKILL）、終わるのを待たずに false。そのあとに届いた m4a yes は無視し、鳴らそうとしていた音声は started: false。このあとも鳴らさない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [説明, ready を先に書くか, 聞いてから、5 秒を数え始めるまでにすること]
  const cases = [
    ['ready の前に聞いた', false, async (child, asked) => {
      t.mock.timers.tick(10 * 1000);
      await flush();
      assert.equal(asked.settled, false, 'ready を待つ時間は、数えない');
      await reply(child, 'ready');
    }],
    ['ready のあとに聞いた', true, async () => {}],
  ];
  for (const [label, ready, untilCounting] of cases) {
    const { player, child } = await createOn('win32', { ready });
    // 本物と同じく、強制終了しても、終わったこと（close）は、すぐには届かない
    child.kill = (signal) => child.kills.push(signal);
    const asked = h.track(player.canPlayM4a());
    const playing = h.track(player.play('a.wav'));
    await untilCounting(child, asked);
    t.mock.timers.tick(4999);
    await flush();
    assert.deepEqual([asked.settled, child.kills, player.usable], [false, [], true], `${label}: 5 秒たつまでは待つ`);
    t.mock.timers.tick(1);
    await assertAnswered(asked, false, `${label}: 5 秒で false`);
    assert.deepEqual([child.kills, player.usable], [['SIGKILL'], false], `${label}: 5 秒で強制終了し、終わるのを待たずに、もう使わない`);
    await reply(child, 'm4a yes');
    assert.equal(playing.settled, false, `${label}: 遅れて届いた答えを、鳴らそうとしていた音声への返事と取り違えない`);
    assert.deepEqual(await player.play('b.wav'), NOT_PLAYED, `${label}: このあとも鳴らさない`);
    child.finish(null, 'SIGKILL');
    assert.deepEqual(await playing.promise, NOT_PLAYED, `${label}: 鳴らそうとしていた音声は、鳴らなかった`);
    assert.equal(child.input, 'm4a\na.wav\n', `${label}: 強制終了したあとは、何も渡さない`);
  }
});

test('Windows: canPlayM4a() の答えが届く前にプロセスが終わったら（起動できないときも）、5 秒を待たずに false', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [説明, ready を書くか, 終わり方]
  const cases = [
    ['起動できない', false, (child) => child.emit('error', new Error('ENOENT: injected by test'))],
    ['ready の前に終わる', false, (child) => child.finish(1)],
    ['ready のあとに終わる', true, (child) => child.finish(1)],
  ];
  for (const [label, ready, end] of cases) {
    const { player, child } = await createOn('win32', { ready });
    const asked = h.track(player.canPlayM4a());
    end(child);
    await assertAnswered(asked, false, label);
    assert.deepEqual([child.kills, player.usable], [[], false], label);
  }
});

test('Windows: プロセスが終わったあとに canPlayM4a() を呼んだら、ready の前に終わっていても、あとに終わっていても、聞かずに、すぐ false', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // [説明, ready を書くか]
  const cases = [
    ['ready の前に終わった', false],
    ['ready のあとに終わった', true],
  ];
  for (const [label, ready] of cases) {
    const { player, child } = await createOn('win32', { ready });
    child.finish(1);
    await flush();
    assert.equal(player.usable, false, `${label}: 終わったことが届いている`);
    await assertAnswered(h.track(player.canPlayM4a()), false, label);
    assert.equal(child.input, '', `${label}: 聞かない`);
  }
});

test('Mac: canPlayM4a() は、再生のプロセスに聞かずに true', async () => {
  const { player, child } = await createOn('darwin', { ready: false });
  await assertAnswered(h.track(player.canPlayM4a()), true);
  assert.equal(child.input, '');
  child.finish(0);
});

// ---- Windows の再生のスクリプト ----

/** PowerShell に -EncodedCommand で渡した再生のスクリプト */
const decodeScript = (child) => Buffer.from(child.args[child.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

test('Windows: Windows PowerShell 5.1 を窓を出さずに起動し、再生のスクリプトを -EncodedCommand で渡す', async () => {
  const { player, child } = await createOn('win32');
  assert.deepEqual(child.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(child.args.length, 4);
  assert.deepEqual(child.options, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  player.close();
});

/** 再生のスクリプトの、from から to の前まで（どちらも、なければ失敗にする） */
function partOf(script, from, to) {
  const [start, end] = [script.indexOf(from), script.indexOf(to)];
  assert.ok(start >= 0 && end > start, `${from} のあとに ${to} がある`);
  return script.slice(start, end);
}

test('withoutComments(): # で始まる行（字下げしたものも）と、空の行だけを除く。文字列の中の # と、行の途中の # は残す', () => {
  // [行, 残るか]
  const lines = [
    ['# 行の頭のコメント', false],
    ['    # 字下げしたコメント', false],
    ['#', false],
    ['', false],
    ['   ', false],
    ["$a = '# 文字列の頭'", true],
    ["'#1'", true],
    ['  "a # b"', true],
    ['Start-Wake # 行の途中のコメント', true],
  ];
  const kept = lines.filter(([, remains]) => remains).map(([line]) => line);
  assert.equal(withoutComments(lines.map(([line]) => line).join('\n')), kept.join('\n'));
});

test('Windows の再生のスクリプト: PowerShell に渡すのは、コメントの行と空の行を除いたもので、ほかの行は、書いたまま同じ順に並ぶ。コマンド行の上限（32,767 文字）に収まる', async () => {
  const { player, child } = await createOn('win32');
  player.close();
  const written = PLAY_SCRIPT.split('\n');
  const sent = decodeScript(child).split('\n');
  const isDropped = (line) => line.trim() === '' || line.trim().startsWith('#');
  assert.deepEqual(sent, written.filter((line) => !isDropped(line)));
  assert.ok(written.some((line) => line.trim().startsWith('#')), 'ファイルに書いてあるスクリプトには、コメントがある');
  // 行をまたぐ文字列があると、中の # で始まる行と空の行まで消える。どの行でも、引用符が閉じていることを確かめる
  for (const quote of ["'", '"']) assert.deepEqual(sent.filter((line) => line.split(quote).length % 2 === 0), [], `${quote} が、その行の中で閉じている`);
  assert.ok([child.command, ...child.args].join(' ').length < 32767);
});

test('Windows の再生のスクリプト: 標準入力を UTF-8 で先読みし、WAV か m4a かを中身で見分け、WAV は waveOut、m4a は WinRT の MediaPlayer で鳴らす。使わないと決めたものは使わない', async () => {
  const { player, child } = await createOn('win32');
  player.close();
  const script = decodeScript(child);
  // [スクリプトに入っているはずのもの, 説明]
  const expectations = [
    ['[System.Text.UTF8Encoding]::new($false)', '標準入力を UTF-8 で読む（日本語のパスが化けないように）'],
    ["return $read.IsCompleted -and ($null -eq $read.Result -or $read.Result -eq 'stop')", 'stop と、標準入力が閉じたことを、待たずに見る'],
    ["return $bytes.Length -ge 12 -and $ascii.GetString($bytes, 4, 4) -eq 'ftyp'", 'm4a は、中身（4 バイト目からの ftyp）で見分ける'],
    ["$ascii.GetString($bytes, 0, 4) -ne 'RIFF'", 'WAV の形（先頭の RIFF）を確かめる'],
    ["$ascii.GetString($bytes, 8, 4) -ne 'WAVE'", 'WAV の形（WAVE）を確かめる'],
    ['$doneFlag = 1', '鳴り終わりの印は WHDR_DONE（1）'],
    ['$wakeAfterMs = 5000', '5 秒以上音を出していなければ、先に起こす'],
    ['$startLimitMs = 5000', 'm4a が 5 秒たっても鳴り始めなければ、鳴らせなかったことにする'],
    ["[Delegate]::CreateDelegate([Action], $waker, 'PlaySync')", '起こすための無音は、鳴り終わるまで戻らない PlaySync() で鳴らす'],
    ['[System.Threading.Tasks.Task]::Run($wake)', '無音は別のスレッドで鳴らす（その間も stop を見る）'],
  ];
  for (const [fragment, label] of expectations) {
    assert.ok(script.includes(fragment), label);
  }
  // 使わないと決めたもの（wav-player.js の PLAY_SCRIPT の上の説明）。System.Windows.Media は WPF の MediaPlayer
  for (const unused of ['Add-Type', '[Console]::In.', '$waker.Play()', 'System.Windows.Media', '[Environment]::Exit']) {
    assert.equal(script.includes(unused), false, `${unused} は使わない`);
  }
});

test('Windows の再生のスクリプト: 鳴らす手順と、m4a を鳴らせるかを調べる手順と、行を読むループが、決まりどおりの順に並んでいる（played と stopped を書くのは、それぞれ 1 か所だけ）', async () => {
  const { player, child } = await createOn('win32');
  player.close();
  const script = decodeScript(child);
  const loopAt = '\n$read = $reader.ReadLineAsync()';
  // [説明, 手順の入っている所, 手順]
  const cases = [
    ['MediaPlayer を作る', partOf(script, 'function New-M4aPlayer', 'function Test-M4aPlayable'), [
      '[Windows.Media.Playback.MediaPlayer, Windows.Media, ContentType = WindowsRuntime]::new()',
      '.AutoPlay = $false',
      '.CommandManager.IsEnabled = $false', // 音量の表示や再生キーに、この音を出さない
    ]],
    ['m4a を鳴らせるかを調べる', partOf(script, 'function Test-M4aPlayable', 'function Test-M4a('), [
      'try {',
      "Import-Native 'mfplat.dll'",
      '::MFStartup(0x20070, 1) -ne 0) { return $false }', // Media Foundation が失敗を返した
      '$script:player = New-M4aPlayer', // 作れたら、鳴らすのに使い回す
      'return $true',
      '} catch {', // DLL がない、MediaPlayer を作れない
      'return $false',
    ]],
    ['WAV の形式を確かめる', partOf(script, "if ($id -eq 'fmt ') {", "} elseif ($id -eq 'data') {"), [
      'if ($available -lt 16) { throw',
      // PCM（1）でなければ、cbSize が半分しかないもの（17 バイト）と、cbSize の分がそろっていないものを断る（16 バイトの IEEE float は受け入れる）
      'if ([BitConverter]::ToUInt16($bytes, $start) -ne 1 -and',
      '($available -eq 17 -or ($available -ge 18 -and [BitConverter]::ToUInt16($bytes, $start + 16) -gt ($available - 18)))) {',
      'throw [System.IO.InvalidDataException]::new()',
      '$format = [byte[]]::new([Math]::Max(18, $available))', // 足りない分は 0 で埋める（cbSize が 0 になる）
      '[Array]::Copy($bytes, $start, $format, 0, $available)',
    ]],
    ['休んでいるかもしれない装置を起こす', partOf(script, 'function Wait-Awake', 'function Assert-Wave'), [
      '$quiet.ElapsedMilliseconds -gt $wakeAfterMs) { Start-Wake }',
      'while (-not $waking.IsCompleted) {', // 起きるのを待つ間も、stop を見る
      'if (Test-StopRequested) { return $false }',
      'return -not (Test-StopRequested)', // 起きたあとも、鳴らし始める前に stop を見る
    ]],
    ['後始末に失敗したとき', partOf(script, 'function Assert-Cleanup', 'function Invoke-Wave'), [
      'if ($code -ne 0) {',
      'Write-Message "fatal $name $code"', // 理由を書いてから終わる（プロセスが終わらない failed とは、別の行にする）
      'exit 1',
    ]],
    ['WAV を鳴らす', partOf(script, 'function Invoke-Wave', 'function Invoke-M4a'), [
      '$winmm::waveOutOpen(',
      '$winmm::waveOutPrepareHeader(',
      '$winmm::waveOutWrite(',
      "Write-Message 'started'", // 音を渡してから書く
      '-band $doneFlag) -eq 0) {', // 鳴り終わりの印が付くまで、stop を見ながら待つ
      'if (Test-StopRequested) {',
      '$stopped = $true',
      '} finally {', // 止めたときも、失敗したときも、装置を放す
      "Assert-Cleanup 'waveOutReset' ($winmm::waveOutReset($device))", // 1 つでも失敗したら、そこで終わる（Assert-Cleanup）
      "if ($prepared) { Assert-Cleanup 'waveOutUnprepareHeader' ($winmm::waveOutUnprepareHeader($device, $memory, $headerSize)) }",
      "Assert-Cleanup 'waveOutClose' ($winmm::waveOutClose($device))",
      '$marshal::FreeHGlobal($memory)', // 装置を放せたときだけ、WAV のメモリを片付ける
      'return -not $stopped', // 片付けてから、最後まで鳴らしたかを返す
    ]],
    ['m4a を鳴らす', partOf(script, 'function Invoke-M4a', 'function Invoke-Play'), [
      'if ($null -eq $player) { $script:player = New-M4aPlayer }', // 1 つを使い回す
      '::CreateFromUri([System.Uri]::new($file))',
      '$player.Source = $source',
      '$player.Play()',
      '$state = $player.PlaybackSession.PlaybackState',
      "if ($source.State -eq 'Failed' -or ($opening -and $state -eq 'None')) { throw", // 開けない、鳴らせない形式
      'if ($started) {', // 鳴り始める前の Paused を、鳴り終わりと取り違えない
      "if ($state -eq 'Paused') { return $true }", // 鳴り始めたあとで止まったら、鳴り終わり
      "} elseif ($state -eq 'Playing') {",
      '$started = $true',
      "Write-Message 'started'", // 鳴り始めてから書く
      '} elseif ($waited.ElapsedMilliseconds -gt $startLimitMs) {', // 鳴り始めないまま上限を過ぎたら、待つのをやめる
      'throw [System.TimeoutException]::new()',
      'if (Test-StopRequested) { return $false }',
      '} finally {', // 止めたときも、失敗したときも、音を止めてファイルを放す
      '$player.Pause()',
      '$player.Source = $null',
      '$source.Dispose()',
      'if ($started) { $quiet.Restart() }', // 音を出したときだけ、装置が休むまでの時間を数え直す
    ]],
    ['音声を 1 つ鳴らす', partOf(script, 'function Invoke-Play', loopAt), [
      '$bytes = [System.IO.File]::ReadAllBytes($file)',
      '$wav = if (Test-M4a $bytes) { $null } else { Read-Wav $bytes }', // 読み込んで、どちらかを見分ける
      'if (-not (Wait-Awake)) { return }', // WAV も m4a も、先に装置を起こす。止められたら、started を書かない
      '$finished = if ($null -eq $wav) { Invoke-M4a $file } else { Invoke-Wave $wav }',
      "if ($finished) { Write-Message 'played' }", // 最後まで鳴らしたときだけ書く
      '} catch {',
      "'failed {0} 0x{1:X8}'",
    ]],
    ['行を読むループ', script.slice(script.indexOf(loopAt)), [
      '$read = $reader.ReadLineAsync()',
      'Start-Wake', // 起動したときも、先に装置を起こす
      "Write-Message 'ready'",
      'while ($null -ne ($line = $read.Result)) {', // 標準入力が閉じたら終わる
      '$read = $reader.ReadLineAsync()', // 鳴らす前に、次の行を頼んでおく
      "if ($line -eq 'stop') {",
      "Write-Message 'stopped'",
      "} elseif ($line -eq 'm4a') {", // 聞かれたときだけ、m4a を鳴らせるかを調べる
      "Write-Message $(if (Test-M4aPlayable) { 'm4a yes' } else { 'm4a no' })",
      "} elseif ($line -ne '') {",
      'Invoke-Play $line',
    ]],
  ];
  for (const [label, part, steps] of cases) {
    const positions = positionsInOrder(part, steps);
    assert.deepEqual(steps.filter((_, index) => positions[index] < 0), [], `${label}: 手順がこの順に並んでいる`);
  }
  for (const fragment of ["'played'", "'stopped'", '[Windows.Media.Playback.MediaPlayer,']) assert.equal(script.split(fragment).length - 1, 1, `${fragment} は 1 か所だけ`);
});
// ---- Mac の再生のスクリプト ----

/** JavaScript for Automation の nil（isNil() が true） */
const NIL = { isNil: () => true };
/** 読み込めなかった理由が分かるときの NSError（ドメインと、4 文字 'wht?' を 1 つの数にしたコード） */
const WHT_ERROR = { isNil: () => false, domain: { js: 'NSOSStatusErrorDomain' }, code: Buffer.from('wht?', 'latin1').readUInt32BE(0) };

/** 偽の NSData（NSMutableData も同じ）。length は、本物と同じく文字列で返す */
function nsData(bytes) {
  const data = {
    bytes,
    get length() {
      return String(data.bytes.length);
    },
    get mutableBytes() {
      return data.bytes;
    },
    appendData: (more) => {
      data.bytes = Buffer.concat([data.bytes, more.bytes]);
    },
  };
  return data;
}

/** 偽の NSString: UTF-8 として読めなければ（文字の途中で切れているとき）nil */
function nsString(data) {
  try {
    return { isNil: () => false, js: new TextDecoder('utf-8', { fatal: true }).decode(data.bytes) };
  } catch {
    return NIL;
  }
}

/**
 * 偽の AVAudioPlayer。引数のないメソッド（prepareToPlay、play、stop）は、本物と同じく、プロパティを読むと呼ばれる。
 * sound は { loads（読み込めるか）, prepareToPlay と play（呼んだ結果）, ticks（鳴り終わるまでに delay() を呼ぶ回数） }。
 * 鳴らしたことと止めたことを、world.calls に書き留める
 */
function audioPlayer(world, name, { loads = true, prepareToPlay = true, play = true, ticks = 3 } = {}) {
  let endsAt = 0;
  const player = {
    isNil: () => !loads,
    volume: 1,
    prepareToPlay,
    get play() {
      world.calls.push(['play', name, player.volume]);
      endsAt = world.now + ticks;
      return play;
    },
    get playing() {
      return world.now < endsAt;
    },
    get stop() {
      world.calls.push(['stop', name]);
      endsAt = 0;
      return undefined;
    },
  };
  return player;
}

/**
 * Mac の再生のスクリプトを node:vm で読み込み、偽の JavaScript for Automation の上で、標準入力が閉じて run() が終わるまで動かす。
 * 時刻は、delay() を呼んだ回数で数える。行が来るまで待つ availableData は、次に届く時刻まで進める
 *   input    標準入力に届くもの: [届く時刻, 文字列か Buffer]（届く順）
 *   closeAt  標準入力が閉じる時刻（初期値は、全部鳴らし終えてから）
 *   sounds   WAV のパスごとの、鳴り方（audioPlayer() の sound と、読み込めなかった理由の error）
 *   warm     温める無音の鳴り方
 * 返すもの: lines（書いた行）, readyAt（ready を書いた時刻）, calls（鳴らしたことと止めたこと）, polls（poll() の引数）,
 *   bound（bindFunction() の引数）, silence（温める無音の WAV）
 */
function runMacScript(script, { input = [], closeAt = Infinity, sounds = {}, warm = {} } = {}) {
  const world = { now: 0, calls: [], polls: [], bound: [], silence: null, readyAt: null };
  const arrivals = [...input, [closeAt, '']].map(([at, content]) => ({ at, bytes: Buffer.from(content) }));
  let output = '';
  // $()（NSError の受け取り口）は空の nil、$(文字列) は NSString
  const $ = (text) => h.lookup({ undefined: { ...NIL } }, String(text), { js: text, dataUsingEncoding: () => nsData(Buffer.from(String(text))) });
  Object.assign($, {
    NSFileHandle: {
      fileHandleWithStandardInput: {
        get availableData() {
          const { at, bytes } = arrivals.shift();
          world.now = Math.max(world.now, at);
          return nsData(bytes);
        },
      },
      fileHandleWithStandardOutput: {
        writeData: ({ bytes }) => {
          output += bytes;
          world.readyAt ??= world.now;
        },
      },
    },
    NSMutableData: {
      get data() {
        return nsData(Buffer.alloc(0));
      },
      dataWithData: ({ bytes }) => nsData(Buffer.from(bytes)),
    },
    NSData: { alloc: { initWithBase64EncodedStringOptions: ({ js }) => nsData(Buffer.from(js, 'base64')) } },
    NSString: { alloc: { initWithDataEncoding: nsString } },
    NSURL: { fileURLWithPath: (file) => ({ file }) },
    AVAudioPlayer: {
      alloc: {
        initWithContentsOfURLError: ({ file }, error) => {
          Object.assign(error, sounds[file]?.error);
          return audioPlayer(world, file, sounds[file]);
        },
        initWithDataError: ({ bytes }) => {
          world.silence = bytes;
          return audioPlayer(world, '無音', warm);
        },
      },
    },
    poll: (fds, count, timeout) => {
      world.polls.push([fds.toString('hex'), count, timeout]);
      return Number(arrivals[0].at <= world.now);
    },
  });
  const context = vm.createContext({
    ObjC: { import: () => {}, bindFunction: (...args) => world.bound.push(JSON.stringify(args)) },
    $,
    delay: () => {
      world.now += 1;
    },
  });
  vm.runInContext(script, context);
  vm.runInContext('run()', context, { timeout: 5000 });
  return { ...world, lines: output.split('\n').slice(0, -1) };
}

/** osascript に渡した再生のスクリプト */
async function macScript() {
  const { player, child } = await createOn('darwin');
  player.close();
  return child.args[child.args.indexOf('-e') + 1];
}

test('Mac: osascript を -l JavaScript -e で起動し、再生のスクリプトを 1 つの引数で渡す', async () => {
  const { player, child } = await createOn('darwin');
  assert.deepEqual(child.args.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.equal(child.args.length, 4);
  assert.deepEqual(child.options, { stdio: ['pipe', 'pipe', 'ignore'] });
  // [スクリプトに入っているはずのもの, 説明]（偽の JavaScript for Automation の上で動かしても分からないもの）
  const expectations = [
    ["ObjC.import('AVFoundation')", 'AVFoundation を使う'],
    ['$.NSFileHandle.fileHandleWithStandardOutput', '標準出力には NSFileHandle で書く（console.log は標準エラーに出る）'],
    ['$.NSUTF8StringEncoding', '標準入力と標準出力は UTF-8'],
  ];
  for (const [fragment, label] of expectations) {
    assert.ok(child.args[3].includes(fragment), label);
  }
  player.close();
});

test('Mac の再生のスクリプト: 音量 0 の無音で温め、鳴り終わるのを待ってから ready と書く。無音を作れない、鳴らせないときは、待たずに ready と書く', async () => {
  const script = await macScript();
  // [説明, 無音の鳴り方, 鳴らしたこと, ready を書く時刻]
  const cases = [
    ['鳴らせる', { ticks: 4 }, [['play', '無音', 0]], 4],
    ['play が false', { ticks: 4, play: false }, [['play', '無音', 0]], 0],
    ['作れない', { loads: false }, [], 0],
  ];
  for (const [label, warm, calls, readyAt] of cases) {
    const run = runMacScript(script, { warm });
    assert.deepEqual([run.lines, run.calls, run.readyAt], [['ready'], calls, readyAt], label);
  }
  const { silence } = runMacScript(script);
  assert.deepEqual(
    [silence.toString('latin1', 0, 4), silence.toString('latin1', 8, 12), silence.readUInt32LE(4), silence.readUInt32LE(40)],
    ['RIFF', 'WAVE', silence.length - 8, silence.length - 44],
    '温めるのに使うのは、大きさの合った WAV',
  );
  assert.ok(silence.subarray(44).every((byte) => byte === 0), '音の中身は全部 0');
});

test('Mac の再生のスクリプト: 読み込めたら started、鳴らし終えたら played と書く。鳴らし始める前の失敗（読み込めない、prepareToPlay か play が false）では、started を書かずに failed （理由） だけを書き、次の行を待つ', async () => {
  const script = await macScript();
  // [説明, 1 つ目の WAV の鳴り方, 1 つ目の WAV に書く行]
  const cases = [
    ['鳴らせて、鳴り終わる', {}, ['started', 'played']],
    ['読み込めない（理由が分からない）', { loads: false }, ['failed unknown error']],
    ['読み込めない（理由が分かる）', { loads: false, error: WHT_ERROR }, [osascript.FAILED_LINE]],
    ['読み込めない（理由のコードが、4 文字に直せない）', { loads: false, error: { ...WHT_ERROR, code: 260 } }, ['failed NSOSStatusErrorDomain 260']],
    ['読み込めたが、prepareToPlay が false', { prepareToPlay: false }, ['failed play() returned false']],
    ['prepareToPlay は true だが、play が false', { play: false }, ['failed play() returned false']],
  ];
  for (const [label, sound, expected] of cases) {
    const { lines } = runMacScript(script, { input: [[0, 'a.wav\n'], [50, 'b.wav\n']], sounds: { 'a.wav': sound } });
    assert.deepEqual(lines, ['ready', ...expected, 'started', 'played'], label);
  }
  assert.equal(script.includes('fatal'), false, 'fatal は書かない（書くのは Windows のスクリプトだけ）');
});

test('Mac の再生のスクリプト: stop 1 つに、いつも stopped を 1 つ返す。鳴っている間の stop では音を止め、そのあとの WAV も鳴らす。標準入力が閉じたら、音を止めて、何も書かずに終わる', async () => {
  const script = await macScript();
  const LONG = { 'a.wav': { ticks: 100 } };
  const PLAY_A = ['play', 'a.wav', 1];
  const PLAY_B = ['play', 'b.wav', 1];
  // [説明, 標準入力と音（runMacScript() に渡すもの）, ready のあとに書く行, 温めたあとに鳴らしたことと止めたこと]
  const cases = [
    [
      '鳴っている間の stop と、次の WAV',
      { input: [[0, 'a.wav\n'], [20, 'stop\n'], [30, 'b.wav\n']], sounds: LONG },
      ['started', 'stopped', 'started', 'played'],
      [PLAY_A, ['stop', 'a.wav'], PLAY_B],
    ],
    ['鳴らし終えたあとの stop（すれ違い）', { input: [[0, 'a.wav\n'], [50, 'stop\n']] }, ['started', 'played', 'stopped'], [PLAY_A]],
    ['鳴らし始める前に届いた stop', { input: [[0, 'a.wav\nstop\n']] }, ['stopped'], []],
    ['読み込めない WAV と stop', { input: [[0, 'a.wav\nstop\n']], sounds: { 'a.wav': { loads: false } } }, ['failed unknown error', 'stopped'], []],
    ['鳴らしていないときの stop', { input: [[0, 'stop\n'], [10, 'stop\n']] }, ['stopped', 'stopped'], []],
    ['鳴っている間に、まとめて届いた 2 つの stop', { input: [[0, 'a.wav\n'], [20, 'stop\nstop\n']], sounds: LONG }, ['started', 'stopped', 'stopped'], [PLAY_A, ['stop', 'a.wav']]],
    ['鳴っている間に閉じた', { input: [[0, 'a.wav\n']], closeAt: 20, sounds: LONG }, ['started'], [PLAY_A, ['stop', 'a.wav']]],
    ['鳴らしていないときに閉じた', { input: [[0, 'a.wav\n']] }, ['started', 'played'], [PLAY_A]],
  ];
  for (const [label, settings, lines, calls] of cases) {
    const run = runMacScript(script, settings);
    assert.deepEqual(run.lines, ['ready', ...lines], label);
    assert.deepEqual(run.calls.slice(1), calls, label);
  }
});

test('Mac の再生のスクリプト: 鳴らしている間は、標準入力に読むものがあるかを、poll(2) で待たずに確かめる', async () => {
  const { polls, bound } = runMacScript(await macScript(), { input: [[0, 'a.wav\n']] });
  assert.deepEqual(bound, [JSON.stringify(['poll', ['int', ['pointer', 'unsigned int', 'int']]])]);
  // struct pollfd: fd（標準入力の 0）、events（POLLIN の 1）、revents。待つ時間は 0 ミリ秒
  assert.deepEqual([...new Set(polls.map(String))], ['0000000001000000,1,0']);
});

test('Mac の再生のスクリプト: 標準入力は、文字の途中で区切られて届いても、UTF-8 として読む。行の終わりの CR と、空の行は読み飛ばす', async () => {
  const script = await macScript();
  const bytes = Buffer.from('データ/一.wav\r\n\n二.wav\n');
  // 1 バイトずつ届く（どの文字も、途中で区切られる）
  const { calls, lines } = runMacScript(script, { input: [...bytes].map((byte, at) => [at * 10, Buffer.from([byte])]) });
  assert.deepEqual(calls.slice(1), [['play', 'データ/一.wav', 1], ['play', '二.wav', 1]]);
  assert.deepEqual(lines, ['ready', 'started', 'played', 'started', 'played']);
});
