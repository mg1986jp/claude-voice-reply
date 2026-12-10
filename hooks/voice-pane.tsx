/**
 * 声を選ぶ画面（#29）の mod。/voice-reply:voice を、同じ名前のスキル（skills/voice/）より先に受けてペインを開く。
 *
 * - ペインを開いたら、係（scripts/voice-picker.js）を 1 つ起動し、開いたタブのセッションを渡して、1 行の JSON で命令を送り、答えを読む
 *   （命令と答えの形は、係のファイルの頭の説明）。焦点が移ったら preview（上下の矢印で動かしたときと、人が Tab やクリックで動かしたとき）、
 *   焦点が移ったときと、一覧が届いたときに、焦点の近くの声を nearby（係が、裏で試し聞きを用意する。前に送ったものと同じなら送らない）、
 *   スタイルか OS の声で Enter なら save、決めずに閉じたら close を送る。
 *   save と close のあとは、係が done を返して自分で終わるのを待ってから、係を閉じる（シグナルで止めると、エンジンを残す片付けが行われない）
 * - 上下の矢印と Esc は ui.key で受け取り、焦点を自分で動かす（一覧がペインに入りきらないと、上下の矢印がスクロールになるため）。
 *   ui.key はターミナルだけで起きるので、ほかの画面（Desktop、VS Code）では、スタイルの一覧の一番上に「‹ 戻る」を出す
 * - 一覧の行は全部描き、ターミナルでは overflowY="scroll" の Box に入れる。マウスのホイール、トラックパッド、PageUp などでは、
 *   Claude Code がその Box の中だけをスクロールする（検索欄、知らせ、キーの説明は動かない）。スクロールでは焦点が動かないので、
 *   焦点の印は元の行に残り（行が見えなくなれば、印も見えない）、試し聞きもしない。焦点が動くと、Claude Code が焦点の行を見える所までスクロールする
 * - エンジンの起動の途中と、OS の声の一覧を取っている間は、見出しの横で印を回す（$.clock.every で、回す印のコマを $.state に書き、
 *   画面を描き直させる）。そろったら止め、画面を閉じたときと、係が終わったときにも止める
 * - 一覧が届いて行が増えたり減ったりしたら、覚えている行に焦点を置き直す（Claude Code は、焦点を同じ番目に残すため。行の key に一覧の中の
 *   位置を付けて描き、位置が変わった行を、次に描かれたあとで $.ui.focus が置く。drawnKey() の説明）。置き直しでは試し聞きしない
 * - ペインの幅は中身に合わせる（一番広い行の桁数。contentColumns()）。開くときに渡し、一覧や上の知らせが変わったら、同じ id で開き直して渡し直す
 *   （開いている id を開くと、2 つ目の画面は作らず、columns などを決め直す。横に並べているときだけ。上に開いているときは columns を使わない）
 * - 読み上げがオフのときに声を決めたら、係が返す 1 行（「読み上げ: オフ → オン」）を会話に出し、要約の指示（prompts/speak.md）を、
 *   次の返事のときに Claude が読む知らせとして渡す（そのセッションの始めにオフで、指示を受け取っていないため。toggle.js と同じ）
 * - Claude Code が v2.1.333 より古いと、このファイルは読み込まれない（mod の仕組みがあっても ui.key を知らない版は、読み込むときの検査で
 *   ファイルごと断る）。そのときは、代わりのフック（scripts/voice-fallback.js）とスキルが、版を上げる案内の 1 行を返す。
 *   v2.1.333 から v2.1.336 は、このファイルを読み込むが、画面に要る機能（係を起動する $.process.open は v2.1.336 から、一覧をスクロール
 *   させる overflowY="scroll" は v2.1.337 から）が足りない。そこで、開く前に $.session.version() で版を確かめ（isPaneSupported()）、
 *   足りなければ、開かずに代わりのフックと同じ 1 行を返す
 * - mod が自分で $.ui.close を呼んでも、自分の ui.close のフックは呼ばれない。mod が閉じるとき（声を決めた、ペインを置けない）は、
 *   閉じる前に、閉じた印を自分で付ける（closeOwnPane()）
 *
 * mod が持つのは、描く・キー・焦点・係とのやり取りと、回す印のタイマーだけ。次の焦点、Esc で何をするか、描く行の組み立て、印を回すか、
 * 一覧が届いたあとの焦点、ペインの幅などの判断は、voice-pane-logic.ts の純粋な関数に任せる（ui.key は claude plugin test から起こせないので、判断は node:test で確かめる）
 */
