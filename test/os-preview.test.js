/**
 * 声を選ぶ画面の OS の声の試し聞き（scripts/voices/os-preview.js）のテスト: 先に WAV に書く、受け取った再生のプロセスで鳴らす、
 * すぐ鳴らせるか、書き終える前に止めたとき、片付け、前に落ちた係が残したフォルダ
 *   node --test test/*.test.js
 *
 * 声も音も出さない。
 * - OS の声（render() を持つもの）は、このテストの偽物にする。書くのを頼まれたら、テストが write()（WAV を書いて true）か fail()（false）を
 *   呼ぶまで待つ
 * - 再生のプロセスは、OsPreviewAudio に渡す takePlayer()（係では lib/spare-players.js の take()）が、このテストの偽物を渡す。
 *   鳴らし方は、テストが playAs に入れた関数で決める
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { SpeakOutcome } = require('../scripts/voices/engine-voice');
const { OsPreviewAudio } = require('../scripts/voices/os-preview');

/** 鳴らし方: 最後まで鳴らす */
const PLAYED = () => Promise.resolve({ played: true, started: true });
/** 鳴らし方: 鳴らし始めてから、止められるまで鳴らし続ける（止められたら played は false） */
const UNTIL_STOPPED = (player) => new Promise((resolve) => {
  player.onStop = () => resolve({ played: false, started: true });
});

/** 偽の再生のプロセス（渡した順）。テストごとに空にする */
const players = [];
/** 次に作る偽の再生のプロセスの play() の鳴らし方（(player, file) => Promise<{ played, started }>） */
let playAs = PLAYED;
/** 偽の takePlayer() が再生のプロセスを渡すか。false なら null を渡す（再生のプロセスがない OS） */
let playerAvailable = true;

function fakePlayer() {
  const player = { files: [], stopped: false, closed: false, onStop: () => {} };
  player.play = (file) => {
    player.files.push(file);
    return playAs(player, file);
  };
  player.stop = () => {
    player.stopped = true;
    player.onStop();
  };
  player.close = () => {
    player.closed = true;
  };
  players.push(player);
  return player;
}
/** OsPreviewAudio に渡す takePlayer() */
const takePlayer = () => h.lookup({ true: fakePlayer }, String(playerAvailable), () => null)();

/** 試し聞きの文 */
const textOf = (name) => `こんにちは、${name}です。`;

/**
 * 試し聞きの用意をする。返すもの:
 *   parentDir, dir（この係のフォルダ）, audio（OsPreviewAudio）
 *   renders  書くのを頼まれたもの（頼まれた順）: { name, text, file, signal, write()（WAV を書いて true で終える）, fail()（false で終える） }
 *   renderOf(name)  その声の、書くのを頼まれたもの
 *   makeVoice  OsPreviewAudio に渡した、声を作る関数（throws に入れた名前の声は、render() が例外を投げる）
 */
function setUp(t, { throws = [] } = {}) {
  players.length = 0;
  playAs = PLAYED;
  playerAvailable = true;
  const parentDir = path.join(h.makeWorkDir(t), 'audio');
  const renders = [];
  const throwing = new Set(throws);
  const makeVoice = (name) => ({
    render: (text, file, signal) => {
      h.lookup({ true: () => { throw new Error('render: injected by test'); } }, String(throwing.has(name)), () => {})();
      return new Promise((resolve) => {
        renders.push({
          name,
          text,
          file,
          signal,
          write: () => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, `WAV:${name}`);
            resolve(true);
          },
          fail: () => resolve(false),
        });
      });
    },
  });
  const audio = new OsPreviewAudio({ parentDir, makeVoice, takePlayer });
  return { parentDir, dir: path.join(parentDir, `preview-${process.pid}`), audio, renders, renderOf: (name) => renders.find((render) => render.name === name) };
}

/** 頼まれた順に、書くのを頼まれた声の名前 */
const renderedNames = (ctx) => ctx.renders.map((render) => render.name);

