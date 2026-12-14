/**
 * 選んだ声が、エンジンからなくなったとき（#79）: 初期の声（まお）に戻して、1 行で知らせる
 *
 * 声がなくなるのは、エンジンが起動のときに AivisHub の決まり（強制削除ルール）に当たる声のモデルを自分で消したとき、アプリや手で消したとき。
 *
 *   createChosenVoice(engine, env, dataDir, saved)  選んだ声で読む声（engine-voice.js の create()）。エンジンの声の一覧を取るたびに、選んだ声が
 *                                          なくなっていないかを見て、なくなっていれば戻す（restoreIfLost()）。読み上げ（voices/index.js）、
 *                                          見張り役が起動したあとの読み込み（engines/keeper.js）、声を選ぶ画面の一覧（voice-picker.js）が使う
 *   takeLostVoiceLine(dataDir, place)      まだその場所（LostVoicePlace）で出していない知らせがあれば、その 1 行を返し、出したことにする。なければ null
 *   clearLostVoice(dataDir)                知らせを消す（声を選び直したとき）
 *
 * なくなったとみなすのは、次がすべて当てはまるときだけ:
 *   - 声のモデルを配っている所のあるエンジン（表の hub を持つもの）の声を選んでいる（モデルを足したり消したりできるのは、このエンジンだけ）
 *   - エンジンの URL が自分の PC（ほかの PC のエンジンに変えている間だけ、その声がないこともあるため、書き換えない）
 *   - エンジンの声の一覧に、保存したスタイルも、同じ話者もない（同じ話者のほかのスタイルがあれば、今までどおり、そのスタイルで読む）
 *   - エンジンの初期の声（表の voice.defaultStyleId）がある（戻す先がなければ、何もしない）
 *
 * 戻すとき: current-voice.json を初期の声に置き換え（その間に、ほかの声を選んでいれば置き換えない。OS の声の名前は引き継ぐ）、
 * データフォルダの lost-voice.json に、知らせを書く。読み上げは、もともと、選んだ声がなければ初期の声で読む（engine-voice.js の styleChoices()）。
 *
 * 知らせは、次のセッションの始め（session-start.js）と、声を選ぶ画面を開いたときに、1 回ずつ出す（どちらが先でもよい）。両方で出し終えたか、声を
 * 選び直したら、消す。lost-voice.json の形: { lost, restored, places }。lost と restored は { speakerName, styleName }、places は、まだ出していない場所
 *
 * 読み上げと画面を止めないよう、どの部品も例外を投げない（戻せなければ、次に一覧を取ったときに戻す）。
 */
'use strict';

const fs = require('node:fs');
const engineVoice = require('./engine-voice');
const { getLostVoiceFile } = require('../lib/paths');
const { writeVoiceIfSame } = require('../lib/voice-settings');

/** 知らせを出す場所 */
const LostVoicePlace = Object.freeze({ SESSION: 'session', PICKER: 'picker' });

/** 場所ごとの、次にすること（1 行の終わり。.claude/CLAUDE.md の「画面に出す文」の形） */
const NEXT_STEPS = {
  [LostVoicePlace.SESSION]: 'Run /voice-reply:voice to pick another.',
  [LostVoicePlace.PICKER]: 'Pick another.',
};

/** 知らせに出す、声の名前（「まお (ノーマル)」の形。名前を保存していない声は unknown） */
function labelOf({ speakerName, styleName }) {
  if (speakerName === null) return 'unknown';
  return styleName === null ? speakerName : `${speakerName} (${styleName})`;
}

/** 知らせを書く（別の名前で書いてから置き換える） */
function writeNotice(dataDir, notice) {
  const file = getLostVoiceFile(dataDir);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(notice, null, 2));
  fs.renameSync(temp, file);
}

/** 選んだ声（saved）がなくなったときに戻す、エンジンの初期の声（current-voice.json に書く形）。なくなっていない、戻せないときは null */
function replacementFor(engine, env, saved, speakers) {
  if (engine.hub === undefined || saved?.engine !== engine.name || !engineVoice.isLocalEngine(engine, env)) return null;
  const restored = engineVoice.defaultVoice(engine, speakers);
  if (restored?.styleId !== engine.voice.defaultStyleId) return null;
  // 読み上げと同じ順に探して、保存したスタイルか、同じ話者が見つかれば、なくなっていない
  const style = engineVoice.resolveSavedStyle(engine, saved, speakers);
  if (style.id === saved.styleId || (saved.speakerUuid !== null && style.speakerUuid === saved.speakerUuid)) return null;
  return { ...restored, osVoice: saved.osVoice };
}

/** 選んだ声（saved。readVoice() で読んだもの）が、エンジンの声の一覧（speakers。/speakers の中身）になければ、初期の声に戻して知らせを書く */
function restoreIfLost(engine, env, dataDir, saved, speakers) {
  try {
    const restored = replacementFor(engine, env, saved, speakers);
    if (restored === null || !writeVoiceIfSame(dataDir, saved, restored)) return;
    writeNotice(dataDir, {
      lost: { speakerName: saved.speakerName, styleName: saved.styleName },
      restored: { speakerName: restored.speakerName, styleName: restored.styleName },
      places: Object.values(LostVoicePlace),
    });
  } catch {
    // 書けなくても、読み上げは初期の声で続ける（声を戻せなかったときは、次に一覧を取ったときに戻す）
  }
}

/** 選んだ声（saved）で読む声。エンジンの声の一覧を取るたびに、なくなっていれば初期の声に戻す（ファイルの頭の説明） */
function createChosenVoice(engine, env, dataDir, saved) {
  return engineVoice.create(engine, env, saved, {
    onSpeakers: (speakers) => restoreIfLost(engine, env, dataDir, saved, speakers),
  });
}

/** 知らせを消す（なければ何もしない） */
function clearLostVoice(dataDir) {
  try {
    fs.rmSync(getLostVoiceFile(dataDir), { force: true });
  } catch {
    // 消せなければ、次に出すか、次に声を選んだときに消す
  }
}

/** まだ place で出していない知らせがあれば、その 1 行を返し、出したことにする。なければ（読めないときも）null */
function takeLostVoiceLine(dataDir, place) {
  try {
    const notice = JSON.parse(fs.readFileSync(getLostVoiceFile(dataDir), 'utf8'));
    if (!notice.places.includes(place)) return null;
    const line = `Voice: ${labelOf(notice.lost)} was removed - switched to ${labelOf(notice.restored)}. ${NEXT_STEPS[place]}`;
    const places = notice.places.filter((item) => item !== place);
    if (places.length === 0) clearLostVoice(dataDir);
    else writeNotice(dataDir, { ...notice, places });
    return line;
  } catch {
    // 知らせがない、読めない、出したことを書けなかった
    return null;
  }
}

module.exports = { LostVoicePlace, createChosenVoice, takeLostVoiceLine, clearLostVoice };
