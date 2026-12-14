/**
 * 声を選ぶ画面の係（scripts/voice-picker.js）を実際に起動するテスト: 命令と答え、エンジンの状態、試し聞きの結果、保存、閉じ方、終わり方
 *   npm test
 *
 * 係は、画面と同じく、子プロセスとして起動し、標準入力に 1 行の JSON で命令を書き、標準出力の答えを読む。
 * 本物の見張り役、エンジン、OS の声、音は使わない（test/fixtures/picker-env.js）。
 * - 見張り役を起動する startEngines()、エンジンを止める keepOnly()、立ち上げ直す restartEngine() は、偽物にして、渡されたものを記録に書く
 * - エンジンの声は、このテストの中で動く偽のエンジン（test/fixtures/fake-engine.js）が答える（エンジンの初期の URL への要求を、偽のエンジンに向ける）
 * - OS の声は偽の say、音は偽の osascript（どの OS でも、Mac として動かす）。m4a を鳴らせるかを聞くテストだけ、再生のプロセスを Windows の鳴らし方にする
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const h = require('./helpers');
const { startFakeEngine, uninstallPath, fail, json, hold } = require('./fixtures/fake-engine');
const aivishub = require('./fixtures/fake-aivishub');
const { findEngine } = require('../scripts/engines/catalog');
const { SpeechQueue } = require('../scripts/lib/speech-queue');
const { readVoice } = require('../scripts/lib/voice-settings');
const { readSpeakPrompt } = require('../scripts/lib/prompts');
const { partialFileOf } = require('../scripts/hub/installer');

const { startFakeAivisHub, hubModel, SEARCH_PATH } = aivishub;

const PICKER = path.join(__dirname, '..', 'scripts', 'voice-picker.js');
const PICKER_ENV = path.join(__dirname, 'fixtures', 'picker-env.js');
const STDOUT_THROWS = path.join(__dirname, 'fixtures', 'stdout-throws.js');
const NO_PROMPT = path.join(__dirname, 'fixtures', 'no-prompt.js');
const RM_FAILS = path.join(__dirname, 'fixtures', 'rm-fails.js');

const AIVISSPEECH = findEngine('aivisspeech');
const VOICEVOX = findEngine('voicevox');

/** 偽の AivisSpeech Engine の声 */
const AIVIS_SPEAKERS = [
  { name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: 888753760 }, { name: 'あまあま', id: 888753761 }] },
];
/** 偽の VOICEVOX ENGINE の声 */
const VOICEVOX_SPEAKERS = [{ name: 'ずんだもん', speaker_uuid: 'fake-zunda', styles: [{ name: 'ノーマル', id: 3, type: 'talk' }] }];
/** 一覧に出る形（engine-voice.js の speakerList()） */
const AIVIS_LISTED = [{ uuid: 'fake-mao', name: 'まお', styles: [{ id: 888753760, name: 'ノーマル' }, { id: 888753761, name: 'あまあま' }] }];
const VOICEVOX_LISTED = [{ uuid: 'fake-zunda', name: 'ずんだもん', styles: [{ id: 3, name: 'ノーマル' }] }];

/** 偽の say -v '?' の出力 */
const SAY_VOICES = 'Kyoko               ja_JP    # こんにちは\nOtoya               ja_JP    # こんにちは\nAlex                en_US    # Hello\n';
const OS_LISTED = [
  { name: 'Kyoko', displayName: 'Kyoko', spokenName: 'Kyoko' },
  { name: 'Otoya', displayName: 'Otoya', spokenName: 'Otoya' },
];

const MAO = { engine: 'aivisspeech', styleId: 888753760 };
const MAO_AMAAMA = { engine: 'aivisspeech', styleId: 888753761 };
const ZUNDA = { engine: 'voicevox', styleId: 3 };
const KYOKO = { engine: 'os', osVoice: 'Kyoko' };
const OTOYA = { engine: 'os', osVoice: 'Otoya' };

/** 試し聞きの文（voice-picker.js の previewText()） */
const previewText = (name) => `こんにちは、${name}です。この声で、Claude Code の返事を読み上げます。作業が終わったときも、この声でお知らせします。`;
const ENABLED_NOTICE = 'Speech: off → on';
/** 一覧にない声を、試し聞きか保存しようとしたときの message */
const NOT_LISTED = 'Not in the list - the engine is not running, or the voice was removed. Reopen.';
const CLOSE_REASON = '声を選ぶ画面を閉じた（選んである声のエンジンのほかは止める）';
const SAVE_REASON = '声を選ぶ画面で、ほかのエンジンの声を選んだ';

/** condition() が true になるまで待つ */
async function until(condition, label, timeoutMs = 10 * 1000) {
  const end = performance.now() + timeoutMs;
  while (!condition() && performance.now() < end) await h.sleep(10);
  assert.ok(condition(), `timed out: ${label}`);
}

/**
 * 係を動かす用意をする（データフォルダ、偽のエンジン）。返すもの:
 *   dataDir, logFile, aivis, voicevox（偽のエンジン）, routes（エンジンの初期の URL から偽のエンジンへの表）
 *   current(voice)  選んだ声（current-voice.json）を置く
 *   disable()       読み上げをオフにする
 */
async function setUp(t, { aivisPlan = {}, voicevoxPlan = {}, aivisSpeakers = AIVIS_SPEAKERS, aivisInstalls = [], aivisModels = [] } = {}) {
  const dataDir = h.makeWorkDir(t);
  const aivis = await startFakeEngine(t, { speakers: aivisSpeakers, plan: aivisPlan, installs: aivisInstalls, models: aivisModels });
  const voicevox = await startFakeEngine(t, { speakers: VOICEVOX_SPEAKERS, plan: voicevoxPlan });
  const ctx = {
    dataDir,
    logFile: path.join(dataDir, 'picker-log.jsonl'),
    aivis,
    voicevox,
    routes: { [`http://127.0.0.1:${AIVISSPEECH.port}`]: aivis.url, [`http://127.0.0.1:${VOICEVOX.port}`]: voicevox.url },
  };
  ctx.current = (voice) => fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(voice));
  ctx.disable = () => fs.writeFileSync(path.join(dataDir, 'disabled'), '');
  ctx.disabled = () => fs.existsSync(path.join(dataDir, 'disabled'));
  /** 係が書いた出来事（test/fixtures/picker-env.js の FAKE_LOG） */
  ctx.log = () => fs.readFileSync(ctx.logFile, 'utf8').split('\n').filter((text) => text !== '').map((text) => JSON.parse(text));
  ctx.events = (name) => ctx.log().filter((entry) => entry.event === name);
  return ctx;
}

/**
 * 係を起動する（args は係の引数。初期値はセッション S1）。返すもの:
 *   answers   届いた答え（届いた順）
 *   send(message)  命令を 1 行の JSON で書く。sendLine(text) は、text をそのまま 1 行で書く
 *   answer(predicate, label)  predicate に合う答えが届くまで待ち、合う答えのうち最後のものを返す
 *   end()     標準入力を閉じる
 *   exited    終わったら、終了コードで resolve する
 */
function startPicker(t, ctx, { env = {}, args = ['S1'], requires = [PICKER_ENV] } = {}) {
  const child = spawn(process.execPath, [...requires.flatMap((fixture) => ['--require', fixture]), PICKER, ...args], {
    env: {
      ...h.envWithoutVoiceReply(),
      CLAUDE_PLUGIN_DATA: ctx.dataDir,
      FAKE_LOG: ctx.logFile,
      FAKE_ROUTES: JSON.stringify(ctx.routes),
      FAKE_OS_VOICES: SAY_VOICES,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const picker = { child, answers: [], stderr: '' };
  readline.createInterface({ input: child.stdout }).on('line', (text) => picker.answers.push(JSON.parse(text)));
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    picker.stderr += chunk;
  });
  child.stdin.on('error', () => {});
  picker.exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  picker.sendLine = (text) => child.stdin.write(`${text}\n`);
  picker.send = (message) => picker.sendLine(JSON.stringify(message));
  picker.end = () => child.stdin.end();
  picker.answer = async (predicate, label) => {
    await until(() => picker.answers.some(predicate), label);
    return picker.answers.filter(predicate).at(-1);
  };
  picker.ofType = (type) => picker.answers.filter((answer) => answer.type === type);
  t.after(() => child.kill());
  return picker;
}

/** 一覧の答えで、どのエンジンも起動し終わり（starting でない）、OS の声の一覧も取り終えた（loading でない）もの */
const settled = (answer) => answer.type === 'list' && answer.engines.every(({ state }) => state !== 'starting') && answer.os.state !== 'loading';
/** 一覧の、エンジンごとの [名前, 状態, 声] */
const engineStates = (list) => list.engines.map(({ engine, state, speakers }) => [engine, state, speakers]);
/** その声の試し聞きの答え */
const previewOf = (voice) => (answer) => answer.type === 'preview' && JSON.stringify(answer.voice) === JSON.stringify(voice);

/**
 * 偽のエンジンの plan に入れる応え（answer）: open() が呼ばれるまで応えずに待ち、そのあとで respond(（plan の応えに渡されるもの）) で応える。
 * 届いたかは received で分かる
 */
function gateWith(respond) {
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  const gate = { received: false, open: () => open() };
  gate.answer = (args) => {
    gate.received = true;
    opened.then(() => respond(args));
  };
  return gate;
}

/** 開いたら、声の一覧（/speakers）を返す門 */
const speakersGate = () =>
  gateWith(({ res, speakers }) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(speakers));
  });

/** 開いたら、ふつうの合成の結果（WAV:（文））を返す門 */
const synthesisGate = () =>
  gateWith(({ res, record }) => {
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.end(Buffer.from(`WAV:${record.query.text}`, 'utf8'));
  });

/** 前もって読み込ませた（/initialize_speaker）スタイル ID（届いた順） */
const initialized = (engine) => engine.requests.filter((request) => request.path === '/initialize_speaker').map(({ speaker }) => speaker);

/** 試し聞きの 1 文目（「こんにちは、（名前）です。」）を作った回数（/audio_query） */
const firstMade = (engine, name) =>
  engine.requests.filter((request) => request.path === '/audio_query' && request.text === `こんにちは、${name}です。`).length;
/** 取っておいた試し聞きの 1 文目の WAV（voices/preview-cache.js の置き場所） */
const cachedWavs = (ctx) =>
  fs.readdirSync(path.join(ctx.dataDir, 'preview-cache'), { recursive: true }).filter((name) => String(name).endsWith('.wav'));
/** 試し聞きを読み始めるまで待った時間（test/fixtures/picker-env.js の sleep のうち、その場で作る声の 150 と、続けて押したときの 300） */
const waits = (ctx) => ctx.events('sleep').map(({ ms }) => ms).filter((ms) => [150, 300].includes(ms));
/** 再生のプロセスを起動した回数と、強制終了した回数 */
const playerCounts = (ctx) => ['spawnPlayer', 'killPlayer'].map((event) => ctx.events(event).length);
/** 読み上げの順番待ちに並んだタブ（lib/speech-queue.js の、タブごとの最新の要求のファイル） */
const latestRequests = (workDir) => fs.readdirSync(workDir).filter((name) => name.startsWith('latest-'));

/** 一覧を頼み、起動し終わるまで待って、その一覧を返す */
async function listSettled(picker) {
  picker.send({ type: 'list' });
  return picker.answer(settled, '一覧');
}

/** close を送り、done を待って、終了コードを返す */
async function closePicker(picker) {
  picker.send({ type: 'close' });
  await picker.answer((answer) => answer.type === 'done', 'done');
  return picker.exited;
}

test('データフォルダが渡されないとき、声を選べない OS では、error を 1 行書いて、すぐに終了コード 0 で終わる', async (t) => {
  // [説明, 環境変数, 答えの message]
  const cases = [
    ['データフォルダがない', { CLAUDE_PLUGIN_DATA: '' }, 'No data folder - Claude Code did not pass the plugin data folder. Update Claude Code.'],
    ['声を選べない OS', { FAKE_PLATFORM: 'linux' }, 'Unsupported OS - voices cannot be picked on this OS.'],
  ];
  for (const [label, env, message] of cases) {
    const ctx = await setUp(t);
    const picker = startPicker(t, ctx, { env });
    assert.equal(await picker.exited, 0, label);
    assert.deepEqual(picker.answers, [{ type: 'error', request: null, message }], label);
  }
});

