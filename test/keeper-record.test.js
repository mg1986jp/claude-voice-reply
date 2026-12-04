/**
 * 見張り役の記録と、取り残されたエンジンの見分け方・止め方（scripts/engines/keeper-record.js）のテスト
 *   node --test test/*.test.js
 *
 * プロセスは起動しない。プロセスが動いているか（process.kill(pid, 0)）と、止めること（process.kill(pid, 'SIGTERM')）は
 * process.kill を差し替えて決め、Mac の ps（child_process.spawnSync）も差し替える（どの OS でも、Mac の見分け方を確かめるため）。
 * 本物の ps で、起動時刻とコマンドを読めることは、Mac でだけ確かめる。
 * 取り残されたエンジンの見分け方は Mac のパス（/ でつなぐ）で確かめるので、どの OS でも、エンジンの置き場所は Mac の形の文字で作る。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { readRecord, writeRecord, processInfo, isOrphanedEngine, terminate } = require('../scripts/engines/keeper-record');

const [, VOICEVOX] = ENGINES;
/** ps の lstart の形（LC_ALL=C） */
const LSTART = 'Thu Dec  3 19:01:02 2026';
const ENGINE_PID = 4321;

/** エンジンの置き場所（記録を読み書きする本物のフォルダ） */
const pathsIn = (t) => enginePaths(h.makeWorkDir(t), VOICEVOX, 'darwin');
/** 取り残されたエンジンを見分けるときの、エンジンの置き場所（Mac の形の文字。isOrphanedEngine() は base だけを使う） */
const MAC_PATHS = { base: '/data/engines/voicevox', executable: '/data/engines/voicevox/0.26.2/run' };

/** process.kill の答え（プロセスが動いていれば true を返し、いなければ ESRCH で失敗する。本物と同じ） */
const KILL_RESULT = {
  true: () => true,
  false: () => {
    throw h.fsError('ESRCH');
  },
};

/**
 * process.kill を差し替える。lives は pid ごとの、動いていると答える回数（動いているかの確かめ、process.kill(pid, 0) のたびに 1 つ減る。
 * Infinity ならずっと動いている。表にない pid はいない）。送ったシグナルを [pid, シグナル] で返す
 */
function fakeProcesses(t, lives) {
  const signalled = [];
  t.mock.method(process, 'kill', (pid, signal = 'SIGTERM') => {
    signalled.push([pid, signal]);
    const left = h.lookup(lives, pid, 0);
    lives[pid] = left - Number(signal === 0);
    return KILL_RESULT[String(left > 0)]();
  });
  return signalled;
}

/** Mac の ps を差し替える: pid ごとの ps の結果（{ status, stdout }）。表にない pid は、見つからなかったときの結果 */
function fakePs(t, results) {
  return t.mock.method(childProcess, 'spawnSync', (_command, args) => h.lookup(results, Number(args.at(-1)), { status: 1, stdout: '' }));
}

/** 見張り役の記録（fields で変える） */
const recordOf = (paths, fields = {}) => ({
  engine: 'voicevox',
  enginePid: ENGINE_PID,
  engineStartedAt: LSTART,
  executable: paths.executable,
  state: 'ready',
  ...fields,
});

test('readRecord() は記録を読む。ないとき、JSON でないとき、オブジェクトでないときは null', (t) => {
  const paths = pathsIn(t);
  fs.mkdirSync(paths.base, { recursive: true });
  assert.equal(readRecord(paths), null, 'ない');
  // [中身, 読んだ結果]
  const cases = [
    ['{', null],
    ['null', null],
    ['3', null],
    ['{"state":"ready"}', { state: 'ready' }],
  ];
  for (const [content, expected] of cases) {
    fs.writeFileSync(paths.keeperRecord, content);
    assert.deepEqual(readRecord(paths), expected, content);
  }
});

