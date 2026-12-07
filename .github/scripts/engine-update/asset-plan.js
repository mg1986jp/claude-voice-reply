/**
 * 新しい版の配布物を、表（scripts/engines/catalog.js）の今の版の形と照らし、表の新しい値（配布物の名前・大きさ・sha256）を作る
 * （issue #51 の「決めたこと」の 5 と 6、「やること」の知らせる場合）
 *
 * 表の OS と CPU ごとに、次のように照らす。配布物は落とさない（sha256 は GitHub の API が配布物ごとに返す digest を使う。
 * 落として計算した値との照らし合わせは、PR で動く本物のエンジンの確かめ（.github/scripts/real-engine/check.js）が行う）。
 *   1. 表の 1 つ目のファイルの名前（例：AivisSpeech-Engine-macOS-arm64-1.3.0.7z.001）から、番号（.001）を外し、版を新しい版に替えた名前に
 *      .txt を付けた配布物（例：AivisSpeech-Engine-macOS-arm64-1.3.1.7z.txt）を探す。リリースの .7z.txt は、分けたファイルの名前を
 *      1 行に 1 つずつ並べたもの。ないときは「配布物の名前の形が変わった」
 *   2. .7z.txt に並ぶ名前が、（1 の名前の .txt の前まで）.001 から続く番号になっているか。なっていないときは「配布物の名前の形が変わった」。
 *      並ぶ数だけが今の版と違うときは、知らせずに PR を作る（分けたファイルをつなぐ作りはもうあり、本物のエンジンの確かめで分かるため）
 *   3. 並んだ配布物がリリースにあるか（ないときは「配布物の名前の形が変わった」）、digest が sha256 か（でないときは「sha256 が取れない」）
 *   4. 配布物の大きさの合計が、今の版より SIZE_INCREASE_LIMIT を超えて増えていないか（超えたときは「大きさが大きく増えた」。
 *      表の freeSpace の余裕を超えるおそれがあるため）
 */
'use strict';

const { formatGb } = require('../../../scripts/engines/installer');

const GB = 1000 ** 3;
/** 配布物の大きさの合計が、今の版よりこの割合を超えて増えたら知らせる */
const SIZE_INCREASE_LIMIT = 0.25;
/** 分けたファイルの名前の最後（.001 など） */
const SPLIT_NUMBER = /^(.+)\.(\d{3})$/;
/** GitHub の API が返す digest の形 */
const SHA256_DIGEST = /^sha256:([0-9a-f]{64})$/;

/** 知らせる理由の種類（PR を作らない理由） */
const PROBLEM = { name: 'name', sha256: 'sha256', size: 'size', license: 'license' };

/** 分けた番号の n 番目（1 から）の名前 */
const splitName = (base, n) => `${base}.${String(n).padStart(3, '0')}`;
const total = (files) => files.reduce((sum, file) => sum + file.size, 0);

/**
 * 1 つの OS と CPU の配布物を照らす。返り値は { files, problems }（files は表の新しい値。problems があるときは null）
 */
async function planPlatform({ engine, platform, asset, release, byName, downloadText }) {
  const problem = (kind, detail) => ({ files: null, problems: [{ kind, platform, detail }] });
  const oldBase = SPLIT_NUMBER.exec(asset.files[0].name)?.[1];
  if (!oldBase || oldBase.split(engine.version).length !== 2) {
    return problem(PROBLEM.name, `表の配布物の名前（${asset.files[0].name}）から、新しい版の名前を作れない（番号か版が 1 つだけ入っていない）`);
  }
  const base = oldBase.replace(engine.version, release.tag_name);
  const listName = `${base}.txt`;
  const listAsset = byName.get(listName);
  if (!listAsset) return problem(PROBLEM.name, `${listName} がリリースにない`);

  const names = (await downloadText(listAsset.browser_download_url))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (names.length === 0 || names.some((name, i) => name !== splitName(base, i + 1))) {
    return problem(PROBLEM.name, `${listName} に並ぶ名前（${names.join('、') || 'なし'}）が、${splitName(base, 1)} から続く番号の形でない`);
  }

  const problems = [];
  const files = [];
  for (const name of names) {
    const file = byName.get(name);
    if (!file) {
      problems.push({ kind: PROBLEM.name, platform, detail: `${listName} に並ぶ ${name} がリリースにない` });
      continue;
    }
    const sha256 = SHA256_DIGEST.exec(file.digest ?? '')?.[1];
    if (!sha256) {
      problems.push({ kind: PROBLEM.sha256, platform, detail: `${name} の digest が sha256 でない（${file.digest ?? 'なし'}）` });
      continue;
    }
    files.push({ name, size: file.size, sha256 });
  }
  if (problems.length > 0) return { files: null, problems };

  const [before, after] = [total(asset.files), total(files)];
  if (after > before * (1 + SIZE_INCREASE_LIMIT)) {
    const percent = Math.round((after / before - 1) * 100);
    return problem(PROBLEM.size, `配布物の大きさの合計が ${formatGb(before)} から ${formatGb(after)} に増えた（+${percent}%。目安は ${SIZE_INCREASE_LIMIT * 100}% まで）`);
  }
  return { files, problems: [] };
}

/**
 * 表のすべての OS と CPU の配布物を照らす。
 * 返り値は { files, problems, splits }。files は OS と CPU ごとの表の新しい値、splits は分ける数が変わった OS と CPU（{ platform, from, to }）
 */
async function planAssets({ engine, release, downloadText }) {
  const byName = new Map(release.assets.map((asset) => [asset.name, asset]));
  const files = {};
  const problems = [];
  const splits = [];
  for (const [platform, asset] of Object.entries(engine.assets)) {
    const result = await planPlatform({ engine, platform, asset, release, byName, downloadText });
    problems.push(...result.problems);
    if (!result.files) continue;
    files[platform] = result.files;
    if (result.files.length !== asset.files.length) splits.push({ platform, from: asset.files.length, to: result.files.length });
  }
  return { files, problems, splits };
}

/**
 * 説明に出す配布物の大きさ（表の sizes.download）の新しい文。OS と CPU ごとの配布物の大きさの合計のうち、一番大きいものを、
 * 今の文と同じ小数の桁で書く（例：「約 0.22 GB」は小数 2 桁、「約 1.9 GB」は小数 1 桁）。sizes.extracted と同じく、一番大きいものに合わせる
 */
function downloadSizeText(current, files) {
  const match = /(\d+(?:\.(\d+))?) GB/.exec(current);
  if (!match) throw new Error(`表の sizes.download（${current}）が「（数） GB」の形でない`);
  const largest = Math.max(...Object.values(files).map(total));
  return current.replace(match[1], (largest / GB).toFixed(match[2]?.length ?? 0));
}

module.exports = { planAssets, downloadSizeText, PROBLEM, SIZE_INCREASE_LIMIT, total };
