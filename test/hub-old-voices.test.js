/**
 * 声を決めたあとに、前に入れた AivisHub の声を消す処理（scripts/hub/old-voices.js）のテスト: 消す声と消さない声、消す順番、
 * 消せなかったときの kept、入れた記録（hub/installed.json）に残すものと外すもの、ほかのモデルを読み込んでいたか（otherLoaded）
 *   npm test
 *
 * エンジンは、このテストの中で動く偽物（test/fixtures/fake-engine.js）で、本物のエンジンには何も送らない。決めた声で読めるかの確かめと、
 * 読み上げの順番待ちは、渡された関数を呼ぶだけの処理なので、このテストの偽物を渡す（本物は、test/voice-picker.test.js が係ごと確かめる）。
 * 要求を待つ上限は、AbortSignal.timeout の差し替えで確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine, uninstallPath, fail, json } = require('./fixtures/fake-engine');
const { routedFetch, unreachableUrl } = require('./fixtures/route-fetch');
const { findEngine } = require('../scripts/engines/catalog');
const { KeptReason, removeOldVoices } = require('../scripts/hub/old-voices');

const AIVISSPEECH = findEngine('aivisspeech');
/** モデルの一覧を待つ上限と、1 つの声を消すのを待つ上限（scripts/hub/old-voices.js） */
const MODELS_TIMEOUT_MS = 60 * 1000;
const UNINSTALL_TIMEOUT_MS = 30 * 1000;

/** 声（モデル 1 つに話者 1 人、スタイル 1 つ）。モデルの UUID は、digit を並べたもの */
const voice = (digit, name, overrides = {}) => ({ uuid: `${digit.repeat(8)}-0000-4000-8000-000000000000`, speakerUuid: `sp-${digit}`, styleId: Number(digit) * 10, name, ...overrides });
/** 初めから入っている声（エンジンの初期の声と、コハク）、アプリで自分で入れた声。どれも記録にない */
const MAO = voice('1', 'まお', { isDefault: true });
const KOHAKU = voice('2', 'コハク');
const APP = voice('3', 'アプリで入れた声');
/** このプラグインで入れた声（前の声、決めなかった声、決めた声） */
const OLD = voice('4', '前の声');
const UNUSED = voice('5', '決めなかった声');
const NEW = voice('6', '決めた声');
const ALL = [MAO, KOHAKU, APP, OLD, UNUSED, NEW];

/** 選んだ声（current-voice.json）の形 */
const chosenAs = ({ speakerUuid, styleId, name }) => ({ engine: 'aivisspeech', speakerUuid, styleId, speakerName: name, styleName: 'ノーマル', osVoice: null });
const OS_VOICE = { engine: 'os', osVoice: 'Kyoko' };
/** 記録の 1 件 */
const entryOf = ({ uuid, name }) => ({ uuid, name, version: '1.0.0', installedAt: '2026-12-14T00:00:00.000Z' });
/** 消せなかった（残した）声の知らせ */
const kept = (voices, reason, detail = null) => ({ names: voices.map(({ name }) => name), reason, detail });

/**
 * 用意をする。installed はエンジンに入っている声、recorded は記録にある声（null なら記録のファイルを置かない）、loaded は読み込んである声、
 * plan は偽のエンジンの応え方。返すもの:
 *   engine, dataDir
 *   steps      起きたことを順に: 「一覧」「確かめ」「順番を待つ」「消す （声の名前）」「順番を返す」
 *   run(overrides)  removeOldVoices() を呼ぶ（初期値は、NEW に決めた、エンジンが動いている、読める、順番が来る）
 *   recorded()      記録に残っている声の名前
 *   current(voice)  current-voice.json を書く
 */
