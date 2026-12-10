/**
 * 声を選ぶ画面の判断（hooks/voice-pane-logic.ts）のテスト: 描く行、焦点の置き直し、ペインの幅、キー、係の答えの読み方、出す文
 *   node --test test/*.test.js
 *
 * voice-pane-logic.ts は、Node の型を外す機能（Node 22.18 から既定で動く）で、そのまま require する。
 * mod（hooks/voice-pane.tsx）の動きは、hooks/voice-pane.test.tsx（claude plugin test）で確かめる。
 * ui.key（上下の矢印、Esc）は claude plugin test の道具から起こせないので、キーの判断はここで確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const L = require('../hooks/voice-pane-logic.ts');

/** 偽の声（キャラクター、OS の声） */
const MAO = { uuid: 'u-mao', name: 'まお', styles: [{ id: 11, name: 'ノーマル' }, { id: 12, name: 'あまあま' }] };
const ANNA = { uuid: 'u-anna', name: 'Anna', styles: [{ id: 21, name: 'ノーマル' }] };
const ZUNDA = { uuid: 'u-zunda', name: 'ずんだもん', styles: [{ id: 3, name: 'ノーマル' }] };
const KYOKO = { name: 'Kyoko', displayName: 'Kyoko', spokenName: 'Kyoko' };
const OTOYA = { name: 'Otoya (Enhanced)', displayName: 'Otoya (Enhanced)', spokenName: 'Otoya' };

const aivis = (overrides = {}) => ({ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, ANNA], ...overrides });
const voicevox = (overrides = {}) => ({ engine: 'voicevox', displayName: 'VOICEVOX ENGINE', state: 'ready', speakers: [ZUNDA], ...overrides });

/** 一覧（係の list の答えから type を除いたもの） */
const list = (overrides = {}) => ({
  enabled: true,
  current: null,
  engines: [aivis(), voicevox()],
  os: { state: 'ready', voices: [KYOKO, OTOYA] },
  ...overrides,
});

/** 選んでいる声: まお／あまあま、Kyoko */
const MAO_AMAAMA = { engine: 'aivisspeech', speakerUuid: 'u-mao', styleId: 12, speakerName: 'まお', styleName: 'あまあま' };
const KYOKO_CURRENT = { engine: 'os', osVoice: 'Kyoko' };

const INITIAL = { view: { kind: 'characters' }, query: '', focusKey: null, phase: 'open', line: null };
const stylesView = (speaker = MAO, engine = 'aivisspeech') => ({ kind: 'styles', engine, speakerKey: L.speakerKey(engine, speaker), speakerName: speaker.name });

const K = {
  mao: 'speaker:aivisspeech:u-mao',
  anna: 'speaker:aivisspeech:u-anna',
  zunda: 'speaker:voicevox:u-zunda',
  kyoko: 'os:Kyoko',
  otoya: 'os:Otoya (Enhanced)',
  normal: 'style:aivisspeech:11',
  amaama: 'style:aivisspeech:12',
};

/** 行の、比べやすい形（見出しと案内は「見出し 名前」「案内 文」、焦点に入る行は key） */
const BRIEF = { heading: (row) => `見出し ${row.text}`, hint: (row) => `案内 ${row.text}` };
const brief = (row) => h.lookup(BRIEF, row.kind, (item) => item.key)(row);
const briefs = (rows) => rows.map(brief);

test('key の作り方: キャラクターは uuid、スタイルは ID、OS の声は名前', () => {
  assert.equal(L.speakerKey('aivisspeech', MAO), K.mao);
  assert.equal(L.styleKey('voicevox', 3), 'style:voicevox:3');
  assert.equal(L.osKey('Kyoko'), K.kyoko);
});

test('characterRows: エンジンごとの見出し（表示名の終わりの Engine を除く）の下にキャラクター、最後に OS の声。一覧がまだなければ行はない', () => {
  assert.deepEqual(L.characterRows(null, ''), []);
  const rows = L.characterRows(list(), '');
  assert.deepEqual(briefs(rows), ['見出し AivisSpeech', K.mao, K.anna, '見出し VOICEVOX', K.zunda, '見出し OS の声', K.kyoko, K.otoya]);
  assert.deepEqual(rows[0], { kind: 'heading', text: 'AivisSpeech', note: null, isLoading: false });
  assert.deepEqual(rows[1], { kind: 'speaker', key: K.mao, engine: 'aivisspeech', speaker: MAO, detail: null, previewStyleId: 11 });
  assert.deepEqual(rows[6], { kind: 'os', key: K.kyoko, voice: KYOKO, isCurrent: false });
  assert.equal(L.characterRows(list({ engines: [aivis({ displayName: 'Other Voice' })] }), '')[0].text, 'Other Voice', 'Engine で終わらない名前は、そのまま');
});

