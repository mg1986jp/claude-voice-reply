/**
 * 選んだ声がエンジンからなくなったとき（scripts/voices/lost-voice.js）のテスト: なくなったとみなす条件、初期の声に戻すこと、
 * 知らせ（lost-voice.json）を、セッションの始めと声を選ぶ画面で 1 回ずつ出すこと、消すこと
 *   npm test
 *
 * エンジンは、このテストの中で動く偽物（test/fixtures/fake-engine.js）で、本物のエンジンにはつながない。声の一覧を取るだけなので、音は出ない。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeEngine } = require('./fixtures/fake-engine');
const { routedFetch } = require('./fixtures/route-fetch');
const { findEngine } = require('../scripts/engines/catalog');
const { readVoice } = require('../scripts/lib/voice-settings');
const { LostVoicePlace, createChosenVoice, takeLostVoiceLine, clearLostVoice } = require('../scripts/voices/lost-voice');

const AIVISSPEECH = findEngine('aivisspeech');
const VOICEVOX = findEngine('voicevox');
const { SESSION, PICKER } = LostVoicePlace;

/** エンジンの声（/speakers の形） */
const MAO = { name: 'まお', speaker_uuid: 'sp-mao', styles: [{ name: 'ノーマル', id: AIVISSPEECH.voice.defaultStyleId, type: 'talk' }] };
const KOHAKU = { name: 'コハク', speaker_uuid: 'sp-kohaku', styles: [{ name: 'ノーマル', id: 20, type: 'talk' }] };
const HANA = { name: '花', speaker_uuid: 'sp-hana', styles: [{ name: 'ノーマル', id: 30, type: 'talk' }] };
/** 選んだ声（current-voice.json）: なくなる声（花／ささやき）と、戻したあとの声 */
const CHOSEN = { engine: 'aivisspeech', speakerUuid: 'sp-hana', styleId: 31, speakerName: '花', styleName: 'ささやき', osVoice: 'Kyoko' };
const RESTORED = { engine: 'aivisspeech', speakerUuid: 'sp-mao', styleId: AIVISSPEECH.voice.defaultStyleId, speakerName: 'まお', styleName: 'ノーマル', osVoice: 'Kyoko' };
/** 知らせの 1 行（場所ごと） */
const LINES = {
  [SESSION]: 'Voice: 花 (ささやき) was removed - switched to まお (ノーマル). Run /voice-reply:voice to pick another.',
  [PICKER]: 'Voice: 花 (ささやき) was removed - switched to まお (ノーマル). Pick another.',
};

/**
 * 用意をする。speakers はエンジンに入っている声、saved は current-voice.json の中身。返すもの:
 *   dataDir, engine（偽のエンジン）, voiceFile, noticeFile
 *   list(options)  選んだ声で読む声を作り、声の一覧を取る（saved、env、engine は、渡せば差し替える）
 *   hasNotice()    知らせのファイルがあるか
 */
async function setUp(t, { speakers = [MAO, KOHAKU], saved = CHOSEN } = {}) {
  const dataDir = h.makeWorkDir(t);
  const engine = await startFakeEngine(t, { speakers });
  const voiceFile = path.join(dataDir, 'current-voice.json');
  const noticeFile = path.join(dataDir, 'lost-voice.json');
  fs.writeFileSync(voiceFile, JSON.stringify(saved));
  const defaults = { saved: readVoice(dataDir), engine: AIVISSPEECH, env: { VOICE_REPLY_AIVIS_URL: engine.url, VOICE_REPLY_VOICEVOX_URL: engine.url } };
  return {
    dataDir,
    engine,
    voiceFile,
    noticeFile,
    list: (overrides) => {
      const options = { ...defaults, ...overrides };
      return createChosenVoice(options.engine, options.env, dataDir, options.saved).listSpeakers();
    },
    hasNotice: () => fs.existsSync(noticeFile),
  };
}

