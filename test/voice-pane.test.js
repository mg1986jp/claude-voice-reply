/**
 * 声を選ぶ画面の mod（hooks/voice-pane.ts）のテスト: 描く木、キー、焦点、係に送る命令、画面の状態、会話に出す知らせ、
 * /voice-reply:toggle（画面を開かずに切り替えて 1 行を返し、指示を Claude に渡す）
 *   npm test
 *
 * 偽の Claude Code（test/fixtures/fake-claude-code.js）の中で、mod をそのまま動かす。係（scripts/voice-picker.js）は起動せず、テストが係の
 * 代わりに答える。音は鳴らさず、エンジンにも AivisHub にもつながない。
 *
 * 要素の使い方（Box や Text に渡せない props など）を本物の Claude Code が断らないかは、ここでは分からないので、
 * hooks/voice-pane.test.tsx（claude plugin test）で確かめる。あちらから起こせないもの（ui.key、mod が $.ui.focus で置く焦点）は、ここで確かめる。
 * 判断だけの関数（hooks/voice-pane-logic.ts）の細かい場合分けは、test/voice-pane-logic.test.js で確かめる。
 *
 * mod は、テストごとに読み込み直す。1 つのファイルとしてカバレッジを数えるために、Node の stripTypeScriptTypes() を使う（わけは、
 * fake-claude-code.js の頭の説明）。試験的な機能なので、このファイルを流すと、次の警告が 1 回出る（失敗ではない）。
 *   ExperimentalWarning: stripTypeScriptTypes is an experimental feature and might change at any time
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { readSpeakPrompt, readNoSpeakPrompt } = require('../scripts/lib/prompts');
const { loadPane, passed, ENV } = require('./fixtures/fake-claude-code');
const { HELPER_STOPPED_LINE, TOO_OLD_LINE } = require('../hooks/voice-pane-logic.ts');

const VOICE = 'voice-reply:voice';
const FULLVOICE = 'voice-reply:fullvoice';

/** 偽の声（キャラクター、OS の声）と、選んでいる声（まお／あまあま） */
const MAO = { uuid: 'u-mao', name: 'まお', styles: [{ id: 11, name: 'ノーマル' }, { id: 12, name: 'あまあま' }] };
const ANNA = { uuid: 'u-anna', name: 'Anna', styles: [{ id: 21, name: 'ノーマル' }] };
const KYOKO = { name: 'Kyoko', displayName: 'Kyoko', spokenName: 'Kyoko' };
const MAO_AMAAMA = { engine: 'aivisspeech', speakerUuid: 'u-mao', styleId: 12, speakerName: 'まお', styleName: 'あまあま' };

const aivis = (overrides = {}) => ({ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, ANNA], ...overrides });
/** 係の list の答え。行は [見出し AivisSpeech, まお, Anna, 見出し OS voices, Kyoko] */
const list = (overrides = {}) => ({
  type: 'list',
  enabled: true,
  current: MAO_AMAAMA,
  engines: [aivis()],
  os: { state: 'ready', voices: [KYOKO] },
  ...overrides,
});
/** エンジンの起動の途中で、キャラクターがまだいない一覧 */
const STARTING = list({ engines: [aivis({ state: 'starting', speakers: [] })] });

const WIDE_NAME = 'とても長い名前の、とても長い名前の、とても長い名前のキャラクター';
const WIDE = list({ engines: [aivis({ speakers: [{ ...MAO, name: WIDE_NAME }, ANNA] })] });
/** 一番広い行（✓ の付いた長い名前と › の行）の桁数。焦点の印 1、✓ 2、名前 64、「 (あまあま)」11、間 2、› 1 */
const WIDE_COLUMNS = 81;
const columnsOf = (pane) => pane.calls.open.map(({ columns }) => columns);

/** 偽の AivisHub の声（まだ入っていない） */
const hubVoice = (uuid, name, overrides = {}) => ({
  uuid,
  name,
  pageUrl: `https://hub.aivis-project.com/aivm-models/${uuid}`,
  size: 251_000_000,
  version: '1.0.0',
  licenseType: 'ACML 1.0',
  licenseText: null,
  nonCommercial: false,
  points: [],
  unknownCustom: false,
  styles: [{ id: 0, name: 'ノーマル', hasSample: true }],
  ...overrides,
});
/** 音声のあるスタイルとないスタイルのある声、どのスタイルにも音声のない営利目的では使えない声、全文が窓に収まらない声 */
const KOHAKU = hubVoice('h-kohaku', 'コハク', { styles: [{ id: 0, name: 'ノーマル', hasSample: true }, { id: 1, name: 'ひそひそ', hasSample: false }] });
const RIKU = hubVoice('h-riku', 'りく', { licenseType: 'ACML-NC 1.0', nonCommercial: true, styles: [{ id: 0, name: 'ノーマル', hasSample: false }] });
const LICENSE_LINES = Array.from({ length: 60 }, (_, at) => `第 ${at + 1} 条`);
const NAGAI = hubVoice('h-nagai', 'ながい', { licenseType: 'Custom', licenseText: `# 利用規約\n\n${LICENSE_LINES.join('\n')}`, points: ['クレジットを書く'] });
/** AivisHub の声も並べた一覧。行は [見出し, まお, Anna, 見出し AivisHub voices, コハク, りく, ながい, 見出し OS voices, Kyoko] */
const hubList = (overrides = {}) => list({ hub: { engine: 'aivisspeech', state: 'ready', line: null, voices: [KOHAKU, RIKU, NAGAI], ...overrides } });

/** 描く key（行の key と、一覧の中の位置） */
const KEY = {
  mao: 'speaker:aivisspeech:u-mao@1',
  anna: 'speaker:aivisspeech:u-anna@2',
  kyoko: 'os:Kyoko@4',
  normal: 'style:aivisspeech:11@0',
  amaama: 'style:aivisspeech:12@1',
  kohaku: 'hub:h-kohaku@4',
  riku: 'hub:h-riku@5',
  nagai: 'hub:h-nagai@6',
  kohakuNormal: 'hubstyle:h-kohaku:0@0',
  kohakuHiso: 'hubstyle:h-kohaku:1@1',
  rikuNormal: 'hubstyle:h-riku:0@0',
  nagaiNormal: 'hubstyle:h-nagai:0@0',
};
/** 試し聞きの命令 */
const preview = (voice) => ({ type: 'preview', voice });
const PREVIEW = {
  mao: preview({ engine: 'aivisspeech', styleId: 12 }),
  maoNormal: preview({ engine: 'aivisspeech', styleId: 11 }),
  anna: preview({ engine: 'aivisspeech', styleId: 21 }),
  kyoko: preview({ engine: 'os', osVoice: 'Kyoko' }),
  kohaku: preview({ engine: 'hub', model: 'h-kohaku', style: 0 }),
};
const STOP = { type: 'stop' };
/** 決めた声（係の save に入れるもの。まお／ノーマルと、OS の声） */
const MAO_NORMAL = { engine: 'aivisspeech', styleId: 11 };
const KYOKO_SAVED = { engine: 'os', osVoice: 'Kyoko' };
/** 声を決めたあとに会話に足す、知らせの行 */
const notice = (text) => ({ type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text }] });

/** キーの説明（一番下の行） */
const FOOTER = {
  open: '<dim>↑↓ to select · Enter to open · Esc to close</>',
  decide: '<dim>↑↓ to select · Enter to select · Esc to close</>',
  license: '<dim>Enter to agree and install · Esc to go back</>',
  unread: '<dim>↓ Scroll to the end to agree · Esc to go back</>',
  installing: '<dim>Esc to cancel</>',
};
/** 画面を開いたときの状態 */
const INITIAL = { view: { kind: 'characters' }, query: '', styleQuery: '', focusKey: null, phase: 'open', install: null, line: null, licenseRead: false };

/** Claude Code に渡したキー（答えに、渡した入力が入る）と、mod が受け取ったキー */
const passedKey = (key, change = {}) => passed({ component: 'Pane', requestId: 'voice', key, ...change });
const TAKEN = {};
const fail = (message) => () => { throw new Error(message); };

/** 画面を開いて、一覧を届ける。answers は $ の答えの差し替え（loadPane()）、screen は画面の大きさと種類 */
async function openPane({ answer = list(), command = VOICE, answers = {}, screen = {} } = {}) {
  const pane = await loadPane(answers);
  await pane.resize(screen);
  await pane.command(command);
  await pane.answer(answer);
  return pane;
}

/** スタイルの一覧（まお）を開く */
async function openStyles(options) {
  const pane = await openPane(options);
  await pane.press(KEY.mao);
  return pane;
}

/** 「‹ Back」のある画面で、どの行も 1 つ下にずれること */
const shifted = (key) => key.replace(/\d+$/, (at) => String(Number(at) + 1));

/** AivisHub の声のライセンスの画面を開く */
async function openLicense(voice = 'kohaku', { answers = {} } = {}) {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE, answers });
  await pane.press(KEY[voice]);
  await pane.press(KEY[`${voice}Normal`]);
  return pane;
}

/** AivisHub の声のライセンスの画面を、Esc と Enter の来ない画面（Desktop）で開く */
async function openDesktopLicense() {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE, screen: { surface: 'desktop' } });
  await pane.press(KEY.kohaku);
  await pane.press(shifted(KEY.kohakuNormal));
  return pane;
}

/** work をしている間に、係に送った命令（nearby を除く）と、$.ui.focus に渡した key。result は、work の答え */
async function during(pane, work) {
  const sent = pane.commands().length;
  const placed = pane.calls.focus.length;
  const result = await work();
  return { result, commands: pane.commands().slice(sent), focus: pane.calls.focus.slice(placed) };
}
const NOTHING = { commands: [], focus: [] };

/** 係の install の答え */
const installAnswer = (state, overrides = {}) => ({ type: 'install', voice: { engine: 'hub', model: 'h-kohaku', style: 0 }, state, ...overrides });
const progress = (state, downloaded) => installAnswer(state, { downloaded, total: 251_000_000 });
/** 入れ終えた答え（まお が入った） */
const installedAnswer = (overrides = {}) =>
  installAnswer('done', {
    installed: { engine: 'aivisspeech', speakerUuid: 'u-mao', speakerName: 'まお', styleId: 11 },
    name: 'まお',
    recordError: null,
    leftover: null,
    ...overrides,
  });

