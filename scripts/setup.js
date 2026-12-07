#!/usr/bin/env node
/**
 * UserPromptExpansion フック: /voice-reply:setup を受けて、読み上げエンジンの一覧・説明・入れ始め・進み具合を出す
 *
 * hooks/hooks.json で UserPromptExpansion に matcher「^voice-reply:setup$」で登録する。
 * toggle.js と同じく、結果を additionalContext で Claude に伝える（コマンドの実行はブロックしない）。
 * Claude にシェルを実行させないので、OS やシェル、許可の設定に左右されない。
 *
 *   引数なし                    エンジンごとの一覧（状態、要るもの、外に送るもの、次に打つコマンド）。落とさない
 *   （エンジン名）              そのエンジンの説明（何を、どこに、どれだけ落とすか、外に送るもの、ライセンス）。落とさない
 *   （エンジン名） install      入れ始める。表の版が入っていないか（流れの 0）、エンジンが動いていないか（流れの 1）、
 *                               前提（流れの 2）をここで確かめてから、入れる処理（setup-worker.js）をフックから切り離して起動する。
 *                               初めて入れるときに落とすのは、install と書いたときだけ（すでに入れたエンジンは、表の版が上がると、入力と
 *                               読み上げのときに、聞かずに裏で落として入れ替える。engines/replacer.js）。入っていれば、落とさず、起動もせず、
 *                               入っていると知らせる。
 *                               表と違う版が入っていれば、前提を確かめてから、入れ替えの処理（setup-worker.js の replace。
 *                               engines/replacer.js）を起動して、表の版に入れ替える。古い版なら（プラグインの更新で表の版が上がったとき）、
 *                               読み上げで使うときに自動で始まる入れ替えを、今すぐ始める（続けて失敗して間をあけている間でも始める）。
 *                               表の版より新しい版か、比べられない版なら（表を古い版に戻したときなど）、自動では入れ替えないので、
 *                               ここで表の版に入れ直す（issue #58）。ポートで動いていても始めるのは、入っている版を見張り役が
 *                               動かしているときだけ。利用者が起動したエンジンがポートで動いているとき、ほかのものがポートを使っているとき、
 *                               VOICE_REPLY_（接頭辞）_URL を変えているときは、入れ替えない（利用者のエンジンと、URL を変えたエンジンには触らない）
 *   status                      進み具合と結果。落とさない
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
const { enginePaths, isInstalled, isInstalling, isReplacing, runnableEngine, readState } = require('./engines/engine-files');
const { findProblems, assetFor } = require('./engines/installer');
const { canAutoStart, keeperStatus, startReplace } = require('./engines/keeper-client');
const { readReplaceState, retryAt } = require('./engines/replacer');
const { readRecord } = require('./engines/keeper-record');
const { keeperMinutes } = require('./engines/keeper');
const text = require('./engines/setup-text');
const engineVoice = require('./voices/engine-voice');

const WORKER = path.join(__dirname, 'setup-worker.js');

function readHookInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/**
 * 引数を読む。使えない形なら null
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

/** エンジンの様子（engines/setup-text.js の EngineView） */
async function engineView(engine, dataDir, machine) {
  const paths = enginePaths(dataDir, engine, machine.platform);
  const replace = readReplaceState(paths);
  return {
    engine,
    paths,
    asset: assetFor(engine, machine.platform, machine.arch),
    installing: isInstalling(paths),
    installed: isInstalled(paths, engine),
    current: runnableEngine(engine, paths),
    replacing: isReplacing(paths),
    replace,
    replaceRetryAt: retryAt(replace),
    state: readState(paths),
    port: await probeEngine(engine),
    keeper: await keeperStatus(engine, dataDir),
    autoStart: canAutoStart(engine, paths, process.env),
    customUrl: engineVoice.usesCustomUrl(engine, process.env),
    record: readRecord(paths),
    idleMinutes: keeperMinutes(engine, process.env).idle,
  };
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
 */
async function install(engine, dataDir, machine) {
  const view = await engineView(engine, dataDir, machine);
  // 表の版が入っていて入れ替えの処理が動いているのは、古い版のフォルダを消し直しているときなので、入れ替えている途中とは出さない
  if (view.replacing && !view.installed) return text.alreadyReplacingText(view);
  if (view.installing) return text.alreadyInstallingText(engine);
  if (view.installed) return text.installedText(view, machine);
  // 表と違う版が入っている（表の版は入っていないので、起動する版があれば、表と違う版）
  const otherVersion = view.current !== null;
  // URL を変えているエンジンには触らない
  if (otherVersion && view.customUrl) return text.customUrlText(view);
  // ポートで動いていても入れ替えを始めるのは、入っている版を見張り役が動かしているときだけ（入れ替えは、見張り役が止まるのを待ってから確かめる）。
  // 利用者が起動したエンジン（見張り役がいない）と、ほかのもの（OTHER）には触らない
  const managed = otherVersion && view.keeper !== null;
  if (view.port === PortState.RUNNING && !managed) return text.foundRunningText(view);
  if (view.port === PortState.OTHER) return text.portBusyText(engine);
  const problems = findProblems(engine, view.paths, {
    platform: machine.platform,
    arch: machine.arch,
    release: osRelease(),
    freeBytes: machine.freeBytes,
    canExtract: canExtract7z(platformOf(machine.platform).tar),
  });
  if (problems.length > 0) return text.problemsText(engine, problems);
  if (otherVersion) {
    if (!(await startReplace(engine, dataDir, process.env))) {
      return `${engine.displayName} を ${engine.version} に入れ替える処理を起動できなかった。何も落としていない。`;
    }
    return text.replaceStartedText(view);
  }
  try {
    await startWorker(engine, dataDir);
  } catch (err) {
    return `${engine.displayName} を入れる処理を起動できなかった（${err.message}）。何も落としていない。`;
  }
  return text.installStartedText(engine);
}

/** フックの結果の文（Claude に渡す） */
async function buildMessage(input) {
  const dataDir = getDataDir();
  if (!dataDir) {
    return 'voice-reply の setup を使えなかった（Claude Code からプラグインのデータフォルダが渡されなかった）。';
  }
  const platform = platformOf();
  if (platform === null) {
    return 'voice-reply の setup は、Mac と Windows でだけ使える（読み上げも Mac と Windows でだけ動く）。';
  }
  const args = typeof input.command_args === 'string' ? input.command_args : '';
  const command = parseArgs(args);
  if (command === null) return text.usageText(args.trim(), ENGINES);
  fs.mkdirSync(dataDir, { recursive: true });
  const machine = {
    platform: process.platform,
    platformName: platform.name,
    arch: process.arch,
    freeBytes: freeSpace(dataDir),
    totalMemory: os.totalmem(),
  };
  switch (command.action) {
    case 'install':
      return install(command.engine, dataDir, machine);
    case 'describe':
      return text.describeText(await engineView(command.engine, dataDir, machine), machine);
    case 'status':
      return text.statusText(await Promise.all(ENGINES.map((engine) => engineView(engine, dataDir, machine))), machine);
    default:
      return text.listText(await Promise.all(ENGINES.map((engine) => engineView(engine, dataDir, machine))), machine);
  }
}

async function main() {
  const message = await buildMessage(readHookInput());
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptExpansion',
      additionalContext: `voice-reply の setup の結果:\n\n\`\`\`text\n${message}\n\`\`\``,
    },
  }));
}

main().catch(() => {
  // 何があってもコマンドの実行は止めない
});
