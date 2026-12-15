/**
 * 声を選ぶ画面（#29）の mod。/voice-reply:voice と /voice-reply:fullvoice を、同じ名前のスキル（skills/voice/、skills/fullvoice/）より
 * 先に受けてペインを開く。
 *
 * - 2 つのコマンドは、同じ画面と同じ係を使う。fullvoice のときだけ、係の起動の引数に fullvoice を足し、係が一覧に AivisHub の声（hub）を
 *   足す（#68）。画面は、一覧に hub があれば行を足すだけで、コマンドの名前では分けない（voice-pane-logic.ts）。開いている画面に、
 *   違う形のコマンドを打ったときは、開き直す（係も起動し直す）。同じ形なら、その画面に焦点を移すだけ
 * - AivisHub の声は、声の一覧で Enter → スタイルの一覧、スタイルで Enter → ライセンスの画面と、同じ窓の中身を切り替え、Esc で 1 つ前に戻る。
 *   ライセンスの画面は行が焦点に入らないので、↑↓ と PageUp、PageDown を ui.key の action（pane:scrollDown など）に差し替えて、
 *   一覧をスクロールさせる（licenseKeyAction()）
 * - ターミナルのライセンスの画面では、全文が窓に収まらないとき、一番下まで読むまで Enter で入れない（ウェブの同意画面と同じ）。一番下に
 *   来たかは ui.scroll で知る（キー、マウスのホイール、トラックパッドのどれで動かしても起きる。止められずに動いたあとの窓が一番下なら、
 *   「読んだ」の印を $.state に立てる。reachedEnd()、markLicenseRead()）。全文が窓に収まるかは、描くたびに本文の大きさで決める
 *   （licenseFits()。窓が広がって収まったときも入れられる）。読む前の Enter は何もしない。Desktop と VS Code は、「Agree and install」
 *   のボタンが全文の一番下にあるので、測らない
 * - ライセンスの画面で Enter（ui.key の return。ほかの画面では、一番下の「Agree and install」）を押すと、係に install を送り、一番下の
 *   キーの説明のすぐ下に、今の段の 1 行を出して書き換えていく（係の install の答え。installLines()、layout.foot。出ているときだけ描き、
 *   その分だけ一覧のスクロールする所が狭くなる。印は、エンジンの起動のときと同じく回す）。DL している途中は
 *   Esc（ほかの画面では「‹ Back」）で cancel を送って取り消し、エンジンに渡している間は Esc を受け取って何もしない（取り消せない）。
 *   入れ終えたら、エンジンの声のスタイルの一覧に移り、ライセンスの画面を開いたスタイルに焦点を置く（そこで Enter を押せば、今までどおり
 *   声を決める）。取り消した、失敗したときは、ライセンスの画面のまま結果の行を出す（installOutcome()）。入れている途中に画面を閉じたときは、
 *   今までどおり close を送る（係が、DL している途中なら取り消し、渡している途中なら入れ終えてから片付ける）
 * - 一覧を切り替えるたび（Enter で進む、Esc か ‹ Back で戻る。voice と fullvoice のどちらも）に、係に stop を送って、鳴っている試し聞きを
 *   止め、新しい一覧で焦点を置けたら、その行の声で試し聞きする（ライセンスの画面は焦点に入る行がないので、止めるだけ）。画面を閉じたときは
 *   close を送る（係は close を受けると、まず試し聞きを止める）
 * - キャラクターの一覧の一番上と、スタイルの一覧の見出し（名前）の下に、同じ検索欄を描く（searchOf()。スタイルの一覧は、スタイルの名前で
 *   絞り込む）。行に焦点があるときに打った文字は、ui.key で受け取って検索欄に入れ、焦点を検索欄に移す（/config の検索と同じ。searchEdit()）。
 *   そのあとのキーは、検索欄が自分で受け取る。焦点が検索欄に移るので、試し聞きを止める。
 *   日本語の入力で決めた 2 文字以上は、ターミナルがまとめて送るので ui.key が起きず（型の説明の「keys read at once」）、Claude Code の
 *   入力欄に入る。mod からは受け取れないので、かなで絞り込むときは、検索欄に焦点を移して打つ（README に書いた）
 * - ライセンスの全文などの文は、ターミナルでは、本文の幅（bodyColumns）で mod が折り返す（句読点が行の頭に来ないように。wrapSpans()）。
 *   空の行は、文字のない Text では描かれなかったので、ノーブレークスペースを 1 つ描く（BLANK_LINE）
 * - ペインを開いたら、係（scripts/voice-picker.js）を 1 つ起動し、開いたタブのセッションを渡して、1 行の JSON で命令を送り、答えを読む
 *   （命令と答えの形は、係のファイルの頭の説明）。焦点が移ったら preview（上下の矢印で動かしたときと、人が Tab やクリックで動かしたとき）、
 *   焦点が移ったときと、一覧が届いたときに、焦点の近くの声を nearby（係が、裏で試し聞きを用意する。前に送ったものと同じなら送らない）、
 *   スタイルか OS の声で Enter なら save、決めずに閉じたら close を送る。
 *   save のあとは、係が、前に入れた声を消し、要るときだけエンジンを立ち上げ直す（#79）。画面はもう閉じているので、うまくいかなかったことだけを、
 *   係の cleanup の答えで受けて、会話に 1 行で出す（cleanupNotices()）。
 *   save と close のあとは、係が done を返して自分で終わるのを待ってから、係を閉じる（シグナルで止めると、エンジンを残す片付けが行われない）
 * - 上下の矢印と Esc は ui.key で受け取り、焦点を自分で動かす（一覧がペインに入りきらないと、上下の矢印がスクロールになるため）。
 *   ui.key はターミナルだけで起きるので、ほかの画面（Desktop、VS Code）では、スタイルの一覧の行の一番上（検索欄の下）に「‹ Back」を出す
 * - 一覧の行は全部描き、ターミナルでは overflowY="scroll" の Box に入れる。マウスのホイール、トラックパッド、PageUp などでは、
 *   Claude Code がその Box の中だけをスクロールする（検索欄、知らせ、キーの説明は動かない）。スクロールでは焦点が動かないので、
 *   焦点の印は元の行に残り（行が見えなくなれば、印も見えない）、試し聞きもしない。焦点が動くと、Claude Code が焦点の行を見える所までスクロールする
 * - エンジンの起動の途中と、OS の声の一覧を取っている間は、見出しの頭で印を回す（$.clock.every で、回す印のコマを $.state に書き、
 *   画面を描き直させる）。声を入れている途中も、今の段の行の頭で同じ印を回す（isSpinning()）。そろったら止め、画面を閉じたときと、
 *   係が終わったときにも止める
 * - 一覧が届いて行が増えたり減ったりしたら、覚えている行に焦点を置き直す（Claude Code は、焦点を同じ番目に残すため。行の key に一覧の中の
 *   位置を付けて描き、位置が変わった行を、次に描かれたあとで $.ui.focus が置く。drawnKey() の説明）。置き直しでは試し聞きしない
 * - ペインの幅は中身に合わせる（一番広い行の桁数。contentColumns()）。開くときに渡し、一覧や上の知らせや今の一覧が変わったら、同じ id で
 *   開き直して渡し直す（開いている id を開くと、2 つ目の画面は作らず、columns などを決め直す。横に並べているときだけ。上に開いているときは
 *   columns を使わない）。Claude Code が、ターミナルの幅の 45% までに収める。ターミナルの幅が変わったときも、同じ幅を渡し直して当て直させる
 * - 読み上げがオフのときに声を決めたら、係が返す 1 行（「Speech: off → on」）を会話に出し、要約の指示（prompts/speak.md）を、
 *   次の返事のときに Claude が読む知らせとして渡す（そのセッションの始めにオフで、指示を受け取っていないため。tellClaude()）
 * - /voice-reply:toggle も、スキル（skills/toggle/）より先にここで受ける（#102）。画面は開かず、scripts/toggle.js を起動して切り替え、結果の
 *   1 行（「Voice: on」「Voice: off」）だけをコマンドの出力として出す（toggleSpeech()）。Claude は動かさないので、返事にはならない。
 *   オンなら要約の指示、オフなら要約は付けなくてよいという指示（prompts/no-speak.md）を、声を決めたときと同じく、次の返事のときに
 *   Claude が読む知らせとして渡す。v2.1.339 より古い版では、今までどおりスキルとフックに任せる
 * - Claude Code が v2.1.333 より古いと、このファイルは読み込まれない（mod の仕組みがあっても ui.key を知らない版は、読み込むときの検査で
 *   ファイルごと断る）。そのときは、代わりのフック（scripts/voice-fallback.js）とスキルが、版を上げる案内の 1 行を返す。
 *   v2.1.333 から v2.1.338 は、このファイルを読み込むが、画面に要る機能（係を起動する $.process.open は v2.1.336 から、一覧をスクロール
 *   させる overflowY="scroll" は v2.1.337 から、一番下まで読んだかを知る ui.scroll は v2.1.339 の型の定義で確かめた）が足りない。
 *   そこで、開く前に $.session.version() で版を確かめ（isPaneSupported()）、足りなければ、開かずに代わりのフックと同じ 1 行を返す
 *   （ui.scroll を知らない版があれば、ui.key と同じく、このファイルごと読み込まず、代わりのフックが同じ 1 行を返す可能性がある）
 * - mod が自分で $.ui.close を呼んでも、自分の ui.close のフックは呼ばれない。mod が閉じるとき（声を決めた、ペインを置けない）は、
 *   閉じる前に、閉じた印を自分で付ける（closeOwnPane()）
 *
 * 描く木は、JSX も h() も使わず、要素の関数（$.ui.resolve(e) の Box、Text、Button、Input）を直接呼んで作る。JSX は Node で読めず、
 * h() は、渡す props の型を claude plugin validate が確かめられないため。
 *
 * mod が持つのは、描く・キー・焦点・係とのやり取りと、回す印のタイマーだけ。次の焦点、Esc で何をするか、描く行の組み立て、印を回すか、
 * 一覧が届いたあとの焦点、ペインの幅などの判断は、voice-pane-logic.ts の純粋な関数に任せる。
 * このファイルの動きは、偽の Claude Code の中で node:test で確かめ（test/voice-pane.test.js。カバレッジもここで測る）、要素の使い方は、
 * 本物の Claude Code のテストの道具（claude plugin test。voice-pane.test.tsx）で確かめる
 */
