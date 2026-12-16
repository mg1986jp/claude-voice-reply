/**
 * 声を選ぶ画面（hooks/voice-pane.ts）とエンジンを入れる窓（hooks/setup-pane.ts）の型の決まり。係（scripts/voice-picker.js）の答えの形と、画面が $.state に持つ値。
 * 係の命令と答えの形は、scripts/voice-picker.js の頭の説明が正本。形を変えたときは、ここと atom の shape の札も合わせて変える
 */

/** エンジンの声のスタイル（engine-voice.js の speakerList() の形） */
export type PickerStyle = { id: number; name: string }

/**
 * エンジンの声の話者（キャラクター。uuid は /speakers の speaker_uuid。エンジンの API の決まりで、必ずある）。
 * スタイルは 1 つ以上（engine-voice.js の speakerList() が、出せるスタイルのないキャラクターを出さない）
 */
export type PickerSpeaker = { uuid: string; name: string; styles: [PickerStyle, ...PickerStyle[]] }

/** 一覧の、エンジンごとの状態と声。state は係の EngineState */
export type PickerEngine = { engine: string; displayName: string; state: string; speakers: PickerSpeaker[] }

/** OS の声（voices/index.js の listOsVoices() の形） */
export type PickerOsVoice = { name: string; displayName: string; spokenName: string }

/** 選んでいる声（current-voice.json の中身。lib/voice-settings.js の readVoice() の形） */
export type PickerCurrent = {
  engine: string
  speakerUuid?: string | null
  styleId?: number | null
  speakerName?: string | null
  styleName?: string | null
  osVoice?: string | null
}

/** AivisHub の声のスタイル。id は、その声の styles の中の番号。hasSample は、この PC で鳴らせる試し聞きの音声があるか */
export type PickerHubStyle = { id: number; name: string; hasSample: boolean }

/**
 * まだ入っていない AivisHub の声（係の hub/models.js の hubVoices() の形。#68）。係が、DL された回数の多い順に並べて渡す
 *   pageUrl        AivisHub のモデルのページの URL（全文のないライセンスは、このページで読める）
 *   size           落とすファイル（AIVMX）の大きさ（バイト）
 *   licenseText    ライセンスの全文（Custom にしかない。ほかは null）
 *   nonCommercial  営利目的では使えないか。points は使うときに守ることの要点。unknownCustom は、要点の表にない Custom の声か
 *                  （係の hub/license-notes.js）
 */
export type PickerHubVoice = {
  uuid: string
  name: string
  pageUrl: string
  size: number
  version: string
  licenseType: string
  licenseText: string | null
  nonCommercial: boolean
  points: string[]
  unknownCustom: boolean
  styles: PickerHubStyle[]
}

/**
 * 一覧の AivisHub の声（/voice-reply:fullvoice のときだけ。/voice-reply:voice では null）。engine は、並べるエンジンの欄。
 * state は係の HubState（loading、ready、failed、unavailable）、line は画面に出す 1 行か null
 */
export type PickerHub = { engine: string; state: string; line: string | null; voices: PickerHubVoice[] }

/**
 * 係の list の答え（type を除いたもの）。lostVoice は、選んでいた声がエンジンからなくなり、初期の声に戻したことの 1 行（係の
 * voices/lost-voice.js）。なければ null（なくてもよい欄なので、atom の shape の札は変えない）
 */
export type PickerList = {
  enabled: boolean
  current: PickerCurrent | null
  engines: PickerEngine[]
  os: { state: string; voices: PickerOsVoice[] }
  hub: PickerHub | null
  lostVoice?: string | null
}

/**
 * 声を決めたあとに、消せなかった前の声（係の cleanup の答えの kept。hub/old-voices.js の KeptReason）。names は残した声の名前、detail は
 * 英語の詳しいわけ（unchecked と failed のときだけ。ほかは null）
 *   unchecked    エンジンが動いていないなどで、消す声があるかを確かめられなかった（names は空）
 *   unconfirmed  決めた声で読めると確かめられなかった
 *   reading      ほかのタブの読み上げが終わるのを待ちきれなかった
 *   failed       エンジンが消さなかった、つながらなかった
 */
