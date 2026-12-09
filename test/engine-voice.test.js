/**
 * エンジンの声（scripts/voices/engine-voice.js）のテスト
 *   node --test test/*.test.js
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
const { startFakeEngine, closedUrl, fail, hold } = require('./fixtures/fake-engine');

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...realPlatform, value: 'darwin' });
const fake = require('./fixtures/fake-spawn').install();
const osascript = require('./fixtures/fake-osascript');
// spawn を差し替えたあとに読み込む（scripts/lib/wav-player.js は読み込んだ時点で spawn を受け取る）
const engineVoice = require('../scripts/voices/engine-voice');
const { findEngine } = require('../scripts/engines/catalog');

/** エンジン共通の読み上げ処理を、AivisSpeech Engine の表で作る */
const aivisspeech = { create: (env) => engineVoice.create(findEngine('aivisspeech'), env), SpeakOutcome: engineVoice.SpeakOutcome };
/** 表にあるエンジンの名前 */
const ENGINE_NAMES = ['aivisspeech', 'voicevox'];
/** そのエンジンの URL の環境変数の名前（VOICE_REPLY_AIVIS_URL、VOICE_REPLY_VOICEVOX_URL） */
const urlEnv = (engineName) => `VOICE_REPLY_${findEngine(engineName).voice.envPrefix}_URL`;
/** そのエンジンのスタイル ID の環境変数の名前（VOICE_REPLY_AIVIS_STYLE、VOICE_REPLY_VOICEVOX_STYLE） */
const styleEnv = (engineName) => `VOICE_REPLY_${findEngine(engineName).voice.envPrefix}_STYLE`;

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
 * @param {{ env?: object, speakers?: object[], plan?: object, engineName?: string, saved?: object|null }} options
 *   engineName は表のエンジンの名前（初期値は aivisspeech）、saved は選んだ声（current-voice.json を読んだ形）
 */
async function setup(t, { env = {}, speakers, plan, engineName = 'aivisspeech', saved = null } = {}) {
  const dataDir = h.makeWorkDir(t);
  const engine = await startFakeEngine(t, { speakers, plan });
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

test('設定のスタイルがエンジンに入っていれば、それを使い、入っていなければ入っている声の最初のスタイル（読み上げ用のもの）を使う', async (t) => {
  // [説明, エンジンの声の一覧, VOICE_REPLY_AIVIS_STYLE, 使うスタイル ID]
  const cases = [
    ['設定（初期値のまお／ノーマル）が入っていれば、それを使う', [{ styles: [{ id: 1, type: 'talk' }, { id: 888753760, type: 'talk' }] }], undefined, '888753760'],
    ['設定したスタイル（負の数の ID）が入っていれば、それを使う', [{ styles: [{ id: 1 }, { id: -5 }] }], '-5', '-5'],
    ['入っていなければ、最初の声の最初のスタイル', [{ styles: [{ id: 5, type: 'talk' }] }, { styles: [{ id: 6, type: 'talk' }] }], undefined, '5'],
    ['歌の種類（sing）のスタイルは飛ばす', [{ styles: [{ id: 7, type: 'sing' }, { id: 8, type: 'talk' }] }], undefined, '8'],
    ['type のないスタイルは、読み上げ用として扱う', [{ styles: [{ id: 9 }] }], undefined, '9'],
    ['形のおかしい声とスタイルは飛ばす', [null, { name: 'styles なし' }, { styles: 'x' }, { styles: [null, { id: '10' }, { id: 1.5 }, { id: 11 }] }], undefined, '11'],
  ];
  for (const [label, speakers, style, expected] of cases) {
    const env = await setup(t, { speakers, env: { VOICE_REPLY_AIVIS_STYLE: style } });
    assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.FINISHED, label);
    const used = env.engine.requests.filter((request) => request.path !== '/speakers').map(({ speaker }) => speaker);
    assert.deepEqual(used, [expected, expected], label);
  }
});

