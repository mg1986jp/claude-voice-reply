#!/usr/bin/env node
/**
 * /voice-reply:setup を受けて、読み上げエンジンの一覧・説明・入れ始め・進み具合を出す
 *
 * 起動のしかたで、受け取り方と結果の出し方が変わる（toggle.js と同じく、mod の形とフックの形がある）。
 *   setup.js                  UserPromptExpansion フック（hooks/hooks.json の matcher「^voice-reply:setup$」）。標準入力の { command_args }
 *                             （コマンドのあとに打った文字）を読み、結果の文を additionalContext で Claude に伝える（コマンドの実行はブロックしない）。
 *                             下の「フックの引数」
 *   setup.js mod （命令） [（エンジン名）]
 *                             mod（声を選ぶ画面と同じ窓。#103）が、コマンドを Claude に渡さずに受けて起動する。結果を 1 行の JSON で返す。
 *                             標準入力は読まない。下の「mod の形」
 * どちらも Claude にシェルを実行させないので、OS やシェル、許可の設定に左右されない。
 *
 * フックの引数:
 *   引数なし                    エンジンごとの一覧（状態、要るもの、外に送るもの、次に打つコマンド）。落とさない
 *   （エンジン名）              そのエンジンの説明（説明の項目。engines/setup-text.js の describeItems()）。落とさない
 *   （エンジン名） install      入れ始める（下の「入れ始め」）
 *   status                      進み具合と結果。落とさない
 *
 * mod の形（命令と、返す JSON）:
 *   list                  { type: 'list', engines: [EngineSummary] }。表の順。ポートと見張り役も確かめる（フックの引数なしの一覧と同じ重さ）
 *     EngineSummary  { name, displayName, version, status, installedVersion, update, port, keeper, progress, lastRun, sections }
 *       name、displayName、version  表のエンジンの名前、画面に出す名前、表の版
 *       status            エンジンの状態の種類（setup-text.js の EngineStatus）
 *       installedVersion  起動する版（入れ替え終わるまでは古い版）。入っていなければ null
 *       update            入っている版と表の版の違い（setup-text.js の versionGap()。older なら、install で表の版に入れ替える）。
 *                         表の版が入っているときと、入っていないときは null
 *       port              ポートで動いているもの（engines/probe.js の PortState）
 *       keeper            見張り役の状態（starting、ready、stopping）。見張り役がいなければ null
 *       progress          入れている途中と、入れ替えている途中の、今の段と量 { step, downloaded, total, startedAt, updatedAt }。ほかは null
 *       lastRun           setup で最後に入れたときの結果 { status, step, error, startedAt, finishedAt }。status は done、failed、
 *                         stopped（入れている途中のまま、入れる処理が終わっていた。PC の再起動など。runStatus()）。
 *                         入れている途中と、まだ入れていなければ null
 *       sections          窓の説明（setup-text.js の describeSections()。お客さんが読む製品の仕様表。見出しごとの行）
 *   install （エンジン名）  入れ始める（フックの install と同じ確かめをしてから、同じ処理を起動する）。
 *                         { type: 'install', engine, outcome, problems, error }
 *       outcome   InstallOutcome（started と replaceStarted は、入れ始めた・入れ替え始めた。ほかは、何も始めなかったわけ）
 *       problems  outcome が problems のときの、足りない前提（engines/installer.js の findProblems() の文）。ほかは空
 *       error     outcome が startFailed のときの、入れる処理を起動できなかったわけ。ほかは null
 *   progress              { type: 'progress', engines: [{ name, displayName, version, state, replace }] }。軽い進み具合。
 *                         データフォルダのファイル（state.json、replace.json、入れている途中と入れ替えている途中の印、起動するファイル）だけを読み、
 *                         ポートも見張り役も確かめない（窓を閉じたあとに、何度も呼ぶため）。入れている途中か、入れ替えている途中かは、
 *                         list と同じ見分け方にする（fileView()）
 *       state    setup で入れたときの state.json の中身のうち { status, step, downloaded, total, startedAt, updatedAt, finishedAt, error }。
 *                status は installing、done、failed、stopped（state.json は installing のまま、入れる処理が動いていない。PC の再起動など。
 *                list の lastRun と同じ runStatus()）。state.json がなければ null
 *       replace  入れ替えている途中の進み具合 { from, step, downloaded, total, startedAt, updatedAt }（replace.json。from は入れ替える前の版）。
 *                入れ替えている途中でなければ null（入れ替え終わった結果は、list で見る）
 *   使えないとき          { type: 'error', reason, detail }。reason は noDataDir（データフォルダが渡されなかった）、unsupported（Mac と
 *                         Windows のほか）、badCommand（命令がないか、知らない命令。detail はその命令か null）、
 *                         unknownEngine（エンジン名が表にない。detail はその名前か null）
 *
 * 入れ始め（フックの install と、mod の形の install）:
 *   表の版が入っていないか（流れの 0）、エンジンが動いていないか（流れの 1）、前提（流れの 2）をここで確かめてから、入れる処理
 *   （setup-worker.js）をフックから切り離して起動する。
 *   初めて入れるときに落とすのは、install と書いたときだけ（すでに入れたエンジンは、表の版が上がると、入力と
 *   読み上げのときに、聞かずに裏で落として入れ替える。engines/replacer.js）。入っていれば、落とさず、起動もせず、
 *   入っていると知らせる。
 *   表と違う版が入っていれば、前提を確かめてから、入れ替えの処理（setup-worker.js の replace。
 *   engines/replacer.js）を起動して、表の版に入れ替える。古い版なら（プラグインの更新で表の版が上がったとき）、
 *   読み上げで使うときに自動で始まる入れ替えを、今すぐ始める（続けて失敗して間をあけている間でも始める）。
 *   表の版より新しい版か、比べられない版なら（表を古い版に戻したときなど）、自動では入れ替えないので、
 *   ここで表の版に入れ直す（issue #58）。ポートで動いていても始めるのは、入っている版を見張り役が
 *   動かしているときだけ。利用者が起動したエンジンがポートで動いているとき、ほかのものがポートを使っているとき、
 *   VOICE_REPLY_（接頭辞）_URL を変えているときは、入れ替えない（利用者のエンジンと、URL を変えたエンジンには触らない）
 *
 * エンジンは engines/catalog.js の表から引き、エンジンの名前で分ける書き方をしない。
 * どんなときも終了コード 0 で終わる。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getDataDir } = require('./lib/paths');
const { ENGINES, findEngine } = require('./engines/catalog');
const { platformOf, osRelease, freeSpace, canExtract7z } = require('./engines/platforms');
const { PortState, probeEngine } = require('./engines/probe');
const { enginePaths, isInstalled, isInstalling, isReplacing, runnableEngine, readState, readStateWithLock } = require('./engines/engine-files');
const { findProblems, assetFor } = require('./engines/installer');
const { canAutoStart, keeperStatus, startReplace } = require('./engines/keeper-client');
const { readReplaceState, retryAt } = require('./engines/replacer');
const { readRecord } = require('./engines/keeper-record');
const { keeperMinutes } = require('./engines/keeper');
const text = require('./engines/setup-text');
const engineVoice = require('./voices/engine-voice');

const WORKER = path.join(__dirname, 'setup-worker.js');

/** mod が起動するときの、1 つ目の引数 */
const MOD_ARG = 'mod';

