/**
 * エンジンを入れるときの OS ごとの違い（scripts/engines/platforms.js）のテスト
 *   npm test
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

test('窓の説明に出す OS ごとの言葉は、OS の名前、CPU の名前、動作環境の OS の版のあとの文、パスの区切り、手で起動するコマンドを実行する場所', () => {
  const words = (platform) => {
    const one = platformOf(platform);
    return [one.osName, one.cpuNames, one.minOsNote, one.pathSeparator, one.startPlace];
  };
  assert.deepEqual(words('darwin'), ['macOS', { arm64: 'Apple シリコン', x64: 'Intel' }, '', '/', 'ターミナルで']);
  assert.deepEqual(words('win32'), ['Windows', { x64: '64 ビット' }, '（64 ビット）', '\\', 'PowerShell で']);
});

test('fullPath は、表のデータの場所の頭を、フルパスにする。Mac の ~/ はホーム。Windows の %APPDATA%\ と %LOCALAPPDATA%\ は、環境変数 APPDATA・LOCALAPPDATA があればその値、ないとき（空のときも）だけホームの下の AppData\Roaming・AppData\Local。ほかの頭と、途中にあるものは、そのまま', () => {
  // [OS, 表の場所, ホーム, 環境変数, フルパス]。環境変数は、本物ではなく渡した値を使う
  const cases = [
    ['darwin', '~/Library/Application Support/AivisSpeech-Engine', '/Users/user', {}, '/Users/user/Library/Application Support/AivisSpeech-Engine'],
    // ホームに置き換えの記号（$&）があっても、そのまま入れる
    ['darwin', '~/a', '/Users/u$&r', {}, '/Users/u$&r/a'],
    ['darwin', '~other/a', '/Users/user', {}, '~other/a'],
    ['darwin', '/opt/~/a', '/Users/user', {}, '/opt/~/a'],
    // Mac は、環境変数を使わない
    ['darwin', '~/a', '/Users/user', { HOME: '/Users/other', APPDATA: 'D:\\Roaming' }, '/Users/user/a'],
    // Windows で、環境変数がないとき
    ['win32', '%APPDATA%\\AivisSpeech-Engine', 'C:\\Users\\user', {}, 'C:\\Users\\user\\AppData\\Roaming\\AivisSpeech-Engine'],
    ['win32', '%LOCALAPPDATA%\\voicevox-engine\\voicevox-engine', 'C:\\Users\\user', {}, 'C:\\Users\\user\\AppData\\Local\\voicevox-engine\\voicevox-engine'],
    ['win32', '%LOCALAPPDATA%\\a', 'C:\\Users\\u$&r', {}, 'C:\\Users\\u$&r\\AppData\\Local\\a'],
    // Windows で、環境変数があるとき（その値に置き換えの記号があっても、そのまま入れる）
    ['win32', '%APPDATA%\\AivisSpeech-Engine', 'C:\\Users\\user', { APPDATA: 'D:\\Profiles\\user\\Roaming' }, 'D:\\Profiles\\user\\Roaming\\AivisSpeech-Engine'],
    ['win32', '%LOCALAPPDATA%\\voicevox-engine\\voicevox-engine', 'C:\\Users\\user', { LOCALAPPDATA: 'D:\\Local' }, 'D:\\Local\\voicevox-engine\\voicevox-engine'],
    ['win32', '%APPDATA%\\a', 'C:\\Users\\user', { APPDATA: 'D:\\a$&b' }, 'D:\\a$&b\\a'],
    // 頭の環境変数のほうだけを使う（ほかの環境変数があっても、頭のものがなければホームの下）
    ['win32', '%LOCALAPPDATA%\\a', 'C:\\Users\\user', { APPDATA: 'D:\\Roaming' }, 'C:\\Users\\user\\AppData\\Local\\a'],
    ['win32', '%APPDATA%\\a', 'C:\\Users\\user', { LOCALAPPDATA: 'D:\\Local' }, 'C:\\Users\\user\\AppData\\Roaming\\a'],
    // 空の環境変数は、ないものとして扱う
    ['win32', '%APPDATA%\\a', 'C:\\Users\\user', { APPDATA: '' }, 'C:\\Users\\user\\AppData\\Roaming\\a'],
    ['win32', '%PROGRAMDATA%\\a', 'C:\\Users\\user', { PROGRAMDATA: 'D:\\ProgramData' }, '%PROGRAMDATA%\\a'],
    ['win32', 'D:\\%APPDATA%\\a', 'C:\\Users\\user', { APPDATA: 'D:\\Roaming' }, 'D:\\%APPDATA%\\a'],
  ];
  for (const [platform, dir, home, env, expected] of cases) {
    assert.equal(platformOf(platform).fullPath(dir, home, env), expected, `${platform}: ${dir} ${JSON.stringify(env)}`);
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
