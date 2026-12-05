/**
 * 本物のエンジンの確かめ（check.js）で、エンジンのプロセスのメモリ、外への通信先、ディスクの空き、PC の空きメモリを、
 * 決まった間隔で記録する。段（phase()）ごとに分けて持つ。
 *
 * エンジンのプロセスは、実行ファイルのパスがデータフォルダの下にあるもの。入れる処理（setup-worker.js）が起動したものも、
 * 確かめ（check.js）が起動したものも、エンジンが自分で起動する子のプロセスも、同じ実行ファイルなので拾える。
 *   Mac      ps の rss と、lsof の ESTABLISHED の TCP（相手のアドレス）
 *   Windows  Get-Process の WorkingSet64 と PeakWorkingSet64（そのプロセスが起動してからの最大）、Get-NetTCPConnection の Established。
 *            PowerShell を 1 つ起動したままにして、1 秒ごとに 1 行の JSON を出させる（毎回起動すると、起動の重さで測る値がぶれるため）
 * 自分の PC の中（127.0.0.1、::1）との通信は、外への通信先に数えない。
 * 記録は、取り始めた時刻の段に数える（Windows の PowerShell の出力は遅れて届くので、届いた時刻では数えない）。
 * PC の空きメモリは、Windows は os.freemem()、Mac は vm_stat の free・inactive・speculative の合計
 * （Mac の os.freemem() は、使い回せるメモリ（inactive など）を空きに数えないため）。
 */
'use strict';

const childProcess = require('node:child_process');
const os = require('node:os');
const readline = require('node:readline');
const { promisify } = require('node:util');
const { freeSpace } = require('../../../scripts/engines/platforms');

const execFile = promisify(childProcess.execFile);

/** 記録する間隔 */
const INTERVAL_MS = 1000;
/** ps と lsof の出力の上限 */
const MAX_BUFFER = 16 * 1024 * 1024;

/** Windows で、エンジンのプロセスと通信先を 1 行の JSON で出す（$root はデータフォルダ、$once が 1 なら 1 回だけ出して終わる） */
const WINDOWS_SCRIPT = `
$root = $env:REAL_ENGINE_ROOT
$once = $env:REAL_ENGINE_ONCE -eq '1'
while ($true) {
  $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $procs = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
    $p = $null
    try { $p = $_.Path } catch {}
    if ($p -and $p.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
      @{ pid = $_.Id; bytes = $_.WorkingSet64; peakBytes = $_.PeakWorkingSet64; command = $p }
    }
  })
  $ids = @($procs | ForEach-Object { $_.pid })
  $remotes = @()
  if ($ids.Count -gt 0) {
    $remotes = @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue |
      Where-Object { $ids -contains $_.OwningProcess } |
      ForEach-Object { "$($_.RemoteAddress)|$($_.RemotePort)" })
  }
  [Console]::Out.WriteLine((@{ at = $at; processes = $procs; remotes = $remotes } | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
  if ($once) { break }
  Start-Sleep -Milliseconds ${INTERVAL_MS}
}
`;

/** 自分の PC の中のアドレスか */
function isLoopback(address) {
  return address === '::1' || address.startsWith('127.') || address === '0.0.0.0' || address === '::';
}

/** lsof の「相手のアドレス:ポート」を { address, port } にする（IPv6 は [ ] で囲まれている） */
function parseEndpoint(text) {
  const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(text);
  return match ? { address: match[1], port: Number(match[2]) } : null;
}

/** Mac：データフォルダの下の実行ファイルで動いているプロセス（{ pid, bytes, peakBytes, command }） */
async function macProcesses(root) {
  const { stdout } = await execFile('ps', ['-A', '-o', 'pid=,rss=,command='], { maxBuffer: MAX_BUFFER });
  return stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match || !match[3].startsWith(root)) return [];
    return [{ pid: Number(match[1]), bytes: Number(match[2]) * 1024, peakBytes: null, command: match[3] }];
  });
}

