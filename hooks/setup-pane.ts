/**
 * エンジンを入れる窓（#103）の mod。/voice-reply:setup は hooks/voice-pane.ts が受けて（claude plugin validate が、そのファイルの文字を読んで
 * 受けるコマンドを確かめるため）、ここの runSetupCommand() を呼ぶ。窓のほかのフック（描く、キー、焦点、閉じる、読み込み直し）は、
 * voice-pane.ts の register から registerSetupPane() で足す。
 *
 * - 窓は 1 つ。上はエンジンの一覧（名前、版、状態。↑↓ で選ぶ）、横線、下は焦点のあるエンジンの説明（scripts/setup.js の list の sections。お客さんが読む製品の仕様表）。
 *   説明が入りきらないときは、下の欄だけをスクロールする（PgUp と PgDn は、ライセンスの画面と同じく ui.key の action で 1 画面ずつ）。
 *   焦点を別のエンジンに動かしたら、説明の一番上に戻す
 * - Enter（行のボタン）で入れ始め（setup.js の install）、窓をすぐ閉じる。窓の中にはバーを出さない。古い版が入っているエンジンは、
 *   表の版に入れ替える（Enter to update）。同じ版が入っている、入れている途中のエンジンなどは、何もしない（setup-pane-logic.ts の enterAction()）
 * - 窓を閉じたあとは、$.ui.status でプロンプトの下に進み具合の 1 行を出す（setup.js の progress を POLL_INTERVAL_MS ごとに読み直す。
 *   2 つ入れているときは 1 行にまとめる。残り時間は DL の間だけ）。入れ終わった・失敗した（入れ始めてすぐの失敗も、stopped も）は、
 *   その 1 行と、会話の 1 行で出す。結果の 1 行は RESULT_LINE_MS のあとに消す（会話の 1 行は残る）
 * - 窓を開き直したとき、入れている途中のエンジンの行は、状態の欄に回る印と短い言葉（⠋ Installing）だけを出す。ほかの所で始めた入れ方も、
 *   一覧で見つけたら、プロンプトの下の 1 行で見張る
 * - 読み込み直したとき（session.start）に入れている途中なら、1 行の見張りを始め直す（ホットリロードでは、Claude Code がタイマーを止め、
 *   このファイルの変数も初めに戻るため）
 * - 開いている間ずっと動かしておく係は作らない。setup.js の mod の形を、その都度 $.process.run で呼ぶ（runModScript()）
 *
 * 描く木は、voice-pane.ts と同じく、JSX も h() も使わず、要素の関数を直接呼んで作る。判断は setup-pane-logic.ts の純粋な関数に置き、
 * 2 つの窓が使い回す部品は pane-parts.ts（$ を使うもの）と voice-pane-logic.ts（判断だけのもの）から使う
 */
import { atom, read, update } from 'claude-code'
import type { CommandRunResult, EngineInterface, On, Timer } from 'claude-code'

import type { SetupEngine, SetupPaneState } from '../types'
import {
  appendNotices,
  BLANK_LINE,
  focusElement,
  newPaneWidth,
  nextSpinnerTick,
  paneRendered,
  paneWidthToSend,
  restartPaneWidth,
  runModScript,
  scrollToStart,
  startSpinnerTimer,
  stopSpinnerTimer,
} from './pane-parts'
import type { SpinnerTimer } from './pane-parts'
import {
  addWatches,
  advanceWatches,
  badArgsLine,
  baselineFailedLine,
  baselineOf,
  endLine,
  enterAction,
  initialFocus,
  installStart,
  isSetupSpinning,
  listFailedLine,
  parseSetupAnswer,
  pendingWatch,
  replaceEnd,
  RULE_CHAR,
  setupColumns,
  setupLayout,
  setupRequest,
  SETUP_TITLE,
  specLines,
  startedWatch,
  unknownEngineLine,
  watchesFromList,
  watchesInProgress,
  watchStatusText,
} from './setup-pane-logic'
import type { ResultEntry, SetupAnswer, SpecLine, SpecText, Watch, WatchEnd } from './setup-pane-logic'
import { nextFocusKey, notPlacedLine, scrollKeyPatch, SPINNER_FRAMES, SPINNER_INTERVAL_MS, statusLineText, statusTextProps } from './voice-pane-logic'
import type { StatusLine } from './voice-pane-logic'

