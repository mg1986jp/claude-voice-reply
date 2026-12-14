/**
 * SpeechQueue のテスト: ファイル操作の失敗や行き違いなど、まれな道筋（fs の関数を一時的に差し替えて起こす）
 *   npm test
 *
 * 差し替えは h.hookFs() に「パス → 何回目の呼び出しで何をするか」の表で渡す。差し替えたら、すぐに t.after() で元に戻す予約をする。
 * 登録のファイル（latest-<タブ>）を置き換え直す前の待ちは、recordWaits() で記録だけにして、本物の時間を待たない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SpeechQueue } = require('../scripts/lib/speech-queue');
const h = require('./helpers');

/**
 * 同期の待ち（Atomics.wait）を、待たずに記録するだけにする。返り値の並びに、待つように頼まれた時間（ミリ秒）が順に入る。
 * during は「待つ時間 → その間に起こすこと」の表（ほかのプロセスが登録した、など）。
 */
function recordWaits(t, during = {}) {
  const waits = [];
  t.mock.method(Atomics, 'wait', (view, index, value, ms) => {
    assert.equal(view[index], value, '本物の Atomics.wait は、値が違うと待たずに戻る');
    waits.push(ms);
    h.lookup(during, ms, () => {})();
  });
  return waits;
}

/** 作業フォルダにある、タブの登録のファイルの書きかけ（latest-<タブ>.<PID>） */
const latestTemps = (workDir) => fs.readdirSync(workDir).filter((name) => /^latest-.+\./.test(name));

test('ロックを取った直後に state を書けなかったら、ロックを返して試し直す', async (t) => {
  const workDir = h.makeWorkDir(t);
  // state への置き換え（renameSync の 2 番目の引数）の 1 回目だけ失敗させる
  const restore = h.hookFs('renameSync', { [h.stateFile(workDir)]: { 1: h.throws('EBUSY') } }, { argIndex: 1 });
  t.after(restore);

  const queue = new SpeechQueue('tab-A', workDir);
  assert.equal(await queue.acquire(), true);
  restore();
  assert.equal(restore.counts[h.stateFile(workDir)], 2, '1 回失敗して、2 回目で書けた');
  assert.equal(h.readState(workDir).session, 'tab-A');
  assert.deepEqual(fs.readdirSync(workDir).filter((n) => n.startsWith('state.tmp.')), [], '書きかけが残らない');
  queue.release();
});

test('state を書けないことが続いたら、試し直しの上限であきらめ、ロックを残さない', async (t) => {
  const workDir = h.makeWorkDir(t);
  const restore = h.hookFs('renameSync', { [h.stateFile(workDir)]: { other: h.throws('EBUSY') } }, { argIndex: 1 });
  t.after(restore);

  assert.equal(await new SpeechQueue('tab-A', workDir).acquire(), false);
  restore();
  assert.equal(fs.existsSync(h.lockDir(workDir)), false);
});

test('登録のファイルを、ほかのプロセスが開いていて置き換えられなくても、置き直して通れば、同じタブの最新の要求になり、前の読み上げが止まる', async (t) => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    await t.test(code, async (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      const reader = new SpeechQueue('tab-A', workDir);
      assert.equal(await reader.acquire(), true);
      const reasons = [];
      reader.startWatching((reason) => {
        reasons.push(reason);
        reader.release();
      });
      // 新しい要求の、1 回目の置き換えだけ失敗させる
      const waits = recordWaits(t);
      const restore = h.hookFs('renameSync', { [latest]: { 1: h.throws(code) } }, { argIndex: 1 });
      t.after(restore);

      const newer = new SpeechQueue('tab-A', workDir);
      try {
        assert.equal(await newer.acquire(), true);
        assert.equal(restore.counts[latest], 2, '1 回失敗して、2 回目で置き換えた');
        assert.deepEqual(waits, [0, 10]);
        assert.deepEqual(reasons, ['replaced'], '前の読み上げが、新しい要求に気づいて止まる');
        const state = h.readState(workDir);
        assert.equal(state.session, 'tab-A');
        assert.equal(fs.readFileSync(latest, 'utf8'), state.requestId, 'タブの最新の要求として登録されている');
        assert.deepEqual(latestTemps(workDir), [], '書きかけが残らない');
      } finally {
        reader.release();
        newer.release();
      }
    });
  }
});

