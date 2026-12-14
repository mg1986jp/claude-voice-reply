/**
 * 声: 読み上げエンジン（AivisSpeech Engine、VOICEVOX ENGINE。動いているエンジンの HTTP API で音声を作り、WAV を鳴らす）
 *
 * どのエンジンも、VOICEVOX ENGINE から派生した同じ形の API（/version、/speakers、/audio_query、/synthesis。引数も同じ）なので、
 * 読み上げの処理はこの 1 つにまとめ、エンジンごとの違いは、エンジンの表（engines/catalog.js）の voice から引く。
 * ここに、エンジンの名前で分ける書き方を入れない。
 *
 * 設定（環境変数。（接頭辞）は表の voice.envPrefix。AivisSpeech は AIVIS、VOICEVOX は VOICEVOX）:
 *   VOICE_REPLY_（接頭辞）_URL    エンジンの URL（初期値: http://127.0.0.1:（表の port））。初期値から変えているときは、
 *                               ほかの PC などのエンジンを使っているものとして、見張り役はエンジンを自動では起動しない（usesCustomUrl()）
 *   VOICE_REPLY_ENGINE_SPEED    話す速さ（speedScale。0.5〜2.0、初期値 1.4）。どのエンジンの声にも効く
 *   VOICE_REPLY_PAUSE           文と文の間（秒。0〜1.5、初期値 0.4）。各文の音声の後ろに入れる無音の長さ（postPhonemeLength）。
 *                               速さ 1.0 のときの長さで、速くすると同じ割合で短くなる（エンジンが speedScale で割って入れるため。
 *                               初期の速さ 1.4 なら約 0.29 秒）。どのエンジンの声にも効く
 *
 * 使うスタイル（選んだ声（データフォルダの current-voice.json。lib/voice-settings.js）だけで決め、環境変数では変えない。
 * #resolveStyle()。エンジンの /speakers のうち、読み上げ用の種類（SPEECH_STYLE_TYPES）のスタイルから、次の順に探す）:
 *   このエンジンの声を選んでいるとき  保存したスタイル ID、同じ話者で同じ名前のスタイル、同じ話者の最初のスタイル、
 *                                     エンジンの初期の声、読み上げ用の最初のスタイル（#38 の「設定の持ち方」の順）
 *   選んでいないとき                  エンジンの初期の声（表の voice.defaultStyleId。AivisSpeech はまお／ノーマル、VOICEVOX はずんだもん／ノーマル）、
 *                                     読み上げ用の最初のスタイル
 *   声を選ぶ画面の試し聞き            決めたスタイル ID だけ（createWithStyle()。なければ読まない）
 *
 * 声を選ぶ画面の試し聞き（createWithStyle() の options）:
 *   players             再生のプロセスを受け取り（take()）、読み終えたら返す（giveBack()）もの。試し聞きでは、1 つを使い回す
 *                       lib/spare-players.js を渡す。渡さなければ、読むたびに起動し、読み終えたら終わらせる（ONE_TIME_PLAYERS）
 *   firstSentenceCache  1 文目の WAV を取っておくもの（voices/preview-cache.js）。渡すと、1 文目は、取ってあれば作らずに鳴らし、
 *                       なければ作って取っておく。見分けに使うエンジンの版（/version）とユーザー辞書（/user_dict）を、
 *                       声の一覧（/speakers）と一緒に問い合わせる（取れないとき、声の一覧が届いてから CACHE_FACTS_GRACE_MS のうちに
 *                       届かないときは、取っておかずに作る）。canPlayAtOnce() で、取ってあるかを確かめられる
 *   activity            そのエンジンで、試し聞きの声を作っているかを数えるもの（voices/preview-prefetch.js の EngineActivity）。
 *                       作られたときに begin() し、最後の文を作り終えたとき（止められたとき、読み終えたとき、失敗したときも）に 1 回だけ end() する。
 *                       裏での用意が、試し聞きの頼みが来てから声を作り終えるまでの間は始めないため。文と文の間でエンジンが空いている間も
 *                       end() しない（その間に裏で声のモデルを読み込ませると、エンジンは読み込み終えるまでほかの問い合わせに答えず、
 *                       次の文が遅れて、試し聞きが途切れる。2026-12-10 に AivisSpeech Engine で、読み込ませている 3.3 秒の間、/speakers も待たされた）
 *
 * 声を選ぶ画面の裏での用意（voices/preview-prefetch.js）では、isLoaded()、preload()、storeFirstSentence() を使う。
 *
 * 声を選ぶ画面（voice-picker.js）には、/speakers を、キャラクターとスタイルの一覧にして出す（speakerList()、listSpeakers()）。
 *
 * 読み方:
 *   文に分け（lib/sentences.js）、1 文ずつ audio_query → synthesis で WAV を作り、一時ファイルに書いて鳴らす（lib/wav-player.js）。
 *   1 文を鳴らしている間に、次の 1 文を作る。鳴らし終えた WAV はすぐに消す。
 *   文ごとに、その文に取りかかる前に onSegment(文, この声) を呼ぶ（speak.js が、文ごとに時間の上限を測り直す）。
 *   1 文目の区切りは、声の一覧の問い合わせから 1 文目を鳴らし終えるまで。2 文目からは、前の文を鳴らし終えてから、その文を鳴らし終えるまで。
 *
 * speak() の結果（SpeakOutcome）:
 *   FINISHED             最後まで読んだ
 *   STOPPED              kill() で止められた
 *   FAILED_BEFORE_START  1 文目の音を鳴らし始める前に失敗した（まだ何も聞こえていない）。voices/index.js が OS の声で読み直す。
 *                        「鳴らし始めた」は、音を出す処理が実際に始まったこと（lib/wav-player.js の started）。
 *                        エンジンの失敗のほか、音を鳴らすプロセスを起動できない・応答しない、WAV を読み込めない、も含む
 *   FAILED               音を鳴らし始めたあとに失敗した（1 文目を鳴らしている途中、2 文目から）。そこでやめる
 *                        （次の文を作るのに失敗したときは、鳴っていた文を最後まで鳴らしてからやめる）
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { splitSentences } = require('../lib/sentences');
const { createWavPlayer } = require('../lib/wav-player');
const { getDataDir, getAudioDir } = require('../lib/paths');

/**
 * エンジンが受け付ける speedScale の範囲（AivisSpeech Engine 1.2.0 の API の説明。
 * VOICEVOX ENGINE 0.26.2 でも、0.5 と 2.0 で音声を作れることを 2026-12-03 に確かめた）
 */
