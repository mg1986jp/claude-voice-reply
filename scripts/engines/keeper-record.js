/**
 * 見張り役の記録（データフォルダの engines/（エンジン名）/keeper.json）と、取り残されたエンジンの片付け（Mac）
 *
 * 記録を書くのは見張り役（engines/keeper.js）だけ。書きかけを読まれないよう、別の名前で書いてから置き換える。
 * 読むのは、取り残しの片付け（見張り役と、engines/keeper-client.js の sweepOrphans()）と、setup の status（engines/setup-text.js）。
 *
 * 中身:
 *   engine           エンジンの名前
 *   keeperPid        見張り役のプロセスの番号
 *   enginePid        見張り役が起動したエンジンのプロセスの番号。エンジンが終わったと確かめたら null
 *   engineStartedAt  OS から見た、エンジンのプロセスの起動時刻（Mac の ps の lstart。1 秒単位の文字）。取れないとき、Windows では null
 *   executable       エンジンの実行ファイルのパス
 *   port             エンジンのポート
 *   state            starting（起動している途中）、ready（動いている）、stopped（止めた、終わった）、failed（起動できなかった）
 *   idleMinutes      使われなくなってから止めるまでの時間（分）
 *   startedAt        見張り役がエンジンを起動した日時
 *   readyAt          エンジンが応答した日時（ready になるまでは null）
 *   endedAt          止めた日時、終わった日時（動いている間は null）
 *   endReason        止めた理由、終わった理由（動いている間は null）
 *
 * 取り残しの片付け（Mac）:
 *   見張り役が強制終了される（SIGKILL）と、Mac では、見張り役が起動したエンジンが動き続ける（親が 1 に変わり、ポートで応答し続ける。
 *   2026-12-03 に確かめた）。Windows では、見張り役が終わると OS がエンジンも終わらせる（Node が、切り離していない子を
 *   「閉じたら中を終わらせる」ジョブに入れるため。2026-12-03 に Windows 11 で確かめた）ので、片付けは Mac だけで行う。
 *   止めるのは、記録の enginePid のプロセスが動いていて、ps で見た起動時刻とコマンドが記録と同じときだけ
 *   （pid が使い回されたときや、利用者が同じ実行ファイルを手で起動したときは、起動時刻が違うので止めない）。
 *   見張り役につながらないことは、呼ぶ側が確かめる。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const { isAlive } = require('./engine-files');

/** ps を待つ上限 */
const PS_TIMEOUT_MS = 5 * 1000;
/** ps の lstart の文字数（例：Thu Dec  3 19:01:02 2026。LC_ALL=C のとき、いつもこの長さ） */
const LSTART_LENGTH = 24;
/** 取り残しを止めたあと、終わったかを確かめる間隔 */
const EXIT_POLL_MS = 100;

/** 見張り役の記録。ないとき、読めないときは null */
function readRecord(paths) {
  try {
    const record = JSON.parse(fs.readFileSync(paths.keeperRecord, 'utf8'));
    return record !== null && typeof record === 'object' ? record : null;
  } catch {
    return null;
  }
}

/**
 * 見張り役の記録を書く。別の名前で書いてから置き換える。書けなくても例外を投げない
 * （記録は、取り残しの片付けと status のためのもので、書けなくてもエンジンは動かせるため）
 */
function writeRecord(paths, record) {
  const temp = `${paths.keeperRecord}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
    fs.renameSync(temp, paths.keeperRecord);
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // 書きかけのファイルを消せなくても、例外を投げない（次に書くときに上書きする）
    }
  }
}

/**
 * OS から見た、プロセスの起動時刻とコマンド（Mac の ps）。プロセスがないとき、Mac でないとき、ps が使えないときは null。
 * 起動時刻は 1 秒単位の文字（LC_ALL=C で、言語の設定によらず同じ形にする）
 * @returns {{ startedAt: string, command: string } | null}
 */
function processInfo(pid, platform = process.platform) {
  if (platform !== 'darwin') return null;
  const result = childProcess.spawnSync('/bin/ps', ['-o', 'lstart=', '-o', 'command=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: PS_TIMEOUT_MS,
  });
  const line = (result.stdout ?? '').trimEnd();
  if (result.status !== 0 || line.length <= LSTART_LENGTH) return null;
  return { startedAt: line.slice(0, LSTART_LENGTH), command: line.slice(LSTART_LENGTH).trim() };
}

/**
 * 記録のエンジンが、見張り役のいないまま動き続けているか（Mac だけ。ファイルの頭の「取り残しの片付け」）。
 * 見張り役につながらないことは、呼ぶ側が確かめてから呼ぶ。
 * 記録の実行ファイルは、このエンジンのフォルダ（paths.base）の中のものだけを認める（記録が書き換えられていても、ほかのものを止めない）
 */
function isOrphanedEngine(record, paths, platform = process.platform) {
  const pid = record?.enginePid;
  if (platform !== 'darwin' || !Number.isSafeInteger(pid) || pid <= 0 || typeof record.engineStartedAt !== 'string') return false;
  if (typeof record.executable !== 'string' || !record.executable.startsWith(`${paths.base}/`)) return false;
  if (!isAlive(pid)) return false;
  const info = processInfo(pid, platform);
  if (info === null || info.startedAt !== record.engineStartedAt) return false;
  return info.command === record.executable || info.command.startsWith(`${record.executable} `);
}

/**
 * pid のプロセスに SIGTERM を送り、waitMs のうちに終わるのを待つ。終わったら true。
 * 送れなかったときは、もういない（ESRCH）ときだけ true。権限がない（EPERM）ときは、動いているので false
 */
async function terminate(pid, waitMs) {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    return err.code === 'ESRCH';
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !isAlive(pid);
}

module.exports = { readRecord, writeRecord, processInfo, isOrphanedEngine, terminate };