test('登録のファイルの置き換えに失敗するたびに、決めた時間だけ待って置き直し、通ったらそれ以上は待たない', async (t) => {
  // [失敗する回数, 置き換えるたびに、その前に待つ時間（ミリ秒。1 回目は待たない）]
  const cases = [
    [0, [0]],
    [1, [0, 10]],
    [2, [0, 10, 20]],
    [3, [0, 10, 20, 40]],
    [4, [0, 10, 20, 40, 80]],
    [5, [0, 10, 20, 40, 80, 150]],
  ];
  for (const [failures, expected] of cases) {
    await t.test(`${failures} 回失敗する`, (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      const waits = recordWaits(t);
      const plan = Object.fromEntries(Array.from({ length: failures }, (_, i) => [i + 1, h.throws('EPERM')]));
      const restore = h.hookFs('renameSync', { [latest]: plan }, { argIndex: 1 });
      t.after(restore);

      new SpeechQueue('tab-A', workDir).register();
      assert.deepEqual(waits, expected);
      assert.equal(restore.counts[latest], failures + 1);
      assert.equal(fs.existsSync(latest), true, '登録できている');
    });
  }
});

test('登録のファイルを置き直すのを待つ間に、同じタブの新しい要求が登録されたら、上書きせずに、読まずに終わる', async (t) => {
  // reads と renames は、登録のファイルの読み取りと置き換えの、何回目を失敗させるか
  const cases = [
    { label: '前の要求の登録がある', existing: ['old-request'], reads: {}, renames: { 1: h.throws('EPERM') }, newerAt: 10, waits: [0, 10] },
    { label: '登録のファイルがまだない', existing: [], reads: {}, renames: { 1: h.throws('EPERM') }, newerAt: 10, waits: [0, 10] },
    {
      label: '1 回目の前は読めず、初めて読めたあとで登録された',
      existing: ['old-request'],
      reads: { 1: h.throws('EBUSY') },
      renames: { 1: h.throws('EPERM'), 2: h.throws('EPERM') },
      newerAt: 20,
      waits: [0, 10, 20],
    },
  ];
  for (const { label, existing, reads, renames, newerAt, waits: expectedWaits } of cases) {
    await t.test(label, async (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      existing.forEach((requestId) => fs.writeFileSync(latest, requestId));
      const waits = recordWaits(t, { [newerAt]: () => fs.writeFileSync(latest, 'newer-request') });
      t.after(h.hookFs('readFileSync', { [latest]: reads }));
      const restoreRename = h.hookFs('renameSync', { [latest]: renames }, { argIndex: 1 });
      t.after(restoreRename);

      assert.equal(await new SpeechQueue('tab-A', workDir).acquire(), false, '読まずに終わる');
      assert.equal(fs.readFileSync(latest, 'utf8'), 'newer-request', '新しい要求の登録が残る');
      assert.deepEqual(waits, expectedWaits, '気づいたら、それ以上は待たない');
      assert.equal(restoreRename.counts[latest], Object.keys(renames).length, '気づいたあとは置き直さない');
      assert.deepEqual(latestTemps(workDir), [], '書きかけが残らない');
      assert.equal(fs.existsSync(h.lockDir(workDir)), false, 'ロックを取らない');
    });
  }
});

