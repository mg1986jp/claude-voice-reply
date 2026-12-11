/**
 * 声を選ぶ画面の mod（hooks/voice-pane.tsx）のテスト
 *   claude plugin test .
 *
 * テストの道具（claude-code/testing）が Claude Code の代わりになり、ここで書く on のフックが、mod の下で Claude Code の答えを返す。
 * 係（scripts/voice-picker.js）は起動しない。mod の $.process の呼び出しにこのテストが答え、送られた命令を書き留め、係の答えを 1 行ずつ返す。
 * - 係の答えは、時計（mock.clock）を進めたときに届く（答えを待つ $.process.read が、時計で待つため）
 * - 人が焦点を動かしたこと（Tab、クリック、Desktop と VS Code の矢印）は、origin が person の ui.focus の入力を $.ui.focus に渡して起こす
 * - 人がペインを閉じたこと（Esc、✕）は、テストの $ から起こせないので、ほかのプラグインの $.ui.close で起こす
 *   （mod の ui.close のフックは、だれが閉じたかを見ない）
 * - テストの道具から起こせないもの:
 *   ui.key（上下の矢印、← →、Esc。キーの判断は test/voice-pane-logic.test.js で確かめる）
 *   マウスのホイールとトラックパッドのスクロール（Claude Code が overflowY="scroll" の Box を動かす。ここでは、一覧の行が全部その Box に
 *   入り、検索欄とキーの説明がその外にあることを確かめる）
 *   mod が $.ui.focus で置く焦点（テストの道具では置かれず、フックにも届かない。置き直す先は test/voice-pane-logic.test.js の focusAfterList()）
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'
import type { ChildPiece, On } from 'claude-code'

const PLUGIN = 'voice-reply'
const PANE = 'voice'
const COMMAND = 'voice-reply:voice'
const ROOT = '/plugin-root'
const SESSION = 'session-1'
/** 係の答えを待つ $.process.read が、時計で待つ間隔（ミリ秒） */
const TICK = 10

const PANE_PROPS = { title: '声を選ぶ', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } as const
/** 人がコマンドを打ったときの、コマンドの入力（ターミナルの全画面、254 列） */
const TYPED = { args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 254 } } as const
/** 一覧の行を入れる Box の overflowY（ターミナルだけ。ほかの画面は、その指定を外し、木の全体をスクロールする） */
const SCROLL_BOX = { terminal: 'scroll', desktop: undefined, vscode: undefined, mobile: undefined } as const
/** ボタンを押せる画面（ui.key が来るのはターミナルだけで、ほかの画面はスタイルの一覧に「‹ 戻る」を出す） */
const SURFACES = ['terminal', 'desktop'] as const

/** 偽の声 */
const MAO = { uuid: 'u-mao', name: 'まお', styles: [{ id: 11, name: 'ノーマル' }, { id: 12, name: 'あまあま' }] }
const ANNA = { uuid: 'u-anna', name: 'Anna', styles: [{ id: 21, name: 'ノーマル' }] }
const KYOKO = { name: 'Kyoko', displayName: 'Kyoko', spokenName: 'Kyoko' }
const MAO_AMAAMA = { engine: 'aivisspeech', speakerUuid: 'u-mao', styleId: 12, speakerName: 'まお', styleName: 'あまあま' }

type Message = Record<string, unknown>

/** 係の list の答え。行は [見出し AivisSpeech, まお, Anna, 見出し OS の声, Kyoko] */
const list = (overrides: Message = {}): Message => ({
  type: 'list',
  enabled: true,
  current: MAO_AMAAMA,
  engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, ANNA] }],
  os: { state: 'ready', voices: [KYOKO] },
  ...overrides,
})
/** 描く key（行の key と、一覧の中の位置） */
const KEY = {
  mao: 'speaker:aivisspeech:u-mao@1',
  anna: 'speaker:aivisspeech:u-anna@2',
  kyoko: 'os:Kyoko@4',
}

const FOOTER = {
  characters: '↑↓ で選ぶ · Enter で進む · Esc で閉じる',
  decide: '↑↓ で選ぶ · Enter で決める · Esc で閉じる',
  saving: '保存しています',
}

/** ペインを開けたか（ui.open の答え） */
type Opening = { isPlaced: true } | { isPlaced: false; reason: string }

/**
 * Claude Code の代わりのフックを置く。返すもの:
 *   opens, closes    mod の $.ui.open と $.ui.close に渡されたもの
 *   spawned, sent    起動した係（argv と env）、係に送った命令（JSON を読んだもの）
 *   commands()       係に送った命令のうち、nearby でないもの
 *   nearby()         係に送った nearby の voices（送った順）
 *   ended, closed    標準入力を閉じた係、閉じた係（token）
 *   version          $.session.version の答え（動いている Claude Code の版。初期値は v2.1.340）
 *   answer(message)  係の答えを 1 行書き、時計を進める。exit() は係が終わったことにする（token は、何番目に起動した係か）
 */
