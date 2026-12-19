/**
 * エンジンを入れる窓の mod（hooks/setup-pane.ts。/voice-reply:setup は hooks/voice-pane.ts が受ける）のテスト: 窓を開く、一覧と説明、
 * 焦点とスクロール、Enter で何をするか、引数の読み方、プロンプトの下の 1 行の進み方と結果、読み込み直したときの見張りの始め直し、
 * 進み具合を読めなかったとき、窓の幅と印
 *   npm test
 *
 * 偽の Claude Code（test/fixtures/fake-claude-code.js）の中で、mod をそのまま動かす。setup.js は起動せず、$.process.run の答えとして、
 * このテストの偽の setup.js（fakeSetupJs()）が mod の形の答えを返す。何も落とさず、エンジンにもつながない。
 *
 * 要素の使い方を本物の Claude Code が断らないか、会話の知らせとプロンプトの下の 1 行が本物で出るかは、hooks/setup-pane.test.tsx
 * （claude plugin test）で確かめる。判断だけの関数（hooks/setup-pane-logic.ts）の細かい場合分けは、test/setup-pane-logic.test.js で確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPane, ENV } = require('./fixtures/fake-claude-code');
const { UNLOADED_COLUMNS } = require('../hooks/setup-pane-logic.ts');

const SETUP = 'voice-reply:setup';
const PANE_ARGS = { id: 'setup', title: 'Engine setup', closeOnEscape: true, rows: 20 };
/**
 * 窓の幅。一覧が届くまで（読み込み中と、読めなかったとき）は UNLOADED_COLUMNS（上限の幅で開く）。届いたあとは中身の幅で、LIST は Enter のある
 * キーの説明、エンジンが 1 つもない一覧は Enter のないキーの説明（「↑↓ to select · PgUp/PgDn to scroll · Esc to close」）
 */
const LIST_COLUMNS = 68;
const KEYS_ONLY_COLUMNS = 49;
/** 窓の本文の幅（偽の Claude Code の初期値）の横線と、キーの説明 */
const RULE = `<dim>${'─'.repeat(60)}</>`;
const KEYS = (...enter) => `<dim>${['↑↓ to select', ...enter, 'PgUp/PgDn to scroll', 'Esc to close'].join(' · ')}</>`;
/** 空の行に描く文字（pane-parts.ts の BLANK_LINE） */
const NBSP = ' ';

/** 偽のエンジン（setup.js の list の 1 つ） */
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
/** 説明の、項目名と値の行（値は文。dim なら薄い色、breakAfter はパスの区切り） */
const valueOf = (text, fields = {}) => ({ text, dim: false, breakAfter: null, ...fields });
const item = (label, ...values) => ({ kind: 'item', label, values: values.map((one) => valueOf(...[one].flat())) });
/** AivisSpeech Engine の説明（見出し、項目、箇条書きと続きの行と「- 」、パスと薄い色の行、空の値、文、コマンド） */
const AIVIS_SECTIONS = [
  { heading: '動作環境', rows: [item('OS', 'macOS 13 以降')] },
  { heading: '外部への送信', rows: [{ kind: 'bullet', text: '動作の記録', lines: [{ text: '送信するとき', bullet: false }, { text: '起動', bullet: true }] }] },
  { heading: 'インストール先', rows: [item('データ', ['/Users/user/data', { breakAfter: '/' }], ['残ります', { dim: true }])] },
  { heading: '音声', rows: [item('声', '')] },
  { heading: '手動で起動する場合', rows: [{ kind: 'text', text: 'ターミナルで' }, { kind: 'command', text: 'run-aivis --port 10101' }] },
];
const VOICEVOX_SECTIONS = [{ heading: 'ストレージの使用量', rows: [item('DL するファイル', '約 1.9 GB')] }];
/** 入っている（同じ版）AivisSpeech Engine と、入っていない VOICEVOX ENGINE */
const aivis = (overrides = {}) => engine('aivisspeech', 'AivisSpeech Engine', '1.3.1', { status: 'installed', installedVersion: '1.3.1', sections: AIVIS_SECTIONS, ...overrides });
const voicevox = (overrides = {}) => engine('voicevox', 'VOICEVOX ENGINE', '0.26.2', { sections: VOICEVOX_SECTIONS, ...overrides });
const listOf = (...engines) => ({ type: 'list', engines });
const LIST = listOf(aivis(), voicevox());

const AIVIS_LABEL = { name: 'aivisspeech', displayName: 'AivisSpeech Engine', version: '1.3.1' };
const VOICEVOX_LABEL = { name: 'voicevox', displayName: 'VOICEVOX ENGINE', version: '0.26.2' };
/** 前の回の startedAt と、頼んだあとに始まった回の startedAt */
const OLD_START = '2026-12-01T00:00:00.000Z';
const NEW_START = '2026-12-15T10:00:00.000Z';
/** state.json（progress の state） */
const runState = (status, overrides = {}) => ({
  status,
  step: 'download',
  downloaded: 620,
  total: 1000,
  startedAt: NEW_START,
  updatedAt: '2026-12-15T10:02:00.000Z',
  finishedAt: null,
  error: null,
  ...overrides,
});
/** progress の答え。engines は [label, state, replace] の並び（書かなかったエンジンは、何もしていない） */
const progressOf = (...engines) => ({
  type: 'progress',
  engines: [AIVIS_LABEL, VOICEVOX_LABEL].map((label) => ({
    ...label,
    state: null,
    replace: null,
    ...Object.fromEntries(engines.filter(([one]) => one === label).map(([, state, replace = null]) => [['state', state], ['replace', replace]]).flat()),
  })),
});
const IDLE = progressOf();
/** VOICEVOX ENGINE の前の回の失敗（頼む前の進み具合）、入れている途中（62%、残り約 2 分）、入れ終わった */
const VOICEVOX_OLD = progressOf([VOICEVOX_LABEL, runState('failed', { startedAt: OLD_START, error: '前の回' })]);
const VOICEVOX_62 = progressOf([VOICEVOX_LABEL, runState('installing')]);
const VOICEVOX_DONE = progressOf([VOICEVOX_LABEL, runState('done')]);
const installAnswer = (outcome, overrides = {}) => ({ type: 'install', engine: 'voicevox', outcome, problems: [], error: null, ...overrides });