const SPEED_MIN = 0.5;
const SPEED_MAX = 2.0;
/**
 * 初期の速さ。どのエンジンも同じ（初期の声どうしで、まおは 1 秒に約 8.0 文字、ずんだもんは約 8.3 文字で読む。
 * OS の声の初期の倍率 1.4 と同じ目盛り。lib/os-speed.js）
 */
const DEFAULT_SPEED = 1.4;

/**
 * 文と文の間（postPhonemeLength、秒）。各文の音声の後ろに、この長さの無音が入る。
 * エンジンは、この長さを speedScale で割って入れる（AivisSpeech Engine 1.2.0 の
 * voicevox_engine/tts_pipeline/style_bert_vits2_tts_engine.py で、無音のサンプル数を
 * 「サンプリング周波数 × postPhonemeLength ÷ speedScale」としている。VOICEVOX ENGINE 0.26.2 も同じで、
 * 2026-12-03 に、間 0 と 1.0 の WAV の長さの差が、速さ 1.0 で 1.00 秒、2.0 で 0.50 秒だった）。
 * つまり速さ 1.0 のときの長さで、速くすると同じ割合で短くなる（初期の速さ 1.4 なら 0.4 ÷ 1.4 ≒ 0.29 秒）。
 * 聞こえる間は、これに声の前後の無音と、鳴らす処理の分（約 0.1 秒）が加わる（初期の値で、見積もりは約 0.7 秒）
 */
const DEFAULT_PAUSE = 0.4;
/**
 * 文と文の間の範囲。AivisSpeech Engine 1.2.0 の API の説明（AudioQuery の postPhonemeLength）には範囲が書かれていないので、
 * AivisSpeech（エディタ）1.0.0 の「終了無音（秒）」の範囲（src/store/utility.ts の SLIDER_PARAMETERS.POST_PHONEME_LENGTH）に合わせる。
 * 負の値は、エンジンが音声を作れない（無音の長さが負になる）
 */
const PAUSE_MIN = 0;
const PAUSE_MAX = 1.5;

/**
 * 読み上げに使うスタイルの種類（/speakers の style.type）。どのエンジンも同じにする（エンジンの表には持たない）:
 *   AivisSpeech Engine 1.3.0 は、AivisHub から入れた声も含め、すべてのスタイルの種類を talk に決め打ちしている
 *     （voicevox_engine/aivm_infos_repository.py の「AivisSpeech は歌唱音声合成に対応しないので talk で固定」）
 *   VOICEVOX ENGINE 0.26.2 は、streaming_talk のスタイルが talk の機能も持つ（voicevox_engine/core/core_adapter.py の
 *     「"streaming_talk"は"talk"を包含する」）ので、streaming_talk のスタイルでも /audio_query → /synthesis で WAV を作れる
 *     （0.26.2 の声は、すべて streaming_talk）
 *   歌の種類（sing、singing_teacher、frame_decode）は、/speakers に出ない（VOICEVOX ENGINE 0.26.2 の
 *     voicevox_engine/metas/metas_store.py が、/speakers を talk と streaming_talk のスタイルだけに絞り、歌の種類は /singers に出す）。
 *     ほかのエンジンや版で出てきても、ここに入れていないので使わない
 * type がないスタイルは talk として扱う（VOICEVOX ENGINE 0.26.2 の core_adapter.py も、type がないスタイルを talk として扱う）
 */
const SPEECH_STYLE_TYPES = ['talk', 'streaming_talk'];

/**
 * エンジンが動いているかを確かめる問い合わせ（/version）を待つ上限。
 * 動いているエンジンは数ミリ秒で応答し、動いていなければ（ポートが閉じていれば）すぐに失敗する。
 * 応答が遅いのは、エンジンが起動の途中のときなど。待たずに OS の声で読む。
 */
const PROBE_TIMEOUT_MS = 1500;