test('characterRows: 選んでいる声の行は、detail に選んでいるスタイルの名前を持ち、そのスタイルで試し聞きする。選んでいないキャラクターの detail は null。OS の声は isCurrent', () => {
  const rows = L.characterRows(list({ current: MAO_AMAAMA }), '');
  assert.deepEqual(rows[1], { kind: 'speaker', key: K.mao, engine: 'aivisspeech', speaker: MAO, detail: 'あまあま', previewStyleId: 12 });
  assert.equal(rows[2].detail, null, 'ほかのキャラクター');
  // [説明, 選んでいる声, まおの detail]
  const cases = [
    ['エンジンが違う', { ...MAO_AMAAMA, engine: 'voicevox' }, null],
    ['uuid が違う', { ...MAO_AMAAMA, speakerUuid: 'other' }, null],
    ['選んだ声に uuid がない（OS の声から書き換えた current-voice.json など）', { ...MAO_AMAAMA, speakerUuid: null }, null],
    ['スタイルが一覧にない', { ...MAO_AMAAMA, styleId: 99 }, null],
    ['OS の声', KYOKO_CURRENT, null],
  ];
  for (const [label, current, detail] of cases) assert.equal(L.characterRows(list({ current }), '')[1].detail, detail, label);
  // 名前が空のスタイル（エンジンの API の決まりでは、名前は文字列というだけで、空でもよい）を選んでいても、選んでいない声と分ける
  const blank = { uuid: 'u-blank', name: '空の名前', styles: [{ id: 5, name: '' }] };
  const blankRows = L.characterRows(list({ current: { engine: 'aivisspeech', speakerUuid: 'u-blank', styleId: 5 }, engines: [aivis({ speakers: [blank] })] }), '');
  assert.equal(blankRows[1].detail, '', '名前が空のスタイル');
  assert.deepEqual(L.voiceRowName(blankRows[1]), { name: '空の名前 ()', isCurrent: true });
  assert.equal(L.currentFocusKey(blankRows), 'speaker:aivisspeech:u-blank', '一覧が届いたら、その行に焦点を置く');
  const os = L.characterRows(list({ current: KYOKO_CURRENT }), '');
  assert.deepEqual([os[6].isCurrent, os[7].isCurrent], [true, false]);
});

test('characterRows: エンジンの状態は見出しに添え（起動の途中は印を回す）、入っていない・起動できなかったときは案内を出す', () => {
  // [状態, 声, 見出しの note, isLoading, 案内]
  const cases = [
    ['starting', [], null, true, []],
    ['ready', [], '使える声がない', false, []],
    ['no-response', [], '応答しない', false, []],
    ['not-installed', [], '入っていない', false, ['案内 /voice-reply:setup aivisspeech install で入れる']],
    ['port-in-use', [], 'ほかのアプリがポートを使っている', false, []],
    ['failed', [], '起動できなかった', false, ['案内 /voice-reply:setup status で確かめる']],
    ['unavailable', [], '今は起動できない', false, []],
    ['unknown', [], null, false, []],
  ];
  for (const [state, speakers, note, isLoading, hints] of cases) {
    const rows = L.characterRows(list({ engines: [aivis({ state, speakers })] }), '');
    assert.deepEqual(rows[0], { kind: 'heading', text: 'AivisSpeech', note, isLoading }, state);
    // 案内は見出しのすぐ下に出し、一覧のどこにも、ほかの案内を出さない
    assert.deepEqual(briefs(rows.slice(1, 1 + hints.length)), hints, `${state}: 見出しの下の案内`);
    assert.deepEqual(briefs(rows.filter((row) => row.kind === 'hint')), hints, `${state}: 一覧の中の案内の全部`);
  }
  // [OS の声の一覧の状態, note, isLoading]
  const osCases = [
    ['loading', null, true],
    ['failed', '一覧を取れなかった', false],
    ['ready', null, false],
  ];
  for (const [state, note, isLoading] of osCases) {
    const rows = L.characterRows(list({ engines: [], os: { state, voices: [] } }), '');
    assert.deepEqual(rows, [{ kind: 'heading', text: 'OS の声', note, isLoading }], `OS の声: ${state}`);
  }
});

test('characterRows: 絞り込みは、全角と半角、大文字と小文字をそろえて名前で比べ、当てはまる行のない見出しと、エンジンの案内を出さない', () => {
  const failed = list({ engines: [aivis({ state: 'failed' }), voicevox()] });
  // [検索の文字, 行]
  const cases = [
    ['ＡＮＮＡ', ['見出し AivisSpeech', K.anna]],
    ['  anna ', ['見出し AivisSpeech', K.anna]],
    ['ずんだ', ['見出し VOICEVOX', K.zunda]],
    ['otoya', ['見出し OS の声', K.otoya]],
    ['ない名前', []],
  ];
  for (const [query, rows] of cases) assert.deepEqual(briefs(L.characterRows(failed, query)), rows, query);
});