import { atom, read, update } from 'claude-code'
import type { Child, EngineInterface, Register, Timer } from 'claude-code'

import type { PaneInstall, PaneState, PaneView, PickerList, PickerVoice } from '../types'
import {
  BACK_LABEL,
  backOf,
  canCancelInstall,
  canStartInstall,
  cleanupNotices,
  CHECK,
  HELPER_STOPPED_LINE,
  HINT_INDENT,
  MORE,
  NO_CHECK,
  PANE_TITLE,
  SEARCH_KEY,
  SEARCH_SUBMIT_LABEL,
  contentColumns,
  drawnKey,
  enterView,
  escapeAction,
  firstFocusKey,
  focusAfterList,
  helperFailedLine,
  helperModeArgs,
  hubRowMarks,
  indexOfKey,
  INSTALL_LABEL,
  installOutcome,
  installRequest,
  isSpinning,
  isPaneSupported,
  licenseKeyAction,
  loadingPrefix,
  markLicenseRead,
  MARK_GAP,
  nearbyRequest,
  nextFocusKey,
  notPlacedLine,
  NO_SAMPLE,
  paneLayout,
  paneMode,
  parseAnswer,
  parseToggleResult,
  positionKey,
  pressAction,
  previewRequest,
  previewVoice,
  reachedEnd,
  rowKeyOf,
  savedNotices,
  searchEdit,
  errorLine,
  refusedInstall,
  takesSideKey,
  shouldPreview,
  SPINNER_FRAMES,
  statusLineText,
  SPINNER_INTERVAL_MS,
  splitLines,
  stateAfterEdit,
  stateAfterInstallStart,
  TOO_OLD_LINE,
  toggleFailedLine,
  toggleLine,
  toList,
  TYPED_KEY,
  viewRows,
  voiceRowName,
  withSearch,
  wrapSpans,
} from './voice-pane-logic'
import type { Answer, FocusRow, HeadLine, LicenseSpan, NearbyRequest, PreviewRequest, Row, SearchEdit, SearchField, StatusLine } from './voice-pane-logic'

