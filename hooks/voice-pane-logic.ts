/**
 * 声を選ぶ画面（hooks/voice-pane.tsx）の判断。どれも純粋な関数で、$ も画面も触らない。
 *   描く行の組み立て（characterRows()、styleRows()、paneLayout()）、キャラクターの一覧の行に描く名前（voiceRowName()）、
 *   回す印（isLoading()、spinnerFrame()）、次の焦点（nextFocusKey()）、Esc で何をするか（escapeAction()）、
 *   押したときに何をするか（pressAction()）、試し聞きに送る命令（previewRequest()）、裏で用意させる焦点の近くの声（nearbyRequest()）、
 *   行を描くときの key（drawnKey()、positionKey()、rowKeyOf()）、一覧が届いたあとの焦点（focusAfterList()）、
 *   ペインの幅（displayWidth()、contentColumns()）、係の答えの読み方（splitLines()、parseAnswer()）、画面と会話に出す文、
 *   動いている Claude Code で画面を開けるか（isPaneSupported()）
 * mod は、描く・キー・焦点・係とのやり取りだけを持ち、ここを呼ぶ。ui.key は claude plugin test の道具から起こせないので、
 * キーの判断はここで node:test で確かめる
 */
import type { PaneState, PaneView, PickerCurrent, PickerEngine, PickerList, PickerOsVoice, PickerSpeaker, PickerStyle, PickerVoice } from '../types'

export const PANE_TITLE = '声を選ぶ'
/**
 * 声を選ぶ画面に要る Claude Code の版。v2.1.333 から ui.key を知り、このファイルを読み込むが、係を起動する $.process.open は v2.1.336 から、
 * 一覧をスクロールさせる Box の overflowY="scroll" は v2.1.337 から（Claude Code の変更履歴）。それより古い版では、開く前に TOO_OLD_LINE を返す
 */
export const PANE_MIN_VERSION = '2.1.337'
/** 画面に要る版より古いときの 1 行。mod を読み込まない版で代わりのフック（scripts/voice-fallback.js）が返す 1 行と同じ */
export const TOO_OLD_LINE = `声を選ぶ画面: Claude Code v${PANE_MIN_VERSION} 以上が要る (claude update で新しくする、新しくしても開けないときは組織の設定で mod が止められている)`
export const SEARCH_KEY = 'search'
export const BACK_KEY = 'back'
export const SEARCH_PLACEHOLDER = '名前で絞り込む'
export const SEARCH_SUBMIT_LABEL = '絞り込む'
export const BACK_LABEL = '‹ 戻る'
/** 選んでいる声に付ける印（キャラクターの一覧では名前の前、スタイルの一覧では右の端） */
export const CHECK = '✓'
/** キャラクターの一覧で、名前の前に空ける幅（✓ と空白の 2 文字。✓ のない行も空けて、名前の書き出しをそろえる） */
export const NO_CHECK = '  '
/** スタイルの一覧を開くキャラクターの行の、右の端の印 */
export const MORE = '›'
/** エンジンの案内の行の頭（名前の書き出し、つまり焦点の印の 1 文字と ✓ の 2 文字のあとにそろえる） */
export const HINT_INDENT = '   '
/** Claude Code がボタンの左の端に描く、焦点の印（┃）の幅 */
const FOCUS_MARK_COLUMNS = 1
/** 行の名前と、右の端の印（› や ✓）の間に空ける幅（名前の一番長い行でも、名前と印がくっつかないように） */
const GAP_COLUMNS = 2

/**
 * 一覧の 1 行。見出しと案内は焦点に入らない。key のある行（キャラクター、OS の声、スタイル、戻る）は焦点に入る
 *   見出しの isLoading  エンジンが起動の途中か、OS の声の一覧を取っている途中（見出しの横で印を回す）。note は、見出しに添える言葉
 *   キャラクターの detail  選んでいる声のキャラクターなら、選んでいるスタイルの名前。ほかのキャラクターは null（スタイルの名前が空のときと分ける）
 */
export type Row =
  | { kind: 'heading'; text: string; note: string | null; isLoading: boolean }
  | { kind: 'hint'; text: string }
  | { kind: 'speaker'; key: string; engine: string; speaker: PickerSpeaker; detail: string | null; previewStyleId: number }
  | { kind: 'os'; key: string; voice: PickerOsVoice; isCurrent: boolean }
  | { kind: 'style'; key: string; engine: string; style: PickerStyle; isCurrent: boolean }
  | { kind: 'back'; key: string }

