/**
 * /voice-reply:toggle のフック（scripts/toggle.js）を実際に起動するテスト: 引数と今の状態からオン・オフを決め、オンにしたとき、読み上げが動く OS でだけ要約の指示を渡す
 * mod の形（引数 mod。hooks/voice-pane.ts が起動する）では、Claude に伝える文章でなく、結果を 1 行の JSON で返すことも確かめる
 *   npm test
 *
 * OS は test/fixtures/platform.js で決める（どの OS でも、Mac・Windows・それ以外のふるまいを確かめるため）。
 * 指示を読めないときと、思いがけない例外が起きたときは、test/fixtures/ の道具（no-prompt.js、stdout-throws.js）で起こす。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { readSpeakPrompt } = require('../scripts/lib/prompts');

const TOGGLE = path.join(__dirname, '..', 'scripts', 'toggle.js');
const PLATFORM = path.join(__dirname, 'fixtures', 'platform.js');
const NO_PROMPT = path.join(__dirname, 'fixtures', 'no-prompt.js');
const STDOUT_THROWS = path.join(__dirname, 'fixtures', 'stdout-throws.js');

/**
 * 要約は付けなくてよいという指示（prompts/no-speak.md）の中身。オフにしたときと、声がないときに Claude に伝える文章の組み立てに使う。
 * readNoSpeakPrompt() を使わずに、ここで直接読む（prompts.js の不具合を、このテストで見逃さないため）
 */
const NO_SPEAK = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'no-speak.md'), 'utf8').replace(/\r\n?/g, '\n').trim();

test('オンにしたとき、読み上げが動く OS（Mac・Windows）では要約の指示を渡し、それ以外の OS では「声がない」と伝える', (t) => {
  const dataDir = h.makeWorkDir(t);
  const withPrompt = `voice-reply の読み上げをオンにした。\n\n${readSpeakPrompt()}`;
  const noVoice = `voice-reply の読み上げをオンにした。ただし、この OS には対応する声がないため、読み上げは動かない。\n\n${NO_SPEAK}`;
  // [OS, Claude に伝える文章]
  const cases = [
    ['darwin', withPrompt],
    ['win32', withPrompt],
    ['linux', noVoice],
  ];
  for (const [platform, expected] of cases) {
    const result = spawnSync(process.execPath, ['--require', PLATFORM, TOGGLE], {
      env: { ...h.envWithoutVoiceReply(), CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: platform },
      input: JSON.stringify({ hook_event_name: 'UserPromptExpansion', command_name: 'voice-reply:toggle', command_args: 'on' }),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, platform);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, expected, platform);
  }
});

/** フックの入力（JSON の文字列）。fields で command_args などを足す */
const inputWith = (fields) => JSON.stringify({ hook_event_name: 'UserPromptExpansion', command_name: 'voice-reply:toggle', ...fields });
/** 今のオン・オフの状態（disabled があればオフ） */
const stateOf = (dataDir) => ({ true: 'off', false: 'on' })[String(fs.existsSync(path.join(dataDir, 'disabled')))];

/** toggle.js を、Mac として動いていることにして起動する（fixtures は一緒に読み込む道具） */
function runToggle(env, input, fixtures = []) {
  return spawnSync(process.execPath, ['--require', PLATFORM, ...fixtures.flatMap((fixture) => ['--require', fixture]), TOGGLE], {
    env: { ...h.envWithoutVoiceReply(), FAKE_PLATFORM: 'darwin', ...env },
    input,
    encoding: 'utf8',
  });
}
/** Claude に伝える文章 */
const contextOf = (result) => JSON.parse(result.stdout).hookSpecificOutput.additionalContext;

const TURNED_ON = `voice-reply の読み上げをオンにした。\n\n${readSpeakPrompt()}`;
const TURNED_OFF = `voice-reply の読み上げをオフにした。\n\n${NO_SPEAK}`;
/** 使えない引数のときの文章 */
const unusable = (args, state) => `voice-reply の読み上げの切り替えで、引数「${args}」は使えない（使えるのは on と off、または引数なし）。読み上げは${state}のまま。`;