/** 答えの文を返す（setup.js の標準出力） */
const json = (answer) => () => JSON.stringify(answer);
const fail = (message) => () => { throw new Error(message); };
/** 開くまで答えを待たせる（open() で答える） */
function gate(answer) {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { reply: () => opened.then(() => JSON.stringify(answer)), open: () => open() };
}

/**
 * 偽の setup.js（mod の形）。命令ごとに答えの文を返す関数を持つ（例外を投げれば、起動できなかった）。progress は並べた順に返し、
 * 最後のものを返し続ける。run は $.process.run の答え
 */
function fakeSetupJs(overrides = {}) {
  const js = { list: json(LIST), install: json(installAnswer('started')), progress: [json(IDLE)], ...overrides };
  const RESPONSES = {
    list: () => js.list,
    install: () => js.install,
    progress: () => {
      const next = js.progress[0];
      js.progress.splice(0, Math.min(1, js.progress.length - 1));
      return next;
    },
  };
  js.run = async (argv) => ({ exitCode: 0, stdout: await RESPONSES[argv[3]]()(), stderr: '', isStdoutTruncated: false, isStderrTruncated: false });
  return js;
}
/** setup.js に頼んだ命令（mod のあとの引数） */
const commandsOf = (pane) => pane.calls.run.map(({ argv }) => argv.slice(3).join(' '));

/** 偽の setup.js をつないだ mod を読み込み、/voice-reply:setup を打つ */
async function openSetup({ args = '', js = {}, answers = {}, screen = {} } = {}) {
  const setupJs = fakeSetupJs(js);
  const pane = await loadPane({ run: setupJs.run, ...answers });
  await pane.resize(screen);
  const result = await pane.command(SETUP, args);
  return { pane, js: setupJs, result };
}

/** LIST の一覧の行 */
const ROWS = {
  aivisspeech: '[aivisspeech] AivisSpeech Engine | <dim>1.3.1</> | <success>✔ Installed</>',
  voicevox: '[voicevox] VOICEVOX ENGINE | <dim>0.26.2</> | <dim>Not installed</>',
};
/** 説明の行（見出しは太字、見出しの間は空の行、項目は 2 桁の字下げと薄い色の項目名、続きの行は「・」の後ろの 4 桁の字下げ） */
const AIVIS_LINES = [
  '<bold>動作環境</>',
  '  <dim>OS</> | macOS 13 以降',
  NBSP,
  '<bold>外部への送信</>',
  '  ・ | 動作の記録',
  '    送信するとき',
  '    -  | 起動',
  NBSP,
  '<bold>インストール先</>',
  '  <dim>データ</> | /Users/user/data',
  '<dim>残ります</>',
  NBSP,
  '<bold>音声</>',
  `  <dim>声</> | ${NBSP}`,
  NBSP,
  '<bold>手動で起動する場合</>',
  '  ターミナルで',
  '  <bold>run-aivis --port 10101</>',
];
const VOICEVOX_LINES = ['<bold>ストレージの使用量</>', '  <dim>DL するファイル</> | 約 1.9 GB'];

// ---- 開く ----

test('/voice-reply:setup を受けて、上限の幅（UNLOADED_COLUMNS）で窓を開き、setup.js の list を頼む。一覧が届くまでは、回る印の「Loading engines…」', async () => {
  const list = gate(LIST);
  const { pane, result } = await openSetup({ js: { list: list.reply } });
  assert.deepEqual(result, {});
  assert.deepEqual(pane.calls.open, [{ ...PANE_ARGS, columns: UNLOADED_COLUMNS, focus: true }]);
  assert.deepEqual(pane.calls.run, [{ argv: ['node', '/plugin-root/scripts/setup.js', 'mod', 'list'], init: { env: ENV, timeoutMs: 30_000 } }]);
  assert.deepEqual(pane.setup.lines(), ['<dim>⠋ Loading engines…</>', RULE, '', RULE, KEYS()]);
  assert.deepEqual(pane.intervals(), [100]);
  await pane.tickEvery(100);
  assert.equal(pane.setup.lines()[0], '<dim>⠙ Loading engines…</>');
  list.open();
  await pane.settle();
  assert.deepEqual(pane.setup.lines(), [ROWS.aivisspeech, ROWS.voicevox, RULE, ...AIVIS_LINES, RULE, KEYS()]);
  // 一番上のエンジンに焦点を置き、印を止め、幅を渡し直す（焦点は求めない）。窓の外には何も出さない
  assert.deepEqual(pane.calls.focus, ['aivisspeech']);
  assert.equal(pane.timers(), 0);
  assert.deepEqual(pane.calls.open.at(-1), { ...PANE_ARGS, columns: LIST_COLUMNS });
  assert.deepEqual([pane.calls.status, pane.calls.append], [[], []]);
});

