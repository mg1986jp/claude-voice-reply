/**
 * エンジンを入れる窓の判断（hooks/setup-pane-logic.ts）のテスト: 引数の読み方、一覧の状態の言葉と Enter、キーの説明、窓の組み立てと幅、
 * 説明の折り返し、プロンプトの下の 1 行の見張り（進め方、進み具合と残り時間の文、終わりの 1 行）、setup.js の答えの読み方
 *   npm test
 *
 * setup-pane-logic.ts は、Node の型を外す機能で、そのまま require する。拡張子を書かない import（./voice-pane-logic）を探せるよう、先に偽の
 * Claude Code（test/fixtures/fake-claude-code.js）を読み込んで、import の行き先を足しておく。ここは、判断だけの関数の、細かい場合分けを確かめる。
 * それを使う mod（hooks/setup-pane.ts）の動きは、test/setup-pane.test.js（偽の Claude Code）と、hooks/setup-pane.test.tsx
 * （claude plugin test）で確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./fixtures/fake-claude-code');
const L = require('../hooks/setup-pane-logic.ts');
const { displayWidth, statusLineText } = require('../hooks/voice-pane-logic.ts');

/** 偽のエンジン（setup.js の list の 1 つ。初めは、入っていない） */
const engine = (name, displayName, version, overrides = {}) => ({
  name,
  displayName,
  version,
  status: 'notInstalled',
  installedVersion: null,
  update: null,
  port: 'none',
  keeper: null,
  progress: null,
  lastRun: null,
  sections: [],
  ...overrides,
});
const aivis = (overrides = {}) => engine('aivisspeech', 'AivisSpeech Engine', '1.3.1', overrides);
const voicevox = (overrides = {}) => engine('voicevox', 'VOICEVOX ENGINE', '0.26.2', overrides);
/** 前の回の結果（lastRun） */
const lastRun = (status) => ({ status, step: 'download', error: 'わけ', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: null });

/** 見張り */
const AIVIS_LABEL = { name: 'aivisspeech', displayName: 'AivisSpeech Engine', version: '1.3.1' };
const VOICEVOX_LABEL = { name: 'voicevox', displayName: 'VOICEVOX ENGINE', version: '0.26.2' };
const watch = (label, overrides = {}) => ({ ...label, kind: 'install', seen: true, waits: 0, pending: false, progress: null, ...overrides });
/** 段と量 */
const step = (name, overrides = {}) => ({ step: name, downloaded: null, total: null, startedAt: null, updatedAt: null, ...overrides });
/** 落としている途中（始めてから secs 秒たって、total のうち downloaded が届いた） */
const download = (downloaded, total, secs) =>
  step('download', { downloaded, total, startedAt: '2026-12-15T10:00:00.000Z', updatedAt: new Date(Date.parse('2026-12-15T10:00:00.000Z') + secs * 1000).toISOString() });
/** progress の 1 つのエンジン */
const progressEngine = (label, state = null, replace = null) => ({ ...label, state, replace });
const runState = (status, overrides = {}) => ({
  status,
  step: 'download',
  downloaded: 10,
  total: 100,
  startedAt: '2026-12-15T10:00:00.000Z',
  updatedAt: '2026-12-15T10:00:10.000Z',
  finishedAt: null,
  error: null,
  ...overrides,
});

const TERMINAL_KEYS = (enter) => ['↑↓ to select', ...enter, 'PgUp/PgDn to scroll', 'Esc to close'].join(' · ');

// ---- setup.js の答え ----

test('setup.js の mod の形の答え（1 行の JSON）を読む。知らない種類と、読めない文は null', () => {
  const CASES = [
    ['{"type":"list","engines":[]}', { type: 'list', engines: [] }],
    ['{"type":"install","engine":"voicevox","outcome":"started","problems":[],"error":null}', { type: 'install', engine: 'voicevox', outcome: 'started', problems: [], error: null }],
    ['{"type":"progress","engines":[]}', { type: 'progress', engines: [] }],
    ['{"type":"error","reason":"noDataDir","detail":null}', { type: 'error', reason: 'noDataDir', detail: null }],
    ['{"type":"save"}', null],
    ['oops', null],
    ['', null],
  ];
  for (const [text, expected] of CASES) assert.deepEqual(L.parseSetupAnswer(text), expected, text);
});

// ---- コマンドの引数 ----

test('引数なしと status は窓を開き、名前は焦点を置いて開き、名前と install は窓を開かずに入れ始める。大文字と余分な空白は気にしない。ほかは使えない形', () => {
  const CASES = [
    ['', { kind: 'open', engine: null }],
    ['   ', { kind: 'open', engine: null }],
    ['status', { kind: 'open', engine: null }],
    [' STATUS ', { kind: 'open', engine: null }],
    ['voicevox', { kind: 'open', engine: 'voicevox' }],
    ['  VoiceVox ', { kind: 'open', engine: 'voicevox' }],
    ['voicevox install', { kind: 'install', engine: 'voicevox' }],
    ['AivisSpeech   INSTALL', { kind: 'install', engine: 'aivisspeech' }],
    // 表にない名前でも、setup.js が「知らないエンジン」と答える（status も名前として渡す）
    ['status install', { kind: 'install', engine: 'status' }],
    ['voicevox status', { kind: 'bad' }],
    ['status now', { kind: 'bad' }],
    ['voicevox install now', { kind: 'bad' }],
  ];
  for (const [args, expected] of CASES) assert.deepEqual(L.setupRequest(args), expected, args);
  assert.equal(L.badArgsLine('  voicevox status '), 'Engine setup: unknown option "voicevox status". Use no option, an engine name, or an engine name and install.');
});