/** Mac：pids の、外への TCP の相手（「アドレス|ポート」の並び）。lsof は、当てはまるものがないと終了コード 1 で終わる */
async function macRemotes(pids) {
  if (pids.length === 0) return [];
  let stdout;
  try {
    ({ stdout } = await execFile('lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:ESTABLISHED', '-Fn'], { maxBuffer: MAX_BUFFER }));
  } catch (err) {
    stdout = err.stdout ?? '';
  }
  return stdout.split('\n').flatMap((line) => {
    if (!line.startsWith('n') || !line.includes('->')) return [];
    const endpoint = parseEndpoint(line.slice(line.indexOf('->') + 2));
    return endpoint === null ? [] : [`${endpoint.address}|${endpoint.port}`];
  });
}

/** Windows の PowerShell を、エンジンのプロセスを出すスクリプトで起動する */
function spawnWindowsScript(root, once) {
  return childProcess.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], {
    env: { ...process.env, REAL_ENGINE_ROOT: root, REAL_ENGINE_ONCE: once ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

/** Windows の PowerShell の 1 行を読む（{ at, processes, remotes }）。読めなければ null */
function parseWindowsLine(line) {
  try {
    const data = JSON.parse(line);
    const processes = (Array.isArray(data.processes) ? data.processes : [data.processes]).filter(Boolean);
    const remotes = (Array.isArray(data.remotes) ? data.remotes : [data.remotes]).filter(Boolean);
    return { at: Number(data.at) || Date.now(), processes, remotes };
  } catch {
    return null;
  }
}

/** Mac：使えるメモリ（vm_stat の free・inactive・speculative のページの合計）。読めなければ null */
async function macAvailableMemory() {
  const { stdout } = await execFile('vm_stat');
  const pageSize = Number(/page size of (\d+) bytes/.exec(stdout)?.[1]);
  const pages = (name) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(stdout)?.[1] ?? Number.NaN);
  const total = (pages('free') + pages('inactive') + pages('speculative')) * pageSize;
  return Number.isFinite(total) ? total : null;
}

/**
 * Windows：DNS のキャッシュの、アドレスから名前への対応（エンジンがつないだ相手の名前を引くため）。Mac では空。
 * CNAME をたどった名前も、行き着いたアドレスに付ける
 */
async function dnsNames() {
  const names = new Map();
  if (process.platform !== 'win32') return names;
  let stdout;
  try {
    ({ stdout } = await execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-DnsClientCache | ForEach-Object { "$($_.Entry)|$($_.Name)|$($_.Data)" }'],
      { maxBuffer: MAX_BUFFER, windowsHide: true },
    ));
  } catch {
    return names;
  }
  for (const line of stdout.split(/\r?\n/)) {
    const [entry, name, data] = line.trim().split('|');
    if (!data) continue;
    if (!names.has(data)) names.set(data, new Set());
    for (const value of [entry, name]) if (value) names.get(data).add(value);
  }
  return new Map([...names].map(([address, entries]) => [address, [...entries]]));
}

/** 今、データフォルダの下の実行ファイルで動いているプロセス（{ pid, bytes, peakBytes, command }）。止まったかを確かめるときに使う */
async function listEngineProcesses(root) {
  if (process.platform !== 'win32') return macProcesses(root);
  const child = spawnWindowsScript(root, true);
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text) => {
    output += text;
  });
  await new Promise((resolve) => child.once('close', resolve));
  return parseWindowsLine(output.trim())?.processes ?? [];
}

/** 段ごとの記録 */
function emptyPhase() {
  return { samples: 0, maxBytes: 0, maxPeakBytes: 0, maxProcesses: 0, remotes: new Set() };
}

class Watcher {
  #root;
  #volumes;
  /** 段の移り変わり（{ at, name } の並び。時刻の順） */
  #timeline = [{ at: 0, name: 'before' }];
  #phases = new Map();
  #disk = {};
  #minAvailableMemory = null;
  #timer = null;
  #child = null;
  #macBusy = false;

  /**
   * @param {string} root  データフォルダ（この下の実行ファイルで動いているものを、エンジンのプロセスとして数える）
   * @param {Record<string, string>} volumes  空きを記録するディスク（名前と、そのディスクの上のフォルダ）
   */
  constructor(root, volumes) {
    this.#root = root;
    this.#volumes = volumes;
    for (const [name, dir] of Object.entries(volumes)) {
      const free = freeSpace(dir);
      this.#disk[name] = { dir, before: free, min: free, after: null };
    }
  }

