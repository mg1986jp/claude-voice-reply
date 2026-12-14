/**
 * 触ったファイルから作業の場所を決める処理（scripts/lib/work-place.js）のテスト
 *   npm test
 *
 * workPlace() のパスはすべて偽のもの（例の値）。.git があるか（exists）と本当のパス（realPath）も偽物を渡すので、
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
const { workPlace, systemPlaceEnv, realPath, givenPath, isInside } = require('../scripts/lib/work-place');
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
 * home は OS が返すホーム（os.homedir() にあたる）で、本物の systemPlaceEnv() と同じく、env.home は本当のパスにする
 */
function fakeEnv({ pathApi, home, repos = [], ignoredDirs = [], realPaths = {} }) {
  const key = COMPARE_KEY.get(pathApi);
  const gitEntries = new Set(repos.map((repo) => key(pathApi.join(repo, '.git'))));
  const fakeRealPath = (p) => h.lookup(realPaths, p, p);
  return {
    pathApi,
    home: fakeRealPath(home),
    ignoredDirs,
    exists: (p) => gitEntries.has(key(p)),
    realPath: fakeRealPath,
    placePath: PLACE_PATH.get(pathApi)(fakeRealPath),
  };
}

const MAC_HOME = '/Users/taro';
const WIN_HOME = 'C:\\Users\\taro';
/** 読んだファイルと、直したファイル（workPlace() に渡す形） */
const read = (file) => ({ file, edited: false });
const edit = (file) => ({ file, edited: true });

test('isInside は、中にあるときと同じときに true、上や隣やほかのドライブでは false を返す', () => {
  // [説明, パスの扱い, 親, 子, 結果]
  const cases = [
    ['Mac: 中にある', path.posix, '/Users/taro', '/Users/taro/a/b', true],
    ['Mac: 同じ', path.posix, '/Users/taro', '/Users/taro', true],
    ['Mac: 1 つ上', path.posix, '/Users/taro', '/Users', false],
    ['Mac: 隣', path.posix, '/Users/taro', '/Users/hanako/a', false],
    ['Mac: 「..」で始まる名前のフォルダは中にある', path.posix, '/Users/taro', '/Users/taro/..notes', true],
    ['Mac: 大文字と小文字を区別する', path.posix, '/Users/taro', '/users/taro/a', false],
    ['Windows: 中にある', path.win32, 'C:\\Users\\taro', 'C:\\Users\\taro\\a\\b', true],
    ['Windows: 大文字と小文字を区別しない', path.win32, 'C:\\Users\\taro', 'c:\\users\\TARO\\Docs', true],
    ['Windows: 2 つ上', path.win32, 'C:\\Users\\taro', 'C:\\', false],
    ['Windows: ほかのドライブ', path.win32, 'C:\\Users\\taro', 'D:\\data', false],
  ];
  for (const [label, api, parent, child, expected] of cases) {
    assert.equal(isInside(parent, child, api), expected, label);
  }
});

test('Mac の形: リポジトリの中のファイルはリポジトリの一番上、外のファイルは入っているフォルダが場所になる', () => {
  const env = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply', '/Users/taro/_projects/app', '/Users/taro/_projects/app/vendor/lib'],
  });
  // [説明, 触ったファイルの並び, 場所]
  const cases = [
    ['リポジトリの一番上のファイル', [read('/Users/taro/_projects/voice-reply/README.md')], '/Users/taro/_projects/voice-reply'],
    ['リポジトリの深い所のファイルも、一番上が場所', [edit('/Users/taro/_projects/voice-reply/scripts/lib/a.js')], '/Users/taro/_projects/voice-reply'],
    ['リポジトリの中のリポジトリ（サブモジュールなど）は、近いほうの一番上', [edit('/Users/taro/_projects/app/vendor/lib/src/x.js')], '/Users/taro/_projects/app/vendor/lib'],
    ['リポジトリの外は、入っているフォルダ', [read('/Users/taro/notes/2024/memo.md')], '/Users/taro/notes/2024'],
    ['ホームの外も数える', [edit('/opt/tools/run.sh')], '/opt/tools'],
    ['触っていない', [], null],
  ];
  for (const [label, files, expected] of cases) {
    assert.equal(workPlace(files, env), expected, label);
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
    assert.equal(workPlace([edit(file)], env), null, label);
  }
});

