/**
 * 試し聞きの 1 文目を取っておく所（scripts/voices/preview-cache.js）のテスト: 声の見分け、置き場所、書きかけを鳴らさないこと、
 * 消す決まり（ほかの版、30 日、書きかけの 10 分、32 MiB）、書けないときと消せないとき
 *   node --test test/*.test.js
 *
 * 時刻は fs.utimesSync() で古くし、大きさは fs.truncateSync() で大きくする（中身は書かない）。
 * 書けないときと消せないときは、test/helpers.js の hookFs() で fs の関数に失敗させる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { PreviewCache } = require('../scripts/voices/preview-cache');

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MIB = 1024 * 1024;

/** 取っておく声の見分け（VOICEVOX ENGINE のずんだもん、ふつうの速さと間、辞書は空） */
const KEY = Object.freeze({
  engine: 'voicevox',
  engineVersion: '0.26.2',
  speakerUuid: '388f246b-8c41-4ac1-8e2d-5d79f3ff56d9',
  modelVersion: '0.15.0',
  styleId: 3,
  speed: 1,
  pause: 0.1,
  dictionary: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  text: 'こんにちは、ずんだもんです。',
});
const WAV = Buffer.from('WAV:こんにちは、ずんだもんです。');

/** 取っておく所を、テストの作業フォルダに作る */
function setUp(t) {
  const dir = path.join(h.makeWorkDir(t), 'preview-cache');
  return { dir, cache: new PreviewCache(dir) };
}
/** その声の WAV のパス（取っておいて、find() で引く） */
function saved(cache, key, wav = WAV) {
  cache.save(key, wav);
  return cache.find(key);
}
/** ファイルの時刻を、今から ms 前にする */
function age(file, ms) {
  const then = new Date(Date.now() - ms);
  fs.utimesSync(file, then, then);
}
/** 取っておく所にある、すべてのファイル（dir からの相対パス。/ でつなぐ） */
const filesIn = (dir) =>
  fs.readdirSync(dir, { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'))
    .filter((name) => fs.statSync(path.join(dir, name)).isFile())
    .sort();

test('取っておいた WAV を、同じ声なら find() で引ける。置き場所は（dir）/（エンジンの名前）/（エンジンの版）/（見分けの sha256 の頭 32 桁）.wav', (t) => {
  const { dir, cache } = setUp(t);
  assert.deepEqual([cache.has(KEY), cache.find(KEY)], [false, null], '取っておく前');
  cache.save(KEY, WAV);
  const file = cache.find({ ...KEY });
  assert.equal(cache.has({ ...KEY }), true);
  assert.deepEqual(fs.readFileSync(file), WAV);
  assert.match(path.relative(dir, file).split(path.sep).join('/'), /^voicevox\/0\.26\.2\/[0-9a-f]{32}\.wav$/);
});

test('エンジン、エンジンの版、話者、モデルの版、スタイル、速さ、間、ユーザー辞書、文のどれかが違えば、別の声として扱う', (t) => {
  const { cache } = setUp(t);
  const file = saved(cache, KEY);
  const changes = {
    engine: 'aivisspeech',
    engineVersion: '0.26.3',
    speakerUuid: '35b2c544-660e-401e-b503-0e14c635303a',
    modelVersion: '0.15.1',
    styleId: 1,
    speed: 1.2,
    pause: 0.3,
    dictionary: 'a'.repeat(64),
    text: 'こんにちは、四国めたんです。',
  };
  for (const [name, value] of Object.entries(changes)) {
    const other = { ...KEY, [name]: value };
    assert.equal(cache.has(other), false, `${name} が違う`);
    cache.save(other, Buffer.from(`WAV:${name}`));
    assert.notEqual(cache.find(other), file, `${name} が違えば、別のファイル`);
  }
});

test('書いている途中（書きかけのファイルがあり、まだ名前を付け替えていない）は、取ってあることにしない。書きかけは、同じフォルダに書く', (t) => {
  const { dir, cache } = setUp(t);
  const file = saved(cache, KEY);
  fs.rmSync(file);
  const seen = [];
  const restore = h.hookFs('renameSync', {
    [file]: {
      other: (real, args) => {
        seen.push({ has: cache.has(KEY), found: cache.find(KEY), tmp: path.relative(dir, args[0]).split(path.sep).join('/') });
        return real(...args);
      },
    },
  }, { argIndex: 1 });
  t.after(restore);
  cache.save(KEY, WAV);
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].has, seen[0].found], [false, null]);
  assert.match(seen[0].tmp, /^voicevox\/0\.26\.2\/[0-9a-f]{32}\.\d+\.[0-9a-f]+\.tmp$/);
  assert.equal(cache.has(KEY), true, '名前を付け替えたら、取ってある');
});

