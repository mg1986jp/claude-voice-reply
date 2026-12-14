/**
 * エンジンの声（scripts/voices/engine-voice.js）のテスト
 *   npm test
 *
 * 読み方（文に分ける、作りながら鳴らす、止める、失敗したとき、WAV の片付け）は、どのエンジンも同じ処理なので、AivisSpeech Engine の表で確かめる。
 * エンジンの表やエンジン共通の決まりで変わるところ（使うスタイルの種類、選んだ声のスタイルの探し方、初期の声、速さ、URL）は、
 * AivisSpeech Engine と VOICEVOX ENGINE の両方の表で確かめる。
 *
 * エンジンは、テストの中で動く偽物（test/fixtures/fake-engine.js）を使う。本物のエンジンにはつながない。
 * 音は、child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えて鳴らさない。
 * 鳴らし方は Mac（偽の osascript、test/fixtures/fake-osascript.js）にそろえる
 * （どの OS でも同じ確かめ方にするため。Windows の鳴らし方は wav-player.test.js で確かめる）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine, fail, hold } = require('./fixtures/fake-engine');
const { unreachableUrl } = require('./fixtures/route-fetch');

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...realPlatform, value: 'darwin' });
const fake = require('./fixtures/fake-spawn').install();
const osascript = require('./fixtures/fake-osascript');
// spawn を差し替えたあとに読み込む（scripts/lib/wav-player.js は読み込んだ時点で spawn を受け取る）
const engineVoice = require('../scripts/voices/engine-voice');
const { PreviewCache } = require('../scripts/voices/preview-cache');
const { EngineActivity } = require('../scripts/voices/preview-prefetch');
const { findEngine } = require('../scripts/engines/catalog');

/** エンジン共通の読み上げ処理を、AivisSpeech Engine の表で作る */
const aivisspeech = { create: (env) => engineVoice.create(findEngine('aivisspeech'), env), SpeakOutcome: engineVoice.SpeakOutcome };
/** 表にあるエンジンの名前 */
const ENGINE_NAMES = ['aivisspeech', 'voicevox'];
/** そのエンジンの URL の環境変数の名前（VOICE_REPLY_AIVIS_URL、VOICE_REPLY_VOICEVOX_URL） */
const urlEnv = (engineName) => `VOICE_REPLY_${findEngine(engineName).voice.envPrefix}_URL`;
/** 外したスタイル ID の環境変数の名前（VOICE_REPLY_AIVIS_STYLE、VOICE_REPLY_VOICEVOX_STYLE。書いても効かないことを確かめる） */
const styleEnv = (engineName) => `VOICE_REPLY_${findEngine(engineName).voice.envPrefix}_STYLE`;
/** そのエンジンのスタイル ID だけが分かる、選んだ声（current-voice.json。話者とスタイルの名前はない） */
const savedStyle = (engineName, styleId) => ({ engine: engineName, speakerUuid: null, styleId, speakerName: null, styleName: null, osVoice: null });

const { SpeakOutcome } = aivisspeech;

/** フォルダの中のファイル名。フォルダがなければ空 */
function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** 偽の osascript に渡された WAV: { file, text（WAV の中身）, filesAtPlay（鳴らし始めたときに、同じフォルダにあったファイル） } */
function recordPlay(file) {
  return { file, text: fs.readFileSync(file, 'utf8'), filesAtPlay: fs.readdirSync(path.dirname(file)) };
}

/** 声が osascript を起動するたびに、偽の osascript に受け答えさせる。WAV への応え方は onFile(file, child) が返す */
const useOsascript = (onFile) => {
  fake.onSpawn = (child) => osascript.runOsascript(child, { onFile });
};

/** WAV への応え方: 渡された WAV を記録し、すぐに最後まで鳴らす */
const playInstantly = (played) => (file) => {
  played.push(recordPlay(file));
  return osascript.PLAY;
};

/** WAV への応え方: started だけを書いて鳴らし続ける。held に { file, child } を入れる（テストが osascript.finishPlaying(child) で鳴らし終える） */
const holdPlaying = (held) => (file, child) => {
  held.push({ file, child });
  return osascript.HOLD;
};

/**
 * 偽のエンジンと、それにつなぐ声を用意する。偽の osascript は、渡された WAV をすぐに鳴らし終える
 * @param {{ env?: object, speakers?: object[], plan?: object, userDict?: object, engineName?: string, saved?: object|null }} options
 *   engineName は表のエンジンの名前（初期値は aivisspeech）、saved は選んだ声（current-voice.json を読んだ形）。
 *   speakers、plan、userDict は偽のエンジンに渡す
 */
async function setup(t, { env = {}, speakers, plan, userDict, engineName = 'aivisspeech', saved = null } = {}) {
  const dataDir = h.makeWorkDir(t);
  const engine = await startFakeEngine(t, { speakers, plan, userDict });
  const played = [];
  fake.spawned.length = 0;
  useOsascript(playInstantly(played));
  const voice = engineVoice.create(findEngine(engineName), { CLAUDE_PLUGIN_DATA: dataDir, [urlEnv(engineName)]: engine.url, ...env }, saved);
  return { dataDir, audioDir: path.join(dataDir, 'audio'), engine, voice, played };
}

/** 1 文を読ませて、audio_query と synthesis に使ったスタイル ID を返す（どちらも同じ ID のはず） */
async function usedStyle(env, label) {
  assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.FINISHED, label);
  const used = env.engine.requests.filter((request) => request.path !== '/speakers').map(({ speaker }) => speaker);
  assert.equal(new Set(used).size, 1, `${label}: audio_query と synthesis に同じスタイルを使う`);
  return used[0];
}

/** 読ませて、結果と onSegment に渡されたもの（{ segment, by }）を返す */
async function speakRecording(voice, text) {
  const segments = [];
  const outcome = await voice.speak(text, { onSegment: (segment, by) => segments.push({ segment, by }) });
  return { outcome, segments };
}

test('最後まで読む: 文ごとに audio_query → synthesis で WAV を作って順に鳴らし、文ごとに onSegment(文, この声) を呼ぶ', async (t) => {
  const env = await setup(t);
  const sentences = ['一文目です。', '二文目です！', '三行目'];

  const { outcome, segments } = await speakRecording(env.voice, '一文目です。二文目です！\n三行目');

  assert.equal(outcome, SpeakOutcome.FINISHED);
  assert.deepEqual(segments.map(({ segment }) => segment), sentences);
  assert.ok(segments.every(({ by }) => by === env.voice), 'onSegment には、読んでいるこの声を渡す');
  assert.deepEqual(env.played.map(({ text }) => text), sentences.map((sentence) => `WAV:${sentence}`), '作った順に鳴らす');
  assert.deepEqual(
    env.engine.requests.map(({ path: target, speaker, text }) => [target, speaker, text]),
    [
      ['/speakers', null, null],
      ...sentences.flatMap((sentence) => [['/audio_query', '888753760', sentence], ['/synthesis', '888753760', null]]),
    ],
    '声の一覧を 1 回だけ問い合わせ、文ごとに初期の声（まお／ノーマル）で作る',
  );
  const syntheses = env.engine.requests.filter((request) => request.path === '/synthesis');
  assert.deepEqual(syntheses.map(({ query }) => query.speedScale), [1.4, 1.4, 1.4], '初期の速さ 1.4 で作る');
  assert.deepEqual(syntheses.map(({ query }) => query.postPhonemeLength), [0.4, 0.4, 0.4], '初期の文と文の間 0.4 で作る');
  assert.equal(fake.spawned.length, 1, 'osascript は 1 つだけ起動し、文ごとに WAV のパスを渡す');
  assert.deepEqual(listDir(env.audioDir), [], 'WAV は残らない');
});

test('1 文を鳴らしている間に、次の文を作る（onSegment を渡さなくても読める）', async (t) => {
  const env = await setup(t);
  const held = [];
  useOsascript(holdPlaying(held));

  const speaking = env.voice.speak('一文目です。二文目です。');
  await h.waitFor(() => held.length === 1, 5000, '1 文目を鳴らし始める');
  await h.waitFor(() => env.engine.count('/synthesis') === 2, 5000, '1 文目を鳴らしている間に、2 文目を作る');
  osascript.finishPlaying(held[0].child);
  await h.waitFor(() => held.length === 2, 5000, '1 文目を鳴らし終えたら、2 文目を鳴らす');
  osascript.finishPlaying(held[1].child);

  assert.equal(await speaking, SpeakOutcome.FINISHED);
  assert.deepEqual(listDir(env.audioDir), []);
});

test('選んだスタイル（選んでいなければ初期の声）がエンジンに入っていれば、それを使い、入っていなければ入っている声の最初のスタイル（読み上げ用のもの）を使う', async (t) => {
  // [説明, エンジンの声の一覧, 選んだ声, 使うスタイル ID]
  const cases = [
    ['選んでいなくて、初期の声（まお／ノーマル）が入っていれば、それを使う', [{ styles: [{ id: 1, type: 'talk' }, { id: 888753760, type: 'talk' }] }], null, '888753760'],
    ['選んだスタイル（負の数の ID）が入っていれば、それを使う', [{ styles: [{ id: 1 }, { id: -5 }] }], savedStyle('aivisspeech', -5), '-5'],
    ['入っていなければ、最初の声の最初のスタイル', [{ styles: [{ id: 5, type: 'talk' }] }, { styles: [{ id: 6, type: 'talk' }] }], null, '5'],
    ['歌の種類（sing）のスタイルは飛ばす', [{ styles: [{ id: 7, type: 'sing' }, { id: 8, type: 'talk' }] }], null, '8'],
    ['type のないスタイルは、読み上げ用として扱う', [{ styles: [{ id: 9 }] }], null, '9'],
    ['形のおかしい声とスタイルは飛ばす', [null, { name: 'styles なし' }, { styles: 'x' }, { styles: [null, { id: '10' }, { id: 1.5 }, { id: 11 }] }], null, '11'],
  ];
  for (const [label, speakers, saved, expected] of cases) {
    const env = await setup(t, { speakers, saved });
    assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.FINISHED, label);
    const used = env.engine.requests.filter((request) => request.path !== '/speakers').map(({ speaker }) => speaker);
    assert.deepEqual(used, [expected, expected], label);
  }
});