const PANE = 'setup'
/** ペインの本文の行数の望み（上に開くときの高さ。入りきらない分は、説明をスクロールする） */
const PANE_ROWS = 20
/** setup.js の mod の形 */
const SCRIPT = 'setup.js'
/** list と install を待つ上限（hooks/hooks.json の、同じ処理のフックの timeout と同じ 30 秒。ポートと見張り役も確かめるため） */
const LIST_TIMEOUT_MS = 30_000
/** progress を待つ上限（ファイルだけを読むので、すぐ終わる） */
const PROGRESS_TIMEOUT_MS = 10_000
/**
 * 進み具合を読み直す間（ミリ秒）。入れる処理は、DL の間 1 秒に 1 回書く（setup.js の PROGRESS_INTERVAL_MS）が、読むたびに Node を
 * 1 つ起動するので、長い DL（Mac の VOICEVOX ENGINE は 1 時間近い）でも重くならないよう 2 秒にする
 */
const POLL_INTERVAL_MS = 2_000
/** 進み具合を続けて読めなかったら、見張りをやめる回数 */
const MAX_POLL_FAILURES = 5
/** 結果の 1 行を、プロンプトの下に出しておく時間（会話の 1 行は残る） */
const RESULT_LINE_MS = 60_000

const INITIAL: SetupPaneState = { engines: null, focusKey: null, line: null }
// 形を変えたら shape の札も変える（前の版が持っていた値を、初期値として読み直すため）
const setupPane = atom({ plugin: 'voice-reply', key: 'setup' } as const, INITIAL, { shape: 'setup-2' })
/** 窓の中で回す印の何コマ目か（声を選ぶ画面の印とは別に数える。両方の窓が開いていても、速く回らないように） */
const setupSpin = atom({ plugin: 'voice-reply', key: 'setupSpin' } as const, 0)

/** 窓が開いているか */
let paneOpen = false
/** 窓を開いた回数（前に開いたときに頼んだ一覧が、新しい窓に届かないように） */
let openCount = 0
/** 焦点のあるエンジンの名前（ui.focus で知る）と、mod が上下の矢印で動かしている先（置き終えたら null） */
let focused: string | null = null
let requested: string | null = null
/** 最後に描いた一覧（ui.key は 50 ms のうちに答えないとキーが先に進むので、$ を呼ばずに読めるよう、描くたびにここに写す） */
let drawn: { keys: string[]; engines: SetupEngine[] } | null = null
/** 窓の中で印を回すタイマー */
const spinner: SpinnerTimer = { timer: null }
/** 窓の幅を、中身の幅（setupColumns()）に合わせるための覚え（pane-parts.ts の PaneWidth） */
const width = newPaneWidth()

/** 見張っているエンジン（入れている途中、入れ替えている途中、入れ始めの答えを待っている） */
let watches: Watch[] = []
/** 出しておく結果の 1 行 */
let results: ResultEntry[] = []
/** プロンプトの下の 1 行の、回る印のコマ */
let statusTick = 0
/** 印を回して 1 行を書き直すタイマーと、進み具合を読み直すタイマー（見張るものがなければ null） */
let ticker: Timer | null = null
let poller: Timer | null = null
/** 進み具合を読んでいる途中か（重ねて読まない）と、続けて読めなかった回数 */
let polling = false
let pollFailures = 0
/** 最後に $.ui.status に渡した文（同じなら渡し直さない） */
let shownStatus: string | undefined

/** /voice-reply:setup を受ける（voice-pane.ts の command.run から呼ぶ。打った引数で、窓を開くか、入れ始めるか決める） */
export async function runSetupCommand($: EngineInterface, args: string): Promise<CommandRunResult> {
  const request = setupRequest(args)
  switch (request.kind) {
    case 'open':
      return openPane($, request.engine)
    case 'install':
      void startInstall($, request.engine)
      return {}
    case 'bad':
      return { text: badArgsLine(args), isTextDisplayOnly: true }
  }
}