test('writeRecord() は、別の名前で書いてから置き換える。書けなくても例外を投げず、書きかけのファイルを残さない', (t) => {
  const paths = pathsIn(t);
  fs.mkdirSync(paths.base, { recursive: true });
  writeRecord(paths, { state: 'ready' });
  assert.equal(fs.readFileSync(paths.keeperRecord, 'utf8'), '{\n  "state": "ready"\n}\n');
  assert.deepEqual(fs.readdirSync(paths.base), ['keeper.json']);

  // 置き換える先がフォルダ（中身あり）なので、置き換えられない
  fs.rmSync(paths.keeperRecord);
  fs.mkdirSync(path.join(paths.keeperRecord, 'x'), { recursive: true });
  writeRecord(paths, { state: 'stopped' });
  assert.deepEqual(fs.readdirSync(paths.base), ['keeper.json'], '書きかけのファイルを消す');
  assert.equal(fs.statSync(paths.keeperRecord).isDirectory(), true);

  // フォルダがないので、書けない
  writeRecord(enginePaths(path.join(h.makeWorkDir(t), 'none'), VOICEVOX, 'darwin'), { state: 'ready' });

  // 置き換えられず、書きかけのファイルも消せない
  t.mock.method(fs, 'rmSync', () => {
    throw h.fsError('EACCES');
  });
  writeRecord(paths, { state: 'stopped' });
  t.mock.restoreAll();
  assert.deepEqual(fs.readdirSync(paths.base).sort(), ['keeper.json', `keeper.json.${process.pid}.tmp`], '消せなかった書きかけのファイルは残る');
});

test('processInfo() は、Mac の ps で起動時刻（1 秒単位の文字）とコマンドを読む。Mac でないとき、読めないときは null', (t) => {
  const ps = fakePs(t, {
    [ENGINE_PID]: { status: 0, stdout: `${LSTART} /data/run --port 50021\n` },
    1: { status: 0, stdout: `${LSTART}\n` },
    2: { status: null, stdout: null },
  });
  assert.deepEqual(processInfo(ENGINE_PID, 'darwin'), { startedAt: LSTART, command: '/data/run --port 50021' });
  const [command, args, options] = ps.mock.calls[0].arguments;
  assert.equal(command, '/bin/ps');
  assert.deepEqual(args, ['-o', 'lstart=', '-o', 'command=', '-p', String(ENGINE_PID)]);
  assert.equal(options.env.LC_ALL, 'C', '言語の設定によらず、同じ形で読む');
  assert.equal(options.encoding, 'utf8');
  assert.equal(options.timeout, 5000);
  // [pid, 説明]
  const cases = [
    [3, 'プロセスがない（ps が 1 で終わる）'],
    [1, 'コマンドがない（起動時刻だけ）'],
    [2, 'ps を起動できない'],
  ];
  for (const [pid, label] of cases) assert.equal(processInfo(pid, 'darwin'), null, label);
  ps.mock.resetCalls();
  assert.equal(processInfo(ENGINE_PID, 'win32'), null, 'Mac でない');
  assert.equal(ps.mock.callCount(), 0, 'Mac でないときは ps を使わない');
});

