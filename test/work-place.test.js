/**
 * 触ったファイルから作業の場所を決める処理（scripts/lib/work-place.js）のテスト
 *   node --test test/*.test.js
 *
 * workPlaces() のパスはすべて偽のもの（例の値）。.git があるか（exists）と本当のパス（realPath）も偽物を渡すので、
 * Mac の形と Windows の形の両方を、どちらの OS でも確かめられる。
 * realPath() と systemPlaceEnv() だけは、この PC の本物のパス（一時フォルダとホーム）を使う（ファイルは作らない）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { workPlaces, systemPlaceEnv, realPath, namesBelow } = require('../scripts/lib/work-place');

/** パスの扱いごとの、パスを比べる形（本物の .git の探し方と同じく、Windows は大文字と小文字を区別しない） */
const COMPARE_KEY = new Map([
  [path.win32, (p) => p.toLowerCase()],
  [path.posix, (p) => p],
]);

/**
 * 偽の env。repos は git のリポジトリの一番上のフォルダ（その下に .git があることにする）。
 * realPath は、表にあるパスだけ置き換え、ほかはそのまま返す（短い名前を長い名前にそろえる、などをまねる）
 */
function fakeEnv({ pathApi, home, repos = [], ignoredDirs = [], realPaths = {} }) {
  const key = COMPARE_KEY.get(pathApi);
  const gitEntries = new Set(repos.map((repo) => key(pathApi.join(repo, '.git'))));
  return {
    pathApi,
    home,
    ignoredDirs,
    exists: (p) => gitEntries.has(key(p)),
    realPath: (p) => h.lookup(realPaths, p, p),
  };
}

const MAC_HOME = '/Users/taro';
const WIN_HOME = 'C:\\Users\\taro';
const repo = (dir) => ({ dir, inRepo: true });
const folder = (dir) => ({ dir, inRepo: false });

test('namesBelow は、中にあればそこから下の名前の並び、同じなら空の並び、中になければ null を返す', () => {
  // [説明, パスの扱い, 親, 子, 結果]
  const cases = [
    ['Mac: 中にある', path.posix, '/Users/taro', '/Users/taro/a/b', ['a', 'b']],
    ['Mac: 同じ', path.posix, '/Users/taro', '/Users/taro', []],
    ['Mac: 親のほう', path.posix, '/Users/taro', '/Users', null],
    ['Mac: 隣', path.posix, '/Users/taro', '/Users/hanako/a', null],
    ['Mac: 「..」で始まる名前のフォルダは中にある', path.posix, '/Users/taro', '/Users/taro/..notes', ['..notes']],
    ['Mac: 大文字と小文字を区別する', path.posix, '/Users/taro', '/users/taro/a', null],
    ['Windows: 中にある', path.win32, 'C:\\Users\\taro', 'C:\\Users\\taro\\a\\b', ['a', 'b']],
    ['Windows: 大文字と小文字を区別しない（名前は子の書き方のまま）', path.win32, 'C:\\Users\\taro', 'c:\\users\\TARO\\Docs', ['Docs']],
    ['Windows: 親のほう', path.win32, 'C:\\Users\\taro', 'C:\\', null],
    ['Windows: ほかのドライブ', path.win32, 'C:\\Users\\taro', 'D:\\data', null],
  ];
  for (const [label, api, parent, child, expected] of cases) {
    assert.deepEqual(namesBelow(parent, child, api), expected, label);
  }
});

test('Mac の形: リポジトリの中のファイルはリポジトリの一番上、外のファイルは入っているフォルダが場所になる', () => {
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply', '/Users/taro/_projects/app', '/Users/taro/_projects/app/vendor/lib'],
  });
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    ['リポジトリの一番上のファイル', ['/Users/taro/_projects/voice-reply/README.md'], [repo('/Users/taro/_projects/voice-reply')]],
    ['リポジトリの深い所のファイルも、一番上が場所', ['/Users/taro/_projects/voice-reply/scripts/lib/a.js'], [repo('/Users/taro/_projects/voice-reply')]],
    ['リポジトリの中のリポジトリ（サブモジュールなど）は、近いほうの一番上', ['/Users/taro/_projects/app/vendor/lib/src/x.js'], [repo('/Users/taro/_projects/app/vendor/lib')]],
    ['リポジトリの外は、入っているフォルダ', ['/Users/taro/notes/2024/memo.md'], [folder('/Users/taro/notes/2024')]],
    ['ホームの外も数える', ['/opt/tools/run.sh'], [folder('/opt/tools')]],
    ['触っていない', [], []],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(workPlaces(files, env), expected, label);
  }
});

