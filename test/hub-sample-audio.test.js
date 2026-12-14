/**
 * AivisHub の声の試し聞きの音声（scripts/hub/sample-audio.js）のテスト
 *   npm test
 *
 * 音声は、偽の AivisHub（test/fixtures/fake-aivishub.js）から落とす。本物の AivisHub にはつながない。
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { startFakeAivisHub, fail, trickle } = require('./fixtures/fake-aivishub');
const { unreachableUrl } = require('./fixtures/route-fetch');
const { isPlayableSample, SampleAudio } = require('../scripts/hub/sample-audio');

/** 1 つの音声の大きさの上限（sample-audio.js の MAX_BYTES） */
const MAX_BYTES = 20 * 1024 * 1024;

/** 取っておく場所（hubDir の samples/ の下。URL の sha256 の頭 32 文字と、URL の拡張子） */
const keptPath = (hubDir, url, extension) =>
  path.join(hubDir, 'samples', `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 32)}${extension}`);
const sampleRequests = (hub, samplePath) => hub.requests.filter((request) => request.path === samplePath).length;

test('isPlayableSample: WAV は、いつも鳴らせる。m4a は、この PC で m4a を鳴らせるとき（canPlayM4a）だけ鳴らせる（拡張子は大文字と小文字を区別せず、クエリは見ない）。ほかの形式、URL がない、読めないときは false', () => {
  // [URL, この PC で m4a を鳴らせるか, 鳴らせる音声か]
  const cases = [
    ['https://assets.aivis-project.com/a.wav', true, true],
    ['https://assets.aivis-project.com/a.wav', false, true],
    ['https://assets.aivis-project.com/a.WAV?v=2.m4a', false, true],
    ['https://assets.aivis-project.com/a.m4a', true, true],
    ['https://assets.aivis-project.com/a.m4a', false, false],
    ['https://assets.aivis-project.com/a.M4A?v=2.wav', true, true],
    ['https://assets.aivis-project.com/a.M4A?v=2.wav', false, false],
    ['https://assets.aivis-project.com/a.mp3', true, false],
    ['https://assets.aivis-project.com/a', true, false],
    ['URL でない.wav', true, false],
    [null, true, false],
  ];
  for (const [url, canPlayM4a, playable] of cases) assert.equal(isPlayableSample(url, canPlayM4a), playable, `${url} ${canPlayM4a}`);
});

