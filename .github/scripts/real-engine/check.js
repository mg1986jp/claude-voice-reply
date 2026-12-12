#!/usr/bin/env node
/**
 * 本物のエンジンを、setup の install と同じ流れで落として入れ、起動して読ませて確かめる（issue #50。.github/workflows/real-engine.yml が動かす）
 *
 *   node .github/scripts/real-engine/check.js （エンジン名） [（Node の CPU の種類。arm64 か x64）]
 *
 * CPU の種類を付けたときは、この Node の CPU の種類（process.arch）が違えば、何もせずに失敗にする。落とす配布物は process.arch で決まる
 * （scripts/engines/installer.js の assetFor()）ので、Rosetta で x64 の配布物を確かめるジョブが、arm64 の配布物を確かめてしまわないようにする。
 *
 * 流れ（通らなかったときに、どの段で止まったかが分かるよう、段ごとにログを分け、失敗には段の名前を付ける）:
 *   1. 入れる：フック（scripts/setup.js）に「（名前） install」を渡す。フックが前提を確かめ、入れる処理（scripts/setup-worker.js）を
 *      切り離して起動する。入れる処理は、落とす、sha256 で照らす、展開する、起動して /version・/engine_manifest・/speakers を確かめる、
 *      止める、を行う（scripts/engines/installer.js）。state.json の step が変わったところで、段の時間を区切る
 *   2-1. 入れる処理が止めたエンジンの、プロセスとポートが残っていないか
 *   2-2. 展開したもの（エンジンのフォルダ）の大きさと一番長いパスを測り、展開後の大きさが表の sizes.extracted を、
 *        入れている途中に一番多く使う量（この PC の配布物の大きさの合計 ＋ 展開後の大きさ）が表の freeSpace を、
 *        一番長いパスが表の longestPath を、超えていないか
 *   3. 起動する：scripts/engines/launched-engine.js で起動し、/version が応答するまで待つ
 *   4. 確かめる：/version が表の版か、/engine_manifest の uuid が表の uuid か（scripts/engines/probe.js も）、/speakers に表の初期の声があるか。
 *      /speakers の人数とスタイル数を数え、表の voices の文と違えば ::warning を出す（失敗にはしない）
 *   5. 前もって読み込む：/initialize_speaker（scripts/voices/engine-voice.js の preload()）
 *   6. 読ませる：初期の声で 1 文を読む（engine-voice.js の speak()。/speakers → /audio_query → /synthesis）。音は鳴らさず、WAV の形を確かめる
 *   7. 止める：launched-engine.js の stop()。プロセスとポートが残っていないか
 *
 * プラグインのコードは直さずに使う。差し替えるのは、音を鳴らす部品（scripts/lib/wav-player.js の createWavPlayer）だけで、
 * 鳴らす代わりに WAV を受け取る。エンジンへの要求は、fetch を包んで、行き先（パスだけ。読む文章は出さない）、応答、かかった時間をログに出す
 * （preload() と speak() は、失敗の理由を返さないため）。
 * データフォルダ（CLAUDE_PLUGIN_DATA）は、実行環境の一時フォルダ（RUNNER_TEMP）の下にする。
 * 段ごとにかかった時間と、測った値（展開後の大きさ、入れている途中に要る空き、一番長いパス、人数とスタイル数）は、ログの終わりと、ジョブの概要（GITHUB_STEP_SUMMARY）に出す。通らなかったときは、state.json、engine.log
 * （エンジンの標準エラー出力）、エンジンが自分で書くログ（表の logFiles）もログに出す（エンジンの標準出力は、読んだ文章の入ったアクセスログが
 * 出るので、launched-engine.js が捨てている）。
 * 起動を待つ上限は、入れる処理と同じ値（installer.js の START_TIMEOUT_MS。10 分）。入れる処理が起動したエンジン（1-3）と、3 で起動したエンジンの、
 * 起動から /version が応答するまでの秒数（応答を観測できなかったときは、段の終わりまでの秒数）は、通っても落ちても、待ち終えたところと、ログの終わりと、
 * 概要に出す
 * （2026-12-11 に、Windows の AivisSpeech Engine で、初めての起動の BERT の読み込みに約 4 分かかり、前の上限の 5 分を超えて落ちた。issue #74）。
 *
 * このファイルは、利用者に届くプラグインのコードではないので、カバレッジ（npm run test:coverage）では測らない（test/measured-files.test.js）。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFile = promisify(childProcess.execFile);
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
const { assetFor, formatGb, START_TIMEOUT_MS } = require('../../../scripts/engines/installer');
const { LaunchedEngine } = require('../../../scripts/engines/launched-engine');
const { PortState, engineUrl, probeEngine } = require('../../../scripts/engines/probe');
const engineVoice = require('../../../scripts/voices/engine-voice');

/**
 * 入れる処理（フックから、入れ終わるまで）を待つ上限。起動を待つ上限（installer.js の START_TIMEOUT_MS）に、ほかの段（落とす、照らす、
 * 展開する、確かめる、止める）の分として、起動の上限が 5 分だったときと同じ 7 分を足す。ジョブの上限（real-engine.yml の timeout-minutes）より
 * 短くし、段の名前を付けて失敗にする
 */
