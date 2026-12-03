/**
 * エンジンを入れる（/voice-reply:setup （エンジン名） install）
 *
 * 流れ（issue #38 の「流れ（install）」）:
 *   0. 表の版がすでに入っていれば、落とさず、起動もせず、「入っている」と知らせて終える。                 … setup.js（フック）が行う
 *   1. エンジンのポートで、何が動いているかを見る（engines/probe.js）。表のエンジンが動いていれば、それを使うことにして何も入れない。
 *      ほかのものが応答したら、ポートがほかに使われていると知らせて止める。                               … setup.js（フック）が行う
 *   2. 前提を確かめる（findProblems()）。足りなければ、何が足りないかと、どうすればよいかを出して止める。   … setup.js（フック）が行う
 *   3. 表の版の配布物を GitHub のリリースから落とし、表の sha256 と比べる。                                 … install()（setup-worker.js が、フックから切り離したプロセスで動かす）
 *   4. tar -xf で（版）.partial に展開し、終わったら（版）に名前を変える（install()）。配布物は消す。
 *   5. 表の引数で起動し、/version が応答するまで待つ（上限 5 分）。/engine_manifest の uuid、/version の版が表の版か、
 *      /speakers に声が出るかを確かめ、確かめたらエンジンを止める。
 *   6. 結果を state.json に書く。
 *
 * エンジンを止めるのは、動かすのを、選んだ声のエンジンだけにするため（エンジンが増えたときに、使っていないエンジンが
 * 動きっぱなしになってメモリを食わないようにする。選んだ声のエンジンを動かす処理は、ロードマップの 4 回目の PR と #29 で作る）。
 * 5 の直前に、表のエンジンがほかで動き始めていたとき（アプリを開いたなど）は、起動せずにそのエンジンを確かめ、止めない。
 * どの段で失敗しても、起動したエンジンは止め、途中のファイル（.download と .partial）と、この実行で作ったエンジンのフォルダ（（版））を消す。
 * 確かめ終わっていないエンジンのフォルダを、ディスクに残さないため（入っているかは、state.json でも見るので（engine-files.js の isInstalled()）、
 * 消せずに残っても、もう一度 install を打てば入れ直せる）。
 * 消せなかったときは、そのことと、何を消せばよいかを state.json に書く（cleanupError）。読み上げは今までどおり続く。
 *
 * エンジンごとの違いは、すべて表（engines/catalog.js）から引く。OS ごとの違いは engines/platforms.js から引く。
 */
'use strict';

const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { GITHUB_URL } = require('./catalog');
const { platformOf } = require('./platforms');
const { PortState, engineUrl, probeEngine } = require('./probe');
const { writeState } = require('./engine-files');

/** 落とす途中で、これより長く何も届かなければやめる */
const STALL_TIMEOUT_MS = 60 * 1000;
/** 展開を待つ上限 */
const EXTRACT_TIMEOUT_MS = 30 * 60 * 1000;
/** 起動してから /version が応答するまで待つ上限 */
const START_TIMEOUT_MS = 5 * 60 * 1000;
/** /version を問い合わせる間隔 */
const POLL_INTERVAL_MS = 1000;
/** 止めてから、エンジンが終わるのを待つ上限。過ぎたら強制的に終わらせる */
const STOP_TIMEOUT_MS = 15 * 1000;
/** 起動の確かめの問い合わせ（/version、/engine_manifest、/speakers）を待つ上限 */
const REQUEST_TIMEOUT_MS = 10 * 1000;
/** 落としている間に、進み具合を state.json に書く間隔 */
const PROGRESS_INTERVAL_MS = 1000;
/** tar のエラーの出力は、終わりのこの文字数だけを残す */
const TAR_ERROR_CHARS = 500;

const GB = 1000 ** 3;

/** 使う人に見せる失敗（何が起きたかと、どうすればよいかの文を持つ） */
class SetupError extends Error {}