/** 窓のフックを足す（voice-pane.ts の register から呼ぶ） */
export function registerSetupPane(on: On): void {
  // 読み込み直したとき（新しいセッション、ホットリロード）に入れている途中なら、プロンプトの下の 1 行の見張りを始め直す
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    void resumeWatches($)
    return result
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    // 閉じている途中に、幅を渡し直す $.ui.open（syncColumns()）が閉じた窓を開き直さないよう、閉じる前に閉じたことにする
    paneOpen = false
    const closed = await next(e)
    stopSpinnerTimer(spinner)
    return closed
  })

  // 上下の矢印は、焦点をエンジンの行の間で動かす（説明が入りきらないと、上下の矢印がスクロールになるため、自分で動かす）
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['up', 'down'] }, async ($, e, next) => {
    const now = drawn
    if (now === null) return next(e)
    const target = nextFocusKey(now.keys, requested ?? focused, e.key === 'up' ? 'up' : 'down')
    if (target !== null) void moveFocus($, target)
    // 端でも受け取る（窓をスクロールさせない）
    return {}
  })
  // PageUp と PageDown は、説明を 1 画面ずつスクロールさせる（ライセンスの画面と同じ）
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['pageup', 'pagedown'] }, async ($, e, next) => {
    return next({ ...e, ...scrollKeyPatch(e.key) })
  })
  // ← と → は何もしない（行の上で Claude Code に渡すと、セッションが裏に回る。この窓には文字を打つ欄がない）
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['left', 'right'] }, async () => ({}))

  // 人が Tab やクリックで焦点を動かしたとき（mod が自分で置いた焦点では呼ばれない）
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined) return result
    focused = e.element ?? null
    await showItemsOf($, focused)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const state = await read($, setupPane)
    const tick = await read($, setupSpin)
    const terminal = e.surface === 'terminal'
    const layout = setupLayout(state, terminal)
    drawn = { keys: layout.keys, engines: state.engines ?? [] }
    // 上に開いている間に中身の幅が変わっていたか、ターミナルの幅が変わったら、描き終えてから渡し直す（paneRendered()）
    const resync = paneRendered(width, e.props.placement, e.viewport?.columns ?? null)
    if (resync.sync) $.clock.after(0, () => void syncColumns($))
    if (resync.force) $.clock.after(0, () => void syncColumns($, true))

    const statusText = (line: StatusLine) => Text(statusTextProps(line, tick))
    // 一覧の 1 行（名前、版、状態の 3 つの欄。名前と版の欄の幅は、どの行でも同じ）
    const engineButton = (row: (typeof layout.rows)[number]) =>
      Button({
        key: row.key,
        label: row.displayName,
        onPress: () => press($, row.key),
        children: Box({
          flexDirection: 'row',
          gap: 2,
          children: [
            Box({ width: layout.columns.name, flexShrink: 0, children: Text({ wrap: 'truncate-end', children: row.displayName }) }),
            Box({ width: layout.columns.version, flexShrink: 0, children: Text({ dimColor: true, wrap: 'truncate-end', children: row.version }) }),
            Box({ flexShrink: 1, children: statusText(row.status) }),
          ],
        }),
      })
    // 説明の 1 行（見出しは太字、項目名は薄い色、値は通常の色。薄い色の行と、写して打つコマンドの行（太字）もある）
    const specText = (line: SpecText) =>
      Text({ bold: line.style === 'command', dimColor: line.style === 'dim', wrap: 'wrap', children: line.text || BLANK_LINE })
    const specRow = (line: SpecLine) => {
      switch (line.kind) {
        case 'heading':
          return Text({ bold: true, wrap: 'wrap', children: line.text })
        case 'blank':
          return Text({ children: BLANK_LINE })
        case 'row':
          return Box({
            flexDirection: 'row',
            paddingLeft: line.indent,
            children: [
              line.headColumns === 0
                ? null
                : Box({ width: line.headColumns, flexShrink: 0, children: Text({ dimColor: line.headDim, wrap: 'truncate-end', children: line.head }) }),
              Box({ flexDirection: 'column', flexShrink: 1, children: line.lines.map(specText) }),
            ],
          })
      }
    }
    const rule = Text({ dimColor: true, wrap: 'truncate-end', children: RULE_CHAR.repeat(Math.max(1, e.props.bodyColumns)) })
    const spec = layout.focused === undefined ? [] : specLines(layout.focused.sections, terminal ? e.props.bodyColumns : null)

    return Box({
      flexDirection: 'column',
      children: [
        layout.line === null ? null : statusText(layout.line),
        layout.rows.map(engineButton),
        rule,
        // 説明だけをスクロールさせる（ターミナルだけ。ほかの画面は木の全体をスクロールする）。高さは付けない（ほかの行が残した分を使う）
        Box({ overflowY: 'scroll', flexDirection: 'column', children: spec.map(specRow) }),
        rule,
        layout.footer === '' ? null : Text({ dimColor: true, wrap: 'truncate-end', children: layout.footer }),
      ],
    })
  })
}

