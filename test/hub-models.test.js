/**
 * AivisHub の声の一覧（scripts/hub/models.js）のテスト
 *   npm test
 *
 * 一覧は、偽の AivisHub（test/fixtures/fake-aivishub.js）から取る。本物の AivisHub にはつながない。
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeAivisHub, hubModel, fail, body, SEARCH_PATH } = require('./fixtures/fake-aivishub');
const { NOTES } = require('../scripts/hub/license-notes');
const { MAX_AGE_MS, loadHubModels, hubVoices, findSampleUrl } = require('../scripts/hub/models');

/** 取った日の時刻（手元の時刻の 2026-12-10 の昼。どのタイムゾーンでも、手元の日付は 2026-12-10） */
const FETCHED_AT = new Date(2026, 11, 10, 12, 0, 0).getTime();
const PAGE_URL = 'https://hub.aivis-project.com/aivm-models';
const SAMPLE = (name) => `https://assets.aivis-project.com/samples/${name}`;

/** 取っておく形のモデル（hub/models.js の「モデルの形」） */
const model = (uuid, name, { downloads = 0, speakerUuids = [`speaker-${uuid}`], styles = [{ name: 'ノーマル', sampleUrl: SAMPLE(`${uuid}.wav`) }], licenseType = 'ACML 1.0', licenseText = null } = {}) => ({
  uuid,
  name,
  category: 'voice',
  downloads,
  size: 250_000_000,
  version: '1.0.0',
  licenseType,
  licenseText,
  speakerUuids,
  styles,
});

/** AivisHub の答えのモデル（話者 1 人、スタイル 1 つ）と、取っておく形にしたもの */
const raw = (n, downloads = n) =>
  hubModel({ uuid: `m${n}`, name: `声${n}`, downloads, speakers: [{ uuid: `speaker-m${n}`, name: `話者${n}`, styles: [{ name: 'ノーマル', audio: SAMPLE(`m${n}.wav`) }] }] });
const kept = (n, downloads = n) => model(`m${n}`, `声${n}`, { downloads });

/** hubDir の models.json */
const cacheFile = (hubDir) => path.join(hubDir, 'models.json');
const readCacheFile = (hubDir) => JSON.parse(fs.readFileSync(cacheFile(hubDir), 'utf8'));
/** models.json を置く（hubDir がなければ作る） */
const placeCache = (hubDir, cache) => {
  fs.mkdirSync(hubDir, { recursive: true });
  fs.writeFileSync(cacheFile(hubDir), JSON.stringify(cache));
};
const placeText = (hubDir, text) => {
  fs.mkdirSync(hubDir, { recursive: true });
  fs.writeFileSync(cacheFile(hubDir), text);
};
const searches = (hub) => hub.requests.filter((request) => request.path === SEARCH_PATH).map(({ page }) => page);

test('loadHubModels: 一覧を、1 回 pageSize 件ずつ順に問い合わせて全部取り（1 ページ目の total から、ページの数を決める）、models.json に取っておく', async (t) => {
  const hub = await startFakeAivisHub(t, { models: [1, 2, 3, 4, 5].map((n) => raw(n)) });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const result = await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 2 }, FETCHED_AT);
  assert.deepEqual(result, { models: [1, 2, 3, 4, 5].map((n) => kept(n)), line: null }, 'AivisHub が返した順のまま（並べるのは hubVoices()）');
  assert.deepEqual(searches(hub), [1, 2, 3], '5 件を 2 件ずつ、3 ページ');
  assert.deepEqual(readCacheFile(hubDir), { format: 2, fetchedAt: new Date(FETCHED_AT).toISOString(), models: result.models }, 'hubDir がなければ作って書く');
  assert.deepEqual(fs.readdirSync(hubDir), ['models.json'], '書くときの別の名前のファイルは残さない');
});