export type PickerKept = { names: string[]; reason: 'unchecked' | 'unconfirmed' | 'reading' | 'failed'; detail: string | null }

/**
 * 試し聞きと保存で係に送る声（係の「voice の形」）。AivisHub の声は、試し聞きと入れる（install）だけ（model はモデルの UUID、
 * style は styles の中の番号）
 */
export type PickerVoice =
  | { engine: string; styleId: number }
  | { engine: 'os'; osVoice: string }
  | { engine: 'hub'; model: string; style: number }

/**
 * AivisHub の声を入れ終えたときの、焦点を置くエンジンの声（係の install の答えの installed。ライセンスの画面を開いたスタイル）
 */
export type PickerInstalled = { engine: string; speakerUuid: string; speakerName: string; styleId: number }

/**
 * 画面に出している一覧。styles は、そのキャラクターのスタイルの一覧（speakerKey は一覧の行の key）。
 * hub は、まだ入っていない AivisHub の声のスタイルの一覧（rowKey は一覧の行の key、uuid はモデルの UUID。#68）。
 * hubLicense は、そのスタイルで Enter を押して開くライセンスの画面（styleKey は、スタイルの一覧の行の key。Esc で、その行に戻る。
 * style は、そのスタイルの styles の中の番号。入れるときに係に送る）
 */
export type PaneView =
  | { kind: 'characters' }
  | { kind: 'styles'; engine: string; speakerKey: string; speakerName: string }
  | { kind: 'hub'; rowKey: string; uuid: string; name: string }
  | { kind: 'hubLicense'; rowKey: string; uuid: string; name: string; styleKey: string; styleName: string; style: number }

/**
 * AivisHub の声を入れている途中の進み具合（係の install の答え）。state は downloading（DL している）、verifying（照らしている）、
 * installing（エンジンに渡している。やめられない）。downloaded と total は、DL した量と全部の大きさ（バイト）
 */
export type PaneInstallProgress = { state: 'downloading' | 'verifying' | 'installing'; downloaded: number; total: number }

/**
 * 声を入れる処理の、一覧の上に出す状態。入れている途中は進み具合（PaneInstallProgress）で、終わったら結果を持つ
 *   installed  入れ終えた（name は声の名前）
 *   cancelled  取り消した
 *   failed     失敗した（reason は失敗の種類で、英語の状態の言葉を決める。message は、「 - 」のあとに出す英語の詳しくと、次にすること）
 * notes は、結果の下に ! の印で足す英語の 1 行（入れた記録を書けなかった、途中のファイルを消せなかったなど）
 */
export type PaneInstall =
  | PaneInstallProgress
  | { state: 'installed'; name: string; notes: string[] }
  | { state: 'cancelled'; notes: string[] }
  | { state: 'failed'; reason: string; message: string; notes: string[] }

/**
 * 画面の状態
 *   query       キャラクターの一覧の検索欄の文字
 *   styleQuery  スタイルの一覧（styles と hub）の検索欄の文字。キャラクターの一覧からスタイルの一覧を開くたびに空にする
 *   focusKey    焦点の行の key（まだ決まっていなければ null）
 *   phase       saving は、save を送って答えを待っている。installing は、install を送って、入れ終わるのを待っている（ライセンスの画面）
 *   install     声を入れる処理の状態（phase が installing の間は進み具合、終わったら結果。一覧を切り替えると null にする）
 *   line        画面の上に出す 1 行（係が答えたエラーなど）。なければ null
 *   licenseRead ライセンスの画面で、全文を一番下まで読んだか（ui.scroll で決める。ほかの画面から入り直すと消す）。この欄を足す前の版が
 *               書いた値にはないので、なくてもよい欄にし、ないときは読んでいないことにする（atom の shape を変えずに、読み込み直せる）
 */
export type PaneState = {
  view: PaneView
  query: string
  styleQuery: string
  focusKey: string | null
  phase: 'open' | 'saving' | 'installing'
  install: PaneInstall | null
  line: string | null
  licenseRead?: boolean
}

