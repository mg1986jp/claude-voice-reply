/**
 * リリースノートの言葉を照らす（issue #51 の「決めたこと」の 7 と、「やること」のライセンスやクレジットに関わる言葉）
 *
 * - 「by @」が付く行（PR の一覧の行）は外して当てる。2026-12-05 に、2 つのエンジンの正式な 69 回のリリースノートで調べたとき、
 *   ライセンスの言葉は、依存ライブラリのライセンスの一覧を作る処理の、開発の PR の行（例：「chore: … pip-licenses … by @…」）にしか出てこず、
 *   PR の一覧の行を外すと一度も当たらなかった
 * - 声の追加は、VOICEVOX ENGINE がリリースの要約の行に「キャラクター「…」を追加」「「…」の「…」スタイルを追加」の形で書く
 *   （65 回中 20 回）。声ごとに利用規約とクレジットがあり、表の voices の人数とスタイル数も古くなるので、PR の本文に引用する
 */
'use strict';

/** PR の一覧の行の印 */
const PR_LIST_MARK = 'by @';
const LICENSE_WORDS = /ライセンス|license|利用規約|規約|クレジット|credit|著作権|copyright|ACML|商用/i;
const VOICE_ADDED = [/キャラクター「[^」]+」.*を追加/, /」の「[^」]+」スタイルを追加/];

/** リリースノートから、ライセンスやクレジットに関わる行と、声が増えた行を取り出す（PR の一覧の行は外す） */
function scanNotes(body) {
  const lines = String(body ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.includes(PR_LIST_MARK));
  return {
    licenseLines: lines.filter((line) => LICENSE_WORDS.test(line)),
    voiceLines: lines.filter((line) => VOICE_ADDED.some((pattern) => pattern.test(line))),
  };
}

module.exports = { scanNotes, LICENSE_WORDS, VOICE_ADDED };