test('voiceRowName: 選んでいる声のキャラクターは「名前 (スタイル)」、OS の声は名前だけ', () => {
  const rows = L.characterRows(list({ current: MAO_AMAAMA }), '');
  assert.deepEqual(L.voiceRowName(rows[1]), { name: 'まお (あまあま)', isCurrent: true });
  assert.deepEqual(L.voiceRowName(rows[2]), { name: 'Anna', isCurrent: false });
  assert.deepEqual(L.voiceRowName(rows[7]), { name: 'Otoya (Enhanced)', isCurrent: false });
  assert.deepEqual(L.voiceRowName(L.characterRows(list({ current: KYOKO_CURRENT }), '')[6]), { name: 'Kyoko', isCurrent: true });
});

test('isLoading と spinnerFrame: 起動の途中のエンジンか、取っている途中の OS の声の一覧があれば印を回し、印の文字は 10 コマで 1 回りする', () => {
  // [説明, 一覧, 回すか]
  const cases = [
    ['一覧がまだない', null, false],
    ['そろった', list(), false],
    ['起動の途中のエンジン', list({ engines: [aivis(), voicevox({ state: 'starting' })] }), true],
    ['OS の声の一覧を取っている途中', list({ os: { state: 'loading', voices: [] } }), true],
  ];
  for (const [label, value, loading] of cases) assert.equal(L.isLoading(value), loading, label);
  assert.deepEqual([0, 1, 3, 9, 10, 23].map(L.spinnerFrame), ['⠋', '⠙', '⠸', '⠏', '⠋', '⠸']);
  assert.equal(L.SPINNER_INTERVAL_MS, 100);
});

test('findSpeaker と styleRows: スタイルの一覧の行。選んでいるスタイルに isCurrent、ターミナル以外では一番上に「‹ 戻る」', () => {
  assert.equal(L.findSpeaker(list(), stylesView()), MAO);
  // [説明, 一覧, 開いている一覧]
  const missing = [
    ['一覧がない', null, stylesView()],
    ['エンジンがない', list({ engines: [voicevox()] }), stylesView()],
    ['キャラクターが消えた', list({ engines: [aivis({ speakers: [ANNA] })] }), stylesView()],
  ];
  for (const [label, value, view] of missing) {
    assert.equal(L.findSpeaker(value, view), null, label);
    assert.deepEqual(L.styleRows(value, view, true), [{ kind: 'back', key: L.BACK_KEY }], label);
  }
  const rows = L.styleRows(list({ current: MAO_AMAAMA }), stylesView(), false);
  assert.deepEqual(rows, [
    { kind: 'style', key: K.normal, engine: 'aivisspeech', style: MAO.styles[0], isCurrent: false },
    { kind: 'style', key: K.amaama, engine: 'aivisspeech', style: MAO.styles[1], isCurrent: true },
  ]);
  assert.deepEqual(briefs(L.styleRows(list(), stylesView(), true)), [L.BACK_KEY, K.normal, K.amaama]);
  assert.deepEqual(L.styleRows(list({ current: { ...MAO_AMAAMA, engine: 'voicevox' } }), stylesView(), false).map((row) => row.isCurrent), [false, false], 'エンジンが違う');
});

test('isFocusRow、indexOfKey、currentFocusKey、firstFocusKey: 焦点に入る行と、その位置', () => {
  const rows = L.characterRows(list({ current: KYOKO_CURRENT }), '');
  assert.deepEqual(rows.map(L.isFocusRow), [false, true, true, false, true, false, true, true]);
  assert.deepEqual([L.indexOfKey(rows, K.anna), L.indexOfKey(rows, 'none'), L.indexOfKey(rows, null)], [2, -1, -1]);
  assert.equal(L.currentFocusKey(rows), K.kyoko, 'OS の声');
  assert.equal(L.currentFocusKey(L.characterRows(list({ current: MAO_AMAAMA }), '')), K.mao, 'キャラクター');
  assert.equal(L.currentFocusKey(L.characterRows(list(), '')), null, '選んでいる声が一覧にない');
  assert.equal(L.firstFocusKey(rows), K.mao, '見出しの次');
  assert.equal(L.firstFocusKey([{ kind: 'heading', text: 'OS の声', note: null, isLoading: false }]), null);
});

test('nextFocusKey: 上下の矢印の次の焦点。端では null。今の焦点が一覧にないときは、↓ で検索欄の次、↑ で一番上', () => {
  const keys = [L.SEARCH_KEY, K.mao, K.anna, K.kyoko];
  // [今の焦点, 向き, 次]
  const cases = [
    [K.mao, 'down', K.anna],
    [K.anna, 'up', K.mao],
    [L.SEARCH_KEY, 'down', K.mao],
    [K.mao, 'up', L.SEARCH_KEY],
    [K.kyoko, 'down', null],
    [L.SEARCH_KEY, 'up', null],
    [null, 'down', K.mao],
    [null, 'up', L.SEARCH_KEY],
    ['消えた行', 'down', K.mao],
    ['消えた行', 'up', L.SEARCH_KEY],
  ];
  for (const [from, direction, next] of cases) assert.equal(L.nextFocusKey(keys, from, direction), next, `${from} ${direction}`);
  assert.deepEqual([L.nextFocusKey([], null, 'down'), L.nextFocusKey([], null, 'up')], [null, null], '行がない');
  assert.equal(L.nextFocusKey([L.SEARCH_KEY], null, 'down'), null, '検索欄だけ');
  assert.equal(L.nextFocusKey([K.normal, K.amaama], null, 'down'), K.normal, 'スタイルの一覧（検索欄がない）');
});

