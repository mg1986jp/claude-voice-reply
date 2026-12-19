/**
 * エンジンを入れる窓の mod（hooks/setup-pane.ts。/voice-reply:setup は hooks/voice-pane.ts が受ける）のテスト
 *   claude plugin test .
 *
 * 動きの細かい確かめとカバレッジは、偽の Claude Code で動かす test/setup-pane.test.js（npm test）が受け持つ。ここは、要素の使い方と $ の
 * 呼び方（会話の知らせの名前、プロンプトの下の 1 行）を、本物の Claude Code が断らないことを確かめるために流す（偽物は断らないため）。
 * setup.js は起動しない。mod の $.process.run にこのテストが答え、頼まれた命令を書き留める。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { UNLOADED_COLUMNS } from './setup-pane-logic'

const PLUGIN = 'voice-reply'
const PANE = 'setup'
const ROOT = '/plugin-root'
/** 人がコマンドを打ったときの、コマンドの入力（ターミナルの全画面、254 列） */
const TYPED = { args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 254 } } as const
const PANE_PROPS = { title: 'Engine setup', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
/**
 * 窓の木のすぐ下に描くもの（一覧のボタン 2 つ、横線、説明（仕様表）の Box、横線、キーの説明）と、説明の Box の overflowY（ターミナルだけ。ほかの画面は、
 * その指定を外し、木の全体をスクロールする）。焦点のあるエンジンは入っている（Enter で何もしない）ので、ターミナルのほかはキーの説明を描かない
 */
const PARTS = {
  terminal: [['Button', undefined], ['Button', undefined], ['Text', undefined], ['Box', 'scroll'], ['Text', undefined], ['Text', undefined]],
  desktop: [['Button', undefined], ['Button', undefined], ['Text', undefined], ['Box', undefined], ['Text', undefined]],
  vscode: [['Button', undefined], ['Button', undefined], ['Text', undefined], ['Box', undefined], ['Text', undefined]],
  mobile: [['Button', undefined], ['Button', undefined], ['Text', undefined], ['Box', undefined], ['Text', undefined]],
} as const

type Message = Record<string, unknown>

const engine = (name: string, displayName: string, version: string, overrides: Message = {}): Message => ({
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
})
/** 説明の、項目名と値の行（値は文。dim なら薄い色、breakAfter はパスの区切り） */
const value = (text: string, fields: Message = {}): Message => ({ text, dim: false, breakAfter: null, ...fields })
const LIST = {
  type: 'list',
  engines: [
    engine('aivisspeech', 'AivisSpeech Engine', '1.3.1', {
      status: 'installed',
      installedVersion: '1.3.1',
      sections: [
        { heading: '動作環境', rows: [{ kind: 'item', label: 'OS', values: [value('macOS 13 以降')] }] },
        { heading: '外部への送信', rows: [{ kind: 'bullet', text: '動作の記録', lines: [{ text: '送信するとき', bullet: false }, { text: '起動', bullet: true }] }] },
        { heading: 'インストール先', rows: [{ kind: 'item', label: 'データ', values: [value('/Users/user/data', { breakAfter: '/' }), value('残ります', { dim: true })] }] },
        { heading: '音声', rows: [{ kind: 'item', label: '声', values: [value('')] }] },
        { heading: '手動で起動する場合', rows: [{ kind: 'text', text: 'ターミナルで' }, { kind: 'command', text: 'run-aivis --port 10101' }] },
      ],
    }),
    engine('voicevox', 'VOICEVOX ENGINE', '0.26.2', { sections: [{ heading: 'ストレージの使用量', rows: [{ kind: 'item', label: 'DL するファイル', values: [value('約 1.9 GB')] }] }] }),
  ],
}
const VOICEVOX = { name: 'voicevox', displayName: 'VOICEVOX ENGINE', version: '0.26.2' }
/** VOICEVOX ENGINE の state.json（progress の答え） */
const progressOf = (status: string, startedAt: string): Message => ({
  type: 'progress',
  engines: [
    {
      ...VOICEVOX,
      state: { status, step: 'download', downloaded: 620, total: 1000, startedAt, updatedAt: '2026-12-15T10:02:00.000Z', finishedAt: null, error: null },
      replace: null,
    },
  ],
})

/**
 * Claude Code の代わりのフックを置く。返すもの:
 *   opens, closes  mod の $.ui.open と $.ui.close に渡されたもの
 *   runs           setup.js に頼んだ命令（mod のあとの引数）と、$.process.run に渡された init
 *   statuses       $.ui.status に渡された文（プロンプトの下の 1 行）
 *   progress       progress の答え（並べた順に返し、最後のものを返し続ける）
 */
function setUp(on: On) {
  const clock = mock.clock(on)
  const session = mock.session(on)
  const world = {
    clock,
    session,
    opens: [] as Message[],
    closes: [] as Message[],
    runs: [] as Message[],
    statuses: [] as (string | undefined)[],
    progress: [
      progressOf('failed', '2026-12-01T00:00:00.000Z'),
      progressOf('installing', '2026-12-15T10:00:00.000Z'),
      progressOf('done', '2026-12-15T10:00:00.000Z'),
    ],
  }
  const ANSWERS = {
    list: (): Message => LIST,
    install: (): Message => ({ type: 'install', engine: 'voicevox', outcome: 'started', problems: [], error: null }),
    progress: (): Message => {
      const next = world.progress[0] as Message
      world.progress.splice(0, Math.min(1, world.progress.length - 1))
      return next
    },
  }
  on('ui.open', (_, e) => {
    world.opens.push({ ...e })
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    world.closes.push({ ...e })
    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    world.statuses.push(e.text)
    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: ROOT } }))
  on('session.version', () => ({ value: { version: '2.1.340', base: '2.1.340' } }))
  on('ui.focus', { plugin: '*' }, () => ({}))
  on('process.run', (_, e) => {
    world.runs.push({ command: e.argv.slice(3).join(' '), init: { ...e.init } })
    const answer = ANSWERS[e.argv[3] as keyof typeof ANSWERS]()
    return { value: { exitCode: 0, stdout: JSON.stringify(answer), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return world
}

/** /voice-reply:setup を打ち、mod が待たずに始めた一覧の読み込みが終わるまで進める */
async function openPane($: Engine, world: { clock: { settle: () => Promise<void> } }) {
  const result = await $.command.run({ command: 'voice-reply:setup', ...TYPED })
  await world.clock.settle()
  return result
}

/** 描いた木の要素（plain data） */
type Drawn = { type: string; props: Record<string, unknown>; children?: unknown[] }
const childrenOf = (element: Drawn): Drawn[] => [element.children].flat().filter((child): child is Drawn => typeof child === 'object' && child !== null)

test('/voice-reply:setup を受けて上限の幅（UNLOADED_COLUMNS）で窓を開き、setup.js の list を読んで、一覧のボタン、横線、説明（ターミナルでは overflowY="scroll" の Box）、横線、キーの説明を描く', async ($, on) => {
  const world = setUp(on)
  expect(await openPane($, world)).toEqual({})
  expect(world.opens[0]).toEqual({ id: PANE, title: 'Engine setup', focus: true, closeOnEscape: true, rows: 20, columns: UNLOADED_COLUMNS })
  expect(world.runs).toEqual([{ command: 'list', init: { env: { CLAUDE_PLUGIN_ROOT: ROOT }, timeoutMs: 30_000 } }])
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: PANE, props: PANE_PROPS })
    const parts = childrenOf((await ui.drawn()) as unknown as Drawn)
    expect(parts.map(part => [part.type, part.props.overflowY]), surface).toEqual(PARTS[surface])
    expect((await ui.find({ type: 'Button', key: 'voicevox' }))?.props.label, surface).toBe('VOICEVOX ENGINE')
    expect((await ui.find({ type: 'Text', text: 'Not installed' }))?.text, surface).toBe('Not installed')
    expect((await ui.find({ type: 'Text', text: '✔ Installed' }))?.text, surface).toBe('✔ Installed')
    // 説明：見出しは太字、項目名と注記は薄い色、コマンドは太字。箇条書きの印「・」と「- 」も描く
    const styles = { heading: ['外部への送信', 'bold'], label: ['データ', 'dimColor'], note: ['残ります', 'dimColor'], command: ['run-aivis --port 10101', 'bold'] } as const
    for (const [part, [text, style]] of Object.entries(styles)) expect((await ui.find({ type: 'Text', text }))?.props[style], `${surface}:${part}`).toBe(true)
    for (const text of ['・', '- ', '動作の記録', '送信するとき', '起動', '/Users/user/data']) expect((await ui.find({ type: 'Text', text }))?.text, `${surface}:${text}`).toBe(text)
    await ui.unmount()
  }
  expect(world.statuses).toEqual([])
})