test('list は、声の一覧を返す。1 回目に表のエンジンを表の順に起動し、エンジンの状態が変わるたびと、OS の声の一覧が取れたときに送り直す。2 回目からは起動しない', async (t) => {
  const ctx = await setUp(t);
  ctx.disable();
  const current = { engine: 'voicevox', speakerUuid: 'fake-zunda', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル', osVoice: 'Kyoko' };
  ctx.current(current);
  const picker = startPicker(t, ctx, { env: { FAKE_STARTS: JSON.stringify({ voicevox: 'not-installed' }) } });
  const list = await listSettled(picker);
  const [first] = picker.answers;
  assert.deepEqual(first, {
    type: 'list',
    enabled: false,
    current,
    engines: [
      { engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'starting', speakers: [] },
      { engine: 'voicevox', displayName: 'VOICEVOX ENGINE', state: 'starting', speakers: [] },
    ],
    os: { state: 'loading', voices: [] },
    hub: null,
    lostVoice: null,
  }, '1 回目は、すぐに答える（起動している途中、一覧を取っている途中）。voice の形では、AivisHub の声は null');
  assert.deepEqual(list, {
    type: 'list',
    enabled: false,
    current,
    engines: [
      { engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: AIVIS_LISTED },
      { engine: 'voicevox', displayName: 'VOICEVOX ENGINE', state: 'not-installed', speakers: [] },
    ],
    os: { state: 'ready', voices: OS_LISTED },
    hub: null,
    lostVoice: null,
  });
  assert.equal(picker.ofType('list').length, 4, '1 回目と、2 つのエンジンと、OS の声の一覧が取れたとき');
  // OS の声の試し聞きを、先に WAV に書いておく
  await until(() => ctx.events('render').length === 2, 'WAV に書く');
  assert.deepEqual(ctx.events('render'), [
    { event: 'render', voice: 'Kyoko', text: previewText('Kyoko') },
    { event: 'render', voice: 'Otoya', text: previewText('Otoya') },
  ]);
  picker.send({ type: 'list' });
  await until(() => picker.ofType('list').length === 5, '2 回目の list');
  assert.deepEqual(picker.answers.at(-1), list, '2 回目は、今の一覧を返す');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(ctx.events('startEngines'), [{ event: 'startEngines', engines: ['aivisspeech', 'voicevox'] }], '起動は 1 回だけ');
});

test('エンジンの状態: ready と running は声の一覧を問い合わせ（返さなければ no-response）、起動しなかったもの（port-in-use、failed、unavailable）はそのまま出す。URL を変えたエンジンは起動せず、その URL に問い合わせる。OS の声の一覧を取れなければ failed', async (t) => {
  // [説明, startEngines() の結果, 環境変数（ctx を受け取る）, 偽のエンジンに向けないエンジン, startEngines() に渡すエンジン, エンジンの状態, OS の声]
  const cases = [
    ['running と port-in-use', { aivisspeech: 'running', voicevox: 'port-in-use' }, () => ({}), [], ['aivisspeech', 'voicevox'], ['ready', 'port-in-use'], 'ready'],
    ['failed と unavailable', { aivisspeech: 'failed', voicevox: 'unavailable' }, () => ({}), [], ['aivisspeech', 'voicevox'], ['failed', 'unavailable'], 'ready'],
    [
      'URL を変えたエンジンと、一覧を返さないエンジン（OS の声の一覧も取れない）',
      {},
      (ctx) => ({ VOICE_REPLY_AIVIS_URL: ctx.aivis.url, FAKE_OS_LIST: 'fail' }),
      ['voicevox'],
      ['voicevox'],
      ['ready', 'no-response'],
      'failed',
    ],
  ];
  for (const [label, starts, env, unrouted, started, states, osState] of cases) {
    const ctx = await setUp(t);
    for (const name of unrouted) delete ctx.routes[`http://127.0.0.1:${findEngine(name).port}`];
    // URL を変えたエンジンは、その URL（偽のエンジン）に問い合わせる
    ctx.routes[ctx.aivis.url] = ctx.aivis.url;
    const picker = startPicker(t, ctx, { env: { FAKE_STARTS: JSON.stringify(starts), ...env(ctx) } });
    const list = await listSettled(picker);
    assert.deepEqual(list.engines.map(({ state }) => state), states, label);
    assert.deepEqual(list.os, { state: osState, voices: h.lookup({ ready: OS_LISTED }, osState, []) }, `${label}: OS の声`);
    assert.equal(await closePicker(picker), 0, label);
    assert.deepEqual(ctx.events('startEngines')[0].engines, started, `${label}: 起動するエンジン`);
  }
});

test('preview は、その声で試し聞きの文を読み、読み終わったら finished で答える（エンジンの声はそのスタイルだけで読み、OS の声は先に書いておいた WAV を鳴らす）', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'preview', voice: MAO_AMAAMA });
  assert.deepEqual(await picker.answer(previewOf(MAO_AMAAMA), 'まお／あまあま'), { type: 'preview', voice: MAO_AMAAMA, result: 'finished' });
  const synthesized = ctx.aivis.requests.filter((request) => request.path === '/audio_query');
  assert.deepEqual(
    synthesized.map(({ speaker, text }) => [speaker, text]),
    [
      ['888753761', 'こんにちは、まおです。'],
      ['888753761', 'この声で、Claude Code の返事を読み上げます。'],
      ['888753761', '作業が終わったときも、この声でお知らせします。'],
    ],
    'キャラクターの名前で名乗り、選んだスタイルだけで読む',
  );
  assert.equal(ctx.events('play').length, 3, '文ごとに鳴らす');
  await until(() => ctx.events('render').length === 2, 'OS の声を WAV に書く');
  picker.send({ type: 'preview', voice: KYOKO });
  assert.equal((await picker.answer(previewOf(KYOKO), 'Kyoko')).result, 'finished');
  assert.deepEqual(ctx.events('play').at(-1), { event: 'play', wav: `WAV:Kyoko:${previewText('Kyoko')}` }, '書いておいた WAV を鳴らす');
  assert.equal(ctx.events('render').length, 2, '書き直さない');
  assert.equal(await closePicker(picker), 0);
});

test('preview の結果: 鳴っている途中に次の preview が来たら stopped、読み始める前（待っている間、合成の途中）に来たら skipped。鳴らし始める前に失敗しても、鳴らし始めてから失敗しても failed', async (t) => {
  // 鳴っている途中と、待っている間
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }) } });
  await listSettled(picker);
  picker.send({ type: 'preview', voice: MAO });
  await until(() => ctx.events('play').length === 1, 'まおが鳴り始める');
  picker.send({ type: 'preview', voice: ZUNDA });
  picker.send({ type: 'preview', voice: KYOKO });
  const results = [];
  for (const voice of [MAO, ZUNDA, KYOKO]) results.push((await picker.answer(previewOf(voice), JSON.stringify(voice))).result);
  assert.deepEqual(results, ['stopped', 'skipped', 'finished']);
  assert.equal(ctx.events('stopPlaying').length, 1, '鳴っている音を止める');
  assert.equal(ctx.voicevox.count('/audio_query'), 0, '待っている間に取りやめた声は、合成しない');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(playerCounts(ctx), [1, 0], '止めたあとも同じ再生のプロセスで鳴らし、閉じるときも強制終了しない');

  // 合成の途中と、失敗
  const failing = await setUp(t, { aivisPlan: { '/synthesis': { 1: hold, 2: fail(500) } } });
  const second = startPicker(t, failing, { env: { FAKE_PLAY: JSON.stringify({ ずんだもん: 'EXIT_AFTER_START' }) } });
  await listSettled(second);
  second.send({ type: 'preview', voice: MAO });
  await until(() => failing.aivis.count('/synthesis') === 1, 'まおを合成し始める');
  second.send({ type: 'preview', voice: ZUNDA });
  assert.equal((await second.answer(previewOf(MAO), 'まお')).result, 'skipped', '合成の途中');
  assert.equal(failing.aivis.aborted.length, 1, '合成の要求を取りやめる');
  assert.equal((await second.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'failed', '鳴らし始めてから失敗した');
  second.send({ type: 'preview', voice: MAO_AMAAMA });
  assert.equal((await second.answer(previewOf(MAO_AMAAMA), 'まお／あまあま')).result, 'failed', '鳴らし始める前に失敗した（エンジンが 500 を返した）');
  assert.equal(await closePicker(second), 0);
  assert.deepEqual(playerCounts(failing), [2, 0], '鳴らしている途中で終わった再生のプロセスだけを、起動し直す');
});

test('stop は、今の試し聞きを止める（鳴っていれば stopped、読み始める前なら skipped）。答えは止めた試し聞きの preview だけで、試し聞きがなければ何も答えない。そのあとも命令を受ける', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }) } });
  await listSettled(picker);
  const answered = picker.answers.length;
  picker.send({ type: 'stop' });
  picker.send({ type: 'preview', voice: MAO });
  await until(() => ctx.events('play').length === 1, 'まおが鳴り始める');
  picker.send({ type: 'stop' });
  assert.equal((await picker.answer(previewOf(MAO), 'まお')).result, 'stopped', '鳴っている途中');
  assert.equal(ctx.events('stopPlaying').length, 1, '鳴っている音を止める');
  picker.send({ type: 'preview', voice: ZUNDA });
  picker.send({ type: 'stop' });
  assert.equal((await picker.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'skipped', '読み始める前');
  assert.equal(ctx.voicevox.count('/audio_query'), 0, '読み始める前に止めた声は、合成しない');
  picker.send({ type: 'preview', voice: KYOKO });
  assert.equal((await picker.answer(previewOf(KYOKO), 'Kyoko')).result, 'finished', '止めたあとも試し聞きを受ける');
  assert.deepEqual(
    picker.answers.slice(answered),
    [
      { type: 'preview', voice: MAO, result: 'stopped' },
      { type: 'preview', voice: ZUNDA, result: 'skipped' },
      { type: 'preview', voice: KYOKO, result: 'finished' },
    ],
    '試し聞きのないときの stop には答えない',
  );
  assert.equal(await closePicker(picker), 0);
});

test('nearby は、焦点の近くのエンジンの声の試し聞きの 1 文目を、裏で作って取っておく（読み込んでいないモデルは先に読み込ませる）。取っておいた声は、試し聞きで作らずに、待たずに鳴らす。OS の声と一覧にない声は用意しない。配列でなければ error', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'nearby', voices: 'ずんだもん' });
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', 'error'), { type: 'error', request: 'nearby', message: 'Invalid request - voices is not an array. Close and reopen.' });
  await until(() => ctx.events('render').length === 2, 'OS の声を WAV に書く');
  picker.send({ type: 'nearby', voices: [KYOKO, { engine: 'voicevox', styleId: 999 }, ZUNDA, MAO] });
  await until(() => firstMade(ctx.voicevox, 'ずんだもん') + firstMade(ctx.aivis, 'まお') === 2, '裏で 1 文目を作る');
  assert.deepEqual([initialized(ctx.voicevox), initialized(ctx.aivis)], [['3'], ['888753760']], '読み込んでいないモデルを、先に読み込ませる');
  for (const [voice, engine, name] of [[ZUNDA, ctx.voicevox, 'ずんだもん'], [MAO, ctx.aivis, 'まお']]) {
    picker.send({ type: 'preview', voice });
    assert.equal((await picker.answer(previewOf(voice), name)).result, 'finished', name);
    assert.equal(firstMade(engine, name), 1, `${name}: 取っておいた 1 文目は作らない`);
  }
  assert.deepEqual(ctx.events('play').slice(0, 1), [{ event: 'play', wav: 'WAV:こんにちは、ずんだもんです。' }], '取っておいた 1 文目を鳴らす');
  assert.equal(cachedWavs(ctx).length, 2);
  assert.equal(ctx.voicevox.requests.some(({ speaker }) => speaker === '999'), false, '一覧にない声は用意しない');
  assert.equal(ctx.events('render').length, 2, 'OS の声は、一覧を取ったときに書いた 2 つのほかに書かない');
  assert.equal(await closePicker(picker), 0);
});