test('窓に要る版より古い Claude Code では、開かずに、スキルとフック（今までの setup.js）に任せる', async () => {
  const { pane, result } = await openSetup({ args: 'voicevox', answers: { version: () => ({ version: '2.1.338', base: '2.1.338' }) } });
  assert.deepEqual(result, { passed: { command: SETUP, args: 'voicevox' } });
  assert.deepEqual([pane.calls.open, pane.calls.run], [[], []]);
});

test('窓を置けないときは、わけを 1 行で返し、窓を閉じて、一覧を頼まない', async () => {
  const { pane, result } = await openSetup({ answers: { open: () => ({ isPlaced: false, reason: 'no-surface: nothing is attached' }) } });
  assert.deepEqual(result, { text: 'Engine setup: cannot open without a UI (e.g. claude -p).', isTextDisplayOnly: true });
  assert.deepEqual([pane.calls.close, pane.calls.run, pane.timers()], [[{ id: 'setup' }], [], 0]);
});

// [引数, 焦点を置くエンジン, 一覧の上の 1 行]
const OPEN_ARGS = [
  ['status', 'aivisspeech', null],
  ['VOICEVOX', 'voicevox', null],
  ['voicebox', 'aivisspeech', '<error>✖ Unknown engine "voicebox" - choose one below.</>'],
];
for (const [args, focused, line] of OPEN_ARGS) {
  test(`「/voice-reply:setup ${args}」は窓を開き、${focused} に焦点を置いて、その説明を出す`, async () => {
    const { pane } = await openSetup({ args });
    assert.deepEqual(pane.calls.focus, [focused]);
    const LINES = { aivisspeech: AIVIS_LINES, voicevox: VOICEVOX_LINES };
    const top = [line].filter((one) => one !== null);
    assert.deepEqual(pane.setup.lines().slice(0, top.length + 3), [...top, ROWS.aivisspeech, ROWS.voicevox, RULE]);
    assert.deepEqual(pane.setup.lines().slice(top.length + 3, top.length + 3 + LINES[focused].length), LINES[focused]);
  });
}

test('使えない形の引数は、窓を開かずに 1 行で返す', async () => {
  const { pane, result } = await openSetup({ args: 'voicevox status' });
  assert.deepEqual(result, {
    text: 'Engine setup: unknown option "voicevox status". Use no option, an engine name, or an engine name and install.',
    isTextDisplayOnly: true,
  });
  assert.deepEqual([pane.calls.open, pane.calls.run], [[], []]);
});

test('開いている窓にもう一度打つと、その窓のまま一覧を読み直す（焦点と説明は、そのまま）', async () => {
  const { pane } = await openSetup();
  await pane.setup.key('down');
  const opens = pane.calls.open.length;
  await pane.command(SETUP);
  assert.deepEqual(pane.calls.open.slice(opens), [{ ...PANE_ARGS, columns: LIST_COLUMNS, focus: true }]);
  assert.deepEqual(commandsOf(pane), ['list', 'list']);
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox']);
  assert.deepEqual(pane.setup.lines().slice(3, 3 + VOICEVOX_LINES.length), VOICEVOX_LINES);
});

test('閉じてから開き直すと、初めからやり直す（前の一覧を出さず、一番上のエンジンに焦点を置く）', async () => {
  const { pane, js } = await openSetup();
  await pane.setup.key('down');
  await pane.setup.closePane();
  const list = gate(listOf(voicevox(), aivis()));
  js.list = list.reply;
  await pane.command(SETUP);
  assert.equal(pane.setup.lines()[0], '<dim>⠋ Loading engines…</>');
  assert.deepEqual(pane.calls.open.at(-1), { ...PANE_ARGS, columns: UNLOADED_COLUMNS, focus: true });
  list.open();
  await pane.settle();
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox', 'voicevox']);
  assert.deepEqual(pane.setup.lines().slice(0, 2), [ROWS.voicevox, ROWS.aivisspeech]);
});

test('閉じて開き直したあとに、前に開いたときに頼んだ一覧が届いても出さず、今の開き方で頼んだ一覧を出す', async () => {
  const first = gate(listOf(voicevox()));
  const { pane, js } = await openSetup({ js: { list: first.reply } });
  await pane.setup.closePane();
  const second = gate(LIST);
  js.list = second.reply;
  await pane.command(SETUP);
  first.open();
  await pane.settle();
  assert.deepEqual([pane.setup.lines()[0], pane.calls.focus], ['<dim>⠋ Loading engines…</>', []]);
  second.open();
  await pane.settle();
  assert.deepEqual([pane.setup.lines().slice(0, 2), pane.calls.focus], [[ROWS.aivisspeech, ROWS.voicevox], ['aivisspeech']]);
});

test('一覧が届く前に窓を閉じたら、届いた一覧を出さず、焦点も置かない', async () => {
  const list = gate(LIST);
  const { pane } = await openSetup({ js: { list: list.reply } });
  await pane.setup.closePane();
  list.open();
  await pane.settle();
  assert.deepEqual([pane.calls.focus, pane.setup.isOpen(), pane.timers()], [[], false, 0]);
});

