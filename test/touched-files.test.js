/**
 * 触ったファイルの書き留めと、その返事の作業の場所（scripts/lib/touched-files.js）のテスト
 *   node --test test/*.test.js
 *
 * 書き留めと「最後に分かった場所」は、テストごとの一時フォルダに置く。
 * replyPlace() には偽の env を渡すので、触ったファイルのパスはすべて偽のもの（例の値）でよく、Mac の形と Windows の形の両方を、
 * どちらの OS でも確かめられる。初期値の env（この PC の本物）で確かめるときは、ホームの下の、ないパスを使う（ファイルは作らない）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./helpers');
const { recordTouchedFile, takeTouchedFiles, replyPlace, cleanupPlaceFiles, PLACE_MAX_AGE_MS } = require('../scripts/lib/touched-files');
const { givenPath } = require('../scripts/lib/work-place');

/**
 * 偽の env（Mac の形）。.git は voice-reply にだけあり、本当のパスはそのまま。場所を決めるパスは、本物と同じく渡されたパス
 * （ホームはリンクでも NFD でもないので、本当のパスのホームと、読み方用の 2 つのホームは同じ）
 */
const macEnv = () => ({
  pathApi: path.posix,
  home: '/Users/taro',
  homePlacePath: '/Users/taro',
  realHomePlacePath: '/Users/taro',
  ignoredDirs: ['/private/tmp'],
  exists: (p) => p === '/Users/taro/_projects/voice-reply/.git',
  realPath: (p) => p,
  placePath: givenPath,
});
/** 偽の env（Windows の形）。.git はどこにもなく、本当のパスはそのまま。場所を決めるパスは、本物と同じく本当のパス */
const winEnv = () => {
  const realPath = (p) => p;
  const home = 'C:\\Users\\taro';
  return { pathApi: path.win32, home, homePlacePath: home, realHomePlacePath: home, ignoredDirs: [], exists: () => false, realPath, placePath: realPath };
};

/** テストごとの、まだない作業フォルダ（データフォルダの tmp/ にあたる） */
function makeTouchedDir(t) {
  return path.join(h.makeWorkDir(t), 'data', 'tmp');
}

test('書き留めたパスを書いた順に取り出し、取り出した分は消す。作業フォルダがなければ作り、タブごとに分ける', (t) => {
  const workDir = makeTouchedDir(t);
  const files = ['/Users/taro/_projects/app/a.js', 'C:\\Users\\taro\\notes\\b.md', '/Users/taro/改行\nのある名前.md'];
  for (const file of files) recordTouchedFile(workDir, 'tab-A', file);
  recordTouchedFile(workDir, 'tab-B', '/Users/taro/other.md');

  assert.deepEqual(takeTouchedFiles(workDir, 'tab-A'), files, 'パスの中の改行でも行が割れない');
  assert.equal(fs.existsSync(h.touchedFile(workDir, 'tab-A')), false, '取り出した分は消す');
  assert.deepEqual(fs.readdirSync(workDir), [path.basename(h.touchedFile(workDir, 'tab-B'))], '取り出しの途中のファイルも残さない');
  assert.deepEqual(takeTouchedFiles(workDir, 'tab-A'), [], '2 回目は空（書き留めがない）');
  assert.deepEqual(takeTouchedFiles(workDir, 'tab-B'), ['/Users/taro/other.md'], 'ほかのタブの分はそのまま');
});

test('読めない形の行（JSON でない、文字列でない、空の行）は飛ばす', (t) => {
  const workDir = h.makeWorkDir(t);
  fs.writeFileSync(h.touchedFile(workDir, 'tab-A'), '"/a"\n{\n123\nnull\n["/x"]\n\n"/b"\n');
  assert.deepEqual(takeTouchedFiles(workDir, 'tab-A'), ['/a', '/b']);
});

test('取り出している間（名前を変えたあと）に書き足された分は、次の返事の取り出しに回る', (t) => {
  const workDir = h.makeWorkDir(t);
  recordTouchedFile(workDir, 'tab-A', '/first');
  const taking = `${h.touchedFile(workDir, 'tab-A')}.${process.pid}`;
  // 取り出しの途中（名前を変えて、読む直前）に、次の返事の書き留めが来たことにする
  const restore = h.hookFs('readFileSync', {
    [taking]: {
      1: (real, args) => {
        recordTouchedFile(workDir, 'tab-A', '/later');
        return real(...args);
      },
    },
  });
  t.after(restore);
  assert.deepEqual(takeTouchedFiles(workDir, 'tab-A'), ['/first']);
  restore();
  assert.deepEqual(takeTouchedFiles(workDir, 'tab-A'), ['/later']);
});