test('引数なしなら今と逆に、on・off ならその状態にし、使えない引数なら変えない。フックの入力が使えないときは引数なしとして扱う', (t) => {
  // [説明, 前の状態, フックの入力, Claude に伝える文章, あとの状態]
  const cases = [
    ['引数なし: オンからオフにする', 'on', inputWith({ command_args: '' }), TURNED_OFF, 'off'],
    ['引数なし: オフからオンにする', 'off', inputWith({ command_args: '' }), TURNED_ON, 'on'],
    ['空白だけの引数は、引数なしと同じ', 'on', inputWith({ command_args: '   ' }), TURNED_OFF, 'off'],
    ['off: オンからオフにする', 'on', inputWith({ command_args: 'off' }), TURNED_OFF, 'off'],
    ['off: 大文字と前後の空白があっても off として読む', 'on', inputWith({ command_args: ' OFF ' }), TURNED_OFF, 'off'],
    ['on: オフからオンにする', 'off', inputWith({ command_args: 'on' }), TURNED_ON, 'on'],
    ['使えない引数: オンのまま変えず、前後の空白を除いた引数を伝える', 'on', inputWith({ command_args: ' xyz ' }), unusable('xyz', 'オン'), 'on'],
    ['使えない引数: オフのまま変えない', 'off', inputWith({ command_args: 'xyz' }), unusable('xyz', 'オフ'), 'off'],
    ['command_args がなければ、引数なしと同じ', 'on', inputWith({}), TURNED_OFF, 'off'],
    ['command_args が文字列でなければ、引数なしと同じ', 'on', inputWith({ command_args: 1 }), TURNED_OFF, 'off'],
    ['フックの入力が null なら、引数なしと同じ', 'on', 'null', TURNED_OFF, 'off'],
    ['フックの入力が JSON として読めなければ、引数なしと同じ', 'on', '{', TURNED_OFF, 'off'],
  ];
  for (const [label, before, input, expected, after] of cases) {
    const dataDir = h.makeWorkDir(t);
    h.prepareState(dataDir, before);
    const result = runToggle({ CLAUDE_PLUGIN_DATA: dataDir }, input);
    assert.equal(result.status, 0, label);
    assert.equal(contextOf(result), expected, label);
    assert.equal(stateOf(dataDir), after, label);
  }
});

test('データフォルダが渡されないときは、切り替えられなかったと伝える', () => {
  const result = runToggle({ CLAUDE_PLUGIN_DATA: '' }, inputWith({ command_args: 'off' }));
  assert.equal(result.status, 0);
  assert.equal(contextOf(result), 'voice-reply の読み上げを切り替えられなかった（Claude Code からプラグインのデータフォルダが渡されなかった）。');
});

test('disabled を作れない・消せないときは、切り替えられなかった理由と、今の状態のままであることを伝える', (t) => {
  // [説明, データフォルダを用意して、そのパスを返す関数, 引数, Claude に伝える文章の形, あとの状態]
  const cases = [
    [
      'データフォルダがファイルで、disabled を作れない: オンのまま',
      (root) => {
        const file = path.join(root, 'data');
        fs.writeFileSync(file, '');
        return file;
      },
      'off',
      /^voice-reply の読み上げを切り替えられなかった（.+）。読み上げはオンのまま。$/s,
      'on',
    ],
    [
      'disabled がフォルダで、消せない: オフのまま',
      (root) => {
        const dataDir = path.join(root, 'data');
        fs.mkdirSync(path.join(dataDir, 'disabled'), { recursive: true });
        return dataDir;
      },
      'on',
      /^voice-reply の読み上げを切り替えられなかった（.+）。読み上げはオフのまま。$/s,
      'off',
    ],
  ];
  for (const [label, makeDataDir, args, expected, after] of cases) {
    const dataDir = makeDataDir(h.makeWorkDir(t));
    const result = runToggle({ CLAUDE_PLUGIN_DATA: dataDir }, inputWith({ command_args: args }));
    assert.equal(result.status, 0, label);
    assert.match(contextOf(result), expected, label);
    assert.equal(stateOf(dataDir), after, label);
  }
});

test('オンにしたとき、要約の指示を読めなければ、オンにしたことだけを伝える', (t) => {
  const dataDir = h.makeWorkDir(t);
  h.prepareState(dataDir, 'off');
  const result = runToggle({ CLAUDE_PLUGIN_DATA: dataDir }, inputWith({ command_args: 'on' }), [NO_PROMPT]);
  assert.equal(result.status, 0);
  assert.equal(contextOf(result), 'voice-reply の読み上げをオンにした。');
  assert.equal(stateOf(dataDir), 'on');
});

test('オフにしたときと、オンにしたが声がないとき、要約は付けなくてよいという指示を読めなければ、したことだけを伝える', (t) => {
  // [説明, OS, 前の状態, 引数, Claude に伝える文章, あとの状態]
  const cases = [
    ['オフにしたとき', 'darwin', 'on', 'off', 'voice-reply の読み上げをオフにした。', 'off'],
    ['オンにしたが、この OS に対応する声がないとき', 'linux', 'off', 'on', 'voice-reply の読み上げをオンにした。ただし、この OS には対応する声がないため、読み上げは動かない。', 'on'],
  ];
  for (const [label, platform, before, args, expected, after] of cases) {
    const dataDir = h.makeWorkDir(t);
    h.prepareState(dataDir, before);
    const result = runToggle({ CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: platform }, inputWith({ command_args: args }), [NO_PROMPT]);
    assert.equal(result.status, 0, label);
    assert.equal(contextOf(result), expected, label);
    assert.equal(stateOf(dataDir), after, label);
  }
});

