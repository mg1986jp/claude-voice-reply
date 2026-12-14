/**
 * 声を決めたあとに、前に入れた AivisHub の声をエンジンから消す（#79。声を選ぶ画面の係 voice-picker.js が、声を書いたあとに呼ぶ）
 *
 *   removeOldVoices({ engine, env, dataDir, chosen, running, checkLoaded, confirmNewVoice, waitForTurn })
 *       engine           声を入れるエンジン（表で hub を持つもの。AivisSpeech Engine）
 *       env、dataDir     環境変数（エンジンの URL）、データフォルダ（入れた記録と、選んだ声）
 *       chosen           決めた声（current-voice.json に書いた中身。ほかのエンジンの声、OS の声のこともある）
 *       running          engine が動いていて、声の一覧を取れているか
 *       checkLoaded      消す声がなくても、ほかのモデルを読み込んでいるかを見るか（立ち上げ直せるエンジンのときだけ true にする）
 *       confirmNewVoice  決めた声で読めるかを確かめる関数（Promise<boolean>。reject しない）。消す声があるときだけ呼ぶ
 *       waitForTurn      ほかのタブの読み上げが終わるのを待つ関数。待ち終えたら、順番を返す関数で resolve する。待ちきれなければ null
 *     { kept, otherLoaded } で resolve する（reject しない）
 *       kept         消せなかったときの { names, reason, detail }。names は残した声の名前（UNCHECKED では空）、reason は KeptReason、detail は、画面に出す
 *                    英語の詳しいわけ（UNCHECKED と FAILED のときだけ。ほかは null）。全部消せたときと、消す声がなかったときは null
 *       otherLoaded  エンジンが、決めた声のほかのモデルを読み込んでいたか（エンジンを立ち上げ直すかを決める）。決めた声が engine の声でないとき、
 *                    見なかったとき、分からなかったときは false
 *
 * 消すのは、入れた記録（hub/installed.json。hub/install-record.js）にある声のうち、次のどれでもないものだけ（入れたが決めなかった声も、ここで消える）。
 * まおとコハク、アプリで自分で入れた声は、記録にないので消さない。
 *   - 決めた声のモデル
 *   - 消す直前の current-voice.json の声のモデル（ほかのタブの画面で、そのあとに選んだ声を消さないため。1 つ消すたびに見直す）
 *   - エンジンの初期のモデル（is_default_model。エンジンが消させない）
 *
 * 流れ:
 *   1. 記録に声がなく、checkLoaded でもなければ、何もしない（エンジンに問い合わせない）
 *   2. GET /aivm_models で、エンジンに入っているモデルと、それぞれの読み込みの状態（is_loaded）と話者を取る。声を消す前に見るのは、消すと
 *      エンジンがモデルを外して is_loaded も一緒になくなるのに、メモリは空かないため（#68 の実測）
 *   3. 記録にあってエンジンにない声は、もう消えたものなので、記録から外す
 *   4. 決めた声で読めるかを確かめる（confirmNewVoice()）。読めなければ消さない（前の声を残しておけば、選び直せる）
 *   5. ほかのタブの読み上げが終わるのを待つ（読んでいる途中の声を消すと、次の文から読めなくなるため）
 *   6. DELETE /aivm_models/{UUID}/uninstall で 1 つずつ消し、消せた声を記録から外す。消せなかった声は記録に残るので、次に声を決めたときに
 *      もう一度消す
 *
 * エンジンの API（AivisSpeech Engine 1.3.1。API の説明 https://aivis-project.github.io/AivisSpeech-Engine/api/ と、公開のソースの
 * app/routers/aivm_models.py、aivm_manager.py で、2026-12-14 に確かめた）:
 *   GET /aivm_models                      モデルの UUID ごとの { is_loaded, is_default_model, speakers: [{ speaker: { speaker_uuid } }], … }。
 *                                         アイコンと試し聞きの音声も入っていて重い（2 件で約 29 MB）ので、声を決めたときに 1 回だけ取る
 *   DELETE /aivm_models/{UUID}/uninstall  読み込んであるモデルを外してから、ファイルを消す。成功は 204。入っていなければ 404、初期のモデルと
 *                                         最後の 1 つは 400、変える API を止めて起動したエンジンは 403。どれも { detail } に理由がある
 */
'use strict';

const { engineUrlOf, isLocalEngine } = require('../voices/engine-voice');
const { readVoice } = require('../lib/voice-settings');
const { recordedVoices, forgetVoices } = require('./install-record');
const { detailOf } = require('./installer');

/**
 * モデルの一覧（GET /aivm_models）を待つ上限。1 つ約 15 MB の答えを、エンジンが JSON にして返す。試し聞きの声を作っている途中だと、
 * そのあとに並ぶこともあるので、長めにする
 */
const MODELS_TIMEOUT_MS = 60 * 1000;
/** 1 つの声を消す（DELETE）のを待つ上限（モデルを外して、ファイルを 1 つ消すだけ） */
const UNINSTALL_TIMEOUT_MS = 30 * 1000;

/**
 * 前の声を消せなかった（残した）わけ
 *   unchecked    エンジンが動いていないか、モデルの一覧を取れず、消す声があるかを確かめられなかった
 *   unconfirmed  決めた声で読めると確かめられなかった
 *   reading      ほかのタブの読み上げが終わるのを待ちきれなかった
 *   failed       エンジンが消さなかった、つながらなかった
 */
const KeptReason = Object.freeze({ UNCHECKED: 'unchecked', UNCONFIRMED: 'unconfirmed', READING: 'reading', FAILED: 'failed' });

/** エンジンへの要求の失敗。message は画面に出す英語の理由、status は HTTP の番号（つながらなかったときは null） */
class EngineRequestError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