/** 焦点に入る行 */
export type FocusRow = Extract<Row, { key: string }>

/** 係の答え（scripts/voice-picker.js の頭の説明） */
export type Answer =
  | ({ type: 'list' } & PickerList)
  | { type: 'preview'; voice: PickerVoice; result: string }
  | { type: 'save'; voice: PickerCurrent; notice: string | null; prompt?: string | null }
  | { type: 'done' }
  | { type: 'error'; request: string | null; message: string }

/** 押したときにすること */
export type PressAction =
  | { kind: 'open'; view: PaneView; focusKey: string | null }
  | { kind: 'save'; voice: PickerVoice }
  | { kind: 'back' }

/** エンジンの状態（係の EngineState）のうち、起動の途中。見出しの横で印を回す */
const ENGINE_STARTING = 'starting'
/** OS の声の一覧の状態のうち、取っている途中。見出しの横で印を回す */
const OS_LOADING = 'loading'

/** エンジンの状態ごとに、見出しに添える言葉（ready は添えない。起動の途中は、言葉の代わりに印を回す） */
const ENGINE_NOTES: Readonly<Record<string, string>> = {
  'no-response': '応答しない',
  'not-installed': '入っていない',
  'port-in-use': 'ほかのアプリがポートを使っている',
  failed: '起動できなかった',
  unavailable: '今は起動できない',
}

/** OS の声の一覧の状態ごとに、見出しに添える言葉（取っている途中は、言葉の代わりに印を回す） */
const OS_NOTES: Readonly<Record<string, string>> = {
  failed: '一覧を取れなかった',
}

/** 見出しの横で回す印の文字（1 文字ずつ）。この順に入れ替えて、回って見せる */
export const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
/** 回す印を、次の文字に入れ替えるまでの時間（ミリ秒。10 文字で 1 秒に 1 回りする） */
export const SPINNER_INTERVAL_MS = 100

export function speakerKey(engine: string, speaker: PickerSpeaker): string {
  return `speaker:${engine}:${speaker.uuid}`
}

export function styleKey(engine: string, styleId: number): string {
  return `style:${engine}:${styleId}`
}

export function osKey(name: string): string {
  return `os:${name}`
}

/** 見出しの名前。表示名の終わりの「Engine」「ENGINE」を除く（#29 の見出しは「AivisSpeech」「VOICEVOX」） */
function headingName(displayName: string): string {
  return displayName.replace(/\s+engine$/i, '')
}

/** 名前で絞り込むときの比べ方。全角と半角、大文字と小文字をそろえる */
function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim()
}

function matches(name: string, query: string): boolean {
  return query === '' || normalize(name).includes(query)
}

/** そのキャラクターが選んでいる声なら、そのスタイル。でなければ null */
function currentStyleOf(current: PickerCurrent | null, engine: string, speaker: PickerSpeaker): PickerStyle | null {
  if (current === null || current.engine !== engine || current.speakerUuid !== speaker.uuid) return null
  return speaker.styles.find(style => style.id === current.styleId) ?? null
}

/** エンジンの見出しの下に出す案内（入れるコマンド、確かめるコマンド） */
function engineHints(engine: PickerEngine): Row[] {
  if (engine.state === 'not-installed') return [{ kind: 'hint', text: `/voice-reply:setup ${engine.engine} install で入れる` }]
  if (engine.state === 'failed') return [{ kind: 'hint', text: '/voice-reply:setup status で確かめる' }]
  return []
}

function engineNote(engine: PickerEngine): string | null {
  if (engine.state === 'ready' && engine.speakers.length === 0) return '使える声がない'
  return ENGINE_NOTES[engine.state] ?? null
}

/**
 * キャラクターの一覧の行。見出し（エンジンごとと、OS の声）の下に、キャラクターと OS の声を並べる。
 * 絞り込んでいるときは、当てはまる行のない見出しと、エンジンの案内を出さない
 */
