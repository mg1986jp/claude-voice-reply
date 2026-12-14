/**
 * 声の選び方（scripts/voices/index.js）のテスト
 *   npm test
 *
 * エンジンは、テストの中で動く偽物（test/fixtures/fake-engine.js）を使う。本物のエンジンにはつながない。
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えるので、声も音も出ない。
 * OS は Mac にそろえる（OS の声は say、AivisSpeech の音は osascript。osascript は偽の osascript、test/fixtures/fake-osascript.js）。
 * どの OS でも同じ確かめ方にするため。
 * process.env を読むテストがあるので、PC に設定された voice-reply の設定（VOICE_REPLY_*）は、初めに消しておく。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine, fail, hold } = require('./fixtures/fake-engine');
const { unreachableUrl } = require('./fixtures/route-fetch');

h.clearVoiceReplyEnv();
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const setPlatform = (value) => Object.defineProperty(process, 'platform', { ...realPlatform, value });
setPlatform('darwin');
const fake = require('./fixtures/fake-spawn').install();
const osascript = require('./fixtures/fake-osascript');
// spawn を差し替えたあとに読み込む（声と再生のモジュールは、読み込んだ時点で spawn を受け取る）
const { getOsVoice, listOsVoices, chooseVoice, prepareVoice } = require('../scripts/voices');
const { WIN_POWERSHELL } = require('../scripts/lib/windows');
const { makeDataDir, startFakeKeeper, ANSWER, macRoutes, routeSockets } = require('./fixtures/keeper-env');
const { findEngine } = require('../scripts/engines/catalog');
const { readVoice } = require('../scripts/lib/voice-settings');

/** 偽の AivisSpeech のまおのスタイル（ノーマル と あまあま） */
const AIVISSPEECH_STYLES = [{ name: 'ノーマル', id: 888753760, type: 'talk' }, { name: 'あまあま', id: 888753761, type: 'talk' }];

const finishSoon = (child) => setImmediate(() => child.finish(0));
/** 偽の osascript の動き: WAV に onFile が返す応え方で応える（onFile を渡さなければ、すぐに鳴らし終える） */
const osascriptWith = (onFile) => (child) => osascript.runOsascript(child, { onFile });
/** 偽の osascript の動き: 起動できない（error だけが来る） */
const cannotStart = (child) => setImmediate(() => child.emit('error', new Error('ENOENT: injected by test')));
/** 偽の say と osascript の動き: say は文章を受け取ったら、osascript は WAV を渡されたら、すぐに読み終えた（鳴らし終えた）ことにする */
const INSTANT = { say: (child) => child.once('input-end', () => finishSoon(child)), osascript: osascriptWith() };
/** osascript に渡した WAV のパス（行ごと） */
const passedFiles = (child) => child.input.split('\n').filter((line) => line !== '');
/** 偽の子プロセスの記録を空にし、command ごとの動きを決める（表にない command は、止められるまで終わらない） */
function resetSpawn(behaviors) {
  fake.spawned.length = 0;
  fake.onSpawn = (child) => h.lookup(behaviors, child.command, () => {})(child);
}
const spawnedBy = (command) => fake.spawned.filter((child) => child.command === command);
/** 声の種類（クラスの名前）。声がなければ null */
const nameOf = (voice) => voice && voice.constructor.name;

test('getOsVoice() は OS の声を返す（Mac は say、Windows は SAPI の声）。読み上げが動かない OS では null', (t) => {
  t.after(() => setPlatform('darwin'));
  // [OS, 声の種類]
  const cases = [
    ['darwin', 'MacSay'],
    ['win32', 'WindowsSapi'],
    ['linux', null],
  ];
  for (const [platform, expected] of cases) {
    setPlatform(platform);
    assert.equal(nameOf(getOsVoice()), expected, platform);
  }
});

test('読み上げが動かない OS では、chooseVoice() はエンジンに問い合わせずに null', async (t) => {
  const engine = await startFakeEngine(t);
  t.after(() => setPlatform('darwin'));
  setPlatform('linux');
  assert.equal(await chooseVoice({ VOICE_REPLY_AIVIS_URL: engine.url }), null);
  assert.equal(await chooseVoice(), null, '環境変数を渡さないときは process.env を使う');
  assert.deepEqual(engine.requests, []);
});