async function setUp(t, { installed = ALL, recorded = [OLD, UNUSED, NEW], loaded = [], plan = {} } = {}) {
  const dataDir = h.makeWorkDir(t);
  const speakers = installed.map(({ speakerUuid, styleId, name }) => ({ name, speaker_uuid: speakerUuid, styles: [{ name: 'ノーマル', id: styleId, type: 'talk' }] }));
  const steps = [];
  const engine = await startFakeEngine(t, { speakers, models: installed, plan });
  for (const { styleId } of loaded) engine.loaded.add(String(styleId));
  const nameOfPath = { '/aivm_models': '一覧', ...Object.fromEntries(installed.map(({ uuid, name }) => [uninstallPath(uuid), `消す ${name}`])) };
  // 要求が届いたときに、順に書き留める（届いた要求は、どれも名前が付いているはず）
  const push = engine.requests.push.bind(engine.requests);
  engine.requests.push = (request) => {
    steps.push(h.lookup(nameOfPath, request.path, request.path));
    return push(request);
  };
  const recordFile = path.join(dataDir, 'hub', 'installed.json');
  const writeRecord = { true: () => {}, false: () => fs.writeFileSync(recordFile, JSON.stringify({ format: 1, models: recorded.map(entryOf) })) };
  fs.mkdirSync(path.dirname(recordFile));
  writeRecord[String(recorded === null)]();
  return {
    engine,
    dataDir,
    recordFile,
    steps,
    run: (overrides = {}) =>
      removeOldVoices({
        engine: AIVISSPEECH,
        env: { VOICE_REPLY_AIVIS_URL: engine.url },
        dataDir,
        chosen: chosenAs(NEW),
        running: true,
        checkLoaded: false,
        confirmNewVoice: async () => steps.push('確かめ') > 0,
        waitForTurn: async () => {
          steps.push('順番を待つ');
          return () => steps.push('順番を返す');
        },
        ...overrides,
      }),
    recorded: () => JSON.parse(fs.readFileSync(recordFile, 'utf8')).models.map(({ name }) => name),
    current: (value) => fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(value)),
  };
}

/** エンジンに残っている声の名前 */
const remaining = (ctx) => ctx.engine.models.map(({ name }) => name);

test('消すのは、記録にある声のうち、決めた声でないものだけ（入れたが決めなかった声も消す）。まお、コハク、自分で入れた声は、記録にないので消さない。消した声は、記録から外す', async (t) => {
  const ctx = await setUp(t);
  ctx.current(chosenAs(NEW));
  assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false });
  assert.deepEqual(remaining(ctx), ['まお', 'コハク', 'アプリで入れた声', '決めた声']);
  assert.deepEqual(ctx.recorded(), ['決めた声']);
  const [list, ...removals] = ctx.engine.requests;
  assert.deepEqual([list.method, list.path], ['GET', '/aivm_models']);
  assert.deepEqual(removals.map(({ method, path: target }) => [method, target]), [OLD, UNUSED].map(({ uuid }) => ['DELETE', uninstallPath(uuid)]));
});

test('順番: モデルの一覧を取り、決めた声で読めるかを確かめ、ほかの読み上げが終わるのを待ってから消し、最後に順番を返す', async (t) => {
  const ctx = await setUp(t);
  await ctx.run();
  assert.deepEqual(ctx.steps, ['一覧', '確かめ', '順番を待つ', '消す 前の声', '消す 決めなかった声', '順番を返す']);
});

test('ほかのエンジンの声と OS の声に決めたときは、記録にある声を全部消す', async (t) => {
  const cases = [
    ['VOICEVOX の声', { ...chosenAs(NEW), engine: 'voicevox' }],
    ['OS の声', OS_VOICE],
  ];
  for (const [label, chosen] of cases) {
    const ctx = await setUp(t, { loaded: [OLD] });
    ctx.current(chosen);
    assert.deepEqual(await ctx.run({ chosen }), { kept: null, otherLoaded: false }, `${label}: このエンジンの声でないので、otherLoaded は false`);
    assert.deepEqual(remaining(ctx), ['まお', 'コハク', 'アプリで入れた声'], label);
    assert.deepEqual(ctx.recorded(), [], label);
  }
});

test('記録にあっても消さない声: 消す直前の current-voice.json の声（順番を待っている間に、ほかのタブで選んだ声）と、エンジンの初期のモデル', async (t) => {
  const defaultModel = { ...OLD, isDefault: true };
  const ctx = await setUp(t, { installed: [defaultModel, UNUSED, NEW] });
  ctx.current(chosenAs(NEW));
  const waitForTurn = async () => {
    ctx.current(chosenAs(UNUSED));
    return () => {};
  };
  assert.deepEqual(await ctx.run({ waitForTurn }), { kept: null, otherLoaded: false });
  assert.deepEqual(remaining(ctx), ['前の声', '決めなかった声', '決めた声']);
  assert.deepEqual(ctx.recorded(), ['前の声', '決めなかった声', '決めた声'], '消していないので、記録に残す');
});