test('close と save のあとは、裏の用意を始めない', async (t) => {
  // [説明, 最後の命令, 読み込ませる声（VOICEVOX ENGINE。save で選んだ声だけ）]
  const cases = [
    ['close', { type: 'close' }, []],
    ['save', { type: 'save', voice: ZUNDA }, ['3']],
  ];
  for (const [label, message, preloaded] of cases) {
    const ctx = await setUp(t);
    const picker = startPicker(t, ctx);
    await listSettled(picker);
    // 1 回の書き込みで送る（係は、裏の用意を始めるまでの PREFETCH_DELAY_MS のうちに、2 つ目を受け取る）
    picker.sendLine(`${JSON.stringify({ type: 'nearby', voices: [ZUNDA, MAO] })}\n${JSON.stringify(message)}`);
    await picker.answer((answer) => answer.type === 'done', `${label}: done`);
    assert.equal(await picker.exited, 0, label);
    assert.deepEqual([initialized(ctx.voicevox), initialized(ctx.aivis)], [preloaded, []], `${label}: 裏では読み込ませない`);
    assert.equal(ctx.voicevox.count('/audio_query') + ctx.aivis.count('/audio_query'), 0, `${label}: 裏では作らない`);
  }
});

test('close に入ったあとに届いたエンジンの声の一覧は、受け取っても送らない', async (t) => {
  // エンジンを止めている間に、声の一覧が届く（エンジンを止め終わるのは、係がその一覧を受け取り終えたあと）
  const closing = speakersGate();
  const ctx = await setUp(t, { aivisPlan: { '/speakers': { 1: closing.answer } } });
  const picker = startPicker(t, ctx, { env: { FAKE_KEEP_ONLY_AFTER_LIST: '1' } });
  picker.send({ type: 'list' });
  await until(() => closing.received, 'AivisSpeech Engine に声の一覧を問い合わせる');
  picker.send({ type: 'close' });
  await until(() => ctx.events('keepOnly').length === 1, 'エンジンを止め始める');
  closing.open();
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  assert.equal(ctx.events('listed').filter((entry) => entry.engine === 'aivisspeech').length, 1, '係が、止めている間に届いた一覧を受け取った');
  assert.equal(picker.ofType('list').some((answer) => answer.engines[0].state === 'ready'), false, '一覧を送らない');
});

test('裏で用意している途中の声の試し聞きが来たら、同じ文を並べて作らずに、裏で作り終わるのを待ってから、取っておいた 1 文目を待たずに鳴らす', async (t) => {
  const gate = synthesisGate();
  const ctx = await setUp(t, { voicevoxPlan: { '/synthesis': { 1: gate.answer } } });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'nearby', voices: [ZUNDA] });
  await until(() => gate.received, '裏で 1 文目を作り始める');
  picker.send({ type: 'preview', voice: ZUNDA });
  // 係は 1 行ずつ順に読むので、次の行の答えが届いたら、試し聞きの命令は受け取り終えている
  picker.sendLine('{');
  await picker.answer((answer) => answer.type === 'error' && answer.request === null, '読めない行');
  assert.deepEqual([firstMade(ctx.voicevox, 'ずんだもん'), picker.ofType('preview')], [1, []], '裏で作り終わるのを待つ（同じ文を作らない）');
  gate.open();
  assert.equal((await picker.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'finished');
  assert.equal(firstMade(ctx.voicevox, 'ずんだもん'), 1, '取っておいた 1 文目を使う');
  assert.deepEqual(ctx.events('play')[0], { event: 'play', wav: 'WAV:こんにちは、ずんだもんです。' });
  assert.deepEqual(waits(ctx), [], 'すぐに鳴らせるので待たない');
  assert.equal(await closePicker(picker), 0);
});

test('裏で用意している途中の声を待っている試し聞きは、止められたら（stop）、裏で作り終わるのを待たずに skipped', async (t) => {
  const gate = synthesisGate();
  const ctx = await setUp(t, { voicevoxPlan: { '/synthesis': { 1: gate.answer } } });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'nearby', voices: [ZUNDA] });
  await until(() => gate.received, '裏で 1 文目を作り始める');
  // 係は、試し聞きを受け取ったその場で、裏で作り終わるのを待ち始める
  picker.send({ type: 'preview', voice: ZUNDA });
  picker.send({ type: 'stop' });
  // 門を開ける前に答えが届くので、裏で作り終わるのを待っていない
  assert.equal((await picker.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'skipped');
  assert.deepEqual([firstMade(ctx.voicevox, 'ずんだもん'), ctx.events('play')], [1, []], '作らず、鳴らさない');
  gate.open();
  assert.equal(await closePicker(picker), 0);
});

test('試し聞きを読み始めるまでの待ち: すぐに鳴らせる声は待たず、その場で作る声は 150ms 待つ。続けて押したとき（前の試し聞きから 300ms のうち）は、どの声も 300ms 待つ', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  await until(() => ctx.events('render').length === 2, 'OS の声を WAV に書く');
  picker.send({ type: 'preview', voice: KYOKO });
  assert.equal((await picker.answer(previewOf(KYOKO), 'Kyoko')).result, 'finished');
  assert.deepEqual(waits(ctx), [], 'すぐに鳴らせる声（書いておいた WAV）は待たない');
  // 続けて押したことにならないよう、前の試し聞きから 300ms より長くあける
  await h.sleep(400);
  picker.send({ type: 'preview', voice: ZUNDA });
  assert.equal((await picker.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'finished');
  assert.deepEqual(waits(ctx), [150], 'その場で作る声は待つ');
  await h.sleep(400);
  // 続けて押した（1 回の書き込みで送るので、どれも前の試し聞きから 300ms のうちに届く）
  picker.sendLine([KYOKO, OTOYA, ZUNDA].map((voice) => JSON.stringify({ type: 'preview', voice })).join('\n'));
  await until(() => picker.ofType('preview').length === 5, '続けて押した 3 つの答え');
  assert.deepEqual(
    picker.ofType('preview').slice(2).map(({ voice, result }) => [voice, result]),
    [[KYOKO, 'skipped'], [OTOYA, 'skipped'], [ZUNDA, 'finished']],
    '1 つ目は、すぐに鳴らせるので待たずに読み始め、2 つ目で止まる。2 つ目は、待っている間に 3 つ目で止まる',
  );
  assert.deepEqual(waits(ctx), [150, 300, 300], '続けて押したときは、すぐに鳴らせる声（Otoya）も、その場で作る声（ずんだもん）も、300ms 待つ');
  assert.equal(await closePicker(picker), 0);
});

test('試し聞きが、止められずに読み上げの順番を取れなかった（同じタブの新しい読み上げに追い越された）ときも、作り終えたことにして、裏の用意を続ける', async (t) => {
  const ctx = await setUp(t);
  const workDir = path.join(ctx.dataDir, 'tmp');
  const reading = new SpeechQueue('S2', workDir);
  assert.equal(await reading.acquire(), true, 'ほかのタブが読んでいる');
  reading.startWatching(() => {});
  t.after(() => reading.release());
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'preview', voice: ZUNDA });
  await until(() => latestRequests(workDir).length === 2, '試し聞きが順番待ちに並ぶ');
  // 同じタブ（S1）の新しい読み上げが並んだ
  new SpeechQueue('S1', workDir).register();
  assert.equal((await picker.answer(previewOf(ZUNDA), 'ずんだもん')).result, 'skipped');
  picker.send({ type: 'nearby', voices: [MAO] });
  await until(() => firstMade(ctx.aivis, 'まお') === 1, '裏の用意を続ける');
  assert.equal(await closePicker(picker), 0);
});

test('一覧にない声（エンジンが動いていない、そのスタイルや OS の声がない）、知らない命令、読めない行には、error で答えて続ける。空の行は読まない', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_STARTS: JSON.stringify({ voicevox: 'not-installed' }) } });
  picker.send({ type: 'preview', voice: MAO });
  await picker.answer((answer) => answer.type === 'error', '起動の前');
  await listSettled(picker);
  const lines = [
    JSON.stringify({ type: 'preview', voice: ZUNDA }),
    JSON.stringify({ type: 'preview', voice: { engine: 'aivisspeech', styleId: 1 } }),
    JSON.stringify({ type: 'preview', voice: { engine: 'os', osVoice: 'Alex' } }),
    JSON.stringify({ type: 'preview', voice: { engine: 'unknown', styleId: 3 } }),
    JSON.stringify({ type: 'preview' }),
    JSON.stringify({ type: 'save', voice: { engine: 'os', osVoice: 'Alex' } }),
    JSON.stringify({ type: 'restart' }),
    '',
    '   ',
    JSON.stringify({}),
    '5',
    'null',
    '{',
  ];
  for (const text of lines) picker.sendLine(text);
  await until(() => picker.ofType('error').length === 12, 'error の答え');
  const unknown = 'Unknown request - the helper may be older than the picker. Close and reopen.';
  const unreadable = { type: 'error', request: null, message: 'Unreadable request - not one line of JSON. Close and reopen.' };
  assert.deepEqual(picker.ofType('error'), [
    { type: 'error', request: 'preview', message: NOT_LISTED },
    ...Array(5).fill({ type: 'error', request: 'preview', message: NOT_LISTED }),
    { type: 'error', request: 'save', message: NOT_LISTED },
    { type: 'error', request: 'restart', message: unknown },
    { type: 'error', request: null, message: unknown },
    { type: 'error', request: null, message: unknown },
    unreadable,
    unreadable,
  ]);
  assert.equal(await closePicker(picker), 0, '続けて命令を受ける');
  assert.equal(picker.ofType('preview').length, 0);
});

test('save（エンジンの声）は、選んだ声を書き、読み上げがオフならオンにして notice を付けて答える。前に選んでいた OS の声を引き継ぎ、その声を前もって読み込ませ、起動を取りやめてから、そのエンジンだけを残して終わる', async (t) => {
  const ctx = await setUp(t);
  ctx.disable();
  ctx.current({ engine: 'os', osVoice: 'Otoya' });
  const picker = startPicker(t, ctx, { env: { FAKE_STARTS: JSON.stringify({ voicevox: 'wait' }) } });
  picker.send({ type: 'list' });
  await picker.answer((answer) => answer.type === 'list' && answer.engines[0].state === 'ready' && answer.os.state === 'ready', 'AivisSpeech Engine が動く');
  const lists = picker.ofType('list').length;
  picker.send({ type: 'save', voice: MAO_AMAAMA });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  const record = { engine: 'aivisspeech', speakerUuid: 'fake-mao', styleId: 888753761, speakerName: 'まお', styleName: 'あまあま', osVoice: 'Otoya' };
  assert.deepEqual(
    picker.answers.slice(lists),
    [{ type: 'save', voice: record, notice: ENABLED_NOTICE, prompt: readSpeakPrompt() }, { type: 'done' }],
    'オンにしたので、要約の指示も渡す。取りやめたエンジンの一覧は送らない',
  );
  assert.deepEqual(readVoice(ctx.dataDir), record);
  assert.equal(ctx.disabled(), false, 'オンにする');
  assert.deepEqual(
    ctx.aivis.requests.filter((request) => request.path === '/initialize_speaker').map(({ speaker }) => speaker),
    ['888753761'],
    '選んだ声を、保存したあとに前もって読み込ませる',
  );
  assert.deepEqual(
    ctx.log().filter(({ event }) => ['abort', 'keepOnly'].includes(event)),
    [{ event: 'abort' }, { event: 'keepOnly', keep: 'aivisspeech', reason: SAVE_REASON }],
  );
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'audio', `preview-${picker.child.pid}`)), false, '書いておいた WAV を消す');
});