test('入っていないエンジンのボタンを押すと、窓を閉じて入れ始め、プロンプトの下に進み具合の 1 行を出し、入れ終わったら 1 行と会話の知らせで伝え、1 分後に 1 行を消す', async ($, on) => {
  const world = setUp(on)
  await openPane($, world)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: PANE, props: PANE_PROPS })
  await ui.press({ key: 'voicevox' })
  await world.clock.settle()
  expect(world.closes).toEqual([{ id: PANE, origin: { kind: 'plugin' } }])
  expect(world.runs.map(run => run.command)).toEqual(['list', 'progress', 'install voicevox', 'progress'])
  expect(world.statuses.slice(0, 2)).toEqual(['⠋ VOICEVOX ENGINE Preparing', '⠋ VOICEVOX ENGINE 62% · ~2 min left'])
  await world.clock.advance(2_000)
  expect(world.statuses.at(-1)).toBe('✔ VOICEVOX ENGINE 0.26.2 installed')
  expect(world.session.appended().map(row => row.message)).toEqual([
    { type: 'system', name: 'voice-reply.setup', content: [{ type: 'text', text: '✔ VOICEVOX ENGINE 0.26.2 installed' }] },
  ])
  await world.clock.advance(60_000)
  expect(world.statuses.at(-1)).toBe(undefined)
  await ui.unmount()
})
