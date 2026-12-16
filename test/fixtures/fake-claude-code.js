/**
 * 声を選ぶ画面とエンジンを入れる窓の mod（hooks/voice-pane.ts と、そこから読む hooks/setup-pane.ts）を、Node の中で動かす偽の Claude Code
 *
 *   const pane = await loadPane({ focus: () => ({ deny: '…' }) })   // mod を読み込み、register() を呼んでフックを集める
 *   await pane.command('voice-reply:voice')                          // コマンドを打つ。mod が待たずに始めた処理も、落ち着くまで進める
 *   await pane.answer({ type: 'list', … })                           // 係（scripts/voice-picker.js）の答えを 1 行返す
 *   await pane.command('voice-reply:toggle', 'off')                  // 引数を付けてコマンドを打つ（$.process.run の答えは answers.run）
 *   await pane.setup.key('down')                                     // エンジンを入れる窓（id は setup）にキーを送る。pane.setup に窓ごとの道具
 *
 * mod に渡す $（ANSWERS）は、呼ばれたものを pane.calls に書き留めて、決まった答えを返すだけ。係は起動せず、音も鳴らさず、どこにもつながない。
 * 本物の Claude Code に合わせてあること:
 *   - $.state は版を持ち、ifVersion が今の版と違えば書かない（update() は読み直して書く）。書くと、画面が描き直される
 *   - $.ui.focus は、描き直しを待ってから焦点を置く。描いていない key なら断る（行の位置の付け間違いが分かる）
 *   - mod が自分で呼んだ $.ui.focus と $.ui.close では、mod の ui.focus と ui.close のフックは呼ばれない
 *   - フックの next は、何回呼んでも 1 回だけ先に進み、同じ答えを返す。フックに渡す入力は書き換えられない
 * 合わせていないこと: 要素の使い方（Box や Text に渡せない props、Text の中の Box など）を断らない。本物が断るかは、
 * claude plugin test（hooks/voice-pane.test.tsx）で確かめる。
 *
 * mod は画面の状態をファイルの一番外の変数に持つので、テストが互いに関わらないよう、loadPane() のたびに URL を変えて（?load=1、?load=2 …）
 * 読み込み直す（変数を持つ hooks/setup-pane.ts も、読み込んだ voice-pane.ts と同じ ?load=N を付けて読み直す）。そのままだと、Node は URL ごとに別のファイルとしてカバレッジを数え、1 回の読み込みだけで全部を通らない限り 100% にならない。
 * そこで、型を外すところ（Node の stripTypeScriptTypes()）を自分で呼び、どの読み込みにも同じ名前（sourceUrl）を付けて、1 つのファイルとして
 * 足し合わせる。
 * 窓は、開いている間だけ描く（声を選ぶ画面は、前からのテストに合わせて、いつも描く）。$.clock.after は、0 ミリ秒なら描き直しと同じく
 * 落ち着くまでに進め、ほかは pane.later() で進める。stripTypeScriptTypes() は試験的な機能なので、テストを流すと
 * 「ExperimentalWarning: stripTypeScriptTypes is an experimental feature and might change at any time」と 1 回出る（失敗ではない）。
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { registerHooks, stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** $.process.hookEnv の答え */
const ENV = { CLAUDE_PLUGIN_ROOT: '/plugin-root', CLAUDE_CODE_SESSION_ID: 'session-1' };
/** ui.render に渡す画面の大きさの初期値（全画面のターミナルで、横に並べた席） */
const SCREEN = { surface: 'terminal', placement: 'dock', rows: 20, columns: 60, viewport: { columns: 200, rows: 50 } };

// ---- mod の import の行き先 ----