test('save（OS の声）は engine: os で書き、オンのままなら notice は null。読み上げにエンジンを使わないので、エンジンを全部止める。前に選んだ声がなければ、エンジンの声の osVoice は null', async (t) => {
  // [説明, 選ぶ声, 書く声, 残すエンジン, 前もって読み込ませる声（保存したあとの選んだ声）]
  const zundaRecord = { engine: 'voicevox', speakerUuid: 'fake-zunda', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル', osVoice: null };
  const cases = [
    ['OS の声', KYOKO, { engine: 'os', osVoice: 'Kyoko' }, null, []],
    ['前に選んだ声がない', ZUNDA, zundaRecord, 'voicevox', ['3']],
  ];
  for (const [label, voice, record, keep, preloaded] of cases) {
    const ctx = await setUp(t);
    const picker = startPicker(t, ctx);
    await listSettled(picker);
    picker.send({ type: 'save', voice });
    await picker.answer((answer) => answer.type === 'done', `${label}: done`);
    assert.deepEqual(picker.ofType('save'), [{ type: 'save', voice: record, notice: null, prompt: null }], `${label}: オンのままなので、要約の指示は渡さない`);
    assert.deepEqual(readVoice(ctx.dataDir), { osVoice: null, ...record }, label);
    assert.deepEqual(ctx.events('keepOnly'), [{ event: 'keepOnly', keep, reason: SAVE_REASON }], label);
    const initialized = [...ctx.aivis.requests, ...ctx.voicevox.requests].filter((request) => request.path === '/initialize_speaker');
    assert.deepEqual(initialized.map(({ speaker }) => speaker), preloaded, `${label}: 前もって読み込ませる`);
    assert.equal(await picker.exited, 0, label);
  }
});

test('save（読み上げをオンにした）で要約の指示を読めないときは、prompt を null にして答える（指示を渡さない。toggle.js と同じ）', async (t) => {
  const ctx = await setUp(t);
  ctx.disable();
  const picker = startPicker(t, ctx, { requires: [PICKER_ENV, NO_PROMPT] });
  await listSettled(picker);
  picker.send({ type: 'save', voice: KYOKO });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.deepEqual(picker.ofType('save'), [{ type: 'save', voice: { engine: 'os', osVoice: 'Kyoko' }, notice: ENABLED_NOTICE, prompt: null }]);
  assert.equal(ctx.disabled(), false, 'オンにする');
  assert.equal(await picker.exited, 0);
});

test('save で書けないときは、error で答えて、画面を開いたままにする（そのあとの命令も受ける）', async (t) => {
  const ctx = await setUp(t);
  // current-voice.json がフォルダなので、置き換えられない
  fs.mkdirSync(path.join(ctx.dataDir, 'current-voice.json', 'x'), { recursive: true });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'save', voice: MAO });
  const error = await picker.answer((answer) => answer.type === 'error', 'error');
  assert.equal(error.request, 'save');
  assert.match(error.message, /^Could not save - .+\. Check that the data folder is writable\.$/);
  const lists = picker.ofType('list').length;
  picker.send({ type: 'list' });
  await until(() => picker.ofType('list').length === lists + 1, '続けて一覧を返す');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(picker.ofType('save'), []);
  assert.deepEqual(ctx.events('keepOnly').map(({ reason }) => reason), [CLOSE_REASON], '閉じたときに 1 回だけ止める');
});

// ---- 声を決めたあとの片付け（前に入れた AivisHub の声を消す、エンジンを立ち上げ直す） ----

/** このプラグインで入れた AivisHub の声（花は前に選んでいた声、空は入れたが選ばなかった声、海はこれから決める声） */
const hubVoice = (digit, name, styleId) => ({ uuid: `${digit.repeat(8)}-0000-4000-8000-000000000000`, speakerUuid: `fake-${digit}`, name, styleId });
const HANA = hubVoice('1', '花', 101);
const SORA = hubVoice('2', '空', 201);
const UMI = hubVoice('3', '海', 301);
const pick = ({ styleId }) => ({ engine: 'aivisspeech', styleId });
const chosenAs = ({ speakerUuid, styleId, name }) => ({ engine: 'aivisspeech', speakerUuid, styleId, speakerName: name, styleName: 'ノーマル', osVoice: null });

/** 片付けで起きたことの名前（test/fixtures/picker-env.js の出来事から） */
const STEP_OF_PATH = {
  '/initialize_speaker': '前もって読み込ませる',
  '/aivm_models': 'モデルの一覧',
  '/synthesis': '短い文を作る',
  ...Object.fromEntries([HANA, SORA, UMI].map(({ uuid, name }) => [uninstallPath(uuid), `${name}を消す`])),
};
const STEP_OF_EVENT = {
  request: (entry) => h.lookup(STEP_OF_PATH, entry.path, null),
  keepOnly: () => 'ほかのエンジンを止める',
  restartEngine: () => '立ち上げ直す',
};
/** 片付けで起きたことを、起きた順に */
const cleanupSteps = (ctx) => ctx.log().map((entry) => h.lookup(STEP_OF_EVENT, entry.event, () => null)(entry)).filter((step) => step !== null);

/**
 * 前に AivisHub の声（花、空、海）を入れて、花を選んで読み上げたあとの用意をする（エンジンは、まおと花のモデルを読み込んである）。
 * options は setUp() に渡す。返すものに足すもの:
 *   recorded()   入れた記録（hub/installed.json）に残っている声の名前
 *   installed()  エンジンに残っている、記録にあった声の名前
 */
async function setUpInstalled(t, options = {}) {
  const voices = [HANA, SORA, UMI];
  const ctx = await setUp(t, {
    aivisSpeakers: [...AIVIS_SPEAKERS, ...voices.map(({ speakerUuid, name, styleId }) => ({ name, speaker_uuid: speakerUuid, styles: [{ name: 'ノーマル', id: styleId }] }))],
    aivisModels: [{ uuid: 'fake-mao-model', speakerUuid: 'fake-mao', isDefault: true }, ...voices],
    ...options,
  });
  for (const styleId of [MAO.styleId, HANA.styleId]) ctx.aivis.loaded.add(String(styleId));
  const recordFile = path.join(ctx.dataDir, 'hub', 'installed.json');
  fs.mkdirSync(path.dirname(recordFile));
  fs.writeFileSync(recordFile, JSON.stringify({ format: 1, models: voices.map(({ uuid, name }) => ({ uuid, name, version: '1.0.0', installedAt: '2026-12-14T00:00:00.000Z' })) }));
  ctx.current(chosenAs(HANA));
  ctx.recorded = () => JSON.parse(fs.readFileSync(recordFile, 'utf8')).models.map(({ name }) => name);
  ctx.installed = () => voices.filter(({ uuid }) => ctx.aivis.models.some((model) => model.uuid === uuid)).map(({ name }) => name);
  return ctx;
}

/** 係を起動して声を決め、終わるまで待つ。一覧のあとに届いた答えを返す */
async function saveAndFinish(t, ctx, voice, env = {}) {
  const picker = startPicker(t, ctx, { env });
  await listSettled(picker);
  const lists = picker.answers.length;
  picker.send({ type: 'save', voice });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  return picker.answers.slice(lists);
}

test('声を決めたあとの片付け: 決めた声を前もって読み込ませ、読めると確かめてから、前に入れた声を消し、ほかのエンジンを止め、最後にエンジンを立ち上げ直す。うまくいったら cleanup は書かない', async (t) => {
  const ctx = await setUpInstalled(t);
  const answers = await saveAndFinish(t, ctx, pick(UMI));
  assert.deepEqual(answers.map(({ type }) => type), ['save', 'done']);
  assert.deepEqual(cleanupSteps(ctx), [
    '前もって読み込ませる',
    'モデルの一覧',
    '短い文を作る',
    '花を消す',
    '空を消す',
    'ほかのエンジンを止める',
    '立ち上げ直す',
  ]);
  assert.deepEqual([ctx.installed(), ctx.recorded()], [['海'], ['海']]);
  const [made] = ctx.aivis.requests.filter((request) => request.path === '/synthesis');
  assert.equal(made.speaker, '301', '決めた声で確かめる');
  assert.deepEqual(ctx.events('play'), [], '鳴らさない');
  assert.deepEqual(ctx.events('restartEngine'), [
    { event: 'restartEngine', engine: 'aivisspeech', reason: '声を選ぶ画面で声を決めたので、使わない声のモデルの分のメモリを空けるために立ち上げ直す' },
  ]);
  assert.equal(readVoice(ctx.dataDir).speakerName, '海');
});

test('片付けで、どの声に決めても、前に入れた声のうち決めた声でないものを消す。立ち上げ直すのは、このプラグインが起動したエンジンの声に決めて、ほかのモデルを読み込んであるときだけ', async (t) => {
  // [説明, 決める声, startEngines() の結果, ほかのモデルを読み込んであるか, エンジンに残る声, 立ち上げ直す数]
  const cases = [
    ['AivisHub の声', pick(UMI), {}, true, ['海'], 1],
    ['初めから入っている声', MAO, {}, true, [], 1],
    ['決めた声のほかを読み込んでいない', pick(UMI), {}, false, ['海'], 0],
    ['利用者が起動したエンジン', pick(UMI), { aivisspeech: 'running' }, true, ['海'], 0],
    ['OS の声', KYOKO, {}, true, [], 0],
    ['VOICEVOX ENGINE の声', ZUNDA, {}, true, [], 0],
  ];
  for (const [label, voice, starts, hasOthers, installed, restarts] of cases) {
    const ctx = await setUpInstalled(t);
    h.lookup({ false: () => ctx.aivis.loaded.clear() }, String(hasOthers), () => {})();
    const answers = await saveAndFinish(t, ctx, voice, { FAKE_STARTS: JSON.stringify(starts) });
    assert.deepEqual(answers.map(({ type }) => type), ['save', 'done'], label);
    assert.deepEqual([ctx.installed(), ctx.recorded()], [installed, installed], label);
    assert.equal(ctx.events('restartEngine').length, restarts, label);
  }
});

test('前に入れた声がなくても、ほかのモデルを読み込んであれば、決めたあとに立ち上げ直す。立ち上げ直さない声に決めたときは、モデルの一覧も取らない', async (t) => {
  // [説明, 決める声, 起きたこと]
  const cases = [
    ['AivisHub の声', pick(UMI), ['前もって読み込ませる', 'モデルの一覧', 'ほかのエンジンを止める', '立ち上げ直す']],
    ['VOICEVOX ENGINE の声', ZUNDA, ['前もって読み込ませる', 'ほかのエンジンを止める']],
    ['OS の声', KYOKO, ['ほかのエンジンを止める']],
  ];
  for (const [label, voice, steps] of cases) {
    const ctx = await setUpInstalled(t);
    fs.rmSync(path.join(ctx.dataDir, 'hub'), { recursive: true });
    const answers = await saveAndFinish(t, ctx, voice);
    assert.deepEqual(answers.map(({ type }) => type), ['save', 'done'], label);
    assert.deepEqual(cleanupSteps(ctx), steps, label);
    assert.deepEqual(ctx.installed(), ['花', '空', '海'], `${label}: 記録にない声は消さない`);
  }
});

test('前の声を消せなかったときと、エンジンを立ち上げ直せなかったときは、save と done の間に cleanup を書く', async (t) => {
  const refused = { aivisPlan: { [uninstallPath(HANA.uuid)]: { other: json(403, { detail: '無効化されています' }) } } };
  const cannotSpeak = { aivisPlan: { '/synthesis': { other: fail(500) } } };
  const FAILED = { names: ['花'], reason: 'failed', detail: 'engine returned HTTP 403: 無効化されています' };
  const unconfirmed = (names) => ({ names, reason: 'unconfirmed', detail: null });
  const notReady = { names: [], reason: 'unchecked', detail: 'AivisSpeech Engine is not ready on this PC' };
  const ENGINE = 'AivisSpeech Engine';
  // [説明, 用意（setUp() の options）, 決める声, 環境変数, cleanup の kept, cleanup の restartFailed, エンジンに残る声]
  const cases = [
    ['消せない', refused, pick(UMI), {}, FAILED, null, ['花', '海']],
    ['立ち上げ直せない', {}, pick(UMI), { FAKE_RESTART: 'fail' }, null, ENGINE, ['海']],
    ['どちらも', refused, pick(UMI), { FAKE_RESTART: 'fail' }, FAILED, ENGINE, ['花', '海']],
    ['決めた声で読めない', cannotSpeak, pick(UMI), {}, unconfirmed(['花', '空']), null, ['花', '空', '海']],
    ['決めた OS の声で読めない', {}, KYOKO, { FAKE_OS_RENDER: 'fail' }, unconfirmed(['花', '空', '海']), null, ['花', '空', '海']],
    ['エンジンが動いていない', {}, KYOKO, { FAKE_STARTS: JSON.stringify({ aivisspeech: 'failed' }) }, notReady, null, ['花', '空', '海']],
  ];
  for (const [label, options, voice, env, kept, restartFailed, installed] of cases) {
    const ctx = await setUpInstalled(t, options);
    const answers = await saveAndFinish(t, ctx, voice, env);
    assert.deepEqual(answers.map(({ type }) => type), ['save', 'cleanup', 'done'], label);
    assert.deepEqual(answers[1], { type: 'cleanup', kept, restartFailed }, label);
    assert.deepEqual([ctx.installed(), ctx.recorded()], [installed, installed], label);
  }
});

