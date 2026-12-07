/**
 * エンジンの版（数字.数字.数字）の読み方と比べ方
 *
 * 使うところ:
 *   - engines/replacer.js：表の版が、入っている版より新しいときだけ入れ替える（issue #58）
 *   - .github/scripts/engine-update/releases.js：公式のリリースから、取り込む候補の版を選ぶ（issue #51）
 *
 * 読むのは 数字.数字.数字 の形だけ（表 catalog.js の版も、engine-update が選んで表に書く版も、この形）。
 * 頭に v が付いたもの、プレリリース（1.4.0-dev など）、数字が 3 つでないもの、文字でないものは読まない（null）。
 */
'use strict';

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

/** 版を数の並びにする。数字.数字.数字 の文字でなければ null */
function parseVersion(version) {
  const match = typeof version === 'string' ? VERSION_PATTERN.exec(version) : null;
  return match ? match.slice(1).map(Number) : null;
}

/** 版を比べる（a が新しければ正、同じなら 0、古ければ負）。どちらも 数字.数字.数字 であること（でなければ例外を投げる） */
function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (!x || !y) throw new Error(`版（${a}、${b}）が 数字.数字.数字 の形でない`);
  return x.map((part, i) => part - y[i]).find((diff) => diff !== 0) ?? 0;
}

/** version が than より新しいか。どちらかが 数字.数字.数字 でなく、比べられないときは false（新しいとは言えない） */
function isNewerVersion(version, than) {
  return parseVersion(version) !== null && parseVersion(than) !== null && compareVersions(version, than) > 0;
}

module.exports = { parseVersion, compareVersions, isNewerVersion };
