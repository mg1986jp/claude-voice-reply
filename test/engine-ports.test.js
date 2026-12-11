/**
 * 偽のサーバーを、エンジンの表のポートの外で待ち受けさせる道具（test/fixtures/engine-ports.js）のテスト
 *   npm test
 *
 * OS が表のポートを選ぶのは、まれにしか起きないので、enginePorts を差し替えて、表のポートを引いた場合を起こす
 * （firstPickIsEnginePort() と noPickIsEnginePort()）。本物の表のポート（10101 と 50021）では待ち受けない。
 * noPickIsEnginePort() を渡したときは、OS が表のポートを選んでもそのまま使うので、選ばれたポートにはつながない。
 * 偽のサーバーがどれもこの道具で待ち受けることは、test と .github の下に listen(0) がこの道具のほかにないことで確かめる。
 *
 * テストの中に条件分岐の文や三項演算子は書かない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { ENGINES } = require('../scripts/engines/catalog');
const { ENGINE_PORTS, listenOutsideEnginePorts, firstPickIsEnginePort, noPickIsEnginePort } = require('./fixtures/engine-ports');

const REPO = path.join(__dirname, '..');

/** 「ok」と応える HTTP のサーバー。テストが終わると閉じる */
function okServer(t) {
  const server = http.createServer((req, res) => res.end('ok'));
  t.after(() => server.close());
  return server;
}

/** そのポートに GET して、応えの本文を返す */
async function bodyAt(port) {
  return (await fetch(`http://127.0.0.1:${port}/`)).text();
}

test('避けるポート（ENGINE_PORTS）は、エンジンの表のポートで、本物につながせない道具（no-real-engine.js）も、この一覧を使う', () => {
  assert.deepEqual([...ENGINE_PORTS], ENGINES.map((engine) => engine.port));
  const guard = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'no-real-engine.js'), 'utf8');
  assert.match(guard, /const \{ ENGINE_PORTS \} = require\('\.\/engine-ports'\);/);
});

test('listenOutsideEnginePorts は、OS が選んだポートが表のポートなら、閉じて選び直し、選び直したポートで待ち受ける', async (t) => {
  const server = okServer(t);
  const enginePorts = firstPickIsEnginePort();
  const port = await listenOutsideEnginePorts(server, enginePorts);
  assert.ok(enginePorts.seen.length >= 2, `選び直した（聞いたポート：${enginePorts.seen}）`);
  assert.equal(port, enginePorts.seen.at(-1), '最後に選んだポートを返す');
  assert.equal(server.address().port, port, 'そのポートで待ち受けている');
  assert.equal(ENGINE_PORTS.has(port), false, `表のポートではない（${port}）`);
  assert.equal(await bodyAt(port), 'ok');
});

test('listenOutsideEnginePorts は、OS が選んだポートが表の外なら、選び直さずに、そのまま使う', async (t) => {
  const server = okServer(t);
  const enginePorts = noPickIsEnginePort();
  const port = await listenOutsideEnginePorts(server, enginePorts);
  assert.deepEqual(enginePorts.seen, [port], '1 回だけ選んだ');
  assert.equal(server.address().port, port);
});

test('listenOutsideEnginePorts は、enginePorts を渡さなければ表のポート（ENGINE_PORTS）を避け、node:net のサーバーも待ち受けさせる', async (t) => {
  const server = net.createServer((socket) => socket.end('ok'));
  t.after(() => server.close());
  const port = await listenOutsideEnginePorts(server);
  assert.equal(ENGINE_PORTS.has(port), false, `表のポートではない（${port}）`);
  assert.equal(server.address().address, '127.0.0.1', '手元の PC だけで待ち受ける');
  assert.equal(server.address().port, port);
});

test('偽のサーバーは、どれも listenOutsideEnginePorts で待ち受ける（test と .github の下に、listen(0) はこの道具のほかにない）', () => {
  const files = ['test', '.github'].flatMap((dir) =>
    fs
      .readdirSync(path.join(REPO, dir), { recursive: true })
      .map((name) => path.join(dir, name))
      .filter((name) => /\.(js|ts|tsx)$/.test(name)),
  );
  const listeners = files.filter((name) => /\.listen\(0/.test(fs.readFileSync(path.join(REPO, name), 'utf8'))).map((name) => name.split(path.sep).join('/'));
  assert.deepEqual(listeners, ['test/fixtures/engine-ports.js']);
  // 偽のサーバーが、この道具を読み込んでいる
  for (const name of ['fake-engine.js', 'fake-github.js', 'fake-github-api.js', 'fake-aivishub.js']) {
    assert.match(fs.readFileSync(path.join(REPO, 'test', 'fixtures', name), 'utf8'), /listenOutsideEnginePorts/, name);
  }
});
