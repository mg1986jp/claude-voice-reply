/**
 * エンジンを入れる窓（hooks/setup-pane.ts。#103）の判断。mod は、描く・キー・焦点・scripts/setup.js とのやり取り・タイマーだけを持ち、
 * ここを呼ぶ。ここは $ を使わない純粋な関数だけを置く（画面やスクリプトを用意せずに、場合分けを確かめられるようにするため）。
 *
 * 窓の作り（上から）:
 *   ✖ の 1 行（一覧を読めなかった、打った名前のエンジンがない。なければ描かない）。一覧が届くまでは、回る印の「Loading engines…」
 *   エンジンの一覧（名前、版、状態。矢印で選ぶ。engineRows()）
 *   横線
 *   焦点のあるエンジンの説明（scripts/setup.js の list の sections。お客さんが読む製品の仕様表。見出しごとに、項目名と値の 2 列や箇条書きを
 *   並べる。specLines()。入りきらないときは、ここだけをスクロールする）
 *   横線
 *   キーの説明（setupFooter()）
 *
 * プロンプトの下の 1 行（$.ui.status。watchStatusText()）:
 *   ⠋ VOICEVOX ENGINE 62% · ~3 min left                         入れている途中（残り時間は DL の間だけ）
 *   ⠋ AivisSpeech Engine Extracting | VOICEVOX ENGINE 12% · …    2 つ入れているときは 1 行にまとめる
 *   ✔ VOICEVOX ENGINE 0.26.2 installed                           入れ終わった（会話にも同じ 1 行を出す）
 *   ✖ VOICEVOX ENGINE install failed - （わけ）                  失敗した（入れ始めてすぐの失敗も、stopped も。会話にも出す）
 *
 * 状態の言葉は、声を選ぶ画面と同じく、英語の短い形と印にする（.claude/CLAUDE.md の「画面に出す文」）。説明の項目は、scripts/setup.js が
 * 返す日本語のまま出す（#81 で見直す）。エンジンの名前で分ける書き方をしない（エンジンの違いは、setup.js の答えに入っている）
 */
import type { SetupEngine, SetupLastRun, SetupPaneState, SetupSection, SetupSpecRow, SetupStepProgress } from '../types'
import { DONE_MARK, displayWidth, FAIL_MARK, FOCUS_MARK_COLUMNS, GAP_COLUMNS, parseTagged, statusLineText, wrapSpans } from './voice-pane-logic'
import type { StatusLine } from './voice-pane-logic'

/** 窓の題名（窓を開けないときの 1 行の頭にも使う） */
export const SETUP_TITLE = 'Engine setup'
/** 一覧が届くまで、一覧の所に出す 1 行 */
export const LOADING_LINE: StatusLine = { mark: 'spinner', text: 'Loading engines…', tone: 'dim' }
/** 一覧と説明、説明とキーの説明を分ける横線の 1 文字（窓の幅だけ並べる） */
export const RULE_CHAR = '─'
/** プロンプトの下の 1 行で、エンジンとエンジン、途中と結果を分ける */
const SEGMENT_GAP = ' | '
/** 説明の箇条書きの頭（scripts/engines/setup-text.js の bullets() と同じ）と、折り返した 2 行目からの字下げ */
/** 残り時間を見積もり始めるまでに、DL を続けた時間（始めてすぐは、速さが定まらないため） */
const MIN_ESTIMATE_MS = 5_000
/**
 * 入れ始めを頼んでから、入れる処理が書き始めるのを待つ、進み具合を読む回数の上限（過ぎたら、始まらなかったことにする）。mod は 2 秒ごとに
 * 読むので、約 30 秒。時刻ではなく読んだ回数で数え、前の回の結果かどうかも、mod の時刻と比べずに、頼む前の state.json の startedAt と
 * 比べて決める（Watch の before。2 つのプロセスの時計を比べず、ここを時計なしの純粋な関数にしておくため）
 */
export const START_WAIT_POLLS = 15

// ---- scripts/setup.js の mod の形の答え（setup.js の頭の説明が正本） ----

/** progress の state（setup で入れたときの state.json の中身。status の stopped は、入れる処理が動いていないのに installing のまま） */
export type SetupRunState = {
  status: 'installing' | 'done' | 'failed' | 'stopped'
  step: string | null
  downloaded: number | null
  total: number | null
  startedAt: string | null
  updatedAt: string | null
  finishedAt: string | null
  error: string | null
}

/** progress の 1 つのエンジン。replace は入れ替えている途中の進み具合（from は入れ替える前の版）。途中でなければ null */
export type SetupProgressEngine = {
  name: string
  displayName: string
  version: string
  state: SetupRunState | null
  replace: (SetupStepProgress & { from: string }) | null
}

/** install の outcome（started と replaceStarted は、入れ始めた・入れ替え始めた。ほかは、何も始めなかったわけ） */
export type SetupInstallOutcome =
  | 'started'
  | 'replaceStarted'
  | 'installed'
  | 'installing'
  | 'replacing'
  | 'customUrl'
  | 'running'
  | 'portBusy'
  | 'problems'
  | 'replaceStartFailed'
  | 'startFailed'