test('声を決めずに閉じたとき（close、標準入力が閉じた）は、モデルの一覧を取らず、声を消さず、エンジンを立ち上げ直さない', async (t) => {
  for (const finish of [(picker) => picker.send({ type: 'close' }), (picker) => picker.end()]) {
    const ctx = await setUpInstalled(t);
    const picker = startPicker(t, ctx);
    await listSettled(picker);
    finish(picker);
    await picker.answer((answer) => answer.type === 'done', 'done');
    assert.equal(await picker.exited, 0);
    assert.deepEqual(cleanupSteps(ctx), ['ほかのエンジンを止める']);
    assert.deepEqual([ctx.installed(), ctx.recorded(), picker.ofType('cleanup')], [['花', '空', '海'], ['花', '空', '海'], []]);
  }
});

/** 同じタブ（S1）が読み上げている途中にする。返すもの: stops（止めるよう言われたわけ）、release()（読み終わる） */
async function startReading(t, ctx) {
  const reading = new SpeechQueue('S1', path.join(ctx.dataDir, 'tmp'));
  assert.equal(await reading.acquire(), true);
  const stops = [];
  reading.startWatching((reason) => stops.push(reason));
  t.after(() => reading.release());
  return { stops, release: () => reading.release() };
}

test('前の声を消すのは、読み上げ（同じタブのものも）が終わってから。止めずに待ち、消している間は、ほかの読み上げを始めさせない。消し終えたら順番を返す', async (t) => {
  const gate = gateWith(({ res }) => res.writeHead(204).end());
  const ctx = await setUpInstalled(t, { aivisPlan: { [uninstallPath(HANA.uuid)]: { other: gate.answer } } });
  const reading = await startReading(t, ctx);
  // 待つ上限（60 秒）の 5 秒前まで時計を進めても、まだ待つ
  const picker = startPicker(t, ctx, { env: { FAKE_CLOCK_AHEAD_MS: '55000' } });
  await listSettled(picker);
  picker.send({ type: 'save', voice: pick(UMI) });
  await until(() => cleanupSteps(ctx).includes('短い文を作る'), '読めるかを確かめる');
  await h.sleep(800);
  assert.deepEqual([gate.received, reading.stops], [false, []], '読み終わるまで消さず、読み上げを止めない');
  reading.release();
  await until(() => gate.received, '消し始める');
  const stateFile = path.join(ctx.dataDir, 'tmp', 'state');
  const owner = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const { beatAt } = owner();
  assert.equal(owner().session, `voice-picker-cleanup-${picker.child.pid}`);
  await until(() => owner().beatAt > beatAt, '消している間、順番を持っていることを書き続ける');
  gate.open();
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  assert.deepEqual(fs.readdirSync(path.join(ctx.dataDir, 'tmp')).filter((name) => ['lock', 'state'].includes(name)), [], '順番を返す');
  assert.deepEqual(picker.ofType('cleanup'), []);
});

test('前の声を消している間に順番を失っても（生存の合図が途切れて、ほかのタブが取った）、消し終える。ほかのタブの順番は返さない', async (t) => {
  const gate = gateWith(({ res }) => res.writeHead(204).end());
  const ctx = await setUpInstalled(t, { aivisPlan: { [uninstallPath(HANA.uuid)]: { other: gate.answer } } });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'save', voice: pick(UMI) });
  await until(() => gate.received, '消し始める');
  // ほかのタブが取った（持ち主の state を、ほかのタブのものに置き換える）。係が合図を書き直すのと重なって、戻されるか、置き換えられない
  // （Windows）ことがあるので、係が気づくまで（合図を書き直す間隔は 500 ミリ秒）置き換え続ける
  const stateFile = path.join(ctx.dataDir, 'tmp', 'state');
  const other = { requestId: 'other', session: 'S2', beatAt: Date.now() };
  const takeOver = () => {
    try {
      fs.writeFileSync(`${stateFile}.other`, JSON.stringify(other));
      fs.renameSync(`${stateFile}.other`, stateFile);
    } catch {
      // 係が読んでいる途中。次に置き換える
    }
  };
  const owner = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  for (const wait of Array(70).fill(10)) {
    takeOver();
    await h.sleep(wait);
  }
  await h.sleep(700);
  assert.deepEqual(owner(), other, '取られたことに気づいたら、合図を書かない');
  gate.open();
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  assert.deepEqual([ctx.recorded(), picker.ofType('cleanup'), owner()], [['海'], [], other]);
});

test('読み上げが 60 秒たっても終わらないとき、順番待ちのファイルを書けないときは、前の声を消さずに cleanup で知らせる（読み上げは止めない）', async (t) => {
  const kept = { names: ['花', '空'], reason: 'reading', detail: null };
  const ctx = await setUpInstalled(t);
  const reading = await startReading(t, ctx);
  const [, cleanup] = await saveAndFinish(t, ctx, pick(UMI), { FAKE_CLOCK_AHEAD_MS: '60000' });
  assert.deepEqual(cleanup, { type: 'cleanup', kept, restartFailed: null });
  assert.deepEqual([ctx.installed(), reading.stops], [['花', '空', '海'], []]);

  const unwritable = await setUpInstalled(t);
  fs.writeFileSync(path.join(unwritable.dataDir, 'tmp'), '');
  const answers = await saveAndFinish(t, unwritable, pick(UMI));
  assert.deepEqual(answers[1], { type: 'cleanup', kept, restartFailed: null });
  assert.deepEqual(unwritable.installed(), ['花', '空', '海']);
});

test('裏で試し聞きを用意している途中に決めたら、その用意が終わってから片付ける', async (t) => {
  const gate = synthesisGate();
  const ctx = await setUpInstalled(t, { aivisPlan: { '/synthesis': { 1: gate.answer } } });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'nearby', voices: [pick(HANA)] });
  await until(() => gate.received, '裏で花の試し聞きを作り始める');
  picker.send({ type: 'save', voice: pick(UMI) });
  await until(() => initialized(ctx.aivis).includes('301'), '決めた声を前もって読み込ませる');
  await h.sleep(300);
  assert.equal(ctx.aivis.count('/aivm_models'), 0, '用意が終わるまで、片付けない');
  gate.open();
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  assert.deepEqual([ctx.installed(), picker.ofType('cleanup')], [['海'], []]);
});

// ---- 選んでいた声がなくなったとき ----

const LOST_LINE = 'Voice: 花 (ノーマル) was removed - switched to まお (ノーマル). Pick another.';
const lostVoiceFile = (ctx) => path.join(ctx.dataDir, 'lost-voice.json');

test('選んでいた声がエンジンになければ、初期の声に戻して、一覧に 1 行（lostVoice）を添える。画面を開いている間は添え続け、開き直したら添えない', async (t) => {
  const ctx = await setUp(t);
  ctx.current(chosenAs(HANA));
  const picker = startPicker(t, ctx);
  const list = await listSettled(picker);
  assert.equal(picker.answers[0].lostVoice, null, 'エンジンの声の一覧を取るまでは、分からない');
  assert.deepEqual([list.lostVoice, list.current.speakerName], [LOST_LINE, 'まお']);
  const lists = picker.ofType('list').length;
  picker.send({ type: 'list' });
  await until(() => picker.ofType('list').length === lists + 1, '2 回目の list');
  assert.equal(picker.answers.at(-1).lostVoice, LOST_LINE);
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(lostVoiceFile(ctx), 'utf8')).places, ['session'], 'セッションの始めには、まだ出していない');

  const reopened = startPicker(t, ctx);
  assert.equal((await listSettled(reopened)).lostVoice, null);
  assert.equal(await closePicker(reopened), 0);
});

test('読み上げのときに書いた知らせは、1 回目の一覧から添える。声を決めたら、まだ出していない知らせも消す', async (t) => {
  const ctx = await setUp(t);
  const notice = { lost: { speakerName: '花', styleName: 'ノーマル' }, restored: { speakerName: 'まお', styleName: 'ノーマル' }, places: ['session', 'picker'] };
  fs.writeFileSync(lostVoiceFile(ctx), JSON.stringify(notice));
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  assert.equal(picker.answers[0].lostVoice, LOST_LINE);
  picker.send({ type: 'save', voice: MAO_AMAAMA });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await picker.exited, 0);
  assert.equal(fs.existsSync(lostVoiceFile(ctx)), false, 'セッションの始めにも、もう出さない');
});

test('close と、標準入力が閉じたときは、選んである声で読み上げに使うエンジンだけを残して、done を書いて終わる（オン・オフは変えない）', async (t) => {
  const zunda = { engine: 'voicevox', speakerUuid: 'fake-zunda', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル' };
  // [説明, 選んである声, 環境変数, 終わらせ方, 残すエンジン]
  const cases = [
    ['VOICEVOX の声を選んである（close）', zunda, {}, (picker) => picker.send({ type: 'close' }), 'voicevox'],
    ['OS の声を選んである（標準入力が閉じた）', { engine: 'os', osVoice: 'Kyoko' }, {}, (picker) => picker.end(), null],
    ['声を選んでいない（初期のエンジン）', null, {}, (picker) => picker.end(), 'aivisspeech'],
    ['外した VOICE_REPLY_ENGINE を書いても、選んである声で決める', { engine: 'os', osVoice: 'Kyoko' }, { VOICE_REPLY_ENGINE: 'voicevox' }, (picker) => picker.send({ type: 'close' }), null],
  ];
  for (const [label, current, env, finish, keep] of cases) {
    const ctx = await setUp(t);
    ctx.disable();
    h.lookup({ null: () => {} }, String(current), () => ctx.current(current))();
    const picker = startPicker(t, ctx, { env: { FAKE_STARTS: JSON.stringify({ voicevox: 'wait' }), ...env } });
    picker.send({ type: 'list' });
    await picker.answer((answer) => answer.type === 'list' && answer.os.state === 'ready', `${label}: 一覧`);
    finish(picker);
    await picker.answer((answer) => answer.type === 'done', `${label}: done`);
    assert.equal(await picker.exited, 0, label);
    assert.deepEqual(
      ctx.log().filter(({ event }) => ['abort', 'keepOnly'].includes(event)),
      [{ event: 'abort' }, { event: 'keepOnly', keep, reason: CLOSE_REASON }],
      `${label}: 起動を取りやめてから止める`,
    );
    assert.equal(ctx.disabled(), true, `${label}: オフのまま`);
  }
});

test('save と close のときに試し聞きの途中なら止める（鳴っていれば stopped、読み始める前なら skipped）。片付けの間に届いた一覧の変化は送らない', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }) } });
  await listSettled(picker);
  picker.send({ type: 'preview', voice: MAO });
  await until(() => ctx.events('play').length === 1, 'まおが鳴り始める');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(picker.answers.slice(-2), [{ type: 'preview', voice: MAO, result: 'stopped' }, { type: 'done' }]);

  // 読み始める前の close。OS の声の一覧は、片付けている間（起動を取りやめたあと、エンジンを止め終える前）に届く
  const waiting = await setUp(t);
  const second = startPicker(t, waiting, { env: { FAKE_OS_LIST_AFTER_ABORT: '1', FAKE_KEEP_ONLY_MS: '1000' } });
  second.send({ type: 'list' });
  await second.answer((answer) => answer.type === 'list' && answer.engines.every(({ state }) => state === 'ready'), 'エンジンが動く');
  second.send({ type: 'preview', voice: ZUNDA });
  assert.equal(await closePicker(second), 0);
  assert.deepEqual(second.answers.slice(-2), [{ type: 'preview', voice: ZUNDA, result: 'skipped' }, { type: 'done' }]);
  assert.equal(second.ofType('list').some((answer) => answer.os.state !== 'loading'), false, 'OS の声の一覧は送らない');
  assert.deepEqual(waiting.events('render'), [], '片付けのあとは、WAV に書かない');
});