test('1 文目の音声を作るまでにエンジンが失敗したら FAILED_BEFORE_START（何も鳴らさず、WAV も残さない）', async (t) => {
  const unreachable = unreachableUrl(t);
  // [説明, エンジンの声の一覧, エンジンの応え方, ほかの環境変数]
  const cases = [
    ['声が 1 つも入っていない', [], {}, {}],
    ['声の一覧が配列でない', {}, {}, {}],
    ['声の一覧の問い合わせが失敗（500）', undefined, { '/speakers': { 1: fail(500) } }, {}],
    ['1 文目の audio_query が失敗（500）', undefined, { '/audio_query': { 1: fail(500) } }, {}],
    ['1 文目の synthesis が失敗（422）', undefined, { '/synthesis': { 1: fail(422) } }, {}],
    ['エンジンにつながらない', undefined, {}, { VOICE_REPLY_AIVIS_URL: unreachable }],
  ];
  for (const [label, speakers, plan, extraEnv] of cases) {
    const env = await setup(t, { speakers, plan, env: extraEnv });
    assert.equal(await env.voice.speak('一文目です。二文目です。'), SpeakOutcome.FAILED_BEFORE_START, label);
    assert.deepEqual(env.played, [], `${label}: 何も鳴らさない`);
    assert.deepEqual(listDir(env.audioDir), [], `${label}: WAV を残さない`);
  }
});

test('2 文目からを作るのに失敗したら FAILED（鳴らしていた 1 文目は最後まで鳴らし、そこでやめる）', async (t) => {
  // [説明, エンジンの応え方]
  const cases = [
    ['2 文目の audio_query が失敗', { '/audio_query': { 2: fail(500) } }],
    ['2 文目の synthesis が失敗', { '/synthesis': { 2: fail(500) } }],
  ];
  for (const [label, plan] of cases) {
    const env = await setup(t, { plan });
    assert.equal(await env.voice.speak('一文目です。二文目です。三文目です。'), SpeakOutcome.FAILED, label);
    assert.deepEqual(env.played.map(({ text }) => text), ['WAV:一文目です。'], `${label}: 1 文目だけ鳴らす`);
    assert.equal(env.engine.count('/audio_query'), 2, `${label}: 3 文目は作らない`);
    assert.deepEqual(listDir(env.audioDir), [], `${label}: WAV を残さない`);
  }
});

test('1 文目の音を鳴らし始める前に失敗したら（osascript を起動できない、WAV を読み込めない）FAILED_BEFORE_START、鳴らし始めてから osascript が終われば FAILED。どれも 2 文目は鳴らさず、作っておいた 2 文目の WAV も消す', async (t) => {
  // [説明, 1 文目の WAV への応え方, 失敗のさせ方, 結果]
  const cases = [
    ['osascript を起動できない（error だけが来る）', osascript.SILENT, (child) => child.emit('error', new Error('ENOENT: injected by test')), SpeakOutcome.FAILED_BEFORE_START],
    ['1 文目の WAV を読み込めない（started の前に failed）', osascript.SILENT, (child) => osascript.writeLines(child, osascript.FAILED_LINE), SpeakOutcome.FAILED_BEFORE_START],
    ['1 文目を鳴らし始めてから、osascript が失敗で終わる', osascript.HOLD, (child) => child.finish(1), SpeakOutcome.FAILED],
  ];
  for (const [label, response, failure, expected] of cases) {
    const env = await setup(t);
    const held = [];
    useOsascript((file, child) => {
      held.push({ file, child });
      return response;
    });
    const speaking = env.voice.speak('一文目です。二文目です。');
    await h.waitFor(() => held.length === 1 && listDir(env.audioDir).length === 2, 5000, `${label}: 1 文目を渡している間に、2 文目の WAV ができる`);
    failure(held[0].child);
    assert.equal(await speaking, expected, label);
    assert.equal(held.length, 1, `${label}: 2 文目は渡さない`);
    assert.deepEqual(listDir(env.audioDir), [], `${label}: 2 文目の WAV も消す`);
  }
});

test('1 文目を鳴らしたあと、2 文目を osascript が読み込めなければ（failed）FAILED（OS の声で読み直さない）', async (t) => {
  const env = await setup(t);
  // [何番目の WAV か → 応え方]: 1 つ目は鳴らし終え、2 つ目は読み込めない
  const responses = { 1: osascript.PLAY, 2: osascript.FAIL };
  useOsascript((file) => {
    env.played.push(recordPlay(file));
    return responses[env.played.length];
  });
  assert.equal(await env.voice.speak('一文目です。二文目です。'), SpeakOutcome.FAILED);
  assert.deepEqual(env.played.map(({ text }) => text), ['WAV:一文目です。', 'WAV:二文目です。'], '2 文目も渡したが、鳴らせなかった');
  assert.deepEqual(listDir(env.audioDir), []);
});

test('鳴らしている途中で kill() すると、osascript に stop と書いて音を止め、作りかけの次の文の要求を取りやめて STOPPED。osascript は強制終了せず、標準入力を閉じて終わらせる', async (t) => {
  const env = await setup(t, { plan: { '/synthesis': { 2: hold } } });
  const held = [];
  useOsascript(holdPlaying(held));
  const speaking = env.voice.speak('一文目です。二文目です。');
  await h.waitFor(() => held.length === 1 && env.engine.count('/synthesis') === 2, 5000, '1 文目を鳴らし、2 文目を作っている');

  env.voice.kill();

  assert.equal(await speaking, SpeakOutcome.STOPPED);
  const [{ file, child }] = held;
  assert.equal(child.input, `${file}\nstop\n`);
  await h.waitFor(() => child.exitCode === 0, 5000, 'osascript が自分で終わる');
  assert.deepEqual(child.kills, []);
  await h.waitFor(() => env.engine.aborted.length === 1, 5000, 'エンジンに、要求の取りやめが届く');
  assert.deepEqual(env.engine.aborted.map(({ path: target, n }) => [target, n]), [['/synthesis', 2]]);
  assert.deepEqual(listDir(env.audioDir), []);
});

test('エンジンの応えを待っている間に kill() すると、その要求を取りやめて STOPPED（何も鳴らさない）', async (t) => {
  // [説明, エンジンの応え方, 待っている要求]
  const cases = [
    ['声の一覧を待っている間', { '/speakers': { 1: hold } }, ['/speakers', 1]],
    ['1 文目の WAV を作っている間', { '/synthesis': { 1: hold } }, ['/synthesis', 1]],
  ];
  for (const [label, plan, [target, n]] of cases) {
    const env = await setup(t, { plan });
    const speaking = env.voice.speak('一文目です。二文目です。');
    await h.waitFor(() => env.engine.count(target) === n, 5000, `${label}: エンジンが応えずに止まっている`);
    env.voice.kill();
    assert.equal(await speaking, SpeakOutcome.STOPPED, label);
    await h.waitFor(() => env.engine.aborted.length === 1, 5000, `${label}: エンジンに、要求の取りやめが届く`);
    assert.deepEqual(env.engine.aborted.map((request) => [request.path, request.n]), [[target, n]], label);
    assert.deepEqual(env.played, [], `${label}: 何も鳴らさない`);
    assert.deepEqual(listDir(env.audioDir), [], `${label}: WAV を残さない`);
  }
});

test('kill() してから speak() すると、エンジンに問い合わせず、osascript も起動せずに STOPPED', async (t) => {
  const env = await setup(t);
  env.voice.kill();
  assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.STOPPED);
  assert.deepEqual(env.engine.requests, []);
  assert.deepEqual(fake.spawned, []);
});

test('次の文に取りかかるとき（onSegment の中）に kill() すると、もうできていたその文の WAV を消して STOPPED', async (t) => {
  const env = await setup(t);
  const held = [];
  useOsascript(holdPlaying(held));
  const speaking = env.voice.speak('一文目です。二文目です。', {
    onSegment: (segment) => h.lookup({ '二文目です。': () => env.voice.kill() }, segment, () => {})(),
  });
  await h.waitFor(() => held.length === 1 && listDir(env.audioDir).length === 2, 5000, '1 文目を鳴らしている間に、2 文目の WAV ができる');
  osascript.finishPlaying(held[0].child);

  assert.equal(await speaking, SpeakOutcome.STOPPED);
  assert.equal(held.length, 1, '2 文目は鳴らさない');
  assert.deepEqual(listDir(env.audioDir), [], '2 文目の WAV も消す');
});

test('WAV は、鳴らし終えたらすぐに消す（次の文を鳴らし始めるときには、前の文の WAV はない）', async (t) => {
  const env = await setup(t);
  assert.equal(await env.voice.speak('一。二。三。'), SpeakOutcome.FINISHED);
  assert.equal(env.played.length, 3);
  assert.ok(env.played.every(({ file }) => path.dirname(file) === env.audioDir), 'WAV はデータフォルダの audio/ に置く');
  for (const index of [1, 2]) {
    const previous = path.basename(env.played[index - 1].file);
    assert.equal(env.played[index].filesAtPlay.includes(previous), false, `${index + 1} 文目を鳴らし始めるときに、${index} 文目の WAV はない`);
  }
  assert.deepEqual(listDir(env.audioDir), []);
});

