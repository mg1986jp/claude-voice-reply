/**
 * 入れ替え（プラグインを更新して、表（engines/catalog.js）のエンジンの版が、入っている版より新しくなったときに、新しい版を入れる。issue #44）
 *
 * いつ気づくか（2026-12-04 に持ち主と決めた）:
 *   入力を送ったときと、読み上げのとき（engines/keeper-client.js の beginWork() と holdEngine()）に、入っている版と表の版を比べる。
 *     見張り役がいないとき   見張り役がエンジンを起動する前に比べる（replaceNeeded()）
 *     見張り役がもう動いているとき  入力と読み上げを遅くしないよう、state.json の版と表の版だけを比べる（replaceNeededWhileRunning()）
 *   表の版が、入っている版より新しければ、入れ替えの処理（setup-worker.js の replace）をフックから切り離して起動する
 *   （keeper-client.js の startReplace()）。見張り役は、そのまま古い版を起動（または動かし続け）、読み上げは古い版の声で続く。
 *   入れ替えの処理がもう動いているとき（replace.lock）と、やり直せる時刻（retryAt()）の前は、何もしない。
 *   表の版より新しい版が入っているときと、どちらが新しいか比べられないときは、自動では入れ替えない（issue #58。2026-12-07 に持ち主と決めた）:
 *     - プラグインを更新しても、開いているセッションは古いプラグイン（古い表）のまま動く。新しいプラグインのセッションが入れ替えた新しい版を、
 *       古いセッションが古い版に戻し、新しいセッションがまた入れ替え…と、そのたびに配布物を落とし続けないため
 *     - 表を古い版に戻したとき（悪い版を取り込んでしまったときなど）も、自動では戻さない。めったにないので、
 *       /voice-reply:setup （名前） install で入れ直してもらう（install は、表の版より新しい版が入っていても、表の版に入れ直す）
 *     - 比べられないとき（入っている版が 数字.数字.数字 でないなど）は、大きな配布物（VOICEVOX ENGINE は約 1.9 GB）を聞かずに落とさない。
 *       表の版は、いつも 数字.数字.数字（engine-update が選ぶ版と、テストで確かめる）なので、比べられないのは state.json が思いがけない
 *       ときだけ。setup の一覧と status に、入れ替えないことと、入れ直すコマンドを出す
 *   版の比べ方は engines/versions.js の isNewerVersion()（版の数字で比べる）。
 *   SessionStart では比べない。使う声のエンジンでないエンジン（使っていないエンジン）は入れ替えない。
 *   対象は setup で入れたエンジンだけ。自分で起動したエンジン（アプリ、手で起動するコマンド）がポートで動いているときと、
 *   VOICE_REPLY_（接頭辞）_URL を変えているときは、比べない（#42 と同じ）
 *
 * 流れ（replace()。setup-worker.js が、フックから切り離したプロセスで動かす）:
 *   1. 入れ替えている途中の印（replace.lock）を取る。取れなければ、ほかの入れ替えが動いているので、何もせずに終わる。
 *   2. 前提を確かめる（installer.js の findProblems()）。足りなければ（ディスクの空きなど）、入れ替えを始めず、理由を replace.json に書いて終わる
 *      （status が blocked。古い版で読み続ける。次に起動しようとしたときに、また確かめる）。
 *   3. 新しい版を、install と同じ流れで入れる（installer.js の install()。落とす、sha256 で照らす、展開する、起動して確かめる、止める）。
 *      進み具合と結果は、state.json ではなく replace.json に書く。state.json は、入っている古い版の記録のまま残す
 *      （engine-files.js の runnableEngine() が、古い版を起動する版として返し、見張り役が古い版を起動できるように）。
 *      展開し終えたら、起動して確かめる前に、古い版の見張り役がいなくなり、ポートが空くのを待つ（waitForOldEngine()。
 *      新しい版は古い版と同じポートで起動するので、古い版が動いている間は確かめられない。見張り役は、使わなくなってから止める）。
 *      空いたら install.lock を取り、確かめ終わるまで、見張り役が古い版を起動しないようにする（その間の読み上げは、OS の声になる）。
 *   4. 確かめられたら、state.json を新しい版の記録にし（ここから、見張り役は新しい版を起動する）、古い版のフォルダ（voice-reply が
 *      engines/（名前）/ の下に入れたもの）を消す。エンジンが自分のデータの場所に置くもの（AivisSpeech の声のモデルなど）には触らない。
 *      選んだ声（current-voice.json）は書き換えない。新しい版にそのスタイルがなければ、読み上げが #39 の探し方で選び直すので、
 *      どの声で読むことになるかを replace.json の voice に書く（setup の一覧と status に出す）。
 *   5. 失敗したら（落とせない、sha256 が合わない、起動しないなど）、install() が新しい版のファイルを消す。古い版はそのまま残し、古い版で読み続ける。
 *      続けて失敗した回数を replace.json の failures に書き、次に入力を送ったときか読み上げのときにやり直す。2 回目からは、間をあける
 *      （RETRY_DELAYS_MS）。前提が足りなかったときは、BLOCKED_RECHECK_MS たってから確かめ直す。
 *
 * replace.json（形は state.json と同じ。install() が書くものに、次を書き足す）:
 *   status         installing（入れている途中。step が download、extract、waiting（古い版が止まるのを待っている）、start）、
 *                  done（入れ替えた）、failed（入れ替えられなかった）、blocked（前提が足りず、始めなかった。problems に理由）
 *   from           入れ替える前の版
 *   oldInstallDir  入れ替える前の版のフォルダ
 *   failures       続けて失敗した回数（入れ替えられたら 0）
 *   voice          入れ替えたあとに読む声（{ result: 'kept' } か { result: 'changed', from, to }）。選んだ声がこのエンジンの声でなければ null
 *   oldRemoveError 古い版のフォルダを消せなかったときの理由（消せたら null）。次に起動しようとしたときに、消し直す
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { platformOf, osRelease, freeSpace, canExtract7z } = require('./platforms');
const { PortState, probeEngine } = require('./probe');
const {
  enginePaths,
  replacePaths,
  isInstalled,
  runnableEngine,
  readState,
  writeState,
  isReplacing,
  acquireLock,
  releaseLock,
  acquireLockFile,
  releaseLockFile,
} = require('./engine-files');
const { findProblems, install } = require('./installer');
const { isNewerVersion } = require('./versions');
const { isListening } = require('./keeper');
const { readRecord } = require('./keeper-record');
const engineVoice = require('../voices/engine-voice');
const { readVoice } = require('../lib/voice-settings');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * 続けて失敗したときに、次にやり直すまであける時間（失敗した回数ごと。最後の値をそのあとも使う）。
 * 1 回目の失敗は、次に起動しようとしたときにすぐやり直す（ネットワークが一時的に切れていたときなどは、それで直る）。
 * 2 回目からは、1 時間、6 時間、24 時間とあける（sha256 が合わない、配布物の形が変わったなど、プラグインを更新するまで直らない失敗で、
 * 起動のたびに大きな配布物（VOICEVOX ENGINE は約 1.9 GB）を落とし直さないため）
 */
