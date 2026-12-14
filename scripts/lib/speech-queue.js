/**
 * 排他制御（mkdir ロック + 持ち主の生存の合図 + セッション番号による差し替え）
 *
 * ほかのプロセスを止めることはしない。止めるのは、いつも声を出している本人（自分の子プロセス）だけ。
 * 持ち主がいるかどうかは PID ではなく、持ち主が書き直し続ける合図（state の beatAt）で見分ける。
 * OS や声に依存しない（Node の標準モジュールだけ）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

/** ロックを待っている間に、空いたかを確かめ直す間隔（同じタブも別のタブも同じ） */
const POLL_INTERVAL_MS = 150;
/** 読んでいる間に、同じタブの新しい要求が来たかを確かめる間隔 */
const WATCH_INTERVAL_MS = 100;
/** 持ち主が、生存の合図（state の beatAt）を書き直す間隔 */
const HEARTBEAT_INTERVAL_MS = 500;
/** 合図がこれより古ければ、持ち主はいないとみなす */
const STALE_AFTER_MS = 3000;
/** state がない（または読めない形の）ロックを、持ち主がいないとみなすまでの猶予。mkdir から state を書くまでの間を守る */
const NO_STATE_GRACE_MS = 5000;
/** 同じタブの持ち主が、合図を書いているのにロックを返さないとき、待つのをあきらめるまでの時間 */
const SAME_TAB_GIVE_UP_MS = 5000;
/**
 * latest-<タブ> を置き換える前に待つ時間（1 回目は待たない。合わせて 0.3 秒）。失敗したら、次の時間だけ待って置き換え直す。
 * 前の読み上げがファイルを開いているのは 1 ミリ秒より短いので、ふつうは 2 回目で通る。あとのほうを長くするのは、ウイルス対策のソフトなどが
 * しばらく開いているときのため
 */
const REPLACE_DELAYS_MS = [0, 10, 20, 40, 80, 150];
/** 置き換える先を、ほかのプロセスが開いているときの失敗（Windows）。これだけ、置き換え直す */
const REPLACE_BLOCKED_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** これより長く更新されていない、タブごとの一時ファイルは片付ける */
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 片付けの対象: latest-<タブ>、その書きかけ（latest-<タブ>.<PID>）、state の書きかけ（state.tmp.<PID>）。lock と state は対象外 */
const TEMP_FILE_PATTERN = /^(?:latest-[0-9a-f]{16}(?:\.\d+)?|state\.tmp\.\d+)$/;

/** #readState() の結果 */
const ABSENT = Object.freeze({ kind: 'absent' }); // state がない、または読めない形（書く前、古い版の形式など）
const UNREADABLE = Object.freeze({ kind: 'unreadable' }); // 一時的に読めない（書き換えと重なったときなど）。判断を次に回す

/** ms ミリ秒だけ、同期のまま待つ */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeQuietly(remove, target) {
  try {
    remove(target);
  } catch {
    // 既に無い場合などは無視する
  }
}

/**
 * mkdir ロックによる排他制御
 *
 * 持ち主（ロックを取った読み上げ）:
 *   ロックを持っている間、state に { requestId, session, beatAt } を書き、HEARTBEAT_INTERVAL_MS ごとに beatAt を書き直す。
 *   書き直す前に、state がまだ自分のものかを確かめる。自分のものでなければ（合図が途切れた間に片付けられ、
 *   ほかのタブに取られた場合など）、ロックを失ったとして自分の声を止めて終わる。
 *
 * 同じセッション（同じタブ）:
 *   新しい要求は latest-<タブ> に自分の番号を書き、ロックが空くのを待つ。前の読み上げのプロセスは止めない。
 *   読んでいる本人が startWatching() で latest-<タブ> を見張り、自分の番号でなくなったら自分の声を止めてロックを返す。
 *   待っている間に同じタブから新しい返事が来たら、読まずに終了する。
 *   持ち主が合図を書いているのに SAME_TAB_GIVE_UP_MS たってもロックを返さないときは、読まずに終了する（相手は止めない）。
 *   置き換え直しても latest-<タブ> に書けなかった要求は、別のタブの要求として順番を待つ（register()）。置き換え直す前に、
 *   同じタブのもっと新しい要求が登録されていたら、上書きせずに、読まずに終了する。
 *
 * 別セッション（別タブ）:
 *   ロックが解放されるまで順番待ちする。
 *
 * 持ち主のいないロック:
 *   合図が STALE_AFTER_MS より古いとき（state がないときは、ロックのフォルダができてから NO_STATE_GRACE_MS たったとき）、
 *   持ち主がいないとみなして片付ける。消す直前に読み直し、判定に使ったときと同じときだけ消す（#removeIfUnchanged）。
 */
