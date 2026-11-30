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
 */
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const TEST_FILES = 'test/*.test.js';

const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), TEST_FILES], {
  cwd: path.join(__dirname, '..'),
  stdio: 'inherit',
});
assert.ifError(result.error); // node を起動できなかったときは、その理由を出して終わる
process.exitCode = result.status ?? 1;
