/**
 * Windows の声（scripts/voices/windows-sapi.js）のテスト: 速さの倍率から Rate と 1 秒に読む文字数を決める、PowerShell の起動のしかた。
 * PowerShell の絶対パス（scripts/lib/windows.js）が、SystemRoot がないときに C:\Windows の下になることも確かめる
 *   node --test test/*.test.js
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えてから読み込むので、PowerShell は起動せず、声も出ない。Windows 以外でも動く。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers');
const fake = require('./fixtures/fake-spawn').install();
// spawn を差し替えたあとに読み込む（windows-sapi.js は読み込んだ時点で spawn を受け取る）
const windowsSapi = require('../scripts/voices/windows-sapi');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');

/** PowerShell に -EncodedCommand で渡した読み上げのスクリプト */
const decodeScript = (child) => Buffer.from(child.args[child.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

/**
 * 倍率ごとの Haruka の Rate（issue #10 で測った値）
 * [VOICE_REPLY_OS_SPEED の値, System.Speech の Rate, 1 秒に読む文字数の見積もり（8 × 1.116^(Rate − 3)、小数第 3 位まで）]
 */
const RATES = [
  ['0.5', -5, 3.325],
  ['0.6', -4, 3.711],
  ['0.7', -2, 4.621],
  ['0.8', -1, 5.157],
  ['0.9', 0, 5.756],
  ['1.0', 1, 6.423],
  ['1.1', 1, 6.423],
  ['1.2', 2, 7.168],
  ['1.3', 3, 8],
  ['1.4', 3, 8],
  ['1.5', 4, 8.928],
  ['1.6', 4, 8.928],
  ['1.7', 5, 9.964],
  ['1.8', 5, 9.964],
  ['1.9', 5, 9.964],
  ['2.0', 6, 11.119],
];

/** PowerShell がすぐに読み終えるようにする（文章を受け取ったら終わる） */
const finishOnInput = () => {
  fake.onSpawn = (child) => child.once('input-end', () => setImmediate(() => child.finish(0)));
};

/** 声に「読みます。」を読ませ、PowerShell に環境変数で渡した [声, 速さ] を返す */
async function sapiSettings(voice) {
  fake.spawned.length = 0;
  await voice.speak('読みます。');
  const { env } = fake.spawned[0].options;
  return [env.VOICE_REPLY_SAPI_VOICE, env.VOICE_REPLY_SAPI_RATE];
}

test('VOICE_REPLY_OS_SPEED の倍率（0.5〜2.0 の 16 通り）から、表の Rate を PowerShell に渡す', async () => {
  finishOnInput();
  for (const [speed, rate] of RATES) {
    assert.deepEqual(await sapiSettings(windowsSapi.create({ VOICE_REPLY_OS_SPEED: speed })), ['Microsoft Haruka Desktop', String(rate)], speed);
  }
});

test('1 秒に読む文字数は、Rate 3 で 8、Rate が 1 上がるごとに 1.116 倍', () => {
  for (const [speed, rate, expected] of RATES) {
    const charsPerSecond = windowsSapi.create({ VOICE_REPLY_OS_SPEED: speed }).charsPerSecond();
    assert.equal(Number(charsPerSecond.toFixed(3)), expected, `${speed}（Rate ${rate}）`);
  }
});

test('古い名前（VOICE_REPLY_WIN_RATE）は読まず、VOICE_REPLY_OS_SPEED の倍率だけで速さと見積もりを決める', async () => {
  finishOnInput();
  // [環境変数, PowerShell に渡す速さ, 1 秒に読む文字数（小数第 3 位まで）, 説明]
  const cases = [
    [{ VOICE_REPLY_WIN_RATE: '8' }, '3', 8, '古い名前だけ → 初期値の倍率 1.4'],
    [{ VOICE_REPLY_WIN_RATE: '-10', VOICE_REPLY_OS_SPEED: '2.0' }, '6', 11.119, '両方書いたら、新しい名前の倍率'],
  ];
  for (const [env, rate, expected, label] of cases) {
    const voice = windowsSapi.create(env);
    assert.deepEqual(await sapiSettings(voice), ['Microsoft Haruka Desktop', rate], label);
    assert.equal(Number(voice.charsPerSecond().toFixed(3)), expected, label);
  }
});

test('speak() は onSegment(文章, この声) を 1 回呼んでから PowerShell を窓を出さずに起動し、声と速さを環境変数で、文章を標準入力で渡す', async () => {
  finishOnInput();
  // [環境変数, PowerShell に渡す声, PowerShell に渡す速さ, 説明]
  const cases = [
    [{ VOICE_REPLY_WIN_VOICE: 'Microsoft Ayumi Desktop', VOICE_REPLY_OS_SPEED: '2.0' }, 'Microsoft Ayumi Desktop', '6', '声と速さの設定を渡す'],
    [{}, 'Microsoft Haruka Desktop', '3', '設定がなければ Haruka と 3（倍率 1.4）'],
    [{ VOICE_REPLY_MAC_VOICE: 'Kyoko' }, 'Microsoft Haruka Desktop', '3', 'Mac の声の名前（VOICE_REPLY_MAC_VOICE）は使わない'],
    [{ CLAUDE_SAY_VOICE: 'Microsoft Ayumi Desktop', CLAUDE_SAY_WIN_RATE: '5' }, 'Microsoft Haruka Desktop', '3', '古い名前（CLAUDE_SAY_*）は読まない'],
  ];
  for (const [env, sapiVoice, sapiRate, label] of cases) {
    fake.spawned.length = 0;
    const voice = windowsSapi.create(env);
    const segments = [];
    await voice.speak('読みます。', { onSegment: (segment, by) => segments.push([segment, by === voice, fake.spawned.length]) });
    assert.deepEqual(segments, [['読みます。', true, 0]], `${label}: PowerShell を起動する前に 1 回だけ呼ぶ`);
    const [child] = fake.spawned;
    assert.equal(child.command, WIN_POWERSHELL, label);
    assert.deepEqual(child.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand'], label);
    assert.equal(child.options.windowsHide, true, label);
    assert.deepEqual([child.options.env.VOICE_REPLY_SAPI_VOICE, child.options.env.VOICE_REPLY_SAPI_RATE], [sapiVoice, sapiRate], label);
    assert.equal(child.input, '読みます。', label);
  }
});

test('選んだ OS の声の名前（current-voice.json の osVoice）は、VOICE_REPLY_WIN_VOICE がないときに使う。どちらもなければ Haruka', async () => {
  finishOnInput();
  // [環境変数, 選んだ OS の声の名前, PowerShell に渡す声, 説明]
  const cases = [
    [{}, 'Microsoft Ayumi Desktop', 'Microsoft Ayumi Desktop', '選んだ声の名前を使う'],
    [{ VOICE_REPLY_WIN_VOICE: 'Microsoft Ichiro Desktop' }, 'Microsoft Ayumi Desktop', 'Microsoft Ichiro Desktop', '環境変数のほうが先に効く'],
    [{}, null, 'Microsoft Haruka Desktop', '選んでいない'],
    [{}, '', 'Microsoft Haruka Desktop', '選んだ声の名前が空'],
  ];
  for (const [env, savedName, sapiVoice, label] of cases) {
    fake.spawned.length = 0;
    await windowsSapi.create(env, savedName).speak('読みます。');
    assert.equal(fake.spawned[0].options.env.VOICE_REPLY_SAPI_VOICE, sapiVoice, label);
  }
});

test('読み上げのスクリプトは、環境変数 VOICE_REPLY_SAPI_VOICE と VOICE_REPLY_SAPI_RATE で声と速さを受け取る', async () => {
  fake.spawned.length = 0;
  fake.onSpawn = (child) => child.once('input-end', () => setImmediate(() => child.finish(0)));
  await windowsSapi.create({}).speak('読みます。');
  const script = decodeScript(fake.spawned[0]);
  // [スクリプトに入っているはずのもの]
  const fragments = ['$_.Name -eq $env:VOICE_REPLY_SAPI_VOICE', '$synth.Rate = [int]$env:VOICE_REPLY_SAPI_RATE'];
  for (const fragment of fragments) {
    assert.ok(script.includes(fragment), fragment);
  }
});

test('speak() は onSegment を渡さなくても読め、kill() で PowerShell を止める。止まっていれば、もう止めない', async () => {
  fake.spawned.length = 0;
  fake.onSpawn = () => {}; // PowerShell は、止められるまで読み終えない
  const voice = windowsSapi.create({});
  const speaking = voice.speak('読みます。');
  await h.waitFor(() => fake.spawned.length === 1 && fake.spawned[0].input === '読みます。', 5000, 'PowerShell が文章を受け取る');
  voice.kill();
  await speaking;
  voice.kill();
  assert.deepEqual(fake.spawned[0].kills, ['SIGTERM']);
});

test('PowerShell を起動できなかったとき（error）も読み終えたことにし、PowerShell が先に終わって標準入力に書けなくても（EPIPE）例外にしない', async () => {
  fake.spawned.length = 0;
  fake.onSpawn = (child) => setImmediate(() => {
    child.stdin.emit('error', new Error('EPIPE: injected by test'));
    child.emit('error', new Error('ENOENT: injected by test'));
  });
  await windowsSapi.create({}).speak('読みます。');
  assert.equal(fake.spawned.length, 1);
});

test('SystemRoot がないときは、windows.js のパス（WIN_POWERSHELL など）を C:\\Windows\\System32 の下にする', (t) => {
  const windowsPath = require.resolve('../scripts/lib/windows');
  const cached = require.cache[windowsPath];
  // SystemRoot は Windows にはあって Mac にはないので、名前と値の組で取っておき、あったときだけ戻す
  const savedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() === 'SYSTEMROOT'));
  t.after(() => {
    Object.assign(process.env, savedEnv);
    require.cache[windowsPath] = cached;
  });
  delete process.env.SystemRoot;
  delete require.cache[windowsPath];
  const reloaded = require('../scripts/lib/windows');
  assert.notEqual(reloaded, cached.exports, '読み込み直している');
  assert.equal(reloaded.WIN_POWERSHELL, path.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const system32 = path.join('C:\\Windows', 'System32') + path.sep;
  for (const [name, value] of Object.entries(reloaded)) {
    assert.ok(value.startsWith(system32), `${name}: ${value}`);
  }
});
