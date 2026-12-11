/**
 * Stop フック（scripts/speak.js）を実際に起動するテスト。声は test/fixtures/fake-say.js の偽物を使う。
 *   node --test test/*.test.js
 *
 * speak.js に渡す環境変数からは、PC に設定された voice-reply の設定（VOICE_REPLY_*）を取り除き、テストに要る値だけを入れる。
 * データフォルダには、初めから OS の声を選んでおく（current-voice.json。本物の AivisSpeech Engine が動いている PC でも、エンジンに問い合わせないため）。
 * AivisSpeech で読むテストは、声を選ばずに（初期の AivisSpeech Engine）、テストの中で動く偽のエンジン（test/fixtures/fake-engine.js）につなぐ。
 * どの speak.js も、本物のエンジンのポートにはつながせず（test/fixtures/no-real-engine.js）、終わったときに、つなごうとしていないことを確かめる。
 * 思いがけない例外は、test/fixtures/acquire-rejects.js で起こす。
 * 作業の場所のテストで書き留める「触ったファイル」は、ホームの下の、ないパス（ファイルは作らない）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine, fail, hold } = require('./fixtures/fake-engine');
const { recordTouchedFile, PLACE_MAX_AGE_MS } = require('../scripts/lib/touched-files');
const { makeDataDir, startFakeKeeper, ANSWER, macRoutes } = require('./fixtures/keeper-env');
const { findEngine } = require('../scripts/engines/catalog');

const SPEAK = path.join(__dirname, '..', 'scripts', 'speak.js');
const FAKE_SAY = path.join(__dirname, 'fixtures', 'fake-say.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const ACQUIRE_REJECTS = path.join(__dirname, 'fixtures', 'acquire-rejects.js');
const SOCKET_ROUTES = path.join(__dirname, 'fixtures', 'socket-routes.js');
const NO_REAL_ENGINE = path.join(__dirname, 'fixtures', 'no-real-engine.js');

/** 初めから選んでおく声（OS の声。Mac の初期の声） */
const OS_VOICE = { engine: 'os', osVoice: 'Kyoko' };

/**
 * データフォルダと、偽の声の印を書くフォルダを用意する。
 * voice は、選んでおく声（current-voice.json の中身）。null なら選ばない（初期の AivisSpeech Engine で読む）
 */
function setup(t, voice = OS_VOICE) {
  const root = h.makeWorkDir(t);
  const dataDir = path.join(root, 'data');
  const voiceDir = path.join(root, 'voice');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(voiceDir);
  const writeVoice = { true: () => fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(voice)), false: () => {} };
  writeVoice[String(voice !== null)]();
  return { dataDir, voiceDir, workDir: path.join(dataDir, 'tmp') };
}

/** 本物のエンジンにつなごうとした記録（test/fixtures/no-real-engine.js が書く）。偽の声の印と同じフォルダに置く */
const realEngineLog = (voiceDir) => path.join(voiceDir, 'real-engine.log');

/** 本物のエンジンのポートに、つなごうとしていないことを確かめる */
function assertNoRealEngine(voiceDir) {
  const log = realEngineLog(voiceDir);
  // 記録のファイルがなければ、つなごうとしていない（中身は空として比べる）
  const written = { true: () => fs.readFileSync(log, 'utf8'), false: () => '' }[String(fs.existsSync(log))]();
  assert.equal(written, '', '本物のエンジンのポートにつなごうとした');
}

/**
 * speak.js を Stop フックとして起動し、フックの入力として input（文字列）をそのまま渡す。
 * fixtures は、偽の声と一緒に読み込む道具。終わったら、本物のエンジンにつなごうとしていないことを確かめて、終了コードで resolve する
 */