import { atom, read, update } from 'claude-code'
import type { Child, EngineInterface, Register, Timer } from 'claude-code'

import type { PaneState, PickerList, PickerVoice } from '../types'
import {
  BACK_LABEL,
  CHECK,
  HELPER_STOPPED_LINE,
  HINT_INDENT,
  MORE,
  NO_CHECK,
  PANE_TITLE,
  SEARCH_KEY,
  SEARCH_PLACEHOLDER,
  SEARCH_SUBMIT_LABEL,
  characterRows,
  contentColumns,
  drawnKey,
  escapeAction,
  firstFocusKey,
  focusAfterList,
  helperFailedLine,
  indexOfKey,
  isLoading,
  isPaneSupported,
  nearbyRequest,
  nextFocusKey,
  notPlacedLine,
  paneLayout,
  parseAnswer,
  positionKey,
  pressAction,
  previewRequest,
  rowKeyOf,
  savedNotices,
  errorLine,
  takesSideKey,
  shouldPreview,
  spinnerFrame,
  SPINNER_FRAMES,
  SPINNER_INTERVAL_MS,
  splitLines,
  TOO_OLD_LINE,
  toList,
  viewRows,
  voiceRowName,
} from './voice-pane-logic'
import type { Answer, FocusRow, NearbyRequest, PreviewRequest, Row } from './voice-pane-logic'

/** 受けるコマンド（プラグインのスキル。mod が足すコマンドの名前には「:」を使えないため、スキルの名前を先に受ける） */
const COMMAND = 'voice-reply:voice'
const PANE = 'voice'
/** ペインの本文の行数の望み（上に開くときの高さ。入りきらない分は、一覧をスクロールする） */
const PANE_ROWS = 20

const INITIAL: PaneState = { view: { kind: 'characters' }, query: '', focusKey: null, phase: 'open', line: null }
// 形を変えたら shape の札も変える（前の版が持っていた値を、初期値として読み直すため）
const pane = atom({ plugin: 'voice-reply', key: 'pane' } as const, INITIAL, { shape: 'pane-2' })
const voices = atom({ plugin: 'voice-reply', key: 'list' } as const, null as PickerList | null, { shape: 'list-1' })
/** 回す印の何コマ目か（タイマーが書くたびに、これを読んでいる画面が描き直される） */
const spin = atom({ plugin: 'voice-reply', key: 'spin' } as const, 0)

/** 係。finishing は save か close を送ったか、done は done が届いたか。paneId は、どの開き方の画面の係か */
type Helper = { token: Child; paneId: number; finishing: boolean; done: boolean }

/** 今の係（終わったら null） */
let helper: Helper | null = null
/** 前の係が終わったら resolve する（開き直したときに、前の係の片付けとエンジンの起動がぶつからないよう、終わるのを待つ） */
let lastExit: Promise<void> = Promise.resolve()
/** ペインを開いた回数（開き直す前の係が、新しい画面を閉じないため）と、開いているか */
let paneId = 0
let paneOpen = false
/**
 * 最後に描いた一覧。ui.key は 50 ms のうちに答えないとキーが先に進むので、$ を呼ばずに読めるよう、描くたびにここに写す
 * （描く値は $.state にあり、これはその写し。試し聞きの声も、ここの行から決める）
 */
let drawn: { view: PaneState['view']; rows: Row[]; keys: string[]; terminal: boolean } | null = null
/** 焦点のある行の key（ui.focus で知る） */
let focused: string | null = null
/** mod が上下の矢印で動かしている先（焦点を置き終えたら null。続けて押したときは、ここから次を決める） */
let requested: string | null = null
/** 人が焦点を動かしたか、検索欄に打ったか（まだなら、一覧が届くたびに、選んでいる声の行に焦点を置く） */
let moved = false
/** 最後に係に送った nearby（JSON の文字列。同じものを送り直さない。係は、nearby が来るたびに待つ時間を数え直すため） */
let sentNearby = ''
/** 見出しの横の印を回すタイマー（回していないときは null。ホットリロードでは、Claude Code が止める） */
let spinner: Timer | null = null
/** 最後に開いたときに渡した幅（中身の幅が変わったときだけ、開き直して渡し直す） */
let openedColumns: number | null = null
/** ペインを横に並べているか（最後に描いたときの席。上に開いているときは、幅を渡し直さない） */
let docked = false
/** 上に開いている間に中身の幅が変わったか（横に並べたら、渡し直す） */
let columnsPending = false

