/**
 * テスト用: 本物の読み上げエンジンのポートと、偽のサーバーをそのポートの外で待ち受けさせる道具
 *
 *   ENGINE_PORTS  エンジンの表（scripts/engines/catalog.js）のポート（AivisSpeech Engine の 10101、VOICEVOX ENGINE の 50021）。
 *                 no-real-engine.js が、手元の PC のこのポートへのつなぎを止め、偽のサーバーは、このポートでは待ち受けない
 *   listenOutsideEnginePorts(server, enginePorts)  server（node:http か node:net のサーバー）を、127.0.0.1 の、OS が選んだ空いている
 *                 ポートで待ち受けさせ、そのポートを返す。選ばれたポートが enginePorts（has(port) を持つもの。初期値は ENGINE_PORTS）に
 *                 入っていれば、閉じて選び直す
 *   firstPickIsEnginePort()  1 回目に OS が選んだポートを、表のポートだったことにする enginePorts（2 回目からは ENGINE_PORTS で決める）
 *   noPickIsEnginePort()     どのポートも、表の外だったことにする enginePorts。OS が本物の表のポート（50021 など）を選んでも、そのまま使うので、
 *                 これを渡したテストは、選ばれたポートにつながない（つなぐと no-real-engine.js に止められて落ちる）
 *                 どちらも、聞かれたポートを、聞かれた順に seen に入れる。OS が表のポートを選ぶのは、まれにしか起きないので、
 *                 表のポートを引いた場合を起こすテストが、enginePorts の代わりに渡す（本物の 10101 と 50021 では待ち受けずに確かめるため）
 *
 * OS が選ぶポートの範囲（Mac と Windows では 49152〜65535）には、表のポート（VOICEVOX ENGINE の 50021）が入る。そこで待ち受けると、
 * no-real-engine.js が、偽のサーバーへのつなぎまで、本物のエンジンへのつなぎとして止めてしまう（2026-12-11 に、CI で偽の GitHub と
 * 偽の GitHub の API が 50021 を引いて落ちた。issue #74）。偽のサーバー（fake-engine.js、fake-github.js、fake-github-api.js、
 * fake-aivishub.js）は、どれもここで待ち受ける
 */
'use strict';

const { once } = require('node:events');
const { ENGINES } = require('../../scripts/engines/catalog');

const ENGINE_PORTS = new Set(ENGINES.map((engine) => engine.port));

/** 上の説明のとおり */
async function listenOutsideEnginePorts(server, enginePorts = ENGINE_PORTS) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const next = {
    true: async () => {
      server.close();
      await once(server, 'close');
      return listenOutsideEnginePorts(server, enginePorts);
    },
    false: async () => port,
  };
  return next[String(enginePorts.has(port))]();
}

/** 上の説明のとおり */
function firstPickIsEnginePort() {
  const seen = [];
  return { seen, has: (port) => seen.push(port) === 1 || ENGINE_PORTS.has(port) };
}

/** 上の説明のとおり */
function noPickIsEnginePort() {
  const seen = [];
  return { seen, has: (port) => seen.push(port) === 0 };
}

module.exports = { ENGINE_PORTS, listenOutsideEnginePorts, firstPickIsEnginePort, noPickIsEnginePort };