// [場合, list の答え, 一覧の上の 1 行]
const LIST_FAILURES = [
  ['起動できない', fail('spawn node ENOENT'), 'Engine list: could not load - spawn node ENOENT. Close and reopen.'],
  ['答えがない', () => '', 'Engine list: could not load - no answer. Close and reopen.'],
  ['データフォルダがない', json({ type: 'error', reason: 'noDataDir', detail: null }), 'Engine setup: no plugin data folder. Restart Claude Code and try again.'],
];
for (const [name, answer, line] of LIST_FAILURES) {
  test(`一覧を読めないとき（${name}）は、✖ の 1 行を出し、印を止める。窓の幅は渡し直さない（開いたときの上限の幅のまま）`, async () => {
    const { pane } = await openSetup({ js: { list: answer } });
    assert.deepEqual(pane.setup.lines(), [`<error>✖ ${line}</>`, RULE, '', RULE, KEYS()]);
    assert.deepEqual([pane.timers(), pane.calls.focus], [0, []]);
    assert.deepEqual(pane.calls.open.map(({ columns }) => columns), [UNLOADED_COLUMNS]);
  });
}

test('エンジンが 1 つもない一覧では、焦点を置かない。窓の幅は、中身の幅（キーの説明）を渡し直す', async () => {
  const { pane } = await openSetup({ js: { list: json(listOf()) } });
  assert.deepEqual([pane.setup.lines(), pane.calls.focus], [[RULE, '', RULE, KEYS()], []]);
  assert.deepEqual(pane.calls.open.map(({ columns }) => columns), [UNLOADED_COLUMNS, KEYS_ONLY_COLUMNS]);
});

// ---- 焦点とスクロール ----

test('↓ と ↑ でエンジンの行の間を動かし、説明をそのエンジンのものにして、一番上に戻す。端では動かさず、窓もスクロールさせない', async () => {
  const { pane } = await openSetup();
  assert.deepEqual(await pane.setup.key('down'), {});
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox']);
  assert.deepEqual(pane.calls.scroll, [{ in: 'setup', to: 'start' }]);
  assert.deepEqual(pane.setup.lines(), [ROWS.aivisspeech, ROWS.voicevox, RULE, ...VOICEVOX_LINES, RULE, KEYS('Enter to install')]);
  assert.deepEqual(await pane.setup.key('down'), {});
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox']);
  await pane.setup.key('up');
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox', 'aivisspeech']);
  assert.equal(pane.calls.scroll.length, 2);
});

test('続けて押した ↓ は、動かしている先から次を決める', async () => {
  const { pane } = await openSetup({ js: { list: json(listOf(aivis(), voicevox(), engine('third', 'Third', '1.0'))) } });
  await Promise.all([pane.setup.keyQuickly('down'), pane.setup.keyQuickly('down')]);
  await pane.settle();
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox', 'third']);
});

test('焦点を置けなかったら、説明は動かした先のものにするが、次の ↓ は前の焦点から決める', async () => {
  const { pane } = await openSetup();
  pane.answers.focus = () => ({ deny: 'ほかのプラグインが断った' });
  await pane.setup.key('down');
  await pane.setup.key('down');
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'voicevox', 'voicevox']);
});

test('一覧が届いたときに焦点を置けなかったら、↓ は一番上の行から決める', async () => {
  const { pane } = await openSetup({ answers: { focus: () => ({ deny: '断った' }) } });
  pane.answers.focus = () => ({});
  await pane.setup.key('down');
  assert.deepEqual(pane.calls.focus, ['aivisspeech', 'aivisspeech']);
});

test('PageUp と PageDown は、説明を 1 画面ずつスクロールさせる（ライセンスの画面と同じ action）。← と → は受け取って止める', async () => {
  const { pane } = await openSetup();
  const ACTIONS = { pageup: 'pane:pageUp', pagedown: 'pane:pageDown' };
  for (const [key, action] of Object.entries(ACTIONS)) {
    assert.deepEqual(await pane.setup.key(key), { passed: { component: 'Pane', requestId: 'setup', key, action } });
  }
  assert.deepEqual([await pane.setup.key('left'), await pane.setup.key('right')], [{}, {}]);
});

test('まだ何も描いていないときは、上下の矢印を Claude Code に渡す', async () => {
  const setupJs = fakeSetupJs();
  const pane = await loadPane({ run: setupJs.run });
  pane.stopDrawing();
  await pane.command(SETUP);
  assert.deepEqual(await pane.setup.key('down'), { passed: { component: 'Pane', requestId: 'setup', key: 'down' } });
});

test('人が焦点を動かすと（Tab、クリック）、説明をそのエンジンのものにして一番上に戻す。エンジンの行でない所と、同じエンジンでは何もしない', async () => {
  const { pane } = await openSetup();
  assert.deepEqual(await pane.setup.focusMoved('voicevox'), {});
  assert.deepEqual([pane.setup.lines().slice(3, 3 + VOICEVOX_LINES.length), pane.calls.scroll.length], [VOICEVOX_LINES, 1]);
  await pane.setup.focusMoved('voicevox');
  await pane.setup.focusMoved(undefined);
  await pane.setup.focusMoved('close-button');
  assert.deepEqual([pane.setup.lines().slice(3, 3 + VOICEVOX_LINES.length), pane.calls.scroll.length], [VOICEVOX_LINES, 1]);
  // 焦点がどこにもなくなったあとの ↓ は、一番上の行から決める
  await pane.setup.key('down');
  assert.deepEqual(pane.calls.focus.at(-1), 'aivisspeech');
});

test('ほかのプラグインに断られた焦点は、その答えを返し、説明を変えない', async () => {
  const { pane } = await openSetup();
  const denied = { deny: '断った' };
  assert.deepEqual(await pane.setup.focusMoved('voicevox', 'person', denied), denied);
  assert.deepEqual(pane.setup.lines().slice(3, 3 + AIVIS_LINES.length), AIVIS_LINES);
});