export type SetupAnswer =
  | { type: 'list'; engines: SetupEngine[] }
  | { type: 'install'; engine: string; outcome: SetupInstallOutcome; problems: string[]; error: string | null }
  | { type: 'progress'; engines: SetupProgressEngine[] }
  | { type: 'error'; reason: string; detail: string | null }

/** setup.js の mod の形の答え（1 行の JSON）を読む。読めないときと、知らない答えは null */
export function parseSetupAnswer(text: string): SetupAnswer | null {
  return parseTagged<SetupAnswer>(text, 'type', ['list', 'install', 'progress', 'error'])
}

// ---- コマンドの引数 ----

/**
 * /voice-reply:setup の引数ですること（scripts/setup.js の parseArgs() と同じ形を受ける）
 *   open     窓を開く（engine は焦点を置くエンジンの名前。引数なしと status は null）
 *   install  窓を開かずに入れ始める
 *   bad      使えない形
 */
export type SetupRequest = { kind: 'open'; engine: string | null } | { kind: 'install'; engine: string } | { kind: 'bad' }

export function setupRequest(args: string): SetupRequest {
  const [first, second, ...rest] = args.trim().toLowerCase().split(/\s+/).filter(word => word !== '')
  if (first === undefined || (first === 'status' && second === undefined)) return { kind: 'open', engine: null }
  if (second === undefined) return { kind: 'open', engine: first }
  if (second === 'install' && rest.length === 0) return { kind: 'install', engine: first }
  return { kind: 'bad' }
}

/** 使えない形の引数を打ったときの 1 行 */
export function badArgsLine(args: string): string {
  return `${SETUP_TITLE}: unknown option "${args.trim()}". Use no option, an engine name, or an engine name and install.`
}

// ---- 窓の一覧 ----

/** 一覧の 1 行（key はエンジンの名前。version は入っている版、入っていなければ表の版） */
export type EngineRow = { key: string; displayName: string; version: string; status: StatusLine }

export function engineRows(engines: readonly SetupEngine[]): EngineRow[] {
  return engines.map(engine => ({ key: engine.name, displayName: engine.displayName, version: versionOf(engine), status: engineStatusLine(engine) }))
}

/** 一覧の版の欄に出す版（入っていれば、起動する版。入っていなければ、入れる版） */
export function versionOf(engine: SetupEngine): string {
  return engine.installedVersion ?? engine.version
}

/**
 * 一覧の状態の欄（英語の短い形と印。色は tone）。入れている途中と入れ替えている途中は、回る印と短い言葉だけにする（進み具合は、
 * プロンプトの下の 1 行で見る。同じ進み具合を 2 か所に出さない）
 */
export function engineStatusLine(engine: SetupEngine): StatusLine {
  switch (engine.status) {
    case 'installing':
      return { mark: 'spinner', text: 'Installing', tone: 'dim' }
    case 'replacing':
      return { mark: 'spinner', text: 'Updating', tone: 'dim' }
    case 'installed':
      return engine.update === 'older'
        ? { mark: null, text: `Update available: ${engine.version}`, tone: 'warning' }
        : { mark: DONE_MARK, text: 'Installed', tone: 'success' }
    case 'external':
      return { mark: null, text: 'Running outside this plugin', tone: 'dim' }
    case 'noAsset':
      return { mark: null, text: 'Not available for this PC', tone: 'dim' }
    case 'notInstalled':
      return lastRunLine(engine.lastRun)
  }
}

/** 入っていないエンジンの状態の欄（前に入れようとして失敗した・止まったときは、それを出す） */
function lastRunLine(lastRun: SetupLastRun | null): StatusLine {
  switch (lastRun?.status) {
    case 'failed':
      return { mark: FAIL_MARK, text: 'Install failed', tone: 'error' }
    case 'stopped':
      return { mark: FAIL_MARK, text: 'Install stopped', tone: 'error' }
    default:
      return { mark: null, text: 'Not installed', tone: 'dim' }
  }
}

/**
 * そのエンジンの行で Enter を押したときにすること。入っていなければ入れる。古い版が入っていれば、表の版に入れ替える（setup.js の
 * install が入れ替えを始める）。同じ版が入っている、入れている途中、この PC 向けの配布物がない、プラグインの外で動いているときと、
 * 表より新しい版か比べられない版が入っているとき（表を古い版に戻したとき。#58）は、何もしない（null）
 */
export function enterAction(engine: SetupEngine | undefined): 'install' | 'update' | null {
  if (engine?.status === 'notInstalled') return 'install'
  if (engine?.status === 'installed' && engine.update === 'older') return 'update'
  return null
}

/** キーの説明の Enter の所（Enter で何もしないエンジンでは null。前に失敗した・止まったエンジンは、もう一度入れる） */
function enterHint(engine: SetupEngine | undefined): string | null {
  switch (enterAction(engine)) {
    case 'install': {
      const last = engine?.lastRun?.status
      return last === 'failed' || last === 'stopped' ? 'Enter to try again' : 'Enter to install'
    }
    case 'update':
      return 'Enter to update'
    case null:
      return null
  }
}