test('WAV を消せないときは、そのまま残す（古くなってから片付ける）', async (t) => {
  const env = await setup(t);
  const restores = [];
  useOsascript((file) => {
    env.played.push(recordPlay(file));
    restores.push(h.hookFs('rmSync', { [file]: { other: h.throws('EBUSY') } }));
    return osascript.PLAY;
  });
  let outcome;
  try {
    outcome = await env.voice.speak('読みます。');
  } finally {
    restores.forEach((restore) => restore());
  }
  assert.equal(outcome, SpeakOutcome.FINISHED);
  assert.deepEqual(listDir(env.audioDir), [path.basename(env.played[0].file)]);
});

test('読み始めるときに、1 時間より前の WAV を片付ける（WAV でないファイル、新しい WAV、調べられない WAV は残す）', async (t) => {
  const env = await setup(t);
  const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000);
  // [ファイル名, 更新した時刻, 残るか]
  const files = [
    ['00000000-0000-4000-8000-000000000001.wav', hoursAgo(2), false],
    ['00000000-0000-4000-8000-000000000002.wav', hoursAgo(0.5), true],
    ['00000000-0000-4000-8000-000000000003.wav', hoursAgo(2), true], // 調べられない（下で statSync を失敗させる）
    ['note.txt', hoursAgo(2), true],
  ];
  fs.mkdirSync(env.audioDir, { recursive: true });
  for (const [name, time] of files) {
    fs.writeFileSync(path.join(env.audioDir, name), '');
    fs.utimesSync(path.join(env.audioDir, name), time, time);
  }
  const restore = h.hookFs('statSync', { [path.join(env.audioDir, files[2][0])]: { other: h.throws('EBUSY') } });
  let outcome;
  try {
    outcome = await env.voice.speak('読みます。');
  } finally {
    restore();
  }

  assert.equal(outcome, SpeakOutcome.FINISHED);
  assert.deepEqual(listDir(env.audioDir).sort(), files.filter(([, , kept]) => kept).map(([name]) => name).sort());
});

test('データフォルダが渡されないときは、WAV を OS の一時フォルダの voice-reply-audio に置く', async (t) => {
  const engine = await startFakeEngine(t);
  const played = [];
  fake.spawned.length = 0;
  useOsascript(playInstantly(played));
  // OS の一時フォルダを、このテストだけのフォルダに差し替える（本物の一時フォルダの voice-reply-audio は、
  // プラグイン本体の読み上げも使うので、テストでは作りも消しもしない）
  const tempRoot = h.makeWorkDir(t);
  t.mock.method(os, 'tmpdir', () => tempRoot);

  const voice = aivisspeech.create({ VOICE_REPLY_AIVIS_URL: engine.url });
  assert.equal(await voice.speak('読みます。'), SpeakOutcome.FINISHED);
  assert.equal(path.dirname(played[0].file), path.join(tempRoot, 'voice-reply-audio'));
  assert.deepEqual(listDir(path.join(tempRoot, 'voice-reply-audio')), [], '鳴らし終えた WAV は消す');
});

test('読むもの（文字か数字）がない文章は、エンジンに問い合わせずに FINISHED', async (t) => {
  // [文章]
  const texts = ['', '---。', '  \n  '];
  for (const text of texts) {
    const env = await setup(t);
    assert.equal(await env.voice.speak(text), SpeakOutcome.FINISHED, JSON.stringify(text));
    assert.deepEqual(env.engine.requests, [], JSON.stringify(text));
    assert.deepEqual(fake.spawned, [], JSON.stringify(text));
  }
});

test('外したスタイル ID の環境変数（VOICE_REPLY_AIVIS_STYLE、VOICE_REPLY_VOICEVOX_STYLE）は、書いても読まず、選んだ声か初期の声を使う', async (t) => {
  for (const engineName of ENGINE_NAMES) {
    const defaultId = findEngine(engineName).voice.defaultStyleId;
    // 最初のスタイルを 1000 にし、環境変数に書くスタイル（12）と初期の声も入れておく
    const speakers = [{ speaker_uuid: 'speaker-uuid', styles: [{ id: 1000 }, { id: 12 }, { id: defaultId }] }];
    // [説明, 選んだ声, 環境変数, 使うスタイル ID]
    const cases = [
      ['選んでいなければ、初期の声', null, { [styleEnv(engineName)]: '12' }, String(defaultId)],
      ['選んでいれば、選んだスタイル', savedStyle(engineName, 1000), { [styleEnv(engineName)]: '12' }, '1000'],
      ['ほかのエンジンの名前の環境変数も読まない', null, { VOICE_REPLY_AIVIS_STYLE: '12', VOICE_REPLY_VOICEVOX_STYLE: '12' }, String(defaultId)],
    ];
    for (const [label, saved, styleSettings, expected] of cases) {
      const env = await setup(t, { engineName, speakers, saved, env: styleSettings });
      assert.equal(await usedStyle(env, `${engineName}: ${label}`), expected, `${engineName}: ${label}`);
    }
  }
});

test('VOICE_REPLY_ENGINE_SPEED は、AivisSpeech と VOICEVOX のどちらの声にも効き、0.5〜2.0 の数だけを使う。ないときと範囲の外は初期値の 1.4 にする', async (t) => {
  // [説明, 速さの環境変数, synthesis に送る speedScale]
  const cases = [
    ['ない', {}, 1.4],
    ['一番遅い', { VOICE_REPLY_ENGINE_SPEED: '0.5' }, 0.5],
    ['一番速い', { VOICE_REPLY_ENGINE_SPEED: '2.0' }, 2],
    ['範囲の中', { VOICE_REPLY_ENGINE_SPEED: '1.25' }, 1.25],
    ['数で始まっていれば、その数を使う（Number.parseFloat と同じ）', { VOICE_REPLY_ENGINE_SPEED: '1.3x' }, 1.3],
    ['範囲の外（遅すぎる）', { VOICE_REPLY_ENGINE_SPEED: '0.49' }, 1.4],
    ['範囲の外（速すぎる）', { VOICE_REPLY_ENGINE_SPEED: '2.01' }, 1.4],
    ['数でない', { VOICE_REPLY_ENGINE_SPEED: 'abc' }, 1.4],
    ['空', { VOICE_REPLY_ENGINE_SPEED: '' }, 1.4],
    ['エンジンごとの古い名前は読まない', { VOICE_REPLY_AIVIS_SPEED: '0.8', VOICE_REPLY_VOICEVOX_SPEED: '0.8' }, 1.4],
  ];
  for (const engineName of ENGINE_NAMES) {
    const env = await setup(t, { engineName });
    for (const [label, speedEnv, expected] of cases) {
      const voice = engineVoice.create(findEngine(engineName), { CLAUDE_PLUGIN_DATA: env.dataDir, [urlEnv(engineName)]: env.engine.url, ...speedEnv });
      assert.equal(await voice.speak('読みます。'), SpeakOutcome.FINISHED, `${engineName}: ${label}`);
      assert.equal(env.engine.requests.at(-1).query.speedScale, expected, `${engineName}: ${label}`);
    }
  }
});

test('読み上げに使うスタイルの種類は、どのエンジンも talk と streaming_talk（type がないものは talk）。歌の種類（sing、singing_teacher、frame_decode）と知らない種類は使わない', async (t) => {
  // 初期の声（表の defaultStyleId）が入っていない一覧。歌う人の声が先に並ぶ
  const speakers = [
    {
      name: '歌う人',
      speaker_uuid: 'singer',
      styles: [
        { name: 'ハミング', id: 6000, type: 'sing' },
        { name: '先生', id: 6001, type: 'singing_teacher' },
        { name: 'フレーム', id: 6002, type: 'frame_decode' },
      ],
    },
    {
      name: '話す人',
      speaker_uuid: 'talker',
      styles: [
        { name: '知らない種類', id: 200, type: 'whisper' },
        { name: '流れ', id: 201, type: 'streaming_talk' },
        { name: 'ふつう', id: 202, type: 'talk' },
        { name: '種類なし', id: 203 },
      ],
    },
  ];
  // [説明, 選んだスタイル ID, 使うスタイル ID]
  const cases = [
    ['選んでいなければ、歌の種類と知らない種類を飛ばした、最初の読み上げ用のスタイル（streaming_talk）', null, '201'],
    ['streaming_talk のスタイルを選べば、それ', 201, '201'],
    ['talk のスタイルを選べば、それ', 202, '202'],
    ['type のないスタイルを選べば、talk として、それ', 203, '203'],
    ['sing のスタイルを選んでも使わず、最初の読み上げ用のスタイル', 6000, '201'],
    ['singing_teacher のスタイルを選んでも使わない', 6001, '201'],
    ['frame_decode のスタイルを選んでも使わない', 6002, '201'],
    ['知らない種類のスタイルを選んでも使わない', 200, '201'],
  ];
  for (const engineName of ENGINE_NAMES) {
    for (const [label, styleId, expected] of cases) {
      const saved = { true: null, false: savedStyle(engineName, styleId) }[String(styleId === null)];
      const env = await setup(t, { engineName, speakers, saved });
      assert.equal(await usedStyle(env, `${engineName}: ${label}`), expected, `${engineName}: ${label}`);
    }
    assert.deepEqual(
      engineVoice.defaultVoice(findEngine(engineName), speakers),
      { engine: engineName, speakerUuid: 'talker', styleId: 201, speakerName: '話す人', styleName: '流れ' },
      `${engineName}: setup で書く初期の声も、同じ決まりで選ぶ`,
    );
  }
});