/**
 * 受けるコマンド（プラグインのスキル。mod が足すコマンドの名前には「:」を使えないため、スキルの名前を先に受ける）。
 * fullvoice の名前は voice-pane-logic.ts の FULLVOICE_COMMAND と同じ文字を、ここにも書く（claude plugin validate が、このファイルの中の
 * 文字だけを読んで、受けるコマンドを確かめるため）
 */
const COMMANDS = ['voice-reply:voice', 'voice-reply:fullvoice'] as const
/** 読み上げのオン・オフを切り替えるコマンド（画面は開かない。#102） */
const TOGGLE_COMMAND = 'voice-reply:toggle'
/** 切り替えの処理（scripts/toggle.js）が終わるのを待つ上限（hooks/hooks.json の、同じ処理のフックの timeout と同じ 10 秒） */
const TOGGLE_TIMEOUT_MS = 10_000
const PANE = 'voice'
/** ペインの本文の行数の望み（上に開くときの高さ。入りきらない分は、一覧をスクロールする） */
const PANE_ROWS = 20

/**
 * 空の行に描く文字。文字のない Text では、空の行が描かれなかった（2026-12-11 の手での確かめ。ライセンスの全文の見出しの前の空の行）ので、
 * 幅 1 の見えない文字を描く。ふつうの空白でなくノーブレークスペースにするのは、文字を詰める画面（Desktop など）でも、行を残すため
 */
const BLANK_LINE = '\u00a0'

const INITIAL: PaneState = { view: { kind: 'characters' }, query: '', styleQuery: '', focusKey: null, phase: 'open', install: null, line: null, licenseRead: false }
// 形を変えたら shape の札も変える（前の版が持っていた値を、初期値として読み直すため）。なくてもよい欄を足すだけなら変えない（licenseRead）
const pane = atom({ plugin: 'voice-reply', key: 'pane' } as const, INITIAL, { shape: 'pane-6' })
const voices = atom({ plugin: 'voice-reply', key: 'list' } as const, null as PickerList | null, { shape: 'list-2' })
/** 回す印の何コマ目か（タイマーが書くたびに、これを読んでいる画面が描き直される） */
const spin = atom({ plugin: 'voice-reply', key: 'spin' } as const, 0)

/** 係。finishing は save か close を送ったか、done は done が届いたか。paneId は、どの開き方の画面の係か。mode は、係に渡した形 */
type Helper = { token: Child; paneId: number; finishing: boolean; done: boolean; mode: 'voice' | 'fullvoice' }

/** 今の係（終わったら null） */
let helper: Helper | null = null
/** 前の係が終わったら resolve する（開き直したときに、前の係の片付けとエンジンの起動がぶつからないよう、終わるのを待つ） */
let lastExit: Promise<void> = Promise.resolve()
/** ペインを開いた回数（開き直す前の係が、新しい画面を閉じないため）と、開いているか */
let paneId = 0
let paneOpen = false
/**
 * 最後に描いた一覧。ui.key は 50 ms のうちに答えないとキーが先に進むので、$ を呼ばずに読めるよう、描くたびにここに写す
 * （描く値は $.state にあり、これはその写し。試し聞きの声も、ここの行から決める）。search は、今の一覧の検索欄（打った文字を入れるか決める）。
 * state は、描いたときの画面の状態（Enter で入れ始めるか、Esc でやめるかを決める）。list は、描いたときの一覧。licenseFits は、
 * ライセンスの画面の全文が窓に収まっていたか（収まっていれば、一番下まで読まなくても Enter で入れられる。paneLayout()）
 */
let drawn: {
  view: PaneView
  rows: Row[]
  keys: string[]
  terminal: boolean
  search: SearchField | null
  state: PaneState
  list: PickerList | null
  licenseFits: boolean
} | null = null
/** 一覧を切り替えた回数（切り替えたあとの試し聞きが、もう一度切り替えたあとに鳴らないよう、置き終えたときに比べる） */
let viewSwitches = 0
/** 焦点のある行の key（ui.focus で知る） */
let focused: string | null = null
/** mod が上下の矢印か検索欄の Enter で動かしている先（焦点を置き終えたら null。続けて押したときは、ここから次を決める） */
let requested: string | null = null
/** 人が焦点を動かしたか、検索欄に打ったか（まだなら、一覧が届くたびに、選んでいる声の行に焦点を置く） */
let moved = false
/** 最後に係に送った nearby（JSON の文字列。同じものを送り直さない。係は、nearby が来るたびに待つ時間を数え直すため） */
let sentNearby = ''
/** 見出しの頭の印を回すタイマー（回していないときは null。ホットリロードでは、Claude Code が止める） */
let spinner: Timer | null = null
/** 最後に開いたときに渡した幅（中身の幅が変わったときだけ、開き直して渡し直す） */
let openedColumns: number | null = null
/** ペインを横に並べているか（最後に描いたときの席。上に開いているときは、幅を渡し直さない） */
let docked = false
/** 上に開いている間に中身の幅が変わったか（横に並べたら、渡し直す） */
let columnsPending = false
/**
 * 最後に描いたときのターミナルの幅（e.viewport.columns）。変わったら、同じ幅をもう一度渡して、Claude Code に上限（ターミナルの幅の 45%）を
 * 当て直させる（上限は開くたびに決め直すと書かれているが、ターミナルの幅が変わったときに当て直すかは書かれていないため）
 */
