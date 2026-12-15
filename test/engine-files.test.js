/**
 * データフォルダの中のエンジンのファイル（scripts/engines/engine-files.js）のテスト: 置き場所、setup の状態、入れている途中の印、
 * 入れ替え（engines/replacer.js）の間に起動する版と、入れ替えている途中の印
 *   npm test
 *
 * ほかのプロセスが動いているか（process.kill(pid, 0)）は、process.kill を偽物にして決める（どの OS でも同じに確かめるため）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { ENGINES } = require('../scripts/engines/catalog');
const files = require('../scripts/engines/engine-files');

const [AIVISSPEECH] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const OLD = h.olderVersion(AIVISSPEECH.version);
const OLDER = h.olderVersion(AIVISSPEECH.version, 2);

/** process.kill(pid, 0) の結果を、pid ごとの表で決める（表の値が null なら動いている、それ以外はその code で失敗する） */
function fakeKill(t, table) {
  const answers = { null: () => true };
  return t.mock.method(process, 'kill', (pid) => {
    const code = h.lookup(table, pid, null);
    return h.lookup(answers, String(code), () => {
      throw h.fsError(code);
    })();
  });
}

test('enginePaths は、データフォルダの engines/（名前）の下の置き場所を返す。実行ファイルは OS ごとに違い、OS を渡さなければ動いている OS のもの', () => {
  const base = path.join('/data', 'engines', 'aivisspeech');
  const install = path.join(base, AIVISSPEECH.version);
  assert.deepEqual(files.enginePaths('/data', AIVISSPEECH, 'darwin'), {
    base,
    install,
    partial: `${install}.partial`,
    archive: `${install}.download`,
    executable: path.join(install, 'run'),
    state: path.join(base, 'state.json'),
    lock: path.join(base, 'install.lock'),
    log: path.join(base, 'engine.log'),
    keeperRecord: path.join(base, 'keeper.json'),
    keeperLock: path.join(base, 'keeper.lock'),
    keeperSocket: path.join(base, 'keeper.sock'),
    replaceState: path.join(base, 'replace.json'),
    replaceLock: path.join(base, 'replace.lock'),
  });
  assert.equal(files.enginePaths('/data', AIVISSPEECH, 'win32').executable, path.join(install, 'run.exe'));
  assert.deepEqual(files.enginePaths('/data', AIVISSPEECH), files.enginePaths('/data', AIVISSPEECH, process.platform));
});

test('pathsForVersion は、版ごとの置き場所（エンジンのフォルダ、途中のファイル、実行ファイル）だけを、渡したエンジンの版に変える。実行ファイルの名前は、渡した置き場所のもの', () => {
  const paths = files.enginePaths('/data', AIVISSPEECH, 'darwin');
  const old = path.join(paths.base, OLD);
  assert.deepEqual(files.pathsForVersion(paths, { ...AIVISSPEECH, version: OLD }), {
    ...paths,
    install: old,
    partial: `${old}.partial`,
    archive: `${old}.download`,
    executable: path.join(old, 'run'),
  });
  const winPaths = files.enginePaths('/data', AIVISSPEECH, 'win32');
  assert.equal(files.pathsForVersion(winPaths, { ...AIVISSPEECH, version: OLD }).executable, path.join(old, 'run.exe'), '動いている OS によらない');
});

test('replacePaths は、状態の書き先（state）だけを replace.json に変える（入れ替えで、install() に渡す置き場所）', () => {
  const paths = files.enginePaths('/data', AIVISSPEECH, 'darwin');
  assert.deepEqual(files.replacePaths(paths), { ...paths, state: paths.replaceState });
});