export const register: Register = on => {
  on('command.run', { command: COMMAND }, async $ => {
    // 画面に要る機能のない版では開かない（このファイルは読み込まれるが、係を起動できず、一覧を描けない）
    if (!isPaneSupported(await $.session.version())) return { text: TOO_OLD_LINE, isTextDisplayOnly: true }
    // 開いている画面にもう一度打ったときは、その画面に焦点を移すだけ
    const reopening = paneOpen && helper !== null && !helper.finishing
    if (!reopening) {
      paneId += 1
      stopSpinner()
      focused = null
      requested = null
      moved = false
      drawn = null
      sentNearby = ''
      docked = false
      columnsPending = false
      await update($, pane, () => INITIAL)
      await update($, voices, () => null)
    }
    paneOpen = true
    openedColumns = contentColumns(await read($, pane), await read($, voices))
    const opened = await $.ui.open({ ...paneArgs(openedColumns), focus: true })
    if (!opened.isPlaced) {
      await closeOwnPane($)
      return { text: notPlacedLine(opened.reason), isTextDisplayOnly: true }
    }
    if (!reopening) void startHelper($, paneId)
    return {}
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    // 閉じている途中に、幅を渡し直す $.ui.open（syncColumns()）が閉じたペインを開き直さないよう、閉じる前に閉じたことにする
    paneOpen = false
    const closed = await next(e)
    stopSpinner()
    const h = helper
    if (h !== null && !h.finishing) {
      h.finishing = true
      await sendTo($, h, { type: 'close' })
    }
    return closed
  })

  // 矢印と Esc（ターミナルだけ。ui.key は v2.1.333 から。ui.key を知らない版は、このファイルを読み込まない）
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['up', 'down'] }, async ($, e, next) => {
    const now = drawn
    if (now === null) return next(e)
    const target = nextFocusKey(now.keys, requested ?? focused, e.key === 'up' ? 'up' : 'down')
    if (target !== null) void moveFocus($, target)
    // 端でも受け取る（ペインをスクロールさせない）
    return {}
  })
  // ← と → は何もしない（行の上で Claude Code に渡すと、セッションが裏に回る）。検索欄では、入力欄が文字のカーソルを動かす
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['left', 'right'] }, async ($, e, next) => {
    if (!takesSideKey(requested ?? focused)) return next(e)
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    const now = drawn
    if (now === null || escapeAction(now.view) === 'close') return next(e)
    void goBack($)
    return {}
  })

  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined) return result
    // mod が自分で置いた焦点（上下の矢印、一覧の切り替え）では、このフックは呼ばれない（re-entry）。来るのは、人が動かしたときと、
    // ペインが入力を受け取ったときの焦点
    // 描いた key には一覧の中の位置が付いているので、行の key に戻して覚える
    const element = e.element === undefined ? null : rowKeyOf(e.element)
    if (e.origin.kind === 'person') moved = true
    focused = element
    await update($, pane, (state): PaneState => ({ ...state, focusKey: element }))
    if (shouldPreview(e.origin.kind, element)) void sendPreview($, element ?? '')
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const state = await read($, pane)
    const list = await read($, voices)
    const tick = await read($, spin)
    const terminal = e.surface === 'terminal'
    const layout = paneLayout(state, list, terminal)
    drawn = { view: state.view, rows: layout.rows, keys: layout.keys, terminal }
    docked = e.props.placement === 'dock'
    // 上に開いている間に中身の幅が変わっていたら、横に並べたときに渡し直す（描いている間は開けないので、描き終えてから）
    if (docked && columnsPending) {
      columnsPending = false
      $.clock.after(0, () => void syncColumns($))
    }
    // 描く key は、行の key に一覧の中の位置を付けたもの（drawnKey() の説明）
    const keyOf = (row: FocusRow, index: number) => positionKey(row.key, index)

    // スタイルの一覧と ‹ 戻る。右の端に、選んでいるスタイルの ✓（ターミナルの「成功」と同じ緑）を描く
    const button = (row: FocusRow, index: number, label: string, right: string) => (
      <Button key={keyOf(row, index)} label={label} onPress={() => press($, row)}>
        <Box flexDirection="row" justifyContent="space-between" width="100%">
          <Text wrap="truncate-end">{label}</Text>
          {right === CHECK ? <Text color="success">{right}</Text> : <Text dimColor>{right}</Text>}
        </Box>
      </Button>
    )
    // キャラクターの一覧（キャラクターと OS の声）。選んでいる声の行は、名前の前に緑の ✓、名前のすぐ後ろに (スタイル) を描く。
    // 右の端は、スタイルの一覧を開くキャラクターだけ › を描く
    const voiceButton = (row: Extract<Row, { kind: 'speaker' | 'os' }>, index: number, right: string) => {
      const { name, isCurrent } = voiceRowName(row)
      return (
        <Button key={keyOf(row, index)} label={name} onPress={() => press($, row)}>
          <Box flexDirection="row" justifyContent="space-between" width="100%">
            <Text wrap="truncate-end">
              {isCurrent ? <Text color="success">{`${CHECK} `}</Text> : NO_CHECK}
              {name}
            </Text>
            <Text dimColor>{right}</Text>
          </Box>
        </Button>
      )
    }
    const drawRow = (row: Row, index: number) => {
      switch (row.kind) {
        case 'heading':
          return (
            <Text bold wrap="truncate-end">
              {row.text}
              {row.isLoading ? <Text dimColor>{` ${spinnerFrame(tick)}`}</Text> : null}
              {row.note !== null ? <Text dimColor>{` (${row.note})`}</Text> : null}
            </Text>
          )
        case 'hint':
          // 名前の書き出し（焦点の印の 1 文字と、✓ の 2 文字のあと）にそろえる
          return (
            <Text dimColor wrap="truncate-end">
              {`${HINT_INDENT}${row.text}`}
            </Text>
          )
        case 'speaker':
          return voiceButton(row, index, MORE)
        case 'os':
          return voiceButton(row, index, '')
        case 'style':
          return button(row, index, row.style.name, row.isCurrent ? CHECK : '')
        case 'back':
          return button(row, index, BACK_LABEL, '')
      }
    }

    return (
      <Box flexDirection="column">
        {layout.hasSearch ? (
          <Input
            key={SEARCH_KEY}
            placeholder={SEARCH_PLACEHOLDER}
            value={state.query}
            submitLabel={SEARCH_SUBMIT_LABEL}
            onInput={value => setQuery($, value)}
            onSubmit={value => submitQuery($, value)}
          />
        ) : null}
        {layout.title !== null ? (
          <Text bold wrap="truncate-end">
            {layout.title}
          </Text>
        ) : null}
        {layout.lines.map(line => (
          <Text dimColor wrap="truncate-end">
            {line}
          </Text>
        ))}
        {/* 一覧だけをスクロールさせる（ターミナルだけ。ほかの画面は木の全体をスクロールする）。高さは付けない（ほかの行が残した分を使う） */}
        <Box overflowY="scroll" flexDirection="column">
          {layout.rows.map(drawRow)}
        </Box>
        <Text dimColor wrap="truncate-end">
          {layout.footer}
        </Text>
      </Box>
    )
  })
}

