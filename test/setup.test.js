/**
 * /voice-reply:setup のフック（scripts/setup.js）を実際に起動するテスト: 引数の読み方、一覧・説明・進み具合、入れ始める前の確かめと、入れる処理の起動
 *   npm test
 *
 * フックは、偽の PC（test/fixtures/fake-setup.js）の上で動かす。OS、CPU、ディスクの空き、メモリ、tar --version は偽物にし、
 * fetch の行き先は差し替える（エンジンのポートへの要求は、テストの中で動く偽のエンジンに届くか、つながらない例外になる）。
 * 入れる処理（setup-worker.js）は起動せず、起動を頼まれたこと（コマンド、引数、options）を書き留めるだけにする（本物は何も落とさない）。
 * mod の形（setup.js mod （命令））も、同じ偽の PC の上で起動し、返す 1 行の JSON を確かめる。
 * フックが問い合わせる偽のエンジンが応えられるよう、フックは spawnSync ではなく、待たずに起動する。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const h = require('./helpers');
const { startFakeEngine } = require('./fixtures/fake-engine');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths, readState, runnableEngine, isReplacing } = require('../scripts/engines/engine-files');
const { assetFor, findProblems } = require('../scripts/engines/installer');
const { PortState } = require('../scripts/engines/probe');
const { canAutoStart } = require('../scripts/engines/keeper-client');
const { readReplaceState, retryAt } = require('../scripts/engines/replacer');
const text = require('../scripts/engines/setup-text');

const SETUP = path.join(__dirname, '..', 'scripts', 'setup.js');
const WORKER = path.join(__dirname, '..', 'scripts', 'setup-worker.js');
const FAKE_SETUP = path.join(__dirname, 'fixtures', 'fake-setup.js');
const STDOUT_THROWS = path.join(__dirname, 'fixtures', 'stdout-throws.js');
const KEEPER_READY = path.join(__dirname, 'fixtures', 'keeper-ready.js');
const RACE_FILES = path.join(__dirname, 'fixtures', 'race-files.js');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
/** 利用者が起動した AivisSpeech Engine がポートで動いているときの install の文（古い版が入っているときだけ、止めてから入れ替える行を足す） */
const FOUND_RUNNING = 'AivisSpeech Engine は、もうポート 10101 で動いている。それを使うので、何も入れなかった。';
const STOP_THEN_REPLACE = `  止めてから、もう一度 install を打てば ${AIVISSPEECH.version} に入れ替える`;
const AIVIS_AFTER = `  ${AIVISSPEECH.afterInstall[0]}`;
const VOICEVOX_UUID = VOICEVOX.uuid;
const MAC_TAR = 'bsdtar 3.5.3 - libarchive 3.7.4 zlib/1.2.12 liblzma/5.4.3 bz2lib/1.0.8\n';

/** 偽の PC の初期値（Intel の Mac、macOS 26、空き 500 GB、メモリ 64 GB） */
const PC = { platform: 'darwin', arch: 'x64', release: 25, totalMemory: 64 * 1024 ** 3, home: '/Users/user', freeBytes: 500e9, tarStatus: 0, tarVersion: MAC_TAR, routes: {}, spawnEvent: 'spawn' };
/** 偽の PC の初期値の、setup-text.js の machine */
const MACHINE = { platform: 'darwin', platformName: 'Mac', arch: 'x64', freeBytes: 500e9, totalMemory: 64 * 1024 ** 3, home: '/Users/user', env: {} };

/** node を起動して、終わるのを待つ（標準入力に input を書く） */
async function runNode(args, { env, input }) {
  const child = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  child.stdin.end(input);
  const [status] = await once(child, 'close');
  return { status, stdout, stderr };
}

/** フックの入力（JSON の文字列）。fields で command_args などを足す */
const inputWith = (fields) => JSON.stringify({ hook_event_name: 'UserPromptExpansion', command_name: 'voice-reply:setup', ...fields });

/**
 * フックを、偽の PC の上で起動する
 * @param {object} options
 *   input     フックの入力（初期値は、引数なし）
 *   pc        偽の PC の値を変える（PC に足す）
 *   dataDir   データフォルダ（初期値は、まだないフォルダ）
 *   fixtures  一緒に読み込む道具
 *   env       フックに足す環境変数（VOICE_REPLY_ の環境変数は、ほかには受け継がない）
 *   args      setup.js に渡す引数（mod の形では、mod と命令とエンジン名）
 */
async function runSetup(t, { input = inputWith({ command_args: '' }), pc = {}, dataDir, fixtures = [], env = {}, args = [] } = {}) {
  const workDir = h.makeWorkDir(t);
  const spawnLog = path.join(workDir, 'spawn.log');
  fs.writeFileSync(spawnLog, '');
  const config = { ...PC, spawnLog, ...pc };
  const result = await runNode(['--require', FAKE_SETUP, ...fixtures.flatMap((fixture) => ['--require', fixture]), SETUP, ...args], {
    env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_SETUP: JSON.stringify(config), ...env },
    input,
  });
  /** 起動を頼まれた子プロセス */
  result.spawned = fs
    .readFileSync(spawnLog, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
  return result;
}

/** Claude に伝える文（コードブロックの中身） */
function messageOf(result) {
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  const prefix = 'voice-reply の setup の結果:\n\n```text\n';
  assert.ok(context.startsWith(prefix), context);
  assert.ok(context.endsWith('\n```'), context);
  return context.slice(prefix.length, -'\n```'.length);
}

/**
 * テストの中で組み立てる、エンジンの様子（setup.js が集めるものと同じ形）。
 * 自動で起動できるか（autoStart）は、setup.js と同じく canAutoStart() で決める（Mac として動かすので、ソケットのパスの長さは、
 * テストを流している PC の一時フォルダで変わる。setup.js は VOICE_REPLY_ の環境変数を受け継がずに動く）。
 * 起動する版と入れ替えの様子（current、replacing、replace、replaceRetryAt）も、setup.js と同じく、データフォルダのファイルから読む
 */
const viewOf = (engine, dataDir, fields = {}) => {
  const paths = enginePaths(dataDir, engine, 'darwin');
  const replace = readReplaceState(paths);
  return {
    engine,
    paths,
    asset: assetFor(engine, 'darwin', 'x64'),
    installing: false,
    installed: false,
    current: runnableEngine(engine, paths),
    replacing: isReplacing(paths),
    replace,
    replaceRetryAt: retryAt(replace),
    state: null,
    port: PortState.NONE,
    keeper: null,
    autoStart: canAutoStart(engine, paths, {}),
    customUrl: false,
    record: null,
    idleMinutes: engine.idleMinutes,
    startArgs: engine.args,
    ...fields,
  };
};