const PANE_URL = pathToFileURL(path.join(__dirname, '..', '..', 'hooks', 'voice-pane.ts')).href;
const LOGIC_URL = new URL('voice-pane-logic.ts', PANE_URL).href;
/** 2 つの窓が使い回す部品と、エンジンを入れる窓（#103） */
const PARTS_URL = new URL('pane-parts.ts', PANE_URL).href;
const SETUP_URL = new URL('setup-pane.ts', PANE_URL).href;
const SETUP_LOGIC_URL = new URL('setup-pane-logic.ts', PANE_URL).href;
/** 読み込みのたびに読み直すファイル（変数に窓の状態を持つ）。読み込んだ mod の URL の ?load=N を付ける */
const sameLoad = (url) => ({ parentURL }) => `${url}${new URL(parentURL).search}`;
/** mod の import のうち、Node がそのままでは探せないもの（claude-code は、このファイルの atom、read、update） */
const IMPORTS = {
  'claude-code': () => pathToFileURL(__filename).href,
  './voice-pane-logic': () => LOGIC_URL,
  './pane-parts': () => PARTS_URL,
  './setup-pane': sameLoad(SETUP_URL),
  './setup-pane-logic': () => SETUP_LOGIC_URL,
};
const resolveName = (name, context) => ({ true: () => IMPORTS[name](context), false: () => name })[String(Object.hasOwn(IMPORTS, name))]();
/** 形を先に知らせる（知らせないと、Node が CommonJS として読んでから ES モジュールとして読み直し、警告を出す） */
const asTypeScript = (url, context, next) => next(url, { ...context, format: 'module-typescript' });
/** 型を外して読む（読み込みのたびに URL が変わっても、カバレッジを 1 つのファイルとして足し合わせる） */
const stripped = (fileUrl) => () => ({
  format: 'module',
  shortCircuit: true,
  source: stripTypeScriptTypes(fs.readFileSync(new URL(fileUrl), 'utf8'), { sourceUrl: fileUrl }),
});
/** 読み込み方を変えるファイル（URL の ? より前で引く）。ほかのファイルは、Node のふだんの読み込み方のまま */
const LOADS = {
  [PANE_URL]: stripped(PANE_URL),
  [LOGIC_URL]: asTypeScript,
  [PARTS_URL]: asTypeScript,
  [SETUP_URL]: stripped(SETUP_URL),
  [SETUP_LOGIC_URL]: asTypeScript,
};
const loadAsUsual = (url, context, next) => next(url, context);
const loaderOf = (url) => ({ true: () => LOADS[url.split('?')[0]], false: () => loadAsUsual })[String(Object.hasOwn(LOADS, url.split('?')[0]))]();

registerHooks({
  resolve: (name, context, next) => next(resolveName(name, context), context),
  load: (url, context, next) => loaderOf(url)(url, context, next),
});

// ---- mod が import する atom、read、update ----

const atom = (ref, initial) => Object.freeze({ ref, initial });
const valueOf = ({ initial }, held) => held.value ?? initial;
const read = async ($, source) => valueOf(source, await $.state.get(source.ref));
const update = async ($, source, change) => {
  const held = await $.state.get(source.ref);
  const value = change(valueOf(source, held));
  const { isSet } = await $.state.set(source.ref, value, { ifVersion: held.version });
  return { true: () => value, false: () => update($, source, change) }[String(isSet)]();
};

// ---- 描いた木 ----

/** 描かない子（null、undefined、false）を除き、入れ子の並びを平らにする */
const flatChildren = (children) => [children].flat(Infinity).filter((child) => ![null, undefined, false].includes(child));
const element = (type) => ({ children, ...props }) => ({ type, props, children: flatChildren(children) });
const ELEMENTS = { Box: element('Box'), Text: element('Text'), Button: element('Button'), Input: element('Input') };

/** 木のすべての要素（文字を除く）。上から順 */
const elementsOf = (node) => [node, ...(node.children ?? []).flatMap(elementsOf)].filter(({ type }) => type !== undefined);