test('loadHubModels: 取っておいた一覧は、取ってから 24 時間たつまでは問い合わせずに使う。24 時間たったか、取った時刻が今より後なら取り直す。now を渡さなければ今の時刻で決める', async (t) => {
  const hub = await startFakeAivisHub(t, { models: [raw(1)] });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const stale = [kept(9)];
  // [説明, 今の時刻, 問い合わせるか]
  const cases = [
    ['取ったばかり', FETCHED_AT, false],
    ['24 時間の 1 ミリ秒前', FETCHED_AT + MAX_AGE_MS - 1, false],
    ['ちょうど 24 時間', FETCHED_AT + MAX_AGE_MS, true],
    ['取った時刻が今より後（時計が戻った）', FETCHED_AT - 1, true],
  ];
  for (const [label, now, refetch] of cases) {
    placeCache(hubDir, { format: 2, fetchedAt: new Date(FETCHED_AT).toISOString(), models: stale });
    const before = searches(hub).length;
    const result = await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 30 }, now);
    assert.deepEqual(result, { models: h.lookup({ true: [kept(1)] }, String(refetch), stale), line: null }, label);
    assert.equal(searches(hub).length - before, h.lookup({ true: 1 }, String(refetch), 0), label);
  }
  placeCache(hubDir, { format: 2, fetchedAt: new Date().toISOString(), models: stale });
  const before = searches(hub).length;
  assert.deepEqual(await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 30 }), { models: stale, line: null }, 'now を渡さない');
  assert.equal(searches(hub).length, before, '今の時刻で取ったばかりなので、問い合わせない');
});

test('loadHubModels: 取れなければ、取っておいた一覧（古くても）を、取った日の 1 行を添えて使う。取っておいた一覧がなければ、models は null で、わけの 1 行を返す（reject しない）', async (t) => {
  const stale = [kept(9)];
  // [説明, 一覧の API の応え, わけ]
  const cases = [
    ['2xx でない', fail(500), 'HTTP 500'],
    ['答えが null', body(null), 'unexpected response format'],
    ['aivm_models がない', body({ total: 1 }), 'unexpected response format'],
    ['total が整数でない', body({ total: '1', aivm_models: [] }), 'unexpected response format'],
  ];
  for (const [label, answer, reason] of cases) {
    const hub = await startFakeAivisHub(t, { models: [raw(1)], plan: { [SEARCH_PATH]: answer } });
    const empty = path.join(h.makeWorkDir(t), 'hub');
    assert.deepEqual(
      await loadHubModels(empty, { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT),
      { models: null, line: `AivisHub list: failed to load - ${reason}. Check your network and reopen.` },
      `${label}（取っておいた一覧がない）`,
    );
    assert.equal(fs.existsSync(cacheFile(empty)), false, `${label}: 書かない`);
    const hubDir = path.join(h.makeWorkDir(t), 'hub');
    placeCache(hubDir, { format: 2, fetchedAt: new Date(FETCHED_AT).toISOString(), models: stale });
    assert.deepEqual(
      await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT + MAX_AGE_MS),
      { models: stale, line: 'AivisHub list: failed to load - showing the list from 2026-12-10.' },
      `${label}（古い一覧がある）`,
    );
  }
});

test('loadHubModels: 取っておいた一覧が読めない、壊れている、前の形（format が違う）なら、ないものとして取り直す。取れなかったときも、その一覧は使わない', async (t) => {
  const okHub = await startFakeAivisHub(t, { models: [raw(1)] });
  const ngHub = await startFakeAivisHub(t, { plan: { [SEARCH_PATH]: fail(503) } });
  const at = new Date(FETCHED_AT).toISOString();
  // [説明, models.json の中身]
  const cases = [
    ['JSON でない', '{'],
    ['null', 'null'],
    ['前の形（format 1）', JSON.stringify({ format: 1, fetchedAt: at, models: [kept(9)] })],
    ['models が配列でない', JSON.stringify({ format: 2, fetchedAt: at, models: {} })],
    ['fetchedAt が時刻でない', JSON.stringify({ format: 2, fetchedAt: 'きのう', models: [kept(9)] })],
  ];
  for (const [label, text] of cases) {
    const hubDir = path.join(h.makeWorkDir(t), 'hub');
    placeText(hubDir, text);
    assert.deepEqual(await loadHubModels(hubDir, { apiUrl: okHub.apiUrl, pageSize: 30 }, FETCHED_AT), { models: [kept(1)], line: null }, `${label}: 取り直す`);
    assert.equal(readCacheFile(hubDir).format, 2, `${label}: 今の形で書き直す`);
    placeText(hubDir, text);
    assert.equal((await loadHubModels(hubDir, { apiUrl: ngHub.apiUrl, pageSize: 30 }, FETCHED_AT)).models, null, `${label}: 取れなくても使わない`);
  }
});