// ---- 一覧の状態の欄、Enter、キーの説明 ----

// [場合, エンジンの様子, 状態の欄（印のコマは 0）, 色, Enter ですること, キーの説明の Enter の所]
const STATES = [
  ['入っていない', {}, 'Not installed', 'dim', 'install', ['Enter to install']],
  ['前に失敗した', { lastRun: lastRun('failed') }, '✖ Install failed', 'error', 'install', ['Enter to try again']],
  ['前に途中で終わった', { lastRun: lastRun('stopped') }, '✖ Install stopped', 'error', 'install', ['Enter to try again']],
  ['前に入れ終えたが、消した', { lastRun: lastRun('done') }, 'Not installed', 'dim', 'install', ['Enter to install']],
  ['入れている途中', { status: 'installing' }, '⠋ Installing', 'dim', null, []],
  ['入れ替えている途中', { status: 'replacing', installedVersion: '1.2.0' }, '⠋ Updating', 'dim', null, []],
  ['古い版が入っている', { status: 'installed', installedVersion: '1.2.0', update: 'older' }, 'Update available: 1.3.1', 'warning', 'update', ['Enter to update']],
  ['同じ版が入っている', { status: 'installed', installedVersion: '1.3.1' }, '✔ Installed', 'success', null, []],
  ['新しい版が入っている', { status: 'installed', installedVersion: '1.4.0', update: 'newer' }, '✔ Installed', 'success', null, []],
  ['比べられない版が入っている', { status: 'installed', installedVersion: 'nightly', update: 'unknown' }, '✔ Installed', 'success', null, []],
  ['プラグインの外で動いている', { status: 'external', port: 'running' }, 'Running outside this plugin', 'dim', null, []],
  ['この PC 向けの配布物がない', { status: 'noAsset' }, 'Not available for this PC', 'dim', null, []],
];
for (const [name, overrides, text, tone, action, enter] of STATES) {
  test(`${name}エンジンの状態の欄、Enter ですること、キーの説明`, () => {
    const one = aivis(overrides);
    const line = L.engineStatusLine(one);
    assert.deepEqual([statusLineText(line, 0), line.tone], [text, tone]);
    assert.equal(L.enterAction(one), action);
    assert.equal(L.setupFooter(one, true), TERMINAL_KEYS(enter));
    // Desktop と VS Code は、Enter の所だけ（なければ空）
    assert.equal(L.setupFooter(one, false), enter.join(''));
  });
}

test('エンジンがない（一覧が届く前）ときは、Enter で何もせず、キーの説明に Enter を出さない', () => {
  assert.equal(L.enterAction(undefined), null);
  assert.equal(L.setupFooter(undefined, true), TERMINAL_KEYS([]));
  assert.equal(L.setupFooter(undefined, false), '');
});

test('一覧の行は、名前と、入っている版（入っていなければ入れる版）と、状態の欄。key はエンジンの名前', () => {
  const rows = L.engineRows([aivis({ status: 'installed', installedVersion: '1.2.0', update: 'older' }), voicevox()]);
  assert.deepEqual(
    rows.map((row) => [row.key, row.displayName, row.version, statusLineText(row.status, 0)]),
    [
      ['aivisspeech', 'AivisSpeech Engine', '1.2.0', 'Update available: 1.3.1'],
      ['voicevox', 'VOICEVOX ENGINE', '0.26.2', 'Not installed'],
    ],
  );
  assert.equal(L.versionOf(aivis({ installedVersion: '1.2.0' })), '1.2.0');
  assert.equal(L.versionOf(aivis()), '1.3.1');
});

test('名前と版の欄の幅は、一番広いものに合わせ、入っている版と入れる版の両方で測る（全角は 2 桁）。エンジンがなければ 0', () => {
  assert.deepEqual(L.engineColumns([aivis(), voicevox({ installedVersion: '0.26.10-preview' })]), { name: 18, version: 15 });
  assert.deepEqual(L.engineColumns([engine('x', 'エンジン', '1.0')]), { name: 8, version: 3 });
  assert.deepEqual(L.engineColumns([]), { name: 0, version: 0 });
});

// ---- 説明 ----

/** 説明の値（文、薄い色の文、パス） */
const value = (text, fields = {}) => ({ text, dim: false, breakAfter: null, ...fields });
/** 描く行（row）。lines は [文, style] の並び */
const row = (indent, head, headColumns, headDim, lines) => ({ kind: 'row', indent, head, headColumns, headDim, lines: lines.map(([text, style]) => ({ text, style })) });
const HEADING = (text) => ({ kind: 'heading', text });
const BLANK = { kind: 'blank' };