let viewportColumns: number | null = null

export const register: Register = on => {
  on('command.run', { command: COMMANDS }, async ($, e) => {
    // 画面に要る機能のない版では開かない（このファイルは読み込まれるが、係を起動できず、一覧を描けない）
    if (!isPaneSupported(await $.session.version())) return { text: TOO_OLD_LINE, isTextDisplayOnly: true }
    const mode = paneMode(e.command)
    // 開いている画面に同じ形のコマンドをもう一度打ったときは、その画面に焦点を移すだけ
    const running = paneOpen && helper !== null && !helper.finishing ? helper : null
    const reopening = running !== null && running.mode === mode
    // 違う形のコマンドなら、今の係を片付けさせて、開き直す（新しい係は、前の係が終わるのを待ってから起動する。startHelper()）
    if (running !== null && !reopening) {
      running.finishing = true
      await sendTo($, running, { type: 'close' })
    }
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
      viewportColumns = null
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
    if (!reopening) void startHelper($, paneId, mode)
    return {}
  })

  on('command.run', { command: TOGGLE_COMMAND }, async ($, e, next) => {
    // 動くことを確かめていない版では、今までどおりスキルとフックに任せる
    if (!isPaneSupported(await $.session.version())) return next(e)
    return { text: await toggleSpeech($, e.args), isTextDisplayOnly: true }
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
    // ライセンスの画面は、行が焦点に入らないので、1 行ずつスクロールさせる
    const action = licenseKeyAction(now.view, e.key)
    if (action !== null) return next({ ...e, action })
    const target = nextFocusKey(now.keys, requested ?? focused, e.key === 'up' ? 'up' : 'down')
    if (target !== null) void moveFocus($, target)
    // 端でも受け取る（ペインをスクロールさせない）
    return {}
  })
  // PageUp と PageDown は、ライセンスの画面では 1 画面ずつスクロールさせる。ほかの画面では、Claude Code の決まりのまま
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['pageup', 'pagedown'] }, async ($, e, next) => {
    const action = drawn === null ? null : licenseKeyAction(drawn.view, e.key)
    return next(action === null ? e : { ...e, action })
  })
  // ← と → は何もしない（行の上で Claude Code に渡すと、セッションが裏に回る）。検索欄では、入力欄が文字のカーソルを動かす
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['left', 'right'] }, async ($, e, next) => {
    if (!takesSideKey(requested ?? focused)) return next(e)
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    const now = drawn
    // 声を入れている途中は、戻らずに、DL している途中なら取り消す（エンジンに渡している間は、受け取って何もしない）
    if (now?.state.phase === 'installing') {
      if (canCancelInstall(now.state)) void cancelInstall($)
      return {}
    }
    if (now === null || escapeAction(now.view) === 'close') return next(e)
    void goBack($)
    return {}
  })
  // ライセンスの画面の Enter で、同意して声を入れる（行が焦点に入らないので、ui.key で受け取る）。入れている途中の Enter と、全文を
  // 一番下まで読む前の Enter（窓に収まらないとき）は、受け取って何もしない（1 画面進めることもしない）
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'return' }, async ($, e, next) => {
    const now = drawn
    if (now === null || now.view.kind !== 'hubLicense') return next(e)
    if (canStartInstall(now.state, now.list, now.licenseFits)) void startInstall($)
    return {}
  })
  // ライセンスの画面で、全文を一番下まで読んだか（キー、マウスのホイール、トラックパッドのどれで動かしても、Claude Code が窓を動かす前に
  // 起きる）。止められずに動いたあとの窓が一番下なら、「読んだ」の印を立てる（reachedEnd()、markLicenseRead()）。人が動かしたときだけ
  // 見る（一覧を切り替えたときに mod が一番上を見せる $.ui.scroll は、切り替える前の中身で測られる可能性があるため）
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || e.origin.kind !== 'person' || !reachedEnd(e)) return result
    const now = drawn
    if (now === null || now.view.kind !== 'hubLicense' || now.state.licenseRead === true) return result
    await update($, pane, markLicenseRead)
    return result
  }).catch(($, e, next) => next(e)) // 窓は止めない（印を書けずに落ちても、窓はそのまま動かす。next を呼んだあとなら、その答えを使う）
  // 行に焦点があるときに打った文字と Backspace は、検索欄に入れる（searchEdit()）。検索欄に焦点があるときと、検索欄のない一覧では、そのまま
  // 先に進める（検索欄が受け取る、または Claude Code の決まりのまま）
  on('ui.key', { component: 'Pane', requestId: PANE, key: [TYPED_KEY, 'backspace', 'delete'] }, async ($, e, next) => {
    const now = drawn
    const edit = now === null ? null : searchEdit(now.search, focused, requested, e)
    if (edit === null) return next(e)
    void typeIntoSearch($, edit)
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
    if (shouldPreview(e.origin.kind, element)) void sendPreview($, element)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const state = await read($, pane)
    const list = await read($, voices)
    const tick = await read($, spin)
    const terminal = e.surface === 'terminal'
    // 本文の大きさを渡して、ライセンスの画面の全文が窓に収まるかも決める（描くたびに決め直すので、窓が広がって収まったときも入れられる）
    const layout = paneLayout(state, list, terminal, { rows: e.props.scroll.bodyRows, columns: e.props.bodyColumns })
    drawn = { view: state.view, rows: layout.rows, keys: layout.keys, terminal, search: layout.search, state, list, licenseFits: layout.licenseFits }
    docked = e.props.placement === 'dock'
    // 上に開いている間に中身の幅が変わっていたら、横に並べたときに渡し直す（描いている間は開けないので、描き終えてから）
    if (docked && columnsPending) {
      columnsPending = false
      $.clock.after(0, () => void syncColumns($))
    }
    // ターミナルの幅が変わったら、同じ幅を渡し直して、上限を当て直させる（viewportColumns の説明）
    const terminalColumns = e.viewport?.columns ?? null
    if (docked && viewportColumns !== null && terminalColumns !== null && terminalColumns !== viewportColumns) {
      $.clock.after(0, () => void syncColumns($, true))
    }
    viewportColumns = terminalColumns
    // 描く key は、行の key に一覧の中の位置を付けたもの（drawnKey() の説明）
    const keyOf = (row: FocusRow, index: number) => positionKey(row.key, index)

    // スタイルの一覧と ‹ Back。右の端に、選んでいるスタイルの ✓（ターミナルの「成功」と同じ緑）を描く
    const button = (row: FocusRow, index: number, label: string, right: string) =>
      Button({
        key: keyOf(row, index),
        label,
        onPress: () => press($, row),
        children: Box({
          flexDirection: 'row',
          justifyContent: 'space-between',
          width: '100%',
          children: [
            Text({ wrap: 'truncate-end', children: label }),
            right === CHECK ? Text({ color: 'success', children: right }) : Text({ dimColor: true, children: right }),
          ],
        }),
      })
    // キャラクターの一覧（キャラクターと OS の声）。選んでいる声の行は、名前の前に緑の ✓、名前のすぐ後ろに (スタイル) を描く。
    // 右の端は、スタイルの一覧を開くキャラクターだけ › を描く
    const voiceButton = (row: Extract<Row, { kind: 'speaker' | 'os' }>, index: number, right: string) => {
      const { name, isCurrent } = voiceRowName(row)
      return Button({
        key: keyOf(row, index),
        label: name,
        onPress: () => press($, row),
        children: Box({
          flexDirection: 'row',
          justifyContent: 'space-between',
          width: '100%',
          children: [
            Text({ wrap: 'truncate-end', children: [isCurrent ? Text({ color: 'success', children: `${CHECK} ` }) : NO_CHECK, name] }),
            Text({ dimColor: true, children: right }),
          ],
        }),
      })
    }
    // AivisHub の声（まだ入っていない）。右に寄せて、印（試し聞きなしは薄い字、営利目的では使えないは黄色）と ›（スタイルの一覧を開く）を
    // 描く。名前が長くて印とぶつかるときは、名前のほうを切り詰める（右の Box は縮めない）
    const hubButton = (row: Extract<Row, { kind: 'hub' }>, index: number) => {
      const marks = hubRowMarks(row).map(mark => {
        const text = `${mark.text}${MARK_GAP}`
        return mark.tone === 'warning' ? Text({ color: 'warning', children: text }) : Text({ dimColor: true, children: text })
      })
      return Button({
        key: keyOf(row, index),
        label: row.voice.name,
        onPress: () => press($, row),
        children: Box({
          flexDirection: 'row',
          justifyContent: 'space-between',
          width: '100%',
          gap: 2,
          children: [
            Box({ flexShrink: 1, children: Text({ wrap: 'truncate-end', children: [NO_CHECK, row.voice.name] }) }),
            Box({ flexShrink: 0, children: Text({ children: [marks, Text({ dimColor: true, children: MORE })] }) }),
          ],
        }),
      })
    }
    // 文の 1 行（太字の所は太字。emphasis なら黄色）。幅が足りないときは、画面が折り返す
    const textLine = (spans: readonly LicenseSpan[], emphasis: boolean) => {
      const parts = spans.map(span => (span.bold ? Text({ bold: true, children: span.text }) : span.text))
      return emphasis ? Text({ color: 'warning', wrap: 'wrap', children: parts }) : Text({ wrap: 'wrap', children: parts })
    }
    const drawRow = (row: Row, index: number) => {
      switch (row.kind) {
        case 'heading':
          return Text({
            bold: true,
            wrap: 'truncate-end',
            children: [
              // 読み込みの途中だけ、頭に回す印と空白（loadingPrefix()）。終わったら描かず、名前を左に詰める
              row.isLoading ? Text({ dimColor: true, children: loadingPrefix(row, tick) }) : null,
              row.text,
              row.note !== null ? Text({ dimColor: true, children: ` (${row.note})` }) : null,
            ],
          })
        case 'hint':
          // 名前の書き出し（焦点の印の 1 文字と、✓ の 2 文字のあと）にそろえる
          return Text({ dimColor: true, wrap: 'truncate-end', children: `${HINT_INDENT}${row.text}` })
        case 'text': {
          // スタイルの一覧の大きさや要点と、ライセンスの全文。長い行は折り返す（ターミナルは、句読点が行の頭に来ないよう、mod が本文の幅で
          // 折り返す。ほかの画面は、画面が折り返す）。太字の所は太字で、営利目的では使えないことは黄色で描く
          if (row.spans.length === 0) return Text({ children: BLANK_LINE })
          const lines = terminal ? wrapSpans(row.spans, e.props.bodyColumns) : [row.spans]
          const texts = lines.map(line => textLine(line, row.emphasis))
          return texts.length === 1 ? texts[0] : Box({ flexDirection: 'column', children: texts })
        }
        case 'hub':
          return hubButton(row, index)
        case 'hubStyle':
          // AivisHub の声のスタイル（Enter でライセンスの画面を開く）。音声のないスタイルは、右の端に印
          return button(row, index, row.style.name, row.style.hasSample ? '' : NO_SAMPLE)
        case 'speaker':
          return voiceButton(row, index, MORE)
        case 'os':
          return voiceButton(row, index, '')
        case 'style':
          return button(row, index, row.style.name, row.isCurrent ? CHECK : '')
        case 'install':
          // ライセンスの画面の一番下（Esc と Enter の来ない画面だけ）
          return button(row, index, INSTALL_LABEL, '')
        case 'back':
          return button(row, index, BACK_LABEL, '')
      }
    }

    // 知らせと状態の行。色は、入れ終えたら緑、取り消したときと失敗したときは赤、ほかは薄い字（色の出ない画面でも、行の頭の ✔ と ✖ で分かる）
    const statusText = (line: StatusLine) =>
      Text({
        dimColor: line.tone === 'dim',
        color: line.tone === 'dim' ? undefined : line.tone,
        wrap: 'truncate-end',
        children: statusLineText(line, tick),
      })
    // 一覧より上の行（見出し、状態の行、塊の間の空行。headLines()）
    const headLine = (line: HeadLine) => {
      switch (line.kind) {
        case 'title':
          return Text({ bold: true, wrap: 'truncate-end', children: line.text })
        case 'status':
          return statusText(line.line)
        case 'blank':
          return Text({ children: BLANK_LINE })
      }
    }

    return Box({
      flexDirection: 'column',
      children: [
        // 見出し（名前）、状態の行、検索欄の順に、塊の間に空行を入れて描く。スタイルの一覧では、どの声でも同じ作りになる
        // （キャラクターの一覧は見出しがない）
        layout.head.map(headLine),
        layout.search !== null
          ? Input({
              key: SEARCH_KEY,
              placeholder: layout.search.placeholder,
              value: layout.search.value,
              submitLabel: SEARCH_SUBMIT_LABEL,
              onInput: value => setQuery($, value),
              onSubmit: value => submitQuery($, value),
            })
          : null,
        layout.lines.map(statusText),
        // 一覧だけをスクロールさせる（ターミナルだけ。ほかの画面は木の全体をスクロールする）。高さは付けない（ほかの行が残した分を使う）
        Box({ overflowY: 'scroll', flexDirection: 'column', children: layout.rows.map(drawRow) }),
        Text({ dimColor: true, wrap: 'truncate-end', children: layout.footer }),
        // ライセンスの画面の、声を入れる状態の行（キーの説明のすぐ下。空行は挟まない。ほかの画面では空）
        layout.foot.map(statusText),
      ],
    })
  })
}