test('登録のファイルを置き直すのを待つ間に、新しい要求が登録されなければ、置き直して、同じタブの最新の要求になる', async (t) => {
  // reads は、登録のファイルの読み取りの、何回目を失敗させるか。置き換えは、どれも 1 回目だけ失敗させる
  const cases = [
    { label: 'だれも登録しない', during: () => ({}), reads: {}, waits: [0, 10] },
    { label: '登録のファイルが消える（古いものの片付け）', during: (latest) => ({ 10: () => fs.rmSync(latest) }), reads: {}, waits: [0, 10] },
    { label: '1 回目の前は読めず、次に読める', during: () => ({}), reads: { 1: h.throws('EBUSY') }, waits: [0, 10] },
    {
      label: '1 回目の前も次も読めず、その次に読める（読めない回は置き直さない）',
      during: () => ({}),
      reads: { 1: h.throws('EBUSY'), 2: h.throws('EBUSY') },
      waits: [0, 10, 20],
    },
  ];
  for (const { label, during, reads, waits: expectedWaits } of cases) {
    await t.test(label, async (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      fs.writeFileSync(latest, 'old-request');
      const waits = recordWaits(t, during(latest));
      t.after(h.hookFs('readFileSync', { [latest]: reads }));
      const restoreRename = h.hookFs('renameSync', { [latest]: { 1: h.throws('EPERM') } }, { argIndex: 1 });
      t.after(restoreRename);

      const queue = new SpeechQueue('tab-A', workDir);
      assert.equal(await queue.acquire(), true);
      const state = h.readState(workDir);
      assert.equal(state.session, 'tab-A');
      assert.equal(fs.readFileSync(latest, 'utf8'), state.requestId, 'タブの最新の要求として登録されている');
      assert.deepEqual(waits, expectedWaits);
      assert.equal(restoreRename.counts[latest], 2, '1 回失敗して、2 回目で置き換えた');
      assert.deepEqual(latestTemps(workDir), [], '書きかけが残らない');
      queue.release();
    });
  }
});

test('登録のファイルを最後まで置き換えられなかったら、別のタブの要求として順番を待ち、前の読み上げが終わってから取る', async (t) => {
  // reads と renames は、新しい要求が登録する間の、登録のファイルの読み取りと置き換えの失敗
  const cases = [
    { label: '置き換えが、いつも失敗する', reads: {}, renames: { other: h.throws('EPERM') }, tries: 6 },
    { label: '1 回目の置き換えが失敗し、そのあとも登録のファイルを読めない', reads: { other: h.throws('EBUSY') }, renames: { 1: h.throws('EPERM') }, tries: 1 },
  ];
  for (const { label, reads, renames, tries } of cases) {
    await t.test(label, async (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      const reader = new SpeechQueue('tab-A', workDir);
      assert.equal(await reader.acquire(), true);
      const readerRequest = h.readState(workDir).requestId;
      const waits = recordWaits(t);
      const restoreRename = h.hookFs('renameSync', { [latest]: renames }, { argIndex: 1 });
      t.after(restoreRename);
      const restoreRead = h.hookFs('readFileSync', { [latest]: reads });
      t.after(restoreRead);
      // 待っている側がロックを調べた回数を数える（数えるだけで、いつも本物を呼ぶ）
      const restoreStat = h.hookFs('statSync', { [h.lockDir(workDir)]: {} });
      t.after(restoreStat);

      const newerQueue = new SpeechQueue('tab-A', workDir);
      const newer = h.track(newerQueue.acquire());
      restoreRead(); // 登録は acquire() が戻る前に終わっている。前の読み上げの見張りは、本物を読む
      // アサーションが失敗しても、見張りを止め、待っている取得を回収してから終わる（作業フォルダを消す前に）
      try {
        reader.startWatching(() => assert.fail('登録できなかった要求では、前の読み上げは止まらない'));
        assert.deepEqual(waits, [0, 10, 20, 40, 80, 150]);
        assert.equal(restoreRename.counts[latest], tries, '置き換えようとした回数');
        assert.deepEqual(latestTemps(workDir), [], '書きかけを残さない');
        await h.waitFor(() => h.lookup(restoreStat.counts, h.lockDir(workDir), 0) >= 3, 2000, '待っている側がロックを 3 回調べる');
        assert.equal(newer.settled, false, '前の読み上げが終わるまで待つ');

        reader.release();
        assert.equal(await newer.promise, true, '読まずに終わらない');
        const state = h.readState(workDir);
        assert.equal(state.session, state.requestId, 'どのタブとも違うセッションとして取る');
        assert.equal(fs.readFileSync(latest, 'utf8'), readerRequest, 'タブの最新の要求は、前の読み上げのまま');
      } finally {
        reader.release();
        try {
          await newer.promise;
        } finally {
          newerQueue.release();
        }
      }
    });
  }
});