test('リポジトリの一番上がホームそのもの（ホームが git のリポジトリ）なら数えない', () => {
  const env = fakeEnv({ pathApi: path.posix, home: MAC_HOME, repos: [MAC_HOME] });
  assert.equal(workPlace([edit('/Users/taro/notes/memo.md')], env), null);
});

/** いくつもの場所から選ぶテストの env。voice-reply と ~/.claude と notes/repo が git のリポジトリ */
const manyPlacesEnv = () =>
  fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    repos: ['/Users/taro/_projects/voice-reply', '/Users/taro/.claude', '/Users/taro/notes/repo'],
    ignoredDirs: ['/private/tmp', '/Users/taro/.claude/projects'],
  });
const VOICE_REPLY = '/Users/taro/_projects/voice-reply';
const CLAUDE = '/Users/taro/.claude';
const NOTES = '/Users/taro/notes';

/** 表の [説明, 触ったファイル（触った順）, 選ぶ場所] を、順に確かめる */
function assertChosen(cases) {
  for (const [label, files, expected] of cases) {
    assert.equal(workPlace(files, manyPlacesEnv()), expected, label);
  }
}

test('直したファイルがいちばん多い場所を選び、直したファイルが 1 つもなければ、読んだファイルがいちばん多い場所を選ぶ', () => {
  assertChosen([
    ['直したファイルがいちばん多い場所', [edit(`${NOTES}/a.md`), edit(`${VOICE_REPLY}/a.js`), edit(`${VOICE_REPLY}/b.js`)], VOICE_REPLY],
    ['1 つだけ直した場所は、たくさん読んだ場所より先', [read(`${VOICE_REPLY}/a.js`), read(`${VOICE_REPLY}/b.js`), read(`${VOICE_REPLY}/c.js`), edit(`${NOTES}/a.md`)], NOTES],
    [
      '直したファイルがあるときは、読んだだけのファイルは数えない',
      [edit(`${NOTES}/a.md`), read(`${NOTES}/b.md`), read(`${NOTES}/c.md`), edit(`${VOICE_REPLY}/a.js`), edit(`${VOICE_REPLY}/b.js`)],
      VOICE_REPLY,
    ],
    ['直したファイルがなければ、読んだファイルがいちばん多い場所', [read(`${NOTES}/a.md`), read(`${CLAUDE}/CLAUDE.md`), read(`${CLAUDE}/README.md`)], CLAUDE],
  ]);
});

test('数が同じなら、先に触った場所を選ぶ（触った順には、読んだだけのときも入れる）', () => {
  assertChosen([
    ['直した数が同じ', [edit(`${NOTES}/a.md`), edit(`${VOICE_REPLY}/a.js`)], NOTES],
    ['直した数が同じ（逆の順）', [edit(`${VOICE_REPLY}/a.js`), edit(`${NOTES}/a.md`)], VOICE_REPLY],
    ['直したのはあとでも、先に読んでいた場所', [read(`${NOTES}/a.md`), edit(`${VOICE_REPLY}/a.js`), edit(`${NOTES}/a.md`)], NOTES],
    ['読んだ数が同じ', [read(`${CLAUDE}/CLAUDE.md`), read(`${VOICE_REPLY}/a.js`), read(`${NOTES}/a.md`)], CLAUDE],
  ]);
});

test('同じファイルは、何度触っても 1 つと数える', () => {
  assertChosen([
    ['何度も直した', [edit(`${NOTES}/a.md`), edit(`${NOTES}/a.md`), edit(`${NOTES}/a.md`), edit(`${VOICE_REPLY}/a.js`), edit(`${VOICE_REPLY}/b.js`)], VOICE_REPLY],
    ['何度も読んだ', [read(`${NOTES}/a.md`), read(`${NOTES}/a.md`), read(`${NOTES}/a.md`), read(`${VOICE_REPLY}/a.js`), read(`${VOICE_REPLY}/b.js`)], VOICE_REPLY],
  ]);
});