test('Mac の形: 一時フォルダ、記憶を書く場所、ホームそのものとそれより上は数えない', () => {
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply'],
    ignoredDirs: ['/private/var/folders/xx/T', '/Users/taro/.claude/projects', '/private/tmp'],
  });
  // [説明, 触ったファイル]
  const cases = [
    ['OS の一時フォルダ', '/private/var/folders/xx/T/claude/scratchpad/a.js'],
    ['/tmp（Claude Code の作業用のフォルダなど）', '/private/tmp/claude-501/x/scratchpad/b.js'],
    ['Claude Code が記憶を書く場所', '/Users/taro/.claude/projects/p/memory/m.md'],
    ['ホームの直下（場所がホームそのもの）', '/Users/taro/.zshrc'],
    ['ホームより上', '/Users/shared.txt'],
    ['一番上', '/x.txt'],
  ];
  for (const [label, file] of cases) {
    assert.deepEqual(workPlaces([file], env), [], label);
  }
  // 数えないファイルが混ざっていても、ほかのファイルの場所は数える
  assert.deepEqual(
    workPlaces(['/private/tmp/a.txt', '/Users/taro/_projects/voice-reply/a.js', '/Users/taro/.zshrc'], env),
    [repo('/Users/taro/_projects/voice-reply')],
  );
});

test('リポジトリの一番上がホームそのもの（ホームが git のリポジトリ）なら数えない', () => {
  const env = fakeEnv({ pathApi: path.posix, home: MAC_HOME, repos: [MAC_HOME] });
  assert.deepEqual(workPlaces(['/Users/taro/notes/memo.md'], env), []);
});

test('いくつもあるときは触った順に並べ、同じ場所は 1 回にし、リポジトリの外どうしで中にあるものは上の方にまとめる', () => {
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply', '/Users/taro/.claude', '/Users/taro/notes/repo'],
  });
  const vr = '/Users/taro/_projects/voice-reply';
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    ['同じリポジトリは 1 回', [`${vr}/a.js`, `${vr}/b.js`], [repo(vr)]],
    ['触った順（あとで同じ場所に戻っても、最初の位置のまま）', [`${vr}/a.js`, '/Users/taro/.claude/CLAUDE.md', `${vr}/b.js`], [repo(vr), repo('/Users/taro/.claude')]],
    ['同じフォルダは 1 回', ['/Users/taro/notes/a.md', '/Users/taro/notes/b.md'], [folder('/Users/taro/notes')]],
    ['上を先に触ったら、あとの中の場所はまとめる', ['/Users/taro/notes/a.md', '/Users/taro/notes/2024/b.md'], [folder('/Users/taro/notes')]],
    [
      '中を先に触ったら、上の場所に置き換え、置く位置は一番早く触った位置',
      ['/Users/taro/notes/2024/a.md', `${vr}/a.js`, '/Users/taro/notes/2025/b.md', '/Users/taro/notes/c.md'],
      [folder('/Users/taro/notes'), repo(vr)],
    ],
    [
      'リポジトリの外の場所の中にあるリポジトリは、まとめない',
      ['/Users/taro/notes/a.md', '/Users/taro/notes/repo/b.md'],
      [folder('/Users/taro/notes'), repo('/Users/taro/notes/repo')],
    ],
    [
      'リポジトリのあとに、その上のリポジトリの外のフォルダを触っても、リポジトリはまとめない',
      ['/Users/taro/notes/repo/b.md', '/Users/taro/notes/a.md'],
      [repo('/Users/taro/notes/repo'), folder('/Users/taro/notes')],
    ],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(workPlaces(files, env), expected, label);
  }
});

test('Windows の形: 大文字と小文字を区別せずに比べ、ほかのドライブも数え、ドライブの一番上とホームより上は数えない', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: WIN_HOME,
    repos: ['C:\\Users\\taro\\_projects\\voice-reply'],
    ignoredDirs: ['C:\\Users\\taro\\AppData\\Local\\Temp', 'C:\\Users\\taro\\.claude\\projects'],
  });
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    [
      '書き方の違う同じリポジトリは 1 回（最初の書き方のまま）',
      ['C:\\Users\\taro\\_projects\\voice-reply\\a.js', 'c:\\users\\taro\\_PROJECTS\\voice-reply\\b.js'],
      [repo('C:\\Users\\taro\\_projects\\voice-reply')],
    ],
    ['グーグルドライブのマイドライブ', ['G:\\マイドライブ\\020_家族共有\\メモ.md'], [folder('G:\\マイドライブ\\020_家族共有')]],
    ['ほかのドライブ', ['D:\\data\\x.txt'], [folder('D:\\data')]],
    ['ほかのドライブの一番上', ['G:\\desktop.ini'], [folder('G:\\')]],
    ['一時フォルダ（大文字と小文字が違っても数えない）', ['c:\\users\\TARO\\appdata\\local\\temp\\claude\\x\\scratchpad\\a.js'], []],
    ['記憶を書く場所', ['C:\\Users\\taro\\.claude\\projects\\p\\memory\\m.md'], []],
    ['ホームの直下', ['C:\\Users\\taro\\.gitconfig'], []],
    ['ホームより上', ['C:\\Users\\shared.txt'], []],
    ['ホームのドライブの一番上', ['C:\\x.txt'], []],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(workPlaces(files, env), expected, label);
  }
});

