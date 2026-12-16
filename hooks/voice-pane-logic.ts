/**
 * 声を選ぶ画面（hooks/voice-pane.ts）の判断。どれも純粋な関数で、$ も画面も触らない。
 *   描く行の組み立て（characterRows()、styleRows()、paneLayout()）、キャラクターの一覧の行に描く名前（voiceRowName()）、
 *   回す印（isLoading()、spinnerFrame()、loadingPrefix()）、次の焦点（nextFocusKey()）、Esc で何をするか（escapeAction()）、
 *   押したときに何をするか（pressAction()）、試し聞きに送る命令（previewRequest()）、裏で用意させる焦点の近くの声（nearbyRequest()）、
 *   行を描くときの key（drawnKey()、positionKey()、rowKeyOf()）、一覧が届いたあとの焦点（focusAfterList()）、
 *   ペインの幅（displayWidth()、contentColumns()）、係の答えの読み方（splitLines()、parseAnswer()）、画面と会話に出す文、
 *   動いている Claude Code で画面を開けるか（isPaneSupported()）、/voice-reply:voice と /voice-reply:fullvoice のどちらの形か（paneMode()）、
 *   検索欄（searchOf()、withSearch()。キャラクターの一覧の一番上と、スタイルの一覧の見出しの下に、同じ欄を描く）、絞り込むときの比べ方
 *   （normalize()。全角と半角、大文字と小文字、ひらがなとカタカナをそろえる）、行に焦点があるときに打った文字を
 *   検索欄に入れるか（searchEdit()、stateAfterEdit()）、一覧を切り替えたあとの状態（enterView()）、
 *   /voice-reply:toggle の結果の読み方と 1 行（parseToggleResult()、toggleLine()、toggleFailedLine()。画面は開かない。#102）
 * /voice-reply:fullvoice の形では、係が一覧に AivisHub の声（hub）を足す。ここは、hub があれば行を足すだけで、コマンドの名前では分けない（#68）。
 * AivisHub の声は、声の一覧 → スタイルの一覧（hubViewRows()）→ ライセンスの画面（hubLicenseRows()）の順に、同じ窓の中身を切り替える。
 * Esc で 1 つ前に戻る（backOf()）。ライセンスの画面の全文は、Markdown の記号を読める形に直し（licenseLines()）、ターミナルでは、句読点が
 * 行の頭に来ないように折り返す（wrapSpans()）。使うときに守る条件のある声には「条件あり」を出す（hasConditions()）。
 * ターミナルのライセンスの画面では、全文が窓に収まらないとき、一番下まで読むまで Enter で入れない（収まるかは licenseFits()、一番下に
 * 来たかは ui.scroll の窓で reachedEnd()、読んだ印は markLicenseRead()、読んだことにできるかは hasReadLicense()）。
 * ライセンスの画面で Enter を押すと、係に install を送り（installRequest()。送れるかは canStartInstall()）、一番下のキーの説明のすぐ下に、
 * 状態の行を 1 行出し、段が進むたびに書き換える（installLines()、paneLayout() の foot。状態の行は英語の短い形と印。.claude/CLAUDE.md の
 * 「画面に出す文」）。全文を読み、キーの説明を見て Enter か Esc を押すと、その結果がすぐ下に出る（読む順と起きる順をそろえる）。
 * 入れ終えて移るスタイルの一覧では、結果の行を見出しのすぐ下に出す（headLines()。見出し、状態の行、中身の塊の間に空行を 1 行入れる）。
 * DL している途中は Esc で
 * 取り消せる（canCancelInstall()）。入れ終えたら、エンジンの声のスタイルの一覧に移り、取り消した、失敗したときは、ライセンスの画面のまま
 * 結果の行を出す（installOutcome()）
 * mod は、描く・キー・焦点・係とのやり取りだけを持ち、ここを呼ぶ。ここの場合分けは、test/voice-pane-logic.test.js（node:test）で確かめる
 */
import type {
  PaneInstall,
  PaneInstallProgress,
  PaneState,
  PaneView,
  PickerCurrent,
  PickerEngine,
  PickerHub,
  PickerHubStyle,
  PickerHubVoice,
  PickerInstalled,
  PickerKept,
  PickerList,
  PickerOsVoice,
  PickerSpeaker,
  PickerStyle,
  PickerVoice,
} from '../types'

export const PANE_TITLE = 'Voice picker'
/** AivisHub の声も並べる形で開くコマンド（#68。voice-pane.ts の COMMANDS にも同じ文字を書く） */
export const FULLVOICE_COMMAND = 'voice-reply:fullvoice'
/**
 * 声を選ぶ画面に要る Claude Code の版。v2.1.333 から ui.key を知り、このファイルを読み込むが、係を起動する $.process.open は v2.1.336 から、
 * 一覧をスクロールさせる Box の overflowY="scroll" は v2.1.337 から（Claude Code の変更履歴）。ライセンスの画面で一番下まで読んだかを知る
 * ui.scroll は、v2.1.339 が書いた型の定義で確かめた（変更履歴には書かれておらず、v2.1.337 と v2.1.338 は確かめられていない）。
 * それより古い版では、開く前に TOO_OLD_LINE を返す。
 * /voice-reply:toggle も、この版から Claude を通さずに答える（それより古い版は、スキルとフックに任せる。#102）
 */
export const PANE_MIN_VERSION = '2.1.339'
/** 画面に要る版より古いときの 1 行。mod を読み込まない版で代わりのフック（scripts/voice-fallback.js）が返す 1 行と同じ文にする */
export const TOO_OLD_LINE = `Voice picker: requires Claude Code v${PANE_MIN_VERSION} or later - run claude update. If it still won't open, your organization may have disabled mods.`
export const SEARCH_KEY = 'search'
export const BACK_KEY = 'back'
export const SEARCH_PLACEHOLDER = 'Filter by name'
/** スタイルの一覧の検索欄に、空のときに薄く出す言葉（欄の作りは、キャラクターの一覧の検索欄と同じ） */
export const STYLE_SEARCH_PLACEHOLDER = 'Filter by style'
export const SEARCH_SUBMIT_LABEL = 'Filter'
export const BACK_LABEL = '‹ Back'
/** 選んでいる声に付ける印（キャラクターの一覧では名前の前、スタイルの一覧では右の端） */
export const CHECK = '✓'
/** キャラクターの一覧で、名前の前に空ける幅（✓ と空白の 2 文字。✓ のない行も空けて、名前の書き出しをそろえる） */
export const NO_CHECK = '  '
/** スタイルの一覧を開くキャラクターの行の、右の端の印 */
export const MORE = '›'
/** エンジンの案内の行の頭（名前の書き出し、つまり焦点の印の 1 文字と ✓ の 2 文字のあとにそろえる） */
export const HINT_INDENT = '   '
/** AivisHub の声の欄の見出し（かっこの中に添える言葉は、日本語のまま。.claude/CLAUDE.md の「画面に出す文」） */
export const HUB_HEADING = 'AivisHub voices'
/** OS の声の欄の見出し */
const OS_HEADING = 'OS voices'
/** AivisHub の声の欄の並び順（見出しに添える。係の hub/models.js の hubVoices() が、この順に並べる） */
export const HUB_ORDER_NOTE = 'DL された回数の多い順'
/** 試し聞きの音声がない声とスタイルに付ける印（#68 で決めた言葉） */
export const NO_SAMPLE = '試し聞きなし'
/** 営利目的では使えない声に付ける印（#68 で決めた言葉） */
export const NON_COMMERCIAL = '営利目的では使えない'
/**
 * AivisHub の声に「条件あり」を出すか（声の一覧の行の右と、スタイルの一覧の上。hasConditions()）。持ち主が使い勝手を見てから、出すかを
 * 決めるので、ここだけで切り替えられるようにしておく
 */
export const SHOW_CONDITIONS = true
/** 使うときに守る条件のある声に付ける印（声の一覧の行の右に、薄い字で出す） */
export const CONDITIONS = '条件あり'
/** 同じ声の、スタイルの一覧の上に出す 1 行（下に、要点を並べる） */
export const CONDITIONS_LINE = '条件あり (下の要点を守る)'
/** ライセンスの種類のうち、AivisHub の作者が自分で書いたもの（ACML などでないもの） */
const CUSTOM_LICENSE = 'Custom'
/** 表にない Custom の声のスタイルの一覧に出す 1 行（#68 で決めた言葉） */
export const UNKNOWN_CUSTOM_LINE = '使う条件が声ごとに違う (スタイルで Enter を押して、全文を読む)'
/** 全文のないライセンス（ACML、ACML-NC、CC0）の、ライセンスの画面に出す 1 行。下に、AivisHub のモデルのページの URL を出す */
export const NO_LICENSE_TEXT_LINE = 'Full text on AivisHub:'
/** ライセンスの画面の一番下に置く、同意して入れるボタン（Esc と Enter の来ない画面だけ。ターミナルは Enter で入れる） */
export const INSTALL_KEY = 'install'
export const INSTALL_LABEL = 'Agree and install'
/** ライセンスの画面で、全文を一番下まで読む前のキーの説明の頭（ターミナルで、全文が窓に収まらないときだけ。読むまで Enter で入れない） */
export const READ_TO_END_HINT = '↓ Scroll to the end to agree'
/** キーの説明の行数（truncate-end で 1 行に収めて描く） */
const FOOTER_ROWS = 1
/** 状態の行の頭の印（入れ終えたとき、取り消したときと失敗したとき）。色の出ない画面でも、印で分かるようにする */
export const DONE_MARK = '✔'
export const FAIL_MARK = '✖'
/** 結果の下に足す行の頭の印（入れた記録を書けなかった、途中のファイルを消せなかった、声の一覧に見つからない。黄色。失敗の ✖ と見分ける） */
export const NOTE_MARK = '!'
/**
 * 声を入れるのに失敗したときの、状態の言葉（係の install の答えの reason ごと。scripts/hub/installer.js の InstallFailure と、係が
 * 入れ始めなかったときの refused）。ターミナルでよく見る英語の短い形にし、「 - 」のあとに、係の英語の message（詳しくと、次にすること）を
 * 出す。表にないもの（refused、unexpected）は Install failed
 */
const INSTALL_FAILURE_LABELS: Readonly<Record<string, string>> = {
  remoteEngine: 'Remote engine not supported',
  fetch: 'Fetch failed',
  invalidModel: 'Invalid model info',
  noAivmx: 'No AIVMX file',
  diskCheck: 'Disk check failed',
  diskSpace: 'Not enough disk space',
  download: 'Download failed',
  downloadTimeout: 'Download timed out',
  size: 'Size mismatch',
  diskFull: 'Disk full',
  write: 'Write failed',
  checksum: 'Checksum mismatch',
  install: 'Install failed',
  installTimeout: 'Install timed out',
  notListed: 'Not found after install',
}
const INSTALL_FAILED_LABEL = 'Install failed'
/** AivisHub の声の行の右の印と印の間 */
export const MARK_GAP = ' '
/** Claude Code がボタンの左の端に描く、焦点の印（┃）の幅（エンジンを入れる窓も使う） */
export const FOCUS_MARK_COLUMNS = 1
/** 行の名前と、右の端の印（› や ✓）の間に空ける幅（名前の一番長い行でも、名前と印がくっつかないように。エンジンを入れる窓も使う） */
export const GAP_COLUMNS = 2

