#!/usr/bin/env node
/**
 * PostToolUse フック: Claude が読んだり直したりしたファイルを書き留める（読み上げの頭で、作業の場所を名乗るため）
 *
 * hooks/hooks.json で PostToolUse に async: true で登録し、matcher で Read・Edit・Write・NotebookEdit だけに絞る。
 * 書き留めるのはファイルのパスだけ（Read・Edit・Write は file_path、NotebookEdit は notebook_path）。中身は書き留めない。
 * 探しただけ（Glob・Grep）や、移動しただけ（Bash の cd）は数えない。
 * 場所を決めるのは、返事が終わったときの Stop フック（speak.js。lib/touched-files.js を参照）。
 *
 * 読み上げがオフのときや、読み上げが動かない OS では、何もしない（speak.js も場所を決めないため）。
 * どんなときも終了コード 0 で終わる（Claude の動きを止めない）。
 */
'use strict';

const fs = require('node:fs');
const { getDataDir, getWorkDir } = require('./lib/paths');
const { isEnabled } = require('./lib/state');
const { recordTouchedFile } = require('./lib/touched-files');
const { getOsVoice } = require('./voices');

function main() {
  const dataDir = getDataDir();
  if (!dataDir || !isEnabled(dataDir) || !getOsVoice()) return;
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const sessionId = input?.session_id;
  const file = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (typeof sessionId !== 'string' || typeof file !== 'string' || file === '') return;
  recordTouchedFile(getWorkDir(dataDir), sessionId, file);
}

try {
  main();
} catch {
  // 書き留められなくても、Claude の動きは止めない（その返事の場所が分からないだけ）
}
