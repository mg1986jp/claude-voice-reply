/**
 * 入れた記録（scripts/hub/install-record.js。データフォルダの hub/installed.json）のうち、読むだけの関数と、声を外す関数のテスト
 *   npm test
 *
 * 書き足すこと（appendRecord()）と、記録の印（installed.json.lock）を待つこと、消し直すことは、声を入れる処理と一緒に
 * test/hub-installer.test.js で確かめる。ここでは、声を外すときも同じ印を持って書くことだけを確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { appendRecord, recordedVoices, forgetVoices } = require('../scripts/hub/install-record');

const A = { uuid: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', name: '花', version: '1.0.0', installedAt: '2026-12-14T00:00:00.000Z' };
const B = { uuid: 'AAAAAAAA-4F89-41D3-9A0C-0305E82C3302', name: '空', version: '1.0.0', installedAt: '2026-12-14T00:00:00.000Z' };

/** データフォルダを作り、記録のファイルに content（文字列）を書く。返すもの: dataDir, file, models()（記録の models） */
function setUp(t, content) {
  const dataDir = h.makeWorkDir(t);
  const file = path.join(dataDir, 'hub', 'installed.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, content);
  return { dataDir, file, models: () => JSON.parse(fs.readFileSync(file, 'utf8')).models };
}
const recordOf = (models) => JSON.stringify({ format: 1, models });

test('recordedVoices() は、記録にある声を { uuid（小文字）, name } で返す。UUID が文字列でないもの、UUID の形でないものは除き、名前が文字列でなければ UUID を名前にする', (t) => {
  // [説明, 記録の中身, 声]
  const cases = [
    ['声がある', recordOf([A, B]), [{ uuid: A.uuid, name: '花' }, { uuid: B.uuid.toLowerCase(), name: '空' }]],
    ['UUID の形でない', recordOf([{ ...A, uuid: '../x' }, { name: '名前だけ' }, null, B]), [{ uuid: B.uuid.toLowerCase(), name: '空' }]],
    ['UUID が文字列でない（文字にすると UUID の形になる並びも）', recordOf([{ ...A, uuid: [A.uuid] }, { ...A, uuid: 5 }, B]), [{ uuid: B.uuid.toLowerCase(), name: '空' }]],
    ['名前が文字列でない', recordOf([{ uuid: A.uuid }]), [{ uuid: A.uuid, name: A.uuid }]],
    ['JSON でない', '{', []],
    ['形の版が違う', JSON.stringify({ format: 2, models: [A] }), []],
    ['models が並びでない', JSON.stringify({ format: 1, models: {} }), []],
    ['null', 'null', []],
  ];
  for (const [label, content, voices] of cases) assert.deepEqual(recordedVoices(setUp(t, content).dataDir), voices, label);
  assert.deepEqual(recordedVoices(h.makeWorkDir(t)), [], '記録のファイルがない');
});

test('forgetVoices() は、記録から、その UUID（小文字で渡す）の声だけを外す。ほかの声と、読めない記録の 1 件は残す', async (t) => {
  const ctx = setUp(t, recordOf([A, null, B]));
  await forgetVoices(ctx.dataDir, [B.uuid.toLowerCase()]);
  assert.deepEqual(ctx.models(), [A, null]);
  await appendRecord(ctx.dataDir, B);
  assert.deepEqual(ctx.models(), [A, null, B], '外した声を、もう一度書き足せる');
  assert.deepEqual(fs.readdirSync(path.dirname(ctx.file)), ['installed.json'], '印も一時ファイルも残さない');
});

test('forgetVoices() は、外す声の指定が空のときと、記録が空のときは、記録を変えず、書きもしない', async (t) => {
  // [説明, 記録にある声, 外す声]
  const cases = [
    ['指定が空', [A, B], []],
    ['記録が空', [], [A.uuid]],
    ['どちらも空', [], []],
  ];
  for (const [label, models, uuids] of cases) {
    const ctx = setUp(t, recordOf(models));
    const restore = h.hookFs('renameSync', { [ctx.file]: {} }, { argIndex: 1 });
    t.after(restore);
    await forgetVoices(ctx.dataDir, uuids);
    restore();
    assert.deepEqual([ctx.models(), restore.counts], [models, {}], label);
  }
});

test('forgetVoices() は、外す声が記録になければ、書かない', async (t) => {
  const ctx = setUp(t, recordOf([A]));
  const restore = h.hookFs('renameSync', { [ctx.file]: {} }, { argIndex: 1 });
  t.after(restore);
  await forgetVoices(ctx.dataDir, [B.uuid.toLowerCase()]);
  assert.deepEqual([restore.counts, ctx.models()], [{}, [A]]);
  await forgetVoices(ctx.dataDir, [A.uuid]);
  assert.deepEqual([restore.counts, ctx.models()], [{ [ctx.file]: 1 }, []], '外す声があれば書く');
});

test('forgetVoices() は、ほかのプロセスが記録の印（installed.json.lock）を持っている間は、書かずに待つ', async (t) => {
  const ctx = setUp(t, recordOf([A, B]));
  const lockFile = `${ctx.file}.lock`;
  // テストを起動した親のプロセス（動いている）が持っていることにする
  fs.writeFileSync(lockFile, String(process.ppid));
  const forgetting = h.track(forgetVoices(ctx.dataDir, [A.uuid]));
  await h.sleep(300);
  assert.deepEqual([forgetting.settled, ctx.models()], [false, [A, B]]);
  fs.rmSync(lockFile);
  await forgetting.promise;
  assert.deepEqual(ctx.models(), [B]);
});