/**
 * 前もって読み込む問い合わせ（/initialize_speaker）を待つ上限。2026-12-03 に、Windows 11 で AivisSpeech Engine が約 4.3 秒、
 * VOICEVOX ENGINE が約 2.1 秒かかった（Mac の VOICEVOX ENGINE は約 1.2 秒）
 */
const PRELOAD_TIMEOUT_MS = 60 * 1000;

/** 読めるかを確かめるために作る文（canSynthesize()。鳴らさない） */
const CHECK_SENTENCE = 'こんにちは。';

/** 声の一覧（/speakers）を待つ上限（声を選ぶ画面。listSpeakers()） */
const LIST_TIMEOUT_MS = 10 * 1000;

/**
 * 試し聞きの 1 文目を取ってあるかを確かめる問い合わせ（canPlayAtOnce()）を待つ上限。動いているエンジンは数ミリ秒で応答する。
 * 上限を過ぎたら、取っていないものとして扱う（声を選ぶ画面は、少し待ってから作る）
 */
const CACHE_CHECK_TIMEOUT_MS = 300;

/**
 * 取っておく声の見分けに使う問い合わせ（/version と /user_dict）を、声の一覧（/speakers）が届いてから待つ上限。動いているエンジンは数ミリ秒で応答する。
 * 上限を過ぎたら取りやめ、取っておかずに作って鳴らす（ユーザー辞書が応えないだけで、試し聞きが止まらないように）。
 * 問い合わせを出したときからではなく、声の一覧が届いてから数える。エンジンが声のモデルを読み込んでいる間は、声の一覧も待たされる
 * （2026-12-10 に AivisSpeech Engine で、読み込ませている 3.3 秒の間）ので、出したときから数えると、エンジンが忙しいだけで取っておけなくなるため
 */
const CACHE_FACTS_GRACE_MS = 300;

/** 自分の PC とみなす、エンジンの URL のホスト（isLocalEngine()） */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** 一時ファイルの WAV の名前 */
const AUDIO_FILE_PATTERN = /^[0-9a-f-]{36}\.wav$/;
/**
 * これより長く残っている WAV は片付ける（強制終了などで消せなかったもの）。
 * WAV は 1 文ぶんで、鳴らし終えたらすぐに消すので、使っている途中の WAV がこれほど長く残ることはない。
 */
const AUDIO_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * 読むたびに再生のプロセスを 1 つ起動し、読み終えたら終わらせる（ふだんの読み上げ）。
 * 読み終える前に止めたときも、音を止めてから（player.stop()）、ここで終わらせる
 */
const ONE_TIME_PLAYERS = Object.freeze({ take: () => createWavPlayer(), giveBack: (player) => player.close() });

const SpeakOutcome = Object.freeze({
  FINISHED: 'finished',
  STOPPED: 'stopped',
  FAILED_BEFORE_START: 'failed-before-start',
  FAILED: 'failed',
});

/** speedScale。SPEED_MIN〜SPEED_MAX の数でなければ初期値を使う（設定がないときは NaN になり、初期値を使う） */
function parseSpeed(value) {
  const speed = Number.parseFloat(value);
  return Number.isFinite(speed) && speed >= SPEED_MIN && speed <= SPEED_MAX ? speed : DEFAULT_SPEED;
}

/** 文と文の間（秒）。PAUSE_MIN〜PAUSE_MAX の数でなければ初期値を使う（設定がないときは NaN になり、初期値を使う） */
function parsePause(value) {
  const pause = Number.parseFloat(value);
  return Number.isFinite(pause) && pause >= PAUSE_MIN && pause <= PAUSE_MAX ? pause : DEFAULT_PAUSE;
}

/** エンジンの URL（末尾の / を除く）。http か https の URL でなければ初期値を使う（設定がないときは URL として読めず、初期値を使う） */
function parseUrl(value, defaultUrl) {
  try {
    const { protocol } = new URL(value);
    if (protocol === 'http:' || protocol === 'https:') return value.replace(/\/+$/, '');
  } catch {
    // URL として読めないときは初期値を使う
  }
  return defaultUrl;
}

/**
 * speedScale から、1 秒に読む文字数を見積もる（measuredSpeeds は表の voice.measuredSpeeds）。測った値の間は直線でつなぐ。
 * 測った範囲の外は、上限が短くなる向き（実際より速い見積もり）にずれないようにする:
 *   遅い側（一番遅い測った速さより下）: その値から speedScale に比例して下げる。実際は比例するほど遅くならない
 *                                     （速さによらない無音などがあるため）ので、見積もりは実際より遅くなり、上限は長くなる向きにずれる
 *   速い側（一番速い測った速さより上）: その値で頭打ちにする。実際はそれより速いので、上限は長くなる向きにずれる
 * 測った値の間は、直線でつなぐ。まおは速さが上がるほど伸びが鈍る形なので、少し遅めの見積もりになる
 * （ずんだもんは、ほぼ直線で伸びるので、測ったすべての速さを表に入れてある）。
 */