test('登録のファイルの置き換えが、ほかのエラーで失敗したら、置き直さずに、そのまま外に出す', async (t) => {
  for (const code of ['ENOENT', 'ENOSPC']) {
    await t.test(code, (t) => {
      const workDir = h.makeWorkDir(t);
      const latest = h.latestFile(workDir, 'tab-A');
      const waits = recordWaits(t);
      const restore = h.hookFs('renameSync', { [latest]: { other: h.throws(code) } }, { argIndex: 1 });
      t.after(restore);

      assert.throws(() => new SpeechQueue('tab-A', workDir).register(), { code });
      assert.equal(restore.counts[latest], 1);
      assert.deepEqual(waits, [0], '待たない');
    });
  }
});

test('ロックを取った直後に、同じタブの新しい要求が来ていたら、ロックを譲って読まずに終わる', async (t) => {
  const workDir = h.makeWorkDir(t);
  const takeThenNewerArrives = (real, args) => {
    const result = real(...args);
    fs.writeFileSync(h.latestFile(workDir, 'tab-A'), 'a-newer-request'); // 取った直後に新しい要求が書いた
    return result;
  };
  const restore = h.hookFs('mkdirSync', { [h.lockDir(workDir)]: { 1: takeThenNewerArrives } });
  t.after(restore);

  assert.equal(await new SpeechQueue('tab-A', workDir).acquire(), false);
  restore();
  assert.equal(fs.existsSync(h.lockDir(workDir)), false, 'ロックを譲る');
  assert.equal(fs.existsSync(h.stateFile(workDir)), false);
});

test('待っている間にタブの latest-* が消されても、自分を最新として扱って順番を待ち続ける', async (t) => {
  const workDir = h.makeWorkDir(t);
  const owner = { requestId: 'other-tab', session: 'tab-X' };
  h.plantLock(workDir, { ...owner, beatAt: Date.now() });
  const beat = setInterval(() => h.writeState(workDir, { ...owner, beatAt: Date.now() }), 300);
  t.after(() => clearInterval(beat));
  // 待っている側がロックを取ろうとした回数と、調べた回数を数える（数えるだけで、いつも本物を呼ぶ）
  const restoreMkdir = h.hookFs('mkdirSync', { [h.lockDir(workDir)]: {} });
  t.after(restoreMkdir);
  const restoreStat = h.hookFs('statSync', { [h.lockDir(workDir)]: {} });
  t.after(restoreStat);
  const checks = () => h.lookup(restoreStat.counts, h.lockDir(workDir), 0);

  const waiting = h.track(new SpeechQueue('tab-A', workDir).acquire());
  // ロックを取ろうとした（順番待ちに入った）ことを確かめてから、latest-* を消す
  await h.waitFor(() => h.lookup(restoreMkdir.counts, h.lockDir(workDir), 0) >= 1, 2000, '待っている側がロックを取ろうとする');
  fs.rmSync(h.latestFile(workDir, 'tab-A'));
  const seen = checks();
  await h.waitFor(() => checks() >= seen + 3, 2000, 'latest-* が消えたあと、ロックを 3 回調べる');
  assert.equal(waiting.settled, false);
  clearInterval(beat);
  fs.rmSync(h.stateFile(workDir));
  fs.rmdirSync(h.lockDir(workDir));
  assert.equal(await waiting.promise, true);
});