test('chooseVoice() に環境変数を渡さないときは、process.env のデータフォルダ（CLAUDE_PLUGIN_DATA）の選んだ声で選ぶ', async (t) => {
  // OS の声を選んだデータフォルダにしておく（エンジンに問い合わせない。初期値の URL には本物のエンジンが動いていることがあるため）
  // CLAUDE_PLUGIN_DATA は、ある PC とない PC があるので、名前と値の組で取っておき、消してから、あったときだけ戻す
  const savedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name === 'CLAUDE_PLUGIN_DATA'));
  t.after(() => {
    delete process.env.CLAUDE_PLUGIN_DATA;
    Object.assign(process.env, savedEnv);
  });
  process.env.CLAUDE_PLUGIN_DATA = dataDirWithVoice(t, JSON.stringify({ engine: 'os', osVoice: 'Otoya' }));
  resetSpawn(INSTANT);
  const voice = await chooseVoice();
  assert.equal(nameOf(voice), 'MacSay');
  await voice.speak('読みます。');
  assert.deepEqual(spawnedBy('say')[0].args.slice(0, 2), ['-v', 'Otoya'], '選んだ OS の声で読む');
});

test('声を選んでいないときは、AivisSpeech Engine に問い合わせて決める。応えれば AivisSpeech、応えなければ OS の声', async (t) => {
  const unreachable = unreachableUrl(t);
  // エンジンの様子: { エンジンの応え方, 声につながせる URL }
  const STATES = {
    up: { plan: {}, url: (engine) => engine.url },
    error: { plan: { '/version': { 1: fail(500) } }, url: (engine) => engine.url },
    down: { plan: {}, url: () => unreachable },
  };
  // [説明, エンジンの様子, 選ぶ声, /version への問い合わせの数]
  const cases = [
    ['エンジンが応える → AivisSpeech（失敗したら OS の声に切り替える）', 'up', 'EngineVoiceWithFallback', 1],
    ['エンジンが失敗を返す（500） → OS の声', 'error', 'MacSay', 1],
    ['エンジンにつながらない → OS の声', 'down', 'MacSay', 0],
  ];
  for (const [label, stateName, expected, probes] of cases) {
    const state = STATES[stateName];
    const engine = await startFakeEngine(t, { plan: state.plan });
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: state.url(engine) });
    assert.equal(nameOf(voice), expected, label);
    assert.equal(engine.count('/version'), probes, `${label}: /version への問い合わせ`);
  }
});

/** VOICEVOX ENGINE の偽物が返す声の一覧（ずんだもんの あまあま と ノーマル） */
const VOICEVOX_SPEAKERS = [
  {
    name: 'ずんだもん',
    speaker_uuid: 'zundamon-uuid',
    styles: [
      { name: 'あまあま', id: 1, type: 'streaming_talk' },
      { name: 'ノーマル', id: 3, type: 'streaming_talk' },
    ],
  },
];
/** 選んだ声: ずんだもん／あまあま（VOICEVOX の初期の声のノーマルと見分けられるように） */
const ZUNDAMON = { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 1, speakerName: 'ずんだもん', styleName: 'あまあま' };

/** データフォルダに current-voice.json（中身はそのまま書く）を置き、そのデータフォルダを返す */
function dataDirWithVoice(t, content) {
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(path.join(dataDir, 'current-voice.json'), content);
  return dataDir;
}

/** 偽の AivisSpeech と偽の VOICEVOX を動かす。urls は、声につながせる URL（様子 up は偽物、down は、つながらないことにする URL） */
async function startBothEngines(t) {
  const unreachable = unreachableUrl(t);
  const aivis = await startFakeEngine(t);
  const voicevox = await startFakeEngine(t, { speakers: VOICEVOX_SPEAKERS });
  const URLS = { up: (engine) => engine.url, down: () => unreachable };
  const envFor = (aivisState, voicevoxState) => ({
    VOICE_REPLY_AIVIS_URL: URLS[aivisState](aivis),
    VOICE_REPLY_VOICEVOX_URL: URLS[voicevoxState](voicevox),
  });
  return { aivis, voicevox, envFor };
}