function estimateCharsPerSecond(measuredSpeeds, speed) {
  const [slowestSpeed, slowestRate] = measuredSpeeds[0];
  const [fastestSpeed, fastestRate] = measuredSpeeds[measuredSpeeds.length - 1];
  if (speed <= slowestSpeed) return (slowestRate * speed) / slowestSpeed;
  if (speed >= fastestSpeed) return fastestRate;
  const upper = measuredSpeeds.findIndex(([measured]) => measured >= speed);
  const [lowSpeed, lowRate] = measuredSpeeds[upper - 1];
  const [highSpeed, highRate] = measuredSpeeds[upper];
  return lowRate + ((highRate - lowRate) * (speed - lowSpeed)) / (highSpeed - lowSpeed);
}

/** 配列ならそのまま、そうでなければ空の配列（/speakers の中身の形が思いがけないとき） */
function arrayOrEmpty(value) {
  return Array.isArray(value) ? value : [];
}

/** 話者（/speakers の 1 つ）のスタイルのうち、読み上げに使えるもの（SPEECH_STYLE_TYPES の種類で、ID が整数のもの）。type がないスタイルは talk として扱う */
function usableStyles(speaker) {
  return arrayOrEmpty(speaker?.styles).filter(
    (style) => Number.isSafeInteger(style?.id) && SPEECH_STYLE_TYPES.includes(style.type ?? 'talk'),
  );
}

/**
 * エンジンの声の一覧（/speakers）のうち、読み上げに使えるスタイル（usableStyles()）を、並んでいる順に返す
 * @returns {{ id: number, name: unknown, speakerUuid: unknown, speakerName: unknown }[]}
 */
function speechStyles(speakers) {
  return arrayOrEmpty(speakers).flatMap((speaker) =>
    usableStyles(speaker).map((style) => ({ id: style.id, name: style.name, speakerUuid: speaker.speaker_uuid, speakerName: speaker.name })),
  );
}

/** 声の一覧（/speakers）で、そのスタイル ID を持つ話者の版（version。AivisSpeech Engine では声のモデルの版）。なければ null */
function speakerVersionOf(speakers, styleId) {
  const speaker = arrayOrEmpty(speakers).find((item) => usableStyles(item).some((style) => style.id === styleId));
  return speaker?.version ?? null;
}

/**
 * エンジンの声の一覧（/speakers）を、声を選ぶ画面に出す形（キャラクターごとに、そのスタイルを並べたもの）にする。並びはエンジンが返した順。
 * スタイルは、読み上げに使えるもの（usableStyles()）で、名前が文字列のものだけを出す。名前か UUID（speaker_uuid。画面がキャラクターを
 * 見分ける key で、選んだ声の speakerUuid）が文字列でないキャラクターと、出せるスタイルが 1 つもないキャラクター（歌だけの声など）は
 * 出さない（画面に名前を出せず、見分けられず、選んでも読めないため）。名前と UUID は、エンジンの API の決まり（AivisSpeech Engine と
 * VOICEVOX ENGINE の OpenAPI の Speaker）で、どちらも必ずある文字列
 * @returns {{ uuid: string, name: string, styles: { id: number, name: string }[] }[]}
 */
function speakerList(speakers) {
  return arrayOrEmpty(speakers)
    .map((speaker) => ({
      uuid: speaker?.speaker_uuid,
      name: speaker?.name,
      styles: usableStyles(speaker)
        .filter((style) => typeof style.name === 'string')
        .map((style) => ({ id: style.id, name: style.name })),
    }))
    .filter((speaker) => typeof speaker.uuid === 'string' && typeof speaker.name === 'string' && speaker.styles.length > 0);
}

/**
 * 使うスタイルの探し方（上から順に試し、最初に見つかったものを使う）。どれも、読み上げに使えるスタイルの並びを受け取り、
 * 見つかったスタイルか undefined を返す
 * @param {object} voice        表の voice
 * @param {object|null} saved  選んだ声（このエンジンの声を選んでいないときは null）
 */
function styleChoices(voice, saved) {
  const byId = (id) => (styles) => styles.find((style) => style.id === id);
  const fallbacks = [byId(voice.defaultStyleId), (styles) => styles[0]];
  if (saved === null) return fallbacks;
  const sameSpeaker = (style) => saved.speakerUuid !== null && style.speakerUuid === saved.speakerUuid;
  return [
    byId(saved.styleId),
    (styles) => styles.find((style) => sameSpeaker(style) && saved.styleName !== null && style.name === saved.styleName),
    (styles) => styles.find(sameSpeaker),
    ...fallbacks,
  ];
}

/** 探し方（styleChoices() が返すもの）を上から順に試し、最初に見つかったスタイルを返す。どれでも見つからなければ undefined */
function findStyle(choices, styles) {
  for (const choose of choices) {
    const style = choose(styles);
    if (style !== undefined) return style;
  }
  return undefined;
}

/** 文字列ならそのまま、そうでなければ null */
function textOrNull(value) {
  return typeof value === 'string' ? value : null;
}

/**
 * エンジンの初期の声を、current-voice.json に書く形（lib/voice-settings.js）で返す。setup でエンジンを入れたときに、
 * まだ声を選んでいない人の current-voice.json に書く（setup-worker.js）。
 * 声を選んでいないときに読むスタイル（表の voice.defaultStyleId、なければ読み上げ用の最初のスタイル）を、
 * 入れたエンジンの声の一覧（/speakers）から引く。読み上げに使えるスタイルが 1 つもなければ null
 */