// ---- 開く ----

test('コマンドを受けて、中身の幅でペインを開き、開いたタブのセッションを渡して係を 1 つ起動し、一覧を頼む。一覧が届くまでは「Loading…」', async () => {
  const pane = await loadPane();
  assert.deepEqual(await pane.command(VOICE), {});
  assert.deepEqual(pane.calls.open, [{ id: 'voice', title: 'Voice picker', closeOnEscape: true, rows: 20, columns: 47, focus: true }]);
  assert.deepEqual(pane.calls.spawn, [{ argv: ['node', '/plugin-root/scripts/voice-picker.js', 'session-1'], env: ENV }]);
  assert.deepEqual(pane.calls.send, [{ token: 'helper-1', text: '{"type":"list"}\n' }]);
  assert.deepEqual(pane.state(), INITIAL);
  assert.deepEqual(pane.lines(), ['検索欄（Filter by name）', '<dim>Loading…</>', '', FOOTER.open]);
});

test('/voice-reply:fullvoice では、係の起動の引数に fullvoice を足す。セッションが分からないときは、空の文字を渡す', async () => {
  const pane = await loadPane({ hookEnv: () => ({ CLAUDE_PLUGIN_ROOT: '/plugin-root' }) });
  await pane.command(FULLVOICE);
  assert.deepEqual(pane.calls.spawn.map(({ argv }) => argv), [['node', '/plugin-root/scripts/voice-picker.js', '', 'fullvoice']]);
});

test('画面に要る版より古い Claude Code では、開かずに、版を上げる案内を 1 行で返す', async () => {
  const pane = await loadPane({ version: () => ({ version: '2.1.338', base: '2.1.338' }) });
  assert.deepEqual(await pane.command(VOICE), { text: TOO_OLD_LINE, isTextDisplayOnly: true });
  assert.deepEqual([pane.calls.open, pane.calls.spawn], [[], []]);
});

test('ペインを置けないときは、わけを 1 行で返し、ペインを閉じて、係を起動しない', async () => {
  const pane = await loadPane({ open: () => ({ isPlaced: false, reason: 'no-surface: nothing is attached' }) });
  assert.deepEqual(await pane.command(VOICE), { text: 'Voice picker: cannot open without a UI (e.g. claude -p).', isTextDisplayOnly: true });
  assert.deepEqual([pane.calls.close, pane.calls.spawn], [[{ id: 'voice' }], []]);
});

test('開いている画面に同じコマンドをもう一度打つと、その画面に焦点を移すだけ（係も、絞り込みもそのまま）', async () => {
  const pane = await openPane();
  await pane.typeInField('Anna');
  const { commands } = await during(pane, () => pane.command(VOICE));
  assert.deepEqual(commands, []);
  assert.equal(pane.calls.spawn.length, 1);
  assert.deepEqual(pane.calls.open.map(({ focus }) => focus), [true, true]);
  assert.equal(pane.state().query, 'Anna');
});

test('開いている画面に違う形のコマンドを打つと、今の係に close を送り、その係が終わってから、新しい形の係を起動する。画面は初めからやり直す', async () => {
  const pane = await openPane();
  await pane.typeInField('Anna');
  await pane.command(FULLVOICE);
  assert.deepEqual(pane.commands('helper-1').at(-1), { type: 'close' });
  assert.equal(pane.calls.spawn.length, 1, '前の係が片付けている間は、起動しない');
  assert.deepEqual([pane.state(), pane.list()], [INITIAL, null]);

  await pane.answer(list(), 'helper-1');
  assert.equal(pane.list(), null, '前の係の一覧は、新しい画面に出さない');
  await pane.answer({ type: 'done' }, 'helper-1');
  await pane.exit('helper-1');
  assert.deepEqual(pane.calls.spawn.map(({ argv }) => argv.slice(3)), [[], ['fullvoice']]);
  assert.deepEqual(pane.commands('helper-2'), [{ type: 'list' }]);
});

test('前の係が、終わる知らせなしで、新しい画面を開いたあとに終わっても、新しい画面には出さず、そのまま新しい係を起動する', async () => {
  const pane = await openPane();
  await pane.command(FULLVOICE);
  await pane.exit('helper-1');
  assert.equal(pane.state().line, null);
  assert.equal(pane.calls.spawn.length, 2);
});

test('前の係が終わるのを待っている間に画面を閉じたら、前の係に close を重ねて送らず、新しい係は起動しない', async () => {
  const pane = await openPane();
  await pane.command(FULLVOICE);
  await pane.closePane();
  await pane.exit('helper-1');
  assert.deepEqual(pane.commands('helper-1'), [{ type: 'list' }, { type: 'close' }]);
  assert.equal(pane.calls.spawn.length, 1);
});

/** 人が画面を閉じ、係が終わってから、開き直して answer の一覧を届ける */
async function reopen(pane, answer) {
  await pane.closePane();
  await pane.exit();
  await pane.command(VOICE);
  await pane.answer(answer);
}

test('閉じてから開き直すと、前に人が動かした焦点を引き継がず、選んでいる声の行に置く', async () => {
  const pane = await openPane();
  await pane.focusMoved(KEY.anna);
  assert.deepEqual((await during(pane, () => reopen(pane, list()))).focus, [KEY.mao]);
});

test('閉じてから開き直すと、前の係に頼んだものと同じでも、新しい係に近くの声を頼む', async () => {
  const pane = await openPane();
  await reopen(pane, list());
  assert.deepEqual(pane.nearby('helper-2'), pane.nearby('helper-1'));
});

const LEFT_FOCUS = {
  '焦点のあった行': (pane) => pane.focusMoved(KEY.anna),
  '動かしている途中の先': (pane) => {
    const answers = [() => new Promise(() => {})];
    pane.answers.focus = () => (answers.shift() ?? (() => ({})))();
    return pane.key('down');
  },
};
for (const [name, leave] of Object.entries(LEFT_FOCUS)) {
  test(`閉じてから開き直すと、${name}を忘れ、↓ は最初の行から始める`, async () => {
    const pane = await openPane();
    await leave(pane);
    await reopen(pane, list({ current: null }));
    assert.deepEqual((await during(pane, () => pane.key('down'))).focus, [KEY.mao]);
  });
}

test('閉じてから開き直すと、描くまでは、前に描いた一覧でキーを受けず、幅も渡し直さない', async () => {
  const pane = await openPane();
  await pane.closePane();
  await pane.exit();
  pane.stopDrawing();
  await pane.resize({ viewport: { columns: 120, rows: 50 } });
  await pane.command(VOICE);
  assert.deepEqual(await pane.key('down'), passedKey('down'));
  await pane.answer(list({ engines: [aivis({ speakers: [{ ...MAO, name: WIDE_NAME }] })] }));
  assert.deepEqual(columnsOf(pane), [47, 47], '横に並べているかは、描くまで分からない');
  await pane.startDrawing();
  assert.deepEqual(columnsOf(pane), [47, 47, WIDE_COLUMNS], '前の画面の幅と違っても、渡し直すのは 1 回だけ');
});

test('保存の途中にもう一度コマンドを打つと、初めからやり直す。前の係の保存が終わったら会話に知らせるだけで、新しい画面は閉じない', async () => {
  const pane = await openPane();
  await pane.press(KEY.kyoko);
  await pane.command(VOICE);
  assert.deepEqual(pane.state(), INITIAL);
  await pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: null }, 'helper-1');
  await pane.answer({ type: 'done' }, 'helper-1');
  await pane.exit('helper-1');
  assert.deepEqual([pane.calls.append, pane.calls.close], [[notice('Voice: Kyoko')], []]);
  assert.deepEqual(pane.commands('helper-2'), [{ type: 'list' }]);
});

test('係を起動している間に画面を閉じたら、起動した係に一覧を頼まず、すぐに close を送る。開き直すと、新しい係を起動する', async () => {
  const gate = Promise.withResolvers();
  const pane = await loadPane({ hookEnv: () => gate.promise });
  await pane.command(VOICE);
  await pane.closePane();
  gate.resolve(ENV);
  await pane.settle();
  assert.deepEqual(pane.commands(), [{ type: 'close' }]);

  await pane.command(VOICE);
  await pane.focusMoved('search');
  await pane.exit('helper-1');
  assert.deepEqual(pane.commands('helper-1'), [{ type: 'close' }], '片付けている係には、もう何も送らない');
  assert.deepEqual(pane.commands('helper-2'), [{ type: 'list' }]);
});

const START_FAILURES = { 'Error の文': new Error('ENOENT'), 'Error でない値': 'ENOENT' };
for (const [name, error] of Object.entries(START_FAILURES)) {
  test(`係を起動できなかったら 1 行で知らせ、もう一度コマンドを打つと起動し直す（${name}）`, async () => {
    const pane = await loadPane({ hookEnv: () => { throw error; } });
    await pane.command(VOICE);
    assert.deepEqual(pane.lines().slice(1, 2), ['<dim>Voice list: helper failed to start - ENOENT.</>']);
    assert.equal(pane.calls.spawn.length, 0);

    pane.answers.hookEnv = () => ENV;
    await pane.command(VOICE);
    assert.deepEqual(pane.commands(), [{ type: 'list' }], '起動できなかった係の終わりを待ち続けない');
    assert.equal(pane.state().line, null);
  });
}

// ---- 一覧を描く ----

test('一覧が届くと、見出し、キャラクター、OS の声を描き、選んでいる声の行に焦点を置く。試し聞きはせず、近くの声の用意だけを頼む', async () => {
  const pane = await openPane();
  assert.deepEqual(pane.lines(), [
    '検索欄（Filter by name）',
    '<bold>AivisSpeech</>',
    `[${KEY.mao}] <success>✓ </>まお (あまあま) | <dim>›</>`,
    `[${KEY.anna}]   Anna | <dim>›</>`,
    '<bold>OS voices</>',
    `[${KEY.kyoko}]   Kyoko | <dim></>`,
    FOOTER.open,
  ]);
  assert.deepEqual(pane.calls.focus, [KEY.mao]);
  assert.equal(pane.state().focusKey, 'speaker:aivisspeech:u-mao');
  assert.deepEqual(pane.commands(), [{ type: 'list' }]);
  assert.deepEqual(pane.nearby(), [[{ engine: 'aivisspeech', styleId: 21 }]]);
});