test('試し聞きは、そのタブの読み上げとして順番を待つ。同じタブの読み上げが来たら止め（stopped）、ほかのタブの読み上げの途中なら、読み終わるまで待つ。セッションがないときは、どのタブとも違うものとして待つ', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }) } });
  await listSettled(picker);
  picker.send({ type: 'preview', voice: MAO });
  await until(() => ctx.events('play').length === 1, 'まおが鳴り始める');
  // 同じタブ（S1）の読み上げが、順番待ちに並んだ
  new SpeechQueue('S1', path.join(ctx.dataDir, 'tmp')).register();
  assert.equal((await picker.answer(previewOf(MAO), 'まお')).result, 'stopped');
  assert.equal(await closePicker(picker), 0);

  const other = await setUp(t);
  const reading = new SpeechQueue('S1', path.join(other.dataDir, 'tmp'));
  assert.equal(await reading.acquire(), true, 'ほかのタブが読んでいる');
  const second = startPicker(t, other, { args: [] });
  await listSettled(second);
  second.send({ type: 'preview', voice: KYOKO });
  await h.sleep(800);
  assert.deepEqual([second.ofType('preview'), other.events('play')], [[], []], '読み終わるまで鳴らさない');
  reading.release();
  assert.equal((await second.answer(previewOf(KYOKO), 'Kyoko')).result, 'finished');
  assert.equal(await closePicker(second), 0);
});

test('ほかのタブの読み上げを待っている試し聞きは、save と close で待つのをやめ（skipped）、その読み上げが終わるのを待たずに答える', async (t) => {
  // [命令, 最後に届く答えの種類]
  const cases = [
    [{ type: 'save', voice: KYOKO }, ['preview', 'save', 'done']],
    [{ type: 'close' }, ['preview', 'done']],
  ];
  for (const [message, types] of cases) {
    const ctx = await setUp(t);
    const workDir = path.join(ctx.dataDir, 'tmp');
    const reading = new SpeechQueue('S2', workDir);
    assert.equal(await reading.acquire(), true, 'ほかのタブが読んでいる');
    // 生存の合図を書き直し続ける（書かないと、STALE_AFTER_MS（3 秒）で持ち主がいないとみなされ、ロックを片付けられる）
    reading.startWatching(() => {});
    t.after(() => reading.release());
    const picker = startPicker(t, ctx);
    await listSettled(picker);
    picker.send({ type: 'preview', voice: KYOKO });
    await h.sleep(800); // 試し聞きが、ほかのタブの読み上げが終わるのを待ち始める
    picker.send(message);
    await picker.answer((answer) => answer.type === 'done', `${message.type}: done`);
    const owner = JSON.parse(fs.readFileSync(path.join(workDir, 'state'), 'utf8'));
    assert.equal(owner.session, 'S2', `${message.type}: 答えたときも、ほかのタブが読んでいる（読み終わるのを待っていない）`);
    assert.deepEqual(picker.answers.slice(-types.length).map((answer) => answer.type), types, message.type);
    assert.equal(picker.answers.find(previewOf(KYOKO)).result, 'skipped', message.type);
    assert.deepEqual(ctx.events('play'), [], `${message.type}: 鳴らさない`);
    assert.equal(await picker.exited, 0, message.type);
  }
});

test('順番待ちのファイルを書けないときは、試し聞きは failed', async (t) => {
  const ctx = await setUp(t);
  fs.writeFileSync(path.join(ctx.dataDir, 'tmp'), '');
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  picker.send({ type: 'preview', voice: KYOKO });
  assert.equal((await picker.answer(previewOf(KYOKO), 'Kyoko')).result, 'failed');
  assert.equal(await closePicker(picker), 0);
});

test('シグナル（SIGTERM）を受けたら、試し聞きの声を止め、書いておいた WAV を消して、すぐに終わる（エンジンを止めるのは、見張り役の時間に任せる）', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_PLAY: JSON.stringify({ Kyoko: 'HOLD' }), FAKE_SIGTERM_ON_PLAY: '1' } });
  await listSettled(picker);
  await until(() => ctx.events('render').length === 2, 'WAV に書く');
  const previewDir = path.join(ctx.dataDir, 'audio', `preview-${picker.child.pid}`);
  assert.equal(fs.existsSync(previewDir), true);
  picker.send({ type: 'preview', voice: KYOKO });
  assert.equal(await picker.exited, 0);
  assert.equal(ctx.events('stopPlaying').length, 1, '試し聞きの声を止める');
  assert.deepEqual(playerCounts(ctx), [1, 0], '再生のプロセスは強制終了しない（標準入力が閉じて、自分で終わる）');
  assert.equal(fs.existsSync(previewDir), false, '書いておいた WAV を消す');
  assert.deepEqual([picker.ofType('preview'), picker.ofType('done'), ctx.events('keepOnly')], [[], [], []], '答えを書かず、エンジンも止めない');
});

test('標準出力に error が起きても（画面が先に閉じた）落ちない。思いがけない失敗（標準出力に書くと例外）では、何も書かずに終了コード 0 で終わる', async (t) => {
  const ctx = await setUp(t);
  const picker = startPicker(t, ctx, { env: { FAKE_STDOUT_ERROR: '1' } });
  await listSettled(picker);
  assert.equal(await closePicker(picker), 0);

  const throwing = await setUp(t);
  const failed = startPicker(t, throwing, { env: { CLAUDE_PLUGIN_DATA: '' }, requires: [PICKER_ENV, STDOUT_THROWS] });
  assert.equal(await failed.exited, 0);
  assert.deepEqual([failed.answers, failed.stderr], [[], '']);
});

/** AivisHub の本物の場所（catalog.js の hub。試し聞きの音声は assets） */
const HUB_API = 'https://api.aivis-project.com';
const HUB_ASSETS = 'https://assets.aivis-project.com';
const HUB_PAGE = 'https://hub.aivis-project.com/aivm-models';

/**
 * 偽の AivisHub（test/fixtures/fake-aivishub.js）を立て、係の AivisHub への要求（一覧の API と、試し聞きの音声）を、そこに届ける
 * （test/fixtures/picker-env.js の FAKE_ROUTES。startPicker() の前に呼ぶ）
 */
async function withFakeHub(t, ctx, options) {
  const hub = await startFakeAivisHub(t, options);
  Object.assign(ctx.routes, { [HUB_API]: hub.url, [HUB_ASSETS]: hub.url });
  return hub;
}

/** AivisHub の答えのモデル（話者 1 人。styles は [名前, 試し聞きの音声の path か null]） */
const hubVoiceModel = (uuid, name, downloads, speakerUuid, styles) =>
  hubModel({ uuid, name, downloads, speakers: [{ uuid: speakerUuid, name, styles: styles.map(([style, sample]) => ({ name: style, audio: h.lookup({ null: null }, String(sample), `${HUB_ASSETS}${sample}`) })) }] });

/** 偽の AivisHub の声。まおは、偽の AivisSpeech Engine に入っている声（話者の UUID が fake-mao） */
const HUB_MODELS = [
  hubVoiceModel('model-mao', 'まお', 999, 'fake-mao', [['ノーマル', '/samples/mao.wav']]),
  hubVoiceModel('model-aoi', 'あおい', 5, 'spk-aoi', [['ノーマル', '/samples/aoi.wav'], ['ささやき', null], ['こわれた', '/samples/broken.wav']]),
  hubVoiceModel('model-beni', 'べに', 50, 'spk-beni', [['ノーマル', '/samples/beni.m4a']]),
];
const HUB_SAMPLES = { '/samples/aoi.wav': Buffer.from('SAMPLE:aoi'), '/samples/beni.m4a': Buffer.from('SAMPLE:beni') };
/** 一覧の答えの hub の voices（入っているまおを除き、DL された回数の多い順） */
const hubListed = (uuid, name, styles) => ({
  uuid,
  name,
  pageUrl: `${HUB_PAGE}/${uuid}`,
  size: 250_000_000,
  version: '1.0.0',
  licenseType: 'ACML 1.0',
  licenseText: null,
  nonCommercial: false,
  points: [],
  unknownCustom: false,
  styles: styles.map(([style, hasSample], id) => ({ id, name: style, hasSample })),
});
const HUB_LISTED = [
  hubListed('model-beni', 'べに', [['ノーマル', true]]),
  hubListed('model-aoi', 'あおい', [['ノーマル', true], ['ささやき', false], ['こわれた', true]]),
];
const HUB_AOI = { engine: 'hub', model: 'model-aoi', style: 0 };
const HUB_BENI = { engine: 'hub', model: 'model-beni', style: 0 };
const HUB_NOT_LISTED = 'No preview - not in the AivisHub list, or it has no sample. Reopen.';

/** 一覧の答えで、エンジンと OS の声に加えて、AivisHub の声も取り終えた（loading でない）もの */
const hubSettled = (answer) => settled(answer) && answer.hub.state !== 'loading';
/** 取っておいた AivisHub の一覧（hub/models.js の models.json）を置く */
const placeHubCache = (ctx, models, fetchedAt) => {
  fs.mkdirSync(path.join(ctx.dataDir, 'hub'), { recursive: true });
  fs.writeFileSync(path.join(ctx.dataDir, 'hub', 'models.json'), JSON.stringify({ format: 2, fetchedAt: new Date(fetchedAt).toISOString(), models }));
};
/** 取っておく形のモデル（hub/models.js の「モデルの形」） */
const keptModel = (uuid, name, speakerUuid) => ({
  uuid,
  name,
  category: 'voice',
  downloads: 1,
  size: 250_000_000,
  version: '1.0.0',
  licenseType: 'ACML 1.0',
  licenseText: null,
  speakerUuids: [speakerUuid],
  styles: [{ name: 'ノーマル', sampleUrl: `${HUB_ASSETS}/samples/aoi.wav` }],
});
const searchesOf = (hub) => hub.requests.filter((request) => request.path === SEARCH_PATH).length;

test('fullvoice の形の list は、まだ入っていない AivisHub の声（hub）も返す。1 回目は取っている途中（loading）で、取れたら送り直す。入っている声は除き、DL された回数の多い順に並べ、取った一覧は取っておく', async (t) => {
  const ctx = await setUp(t);
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'] });
  picker.send({ type: 'list' });
  const list = await picker.answer(hubSettled, 'AivisHub の一覧');
  assert.deepEqual(picker.answers[0].hub, { engine: 'aivisspeech', state: 'loading', line: null, voices: [] }, '1 回目は、取っている途中');
  assert.deepEqual(list.hub, { engine: 'aivisspeech', state: 'ready', line: null, voices: HUB_LISTED });
  assert.deepEqual(engineStates(list)[0], ['aivisspeech', 'ready', AIVIS_LISTED], 'エンジンの欄は、voice の形と同じ');
  assert.deepEqual(hub.requests, [{ path: SEARCH_PATH, page: 1 }], '一覧を 1 ページ（30 件ずつ）だけ問い合わせ、試し聞きの音声は落とさない');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'hub', 'models.json'), 'utf8')).models.length, 3, '取った一覧は、データフォルダの hub/models.json に取っておく');
  assert.equal(await closePicker(picker), 0);
});