function setUp(on: On, opening: Opening = { isPlaced: true }) {
  const clock = mock.clock(on)
  const session = mock.session(on)
  const pieces = new Map<string, ChildPiece[]>()
  // テストの道具は、係の token を自分で作って mod に渡すので、mod の呼び出しで初めて見た順に、係の名前（helper-1、helper-2 …）を付ける
  // （係は 1 つずつ起動し、起動したらすぐに読み始めるので、見た順は起動した順）
  const names = new Map<string, string>()
  const nameOf = (token: unknown) => {
    names.set(String(token), names.get(String(token)) ?? `helper-${names.size + 1}`)
    return names.get(String(token)) ?? ''
  }
  const sent: Message[] = []
  const world = {
    clock,
    session,
    opens: [] as Message[],
    closes: [] as Message[],
    spawned: [] as Message[],
    sent,
    commands: () => sent.filter(message => message.type !== 'nearby'),
    nearby: () => sent.filter(message => message.type === 'nearby').map(message => message.voices),
    ended: [] as string[],
    closed: [] as string[],
    version: { version: '2.1.340', base: '2.1.340' },
    answer: async (message: Message, token = 'helper-1') => {
      pieces.get(token)?.push({ stream: 'stdout', text: `${JSON.stringify(message)}\n` })
      await clock.advance(TICK)
    },
    exit: async (token = 'helper-1') => {
      pieces.get(token)?.push({ exit: { code: 0, signal: null } })
      await clock.advance(TICK)
    },
  }
  on('ui.open', (_, e) => {
    world.opens.push({ ...e })
    return { value: opening }
  })
  on('ui.close', (_, e) => {
    world.closes.push({ ...e })
    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CODE_SESSION_ID: SESSION } }))
  on('session.version', () => ({ value: world.version }))
  on('ui.focus', { plugin: '*' }, () => ({}))
  on('process.open', (_, e) => {
    world.spawned.push({ argv: e.argv, env: e.env })
    pieces.set(`helper-${world.spawned.length}`, [])
    return { value: {} }
  })
  on('process.send', (_, e) => {
    nameOf(e.token)
    world.sent.push(JSON.parse(e.text))
    return { value: undefined }
  })
  on('process.end', (_, e) => {
    world.ended.push(nameOf(e.token))
    return { value: undefined }
  })
  on('process.close', (_, e) => {
    world.closed.push(nameOf(e.token))
    return { value: undefined }
  })
  on('process.read', async (_, e) => {
    const queue = pieces.get(nameOf(e.token)) ?? []
    while (queue.length === 0) await clock.sleep(TICK)
    return { value: queue.shift() as ChildPiece }
  })
  return world
}

/** /voice-reply:voice を打ち、mod が待たずに始めた係の起動が終わるまで進める */
async function openPane($: Engine, world: { clock: { settle: () => Promise<void> } }) {
  const result = await $.command.run({ command: COMMAND, ...TYPED })
  await world.clock.settle()
  return result
}

/** 人が焦点を動かした（element は描いた key。undefined は Claude Code の止まり場所（✕ など）） */
const personFocus = ($: Engine, element: string | undefined) =>
  $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element, origin: { kind: 'person' } } as never)
/** ペインが入力を受け取ったときの焦点（mod が求めた焦点。試し聞きはしない） */
const pluginFocus = ($: Engine, element: string) =>
  $.ui.focus({ component: 'Pane', requestId: PANE, plugin: PLUGIN, element, origin: { kind: 'plugin', name: PLUGIN } } as never)

/**
 * 人がペインを閉じた（Esc、✕）代わりに、ほかのプラグインから閉じる。register は、プラグインのファイルと同じく単独で読み込まれ、
 * テストのファイルの値を使えないので、ペインの id は文字で書く
 */
const CLOSER: Plugin = {
  name: 'closer',
  register(on) {
    on('command.run', { command: 'close-voice' }, async $ => {
      await $.ui.close({ id: 'voice' })
      return {}
    })
  },
}

/** 描いた木の要素（plain data） */
type Drawn = { type: string; props: Record<string, unknown>; children?: unknown[] }
const childrenOf = (element: Drawn): Drawn[] => (element.children ?? []).filter((child): child is Drawn => typeof child === 'object' && child !== null)

test('/voice-reply:voice を受けて、中身の幅でペインを開き、係を起動して一覧を頼む。一覧が届くまでは「読み込んでいます」', async ($, on) => {
  const world = setUp(on)
  expect(await openPane($, world)).toEqual({})
  expect(world.opens).toEqual([{ id: PANE, title: '声を選ぶ', focus: true, closeOnEscape: true, rows: 20, columns: 41 }])
  expect(world.spawned).toEqual([
    { argv: ['node', `${ROOT}/scripts/voice-picker.js`, SESSION], env: { CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_CODE_SESSION_ID: SESSION } },
  ])
  expect(world.commands()).toEqual([{ type: 'list' }])
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    expect((await ui.find({ type: 'Input', key: 'search' }))?.props.placeholder, surface).toBe('名前で絞り込む')
    expect((await ui.find({ type: 'Text', text: '読み込んでいます' }))?.text, surface).toBe('読み込んでいます')
    expect(await ui.findAll({ type: 'Button' }), surface).toEqual([])
    await ui.unmount()
  }
})