/** $.ui.open に渡すもの（開き直すときも、閉じ方と高さを渡し直す。開くたびに決め直されるため） */
function paneArgs(columns: number) {
  return { id: PANE, title: PANE_TITLE, closeOnEscape: true, rows: PANE_ROWS, columns } as const
}

/** 係を起動して、一覧を頼む。前の係がまだ片付けているときは、終わるのを待ってから起動する */
async function startHelper($: EngineInterface, id: number): Promise<void> {
  await lastExit
  // 待っている間に画面を閉じたか、開き直した（新しい開き方の係が起動する）
  if (!paneOpen || id !== paneId) return
  let exited = () => {}
  lastExit = new Promise<void>(resolve => {
    exited = resolve
  })
  try {
    const env = await $.process.hookEnv()
    const script = `${env.CLAUDE_PLUGIN_ROOT}/scripts/voice-picker.js`
    const { token } = await $.process.open({ argv: ['node', script, env.CLAUDE_CODE_SESSION_ID ?? ''], env })
    const h: Helper = { token, paneId: id, finishing: false, done: false }
    helper = h
    void readAnswers($, h, exited)
    // 起動を待っている間に画面を閉じたときは、すぐに片付けさせる
    if (!paneOpen || id !== paneId) {
      h.finishing = true
      await sendTo($, h, { type: 'close' })
      return
    }
    await sendTo($, h, { type: 'list' })
  } catch (err) {
    exited()
    await showLine($, id, helperFailedLine(err instanceof Error ? err.message : String(err)))
  }
}