test('片方がもう片方の中にある場所も、別の場所として数える', () => {
  assertChosen([
    ['上のフォルダのファイルを先に読んでも、中のフォルダで直した分は、上の分にしない', [read(`${NOTES}/a.md`), edit(`${NOTES}/2024/b.md`)], `${NOTES}/2024`],
    [
      '中のフォルダで 1 つずつ直した分を、上の分に足さない',
      [edit(`${NOTES}/2024/a.md`), edit(`${NOTES}/2025/b.md`), edit(`${NOTES}/c.md`), edit(`${VOICE_REPLY}/a.js`), edit(`${VOICE_REPLY}/b.js`)],
      VOICE_REPLY,
    ],
    [
      'フォルダの中にあるリポジトリも、別の場所',
      [edit(`${NOTES}/a.md`), edit(`${NOTES}/repo/b.md`), edit(`${NOTES}/repo/c.md`)],
      `${NOTES}/repo`,
    ],
  ]);
});

test('数えないファイルを除いてから、直したファイルがあるかを見る（数えないファイルだけを直した返事では、読んだファイルで選ぶ）', () => {
  const readOnly = [read(`${NOTES}/a.md`), read(`${VOICE_REPLY}/a.js`), read(`${VOICE_REPLY}/b.js`)];
  assertChosen([
    ['一時フォルダのファイルだけを直した', [edit('/private/tmp/claude-501/x/a.js'), ...readOnly], VOICE_REPLY],
    ['記憶を書く場所のファイルだけを直した', [edit('/Users/taro/.claude/projects/p/memory/m.md'), ...readOnly], VOICE_REPLY],
    ['ホームの直下のファイルだけを直した', [edit('/Users/taro/.zshrc'), ...readOnly], VOICE_REPLY],
    [
      '数えないファイルをたくさん直しても、ほかの場所の数には入らない',
      [edit('/private/tmp/a.js'), edit('/private/tmp/b.js'), edit('/private/tmp/c.js'), edit(`${NOTES}/a.md`)],
      NOTES,
    ],
  ]);
});

test('Windows の形: 大文字と小文字を区別せずに比べ、ほかのドライブは一番上も数え、ホームそのものとそれより上は数えない', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: WIN_HOME,
    repos: ['C:\\Users\\taro\\_projects\\voice-reply'],
    ignoredDirs: ['C:\\Users\\taro\\AppData\\Local\\Temp', 'C:\\Users\\taro\\.claude\\projects'],
  });
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    [
      '大文字と小文字が違っても、同じリポジトリは 1 つの場所として数える（最初の書き方のまま）',
      [edit('D:\\data\\x.txt'), edit('C:\\Users\\taro\\_projects\\voice-reply\\a.js'), edit('c:\\users\\taro\\_PROJECTS\\voice-reply\\b.js')],
      'C:\\Users\\taro\\_projects\\voice-reply',
    ],
    ['グーグルドライブのマイドライブ', [edit('G:\\マイドライブ\\020_家族共有\\メモ.md')], 'G:\\マイドライブ\\020_家族共有'],
    ['ほかのドライブ', [edit('D:\\data\\x.txt')], 'D:\\data'],
    ['ほかのドライブの一番上', [edit('G:\\desktop.ini')], 'G:\\'],
    ['一時フォルダ（大文字と小文字が違っても数えない）', [edit('c:\\users\\TARO\\appdata\\local\\temp\\claude\\x\\scratchpad\\a.js')], null],
    ['記憶を書く場所', [edit('C:\\Users\\taro\\.claude\\projects\\p\\memory\\m.md')], null],
    ['ホームの直下', [edit('C:\\Users\\taro\\.gitconfig')], null],
    ['ホームより上', [edit('C:\\Users\\shared.txt')], null],
    ['ホームのドライブの一番上', [edit('C:\\x.txt')], null],
  ];
  for (const [label, files, expected] of cases) {
    assert.equal(workPlace(files, env), expected, label);
  }
});