test('初期の声は、表の defaultStyleId（AivisSpeech はまお／ノーマル、VOICEVOX は streaming_talk のずんだもん／ノーマル）', async (t) => {
  // [エンジン, 声の一覧, 使うスタイル ID]
  const cases = [
    ['aivisspeech', [{ styles: [{ id: 1, type: 'talk' }, { id: 888753760, type: 'talk' }] }], '888753760'],
    ['voicevox', [{ styles: [{ id: 1, type: 'streaming_talk' }, { id: 3, type: 'streaming_talk' }] }], '3'],
  ];
  for (const [engineName, speakers, expected] of cases) {
    const env = await setup(t, { engineName, speakers });
    assert.equal(await usedStyle(env, engineName), expected, engineName);
  }
});

test('defaultVoice() は、エンジンの初期の声を current-voice.json に書く形で返す。名前と UUID が文字列でなければ null にし、読み上げに使えるスタイルがなければ null を返す', () => {
  const zundamon = {
    name: 'ずんだもん',
    speaker_uuid: 'zundamon-uuid',
    styles: [
      { name: 'あまあま', id: 1, type: 'streaming_talk' },
      { name: 'ノーマル', id: 3, type: 'streaming_talk' },
    ],
  };
  // [説明, エンジン, 声の一覧, 結果]
  const cases = [
    [
      'VOICEVOX の初期の声',
      'voicevox',
      [zundamon],
      { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル' },
    ],
    [
      'AivisSpeech の初期の声',
      'aivisspeech',
      [{ name: 'まお', speaker_uuid: 'mao-uuid', styles: [{ name: 'ノーマル', id: 888753760, type: 'talk' }] }],
      { engine: 'aivisspeech', speakerUuid: 'mao-uuid', styleId: 888753760, speakerName: 'まお', styleName: 'ノーマル' },
    ],
    [
      '初期の声がなければ、読み上げ用の最初のスタイル',
      'voicevox',
      [{ ...zundamon, styles: [{ name: 'ささやき', id: 22, type: 'streaming_talk' }] }],
      { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 22, speakerName: 'ずんだもん', styleName: 'ささやき' },
    ],
    [
      '名前と UUID が文字列でない',
      'voicevox',
      [{ name: 1, speaker_uuid: null, styles: [{ name: {}, id: 3 }] }],
      { engine: 'voicevox', speakerUuid: null, styleId: 3, speakerName: null, styleName: null },
    ],
    ['歌の種類のスタイルだけ', 'voicevox', [{ ...zundamon, styles: [{ name: 'ハミング', id: 3, type: 'sing' }] }], null],
    ['声が 1 つもない', 'voicevox', [], null],
    ['声の一覧が並びでない', 'voicevox', {}, null],
  ];
  for (const [label, engineName, speakers, expected] of cases) {
    assert.deepEqual(engineVoice.defaultVoice(findEngine(engineName), speakers), expected, label);
  }
});

test('このエンジンの声を選んでいるときは、保存したスタイル、同じ話者で同じ名前のスタイル、同じ話者の最初のスタイル、初期の声、最初のスタイルの順に探す', async (t) => {
  const other = { name: 'ほかの人', speaker_uuid: 'other-uuid', styles: [{ name: 'ノーマル', id: 100, type: 'streaming_talk' }] };
  const zundamon = {
    name: 'ずんだもん',
    speaker_uuid: 'zundamon-uuid',
    styles: [
      { name: 'あまあま', id: 1, type: 'streaming_talk' },
      { name: 'ノーマル', id: 3, type: 'streaming_talk' },
      { name: 'ささやき', id: 22, type: 'streaming_talk' },
    ],
  };
  const noUuid = { name: 'UUID のない人', speaker_uuid: null, styles: [{ name: 'ノーマル', id: 50, type: 'streaming_talk' }] };
  const speakers = [other, zundamon];
  const saved = { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 22, speakerName: 'ずんだもん', styleName: 'ささやき', osVoice: null };
  // [説明, 声の一覧, 選んだ声, 使うスタイル ID]
  const cases = [
    ['保存したスタイル ID があれば、それ', speakers, saved, '22'],
    ['ID がなければ、同じ話者で同じ名前のスタイル', speakers, { ...saved, styleId: 999 }, '22'],
    ['同じ名前もなければ、同じ話者の最初のスタイル', speakers, { ...saved, styleId: 999, styleName: 'ないもの' }, '1'],
    ['保存した名前がないときは、名前で探さず、同じ話者の最初のスタイル', speakers, { ...saved, styleId: 999, styleName: null }, '1'],
    ['話者もいなければ、エンジンの初期の声', speakers, { ...saved, styleId: 999, speakerUuid: 'gone' }, '3'],
    ['保存した UUID がないときは、UUID のない声と取り違えず、エンジンの初期の声', [noUuid, ...speakers], { ...saved, styleId: 999, speakerUuid: null }, '3'],
    ['初期の声もなければ、最初のスタイル', [other], { ...saved, styleId: 999 }, '100'],
    ['ほかのエンジンの声を選んでいるときは、その声を使わず、このエンジンの初期の声', speakers, { ...saved, engine: 'aivisspeech' }, '3'],
    ['OS の声を選んでいるときは、このエンジンの初期の声', speakers, { engine: 'os', osVoice: 'Kyoko' }, '3'],
  ];
  for (const [label, list, savedVoice, expected] of cases) {
    const env = await setup(t, { engineName: 'voicevox', speakers: list, saved: savedVoice });
    assert.equal(await usedStyle(env, label), expected, label);
  }
});

test('resolveSavedStyle() は、選んだ声を、声の一覧の中で読み上げと同じ順（#39）に探して返す。使えるスタイルがなければ null', () => {
  const voicevox = findEngine('voicevox');
  const zundamon = {
    name: 'ずんだもん',
    speaker_uuid: 'zundamon-uuid',
    styles: [
      { name: 'ノーマル', id: 3, type: 'streaming_talk' },
      { name: 'ささやき', id: 22, type: 'streaming_talk' },
    ],
  };
  const saved = { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 22, speakerName: 'ずんだもん', styleName: 'ささやき', osVoice: null };
  const style = (id, name) => ({ id, name, speakerUuid: 'zundamon-uuid', speakerName: 'ずんだもん' });
  // 保存した話者がいない新しい版の、ほかの話者（先頭のスタイルと、エンジンの既定のスタイル（表の defaultStyleId）を、この順に持つ）
  const defaultId = voicevox.voice.defaultStyleId;
  const metanStyles = [
    { name: 'あまあま', id: 901, type: 'streaming_talk' },
    { name: 'ノーマル', id: defaultId, type: 'streaming_talk' },
  ];
  const metan = { name: '四国めたん', speaker_uuid: 'metan-uuid', styles: metanStyles };
  const metanStyle = (id, name) => ({ id, name, speakerUuid: 'metan-uuid', speakerName: '四国めたん' });
  // [説明, 選んだ声, 声の一覧, 返すスタイル]
  const cases = [
    ['保存したスタイルがあれば、それ', saved, [zundamon], style(22, 'ささやき')],
    ['なければ、同じ話者で同じ名前のスタイル', { ...saved, styleId: 76 }, [zundamon], style(22, 'ささやき')],
    ['名前もなければ、同じ話者の最初のスタイル', { ...saved, styleId: 1, styleName: 'あまあま' }, [zundamon], style(3, 'ノーマル')],
    ['保存した話者がいなければ、エンジンの既定のスタイル（先頭でなくても）', saved, [metan], metanStyle(defaultId, 'ノーマル')],
    ['保存した話者も既定のスタイルもなければ、先頭のスタイル', saved, [{ ...metan, styles: metanStyles.slice(0, 1) }], metanStyle(901, 'あまあま')],
    ['使えるスタイルがない', saved, [], null],
  ];
  for (const [label, savedVoice, speakers, expected] of cases) {
    assert.deepEqual(engineVoice.resolveSavedStyle(voicevox, savedVoice, speakers), expected, label);
  }
});

test('VOICE_REPLY_PAUSE（文と文の間）は 0〜1.5 の数だけを使い、それ以外は初期値の 0.4 にする。synthesis に postPhonemeLength として送る', async (t) => {
  const env = await setup(t);
  // [VOICE_REPLY_PAUSE, synthesis に送る postPhonemeLength]
  const cases = [
    ['0', 0],
    ['1.5', 1.5],
    ['0.25', 0.25],
    ['0.6s', 0.6], // 数で始まっていれば、その数を使う（Number.parseFloat と同じ。VOICE_REPLY_ENGINE_SPEED と同じ読み方）
    ['-0.1', 0.4],
    ['1.6', 0.4],
    ['abc', 0.4],
    ['', 0.4],
    [undefined, 0.4],
  ];
  for (const [pause, expected] of cases) {
    const voice = aivisspeech.create({ CLAUDE_PLUGIN_DATA: env.dataDir, VOICE_REPLY_AIVIS_URL: env.engine.url, VOICE_REPLY_PAUSE: pause });
    assert.equal(await voice.speak('読みます。'), SpeakOutcome.FINISHED, String(pause));
    const { query } = env.engine.requests.at(-1);
    assert.equal(query.postPhonemeLength, expected, String(pause));
    assert.equal(query.speedScale, 1.4, `${pause}: 速さは変えない`);
  }
});

test('URL の環境変数は http か https の URL だけを使い（末尾の / は除く）、それ以外は http://127.0.0.1:（表のポート）にする。エンジンごとに、自分の URL の環境変数だけを読む', async (t) => {
  // 初期値の URL には、本物のエンジンが動いていることがあるので、fetch を記録するだけの偽物に差し替える
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = (url) => {
    asked.push(String(url));
    return Promise.reject(new Error('offline: injected by test'));
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  // [VOICE_REPLY_AIVIS_URL, 問い合わせる URL]
  const cases = [
    ['http://example.test:1234', 'http://example.test:1234/version'],
    ['http://example.test:1234///', 'http://example.test:1234/version'],
    ['https://example.test/engine/', 'https://example.test/engine/version'],
    ['ftp://example.test', 'http://127.0.0.1:10101/version'],
    ['not a url', 'http://127.0.0.1:10101/version'],
    ['', 'http://127.0.0.1:10101/version'],
    [undefined, 'http://127.0.0.1:10101/version'],
  ];
  for (const [url, expected] of cases) {
    asked.length = 0;
    assert.equal(await aivisspeech.create({ VOICE_REPLY_AIVIS_URL: url }).isAvailable(), false, String(url));
    assert.deepEqual(asked, [expected], String(url));
  }
  // VOICEVOX は VOICE_REPLY_VOICEVOX_URL を読み、初期値は表のポート（50021）。AivisSpeech の URL は読まない
  // [環境変数, 問い合わせる URL]
  const voicevoxCases = [
    [{ VOICE_REPLY_VOICEVOX_URL: 'http://example.test:5000/' }, 'http://example.test:5000/version'],
    [{ VOICE_REPLY_AIVIS_URL: 'http://example.test:1234' }, 'http://127.0.0.1:50021/version'],
    [{}, 'http://127.0.0.1:50021/version'],
  ];
  for (const [env, expected] of voicevoxCases) {
    asked.length = 0;
    assert.equal(await engineVoice.create(findEngine('voicevox'), env).isAvailable(), false, JSON.stringify(env));
    assert.deepEqual(asked, [expected], JSON.stringify(env));
  }
});

test('1 秒に読む文字数は、測った点（0.8・1.0・1.2・1.5）の間を直線でつなぎ、0.8 より下は比例で下げ、1.5 より上は頭打ちにする', () => {
  // [VOICE_REPLY_ENGINE_SPEED, 1 秒に読む文字数（小数第 3 位まで）, 説明]
  const cases = [
    ['0.8', 5, '測った点'],
    ['1.0', 6.09, '測った点'],
    ['1.2', 7.08, '測った点'],
    ['1.5', 8.5, '測った点'],
    ['0.9', 5.545, '0.8 と 1.0 の間（5.00 と 6.09 のまん中）'],
    ['1.1', 6.585, '1.0 と 1.2 の間'],
    ['1.3', 7.553, '1.2 と 1.5 の間（7.08 + 1.42 × 1/3）'],
    ['1.4', 8.027, '初期値（7.08 + 1.42 × 2/3）'],
    ['0.6', 3.75, '0.8 より下は比例で下げる（5.00 × 0.6 ÷ 0.8）'],
    ['0.5', 3.125, '一番遅い（5.00 × 0.5 ÷ 0.8）'],
    ['1.6', 8.5, '1.5 より上は頭打ち'],
    ['2.0', 8.5, '一番速い（頭打ち）'],
  ];
  for (const [speed, expected, label] of cases) {
    const charsPerSecond = aivisspeech.create({ VOICE_REPLY_ENGINE_SPEED: speed }).charsPerSecond();
    assert.equal(Number(charsPerSecond.toFixed(3)), expected, `${speed}: ${label}`);
  }
});

test('VOICEVOX の 1 秒に読む文字数も、表の測った点と VOICE_REPLY_ENGINE_SPEED から見積もる（範囲の外とないときは初期値の 1.4 で見積もる）', () => {
  // [エンジン, VOICE_REPLY_ENGINE_SPEED, 1 秒に読む文字数（小数第 3 位まで）, 説明]
  const cases = [
    ['voicevox', undefined, 8.27, 'ないときは初期値の 1.4（測った点）'],
    ['voicevox', '2.5', 8.27, '範囲の外は初期値の 1.4'],
    ['voicevox', '0.8', 4.73, '測った点'],
    ['voicevox', '0.9', 5.32, '0.8 と 1.0 の間（4.73 と 5.91 のまん中）'],
    ['voicevox', '0.5', 2.956, '0.8 より下は比例で下げる（4.73 × 0.5 ÷ 0.8）'],
    ['voicevox', '2.0', 8.89, '1.5 より上は頭打ち'],
    ['aivisspeech', undefined, 8.027, 'AivisSpeech も、ないときは初期値の 1.4'],
  ];
  for (const [engineName, speed, expected, label] of cases) {
    const charsPerSecond = engineVoice.create(findEngine(engineName), { VOICE_REPLY_ENGINE_SPEED: speed }).charsPerSecond();
    assert.equal(Number(charsPerSecond.toFixed(3)), expected, `${engineName}: ${speed}: ${label}`);
  }
});

test('isAvailable() は、エンジンの /version が 2xx で応えたときだけ true', async (t) => {
  const unreachable = unreachableUrl(t);
  // [説明, エンジンの応え方, URL を差し替えるか, 結果]
  const cases = [
    ['応える', {}, {}, true],
    ['失敗を返す（500）', { '/version': { 1: fail(500) } }, {}, false],
    ['つながらない', {}, { VOICE_REPLY_AIVIS_URL: unreachable }, false],
  ];
  for (const [label, plan, extraEnv, expected] of cases) {
    const env = await setup(t, { plan, env: extraEnv });
    assert.equal(await env.voice.isAvailable(), expected, label);
  }
});

test('preload() は、使う声のスタイルを、エンジンに前もって読み込ませる（initialize_speaker）。読み込ませたら true', async (t) => {
  const engine = await startFakeEngine(t);
  const voice = aivisspeech.create({ [urlEnv('aivisspeech')]: engine.url });
  assert.equal(await voice.preload(), true);
  const initialize = engine.requests.filter((request) => request.path === '/initialize_speaker');
  assert.deepEqual(initialize.map((request) => request.speaker), ['888753760'], '初期の声（まお）のスタイル');
});

test('preload() は、エンジンが応答しないとき、失敗したときは false（例外を投げない）', async (t) => {
  const failing = await startFakeEngine(t, { plan: { '/initialize_speaker': { 1: fail(500) } } });
  // [説明, エンジンの URL]
  const cases = [
    ['応答しない', unreachableUrl(t)],
    ['失敗した', failing.url],
  ];
  for (const [label, url] of cases) assert.equal(await aivisspeech.create({ [urlEnv('aivisspeech')]: url }).preload(), false, label);
});

test('canSynthesize() は、使うスタイルで短い文の音声を作れたら true。鳴らさず、作った WAV を残さない', async (t) => {
  const env = await setup(t);
  assert.equal(await env.voice.canSynthesize(), true);
  assert.deepEqual(
    env.engine.requests.map(({ path: target, speaker }) => [target, speaker]),
    [['/speakers', null], ['/audio_query', '888753760'], ['/synthesis', '888753760']],
    '読み込み（/initialize_speaker）だけでなく、音声を作ってみる',
  );
  assert.deepEqual([env.played, fake.spawned, fs.readdirSync(env.audioDir)], [[], [], []]);
});

test('canSynthesize() は、エンジンが応答しない、声の一覧を取れない、スタイルがない、読み方や音声を作れないときは false（reject しない）', async (t) => {
  const failing = (target) => ({ plan: { [target]: { other: fail(500) } } });
  // [説明, 用意（setup() の options）]
  const cases = [
    ['応答しない', { env: { [urlEnv('aivisspeech')]: unreachableUrl(t) } }],
    ['声の一覧を取れない', failing('/speakers')],
    ['使えるスタイルがない', { speakers: [] }],
    ['読み方を作れない', failing('/audio_query')],
    ['音声を作れない', failing('/synthesis')],
  ];
  for (const [label, options] of cases) assert.equal(await (await setup(t, options)).voice.canSynthesize(), false, label);
});

test('create() の onSpeakers は、声の一覧（/speakers の中身）を取るたびに、使うスタイルを決める前に呼ぶ。取れなければ呼ばない', async (t) => {
  const settings = (engine, received) => [
    { CLAUDE_PLUGIN_DATA: h.makeWorkDir(t), [urlEnv('aivisspeech')]: engine.url },
    null,
    { onSpeakers: (speakers) => received.push(speakers) },
  ];
  const create = (engine, received) => engineVoice.create(findEngine('aivisspeech'), ...settings(engine, received));
  // [説明, 声の一覧を取る関数を呼ぶ, その結果（使えるスタイルがないので、決められない）]
  const cases = [
    ['声の一覧', (voice) => voice.listSpeakers(), []],
    ['前もって読み込む', (voice) => voice.preload(), false],
    ['読み上げ', (voice) => voice.speak('読みます。'), SpeakOutcome.FAILED_BEFORE_START],
  ];
  for (const [label, ask, result] of cases) {
    const received = [];
    const engine = await startFakeEngine(t, { speakers: [] });
    assert.deepEqual(await ask(create(engine, received)), result, label);
    assert.deepEqual(received, [[]], `${label}: スタイルを決められなくても、その前に呼んでいる`);
  }
  const received = [];
  const failing = await startFakeEngine(t, { plan: { '/speakers': { other: fail(500) } } });
  assert.equal(await create(failing, received).listSpeakers(), null);
  assert.deepEqual(received, [], '声の一覧を取れない');
});

test('isLocalEngine() は、エンジンの URL のホストが 127.0.0.1 か localhost のときだけ true（初期値の URL も）', () => {
  // [設定する URL, 結果]
  const cases = [
    [undefined, true],
    ['http://127.0.0.1:50100', true],
    ['http://localhost:50100', true],
    ['http://192.0.2.1:10101', false],
    ['http://localhost.example.com:10101', false],
  ];
  for (const name of ENGINE_NAMES) {
    for (const [url, expected] of cases) assert.equal(engineVoice.isLocalEngine(findEngine(name), { [urlEnv(name)]: url }), expected, `${name}: ${url}`);
  }
});

test('usesCustomUrl() は、エンジンの URL の環境変数で、初期値でない http・https の URL を指定したときだけ true', () => {
  for (const name of ENGINE_NAMES) {
    const engine = findEngine(name);
    const env = (value) => ({ [urlEnv(name)]: value });
    // [設定する値, 結果]
    const cases = [
      [undefined, false],
      ['', false],
      ['ftp://127.0.0.1:1', false],
      [`http://127.0.0.1:${engine.port}`, false],
      [`http://127.0.0.1:${engine.port}/`, false],
      ['http://192.168.0.2:50021', true],
      ['https://example.com', true],
    ];
    for (const [value, expected] of cases) assert.equal(engineVoice.usesCustomUrl(engine, env(value)), expected, `${name}: ${value}`);
  }
});

test('speakerList() は、/speakers を、声を選ぶ画面に出す形（キャラクターごとに、読み上げに使えて名前が文字列のスタイル）にする。名前か UUID が文字列でないキャラクターと、出せるスタイルがないキャラクターは出さない', () => {
  const speakers = [
    {
      name: 'まお',
      speaker_uuid: 'fake-mao',
      styles: [
        { name: 'ノーマル', id: 888753760, type: 'talk' },
        { name: 'あまあま', id: 888753761 },
        { name: 'ソプラノ', id: 3, type: 'sing' },
        { name: 4, id: 4, type: 'talk' },
        { name: 'ID が文字', id: '5' },
      ],
    },
    { name: '歌だけ', speaker_uuid: 'fake-sing', styles: [{ name: 'ソプラノ', id: 6, type: 'sing' }] },
    { name: 7, speaker_uuid: 'fake-number', styles: [{ name: 'ノーマル', id: 7 }] },
    { name: 'ずんだもん', speaker_uuid: 8, styles: [{ name: 'ノーマル', id: 3, type: 'streaming_talk' }] },
    { name: 'スタイルなし', speaker_uuid: 'fake-none' },
    null,
  ];
  assert.deepEqual(engineVoice.speakerList(speakers), [
    { uuid: 'fake-mao', name: 'まお', styles: [{ id: 888753760, name: 'ノーマル' }, { id: 888753761, name: 'あまあま' }] },
  ]);
  // [説明, /speakers の中身（配列でない）]
  const cases = [
    ['null', null],
    ['オブジェクト', { speakers: [] }],
    ['文字', 'まお'],
  ];
  for (const [label, value] of cases) assert.deepEqual(engineVoice.speakerList(value), [], label);
});

test('listSpeakers() は、エンジンの /speakers を speakerList() の形で返す。エンジンが応答しないとき、失敗したときは null（reject しない）', async (t) => {
  const env = await setup(t);
  assert.deepEqual(await env.voice.listSpeakers(), [{ uuid: 'fake-mao', name: 'まお', styles: [{ id: 888753760, name: 'ノーマル' }] }]);
  assert.deepEqual(env.engine.requests.map(({ path: target }) => target), ['/speakers']);
  const failing = await setup(t, { plan: { '/speakers': { other: fail(500) } } });
  assert.equal(await failing.voice.listSpeakers(), null, '失敗した');
  const closed = engineVoice.create(findEngine('aivisspeech'), { [urlEnv('aivisspeech')]: unreachableUrl(t) });
  assert.equal(await closed.listSpeakers(), null, '応答しない');
});

test('createWithStyle() は、渡したスタイル ID だけで読む（選んだ声は見ない）。エンジンにそのスタイルがなければ、ほかのスタイルで読まずに FAILED_BEFORE_START', async (t) => {
  const speakers = [{ name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: 888753760 }, { name: 'あまあま', id: 888753761 }] }];
  const env = await setup(t, { speakers });
  const settings = { CLAUDE_PLUGIN_DATA: env.dataDir, [urlEnv('aivisspeech')]: env.engine.url };
  const voice = engineVoice.createWithStyle(findEngine('aivisspeech'), settings, 888753761);
  assert.equal(await usedStyle({ voice, engine: env.engine }, 'あまあま'), '888753761');

  const missing = await setup(t, { speakers });
  const withoutStyle = engineVoice.createWithStyle(findEngine('aivisspeech'), { CLAUDE_PLUGIN_DATA: missing.dataDir, [urlEnv('aivisspeech')]: missing.engine.url }, 1);
  assert.equal(await withoutStyle.speak('読みます。'), SpeakOutcome.FAILED_BEFORE_START);
  assert.deepEqual(missing.engine.requests.map(({ path: target }) => target), ['/speakers'], '合成しない');
  assert.deepEqual(missing.played, [], '何も鳴らさない');
});

