#!/usr/bin/env node
/**
 * 本物のエンジンを、setup の install と同じ流れで落として入れ、起動して読ませて確かめる（issue #50。.github/workflows/real-engine.yml が動かす）
 *
 *   node .github/scripts/real-engine/check.js （エンジン名）
 *
 * 流れ（通らなかったときに、どの段で止まったかが分かるよう、段ごとにログを分け、失敗には段の名前を付ける）:
 *   1. 入れる：フック（scripts/setup.js）に「（名前） install」を渡す。フックが前提を確かめ、入れる処理（scripts/setup-worker.js）を
 *      切り離して起動する。入れる処理は、落とす、sha256 で照らす、展開する、起動して /version・/engine_manifest・/speakers を確かめる、
 *      止める、を行う（scripts/engines/installer.js）。state.json の step が変わったところで、段の時間を区切る
 *   2. 入れる処理が止めたエンジンの、プロセスとポートが残っていないか
 *   3. 起動する：scripts/engines/launched-engine.js で起動し、/version が応答するまで待つ
 *   4. 確かめる：/version が表の版か、/engine_manifest の uuid が表の uuid か（scripts/engines/probe.js も）、/speakers に表の初期の声があるか
 *   5. 前もって読み込む：/initialize_speaker（scripts/voices/engine-voice.js の preload()）
 *   6. 読ませる：初期の声で 1 文を読む（engine-voice.js の speak()。/speakers → /audio_query → /synthesis）。音は鳴らさず、WAV の形を確かめる
 *   7. 止める：launched-engine.js の stop()。プロセスとポートが残っていないか
 *
 * プラグインのコードは直さずに使う。差し替えるのは、音を鳴らす部品（scripts/lib/wav-player.js の createWavPlayer）だけで、
 * 鳴らす代わりに WAV を受け取る。エンジンへの要求は、fetch を包んで、行き先（パスだけ。読む文章は出さない）、応答、かかった時間をログに出す。
 * データフォルダ（CLAUDE_PLUGIN_DATA）は、実行環境の一時フォルダ（RUNNER_TEMP）の下にする。
 * 測った値（段ごとの時間、ディスクの空き、メモリの最大、外への通信先）は、ログの終わりと、ジョブの概要（GITHUB_STEP_SUMMARY）に出す。
 *
 * このファイルは scripts/ の外に置くので、カバレッジ（npm run test:coverage は scripts/ の下だけを数える）には入らない。
 */
'use strict';

const childProcess = require('node:child_process');
const dns = require('node:dns');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..', '..');

// 音を鳴らす部品を、WAV を受け取る偽物に差し替える。engine-voice.js は、読み込むときに createWavPlayer を取り出すので、その前に差し替える
const wavPlayer = require('../../../scripts/lib/wav-player');

const capturedWavs = [];
wavPlayer.createWavPlayer = () => ({
  async play(file) {
    capturedWavs.push(fs.readFileSync(file));
    return { played: true, started: true };
  },
  stop() {},
  close() {},
});

const { findEngine } = require('../../../scripts/engines/catalog');
const { enginePaths, readState } = require('../../../scripts/engines/engine-files');
const { LaunchedEngine } = require('../../../scripts/engines/launched-engine');
const { PortState, engineUrl, probeEngine } = require('../../../scripts/engines/probe');
const { platformOf } = require('../../../scripts/engines/platforms');
const engineVoice = require('../../../scripts/voices/engine-voice');
const { Watcher, listEngineProcesses, dnsNames } = require('./watcher');

