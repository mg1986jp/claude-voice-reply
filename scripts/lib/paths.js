/**
 * プラグインのファイルの置き場所
 *
 * データフォルダは Claude Code がフックに渡す CLAUDE_PLUGIN_DATA（~/.claude/plugins/data/<id>/）。
 * プラグインを更新しても残り、最後の場所からアンインストールすると消える。
 */
'use strict';

const path = require('node:path');

/** プラグインのデータフォルダ。Claude Code から渡されていなければ null。 */
function getDataDir(env = process.env) {
  return env.CLAUDE_PLUGIN_DATA || null;
}

/** 排他制御の一時ファイル（ロック、状態、最新の要求）を置くフォルダ */
function getWorkDir(dataDir) {
  return path.join(dataDir, 'tmp');
}

/** 声が作った音声の一時ファイル（エンジンの声の WAV）を置くフォルダ */
function getAudioDir(dataDir) {
  return path.join(dataDir, 'audio');
}

/** 声を選ぶ画面の試し聞きで、エンジンの声の 1 文目を取っておくフォルダ（voices/preview-cache.js） */
function getPreviewCacheDir(dataDir) {
  return path.join(dataDir, 'preview-cache');
}

/**
 * AivisHub の声（/voice-reply:fullvoice）のものを置くフォルダ。取っておいた一覧（models.json。hub/models.js）と、
 * 試し聞きの音声（samples/。hub/sample-audio.js）と、声を入れるときの、DL の途中のファイル（（UUID）.aivmx.download。hub/installer.js）と
 * 入れた記録（installed.json。hub/install-record.js）
 */
function getHubDir(dataDir) {
  return path.join(dataDir, 'hub');
}

/** 選んだ声（lib/voice-settings.js） */
function getVoiceFile(dataDir) {
  return path.join(dataDir, 'current-voice.json');
}

/** 選んだ声がなくなって初期の声に戻したことの、まだ出していない知らせ（voices/lost-voice.js） */
function getLostVoiceFile(dataDir) {
  return path.join(dataDir, 'lost-voice.json');
}

module.exports = { getDataDir, getWorkDir, getAudioDir, getPreviewCacheDir, getHubDir, getVoiceFile, getLostVoiceFile };