test('prepare() は、声ごとの試し聞きを、並んだ順に 2 つずつ、preview-（pid）のフォルダの WAV に書く。再生のプロセスは受け取らない', async (t) => {
  const ctx = setUp(t);
  const items = ['Kyoko', 'Otoya', 'Eddy'].map((name) => ({ name, text: textOf(name) }));
  ctx.audio.prepare(items);
  await h.waitFor(() => ctx.renders.length === 2, 5000, '2 つ書き始める');
  assert.deepEqual(renderedNames(ctx), ['Kyoko', 'Otoya'], '同時に書くのは 2 つまで');
  assert.deepEqual(
    ctx.renders.map(({ text, file }) => [text, file]),
    [
      [textOf('Kyoko'), path.join(ctx.dir, '0.wav')],
      [textOf('Otoya'), path.join(ctx.dir, '1.wav')],
    ],
  );
  assert.equal(ctx.renders[0].signal.aborted, false);
  assert.equal(players.length, 0, '再生のプロセスは、鳴らすときに受け取る');
  ctx.renders[0].write();
  await h.waitFor(() => ctx.renders.length === 3, 5000, '1 つ書き終えたら、次を書き始める');
  assert.equal(ctx.renderOf('Eddy').file, path.join(ctx.dir, '2.wav'));
  // 同じ声をもう一度並べても、書き直さない
  ctx.audio.prepare(items);
  await h.sleep(20);
  assert.equal(ctx.renders.length, 3);
  ctx.renderOf('Otoya').write();
  ctx.renderOf('Eddy').write();
  await ctx.audio.close();
});

test('voice() の speak() は、書いておいた WAV を、そのとき受け取った再生のプロセスで鳴らして FINISHED し、使ったプロセスは閉じる。canPlayAtOnce() は、書き終えたら true', async (t) => {
  const ctx = setUp(t);
  ctx.audio.prepare([{ name: 'Kyoko', text: textOf('Kyoko') }]);
  await h.waitFor(() => ctx.renders.length === 1, 5000, '書き始める');
  const voice = ctx.audio.voice('Kyoko', textOf('Kyoko'));
  assert.equal(await voice.canPlayAtOnce(textOf('Kyoko')), false, '書き終える前は、すぐには鳴らせない');
  ctx.renders[0].write();
  assert.equal(voice.started, false, '鳴らす前');
  assert.equal(await voice.speak(), SpeakOutcome.FINISHED);
  assert.equal(voice.started, true);
  assert.equal(await voice.canPlayAtOnce(textOf('Kyoko')), true, '書き終えたら、すぐに鳴らせる');
  assert.equal(await ctx.audio.voice('Kyoko', textOf('Kyoko')).canPlayAtOnce(textOf('Kyoko')), true, '同じ声の、あとで作った声も');
  const [player] = players;
  assert.deepEqual([players.length, player.files], [1, [path.join(ctx.dir, '0.wav')]], '受け取ったプロセスで鳴らす');
  assert.equal(player.closed, true, '鳴らし終えたら閉じる');
  assert.equal(fs.readFileSync(player.files[0], 'utf8'), 'WAV:Kyoko');
  await ctx.audio.close();
});

test('voice() だけでは、まだ書き始めていない声を書き始めず、speak() で書き始める。speak() の前に止められた声（続けて押して通り過ぎた行）は書かない。書き終えた声は、書き直さずに鳴らす', async (t) => {
  const ctx = setUp(t);
  const passed = ctx.audio.voice('Eddy', textOf('Eddy'));
  const chosen = ctx.audio.voice('Otoya', textOf('Otoya'));
  assert.equal(ctx.renders.length, 0, 'voice() では書き始めない');
  passed.kill();
  assert.equal(await passed.speak(), SpeakOutcome.STOPPED);
  const speaking = chosen.speak();
  assert.deepEqual(renderedNames(ctx), ['Otoya'], 'speak() で書き始める。止めた Eddy は書かない');
  ctx.renderOf('Otoya').write();
  assert.equal(await speaking, SpeakOutcome.FINISHED);
  const again = ctx.audio.voice('Otoya', textOf('Otoya'));
  assert.equal(await again.canPlayAtOnce(), true);
  assert.equal(await again.speak(), SpeakOutcome.FINISHED);
  assert.equal(ctx.renders.length, 1, '書き終えた声は書き直さない');
  await ctx.audio.close();
});

test('speak() は、まだ書き始めていない声なら、並んだ順を待たずにすぐ書き始め、書き終わるのを待ってから鳴らす。prepare() の前でも使える', async (t) => {
  const ctx = setUp(t);
  // prepare() の前
  const first = ctx.audio.voice('Eddy', textOf('Eddy'));
  const speaking = h.track(first.speak());
  await h.waitFor(() => ctx.renders.length === 1, 5000, 'すぐ書き始める');
  ctx.audio.prepare(['Kyoko', 'Eddy', 'Otoya', 'Ayumi'].map((name) => ({ name, text: textOf(name) })));
  await h.waitFor(() => ctx.renders.length === 2, 5000, '並べたものを書き始める');
  await h.sleep(20);
  assert.deepEqual(renderedNames(ctx), ['Eddy', 'Kyoko'], 'Eddy は書き始めているので並べず、同時に書く 2 つに数える');
  // 並んだ順を待たずに書き始める（同時に書く数を超えても）
  const jumped = h.track(ctx.audio.voice('Ayumi', textOf('Ayumi')).speak());
  await h.waitFor(() => ctx.renders.length === 3, 5000, 'Ayumi をすぐ書き始める');
  await h.sleep(20);
  assert.equal(jumped.settled, false, '書き終わるまで鳴らさない');
  ctx.renderOf('Ayumi').write();
  assert.equal(await jumped.promise, SpeakOutcome.FINISHED);
  // Kyoko を書き終えたら、並んだ次の Otoya を書き始める
  ctx.renderOf('Kyoko').write();
  await h.waitFor(() => ctx.renders.length === 4, 5000, 'Otoya を書き始める');
  // Eddy を書き終えても、並んだ Ayumi は、もう書いたので書き直さない
  ctx.renderOf('Eddy').write();
  assert.equal(await speaking.promise, SpeakOutcome.FINISHED);
  await h.sleep(20);
  assert.deepEqual(renderedNames(ctx), ['Eddy', 'Kyoko', 'Ayumi', 'Otoya']);
  ctx.renderOf('Otoya').write();
  await ctx.audio.close();
});