test('runnableEngine は、表の版が入っていればそれを、入っていなければ、state.json が確かめ終えたことを示す古い版を返し、どちらもなければ null', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  const old = { ...AIVISSPEECH, version: OLD };
  const oldPaths = files.pathsForVersion(paths, old);
  assert.equal(files.runnableEngine(AIVISSPEECH, paths), null, '何も入っていない');
  fs.mkdirSync(oldPaths.install, { recursive: true });
  fs.writeFileSync(oldPaths.executable, '');
  files.writeState(paths, { status: 'done', version: OLD, installDir: oldPaths.install });
  assert.deepEqual(files.runnableEngine(AIVISSPEECH, paths), { engine: old, paths: oldPaths }, '古い版（Mac の置き場所なら、動いている OS によらず Mac の実行ファイル）');
  // [説明, state.json の中身]
  const cases = [
    ['確かめ終えていない', { status: 'installing', version: OLD, installDir: oldPaths.install }],
    ['版が文字列でない', { status: 'done', version: 120, installDir: oldPaths.install }],
    ['版がフォルダの名前に使えない（ほかのフォルダを指す）', { status: 'done', version: `../${OLD}`, installDir: oldPaths.install }],
    ['書いてある場所が、その版のフォルダでない', { status: 'done', version: OLD, installDir: paths.install }],
    ['その版の実行ファイルがない', { status: 'done', version: OLDER, installDir: path.join(paths.base, OLDER) }],
  ];
  for (const [label, state] of cases) {
    files.writeState(paths, state);
    assert.equal(files.runnableEngine(AIVISSPEECH, paths), null, label);
  }
  fs.rmSync(paths.state);
  assert.equal(files.runnableEngine(AIVISSPEECH, paths), null, 'state.json がない');
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.executable, '');
  files.writeState(paths, { status: 'done', version: AIVISSPEECH.version, installDir: paths.install });
  assert.deepEqual(files.runnableEngine(AIVISSPEECH, paths), { engine: AIVISSPEECH, paths }, '表の版');
});

test('isReplacing は、入れ替えている途中の印（replace.lock）があり、その pid のプロセスが動いているときだけ true を返す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fakeKill(t, { 111: null, 222: 'ESRCH' });
  assert.equal(files.isReplacing(paths), false, '印がない');
  fs.mkdirSync(paths.base, { recursive: true });
  // [印の中身, 入れ替えている途中か]
  const cases = [
    ['111', true],
    ['222', false],
    ['not a pid', false],
  ];
  for (const [pid, replacing] of cases) {
    fs.writeFileSync(paths.replaceLock, pid);
    assert.equal(files.isReplacing(paths), replacing, pid);
  }
});

test('isInstalled は、実行ファイルがあり、state.json が、表の版をその場所に入れて確かめ終えたことを示すときだけ true を返す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  assert.equal(files.isInstalled(paths, AIVISSPEECH), false, 'エンジンのフォルダも state.json もない');
  fs.mkdirSync(paths.install, { recursive: true });
  const done = { status: 'done', version: AIVISSPEECH.version, installDir: paths.install };
  const placeState = (state) => ({ true: () => fs.rmSync(paths.state, { force: true }), false: () => files.writeState(paths, state) });
  const placeExecutable = { true: () => fs.writeFileSync(paths.executable, ''), false: () => fs.rmSync(paths.executable, { force: true }) };
  // [説明, state.json の中身（null なら置かない）, 実行ファイルがあるか, 入っているか]
  const cases = [
    ['state.json がない（名前を変えたあと、状態を書く前に止まった）', null, true, false],
    ['確かめている途中で止まった（PC が落ちたなど）', { ...done, status: 'installing', step: 'start' }, true, false],
    ['入れられず、エンジンのフォルダを消せずに残った', { ...done, status: 'failed' }, true, false],
    ['ほかの版を入れた', { ...done, version: OLD }, true, false],
    ['ほかの場所に入れた（データフォルダの場所が変わったなど）', { ...done, installDir: path.join('/elsewhere', AIVISSPEECH.version) }, true, false],
    ['確かめ終えたが、実行ファイルがない', done, false, false],
    ['確かめ終えて、実行ファイルがある', done, true, true],
  ];
  for (const [label, state, hasExecutable, expected] of cases) {
    placeState(state)[String(state === null)]();
    placeExecutable[String(hasExecutable)]();
    assert.equal(files.isInstalled(paths, AIVISSPEECH), expected, label);
  }
});