test('takesSideKey と escapeAction: ← → は行の上では止め、検索欄では入力欄に渡す。Esc はスタイルの一覧では戻り、キャラクターの一覧では閉じる', () => {
  assert.deepEqual([K.mao, null, L.SEARCH_KEY].map(L.takesSideKey), [true, true, false]);
  assert.equal(L.escapeAction(stylesView()), 'back');
  assert.equal(L.escapeAction({ kind: 'characters' }), 'close');
});

test('pressAction: キャラクターはスタイルの一覧を開き（選んでいるスタイル、なければ最初のスタイルに焦点）、OS の声とスタイルは決め、‹ 戻る は戻る', () => {
  const current = list({ current: MAO_AMAAMA });
  const rows = L.characterRows(current, '');
  assert.deepEqual(L.pressAction(rows[1], current), { kind: 'open', view: stylesView(), focusKey: K.amaama }, '選んでいるスタイル');
  assert.deepEqual(L.pressAction(rows[1], list()), { kind: 'open', view: stylesView(), focusKey: K.normal }, '最初のスタイル');
  assert.deepEqual(L.pressAction(rows[1], null), { kind: 'open', view: stylesView(), focusKey: null }, '一覧が消えた');
  assert.deepEqual(L.pressAction(rows[6], current), { kind: 'save', voice: { engine: 'os', osVoice: 'Kyoko' } });
  const styles = L.styleRows(current, stylesView(), true);
  assert.deepEqual(L.pressAction(styles[1], current), { kind: 'save', voice: { engine: 'aivisspeech', styleId: 11 } });
  assert.deepEqual(L.pressAction(styles[0], current), { kind: 'back' });
});

test('previewRequest と shouldPreview: 声の行に焦点が移ったら試し聞きし、声のない所（検索欄、‹ 戻る、見出し）では止める。人が動かしたときだけ送る', () => {
  const rows = L.characterRows(list({ current: MAO_AMAAMA }), '');
  // [説明, 行, 命令]
  const cases = [
    ['選んでいるキャラクター', rows[1], { type: 'preview', voice: { engine: 'aivisspeech', styleId: 12 } }],
    ['ほかのキャラクター', rows[2], { type: 'preview', voice: { engine: 'aivisspeech', styleId: 21 } }],
    ['OS の声', rows[7], { type: 'preview', voice: { engine: 'os', osVoice: 'Otoya (Enhanced)' } }],
    ['スタイル', L.styleRows(list(), stylesView(), false)[0], { type: 'preview', voice: { engine: 'aivisspeech', styleId: 11 } }],
    ['‹ 戻る', { kind: 'back', key: L.BACK_KEY }, { type: 'stop' }],
    ['見出し', rows[0], { type: 'stop' }],
    ['検索欄（一覧の行でない）', undefined, { type: 'stop' }],
  ];
  for (const [label, row, request] of cases) assert.deepEqual(L.previewRequest(row), request, label);
  assert.deepEqual([L.shouldPreview('person', K.mao), L.shouldPreview('plugin', K.mao), L.shouldPreview('person', null)], [true, false, false]);
});

test('nearbyRequest: 焦点の近くの声を、すぐ下、すぐ上、2 つ下、2 つ上の順に並べる（上下 2 つまで）。見出しと ‹ 戻るは数えず、OS の声は数えるが送らない。焦点が声のない所か一覧にない key なら、一番上の声の上にあるものとする', () => {
  assert.equal(L.NEARBY_REACH, 2);
  // 声の行は、まお（11）、Anna（21）、ずんだもん（3）、Kyoko、Otoya の順（間に見出しがある）
  const rows = L.characterRows(list(), '');
  const aivisStyle = (styleId) => ({ engine: 'aivisspeech', styleId });
  const ZUNDA_VOICE = { engine: 'voicevox', styleId: 3 };
  // [説明, 焦点の key, 送る声]
  const cases = [
    ['一番上の声', K.mao, [aivisStyle(21), ZUNDA_VOICE]],
    ['見出しをはさむ', K.anna, [ZUNDA_VOICE, aivisStyle(11)]],
    ['下が OS の声', K.zunda, [aivisStyle(21), aivisStyle(11)]],
    ['一番下の声', K.otoya, [ZUNDA_VOICE]],
    ['検索欄', L.SEARCH_KEY, [aivisStyle(11), aivisStyle(21)]],
    ['焦点がない', null, [aivisStyle(11), aivisStyle(21)]],
    ['一覧にない key', 'speaker:aivisspeech:u-none', [aivisStyle(11), aivisStyle(21)]],
  ];
  for (const [label, key, voices] of cases) assert.deepEqual(L.nearbyRequest(rows, key), { type: 'nearby', voices }, label);

  const styles = L.styleRows(list(), stylesView(), true);
  assert.deepEqual(L.nearbyRequest(styles, L.BACK_KEY), { type: 'nearby', voices: [aivisStyle(11), aivisStyle(12)] }, '‹ 戻るは数えない');
  assert.deepEqual(L.nearbyRequest(styles, K.amaama), { type: 'nearby', voices: [aivisStyle(11)] }, 'スタイルの一覧');
  assert.deepEqual(L.nearbyRequest([], null), { type: 'nearby', voices: [] }, '行がない');
});