const RETRY_DELAYS_MS = [0, HOUR, 6 * HOUR, 24 * HOUR];

/**
 * 前提が足りずに入れ替えを始めなかったあと（blocked）、確かめ直すまであける時間。見張り役が動いている間は、入力と読み上げのたびに比べるので、
 * そのたびに入れ替えの処理を起動しないため（落とさないので、失敗のときほどはあけない。すぐ始めたいときは /voice-reply:setup （名前） install）
 */
const BLOCKED_RECHECK_MS = 10 * MINUTE;

/** 古い版の見張り役がいなくなるのを確かめ直す間隔 */
const WAIT_POLL_MS = 10 * 1000;

/** ms ミリ秒待つ */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 入れ替えの状態（replace.json）。ないとき、読めないときは null */
function readReplaceState(paths) {
  return readState(replacePaths(paths));
}

/** 入れ替えの状態に fields を書き足す */
function mergeReplaceState(paths, fields) {
  writeState(replacePaths(paths), { ...readReplaceState(paths), ...fields, updatedAt: new Date().toISOString() });
}

/**
 * 入れ替えに失敗したあと（failed）か、前提が足りずに始めなかったあと（blocked）に、次にやり直せる時刻（ミリ秒）。
 * ほかの状態のとき（入れ替えの状態がない、入れ替えた、入れている途中）と、終わった時刻が読めないときは null（いつでもやり直せる）
 * @param {object|null} replaceState  入れ替えの状態（replace.json）
 */
function retryAt(replaceState) {
  const finishedAt = Date.parse(replaceState?.finishedAt);
  if (Number.isNaN(finishedAt)) return null;
  if (replaceState.status === 'blocked') return finishedAt + BLOCKED_RECHECK_MS;
  if (replaceState.status !== 'failed') return null;
  const failures = Math.max(1, Number(replaceState.failures) || 1);
  return finishedAt + RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1];
}

