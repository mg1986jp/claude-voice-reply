#!/usr/bin/env node
/**
 * エンジンを入れる処理（/voice-reply:setup （エンジン名） install で、フック（setup.js）が切り離して起動する）
 *
 *   node setup-worker.js （エンジン名）
 *
 * データフォルダは、フックから受け継いだ環境変数 CLAUDE_PLUGIN_DATA。入れる流れは engines/installer.js、
 * 進み具合と結果は、データフォルダの engines/（エンジン名）/state.json に書く（/voice-reply:setup status で見る）。
 * 同じエンジンを、ほかのプロセスが入れている途中なら、何もせずに終わる（入れている途中の印。engines/engine-files.js）。
 * フックが確かめたあとに、ほかのプロセスが入れ終えていたときも、何もせずに終わる。
 * 確かめるために起動したエンジンは、確かめたら止める（この処理が終わったあとは動かない）。
 * 入れられたら、まだ声を選んでいない人（データフォルダに voice.json がない人）には、そのエンジンの初期の声を書く
 * （lib/voice-settings.js。すでに選んでいる人の声は変えない）。
 */
'use strict';

const { getDataDir } = require('./lib/paths');
const { findEngine } = require('./engines/catalog');
const { enginePaths, isInstalled, writeState, acquireLock, releaseLock } = require('./engines/engine-files');
const { install } = require('./engines/installer');
const { defaultVoice } = require('./voices/engine-voice');
const { writeVoiceIfAbsent } = require('./lib/voice-settings');

/**
 * まだ声を選んでいなければ、入れたエンジンの初期の声を voice.json に書く（speakers は、入れたときに確かめた声の一覧）。
 * 書けなくても止めない（エンジンは入っている。声を選んでいないままになり、auto は表の DEFAULT_VOICE_ENGINE で読む）
 */
function writeDefaultVoice(dataDir, engine, speakers) {
  const voice = defaultVoice(engine, speakers);
  if (voice === null) return;
  try {
    writeVoiceIfAbsent(dataDir, voice);
  } catch {
    // 書けないときは、声を選んでいないままにする
  }
}

async function main() {
  const dataDir = getDataDir();
  const engine = findEngine(process.argv[2]);
  if (!dataDir || engine === null) return;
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
      const speakers = await install(engine, paths, { platform: process.platform, arch: process.arch });
      if (speakers !== null) writeDefaultVoice(dataDir, engine, speakers);
    }
  } finally {
    releaseLock(paths);
  }
}

main().catch(() => {
  // 状態を書けないときなどは、知らせる手段がない
});