/** URL にポートが書かれていないときの、http と https の初期のポート（エンジンの URL は、http と https のほかは初期値になる。engine-voice.js の parseUrl()） */
const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

/** setup を使えないわけ（mod の形の error の reason。フックでは、setup-text.js の UNAVAILABLE_TEXTS の文にする） */
const Unavailable = Object.freeze({
  NO_DATA_DIR: 'noDataDir',
  UNSUPPORTED: 'unsupported',
});

/** 入れ始めの結果（mod の形の install の outcome。フックでは、installText() が文にする） */
const InstallOutcome = Object.freeze({
  /** 入れる処理を起動した */
  STARTED: 'started',
  /** 表と違う版が入っていたので、入れ替えの処理を起動した */
  REPLACE_STARTED: 'replaceStarted',
  /** 表の版がもう入っている（何も落とさず、起動もしない） */
  INSTALLED: 'installed',
  /** いま入れている途中 */
  INSTALLING: 'installing',
  /** いま入れ替えている途中 */
  REPLACING: 'replacing',
  /** 表と違う版が入っているが、URL を変えているので入れ替えない */
  CUSTOM_URL: 'customUrl',
  /** ポートで表のエンジンがもう動いている（見張り役が動かしているものでない） */
  RUNNING: 'running',
  /** ポートをほかのものが使っている */
  PORT_BUSY: 'portBusy',
  /** 前提が足りない（problems にわけ） */
  PROBLEMS: 'problems',
  /** 入れ替えの処理を起動できなかった */
  REPLACE_START_FAILED: 'replaceStartFailed',
  /** 入れる処理を起動できなかった（error にわけ） */
  START_FAILED: 'startFailed',
});