function defaultVoice(engine, speakers) {
  const style = findStyle(styleChoices(engine.voice, null), speechStyles(speakers));
  if (style === undefined) return null;
  return {
    engine: engine.name,
    speakerUuid: textOrNull(style.speakerUuid),
    styleId: style.id,
    speakerName: textOrNull(style.speakerName),
    styleName: textOrNull(style.name),
  };
}

/**
 * 選んだ声（current-voice.json の中身）を、声の一覧（/speakers の中身）から引き直す。保存したスタイルがなければ、読み上げと同じ順
 * （styleChoices()。同じ話者で同じ名前のスタイル、同じ話者の最初のスタイル、エンジンの初期の声、読み上げ用の最初のスタイル）に探す。
 * エンジンを新しい版に入れ替えたときに、読み上げがどの声で読むかを知らせるために使う（engines/replacer.js。current-voice.json は書き換えない）。
 * 読み上げに使えるスタイルが 1 つもなければ null
 */
function resolveSavedStyle(engine, saved, speakers) {
  return findStyle(styleChoices(engine.voice, saved), speechStyles(speakers)) ?? null;
}

/** 中身の sha256（16 進） */
function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** 鳴らし終えた（鳴らさなかった）文の WAV を消す。取ってある 1 文目（stored）は消さない */
function discard(prepared) {
  if (!prepared.stored) removeFile(prepared.file);
}

/** ファイルを消す。既に無い場合などは無視する */
function removeFile(file) {
  if (file === undefined) return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 鳴らしている途中で消せないときなどは、あとで AUDIO_MAX_AGE_MS を過ぎてから片付ける
  }
}

/** エンジンでの読み上げ */
class EngineVoice {
  #engine;
  #baseUrl;
  #choices;
  #speed;
  #pause;
  #audioDir;
  #players;
  #cache;
  #activity;
  #onSpeakers;
  /** activity に begin() したまま、まだ end() していないか */
  #reserved = false;
  #abort = null;
  /** 読んでいる間だけ持つ、再生のプロセス（読んでいなければ null） */
  #player = null;
  #killed = false;
  /** speak() で音を鳴らし始めたか（一度鳴らし始めたら、あとの文で失敗しても true のまま） */
  #started = false;

  constructor({ engine, baseUrl, choices, speed, pause, audioDir, players = ONE_TIME_PLAYERS, firstSentenceCache = null, activity = null, onSpeakers = () => {} }) {
    this.#engine = engine;
    this.#baseUrl = baseUrl;
    this.#choices = choices;
    this.#speed = speed;
    this.#pause = pause;
    this.#audioDir = audioDir;
    this.#players = players;
    this.#cache = firstSentenceCache;
    this.#activity = activity;
    this.#onSpeakers = onSpeakers;
    if (activity !== null) {
      activity.begin();
      this.#reserved = true;
    }
  }