const INSTALL_TIMEOUT_MS = START_TIMEOUT_MS + 7 * 60 * 1000;
/** フックが入れる処理を起動してから、state.json ができるまでを待つ上限 */
const STATE_APPEAR_TIMEOUT_MS = 30 * 1000;
/** state.json を読む間隔 */
const STATE_POLL_MS = 250;
/** 起動を待つ間に /version を問い合わせる間隔 */
const START_POLL_MS = 250;
/** エンジンへの 1 つの要求を待つ上限 */
const REQUEST_TIMEOUT_MS = 60 * 1000;
/** 止めたあと、プロセスとポートがなくなるまで待つ上限 */
const STOPPED_TIMEOUT_MS = 20 * 1000;
/** ps と PowerShell の出力の上限 */
const MAX_BUFFER = 16 * 1024 * 1024;
/** 読ませる文 */
const SENTENCE = '本物のエンジンで、読み上げを確かめています。';
/** 読ませた WAV の長さとして、ありえる範囲（秒） */
const WAV_SECONDS_RANGE = [1, 20];
/** 通らなかったときにログに出す、ログの終わりの行数 */
const LOG_LINES = 400;
/** 1 GB のバイト数（表の sizes と、installer.js の formatGb() と同じく、10 の 9 乗バイト） */
const GB = 1000 ** 3;

/** 段の名前（ログ、概要、失敗の見出しに出す） */
const PHASES = {
  hook: '1-0 フック（前提の確かめ）',
  download: '1-1 落とす（sha256 で照らす）',
  extract: '1-2 展開する',
  start: '1-3 入れる処理の起動と確かめと停止',
  installed: '2-1 入れる処理が止めたあと',
  measure: '2-2 展開したものを測る',
  launch: '3 起動する',
  verify: '4 確かめる',
  preload: '5 前もって読み込む',
  synthesis: '6 読ませる',
  stop: '7 止める',
};

/** Windows で、データフォルダの下の実行ファイルで動いているプロセスを「pid|パス」の行で出す */
const WINDOWS_PROCESSES_SCRIPT = `
$root = $env:REAL_ENGINE_ROOT
Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
  $p = $null
  try { $p = $_.Path } catch {}
  if ($p -and $p.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { "$($_.Id)|$p" }
}
`;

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

/** 表の場所の書き方（~ と %名前%）を、この PC のパスにする */
function expandPath(text) {
  return text.replace(/^~/, os.homedir()).replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole);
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

/**
 * 今、データフォルダ（root）の下の実行ファイルで動いているプロセス（{ pid, command }）。
 * 入れる処理が起動したものも、確かめが起動したものも、エンジンが自分で起動する子のプロセスも、同じ実行ファイルなので拾える
 */