test('エンジンの名前か版が、フォルダの名前に使えない（英数字と . _ - の 64 文字まででない、. と ..、文字列でない）ときは、取っておかない', (t) => {
  const { dir, cache } = setUp(t);
  const unusable = [
    { engine: '../voicevox' },
    { engine: 'a'.repeat(65) },
    { engineVersion: '0.26.2/..' },
    { engineVersion: '.' },
    { engineVersion: '..' },
    { engineVersion: '' },
    { engineVersion: null },
    { engine: undefined },
  ];
  for (const change of unusable) {
    const key = { ...KEY, ...change };
    cache.save(key, WAV);
    assert.deepEqual([cache.has(key), cache.find(key)], [false, null], JSON.stringify(change));
  }
  assert.equal(fs.existsSync(dir), false, '何も書かない');
});

test('書けないとき（フォルダを作れない、書けない、名前を付け替えられない）は、例外を投げずに取っておかず、書きかけを残さない', (t) => {
  const { dir, cache } = setUp(t);
  const file = saved(cache, KEY);
  fs.rmSync(file);
  const versionDir = path.dirname(file);
  // [説明, 差し替える関数, plan, 引数のどれがパスか]
  const cases = [
    ['フォルダを作れない', 'mkdirSync', { [versionDir]: { other: h.throws('EACCES') } }, 0],
    ['名前を付け替えられない', 'renameSync', { [file]: { other: h.throws('EPERM') } }, 1],
  ];
  for (const [label, name, plan, argIndex] of cases) {
    const restore = h.hookFs(name, plan, { argIndex });
    assert.doesNotThrow(() => cache.save(KEY, WAV), label);
    restore();
    assert.deepEqual([cache.has(KEY), filesIn(dir)], [false, []], label);
  }
  // 書けない: 書きかけの名前は毎回変わるので、書く関数をすべて失敗させる
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = () => {
    throw h.fsError('ENOSPC');
  };
  t.after(() => {
    fs.writeFileSync = realWrite;
  });
  assert.doesNotThrow(() => cache.save(KEY, WAV), '書けない');
  fs.writeFileSync = realWrite;
  assert.deepEqual([cache.has(KEY), filesIn(dir)], [false, []], '書けない');
});

test('find() は、使ったものとして、ファイルの時刻を今にする。時刻を変えられなくても、WAV のパスを返す', (t) => {
  const { cache } = setUp(t);
  const file = saved(cache, KEY);
  age(file, 2 * DAY_MS);
  cache.find(KEY);
  assert.ok(Date.now() - fs.statSync(file).mtimeMs < DAY_MS, '時刻を今にする');
  age(file, 2 * DAY_MS);
  const restore = h.hookFs('utimesSync', { [file]: { other: h.throws('EPERM') } });
  t.after(restore);
  assert.equal(cache.find(KEY), file);
  assert.ok(Date.now() - fs.statSync(file).mtimeMs > DAY_MS, '時刻は変わらない');
});

test('save() のたびに、同じエンジンのほかの版のフォルダを消す（ほかのエンジンのフォルダは消さない）', (t) => {
  const { dir, cache } = setUp(t);
  const older = saved(cache, { ...KEY, engineVersion: '0.25.0' });
  const aivis = saved(cache, { ...KEY, engine: 'aivisspeech', engineVersion: '1.3.1' });
  fs.writeFileSync(path.join(dir, 'voicevox', 'memo.txt'), '');
  const file = saved(cache, KEY);
  assert.deepEqual([fs.existsSync(older), fs.existsSync(aivis), fs.existsSync(file)], [false, true, true]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'voicevox')), ['0.26.2'], 'ほかの版のフォルダと、知らないファイルを消す');
});

