/**
 * AivisHub の声を DL して、自分の PC のエンジンに入れる（/voice-reply:fullvoice のライセンスの画面で Enter。#68 の案 B）
 *
 *   installHubModel({ uuid, styleIndex, engine, env, dataDir, signal, onProgress, onSend })
 *       uuid        入れる声のモデルの UUID（AivisHub の aivm_model_uuid）
 *       styleIndex  ライセンスの画面を開いたスタイル（hub/models.js の styles の中の番号）。入れたあとに焦点を置くスタイルを決める
 *       engine      声を入れるエンジン（表で hub を持つもの。AivisSpeech Engine）
 *       env         環境変数（エンジンの URL を変えているかを見る。voices/engine-voice.js の engineUrlOf()）
 *       dataDir     データフォルダ（DL の途中のファイルと、入れた記録は、その hub の下に書く）
 *       signal      途中で取り消すための AbortSignal（画面の Esc）。エンジンに渡し始めたら、もう見ない（下の「取り消す」）
 *       onProgress  進み具合を知らせる（{ step, downloaded, total }。step は InstallStep）。DL している間は PROGRESS_INTERVAL_MS ごと
 *       onSend      エンジンに POST を送るときに 1 回呼ぶ。渡すのは、入れた記録をすぐ書く関数 recordNow()（書き終えたら resolve する。
 *                   書けなくても reject しない）。係が、シグナルで終わる前に呼ぶ（下の「入れた記録」）
 *     次のどれかで resolve する（reject しない）
 *       { outcome: 'done', target, name, recordError, leftover }
 *       { outcome: 'cancelled', leftover }
 *       { outcome: 'failed', reason, message, recordError, leftover }
 *     target       入れた声の、焦点を置く話者とスタイル（{ speakerUuid, styleName }。styleIndex のスタイル。見つからなければ null）
 *     name         入れた声の名前（AivisHub のモデルの名前）
 *     reason       失敗の種類（InstallFailure）。画面は、これで英語の状態の言葉を決める（hooks/voice-pane-logic.ts の INSTALL_FAILURE_LABELS）
 *     message      画面の失敗の行の「✖ （何が起きたか） - 」のあとに出す英語（詳しくと、次にすること。「詳しく. 次にすること.」の形）
 *     recordError  入れた記録を書こうとして、書けなかったときの理由。書かなかった、書けたときは null
 *     leftover     DL の途中のファイルを消せなかったときの、そのパス。消せたとき、なかったときは null
 *   partialFileOf(dataDir, uuid)  DL の途中のファイルのパス（係が、シグナルで終わるときに消す）。UUID の形でなければ投げる
 *
 * 流れ:
 *   1. エンジンの URL が、自分の PC（127.0.0.1 か localhost）か確かめる。環境変数で、ほかの PC のエンジンにしていれば入れない
 *      （#68 で、入れる先は自分の PC のエンジンだけと決めた）
 *   2. AivisHub の、そのモデルの情報（GET /aivm-models/{UUID}。認証は要らない）を取り、DL する AIVMX のファイルの大きさ、checksum、版と、
 *      話者とスタイルを読む。DL の入り口は、そのモデルの一番新しい版を返すので、AIVMX のファイルのうち一番新しい版のものを使う。
 *      取っておいた一覧（hub/models.js。24 時間まで使う）ではなく、入れる直前に取り直すのは、その間に版が上がると checksum が合わないため
 *   3. データフォルダのあるディスクの空きが、大きさの 2 倍（DL したファイルと、エンジンが声の置き場に書く分）より少なければ、DL しない
 *   4. DL の入り口（GET /aivm-models/{UUID}/download?model_type=AIVMX。認証は要らない。307 で本当の置き場所に転送する）から、hub の下の
 *      途中のファイル（（UUID）.aivmx.download）に DL する（lib/download.js。転送先は https だけ）
 *   5. 大きさと checksum（AivisHub の答えの checksum。SHA-256。2026-12-11 に本物の .aivmx で合うことを確かめた）を照らす
 *   6. エンジンの POST /aivm_models/install に、multipart の file として渡す（AivisSpeech Engine 1.3.1。成功は 204。形が違う、対応していない
 *      版は 422、書けないときは 500、変える API を止めて起動したエンジンは 403。どれも { detail } に理由がある）
 *   7. データフォルダの hub/installed.json に、入れた声（UUID、名前、版、入れた時刻）を書き足す（下の「入れた記録」）
 *   8. エンジンの /speakers に、そのモデルの話者が全員出たことを確かめる
 *   9. 途中のファイルを消す
 *   取り消したとき、失敗したときも、途中のファイルは消す。
 *
 * 取り消す: 1〜5 の間は、signal で取り消す（DL している途中なら、すぐに DL をやめる）。6 からは取り消さない。エンジンの install には、
 * 途中でやめる API がなく、渡している途中で切ると、エンジンが入れたかどうかが分からなくなるため（画面は「cannot cancel」と出す）。
 *
 * 入れた記録（hub/installed.json）: #68 の PR 3（#79）で、この記録にある声だけを、次に声を決めたときに消すために書く（ここでは読まない）。
 * エンジンに声が入ったのに記録がないと消せないので、入ったかもしれないときは書く。
 *   - 書く: エンジンの POST が 2xx を返したとき（/speakers を待つ前に書く。/speakers に出なくても、エンジンには入っているかもしれない）。
 *     POST を送ったあとに、時間切れか、つながりが切れて答えが分からなかったとき（エンジンが入れ終えたかもしれない。失敗として知らせる）。
 *     POST を送ったあとに、係がシグナルで終わるとき（答えを待たずに終わるので、入ったかもしれない。onSend の recordNow()）
 *   - 書かない: エンジンがはっきり失敗を返したとき（4xx、5xx）。エンジンにつながらず、送れなかったとき（ECONNREFUSED など）。POST の前の段
 *   - #79 では、記録にあってもエンジンにない声は、もう消えたもの（入らなかった、手で消した）として扱う
 *   - 1 つの声を入れる間に書くのは 1 回だけ（recordNow() と、答えが届いたときの両方が呼ばれても、同じ書き込みを待つ）
 *   - 読んでから置き換えるまでは、hub/installed.json.lock の印（engines/engine-files.js の acquireLockFile()）を持って行う。2 つのタブの係が
 *     同時に書いて、片方の声が記録から消えないため。ほかのプロセスが印を持っていれば、RECORD_LOCK_TIMEOUT_MS まで待って取り直し、
 *     それでも取れなければ書かない（recordError で知らせる）
 *   - 書いたあとに印を消せなかったら（Windows で、ほかのプロセスが開いているときなど）、その印を覚えておき（unreleasedLocks）、次に印を取る
 *     前に消し直す。印の pid のプロセス（この係）は動き続けるので、残したままだと、この係もほかの係も、ずっと印を取れないため。
 *     覚えていない自分の印（使っている途中のもの）は、ほかのプロセスの印と同じに待つ（再入はしない）
 *
 * ここに置くのは AivisHub の声のことだけ。DL の処理そのものは lib/download.js（エンジンの配布物と共通）、ディスクの空きは
 * engines/platforms.js の freeSpace() を使う。画面に出す英語の状態の言葉は、画面の側（hooks/voice-pane-logic.ts）が reason で決める。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DownloadErrorKind, STALL_TIMEOUT_MS, downloadFile, discardBody, retryAfterSeconds } = require('../lib/download');
const { getHubDir } = require('../lib/paths');
const { acquireLockFile, releaseLockFile } = require('../engines/engine-files');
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
/** DL している間に、進み具合を知らせる間隔（画面を描き直す回数を抑える） */
const PROGRESS_INTERVAL_MS = 500;
/** 入れる先として許すエンジンの URL のホスト（自分の PC） */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
/** 入れた記録のファイル（hub の下） */
const RECORD_FILE = 'installed.json';
/** 入れた記録の形の版（{ format, models: [{ uuid, name, version, installedAt }] }）。形を変えたら上げる */
const RECORD_FORMAT = 1;
/** 入れた記録の印を、ほかのプロセスが持っているときに、取り直す間隔 */
const RECORD_LOCK_RETRY_MS = 100;
/**
 * 入れた記録の印を待つ上限。印を持つのは、小さなファイルを読んで置き換える間だけ（ふつうは数ミリ秒）なので、3 秒で取れなければ、
 * 待っても取れない見込み（残った印の pid が、ほかのプロセスに使い回されたときなど）。係がシグナルで終わるときも、ここまで待つ
 */