function startSpeak({ dataDir, voiceDir }, input, extraEnv = {}, fixtures = []) {
  const requires = [FAKE_SAY, NO_REAL_ENGINE, ...fixtures].flatMap((fixture) => ['--require', fixture]);
  const child = spawn(process.execPath, [...requires, SPEAK], {
    env: {
      ...h.envWithoutVoiceReply(),
      CLAUDE_PLUGIN_DATA: dataDir,
      FAKE_VOICE_DIR: voiceDir,
      FAKE_VOICE_MS: '0',
      REAL_ENGINE_LOG: realEngineLog(voiceDir),
      ...extraEnv,
    },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.end(input);
  const exited = new Promise((resolve) => child.on('close', (code) => resolve(code))).then((code) => {
    assertNoRealEngine(voiceDir);
    return code;
  });
  return { pid: child.pid, exited };
}

/** speak.js を Stop フックとして起動する（cwd はフックの入力の作業フォルダ）。終わったら終了コードで resolve する */
function runSpeak(env, session, text, durationMs, extraEnv = {}, cwd = '') {
  const input = JSON.stringify({ session_id: session, last_assistant_message: `本文です。<speak>${text}</speak>`, cwd });
  return startSpeak(env, input, { FAKE_VOICE_MS: String(durationMs), ...extraEnv });
}

const marker = (voiceDir, pid, name) => path.join(voiceDir, `${pid}.${name}`);
const has = (voiceDir, pid, name) => fs.existsSync(marker(voiceDir, pid, name));
/** 印の中身。まだ書かれていなければ false */
const content = (voiceDir, pid, name) => has(voiceDir, pid, name) && fs.readFileSync(marker(voiceDir, pid, name), 'utf8');
/** speak.js が setTimeout() で作ったタイマーの長さ（ミリ秒）。プロセスが終わったあとに読む */
const timers = (voiceDir, pid) => JSON.parse(fs.readFileSync(marker(voiceDir, pid, 'timers'), 'utf8'));
/** 読み上げの時間の上限のタイマー（上限はいつも 30 秒以上。fetch が中で作る短いタイマーなどは除く） */
const limitTimers = (voiceDir, pid) => timers(voiceDir, pid).filter((delay) => delay >= 30000);
/** AivisSpeech で読ませるときの環境変数（声を選ばずに用意したデータフォルダで、偽のエンジンにつなぐ） */
const aivisEnv = (engine) => ({ VOICE_REPLY_AIVIS_URL: engine.url });

test('同じタブの新しい返事が来ると、前の読み上げは自分の声を止めて終わり、新しい返事が読まれる', async (t) => {
  const env = setup(t);
  const first = runSpeak(env, 'tab-A', '前の返事', 10000);
  await h.waitFor(() => has(env.voiceDir, first.pid, 'started'), 5000, '前の返事が読み始める');

  const second = runSpeak(env, 'tab-A', '新しい返事', 300);
  assert.equal(await first.exited, 0, '前の読み上げは止められたのではなく、自分で終わる');
  assert.equal(await second.exited, 0);

  assert.equal(has(env.voiceDir, first.pid, 'killed'), true, '前の声は途中で止まる');
  assert.equal(has(env.voiceDir, first.pid, 'done'), false);
  assert.equal(fs.readFileSync(marker(env.voiceDir, second.pid, 'started'), 'utf8'), '新しい返事');
  assert.equal(has(env.voiceDir, second.pid, 'done'), true);
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
  assert.equal(fs.existsSync(h.latestFile(env.workDir, 'tab-A')), true, 'タブの latest-* は消さない（古くなったら片付ける）');
});

test('順番待ちの間にオフにされた返事は、順番が来ても読まれない', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.workDir);
  const owner = { requestId: 'other-tab', session: 'tab-X' };
  h.plantLock(env.workDir, { ...owner, beatAt: Date.now() });
  const beat = setInterval(() => h.writeState(env.workDir, { ...owner, beatAt: Date.now() }), 300);
  t.after(() => clearInterval(beat));

  const waiting = runSpeak(env, 'tab-B', '待っている返事', 300);
  // 要求が登録されてから（順番待ちに入ってから）オフにする。起動が遅くても、順番待ちを経ずに通ってしまわないように
  await h.waitFor(() => fs.existsSync(h.latestFile(env.workDir, 'tab-B')), 5000, '待っている要求が登録される');
  assert.equal(has(env.voiceDir, waiting.pid, 'started'), false, '別のタブが読んでいる間は読み始めない');
  fs.writeFileSync(path.join(env.dataDir, 'disabled'), '');
  clearInterval(beat);
  fs.rmSync(h.stateFile(env.workDir));
  fs.rmdirSync(h.lockDir(env.workDir)); // 別のタブが読み終わってロックを返す

  assert.equal(await waiting.exited, 0);
  assert.equal(has(env.voiceDir, waiting.pid, 'started'), false, '読まない');
  assert.equal(has(env.voiceDir, waiting.pid, 'watcher-started'), false, '読まないので、コピーの見張りも起動しない（見張るのは読み上げの間だけ）');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
  assert.equal(fs.existsSync(h.latestFile(env.workDir, 'tab-B')), true, 'タブの latest-* は消さない（古くなったら片付ける）');
});

test('読んでいる途中で SIGTERM を受けたら、自分の声を止め、ロックを返して終わる', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', '止められる返事', 10000, { FAKE_SIGTERM_AFTER_START: '200' });
  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'killed'), true, '自分の声を止める');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
  assert.equal(fs.existsSync(h.latestFile(env.workDir, 'tab-A')), true, 'タブの latest-* は消さない（古くなったら片付ける）');
});

test('読み上げが時間の上限を超えたら、自分の声を止めてロックを返し、待っていた別のタブが読む', async (t) => {
  const env = setup(t);
  const first = runSpeak(env, 'tab-A', '長い返事', 10000, { FAKE_TIME_LIMIT_MS: '1500' });
  await h.waitFor(() => has(env.voiceDir, first.pid, 'started'), 5000, '長い返事が読み始める');
  const second = runSpeak(env, 'tab-B', '待っている返事', 200);
  await h.waitFor(() => fs.existsSync(h.latestFile(env.workDir, 'tab-B')), 5000, '別のタブの返事が順番待ちに入る');
  assert.equal(has(env.voiceDir, first.pid, 'killed'), false, '別のタブが待ち始めた時点では、まだ上限に届いていない');

  assert.equal(await first.exited, 0);
  assert.equal(await second.exited, 0);
  assert.equal(has(env.voiceDir, first.pid, 'killed'), true, '上限を超えたら自分の声を止める');
  assert.equal(has(env.voiceDir, first.pid, 'done'), false);
  assert.equal(fs.readFileSync(marker(env.voiceDir, second.pid, 'started'), 'utf8'), '待っている返事');
  assert.equal(has(env.voiceDir, second.pid, 'done'), true, '待っていた別のタブが最後まで読む');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('上限より前に読み終わったら止めず、上限のタイマーを残さずにすぐ終わる', { timeout: 30000 }, async (t) => {
  const env = setup(t);
  const started = Date.now();
  const reading = runSpeak(env, 'tab-A', '短い返事', 300, { FAKE_TIME_LIMIT_MS: '60000' });

  assert.equal(await reading.exited, 0);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 10000, `上限（60 秒）のタイマーが残っていたら、上限まで終わらない（${elapsed}ms で終わった）`);
  assert.equal(has(env.voiceDir, reading.pid, 'done'), true, '最後まで読む');
  assert.equal(has(env.voiceDir, reading.pid, 'killed'), false, '止めない');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('順番待ちの時間は上限に数えず、上限より長く待っても、自分の番が来たら最後まで読む', async (t) => {
  const env = setup(t);
  const first = runSpeak(env, 'tab-A', '先の返事', 1500);
  await h.waitFor(() => has(env.voiceDir, first.pid, 'started'), 5000, '先の返事が読み始める');
  // 待つ上限も短くする（待っている間に上限を数えてしまう作りだと、読み始める前に終わってしまい、このテストが落ちる）
  const second = runSpeak(env, 'tab-B', '後の返事', 100, { FAKE_TIME_LIMIT_MS: '300', FAKE_STOP_GRACE_MS: '100' });

  assert.equal(await first.exited, 0);
  assert.equal(await second.exited, 0);
  // 順番待ちに入った時刻（latest-* を書いた時刻）から、読み始めた時刻までが、待っていた時間
  const waitedMs =
    fs.statSync(marker(env.voiceDir, second.pid, 'started')).mtimeMs - fs.statSync(h.latestFile(env.workDir, 'tab-B')).mtimeMs;
  assert.ok(waitedMs > 300, `上限（300ms）より長く待った（${Math.round(waitedMs)}ms）`);
  assert.equal(has(env.voiceDir, second.pid, 'done'), true, '最後まで読む');
  assert.equal(has(env.voiceDir, second.pid, 'killed'), false, '待っていた時間では止めない');
});

test('上限を超えて止めても声が終わらないときは、待つ上限のあとにロックを返して終わる', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', '止まらない返事', 10000, {
    FAKE_TIME_LIMIT_MS: '300',
    FAKE_STOP_GRACE_MS: '300',
    FAKE_KILL_IGNORED: '1',
  });

  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'kill-ignored'), true, '上限を超えたら声を止めようとする');
  assert.equal(has(env.voiceDir, reading.pid, 'done'), false, '声が読み終わるのを待たずに終わる');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックを返す');
});

