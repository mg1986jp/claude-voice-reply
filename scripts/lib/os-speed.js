/**
 * OS の声（Mac の say、Windows の System.Speech）の速さの倍率（環境変数 VOICE_REPLY_OS_SPEED）を読む
 *
 * 倍率の目盛りは、AivisSpeech の speedScale と同じにしている（同じ倍率なら、AivisSpeech の初期の声（まお）と同じくらいの速さに聞こえる）。
 * 目盛りは、初期の声のまお 1 つで測って決めた。ほかの AivisSpeech の声（VOICE_REPLY_AIVIS_STYLE）は測っていないので、
 * ほかの声で読んでいるときは、エンジンが止まって OS の声に切り替わると、速さが少し変わることがある（そのときは VOICE_REPLY_OS_SPEED で合わせる）。
 * 倍率を読むところは Mac と Windows で共通なので、ここにまとめる。
 * 倍率から各声の設定（say -r、Rate）への変換は、声ごとの段の都合で決まるので、それぞれの声のファイルの表で行う
 * （voices/mac-say.js、voices/windows-sapi.js）。表は 0.5〜2.0 の 0.1 刻みの倍率で引く。
 */
'use strict';

const DEFAULT_OS_SPEED = 1.4;
const OS_SPEED_MIN = 0.5;
const OS_SPEED_MAX = 2.0;

/**
 * 0.1 刻みに四捨五入する（1.25 は 1.3）。
 * 10 倍した値をそのまま Math.round() すると、2 進数で表せない小数で丸めを誤る（1.15 は 1.1499… なので 11.499… になり、1.1 になる）。
 * そこで、10 倍した値を有効数字 12 桁にそろえて、表せないことによる端数を消してから丸める。
 * 結果は「整数 ÷ 10」なので、表のキー（0.5、1.3 などの数）とそのまま一致する。
 */
function roundToTenth(speed) {
  return Math.round(Number((speed * 10).toPrecision(12))) / 10;
}

/**
 * 倍率。OS_SPEED_MIN〜OS_SPEED_MAX の数なら 0.1 刻みに丸めて返し、そうでなければ初期値を使う
 * （設定がないときは NaN になり、初期値を使う）。範囲は丸める前の値で確かめる（0.46 は範囲外なので、0.5 ではなく初期値）
 */
function parseOsSpeed(value) {
  const speed = Number.parseFloat(value);
  return Number.isFinite(speed) && speed >= OS_SPEED_MIN && speed <= OS_SPEED_MAX ? roundToTenth(speed) : DEFAULT_OS_SPEED;
}

module.exports = { parseOsSpeed };