  /** 記録を始める */
  start() {
    this.#timer = setInterval(() => this.#tick(), INTERVAL_MS);
    if (process.platform === 'win32') {
      this.#child = spawnWindowsScript(this.#root, false);
      const lines = readline.createInterface({ input: this.#child.stdout });
      lines.on('line', (line) => {
        const sample = parseWindowsLine(line);
        if (sample !== null) this.#record(sample.at, sample.processes, sample.remotes);
      });
    }
  }

  /** ここからの記録を、name の段に数える */
  phase(name) {
    this.#timeline.push({ at: Date.now(), name });
  }

  /** 今のエンジンのプロセスのメモリを 1 回取る（段の終わりに、記録の間隔より短い段の値も取るため） */
  async snapshot() {
    const processes = await listEngineProcesses(this.#root);
    return {
      processes: processes.length,
      bytes: processes.reduce((sum, proc) => sum + (Number(proc.bytes) || 0), 0),
      peakBytes: processes.reduce((sum, proc) => sum + (Number(proc.peakBytes) || 0), 0) || null,
    };
  }

  /** 記録をやめ、ディスクの空きの「後」を取る */
  stop() {
    clearInterval(this.#timer);
    this.#child?.kill();
    for (const [name, dir] of Object.entries(this.#volumes)) this.#disk[name].after = freeSpace(dir);
  }

  /** 記録したもの（JSON にできる形） */
  report() {
    const phases = {};
    for (const [name, phase] of this.#phases) {
      phases[name] = {
        samples: phase.samples,
        maxBytes: phase.maxBytes,
        maxPeakBytes: phase.maxPeakBytes || null,
        maxProcesses: phase.maxProcesses,
        remotes: [...phase.remotes].sort(),
      };
    }
    return { phases, disk: this.#disk, totalMemory: os.totalmem(), minAvailableMemory: this.#minAvailableMemory };
  }

  /** at の時刻の段の記録 */
  #phaseAt(at) {
    const name = this.#timeline.findLast((entry) => entry.at <= at).name;
    if (!this.#phases.has(name)) this.#phases.set(name, emptyPhase());
    return this.#phases.get(name);
  }

  #record(at, processes, remotes) {
    const phase = this.#phaseAt(at);
    phase.samples += 1;
    phase.maxProcesses = Math.max(phase.maxProcesses, processes.length);
    phase.maxBytes = Math.max(phase.maxBytes, processes.reduce((sum, proc) => sum + (Number(proc.bytes) || 0), 0));
    phase.maxPeakBytes = Math.max(phase.maxPeakBytes, processes.reduce((sum, proc) => sum + (Number(proc.peakBytes) || 0), 0));
    for (const remote of remotes) {
      const [address] = remote.split('|');
      if (!isLoopback(address)) phase.remotes.add(remote.replace('|', ' '));
    }
  }

  #tick() {
    for (const disk of Object.values(this.#disk)) {
      const free = freeSpace(disk.dir);
      if (free !== null) disk.min = Math.min(disk.min ?? free, free);
    }
    if (process.platform === 'win32') {
      this.#noteAvailableMemory(os.freemem());
      return;
    }
    // 前の記録が終わっていなければ、重ねて動かさない
    if (this.#macBusy) return;
    this.#macBusy = true;
    const at = Date.now();
    macProcesses(this.#root)
      .then(async (processes) => this.#record(at, processes, await macRemotes(processes.map((proc) => proc.pid))))
      .then(() => macAvailableMemory())
      .then((available) => this.#noteAvailableMemory(available))
      .catch(() => {})
      .finally(() => {
        this.#macBusy = false;
      });
  }

  #noteAvailableMemory(available) {
    if (available === null) return;
    this.#minAvailableMemory = Math.min(this.#minAvailableMemory ?? available, available);
  }
}

module.exports = { Watcher, listEngineProcesses, dnsNames };