test('選んだ声（current-voice.json）のエンジンに問い合わせて決める。OS の声を選んでいれば問い合わせずに OS の声。表にないエンジンや読めない current-voice.json は、選んでいないときと同じ', async (t) => {
  // [説明, current-voice.json の中身, AivisSpeech の様子, VOICEVOX の様子, 選ぶ声, [AivisSpeech への /version の数, VOICEVOX への /version の数]]
  const cases = [
    ['VOICEVOX の声を選んでいて、VOICEVOX が応える → VOICEVOX（失敗したら OS の声に切り替える）', JSON.stringify(ZUNDAMON), 'up', 'up', 'EngineVoiceWithFallback', [0, 1]],
    ['VOICEVOX の声を選んでいて、VOICEVOX が応えない → AivisSpeech が動いていても OS の声', JSON.stringify(ZUNDAMON), 'up', 'down', 'MacSay', [0, 0]],
    ['OS の声を選んでいる → どちらにも問い合わせずに OS の声', JSON.stringify({ engine: 'os' }), 'up', 'up', 'MacSay', [0, 0]],
    ['表にないエンジンの声を選んでいる → AivisSpeech で決める', JSON.stringify({ ...ZUNDAMON, engine: 'unknown' }), 'up', 'up', 'EngineVoiceWithFallback', [1, 0]],
    ['current-voice.json が読めない → AivisSpeech で決める', '{', 'up', 'up', 'EngineVoiceWithFallback', [1, 0]],
  ];
  for (const [label, content, aivisState, voicevoxState, expected, probes] of cases) {
    const engines = await startBothEngines(t);
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: dataDirWithVoice(t, content), ...engines.envFor(aivisState, voicevoxState) });
    assert.equal(nameOf(voice), expected, label);
    assert.deepEqual([engines.aivis.count('/version'), engines.voicevox.count('/version')], probes, `${label}: /version への問い合わせ`);
  }
});

test('外した環境変数（VOICE_REPLY_ENGINE、スタイル ID、OS の声の名前）を書いても効かず、選んだ声（current-voice.json）で決める', async (t) => {
  // VOICE_REPLY_ENGINE のほかの、外した環境変数（スタイル ID は、偽の AivisSpeech に入っていないものと、偽の VOICEVOX に入っているもの（ノーマル）を書く）
  const REMOVED = {
    VOICE_REPLY_AIVIS_STYLE: '888753762',
    VOICE_REPLY_VOICEVOX_STYLE: '3',
    VOICE_REPLY_MAC_VOICE: 'Kyoko',
    VOICE_REPLY_WIN_VOICE: 'Microsoft Ichiro Desktop',
  };
  // [説明, current-voice.json の中身（null はファイルなし）, VOICE_REPLY_ENGINE, 選ぶ声, [AivisSpeech に作らせたスタイル, VOICEVOX に作らせたスタイル], say に渡す声]
  const cases = [
    ['VOICEVOX の声を選んでいる → os と書いても、VOICEVOX の選んだ声（あまあま）', ZUNDAMON, 'os', 'EngineVoiceWithFallback', [[], ['1']], []],
    ['VOICEVOX の声を選んでいる → aivisspeech と書いても、VOICEVOX', ZUNDAMON, 'aivisspeech', 'EngineVoiceWithFallback', [[], ['1']], []],
    ['OS の声を選んでいる → aivisspeech と書いても、選んだ OS の声', { engine: 'os', osVoice: 'Otoya' }, 'aivisspeech', 'MacSay', [[], []], ['Otoya']],
    ['選んでいない → os と書いても、AivisSpeech の初期の声（まお／ノーマル）', null, 'os', 'EngineVoiceWithFallback', [['888753760'], []], []],
  ];
  for (const [label, saved, engineName, expected, styles, sayVoices] of cases) {
    const engines = await startBothEngines(t);
    resetSpawn(INSTANT);
    const dataDir = { true: () => h.makeWorkDir(t), false: () => dataDirWithVoice(t, JSON.stringify(saved)) }[String(saved === null)]();
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: dataDir, ...engines.envFor('up', 'up'), ...REMOVED, VOICE_REPLY_ENGINE: engineName });
    assert.equal(nameOf(voice), expected, label);
    await voice.speak('読みます。');
    const queried = (engine) => engine.requests.filter((request) => request.path === '/audio_query').map(({ speaker }) => speaker);
    assert.deepEqual([queried(engines.aivis), queried(engines.voicevox)], styles, label);
    assert.deepEqual(spawnedBy('say').map((child) => child.args[1]), sayVoices, label);
  }
});