test('drawnKey、positionKey、rowKeyOf: 描く key は行の key に一覧の中の位置を付け、検索欄には付けない。描いた key から行の key に戻せる', () => {
  const rows = L.characterRows(list(), '');
  assert.equal(L.drawnKey(rows, K.anna), `${K.anna}@2`);
  assert.equal(L.drawnKey(rows, L.SEARCH_KEY), L.SEARCH_KEY);
  assert.equal(L.drawnKey(rows, 'none'), null, '一覧にない');
  assert.equal(L.positionKey(K.kyoko, 6), 'os:Kyoko@6');
  // [描いた key, 行の key]
  const cases = [
    [`${K.anna}@2`, K.anna],
    [L.SEARCH_KEY, L.SEARCH_KEY],
    ['os:a@b@7', 'os:a@b'],
  ];
  for (const [element, key] of cases) assert.equal(L.rowKeyOf(element), key, element);
});

test('focusAfterList: 人がまだ焦点を動かしていなければ、キャラクターの一覧では選んでいる声の行に置く（もうその行の同じ位置にあれば置かない）', () => {
  const before = L.characterRows(list({ engines: [] }), '');
  const after = L.characterRows(list({ current: KYOKO_CURRENT }), '');
  // [説明, 届く前の行, 覚えている焦点, 置く行]
  const cases = [
    ['開いた直後（焦点がまだない）', before, null, K.kyoko],
    ['検索欄にある', before, L.SEARCH_KEY, K.kyoko],
    ['もう Kyoko にあるが、位置が変わった', before, K.kyoko, K.kyoko],
    ['もう Kyoko の同じ位置にある', after, K.kyoko, null],
  ];
  for (const [label, previous, focused, key] of cases) assert.equal(L.focusAfterList(after, previous, INITIAL.view, focused, false), key, label);
  // 選んでいる声が一覧にまだない（エンジンの起動の途中）ときは、覚えている焦点の決まりに進む
  const noCurrent = L.characterRows(list(), '');
  assert.equal(L.focusAfterList(noCurrent, before, INITIAL.view, null, false), null, '焦点がまだない');
  assert.equal(L.focusAfterList(noCurrent, before, INITIAL.view, K.zunda, false), K.zunda, '覚えている行の位置が変わった');
});

test('focusAfterList: 人が焦点を動かしたあとは、覚えている行に置き直す。位置が変わらなければ置かない（人がスクロールした一覧を戻さない）', () => {
  const previous = L.characterRows(list({ engines: [aivis()] }), '');
  const rows = L.characterRows(list({ current: MAO_AMAAMA }), '');
  // [説明, 覚えている焦点, 置く行]
  const cases = [
    ['上に行が増えない行（まお）', K.mao, null],
    ['上に行が増えた行（Kyoko）', K.kyoko, K.kyoko],
    ['焦点がまだない', null, null],
    ['検索欄', L.SEARCH_KEY, null],
  ];
  for (const [label, focused, key] of cases) assert.equal(L.focusAfterList(rows, previous, INITIAL.view, focused, true), key, label);
});

test('focusAfterList: 覚えている行が一覧から消えたら、選んでいる声の行、なければ一番上（キャラクターの一覧は検索欄、スタイルの一覧は最初の行）', () => {
  const previous = L.characterRows(list(), '');
  const gone = list({ engines: [aivis({ speakers: [MAO] })] });
  assert.equal(L.focusAfterList(L.characterRows(gone, ''), previous, INITIAL.view, K.anna, true), L.SEARCH_KEY, '選んでいる声がない');
  const goneWithCurrent = { ...gone, current: KYOKO_CURRENT };
  assert.equal(L.focusAfterList(L.characterRows(goneWithCurrent, ''), previous, INITIAL.view, K.anna, true), K.kyoko, '選んでいる声の行');
  const view = stylesView();
  const styles = L.styleRows(list({ engines: [aivis({ speakers: [{ ...MAO, styles: [MAO.styles[1]] }] })] }), view, false);
  assert.equal(L.focusAfterList(styles, L.styleRows(list(), view, false), view, K.normal, true), K.amaama, 'スタイルの一覧の最初の行');
  assert.equal(L.focusAfterList([], L.styleRows(list(), view, false), view, K.normal, false), null, 'スタイルが 1 つもない（人がまだ動かしていなくても、スタイルの一覧は選んでいる声に移さない）');
  assert.equal(L.focusAfterList(styles, styles, view, K.amaama, false), null, 'スタイルの一覧で、焦点の行の位置が変わらない');
});

