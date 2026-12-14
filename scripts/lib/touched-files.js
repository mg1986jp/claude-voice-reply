/**
 * 返事で触ったファイルの書き留めと、その返事の作業の場所
 *
 * PostToolUse フック（record-touched-file.js）が、Claude が読んだり直したりしたファイルのパスを、タブ（セッション）ごとの
 * touched-<タブ> に、直したか読んだかを付けて1行ずつ書き足す。Stop フック（speak.js）が replyPlace() で取り出して、その返事の作業の場所を決める。
 *   取り出すときは、名前を変えてから読んで消す。名前を変えたあとに書き足された分は新しい touched-<タブ> に入り、次の返事の分になる
 *   場所が分かった返事では、その読み方を place-<タブ> に書いておき、場所が分からない返事（ファイルを触らない返事など）で使う。
 *   使ったときも、place-<タブ> の時刻を新しくする（片付けまでの時間を「最後に使ってから」数え、ファイルを触らずに話すだけのタブでも、
 *   場所が消えないようにするため）
 * どちらもデータフォルダの tmp/ に置き、PLACE_MAX_AGE_MS より長く更新されていなければ、読み上げの最後に片付ける。
 * OS に依存しない（Node の標準モジュールだけ）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { workPlace, systemPlaceEnv } = require('./work-place');
const { readPlace } = require('./place-reading');

/**
 * これより長く更新されていない書き留めと「最後に分かった場所」は片付ける（lib/speech-queue.js のタブごとの一時ファイルと同じ）。
 * 「最後に分かった場所」は使うたびに時刻を新しくするので、最後に使ってから数える
 */
const PLACE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 片付けの対象: touched-<タブ>、その取り出し中のもの（touched-<タブ>.<PID>）、place-<タブ>、その書きかけ（place-<タブ>.<PID>） */
const PLACE_FILE_PATTERN = /^(?:touched|place)-[0-9a-f]{16}(?:\.\d+)?$/;

/** タブごとのファイルの名前に使う、セッション番号から作った印（lib/speech-queue.js と同じ作り方） */
function sessionHash(sessionId) {
  return crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

function touchedPath(workDir, sessionId) {
  return path.join(workDir, `touched-${sessionHash(sessionId)}`);
}

function placePath(workDir, sessionId) {
  return path.join(workDir, `place-${sessionHash(sessionId)}`);
}

/**
 * 触ったファイルを書き足す。1行に1つ、JSON で書く（パスの中の改行で行が割れないため）
 * @param {boolean} edited 直したか（false なら、読んだだけ）
 */
function recordTouchedFile(workDir, sessionId, file, edited) {
  fs.mkdirSync(workDir, { recursive: true });
  fs.appendFileSync(touchedPath(workDir, sessionId), `${JSON.stringify({ file, edited })}\n`);
}

/**
 * 書き留めの1行を { file, edited } にする。読めない形の行は null。
 * 0.12.1 までは、パスだけを JSON の文字列で書いていた。直したか読んだかは分からないので、読んだものとして扱う
 */
function parseTouchedLine(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof entry === 'string') return { file: entry, edited: false };
  return typeof entry?.file === 'string' ? { file: entry.file, edited: entry.edited === true } : null;
}

/**
 * 書き留めたファイルを、書いた順に取り出す（取り出した分は消す）。書き留めがなければ空の並び。読めない形の行は飛ばす
 * @returns {{ file: string, edited: boolean }[]}
 */
function takeTouchedFiles(workDir, sessionId) {
  const taking = `${touchedPath(workDir, sessionId)}.${process.pid}`;
  try {
    fs.renameSync(touchedPath(workDir, sessionId), taking);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const text = fs.readFileSync(taking, 'utf8');
  fs.rmSync(taking, { force: true });
  return text.split('\n').map(parseTouchedLine).filter((entry) => entry !== null);
}

/** 場所の読み方を書いておく。一時ファイルに書いてから置き換えるので、途中の状態は読まれない */
function saveLastPlace(workDir, sessionId, place) {
  const file = placePath(workDir, sessionId);
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, place);
  fs.renameSync(tmp, file);
}

/**
 * 書いておいた場所の読み方を使う。なければ空文字。
 * 使ったときは、ファイルの時刻を新しくする（片付けまでの時間を、最後に使ってから数えるため）。時刻を新しくできないときは例外を出す
 * （場所を書いておけないときと同じく、replyPlace() は場所を読まない）
 */
function useLastPlace(workDir, sessionId) {
  const file = placePath(workDir, sessionId);
  let place;
  try {
    place = fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const now = new Date();
  fs.utimesSync(file, now, now);
  return place;
}

/**
 * その返事の作業の場所の読み方（1つだけ選んだ場所の、最後のフォルダの名前）。
 * その返事で場所が分からないときは、そのタブで最後に分かった場所（使ったら、その時刻を新しくする）。
 * それもないときや、途中で失敗したときは空文字（場所を読まない）
 * @param {() => object} makeEnv lib/work-place.js の workPlace() に渡す env を作る。テストで差し替える
 */
function replyPlace(workDir, sessionId, makeEnv = systemPlaceEnv) {
  try {
    const files = takeTouchedFiles(workDir, sessionId);
    const env = makeEnv();
    const dir = workPlace(files, env);
    const place = dir === null ? '' : readPlace(dir, env);
    if (place === '') return useLastPlace(workDir, sessionId);
    saveLastPlace(workDir, sessionId, place);
    return place;
  } catch {
    return '';
  }
}

/** 書き留めと「最後に分かった場所」のうち、PLACE_MAX_AGE_MS より長く更新されていないものを片付ける（終わったタブの分など） */
function cleanupPlaceFiles(workDir) {
  let names;
  try {
    names = fs.readdirSync(workDir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    if (!PLACE_FILE_PATTERN.test(name)) continue;
    const file = path.join(workDir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > PLACE_MAX_AGE_MS) fs.rmSync(file, { force: true });
    } catch {
      // 消されたばかりなどは無視する
    }
  }
}

module.exports = { recordTouchedFile, takeTouchedFiles, replyPlace, cleanupPlaceFiles, PLACE_MAX_AGE_MS };