test('説明は、見出しごとにまとめ、見出しと見出しの間に空行を 1 行入れる。項目は「2 桁の字下げ＋18 桁の項目名（薄い色）＋値」、箇条書きは「・」と、その後ろにそろえた続きの行と「- 」', () => {
  const sections = [
    { heading: '動作環境', rows: [{ kind: 'item', label: 'ストレージの空き', values: [value('3 GB 以上')] }] },
    {
      heading: '外部への送信',
      rows: [
        {
          kind: 'bullet',
          text: '動作の記録を送ります',
          lines: [
            { text: '送信するとき：起動時', bullet: false },
            { text: '声を選ぶ画面を開いたとき', bullet: true },
          ],
        },
      ],
    },
    {
      heading: 'インストール先',
      rows: [{ kind: 'item', label: 'データ', values: [value('/Users/user/data', { breakAfter: '/' }), value('データは残ります', { dim: true })] }],
    },
    {
      heading: '手動で起動する場合',
      rows: [
        { kind: 'text', text: 'ターミナルで次のコマンドを実行してください' },
        { kind: 'command', text: "'/Users/user/run' --port 50021" },
      ],
    },
  ];
  assert.deepEqual(L.SPEC_LABEL_COLUMNS, 18);
  assert.deepEqual(L.specLines(sections, null), [
    HEADING('動作環境'),
    row(2, 'ストレージの空き', 18, true, [['3 GB 以上', 'normal']]),
    BLANK,
    HEADING('外部への送信'),
    row(2, '・', 2, false, [['動作の記録を送ります', 'normal']]),
    row(4, '', 0, false, [['送信するとき：起動時', 'normal']]),
    row(4, '- ', 2, false, [['声を選ぶ画面を開いたとき', 'normal']]),
    BLANK,
    HEADING('インストール先'),
    row(2, 'データ', 18, true, [['/Users/user/data', 'normal'], ['データは残ります', 'dim']]),
    BLANK,
    HEADING('手動で起動する場合'),
    row(2, '', 0, false, [['ターミナルで次のコマンドを実行してください', 'normal']]),
    row(2, '', 0, false, [["'/Users/user/run' --port 50021", 'command']]),
  ]);
  assert.deepEqual(L.specLines([], null), []);
});

test('ターミナルでは、値・箇条書き・文を、その行の頭の位置からの残りの幅で折り返す（薄い色の行は薄い色のまま）。コマンドは折り返さない', () => {
  const sections = [
    {
      heading: 'h',
      rows: [
        { kind: 'item', label: 'a', values: [value('あいうえお'), value('かきくけこ', { dim: true })] },
        { kind: 'bullet', text: 'あいうえお', lines: [{ text: 'かきくけこ', bullet: false }, { text: 'さしすせそ', bullet: true }] },
        { kind: 'text', text: 'たちつてとなにぬね' },
        { kind: 'command', text: 'run --port 50021 --host 127.0.0.1' },
      ],
    },
  ];
  // 幅 26：値は 26 − 2 − 18 = 6 桁、「・」の行と続きの行は 26 − 4 = 22 桁、「- 」の行は 26 − 6 = 20 桁、文は 24 桁
  assert.deepEqual(L.specLines(sections, 26).slice(1), [
    row(2, 'a', 18, true, [['あいう', 'normal'], ['えお', 'normal'], ['かきく', 'dim'], ['けこ', 'dim']]),
    row(2, '・', 2, false, [['あいうえお', 'normal']]),
    row(4, '', 0, false, [['かきくけこ', 'normal']]),
    row(4, '- ', 2, false, [['さしすせそ', 'normal']]),
    row(2, '', 0, false, [['たちつてとなにぬね', 'normal']]),
    row(2, '', 0, false, [['run --port 50021 --host 127.0.0.1', 'command']]),
  ]);
  // 幅 12：「・」の行は 8 桁、続きの行は 8 桁、「- 」の行は 6 桁、文は 10 桁
  assert.deepEqual(
    L.specLines(sections, 12).slice(2).map(({ lines }) => lines.map(({ text }) => text)),
    [['あいうえ', 'お'], ['かきくけ', 'こ'], ['さしす', 'せそ'], ['たちつてと', 'なにぬね'], ['run --port 50021 --host 127.0.0.1']],
  );
});

test('パスは、区切り（Mac は /、Windows は \）のすぐ後ろで折り返し、名前の途中で切らない。区切りの間が入りきらないときだけ、幅いっぱいで（全角は 2 桁と数えて）分けて続ける。空白を含むすべての文字を残す', () => {
  const pathLines = (path, separator, columns) =>
    L.specLines([{ heading: 'h', rows: [{ kind: 'item', label: 'データ', values: [value(path, { breakAfter: separator })] }] }], columns)[1].lines.map(({ text }) => text);
  // 値の幅は、幅 − 20 桁
  const CASES = [
    ['Mac', '/Users/user/Library/Application Support/AivisSpeech-Engine', '/', 20 + 26, ['/Users/user/Library/', 'Application Support/', 'AivisSpeech-Engine']],
    ['Windows', 'C:\\Users\\user\\AppData\\Local\\voicevox-engine', '\\', 20 + 20, ['C:\\Users\\user\\', 'AppData\\Local\\', 'voicevox-engine']],
    ['区切りの間が入りきらない', '/a/abcdefghijklmnop/b/c', '/', 20 + 8, ['/a/', 'abcdefgh', 'ijklmnop', '/b/c']],
    ['入りきる', '/a/b', '/', 20 + 8, ['/a/b']],
    // 空白を含むホーム（文の折り返しと違い、折り返す所の空白も捨てない）
    ['空白を含むホーム（空白が行の終わり）', '/Users/First Last/Library', '/', 20 + 6, ['/', 'Users/', 'First ', 'Last/', 'Librar', 'y']],
    ['空白を含むホーム（空白が行の頭）', '/Users/First Last/Library', '/', 20 + 5, ['/', 'Users', '/', 'First', ' Last', '/', 'Libra', 'ry']],
    ['空白を含むホーム（Windows）', 'C:\\Users\\First Last\\AppData', '\\', 20 + 7, ['C:\\', 'Users\\', 'First L', 'ast\\', 'AppData']],
    ['空白だけの部分', '/a/   ', '/', 20 + 5, ['/a/', '   ']],
    ['全角', '/データ/あいうえお', '/', 20 + 5, ['/', 'デー', 'タ/', 'あい', 'うえ', 'お']],
    ['折り返さない画面', '/Users/user/Library/Application Support/AivisSpeech-Engine', '/', null, ['/Users/user/Library/Application Support/AivisSpeech-Engine']],
  ];
  for (const [label, path, separator, columns, expected] of CASES) {
    assert.deepEqual(pathLines(path, separator, columns), expected, label);
    assert.equal(pathLines(path, separator, columns).join(''), path, `${label}：つなぐと元のパスになる（字を落とさない）`);
  }
});