test('started は、最後の speak() で音を鳴らし始めたか（読み始めるたびに false に戻す。合成の途中で止めたときは false）', async (t) => {
  const env = await setup(t, { plan: { '/synthesis': { 2: hold } } });
  assert.equal(env.voice.started, false, '読む前');
  assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.FINISHED);
  assert.equal(env.voice.started, true, '鳴らし始めた');
  const speaking = env.voice.speak('止めます。');
  await h.waitFor(() => env.engine.count('/synthesis') === 2, 5000, '2 回目の合成');
  assert.equal(env.voice.started, false, '読み始めたら false に戻す');
  env.voice.kill();
  assert.equal(await speaking, SpeakOutcome.STOPPED);
  assert.equal(env.voice.started, false, '合成の途中で止めた');
});

// ---- 声を選ぶ画面の試し聞きと裏での用意（createWithStyle() の options） ----

/** 偽のエンジンの plan に入れる応え: value を JSON で返す */
const answerJson = (value) => ({ res }) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};
/** 試し聞きの文（1 文目は「こんにちは、まおです。」） */
const PREVIEW_TEXT = 'こんにちは、まおです。よろしくお願いします。';
const FIRST_SENTENCE = 'こんにちは、まおです。';
/** 話者の版（AivisSpeech Engine では声のモデルの版）を持つ、まお */
const MAO_SPEAKERS = [
  {
    name: 'まお',
    speaker_uuid: 'fake-mao',
    version: '1.0.0',
    styles: [{ name: 'ノーマル', id: 888753760, type: 'talk' }, { name: 'あまあま', id: 888753761, type: 'talk' }],
  },
];
/** その文を作った回数（/audio_query） */
const madeCount = (engine, sentence) => engine.requests.filter((request) => request.path === '/audio_query' && request.text === sentence).length;
/** 取っておいた 1 文目を save() するのは、作り終えたあとの setImmediate()。それより後に積んだ setImmediate() を待てば、書き終えている */
const afterStore = () => new Promise((resolve) => setImmediate(resolve));