/** 係の答えを、係が終わるまで読む。終わったら係を閉じる */
async function readAnswers($: EngineInterface, h: Helper, exited: () => void): Promise<void> {
  let rest = ''
  try {
    for (;;) {
      const piece = await $.process.read({ token: h.token })
      if ('exit' in piece) break
      if (piece.stream !== 'stdout' || !('text' in piece)) continue
      const split = splitLines(rest, piece.text)
      rest = split.rest
      for (const line of split.lines) await onAnswer($, h, parseAnswer(line))
    }
  } catch {
    // 読めなくなった（係が終わった）
  }
  if (helper === h) helper = null
  exited()
  // 一覧はもう変わらないので、印を止める（開き直したあとに前の係が終わったときは、新しい係の印なので止めない）
  if (h.paneId === paneId) stopSpinner()
  if (!h.done) await showLine($, h.paneId, HELPER_STOPPED_LINE, true)
  await $.process.close({ token: h.token }).catch(() => {})
}

async function onAnswer($: EngineInterface, h: Helper, answer: Answer | null): Promise<void> {
  switch (answer?.type) {
    case 'list': {
      // 前の開き方の係（閉じたあとの片付けの途中）の一覧は、今の画面の一覧ではない
      if (h.paneId !== paneId) return
      const list = toList(answer)
      // 届く前に描いていた行（焦点の行の位置が変わったかを見る。この一覧はまだ描かれていないので、前の一覧の行）
      const before = drawn?.rows ?? []
      await update($, voices, () => list)
      if (paneOpen) syncSpinner($, list)
      await realignFocus($, h, before)
      await syncColumns($)
      return
    }
    case 'save':
      await announceSaved($, answer)
      // 声は書けたので、画面を閉じる（係は、前もって読み込みとエンジンの片付けを続け、終わったら done を返す）
      if (paneOpen && h.paneId === paneId) await closeOwnPane($)
      return
    case 'error':
      if (answer.request === 'save') await saveFailed($, h, answer)
      // データフォルダがない、声を選べない OS（係はすぐに終わる）
      if (answer.request === null) await showLine($, h.paneId, errorLine(answer))
      return
    case 'done':
      // 係は、このあと自分で終わる。標準入力を閉じて、終わるのを待つ（readAnswers() が、終わったら係を閉じる）
      h.done = true
      await $.process.end({ token: h.token }).catch(() => {})
      return
    default:
    // 試し聞きの結果は、画面には出さない
  }
}

/**
 * 一覧が届いたあとに、焦点を置き直す（focusAfterList() が決めた行に）。人がまだ動かしていなければ、選んでいる声の行に置く。
 * 行が増えたり減ったりして、覚えている行の位置が変わったときは、その行に置き直す（Claude Code は焦点を同じ番目に残し、別の行に移るため）。
 * 人が動かしたのではないので、試し聞きはしない（mod が置いた焦点では、ui.focus のフックも呼ばれない）
 */
async function realignFocus($: EngineInterface, h: Helper, before: readonly Row[]): Promise<void> {
  if (!paneOpen || h.paneId !== paneId) return
  const state = await read($, pane)
  const rows = viewRows(state, await read($, voices), drawn?.terminal ?? true)
  const key = focusAfterList(rows, before, state.view, requested ?? focused, moved)
  if (key !== null) {
    await update($, pane, (now): PaneState => ({ ...now, focusKey: key }))
    void placeFocus($, key)
  }
  // 焦点を置き直さなくても、行が増えたり減ったりして、焦点の近くの声が変わることがある
  await sendNearby($, rows, key ?? requested ?? focused)
}