test('描く前に焦点が届いても、説明を変えない', async () => {
  const setupJs = fakeSetupJs();
  const pane = await loadPane({ run: setupJs.run });
  pane.stopDrawing();
  await pane.command(SETUP);
  await pane.setup.focusMoved('voicevox');
  assert.equal(pane.calls.scroll.length, 0);
});

// ---- 窓の幅と印 ----

test('上に開いているときは幅を渡し直さず、横に並べたときに 1 回だけ渡し直す', async () => {
  const { pane } = await openSetup({ screen: { placement: 'inline' } });
  assert.deepEqual(pane.calls.open.map(({ columns }) => columns), [UNLOADED_COLUMNS]);
  await pane.resize({ placement: 'dock' });
  await pane.resize({ rows: 30 });
  assert.deepEqual(pane.calls.open.map(({ columns }) => columns), [UNLOADED_COLUMNS, LIST_COLUMNS]);
});

test('ターミナルの幅が変わったら、同じ幅を渡し直す。幅が分からないときは渡し直さない。渡し直せなくても、窓はそのまま使える', async () => {
  const { pane } = await openSetup();
  pane.answers.open = fail('閉じている');
  await pane.resize({ viewport: { columns: 120, rows: 50 } });
  await pane.resize({ viewport: undefined });
  await pane.resize({ viewport: { columns: 90, rows: 50 } });
  assert.deepEqual(pane.calls.open.map(({ columns }) => columns), [UNLOADED_COLUMNS, LIST_COLUMNS, LIST_COLUMNS]);
  assert.equal(pane.setup.lines()[0], ROWS.aivisspeech);
});

test('本文の幅が 0 でも、横線は 1 文字描く', async () => {
  const { pane } = await openSetup({ screen: { columns: 0 } });
  assert.equal(pane.setup.lines()[2], '<dim>─</>');
});

test('Desktop と VS Code では、説明を折り返さず（画面が折り返す）、キーの説明は Enter の所だけ（なければ描かない）', async () => {
  const { pane } = await openSetup({ screen: { surface: 'desktop', columns: 20 } });
  assert.deepEqual(pane.setup.lines(), [ROWS.aivisspeech, ROWS.voicevox, '<dim>────────────────────</>', ...AIVIS_LINES, '<dim>────────────────────</>']);
  await pane.setup.focusMoved('voicevox');
  assert.equal(pane.setup.lines().at(-1), '<dim>Enter to install</>');
});

test('ターミナルでは、説明の値を、値の頭の位置からの残りの幅で折り返す（パスは区切りのすぐ後ろで）', async () => {
  const sections = [{ heading: 'h', rows: [item('a', 'あいうえおかきくけこさしす'), item('b', ['/Users/user/engines', { breakAfter: '/' }])] }];
  // 本文の幅 30 から、字下げ 2 と項目名の欄 18 を引いた 10 桁で折り返す
  const { pane } = await openSetup({ screen: { columns: 30 }, js: { list: json(listOf(voicevox({ sections }))) } });
  assert.deepEqual(pane.setup.lines().slice(2, 9), ['<bold>h</>', '  <dim>a</> | あいうえお', 'かきくけこ', 'さしす', '  <dim>b</> | /Users/', 'user/', 'engines']);
});

test('窓の中の印のコマを書けなくても、次のコマで続ける', async () => {
  const list = gate(LIST);
  const { pane } = await openSetup({ js: { list: list.reply } });
  pane.answers.set = fail('書けない');
  await pane.tickEvery(100);
  pane.answers.set = () => {};
  await pane.tickEvery(100);
  assert.equal(pane.setup.lines()[0], '<dim>⠙ Loading engines…</>');
});

test('窓を開いている間、入れている途中のエンジンがあれば印を回し、人が窓を閉じたら止める', async () => {
  const { pane } = await openSetup({ js: { list: json(listOf(aivis(), voicevox({ status: 'installing' }))), progress: [json(VOICEVOX_62)] } });
  assert.equal(pane.setup.lines()[1], '[voicevox] VOICEVOX ENGINE | <dim>0.26.2</> | <dim>⠋ Installing</>');
  await pane.tickEvery(100);
  assert.equal(pane.setup.lines()[1], '[voicevox] VOICEVOX ENGINE | <dim>0.26.2</> | <dim>⠙ Installing</>');
  assert.deepEqual(await pane.setup.closePane(), { passed: { id: 'setup' } });
  // 窓の印は止まり、プロンプトの下の 1 行の印と、進み具合を読むタイマーは残る
  assert.deepEqual(pane.intervals().sort(), [100, 2000]);
});

// ---- Enter ----

test('入っていないエンジンで Enter を押すと、窓を閉じてから入れ始め、プロンプトの下の 1 行で進み具合を見て、入れ終わったら 1 行と会話で知らせる', async () => {
  const { pane } = await openSetup({ js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62), json(VOICEVOX_DONE)] } });
  await pane.setup.key('down');
  await pane.setup.press('voicevox');
  assert.deepEqual([pane.calls.close, pane.setup.isOpen()], [[{ id: 'setup' }], false]);
  assert.deepEqual(commandsOf(pane), ['list', 'progress', 'install voicevox', 'progress']);
  assert.deepEqual(
    pane.calls.run.slice(1, 3).map(({ init }) => init.timeoutMs),
    [10_000, 30_000],
  );
  assert.deepEqual(pane.calls.status, ['⠋ VOICEVOX ENGINE Preparing', '⠋ VOICEVOX ENGINE 62% · ~2 min left']);
  assert.deepEqual(pane.intervals().sort(), [100, 2000]);
  await pane.tickEvery(100);
  assert.equal(pane.statusLine(), '⠙ VOICEVOX ENGINE 62% · ~2 min left');
  await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '✔ VOICEVOX ENGINE 0.26.2 installed');
  assert.deepEqual(pane.calls.append, [{ type: 'system', name: 'voice-reply.setup', content: [{ type: 'text', text: '✔ VOICEVOX ENGINE 0.26.2 installed' }] }]);
  assert.deepEqual([pane.timers(), pane.calls.after], [0, [60_000]]);
  // 窓を閉じているので、一覧は読み直さない。1 分たったら、結果の 1 行を消す
  assert.deepEqual(commandsOf(pane), ['list', 'progress', 'install voicevox', 'progress', 'progress']);
  await pane.later();
  assert.equal(pane.statusLine(), undefined);
});

