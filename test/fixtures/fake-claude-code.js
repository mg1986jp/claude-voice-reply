/**
 * 声を選ぶ画面の mod（hooks/voice-pane.ts）を、Node の中で動かす偽の Claude Code
 *
 *   const pane = await loadPane({ focus: () => ({ deny: '…' }) })   // mod を読み込み、register() を呼んでフックを集める
 *   await pane.command('voice-reply:voice')                          // コマンドを打つ。mod が待たずに始めた処理も、落ち着くまで進める
 *   await pane.answer({ type: 'list', … })                           // 係（scripts/voice-picker.js）の答えを 1 行返す
 *   await pane.command('voice-reply:toggle', 'off')                  // 引数を付けてコマンドを打つ（$.process.run の答えは answers.run）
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
 * 読み込み直す。そのままだと、Node は URL ごとに別のファイルとしてカバレッジを数え、1 回の読み込みだけで全部を通らない限り 100% にならない。
 * そこで、型を外すところ（Node の stripTypeScriptTypes()）を自分で呼び、どの読み込みにも同じ名前（sourceUrl）を付けて、1 つのファイルとして
 * 足し合わせる。stripTypeScriptTypes() は試験的な機能なので、テストを流すと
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
/** mod の import のうち、Node がそのままでは探せないもの（claude-code は、このファイルの atom、read、update） */
const IMPORTS = { 'claude-code': pathToFileURL(__filename).href, './voice-pane-logic': LOGIC_URL };
/** 読み込み方を変えるファイル（URL の ? より前で引く）。ほかのファイルは、Node のふだんの読み込み方のまま */
const LOADS = {
  [PANE_URL]: () => ({
    format: 'module',
    shortCircuit: true,
    source: stripTypeScriptTypes(fs.readFileSync(new URL(PANE_URL), 'utf8'), { sourceUrl: PANE_URL }),
  }),
  // 形を先に知らせる（知らせないと、Node が CommonJS として読んでから ES モジュールとして読み直し、警告を出す）
  [LOGIC_URL]: (url, context, next) => next(url, { ...context, format: 'module-typescript' }),
};
const loadAsUsual = (url, context, next) => next(url, context);

registerHooks({
  resolve: (name, context, next) => next(IMPORTS[name] ?? name, context),
  load: (url, context, next) => (LOADS[url.split('?')[0]] ?? loadAsUsual)(url, context, next),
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
/**
 * 描いた木を、読める行にする。色の付いた文字は <success>✓ </>、薄い字は <dim>›</>、太字は <bold>見出し</>、ボタンは [描いた key] 中身、
 * 横に並べた Box の中は | で分け、縦に並べた Box の中は改行で分ける
 */
const SKETCHES = {
  undefined: (text) => String(text),
  Box: insideOf,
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
 *   open、close、focus、scroll      $.ui の同じ名前のもの
 *   hookEnv、send、end、closeHelper  $.process の hookEnv、send、end、close
 *   run                             $.process.run（argv と init を受ける。初期値は、何も書かずに終わった答え）
 */
async function loadPane(answers = {}) {
  loads += 1;
  const { register } = await import(`${PANE_URL}?load=${loads}`);

  const hooks = [];
  register((event, matcher, hook) => {
    const entry = { event, matcher, hook, rescue: (error) => { throw error; } };
    hooks.push(entry);
    return { catch: (handler) => { entry.rescue = (error, ...args) => handler(...args); } };
  });

  /**
   * 呼ばれたもの（open は $.ui.open、spawn は $.process.open、closeHelper は $.process.close、run は $.process.run に渡されたもの。
   * run は { argv, init }）
   */
  const calls = { open: [], close: [], focus: [], scroll: [], append: [], spawn: [], send: [], end: [], closeHelper: [], every: [], run: [] };
  const held = new Map();
  const outputs = new Map();
  const timers = new Set();
  /** あとでする仕事（描き直しと、$.clock.after に頼まれたもの） */
  const jobs = new Set();
  const screen = { ...SCREEN };
  let tree = null;
  let isDrawing = true;

  const heldAt = (ref) => held.get(`${ref.plugin}/${ref.key}`) ?? { value: undefined, version: 0 };
  const draw = async () => {
    const props = { placement: screen.placement, bodyColumns: screen.columns, scroll: { offset: 0, bodyRows: screen.rows } };
    tree = await fire('ui.render', { surface: screen.surface, component: 'Pane', requestId: 'voice', props, viewport: screen.viewport });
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
  const drawnKeys = () => elementsOf(tree ?? {}).map(({ props }) => props.key);

  const replies = {
    version: () => ({ version: '2.1.339', base: '2.1.339' }),
    open: () => ({ isPlaced: true }),
    close: () => {},
    focus: async ({ key }) => {
      await runJobs();
      return { true: {}, false: { deny: `${key} は描かれていない` } }[String(drawnKeys().includes(key))];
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
        const timer = { run, cancel: () => timers.delete(timer) };
        timers.add(timer);
        return timer;
      },
      after: (_, run) => { jobs.add(run); },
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
      open: recorded('open'),
      close: recorded('close'),
      focus: recorded('focus', ({ key }) => key),
      scroll: recorded('scroll'),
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
  const drawn = (type, key) => {
    const found = elementsOf(tree).find((node) => node.type === type && node.props.key === key);
    assert.ok(found, `${type} ${key} が描かれていない:\n${sketch(tree)}`);
    return found;
  };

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
    /** 回しているタイマーの数と、1 回ずつ進めること */
    timers: () => timers.size,
    tick: () => thenSettle([...timers].forEach((timer) => timer.run())),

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
    lines: () => sketch(tree).split('\n'),
    buttons: () => elementsOf(tree).filter(({ type }) => type === 'Button').map(({ props }) => props.key),
    element: drawn,
    tree: () => tree,
  };
}

module.exports = { atom, read, update, loadPane, passed, ENV };