/**
 * 窓の一番下のキーの説明。ターミナルでないとき（Desktop、VS Code）は、矢印、PgUp と PgDn、Esc が来ないので、Enter の所だけにする
 * （窓の中をクリックして選び、スクロールは画面が受ける）
 */
export function setupFooter(engine: SetupEngine | undefined, terminal: boolean): string {
  const enter = enterHint(engine)
  const parts = terminal ? ['↑↓ to select', enter, 'PgUp/PgDn to scroll', 'Esc to close'] : [enter]
  return parts.filter((part): part is string => part !== null).join(' · ')
}

/** 一覧の版の欄と名前の欄の幅（どのエンジンでも同じ所に並ぶよう、一番広いものに合わせる。入れ替えても欄が動かないよう、両方の版で測る） */
export function engineColumns(engines: readonly SetupEngine[]): { name: number; version: number } {
  return {
    name: Math.max(0, ...engines.map(engine => displayWidth(engine.displayName))),
    version: Math.max(0, ...engines.flatMap(engine => [engine.version, engine.installedVersion ?? ''].map(displayWidth))),
  }
}

// ---- 窓の説明（焦点のあるエンジンの仕様表） ----

/** 見出しの下の行の頭の字下げ */
const SPEC_INDENT = 2
/** 項目名の欄の幅（字下げのあと。全角は 2 桁と数える）。値の頭を、どの項目でもそろえる */
export const SPEC_LABEL_COLUMNS = 18
/** 箇条書きの印（見出しの下は「・」、その下は「- 」） */
const SPEC_BULLET = '・'
const SPEC_SUB_BULLET = '- '

/** 説明の文の 1 行。style は normal、dim（薄い色）、command（そのまま写して打つコマンド。太字で、折り返さない） */
export type SpecText = { text: string; style: 'normal' | 'dim' | 'command' }
/** 折り返す前の文（breakAfter は、そのすぐ後ろで折り返す区切り。パスの値だけ。ほかは null） */
type SpecSource = SpecText & { breakAfter: string | null }
/**
 * 説明を描く 1 行
 *   heading  見出し（太字）
 *   blank    見出しと見出しの間の空行
 *   row      indent 桁あけて、head（項目名か箇条書きの印。headColumns 桁の欄。headDim なら薄い色）を置き、その後ろに lines を縦に並べる
 *            （どの行も lines の頭の位置から始まり、折り返した行もそこから続く。headColumns が 0 なら、head の欄はない）
 */
export type SpecLine =
  | { kind: 'heading'; text: string }
  | { kind: 'blank' }
  | { kind: 'row'; indent: number; head: string; headColumns: number; headDim: boolean; lines: SpecText[] }

/**
 * 説明（見出しごとの行）を、描く行にする。columns は本文の幅（ターミナルでは、句読点が行の頭に来ないよう、mod が折り返す。
 * wrapSpans()）。null なら折り返さない（ほかの画面は、画面が折り返す）
 */
export function specLines(sections: readonly SetupSection[], columns: number | null): SpecLine[] {
  return sections.flatMap((section, index): SpecLine[] => [
    ...(index === 0 ? [] : [{ kind: 'blank' } as const]),
    { kind: 'heading', text: section.heading },
    ...section.rows.flatMap(row => specRowLines(row, columns)),
  ])
}

/** 見出しの下の 1 行を、描く行にする（箇条書きは、印の行と、その下に続ける行） */
function specRowLines(row: SetupSpecRow, columns: number | null): SpecLine[] {
  const plain = (text: string): SpecSource[] => [{ text, style: 'normal', breakAfter: null }]
  switch (row.kind) {
    case 'item': {
      const values = row.values.map((value): SpecSource => ({ text: value.text, style: value.dim ? 'dim' : 'normal', breakAfter: value.breakAfter }))
      return [specRow(SPEC_INDENT, row.label, SPEC_LABEL_COLUMNS, true, values, columns)]
    }
    case 'bullet': {
      // 下に続ける行は、「・」の後ろの位置にそろえる
      const inner = SPEC_INDENT + displayWidth(SPEC_BULLET)
      const sub = (line: (typeof row.lines)[number]) =>
        line.bullet ? specRow(inner, SPEC_SUB_BULLET, displayWidth(SPEC_SUB_BULLET), false, plain(line.text), columns) : specRow(inner, '', 0, false, plain(line.text), columns)
      return [specRow(SPEC_INDENT, SPEC_BULLET, displayWidth(SPEC_BULLET), false, plain(row.text), columns), ...row.lines.map(sub)]
    }
    case 'text':
      return [specRow(SPEC_INDENT, '', 0, false, plain(row.text), columns)]
    case 'command':
      return [specRow(SPEC_INDENT, '', 0, false, [{ text: row.text, style: 'command', breakAfter: null }], columns)]
  }
}

