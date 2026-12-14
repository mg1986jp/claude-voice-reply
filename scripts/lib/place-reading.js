/**
 * 作業の場所（フォルダのパス）を、読み上げる文字に直す
 *
 * 読むのは、最後のフォルダの名前だけ（#97）。そこまでの道のりは読まない（深い場所では、本題を読み始めるまでが長くなるため）。
 *
 * 名前の直し方:
 *   頭の「数字＋_」を外す（並べるための番号のため。例：020_家族共有 → 家族共有）
 *   記号と空白（_ - . ・ | など）は半角スペースにする（間をあけず、1つの名前として続けて読ませる）。頭と終わりの記号は落とす
 *   （例：_projects → projects、voice-reply → voice reply。Haruka は「_」を「アンダーライン」と読むため）
 *   英語の名前は、そのまま声に任せる
 *   Mac のファイル名は濁点を分けた形（NFD）のことがあるので、NFC にそろえる
 *
 * OS に依存しない（パスの扱いは env.pathApi で決める）。
 */
'use strict';

/** 記号と空白の続き */
const SYMBOLS = /[\p{P}\p{S}\p{Z}\s]+/gu;
/** フォルダの名前の頭の「数字＋_」（並べるための番号） */
const NUMBER_PREFIX = /^\d+_/;

function readFolderName(name) {
  return name.replace(NUMBER_PREFIX, '').normalize('NFC').replace(SYMBOLS, ' ').trim();
}

/**
 * 場所の読み方。読む名前がないとき（Windows のドライブの一番上、記号だけの名前）は空文字
 * @param {string} dir 場所のフォルダ（lib/work-place.js の workPlace() が返したもの。Mac などは渡されたパス、Windows は本当のパス）
 * @param {{ pathApi: object }} env lib/work-place.js の workPlace() と同じ env。pathApi は path.win32 か path.posix
 */
function readPlace(dir, env) {
  return readFolderName(env.pathApi.basename(dir));
}

module.exports = { readPlace, readFolderName };