async function listEngineProcesses(root) {
  if (process.platform === 'win32') {
    const { stdout } = await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESSES_SCRIPT], {
      env: { ...process.env, REAL_ENGINE_ROOT: root },
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    });
    return stdout.split(/\r?\n/).flatMap((line) => {
      const [pid, command] = line.trim().split('|');
      return command ? [{ pid: Number(pid), command }] : [];
    });
  }
  const { stdout } = await execFile('ps', ['-A', '-o', 'pid=,command='], { maxBuffer: MAX_BUFFER });
  return stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match && match[2].startsWith(root) ? [{ pid: Number(match[1]), command: match[2] }] : [];
  });
}

// エンジンへの要求を、行き先（パスだけ）、応答、かかった時間（応答の頭が届くまで）と一緒にログに出す。/audio_query の答えは、WAV の形と比べるために取っておく
const realFetch = globalThis.fetch;
let lastQuery = null;
globalThis.fetch = async (url, init = {}) => {
  const { pathname } = new URL(url);
  const method = init.method ?? 'GET';
  const started = Date.now();
  try {
    const response = await realFetch(url, init);
    log(`  ${method} ${pathname} → ${response.status}（${Date.now() - started} ミリ秒）`);
    if (pathname === '/audio_query' && response.ok) lastQuery = await response.clone().json();
    return response;
  } catch (err) {
    log(`  ${method} ${pathname} → 失敗（${err.cause?.message ?? err.message}）`);
    throw err;
  }
};

