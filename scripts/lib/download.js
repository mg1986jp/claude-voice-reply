/**
 * 1 つのファイルを落として、開いたファイルに書き足す部品。エンジンの配布物（engines/installer.js）と、AivisHub の声（hub/installer.js）の
 * 両方が使う（同じことをするファイルを増やさない。#68 で決めた）
 *
 *   downloadFile(url, expectedSize, handle, { onBytes, signal })  落として handle に書き足し、sha256（16 進の小文字）で resolve する
 *       expectedSize  落としたものの大きさ（バイト）。違えば失敗にする
 *       onBytes       届いたバイト数を知らせる（書き終えてから呼ぶ）
 *       signal        外から途中でやめるための AbortSignal（AivisHub の声を落としている途中の Esc）。なくてもよい
 *
 * 失敗はどれも DownloadError（kind が DownloadErrorKind のどれか）で投げる。使う人に見せる文は、使う側が kind から決める
 * （エンジンの配布物と AivisHub の声で、何を確かめれば直るかが違うため。reason の日本語は、エンジンの配布物の文がそのまま使う。
 * 英語の文を作る AivisHub の声は、reason の代わりに、種類ごとの値（redirect、noProgress など）から文を作る）。
 *   discardBody(response)  使わない答えの本文を、読まずに捨てる（reject しない）
 *   retryAfterSeconds(value, now)  答えの Retry-After（秒数か HTTP の日付）を、待つ秒数にする。読めなければ null
 *
 * 落とす途中で STALL_TIMEOUT_MS のあいだ何も届かなければやめる。転送（3xx）は自分でたどり、転送先は https だけを許す
 * （fetch に任せると、https から http への転送もたどってしまう。落としたものは sha256 で照らすが、照らす前の中身も平文で流さない）。
 * 1 回の書き込みで全部を書けるとは限らない（書けた量は bytesWritten）ので、書けなかった残りを、全部書けるまで続けて書く。
 * 1 回の書き込みで 1 バイトも進まなければ、書き込みの失敗にする（止まらずに書き続けないため）
 */
'use strict';

const crypto = require('node:crypto');

/** 落とす途中で、これより長く何も届かなければやめる */
const STALL_TIMEOUT_MS = 60 * 1000;
/** たどる転送の回数の上限（GitHub のリリースは 1 回、AivisHub の落とし口も 1 回。fetch の初期値の 20 より小さくする） */
const MAX_REDIRECTS = 5;
/** 転送の答え（Location の先をたどる） */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * 落とすときの失敗の種類
 *   http       2xx でない答え（status。retryAfter は答えの Retry-After の値そのもの。なければ null）
 *   redirect   転送先が https でない、Location がない、転送が多すぎる（reason。redirect はどれか：noLocation（status）、
 *              notHttps（protocol）、tooMany（limit））
 *   stalled    STALL_TIMEOUT_MS のあいだ何も届かなかった
 *   network    つなげない、途中で切れた（reason。fetch の失敗の理由）
 *   size       落とした大きさが expectedSize と違う（actual、expected）
 *   diskFull   書く途中でディスクの空きがなくなった（ENOSPC）
 *   write      ほかの理由で書けない（reason。noProgress は、1 回の書き込みで 1 バイトも進まなかったとき）
 *   aborted    外から渡した signal でやめた
 */
const DownloadErrorKind = Object.freeze({
  HTTP: 'http',
  REDIRECT: 'redirect',
  STALLED: 'stalled',
  NETWORK: 'network',
  SIZE: 'size',
  DISK_FULL: 'diskFull',
  WRITE: 'write',
  ABORTED: 'aborted',
});

/** 落とすときの失敗。kind は DownloadErrorKind。種類ごとの値（status、retryAfter、reason、redirect、actual、expected など）を持つ */
class DownloadError extends Error {
  /**
   * @param {string} kind  DownloadErrorKind のどれか
   * @param {{ status?: number, retryAfter?: string | null, reason?: string, redirect?: string, protocol?: string, limit?: number,
   *   noProgress?: boolean, actual?: number, expected?: number }} [details]
   */
  constructor(kind, details = {}) {
    super(`${kind}${details.reason === undefined ? '' : `（${details.reason}）`}`);
    this.kind = kind;
    Object.assign(this, details);
  }
}

/** chunk を handle に書き足す（ファイルの頭の説明）。書けなければ DownloadError（diskFull か write）を投げる */
async function writeChunk(handle, chunk) {
  let written = 0;
  while (written < chunk.length) {
    let bytesWritten;
    try {
      ({ bytesWritten } = await handle.write(chunk, written, chunk.length - written));
    } catch (err) {
      // 前もってディスクの空きを確かめたあとに、ほかのものがディスクを使ったときなど（ディスクの空きを作れば直る）
      if (err.code === 'ENOSPC') throw new DownloadError(DownloadErrorKind.DISK_FULL);
      throw new DownloadError(DownloadErrorKind.WRITE, { reason: err.message });
    }
    if (bytesWritten === 0) throw new DownloadError(DownloadErrorKind.WRITE, { reason: '1 回の書き込みで、1 バイトも進まなかった', noProgress: true });
    written += bytesWritten;
  }
}