/** 表の版への入れ替えを、今始めてよいか（入れ替えている途中でなく、やり直せる時刻（retryAt()）を過ぎている） */
function replaceDue(engine, paths, now) {
  if (isReplacing(paths)) return false;
  const replaceState = readReplaceState(paths);
  const at = replaceState?.version === engine.version ? retryAt(replaceState) : null;
  return at === null || now >= at;
}

/**
 * 入れ替えの処理を起動するか（見張り役がエンジンを起動する前に、keeper-client.js が呼ぶ）。
 *   - 入れ替えている途中なら、起動しない
 *   - 表の版が入っていれば、前の入れ替えで古い版のフォルダを消せなかったときだけ起動する（消し直す）
 *   - 表の版より古い版が入っていれば起動する。ただし、やり直せる時刻（retryAt()）の前なら起動しない
 *   - 表の版より新しい版か、比べられない版が入っていれば、起動しない（古いプラグインのセッションが、新しい版を古い版に戻さないため）
 *   - 何も入っていなければ、起動しない（入れるのは /voice-reply:setup の install）
 */
function replaceNeeded(engine, paths, now = Date.now()) {
  if (isInstalled(paths, engine)) {
    const replaceState = readReplaceState(paths);
    return !isReplacing(paths) && replaceState?.status === 'done' && typeof replaceState.oldRemoveError === 'string';
  }
  const current = runnableEngine(engine, paths);
  return current !== null && isNewerVersion(engine.version, current.engine.version) && replaceDue(engine, paths, now);
}

/**
 * 見張り役がもう動いているときに、入れ替えの処理を起動するか（keeper-client.js の beginWork() と holdEngine()）。
 * 入力と読み上げを遅くしないよう、まず state.json の版と表の版だけを比べ、表の版のほうが新しいときだけ replaceDue() を確かめる
 * （表の版より新しい版か、比べられない版が入っていれば、起動しない。replaceNeeded() と同じ）。
 * 古い版のフォルダの消し直しは、ここではしない（次に見張り役を起動するとき。replaceNeeded()）
 */
function replaceNeededWhileRunning(engine, paths, now = Date.now()) {
  const state = readState(paths);
  return state?.status === 'done' && isNewerVersion(engine.version, state.version) && replaceDue(engine, paths, now);
}

/** 古い版の見張り役がいなくなり、ポートで何も動いていないか */
async function isFreeToStart(engine, paths) {
  return !(await isListening(paths.keeperSocket)) && (await probeEngine(engine)) === PortState.NONE;
}

/**
 * 古い版の見張り役がいなくなり、ポートが空くのを待ってから、install.lock を取る（流れの 3。install() の beforeStart）。
 * 取ってからもう一度確かめ、その間に見張り役が起動していたら、印を戻して待ち直す。待つ時間の上限は設けない
 * （見張り役は、使わなくなってから止めるまでの時間（AivisSpeech Engine は 30 分、VOICEVOX ENGINE は 10 分）がたてば止まる）
 */
async function waitForOldEngine(engine, paths) {
  for (;;) {
    if ((await isFreeToStart(engine, paths)) && acquireLock(paths)) {
      if (await isFreeToStart(engine, paths)) return;
      releaseLock(paths);
    }
    await sleep(WAIT_POLL_MS);
  }
}

/** 声の表示用の名前（例：ずんだもん（ノーマル）） */
function voiceLabel(speakerName, styleName) {
  return `${typeof speakerName === 'string' ? speakerName : '名前の分からない声'}（${typeof styleName === 'string' ? styleName : '名前の分からないスタイル'}）`;
}

/**
 * 入れ替えたあとに、選んだ声がどう読まれるか（replace.json の voice）。選んだ声がこのエンジンの声でなければ null
 *   { result: 'kept' }                   選んだスタイルが新しい版にもある
 *   { result: 'changed', from, to }      新しい版になかったので、読み上げは #39 の探し方で選び直した声（to）で読む
 */
function voiceAfterReplace(dataDir, engine, speakers) {
  const saved = readVoice(dataDir);
  if (saved?.engine !== engine.name) return null;
  const style = engineVoice.resolveSavedStyle(engine, saved, speakers);
  if (style === null) return null;
  if (style.id === saved.styleId) return { result: 'kept' };
  return { result: 'changed', from: voiceLabel(saved.speakerName, saved.styleName), to: voiceLabel(style.speakerName, style.name) };
}

/**
 * 古い版のフォルダを消す。消せなかったら、その理由を返す（消せたら null）。止めたばかりのエンジンのファイルを、
 * OS がまだ放していないことがあるので、何回か試す（maxRetries）。消すのは、エンジンの置き場所（engines/（名前）/）の直下で、
 * 表の版のフォルダでないものだけ
 */