/** データフォルダ（まだないフォルダ） */
const newDataDir = (t) => path.join(h.makeWorkDir(t), 'data');

/** エンジンのフォルダに実行ファイルを置き、state.json に state を書く */
function plantEngine(dataDir, engine, state) {
  const paths = enginePaths(dataDir, engine, 'darwin');
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.executable, '');
  fs.writeFileSync(paths.state, JSON.stringify(state));
  return paths;
}

/** エンジンが入っていることにする（実行ファイルを置き、表の版をその場所に入れて確かめ終えたことを state.json に書く） */
const plantInstalled = (dataDir, engine) =>
  plantEngine(dataDir, engine, { status: 'done', version: engine.version, installDir: enginePaths(dataDir, engine, 'darwin').install });

test('引数なしでは一覧、status では進み具合、エンジン名では説明を出し、何も落とさない。データフォルダがなければ作る', async (t) => {
  // [説明, 引数, 期待する文]
  const cases = [
    ['一覧', '', (dataDir) => text.listText(ENGINES.map((engine) => viewOf(engine, dataDir)), MACHINE)],
    ['進み具合', 'status', (dataDir) => text.statusText(ENGINES.map((engine) => viewOf(engine, dataDir)), MACHINE)],
    ['説明', 'aivisspeech', (dataDir) => text.describeText(viewOf(AIVISSPEECH, dataDir), MACHINE)],
    ['説明（大文字と前後の空白があってもよい）', '  VoiceVox ', (dataDir) => text.describeText(viewOf(VOICEVOX, dataDir), MACHINE)],
  ];
  for (const [label, args, expected] of cases) {
    const dataDir = newDataDir(t);
    const result = await runSetup(t, { input: inputWith({ command_args: args }), dataDir });
    assert.equal(messageOf(result), expected(dataDir), label);
    assert.deepEqual(result.spawned, [], `${label}: 入れる処理は起動しない`);
    assert.deepEqual(fs.readdirSync(dataDir), [], `${label}: データフォルダを作り、何も書かない`);
  }
});

test('フックの入力が使えないときは、引数なしとして一覧を出す', async (t) => {
  for (const input of [inputWith({}), inputWith({ command_args: 1 }), 'null', '{']) {
    const dataDir = newDataDir(t);
    const result = await runSetup(t, { input, dataDir });
    assert.equal(messageOf(result), text.listText(ENGINES.map((engine) => viewOf(engine, dataDir)), MACHINE), input);
  }
});

test('使えない引数では、使える形を出す', async (t) => {
  for (const args of ['foo', 'aivisspeech start', 'aivisspeech install now', 'status aivisspeech', ' Foo  Bar ']) {
    const result = await runSetup(t, { input: inputWith({ command_args: args }), dataDir: newDataDir(t) });
    assert.equal(messageOf(result), text.usageText(args.trim(), ENGINES), args);
  }
});

test('データフォルダが渡されないとき、Mac と Windows 以外の OS では、使えなかったことを伝える', async (t) => {
  assert.equal(messageOf(await runSetup(t, { dataDir: '' })), 'voice-reply の setup を使えなかった（Claude Code からプラグインのデータフォルダが渡されなかった）。');
  assert.equal(
    messageOf(await runSetup(t, { dataDir: newDataDir(t), pc: { platform: 'linux' } })),
    'voice-reply の setup は、Mac と Windows でだけ使える（読み上げも Mac と Windows でだけ動く）。',
  );
});

test('一覧は、エンジンのポートで動いているもの、入っているか、setup の状態を集めて出す', async (t) => {
  const dataDir = newDataDir(t);
  const engine = await startFakeEngine(t);
  const state = readState(plantInstalled(dataDir, VOICEVOX));
  const result = await runSetup(t, { dataDir, pc: { routes: { 'http://127.0.0.1:10101': engine.url }, freeBytes: null } });
  const views = [viewOf(AIVISSPEECH, dataDir, { port: PortState.RUNNING }), viewOf(VOICEVOX, dataDir, { installed: true, state })];
  assert.equal(messageOf(result), text.listText(views, { ...MACHINE, freeBytes: null }));
});

test('実行ファイルがあっても、確かめ終える前に止まったエンジンは、一覧で入っていないと出し、install で入れ直す', async (t) => {
  const dataDir = newDataDir(t);
  // 展開したフォルダの名前を変えたあと、確かめ終える前に、入れる処理が止まった（PC が落ちたなど）
  const state = readState(plantEngine(dataDir, AIVISSPEECH, { status: 'installing', step: 'start', version: AIVISSPEECH.version }));
  const list = await runSetup(t, { dataDir });
  const views = [viewOf(AIVISSPEECH, dataDir, { state }), viewOf(VOICEVOX, dataDir)];
  assert.equal(messageOf(list), text.listText(views, MACHINE));
  const install = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir });
  assert.equal(messageOf(install), text.installStartedText(AIVISSPEECH));
  assert.deepEqual(
    install.spawned.map((child) => child.args),
    [[WORKER, 'aivisspeech']],
  );
});

test('install は、前提を確かめてから、入れる処理をフックから切り離して起動し、入れ始めたことを伝える', async (t) => {
  const dataDir = newDataDir(t);
  const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir });
  assert.equal(messageOf(result), text.installStartedText(AIVISSPEECH));
  assert.deepEqual(result.spawned, [
    { command: process.execPath, args: [WORKER, 'aivisspeech'], options: { cwd: dataDir, detached: true, stdio: 'ignore', windowsHide: true } },
  ]);
});

test('install は、入れる処理を起動できなかったら、そのことを伝える', async (t) => {
  const result = await runSetup(t, { input: inputWith({ command_args: 'voicevox install' }), dataDir: newDataDir(t), pc: { spawnEvent: 'error' } });
  assert.equal(messageOf(result), 'VOICEVOX ENGINE を入れる処理を起動できなかった（spawn EAGAIN: injected by test）。何も落としていない。');
});

