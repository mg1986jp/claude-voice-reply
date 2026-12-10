/**
 * 声を選ぶ画面（voice-picker.js）の、エンジンの声の試し聞きの 1 文目を取っておく
 *
 * 試し聞きの 1 文目（「こんにちは、（名前）です。」）は、同じ声と同じ設定なら、いつも同じ WAV になる。作るには時間がかかる
 * （2026-12-10 に Intel の Mac、Core i9-9980HK で測ると、モデルを読み込んであっても AivisSpeech Engine で約 0.9 秒、VOICEVOX ENGINE で約 0.5 秒）。
 * そこで、一度作った WAV を取っておき、次からは作らずに鳴らす。2 文目からは、今までどおり 1 文目を鳴らしている間に作る。
 * 画面を閉じても残し、次に開いたときも使う。
 *
 *   new PreviewCache(dir)  dir は、データフォルダの preview-cache（lib/paths.js の getPreviewCacheDir()）
 *   has(key)               取ってあるか
 *   find(key)              取ってある WAV のパス（なければ null）。使ったものとして、ファイルの時刻を今にする
 *   save(key, wav)         WAV を取っておき、消す決まりに当たるものを消す。書けなくても例外を投げない（試し聞きは続ける）
 *
 * key（どれかが違えば、別の声として扱う）:
 *   engine         エンジンの名前（表の name）
 *   engineVersion  エンジンの版（/version）
 *   speakerUuid    話者の UUID（/speakers の speaker_uuid）
 *   modelVersion   話者の版（/speakers の version。AivisSpeech Engine では声のモデルの版で、モデルを更新すると変わる）
 *   styleId        スタイル ID
 *   speed          速さ（エンジンに送った speedScale）
 *   pause          文と文の間（エンジンに送った postPhonemeLength）
 *   dictionary     ユーザー辞書（/user_dict）の中身の sha256（辞書に言葉を足すと、読み方が変わることがあるため）
 *   text           文
 *
 * 置き場所: （dir）/（エンジンの名前）/（エンジンの版）/（key のすべての sha256 の頭 32 桁）.wav
 *   - ファイルの名前は key のすべてから作るので、key のどれかが違えば別のファイルになり、古い声を鳴らす道がない
 *   - 書くときは、同じフォルダに別の名前（（見分け）.（pid）.（乱数）.tmp）で書いてから名前を付け替える（書きかけを鳴らさない）
 *   - エンジンの名前と版が、フォルダの名前に使える文字（英数字と . _ -）でなければ、取っておかない
 *
 * 消す決まり（save() のたびに当てはめる）:
 *   - 同じエンジンのほかの版のフォルダを消す（エンジンを入れ替えたら、古い版の声は使わない）
 *   - MAX_AGE_MS より長く使っていない WAV を消す
 *   - 合わせて MAX_BYTES を超えたら、使ったのが古いものから消す
 *   - TMP_MAX_AGE_MS より古い書きかけ（落ちた係が残したもの）を消す
 *   - プラグインをアンインストールすると、データフォルダごと消える
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** 取っておく作りの版。作り方（エンジンに送る値など）を変えたら上げる（前の版のファイルは使わなくなり、古いものから消える） */
const FORMAT = 1;
/**
 * 合わせた大きさの上限。1 文目の WAV は、2026-12-10 に測ると AivisSpeech Engine で約 172 KB、VOICEVOX ENGINE で約 92 KB。
 * VOICEVOX ENGINE 0.26.2 の 128 のスタイルをすべて聞いても約 12 MB、AivisSpeech Engine の初期の 10 のスタイルで約 1.7 MB
 */
const MAX_BYTES = 32 * 1024 * 1024;
/** これより長く使っていない WAV は消す */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** これより古い書きかけは消す（書いている途中の係のものは消さない） */
const TMP_MAX_AGE_MS = 10 * 60 * 1000;

/** フォルダの名前に使う、エンジンの名前と版の形 */
const NAME_PATTERN = /^[0-9A-Za-z._-]{1,64}$/;
const WAV_PATTERN = /^[0-9a-f]{32}\.wav$/;
const TMP_PATTERN = /^[0-9a-f]{32}\.\d+\.[0-9a-f]+\.tmp$/;

/** フォルダの名前に使えるか */
function usableName(name) {
  return typeof name === 'string' && NAME_PATTERN.test(name) && name !== '.' && name !== '..';
}

/** フォルダの中の名前。読めなければ空 */
function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** ファイルやフォルダを消す。消せたら true。消せなければ（使っている途中など）false を返し、次の機会に消す */
function removeQuietly(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    // 次の save() で消し直す
    return false;
  }
}

/** 試し聞きの 1 文目を取っておくもの（ファイルの頭の説明） */
class PreviewCache {
  #dir;

  constructor(dir) {
    this.#dir = dir;
  }

  has(key) {
    const file = this.#fileOf(key);
    return file !== null && fs.existsSync(file);
  }

  find(key) {
    if (!this.has(key)) return null;
    const file = this.#fileOf(key);
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } catch {
      // 時刻を変えられなくても鳴らせる（古いものから消すときに、早めに消えるだけ）
    }
    return file;
  }

  save(key, wav) {
    const file = this.#fileOf(key);
    if (file === null) return;
    const tmp = `${file.slice(0, -'.wav'.length)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, wav);
      fs.renameSync(tmp, file);
    } catch {
      // ほかの係が同じ声を書いて鳴らしている途中（Windows では名前を付け替えられない）などは、取っておかない
      removeQuietly(tmp);
      return;
    }
    this.#removeOtherVersions(key.engine, key.engineVersion);
    this.#prune();
  }

  /** key の WAV のパス。エンジンの名前か版がフォルダの名前に使えなければ null */
  #fileOf(key) {
    if (!usableName(key.engine) || !usableName(key.engineVersion)) return null;
    const parts = [
      FORMAT,
      key.engine,
      key.engineVersion,
      key.speakerUuid,
      key.modelVersion,
      key.styleId,
      key.speed,
      key.pause,
      key.dictionary,
      key.text,
    ];
    const digest = crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
    return path.join(this.#dir, key.engine, key.engineVersion, `${digest}.wav`);
  }

  #removeOtherVersions(engine, version) {
    const engineDir = path.join(this.#dir, engine);
    for (const name of listDir(engineDir)) {
      if (name !== version) removeQuietly(path.join(engineDir, name));
    }
  }

  /** 長く使っていないものと古い書きかけを消し、合わせて MAX_BYTES を超えていたら、使ったのが古いものから消す */
  #prune() {
    const now = Date.now();
    const kept = [];
    for (const engine of listDir(this.#dir)) {
      for (const version of listDir(path.join(this.#dir, engine))) {
        const versionDir = path.join(this.#dir, engine, version);
        for (const name of listDir(versionDir)) {
          const file = path.join(versionDir, name);
          let stat;
          try {
            stat = fs.statSync(file);
          } catch {
            continue;
          }
          const age = now - stat.mtimeMs;
          if (TMP_PATTERN.test(name)) {
            if (age > TMP_MAX_AGE_MS) removeQuietly(file);
          } else if (WAV_PATTERN.test(name)) {
            if (age > MAX_AGE_MS) removeQuietly(file);
            else kept.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
          }
        }
      }
    }
    let total = kept.reduce((sum, entry) => sum + entry.size, 0);
    for (const entry of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= MAX_BYTES) break;
      // 消せなかったものは残っているので、大きさから引かず、次に古いものを消す
      if (removeQuietly(entry.file)) total -= entry.size;
    }
  }
}

module.exports = { PreviewCache };