test('speak() は、書けなかったとき（false、例外）と、再生のプロセスがない OS では FAILED_BEFORE_START。鳴らせなかったときは、鳴らし始めていれば FAILED、そうでなければ FAILED_BEFORE_START', async (t) => {
  // [説明, 書き方（render を受け取る）, 鳴らし方, 再生のプロセスがあるか, 結果, 鳴らし始めたか, そのあと canPlayAtOnce()]
  const cases = [
    ['書けなかった', (render) => render.fail(), PLAYED, true, SpeakOutcome.FAILED_BEFORE_START, false, false],
    ['再生のプロセスがない', (render) => render.write(), PLAYED, false, SpeakOutcome.FAILED_BEFORE_START, false, true],
    ['鳴らし始めてから鳴らせなくなった', (render) => render.write(), () => Promise.resolve({ played: false, started: true }), true, SpeakOutcome.FAILED, true, true],
    ['鳴らし始める前に鳴らせなかった', (render) => render.write(), () => Promise.resolve({ played: false, started: false }), true, SpeakOutcome.FAILED_BEFORE_START, false, true],
  ];
  for (const [label, finish, play, available, outcome, started, ready] of cases) {
    const ctx = setUp(t);
    playAs = play;
    playerAvailable = available;
    const voice = ctx.audio.voice('Kyoko', textOf('Kyoko'));
    const speaking = voice.speak();
    await h.waitFor(() => ctx.renders.length === 1, 5000, `${label}: 書き始める`);
    finish(ctx.renders[0]);
    assert.equal(await speaking, outcome, label);
    assert.equal(voice.started, started, `${label}: started`);
    assert.equal(await voice.canPlayAtOnce(), ready, `${label}: 書けなかった声は、すぐには鳴らせない`);
    await ctx.audio.close();
  }
  // render() が例外を投げたときも、書けなかったことにする
  const throwing = setUp(t, { throws: ['Kyoko'] });
  assert.equal(await throwing.audio.voice('Kyoko', textOf('Kyoko')).speak(), SpeakOutcome.FAILED_BEFORE_START, 'render() が例外を投げた');
  assert.equal(players.length, 0, '書けなければ、再生のプロセスを使わない');
  await throwing.audio.close();
});

test('kill() は、書き終わるのを待っている間なら、待つのをやめて STOPPED（再生のプロセスを受け取らない）。鳴っている間なら、再生のプロセスごと止めて STOPPED。kill() のあとの speak() は STOPPED', async (t) => {
  const ctx = setUp(t);
  ctx.audio.prepare([{ name: 'Kyoko', text: textOf('Kyoko') }]);
  await h.waitFor(() => ctx.renders.length === 1, 5000, '書き始める');
  const waiting = ctx.audio.voice('Kyoko', textOf('Kyoko'));
  const speaking = waiting.speak();
  await h.sleep(20);
  waiting.kill();
  assert.equal(await speaking, SpeakOutcome.STOPPED, '書き終わるのを待っている間');
  assert.equal(waiting.started, false);
  ctx.renders[0].write();
  await h.sleep(20);
  assert.equal(players.length, 0, '再生のプロセスを受け取らない');

  playAs = UNTIL_STOPPED;
  const playing = ctx.audio.voice('Kyoko', textOf('Kyoko'));
  const sounding = playing.speak();
  await h.waitFor(() => players.some((player) => player.files.length === 1), 5000, '鳴らし始める');
  playing.kill();
  assert.equal(await sounding, SpeakOutcome.STOPPED, '鳴っている間');
  assert.equal(playing.started, true);
  assert.deepEqual([players[0].stopped, players[0].closed], [true, true], '再生のプロセスごと止めて、閉じる');

  const killed = ctx.audio.voice('Kyoko', textOf('Kyoko'));
  killed.kill();
  assert.equal(await killed.speak(), SpeakOutcome.STOPPED, 'kill() のあと');
  await ctx.audio.close();
});