test('見出しに添える言葉と、エンジンの案内の行は薄い字で描く。読み上げがオフのときは、一覧の上に 1 行出す', async () => {
  const pane = await openPane({ answer: list({ enabled: false, current: null, engines: [aivis({ state: 'not-installed', speakers: [] })], os: { state: 'failed', voices: [] } }) });
  assert.deepEqual(pane.lines(), [
    '検索欄（Filter by name）',
    '<dim>Speech: off (turns on when you pick a voice)</>',
    '<bold>AivisSpeech<dim> (入っていない)</></>',
    '<dim>   Run /voice-reply:setup aivisspeech install</>',
    '<bold>OS voices<dim> (一覧を取れなかった)</></>',
    FOOTER.open,
  ]);
});

test('選んでいた声がなくなったことの 1 行（list の lostVoice）を、検索欄と一覧の間に薄い字で描き、その幅にペインを広げる', async () => {
  const lostVoice = 'Voice: 花 (ノーマル) was removed - switched to まお (ノーマル). Pick another.';
  const pane = await openPane({ answer: list({ lostVoice }) });
  assert.deepEqual(pane.lines().slice(0, 2), ['検索欄（Filter by name）', `<dim>${lostVoice}</>`]);
  assert.equal(columnsOf(pane).at(-1), 77);
  await pane.answer(list());
  assert.equal(pane.lines().includes(`<dim>${lostVoice}</>`), false, '知らせのない一覧が届いたら、消える');
});

test('ボタンの名前（label）は、描く名前と同じにする', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  const labelOf = (key) => pane.element('Button', key).props.label;
  assert.deepEqual([KEY.mao, KEY.anna, KEY.kohaku].map(labelOf), ['まお (あまあま)', 'Anna', 'コハク']);
  await pane.press(KEY.mao);
  assert.equal(labelOf(KEY.amaama), 'あまあま');
});

test('行は、名前を左、印を右の端に寄せて描き、幅が足りないときは、名前のほうを切り詰める。1 行の知らせと見出しも切り詰める', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  const boxOf = (key) => pane.element('Button', key).children[0];
  const row = { flexDirection: 'row', justifyContent: 'space-between', width: '100%' };
  assert.deepEqual([boxOf(KEY.mao).props, boxOf(KEY.kohaku).props], [row, { ...row, gap: 2 }]);
  assert.equal(boxOf(KEY.mao).children[0].props.wrap, 'truncate-end');
  const [name, marks] = boxOf(KEY.kohaku).children;
  assert.deepEqual([name.props, name.children[0].props.wrap, marks.props], [{ flexShrink: 1 }, 'truncate-end', { flexShrink: 0 }]);
  assert.equal(pane.element('Input', 'search').props.submitLabel, 'Filter');

  await pane.press(KEY.mao);
  assert.deepEqual(boxOf(KEY.normal).props, row);
  assert.equal(boxOf(KEY.normal).children[0].props.wrap, 'truncate-end');

  const notes = await openPane({ answer: list({ enabled: false, engines: [aivis({ state: 'failed', speakers: [] })] }) });
  const [, line, rows, footer] = notes.tree().children;
  assert.deepEqual([line, ...rows.children.slice(0, 2), footer].map(({ props }) => props.wrap), Array(4).fill('truncate-end'));
});

test('一覧の行だけを、ターミナルではスクロールする Box に入れる（検索欄、知らせ、キーの説明は動かない）', async () => {
  const pane = await openPane();
  const [search, rows, footer] = pane.tree().children;
  assert.deepEqual([search.type, rows.props, footer.type], ['Input', { overflowY: 'scroll', flexDirection: 'column' }, 'Text']);
  assert.equal(rows.children.length, 5);
});

test('一覧が描かれる前に届いても、ターミナルの行として、選んでいる声の行に焦点を置く', async () => {
  const pane = await loadPane();
  pane.stopDrawing();
  await pane.command(VOICE);
  await pane.answer(list());
  assert.deepEqual(pane.calls.focus, [KEY.mao]);
  assert.equal(pane.state().focusKey, 'speaker:aivisspeech:u-mao');
});

test('行が増えて位置が変わったら、人が動かした焦点を、同じ声の行に置き直す（選んでいる声の行には戻さず、試し聞きもしない）', async () => {
  const pane = await openPane();
  await pane.focusMoved(KEY.anna);
  const ZUNDA = { uuid: 'u-zunda', name: 'ずんだもん', styles: [{ id: 31, name: 'ノーマル' }] };
  const { commands, focus } = await during(pane, () => pane.answer(list({ engines: [aivis({ speakers: [ZUNDA, MAO, ANNA] })] })));
  assert.deepEqual([commands, focus], [[], ['speaker:aivisspeech:u-anna@3']]);
  assert.equal(pane.state().focusKey, 'speaker:aivisspeech:u-anna');
});

test('同じ一覧がもう一度届いても、焦点を置き直さず、近くの声も頼み直さない。焦点の近くの声だけが変わったら、頼み直す', async () => {
  const pane = await openPane();
  assert.deepEqual((await during(pane, () => pane.answer(list()))).focus, []);
  assert.equal(pane.nearby().length, 1);
  await pane.answer(list({ engines: [aivis({ speakers: [MAO, { ...ANNA, styles: [{ id: 22, name: 'ノーマル' }] }] })] }));
  assert.deepEqual(pane.nearby(), [[{ engine: 'aivisspeech', styleId: 21 }], [{ engine: 'aivisspeech', styleId: 22 }]]);
});

test('画面を閉じたあとに届いた一覧では、焦点を置かず、印も回さず、ペインも開き直さない', async () => {
  const pane = await loadPane();
  await pane.command(VOICE);
  await pane.closePane();
  await pane.answer(STARTING);
  await pane.answer(hubList());
  assert.deepEqual([pane.calls.focus, pane.timers(), pane.calls.open.length], [[], 0, 1]);
});

// ---- 印 ----

test('エンジンの起動の途中は、見出しの頭で印を回す（100 ミリ秒ごとに次のコマ）。同じ印を 2 つ回さず、そろったら止める', async () => {
  const pane = await openPane({ answer: STARTING });
  assert.equal(pane.lines()[1], '<bold><dim>⠋ </>AivisSpeech</>');
  await pane.tick();
  assert.equal(pane.lines()[1], '<bold><dim>⠙ </>AivisSpeech</>');
  await pane.answer(STARTING);
  assert.deepEqual([pane.calls.every, pane.timers()], [[100], 1]);
  await pane.answer(list());
  assert.deepEqual([pane.lines()[1], pane.timers()], ['<bold>AivisSpeech</>', 0]);
  await pane.answer(STARTING);
  assert.equal(pane.timers(), 1, '止めたあとでも、また回せる');
});

test('印のコマは、最後まで進んだら初めに戻る。書けなくても、次のコマで続ける', async () => {
  const pane = await openPane({ answer: STARTING });
  const frames = [];
  for (let turn = 0; turn < 10; turn += 1) {
    frames.push(pane.lines()[1].slice(11, 12));
    await pane.tick();
  }
  assert.equal(new Set(frames).size, 10);
  assert.equal(pane.lines()[1], '<bold><dim>⠋ </>AivisSpeech</>');
  pane.answers.set = fail('書けない');
  await pane.tick();
  pane.answers.set = () => {};
  await pane.tick();
  assert.equal(pane.lines()[1], '<bold><dim>⠙ </>AivisSpeech</>');
});

const SPINNER_STOPS = {
  '人が画面を閉じた': (pane) => pane.closePane(),
  '声を決めて、画面を閉じた': (pane) => pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: null }),
  '係が終わった': (pane) => pane.exit(),
  '違う形で開き直した': (pane) => pane.command(FULLVOICE),
};
for (const [name, stop] of Object.entries(SPINNER_STOPS)) {
  test(`${name}ら、印を止める`, async () => {
    const pane = await openPane({ answer: STARTING });
    assert.equal(pane.timers(), 1);
    await stop(pane);
    assert.equal(pane.timers(), 0);
  });
}

// ---- ペインの幅 ----

test('横に並べているときは、一覧が広くなったら、同じ id で開き直して幅を渡し直す（焦点は求めない）。幅が同じなら渡し直さない', async () => {
  const pane = await openPane({ answer: WIDE });
  assert.deepEqual(pane.calls.open.at(-1), { id: 'voice', title: 'Voice picker', closeOnEscape: true, rows: 20, columns: WIDE_COLUMNS });
  await pane.answer(WIDE);
  assert.deepEqual(columnsOf(pane), [47, WIDE_COLUMNS]);
});

test('上に開いているときは幅を渡し直さず、横に並べたときに 1 回だけ渡し直す', async () => {
  const pane = await openPane({ answer: WIDE, screen: { placement: 'inline' } });
  assert.deepEqual(columnsOf(pane), [47]);
  await pane.resize({ placement: 'dock' });
  assert.deepEqual(columnsOf(pane), [47, WIDE_COLUMNS]);
  await pane.resize({ rows: 30 });
  assert.deepEqual(columnsOf(pane), [47, WIDE_COLUMNS]);
});

test('ターミナルの幅が変わったら、同じ幅を渡し直す。上に開いているときと、幅が分からないときは渡し直さない', async () => {
  const pane = await openPane();
  await pane.resize({ viewport: { columns: 120, rows: 50 } });
  assert.deepEqual(columnsOf(pane), [47, 47]);
  await pane.resize({ viewport: undefined });
  await pane.resize({ viewport: { columns: 100, rows: 50 } });
  await pane.resize({ placement: 'inline', viewport: { columns: 90, rows: 50 } });
  assert.deepEqual(columnsOf(pane), [47, 47]);
});