test('折り返す幅が 1 桁より狭くても、1 桁ずつは描く（パスも）', () => {
  const lines = (fields, columns) =>
    L.specLines([{ heading: 'h', rows: [{ kind: 'item', label: 'a', values: [value('xy', fields)] }] }], columns)[1].lines.map(({ text }) => text);
  assert.deepEqual(lines({}, 20), ['x', 'y']);
  assert.deepEqual(lines({ breakAfter: '/' }, 20), ['x', 'y']);
});

// ---- 窓の組み立て ----

test('一覧が届く前は、回る印の「Loading engines…」だけを出し、印を回す', () => {
  const state = { engines: null, focusKey: null, line: null };
  assert.deepEqual(L.setupLayout(state, true), {
    line: L.LOADING_LINE,
    rows: [],
    keys: [],
    columns: { name: 0, version: 0 },
    focused: undefined,
    footer: TERMINAL_KEYS([]),
  });
  assert.equal(statusLineText(L.LOADING_LINE, 0), '⠋ Loading engines…');
  assert.equal(L.isSetupSpinning(state), true);
});

test('一覧が届いたら、焦点のあるエンジンの説明とキーの説明を出す。焦点が決まっていない・一覧にないときは、一番上のエンジン', () => {
  const sections = [{ heading: '動作環境', rows: [] }];
  const engines = [aivis({ status: 'installed', installedVersion: '1.3.1' }), voicevox({ sections })];
  const layout = L.setupLayout({ engines, focusKey: 'voicevox', line: null }, true);
  assert.deepEqual([layout.line, layout.keys, layout.focused, layout.footer], [null, ['aivisspeech', 'voicevox'], engines[1], TERMINAL_KEYS(['Enter to install'])]);
  assert.deepEqual(L.setupLayout({ engines, focusKey: null, line: null }, false).focused, engines[0]);
  assert.deepEqual(L.setupLayout({ engines, focusKey: 'gone', line: null }, false).footer, '');
});

test('✖ の 1 行があれば、一覧の上に赤で出す（一覧が届く前でも、読み込みの行より先）', () => {
  const line = { mark: '✖', text: 'Engine list: could not load - boom. Close and reopen.', tone: 'error' };
  assert.deepEqual(L.setupLayout({ engines: null, focusKey: null, line: line.text }, true).line, line);
  assert.deepEqual(L.setupLayout({ engines: [voicevox()], focusKey: null, line: line.text }, true).line, line);
});

test('窓の中で印を回すのは、一覧を読み込んでいる途中と、入れている途中・入れ替えている途中のエンジンがあるとき', () => {
  const CASES = [
    [{ engines: null, focusKey: null, line: 'x' }, false],
    [{ engines: [], focusKey: null, line: null }, false],
    [{ engines: [aivis(), voicevox({ status: 'installing' })], focusKey: null, line: null }, true],
    [{ engines: [aivis({ status: 'replacing' })], focusKey: null, line: null }, true],
    [{ engines: [aivis({ status: 'installed' }), voicevox()], focusKey: null, line: null }, false],
  ];
  for (const [state, expected] of CASES) assert.equal(L.isSetupSpinning(state), expected, JSON.stringify(state));
});

test('一覧が届くまで（読み込み中と、読めなかったとき）の窓の幅は、上限の幅で開くための UNLOADED_COLUMNS（✖ の 1 行の幅によらない）', () => {
  assert.equal(L.UNLOADED_COLUMNS, 512);
  // [場合, 一覧の上の 1 行]
  const CASES = [
    ['読み込み中', null],
    ['読めなかった', L.listFailedLine(null, 'spawn node ENOENT')],
    ['読めなかった（✖ の 1 行が UNLOADED_COLUMNS より広い）', 'y'.repeat(600)],
  ];
  for (const [name, line] of CASES) assert.equal(L.setupColumns({ engines: null, focusKey: null, line }), L.UNLOADED_COLUMNS, name);
});

test('一覧が届いたあとの窓の幅は、一覧の行（出しうる一番長い状態の言葉で測る）、説明の行、キーの説明、✖ の 1 行のうち、一番広いもの', () => {
  const keys = (enter) => displayWidth(TERMINAL_KEYS(enter));
  // エンジンが 1 つもない一覧（キーの説明が一番広い。UNLOADED_COLUMNS にしない）
  assert.equal(L.setupColumns({ engines: [], focusKey: null, line: null }), keys([]));
  // 一覧の行が一番広い（焦点の印 1、名前、間 2、版、間 2、状態の言葉の一番長い「Running outside this plugin」27）
  const wide = engine('wide', 'W'.repeat(60), '0.26.2');
  assert.equal(L.setupColumns({ engines: [wide], focusKey: null, line: null }), 1 + 60 + 2 + 6 + 2 + 27);
  // 古い版のときの「Update available: （表の版）」も測る
  const longVersion = engine('long', 'L', '1.2.3-very-long-version-name-here');
  assert.equal(L.setupColumns({ engines: [longVersion], focusKey: null, line: null }), 1 + 1 + 2 + 33 + 2 + displayWidth('Update available: 1.2.3-very-long-version-name-here'));
  // 焦点のないエンジンの説明も、折り返さずに測る（項目は字下げ 2 と項目名の欄 18 と値、見出しはその幅、「- 」の行は字下げ 4 と印 2 と文。
  // 値が何行あっても、一番広い行。空行は 0）
  const measured = (heading, rows) => L.setupColumns({ engines: [aivis(), voicevox({ sections: [{ heading: 'a', rows: [] }, { heading, rows }] })], focusKey: 'aivisspeech', line: null });
  assert.equal(measured('h', [{ kind: 'item', label: '置く場所', values: [value('x'.repeat(100)), value('y')] }]), 2 + 18 + 100);
  assert.equal(measured('H'.repeat(130), []), 130);
  assert.equal(measured('h', [{ kind: 'bullet', text: 'b', lines: [{ text: 'z'.repeat(110), bullet: true }] }]), 4 + 2 + 110);
  // ✖ の 1 行が一番広い
  const line = 'y'.repeat(120);
  assert.equal(L.setupColumns({ engines: [aivis()], focusKey: null, line }), 2 + 120);
  // 入れられるエンジンがあれば、キーの説明に Enter の所が入る
  assert.equal(L.setupColumns({ engines: [aivis({ lastRun: lastRun('failed') })], focusKey: null, line: null }), keys(['Enter to try again']));
});