test('save() のたびに、30 日より長く使っていない WAV と、10 分より古い書きかけを消す。新しいものと、知らない名前のファイルは消さない', (t) => {
  const { dir, cache } = setUp(t);
  const old = saved(cache, { ...KEY, styleId: 1 });
  const recent = saved(cache, { ...KEY, styleId: 2 });
  age(old, 31 * DAY_MS);
  age(recent, 29 * DAY_MS);
  const versionDir = path.dirname(old);
  const staleTmp = path.join(versionDir, `${'a'.repeat(32)}.123.0f0f0f0f.tmp`);
  const writingTmp = path.join(versionDir, `${'b'.repeat(32)}.456.1e1e1e1e.tmp`);
  const unknown = path.join(versionDir, 'memo.txt');
  for (const file of [staleTmp, writingTmp, unknown]) fs.writeFileSync(file, '');
  age(staleTmp, 11 * MINUTE_MS);
  age(writingTmp, 9 * MINUTE_MS);
  age(unknown, 365 * DAY_MS);
  // 取っておく所のすぐ下の、知らないファイル（フォルダとして読めないものは読み飛ばす）
  fs.writeFileSync(path.join(dir, 'memo.txt'), '');
  cache.save(KEY, WAV);
  const exists = Object.fromEntries(Object.entries({ old, recent, staleTmp, writingTmp, unknown }).map(([name, file]) => [name, fs.existsSync(file)]));
  assert.deepEqual(exists, { old: false, recent: true, staleTmp: false, writingTmp: true, unknown: true });
  assert.equal(cache.has(KEY), true);
});

test('save() のたびに、合わせて 32 MiB を超えていたら、使ったのが古いものから、32 MiB 以下になるまで消す。find() で使った WAV は、使ったのが新しいものになる', (t) => {
  const { cache } = setUp(t);
  const first = saved(cache, { ...KEY, styleId: 1 });
  const second = saved(cache, { ...KEY, styleId: 2 });
  const third = saved(cache, { ...KEY, styleId: 3 });
  for (const file of [first, second, third]) fs.truncateSync(file, 11 * MIB);
  age(first, 3 * DAY_MS);
  age(second, 2 * DAY_MS);
  age(third, 1 * DAY_MS);
  cache.find({ ...KEY, styleId: 1 });
  // 合わせて 33 MiB と少し。一番古い second を消せば、22 MiB と少しになる
  const newest = saved(cache, { ...KEY, text: 'こんにちは。' });
  assert.deepEqual([first, second, third, newest].map((file) => fs.existsSync(file)), [true, false, true, true]);
});

test('32 MiB を超えた分を消すときに、一番古いものを消せなかったら、消せたことにせず、次に古いものを消す', (t) => {
  const { cache } = setUp(t);
  const first = saved(cache, { ...KEY, styleId: 1 });
  const second = saved(cache, { ...KEY, styleId: 2 });
  const third = saved(cache, { ...KEY, styleId: 3 });
  for (const file of [first, second, third]) fs.truncateSync(file, 11 * MIB);
  age(first, 3 * DAY_MS);
  age(second, 2 * DAY_MS);
  age(third, 1 * DAY_MS);
  const restore = h.hookFs('rmSync', { [first]: { other: h.throws('EBUSY') } });
  t.after(restore);
  // 合わせて 33 MiB と少し。一番古い first は消せないので、次に古い second を消して、22 MiB と少しにする
  const newest = saved(cache, { ...KEY, text: 'こんにちは。' });
  assert.deepEqual([first, second, third, newest].map((file) => fs.existsSync(file)), [true, false, true, true]);
  assert.deepEqual(restore.counts, { [first]: 1 });
});

test('消せなかったもの（使っている途中など）と、調べる前に消えたものは、読み飛ばし、次の save() で消し直す', (t) => {
  const { dir, cache } = setUp(t);
  const old = saved(cache, { ...KEY, styleId: 1 });
  const gone = saved(cache, { ...KEY, styleId: 2 });
  // save() のたびに消えるので、消すものは、取っておいたあとで作る
  age(old, 31 * DAY_MS);
  const olderDir = path.join(dir, 'voicevox', '0.25.0');
  fs.mkdirSync(olderDir);
  fs.writeFileSync(path.join(olderDir, `${'c'.repeat(32)}.wav`), WAV);
  const restoreRm = h.hookFs('rmSync', { [olderDir]: { 1: h.throws('EBUSY') }, [old]: { 1: h.throws('EBUSY') } });
  t.after(restoreRm);
  const restoreStat = h.hookFs('statSync', { [gone]: { 1: h.throws('ENOENT') } });
  t.after(restoreStat);
  assert.doesNotThrow(() => cache.save(KEY, WAV));
  assert.deepEqual([fs.existsSync(olderDir), fs.existsSync(old), fs.existsSync(gone)], [true, true, true], '1 回目は消せない');
  assert.deepEqual([restoreRm.counts, restoreStat.counts], [{ [olderDir]: 1, [old]: 1 }, { [gone]: 1 }]);
  cache.save(KEY, WAV);
  assert.deepEqual([fs.existsSync(olderDir), fs.existsSync(old), fs.existsSync(gone)], [false, false, true], '次の save() で消す');
  assert.equal(filesIn(dir).length, 2);
});