test('頼む前と同じ回の結果（前の回の失敗）は見ず、入れる処理が書き始めるまで「Preparing」のまま待つ', async () => {
  const { pane } = await openSetup({ args: 'voicevox', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
  await pane.setup.press('voicevox');
  assert.deepEqual([pane.statusLine(), pane.calls.append], ['⠋ VOICEVOX ENGINE Preparing', []]);
  await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '⠋ VOICEVOX ENGINE 62% · ~2 min left');
});

test('入れる処理が START_WAIT_POLLS 回読むうちに書き始めなかったら、始まらなかったと知らせる', async () => {
  const { pane } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD)] } });
  for (let poll = 1; poll < 15; poll += 1) await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '✖ VOICEVOX ENGINE install did not start. Run /voice-reply:setup to check.');
  assert.equal(pane.timers(), 0);
});

test('古い版が入っているエンジンで Enter を押すと、入れ替えを始め、途中の印が消えたら一覧で版を確かめて知らせる', async () => {
  const older = aivis({ installedVersion: '1.2.0', update: 'older' });
  const replace = { from: '1.2.0', step: 'waiting', downloaded: null, total: null, startedAt: NEW_START, updatedAt: NEW_START };
  const { pane, js } = await openSetup({
    js: {
      list: json(listOf(older, voicevox())),
      install: json(installAnswer('replaceStarted', { engine: 'aivisspeech' })),
      progress: [json(IDLE), json(progressOf([AIVIS_LABEL, null, replace])), json(IDLE)],
    },
  });
  assert.equal(pane.setup.lines().at(-1), KEYS('Enter to update'));
  await pane.setup.press('aivisspeech');
  assert.equal(pane.statusLine(), '⠋ AivisSpeech Engine Waiting for the old version to stop');
  js.list = json(LIST);
  await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '✔ AivisSpeech Engine updated to 1.3.1');
  assert.deepEqual(commandsOf(pane), ['list', 'progress', 'install aivisspeech', 'progress', 'progress', 'list']);
});

test('入れ替えの途中の印が消えたあと、一覧を読めなければ、確かめられなかったと知らせる', async () => {
  const replace = { from: '1.2.0', step: 'download', downloaded: 1, total: 2, startedAt: NEW_START, updatedAt: NEW_START };
  const { pane, js } = await openSetup({
    args: 'aivisspeech install',
    js: { install: json(installAnswer('replacing', { engine: 'aivisspeech' })), progress: [json(IDLE), json(progressOf([AIVIS_LABEL, null, replace])), json(IDLE)] },
  });
  js.list = fail('timed out');
  await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '✖ AivisSpeech Engine update: could not confirm the result. Run /voice-reply:setup to check.');
});

// [場合, エンジン]
const NOTHING_TO_DO = [
  ['同じ版が入っている', aivis()],
  ['入れている途中', aivis({ status: 'installing' })],
  ['プラグインの外で動いている', aivis({ status: 'external' })],
];
for (const [name, one] of NOTHING_TO_DO) {
  test(`${name}エンジンで Enter を押しても、何もしない（窓も閉じない）`, async () => {
    const { pane } = await openSetup({ js: { list: json(listOf(one)) } });
    const runs = pane.calls.run.length;
    await pane.setup.press('aivisspeech');
    assert.deepEqual([pane.calls.close, pane.calls.run.length, pane.setup.isOpen()], [[], runs, true]);
  });
}

test('描き直す前の行のボタンを、窓を開き直したあとに押しても、何もしない', async () => {
  const { pane } = await openSetup();
  const press = pane.setup.element('Button', 'voicevox').props.onPress;
  await pane.setup.closePane();
  pane.stopDrawing();
  await pane.command(SETUP);
  await press();
  await pane.settle();
  assert.deepEqual([pane.calls.close, commandsOf(pane)], [[], ['list', 'list']]);
});

// [outcome などの答え, プロンプトの下と会話の 1 行]
const NOT_STARTED = [
  [json(installAnswer('problems', { problems: ['ディスクの空きが足りない（あと 2.1 GB 要る）。'] })), '✖ VOICEVOX ENGINE not installed - ディスクの空きが足りない（あと 2.1 GB 要る）。'],
  [json(installAnswer('installed')), '✔ VOICEVOX ENGINE 0.26.2 is already installed'],
  [json({ type: 'error', reason: 'unknownEngine', detail: 'voicevox' }), '✖ Unknown engine "voicevox". Run /voice-reply:setup to see the engines.'],
  [fail('spawn node ENOENT'), '✖ VOICEVOX ENGINE install: could not confirm the start - spawn node ENOENT. Run /voice-reply:setup to check.'],
];
for (const [answer, line] of NOT_STARTED) {
  test(`入れ始めて何も始めなかったら（${line}）、その 1 行と会話で知らせ、見張らない`, async () => {
    const { pane } = await openSetup({ args: 'voicevox install', js: { install: answer, progress: [json(VOICEVOX_OLD)] } });
    assert.deepEqual(pane.calls.status, ['⠋ VOICEVOX ENGINE Preparing', line]);
    assert.deepEqual(pane.calls.append.map(({ content }) => content[0].text), [line]);
    assert.deepEqual([pane.timers(), commandsOf(pane)], [0, ['progress', 'install voicevox']]);
    // 答えを待つ間は、1 行の印だけを回し、進み具合を読むタイマーは作らない
    assert.deepEqual(pane.calls.every, [100]);
    await pane.later();
    assert.equal(pane.statusLine(), undefined);
  });
}