/** 文字の色と太さ（なければ空） */
const styleOf = ({ color, bold, dimColor }) => [color, bold && 'bold', dimColor && 'dim'].filter(Boolean).join(' ');
const marked = (style, text) => ({ true: text, false: `<${style}>${text}</>` })[String(style === '')];
const JOINTS = { row: ' | ', column: '\n' };
const insideOf = ({ props, children }) => children.map(sketch).join(JOINTS[props.flexDirection] ?? '');
/** Box の左の余白（paddingLeft。なければ 0）の桁数の空白 */
const paddingOf = ({ paddingLeft }) => ' '.repeat([paddingLeft, 0].find(Number.isInteger));
/**
 * 描いた木を、読める行にする。色の付いた文字は <success>✓ </>、薄い字は <dim>›</>、太字は <bold>見出し</>、ボタンは [描いた key] 中身、
 * 横に並べた Box の中は | で分け、縦に並べた Box の中は改行で分ける。Box の左の余白は、その桁数の空白を頭に付ける
 */
const SKETCHES = {
  undefined: (text) => String(text),
  Box: (node) => `${paddingOf(node.props)}${insideOf(node)}`,
  Text: (node) => marked(styleOf(node.props), insideOf(node)),
  Button: (node) => `[${node.props.key}] ${insideOf(node)}`,
  Input: ({ props }) => `検索欄（${props.placeholder}）${props.value}`,
};
function sketch(node) {
  return SKETCHES[node.type](node);
}

// ---- 偽の Claude Code ----

/** 次の順番まで待つ（待っている Promise の続きが、すべて進む） */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });
/** 描いていない窓の木 */
const EMPTY = Object.freeze({ type: 'Box', props: {}, children: [] });
/** on(event, hook) と on(event, matcher, hook) の 2 つの形を、[matcher, hook] にそろえる */
const HOOK_ARGS = { 1: ([hook]) => [{}, hook], 2: (pair) => pair };
/** 1 回だけ呼び、2 回目からは同じ答えを返す */
const once = (run) => {
  let result;
  return (...args) => (result ??= run(...args));
};
const fits = (want, value) => [want].flat().some((one) => one === value || (one instanceof RegExp && one.test(value)));
const matches = (matcher, e) => Object.entries(matcher).every(([name, want]) => fits(want, e[name]));
/** フックが先に進めたことが分かる答え（進めたときの入力が入る） */
const passed = (e) => ({ passed: e });

/** 係の標準出力。読まれるまで取っておき、まだ何も来ていなければ、来るまで待たせる */
function createOutput() {
  const pieces = [];
  const readers = [];
  const deliver = () => {
    for (let count = Math.min(pieces.length, readers.length); count > 0; count -= 1) readers.shift()(pieces.shift());
  };
  return {
    push: (piece) => { pieces.push(piece); deliver(); },
    read: () => new Promise((resolve) => { readers.push(resolve); deliver(); }),
  };
}

let loads = 0;

/**
 * mod を読み込み直して、偽の Claude Code につなぐ。answers は、$ の答えの差し替え（あとから pane.answers で変えてもよい。
 * 断るときは { deny } を返し、失敗させるときは例外を投げる）
 *   version、append、set            $.session.version、$.session.append、$.state.set（書く前に呼ぶ）
 *   open、close、focus、scroll      $.ui の同じ名前のもの（$.ui.status は答えを返さず、calls.status に書き留めるだけ）
 *   hookEnv、send、end、closeHelper  $.process の hookEnv、send、end、close
 *   run                             $.process.run（argv と init を受ける。初期値は、何も書かずに終わった答え）
 */