/**
 * 使わない答え（2xx でない答え、転送の答え）の本文を、読まずに捨てる（つないだ線を放す）。捨てられなくても reject しない
 * （本文の途中でつながりが切れたときなど。呼んだ側が、もう届いた状態の番号と Retry-After で失敗を知らせられるように）
 * @param {Response} response
 */
async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // 本文がもう失敗で終わっているとき（つながりが切れたなど）。この答えの本文は使わないので、知らせない
  }
}

/** url に GET し、転送をたどって、2xx の答えを返す（転送先は https だけ。ファイルの頭の説明） */
async function fetchFollowing(url, signal, restartTimer) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(current, { signal, redirect: 'manual' });
    restartTimer();
    if (!REDIRECT_STATUSES.has(response.status)) {
      if (response.ok) return response;
      await discardBody(response);
      throw new DownloadError(DownloadErrorKind.HTTP, { status: response.status, retryAfter: response.headers.get('retry-after') });
    }
    await discardBody(response);
    const location = response.headers.get('location');
    if (location === null) {
      throw new DownloadError(DownloadErrorKind.REDIRECT, { reason: `HTTP ${response.status} で、転送先（Location）がない`, redirect: 'noLocation', status: response.status });
    }
    const next = new URL(location, current);
    if (next.protocol !== 'https:') {
      throw new DownloadError(DownloadErrorKind.REDIRECT, { reason: `転送先が https でない（${next.protocol}）`, redirect: 'notHttps', protocol: next.protocol });
    }
    current = next.href;
  }
  throw new DownloadError(DownloadErrorKind.REDIRECT, { reason: `転送が ${MAX_REDIRECTS} 回を超えた`, redirect: 'tooMany', limit: MAX_REDIRECTS });
}

/** HTTP の日付の形（曜日の名前で始まる。IMF-fixdate、RFC 850、asctime のどれか） */
const HTTP_DATE_PATTERN = /^[A-Za-z]{3,9},? /;

/**
 * 答えの Retry-After の値を、待つ秒数にする。秒数（数字だけ）ならその秒数、HTTP の日付なら now からの秒数（切り上げ。過ぎていれば 0）。
 * ない、読めないときは null
 * @param {string | null | undefined} value
 * @param {number} [now]  今の時刻（ミリ秒）
 * @returns {number | null}
 */
function retryAfterSeconds(value, now = Date.now()) {
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) return Number(text);
  if (!HTTP_DATE_PATTERN.test(text)) return null;
  // HTTP の日付は、いつも GMT。asctime の形は時間帯を書かないので、手元の時刻として読まないよう、GMT を足して読む
  const at = Date.parse(/ GMT$/.test(text) ? text : `${text} GMT`);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

/** 落として handle に書き足し、sha256 で resolve する（ファイルの頭の説明） */
async function downloadFile(url, expectedSize, handle, { onBytes = () => {}, signal } = {}) {
  // 何も届かないときと、外の signal の、どちらでもやめる（AbortSignal.any() は Node 18.17 からなので使わない。README の Node 18 以上）
  const abort = new AbortController();
  let stalled = false;
  let timer;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      abort.abort();
    }, STALL_TIMEOUT_MS);
  };
  const abortFromOutside = () => abort.abort();
  signal?.addEventListener('abort', abortFromOutside, { once: true });
  if (signal?.aborted) abort.abort();
  restartTimer();
  const hash = crypto.createHash('sha256');
  try {
    const response = await fetchFollowing(url, abort.signal, restartTimer);
    let size = 0;
    for await (const chunk of response.body) {
      restartTimer();
      hash.update(chunk);
      size += chunk.length;
      await writeChunk(handle, chunk);
      onBytes(chunk.length);
    }
    // 書いている間にやめたときは、届いた分で大きさを比べずに、やめたことにする
    if (signal?.aborted) throw new DownloadError(DownloadErrorKind.ABORTED);
    if (size !== expectedSize) throw new DownloadError(DownloadErrorKind.SIZE, { actual: size, expected: expectedSize });
  } catch (err) {
    if (signal?.aborted) throw new DownloadError(DownloadErrorKind.ABORTED);
    if (err instanceof DownloadError) throw err;
    if (stalled) throw new DownloadError(DownloadErrorKind.STALLED);
    throw new DownloadError(DownloadErrorKind.NETWORK, { reason: err.cause?.message ?? err.message });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromOutside);
  }
  return hash.digest('hex');
}

module.exports = { STALL_TIMEOUT_MS, DownloadErrorKind, DownloadError, downloadFile, discardBody, retryAfterSeconds };