/** バイト数を GB にする（10 GB より小さいときは小数 2 桁まで。例：0.52 GB、3 GB、1.9 GB、267 GB） */
function formatGb(bytes) {
  const gb = bytes / GB;
  return `${gb >= 10 ? Math.round(gb) : Number(gb.toFixed(2))} GB`;
}

/** この PC 向けの配布物。ないときは null */
function assetFor(engine, platform, arch) {
  return engine.assets[`${platform}-${arch}`] ?? null;
}

/**
 * 入れる前に確かめる（流れの 2）。足りないことの文（何が足りないかと、どうすればよいか）の並びを返す。足りていれば空の並び
 * @param {object} engine  表のエンジン
 * @param {object} paths   engine-files.js の enginePaths() が返すもの
 * @param {object} facts   この PC のこと
 *   platform, arch  process.platform と process.arch
 *   release         OS の版（platforms.js の osRelease()）
 *   freeBytes       データフォルダのあるディスクの空き（バイト）。調べられなかったときは null
 *   canExtract      tar で 7z を展開できるか
 */
function findProblems(engine, paths, facts) {
  const platform = platformOf(facts.platform);
  const asset = assetFor(engine, facts.platform, facts.arch);
  if (asset === null) {
    const available = Object.keys(engine.assets).join('、');
    return [`この PC（${platform.name}、${facts.arch}）向けの ${engine.displayName} の配布物はない（あるのは ${available}）。`];
  }
  const problems = [];
  const minOs = engine.minOs[facts.platform];
  if (facts.release < minOs.release) {
    problems.push(`${engine.displayName} ${engine.version} は ${minOs.name} 以降で動く。OS を新しくしてから、もう一度入れる。`);
  }
  if (facts.freeBytes === null) {
    problems.push('ディスクの空きを確かめられなかった。Node.js が 18.15 より古いときは確かめられないので、新しくしてから、もう一度入れる。');
  } else if (facts.freeBytes < engine.freeSpace) {
    problems.push(
      `ディスクの空きが足りない（今の空きは ${formatGb(facts.freeBytes)}、要るのは ${formatGb(engine.freeSpace)} 以上）。` +
        '空きを作ってから、もう一度入れる。',
    );
  }
  if (!facts.canExtract) {
    problems.push(
      `${platform.tar} で 7z を展開できない（展開に要る bsdtar と liblzma がない）。` +
        'OS を新しくするか、エンジンを自分で入れて起動する（README の「setup を使わずに入れる」を参照）。',
    );
  }
  if (platform.maxPath !== null) {
    const longest = path.join(paths.partial, asset.root).length + engine.longestPath;
    if (longest > platform.maxPath) {
      problems.push(
        `置き場所のパスが長すぎる（一番長いところで ${longest} 文字になり、上限の ${platform.maxPath} 文字を超える）。` +
          'エンジンを自分で短いパスの場所に入れて起動する（README の「setup を使わずに入れる」を参照）。',
      );
    }
  }
  return problems;
}

/** ms ミリ秒待つ */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** フォルダの中のファイルの大きさの合計（バイト）。シンボリックリンクはたどらない */
function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    total += entry.isDirectory() ? folderSize(entryPath) : fs.lstatSync(entryPath).size;
  }
  return total;
}

/**
 * setup の状態（state.json）を書く係。書くのはこの係だけにする（フックは読むだけ）。
 * 落としている間の進み具合は、PROGRESS_INTERVAL_MS ごとに書く（書けなくても、入れるのは続ける）
 */
class StateWriter {
  #paths;
  #state;
  #lastProgressAt = 0;

  constructor(paths, state) {
    this.#paths = paths;
    this.#state = state;
  }