test('SampleAudio: 音声は 1 回だけ落として取っておく。落としている途中の同じ URL は、同じ Promise を返す。取ってあれば、落とさずにそのパスを返す', async (t) => {
  const hub = await startFakeAivisHub(t, { samples: { '/samples/a.wav': Buffer.from('SAMPLE:a') } });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const url = `${hub.url}/samples/a.wav`;
  const samples = new SampleAudio(hubDir);
  assert.equal(samples.has(url), false);
  const first = samples.file(url);
  assert.equal(samples.file(url), first, '落としている途中は、同じ Promise');
  const file = await first;
  assert.equal(file, keptPath(hubDir, url, '.wav'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'SAMPLE:a');
  assert.equal(samples.has(url), true);
  assert.equal(await samples.file(url), file, '取ってあるものは、そのパス');
  assert.equal(await new SampleAudio(hubDir).file(url), file, '画面を開き直しても（新しい SampleAudio でも）、取ってあるものを使う');
  assert.equal(sampleRequests(hub, '/samples/a.wav'), 1, '落としたのは 1 回だけ');
  assert.deepEqual(fs.readdirSync(path.join(hubDir, 'samples')), [path.basename(file)], '書くときの別の名前のファイルは残さない');
});

test('SampleAudio: 落とせない（2xx でない、つながらない）、空、大きすぎる、書けないときは null で resolve し、取っておかない。次の file() で、また落としに行く', async (t) => {
  const samples = { '/samples/empty.wav': Buffer.alloc(0), '/samples/big.wav': Buffer.alloc(MAX_BYTES + 1), '/samples/max.wav': Buffer.alloc(MAX_BYTES), '/samples/ok.wav': Buffer.from('OK') };
  const hub = await startFakeAivisHub(t, { samples, plan: { '/samples/fail.wav': fail(500) } });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const audio = new SampleAudio(hubDir);
  // [説明, URL, 結果を取っておくか]
  const cases = [
    ['2xx でない', `${hub.url}/samples/fail.wav`, false],
    ['ない音声（404）', `${hub.url}/samples/none.wav`, false],
    ['空', `${hub.url}/samples/empty.wav`, false],
    ['20 MiB を超える', `${hub.url}/samples/big.wav`, false],
    ['ちょうど 20 MiB', `${hub.url}/samples/max.wav`, true],
    ['つながらない', `${unreachableUrl(t)}/samples/a.wav`, false],
  ];
  for (const [label, url, keeps] of cases) {
    const file = await audio.file(url);
    assert.equal(file, h.lookup({ true: keptPath(hubDir, url, '.wav') }, String(keeps), null), label);
    assert.equal(audio.has(url), keeps, label);
  }
  await audio.file(`${hub.url}/samples/fail.wav`);
  assert.equal(sampleRequests(hub, '/samples/fail.wav'), 2, '落とせなかった URL は、次の file() で、また落としに行く');

  const url = `${hub.url}/samples/ok.wav`;
  const temp = `${keptPath(hubDir, url, '.wav')}.${process.pid}.tmp`;
  const restore = h.hookFs('renameSync', { [temp]: { other: h.throws('EACCES') } });
  t.after(restore);
  assert.equal(await audio.file(url), null, '書けない');
  restore();
  assert.equal(fs.existsSync(temp), false, '書くときの別の名前のファイルは消す');
  assert.equal(audio.has(url), false);
});

test('SampleAudio: 大きさは受け取りながら数え、上限（20 MiB）を超えたら、そこで受け取りをやめて null を返す（全部を受け取ってから捨てない）', async (t) => {
  const MiB = 1024 * 1024;
  const stats = { sent: 0, closed: false };
  const total = 64 * MiB;
  const hub = await startFakeAivisHub(t, { plan: { '/samples/huge.wav': trickle({ chunk: MiB, total, stats }) } });
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const audio = new SampleAudio(hubDir);
  const url = `${hub.url}/samples/huge.wav`;
  assert.equal(await audio.file(url), null);
  assert.equal(audio.has(url), false, '取っておかない');
  // 偽の AivisHub は、受け手が読むのに合わせて書くので、受け手がつなぎを切ったら、そこで書くのをやめる
  await h.waitFor(() => stats.closed, 10 * 1000, '受け手がつなぎを切る');
  assert.ok(stats.sent > MAX_BYTES && stats.sent < total, `上限を超えたところで切った（偽の AivisHub が書いたのは ${stats.sent} バイト。全部は ${total} バイト）`);
  assert.equal(fs.existsSync(path.join(hubDir, 'samples')), false, '書くフォルダも作らない');
});

test('SampleAudio: 書けず、書くときの別の名前のファイルも消せない（取っておくフォルダの親が普通のファイルのときなど）ときも、reject せずに null を返す', async (t) => {
  const hub = await startFakeAivisHub(t, { samples: { '/samples/a.wav': Buffer.from('SAMPLE:a') } });
  const url = `${hub.url}/samples/a.wav`;
  const hubDir = path.join(h.makeWorkDir(t), 'hub');
  const temp = `${keptPath(hubDir, url, '.wav')}.${process.pid}.tmp`;
  const restoreRename = h.hookFs('renameSync', { [temp]: { other: h.throws('EACCES') } });
  const restoreRm = h.hookFs('rmSync', { [temp]: { other: h.throws('ENOTDIR') } });
  t.after(restoreRename);
  t.after(restoreRm);
  assert.equal(await new SampleAudio(hubDir).file(url), null, '消すのに失敗しても null');
  assert.equal(restoreRm.counts[temp], 1, '消そうとした');
  restoreRename();
  restoreRm();

  // 本当に、取っておくフォルダの親が普通のファイルのとき
  const dir = h.makeWorkDir(t);
  fs.writeFileSync(path.join(dir, 'file'), '');
  assert.equal(await new SampleAudio(path.join(dir, 'file', 'hub')).file(url), null);
});