export function characterRows(list: PickerList | null, query: string): Row[] {
  if (list === null) return []
  const q = normalize(query)
  const rows: Row[] = []
  for (const engine of list.engines) {
    const speakers = engine.speakers.filter(speaker => matches(speaker.name, q))
    if (q !== '' && speakers.length === 0) continue
    rows.push({ kind: 'heading', text: headingName(engine.displayName), note: engineNote(engine), isLoading: engine.state === ENGINE_STARTING })
    if (q === '') rows.push(...engineHints(engine))
    for (const speaker of speakers) {
      const current = currentStyleOf(list.current, engine.engine, speaker)
      rows.push({
        kind: 'speaker',
        key: speakerKey(engine.engine, speaker),
        engine: engine.engine,
        speaker,
        detail: current?.name ?? null,
        // 焦点が当たったら、選んでいるスタイル（ほかのキャラクターは最初のスタイル）で試し聞きする
        previewStyleId: current?.id ?? speaker.styles[0].id,
      })
    }
  }
  const voices = list.os.voices.filter(voice => matches(voice.displayName, q))
  if (q === '' || voices.length > 0) {
    rows.push({ kind: 'heading', text: 'OS の声', note: OS_NOTES[list.os.state] ?? null, isLoading: list.os.state === OS_LOADING })
    for (const voice of voices) {
      const isCurrent = list.current?.engine === 'os' && list.current.osVoice === voice.name
      rows.push({ kind: 'os', key: osKey(voice.name), voice, isCurrent })
    }
  }
  return rows
}

/**
 * キャラクターの一覧の行（キャラクターと OS の声）に描く名前と、選んでいる声の行か。選んでいる声のキャラクターは、名前のすぐ後ろに、
 * 選んでいるスタイルを半角のかっこで付ける（OS の声はスタイルがないので、名前だけ）。選んでいる声の印（✓）は、画面が名前の前に描く
 */
export function voiceRowName(row: Extract<Row, { kind: 'speaker' | 'os' }>): { name: string; isCurrent: boolean } {
  if (row.kind === 'os') return { name: row.voice.displayName, isCurrent: row.isCurrent }
  const isCurrent = row.detail !== null
  return { name: isCurrent ? `${row.speaker.name} (${row.detail})` : row.speaker.name, isCurrent }
}

/**
 * 見出しの横で印を回すか。起動の途中のエンジンか、取っている途中の OS の声の一覧があるとき。
 * 一覧がまだ届いていないとき（見出しがない。「読み込んでいます」の 1 行を出す）は回さない
 */
export function isLoading(list: PickerList | null): boolean {
  return list !== null && (list.engines.some(engine => engine.state === ENGINE_STARTING) || list.os.state === OS_LOADING)
}

/** 回す印の、tick 回目の文字（tick は 0 から数える） */
export function spinnerFrame(tick: number): string {
  return SPINNER_FRAMES.charAt(tick % SPINNER_FRAMES.length)
}

/** スタイルの一覧に出しているキャラクター。一覧から消えていれば null */
export function findSpeaker(list: PickerList | null, view: Extract<PaneView, { kind: 'styles' }>): PickerSpeaker | null {
  const engine = list?.engines.find(item => item.engine === view.engine)
  return engine?.speakers.find(speaker => speakerKey(view.engine, speaker) === view.speakerKey) ?? null
}

/** スタイルの一覧の行。withBack なら、一番上に「‹ 戻る」を置く（Esc で戻れない Desktop と VS Code） */
export function styleRows(list: PickerList | null, view: Extract<PaneView, { kind: 'styles' }>, withBack: boolean): Row[] {
  const back: Row[] = withBack ? [{ kind: 'back', key: BACK_KEY }] : []
  const speaker = findSpeaker(list, view)
  return [...back, ...(speaker === null ? [] : speakerStyleRows(list, view.engine, speaker))]
}

/** そのキャラクターのスタイルの行（「‹ 戻る」を除く）。選んでいる声のスタイルの行は isCurrent */
function speakerStyleRows(list: PickerList | null, engine: string, speaker: PickerSpeaker): Row[] {
  return speaker.styles.map(style => {
    const isCurrent = list?.current?.engine === engine && list.current.styleId === style.id
    return { kind: 'style', key: styleKey(engine, style.id), engine, style, isCurrent }
  })
}

export function isFocusRow(row: Row): row is FocusRow {
  return 'key' in row
}

/** key の行の位置。ないときは -1 */
export function indexOfKey(rows: readonly Row[], key: string | null): number {
  return rows.findIndex(row => isFocusRow(row) && row.key === key)
}

/**
 * 上下の矢印で、次に焦点を置く行の key。端では null（焦点を動かさず、ペインもスクロールさせない）。
 * 今の焦点が一覧にないとき（開いた直後でまだ焦点がない、検索で消えた）は、↓ なら検索欄の次の最初の行、↑ なら一番上（検索欄）
 */