test('書き留めの名前を変えられない失敗（ない、のほか）は外に出し、replyPlace は場所を読まない（空文字）', (t) => {
  const workDir = h.makeWorkDir(t);
  recordTouchedFile(workDir, 'tab-A', '/Users/taro/_projects/voice-reply/a.js');
  const restore = h.hookFs('renameSync', { [h.touchedFile(workDir, 'tab-A')]: { other: h.throws('EBUSY') } });
  t.after(restore);
  assert.throws(() => takeTouchedFiles(workDir, 'tab-A'), { code: 'EBUSY' });
  assert.equal(replyPlace(workDir, 'tab-A', macEnv), '');
});

test('replyPlace は、触ったファイルから場所を決めて読み方を返し、覚えておく。場所が分からない返事では、そのタブで最後に分かった場所を返す', (t) => {
  const workDir = makeTouchedDir(t);
  /** 書き留めてから replyPlace を呼ぶ */
  const reply = (session, files, makeEnv) => {
    for (const file of files) recordTouchedFile(workDir, session, file);
    return replyPlace(workDir, session, makeEnv);
  };
  // [説明, タブ, 触ったファイル, env, 読み方]
  const cases = [
    [
      'Mac の形: いくつかの場所は触った順に「と」でつなぐ',
      'tab-A',
      ['/Users/taro/_projects/voice-reply/scripts/a.js', '/Users/taro/notes/2024/memo.md', '/Users/taro/_projects/voice-reply/README.md'],
      macEnv,
      'projects、voice replyとnotes、2024',
    ],
    ['ファイルを触らない返事は、最後に分かった場所', 'tab-A', [], macEnv, 'projects、voice replyとnotes、2024'],
    ['数えないファイルだけの返事も、最後に分かった場所', 'tab-A', ['/private/tmp/scratch.txt', '/Users/taro/.zshrc'], macEnv, 'projects、voice replyとnotes、2024'],
    ['新しく場所が分かったら、それを読み、覚え直す', 'tab-A', ['/Users/taro/notes/a.md'], macEnv, 'notes'],
    ['覚え直したあとの、ファイルを触らない返事', 'tab-A', [], macEnv, 'notes'],
    ['ほかのタブの場所は使わない（そのタブで初めての返事なら、場所を読まない）', 'tab-B', [], macEnv, ''],
    [
      'Windows の形: グーグルドライブとほかのドライブ',
      'tab-C',
      ['G:\\マイドライブ\\020_家族共有\\010_写真\\a.jpg', 'D:\\data\\x.txt'],
      winEnv,
      'Gドライブ、グーグルドライブ、家族共有、写真とDドライブ、data',
    ],
  ];
  for (const [label, session, files, makeEnv, expected] of cases) {
    assert.equal(reply(session, files, makeEnv), expected, label);
    assert.equal(fs.existsSync(h.touchedFile(workDir, session)), false, `${label}: 書き留めは取り出して消す`);
  }
  assert.equal(fs.readFileSync(h.placeFile(workDir, 'tab-A'), 'utf8'), 'notes', '最後に分かった場所を書いておく');
  assert.equal(fs.existsSync(h.placeFile(workDir, 'tab-B')), false, '場所が分からなければ書かない');
});

test('replyPlace は、env を作れないときや、場所を書いておけないときは、場所を読まない（空文字）。書き留めは取り出して消す', (t) => {
  const workDir = h.makeWorkDir(t);
  const throwingEnv = () => {
    throw new Error('env を作れない');
  };
  recordTouchedFile(workDir, 'tab-A', '/Users/taro/notes/a.md');
  assert.equal(replyPlace(workDir, 'tab-A', throwingEnv), '', 'env を作れない');
  assert.equal(fs.existsSync(h.touchedFile(workDir, 'tab-A')), false, 'env を作れなくても、書き留めは取り出してある（次の返事に混ざらない）');

  const restore = h.hookFs('writeFileSync', { [`${h.placeFile(workDir, 'tab-A')}.${process.pid}`]: { other: h.throws('EACCES') } });
  t.after(restore);
  recordTouchedFile(workDir, 'tab-A', '/Users/taro/notes/a.md');
  assert.equal(replyPlace(workDir, 'tab-A', macEnv), '', '場所を書いておけない');
});

