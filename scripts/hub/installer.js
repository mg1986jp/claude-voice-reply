/**
 * AivisHub の声を落として、自分の PC のエンジンに入れる（/voice-reply:fullvoice のライセンスの画面で Enter。#68 の案 B）
 *
 *   installHubModel({ uuid, styleIndex, engine, env, dataDir, signal, onProgress })
 *       uuid        入れる声のモデルの UUID（AivisHub の aivm_model_uuid）
 *       styleIndex  ライセンスの画面を開いたスタイル（hub/models.js の styles の中の番号）。入れたあとに焦点を置くスタイルを決める
 *       engine      声を入れるエンジン（表で hub を持つもの。AivisSpeech Engine）
 *       env         環境変数（エンジンの URL を変えているかを見る。voices/engine-voice.js の engineUrlOf()）
 *       dataDir     データフォルダ（落とす途中のファイルと、入れた記録は、その hub の下に書く）
 *       signal      途中でやめるための AbortSignal（画面の Esc）。エンジンに渡し始めたら、もう見ない（下の「やめる」）
 *       onProgress  進み具合を知らせる（{ step, downloaded, total }。step は InstallStep）。落としている間は PROGRESS_INTERVAL_MS ごと
 *     { outcome: 'done', target, recordError } か { outcome: 'cancelled' } か { outcome: 'failed', message } で resolve する（reject しない）
 *       target       入れた声の、焦点を置く話者とスタイル（{ speakerUuid, styleName }。styleIndex のスタイル。見つからなければ null）
 *       recordError  入れた記録を書けなかったときの理由。書けたら null
 *       message      画面に出す 1 行の中身（何が起きたかと、どうすればよいか）
 *   partialFileOf(dataDir, uuid)  落とす途中のファイルのパス（係が、シグナルで終わるときに消す）。UUID の形でなければ投げる
 *
 * 流れ:
 *   1. エンジンの URL が、自分の PC（127.0.0.1 か localhost）か確かめる。環境変数で、ほかの PC のエンジンにしていれば入れない
 *      （#68 で、入れる先は自分の PC のエンジンだけと決めた）
 *   2. AivisHub の、そのモデルの情報（GET /aivm-models/{UUID}。認証は要らない）を取り、落とす AIVMX のファイルの大きさ、checksum、版と、
 *      話者とスタイルを読む。落とし口は、そのモデルの一番新しい版を返すので、AIVMX のファイルのうち一番新しい版のものを使う。
 *      取っておいた一覧（hub/models.js。24 時間まで使う）ではなく、入れる直前に取り直すのは、その間に版が上がると checksum が合わないため
 *   3. データフォルダのあるディスクの空きが、大きさの 2 倍（落としたファイルと、エンジンが声の置き場に書く分）より少なければ、落とさない
 *   4. 落とし口（GET /aivm-models/{UUID}/download?model_type=AIVMX。認証は要らない。307 で本当の置き場所に転送する）から、hub の下の
 *      途中のファイル（（UUID）.aivmx.download）に落とす（lib/download.js。転送先は https だけ）
 *   5. 大きさと checksum（AivisHub の答えの checksum。64 桁の 16 進なので SHA-256 として照らす）を照らす
 *   6. エンジンの POST /aivm_models/install に、multipart の file として渡す（AivisSpeech Engine 1.3.1。成功は 204。形が違う、対応していない
 *      版は 422、書けないときは 500、変える API を止めて起動したエンジンは 403。どれも { detail } に理由がある）
 *   7. エンジンの /speakers に、そのモデルの話者が全員出たことを確かめる
 *   8. 途中のファイルを消し、データフォルダの hub/installed.json に、入れた声（UUID、名前、版、入れた時刻）を書き足す
 *      （#68 の PR 3 で、この記録にある声だけを、次に声を決めたときに消すため。ここでは読まない）
 *   やめたとき、失敗したときも、途中のファイルは消す。
 *
 * やめる: 1〜5 の間は、signal でやめる（落としている途中なら、すぐに落とすのをやめる）。6 からはやめない。エンジンの install には、
 * 途中でやめる API がなく、渡している途中で切ると、エンジンが入れたかどうかが分からなくなるため（画面は「やめられない」と出す）。
 *
 * ここに置くのは AivisHub の声のことだけ。落とす処理そのものは lib/download.js（エンジンの配布物と共通）、ディスクの空きは
 * engines/platforms.js の freeSpace() を使う。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DownloadErrorKind, STALL_TIMEOUT_MS, downloadFile } = require('../lib/download');
const { getHubDir } = require('../lib/paths');
const { freeSpace } = require('../engines/platforms');
const { formatGb } = require('../engines/installer');
const { isNewerVersion } = require('../engines/versions');
const { engineUrlOf } = require('../voices/engine-voice');

/** AivisHub のモデルの情報を待つ上限（一覧の 1 回の問い合わせと同じ。hub/models.js の REQUEST_TIMEOUT_MS。2026-12-11 に 0.2 秒だった） */
const DETAILS_TIMEOUT_MS = 15 * 1000;
/**
 * エンジンの install（POST）を待つ上限。エンジンは、受け取ったファイルを全部メモリに読み、マニフェストを確かめてから、声の置き場に
 * 書き、答える（AivisSpeech Engine 1.3.1 の aivm_manager.py の install_model()）。1 つが最大 258 MB（2026-12-10 の 78 件）なので、
 * 遅いディスク（毎秒 20 MB）で、渡す・読む・書くのに合わせて約 40 秒。エンジンが試し聞きの声を作っている途中だと、そのあとに並ぶので、
 * 余裕を 4 倍以上見て 3 分にする
 */
