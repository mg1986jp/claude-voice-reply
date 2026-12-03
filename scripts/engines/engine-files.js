/**
 * データフォルダの中の、エンジンのファイル（置き場所、setup の状態、入れている途中の印）
 *
 * 置き場所（（データフォルダ）/engines/（エンジン名）/ の下）:
 *   （版）/            エンジンのフォルダ。展開が終わってから、この名前にする（入っているかは isInstalled() で見る）
 *   （版）.partial/    展開の途中
 *   （版）.download    落とす途中の配布物（分かれているときは、つないだもの）。展開が終わったら消す
 *   state.json         setup の状態（進み具合と結果）。書くのは、入れる処理（setup-worker.js）だけ
 *   install.lock       入れている途中の印。入れる処理のプロセスの番号（pid）が入っている。同じエンジンを 2 つの処理で同時に入れないため
 *   engine.log         エンジンの標準エラー出力。起動のたびに作り直す（標準出力は捨てる。アクセスログに、読んだ文章が入るため）
 *
 * データフォルダは、プラグインを更新しても残り、アンインストールで消える（lib/paths.js）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** そのエンジンのファイルの置き場所 */
function enginePaths(dataDir, engine, platform = process.platform) {
  const base = path.join(dataDir, 'engines', engine.name);
  const install = path.join(base, engine.version);
  return {
    base,
    install,
    partial: `${install}.partial`,
    archive: `${install}.download`,
    executable: path.join(install, engine.executable[platform]),
    state: path.join(base, 'state.json'),
    lock: path.join(base, 'install.lock'),
    log: path.join(base, 'engine.log'),
  };
}

/**
 * 表の版が入っているか。エンジンのフォルダに実行ファイルがあり、state.json が、表の版をその場所に入れて確かめ終えたこと
 * （status が done、version が表の版、installDir がエンジンのフォルダ）を示すときだけ true。
 * 展開したフォルダの名前を変えたあと、確かめ終える前に処理が止まったとき（PC が落ちたなど）は、実行ファイルがあっても
 * 入っていないとする（次の install で入れ直す。入れる処理は、名前を変える前に、残ったエンジンのフォルダを消す）
 */
function isInstalled(paths, engine) {
  const state = readState(paths);
  return (
    state?.status === 'done' &&
    state.version === engine.version &&
    state.installDir === paths.install &&
    fs.existsSync(paths.executable)
  );
}

/** setup の状態。ないとき、読めないときは null */
function readState(paths) {
  try {
    const state = JSON.parse(fs.readFileSync(paths.state, 'utf8'));
    return state !== null && typeof state === 'object' ? state : null;
  } catch {
    return null;
  }
}

/**
 * setup の状態を書く。書きかけのファイルを読まれないよう、別の名前で書いてから置き換える。
 * 書けなければ、書きかけのファイルを消してから例外を投げる（書けないたびに、書きかけのファイルが残らないように）
 */
function writeState(paths, state) {
  fs.mkdirSync(paths.base, { recursive: true });
  const temp = `${paths.state}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
    fs.renameSync(temp, paths.state);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/** そのプロセスが動いているか */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 動いているが、シグナルを送る権限がない
    return err.code === 'EPERM';
  }
}

/** 入れている途中の印に入っている pid。印がないとき、pid として読めないときは null */
function lockOwner(paths) {
  try {
    const pid = Number(fs.readFileSync(paths.lock, 'utf8').trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** 入れている途中か（印があり、その pid のプロセスが動いている） */
function isInstalling(paths) {
  const pid = lockOwner(paths);
  return pid !== null && isAlive(pid);
}

/** from から to へのハードリンクを作る。to がすでにあれば false（ほかの失敗は例外を投げる） */
function linkIfAbsent(from, to) {
  try {
    fs.linkSync(from, to);
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return false;
  }
}

/**
 * 入れている途中の印を、このプロセスの pid で作る。ほかのプロセスが入れている途中なら false。
 * 印は、pid を書いた別の名前のファイルからハードリンクで作る（すでにあれば失敗するので、2 つのプロセスが同時に作っても 1 つだけが取れる。
 * pid を書く前の空の印を、ほかのプロセスに読まれることもない）。
 * 前の処理が途中で終わって残った印（その pid のプロセスが動いていない）は、消してから 1 回だけ作り直す。
 * 印を作れないとき（ハードリンクを作れないディスクなど）は、例外を投げる
 */
function acquireLock(paths) {
  fs.mkdirSync(paths.base, { recursive: true });
  const temp = `${paths.lock}.${process.pid}.tmp`;
  fs.writeFileSync(temp, String(process.pid));
  try {
    if (linkIfAbsent(temp, paths.lock)) return true;
    if (isInstalling(paths)) return false;
    fs.rmSync(paths.lock, { force: true });
    return linkIfAbsent(temp, paths.lock);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** 入れている途中の印を消す（このプロセスの印のときだけ） */
function releaseLock(paths) {
  if (lockOwner(paths) === process.pid) fs.rmSync(paths.lock, { force: true });
}

module.exports = { enginePaths, isInstalled, readState, writeState, isInstalling, acquireLock, releaseLock };