/**
 * indent 桁あけて head の欄を置き、その後ろに文を並べる行（文は残りの幅で折り返す。パスは区切りのすぐ後ろで折り返す。
 * コマンドは、写して打つため折り返さない）
 */
function specRow(indent: number, head: string, headColumns: number, headDim: boolean, texts: readonly SpecSource[], columns: number | null): SpecLine {
  const width = columns === null ? null : columns - indent - headColumns
  const wrap = (one: SpecSource) => (one.breakAfter === null ? wrapText(one.text, width) : wrapPath(one.text, one.breakAfter, width))
  const lines = texts.flatMap((one): SpecText[] =>
    one.style === 'command' ? [{ text: one.text, style: one.style }] : wrap(one).map(text => ({ text, style: one.style })),
  )
  return { kind: 'row', indent, head, headColumns, headDim, lines }
}

/**
 * パスを columns 桁ごとに折り返す（null なら折り返さない）。区切り（separator）のすぐ後ろで折り返し、名前や版の途中で切らない。
 * 1 つの区切りの間が幅に入りきらないときだけ、幅いっぱいで分ける（splitByWidth()）。空白を含むすべての文字を残す
 * （文の折り返し（wrapText()）は、折り返す所の空白を捨てるので、パスには使わない。例：/Users/First Last の空白）
 */
function wrapPath(text: string, separator: string, columns: number | null): string[] {
  if (columns === null) return [text]
  const width = Math.max(1, columns)
  // 区切りのすぐ後ろで分ける（区切りは前の部分に付ける。例：/Users/a → /、Users/、a）
  const parts = text.split(separator).map((part, index, all) => (index < all.length - 1 ? `${part}${separator}` : part)).filter(part => part !== '')
  const lines: string[] = []
  let line = ''
  for (const part of parts) {
    if (displayWidth(line + part) <= width) {
      line += part
      continue
    }
    if (line !== '') lines.push(line)
    // 幅いっぱいで分けた最後の行に、続く部分を詰める（splitByWidth() は、いつも 1 行以上を返す）
    const pieces = splitByWidth(part, width)
    line = pieces.splice(-1).join('')
    lines.push(...pieces)
  }
  return [...lines, line]
}

/** 文字列を、表示幅（全角は 2 桁）で columns 桁ごとに分ける。空白も含めて、すべての文字を残す。1 行に 1 字は置く（幅が 1 字より狭くても） */
function splitByWidth(text: string, columns: number): string[] {
  const pieces: string[] = []
  let piece = ''
  for (const char of text) {
    if (piece !== '' && displayWidth(piece + char) > columns) {
      pieces.push(piece)
      piece = ''
    }
    piece += char
  }
  return [...pieces, piece]
}

/** 描く 1 行の、折り返さないときの幅（窓の幅を中身に合わせるため） */
function specLineWidth(line: SpecLine): number {
  switch (line.kind) {
    case 'heading':
      return displayWidth(line.text)
    case 'blank':
      return 0
    case 'row':
      return line.indent + line.headColumns + Math.max(0, ...line.lines.map(one => displayWidth(one.text)))
  }
}

/** 文を columns 桁ごとに折り返す（null なら折り返さない。幅が 1 桁より狭くても、1 桁ずつは描く） */
function wrapText(text: string, columns: number | null): string[] {
  if (columns === null) return [text]
  return wrapSpans([{ text, bold: false }], Math.max(1, columns)).map(line => line.map(span => span.text).join(''))
}

// ---- 窓の組み立て ----

/**
 * 描くもの。line は一覧の上の 1 行（読み込みの途中か、✖ の 1 行。なければ null）、keys は焦点に入る行の key（上から）、focused は
 * 説明を出すエンジン（焦点のあるエンジン。まだ決まっていなければ一番上）
 */
export type SetupLayout = {
  line: StatusLine | null
  rows: EngineRow[]
  keys: string[]
  columns: { name: number; version: number }
  focused: SetupEngine | undefined
  footer: string
}

export function setupLayout(state: SetupPaneState, terminal: boolean): SetupLayout {
  const engines = state.engines ?? []
  const rows = engineRows(engines)
  const focused = engines.find(engine => engine.name === state.focusKey) ?? engines[0]
  return {
    line: paneLine(state),
    rows,
    keys: rows.map(row => row.key),
    columns: engineColumns(engines),
    focused,
    footer: setupFooter(focused, terminal),
  }
}

/** 一覧の上の 1 行（✖ の 1 行を先に出す。一覧が届くまでは、回る印の読み込みの行） */
function paneLine(state: SetupPaneState): StatusLine | null {
  if (state.line !== null) return { mark: FAIL_MARK, text: state.line, tone: 'error' }
  return state.engines === null ? LOADING_LINE : null
}

/** 窓の中で印を回すか（一覧を読み込んでいる途中か、入れている途中・入れ替えている途中のエンジンがある） */
export function isSetupSpinning(state: SetupPaneState): boolean {
  if (state.engines === null) return state.line === null
  return state.engines.some(engine => engine.status === 'installing' || engine.status === 'replacing')
}