/**
 * エンジンを入れる窓（hooks/setup-pane.ts。#103）が持つ、エンジンの一覧の形。scripts/setup.js の mod の形の list の答え（ファイルの頭の説明が
 * 正本）。形を変えたときは、ここと atom の shape の札も合わせて変える
 *   status            エンジンの状態の種類（scripts/engines/setup-text.js の EngineStatus）
 *   installedVersion  起動する版（入れ替え終わるまでは古い版）。入っていなければ null
 *   update            入っている版と表の版の違い（older なら、install で表の版に入れ替える）。表の版が入っているときと、入っていないときは null
 *   port              ポートで動いているもの（running、other、none）
 *   keeper            見張り役の状態（starting、ready、stopping）。見張り役がいなければ null
 *   progress          入れている途中と、入れ替えている途中の、今の段と量。ほかは null
 *   lastRun           setup で最後に入れたときの結果。入れている途中と、まだ入れていなければ null
 *   sections          説明（お客さんが読む製品の仕様表）。見出しごとの行（scripts/engines/setup-text.js の describeSections()）
 */
export type SetupEngineStatus = 'noAsset' | 'replacing' | 'installing' | 'installed' | 'external' | 'notInstalled'
/** 説明の 1 つの見出しと、その下の行（上から） */
export type SetupSection = { heading: string; rows: SetupSpecRow[] }
/**
 * 説明の、見出しの下の 1 行
 *   item     項目名と値。values は値の行（2 行目からも、値の頭の位置から。dim は薄い色で出す行。breakAfter は、折り返すときに
 *            すぐ後ろで折り返す区切り（パスの値の / か \。区切りの間が入りきらないときだけ、幅いっぱいで折り返す）。ほかの値は null）
 *   bullet   「・」の箇条書き。lines は、その下に続ける行（「・」の後ろの位置から。bullet なら「- 」の箇条書き）
 *   text     見出しの下の文
 *   command  そのまま写して打つコマンド（1 行）
 */
export type SetupSpecRow =
  | { kind: 'item'; label: string; values: { text: string; dim: boolean; breakAfter: string | null }[] }
  | { kind: 'bullet'; text: string; lines: { text: string; bullet: boolean }[] }
  | { kind: 'text'; text: string }
  | { kind: 'command'; text: string }
/** 入れている途中の段（download、extract、waiting、start）と、DL した量と全部の大きさ（バイト）。時刻は ISO 8601 */
export type SetupStepProgress = { step: string | null; downloaded: number | null; total: number | null; startedAt: string | null; updatedAt: string | null }
export type SetupLastRun = { status: 'done' | 'failed' | 'stopped'; step: string | null; error: string | null; startedAt: string | null; finishedAt: string | null }
export type SetupEngine = {
  name: string
  displayName: string
  version: string
  status: SetupEngineStatus
  installedVersion: string | null
  update: 'older' | 'newer' | 'unknown' | null
  port: string
  keeper: string | null
  progress: SetupStepProgress | null
  lastRun: SetupLastRun | null
  sections: SetupSection[]
}

/**
 * エンジンを入れる窓の状態
 *   engines   エンジンの一覧（届くまでは null）
 *   focusKey  焦点のあるエンジンの名前（下の欄に、その説明を出す）。まだ決まっていなければ null
 *   line      一覧の上に出す ✖ の 1 行（一覧を読めなかった、打った名前のエンジンがない）。なければ null
 */
export type SetupPaneState = { engines: SetupEngine[] | null; focusKey: string | null; line: string | null }

declare module 'claude-code' {
  interface PluginState {
    /**
     * spin は、見出しと状態の行の頭で回す印の何コマ目か（hooks/voice-pane.ts の回すタイマーが書く）。setup と setupSpin は、エンジンを
     * 入れる窓の状態と、その窓で回す印の何コマ目か（hooks/setup-pane.ts）
     */
    'voice-reply': { pane: Shaped<PaneState>; list: Shaped<PickerList | null>; spin: number; setup: Shaped<SetupPaneState>; setupSpin: number }
  }
}
