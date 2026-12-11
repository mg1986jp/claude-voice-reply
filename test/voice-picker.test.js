/**
 * 声を選ぶ画面の係（scripts/voice-picker.js）を実際に起動するテスト: 命令と答え、エンジンの状態、試し聞きの結果、保存、閉じ方、終わり方
 *   node --test test/*.test.js
 *
 * 係は、画面と同じく、子プロセスとして起動し、標準入力に 1 行の JSON で命令を書き、標準出力の答えを読む。
 * 本物の見張り役、エンジン、OS の声、音は使わない（test/fixtures/picker-env.js）。
 * - 見張り役を起動する startEngines() と、エンジンを止める keepOnly() は、偽物にして、渡されたものを記録に書く
 * - エンジンの声は、このテストの中で動く偽のエンジン（test/fixtures/fake-engine.js）が答える（エンジンの初期の URL への要求を、偽のエンジンに向ける）
 * - OS の声は偽の say、音は偽の osascript（どの OS でも、Mac として動かす）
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
const { startFakeEngine, closedUrl, fail, hold } = require('./fixtures/fake-engine');
const { startFakeAivisHub, hubModel, fail: hubFail, SEARCH_PATH } = require('./fixtures/fake-aivishub');
const { findEngine } = require('../scripts/engines/catalog');
const { SpeechQueue } = require('../scripts/lib/speech-queue');
const { readVoice } = require('../scripts/lib/voice-settings');
const { readSpeakPrompt } = require('../scripts/lib/prompts');

const PICKER = path.join(__dirname, '..', 'scripts', 'voice-picker.js');
const PICKER_ENV = path.join(__dirname, 'fixtures', 'picker-env.js');
const STDOUT_THROWS = path.join(__dirname, 'fixtures', 'stdout-throws.js');
const NO_PROMPT = path.join(__dirname, 'fixtures', 'no-prompt.js');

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
const ENABLED_NOTICE = '読み上げ: オフ → オン';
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
 *   dataDir, logFile, aivis, voicevox（偽のエンジン）, routes（エンジンの初期の URL から偽のエンジンへの表）, blocked
 *   current(voice)  選んだ声（current-voice.json）を置く
 *   disable()       読み上げをオフにする
 */
async function setUp(t, { aivisPlan = {}, voicevoxPlan = {}, aivisSpeakers = AIVIS_SPEAKERS } = {}) {
  const dataDir = h.makeWorkDir(t);
  const aivis = await startFakeEngine(t, { speakers: aivisSpeakers, plan: aivisPlan });
  const voicevox = await startFakeEngine(t, { speakers: VOICEVOX_SPEAKERS, plan: voicevoxPlan });
  const ctx = {
    dataDir,
    logFile: path.join(dataDir, 'picker-log.jsonl'),
    aivis,
    voicevox,
    routes: { [`http://127.0.0.1:${AIVISSPEECH.port}`]: aivis.url, [`http://127.0.0.1:${VOICEVOX.port}`]: voicevox.url },
    blocked: await closedUrl(),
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
      FAKE_BLOCKED: ctx.blocked,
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
/** 試し聞きを読み始めるまで待った時間（test/fixtures/picker-env.js の sleep のうち、150 のもの） */
const waits = (ctx) => ctx.events('sleep').map(({ ms }) => ms).filter((ms) => ms === 150);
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
    ['データフォルダがない', { CLAUDE_PLUGIN_DATA: '' }, 'Claude Code からプラグインのデータフォルダが渡されなかった'],
    ['声を選べない OS', { FAKE_PLATFORM: 'linux' }, 'この OS では、声を選べない'],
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
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', 'error'), { type: 'error', request: 'nearby', message: 'voices が配列でない' });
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

test('試し聞きを読み始めるまでの待ち: すぐに鳴らせる声は待たず、その場で作る声は 150ms 待つ。続けて押したとき（前の試し聞きから 300ms のうち）は、すぐに鳴らせる声も待つ', async (t) => {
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
  // 続けて押した（1 回の書き込みで送るので、2 つ目は 1 つ目から 300ms のうちに届く）
  picker.sendLine(`${JSON.stringify({ type: 'preview', voice: KYOKO })}\n${JSON.stringify({ type: 'preview', voice: OTOYA })}`);
  assert.equal((await picker.answer(previewOf(OTOYA), 'Otoya')).result, 'finished');
  assert.equal((await picker.answer(previewOf(KYOKO), 'Kyoko')).result, 'skipped', '1 つ目は、すぐに鳴らせるので待たずに読み始め、2 つ目で止まる');
  assert.deepEqual(waits(ctx), [150, 150], '続けて押したときは、すぐに鳴らせる声も待つ');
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
  const notListed = '一覧にない声 (エンジンが動いていない、その声がない)';
  const unreadable = { type: 'error', request: null, message: '1 行の JSON として読めない' };
  assert.deepEqual(picker.ofType('error'), [
    { type: 'error', request: 'preview', message: notListed },
    ...Array(5).fill({ type: 'error', request: 'preview', message: notListed }),
    { type: 'error', request: 'save', message: notListed },
    { type: 'error', request: 'restart', message: '知らない命令' },
    { type: 'error', request: null, message: '知らない命令' },
    { type: 'error', request: null, message: '知らない命令' },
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
  assert.match(error.message, /^書けなかった \(.+\)$/);
  const lists = picker.ofType('list').length;
  picker.send({ type: 'list' });
  await until(() => picker.ofType('list').length === lists + 1, '続けて一覧を返す');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(picker.ofType('save'), []);
  assert.deepEqual(ctx.events('keepOnly').map(({ reason }) => reason), [CLOSE_REASON], '閉じたときに 1 回だけ止める');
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
const HUB_NOT_LISTED = '一覧にない声 (AivisHub の一覧にない、試し聞きの音声がない)';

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
    ['取れない', hubFail(500), null, {}, 'failed', 'AivisHub の一覧: 取れなかった (HTTP 500。ネットワークを確かめて、開き直す)', [], 'error'],
    [
      '取れないが、古い一覧がある',
      hubFail(500),
      stale,
      {},
      'ready',
      `AivisHub の一覧: 取れなかったので、前に取った一覧を出す (${new Date(stale).toLocaleDateString('sv-SE')} に取ったもの)`,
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
});

test('voice の形では、AivisHub に問い合わせず、AivisHub の声の preview は error', async (t) => {
  const ctx = await setUp(t);
  const hub = await withFakeHub(t, ctx, { models: HUB_MODELS, samples: HUB_SAMPLES });
  placeHubCache(ctx, [keptModel('model-aoi', 'あおい', 'spk-aoi')], Date.now());
  const picker = startPicker(t, ctx);
  const list = await listSettled(picker);
  assert.equal(list.hub, null);
  picker.send({ type: 'preview', voice: HUB_AOI });
  assert.deepEqual(await picker.answer((answer) => answer.type === 'error', 'error'), { type: 'error', request: 'preview', message: HUB_NOT_LISTED }, '取っておいた一覧があっても使わない');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(hub.requests, [], 'AivisHub に何も送らない');
});