test('選んだ声のスタイルも同じ話者もエンジンになければ、選んだ声を初期の声（まお）に戻し（OS の声の名前は引き継ぐ）、知らせを書く。声の一覧は、そのまま返す', async (t) => {
  const ctx = await setUp(t);
  const speakers = await ctx.list();
  assert.deepEqual(speakers.map(({ name }) => name), ['まお', 'コハク']);
  assert.deepEqual(readVoice(ctx.dataDir), RESTORED);
  assert.deepEqual(JSON.parse(fs.readFileSync(ctx.noticeFile, 'utf8')), {
    lost: { speakerName: '花', styleName: 'ささやき' },
    restored: { speakerName: 'まお', styleName: 'ノーマル' },
    places: [SESSION, PICKER],
  });
  assert.deepEqual(fs.readdirSync(ctx.dataDir).sort(), ['current-voice.json', 'lost-voice.json'], '一時ファイルを残さない');
  assert.deepEqual(ctx.engine.requests.map(({ path: target }) => target), ['/speakers'], 'エンジンへの問い合わせは増やさない');
});

test('なくなったとみなさないとき（スタイルか同じ話者がある、戻す先の初期の声がない、声を配っている所のないエンジン、ほかのエンジンの声、声を選んでいない）は、選んだ声を変えず、知らせも書かない', async (t) => {
  const voicevoxVoice = { ...CHOSEN, engine: 'voicevox' };
  const sameStyle = { ...KOHAKU, styles: [{ name: 'ささやき', id: CHOSEN.styleId, type: 'talk' }] };
  const zunda = { name: 'ずんだもん', speaker_uuid: 'sp-zunda', styles: [{ name: 'ノーマル', id: VOICEVOX.voice.defaultStyleId, type: 'talk' }] };
  // [説明, エンジンに入っている声, current-voice.json, 声の一覧を取るときに差し替えるもの]
  const cases = [
    ['選んだスタイルがある', [MAO, { ...HANA, styles: [{ name: 'ささやき', id: CHOSEN.styleId, type: 'talk' }] }], CHOSEN, {}],
    ['同じ話者の、ほかのスタイルだけがある', [MAO, HANA], CHOSEN, {}],
    ['同じスタイル ID が、ほかの話者にある', [MAO, sameStyle], CHOSEN, {}],
    ['初期の声がない', [KOHAKU], CHOSEN, {}],
    ['声が 1 つもない', [], CHOSEN, {}],
    ['声を配っている所のないエンジン（VOICEVOX）', [zunda], voicevoxVoice, { engine: VOICEVOX }],
    ['ほかのエンジンの声を選んでいる', [MAO], voicevoxVoice, {}],
    ['OS の声を選んでいる', [MAO], { engine: 'os', osVoice: 'Kyoko' }, {}],
    ['声を選んでいない', [MAO], CHOSEN, { saved: null }],
  ];
  for (const [label, speakers, saved, overrides] of cases) {
    const ctx = await setUp(t, { speakers, saved });
    const before = readVoice(ctx.dataDir);
    await ctx.list(overrides);
    assert.equal(ctx.engine.count('/speakers'), 1, `${label}: 一覧は取っている`);
    assert.deepEqual([readVoice(ctx.dataDir), ctx.hasNotice()], [before, false], label);
  }
});

test('エンジンの URL がほかの PC なら、選んだ声がなくても変えない。localhost なら、自分の PC として戻す', async (t) => {
  const realFetch = globalThis.fetch;
  // [URL, 一覧を取ったあとの選んだ声, 知らせがあるか]
  const cases = [
    ['http://192.0.2.1:10101', CHOSEN, false],
    ['http://localhost:50100', RESTORED, true],
  ];
  for (const [url, voice, hasNotice] of cases) {
    const ctx = await setUp(t);
    const routed = t.mock.method(globalThis, 'fetch', routedFetch({ [url]: ctx.engine.url }, realFetch));
    const speakers = await ctx.list({ env: { VOICE_REPLY_AIVIS_URL: url } });
    routed.mock.restore();
    assert.equal(speakers.length, 2, `${url}: 一覧は取れている`);
    assert.deepEqual([readVoice(ctx.dataDir), ctx.hasNotice()], [voice, hasNotice], url);
  }
});

test('話者の UUID を保存していない声は、スタイルがなければ、なくなったものとする。名前もなければ unknown、スタイルの名前だけなければ声の名前だけで知らせる', async (t) => {
  // [説明, current-voice.json, 知らせの、なくなった声の名前]
  const cases = [
    ['名前もない', { engine: 'aivisspeech', styleId: 99 }, 'unknown'],
    ['スタイルの名前だけない', { engine: 'aivisspeech', styleId: 99, speakerName: '花' }, '花'],
  ];
  for (const [label, saved, name] of cases) {
    // エンジンの初期の声にも話者の UUID がなくても、同じ話者とはみなさない
    const ctx = await setUp(t, { speakers: [{ ...MAO, speaker_uuid: null }], saved });
    await ctx.list();
    assert.equal(readVoice(ctx.dataDir).speakerName, 'まお', label);
    assert.equal(takeLostVoiceLine(ctx.dataDir, PICKER), `Voice: ${name} was removed - switched to まお (ノーマル). Pick another.`, label);
  }
});

