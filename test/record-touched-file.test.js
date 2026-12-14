/**
 * PostToolUse フック（scripts/record-touched-file.js）を実際に起動するテスト: 読んだり直したりしたファイルのパスと、直したか読んだかだけを書き留める
 *   npm test
 *
 * OS は test/fixtures/platform.js で決める（どの OS でも、Mac・Windows・それ以外のふるまいを確かめるため）。
 * パスはすべて偽のもの（例の値）。書き留めるだけで、そのファイルは読まない。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { takeTouchedFiles } = require('../scripts/lib/touched-files');

const RECORD = path.join(__dirname, '..', 'scripts', 'record-touched-file.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');

/** record-touched-file.js を PostToolUse フックとして起動し、フックの入力として input（文字列）をそのまま渡す */
function runRecord(dataDir, input, { platform = 'darwin', extraEnv = {} } = {}) {
  return spawnSync(process.execPath, ['--require', PLATFORM, RECORD], {
    env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: platform, ...extraEnv },
    input,
    encoding: 'utf8',
  });
}

/** PostToolUse フックの入力（JSON の文字列） */
const hookInput = (toolName, toolInput, extra = {}) =>
  JSON.stringify({ session_id: 'tab-A', hook_event_name: 'PostToolUse', tool_name: toolName, tool_input: toolInput, ...extra });

test('読み上げが動く OS（Mac・Windows）では、Read・Edit・Write は file_path を、NotebookEdit は notebook_path を書き留める。Edit・Write・NotebookEdit は「直した」、Read は「読んだ」とする', (t) => {
  // [説明, OS, フックの入力, 書き留めたもの]
  const cases = [
    ['Edit は直した（Mac の形のパス）', 'darwin', hookInput('Edit', { file_path: '/Users/taro/_projects/app/a.js', old_string: 'a', new_string: 'b' }), { file: '/Users/taro/_projects/app/a.js', edited: true }],
    ['Read は読んだ（Windows の形のパス）', 'win32', hookInput('Read', { file_path: 'C:\\Users\\taro\\notes\\a.md' }), { file: 'C:\\Users\\taro\\notes\\a.md', edited: false }],
    ['Write は直した', 'win32', hookInput('Write', { file_path: 'G:\\マイドライブ\\メモ.md', content: '中身は書き留めない' }), { file: 'G:\\マイドライブ\\メモ.md', edited: true }],
    ['NotebookEdit は直した（notebook_path）', 'darwin', hookInput('NotebookEdit', { notebook_path: '/Users/taro/nb/a.ipynb', new_source: 'x' }), { file: '/Users/taro/nb/a.ipynb', edited: true }],
  ];
  for (const [label, platform, input, expected] of cases) {
    const dataDir = h.makeWorkDir(t);
    const result = runRecord(dataDir, input, { platform });
    assert.equal(result.status, 0, label);
    assert.equal(result.stderr, '', label);
    assert.deepEqual(takeTouchedFiles(path.join(dataDir, 'tmp'), 'tab-A'), [expected], label);
  }
});

test('続けて書き留めると、書いた順に並ぶ', (t) => {
  const dataDir = h.makeWorkDir(t);
  runRecord(dataDir, hookInput('Read', { file_path: '/Users/taro/a.md' }));
  runRecord(dataDir, hookInput('Edit', { file_path: '/Users/taro/b.md' }));
  assert.deepEqual(takeTouchedFiles(path.join(dataDir, 'tmp'), 'tab-A'), [
    { file: '/Users/taro/a.md', edited: false },
    { file: '/Users/taro/b.md', edited: true },
  ]);
});

test('オフのとき、読み上げが動かない OS、データフォルダがないとき、入力にタブやパスがないときは、何も書き留めない', (t) => {
  const readable = hookInput('Edit', { file_path: '/Users/taro/a.md' });
  // [説明, 状態, OS, 環境変数, フックの入力]
  const cases = [
    ['オフ', 'off', 'darwin', {}, readable],
    ['読み上げが動かない OS（linux）', 'on', 'linux', {}, readable],
    ['データフォルダが渡されない', 'on', 'darwin', { CLAUDE_PLUGIN_DATA: '' }, readable],
    ['フックの入力が null', 'on', 'darwin', {}, 'null'],
    ['フックの入力が JSON として読めない', 'on', 'darwin', {}, '{'],
    ['session_id がない', 'on', 'darwin', {}, JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '/Users/taro/a.md' } })],
    ['session_id が文字列でない', 'on', 'darwin', {}, hookInput('Edit', { file_path: '/Users/taro/a.md' }, { session_id: 1 })],
    ['tool_input がない', 'on', 'darwin', {}, JSON.stringify({ session_id: 'tab-A', tool_name: 'Edit' })],
    ['file_path も notebook_path もない（Glob など）', 'on', 'darwin', {}, hookInput('Glob', { pattern: '**/*.js' })],
    ['file_path が空文字', 'on', 'darwin', {}, hookInput('Edit', { file_path: '' })],
    ['file_path が文字列でない', 'on', 'darwin', {}, hookInput('Edit', { file_path: 1 })],
  ];
  for (const [label, state, platform, extraEnv, input] of cases) {
    const dataDir = h.makeWorkDir(t);
    h.prepareState(dataDir, state);
    const result = runRecord(dataDir, input, { platform, extraEnv });
    assert.equal(result.status, 0, label);
    assert.equal(result.stderr, '', `${label}: 例外を外に出さない`);
    assert.equal(fs.existsSync(path.join(dataDir, 'tmp')), false, `${label}: 書き留めのフォルダも作らない`);
  }
});

test('書き留められないとき（作業フォルダを作れない）も、例外を出さずに終了コード 0 で終わる（Claude の動きを止めない）', (t) => {
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(path.join(dataDir, 'tmp'), ''); // 作業フォルダの名前のファイルがあって、フォルダを作れない
  const result = runRecord(dataDir, hookInput('Edit', { file_path: '/Users/taro/a.md' }));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
});