const LONG_MESSAGE = 'E'.repeat(100);
/** 知らせや一覧が長くなる出来事と、そのときの一番長い行の桁数 */
const WIDENINGS = {
  '保存できなかった知らせ': {
    open: () => openPane(),
    widen: async (pane) => {
      await pane.press(KEY.kyoko);
      await pane.answer({ type: 'error', request: 'save', message: LONG_MESSAGE });
    },
    columns: 'Voice: '.length + 100,
  },
  '係のエラーの知らせ': {
    open: () => openPane(),
    widen: (pane) => pane.answer({ type: 'error', request: null, message: LONG_MESSAGE }),
    columns: 'Voice list: '.length + 100,
  },
  'ライセンスの画面の長い行': {
    open: () => openPane({ answer: hubList({ voices: [{ ...KOHAKU, licenseText: LONG_MESSAGE }] }), command: FULLVOICE }),
    widen: async (pane) => {
      await pane.press(KEY.kohaku);
      await pane.press(KEY.kohakuNormal);
    },
    columns: 100,
  },
  '声を入れられなかった知らせ': {
    open: () => openLicense(),
    widen: async (pane) => {
      await pane.key('return');
      await pane.answer({ type: 'error', request: 'install', message: LONG_MESSAGE });
    },
    columns: '✖ Install failed - '.length + 100,
  },
  '入れ終えたときの、下の行': {
    open: () => openLicense(),
    widen: async (pane) => {
      await pane.key('return');
      await pane.answer(installedAnswer({ recordError: LONG_MESSAGE }));
    },
    columns: '! Could not write the install record - .'.length + 100,
  },
};
for (const [name, { open, widen, columns }] of Object.entries(WIDENINGS)) {
  test(`${name}が今の幅より長いときは、その幅を渡し直す`, async () => {
    const pane = await open();
    await widen(pane);
    assert.equal(columnsOf(pane).at(-1), columns);
  });
}

test('長い知らせのあとで声を入れ直すと、知らせが消えた分だけ、幅を戻す', async () => {
  const pane = await openLicense();
  const { columns } = pane.calls.open.at(-1);
  await pane.key('return');
  await pane.answer({ type: 'error', request: 'install', message: LONG_MESSAGE });
  await pane.key('return');
  assert.equal(columnsOf(pane).at(-1), columns);
});

test('幅を渡し直せなくても、画面はそのまま使える', async () => {
  const pane = await openPane();
  pane.answers.open = fail('閉じている');
  await pane.resize({ viewport: { columns: 120, rows: 50 } });
  assert.deepEqual((await during(pane, () => pane.key('down'))).commands, [PREVIEW.anna]);
});

// ---- キー（焦点を動かす） ----

test('↓ で次の声に焦点を移し、その声で試し聞きして、近くの声の用意を頼む。OS の声では、キーの説明が変わる。一番下では何もしない', async () => {
  const pane = await openPane();
  assert.deepEqual(await during(pane, () => pane.key('down')), { result: TAKEN, commands: [PREVIEW.anna], focus: [KEY.anna] });
  assert.equal(pane.state().focusKey, 'speaker:aivisspeech:u-anna');
  assert.deepEqual(pane.nearby().at(-1), [{ engine: 'aivisspeech', styleId: 12 }]);
  assert.deepEqual(await during(pane, () => pane.key('down')), { result: TAKEN, commands: [PREVIEW.kyoko], focus: [KEY.kyoko] });
  assert.equal(pane.lines().at(-1), FOOTER.decide);
  assert.deepEqual(await during(pane, () => pane.key('down')), { result: TAKEN, ...NOTHING });
});

test('↑ で検索欄に戻ると、試し聞きを止める。一番上では何もしない', async () => {
  const pane = await openPane();
  assert.deepEqual(await during(pane, () => pane.key('up')), { result: TAKEN, commands: [STOP], focus: ['search'] });
  assert.deepEqual(await during(pane, () => pane.key('up')), { result: TAKEN, ...NOTHING });
});

const MOVES = {
  '↓ で動かした': { move: (pane) => pane.key('down'), focusKey: 'os:Kyoko', focus: [KEY.kyoko] },
  '文字を打った': { move: (pane) => pane.key('ま'), focusKey: 'search', focus: [] },
};
for (const [name, { move, focusKey, focus }] of Object.entries(MOVES)) {
  test(`人が${name}あとに、選んでいる声のある一覧が届いても、その声の行には移さない`, async () => {
    const pane = await openPane({ answer: STARTING });
    await move(pane);
    assert.deepEqual((await during(pane, () => pane.answer(list()))).focus, focus);
    assert.equal(pane.state().focusKey, focusKey);
  });
}

test('焦点を動かしている途中に一覧を切り替えたら、動かしている先を忘れ、新しい一覧の焦点から次を決める', async () => {
  const pane = await openPane();
  const gate = Promise.withResolvers();
  const answers = [() => gate.promise];
  pane.answers.focus = () => (answers.shift() ?? (() => ({})))();
  await pane.key('down');
  await pane.press(KEY.mao);
  assert.deepEqual((await during(pane, () => pane.key('down'))).focus, [], '選んでいるスタイルが一番下なので、動かない');
});

test('続けて押した ↓ は、動かしている先から次を決める', async () => {
  const pane = await openPane();
  const { focus } = await during(pane, async () => {
    await pane.keyQuickly('down');
    await pane.keyQuickly('down');
    await pane.settle();
  });
  assert.equal(focus.at(-1), KEY.kyoko);
  assert.deepEqual(pane.commands().at(-1), PREVIEW.kyoko);
});

const FOCUS_FAILURES = { '断られた': () => ({ deny: 'ほかの画面が使っている' }), '失敗した': fail('閉じている') };
for (const [name, focus] of Object.entries(FOCUS_FAILURES)) {
  test(`焦点を置けなかったら（${name}）、試し聞きせず、次の ↓ は前の焦点から決める`, async () => {
    const pane = await openPane();
    pane.answers.focus = focus;
    assert.deepEqual((await during(pane, () => pane.key('down'))).commands, []);
    assert.deepEqual(await during(pane, () => pane.key('down')), { result: TAKEN, commands: [], focus: [KEY.anna] });
    assert.deepEqual((await during(pane, () => pane.key('b'))).commands, [], '検索欄に置けないときも、止める命令を送らない');
  });
}

test('← と → は、行の上では受け取り、検索欄では Claude Code に渡す。PageUp と PageDown は、ライセンスの画面のほかでは、そのまま渡す', async () => {
  const pane = await openPane();
  assert.deepEqual([await pane.key('left'), await pane.key('right')], [TAKEN, TAKEN]);
  assert.deepEqual([await pane.key('pageup'), await pane.key('pagedown')], [passedKey('pageup'), passedKey('pagedown')]);
  await pane.key('up');
  assert.deepEqual([await pane.key('left'), await pane.key('right')], [passedKey('left'), passedKey('right')]);
});

test('キャラクターの一覧の Esc と Enter は、Claude Code に渡す（ペインを閉じる、焦点のボタンを押す）', async () => {
  const pane = await openPane();
  assert.deepEqual([await pane.key('escape'), await pane.key('return')], [passedKey('escape'), passedKey('return')]);
});

test('まだ何も描いていないときは、どのキーも Claude Code に渡す。焦点が動いても、試し聞きしない', async () => {
  const pane = await loadPane();
  pane.stopDrawing();
  await pane.command(VOICE);
  for (const key of ['down', 'pagedown', 'escape', 'return', 'a']) assert.deepEqual(await pane.key(key), passedKey(key));
  await pane.focusMoved('search');
  assert.deepEqual(pane.commands(), [{ type: 'list' }]);
});

// ---- 人が動かした焦点 ----

test('人が焦点を動かすと、その声で試し聞きし、声のない所では止める。ペインが入力を受け取ったときの焦点は、覚えるだけ', async () => {
  const pane = await openPane();
  assert.deepEqual(await during(pane, () => pane.focusMoved(KEY.anna)), { result: {}, commands: [PREVIEW.anna], focus: [] });
  assert.deepEqual((await during(pane, () => pane.focusMoved('search'))).commands, [STOP]);
  assert.deepEqual((await during(pane, () => pane.focusMoved(KEY.kyoko, 'plugin'))).commands, []);
  assert.equal(pane.state().focusKey, 'os:Kyoko');
  assert.deepEqual((await during(pane, () => pane.key('up'))).focus, [KEY.anna]);
});

test('焦点がどこにもなくなったら、覚えている行を消し、試し聞きはしない', async () => {
  const pane = await openPane();
  assert.deepEqual((await during(pane, () => pane.focusMoved(undefined))).commands, []);
  assert.equal(pane.state().focusKey, null);
});

test('ほかのプラグインに断られた焦点は、その答えを返し、覚えない', async () => {
  const pane = await openPane();
  const denied = { deny: 'ほかのプラグイン' };
  assert.deepEqual(await during(pane, () => pane.focusMoved(KEY.anna, 'person', denied)), { result: denied, ...NOTHING });
  assert.equal(pane.state().focusKey, 'speaker:aivisspeech:u-mao');
});

// ---- 検索欄 ----

test('行に焦点があるときに打った文字は検索欄に入り、焦点が検索欄に移って、試し聞きを止める。そのあとの文字は、検索欄に任せる', async () => {
  const pane = await openPane();
  assert.deepEqual(await during(pane, () => pane.key('a')), { result: TAKEN, commands: [STOP], focus: ['search'] });
  assert.deepEqual(pane.lines().slice(0, 1), ['検索欄（Filter by name）a']);
  assert.deepEqual(pane.buttons(), ['speaker:aivisspeech:u-anna@1']);
  assert.equal(pane.state().focusKey, 'search');
  assert.deepEqual(await pane.key('n'), passedKey('n'));
});

test('続けて打った文字は、焦点が検索欄に着く前のものも、順に検索欄に入れる', async () => {
  const pane = await openPane();
  await pane.keyQuickly('a');
  await pane.keyQuickly('n');
  await pane.settle();
  assert.equal(pane.state().query, 'an');

  const corrected = await openPane();
  await corrected.keyQuickly('a');
  assert.deepEqual(await corrected.keyQuickly('backspace'), TAKEN);
  await corrected.settle();
  assert.equal(corrected.state().query, '');
});

test('行に焦点があるときの Backspace は、検索欄の終わりの 1 文字を消す。Ctrl を押しながらの文字は、Claude Code に渡す', async () => {
  const pane = await openPane();
  await pane.typeInField('an');
  await pane.focusMoved('speaker:aivisspeech:u-anna@1');
  assert.deepEqual(await pane.key('a', { ctrl: true }), passedKey('a', { ctrl: true }));
  assert.deepEqual(await pane.key('backspace'), TAKEN);
  assert.equal(pane.state().query, 'a');
});