test('OS の声で読むときは、選んだ OS の声の名前（current-voice.json の osVoice）を使う。名前がなければ OS の初期の声', async (t) => {
  // [説明, current-voice.json の中身, say に渡す声]
  const cases = [
    ['OS の声を選んでいる', { engine: 'os', osVoice: 'Otoya' }, 'Otoya'],
    ['エンジンの声を選んでいて、エンジンが応えないので OS の声で読む', { ...ZUNDAMON, osVoice: 'Otoya' }, 'Otoya'],
    ['OS の声の名前がない', { engine: 'os' }, 'Kyoko'],
  ];
  for (const [label, saved, sayVoice] of cases) {
    const engines = await startBothEngines(t);
    resetSpawn(INSTANT);
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: dataDirWithVoice(t, JSON.stringify(saved)), ...engines.envFor('up', 'down') });
    assert.equal(nameOf(voice), 'MacSay', label);
    await voice.speak('読みます。');
    assert.deepEqual(spawnedBy('say')[0].args.slice(0, 2), ['-v', sayVoice], label);
  }
});

test('使う声のエンジンが応えないまま 1.5 秒たったら、待つのをやめて OS の声にする', async (t) => {
  const engine = await startFakeEngine(t, { plan: { '/version': { other: hold } } });
  const started = Date.now();
  const voice = await chooseVoice({ VOICE_REPLY_AIVIS_URL: engine.url });
  const elapsed = Date.now() - started;
  assert.equal(nameOf(voice), 'MacSay');
  assert.ok(elapsed >= 1400 && elapsed < 3000, `${elapsed}ms で OS の声にした`);
  await h.waitFor(() => engine.aborted.length === 1, 5000, '応えを待つのをやめたら、問い合わせを取りやめる');
});

test('AivisSpeech の音を鳴らす osascript を起動できない、または 1 文目の WAV を読み込めなかったら（まだ何も聞こえていない）、OS の声で最初から全部読む', async (t) => {
  // [説明, 偽の osascript の動き]
  const cases = [
    ['osascript を起動できない', cannotStart],
    ['1 文目の WAV を読み込めない（started の前に failed）', osascriptWith(() => osascript.FAIL)],
  ];
  for (const [label, behavior] of cases) {
    const engine = await startFakeEngine(t);
    resetSpawn({ say: INSTANT.say, osascript: behavior });
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: engine.url });
    const segments = [];
    await voice.speak('一文目です。二文目です。', { onSegment: (segment, by) => segments.push([segment, nameOf(by)]) });
    assert.deepEqual(segments, [['一文目です。', 'EngineVoice'], ['一文目です。二文目です。', 'MacSay']], label);
    assert.equal(spawnedBy('osascript').length, 1, `${label}: AivisSpeech は音を鳴らそうとした`);
    assert.deepEqual(spawnedBy('say').map((child) => child.input), ['一文目です。二文目です。'], `${label}: OS の声で全部読む`);
  }
});

test('AivisSpeech が 1 文目を鳴らし始める前に失敗したら、OS の声で最初から全部読む（onSegment は、読み直す OS の声で全体をもう一度呼ぶ）', async (t) => {
  const engine = await startFakeEngine(t, { plan: { '/audio_query': { 1: fail(500) } } });
  resetSpawn(INSTANT);
  const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: engine.url });
  const segments = [];
  await voice.speak('一文目です。二文目です。', { onSegment: (segment, by) => segments.push([segment, nameOf(by)]) });
  assert.deepEqual(segments, [['一文目です。', 'EngineVoice'], ['一文目です。二文目です。', 'MacSay']]);
  assert.deepEqual(spawnedBy('say').map((child) => child.input), ['一文目です。二文目です。'], 'OS の声で全部読む');
  assert.deepEqual(spawnedBy('osascript').map(passedFiles), [[]], 'AivisSpeech では WAV を渡していない（何も鳴らしていない）');
});