test('数えないかどうかとリポジトリの探し方は、本当のパス（realPath の結果）で決める（Windows の短い名前の一時フォルダなど）', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: WIN_HOME,
    repos: ['C:\\Users\\taro\\_projects\\voice-reply'],
    ignoredDirs: ['C:\\Users\\taro\\AppData\\Local\\Temp'],
    realPaths: {
      'C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js': 'C:\\Users\\taro\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js',
      'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js': 'C:\\Users\\taro\\_projects\\voice-reply\\b.js',
    },
  });
  assert.deepEqual(
    workPlaces(['C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js', 'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js'], env),
    [repo('C:\\Users\\taro\\_projects\\voice-reply')],
  );
});

test('realPath は、あるところまでさかのぼって本当のパスにし、残りの名前をつなぐ。どこにもなければ、そのままのパスを返す', () => {
  const base = path.resolve(os.tmpdir(), 'voice-reply-realpath-test');
  const real = path.resolve(os.tmpdir(), 'voice-reply-realpath-real');
  /** 表にあるパスだけ本当のパスを返し、ほかは「ない」ことにする偽の realpath */
  const fakeRealpath = (table) => (p) => h.lookup(table, p, h.throws('ENOENT'))();
  const found = () => real;
  // [説明, 渡すパス, あることにするパス, 結果]
  const cases = [
    ['あるパス', base, { [base]: found }, real],
    ['ないファイル（入っているフォルダはある）', path.join(base, 'a.txt'), { [base]: found }, path.join(real, 'a.txt')],
    ['2 段ない', path.join(base, 'sub', 'a.txt'), { [base]: found }, path.join(real, 'sub', 'a.txt')],
    ['一番上までない（ないドライブなど）', path.join(base, 'a.txt'), {}, path.join(base, 'a.txt')],
    ['相対パスは、今のフォルダから絶対パスにしてから調べる', 'relative-dir', {}, path.resolve('relative-dir')],
  ];
  for (const [label, input, table, expected] of cases) {
    assert.equal(realPath(input, fakeRealpath(table)), expected, label);
  }
  // 本物の realpath（初期値）でも、一時フォルダの本当のパスになる
  assert.equal(realPath(os.tmpdir()), fs.realpathSync.native(os.tmpdir()));
});

test('systemPlaceEnv は、一時フォルダと記憶を書く場所（Mac などでは /tmp も）を数えないフォルダにし、本当のパスにそろえる。パスの扱いは OS によらず Node の path', (t) => {
  const configDir = h.makeWorkDir(t);
  // [説明, 環境変数, OS, 数えないフォルダ]
  const cases = [
    ['Mac で CLAUDE_CONFIG_DIR あり', { CLAUDE_CONFIG_DIR: configDir }, 'darwin', [os.tmpdir(), path.join(configDir, 'projects'), '/tmp']],
    ['Windows で CLAUDE_CONFIG_DIR なし（~/.claude）', {}, 'win32', [os.tmpdir(), path.join(os.homedir(), '.claude', 'projects')]],
  ];
  for (const [label, env, platform, ignored] of cases) {
    const placeEnv = systemPlaceEnv(env, platform);
    assert.equal(placeEnv.pathApi, path, `${label}: パスの扱いは、本当のパスを作る Node の path（OS を偽っても変わらない）`);
    assert.equal(placeEnv.home, realPath(os.homedir()), `${label}: ホームも本当のパス`);
    assert.deepEqual(placeEnv.ignoredDirs, ignored.map((dir) => realPath(dir)), label);
    assert.equal(placeEnv.exists, fs.existsSync, `${label}: .git は本物の fs で探す`);
    assert.equal(placeEnv.realPath, realPath, label);
  }
  // 初期値は、このプロセスの環境変数と OS
  assert.equal(systemPlaceEnv().home, realPath(os.homedir()));
});

test('この PC の本物の env では、一時フォルダのファイルは数えず、このリポジトリのファイルはリポジトリの一番上が場所になる', (t) => {
  const tempFile = path.join(h.makeWorkDir(t), 'a.txt');
  fs.writeFileSync(tempFile, '');
  const repoRoot = path.join(__dirname, '..');
  assert.deepEqual(workPlaces([tempFile], systemPlaceEnv()), [], '一時フォルダ');
  assert.deepEqual(workPlaces([path.join(repoRoot, 'README.md')], systemPlaceEnv()), [repo(realPath(repoRoot))], 'このリポジトリ');
});