function removeOldVersion(paths, oldInstallDir) {
  if (path.dirname(oldInstallDir) !== paths.base || oldInstallDir === paths.install) return null;
  try {
    fs.rmSync(oldInstallDir, { recursive: true, force: true, maxRetries: 5 });
    return null;
  } catch (err) {
    return err.message;
  }
}

/**
 * 前の入れ替えで消せなかった古い版のフォルダを、消し直す（表の版が入っているとき）。古い版を見張り役が動かしていれば、消さない
 */
async function removeLeftover(paths) {
  const replaceState = readReplaceState(paths);
  if (replaceState?.status !== 'done' || typeof replaceState.oldInstallDir !== 'string') return;
  const record = readRecord(paths);
  const runsOld = typeof record?.executable === 'string' && record.executable.startsWith(`${replaceState.oldInstallDir}${path.sep}`);
  if (runsOld && (await isListening(paths.keeperSocket))) return;
  mergeReplaceState(paths, { oldRemoveError: removeOldVersion(paths, replaceState.oldInstallDir) });
}

/** 入れる前の確かめ（installer.js の findProblems()）に渡す、この PC のこと */
function machineFacts(dataDir, machine) {
  return {
    platform: machine.platform,
    arch: machine.arch,
    release: osRelease(),
    freeBytes: freeSpace(dataDir),
    canExtract: canExtract7z(platformOf(machine.platform).tar),
  };
}

/** 古い版（current）から、表の版に入れ替える（流れの 2〜5） */
async function replaceFrom(current, engine, dataDir, paths, machine) {
  const previous = readReplaceState(paths);
  const failures = previous?.status === 'failed' && previous.version === engine.version ? Number(previous.failures) || 0 : 0;
  const from = { from: current.engine.version, oldInstallDir: current.paths.install };
  const problems = findProblems(engine, paths, machineFacts(dataDir, machine));
  if (problems.length > 0) {
    const now = new Date().toISOString();
    writeState(replacePaths(paths), {
      engine: engine.name,
      version: engine.version,
      port: engine.port,
      status: 'blocked',
      ...from,
      problems,
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
    });
    return;
  }
  let holdsInstallLock = false;
  try {
    const speakers = await install(engine, replacePaths(paths), machine, {
      mustLaunch: true,
      beforeStart: async (write) => {
        write({ step: 'waiting' });
        await waitForOldEngine(engine, paths);
        holdsInstallLock = true;
      },
    });
    if (speakers === null) {
      mergeReplaceState(paths, { ...from, failures: failures + 1 });
      return;
    }
    // ここから、見張り役は新しい版を起動する（古い版を起動しようとしても、install.lock を持っている間は起動しない）
    writeState(paths, { ...readReplaceState(paths), voice: readState(paths)?.voice });
    mergeReplaceState(paths, {
      ...from,
      failures: 0,
      voice: voiceAfterReplace(dataDir, engine, speakers),
      oldRemoveError: removeOldVersion(paths, current.paths.install),
    });
  } finally {
    if (holdsInstallLock) releaseLock(paths);
  }
}

/**
 * 表の版に入れ替える（setup-worker.js の replace が呼ぶ）。入れ替えている途中の印を持っている間だけ進める。
 * 表の版が入っていれば、前の入れ替えで消せなかった古い版のフォルダを消し直すだけ。何も入っていなければ、何もしない。
 * どちらの版が新しいかは、ここでは確かめない。自動で起動するのは、replaceNeeded() と replaceNeededWhileRunning() が、表の版のほうが
 * 新しいと決めたときだけ。/voice-reply:setup （名前） install からは、表の版より新しい版が入っていても、表の版に入れ直す（issue #58）。
 * 状態を書けないときなどは、例外を投げる（setup-worker.js が受け止める。知らせる手段はない）
 * @param {object} engine   表のエンジン
 * @param {string} dataDir  データフォルダ
 * @param {{ platform: string, arch: string }} machine  process.platform と process.arch
 */
async function replace(engine, dataDir, machine) {
  const paths = enginePaths(dataDir, engine, machine.platform);
  if (!acquireLockFile(paths.replaceLock)) return;
  try {
    if (isInstalled(paths, engine)) {
      await removeLeftover(paths);
      return;
    }
    const current = runnableEngine(engine, paths);
    if (current !== null) await replaceFrom(current, engine, dataDir, paths, machine);
  } finally {
    releaseLockFile(paths.replaceLock);
  }
}

module.exports = { RETRY_DELAYS_MS, BLOCKED_RECHECK_MS, readReplaceState, retryAt, replaceNeeded, replaceNeededWhileRunning, replace };