test('検索欄に打つと行を絞り込み、Enter で絞り込んだ最初の行に焦点を移して、その声で試し聞きする。当てはまる行がなければ「No matches」と出し、焦点は動かさず、試し聞きもしない', async () => {
  const pane = await openPane();
  await pane.typeInField('kyo');
  assert.deepEqual(pane.buttons(), ['os:Kyoko@1']);
  assert.deepEqual(await during(pane, () => pane.enterInField('kyoko')), { result: undefined, commands: [PREVIEW.kyoko], focus: ['os:Kyoko@1'] });
  assert.equal(pane.state().query, 'kyoko');
  assert.deepEqual(await during(pane, () => pane.enterInField('どこにもない')), { result: undefined, ...NOTHING });
  assert.deepEqual(pane.lines(), ['検索欄（Filter by name）どこにもない', '<dim>No matches</>', '', FOOTER.open]);
});

test('検索欄の Enter で移った先でも、焦点の近くの声を nearby で送る。焦点を置けなければ、試し聞きも nearby も送らない', async () => {
  const pane = await openPane();
  await pane.focusMoved(KEY.anna);
  const before = pane.nearby().length;
  await pane.enterInField('');
  assert.deepEqual(pane.nearby().slice(before), [[{ engine: 'aivisspeech', styleId: 21 }]], 'Anna から最初の行（まお）に移ったので、近くの声は Anna');

  const refused = await openPane();
  refused.answers.focus = () => ({ deny: 'ほかの画面が使っている' });
  const sent = refused.nearby().length;
  const { commands } = await during(refused, () => refused.enterInField('kyo'));
  assert.deepEqual([commands, refused.nearby().length], [[], sent], '焦点を置けなかった');
});

test('スタイルの一覧でも、検索欄に打つと絞り込み、Enter で最初のスタイルに焦点を移して、そのスタイルで試し聞きする。「‹ Back」のある画面でも、Back でなくスタイルに移す', async () => {
  const terminal = await openStyles();
  await terminal.typeInField('あま');
  assert.deepEqual(terminal.buttons(), ['style:aivisspeech:12@0']);
  assert.deepEqual(await during(terminal, () => terminal.enterInField('あま')), { result: undefined, commands: [PREVIEW.mao], focus: ['style:aivisspeech:12@0'] });

  const desktop = await openStyles({ screen: { surface: 'desktop' } });
  assert.deepEqual(await during(desktop, () => desktop.enterInField('')), { result: undefined, commands: [PREVIEW.maoNormal], focus: [shifted(KEY.normal)] });
});

test('検索欄に打ち始めたら、あとから届いた一覧で、選んでいる声の行に焦点を移さない', async () => {
  const pane = await openPane({ answer: STARTING });
  await pane.typeInField('ま');
  assert.deepEqual((await during(pane, () => pane.answer(list()))).focus, []);
});

// ---- スタイルの一覧 ----

test('キャラクターを押すと、鳴っている試し聞きを止めてスタイルの一覧を開き、選んでいるスタイルに焦点を置いて、その声で試し聞きする', async () => {
  const pane = await openPane();
  assert.deepEqual(await during(pane, () => pane.press(KEY.mao)), { result: undefined, commands: [STOP, PREVIEW.mao], focus: [KEY.amaama] });
  assert.deepEqual(pane.lines(), [
    '<bold>まお</>',
    ' ',
    '検索欄（Filter by style）',
    `[${KEY.normal}] ノーマル | <dim></>`,
    `[${KEY.amaama}] あまあま | <success>✓</>`,
    '<dim>↑↓ to select · Enter to select · Esc to go back</>',
  ]);
  assert.deepEqual(pane.nearby().at(-1), [{ engine: 'aivisspeech', styleId: 11 }]);
});

test('スタイルの一覧の Esc で、キャラクターの一覧の開いていた行に戻り、その声で試し聞きする。続けて押した Esc では、もう戻らない', async () => {
  const pane = await openStyles();
  assert.deepEqual(await during(pane, () => pane.key('escape')), { result: TAKEN, commands: [STOP, PREVIEW.mao], focus: [KEY.mao] });
  assert.deepEqual(pane.state().view, { kind: 'characters' });

  await pane.press(KEY.mao);
  pane.stopDrawing(); // 描き直される前に、もう一度押した
  const { commands } = await during(pane, async () => {
    await pane.key('escape');
    await pane.key('escape');
  });
  assert.deepEqual(commands, [STOP]);
  assert.deepEqual(pane.state().view, { kind: 'characters' });
});

test('焦点を置いている間に、もう一度切り替えたら、前の一覧の声では試し聞きしない', async () => {
  const pane = await openPane();
  const gate = Promise.withResolvers();
  pane.answers.focus = () => gate.promise;
  const { commands } = await during(pane, async () => {
    await pane.press(KEY.mao);
    await pane.key('escape');
    gate.resolve({});
    await pane.settle();
  });
  assert.deepEqual(commands, [STOP, STOP, PREVIEW.mao]);
  assert.deepEqual(pane.nearby(), [[{ engine: 'aivisspeech', styleId: 21 }]], '前の一覧の声の近くは、頼まない');
});

test('切り替えた一覧で焦点を置けなかったら、止めるだけで、試し聞きしない', async () => {
  const pane = await openPane({ answers: { focus: () => ({ deny: 'ほかの画面が使っている' }) } });
  assert.deepEqual((await during(pane, () => pane.press(KEY.mao))).commands, [STOP]);
});

test('Esc の来ない画面（Desktop）では、スタイルの一覧の一番上に「‹ Back」を置き、押すと戻る。矢印の先も、描いた行に合わせる', async () => {
  const pane = await openStyles({ screen: { surface: 'desktop' } });
  assert.deepEqual(pane.buttons(), ['back@0', shifted(KEY.normal), shifted(KEY.amaama)]);
  assert.equal(pane.calls.focus.at(-1), shifted(KEY.amaama));
  await pane.press('back@0');
  assert.deepEqual(pane.buttons(), [KEY.mao, KEY.anna, KEY.kyoko]);
});

// ---- 声を決める ----

test('スタイルを押すと、その声の save を送り、答えが来るまで「Saving…」と出す。続けて押しても、2 つ目は送らない', async () => {
  const pane = await openStyles();
  assert.deepEqual((await during(pane, () => pane.press(KEY.normal))).commands, [{ type: 'save', voice: MAO_NORMAL }]);
  assert.equal(pane.lines().at(-1), '<dim>Saving…</>');
  assert.deepEqual((await during(pane, () => pane.press(KEY.amaama))).commands, []);
});

test('保存の途中は、焦点を動かしても、一覧を切り替えても、一覧が届いても、係に何も送らない', async () => {
  const pane = await openPane();
  await pane.press(KEY.kyoko);
  const sent = pane.calls.send.length;
  await pane.key('down');
  await pane.press(KEY.mao);
  await pane.key('escape');
  await pane.answer(list({ engines: [aivis({ speakers: [{ ...ANNA, styles: [{ id: 22, name: 'ノーマル' }] }] })] }));
  assert.equal(pane.calls.send.length, sent);
});

test('決めた答えが届いたら、会話に知らせてペインを閉じる。done で標準入力を閉じ、係が終わったら片付ける（止まった知らせは出さない）', async () => {
  const pane = await openStyles();
  await pane.press(KEY.normal);
  await pane.answer({ type: 'save', voice: { ...MAO_NORMAL, speakerName: 'まお', styleName: 'ノーマル' }, notice: null });
  assert.deepEqual(pane.calls.append, [notice('Voice: まお (ノーマル)')]);
  assert.deepEqual(pane.calls.close, [{ id: 'voice' }]);
  assert.equal(pane.commands().at(-1).type, 'save', '係が自分で片付けるので、close は送らない');
  const opens = pane.calls.open.length;
  await pane.answer({ ...WIDE, os: { state: 'loading', voices: [] } });
  assert.deepEqual([pane.calls.open.length, pane.timers()], [opens, 0], '閉じたあとに一覧が届いても、開き直さず、印も回さない');

  await pane.answer({ type: 'done' });
  assert.deepEqual([pane.calls.end, pane.calls.closeHelper], [['helper-1'], []]);
  await pane.exit();
  assert.deepEqual(pane.calls.closeHelper, ['helper-1']);
  assert.equal(pane.state().line, null);
});

test('読み上げをオンにしたときは、その知らせの行と、次の返事のときに Claude が読む要約の指示も足す', async () => {
  const pane = await openPane();
  await pane.press(KEY.kyoko);
  await pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: 'Speech: off → on', prompt: '要約の指示' });
  assert.deepEqual(pane.calls.append, [
    notice('Voice: Kyoko'),
    notice('Speech: off → on'),
    { type: 'user', content: [{ type: 'text', text: '要約の指示' }] },
  ]);
});

test('会話に知らせも要約の指示も足せなくても、ペインを閉じ、そのあとの答えも受ける', async () => {
  const pane = await openPane({ answers: { append: fail('足せない') } });
  await pane.press(KEY.kyoko);
  await pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: null, prompt: '要約の指示' });
  assert.deepEqual(pane.calls.close, [{ id: 'voice' }]);
  await pane.answer({ type: 'cleanup', kept: null, restartFailed: 'AivisSpeech Engine' });
  await pane.answer({ type: 'done' });
  assert.deepEqual(pane.calls.end, ['helper-1']);
});

test('会話に知らせの 1 行を足せなくても、次の行は足してみる（順番は変えない）', async () => {
  const added = [];
  const refuse = fail('足せない');
  const add = (message) => added.push(message.content[0].text);
  // [説明, 断る行の頭, 会話に入る行の頭]
  const cases = [
    ['1 行目だけ断る', 'Old voices', ['Voice', 'Engine']],
    ['2 行目だけ断る', 'Engine', ['Voice', 'Old voices']],
    ['断らない', null, ['Voice', 'Old voices', 'Engine']],
  ];
  const headingOf = (text) => text.split(':')[0];
  for (const [label, refused, headings] of cases) {
    added.length = 0;
    const append = ({ message }) => h.lookup({ [refused]: refuse }, headingOf(message.content[0].text), add)(message);
    const pane = await openPane({ answers: { append } });
    await pane.press(KEY.kyoko);
    await pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: null });
    await pane.answer({ type: 'cleanup', kept: { names: ['花'], reason: 'reading', detail: null }, restartFailed: 'AivisSpeech Engine' });
    assert.deepEqual(added.map(headingOf), headings, label);
    assert.deepEqual(pane.calls.append.map(({ content }) => headingOf(content[0].text)), ['Voice', 'Old voices', 'Engine'], `${label}: どの行も 1 回ずつ、順に試す`);
  }
});

