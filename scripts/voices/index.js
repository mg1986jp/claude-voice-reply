/**
 * 声（読み上げエンジン）の選択
 *
 * 声ごとに1つのファイルに分けている。どのファイルも create(env) で次の2つを持つものを返す:
 *   speak(text, { onSegment }): Promise  読み終わったら（失敗しても）resolve する。
 *                               読む区切りごとに、その区切りに取りかかる前に onSegment(区切りの文章, その区切りを読む声) を呼ぶ
 *                               （OS の声は全体を1つの区切りにし、エンジンの声は文ごとに区切る。
 *                                speak.js は、区切りごとに読み上げの時間の上限を測り直す）
 *   kill(): void                読み上げを即座に止める（自分の子プロセスだけを止める。シグナルを受けたとき、
 *                               同じタブの新しい返事が来たとき、ロックを失ったとき、時間の上限を超えたときに使う）
 * 次の1つは、持っていれば使う:
 *   charsPerSecond(): number    1 秒に読む文字数（声と速さの設定から見積もる）。読み上げの時間の上限を決めるのに使う。
 *                               持たない声では、時間の上限を設けない
 *
 * どの声で読むか（環境変数 VOICE_REPLY_ENGINE）:
 *   auto（初期値）  選んだ声（データフォルダの current-voice.json。lib/voice-settings.js）のエンジンの声。OS の声を選んでいれば OS の声。
 *                   声を選んでいないとき（選んだエンジンが表にないときも）は、DEFAULT_VOICE_ENGINE（AivisSpeech Engine）で同じように決める。
 *                   setup で入れたエンジンは、見張り役（engines/keeper.js）が動かしている。止まっていれば起動し、起動の途中なら、
 *                   表の startWaitSeconds まで待つ（prepareVoice()）。動いていればその声、上限を超えたら OS の声（見張り役は起動を続ける）。
 *                   見張り役のいないエンジン（利用者が起動したもの、自動では起動できないもの）は、短い時間で応答すればその声、
 *                   応答しなければ OS の声。
 *                   エンジンの声が 1 文目の音を鳴らし始める前に失敗したら（音を鳴らすプロセスを起動できない、WAV を読み込めないときも）、
 *                   OS の声で全部読む。音を鳴らし始めたあとに失敗したら、そこでやめる
 *   エンジンの名前  いつもそのエンジンの声（エンジンの表 engines/catalog.js の name。aivisspeech、voicevox）。
 *                   setup で入れたエンジンなら、auto と同じく起動し、起動の途中なら待つ。そのあとは、エンジンが動いているかを確かめず、
 *                   失敗しても OS の声に切り替えない（読まない）。#29 で声を選ぶ画面を作るときに、この設定はなくす
 *   os              いつも OS の声（Mac は say、Windows は SAPI の声）
 *   これ以外の値は auto として扱う。
 * VOICE_REPLY_ENGINE が auto でないときは、選んだ声のエンジンより先に効く（選んだ声のスタイルは、同じエンジンのときだけ使う）。
 *
 * エンジンの声は、どのエンジンも voices/engine-voice.js で読む（エンジンごとの違いは表から引く）。エンジンを足すときは、表に足す。
 * OS の声を足すときは、このフォルダにファイルを足して、getOsVoice() で選べるようにする。
 */
'use strict';

const macSay = require('./mac-say');
const windowsSapi = require('./windows-sapi');
const engineVoice = require('./engine-voice');
const { ENGINES, DEFAULT_VOICE_ENGINE, findEngine } = require('../engines/catalog');
const { KeeperState } = require('../engines/keeper');
const { ORPHAN_WAIT_MS, holdEngine, releaseOthers, sweepOrphans } = require('../engines/keeper-client');
const { getDataDir } = require('../lib/paths');
const { readVoice } = require('../lib/voice-settings');

/** VOICE_REPLY_ENGINE に書ける値 */
const CHOICES = ['auto', 'os', ...ENGINES.map((engine) => engine.name)];

/** VOICE_REPLY_ENGINE の値。決まりに合わなければ auto */
function parseEngine(value) {
  const engine = (value ?? '').trim().toLowerCase();
  return CHOICES.includes(engine) ? engine : 'auto';
}

/**
 * エンジンの声で読み、1 文目の音を鳴らし始める前に失敗したら（エンジンの声の結果が FAILED_BEFORE_START）、OS の声で全部読み直す。
 * 音を鳴らし始めたあとに失敗したときは、読み直さずにそこでやめる（同じところを2回聞かせないため）。
 *
 * kill() は、そのときに読んでいる方の声を止める。エンジンの声を止めたあとは、その結果は STOPPED になるので、
 * OS の声に切り替わることはない。OS の声に切り替えるときは、切り替えと読み始めを続けて行う（その間に kill() は入らない）。
 */
class EngineVoiceWithFallback {
  #engineVoice;
  #osVoice;
  #current;

  constructor(voice, osVoice) {
    this.#engineVoice = voice;
    this.#osVoice = osVoice;
    this.#current = voice;
  }

  async speak(text, options) {
    const outcome = await this.#engineVoice.speak(text, options);
    if (outcome !== engineVoice.SpeakOutcome.FAILED_BEFORE_START) return;
    this.#current = this.#osVoice;
    await this.#osVoice.speak(text, options);
  }

  kill() {
    this.#current.kill();
  }
}

/**
 * 実行中の OS の声を返す。対応していない OS では null。
 * 読み上げが動く OS かどうか（エンジンの声の音を鳴らせるのも同じ OS だけ）を確かめるのにも使う。
 * @param {string|null} savedName  選んだ OS の声の名前（current-voice.json の osVoice）。環境変数のほうが先に効く
 */
