/**
 * テストの偽のエンジン（test/fixtures/fake-engine.js）のテスト: OS が選んだポートが、エンジンの表のポートなら選び直し、表の外なら
 * そのまま使うこと（表のポートで待ち受けると、test/fixtures/no-real-engine.js が、偽のエンジンへのつなぎまで止めるため）
 *   node --test test/*.test.js
 *
 * OS が表のポートを選ぶのは、まれにしか起きないので、enginePorts を差し替えて、表のポートを引いた場合を起こす（engine-ports.js の
 * firstPickIsEnginePort() と noPickIsEnginePort()）。選び直す処理そのもののテストは、test/engine-ports.test.js。
 * noPickIsEnginePort() を渡したときは、OS が表のポートを選んでもそのまま使うので、偽のエンジンにはつながない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ENGINES } = require('../scripts/engines/catalog');
const { startFakeEngine, closedUrl } = require('./fixtures/fake-engine');
const { ENGINE_PORTS, firstPickIsEnginePort, noPickIsEnginePort } = require('./fixtures/engine-ports');

/** URL のポート（数） */
const portOf = (url) => Number(new URL(url).port);

test('偽のエンジンが待ち受けないポート（ENGINE_PORTS）は、エンジンの表のポートで、何も渡さないときは、そこで待ち受けない', async (t) => {
  assert.deepEqual([...ENGINE_PORTS], ENGINES.map((engine) => engine.port));
  const engine = await startFakeEngine(t);
  assert.equal(ENGINE_PORTS.has(portOf(engine.url)), false, engine.url);
  assert.equal(ENGINE_PORTS.has(portOf(await closedUrl())), false, 'closedUrl');
});

test('偽のエンジンは、OS が選んだポートが表のポートなら、閉じて選び直し、選び直したポートで応える', async (t) => {
  const enginePorts = firstPickIsEnginePort();
  const engine = await startFakeEngine(t, { enginePorts });
  assert.ok(enginePorts.seen.length >= 2, `選び直した（聞いたポート：${enginePorts.seen}）`);
  assert.equal(engine.url, `http://127.0.0.1:${enginePorts.seen.at(-1)}`);
  assert.equal(ENGINE_PORTS.has(portOf(engine.url)), false, engine.url);
  const response = await fetch(`${engine.url}/version`);
  assert.equal(response.status, 200);
  assert.deepEqual(
    engine.requests.map((request) => request.path),
    ['/version'],
  );
});

test('偽のエンジンは、OS が選んだポートが表の外なら、選び直さずに、そのまま使う', async (t) => {
  const enginePorts = noPickIsEnginePort();
  const engine = await startFakeEngine(t, { enginePorts });
  assert.deepEqual(enginePorts.seen, [portOf(engine.url)]);
});

test('closedUrl も、表のポートを引いたら選び直し、表の外の、何も待ち受けていない URL を返す', async () => {
  const enginePorts = firstPickIsEnginePort();
  const url = await closedUrl(enginePorts);
  assert.ok(enginePorts.seen.length >= 2, `選び直した（聞いたポート：${enginePorts.seen}）`);
  assert.equal(url, `http://127.0.0.1:${enginePorts.seen.at(-1)}`);
  assert.equal(ENGINE_PORTS.has(portOf(url)), false, url);
  await assert.rejects(fetch(`${url}/version`), (error) => error.cause.code === 'ECONNREFUSED');
});
