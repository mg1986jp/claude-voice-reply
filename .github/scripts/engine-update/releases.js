/**
 * エンジンのリリースの一覧から、取り込む候補の版を選ぶ（issue #51 の「決めたこと」の 3 と 4）
 *
 * - 下書きとプレリリースを除き、タグが 数字.数字.数字 のものの中で、版の数字が一番大きいものを選ぶ。
 *   /releases/latest には頼らない（並べ方が出した日ではなく、古い系列の直しの版が latest になりうるため）。
 *   一覧の並びにも頼らない（AivisSpeech Engine の一覧の先頭は、プレリリースの 1.4.0-dev だった）
 * - 出てからの日数は待たない。表の版より新しければ、次の実行ですぐ取り込む（決めたこと 3。2026-12-07 に書き換えた）。
 *   待つ日数は裏付けのない目安で、それより短い間隔で版が出続けると、ずっと取り込めなくなるため。壊れた版は、PR で動く
 *   本物のエンジンの確かめ（real-engine）で止まる
 */
'use strict';

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

/** 版を数の並びにする。数字.数字.数字 でなければ null */
function parseVersion(version) {
  const match = VERSION_PATTERN.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

/** 版を比べる（a が新しければ正、同じなら 0、古ければ負）。どちらも 数字.数字.数字 であること */
function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (!x || !y) throw new Error(`版（${a}、${b}）が 数字.数字.数字 の形でない`);
  return x.map((part, i) => part - y[i]).find((diff) => diff !== 0) ?? 0;
}

/** 取り込む候補にできるリリース（下書きでも、プレリリースでもなく、タグが 数字.数字.数字） */
function isStable(release) {
  return !release.draft && !release.prerelease && parseVersion(release.tag_name) !== null;
}

/** 候補の中で、版の数字が一番大きいリリース。ないときは null */
function pickLatest(releases) {
  return releases.filter(isStable).reduce((best, release) => (best && compareVersions(best.tag_name, release.tag_name) >= 0 ? best : release), null);
}

/**
 * 下書きでもプレリリースでもないのに、タグが 数字.数字.数字 でないリリースのタグ（タグの付け方が変わったことに気づくため）。
 * 候補にしたリリースより後に出たものだけ
 */
function oddTags(releases, latest) {
  const since = latest ? Date.parse(latest.published_at) : 0;
  return releases
    .filter((release) => !release.draft && !release.prerelease && parseVersion(release.tag_name) === null)
    .filter((release) => Date.parse(release.published_at) > since)
    .map((release) => release.tag_name);
}

module.exports = { parseVersion, compareVersions, isStable, pickLatest, oddTags };