// [Claude Code が返すわけ, 返す 1 行]
const NOT_PLACED = [
  ['no-surface: nothing is attached', '声を選ぶ画面: 画面のない実行では開けない (claude -p など)'],
  ['the attached surfaces place no panes', '声を選ぶ画面: 今つないでいる画面では開けない (ペインを出さない画面)'],
] as const
for (const [reason, text] of NOT_PLACED) {
  test(`ペインを開けない画面では、開けないわけを 1 行で返し、ペインを閉じて、係を起動しない（${reason}）`, async ($, on) => {
    const world = setUp(on, { isPlaced: false, reason })
    expect(await openPane($, world)).toEqual({ text, isTextDisplayOnly: true })
    expect(world.closes).toEqual([{ id: PANE, origin: { kind: 'plugin' } }])
    expect(world.spawned).toEqual([])
  })
}

for (const version of ['2.1.333', '2.1.336']) {
  test(`Claude Code が v2.1.337 より古い（${version}。mod は読み込まれるが、$.process.open か overflowY="scroll" がない）ときは、開かずに版を上げる案内を 1 行で返す`, async ($, on) => {
    const world = setUp(on)
    world.version = { version, base: version }
    expect(await openPane($, world)).toEqual({
      text: '声を選ぶ画面: Claude Code v2.1.337 以上が要る (claude update で新しくする、新しくしても開けないときは組織の設定で mod が止められている)',
      isTextDisplayOnly: true,
    })
    expect([world.opens, world.spawned]).toEqual([[], []])
  })
}

test('開いている画面にもう一度打つと、その画面に焦点を移すだけ（係は 1 つのまま）', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  await openPane($, world)
  expect(world.opens.map(open => open.focus)).toEqual([true, true])
  expect(world.spawned).toHaveLength(1)
  expect(world.commands()).toEqual([{ type: 'list' }])
})

test('一覧が届くと、全部の行を 1 つの Box に入れて描く（ターミナルでは overflowY="scroll" で、その Box だけがスクロールする）。検索欄、知らせ、キーの説明はその外。選んでいる声の行は名前の前に ✓、名前の後ろに (スタイル)', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  // ペインの高さ（20 行）より多い行。入りきらない分は、Claude Code がホイールやトラックパッドでスクロールする
  const many = Array.from({ length: 30 }, (_, index) => ({ uuid: `u-${index}`, name: `声${index}`, styles: [{ id: 100 + index, name: 'ノーマル' }] }))
  await world.answer(list({ enabled: false, engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, ...many] }] }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    const root = (await ui.drawn()) as unknown as Drawn
    const parts = childrenOf(root)
    expect(parts.map(part => [part.type, part.props.overflowY]), surface).toEqual([
      ['Input', undefined],
      ['Text', undefined],
      ['Box', SCROLL_BOX[surface]],
      ['Text', undefined],
    ])
    const rows = childrenOf(parts[2] ?? root)
    expect(rows, surface).toHaveLength(1 + 31 + 1 + 1)
    expect(rows.map(row => row.type).filter(type => type === 'Button'), surface).toHaveLength(32)
    expect((await ui.find({ type: 'Text', text: /^読み上げ/ }))?.text, surface).toBe('読み上げ: オフ (声を決めるとオンになる)')
    // ボタンの label は名前、描く中身は ✓、名前、右の端の ›（label は、読み上げソフトなどが読む名前）
    const mao = await ui.find({ type: 'Button', key: KEY.mao })
    expect([mao?.props.label, mao?.text], surface).toEqual(['まお (あまあま)', '✓ まお (あまあま) ›'])
    expect((await ui.find({ type: 'Button', key: 'speaker:aivisspeech:u-0@2' }))?.text, surface).toBe('  声0 ›')
    expect((await ui.find({ type: 'Button', key: 'os:Kyoko@33' }))?.props.label, surface).toBe('Kyoko')
    expect((await ui.find({ type: 'Text', text: /^↑↓/ }))?.text, surface).toBe(FOOTER.characters)
    await ui.unmount()
  }
})

test('人が焦点を動かすと（Tab、クリック、Desktop と VS Code の矢印）、その声で試し聞きし、キーの説明を焦点の行に合わせる。声のない所では試し聞きを止め、ペインが入力を受け取ったときの焦点では鳴らさない', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  // [説明, 焦点を動かす, 係に送る命令, キーの説明]
  const cases = [
    ['選んでいる声のキャラクター（選んでいるスタイル）', () => personFocus($, KEY.mao), [{ type: 'preview', voice: { engine: 'aivisspeech', styleId: 12 } }], FOOTER.characters],
    ['ほかのキャラクター（最初のスタイル）', () => personFocus($, KEY.anna), [{ type: 'preview', voice: { engine: 'aivisspeech', styleId: 21 } }], FOOTER.characters],
    ['OS の声（Enter で決める）', () => personFocus($, KEY.kyoko), [{ type: 'preview', voice: { engine: 'os', osVoice: 'Kyoko' } }], FOOTER.decide],
    ['検索欄', () => personFocus($, 'search'), [{ type: 'stop' }], FOOTER.characters],
    ['Claude Code の止まり場所（✕ など）', () => personFocus($, undefined), [], FOOTER.characters],
    ['ペインが入力を受け取ったとき', () => pluginFocus($, KEY.kyoko), [], FOOTER.decide],
  ] as const
  for (const [label, move, messages, footer] of cases) {
    const before = world.commands().length
    await move()
    await world.clock.settle()
    expect(world.commands().slice(before), label).toEqual(messages)
    expect((await ui.find({ type: 'Text', text: /^↑↓/ }))?.text, label).toBe(footer)
  }
  await ui.unmount()
})

