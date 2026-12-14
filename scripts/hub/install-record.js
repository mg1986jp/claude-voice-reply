/**
 * 入れた記録（データフォルダの hub/installed.json）の読み書き。/voice-reply:fullvoice で、このプラグインがエンジンに入れた声を書いておく
 *
 *   appendRecord(dataDir, entry)   記録に、その声を書き足す（同じ UUID があれば置き換える）。書けなければ例外を投げる（message は画面に出す英語の理由）
 *   recordedVoices(dataDir)        記録にある声 [{ uuid, name }]（UUID の形でないものは除く）。記録がない、読めないときは空
 *   forgetVoices(dataDir, uuids)   記録から、その UUID の声を外す（外す声が記録になければ書かない）。書けなければ例外を投げる
 *
 * 書くのは、声を入れる処理（hub/installer.js。いつ書くかは、そのファイルの頭の「入れた記録」）と、前に入れた声を消す処理（hub/old-voices.js）。
 * 消すのは、この記録にある声だけ（まおとコハク、アプリで自分で入れた声は、記録にないので消さない。#68）。
 * 記録にあってもエンジンにない声は、もう消えたもの（入らなかった、手で消した）として扱い、次に声を決めたときに記録から外す。
 *
 * 形: { format, models: [{ uuid, name, version, installedAt }] }。uuid は AivisHub の声のモデルの UUID（エンジンのモデルの UUID と同じ）
 *
 * 書き方:
 *   - 読んでから置き換えるまでは、hub/installed.json.lock の印（engines/engine-files.js の acquireLockFile()）を持って行う。2 つのタブの係が
 *     同時に書いて、片方の声が記録から消えないため。ほかのプロセスが印を持っていれば、RECORD_LOCK_TIMEOUT_MS まで待って取り直し、
 *     それでも取れなければ書かない（例外を投げる）
 *   - 書いたあとに印を消せなかったら（Windows で、ほかのプロセスが開いているときなど）、その印を覚えておき（unreleasedLocks）、次に印を取る
 *     前に消し直す。印の pid のプロセス（この係）は動き続けるので、残したままだと、この係もほかの係も、ずっと印を取れないため。
 *     覚えていない自分の印（使っている途中のもの）は、ほかのプロセスの印と同じに待つ（再入はしない）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getHubDir } = require('../lib/paths');
const { acquireLockFile, releaseLockFile } = require('../engines/engine-files');

/** 入れた記録のファイル（hub の下） */
const RECORD_FILE = 'installed.json';
/** 入れた記録の形の版（ファイルの頭の「形」）。形を変えたら上げる */
const RECORD_FORMAT = 1;
/** 入れた記録の印を、ほかのプロセスが持っているときに、取り直す間隔 */
const RECORD_LOCK_RETRY_MS = 100;
/**
 * 入れた記録の印を待つ上限。印を持つのは、小さなファイルを読んで置き換える間だけ（ふつうは数ミリ秒）なので、3 秒で取れなければ、
 * 待っても取れない見込み（残った印の pid が、ほかのプロセスに使い回されたときなど）。係がシグナルで終わるときも、ここまで待つ
 */
const RECORD_LOCK_TIMEOUT_MS = 3 * 1000;
/** 声のモデルの UUID の形（ファイルの名前と、エンジンの API の道に使うので、この形のものだけを使う。2026-12-11 の 78 件は、どれもこの形） */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 書いたあとに消せずに残った、このプロセスの、入れた記録の印のパス（ファイルの頭の「書き方」。次に印を取る前に消し直す） */
const unreleasedLocks = new Set();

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
 * 入れた記録の印を取る（ファイルの頭の「書き方」）。取れなければ、待って取り直す（前に消せなかった自分の印は、そのたびに消し直す）。
 * 待っても取れなければ、画面に出す英語の理由で例外を投げる
 */
async function lockRecord(lockFile) {
  const deadline = Date.now() + RECORD_LOCK_TIMEOUT_MS;
  while (!tryLockRecord(lockFile)) {
    if (Date.now() >= deadline) throw new Error('another process is still writing it');
    await new Promise((resolve) => setTimeout(resolve, RECORD_LOCK_RETRY_MS));
  }
}

/** 入れた記録のファイルのパス */
function recordFileOf(dataDir) {
  return path.join(getHubDir(dataDir), RECORD_FILE);
}

/** 入れた記録の models。ない、読めない、形の違う記録は、空の記録として扱う（書くときは、空の記録から書き直す） */
function readModels(file) {
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    return record?.format === RECORD_FORMAT && Array.isArray(record.models) ? record.models : [];
  } catch {
    return [];
  }
}

/** 入れた記録を、models に置き換える（別の名前で書いてから置き換える） */
function writeModels(file, models) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ format: RECORD_FORMAT, models }, null, 2));
  fs.renameSync(temp, file);
}

/**
 * 印を持っている間に、記録の models を読み、change(models) が返したものに置き換える。change が同じ並びをそのまま返したら書かない。
 * 書けなければ例外を投げる（印を消せないだけなら投げない。次に書くときに消し直す）
 */
async function updateRecord(dataDir, change) {
  const file = recordFileOf(dataDir);
  const lockFile = `${file}.lock`;
  await lockRecord(lockFile);
  try {
    const models = readModels(file);
    const changed = change(models);
    if (changed !== models) writeModels(file, changed);
  } finally {
    releaseRecordLock(lockFile);
  }
}

/** 記録に、その声を書き足す（同じ UUID があれば置き換える）。書けなければ例外を投げる */
function appendRecord(dataDir, entry) {
  return updateRecord(dataDir, (models) => [...models.filter((model) => model?.uuid !== entry.uuid), entry]);
}

/**
 * 記録にある声（UUID が文字列で、UUID の形のものだけ）。uuid は、エンジンの答えと比べられるよう小文字にそろえる。name は画面に出す名前（文字列でなければ UUID）
 * @returns {{ uuid: string, name: string }[]}
 */
function recordedVoices(dataDir) {
  return readModels(recordFileOf(dataDir))
    .filter((model) => typeof model?.uuid === 'string' && UUID_PATTERN.test(model.uuid))
    .map(({ uuid, name }) => ({ uuid: uuid.toLowerCase(), name: typeof name === 'string' ? name : uuid }));
}

/** 記録から、その UUID（小文字）の声を外す。書けなければ例外を投げる */
function forgetVoices(dataDir, uuids) {
  const gone = new Set(uuids);
  return updateRecord(dataDir, (models) => {
    const rest = models.filter((model) => !gone.has(String(model?.uuid).toLowerCase()));
    return rest.length === models.length ? models : rest;
  });
}

module.exports = { UUID_PATTERN, appendRecord, recordedVoices, forgetVoices };