/** $.ui.open に渡すもの（開き直すときも、閉じ方と高さを渡し直す。開くたびに決め直されるため） */
function paneArgs(columns: number) {
  return { id: PANE, title: PANE_TITLE, closeOnEscape: true, rows: PANE_ROWS, columns } as const
}

/** 係を mode の形で起動して、一覧を頼む。前の係がまだ片付けているときは、終わるのを待ってから起動する */
async function startHelper($: EngineInterface, id: number, mode: 'voice' | 'fullvoice'): Promise<void> {
  await lastExit
  // 待っている間に画面を閉じたか、開き直した（新しい開き方の係が起動する）
  if (!paneOpen || id !== paneId) return
  let exited!: () => void
  lastExit = new Promise<void>(resolve => {
    exited = resolve
  })
  try {
    const env = await $.process.hookEnv()
    const script = `${env.CLAUDE_PLUGIN_ROOT}/scripts/voice-picker.js`
    const { token } = await $.process.open({ argv: ['node', script, env.CLAUDE_CODE_SESSION_ID ?? '', ...helperModeArgs(mode)], env })
    const h: Helper = { token, paneId: id, finishing: false, done: false, mode }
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
  // mod が読み込み直されたあと（ホットリロード、claude plugin test の環境が終わったあと）は、$.state を読み書きできず断られるので、
  // 知らせずに係を閉じる（受け止めない失敗を残さない）
  if (!h.done) await showLine($, h.paneId, HELPER_STOPPED_LINE, true).catch(() => {})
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
      if (paneOpen) await syncSpinner($)
      await realignFocus($, h, before)
      await syncColumns($)
      return
    }
    case 'save':
      await announceSaved($, answer)
      // 声は書けたので、画面を閉じる（係は、前もって読み込みとエンジンの片付けを続け、終わったら done を返す）
      if (paneOpen && h.paneId === paneId) await closeOwnPane($)
      return
    case 'install':
      await onInstallAnswer($, h, answer)
      return
    case 'cleanup':
      await appendNotices($, cleanupNotices(answer))
      return
    case 'error':
      if (answer.request === 'save') await saveFailed($, h, answer)
      // 係が入れ始めなかった（入れている途中、一覧にない声など）。ライセンスの画面に戻り、1 行で知らせる
      if (answer.request === 'install') await installRefused($, h, refusedInstall(answer))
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

/** 今の画面の行（まだ描いていなければ、ターミナルの行にする） */
function rowsOf(state: PaneState, list: PickerList | null): Row[] {
  return viewRows(state, list, drawn?.terminal ?? true)
}

/**
 * 一覧が届いたあとに、焦点を置き直す（focusAfterList() が決めた行に）。人がまだ動かしていなければ、選んでいる声の行に置く。
 * 行が増えたり減ったりして、覚えている行の位置が変わったときは、その行に置き直す（Claude Code は焦点を同じ番目に残し、別の行に移るため）。
 * 人が動かしたのではないので、試し聞きはしない（mod が置いた焦点では、ui.focus のフックも呼ばれない）
 */
async function realignFocus($: EngineInterface, h: Helper, before: readonly Row[]): Promise<void> {
  if (!paneOpen || h.paneId !== paneId) return
  const state = await read($, pane)
  const rows = rowsOf(state, await read($, voices))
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
 * force なら、変わっていなくても渡し直す（ターミナルの幅が変わったとき。viewportColumns の説明）。
 * 横に並べているときだけ（上に開いているときは columns を使わないので、横に並べたときに渡し直す）
 */
async function syncColumns($: EngineInterface, force = false): Promise<void> {
  const columns = contentColumns(await read($, pane), await read($, voices))
  // 読んでいる間に閉じたときも開き直さないよう、開く直前に確かめる
  if (!paneOpen || (!force && columns === openedColumns)) return
  if (!docked) {
    columnsPending = true
    return
  }
  openedColumns = columns
  await $.ui.open(paneArgs(columns)).catch(() => {})
}

/**
 * 一覧と画面の状態に合わせて、印を回すか止める。起動の途中のエンジンか、取っている途中の OS の声の一覧があるか、声を入れている途中なら
 * 回し（もう回していればそのまま）、なければ止める（isSpinning()）。回している間は、SPINNER_INTERVAL_MS ごとにコマを進め、そのたびに
 * 画面が描き直される
 */
async function syncSpinner($: EngineInterface): Promise<void> {
  if (!isSpinning(await read($, pane), await read($, voices))) {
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
 * 係の install の答え（installOutcome()）。進み具合は画面の上に出し、入れ終えたら、エンジンの声のスタイルの一覧に移って、ライセンスの画面を
 * 開いたスタイルに焦点を置き（置けたら、その声で試し聞きする）、結果の行を出す。取り消した、失敗したときは、ライセンスの画面のまま結果の行を
 * 出す。前の開き方の係の答えと、入れている途中でない画面への答え（閉じた、開き直した）は、何もしない
 */
async function onInstallAnswer($: EngineInterface, h: Helper, answer: Extract<Answer, { type: 'install' }>): Promise<void> {
  if (!paneOpen || h.paneId !== paneId || (await read($, pane)).phase !== 'installing') return
  const outcome = installOutcome(answer)
  switch (outcome.kind) {
    case 'progress': {
      const install: PaneInstall = outcome.install
      await update($, pane, (state): PaneState => ({ ...state, install }))
      return
    }
    case 'done':
      await update($, pane, (state): PaneState => ({ ...state, phase: 'open', install: null, line: null }))
      moved = true
      // 一覧を切り替えると結果の行が消える（enterView()）ので、切り替えてから出す
      await switchView($, outcome.view, outcome.focusKey)
      await update($, pane, (state): PaneState => ({ ...state, install: outcome.install }))
      await syncSpinner($)
      await syncColumns($)
      return
    case 'back':
      await installRefused($, h, outcome.install)
  }
}

/** 入れられなかった、取り消した（係が入れ始めなかったときも）。ライセンスの画面のまま、結果の行を出す */
async function installRefused($: EngineInterface, h: Helper, install: PaneInstall): Promise<void> {
  if (!paneOpen || h.paneId !== paneId) return
  await update($, pane, (state): PaneState => ({ ...state, phase: 'open', install, line: null }))
  await syncSpinner($)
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

/** 見出しの頭の印を止める（画面を閉じた、開き直した、係が終わった、そろった） */
function stopSpinner(): void {
  spinner?.cancel()
  spinner = null
}

/** 会話に、知らせを 1 行ずつ出す。足せない行があっても、次の行は足してみる。例外を投げない */
async function appendNotices($: EngineInterface, texts: readonly string[]): Promise<void> {
  for (const text of texts) {
    try {
      // 名前のない知らせは、ターミナルに描かれない（名前付きの行は、その 1 行目が薄い字で描かれる）
      await $.session.append({ message: { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text }] } })
    } catch {
      // 会話に足せなくても、声は書けている
    }
  }
}

/** 声を決めたことを会話に出す。読み上げをオンにしたときは、要約の指示も、次の返事のときに Claude が読む知らせとして渡す */
async function announceSaved($: EngineInterface, answer: Extract<Answer, { type: 'save' }>): Promise<void> {
  await appendNotices($, savedNotices(answer))
  await tellClaude($, answer.prompt)
}

/** 指示を、次の返事のときに Claude が読む知らせとして渡す（Claude は動かさない。指示がなければ何もしない）。例外を投げない */
async function tellClaude($: EngineInterface, prompt: string | null | undefined): Promise<void> {
  try {
    if (prompt) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: prompt }] } })
  } catch {
    // 渡せなくても、読み上げるかどうかは変わらない。要約の指示は、次のセッションの始めに渡る
  }
}