const INSTALL_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * 入れたあと、/speakers に話者が出るまで待つ上限。エンジンは、答える前に声の一覧を書き換える（install_model() の
 * upsert_model_from_metadata()）ので、ふつうは 1 回目で出る。1 回の問い合わせ（SPEAKERS_REQUEST_TIMEOUT_MS）が遅れても、
 * 2 回は問い合わせられる長さにする
 */
const SPEAKERS_TIMEOUT_MS = 30 * 1000;
/** /speakers の 1 回の問い合わせを待つ上限（エンジンの起動の確かめと同じ。engines/installer.js の REQUEST_TIMEOUT_MS） */
const SPEAKERS_REQUEST_TIMEOUT_MS = 10 * 1000;
/** /speakers を問い合わせる間隔 */
const SPEAKERS_POLL_MS = 1000;
/** 落としている間に、進み具合を知らせる間隔（画面を描き直す回数を抑える） */
const PROGRESS_INTERVAL_MS = 500;
/** 入れる先として許すエンジンの URL のホスト（自分の PC） */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
/** 入れた記録のファイル（hub の下） */
const RECORD_FILE = 'installed.json';
/** 入れた記録の形の版（{ format, models: [{ uuid, name, version, installedAt }] }）。形を変えたら上げる */
const RECORD_FORMAT = 1;
/** AivisHub の checksum の形（64 桁の 16 進。SHA-256） */
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
/** AivisHub のモデルの UUID の形（ファイルの名前に使うので、この形のものだけを使う。2026-12-11 の 78 件は、どれもこの形） */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 進み具合の段（onProgress の step）
 *   downloading  落としている（downloaded と total に、落とした量と全部の大きさ）
 *   verifying    大きさと checksum を照らしている
 *   installing   エンジンに渡している（やめられない）
 */
const InstallStep = Object.freeze({
  DOWNLOADING: 'downloading',
  VERIFYING: 'verifying',
  INSTALLING: 'installing',
});

/** 使う人に見せる失敗（画面に出す 1 行の中身。何が起きたかと、どうすればよいか） */
class HubInstallError extends Error {}

/** 途中でやめた（signal） */
class CancelledError extends Error {}

/**
 * 落とす途中のファイルのパス。UUID の形でないもの（../ を含むものなど）は、hub の外に書いたり消したりしないよう、HubInstallError を投げる
 * （一覧は AivisHub の答えで、hub/models.js は UUID の形を確かめない）
 */
function partialFileOf(dataDir, uuid) {
  if (!UUID_PATTERN.test(String(uuid))) throw new HubInstallError('声の UUID の形が違う (AivisHub の一覧の答えの形が違うので、入れない)');
  return path.join(getHubDir(dataDir), `${uuid}.aivmx.download`);
}