  /** 状態に fields を足して書く */
  write(fields) {
    this.#state = { ...this.#state, ...fields, updatedAt: new Date().toISOString() };
    writeState(this.#paths, this.#state);
  }

  /** 落とした量を書く（間隔をあけて） */
  progress(downloaded, total) {
    const now = Date.now();
    if (now - this.#lastProgressAt < PROGRESS_INTERVAL_MS) return;
    this.#lastProgressAt = now;
    try {
      this.write({ downloaded, total });
    } catch {
      // 次の書き込みで書ければよい
    }
  }
}

/**
 * 落としたものを handle に書き足す。書けなければ、ディスクのことを伝える SetupError を投げる
 * （落とす側の失敗（ネットワーク）と分けるため、書き込みの失敗は、ここで SetupError にする）。
 * 1 回の書き込みで全部を書けるとは限らない（書けた量は bytesWritten）ので、書けなかった残りを、全部書けるまで続けて書く。
 * 1 回の書き込みで 1 バイトも進まなければ、書き込みの失敗にする（止まらずに書き続けないため）
 */
async function writeChunk(handle, chunk, file, folder) {
  const cannotWrite = (reason) =>
    new SetupError(`${file.name} を ${folder} に書けなかった（${reason}）。データフォルダ（${folder}）に書き込めるかを確かめてから、もう一度入れる。`);
  let written = 0;
  while (written < chunk.length) {
    let bytesWritten;
    try {
      ({ bytesWritten } = await handle.write(chunk, written, chunk.length - written));
    } catch (err) {
      // 前提の確かめのあとに、ほかのものがディスクを使ったときなど（ディスクの空きを作れば直る）
      if (err.code === 'ENOSPC') {
        throw new SetupError(`${file.name} を落とす途中で、ディスクの空きがなくなった。${folder} のあるディスクに空きを作ってから、もう一度入れる。`);
      }
      throw cannotWrite(err.message);
    }
    if (bytesWritten === 0) throw cannotWrite('1 回の書き込みで、1 バイトも進まなかった');
    written += bytesWritten;
  }
}

/**
 * 1 つのファイルを落として handle に書き足し、sha256 を返す。表の大きさと違えば失敗にする。
 * 書き込みの失敗は writeChunk() が SetupError にするので、ここで受ける SetupError でない失敗は、落とす側（fetch と、本文の読み込み）の失敗
 * @param {(bytes: number) => void} onBytes  届いたバイト数を知らせる
 * @param {string} folder  落としたものを書くフォルダ（書けなかったときに、どこを確かめるかを伝える）
 */
async function downloadFile(url, file, handle, onBytes, folder) {
  const abort = new AbortController();
  let timer;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), STALL_TIMEOUT_MS);
  };
  restartTimer();
  const hash = crypto.createHash('sha256');
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.ok) {
      throw new SetupError(`${file.name} を落とせなかった（HTTP ${response.status}）。しばらくしてから、もう一度入れる。`);
    }
    let size = 0;
    for await (const chunk of response.body) {
      restartTimer();
      hash.update(chunk);
      size += chunk.length;
      await writeChunk(handle, chunk, file, folder);
      onBytes(chunk.length);
    }
    if (size !== file.size) {
      throw new SetupError(`${file.name} の大きさが、このプラグインに書いてある大きさと合わない（落としたのは ${size} バイト、書いてあるのは ${file.size} バイト）。もう一度入れる。`);
    }
  } catch (err) {
    if (err instanceof SetupError) throw err;
    if (abort.signal.aborted) {
      throw new SetupError(
        `${file.name} を落とす途中で、${STALL_TIMEOUT_MS / 1000} 秒のあいだ何も届かなかった。ネットワークを確かめてから、もう一度入れる。`,
      );
    }
    throw new SetupError(`${file.name} を落とせなかった（${err.cause?.message ?? err.message}）。ネットワークを確かめてから、もう一度入れる。`);
  } finally {
    clearTimeout(timer);
  }
  return hash.digest('hex');
}