const RECORD_LOCK_TIMEOUT_MS = 3 * 1000;
/** 書いたあとに消せずに残った、このプロセスの、入れた記録の印のパス（ファイルの頭の「入れた記録」。次に印を取る前に消し直す） */
const unreleasedLocks = new Set();
/** POST を送れなかった（エンジンに届いていない）ときの、つなぎの失敗のコード。これのときは、入れた記録を書かない */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EADDRNOTAVAIL']);
/** AivisHub の checksum の形（64 桁の 16 進。SHA-256） */
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
/** AivisHub のモデルの UUID の形（ファイルの名前に使うので、この形のものだけを使う。2026-12-11 の 78 件は、どれもこの形） */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 進み具合の段（onProgress の step）
 *   downloading  DL している（downloaded と total に、DL した量と全部の大きさ）
 *   verifying    大きさと checksum を照らしている
 *   installing   エンジンに渡している（取り消せない）
 */
const InstallStep = Object.freeze({
  DOWNLOADING: 'downloading',
  VERIFYING: 'verifying',
  INSTALLING: 'installing',
});

/**
 * 失敗の種類（結果の reason。画面は、これで英語の状態の言葉を決める）
 *   remoteEngine     エンジンの URL がこの PC でない
 *   fetch            AivisHub の声の情報を取れなかった
 *   invalidModel     AivisHub の答えを JSON として読めない、答えの形が違う（UUID、checksum、大きさ）
 *   noAivmx          AivisHub に AIVMX のファイルがない
 *   diskCheck        ディスクの空きを確かめられなかった
 *   diskSpace        ディスクの空きが足りない（DL の前）
 *   download         DL できなかった（HTTP、転送、ネットワーク）
 *   downloadTimeout  DL の途中で、何も届かなくなった
 *   size             DL したファイルの大きさが違う
 *   diskFull         DL の途中で、ディスクの空きがなくなった
 *   write            DL したファイルを書けなかった（途中のファイルを作れない、閉じられないときも）
 *   checksum         DL したファイルの checksum が違う
 *   install          エンジンが入れなかった、エンジンにつながらなかった、答えが途中で切れた
 *   installTimeout   エンジンが時間内に答えなかった
 *   notListed        エンジンは入れたと答えたが、/speakers に出なかった
 *   unexpected       思いがけない失敗
 */
