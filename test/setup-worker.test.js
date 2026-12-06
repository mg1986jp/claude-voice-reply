/**
 * エンジンを入れる処理（scripts/setup-worker.js）を実際に起動するテスト: 入れている途中の印、入れる処理の呼び出し、印を作れないとき、
 * replace を付けたときの入れ替え（engines/replacer.js）の呼び出し
 *   node --test test/*.test.js
 *
 * 偽の PC（test/fixtures/fake-setup.js）の上で動かし、fetch の行き先の表は空にする（https://github.com への要求は、
 * 何も待ち受けていないポートに届いて失敗する）。本物の GitHub にはつながず、何も落とさない。
 * 落として入れるところまでの流れは、installer.test.js で確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { closedUrl } = require('./fixtures/fake-engine');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths, readState } = require('../scripts/engines/engine-files');

const WORKER = path.join(__dirname, '..', 'scripts', 'setup-worker.js');
const FAKE_SETUP = path.join(__dirname, 'fixtures', 'fake-setup.js');

const [AIVISSPEECH] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const OLD = h.olderVersion(AIVISSPEECH.version);
// 偽の PC（Intel の Mac）が落とす配布物の名前
const [MAC_X64_FILE] = AIVISSPEECH.assets['darwin-x64'].files;

/** 偽の PC（Intel の Mac）。fetch の行き先の表は空 */
const pcConfig = async (workDir) => ({
  platform: 'darwin',
  arch: 'x64',
  release: 25,
  totalMemory: 64 * 1024 ** 3,
  freeBytes: 500e9,
  tarStatus: 0,
  tarVersion: '',
  routes: {},
  blockedUrl: await closedUrl(),
  spawnLog: path.join(workDir, 'spawn.log'),
  spawnEvent: 'spawn',
});

/** 入れる処理を、偽の PC の上で起動して、終わるのを待つ（args はエンジン名のあとに付ける引数、pc は偽の PC の値を変える） */
async function runWorker(t, dataDir, engineName = 'aivisspeech', { args = [], pc = {} } = {}) {
  const workDir = h.makeWorkDir(t);
  const result = spawnSync(process.execPath, ['--require', FAKE_SETUP, WORKER, engineName, ...args], {
    env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_SETUP: JSON.stringify({ ...(await pcConfig(workDir)), ...pc }) },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(workDir, 'spawn.log')), false, 'tar もエンジンも起動しない');
  return result;
}

const pathsOf = (dataDir) => enginePaths(dataDir, AIVISSPEECH, 'darwin');

test('入っていなければ、入れる処理を動かして結果を state.json に書き、入れている途中の印を消す', async (t) => {
  const dataDir = h.makeWorkDir(t);
  await runWorker(t, dataDir);
  const paths = pathsOf(dataDir);
  const state = readState(paths);
  assert.deepEqual([state.status, state.step], ['failed', 'download']);
  assert.match(state.error, new RegExp(`^${RegExp.escape(MAC_X64_FILE.name)} を落とせなかった（.+）。ネットワークを確かめてから、もう一度入れる。$`));
  assert.deepEqual(fs.readdirSync(paths.base), ['state.json'], '印と途中のファイルは残さない');
});

/** エンジンのフォルダに実行ファイルを置き、state.json に state を書く */
function plantEngine(dataDir, state) {
  const paths = pathsOf(dataDir);
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.executable, '');
  fs.writeFileSync(paths.state, JSON.stringify(state));
  return paths;
}

test('フックが確かめたあとに、ほかの処理が入れ終えていたら、何もせずに終わる', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const done = { status: 'done', version: AIVISSPEECH.version, installDir: pathsOf(dataDir).install };
  const paths = plantEngine(dataDir, done);
  await runWorker(t, dataDir);
  assert.deepEqual(readState(paths), done, '状態を変えない');
  assert.deepEqual(fs.readdirSync(paths.base).sort(), [AIVISSPEECH.version, 'state.json'], '印を残さない');
});

test('前の実行が、展開したフォルダの名前を変えたあと、確かめ終える前に止まっていたら、入れ直す', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const paths = plantEngine(dataDir, { status: 'installing', step: 'start', version: AIVISSPEECH.version });
  await runWorker(t, dataDir);
  const state = readState(paths);
  assert.deepEqual([state.status, state.step], ['failed', 'download'], '入れる処理を動かした（偽の PC では、落とすところで失敗する）');
});

test('ほかのプロセスが入れている途中なら、何もせずに終わる', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const paths = pathsOf(dataDir);
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.lock, `${process.pid}`);
  await runWorker(t, dataDir);
  assert.deepEqual(fs.readdirSync(paths.base), ['install.lock']);
  assert.equal(fs.readFileSync(paths.lock, 'utf8'), `${process.pid}`, 'ほかのプロセスの印は変えない');
});

test('入れている途中の印を作れないときは、そのことを state.json に書く', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const paths = pathsOf(dataDir);
  // 印の場所にフォルダがあると、印を作れず、消すこともできない
  fs.mkdirSync(paths.lock, { recursive: true });
  await runWorker(t, dataDir);
  const { startedAt, updatedAt, finishedAt, error, ...state } = readState(paths);
  assert.deepEqual(state, { engine: 'aivisspeech', version: AIVISSPEECH.version, port: 10101, status: 'failed', step: 'download' });
  assert.match(error, /^入れている途中の印を作れなかった（.+）。データフォルダに書き込めるかを確かめてから、もう一度入れる。$/);
  assert.equal(startedAt, finishedAt);
  assert.equal(updatedAt, finishedAt);
});

test('データフォルダが渡されないとき、表にないエンジンのとき、状態も書けないときは、何もせずに終了コード 0 で終わる', async (t) => {
  const noData = await runWorker(t, '');
  assert.equal(noData.stdout, '');
  const dataDir = h.makeWorkDir(t);
  await runWorker(t, dataDir, 'unknown');
  assert.deepEqual(fs.readdirSync(dataDir), [], '表にないエンジン');
  // エンジンのフォルダの場所にファイルがあると、印も状態も書けない
  fs.mkdirSync(path.join(dataDir, 'engines'));
  fs.writeFileSync(pathsOf(dataDir).base, '');
  await runWorker(t, dataDir);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'engines')), ['aivisspeech']);
});

test('replace を付けると、入れ替えを行う（入れ替えの結果は replace.json に書き、古い版はそのまま残して、印を消す）', async (t) => {
  const dataDir = h.makeWorkDir(t);
  const old = { ...AIVISSPEECH, version: OLD };
  const oldPaths = enginePaths(dataDir, old, 'darwin');
  fs.mkdirSync(oldPaths.install, { recursive: true });
  fs.writeFileSync(oldPaths.executable, '');
  const oldState = { status: 'done', version: OLD, installDir: oldPaths.install };
  fs.writeFileSync(oldPaths.state, JSON.stringify(oldState));
  await runWorker(t, dataDir, 'aivisspeech', { args: ['replace'], pc: { tarVersion: 'bsdtar 3.5.3 - libarchive 3.7.4 liblzma/5.4.3' } });
  const replaced = readState({ state: oldPaths.replaceState });
  assert.deepEqual([replaced.status, replaced.step, replaced.version, replaced.from, replaced.failures], ['failed', 'download', AIVISSPEECH.version, OLD, 1], '偽の PC では、落とすところで失敗する');
  assert.deepEqual(readState(oldPaths), oldState, 'state.json は古い版のまま');
  assert.deepEqual(fs.readdirSync(oldPaths.base).sort(), [OLD, 'replace.json', 'state.json'], '古い版を残し、印と途中のファイルは残さない');
});
