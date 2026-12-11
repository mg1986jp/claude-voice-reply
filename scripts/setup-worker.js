#!/usr/bin/env node
/**
 * エンジンを入れる処理（/voice-reply:setup （エンジン名） install で、フック（setup.js）が切り離して起動する）
 *
 *   node setup-worker.js （エンジン名）
 *   node setup-worker.js （エンジン名） replace
 *
 * replace と付けたときは、入れ替え（プラグインの更新で表の版が上がったときに、入っている古い版を新しい版に入れ替える）を行う
 * （engines/replacer.js。表の版のほうが新しいときに、engines/keeper-client.js が起動する。表と違う版が入っているときの
 * /voice-reply:setup （エンジン名） install でも起動し、そのときは、表の版より新しい版が入っていても、表の版に入れ直す（issue #58））。
 * 以下は、replace を付けないとき（install）の説明。
 *
 * データフォルダは、フックから受け継いだ環境変数 CLAUDE_PLUGIN_DATA。入れる流れは engines/installer.js、
 * 進み具合と結果は、データフォルダの engines/（エンジン名）/state.json に書く（/voice-reply:setup status で見る）。
 * 同じエンジンを、ほかのプロセスが入れている途中なら、何もせずに終わる（入れている途中の印。engines/engine-files.js）。
 * フックが確かめたあとに、ほかのプロセスが入れ終えていたときも、何もせずに終わる。
 * 確かめるために起動したエンジンは、確かめたら止める（この処理が終わったあとは動かない）。
 * 入れられたら、読み上げの声（データフォルダの current-voice.json）を決め、結果を state.json に書き足す（engines/initial-voice.js。
 * まだ声を選んでいない人には、そのエンジンの初期の声を書く。ただし、ほかのエンジンを入れたときに DEFAULT_VOICE_ENGINE が
 * 応答していれば、今までの声のままにする。すでに選んでいる人の声は変えない）。書けなくても、入れる処理は失敗にしない。
 */
'use strict';

const { getDataDir } = require('./lib/paths');
const { findEngine } = require('./engines/catalog');
const { enginePaths, isInstalled, writeState, acquireLock, releaseLock } = require('./engines/engine-files');
const { install } = require('./engines/installer');
const { recordInitialVoice } = require('./engines/initial-voice');
const { replace } = require('./engines/replacer');

async function main() {
  const dataDir = getDataDir();
  const engine = findEngine(process.argv[2]);
  if (!dataDir || engine === null) return;
  if (process.argv[3] === 'replace') {
    await replace(engine, dataDir, { platform: process.platform, arch: process.arch });
    return;
  }
  const paths = enginePaths(dataDir, engine);
  let locked;
  try {
    locked = acquireLock(paths);
  } catch (err) {
    const now = new Date().toISOString();
    writeState(paths, {
      engine: engine.name,
      version: engine.version,
      port: engine.port,
      status: 'failed',
      step: 'download',
      error: `入れている途中の印を作れなかった（${err.message}）。データフォルダに書き込めるかを確かめてから、もう一度入れる。`,
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
    });
    return;
  }
  if (!locked) return;
  try {
    if (!isInstalled(paths, engine)) {
      // 環境変数は、起動を待つ上限を読むため（CI の real-engine だけが VOICE_REPLY_INSTALL_START_SECONDS を渡す。installer.js の startTimeoutMs()）
      const speakers = await install(engine, paths, { platform: process.platform, arch: process.arch }, { env: process.env });
      await recordInitialVoice(dataDir, engine, paths, speakers, process.env);
    }
  } finally {
    releaseLock(paths);
  }
}

main().catch(() => {
  // 状態を書けないときなどは、知らせる手段がない
});
