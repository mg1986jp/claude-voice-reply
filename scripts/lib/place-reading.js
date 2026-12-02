/**
 * 作業の場所（フォルダのパス）を、読み上げる文字に直す
 *
 * 読み始め:
 *   グーグルドライブのマイドライブ  Mac は「グーグルドライブ、（アカウント）、」、Windows は「（文字）ドライブ、グーグルドライブ、」のあとに、
 *                                  マイドライブより下を読む（マイドライブは読まない）
 *   グーグルドライブの共有ドライブ  マイドライブと同じ頭に「共有ドライブ、」を足し、その下を読む
 *   ホームの下                      ホームのあとから読む（ユーザー名は読まない）。ホームの下かは、場所と同じ形のホーム（env.homePlacePath）で見て、
 *                                  見つからなければ本当のパスのホームを場所と同じ形にしたもの（env.realHomePlacePath）でも見る
 *   それ以外                        Mac は一番上から読む。Windows は「（文字）ドライブ、」から読む（例：D:\data → Dドライブ、data）
 *
 * グーグルドライブの場所:
 *   Mac      ~/Library/CloudStorage/GoogleDrive-（アカウント）/マイドライブ（または 共有ドライブ）
 *   Windows  （ドライブ文字）:\マイドライブ（または 共有ドライブ）。パスにアカウントが入らず、ドライブ文字からアカウントを知る方法もないので、
 *            ドライブ文字を「（文字）ドライブ」と読む（文字だけでは何のことか分からないため）
 *   マイドライブと共有ドライブは、英語の名前（My Drive、Shared drives）も見る
 *
 * 区切りは2種類に分ける:
 *   フォルダとフォルダの間、アカウントの @ の前とあと  「、」で区切る（間をあけて読ませる）
 *   1つの名前の中の記号と空白（_ - . ・ | など）       半角スペースにする（間をあけず、1つの名前として続けて読ませる）。頭と終わりの記号は落とす
 *                                                     （例：_projects → projects、voice-reply → voice reply。Haruka は「_」を「アンダーライン」と読むため）
 *
 * 名前の直し方:
 *   アカウント  gmail.com は @ の前だけ、それ以外は @ の前と、@ のすぐあとから最初のドットまで。
 *               数字は前後に半角スペースを入れて1桁ずつ読ませる（例：taro1234 → taro 1 2 3 4。続けて書くと「せんにひゃく…」と読むため）
 *   フォルダ    頭の「数字＋_」を外す（例：020_家族共有 → 家族共有）
 *   英語の名前は、そのまま声に任せる
 *   Mac のファイル名は濁点を分けた形（NFD）のことがあるので、NFC にそろえてから比べ、読む
 *
 * OS に依存しない（パスの扱いは env.pathApi で決める）。
 */
'use strict';

const { namesBelow } = require('./work-place');

const MY_DRIVE_NAMES = ['マイドライブ', 'My Drive'];
const SHARED_DRIVES_NAMES = ['共有ドライブ', 'Shared drives'];
/** Mac のグーグルドライブのフォルダ（~/Library/CloudStorage の下）の名前の頭。このあとにアカウントが続く */
const GOOGLE_DRIVE_PREFIX = 'GoogleDrive-';
/** 記号と空白の続き */
const SYMBOLS = /[\p{P}\p{S}\p{Z}\s]+/gu;
/** フォルダの名前の頭の「数字＋_」（並べるための番号） */
const NUMBER_PREFIX = /^\d+_/;
/** Windows のドライブの一番上（例：G:\） */
const DRIVE_ROOT = /^[A-Za-z]:\\$/;

/** 名前の中の記号と空白を半角スペースにし、頭と終わりの記号を落とす */
function readName(name) {
  return name.normalize('NFC').replace(SYMBOLS, ' ').trim();
}

function readFolderName(name) {
  return readName(name.replace(NUMBER_PREFIX, ''));
}