/** 入れ始めの結果ごとの、フックで返す文 */
const INSTALL_TEXTS = {
  [InstallOutcome.STARTED]: ({ view }) => text.installStartedText(view.engine),
  [InstallOutcome.REPLACE_STARTED]: ({ view }) => text.replaceStartedText(view),
  [InstallOutcome.INSTALLED]: ({ view }, machine) => text.installedText(view, machine),
  [InstallOutcome.INSTALLING]: ({ view }) => text.alreadyInstallingText(view.engine),
  [InstallOutcome.REPLACING]: ({ view }) => text.alreadyReplacingText(view),
  [InstallOutcome.CUSTOM_URL]: ({ view }) => text.customUrlText(view),
  [InstallOutcome.RUNNING]: ({ view }) => text.foundRunningText(view),
  [InstallOutcome.PORT_BUSY]: ({ view }) => text.portBusyText(view.engine),
  [InstallOutcome.PROBLEMS]: ({ view, problems }) => text.problemsText(view.engine, problems),
  [InstallOutcome.REPLACE_START_FAILED]: ({ view }) => text.replaceStartFailedText(view.engine),
  [InstallOutcome.START_FAILED]: ({ view, error }) => text.startFailedText(view.engine, error),
};

function readHookInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/**
 * フックの引数を読む。使えない形なら null
 * @returns {{ action: 'list'|'status'|'describe'|'install', engine?: object } | null}
 */
function parseArgs(args) {
  const words = args.trim().toLowerCase().split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) return { action: 'list' };
  if (words.length === 1 && words[0] === 'status') return { action: 'status' };
  const engine = findEngine(words[0]);
  if (engine === null) return null;
  if (words.length === 1) return { action: 'describe', engine };
  if (words.length === 2 && words[1] === 'install') return { action: 'install', engine };
  return null;
}

/**
 * エンジンを手で起動するときの引数（説明の「手で起動する」のコマンド）。URL（VOICE_REPLY_（接頭辞）_URL）を自分の PC の別のポートに
 * 変えていれば、--port をそのポートにする（読み上げは、その URL のエンジンを使うため）。変えていないときと、ほかの PC の URL のときは、表の引数のまま
 */
function startArgsOf(engine, env) {
  if (!engineVoice.usesCustomUrl(engine, env) || !engineVoice.isLocalEngine(engine, env)) return engine.args;
  const url = new URL(engineVoice.engineUrlOf(engine, env));
  const port = url.port || DEFAULT_PORTS[url.protocol];
  return engine.args.map((arg, i) => (engine.args[i - 1] === '--port' ? port : arg));
}

/**
 * データフォルダのファイルだけから分かる、エンジンの様子（engines/setup-text.js の EngineView のうち、engine、paths、installing、installed、
 * current、replacing、replace、state）。ポートも見張り役も確かめない。list（engineView()）と progress が、同じ見分け方を使うため。
 * 入れている途中の印と state.json、入れ替えている途中の印と replace.json は、それぞれ同じ時点の組として読む（readStateWithLock()）
 */
function fileView(engine, dataDir, platform) {
  const paths = enginePaths(dataDir, engine, platform);
  const install = readStateWithLock(() => readState(paths), () => isInstalling(paths));
  const replace = readStateWithLock(() => readReplaceState(paths), () => isReplacing(paths));
  return {
    engine,
    paths,
    installing: install.locked,
    installed: isInstalled(paths, engine),
    current: runnableEngine(engine, paths),
    replacing: replace.locked,
    replace: replace.state,
    state: install.state,
  };
}

/** エンジンの様子（engines/setup-text.js の EngineView） */
async function engineView(engine, dataDir, machine) {
  const view = fileView(engine, dataDir, machine.platform);
  const { paths } = view;
  return {
    ...view,
    asset: assetFor(engine, machine.platform, machine.arch),
    replaceRetryAt: retryAt(view.replace),
    port: await probeEngine(engine),
    keeper: await keeperStatus(engine, dataDir),
    autoStart: canAutoStart(engine, paths, process.env),
    customUrl: engineVoice.usesCustomUrl(engine, process.env),
    record: readRecord(paths),
    idleMinutes: keeperMinutes(engine, process.env).idle,
    startArgs: startArgsOf(engine, process.env),
  };
}

/** 表のすべてのエンジンの様子（表の順） */
function engineViews(dataDir, machine) {
  return Promise.all(ENGINES.map((engine) => engineView(engine, dataDir, machine)));
}

/**
 * 入れる処理を、フックから切り離して起動する（フックが終わっても動き続ける）。起動できなければ例外を投げる。
 * 作業中のフォルダは、データフォルダにする（Windows では、プロセスが作業中のフォルダにしているフォルダを消せないため）
 */