/** やめていたら CancelledError を投げる（1〜5 の段の切れ目で確かめる） */
function throwIfCancelled(signal) {
  if (signal?.aborted) throw new CancelledError();
}

/**
 * ms たつか、signal でやめたら abort する signal（AbortSignal.any() は Node 18.17 からなので使わない。README の Node 18 以上）。
 * 時間で abort したときの理由は、何秒待ったかの Error。使い終えたら clear() を呼ぶ
 */
function timeoutOrCancel(signal, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`${ms / 1000} 秒たっても答えなかった`)), ms);
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) controller.abort();
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    },
  };
}

/** 1. エンジンの URL が自分の PC か確かめ、その URL を返す */
function localEngineUrl(engine, env) {
  const url = engineUrlOf(engine, env);
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new HubInstallError(
      `エンジンの URL (${url}) がこの PC でないので、入れない (VOICE_REPLY_${engine.voice.envPrefix}_URL を消すか、127.0.0.1 か localhost にする)`,
    );
  }
  return url;
}

/**
 * 2. AivisHub の、そのモデルの情報から、落とすファイル（一番新しい版の AIVMX）と、話者とスタイルを読む。
 * 取れない、AIVMX のファイルがない、checksum が SHA-256 の形でないときは HubInstallError を投げる
 * @returns {Promise<{ name: string, size: number, checksum: string, version: string, speakers: { uuid: string, styles: string[] }[] }>}
 */