test('一覧が届いたときと、人が焦点を動かしたときに、焦点の近くの声（すぐ下、すぐ上、2 つ下、2 つ上。OS の声は除く）を nearby で送る。前に送ったものと同じなら送らない', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  expect(world.nearby(), '一覧が届く前は送らない').toEqual([])
  const mao = { engine: 'aivisspeech', styleId: 12 }
  const anna = { engine: 'aivisspeech', styleId: 21 }
  // 焦点は、選んでいる声（まお）。すぐ下の Anna を送る（2 つ下の Kyoko は OS の声なので送らない）
  await world.answer(list())
  expect(world.nearby()).toEqual([[anna]])
  await world.answer(list())
  expect(world.nearby(), '同じ一覧が届いても、送り直さない').toEqual([[anna]])
  // 焦点を動かしたときの命令は、描いた行から決める
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  // [説明, 焦点を動かす, そこまでに送った nearby]
  const cases = [
    ['Anna', () => personFocus($, KEY.anna), [[anna], [mao]]],
    ['同じ行', () => personFocus($, KEY.anna), [[anna], [mao]]],
    ['Kyoko（上の 2 つ）', () => personFocus($, KEY.kyoko), [[anna], [mao], [anna, mao]]],
    ['検索欄（一番上の声の上）', () => personFocus($, 'search'), [[anna], [mao], [anna, mao], [mao, anna]]],
    ['Claude Code の止まり場所（✕ など）', () => personFocus($, undefined), [[anna], [mao], [anna, mao], [mao, anna]]],
    ['ペインが入力を受け取ったとき', () => pluginFocus($, KEY.anna), [[anna], [mao], [anna, mao], [mao, anna]]],
  ] as const
  for (const [label, move, nearby] of cases) {
    await move()
    await world.clock.settle()
    expect(world.nearby(), label).toEqual(nearby)
  }
  await ui.unmount()
})

test('人が動かした焦点を置き直さないときも、一覧が届いて焦点の近くの声が変われば、nearby を送り直す', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await personFocus($, KEY.anna)
  await world.clock.settle()
  expect(world.nearby()).toEqual([[{ engine: 'aivisspeech', styleId: 21 }], [{ engine: 'aivisspeech', styleId: 12 }]])
  // Anna の下に声が増えた（Anna の位置は変わらないので、焦点は置き直さない）
  const hana = { uuid: 'u-hana', name: 'はな', styles: [{ id: 31, name: 'ノーマル' }] }
  await world.answer(list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, ANNA, hana] }] }))
  expect(world.nearby().at(-1)).toEqual([{ engine: 'aivisspeech', styleId: 31 }, { engine: 'aivisspeech', styleId: 12 }])
  await ui.unmount()
})

test('close を送ったあとは nearby を送らない。開き直したら、前に送ったものと同じでも、新しい係に送る', { plugins: [CLOSER] }, async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const anna = [{ engine: 'aivisspeech', styleId: 21 }]
  expect(world.nearby()).toEqual([anna])
  await $.command.run({ command: 'close-voice', ...TYPED })
  await world.answer(list({ current: null }))
  expect(world.nearby(), '閉じたあとに届いた一覧では送らない').toEqual([anna])

  await openPane($, world)
  await world.answer({ type: 'done' })
  await world.exit()
  await world.clock.settle()
  await world.answer(list(), 'helper-2')
  expect(world.nearby()).toEqual([anna, anna])
  expect(world.sent.at(-1), '新しい係に送る').toEqual({ type: 'nearby', voices: anna })
})

for (const surface of SURFACES) {
  // [焦点を持っているか（false は入力欄にキーがあるとき）]
  for (const isFocused of [true, false]) {
    test(`キャラクターの行をクリックすると、スタイルの一覧（スタイルの検索欄つき）を開き、鳴っている試し聞きを止める。スタイルの行をクリックすると、その声を決める（${surface}、ペインの焦点 ${isFocused}）`, async ($, on) => {
      const world = setUp(on)
      await openPane($, world)
      await world.answer(list())
      const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: { ...PANE_PROPS, isFocused } })
      await ui.press({ key: KEY.mao })
      const styles = { terminal: ['style:aivisspeech:11@0', 'style:aivisspeech:12@1'], desktop: ['back@0', 'style:aivisspeech:11@1', 'style:aivisspeech:12@2'] }[surface]
      expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(styles)
      expect((await ui.find({ type: 'Text', text: 'まお' }))?.props.bold).toBe(true)
      expect((await ui.find({ type: 'Input', key: 'search' }))?.props.placeholder).toBe('スタイルで絞り込む')
      const back = { terminal: 'Esc', desktop: '‹ 戻る' }[surface]
      expect((await ui.find({ type: 'Text', text: /^↑↓/ }))?.text).toBe(`↑↓ で選ぶ · Enter で決める · ${back} で戻る`)
      expect((await ui.findAll({ type: 'Button' })).map(button => button.text).slice(-2), '選んでいるスタイルの右の端に ✓').toEqual(['ノーマル', 'あまあま ✓'])
      expect(world.commands(), '切り替えたら stop（焦点を置いた行の試し聞きは、mod が焦点を置いてから。テストの道具では置かれない）').toEqual([{ type: 'list' }, { type: 'stop' }])
      await ui.press({ key: styles.at(-2) ?? '' })
      expect(world.commands().at(-1)).toEqual({ type: 'save', voice: { engine: 'aivisspeech', styleId: 11 } })
      expect((await ui.find({ type: 'Text', text: /保存/ }))?.text).toBe(FOOTER.saving)
      await ui.press({ key: styles.at(-1) ?? '' })
      expect(world.commands().filter(message => message.type === 'save'), '保存の答えを待っている間は、送り直さない').toHaveLength(1)
      await ui.unmount()
    })
  }
}

