/**
 * Mac の声（scripts/voices/mac-say.js）のテスト: 速さの倍率から say -r の値と 1 秒に読む文字数を決める、say の起動のしかた
 *   node --test test/*.test.js
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込むので、say は起動せず、声も出ない。Mac 以外でも動く。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
// spawn を差し替えたあとに読み込む（mac-say.js は読み込んだ時点で spawn を受け取る）
const macSay = require('../scripts/voices/mac-say');

/**
 * 倍率ごとの Kyoko の段（issue #10 で測った値）
 * [VOICE_REPLY_OS_SPEED の値, say -r の値, その段で 101 文字の文章を 1 秒に読む文字数]
 */
const STEPS = [
  ['0.5', 5, 3.59],
  ['0.6', 5, 3.59],
  ['0.7', 60, 4.14],
  ['0.8', 102, 4.48],
  ['0.9', 130, 4.89],
  ['1.0', 185, 5.58],
  ['1.1', 205, 6.03],
  ['1.2', 215, 6.36],
  ['1.3', 240, 6.95],
  ['1.4', 253, 7.29],
  ['1.5', 268, 7.67],
  ['1.6', 285, 8.09],
  ['1.7', 302, 8.55],
  ['1.8', 302, 8.55],
  ['1.9', 325, 9.22],
  ['2.0', 352, 9.83],
];

/** say がすぐに読み終えるようにする（文章を受け取ったら終わる） */
const finishOnInput = () => {
  fake.onSpawn = (child) => child.once('input-end', () => setImmediate(() => child.finish(0)));
};

/** 声に「読みます。」を読ませ、say に渡した引数を返す */
async function sayArgs(voice) {
  fake.spawned.length = 0;
  await voice.speak('読みます。');
  return fake.spawned[0].args;
}

test('VOICE_REPLY_OS_SPEED の倍率（0.5〜2.0 の 16 通り）から、表の say -r の値を say に渡す', async () => {
  finishOnInput();
  for (const [speed, rate] of STEPS) {
    assert.deepEqual(await sayArgs(macSay.create({ VOICE_REPLY_OS_SPEED: speed })), ['-v', 'Kyoko', '-r', String(rate)], speed);
  }
});

test('1 秒に読む文字数は、8 × 段の 1 秒あたりの文字数 ÷ 7.29（101 文字の文章で測った段の速さを、-r 260 の段で要約を 1 秒 8 文字で読むことに合わせ直す）', () => {
  for (const [speed, rate, stepCharsPerSecond] of STEPS) {
    const charsPerSecond = macSay.create({ VOICE_REPLY_OS_SPEED: speed }).charsPerSecond();
    const expected = (8 * stepCharsPerSecond) / 7.29;
    assert.equal(Number(charsPerSecond.toFixed(3)), Number(expected.toFixed(3)), `${speed}（-r ${rate}）`);
  }
});

test('初期値（倍率 1.4、-r 253）では、0.3.0 までの初期値（-r 260）と同じ 1 秒 8 文字に見積もる。ほかの声にしても同じ見積もりを使う', () => {
  // [環境変数, 説明]
  const cases = [
    [{}, '設定なし'],
    [{ VOICE_REPLY_OS_SPEED: '1.4' }, '初期値を書いた'],
    [{ VOICE_REPLY_OS_SPEED: 'abc' }, '決まりに合わない値 → 初期値'],
    [{ VOICE_REPLY_MAC_VOICE: 'Otoya' }, 'ほかの声（Kyoko で測った見積もりのまま）'],
  ];
  for (const [env, label] of cases) {
    assert.equal(macSay.create(env).charsPerSecond(), 8, label);
  }
});

