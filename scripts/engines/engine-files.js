/**
 * データフォルダの中の、エンジンのファイル（置き場所、setup の状態、入れている途中の印）
 *
 * 置き場所（（データフォルダ）/engines/（エンジン名）/ の下）:
 *   （版）/            エンジンのフォルダ。展開が終わってから、この名前にする（入っているかは isInstalled() で見る）
 *   （版）.partial/    展開の途中
 *   （版）.download    落とす途中の配布物（分かれているときは、つないだもの）。展開が終わったら消す
 *   state.json         setup の状態（進み具合と結果）。書くのは、入れる処理（setup-worker.js）だけ
 *   install.lock       入れている途中の印。入れる処理のプロセスの番号（pid）が入っている。同じエンジンを 2 つの処理で同時に入れないため
 *   install.lock.（pid）.stale  残った印を回収している途中のもの（acquireLock()）。回収の途中で処理が止まると残るが、次の install の邪魔はしない。
 *                      印を取れたプロセスが、pid のプロセスが動いていないものを片付ける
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

/** 印のファイルに入っている pid。ファイルがないとき、pid として読めないときは null */
function pidIn(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** 入れている途中の印に入っている pid。印がないとき、pid として読めないときは null */
function lockOwner(paths) {
  return pidIn(paths.lock);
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
 * 前の処理が途中で終わって残った印（stalePid のプロセスが動いていないと確かめた印）を回収し、このプロセスの印を作る。作れたら true。
 * 残った印は、消さずに、このプロセスだけの名前（install.lock.（pid）.stale）に移す。名前を変えられるのは 1 つのプロセスだけなので、
 * 2 つのプロセスが同じ残った印を見つけても、回収するのは 1 つだけになる（消してから作り直すと、あとから消した側が、
 * 先に回収した側の新しい印を消して、両方が印を取れてしまう）。
 * - 移したものの pid が stalePid と同じなら、残った印なので消して、印を作り直す
 * - 違えば、確かめたあとに、ほかのプロセスが回収して作った印を移してしまったので、元に戻して false を返す
 * - 移すときに、印がもうなければ（ENOENT）、ほかのプロセスが先に回収したので、印を作るのを 1 回だけ試す
 * 回収の途中で処理が止まって .stale のファイルが残っても、印の場所には何も残らない（次の install は、そのまま印を作れる）。
 * 残った .stale は、次に印を取れたプロセスが片付ける（removeAbandonedStale()）
 *
 * 防げない場合:
 * - 3 つ以上のプロセスが、同じ残った印を同時に回収したとき。印を取るプロセスが 2 つになりうる。
 *   a. A が残った印を回収して、新しい印を作る
 *   b. C が、確かめたあとに作られた A の印を、残った印として移してしまう
 *   c. C が戻す前に、D が、印のない場所に自分の印を作る
 *   d. C は A の印を戻せない（EEXIST）。A と D の両方が印を持つ
 *   起きるのは、入れる処理が落ちた直後に、install をほぼ同時に 3 回以上打ったときだけ（印のプロセスが動いている間は、
 *   フック（setup.js）が「入れている途中」と答えて、入れる処理を起動しない）。2 つまでなら、どの順で進んでも 1 つだけが取る
 *   （2026-12-03 に、実際のプロセスで確かめた）
 * - pid が使い回されたとき。動いていないと確かめた pid が、新しく入れる処理に使い回され、その処理が印を作ると、
 *   その印を残った印と見分けられず、移して消してしまう（印を取るプロセスが 2 つになる）。
 *   残った印の pid が、ほかのプロセスに使い回されているときは、印が動いているように見え、そのプロセスが終わるまで入れられない
 */
function reclaimStaleLock(paths, temp, stalePid) {
  const moved = `${paths.lock}.${process.pid}.stale`;
  try {
    fs.renameSync(paths.lock, moved);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return linkIfAbsent(temp, paths.lock);
  }
  if (pidIn(moved) !== stalePid) {
    // 戻せないのは、その間に、さらにほかのプロセスが印を作ったとき（このプロセスは、どちらにしても印を取らない）
    linkIfAbsent(moved, paths.lock);
    fs.rmSync(moved, { force: true });
    return false;
  }
  fs.rmSync(moved, { force: true });
  return linkIfAbsent(temp, paths.lock);
}

/** 回収している途中のファイル（install.lock.（pid）.stale）の名前。pid は、回収しているプロセスのもの */
const STALE_NAME = /^install\.lock\.(\d+)\.stale$/;

/**
 * 回収の途中で止まったプロセスが残した install.lock.（pid）.stale を消す。消すのは、pid のプロセスが動いていないものだけ
 * （動いているプロセスのものは、回収の途中なので消さない）。片付けられなくても、入れるのは続ける（例外を投げない）
 */
function removeAbandonedStale(paths) {
  // 片付けられずに残った .stale も、次の install の邪魔をしない。次に印を取れたプロセスが、また片付ける
  let names;
  try {
    names = fs.readdirSync(paths.base);
  } catch {
    return;
  }
  for (const name of names) {
    const match = STALE_NAME.exec(name);
    if (match === null || isAlive(Number(match[1]))) continue;
    try {
      fs.rmSync(path.join(paths.base, name), { force: true });
    } catch {
      // 1 つを消せなくても、残りは片付ける
    }
  }
}

/** 入れている途中の印を、このプロセスの pid で作ってみる（acquireLock() の中身）。作れたら true */
function takeLock(paths, temp) {
  if (linkIfAbsent(temp, paths.lock)) return true;
  const owner = lockOwner(paths);
  if (owner !== null && isAlive(owner)) return false;
  return reclaimStaleLock(paths, temp, owner);
}

/**
 * 入れている途中の印を、このプロセスの pid で作る。ほかのプロセスが入れている途中なら false。
 * 印は、pid を書いた別の名前のファイルからハードリンクで作る（すでにあれば失敗するので、2 つのプロセスが同時に作っても 1 つだけが取れる。
 * pid を書く前の空の印を、ほかのプロセスに読まれることもない）。
 * 前の処理が途中で終わって残った印（その pid のプロセスが動いていない）は、回収してから作り直す（reclaimStaleLock()。
 * 3 つ以上のプロセスが同時に回収したときと、pid が使い回されたときは防げない。くわしくは reclaimStaleLock() のコメント）。
 * 印を作れたら、回収の途中で止まったプロセスが残した .stale を片付ける（removeAbandonedStale()）。
 * 印を作れないとき（ハードリンクを作れないディスクなど）は、例外を投げる
 */
function acquireLock(paths) {
  fs.mkdirSync(paths.base, { recursive: true });
  const temp = `${paths.lock}.${process.pid}.tmp`;
  fs.writeFileSync(temp, String(process.pid));
  let acquired;
  try {
    acquired = takeLock(paths, temp);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  if (acquired) removeAbandonedStale(paths);
  return acquired;
}

/** 入れている途中の印を消す（このプロセスの印のときだけ） */
function releaseLock(paths) {
  if (lockOwner(paths) === process.pid) fs.rmSync(paths.lock, { force: true });
}

module.exports = { enginePaths, isInstalled, readState, writeState, isInstalling, acquireLock, releaseLock };
