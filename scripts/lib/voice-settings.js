/**
 * 選んだ声（データフォルダの current-voice.json）
 *
 * 中身（#38 の「設定の持ち方」）:
 *   engine       エンジンの名前（エンジンの表 engines/catalog.js の name）。OS の声を選んだときは os
 *   speakerUuid  話者の UUID（エンジンの声のとき）
 *   styleId      スタイル ID（エンジンの声のとき。エンジンごとの番号なので、engine と一緒に使う）
 *   speakerName  表示用の、話者の名前
 *   styleName    表示用の、スタイルの名前。保存したスタイルがエンジンにないとき、同じ話者の同じ名前のスタイルを探すのにも使う
 *   osVoice      OS の声の名前（ないこともある）。OS の声を選んだときと、エンジンが応答しなくて OS の声で読むときに使う
 *
 * 環境変数（VOICE_REPLY_ENGINE、VOICE_REPLY_（接頭辞）_STYLE、VOICE_REPLY_MAC_VOICE、VOICE_REPLY_WIN_VOICE）は、
 * このファイルより先に効く（voices/index.js、voices/engine-voice.js、voices/mac-say.js、voices/windows-sapi.js）。
 *
 * 書く人と書き方（同時に書いても、書きかけのファイルを読まれず、選んだ声が消えないように）:
 *   setup の worker（setup-worker.js）  writeVoiceIfAbsent()。別の名前に書いてから、ハードリンクで current-voice.json を作る。
 *                                       リンクは原子的で、すでにある current-voice.json を上書きしない（まだ声を選んでいない人にだけ、初期の声を書く）
 *   声を選ぶ画面（#29）                 writeVoice()。別の名前に書いてから、rename で current-voice.json に置き換える（いつも上書きする）
 *   どちらが先でも、選んだ声が残る（画面が先なら worker のリンクは失敗し、worker が先なら画面が置き換える）。
 *   画面が 2 つ同時に書いたときは、あとに置き換えたほうが残る（どちらも書き終えたファイルなので、壊れない）
 *
 * ファイルの名前は、0.9.0 までは voice.json だった。中身が「今選んでいる声」の記録なので、0.10.0 で current-voice.json に変えた。
 * 使っている人はいない前提で、古い名前のファイルは読まず、移さない（残っていても使わない）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getVoiceFile } = require('./paths');

/** 文字列ならそのまま、そうでなければ null */
function textOrNull(value) {
  return typeof value === 'string' ? value : null;
}

/**
 * 選んだ声を読む。ファイルがない、読めない、形が合わないときは null（声を選んでいないとして扱う）。
 * エンジンの名前が表にあるかは、読む側（voices/index.js）が確かめる
 * @param {string|null} dataDir  データフォルダ（Claude Code から渡されていなければ null）
 * @returns {{ engine: string, speakerUuid?: string|null, styleId?: number, speakerName?: string|null, styleName?: string|null, osVoice: string|null }|null}
 */
function readVoice(dataDir) {
  if (!dataDir) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(getVoiceFile(dataDir), 'utf8'));
  } catch {
    return null;
  }
  if (typeof data?.engine !== 'string') return null;
  const osVoice = textOrNull(data.osVoice);
  if (data.engine === 'os') return { engine: 'os', osVoice };
  if (!Number.isSafeInteger(data.styleId)) return null;
  return {
    engine: data.engine,
    speakerUuid: textOrNull(data.speakerUuid),
    styleId: data.styleId,
    speakerName: textOrNull(data.speakerName),
    styleName: textOrNull(data.styleName),
    osVoice,
  };
}

/** current-voice.json があるか（中身が読めるかは問わない。読めない current-voice.json も、writeVoiceIfAbsent() は上書きしない） */
function hasVoiceFile(dataDir) {
  return fs.existsSync(getVoiceFile(dataDir));
}

/**
 * まだ声を選んでいなければ（current-voice.json がなければ）、voice を書く。書いたら true、すでにあれば false（ほかの失敗は例外を投げる）。
 * 書き方は、ファイルの頭の説明を参照（別の名前に書いてから、ハードリンクで作る）
 * @param {string} dataDir  データフォルダ
 * @param {object} voice    書く声（ファイルの頭の「中身」の形）
 */
function writeVoiceIfAbsent(dataDir, voice) {
  return withTempFile(dataDir, voice, (temp) => linkUnlessExists(temp, getVoiceFile(dataDir)));
}

/**
 * 選んだ声を書く。すでに current-voice.json があれば置き換える（失敗は例外を投げる）。
 * 書き方は、ファイルの頭の説明を参照（別の名前に書いてから、rename で置き換える。読む側は、書きかけのファイルを読まない）
 * @param {string} dataDir  データフォルダ
 * @param {object} voice    書く声（ファイルの頭の「中身」の形）
 */
function writeVoice(dataDir, voice) {
  withTempFile(dataDir, voice, (temp) => fs.renameSync(temp, getVoiceFile(dataDir)));
}

/**
 * voice を一時ファイル（current-voice.json.（pid）.tmp）に書いてから、place(一時ファイル) で current-voice.json にする。
 * place の結果を返す。終わったら（失敗しても）一時ファイルを消す（rename したあとは、もうないので何もしない）
 */
function withTempFile(dataDir, voice, place) {
  const temp = path.join(dataDir, `current-voice.json.${process.pid}.tmp`);
  fs.mkdirSync(dataDir, { recursive: true });
  // 前に同じ pid の処理が、current-voice.json を作ったあと一時ファイルを消す前に落ちていると、一時ファイルが current-voice.json と同じ中身を
  // 指して（ハードリンクのまま）残っている。そのまま書くと current-voice.json まで書き換わるので、先に消してから、新しいファイルとして書く
  // （消すのは一時ファイルの名前だけで、current-voice.json は変わらない）
  fs.rmSync(temp, { force: true });
  try {
    fs.writeFileSync(temp, `${JSON.stringify(voice, null, 2)}\n`);
    return place(temp);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** temp を指すハードリンク file を作る。作れたら true、file がすでにあれば false（ほかの失敗は例外を投げる） */
function linkUnlessExists(temp, file) {
  try {
    fs.linkSync(temp, file);
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return false;
  }
}

module.exports = { readVoice, hasVoiceFile, writeVoiceIfAbsent, writeVoice };
