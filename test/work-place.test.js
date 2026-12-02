/**
 * 触ったファイルから作業の場所を決める処理（scripts/lib/work-place.js）のテスト
 *   node --test test/*.test.js
 *
 * workPlaces() のパスはすべて偽のもの（例の値）。.git があるか（exists）と本当のパス（realPath）も偽物を渡すので、
 * Mac の形と Windows の形の両方を、どちらの OS でも確かめられる。シンボリックリンク（Mac のグーグルドライブのショートカットなど）は、
 * 本当のパスの表で、リンクを通ったパスを先のパスに置き換えてまねる。
 * realPath() と systemPlaceEnv() だけは、この PC の本物のパス（一時フォルダとホーム）を使う（ファイルは作らない）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { workPlaces, systemPlaceEnv, realPath, givenPath, namesBelow } = require('../scripts/lib/work-place');
const { readPlace } = require('../scripts/lib/place-reading');

/** パスの扱いごとの、パスを比べる形（本物の .git の探し方と同じく、Windows は大文字と小文字を区別しない） */
const COMPARE_KEY = new Map([
  [path.win32, (p) => p.toLowerCase()],
  [path.posix, (p) => p],
]);

/**
 * パスの扱いごとの、場所を決めるパス（本物の systemPlaceEnv() と同じく、Mac の形は渡されたパスを絶対パスにして NFC にそろえたもの、
 * Windows の形は本当のパス）。引数は、偽の env の realPath
 */
const PLACE_PATH = new Map([
  [path.posix, () => givenPath],
  [path.win32, (fakeRealPath) => fakeRealPath],
]);

/**
 * 偽の env。repos は git のリポジトリの一番上のフォルダ（その下に .git があることにする）。
 * realPath は、表にあるパスだけ置き換え、ほかはそのまま返す（短い名前を長い名前にそろえる、シンボリックリンクをたどる、などをまねる）。
 * home は OS が返すホーム（os.homedir() にあたる）で、本物の systemPlaceEnv() と同じく、本当のパスのホーム（env.home）、
 * OS が返すホームを場所を決めるパスの形にしたもの（env.homePlacePath）、本当のパスのホームを場所を決めるパスの形にしたもの
 * （env.realHomePlacePath）の 3 つにする
 */
function fakeEnv({ pathApi, home, repos = [], ignoredDirs = [], realPaths = {} }) {
  const key = COMPARE_KEY.get(pathApi);
  const gitEntries = new Set(repos.map((repo) => key(pathApi.join(repo, '.git'))));
  const fakeRealPath = (p) => h.lookup(realPaths, p, p);
  const placePath = PLACE_PATH.get(pathApi)(fakeRealPath);
  const realHome = fakeRealPath(home);
  return {
    pathApi,
    home: realHome,
    homePlacePath: placePath(home),
    realHomePlacePath: placePath(realHome),
    ignoredDirs,
    exists: (p) => gitEntries.has(key(p)),
    realPath: fakeRealPath,
    placePath,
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

test('Windows の形: 数えないかどうかも、場所とリポジトリの探し方も、本当のパス（realPath の結果）で決める（短い名前の一時フォルダなど）', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: WIN_HOME,
    repos: ['C:\\Users\\taro\\_projects\\voice-reply'],
    ignoredDirs: ['C:\\Users\\taro\\AppData\\Local\\Temp'],
    realPaths: {
      'C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js': 'C:\\Users\\taro\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js',
      'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js': 'C:\\Users\\taro\\_projects\\voice-reply\\b.js',
      'C:\\Users\\TARO~1\\notes\\c.md': 'C:\\Users\\taro\\notes\\c.md',
    },
  });
  assert.deepEqual(
    workPlaces(
      [
        'C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js',
        'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js',
        'C:\\Users\\TARO~1\\notes\\c.md',
      ],
      env,
    ),
    [repo('C:\\Users\\taro\\_projects\\voice-reply'), folder('C:\\Users\\taro\\notes')],
  );
});