/** アカウント（メールアドレス）の読み方 */
function readAccount(account) {
  const at = account.indexOf('@');
  const local = at === -1 ? account : account.slice(0, at);
  const domain = at === -1 ? '' : account.slice(at + 1);
  const parts = domain.toLowerCase() === 'gmail.com' ? [local] : [local, domain.split('.')[0]];
  return parts
    .map((part) => readName(part.replace(/\d/g, ' $& ')))
    .filter((part) => part !== '')
    .join('、');
}

/**
 * グーグルドライブの中の場所の名前の並び
 * @param {string[]} head  読み始め（Mac は「グーグルドライブ」とアカウント、Windows は「（文字）ドライブ」と「グーグルドライブ」）
 * @param {string[]} rest  アカウントのフォルダ（Windows はドライブ）から下の名前
 */
function googleDriveNames(head, rest) {
  const top = (rest[0] ?? '').normalize('NFC');
  if (MY_DRIVE_NAMES.includes(top)) return [...head, ...rest.slice(1).map(readFolderName)];
  if (SHARED_DRIVES_NAMES.includes(top)) return [...head, '共有ドライブ', ...rest.slice(1).map(readFolderName)];
  return [...head, ...rest.map(readFolderName)];
}

function placeNames(dir, env, api) {
  const fromHome = namesBelow(env.homePlacePath, dir, api) ?? namesBelow(env.realHomePlacePath, dir, api);
  if (fromHome !== null) {
    const [library, cloudStorage, drive = '', ...rest] = fromHome;
    if (library === 'Library' && cloudStorage === 'CloudStorage' && drive.startsWith(GOOGLE_DRIVE_PREFIX)) {
      return googleDriveNames(['グーグルドライブ', readAccount(drive.slice(GOOGLE_DRIVE_PREFIX.length))], rest);
    }
    return fromHome.map(readFolderName);
  }
  const { root } = api.parse(dir);
  const fromRoot = namesBelow(root, dir, api);
  if (!DRIVE_ROOT.test(root)) return [readName(root), ...fromRoot.map(readFolderName)];
  // Windows のドライブは、文字だけでは何のことか分からないので「（文字）ドライブ」と読む
  const drive = `${readName(root)}ドライブ`;
  const top = (fromRoot[0] ?? '').normalize('NFC');
  if (MY_DRIVE_NAMES.includes(top) || SHARED_DRIVES_NAMES.includes(top)) {
    return googleDriveNames([drive, 'グーグルドライブ'], fromRoot);
  }
  return [drive, ...fromRoot.map(readFolderName)];
}

/**
 * 場所の読み方。名前は「、」でつなぐ。読む名前がないときは空文字
 * @param {string} dir 場所のフォルダ（lib/work-place.js の workPlaces() が返したもの。Mac などは渡されたパス、Windows は本当のパス）
 * @param {{ pathApi: object, homePlacePath: string, realHomePlacePath: string }} env lib/work-place.js の workPlaces() と同じ env。
 *   pathApi は path.win32 か path.posix。ホームの下かは、ホームを場所と同じ形（場所を決めるパスと同じ作り方）にしたもので見る
 *   （本当のパスのホームのままと比べると、ホームがほかの場所へのリンクの PC や、ホームの名前が NFD の PC で、場所と形が食い違うため）。
 *   まず homePlacePath（OS が返すホームから作ったもの）で見て、見つからなければ realHomePlacePath（本当のパスのホームから作ったもの）で見る
 *   （ホームがリンクの PC で、Claude がリンク先の形のパスを渡したときも、ホームのあとから読むため。リンク先のフォルダの名前が NFD でもよい）
 */
function readPlace(dir, env) {
  return placeNames(dir, env, env.pathApi)
    .filter((name) => name !== '')
    .join('、');
}

/** いくつかの場所の読み方を、触った順に「と」でつなぐ。読む場所がないときは空文字 */
function joinPlaces(readings) {
  return readings.filter((reading) => reading !== '').join('と');
}

module.exports = { readPlace, joinPlaces, readAccount, readFolderName };
