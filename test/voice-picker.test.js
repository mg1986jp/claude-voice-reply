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
 * 偽のエンジンの plan に入れる応え: open() が呼ばれるまで応えずに待ち、そのあとで声の一覧（/speakers）を返す。
 * 届いたかは received で分かる
 */
function speakersGate() {
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  const gate = { received: false, open: () => open() };
  gate.answer = ({ res, speakers }) => {
    gate.received = true;
    opened.then(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(speakers));
    });
  };
  return gate;
}

/** 前もって読み込ませた（/initialize_speaker）スタイル ID（届いた順） */
const initialized = (engine) => engine.requests.filter((request) => request.path === '/initialize_speaker').map(({ speaker }) => speaker);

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
  }, '1 回目は、すぐに答える（起動している途中、一覧を取っている途中）');
  assert.deepEqual(list, {
    type: 'list',
    enabled: false,
    current,
    engines: [
      { engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: AIVIS_LISTED },
      { engine: 'voicevox', displayName: 'VOICEVOX ENGINE', state: 'not-installed', speakers: [] },
    ],
    os: { state: 'ready', voices: OS_LISTED },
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

test('一覧が届いたら、最初の試し聞きが来るまでに、AivisSpeech Engine の一覧の 1 人目の声（最初のスタイル）だけを前もって読み込ませる。VOICEVOX ENGINE は読み込ませない', async (t) => {
  const second = { name: 'ふたりめ', speaker_uuid: 'fake-second', styles: [{ name: 'ノーマル', id: 777 }] };
  const ctx = await setUp(t, { aivisSpeakers: [...AIVIS_SPEAKERS, second] });
  const picker = startPicker(t, ctx);
  await listSettled(picker);
  await until(() => initialized(ctx.aivis).length === 1, '前もって読み込ませる');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual([initialized(ctx.aivis), initialized(ctx.voicevox)], [['888753760'], []]);
  const request = ctx.aivis.requests.find(({ path: target }) => target === '/initialize_speaker');
  assert.equal(request.n, 1, '1 回だけ');
});

test('前もって読み込ませるのは、最初の試し聞きが来る前と、save か close に入る前だけ。スタイルのないキャラクターは読み込ませない', async (t) => {
  // 試し聞きが先に来た（エンジンが声の一覧を返す前）
  const previewed = speakersGate();
  const first = await setUp(t, { aivisPlan: { '/speakers': { 1: previewed.answer } } });
  const picker = startPicker(t, first);
  picker.send({ type: 'list' });
  await until(() => previewed.received, 'AivisSpeech Engine に声の一覧を問い合わせる');
  picker.send({ type: 'preview', voice: MAO });
  await picker.answer((answer) => answer.type === 'error', '一覧にまだない声');
  previewed.open();
  await picker.answer((answer) => answer.type === 'list' && answer.engines[0].state === 'ready', 'AivisSpeech Engine が動く');
  assert.equal(await closePicker(picker), 0);
  assert.deepEqual(initialized(first.aivis), [], '試し聞きが来たあとは読み込ませない');

  // close に入った（エンジンを止めている間に、声の一覧が届いた）
  const closing = speakersGate();
  const second = await setUp(t, { aivisPlan: { '/speakers': { 1: closing.answer } } });
  const closed = startPicker(t, second, { env: { FAKE_KEEP_ONLY_MS: '500' } });
  closed.send({ type: 'list' });
  await until(() => closing.received, 'AivisSpeech Engine に声の一覧を問い合わせる');
  closed.send({ type: 'close' });
  await until(() => second.events('keepOnly').length === 1, 'エンジンを止め始める');
  closing.open();
  await closed.answer((answer) => answer.type === 'done', 'done');
  assert.equal(await closed.exited, 0);
  assert.deepEqual(initialized(second.aivis), [], 'close に入ったあとは読み込ませない');
  assert.equal(closed.ofType('list').some((answer) => answer.engines[0].state === 'ready'), false, '一覧も送らない');

  // スタイルのないキャラクター
  const third = await setUp(t);
  const empty = startPicker(t, third, { env: { FAKE_EMPTY_STYLES: '1' } });
  const list = await listSettled(empty);
  assert.deepEqual(list.engines[0].speakers, [{ uuid: 'fake-mao', name: 'まお', styles: [] }]);
  assert.equal(await closePicker(empty), 0);
  assert.deepEqual(initialized(third.aivis), [], 'スタイルがない');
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
  // 一覧が届いたときの前もって読み込ませる問い合わせ（係は待たずに進めるので、届く前に save で終わることがある）が、エンジンに届くまで待つ
  await until(() => initialized(ctx.aivis).length === 1, '一覧の 1 人目を前もって読み込ませる');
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
    ['888753760', '888753761'],
    '一覧の 1 人目（一覧が届いたとき）と、選んだ声（保存したあと）を前もって読み込ませる',
  );
  assert.deepEqual(
    ctx.log().filter(({ event }) => ['abort', 'keepOnly'].includes(event)),
    [{ event: 'abort' }, { event: 'keepOnly', keep: 'aivisspeech', reason: SAVE_REASON }],
  );
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'audio', `preview-${picker.child.pid}`)), false, '書いておいた WAV を消す');
});

test('save（OS の声）は engine: os で書き、オンのままなら notice は null。読み上げにエンジンを使わないので、エンジンを全部止める。前に選んだ声がなければ、エンジンの声の osVoice は null', async (t) => {
  // [説明, 選ぶ声, 書く声, 残すエンジン, 前もって読み込ませる声（一覧が届いたときの AivisSpeech Engine の 1 人目と、保存したあとの選んだ声）]
  const zundaRecord = { engine: 'voicevox', speakerUuid: 'fake-zunda', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル', osVoice: null };
  const cases = [
    ['OS の声', KYOKO, { engine: 'os', osVoice: 'Kyoko' }, null, ['888753760']],
    ['前に選んだ声がない', ZUNDA, zundaRecord, 'voicevox', ['888753760', '3']],
  ];
  for (const [label, voice, record, keep, preloaded] of cases) {
    const ctx = await setUp(t);
    const picker = startPicker(t, ctx);
    await listSettled(picker);
    await until(() => ctx.aivis.count('/initialize_speaker') === 1, `${label}: 一覧の 1 人目を前もって読み込ませる`);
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
    ['VOICE_REPLY_ENGINE で決めている', { engine: 'os', osVoice: 'Kyoko' }, { VOICE_REPLY_ENGINE: 'voicevox' }, (picker) => picker.send({ type: 'close' }), 'voicevox'],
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