export function nextFocusKey(keys: readonly string[], from: string | null, direction: 'up' | 'down'): string | null {
  const at = from === null ? -1 : keys.indexOf(from)
  if (at === -1) return direction === 'down' ? (keys.find(key => key !== SEARCH_KEY) ?? null) : (keys[0] ?? null)
  return keys[direction === 'down' ? at + 1 : at - 1] ?? null
}

/**
 * ← と → を mod が受け取って止めるか。行の上では止める（Claude Code に渡ると、セッションが裏に回り、セッションの一覧が開く）。
 * 検索欄では止めない（入力欄が受け取って、文字のカーソルを動かす。Claude Code には渡らない）
 */
export function takesSideKey(focusKey: string | null): boolean {
  return focusKey !== SEARCH_KEY
}

/** Esc で何をするか。スタイルの一覧なら、キャラクターの一覧に戻る（決めない）。キャラクターの一覧なら、画面を閉じる */
export function escapeAction(view: PaneView): 'back' | 'close' {
  return view.kind === 'styles' ? 'back' : 'close'
}

/** 押したときにすること。キャラクターはスタイルの一覧を開き、OS の声とスタイルは決めて保存する */
export function pressAction(row: FocusRow, list: PickerList | null): PressAction {
  switch (row.kind) {
    case 'speaker': {
      const view = { kind: 'styles' as const, engine: row.engine, speakerKey: row.key, speakerName: row.speaker.name }
      // 選んでいるスタイルに焦点を置く（ほかのキャラクターは最初のスタイル）
      const rows = styleRows(list, view, false)
      const current = rows.find(item => item.kind === 'style' && item.isCurrent) ?? rows[0]
      return { kind: 'open', view, focusKey: current !== undefined && isFocusRow(current) ? current.key : null }
    }
    case 'os':
      return { kind: 'save', voice: { engine: 'os', osVoice: row.voice.name } }
    case 'style':
      return { kind: 'save', voice: { engine: row.engine, styleId: row.style.id } }
    case 'back':
      return { kind: 'back' }
  }
}

/** 声の行（キャラクター、OS の声、スタイル）の key と、焦点が当たったときに試し聞きする声 */
type VoiceRow = { key: string; voice: PickerVoice }

/** 声の行なら、その key と試し聞きする声。焦点に入らない行と、戻る行は null */
function voiceRowOf(row: Row | undefined): VoiceRow | null {
  switch (row?.kind) {
    case 'speaker':
      return { key: row.key, voice: { engine: row.engine, styleId: row.previewStyleId } }
    case 'os':
      return { key: row.key, voice: { engine: 'os', osVoice: row.voice.name } }
    case 'style':
      return { key: row.key, voice: { engine: row.engine, styleId: row.style.id } }
    default:
      return null
  }
}

/** 焦点が当たったときに試し聞きする声。焦点に入らない行と、戻る行は null */
export function previewVoice(row: Row | undefined): PickerVoice | null {
  return voiceRowOf(row)?.voice ?? null
}

/** 焦点が移ったときに、係に送る命令（試し聞きするか、止めるか） */
export type PreviewRequest = { type: 'preview'; voice: PickerVoice } | { type: 'stop' }

/**
 * 焦点が移った先で、係に送る命令。声の行なら、その声で試し聞きする。声のない所（検索欄、‹ 戻る）なら、どの声も選んでいないので、
 * 読まずに、読んでいる途中の試し聞き（読み始める前のものも）を止める。row は、焦点の行（検索欄は一覧の行でないので undefined）
 */
export function previewRequest(row: Row | undefined): PreviewRequest {
  const voice = previewVoice(row)
  return voice === null ? { type: 'stop' } : { type: 'preview', voice }
}

/** 裏で用意させる、焦点の近くの声の数（上と下それぞれ）。係が、エンジンごとの人数をさらに決める（voices/preview-prefetch.js の PREFETCH_LIMITS） */
export const NEARBY_REACH = 2

/** 焦点の近くの声を、係に知らせる命令（係が、裏で試し聞きを用意する。係の nearby） */
export type NearbyRequest = { type: 'nearby'; voices: PickerVoice[] }

/**
 * 焦点の近くの声を、用意する順（すぐ下、すぐ上、2 つ下、2 つ上。NEARBY_REACH まで）に並べた命令。声の行（キャラクター、スタイル、OS の声）だけを
 * 数え、見出しと案内の行は飛ばす。OS の声は数えるが、送らない（係が、画面を開いたときに書いておくため）。
 * key は焦点の行の key。声のない所（検索欄、‹ 戻る）か null なら、一覧の一番上の声より上にあるものとする（どちらも一覧の上にある）
 */
