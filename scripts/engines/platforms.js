/**
 * エンジンを入れるときの、OS ごとの違い（エンジンごとの違いは engines/catalog.js）
 *
 *   name     画面に出す OS の名前
 *   osName   窓の説明（仕様表）に出す OS の名前
 *   cpuNames 窓の説明の「お使いの PC」に出す、CPU（process.arch）ごとの名前。ない CPU は「（name）（（process.arch））」と出す
 *   minOsNote  窓の説明の「動作環境」で、動く OS の版のあとに付ける文（どのエンジンも、Windows は x64 の配布物だけのため）
 *   pathSeparator  パスの区切り。窓の説明でパスを折り返すときは、このすぐ後ろで折り返す
 *   fullPath(dir, home, env)  表の場所（catalog.js の dataDirs。~ や %APPDATA% で始まる）を、フルパスにする。Mac の ~ は home（この PC の
 *            ホーム）にする。Windows の %APPDATA% と %LOCALAPPDATA% は、env（環境変数）の APPDATA・LOCALAPPDATA があればその値にし、
 *            ないとき（空のときも）だけ、home の下の AppData\Roaming・AppData\Local にする
 *   tar      配布物（7z）を展開する tar。OS に入っているものを絶対パスで使う
 *            （フックは作業中のフォルダで動くため、名前だけで呼ぶと、同じ名前の実行ファイルを拾うおそれがある）
 *   maxPath  パスの長さの上限（文字数）。上限を気にしなくてよい OS は null。
 *            Windows は 260 文字（終わりの印を含む）で、エンジンの中の Python は、長いパスを使える設定を前提にしていない
 *   startWhere  エンジンを手で起動するコマンドを、どこで打つか（画面に出す文）
 *   startPlace  窓の説明で、手で起動するコマンドを、どこで実行するか（「（startPlace）次のコマンドを実行してください」）
 *   startCommand(executable, args)  startWhere で打つ、エンジンを起動するコマンド。そのまま写して打てるよう、パスは単一引用符で囲む
 *            （Mac のシェル（zsh、bash）は ' を '\'' に、PowerShell は ' を '' にする。PowerShell は、引用符で囲んだパスを & で起動する）
 *
 * ここにない OS では、エンジンを入れられない（読み上げも Mac と Windows だけで動く）。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { WIN_TAR } = require('../lib/windows');

/** Windows の表の場所の頭の環境変数と、その環境変数がないときの、ホームからの場所 */
const WINDOWS_HOME_DIRS = { APPDATA: 'AppData\\Roaming', LOCALAPPDATA: 'AppData\\Local' };

const PLATFORMS = {
  darwin: {
    name: 'Mac',
    osName: 'macOS',
    cpuNames: { arm64: 'Apple シリコン', x64: 'Intel' },
    minOsNote: '',
    pathSeparator: '/',
    fullPath: (dir, home) => dir.replace(/^~(?=\/)/, () => home),
    tar: '/usr/bin/tar',
    maxPath: null,
    startWhere: 'ターミナルで打つ',
    startPlace: 'ターミナルで',
    startCommand: (executable, args) => [`'${executable.replaceAll("'", "'\\''")}'`, ...args].join(' '),
  },
  win32: {
    name: 'Windows',
    osName: 'Windows',
    cpuNames: { x64: '64 ビット' },
    minOsNote: '（64 ビット）',
    pathSeparator: '\\',
    fullPath: (dir, home, env) =>
      dir.replace(/^%(APPDATA|LOCALAPPDATA)%(?=\\)/, (whole, name) => env[name] || `${home}\\${WINDOWS_HOME_DIRS[name]}`),
    tar: WIN_TAR,
    maxPath: 259,
    startWhere: 'PowerShell で打つ',
    startPlace: 'PowerShell で',
    startCommand: (executable, args) => ['&', `'${executable.replaceAll("'", "''")}'`, ...args].join(' '),
  },
};

/** tar --version を待つ上限 */
const TAR_VERSION_TIMEOUT_MS = 10 * 1000;

/** その OS の違い。エンジンを入れられない OS では null */
function platformOf(platform = process.platform) {
  return PLATFORMS[platform] ?? null;
}

/** OS の版（os.release() の頭の数。Mac は Darwin の版、Windows は 10 など） */
function osRelease() {
  return Number.parseInt(os.release(), 10);
}

/** dir のあるディスクの空き（バイト）。調べられないときは null */
function freeSpace(dir) {
  try {
    const { bavail, bsize } = fs.statfsSync(dir);
    return bavail * bsize;
  } catch {
    return null;
  }
}

/**
 * tar で 7z を展開できるか。bsdtar（libarchive）で、LZMA を解く liblzma が入っていれば展開できる
 * （配布物の 7z は LZMA で縮めてある。GNU tar は 7z を読めない）。tar --version の 1 行目で確かめる
 * （例：bsdtar 3.5.3 - libarchive 3.7.4 zlib/1.2.12 liblzma/5.4.3 bz2lib/1.0.8）
 */
function canExtract7z(tar) {
  const result = childProcess.spawnSync(tar, ['--version'], {
    encoding: 'utf8',
    timeout: TAR_VERSION_TIMEOUT_MS,
    windowsHide: true,
  });
  const out = result.stdout ?? '';
  return result.status === 0 && out.includes('bsdtar') && out.includes('liblzma');
}

module.exports = { platformOf, osRelease, freeSpace, canExtract7z };