/** 入れる処理（フックから、入れ終わるまで）を待つ上限 */
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;
/** フックが入れる処理を起動してから、state.json ができるまでを待つ上限 */
const STATE_APPEAR_TIMEOUT_MS = 30 * 1000;
/** state.json を読む間隔 */
const STATE_POLL_MS = 250;
/** 起動してから /version が応答するまで待つ上限（installer.js と同じ） */
const START_TIMEOUT_MS = 5 * 60 * 1000;
/** 起動を待つ間に /version を問い合わせる間隔 */
const START_POLL_MS = 250;
/** エンジンへの 1 つの要求を待つ上限 */
const REQUEST_TIMEOUT_MS = 60 * 1000;
/** 止めたあと、プロセスとポートがなくなるまで待つ上限 */
const STOPPED_TIMEOUT_MS = 20 * 1000;
/** 読ませる文 */
const SENTENCE = '本物のエンジンで、読み上げを確かめています。';
/** 読ませた WAV の長さとして、ありえる範囲（秒） */
const WAV_SECONDS_RANGE = [1, 20];
/** ログに出す、エンジンが自分で書くログの終わりの行数 */
const OWN_LOG_LINES = 400;
/**
 * 外への通信先を見分けるために引く名前。エンジンの表の sends に書いた送り先（AivisHub）と、初めての起動でモデルを落とす先（Hugging Face）。
 * 測るためだけに使い、通信先で通す・通さないは決めない
 */
const HOSTS_TO_MATCH = [
  'api.aivis-project.com',
  'hub.aivis-project.com',
  'huggingface.co',
  'cdn-lfs.hf.co',
  'cdn-lfs-us-1.hf.co',
  'cas-bridge.xethub.hf.co',
  'cas-server.xethub.hf.co',
  'transfer.xethub.hf.co',
];

/** 段の名前（ログ、概要、失敗の見出しに出す） */
const PHASES = {
  hook: '1-0 フック（前提の確かめ）',
  download: '1-1 落とす（sha256 で照らす）',
  extract: '1-2 展開する',
  start: '1-3 入れる処理の起動と確かめと停止',
  installed: '2 入れる処理が止めたあと',
  launch: '3 起動する',
  verify: '4 確かめる',
  preload: '5 前もって読み込む',
  synthesis: '6 読ませる',
  stop: '7 止める',
  after: '止めたあと',
};

/** どの段で通らなかったかを持つ失敗 */
class CheckError extends Error {
  constructor(phase, message) {
    super(message);
    this.phase = phase;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message) {
  console.log(message);
}

/** ログの折りたたみ（GitHub Actions の ::group::）の中で fn を動かす */
async function group(title, fn) {
  log(`::group::${title}`);
  try {
    return await fn();
  } finally {
    log('::endgroup::');
  }
}

/** ミリ秒を、小数 1 桁の秒にする */
function seconds(ms) {
  return ms === null || ms === undefined ? null : Number((ms / 1000).toFixed(1));
}

/** バイト数を、小数 2 桁の GB（10 の 9 乗バイト）にする */
function gb(bytes) {
  return bytes === null || bytes === undefined ? null : Number((bytes / 1000 ** 3).toFixed(2));
}

/** 表の場所の書き方（~ と %名前%）を、この PC のパスにする */
function expandPath(text) {
  return text.replace(/^~/, os.homedir()).replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole);
}

/** フォルダの中のファイルの大きさの合計（バイト）。シンボリックリンクはたどらない。ないときは null */
function folderSize(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  let total = 0;
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    try {
      total += entry.isDirectory() ? (folderSize(entryPath) ?? 0) : fs.lstatSync(entryPath).size;
    } catch {
      // 数えている間に消えたものは数えない
    }
  }
  return total;
}

/** フォルダの中身を、depth 段の深さまで、大きさを付けて並べる（ログに出す） */
function listFolder(dir, depth, indent = '') {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [`${indent}（ない）`];
  }
  return entries.flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    const size = entry.isDirectory() ? folderSize(entryPath) : fs.lstatSync(entryPath).size;
    const line = `${indent}${entry.name}${entry.isDirectory() ? '/' : ''}  ${gb(size)} GB`;
    return entry.isDirectory() && depth > 1 ? [line, ...listFolder(entryPath, depth - 1, `${indent}  `)] : [line];
  });
}