/** 読み上げのオン・オフを切り替えて、Claude に指示を渡し、コマンドの出力として出す 1 行を返す。例外を投げない */
async function toggleSpeech($: EngineInterface, args: string): Promise<string> {
  try {
    const env = await $.process.hookEnv()
    const { stdout } = await $.process.run(['node', `${env.CLAUDE_PLUGIN_ROOT}/scripts/toggle.js`, 'mod'], {
      env,
      stdin: JSON.stringify({ command_args: args }),
      timeoutMs: TOGGLE_TIMEOUT_MS,
    })
    const result = parseToggleResult(stdout)
    if (result === null) return toggleFailedLine('no answer')
    await tellClaude($, result.prompt)
    return toggleLine(result)
  } catch (err) {
    return toggleFailedLine(err instanceof Error ? err.message : String(err))
  }
}

/**
 * 画面の上に 1 行を出す（その開き方の画面が開いているときだけ）。keep なら、もう出ている行を残す。係が止まったときにも出すので、
 * 保存や声を入れるのを待つのもやめる（入れている途中の進み具合も消す）
 */
async function showLine($: EngineInterface, id: number, line: string, keep = false): Promise<void> {
  if (!paneOpen || id !== paneId) return
  await update($, pane, (state): PaneState => ({ ...state, phase: 'open', install: null, line: keep ? (state.line ?? line) : line }))
  await syncColumns($)
}