test('paneLayout と viewRows: キャラクターの一覧は検索欄と全部の行、スタイルの一覧はキャラクターの名前を見出しにする。キーの説明は焦点の行と画面で変わる', () => {
  const value = list({ current: KYOKO_CURRENT });
  const characters = L.paneLayout(INITIAL, value, true);
  assert.deepEqual(
    { ...characters, rows: briefs(characters.rows) },
    {
      title: null,
      hasSearch: true,
      lines: [],
      rows: briefs(L.characterRows(value, '')),
      keys: [L.SEARCH_KEY, K.mao, K.anna, K.zunda, K.kyoko, K.otoya],
      footer: '↑↓ で選ぶ · Enter で進む · Esc で閉じる',
    },
  );
  assert.deepEqual(L.viewRows(INITIAL, value, true), L.characterRows(value, ''));
  // [焦点の行, キーの説明]
  const footers = [
    [K.kyoko, '↑↓ で選ぶ · Enter で決める · Esc で閉じる'],
    [K.mao, '↑↓ で選ぶ · Enter で進む · Esc で閉じる'],
    [L.SEARCH_KEY, '↑↓ で選ぶ · Enter で進む · Esc で閉じる'],
  ];
  for (const [focusKey, footer] of footers) assert.equal(L.paneLayout({ ...INITIAL, focusKey }, value, true).footer, footer, focusKey);
  const view = stylesView();
  const terminal = L.paneLayout({ ...INITIAL, view }, value, true);
  assert.deepEqual([terminal.title, terminal.hasSearch, terminal.keys, terminal.footer], ['まお', false, [K.normal, K.amaama], '↑↓ で選ぶ · Enter で決める · Esc で戻る']);
  const desktop = L.paneLayout({ ...INITIAL, view }, value, false);
  assert.deepEqual([desktop.keys, desktop.footer], [[L.BACK_KEY, K.normal, K.amaama], '↑↓ で選ぶ · Enter で決める · ‹ 戻る で戻る']);
  assert.deepEqual(L.viewRows({ ...INITIAL, view }, value, false), L.styleRows(value, view, true));
  assert.equal(L.paneLayout({ ...INITIAL, phase: 'saving' }, value, true).footer, '保存しています');
});

test('paneLayout: 一覧の上の知らせ（読み込み中、係のエラー、オフ、絞り込んで何もない）', () => {
  // [説明, 状態, 一覧, 知らせ]
  const cases = [
    ['一覧がまだない', INITIAL, null, ['読み込んでいます']],
    ['一覧がまだなく、係のエラーがある', { ...INITIAL, line: '声の一覧: x' }, null, ['声の一覧: x']],
    ['オフ', INITIAL, list({ enabled: false }), ['読み上げ: オフ (声を決めるとオンになる)']],
    ['係のエラーとオフ', { ...INITIAL, line: '声: y' }, list({ enabled: false }), ['声: y', '読み上げ: オフ (声を決めるとオンになる)']],
    ['絞り込んで何もない', { ...INITIAL, query: 'ない名前' }, list(), ['見つからない']],
    ['空白だけの検索', { ...INITIAL, query: '  ' }, list({ engines: [], os: { state: 'ready', voices: [] } }), []],
    ['スタイルの一覧が空', { ...INITIAL, query: 'ない名前', view: stylesView() }, list({ engines: [] }), []],
  ];
  for (const [label, state, value, lines] of cases) assert.deepEqual(L.paneLayout(state, value, true).lines, lines, label);
});

test('displayWidth: 全角の文字と絵文字は 2 桁、結合文字・異体字セレクタ・ゼロ幅の文字・制御文字は 0 桁、幅のあいまいな記号（✓ › ‹ · ↑↓）と点字の印は 1 桁', () => {
  // [文字列, 桁数]
  const cases = [
    ['Kyoko', 5],
    ['四国めたん', 10],
    ['ずんだもん', 10],
    ['ＡＢ１', 6],
    ['ｱｲ', 2],
    ['한국', 4],
    ['\u{20000}', 2],
    ['😀', 2],
    ['が', 2],
    ['é', 1],
    ['❤️', 1],
    ['a​b', 2],
    ['\u0007', 0],
    ['✓›‹·↑↓', 6],
    ['⠋', 1],
    ['', 0],
    ['まお (あまあま)', 15],
  ];
  for (const [text, width] of cases) assert.equal(L.displayWidth(text), width, JSON.stringify(text));
});