/**
 * 偽のエンジンと、試し聞きの声の作り方を用意する。make(options) は、まおのスタイル（styleId、初期値はノーマル）で、
 * データフォルダの preview-cache に 1 文目を取っておく声を作る（options の firstSentenceCache などで変えられる）
 */
async function setupPreview(t, { plan, userDict, speakers = MAO_SPEAKERS } = {}) {
  const env = await setup(t, { plan, userDict, speakers });
  const cache = new PreviewCache(path.join(env.dataDir, 'preview-cache'));
  const make = ({ styleId = 888753760, settings = {}, ...options } = {}) =>
    engineVoice.createWithStyle(
      findEngine('aivisspeech'),
      { CLAUDE_PLUGIN_DATA: env.dataDir, [urlEnv('aivisspeech')]: env.engine.url, ...settings },
      styleId,
      { firstSentenceCache: cache, ...options },
    );
  return { ...env, cache, make, cacheDir: path.join(env.dataDir, 'preview-cache') };
}

/** activity の偽物: begin() と end() を数える。ended は、最初の end() で resolve する */
function countingActivity() {
  let markEnded;
  const activity = {
    begins: 0,
    ends: 0,
    ended: new Promise((resolve) => {
      markEnded = resolve;
    }),
    begin: () => {
      activity.begins += 1;
    },
    end: () => {
      activity.ends += 1;
      markEnded();
    },
  };
  return activity;
}

test('firstSentenceCache を渡すと、1 文目を作ったあとで取っておき、次からは 1 文目を作らずに、取ってある WAV を鳴らす（鳴らしたあとも消さない）。2 文目からは毎回作る', async (t) => {
  const env = await setupPreview(t);
  assert.equal(await env.make().speak(PREVIEW_TEXT), SpeakOutcome.FINISHED);
  await afterStore();
  assert.equal(await env.make().speak(PREVIEW_TEXT), SpeakOutcome.FINISHED);
  assert.deepEqual([madeCount(env.engine, FIRST_SENTENCE), madeCount(env.engine, 'よろしくお願いします。')], [1, 2]);
  assert.deepEqual(env.played.map(({ text }) => text), [`WAV:${FIRST_SENTENCE}`, 'WAV:よろしくお願いします。', `WAV:${FIRST_SENTENCE}`, 'WAV:よろしくお願いします。']);
  const stored = env.played[2].file;
  assert.equal(path.relative(env.cacheDir, stored).startsWith('..'), false, '取ってある WAV を鳴らす');
  assert.equal(fs.existsSync(stored), true, '鳴らしたあとも消さない');
  assert.deepEqual(listDir(env.audioDir), [], '作った WAV は、鳴らしたら消す');
  assert.deepEqual(
    ['/version', '/user_dict'].map((target) => env.engine.count(target)),
    [2, 2],
    '取っておく見分けに使うエンジンの版とユーザー辞書を、読むたびに問い合わせる',
  );
});

