/**
 * データフォルダの中の、エンジンのファイル（置き場所、setup の状態、入れている途中の印）
 *
 * 置き場所（（データフォルダ）/engines/（エンジン名）/ の下）:
 *   （版）/            エンジンのフォルダ。展開が終わってから、この名前にする（入っているかは isInstalled() で見る）
 *   （版）.partial/    展開の途中
 *   （版）.download    落とす途中の配布物（分かれているときは、つないだもの）。展開が終わったら消す
 *   state.json         setup の状態（進み具合と結果）。書くのは、入れる処理（setup-worker.js）だけ
 *   install.lock       入れている途中の印。入れる処理のプロセスの番号（pid）が入っている。同じエンジンを 2 つの処理で同時に入れないため。
 *                      入れ替え（engines/replacer.js）も、新しい版を起動して確かめる間だけ持つ（その間は、見張り役が古い版を起動しない）
 *   install.lock.（pid）.stale  残った印を回収している途中のもの（acquireLockFile()）。回収の途中で処理が止まると残るが、次の install の邪魔はしない。
 *                      印を取れたプロセスが、pid のプロセスが動いていないものを片付ける
 *   install.lock.（pid）.tmp  印を作るために pid を書いたもの（acquireLockFile()）。すぐに消す。消せずに残っても、次の install の邪魔はしない
 *   engine.log         エンジンの標準エラー出力。起動のたびに作り直す（標準出力は捨てる。アクセスログに、読んだ文章が入るため）
 *   keeper.json        見張り役（engines/keeper.js）の記録（engines/keeper-record.js）。書くのは見張り役だけ
 *   keeper.lock        見張り役が、待ち受けを始めるまでの短い間だけ置く印（中身は pid）。2 つの見張り役が、残ったソケットのファイルを
 *                      同時に片付けて、両方が待ち受けてしまわないため（acquireLockFile()）
 *   keeper.sock        見張り役が待ち受ける Unix ドメインソケット（Mac）。Windows は名前付きパイプなので、ファイルは作らない
 *                      （keeperSocket の説明を参照）
 *   replace.json       入れ替え（表の版が、入っている版より新しくなったときに、新しい版を入れる。engines/replacer.js）の進み具合と結果。
 *                      形は state.json と同じで、入れ替えのことを書き足す。書くのは、入れ替えの処理（setup-worker.js の replace）だけ。
 *                      state.json は、新しい版を確かめ終わるまで、入っている古い版の記録のまま残す（見張り役が、古い版を起動できるように）
 *   replace.lock       入れ替えている途中の印（中身は pid）。入れ替えを 2 つの処理で同時に進めないため（acquireLockFile()）
 *
 * データフォルダは、プラグインを更新しても残り、アンインストールで消える（lib/paths.js）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

/**
 * Unix ドメインソケットのパスの長さの上限（バイト。Mac の sockaddr_un の sun_path は 104 バイトで、終わりの印に 1 バイト使う）。
 * 超えるときは、見張り役を使わない（エンジンを自動では起動しない。keeperSocketUsable()）
 */
const MAX_SOCKET_PATH_BYTES = 103;

/**
 * 見張り役が待ち受ける場所。
 *   Mac      エンジンのフォルダの keeper.sock（データフォルダごとに別になる）
 *   Windows  名前付きパイプ \\.\pipe\voice-reply-（データフォルダのパスの sha256 の頭 12 桁）-（エンジン名）。
 *            パイプの名前は PC 全体で 1 つの空間なので、データフォルダのパスから作った短いハッシュを入れて、
 *            --plugin-dir で読み込んだプラグインと、インストールしたプラグインの見張り役を分ける（issue #42 の 2026-12-03 の追記）
 */