async function loadPane(answers = {}) {
  loads += 1;
  const { register } = await import(`${PANE_URL}?load=${loads}`);

  const hooks = [];
  register((event, ...rest) => {
    const [matcher, hook] = HOOK_ARGS[rest.length](rest);
    const entry = { event, matcher, hook, rescue: (error) => { throw error; } };
    hooks.push(entry);
    return { catch: (handler) => { entry.rescue = (error, ...args) => handler(...args); } };
  });

  /**
   * 呼ばれたもの（open は $.ui.open、spawn は $.process.open、closeHelper は $.process.close、run は $.process.run に渡されたもの。
   * run は { argv, init }。status は $.ui.status に渡された文、after は 0 ミリ秒でない $.clock.after の待つ時間）
   */
  const calls = {
    open: [], close: [], focus: [], scroll: [], append: [], spawn: [], send: [], end: [], closeHelper: [], every: [], run: [], status: [], after: [],
  };
  const held = new Map();
  const outputs = new Map();
  const timers = new Set();
  /** あとでする仕事（描き直しと、0 ミリ秒の $.clock.after に頼まれたもの） */
  const jobs = new Set();
  /** 時間がたってからする仕事（0 ミリ秒でない $.clock.after。pane.later() で進める） */
  const later = [];
  const screen = { ...SCREEN };
  /** 描いた木（窓の id ごと）と、開いている窓（声を選ぶ画面のほかは、開いている間だけ描く） */
  const trees = { voice: null, setup: EMPTY };
  const shown = new Set();
  let isDrawing = true;

  const heldAt = (ref) => held.get(`${ref.plugin}/${ref.key}`) ?? { value: undefined, version: 0 };
  const render = (requestId) => {
    const props = { placement: screen.placement, bodyColumns: screen.columns, scroll: { offset: 0, bodyRows: screen.rows } };
    return fire('ui.render', { surface: screen.surface, component: 'Pane', requestId, props, viewport: screen.viewport });
  };
  const draw = async () => {
    trees.voice = await render('voice');
    for (const id of [...shown].filter((one) => one !== 'voice')) trees[id] = await render(id);
  };
  const requestDraw = () => ({ true: () => jobs.add(draw), false: () => {} })[String(isDrawing)]();
  let working = Promise.resolve();
  /** 溜まっている仕事をして、した数を返す。前に頼まれた分が終わってから始める（続けて頼まれた焦点が、頼まれた順に置かれるように） */
  const runJobs = () => {
    working = working.then(async () => {
      const batch = [...jobs];
      jobs.clear();
      for (const job of batch) await job();
      return batch.length;
    });
    return working;
  };
  /** mod が待たずに始めた処理と、描き直しが、すべて終わるまで進める */
  const settle = async () => {
    await turn();
    while ((await runJobs()) > 0) await turn();
  };
  const thenSettle = async (work) => {
    const result = await work;
    await settle();
    return result;
  };
  const drawnKeys = (requestId) => elementsOf(trees[requestId] ?? {}).map(({ props }) => props.key);
  /** 開いた窓を覚える（置けたときだけ）。閉じた窓は描かず、描いた木も消す */
  const PLACED = { true: (id) => shown.add(id), false: () => {} };
  const forget = (id) => {
    shown.delete(id);
    trees[id] = { voice: trees.voice, setup: EMPTY }[id];
  };
  const AFTER = { true: (_, run) => jobs.add(run), false: (ms, run) => { calls.after.push(ms); later.push(run); } };

  const replies = {
    version: () => ({ version: '2.1.339', base: '2.1.339' }),
    open: () => ({ isPlaced: true }),
    close: () => {},
    focus: async ({ requestId, key }) => {
      await runJobs();
      return { true: {}, false: { deny: `${key} は描かれていない` } }[String(drawnKeys(requestId).includes(key))];
    },
    hookEnv: () => ENV,
    scroll: () => ({}),
    append: () => ({}),
    set: () => {},
    send: () => {},
    end: () => {},
    closeHelper: () => {},
    run: () => ({ exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }),
    ...answers,
  };
  /** 渡されたものを calls に書き留めてから、答える */
  const recorded = (name, pick = (args) => args) => async (args) => {
    calls[name].push(pick(args));
    return replies[name](args);
  };

  const $ = {
    state: {
      get: async (ref) => heldAt(ref),
      set: async (ref, value, { ifVersion }) => {
        await replies.set(ref, value);
        const { version } = heldAt(ref);
        const write = () => {
          held.set(`${ref.plugin}/${ref.key}`, { value, version: version + 1 });
          requestDraw();
          return { isSet: true, version: version + 1 };
        };
        return { true: write, false: () => ({ isSet: false, version }) }[String(version === ifVersion)]();
      },
    },
    session: { version: async () => replies.version(), append: recorded('append', ({ message }) => message) },
    clock: {
      every: (interval, run) => {
        calls.every.push(interval);
        const timer = { interval, run, cancel: () => timers.delete(timer) };
        timers.add(timer);
        return timer;
      },
      after: (ms, run) => { AFTER[String(ms === 0)](ms, run); },
    },
    process: {
      hookEnv: async () => replies.hookEnv(),
      open: async (args) => {
        calls.spawn.push(args);
        const token = `helper-${calls.spawn.length}`;
        outputs.set(token, createOutput());
        return { token };
      },
      read: async ({ token }) => (await outputs.get(token).read())(),
      send: recorded('send', ({ token, text }) => ({ token, text })),
      end: recorded('end', ({ token }) => token),
      close: recorded('closeHelper', ({ token }) => token),
      run: async (argv, init) => {
        calls.run.push({ argv, init });
        return replies.run(argv, init);
      },
    },
    ui: {
      resolve: () => ELEMENTS,
      open: async (args) => {
        const opened = await recorded('open')(args);
        PLACED[String(opened.isPlaced === true)](args.id);
        return opened;
      },
      close: async (args) => {
        forget(args.id);
        return recorded('close')(args);
      },
      focus: recorded('focus', ({ key }) => key),
      scroll: recorded('scroll'),
      status: (text) => { calls.status.push(text); },
    },
  };

  /** イベントを起こす。next は、ほかのプラグインと Claude Code の答え（初めは、進めたときの入力が分かる passed()） */
  async function fire(event, input, next = passed) {
    const e = Object.freeze(input);
    const entry = hooks.find((one) => one.event === event && matches(one.matcher, e));
    const goOn = once(async (passedOn) => next(passedOn));
    try {
      return await entry.hook($, e, goOn);
    } catch (error) {
      return entry.rescue(error, $, e, goOn);
    }
  }

  const last = () => `helper-${calls.spawn.length}`;
  const pushPiece = (token, piece) => thenSettle(outputs.get(token).push(piece));
  const messagesTo = (token) => calls.send.filter((one) => one.token === token).map(({ text }) => JSON.parse(text));
  const drawnIn = (id) => (type, key) => {
    const found = elementsOf(trees[id]).find((node) => node.type === type && node.props.key === key);
    assert.ok(found, `${type} ${key} が描かれていない:\n${sketch(trees[id])}`);
    return found;
  };
  const drawn = drawnIn('voice');
  /** 窓（id）ごとの道具。描いた行、ボタン、キー、焦点、人が閉じる */
  const paneTools = (id) => ({
    lines: () => sketch(trees[id]).split('\n'),
    buttons: () => elementsOf(trees[id]).filter(({ type }) => type === 'Button').map(({ props }) => props.key),
    element: drawnIn(id),
    tree: () => trees[id],
    isOpen: () => shown.has(id),
    press: (key) => thenSettle(drawnIn(id)('Button', key).props.onPress()),
    key: (key, held = {}) => thenSettle(fire('ui.key', { component: 'Pane', requestId: id, key, ...held })),
    keyQuickly: (key) => fire('ui.key', { component: 'Pane', requestId: id, key }),
    focusMoved: (element, kind = 'person', result = {}) =>
      thenSettle(fire('ui.focus', { component: 'Pane', requestId: id, element, origin: { kind } }, () => result)),
    closePane: async (next) => {
      const result = await fire('ui.close', { id }, next);
      forget(id);
      await settle();
      return result;
    },
  });

  return {
    calls,
    answers: replies,
    settle,
    /** 画面の状態（$.state の pane）と、一覧（$.state の list） */
    state: () => heldAt({ plugin: 'voice-reply', key: 'pane' }).value,
    list: () => heldAt({ plugin: 'voice-reply', key: 'list' }).value,

    // ---- 起こすこと（どれも、落ち着くまで進めてから、フックの答えを返す） ----
    command: (command, args = '') => thenSettle(fire('command.run', { command, args })),
    /** 人がペインを閉じる（Esc、✕） */
    closePane: (next) => thenSettle(fire('ui.close', { id: 'voice' }, next)),
    key: (key, held = {}) => thenSettle(fire('ui.key', { component: 'Pane', requestId: 'voice', key, ...held })),
    /** キーを押すだけで、落ち着くまで進めない（続けて押したときを起こす） */
    keyQuickly: (key) => fire('ui.key', { component: 'Pane', requestId: 'voice', key }),
    /** 焦点が移った。kind は動かしたもの（person、plugin） */
    focusMoved: (element, kind = 'person', result = {}) =>
      thenSettle(fire('ui.focus', { component: 'Pane', requestId: 'voice', element, origin: { kind } }, () => result)),
    /** 窓が動く（64 行の中身の 20 行の窓。offset は、動いたあとの一番上の行） */
    windowMoved: (offset, kind = 'person', next = undefined) =>
      thenSettle(fire('ui.scroll', { component: 'Pane', requestId: 'voice', offset, bodyRows: 20, contentRows: 64, origin: { kind } }, next)),
    press: (key) => thenSettle(drawn('Button', key).props.onPress()),
    typeInField: (text) => thenSettle(drawn('Input', 'search').props.onInput(text)),
    enterInField: (text) => thenSettle(drawn('Input', 'search').props.onSubmit(text)),
    /** 画面の大きさ、席、種類が変わって、描き直す */
    resize: (change) => {
      Object.assign(screen, change);
      return thenSettle(requestDraw());
    },
    /** 描き直しを止める（描く前や、描き直される前に起きたことを試す）と、また始める */
    stopDrawing: () => { isDrawing = false; },
    startDrawing: () => {
      isDrawing = true;
      return thenSettle(requestDraw());
    },
    /** 回しているタイマーの数と間隔、1 回ずつ進めること（tickEvery は、その間隔のタイマーだけ） */
    timers: () => timers.size,
    intervals: () => [...timers].map(({ interval }) => interval),
    tick: () => thenSettle([...timers].forEach((timer) => timer.run())),
    tickEvery: (interval) => thenSettle([...timers].filter((timer) => timer.interval === interval).forEach((timer) => timer.run())),
    /** 時間がたってからする仕事（0 ミリ秒でない $.clock.after）を、すべて進める */
    later: () => thenSettle(later.splice(0).forEach((run) => run())),
    /** 読み込み直した（新しいセッション、ホットリロード）。next は、ほかのプラグインと Claude Code の答え */
    sessionStart: (next) => thenSettle(fire('session.start', { cwd: '/work', surface: 'terminal', isInteractive: true }, next)),
    /** プロンプトの下の 1 行（最後に $.ui.status に渡した文。まだ渡していなければ undefined） */
    statusLine: () => calls.status.at(-1),
    /** エンジンを入れる窓の道具 */
    setup: paneTools('setup'),

    // ---- 係 ----
    answer: (message, token = last()) => pushPiece(token, () => ({ stream: 'stdout', text: `${JSON.stringify(message)}\n` })),
    /** 標準出力の切れ端（答えの 1 行が分かれて届いたとき、標準エラーなど） */
    output: (piece, token = last()) => pushPiece(token, () => piece),
    exit: (token = last()) => pushPiece(token, () => ({ exit: { code: 0, signal: null } })),
    /** 係の標準出力を読めなくなる */
    breakOutput: (token = last()) => pushPiece(token, () => { throw new Error('読めない'); }),
    /** 係に送った命令（nearby を除く）と、nearby の声。送った順 */
    commands: (token = last()) => messagesTo(token).filter(({ type }) => type !== 'nearby'),
    nearby: (token = last()) => messagesTo(token).filter(({ type }) => type === 'nearby').map(({ voices }) => voices),

    // ---- 描いたもの ----
    lines: () => sketch(trees.voice).split('\n'),
    buttons: () => elementsOf(trees.voice).filter(({ type }) => type === 'Button').map(({ props }) => props.key),
    element: drawn,
    tree: () => trees.voice,
  };
}

module.exports = { atom, read, update, loadPane, passed, ENV };