test('前の声を消している間に、ほかのタブの画面で次に消す声に決めたら、その声は飛ばして、残りの声を消す。飛ばした声は記録に残し、消せなかった声には数えない', async (t) => {
  const last = voice('7', '最後に消す声');
  // [説明, 前の声を消す要求への応え（HTTP の番号）, kept, 記録に残る声]
  const cases = [
    ['前の声は消せた', 204, null, ['決めなかった声', '決めた声']],
    ['前の声は消せなかった', 500, kept([OLD], KeptReason.FAILED, 'engine returned HTTP 500'), ['前の声', '決めなかった声', '決めた声']],
  ];
  for (const [label, status, expected, left] of cases) {
    const pickUnused = ({ res }) => {
      ctx.current(chosenAs(UNUSED));
      res.writeHead(status).end();
    };
    const ctx = await setUp(t, { installed: [...ALL, last], recorded: [OLD, UNUSED, last, NEW], plan: { [uninstallPath(OLD.uuid)]: { 1: pickUnused } } });
    ctx.current(chosenAs(NEW));
    assert.deepEqual(await ctx.run(), { kept: expected, otherLoaded: false }, label);
    assert.deepEqual(ctx.steps, ['一覧', '確かめ', '順番を待つ', '消す 前の声', '消す 最後に消す声', '順番を返す'], label);
    assert.deepEqual(ctx.recorded(), left, label);
  }
});

test('記録にあってエンジンにない声は、消す声がなくても、記録から外す。記録とエンジンの UUID の、大文字と小文字の違いは区別しない', async (t) => {
  const upper = { ...NEW, uuid: 'ABCDEFAB-0000-4000-8000-00000000000A' };
  const lower = { ...upper, uuid: upper.uuid.toLowerCase() };
  // [説明, エンジンの UUID, 記録の UUID]
  const cases = [
    ['記録が大文字', lower, upper],
    ['エンジンが大文字', upper, lower],
  ];
  for (const [label, installed, recorded] of cases) {
    const ctx = await setUp(t, { installed: [MAO, installed], recorded: [OLD, recorded] });
    assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false }, label);
    assert.deepEqual(ctx.recorded(), ['決めた声'], label);
    assert.deepEqual(ctx.steps, ['一覧'], `${label}: 消す声がないので、読めるかを確かめず、順番も待たない`);
  }
});

test('消す前に残すと決めたとき（読めると確かめられない、決めた声のモデルが分からない、順番を待ちきれない）は、消さずに、残した声の名前とわけを返す。記録も変えない', async (t) => {
  // [説明, removeOldVoices() に渡すもの, 残した声, わけ, 起きたこと]
  const unknownModel = chosenAs({ ...NEW, speakerUuid: 'sp-unknown' });
  const cases = [
    ['読めると確かめられない', { confirmNewVoice: async () => false }, [OLD, UNUSED], KeptReason.UNCONFIRMED, ['一覧']],
    ['決めた声のモデルが分からない', { chosen: unknownModel }, [OLD, UNUSED, NEW], KeptReason.UNCONFIRMED, ['一覧']],
    ['順番を待ちきれない', { waitForTurn: async () => null }, [OLD, UNUSED], KeptReason.READING, ['一覧', '確かめ']],
  ];
  for (const [label, overrides, voices, reason, steps] of cases) {
    const ctx = await setUp(t);
    assert.deepEqual(await ctx.run(overrides), { kept: kept(voices, reason), otherLoaded: false }, label);
    assert.deepEqual(ctx.steps, steps, label);
    assert.deepEqual([remaining(ctx).length, ctx.recorded()], [ALL.length, ['前の声', '決めなかった声', '決めた声']], label);
  }
});

test('エンジンに聞けないとき（動いていない、ほかの PC の URL）は、何も送らず、一覧を取れないときは消さずに、声の名前のない unchecked とわけを返す。記録も変えない', async (t) => {
  const notReady = 'AivisSpeech Engine is not ready on this PC';
  const unreachable = { VOICE_REPLY_AIVIS_URL: unreachableUrl(t) };
  const models = (answer) => ({ '/aivm_models': { other: answer } });
  // [説明, 偽のエンジンの応え方, removeOldVoices() に渡すもの, わけ, 起きたこと]
  const cases = [
    ['動いていない', {}, { running: false }, notReady, []],
    ['ほかの PC の URL', {}, { env: { VOICE_REPLY_AIVIS_URL: 'http://192.0.2.1:10101' } }, notReady, []],
    ['つながらない', {}, { env: unreachable }, 'cannot reach the engine: connect ECONNREFUSED 127.0.0.1:9', []],
    ['失敗を返した（わけなし）', models(fail(500)), {}, 'engine returned HTTP 500', ['一覧']],
    ['失敗を返した（わけあり）', models(json(503, { detail: '準備中です。' })), {}, 'engine returned HTTP 503: 準備中です。', ['一覧']],
    ['JSON でない', models(fail(200)), {}, 'engine returned no readable model list', ['一覧']],
    ['中身がない', models(json(200, null)), {}, 'engine returned no readable model list', ['一覧']],
  ];
  for (const [label, plan, overrides, detail, steps] of cases) {
    const ctx = await setUp(t, { plan });
    assert.deepEqual(await ctx.run(overrides), { kept: kept([], KeptReason.UNCHECKED, detail), otherLoaded: false }, label);
    assert.deepEqual(ctx.steps, steps, label);
    assert.deepEqual(ctx.recorded(), ['前の声', '決めなかった声', '決めた声'], label);
  }
});