test('一覧が届いたときの焦点は、打った名前のエンジン、なければ今の焦点のエンジン、なければ一番上。エンジンがなければ null', () => {
  const engines = [aivis(), voicevox()];
  const CASES = [
    [engines, 'voicevox', 'aivisspeech', 'voicevox'],
    [engines, 'gone', 'voicevox', 'voicevox'],
    [engines, null, 'voicevox', 'voicevox'],
    [engines, 'gone', 'gone', 'aivisspeech'],
    [engines, null, null, 'aivisspeech'],
    [[], 'voicevox', null, null],
  ];
  for (const [list, wanted, focused, expected] of CASES) assert.equal(L.initialFocus(list, wanted, focused), expected, `${wanted} ${focused}`);
});

test('打った名前のエンジンが一覧にないときだけ、✖ の 1 行を出す', () => {
  const engines = [aivis(), voicevox()];
  assert.equal(L.unknownEngineLine(null, engines), null);
  assert.equal(L.unknownEngineLine('voicevox', engines), null);
  assert.equal(L.unknownEngineLine('voicebox', engines), 'Unknown engine "voicebox" - choose one below.');
});

test('一覧を読めなかったときの 1 行（setup.js が使えないと答えたわけ、起動できなかったわけ）', () => {
  const error = (reason, detail = null) => ({ type: 'error', reason, detail });
  const CASES = [
    [error('noDataDir'), null, 'Engine setup: no plugin data folder. Restart Claude Code and try again.'],
    [error('unsupported'), null, 'Engine setup: this OS is not supported. Mac and Windows only.'],
    [error('unknownEngine', 'voicebox'), null, 'Unknown engine "voicebox". Run /voice-reply:setup to see the engines.'],
    [error('unknownEngine'), null, 'Unknown engine "". Run /voice-reply:setup to see the engines.'],
    [error('badCommand', 'x'), null, 'Engine setup: unexpected answer (badCommand). Update the plugin and try again.'],
    [null, 'spawn node ENOENT', 'Engine list: could not load - spawn node ENOENT. Close and reopen.'],
    [null, null, 'Engine list: could not load - no answer. Close and reopen.'],
    [{ type: 'progress', engines: [] }, null, 'Engine list: could not load - no answer. Close and reopen.'],
  ];
  for (const [answer, failure, expected] of CASES) assert.equal(L.listFailedLine(answer, failure), expected);
});

// ---- 見張り ----

test('入れ始めを頼んだばかりの見張りは、答えを待ち、頼む前の startedAt を覚える', () => {
  assert.deepEqual(L.pendingWatch(VOICEVOX_LABEL, '2026-12-01T00:00:00.000Z'), {
    ...VOICEVOX_LABEL,
    kind: 'install',
    before: '2026-12-01T00:00:00.000Z',
    seen: false,
    waits: 0,
    pending: true,
    progress: null,
  });
});

test('頼む前の進み具合から、名前と版と、前の回の startedAt を読む。ない名前なら、打った名前のまま', () => {
  const old = runState('failed', { startedAt: '2026-12-01T00:00:00.000Z' });
  const engines = [progressEngine(AIVIS_LABEL), progressEngine(VOICEVOX_LABEL, old)];
  assert.deepEqual(L.baselineOf('voicevox', engines), { label: VOICEVOX_LABEL, before: '2026-12-01T00:00:00.000Z' });
  assert.deepEqual(L.baselineOf('aivisspeech', engines), { label: AIVIS_LABEL, before: null });
  assert.deepEqual(L.baselineOf('voicebox', engines), { label: { name: 'voicebox', displayName: 'voicebox', version: '' }, before: null });
});

test('入れ始めを頼む前に進み具合を読めなかったときの 1 行（setup.js が使えないと答えたわけ、違う種類の答え、起動できなかったわけ）', () => {
  const LINES = [
    [{ type: 'error', reason: 'unsupported', detail: null }, null, '✖ Engine setup: this OS is not supported. Mac and Windows only.'],
    [{ type: 'list', engines: [] }, null, '✖ voicevox install not started: could not read the progress - unexpected answer. Try again.'],
    [null, 'timed out', '✖ voicevox install not started: could not read the progress - timed out. Try again.'],
  ];
  for (const [answer, failure, expected] of LINES) assert.equal(statusLineText(L.baselineFailedLine('voicevox', answer, failure), 0), expected);
});

