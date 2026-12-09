/**
 * コマンドの出力を読む部品（scripts/lib/command-output.js）のテスト: 成功、0 以外で終わる、時間が来て止める、出力が大きすぎる、起動できない
 *   node --test test/*.test.js
 *
 * child_process.spawn を偽物（test/fixtures/fake-spawn.js）に差し替えるので、コマンドは起動しない。
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fake = require('./fixtures/fake-spawn').install();
const { readCommandOutput } = require('../scripts/lib/command-output');

/** 標準出力の長さの上限（command-output.js の MAX_OUTPUT_BYTES と同じ値） */
const MAX_OUTPUT_BYTES = 1024 * 1024;

/** 偽のコマンドの動き: chunks を標準出力に順に書いてから、code で終わる */
const writesThenExits = (chunks, code) => (child) =>
  setImmediate(() => {
    for (const chunk of chunks) child.stdout.write(chunk);
    setImmediate(() => child.finish(code));
  });

/** command を起動して出力を読み、[結果, 起動した偽の子プロセス] を返す */
async function run(behavior, options = { timeoutMs: 1000 }) {
  fake.spawned.length = 0;
  fake.onSpawn = behavior;
  const output = await readCommandOutput('say', ['-v', '?'], options);
  return [output, fake.spawned[0]];
}

test('readCommandOutput() は、コマンドをシェルを通さずに起動し、終了コード 0 で終われば、標準出力を UTF-8 の文字列で返す（文字の途中で分かれて届いても）', async () => {
  const text = Buffer.from('Kyoko  ja_JP  # こんにちは\n');
  const [output, child] = await run(writesThenExits([text.subarray(0, 21), text.subarray(21)], 0));
  assert.equal(output, 'Kyoko  ja_JP  # こんにちは\n');
  assert.deepEqual([child.command, child.args], ['say', ['-v', '?']]);
  assert.deepEqual(child.options.stdio, ['ignore', 'pipe', 'ignore'], '標準入力は閉じ、標準エラー出力は捨てる');
  assert.equal(child.options.windowsHide, true);
  assert.equal(child.options.shell, undefined, 'シェルを通さない');
  assert.equal(child.options.env, process.env, '環境変数を渡さなければ、このプロセスのもの');
  const env = { PATH: '/usr/bin' };
  const [, withEnv] = await run(writesThenExits([], 0), { timeoutMs: 1000, env });
  assert.equal(withEnv.options.env, env);
});

test('readCommandOutput() は、出力が上限（1 MiB）ちょうどなら返し、超えたらコマンドを止めて null を返す', async () => {
  const [full] = await run(writesThenExits([Buffer.alloc(MAX_OUTPUT_BYTES, 'a')], 0));
  assert.equal(full.length, MAX_OUTPUT_BYTES);
  const [over, child] = await run(writesThenExits([Buffer.alloc(MAX_OUTPUT_BYTES, 'a'), Buffer.from('a')], 0));
  assert.equal(over, null);
  assert.deepEqual(child.kills, ['SIGTERM']);
});

test('readCommandOutput() は、0 以外で終わったとき、起動できないとき（error、その場で例外）は null を返す（reject しない）', async () => {
  // [説明, 偽のコマンドの動き]
  const cases = [
    ['0 以外で終わった', writesThenExits(['一覧'], 1)],
    ['起動できない（error）', (child) => setImmediate(() => child.emit('error', new Error('ENOENT: injected by test')))],
    [
      '起動できない（その場で例外）',
      () => {
        throw new Error('EINVAL: injected by test');
      },
    ],
  ];
  for (const [label, behavior] of cases) {
    const [output] = await run(behavior);
    assert.equal(output, null, label);
  }
});

test('readCommandOutput() は、timeoutMs のうちに終わらなければ、コマンドを止めて null を返す', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fake.spawned.length = 0;
  fake.onSpawn = () => {}; // 止められるまで終わらない
  const reading = readCommandOutput('say', ['-v', '?'], { timeoutMs: 10 * 1000 });
  t.mock.timers.tick(10 * 1000 - 1);
  assert.deepEqual(fake.spawned[0].kills, [], '上限の前は止めない');
  t.mock.timers.tick(1);
  assert.equal(await reading, null);
  assert.deepEqual(fake.spawned[0].kills, ['SIGTERM']);
});