test('スタイルの一覧の「‹ 戻る」（Desktop と VS Code。Esc で戻れない画面）で、キャラクターの一覧に戻る（決めない）', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.anna })
  await ui.press({ key: 'back@0' })
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([KEY.mao, KEY.anna, KEY.kyoko])
  expect((await ui.find({ type: 'Input', key: 'search' }))?.props.placeholder).toBe('名前で絞り込む')
  expect(world.commands(), '開いたときと戻ったときに stop').toEqual([{ type: 'list' }, { type: 'stop' }, { type: 'stop' }])
  await ui.unmount()
})

test('OS の声の行をクリックすると、その声を決める', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    await ui.press({ key: KEY.kyoko })
    await ui.unmount()
  }
  expect(world.commands()).toEqual([{ type: 'list' }, { type: 'save', voice: { engine: 'os', osVoice: 'Kyoko' } }])
})

test('決めた答えが届くと、会話に「声: 名前」を出してペインを閉じる。読み上げをオンにしたときは、知らせの行と、要約の指示も渡す。done で係の標準入力を閉じ、係が終わったら閉じる', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.kyoko })
  await world.answer({ type: 'save', voice: { engine: 'os', osVoice: 'Kyoko' }, notice: '読み上げ: オフ → オン', prompt: '要約の指示' })
  expect(world.session.appended().map(row => row.message)).toEqual([
    { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text: '声: Kyoko' }] },
    { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text: '読み上げ: オフ → オン' }] },
    // 人の発言ではなく、次の返事のときに Claude が読む知らせ（isMeta）として残る
    { type: 'user', role: 'user', isMeta: true, content: [{ type: 'text', text: '要約の指示' }] },
  ])
  expect(world.closes).toEqual([{ id: PANE, origin: { kind: 'plugin' } }])
  await world.answer({ type: 'done' })
  expect(world.ended).toEqual(['helper-1'])
  await world.exit()
  expect(world.closed).toEqual(['helper-1'])
  await ui.unmount()

  // 読み上げがオンのまま（知らせも指示もない）
  const second = world.session.appended().length
  await openPane($, world)
  await world.answer(list(), 'helper-2')
  await world.answer({ type: 'save', voice: MAO_AMAAMA, notice: null, prompt: null }, 'helper-2')
  expect(world.session.appended().slice(second).map(row => row.message)).toEqual([
    { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text: '声: まお (あまあま)' }] },
  ])
})

test('保存できなかった答えでは、ペインを開いたまま 1 行で知らせ、続けて決められる', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.kyoko })
  await world.answer({ type: 'error', request: 'save', message: '書けなかった (EACCES)' })
  expect((await ui.find({ type: 'Text', text: /^声:/ }))?.text).toBe('声: 書けなかった (EACCES)')
  expect((await ui.find({ type: 'Text', text: /^↑↓/ }))?.text).toBe(FOOTER.characters)
  expect(world.closes).toEqual([])
  await ui.press({ key: KEY.kyoko })
  expect(world.commands().filter(message => message.type === 'save')).toHaveLength(2)
  await ui.unmount()
})

test('係が一覧を出せないとき（データフォルダがない、声を選べない OS）は 1 行で知らせ、そのあと係が終わっても、その 1 行を残す', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await world.answer({ type: 'error', request: null, message: 'この OS では、声を選べない' })
  await world.exit()
  expect((await ui.find({ type: 'Text', text: /^声の一覧/ }))?.text).toBe('声の一覧: この OS では、声を選べない')
  expect(world.closed).toEqual(['helper-1'])
  await ui.unmount()
})

test('係が done を返さずに終わったら（落ちたなど）、出す処理が止まったことを知らせる。試し聞きの答えは画面に出さない', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await world.answer({ type: 'preview', voice: { engine: 'os', osVoice: 'Kyoko' }, result: 'finished' })
  await world.answer({ type: 'unknown' })
  expect(await ui.find({ type: 'Text', text: /^声の一覧/ })).toBeUndefined()
  await world.exit()
  expect((await ui.find({ type: 'Text', text: /^声の一覧/ }))?.text).toBe('声の一覧: 出す処理が止まった (画面を閉じて開き直す)')
  expect([world.ended, world.closed]).toEqual([[], ['helper-1']])
  await ui.unmount()
})