/**
 * 一覧が届くまで（読み込み中と、読めなかったとき）に頼む窓の幅。読み終わったあとのどの幅よりも広くする。Claude Code は、頼んだ幅を
 * ターミナルの幅の 45% までに収めるので、この幅を頼むと、上限の幅で開く。読み終わったあとの幅（説明の長い行は 100 桁を超える）も、
 * ふつうのターミナルの幅では上限を超えて、上限に収まるので、読み込み中の最初の 1 枚から、読み終わったあとと同じ幅で開く（開いたあとに
 * 幅が変わらない。一覧が届くまで窓を出さない、という待ち方はしない）。読み終わったあとの幅が上限より狭い（ターミナルがとても広い）
 * ときだけ、読み終わったときに狭まる
 */
export const UNLOADED_COLUMNS = 512

/**
 * 中身に合わせた窓の幅（$.ui.open の columns）。描く行のうち、一番広い行の桁数。焦点を動かしても、状態が変わっても幅が変わらないよう、
 * すべてのエンジンの説明と、出しうる状態の言葉とキーの説明で測る。Claude Code が、上限（ターミナルの幅の 45%）と下限に収める。
 * 一覧が届くまでは UNLOADED_COLUMNS（上限の幅で開く）
 */
export function setupColumns(state: SetupPaneState): number {
  const engines = state.engines
  if (engines === null) return UNLOADED_COLUMNS
  const columns = engineColumns(engines)
  const statusWidths = engines.flatMap(engine => statusCandidates(engine).map(line => displayWidth(statusLineText(line, 0))))
  const rowWidth = FOCUS_MARK_COLUMNS + columns.name + GAP_COLUMNS + columns.version + GAP_COLUMNS + Math.max(0, ...statusWidths)
  const specWidths = engines.flatMap(engine => specLines(engine.sections, null).map(specLineWidth))
  const footers = [undefined, ...engines].map(engine => displayWidth(setupFooter(engine, true)))
  const line = paneLine(state)
  return Math.max(rowWidth, ...specWidths, ...footers, line === null ? 0 : displayWidth(statusLineText(line, 0)))
}

/** そのエンジンの状態の欄に出しうる行（幅を測るため） */
function statusCandidates(engine: SetupEngine): StatusLine[] {
  const statuses: SetupEngine['status'][] = ['installing', 'replacing', 'installed', 'external', 'noAsset']
  const lastRuns: (SetupLastRun['status'] | null)[] = [null, 'failed', 'stopped']
  return [
    ...statuses.map(status => engineStatusLine({ ...engine, status, update: null })),
    engineStatusLine({ ...engine, status: 'installed', update: 'older' }),
    ...lastRuns.map(status => engineStatusLine({ ...engine, status: 'notInstalled', lastRun: status === null ? null : { ...emptyRun, status } })),
  ]
}

const emptyRun: SetupLastRun = { status: 'done', step: null, error: null, startedAt: null, finishedAt: null }

/**
 * 一覧が届いたときに焦点を置くエンジン。打った名前（wanted）のエンジン、なければ今の焦点のエンジン、なければ一番上。
 * エンジンがなければ null
 */
export function initialFocus(engines: readonly SetupEngine[], wanted: string | null, focused: string | null): string | null {
  const found = [wanted, focused].find(key => key !== null && engines.some(engine => engine.name === key))
  return found ?? engines[0]?.name ?? null
}

/** 打った名前のエンジンがないときの ✖ の 1 行（あれば null） */
export function unknownEngineLine(wanted: string | null, engines: readonly SetupEngine[]): string | null {
  if (wanted === null || engines.some(engine => engine.name === wanted)) return null
  return `Unknown engine "${wanted}" - choose one below.`
}

/**
 * setup.js が使えないと答えたときの 1 行（わけごと）。ほかの reason（知らない命令。mod の作りの誤り）は、そのわけを出す。
 * unknownEngine（表にない名前）は、名前を出し、一覧を見る打ち方を案内する
 */
function unavailableLine(reason: string, detail: string | null): string {
  switch (reason) {
    case 'noDataDir':
      return `${SETUP_TITLE}: no plugin data folder. Restart Claude Code and try again.`
    case 'unsupported':
      return `${SETUP_TITLE}: this OS is not supported. Mac and Windows only.`
    case 'unknownEngine':
      return `Unknown engine "${detail ?? ''}". Run /voice-reply:setup to see the engines.`
    default:
      return `${SETUP_TITLE}: unexpected answer (${reason}). Update the plugin and try again.`
  }
}

/** 一覧を読めなかったときの ✖ の 1 行（failure は、起動できなかった・答えがなかったわけ） */
export function listFailedLine(answer: SetupAnswer | null, failure: string | null): string {
  if (answer?.type === 'error') return unavailableLine(answer.reason, answer.detail)
  return `Engine list: could not load - ${failure ?? 'no answer'}. Close and reopen.`
}

// ---- 入れている途中の見張り（プロンプトの下の 1 行） ----

/** エンジンの名前と、画面に出す名前と、入れる版 */
export type EngineLabel = { name: string; displayName: string; version: string }

