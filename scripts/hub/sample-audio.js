/**
 * AivisHub の声の試し聞きの音声（/voice-reply:fullvoice。#68）
 *
 * まだ入っていない AivisHub の声は、AivisHub の試し聞きの音声を鳴らす（読む文は声ごとに違う。こちらで決めた文で作る API は
 * キーが要るので使わない。#68 で決めた）。音声は、声を選ぶ画面で、その行に焦点が来て鳴らすときだけ落とし、URL ごとに 1 回だけ落として
 * 取っておく（次からは落とさずに鳴らす）。焦点の近くの声を、裏で落としておくことはしない。
 *
 *   isPlayableSample(url, platform)  その OS で鳴らせる音声か（url が null なら false）。鳴らすのは、先に起動しておいた再生のプロセス
 *                                    （lib/wav-player.js）で、Mac は AVAudioPlayer なので WAV も m4a も鳴らせる。Windows は
 *                                    System.Media.SoundPlayer なので WAV だけ。Windows の m4a は、実機で確かめるまで（#80）、
 *                                    音声のないものと同じに扱う（#68 で決めた）
 *   new SampleAudio(hubDir)  hubDir（lib/paths.js の getHubDir()）の下の samples/ に取っておく
 *     has(url)   落として取ってあるか（すぐに鳴らせるか）
 *     file(url)  取ってある音声のパス。なければ落として取っておく（同じ URL を落としている途中なら、それを待つ）。
 *                落とせなかったとき（大きさが上限を超えたときを含む）は null で resolve する（reject しない）
 * 大きさの上限（MAX_BYTES）は、受け取りながら数え、超えたら、そこで受け取りをやめる（全部を受け取ってから捨てない）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** OS ごとに、鳴らせる音声の拡張子 */
const PLAYABLE_EXTENSIONS = {
  darwin: ['.wav', '.m4a'],
  win32: ['.wav'],
};
/** 取っておくフォルダ（hubDir の下） */
const SAMPLE_DIR = 'samples';
/** 1 つの音声を落とすのを待つ上限 */
const DOWNLOAD_TIMEOUT_MS = 15 * 1000;
/** 1 つの音声の大きさの上限（試し聞きの音声は数百 KB。これを超えるものは落とさない） */
const MAX_BYTES = 20 * 1024 * 1024;

/** URL の拡張子（小文字。クエリは見ない）。URL として読めなければ空 */
function extensionOf(url) {
  try {
    return path.extname(new URL(url).pathname).toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 応答の中身を、受け取りながら合計の大きさを数えて読む。上限（MAX_BYTES）を超えたら、そこで受け取りをやめて（for await を抜けると、
 * 中身の流れが止められ、つなぎも切れる）null を返す
 */
async function readLimited(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

/** その OS で鳴らせる音声か（ファイルの頭の説明） */
function isPlayableSample(url, platform) {
  return url !== null && (PLAYABLE_EXTENSIONS[platform] ?? []).includes(extensionOf(url));
}

/** 試し聞きの音声を、落として取っておくもの（ファイルの頭の説明） */
class SampleAudio {
  #dir;
  /** 落としている途中の URL ごとの Promise（同じ URL を 2 回落とさない） */
  #inFlight = new Map();

  constructor(hubDir) {
    this.#dir = path.join(hubDir, SAMPLE_DIR);
  }

  /** 取っておく場所（URL の sha256 の頭 32 文字と、URL の拡張子） */
  #pathOf(url) {
    return path.join(this.#dir, `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 32)}${extensionOf(url)}`);
  }

  has(url) {
    return fs.existsSync(this.#pathOf(url));
  }

  file(url) {
    if (this.has(url)) return Promise.resolve(this.#pathOf(url));
    const running = this.#inFlight.get(url);
    if (running !== undefined) return running;
    const download = this.#download(url).finally(() => this.#inFlight.delete(url));
    this.#inFlight.set(url, download);
    return download;
  }

  /** 落として、別の名前で書いてから置き換える。落とせない、大きすぎる、空、書けないときは null（後片付けに失敗しても null） */
  async #download(url) {
    const file = this.#pathOf(url);
    const temp = `${file}.${process.pid}.tmp`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) return null;
      const body = await readLimited(response);
      if (body === null || body.length === 0) return null;
      fs.mkdirSync(this.#dir, { recursive: true });
      fs.writeFileSync(temp, body);
      fs.renameSync(temp, file);
      return file;
    } catch {
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        // 書くときの別の名前のファイルを消せなくても（取っておくフォルダの親が普通のファイルのときなど）、null で答える
      }
      return null;
    }
  }
}

module.exports = { isPlayableSample, SampleAudio };