/**
 * ペインの幅を、中身の幅（contentColumns()）に合わせる。変わったときだけ、同じ id で開き直して渡し直す（焦点は求めない）。
 * 横に並べているときだけ（上に開いているときは columns を使わないので、横に並べたときに渡し直す）
 */
async function syncColumns($: EngineInterface): Promise<void> {
  const columns = contentColumns(await read($, pane), await read($, voices))
  // 読んでいる間に閉じたときも開き直さないよう、開く直前に確かめる
  if (!paneOpen || columns === openedColumns) return
  if (!docked) {
    columnsPending = true
    return
  }
  openedColumns = columns
  await $.ui.open(paneArgs(columns)).catch(() => {})
}

/**
 * 一覧に合わせて、見出しの横の印を回すか止める。起動の途中のエンジンか、取っている途中の OS の声の一覧があれば回し（もう回していれば
 * そのまま）、なければ止める。回している間は、SPINNER_INTERVAL_MS ごとにコマを進め、そのたびに画面が描き直される
 */
function syncSpinner($: EngineInterface, list: PickerList): void {
  if (!isLoading(list)) {
    stopSpinner()
    return
  }
  if (spinner !== null) return
  spinner = $.clock.every(SPINNER_INTERVAL_MS, () => {
    void update($, spin, tick => (tick + 1) % SPINNER_FRAMES.length).catch(() => {})
  })
}

/**
 * save が受けられなかった（書けなかったなど）。係は続くので、画面が開いていれば、開いたまま知らせ、続けて決められるようにする。
 * 保存を待っている間に人が画面を閉じていたら（閉じたときは保存の途中なので、close を送っていない）、close を送って片付けさせる
 */
async function saveFailed($: EngineInterface, h: Helper, answer: Extract<Answer, { type: 'error' }>): Promise<void> {
  if (!paneOpen || h.paneId !== paneId) {
    await sendTo($, h, { type: 'close' })
    return
  }
  h.finishing = false
  await update($, pane, (state): PaneState => ({ ...state, phase: 'open', line: errorLine(answer) }))
  await syncColumns($)
}

/**
 * mod が自分でペインを閉じる。自分の $.ui.close では、自分の ui.close のフックが呼ばれないので、閉じる前に閉じた印を付け、印を止める
 * （閉じたあとに一覧や知らせの行が届いても、幅を渡し直す $.ui.open（syncColumns()）で開き直さないため）。係には何も送らない
 * （声を決めたあとは、係が自分で片付けて終わる。ペインを置けなかったときは、係をまだ起動していない）
 */
async function closeOwnPane($: EngineInterface): Promise<void> {
  paneOpen = false
  stopSpinner()
  await $.ui.close({ id: PANE })
}

/** 見出しの横の印を止める（画面を閉じた、開き直した、係が終わった、そろった） */
function stopSpinner(): void {
  spinner?.cancel()
  spinner = null
}

/** 声を決めたことを会話に出す。読み上げをオンにしたときは、要約の指示も、次の返事のときに Claude が読む知らせとして渡す */
async function announceSaved($: EngineInterface, answer: Extract<Answer, { type: 'save' }>): Promise<void> {
  try {
    // 名前のない知らせは、ターミナルに描かれない（名前付きの行は、その 1 行目が薄い字で描かれる）
    for (const text of savedNotices(answer)) {
      await $.session.append({ message: { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text }] } })
    }
    if (answer.prompt) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: answer.prompt }] } })
  } catch {
    // 会話に足せなくても、声は書けている
  }
}

/** 画面の上に 1 行を出す（その開き方の画面が開いているときだけ）。keep なら、もう出ている行を残す */
async function showLine($: EngineInterface, id: number, line: string, keep = false): Promise<void> {
  if (!paneOpen || id !== paneId) return
  await update($, pane, (state): PaneState => ({ ...state, phase: 'open', line: keep ? (state.line ?? line) : line }))
  await syncColumns($)
}

async function sendTo(
  $: EngineInterface,
  h: Helper,
  message: { type: 'list' | 'close' } | { type: 'save'; voice: PickerVoice } | PreviewRequest | NearbyRequest,
): Promise<void> {
  try {
    await $.process.send({ token: h.token, text: `${JSON.stringify(message)}\n` })
  } catch {
    // 係がもう終わっている（readAnswers() が知らせる）
  }
}

