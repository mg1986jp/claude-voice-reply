/**
 * エンジンを入れるときの OS ごとの違い（scripts/engines/platforms.js）のテスト
 *   node --test test/*.test.js
 *
 * tar --version は child_process.spawnSync を偽物にして確かめる（どの OS でも、Mac と Windows の tar の出力を確かめるため）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { platformOf, osRelease, freeSpace, canExtract7z } = require('../scripts/engines/platforms');
const { WIN_TAR } = require('../scripts/lib/windows');

test('platformOf は、Mac と Windows の違いを返し、ほかの OS では null を返す。引数がなければ、動いている OS の違いを返す', () => {
  const mac = platformOf('darwin');
  const windows = platformOf('win32');
  assert.deepEqual([mac.name, mac.tar, mac.maxPath, mac.startWhere], ['Mac', '/usr/bin/tar', null, 'ターミナルで打つ']);
  assert.deepEqual([windows.name, windows.tar, windows.maxPath, windows.startWhere], ['Windows', WIN_TAR, 259, 'PowerShell で打つ']);
  assert.equal(platformOf('linux'), null);
  assert.equal(platformOf(), platformOf(process.platform));
});

test('startCommand は、そのまま写して打てるコマンドにする（パスを単一引用符で囲み、中の単一引用符は、シェルごとの書き方にする）', () => {
  // [OS, 実行ファイル, 引数, コマンド]
  const cases = [
    ['darwin', '/Users/a/run', ['--port', '10101'], "'/Users/a/run' --port 10101"],
    ['darwin', "/Users/a b/it's/run", ['--port', '10101', '--disable_sentry'], "'/Users/a b/it'\\''s/run' --port 10101 --disable_sentry"],
    ['win32', 'C:\\Users\\a\\run.exe', ['--port', '50021'], "& 'C:\\Users\\a\\run.exe' --port 50021"],
    ['win32', "C:\\Users\\a b\\it's\\run.exe", ['--port', '50021'], "& 'C:\\Users\\a b\\it''s\\run.exe' --port 50021"],
  ];
  for (const [platform, executable, args, expected] of cases) {
    assert.equal(platformOf(platform).startCommand(executable, args), expected, `${platform}: ${executable}`);
  }
});

test('osRelease は、os.release() の頭の数を返す（Mac は Darwin の版、Windows は 10）', (t) => {
  const release = t.mock.method(os, 'release', () => '24.6.0');
  assert.equal(osRelease(), 24);
  release.mock.mockImplementation(() => '10.0.26100');
  assert.equal(osRelease(), 10);
});

test('freeSpace は、そのフォルダのあるディスクの空きをバイトで返し、調べられないときは null を返す', (t) => {
  const workDir = h.makeWorkDir(t);
  const real = freeSpace(workDir);
  assert.ok(Number.isSafeInteger(real), `本物の空き: ${real}`);
  assert.ok(real > 0, `本物の空き: ${real}`);
  assert.equal(freeSpace(path.join(workDir, 'missing')), null, 'ないフォルダ');
  const statfs = t.mock.method(fs, 'statfsSync', () => ({ bavail: 5, bsize: 4096 }));
  assert.equal(freeSpace(workDir), 20480, '使える空きのブロック数 × ブロックの大きさ');
  assert.deepEqual(statfs.mock.calls[0].arguments, [workDir]);
});

test('canExtract7z は、tar --version が終了コード 0 で、bsdtar と liblzma が出たときだけ true を返す', (t) => {
  // [説明, 終了コード, 出力, 展開できるか]
  const cases = [
    ['Mac の tar', 0, 'bsdtar 3.5.3 - libarchive 3.7.4 zlib/1.2.12 liblzma/5.4.3 bz2lib/1.0.8 \n', true],
    ['liblzma がない bsdtar', 0, 'bsdtar 3.7.2 - libarchive 3.7.2 zlib/1.2.13.1-motley bz2lib/1.0.8 libzstd/1.5.5\n', false],
    ['GNU tar', 0, 'tar (GNU tar) 1.34\n', false],
    ['終了コードが 0 でない', 2, 'bsdtar 3.5.3 - libarchive 3.7.4 liblzma/5.4.3\n', false],
    ['起動できなかった（出力がない）', null, null, false],
  ];
  for (const [label, status, stdout, expected] of cases) {
    const spawnSync = t.mock.method(childProcess, 'spawnSync', () => ({ status, stdout }));
    assert.equal(canExtract7z('/fake/tar'), expected, label);
    assert.deepEqual(spawnSync.mock.calls[0].arguments, ['/fake/tar', ['--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true }], label);
    spawnSync.mock.restore();
  }
});