test('Windows の形: 数えないかどうかも、場所とリポジトリの探し方も、本当のパス（realPath の結果）で決める（短い名前の一時フォルダやホームなど）', () => {
  const env = fakeEnv({
    pathApi: path.win32,
    home: 'C:\\Users\\TARO~1', // OS が短い名前で返すホーム
    repos: ['C:\\Users\\taro\\_projects\\voice-reply'],
    ignoredDirs: ['C:\\Users\\taro\\AppData\\Local\\Temp'],
    realPaths: {
      'C:\\Users\\TARO~1': WIN_HOME,
      'C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js': 'C:\\Users\\taro\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js',
      'C:\\Users\\TARO~1\\.gitconfig': 'C:\\Users\\taro\\.gitconfig',
      'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js': 'C:\\Users\\taro\\_projects\\voice-reply\\b.js',
      'C:\\Users\\TARO~1\\notes\\c.md': 'C:\\Users\\taro\\notes\\c.md',
    },
  });
  // [説明, 触ったファイル, 場所]
  const cases = [
    ['一時フォルダ', 'C:\\Users\\TARO~1\\AppData\\Local\\Temp\\claude\\scratchpad\\a.js', null],
    ['ホームの直下', 'C:\\Users\\TARO~1\\.gitconfig', null],
    ['リポジトリ', 'C:\\Users\\TARO~1\\_projects\\voice-reply\\b.js', 'C:\\Users\\taro\\_projects\\voice-reply'],
    ['リポジトリの外のフォルダ', 'C:\\Users\\TARO~1\\notes\\c.md', 'C:\\Users\\taro\\notes'],
  ];
  for (const [label, file, expected] of cases) {
    assert.equal(workPlace([edit(file)], env), expected, label);
  }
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
    assert.equal(workPlace([edit(file)], env), null, label);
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
    repos: [`${myDrive}/020_家族共有/写真/app`],
    realPaths: {
      [`${myDrive}/020_家族共有/共有の資料/メモ.md`]: `${sharedTarget}/メモ.md`,
      [`${myDrive}/020_家族共有/共有の資料`]: sharedTarget,
      [`${myDrive}/020_家族共有/写真/メモ.md`]: `${myDrive}/010_個人管理/010_写真/メモ.md`,
      [`${myDrive}/020_家族共有/写真`]: `${myDrive}/010_個人管理/010_写真`,
      [`${myDrive}/020_家族共有/写真/app/a.md`]: `${myDrive}/010_個人管理/010_写真/app/a.md`,
      [`${myDrive}/020_家族共有/写真/app`]: `${myDrive}/010_個人管理/010_写真/app`,
    },
  });
  // [説明, 触ったファイル（触った順）, 場所, 読み方]
  const cases = [
    [
      '共有されたフォルダへのショートカット（先の番号のフォルダへ移らない）',
      [edit(`${myDrive}/020_家族共有/共有の資料/メモ.md`)],
      `${myDrive}/020_家族共有/共有の資料`,
      '共有の資料',
    ],
    ['マイドライブの別のフォルダへのショートカット', [edit(`${myDrive}/020_家族共有/写真/メモ.md`)], `${myDrive}/020_家族共有/写真`, '写真'],
    [
      'ショートカットの先のリポジトリも、通った道から上へたどって探す',
      [edit(`${myDrive}/020_家族共有/写真/app/a.md`)],
      `${myDrive}/020_家族共有/写真/app`,
      'app',
    ],
    [
      '同じフォルダを、ショートカットとふつうの道の両方で触ると、別の場所として数える（どれも 1 つずつなので、先に触った場所）',
      [edit('/Users/taro/notes/a.md'), edit(`${myDrive}/020_家族共有/写真/メモ.md`), edit(`${myDrive}/010_個人管理/010_写真/控え.md`)],
      '/Users/taro/notes',
      'notes',
    ],
  ];
  for (const [label, files, expected, reading] of cases) {
    const dir = workPlace(files, env);
    assert.equal(dir, expected, label);
    assert.equal(readPlace(dir, env), reading, `${label}: 読み方`);
  }
});