test('readState は state.json を読み、ないとき、JSON として読めないとき、オブジェクトでないときは null を返す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  assert.equal(files.readState(paths), null, 'ない');
  fs.mkdirSync(paths.base, { recursive: true });
  // [説明, 中身, 読んだ結果]
  const cases = [
    ['JSON として読めない', '{', null],
    ['null', 'null', null],
    ['数', '1', null],
    ['オブジェクト', '{"status":"done","voices":2}', { status: 'done', voices: 2 }],
  ];
  for (const [label, text, expected] of cases) {
    fs.writeFileSync(paths.state, text);
    assert.deepEqual(files.readState(paths), expected, label);
  }
});

test('writeState は、フォルダを作って state.json に書き、書きかけのファイルを残さない。書けないときは例外を投げる', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  files.writeState(paths, { status: 'installing', step: 'download' });
  assert.deepEqual(files.readState(paths), { status: 'installing', step: 'download' });
  assert.equal(fs.readFileSync(paths.state, 'utf8'), '{\n  "status": "installing",\n  "step": "download"\n}\n');
  assert.deepEqual(fs.readdirSync(paths.base), ['state.json']);
  fs.rmSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.base, '');
  // フォルダの場所にファイルがあるときの失敗の code は、OS で違うことがある
  assert.throws(() => files.writeState(paths, {}), { code: /^(EEXIST|ENOTDIR)$/ });
});

test('writeState は、書けなかったときは、書きかけのファイルを消してから例外を投げ、前の状態を残す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  files.writeState(paths, { status: 'installing', step: 'download' });
  const temp = `${paths.state}.${process.pid}.tmp`;
  /** 書きかけのファイルを作ってから、空きがなくなったことにする */
  const writeHalf = (real, [file, data]) => {
    real(file, data.slice(0, 5));
    throw h.fsError('ENOSPC');
  };
  // [説明, 失敗させる fs の関数, 動き, 投げる例外の code]
  const cases = [
    ['名前を変えられない（書き終えた書きかけのファイルがある）', 'renameSync', h.throws('EACCES'), 'EACCES'],
    ['書いている途中で空きがなくなった', 'writeFileSync', writeHalf, 'ENOSPC'],
  ];
  for (const [label, method, behavior, code] of cases) {
    const restore = h.hookFs(method, { [temp]: { other: behavior } });
    try {
      assert.throws(() => files.writeState(paths, { status: 'done' }), { code }, label);
    } finally {
      restore();
    }
    assert.deepEqual(fs.readdirSync(paths.base), ['state.json'], `${label}: 書きかけのファイルを残さない`);
    assert.deepEqual(files.readState(paths), { status: 'installing', step: 'download' }, `${label}: 前の状態を残す`);
  }
});

test('isInstalling は、入れている途中の印があり、その pid のプロセスが動いているときだけ true を返す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  assert.equal(files.isInstalling(paths), false, '印がない');
  fs.mkdirSync(paths.base, { recursive: true });
  fakeKill(t, { 4242: 'ESRCH', 4343: 'EPERM' });
  // [説明, 印の中身, 入れている途中か]
  const cases = [
    ['動いている pid', `${process.pid}`, true],
    ['動いている pid（前後の空白と改行は除く）', ` ${process.pid}\n`, true],
    ['動いていない pid', '4242', false],
    ['動いているが、シグナルを送る権限がない pid', '4343', true],
    ['pid として読めない', 'abc', false],
    ['0', '0', false],
    ['負の数', '-5', false],
    ['小数', '1.5', false],
    ['空', '', false],
  ];
  for (const [label, text, expected] of cases) {
    fs.writeFileSync(paths.lock, text);
    assert.equal(files.isInstalling(paths), expected, label);
  }
});