/** コマンドの出力（1 行目まで、または全部）。動かせなければ、そのことを返す */
function commandOutput(command, args, { firstLine = true } = {}) {
  const result = childProcess.spawnSync(command, args, { encoding: 'utf8', timeout: 30 * 1000, windowsHide: true });
  if (result.error) return `（動かせなかった：${result.error.message}）`;
  const out = `${result.stdout ?? ''}`.trim();
  return firstLine ? out.split(/\r?\n/)[0] : out;
}

/** ファイルの終わりの lines 行。読めなければ、そのことを返す */
function tailOf(file, lines) {
  try {
    const all = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const head = all.length > lines ? [`（${all.length} 行のうち、終わりの ${lines} 行）`] : [];
    return [...head, ...all.slice(-lines)].join('\n');
  } catch (err) {
    return `（読めなかった：${err.message}）`;
  }
}

/** この実行環境のこと（OS、CPU、メモリ、Node、tar） */
function machineInfo() {
  const info = {
    platform: process.platform,
    arch: process.arch,
    assetKey: `${process.platform}-${process.arch}`,
    osRelease: os.release(),
    osVersion: os.version(),
    cpu: os.cpus()[0]?.model ?? null,
    cpus: os.cpus().length,
    totalMemoryGb: gb(os.totalmem()),
    node: process.version,
    tar: commandOutput(platformOf().tar, ['--version']),
  };
  if (process.platform === 'darwin') {
    info.macos = commandOutput('sw_vers', ['-productVersion']);
    info.cpuBrand = commandOutput('sysctl', ['-n', 'machdep.cpu.brand_string']);
    // Apple シリコンなら 1（Rosetta で動いているプロセスから見ても 1）
    info.appleSilicon = commandOutput('sysctl', ['-n', 'hw.optional.arm64']) === '1';
    // この Node が Rosetta で動いていれば 1
    info.nodeTranslated = commandOutput('sysctl', ['-in', 'sysctl.proc_translated']) === '1';
    info.rosettaInstalled = fs.existsSync('/Library/Apple/usr/share/rosetta/rosetta');
  }
  return info;
}

// エンジンへの要求を、行き先（パスだけ）、応答、かかった時間（応答の頭が届くまで）と一緒にログに出す。/audio_query の答えは、WAV の形と比べるために取っておく
const realFetch = globalThis.fetch;
const requests = [];
let lastQuery = null;
globalThis.fetch = async (url, init = {}) => {
  const { pathname } = new URL(url);
  const method = init.method ?? 'GET';
  const started = Date.now();
  try {
    const response = await realFetch(url, init);
    const ms = Date.now() - started;
    requests.push({ method, pathname, status: response.status, ms });
    log(`  ${method} ${pathname} → ${response.status}（${ms} ミリ秒）`);
    if (pathname === '/audio_query' && response.ok) lastQuery = await response.clone().json();
    return response;
  } catch (err) {
    requests.push({ method, pathname, status: null, ms: Date.now() - started, error: err.message });
    log(`  ${method} ${pathname} → 失敗（${err.cause?.message ?? err.message}）`);
    throw err;
  }
};