export function nearbyRequest(rows: readonly Row[], key: string | null): NearbyRequest {
  // 声の行だけにする（ここで、key と声を持つ形に決まる）
  const voiceRows = rows.map(voiceRowOf).filter((row): row is VoiceRow => row !== null)
  const at = voiceRows.findIndex(row => row.key === key)
  const voices: PickerVoice[] = []
  for (let distance = 1; distance <= NEARBY_REACH; distance++) {
    // すぐ下、すぐ上の順。一覧の端を越えたところは undefined
    for (const near of [voiceRows[at + distance], voiceRows[at - distance]]) {
      if (near !== undefined && near.voice.engine !== 'os') voices.push(near.voice)
    }
  }
  return { type: 'nearby', voices }
}

/**
 * ui.focus で焦点が移ったときに、試し聞きの命令（previewRequest()）を送るか。人が動かしたとき（Tab、クリック、Desktop と VS Code の矢印）だけ。
 * ペインが入力を受け取ったときの焦点（origin が plugin）では鳴らさない。上下の矢印（mod が焦点を置く）は ui.focus が来ないので、
 * mod が焦点を置いたあとで試し聞きを送る。一覧が届いて今の声の行に置いたときと、Enter や Esc で一覧を切り替えたときは鳴らさない
 */
export function shouldPreview(origin: 'person' | 'plugin', element: string | null): boolean {
  return element !== null && origin === 'person'
}

/** 一覧が届いたときに、焦点を置く行（選んでいる声の行）。選んでいる声が一覧にないときは null */
export function currentFocusKey(rows: readonly Row[]): string | null {
  const current = rows.find(row => (row.kind === 'speaker' && row.detail !== null) || (row.kind === 'os' && row.isCurrent))
  return current !== undefined && isFocusRow(current) ? current.key : null
}

/** 一覧の最初の行（検索欄で Enter を押したときに、焦点を置く） */
export function firstFocusKey(rows: readonly Row[]): string | null {
  return rows.find(isFocusRow)?.key ?? null
}

/** 描く key で、行の key と一覧の中の位置を分ける文字（行の key の終わりに「@位置」を付ける） */
const POSITION_MARK = '@'

/**
 * 行を描くときの key（Button の key）。行の key に、一覧（rows）の中の位置を付ける。key が一覧にないときは null。検索欄は、いつも一番上なので付けない。
 *
 * Claude Code のターミナルは、焦点のある行より上に行が増えたり減ったりすると、焦点を同じ番目に残す（焦点が別の行に移り、ui.focus も来ない）。
 * 位置を付けておくと、位置が変わった行は key も変わるので、mod が $.ui.focus で、覚えている行に置き直せる。
 * $.ui.focus は、まだ描かれていない key なら、次に描かれるまで待ってから焦点を置くので、行が並び直されたあとに置かれる
 */
export function drawnKey(rows: readonly Row[], key: string): string | null {
  if (key === SEARCH_KEY) return SEARCH_KEY
  const index = indexOfKey(rows, key)
  return index === -1 ? null : positionKey(key, index)
}

/** 一覧の index 番目に描く行の key（drawnKey() の形。ui.render は、描く行ごとに位置が分かっているので、これで作る） */
export function positionKey(key: string, index: number): string {
  return `${key}${POSITION_MARK}${index}`
}

/** 描いた key（ui.focus の element）から、行の key を取り出す。検索欄は、そのまま */
export function rowKeyOf(element: string): string {
  const at = element.lastIndexOf(POSITION_MARK)
  return at === -1 ? element : element.slice(0, at)
}

/**
 * 一覧が届いたあとに焦点を置く行。置き直さなくてよいときは null。rows は届いた一覧の行、previous は届く前に描いていた行。
 * focused は、mod が覚えている焦点（上下の矢印で動かしている途中なら、その先）。
 *   人がまだ焦点を動かしていなければ（moved が false）、キャラクターの一覧では、選んでいる声の行（その行がまだ一覧にないときは、次から）
 *   覚えている行がまだ一覧にあれば、その行（行が増えたり減ったりして、位置が変わっていることがある）
 *   覚えている行が一覧から消えたら（エンジンが止まったなど）、選んでいる声の行、なければ一番上（キャラクターの一覧は検索欄、スタイルの一覧は最初の行）
 *   焦点がまだないときと、検索欄にあるとき（いつも一番上なので、位置が変わらない）は null
 * 置く行が覚えている焦点のままで、一覧の中の位置も変わっていなければ null（焦点はもうその行にある。置き直すと、Claude Code が焦点の行を
 * 見える所までスクロールするので、人がホイールで動かした一覧が戻ってしまう）
 */