/** 配布物を落とし（分かれていれば順につなぎ）、ファイルごとに表の sha256 と比べる（流れの 3） */
async function downloadAsset(engine, asset, paths, writer) {
  const total = asset.files.reduce((sum, file) => sum + file.size, 0);
  let downloaded = 0;
  writer.write({ step: 'download', downloaded, total });
  const handle = await fs.promises.open(paths.archive, 'w');
  try {
    for (const file of asset.files) {
      const url = `${GITHUB_URL}/${engine.repository}/releases/download/${engine.version}/${file.name}`;
      const onBytes = (bytes) => {
        downloaded += bytes;
        writer.progress(downloaded, total);
      };
      const sha256 = await downloadFile(url, file, handle, onBytes, paths.base);
      if (sha256 !== file.sha256) {
        throw new SetupError(
          `${file.name} の sha256 が、このプラグインに書いてある値と合わない（落としたものは ${sha256}）。落とす途中で壊れたか、配布物が差し替えられた。` +
            'もう一度入れても合わないときは、このプラグインの更新を待つ。',
        );
      }
    }
  } finally {
    await handle.close();
  }
  writer.write({ downloaded, total });
}

/** tar を動かし、終わるのを待つ。失敗したら、tar のエラーの出力の終わりを添えて SetupError を投げる */
function runTar(tar, args) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(tar, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let errors = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      errors = (errors + text).slice(-TAR_ERROR_CHARS);
    });
    const timer = setTimeout(() => child.kill(), EXTRACT_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new SetupError(`${tar} を起動できなかった（${err.message}）。`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const reason = signal === null ? `終了コード ${code}` : `${EXTRACT_TIMEOUT_MS / 60000} 分たっても終わらなかった`;
      reject(new SetupError(`配布物を展開できなかった（${reason}）。${errors.trim()}`.trim()));
    });
  });
}

/** 配布物を（版）.partial に展開し、展開したエンジンのフォルダ（.partial の中）のパスを返す（流れの 4） */
async function extractAsset(engine, asset, paths, platform, writer) {
  writer.write({ step: 'extract' });
  fs.rmSync(paths.partial, { recursive: true, force: true });
  fs.mkdirSync(paths.partial, { recursive: true });
  await runTar(platformOf(platform).tar, ['-xf', paths.archive, '-C', paths.partial]);
  const root = path.join(paths.partial, asset.root);
  const executable = engine.executable[platform];
  if (!fs.existsSync(path.join(root, executable))) {
    throw new SetupError(`展開したものの中に ${asset.root}/${executable} がなかった。配布物の形が変わった。このプラグインの更新を待つ。`);
  }
  return root;
}

/**
 * 確かめるために起動したエンジン（この処理の子プロセス。確かめたら止める）。
 * 標準出力は捨て、標準エラー出力だけを engine.log に書く（起動のたびに作り直す）。
 * 標準出力には、読んだ文章の入ったアクセスログが出るため（どちらのエンジンも、アクセスログは標準出力に出る。2026-12-03 に確かめた）
 */
class LaunchedEngine {
  #child;
  /** エンジンが終わったら（起動できなかったときも）resolve する */
  #exited;
  /** エンジンが終わった理由。動いている間は null */
  #ended = null;