test('読み込み直したときは、進み具合から、入れている途中と入れ替えている途中のエンジンだけを見張り直す', () => {
  const replacing = { from: '1.2.0', ...download(5, 10, 3) };
  const engines = [
    progressEngine(AIVIS_LABEL, runState('done'), replacing),
    progressEngine(VOICEVOX_LABEL, runState('installing', { step: 'extract' })),
    progressEngine({ name: 'x', displayName: 'X', version: '1' }, runState('failed')),
    progressEngine({ name: 'y', displayName: 'Y', version: '1' }),
  ];
  assert.deepEqual(L.watchesInProgress(engines), [
    watch(AIVIS_LABEL, { kind: 'replace', progress: download(5, 10, 3) }),
    watch(VOICEVOX_LABEL, { progress: step('extract', { downloaded: 10, total: 100, startedAt: '2026-12-15T10:00:00.000Z', updatedAt: '2026-12-15T10:00:10.000Z' }) }),
  ]);
});

test('窓の一覧から、入れている途中と入れ替えている途中のエンジンを見張る（ほかの所で始めた入れ方も）', () => {
  const progress = download(1, 2, 1);
  const engines = [aivis({ status: 'replacing', progress }), voicevox({ status: 'installing', progress }), engine('x', 'X', '1', { status: 'installed' })];
  assert.deepEqual(L.watchesFromList(engines), [watch(AIVIS_LABEL, { kind: 'replace', progress }), watch(VOICEVOX_LABEL, { progress })]);
});

test('見張りを足すときは、もう見張っているエンジンと、同じ答えの中で重なったエンジンを足さない', () => {
  const now = [watch(AIVIS_LABEL)];
  const added = [watch(AIVIS_LABEL, { kind: 'replace' }), watch(VOICEVOX_LABEL), watch(VOICEVOX_LABEL, { waits: 3 })];
  assert.deepEqual(L.addWatches(now, added), [watch(AIVIS_LABEL), watch(VOICEVOX_LABEL)]);
});

test('答えを待っている見張りと、進み具合にないエンジンの見張りは、そのまま残す', () => {
  const pending = L.pendingWatch(VOICEVOX_LABEL, null);
  const missing = watch({ name: 'x', displayName: 'X', version: '1' });
  assert.deepEqual(L.advanceWatches([pending, missing], [progressEngine(VOICEVOX_LABEL, runState('done'))]), { watches: [pending, missing], ended: [] });
});

test('入れている途中なら、段と量を書き換えて残し、名前と版は進み具合のものにする。終わったら、結果とわけで終える', () => {
  const old = watch({ ...VOICEVOX_LABEL, displayName: 'old', version: 'old' });
  const installing = progressEngine(VOICEVOX_LABEL, runState('installing'));
  assert.deepEqual(L.advanceWatches([old], [installing]), {
    watches: [watch(VOICEVOX_LABEL, { progress: download(10, 100, 10) })],
    ended: [],
  });
  const RESULTS = [
    ['done', null],
    ['failed', 'DL できなかった'],
    ['stopped', null],
  ];
  for (const [status, error] of RESULTS) {
    const finished = progressEngine(VOICEVOX_LABEL, runState(status, { error }));
    assert.deepEqual(L.advanceWatches([watch(VOICEVOX_LABEL)], [finished]), { watches: [], ended: [{ watch: watch(VOICEVOX_LABEL), status, error }] }, status);
  }
});

test('入れ始めを頼んだあとは、頼む前と同じ startedAt の結果（前の回の failed など）を見ず、始まるのを START_WAIT_POLLS 回まで待つ', () => {
  const before = '2026-12-01T00:00:00.000Z';
  const asked = watch(VOICEVOX_LABEL, { before, seen: false });
  const previous = progressEngine(VOICEVOX_LABEL, runState('failed', { startedAt: before, error: '前の回' }));
  assert.deepEqual(L.advanceWatches([asked], [previous]), { watches: [{ ...asked, waits: 1 }], ended: [] });
  assert.deepEqual(L.advanceWatches([{ ...asked, waits: L.START_WAIT_POLLS - 2 }], [previous]).watches, [{ ...asked, waits: L.START_WAIT_POLLS - 1 }]);
  assert.deepEqual(L.advanceWatches([{ ...asked, waits: L.START_WAIT_POLLS - 1 }], [previous]), {
    watches: [],
    ended: [{ watch: { ...asked, waits: L.START_WAIT_POLLS - 1 }, status: 'notStarted', error: null }],
  });
  // state.json がまだないときも、同じく待つ
  assert.deepEqual(L.advanceWatches([asked], [progressEngine(VOICEVOX_LABEL)]).watches, [{ ...asked, waits: 1 }]);
  assert.equal(L.START_WAIT_POLLS, 15);
  // 頼んだあとに始まった回は、その結果を見る
  const fresh = progressEngine(VOICEVOX_LABEL, runState('failed', { error: '今の回' }));
  assert.deepEqual(L.advanceWatches([asked], [fresh]).ended, [{ watch: asked, status: 'failed', error: '今の回' }]);
});

test('始まっているのを見つけて見張るとき（before がない）は、今の state.json をそのまま見る', () => {
  const resumed = watch(VOICEVOX_LABEL);
  const finished = progressEngine(VOICEVOX_LABEL, runState('failed', { startedAt: null, error: 'わけ' }));
  assert.deepEqual(L.advanceWatches([resumed], [finished]).ended, [{ watch: resumed, status: 'failed', error: 'わけ' }]);
});

