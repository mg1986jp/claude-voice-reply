/**
 * プログラムのファイルが、どれもカバレッジを測る対象に入っているかのテスト
 *   npm test
 *
 * npm run test:coverage は、package.json の --test-coverage-include に当てはまるファイルだけを測る。当てはまらないファイルは、テストが 1 つも
 * なくても、100% のまま通ってしまう。新しいファイルを測り忘れないよう、リポジトリのプログラムのファイルを全部集め、測る対象か、
 * 下の「測らないファイル」の一覧（NOT_MEASURED）のどちらかに入っていることを確かめる。
 *
 * 落ちたときは、新しいファイルを scripts/ か hooks/ の下の、測る対象に入る形で置く（hooks/ の下は .ts で書く）。
 * 測らないと決めたときだけ、わけと一緒に NOT_MEASURED に書く。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scripts } = require('../package.json');

const ROOT = path.join(__dirname, '..');

/** 測らないファイルと、そのわけ */
const NOT_MEASURED = {
  'test/**': 'テストと、テストの部品',
  'hooks/**/*.test.tsx': 'mod のテスト（Claude Code のテストの道具で流す。npm run test:mod）',
  'types/**/*.d.ts': '型の定義だけで、動くコードがない',
  '.github/scripts/**': 'GitHub Actions のワークフローの部品で、利用者に届くプラグインのコードではない（持ち主が、測る対象の外と決めた）',
  '.claude-plugin/types/**': 'Claude Code が、--plugin-dir で開いたときに置く型の定義（git に入らない）',
  '.git/**': 'git の中身',
};

/** プログラムのファイル（.js、.ts、.tsx、.jsx と、.cjs や .mts など） */
const PROGRAM = /\.[cm]?[jt]sx?$/;
/**
 * Node が、測る対象に入れても、何も言わずに飛ばすファイル（Node 26.13.1 で確かめた）。測る対象に入っていないことにする。
 *   .tsx と .jsx                                          Node が読めない
 *   test.js、test-a.js、a.test.js、a_test.js、test/ の下   テストのファイルとみなす（--test-coverage-exclude の初期値）
 */
const SKIPPED_BY_NODE = ['**/*.{tsx,jsx}', '**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}'];

/** test:coverage のオプション（引用符は外す） */
const OPTIONS = scripts['test:coverage'].replaceAll('"', '').split(' ').filter((word) => word.startsWith('--'));
const INCLUDE = '--test-coverage-include=';
const MEASURED = OPTIONS.filter((option) => option.startsWith(INCLUDE)).map((option) => option.slice(INCLUDE.length));

const matches = (file, globs) => globs.some((glob) => path.posix.matchesGlob(file, glob));
/** files のうち、測る対象にも、測らないファイルの一覧にも入っていないもの */
const forgotten = (files) =>
  files.filter((file) => !matches(file, Object.keys(NOT_MEASURED)) && (matches(file, SKIPPED_BY_NODE) || !matches(file, MEASURED)));

/** リポジトリの、プログラムのファイル（リポジトリの中の場所。Windows でも / で区切る） */
function programFiles() {
  return fs
    .readdirSync(ROOT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && PROGRAM.test(entry.name))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'));
}

test('リポジトリのプログラムのファイルは、どれも、カバレッジを測る対象か、測らないファイルの一覧に入っている', () => {
  const files = programFiles();
  assert.ok(files.includes('hooks/voice-pane.ts') && files.includes('scripts/lib/download.js'), 'ファイルを集められている');
  assert.deepEqual(forgotten(files), []);
});

test('測る対象の外に置いたファイルと、Node が黙って飛ばすファイルは、測り忘れとして見つかる', () => {
  const measured = ['scripts/new.js', 'scripts/a/b/new.mjs', 'hooks/new.ts', 'hooks/a/new.ts'];
  const outside = ['new.js', 'lib/new.js', 'hooks/new.js', 'hooks/new.tsx', 'scripts/new.jsx', 'scripts/test-new.js', 'scripts/new.test.js', 'scripts/test/new.js'];
  assert.deepEqual(forgotten([...measured, ...outside]), outside);
});

test('test:coverage は、一度も読み込まないファイルも数え、行・分岐・関数のどれかが 100% を切ると失敗する。測る対象から外すオプションは付けない', () => {
  const others = OPTIONS.filter((option) => !option.startsWith(INCLUDE));
  assert.deepEqual(others, [
    '--experimental-test-coverage',
    '--test-coverage-include-all',
    '--test-coverage-lines=100',
    '--test-coverage-branches=100',
    '--test-coverage-functions=100',
  ]);
});