async function sendTo(
  $: EngineInterface,
  h: Helper,
  message: { type: 'list' | 'close' | 'cancel' } | { type: 'save' | 'install'; voice: PickerVoice } | PreviewRequest | NearbyRequest,
): Promise<void> {
  try {
    await $.process.send({ token: h.token, text: `${JSON.stringify(message)}\n` })
  } catch {
    // 係がもう終わっている（readAnswers() が知らせる）
  }
}

/** 焦点が key に移ったことを係に知らせる。声の行なら試し聞きし、声のない所（検索欄、‹ Back）なら、読んでいる試し聞きを止める */
async function sendPreview($: EngineInterface, key: string | null): Promise<void> {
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
 * 上下の矢印か検索欄の Enter で焦点を動かし、置けたら、その声で試し聞きする（検索欄なら、試し聞きを止める）。焦点の行が見えていなければ、Claude Code が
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
  const element = drawnKey(rowsOf(await read($, pane), await read($, voices)), key)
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

/**
 * 1 つ前の一覧に戻る（決めない。戻り先と焦点を置く行は backOf()）。キャラクターの一覧では何もしない
 */
async function goBack($: EngineInterface): Promise<void> {
  const back = backOf((await read($, pane)).view)
  if (back === null) return
  await switchView($, back.view, back.focusKey)
}

/**
 * 一覧を切り替える（Enter で進む、Esc か ‹ Back で戻る）。鳴っている試し聞きをすぐに止め（係の stop）、新しい一覧で焦点を focusKey の行に
 * 置けたら、その行の声で試し聞きする（previewOnArrival()）。focusKey が null の一覧（ライセンスの画面。焦点に入る行がない）は、止めるだけで、
 * 前の一覧でスクロールした所から始まらないよう、一番上を見せる
 */
async function switchView($: EngineInterface, view: PaneView, focusKey: string | null): Promise<void> {
  requested = null
  viewSwitches += 1
  await update($, pane, (state): PaneState => enterView(state, view, focusKey))
  await stopPreview($)
  if (focusKey === null) {
    focused = null
    void scrollToStart($)
  } else {
    void previewOnArrival($, focusKey, viewSwitches)
  }
  await syncColumns($)
}

/** 鳴っている試し聞きを止める（読み始める前のものも。係の stop） */
async function stopPreview($: EngineInterface): Promise<void> {
  const h = helper
  if (h === null || h.finishing) return
  await sendTo($, h, { type: 'stop' })
}

/**
 * 切り替えた一覧で、焦点を key の行に置き、置けたら、声の行ならその声で試し聞きする（止める命令は、切り替えたときに送ってある。声のない行では
 * 何も送らない）。置いている間に、もう一度切り替えたときは鳴らさない（switches は、切り替えたときの viewSwitches）
 */
async function previewOnArrival($: EngineInterface, key: string, switches: number): Promise<void> {
  const placed = await placeFocus($, key)
  const h = helper
  if (!placed || switches !== viewSwitches || h === null || h.finishing) return
  const rows = rowsOf(await read($, pane), await read($, voices))
  const voice = previewVoice(rows[indexOfKey(rows, key)])
  if (voice !== null) await sendTo($, h, { type: 'preview', voice })
  await sendNearby($, rows, key)
}

async function press($: EngineInterface, row: FocusRow): Promise<void> {
  const action = pressAction(row, await read($, voices))
  const state = await read($, pane)
  // 声を入れている途中は、「‹ Back」で取り消す（取り消せるときだけ）。ほかのボタンは何もしない
  if (state.phase === 'installing') {
    if (action.kind === 'back' && canCancelInstall(state)) await cancelInstall($)
    return
  }
  switch (action.kind) {
    case 'open':
      await switchView($, action.view, action.focusKey)
      return
    case 'save':
      await save($, action.voice)
      return
    case 'install':
      await startInstall($)
      return
    case 'back':
      await goBack($)
  }
}

/**
 * ライセンスの画面の声を入れ始める（Enter か「Agree and install」）。係の答えが来る前から、DL している途中として出す（stateAfterInstallStart()）。
 * 進み具合と結果は、係の install の答えで受ける（onInstallAnswer()）
 */
async function startInstall($: EngineInterface): Promise<void> {
  const h = helper
  const state = await read($, pane)
  const list = await read($, voices)
  // 全文が窓に収まるかは、最後に描いたときのもの（描いていなければ、収まっていないことにする）
  if (h === null || h.finishing || state.view.kind !== 'hubLicense' || !canStartInstall(state, list, drawn?.licenseFits === true)) return
  const request = installRequest(state.view)
  await update($, pane, (now): PaneState => stateAfterInstallStart(now, list))
  await sendTo($, h, request)
  await syncSpinner($)
  await syncColumns($)
}

/** DL している途中の声を、取り消させる（答えは、係の install の cancelled） */
async function cancelInstall($: EngineInterface): Promise<void> {
  const h = helper
  if (h === null || h.finishing) return
  await sendTo($, h, { type: 'cancel' })
}

/** 一覧の一番上を見せる（$.ui.scroll のない版や、ペインが閉じたときは何もしない） */
async function scrollToStart($: EngineInterface): Promise<void> {
  try {
    await $.ui.scroll({ in: PANE, to: 'start' })
  } catch {
    // 一番上を見せられなくても、読むことはできる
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

/** 検索欄に打った（今の一覧の検索欄の文字にする。キャラクターの一覧とスタイルの一覧で同じ。withSearch()） */
async function setQuery($: EngineInterface, value: string): Promise<void> {
  moved = true
  await update($, pane, (state): PaneState => withSearch(state, value))
}

/** 検索欄で Enter。絞り込んだ一覧の最初の行（‹ Back を除く）に焦点を移し、その声で試し聞きする（上下の矢印で移ったときと同じ。moveFocus()） */
async function submitQuery($: EngineInterface, value: string): Promise<void> {
  await setQuery($, value)
  const key = firstFocusKey(viewRows(await read($, pane), await read($, voices), true))
  if (key !== null) void moveFocus($, key)
}

/**
 * 行に焦点があるときに打ったキーを、検索欄に入れ（stateAfterEdit()）、焦点を検索欄に移す（そのあとのキーは、検索欄が自分で受け取る）。
 * 置き終えるまでは requested を検索欄にして、続けて打ったキーも、ここで入れる（searchEdit()）。焦点が検索欄に移るので、試し聞きを止める
 */
async function typeIntoSearch($: EngineInterface, edit: SearchEdit): Promise<void> {
  requested = SEARCH_KEY
  moved = true
  await update($, pane, (state): PaneState => stateAfterEdit(state, edit))
  const placed = await placeFocus($, SEARCH_KEY)
  if (requested === SEARCH_KEY) requested = null
  if (placed) await sendPreview($, SEARCH_KEY)
}