  constructor(engine, paths) {
    const log = fs.openSync(paths.log, 'w');
    try {
      this.#child = childProcess.spawn(paths.executable, engine.args, {
        cwd: paths.install,
        stdio: ['ignore', 'ignore', log],
        windowsHide: true,
      });
    } finally {
      fs.closeSync(log);
    }
    this.#exited = new Promise((resolve) => {
      this.#child.once('error', (error) => {
        this.#ended = `起動できなかった（${error.message}）`;
        resolve();
      });
      this.#child.once('exit', (code, signal) => {
        this.#ended = `起動の途中で終わった（${signal === null ? `終了コード ${code}` : signal}）`;
        resolve();
      });
    });
  }

  /** エンジンが終わった理由。動いている間は null */
  get ended() {
    return this.#ended;
  }

  /**
   * 止めて、終わるのを待つ。STOP_TIMEOUT_MS のうちに終わらなければ、強制的に終わらせる。reject しない。
   * Mac では kill() が SIGTERM を送り、エンジンが自分で終わる。Windows には POSIX のシグナルがないので、
   * kill() はシグナルの名前によらず、そのまま強制終了になる（Node の決まり）。
   * AivisSpeech Engine は、起動の途中の約 3 秒だけ子のプロセスを動かし、その子は自分で終わるので、止める時点ではいない。
   * そのため、Windows で親のプロセスだけを強制終了しても、プロセスは残らない（2026-12-03 に Windows 11 で確かめた）。
   * エンジンの版を上げたら、止めたあとにプロセスが残らないかを確かめ直す
   */
  async stop() {
    if (this.#ended !== null) return;
    this.#child.kill();
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS);
    });
    const exited = await Promise.race([this.#exited.then(() => true), timedOut]);
    clearTimeout(timer);
    if (exited) return;
    this.#child.kill('SIGKILL');
    await this.#exited;
  }
}

/** url の JSON。2xx でなければ例外を投げる */
async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** /version が応答するか */
async function respondsToVersion(engine) {
  try {
    await getJson(`${engineUrl(engine)}/version`);
    return true;
  } catch {
    return false;
  }
}

/**
 * 起動に失敗したときに確かめるログ。engine.log と、エンジンが自分で書くログ（表に書いてあるエンジンだけ）
 * （AivisSpeech Engine は、標準エラー出力にほとんど何も出さず、自分のデータの Logs に書くため）
 */
function logsToCheck(engine, paths, platform) {
  const ownLog = engine.logFiles?.[platform];
  return ownLog === undefined ? `エンジンのログ（${paths.log}）` : `エンジンのログ（${paths.log} と、エンジンが自分で書く ${ownLog}）`;
}

/** 起動したエンジンの /version が応答するまで待つ（流れの 5）。エンジンが先に終わったとき、時間が来たときは SetupError を投げる */
async function waitUntilReady(engine, launched, paths, platform) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await respondsToVersion(engine)) return;
    if (launched.ended !== null) break;
    await sleep(POLL_INTERVAL_MS);
  }
  const reason = launched.ended ?? `${START_TIMEOUT_MS / 60000} 分たっても応答しなかった`;
  throw new SetupError(`${engine.displayName} が${reason}。${logsToCheck(engine, paths, platform)}を確かめてから、もう一度入れる。`);
}

/** 確かめるために、エンジンの endpoint の JSON を取る。取れなければ SetupError を投げる（what は、取るものの名前） */
async function getForCheck(engine, endpoint, what) {
  try {
    return await getJson(`${engineUrl(engine)}${endpoint}`);
  } catch (err) {
    throw new SetupError(`${what}（${endpoint}）を取れなかった（${err.message}）。`);
  }
}

/**
 * 動いているのが表のエンジンで、声が入っているかを確かめる（流れの 5）。声の一覧（/speakers の中身）を返す。
 * この実行で起動したエンジン（launched が true）は、/version の版が表の版かも確かめる。
 * 起動する前からポートで動いていたエンジン（アプリなど）は、版が違っても失敗にしない（入れたファイルは、sha256 で照らしてあるため）
 */
async function verifyEngine(engine, launched) {
  if ((await probeEngine(engine, REQUEST_TIMEOUT_MS)) !== PortState.RUNNING) {
    throw new SetupError(`ポート ${engine.port} で応答したのは ${engine.displayName} ではなかった（/engine_manifest の uuid が違う）。`);
  }
  if (launched) {
    const version = await getForCheck(engine, '/version', '版');
    if (version !== engine.version) {
      throw new SetupError(
        `ポート ${engine.port} で応答した ${engine.displayName} の版が ${JSON.stringify(version)} で、入れた ${engine.version} と違った。` +
          `ほかで動いている ${engine.displayName}（アプリなど）があれば止めてから、もう一度入れる。`,
      );
    }
  }
  const speakers = await getForCheck(engine, '/speakers', '声の一覧');
  if (!Array.isArray(speakers) || speakers.length === 0) throw new SetupError('声が 1 つも入っていなかった（/speakers が空）。');
  return speakers;
}