test('声を決めたあとの片付けがうまくいかなかったら（cleanup）、画面を閉じたあとでも、会話に 1 行ずつ足す。画面は開き直さない', async () => {
  const pane = await openPane();
  await pane.press(KEY.kyoko);
  await pane.answer({ type: 'save', voice: KYOKO_SAVED, notice: null });
  const opens = pane.calls.open.length;
  await pane.answer({ type: 'cleanup', kept: { names: ['花', '空'], reason: 'reading', detail: null }, restartFailed: 'AivisSpeech Engine' });
  assert.deepEqual(pane.calls.append, [
    notice('Voice: Kyoko'),
    notice('Old voices: kept 花, 空 - another reply is still being read. Will retry next time you pick a voice.'),
    notice('Engine: could not restart AivisSpeech Engine - it did not come back up. It starts again on your next message; if not, run /voice-reply:setup status.'),
  ]);
  assert.deepEqual([pane.calls.open.length, pane.calls.close, pane.state().line], [opens, [{ id: 'voice' }], null]);
});

test('保存できなかったら、ペインを開いたまま 1 行で知らせ、続けて決められる', async () => {
  const pane = await openPane();
  await pane.press(KEY.kyoko);
  await pane.answer({ type: 'error', request: 'save', message: 'EACCES' });
  assert.deepEqual([pane.lines()[1], pane.lines().at(-1)], ['<dim>Voice: EACCES</>', FOOTER.open]);
  assert.deepEqual(pane.calls.close, []);
  await pane.press(KEY.kyoko);
  assert.deepEqual(pane.commands().at(-1), { type: 'save', voice: KYOKO_SAVED });
  assert.equal(pane.state().line, null);
});

test('保存を待っている間に人が画面を閉じたら、保存が終わっても閉じ直さず、保存できなかったと届いたら、係に close を送って片付けさせる', async () => {
  const saved = await openPane();
  await saved.press(KEY.kyoko);
  await saved.closePane();
  assert.equal(saved.commands().at(-1).type, 'save', '保存の途中は、close を送らない');
  await saved.answer({ type: 'save', voice: KYOKO_SAVED, notice: null });
  assert.deepEqual([saved.calls.append, saved.calls.close], [[notice('Voice: Kyoko')], []]);

  const failed = await openPane();
  await failed.press(KEY.kyoko);
  await failed.closePane();
  await failed.answer({ type: 'error', request: 'save', message: 'EACCES' });
  assert.deepEqual(failed.commands().at(-1), { type: 'close' });
  assert.equal(failed.state().line, null);
});

// ---- 画面を閉じる、係が終わる ----

test('人が画面を閉じたら、Claude Code に閉じさせてから、係に close を 1 回だけ送る', async () => {
  const pane = await openPane();
  const order = [];
  pane.answers.send = () => { order.push('close を送る'); };
  assert.deepEqual(await pane.closePane((e) => { order.push('閉じる'); return passed(e); }), passed({ id: 'voice' }));
  assert.deepEqual(order, ['閉じる', 'close を送る']);
  await pane.closePane();
  assert.deepEqual(pane.commands().filter(({ type }) => type === 'close').length, 1);
});

const HELPER_ENDS = { '終わった': (pane) => pane.exit(), '読めなくなった': (pane) => pane.breakOutput() };
for (const [name, end] of Object.entries(HELPER_ENDS)) {
  test(`係が done を返さずに${name}ら、1 行で知らせて係を片付ける。そのあとは、係に何も送らない`, async () => {
    const pane = await openPane();
    await end(pane);
    assert.equal(pane.lines()[1], `<dim>${HELPER_STOPPED_LINE}</>`);
    assert.deepEqual(pane.calls.closeHelper, ['helper-1']);
    const { commands } = await during(pane, async () => {
      await pane.key('down');
      await pane.press(KEY.mao);
      await pane.press(KEY.normal);
      await pane.closePane();
    });
    assert.deepEqual(commands, []);
  });
}

test('係が done を返さずに終わったときに、画面の状態を書けなくても（読み込み直したあとなど）、受け止めない失敗を残さず、係を片付ける', async () => {
  const pane = await openPane();
  pane.answers.set = fail('$.state.set refused');
  await pane.exit();
  assert.deepEqual(pane.calls.closeHelper, ['helper-1']);
});

test('係が一覧を出せないときは 1 行で知らせ（あとのものに書き換える）、そのあと係が終わっても、その 1 行を残す', async () => {
  const pane = await loadPane();
  await pane.command(VOICE);
  await pane.answer({ type: 'error', request: null, message: 'first' });
  await pane.answer({ type: 'error', request: null, message: 'no data folder' });
  await pane.exit();
  assert.equal(pane.state().line, 'Voice list: no data folder');
});

test('閉じた画面の係のエラーと、途中で終わったことは、画面の状態に書かない', async () => {
  const pane = await openPane();
  await pane.closePane();
  await pane.answer({ type: 'error', request: null, message: 'no data folder' });
  await pane.exit();
  assert.equal(pane.state().line, null);
});

test('係の答えは、行が分かれて届いても 1 行として読む。標準エラー、読めない行、試し聞きの答えは、画面に出さない', async () => {
  const pane = await loadPane();
  await pane.command(VOICE);
  const before = pane.lines();
  await pane.output({ stream: 'stderr', text: `${JSON.stringify(list())}\n` });
  await pane.output({ stream: 'stdout', base64: '' });
  await pane.output({ stream: 'stdout', text: '読めない行\n' });
  await pane.answer({ type: 'preview', voice: MAO_NORMAL, result: 'failed' });
  assert.deepEqual(pane.lines(), before);

  const line = `${JSON.stringify(list())}\n`;
  await pane.output({ stream: 'stdout', text: line.slice(0, 40) });
  assert.equal(pane.list(), null);
  await pane.output({ stream: 'stdout', text: line.slice(40) });
  assert.deepEqual(pane.buttons(), [KEY.mao, KEY.anna, KEY.kyoko]);
});

test('係に送れない、標準入力を閉じられない、片付けられないときも、画面はそのまま使える', async () => {
  const pane = await openPane({ answers: { send: fail('終わっている'), end: fail('終わっている'), closeHelper: fail('終わっている') } });
  await pane.press(KEY.mao);
  assert.deepEqual(pane.buttons(), [KEY.normal, KEY.amaama]);
  await pane.answer({ type: 'done' });
  await pane.exit();
  assert.deepEqual([pane.calls.end, pane.calls.closeHelper], [['helper-1'], ['helper-1']]);
  assert.equal(pane.state().line, null);
});

// ---- AivisHub の声 ----

test('AivisHub の声は、右に印（薄い字と、営利目的では使えないの黄色）と › を描く。音声のない声では、焦点が来ても試し聞きを止めるだけ', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  assert.deepEqual(pane.lines().slice(4, 8), [
    '<bold>AivisHub voices<dim> (DL された回数の多い順)</></>',
    `[${KEY.kohaku}]   コハク | <dim>›</>`,
    `[${KEY.riku}]   りく | <dim>試し聞きなし </><warning>営利目的では使えない </><dim>›</>`,
    `[${KEY.nagai}]   ながい | <dim>条件あり </><dim>›</>`,
  ]);
  assert.deepEqual((await during(pane, () => pane.focusMoved(KEY.kohaku))).commands, [PREVIEW.kohaku]);
  assert.deepEqual((await during(pane, () => pane.key('down'))).commands, [STOP]);
});

test('AivisHub の声を押すと、スタイルの一覧（音声のないスタイルに印）と声の情報を開き、音声のあるスタイルで試し聞きする', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  assert.deepEqual(await during(pane, () => pane.press(KEY.kohaku)), { result: undefined, commands: [STOP, PREVIEW.kohaku], focus: [KEY.kohakuNormal] });
  assert.deepEqual(pane.lines(), [
    '<bold>コハク</>',
    ' ',
    '検索欄（Filter by style）',
    `[${KEY.kohakuNormal}] ノーマル | <dim></>`,
    `[${KEY.kohakuHiso}] ひそひそ | <dim>試し聞きなし</>`,
    ' ',
    'Size: ~251 MB (v1.0.0)',
    'License: ACML 1.0',
    '<dim>↑↓ to preview · Enter to view license · Esc to go back</>',
  ]);
});

test('音声のない声のスタイルの一覧では、止めるだけで試し聞きしない。営利目的では使えないことは、黄色で描く', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  assert.deepEqual(await during(pane, () => pane.press(KEY.riku)), { result: undefined, commands: [STOP], focus: [KEY.rikuNormal] });
  assert.ok(pane.lines().includes('<warning>営利目的では使えない</>'));
});

test('スタイルを押すとライセンスの画面を開き、一番上を見せる。焦点に入る行がないので、焦点は置かず、試し聞きを止めるだけ。Esc で戻る', async () => {
  const pane = await openPane({ answer: hubList(), command: FULLVOICE });
  await pane.press(KEY.kohaku);
  assert.deepEqual(await during(pane, () => pane.press(KEY.kohakuNormal)), { result: undefined, commands: [STOP], focus: [] });
  assert.deepEqual(pane.calls.scroll, [{ in: 'voice', to: 'start' }]);
  assert.deepEqual(pane.lines(), [
    '<bold>コハク／ノーマル</>',
    ' ',
    'License: ACML 1.0',
    'Full text on AivisHub:',
    'https://hub.aivis-project.com/aivm-models/h-kohaku',
    FOOTER.license,
  ]);
  assert.deepEqual(await during(pane, () => pane.key('escape')), { result: TAKEN, commands: [STOP, PREVIEW.kohaku], focus: [KEY.kohakuNormal] });

  await pane.focusMoved('search');
  await pane.press(KEY.kohakuNormal);
  assert.deepEqual(await pane.key('left'), TAKEN, '前の一覧の検索欄の焦点を引き継がない');
});