test('入れ替えは、途中の印があれば残し、見たあとに消えたら一覧で確かめる。見ないまま START_WAIT_POLLS 回たっても確かめる', () => {
  const replace = { from: '1.2.0', ...download(5, 10, 6) };
  const unseen = watch(AIVIS_LABEL, { kind: 'replace', seen: false });
  assert.deepEqual(L.advanceWatches([unseen], [progressEngine(AIVIS_LABEL, null, replace)]).watches, [{ ...unseen, seen: true, progress: download(5, 10, 6) }]);
  assert.deepEqual(L.advanceWatches([{ ...unseen, seen: true }], [progressEngine(AIVIS_LABEL)]).ended, [{ watch: { ...unseen, seen: true }, status: 'check', error: null }]);
  assert.deepEqual(L.advanceWatches([unseen], [progressEngine(AIVIS_LABEL)]).watches, [{ ...unseen, waits: 1 }]);
  const waited = { ...unseen, waits: L.START_WAIT_POLLS - 1 };
  assert.deepEqual(L.advanceWatches([waited], [progressEngine(AIVIS_LABEL)]).ended, [{ watch: waited, status: 'check', error: null }]);
});

test('入れ替えの途中の印が消えたら、一覧で起動する版が表の版かで決める。一覧がなければ確かめられない。ほかの終わりはそのまま', () => {
  const check = { watch: watch(AIVIS_LABEL, { kind: 'replace' }), status: 'check', error: null };
  assert.deepEqual(L.replaceEnd(check, [aivis({ status: 'installed', installedVersion: '1.3.1' })]).status, 'done');
  assert.deepEqual(L.replaceEnd(check, [aivis({ status: 'installed', installedVersion: '1.2.0', update: 'older' })]).status, 'failed');
  assert.deepEqual(L.replaceEnd(check, [voicevox()]).status, 'failed');
  assert.deepEqual(L.replaceEnd(check, null).status, 'unknown');
  const done = { ...check, status: 'done' };
  assert.equal(L.replaceEnd(done, null), done);
});

// ---- 1 行の文 ----

test('入れている途中の文は、段ごとの言葉か、DL の割合と残り時間（5 秒たってから）', () => {
  const CASES = [
    [L.pendingWatch(VOICEVOX_LABEL, null), 'VOICEVOX ENGINE Preparing'],
    [watch(VOICEVOX_LABEL), 'VOICEVOX ENGINE Preparing'],
    [watch(VOICEVOX_LABEL, { progress: step('extract') }), 'VOICEVOX ENGINE Extracting'],
    [watch(VOICEVOX_LABEL, { progress: step('waiting') }), 'VOICEVOX ENGINE Waiting for the old version to stop'],
    [watch(VOICEVOX_LABEL, { progress: step('start') }), 'VOICEVOX ENGINE Starting'],
    [watch(VOICEVOX_LABEL, { progress: step('verify') }), 'VOICEVOX ENGINE Installing'],
    [watch(VOICEVOX_LABEL, { progress: step(null) }), 'VOICEVOX ENGINE Installing'],
    [watch(VOICEVOX_LABEL, { progress: step('download') }), 'VOICEVOX ENGINE Downloading'],
    [watch(VOICEVOX_LABEL, { progress: step('download', { downloaded: 5, total: 0 }) }), 'VOICEVOX ENGINE Downloading'],
    [watch(VOICEVOX_LABEL, { progress: step('download', { total: 10 }) }), 'VOICEVOX ENGINE Downloading'],
    [watch(VOICEVOX_LABEL, { progress: download(25, 200, 4) }), 'VOICEVOX ENGINE 12%'],
    [watch(VOICEVOX_LABEL, { progress: download(620, 1000, 120) }), 'VOICEVOX ENGINE 62% · ~2 min left'],
    [watch(VOICEVOX_LABEL, { progress: download(1200, 1000, 120) }), 'VOICEVOX ENGINE 100%'],
  ];
  for (const [one, expected] of CASES) assert.equal(L.progressText(one), expected, expected);
});

test('残り時間は、始めてから最後に書いたときまでの平均の速さで見積もり、分に切り上げる。見積もれないときは null', () => {
  const CASES = [
    [download(25, 100, 60), 3],
    [download(50, 100, 10), 1],
    [download(50, 100, 5), 1],
    [download(50, 100, 4.999), null],
    [download(0, 100, 60), null],
    [download(100, 100, 60), null],
    [{ ...download(50, 100, 60), updatedAt: 'いつか' }, null],
    [{ ...download(50, 100, 60), step: 'extract' }, null],
    [{ ...download(50, 100, 60), downloaded: null }, null],
    [{ ...download(50, 100, 60), total: null }, null],
    [{ ...download(50, 100, 60), startedAt: null }, null],
    [{ ...download(50, 100, 60), updatedAt: null }, null],
  ];
  for (const [progress, expected] of CASES) assert.equal(L.minutesLeft(progress), expected, JSON.stringify(progress));
});

// [見張りの種類, 終わったわけ, わけの文, 1 行（印のコマは 0）]
const ENDS = [
  ['install', 'done', null, '✔ VOICEVOX ENGINE 0.26.2 installed'],
  ['replace', 'done', null, '✔ VOICEVOX ENGINE updated to 0.26.2'],
  ['install', 'failed', 'DL できなかった', '✖ VOICEVOX ENGINE install failed - DL できなかった'],
  ['replace', 'failed', null, '✖ VOICEVOX ENGINE update failed. Run /voice-reply:setup to try again.'],
  ['install', 'stopped', null, '✖ VOICEVOX ENGINE install stopped - the installer ended (e.g. the PC restarted). Run /voice-reply:setup to try again.'],
  ['install', 'notStarted', null, '✖ VOICEVOX ENGINE install did not start. Run /voice-reply:setup to check.'],
  ['install', 'unreadable', 'timed out', '✖ VOICEVOX ENGINE install: could not read the progress - timed out. Run /voice-reply:setup to check.'],
  ['replace', 'unreadable', null, '✖ VOICEVOX ENGINE update: could not read the progress - no answer. Run /voice-reply:setup to check.'],
  ['replace', 'check', null, '✖ VOICEVOX ENGINE update: could not confirm the result. Run /voice-reply:setup to check.'],
  ['replace', 'unknown', null, '✖ VOICEVOX ENGINE update: could not confirm the result. Run /voice-reply:setup to check.'],
];
test('見張りが終わったときの 1 行（入れ終わったは緑、ほかは赤）', () => {
  for (const [kind, status, error, expected] of ENDS) {
    const line = L.endLine({ watch: watch(VOICEVOX_LABEL, { kind }), status, error });
    assert.equal(statusLineText(line, 0), expected);
    assert.equal(line.tone, { true: 'success', false: 'error' }[String(status === 'done')]);
  }
});

