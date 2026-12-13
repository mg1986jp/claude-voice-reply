/**
 * テスト用の偽の osascript（Mac の再生のプロセス。scripts/lib/wav-player.js の PersistentPlayer が起動するもの）
 *
 * 偽の子プロセス（fake-spawn.js の FakeChild）に、本物の再生のスクリプト（MAC_PLAY_SCRIPT）と同じ受け答えをさせる（やり取りの決まりは、
 * wav-player.js の頭の説明。Windows の PowerShell も同じ決まりなので、Windows の鳴らし方のテストでも使う）。
 * 本物と同じく、ready と書いてから標準入力を読む（ready を書かないときは、標準入力を読まずに固まる）。
 *
 *   runOsascript(child, { ready, onFile, onStop, onM4a })
 *     ready   起動したら ready と書くか（初期値 true）。false なら何も書かず、標準入力も読まずに固まる（ready を待つ上限を確かめるため）
 *     onFile  WAV のパスを 1 行読むたびに onFile(file, child) を呼び、返した応え方（下の表）で応える。初期値は、いつも PLAY
 *     onStop  stop を 1 行読むたびに呼ぶ応え方（下の表）。初期値は STOPPED
 *     onM4a   m4a（m4a を鳴らせるかを聞く行。Windows の鳴らし方だけが書く）を 1 行読むたびに呼ぶ応え方（下の表）。初期値は M4A_YES
 *   標準入力が閉じられたら（close()）、読んだ行に応えてから終わる（終了コード 0）。もう終わっていれば、何もしない
 *
 * WAV への応え方（onFile が返すもの。どれも (child) => void）:
 *   PLAY               started と played を書く（最後まで鳴らした）
 *   FAIL               failed と書く（読み込めない。何も鳴らさず、次の行を待つ）
 *   HOLD               started だけを書き、鳴らし続ける（テストが finishPlaying(child) を呼ぶか、stop で止めるまで）
 *   SILENT             何も書かない（テストが child.stdout に書くか、失敗させるまで）。onStop に渡すと、stop に答えない（固まった）
 *   EXIT_BEFORE_START  何も書かずに終わる（終了コード 1）
 *   EXIT_AFTER_START   started を書いてから終わる（終了コード 1。鳴らしている途中で終わった）
 * stop への応え方（onStop に渡すもの。どれも (child) => void）:
 *   STOPPED              stopped と書く（鳴らしている音を止めた。鳴らしていなくても書く）
 *   PLAYED_THEN_STOPPED  played と stopped を書く（stop を読む前に、鳴らし終えていた）
 * m4a への応え方（onM4a に渡すもの。どれも (child) => void。SILENT を渡すと、答えない）:
 *   M4A_YES  m4a yes と書く（m4a を鳴らせる）
 *   M4A_NO   m4a no と書く（m4a を鳴らせない）
 *
 *   writeLines(child, ...lines)  偽の osascript の標準出力に、1 行ずつ書く
 *   finishPlaying(child)         HOLD で鳴らしている WAV を鳴らし終えたことにする（played と書く）
 *   FAILED_LINE                  FAIL が書く行（本物が、ないファイルに書くもの）
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { lookup } = require('../helpers');

/** FAIL が書く行（本物の osascript が、ないファイルを渡されたときに書くもの） */
const FAILED_LINE = "failed NSOSStatusErrorDomain 'wht?'";

const writeLines = (child, ...lines) => child.stdout.write(lines.map((line) => `${line}\n`).join(''));
const finishPlaying = (child) => writeLines(child, 'played');
/** まだ動いているか（終わっていれば、もう終わらせない） */
const isRunning = (child) => child.exitCode === null && child.signalCode === null;
const finishIfRunning = (child, code) => ({ true: () => child.finish(code), false: () => {} })[String(isRunning(child))]();

const PLAY = (child) => writeLines(child, 'started', 'played');
const FAIL = (child) => writeLines(child, FAILED_LINE);
const HOLD = (child) => writeLines(child, 'started');
const SILENT = () => {};
const EXIT_BEFORE_START = (child) => setImmediate(() => finishIfRunning(child, 1));
const EXIT_AFTER_START = (child) => {
  writeLines(child, 'started');
  setImmediate(() => finishIfRunning(child, 1));
};
const STOPPED = (child) => writeLines(child, 'stopped');
const PLAYED_THEN_STOPPED = (child) => writeLines(child, 'played', 'stopped');
const M4A_YES = (child) => writeLines(child, 'm4a yes');
const M4A_NO = (child) => writeLines(child, 'm4a no');

/** ready を書くか: true なら、spawn() から戻ったあとに ready と書いてから読み始める。false なら、いつまでも読み始めない */
const READY = {
  true: (child, startReading) => setImmediate(() => {
    writeLines(child, 'ready');
    startReading();
  }),
  false: () => {},
};

function runOsascript(child, { ready = true, onFile = () => PLAY, onStop = STOPPED, onM4a = M4A_YES } = {}) {
  const reading = new Promise((startReading) => READY[String(ready)](child, startReading));
  let pending = '';
  child.on('input', (text) => {
    const lines = (pending + text).split('\n');
    pending = lines.pop();
    for (const line of lines) reading.then(() => lookup({ stop: () => onStop, m4a: () => onM4a }, line, () => onFile(line, child))()(child));
  });
  child.once('input-end', () => reading.then(() => setImmediate(() => finishIfRunning(child, 0))));
}

module.exports = {
  runOsascript, writeLines, finishPlaying, FAILED_LINE,
  PLAY, FAIL, HOLD, SILENT, EXIT_BEFORE_START, EXIT_AFTER_START, STOPPED, PLAYED_THEN_STOPPED, M4A_YES, M4A_NO,
};