test('state が古い版の形式（PID:セッション）に書き換わっていたら、ロックを失ったとして自分の声を止める', async (t) => {
  const workDir = h.makeWorkDir(t);
  const reader = new SpeechQueue('tab-A', workDir);
  assert.equal(await reader.acquire(), true);
  const reasons = [];
  try {
    reader.startWatching((reason) => reasons.push(reason));
    h.writeRawState(workDir, '1234:tab-A');
    await h.waitFor(() => reasons.length > 0, 1500, '気づく');
    assert.deepEqual(reasons, ['lost']);
  } finally {
    reader.release();
  }
  assert.equal(fs.existsSync(h.lockDir(workDir)), true, 'ロックには触らない');
});

test('state が一時的に読めない間は、持ち主はロックを失ったとみなさず、読めるようになったら合図を書き続ける', async (t) => {
  const workDir = h.makeWorkDir(t);
  const reader = new SpeechQueue('tab-A', workDir);
  assert.equal(await reader.acquire(), true);
  const reasons = [];
  try {
    reader.startWatching((reason) => reasons.push(reason));
    const restore = h.hookFs('readFileSync', { [h.stateFile(workDir)]: { other: h.throws('EBUSY') } });
    t.after(restore);
    // 合図を書く前の確かめで、state の読み取りに実際に失敗するまで待つ（失敗させた呼び出しの回数で確かめる）
    await h.waitFor(() => h.lookup(restore.counts, h.stateFile(workDir), 0) > 0, 1500, '監視が state の読み取りに失敗する');
    restore();
    assert.deepEqual(reasons, []);
    const before = h.readState(workDir).beatAt;
    await h.waitFor(() => h.readState(workDir).beatAt > before, 1500, '合図の書き直しが戻る');
    assert.deepEqual(reasons, []);
  } finally {
    reader.release();
  }
});

test('ロックを返すときに state が一時的に読めず、持ち主か確かめられないときは、ロックに触らない', async (t) => {
  const workDir = h.makeWorkDir(t);
  const reader = new SpeechQueue('tab-A', workDir);
  assert.equal(await reader.acquire(), true);
  const owned = h.readState(workDir);

  const restore = h.hookFs('readFileSync', { [h.stateFile(workDir)]: { other: h.throws('EBUSY') } });
  t.after(restore);
  reader.release();
  restore();

  assert.equal(fs.existsSync(h.lockDir(workDir)), true, '確かめられないときは消さない');
  assert.deepEqual(h.readState(workDir), owned);
});

test('合図の古いロックでも、state が一時的に読めない間は片付けず、読めるようになってから片付ける', async (t) => {
  const workDir = h.makeWorkDir(t);
  h.plantLock(workDir, { requestId: 'dead-owner', session: 'tab-X', beatAt: Date.now() - 3500 });
  const restore = h.hookFs('readFileSync', { [h.stateFile(workDir)]: { other: h.throws('EBUSY') } });
  t.after(restore);

  const queue = h.track(new SpeechQueue('tab-B', workDir).acquire());
  // ロックを調べるたびに state を 1 回読む。その読み取りに 3 回失敗するまで待つ
  await h.waitFor(() => h.lookup(restore.counts, h.stateFile(workDir), 0) >= 3, 2000, 'ロックを 3 回調べる（state はいつも読めない）');
  assert.equal(queue.settled, false);
  assert.equal(h.readState(workDir).requestId, 'dead-owner');
  restore();
  assert.equal(await queue.promise, true);
  assert.equal(h.readState(workDir).session, 'tab-B');
});