/** エンジンの endpoint の JSON（包む前の fetch で取る）。取れなければ、段の名前を付けて失敗にする */
async function getJson(engine, endpoint, phase) {
  let response;
  try {
    response = await realFetch(`${engineUrl(engine)}${endpoint}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new CheckError(phase, `${endpoint} を取れなかった（${err.cause?.message ?? err.message}）`);
  }
  if (!response.ok) throw new CheckError(phase, `${endpoint} が ${response.status} を返した`);
  return response.json();
}

/** ポートで何かが待ち受けているか（つながれば true） */
function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** node でスクリプトを動かし、標準入力に input を渡して、終わるのを待つ（{ code, stdout, stderr }） */
function runNode(script, input, env) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, [script], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (text) => {
      stdout += text;
    });
    child.stderr.on('data', (text) => {
      stderr += text;
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** WAV の頭を読む（{ format, channels, sampleRate, bitsPerSample, seconds }）。WAV でなければ失敗にする */
function parseWav(buffer) {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new CheckError(PHASES.synthesis, `WAV ではなかった（頭の 12 バイト：${buffer.subarray(0, 12).toString('hex')}）`);
  }
  let fmt = null;
  let dataBytes = null;
  for (let offset = 12; offset + 8 <= buffer.length; ) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        format: buffer.readUInt16LE(offset + 8),
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        byteRate: buffer.readUInt32LE(offset + 16),
        bitsPerSample: buffer.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      dataBytes = Math.min(size, buffer.length - offset - 8);
    }
    offset += 8 + size + (size % 2);
  }
  if (fmt === null || dataBytes === null) throw new CheckError(PHASES.synthesis, 'WAV に fmt か data のかたまりがなかった');
  return { ...fmt, dataBytes, seconds: Number((dataBytes / fmt.byteRate).toFixed(2)) };
}

/** エンジンのプロセスがなくなり、ポートが空くまで待つ。待った時間（ミリ秒）を返す。時間内にならなければ、残っているものを添えて失敗にする */
async function waitUntilStopped(engine, dataDir, phase) {
  const started = Date.now();
  let processes = [];
  let open = false;
  while (Date.now() - started < STOPPED_TIMEOUT_MS) {
    processes = await listEngineProcesses(dataDir);
    open = await portOpen(engine.port);
    if (processes.length === 0 && !open) return Date.now() - started;
    await sleep(500);
  }
  const left = processes.map((proc) => `${proc.pid}（${proc.command}）`).join('、') || 'なし';
  throw new CheckError(phase, `${STOPPED_TIMEOUT_MS / 1000} 秒たっても残っている。エンジンのプロセス：${left}。ポート ${engine.port}：${open ? '待ち受けている' : '空いている'}`);
}

/** 1. 入れる（フックから、入れる処理が終わるまで）。段ごとの時間と、state.json の結果を返す */
async function install(engine, dataDir, paths, watcher) {
  const started = Date.now();
  watcher.phase('hook');
  const hook = await runNode(path.join(REPO, 'scripts', 'setup.js'), JSON.stringify({ command_args: `${engine.name} install` }), {
    ...process.env,
    CLAUDE_PLUGIN_DATA: dataDir,
  });
  const hookMs = Date.now() - started;
  let hookText;
  try {
    hookText = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  } catch {
    hookText = `（フックの出力を読めなかった。終了コード ${hook.code}）\n${hook.stdout}\n${hook.stderr}`;
  }
  log(`フックの答え（${hookMs} ミリ秒）:\n${hookText}`);

  const stepAt = {};
  let state = null;
  for (;;) {
    state = readState(paths);
    if (state === null && Date.now() - started > STATE_APPEAR_TIMEOUT_MS) {
      throw new CheckError(PHASES.hook, `入れる処理が始まらなかった（state.json ができない）。フックの答え：${hookText}`);
    }
    if (state?.step !== undefined && stepAt[state.step] === undefined) {
      stepAt[state.step] = Date.now();
      watcher.phase(state.step);
      log(`${new Date().toISOString()} ${PHASES[state.step] ?? state.step} を始めた`);
    }
    // 入れる処理は、state.json に結果を書いたあと、初期の声を書いてから install.lock を消して終わる
    if ((state?.status === 'done' || state?.status === 'failed') && !fs.existsSync(paths.lock)) break;
    if (Date.now() - started > INSTALL_TIMEOUT_MS) {
      throw new CheckError(PHASES[state?.step] ?? PHASES.hook, `${INSTALL_TIMEOUT_MS / 60000} 分たっても入れ終わらなかった`);
    }
    await sleep(STATE_POLL_MS);
  }
  // 結果を読んだあと、install.lock が消えるまでに、初期の声（state.json の voice）が書き足されていることがあるので、読み直す
  state = readState(paths) ?? state;
  const finishedAt = Date.parse(state.finishedAt);
  if (state.status === 'failed') {
    throw new CheckError(PHASES[state.step] ?? PHASES.hook, `${state.error}${state.cleanupError ? `（消せなかったもの：${state.cleanupError}）` : ''}`);
  }
  const between = (from, to) => (stepAt[from] !== undefined && to !== undefined ? to - stepAt[from] : null);
  return {
    state,
    times: {
      hook: hookMs,
      download: between('download', stepAt.extract),
      extract: between('extract', stepAt.start),
      start: between('start', finishedAt),
      total: finishedAt - started,
    },
  };
}

/** 3. 起動して、/version が応答するまで待つ */
async function launch(engine, paths) {
  const launched = new LaunchedEngine(engine, paths);
  const started = Date.now();
  while (Date.now() - started < START_TIMEOUT_MS) {
    try {
      const response = await realFetch(`${engineUrl(engine)}/version`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return { launched, ms: Date.now() - started };
    } catch {
      // まだ待ち受けていない
    }
    if (launched.ended !== null) throw new CheckError(PHASES.launch, `${engine.displayName} が${launched.ended}`);
    await sleep(START_POLL_MS);
  }
  throw new CheckError(PHASES.launch, `${START_TIMEOUT_MS / 60000} 分たっても /version が応答しなかった`);
}

/** 4. /version、/engine_manifest、/speakers を確かめる。声のことを返す */
async function verify(engine) {
  const version = await getJson(engine, '/version', PHASES.verify);
  if (version !== engine.version) throw new CheckError(PHASES.verify, `/version が ${JSON.stringify(version)} で、表の ${engine.version} と違う`);
  const manifest = await getJson(engine, '/engine_manifest', PHASES.verify);
  if (manifest?.uuid !== engine.uuid) throw new CheckError(PHASES.verify, `/engine_manifest の uuid が ${manifest?.uuid} で、表の ${engine.uuid} と違う`);
  // プラグインが動いているエンジンを見分けるやり方（probe.js）でも、このエンジンと見分けられるか
  if ((await probeEngine(engine)) !== PortState.RUNNING) throw new CheckError(PHASES.verify, 'probe.js の probeEngine() が、このエンジンと見分けなかった');
  const speakers = await getJson(engine, '/speakers', PHASES.verify);
  if (!Array.isArray(speakers) || speakers.length === 0) throw new CheckError(PHASES.verify, '/speakers が空');
  const styles = speakers.flatMap((speaker) => (Array.isArray(speaker.styles) ? speaker.styles : []));
  const types = {};
  for (const style of styles) types[style.type ?? 'talk'] = (types[style.type ?? 'talk'] ?? 0) + 1;
  // 声を選んでいない人に setup が書く声（engine-voice.js の defaultVoice()）が、表の初期の声か
  const initial = engineVoice.defaultVoice(engine, speakers);
  if (initial?.styleId !== engine.voice.defaultStyleId) {
    throw new CheckError(PHASES.verify, `表の初期の声（${engine.voice.defaultVoice}、スタイル ID ${engine.voice.defaultStyleId}）が、/speakers の読み上げ用の声にない`);
  }
  const initialName = `${initial.speakerName}／${initial.styleName}`;
  if (initialName !== engine.voice.defaultVoice) {
    log(`::warning title=${PHASES.verify}::初期の声の名前が ${initialName} で、表の ${engine.voice.defaultVoice} と違う（スタイル ID は同じ）`);
  }
  log(`/version ${version}、/engine_manifest ${manifest.name}（${manifest.uuid}）、/speakers ${speakers.length} 人・${styles.length} スタイル ${JSON.stringify(types)}、初期の声 ${initialName}`);
  return { version, manifestName: manifest.name, speakers: speakers.length, styles: styles.length, styleTypes: types, initialVoice: initialName };
}

/** 6. 読ませた WAV の形を確かめる（/audio_query の答えの、サンプリング周波数とステレオかと比べる） */
function checkWav() {
  if (capturedWavs.length !== 1) throw new CheckError(PHASES.synthesis, `WAV が ${capturedWavs.length} 個できた（1 文なので 1 個のはず）`);
  const wav = parseWav(capturedWavs[0]);
  const expectedChannels = lastQuery?.outputStereo ? 2 : 1;
  const problems = [];
  if (wav.format !== 1) problems.push(`形式が PCM（1）でなく ${wav.format}`);
  if (wav.bitsPerSample !== 16) problems.push(`量子化が 16 ビットでなく ${wav.bitsPerSample} ビット`);
  if (wav.sampleRate !== lastQuery?.outputSamplingRate) problems.push(`サンプリング周波数が ${wav.sampleRate} Hz で、/audio_query の ${lastQuery?.outputSamplingRate} Hz と違う`);
  if (wav.channels !== expectedChannels) problems.push(`チャンネルが ${wav.channels} で、/audio_query の ${expectedChannels} と違う`);
  if (wav.seconds < WAV_SECONDS_RANGE[0] || wav.seconds > WAV_SECONDS_RANGE[1]) {
    problems.push(`長さが ${wav.seconds} 秒で、${WAV_SECONDS_RANGE[0]}〜${WAV_SECONDS_RANGE[1]} 秒の外`);
  }
  log(`WAV：${wav.sampleRate} Hz、${wav.channels} チャンネル、${wav.bitsPerSample} ビット、${wav.seconds} 秒（${capturedWavs[0].length} バイト）`);
  if (problems.length > 0) throw new CheckError(PHASES.synthesis, `WAV の形が違う：${problems.join('、')}`);
  return { sampleRate: wav.sampleRate, channels: wav.channels, bitsPerSample: wav.bitsPerSample, seconds: wav.seconds, bytes: capturedWavs[0].length };
}

/** 引けるだけ引く（時間がかかるときは null） */
async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 外への通信先（「アドレス ポート」）に、名前を付ける。Windows の DNS のキャッシュの名前（エンジンが引いた名前）、
 * HOSTS_TO_MATCH を引いたアドレスに当たる名前、逆引きの名前
 */
async function describeRemotes(remotes) {
  if (remotes.length === 0) return [];
  const cached = await dnsNames();
  const known = new Map();
  for (const host of HOSTS_TO_MATCH) {
    const addresses = (await withTimeout(dns.promises.lookup(host, { all: true }), 5000)) ?? [];
    for (const { address } of addresses) known.set(address, host);
  }
  return Promise.all(
    remotes.map(async (remote) => {
      const [address, port] = remote.split(' ');
      const reverse = (await withTimeout(dns.promises.reverse(address), 5000)) ?? [];
      return { address, port: Number(port), dnsCache: cached.get(address) ?? [], host: known.get(address) ?? null, reverse };
    }),
  );
}

/** ジョブの概要（GITHUB_STEP_SUMMARY）に書く */
function writeSummary(result) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const t = result.times;
  const phases = result.watch?.phases ?? {};
  const memory = (key) => {
    const phase = phases[key];
    const snapshot = result.snapshots?.[key];
    const parts = [];
    if (phase) parts.push(`${gb(phase.maxBytes)} GB${phase.maxPeakBytes ? `（プロセスの最大 ${gb(phase.maxPeakBytes)}）` : ''}`);
    if (snapshot) parts.push(`終わり ${gb(snapshot.bytes)} GB${snapshot.peakBytes ? `（プロセスの最大 ${gb(snapshot.peakBytes)}）` : ''}`);
    return parts.join('<br>');
  };
  const rows = [
    ['hook', t.hook],
    ['download', t.download],
    ['extract', t.extract],
    ['start', t.start],
    ['launch', t.launch],
    ['verify', t.verify],
    ['preload', t.preload],
    ['synthesis', t.synthesis],
    ['stop', t.stop],
  ].map(([key, ms]) => `| ${PHASES[key]} | ${seconds(ms) ?? ''} | ${memory(key)} | ${(phases[key]?.remotes ?? []).join('<br>')} |`);
  const disks = Object.entries(result.watch?.disk ?? {}).map(
    ([name, disk]) => `| ${name}（${disk.dir}） | ${gb(disk.before)} | ${gb(disk.min)} | ${gb(disk.after)} |`,
  );
  const lines = [
    `## ${result.engine}（${result.machine.assetKey}）：${result.ok ? '通った' : `通らなかった（${result.failure.phase}）`}`,
    '',
    result.ok ? '' : `> ${result.failure.message}`,
    '',
    '| 段 | 秒 | エンジンのメモリの最大 | 外への通信先 |',
    '| :- | -: | -: | :- |',
    ...rows,
    `| 入れる（フックから入れ終わるまで） | ${seconds(t.total) ?? ''} | | |`,
    '',
    `PC のメモリ ${gb(result.watch?.totalMemory)} GB、使えるメモリが一番少ないとき ${gb(result.watch?.minAvailableMemory)} GB`,
    '',
    '| ディスク | 前（GB） | 一番少ないとき（GB） | 後（GB） |',
    '| :- | -: | -: | -: |',
    ...disks,
    '',
    '```json',
    JSON.stringify(result, null, 2),
    '```',
    '',
  ];
  fs.appendFileSync(file, lines.join('\n'));
}

async function main() {
  const engine = findEngine(process.argv[2]);
  if (engine === null) {
    console.error('使い方：node .github/scripts/real-engine/check.js （aivisspeech か voicevox）');
    process.exitCode = 2;
    return;
  }
  const platform = process.platform;
  const dataDir = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'voice-reply-data');
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const paths = enginePaths(dataDir, engine, platform);
  const ownDataDir = expandPath(engine.dataDirs[platform]);
  const ownLog = engine.logFiles?.[platform] ? expandPath(engine.logFiles[platform]) : null;

  const machine = machineInfo();
  log(`この実行環境：${JSON.stringify(machine, null, 2)}`);
  log(`データフォルダ：${dataDir}`);
  log(`エンジンが自分のデータを置く場所：${ownDataDir}（${gb(folderSize(ownDataDir)) ?? 'ない'}${folderSize(ownDataDir) === null ? '' : ' GB'}）`);

  const watcher = new Watcher(dataDir, { data: dataDir, home: os.homedir() });
  const result = { engine: `${engine.displayName} ${engine.version}`, machine, ok: false, failure: null, times: {} };
  const ownDataBefore = folderSize(ownDataDir);
  let launched = null;
  watcher.start();
  try {
    // 1. 入れる
    const installed = await group(`${PHASES.hook}〜${PHASES.start}`, () => install(engine, dataDir, paths, watcher));
    Object.assign(result.times, installed.times);
    result.install = {
      downloadBytes: installed.state.total,
      downloadMbPerSecond: installed.times.download ? Number((installed.state.total / 1e6 / (installed.times.download / 1000)).toFixed(1)) : null,
      installedBytes: installed.state.diskUsage,
      voices: installed.state.voices,
      initialVoice: installed.state.voice ?? null,
      ownDataAfterInstallBytes: folderSize(ownDataDir),
    };
    if (platform === 'darwin') {
      result.machine.engineBinary = commandOutput('file', ['-b', paths.executable]);
      log(`エンジンの実行ファイル：${result.machine.engineBinary}`);
    }
    // エンジンが自分で書くログは、起動のたびに書き直されるので、入れる処理の起動（初めての起動）のログを、ここで出しておく
    if (ownLog !== null) {
      await group(`入れる処理の起動（初めての起動）で、エンジンが自分で書いたログ（${ownLog}）`, () => log(tailOf(ownLog, OWN_LOG_LINES)));
    }

    // 2. 入れる処理が止めたエンジンの、プロセスとポートが残っていないか
    watcher.phase('installed');
    await group(PHASES.installed, async () => {
      const ms = await waitUntilStopped(engine, dataDir, PHASES.installed);
      log(`エンジンのプロセスはなく、ポート ${engine.port} は空いている（${ms} ミリ秒待った）`);
    });

    // 3. 起動する
    watcher.phase('launch');
    const started = await group(PHASES.launch, async () => {
      const value = await launch(engine, paths);
      log(`/version が応答するまで ${value.ms} ミリ秒（pid ${value.launched.pid}）`);
      return value;
    });
    launched = started.launched;
    result.times.launch = started.ms;
    result.snapshots = { launch: await watcher.snapshot() };

    // 4. 確かめる
    watcher.phase('verify');
    let at = Date.now();
    result.engineInfo = await group(PHASES.verify, () => verify(engine));
    result.times.verify = Date.now() - at;

    // 5. 前もって読み込む（声を選んでいない人の声で。表の初期の声）
    watcher.phase('preload');
    const voice = engineVoice.create(engine, { CLAUDE_PLUGIN_DATA: dataDir }, null);
    at = Date.now();
    await group(PHASES.preload, async () => {
      if (!(await voice.preload())) throw new CheckError(PHASES.preload, '/initialize_speaker が通らなかった（上の要求の応答を参照）');
    });
    result.times.preload = Date.now() - at;
    result.snapshots.preload = await watcher.snapshot();

    // 6. 読ませる
    watcher.phase('synthesis');
    at = Date.now();
    await group(PHASES.synthesis, async () => {
      const outcome = await voice.speak(SENTENCE);
      if (outcome !== engineVoice.SpeakOutcome.FINISHED) throw new CheckError(PHASES.synthesis, `読み上げが ${outcome} で終わった（上の要求の応答を参照）`);
    });
    result.times.synthesis = Date.now() - at;
    result.snapshots.synthesis = await watcher.snapshot();
    result.wav = await group(`${PHASES.synthesis}（WAV の形）`, async () => checkWav());

    // 7. 止める
    watcher.phase('stop');
    at = Date.now();
    await group(PHASES.stop, async () => {
      await launched.stop();
      const exit = await launched.exited;
      result.times.stop = Date.now() - at;
      result.stop = { forced: exit.forced, code: exit.code, signal: exit.signal };
      log(`止めた（${result.times.stop} ミリ秒。終了コード ${exit.code}、シグナル ${exit.signal}、強制終了 ${exit.forced}）`);
      watcher.phase('after');
      const ms = await waitUntilStopped(engine, dataDir, PHASES.stop);
      log(`エンジンのプロセスはなく、ポート ${engine.port} は空いている（${ms} ミリ秒待った）`);
    });
    result.ok = true;
  } catch (err) {
    const phase = err instanceof CheckError ? err.phase : '思いがけない失敗';
    result.failure = { phase, message: err.message };
    log(`::error title=${phase}::${err.message}`);
    if (!(err instanceof CheckError)) console.error(err);
    process.exitCode = 1;
  } finally {
    launched?.killNow();
    watcher.stop();
  }

  result.watch = watcher.report();
  result.ownData = { dir: ownDataDir, beforeBytes: ownDataBefore, afterBytes: folderSize(ownDataDir) };
  const remotes = [...new Set(Object.values(result.watch.phases).flatMap((phase) => phase.remotes))];
  result.remotes = await describeRemotes(remotes);
  result.requests = requests;

  await group('state.json', () => log(tailOf(paths.state, OWN_LOG_LINES)));
  await group(`engine.log（エンジンの標準エラー出力）`, () => log(tailOf(paths.log, OWN_LOG_LINES)));
  if (ownLog !== null) await group(`確かめの起動で、エンジンが自分で書いたログ（${ownLog}）`, () => log(tailOf(ownLog, OWN_LOG_LINES)));
  await group(`エンジンが自分のデータを置く場所（${ownDataDir}）`, () => log(listFolder(ownDataDir, 3).join('\n')));
  await group(`データフォルダ（${dataDir}）`, () => log(listFolder(dataDir, 3).join('\n')));
  log(`測った値：${JSON.stringify(result)}`);
  writeSummary(result);
}

main();
