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
const { startFakeAivisHub, fail } = require('./fixtures/fake-aivishub');
const { closedUrl } = require('./fixtures/fake-engine');
const { isPlayableSample, SampleAudio } = require('../scripts/hub/sample-audio');

/** 1 つの音声の大きさの上限（sample-audio.js の MAX_BYTES） */
const MAX_BYTES = 20 * 1024 * 1024;

/** 取っておく場所（hubDir の samples/ の下。URL の sha256 の頭 32 文字と、URL の拡張子） */
const keptPath = (hubDir, url, extension) =>
  path.join(hubDir, 'samples', `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 32)}${extension}`);
const sampleRequests = (hub, samplePath) => hub.requests.filter((request) => request.path === samplePath).length;

test('isPlayableSample: Mac は WAV と m4a、Windows は WAV だけを鳴らせる（拡張子は大文字と小文字を区別せず、クエリは見ない）。URL がない、読めない、知らない OS は false', () => {
  // [URL, OS, 鳴らせるか]
  const cases = [
    ['https://assets.aivis-project.com/a.wav', 'darwin', true],
    ['https://assets.aivis-project.com/a.m4a', 'darwin', true],
    ['https://assets.aivis-project.com/a.M4A', 'darwin', true],
    ['https://assets.aivis-project.com/a.wav?v=2.m4a', 'win32', true],
    ['https://assets.aivis-project.com/a.wav', 'win32', true],
    ['https://assets.aivis-project.com/a.m4a', 'win32', false],
    ['https://assets.aivis-project.com/a.mp3', 'darwin', false],
    ['https://assets.aivis-project.com/a', 'darwin', false],
    ['https://assets.aivis-project.com/a.wav', 'linux', false],
    ['URL でない.wav', 'darwin', false],
    [null, 'darwin', false],
  ];
  for (const [url, platform, playable] of cases) assert.equal(isPlayableSample(url, platform), playable, `${url} ${platform}`);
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
    ['つながらない', `${await closedUrl()}/samples/a.wav`, false],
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