test('rowColumns: 1 行を描く桁数。焦点に入る行は、左の端の焦点の印の 1 桁を足す', () => {
  const heading = (overrides) => ({ kind: 'heading', text: 'AivisSpeech', note: null, isLoading: false, ...overrides });
  const rows = L.characterRows(list({ current: MAO_AMAAMA }), '');
  // [説明, 行, 桁数]
  const cases = [
    ['見出し', heading({}), 11],
    ['見出しと回す印', heading({ isLoading: true }), 13],
    ['見出しと添える言葉', heading({ note: '応答しない' }), 24],
    ['見出しと回す印と添える言葉', heading({ isLoading: true, note: '応答しない' }), 26],
    ['案内', { kind: 'hint', text: '/voice-reply:setup status で確かめる' }, 39],
    ['キャラクター（印 1 + ✓ 2 + 名前 + 2 + ›）', rows[2], 1 + 2 + 4 + 2 + 1],
    ['選んでいる声のキャラクター', rows[1], 1 + 2 + 15 + 2 + 1],
    ['OS の声（右の端に印がない）', rows[6], 1 + 2 + 5],
    ['スタイル（印 1 + 名前 + 2 + ✓）', L.styleRows(list(), stylesView(), false)[1], 1 + 8 + 2 + 1],
    ['‹ 戻る', { kind: 'back', key: L.BACK_KEY }, 1 + 6],
  ];
  for (const [label, row, columns] of cases) assert.equal(L.rowColumns(row), columns, label);
});

test('contentColumns: 一番広い行の桁数。一覧がなければキーの説明の幅（41 桁）。絞り込みと一覧の切り替えでは変わらず、スタイルの一覧も合わせて測り、長い名前で広がる', () => {
  assert.equal(L.contentColumns(INITIAL, null), 41, '「↑↓ で選ぶ · Enter で決める · Esc で閉じる」');
  assert.equal(L.contentColumns(INITIAL, list()), 41);
  const longName = 'あ'.repeat(30);
  const wide = list({ engines: [aivis({ speakers: [MAO, { uuid: 'u-long', name: longName, styles: [{ id: 1, name: 'ふつう' }] }] })] });
  assert.equal(L.contentColumns(INITIAL, wide), 1 + 2 + 60 + 2 + 1, '長い名前のキャラクター');
  // [説明, 状態]
  const same = [
    ['絞り込み', { ...INITIAL, query: 'まお' }],
    ['絞り込んで何もない', { ...INITIAL, query: 'ない名前' }],
    ['スタイルの一覧', { ...INITIAL, view: stylesView() }],
    ['保存している途中', { ...INITIAL, phase: 'saving' }],
  ];
  for (const [label, state] of same) assert.equal(L.contentColumns(state, wide), 66, label);
  const longStyle = list({ engines: [aivis({ speakers: [{ ...MAO, styles: [{ id: 11, name: 'い'.repeat(28) }] }] })] });
  assert.equal(L.contentColumns(INITIAL, longStyle), 1 + 56 + 2 + 1, '開いていないスタイルの一覧の行');
  assert.equal(L.contentColumns(INITIAL, list({ engines: [aivis({ speakers: [{ ...MAO, name: 'う'.repeat(25), styles: [{ id: 11, name: 'あ' }] }] })] })), 1 + 2 + 50 + 2 + 1);
  const current = list({ current: { ...MAO_AMAAMA, styleId: 13 }, engines: [aivis({ speakers: [{ ...MAO, styles: [{ id: 13, name: 'え'.repeat(20) }] }] })] });
  assert.equal(L.contentColumns(INITIAL, current), 1 + 2 + (4 + 2 + 40 + 1) + 2 + 1, '選んでいる声のキャラクター（名前 (スタイル)）');
  assert.equal(L.contentColumns({ ...INITIAL, line: L.HELPER_STOPPED_LINE }, list()), 51, '上の知らせ');
  assert.equal(L.contentColumns(INITIAL, list({ engines: [aivis({ state: 'not-installed', speakers: [] })] })), 1 * 3 + 47, 'エンジンの案内');
});

test('splitLines: 標準出力の切れ端を行に分け、改行の来ていない残りを返す。空白だけの行は読まない', () => {
  // [前の残り, 切れ端, 行, 残り]
  const cases = [
    ['', '{"a":1}\n{"b"', ['{"a":1}'], '{"b"'],
    ['{"b"', ':2}\n\n  \n', ['{"b":2}'], ''],
    ['', 'no newline', [], 'no newline'],
    ['{"c"', ':3}', [], '{"c":3}'],
    ['{"d":4}', '\n', ['{"d":4}'], ''],
    ['', '\n', [], ''],
    ['', '', [], ''],
  ];
  for (const [rest, text, lines, left] of cases) assert.deepEqual(L.splitLines(rest, text), { lines, rest: left }, JSON.stringify([rest, text]));
});