test('表にない名前を打って入れ始めたときは、打った名前で知らせる', async () => {
  const { pane } = await openSetup({ args: 'voicebox install', js: { install: json({ type: 'error', reason: 'unknownEngine', detail: 'voicebox' }) } });
  assert.deepEqual(pane.calls.status, ['⠋ voicebox Preparing', '✖ Unknown engine "voicebox". Run /voice-reply:setup to see the engines.']);
});

// [場合, 頼む前の progress の答え, プロンプトの下と会話の 1 行]
const BASELINE_UNREADABLE = [
  ['起動できない', fail('timed out'), '✖ voicevox install not started: could not read the progress - timed out. Try again.'],
  ['違う種類の答え', json(LIST), '✖ voicevox install not started: could not read the progress - unexpected answer. Try again.'],
  ['使えないと答えた', json({ type: 'error', reason: 'noDataDir', detail: null }), '✖ Engine setup: no plugin data folder. Restart Claude Code and try again.'],
];
for (const [name, answer, line] of BASELINE_UNREADABLE) {
  test(`入れ始める前の進み具合を読めなかったら（${name}）、入れ始めを頼まずに、その 1 行と会話で知らせる`, async () => {
    const { pane } = await openSetup({ args: 'voicevox install', js: { progress: [answer] } });
    assert.deepEqual(commandsOf(pane), ['progress']);
    assert.deepEqual(pane.calls.status, [line]);
    assert.deepEqual(pane.calls.append.map(({ content }) => content[0].text), [line]);
    // 見張らないので、1 行の印を回すタイマーも、進み具合を読むタイマーも作らない
    assert.deepEqual(pane.calls.every, []);
    await pane.later();
    assert.equal(pane.statusLine(), undefined);
  });
}

test('会話に足せなくても、プロンプトの下の 1 行は出す', async () => {
  const { pane } = await openSetup({ args: 'voicevox install', js: { install: json(installAnswer('installed')) }, answers: { append: fail('断った') } });
  assert.equal(pane.statusLine(), '✔ VOICEVOX ENGINE 0.26.2 is already installed');
});

test('2 つ入れているときは、1 行にまとめる。入れている途中のエンジンをもう一度入れ始めても、見張りは 1 つのまま', async () => {
  const both = progressOf([AIVIS_LABEL, runState('installing', { step: 'extract' })], [VOICEVOX_LABEL, runState('installing')]);
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(IDLE), json(VOICEVOX_62)] } });
  js.install = json(installAnswer('started', { engine: 'aivisspeech' }));
  js.progress = [json(IDLE), json(both)];
  await pane.command(SETUP, 'aivisspeech install');
  assert.equal(pane.statusLine(), '⠋ VOICEVOX ENGINE 62% · ~2 min left | AivisSpeech Engine Extracting');
  js.install = json(installAnswer('installing'));
  await pane.command(SETUP, 'voicevox install');
  assert.equal(pane.statusLine(), '⠋ VOICEVOX ENGINE 62% · ~2 min left | AivisSpeech Engine Extracting');
  // 今の見張りのまま、答えを使わない（読み直しも頼まない）
  assert.deepEqual(commandsOf(pane).slice(-2), ['progress', 'install voicevox']);
  js.progress = [json(progressOf([AIVIS_LABEL, runState('installing', { step: 'extract' })], [VOICEVOX_LABEL, runState('done')]))];
  await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '⠋ AivisSpeech Engine Extracting | ✔ VOICEVOX ENGINE 0.26.2 installed');
});

test('もう入れている途中だったと答えたら、今の state.json をそのまま見る', async () => {
  const { pane } = await openSetup({
    args: 'voicevox install',
    js: { install: json(installAnswer('installing')), progress: [json(VOICEVOX_DONE)] },
  });
  assert.equal(pane.statusLine(), '✔ VOICEVOX ENGINE 0.26.2 installed');
});

// ---- 進み具合を読めなかったとき ----

// [場合, progress の答え, 1 行のわけ]
const UNREADABLE = [
  ['起動できない', fail('timed out'), 'timed out'],
  ['違う種類の答え', json(LIST), 'unexpected answer'],
  ['答えがない', () => '', 'no answer'],
];
for (const [name, answer, why] of UNREADABLE) {
  test(`進み具合を 5 回続けて読めなかったら（${name}）、見張りをやめて、わけを知らせる。4 回までは待つ`, async () => {
    const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
    js.progress = [answer];
    for (let poll = 1; poll < 5; poll += 1) await pane.tickEvery(2000);
    assert.equal(pane.statusLine(), '⠋ VOICEVOX ENGINE 62% · ~2 min left');
    await pane.tickEvery(2000);
    assert.equal(pane.statusLine(), `✖ VOICEVOX ENGINE install: could not read the progress - ${why}. Run /voice-reply:setup to check.`);
    assert.equal(pane.timers(), 0);
  });
}