test('install は、入れている途中、もう入っている、もう動いている、ポートがふさがっているときは、入れる処理を起動しない', async (t) => {
  const running = await startFakeEngine(t);
  const other = await startFakeEngine(t, { uuid: VOICEVOX_UUID });
  // [説明, データフォルダを用意する関数, 偽の PC, 期待する文]
  const cases = [
    [
      '入れている途中（印の pid のプロセスが動いている）',
      (dataDir) => {
        const paths = enginePaths(dataDir, AIVISSPEECH, 'darwin');
        fs.mkdirSync(paths.base, { recursive: true });
        fs.writeFileSync(paths.lock, `${process.pid}`);
      },
      {},
      () => text.alreadyInstallingText(AIVISSPEECH),
    ],
    [
      'もう入っている（ポートで動いているものがあっても、入っていると知らせる）',
      (dataDir) => plantInstalled(dataDir, AIVISSPEECH),
      { routes: { 'http://127.0.0.1:10101': other.url } },
      (dataDir) => text.installedText(viewOf(AIVISSPEECH, dataDir, { installed: true, port: PortState.OTHER }), MACHINE),
    ],
    ['もう動いている（アプリなど。古い版は入っていないので、入れ替えの行は出さない）', () => {}, { routes: { 'http://127.0.0.1:10101': running.url } }, () => [FOUND_RUNNING, AIVIS_AFTER].join('\n')],
    ['ポートをほかのものが使っている', () => {}, { routes: { 'http://127.0.0.1:10101': other.url } }, () => text.portBusyText(AIVISSPEECH)],
  ];
  for (const [label, prepare, pc, expected] of cases) {
    const dataDir = newDataDir(t);
    prepare(dataDir);
    const before = readState(enginePaths(dataDir, AIVISSPEECH, 'darwin'));
    const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir, pc });
    assert.equal(messageOf(result), expected(dataDir), label);
    assert.deepEqual(result.spawned, [], `${label}: 入れる処理は起動しない`);
    assert.deepEqual(readState(enginePaths(dataDir, AIVISSPEECH, 'darwin')), before, `${label}: 状態は変えない`);
  }
});

test('install は、前提が足りないときは、何が足りないかと、どうすればよいかを出して、入れる処理を起動しない', async (t) => {
  // [説明, 偽の PC, findProblems に渡るはずの、この PC のこと]
  const cases = [
    ['OS が古く、空きが足りず、tar で 7z を展開できない', { release: 21, freeBytes: 1e9, tarVersion: 'bsdtar 3.7.2 - libarchive 3.7.2 zlib/1.2.13' }, { release: 21, freeBytes: 1e9, canExtract: false }],
    ['空きを確かめられない（古い Node）', { freeBytes: null }, { release: 25, freeBytes: null, canExtract: true }],
    ['tar --version が失敗する', { tarStatus: 1 }, { release: 25, freeBytes: 500e9, canExtract: false }],
    ['配布物がない', { arch: 'ia32' }, { arch: 'ia32', release: 25, freeBytes: 500e9, canExtract: true }],
  ];
  for (const [label, pc, facts] of cases) {
    const dataDir = newDataDir(t);
    const result = await runSetup(t, { input: inputWith({ command_args: 'voicevox install' }), dataDir, pc });
    const problems = findProblems(VOICEVOX, enginePaths(dataDir, VOICEVOX, 'darwin'), { platform: 'darwin', arch: 'x64', ...facts });
    assert.ok(problems.length > 0, label);
    assert.equal(messageOf(result), text.problemsText(VOICEVOX, problems), label);
    assert.deepEqual(result.spawned, [], label);
  }
});

/** 古い版の AivisSpeech Engine（表の版から作る。表の版を上げても、表の版より古い関係が保たれる） */
const OLD_AIVIS = { ...AIVISSPEECH, version: h.olderVersion(AIVISSPEECH.version) };
/** 古い版を入れて確かめ終えたことにする（プラグインを更新して、表の版が上がったとき） */
const plantOld = (dataDir) => plantEngine(dataDir, OLD_AIVIS, { status: 'done', version: OLD_AIVIS.version, installDir: enginePaths(dataDir, OLD_AIVIS, 'darwin').install });
/** 起動を頼まれた子プロセスの、コマンド、引数、作業中のフォルダ、切り離すか */
const spawnedOf = (result) => result.spawned.map((child) => [child.command, child.args, child.options.cwd, child.options.detached]);

test('一覧は、古い版が入っているときの入れ替えの様子（前提が足りない、失敗、やり直す時刻）を、データフォルダから集めて出す', async (t) => {
  const dataDir = newDataDir(t);
  const paths = plantOld(dataDir);
  fs.writeFileSync(paths.replaceState, JSON.stringify({ version: AIVISSPEECH.version, status: 'failed', error: '落とせなかった。', failures: 2, finishedAt: new Date().toISOString() }));
  const result = await runSetup(t, { dataDir });
  const views = [viewOf(AIVISSPEECH, dataDir, { state: readState(paths) }), viewOf(VOICEVOX, dataDir)];
  assert.ok(views[0].replaceRetryAt > Date.now(), '2 回続けて失敗したので、やり直すまで間をあけている');
  assert.equal(messageOf(result), text.listText(views, MACHINE));
});

test('install は、古い版が入っていれば、前提を確かめてから、入れ替えの処理をフックから切り離して起動する（古い版を見張り役が動かしていれば、ポートで動いていても）', async (t) => {
  const running = await startFakeEngine(t);
  // [説明, ポートの行き先, 一緒に読み込む道具]
  const cases = [
    ['ポートで何も動いていない', {}, []],
    ['古い版を見張り役が動かしている', { 'http://127.0.0.1:10101': running.url }, [KEEPER_READY]],
  ];
  for (const [label, routes, fixtures] of cases) {
    const dataDir = newDataDir(t);
    plantOld(dataDir);
    const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir, pc: { routes }, fixtures });
    assert.equal(messageOf(result), text.replaceStartedText(viewOf(AIVISSPEECH, dataDir)), label);
    assert.deepEqual(spawnedOf(result), [[process.execPath, [WORKER, 'aivisspeech', 'replace'], dataDir, true]], label);
  }
});

/**
 * AivisSpeech Engine の version を入れて確かめ終えたことにする（表の版より新しい版か、比べられない版を入れるときに使う。
 * 古いプラグインのタブから見た、新しいプラグインのタブが入れ替えた版。issue #58）
 */
function plantVersion(dataDir, version) {
  const engine = { ...AIVISSPEECH, version };
  return plantEngine(dataDir, engine, { status: 'done', version, installDir: enginePaths(dataDir, engine, 'darwin').install });
}
/** 表の版より新しい版と、比べられない版（[説明, 版]） */
const NOT_OLDER_VERSIONS = [
  ['表の版より新しい版', h.newerVersion(AIVISSPEECH.version)],
  ['比べられない版', h.unparsableVersion(AIVISSPEECH.version)],
];