test('一番上を見せられなくても、ライセンスの画面は開く', async () => {
  const pane = await openLicense('kohaku', { answers: { scroll: fail('閉じている') } });
  assert.equal(pane.state().view.kind, 'hubLicense');
});

test('ライセンスの全文は、見出しを太字にし、ターミナルでは本文の幅で折り返す。ほかの画面では、画面に折り返しを任せる', async () => {
  const WRAPPED = hubVoice('h-kohaku', 'コハク', { licenseText: `# 規約\n${'あ'.repeat(25)}` });
  const answer = hubList({ voices: [WRAPPED] });
  const terminal = await openPane({ answer, command: FULLVOICE, screen: { columns: 40 } });
  await terminal.press(KEY.kohaku);
  await terminal.press(KEY.kohakuNormal);
  assert.deepEqual(terminal.lines().slice(2, 5), ['<bold>規約</>', 'あ'.repeat(20), 'あ'.repeat(5)]);

  const desktop = await openPane({ answer, command: FULLVOICE, screen: { columns: 40, surface: 'desktop' } });
  await desktop.press(KEY.kohaku);
  await desktop.press(shifted(KEY.kohakuNormal));
  assert.deepEqual(desktop.lines().slice(3, 5), ['<bold>規約</>', 'あ'.repeat(25)]);
});

// ---- ライセンスの画面を読む ----

const SCROLLS = { up: 'pane:scrollUp', down: 'pane:scrollDown', pageup: 'pane:pageUp', pagedown: 'pane:pageDown' };
test('ライセンスの画面では、↑↓ と PageUp、PageDown を、スクロールに差し替えて渡す。打った文字は、そのまま渡す', async () => {
  const pane = await openLicense();
  for (const [key, action] of Object.entries(SCROLLS)) assert.deepEqual(await pane.key(key), passedKey(key, { action }));
  assert.deepEqual(await pane.key('a'), passedKey('a'));
});

/** 窓の一番下（中身は 64 行、窓は 20 行。loadPane() の windowMoved()） */
const END = 44;
const windowInput = (offset, kind = 'person') => ({ component: 'Pane', requestId: 'voice', offset, bodyRows: 20, contentRows: 64, origin: { kind } });

test('全文が窓に収まらないときは、一番下まで読むまで Enter で入れない。人が一番下まで動かしたら入れられる', async () => {
  const pane = await openLicense('nagai');
  assert.equal(pane.lines().at(-1), FOOTER.unread);
  assert.deepEqual(await during(pane, () => pane.key('return')), { result: TAKEN, ...NOTHING });
  assert.deepEqual(await pane.windowMoved(END), passed(windowInput(END)));
  assert.deepEqual([pane.state().licenseRead, pane.lines().at(-1)], [true, FOOTER.license]);
  assert.deepEqual((await during(pane, () => pane.key('return'))).commands, [{ type: 'install', voice: { engine: 'hub', model: 'h-nagai', style: 0 } }]);
});

const DENIED = { deny: 'ほかのプラグイン' };
const UNREAD_MOVES = {
  '途中まで動かした': { offset: END - 1, kind: 'person', next: undefined, result: passed(windowInput(END - 1)) },
  'mod が動かした': { offset: END, kind: 'plugin', next: undefined, result: passed(windowInput(END, 'plugin')) },
  'ほかのプラグインに止められた': { offset: END, kind: 'person', next: () => DENIED, result: DENIED },
};
for (const [name, { offset, kind, next, result }] of Object.entries(UNREAD_MOVES)) {
  test(`${name}ときは、読んだことにせず、窓の答えをそのまま返す`, async () => {
    const pane = await openLicense('nagai');
    assert.deepEqual(await pane.windowMoved(offset, kind, next), result);
    assert.equal(pane.state().licenseRead, false);
  });
}

test('読んだ印は 1 回だけ書く。ほかの一覧の窓では書かない。書けなくても、窓は止めず、動かし直すと書ける', async () => {
  const pane = await openLicense('nagai');
  const writes = [];
  pane.answers.set = (ref) => { writes.push(ref.key); throw new Error('書けない'); };
  assert.deepEqual(await pane.windowMoved(END), passed(windowInput(END)));
  pane.answers.set = (ref) => { writes.push(ref.key); };
  await pane.windowMoved(END);
  await pane.windowMoved(END);
  assert.deepEqual(writes, ['pane', 'pane']);

  const characters = await openPane();
  characters.answers.set = (ref) => { writes.push(ref.key); };
  await characters.windowMoved(END);
  assert.equal(writes.length, 2);
});

test('まだ何も描いていないときの窓の動きは、そのまま渡す', async () => {
  const pane = await loadPane();
  pane.stopDrawing();
  await pane.command(FULLVOICE);
  assert.deepEqual(await pane.windowMoved(END), passed(windowInput(END)));
  assert.equal(pane.state().licenseRead, false);
});

// ---- 声を入れる ----

test('ライセンスの画面の Enter で install を送り、状態の行をキーの説明のすぐ下に出して、段が進むたびに書き換える（印も回す）', async () => {
  const pane = await openLicense();
  assert.deepEqual(await during(pane, () => pane.key('return')), {
    result: TAKEN,
    commands: [{ type: 'install', voice: { engine: 'hub', model: 'h-kohaku', style: 0 } }],
    focus: [],
  });
  assert.deepEqual(pane.lines().slice(-2), [FOOTER.installing, '<dim>⠋ Downloading 0 MB / 251 MB</>']);
  assert.equal(pane.timers(), 1);
  await pane.tick();
  await pane.answer(progress('downloading', 120_000_000));
  assert.equal(pane.lines().at(-1), '<dim>⠙ Downloading 120 MB / 251 MB</>');
  await pane.answer(progress('installing', 251_000_000));
  assert.deepEqual(pane.lines().slice(-2), ['<dim>Installing… (cannot cancel)</>', '<dim>⠙ Installing to engine (cannot cancel)</>']);
});

test('入れ終えたら、エンジンの声のスタイルの一覧に移り、緑の ✔ の行を見出しの下に出す。焦点を置いた声で試し聞きし、印を止める。続けて決められる', async () => {
  const pane = await openLicense();
  await pane.key('return');
  assert.deepEqual(await during(pane, () => pane.answer(installedAnswer({ recordError: 'EACCES' }))), {
    result: undefined,
    commands: [STOP, PREVIEW.maoNormal],
    focus: [KEY.normal],
  });
  assert.deepEqual(pane.lines().slice(0, 5), [
    '<bold>まお</>',
    ' ',
    '<success>✔ Installed まお (Enter to select)</>',
    '<warning>! Could not write the install record - EACCES.</>',
    ' ',
  ]);
  assert.equal(pane.timers(), 0);
  await pane.press(KEY.normal);
  assert.deepEqual(pane.commands().at(-1), { type: 'save', voice: MAO_NORMAL });
});

test('入れ終えたスタイルがまだ一覧にないときは、焦点を置かず、試し聞きも、近くの声の用意も頼まない', async () => {
  const pane = await openLicense();
  await pane.key('return');
  const answer = installedAnswer({ installed: { engine: 'aivisspeech', speakerUuid: 'u-mao', speakerName: 'まお', styleId: 99 } });
  const nearby = pane.nearby().length;
  assert.deepEqual(await during(pane, () => pane.answer(answer)), { result: undefined, commands: [STOP], focus: [] });
  assert.deepEqual([pane.buttons(), pane.nearby().length], [[KEY.normal, KEY.amaama], nearby]);
});

test('入れ終えた声がエンジンの一覧に見つからなかったときは、キャラクターの一覧の検索欄に移って知らせる。そのあとの一覧で、選んでいる声の行には移さない', async () => {
  const pane = await openLicense();
  await pane.key('return');
  assert.deepEqual((await during(pane, () => pane.answer(installedAnswer({ installed: null })))).focus, ['search']);
  assert.deepEqual(pane.lines().slice(0, 4), [
    '<success>✔ Installed まお (Enter to select)</>',
    '<warning>! Not in the voice list. Reopen.</>',
    '\u00a0',
    '検索欄（Filter by name）',
  ]);
  assert.deepEqual((await during(pane, () => pane.answer(hubList()))).focus, []);
});

test('描き直される前に続けて押した Enter では、install を 1 回だけ送る', async () => {
  const pane = await openLicense();
  pane.stopDrawing();
  const { commands } = await during(pane, async () => {
    await pane.key('return');
    await pane.key('return');
  });
  assert.deepEqual(commands.map(({ type }) => type), ['install']);
});

test('DL している途中の Esc は、戻らずに cancel を送る。エンジンに渡している間の Esc は、受け取って何もしない', async () => {
  const pane = await openLicense();
  await pane.key('return');
  assert.deepEqual(await during(pane, () => pane.key('escape')), { result: TAKEN, commands: [{ type: 'cancel' }], focus: [] });
  assert.equal(pane.state().view.kind, 'hubLicense');
  await pane.answer(progress('installing', 251_000_000));
  assert.deepEqual(await during(pane, () => pane.key('escape')), { result: TAKEN, ...NOTHING });
});

const INSTALL_RESULTS = {
  '取り消した': { answer: installAnswer('cancelled', { leftover: null }), lines: ['<error>✖ Cancelled</>'] },
  '失敗した': {
    answer: installAnswer('failed', { reason: 'download', message: 'HTTP 429. Retry in 30s.', recordError: null, leftover: '/hub/a.part' }),
    lines: ['<error>✖ Download failed - HTTP 429. Retry in 30s.</>', '<warning>! Could not remove the partial file - /hub/a.part. Remove it manually.</>'],
  },
  '係に断られた': { answer: { type: 'error', request: 'install', message: 'Already installing.' }, lines: ['<error>✖ Install failed - Already installing.</>'] },
};
for (const [name, { answer, lines }] of Object.entries(INSTALL_RESULTS)) {
  test(`声を入れるのを${name}ら、ライセンスの画面のまま赤の ✖ の行を出し、印を止める。もう一度 Enter で入れ直せる`, async () => {
    const pane = await openLicense();
    await pane.key('return');
    await pane.answer(answer);
    assert.deepEqual(pane.lines().slice(-1 - lines.length), [FOOTER.license, ...lines]);
    assert.equal(pane.timers(), 0);
    assert.equal((await during(pane, () => pane.key('return'))).commands[0].type, 'install');
  });
}