/** $.ui.open に渡すもの（開き直すときも、閉じ方と高さを渡し直す。開くたびに決め直されるため） */
function paneArgs(columns: number) {
  return { id: PANE, title: SETUP_TITLE, closeOnEscape: true, rows: PANE_ROWS, columns } as const
}

/** setup.js を mod の形で起動して、答えを読む。起動できなかった、答えを読めなかったときは、answer が null で、failure にわけ。例外を投げない */
async function runSetup($: EngineInterface, args: readonly string[], timeoutMs: number): Promise<{ answer: SetupAnswer | null; failure: string | null }> {
  try {
    const answer = parseSetupAnswer(await runModScript($, SCRIPT, args, { timeoutMs }))
    return { answer, failure: answer === null ? 'no answer' : null }
  } catch (err) {
    return { answer: null, failure: err instanceof Error ? err.message : String(err) }
  }
}

/** 窓を開き、一覧を頼む（wanted は焦点を置くエンジンの名前）。開いている窓に打ったときは、その窓のまま一覧を読み直す */
async function openPane($: EngineInterface, wanted: string | null): Promise<CommandRunResult> {
  openCount += 1
  const id = openCount
  const reopening = paneOpen
  paneOpen = true
  requested = null
  if (!reopening) {
    focused = null
    drawn = null
    restartPaneWidth(width)
    await update($, setupPane, () => INITIAL)
  }
  // 一覧が届く前は、上限の幅を頼む（読み終わったあとと同じ幅で開き、開いたあとに幅が変わらないように。setupColumns()）
  const columns = setupColumns(await read($, setupPane))
  width.opened = columns
  const opened = await $.ui.open({ ...paneArgs(columns), focus: true })
  if (!opened.isPlaced) {
    await closeOwnPane($)
    return { text: notPlacedLine(opened.reason, SETUP_TITLE), isTextDisplayOnly: true }
  }
  await syncSpinner($)
  void loadList($, id, wanted, true)
  return {}
}

/**
 * 一覧を読み、窓に出す（その開き方の窓が開いているときだけ）。wanted は焦点を置くエンジンの名前（なければ今の焦点のまま）。
 * watchFound なら、入れている途中のエンジンを、プロンプトの下の 1 行で見張る
 */
async function loadList($: EngineInterface, id: number, wanted: string | null, watchFound: boolean): Promise<void> {
  const { answer, failure } = await runSetup($, ['list'], LIST_TIMEOUT_MS)
  if (!paneOpen || id !== openCount) return
  if (answer?.type === 'list') {
    const key = initialFocus(answer.engines, wanted, focused)
    await update($, setupPane, (): SetupPaneState => ({ engines: answer.engines, focusKey: key, line: unknownEngineLine(wanted, answer.engines) }))
    if (watchFound) watchMore($, watchesFromList(answer.engines))
    if (key !== null && key !== focused && (await focusElement($, PANE, key))) focused = key
  } else {
    await update($, setupPane, (state): SetupPaneState => ({ ...state, line: listFailedLine(answer, failure) }))
  }
  await syncSpinner($)
  await syncColumns($)
}

/** 窓の幅を、中身の幅（setupColumns()）に合わせる（変わったときだけ渡し直す。paneWidthToSend()）。force は、ターミナルの幅が変わったとき */
async function syncColumns($: EngineInterface, force = false): Promise<void> {
  const columns = setupColumns(await read($, setupPane))
  if (paneWidthToSend(width, columns, paneOpen, force)) await $.ui.open(paneArgs(columns)).catch(() => {})
}