test('install は、表の版より新しい版か、比べられない版が入っていても、前提を確かめてから入れ替えの処理を起動し、表の版に入れ直す（自動では入れ替えないので、表の版に戻すのは install だけ。issue #58）', async (t) => {
  for (const [label, version] of NOT_OLDER_VERSIONS) {
    const dataDir = newDataDir(t);
    plantVersion(dataDir, version);
    const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir });
    const message = messageOf(result);
    assert.equal(message, text.replaceStartedText(viewOf(AIVISSPEECH, dataDir)), label);
    assert.ok(message.startsWith(`AivisSpeech Engine を ${version} から ${AIVISSPEECH.version} に入れ替え始めた。`), `${label}: ${message}`);
    assert.deepEqual(spawnedOf(result), [[process.execPath, [WORKER, 'aivisspeech', 'replace'], dataDir, true]], label);
  }
});

test('一覧は、表の版より新しい版か、比べられない版が入っているときは、入っている版と入れ替えの行を、データフォルダから集めて出す（issue #58）', async (t) => {
  // 入れ替えの行は、自動で起動できるか（autoStart）で変わる（できなければ、その事情を出す）。autoStart は、ソケットのパスの長さで、
  // テストを流している PC の一時フォルダによって変わるので、ここでは setup.js と同じく canAutoStart() で決めた様子と比べる。
  // 行の中身は setup-text.test.js で確かめる
  for (const [label, version] of NOT_OLDER_VERSIONS) {
    const dataDir = newDataDir(t);
    const paths = plantVersion(dataDir, version);
    const message = messageOf(await runSetup(t, { dataDir }));
    assert.equal(message, text.listText([viewOf(AIVISSPEECH, dataDir, { state: readState(paths) }), viewOf(VOICEVOX, dataDir)], MACHINE), label);
    assert.ok(message.includes(`AivisSpeech Engine（${version} を入れた・`), `${label}: ${message}`);
  }
});

test('install は、古い版が入っていても、利用者が起動したエンジンがポートで動いているとき、ほかのものがポートを使っているときは、入れ替えない（利用者のエンジンには触らない）', async (t) => {
  const running = await startFakeEngine(t);
  const other = await startFakeEngine(t, { uuid: VOICEVOX_UUID });
  // [説明, ポートの行き先, 一緒に読み込む道具, 期待する文]
  const cases = [
    ['利用者が起動したエンジン（見張り役がいない）', { 'http://127.0.0.1:10101': running.url }, [], [FOUND_RUNNING, STOP_THEN_REPLACE, AIVIS_AFTER].join('\n')],
    ['ほかのものがポートを使っている', { 'http://127.0.0.1:10101': other.url }, [], text.portBusyText(AIVISSPEECH)],
    ['見張り役がいても、ほかのものがポートを使っている', { 'http://127.0.0.1:10101': other.url }, [KEEPER_READY], text.portBusyText(AIVISSPEECH)],
  ];
  for (const [label, routes, fixtures, expected] of cases) {
    const dataDir = newDataDir(t);
    const paths = plantOld(dataDir);
    const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir, pc: { routes }, fixtures });
    assert.equal(messageOf(result), expected, label);
    assert.deepEqual(result.spawned, [], `${label}: 入れ替えの処理は起動しない`);
    assert.equal(fs.existsSync(paths.replaceState), false, `${label}: 何も書かない`);
  }
});

test('install は、古い版が入っていても、入れ替えの処理を起動できなかったら、前提が足りなければ、すでに入れ替えている途中なら、そのことを伝える', async (t) => {
  // [説明, データフォルダを用意する関数, 偽の PC, 期待する文, 起動を頼んだ子プロセスの数]
  const cases = [
    ['起動できない', plantOld, { spawnEvent: 'error' }, () => `AivisSpeech Engine を ${AIVISSPEECH.version} に入れ替える処理を起動できなかった。何も落としていない。`, 1],
    [
      '前提が足りない',
      plantOld,
      { freeBytes: 1e9 },
      (dataDir) => text.problemsText(AIVISSPEECH, findProblems(AIVISSPEECH, enginePaths(dataDir, AIVISSPEECH, 'darwin'), { platform: 'darwin', arch: 'x64', release: 25, freeBytes: 1e9, canExtract: true })),
      0,
    ],
    [
      'すでに入れ替えている途中（印の pid のプロセスが動いている）',
      (dataDir) => fs.writeFileSync(plantOld(dataDir).replaceLock, `${process.pid}`),
      {},
      (dataDir) => text.alreadyReplacingText(viewOf(AIVISSPEECH, dataDir)),
      0,
    ],
    [
      '表の版が入っていて、入れ替えの処理が古い版のフォルダを消しているだけなら、入っていると知らせる',
      (dataDir) => fs.writeFileSync(plantInstalled(dataDir, AIVISSPEECH).replaceLock, `${process.pid}`),
      {},
      (dataDir) => text.installedText(viewOf(AIVISSPEECH, dataDir, { installed: true }), MACHINE),
      0,
    ],
  ];
  for (const [label, prepare, pc, expected, spawns] of cases) {
    const dataDir = newDataDir(t);
    prepare(dataDir);
    const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir, pc });
    assert.equal(messageOf(result), expected(dataDir), label);
    assert.equal(result.spawned.length, spawns, label);
  }
});

test('install は、古い版が入っていても、VOICE_REPLY_（接頭辞）_URL を変えているエンジンは入れ替えず、その理由を出す（URL を変えたエンジンには触らない）', async (t) => {
  const dataDir = newDataDir(t);
  const paths = plantOld(dataDir);
  const env = { VOICE_REPLY_AIVIS_URL: 'http://127.0.0.1:10199' };
  const result = await runSetup(t, { input: inputWith({ command_args: 'aivisspeech install' }), dataDir, env });
  assert.equal(messageOf(result), text.customUrlText(viewOf(AIVISSPEECH, dataDir)));
  assert.deepEqual(result.spawned, [], '入れ替えの処理は起動しない');
  assert.equal(fs.existsSync(paths.replaceState), false, '何も書かない');
});