test('Mac の形: 数えないかどうかとホームとは本当のパスで比べる（/tmp と /private/tmp、$TMPDIR の 2 つの形、ホームへのリンク）', () => {
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    ignoredDirs: ['/private/var/folders/xx/T', '/Users/taro/.claude/projects', '/private/tmp'],
    realPaths: {
      // /tmp と /var は、/private の下へのシンボリックリンク
      '/tmp/claude-501/x/scratchpad/a.js': '/private/tmp/claude-501/x/scratchpad/a.js',
      '/var/folders/xx/T/claude/b.js': '/private/var/folders/xx/T/claude/b.js',
      // ホームの中の、ホームそのものへのリンクと、ホームより上へのリンク
      '/Users/taro/home-link/c.txt': '/Users/taro/c.txt',
      '/Users/taro/home-link': '/Users/taro',
      '/Users/taro/up-link/d.txt': '/Users/d.txt',
      '/Users/taro/up-link': '/Users',
    },
  });
  // [説明, 触ったファイル]
  const cases = [
    ['/tmp の形で書いた、Claude Code の作業用のフォルダ', '/tmp/claude-501/x/scratchpad/a.js'],
    ['/var の形で書いた、OS の一時フォルダ', '/var/folders/xx/T/claude/b.js'],
    ['場所の本当のパスがホームそのもの', '/Users/taro/home-link/c.txt'],
    ['場所の本当のパスがホームより上', '/Users/taro/up-link/d.txt'],
  ];
  for (const [label, file] of cases) {
    assert.deepEqual(workPlaces([file], env), [], label);
  }
});

test('Mac の形: グーグルドライブのショートカット（シンボリックリンク）を通ったファイルは、先へ移らず、通った道のとおりの場所にして読む', () => {
  const account = '/Users/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com';
  const myDrive = `${account}/マイドライブ`;
  // 共有されたフォルダへのショートカットの先は、shortcut-targets-by-id の下の番号のフォルダ（Google の説明のとおり）
  const sharedTarget = `${account}/.shortcut-targets-by-id/1AbCdEfGhIjK/共有の資料`;
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: [`${myDrive}/020_家族共有/写真/repo`],
    realPaths: {
      [`${myDrive}/020_家族共有/共有の資料/メモ.md`]: `${sharedTarget}/メモ.md`,
      [`${myDrive}/020_家族共有/共有の資料`]: sharedTarget,
      [`${myDrive}/020_家族共有/写真/メモ.md`]: `${myDrive}/010_個人管理/010_写真/メモ.md`,
      [`${myDrive}/020_家族共有/写真`]: `${myDrive}/010_個人管理/010_写真`,
      [`${myDrive}/020_家族共有/写真/repo/a.md`]: `${myDrive}/010_個人管理/010_写真/repo/a.md`,
      [`${myDrive}/020_家族共有/写真/repo`]: `${myDrive}/010_個人管理/010_写真/repo`,
    },
  });
  // [説明, 触ったファイル（触った順）, 場所, 読み方]
  const cases = [
    [
      '共有されたフォルダへのショートカット（先の番号は読まない）',
      [`${myDrive}/020_家族共有/共有の資料/メモ.md`],
      [folder(`${myDrive}/020_家族共有/共有の資料`)],
      ['グーグルドライブ、taro 1 2 3 4、家族共有、共有の資料'],
    ],
    [
      'マイドライブの別のフォルダへのショートカット',
      [`${myDrive}/020_家族共有/写真/メモ.md`],
      [folder(`${myDrive}/020_家族共有/写真`)],
      ['グーグルドライブ、taro 1 2 3 4、家族共有、写真'],
    ],
    [
      'ショートカットの先のリポジトリも、通った道から上へたどって探す',
      [`${myDrive}/020_家族共有/写真/repo/a.md`],
      [repo(`${myDrive}/020_家族共有/写真/repo`)],
      ['グーグルドライブ、taro 1 2 3 4、家族共有、写真、repo'],
    ],
    [
      '同じフォルダを、ショートカットとふつうの道の両方で触ると、2 つの場所になる',
      [`${myDrive}/020_家族共有/写真/メモ.md`, `${myDrive}/010_個人管理/010_写真/メモ.md`],
      [folder(`${myDrive}/020_家族共有/写真`), folder(`${myDrive}/010_個人管理/010_写真`)],
      ['グーグルドライブ、taro 1 2 3 4、家族共有、写真', 'グーグルドライブ、taro 1 2 3 4、個人管理、写真'],
    ],
  ];
  for (const [label, files, expected, readings] of cases) {
    const places = workPlaces(files, env);
    assert.deepEqual(places, expected, label);
    assert.deepEqual(places.map((p) => readPlace(p.dir, env)), readings, `${label}: 読み方`);
  }
});