/** 窓の中の印を、回すか止める（isSetupSpinning()） */
async function syncSpinner($: EngineInterface): Promise<void> {
  if (!paneOpen || !isSetupSpinning(await read($, setupPane))) {
    stopSpinnerTimer(spinner)
    return
  }
  startSpinnerTimer($, spinner, () => {
    void update($, setupSpin, nextSpinnerTick).catch(() => {})
  })
}

/** mod が自分で窓を閉じる（自分の $.ui.close では、自分の ui.close のフックが呼ばれないので、閉じる前に閉じた印を付け、印を止める） */
async function closeOwnPane($: EngineInterface): Promise<void> {
  paneOpen = false
  stopSpinnerTimer(spinner)
  await $.ui.close({ id: PANE })
}

/** 上下の矢印で焦点を動かす。説明をそのエンジンのものにし、一番上に戻してから、焦点を置く */
async function moveFocus($: EngineInterface, key: string): Promise<void> {
  requested = key
  await showItemsOf($, key)
  const placed = await focusElement($, PANE, key)
  if (requested === key) requested = null
  if (placed) focused = key
}

/** 説明を key のエンジンのものにし、変わったら説明の一番上に戻す（エンジンの行でない所に焦点が移ったときは、何もしない） */
async function showItemsOf($: EngineInterface, key: string | null): Promise<void> {
  if (key === null || drawn?.keys.includes(key) !== true) return
  const before = (await read($, setupPane)).focusKey
  if (key === before) return
  await update($, setupPane, (state): SetupPaneState => ({ ...state, focusKey: key }))
  await scrollToStart($, PANE)
}

/** エンジンの行で Enter（Desktop と VS Code ではクリック）。入れられるなら、窓を閉じてから入れ始める（enterAction()）。ほかは何もしない */
async function press($: EngineInterface, name: string): Promise<void> {
  const engine = drawn?.engines.find(one => one.name === name)
  if (enterAction(engine) === null) return
  await closeOwnPane($)
  await startInstall($, name)
}

/**
 * name のエンジンを入れ始める（setup.js の install）。頼む前に進み具合を読み、名前と版と、前の回の state.json の startedAt を覚える
 * （前の回の結果を、今の結果にしないため。baselineOf()）。読めなければ、頼まずに、そのわけの 1 行を出して終わる（baselineFailedLine()）。
 * 答えを待つ間も、プロンプトの下に「Preparing」の 1 行を出す。始めたら見張り、何も始めなかったら、その 1 行を出す
 */
async function startInstall($: EngineInterface, name: string): Promise<void> {
  const progress = await runSetup($, ['progress'], PROGRESS_TIMEOUT_MS)
  if (progress.answer?.type !== 'progress') {
    showResults($, [baselineFailedLine(name, progress.answer, progress.failure)])
    return
  }
  const { label, before } = baselineOf(name, progress.answer.engines)
  // もう見張っているエンジン（入れている途中）は、待つ見張りを足さない（setup.js が installing と答えるので、今の見張りのまま）
  const already = watches.some(watch => watch.name === name)
  if (!already) watchMore($, [pendingWatch(label, before)])
  const { answer, failure } = await runSetup($, ['install', name], LIST_TIMEOUT_MS)
  const start = installStart(answer, failure, label)
  if (already) return
  if (start.kind === 'watch') {
    watches = watches.map(watch => (watch.name === name && watch.pending ? startedWatch(watch, start) : watch))
    syncTimers($)
    void poll($)
    return
  }
  // 何も始めなかったので、待っていた見張りを外し、見張るものがなくなったらタイマーも止める
  watches = watches.filter(watch => !(watch.name === name && watch.pending))
  syncTimers($)
  showResults($, [start.line])
}

/** 読み込み直したとき。入れている途中のエンジンを見張り直す。なければ、前のプロンプトの下の 1 行を消す（前の読み込みが出したもの） */
async function resumeWatches($: EngineInterface): Promise<void> {
  const { answer } = await runSetup($, ['progress'], PROGRESS_TIMEOUT_MS)
  const found = answer?.type === 'progress' ? watchesInProgress(answer.engines) : []
  if (found.length === 0 && watches.length === 0 && results.length === 0) {
    shownStatus = undefined
    $.ui.status(undefined)
    return
  }
  watchMore($, found)
}