test('記録に声がなければ、エンジンに聞けなくても知らせない（kept は null）。checkLoaded でなければ、エンジンに何も送らない', async (t) => {
  const broken = { plan: { '/aivm_models': { other: fail(500) } } };
  // [説明, 記録にある声, 偽のエンジンの用意, removeOldVoices() に渡すもの, 起きたこと]
  const cases = [
    ['記録のファイルがない', null, {}, {}, []],
    ['記録が空', [], {}, {}, []],
    ['checkLoaded で、動いていない', null, {}, { checkLoaded: true, running: false }, []],
    ['checkLoaded で、一覧を取れない', null, broken, { checkLoaded: true }, ['一覧']],
  ];
  for (const [label, recorded, options, overrides, steps] of cases) {
    const ctx = await setUp(t, { recorded, loaded: [OLD], ...options });
    assert.deepEqual(await ctx.run(overrides), { kept: null, otherLoaded: false }, label);
    assert.deepEqual(ctx.steps, steps, label);
  }
});

test('エンジンが消さなかった声は、記録に残し、残した声の名前と、最初の 1 つのわけを返す（ほかの声は消し、順番も返す）。404 は、もう入っていないので、消せたものとして扱う', async (t) => {
  const uninstall = (answers) => Object.fromEntries(answers.map(([{ uuid }, answer]) => [uninstallPath(uuid), { other: answer }]));
  const refused = json(400, { detail: 'デフォルトモデルはアンインストールできません。' });
  const locked = json(403, { detail: 'エンジンの静的なデータを変更する API は無効化されています' });
  // [説明, 消す要求への応え方, kept, 記録に残る声]
  const cases = [
    ['404', uninstall([[OLD, json(404, { detail: 'インストールされていません。' })]]), null, ['決めた声']],
    [
      '400',
      uninstall([[OLD, refused]]),
      kept([OLD], KeptReason.FAILED, 'engine returned HTTP 400: デフォルトモデルはアンインストールできません。'),
      ['前の声', '決めた声'],
    ],
    [
      'どれも消せない（わけは最初の声のもの）',
      uninstall([[OLD, locked], [UNUSED, fail(500)]]),
      kept([OLD, UNUSED], KeptReason.FAILED, 'engine returned HTTP 403: エンジンの静的なデータを変更する API は無効化されています'),
      ['前の声', '決めなかった声', '決めた声'],
    ],
    ['わけのない失敗', uninstall([[UNUSED, fail(500)]]), kept([UNUSED], KeptReason.FAILED, 'engine returned HTTP 500'), ['決めなかった声', '決めた声']],
  ];
  for (const [label, plan, expected, left] of cases) {
    const ctx = await setUp(t, { plan });
    assert.deepEqual(await ctx.run(), { kept: expected, otherLoaded: false }, label);
    assert.deepEqual(ctx.recorded(), left, label);
    assert.deepEqual(ctx.steps.slice(-3), ['消す 前の声', '消す 決めなかった声', '順番を返す'], label);
  }
});

test('消せなかった声は、次に声を決めたときに、もう一度消す', async (t) => {
  const ctx = await setUp(t, { plan: { [uninstallPath(OLD.uuid)]: { 1: fail(500) } } });
  assert.deepEqual((await ctx.run()).kept.names, ['前の声']);
  assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false });
  assert.deepEqual([remaining(ctx).includes('前の声'), ctx.recorded()], [false, ['決めた声']]);
});

test('要求を待つ上限: モデルの一覧は 60 秒、1 つの声を消すのは 30 秒。過ぎたら、消さずに（記録に残して）わけを返す', async (t) => {
  const expired = () => AbortSignal.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  const detail = 'cannot reach the engine: The operation was aborted due to timeout';
  // [待つ上限, kept]
  const cases = [
    [MODELS_TIMEOUT_MS, kept([], KeptReason.UNCHECKED, detail)],
    [UNINSTALL_TIMEOUT_MS, kept([OLD, UNUSED], KeptReason.FAILED, detail)],
  ];
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  for (const [limit, expected] of cases) {
    const ctx = await setUp(t);
    const timeout = t.mock.method(AbortSignal, 'timeout', (ms) => h.lookup({ [limit]: expired }, ms, () => realTimeout(ms))());
    assert.deepEqual(await ctx.run(), { kept: expected, otherLoaded: false }, String(limit));
    timeout.mock.restore();
    assert.deepEqual(ctx.recorded(), ['前の声', '決めなかった声', '決めた声'], String(limit));
  }
});