test('入れていないときの install の答え（取り消したあとに届いたもの）は、画面に出さない', async () => {
  const pane = await openLicense();
  await pane.answer(progress('downloading', 1));
  await pane.answer(installedAnswer());
  assert.deepEqual([pane.state().view.kind, pane.state().install], ['hubLicense', null]);
});

test('声を入れている途中に人が画面を閉じたら、係に close を送り、そのあとの答えは画面に出さない', async () => {
  const pane = await openLicense();
  await pane.key('return');
  assert.deepEqual((await during(pane, () => pane.closePane())).commands, [{ type: 'close' }]);
  const before = pane.state();
  assert.deepEqual((await during(pane, () => pane.key('escape'))).commands, [], '閉じたあとは、取り消しも送らない');
  await pane.answer(progress('downloading', 1));
  await pane.answer(installAnswer('cancelled', { leftover: null }));
  await pane.answer({ type: 'error', request: 'install', message: 'Already installing.' });
  assert.deepEqual(pane.state(), before);
});

test('声を入れている途中に係が終わったら、進み具合を消して知らせ、印を止める', async () => {
  const pane = await openLicense();
  await pane.key('return');
  await pane.exit();
  assert.deepEqual([pane.state().phase, pane.state().install, pane.state().line], ['open', null, HELPER_STOPPED_LINE]);
  assert.equal(pane.timers(), 0);
});

test('ライセンスの画面で人が画面を閉じたあとに Enter が届いても、入れ始めない', async () => {
  const pane = await openLicense();
  await pane.closePane();
  assert.deepEqual((await during(pane, () => pane.key('return'))).commands, []);
  assert.equal(pane.state().phase, 'open');
});

test('係が終わったあとは、Enter でも、描き直される前の Esc でも、係に何も送らない', async () => {
  const ended = await openLicense();
  await ended.exit();
  assert.deepEqual(await during(ended, () => ended.key('return')), { result: TAKEN, ...NOTHING });
  assert.equal(ended.state().phase, 'open');

  const installing = await openLicense();
  await installing.key('return');
  installing.stopDrawing(); // 係が終わったことが描かれる前に押した
  await installing.exit();
  assert.deepEqual(await during(installing, () => installing.key('escape')), { result: TAKEN, ...NOTHING });
});

test('Enter の来ない画面（Desktop）では、全文の一番下の「Agree and install」で入れ、「‹ Back」で取り消す。渡している間と、ほかのボタンは何もしない', async () => {
  const pane = await openDesktopLicense();
  assert.deepEqual(pane.lines().slice(2, -1), [
    '[back@0] ‹ Back | <dim></>',
    'License: ACML 1.0',
    'Full text on AivisHub:',
    'https://hub.aivis-project.com/aivm-models/h-kohaku',
    '[install@4] Agree and install | <dim></>',
  ]);
  assert.deepEqual((await during(pane, () => pane.press('install@4'))).commands, [{ type: 'install', voice: { engine: 'hub', model: 'h-kohaku', style: 0 } }]);
  assert.deepEqual((await during(pane, () => pane.press('install@4'))).commands, []);
  assert.deepEqual((await during(pane, () => pane.press('back@0'))).commands, [{ type: 'cancel' }]);
  await pane.answer(progress('installing', 251_000_000));
  assert.deepEqual((await during(pane, () => pane.press('back@0'))).commands, []);
  assert.equal(pane.state().view.kind, 'hubLicense');
});

// ---- 読み上げのオン・オフ（/voice-reply:toggle。#102） ----

const TOGGLE = 'voice-reply:toggle';
/** toggle.js が書いた答え（$.process.run の答え） */
const ranToggle = (stdout) => () => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false });
/** toggle.js の結果（ToggleResult）を書いて終わった */
const toggled = (result) => ranToggle(JSON.stringify(result));
/** コマンドの出力の 1 行（Claude には渡らない） */
const shown = (text) => ({ text, isTextDisplayOnly: true });
/** 次の返事のときに Claude が読む知らせ */
const toClaude = (text) => ({ type: 'user', content: [{ type: 'text', text }] });
const CANNOT_CONFIRM = (message) => `Voice: could not confirm the switch - ${message}. Run /voice-reply:toggle on or /voice-reply:toggle off.`;

test('/voice-reply:toggle を受けて、toggle.js を mod の形で起動し、打った引数をそのまま渡す。画面は開かず、係も起動しない', async () => {
  const pane = await loadPane({ run: toggled({ outcome: 'switched', enabled: false, detail: null, prompt: '要約は付けなくてよい' }) });
  assert.deepEqual(await pane.command(TOGGLE, ' OFF '), shown('Voice: off'));
  assert.deepEqual(pane.calls.run, [
    { argv: ['node', '/plugin-root/scripts/toggle.js', 'mod'], init: { env: ENV, stdin: '{"command_args":" OFF "}', timeoutMs: 10_000 } },
  ]);
  assert.deepEqual([pane.calls.open, pane.calls.spawn, pane.state()], [[], [], undefined], '画面を開かず、画面の状態も作らない');
});

test('切り替えの結果ごとに 1 行を返し、指示があれば、次の返事のときに Claude が読む知らせとして渡す', async () => {
  // [説明, toggle.js の結果, 返す 1 行, Claude に渡す知らせ]
  const cases = [
    ['オフにした', { outcome: 'switched', enabled: false, detail: null, prompt: '要約は付けなくてよい' }, 'Voice: off', [toClaude('要約は付けなくてよい')]],
    ['オンにした', { outcome: 'switched', enabled: true, detail: null, prompt: '要約の指示' }, 'Voice: on', [toClaude('要約の指示')]],
    ['指示を読めなかった', { outcome: 'switched', enabled: true, detail: null, prompt: null }, 'Voice: on', []],
    ['この OS に対応する声がない', { outcome: 'noVoice', enabled: true, detail: null, prompt: '要約は付けなくてよい' }, 'Voice: on - but replies are not read, as this OS has no supported voice.', [toClaude('要約は付けなくてよい')]],
    ['使えない引数', { outcome: 'badArgument', enabled: true, detail: 'xyz', prompt: null }, 'Voice: still on - unknown option "xyz". Use on, off, or no option.', []],
    ['書けない', { outcome: 'failed', enabled: false, detail: 'EACCES', prompt: null }, 'Voice: still off - could not switch: EACCES. Try again.', []],
    ['データフォルダがない', { outcome: 'noDataDir', enabled: null, detail: null, prompt: null }, 'Voice: could not switch - no plugin data folder. Restart Claude Code and try again.', []],
  ];
  for (const [label, result, line, appended] of cases) {
    const pane = await loadPane({ run: toggled(result) });
    assert.deepEqual(await pane.command(TOGGLE), shown(line), label);
    assert.deepEqual(pane.calls.append, appended, label);
  }
});

test('toggle.js を起動できない、答えを読めないときは、切り替わったか確かめられないと返し、Claude には何も渡さない', async () => {
  // [説明, $ の答えの差し替え, 1 行のわけ]
  const cases = [
    ['起動できない（node がない、待ちきれない）', { run: fail('spawn node ENOENT') }, 'spawn node ENOENT'],
    ['Error でないもので断られた', { run: () => { throw 'refused'; } }, 'refused'],
    ['データフォルダを作れない（hookEnv が断る）', { hookEnv: fail('cannot make the data folder') }, 'cannot make the data folder'],
    ['何も書かずに終わった', {}, 'no answer'],
    ['読めない答え', { run: ranToggle('{"outcome":"restart"}') }, 'no answer'],
  ];
  for (const [label, answers, message] of cases) {
    const pane = await loadPane(answers);
    assert.deepEqual(await pane.command(TOGGLE, 'on'), shown(CANNOT_CONFIRM(message)), label);
    assert.deepEqual(pane.calls.append, [], label);
  }
});

test('Claude に知らせを渡せなくても、切り替えた 1 行は返す', async () => {
  const pane = await loadPane({ run: toggled({ outcome: 'switched', enabled: true, detail: null, prompt: '要約の指示' }), append: fail('足せない') });
  assert.deepEqual(await pane.command(TOGGLE, 'on'), shown('Voice: on'));
  assert.deepEqual(pane.calls.append, [toClaude('要約の指示')]);
});

test('v2.1.339 より古い Claude Code では受けずに、今までどおりスキルとフック（scripts/toggle.js）に任せる', async () => {
  const pane = await loadPane({ version: () => ({ version: '2.1.338', base: '2.1.338' }) });
  assert.deepEqual(await pane.command(TOGGLE, 'off'), passed({ command: TOGGLE, args: 'off' }));
  assert.deepEqual([pane.calls.run, pane.calls.append], [[], []]);
});

test('本物の toggle.js につなぐと、打った引数のとおりに切り替わり、オンなら要約の指示を、オフなら要約は付けなくてよいという指示を渡す', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const root = path.join(__dirname, '..');
  // node の代わりに、Mac として動いていることにした今の Node で起動する（どの OS でも、声のある OS として確かめる）
  const run = (argv, { env, stdin, timeoutMs }) => {
    const child = spawnSync(process.execPath, ['--require', path.join(__dirname, 'fixtures', 'platform.js'), ...argv.slice(1)], {
      env: { ...h.envWithoutVoiceReply(), ...env, CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: 'darwin' },
      input: stdin,
      timeout: timeoutMs,
      encoding: 'utf8',
    });
    return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr, isStdoutTruncated: false, isStderrTruncated: false };
  };
  // [打った引数, 返す 1 行, Claude に渡す指示, あとでオフか]
  const steps = [
    ['off', 'Voice: off', readNoSpeakPrompt(), true],
    ['on', 'Voice: on', readSpeakPrompt(), false],
    ['', 'Voice: off', readNoSpeakPrompt(), true],
    ['xyz', 'Voice: still off - unknown option "xyz". Use on, off, or no option.', null, true],
  ];
  for (const [args, line, prompt, disabled] of steps) {
    const pane = await loadPane({ hookEnv: () => ({ ...ENV, CLAUDE_PLUGIN_ROOT: root }), run });
    assert.deepEqual(await pane.command(TOGGLE, args), shown(line), args);
    assert.deepEqual(pane.calls.append, [prompt].filter(Boolean).map(toClaude), args);
    assert.equal(fs.existsSync(path.join(dataDir, 'disabled')), disabled, args);
  }
});
