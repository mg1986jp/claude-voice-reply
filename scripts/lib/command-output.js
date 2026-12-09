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
 * 起動できない、0 以外で終わった、timeoutMs のうちに終わらない（止める）、出力が MAX_OUTPUT_BYTES を超えた（止める）ときは null。reject しない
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
    let failed = false;
    const fail = () => {
      failed = true;
      child.kill();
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
      resolve(!failed && code === 0 ? Buffer.concat(chunks).toString('utf8') : null);
    });
  });
}

module.exports = { readCommandOutput };