test('fullvoice の形の hub の state: エンジンの起動を待つ間は loading。取っておいた一覧が新しければ問い合わせない。取れなければ failed（古い一覧があれば、それと 1 行）。エンジンが動いていなければ unavailable', async (t) => {
  const gate = speakersGate();
  const ctx = await setUp(t, { aivisPlan: { '/speakers': { 1: gate.answer } } });
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS });
  placeHubCache(ctx, [keptModel('model-cached', '取っておいた声', 'spk-cached')], Date.now());
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'] });
  picker.send({ type: 'list' });
  // 1 回目、AivisHub の一覧、OS の声の一覧、VOICEVOX ENGINE の 4 回。AivisSpeech Engine は声の一覧を待っている
  await until(() => picker.ofType('list').length === 4, 'AivisSpeech Engine のほかを取り終える');
  assert.deepEqual(picker.ofType('list').map((answer) => [answer.engines[0].state, answer.hub.state]), Array(4).fill(['starting', 'loading']), 'AivisHub の一覧を取り終えても、エンジンの起動を待つ');
  gate.open();
  const cached = await picker.answer(hubSettled, '取っておいた一覧');
  assert.deepEqual(cached.hub.voices.map(({ name }) => name), ['取っておいた声']);
  assert.equal(searchesOf(hub), 0, '取っておいた一覧が新しいので、問い合わせない');
  assert.equal(await closePicker(picker), 0);

  // [説明, 一覧の API の応え, 取っておいた一覧を取った時刻, 起動の結果, hub の state, line, 声の名前, あおいの試し聞きの答え]
  // 試し聞きの答え: 一覧を取れなかったときは、一覧にない声なので error。ほかは、音声を落とそうとして（偽の AivisHub に音声がないので）failed
  const stale = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const cases = [
    ['取れない', aivishub.fail(500), null, {}, 'failed', 'AivisHub list: failed to load - HTTP 500. Check your network and reopen.', [], 'error'],
    [
      '取れないが、古い一覧がある',
      aivishub.fail(500),
      stale,
      {},
      'ready',
      `AivisHub list: failed to load - showing the list from ${new Date(stale).toLocaleDateString('sv-SE')}.`,
      ['あおい'],
      'preview',
    ],
    ['エンジンが入っていない', null, null, { aivisspeech: 'not-installed' }, 'unavailable', null, [], 'preview'],
  ];
  for (const [label, answer, fetchedAt, starts, state, line, names, previewReply] of cases) {
    const each = await setUp(t);
    await withFakeHub(t, each, { models: HUB_MODELS, plan: h.lookup({ null: {} }, String(answer), { [SEARCH_PATH]: answer }) });
    h.lookup({ null: () => {} }, String(fetchedAt), () => placeHubCache(each, [keptModel('model-aoi', 'あおい', 'spk-aoi')], fetchedAt))();
    const run = startPicker(t, each, { args: ['S1', 'fullvoice'], env: { FAKE_STARTS: JSON.stringify(starts) } });
    run.send({ type: 'list' });
    const { hub: result } = await run.answer(hubSettled, label);
    assert.deepEqual([result.state, result.line, result.voices.map(({ name }) => name)], [state, line, names], label);
    run.send({ type: 'preview', voice: HUB_AOI });
    const reply = await run.answer((message) => message.type === 'preview' || message.type === 'error', `${label}: 試し聞き`);
    assert.deepEqual([reply.type, reply.result ?? reply.message], [previewReply, h.lookup({ error: HUB_NOT_LISTED }, previewReply, 'failed')], `${label}: 試し聞き`);
    assert.equal(await closePicker(run), 0, label);
  }
});

test('AivisHub の声の preview は、AivisHub の試し聞きの音声を落として取っておき、ほかの試し聞きと同じ再生のプロセスで鳴らす（2 回目からは落とさない）。音声のない、一覧にない声は error。落とせなければ failed', async (t) => {
  const ctx = await setUp(t);
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'] });
  picker.send({ type: 'list' });
  await picker.answer(hubSettled, 'AivisHub の一覧');
  // [声, 答え（preview の result か、error の message）, 鳴らした音声]
  const cases = [
    [HUB_AOI, 'finished', 'SAMPLE:aoi'],
    [HUB_AOI, 'finished', 'SAMPLE:aoi'],
    [HUB_BENI, 'finished', 'SAMPLE:beni'],
    [{ ...HUB_AOI, style: 1 }, HUB_NOT_LISTED, null],
    [{ ...HUB_AOI, style: 9 }, HUB_NOT_LISTED, null],
    [{ engine: 'hub', model: 'model-none', style: 0 }, HUB_NOT_LISTED, null],
    [{ ...HUB_AOI, style: 2 }, 'failed', null],
  ];
  for (const [voice, expected, played] of cases) {
    const before = picker.answers.length;
    const plays = ctx.events('play').length;
    picker.send({ type: 'preview', voice });
    await until(() => picker.answers.slice(before).some((answer) => answer.type === 'preview' || answer.type === 'error'), JSON.stringify(voice));
    const reply = picker.answers.slice(before).find((answer) => answer.type === 'preview' || answer.type === 'error');
    assert.equal(h.lookup({ preview: reply.result }, reply.type, reply.message), expected, JSON.stringify(voice));
    assert.deepEqual(ctx.events('play').slice(plays).map(({ wav }) => wav), h.lookup({ null: [] }, String(played), [played]), JSON.stringify(voice));
  }
  assert.deepEqual(
    ['/samples/aoi.wav', '/samples/beni.m4a', '/samples/broken.wav'].map((sample) => hub.requests.filter((request) => request.path === sample).length),
    [1, 1, 1],
    'それぞれ 1 回だけ落とす（落とせなかった音声も、1 回の試し聞きで 1 回）',
  );
  assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'hub', 'samples')).length, 2, '落とした音声は、データフォルダの hub/samples に取っておく');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(playerCounts(ctx), [1, 0], '再生のプロセスは 1 つを使い回す');
});

test('fullvoice の形では、m4a を鳴らせるかの答えが再生のプロセスから届くまで、AivisHub の欄は loading のまま。鳴らせない（m4a no）なら、m4a の声は試し聞きなしで、preview は error（音声は落とさない）。WAV の声は鳴らせる', async (t) => {
  const ctx = await setUp(t);
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  const gate = path.join(ctx.dataDir, 'm4a-gate');
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'], env: { FAKE_M4A: 'no', FAKE_M4A_GATE: gate } });
  await listSettled(picker);
  await until(() => fs.existsSync(path.join(ctx.dataDir, 'hub', 'models.json')), 'AivisHub の一覧を取り終える');
  // エンジンも、OS の声も、AivisHub の一覧も取り終えたあとの一覧
  const lists = picker.ofType('list').length;
  picker.send({ type: 'list' });
  await until(() => picker.ofType('list').length === lists + 1, '答えを待っている間の一覧');
  assert.deepEqual(picker.ofType('list').map((answer) => answer.hub), Array(lists + 1).fill({ engine: 'aivisspeech', state: 'loading', line: null, voices: [] }), 'ほかを取り終えても、答えを待つ');
  fs.writeFileSync(gate, '');
  const list = await picker.answer(hubSettled, 'm4a を鳴らせるかの答えのあとの一覧');
  assert.deepEqual(list.hub, { engine: 'aivisspeech', state: 'ready', line: null, voices: [hubListed('model-beni', 'べに', [['ノーマル', false]]), HUB_LISTED[1]] }, 'm4a のべにだけが、試し聞きなしになる');
  picker.send({ type: 'preview', voice: HUB_BENI });
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', 'm4a の声'), { type: 'error', request: 'preview', message: HUB_NOT_LISTED });
  picker.send({ type: 'preview', voice: HUB_AOI });
  assert.equal((await picker.answer(previewOf(HUB_AOI), 'WAV の声')).result, 'finished');
  assert.deepEqual(ctx.events('play').map(({ wav }) => wav), ['SAMPLE:aoi']);
  assert.equal(hub.requests.some((request) => request.path === '/samples/beni.m4a'), false, '鳴らせない音声は落とさない');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual([ctx.events('askM4a').length, playerCounts(ctx)], [1, [1, 0]], '聞くのは 1 回だけで、試し聞きに使うのと同じ再生のプロセスに聞く');
});

test('fullvoice の形で、m4a を鳴らせる（m4a yes）なら、m4a の声も試し聞きありで、鳴らせる', async (t) => {
  const ctx = await setUp(t);
  await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'], env: { FAKE_M4A: 'yes' } });
  picker.send({ type: 'list' });
  assert.deepEqual((await picker.answer(hubSettled, 'AivisHub の一覧')).hub.voices, HUB_LISTED);
  picker.send({ type: 'preview', voice: HUB_BENI });
  assert.equal((await picker.answer(previewOf(HUB_BENI), 'm4a の声')).result, 'finished');
  assert.deepEqual(ctx.events('play').map(({ wav }) => wav), ['SAMPLE:beni']);
  assert.equal(await closePicker(picker), 0);
});

test('voice の形では、AivisHub に問い合わせず、m4a を鳴らせるかも聞かない。AivisHub の声の preview は error', async (t) => {
  const ctx = await setUp(t);
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  placeHubCache(ctx, [keptModel('model-aoi', 'あおい', 'spk-aoi')], Date.now());
  const picker = startPicker(t, ctx, { env: { FAKE_M4A: 'yes' } });
  const list = await listSettled(picker);
  assert.equal(list.hub, null);
  picker.send({ type: 'preview', voice: HUB_AOI });
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', 'error'), { type: 'error', request: 'preview', message: HUB_NOT_LISTED }, '取っておいた一覧があっても使わない');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(hub.requests, [], 'AivisHub に何も送らない');
  assert.deepEqual([ctx.events('askM4a'), playerCounts(ctx)], [[], [1, 0]], '再生のプロセスは起動するが、聞かない');
});

/** 入れる声（UUID は AivisHub の形。話者の名前と uuid は、入れたあとの偽の AivisSpeech Engine の /speakers と同じ） */
const CORAL_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const CORAL_FILE = Buffer.from('AIVMX:coral:'.repeat(5000));
const CORAL_MODEL = hubModel({
  uuid: CORAL_UUID,
  name: 'サンゴ',
  downloads: 10,
  speakers: [{ uuid: 'spk-coral', name: 'サンゴ', styles: [{ name: 'ノーマル', audio: null }, { name: 'ささやき', audio: `${HUB_ASSETS}/samples/coral.wav` }] }],
});
const CORAL_DETAILS = aivishub.hubDetails({ uuid: CORAL_UUID, name: 'サンゴ', content: CORAL_FILE, speakers: [{ uuid: 'spk-coral', name: 'サンゴ', styles: ['ノーマル', 'ささやき'] }] });
const CORAL_SPEAKER = { name: 'サンゴ', speaker_uuid: 'spk-coral', styles: [{ name: 'ノーマル', id: 501 }, { name: 'ささやき', id: 502 }] };
/** ライセンスの画面を、2 つ目のスタイル（ささやき）から開いた */
const CORAL = { engine: 'hub', model: CORAL_UUID, style: 1 };
const CORAL_FILE_PATH = aivishub.filePath(CORAL_UUID);
const INSTALL_PATH = '/aivm_models/install';

/**
 * 入れる声のある偽の AivisHub と、入れたら一覧に足す偽のエンジンで、係を fullvoice の形で起動し、一覧を取り終えるまで待つ。返すもの:
 *   ctx, hub, picker, partial（DL の途中のファイル）
 * @param {object} options  hubPlan と aivisPlan（応え方）、aivisInstalls（入れたあとに一覧に足す話者）、env と requires（係の起動）
 */
async function openInstallable(t, { hubPlan = {}, aivisPlan = {}, aivisInstalls = [CORAL_SPEAKER], env = {}, requires = [] } = {}) {
  const ctx = await setUp(t, { aivisPlan, aivisInstalls });
  const hub = await withFakeHub(t, ctx, {
    models: [...HUB_MODELS, CORAL_MODEL],
    samples: HUB_SAMPLES,
    details: { [CORAL_UUID]: CORAL_DETAILS },
    files: { [CORAL_UUID]: CORAL_FILE },
    plan: hubPlan,
  });
  const partial = partialFileOf(ctx.dataDir, CORAL_UUID);
  const picker = startPicker(t, ctx, { args: ['S1', 'fullvoice'], env: { FAKE_RM_FAILS: partial, ...env }, requires: [PICKER_ENV, ...requires] });
  picker.send({ type: 'list' });
  await picker.answer(hubSettled, 'AivisHub の一覧');
  return { ctx, hub, picker, partial };
}

/** 入れ終わった install の答え（done、cancelled、failed） */
const isInstallEnd = (answer) => answer.type === 'install' && ['done', 'cancelled', 'failed'].includes(answer.state);
/** DL の途中のファイルに、届いた分が書かれるまで待つ */
const downloadingInto = (partial) => until(() => fs.existsSync(partial) && fs.statSync(partial).size > 0, 'DL の途中');
/** 入れた記録（hub/installed.json）の声の UUID。なければ null */
const recordedUuids = (ctx) => {
  const file = path.join(ctx.dataDir, 'hub', 'installed.json');
  return h.lookup({ false: () => null }, String(fs.existsSync(file)), () => JSON.parse(fs.readFileSync(file, 'utf8')).models.map(({ uuid }) => uuid))();
};
/** install の答えの state の並び（続けて同じものは 1 つにまとめる） */
const installStates = (picker) => picker.ofType('install').map(({ state }) => state).filter((state, i, all) => state !== all[i - 1]);

