/**
 * 本物の読み上げエンジンと AivisHub につながせない道具（test/fixtures/no-real-engine.js）のテスト
 *   npm test
 *
 * 子の node に、どこにもつながせない偽物（test/fixtures/connect-stub.js）を先に読み込ませてから、道具を読み込ませる。道具が止めたつなぎは
 * 道具の記録（REAL_ENGINE_LOG）に、道具が通したつなぎは偽物の記録（CONNECT_STUB_LOG）に書かれ、どちらも外にはつながない
 * （道具が止め損なっても、本物の AivisHub やエンジンに何も届かない）。子の記録は、このテストの一時フォルダに書く（test/run.js の記録には
 * 書かないので、このテストが test/run.js を失敗にすることはない）。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');

const CONNECT_STUB = path.join(__dirname, 'fixtures', 'connect-stub.js');
const NO_REAL_ENGINE = path.join(__dirname, 'fixtures', 'no-real-engine.js');

/** 子の node で、urls に fetch し、それぞれの失敗の code（つながったら「つながった」）を JSON で書く */
const FETCH_ALL = `
const urls = JSON.parse(process.env.URLS);
Promise.all(urls.map((url) => fetch(url).then(() => 'つながった', (error) => error.cause?.code ?? error.code)))
  .then((codes) => console.log(JSON.stringify(codes)));
`;

/** 記録のファイルの行（どこにも書かれていなければ空） */
const linesOf = (file) => h.lookup({ true: () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) }, String(fs.existsSync(file)), () => [])();
/** 記録の 1 行の、つなごうとした先（後ろのプロセスの名前を除く） */
const targetOf = (line) => line.split('  ')[0];

test('AivisHub の本物の場所（aivis-project.com とその下のホスト）と、手元の PC の本物のエンジンのポートへのつなぎは止めて記録し、ほかは止めない', (t) => {
  const dir = h.makeWorkDir(t);
  const guardLog = path.join(dir, 'real-engine.log');
  const stubLog = path.join(dir, 'connect-stub.log');
  // [URL, 道具が止めるか]
  const cases = [
    ['https://api.aivis-project.com/v1/aivm-models/search?limit=30&page=1', true],
    ['https://assets.aivis-project.com/samples/a.wav', true],
    ['https://HUB.Aivis-Project.com/aivm-models/x', true],
    ['https://aivis-project.com/', true],
    ['http://127.0.0.1:10101/version', true],
    ['http://localhost:50021/version', true],
    ['https://evil-aivis-project.com/', false],
    ['https://example.invalid/', false],
    ['http://127.0.0.1:10102/version', false],
  ];
  const result = spawnSync(process.execPath, ['--require', CONNECT_STUB, '--require', NO_REAL_ENGINE, '-e', FETCH_ALL], {
    env: { ...h.envWithoutVoiceReply(), NODE_OPTIONS: '', REAL_ENGINE_LOG: guardLog, CONNECT_STUB_LOG: stubLog, URLS: JSON.stringify(cases.map(([url]) => url)) },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), cases.map(() => 'ECONNREFUSED'), 'どれもつながらない');
  const host = (url) => `${new URL(url).hostname}:${new URL(url).port || 443}`;
  assert.deepEqual(linesOf(guardLog).map(targetOf), cases.filter(([, blocked]) => blocked).map(([url]) => host(url)), '道具が止めて、記録に書いた');
  assert.deepEqual(linesOf(stubLog), cases.filter(([, blocked]) => !blocked).map(([url]) => host(url)), '道具が止めずに通した（偽物が受けて、外にはつながない）');
  assert.match(linesOf(guardLog)[0], /^api\.aivis-project\.com:443 {2}node（pid \d+）$/, 'つなごうとした先と、プロセスの名前と pid');
});
