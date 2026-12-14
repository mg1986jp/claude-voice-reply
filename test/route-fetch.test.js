/**
 * テストで fetch の行き先を差し替える道具（test/fixtures/route-fetch.js）のテスト: 表にある行き先に届けること、表にない行き先と
 * unreachableUrl() は、どこにもつながずに、本物の fetch と同じ形の、つながらない例外にすること、差し替えた fetch を次のテストに残さないこと
 *   npm test
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { startFakeEngine } = require('./fixtures/fake-engine');
const { ENGINE_PORTS, listenOutsideEnginePorts } = require('./fixtures/engine-ports');
const { routedFetch, unreachableUrl } = require('./fixtures/route-fetch');

/** 要求が投げた例外の形（stack のほかのすべて） */
async function refusalOf(request) {
  const error = await request.then(assert.fail, (err) => err);
  const { cause } = error;
  return {
    type: Object.getPrototypeOf(error),
    message: error.message,
    keys: Reflect.ownKeys(error),
    cause: { type: Object.getPrototypeOf(cause), message: cause.message, keys: Reflect.ownKeys(cause), values: { ...cause } },
  };
}

/**
 * 何も待ち受けていないポート（エンジンの表の外）。つないだ側のソケットに持たせておくので、テストが終わるまで、ほかのプロセスの
 * サーバーに取られない
 */
async function portWithoutServer(t) {
  const server = net.createServer();
  const client = net.connect(await listenOutsideEnginePorts(server), '127.0.0.1');
  t.after(() => {
    client.destroy();
    server.close();
  });
  await once(client, 'connect');
  const ports = { true: () => portWithoutServer(t), false: () => client.localPort };
  return ports[String(ENGINE_PORTS.has(client.localPort))]();
}

test('routedFetch は、表にある origin への要求を、path とクエリと options をそのままに、表の行き先に届ける。表は、途中で書き換えてよい', async (t) => {
  const engine = await startFakeEngine(t);
  const routes = {};
  const routed = routedFetch(routes);
  await assert.rejects(routed('https://engine.example/version'), TypeError, '表に入れる前');
  routes['https://engine.example'] = engine.url;
  assert.equal((await routed('https://engine.example/audio_query?text=a&speaker=1', { method: 'POST', body: '{"a":1}' })).status, 200);
  assert.deepEqual(engine.requests, [{ method: 'POST', path: '/audio_query', n: 1, speaker: '1', text: 'a', query: { a: 1 } }]);
});

test('routedFetch は、表にない origin への要求を、本物の fetch が、何も待ち受けていないポートにつなごうとしたときと同じ形の例外にする', async (t) => {
  const url = `http://127.0.0.1:${await portWithoutServer(t)}/version`;
  const real = await refusalOf(fetch(url));
  assert.equal(real.cause.values.code, 'ECONNREFUSED', '比べる相手は、本物の、つながらない例外');
  assert.deepEqual(await refusalOf(routedFetch({})(url)), real);
});

test('表にない origin と unreachableUrl() への要求は、どこにもつながずに、つながらない例外にする。unreachableUrl() のほかへの要求は、そのまま送る', async (t) => {
  const engine = await startFakeEngine(t);
  const unreachable = unreachableUrl(t);
  const connect = t.mock.method(net.Socket.prototype, 'connect');
  // [説明, 要求, 例外の cause の文]
  const cases = [
    ['表にない https', () => routedFetch({})('https://github.com/a'), 'connect ECONNREFUSED 127.0.0.1:443'],
    ['表にない http', () => routedFetch({})('http://github.com/a'), 'connect ECONNREFUSED 127.0.0.1:80'],
    ['unreachableUrl()', () => fetch(`${unreachable}/version`), `connect ECONNREFUSED ${new URL(unreachable).host}`],
  ];
  for (const [label, request, message] of cases) assert.equal((await refusalOf(request())).cause.message, message, label);
  assert.equal(connect.mock.callCount(), 0, 'どこにもつながない');
  assert.equal((await fetch(`${engine.url}/version`)).status, 200);
  assert.equal(connect.mock.callCount(), 1, '偽のエンジンにはつなぐ');
});

test('1 つのテストの中で unreachableUrl() を何回呼んでも、そのテストの間はつながらない例外にし、テストが終わると fetch は本物に戻る', async (t) => {
  const realFetch = globalThis.fetch;
  for (const times of [1, 2, 3]) {
    const label = `${times} 回、呼ぶ`;
    await t.test(label, async (child) => {
      const urls = Array.from({ length: times }, () => unreachableUrl(child));
      for (const url of urls) assert.equal((await refusalOf(fetch(url))).cause.message, `connect ECONNREFUSED ${new URL(url).host}`);
    });
    assert.equal(globalThis.fetch, realFetch, label);
  }
});