/** エンジンに要求を送る。2xx でなければ EngineRequestError を投げる */
async function requestEngine(url, init) {
  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    throw new EngineRequestError(`cannot reach the engine: ${err.cause?.message ?? err.message}`);
  }
  if (response.ok) return response;
  const detail = await detailOf(response);
  throw new EngineRequestError(`engine returned HTTP ${response.status}${detail === null ? '' : `: ${detail}`}`, response.status);
}

/**
 * エンジンに入っているモデル。取れない、形が違うときは、画面に出す英語の理由で例外を投げる
 * @returns {Promise<{ uuid: string, isLoaded: boolean, isDefault: boolean, speakerUuids: unknown[] }[]>}
 */
async function installedModels(engineUrl) {
  const response = await requestEngine(`${engineUrl}/aivm_models`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
  let infos;
  try {
    infos = Object.entries(await response.json());
  } catch {
    throw new EngineRequestError('engine returned no readable model list');
  }
  return infos.map(([uuid, info]) => ({
    uuid: uuid.toLowerCase(),
    isLoaded: info?.is_loaded === true,
    isDefault: info?.is_default_model === true,
    speakerUuids: (info?.speakers ?? []).map((item) => item?.speaker?.speaker_uuid),
  }));
}

/** 声（current-voice.json の中身）のモデル。このエンジンの声でない、見つからないときは undefined */
function modelOf(models, engine, voice) {
  if (voice?.engine !== engine.name) return undefined;
  return models.find((model) => model.speakerUuids.includes(voice.speakerUuid));
}

/** 1 つの声を消す。もう入っていない（404）ときは、消せたものとして扱う。消せなければ例外を投げる */
async function uninstall(engineUrl, uuid) {
  try {
    await requestEngine(`${engineUrl}/aivm_models/${uuid}/uninstall`, { method: 'DELETE', signal: AbortSignal.timeout(UNINSTALL_TIMEOUT_MS) });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

/** 記録から外す。書けなくても続ける（記録に残っても、エンジンにない声なので、次に声を決めたときに外す） */
async function forget(dataDir, uuids) {
  if (uuids.length > 0) await forgetVoices(dataDir, uuids).catch(() => {});
}

/** 消せなかった（残した）声の知らせ（removeOldVoices() の kept） */
function keptVoices(voices, reason, detail = null) {
  return { names: voices.map((voice) => voice.name), reason, detail };
}

/** 流れの 6。oldVoices() は、今消してよい声を返す関数。消せなかった声があれば kept の形、なければ null */
async function uninstallAll(engineUrl, dataDir, oldVoices) {
  const removed = [];
  const failed = [];
  let detail = null;
  for (const voice of oldVoices()) {
    // 前の声を消している間に、ほかのタブの画面でこの声に決めていたら、消さない（使う声なので、消せなかった声にも数えない）
    if (!oldVoices().includes(voice)) continue;
    try {
      await uninstall(engineUrl, voice.uuid);
      removed.push(voice.uuid);
    } catch (err) {
      failed.push(voice);
      // 1 行で知らせるので、わけは最初の 1 つだけを出す
      detail ??= err.message;
    }
  }
  await forget(dataDir, removed);
  return failed.length === 0 ? null : keptVoices(failed, KeptReason.FAILED, detail);
}

/** 前に入れた声を消す（ファイルの頭の説明） */
async function removeOldVoices({ engine, env, dataDir, chosen, running, checkLoaded, confirmNewVoice, waitForTurn }) {
  const recorded = recordedVoices(dataDir);
  if (recorded.length === 0 && !checkLoaded) return { kept: null, otherLoaded: false };
  // 記録にあるのが決めた声だけかもしれないので、声の名前は出さない
  const unchecked = (detail) => ({ kept: recorded.length === 0 ? null : keptVoices([], KeptReason.UNCHECKED, detail), otherLoaded: false });
  if (!running || !isLocalEngine(engine, env)) return unchecked(`${engine.displayName} is not ready on this PC`);
  const engineUrl = engineUrlOf(engine, env);
  let models;
  try {
    models = await installedModels(engineUrl);
  } catch (err) {
    return unchecked(err.message);
  }
  const uuids = new Set(models.map((model) => model.uuid));
  await forget(dataDir, recorded.map((voice) => voice.uuid).filter((uuid) => !uuids.has(uuid)));

  const chosenModel = modelOf(models, engine, chosen);
  const otherLoaded = chosenModel !== undefined && models.some((model) => model.isLoaded && model !== chosenModel);
  // 消す声。1 つ消す直前ごとに決め直すので、そのときの current-voice.json の声も除く
  const oldVoices = () => {
    const keep = [chosenModel, modelOf(models, engine, readVoice(dataDir))];
    const removable = new Set(models.filter((model) => !model.isDefault && !keep.includes(model)).map((model) => model.uuid));
    return recorded.filter((voice) => removable.has(voice.uuid));
  };
  const targets = oldVoices();
  if (targets.length === 0) return { kept: null, otherLoaded };
  // このエンジンの声を決めたのに、そのモデルが見つからないときは、どれを残すか決められないので、確かめられなかったものとして扱う
  const identified = chosen.engine !== engine.name || chosenModel !== undefined;
  if (!identified || !(await confirmNewVoice())) return { kept: keptVoices(targets, KeptReason.UNCONFIRMED), otherLoaded };
  const giveBackTurn = await waitForTurn();
  if (giveBackTurn === null) return { kept: keptVoices(targets, KeptReason.READING), otherLoaded };
  try {
    return { kept: await uninstallAll(engineUrl, dataDir, oldVoices), otherLoaded };
  } finally {
    giveBackTurn();
  }
}

module.exports = { KeptReason, removeOldVoices };