test('acquireLock は、印がなければこのプロセスの pid で作って true を返し、作業用のファイルを残さない', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  assert.equal(files.acquireLock(paths), true);
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`);
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock']);
});

test('acquireLock は、動いている処理の印があれば false を返して印を変えず、止まった処理の印なら作り直して true を返す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  fakeKill(t, { 4242: 'ESRCH' });
  fs.writeFileSync(paths.lock, '4141');
  assert.equal(files.acquireLock(paths), false, 'pid 4141 は動いている');
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), '4141');
  fs.writeFileSync(paths.lock, '4242');
  assert.equal(files.acquireLock(paths), true, 'pid 4242 は止まっている');
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`);
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock']);
});

test('acquireLock は、残った印を回収する間に、ほかのプロセスが割り込んでも、印を取るのは 1 つのプロセスだけにする', (t) => {
  fakeKill(t, { 4242: 'ESRCH' });
  /** 印の場所に、pid を書いたファイルを置く（ほかのプロセスが印を作ったことにする） */
  const plantLock = (file, pid) => fs.writeFileSync(file, String(pid));
  // [説明, 残った印（pid 4242）を移すときに起こすこと, acquireLock の結果, そのあとの印の pid]
  // pid 4141 と 4343 は、動いているほかのプロセス
  const cases = [
    [
      '移す前に、ほかのプロセスが先に回収し、まだ印を作っていない（印を作るのを 1 回だけ試して、取れる）',
      (_real, [from]) => {
        fs.rmSync(from);
        throw h.fsError('ENOENT');
      },
      true,
      process.pid,
    ],
    [
      '移す前に、ほかのプロセスが先に回収して、印を作っていた（取らない）',
      // 残った印がなくなり、ほかのプロセスの印ができている
      (_real, [from]) => {
        plantLock(from, 4141);
        throw h.fsError('ENOENT');
      },
      false,
      4141,
    ],
    [
      '確かめたあとに、ほかのプロセスが回収して作った印を、移してしまった（元に戻して、取らない）',
      (real, args) => {
        plantLock(args[0], 4141);
        return real(...args);
      },
      false,
      4141,
    ],
  ];
  for (const [label, onRename, expected, owner] of cases) {
    const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
    fs.mkdirSync(paths.base, { recursive: true });
    plantLock(paths.lock, 4242);
    const restore = h.hookFs('renameSync', { [paths.lock]: { 1: onRename } });
    try {
      assert.equal(files.acquireLock(paths), expected, label);
    } finally {
      restore();
    }
    assert.equal(fs.readFileSync(paths.lock, 'utf8'), String(owner), `${label}: 印の pid`);
    assert.deepEqual(fs.readdirSync(paths.base), ['install.lock'], `${label}: 作業用のファイルを残さない`);
  }
});

test('acquireLock は、移してしまった印を戻せないとき（その間に、さらにほかのプロセスが印を作った）も、印を取らない', (t) => {
  fakeKill(t, { 4242: 'ESRCH' });
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.lock, '4242');
  // pid 4141 のプロセスが回収して作った印を移し、その間に pid 4343 のプロセスが印を作った
  const anotherTookOver = (real, args) => {
    fs.writeFileSync(args[0], '4141');
    real(...args);
    fs.writeFileSync(args[0], '4343');
  };
  const restore = h.hookFs('renameSync', { [paths.lock]: { 1: anotherTookOver } });
  try {
    assert.equal(files.acquireLock(paths), false);
  } finally {
    restore();
  }
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), '4343');
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock']);
});