test('AivisSpeech が読んでいる途中で失敗したら、そこでやめ、OS の声で読み直さない', async (t) => {
  const engine = await startFakeEngine(t, { plan: { '/audio_query': { 2: fail(500) } } });
  resetSpawn(INSTANT);
  const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: engine.url });
  const segments = [];
  await voice.speak('一文目です。二文目です。', { onSegment: (segment, by) => segments.push([segment, nameOf(by)]) });
  assert.deepEqual(segments, [['一文目です。', 'EngineVoice'], ['二文目です。', 'EngineVoice']]);
  assert.equal(passedFiles(spawnedBy('osascript')[0]).length, 1, '1 文目だけ鳴らす');
  assert.deepEqual(spawnedBy('say'), [], 'OS の声で読み直さない');
});

test('AivisSpeech で読んでいる間に kill() すると、AivisSpeech を止め、OS の声には切り替えない', async (t) => {
  const engine = await startFakeEngine(t);
  // osascript は started だけを書き、stop で止められるまで鳴らし終えない
  const held = [];
  resetSpawn({ say: INSTANT.say, osascript: osascriptWith((file) => {
    held.push(file);
    return osascript.HOLD;
  }) });
  const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: engine.url });
  const speaking = voice.speak('一文目です。二文目です。');
  await h.waitFor(() => held.length === 1, 5000, 'AivisSpeech が 1 文目を鳴らし始める');

  voice.kill();

  await speaking;
  const [player] = spawnedBy('osascript');
  assert.deepEqual([player.input, player.kills], [`${held[0]}\nstop\n`, []], '再生のプロセスは強制終了せず、音だけを止める');
  assert.deepEqual(spawnedBy('say'), [], 'OS の声に切り替えない');
});

test('OS の声に切り替えたあとに kill() すると、OS の声を止める', async (t) => {
  const engine = await startFakeEngine(t, { plan: { '/audio_query': { 1: fail(500) } } });
  resetSpawn({ osascript: INSTANT.osascript }); // say は、止められるまで読み終えない
  const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), VOICE_REPLY_AIVIS_URL: engine.url });
  const speaking = voice.speak('一文目です。二文目です。');
  await h.waitFor(() => spawnedBy('say').length === 1, 5000, 'OS の声に切り替えて読み始める');

  voice.kill();

  await speaking;
  assert.deepEqual(spawnedBy('say')[0].kills, ['SIGKILL']);
  assert.equal(spawnedBy('say')[0].input, '一文目です。二文目です。');
});

test('chooseVoice() に prepareVoice() の結果を渡すと、見張り役の状態で決める。ready ならエンジンの声、起動を待つ上限を超えた（starting）なら OS の声（エンジンに問い合わせない）', async (t) => {
  const engine = await startFakeEngine(t);
  const env = { VOICE_REPLY_AIVIS_URL: engine.url };
  const prepared = (state) => ({ saved: null, engine: findEngine('aivisspeech'), hold: { state } });
  assert.equal(nameOf(await chooseVoice(env, prepared('ready'))), 'EngineVoiceWithFallback');
  assert.equal(nameOf(await chooseVoice(env, prepared('starting'))), 'MacSay');
  assert.deepEqual(engine.requests, [], '見張り役の状態で決めるときは、エンジンに問い合わせない');
  // 見張り役につながっていないとき（利用者のエンジンなど）は、エンジンに問い合わせる
  assert.equal(nameOf(await chooseVoice(env, { ...prepared('ready'), hold: null })), 'EngineVoiceWithFallback');
  assert.equal(engine.count('/version'), 1);
  // OS の声を選んでいれば（使う声のエンジンがない）、OS の声
  assert.equal(nameOf(await chooseVoice(env, { saved: null, engine: null, hold: null })), 'MacSay');
});