const InstallFailure = Object.freeze({
  REMOTE_ENGINE: 'remoteEngine',
  FETCH: 'fetch',
  INVALID_MODEL: 'invalidModel',
  NO_AIVMX: 'noAivmx',
  DISK_CHECK: 'diskCheck',
  DISK_SPACE: 'diskSpace',
  DOWNLOAD: 'download',
  DOWNLOAD_TIMEOUT: 'downloadTimeout',
  SIZE: 'size',
  DISK_FULL: 'diskFull',
  WRITE: 'write',
  CHECKSUM: 'checksum',
  INSTALL: 'install',
  INSTALL_TIMEOUT: 'installTimeout',
  NOT_LISTED: 'notListed',
  UNEXPECTED: 'unexpected',
});

/**
 * 使う人に見せる失敗。reason は InstallFailure、message は画面の失敗の行の「✖ （何が起きたか） - 」のあとに出す英語（詳しくと、
 * 次にすること。やり直しは、もう一度 Enter を押せばできるので try again と書き、Enter とは書かない。外から来た文はそのまま入れる）。
 * maybeInstalled は、エンジンに声が入ったかもしれないか（POST を送ったあとで、答えが分からなかった。入れた記録を書く）
 */
class HubInstallError extends Error {
  constructor(reason, message, { maybeInstalled = false } = {}) {
    super(message);
    this.reason = reason;
    this.maybeInstalled = maybeInstalled;
  }
}

/** 途中で取り消した（signal） */
class CancelledError extends Error {}