test('読めたら、読めなかった回数を数え直す', async () => {
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
  js.progress = [fail('1'), fail('2'), fail('3'), fail('4'), json(VOICEVOX_62), fail('5'), fail('6'), fail('7'), fail('8'), json(VOICEVOX_62)];
  for (let poll = 0; poll < 10; poll += 1) await pane.tickEvery(2000);
  assert.equal(pane.statusLine(), '⠋ VOICEVOX ENGINE 62% · ~2 min left');
});

test('進み具合を読んでいる途中は、重ねて読まない', async () => {
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
  const slow = gate(VOICEVOX_DONE);
  js.progress = [slow.reply];
  await pane.tickEvery(2000);
  await pane.tickEvery(2000);
  assert.equal(commandsOf(pane).filter((one) => one === 'progress').length, 3);
  slow.open();
  await pane.settle();
  assert.equal(pane.statusLine(), '✔ VOICEVOX ENGINE 0.26.2 installed');
});

// ---- 窓と見張り ----

test('窓を開いたときに、ほかの所で入れている途中のエンジンがあれば、プロンプトの下の 1 行で見張る', async () => {
  const progress = { step: 'download', downloaded: 1, total: 4, startedAt: null, updatedAt: null };
  const { pane } = await openSetup({ js: { list: json(listOf(aivis(), voicevox({ status: 'installing', progress }))), progress: [json(VOICEVOX_62)] } });
  assert.deepEqual(pane.calls.status, ['⠋ VOICEVOX ENGINE 25%', '⠋ VOICEVOX ENGINE 62% · ~2 min left']);
});

test('入れ終わったときに窓が開いていれば、一覧を読み直して、状態の欄を書き換える', async () => {
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
  js.list = json(listOf(aivis(), voicevox({ status: 'installing' })));
  await pane.command(SETUP);
  assert.equal(pane.setup.lines()[1], '[voicevox] VOICEVOX ENGINE | <dim>0.26.2</> | <dim>⠋ Installing</>');
  js.list = json(listOf(aivis(), voicevox({ status: 'installed', installedVersion: '0.26.2' })));
  js.progress = [json(VOICEVOX_DONE)];
  await pane.tickEvery(2000);
  assert.equal(pane.setup.lines()[1], '[voicevox] VOICEVOX ENGINE | <dim>0.26.2</> | <success>✔ Installed</>');
  assert.equal(pane.timers(), 0);
});

test('進み具合を読めずに見張りをやめたあと、窓が開いていれば一覧を読み直すが、見張りは始め直さない。窓を開き直したら始め直す', async () => {
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { progress: [json(VOICEVOX_OLD), json(VOICEVOX_62)] } });
  js.list = json(listOf(aivis(), voicevox({ status: 'installing' })));
  await pane.command(SETUP);
  js.progress = [fail('timed out')];
  for (let poll = 0; poll < 5; poll += 1) await pane.tickEvery(2000);
  // 一覧は読み直す（入れている途中のまま）。見張らないので、1 行の印と進み具合を読むタイマーは止まったまま（窓の印だけが回る）
  assert.deepEqual(commandsOf(pane).slice(-2), ['progress', 'list']);
  assert.deepEqual(
    [pane.statusLine(), pane.intervals()],
    ['✖ VOICEVOX ENGINE install: could not read the progress - timed out. Run /voice-reply:setup to check.', [100]],
  );
  // 窓を開き直したら、一覧の入れている途中のエンジンを、また見張る
  await pane.setup.closePane();
  await pane.command(SETUP);
  assert.deepEqual(commandsOf(pane).slice(-2), ['list', 'progress']);
  assert.deepEqual(pane.intervals().sort(), [100, 100, 2000]);
});

// ---- 読み込み直したとき ----

test('読み込み直したとき（session.start）に入れている途中なら、プロンプトの下の 1 行の見張りを始め直す。ほかのプラグインの答えはそのまま返す', async () => {
  const replace = { from: '1.2.0', step: 'download', downloaded: 1, total: 2, startedAt: null, updatedAt: null };
  const setupJs = fakeSetupJs({ progress: [json(progressOf([AIVIS_LABEL, null, replace], [VOICEVOX_LABEL, runState('installing')]))] });
  const pane = await loadPane({ run: setupJs.run });
  const started = { additionalContext: 'ほかのプラグイン' };
  assert.deepEqual(await pane.sessionStart(() => started), started);
  assert.equal(pane.statusLine(), '⠋ AivisSpeech Engine 50% | VOICEVOX ENGINE 62% · ~2 min left');
  assert.deepEqual(pane.intervals().sort(), [100, 2000]);
});

// [場合, progress の答え]
const NOTHING_TO_RESUME = [
  ['入れている途中のエンジンがない', json(IDLE)],
  ['進み具合を読めない', fail('timed out')],
];
for (const [name, answer] of NOTHING_TO_RESUME) {
  test(`読み込み直したときに${name}ときは、前の読み込みが出した 1 行を消す`, async () => {
    const setupJs = fakeSetupJs({ progress: [answer] });
    const pane = await loadPane({ run: setupJs.run });
    await pane.sessionStart();
    assert.deepEqual([pane.calls.status, pane.timers()], [[undefined], 0]);
  });
}

test('読み込み直したときに見張っているものか結果があれば、1 行を消さない', async () => {
  const { pane, js } = await openSetup({ args: 'voicevox install', js: { install: json(installAnswer('installed')) } });
  js.progress = [json(IDLE)];
  await pane.sessionStart();
  assert.deepEqual(pane.calls.status, ['⠋ VOICEVOX ENGINE Preparing', '✔ VOICEVOX ENGINE 0.26.2 is already installed']);
});