test('古い名前（VOICE_REPLY_MAC_RATE）は読まず、VOICE_REPLY_OS_SPEED の倍率だけで速さと見積もりを決める', async () => {
  finishOnInput();
  // [環境変数, say -r の値, 1 秒に読む文字数（小数第 3 位まで）, 説明]
  const cases = [
    [{ VOICE_REPLY_MAC_RATE: '400' }, '253', 8, '古い名前だけ → 初期値の倍率 1.4'],
    [{ VOICE_REPLY_MAC_RATE: '100', VOICE_REPLY_OS_SPEED: '2.0' }, '352', 10.787, '両方書いたら、新しい名前の倍率（8 × 9.83 ÷ 7.29）'],
  ];
  for (const [env, rate, expected, label] of cases) {
    const voice = macSay.create(env);
    assert.deepEqual(await sayArgs(voice), ['-v', 'Kyoko', '-r', rate], label);
    assert.equal(Number(voice.charsPerSecond().toFixed(3)), expected, label);
  }
});

test('speak() は、全体を 1 つの区切りとして onSegment(文章, この声) を 1 回呼んでから say を起動し、文章を標準入力で渡す', async () => {
  fake.spawned.length = 0;
  finishOnInput();
  // [環境変数, say の引数, 説明]
  const cases = [
    [{ VOICE_REPLY_MAC_VOICE: 'Otoya', VOICE_REPLY_OS_SPEED: '1.6' }, ['-v', 'Otoya', '-r', '285'], '声と速さの設定を渡す'],
    [{}, ['-v', 'Kyoko', '-r', '253'], '設定がなければ Kyoko と 253（倍率 1.4）'],
    [{ CLAUDE_SAY_VOICE: 'Otoya', CLAUDE_SAY_RATE: '520' }, ['-v', 'Kyoko', '-r', '253'], '古い名前（CLAUDE_SAY_*）は読まない'],
  ];
  for (const [env, args, label] of cases) {
    fake.spawned.length = 0;
    const voice = macSay.create(env);
    const segments = [];
    await voice.speak('読みます。', { onSegment: (segment, by) => segments.push([segment, by === voice, fake.spawned.length]) });
    assert.deepEqual(segments, [['読みます。', true, 0]], `${label}: say を起動する前に 1 回だけ呼ぶ`);
    assert.deepEqual(fake.spawned.map((child) => [child.command, child.args, child.input]), [['say', args, '読みます。']], label);
  }
});

test('選んだ OS の声の名前（current-voice.json の osVoice）は、VOICE_REPLY_MAC_VOICE がないときに使う。どちらもなければ Kyoko', async () => {
  finishOnInput();
  // [環境変数, 選んだ OS の声の名前, say に渡す声, 説明]
  const cases = [
    [{}, 'Otoya', 'Otoya', '選んだ声の名前を使う'],
    [{ VOICE_REPLY_MAC_VOICE: 'Kyoko' }, 'Otoya', 'Kyoko', '環境変数のほうが先に効く'],
    [{}, null, 'Kyoko', '選んでいない'],
    [{}, '', 'Kyoko', '選んだ声の名前が空'],
  ];
  for (const [env, savedName, sayVoice, label] of cases) {
    fake.spawned.length = 0;
    await macSay.create(env, savedName).speak('読みます。');
    assert.deepEqual(fake.spawned[0].args.slice(0, 2), ['-v', sayVoice], label);
  }
});

test('speak() は onSegment を渡さなくても読め、kill() で say を SIGKILL で止める。止まっていれば、もう止めない', async () => {
  fake.spawned.length = 0;
  fake.onSpawn = () => {}; // say は、止められるまで読み終えない
  const voice = macSay.create({});
  const speaking = voice.speak('読みます。');
  await h.waitFor(() => fake.spawned.length === 1 && fake.spawned[0].input === '読みます。', 5000, 'say が文章を受け取る');
  voice.kill();
  await speaking;
  voice.kill();
  assert.deepEqual(fake.spawned[0].kills, ['SIGKILL']);
});

test('say を起動できなかったとき（error）も読み終えたことにし、say が先に終わって標準入力に書けなくても（EPIPE）例外にしない', async () => {
  fake.spawned.length = 0;
  fake.onSpawn = (child) => setImmediate(() => {
    child.stdin.emit('error', new Error('EPIPE: injected by test'));
    child.emit('error', new Error('ENOENT: injected by test'));
  });
  await macSay.create({}).speak('読みます。');
  assert.equal(fake.spawned.length, 1);
});