/**
 * 見張っている 1 つのエンジン
 *   kind      install は入れる、replace は入れ替える（古い版を新しい版に）
 *   before    入れ始めを頼む前の state.json の startedAt（なければ null）。同じ startedAt の state.json は、前の回の結果として見ない。
 *             始まっているのを見つけて見張るとき（窓の一覧、読み込み直し）は undefined（今の state.json をそのまま見る）
 *   seen      入れ替えている途中を見たか（入れ替えは、途中の印が消えたら終わり。消えたのか、まだ始まっていないのかを分ける）
 *   waits     始まった様子のないまま、進み具合を読んだ回数（START_WAIT_POLLS まで待つ）
 *   pending   setup.js の install の答えを待っている（まだ何も始めていないかもしれないので、進み具合を読んでも、終わったことにしない）
 *   progress  今の段と量（まだ読んでいなければ null）
 */
export type Watch = EngineLabel & {
  kind: 'install' | 'replace'
  before?: string | null
  seen: boolean
  waits: number
  pending: boolean
  progress: SetupStepProgress | null
}

/**
 * 見張りが終わったわけ
 *   done、failed、stopped  入れる処理の結果（state.json）
 *   check                  入れ替えの途中の印が消えた（入れ替えたかは、list の版で決める。replaceEnd()）
 *   unknown                入れ替えたか確かめられなかった（list を読めなかった）
 *   notStarted             入れ始めを頼んだが、START_WAIT_POLLS 回読むうちに入れる処理が書き始めなかった
 *   unreadable             進み具合を続けて読めなかった（error は、そのわけ）
 */
export type WatchEnd = { watch: Watch; status: 'done' | 'failed' | 'stopped' | 'check' | 'unknown' | 'notStarted' | 'unreadable'; error: string | null }

/** 入れ始めを頼んだばかりの見張り（install の答えを待っている。before は、頼む前の state.json の startedAt） */
export function pendingWatch(label: EngineLabel, before: string | null): Watch {
  return { ...label, kind: 'install', before, seen: false, waits: 0, pending: true, progress: null }
}

/** 頼む前の進み具合から、そのエンジンの名前と版と、state.json の startedAt（入れ始めの見張りの before。進み具合にない名前なら、打った名前のまま） */
export function baselineOf(name: string, engines: readonly SetupProgressEngine[]): { label: EngineLabel; before: string | null } {
  const engine = engines.find(one => one.name === name)
  return { label: { name, displayName: engine?.displayName ?? name, version: engine?.version ?? '' }, before: engine?.state?.startedAt ?? null }
}

/**
 * 入れ始めを頼む前に進み具合を読めなかったときの ✖ の 1 行。頼まずに終わる（前の回の startedAt が分からないと、前の回の結果を今の結果に
 * してしまうため。baselineOf()）。setup.js が使えないと答えたら、そのわけ。name は打った名前、failure は起動できなかった・答えがなかったわけ
 */
export function baselineFailedLine(name: string, answer: SetupAnswer | null, failure: string | null): StatusLine {
  if (answer?.type === 'error') return failLine(unavailableLine(answer.reason, answer.detail))
  return failLine(`${name} install not started: could not read the progress - ${failure ?? 'unexpected answer'}. Try again.`)
}

/** 進み具合（progress の答え）から、入れている途中と入れ替えている途中のエンジンの見張り（読み込み直したときに、見張りを始め直す） */
export function watchesInProgress(engines: readonly SetupProgressEngine[]): Watch[] {
  return engines.flatMap((engine): Watch[] => {
    const label = { name: engine.name, displayName: engine.displayName, version: engine.version }
    if (engine.replace !== null) return [{ ...label, kind: 'replace', seen: true, waits: 0, pending: false, progress: stepOf(engine.replace) }]
    if (engine.state?.status === 'installing') return [{ ...label, kind: 'install', seen: true, waits: 0, pending: false, progress: stepOf(engine.state) }]
    return []
  })
}

/** 窓の一覧から、入れている途中と入れ替えている途中のエンジンの見張り（ほかの所で始めた入れ方も、プロンプトの下の 1 行で見る） */
export function watchesFromList(engines: readonly SetupEngine[]): Watch[] {
  return engines.flatMap(engine => {
    const label = { name: engine.name, displayName: engine.displayName, version: engine.version }
    const kinds = { installing: 'install', replacing: 'replace' } as const
    const kind = engine.status === 'installing' || engine.status === 'replacing' ? kinds[engine.status] : null
    return kind === null ? [] : [{ ...label, kind, seen: true, waits: 0, pending: false, progress: engine.progress }]
  })
}

/** 今の見張りに、まだ見張っていないエンジンの見張りを足す（同じエンジンを 2 つ見張らない） */
export function addWatches(watches: readonly Watch[], added: readonly Watch[]): Watch[] {
  const fresh = added.filter((watch, index) => !watches.some(one => one.name === watch.name) && added.findIndex(one => one.name === watch.name) === index)
  return [...watches, ...fresh]
}