test('入れ始めの答えで、入れ始めたら見張り（もう入れている途中なら、今の state.json を見る）、何も始めなかったら 1 行を出す', () => {
  const install = (outcome, overrides = {}) => ({ type: 'install', engine: 'voicevox', outcome, problems: [], error: null, ...overrides });
  const WATCHES = [
    ['started', 'install', false],
    ['replaceStarted', 'replace', false],
    ['installing', 'install', true],
    ['replacing', 'replace', true],
  ];
  for (const [outcome, watchKind, resume] of WATCHES) assert.deepEqual(L.installStart(install(outcome), null, VOICEVOX_LABEL), { kind: 'watch', watchKind, resume });
  const LINES = [
    [install('installed'), null, '✔ VOICEVOX ENGINE 0.26.2 is already installed'],
    [install('customUrl'), null, '✖ VOICEVOX ENGINE not updated - its URL is changed by an environment variable, so this plugin leaves it as is.'],
    [install('running'), null, '✖ VOICEVOX ENGINE not installed - it is already running outside this plugin (e.g. the app).'],
    [install('portBusy'), null, '✖ VOICEVOX ENGINE not installed - another program is using its port. Close it and try again.'],
    [install('problems', { problems: ['空きが足りない。', 'メモリが足りない。'] }), null, '✖ VOICEVOX ENGINE not installed - 空きが足りない。 メモリが足りない。'],
    [install('replaceStartFailed'), null, '✖ VOICEVOX ENGINE update failed to start. Try again.'],
    [install('startFailed', { error: 'spawn node ENOENT' }), null, '✖ VOICEVOX ENGINE install failed to start - spawn node ENOENT. Try again.'],
    [install('startFailed'), null, '✖ VOICEVOX ENGINE install failed to start - unknown error. Try again.'],
    [{ type: 'error', reason: 'unknownEngine', detail: 'voicebox' }, null, '✖ Unknown engine "voicebox". Run /voice-reply:setup to see the engines.'],
    [{ type: 'list', engines: [] }, null, '✖ Engine setup: unexpected answer (list). Update the plugin and try again.'],
    [null, 'timed out', '✖ VOICEVOX ENGINE install: could not confirm the start - timed out. Run /voice-reply:setup to check.'],
    [null, null, '✖ VOICEVOX ENGINE install: could not confirm the start - no answer. Run /voice-reply:setup to check.'],
  ];
  for (const [answer, failure, expected] of LINES) {
    const start = L.installStart(answer, failure, VOICEVOX_LABEL);
    assert.equal(statusLineText(start.line, 0), expected);
  }
});

test('入れ始めたら、待っていた見張りを本当の見張りにする（頼む前の startedAt を残す。もう途中だったときは、忘れて今のものを見る）', () => {
  const pending = L.pendingWatch(VOICEVOX_LABEL, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(L.startedWatch(pending, { kind: 'watch', watchKind: 'install', resume: false }), { ...pending, pending: false });
  const resumed = L.startedWatch(pending, { kind: 'watch', watchKind: 'replace', resume: true });
  assert.deepEqual(resumed, watch(VOICEVOX_LABEL, { kind: 'replace' }));
  assert.equal('before' in resumed, false);
});

test('プロンプトの下の 1 行は、回る印 1 つのあとに途中のエンジンを並べ、そのあとに結果を並べる。どちらもなければ消す（undefined）', () => {
  const extracting = watch(AIVIS_LABEL, { progress: step('extract') });
  const downloading = watch(VOICEVOX_LABEL, { progress: download(620, 1000, 120) });
  const done = { line: L.endLine({ watch: watch(AIVIS_LABEL), status: 'done', error: null }) };
  const failed = { line: L.endLine({ watch: watch(VOICEVOX_LABEL), status: 'notStarted', error: null }) };
  const CASES = [
    [[], [], 0, undefined],
    [[downloading], [], 0, '⠋ VOICEVOX ENGINE 62% · ~2 min left'],
    [[extracting, downloading], [], 1, '⠙ AivisSpeech Engine Extracting | VOICEVOX ENGINE 62% · ~2 min left'],
    [[], [done, failed], 0, '✔ AivisSpeech Engine 1.3.1 installed | ✖ VOICEVOX ENGINE install did not start. Run /voice-reply:setup to check.'],
    [[downloading], [done], 0, '⠋ VOICEVOX ENGINE 62% · ~2 min left | ✔ AivisSpeech Engine 1.3.1 installed'],
  ];
  for (const [watches, results, tick, expected] of CASES) assert.equal(L.watchStatusText(watches, results, tick), expected);
});

test('窓の題名と横線の文字', () => {
  assert.deepEqual([L.SETUP_TITLE, L.RULE_CHAR], ['Engine setup', '─']);
});