/**
 * 一覧の 1 行。見出しと案内と文は焦点に入らない。key のある行（キャラクター、OS の声、スタイル、AivisHub の声とそのスタイル、同意して入れる、戻る）は
 * 焦点に入る
 *   見出しの isLoading  エンジンが起動の途中か、OS の声の一覧か AivisHub の一覧を取っている途中（見出しの頭で印を回す。loadingPrefix()）。note は、見出しに添える言葉
 *   キャラクターの detail  選んでいる声のキャラクターなら、選んでいるスタイルの名前。ほかのキャラクターは null（スタイルの名前が空のときと分ける）
 *   AivisHub の声の previewStyle  焦点が当たったときに試し聞きするスタイル（音声のある最初のスタイル）。どのスタイルにも音声がなければ null
 *   AivisHub の声のスタイルの view  そのスタイルの一覧（押したときに開くライセンスの画面の、戻り先）
 *   文の spans  1 行の文字（太字の所を分けたもの）。emphasis は、黄色で目立たせる（営利目的では使えない）か。文は、スタイルの一覧の大きさや
 *               ライセンスの種類と、ライセンスの画面の全文（折り返して描く。ターミナルは wrapSpans()）。spans が空の文は、空の行
 */
export type Row =
  | { kind: 'heading'; text: string; note: string | null; isLoading: boolean }
  | { kind: 'hint'; text: string }
  | { kind: 'text'; spans: LicenseSpan[]; emphasis: boolean }
  | { kind: 'speaker'; key: string; engine: string; speaker: PickerSpeaker; detail: string | null; previewStyleId: number }
  | { kind: 'os'; key: string; voice: PickerOsVoice; isCurrent: boolean }
  | { kind: 'style'; key: string; engine: string; style: PickerStyle; isCurrent: boolean }
  | { kind: 'hub'; key: string; voice: PickerHubVoice; previewStyle: number | null }
  | { kind: 'hubStyle'; key: string; view: Extract<PaneView, { kind: 'hub' }>; style: PickerHubStyle }
  | { kind: 'install'; key: string }
  | { kind: 'back'; key: string }

/** 焦点に入る行 */
export type FocusRow = Extract<Row, { key: string }>

/** 係の答え（scripts/voice-picker.js の頭の説明） */
export type Answer =
  | ({ type: 'list' } & PickerList)
  | { type: 'preview'; voice: PickerVoice; result: string }
  | { type: 'save'; voice: PickerCurrent; notice: string | null; prompt?: string | null }
  | ({ type: 'install'; voice: PickerVoice } & InstallAnswer)
  | { type: 'cleanup'; kept: PickerKept | null; restartFailed: string | null }
  | { type: 'done' }
  | { type: 'error'; request: string | null; message: string }

/**
 * /voice-reply:toggle の結果（scripts/toggle.js を mod の形で起動したときの答え。outcome の意味は、そのファイルの Outcome）。
 * enabled は終わったあとの状態、detail は変えなかったわけ、prompt は次の返事のときに Claude に渡す指示
 */
export type ToggleResult =
  | { outcome: 'switched' | 'noVoice'; enabled: boolean; detail: null; prompt: string | null }
  | { outcome: 'badArgument' | 'failed'; enabled: boolean; detail: string; prompt: null }
  | { outcome: 'noDataDir'; enabled: null; detail: null; prompt: null }

/** 係の install の答えの、state ごとの中身（scripts/voice-picker.js の頭の説明） */
export type InstallAnswer =
  | PaneInstallProgress
  | { state: 'done'; installed: PickerInstalled | null; name: string; recordError: string | null; leftover: string | null }
  | { state: 'cancelled'; leftover: string | null }
  | { state: 'failed'; reason: string; message: string; recordError: string | null; leftover: string | null }

/** 押したときにすること。install は、ライセンスの画面の声を入れる（installRequest()） */
export type PressAction =
  | { kind: 'open'; view: PaneView; focusKey: string | null }
  | { kind: 'save'; voice: PickerVoice }
  | { kind: 'install' }
  | { kind: 'back' }

/** AivisHub の声の行の、右の印。tone は描く色（muted は薄い字、warning は黄色） */
export type HubMark = { text: string; tone: 'muted' | 'warning' }

/** 一覧の上の検索欄。placeholder は空のときに薄く出す言葉、value は今の文字 */
export type SearchField = { placeholder: string; value: string }

/** ui.key で受けたキー（ui.key の key と、一緒に押していたキー） */
export type KeyPress = { key: string; ctrl?: true; meta?: true }

/** 打ったキーで、検索欄にすること。append は文字を終わりに足す、backspace は終わりの 1 文字を消す */
export type SearchEdit = { kind: 'append'; text: string } | { kind: 'backspace' }

/**
 * 文字を打ったキー（ui.key の key）。1 文字の英数字と記号か、英数字でない文字（かな、漢字など）を含む文字の並び（日本語の入力で決めた文字は、
 * まとめて届くことがある）。名前のあるキー（up、return、backspace、space、pageup など。どれも 2 文字以上の英数字）と、制御文字は含まない
 */
export const TYPED_KEY = /^(?:[!-~]|[^\x00-\x1f\x7f]*[^\x00-\x7f][^\x00-\x1f\x7f]*)$/u

/** エンジンの状態（係の EngineState）のうち、起動の途中。見出しの頭で印を回す */
const ENGINE_STARTING = 'starting'
/** OS の声の一覧の状態のうち、取っている途中。見出しの頭で印を回す */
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

/** AivisHub の一覧の状態（係の HubState）のうち、取っている途中か、エンジンの起動を待っている途中。見出しの頭で印を回す */
const HUB_LOADING = 'loading'

/** AivisHub の一覧の状態ごとに、見出しに添える言葉（ready は並び順。取っている途中は、言葉の代わりに印を回す） */
const HUB_NOTES: Readonly<Record<string, string>> = {
  ready: HUB_ORDER_NOTE,
  failed: '一覧を取れなかった',
  unavailable: 'エンジンが動いていないので出せない',
}

/**
 * スクロールさせるときに、Claude Code に渡すキーの動き（ui.key の action）。↑↓ で 1 行ずつ、PageUp と PageDown で 1 画面ずつ、窓の
 * スクロールする所を動かす（ライセンスの画面と、エンジンを入れる窓の説明。scrollKeyAction()）
 */
const LICENSE_KEY_ACTIONS: Readonly<Record<string, string>> = {
  up: 'pane:scrollUp',
  down: 'pane:scrollDown',
  pageup: 'pane:pageUp',
  pagedown: 'pane:pageDown',
}

/**
 * ライセンスの全文（Markdown で書かれている）を、画面で読める行に直す（#68。AivisHub の声のライセンスの画面。licenseLines()）。
 *
 * 言葉は変えず、Markdown の記号だけを、読める形に直す。
 *   見出し（# で始まる行）          記号を消し、行を太字にする。前に空の行を 1 つ入れる（一番上の行は入れない）
 *   **太字**、__太字__              記号を消し、太字にする。対になっていない ** と __ は消す
 *   箇条書き（*、-、+ で始まる行）  記号を「・」にする（行の頭の空白は残し、入れ子が分かるようにする）
 *   引用（> で始まる行）            > を空白 2 つにする
 *   区切り線（---、*** など）       行ごと消す
 *   リンク [文字](URL)               「文字 (URL)」。文字が URL と同じか空なら URL だけ。画像 ![文字](URL) も同じ
 *   <URL>、`コード`、*斜体*、~~消し線~~  記号を消す（斜体と消し線は、太字にしない）
 *   \\* などのエスケープ             記号の文字そのものに戻してから読む（\\*\\* を ** として読む。全文の中で、太字の記号が
 *                                    エスケープされたまま書かれていることがあるため。2026-12-11 の kuroike ai）
 * URL（<URL>、リンクの URL、そのまま書いた URL）とコードの中の文字は、飾りの記号として読まない（a__b の __ を太字の記号として消さない。
 * 全文の言葉を変えないため。inlineSpans()）。
 * 記号を消して空になった行は詰め、空の行が続くときは 1 つにまとめ、頭と終わりの空の行は消す。行の頭の見えない文字（ゼロ幅の空白）も消す。
 * HTML のタグと表（| で区切った行）は、AivisHub の全文（2026-12-11 の 28 件）になかったので、そのまま出す
 */

/** 行の中のひと続きの文字。bold は太字で描くか */
export type LicenseSpan = { text: string; bold: boolean }

/** 直した 1 行。空の行は spans が空 */
export type LicenseLine = { spans: LicenseSpan[] }