/** state.json か replace.json の、段と量 */
function stepOf(progress: SetupStepProgress): SetupStepProgress {
  return { step: progress.step, downloaded: progress.downloaded, total: progress.total, startedAt: progress.startedAt, updatedAt: progress.updatedAt }
}

/**
 * 進み具合（progress の答え）を読んで、見張りを進める。まだ途中なら段と量を書き換えて残し、終わったら ended に移す。
 * install の答えを待っている見張りと、答えにないエンジンの見張りは、そのまま残す
 */
export function advanceWatches(watches: readonly Watch[], engines: readonly SetupProgressEngine[]): { watches: Watch[]; ended: WatchEnd[] } {
  const kept: Watch[] = []
  const ended: WatchEnd[] = []
  for (const watch of watches) {
    const engine = engines.find(one => one.name === watch.name)
    const next = watch.pending || engine === undefined ? { kind: 'keep' as const, watch } : advanceWatch({ ...watch, displayName: engine.displayName, version: engine.version }, engine)
    if (next.kind === 'keep') kept.push(next.watch)
    else ended.push(next.end)
  }
  return { watches: kept, ended }
}

type WatchStep = { kind: 'keep'; watch: Watch } | { kind: 'end'; end: WatchEnd }

function advanceWatch(watch: Watch, engine: SetupProgressEngine): WatchStep {
  // 始まった様子がないまま START_WAIT_POLLS 回読んだら、始まらなかったことにする（入れ替えは、一覧の版で決める）
  const waiting = { ...watch, waits: watch.waits + 1 }
  const waitedTooLong = waiting.waits >= START_WAIT_POLLS
  if (watch.kind === 'replace') {
    if (engine.replace !== null) return { kind: 'keep', watch: { ...watch, seen: true, progress: stepOf(engine.replace) } }
    if (watch.seen || waitedTooLong) return { kind: 'end', end: { watch, status: 'check', error: null } }
    return { kind: 'keep', watch: waiting }
  }
  const state = engine.state
  // 頼んだあとに始まった回の state.json だけを見る（前の回の failed などを、今の結果にしない）
  if (state === null || (watch.before !== undefined && state.startedAt === watch.before)) {
    return waitedTooLong ? { kind: 'end', end: { watch, status: 'notStarted', error: null } } : { kind: 'keep', watch: waiting }
  }
  if (state.status === 'installing') return { kind: 'keep', watch: { ...watch, seen: true, progress: stepOf(state) } }
  return { kind: 'end', end: { watch, status: state.status, error: state.error } }
}

/** 入れ替えの途中の印が消えた見張り（check）を、list の一覧で決める（起動する版が表の版になっていれば入れ替えた）。一覧がなければ unknown */
export function replaceEnd(end: WatchEnd, engines: readonly SetupEngine[] | null): WatchEnd {
  if (end.status !== 'check') return end
  if (engines === null) return { ...end, status: 'unknown' }
  const engine = engines.find(one => one.name === end.watch.name)
  return { ...end, status: engine !== undefined && engine.installedVersion === engine.version ? 'done' : 'failed' }
}

/** 段ごとの言葉（DL の段は、割合と残り時間を出すので、ここにはない） */
const STEP_LABELS: Readonly<Record<string, string>> = {
  extract: 'Extracting',
  waiting: 'Waiting for the old version to stop',
  start: 'Starting',
}

/** 入れている途中の 1 つのエンジンの文（例：VOICEVOX ENGINE 62% · ~3 min left） */
export function progressText(watch: Watch): string {
  const progress = watch.progress
  if (watch.pending || progress === null) return `${watch.displayName} Preparing`
  if (progress.step !== 'download') return `${watch.displayName} ${STEP_LABELS[progress.step ?? ''] ?? 'Installing'}`
  if (progress.total === null || progress.total <= 0 || progress.downloaded === null) return `${watch.displayName} Downloading`
  const percent = Math.min(100, Math.floor((progress.downloaded / progress.total) * 100))
  const left = minutesLeft(progress)
  return left === null ? `${watch.displayName} ${percent}%` : `${watch.displayName} ${percent}% · ~${left} min left`
}

/**
 * DL の残り時間（分。切り上げ）。始めてから最後に書いたときまでの平均の速さで見積もる（DL が 60 秒止まると、入れる処理がやめて failed に
 * なる。scripts/lib/download.js）。DL の段でないとき、始めて MIN_ESTIMATE_MS たたないとき、まだ何も届いていないとき、もう全部届いたときは null
 */
export function minutesLeft(progress: SetupStepProgress): number | null {
  const { step, downloaded, total, startedAt, updatedAt } = progress
  if (step !== 'download' || downloaded === null || total === null || startedAt === null || updatedAt === null) return null
  const elapsed = Date.parse(updatedAt) - Date.parse(startedAt)
  if (!(elapsed >= MIN_ESTIMATE_MS) || downloaded <= 0 || downloaded >= total) return null
  return Math.ceil(((total - downloaded) * elapsed) / downloaded / 60_000)
}