test('1 文目の音声を作るまでにエンジンが失敗したら FAILED_BEFORE_START（何も鳴らさず、WAV も残さない）', async (t) => {
  const unreachable = await closedUrl();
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

test('鳴らしている途中で kill() すると、osascript を SIGKILL で止め、作りかけの次の文の要求を取りやめて STOPPED', async (t) => {
  const env = await setup(t, { plan: { '/synthesis': { 2: hold } } });
  const held = [];
  useOsascript(holdPlaying(held));
  const speaking = env.voice.speak('一文目です。二文目です。');
  await h.waitFor(() => held.length === 1 && env.engine.count('/synthesis') === 2, 5000, '1 文目を鳴らし、2 文目を作っている');

  env.voice.kill();

  assert.equal(await speaking, SpeakOutcome.STOPPED);
  assert.deepEqual(held[0].child.kills, ['SIGKILL']);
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

test('kill() してから speak() すると、エンジンに問い合わせずに STOPPED（起動した osascript はすぐに止め、WAV は渡さない）', async (t) => {
  const env = await setup(t);
  env.voice.kill();
  assert.equal(await env.voice.speak('読みます。'), SpeakOutcome.STOPPED);
  assert.deepEqual(env.engine.requests, []);
  assert.deepEqual(fake.spawned.map((child) => [child.command, child.kills, child.input]), [['osascript', ['SIGKILL'], '']]);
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

test('VOICE_REPLY_AIVIS_STYLE は整数（負の数も）だけを使い、それ以外は初期値の 888753760（まお／ノーマル）にする', async (t) => {
  // 最初のスタイルを 1000 にしておく（設定のスタイルが入っていないと、1000 を使う）
  const env = await setup(t, { speakers: [{ styles: [{ id: 1000 }, { id: 12 }, { id: -5 }, { id: 7 }, { id: 888753760 }] }] });
  // [VOICE_REPLY_AIVIS_STYLE, 使うスタイル ID]
  const cases = [
    ['12', '12'],
    ['-5', '-5'],
    [' 7 ', '7'],
    ['1.5', '888753760'],
    ['abc', '888753760'],
    ['', '888753760'],
    [undefined, '888753760'],
    ['9007199254740993', '888753760'], // Number で正確に表せない大きさ
  ];
  for (const [style, expected] of cases) {
    const voice = aivisspeech.create({ CLAUDE_PLUGIN_DATA: env.dataDir, VOICE_REPLY_AIVIS_URL: env.engine.url, VOICE_REPLY_AIVIS_STYLE: style });
    assert.equal(await voice.speak('読みます。'), SpeakOutcome.FINISHED, String(style));
    assert.equal(env.engine.requests.at(-1).speaker, expected, String(style));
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
  // [説明, スタイル ID の環境変数, 使うスタイル ID]
  const cases = [
    ['設定がなければ、歌の種類と知らない種類を飛ばした、最初の読み上げ用のスタイル（streaming_talk）', undefined, '201'],
    ['streaming_talk のスタイルを設定すれば、それ', '201', '201'],
    ['talk のスタイルを設定すれば、それ', '202', '202'],
    ['type のないスタイルを設定すれば、talk として、それ', '203', '203'],
    ['sing のスタイルを設定しても使わず、最初の読み上げ用のスタイル', '6000', '201'],
    ['singing_teacher のスタイルを設定しても使わない', '6001', '201'],
    ['frame_decode のスタイルを設定しても使わない', '6002', '201'],
    ['知らない種類のスタイルを設定しても使わない', '200', '201'],
  ];
  for (const engineName of ENGINE_NAMES) {
    for (const [label, style, expected] of cases) {
      const env = await setup(t, { engineName, speakers, env: { [styleEnv(engineName)]: style } });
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
  // [説明, 声の一覧, 選んだ声, VOICE_REPLY_VOICEVOX_STYLE, 使うスタイル ID]
  const cases = [
    ['保存したスタイル ID があれば、それ', speakers, saved, undefined, '22'],
    ['ID がなければ、同じ話者で同じ名前のスタイル', speakers, { ...saved, styleId: 999 }, undefined, '22'],
    ['同じ名前もなければ、同じ話者の最初のスタイル', speakers, { ...saved, styleId: 999, styleName: 'ないもの' }, undefined, '1'],
    ['保存した名前がないときは、名前で探さず、同じ話者の最初のスタイル', speakers, { ...saved, styleId: 999, styleName: null }, undefined, '1'],
    ['話者もいなければ、エンジンの初期の声', speakers, { ...saved, styleId: 999, speakerUuid: 'gone' }, undefined, '3'],
    ['保存した UUID がないときは、UUID のない声と取り違えず、エンジンの初期の声', [noUuid, ...speakers], { ...saved, styleId: 999, speakerUuid: null }, undefined, '3'],
    ['初期の声もなければ、最初のスタイル', [other], { ...saved, styleId: 999 }, undefined, '100'],
    ['スタイル ID の環境変数は、選んだ声より先に効く', speakers, saved, '1', '1'],
    ['環境変数のスタイルがなければ、選んだ声ではなく、エンジンの初期の声', speakers, saved, '999', '3'],
    ['ほかのエンジンの声を選んでいるときは、その声を使わず、このエンジンの初期の声', speakers, { ...saved, engine: 'aivisspeech' }, undefined, '3'],
    ['OS の声を選んでいるときは、このエンジンの初期の声', speakers, { engine: 'os', osVoice: 'Kyoko' }, undefined, '3'],
  ];
  for (const [label, list, savedVoice, style, expected] of cases) {
    const env = await setup(t, { engineName: 'voicevox', speakers: list, saved: savedVoice, env: { VOICE_REPLY_VOICEVOX_STYLE: style } });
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
  const unreachable = await closedUrl();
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
    ['応答しない', await closedUrl()],
    ['失敗した', failing.url],
  ];
  for (const [label, url] of cases) assert.equal(await aivisspeech.create({ [urlEnv('aivisspeech')]: url }).preload(), false, label);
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

test('speakerList() は、/speakers を、声を選ぶ画面に出す形（キャラクターごとに、読み上げに使えて名前が文字列のスタイル）にする。名前が文字列でないキャラクターと、出せるスタイルがないキャラクターは出さない', () => {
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
    // uuid が文字列でなければ null（スタイル ID で読める）
    { uuid: null, name: 'ずんだもん', styles: [{ id: 3, name: 'ノーマル' }] },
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
  const closed = engineVoice.create(findEngine('aivisspeech'), { [urlEnv('aivisspeech')]: await closedUrl() });
  assert.equal(await closed.listSpeakers(), null, '応答しない');
});

test('createWithStyle() は、渡したスタイル ID だけで読む（環境変数のスタイルも、選んだ声も見ない）。エンジンにそのスタイルがなければ、ほかのスタイルで読まずに FAILED_BEFORE_START', async (t) => {
  const speakers = [{ name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: 888753760 }, { name: 'あまあま', id: 888753761 }] }];
  const env = await setup(t, { speakers });
  const settings = { CLAUDE_PLUGIN_DATA: env.dataDir, [urlEnv('aivisspeech')]: env.engine.url, [styleEnv('aivisspeech')]: '888753760' };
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