test('同じタブの新しい返事で止めても前の声が終わらないときは、待つ上限のあとにロックを返し、新しい返事が読まれる', async (t) => {
  const env = setup(t);
  const first = runSpeak(env, 'tab-A', '前の返事', 10000, { FAKE_STOP_GRACE_MS: '300', FAKE_KILL_IGNORED: '1' });
  await h.waitFor(() => has(env.voiceDir, first.pid, 'started'), 5000, '前の返事が読み始める');
  const second = runSpeak(env, 'tab-A', '新しい返事', 300);

  assert.equal(await first.exited, 0);
  assert.equal(await second.exited, 0);
  assert.equal(has(env.voiceDir, first.pid, 'kill-ignored'), true, '新しい返事に気づいて声を止めようとする');
  assert.equal(has(env.voiceDir, first.pid, 'done'), false, '前の声が読み終わるのを待たずに終わる');
  assert.equal(fs.readFileSync(marker(env.voiceDir, second.pid, 'started'), 'utf8'), '新しい返事');
  assert.equal(has(env.voiceDir, second.pid, 'done'), true, '新しい返事は、あきらめずに最後まで読む');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('止める処理が 2 回呼ばれても（時間切れのあとに差し替え）、待つためのタイマーは作り直さず、最初の待ちのあとに終わる', async (t) => {
  const env = setup(t);
  const first = runSpeak(env, 'tab-A', '止まらない返事', 10000, {
    FAKE_TIME_LIMIT_MS: '300',
    FAKE_STOP_GRACE_MS: '2000',
    FAKE_KILL_IGNORED: '1',
  });
  await h.waitFor(() => content(env.voiceDir, first.pid, 'kill-ignored') === '1', 5000, '1 回目: 時間切れで止めようとする');
  const second = runSpeak(env, 'tab-A', '新しい返事', 300);
  await h.waitFor(() => content(env.voiceDir, first.pid, 'kill-ignored') === '2', 5000, '2 回目: 差し替えで止めようとする');

  assert.equal(await first.exited, 0);
  // 待つためのタイマー（2000ms）が 1 つだけなら、1 回目に止めたときに作ったタイマーで終わっている
  assert.deepEqual(timers(env.voiceDir, first.pid).filter((delay) => delay === 2000), [2000], '待つためのタイマーは 1 つだけ');
  assert.equal(has(env.voiceDir, first.pid, 'done'), false, '声が終わらなくても終わる');
  assert.equal(await second.exited, 0);
  assert.equal(has(env.voiceDir, second.pid, 'done'), true, '新しい返事が最後まで読まれる');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('上限のタイマーの長さは、声の速さ（VOICE_REPLY_OS_SPEED）と読む文字数から決まる', async (t) => {
  // [環境変数, 「短い返事」（4 文字）を読むときの上限（ミリ秒）, 説明]
  //   Mac（Kyoko）の見積もりは 8 × 段の 1 秒あたりの文字数 ÷ 7.29。上限は 4 文字 ÷ 見積もり × 2.5 + 30 秒（ミリ秒の端数は切り上げる）
  const cases = [
    [{ VOICE_REPLY_OS_SPEED: '1.4' }, 31250, '1.4（段 7.29）は 1 秒 8 文字: 4 ÷ 8 = 0.5 秒 → × 2.5 + 30 秒 = 31250'],
    [{ VOICE_REPLY_OS_SPEED: '2.0' }, 30928, '2.0（段 9.83）は 1 秒 10.787 文字: 0.3708 秒 → × 2.5 + 30 秒 = 30927.01 → 30928'],
    [{ VOICE_REPLY_OS_SPEED: '0.5' }, 32539, '0.5（段 3.59）は 1 秒 3.940 文字: 1.0153 秒 → × 2.5 + 30 秒 = 32538.30 → 32539'],
    [{}, 31250, '設定なし → 初期値の 1.4'],
  ];
  for (const [speedEnv, expected, label] of cases) {
    const env = setup(t);
    const reading = runSpeak(env, 'tab-A', '短い返事', 200, speedEnv);
    assert.equal(await reading.exited, 0);
    assert.deepEqual(limitTimers(env.voiceDir, reading.pid), [expected], label);
    assert.equal(has(env.voiceDir, reading.pid, 'done'), true, `${label}: 最後まで読む`);
  }
});

test('速さを見積もれない声では、上限のタイマーを作らずに最後まで読む', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', '短い返事', 200, { FAKE_VOICE_WITHOUT_SPEED: '1' });

  assert.equal(await reading.exited, 0);
  // 上限はいつも 30 秒以上なので、30 秒以上のタイマーがなければ、上限のタイマーは作っていない
  assert.deepEqual(timers(env.voiceDir, reading.pid).filter((delay) => delay >= 30000), [], '上限のタイマーを作らない');
  assert.equal(has(env.voiceDir, reading.pid, 'done'), true, '最後まで読む');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('読んでいる途中でオフにされても、最後まで読む', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', '読んでいる返事', 1500);
  await h.waitFor(() => has(env.voiceDir, reading.pid, 'started'), 5000, '読み始める');
  fs.writeFileSync(path.join(env.dataDir, 'disabled'), '');

  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'done'), true, '最後まで読む');
  assert.equal(has(env.voiceDir, reading.pid, 'killed'), false);
  assert.equal(fs.existsSync(h.latestFile(env.workDir, 'tab-A')), true, 'タブの latest-* は消さない（古くなったら片付ける）');
});

test('AivisSpeech で読むときは、文に取りかかるたびに、その文の文字数で上限のタイマーを測り直す', async (t) => {
  const env = setup(t, null);
  const engine = await startFakeEngine(t);
  const reading = runSpeak(env, 'tab-A', '一文目です。二文目は少し長い文章です。', 0, aivisEnv(engine));

  assert.equal(await reading.exited, 0);
  assert.equal(content(env.voiceDir, reading.pid, 'osascript'), 'WAV:一文目です。\nWAV:二文目は少し長い文章です。\n', 'AivisSpeech で 1 文ずつ鳴らす');
  // 初期の速さ 1.4 は 1 秒 8.0267 文字（7.08 + 1.42 × 2/3）
  //   1 文目 6 文字: 6 ÷ 8.0267 = 0.7475 秒 → × 2.5 + 30 秒 = 31868.8 → 31869
  //   2 文目 13 文字: 13 ÷ 8.0267 = 1.6196 秒 → × 2.5 + 30 秒 = 34049.003 → 34050（ミリ秒の端数は切り上げる）
  assert.deepEqual(limitTimers(env.voiceDir, reading.pid), [31869, 34050]);
  assert.equal(has(env.voiceDir, reading.pid, 'started'), false, 'OS の声では読まない');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('AivisSpeech が 1 文目を鳴らす前に失敗して OS の声に切り替えたら、上限を OS の声の速さで、全体の文字数に測り直す', async (t) => {
  const env = setup(t, null);
  const engine = await startFakeEngine(t, { plan: { '/audio_query': { 1: fail(500) } } });
  const reading = runSpeak(env, 'tab-A', '一文目です。二文目は少し長い文章です。', 0, aivisEnv(engine));

  assert.equal(await reading.exited, 0);
  assert.equal(content(env.voiceDir, reading.pid, 'started'), '一文目です。二文目は少し長い文章です。', 'OS の声で全部読む');
  assert.equal(has(env.voiceDir, reading.pid, 'done'), true);
  assert.equal(has(env.voiceDir, reading.pid, 'osascript'), false, 'AivisSpeech では何も鳴らしていない');
  //   1 つ目は AivisSpeech の 1 文目（31869）、2 つ目は OS の声（Kyoko、初期の倍率 1.4 で 1 秒 8 文字）の全体 19 文字: 19 ÷ 8 × 2.5 + 30 秒 = 35937.5 → 35938
  assert.deepEqual(limitTimers(env.voiceDir, reading.pid), [31869, 35938]);
});

test('声を選んでいる最中（エンジンの応えを待っている間）に同じタブの新しい返事が来たら、選び終えても読まずに終わる', async (t) => {
  const env = setup(t, null);
  const engine = await startFakeEngine(t, { plan: { '/version': { other: hold } } });
  const first = runSpeak(env, 'tab-A', '前の返事', 300, aivisEnv(engine));
  await h.waitFor(() => engine.count('/version') === 1, 5000, '前の返事が、エンジンに問い合わせている');

  // 新しい返事は、OS の声ですぐに読む（前の返事は、選んだ声をもう読み終えて、エンジンに問い合わせている）
  fs.writeFileSync(path.join(env.dataDir, 'current-voice.json'), JSON.stringify(OS_VOICE));
  const second = runSpeak(env, 'tab-A', '新しい返事', 300);
  assert.equal(await first.exited, 0, '前の読み上げは、エンジンを待つのをやめたあと（1.5 秒）、読まずに自分で終わる');
  assert.equal(await second.exited, 0);

  assert.equal(has(env.voiceDir, first.pid, 'started'), false, '前の返事は読まない');
  assert.equal(content(env.voiceDir, second.pid, 'started'), '新しい返事');
  assert.equal(has(env.voiceDir, second.pid, 'done'), true);
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('AI_NAME に名前があれば、声に渡す文章の頭で「はい、（名前）です。」と名乗り、なければ要約から読む。作業フォルダの名前は付けない', async (t) => {
  // [説明, 環境変数, フックの入力の作業フォルダ（cwd）, 声に渡る文章]
  //   AI_NAME を書かないときは、PC に設定された AI_NAME も受け継がない（runSpeak は h.envWithoutVoiceReply() から始める）
  const cases = [
    ['AI_NAME があれば名乗る', { AI_NAME: 'テスト' }, '', 'はい、テストです。\n\n要約です。'],
    ['AI_NAME があり、作業フォルダ（Windows の形）があっても、フォルダの名前は付けない', { AI_NAME: 'テスト' }, 'C:\\Users\\someone\\_projects\\voice-reply', 'はい、テストです。\n\n要約です。'],
    ['AI_NAME を書かなければ、要約から読む', {}, '', '要約です。'],
    ['AI_NAME を書かず、作業フォルダ（Mac の形）があっても、フォルダの名前は付けない', {}, '/Users/someone/_projects/voice-reply', '要約です。'],
    ['AI_NAME が空白だけなら名乗らず、要約から読む', { AI_NAME: '   ' }, '/Users/someone/_projects/voice-reply', '要約です。'],
  ];
  for (const [label, nameEnv, cwd, expected] of cases) {
    const env = setup(t);
    const reading = runSpeak(env, 'tab-A', '要約です。', 0, nameEnv, cwd);
    assert.equal(await reading.exited, 0, label);
    assert.equal(content(env.voiceDir, reading.pid, 'started'), expected, label);
  }
});

/**
 * 触ったことにするファイル（ホームの下の、ないパス。ファイルは作らない）と、その場所の読み方。
 * ホームが git のリポジトリだと、場所がホームになって数えないため、作業の場所のテストは落ちる
 */
const PLACE_FILE = path.join(os.homedir(), 'voice-reply-test-place', 'notes', 'a.md');
const PLACE_READING = 'voice reply test place、notes';

test('その返事で触ったファイルから作業の場所を決め、名乗りに続けて「（場所）の作業です。」と読む。書き留めは取り出して消し、場所は覚えておく', async (t) => {
  // [説明, 環境変数, 声に渡る文章]
  const cases = [
    ['AI_NAME があれば、名乗ってから場所を読む', { AI_NAME: 'テスト' }, `はい、テストです。${PLACE_READING}の作業です。\n\n要約です。`],
    ['AI_NAME がなくても、場所は読む', {}, `${PLACE_READING}の作業です。\n\n要約です。`],
  ];
  for (const [label, nameEnv, expected] of cases) {
    const env = setup(t);
    recordTouchedFile(env.workDir, 'tab-A', PLACE_FILE);
    const reading = runSpeak(env, 'tab-A', '要約です。', 0, nameEnv);
    assert.equal(await reading.exited, 0, label);
    assert.equal(content(env.voiceDir, reading.pid, 'started'), expected, label);
    assert.equal(fs.existsSync(h.touchedFile(env.workDir, 'tab-A')), false, `${label}: 書き留めは取り出して消す`);
    assert.equal(fs.readFileSync(h.placeFile(env.workDir, 'tab-A'), 'utf8'), PLACE_READING, `${label}: 場所を覚えておく`);
  }
});

test('ファイルを触らない返事では、そのタブで最後に分かった場所を読み、ほかのタブの場所は使わない', async (t) => {
  const env = setup(t);
  recordTouchedFile(env.workDir, 'tab-A', PLACE_FILE);
  // [説明, タブ, 声に渡る文章]。順に読ませる
  const cases = [
    ['ファイルを触った返事', 'tab-A', `はい、テストです。${PLACE_READING}の作業です。\n\n要約です。`],
    ['同じタブの、ファイルを触らない返事', 'tab-A', `はい、テストです。${PLACE_READING}の作業です。\n\n要約です。`],
    ['ほかのタブの、ファイルを触らない返事', 'tab-B', 'はい、テストです。\n\n要約です。'],
  ];
  for (const [label, session, expected] of cases) {
    const reading = runSpeak(env, session, '要約です。', 0, { AI_NAME: 'テスト' });
    assert.equal(await reading.exited, 0, label);
    assert.equal(content(env.voiceDir, reading.pid, 'started'), expected, label);
  }
});

test('ファイルを触らずに話すだけのタブでは、最後に分かった場所を読むときに時刻を新しくするので、読み上げの最後の片付けで消さない', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.workDir);
  const old = (Date.now() - PLACE_MAX_AGE_MS - 60 * 1000) / 1000;
  fs.writeFileSync(h.placeFile(env.workDir, 'tab-A'), PLACE_READING);
  fs.utimesSync(h.placeFile(env.workDir, 'tab-A'), old, old);

  const reading = runSpeak(env, 'tab-A', '要約です。', 0);
  assert.equal(await reading.exited, 0);
  assert.equal(content(env.voiceDir, reading.pid, 'started'), `${PLACE_READING}の作業です。\n\n要約です。`, '最後に分かった場所を読む');
  assert.equal(fs.existsSync(h.placeFile(env.workDir, 'tab-A')), true, '読み上げの最後の片付けで消さない');
});

test('読む文章がない返事でも、書き留めは取り出して場所を覚え、次の返事で使う（次の返事の書き留めに混ざらない）', async (t) => {
  const env = setup(t);
  recordTouchedFile(env.workDir, 'tab-A', PLACE_FILE);
  const silent = startSpeak(env, JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak></speak>' }));
  assert.equal(await silent.exited, 0);
  assert.equal(has(env.voiceDir, silent.pid, 'started'), false, '読まない');
  assert.equal(fs.existsSync(h.touchedFile(env.workDir, 'tab-A')), false, '書き留めは取り出してある');

  const next = runSpeak(env, 'tab-A', '要約です。', 0);
  assert.equal(await next.exited, 0);
  assert.equal(content(env.voiceDir, next.pid, 'started'), `${PLACE_READING}の作業です。\n\n要約です。`, '覚えておいた場所を読む');
});

test('古くなった書き留めと場所は、読み上げの最後（読み終わったときも、SIGTERM で終わるときも）に片付け、新しいものは残す', async (t) => {
  // [説明, 読む時間（ミリ秒）, 環境変数]
  const cases = [
    ['読み終わった（finally）', 0, {}],
    ['SIGTERM を受けた（finishNow）', 10000, { FAKE_SIGTERM_AFTER_START: '200' }],
  ];
  const old = (Date.now() - PLACE_MAX_AGE_MS - 60 * 1000) / 1000;
  for (const [label, durationMs, extraEnv] of cases) {
    const env = setup(t);
    fs.mkdirSync(env.workDir);
    const oldFiles = [h.touchedFile(env.workDir, 'tab-old'), h.placeFile(env.workDir, 'tab-old')];
    for (const file of oldFiles) {
      fs.writeFileSync(file, '');
      fs.utimesSync(file, old, old);
    }
    fs.writeFileSync(h.placeFile(env.workDir, 'tab-new'), PLACE_READING);

    const reading = runSpeak(env, 'tab-A', '要約です。', durationMs, extraEnv);
    assert.equal(await reading.exited, 0, label);
    for (const file of oldFiles) assert.equal(fs.existsSync(file), false, `${label}: ${path.basename(file)} を片付ける`);
    assert.equal(fs.existsSync(h.placeFile(env.workDir, 'tab-new')), true, `${label}: 新しいものは残す`);
  }
});

test('読み上げが動かない OS では、順番待ちにも入らずに、何もせずに終わる', (t) => {
  const env = setup(t);
  // OS は test/fixtures/platform.js で linux にする（声を出す前に終わるので、偽の声は使わない）
  const result = spawnSync(process.execPath, ['--require', PLATFORM, '--require', NO_REAL_ENGINE, SPEAK], {
    env: {
      ...h.envWithoutVoiceReply(),
      CLAUDE_PLUGIN_DATA: env.dataDir,
      FAKE_PLATFORM: 'linux',
      REAL_ENGINE_LOG: realEngineLog(env.voiceDir),
    },
    input: JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak>読まない返事</speak>', cwd: '' }),
  });
  assert.equal(result.status, 0);
  assert.equal(fs.existsSync(env.workDir), false, '順番待ちのフォルダも作らない');
  assertNoRealEngine(env.voiceDir);
});

test('順番待ちの間（声を選ぶ前）に SIGTERM を受けたら、何も読まずに終わり、ほかのタブのロックに触らない', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.workDir);
  const owner = { requestId: 'other-tab', session: 'tab-X' };
  h.plantLock(env.workDir, { ...owner, beatAt: Date.now() });
  const beat = setInterval(() => h.writeState(env.workDir, { ...owner, beatAt: Date.now() }), 300);
  t.after(() => clearInterval(beat));
  const trigger = path.join(env.voiceDir, 'sigterm');

  const waiting = runSpeak(env, 'tab-B', '待っている返事', 300, { FAKE_SIGTERM_ON_FILE: trigger });
  await h.waitFor(() => fs.existsSync(h.latestFile(env.workDir, 'tab-B')), 5000, '順番待ちに入る');
  fs.writeFileSync(trigger, '');

  assert.equal(await waiting.exited, 0);
  assert.equal(has(env.voiceDir, waiting.pid, 'started'), false, '読まない');
  assert.equal(h.readState(env.workDir).requestId, 'other-tab', 'ほかのタブのロックのまま');
});

test('フックの入力が使えないとき、オフのとき、読む文章がないときは、順番待ちにも入らずに、何も読まずに終わる', async (t) => {
  const readable = JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak>読める返事</speak>' });
  // [説明, 状態, 環境変数, フックの入力]
  const cases = [
    ['フックの入力が null', 'on', {}, 'null'],
    ['フックの入力が JSON として読めない', 'on', {}, '{'],
    ['はじめからオフ', 'off', {}, readable],
    ['データフォルダが渡されない', 'on', { CLAUDE_PLUGIN_DATA: '' }, readable],
    ['返事も transcript_path もない', 'on', {}, JSON.stringify({ session_id: 'tab-A' })],
    ['返事が空白だけで、transcript_path が文字列でない', 'on', {}, JSON.stringify({ session_id: 'tab-A', last_assistant_message: ' \n ', transcript_path: 1 })],
    ['読む文章が空になる返事（空の要約）', 'on', {}, JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak></speak>' })],
  ];
  for (const [label, state, extraEnv, input] of cases) {
    const env = setup(t);
    h.prepareState(env.dataDir, state);
    const reading = startSpeak(env, input, extraEnv);
    assert.equal(await reading.exited, 0, label);
    assert.equal(has(env.voiceDir, reading.pid, 'started'), false, `${label}: 読まない`);
    assert.equal(fs.existsSync(env.workDir), false, `${label}: 順番待ちのフォルダも作らない`);
  }
});

test('返事（last_assistant_message）がないか空白だけなら transcript の直近のターンの要約を読み、session_id がなくても読む', async (t) => {
  /** transcript を書き、そのパスを返す（直近のターンの返事に要約がある） */
  const writeTranscript = (env) => {
    const file = path.join(path.dirname(env.dataDir), 'transcript.jsonl');
    const lines = [
      { type: 'user', message: { role: 'user', content: '質問' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '本文です。<speak>記録の要約です。</speak>' }] } },
    ];
    fs.writeFileSync(file, lines.map((entry) => JSON.stringify(entry)).join('\n'));
    return file;
  };
  // [説明, フックの入力を作る関数, 声に渡る文章]
  const cases = [
    ['返事がなければ、transcript から読む', (env) => ({ session_id: 'tab-A', transcript_path: writeTranscript(env) }), '記録の要約です。'],
    ['返事が空白だけなら、transcript から読む', (env) => ({ session_id: 'tab-A', last_assistant_message: ' \n ', transcript_path: writeTranscript(env) }), '記録の要約です。'],
    ['session_id がなくても読む', () => ({ last_assistant_message: '<speak>タブのない返事</speak>' }), 'タブのない返事'],
  ];
  for (const [label, makeInput, expected] of cases) {
    const env = setup(t);
    const reading = startSpeak(env, JSON.stringify(makeInput(env)));
    assert.equal(await reading.exited, 0, label);
    assert.equal(content(env.voiceDir, reading.pid, 'started'), expected, label);
    assert.equal(has(env.voiceDir, reading.pid, 'done'), true, `${label}: 最後まで読む`);
    assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, `${label}: ロックが残らない`);
  }
});

test('順番待ちの間に同じタブの新しい返事が来たら、前の返事は順番が来る前に読まずに終わり、新しい返事が読まれる', async (t) => {
  const env = setup(t);
  fs.mkdirSync(env.workDir);
  const owner = { requestId: 'other-tab', session: 'tab-X' };
  h.plantLock(env.workDir, { ...owner, beatAt: Date.now() });
  const beat = setInterval(() => h.writeState(env.workDir, { ...owner, beatAt: Date.now() }), 300);
  t.after(() => clearInterval(beat));

  const first = runSpeak(env, 'tab-B', '前の返事', 300);
  await h.waitFor(() => fs.existsSync(h.latestFile(env.workDir, 'tab-B')), 5000, '前の返事が順番待ちに入る');
  const second = runSpeak(env, 'tab-B', '新しい返事', 300);
  assert.equal(await first.exited, 0, '前の返事は、別のタブがロックを持ったままでも、自分で終わる');
  assert.equal(has(env.voiceDir, first.pid, 'started'), false, '前の返事は読まない');
  assert.equal(h.readState(env.workDir).requestId, 'other-tab', '別のタブのロックに触らない');

  clearInterval(beat);
  fs.rmSync(h.stateFile(env.workDir));
  fs.rmdirSync(h.lockDir(env.workDir)); // 別のタブが読み終わってロックを返す
  assert.equal(await second.exited, 0);
  assert.equal(content(env.voiceDir, second.pid, 'started'), '新しい返事');
  assert.equal(has(env.voiceDir, second.pid, 'done'), true);
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

/** 読み始めてから ms ミリ秒後に、偽の見張りに「changed <app>」を書かせる（app の窓が前に出ているときにコピーされたことにする） */
const copyIn = (app, ms = 200) => ({ FAKE_COPY_APP: app, FAKE_COPY_AFTER_START: String(ms) });

test('読んでいる途中でターミナルでコピーされたら、自分の声を止め（その返事の残りは読まない）、見張りも止めて、ロックを返して終わる', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', 'コピーで止まる返事', 10000, copyIn('com.apple.Terminal'));

  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'watcher-started'), true, '読み上げの間は、コピーを見張る');
  assert.equal(has(env.voiceDir, reading.pid, 'killed'), true, '自分の声を止める');
  assert.equal(has(env.voiceDir, reading.pid, 'done'), false, 'その返事の残りは読まない');
  assert.equal(content(env.voiceDir, reading.pid, 'watcher-killed'), 'SIGKILL', '見張りを止める');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('1 回のコピーで番号が何回か変わっても（ターミナルでコピーされた行が続いても）、声を止めようとするのは 1 回だけ', async (t) => {
  const env = setup(t);
  // 止めても声が終わらないことにして、止めようとした回数を数える（待つ上限のあとに終わる）
  const reading = runSpeak(env, 'tab-A', '止まらない返事', 10000, {
    ...copyIn('com.apple.Terminal'),
    FAKE_COPY_TIMES: '3',
    FAKE_KILL_IGNORED: '1',
    FAKE_STOP_GRACE_MS: '300',
  });

  assert.equal(await reading.exited, 0);
  assert.equal(content(env.voiceDir, reading.pid, 'kill-ignored'), '1', '声を止めようとしたのは 1 回');
  assert.equal(has(env.voiceDir, reading.pid, 'done'), false);
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('ターミナルでないアプリでのコピー、前のアプリが取れないとき、見張りが起動できないとき・途中で落ちたときは、止めずに最後まで読み、読み終わったら見張りを止める', async (t) => {
  // [説明, 環境変数]
  const cases = [
    ['ターミナルでないアプリでコピーした', copyIn('com.google.Chrome')],
    ['前のアプリが取れなかった（前に出ている窓が一瞬ないときなど）', copyIn('')],
    ['見張りが起動できない', { FAKE_WATCHER: 'error' }],
    ['見張りが起動してすぐに落ちる', { FAKE_WATCHER: 'exit' }],
  ];
  for (const [label, watcherEnv] of cases) {
    const env = setup(t);
    const reading = runSpeak(env, 'tab-A', '最後まで読む返事', 600, watcherEnv);
    assert.equal(await reading.exited, 0, label);
    assert.equal(has(env.voiceDir, reading.pid, 'done'), true, `${label}: 最後まで読む`);
    assert.equal(has(env.voiceDir, reading.pid, 'killed'), false, `${label}: 止めない`);
    assert.equal(content(env.voiceDir, reading.pid, 'watcher-killed'), 'SIGKILL', `${label}: 読み終わったら（finally で）見張りを止める`);
    assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, `${label}: ロックが残らない`);
  }
});

/** 印のファイルを書いた時刻（ミリ秒） */
const markedAt = (voiceDir, pid, name) => fs.statSync(marker(voiceDir, pid, name)).mtimeMs;

test('見張りの準備（ready）ができてから読み始める。ready が届かなければ、上限の 1 秒で読み始める', async (t) => {
  // [説明, 環境変数, 見張りを起動してから読み始めるまでの時間の下限と上限（ミリ秒）]
  const cases = [
    ['見張りがすぐに ready と書く（本物と同じ）', {}, 0, 900],
    ['見張りが 500 ミリ秒後に ready と書く', { FAKE_WATCHER_READY_MS: '500' }, 450, 950],
    ['見張りが ready と書かない', { FAKE_WATCHER_READY_MS: 'never' }, 950, Number.POSITIVE_INFINITY],
  ];
  for (const [label, readyEnv, minMs, maxMs] of cases) {
    const env = setup(t);
    const reading = runSpeak(env, 'tab-A', '待ってから読む返事', 0, readyEnv);
    assert.equal(await reading.exited, 0, label);
    const waited = markedAt(env.voiceDir, reading.pid, 'started') - markedAt(env.voiceDir, reading.pid, 'watcher-started');
    assert.ok(waited >= minMs, `${label}: 見張りの準備を待ってから読み始める（${Math.round(waited)}ms 待った）`);
    assert.ok(waited < maxMs, `${label}: 準備ができたら、それ以上は待たない（${Math.round(waited)}ms 待った）`);
    assert.equal(has(env.voiceDir, reading.pid, 'done'), true, `${label}: 最後まで読む`);
  }
});

test('見張りの準備を待っている間に、ターミナルでコピーされたら（ready より前に届いたコピーの行）、読まずに終わり、見張りも止める', async (t) => {
  const env = setup(t);
  const reading = runSpeak(env, 'tab-A', '読まない返事', 300, {
    FAKE_WATCHER_READY_MS: 'never',
    FAKE_COPY_AT_SPAWN: '1',
    FAKE_COPY_APP: 'com.apple.Terminal',
  });

  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'started'), false, '読まない');
  assert.equal(content(env.voiceDir, reading.pid, 'watcher-killed'), 'SIGKILL', '見張りを止める');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックが残らない');
});

test('finishNow() で終わるとき（SIGTERM を受けたとき、止めても声が終わらず待つ上限を過ぎたとき）も、見張りを止める', async (t) => {
  // [説明, 環境変数]。どちらも process.exit() で終わり finally は動かないので、見張りを止めるのは finishNow() だけ
  const cases = [
    ['SIGTERM を受けた', { FAKE_SIGTERM_AFTER_START: '200' }],
    ['時間の上限で止めても声が終わらず、待つ上限を過ぎた', { FAKE_TIME_LIMIT_MS: '300', FAKE_STOP_GRACE_MS: '300', FAKE_KILL_IGNORED: '1' }],
  ];
  for (const [label, extraEnv] of cases) {
    const env = setup(t);
    const reading = runSpeak(env, 'tab-A', '途中で終わる返事', 10000, extraEnv);
    assert.equal(await reading.exited, 0, label);
    assert.equal(has(env.voiceDir, reading.pid, 'done'), false, `${label}: 最後までは読まない`);
    assert.equal(content(env.voiceDir, reading.pid, 'watcher-killed'), 'SIGKILL', `${label}: 見張りを止める`);
    assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, `${label}: ロックが残らない`);
  }
});