function getOsVoice(env = process.env, savedName = null) {
  switch (process.platform) {
    case 'darwin':
      return macSay.create(env, savedName);
    case 'win32':
      return windowsSapi.create(env, savedName);
    default:
      return null;
  }
}

/**
 * 名前を決めた OS の声（声を選ぶ画面の試し聞き。環境変数の声の設定は見ない）。対応していない OS では null
 * @param {string} name  声の名前（listOsVoices() の name）
 */
function namedOsVoice(env, name) {
  switch (process.platform) {
    case 'darwin':
      return macSay.createNamed(env, name);
    case 'win32':
      return windowsSapi.createNamed(env, name);
    default:
      return null;
  }
}

/**
 * 声を選ぶ画面に出す OS の声（この OS の日本語の声。{ name, displayName, spokenName } の並び）。対応していない OS と、一覧を取れなかったときは null
 */
async function listOsVoices() {
  switch (process.platform) {
    case 'darwin':
      return macSay.listJapaneseVoices();
    case 'win32':
      return windowsSapi.listJapaneseVoices();
    default:
      return null;
  }
}

/**
 * auto のときに使うエンジン（表の 1 つ）。OS の声を選んでいるときは null。
 * 声を選んでいないとき、選んだエンジンが表にないときは DEFAULT_VOICE_ENGINE
 */
function autoEngine(saved) {
  if (saved?.engine === 'os') return null;
  return findEngine(saved?.engine) ?? findEngine(DEFAULT_VOICE_ENGINE);
}

/**
 * 使う声のエンジン（VOICE_REPLY_ENGINE と選んだ声で決める）。OS の声で読むときは null
 * @param {object|null} saved  選んだ声（lib/voice-settings.js の readVoice()）
 * @returns {{ engine: object, named: boolean } | null}  named は、VOICE_REPLY_ENGINE でエンジンの名前を指定しているか
 */
function chosenEngine(env, saved) {
  const requested = parseEngine(env.VOICE_REPLY_ENGINE);
  if (requested === 'os') return null;
  if (requested !== 'auto') return { engine: findEngine(requested), named: true };
  const engine = autoEngine(saved);
  return engine === null ? null : { engine, named: false };
}

/**
 * 読み上げの前に、使う声のエンジンを用意する（speak.js が、読み上げの順番待ちに並ぶ前に呼ぶ。起動を待つ間、ほかのタブを待たせないため）。
 *   1. 取り残されたエンジン（Mac）を片付ける（engines/keeper-client.js の sweepOrphans()。入力を送ったときにも片付けるが、
 *      入力のない返事（裏の作業が終わった知らせなど）もあるため）
 *   2. 使う声のエンジンでない見張り役に、このセッションはもう使わないと知らせる（使う声が、ほかのエンジンの声や OS の声に変わったとき。
 *      見張り役は、ほかのタブが使っていなければ、すぐエンジンを止める）
 *   3. 使う声のエンジンの見張り役に、読み上げの間つながったままにする。止まっていれば起動し、起動の途中なら、表の startWaitSeconds まで待つ
 *      （holdEngine()。自動では起動できないエンジンでは、hold は null）
 * at は返事が終わった時刻（hold に付ける。見張り役は、それより後に始まった作業を、hold で上書きも終わらせもしない）。
 * 返したもの（PreparedVoice）は、chooseVoice() に渡す。読み終わったら hold を close() する（見張り役は、作業が終わったものとする）。reject しない
 * @returns {Promise<{ saved: object|null, choice: object|null, hold: object|null }>}
 */
async function prepareVoice(env, session, at) {
  const dataDir = getDataDir(env);
  const saved = readVoice(dataDir);
  const choice = chosenEngine(env, saved);
  if (!dataDir || getOsVoice(env) === null) return { saved, choice, hold: null };
  await sweepOrphans(dataDir, ORPHAN_WAIT_MS);
  await releaseOthers(dataDir, choice?.engine.name ?? null, session);
  const hold = choice === null ? null : await holdEngine(choice.engine, dataDir, env, session, at);
  return { saved, choice, hold };
}

/**
 * 読み上げに使う声を選ぶ（VOICE_REPLY_ENGINE、選んだ声、エンジンが動いているかで決める）。対応していない OS では null。
 * prepared は prepareVoice() の結果（渡さなければ、見張り役を使わずに決める）。
 * 見張り役につながっていないとき（利用者のエンジンなど）は、エンジンに問い合わせるので、ほかのタブの読み上げと重ならないよう、
 * ロックを取ってから呼ぶ（ほかのタブがエンジンで音声を作っている最中に問い合わせると、応答が遅れて OS の声に切り替わるおそれがあるため）。
 */
async function chooseVoice(env = process.env, prepared = null) {
  const saved = prepared === null ? readVoice(getDataDir(env)) : prepared.saved;
  const osVoice = getOsVoice(env, saved?.osVoice ?? null);
  if (!osVoice) return null;
  const choice = prepared === null ? chosenEngine(env, saved) : prepared.choice;
  if (choice === null) return osVoice;
  const voice = engineVoice.create(choice.engine, env, saved);
  if (choice.named) return voice;
  const keeperState = prepared?.hold?.state ?? null;
  if (keeperState === KeeperState.READY) return new EngineVoiceWithFallback(voice, osVoice);
  // 起動を待つ上限を超えた（見張り役は起動を続けるので、次の返事からエンジンの声で読む）
  if (keeperState === KeeperState.STARTING) return osVoice;
  return (await voice.isAvailable()) ? new EngineVoiceWithFallback(voice, osVoice) : osVoice;
}

module.exports = { getOsVoice, namedOsVoice, listOsVoices, chosenEngine, prepareVoice, chooseVoice };
