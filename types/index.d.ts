/**
 * 声を選ぶ画面（hooks/voice-pane.tsx）の型の決まり。係（scripts/voice-picker.js）の答えの形と、画面が $.state に持つ値。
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

/** 係の list の答え（type を除いたもの） */
export type PickerList = {
  enabled: boolean
  current: PickerCurrent | null
  engines: PickerEngine[]
  os: { state: string; voices: PickerOsVoice[] }
}

/** 試し聞きと保存で係に送る声（係の「voice の形」） */
export type PickerVoice = { engine: string; styleId: number } | { engine: 'os'; osVoice: string }

/** 画面に出している一覧。styles は、そのキャラクターのスタイルの一覧（speakerKey は一覧の行の key） */
export type PaneView = { kind: 'characters' } | { kind: 'styles'; engine: string; speakerKey: string; speakerName: string }

/**
 * 画面の状態
 *   query       検索欄の文字
 *   focusKey    焦点の行の key（まだ決まっていなければ null）
 *   phase       saving は、save を送って答えを待っている
 *   line        画面の上に出す 1 行（係が答えたエラーなど）。なければ null
 */
export type PaneState = {
  view: PaneView
  query: string
  focusKey: string | null
  phase: 'open' | 'saving'
  line: string | null
}

declare module 'claude-code' {
  interface PluginState {
    /** spin は、見出しの横で回す印の何コマ目か（hooks/voice-pane.tsx の回すタイマーが書く） */
    'voice-reply': { pane: Shaped<PaneState>; list: Shaped<PickerList | null>; spin: number }
  }
}