test('取っておく見分けは、エンジンの版、話者、話者の版（モデルの版）、スタイル、速さ、間、ユーザー辞書、文。どれかが変われば、取ってある 1 文目を使わない', async (t) => {
  const changedSpeakers = (change) => [{ ...MAO_SPEAKERS[0], ...change }];
  // [説明, 2 回目の問い合わせへの応え（plan）, 声の作り方, 文]
  const cases = [
    ['同じ', {}, {}, PREVIEW_TEXT, true],
    ['エンジンの版', { '/version': { 2: answerJson('9.9.9') } }, {}, PREVIEW_TEXT, false],
    ['話者', { '/speakers': { 2: answerJson(changedSpeakers({ speaker_uuid: 'fake-mao-2' })) } }, {}, PREVIEW_TEXT, false],
    ['話者の版', { '/speakers': { 2: answerJson(changedSpeakers({ version: '1.0.1' })) } }, {}, PREVIEW_TEXT, false],
    ['ユーザー辞書', { '/user_dict': { 2: answerJson({ word: { surface: 'まお' } }) } }, {}, PREVIEW_TEXT, false],
    ['スタイル', {}, { styleId: 888753761 }, PREVIEW_TEXT, false],
    ['速さ', {}, { settings: { VOICE_REPLY_ENGINE_SPEED: '1.2' } }, PREVIEW_TEXT, false],
    ['間', {}, { settings: { VOICE_REPLY_PAUSE: '0.2' } }, PREVIEW_TEXT, false],
    ['文', {}, {}, 'こんばんは、まおです。', false],
  ];
  for (const [label, plan, options, text, expected] of cases) {
    const env = await setupPreview(t, { plan });
    assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), true, label);
    assert.equal(await env.make(options).canPlayAtOnce(text), expected, label);
  }
});

test('canPlayAtOnce() は、1 文目を取ってあるかを返す。firstSentenceCache を渡していない、読むものがない、エンジンの版かユーザー辞書を取れない、声の一覧を取れない、300ms のうちに確かめられないときは false', async (t) => {
  const env = await setupPreview(t);
  assert.equal(await env.make().canPlayAtOnce(PREVIEW_TEXT), false, '取っておく前');
  assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), true);
  assert.equal(await env.make().canPlayAtOnce(PREVIEW_TEXT), true, '取っておいたあと');
  assert.equal(await env.make().canPlayAtOnce(`${FIRST_SENTENCE}ほかの文。`), true, '1 文目が同じなら、2 文目からは見ない');
  const before = env.engine.requests.length;
  assert.equal(await env.make({ firstSentenceCache: null }).canPlayAtOnce(PREVIEW_TEXT), false, 'firstSentenceCache を渡していない');
  assert.equal(await env.make().canPlayAtOnce('。。'), false, '読むものがない');
  assert.equal(env.engine.requests.length, before, 'どちらも、エンジンに問い合わせない');

  // [説明, plan]
  const cases = [
    ['声の一覧が失敗', { '/speakers': { other: fail(500) } }],
    ['声の一覧が応えない', { '/speakers': { other: hold } }],
    ['エンジンの版が応えない', { '/version': { other: hold } }],
  ];
  for (const [label, plan] of cases) {
    const failing = await setupPreview(t, { plan });
    assert.equal(await failing.make().canPlayAtOnce(PREVIEW_TEXT), false, label);
  }
});

test('エンジンの版かユーザー辞書を取れないとき（失敗した、版が文字列でない）は、1 文目を取っておかずに読み、storeFirstSentence() は false', async (t) => {
  // [説明, plan]
  const cases = [
    ['エンジンの版が失敗', { '/version': { other: fail(500) } }],
    ['エンジンの版が文字列でない', { '/version': { other: answerJson(1) } }],
    ['ユーザー辞書が失敗', { '/user_dict': { other: fail(500) } }],
  ];
  for (const [label, plan] of cases) {
    const env = await setupPreview(t, { plan });
    assert.equal(await env.make().speak(PREVIEW_TEXT), SpeakOutcome.FINISHED, label);
    await afterStore();
    assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), false, label);
    assert.equal(await env.make().canPlayAtOnce(PREVIEW_TEXT), false, label);
    assert.equal(fs.existsSync(env.cacheDir), false, `${label}: 取っておかない`);
    assert.equal(madeCount(env.engine, FIRST_SENTENCE), 1, `${label}: storeFirstSentence() は作らない`);
  }
});

test('取っておく見分けの問い合わせ（/version か /user_dict）が、声の一覧が届いてから 300ms のうちに応えなければ、取りやめて、取っておかずに作って鳴らす', async (t) => {
  for (const target of ['/version', '/user_dict']) {
    const env = await setupPreview(t, { plan: { [target]: { other: hold } } });
    assert.equal(await env.make().speak(PREVIEW_TEXT), SpeakOutcome.FINISHED, target);
    await afterStore();
    assert.equal(fs.existsSync(env.cacheDir), false, `${target}: 取っておかない`);
    assert.deepEqual(env.played.map(({ text }) => text), [`WAV:${FIRST_SENTENCE}`, 'WAV:よろしくお願いします。'], target);
    await h.waitFor(() => env.engine.aborted.length === 1, 5000, `${target}: 取りやめる`);
    assert.equal(env.engine.aborted[0].path, target);
    assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), false, `${target}: storeFirstSentence() も取っておかない`);
  }
});

test('取っておく見分けの問い合わせは、エンジンが忙しくて声の一覧と一緒に遅れたときは、待ってから取っておく（期限は、声の一覧が届いてから数える）', async (t) => {
  // エンジンが声のモデルを読み込んでいる間のように、声の一覧もユーザー辞書も、300ms より長く待たされてから、同じころに届く
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  const busy = (value) => ({ res }) => {
    opened.then(() => answerJson(value)({ res }));
  };
  const env = await setupPreview(t, { plan: { '/speakers': { 1: busy(MAO_SPEAKERS) }, '/user_dict': { 1: busy({}) } } });
  const speaking = env.make().speak(PREVIEW_TEXT);
  await h.waitFor(() => env.engine.count('/user_dict') === 1, 5000, '問い合わせが届く');
  // 問い合わせを出したときから数えると、期限を過ぎている
  await h.sleep(400);
  open();
  assert.equal(await speaking, SpeakOutcome.FINISHED);
  await afterStore();
  assert.equal(await env.make().canPlayAtOnce(PREVIEW_TEXT), true, '取っておいた');
});

test('取っておく見分けの問い合わせを待っている間に kill() すると、声の一覧と一緒に取りやめて STOPPED', async (t) => {
  const env = await setupPreview(t, { plan: { '/speakers': { 1: hold }, '/version': { 1: hold }, '/user_dict': { 1: hold } } });
  const voice = env.make();
  const speaking = voice.speak(PREVIEW_TEXT);
  await h.waitFor(() => ['/speakers', '/version', '/user_dict'].every((target) => env.engine.count(target) === 1), 5000, '問い合わせが届く');
  voice.kill();
  assert.equal(await speaking, SpeakOutcome.STOPPED);
  await h.waitFor(() => env.engine.aborted.length === 3, 5000, '取りやめる');
  assert.deepEqual(env.engine.aborted.map(({ path: target }) => target).sort(), ['/speakers', '/user_dict', '/version']);
  assert.deepEqual(env.played, [], '鳴らさない');
});

test('1 文目を作れなかったときは、取っておかない', async (t) => {
  const env = await setupPreview(t, { plan: { '/synthesis': { 1: fail(500) } } });
  assert.equal(await env.make().speak(PREVIEW_TEXT), SpeakOutcome.FAILED_BEFORE_START);
  await afterStore();
  assert.equal(fs.existsSync(env.cacheDir), false);
});

test('storeFirstSentence() は、1 文目を作って取っておき（鳴らさない）、true を返す。取ってあれば作らずに true。作れない、取っておけない、声の一覧を取れない、firstSentenceCache を渡していない、読むものがないときは false', async (t) => {
  const env = await setupPreview(t);
  assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), true);
  assert.equal(await env.make().storeFirstSentence(PREVIEW_TEXT), true, '取ってある');
  assert.deepEqual([madeCount(env.engine, FIRST_SENTENCE), madeCount(env.engine, 'よろしくお願いします。')], [1, 0], '1 文目だけを、1 回だけ作る');
  assert.deepEqual([env.played, listDir(env.audioDir)], [[], []], '鳴らさず、作った WAV の一時ファイルも残さない');
  assert.equal(await env.make({ firstSentenceCache: null }).storeFirstSentence(PREVIEW_TEXT), false, 'firstSentenceCache を渡していない');
  assert.equal(await env.make().storeFirstSentence('。。'), false, '読むものがない');
  // 書けない取っておく所（save() は例外を投げずに、何も取っておかない）
  const unwritable = { has: () => false, find: () => null, save: () => {} };
  assert.equal(await env.make({ firstSentenceCache: unwritable }).storeFirstSentence(PREVIEW_TEXT), false, '取っておけない');

  const failing = await setupPreview(t, { plan: { '/synthesis': { 1: fail(500) } } });
  assert.equal(await failing.make().storeFirstSentence(PREVIEW_TEXT), false, '作れない');
  const noSpeakers = await setupPreview(t, { plan: { '/speakers': { 1: fail(500) } } });
  assert.equal(await noSpeakers.make().storeFirstSentence(PREVIEW_TEXT), false, '声の一覧を取れない');
});