export function focusAfterList(rows: readonly Row[], previous: readonly Row[], view: PaneView, focused: string | null, moved: boolean): string | null {
  const target = focusTarget(rows, view, focused, moved)
  if (target === null || (target === focused && indexOfKey(previous, target) === indexOfKey(rows, target))) return null
  return target
}

/** 一覧が届いたあとに焦点があるべき行（focusAfterList() の説明。位置が変わったかは見ない） */
function focusTarget(rows: readonly Row[], view: PaneView, focused: string | null, moved: boolean): string | null {
  const current = currentFocusKey(rows)
  if (!moved && view.kind === 'characters' && current !== null) return current
  if (focused === null || focused === SEARCH_KEY) return null
  if (indexOfKey(rows, focused) !== -1) return focused
  return current ?? (view.kind === 'characters' ? SEARCH_KEY : firstFocusKey(rows))
}

/** 描く形（ui.render がそのまま描く） */
export type PaneLayout = {
  /** スタイルの一覧のときの見出し（キャラクターの名前）。キャラクターの一覧では null */
  title: string | null
  /** 検索欄を出すか（キャラクターの一覧） */
  hasSearch: boolean
  /** 一覧の上に出す 1 行ずつの知らせ */
  lines: string[]
  /** 一覧の全部の行（全部を描く。ターミナルでは、Claude Code がスクロールする Box に入れる） */
  rows: Row[]
  /** 焦点に入る行の key の並び（上下の矢印で、この順に動く。検索欄も入る） */
  keys: string[]
  /** 一番下のキーの説明 */
  footer: string
}

/**
 * 画面の描く形を決める。一覧の行は全部描く（ターミナルでは、ui.render が一覧を overflowY="scroll" の Box に入れ、Claude Code が
 * マウスのホイール、トラックパッド、PageUp などで、その Box の中だけをスクロールする。検索欄、見出し、知らせ、キーの説明は動かない）。
 * ほかの画面（Desktop、VS Code）は ui.key が来ないので、スタイルの一覧の一番上に「‹ 戻る」を置く
 */
export function paneLayout(state: PaneState, list: PickerList | null, terminal: boolean): PaneLayout {
  const view = state.view
  const isStyles = view.kind === 'styles'
  const rows = viewRows(state, list, terminal)
  const focusKeys = rows.filter(isFocusRow).map(row => row.key)
  return {
    title: isStyles ? view.speakerName : null,
    hasSearch: !isStyles,
    lines: statusLines(state, list, rows),
    rows,
    keys: isStyles ? focusKeys : [SEARCH_KEY, ...focusKeys],
    footer: footer(view, rows[indexOfKey(rows, state.focusKey)]?.kind, terminal, state.phase),
  }
}

/** 今の一覧（キャラクターの一覧か、スタイルの一覧）の全部の行。スタイルの一覧は、ターミナル以外の画面では、一番上に「‹ 戻る」を置く */
export function viewRows(state: PaneState, list: PickerList | null, terminal: boolean): Row[] {
  return state.view.kind === 'styles' ? styleRows(list, state.view, !terminal) : characterRows(list, state.query)
}

/** 一覧の上に出す知らせ（読み込み中、オフ、係のエラー、絞り込んで何もない） */
function statusLines(state: PaneState, list: PickerList | null, rows: readonly Row[]): string[] {
  const lines: string[] = []
  if (state.line !== null) lines.push(state.line)
  if (list === null) {
    if (state.line === null) lines.push('読み込んでいます')
    return lines
  }
  if (!list.enabled) lines.push('読み上げ: オフ (声を決めるとオンになる)')
  if (state.view.kind === 'characters' && state.query.trim() !== '' && rows.length === 0) lines.push('見つからない')
  return lines
}

/**
 * 一番下のキーの説明（/config の「↑/↓ to navigate · Enter to open · Esc to close」と同じ形）。
 * 使うキーは、↑↓ で選ぶ、Enter で進む・決める、Esc で戻る・閉じる、だけ（← と → は何もしない）。
 * Enter は、OS の声とスタイルでは決める、キャラクターと検索欄では進む（スタイルの一覧へ、絞り込んだ一覧へ）
 */
