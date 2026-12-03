/**
 * 選んだ声（データフォルダの voice.json）
 *
 * 中身（#38 の「設定の持ち方」）:
 *   engine       エンジンの名前（エンジンの表 engines/catalog.js の name）。OS の声を選んだときは os
 *   speakerUuid  話者の UUID（エンジンの声のとき）
 *   styleId      スタイル ID（エンジンの声のとき。エンジンごとの番号なので、engine と一緒に使う）
 *   speakerName  表示用の、話者の名前
 *   styleName    表示用の、スタイルの名前。保存したスタイルがエンジンにないとき、同じ話者の同じ名前のスタイルを探すのにも使う
 *   osVoice      OS の声の名前（ないこともある）。OS の声を選んだときと、エンジンが応答しなくて OS の声で読むときに使う
 *
 * 環境変数（VOICE_REPLY_ENGINE、VOICE_REPLY_（接頭辞）_STYLE、VOICE_REPLY_MAC_VOICE、VOICE_REPLY_WIN_VOICE）は、
 * このファイルより先に効く（voices/index.js、voices/engine-voice.js、voices/mac-say.js、voices/windows-sapi.js）。
 */
'use strict';

const fs = require('node:fs');
const { getVoiceFile } = require('./paths');

/** 文字列ならそのまま、そうでなければ null */
function textOrNull(value) {
  return typeof value === 'string' ? value : null;
}

/**
 * 選んだ声を読む。ファイルがない、読めない、形が合わないときは null（声を選んでいないとして扱う）。
 * エンジンの名前が表にあるかは、読む側（voices/index.js）が確かめる
 * @param {string|null} dataDir  データフォルダ（Claude Code から渡されていなければ null）
 * @returns {{ engine: string, speakerUuid?: string|null, styleId?: number, speakerName?: string|null, styleName?: string|null, osVoice: string|null }|null}
 */
function readVoice(dataDir) {
  if (!dataDir) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(getVoiceFile(dataDir), 'utf8'));
  } catch {
    return null;
  }
  if (typeof data?.engine !== 'string') return null;
  const osVoice = textOrNull(data.osVoice);
  if (data.engine === 'os') return { engine: 'os', osVoice };
  if (!Number.isSafeInteger(data.styleId)) return null;
  return {
    engine: data.engine,
    speakerUuid: textOrNull(data.speakerUuid),
    styleId: data.styleId,
    speakerName: textOrNull(data.speakerName),
    styleName: textOrNull(data.styleName),
    osVoice,
  };
}

module.exports = { readVoice };