test('isLoaded() は、使うスタイルの声のモデルを、エンジンが読み込んであるか（/is_initialized_speaker）。答えが true か false でない、エンジンが失敗した、応答しない、スタイルがないときは null', async (t) => {
  const env = await setupPreview(t);
  assert.equal(await env.make().isLoaded(), false, '読み込む前');
  assert.equal(await env.make().preload(), true);
  assert.equal(await env.make().isLoaded(), true, '読み込んだあと');
  assert.deepEqual(env.engine.requests.filter(({ path: target }) => target === '/is_initialized_speaker').map(({ speaker }) => speaker), ['888753760', '888753760']);

  const odd = await setupPreview(t, { plan: { '/is_initialized_speaker': { 1: answerJson('yes') } } });
  assert.equal(await odd.make().isLoaded(), null, '答えが true か false でない');
  const failing = await setupPreview(t, { plan: { '/is_initialized_speaker': { 1: fail(500) } } });
  assert.equal(await failing.make().isLoaded(), null, '失敗した');
  assert.equal(await env.make({ styleId: 1 }).isLoaded(), null, 'スタイルがない');
  const closed = engineVoice.createWithStyle(findEngine('aivisspeech'), { [urlEnv('aivisspeech')]: unreachableUrl(t) }, 888753760);
  assert.equal(await closed.isLoaded(), null, '応答しない');
});

/**
 * 偽の再生のプロセス 1 つを使い回す players（声を選ぶ画面の係では lib/spare-players.js）。返すもの:
 *   player  { files（鳴らした WAV の中身）, stops（stop() の回数）, closes（close() の回数） }。play() は playAs(player) の結果で応える
 *   calls   take() と giveBack() を、呼ばれた順に: [名前, 返されたプロセス（take は null）]
 */
function sharedPlayers(playAs) {
  const calls = [];
  const player = { files: [], stops: 0, closes: 0, onStop: () => {} };
  player.play = async (file) => {
    player.files.push(fs.readFileSync(file, 'utf8'));
    return playAs(player);
  };
  player.stop = () => {
    player.stops += 1;
    player.onStop();
  };
  player.close = () => {
    player.closes += 1;
  };
  const take = () => {
    calls.push(['take', null]);
    return player;
  };
  return { player, calls, take, giveBack: (returned) => calls.push(['giveBack', returned]) };
}

test('players を渡すと、読むたびに、そこから再生のプロセスを受け取って鳴らし、読み終えたとき、止められたとき、失敗したときに、終わらせずに返す。読む前に止められた声は、受け取らない', async (t) => {
  const PLAYED = async () => ({ played: true, started: true });
  const untilStopped = (player) => new Promise((resolve) => {
    player.onStop = () => resolve({ played: false, started: true });
  });
  const BOTH_SENTENCES = [`WAV:${FIRST_SENTENCE}`, 'WAV:よろしくお願いします。'];
  // [説明, plan, 鳴らし方, 読ませ方（(声, プロセス) => speak() の結果）, 結果, 鳴らした WAV, stop() の回数, 受け取って返したか]
  const cases = [
    ['読み終えた', {}, PLAYED, (voice) => voice.speak(PREVIEW_TEXT), SpeakOutcome.FINISHED, BOTH_SENTENCES, 0, true],
    [
      '鳴らしている途中に止めた',
      {},
      untilStopped,
      async (voice, player) => {
        const speaking = voice.speak(PREVIEW_TEXT);
        await h.waitFor(() => player.files.length === 1, 5000, '1 文目を鳴らし始める');
        voice.kill();
        return speaking;
      },
      SpeakOutcome.STOPPED,
      BOTH_SENTENCES.slice(0, 1),
      1,
      true,
    ],
    ['1 文目を作れない', { '/synthesis': { 1: fail(500) } }, PLAYED, (voice) => voice.speak(PREVIEW_TEXT), SpeakOutcome.FAILED_BEFORE_START, [], 0, true],
    [
      '読む前に止めた',
      {},
      PLAYED,
      (voice) => {
        voice.kill();
        return voice.speak(PREVIEW_TEXT);
      },
      SpeakOutcome.STOPPED,
      [],
      0,
      false,
    ],
  ];
  for (const [label, plan, playAs, read, outcome, files, stops, taken] of cases) {
    const env = await setupPreview(t, { plan });
    const players = sharedPlayers(playAs);
    const voice = env.make({ players });
    assert.equal(await read(voice, players.player), outcome, label);
    assert.deepEqual(players.calls, h.lookup({ true: [['take', null], ['giveBack', players.player]] }, String(taken), []), `${label}: 受け取ったプロセスを返す`);
    voice.kill();
    assert.deepEqual([players.player.files, players.player.stops, players.player.closes], [files, stops, 0], `${label}: 終わらせない。返したあとの kill() では、プロセスに触らない`);
    assert.equal(fake.spawned.length, 0, `${label}: 自分では起動しない`);
  }
});

test('players を渡さなければ、読むたびに再生のプロセスを起動し、読み終えたら、標準入力を閉じて終わらせる', async (t) => {
  const env = await setup(t);
  for (const count of [1, 2]) {
    assert.equal(await env.voice.speak('一文目です。二文目です。'), SpeakOutcome.FINISHED);
    assert.equal(fake.spawned.length, count, `${count} 回目: 文の数によらず、1 つ起動する`);
    const child = fake.spawned.at(-1);
    await h.waitFor(() => child.exitCode === 0, 5000, `${count} 回目: 標準入力を閉じられて、自分で終わる`);
    assert.deepEqual(child.kills, [], `${count} 回目: 強制終了しない`);
  }
});

test('activity を渡すと、作ったときに begin() し、最後の文を作り終えたときに 1 回だけ end() する（前の文を鳴らしている途中でも、鳴らし終えるのを待たない）', async (t) => {
  const env = await setupPreview(t);
  const held = [];
  useOsascript(holdPlaying(held));
  const activity = countingActivity();
  const voice = env.make({ activity });
  assert.deepEqual([activity.begins, activity.ends], [1, 0], '作ったとき');
  const speaking = voice.speak(PREVIEW_TEXT);
  await activity.ended;
  assert.deepEqual(
    [held.map(({ file }) => fs.readFileSync(file, 'utf8')), madeCount(env.engine, 'よろしくお願いします。')],
    [[`WAV:${FIRST_SENTENCE}`], 1],
    '1 文目を鳴らしている途中に、最後の文を作り終えた',
  );
  osascript.finishPlaying(held[0].child);
  await h.waitFor(() => held.length === 2, 5000, '2 文目を鳴らす');
  osascript.finishPlaying(held[1].child);
  assert.equal(await speaking, SpeakOutcome.FINISHED);
  assert.deepEqual([activity.begins, activity.ends], [1, 1], '読み終えても、もう end() しない');
});

test('activity の end() は、1 文だけのときは作り終えたとき、止められたとき（読む前も途中も）、失敗したときにも、1 回だけ', async (t) => {
  // [説明, plan, 読ませ方]
  const cases = [
    ['1 文だけ', {}, (voice) => voice.speak(FIRST_SENTENCE), SpeakOutcome.FINISHED],
    [
      '読む前に止めた',
      {},
      (voice) => {
        voice.kill();
        return voice.speak(PREVIEW_TEXT);
      },
      SpeakOutcome.STOPPED,
    ],
    [
      '作っている途中に止めた',
      { '/synthesis': { 1: hold } },
      async (voice, env) => {
        const speaking = voice.speak(PREVIEW_TEXT);
        await h.waitFor(() => env.engine.count('/synthesis') === 1, 5000, '1 文目を作り始める');
        voice.kill();
        return speaking;
      },
      SpeakOutcome.STOPPED,
    ],
    ['声の一覧を取れない', { '/speakers': { 1: fail(500) } }, (voice) => voice.speak(PREVIEW_TEXT), SpeakOutcome.FAILED_BEFORE_START],
    ['2 文目を作れない', { '/synthesis': { 2: fail(500) } }, (voice) => voice.speak(PREVIEW_TEXT), SpeakOutcome.FAILED],
  ];
  for (const [label, plan, read, outcome] of cases) {
    const env = await setupPreview(t, { plan });
    const activity = countingActivity();
    const voice = env.make({ activity });
    assert.equal(await read(voice, env), outcome, label);
    voice.kill();
    assert.deepEqual([activity.begins, activity.ends], [1, 1], label);
  }
});

test('activity は、裏での用意（voices/preview-prefetch.js の EngineActivity）に、試し聞きの声を作っている間を知らせる', async (t) => {
  const env = await setupPreview(t);
  const activity = new EngineActivity();
  const voice = env.make({ activity });
  assert.equal(activity.idle, false, '作ったとき');
  assert.equal(await voice.speak(FIRST_SENTENCE), SpeakOutcome.FINISHED);
  assert.equal(activity.idle, true, '作り終えた');
  env.make();
  assert.equal(activity.idle, true, 'activity を渡さない声は数えない');
});