test('acquireLock は、回収の途中で止まった処理が .stale のファイルを残していても、印を回収して作れる', (t) => {
  fakeKill(t, { 4242: 'ESRCH', 9999: 'ESRCH' });
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  // 止まった処理が残したもの（ほかの pid のものと、このプロセスと同じ pid だった処理のもの）
  const otherStale = `${paths.lock}.9999.stale`;
  fs.writeFileSync(otherStale, '4242');
  fs.writeFileSync(`${paths.lock}.${process.pid}.stale`, '4242');
  // 移したあと、消す前に止まった（印の場所には何もない）
  assert.equal(files.acquireLock(paths), true, '印の場所に何もない');
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`);
  // 残った印もあるとき
  fs.writeFileSync(paths.lock, '4242');
  fs.writeFileSync(`${paths.lock}.${process.pid}.stale`, '4242');
  assert.equal(files.acquireLock(paths), true, '残った印も回収する');
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`);
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock'], '動いていないプロセスの .stale は、印を取ったあとに片付ける');
});

/** .stale を片付けるテストのデータフォルダ（9999 と 8888 は動いていない pid、7777 は動いている pid） */
function plantStales(t) {
  fakeKill(t, { 9999: 'ESRCH', 8888: 'ESRCH' });
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  const names = ['install.lock.9999.stale', 'install.lock.8888.stale', 'install.lock.7777.stale', 'install.lock.x.stale', 'state.json'];
  names.forEach((name) => fs.writeFileSync(path.join(paths.base, name), '4242'));
  return paths;
}

test('acquireLock は、印を取れたら、pid のプロセスが動いていない .stale だけを片付ける（動いているプロセスの .stale は、回収の途中なので残す）', (t) => {
  const paths = plantStales(t);
  // ほかのプロセス（7777）が入れている途中で、印を取れないときは、何も片付けない
  fs.writeFileSync(paths.lock, '7777');
  assert.equal(files.acquireLock(paths), false);
  assert.deepEqual(fs.readdirSync(paths.base).sort(), [
    'install.lock',
    'install.lock.7777.stale',
    'install.lock.8888.stale',
    'install.lock.9999.stale',
    'install.lock.x.stale',
    'state.json',
  ]);

  fs.rmSync(paths.lock);
  assert.equal(files.acquireLock(paths), true);
  assert.deepEqual(fs.readdirSync(paths.base).sort(), ['install.lock', 'install.lock.7777.stale', 'install.lock.x.stale', 'state.json']);
});