/** 見張りが終わったときの 1 行（プロンプトの下と、会話に出す） */
export function endLine(end: WatchEnd): StatusLine {
  const { watch } = end
  const name = watch.displayName
  const what = watch.kind === 'replace' ? 'update' : 'install'
  switch (end.status) {
    case 'done':
      return { mark: DONE_MARK, text: watch.kind === 'replace' ? `${name} updated to ${watch.version}` : `${name} ${watch.version} installed`, tone: 'success' }
    case 'failed':
      return failLine(end.error === null ? `${name} ${what} failed. Run /voice-reply:setup to try again.` : `${name} ${what} failed - ${end.error}`)
    case 'stopped':
      return failLine(`${name} ${what} stopped - the installer ended (e.g. the PC restarted). Run /voice-reply:setup to try again.`)
    case 'notStarted':
      return failLine(`${name} ${what} did not start. Run /voice-reply:setup to check.`)
    case 'unreadable':
      return failLine(`${name} ${what}: could not read the progress - ${end.error ?? 'no answer'}. Run /voice-reply:setup to check.`)
    case 'check':
    case 'unknown':
      return failLine(`${name} ${what}: could not confirm the result. Run /voice-reply:setup to check.`)
  }
}

function failLine(text: string): StatusLine {
  return { mark: FAIL_MARK, text, tone: 'error' }
}

/**
 * install の答え（入れ始めの結果）ですること。watch は見張る（resume は、もう入れている途中だったので、今の state.json を
 * そのまま見る）。end は、何も始めなかったので、その 1 行をすぐ出す。failure は、起動できなかった・答えがなかったわけ
 */
export type InstallStart = { kind: 'watch'; watchKind: 'install' | 'replace'; resume: boolean } | { kind: 'end'; line: StatusLine }

export function installStart(answer: SetupAnswer | null, failure: string | null, label: EngineLabel): InstallStart {
  const name = label.displayName
  if (answer === null) return { kind: 'end', line: failLine(`${name} install: could not confirm the start - ${failure ?? 'no answer'}. Run /voice-reply:setup to check.`) }
  if (answer.type === 'error') return { kind: 'end', line: failLine(unavailableLine(answer.reason, answer.detail)) }
  if (answer.type !== 'install') return { kind: 'end', line: failLine(unavailableLine(answer.type, null)) }
  switch (answer.outcome) {
    case 'started':
      return { kind: 'watch', watchKind: 'install', resume: false }
    case 'replaceStarted':
      return { kind: 'watch', watchKind: 'replace', resume: false }
    case 'installing':
      return { kind: 'watch', watchKind: 'install', resume: true }
    case 'replacing':
      return { kind: 'watch', watchKind: 'replace', resume: true }
    case 'installed':
      return { kind: 'end', line: { mark: DONE_MARK, text: `${name} ${label.version} is already installed`, tone: 'success' } }
    case 'customUrl':
      return { kind: 'end', line: failLine(`${name} not updated - its URL is changed by an environment variable, so this plugin leaves it as is.`) }
    case 'running':
      return { kind: 'end', line: failLine(`${name} not installed - it is already running outside this plugin (e.g. the app).`) }
    case 'portBusy':
      return { kind: 'end', line: failLine(`${name} not installed - another program is using its port. Close it and try again.`) }
    case 'problems':
      return { kind: 'end', line: failLine(`${name} not installed - ${answer.problems.join(' ')}`) }
    case 'replaceStartFailed':
      return { kind: 'end', line: failLine(`${name} update failed to start. Try again.`) }
    case 'startFailed':
      return { kind: 'end', line: failLine(`${name} install failed to start - ${answer.error ?? 'unknown error'}. Try again.`) }
  }
}

/**
 * 入れ始めの答えを受けて、待っていた見張り（pendingWatch()）を本当の見張りにする（before は、頼む前のまま。resume なら、もう入れている
 * 途中だったので、今の state.json をそのまま見る）
 */
export function startedWatch(watch: Watch, start: Extract<InstallStart, { kind: 'watch' }>): Watch {
  const { before, ...rest } = watch
  const started = { ...rest, kind: start.watchKind, pending: false, seen: start.resume }
  return start.resume ? started : { ...started, before }
}

/** 見張りの結果の 1 行（出しておく間だけ。プロンプトの下の 1 行の後ろに並べる） */
export type ResultEntry = { line: StatusLine }

/**
 * プロンプトの下の 1 行（$.ui.status に渡す）。入れている途中のエンジンを、回る印 1 つのあとに並べ、そのあとに終わった結果を並べる。
 * どちらもなければ undefined（1 行を消す）。tick は回る印のコマ
 */
export function watchStatusText(watches: readonly Watch[], results: readonly ResultEntry[], tick: number): string | undefined {
  const running = watches.length === 0 ? [] : [statusLineText({ mark: 'spinner', text: watches.map(progressText).join(SEGMENT_GAP), tone: 'dim' }, tick)]
  const parts = [...running, ...results.map(result => statusLineText(result.line, tick))]
  return parts.length === 0 ? undefined : parts.join(SEGMENT_GAP)
}