test('エンジンの起動の途中と、OS の声の一覧を取っている間は、見出しの横で印を回し（100 ミリ秒ごとに次のコマ）、そろったら止める', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'starting', speakers: [] }], os: { state: 'loading', voices: [] } }))
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  const headings = async () => (await ui.findAll({ type: 'Text', text: /^(AivisSpeech|OS の声)/ })).map(text => text.text)
  expect(await headings()).toEqual(['AivisSpeech ⠋', 'OS の声 ⠋'])
  await world.clock.advance(100)
  expect(await headings()).toEqual(['AivisSpeech ⠙', 'OS の声 ⠙'])
  await world.answer(list())
  await world.clock.advance(300)
  expect(await headings()).toEqual(['AivisSpeech', 'OS の声'])
  await ui.unmount()
})

test('ペインの幅は中身に合わせる。横に並べているときは、一覧が届いて広くなったら同じ id で開き直して渡し直し（焦点は求めない）、上に開いているときは、横に並べたときに渡し直す', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  const long = { uuid: 'u-long', name: 'あ'.repeat(30), styles: [{ id: 1, name: 'ノーマル' }] }
  const wide = list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, long] }] })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: { ...PANE_PROPS, placement: 'inline' } })
  await world.answer(list())
  await world.answer(wide)
  expect(world.opens.map(open => open.columns), '上に開いている間は渡さない').toEqual([41])
  await ui.redraw({ ...PANE_PROPS, placement: 'dock' })
  await world.clock.settle()
  expect(world.opens.slice(1)).toEqual([{ id: PANE, title: '声を選ぶ', closeOnEscape: true, rows: 20, columns: 66 }])
  await world.answer(wide)
  expect(world.opens, '幅が変わらなければ開き直さない').toHaveLength(2)
  await world.answer(list())
  expect(world.opens.map(open => open.columns), '狭くなった').toEqual([41, 66, 41])
  await ui.unmount()
})

test('人がペインを閉じたら（Esc、✕）、係に close を送り、そのあとに届いた一覧でペインを開き直さない', { plugins: [CLOSER] }, async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'starting', speakers: [] }] }))
  await $.command.run({ command: 'close-voice', ...TYPED })
  expect(world.commands()).toEqual([{ type: 'list' }, { type: 'close' }])
  const long = { uuid: 'u-long', name: 'あ'.repeat(30), styles: [{ id: 1, name: 'ノーマル' }] }
  await world.answer(list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [long] }] }))
  expect(world.opens).toHaveLength(1)

  // すぐに開き直すと、前の係が片付けを終えるのを待ってから、新しい係を起動する
  await openPane($, world)
  expect(world.spawned).toHaveLength(1)
  await world.answer({ type: 'done' })
  await world.exit()
  await world.clock.settle()
  expect(world.spawned).toHaveLength(2)
  expect(world.commands().at(-1)).toEqual({ type: 'list' })
})

test('声を決めて mod がペインを閉じたあとに、広い一覧や、done のない終わりが届いても、ペインを開き直さない（mod が自分で閉じても、ui.close のフックは呼ばれない）', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.kyoko })
  await world.answer({ type: 'save', voice: { engine: 'os', osVoice: 'Kyoko' }, notice: null, prompt: null })
  expect(world.closes).toEqual([{ id: PANE, origin: { kind: 'plugin' } }])
  await ui.unmount()
  const long = { uuid: 'u-long', name: 'あ'.repeat(30), styles: [{ id: 1, name: 'ノーマル' }] }
  await world.answer(list({ engines: [{ engine: 'aivisspeech', displayName: 'AivisSpeech Engine', state: 'ready', speakers: [MAO, long] }] }))
  await world.exit()
  await world.clock.settle()
  expect(world.opens).toHaveLength(1)
})

test('閉じてすぐに開き直したとき、前の係（片付けの途中）から届いた一覧は、新しい画面に出さない', { plugins: [CLOSER] }, async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await $.command.run({ command: 'close-voice', ...TYPED })
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  expect((await ui.find({ type: 'Text', text: '読み込んでいます' }))?.text).toBe('読み込んでいます')
  expect(await ui.findAll({ type: 'Button' })).toEqual([])
  // 前の係が終わってから起動した、新しい係の一覧は出す
  await world.answer({ type: 'done' })
  await world.exit()
  await world.clock.settle()
  await world.answer(list(), 'helper-2')
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([KEY.mao, KEY.anna, KEY.kyoko])
  await ui.unmount()
})

test('保存を待っている間に人がペインを閉じ、そのあとで保存できなかったと届いたら、係に close を送って片付けさせる（ペインは開き直さない）', { plugins: [CLOSER] }, async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.kyoko })
  await ui.unmount()
  await $.command.run({ command: 'close-voice', ...TYPED })
  expect(world.commands().at(-1), '保存の途中に閉じたときは、まだ close を送らない').toEqual({ type: 'save', voice: { engine: 'os', osVoice: 'Kyoko' } })
  await world.answer({ type: 'error', request: 'save', message: '書けなかった (EACCES)' })
  expect(world.commands().at(-1)).toEqual({ type: 'close' })
  expect(world.opens).toHaveLength(1)
})