test('思いがけない例外が起きても、何も出さずに終了コード 0 で終わる（コマンドの実行を止めない）', (t) => {
  const dataDir = h.makeWorkDir(t);
  const result = runToggle({ CLAUDE_PLUGIN_DATA: dataDir }, inputWith({ command_args: 'off' }), [STDOUT_THROWS]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '', '例外を外に出さない');
});

// ---- mod の形（引数 mod。hooks/voice-pane.ts が起動する。#102） ----

/** toggle.js を、mod の形で、Mac として動いていることにして起動する */
function runAsMod(env, input, fixtures = []) {
  return spawnSync(process.execPath, ['--require', PLATFORM, ...fixtures.flatMap((fixture) => ['--require', fixture]), TOGGLE, 'mod'], {
    env: { ...h.envWithoutVoiceReply(), FAKE_PLATFORM: 'darwin', ...env },
    input,
    encoding: 'utf8',
  });
}
/** mod の形の答え（1 行の JSON） */
const resultOf = (result) => JSON.parse(result.stdout);
/** 切り替えたときの答え */
const switched = (enabled, prompt) => ({ outcome: 'switched', enabled, detail: null, prompt });

test('mod の形では、Claude に伝える文章は作らず、切り替えた結果と Claude に渡す指示を、1 行の JSON で返す', (t) => {
  // [説明, OS, 前の状態, 引数, 答え, あとの状態]
  const cases = [
    ['引数なし: オンからオフにする', 'darwin', 'on', '', switched(false, NO_SPEAK), 'off'],
    ['引数なし: オフからオンにする', 'darwin', 'off', '', switched(true, readSpeakPrompt()), 'on'],
    ['off: もうオフでも、オフにしたと答える', 'darwin', 'off', 'off', switched(false, NO_SPEAK), 'off'],
    ['on: 大文字と前後の空白があっても on として読む', 'win32', 'off', ' ON ', switched(true, readSpeakPrompt()), 'on'],
    ['on: この OS に対応する声がない', 'linux', 'off', 'on', { outcome: 'noVoice', enabled: true, detail: null, prompt: NO_SPEAK }, 'on'],
    ['使えない引数: 変えず、前後の空白を除いた引数を返す', 'darwin', 'on', ' xyz ', { outcome: 'badArgument', enabled: true, detail: 'xyz', prompt: null }, 'on'],
  ];
  for (const [label, platform, before, args, expected, after] of cases) {
    const dataDir = h.makeWorkDir(t);
    h.prepareState(dataDir, before);
    const result = runAsMod({ CLAUDE_PLUGIN_DATA: dataDir, FAKE_PLATFORM: platform }, inputWith({ command_args: args }));
    assert.equal(result.status, 0, label);
    assert.deepEqual(resultOf(result), expected, label);
    assert.equal(stateOf(dataDir), after, label);
  }
});

test('mod の形で、切り替えられないときは、わけと今の状態を返す。データフォルダがないときは、今の状態も null', (t) => {
  const file = path.join(h.makeWorkDir(t), 'data');
  fs.writeFileSync(file, '');
  const failed = resultOf(runAsMod({ CLAUDE_PLUGIN_DATA: file }, inputWith({ command_args: 'off' })));
  assert.deepEqual({ ...failed, detail: typeof failed.detail }, { outcome: 'failed', enabled: true, detail: 'string', prompt: null }, 'disabled を作れない');
  assert.notEqual(failed.detail, '', 'わけは空でない');
  assert.deepEqual(resultOf(runAsMod({ CLAUDE_PLUGIN_DATA: '' }, inputWith({ command_args: 'off' }))), { outcome: 'noDataDir', enabled: null, detail: null, prompt: null });
});

test('mod の形で、指示を読めないときは、prompt を null にする（空の知らせを Claude に渡さない）', (t) => {
  // [説明, 前の状態, 引数, 答え]
  const cases = [
    ['オフにしたとき', 'on', 'off', switched(false, null)],
    ['オンにしたとき', 'off', 'on', switched(true, null)],
  ];
  for (const [label, before, args, expected] of cases) {
    const dataDir = h.makeWorkDir(t);
    h.prepareState(dataDir, before);
    assert.deepEqual(resultOf(runAsMod({ CLAUDE_PLUGIN_DATA: dataDir }, inputWith({ command_args: args }), [NO_PROMPT])), expected, label);
  }
});