test('loadHubModels: models.json を書けなくても、取った一覧を使う（書くときの別の名前のファイルは消す）', async (t) => {
  const hub = await startFakeAivisHub(t, { models: [raw(1)] });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const temp = `${cacheFile(hubDir)}.${process.pid}.tmp`;
  const restore = h.hookFs('renameSync', { [temp]: { other: h.throws('EACCES') } });
  t.after(restore);
  assert.deepEqual(await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT), { models: [kept(1)], line: null });
  restore();
  assert.deepEqual(fs.readdirSync(hubDir), [], 'models.json も、別の名前のファイルも残らない');
});

test('loadHubModels: models.json を書けず、書くときの別の名前のファイルも消せない（hubDir の親が普通のファイルのときなど）ときも、取った一覧を使う（取れなかったことにしない）', async (t) => {
  const hub = await startFakeAivisHub(t, { models: [raw(1)] });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const temp = `${cacheFile(hubDir)}.${process.pid}.tmp`;
  const restoreRename = h.hookFs('renameSync', { [temp]: { other: h.throws('EACCES') } });
  const restoreRm = h.hookFs('rmSync', { [temp]: { other: h.throws('ENOTDIR') } });
  t.after(restoreRename);
  t.after(restoreRm);
  assert.deepEqual(await loadHubModels(hubDir, { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT), { models: [kept(1)], line: null });
  assert.equal(restoreRm.counts[temp], 1, '消そうとした');
  restoreRename();
  restoreRm();

  // 本当に、hubDir の親が普通のファイルのとき
  const dir = h.makeWorkDir(t);
  fs.writeFileSync(path.join(dir, 'file'), '');
  assert.deepEqual(await loadHubModels(path.join(dir, 'file', 'hub'), { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT), { models: [kept(1)], line: null });
});

test('loadHubModels: AivisHub の答えを、取っておく形にする（AIVMX のファイルがないモデルは除く。話者が 2 人以上なら「話者／スタイル」。試し聞きの音声は https の最初のものだけ。DL された回数は 0 以上の整数だけ）', async (t) => {
  const aivmx = { model_type: 'AIVMX', file_size: 123, version: '2.0.0', license_type: 'Custom', license_text: '# 全文' };
  const models = [
    { aivm_model_uuid: 'no-files', name: 'ファイルがない', speakers: [] },
    hubModel({ uuid: 'aivm-only', name: 'AIVM だけ', file: null }),
    { aivm_model_uuid: 'no-speakers', name: '話者がない', category: 'voice', total_download_count: -1, model_files: [aivmx] },
    {
      aivm_model_uuid: 'two',
      name: '二人',
      category: 'voice',
      total_download_count: 1.5,
      model_files: [{ ...aivmx, license_text: undefined }],
      speakers: [
        { aivm_speaker_uuid: 's-a', name: 'あ', styles: [{ name: 'ふつう', voice_samples: [{ audio_url: SAMPLE('a.m4a') }, { audio_url: SAMPLE('b.wav') }] }, { name: '泣き' }] },
        { aivm_speaker_uuid: 's-b', name: 'い' },
        { aivm_speaker_uuid: 's-c', name: 'う', styles: [{ name: '空', voice_samples: [] }, { name: 'http', voice_samples: [{ audio_url: 'http://assets.aivis-project.com/c.wav' }] }, { name: '読めない', voice_samples: [{ audio_url: 'URL でない' }] }] },
      ],
    },
    hubModel({ uuid: 'one', name: '一人', downloads: 7, speakers: [{ uuid: 's-d', name: 'え', styles: [{ name: 'ノーマル', audio: SAMPLE('d.wav') }] }] }),
  ];
  const hub = await startFakeAivisHub(t, { models });
  const { models: result } = await loadHubModels(path.join(h.makeWorkDir(t), 'hub'), { apiUrl: hub.apiUrl, pageSize: 30 }, FETCHED_AT);
  assert.deepEqual(result, [
    { uuid: 'no-speakers', name: '話者がない', category: 'voice', downloads: 0, size: 123, version: '2.0.0', licenseType: 'Custom', licenseText: '# 全文', speakerUuids: [], styles: [] },
    {
      uuid: 'two',
      name: '二人',
      category: 'voice',
      downloads: 0,
      size: 123,
      version: '2.0.0',
      licenseType: 'Custom',
      licenseText: null,
      speakerUuids: ['s-a', 's-b', 's-c'],
      styles: [
        { name: 'あ／ふつう', sampleUrl: SAMPLE('a.m4a') },
        { name: 'あ／泣き', sampleUrl: null },
        { name: 'う／空', sampleUrl: null },
        { name: 'う／http', sampleUrl: null },
        { name: 'う／読めない', sampleUrl: null },
      ],
    },
    model('one', '一人', { downloads: 7, speakerUuids: ['s-d'], styles: [{ name: 'ノーマル', sampleUrl: SAMPLE('d.wav') }] }),
  ]);
});

test('hubVoices: 入っている声（どれかの話者の UUID がエンジンにあるモデル）を除き、DL された回数の多い順に並べる（同じ回数なら名前の順）。画面に出す形にし、m4a は、この PC で鳴らせるときだけ試し聞きありにする', () => {
  const nonCommercial = [...NOTES].find(([, note]) => note.name === 'kuroike ai')[0];
  const models = [
    model('few', 'すくない', { downloads: 3 }),
    model('installed', '入っている', { downloads: 999, speakerUuids: ['other', 'fake-mao'] }),
    model('many', 'おおい', { downloads: 50, licenseType: 'Custom', licenseText: '# 全文' }),
    model('tie-b', 'いいい', { downloads: 10 }),
    model('tie-a', 'あああ', { downloads: 10 }),
    model(nonCommercial, 'NC', { downloads: 1, licenseType: 'Custom', styles: [{ name: 'm4a', sampleUrl: SAMPLE('x.m4a') }, { name: 'なし', sampleUrl: null }] }),
  ];
  const voices = hubVoices(models, new Set(['fake-mao']), true, PAGE_URL);
  assert.deepEqual(voices.map(({ name }) => name), ['おおい', 'あああ', 'いいい', 'すくない', 'NC']);
  assert.deepEqual(voices[0], {
    uuid: 'many',
    name: 'おおい',
    pageUrl: `${PAGE_URL}/many`,
    size: 250_000_000,
    version: '1.0.0',
    licenseType: 'Custom',
    licenseText: '# 全文',
    nonCommercial: false,
    points: [],
    unknownCustom: true,
    styles: [{ id: 0, name: 'ノーマル', hasSample: true }],
  });
  assert.deepEqual(
    [voices[4].nonCommercial, voices[4].unknownCustom, voices[4].styles],
    [true, false, [{ id: 0, name: 'm4a', hasSample: true }, { id: 1, name: 'なし', hasSample: false }]],
    'ライセンスの印は表から。番号は styles の中の位置',
  );
  const withoutM4a = hubVoices(models, new Set(['fake-mao']), false, PAGE_URL);
  assert.deepEqual(
    withoutM4a,
    voices.map((voice) => ({ ...voice, styles: voice.styles.map((style) => ({ ...style, hasSample: style.hasSample && style.name !== 'm4a' })) })),
    'この PC で m4a を鳴らせないときは、m4a だけが試し聞きなしになり、ほか（WAV、並び、ライセンスの印）は同じ',
  );
  assert.deepEqual([withoutM4a[0].styles[0].hasSample, withoutM4a[4].styles[0].hasSample], [true, false], 'WAV と m4a');
  assert.equal(hubVoices([model('a b', 'UUID に空白')], new Set(), true, PAGE_URL)[0].pageUrl, `${PAGE_URL}/a%20b`, 'UUID は URL に入れる形にする');
  assert.deepEqual(hubVoices([], new Set(), true, PAGE_URL), []);
});

test('findSampleUrl: そのモデルの、そのスタイルの試し聞きの音声の URL。モデルやスタイルや音声がないとき、この PC で m4a を鳴らせないときの m4a は null', () => {
  const models = [model('m', '声', { styles: [{ name: 'wav', sampleUrl: SAMPLE('a.wav') }, { name: 'm4a', sampleUrl: SAMPLE('b.m4a') }, { name: 'なし', sampleUrl: null }] })];
  // [説明, uuid, スタイルの番号, この PC で m4a を鳴らせるか, URL]
  const cases = [
    ['WAV（m4a を鳴らせる PC）', 'm', 0, true, SAMPLE('a.wav')],
    ['WAV（m4a を鳴らせない PC）', 'm', 0, false, SAMPLE('a.wav')],
    ['m4a（鳴らせる PC）', 'm', 1, true, SAMPLE('b.m4a')],
    ['m4a（鳴らせない PC）', 'm', 1, false, null],
    ['音声がない', 'm', 2, true, null],
    ['スタイルがない', 'm', 3, true, null],
    ['モデルがない', 'x', 0, true, null],
  ];
  for (const [label, uuid, style, canPlayM4a, url] of cases) assert.equal(findSampleUrl(models, uuid, style, canPlayM4a), url, label);
});