test('install は、AivisHub の声を DL してエンジンに入れ、進み具合を返す。入れ終えたら、一覧を送り直してから（その声は hub から消え、エンジンの声に移る）、開いていたスタイルのエンジンの声を添えて done。入れた声は、続けて選べる', async (t) => {
  const { ctx, picker, partial } = await openInstallable(t);
  const lists = picker.ofType('list').length;
  picker.send({ type: 'install', voice: CORAL });
  const done = await picker.answer(isInstallEnd, '入れ終える');
  const installed = { engine: 'aivisspeech', speakerUuid: 'spk-coral', speakerName: 'サンゴ', styleId: 502 };
  assert.deepEqual(done, { type: 'install', voice: CORAL, state: 'done', installed, name: 'サンゴ', recordError: null, leftover: null });
  assert.deepEqual(installStates(picker), ['downloading', 'verifying', 'installing', 'done']);
  assert.deepEqual(picker.ofType('install')[0], { type: 'install', voice: CORAL, state: 'downloading', downloaded: 0, total: CORAL_FILE.length });
  assert.ok(ctx.aivis.received[0].content.equals(CORAL_FILE), 'エンジンに渡したもの');
  assert.equal(fs.existsSync(partial), false);
  assert.equal(picker.ofType('list').length, lists + 1);
  const list = picker.answers.at(-2);
  assert.equal(list.type, 'list', '一覧を先に送る');
  assert.deepEqual(list.engines[0].speakers.map(({ name }) => name), ['まお', 'サンゴ']);
  assert.equal(list.hub.voices.some(({ uuid }) => uuid === CORAL_UUID), false);
  picker.send({ type: 'save', voice: { engine: 'aivisspeech', styleId: 502 } });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(readVoice(ctx.dataDir).speakerUuid, 'spk-coral');
  assert.equal(await picker.exited, 0);
});

test('install の done の installed は、スタイルの名前がエンジンの一覧になければ最初のスタイル、話者が一覧に見つからなければ null。失敗したら failed に、失敗の種類と英語の文を添え、続けて入れ直せる', async (t) => {
  const renamed = { ...CORAL_SPEAKER, styles: [{ name: 'ふつう', id: 601 }] };
  const first = { engine: 'aivisspeech', speakerUuid: 'spk-coral', speakerName: 'サンゴ', styleId: 601 };
  // /speakers は、1 回目が一覧、2 回目が入れたことの確かめ、3 回目が入れ終えたあとの一覧
  // [説明, openInstallable の options, installed]
  const cases = [
    ['スタイルの名前が違う', { aivisInstalls: [renamed] }, first],
    ['入れ終えたあとの一覧に、話者がいない', { aivisPlan: { '/speakers': { 3: json(200, AIVIS_SPEAKERS) } } }, null],
    ['入れ終えたあとの一覧を取れない', { aivisPlan: { '/speakers': { 3: fail(500) } } }, null],
  ];
  for (const [label, options, installed] of cases) {
    const { picker } = await openInstallable(t, options);
    picker.send({ type: 'install', voice: CORAL });
    const done = await picker.answer(isInstallEnd, label);
    assert.deepEqual([done.state, done.installed], ['done', installed], label);
    assert.equal(await closePicker(picker), 0, label);
  }

  const { ctx, picker } = await openInstallable(t, { aivisPlan: { [INSTALL_PATH]: { 1: json(422, { detail: 'Invalid AIVMX file.' }) } } });
  picker.send({ type: 'install', voice: CORAL });
  assert.deepEqual(await picker.answer(isInstallEnd, '失敗'), {
    type: 'install',
    voice: CORAL,
    state: 'failed',
    reason: 'install',
    message: 'engine returned HTTP 422: Invalid AIVMX file.',
    recordError: null,
    leftover: null,
  });
  picker.send({ type: 'install', voice: CORAL });
  await picker.answer((answer) => answer.type === 'install' && answer.state === 'done', '入れ直す');
  assert.equal(ctx.aivis.count(INSTALL_PATH), 2);
  assert.equal(await closePicker(picker), 0);
});

test('install を断るとき（voice の形、入れている途中、一覧にない声かエンジンが動いていない）は、error に英語の「詳しく. 次にすること.」を書き、何も DL しない', async (t) => {
  const plain = await setUp(t);
  const voiceMode = startPicker(t, plain);
  await listSettled(voiceMode);
  voiceMode.send({ type: 'install', voice: CORAL });
  assert.deepEqual(await voiceMode.answer((answer) => answer.type === 'error', 'voice の形'), {
    type: 'error',
    request: 'install',
    message: 'this picker cannot install voices. Open it with /voice-reply:fullvoice.',
  });
  assert.equal(await closePicker(voiceMode), 0);

  const notListed = { type: 'error', request: 'install', message: 'not in the AivisHub list, or the engine is not running. Reopen.' };
  const { hub, picker } = await openInstallable(t, { hubPlan: { [CORAL_FILE_PATH]: aivishub.hold } });
  const unknown = [{ ...CORAL, model: '00000000-0000-4000-8000-000000000000' }, MAO, undefined];
  for (const voice of unknown) picker.send({ type: 'install', voice });
  await until(() => picker.ofType('error').length === unknown.length, '一覧にない声');
  assert.deepEqual(picker.ofType('error'), unknown.map(() => notListed));
  assert.equal(hub.requests.some(({ path: target }) => target !== SEARCH_PATH), false, '何も DL しない');
  picker.send({ type: 'install', voice: CORAL });
  picker.send({ type: 'install', voice: CORAL });
  await until(() => picker.ofType('error').length === unknown.length + 1, '入れている途中');
  assert.deepEqual(picker.ofType('error').at(-1), { type: 'error', request: 'install', message: 'another voice is being installed; one at a time. Wait for it to finish.' });
  assert.equal(await closePicker(picker), 0);

  const stopped = await openInstallable(t, { env: { FAKE_STARTS: JSON.stringify({ aivisspeech: 'not-installed' }) } });
  stopped.picker.send({ type: 'install', voice: CORAL });
  assert.deepEqual(await stopped.picker.answer((answer) => answer.type === 'error', 'エンジンが動いていない'), notListed);
  assert.equal(await closePicker(stopped.picker), 0);

  // 一覧を取り終える前（起動した直後）に届いた install
  const early = await setUp(t);
  await withFakeHub(t, early, { plan: { [SEARCH_PATH]: aivishub.hold } });
  const starting = startPicker(t, early, { args: ['S1', 'fullvoice'] });
  starting.send({ type: 'install', voice: CORAL });
  assert.deepEqual(await starting.answer((answer) => answer.type === 'error', '一覧がまだない'), notListed);
  assert.equal(await closePicker(starting), 0);
});

test('cancel は、DL している途中なら取り消して、途中のファイルを消し、cancelled を答える。入れていなければ何も答えない。入れている途中の save は断り、取り消したあとは選べる', async (t) => {
  const { ctx, picker, partial } = await openInstallable(t, { hubPlan: { [CORAL_FILE_PATH]: aivishub.stall(CORAL_FILE) } });
  const answered = picker.answers.length;
  picker.send({ type: 'cancel' });
  picker.send({ type: 'install', voice: CORAL });
  await downloadingInto(partial);
  picker.send({ type: 'save', voice: MAO });
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', '入れている途中の save'), {
    type: 'error',
    request: 'save',
    message: 'Cannot pick while installing - a voice is being installed. Pick after it finishes or is cancelled.',
  });
  assert.equal(readVoice(ctx.dataDir), null, '書かない');
  picker.send({ type: 'cancel' });
  assert.deepEqual(await picker.answer(isInstallEnd, '取り消し'), { type: 'install', voice: CORAL, state: 'cancelled', leftover: null });
  assert.equal(fs.existsSync(partial), false);
  assert.deepEqual(picker.answers.slice(answered).filter(({ type }) => type !== 'install').map(({ type }) => type), ['error'], '入れていないときの cancel には答えない');
  assert.equal(ctx.aivis.count(INSTALL_PATH), 0, 'エンジンには渡さない');
  picker.send({ type: 'save', voice: MAO });
  await picker.answer((answer) => answer.type === 'done', 'done');
  assert.equal(readVoice(ctx.dataDir).speakerUuid, 'fake-mao');
  assert.equal(await picker.exited, 0);
});

test('close と、標準入力が閉じたとき: DL している途中なら取り消して、途中のファイルを消してから終わる。エンジンに渡している途中なら（cancel が来ていても）、入れ終えるのを待ってから終わる', async (t) => {
  // [説明, 終わらせ方]
  const endings = [
    ['close', (picker) => picker.send({ type: 'close' })],
    ['標準入力が閉じた', (picker) => picker.end()],
  ];
  for (const [label, finish] of endings) {
    const { ctx, picker, partial } = await openInstallable(t, { hubPlan: { [CORAL_FILE_PATH]: aivishub.stall(CORAL_FILE) } });
    picker.send({ type: 'install', voice: CORAL });
    await downloadingInto(partial);
    finish(picker);
    assert.equal(await picker.exited, 0, label);
    assert.deepEqual(picker.answers.slice(-2), [{ type: 'install', voice: CORAL, state: 'cancelled', leftover: null }, { type: 'done' }], label);
    assert.equal(fs.existsSync(partial), false, label);
    assert.equal(ctx.events('keepOnly').length, 1, `${label}: エンジンの片付けもする`);
  }

  // 開いたら、声を受け取って 204 を返す門
  const gate = gateWith(({ res, listed, installs }) => {
    listed.speakers = [...listed.speakers, ...installs];
    res.writeHead(204).end();
  });
  const { ctx, picker, partial } = await openInstallable(t, { aivisPlan: { [INSTALL_PATH]: { 1: gate.answer } } });
  picker.send({ type: 'install', voice: CORAL });
  await until(() => gate.received, 'エンジンに渡している');
  picker.send({ type: 'cancel' });
  picker.send({ type: 'close' });
  await h.sleep(300);
  assert.deepEqual([picker.answers.some(isInstallEnd), ctx.events('keepOnly')], [false, []], '入れ終えるまで、エンジンを止めない');
  gate.open();
  assert.equal(await picker.exited, 0);
  assert.deepEqual(picker.answers.slice(-2).map(({ type, state }) => [type, state]), [['install', 'done'], ['done', undefined]]);
  assert.equal(fs.existsSync(partial), false);
});

test('DL している途中にシグナル（SIGTERM）を受けたら、途中のファイルを消して、すぐに終わる（入れた記録は書かない）。消せなくても終わる', async (t) => {
  // [説明, 足して読み込ませるもの, 途中のファイルが残るか]
  const cases = [
    ['消せる', [], false],
    ['消せない', [RM_FAILS], true],
  ];
  for (const [label, requires, remains] of cases) {
    const { ctx, picker, partial } = await openInstallable(t, {
      hubPlan: { [CORAL_FILE_PATH]: aivishub.stall(CORAL_FILE) },
      env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }), FAKE_SIGTERM_ON_PLAY: '1' },
      requires,
    });
    picker.send({ type: 'install', voice: CORAL });
    await downloadingInto(partial);
    // 試し聞きが鳴り始めたときに、シグナルが届いたことにする（FAKE_SIGTERM_ON_PLAY）
    picker.send({ type: 'preview', voice: MAO });
    assert.equal(await picker.exited, 0, label);
    assert.equal(fs.existsSync(partial), remains, label);
    assert.deepEqual([picker.answers.some(isInstallEnd), picker.ofType('done')], [false, []], `${label}: 答えを待たずに終わる`);
    assert.equal(recordedUuids(ctx), null, `${label}: エンジンに渡していないので、記録を書かない`);
  }
});

test('エンジンに渡している途中（POST を送ったあと）にシグナル（SIGTERM）を受けたら、入ったかもしれないので入れた記録を書き、途中のファイルを消して、入れ終わるのを待たずに終わる', async (t) => {
  const { ctx, picker, partial } = await openInstallable(t, {
    aivisPlan: { [INSTALL_PATH]: { 1: hold } },
    env: { FAKE_PLAY: JSON.stringify({ まお: 'HOLD' }), FAKE_SIGTERM_ON_PLAY: '1' },
  });
  picker.send({ type: 'install', voice: CORAL });
  await until(() => ctx.aivis.count(INSTALL_PATH) === 1, 'エンジンに渡している');
  assert.equal(recordedUuids(ctx), null, '答えが届くまでは書かない');
  picker.send({ type: 'preview', voice: MAO });
  assert.equal(await picker.exited, 0);
  assert.deepEqual(recordedUuids(ctx), [CORAL_UUID]);
  assert.equal(fs.existsSync(partial), false);
  assert.deepEqual([picker.answers.some(isInstallEnd), picker.ofType('done')], [false, []], '答えを待たずに終わる');
});