test('名前で絞り込むと、当てはまる行だけを描き、何もなければ「見つからない」と出す', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    await ui.input({ key: 'search', text: 'ａｎｎａ', kind: 'change' })
    expect((await ui.findAll({ type: 'Button' })).map(button => button.key), surface).toEqual(['speaker:aivisspeech:u-anna@1'])
    await ui.input({ key: 'search', text: 'ない名前' })
    expect((await ui.find({ type: 'Text', text: '見つからない' }))?.text, surface).toBe('見つからない')
    expect(await ui.findAll({ type: 'Button' }), surface).toEqual([])
    await ui.input({ key: 'search', text: '', kind: 'change' })
    expect(await ui.findAll({ type: 'Button' }), surface).toHaveLength(3)
    await ui.unmount()
  }
  expect(world.commands()).toEqual([{ type: 'list' }])
})

test('スタイルの一覧では、スタイルで絞り込む（キャラクターの名前と同じ比べ方。カタカナで打っても、ひらがなのスタイルに当たる）', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: KEY.mao })
  await ui.input({ key: 'search', text: 'アマ', kind: 'change' })
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(['style:aivisspeech:12@0'])
  await ui.input({ key: 'search', text: 'ない', kind: 'change' })
  expect((await ui.find({ type: 'Text', text: '見つからない' }))?.text).toBe('見つからない')
  await ui.unmount()
})

/** AivisHub の声（係の hub/models.js の hubVoices() の形） */
const hubVoice = (uuid: string, name: string, overrides: Message = {}): Message => ({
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
})
const KOHAKU = hubVoice('h-kohaku', 'コハク', { styles: [{ id: 0, name: 'ノーマル', hasSample: true }, { id: 1, name: 'ひそひそ', hasSample: false }] })
const NC = hubVoice('h-nc', '営利なし', { licenseType: 'ACML-NC 1.0', nonCommercial: true, styles: [{ id: 0, name: 'ノーマル', hasSample: false }] })
/** 全文のある Custom の声（見出しの前の空の行と、本文の幅を超える行） */
const CUSTOM = hubVoice('h-custom', 'カスタム', { licenseType: 'Custom', licenseText: `まえがき\n# 見出し\n${'あ'.repeat(40)}`, points: ['クレジットを書く'] })
/** fullvoice の形の一覧。行は [見出し AivisSpeech, まお, Anna, 見出し AivisHub の声, コハク, 営利なし, カスタム, 見出し OS の声, Kyoko] */
const hubList = (overrides: Message = {}): Message =>
  list({ hub: { engine: 'aivisspeech', state: 'ready', line: null, voices: [KOHAKU, NC, CUSTOM], ...overrides } })
const HUB_KEY = { kohaku: 'hub:h-kohaku@4', nc: 'hub:h-nc@5', custom: 'hub:h-custom@6' }

/** /voice-reply:fullvoice を打ち、mod が待たずに始めた係の起動が終わるまで進める */
async function openFullvoice($: Engine, world: { clock: { settle: () => Promise<void> } }) {
  const result = await $.command.run({ command: 'voice-reply:fullvoice', ...TYPED })
  await world.clock.settle()
  return result
}

test('/voice-reply:fullvoice を受けて、係を fullvoice の形で起動し、AivisHub の声を、見出し「AivisHub の声 (DL された回数の多い順)」の下に、右の印（試し聞きなし、営利目的では使えない、条件あり）と › を付けて描く', async ($, on) => {
  const world = setUp(on)
  expect(await openFullvoice($, world)).toEqual({})
  expect(world.spawned.map(child => child.argv)).toEqual([['node', `${ROOT}/scripts/voice-picker.js`, SESSION, 'fullvoice']])
  await world.answer(hubList({ line: 'AivisHub の一覧: 取れなかったので、前に取った一覧を出す (2026-12-10 に取ったもの)' }))
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    expect((await ui.find({ type: 'Text', text: /^AivisHub の声/ }))?.text, surface).toBe('AivisHub の声 (DL された回数の多い順)')
    expect((await ui.find({ type: 'Text', text: /^AivisHub の一覧/ }))?.text, surface).toBe('AivisHub の一覧: 取れなかったので、前に取った一覧を出す (2026-12-10 に取ったもの)')
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(button => button.key), surface).toEqual([KEY.mao, KEY.anna, HUB_KEY.kohaku, HUB_KEY.nc, HUB_KEY.custom, 'os:Kyoko@8'])
    expect(buttons.slice(2, 5).map(button => [button.props.label, button.text]), surface).toEqual([
      ['コハク', '  コハク ›'],
      ['営利なし', '  営利なし 試し聞きなし 営利目的では使えない ›'],
      ['カスタム', '  カスタム 条件あり ›'],
    ])
    expect((await ui.findAll({ type: 'Text', text: /^営利目的では使えない/ })).map(text => text.props.color), surface).toEqual(['warning'])
    await ui.unmount()
  }
})