function keeperSocket(dataDir, engine, base, platform) {
  if (platform !== 'win32') return path.join(base, 'keeper.sock');
  const hash = crypto.createHash('sha256').update(dataDir).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\voice-reply-${hash}-${engine.name}`;
}

/**
 * エンジンのフォルダの下の、版ごとのファイルの置き場所（エンジンのフォルダ、展開の途中、落とす途中の配布物、実行ファイル）。
 * executable は、エンジンのフォルダの中の実行ファイルのパス
 */
function versionFiles(base, version, executable) {
  const install = path.join(base, version);
  return {
    install,
    partial: `${install}.partial`,
    archive: `${install}.download`,
    executable: path.join(install, executable),
  };
}

/** そのエンジンのファイルの置き場所（版ごとのファイルは、表の版のもの） */
function enginePaths(dataDir, engine, platform = process.platform) {
  const base = path.join(dataDir, 'engines', engine.name);
  return {
    base,
    ...versionFiles(base, engine.version, engine.executable[platform]),
    state: path.join(base, 'state.json'),
    lock: path.join(base, 'install.lock'),
    log: path.join(base, 'engine.log'),
    keeperRecord: path.join(base, 'keeper.json'),
    keeperLock: path.join(base, 'keeper.lock'),
    keeperSocket: keeperSocket(dataDir, engine, base, platform),
    replaceState: path.join(base, 'replace.json'),
    replaceLock: path.join(base, 'replace.lock'),
  };
}

/**
 * paths の版ごとのファイルを、engine.version の版のものにした置き場所（ほかのファイルは同じ）。
 * 実行ファイルは、paths と同じ名前にする（paths を作った OS のもの。動いている OS では決めない）
 */
function pathsForVersion(paths, engine) {
  return { ...paths, ...versionFiles(paths.base, engine.version, path.relative(paths.install, paths.executable)) };
}

/** 入れ替えの状態（replace.json）を読み書きするときの置き場所（state だけを replace.json にしたもの。installer.js の install() にも渡す） */
function replacePaths(paths) {
  return { ...paths, state: paths.replaceState };
}

/** 見張り役の待ち受ける場所を使えるか（Mac で、ソケットのパスが長すぎないか。Windows のパイプの名前は短いので、いつも使える） */
function keeperSocketUsable(paths) {
  return Buffer.byteLength(paths.keeperSocket) <= MAX_SOCKET_PATH_BYTES;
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

/** 版として使える名前（数字か英字で始まり、数字、英字、「.」「_」「-」だけ）。フォルダの名前にするので、「..」や区切りの文字を通さない */
const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

/**
 * 起動するエンジンの版と置き場所。表の版が入っていれば、それ（{ engine, paths } をそのまま返す）。
 * 表の版が入っておらず、前に入れた表と違う版が入っていれば（state.json が、その版をその場所に入れて確かめ終えたことを示し、
 * 実行ファイルがある）、その版（engine の version をその版にしたものと、その置き場所）。どちらもなければ null。
 * プラグインを更新して表の版が上がったあと、新しい版に入れ替え終わるまで（engines/replacer.js）、見張り役は古い版を起動する。
 * 古いプラグインのセッション（更新する前から開いているタブ）では、新しいプラグインのセッションが入れ替えた、表の版より新しい版を
 * 起動する（自動では古い版に戻さない。issue #58）。
 * 表と違う版も、表の今の版と同じ実行ファイルの名前（paths のもの）と引数で起動する
 */
function runnableEngine(engine, paths) {
  if (isInstalled(paths, engine)) return { engine, paths };
  const state = readState(paths);
  if (state?.status !== 'done' || typeof state.version !== 'string' || !VERSION_NAME.test(state.version)) return null;
  const older = { ...engine, version: state.version };
  const olderPaths = pathsForVersion(paths, older);
  return isInstalled(olderPaths, older) ? { engine: older, paths: olderPaths } : null;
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

/** 入れ替えている途中か（入れ替えの印があり、その pid のプロセスが動いている） */
function isReplacing(paths) {
  const pid = pidIn(paths.replaceLock);
  return pid !== null && isAlive(pid);
}

/**
 * 状態のファイルと印の組を、同じ時点のものとして読むときに、印を確かめる回数の上限（1 回目を含む。readStateWithLock()）。
 * 入れる処理が終わる瞬間は、done を書いたあと、初期の声を書き足してから印を消すので（initial-voice.js）、状態のファイルが続けて 2 回変わる。
 * 印を 3 回確かめれば、その 2 回の書き換えを読み直しで追い越せる（始まる瞬間は、印を取ってから installing を書くので、変わるのは 1 回）。
 * 落としている間の進み具合は、1 秒に 1 回しか書かない（installer.js の PROGRESS_INTERVAL_MS）ので、読む間（数ミリ秒）にそれより多く変わることは、
 * まずない。上限に届いても、窓（mod）は進み具合を何度も読むので、次に読むときに揃う。終わりのない繰り返しにせず、軽いままにする
 */
const CONSISTENT_READ_ATTEMPTS = 3;

/**
 * 状態のファイルと、それを書く処理の印を、同じ時点の組として読む（state.json と install.lock、replace.json と replace.lock。setup.js の fileView()）。
 * 状態を読む → 印を確かめる → 状態をもう一度読み、2 回の中身が同じなら、その組を使う（印を確かめたときの状態）。違えば、2 回目に読んだ状態から
 * 読み直す。印を確かめるのは CONSISTENT_READ_ATTEMPTS 回までで、届いたら、最後に読んだ組を使う。
 * 印と状態を別々の時点で読むと、入れる処理が始まる瞬間と終わる瞬間に、動いているのに、印がなくて状態が installing の組
 * （setup.js の stopped）になることがあるため
 * @param {() => object | null} read  状態のファイルを読む（readState() など）
 * @param {() => boolean} isLocked   印を確かめる（isInstalling() など）
 * @returns {{ state: object | null, locked: boolean }}
 */
function readStateWithLock(read, isLocked) {
  let state = read();
  let locked = isLocked();
  let again = read();
  for (let attempt = 1; attempt < CONSISTENT_READ_ATTEMPTS && !isDeepStrictEqual(state, again); attempt += 1) {
    state = again;
    locked = isLocked();
    again = read();
  }
  return { state: again, locked };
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
 * 残った印は、消さずに、このプロセスだけの名前（（印の名前）.（pid）.stale）に移す。名前を変えられるのは 1 つのプロセスだけなので、
 * 2 つのプロセスが同じ残った印を見つけても、回収するのは 1 つだけになる（消してから作り直すと、あとから消した側が、
 * 先に回収した側の新しい印を消して、両方が印を取れてしまう）。
 * - 移したものの pid が stalePid と同じなら、残った印なので消して、印を作り直す
 * - 違えば、確かめたあとに、ほかのプロセスが回収して作った印を移してしまったので、元に戻して false を返す
 * - 移すときに、印がもうなければ（ENOENT）、ほかのプロセスが先に回収したので、印を作るのを 1 回だけ試す
 * 回収の途中で処理が止まって .stale のファイルが残っても、印の場所には何も残らない（次の処理は、そのまま印を作れる）。
 * 残った .stale は、次に印を取れたプロセスが片付ける（removeAbandonedStale()）
 *
 * 防げない場合:
 * - 3 つ以上のプロセスが、同じ残った印を同時に回収したとき。印を取るプロセスが 2 つになりうる。
 *   a. A が残った印を回収して、新しい印を作る
 *   b. C が、確かめたあとに作られた A の印を、残った印として移してしまう
 *   c. C が戻す前に、D が、印のない場所に自分の印を作る
 *   d. C は A の印を戻せない（EEXIST）。A と D の両方が印を持つ
 *   install.lock で起きるのは、入れる処理が落ちた直後に、install をほぼ同時に 3 回以上打ったときだけ（印のプロセスが動いている間は、
 *   フック（setup.js）が「入れている途中」と答えて、入れる処理を起動しない）。2 つまでなら、どの順で進んでも 1 つだけが取る
 *   （2026-12-03 に、実際のプロセスで確かめた）
 * - pid が使い回されたとき。動いていないと確かめた pid が、新しく印を取る処理に使い回され、その処理が印を作ると、
 *   その印を残った印と見分けられず、移して消してしまう（印を取るプロセスが 2 つになる）。
 *   残った印の pid が、ほかのプロセスに使い回されているときは、印が動いているように見え、そのプロセスが終わるまで印を取れない
 */
function reclaimStaleLock(lockFile, temp, stalePid) {
  const moved = `${lockFile}.${process.pid}.stale`;
  try {
    fs.renameSync(lockFile, moved);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return linkIfAbsent(temp, lockFile);
  }
  if (pidIn(moved) !== stalePid) {
    // 戻せないのは、その間に、さらにほかのプロセスが印を作ったとき（このプロセスは、どちらにしても印を取らない）
    linkIfAbsent(moved, lockFile);
    fs.rmSync(moved, { force: true });
    return false;
  }
  fs.rmSync(moved, { force: true });
  return linkIfAbsent(temp, lockFile);
}

/** 正規表現の中で、文字そのものとして読ませる */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 回収の途中で止まったプロセスが残した（印の名前）.（pid）.stale を消す。消すのは、pid のプロセスが動いていないものだけ
 * （動いているプロセスのものは、回収の途中なので消さない）。片付けられなくても、続ける（例外を投げない）
 */
function removeAbandonedStale(lockFile) {
  const staleName = new RegExp(`^${escapeRegExp(path.basename(lockFile))}\\.(\\d+)\\.stale$`);
  // 片付けられずに残った .stale も、次に印を取る邪魔をしない。次に印を取れたプロセスが、また片付ける
  let names;
  try {
    names = fs.readdirSync(path.dirname(lockFile));
  } catch {
    return;
  }
  for (const name of names) {
    const match = staleName.exec(name);
    if (match === null || isAlive(Number(match[1]))) continue;
    try {
      fs.rmSync(path.join(path.dirname(lockFile), name), { force: true });
    } catch {
      // 1 つを消せなくても、残りは片付ける
    }
  }
}

/** 印を、このプロセスの pid で作ってみる（acquireLockFile() の中身）。作れたら true */
function takeLock(lockFile, temp) {
  if (linkIfAbsent(temp, lockFile)) return true;
  const owner = pidIn(lockFile);
  if (owner !== null && isAlive(owner)) return false;
  return reclaimStaleLock(lockFile, temp, owner);
}

/**
 * 印のファイル lockFile を、このプロセスの pid で作る。ほかのプロセスが印を持っていれば false。
 * 印は、pid を書いた別の名前のファイルからハードリンクで作る（すでにあれば失敗するので、2 つのプロセスが同時に作っても 1 つだけが取れる。
 * pid を書く前の空の印を、ほかのプロセスに読まれることもない）。
 * 前の処理が途中で終わって残った印（その pid のプロセスが動いていない）は、回収してから作り直す（reclaimStaleLock()。
 * 3 つ以上のプロセスが同時に回収したときと、pid が使い回されたときは防げない。くわしくは reclaimStaleLock() のコメント）。
 * 印を作れたら、回収の途中で止まったプロセスが残した .stale を片付ける（removeAbandonedStale()）。
 * 印を作れないとき（ハードリンクを作れないディスクなど）は、例外を投げる。
 * 別の名前のファイル（（印の名前）.（pid）.tmp）を消せないだけなら、例外を投げず、印を取れたかをそのまま返す（取れているのに例外を投げると、
 * 呼んだ側は取れなかったと受け取り、消さない印が残るため）。残ったファイルは、同じプロセスが次に印を取るときに、同じ名前で書き直す。
 * これは、下の「使うところ」のどの印でも同じ。
 * 使うところ：入れている途中の印（install.lock。acquireLock()）、見張り役が待ち受けを始める間の印（keeper.lock。engines/keeper.js）、
 * 入れ替えている途中の印（replace.lock。engines/replacer.js）、AivisHub の声を入れた記録を書く間の印（hub/installed.json.lock。hub/installer.js）
 */
function acquireLockFile(lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const temp = `${lockFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, String(process.pid));
  let acquired;
  try {
    acquired = takeLock(lockFile, temp);
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Windows で、ほかのプロセスが開いているときなど。印を取れたかの答え（取れなかった理由の例外も）を変えない
    }
  }
  if (acquired) removeAbandonedStale(lockFile);
  return acquired;
}

/** 印のファイル lockFile を消す（このプロセスの印のときだけ） */
function releaseLockFile(lockFile) {
  if (pidIn(lockFile) === process.pid) fs.rmSync(lockFile, { force: true });
}

/** 入れている途中の印を、このプロセスの pid で作る（acquireLockFile()）。ほかのプロセスが入れている途中なら false */
function acquireLock(paths) {
  return acquireLockFile(paths.lock);
}

/** 入れている途中の印を消す（このプロセスの印のときだけ） */
function releaseLock(paths) {
  releaseLockFile(paths.lock);
}

module.exports = {
  enginePaths,
  pathsForVersion,
  replacePaths,
  keeperSocketUsable,
  isInstalled,
  runnableEngine,
  readState,
  writeState,
  isAlive,
  isInstalling,
  isReplacing,
  readStateWithLock,
  acquireLock,
  releaseLock,
  acquireLockFile,
  releaseLockFile,
};