/** 途中のファイルを消す */
function removePartialFiles(paths) {
  fs.rmSync(paths.archive, { force: true });
  fs.rmSync(paths.partial, { recursive: true, force: true });
}

/**
 * 失敗したときに、途中のファイル（配布物と .partial）と、この実行で作ったエンジンのフォルダ（created のとき）を消す。
 * 1 つを消せなくても、残りは消す。消せなかったものがあれば、その理由を「、」でつないで返す。すべて消せたら null。
 * エンジンのフォルダは、止めたばかりのエンジンのファイルを、OS がまだ放していないことがあるので、何回か試す（maxRetries）
 */
function removeFailedFiles(paths, created) {
  const targets = [
    [paths.archive, {}],
    [paths.partial, { recursive: true }],
    ...(created ? [[paths.install, { recursive: true, maxRetries: 5 }]] : []),
  ];
  const errors = targets.flatMap(([target, options]) => {
    try {
      fs.rmSync(target, { force: true, ...options });
      return [];
    } catch (err) {
      return [err.message];
    }
  });
  return errors.length === 0 ? null : errors.join('、');
}

/**
 * エンジンを入れる（流れの 3〜6）。結果は state.json に書く。どんなときも reject しない
 * @param {object} engine  表のエンジン
 * @param {object} paths   engine-files.js の enginePaths() が返すもの
 * @param {{ platform: string, arch: string }} machine  process.platform と process.arch
 * @returns {Promise<object[]|null>}  入れられたら、確かめたときの声の一覧（/speakers の中身）。失敗したら null
 */
async function install(engine, paths, { platform, arch }) {
  const writer = new StateWriter(paths, {
    engine: engine.name,
    version: engine.version,
    port: engine.port,
    status: 'installing',
    startedAt: new Date().toISOString(),
  });
  let launched = null;
  /** この実行でエンジンのフォルダ（（版））を作ったか。作ったものだけを、失敗したときに消す */
  let created = false;
  try {
    removePartialFiles(paths);
    const asset = assetFor(engine, platform, arch);
    await downloadAsset(engine, asset, paths, writer);
    const root = await extractAsset(engine, asset, paths, platform, writer);
    fs.rmSync(paths.install, { recursive: true, force: true });
    fs.renameSync(root, paths.install);
    created = true;
    removePartialFiles(paths);
    writer.write({ step: 'start' });
    const portState = await probeEngine(engine);
    if (portState === PortState.OTHER) {
      throw new SetupError(`ポート ${engine.port} をほかのものが使っている。それを止めてから、もう一度入れる。`);
    }
    if (portState === PortState.NONE) {
      launched = new LaunchedEngine(engine, paths);
      await waitUntilReady(engine, launched, paths, platform);
    }
    const speakers = await verifyEngine(engine, launched !== null);
    await launched?.stop();
    writer.write({
      status: 'done',
      launched: launched !== null,
      installDir: paths.install,
      diskUsage: folderSize(paths.install),
      voices: speakers.length,
      sends: engine.sends.summary,
      finishedAt: new Date().toISOString(),
    });
    return speakers;
  } catch (err) {
    // エンジンのファイルを消す前に止める（Windows では、動いているプロセスのファイルを消せないため）
    await launched?.stop();
    const cleanupError = removeFailedFiles(paths, created);
    const message = err instanceof SetupError ? err.message : `思いがけない失敗（${err.message}）。もう一度入れる。`;
    try {
      writer.write({ status: 'failed', error: message, cleanupError, finishedAt: new Date().toISOString() });
    } catch {
      // 状態を書けないときは、知らせる手段がない
    }
    return null;
  }
}

module.exports = { findProblems, install, assetFor, formatGb };