test('replyPlace は、最後に分かった場所を使ったときも、その時刻を新しくする（片付けまでの時間は、最後に使ってから数える）', (t) => {
  const workDir = h.makeWorkDir(t);
  const old = (Date.now() - PLACE_MAX_AGE_MS - 60 * 1000) / 1000;
  const used = h.placeFile(workDir, 'tab-A');
  const unused = h.placeFile(workDir, 'tab-B');
  for (const file of [used, unused]) {
    fs.writeFileSync(file, 'notes');
    fs.utimesSync(file, old, old);
  }
  const before = Date.now();
  assert.equal(replyPlace(workDir, 'tab-A', macEnv), 'notes', 'ファイルを触らない返事は、最後に分かった場所を読む');
  // ファイルの時刻は、ファイルシステムによっては秒より細かく持たないので、1 秒の幅で比べる
  assert.ok(fs.statSync(used).mtimeMs >= before - 1000, '使った場所の時刻を新しくする');
  cleanupPlaceFiles(workDir);
  assert.equal(fs.existsSync(used), true, '使った場所は、片付けで消えない');
  assert.equal(fs.existsSync(unused), false, '使わなかった古い場所は、片付けで消える');
});

test('replyPlace は、最後に分かった場所の時刻を新しくできないときは、場所を読まない（空文字）', (t) => {
  const workDir = h.makeWorkDir(t);
  fs.writeFileSync(h.placeFile(workDir, 'tab-A'), 'notes');
  const restore = h.hookFs('utimesSync', { [h.placeFile(workDir, 'tab-A')]: { other: h.throws('EPERM') } });
  t.after(restore);
  assert.equal(replyPlace(workDir, 'tab-A', macEnv), '');
});

test('replyPlace の env の初期値は、この PC の本物（ホームの下の、ないパスでも、ホームのあとから読む）', (t) => {
  const workDir = h.makeWorkDir(t);
  // ないパスなので、ファイルは作らない。ホームが git のリポジトリだと、場所がホームになって数えないため、このテストは落ちる
  recordTouchedFile(workDir, 'tab-A', path.join(os.homedir(), 'voice-reply-test-place', 'notes', 'a.md'));
  assert.equal(replyPlace(workDir, 'tab-A'), 'voice reply test place、notes');
});

test('cleanupPlaceFiles は、古くなった書き留めと場所（書きかけ・取り出し中のものも）だけを片付け、ほかのファイルには触らない', (t) => {
  const workDir = h.makeWorkDir(t);
  const old = (Date.now() - PLACE_MAX_AGE_MS - 60 * 1000) / 1000;
  const almostOld = (Date.now() - PLACE_MAX_AGE_MS + 60 * 1000) / 1000;
  const touched = h.touchedFile(workDir, 'tab-old');
  const place = h.placeFile(workDir, 'tab-old');
  // [ファイル, 最後に更新した時刻（秒）, 片付けたあとも残るか]
  const cases = [
    [touched, old, false],
    [`${touched}.1234`, old, false],
    [place, old, false],
    [`${place}.99`, old, false],
    [h.placeFile(workDir, 'tab-new'), almostOld, true],
    [h.latestFile(workDir, 'tab-old'), old, true],
    [path.join(workDir, 'touched-short'), old, true],
    [`${place}.tmp`, old, true],
    [path.join(workDir, 'memo.txt'), old, true],
  ];
  for (const [file, mtime] of cases) {
    fs.writeFileSync(file, '');
    fs.utimesSync(file, mtime, mtime);
  }
  cleanupPlaceFiles(workDir);
  for (const [file, , remains] of cases) {
    assert.equal(fs.existsSync(file), remains, path.basename(file));
  }
});

test('cleanupPlaceFiles は、作業フォルダがないときや、ファイルを調べられないときも、例外を出さずにほかを片付ける', (t) => {
  const workDir = h.makeWorkDir(t);
  assert.doesNotThrow(() => cleanupPlaceFiles(path.join(workDir, 'missing')), '作業フォルダがない');

  const old = (Date.now() - PLACE_MAX_AGE_MS - 60 * 1000) / 1000;
  const locked = h.placeFile(workDir, 'tab-A');
  const other = h.placeFile(workDir, 'tab-B');
  for (const file of [locked, other]) {
    fs.writeFileSync(file, '');
    fs.utimesSync(file, old, old);
  }
  const restore = h.hookFs('statSync', { [locked]: { other: h.throws('EPERM') } });
  t.after(restore);
  assert.doesNotThrow(() => cleanupPlaceFiles(workDir));
  restore();
  assert.equal(fs.existsSync(locked), true, '調べられないファイルは残す');
  assert.equal(fs.existsSync(other), false, 'ほかのファイルは片付ける');
});