test('順番を待っている間に声を選び直していたら、同じエンジンの声なら新しい声で、ほかのエンジンの声なら、用意したエンジンの前の声で読む', async (t) => {
  const [NORMAL, AMAAMA] = AIVISSPEECH_STYLES;
  const aivisVoice = ({ id, name }) => ({ engine: 'aivisspeech', speakerUuid: 'fake-mao', styleId: id, speakerName: 'まお', styleName: name, osVoice: null });
  // 前の声は、初期の声（ノーマル）でない声にする（前の声で読んだことを、初期の声で読んだことと見分けるため）
  const before = aivisVoice(AMAAMA);
  // [説明, 順番を待っている間に選んだ声（current-voice.json の中身）, 読むスタイル]
  const cases = [
    ['選び直していない', JSON.stringify(before), AMAAMA],
    ['同じエンジンのほかの声', JSON.stringify(aivisVoice(NORMAL)), NORMAL],
    ['ほかのエンジンの声', JSON.stringify(ZUNDAMON), AMAAMA],
    ['OS の声', JSON.stringify({ engine: 'os' }), AMAAMA],
    ['current-voice.json を読めなくなった', '{', AMAAMA],
  ];
  for (const [label, latest, style] of cases) {
    const engine = await startFakeEngine(t, { speakers: [{ name: 'まお', speaker_uuid: 'fake-mao', styles: AIVISSPEECH_STYLES }] });
    resetSpawn(INSTANT);
    const prepared = { saved: before, engine: findEngine('aivisspeech'), hold: { state: 'ready' } };
    const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: dataDirWithVoice(t, latest), VOICE_REPLY_AIVIS_URL: engine.url }, prepared);
    await voice.speak('読みます。');
    const queried = engine.requests.filter((request) => request.path === '/audio_query').map(({ speaker }) => speaker);
    assert.deepEqual(queried, [String(style.id)], label);
  }
});

test('選んだ声も同じ話者もエンジンになければ、初期の声（まお）で読み、選んだ声を初期の声に戻す', async (t) => {
  const engine = await startFakeEngine(t);
  const lost = { engine: 'aivisspeech', speakerUuid: 'fake-hana', styleId: 31, speakerName: '花', styleName: 'ノーマル', osVoice: null };
  const dataDir = dataDirWithVoice(t, JSON.stringify(lost));
  resetSpawn(INSTANT);
  const voice = await chooseVoice({ CLAUDE_PLUGIN_DATA: dataDir, VOICE_REPLY_AIVIS_URL: engine.url });
  await voice.speak('読みます。');
  assert.equal(engine.requests.find((request) => request.path === '/audio_query').speaker, '888753760');
  assert.equal(readVoice(dataDir).speakerName, 'まお');
  assert.equal(fs.existsSync(path.join(dataDir, 'lost-voice.json')), true, '知らせを書く');
});

test('prepareVoice() は、データフォルダがないとき、読み上げが動かない OS では、見張り役を使わない（hold は null）', async (t) => {
  t.after(() => setPlatform('darwin'));
  const noData = await prepareVoice({}, 'S1');
  assert.deepEqual([noData.saved, noData.engine.name, noData.hold], [null, 'aivisspeech', null], 'データフォルダがない（初期の AivisSpeech Engine）');
  setPlatform('linux');
  const dataDir = makeDataDir(t);
  fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(ZUNDAMON));
  const linux = await prepareVoice({ CLAUDE_PLUGIN_DATA: dataDir }, 'S1');
  assert.deepEqual([linux.engine.name, linux.hold], ['voicevox', null], '読み上げが動かない OS');
});