test('ロックのフォルダを一時的に調べられない間は片付けず、調べられるようになってから片付ける', async (t) => {
  const workDir = h.makeWorkDir(t);
  h.plantLock(workDir, { requestId: 'dead-owner', session: 'tab-X', beatAt: Date.now() - 3500 });
  const restore = h.hookFs('statSync', { [h.lockDir(workDir)]: { other: h.throws('EPERM') } });
  t.after(restore);

  const queue = h.track(new SpeechQueue('tab-B', workDir).acquire());
  await h.waitFor(() => h.lookup(restore.counts, h.lockDir(workDir), 0) >= 3, 2000, 'ロックを 3 回調べる（フォルダはいつも調べられない）');
  assert.equal(queue.settled, false);
  assert.equal(h.readState(workDir).requestId, 'dead-owner');
  restore();
  assert.equal(await queue.promise, true);
});

test('合図が古いと判定したあと、消す直前にロックがなくなっていたら、何も消さずに取り直す', async (t) => {
  const workDir = h.makeWorkDir(t);
  h.plantLock(workDir, { requestId: 'dead-owner', session: 'tab-X', beatAt: Date.now() - 3500 });
  // 1 回目: 様子を調べる（合図が古い） / 2 回目: 消す直前の読み直し。その前に、別のタブが先に片付けたことにする
  const anotherTabCleanedUp = (real, args) => {
    fs.rmSync(h.stateFile(workDir));
    fs.rmdirSync(h.lockDir(workDir));
    return real(...args);
  };
  const restore = h.hookFs('statSync', { [h.lockDir(workDir)]: { 2: anotherTabCleanedUp } });
  t.after(restore);

  const queue = new SpeechQueue('tab-B', workDir);
  assert.equal(await queue.acquire(), true);
  restore();
  assert.equal(h.readState(workDir).session, 'tab-B');
  queue.release();
});

test('ロックを取ろうとして調べる前に返されていたら、すぐに取り直す', async (t) => {
  const workDir = h.makeWorkDir(t);
  h.plantLock(workDir, { requestId: 'other-tab', session: 'tab-X', beatAt: Date.now() });
  // 1 回目の様子を調べる前に（mkdir で EEXIST になったあと）、持ち主が返したことにする
  const ownerReturned = (real, args) => {
    fs.rmSync(h.stateFile(workDir));
    fs.rmdirSync(h.lockDir(workDir));
    return real(...args);
  };
  const restore = h.hookFs('statSync', { [h.lockDir(workDir)]: { 1: ownerReturned } });
  t.after(restore);

  const queue = new SpeechQueue('tab-B', workDir);
  const acquired = queue.acquire();
  try {
    // 待たずに取り直すなら、acquire() が最初に待つより前に state を書き終えている（0.15 秒待つ実装では、まだ書かれていない）
    assert.equal(h.readState(workDir).session, 'tab-B', '待つ前に取り直す');
  } finally {
    assert.equal(await acquired, true);
  }
  restore();
  queue.release();
});

test('片付けで作業フォルダの一覧を読めないときや、ファイルを調べられないときは、何もせずに終わる', async (t) => {
  const workDir = h.makeWorkDir(t);
  const queue = new SpeechQueue('tab-A', workDir);
  const oldFile = path.join(workDir, 'latest-00000000000000aa');
  fs.writeFileSync(oldFile, 'x');
  const old = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(oldFile, old, old);

  const restoreReaddir = h.hookFs('readdirSync', { [workDir]: { other: h.throws('EACCES') } });
  t.after(restoreReaddir);
  assert.doesNotThrow(() => queue.cleanupTempFiles());
  restoreReaddir();
  assert.equal(fs.existsSync(oldFile), true);

  const restoreStat = h.hookFs('statSync', { [oldFile]: { other: h.throws('EPERM') } });
  t.after(restoreStat);
  assert.doesNotThrow(() => queue.cleanupTempFiles());
  restoreStat();
  assert.equal(fs.existsSync(oldFile), true);

  queue.cleanupTempFiles();
  assert.equal(fs.existsSync(oldFile), false, 'ふだんは消える');
});