/** 見張りを足し、タイマーを合わせて、1 行を書き直す。途中のものを見つけて足したときは、すぐに進み具合を読む（残り時間をすぐ出すため） */
function watchMore($: EngineInterface, added: readonly Watch[]): void {
  const before = watches.length
  watches = addWatches(watches, added)
  syncTimers($)
  renderStatus($)
  if (watches.slice(before).some(watch => !watch.pending)) void poll($)
}

/** 見張るものがあれば、印を回すタイマーと進み具合を読むタイマーを動かし、なければ止める（答えを待つ見張りだけなら、読まない） */
function syncTimers($: EngineInterface): void {
  if (watches.length > 0 && ticker === null) {
    ticker = $.clock.every(SPINNER_INTERVAL_MS, () => {
      statusTick = (statusTick + 1) % SPINNER_FRAMES.length
      renderStatus($)
    })
  }
  if (watches.length === 0) {
    ticker?.cancel()
    ticker = null
  }
  const reading = watches.some(watch => !watch.pending)
  if (reading && poller === null) poller = $.clock.every(POLL_INTERVAL_MS, () => void poll($))
  if (!reading) {
    poller?.cancel()
    poller = null
  }
}

/** 進み具合を読み直して、見張りを進める。終わったエンジンは、結果の 1 行を出し、窓が開いていれば一覧を読み直す */
async function poll($: EngineInterface): Promise<void> {
  if (polling) return
  polling = true
  try {
    const { answer, failure } = await runSetup($, ['progress'], PROGRESS_TIMEOUT_MS)
    if (answer?.type !== 'progress') {
      pollFailed($, failure ?? 'unexpected answer')
      return
    }
    pollFailures = 0
    const step = advanceWatches(watches, answer.engines)
    watches = step.watches
    syncTimers($)
    // 終わったエンジンがあれば、結果の 1 行を出すときに書き直す（先に書き直すと、結果が出る前に 1 行が一度消える）
    if (step.ended.length === 0) renderStatus($)
    else await finish($, step.ended)
  } finally {
    polling = false
  }
}

/** 進み具合を読めなかった。続けて MAX_POLL_FAILURES 回読めなければ、答えを待っていない見張りをやめ、そのわけを出す */
function pollFailed($: EngineInterface, failure: string): void {
  pollFailures += 1
  if (pollFailures < MAX_POLL_FAILURES) return
  pollFailures = 0
  const ended = watches.filter(watch => !watch.pending).map((watch): WatchEnd => ({ watch, status: 'unreadable', error: failure }))
  watches = watches.filter(watch => watch.pending)
  syncTimers($)
  void finish($, ended)
}

/**
 * 見張りが終わった。入れ替えの結果は一覧で決め（replaceEnd()）、結果の 1 行を出す。窓が開いていれば、一覧を読み直す。進み具合を読めずに
 * やめたとき（unreadable）は、一覧に入れている途中と出ても見張り直さない（読めないまま、同じ知らせを繰り返さないため。窓を開き直せば見張る）
 */
async function finish($: EngineInterface, ended: readonly WatchEnd[]): Promise<void> {
  const needsList = ended.some(end => end.status === 'check')
  const list = needsList ? await runSetup($, ['list'], LIST_TIMEOUT_MS) : null
  const engines = list?.answer?.type === 'list' ? list.answer.engines : null
  showResults($, ended.map(end => endLine(replaceEnd(end, engines))))
  const unreadable = ended.some(end => end.status === 'unreadable')
  if (paneOpen) await loadList($, openCount, null, !unreadable)
}

/** 結果の 1 行を、プロンプトの下に RESULT_LINE_MS の間出し、会話にも 1 行ずつ出す */
function showResults($: EngineInterface, lines: readonly StatusLine[]): void {
  const entries = lines.map((line): ResultEntry => ({ line }))
  results = [...results, ...entries]
  renderStatus($)
  void appendNotices($, lines.map(line => statusLineText(line, 0)), 'setup')
  $.clock.after(RESULT_LINE_MS, () => {
    results = results.filter(result => !entries.includes(result))
    renderStatus($)
  })
}

/** プロンプトの下の 1 行を書き直す（変わったときだけ $.ui.status に渡す。見張るものも結果もなければ消す） */
function renderStatus($: EngineInterface): void {
  const text = watchStatusText(watches, results, statusTick)
  if (text === shownStatus) return
  shownStatus = text
  $.ui.status(text)
}
