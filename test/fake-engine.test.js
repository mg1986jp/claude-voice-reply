/**
 * テストの偽のエンジン（test/fixtures/fake-engine.js）のテスト: OS が選んだポートが、エンジンの表のポートなら選び直し、表の外なら
 * そのまま使うこと（表のポートで待ち受けると、test/fixtures/no-real-engine.js が、偽のエンジンへのつなぎまで止めるため）と、
 * 声のモデルの一覧と、消す要求の応え（本物の AivisSpeech Engine 1.3.1 と同じ形。scripts/hub/old-voices.js の頭の説明）
 *   npm test
 *
 * OS が表のポートを選ぶのは、まれにしか起きないので、enginePorts を差し替えて、表のポートを引いた場合を起こす（engine-ports.js の
 * firstPickIsEnginePort() と noPickIsEnginePort()）。選び直す処理そのもののテストは、test/engine-ports.test.js。
 * noPickIsEnginePort() を渡したときは、OS が表のポートを選んでもそのまま使うので、偽のエンジンにはつながない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ENGINES } = require('../scripts/engines/catalog');
const { startFakeEngine, uninstallPath } = require('./fixtures/fake-engine');
const { ENGINE_PORTS, firstPickIsEnginePort, noPickIsEnginePort } = require('./fixtures/engine-ports');

/** URL のポート（数） */
const portOf = (url) => Number(new URL(url).port);

test('偽のエンジンが待ち受けないポート（ENGINE_PORTS）は、エンジンの表のポートで、何も渡さないときは、そこで待ち受けない', async (t) => {
  assert.deepEqual([...ENGINE_PORTS], ENGINES.map((engine) => engine.port));
  const engine = await startFakeEngine(t);
  assert.equal(ENGINE_PORTS.has(portOf(engine.url)), false, engine.url);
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

test('偽のエンジンは、入っているモデルと、読み込んであるかを返し、消す要求で、そのモデルと話者を消す（入っていなければ 404）', async (t) => {
  const speakers = [
    { name: 'まお', speaker_uuid: 'sp-mao', styles: [{ name: 'ノーマル', id: 1 }] },
    { name: '花', speaker_uuid: 'sp-hana', styles: [{ name: 'ノーマル', id: 2 }, { name: 'ささやき', id: 3 }] },
  ];
  const models = [{ uuid: 'm-mao', speakerUuid: 'sp-mao', isDefault: true }, { uuid: 'm-hana', speakerUuid: 'sp-hana' }];
  const engine = await startFakeEngine(t, { speakers, models });
  const list = async () => (await fetch(`${engine.url}/aivm_models`)).json();
  const infoOf = (speakerUuid, isLoaded, isDefault) => ({ is_loaded: isLoaded, is_default_model: isDefault, speakers: [{ speaker: { speaker_uuid: speakerUuid } }] });
  await fetch(`${engine.url}/initialize_speaker?speaker=3`, { method: 'POST' });
  assert.deepEqual(await list(), { 'm-mao': infoOf('sp-mao', false, true), 'm-hana': infoOf('sp-hana', true, false) });

  const uninstall = async () => (await fetch(`${engine.url}${uninstallPath('m-hana')}`, { method: 'DELETE' })).status;
  assert.deepEqual([await uninstall(), await uninstall()], [204, 404], '2 回目は、もう入っていない');
  assert.deepEqual(await list(), { 'm-mao': infoOf('sp-mao', false, true) });
  assert.deepEqual(await (await fetch(`${engine.url}/speakers`)).json(), [speakers[0]]);
  assert.deepEqual(engine.models, [models[0]]);
  assert.deepEqual(engine.requests.at(1), { method: 'GET', path: '/aivm_models', n: 1, speaker: null, text: null, query: null });
});