test('/voice-reply:voice の形（一覧の hub が null）では、AivisHub の声の見出しも行も描かない', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  await world.answer(list({ hub: null }))
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  expect(await ui.find({ type: 'Text', text: /AivisHub/ })).toBeUndefined()
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual([KEY.mao, KEY.anna, 'os:Kyoko@4'])
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`AivisHub の声を押すと、その声のスタイルの一覧（スタイル、空の行、声の情報）を開き、スタイルを押すとライセンスの画面を開く。切り替えるたびに stop を送る（${surface}）`, async ($, on) => {
    const world = setUp(on)
    await openFullvoice($, world)
    await world.answer(hubList())
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    await ui.press({ key: HUB_KEY.kohaku })
    const back = { terminal: { keys: [], word: 'Esc' }, desktop: { keys: ['back@0'], word: '‹ 戻る' } }[surface]
    const offset = back.keys.length
    expect((await ui.findAll({ type: 'Button' })).map(button => [button.key, button.text])).toEqual([
      ...back.keys.map(key => [key, '‹ 戻る']),
      [`hubstyle:h-kohaku:0@${offset}`, 'ノーマル'],
      [`hubstyle:h-kohaku:1@${offset + 1}`, 'ひそひそ 試し聞きなし'],
    ])
    expect((await ui.find({ type: 'Text', text: 'コハク' }))?.props.bold).toBe(true)
    expect((await ui.find({ type: 'Input', key: 'search' }))?.props.placeholder).toBe('スタイルで絞り込む')
    expect((await ui.find({ type: 'Text', text: ' ' }))?.text, '空の行は、幅 1 の見えない文字で描く').toBe(' ')
    expect((await ui.find({ type: 'Text', text: /^大きさ/ }))?.text).toBe('大きさ: 約 251 MB (版 1.0.0)')
    expect((await ui.find({ type: 'Text', text: /^ライセンス/ }))?.text).toBe('ライセンス: ACML 1.0')
    expect((await ui.find({ type: 'Text', text: /^↑↓/ }))?.text).toBe(`↑↓ で試し聞き · Enter でライセンスを読む · ${back.word} で戻る`)
    expect(world.commands()).toEqual([{ type: 'list' }, { type: 'stop' }])

    await ui.press({ key: `hubstyle:h-kohaku:0@${offset}` })
    expect((await ui.find({ type: 'Text', text: 'コハク／ノーマル' }))?.props.bold).toBe(true)
    expect(await ui.find({ type: 'Input' }), 'ライセンスの画面には検索欄がない').toBeUndefined()
    expect((await ui.find({ type: 'Text', text: '入れる処理は、まだない' }))?.text).toBe('入れる処理は、まだない')
    expect((await ui.find({ type: 'Text', text: /^全文は/ }))?.text).toBe('全文は、AivisHub のこのモデルのページで読める')
    expect((await ui.find({ type: 'Text', text: /^https:/ }))?.text).toBe('https://hub.aivis-project.com/aivm-models/h-kohaku')
    expect((await ui.find({ type: 'Text', text: /^Enter/ }))?.text).toBe(`Enter で同意して入れる · ${back.word} で戻る`)
    expect(world.commands()).toEqual([{ type: 'list' }, { type: 'stop' }, { type: 'stop' }])
    await ui.unmount()
  })
}

test('ライセンスの画面の「‹ 戻る」はスタイルの一覧に、スタイルの一覧の「‹ 戻る」はキャラクターの一覧に戻る（Desktop と VS Code）。戻るたびに stop を送る', async ($, on) => {
  const world = setUp(on)
  await openFullvoice($, world)
  await world.answer(hubList())
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: HUB_KEY.kohaku })
  await ui.press({ key: 'hubstyle:h-kohaku:1@2' })
  await ui.press({ key: 'back@0' })
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toEqual(['back@0', 'hubstyle:h-kohaku:0@1', 'hubstyle:h-kohaku:1@2'])
  await ui.press({ key: 'back@0' })
  expect((await ui.findAll({ type: 'Button' })).map(button => button.key)).toContain(HUB_KEY.kohaku)
  expect(world.commands()).toEqual([{ type: 'list' }, ...Array(4).fill({ type: 'stop' })])
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`ライセンスの全文は、Markdown を読める形に直して描く（見出しは太字で、前に空の行）。ターミナルでは本文の幅で mod が折り返し、ほかの画面は画面に任せる（${surface}）`, async ($, on) => {
    const world = setUp(on)
    await openFullvoice($, world)
    await world.answer(hubList())
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: { ...PANE_PROPS, bodyColumns: 60 } })
    await ui.press({ key: HUB_KEY.custom })
    const firstStyle = { terminal: 'hubstyle:h-custom:0@0', desktop: 'hubstyle:h-custom:0@1' }[surface]
    await ui.press({ key: firstStyle })
    const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
    const start = texts.indexOf('まえがき')
    expect(texts.slice(start, start + 3)).toEqual(['まえがき', ' ', '見出し'])
    expect((await ui.findAll({ type: 'Text', text: '見出し' })).map(text => text.props.bold)).toContain(true)
    expect(texts.filter(text => /^あ+$/.test(text)).map(text => text.length), '本文の幅 60 桁（30 文字）で折り返すか').toEqual({ terminal: [30, 10], desktop: [40] }[surface])
    await ui.unmount()
  })
}
