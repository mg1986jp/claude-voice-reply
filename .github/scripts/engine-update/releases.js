/**
 * エンジンのリリースの一覧から、取り込む候補の版を選ぶ（issue #51 の「決めたこと」の 3 と 4）
 *
 * - 下書きとプレリリースを除き、タグが 数字.数字.数字 のものの中で、版の数字が一番大きいものを選ぶ。
 *   /releases/latest には頼らない（並べ方が出した日ではなく、古い系列の直しの版が latest になりうるため）。
 *   一覧の並びにも頼らない（AivisSpeech Engine の一覧の先頭は、プレリリースの 1.4.0-dev だった）
 * - 出てから待つ日数（初期値 7 日）たった版だけを取り込む。すぐに直しの版が出ることが多いため（1.3.0 は 5 日後に 1.3.1 が出た）。
 *   一番大きい版がまだなら、その週は何もしない（それより古い版に戻って選ばない）
 */
'use strict';

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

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

/** 出てから waitDays 日たっているか。readyAt は取り込める時刻（ミリ秒） */
function ageOf(release, now, waitDays) {
  const publishedAt = Date.parse(release.published_at);
  const readyAt = publishedAt + waitDays * DAY_MS;
  return { publishedAt, readyAt, ready: now >= readyAt, days: Math.floor((now - publishedAt) / DAY_MS) };
}

module.exports = { parseVersion, compareVersions, isStable, pickLatest, oddTags, ageOf, DAY_MS };