/**
 * DL の途中のファイルのパス。UUID の形でないもの（../ を含むものなど）は、hub の外に書いたり消したりしないよう、HubInstallError を投げる
 * （一覧は AivisHub の答えで、hub/models.js は UUID の形を確かめない）
 */
function partialFileOf(dataDir, uuid) {
  if (!UUID_PATTERN.test(String(uuid))) {
    throw new HubInstallError(InstallFailure.INVALID_MODEL, 'malformed voice UUID; the AivisHub list format may have changed. Update the plugin.');
  }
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
  const timer = setTimeout(() => controller.abort(new Error(`no response in ${ms / 1000}s`)), ms);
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
      InstallFailure.REMOTE_ENGINE,
      `engine URL ${url} is not on this PC. Unset VOICE_REPLY_${engine.voice.envPrefix}_URL or use 127.0.0.1 or localhost.`,
    );
  }
  return url;
}

/**
 * AivisHub が 2xx でない答えを返したときの、詳しくと次にすること。429 で Retry-After から待つ秒数が分かれば、その秒数を出す
 * （声の情報を取るときと、DL のときの両方）
 */
function httpFailureMessage(status, retryAfter) {
  const seconds = status === 429 ? retryAfterSeconds(retryAfter) : null;
  return `HTTP ${status}. ${seconds === null ? 'Try again later.' : `Retry in ${seconds}s.`}`;
}

/**
 * 2. AivisHub の、そのモデルの情報から、DL するファイル（一番新しい版の AIVMX）と、話者とスタイルを読む。
 * 取れない、JSON として読めない、AIVMX のファイルがない、checksum が SHA-256 の形でないときは HubInstallError を投げる
 * @returns {Promise<{ name: string, size: number, checksum: string, version: string, speakers: { uuid: string, styles: string[] }[] }>}
 */