/** /version が応答するか（包む前の fetch で問い合わせる。ログには出さない） */
async function answersVersion(engine) {
  try {
    return (await realFetch(`${engineUrl(engine)}/version`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/**
 * 起動を待った結果を startup[key]（{ ms, responded }）に書き、ログに出す（通っても落ちても）。
 * startedAt が undefined か null なら（起動まで進まなかった）何もしない。respondedAt が null なら、endedAt まで応答を観測できなかったとする
 * （本当に応答しなかったときと、1-3 で、こちらの問い合わせの合間に応答して止まったのを見逃したときの、どちらもある。入れる処理が応答を確かめた
 * あと、/speakers の確かめで落ちると、state は failed になり、見逃していればこちらになる）。
 * unseen が true なら、応答はした（入れる処理が確かめ終えた）が、こちらの問い合わせの合間に止まり、応答した時刻は分からないとする
 * （responded は null。ms は、段の始まりから endedAt まで）
 */
function recordStartup(startup, key, label, startedAt, respondedAt, endedAt, unseen = false) {
  if (startedAt === undefined || startedAt === null) return;
  const responded = unseen ? null : respondedAt !== null;
  const ms = (respondedAt ?? endedAt) - startedAt;
  startup[key] = { ms, responded };
  const what = {
    true: `/version が応答するまで ${seconds(ms)} 秒`,
    false: `${seconds(ms)} 秒の監視中に、/version の応答を観測できなかった`,
    null: `応答した時刻は分からない（入れる処理は応答を確かめたが、こちらが問い合わせる合間に止めた。段の始まりから終わりまで ${seconds(ms)} 秒）`,
  }[String(responded)];
  log(`${label}：${what}（待つ上限 ${START_TIMEOUT_MS / 1000} 秒）`);
}

/** 起動を待った結果（startup）を、1 行の文にする */
function startupText(startup) {
  const part = (key, name) => {
    const value = startup[key];
    const result = { true: '応答した', false: '応答を観測できなかった', null: '応答した時刻は分からない。段の始まりから終わりまで' };
    return `${name} ${value === undefined ? '-' : `${seconds(value.ms)}（${result[String(value.responded)]}）`}`;
  };
  return `${part('install', '入れる処理が起動したエンジン（1-3）')}、${part('launch', '3 で起動したエンジン')}。待つ上限 ${START_TIMEOUT_MS / 1000} 秒`;
}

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
  return { ...fmt, seconds: Number((dataBytes / fmt.byteRate).toFixed(2)) };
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

/**
 * 1. 入れる（フックから、入れる処理が終わるまで）。段ごとの時間を返す。
 * 1-3 の段の間は、/version を問い合わせ、入れる処理が起動したエンジンが初めて応答した時刻を見て、起動を待った結果を startup.install に書く
 */
async function install(engine, dataDir, paths, startup) {
  const started = Date.now();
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
  let respondedAt = null;
  try {
    for (;;) {
      state = readState(paths);
      if (state === null && Date.now() - started > STATE_APPEAR_TIMEOUT_MS) {
        throw new CheckError(PHASES.hook, `入れる処理が始まらなかった（state.json ができない）。フックの答え：${hookText}`);
      }
      if (state?.step !== undefined && stepAt[state.step] === undefined) {
        stepAt[state.step] = Date.now();
        log(`${new Date().toISOString()} ${PHASES[state.step] ?? state.step} を始めた`);
      }
      // 入れる処理が起動したエンジンが、初めて応答した時刻（入れる処理は、応答を確かめたあと、エンジンを止めて終わる）
      if (stepAt.start !== undefined && respondedAt === null && state?.status === 'installing' && (await answersVersion(engine))) {
        respondedAt = Date.now();
      }
      // 入れる処理は、state.json に結果を書いたあと、初期の声を書いてから install.lock を消して終わる
      if ((state?.status === 'done' || state?.status === 'failed') && !fs.existsSync(paths.lock)) break;
      if (Date.now() - started > INSTALL_TIMEOUT_MS) {
        throw new CheckError(PHASES[state?.step] ?? PHASES.hook, `${INSTALL_TIMEOUT_MS / 60000} 分たっても入れ終わらなかった`);
      }
      await sleep(STATE_POLL_MS);
    }
  } finally {
    // 応答を観測できなかったときは、1-3 の段が終わった時刻（state.json の finishedAt。なければ今）までの秒数を出す。
    // 入れ終えた（done）のに応答を見ていなければ、こちらの問い合わせの合間に、入れる処理が確かめて止めた
    const endedAt = state?.finishedAt === undefined ? Date.now() : Date.parse(state.finishedAt);
    const unseen = respondedAt === null && state?.status === 'done';
    recordStartup(startup, 'install', '入れる処理が起動したエンジン（1-3）', stepAt.start, respondedAt, endedAt, unseen);
  }
  // 結果を読んだあと、install.lock が消えるまでに、初期の声（state.json の voice）が書き足されていることがあるので、読み直す
  state = readState(paths) ?? state;
  if (state.status === 'failed') {
    throw new CheckError(PHASES[state.step] ?? PHASES.hook, `${state.error}${state.cleanupError ? `（消せなかったもの：${state.cleanupError}）` : ''}`);
  }
  const finishedAt = Date.parse(state.finishedAt);
  const between = (from, to) => (stepAt[from] !== undefined && to !== undefined ? to - stepAt[from] : null);
  return {
    hook: hookMs,
    download: between('download', stepAt.extract),
    extract: between('extract', stepAt.start),
    start: between('start', finishedAt),
  };
}

/**
 * 表の「約 0.22 GB」の形の大きさを、GB の数と、小数の桁数にする（{ gb, decimals }）。この形でなければ null。
 * 「約」なので、測った値を同じ桁に丸めて比べる（約 0.22 GB なら、0.225 GB 未満は超えていないとし、約 2.3 GB なら、2.35 GB 未満は超えていないとする）
 */
function parseGb(text) {
  const match = /^約 (\d+)(?:\.(\d+))? GB$/.exec(text ?? '');
  return match === null ? null : { gb: Number(`${match[1]}.${match[2] ?? '0'}`), decimals: (match[2] ?? '').length };
}

/**
 * フォルダの中をたどり（シンボリックリンクはたどらない）、ファイルの大きさの合計（installer.js の folderSize() と同じ数え方）と、
 * 一番長いパス（フォルダのあとの区切りから数える。表の longestPath と同じ数え方）を返す（{ bytes, longest }）。
 * path.relative() の答えには、フォルダのあとの区切りが入らないので、頭に付けてから数える（installer.js は、
 * 展開する場所の長さに longestPath を足して上限と比べるので、longestPath はこの区切りを含む）
 */
function measureFolder(root) {
  let bytes = 0;
  let longest = '';
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      const relative = path.sep + path.relative(root, entryPath);
      if (relative.length > longest.length) longest = relative;
      if (entry.isDirectory()) walk(entryPath);
      else bytes += fs.lstatSync(entryPath).size;
    }
  };
  walk(root);
  return { bytes, longest };
}

/** バイト数を、桁区切りの文字にする */
function byteText(bytes) {
  return `${bytes.toLocaleString('en-US')} バイト`;
}

/** 入れている途中に要る空き（measure() が measured.space に書くもの）を、「配布物 ＋ 展開後 ＝ 合計」の文にする */
function spaceText({ archiveBytes, extractedBytes, peakBytes }) {
  const part = (bytes) => `${formatGb(bytes)}（${byteText(bytes)}）`;
  return `配布物 ${part(archiveBytes)} ＋ 展開後 ${part(extractedBytes)} ＝ ${part(peakBytes)}`;
}

/**
 * 2-2. 展開したもの（エンジンのフォルダ）の大きさと一番長いパスを測り、measured に書く。
 * 展開後の大きさが表の sizes.extracted を、入れている途中に一番多く使う量が表の freeSpace を、一番長いパスが表の longestPath を
 * 超えていれば、超えたものをすべて書いて失敗にする。
 * 入れている途中に一番多く使うのは、展開し終えたところ（落とした配布物と、展開したものが、両方ある。配布物は、展開が終わってから消す）。
 * 配布物の大きさは、この PC が落とす配布物（installer.js の assetFor()。Rosetta のジョブは x64 の配布物）の、表の大きさの合計
 */
function measure(engine, paths, measured) {
  const extracted = parseGb(engine.sizes.extracted);
  if (extracted === null) throw new CheckError(PHASES.measure, `表の sizes.extracted（${engine.sizes.extracted}）が「約 （数） GB」の形でなく、比べられない`);
  const { bytes, longest } = measureFolder(paths.install);
  const rounded = Number((bytes / GB).toFixed(extracted.decimals));
  const archiveBytes = assetFor(engine, process.platform, process.arch).files.reduce((sum, file) => sum + file.size, 0);
  const peakBytes = archiveBytes + bytes;
  const overExtracted = rounded > extracted.gb;
  const overFreeSpace = peakBytes > engine.freeSpace;
  const overPath = longest.length > engine.longestPath;
  measured.size = { bytes, over: overExtracted };
  measured.space = { archiveBytes, extractedBytes: bytes, peakBytes, over: overFreeSpace };
  measured.path = { length: longest.length, over: overPath };
  const over = [];
  if (overExtracted) {
    over.push(`展開後の大きさが ${rounded} GB（表と同じ小数 ${extracted.decimals} 桁に丸めた値。${byteText(bytes)}）で、表の sizes.extracted（${engine.sizes.extracted}）を超える`);
  }
  if (overFreeSpace) {
    over.push(`入れている途中に要る空き（${spaceText(measured.space)}）が、表の freeSpace（${formatGb(engine.freeSpace)}。${byteText(engine.freeSpace)}）を超える`);
  }
  if (overPath) over.push(`一番長いパスが ${longest.length} 文字（${longest}）で、表の longestPath（${engine.longestPath} 文字）を超える`);
  const diskUsage = readState(paths)?.diskUsage;
  log(`展開後の大きさ：${formatGb(bytes)}（${byteText(bytes)}。入れる処理が state.json に書いた diskUsage は ${diskUsage === undefined ? 'なし' : byteText(diskUsage)}）。表の sizes.extracted は ${engine.sizes.extracted}`);
  log(`入れている途中に要る空き：${spaceText(measured.space)}。表の freeSpace は ${formatGb(engine.freeSpace)}`);
  log(`一番長いパス：${longest.length} 文字（${longest}）。表の longestPath は ${engine.longestPath} 文字`);
  if (over.length > 0) throw new CheckError(PHASES.measure, `展開したものが表の値を超える：${over.join('。')}`);
}

/** 3. 起動して、/version が応答するまで待つ。起動を待った結果を startup.launch に書く */
async function launch(engine, paths, startup) {
  const launched = new LaunchedEngine(engine, paths);
  const started = Date.now();
  let respondedAt = null;
  try {
    while (Date.now() - started < START_TIMEOUT_MS) {
      if (await answersVersion(engine)) {
        respondedAt = Date.now();
        return launched;
      }
      if (launched.ended !== null) throw new CheckError(PHASES.launch, `${engine.displayName} が${launched.ended}`);
      await sleep(START_POLL_MS);
    }
    launched.killNow();
    throw new CheckError(PHASES.launch, `${START_TIMEOUT_MS / 60000} 分たっても /version が応答しなかった`);
  } finally {
    recordStartup(startup, 'launch', '3 で起動したエンジン', started, respondedAt, Date.now());
  }
}

/**
 * 表の voices の文から、/speakers と比べる値を読む。
 * 「（数） 人・（数） スタイル」があれば { speakers, styles }（VOICEVOX ENGINE。声が初めから入っている）、
 * 「初期の声（名前、名前）」があれば { names }（AivisSpeech Engine。初めての起動で初期の声が入る）、どちらもなければ null
 */
function expectedVoices(engine) {
  const counts = /(\d+) 人・(\d+) スタイル/.exec(engine.voices);
  if (counts !== null) return { speakers: Number(counts[1]), styles: Number(counts[2]), text: `${counts[1]} 人・${counts[2]} スタイル` };
  const names = /初期の声（([^）]+)）/.exec(engine.voices);
  if (names !== null) {
    const list = names[1].split('、');
    return { names: list, text: `初期の声（${names[1]}）＝ ${list.length} 人` };
  }
  return null;
}

/** /speakers の人数とスタイル数を数えて measured に書き、表の voices の文と違えば ::warning を出す（失敗にはしない） */
function countVoices(engine, speakers, measured) {
  const styles = speakers.reduce((sum, speaker) => sum + (Array.isArray(speaker.styles) ? speaker.styles.length : 0), 0);
  const names = speakers.map((speaker) => speaker.name);
  const expected = expectedVoices(engine);
  const actual = `${speakers.length} 人・${styles} スタイル`;
  let same = null;
  if (expected?.names !== undefined) {
    same = [...names].sort().join('、') === [...expected.names].sort().join('、');
    if (!same) log(`::warning title=${PHASES.verify}::/speakers の声が ${names.join('、')}（${actual}）で、表の voices（${expected.text}）と違う`);
  } else if (expected !== null) {
    same = speakers.length === expected.speakers && styles === expected.styles;
    if (!same) log(`::warning title=${PHASES.verify}::/speakers が ${actual}で、表の voices（${expected.text}）と違う`);
  } else {
    log('表の voices に、比べられる人数や名前が書いていないので、比べない');
  }
  // 概要に名前を出すのは、表と名前で比べるエンジンだけにする（VOICEVOX ENGINE は 40 人を超え、概要の表が読みにくくなる。ログには全員を出す）
  measured.voices = { speakers: speakers.length, styles, names: expected?.names === undefined ? null : names, same };
  log(`/speakers の声：${actual}（${names.join('、')}）。表の voices：${engine.voices}`);
  return styles;
}

/** 4. /version、/engine_manifest、/speakers を確かめる */
async function verify(engine, measured) {
  const version = await getJson(engine, '/version', PHASES.verify);
  if (version !== engine.version) throw new CheckError(PHASES.verify, `/version が ${JSON.stringify(version)} で、表の ${engine.version} と違う`);
  const manifest = await getJson(engine, '/engine_manifest', PHASES.verify);
  if (manifest?.uuid !== engine.uuid) throw new CheckError(PHASES.verify, `/engine_manifest の uuid が ${manifest?.uuid} で、表の ${engine.uuid} と違う`);
  // プラグインが動いているエンジンを見分けるやり方（probe.js）でも、このエンジンと見分けられるか
  if ((await probeEngine(engine)) !== PortState.RUNNING) throw new CheckError(PHASES.verify, 'probe.js の probeEngine() が、このエンジンと見分けなかった');
  const speakers = await getJson(engine, '/speakers', PHASES.verify);
  if (!Array.isArray(speakers) || speakers.length === 0) throw new CheckError(PHASES.verify, '/speakers が空');
  const styles = countVoices(engine, speakers, measured);
  // 声を選んでいない人に setup が書く声（engine-voice.js の defaultVoice()）が、表の初期の声か
  const initial = engineVoice.defaultVoice(engine, speakers);
  if (initial?.styleId !== engine.voice.defaultStyleId) {
    throw new CheckError(PHASES.verify, `表の初期の声（${engine.voice.defaultVoice}、スタイル ID ${engine.voice.defaultStyleId}）が、/speakers の読み上げ用の声にない`);
  }
  const initialName = `${initial.speakerName}／${initial.styleName}`;
  if (initialName !== engine.voice.defaultVoice) {
    log(`::warning title=${PHASES.verify}::初期の声の名前が ${initialName} で、表の ${engine.voice.defaultVoice} と違う（スタイル ID は同じ）`);
  }
  log(`/version ${version}、/engine_manifest ${manifest.name}（${manifest.uuid}）、/speakers ${speakers.length} 人・${styles} スタイル、初期の声 ${initialName}`);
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
}

/** 測った値（展開後の大きさ、入れている途中に要る空き、一番長いパス、人数とスタイル数）を、表の値と比べた結果と一緒に、[項目, 測った値, 表の値, 比べた結果] の行にする */
function measuredRows(engine, measured) {
  const NOT_YET = '（測る前に止まった）';
  const overText = (over) => (over ? '超える（失敗）' : '超えない');
  const sameText = { true: '同じ', false: '違う（警告）', null: '比べない（表に人数も名前もない）' };
  const { size, space, path: longest, voices } = measured;
  return [
    ['展開後の大きさ', size === undefined ? NOT_YET : `${formatGb(size.bytes)}（${byteText(size.bytes)}）`, `sizes.extracted ${engine.sizes.extracted}`, size === undefined ? '' : overText(size.over)],
    ['入れている途中に要る空き', space === undefined ? NOT_YET : spaceText(space), `freeSpace ${formatGb(engine.freeSpace)}`, space === undefined ? '' : overText(space.over)],
    ['一番長いパス', longest === undefined ? NOT_YET : `${longest.length} 文字`, `longestPath ${engine.longestPath} 文字`, longest === undefined ? '' : overText(longest.over)],
    [
      '声（/speakers）',
      voices === undefined ? NOT_YET : `${voices.speakers} 人・${voices.styles} スタイル${voices.names === null ? '' : `（${voices.names.join('、')}）`}`,
      `voices ${expectedVoices(engine)?.text ?? 'に人数も名前もない'}`,
      voices === undefined ? '' : sameText[String(voices.same)],
    ],
  ];
}

/** 段ごとにかかった時間と、測った値を、ジョブの概要（GITHUB_STEP_SUMMARY）に書く */
function writeSummary(title, failure, times, engine, measured, startup) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const rows = Object.entries(PHASES).map(([key, name]) => `| ${name} | ${seconds(times[key]) ?? ''} |`);
  const lines = [
    `## ${title}：${failure === null ? '通った' : `通らなかった（${failure.phase}）`}`,
    '',
    ...(failure === null ? [] : [`> ${failure.message}`, '']),
    '| 段 | 秒 |',
    '| :- | -: |',
    ...rows,
    '',
    `起動にかかった秒数：${startupText(startup)}`,
    '',
    '| 測ったもの | 測った値 | 表の値 | 比べた結果 |',
    '| :- | :- | :- | :- |',
    ...measuredRows(engine, measured).map((cells) => `| ${cells.join(' | ')} |`),
    '',
  ];
  fs.appendFileSync(file, lines.join('\n'));
}

/** 段 phase を動かし、かかった時間を times[phase] に書く */
async function timed(times, phase, fn) {
  const started = Date.now();
  const value = await group(PHASES[phase], fn);
  times[phase] = Date.now() - started;
  return value;
}

async function main() {
  const engine = findEngine(process.argv[2]);
  const expectedArch = process.argv[3];
  if (engine === null || (expectedArch !== undefined && !['arm64', 'x64'].includes(expectedArch))) {
    console.error('使い方：node .github/scripts/real-engine/check.js （aivisspeech か voicevox） [（arm64 か x64）]');
    process.exitCode = 2;
    return;
  }
  const platform = process.platform;
  const title = `${engine.displayName} ${engine.version}（${platform}-${process.arch}）`;
  const dataDir = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'voice-reply-data');
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const paths = enginePaths(dataDir, engine, platform);
  const ownLog = engine.logFiles?.[platform] ? expandPath(engine.logFiles[platform]) : null;
  log(`確かめるもの：${title}。データフォルダ：${dataDir}`);

  const times = {};
  const measured = {};
  /** 起動を待った結果（recordStartup()） */
  const startup = {};
  let failure = null;
  let launched = null;
  try {
    if (expectedArch !== undefined && process.arch !== expectedArch) {
      throw new CheckError(PHASES.hook, `Node の CPU の種類が ${expectedArch} でなく ${process.arch}（確かめる配布物が違う）`);
    }

    // 1. 入れる
    Object.assign(times, await group(`${PHASES.hook}〜${PHASES.start}`, () => install(engine, dataDir, paths, startup)));

    // 2-1. 入れる処理が止めたエンジンの、プロセスとポートが残っていないか
    await timed(times, 'installed', async () => {
      const ms = await waitUntilStopped(engine, dataDir, PHASES.installed);
      log(`エンジンのプロセスはなく、ポート ${engine.port} は空いている（${ms} ミリ秒待った）`);
    });

    // 2-2. 展開したものの大きさと一番長いパスを測る（エンジンが止まって、フォルダの中が変わらなくなってから）
    await timed(times, 'measure', async () => measure(engine, paths, measured));

    // 3. 起動する
    launched = await timed(times, 'launch', async () => {
      const value = await launch(engine, paths, startup);
      log(`/version が応答した（pid ${value.pid}）`);
      return value;
    });

    // 4. 確かめる
    await timed(times, 'verify', () => verify(engine, measured));

    // 5. 前もって読み込む（声を選んでいない人の声で。表の初期の声）
    const voice = engineVoice.create(engine, { CLAUDE_PLUGIN_DATA: dataDir }, null);
    await timed(times, 'preload', async () => {
      if (!(await voice.preload())) throw new CheckError(PHASES.preload, '/initialize_speaker が通らなかった（上の要求の応答を参照）');
    });

    // 6. 読ませる
    await timed(times, 'synthesis', async () => {
      const outcome = await voice.speak(SENTENCE);
      if (outcome !== engineVoice.SpeakOutcome.FINISHED) throw new CheckError(PHASES.synthesis, `読み上げが ${outcome} で終わった（上の要求の応答を参照）`);
      checkWav();
    });

    // 7. 止める
    await timed(times, 'stop', async () => {
      await launched.stop();
      const exit = await launched.exited;
      log(`止めた（終了コード ${exit.code}、シグナル ${exit.signal}、強制終了 ${exit.forced}）`);
      const ms = await waitUntilStopped(engine, dataDir, PHASES.stop);
      log(`エンジンのプロセスはなく、ポート ${engine.port} は空いている（${ms} ミリ秒待った）`);
    });
  } catch (err) {
    const phase = err instanceof CheckError ? err.phase : '思いがけない失敗';
    failure = { phase, message: err.message };
    log(`::error title=${phase}::${err.message}`);
    if (!(err instanceof CheckError)) console.error(err);
    process.exitCode = 1;
  } finally {
    launched?.killNow();
  }

  if (failure !== null) {
    await group('state.json', () => log(tailOf(paths.state, LOG_LINES)));
    await group('engine.log（エンジンの標準エラー出力）', () => log(tailOf(paths.log, LOG_LINES)));
    if (ownLog !== null) await group(`エンジンが自分で書くログ（${ownLog}）`, () => log(tailOf(ownLog, LOG_LINES)));
  }
  log(`段ごとにかかった時間（秒）：${Object.entries(PHASES).map(([key, name]) => `${name} ${seconds(times[key]) ?? '-'}`).join('、')}`);
  log(`起動にかかった秒数：${startupText(startup)}`);
  log(`測った値：${measuredRows(engine, measured).map(([name, value, table, result]) => `${name} ${value}（表 ${table}${result === '' ? '' : `。${result}`}）`).join('、')}`);
  writeSummary(title, failure, times, engine, measured, startup);
}

main();