test('Mac の本物の ps で、このプロセスの起動時刻とコマンドを読める（Mac でだけ確かめる）', () => {
  const info = processInfo(process.pid);
  const CHECKS = {
    darwin: () => {
      assert.match(info.startedAt, /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
      assert.ok(info.command.includes('node'), info.command);
    },
  };
  h.lookup(CHECKS, process.platform, () => assert.equal(info, null))();
});

test('isOrphanedEngine() は、記録のエンジンが、記録と同じ起動時刻とコマンドで動いているときだけ true（Mac だけ）', (t) => {
  const paths = MAC_PATHS;
  // 6666 は、動いているが ps で読めないプロセス
  fakeProcesses(t, { [ENGINE_PID]: Infinity, 6666: Infinity });
  fakePs(t, { [ENGINE_PID]: { status: 0, stdout: `${LSTART} ${paths.executable} --port 50021\n` } });
  assert.equal(isOrphanedEngine(recordOf(paths), paths, 'darwin'), true, 'コマンドが、実行ファイルに引数を続けたもの');
  // [説明, 記録, OS]
  const cases = [
    ['Mac でない', recordOf(paths), 'win32'],
    ['記録がない', null, 'darwin'],
    ['pid が数でない', recordOf(paths, { enginePid: '4321' }), 'darwin'],
    ['pid が 0', recordOf(paths, { enginePid: 0 }), 'darwin'],
    ['pid が整数でない', recordOf(paths, { enginePid: 1.5 }), 'darwin'],
    ['起動時刻がない', recordOf(paths, { engineStartedAt: null }), 'darwin'],
    ['実行ファイルがない', recordOf(paths, { executable: null }), 'darwin'],
    ['実行ファイルが、エンジンのフォルダの外', recordOf(paths, { executable: '/usr/bin/run' }), 'darwin'],
    ['プロセスが動いていない', recordOf(paths, { enginePid: 5555 }), 'darwin'],
    ['ps で読めない', recordOf(paths, { enginePid: 6666 }), 'darwin'],
    ['起動時刻が違う（pid が使い回された）', recordOf(paths, { engineStartedAt: 'Thu Dec  3 19:01:03 2026' }), 'darwin'],
    ['コマンドが違う', recordOf(paths, { executable: `${paths.base}/other` }), 'darwin'],
    ['コマンドが、実行ファイルの名前に続けた別の名前', recordOf(paths, { executable: paths.executable.slice(0, -1) }), 'darwin'],
  ];
  for (const [label, record, platform] of cases) assert.equal(isOrphanedEngine(record, paths, platform), false, label);
});

test('isOrphanedEngine() は、コマンドが実行ファイルだけのとき（引数なし）も、同じエンジンとして見る', (t) => {
  const paths = MAC_PATHS;
  fakeProcesses(t, { [ENGINE_PID]: Infinity });
  fakePs(t, { [ENGINE_PID]: { status: 0, stdout: `${LSTART} ${paths.executable}\n` } });
  assert.equal(isOrphanedEngine(recordOf(paths), paths, 'darwin'), true);
});

test('terminate() は SIGTERM を送り、終わるのを待つ。終わったら true', async (t) => {
  // 動いているかを 2 回確かめたあとで終わる
  const signalled = fakeProcesses(t, { [ENGINE_PID]: 2 });
  assert.equal(await terminate(ENGINE_PID, 5000), true);
  assert.deepEqual(signalled, [[ENGINE_PID, 'SIGTERM'], [ENGINE_PID, 0], [ENGINE_PID, 0], [ENGINE_PID, 0]]);
});

test('terminate() は、待つ上限までに終わらなければ false。シグナルを送れないときは、もういないときだけ true（権限がないときは false）', async (t) => {
  const signalled = fakeProcesses(t, { [ENGINE_PID]: Infinity });
  assert.equal(await terminate(ENGINE_PID, 250), false, '終わらない');
  assert.deepEqual(signalled[0], [ENGINE_PID, 'SIGTERM']);
  assert.ok(signalled.length >= 3, '待つ間、終わったかを確かめ続ける');
  assert.equal(await terminate(ENGINE_PID, 0), false, '待たないときも、最後に確かめる');
  assert.equal(await terminate(5555, 5000), true, 'もういない');
  t.mock.method(process, 'kill', () => {
    throw h.fsError('EPERM');
  });
  assert.equal(await terminate(ENGINE_PID, 5000), false, '権限がない（動いている）');
});

test('terminate() は、待つ上限が来たときに終わっていれば true', async (t) => {
  // 送ったあと、待たずに 1 回だけ確かめる。そのときには終わっている
  const signalled = fakeProcesses(t, { [ENGINE_PID]: 0 });
  process.kill.mock.mockImplementationOnce((pid, signal) => {
    signalled.push([pid, signal]);
    return true;
  });
  assert.equal(await terminate(ENGINE_PID, 0), true);
  assert.deepEqual(signalled, [[ENGINE_PID, 'SIGTERM'], [ENGINE_PID, 0]]);
});