test('parseAnswer と toList: 知っている答えだけを読み、読めない行と知らない答えは null。list の答えから一覧を取り出す', () => {
  const answers = [
    { type: 'list', ...list() },
    { type: 'preview', voice: { engine: 'os', osVoice: 'Kyoko' }, result: 'finished' },
    { type: 'save', voice: KYOKO_CURRENT, notice: null, prompt: null },
    { type: 'done' },
    { type: 'error', request: null, message: 'x' },
  ];
  for (const answer of answers) assert.deepEqual(L.parseAnswer(JSON.stringify(answer)), answer, answer.type);
  for (const line of ['{', '5', 'null', '"text"', '{}', '[]', '{"type":"restart"}']) assert.equal(L.parseAnswer(line), null, line);
  assert.deepEqual(L.toList({ type: 'list', ...list(), extra: 1 }), list());
});

test('savedNotices: 決めた声を会話に出す行（「声: 名前」）と、読み上げをオンにしたときの知らせ', () => {
  // [説明, save の答え, 行]
  const cases = [
    ['エンジンの声', { voice: MAO_AMAAMA, notice: null }, ['声: まお (あまあま)']],
    ['オンにした', { voice: KYOKO_CURRENT, notice: '読み上げ: オフ → オン' }, ['声: Kyoko', '読み上げ: オフ → オン']],
    ['名前のない声', { voice: { engine: 'aivisspeech', speakerName: null, styleName: null }, notice: '' }, ['声:  ()']],
    ['名前のない OS の声', { voice: { engine: 'os', osVoice: null }, notice: null }, ['声: ']],
  ];
  for (const [label, answer, lines] of cases) assert.deepEqual(L.savedNotices({ type: 'save', ...answer }), lines, label);
});

test('errorLine、notPlacedLine、helperFailedLine、HELPER_STOPPED_LINE: 画面に出す 1 行', () => {
  // [request, 行]
  const cases = [
    ['save', '声: 書けなかった (x)'],
    [null, '声の一覧: 書けなかった (x)'],
    ['preview', '声の一覧: 書けなかった (x)'],
  ];
  for (const [request, line] of cases) assert.equal(L.errorLine({ type: 'error', request, message: '書けなかった (x)' }), line, String(request));
  assert.equal(L.notPlacedLine('no-surface: no page is attached'), '声を選ぶ画面: 画面のない実行では開けない (claude -p など)');
  assert.equal(L.notPlacedLine('waits below 144 columns'), '声を選ぶ画面: 今つないでいる画面では開けない (ペインを出さない画面)');
  assert.equal(L.helperFailedLine('spawn node ENOENT'), '声の一覧: 出す処理を起動できなかった (spawn node ENOENT)');
  assert.equal(L.HELPER_STOPPED_LINE, '声の一覧: 出す処理が止まった (画面を閉じて開き直す)');
});

test('isPaneSupported と TOO_OLD_LINE: 動いている Claude Code が v2.1.337 以上なら開ける。リリースの版（base）、なければ version の頭の 3 つの数で比べる', () => {
  // [base, version, 開けるか]
  const cases = [
    ['2.1.337', '2.1.337', true],
    ['2.1.336', '2.1.336', false],
    ['2.1.333', '2.1.333', false],
    ['2.1.340', '2.1.340', true],
    ['2.1.1000', '2.1.1000', true],
    ['2.2.0', '2.2.0', true],
    ['3.0.0', '3.0.0', true],
    ['2.0.999', '2.0.999', false],
    ['2.1.337-dev', '2.1.337-dev.20261210.t101500.sha1a2b3c4', true],
    ['2.1.336-dev', '2.1.336-dev.20261210.t101500.sha1a2b3c4', false],
    [undefined, '2.1.336-rc.1', false],
    [undefined, '2.1.338-rc.1', true],
    [undefined, 'local-build', true],
  ];
  for (const [base, version, supported] of cases) {
    const answer = Object.fromEntries(Object.entries({ version, base }).filter(([, value]) => value !== undefined));
    assert.equal(L.isPaneSupported(answer), supported, JSON.stringify(answer));
  }
  assert.equal(L.PANE_MIN_VERSION, '2.1.337');
  assert.equal(L.TOO_OLD_LINE, '声を選ぶ画面: Claude Code v2.1.337 以上が要る (claude update で新しくする、新しくしても開けないときは組織の設定で mod が止められている)');
});

test('画面に描く文字と印', () => {
  assert.deepEqual(
    [L.PANE_TITLE, L.SEARCH_KEY, L.BACK_KEY, L.SEARCH_PLACEHOLDER, L.SEARCH_SUBMIT_LABEL, L.BACK_LABEL, L.CHECK, L.NO_CHECK, L.MORE, L.HINT_INDENT],
    ['声を選ぶ', 'search', 'back', '名前で絞り込む', '絞り込む', '‹ 戻る', '✓', '  ', '›', '   '],
  );
});