class SpeechQueue {
  static MAX_RETRIES = 10;

  #sessionId;
  #workDir;
  #lockDir;
  #stateFile;
  #stateTmp;
  #locked = false;
  #requestId = crypto.randomUUID();
  /** この要求を、そのタブの最新の要求として登録したか */
  #registered = false;
  #latestPath;
  #retries = 0;
  #watchTimer = null;

  /**
   * @param {string} sessionId セッション番号（同じタブかどうかの判定に使う）
   * @param {string} workDir   ロックと状態のファイルを置くフォルダ
   */
  constructor(sessionId, workDir) {
    this.#workDir = workDir;
    this.#lockDir = path.join(workDir, 'lock');
    this.#stateFile = path.join(workDir, 'state');
    this.#stateTmp = `${this.#stateFile}.tmp.${process.pid}`;
    this.#useSession(sessionId);
  }

  /**
   * この要求を、そのタブの最新の要求として登録する（同じタブの前の要求は、順番待ちをやめる）。2 回目からは登録し直さない。
   * acquire() も、まだなら登録する。acquire() の前に時間のかかる用意をするときは、その前に呼ぶ
   * （用意が遅れて、あとから来た同じタブの新しい返事より後に登録すると、古い返事を読むため）。
   *
   * 置き換え直しても登録できなかったときは、どのタブとも違うセッションの要求として、順番を待つ。前の読み上げは、新しい要求に
   * 気づけないので最後まで読むが、この要求も、そのあとで読まれる（読まずに終わらない）。
   * 置き換え直すのを待つ間に、同じタブのもっと新しい要求が登録されたときは、登録しない（acquire() が false を返し、読まずに終わる）。
   */
  register() {
    fs.mkdirSync(this.#workDir, { recursive: true });
    if (this.#registered) return;
    this.#registerRequest();
    this.#registered = true;
  }

  /**
   * ロックを取得する。次のときは false を返す。
   *   - 同じタブの新しい返事に追い越された（register() で登録してから、ここまでの間も含む）
   *   - 同じタブの持ち主が、合図を書いているのに SAME_TAB_GIVE_UP_MS たってもロックを返さなかった
   *   - ロックの片付けや state の書き込みの試し直しが MAX_RETRIES 回を超えた
   *   - 待っている間に shouldStop() が true を返した（呼ぶ側が止められた。声を選ぶ画面の試し聞きを、save や close で止めたとき）
   * @param {() => boolean} [shouldStop]  待つのをやめるか。渡さなければ、やめない（ふだんの読み上げ）
   */
  async acquire(shouldStop = () => false) {
    this.register();
    let sameTabSince = null;
    while (!shouldStop() && this.#isLatestRequest()) {
      try {
        fs.mkdirSync(this.#lockDir);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const snapshot = this.#inspectLock();
        if (snapshot === null) continue; // 調べる前に返された。すぐ取り直す
        // 状態を読んだあとに確かめ直す。同じタブの新しい返事がもうロックを取っていたら、それを待たずに終わる
        if (!this.#isLatestRequest()) return false;
        if (this.#isStale(snapshot)) {
          if (!this.#countRetry()) return false;
          this.#removeIfUnchanged(snapshot);
        } else if (snapshot.read.kind === 'present' && snapshot.read.state.session === this.#sessionId) {
          // 同じタブ: 読んでいる本人が新しい要求に気づいて自分の声を止め、ロックを返すのを待つ
          sameTabSince ??= Date.now();
          if (Date.now() - sameTabSince > SAME_TAB_GIVE_UP_MS) return false;
        } else {
          sameTabSince = null;
        }
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      // 取ったらすぐに state（最初の合図）を書く。書けなければロックを返して試し直す
      if (!this.#writeState()) {
        removeQuietly(fs.rmdirSync, this.#lockDir);
        if (!this.#countRetry()) return false;
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      this.#locked = true;
      // ロックを取ったあとにも確かめ直す。同じタブの新しい返事が来ていたら、ロックを譲って終わる
      if (!this.#isLatestRequest()) {
        this.release();
        return false;
      }
      return true;
    }
    return false;
  }

  /**
   * 読んでいる間の見張りと、生存の合図の書き直しを始める。次のときに onStop(reason) を呼ぶ（理由ごとに1回だけ）。
   *   'replaced'  同じタブの新しい要求が来た。合図は release() まで書き続ける
   *               （声が止まらずにロックを返せないとき、合図が途切れて新しい要求に取られ、声が重なるのを防ぐ。
   *                新しい要求は SAME_TAB_GIVE_UP_MS で読まずにあきらめる）
   *   'lost'      ロックを失った（合図が途切れた間に片付けられた）。見張りも合図もやめ、ロックには触らずに終わる
   * 呼ばれた側は自分の声を止める（声が止まれば読み上げが終わり、release() でロックが返る）。
   */
  startWatching(onStop) {
    this.stopWatching();
    let lastBeat = Date.now();
    let replaced = false;
    this.#watchTimer = setInterval(() => {
      if (!replaced && !this.#isLatestRequest()) {
        replaced = true;
        onStop('replaced');
      }
      const now = Date.now();
      if (now - lastBeat < HEARTBEAT_INTERVAL_MS) return;
      const owns = this.#ownsLock();
      if (owns === false) {
        this.stopWatching();
        this.#locked = false;
        onStop('lost');
        return;
      }
      // 一時的に読めない、または書けないときは、次の回に書き直す（STALE_AFTER_MS までに何度か試せる）
      if (owns === true && this.#writeState()) lastBeat = now;
    }, WATCH_INTERVAL_MS);
  }

  stopWatching() {
    if (this.#watchTimer === null) return;
    clearInterval(this.#watchTimer);
    this.#watchTimer = null;
  }

  /**
   * ロックを返す。state が自分のものだと確かめられたときだけ消す。
   * 自分のものでないとき（ほかのタブに取られたとき）や、一時的に読めずに確かめられないときは、触らずに終わる。
   * 確かめられないまま消すと、ほかのタブが取り直したロックを消してしまうおそれがあるため。
   * 触らずに終わったロックが自分のものでも、合図が止まるので、STALE_AFTER_MS のあとにほかのタブが片付ける。
   */
  release() {
    this.stopWatching();
    if (!this.#locked) return;
    this.#locked = false;
    removeQuietly(fs.rmSync, this.#stateTmp);
    if (this.#ownsLock() !== true) return;
    removeQuietly(fs.rmSync, this.#stateFile);
    removeQuietly(fs.rmdirSync, this.#lockDir);
  }

  /**
   * タブごとの一時ファイルのうち、TEMP_MAX_AGE_MS より長く更新されていないものを片付ける（落ちたプロセスが残したものなど）。
   * 読み上げの最後（読まずに終わるときも）に呼ぶ。
   *
   * 読み終わったときに自分の latest-<タブ> は消さない。消すと、同じタブで待っている古い要求が、
   * latest-<タブ> がないことを「自分が最新」と受け取り、古い返事を読むおそれがあるため。
   * latest-<タブ> も、ほかの一時ファイルと同じく、古くなったら片付ける。
   */
  cleanupTempFiles() {
    let names;
    try {
      names = fs.readdirSync(this.#workDir);
    } catch {
      return;
    }
    const now = Date.now();
    for (const name of names) {
      if (!TEMP_FILE_PATTERN.test(name)) continue;
      const file = path.join(this.#workDir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > TEMP_MAX_AGE_MS) fs.rmSync(file, { force: true });
      } catch {
        // 消されたばかりなどは無視する
      }
    }
  }

  /** 試し直しを1回数える。MAX_RETRIES 回を超えたら false を返す（延々と続けないため）。 */
  #countRetry() {
    this.#retries += 1;
    return this.#retries <= SpeechQueue.MAX_RETRIES;
  }

  /** 要求のセッションと、その latest-<タブ> の場所を決める */
  #useSession(sessionId) {
    this.#sessionId = sessionId;
    const sessionHash = crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
    this.#latestPath = path.join(this.#workDir, `latest-${sessionHash}`);
  }

  /**
   * latest-<タブ> に自分の番号を書く。一時ファイルに書いてから置き換える。
   * Windows では、ほかのプロセスが latest-<タブ> を開いている瞬間（同じタブの前の読み上げが、最新の要求を確かめているときなど）は、
   * 置き換えが失敗する（#91）。少し待って置き換え直し、それでも置き換えられなければ、どのタブとも違うセッションの要求にする。
   * ほかの失敗は、そのまま外に出す。
   *
   * 待っている間に、ほかのプロセスが同じタブの新しい要求を登録していたら、上書きしないよう、置き換え直さずにやめる。latest-<タブ> の
   * 中身が、1 回目の置き換えの前に読んだものから変わっていれば、登録されたとみなす。
   * 確かめてから置き換えるまでの、ごく短い間に登録されたものには気づけず、上書きする。
   * また、古い要求と新しい要求が、ほぼ同時に両方とも 1 回目に失敗したときは、先に置き換え直せた古いほうを、新しいほうが「新しい要求」と
   * 取り違えて、読まずに終わることがある（番号だけでは、どちらが新しいか分からないため）。
   * 同じプロセスの中（声を選ぶ画面の係）では、同期のまま待つので、待っている間に次の試し聞きが登録することはない。
   */
  #registerRequest() {
    const tmp = `${this.#latestPath}.${process.pid}`;
    let before = this.#readLatest();
    fs.writeFileSync(tmp, this.#requestId);
    for (const delayMs of REPLACE_DELAYS_MS) {
      sleepSync(delayMs);
      if (delayMs > 0) {
        const latest = this.#readLatest();
        if (latest === null) continue; // 確かめられないまま上書きしない。次の回に確かめ直す
        // 1 回目の前に読めなかったときは、初めて読めた中身と比べていく（読めない間は、ほかの要求も置き換えられないため）
        before ??= latest;
        // なくなったのは、古いものの片付け（cleanupTempFiles()）なので、新しい要求ではない
        if (latest !== before && latest !== '') {
          removeQuietly(fs.rmSync, tmp);
          return;
        }
      }
      try {
        fs.renameSync(tmp, this.#latestPath);
        return;
      } catch (err) {
        if (!REPLACE_BLOCKED_CODES.has(err.code)) throw err;
      }
    }
    removeQuietly(fs.rmSync, tmp);
    this.#useSession(this.#requestId);
  }

  /** latest-<タブ> の中身（最新の要求の番号）。ないときは空文字、一時的に読めないときは null */
  #readLatest() {
    try {
      return fs.readFileSync(this.#latestPath, 'utf8').trim();
    } catch (err) {
      return err.code === 'ENOENT' ? '' : null;
    }
  }

  #isLatestRequest() {
    try {
      return fs.readFileSync(this.#latestPath, 'utf8').trim() === this.#requestId;
    } catch {
      return true;
    }
  }

  /** state（合図）を書く。一時ファイルに書いてから置き換えるので、途中の状態は読まれない。書けたら true。 */
  #writeState() {
    try {
      fs.writeFileSync(this.#stateTmp, JSON.stringify({ requestId: this.#requestId, session: this.#sessionId, beatAt: Date.now() }));
      fs.renameSync(this.#stateTmp, this.#stateFile);
      return true;
    } catch {
      removeQuietly(fs.rmSync, this.#stateTmp);
      return false;
    }
  }

  /**
   * state を読む。
   *   { kind: 'present', state }  持ち主の { requestId, session, beatAt }
   *   ABSENT                      ない、または読めない形
   *   UNREADABLE                  一時的に読めない
   */
  #readState() {
    let text;
    try {
      text = fs.readFileSync(this.#stateFile, 'utf8');
    } catch (err) {
      return err.code === 'ENOENT' ? ABSENT : UNREADABLE;
    }
    try {
      const state = JSON.parse(text);
      if (state && typeof state.requestId === 'string' && typeof state.session === 'string' && Number.isFinite(state.beatAt)) {
        return { kind: 'present', state };
      }
    } catch {
      // 読めない形（古い版の「PID:セッション」形式など）は、ないものとして扱う
    }
    return ABSENT;
  }

  /** state が自分のものか。true: 自分のもの / false: ない、またはほかの要求のもの / null: 一時的に読めない */
  #ownsLock() {
    const read = this.#readState();
    if (read.kind === 'unreadable') return null;
    return read.kind === 'present' && read.state.requestId === this.#requestId;
  }

  /**
   * 今のロックの様子を読む。ロックがなければ null。
   *   dirId    ロックのフォルダの身元（作り直されたかを見分ける。state がないときの判定に使う）
   *   ctimeMs  ロックのフォルダができた時刻（state がないときの猶予に使う）
   *   read     #readState() の結果
   * フォルダを一時的に調べられないときは、read を UNREADABLE にして、判断を次の確認に回す。
   */
  #inspectLock() {
    let stat;
    try {
      stat = fs.statSync(this.#lockDir, { bigint: true });
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      return { dirId: null, ctimeMs: Date.now(), read: UNREADABLE };
    }
    return { dirId: `${stat.ino}:${stat.birthtimeNs}`, ctimeMs: Number(stat.ctimeMs), read: this.#readState() };
  }

  /** 持ち主がいないロックか。一時的に state を読めないときは、判断を次の確認に回す（false）。 */
  #isStale(snapshot) {
    const now = Date.now();
    switch (snapshot.read.kind) {
      case 'present':
        return now - snapshot.read.state.beatAt > STALE_AFTER_MS;
      case 'absent':
        return now - snapshot.ctimeMs > NO_STATE_GRACE_MS;
      default:
        return false;
    }
  }

  /**
   * 持ち主がいないと判定したロックを片付ける。消す直前に読み直し、判定に使ったときと同じときだけ消す。
   *   合図が古かった（state があった）:
   *     読み直した state が、同じ要求の同じ合図のときだけ消す。state がなくなっていたら消さない
   *     （別のタブが片付けて取り直した直後で、まだ state を書いていない場合があるため）
   *   state がないまま猶予が切れた:
   *     まだ state がなく、ロックのフォルダが作り直されていない（身元が同じ）ときだけ消す
   *     （state がないことだけで「違う持ち主」とすると、state を書く前に落ちた持ち主のロックがいつまでも残るため）
   */
  #removeIfUnchanged(snapshot) {
    const current = this.#inspectLock();
    if (current === null) return;
    if (snapshot.read.kind === 'present') {
      if (current.read.kind !== 'present') return;
      const judged = snapshot.read.state;
      const now = current.read.state;
      if (now.requestId !== judged.requestId || now.beatAt !== judged.beatAt) return;
    } else if (current.read.kind !== 'absent' || current.dirId !== snapshot.dirId) {
      return;
    }
    removeQuietly(fs.rmSync, this.#stateFile);
    removeQuietly(fs.rmdirSync, this.#lockDir);
  }
}

module.exports = { SpeechQueue };