test('Mac の形: NFC と NFD（濁点を分けた形）のどちらの形で渡しても、場所は NFC の形にそろえ、同じフォルダは 1 つにする', () => {
  const myDrive = '/Users/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/マイドライブ';
  const sharedTarget = '/Users/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/.shortcut-targets-by-id/1AbCdEfGhIjK/共有の資料';
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    realPaths: {
      // ショートカットを NFD の形で渡したときも、本当のパスは先の場所（ディスクの上の形）
      [`${myDrive}/020_家族共有/共有の資料/メモ.md`.normalize('NFD')]: `${sharedTarget}/メモ.md`.normalize('NFD'),
    },
  });
  const nfc = `${myDrive}/020_家族共有/メモ.md`;
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    ['NFC の形', [nfc], [folder(`${myDrive}/020_家族共有`)]],
    ['NFD の形も、NFC の形にそろえる', [nfc.normalize('NFD')], [folder(`${myDrive}/020_家族共有`)]],
    ['同じフォルダを NFC と NFD の両方の形で触っても、1 つの場所', [nfc, nfc.normalize('NFD')], [folder(`${myDrive}/020_家族共有`)]],
    [
      'NFD の形で渡したショートカットも、先へ移らず、NFC の形の通った道',
      [`${myDrive}/020_家族共有/共有の資料/メモ.md`.normalize('NFD')],
      [folder(`${myDrive}/020_家族共有/共有の資料`)],
    ],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(workPlaces(files, env), expected, label);
  }
});

/** 触ったファイルから場所を決め、その読み方を並べる（workPlaces() と readPlace() を続けて使う） */
const readPlaces = (files, env) => workPlaces(files, env).map((p) => readPlace(p.dir, env));

test('Mac の形: ホームがほかの場所へのリンクの PC でも、ホームの下とグーグルドライブを、ホームのあとから読む', () => {
  const myDrive = '/Users/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/マイドライブ';
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply'],
    // /Users/taro は /Volumes/Data/taro へのリンク
    realPaths: {
      '/Users/taro': '/Volumes/Data/taro',
      '/Users/taro/_projects/voice-reply': '/Volumes/Data/taro/_projects/voice-reply',
      [`${myDrive}/020_家族共有`]: '/Volumes/Data/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/マイドライブ/020_家族共有',
    },
  });
  assert.equal(env.home, '/Volumes/Data/taro', '数えない場所とホームそのものを外すときのホームは、本当のパス');
  assert.equal(env.homePlacePath, MAC_HOME, '読み方用のホームは、場所と同じ形');
  // [説明, 触ったファイル（触った順）, 読み方]
  const cases = [
    ['ホームの下のリポジトリ', ['/Users/taro/_projects/voice-reply/README.md'], ['projects、voice reply']],
    ['グーグルドライブ', [`${myDrive}/020_家族共有/メモ.md`], ['グーグルドライブ、taro 1 2 3 4、家族共有']],
    ['ホームの直下（本当のパスでホームそのものと比べて、数えない）', ['/Users/taro/.zshrc'], []],
    ['リンク先の形で渡したファイル（本当のパスのホームの下としても読む）', ['/Volumes/Data/taro/notes/a.md'], ['notes']],
    [
      'リンク先の形で渡したグーグルドライブのファイル',
      ['/Volumes/Data/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/マイドライブ/020_家族共有/メモ.md'],
      ['グーグルドライブ、taro 1 2 3 4、家族共有'],
    ],
    ['リンク先の形で渡したホームの直下（数えない）', ['/Volumes/Data/taro/.zshrc'], []],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(readPlaces(files, env), expected, label);
  }
});

test('Mac の形: ホームの名前が NFD の PC でも、NFC と NFD のどちらの形で渡したファイルも、ホームのあとから読む', () => {
  // OS が返すホームも、ディスクの上の名前も NFD
  const nfdHome = '/Users/じろう'.normalize('NFD');
  const nfcHome = nfdHome.normalize('NFC');
  const myDrive = `${nfcHome}/Library/CloudStorage/GoogleDrive-taro1234@gmail.com/マイドライブ`;
  const env = fakeEnv({ pathApi: path.posix, home: nfdHome, realPaths: { [nfcHome]: nfdHome } });
  assert.equal(env.home, nfdHome, '数えない場所とホームそのものを外すときのホームは、本当のパス（NFD のまま）');
  assert.equal(env.homePlacePath, nfcHome, '読み方用のホームは、場所と同じく NFC');
  // [説明, 触ったファイル（触った順）, 読み方]
  const cases = [
    ['NFC の形で渡したファイル', [`${nfcHome}/notes/a.md`], ['notes']],
    ['NFD の形で渡したファイル', [`${nfcHome}/notes/a.md`.normalize('NFD')], ['notes']],
    ['グーグルドライブ（NFD の形で渡した）', [`${myDrive}/020_家族共有/メモ.md`.normalize('NFD')], ['グーグルドライブ、taro 1 2 3 4、家族共有']],
    ['ホームの直下（本当のパスでホームそのものと比べて、数えない）', [`${nfcHome}/.zshrc`], []],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(readPlaces(files, env), expected, label);
  }
});