test('close() は、書いている途中のものを取りやめ（signal）、書き終わるのを待ってから、もう一度フォルダを消す。close() のあとの prepare() は何もせず、voice() は書かない（書き終えていた声は鳴らせる）', async (t) => {
  const ctx = setUp(t);
  ctx.audio.prepare(['Kyoko', 'Otoya', 'Eddy'].map((name) => ({ name, text: textOf(name) })));
  await h.waitFor(() => ctx.renders.length === 2, 5000, '書き始める');
  ctx.renders[0].write();
  await h.waitFor(() => ctx.renders.length === 3, 5000, '3 つ目を書き始める');
  const closing = h.track(ctx.audio.close());
  assert.deepEqual(ctx.renders.map(({ signal }) => signal.aborted), [true, true, true], '取りやめる');
  assert.equal(fs.existsSync(ctx.dir), false, 'すぐにフォルダを消す');
  await h.sleep(20);
  assert.equal(closing.settled, false, '書き終わるのを待つ');
  // 取りやめた say が、終わる前に WAV を書いた
  ctx.renderOf('Otoya').write();
  ctx.renderOf('Eddy').fail();
  await closing.promise;
  assert.equal(fs.existsSync(ctx.dir), false, '書き終わってから、もう一度消す');

  ctx.audio.prepare([{ name: 'Ayumi', text: textOf('Ayumi') }]);
  assert.equal(await ctx.audio.voice('Haruka', textOf('Haruka')).speak(), SpeakOutcome.FAILED_BEFORE_START, 'close() のあとの voice()');
  assert.deepEqual([ctx.renders.length, players.length], [3, 0], 'close() のあとは書かない（書けなかった声は、再生のプロセスも受け取らない）');
  // close() の前に書き終えていた声は、鳴らせる
  assert.equal(await ctx.audio.voice('Kyoko', textOf('Kyoko')).speak(), SpeakOutcome.FINISHED, 'close() の前に書き終えていた声');
  assert.equal(players.length, 1);
});

test('close() は、フォルダを消せなくても reject しない（次に画面を開いたときに消す）', async (t) => {
  const ctx = setUp(t);
  ctx.audio.prepare([{ name: 'Kyoko', text: textOf('Kyoko') }]);
  await h.waitFor(() => ctx.renders.length === 1, 5000, '書き始める');
  ctx.renders[0].write();
  const restore = h.hookFs('rmSync', { [ctx.dir]: { other: h.throws('EBUSY') } });
  t.after(restore);
  await ctx.audio.close();
  restore();
  assert.equal(restore.counts[ctx.dir], 2, '2 回消そうとした');
  assert.equal(fs.existsSync(ctx.dir), true, '消せなかったフォルダは残る');
});

test('作るときに、前に落ちた係が残したフォルダ（preview-（pid）で、その pid のプロセスがもういないもの）を消す。動いている係と自分のフォルダ、ほかの名前のものは残す', (t) => {
  const parentDir = h.makeWorkDir(t);
  // 終わったプロセスの pid
  const deadPid = childProcess.spawnSync(process.execPath, ['-e', '']).pid;
  const names = [`preview-${deadPid}`, `preview-${process.ppid}`, `preview-${process.pid}`, 'preview-abc', `preview-${deadPid}x`, '0123.wav'];
  for (const name of names) fs.mkdirSync(path.join(parentDir, name));
  fs.writeFileSync(path.join(parentDir, `preview-${deadPid}`, '0.wav'), 'WAV');
  new OsPreviewAudio({ parentDir, makeVoice: () => null });
  assert.deepEqual(fs.readdirSync(parentDir).sort(), names.slice(1).sort());
});

test('残ったフォルダを消せなくても、親のフォルダがなくても、例外にしない', (t) => {
  const parentDir = h.makeWorkDir(t);
  const deadPid = childProcess.spawnSync(process.execPath, ['-e', '']).pid;
  const leftover = path.join(parentDir, `preview-${deadPid}`);
  fs.mkdirSync(leftover);
  const restore = h.hookFs('rmSync', { [leftover]: { other: h.throws('EPERM') } });
  t.after(restore);
  new OsPreviewAudio({ parentDir, makeVoice: () => null });
  restore();
  assert.equal(restore.counts[leftover], 1, '1 回消そうとした');
  assert.equal(fs.existsSync(leftover), true, '消せなかったフォルダは、次の機会に消す');
  new OsPreviewAudio({ parentDir: path.join(parentDir, 'none'), makeVoice: () => null });
});