/** 行の頭の見えない文字（ゼロ幅の空白、BOM） */
const INVISIBLE_HEAD = /^[\u200b\u200c\u200d\ufeff]+/
/** Markdown のエスケープ（バックスラッシュのあとの記号） */
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!>|~])/g
/** 区切り線（同じ記号が 3 つ以上） */
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
/** 見出し（行の頭の空白は 3 つまで。後ろの # も消す） */
const HEADING = /^\s{0,3}#{1,6}(?:\s+(.*?))?\s*#*\s*$/
/** 引用の記号（入れ子の > も 1 つずつ） */
const QUOTE = /^(\s*)>\s?/
/** 箇条書きの記号 */
const BULLET = /^(\s*)[*+-](?:\s+|$)/
/** 画像とリンク */
const LINK = /!?\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g
/** <URL> */
const AUTOLINK = /<((?:https?|mailto):[^>\s]+)>/g
/** `コード` */
const CODE = /`([^`]+)`/g
/** ~~消し線~~ */
const STRIKE = /~~([^~]+)~~/g
/** *斜体*（* の内側の頭と終わりが空白でないもの） */
const ITALIC = /\*(?=\S)([^*]*?\S)\*/g
/** 太字の記号 */
const BOLD_MARK = /\*\*|__/
/**
 * そのまま書いた URL（英数字と記号の続き。かなや漢字、空白、< > で終わる）。終わりの句読点、閉じかっこ、飾りの記号（URL_TAIL）は、
 * 文の続きか飾りとして読み、URL に含めない（「(https://…)」の閉じかっこ、「**https://…**」の太字の記号）
 */
const BARE_URL = /(?:https?|mailto):[!#-;=?-~]+/g
/** URL の終わりに続く、URL に含めない文字（上の説明） */
const URL_TAIL = /[?!.,:;*_~'")\]]+$/
/** URL とコードを守る間、その文字の代わりに置く印の文字（私用領域の文字。行にこの文字があれば、行に出てこない長さまで重ねる） */
const LITERAL_MARK = '\ue000'
/** 箇条書きの記号の代わり */
const BULLET_MARK = '・'
/** 引用の記号の代わり */
const QUOTE_INDENT = '  '

type Parsed = { spans: LicenseSpan[]; isHeading: boolean }

/**
 * 1 行の中の飾り（`コード`、<URL>、リンク、~~消し線~~、太字、斜体）を読んで、太字とそうでない所に分ける。URL とコードの中の文字は、
 * 飾りの記号として読まないよう、先に印（LITERAL_MARK と番号）に置き換えてから飾りを読み、あとで元の文字に戻す。
 * 印は記号（* と _ と ~）を含まないので、飾りを読む間に切られたり消されたりしない
 */
function inlineSpans(text: string, bold: boolean): LicenseSpan[] {
  let mark = LITERAL_MARK
  while (text.includes(mark)) mark += LITERAL_MARK
  const token = new RegExp(`${mark}(\\d+)${mark}`, 'g')
  const literals: string[] = []
  // 印は、守った文字の数だけ作り、行にほかの印はないので、番号の文字はいつもある
  const restore = (part: string) => part.replace(token, (_, index: string) => String(literals[Number(index)]))
  // 守る文字に、先に作った印が入っていれば（<URL> をリンク先にした [文字](<URL>)、コードを含む URL など）、元の文字に戻してから守る。
  // 印を入れ子にすると、最後に 1 回戻すだけでは、中の印が画面に残るため
  const keep = (literal: string) => `${mark}${literals.push(restore(literal)) - 1}${mark}`
  const plain = text
    .replace(CODE, (_, code: string) => keep(code))
    .replace(AUTOLINK, (_, url: string) => keep(url))
    // 文字が URL と同じかは、どちらも元の文字に戻してから比べる（[<URL>](<URL>) は、文字とリンク先が別の印になっているため）
    .replace(LINK, (_, label: string, url: string) => (label === '' || restore(label) === restore(url) ? keep(url) : `${label} (${keep(url)})`))
    .replace(BARE_URL, url => {
      const core = url.replace(URL_TAIL, '')
      return `${keep(core)}${url.slice(core.length)}`
    })
    .replace(STRIKE, '$1')
  return spansOf(plain, bold).map(span => ({ ...span, text: restore(span.text) }))
}

/** ** と __ で区切って、太字とそうでない所に分ける。対になっていない記号は消す。空の切れ端は除く */
function spansOf(text: string, bold: boolean): LicenseSpan[] {
  const pieces = text.split(BOLD_MARK)
  // 区切りの数が奇数なら、最後の記号は対になっていない（その後ろは、太字にしない）
  const paired = pieces.length % 2 === 1 ? pieces.length : pieces.length - 1
  return pieces
    .map((piece, index) => ({ text: piece.replace(ITALIC, '$1'), bold: bold || (index % 2 === 1 && index < paired) }))
    .filter(span => span.text !== '')
}

/** 1 行を直す。消す行（区切り線、記号だけの行）は null */
function parseLine(raw: string): Parsed | null {
  const line = raw.replace(/\r$/, '').replace(INVISIBLE_HEAD, '').replace(ESCAPED, '$1')
  if (RULE.test(line)) return null
  const heading = HEADING.exec(line)
  if (heading !== null) {
    const spans = inlineSpans(heading[1] ?? '', true)
    return spans.length === 0 ? null : { spans, isHeading: true }
  }
  let rest = line
  let indent = ''
  for (let quote = QUOTE.exec(rest); quote !== null; quote = QUOTE.exec(rest)) {
    indent += `${quote[1]}${QUOTE_INDENT}`
    rest = rest.slice(quote[0].length)
  }
  const bullet = BULLET.exec(rest)
  if (bullet !== null) {
    indent += `${bullet[1]}${BULLET_MARK}`
    rest = rest.slice(bullet[0].length)
  }
  const spans = inlineSpans(rest, false)
  // 記号を消して空になった行（引用の > だけ、箇条書きの記号だけ、太字の記号だけ）は詰める
  if (spans.every(span => span.text.trim() === '')) return line.trim() === '' ? { spans: [], isHeading: false } : null
  return { spans: indent === '' ? spans : [{ text: indent, bold: false }, ...spans], isHeading: false }
}

/** ライセンスの全文を、画面で読める行に直す（ファイルの頭の説明） */
export function licenseLines(text: string): LicenseLine[] {
  const lines: LicenseLine[] = []
  for (const parsed of text.split('\n').map(parseLine)) {
    if (parsed === null) continue
    const isEmpty = parsed.spans.length === 0
    const last = lines[lines.length - 1]
    const lastIsEmpty = last !== undefined && last.spans.length === 0
    // 空の行は続けない。見出しの前には空の行を 1 つ入れる。頭の空の行は入れない
    if (isEmpty && (last === undefined || lastIsEmpty)) continue
    if (parsed.isHeading && last !== undefined && !lastIsEmpty) lines.push({ spans: [] })
    lines.push({ spans: parsed.spans })
  }
  while (lines.length > 0 && lines[lines.length - 1]?.spans.length === 0) lines.pop()
  return lines
}

/** 1 行の文字（太字かどうかを除く。幅を測るため） */
export function lineText(line: LicenseLine): string {
  return line.spans.map(span => span.text).join('')
}

/**
 * 文を、ターミナルで columns 桁ごとに折り返す（wrapSpans()）。ターミナルにそのまま折り返させると、句読点が 1 文字だけ次の行の頭に落ちる
 * ことがある（2026-12-11 の kuroike ai の「配布」の行の「。」。もとの全文は 1 行で、窓の幅で折り返した所に「。」が来た）。
 *   英数字と記号の続き（単語、URL）は分けずに次の行へ送る（1 行に入らないものだけ、1 文字ずつに分ける）。かなと漢字は、どの文字の間でも折り返す
 *   空白の所で折り返したときは、その空白を捨てる（空白の所でも、下の禁則を守る）。1 行目の頭の空白は字下げなので残し、折り返した行の頭の
 *   空白は捨てる
 *   行の頭に置かない文字（NO_LINE_START）で次の行が始まるか、行の終わりに置かない文字（NO_LINE_END）で今の行が終わるときは、今の行の終わりの
 *   文字を次の行へ一緒に送る（追い出し）。送ると次の行が入らなくなるときと、今の行に字がなくなるときは送らない
 */

/** 行の頭に置かない文字（句読点、閉じかっこ、中黒、三点リーダー） */
const NO_LINE_START = new Set(Array.from('、。，．,.：；:;！？!?）)］]｝}〕〉》」』】〙〗〟’”｠»・…‥'))
/** 行の終わりに置かない文字（開きかっこ） */
const NO_LINE_END = new Set(Array.from('（(［[｛{〔〈《「『【〘〖〝‘“｟«'))
/** 折り返しの単位に分ける（英数字と記号の続き、空白の続き、ほかの 1 文字） */
const WRAP_UNIT = /[!-~]+| +|./gsu

/** 折り返しの単位。isSpace は空白か、width は桁数 */
type WrapUnit = { text: string; bold: boolean; isSpace: boolean; width: number }

/** spans を折り返しの単位に分ける。columns 桁に入らない単位は、1 文字ずつに分ける */
function wrapUnits(spans: readonly LicenseSpan[], columns: number): WrapUnit[] {
  const units: WrapUnit[] = []
  for (const span of spans) {
    for (const [text] of span.text.matchAll(WRAP_UNIT)) {
      const pieces = displayWidth(text) > columns ? Array.from(text) : [text]
      for (const piece of pieces) units.push({ text: piece, bold: span.bold, isSpace: piece.trim() === '', width: displayWidth(piece) })
    }
  }
  return units
}

function widthOf(units: readonly WrapUnit[]): number {
  return units.reduce((sum, unit) => sum + unit.width, 0)
}

/** 行の終わりの空白を、行から外して返す */
function popSpaces(line: WrapUnit[]): WrapUnit[] {
  let at = line.length
  while (at > 0 && line[at - 1]?.isSpace === true) at -= 1
  return line.splice(at)
}

/** 今の行の終わりの単位（last）と、次の行の頭の単位（head）が、禁則（NO_LINE_END、NO_LINE_START）に当たるか */
function breaksLineRule(last: WrapUnit, head: WrapUnit): boolean {
  return NO_LINE_END.has(last.text.charAt(last.text.length - 1)) || NO_LINE_START.has(head.text.charAt(0))
}

/**
 * 今の行（line）に入らない unit で始まる次の行を作る（折り返した所の空白は捨てる）。禁則に当たるときは、今の行の終わりの単位を、次の行へ送る
 * （上の説明。送る単位と次の行の頭の間に空白があれば、その空白も一緒に送る）
 */
function carryOver(line: WrapUnit[], unit: WrapUnit, columns: number): WrapUnit[] {
  let next = [unit]
  let head = unit
  let gap = popSpaces(line)
  let last = line.pop()
  // 送るのは、今の行にほかの字が残り、送っても次の行が入るときだけ
  while (last !== undefined && breaksLineRule(last, head) && line.some(item => !item.isSpace) && widthOf(next) + widthOf(gap) + last.width <= columns) {
    next = [last, ...gap, ...next]
    head = last
    gap = popSpaces(line)
    last = line.pop()
  }
  if (last !== undefined) line.push(last)
  return next
}

/** 単位を、太字かどうかの同じ続きごとに、ひと続きの文字にまとめる */
function spansOfUnits(units: readonly WrapUnit[]): LicenseSpan[] {
  const spans: LicenseSpan[] = []
  for (const unit of units) {
    const last = spans[spans.length - 1]
    if (last !== undefined && last.bold === unit.bold) last.text += unit.text
    else spans.push({ text: unit.text, bold: unit.bold })
  }
  return spans
}

/** 1 行の文（spans）を、ターミナルの columns 桁ごとに折り返した行（上の説明）。空の文は、空の 1 行 */
export function wrapSpans(spans: readonly LicenseSpan[], columns: number): LicenseSpan[][] {
  let line: WrapUnit[] = []
  const lines = [line]
  // 入らない空白が来た（次の字で折り返す。その空白は、折り返すときに捨てるか、禁則で送る字と一緒に送る）
  let atBreak = false
  for (const unit of wrapUnits(spans, columns)) {
    if (unit.isSpace) {
      // 折り返した行の頭に空白は来ない（折り返した所の空白は carryOver() が捨て、折り返した行は字で始まる）。1 行目の頭の空白は、
      // 字下げなので残す
      if (widthOf(line) + unit.width > columns) atBreak = true
      line.push(unit)
      continue
    }
    if (!atBreak && (line.length === 0 || widthOf(line) + unit.width <= columns)) {
      line.push(unit)
      continue
    }
    atBreak = false
    line = carryOver(line, unit, columns)
    lines.push(line)
  }
  for (const item of lines) popSpaces(item)
  const filled = lines.filter(item => item.length > 0)
  return filled.length === 0 ? [[]] : filled.map(spansOfUnits)
}

/** 見出しと状態の行の頭で回す印の文字（1 文字ずつ）。この順に入れ替えて、回って見せる */
export const SPINNER_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
/** 回す印を、次の文字に入れ替えるまでの時間（ミリ秒。10 文字で 1 秒に 1 回りする） */
export const SPINNER_INTERVAL_MS = 100

export function speakerKey(engine: string, speaker: Pick<PickerSpeaker, 'uuid'>): string {
  return `speaker:${engine}:${speaker.uuid}`
}

export function styleKey(engine: string, styleId: number): string {
  return `style:${engine}:${styleId}`
}

export function osKey(name: string): string {
  return `os:${name}`
}

export function hubKey(uuid: string): string {
  return `hub:${uuid}`
}

export function hubStyleKey(uuid: string, styleId: number): string {
  return `hubstyle:${uuid}:${styleId}`
}

/** 開いたコマンドから、画面の形（係に渡す形）。fullvoice のコマンドなら fullvoice、ほかは voice */
export function paneMode(command: string): 'voice' | 'fullvoice' {
  return command === FULLVOICE_COMMAND ? 'fullvoice' : 'voice'
}

/** 係の起動の引数のうち、セッションのあとに足すもの（係の頭の説明。voice の形では何も足さない） */
export function helperModeArgs(mode: 'voice' | 'fullvoice'): string[] {
  return mode === 'fullvoice' ? ['fullvoice'] : []
}

/** 見出しの名前。表示名の終わりの「Engine」「ENGINE」を除く（#29 の見出しは「AivisSpeech」「VOICEVOX」） */
function headingName(displayName: string): string {
  return displayName.replace(/\s+engine$/i, '')
}

/** ひらがなと同じ音のあるカタカナ（ァ〜ヶ、ヽ、ヾ）。ヷ〜ヺと長音の「ー」は、ひらがなにないので、そのまま比べる */
const KATAKANA = /[\u30a1-\u30f6\u30fd\u30fe]/g

/** カタカナの文字の番号から、同じ音のひらがなの文字の番号を引いた差（「ア」U+30A2 と「あ」U+3042） */
const KATAKANA_OFFSET = 0x60

/**
 * 絞り込むときの比べ方（「Filter by name」と「Filter by style」の両方。名前と打った文字の両方を、これでそろえてから比べる）。
 * 全角と半角（「ＡＢＣ」と「ABC」、「ｶﾅ」と「カナ」。NFKC）、英字の大文字と小文字、ひらがなとカタカナ（カタカナをひらがなにする）をそろえる。
 * 漢字は読みに直さず、そのままの文字で比べる（「みぎ」は「右」に当たらない）
 */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(KATAKANA, char => String.fromCharCode(char.charCodeAt(0) - KATAKANA_OFFSET))
    .trim()
}

/** 名前に q が含まれるか（名前の途中にあっても当たる。SQL の LIKE '%…%' と同じ）。q は normalize() したもの。空なら、どの名前も当たる */
function matches(name: string, q: string): boolean {
  return q === '' || normalize(name).includes(q)
}

/** そのキャラクターが選んでいる声なら、そのスタイル。でなければ null */
function currentStyleOf(current: PickerCurrent | null, engine: string, speaker: PickerSpeaker): PickerStyle | null {
  if (current === null || current.engine !== engine || current.speakerUuid !== speaker.uuid) return null
  return speaker.styles.find(style => style.id === current.styleId) ?? null
}

/** エンジンの見出しの下に出す案内（入れるコマンド、確かめるコマンド） */
function engineHints(engine: PickerEngine): Row[] {
  if (engine.state === 'not-installed') return [{ kind: 'hint', text: `Run /voice-reply:setup ${engine.engine} install` }]
  if (engine.state === 'failed') return [{ kind: 'hint', text: 'Run /voice-reply:setup status' }]
  return []
}

function engineNote(engine: PickerEngine): string | null {
  if (engine.state === 'ready' && engine.speakers.length === 0) return '使える声がない'
  return ENGINE_NOTES[engine.state] ?? null
}

/** AivisHub の声の行で、焦点が当たったときに試し聞きするスタイル（音声のある最初のスタイル）。どのスタイルにも音声がなければ null */
function hubPreviewStyle(voice: PickerHubVoice): number | null {
  return voice.styles.find(style => style.hasSample)?.id ?? null
}

/**
 * そのエンジンの欄の下に並べる、AivisHub の声の行（見出しと声）。hub がない（/voice-reply:voice の形）か、ほかのエンジンの欄なら空。
 * 絞り込んでいるときは、当てはまる声がなければ、見出しも出さない
 */
function hubSectionRows(hub: PickerHub | null, engine: string, q: string): Row[] {
  if (hub === null || hub.engine !== engine) return []
  const voices = hub.voices.filter(voice => matches(voice.name, q))
  if (q !== '' && voices.length === 0) return []
  return [
    { kind: 'heading', text: HUB_HEADING, note: HUB_NOTES[hub.state] ?? null, isLoading: hub.state === HUB_LOADING },
    ...voices.map((voice): Row => ({ kind: 'hub', key: hubKey(voice.uuid), voice, previewStyle: hubPreviewStyle(voice) })),
  ]
}

/**
 * キャラクターの一覧の行。見出し（エンジンごとと、OS の声）の下に、キャラクターと OS の声を並べる。
 * AivisHub の声（/voice-reply:fullvoice の形）は、声を入れるエンジンの欄の、入っている声の下に、見出しを付けて並べる。
 * 絞り込んでいるときは、当てはまる行のない見出しと、エンジンの案内を出さない
 */
export function characterRows(list: PickerList | null, query: string): Row[] {
  if (list === null) return []
  const q = normalize(query)
  const rows: Row[] = []
  for (const engine of list.engines) {
    const speakers = engine.speakers.filter(speaker => matches(speaker.name, q))
    const hubRows = hubSectionRows(list.hub ?? null, engine.engine, q)
    if (q !== '' && speakers.length === 0 && hubRows.length === 0) continue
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
    rows.push(...hubRows)
  }
  const voices = list.os.voices.filter(voice => matches(voice.displayName, q))
  if (q === '' || voices.length > 0) {
    rows.push({ kind: 'heading', text: OS_HEADING, note: OS_NOTES[list.os.state] ?? null, isLoading: list.os.state === OS_LOADING })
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
 * AivisHub の声の行の、右に寄せて描く印（試し聞きなし、営利目的では使えない、条件あり。試し聞きなしと、ライセンスの印のどちらかが
 * 当てはまれば、2 つとも）。名前にかっこが入っている声と見分けられるよう、名前には付けない。画面は、名前が長くて印とぶつかるときは、
 * 名前のほうを切り詰める
 */
export function hubRowMarks(row: Extract<Row, { kind: 'hub' }>): HubMark[] {
  return [
    ...(row.previewStyle === null ? [{ text: NO_SAMPLE, tone: 'muted' as const }] : []),
    ...(row.voice.nonCommercial ? [{ text: NON_COMMERCIAL, tone: 'warning' as const }] : []),
    ...(hasConditions(row.voice) ? [{ text: CONDITIONS, tone: 'muted' as const }] : []),
  ]
}

/**
 * 「条件あり」を出す声か。ライセンスの種類が Custom で、営利目的では使えない声でなく（その声には「営利目的では使えない」を出す）、
 * ライセンスの表（scripts/hub/license-notes.js）に要点を書いた声。印のない声が、自由に営利で使えると読まれないようにする。
 * show は、出すかの切り替え（SHOW_CONDITIONS）
 */
export function hasConditions(voice: PickerHubVoice, show = SHOW_CONDITIONS): boolean {
  return show && voice.licenseType === CUSTOM_LICENSE && !voice.nonCommercial && voice.points.length > 0
}

/**
 * 見出しの頭で印を回すか。起動の途中のエンジンか、取っている途中の OS の声の一覧か AivisHub の一覧があるとき。
 * 一覧がまだ届いていないとき（見出しがない。「Loading…」の 1 行を出す）は回さない
 */
export function isLoading(list: PickerList | null): boolean {
  return (
    list !== null &&
    (list.engines.some(engine => engine.state === ENGINE_STARTING) || list.os.state === OS_LOADING || list.hub?.state === HUB_LOADING)
  )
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

/**
 * スタイルの一覧の行。query で絞り込む（スタイルの名前。キャラクターの名前で絞り込むときと同じ比べ方）。withBack なら、一番上に「‹ Back」を
 * 置く（Esc で戻れない Desktop と VS Code）
 */
export function styleRows(list: PickerList | null, view: Extract<PaneView, { kind: 'styles' }>, withBack: boolean, query = ''): Row[] {
  const back: Row[] = withBack ? [{ kind: 'back', key: BACK_KEY }] : []
  const speaker = findSpeaker(list, view)
  return [...back, ...(speaker === null ? [] : speakerStyleRows(list, view.engine, speaker, normalize(query)))]
}

/** そのキャラクターのスタイルの行（「‹ Back」を除く）。q（normalize() したもの）で絞り込む。選んでいる声のスタイルの行は isCurrent */
function speakerStyleRows(list: PickerList | null, engine: string, speaker: PickerSpeaker, q: string): Row[] {
  return speaker.styles
    .filter(style => matches(style.name, q))
    .map(style => {
      const isCurrent = list?.current?.engine === engine && list.current.styleId === style.id
      return { kind: 'style', key: styleKey(engine, style.id), engine, style, isCurrent }
    })
}

/** スタイルの一覧かライセンスの画面に出している AivisHub の声。一覧から消えていれば（入ったなど）null */
export function findHubVoice(list: PickerList | null, view: Extract<PaneView, { kind: 'hub' | 'hubLicense' }>): PickerHubVoice | null {
  return list?.hub?.voices.find(voice => voice.uuid === view.uuid) ?? null
}

/** 大きさ（バイト）を、約何 MB かで書く（10 の 6 乗バイトを 1 MB と数える。エンジンの大きさの GB と同じ数え方） */
export function formatMb(bytes: number): string {
  return `~${Math.round(bytes / 1_000_000)} MB`
}

/** 文の行（太字のない 1 行） */
function textRow(text: string, emphasis = false): Row {
  return { kind: 'text', spans: [{ text, bold: false }], emphasis }
}

/** 空の行（文のない文の行） */
const BLANK_ROW: Row = { kind: 'text', spans: [], emphasis: false }

/**
 * AivisHub の声のスタイルの一覧の行（#68）。スタイルを並べ、空の行を 1 つ空けて、その下に声の情報（大きさと版、ライセンスの種類、
 * 営利目的では使えないか（黄色）か条件ありか、要点、表にない Custom の 1 行。ライセンスの全文は出さない）を短く出す。
 * 行数が声ごとに一番変わる要点を一番下に置き、上の見出し（声の名前）、検索欄、スタイルの位置が、どの声でも同じになるようにする。
 * スタイルは query で絞り込む（当てはまるスタイルがないときも、空の行と声の情報は出す。「No matches」は、一覧の上の知らせに出る）。
 * 焦点が当たったら、そのスタイルの試し聞きの音声を鳴らし（音声のないスタイルには印）、Enter でライセンスの画面を開く。
 * withBack なら、一番上に「‹ Back」を置く（Esc で戻れない画面）
 */
export function hubViewRows(list: PickerList | null, view: Extract<PaneView, { kind: 'hub' }>, withBack: boolean, query = ''): Row[] {
  const back: Row[] = withBack ? [{ kind: 'back', key: BACK_KEY }] : []
  const voice = findHubVoice(list, view)
  if (voice === null) return back
  const q = normalize(query)
  return [
    ...back,
    ...voice.styles
      .filter(style => matches(style.name, q))
      .map((style): Row => ({ kind: 'hubStyle', key: hubStyleKey(voice.uuid, style.id), view, style })),
    BLANK_ROW,
    textRow(`Size: ${formatMb(voice.size)} (v${voice.version})`),
    textRow(`License: ${voice.licenseType}`),
    ...(voice.nonCommercial ? [textRow(NON_COMMERCIAL, true)] : []),
    ...(hasConditions(voice) ? [textRow(CONDITIONS_LINE)] : []),
    ...voice.points.map(point => textRow(`・${point}`)),
    ...(voice.unknownCustom ? [textRow(UNKNOWN_CUSTOM_LINE, true)] : []),
  ]
}

/**
 * AivisHub の声のライセンスの画面の行（#68）。ライセンスの全文だけを、読める行に直して並べる（licenseLines()）。全文のないライセンス
 * （ACML、ACML-NC、CC0）は、種類の名前と、AivisHub のモデルのページで読めること、その URL を出す。行は焦点に入らないので、↑↓ と
 * PageUp、PageDown で一覧をスクロールして読む（licenseKeyAction()）。withBack なら（Esc と Enter の来ない画面）、一番上に「‹ Back」を、
 * 一番下（全文を読んだあと）に「Agree and install」を置く。ターミナルは Enter で入れる
 */
export function hubLicenseRows(list: PickerList | null, view: Extract<PaneView, { kind: 'hubLicense' }>, withBack: boolean): Row[] {
  const back: Row[] = withBack ? [{ kind: 'back', key: BACK_KEY }] : []
  const voice = findHubVoice(list, view)
  if (voice === null) return back
  const install: Row[] = withBack ? [{ kind: 'install', key: INSTALL_KEY }] : []
  const body =
    voice.licenseText === null
      ? [textRow(`License: ${voice.licenseType}`), textRow(NO_LICENSE_TEXT_LINE), textRow(voice.pageUrl)]
      : licenseLines(voice.licenseText).map((line): Row => ({ kind: 'text', spans: line.spans, emphasis: false }))
  return [...back, ...body, ...install]
}

/** ペインの本文の大きさ（ui.render の e.props.scroll.bodyRows と e.props.bodyColumns）。rows は、Claude Code の枠やタブの行を除いた、本文に使える行数 */
export type PaneBody = { rows: number; columns: number }

/** スクロールする窓の位置（ui.scroll の offset、bodyRows、contentRows。どれも行数） */
export type ScrollWindow = { offset: number; bodyRows: number; contentRows: number }

/**
 * ライセンスの画面のスクロールする所に描く行数（ターミナル）。文の行は、本文の幅で折り返した行数（wrapSpans()。voice-pane.ts の描き方と
 * 同じ）、空の行は 1 行、ほかの行は 1 行と数える
 */
export function licenseContentRows(rows: readonly Row[], columns: number): number {
  return rows.reduce((sum, row) => sum + (row.kind === 'text' && row.spans.length > 0 ? wrapSpans(row.spans, columns).length : 1), 0)
}

/**
 * ライセンスの画面の全文が、窓に収まるか（ターミナル）。窓の行数は、本文に使える行数（body.rows）から、スクロールしない行（fixedRows。
 * 見出しと空行、知らせ、キーの説明、その下の状態の行）を引いたもの。収まらないときは、Claude Code が窓の下に残りを数える行を足すが、
 * 収まるかを決めるときには数えない
 */
export function licenseFits(rows: readonly Row[], fixedRows: number, body: PaneBody): boolean {
  return licenseContentRows(rows, body.columns) <= body.rows - fixedRows
}

/**
 * 窓が一番下まで来たか（ui.scroll で止められずに動いたあとの窓）。窓の最後の位置は contentRows - bodyRows（型の説明）なので、offset に
 * 窓の行数を足して中身の行数に届けば、一番下の行が見えている。中身が窓に収まっているときも true
 */
export function reachedEnd(scroll: ScrollWindow): boolean {
  return scroll.offset + scroll.bodyRows >= scroll.contentRows
}

/**
 * ライセンスの画面に「読んだ」の印を立てた状態（一番下まで来た。reachedEnd()）。ほかの画面と、もう印があるときは、そのまま返す
 */
export function markLicenseRead(state: PaneState): PaneState {
  return state.view.kind === 'hubLicense' && state.licenseRead !== true ? { ...state, licenseRead: true } : state
}

/**
 * ライセンスの全文を読んだことにできるか。全文が窓に収まっている（fits。licenseFits()。全文のないライセンスは 3 行なので、ふつうは
 * 収まる）か、一番下まで読んだ（licenseRead。欄のない古い値は、読んでいないことにする）とき
 */
export function hasReadLicense(state: PaneState, fits: boolean): boolean {
  return fits || state.licenseRead === true
}

/**
 * ライセンスの画面で Enter（か「Agree and install」）を押したときに、入れ始められるか。ライセンスの画面で、入れている途中でも保存の途中でもなく、
 * 全文を読んだことにでき（hasReadLicense()。fits は、最後に描いたときの PaneLayout の licenseFits）、その声がまだ AivisHub の欄にある
 * （入っていない）とき
 */
export function canStartInstall(state: PaneState, list: PickerList | null, fits: boolean): boolean {
  return state.view.kind === 'hubLicense' && state.phase === 'open' && hasReadLicense(state, fits) && findHubVoice(list, state.view) !== null
}

/** 入れている途中に、Esc（か「‹ Back」）で取り消せるか。エンジンに渡している間（installing）は、取り消せない */
export function canCancelInstall(state: PaneState): boolean {
  return state.phase === 'installing' && state.install?.state !== 'installing'
}

/** 係に送る、ライセンスの画面の声を入れる命令 */
export function installRequest(view: Extract<PaneView, { kind: 'hubLicense' }>): { type: 'install'; voice: PickerVoice } {
  return { type: 'install', voice: { engine: 'hub', model: view.uuid, style: view.style } }
}

/** 入れ始めたときの状態（係の答えが来る前から、DL している途中として出す。total は一覧の大きさ） */
export function stateAfterInstallStart(state: PaneState, list: PickerList | null): PaneState {
  const total = state.view.kind === 'hubLicense' ? (findHubVoice(list, state.view)?.size ?? 0) : 0
  return { ...state, phase: 'installing', install: { state: 'downloading', downloaded: 0, total }, line: null }
}

/** 大きさ（バイト）を MB の数にする（進み具合。formatMb() と同じく 10 の 6 乗バイトを 1 MB と数える） */
function megabytes(bytes: number): number {
  return Math.round(bytes / 1_000_000)
}

/** 今の段の行（回る印。薄い字） */
function currentStep(text: string): StatusLine {
  return { mark: 'spinner', text, tone: 'dim' }
}

/**
 * 声を入れる処理の状態の行（英語の短い形と印）。いつも 1 行で、段が進むたびに、今の段の行に書き換える（回る印）。終わったら、同じ場所に
 * 結果の 1 行（入れ終えたら緑、取り消したときと失敗したときは赤。失敗は「✖ 何が起きたか - 詳しく. 次にすること.」）を出し、notes が
 * あれば、その下に ! の印の黄色の行で足す（noteLine()。めったに出ないので、そのときは下の行がずれてよい）
 *   ⠋ Downloading 120 MB / 251 MB → ⠋ Verifying checksum → ⠋ Installing to engine (cannot cancel)
 *   ✔ Installed まお (Enter to select)
 *   ✖ Cancelled
 *   ✖ Download failed - HTTP 429. Retry in 30s.
 *   ! Could not remove the partial file - （パス）. Remove it manually.
 */
export function installLines(install: PaneInstall): StatusLine[] {
  switch (install.state) {
    case 'downloading':
      return [currentStep(`Downloading ${megabytes(install.downloaded)} MB / ${megabytes(install.total)} MB`)]
    case 'verifying':
      return [currentStep('Verifying checksum')]
    case 'installing':
      return [currentStep('Installing to engine (cannot cancel)')]
    case 'installed':
      return [{ mark: DONE_MARK, text: `Installed ${install.name} (Enter to select)`, tone: 'success' }, ...install.notes.map(noteLine)]
    case 'cancelled':
      return [{ mark: FAIL_MARK, text: 'Cancelled', tone: 'error' }, ...install.notes.map(noteLine)]
    case 'failed': {
      const label = INSTALL_FAILURE_LABELS[install.reason] ?? INSTALL_FAILED_LABEL
      return [{ mark: FAIL_MARK, text: `${label} - ${install.message}`, tone: 'error' }, ...install.notes.map(noteLine)]
    }
  }
}

/** 入れている途中か（進み具合の段か。終わった結果でない） */
export function isInstallProgress(install: PaneInstall | null): install is PaneInstallProgress {
  return install !== null && (install.state === 'downloading' || install.state === 'verifying' || install.state === 'installing')
}

/** 印を回すか（起動の途中のエンジンか、取っている途中の一覧があるか、声を入れている途中か） */
export function isSpinning(state: PaneState, list: PickerList | null): boolean {
  return isLoading(list) || isInstallProgress(state.install)
}

/** 結果の下に足す行（入れた記録を書けなかった、途中のファイルを消せなかった。英語の「何が起きたか - 詳しく. 次にすること.」の形） */
function installNotes(recordError: string | null, leftover: string | null): string[] {
  return [
    ...(recordError === null ? [] : [`Could not write the install record - ${recordError}.`]),
    ...(leftover === null ? [] : [`Could not remove the partial file - ${leftover}. Remove it manually.`]),
  ]
}

/** 入れ終えたのに、エンジンの声の一覧に、その声が見つからなかったときに足す行 */
const NOT_IN_LIST_NOTE = 'Not in the voice list. Reopen.'

/** 係が入れ始めなかった（error の答え。入れている途中、一覧にない声など）ときの結果 */
export function refusedInstall(answer: Extract<Answer, { type: 'error' }>): PaneInstall {
  return { state: 'failed', reason: 'refused', message: answer.message, notes: [] }
}

/**
 * 係の install の答えで、画面がすること
 *   progress  進み具合を書き換える
 *   done      入れ終えた。view の一覧（エンジンの声のスタイルの一覧。焦点は、ライセンスの画面を開いたスタイル）に移り、結果（install）を出す。
 *             焦点を置くエンジンの声が分からないとき（installed が null）は、キャラクターの一覧の検索欄に移る
 *   back      取り消した、失敗した。ライセンスの画面のまま、結果（install）を出す
 */
export type InstallOutcome =
  | { kind: 'progress'; install: PaneInstallProgress }
  | { kind: 'done'; view: PaneView; focusKey: string; install: PaneInstall }
  | { kind: 'back'; install: PaneInstall }

/** 係の install の答えで、画面がすること（InstallOutcome） */
export function installOutcome(answer: InstallAnswer): InstallOutcome {
  switch (answer.state) {
    case 'done': {
      const installed = answer.installed
      const notes = installNotes(answer.recordError, answer.leftover)
      if (installed === null) {
        return { kind: 'done', view: { kind: 'characters' }, focusKey: SEARCH_KEY, install: { state: 'installed', name: answer.name, notes: [NOT_IN_LIST_NOTE, ...notes] } }
      }
      return {
        kind: 'done',
        view: { kind: 'styles', engine: installed.engine, speakerKey: speakerKey(installed.engine, { uuid: installed.speakerUuid }), speakerName: installed.speakerName },
        focusKey: styleKey(installed.engine, installed.styleId),
        install: { state: 'installed', name: answer.name, notes },
      }
    }
    case 'cancelled':
      return { kind: 'back', install: { state: 'cancelled', notes: installNotes(null, answer.leftover) } }
    case 'failed':
      return { kind: 'back', install: { state: 'failed', reason: answer.reason, message: answer.message, notes: installNotes(answer.recordError, answer.leftover) } }
    default:
      return { kind: 'progress', install: { state: answer.state, downloaded: answer.downloaded, total: answer.total } }
  }
}

/**
 * ライセンスの画面で、そのキーの代わりに Claude Code にさせる動き（ui.key の action。LICENSE_KEY_ACTIONS）。ほかの画面とほかのキーは null
 * （↑↓ は、ほかの画面では焦点を動かす）
 */
export function licenseKeyAction(view: PaneView, key: string): string | null {
  return view.kind === 'hubLicense' ? scrollKeyAction(key) : null
}

/** そのキーで窓をスクロールさせるときの、ui.key の action（LICENSE_KEY_ACTIONS）。スクロールに使わないキーは null */
export function scrollKeyAction(key: string): string | null {
  return LICENSE_KEY_ACTIONS[key] ?? null
}

/**
 * ui.key の入力に足すもの（next({ ...e, ...scrollKeyPatch(e.key) })）。スクロールに使うキーは、その action（scrollKeyAction()）。
 * ほかのキーは、何も足さない（エンジンを入れる窓は、PgUp と PgDn だけを受けるので、いつも action が付く）
 */
export function scrollKeyPatch(key: string): { action: string } | Record<string, never> {
  const action = scrollKeyAction(key)
  return action === null ? {} : { action }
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

/**
 * 今の一覧の検索欄。キャラクターの一覧は名前で、スタイルの一覧（キャラクターと AivisHub の声）はスタイルの名前で絞り込む。どちらも同じ欄を
 * 一覧の上に描き（キャラクターの一覧は一番上、スタイルの一覧は見出しの下）、同じように動く（焦点があるときは試し聞きを止める、
 * Enter で最初の行へ進む）。検索欄のない一覧（ライセンスの画面）は null
 */
export function searchOf(state: PaneState): SearchField | null {
  switch (state.view.kind) {
    case 'characters':
      return { placeholder: SEARCH_PLACEHOLDER, value: state.query }
    case 'styles':
    case 'hub':
      return { placeholder: STYLE_SEARCH_PLACEHOLDER, value: state.styleQuery }
    case 'hubLicense':
      return null
  }
}

/** 今の一覧の検索欄の文字を value にした状態（キャラクターの一覧は query、スタイルの一覧は styleQuery に書く） */
export function withSearch(state: PaneState, value: string): PaneState {
  return state.view.kind === 'characters' ? { ...state, query: value } : { ...state, styleQuery: value }
}

/**
 * 一覧を切り替えたあとの状態（Enter で進む、Esc か ‹ Back で戻る、声を入れ終えた）。キャラクターの一覧からスタイルの一覧を開くときと、
 * 声を入れ終えてエンジンの声のスタイルの一覧に移るときは、スタイルの検索欄を空にする（前に開いた声の絞り込みを持ち越さない）。
 * AivisHub の声のスタイルの一覧とライセンスの画面の行き来では残す（戻ったら、絞り込んだ一覧のまま）。声を入れた結果の行は消す
 * （入れ終えたときは、切り替えたあとに出す）。ライセンスの画面の「読んだ」の印も消す（ほかの画面から入り直したら、読み直す。取り消しや
 * 失敗でライセンスの画面に戻るときは、一覧を切り替えないので残る）
 */
export function enterView(state: PaneState, view: PaneView, focusKey: string | null): PaneState {
  return {
    ...state,
    view,
    focusKey,
    styleQuery: state.view.kind === 'characters' || view.kind === 'styles' ? '' : state.styleQuery,
    install: isInstallProgress(state.install) ? state.install : null,
    licenseRead: false,
  }
}

/**
 * 一覧の行に焦点があるときに打ったキーを、検索欄に入れるか（/config の検索と同じく、焦点を検索欄に移さなくても、打った文字で絞り込む）。
 * 入れないときは null（キーは、そのまま先に進む）。
 *   search     今の一覧の検索欄（searchOf()）。検索欄のない一覧（ライセンスの画面）では入れない
 *   focused    焦点のある行の key。requested は、mod が焦点を動かしている先（置き終えたら null）。焦点がもう検索欄にあれば入れない（検索欄が
 *              自分で受け取り、カーソルの所に入れる）。検索欄へ動かしている途中は入れる（キーが、まだ検索欄に届かないため）
 *   press      Ctrl か Cmd を押しながらのキーと、名前のあるキー（矢印、Enter、Tab、Esc、Space など）は入れない。文字（TYPED_KEY）は終わりに足す。
 *              Backspace は終わりの 1 文字を消す（Mac の delete キーが delete と届くことがあるので、delete も同じ。検索欄が空なら入れない）
 */
export function searchEdit(search: SearchField | null, focused: string | null, requested: string | null, press: KeyPress): SearchEdit | null {
  if (search === null || press.ctrl === true || press.meta === true) return null
  if (requested === null && focused === SEARCH_KEY) return null
  if (press.key === 'backspace' || press.key === 'delete') return search.value !== '' || requested === SEARCH_KEY ? { kind: 'backspace' } : null
  return TYPED_KEY.test(press.key) ? { kind: 'append', text: press.key } : null
}

/**
 * 打ったキー（searchEdit()）を検索欄に入れ、焦点を検索欄に移した状態（そのあとのキーは、検索欄が受け取る）。Backspace は、終わりの 1 文字
 * （かなや漢字も 1 文字）を消す。検索欄のない一覧では、そのまま
 */
export function stateAfterEdit(state: PaneState, edit: SearchEdit): PaneState {
  const search = searchOf(state)
  if (search === null) return state
  const value = edit.kind === 'append' ? `${search.value}${edit.text}` : Array.from(search.value).slice(0, -1).join('')
  return { ...withSearch(state, value), focusKey: SEARCH_KEY }
}

/**
 * Esc で何をするか。キャラクターの一覧なら、画面を閉じる。ほかの一覧なら、1 つ前に戻る（決めない。戻り先は backOf()）
 */
export function escapeAction(view: PaneView): 'back' | 'close' {
  return view.kind === 'characters' ? 'close' : 'back'
}

/**
 * 1 つ前の一覧と、そこで焦点を置く行。スタイルの一覧と AivisHub の声のスタイルの一覧は、キャラクターの一覧の、開いていた行に戻る。
 * ライセンスの画面は、スタイルの一覧の、開いていたスタイルに戻る。キャラクターの一覧は戻り先がないので null
 */
export function backOf(view: PaneView): { view: PaneView; focusKey: string } | null {
  switch (view.kind) {
    case 'styles':
      return { view: { kind: 'characters' }, focusKey: view.speakerKey }
    case 'hub':
      return { view: { kind: 'characters' }, focusKey: view.rowKey }
    case 'hubLicense':
      return { view: { kind: 'hub', rowKey: view.rowKey, uuid: view.uuid, name: view.name }, focusKey: view.styleKey }
    case 'characters':
      return null
  }
}

/**
 * 押したときにすること。キャラクターはスタイルの一覧を開き、OS の声とスタイルは決めて保存する。
 * AivisHub の声はスタイルの一覧を開き（焦点は、音声のある最初のスタイル。なければ最初のスタイル）、そのスタイルはライセンスの画面を開く
 * （行は焦点に入らないので、焦点を置かない）。「Agree and install」は、その声を入れる
 */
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
    case 'hub': {
      const view = { kind: 'hub' as const, rowKey: row.key, uuid: row.voice.uuid, name: row.voice.name }
      const styles = hubViewRows(list, view, false).filter((item): item is Extract<Row, { kind: 'hubStyle' }> => item.kind === 'hubStyle')
      const first = styles.find(item => item.style.hasSample) ?? styles[0]
      return { kind: 'open', view, focusKey: first?.key ?? null }
    }
    case 'hubStyle': {
      const view = {
        kind: 'hubLicense' as const,
        rowKey: row.view.rowKey,
        uuid: row.view.uuid,
        name: row.view.name,
        styleKey: row.key,
        styleName: row.style.name,
        style: row.style.id,
      }
      return { kind: 'open', view, focusKey: null }
    }
    case 'install':
      return { kind: 'install' }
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
    case 'hub':
      return row.previewStyle === null ? null : { key: row.key, voice: { engine: 'hub', model: row.voice.uuid, style: row.previewStyle } }
    case 'hubStyle':
      return row.style.hasSample ? { key: row.key, voice: { engine: 'hub', model: row.view.uuid, style: row.style.id } } : null
    default:
      return null
  }
}

/** 焦点が当たったときに試し聞きする声。焦点に入らない行と、戻る行と、試し聞きの音声のない AivisHub の声は null */
export function previewVoice(row: Row | undefined): PickerVoice | null {
  return voiceRowOf(row)?.voice ?? null
}

/** 焦点が移ったときに、係に送る命令（試し聞きするか、止めるか） */
export type PreviewRequest = { type: 'preview'; voice: PickerVoice } | { type: 'stop' }

/**
 * 焦点が移った先で、係に送る命令。声の行なら、その声で試し聞きする。声のない所（検索欄、‹ Back）なら、どの声も選んでいないので、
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
 * 焦点の近くの声を、用意する順（すぐ下、すぐ上、2 つ下、2 つ上。NEARBY_REACH まで）に並べた命令。声の行（キャラクター、スタイル、OS の声、
 * AivisHub の声）だけを数え、見出しと案内の行は飛ばす。OS の声は数えるが、送らない（係が、画面を開いたときに書いておくため）。
 * AivisHub の声も数えるが、送らない（試し聞きの音声は、焦点が来たときだけ落とす。#68 で決めた）。
 * key は焦点の行の key。声のない所（検索欄、‹ Back）か null なら、一覧の一番上の声より上にあるものとする（どちらも一覧の上にある）
 */
export function nearbyRequest(rows: readonly Row[], key: string | null): NearbyRequest {
  // 声の行だけにする（ここで、key と声を持つ形に決まる）
  const voiceRows = rows.map(voiceRowOf).filter((row): row is VoiceRow => row !== null)
  const at = voiceRows.findIndex(row => row.key === key)
  const voices: PickerVoice[] = []
  for (let distance = 1; distance <= NEARBY_REACH; distance++) {
    // すぐ下、すぐ上の順。一覧の端を越えたところは undefined
    for (const near of [voiceRows[at + distance], voiceRows[at - distance]]) {
      // エンジンの声（スタイル ID のある声）だけを送る
      if (near !== undefined && 'styleId' in near.voice) voices.push(near.voice)
    }
  }
  return { type: 'nearby', voices }
}

/**
 * ui.focus で焦点が移ったときに、試し聞きの命令（previewRequest()）を送るか。人が動かしたとき（Tab、クリック、Desktop と VS Code の矢印）だけ。
 * ペインが入力を受け取ったときの焦点（origin が plugin）では鳴らさない。上下の矢印（mod が焦点を置く）は ui.focus が来ないので、
 * mod が焦点を置いたあとで試し聞きを送る。一覧が届いて今の声の行に置いたときは鳴らさない。Enter や Esc で一覧を切り替えたときも ui.focus は
 * 来ず、mod が、鳴っている試し聞きを止めてから、新しい一覧で焦点を置いた行を鳴らす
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
 * 行を描くときの key（Button の key）。行の key に、一覧（rows）の中の位置を付ける。key が一覧にないときは null。検索欄は、いつも一覧の上なので付けない。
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
 *   焦点がまだないときと、検索欄にあるとき（いつも一覧の上なので、位置が変わらない）は null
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

/**
 * 一覧の上に出す 1 行。mark は行の頭の印（spinner は回る印で、描くときに spinnerFrame() のコマにする。null は印なし）。
 * tone は色（dim は薄い字。ふだんの知らせと、入れている途中の段。success は緑で、入れ終えたとき。error は赤で、取り消したときと失敗したとき。
 * warning は黄色で、結果の下に足す行）
 */
export type StatusLine = {
  mark: typeof DONE_MARK | typeof FAIL_MARK | typeof NOTE_MARK | 'spinner' | null
  text: string
  tone: 'dim' | 'success' | 'error' | 'warning'
}

/** 結果の下に足す行（! の印の黄色。失敗の ✖ の赤と見分ける） */
function noteLine(text: string): StatusLine {
  return { mark: NOTE_MARK, text, tone: 'warning' }
}

/** 印なしの、薄い字の 1 行（ふだんの知らせ） */
function plainLine(text: string): StatusLine {
  return { mark: null, text, tone: 'dim' }
}

/** 状態の行の文（印と文。回る印は tick のコマ） */
export function statusLineText(line: StatusLine, tick: number): string {
  if (line.mark === null) return line.text
  return `${line.mark === 'spinner' ? spinnerFrame(tick) : line.mark} ${line.text}`
}

/**
 * 状態の行を描く Text の props。色は tone（入れ終えたら緑、取り消したときと失敗したときは赤、結果の下に足す行は黄色、ほかは薄い字。
 * 色の出ない画面でも、行の頭の ✔ と ✖ で分かる）。1 行に収め、入りきらなければ終わりを切る
 */
export function statusTextProps(line: StatusLine, tick: number) {
  return {
    dimColor: line.tone === 'dim',
    color: line.tone === 'dim' ? undefined : line.tone,
    wrap: 'truncate-end',
    children: statusLineText(line, tick),
  } as const
}

/**
 * 一覧より上に描く 1 行（上から順に描く）。title は見出し（太字）、status は状態の行、blank は塊の間の空行
 */
export type HeadLine = { kind: 'title'; text: string } | { kind: 'status'; line: StatusLine } | { kind: 'blank' }

/**
 * 一覧より上の行。見出しの塊と、状態の行の塊（声を入れる状態の 1 行と、その下の notes。塊の中には空行を入れない）を、この順に並べ、
 * 塊と塊の間と、最後の塊と中身（検索欄と一覧の行、ライセンスの全文）の間に、空行を 1 行入れる。見出しも状態の行もなければ空
 * （キャラクターの一覧は、検索欄から始まる）。見出しのない一覧（キャラクターの一覧）に状態の行があるときは、状態の行の塊から始める
 */
export function headLines(title: string | null, status: readonly StatusLine[]): HeadLine[] {
  const blocks: HeadLine[][] = [
    ...(title === null ? [] : [[{ kind: 'title' as const, text: title }]]),
    ...(status.length === 0 ? [] : [status.map(line => ({ kind: 'status' as const, line }))]),
  ]
  return blocks.flatMap((block): HeadLine[] => [...block, { kind: 'blank' }])
}

/** 声を入れる処理の状態の行（入れていない、結果を消したあとは空）。出す場所は paneLayout() が決める */
function installStatus(state: PaneState): StatusLine[] {
  return state.install === null ? [] : installLines(state.install)
}

/** 描く形（ui.render がそのまま描く） */
export type PaneLayout = {
  /** 一番上の見出し（viewTitle()）。キャラクターの一覧では null。描くのは head の title */
  title: string | null
  /** 一覧より上に描く行（見出し、状態の行、塊の間の空行。headLines()）。検索欄より上に描く。ライセンスの画面では、状態の行を入れない */
  head: HeadLine[]
  /** 一覧の上の検索欄（searchOf()。キャラクターの一覧では一番上、スタイルの一覧では見出しの下に描く）。ない一覧（ライセンスの画面）では null */
  search: SearchField | null
  /** 検索欄と一覧の行の間に出す 1 行ずつの知らせ（読み込み中、係のエラー、オフ、見つからないなど。声を入れる処理の状態の行は head に出す） */
  lines: StatusLine[]
  /** 一覧の全部の行（全部を描く。ターミナルでは、Claude Code がスクロールする Box に入れる） */
  rows: Row[]
  /** 焦点に入る行の key の並び（上下の矢印で、この順に動く。検索欄も入る） */
  keys: string[]
  /** 一番下のキーの説明 */
  footer: string
  /**
   * キーの説明のすぐ下に描く行（ライセンスの画面の、声を入れる状態の行と、その下の notes。空行は挟まない）。出ているときだけ描き、
   * 場所は空けておかない（出ている間は、その分だけ一覧のスクロールする所が狭くなる）。ほかの画面と、状態の行がないときは空
   */
  foot: StatusLine[]
  /**
   * ライセンスの画面の全文が、窓に収まっているか（licenseFits()）。収まっていれば、一番下まで読まなくても Enter で入れられる。
   * ターミナルでない画面（ボタンが全文の一番下にある）、本文の大きさが分からないとき、ほかの画面では true
   */
  licenseFits: boolean
}

/**
 * 画面の描く形を決める。一覧の行は全部描く（ターミナルでは、ui.render が一覧を overflowY="scroll" の Box に入れ、Claude Code が
 * マウスのホイール、トラックパッド、PageUp などで、その Box の中だけをスクロールする。見出し、検索欄、知らせ、キーの説明は動かない）。
 * ほかの画面（Desktop、VS Code）は ui.key が来ないので、スタイルの一覧の行の一番上（検索欄の下）に「‹ Back」を置く。
 * body は本文の大きさ（ライセンスの画面の全文が窓に収まるかを決める。分からないときは null で、収まっていることにする）
 */
export function paneLayout(state: PaneState, list: PickerList | null, terminal: boolean, body: PaneBody | null = null): PaneLayout {
  const view = state.view
  const search = searchOf(state)
  const rows = viewRows(state, list, terminal)
  const focusKeys = rows.filter(isFocusRow).map(row => row.key)
  const title = viewTitle(view)
  // 声を入れる状態の行は、ライセンスの画面ではキーの説明のすぐ下（Enter か Esc を押した結果が、すぐ下に出る）、ほかの画面（入れ終えて移る
  // スタイルの一覧など）では見出しのすぐ下に出す
  const status = installStatus(state)
  const statusAtFoot = view.kind === 'hubLicense'
  const head = headLines(title, statusAtFoot ? [] : status)
  const lines = statusLines(state, list, rows)
  const foot = statusAtFoot ? status : []
  // ライセンスの画面の全文が窓に収まるか（ターミナルだけ測る。ほかの画面は、ボタンが全文の一番下にあるので測らない）。スクロールしない行
  // （見出しと空行、知らせ、キーの説明、その下の状態の行）は、どれも 1 行ずつ描く
  const fits = view.kind !== 'hubLicense' || !terminal || body === null || licenseFits(rows, head.length + lines.length + FOOTER_ROWS + foot.length, body)
  const focusedKind = rows[indexOfKey(rows, state.focusKey)]?.kind
  return {
    title,
    head,
    search,
    lines,
    rows,
    keys: search !== null ? [SEARCH_KEY, ...focusKeys] : focusKeys,
    footer: footer(view, focusedKind, state.focusKey === SEARCH_KEY, terminal, state.phase, state.install, !hasReadLicense(state, fits)),
    foot,
    licenseFits: fits,
  }
}

/**
 * 一覧の上の見出し。スタイルの一覧はキャラクターの名前、AivisHub の声のスタイルの一覧は声の名前、ライセンスの画面は「声の名前／スタイルの名前」。
 * キャラクターの一覧は null
 */
function viewTitle(view: PaneView): string | null {
  switch (view.kind) {
    case 'styles':
      return view.speakerName
    case 'hub':
      return view.name
    case 'hubLicense':
      return `${view.name}／${view.styleName}`
    case 'characters':
      return null
  }
}

/**
 * 今の一覧（キャラクターの一覧、スタイルの一覧、AivisHub の声のスタイルの一覧、ライセンスの画面）の全部の行。キャラクターの一覧のほかは、
 * ターミナル以外の画面では、一番上に「‹ Back」を置く
 */
export function viewRows(state: PaneState, list: PickerList | null, terminal: boolean): Row[] {
  switch (state.view.kind) {
    case 'styles':
      return styleRows(list, state.view, !terminal, state.styleQuery)
    case 'hub':
      return hubViewRows(list, state.view, !terminal, state.styleQuery)
    case 'hubLicense':
      return hubLicenseRows(list, state.view, !terminal)
    case 'characters':
      return characterRows(list, state.query)
  }
}

/**
 * 検索欄と一覧の行の間に出す知らせ（読み込み中、選んでいた声がなくなった、オフ、係のエラー、絞り込んで何もない、AivisHub の一覧のこと）。声を入れる処理の状態の行は、
 * ここでなく、ライセンスの画面ではキーの説明のすぐ下、ほかの画面では見出しのすぐ下の塊に出す（installStatus()、paneLayout()）
 */
function statusLines(state: PaneState, list: PickerList | null, rows: readonly Row[]): StatusLine[] {
  const lines: StatusLine[] = []
  if (state.line !== null) lines.push(plainLine(state.line))
  if (list === null) {
    if (state.line === null) lines.push(plainLine('Loading…'))
    return lines
  }
  if (list.lostVoice) lines.push(plainLine(list.lostVoice))
  if (!list.enabled) lines.push(plainLine('Speech: off (turns on when you pick a voice)'))
  if (state.view.kind === 'characters') {
    const hubLine = list.hub?.line ?? null
    if (hubLine !== null) lines.push(plainLine(hubLine))
  }
  // 絞り込んで、当てはまる行（声かスタイル。‹ Back は数えない）が 1 つもない
  const search = searchOf(state)
  if (search !== null && search.value.trim() !== '' && !rows.some(row => isFocusRow(row) && row.kind !== 'back')) lines.push(plainLine('No matches'))
  return lines
}

/**
 * 一番下のキーの説明（/config の「↑/↓ to navigate · Enter to open · Esc to close」と同じ形）。
 * 使うキーは、↑↓ で選ぶ、Enter で進む・決める、Esc で戻る・閉じる、だけ（← と → は何もしない）。
 * Enter は、OS の声とスタイルでは決める、キャラクター、AivisHub の声、検索欄では進む（スタイルの一覧へ、絞り込んだ一覧へ）。
 * AivisHub の声のスタイルの一覧では、Enter でライセンスの画面を開き、ライセンスの画面では、Enter で同意して入れる（Esc と Enter の来ない
 * 画面では、一番下の「Agree and install」）。入れている途中は、DL している間は Esc（か ‹ Back）でやめられ、エンジンに渡している間は
 * やめられない。スタイルの一覧で焦点が検索欄にあるとき（onSearch）は、キャラクターの一覧の検索欄と同じく、Enter で（絞り込んだ一覧へ）進む。
 * ライセンスの画面で、全文をまだ一番下まで読んでいないとき（unread。ターミナルで、全文が窓に収まらないときだけ）は、Enter で入れられない
 * ので、一番下まで読むことを案内する（READ_TO_END_HINT）
 */
function footer(
  view: PaneView,
  focusedKind: Row['kind'] | undefined,
  onSearch: boolean,
  terminal: boolean,
  phase: PaneState['phase'],
  install: PaneInstall | null = null,
  unread = false,
): string {
  // ターミナルでないとき（Desktop、VS Code）は、Esc の代わりに「‹ Back」のボタンを押す
  const escape = terminal ? 'Esc' : BACK_LABEL
  if (phase === 'saving') return 'Saving…'
  if (phase === 'installing') return install?.state === 'installing' ? 'Installing… (cannot cancel)' : `${escape} to cancel`
  const back = `${escape} to go back`
  switch (view.kind) {
    case 'styles':
      return `↑↓ to select · Enter to ${onSearch ? 'open' : 'select'} · ${back}`
    case 'hub':
      return `↑↓ to preview · Enter to ${onSearch ? 'open' : 'view license'} · ${back}`
    case 'hubLicense':
      if (unread) return `${READ_TO_END_HINT} · ${back}`
      // ターミナルでない画面は、ボタンの言葉（Agree and install）そのものを書く（「Agree and install to agree and install」と重ねない）
      return `${terminal ? 'Enter to agree and install' : INSTALL_LABEL} · ${back}`
    case 'characters':
      return `↑↓ to select · Enter to ${focusedKind === 'os' ? 'select' : 'open'} · Esc to close`
  }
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

/**
 * 見出しの頭に描く、回す印（印 1 文字と空白 1 文字）。状態の行（statusLineText()）と同じく、印を行の頭に付ける。読み込みの途中でない見出しは
 * 空（印の分の幅を空けず、見出しの文字を左に詰める）
 */
export function loadingPrefix(row: Extract<Row, { kind: 'heading' }>, tick: number): string {
  return row.isLoading ? `${spinnerFrame(tick)} ` : ''
}

/** 1 行を描く桁数（ui.render の描き方に合わせる）。焦点に入る行は、左の端に Claude Code が描く焦点の印の幅を足す */
export function rowColumns(row: Row): number {
  switch (row.kind) {
    case 'heading':
      // 回す印（読み込みの途中だけ、1 文字と空白）、名前、添える言葉（空白とかっこ）。見出しには焦点の印がない
      return displayWidth(loadingPrefix(row, 0)) + displayWidth(row.text) + (row.note !== null ? displayWidth(` (${row.note})`) : 0)
    case 'hint':
      return displayWidth(`${HINT_INDENT}${row.text}`)
    case 'text':
      // 折り返して描く。ペインの幅は、ライセンスの画面の行だけで測る（contentColumns()）
      return displayWidth(lineText(row))
    case 'speaker':
      // ✓ の幅、名前（選んでいる声は「名前 (スタイル)」）、名前と › の間、›
      return FOCUS_MARK_COLUMNS + displayWidth(NO_CHECK) + displayWidth(voiceRowName(row).name) + GAP_COLUMNS + displayWidth(MORE)
    case 'os':
      // 右の端に印がない
      return FOCUS_MARK_COLUMNS + displayWidth(NO_CHECK) + displayWidth(voiceRowName(row).name)
    case 'style':
      // 名前、名前と ✓ の間、✓（選んでいないスタイルにも、✓ の幅を取っておく）
      return FOCUS_MARK_COLUMNS + displayWidth(row.style.name) + GAP_COLUMNS + displayWidth(CHECK)
    case 'hub': {
      // ✓ の幅（AivisHub の声は選べないので、いつも空ける）、名前、名前と右の印の間、印（印と印の間は MARK_GAP）、印と › の間、›
      const marks = hubRowMarks(row).map(mark => mark.text)
      const right = marks.length === 0 ? MORE : `${marks.join(MARK_GAP)}${MARK_GAP}${MORE}`
      return FOCUS_MARK_COLUMNS + displayWidth(NO_CHECK) + displayWidth(row.voice.name) + GAP_COLUMNS + displayWidth(right)
    }
    case 'hubStyle':
      // 名前、名前と印の間、試し聞きなしの印（音声のあるスタイルにも、印の幅を取っておく）
      return FOCUS_MARK_COLUMNS + displayWidth(row.style.name) + GAP_COLUMNS + displayWidth(NO_SAMPLE)
    case 'install':
      return FOCUS_MARK_COLUMNS + displayWidth(INSTALL_LABEL)
    case 'back':
      return FOCUS_MARK_COLUMNS + displayWidth(BACK_LABEL)
  }
}

/**
 * 中身に合わせたペインの幅（$.ui.open の columns）。描く行のうち、一番広い行の桁数。
 * 開くたびと、一覧や上の知らせや今の一覧が変わるたびに決め直す。キャラクターの一覧とスタイルの一覧の行を合わせて測り、この 2 つを
 * 切り替えても幅を変えない。AivisHub の声のスタイルの一覧とライセンスの画面は、開いている間だけ、その行も測る（viewColumns()。
 * ライセンスの全文は、行が長いほど広げて読みやすくする）。絞り込みは測らない（打つたびに幅が変わらないよう、絞り込む前の全部の行で測る）。
 * Claude Code が、上限（ターミナルの幅の 45%。左の会話と入力欄が半分より狭くならない）と下限（24 桁）に収め、人がつまんで変えた幅が
 * あれば、そちらを使う
 */
export function contentColumns(state: PaneState, list: PickerList | null): number {
  const characters = characterRows(list, '')
  const texts = [
    SEARCH_PLACEHOLDER,
    STYLE_SEARCH_PLACEHOLDER,
    ...statusLines({ ...state, view: { kind: 'characters' }, query: '' }, list, characters).map(line => statusLineText(line, 0)),
    // 声を入れる処理の状態の行（ライセンスの画面ではキーの説明の下、ほかの画面では見出しの下に出す。どこに出しても同じ行）
    ...installStatus(state).map(line => statusLineText(line, 0)),
    footer({ kind: 'characters' }, 'speaker', false, true, 'open'),
    footer({ kind: 'characters' }, 'os', false, true, 'open'),
    footer({ kind: 'styles', engine: '', speakerKey: '', speakerName: '' }, 'style', false, true, 'open'),
  ]
  const widths = [...texts.map(displayWidth), ...characters.map(rowColumns), ...viewColumns(state, list)]
  for (const engine of list?.engines ?? []) {
    for (const speaker of engine.speakers) {
      // スタイルの一覧：見出し（キャラクターの名前）と、スタイルの行（ターミナルには「‹ Back」がない。絞り込む前の全部の行）。キャラクターは
      // もう分かっているので、一覧から探し直さない（styleRows() と同じ行を作り、同じ rowColumns() で測る）
      widths.push(displayWidth(speaker.name), ...speakerStyleRows(list, engine.engine, speaker, '').map(rowColumns))
    }
  }
  return Math.max(...widths)
}

/**
 * AivisHub の声の一覧を開いている間だけ測る幅（ターミナルの描き方で測る）。スタイルの一覧は、見出し、知らせ、キーの説明、スタイルの行
 * （上の大きさや要点は折り返すので測らない）。ライセンスの画面は、それに加えて全文の行。ほかの一覧では空
 */
function viewColumns(state: PaneState, list: PickerList | null): number[] {
  const view = state.view
  if (view.kind !== 'hub' && view.kind !== 'hubLicense') return []
  // 絞り込む前の全部の行で測る（打つたびに幅が変わらないよう）
  const whole = { ...state, styleQuery: '' }
  const rows = viewRows(whole, list, true)
  const measured = view.kind === 'hub' ? rows.filter(row => row.kind !== 'text') : rows
  // 見出し（この 2 つの画面では、いつも声の名前がある。型の上で null を除く）、知らせ、キーの説明
  const status = statusLines(whole, list, rows).map(line => statusLineText(line, 0))
  // ライセンスの画面は、読む前のキーの説明も測る（一番下まで読んで切り替わったときに幅を変えない）
  const unreadFooter = view.kind === 'hubLicense' ? [footer(view, undefined, false, true, 'open', null, true)] : []
  const texts = [viewTitle(view), ...status, footer(view, 'hubStyle', false, true, 'open'), ...unreadFooter].filter((text): text is string => text !== null)
  // ライセンスの画面は、入れている途中の状態の行とキーの説明も測る（入れ始めたときに幅を変えない）
  const installing = view.kind === 'hubLicense' ? installTexts(view, findHubVoice(list, view)?.size ?? 0) : []
  return [...[...texts, ...installing].map(displayWidth), ...measured.map(rowColumns)]
}

/** ライセンスの画面で、入れている途中に出す状態の行とキーの説明（幅を測るため。進み具合は、DL し終えたときの一番長いもの） */
function installTexts(view: PaneView, total: number): string[] {
  const steps: PaneInstallProgress['state'][] = ['downloading', 'verifying', 'installing']
  return steps.flatMap(state => {
    const install = { state, downloaded: total, total }
    return [...installLines(install).map(line => statusLineText(line, 0)), footer(view, undefined, false, true, 'installing', install)]
  })
}

/** 係の標準出力の切れ端を、行に分ける。rest は、まだ改行が来ていない残り（最後の改行のあと） */
export function splitLines(rest: string, text: string): { lines: string[]; rest: string } {
  const joined = rest + text
  const end = joined.lastIndexOf('\n') + 1
  return { lines: joined.slice(0, end).split('\n').filter(line => line.trim() !== ''), rest: joined.slice(end) }
}

/**
 * スクリプトが返した 1 行の JSON を読む。field の欄（答えの種類）が known のどれかのときだけ、その答えとして返す。読めないときと、
 * 知らない答えは null（係の答え、/voice-reply:toggle の結果、/voice-reply:setup の mod の形の答え）
 */
export function parseTagged<T>(text: string, field: string, known: readonly string[]): T | null {
  try {
    const value: unknown = JSON.parse(text)
    if (value === null || typeof value !== 'object' || !(field in value)) return null
    return known.includes(String((value as Record<string, unknown>)[field])) ? (value as T) : null
  } catch {
    return null
  }
}

/** 係の答えの 1 行を読む。読めないときと、知らない答えは null */
export function parseAnswer(line: string): Answer | null {
  return parseTagged<Answer>(line, 'type', ['list', 'preview', 'save', 'install', 'cleanup', 'done', 'error'])
}

/** /voice-reply:toggle の結果（1 行の JSON）を読む。読めないときと、知らない結果は null */
export function parseToggleResult(text: string): ToggleResult | null {
  return parseTagged<ToggleResult>(text, 'outcome', ['switched', 'noVoice', 'badArgument', 'failed', 'noDataDir'])
}

/** /voice-reply:toggle の結果の 1 行。切り替えたときは「Voice: on」か「Voice: off」だけにする */
export function toggleLine(result: ToggleResult): string {
  const state = result.enabled ? 'on' : 'off'
  switch (result.outcome) {
    case 'switched':
      return `Voice: ${state}`
    case 'noVoice':
      return 'Voice: on - but replies are not read, as this OS has no supported voice.'
    case 'badArgument':
      return `Voice: still ${state} - unknown option "${result.detail}". Use on, off, or no option.`
    case 'failed':
      return `Voice: still ${state} - could not switch: ${result.detail}. Try again.`
    case 'noDataDir':
      return 'Voice: could not switch - no plugin data folder. Restart Claude Code and try again.'
  }
}

/**
 * /voice-reply:toggle の処理を起動できなかった、終わるのを待ちきれなかった、答えを読めなかったときの 1 行。切り替わったあとのこともあるので、
 * 今と逆にする引数なしではなく、on か off を付けて打ち直してもらう
 */
export function toggleFailedLine(message: string): string {
  return `Voice: could not confirm the switch - ${message.replace(/[。.]$/, '')}. Run /voice-reply:toggle on or /voice-reply:toggle off.`
}

/** list の答えから、画面が持つ一覧（type を除く）。hub と lostVoice のない答え（前の版の係）は、null にする */
export function toList(answer: Extract<Answer, { type: 'list' }>): PickerList {
  return { enabled: answer.enabled, current: answer.current, engines: answer.engines, os: answer.os, hub: answer.hub ?? null, lostVoice: answer.lostVoice ?? null }
}

/**
 * 声を決めたあとに会話に出す知らせの行。ターミナルの表示の形で、英語の「見出し: 中身」と書く（声の名前は、そのまま）。
 * ターミナルは知らせの 1 行目しか描かないので、1 行ずつ別の知らせにする
 */
export function savedNotices(answer: Extract<Answer, { type: 'save' }>): string[] {
  const voice = answer.voice
  const name = voice.engine === 'os' ? (voice.osVoice ?? '') : `${voice.speakerName ?? ''} (${voice.styleName ?? ''})`
  return [`Voice: ${name}`, ...(answer.notice ? [answer.notice] : [])]
}

/** 消せなかった前の声の 1 行の終わり（次にすること。記録に残るので、次に声を決めたときに、係がもう一度消す） */
const KEPT_NEXT_STEP = 'Will retry next time you pick a voice.'

/** 消せなかった前の声の 1 行 */
function keptNotice(kept: PickerKept): string {
  const names = kept.names.join(', ')
  // エンジンが返したわけの終わりの句点は、英語の行につなぐので外す
  const detail = (kept.detail ?? '').replace(/[。.]$/, '')
  switch (kept.reason) {
    case 'unchecked':
      return `Old voices: could not check - ${detail}. ${KEPT_NEXT_STEP}`
    case 'unconfirmed':
      return `Old voices: kept ${names} - could not confirm that the new voice works. ${KEPT_NEXT_STEP}`
    case 'reading':
      return `Old voices: kept ${names} - another reply is still being read. ${KEPT_NEXT_STEP}`
    case 'failed':
      return `Old voices: could not remove ${names} - ${detail}. ${KEPT_NEXT_STEP}`
  }
}

/**
 * 声を決めたあとの片付けで、うまくいかなかったことの、会話に出す知らせの行（係の cleanup の答え）。画面はもう閉じているので、声を決めた知らせ
 * （savedNotices()）と同じく、1 行ずつ別の知らせにして会話に出す
 */
export function cleanupNotices(answer: Extract<Answer, { type: 'cleanup' }>): string[] {
  return [
    ...(answer.kept === null ? [] : [keptNotice(answer.kept)]),
    ...(answer.restartFailed === null
      ? []
      : [`Engine: could not restart ${answer.restartFailed} - it did not come back up. It starts again on your next message; if not, run /voice-reply:setup status.`]),
  ]
}

/**
 * 係が命令を受けられなかったときの 1 行の見出し（命令の type ごと）。表にない命令と、命令によらないもの（request が null）は、一覧のこと。
 * install は、この 1 行でなく、失敗の状態の行で出す（refusedInstall()）
 */
const ERROR_HEADINGS: Readonly<Record<string, string>> = { save: 'Voice' }

/** 係が命令を受けられなかったときに、画面に出す 1 行。save なら声を決められなかったこと */
export function errorLine(answer: Extract<Answer, { type: 'error' }>): string {
  return `${ERROR_HEADINGS[answer.request ?? ''] ?? 'Voice list'}: ${answer.message}`
}

/**
 * ペインを描けないときに出す 1 行（title は窓の題名。エンジンを入れる窓も使う）。わけ（$.ui.open の reason）は Claude Code の文なので、
 * そのままは出さない。no-surface で始まるのは、描く画面がつながっていないとき（claude -p、SDK）。ほかは、つないでいる画面がペインを出さないとき
 */
export function notPlacedLine(reason: string, title: string = PANE_TITLE): string {
  return reason.startsWith('no-surface') ? `${title}: cannot open without a UI (e.g. claude -p).` : `${title}: this surface cannot show panes.`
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
  return `Voice list: helper failed to start - ${message}.`
}

/** 係が done を返さずに終わったときに、画面に出す 1 行 */
export const HELPER_STOPPED_LINE = 'Voice list: helper stopped. Close and reopen.'
