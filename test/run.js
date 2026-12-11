/**
 * テストを node --test で流す（npm test と npm run test:coverage から呼ぶ）
 *   node test/run.js [Node のオプション ...]
 *
 * npm は、npm test -- <オプション> の <オプション> を、package.json に書いたコマンドの最後に付け足す。
 * Node は、テストのファイルの指定をコマンドの最後の引数として受け取り（Node のドキュメントの「Running tests from the command line」）、
 * それより後ろにあるものをオプションとして読まない。そのため、package.json のコマンドがファイルの指定で終わっていると、
 * 付け足したオプションは Node に効かず、何も言われずに無視される（issue #21）。
 * ここでは、受け取ったオプションをファイルの指定より前に並べ直して、node --test を起動する。
 *
 * - テストのファイルは test/*.test.js だけ。ファイルの指定なしで node --test を流すと、Node は test/ の下の .js をすべて拾い、
 *   test/fixtures/ の偽物のスクリプトまでテストとして流すため、ファイルの指定は外さない
 * - ファイルの指定は展開せずに渡し、Node に展開させる。シェルを通さずに起動するので、Mac と Windows で同じに動く
 * - 子の node の終了コードを、そのまま返す。シグナルで終わったときなど、終了コードがないときは 1 を返す
 * - テストのどのプロセスにも、そこから起動する子プロセスにも、本物の読み上げエンジンと AivisHub につながせない道具
 *   （test/fixtures/no-real-engine.js）を読み込ませる（環境変数 NODE_OPTIONS の --require。NODE_OPTIONS は子プロセスに受け継がれる）。
 *   道具は、本物のエンジンのポートと AivisHub の本物の場所へのつなぎを止めて、一時フォルダの記録（環境変数 REAL_ENGINE_LOG）に書く。テストが終わったら記録を読み、つなごうとしたプロセスが
 *   あれば、テストがすべて通っていても、記録を出して 1 を返す
 */
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_FILES = 'test/*.test.js';
/** 本物のエンジンと AivisHub につながせない道具 */
const NO_REAL_ENGINE = path.join(__dirname, 'fixtures', 'no-real-engine.js');

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-reply-real-engine-'));
const realEngineLog = path.join(logDir, 'real-engine.log');
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), TEST_FILES], {
  cwd: path.join(__dirname, '..'),
  stdio: 'inherit',
  env: {
    ...process.env,
    // パスは JSON の書き方の引用符で囲む（空白があっても 1 つの値になり、Windows の \ は \\ と書いて、Node が \ と読む）。前からある値は残す
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require ${JSON.stringify(NO_REAL_ENGINE)}`].filter(Boolean).join(' '),
    REAL_ENGINE_LOG: realEngineLog,
  },
});
const attempts = { true: () => fs.readFileSync(realEngineLog, 'utf8'), false: () => '' }[String(fs.existsSync(realEngineLog))]();
fs.rmSync(logDir, { recursive: true, force: true });
assert.ifError(result.error); // node を起動できなかったときは、その理由を出して終わる
process.exitCode = result.status ?? 1;

// 本物のエンジンのポートか AivisHub につなごうとしたプロセスがあれば、テストがすべて通っていても失敗にする
const REPORT_ATTEMPTS = {
  true: () => {},
  false: () => {
    console.error(`\n本物の読み上げエンジンのポートか、本物の AivisHub に、つなごうとしたプロセスがあった（つながずに止めた。test/fixtures/no-real-engine.js）:\n${attempts}`);
    process.exitCode = 1;
  },
};
REPORT_ATTEMPTS[String(attempts === '')]();