test('Mac の形: ホームが NFD の名前のフォルダへのリンクの PC でも、リンク先の形で渡したファイルを、ホームのあとから読む', () => {
  // /Users/taro は /Volumes/Data/じろう へのリンクで、リンク先のフォルダの名前は、ディスクの上では NFD
  const nfdTarget = '/Volumes/Data/じろう'.normalize('NFD');
  const nfcTarget = nfdTarget.normalize('NFC');
  const env = fakeEnv({ pathApi: path.posix, home: MAC_HOME, realPaths: { [MAC_HOME]: nfdTarget } });
  assert.equal(env.home, nfdTarget, '数えない場所とホームそのものを外すときのホームは、本当のパス（NFD のまま）');
  assert.equal(env.realHomePlacePath, nfcTarget, '本当のパスのホームも、読み方では場所と同じく NFC');
  // [説明, 触ったファイル（触った順）, 読み方]
  const cases = [
    ['NFC の形で渡したリンク先のファイル', [`${nfcTarget}/notes/a.md`], ['notes']],
    ['NFD の形で渡したリンク先のファイル', [`${nfdTarget}/notes/a.md`], ['notes']],
  ];
  for (const [label, files, expected] of cases) {
    assert.deepEqual(readPlaces(files, env), expected, label);
  }
});

test('Windows の形: ホームが短い名前で返る PC でも、読み方用のホームは本当のパスにそろえ、ホームのあとから読む', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: 'C:\\Users\\TARO~1',
    realPaths: { 'C:\\Users\\TARO~1': WIN_HOME, 'C:\\Users\\TARO~1\\notes\\a.md': 'C:\\Users\\taro\\notes\\a.md' },
  });
  assert.equal(env.home, WIN_HOME, '数えない場所とホームそのものを外すときのホームは、本当のパス');
  assert.equal(env.homePlacePath, WIN_HOME, '読み方用のホームも、Windows は本当のパス');
  assert.deepEqual(readPlaces(['C:\\Users\\TARO~1\\notes\\a.md'], env), ['notes']);
});

test('givenPath は、渡されたパスを絶対パスにして（「.」と「..」と終わりの区切りをまとめる）、NFC にそろえる', () => {
  // [説明, 渡すパス, 結果]
  const cases = [
    ['そのまま', '/Users/taro/notes/a.md', '/Users/taro/notes/a.md'],
    ['「.」と「..」と終わりの区切り', '/Users/taro/./x/../notes/', '/Users/taro/notes'],
    ['NFD の形は NFC にそろえる', '/Users/taro/マイドライブ/a.md'.normalize('NFD'), '/Users/taro/マイドライブ/a.md'],
  ];
  for (const [label, input, expected] of cases) {
    assert.equal(givenPath(input), expected, label);
  }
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

/** 本物の env の、パスの扱いごとの場所を決めるパス（Mac などは渡されたパス、Windows は本当のパス） */
const SYSTEM_PLACE_PATH = new Map([
  [path.posix, givenPath],
  [path.win32, realPath],
]);

test('systemPlaceEnv は、一時フォルダと記憶を書く場所（Mac などでは /tmp も）を数えないフォルダにし、本当のパスにそろえる。パスの扱いと場所を決めるパスは OS によらず Node の path で決める', (t) => {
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
    assert.equal(placeEnv.placePath, SYSTEM_PLACE_PATH.get(path), `${label}: 場所を決めるパスも、OS を偽っても変わらない`);
    assert.equal(placeEnv.homePlacePath, SYSTEM_PLACE_PATH.get(path)(os.homedir()), `${label}: 読み方用のホームは、ホームを場所を決めるパスにしたもの`);
    assert.equal(
      placeEnv.realHomePlacePath,
      SYSTEM_PLACE_PATH.get(path)(realPath(os.homedir())),
      `${label}: 読み方用のもう 1 つのホームは、本当のパスのホームを場所を決めるパスにしたもの`,
    );
  }
  // 初期値は、このプロセスの環境変数と OS
  assert.equal(systemPlaceEnv().home, realPath(os.homedir()));
});

test('この PC の本物の env では、一時フォルダのファイルは数えず、このリポジトリのファイルはリポジトリの一番上が場所になる', (t) => {
  const tempFile = path.join(h.makeWorkDir(t), 'a.txt');
  fs.writeFileSync(tempFile, '');
  const repoRoot = path.join(__dirname, '..');
  assert.deepEqual(workPlaces([tempFile], systemPlaceEnv()), [], '一時フォルダ');
  assert.deepEqual(
    workPlaces([path.join(repoRoot, 'README.md')], systemPlaceEnv()),
    [repo(SYSTEM_PLACE_PATH.get(path)(repoRoot))],
    'このリポジトリ（場所は、場所を決めるパスの形）',
  );
});
