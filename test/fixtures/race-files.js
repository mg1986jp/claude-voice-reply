/**
 * テスト用: /voice-reply:setup のフック（scripts/setup.js）がファイルを読む合間に、入れる処理（入れ替えの処理）がファイルを書き換えたことにする
 * （node --require で読み込む）
 *
 * 環境変数 RACE_FILES（JSON）: { watch, nth, steps }
 *   watch  見張るファイルのパス
 *   nth    見張るファイルを、合わせて nth 回読んだ直後に（読めなかったときも）、steps を順に起こす（1 回だけ）
 *   steps  [{ file, text }]。text が null ならそのファイルを消し、文字ならその中身で書く
 *
 * 入れる処理が始まる瞬間（印ができ、state.json が installing になる）と、終わる瞬間（state.json が done になり、印が消える）が、
 * setup.js が印と状態のファイルを読む間のどこで起きても、決まった順で起こせるようにする。
 */
'use strict';

const fs = require('node:fs');

const config = JSON.parse(process.env.RACE_FILES);
const watched = new Set(config.watch);
const readFileSync = fs.readFileSync;

/** text が null かどうかごとの、1 つの書き換え */
const STEPS = {
  true: (file) => fs.rmSync(file, { force: true }),
  false: (file, text) => fs.writeFileSync(file, text),
};
/** 見張るファイルを nth 回読んだところかどうかごとの、読んだあとにすること */
const AFTER_READ = {
  true: () => {
    for (const { file, text } of config.steps) STEPS[String(text === null)](file, text);
  },
  false: () => {},
};
/** 見張るファイルを読んだ回数 */
let reads = 0;

fs.readFileSync = function readFileSyncWithRace(file, ...rest) {
  try {
    return readFileSync.call(this, file, ...rest);
  } finally {
    reads += Number(watched.has(file));
    AFTER_READ[String(watched.has(file) && reads === config.nth)]();
  }
};