  /** エンジンが PROBE_TIMEOUT_MS のうちに応答するか（voices/index.js が、どの声で読むかを決めるのに使う） */
  async isAvailable() {
    try {
      const response = await fetch(`${this.#baseUrl}/version`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      await response.arrayBuffer();
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * 文ごとに作って、順に鳴らす。どんなときも reject せず、SpeakOutcome のどれかで resolve する
   * @param {string} text                                     読む文章
   * @param {{ onSegment?: (segment: string, voice: EngineVoice) => void }} options
   */
  async speak(text, { onSegment = () => {} } = {}) {
    const sentences = splitSentences(text);
    if (sentences.length === 0) return SpeakOutcome.FINISHED;
    if (this.#killed) return SpeakOutcome.STOPPED; // 読み始める前に止められていた
    const abort = new AbortController();
    const player = this.#players.take();
    this.#abort = abort;
    this.#player = player;
    this.#removeStaleAudio();

    let next = null; // 作っている途中の、次の文（#prepare() の Promise）
    this.#started = false;
    const failed = () => (this.#started ? SpeakOutcome.FAILED : SpeakOutcome.FAILED_BEFORE_START);
    try {
      onSegment(sentences[0], this);
      const target = await this.#resolveTarget(abort.signal);
      next = this.#releaseAfter(sentences.length === 1, this.#prepareFirst(sentences[0], target, abort.signal));
      for (let i = 0; i < sentences.length; i++) {
        if (i > 0) onSegment(sentences[i], this);
        const prepared = await next;
        next = null;
        if (this.#killed) {
          discard(prepared);
          return SpeakOutcome.STOPPED;
        }
        if (prepared.error) return failed();
        // この文を鳴らしている間に、次の文を作る
        if (i + 1 < sentences.length) {
          next = this.#releaseAfter(i + 1 === sentences.length - 1, this.#prepare(sentences[i + 1], target.styleId, abort.signal));
        }
        const { played, started } = await player.play(prepared.file);
        this.#started ||= started;
        discard(prepared);
        if (this.#killed) return SpeakOutcome.STOPPED;
        if (!played) return failed();
      }
    } catch {
      // 声の一覧を取れなかったときなど
      return this.#killed ? SpeakOutcome.STOPPED : failed();
    } finally {
      this.#release();
      abort.abort();
      // 返したあとは、ほかの声が使うことがあるので、あとから来た kill() で止めないよう手放す
      this.#player = null;
      this.#players.giveBack(player);
      // 作りかけの文は、取りやめたあとに終わるのを待ってから、できていた WAV を消す（#prepare() と #prepareFirst() は reject しない）
      if (next !== null) discard(await next);
    }
    return SpeakOutcome.FINISHED;
  }

  /**
   * 最後の speak() で、音を鳴らし始めたか（声を選ぶ画面の試し聞きで、止めたのが鳴り始める前か後かを見分ける）。
   * 合成の途中や、鳴らす準備の途中で止めたときは false
   */
  get started() {
    return this.#started;
  }

  /**
   * 1 文目を、作らずにすぐ鳴らせるか（試し聞きの 1 文目を取ってあるか。firstSentenceCache を渡していなければ false）。
   * 声を選ぶ画面が、待たずに読み始めるかを決めるのに使う。CACHE_CHECK_TIMEOUT_MS のうちに確かめられなければ false。reject しない
   */
  async canPlayAtOnce(text) {
    const sentence = splitSentences(text)[0];
    if (this.#cache === null || sentence === undefined) return false;
    try {
      const key = (await this.#resolveTarget(AbortSignal.timeout(CACHE_CHECK_TIMEOUT_MS))).cacheKey(sentence);
      return key !== null && this.#cache.has(key);
    } catch {
      return false;
    }
  }

  /** 読み上げを即座に止める（鳴っている音を止め、作りかけの文の HTTP の要求を取りやめる。再生のプロセスは、speak() の終わりに返す） */
  kill() {
    this.#release();
    this.#killed = true;
    this.#abort?.abort();
    this.#player?.stop();
  }

  /**
   * 使うスタイルの声を、エンジンに前もって読み込ませる（/initialize_speaker）。読み込めたら true。reject しない。
   * 見張り役（engines/keeper.js）が、エンジンを起動したあとに呼ぶ。エンジンは、声のモデルを初めて使うときに読み込むので、
   * 読み込ませておかないと、1 文目に時間がかかる（Mac の VOICEVOX ENGINE で、1 文目が 1.85 秒から 0.47 秒になった。
   * Windows 11 では、VOICEVOX ENGINE が 3.3〜3.6 秒から 1.3〜1.5 秒に、AivisSpeech Engine が 6.6 秒から 1.6 秒になった）。
   * どのエンジンも、VOICEVOX ENGINE から派生した同じ API なので、エンジンの名前で分けずに呼ぶ。
   * skip_reinit=true で、もう読み込んである声は読み込み直さない
   */
  async preload() {
    const signal = AbortSignal.timeout(PRELOAD_TIMEOUT_MS);
    try {
      const styleId = await this.#resolveStyle(signal);
      const url = `${this.#baseUrl}/initialize_speaker?speaker=${styleId}&skip_reinit=true`;
      await (await this.#request(url, { method: 'POST', signal })).arrayBuffer();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 使うスタイルの声のモデルを、エンジンが読み込んであるか（/is_initialized_speaker）。確かめられなければ null。reject しない
   */
  async isLoaded() {
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
    try {
      const styleId = await this.#resolveStyle(signal);
      const response = await this.#request(`${this.#baseUrl}/is_initialized_speaker?speaker=${styleId}`, { signal });
      const loaded = await response.json();
      return typeof loaded === 'boolean' ? loaded : null;
    } catch {
      return null;
    }
  }

  /**
   * 使うスタイルで短い文を作ってみて、読めるかを確かめる（鳴らさない。声を選ぶ画面が、前に入れた声を消す前に呼ぶ。hub/old-voices.js）。
   * モデルを読み込めるだけでなく、WAV ができたときだけ true。reject しない
   */
  async canSynthesize() {
    const signal = AbortSignal.timeout(PRELOAD_TIMEOUT_MS);
    try {
      const prepared = await this.#prepare(CHECK_SENTENCE, await this.#resolveStyle(signal), signal);
      discard(prepared);
      return prepared.error === undefined;
    } catch {
      return false;
    }
  }

  /**
   * text の 1 文目を作って、取っておく（声を選ぶ画面の裏での用意。鳴らさない）。もう取ってあれば作らない。
   * 取ってある（取っておけた）なら true。firstSentenceCache を渡していないとき、取っておく見分けを決められないとき
   * （エンジンの版かユーザー辞書を取れない）、作れなかったときは false。reject しない
   */
  async storeFirstSentence(text) {
    const sentence = splitSentences(text)[0];
    if (this.#cache === null || sentence === undefined) return false;
    try {
      const signal = AbortSignal.timeout(PRELOAD_TIMEOUT_MS);
      const target = await this.#resolveTarget(signal);
      const key = target.cacheKey(sentence);
      if (key === null) return false;
      if (this.#cache.has(key)) return true;
      const prepared = await this.#prepare(sentence, target.styleId, signal);
      if (prepared.wav === undefined) return false;
      discard(prepared);
      this.#cache.save(key, prepared.wav);
      return this.#cache.has(key);
    } catch {
      return false;
    }
  }

  /**
   * 声を選ぶ画面に出す、声の一覧（/speakers を speakerList() の形にしたもの）。LIST_TIMEOUT_MS のうちに取れなければ null。reject しない
   */
  async listSpeakers() {
    try {
      const response = await this.#request(`${this.#baseUrl}/speakers`, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      const speakers = await response.json();
      this.#onSpeakers(speakers);
      return speakerList(speakers);
    } catch {
      return null;
    }
  }

  /** 1 秒に読む文字数（speedScale から見積もる）。エンジンの初期の声で測った値なので、ほかの声では実際の速さとずれることがある */
  charsPerSecond() {
    return estimateCharsPerSecond(this.#engine.voice.measuredSpeeds, this.#speed);
  }

  /**
   * HTTP の要求を送る。応答が 2xx でなければ例外を投げる。
   * 失敗の応答の本文は読まない（speak() の終わりに AbortController で要求ごと取りやめるので、接続は残らない）
   */
  async #request(url, init) {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`${this.#engine.displayName} が ${response.status} を返した`);
    return response;
  }

  /** 使うスタイル ID を決める（探す順は、ファイルの頭の説明を参照） */
  async #resolveStyle(signal) {
    return (await this.#resolveTarget(signal)).styleId;
  }

  /**
   * 読む声を決める。styleId は使うスタイル ID。cacheKey(文) は、その文を取っておくときの見分け（voices/preview-cache.js の key）で、
   * firstSentenceCache を渡していないときと、エンジンの版かユーザー辞書を取れなかったときは null を返す
   */
  async #resolveTarget(signal) {
    // 見分けの問い合わせは、声の一覧と並べて出し、声の一覧が届いてから CACHE_FACTS_GRACE_MS のうちに届かなければ取りやめる
    const late = new AbortController();
    const asking = this.#cache === null ? Promise.resolve(null) : this.#cacheFacts(AbortSignal.any([signal, late.signal]));
    let timer = null;
    let speakers;
    let facts;
    try {
      speakers = await this.#request(`${this.#baseUrl}/speakers`, { signal }).then((response) => response.json());
      timer = setTimeout(() => late.abort(), CACHE_FACTS_GRACE_MS);
      facts = await asking;
    } finally {
      clearTimeout(timer);
      // 声の一覧を取れなかったときも、見分けの問い合わせを残さない
      late.abort();
    }
    this.#onSpeakers(speakers);
    const style = findStyle(this.#choices, speechStyles(speakers));
    if (style === undefined) throw new Error(`${this.#engine.displayName} に、読み上げに使える声が 1 つもない`);
    return {
      styleId: style.id,
      cacheKey: (text) =>
        facts === null
          ? null
          : {
              engine: this.#engine.name,
              engineVersion: facts.version,
              speakerUuid: style.speakerUuid,
              modelVersion: speakerVersionOf(speakers, style.id),
              styleId: style.id,
              speed: this.#speed,
              pause: this.#pause,
              dictionary: facts.dictionary,
              text,
            },
    };
  }

  /** 取っておく声の見分けに使う、エンジンの版（/version）とユーザー辞書（/user_dict）の sha256。取れなければ null。reject しない */
  async #cacheFacts(signal) {
    try {
      const [version, dictionary] = await Promise.all([
        this.#request(`${this.#baseUrl}/version`, { signal }).then((response) => response.json()),
        this.#request(`${this.#baseUrl}/user_dict`, { signal }).then((response) => response.text()),
      ]);
      return typeof version === 'string' ? { version, dictionary: sha256(dictionary) } : null;
    } catch {
      return null;
    }
  }

  /**
   * 1 文目を用意する。取ってあれば、その WAV を（stored として。鳴らしたあとも消さない）。なければ作り（#prepare()）、取っておく。
   * 取っておくのは、鳴らす処理を待たせないよう、あとで（setImmediate）する。reject しない
   */
  async #prepareFirst(sentence, target, signal) {
    const key = this.#cache === null ? null : target.cacheKey(sentence);
    if (key !== null) {
      const file = this.#cache.find(key);
      if (file !== null) return { file, stored: true };
    }
    const prepared = await this.#prepare(sentence, target.styleId, signal);
    if (key !== null && prepared.wav !== undefined) setImmediate(() => this.#cache.save(key, prepared.wav));
    return prepared;
  }

  /**
   * 1 文の WAV を作り、一時ファイルに書く。reject せず、{ file, wav（中身） } か { error } で resolve する
   * （次の文は、前の文を鳴らしている間に作る。失敗が鳴らし終える前に起きても、未処理の reject にしないため）
   */
  async #prepare(sentence, styleId, signal) {
    try {
      const queryUrl = `${this.#baseUrl}/audio_query?speaker=${styleId}&text=${encodeURIComponent(sentence)}`;
      const query = await (await this.#request(queryUrl, { method: 'POST', signal })).json();
      query.speedScale = this.#speed;
      query.postPhonemeLength = this.#pause;
      const synthesis = await this.#request(`${this.#baseUrl}/synthesis?speaker=${styleId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(query),
        signal,
      });
      const wav = Buffer.from(await synthesis.arrayBuffer());
      fs.mkdirSync(this.#audioDir, { recursive: true });
      const file = path.join(this.#audioDir, `${crypto.randomUUID()}.wav`);
      fs.writeFileSync(file, wav);
      return { file, wav };
    } catch (error) {
      return { error };
    }
  }

  /**
   * 最後の文（last が true）なら、作り終えたときに activity に知らせる（作り終えるのは、前の文を鳴らしている途中のことが多い。
   * 鳴らし始めるまで待たずに知らせ、裏での用意を早く始めさせる）。preparing は #prepare() か #prepareFirst() の Promise（reject しない）
   */
  #releaseAfter(last, preparing) {
    if (!last) return preparing;
    return preparing.then((prepared) => {
      this.#release();
      return prepared;
    });
  }

  /** activity に、試し聞きの声を作り終えたと知らせる（1 回だけ。activity を渡していなければ何もしない） */
  #release() {
    if (!this.#reserved) return;
    this.#reserved = false;
    this.#activity.end();
  }

  /** 強制終了などで消せずに残った、古い WAV を片付ける */
  #removeStaleAudio() {
    let names;
    try {
      names = fs.readdirSync(this.#audioDir);
    } catch {
      return;
    }
    const now = Date.now();
    for (const name of names.filter((entry) => AUDIO_FILE_PATTERN.test(entry))) {
      const file = path.join(this.#audioDir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > AUDIO_MAX_AGE_MS) fs.rmSync(file, { force: true });
      } catch {
        // 消されたばかりなどは無視する
      }
    }
  }
}

/** エンジンの URL の初期値（自分の PC の、表のポート） */
function defaultUrl(engine) {
  return `http://127.0.0.1:${engine.port}`;
}

/** 使うエンジンの URL（末尾の / を除く）。環境変数（VOICE_REPLY_（接頭辞）_URL）で変えていれば、その URL */
function engineUrlOf(engine, env) {
  return parseUrl(env[`VOICE_REPLY_${engine.voice.envPrefix}_URL`], defaultUrl(engine));
}

/**
 * エンジンの URL が、自分の PC（127.0.0.1 か localhost）か。声を入れる、消す、なくなった声を初期の声に戻すのは、自分の PC のエンジンだけにする
 * （環境変数で、ほかの PC のエンジンにしているときは、その PC に入っている声を、このプラグインの都合で変えないため。#68）
 */
function isLocalEngine(engine, env) {
  return LOCAL_HOSTS.has(new URL(engineUrlOf(engine, env)).hostname);
}

/** 環境変数（VOICE_REPLY_（接頭辞）_URL）で、エンジンの URL を初期値から変えているか */
function usesCustomUrl(engine, env) {
  return engineUrlOf(engine, env) !== defaultUrl(engine);
}

/**
 * エンジンの表の 1 つ（voice を持つもの）と、選んだ声から作る。URL、速さ、文と文の間は、環境変数の設定を使う
 * @param {object} engine       エンジンの表（engines/catalog.js）の 1 つ
 * @param {object|null} saved  選んだ声（lib/voice-settings.js の readVoice()）。ほかのエンジンの声のときは使わない
 * @param {{ onSpeakers?: (speakers: unknown) => void }} [options]  onSpeakers は、エンジンの声の一覧（/speakers の中身）を取るたびに、
 *                             使うスタイルを決める前に呼ぶ（選んだ声がなくなったことに気づくため。voices/lost-voice.js。例外を投げないこと）
 */
function create(engine, env, saved = null, options = {}) {
  return build(engine, env, styleChoices(engine.voice, saved?.engine === engine.name ? saved : null), options);
}

/**
 * スタイルを決めて作る（声を選ぶ画面の試し聞き）。そのスタイル ID だけで読む（選んだ声は見ない）。
 * エンジンにそのスタイルがなければ、ほかのスタイルで読まずに失敗する（試し聞きで、選んだものと違う声を聞かせないため）。
 * URL、速さ、文と文の間は、環境変数の設定を使う。options は、ファイルの頭の「声を選ぶ画面の試し聞き」
 * @param {{ players?: { take: () => object, giveBack: (player: object) => void }, firstSentenceCache?: object|null, activity?: object|null }} [options]
 */
function createWithStyle(engine, env, styleId, options = {}) {
  return build(engine, env, [(styles) => styles.find((style) => style.id === styleId)], options);
}

/** 使うスタイルの探し方（choices）を決めて作る（create() と createWithStyle() の中身） */
function build(engine, env, choices, { players, firstSentenceCache, activity, onSpeakers }) {
  const dataDir = getDataDir(env);
  return new EngineVoice({
    engine,
    baseUrl: engineUrlOf(engine, env),
    choices,
    speed: parseSpeed(env.VOICE_REPLY_ENGINE_SPEED),
    pause: parsePause(env.VOICE_REPLY_PAUSE),
    audioDir: dataDir ? getAudioDir(dataDir) : path.join(os.tmpdir(), 'voice-reply-audio'),
    players,
    firstSentenceCache,
    activity,
    onSpeakers,
  });
}

module.exports = { create, createWithStyle, speakerList, defaultVoice, resolveSavedStyle, usesCustomUrl, engineUrlOf, isLocalEngine, SpeakOutcome };