test('思いがけない例外が起きても、何も読まずに終了コード 0 で終わる（例外を外に出すと、終了コードが 1 になる）', async (t) => {
  const env = setup(t);
  const input = JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak>読まない返事</speak>' });
  const reading = startSpeak(env, input, {}, [ACQUIRE_REJECTS]);
  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'started'), false, '読まない');
  assert.equal(fs.existsSync(h.lockDir(env.workDir)), false, 'ロックを残さない');
});

test('使う声のエンジンの見張り役がいれば、読み上げの間つながったままにし、読み終わったら切って、作業が終わったと知らせる', async (t) => {
  // データフォルダは、ソケットのパスの上限（103 バイト）に収まる短い名前にする。声は選ばない（初期の AivisSpeech Engine で読む）
  const env = { ...setup(t, null), dataDir: makeDataDir(t) };
  const engine = await startFakeEngine(t);
  const keeper = await startFakeKeeper(t, env.dataDir, findEngine('aivisspeech'), { hold: ANSWER.send('ready') });
  const input = JSON.stringify({ session_id: 'tab-A', last_assistant_message: '<speak>一文目です。</speak>', cwd: '' });
  // speak.js は Mac として動く（test/fixtures/fake-say.js）ので、Mac のソケットのパスにつなぐ。そのつなぐ先を偽の見張り役に向ける
  const extraEnv = {
    VOICE_REPLY_AIVIS_URL: engine.url,
    FAKE_SOCKET_ROUTES: JSON.stringify(macRoutes(env.dataDir)),
  };
  const started = Date.now();
  const reading = startSpeak(env, input, extraEnv, [SOCKET_ROUTES]);
  assert.equal(await reading.exited, 0);
  assert.equal(has(env.voiceDir, reading.pid, 'osascript'), true, 'エンジンの声で読んだ');
  // hold と end には、返事が終わった時刻（読み上げを始めた時刻）を付ける
  const [{ at: holdAt, ...hold }, { at, ...end }] = keeper.messages;
  assert.deepEqual([hold, end], [{ type: 'hold', session: 'tab-A' }, { type: 'end', session: 'tab-A' }]);
  assert.ok(started <= at && at <= Date.now(), `返事が終わった時刻（${at}）`);
  assert.equal(holdAt, at, 'hold と end に同じ時刻を付ける');
  await h.waitFor(() => keeper.closed.some((message) => message.type === 'hold'), 5000, '読み終わったら hold を切る');
});

