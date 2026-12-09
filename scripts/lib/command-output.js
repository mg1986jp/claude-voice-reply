/**
 * コマンドを起動して、標準出力を最後まで読む（OS の声の一覧を取るのに使う。voices/mac-say.js、voices/windows-sapi.js）
 *
 * シェルを通さずに起動する。標準入力は閉じ、標準エラー出力は捨てる。
 */
'use strict';

const childProcess = require('node:child_process');

/** 標準出力の長さの上限（バイト）。超えたら読むのをやめる（声の一覧は 20 KB ほど） */
const MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * command を起動し、終了コード 0 で終われば、標準出力を UTF-8 の文字列で返す。
 * 起動できない、0 以外で終わった、timeoutMs のうちに終わらない、出力が MAX_OUTPUT_BYTES を超えたときは null。reject しない。
 * 終わらないときと、出力が超えたときは、コマンドを強制終了し、終わるのを待たずに返す
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs: number, env?: object }} options
 */
function readCommandOutput(command, args, { timeoutMs, env = process.env }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env });
    } catch {
      resolve(null);
      return;
    }
    const chunks = [];
    let bytes = 0;
    /**
     * 時間切れと、出力が上限を超えたとき。close を待たずに null で返す（シグナルを受けても終わらないコマンドや、
     * 標準出力を開いたままの子孫のプロセスがあると、close が来ないため）。
     * タイマーを止め、標準出力を閉じる（data が来なくなる）ので、呼ばれるのは 1 回だけ
     */
    const fail = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.kill('SIGKILL');
      resolve(null);
    };
    const timer = setTimeout(fail, timeoutMs);
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) fail();
      else chunks.push(chunk);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      // fail() のあとに届いた close では、もう null で返してあるので、何も変わらない
      resolve(code === 0 ? Buffer.concat(chunks).toString('utf8') : null);
    });
  });
}

module.exports = { readCommandOutput };