async function fetchModelFile(hub, uuid, signal) {
  let body;
  const wait = timeoutOrCancel(signal, DETAILS_TIMEOUT_MS);
  try {
    const response = await fetch(`${hub.apiUrl}/aivm-models/${encodeURIComponent(uuid)}`, { signal: wait.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch (err) {
    throwIfCancelled(signal);
    throw new HubInstallError(`AivisHub から声の情報を取れなかった (${err.cause?.message ?? err.message}。ネットワークを確かめて、もう一度 Enter)`);
  } finally {
    wait.clear();
  }
  const files = (body?.model_files ?? []).filter((file) => file.model_type === 'AIVMX');
  if (files.length === 0) throw new HubInstallError('AivisHub に、この声の AIVMX のファイルがない (エンジンに入れられる形がない)');
  const file = files.reduce((best, item) => (isNewerVersion(item.version, best.version) ? item : best));
  if (!SHA256_PATTERN.test(String(file.checksum)) || !Number.isInteger(file.file_size) || file.file_size <= 0) {
    throw new HubInstallError('AivisHub の答えの形が違う (checksum が 64 桁の 16 進でない、または大きさがない)');
  }
  return {
    name: String(body.name),
    size: file.file_size,
    checksum: file.checksum.toLowerCase(),
    version: String(file.version),
    speakers: (body.speakers ?? []).map((speaker) => ({
      uuid: speaker.aivm_speaker_uuid,
      styles: (speaker.styles ?? []).map((style) => style.name),
    })),
  };
}

/** 3. データフォルダのあるディスクに、大きさの 2 倍の空きがあるか確かめる。なければ HubInstallError を投げる */
function checkFreeSpace(dataDir, size) {
  const needed = size * 2;
  const free = freeSpace(dataDir);
  if (free === null) throw new HubInstallError('ディスクの空きを確かめられなかった (Node.js が 18.15 より古いときは確かめられないので、新しくする)');
  if (free < needed) {
    throw new HubInstallError(
      `ディスクの空きが足りない (今の空きは ${formatGb(free)}、要るのは ${formatGb(needed)} 以上。落としたファイルとエンジンの置き場の分。空きを作って、もう一度 Enter)`,
    );
  }
}

/** 落とす部品（lib/download.js）の失敗の種類ごとの、画面に出す文。やめた（aborted）ときは、ここに来ない（CancelledError にする） */
const DOWNLOAD_FAILURES = {
  [DownloadErrorKind.HTTP]: (err) => `落とせなかった (HTTP ${err.status}。しばらくしてから、もう一度 Enter)`,
  [DownloadErrorKind.REDIRECT]: (err) => `落とせなかった (${err.reason})`,
  [DownloadErrorKind.STALLED]: () => `落とす途中で、${STALL_TIMEOUT_MS / 1000} 秒のあいだ何も届かなかった (ネットワークを確かめて、もう一度 Enter)`,
  [DownloadErrorKind.NETWORK]: (err) => `落とせなかった (${err.reason}。ネットワークを確かめて、もう一度 Enter)`,
  [DownloadErrorKind.SIZE]: (err) => `落としたファイルの大きさが、AivisHub の答えと合わない (落としたのは ${err.actual} バイト、答えは ${err.expected} バイト。もう一度 Enter)`,
  [DownloadErrorKind.DISK_FULL]: () => '落とす途中で、ディスクの空きがなくなった (空きを作って、もう一度 Enter)',
  [DownloadErrorKind.WRITE]: (err) => `落としたファイルを書けなかった (${err.reason}。データフォルダに書き込めるかを確かめる)`,
};

/** 4 と 5. 落として、大きさと checksum を照らす。やめたら CancelledError、失敗したら HubInstallError を投げる */
async function downloadModel(hub, uuid, file, partial, signal, onProgress) {
  fs.mkdirSync(path.dirname(partial), { recursive: true });
  const url = `${hub.apiUrl}/aivm-models/${encodeURIComponent(uuid)}/download?model_type=AIVMX`;
  let downloaded = 0;
  let lastProgressAt = 0;
  onProgress({ step: InstallStep.DOWNLOADING, downloaded, total: file.size });
  const onBytes = (bytes) => {
    downloaded += bytes;
    const now = Date.now();
    if (now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
    lastProgressAt = now;
    onProgress({ step: InstallStep.DOWNLOADING, downloaded, total: file.size });
  };
  const handle = await fs.promises.open(partial, 'w');
  let sha256;
  try {
    sha256 = await downloadFile(url, file.size, handle, { onBytes, signal });
  } catch (err) {
    if (err.kind === DownloadErrorKind.ABORTED) throw new CancelledError();
    throw new HubInstallError(DOWNLOAD_FAILURES[err.kind](err));
  } finally {
    await handle.close();
  }
  onProgress({ step: InstallStep.VERIFYING, downloaded, total: file.size });
  if (sha256 !== file.checksum) {
    throw new HubInstallError('落としたファイルの checksum が、AivisHub の答えと合わない (落とす途中で壊れたか、差し替えられた。もう一度 Enter)');
  }
}

/** エンジンの失敗の答えの理由（{ detail } の文字列）。読めなければ null */
async function detailOf(response) {
  try {
    const detail = (await response.json())?.detail;
    return typeof detail === 'string' ? detail : null;
  } catch {
    return null;
  }
}

/**
 * 6. エンジンの install に、落としたファイルを file として渡す。失敗したら HubInstallError を投げる。
 * ファイルは、Node.js 19.8 からの fs.openAsBlob() で、ディスクから読みながら渡す（古い Node.js では、全部をメモリに読んでから渡す）
 */
async function postToEngine(engineUrl, uuid, partial) {
  const blob = typeof fs.openAsBlob === 'function' ? await fs.openAsBlob(partial) : new Blob([await fs.promises.readFile(partial)]);
  const form = new FormData();
  form.append('file', blob, `${uuid}.aivmx`);
  let response;
  try {
    response = await fetch(`${engineUrl}/aivm_models/install`, { method: 'POST', body: form, signal: AbortSignal.timeout(INSTALL_TIMEOUT_MS) });
  } catch (err) {
    const reason = err.name === 'TimeoutError' ? `${INSTALL_TIMEOUT_MS / 60000} 分たっても答えなかった` : (err.cause?.message ?? err.message);
    throw new HubInstallError(`エンジンに入れられなかった (${reason}。エンジンが動いているかを確かめる)`);
  }
  if (response.ok) return;
  const detail = await detailOf(response);
  const reason = detail === null ? `HTTP ${response.status}` : `HTTP ${response.status}: ${detail}`;
  throw new HubInstallError(`エンジンが入れなかった (${reason})`);
}

/** /speakers の話者の UUID の集まり。取れなければ null */
async function speakerUuidsOf(engineUrl) {
  try {
    const response = await fetch(`${engineUrl}/speakers`, { signal: AbortSignal.timeout(SPEAKERS_REQUEST_TIMEOUT_MS) });
    if (!response.ok) return null;
    const speakers = await response.json();
    return Array.isArray(speakers) ? new Set(speakers.map((speaker) => speaker?.speaker_uuid)) : null;
  } catch {
    return null;
  }
}

/** 7. /speakers に、そのモデルの話者が全員出るまで待つ。SPEAKERS_TIMEOUT_MS たっても出なければ HubInstallError を投げる */
async function waitForSpeakers(engineUrl, speakers) {
  const deadline = Date.now() + SPEAKERS_TIMEOUT_MS;
  for (;;) {
    const uuids = await speakerUuidsOf(engineUrl);
    if (uuids !== null && speakers.every((speaker) => uuids.has(speaker.uuid))) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, SPEAKERS_POLL_MS));
  }
  throw new HubInstallError(`エンジンに渡したが、${SPEAKERS_TIMEOUT_MS / 1000} 秒たっても声の一覧 (/speakers) に出なかった (エンジンを起動し直して、開き直す)`);
}

/** 8. 入れた記録に、その声を書き足す（同じ UUID があれば置き換える。別の名前で書いてから置き換える）。書けなければ例外を投げる */
function appendRecord(dataDir, entry) {
  const file = path.join(getHubDir(dataDir), RECORD_FILE);
  let models = [];
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record?.format === RECORD_FORMAT && Array.isArray(record.models)) models = record.models;
  } catch {
    // ない、読めない記録は、空の記録から書き直す
  }
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ format: RECORD_FORMAT, models: [...models.filter((model) => model?.uuid !== entry.uuid), entry] }, null, 2));
  fs.renameSync(temp, file);
}

