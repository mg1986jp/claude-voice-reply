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
  hub: null,
  ...overrides,
});

/** 選んでいる声: まお／あまあま、Kyoko */
const MAO_AMAAMA = { engine: 'aivisspeech', speakerUuid: 'u-mao', styleId: 12, speakerName: 'まお', styleName: 'あまあま' };
const KYOKO_CURRENT = { engine: 'os', osVoice: 'Kyoko' };

const INITIAL = { view: { kind: 'characters' }, query: '', styleQuery: '', focusKey: null, phase: 'open', line: null };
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
const BRIEF = {
  heading: (row) => `見出し ${row.text}`,
  hint: (row) => `案内 ${row.text}`,
  // 文の行は「文 （文字）」、黄色で目立たせる文は「強調 （文字）」、空の行は「文」
  text: (row) => [h.lookup({ true: '強調' }, String(row.emphasis), '文'), row.spans.map((span) => span.text).join('')].join(' ').trimEnd(),
};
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

test('paneLayout と viewRows: キャラクターの一覧は名前の検索欄と全部の行、スタイルの一覧はキャラクターの名前を見出しにし、スタイルの検索欄を出す。キーの説明は焦点の行と画面で変わる', () => {
  const value = list({ current: KYOKO_CURRENT });
  const characters = L.paneLayout(INITIAL, value, true);
  assert.deepEqual(
    { ...characters, rows: briefs(characters.rows) },
    {
      title: null,
      search: { placeholder: '名前で絞り込む', value: '' },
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
  assert.deepEqual(
    [terminal.title, terminal.search, terminal.keys, terminal.footer],
    ['まお', { placeholder: 'スタイルで絞り込む', value: '' }, [L.SEARCH_KEY, K.normal, K.amaama], '↑↓ で選ぶ · Enter で決める · Esc で戻る'],
  );
  assert.equal(L.paneLayout({ ...INITIAL, view, focusKey: L.SEARCH_KEY }, value, true).footer, '↑↓ で選ぶ · Enter で進む · Esc で戻る', 'スタイルの検索欄で Enter');
  const desktop = L.paneLayout({ ...INITIAL, view }, value, false);
  assert.deepEqual([desktop.keys, desktop.footer], [[L.SEARCH_KEY, L.BACK_KEY, K.normal, K.amaama], '↑↓ で選ぶ · Enter で決める · ‹ 戻る で戻る']);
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
    ['スタイルの一覧が空（スタイルの検索欄は空）', { ...INITIAL, query: 'ない名前', view: stylesView() }, list({ engines: [] }), []],
    ['スタイルで絞り込んで何もない（‹ 戻る は数えない）', { ...INITIAL, styleQuery: 'ない', view: stylesView() }, list(), ['見つからない']],
    ['スタイルで絞り込んで当たる', { ...INITIAL, styleQuery: 'あま', view: stylesView() }, list(), []],
  ];
  for (const [label, state, value, lines] of cases) assert.deepEqual(L.paneLayout(state, value, true).lines, lines, label);
  assert.deepEqual(L.paneLayout({ ...INITIAL, styleQuery: 'ない', view: stylesView() }, list(), false).lines, ['見つからない'], '‹ 戻る だけが残る画面');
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
  const { hub, ...older } = list();
  assert.deepEqual(L.toList({ type: 'list', ...older }), { ...older, hub }, 'hub のない答え（前の版の係）は、hub を null にする');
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

/** AivisHub の声（係の hub/models.js の hubVoices() の形） */
const hubVoice = (uuid, name, overrides = {}) => ({
  uuid,
  name,
  pageUrl: `https://hub.aivis-project.com/aivm-models/${uuid}`,
  size: 251_400_000,
  version: '1.0.0',
  licenseType: 'ACML 1.0',
  licenseText: null,
  nonCommercial: false,
  points: [],
  unknownCustom: false,
  styles: [{ id: 0, name: 'ノーマル', hasSample: true }],
  ...overrides,
});
const KOHAKU = hubVoice('h-kohaku', 'コハク', {
  styles: [
    { id: 0, name: 'ノーマル', hasSample: true },
    { id: 1, name: 'ひそひそ', hasSample: false },
    { id: 2, name: 'テンション高め', hasSample: true },
  ],
});
/** 営利目的では使えない、試し聞きの音声のない声 */
const NC = hubVoice('h-nc', '営利なし', { licenseType: 'ACML-NC 1.0', nonCommercial: true, styles: [{ id: 0, name: 'ノーマル', hasSample: false }] });
/** 要点を表に書いた Custom の声 */
const CUSTOM = hubVoice('h-custom', 'カスタム', { licenseType: 'Custom', licenseText: '# 見出し\n本文', points: ['クレジットを書く', '配り直すことは禁止'] });
/** 表にない Custom の声 */
const UNKNOWN = hubVoice('h-unknown', '表にない', { licenseType: 'Custom', licenseText: '全文', unknownCustom: true });
const hub = (overrides = {}) => ({ engine: 'aivisspeech', state: 'ready', line: null, voices: [KOHAKU, NC, CUSTOM, UNKNOWN], ...overrides });
const withHub = (overrides = {}) => list({ hub: hub(overrides) });
const hubView = (voice = KOHAKU) => ({ kind: 'hub', rowKey: L.hubKey(voice.uuid), uuid: voice.uuid, name: voice.name });
const licenseView = (voice = CUSTOM, styleId = 0) => ({
  kind: 'hubLicense',
  rowKey: L.hubKey(voice.uuid),
  uuid: voice.uuid,
  name: voice.name,
  styleKey: L.hubStyleKey(voice.uuid, styleId),
  styleName: voice.styles[styleId].name,
});
const hubRow = (voice) => L.characterRows(list({ hub: hub({ voices: [voice] }) }), '').find((row) => row.kind === 'hub');
const HK = {
  kohaku: 'hub:h-kohaku',
  nc: 'hub:h-nc',
  custom: 'hub:h-custom',
  unknown: 'hub:h-unknown',
  kohaku0: 'hubstyle:h-kohaku:0',
  kohaku1: 'hubstyle:h-kohaku:1',
  kohaku2: 'hubstyle:h-kohaku:2',
};

test('paneMode、helperModeArgs、hubKey、hubStyleKey: fullvoice のコマンドなら fullvoice の形で、係に fullvoice を渡す。AivisHub の声の key はモデルの UUID、スタイルの key はその番号', () => {
  assert.deepEqual([L.paneMode(L.FULLVOICE_COMMAND), L.paneMode('voice-reply:voice')], ['fullvoice', 'voice']);
  assert.deepEqual([L.helperModeArgs('fullvoice'), L.helperModeArgs('voice')], [['fullvoice'], []]);
  assert.deepEqual([L.hubKey('h-kohaku'), L.hubStyleKey('h-kohaku', 2)], [HK.kohaku, HK.kohaku2]);
});

test('characterRows: fullvoice の形では、AivisHub の声を、声を入れるエンジンの欄の入っている声の下に、見出し「AivisHub の声 (DL された回数の多い順)」を付けて並べる。voice の形（hub が null）では出ない', () => {
  const rows = L.characterRows(withHub(), '');
  assert.deepEqual(briefs(rows), ['見出し AivisSpeech', K.mao, K.anna, '見出し AivisHub の声', HK.kohaku, HK.nc, HK.custom, HK.unknown, '見出し VOICEVOX', K.zunda, '見出し OS の声', K.kyoko, K.otoya]);
  const heading = rows[3];
  assert.deepEqual(heading, { kind: 'heading', text: 'AivisHub の声', note: 'DL された回数の多い順', isLoading: false });
  assert.equal(`${heading.text} (${heading.note})`, 'AivisHub の声 (DL された回数の多い順)', '画面に描く見出し');
  assert.deepEqual(rows[4], { kind: 'hub', key: HK.kohaku, voice: KOHAKU, previewStyle: 0 }, '試し聞きは、音声のある最初のスタイル');
  assert.equal(rows[5].previewStyle, null, '音声のあるスタイルがなければ null');
  assert.equal(hubRow(hubVoice('h-x', '二番目', { styles: [{ id: 0, name: 'a', hasSample: false }, { id: 1, name: 'b', hasSample: true }] })).previewStyle, 1);
  assert.deepEqual(briefs(L.characterRows(list(), '')), ['見出し AivisSpeech', K.mao, K.anna, '見出し VOICEVOX', K.zunda, '見出し OS の声', K.kyoko, K.otoya], 'hub が null');
  const { hub: _none, ...older } = list();
  assert.deepEqual(L.characterRows(older, ''), L.characterRows(list(), ''), 'hub のない一覧（前の版の係）も、hub が null と同じ');
  assert.deepEqual(briefs(L.characterRows(withHub({ engine: 'voicevox', voices: [KOHAKU] }), '')).slice(3, 7), ['見出し VOICEVOX', K.zunda, '見出し AivisHub の声', HK.kohaku], 'hub の engine の欄に並べる');
});

test('characterRows と isLoading: AivisHub の見出しには、一覧の状態の言葉を添え、取っている途中は印を回す。取れない、エンジンが動いていないときは、声の行がない', () => {
  // [state, 添える言葉, 印を回すか]
  const cases = [
    ['ready', 'DL された回数の多い順', false],
    ['loading', null, true],
    ['failed', '一覧を取れなかった', false],
    ['unavailable', 'エンジンが動いていないので出せない', false],
    ['知らない状態', null, false],
  ];
  for (const [state, note, isLoading] of cases) {
    const value = withHub({ state, voices: [] });
    const heading = L.characterRows(value, '').find((row) => row.text === L.HUB_HEADING);
    assert.deepEqual([heading.note, heading.isLoading, L.isLoading(value)], [note, isLoading, isLoading], state);
  }
  const { hub: _none, ...older } = list();
  assert.equal(L.isLoading(older), false, 'hub のない一覧');
});

test('絞り込みの比べ方: ひらがなとカタカナ、全角と半角、大文字と小文字をそろえ、名前の途中にあっても当てる。漢字は読みで当てない。キャラクターの名前、AivisHub の声、スタイルで同じ', () => {
  const UKON = { uuid: 'u-ukon', name: '右近', styles: [{ id: 31, name: 'ノーマル' }] };
  const COFFEE = { uuid: 'u-coffee', name: 'コーヒー', styles: [{ id: 41, name: 'ヴォイス' }] };
  const value = list({ engines: [aivis({ speakers: [MAO, ANNA, UKON, COFFEE] }), voicevox()], hub: hub() });
  // [検索の文字, キャラクターの一覧の行]
  const cases = [
    ['マオ', ['見出し AivisSpeech', K.mao]],
    ['ﾏｵ', ['見出し AivisSpeech', K.mao]],
    ['こはく', ['見出し AivisSpeech', '見出し AivisHub の声', HK.kohaku]],
    ['ハク', ['見出し AivisSpeech', '見出し AivisHub の声', HK.kohaku]],
    ['ｺﾊｸ', ['見出し AivisSpeech', '見出し AivisHub の声', HK.kohaku]],
    ['こーひー', ['見出し AivisSpeech', 'speaker:aivisspeech:u-coffee']],
    ['nN', ['見出し AivisSpeech', K.anna]],
    ['右', ['見出し AivisSpeech', 'speaker:aivisspeech:u-ukon']],
    ['うこん', []],
    ['みぎ', []],
  ];
  for (const [query, rows] of cases) assert.deepEqual(briefs(L.characterRows(value, query)), rows, query);
  assert.deepEqual(briefs(L.styleRows(value, stylesView(), false, 'アマ')), [K.amaama], 'スタイル: カタカナで打っても、ひらがなのスタイルに当たる');
  assert.deepEqual(briefs(L.styleRows(value, stylesView(COFFEE), false, 'ゔぉ')), ['style:aivisspeech:41'], 'ヴ もひらがなにそろえる');
  assert.deepEqual(briefs(L.hubViewRows(value, hubView(), false, 'ﾃﾝｼｮﾝ')).slice(0, 2), [HK.kohaku2, '文'], 'AivisHub の声のスタイル');
});

test('hubViewRows: AivisHub の声のスタイルの一覧は、スタイル、空の行、大きさと版、ライセンス、営利目的では使えないか条件ありの 1 行、要点、表にない Custom の 1 行の順。withBack なら一番上に ‹ 戻る', () => {
  const value = withHub();
  const rows = L.hubViewRows(value, hubView(), false);
  assert.deepEqual(briefs(rows), [HK.kohaku0, HK.kohaku1, HK.kohaku2, '文', '文 大きさ: 約 251 MB (版 1.0.0)', '文 ライセンス: ACML 1.0']);
  assert.deepEqual(rows[1], { kind: 'hubStyle', key: HK.kohaku1, view: hubView(), style: KOHAKU.styles[1] });
  assert.deepEqual(rows[3], { kind: 'text', spans: [], emphasis: false }, '空の行');
  // [声, スタイルの下の行]
  const cases = [
    [NC, ['文 ライセンス: ACML-NC 1.0', '強調 営利目的では使えない']],
    [CUSTOM, ['文 ライセンス: Custom', '文 条件あり (下の要点を守る)', '文 ・クレジットを書く', '文 ・配り直すことは禁止']],
    [UNKNOWN, ['文 ライセンス: Custom', '強調 使う条件が声ごとに違う (スタイルで Enter を押して、全文を読む)']],
    [hubVoice('h-kuroike', '営利なしで要点あり', { licenseType: 'Custom', nonCommercial: true, points: ['要点'] }), ['文 ライセンス: Custom', '強調 営利目的では使えない', '文 ・要点']],
  ];
  for (const [voice, lines] of cases) {
    const below = briefs(L.hubViewRows(list({ hub: hub({ voices: [voice] }) }), hubView(voice), false)).slice(voice.styles.length);
    assert.deepEqual(below, ['文', '文 大きさ: 約 251 MB (版 1.0.0)', ...lines], voice.name);
  }
  assert.deepEqual(briefs(L.hubViewRows(value, hubView(), true)).slice(0, 2), [L.BACK_KEY, HK.kohaku0], 'withBack');
  assert.deepEqual(briefs(L.hubViewRows(value, hubView(), false, 'ない')).slice(0, 1), ['文'], '当てはまるスタイルがなくても、声の情報は出す');
  // [説明, 一覧, 戻る行の有無, 行]
  const gone = [
    ['声が一覧から消えた', value, true, [L.BACK_KEY]],
    ['声が一覧から消えた（ターミナル）', value, false, []],
    ['一覧がまだない', null, true, [L.BACK_KEY]],
    ['hub がない', list(), false, []],
  ];
  for (const [label, from, withBack, expected] of gone) assert.deepEqual(briefs(L.hubViewRows(from, hubView(hubVoice('h-gone', '消えた')), withBack)), expected, label);
  assert.equal(L.findHubVoice(value, licenseView()), CUSTOM);
  assert.deepEqual([L.formatMb(251_400_000), L.formatMb(500_000), L.formatMb(0)], ['約 251 MB', '約 1 MB', '約 0 MB'], '10 の 6 乗バイトを 1 MB とし、四捨五入');
});

test('hubRowMarks と hasConditions: AivisHub の声の行の右の印（試し聞きなし、営利目的では使えない、条件あり）。条件ありは、営利目的では使えない声でない、要点のある Custom の声だけ', () => {
  // [声, 印]
  const cases = [
    [KOHAKU, []],
    [NC, [{ text: '試し聞きなし', tone: 'muted' }, { text: '営利目的では使えない', tone: 'warning' }]],
    [CUSTOM, [{ text: '条件あり', tone: 'muted' }]],
    [UNKNOWN, []],
    [hubVoice('h-kuroike', '営利なしで要点あり', { licenseType: 'Custom', nonCommercial: true, points: ['要点'] }), [{ text: '営利目的では使えない', tone: 'warning' }]],
    [hubVoice('h-acml', '要点のある ACML', { points: ['要点'] }), []],
  ];
  for (const [voice, marks] of cases) assert.deepEqual(L.hubRowMarks(hubRow(voice)), marks, voice.name);
  assert.deepEqual([L.hasConditions(CUSTOM), L.hasConditions(CUSTOM, false)], [true, false], '切り替え（SHOW_CONDITIONS）で出さない');
});

test('hubLicenseRows と licenseKeyAction: ライセンスの画面は、全文を読める行に直して並べる（全文のないライセンスは、種類と、AivisHub のページで読めることと、その URL）。↑↓ と PageUp、PageDown で一覧をスクロールする', () => {
  const value = withHub();
  assert.deepEqual(L.hubLicenseRows(value, licenseView(), false), [
    { kind: 'text', spans: [{ text: '見出し', bold: true }], emphasis: false },
    { kind: 'text', spans: [{ text: '本文', bold: false }], emphasis: false },
  ]);
  assert.deepEqual(briefs(L.hubLicenseRows(value, licenseView(KOHAKU), true)), [
    L.BACK_KEY,
    '文 ライセンス: ACML 1.0',
    '文 全文は、AivisHub のこのモデルのページで読める',
    '文 https://hub.aivis-project.com/aivm-models/h-kohaku',
  ]);
  assert.deepEqual(briefs(L.hubLicenseRows(value, licenseView(CUSTOM), true)).slice(0, 1), [L.BACK_KEY]);
  const goneView = { ...licenseView(), uuid: 'h-gone' };
  assert.deepEqual([L.hubLicenseRows(value, goneView, true), L.hubLicenseRows(value, goneView, false)], [[{ kind: 'back', key: L.BACK_KEY }], []], '声が一覧から消えた');
  // [画面, キー, 動き]
  const cases = [
    [licenseView(), 'up', 'pane:scrollUp'],
    [licenseView(), 'down', 'pane:scrollDown'],
    [licenseView(), 'pageup', 'pane:pageUp'],
    [licenseView(), 'pagedown', 'pane:pageDown'],
    [licenseView(), 'return', null],
    [hubView(), 'up', null],
    [{ kind: 'characters' }, 'pagedown', null],
  ];
  for (const [view, key, action] of cases) assert.equal(L.licenseKeyAction(view, key), action, `${view.kind} ${key}`);
});

/** 直した行の、比べやすい形（太字の所を <b>…</b> で囲む） */
const marked = (lines) => lines.map((line) => line.spans.map((span) => h.lookup({ true: `<b>${span.text}</b>` }, String(span.bold), span.text)).join(''));

test('licenseLines と lineText: ライセンスの全文の Markdown の記号を、読める形に直す（見出しは太字にして前に空の行、箇条書きは「・」、引用は字下げ、区切り線は消す、リンクは「文字 (URL)」）。空の行は続けず、頭と終わりの空の行は消す', () => {
  const text = [
    '﻿# タイトル #',
    '前の行',
    '## 見出し2',
    '',
    '# **太字**の見出し',
    '#',
    '本文の**太字**と__太字__、前**後',
    '* 項目1',
    '- 項目2',
    '+ 項目3',
    '  - 入れ子',
    '> 引用',
    '> > 二重',
    '---',
    '***',
    '_ _ _',
    '[文字](https://a.example)、[https://b.example](https://b.example)、[](https://c.example)、![画像](https://d.example/x.png "題")',
    '<https://e.example> `code` *斜体* ~~消し~~ **a *b* c**',
    '\\*\\*エスケープ\\*\\*',
    '​見えない文字',
    '>',
    '-',
    '**',
    '',
    '',
    '末尾\r',
    '',
  ].join('\n');
  assert.deepEqual(marked(L.licenseLines(text)), [
    '<b>タイトル</b>',
    '前の行',
    '',
    '<b>見出し2</b>',
    '',
    '<b>太字</b><b>の見出し</b>',
    '本文の<b>太字</b>と<b>太字</b>、前後',
    '・項目1',
    '・項目2',
    '・項目3',
    '  ・入れ子',
    '  引用',
    '    二重',
    '文字 (https://a.example)、https://b.example、https://c.example、画像 (https://d.example/x.png)',
    'https://e.example code 斜体 消し <b>a b c</b>',
    '<b>エスケープ</b>',
    '見えない文字',
    '',
    '末尾',
  ]);
  assert.deepEqual(marked(L.licenseLines('\n\n本文\n\n')), ['本文'], '頭と終わりの空の行は消す');
  assert.deepEqual(marked(L.licenseLines('a\n\n# 見出し')), ['a', '', '<b>見出し</b>'], '前が空の行なら、空の行を足さない');
  assert.deepEqual(L.licenseLines(''), []);
  assert.equal(L.lineText({ spans: [{ text: '太字', bold: true }, { text: 'ふつう', bold: false }] }), '太字ふつう');
});

test('licenseLines: URL（<URL>、リンクの URL、そのまま書いた URL）とコードの中の文字は、太字などの記号として読まない（全文の言葉を変えない）', () => {
  // [説明, 全文の 1 行, 直した行]
  const cases = [
    ['<URL> の中の __', '<https://example.com/a__b>', 'https://example.com/a__b'],
    ['コードの中の __ と **', '`a__b` と `**c**`', 'a__b と **c**'],
    ['リンクの URL の中の __（文字は飾りを読む）', '[**リンク**](https://example.com/c__d)', '<b>リンク</b> (https://example.com/c__d)'],
    ['文字が URL と同じリンク', '[https://example.com/c__d](https://example.com/c__d)', 'https://example.com/c__d'],
    ['山かっこ付きのリンク先', '[参照](<https://example.com/a>)', '参照 (https://example.com/a)'],
    ['文字とリンク先が同じ山かっこ付きの URL', '[<https://example.com/a>](<https://example.com/a>)', 'https://example.com/a'],
    ['コードを含む <URL>', '<https://example.com/`a__b`>', 'https://example.com/a__b'],
    ['コードを含む、山かっこ付きのリンク先', '[参照](<https://example.com/`a__b`>)', '参照 (https://example.com/a__b)'],
    ['そのまま書いた URL の中の __ と ~~ と *', 'https://example.com/e__f~~g~~h*i*j を見る', 'https://example.com/e__f~~g~~h*i*j を見る'],
    ['太字の URL（終わりの ** は URL に含めない）', '**https://example.com/x__y**', '<b>https://example.com/x__y</b>'],
    ['かっこと句読点は URL に含めない', '(https://example.com/g__h)。__太字__', '(https://example.com/g__h)。<b>太字</b>'],
    ['コードの中のリンクは、リンクとして読まない', '`[x](https://example.com/a__b)`', '[x](https://example.com/a__b)'],
    ['見出しの中の URL', '# 見出し https://example.com/a__b', '<b>見出し https://example.com/a__b</b>'],
    ['URL の外の飾りは、今までどおり読む', 'https://example.com/a と __太字__ と ~~消し~~', 'https://example.com/a と <b>太字</b> と 消し'],
    ['行に印の文字（私用領域の文字）があっても、取り違えない', '\ue0000\ue000 `a__b` \ue000\ue0001\ue000\ue000', '\ue0000\ue000 a__b \ue000\ue0001\ue000\ue000'],
  ];
  for (const [label, line, expected] of cases) assert.deepEqual(marked(L.licenseLines(line)), [expected], label);
});

/** 折り返した行の文字（太字かどうかを除く） */
const wrapped = (text, columns) => L.wrapSpans([{ text, bold: false }], columns).map((line) => line.map((span) => span.text).join(''));

test('wrapSpans: 文を columns 桁ごとに折り返す。句読点と閉じかっこは行の頭に置かず、開きかっこは行の終わりに置かない（前の字と一緒に次の行へ送る）。英数字の続きは分けない', () => {
  // [説明, 文, 桁数, 行]
  const cases = [
    ['かなは、どの字の間でも折り返す', 'あいうえお', 4, ['あい', 'うえ', 'お']],
    ['句読点は行の頭に置かない', 'あいう。', 6, ['あい', 'う。']],
    ['句読点が続いても、前の字と一緒に送る', 'あいう。。', 4, ['あい', 'う', '。。']],
    ['開きかっこは行の終わりに置かない', 'あい「う」', 6, ['あい', '「う」']],
    ['開きかっこと次の字の間の空白も一緒に送る', 'xx ( yy', 5, ['xx', '( yy']],
    ['送ると次の行に入らないときは送らない', 'xあ。', 3, ['xあ', '。']],
    ['送ると今の行に字がなくなるときは送らない', 'あい。', 2, ['あ', 'い', '。']],
    ['英数字の続きは分けずに次の行へ（空白の所で折り返し、その空白は捨てる）', 'abc defgh ij', 6, ['abc', 'defgh', 'ij']],
    ['入らない空白の次の字で折り返し、その空白は捨てる', 'あいう えお', 6, ['あいう', 'えお']],
    ['1 行目の頭の空白は字下げなので残す', '  あいう', 6, ['  あい', 'う']],
    ['1 行に入らない英数字の続きは、1 文字ずつに分ける', 'https://example.com/abc', 10, ['https://ex', 'ample.com/', 'abc']],
    ['頭の空白だけで 1 行を超えたら、空白は捨てる', '      あ', 4, ['あ']],
  ];
  for (const [label, text, columns, lines] of cases) assert.deepEqual(wrapped(text, columns), lines, label);
  assert.deepEqual(
    L.wrapSpans([{ text: '太字', bold: true }, { text: 'と', bold: true }, { text: 'ふつう', bold: false }], 20),
    [[{ text: '太字と', bold: true }, { text: 'ふつう', bold: false }]],
    '太字かどうかの同じ続きは、ひと続きにまとめる',
  );
  assert.deepEqual([L.wrapSpans([], 10), L.wrapSpans([{ text: '   ', bold: false }], 10)], [[[]], [[]]], '空の文と空白だけの文は、空の 1 行');
});

test('pressAction: AivisHub の声はスタイルの一覧を開き（焦点は音声のある最初のスタイル、なければ最初のスタイル）、そのスタイルはライセンスの画面を開く（焦点は置かない）', () => {
  const value = withHub();
  const rows = L.characterRows(value, '');
  const row = (key) => rows.find((item) => item.key === key);
  assert.deepEqual(L.pressAction(row(HK.kohaku), value), { kind: 'open', view: hubView(), focusKey: HK.kohaku0 });
  assert.deepEqual(L.pressAction(row(HK.nc), value), { kind: 'open', view: hubView(NC), focusKey: 'hubstyle:h-nc:0' }, '音声のあるスタイルがない');
  const second = hubVoice('h-second', '二番目', { styles: [{ id: 0, name: 'a', hasSample: false }, { id: 1, name: 'b', hasSample: true }] });
  const secondList = list({ hub: hub({ voices: [second] }) });
  assert.equal(L.pressAction(hubRow(second), secondList).focusKey, 'hubstyle:h-second:1');
  assert.equal(L.pressAction(row(HK.kohaku), list()).focusKey, null, '声が一覧から消えていれば、焦点を置かない');
  const style = L.hubViewRows(value, hubView(), false)[2];
  assert.deepEqual(L.pressAction(style, value), { kind: 'open', view: licenseView(KOHAKU, 2), focusKey: null });
});

test('previewRequest と nearbyRequest: AivisHub の声と、そのスタイルは、試し聞きの音声があれば鳴らし、なければ止める。近くの声としては数えるが、裏の用意には送らない', () => {
  const value = withHub();
  const rows = L.characterRows(value, '');
  const row = (key) => rows.find((item) => item.key === key);
  const styles = L.hubViewRows(value, hubView(), false);
  // [説明, 行, 命令]
  const cases = [
    ['声', row(HK.kohaku), { type: 'preview', voice: { engine: 'hub', model: 'h-kohaku', style: 0 } }],
    ['音声のない声', row(HK.nc), { type: 'stop' }],
    ['スタイル', styles[2], { type: 'preview', voice: { engine: 'hub', model: 'h-kohaku', style: 2 } }],
    ['音声のないスタイル', styles[1], { type: 'stop' }],
    ['空の行', styles[3], { type: 'stop' }],
    ['文の行', styles[4], { type: 'stop' }],
  ];
  for (const [label, target, request] of cases) assert.deepEqual(L.previewRequest(target), request, label);
  assert.deepEqual(L.nearbyRequest(rows, K.anna), { type: 'nearby', voices: [{ engine: 'aivisspeech', styleId: 11 }] }, 'すぐ下と 2 つ下の AivisHub の声は送らない（音声のない声は数えない）');
});

test('searchOf、withSearch、enterView: 検索欄はキャラクターの一覧では名前、スタイルの一覧と AivisHub の声のスタイルの一覧ではスタイルで絞り込む。ライセンスの画面にはない。キャラクターの一覧から開くときは、スタイルの絞り込みを空にする', () => {
  const state = { ...INITIAL, query: 'ま', styleQuery: 'あま' };
  // [画面, 検索欄]
  const cases = [
    [{ kind: 'characters' }, { placeholder: '名前で絞り込む', value: 'ま' }],
    [stylesView(), { placeholder: 'スタイルで絞り込む', value: 'あま' }],
    [hubView(), { placeholder: 'スタイルで絞り込む', value: 'あま' }],
    [licenseView(), null],
  ];
  for (const [view, search] of cases) assert.deepEqual(L.searchOf({ ...state, view }), search, view.kind);
  assert.deepEqual([L.withSearch(state, 'x').query, L.withSearch(state, 'x').styleQuery], ['x', 'あま'], 'キャラクターの一覧');
  assert.deepEqual([L.withSearch({ ...state, view: hubView() }, 'x').query, L.withSearch({ ...state, view: hubView() }, 'x').styleQuery], ['ま', 'x'], 'スタイルの一覧');
  assert.deepEqual(L.enterView(state, hubView(), HK.kohaku0), { ...state, view: hubView(), focusKey: HK.kohaku0, styleQuery: '' }, 'キャラクターの一覧から開く');
  assert.equal(L.enterView({ ...state, view: hubView() }, licenseView(), null).styleQuery, 'あま', 'スタイルの一覧からライセンスの画面へは残す');
  assert.equal(L.enterView({ ...state, view: licenseView() }, hubView(), HK.kohaku0).styleQuery, 'あま', 'ライセンスの画面から戻るときも残す');
});

test('searchEdit と TYPED_KEY: 行に焦点があるときに打った文字は検索欄の終わりに足し、Backspace と delete は終わりの 1 文字を消す。名前のあるキー、Ctrl か Cmd を押しながらのキー、焦点がもう検索欄にあるとき、検索欄のない画面では入れない', () => {
  const search = { placeholder: '名前で絞り込む', value: 'ab' };
  const empty = { ...search, value: '' };
  // [説明, 検索欄, 焦点, 動かしている先, キー, すること]
  const cases = [
    ['英字', search, K.mao, null, { key: 'a' }, { kind: 'append', text: 'a' }],
    ['大文字と数字と記号', search, K.mao, null, { key: 'A' }, { kind: 'append', text: 'A' }],
    ['記号', search, K.mao, null, { key: '!' }, { kind: 'append', text: '!' }],
    ['かな（1 文字）', search, K.mao, null, { key: 'あ' }, { kind: 'append', text: 'あ' }],
    ['日本語の入力で決めた文字（まとめて届く）', search, K.mao, null, { key: 'まお' }, { kind: 'append', text: 'まお' }],
    ['検索欄へ動かしている途中', search, K.mao, L.SEARCH_KEY, { key: 'c' }, { kind: 'append', text: 'c' }],
    ['焦点が検索欄から動いている途中', search, L.SEARCH_KEY, K.mao, { key: 'c' }, { kind: 'append', text: 'c' }],
    ['Backspace', search, K.mao, null, { key: 'backspace' }, { kind: 'backspace' }],
    ['delete', search, K.mao, null, { key: 'delete' }, { kind: 'backspace' }],
    ['空の検索欄で Backspace', empty, K.mao, null, { key: 'backspace' }, null],
    ['空の検索欄でも、検索欄へ動かしている途中の Backspace', empty, K.mao, L.SEARCH_KEY, { key: 'backspace' }, { kind: 'backspace' }],
    ['焦点がもう検索欄にある', search, L.SEARCH_KEY, null, { key: 'a' }, null],
    ['検索欄のない画面', null, null, null, { key: 'a' }, null],
    ['Ctrl', search, K.mao, null, { key: 'a', ctrl: true }, null],
    ['Cmd', search, K.mao, null, { key: 'a', meta: true }, null],
    ['矢印', search, K.mao, null, { key: 'up' }, null],
    ['Enter', search, K.mao, null, { key: 'return' }, null],
    ['Space（名前のあるキー）', search, K.mao, null, { key: 'space' }, null],
    ['空白', search, K.mao, null, { key: ' ' }, null],
    ['制御文字', search, K.mao, null, { key: '\u0007' }, null],
    ['制御文字を含むかな', search, K.mao, null, { key: 'あ\u0007' }, null],
  ];
  for (const [label, field, focused, requested, press, edit] of cases) assert.deepEqual(L.searchEdit(field, focused, requested, press), edit, label);
  assert.deepEqual(['a', 'Z', '~', 'あ', '漢字', 'é', 'up', 'f1', '', '\t', '\x7f'].map((key) => L.TYPED_KEY.test(key)), [true, true, true, true, true, true, false, false, false, false, false]);
});

test('stateAfterEdit: 打った文字を今の一覧の検索欄に入れ、焦点を検索欄に移す。Backspace は終わりの 1 文字（かなや絵文字も 1 文字）を消す。検索欄のない画面では、そのまま', () => {
  assert.deepEqual(L.stateAfterEdit({ ...INITIAL, query: 'ま', focusKey: K.mao }, { kind: 'append', text: 'お' }), { ...INITIAL, query: 'まお', focusKey: L.SEARCH_KEY });
  assert.deepEqual(L.stateAfterEdit({ ...INITIAL, view: hubView(), styleQuery: 'てん', focusKey: HK.kohaku0 }, { kind: 'backspace' }), { ...INITIAL, view: hubView(), styleQuery: 'て', focusKey: L.SEARCH_KEY });
  assert.equal(L.stateAfterEdit({ ...INITIAL, view: stylesView(), styleQuery: 'a😀' }, { kind: 'backspace' }).styleQuery, 'a', '絵文字（サロゲートペア）も 1 文字');
  const license = { ...INITIAL, view: licenseView() };
  assert.equal(L.stateAfterEdit(license, { kind: 'append', text: 'a' }), license);
});

test('backOf と escapeAction: スタイルの一覧と AivisHub の声のスタイルの一覧は、キャラクターの一覧の開いていた行に戻る。ライセンスの画面は、スタイルの一覧の開いていたスタイルに戻る。キャラクターの一覧には戻り先がない', () => {
  // [画面, 戻り先, Esc]
  const cases = [
    [stylesView(), { view: { kind: 'characters' }, focusKey: K.mao }, 'back'],
    [hubView(), { view: { kind: 'characters' }, focusKey: HK.kohaku }, 'back'],
    [licenseView(KOHAKU, 2), { view: hubView(), focusKey: HK.kohaku2 }, 'back'],
    [{ kind: 'characters' }, null, 'close'],
  ];
  for (const [view, back, escape] of cases) assert.deepEqual([L.backOf(view), L.escapeAction(view)], [back, escape], view.kind);
});

test('paneLayout: AivisHub の声のスタイルの一覧は、声の名前を見出しにし、スタイルの検索欄を出す。ライセンスの画面は「声の名前／スタイルの名前」を見出しにし、検索欄はなく、まだ入れられないことを上に出す', () => {
  const value = withHub();
  const hubState = { ...INITIAL, view: hubView() };
  const terminal = L.paneLayout(hubState, value, true);
  assert.deepEqual(
    [terminal.title, terminal.search, terminal.keys, terminal.lines, terminal.footer],
    ['コハク', { placeholder: 'スタイルで絞り込む', value: '' }, [L.SEARCH_KEY, HK.kohaku0, HK.kohaku1, HK.kohaku2], [], '↑↓ で試し聞き · Enter でライセンスを読む · Esc で戻る'],
  );
  assert.equal(L.paneLayout({ ...hubState, focusKey: L.SEARCH_KEY }, value, true).footer, '↑↓ で試し聞き · Enter で進む · Esc で戻る', '検索欄で Enter');
  assert.deepEqual(L.paneLayout({ ...hubState, styleQuery: 'ない' }, value, true).lines, ['見つからない']);
  const desktop = L.paneLayout(hubState, value, false);
  assert.deepEqual([desktop.keys.slice(0, 2), desktop.footer], [[L.SEARCH_KEY, L.BACK_KEY], '↑↓ で試し聞き · Enter でライセンスを読む · ‹ 戻る で戻る']);
  const license = L.paneLayout({ ...INITIAL, view: licenseView() }, value, true);
  assert.deepEqual([license.title, license.search, license.keys, license.lines, license.footer], ['カスタム／ノーマル', null, [], ['入れる処理は、まだない'], 'Enter で同意して入れる · Esc で戻る']);
  assert.deepEqual(L.paneLayout({ ...INITIAL, view: licenseView() }, value, false).keys, [L.BACK_KEY]);
  assert.equal(L.paneLayout({ ...INITIAL, view: licenseView(), phase: 'saving' }, value, true).footer, '保存しています');
});

test('paneLayout: AivisHub の一覧の 1 行（古い一覧を使った、取れなかった）は、キャラクターの一覧の上にだけ出す', () => {
  const line = 'AivisHub の一覧: 取れなかった (HTTP 500。ネットワークを確かめて、開き直す)';
  const value = withHub({ state: 'failed', line, voices: [] });
  assert.deepEqual(L.paneLayout(INITIAL, value, true).lines, [line]);
  assert.deepEqual(L.paneLayout({ ...INITIAL, line: L.HELPER_STOPPED_LINE }, list({ enabled: false, hub: hub({ line }) }), true).lines, [L.HELPER_STOPPED_LINE, '読み上げ: オフ (声を決めるとオンになる)', line], '並び');
  assert.deepEqual(L.paneLayout({ ...INITIAL, view: hubView() }, list({ hub: hub({ line }) }), true).lines, [], 'スタイルの一覧には出さない');
});

test('rowColumns と contentColumns: AivisHub の声の行は右の印の幅を足し、スタイルの行は試し聞きなしの印の幅を取っておく。文の行は文字の幅。AivisHub の声の一覧を開いている間は、その行も測る（ライセンスの画面は全文の行も）', () => {
  // [説明, 行, 桁数]
  const cases = [
    ['文', { kind: 'text', spans: [{ text: 'ライセンス', bold: true }, { text: ': ACML 1.0', bold: false }], emphasis: false }, 10 + 10],
    ['AivisHub の声（印 1 + ✓ 2 + 名前 + 2 + ›）', hubRow(KOHAKU), 1 + 2 + 6 + 2 + 1],
    ['印のある声（試し聞きなし 営利目的では使えない ›）', hubRow(NC), 1 + 2 + 8 + 2 + (12 + 1 + 20 + 1 + 1)],
    ['スタイル（印 1 + 名前 + 2 + 試し聞きなし）', L.hubViewRows(withHub(), hubView(), false)[2], 1 + 14 + 2 + 12],
  ];
  for (const [label, row, columns] of cases) assert.equal(L.rowColumns(row), columns, label);
  const longPoint = 'い'.repeat(40);
  const longLicense = 'ろ'.repeat(45);
  const wide = hubVoice('h-wide', '広い', { licenseType: 'Custom', licenseText: longLicense, points: [longPoint] });
  const value = list({ hub: hub({ voices: [wide] }) });
  const base = L.contentColumns(INITIAL, value);
  assert.equal(base, 41, 'キャラクターの一覧では、AivisHub の声の行（右の印まで）を測る');
  // スタイルの一覧で一番広いのは、キーの説明「↑↓ で試し聞き · Enter でライセンスを読む · Esc で戻る」の 53 桁
  assert.equal(L.contentColumns({ ...INITIAL, view: hubView(wide) }, value), 53, 'スタイルの一覧: 要点の行（80 桁）は折り返すので測らない');
  assert.equal(L.contentColumns({ ...INITIAL, view: hubView(wide), styleQuery: 'ない' }, value), 53, '絞り込んでも幅を変えない');
  assert.equal(L.contentColumns({ ...INITIAL, view: licenseView(wide) }, value), 90, 'ライセンスの画面: 全文の行も測る');
  assert.equal(L.contentColumns({ ...INITIAL, view: hubView(hubVoice('h-gone', '消えた')) }, value), 53, '声が一覧から消えても測れる');
  assert.equal(L.contentColumns(INITIAL, list({ hub: hub({ voices: [hubVoice('h-long', 'な'.repeat(30))] }) })), 1 + 2 + 60 + 2 + 1, '長い名前の AivisHub の声');
});

test('AivisHub の声の画面に描く文字と印', () => {
  assert.deepEqual(
    [L.FULLVOICE_COMMAND, L.STYLE_SEARCH_PLACEHOLDER, L.HUB_HEADING, L.HUB_ORDER_NOTE, L.NO_SAMPLE, L.NON_COMMERCIAL, L.SHOW_CONDITIONS, L.CONDITIONS, L.CONDITIONS_LINE, L.UNKNOWN_CUSTOM_LINE, L.NO_LICENSE_TEXT_LINE, L.NOT_INSTALLABLE_LINE, L.MARK_GAP],
    [
      'voice-reply:fullvoice',
      'スタイルで絞り込む',
      'AivisHub の声',
      'DL された回数の多い順',
      '試し聞きなし',
      '営利目的では使えない',
      true,
      '条件あり',
      '条件あり (下の要点を守る)',
      '使う条件が声ごとに違う (スタイルで Enter を押して、全文を読む)',
      '全文は、AivisHub のこのモデルのページで読める',
      '入れる処理は、まだない',
      ' ',
    ],
  );
});