async function startWorker(engine, dataDir) {
  const child = childProcess.spawn(process.execPath, [WORKER, engine.name], {
    cwd: dataDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

/**
 * 入れ始める（流れの 0〜2 を確かめてから、入れる処理を起動する）。表と違う版が入っていれば、入れ替えの処理を起動する
 * （表の版より新しい版が入っていても、表の版に入れ直す。自動では入れ替えないので、表の版に戻すのはここだけ。issue #58）
 * @returns {Promise<{ outcome: string, view: object, problems: string[], error: string | null }>}  outcome は InstallOutcome
 */
async function startInstall(engine, dataDir, machine) {
  const view = await engineView(engine, dataDir, machine);
  const result = (outcome, { problems = [], error = null } = {}) => ({ outcome, view, problems, error });
  // 表の版が入っていて入れ替えの処理が動いているのは、古い版のフォルダを消し直しているときなので、入れ替えている途中とは出さない
  if (view.replacing && !view.installed) return result(InstallOutcome.REPLACING);
  if (view.installing) return result(InstallOutcome.INSTALLING);
  if (view.installed) return result(InstallOutcome.INSTALLED);
  // 表と違う版が入っている（表の版は入っていないので、起動する版があれば、表と違う版）
  const otherVersion = view.current !== null;
  // URL を変えているエンジンには触らない
  if (otherVersion && view.customUrl) return result(InstallOutcome.CUSTOM_URL);
  // ポートで動いていても入れ替えを始めるのは、入っている版を見張り役が動かしているときだけ（入れ替えは、見張り役が止まるのを待ってから確かめる）。
  // 利用者が起動したエンジン（見張り役がいない）と、ほかのもの（OTHER）には触らない
  const managed = otherVersion && view.keeper !== null;
  if (view.port === PortState.RUNNING && !managed) return result(InstallOutcome.RUNNING);
  if (view.port === PortState.OTHER) return result(InstallOutcome.PORT_BUSY);
  const problems = findProblems(engine, view.paths, {
    platform: machine.platform,
    arch: machine.arch,
    release: osRelease(),
    freeBytes: machine.freeBytes,
    canExtract: canExtract7z(platformOf(machine.platform).tar),
  });
  if (problems.length > 0) return result(InstallOutcome.PROBLEMS, { problems });
  if (otherVersion) {
    if (!(await startReplace(engine, dataDir, process.env))) return result(InstallOutcome.REPLACE_START_FAILED);
    return result(InstallOutcome.REPLACE_STARTED);
  }
  try {
    await startWorker(engine, dataDir);
  } catch (err) {
    return result(InstallOutcome.START_FAILED, { error: err.message });
  }
  return result(InstallOutcome.STARTED);
}

/** 入れ始めの結果の文（フックで返す） */
function installText(result, machine) {
  return INSTALL_TEXTS[result.outcome](result, machine);
}

/**
 * setup を使えるかを確かめ、データフォルダとこの PC のことを集める。使えなければ { unavailable }（Unavailable）。
 * withMachine が false なら、この PC のこと（ディスクの空きなど）は集めない（mod の形の progress。state.json だけを読むため）
 */
function prepare({ withMachine = true } = {}) {
  const dataDir = getDataDir();
  if (!dataDir) return { unavailable: Unavailable.NO_DATA_DIR };
  const platform = platformOf();
  if (platform === null) return { unavailable: Unavailable.UNSUPPORTED };
  if (!withMachine) return { dataDir, machine: null };
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    dataDir,
    machine: {
      platform: process.platform,
      platformName: platform.name,
      arch: process.arch,
      freeBytes: freeSpace(dataDir),
      totalMemory: os.totalmem(),
      home: os.homedir(),
      env: process.env,
    },
  };
}

/** フックの結果の文（Claude に渡す） */
async function buildMessage(input) {
  const { dataDir, machine, unavailable } = prepare();
  if (unavailable) return text.UNAVAILABLE_TEXTS[unavailable];
  const args = typeof input.command_args === 'string' ? input.command_args : '';
  const command = parseArgs(args);
  if (command === null) return text.usageText(args.trim(), ENGINES);
  switch (command.action) {
    case 'install':
      return installText(await startInstall(command.engine, dataDir, machine), machine);
    case 'describe':
      return text.describeText(await engineView(command.engine, dataDir, machine), machine);
    case 'status':
      return text.statusText(await engineViews(dataDir, machine), machine);
    default:
      return text.listText(await engineViews(dataDir, machine), machine);
  }
}

/** state.json か replace.json から、入れている途中の段と量を取り出す（mod の形の list の progress と、progress の replace） */
function progressOf(state) {
  return {
    step: state?.step ?? null,
    downloaded: state?.downloaded ?? null,
    total: state?.total ?? null,
    startedAt: state?.startedAt ?? null,
    updatedAt: state?.updatedAt ?? null,
  };
}

/**
 * setup で入れたときの state.json の status（view.state があるときだけ呼ぶ）。終わっていれば done か failed。終わっていないのに、
 * 入れる処理が動いていなければ（入れている途中の印のプロセスがいない。PC の再起動など）stopped。list の lastRun と progress で同じ見分け方にする
 */
function runStatus(view) {
  const { status } = view.state;
  if (status === 'done' || status === 'failed' || view.installing) return status;
  return 'stopped';
}

/** setup で最後に入れたときの結果（mod の形の list の lastRun）。入れている途中と、まだ入れていなければ null */
function lastRunOf(view) {
  const { state } = view;
  if (view.installing || state === null) return null;
  return {
    status: runStatus(view),
    step: state.step ?? null,
    error: state.error ?? null,
    startedAt: state.startedAt ?? null,
    finishedAt: state.finishedAt ?? null,
  };
}

/** mod の形の list の、1 つのエンジン（EngineSummary。ファイルの頭の説明） */
function engineSummary(view, machine) {
  const { engine } = view;
  const status = text.engineStatus(view);
  const progress = {
    [text.EngineStatus.INSTALLING]: () => progressOf(view.state),
    [text.EngineStatus.REPLACING]: () => progressOf(view.replace),
  }[status];
  return {
    name: engine.name,
    displayName: engine.displayName,
    version: engine.version,
    status,
    installedVersion: view.current?.engine.version ?? null,
    update: text.versionGap(view),
    port: view.port,
    keeper: view.keeper?.state ?? null,
    progress: progress?.() ?? null,
    lastRun: lastRunOf(view),
    sections: text.describeSections(view, machine),
  };
}

/** mod の形の、使えないときの答え */
function modError(reason, detail = null) {
  return { type: 'error', reason, detail };
}

/** mod の形の progress の、1 つのエンジン（ファイルの頭の説明） */
function progressSummary(view) {
  const { engine, state } = view;
  const keys = ['step', 'downloaded', 'total', 'startedAt', 'updatedAt', 'finishedAt', 'error'];
  return {
    name: engine.name,
    displayName: engine.displayName,
    version: engine.version,
    state: state === null ? null : { status: runStatus(view), ...Object.fromEntries(keys.map((key) => [key, state[key] ?? null])) },
    replace: text.isReplacingView(view) ? { from: view.current.engine.version, ...progressOf(view.replace) } : null,
  };
}

/** mod の形の命令ごとの答え（ファイルの頭の説明） */
const MOD_COMMANDS = {
  list: async ({ dataDir, machine }) => ({
    type: 'list',
    engines: (await engineViews(dataDir, machine)).map((view) => engineSummary(view, machine)),
  }),
  install: async ({ dataDir, machine }, name) => {
    const engine = findEngine(name);
    if (engine === null) return modError('unknownEngine', name ?? null);
    const { outcome, problems, error } = await startInstall(engine, dataDir, machine);
    return { type: 'install', engine: engine.name, outcome, problems, error };
  },
  progress: async ({ dataDir }) => ({
    type: 'progress',
    engines: ENGINES.map((engine) => progressSummary(fileView(engine, dataDir, process.platform))),
  }),
};

/**
 * mod の形の答え（1 行の JSON にするもの）
 * @param {string[]} args  mod のあとの引数（命令と、エンジン名）
 */
async function buildModResult([command, name]) {
  if (!Object.hasOwn(MOD_COMMANDS, command ?? '')) return modError('badCommand', command ?? null);
  const prepared = prepare({ withMachine: command !== 'progress' });
  if (prepared.unavailable) return modError(prepared.unavailable);
  return MOD_COMMANDS[command](prepared, name);
}

async function main() {
  if (process.argv[2] === MOD_ARG) {
    process.stdout.write(JSON.stringify(await buildModResult(process.argv.slice(3))));
    return;
  }
  const message = await buildMessage(readHookInput());
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptExpansion',
      additionalContext: `voice-reply の setup の結果:\n\n\`\`\`text\n${message}\n\`\`\``,
    },
  }));
}

main().catch(() => {
  // 何があってもコマンドの実行は止めない（mod は、答えがなければ、結果を出せなかったと知らせる）
});