test('一覧を取っている間に、ほかの声を選んでいたら、置き換えず、知らせも書かない', async (t) => {
  const ctx = await setUp(t);
  const picked = { engine: 'aivisspeech', speakerUuid: 'sp-kohaku', styleId: 20, speakerName: 'コハク', styleName: 'ノーマル', osVoice: null };
  fs.writeFileSync(ctx.voiceFile, JSON.stringify(picked));
  await ctx.list();
  assert.deepEqual([readVoice(ctx.dataDir), ctx.hasNotice()], [picked, false]);
});

test('選んだ声か知らせを書けなくても、例外を投げず、声の一覧を返す', async (t) => {
  // [説明, 置き換えられないファイル, 一覧を取ったあとの選んだ声]
  const cases = [
    ['選んだ声', 'voiceFile', CHOSEN],
    ['知らせ', 'noticeFile', RESTORED],
  ];
  for (const [label, target, voice] of cases) {
    const ctx = await setUp(t);
    const restore = h.hookFs('renameSync', { [ctx[target]]: { other: h.throws('EPERM') } }, { argIndex: 1 });
    t.after(restore);
    assert.equal((await ctx.list()).length, 2, label);
    restore();
    assert.deepEqual([readVoice(ctx.dataDir), ctx.hasNotice()], [voice, false], label);
  }
});

test('知らせは、セッションの始めと声を選ぶ画面で 1 回ずつ出す（どちらが先でもよい）。両方で出したら消える', async (t) => {
  for (const [first, second] of [[SESSION, PICKER], [PICKER, SESSION]]) {
    const ctx = await setUp(t);
    await ctx.list();
    assert.equal(takeLostVoiceLine(ctx.dataDir, first), LINES[first], first);
    assert.equal(takeLostVoiceLine(ctx.dataDir, first), null, `${first}: 同じ場所では、もう出さない`);
    assert.equal(ctx.hasNotice(), true, `${first}: ${second} で出すまで残す`);
    assert.equal(takeLostVoiceLine(ctx.dataDir, second), LINES[second], `${first} のあとの ${second}`);
    assert.equal(ctx.hasNotice(), false, '両方で出したので消す');
    assert.equal(takeLostVoiceLine(ctx.dataDir, second), null);
  }
});

test('takeLostVoiceLine() は、知らせがない、読めない、出したことを書けないときは null（例外を投げない）', async (t) => {
  const ctx = await setUp(t);
  assert.equal(takeLostVoiceLine(ctx.dataDir, SESSION), null, '知らせがない');
  for (const content of ['{', 'null', '{}']) {
    fs.writeFileSync(ctx.noticeFile, content);
    assert.equal(takeLostVoiceLine(ctx.dataDir, SESSION), null, content);
  }
  await ctx.list();
  const restore = h.hookFs('renameSync', { [ctx.noticeFile]: { other: h.throws('EPERM') } }, { argIndex: 1 });
  t.after(restore);
  assert.equal(takeLostVoiceLine(ctx.dataDir, SESSION), null, '出したことを書けない');
  restore();
  assert.equal(takeLostVoiceLine(ctx.dataDir, SESSION), LINES[SESSION], '出していないので、次に出す');
});

test('clearLostVoice() は、まだ出していない知らせを消す。なくても、消せなくても、例外を投げない', async (t) => {
  const ctx = await setUp(t);
  clearLostVoice(ctx.dataDir);
  await ctx.list();
  const restore = h.hookFs('rmSync', { [ctx.noticeFile]: { other: h.throws('EBUSY') } });
  t.after(restore);
  clearLostVoice(ctx.dataDir);
  restore();
  assert.equal(ctx.hasNotice(), true, '消せなかった');
  clearLostVoice(ctx.dataDir);
  assert.deepEqual([ctx.hasNotice(), takeLostVoiceLine(ctx.dataDir, PICKER)], [false, null]);
});
