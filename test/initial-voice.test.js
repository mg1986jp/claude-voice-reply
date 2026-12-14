/**
 * setup でエンジンを入れ終えたときに、読み上げの声を決める処理（scripts/engines/initial-voice.js）のテスト
 *   npm test
 *
 * DEFAULT_VOICE_ENGINE（AivisSpeech Engine）は、テストの中で動く偽物（test/fixtures/fake-engine.js）にし、
 * VOICE_REPLY_AIVIS_URL でそこにつなぐ（動いていないときは、つながらないことにする URL。route-fetch.js の unreachableUrl()）。本物のエンジンには問い合わせない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine, fail, DEFAULT_SPEAKERS } = require('./fixtures/fake-engine');
const { unreachableUrl } = require('./fixtures/route-fetch');
const { findEngine } = require('../scripts/engines/catalog');
const { enginePaths, readState } = require('../scripts/engines/engine-files');
const { chooseInitialVoice, recordInitialVoice } = require('../scripts/engines/initial-voice');

const AIVISSPEECH = findEngine('aivisspeech');
const VOICEVOX = findEngine('voicevox');

/** VOICEVOX ENGINE の声の一覧（0.26.2 と同じく、どのスタイルも streaming_talk） */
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
/** 入れたエンジンごとの、声の一覧と、書く初期の声 */
const INSTALLED = {
  voicevox: {
    engine: VOICEVOX,
    speakers: VOICEVOX_SPEAKERS,
    voice: { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル' },
  },
  aivisspeech: {
    engine: AIVISSPEECH,
    speakers: DEFAULT_SPEAKERS,
    voice: { engine: 'aivisspeech', speakerUuid: 'fake-mao', styleId: 888753760, speakerName: 'まお', styleName: 'ノーマル' },
  },
};
/** 前から選んであった声 */
const CHOSEN = { engine: 'os', osVoice: 'Kyoko' };

const voiceFile = (dataDir) => path.join(dataDir, 'current-voice.json');
/** current-voice.json の中身。ないときは null */
function voiceJson(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(voiceFile(dataDir), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 偽の AivisSpeech Engine を、様子（up: 応答する、error: 失敗を返す、down: 動いていない）に合わせて用意し、
 * それにつなぐ環境変数と、届いた要求を数える関数を返す
 */
const AIVIS_STATES = {
  up: async (t) => {
    const engine = await startFakeEngine(t);
    return { env: { VOICE_REPLY_AIVIS_URL: engine.url }, probes: () => engine.count('/version') };
  },
  error: async (t) => {
    const engine = await startFakeEngine(t, { plan: { '/version': { other: fail(500) } } });
    return { env: { VOICE_REPLY_AIVIS_URL: engine.url }, probes: () => engine.count('/version') };
  },
  down: async (t) => ({ env: { VOICE_REPLY_AIVIS_URL: unreachableUrl(t) }, probes: () => 0 }),
};

test('AivisSpeech Engine 以外を入れたとき、current-voice.json がなければ、AivisSpeech Engine が応答していれば書かず、応答しなければ初期の声を書く', async (t) => {
  // [説明, AivisSpeech Engine の様子, 結果, current-voice.json に書く声の名前（書かないときは null）, /version への問い合わせの数]
  const cases = [
    ['応答している → 書かない（今までの AivisSpeech の声のまま）', 'up', 'default-engine-running', null, 1],
    ['失敗を返す（500） → 動いていないとして、書く', 'error', 'written', 'voicevox', 1],
    ['つながらない → 書く', 'down', 'written', 'voicevox', 0],
  ];
  for (const [label, stateName, result, written, probes] of cases) {
    const aivis = await AIVIS_STATES[stateName](t);
    const dataDir = h.makeWorkDir(t);
    assert.deepEqual(await chooseInitialVoice(dataDir, VOICEVOX, VOICEVOX_SPEAKERS, aivis.env), { result }, label);
    assert.deepEqual(voiceJson(dataDir), h.lookup(INSTALLED, written, { voice: null }).voice, label);
    assert.equal(aivis.probes(), probes, `${label}: /version への問い合わせ`);
  }
});

test('AivisSpeech Engine 自身を入れたときは、AivisSpeech Engine に問い合わせずに、初期の声（まお／ノーマル）を書く', async (t) => {
  const aivis = await AIVIS_STATES.up(t);
  const dataDir = h.makeWorkDir(t);
  assert.deepEqual(await chooseInitialVoice(dataDir, AIVISSPEECH, DEFAULT_SPEAKERS, aivis.env), { result: 'written' });
  assert.deepEqual(voiceJson(dataDir), INSTALLED.aivisspeech.voice);
  assert.equal(aivis.probes(), 0);
});

test('current-voice.json があれば（読めなくても）、どのエンジンを入れても、問い合わせずに書かない', async (t) => {
  const aivis = await AIVIS_STATES.up(t);
  // [入れたエンジン, 前からある current-voice.json の中身]
  const cases = [
    ['voicevox', JSON.stringify(CHOSEN)],
    ['aivisspeech', JSON.stringify(CHOSEN)],
    ['voicevox', '{'],
  ];
  for (const [name, content] of cases) {
    const { engine, speakers } = INSTALLED[name];
    const dataDir = h.makeWorkDir(t);
    fs.writeFileSync(voiceFile(dataDir), content);
    assert.deepEqual(await chooseInitialVoice(dataDir, engine, speakers, aivis.env), { result: 'already-chosen' }, `${name}: ${content}`);
    assert.equal(fs.readFileSync(voiceFile(dataDir), 'utf8'), content, `${name}: ${content}: 変えない`);
  }
  assert.equal(aivis.probes(), 0);
});

test('AivisSpeech Engine に問い合わせている間に、ほかで声が選ばれたら、書かない（選ばれた声を残す）', async (t) => {
  const dataDir = h.makeWorkDir(t);
  // 問い合わせを受けたときに current-voice.json を書いてから、失敗を返す（動いていないとして、書こうとする）
  const chooseThenFail = ({ res }) => {
    fs.writeFileSync(voiceFile(dataDir), JSON.stringify(CHOSEN));
    fail(500)({ res });
  };
  const engine = await startFakeEngine(t, { plan: { '/version': { other: chooseThenFail } } });
  const env = { VOICE_REPLY_AIVIS_URL: engine.url };
  assert.deepEqual(await chooseInitialVoice(dataDir, VOICEVOX, VOICEVOX_SPEAKERS, env), { result: 'already-chosen' });
  assert.deepEqual(voiceJson(dataDir), CHOSEN);
});

test('書けないときは、その理由を返す（読み上げに使える声がない、current-voice.json を作れない）', async (t) => {
  const aivis = await AIVIS_STATES.down(t);
  const blocker = path.join(h.makeWorkDir(t), 'file');
  fs.writeFileSync(blocker, '');
  // [説明, データフォルダ, 入れたエンジン, 声の一覧, 理由]
  const cases = [
    [
      '歌の声だけ',
      h.makeWorkDir(t),
      VOICEVOX,
      [{ name: '歌', speaker_uuid: 'sing-uuid', styles: [{ name: 'ノーマル', id: 6000, type: 'sing' }] }],
      /^入れたエンジンの声の一覧に、読み上げに使える声がなかった$/,
    ],
    ['データフォルダの場所にファイルがある', path.join(blocker, 'data'), AIVISSPEECH, DEFAULT_SPEAKERS, /ENOTDIR/],
  ];
  for (const [label, dataDir, engine, speakers, error] of cases) {
    const { result, error: message, ...rest } = await chooseInitialVoice(dataDir, engine, speakers, aivis.env);
    assert.deepEqual([result, rest], ['failed', {}], label);
    assert.match(message, error, label);
    assert.equal(voiceJson(dataDir), null, label);
  }
});

test('recordInitialVoice() は、決めた結果を state.json の voice に書き足す。入れられなかったとき（声の一覧が null）は何もしない', async (t) => {
  const aivis = await AIVIS_STATES.down(t);
  const done = { engine: 'voicevox', status: 'done', voices: 1 };
  const prepared = (state) => {
    const dataDir = h.makeWorkDir(t);
    const paths = enginePaths(dataDir, VOICEVOX);
    fs.mkdirSync(paths.base, { recursive: true });
    fs.writeFileSync(paths.state, JSON.stringify(state));
    return { dataDir, paths };
  };

  const written = prepared(done);
  await recordInitialVoice(written.dataDir, VOICEVOX, written.paths, VOICEVOX_SPEAKERS, aivis.env);
  assert.deepEqual(readState(written.paths), { ...done, voice: { result: 'written' } }, '書いた');
  assert.deepEqual(voiceJson(written.dataDir), INSTALLED.voicevox.voice);

  const failed = prepared(done);
  await recordInitialVoice(failed.dataDir, VOICEVOX, failed.paths, [], aivis.env);
  assert.deepEqual(
    readState(failed.paths),
    { ...done, voice: { result: 'failed', error: '入れたエンジンの声の一覧に、読み上げに使える声がなかった' } },
    '書けなかった理由を書く',
  );

  const notInstalled = prepared({ engine: 'voicevox', status: 'failed' });
  await recordInitialVoice(notInstalled.dataDir, VOICEVOX, notInstalled.paths, null, aivis.env);
  assert.deepEqual(readState(notInstalled.paths), { engine: 'voicevox', status: 'failed' }, '入れられなかった');
  assert.equal(voiceJson(notInstalled.dataDir), null, '入れられなかった');
});