async function fetchModelFile(hub, uuid, signal) {
  let body;
  // 2xx でない答え（状態の番号と Retry-After）。ネットワークの失敗と分けて、文を作る
  let failed = null;
  const wait = timeoutOrCancel(signal, DETAILS_TIMEOUT_MS);
  try {
    const response = await fetch(`${hub.apiUrl}/aivm-models/${encodeURIComponent(uuid)}`, { signal: wait.signal });
    if (response.ok) {
      body = await response.json();
    } else {
      failed = { status: response.status, retryAfter: response.headers.get('retry-after') };
      await discardBody(response);
    }
  } catch (err) {
    throwIfCancelled(signal);
    // 答えは最後まで届いたが、JSON でない（response.json() の SyntaxError。途中で切れた、時間切れは、ほかの例外になる）
    if (err instanceof SyntaxError) {
      throw new HubInstallError(InstallFailure.INVALID_MODEL, 'AivisHub returned an unreadable response. Try again later.');
    }
    throw new HubInstallError(InstallFailure.FETCH, `${err.cause?.message ?? err.message}. Check your network and try again.`);
  } finally {
    wait.clear();
  }
  if (failed !== null) {
    // 本文を捨てている間に取り消したときは、失敗ではなく、取り消したことにする
    throwIfCancelled(signal);
    throw new HubInstallError(InstallFailure.FETCH, httpFailureMessage(failed.status, failed.retryAfter));
  }
  const files = (body?.model_files ?? []).filter((file) => file.model_type === 'AIVMX');
  if (files.length === 0) throw new HubInstallError(InstallFailure.NO_AIVMX, 'AivisHub has no file the engine can install. Pick another voice.');
  const file = files.reduce((best, item) => (isNewerVersion(item.version, best.version) ? item : best));
  if (!SHA256_PATTERN.test(String(file.checksum)) || !Number.isInteger(file.file_size) || file.file_size <= 0) {
    throw new HubInstallError(InstallFailure.INVALID_MODEL, 'AivisHub returned no valid SHA-256 checksum or size. Try again later.');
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
  if (free === null) {
    throw new HubInstallError(InstallFailure.DISK_CHECK, 'needs Node.js 18.15 or later. Update Node.js.');
  }
  if (free < needed) {
    throw new HubInstallError(
      InstallFailure.DISK_SPACE,
      `${formatGb(free)} free, ${formatGb(needed)} needed. Free up space and try again.`,
    );
  }
}

/** DL の転送の失敗（lib/download.js の redirect）ごとの、詳しく（英語） */
const REDIRECT_DETAILS = {
  noLocation: (err) => `HTTP ${err.status} redirect without a Location header`,
  notHttps: (err) => `redirected to a non-HTTPS URL (${err.protocol})`,
  tooMany: (err) => `more than ${err.limit} redirects`,
};

/**
 * DL の部品（lib/download.js）の失敗の種類ごとの、失敗の種類（InstallFailure）と、画面の失敗の行に出す英語（HubInstallError の message）。
 * lib/download.js の reason の日本語は使わない（エンジンの配布物の文のため。種類ごとの値から作る）。
 * 取り消した（aborted）ときは、ここに来ない（CancelledError にする）
 */
const DOWNLOAD_FAILURES = {
  [DownloadErrorKind.HTTP]: (err) => [InstallFailure.DOWNLOAD, httpFailureMessage(err.status, err.retryAfter)],
  [DownloadErrorKind.REDIRECT]: (err) => [InstallFailure.DOWNLOAD, `${REDIRECT_DETAILS[err.redirect](err)}. Try again later.`],
  [DownloadErrorKind.STALLED]: () => [InstallFailure.DOWNLOAD_TIMEOUT, `no data for ${STALL_TIMEOUT_MS / 1000}s. Check your network and try again.`],
  [DownloadErrorKind.NETWORK]: (err) => [InstallFailure.DOWNLOAD, `${err.reason}. Check your network and try again.`],
  [DownloadErrorKind.SIZE]: (err) => [InstallFailure.SIZE, `got ${err.actual} bytes, expected ${err.expected}. Try again.`],
  [DownloadErrorKind.DISK_FULL]: () => [InstallFailure.DISK_FULL, 'the disk filled up during the download. Free up space and try again.'],
  [DownloadErrorKind.WRITE]: (err) => [
    InstallFailure.WRITE,
    `${err.noProgress ? 'a write made no progress' : err.reason}. Check that the data folder is writable.`,
  ],
};

/** 途中のファイルを作れない、閉じられないときの失敗（DL の途中で書けないときと同じ Write failed） */
function writeFailure(err) {
  return new HubInstallError(...DOWNLOAD_FAILURES[DownloadErrorKind.WRITE]({ reason: err.message }));
}

/** 途中のファイルを、hub のフォルダを作ってから、書くために開く。作れない、開けないときは HubInstallError を投げる */
async function openPartial(partial) {
  try {
    fs.mkdirSync(path.dirname(partial), { recursive: true });
    return await fs.promises.open(partial, 'w');
  } catch (err) {
    throw writeFailure(err);
  }
}

/** 4 と 5. DL して、大きさと checksum を照らす。取り消したら CancelledError、失敗したら HubInstallError を投げる */
async function downloadModel(hub, uuid, file, partial, signal, onProgress) {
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
  const handle = await openPartial(partial);
  let sha256;
  try {
    sha256 = await downloadFile(url, file.size, handle, { onBytes, signal });
  } catch (err) {
    // 閉じるのにも失敗したときは、DL の失敗（取り消し）のほうを知らせる
    await handle.close().catch(() => {});
    if (err.kind === DownloadErrorKind.ABORTED) throw new CancelledError();
    throw new HubInstallError(...DOWNLOAD_FAILURES[err.kind](err));
  }
  try {
    await handle.close();
  } catch (err) {
    throw writeFailure(err);
  }
  onProgress({ step: InstallStep.VERIFYING, downloaded, total: file.size });
  if (sha256 !== file.checksum) {
    throw new HubInstallError(InstallFailure.CHECKSUM, 'the file may be corrupted. Try again.');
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
 * 6. エンジンの install に、DL したファイルを file として渡す。失敗したら HubInstallError を投げる。POST を送ったあとに、時間切れか、
 * つながりが切れて答えが分からなかったときは、エンジンが入れたかもしれないので maybeInstalled にする（送れなかったとき、エンジンが
 * はっきり失敗を返したときは、そうしない）。
 * ファイルは、Node.js 19.8 からの fs.openAsBlob() で、ディスクから読みながら渡す（古い Node.js では、全部をメモリに読んでから渡す）。
 * onSend は、POST を送る直前に呼ぶ（これより前にやめれば、エンジンには入らない）
 */
async function postToEngine(engineUrl, uuid, partial, onSend) {
  const blob = typeof fs.openAsBlob === 'function' ? await fs.openAsBlob(partial) : new Blob([await fs.promises.readFile(partial)]);
  const form = new FormData();
  form.append('file', blob, `${uuid}.aivmx`);
  let response;
  onSend();
  try {
    response = await fetch(`${engineUrl}/aivm_models/install`, { method: 'POST', body: form, signal: AbortSignal.timeout(INSTALL_TIMEOUT_MS) });
  } catch (err) {
    if (err.name === 'TimeoutError') {
      throw new HubInstallError(
        InstallFailure.INSTALL_TIMEOUT,
        `no response in ${INSTALL_TIMEOUT_MS / 60000} min. It may be installed; reopen to check.`,
        { maybeInstalled: true },
      );
    }
    const reason = err.cause?.message ?? err.message;
    if (NOT_SENT_CODES.has(err.cause?.code)) {
      throw new HubInstallError(InstallFailure.INSTALL, `cannot reach the engine: ${reason}. Check that it is running.`);
    }
    throw new HubInstallError(
      InstallFailure.INSTALL,
      `the engine's response was cut off: ${reason}. It may be installed; reopen to check.`,
      { maybeInstalled: true },
    );
  }
  if (response.ok) return;
  const detail = await detailOf(response);
  throw new HubInstallError(
    InstallFailure.INSTALL,
    detail === null ? `engine returned HTTP ${response.status}. Try again.` : `engine returned HTTP ${response.status}: ${detail}`,
  );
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

/** 8. /speakers に、そのモデルの話者が全員出るまで待つ。SPEAKERS_TIMEOUT_MS たっても出なければ HubInstallError を投げる */
async function waitForSpeakers(engineUrl, speakers) {
  const deadline = Date.now() + SPEAKERS_TIMEOUT_MS;
  for (;;) {
    const uuids = await speakerUuidsOf(engineUrl);
    if (uuids !== null && speakers.every((speaker) => uuids.has(speaker.uuid))) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, SPEAKERS_POLL_MS));
  }
  throw new HubInstallError(
    InstallFailure.NOT_LISTED,
    `not in the voice list after ${SPEAKERS_TIMEOUT_MS / 1000}s. Restart the engine and reopen.`,
  );
}

/**
 * 入れた記録の印を消す。消せずに残ったら覚え（unreleasedLocks）、消せたら忘れる。例外は投げない（記録は、もう書けているため）。
 * 消せたかは、例外ではなく、印が残っているかで決める（releaseLockFile() は、印の中身を読めないと、消さずに何も言わず終わるため）。
 * 消した直後にほかのプロセスが印を作ると、それも覚えるが、releaseLockFile() はほかのプロセスの印を消さないので、害はない
 */
function releaseRecordLock(lockFile) {
  try {
    releaseLockFile(lockFile);
  } catch {
    // 消せなかった（下で、残っているかを見る）
  }
  if (fs.existsSync(lockFile)) unreleasedLocks.add(lockFile);
  else unreleasedLocks.delete(lockFile);
}

/** 入れた記録の印を取ってみる。前に消せなかった自分の印を覚えていれば、先に消し直す。取れたら true */
function tryLockRecord(lockFile) {
  if (unreleasedLocks.has(lockFile)) releaseRecordLock(lockFile);
  if (!acquireLockFile(lockFile)) return false;
  // 取れたのは新しい印なので、使っている途中に消し直さないよう、忘れる
  unreleasedLocks.delete(lockFile);
  return true;
}

/**
 * 入れた記録の印を取る（ファイルの頭の「入れた記録」）。取れなければ、待って取り直す（前に消せなかった自分の印は、そのたびに消し直す）。
 * 待っても取れなければ、画面に出す英語の理由で例外を投げる
 */
async function lockRecord(lockFile) {
  const deadline = Date.now() + RECORD_LOCK_TIMEOUT_MS;
  while (!tryLockRecord(lockFile)) {
    if (Date.now() >= deadline) throw new Error('another process is still writing it');
    await new Promise((resolve) => setTimeout(resolve, RECORD_LOCK_RETRY_MS));
  }
}

/** 入れた記録を読み、その声を足したもの（同じ UUID があれば置き換える）に置き換える（別の名前で書いてから置き換える） */
function replaceRecord(file, entry) {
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

/**
 * 7. 入れた記録に、その声を書き足す（印を持っている間に、読んで置き換える）。書けなければ例外を投げる（印を消せないだけなら投げない。
 * 次に書くときに消し直す）
 */
async function appendRecord(dataDir, entry) {
  const file = path.join(getHubDir(dataDir), RECORD_FILE);
  const lockFile = `${file}.lock`;
  await lockRecord(lockFile);
  try {
    replaceRecord(file, entry);
  } finally {
    releaseRecordLock(lockFile);
  }
}

/** 入れたあとに焦点を置く話者とスタイル（styleIndex 番目のスタイル。hub/models.js と同じく、話者ごとのスタイルを並んだ順につないで数える） */
function targetOf(speakers, styleIndex) {
  const styles = speakers.flatMap((speaker) => speaker.styles.map((styleName) => ({ speakerUuid: speaker.uuid, styleName })));
  return styles[styleIndex] ?? (speakers.length > 0 ? { speakerUuid: speakers[0].uuid, styleName: null } : null);
}

/**
 * DL の途中のファイルを消す。消せたか、なかったら null、消せなかったら、そのパスを返す（画面が、手で消すように知らせる。
 * 消せなくても続ける。次に同じ声を入れるときに、書き直す）
 */
function removePartial(partial) {
  if (partial === null) return null;
  try {
    fs.rmSync(partial, { force: true });
    return null;
  } catch {
    // Windows で、ほかのプロセスが開いているときなど
    return partial;
  }
}

/** AivisHub の声を DL して入れる（ファイルの頭の説明） */
async function installHubModel({ uuid, styleIndex, engine, env, dataDir, signal, onProgress = () => {}, onSend = () => {} }) {
  let partial = null;
  let recordError = null;
  let recording = null;
  // 入れた記録を書く（書けなくても続け、理由を結果に添える。2 回目からは、1 回目の書き込みを待つだけ。ファイルの頭の「入れた記録」）
  const record = (file) => {
    recording ??= appendRecord(dataDir, { uuid, name: file.name, version: file.version, installedAt: new Date().toISOString() }).catch((err) => {
      recordError = err.message;
    });
    return recording;
  };
  try {
    partial = partialFileOf(dataDir, uuid);
    const engineUrl = localEngineUrl(engine, env);
    const file = await fetchModelFile(engine.hub, uuid, signal);
    throwIfCancelled(signal);
    checkFreeSpace(dataDir, file.size);
    await downloadModel(engine.hub, uuid, file, partial, signal, onProgress);
    throwIfCancelled(signal);
    // ここからは取り消さない（ファイルの頭の「取り消す」）
    onProgress({ step: InstallStep.INSTALLING, downloaded: file.size, total: file.size });
    try {
      await postToEngine(engineUrl, uuid, partial, () => onSend(() => record(file)));
    } catch (err) {
      if (err.maybeInstalled) await record(file);
      throw err;
    }
    await record(file);
    await waitForSpeakers(engineUrl, file.speakers);
    return { outcome: 'done', target: targetOf(file.speakers, styleIndex), name: file.name, recordError, leftover: removePartial(partial) };
  } catch (err) {
    const leftover = removePartial(partial);
    if (err instanceof CancelledError) return { outcome: 'cancelled', leftover };
    if (err instanceof HubInstallError) return { outcome: 'failed', reason: err.reason, message: err.message, recordError, leftover };
    return { outcome: 'failed', reason: InstallFailure.UNEXPECTED, message: `unexpected error: ${err.message}. Try again.`, recordError, leftover };
  }
}

module.exports = { InstallStep, InstallFailure, installHubModel, partialFileOf };
