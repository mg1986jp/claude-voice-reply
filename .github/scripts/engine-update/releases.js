/**
 * エンジンのリリースの一覧から、取り込む候補の版を選ぶ（issue #51 の「決めたこと」の 3 と 4）
 *
 * - 下書きとプレリリースを除き、タグが 数字.数字.数字 のものの中で、版の数字が一番大きいものを選ぶ。
 *   /releases/latest には頼らない（並べ方が出した日ではなく、古い系列の直しの版が latest になりうるため）。
 *   一覧の並びにも頼らない（AivisSpeech Engine の一覧の先頭は、プレリリースの 1.4.0-dev だった）
 * - 出てからの日数は待たない。表の版より新しければ、次の実行ですぐ取り込む（決めたこと 3。2026-12-07 に書き換えた）。
 *   待つ日数は裏付けのない目安で、それより短い間隔で版が出続けると、ずっと取り込めなくなるため。壊れた版は、PR で動く
 *   本物のエンジンの確かめ（real-engine）で止まる
 *
 * 版の読み方と比べ方（parseVersion()、compareVersions()）は、プラグインの入れ替え（scripts/engines/replacer.js）と同じもの
 * （scripts/engines/versions.js）を使う。表に書く版と、PC で入れ替えるかを決めるときの版の読み方を、1 つにしておくため
 */
'use strict';

const { parseVersion, compareVersions } = require('../../../scripts/engines/versions');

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