test('思いがけない例外が起きても、終了コード 0 で終わる', async (t) => {
  const result = await runSetup(t, { dataDir: newDataDir(t), fixtures: [STDOUT_THROWS] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

/** mod の形で、偽の PC の上で起動する（標準入力には何も書かない。options は runSetup() と同じ） */
const runMod = (t, args, options = {}) => runSetup(t, { input: '', ...options, args: ['mod', ...args] });

/** mod の形が返した JSON（1 行で返す） */
function modOf(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes('\n'), false, result.stdout);
  return JSON.parse(result.stdout);
}

/** mod の形の list の、エンジンの欄のうち、説明の項目と名前のほか */
const SUMMARY_KEYS = ['status', 'installedVersion', 'update', 'port', 'keeper', 'progress', 'lastRun'];
const summaryOf = (engine) => Object.fromEntries(SUMMARY_KEYS.map((key) => [key, engine[key]]));
/** 何も入っていない、何も動いていないエンジンの欄 */
const NOTHING = { status: 'notInstalled', installedVersion: null, update: null, port: 'none', keeper: null, progress: null, lastRun: null };
/** state.json か replace.json に書く、入れている途中の様子と、その時刻 */
const STARTED_AT = '2026-12-15T03:10:00.000Z';
const UPDATED_AT = '2026-12-15T03:14:12.000Z';
const FINISHED_AT = '2026-12-15T03:21:40.000Z';
const DOWNLOADING = { status: 'installing', step: 'download', downloaded: 1.2e8, total: 2.3e8, startedAt: STARTED_AT, updatedAt: UPDATED_AT };
const DOWNLOAD_PROGRESS = { step: 'download', downloaded: 1.2e8, total: 2.3e8, startedAt: STARTED_AT, updatedAt: UPDATED_AT };
/** 入れ終えた state.json（plantInstalled() などが書くもの）の、前回の結果 */
const DONE_RUN = { status: 'done', step: null, error: null, startedAt: null, finishedAt: null };

/** AivisSpeech Engine の state.json に state を書き、入れている途中の印（このテストの pid）を置くか決める */
function plantState(dataDir, state, { locked = false } = {}) {
  const paths = enginePaths(dataDir, AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.state, JSON.stringify({ version: AIVISSPEECH.version, ...state }));
  const lock = { true: () => fs.writeFileSync(paths.lock, `${process.pid}`), false: () => {} };
  lock[String(locked)]();
  return paths;
}

/** AivisSpeech Engine に、入れている途中の印（このテストの pid）だけを置く（入れ始めたばかりで、state.json はまだない） */
function plantLockOnly(dataDir) {
  const paths = enginePaths(dataDir, AIVISSPEECH, 'darwin');
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.lock, `${process.pid}`);
}
/** state.json か replace.json がまだないときの進み具合 */
const NO_PROGRESS = { step: null, downloaded: null, total: null, startedAt: null, updatedAt: null };

/** 古い版を入れて、表の版に入れ替えている途中にする（replace.json に進み具合、入れ替えている途中の印はこのテストの pid） */
function plantReplacing(dataDir) {
  const paths = plantOld(dataDir);
  fs.writeFileSync(paths.replaceState, JSON.stringify({ version: AIVISSPEECH.version, ...DOWNLOADING }));
  fs.writeFileSync(paths.replaceLock, `${process.pid}`);
  return paths;
}

test('mod の形の list は、表の順に、エンジンの名前、版、状態の種類、入っている版、版の違い、ポート、見張り役、進み具合、前回の結果、説明（仕様表）を、1 行の JSON で返す。何も落とさない', async (t) => {
  const dataDir = newDataDir(t);
  const engine = await startFakeEngine(t);
  const state = readState(plantInstalled(dataDir, VOICEVOX));
  const result = await runMod(t, ['list'], { dataDir, pc: { routes: { 'http://127.0.0.1:10101': engine.url } } });
  assert.deepEqual(modOf(result), {
    type: 'list',
    engines: [
      {
        name: 'aivisspeech',
        displayName: 'AivisSpeech Engine',
        version: AIVISSPEECH.version,
        ...NOTHING,
        status: 'external',
        port: 'running',
        sections: text.describeSections(viewOf(AIVISSPEECH, dataDir, { port: PortState.RUNNING }), MACHINE),
      },
      {
        name: 'voicevox',
        displayName: 'VOICEVOX ENGINE',
        version: VOICEVOX.version,
        ...NOTHING,
        status: 'installed',
        installedVersion: VOICEVOX.version,
        lastRun: DONE_RUN,
        sections: text.describeSections(viewOf(VOICEVOX, dataDir, { installed: true, state }), MACHINE),
      },
    ],
  });
  assert.equal(modOf(result).engines[1].sections.at(-1).heading, '手動で起動する場合（通常は不要です）', '入っているので、手で起動するコマンドも返す');
  assert.equal(modOf(result).engines[0].sections.at(-1).heading, '起動と停止', 'setup で入れていない（ほかのものが動いている）ので、手で起動するコマンドは返さない');
  assert.deepEqual(result.spawned, [], '入れる処理は起動しない');
});

test('mod の形の list は、入れている途中（state.json がまだない、入れ始めたばかりも）、途中で終わった、失敗した、入れ替えている途中（replace.json がまだないときも）、見張り役が動かしている、表の版より新しい版、比べられない版を、それぞれの欄で返す', async (t) => {
  const running = await startFakeEngine(t);
  // [説明, データフォルダを用意する関数, 偽の PC, 一緒に読み込む道具, AivisSpeech Engine の欄（NOTHING から変わるもの）]
  const cases = [
    ['入れている途中（印のプロセスが動いている）', (dataDir) => plantState(dataDir, DOWNLOADING, { locked: true }), {}, [], { status: 'installing', progress: DOWNLOAD_PROGRESS }],
    ['入れ始めたばかり（印のプロセスが動いていて、state.json はまだない）', plantLockOnly, {}, [], { status: 'installing', progress: NO_PROGRESS }],
    [
      '途中で終わった（state.json は入れている途中のまま、印のプロセスがいない）',
      (dataDir) => plantState(dataDir, DOWNLOADING),
      {},
      [],
      { lastRun: { status: 'stopped', step: 'download', error: null, startedAt: STARTED_AT, finishedAt: null } },
    ],
    [
      '失敗した',
      (dataDir) => plantState(dataDir, { status: 'failed', step: 'extract', error: '展開できなかった。', startedAt: STARTED_AT, finishedAt: FINISHED_AT }),
      {},
      [],
      { lastRun: { status: 'failed', step: 'extract', error: '展開できなかった。', startedAt: STARTED_AT, finishedAt: FINISHED_AT } },
    ],
    [
      '古い版から入れ替えている途中',
      plantReplacing,
      {},
      [],
      { status: 'replacing', installedVersion: OLD_AIVIS.version, update: 'older', progress: DOWNLOAD_PROGRESS, lastRun: DONE_RUN },
    ],
    [
      '入れ替え始めたばかり（入れ替えの印のプロセスが動いていて、replace.json はまだない）',
      (dataDir) => fs.writeFileSync(plantOld(dataDir).replaceLock, `${process.pid}`),
      {},
      [],
      { status: 'replacing', installedVersion: OLD_AIVIS.version, update: 'older', progress: NO_PROGRESS, lastRun: DONE_RUN },
    ],
    [
      '見張り役が動かしている',
      (dataDir) => plantInstalled(dataDir, AIVISSPEECH),
      { routes: { 'http://127.0.0.1:10101': running.url } },
      [KEEPER_READY],
      { status: 'installed', installedVersion: AIVISSPEECH.version, port: 'running', keeper: 'ready', lastRun: DONE_RUN },
    ],
    ...NOT_OLDER_VERSIONS.map(([label, version], i) => [
      label,
      (dataDir) => plantVersion(dataDir, version),
      {},
      [],
      { status: 'installed', installedVersion: version, update: ['newer', 'unknown'][i], lastRun: DONE_RUN },
    ]),
  ];
  for (const [label, prepare, pc, fixtures, expected] of cases) {
    const dataDir = newDataDir(t);
    prepare(dataDir);
    const [aivis] = modOf(await runMod(t, ['list'], { dataDir, pc, fixtures })).engines;
    assert.deepEqual(summaryOf(aivis), { ...NOTHING, ...expected }, label);
  }
});

test('mod の形の install は、フックの install と同じ確かめをしてから入れ始め、結果の種類と、足りない前提、起動できなかったわけを返す（入れる処理は起動を書き留めるだけで、本物は落とさない）', async (t) => {
  const running = await startFakeEngine(t);
  const other = await startFakeEngine(t, { uuid: VOICEVOX_UUID });
  const lowSpace = (dataDir) =>
    findProblems(VOICEVOX, enginePaths(dataDir, VOICEVOX, 'darwin'), { platform: 'darwin', arch: 'x64', release: 25, freeBytes: 1e9, canExtract: true });
  // [説明, エンジン名, データフォルダを用意する関数, 偽の PC, 環境変数, 結果の種類, 足りない前提, 起動できなかったわけ, 起動を頼んだ子プロセスの引数]
  const cases = [
    ['入れ始めた', 'voicevox', () => {}, {}, {}, 'started', () => [], null, [[WORKER, 'voicevox']]],
    ['入れる処理を起動できなかった', 'voicevox', () => {}, { spawnEvent: 'error' }, {}, 'startFailed', () => [], 'spawn EAGAIN: injected by test', [[WORKER, 'voicevox']]],
    ['前提が足りない', 'voicevox', () => {}, { freeBytes: 1e9 }, {}, 'problems', lowSpace, null, []],
    ['もう入っている', 'aivisspeech', (dataDir) => plantInstalled(dataDir, AIVISSPEECH), {}, {}, 'installed', () => [], null, []],
    ['入れている途中', 'aivisspeech', (dataDir) => plantState(dataDir, DOWNLOADING, { locked: true }), {}, {}, 'installing', () => [], null, []],
    ['古い版から入れ替え始めた', 'aivisspeech', plantOld, {}, {}, 'replaceStarted', () => [], null, [[WORKER, 'aivisspeech', 'replace']]],
    ['入れ替えの処理を起動できなかった', 'aivisspeech', plantOld, { spawnEvent: 'error' }, {}, 'replaceStartFailed', () => [], null, [[WORKER, 'aivisspeech', 'replace']]],
    ['入れ替えている途中', 'aivisspeech', plantReplacing, {}, {}, 'replacing', () => [], null, []],
    ['古い版が入っていて、URL を変えている', 'aivisspeech', plantOld, {}, { VOICE_REPLY_AIVIS_URL: 'http://127.0.0.1:10199' }, 'customUrl', () => [], null, []],
    ['利用者が起動したエンジンが動いている', 'aivisspeech', () => {}, { routes: { 'http://127.0.0.1:10101': running.url } }, {}, 'running', () => [], null, []],
    ['ポートをほかのものが使っている', 'aivisspeech', () => {}, { routes: { 'http://127.0.0.1:10101': other.url } }, {}, 'portBusy', () => [], null, []],
  ];
  for (const [label, name, prepare, pc, env, outcome, problems, error, spawned] of cases) {
    const dataDir = newDataDir(t);
    prepare(dataDir);
    const result = await runMod(t, ['install', name], { dataDir, pc, env });
    assert.deepEqual(modOf(result), { type: 'install', engine: name, outcome, problems: problems(dataDir), error }, label);
    assert.deepEqual(result.spawned.map((child) => child.args), spawned, label);
  }
});

test('mod の形の progress は、データフォルダのファイルだけを読み（ポートは確かめない）、途中で終わったことと、入れ替えている途中の進み具合を、list と同じ見分け方で返す', async (t) => {
  const dataDir = newDataDir(t);
  const engine = await startFakeEngine(t);
  plantReplacing(dataDir);
  const voicevox = enginePaths(dataDir, VOICEVOX, 'darwin');
  fs.mkdirSync(voicevox.base, { recursive: true });
  fs.writeFileSync(voicevox.state, JSON.stringify({ version: VOICEVOX.version, status: 'installing', step: 'extract', downloaded: 1.9e9, total: 1.9e9, startedAt: STARTED_AT, updatedAt: UPDATED_AT }));
  const result = await runMod(t, ['progress'], { dataDir, pc: { routes: { 'http://127.0.0.1:10101': engine.url } } });
  assert.deepEqual(modOf(result), {
    type: 'progress',
    engines: [
      {
        name: 'aivisspeech',
        displayName: 'AivisSpeech Engine',
        version: AIVISSPEECH.version,
        state: { status: 'done', step: null, downloaded: null, total: null, startedAt: null, updatedAt: null, finishedAt: null, error: null },
        replace: { from: OLD_AIVIS.version, ...DOWNLOAD_PROGRESS },
      },
      {
        name: 'voicevox',
        displayName: 'VOICEVOX ENGINE',
        version: VOICEVOX.version,
        state: { status: 'stopped', step: 'extract', downloaded: 1.9e9, total: 1.9e9, startedAt: STARTED_AT, updatedAt: UPDATED_AT, finishedAt: null, error: null },
        replace: null,
      },
    ],
  });
  assert.deepEqual(engine.requests, [], 'エンジンのポートには問い合わせない');
  assert.deepEqual(result.spawned, [], '何も起動しない');
});

test('mod の形の progress の state は、入れている途中（印のプロセスが動いている）なら installing、終わっていれば done か failed。state.json がなければ（入れ始めたばかりでも）null。入れ替え始めたばかりで replace.json がなければ、進み具合は null。表の版が入っていて古い版のフォルダを消しているだけなら、replace は null。データフォルダは作らない', async (t) => {
  const failed = { status: 'failed', step: 'download', error: '落とせなかった。', startedAt: STARTED_AT, finishedAt: FINISHED_AT };
  // [説明, データフォルダを用意する関数, AivisSpeech Engine の state]
  const cases = [
    [
      '入れている途中',
      (dataDir) => plantState(dataDir, DOWNLOADING, { locked: true }),
      { ...DOWNLOAD_PROGRESS, status: 'installing', finishedAt: null, error: null },
    ],
    ['失敗した', (dataDir) => plantState(dataDir, failed), { ...failed, downloaded: null, total: null, updatedAt: null }],
    ['入れ終えた', (dataDir) => plantInstalled(dataDir, AIVISSPEECH), { status: 'done', step: null, downloaded: null, total: null, startedAt: null, updatedAt: null, finishedAt: null, error: null }],
    [
      '表の版が入っていて、入れ替えの処理が古い版のフォルダを消しているだけ（入れ替えている途中とは返さない）',
      (dataDir) => fs.writeFileSync(plantInstalled(dataDir, AIVISSPEECH).replaceLock, `${process.pid}`),
      { status: 'done', step: null, downloaded: null, total: null, startedAt: null, updatedAt: null, finishedAt: null, error: null },
    ],
    ['入れ始めたばかり（state.json はまだない）', plantLockOnly, null],
    ['まだ入れていない', () => {}, null],
  ];
  for (const [label, prepare, state] of cases) {
    const dataDir = newDataDir(t);
    prepare(dataDir);
    const [aivis] = modOf(await runMod(t, ['progress'], { dataDir })).engines;
    assert.deepEqual(aivis, { name: 'aivisspeech', displayName: 'AivisSpeech Engine', version: AIVISSPEECH.version, state, replace: null }, label);
  }
  const replacing = newDataDir(t);
  fs.writeFileSync(plantOld(replacing).replaceLock, `${process.pid}`);
  const [aivis] = modOf(await runMod(t, ['progress'], { dataDir: replacing })).engines;
  assert.deepEqual(aivis.replace, { from: OLD_AIVIS.version, ...NO_PROGRESS }, '入れ替え始めたばかり（replace.json はまだない）');
  const dataDir = newDataDir(t);
  await runMod(t, ['progress'], { dataDir });
  assert.equal(fs.existsSync(dataDir), false, 'progress はデータフォルダを作らない');
});

test('mod の形は、命令がない、知らない命令、エンジン名がない、表にないエンジン名、データフォルダがない、Mac と Windows のほかでは、使えないわけを返す', async (t) => {
  /** データフォルダを渡さない（Claude Code から渡されなかったとき） */
  const NO_DATA_DIR = () => '';
  // [説明, 引数, データフォルダを決める関数, 偽の PC, わけ, くわしく]
  const cases = [
    ['命令がない', [], newDataDir, {}, 'badCommand', null],
    ['知らない命令', ['foo'], newDataDir, {}, 'badCommand', 'foo'],
    ['Object の性質の名前', ['toString'], newDataDir, {}, 'badCommand', 'toString'],
    ['install にエンジン名がない', ['install'], newDataDir, {}, 'unknownEngine', null],
    ['install のエンジン名が表にない', ['install', 'nothing'], newDataDir, {}, 'unknownEngine', 'nothing'],
    ['list でデータフォルダがない', ['list'], NO_DATA_DIR, {}, 'noDataDir', null],
    ['progress でデータフォルダがない', ['progress'], NO_DATA_DIR, {}, 'noDataDir', null],
    ['Mac と Windows のほか', ['list'], newDataDir, { platform: 'linux' }, 'unsupported', null],
  ];
  for (const [label, args, dataDirOf, pc, reason, detail] of cases) {
    const result = await runMod(t, args, { dataDir: dataDirOf(t), pc });
    assert.deepEqual(modOf(result), { type: 'error', reason, detail }, label);
    assert.deepEqual(result.spawned, [], label);
  }
});

test('手で起動するコマンドは、URL を自分の PC の別のポートに変えていれば、そのポートで出す（ポートを書かない URL は、http なら 80、https なら 443）。ほかの PC の URL と、変えていないときは、表のポートのまま', async (t) => {
  // [説明, 環境変数, 手で起動するコマンドのポート]
  const cases = [
    ['変えていない', {}, '10101'],
    ['127.0.0.1 の別のポート', { VOICE_REPLY_AIVIS_URL: 'http://127.0.0.1:10102' }, '10102'],
    ['localhost の別のポート（末尾に /）', { VOICE_REPLY_AIVIS_URL: 'http://localhost:10103/' }, '10103'],
    ['ポートを書かない http', { VOICE_REPLY_AIVIS_URL: 'http://localhost' }, '80'],
    ['ポートを書かない https', { VOICE_REPLY_AIVIS_URL: 'https://127.0.0.1' }, '443'],
    ['ほかの PC', { VOICE_REPLY_AIVIS_URL: 'http://192.168.1.5:10102' }, '10101'],
  ];
  for (const [label, env, port] of cases) {
    const dataDir = newDataDir(t);
    const paths = plantInstalled(dataDir, AIVISSPEECH);
    const command = `'${paths.executable}' --port ${port} --disable_sentry`;
    const describe = messageOf(await runSetup(t, { input: inputWith({ command_args: 'aivisspeech' }), dataDir, env })).split('\n');
    assert.ok(describe.includes(`    ${command}`), `${label}（説明）: ${describe.join('\n')}`);
    assert.ok(describe.includes('  起動：ポート 10101 で待ち受ける（引数 --port 10101 --disable_sentry）。入れたら起動して確かめ、確かめたら止める'), `${label}: 「起動」は表の引数のまま`);
    const [aivis] = modOf(await runMod(t, ['list'], { dataDir, env })).engines;
    assert.deepEqual(aivis.sections.at(-1).rows.at(-1), { kind: 'command', text: command }, `${label}（mod の形）`);
  }
});

/**
 * setup.js が見張るファイル（race.watch）を合わせて race.nth 回読んだ直後に、race.steps のとおりファイルを書き換えたことにして、
 * mod の形で起動する（入れる処理が、印と状態のファイルを読む間に始まったか、終わったとき。test/fixtures/race-files.js）
 */
const runModRacing = (t, args, dataDir, race) => runMod(t, args, { dataDir, fixtures: [RACE_FILES], env: { RACE_FILES: JSON.stringify(race) } });

test('mod の形の progress と list は、入れる処理が始まる瞬間（印を確かめた直後に、state.json が installing になり、印ができる）に読んでも、stopped を返さず、入れている途中と返す', async (t) => {
  const steps = (paths) => [
    { file: paths.state, text: JSON.stringify({ version: AIVISSPEECH.version, ...DOWNLOADING }) },
    { file: paths.lock, text: `${process.pid}` },
  ];
  // [説明, 命令, 確かめる関数]
  const cases = [
    [
      'progress',
      'progress',
      (aivis) => assert.deepEqual(aivis.state, { ...DOWNLOAD_PROGRESS, status: 'installing', finishedAt: null, error: null }),
    ],
    ['list', 'list', (aivis) => assert.deepEqual(summaryOf(aivis), { ...NOTHING, status: 'installing', progress: DOWNLOAD_PROGRESS })],
  ];
  for (const [label, command, check] of cases) {
    const dataDir = newDataDir(t);
    const paths = enginePaths(dataDir, AIVISSPEECH, 'darwin');
    fs.mkdirSync(paths.base, { recursive: true });
    const [aivis] = modOf(await runModRacing(t, [command], dataDir, { watch: [paths.lock], nth: 1, steps: steps(paths) })).engines;
    check(aivis);
    assert.equal(readState(paths).status, 'installing', `${label}: 読んでいる間に書き換えた`);
  }
});

test('mod の形の progress は、入れる処理が終わる瞬間（state.json を読んだ直後に、done になり、印が消える）に読んでも、stopped を返さず、入れ終えたと返す', async (t) => {
  const dataDir = newDataDir(t);
  const paths = plantState(dataDir, DOWNLOADING, { locked: true });
  const done = { version: AIVISSPEECH.version, ...DOWNLOADING, status: 'done', finishedAt: FINISHED_AT };
  const steps = [
    { file: paths.state, text: JSON.stringify(done) },
    { file: paths.lock, text: null },
  ];
  const [aivis] = modOf(await runModRacing(t, ['progress'], dataDir, { watch: [paths.state], nth: 1, steps })).engines;
  assert.deepEqual(aivis.state, { ...DOWNLOAD_PROGRESS, status: 'done', finishedAt: FINISHED_AT, error: null });
  assert.equal(fs.existsSync(paths.lock), false, '読んでいる間に印を消した');
});

test('mod の形の progress は、入れ替えの処理が始まる瞬間（入れ替えの印を確かめた直後に、replace.json に進み具合を書き、印ができる）に読んでも、入れ替えている途中の進み具合を返す', async (t) => {
  const dataDir = newDataDir(t);
  const paths = plantOld(dataDir);
  const steps = [
    { file: paths.replaceState, text: JSON.stringify({ version: AIVISSPEECH.version, ...DOWNLOADING }) },
    { file: paths.replaceLock, text: `${process.pid}` },
  ];
  const [aivis] = modOf(await runModRacing(t, ['progress'], dataDir, { watch: [paths.replaceLock], nth: 1, steps })).engines;
  assert.deepEqual(aivis.replace, { from: OLD_AIVIS.version, ...DOWNLOAD_PROGRESS });
});

/** setup.js の progress が、AivisSpeech Engine の印と状態のファイルを読む回数より多い数（読み直しを入れても、これより前に読み終える） */
const RACE_READS = 16;

test('mod の形の progress は、入れる処理と入れ替えの処理が始まる瞬間と終わる瞬間が、印と状態のファイルを読む間のどこで起きても、書き換わる前か後のどちらかの様子を返し、2 つを混ぜない', async (t) => {
  const installing = { version: AIVISSPEECH.version, ...DOWNLOADING };
  const replaceDone = { ...installing, status: 'done', step: 'start', downloaded: 2.3e8, finishedAt: FINISHED_AT, from: OLD_AIVIS.version };
  const aivisOf = (fields) => ({ name: 'aivisspeech', displayName: 'AivisSpeech Engine', version: AIVISSPEECH.version, state: null, replace: null, ...fields });
  const installingState = { ...DOWNLOAD_PROGRESS, status: 'installing', finishedAt: null, error: null };
  const oldDone = { status: 'done', step: null, downloaded: null, total: null, startedAt: null, updatedAt: null, finishedAt: null, error: null };
  const replacing = { from: OLD_AIVIS.version, ...DOWNLOAD_PROGRESS };
  // [説明, データフォルダを用意する関数, 書き換え, 書き換わる前の様子, 書き換わった後の様子]
  const cases = [
    [
      '入れる処理が始まる（state.json が installing になり、印ができる）',
      (dataDir) => fs.mkdirSync(enginePaths(dataDir, AIVISSPEECH, 'darwin').base, { recursive: true }),
      (paths) => [
        { file: paths.state, text: JSON.stringify(installing) },
        { file: paths.lock, text: `${process.pid}` },
      ],
      aivisOf({}),
      aivisOf({ state: installingState }),
    ],
    [
      '入れる処理が終わる（state.json が done になり、印が消える）',
      (dataDir) => plantState(dataDir, DOWNLOADING, { locked: true }),
      (paths) => [
        { file: paths.state, text: JSON.stringify({ ...installing, status: 'done', finishedAt: FINISHED_AT }) },
        { file: paths.lock, text: null },
      ],
      aivisOf({ state: installingState }),
      aivisOf({ state: { ...installingState, status: 'done', finishedAt: FINISHED_AT } }),
    ],
    [
      '入れ替えの処理が始まる（replace.json に進み具合を書き、入れ替えの印ができる）',
      plantOld,
      (paths) => [
        { file: paths.replaceState, text: JSON.stringify(installing) },
        { file: paths.replaceLock, text: `${process.pid}` },
      ],
      aivisOf({ state: oldDone }),
      aivisOf({ state: oldDone, replace: replacing }),
    ],
    [
      '入れ替えの処理が終わる（replace.json が done になり、入れ替えの印が消える）',
      plantReplacing,
      (paths) => [
        { file: paths.replaceState, text: JSON.stringify(replaceDone) },
        { file: paths.replaceLock, text: null },
      ],
      aivisOf({ state: oldDone, replace: replacing }),
      aivisOf({ state: oldDone }),
    ],
  ];
  for (const [label, prepare, steps, before, after] of cases) {
    const results = await Promise.all(
      Array.from({ length: RACE_READS }, async (_, i) => {
        const dataDir = newDataDir(t);
        prepare(dataDir);
        const paths = enginePaths(dataDir, AIVISSPEECH, 'darwin');
        const race = { watch: [paths.state, paths.lock, paths.replaceState, paths.replaceLock], nth: i + 1, steps: steps(paths) };
        return modOf(await runModRacing(t, ['progress'], dataDir, race)).engines[0];
      }),
    );
    results.forEach((aivis, i) =>
      assert.ok([before, after].some((valid) => isDeepStrictEqual(aivis, valid)), `${label}（見張るファイルを ${i + 1} 回読んだ直後）: ${JSON.stringify(aivis)}`),
    );
    assert.deepEqual(results.at(0), after, `${label}: 初めに読んだ直後に書き換われば、書き換わった後の様子`);
    assert.deepEqual(results.at(-1), before, `${label}: 読み終えたあとに書き換われば、書き換わる前の様子`);
  }
});