test('prepareVoice() は、使う声のエンジンでない見張り役に release を送り、使う声のエンジンの見張り役につながったままにする', async (t) => {
  // [説明, current-voice.json の中身, AivisSpeech Engine の見張り役に届く命令, VOICEVOX ENGINE の見張り役に届く命令, hold の状態]
  const cases = [
    ['VOICEVOX の声', ZUNDAMON, [{ type: 'release', session: 'S1' }], [{ type: 'hold', session: 'S1', at: 1234 }], 'ready'],
    ['OS の声', { engine: 'os' }, [{ type: 'release', session: 'S1' }], [{ type: 'release', session: 'S1' }], null],
  ];
  for (const [label, saved, toAivis, toVoicevox, holdState] of cases) {
    const dataDir = makeDataDir(t);
    fs.writeFileSync(path.join(dataDir, 'current-voice.json'), JSON.stringify(saved));
    // Mac として動かしているので、Mac のソケットのパスにつなぐ。そのつなぐ先を偽の見張り役に向ける
    routeSockets(t, macRoutes(dataDir));
    const aivis = await startFakeKeeper(t, dataDir, findEngine('aivisspeech'));
    const voicevox = await startFakeKeeper(t, dataDir, findEngine('voicevox'), { hold: ANSWER.send('ready') });
    const prepared = await prepareVoice({ CLAUDE_PLUGIN_DATA: dataDir }, 'S1', 1234);
    assert.deepEqual(aivis.messages, toAivis, `${label}: AivisSpeech Engine`);
    assert.deepEqual(voicevox.messages, toVoicevox, `${label}: VOICEVOX ENGINE`);
    assert.equal(prepared.hold?.state ?? null, holdState, label);
    prepared.hold?.close();
  }
});

test('名前を渡した getOsVoice()（声を選ぶ画面の試し聞き）と listOsVoices() は、OS ごとの声を使う（Mac は say、Windows は SAPI の声）。読み上げが動かない OS では null', async (t) => {
  t.after(() => setPlatform('darwin'));
  // [OS, 名前を渡した getOsVoice() の声の種類, 声の一覧を出すコマンド, そのコマンドの出力, listOsVoices() が返す声]
  const cases = [
    ['darwin', 'MacSay', 'say', 'Kyoko               ja_JP    # こんにちは\n', { name: 'Kyoko', displayName: 'Kyoko', spokenName: 'Kyoko' }],
    [
      'win32',
      'WindowsSapi',
      WIN_POWERSHELL,
      'Microsoft Haruka Desktop\r\n',
      { name: 'Microsoft Haruka Desktop', displayName: 'Haruka', spokenName: 'Haruka' },
    ],
  ];
  for (const [platform, voiceName, command, output, listed] of cases) {
    setPlatform(platform);
    resetSpawn({
      [command]: (child) => setImmediate(() => {
        child.stdout.write(output);
        setImmediate(() => child.finish(0));
      }),
    });
    assert.equal(nameOf(getOsVoice({}, listed.name)), voiceName, platform);
    assert.deepEqual(await listOsVoices(), [listed], platform);
    assert.deepEqual(spawnedBy(command).length, 1, platform);
  }
  setPlatform('linux');
  resetSpawn({});
  assert.equal(getOsVoice({}, 'Kyoko'), null);
  assert.equal(await listOsVoices(), null);
  assert.deepEqual(fake.spawned, [], 'コマンドを起動しない');
});

test('声を選ぶ画面の試し聞き（getOsVoice() に名前を渡して render() で書く）で、名前が空なら、OS ごとの初期の声で書く', async (t) => {
  t.after(() => setPlatform('darwin'));
  // [OS, 書くコマンド, 書いた声（say は -v の次の引数、SAPI は環境変数 VOICE_REPLY_SAPI_VOICE）, 初期の声]
  const cases = [
    ['darwin', 'say', (child) => child.args[1], 'Kyoko'],
    ['win32', WIN_POWERSHELL, (child) => child.options.env.VOICE_REPLY_SAPI_VOICE, 'Microsoft Haruka Desktop'],
  ];
  for (const [platform, command, writtenVoice, defaultVoice] of cases) {
    setPlatform(platform);
    resetSpawn({ [command]: (child) => child.once('input-end', () => finishSoon(child)) });
    assert.equal(await getOsVoice({}, '').render('こんにちは。', 'preview/0.wav'), true, platform);
    assert.deepEqual(spawnedBy(command).map(writtenVoice), [defaultVoice], platform);
  }
});