test('外した環境変数（VOICE_REPLY_ENGINE、スタイル ID、OS の声の名前）を書いても効かず、選んだ声（current-voice.json）で読む', async (t) => {
  // VOICE_REPLY_ENGINE のほかの、外した環境変数
  const REMOVED = {
    VOICE_REPLY_AIVIS_STYLE: '888753762',
    VOICE_REPLY_VOICEVOX_STYLE: '1',
    VOICE_REPLY_MAC_VOICE: 'Otoya',
    VOICE_REPLY_WIN_VOICE: 'Microsoft Ichiro Desktop',
  };
  // [説明, 選んだ声（null は選んでいない）, VOICE_REPLY_ENGINE, エンジンの声で読むか, エンジンに作らせるスタイル]
  const cases = [
    ['OS の声を選んでいる → aivisspeech と書いても、エンジンに問い合わせずに OS の声', OS_VOICE, 'aivisspeech', false, []],
    ['声を選んでいない → os と書いても、AivisSpeech の初期の声（まお／ノーマル）', null, 'os', true, ['888753760']],
  ];
  for (const [label, voice, engineName, byEngine, styles] of cases) {
    const env = setup(t, voice);
    const engine = await startFakeEngine(t);
    const reading = runSpeak(env, 'tab-A', '一文目です。', 0, { ...aivisEnv(engine), ...REMOVED, VOICE_REPLY_ENGINE: engineName });
    assert.equal(await reading.exited, 0, label);
    assert.equal(has(env.voiceDir, reading.pid, 'osascript'), byEngine, `${label}: エンジンの声で読んだか`);
    assert.equal(has(env.voiceDir, reading.pid, 'started'), !byEngine, `${label}: OS の声で読んだか`);
    const synthesized = engine.requests.filter((request) => request.path === '/synthesis').map(({ speaker }) => speaker);
    assert.deepEqual(synthesized, styles, `${label}: エンジンに作らせたスタイル`);
  }
});