test('記録を書けなくても、消せたことは変わらない（記録に残った声は、次に声を決めたときに、エンジンにないので外す）', async (t) => {
  const ctx = await setUp(t);
  const restore = h.hookFs('renameSync', { [ctx.recordFile]: { other: h.throws('EPERM') } }, { argIndex: 1 });
  t.after(restore);
  assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false });
  restore();
  assert.deepEqual([remaining(ctx).includes('前の声'), ctx.recorded()], [false, ['前の声', '決めなかった声', '決めた声']]);
  assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false });
  assert.deepEqual(ctx.recorded(), ['決めた声']);
});

test('otherLoaded: 決めた声のほかのモデルを読み込んでいたら true（消した声、記録にない声も。消す前の様子で決める）。決めた声だけ、どれも読み込んでいない、決めた声のモデルが分からないときは false', async (t) => {
  const unknownModel = chosenAs({ ...NEW, speakerUuid: 'sp-unknown' });
  // [説明, 読み込んである声, 記録にある声, 決めた声, otherLoaded]
  const cases = [
    ['消した声', [OLD, NEW], [OLD, NEW], chosenAs(NEW), true],
    ['記録にない声（消す声はない）', [MAO, NEW], null, chosenAs(NEW), true],
    ['決めた声だけ', [NEW], [OLD, NEW], chosenAs(NEW), false],
    ['どれも読み込んでいない', [], [OLD, NEW], chosenAs(NEW), false],
    ['決めた声のモデルが分からない', [OLD], null, unknownModel, false],
  ];
  for (const [label, loaded, recorded, chosen, otherLoaded] of cases) {
    const ctx = await setUp(t, { loaded, recorded });
    assert.deepEqual(await ctx.run({ chosen, checkLoaded: true }), { kept: null, otherLoaded }, label);
  }
  // 声を残したときも、読み込んでいたかは返す
  const unconfirmed = await setUp(t, { loaded: [OLD] });
  assert.equal((await unconfirmed.run({ confirmNewVoice: async () => false })).otherLoaded, true, '読めると確かめられない');
  const reading = await setUp(t, { loaded: [OLD] });
  assert.equal((await reading.run({ waitForTurn: async () => null })).otherLoaded, true, '順番を待ちきれない');
});

test('エンジンの答えに話者のないモデルがあっても（null、speakers がない、話者の形が違う）、ほかの声は消せる', async (t) => {
  const infoOf = ({ speakerUuid }) => ({ is_loaded: false, is_default_model: false, speakers: [{ speaker: { speaker_uuid: speakerUuid } }] });
  const infos = { [OLD.uuid]: infoOf(OLD), [NEW.uuid]: infoOf(NEW), [MAO.uuid]: null, [KOHAKU.uuid]: {}, [APP.uuid]: { speakers: [null, {}] } };
  const ctx = await setUp(t, { recorded: [OLD, NEW], plan: { '/aivm_models': { other: json(200, infos) } } });
  assert.deepEqual(await ctx.run(), { kept: null, otherLoaded: false });
  assert.deepEqual(ctx.recorded(), ['決めた声']);
});

test('localhost の URL は、自分の PC のエンジンとして消す。URL の環境変数がなければ、表のポートのエンジンに送る', async (t) => {
  const realFetch = globalThis.fetch;
  // [説明, 環境変数, エンジンの origin]
  const cases = [
    ['localhost', { VOICE_REPLY_AIVIS_URL: 'http://localhost:50100' }, 'http://localhost:50100'],
    ['環境変数がない', {}, `http://127.0.0.1:${AIVISSPEECH.port}`],
  ];
  for (const [label, env, origin] of cases) {
    const ctx = await setUp(t);
    // 本物のエンジンにつながないよう、行き先を偽のエンジンに差し替える
    const routed = t.mock.method(globalThis, 'fetch', routedFetch({ [origin]: ctx.engine.url }, realFetch));
    assert.deepEqual(await ctx.run({ env }), { kept: null, otherLoaded: false }, label);
    routed.mock.restore();
    assert.deepEqual(ctx.recorded(), ['決めた声'], label);
  }
});
