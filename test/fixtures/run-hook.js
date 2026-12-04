/**
 * テスト用: フックや見張り役の入り口（scripts/ の中のスクリプト）を、子プロセスとして起動する
 *
 *   const result = await runScript(script, { args, env, input, requires })
 *     script    起動するスクリプトのパス
 *     args      スクリプトに渡す引数
 *     env       足す環境変数（PC に設定された voice-reply の設定（VOICE_REPLY_* と AI_NAME）は取り除く）
 *     input     標準入力に書く文字列（フックの入力）
 *     requires  一緒に読み込む道具（node --require で読み込む test/fixtures/ のファイル）
 *     result    { status（終了コード）, stdout, stderr }
 *
 * 終わるのを、テストのプロセスを止めずに待つ（spawnSync を使わない）。偽の見張り役（keeper-env.js）は、テストのプロセスの中で
 * 待ち受けるので、待つ間にテストのプロセスが止まっていると、子プロセスに答えられないため。
 */
'use strict';

const { spawn } = require('node:child_process');
const { envWithoutVoiceReply } = require('../helpers');

function runScript(script, { args = [], env = {}, input = '', requires = [] } = {}) {
  const child = spawn(process.execPath, [...requires.flatMap((fixture) => ['--require', fixture]), script, ...args], {
    env: { ...envWithoutVoiceReply(), ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output.stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    output.stderr += chunk;
  });
  child.stdin.end(input);
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, ...output })));
}

module.exports = { runScript };