/** 入れたあとに焦点を置く話者とスタイル（styleIndex 番目のスタイル。hub/models.js と同じく、話者ごとのスタイルを並んだ順につないで数える） */
function targetOf(speakers, styleIndex) {
  const styles = speakers.flatMap((speaker) => speaker.styles.map((styleName) => ({ speakerUuid: speaker.uuid, styleName })));
  return styles[styleIndex] ?? (speakers.length > 0 ? { speakerUuid: speakers[0].uuid, styleName: null } : null);
}

/** 落とす途中のファイルを消す（消せなくても続ける。次に同じ声を入れるときに、書き直す） */
function removePartial(partial) {
  try {
    fs.rmSync(partial, { force: true });
  } catch {
    // Windows で、ほかのプロセスが開いているときなど
  }
}

/** AivisHub の声を落として入れる（ファイルの頭の説明） */
async function installHubModel({ uuid, styleIndex, engine, env, dataDir, signal, onProgress = () => {} }) {
  let partial = null;
  try {
    partial = partialFileOf(dataDir, uuid);
    const engineUrl = localEngineUrl(engine, env);
    const file = await fetchModelFile(engine.hub, uuid, signal);
    throwIfCancelled(signal);
    checkFreeSpace(dataDir, file.size);
    await downloadModel(engine.hub, uuid, file, partial, signal, onProgress);
    throwIfCancelled(signal);
    // ここからはやめない（ファイルの頭の「やめる」）
    onProgress({ step: InstallStep.INSTALLING, downloaded: file.size, total: file.size });
    await postToEngine(engineUrl, uuid, partial);
    await waitForSpeakers(engineUrl, file.speakers);
    removePartial(partial);
    let recordError = null;
    try {
      appendRecord(dataDir, { uuid, name: file.name, version: file.version, installedAt: new Date().toISOString() });
    } catch (err) {
      recordError = err.message;
    }
    return { outcome: 'done', target: targetOf(file.speakers, styleIndex), recordError };
  } catch (err) {
    if (partial !== null) removePartial(partial);
    if (err instanceof CancelledError) return { outcome: 'cancelled' };
    const message = err instanceof HubInstallError ? err.message : `思いがけない失敗 (${err.message}。もう一度 Enter)`;
    return { outcome: 'failed', message };
  }
}

module.exports = { InstallStep, installHubModel, partialFileOf };