test('acquireLock は、.stale を片付けられなくても、印を取れたとして続ける', (t) => {
  // [説明, 失敗させる fs の関数, 失敗させるパス（データフォルダの中の名前。空ならデータフォルダ）, 残るもの]
  const cases = [
    ['一覧を読めない', 'readdirSync', '', ['install.lock.8888.stale', 'install.lock.9999.stale']],
    ['1 つを消せない（残りは片付ける）', 'rmSync', 'install.lock.9999.stale', ['install.lock.9999.stale']],
  ];
  for (const [label, method, name, stales] of cases) {
    const paths = plantStales(t);
    const restore = h.hookFs(method, { [path.join(paths.base, name)]: { other: h.throws('EBUSY') } });
    let acquired;
    try {
      acquired = files.acquireLock(paths);
    } finally {
      restore();
    }
    assert.equal(acquired, true, label);
    assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`, label);
    assert.deepEqual(
      fs.readdirSync(paths.base).sort(),
      ['install.lock', 'install.lock.7777.stale', ...stales, 'install.lock.x.stale', 'state.json'].sort(),
      label,
    );
  }
});

test('acquireLock は、残った印を移せないとき（ENOENT のほか）は、例外を投げ、作業用のファイルを残さない', (t) => {
  fakeKill(t, { 4242: 'ESRCH' });
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.lock, '4242');
  const restore = h.hookFs('renameSync', { [paths.lock]: { 1: h.throws('EPERM') } });
  try {
    assert.throws(() => files.acquireLock(paths), { code: 'EPERM' });
  } finally {
    restore();
  }
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock']);
});

test('acquireLock は、印を作れないとき（ハードリンクを作れないディスクなど）は例外を投げ、作業用のファイルを残さない', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  t.mock.method(fs, 'linkSync', () => {
    throw h.fsError('EPERM');
  });
  assert.throws(() => files.acquireLock(paths), { code: 'EPERM' });
  assert.deepEqual(fs.readdirSync(paths.base), []);
});

test('acquireLockFile は、作業用のファイル（.tmp）を消せなくても例外を投げず、印を取れたかをそのまま返す（どの印でも同じ）。残った .tmp は、次に印を取る邪魔をしない', (t) => {
  fakeKill(t, { 4242: 'ESRCH' });
  // [説明, 前からある印の pid（null なら、ない）, 印を取れるか]
  const cases = [
    ['印がない', null, true],
    ['止まった処理の印が残っている', '4242', true],
    ['動いている処理の印がある', '4141', false],
  ];
  for (const name of ['lock', 'keeperLock', 'replaceLock']) {
    for (const [label, owner, expected] of cases) {
      const at = `${name}: ${label}`;
      const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
      const lockFile = paths[name];
      const temp = `${lockFile}.${process.pid}.tmp`;
      fs.mkdirSync(paths.base, { recursive: true });
      h.lookup({ null: () => {} }, String(owner), () => fs.writeFileSync(lockFile, owner))();
      const restore = h.hookFs('rmSync', { [temp]: { other: h.throws('EBUSY') } });
      let acquired;
      try {
        acquired = files.acquireLockFile(lockFile);
      } finally {
        restore();
      }
      assert.equal(acquired, expected, at);
      assert.equal(fs.readFileSync(lockFile, 'utf8'), h.lookup({ true: `${process.pid}` }, String(expected), owner), at);
      assert.equal(fs.existsSync(temp), true, `${at}: .tmp が残る`);
      files.releaseLockFile(lockFile);
      assert.equal(fs.existsSync(lockFile), !expected, `${at}: 取った印は消せる。ほかの処理の印は消さない`);

      // 印が空けば、.tmp が残っていても、次に取れる
      fs.rmSync(lockFile, { force: true });
      assert.equal(files.acquireLockFile(lockFile), true, `${at}: 次に印を取る`);
      assert.deepEqual(fs.readdirSync(paths.base), [path.basename(lockFile)], `${at}: .tmp も片付く`);
    }
  }
});

test('acquireLockFile は、印を作れず、作業用のファイルも消せないときは、印を作れなかった理由の例外を投げる', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  t.mock.method(fs, 'linkSync', () => {
    throw h.fsError('EPERM');
  });
  const restore = h.hookFs('rmSync', { [`${paths.lock}.${process.pid}.tmp`]: { other: h.throws('EBUSY') } });
  try {
    assert.throws(() => files.acquireLockFile(paths.lock), { code: 'EPERM' });
  } finally {
    restore();
  }
});

test('releaseLock は、このプロセスの印だけを消す', (t) => {
  const paths = files.enginePaths(h.makeWorkDir(t), AIVISSPEECH, 'darwin');
  files.releaseLock(paths);
  assert.equal(fs.existsSync(paths.base), false, '印がなければ何もしない');
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.lock, '4141');
  files.releaseLock(paths);
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), '4141', 'ほかのプロセスの印は消さない');
  fs.writeFileSync(paths.lock, `${process.pid}`);
  files.releaseLock(paths);
  assert.equal(fs.existsSync(paths.lock), false);
});

/** 入れている途中の状態と、入れ終えた状態（初期の声を書き足す前と後） */
const INSTALLING_STATE = { status: 'installing', step: 'download', downloaded: 1, total: 2 };
const DONE_STATE = { status: 'done', step: null };
const DONE_WITH_VOICE = { status: 'done', step: null, voice: { styleId: 1 } };
/** readStateWithLock が状態を読む回数と、印を確かめる回数の、合わせた上限（読むのは 4 回、確かめるのは 3 回） */
const RACE_CALLS = 7;

/**
 * 入れる処理が、状態のファイルと印を書き換えながら動いている様子。events[i] を、読む側の positions[i] 回目の呼び出し（状態を読むか、
 * 印を確かめる。0 から数える）の直前に起こす。RACE_CALLS 回目の直前は、読み終えたあと（起きない）
 */
function racingFiles(initial, events, positions) {
  const files = { ...initial, calls: 0 };
  const at = Array.from({ length: RACE_CALLS + 1 }, () => []);
  events.forEach((event, i) => at[positions[i]].push(event));
  const tick = () => {
    at[files.calls].forEach((event) => event(files));
    files.calls += 1;
  };
  return {
    read: () => {
      tick();
      return files.state;
    },
    isLocked: () => {
      tick();
      return files.locked;
    },
  };
}

/** count 個の出来事を起こす時点の、すべての並び（前の出来事より前にはならない。0〜RACE_CALLS） */
const allPositions = (count) =>
  Array.from({ length: count }).reduce(
    (schedules) =>
      schedules.flatMap((schedule) => Array.from({ length: RACE_CALLS + 1 - Math.max(0, ...schedule) }, (_, i) => [...schedule, Math.max(0, ...schedule) + i])),
    [[]],
  );

test('readStateWithLock は、入れる処理が始まる瞬間と終わる瞬間のどこで読んでも、動いているのに印がなくて状態が installing の組（setup.js の stopped）を返さない', () => {
  // [説明, 読み始めのファイル, 入れる処理が起こす出来事（setup-worker.js と installer.js、initial-voice.js の順）, 起こす時点の並びの数]
  const cases = [
    [
      '始まる瞬間（印を取ってから、state.json を installing にする）',
      { state: null, locked: false },
      [(files) => (files.locked = true), (files) => (files.state = INSTALLING_STATE)],
      36,
    ],
    [
      '終わる瞬間（state.json を done にし、初期の声を書き足してから、印を消す）',
      { state: INSTALLING_STATE, locked: true },
      [(files) => (files.state = DONE_STATE), (files) => (files.state = DONE_WITH_VOICE), (files) => (files.locked = false)],
      120,
    ],
  ];
  for (const [label, initial, events, count] of cases) {
    const schedules = allPositions(events.length);
    assert.equal(schedules.length, count, `${label}: 出来事を起こす時点（読む前、7 回の呼び出しの間、読み終えたあと）の並びを、すべて試す`);
    for (const positions of schedules) {
      const { read, isLocked } = racingFiles(initial, events, positions);
      const result = files.readStateWithLock(read, isLocked);
      assert.equal(result.state === INSTALLING_STATE && !result.locked, false, `${label}: ${positions}`);
    }
  }
});

test('readStateWithLock は、状態を読む → 印を確かめる → 状態をもう一度読み、2 回の中身が同じなら（同じものでなくても）、その組を返す', () => {
  const calls = [];
  const result = files.readStateWithLock(
    () => {
      calls.push('read');
      return { ...DONE_STATE };
    },
    () => {
      calls.push('lock');
      return false;
    },
  );
  assert.deepEqual(calls, ['read', 'lock', 'read']);
  assert.deepEqual(result, { state: DONE_STATE, locked: false });
});

test('readStateWithLock は、読むたびに状態が変わるときは、印を 3 回確かめたところでやめ、最後に読んだ組を返す（終わりのない繰り返しにしない）', () => {
  const calls = [];
  const locks = [true, true, false];
  const result = files.readStateWithLock(
    () => {
      calls.push('read');
      return { n: calls.length };
    },
    () => {
      calls.push('lock');
      return locks.shift();
    },
  );
  assert.deepEqual(calls, ['read', 'lock', 'read', 'lock', 'read', 'lock', 'read']);
  assert.deepEqual(result, { state: { n: 7 }, locked: false });
});
