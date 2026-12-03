/**
 * setup でエンジンを入れ終えたときに、読み上げの声（データフォルダの current-voice.json）を決め、結果を state.json に書く（setup-worker.js が呼ぶ）
 *
 * 決め方（上から順に見る）:
 *   入れたのが DEFAULT_VOICE_ENGINE でなく、current-voice.json がなく、DEFAULT_VOICE_ENGINE がそのとき応答するとき
 *       書かない。声を選んでいない人は、auto で DEFAULT_VOICE_ENGINE の声を聞いているので、今までの声のままにする
 *       （AivisSpeech のアプリで読ませている人が VOICEVOX ENGINE を入れても、読み上げを AivisSpeech から外さない。
 *        選んだ声のエンジンを自動で動かす処理はまだないので、書くと、エンジンを起動するまで OS の声になる）
 *   current-voice.json がまだないとき
 *       入れたエンジンの初期の声を書く（DEFAULT_VOICE_ENGINE 自身を入れたときは、書いても書かなくても聞こえる声は同じ）
 *   current-voice.json があるとき
 *       書かない（すでに選んでいる声は変えない。lib/voice-settings.js の writeVoiceIfAbsent() は、ある current-voice.json を上書きしない）
 * 応答するかは、読み上げの auto と同じく、DEFAULT_VOICE_ENGINE の /version に問い合わせて決める（voices/engine-voice.js の isAvailable()。
 * URL は、読み上げと同じ環境変数で変わる）。
 *
 * 結果（state.json の voice。setup-text.js が一覧と status に出す）:
 *   { result: 'written' }                  入れたエンジンの初期の声を書いた
 *   { result: 'default-engine-running' }   DEFAULT_VOICE_ENGINE が応答していたので、書かなかった
 *   { result: 'already-chosen' }           声がもう選んであった（current-voice.json があった）ので、書かなかった
 *   { result: 'failed', error }            書けなかった（error はその理由）。エンジンは入っているので、入れる処理は失敗にしない
 */
'use strict';

const { DEFAULT_VOICE_ENGINE, findEngine } = require('./catalog');
const { readState, writeState } = require('./engine-files');
const engineVoice = require('../voices/engine-voice');
const { hasVoiceFile, writeVoiceIfAbsent } = require('../lib/voice-settings');

/**
 * DEFAULT_VOICE_ENGINE の声を聞いている人の声を、そのままにするか。入れたのが DEFAULT_VOICE_ENGINE でなく、
 * current-voice.json がまだないときだけ、DEFAULT_VOICE_ENGINE に問い合わせる（問い合わせは最大 1.5 秒かかるので、要らないときはしない）
 */
async function keepsDefaultEngineVoice(dataDir, engine, env) {
  if (engine.name === DEFAULT_VOICE_ENGINE || hasVoiceFile(dataDir)) return false;
  return engineVoice.create(findEngine(DEFAULT_VOICE_ENGINE), env).isAvailable();
}

/**
 * 入れたエンジンの初期の声を、決め方（ファイルの頭の説明）に沿って current-voice.json に書き、結果を返す。reject しない
 * @param {string} dataDir     データフォルダ
 * @param {object} engine      入れたエンジン（表の 1 つ）
 * @param {object[]} speakers  入れたときに確かめた声の一覧（/speakers の中身）
 * @param {object} env         環境変数（DEFAULT_VOICE_ENGINE の URL を読む）
 */
async function chooseInitialVoice(dataDir, engine, speakers, env) {
  try {
    if (await keepsDefaultEngineVoice(dataDir, engine, env)) return { result: 'default-engine-running' };
    const voice = engineVoice.defaultVoice(engine, speakers);
    if (voice === null) return { result: 'failed', error: '入れたエンジンの声の一覧に、読み上げに使える声がなかった' };
    return { result: writeVoiceIfAbsent(dataDir, voice) ? 'written' : 'already-chosen' };
  } catch (err) {
    return { result: 'failed', error: err.message };
  }
}

/**
 * 入れ終えたエンジンの初期の声を決め、結果を state.json の voice に書き足す。入れられなかったとき（speakers が null）は何もしない。
 * state.json を書けなければ例外を投げる（setup-worker.js が受け止める。知らせる手段はない）
 * @param {object|null} speakers  installer.js の install() の結果（入れられたら声の一覧、入れられなかったら null）
 */
async function recordInitialVoice(dataDir, engine, paths, speakers, env) {
  if (speakers === null) return;
  const voice = await chooseInitialVoice(dataDir, engine, speakers, env);
  writeState(paths, { ...readState(paths), voice });
}

module.exports = { chooseInitialVoice, recordInitialVoice };
