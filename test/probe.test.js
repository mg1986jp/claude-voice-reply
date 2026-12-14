/**
 * エンジンのポートで、何が動いているかを見る処理（scripts/engines/probe.js）のテスト
 *   npm test
 *
 * エンジンは、テストの中で動く偽のエンジン（test/fixtures/fake-engine.js）を使う。本物のエンジンにはつながない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PortState, engineUrl, probeEngine } = require('../scripts/engines/probe');
const { startFakeEngine, hold, AIVISSPEECH_UUID } = require('./fixtures/fake-engine');
const { unreachableUrl } = require('./fixtures/route-fetch');

/** url で待ち受けている、uuid のエンジン（表のエンジンのうち、probeEngine が使う値だけ） */
const engineAt = (url, uuid = AIVISSPEECH_UUID) => ({ port: Number(new URL(url).port), uuid });

/** /engine_manifest に、status と本文で応える */
const manifest = (status, body) => ({ res }) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(body);

test('engineUrl は、自分の PC の、表のポートの URL を返す', () => {
  assert.equal(engineUrl({ port: 10101 }), 'http://127.0.0.1:10101');
});

test('probeEngine は、/engine_manifest の uuid が表と同じなら RUNNING、違えば OTHER を返す', async (t) => {
  const engine = await startFakeEngine(t);
  assert.equal(await probeEngine(engineAt(engine.url)), PortState.RUNNING);
  assert.equal(await probeEngine(engineAt(engine.url, '074fc39e-678b-4c13-8916-ffca8d505d1d')), PortState.OTHER);
  assert.equal(engine.count('/engine_manifest'), 2);
});

test('probeEngine は、2xx でない、JSON でない、null のときも OTHER を返す（ほかのものがポートを使っている）', async (t) => {
  // [説明, /engine_manifest の応え]
  const cases = [
    ['2xx でない（uuid が同じでも）', manifest(500, JSON.stringify({ uuid: AIVISSPEECH_UUID }))],
    ['JSON でない', manifest(200, '<html></html>')],
    ['null', manifest(200, 'null')],
  ];
  for (const [label, answer] of cases) {
    const engine = await startFakeEngine(t, { plan: { '/engine_manifest': { other: answer } } });
    assert.equal(await probeEngine(engineAt(engine.url)), PortState.OTHER, label);
  }
});

test('probeEngine は、つながらないとき、時間内に応答がないときは NONE を返す', async (t) => {
  assert.equal(await probeEngine(engineAt(unreachableUrl(t))), PortState.NONE, 'つながらない');
  const engine = await startFakeEngine(t, { plan: { '/engine_manifest': { other: hold } } });
  assert.equal(await probeEngine(engineAt(engine.url), 100), PortState.NONE, '応答がない');
});

test('probeEngine は、本文を読み終える前に時間が来たときは OTHER を返す', async (t) => {
  const partial = ({ res }) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"uu');
  };
  const engine = await startFakeEngine(t, { plan: { '/engine_manifest': { other: partial } } });
  assert.equal(await probeEngine(engineAt(engine.url), 200), PortState.OTHER);
});