function footer(view: PaneView, focusedKind: Row['kind'] | undefined, terminal: boolean, phase: PaneState['phase']): string {
  if (phase === 'saving') return '保存しています'
  if (view.kind === 'styles') return `↑↓ で選ぶ · Enter で決める · ${terminal ? 'Esc' : BACK_LABEL} で戻る`
  return `↑↓ で選ぶ · Enter で${focusedKind === 'os' ? '決める' : '進む'} · Esc で閉じる`
}

/** 東アジアの広い文字（漢字、かな、ハングル、全角の英数字と記号）と、絵文字として描く文字。端末では 2 桁を使う */
const WIDE_CHAR =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u
/** 前の文字に重ねる文字（濁点などの結合文字、異体字セレクタ）と、描かれない文字（ゼロ幅の文字、制御文字）。端末では桁を使わない */
const ZERO_WIDTH_CHAR = /[\p{Mn}\p{Me}\p{Cf}\p{Cc}]/u

/**
 * 文字列を端末に描いたときの桁数。全角の文字（WIDE_CHAR）は 2 桁、桁を使わない文字（ZERO_WIDTH_CHAR）は 0 桁、ほかは 1 桁と数える。
 * 東アジアで幅のあいまいな文字（✓、›、‹、·、↑↓）は、ターミナルの決まりのとおり 1 桁
 */
export function displayWidth(text: string): number {
  let width = 0
  for (const char of text) width += ZERO_WIDTH_CHAR.test(char) ? 0 : WIDE_CHAR.test(char) ? 2 : 1
  return width
}

/** 1 行を描く桁数（ui.render の描き方に合わせる）。焦点に入る行は、左の端に Claude Code が描く焦点の印の幅を足す */
export function rowColumns(row: Row): number {
  switch (row.kind) {
    case 'heading':
      // 名前、回す印（空白と 1 文字）、添える言葉（空白とかっこ）。見出しには焦点の印がない
      return displayWidth(row.text) + (row.isLoading ? displayWidth(` ${spinnerFrame(0)}`) : 0) + (row.note !== null ? displayWidth(` (${row.note})`) : 0)
    case 'hint':
      return displayWidth(`${HINT_INDENT}${row.text}`)
    case 'speaker':
      // ✓ の幅、名前（選んでいる声は「名前 (スタイル)」）、名前と › の間、›
      return FOCUS_MARK_COLUMNS + displayWidth(NO_CHECK) + displayWidth(voiceRowName(row).name) + GAP_COLUMNS + displayWidth(MORE)
    case 'os':
      // 右の端に印がない
      return FOCUS_MARK_COLUMNS + displayWidth(NO_CHECK) + displayWidth(voiceRowName(row).name)
    case 'style':
      // 名前、名前と ✓ の間、✓（選んでいないスタイルにも、✓ の幅を取っておく）
      return FOCUS_MARK_COLUMNS + displayWidth(row.style.name) + GAP_COLUMNS + displayWidth(CHECK)
    case 'back':
      return FOCUS_MARK_COLUMNS + displayWidth(BACK_LABEL)
  }
}

/**
 * 中身に合わせたペインの幅（$.ui.open の columns）。描く行のうち、一番広い行の桁数。
 * 開くたびと、一覧や上の知らせが変わるたびに決め直す。キャラクターの一覧とスタイルの一覧の行を合わせて測り、一覧を切り替えても幅を変えない。
 * 絞り込みは測らない（打つたびに幅が変わらないよう、絞り込む前の全部の行で測る）。
 * Claude Code が、上限（ターミナルの幅の 45%）と下限（24 桁）に収め、人がつまんで変えた幅があれば、そちらを使う
 */
export function contentColumns(state: PaneState, list: PickerList | null): number {
  const characters = characterRows(list, '')
  const texts = [
    SEARCH_PLACEHOLDER,
    ...statusLines({ ...state, query: '' }, list, characters),
    footer({ kind: 'characters' }, 'speaker', true, 'open'),
    footer({ kind: 'characters' }, 'os', true, 'open'),
    footer({ kind: 'styles', engine: '', speakerKey: '', speakerName: '' }, undefined, true, 'open'),
  ]
  const widths = [...texts.map(displayWidth), ...characters.map(rowColumns)]
  for (const engine of list?.engines ?? []) {
    for (const speaker of engine.speakers) {
      // スタイルの一覧：見出し（キャラクターの名前）と、スタイルの行（ターミナルには「‹ 戻る」がない）。キャラクターはもう分かっているので、
      // 一覧から探し直さない（styleRows() と同じ行を作り、同じ rowColumns() で測る）
      widths.push(displayWidth(speaker.name), ...speakerStyleRows(list, engine.engine, speaker).map(rowColumns))
    }
  }
  return Math.max(...widths)
}