/** 焦点が key に移ったことを係に知らせる。声の行なら試し聞きし、声のない所（検索欄、‹ 戻る）なら、読んでいる試し聞きを止める */
async function sendPreview($: EngineInterface, key: string): Promise<void> {
  const h = helper
  const now = drawn
  if (h === null || h.finishing || now === null) return
  await sendTo($, h, previewRequest(now.rows[indexOfKey(now.rows, key)]))
  await sendNearby($, now.rows, key)
}

/** 焦点の近くの声を係に知らせる（nearbyRequest()。係が、裏で試し聞きを用意する）。前に送ったものと同じなら送らない */
async function sendNearby($: EngineInterface, rows: readonly Row[], key: string | null): Promise<void> {
  const h = helper
  if (h === null || h.finishing) return
  const message = nearbyRequest(rows, key)
  const text = JSON.stringify(message)
  if (text === sentNearby) return
  sentNearby = text
  await sendTo($, h, message)
}

/**
 * 上下の矢印で焦点を動かし、置けたら、その声で試し聞きする（検索欄なら、試し聞きを止める）。焦点の行が見えていなければ、Claude Code が
 * 見える所までスクロールする。mod が置いた焦点では ui.focus のフックが呼ばれないので、試し聞きはここで送る
 */
async function moveFocus($: EngineInterface, key: string): Promise<void> {
  requested = key
  moved = true
  await update($, pane, (state): PaneState => ({ ...state, focusKey: key }))
  const placed = await placeFocus($, key)
  if (requested === key) requested = null
  if (placed) await sendPreview($, key)
}

/**
 * 焦点を key の行に置き、置けたら覚える。置けたかを返す
 * （一覧を切り替えたときは、焦点がもうその行にあって ui.focus が来ないことがあるので、ui.focus を待たずに覚える）。
 * 渡す key は、次に描く一覧の中の位置を付けたもの（drawnKey()）。まだ描かれていなければ、$.ui.focus が描かれるまで待つ
 */
async function placeFocus($: EngineInterface, key: string): Promise<boolean> {
  const element = drawnKey(viewRows(await read($, pane), await read($, voices), drawn?.terminal ?? true), key)
  if (element === null) return false
  try {
    const result = await $.ui.focus({ requestId: PANE, key: element })
    if (result.deny !== undefined) return false
  } catch {
    // ペインがもう閉じたなど。焦点は前のまま
    return false
  }
  focused = key
  return true
}

/** スタイルの一覧から、キャラクターの一覧に戻る（決めない）。焦点は、開いていたキャラクターの行に戻す */
async function goBack($: EngineInterface): Promise<void> {
  const state = await read($, pane)
  if (state.view.kind !== 'styles') return
  const key = state.view.speakerKey
  requested = null
  await update($, pane, (now): PaneState => ({ ...now, view: { kind: 'characters' }, focusKey: key }))
  void placeFocus($, key)
}

async function press($: EngineInterface, row: FocusRow): Promise<void> {
  const action = pressAction(row, await read($, voices))
  switch (action.kind) {
    case 'open':
      requested = null
      await update($, pane, (state): PaneState => ({ ...state, view: action.view, focusKey: action.focusKey }))
      if (action.focusKey !== null) void placeFocus($, action.focusKey)
      return
    case 'save':
      await save($, action.voice)
      return
    case 'back':
      await goBack($)
  }
}

/** 決めた声を係に送る。答え（save か error）は readAnswers() が受ける */
async function save($: EngineInterface, voice: PickerVoice): Promise<void> {
  const h = helper
  if (h === null || h.finishing) return
  h.finishing = true
  await update($, pane, (state): PaneState => ({ ...state, phase: 'saving', line: null }))
  await sendTo($, h, { type: 'save', voice })
}

async function setQuery($: EngineInterface, value: string): Promise<void> {
  moved = true
  await update($, pane, (state): PaneState => ({ ...state, query: value }))
}

/** 検索欄で Enter。絞り込んだ一覧の最初の行に焦点を移す */
async function submitQuery($: EngineInterface, value: string): Promise<void> {
  await setQuery($, value)
  const key = firstFocusKey(characterRows(await read($, voices), value))
  if (key !== null) void placeFocus($, key)
}