test('Mac の形: NFC と NFD（濁点を分けた形）のどちらの形で渡しても、場所は NFC の形にそろえ、同じフォルダと同じファイルは 1 つと数える', () => {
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
  const shared = `${myDrive}/020_家族共有`;
  const nfc = `${shared}/メモ.md`;
  // [説明, 触ったファイル（触った順）, 場所]
  const cases = [
    ['NFC の形', [edit(nfc)], shared],
    ['NFD の形も、NFC の形にそろえる', [edit(nfc.normalize('NFD'))], shared],
    ['同じフォルダを NFC と NFD の両方の形で触っても、1 つの場所', [edit('/Users/taro/notes/a.md'), edit(nfc), edit(`${shared}/控え.md`.normalize('NFD'))], shared],
    ['同じファイルを NFC と NFD の両方の形で触っても、1 つのファイル', [edit('/Users/taro/notes/a.md'), edit(nfc), edit(nfc.normalize('NFD'))], '/Users/taro/notes'],
    ['NFD の形で渡したショートカットも、先へ移らず、NFC の形の通った道', [edit(`${shared}/共有の資料/メモ.md`.normalize('NFD'))], `${shared}/共有の資料`],
  ];
  for (const [label, files, expected] of cases) {
    assert.equal(workPlace(files, env), expected, label);
  }
});

test('Mac の形: ホームがほかの場所へのリンクの PC や、ホームの名前が NFD の PC でも、ホームの直下は数えず、その下のファイルは渡した形の道（NFC）を場所にする', () => {
  // /Users/taro は /Volumes/Data/taro へのリンク
  const linked = fakeEnv({
    pathApi: path.posix,
    home: MAC_HOME,
    realPaths: { '/Users/taro': '/Volumes/Data/taro', '/Users/taro/notes': '/Volumes/Data/taro/notes' },
  });
  // OS が返すホームも、ディスクの上の名前も NFD
  const nfcHome = '/Users/じろう';
  const nfdHome = nfcHome.normalize('NFD');
  const decomposed = fakeEnv({ pathApi: path.posix, home: nfdHome, realPaths: { [nfcHome]: nfdHome } });
  // [説明, env, 触ったファイル, 場所]
  const cases = [
    ['リンク: ホームの下', linked, '/Users/taro/notes/a.md', '/Users/taro/notes'],
    ['リンク: ホームの直下', linked, '/Users/taro/.zshrc', null],
    ['リンク: リンク先の形で渡した、ホームの下', linked, '/Volumes/Data/taro/notes/a.md', '/Volumes/Data/taro/notes'],
    ['リンク: リンク先の形で渡した、ホームの直下', linked, '/Volumes/Data/taro/.zshrc', null],
    ['NFD: NFC の形で渡した、ホームの下', decomposed, `${nfcHome}/notes/a.md`, `${nfcHome}/notes`],
    ['NFD: NFD の形で渡した、ホームの下', decomposed, `${nfdHome}/notes/a.md`, `${nfcHome}/notes`],
    ['NFD: NFC の形で渡した、ホームの直下', decomposed, `${nfcHome}/.zshrc`, null],
    ['NFD: NFD の形で渡した、ホームの直下', decomposed, `${nfdHome}/.zshrc`, null],
  ];
  for (const [label, env, file, expected] of cases) {
    assert.equal(workPlace([edit(file)], env), expected, label);
  }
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
  }
  // 初期値は、このプロセスの環境変数と OS
  assert.equal(systemPlaceEnv().home, realPath(os.homedir()));
});

test('この PC の本物の env では、一時フォルダのファイルは数えず、このリポジトリのファイルはリポジトリの一番上が場所になる', (t) => {
  const tempFile = path.join(h.makeWorkDir(t), 'a.txt');
  fs.writeFileSync(tempFile, '');
  const repoRoot = path.join(__dirname, '..');
  assert.equal(workPlace([edit(tempFile)], systemPlaceEnv()), null, '一時フォルダ');
  assert.equal(
    workPlace([edit(path.join(repoRoot, 'README.md'))], systemPlaceEnv()),
    SYSTEM_PLACE_PATH.get(path)(repoRoot),
    'このリポジトリ（場所は、場所を決めるパスの形）',
  );
});