/** 係の標準出力の切れ端を、行に分ける。rest は、まだ改行が来ていない残り（最後の改行のあと） */
export function splitLines(rest: string, text: string): { lines: string[]; rest: string } {
  const joined = rest + text
  const end = joined.lastIndexOf('\n') + 1
  return { lines: joined.slice(0, end).split('\n').filter(line => line.trim() !== ''), rest: joined.slice(end) }
}

/** 係の答えの 1 行を読む。読めないときと、知らない答えは null */
export function parseAnswer(line: string): Answer | null {
  try {
    const answer: unknown = JSON.parse(line)
    if (answer === null || typeof answer !== 'object' || !('type' in answer)) return null
    return ['list', 'preview', 'save', 'done', 'error'].includes(String(answer.type)) ? (answer as Answer) : null
  } catch {
    return null
  }
}

/** list の答えから、画面が持つ一覧（type を除く） */
export function toList(answer: Extract<Answer, { type: 'list' }>): PickerList {
  return { enabled: answer.enabled, current: answer.current, engines: answer.engines, os: answer.os }
}

/**
 * 声を決めたあとに会話に出す知らせの行。ターミナルの表示の形で、「見出し: 中身 (補足)」と書く（全角の空白と全角のかっこは使わない。
 * この画面の 1 行の知らせは、すべてこの形）。ターミナルは知らせの 1 行目しか描かないので、1 行ずつ別の知らせにする
 */
export function savedNotices(answer: Extract<Answer, { type: 'save' }>): string[] {
  const voice = answer.voice
  const name = voice.engine === 'os' ? (voice.osVoice ?? '') : `${voice.speakerName ?? ''} (${voice.styleName ?? ''})`
  return [`声: ${name}`, ...(answer.notice ? [answer.notice] : [])]
}

/** 係が命令を受けられなかったときに、画面に出す 1 行。save なら声を決められなかったこと、命令によらないもの（request が null）は一覧のこと */
export function errorLine(answer: Extract<Answer, { type: 'error' }>): string {
  return `${answer.request === 'save' ? '声' : '声の一覧'}: ${answer.message}`
}

/**
 * ペインを描けないときに出す 1 行。わけ（$.ui.open の reason）は英語の文なので、そのままは出さない。
 * no-surface で始まるのは、描く画面がつながっていないとき（claude -p、SDK）。ほかは、つないでいる画面がペインを出さないとき
 */
export function notPlacedLine(reason: string): string {
  return reason.startsWith('no-surface')
    ? '声を選ぶ画面: 画面のない実行では開けない (claude -p など)'
    : '声を選ぶ画面: 今つないでいる画面では開けない (ペインを出さない画面)'
}

/** 版を比べるための数（「2.1.337」の 3 つの数を、桁をずらして 1 つの数にする。どの数も 100000 より小さい） */
function versionNumber(release: string): number {
  return release.split('.').reduce((sum, part) => sum * 100_000 + Number(part), 0)
}

/**
 * 動いている Claude Code（$.session.version() の答え）で、声を選ぶ画面を開けるか（PANE_MIN_VERSION 以上か）。リリースの版（base。
 * 開発用の版は「2.1.340-dev」）の頭の 3 つの数で比べ、base がなければ version で比べる。どちらも「数.数.数」で始まらない版
 * （手元で作った版など）は、版で決められないので、開けることにする
 */
export function isPaneSupported(version: { version: string; base?: string }): boolean {
  const release = /^\d+\.\d+\.\d+/.exec(version.base ?? version.version)
  return release === null || versionNumber(release[0]) >= versionNumber(PANE_MIN_VERSION)
}

/** 係を起動できなかったときに、画面に出す 1 行 */
export function helperFailedLine(message: string): string {
  return `声の一覧: 出す処理を起動できなかった (${message})`
}

/** 係が done を返さずに終わったときに、画面に出す 1 行 */
export const HELPER_STOPPED_LINE = '声の一覧: 出す処理が止まった (画面を閉じて開き直す)'
