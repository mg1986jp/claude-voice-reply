/**
 * エンジンの新しい版を見つけて PR か知らせを作る仕組み（.github/scripts/engine-update/。issue #51）のテスト
 *
 * 本物の GitHub にはつながない。API は偽の GitHub の API（fixtures/fake-github-api.js）、.7z.txt は偽の GitHub（fixtures/fake-github.js）が返す。
 * 新しい版は、エンジンの表（scripts/engines/catalog.js）の版から作る（テストに版を書くと、表の版を上げたときに落ちるため。issue #54）。
 * プラグインの版も、本物の .claude-plugin/plugin.json の版から作る（issue #52 で、自動の PR がプラグインの版を上げるようになった）。
 * .github/scripts/ は、カバレッジ（npm run test:coverage）では測らない（わけは test/measured-files.test.js）。
 */
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test, describe } = require('node:test');

const { findEngine, ENGINES } = require('../scripts/engines/catalog');
const { startFakeGitHub } = require('./fixtures/fake-github');
const { startFakeGitHubApi } = require('./fixtures/fake-github-api');
const { makeWorkDir, lookup, newerVersion, unparsableVersion } = require('./helpers');

const SCRIPTS = path.join(__dirname, '..', '.github', 'scripts', 'engine-update');
const { applyPlan } = require(path.join(SCRIPTS, 'apply'));
const { planAssets, downloadSizeText, PROBLEM } = require(path.join(SCRIPTS, 'asset-plan'));
const { main, diffOf } = require(path.join(SCRIPTS, 'check-updates'));
const { decideEngine, decideAll } = require(path.join(SCRIPTS, 'decide'));
const { createGitHub } = require(path.join(SCRIPTS, 'github'));
const { scanNotes } = require(path.join(SCRIPTS, 'notes'));
const { pickLatest, compareVersions, oddTags } = require(path.join(SCRIPTS, 'releases'));
const { rewriteCatalog, rewriteReadme, staleSizeLines, bumpPluginVersion, loadCatalog, verifyCatalog, replaceOnce } = require(path.join(SCRIPTS, 'rewrite'));
const text = require(path.join(SCRIPTS, 'text'));

const REPO = 'mg1986jp/claude-voice-reply';
const ROOT = path.join(__dirname, '..');
const CATALOG_SOURCE = fs.readFileSync(path.join(ROOT, 'scripts', 'engines', 'catalog.js'), 'utf8');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const PLUGIN_JSON = fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8');
/** 今のプラグインの版と、自動の PR が上げる版（3 つ目の数を 1 つ上げた版） */
const PLUGIN_VERSION = JSON.parse(PLUGIN_JSON).version;
const NEXT_PLUGIN_VERSION = newerVersion(PLUGIN_VERSION);
/** リリースの出た日時を作るもとの時刻と、1 日の長さ（engine-update は出てからの日数を見ないが、リリースの並びを作るのに使う） */
const NOW = Date.parse('2026-12-14T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const WORKFLOW_TOKEN = 'workflow-token';
const APP_TOKEN = 'app-token';
const BASE_SHA = 'base-sha';
const AIVIS = findEngine('aivisspeech');
const VOICEVOX = findEngine('voicevox');

const fakeSha256 = (seed) => crypto.createHash('sha256').update(seed).digest('hex');
const sum = (files) => files.reduce((total, file) => total + file.size, 0);
const count = (haystack, needle) => haystack.split(needle).length - 1;

/**
 * エンジンの表の配布物の形のまま、version の正式なリリース（API が返す形）と、偽の GitHub が返す .7z.txt の中身を作る。
 *   daysAgo     出てからの日数（NOW から数える）
 *   sizeFactor  配布物の大きさの合計を、表の版の何倍にするか
 *   splits      OS と CPU ごとの、分けるファイルの数（書かなければ表と同じ数）
 *   lists       OS と CPU ごとの、.7z.txt の中身（書かなければ、分けたファイルの名前を並べたもの）
 *   omit        リリースから除く配布物の名前
 *   digests     配布物の名前ごとの digest（書かなければ sha256 の形）
 *   body        リリースノート
 */
function buildRelease(engine, version, downloadUrl, { daysAgo = 10, sizeFactor = 1.01, splits = {}, lists = {}, omit = [], digests = {}, body = '* 不具合を修正' } = {}) {
  const assets = [];
  const files = {};
  for (const [platform, asset] of Object.entries(engine.assets)) {
    const base = asset.files[0].name.replace(/\.\d{3}$/, '').replace(engine.version, version);
    const names = Array.from({ length: lookup(splits, platform, asset.files.length) }, (_, i) => `${base}.${String(i + 1).padStart(3, '0')}`);
    const size = Math.floor((sum(asset.files) * sizeFactor) / names.length);
    for (const name of names) assets.push({ name, size, digest: lookup(digests, name, `sha256:${fakeSha256(name)}`) });
    const listPath = `/${engine.repository}/releases/download/${version}/${base}.txt`;
    assets.push({ name: `${base}.txt`, size: 44, digest: `sha256:${fakeSha256(listPath)}`, browser_download_url: `${downloadUrl}${listPath}` });
    files[listPath] = Buffer.from(lookup(lists, platform, `${names.join('\n')}\n`));
  }
  const release = {
    tag_name: version,
    draft: false,
    prerelease: false,
    published_at: new Date(NOW - daysAgo * DAY_MS).toISOString(),
    html_url: `https://github.com/${engine.repository}/releases/tag/${version}`,
    body,
    assets: assets.filter((asset) => !omit.includes(asset.name)),
  };
  return { release, files };
}

/** buildRelease() の .7z.txt を、偽の GitHub を立てずに返す（planAssets() に渡す） */
const textFrom = (files) => async (url) => files[new URL(url).pathname].toString();

/** 表の版のままのリリース（表の版が最新） */
const currentRelease = (engine, downloadUrl) => buildRelease(engine, engine.version, downloadUrl, { daysAgo: 30, sizeFactor: 1 });

/**
 * 偽の GitHub（.7z.txt）と偽の GitHub の API を立てる。
 * releasesFor はエンジンの名前ごとに、(engine, downloadUrl) からリリースの並びを作る関数（書かなければ、表の版のリリースだけ）
 */
async function startGitHub(t, { releasesFor = {}, ...apiState } = {}) {
  const files = {};
  const downloads = await startFakeGitHub(t, { files });
  const releases = {};
  for (const engine of ENGINES) {
    const built = lookup(releasesFor, engine.name, (e, url) => [currentRelease(e, url)])(engine, downloads.url);
    releases[engine.repository] = built.map((item) => item.release);
    for (const item of built) Object.assign(files, item.files);
  }
  const api = await startFakeGitHubApi(t, { releases, ...apiState });
  const github = createGitHub({ token: WORKFLOW_TOKEN, apiUrl: api.url });
  const app = createGitHub({ token: APP_TOKEN, apiUrl: api.url });
  return { api, github, app };
}

/** 1 つのエンジンについて決める（表、README、plugin.json は本物のもの） */
const decide = (engine, github) => decideEngine({ engine, catalogSource: CATALOG_SOURCE, readme: README, pluginJson: PLUGIN_JSON, github, repo: REPO });
/** すべてのエンジンについて決める（表、README は本物のもの。plugin.json は書かなければ本物のもの） */
const decideBoth = (github, pluginJson = PLUGIN_JSON) => decideAll({ engines: ENGINES, catalogSource: CATALOG_SOURCE, readme: README, pluginJson, github, repo: REPO });
/** 表の版より新しい版（PR を作ると決まる）のリリースの並び */
const freshReleases = (engine, url) => [buildRelease(engine, newerVersion(engine.version), url), currentRelease(engine, url)];

const writes = (api) => api.requests.filter((request) => request.method !== 'GET');

/** 自動の PR（偽の GitHub の API に入れる形） */
const autoPull = (number, engine, version, { state = 'open', repo = REPO } = {}) => ({
  number,
  state,
  title: `${engine.displayName} ${version}`,
  body: '',
  head: { ref: text.branchFor(engine.name, version), repo: { full_name: repo } },
  labels: [{ name: text.LABEL }],
});

describe('版の選び方（releases.js）', () => {
  const release = (tag_name, published_at, extra = {}) => ({ tag_name, published_at, draft: false, prerelease: false, ...extra });

  test('下書き・プレリリース・数字.数字.数字 でないタグを除き、版の数字が一番大きいものを選ぶ（一覧の並びと出した日の順に頼らない）', () => {
    const list = [
      release('1.4.0-dev', '2026-11-28T00:00:00Z', { prerelease: true }),
      release('0.9.5', '2026-12-01T00:00:00Z'), // 古い系列の直しの版が、一番あとに出た
      release('0.10.0', '2026-11-01T00:00:00Z'),
      release('9.9.9', '2026-12-02T00:00:00Z', { draft: true }),
      release('v2.0.0', '2026-12-03T00:00:00Z'),
      release('0.9.10', '2026-10-01T00:00:00Z'),
    ];
    assert.equal(pickLatest(list).tag_name, '0.10.0');
    assert.equal(pickLatest(list.slice().reverse()).tag_name, '0.10.0');
  });

  test('候補にできる版がなければ null', () => {
    assert.equal(pickLatest([release('1.0.0-preview.1', '2026-01-01T00:00:00Z', { prerelease: true }), release('v1.0.0', '2026-01-02T00:00:00Z')]), null);
    assert.equal(pickLatest([]), null);
  });

  test('版は数字ごとに比べ、数字.数字.数字 でない版は比べずに失敗にする', () => {
    const cases = [
      ['0.10.0', '0.9.10', 1],
      ['1.3.1', '1.3.1', 0],
      ['1.2.3', '1.10.0', -1],
      ['2.0.0', '1.999.999', 1],
    ];
    for (const [a, b, sign] of cases) assert.equal(Math.sign(compareVersions(a, b)), sign, `${a} と ${b}`);
    assert.throws(() => compareVersions('1.3.1', 'v1.3.2'), /数字\.数字\.数字/);
  });

  test('候補より後に出た、タグが 数字.数字.数字 でない正式なリリースを拾う（タグの付け方が変わったことに気づくため）', () => {
    const latest = release('1.3.1', '2026-12-04T00:00:00Z');
    const list = [latest, release('v1.4.0', '2026-12-10T00:00:00Z'), release('old-tag', '2026-01-01T00:00:00Z'), release('1.5.0-dev', '2026-12-11T00:00:00Z', { prerelease: true })];
    assert.deepEqual(oddTags(list, latest), ['v1.4.0']);
    assert.deepEqual(oddTags([release('v1.0.0', '2026-01-01T00:00:00Z')], null), ['v1.0.0']);
  });
});

describe('リリースノートの照らし方（notes.js）', () => {
  test('ライセンスやクレジットに関わる言葉は、「by @」が付く PR の一覧の行を外して当てる', () => {
    const hits = ['* ライセンスの表記を変更', '* LICENSE を更新', '- 利用規約を改定', '* クレジットの書き方を変更', '* Credits を追加', '* 著作権の表記', '* Copyright を更新', '* ACML 1.1 に変更', '* 商用の利用について'];
    const misses = ['* chore: `pip-licenses-cli`から`pip-licenses`に戻す by @someone in https://github.com/x/y/pull/1', '* 不具合を修正', ''];
    const notes = scanNotes([...hits, ...misses].join('\r\n'));
    assert.deepEqual(notes.licenseLines, hits);
    assert.deepEqual(scanNotes(null), { licenseLines: [], voiceLines: [] });
  });

  test('声が増えた行（キャラクター「…」を追加、「…」の「…」スタイルを追加）を拾う', () => {
    const hits = ['* キャラクター「あんこもん」を追加', '- キャラクター「猫使アル」「猫使ビィ」のスタイルを追加・更新', '* 「ずんだもん」の「ささやき」スタイルを追加'];
    const misses = ['* キャラクターの並びを修正', '* feat: キャラクター「テスト」を追加 by @someone', '* 「ずんだもん」の読みを修正'];
    assert.deepEqual(scanNotes([...hits, ...misses].join('\n')).voiceLines, hits);
  });
});

describe('配布物の照らし方（asset-plan.js）', () => {
  const plan = (engine, built) => planAssets({ engine, release: built.release, downloadText: textFrom(built.files) });
  const assetOf = (built, name) => built.release.assets.find((asset) => asset.name === name);

  test('名前の形が今の版と同じなら、表の新しい値（名前・大きさ・sha256）を作る（どちらのエンジンも）', async () => {
    for (const engine of ENGINES) {
      const version = newerVersion(engine.version);
      const built = buildRelease(engine, version, 'https://github.com');
      const result = await plan(engine, built);
      assert.deepEqual(result.problems, [], engine.name);
      assert.deepEqual(result.splits, [], engine.name);
      for (const [platform, asset] of Object.entries(engine.assets)) {
        const expected = asset.files.map((file) => {
          const name = file.name.replace(engine.version, version);
          return { name, size: assetOf(built, name).size, sha256: fakeSha256(name) };
        });
        assert.deepEqual(result.files[platform], expected, `${engine.name} ${platform}`);
      }
    }
  });

  test('分ける数だけが変わったときは、知らせずに、分けたファイルを番号の順に並べる', async () => {
    const [platform] = Object.keys(VOICEVOX.assets);
    // 分ける数は、今の表の数より 1 つ多くする（表で分ける数が変わっても、「変わった」ことを確かめられるように）
    const from = VOICEVOX.assets[platform].files.length;
    const to = from + 1;
    const built = buildRelease(VOICEVOX, newerVersion(VOICEVOX.version), 'https://github.com', { splits: { [platform]: to } });
    const result = await plan(VOICEVOX, built);
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.splits, [{ platform, from, to }]);
    assert.deepEqual(result.files[platform].map((file) => file.name.slice(-4)), Array.from({ length: to }, (_, i) => `.${String(i + 1).padStart(3, '0')}`));
  });

  test('知らせる理由：.7z.txt がない、並ぶ名前の形が違う、並んだ配布物がない（名前の形）、digest が sha256 でない（sha256）', async () => {
    const version = newerVersion(AIVIS.version);
    const [first, second, third] = Object.keys(AIVIS.assets);
    const baseOf = (platform) => AIVIS.assets[platform].files[0].name.replace(/\.\d{3}$/, '').replace(AIVIS.version, version);
    const cases = [
      { label: '.7z.txt がない', options: { omit: [`${baseOf(first)}.txt`] }, platform: first, kind: PROBLEM.name, detail: /\.txt がリリースにない/ },
      { label: '番号が 002 から始まる', options: { lists: { [second]: `${baseOf(second)}.002\n` } }, platform: second, kind: PROBLEM.name, detail: /続く番号の形でない/ },
      { label: '名前が違う', options: { lists: { [second]: 'AivisSpeech-Engine-new-name.7z.001\n' } }, platform: second, kind: PROBLEM.name, detail: /続く番号の形でない/ },
      { label: '.7z.txt が空', options: { lists: { [second]: '\n' } }, platform: second, kind: PROBLEM.name, detail: /（なし）/ },
      { label: '並んだ配布物がない', options: { omit: [`${baseOf(third)}.001`] }, platform: third, kind: PROBLEM.name, detail: /\.001 がリリースにない/ },
      { label: 'digest がない', options: { digests: { [`${baseOf(third)}.001`]: null } }, platform: third, kind: PROBLEM.sha256, detail: /sha256 でない（なし）/ },
      { label: 'digest が sha256 でない', options: { digests: { [`${baseOf(third)}.001`]: 'md5:abc' } }, platform: third, kind: PROBLEM.sha256, detail: /sha256 でない（md5:abc）/ },
    ];
    for (const { label, options, platform, kind, detail } of cases) {
      const result = await plan(AIVIS, buildRelease(AIVIS, version, 'https://github.com', options));
      assert.equal(result.problems.length, 1, label);
      assert.equal(result.problems[0].kind, kind, label);
      assert.equal(result.problems[0].platform, platform, label);
      assert.match(result.problems[0].detail, detail, label);
      assert.equal(result.files[platform], undefined, label);
      assert.equal(Object.keys(result.files).length, Object.keys(AIVIS.assets).length - 1, label);
    }
  });

  test('配布物の大きさの合計が、今の版よりちょうど 25% 増えたなら通し、それを超えたら知らせる', async () => {
    const version = newerVersion(AIVIS.version);
    const [platform] = Object.keys(AIVIS.assets);
    const name = AIVIS.assets[platform].files[0].name.replace(AIVIS.version, version);
    const limit = Math.floor(sum(AIVIS.assets[platform].files) * 1.25);
    const kinds = {};
    for (const size of [limit, limit + 1]) {
      const built = buildRelease(AIVIS, version, 'https://github.com');
      // 同じ OS と CPU の残りの部品の大きさを差し引いて、合計をちょうど size にする（表で部品が 2 つ以上に分かれていても、同じ境目を確かめる）
      const others = AIVIS.assets[platform].files.slice(1).map((file) => assetOf(built, file.name.replace(AIVIS.version, version)));
      assetOf(built, name).size = size - sum(others);
      kinds[size] = (await plan(AIVIS, built)).problems.map((problem) => problem.kind);
    }
    assert.deepEqual(kinds, { [limit]: [], [limit + 1]: [PROBLEM.size] });
  });

  test('表の配布物の名前に、番号か版が 1 つだけ入っていなければ、新しい名前を作らずに知らせる', async () => {
    const version = newerVersion(AIVIS.version);
    const built = buildRelease(AIVIS, version, 'https://github.com');
    const [platform] = Object.keys(AIVIS.assets);
    for (const name of ['engine.7z', `engine-${AIVIS.version}-${AIVIS.version}.7z.001`]) {
      const engine = structuredClone(AIVIS);
      engine.assets[platform].files[0].name = name;
      const result = await plan(engine, built);
      assert.equal(result.problems[0].kind, PROBLEM.name, name);
      assert.match(result.problems[0].detail, /新しい版の名前を作れない/, name);
    }
  });

  test('説明の大きさ（sizes.download）は、一番大きい OS と CPU の合計を、今の文と同じ小数の桁で書く', () => {
    const files = { a: [{ size: 222268450 }], b: [{ size: 232904630 }] };
    assert.equal(downloadSizeText('約 0.22 GB', files), '約 0.23 GB');
    assert.equal(downloadSizeText('約 1.9 GB', { a: [{ size: 1_992_294_400 }, { size: 50_000_000 }] }), '約 2.0 GB');
    assert.equal(downloadSizeText('約 3 GB', { a: [{ size: 3_400_000_000 }] }), '約 3 GB');
    assert.throws(() => downloadSizeText('とても大きい', files), /「（数） GB」の形でない/);
  });
});

describe('表と README の書き換え（rewrite.js）', () => {
  /** engine の表の版を version に上げる値（配布物は、表と同じ数か、files で決めた数） */
  function updateFor(engine, version, files = {}) {
    const all = Object.fromEntries(
      Object.entries(engine.assets).map(([platform, asset]) => [
        platform,
        lookup(files, platform, asset.files).map((file, i) => ({ name: `${engine.name}-${version}.7z.${String(i + 1).padStart(3, '0')}`, size: file.size + 1, sha256: fakeSha256(`${platform}${i}`) })),
      ]),
    );
    return { version, files: all, download: '約 9.99 GB' };
  }
  const changedLines = (before, after) => {
    const [a, b] = [before.split('\n'), after.split('\n')];
    return a.filter((line, i) => line !== b[i]).length;
  };

  test('catalog.js は、そのエンジンの版・配布物・sizes.download だけを書き換える（ほかのエンジンとほかの項目は変えない）', () => {
    const before = loadCatalog(CATALOG_SOURCE);
    for (const engine of ENGINES) {
      const update = updateFor(engine, newerVersion(engine.version));
      const rewritten = rewriteCatalog(CATALOG_SOURCE, engine.name, update);
      const after = loadCatalog(rewritten);
      const changed = after.ENGINES.find((e) => e.name === engine.name);
      assert.equal(changed.version, update.version, engine.name);
      assert.equal(changed.sizes.download, update.download, engine.name);
      for (const platform of Object.keys(engine.assets)) assert.deepEqual(changed.assets[platform].files, update.files[platform], `${engine.name} ${platform}`);
      assert.deepEqual(after.ENGINES.filter((e) => e.name !== engine.name), before.ENGINES.filter((e) => e.name !== engine.name), engine.name);
      // 書き換わる行は、版の 1 行、配布物ごとの 3 行（名前・大きさ・sha256）、sizes.download の 1 行だけ
      const fileCount = Object.values(engine.assets).reduce((total, asset) => total + asset.files.length, 0);
      assert.equal(changedLines(CATALOG_SOURCE, rewritten), 1 + fileCount * 3 + 1, engine.name);
    }
  });

  test('分ける数が変わっても、配布物の並びを表と同じ書き方で書き換える', () => {
    const [platform] = Object.keys(VOICEVOX.assets);
    const two = [{ size: 1 }, { size: 2 }];
    const update = updateFor(VOICEVOX, newerVersion(VOICEVOX.version), { [platform]: two });
    const after = loadCatalog(rewriteCatalog(CATALOG_SOURCE, VOICEVOX.name, update));
    assert.deepEqual(after.ENGINES.find((e) => e.name === VOICEVOX.name).assets[platform].files, update.files[platform]);
  });

  test('表の形が変わって、置き換える場所が見つからないときは、書き換えずに失敗にする', () => {
    const update = updateFor(AIVIS, newerVersion(AIVIS.version));
    const [platform] = Object.keys(AIVIS.assets);
    const root = AIVIS.assets[platform].root;
    const cases = [
      { source: CATALOG_SOURCE, name: 'no-such-engine', message: /no-such-engine の始まりが 1 か所だけない/ },
      { source: CATALOG_SOURCE.replace(`root: '${root}',`, `root: '${root}', // 注`), name: AIVIS.name, message: new RegExp(`${platform} の files が、今の書き方で見つからない`) },
      { source: CATALOG_SOURCE.replace(`version: '${AIVIS.version}',`, `version: '${AIVIS.version}',\n    // version: '${AIVIS.version}',`), name: AIVIS.name, message: /の版（version: .*）が 2 か所ある/ },
    ];
    for (const { source, name, message } of cases) assert.throws(() => rewriteCatalog(source, name, update), message);
  });

  test('改行が CRLF の表（Windows の git が取り出したもの）でも書き換え、改行は CRLF のまま返す', () => {
    const lf = CATALOG_SOURCE.replaceAll('\r\n', '\n');
    const update = updateFor(AIVIS, newerVersion(AIVIS.version));
    const fromLf = rewriteCatalog(lf, AIVIS.name, update);
    assert.ok(!fromLf.includes('\r'));
    assert.equal(rewriteCatalog(lf.replaceAll('\n', '\r\n'), AIVIS.name, update), fromLf.replaceAll('\n', '\r\n'));
  });

  test('書き換えたあとで読み込んだ表が、書き換えたかった値と合わなければ失敗にする', () => {
    const before = loadCatalog(CATALOG_SOURCE);
    const update = updateFor(AIVIS, newerVersion(AIVIS.version));
    const after = loadCatalog(rewriteCatalog(CATALOG_SOURCE, AIVIS.name, update));
    verifyCatalog(before, after, AIVIS.name, update);
    assert.throws(() => verifyCatalog(before, after, AIVIS.name, { ...update, download: '約 0 GB' }), /ENGINES が、書き換えたかった値と合わない/);
    assert.throws(() => verifyCatalog(before, { ...after, GITHUB_URL: 'https://example.com' }, AIVIS.name, update), /GITHUB_URL が/);
  });

  test('README は、版の表の行と、手で起動するコマンドの例（Mac と Windows）の版だけを書き換え、記録の行は残す', () => {
    for (const engine of ENGINES) {
      const version = newerVersion(engine.version);
      const rewritten = rewriteReadme(README, engine, version);
      assert.equal(changedLines(README, rewritten), 3, engine.name);
      assert.equal(count(rewritten, engine.version), count(README, engine.version) - 3, engine.name);
      assert.ok(rewritten.includes(`| \`${engine.name}\` | ${version} |`), engine.name);
      assert.ok(rewritten.includes(`/engines/${engine.name}/${version}/run'`), engine.name);
      assert.ok(rewritten.includes(`\\engines\\${engine.name}\\${version}\\run.exe'`), engine.name);
    }
    assert.throws(() => rewriteReadme('# README\n', AIVIS, newerVersion(AIVIS.version)), /README の版の表の行（AivisSpeech Engine）（.*）が 0 か所ある/);
  });

  test('README で、前の sizes.download の大きさが出てくる行の番号を拾う（大きさが変わらなければ拾わない）', () => {
    const readme = ['# 見出し', '配布物は約 1.9 GB です', 'ほかの行', '（約 1.9 GB）'].join('\n');
    assert.deepEqual(staleSizeLines(readme, '約 1.9 GB', '約 2.0 GB'), [2, 4]);
    assert.deepEqual(staleSizeLines(readme, '約 1.9 GB', '約 1.9 GB'), []);
    assert.deepEqual(staleSizeLines(readme, '大きい', '約 2.0 GB'), []);
  });

  test('plugin.json は、プラグインの版の 3 つ目の数を 1 つ上げ、版の行のほかは変えない（改行が CRLF でも）', () => {
    const bumped = bumpPluginVersion(PLUGIN_JSON);
    assert.deepEqual([bumped.from, bumped.to], [PLUGIN_VERSION, NEXT_PLUGIN_VERSION]);
    assert.equal(bumped.content, PLUGIN_JSON.replace(`"version": "${PLUGIN_VERSION}"`, `"version": "${NEXT_PLUGIN_VERSION}"`));
    assert.equal(changedLines(PLUGIN_JSON, bumped.content), 1);
    assert.deepEqual(JSON.parse(bumped.content), { ...JSON.parse(PLUGIN_JSON), version: NEXT_PLUGIN_VERSION });
    // 桁が上がっても、数で上げる（文字で上げない）
    assert.equal(bumpPluginVersion('{\n  "name": "x",\n  "version": "1.9.9"\n}\n').content, '{\n  "name": "x",\n  "version": "1.9.10"\n}\n');
    const crlf = PLUGIN_JSON.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n');
    assert.equal(bumpPluginVersion(crlf).content, bumped.content.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
  });

  test('plugin.json の版が 数字.数字.数字 でないとき、版の行が 1 か所でないとき、ほかの値が変わるときは、書き換えずに失敗にする', () => {
    const cases = [
      ['版が 数字.数字.数字 でない', '{ "version": "1.2.3-dev" }', /plugin\.json の版（1\.2\.3-dev）が 数字\.数字\.数字 でない/],
      ['版がない', '{ "name": "x" }', /plugin\.json の版（undefined）が 数字\.数字\.数字 でない/],
      ['版の行の書き方が違う（空白がない）', '{ "version":"1.2.3" }', /plugin\.json の版の行（"version": "1\.2\.3"）が 0 か所ある/],
      ['同じ版の行が 2 か所ある', '{ "version": "1.2.3", "engine": { "version": "1.2.3" } }', /plugin\.json の版の行（"version": "1\.2\.3"）が 2 か所ある/],
      ['置き換わるのが別の値の版の行', '{ "version":"1.2.3", "engine": { "version": "1.2.3" } }', /書き換えた plugin\.json の、版のほかの値が変わった/],
    ];
    for (const [label, json, message] of cases) assert.throws(() => bumpPluginVersion(json), message, label);
  });

  test('置き換える場所は、ちょうど 1 か所でなければ失敗にする', () => {
    assert.equal(replaceOnce('a-b-c', 'b', '$&x', 'ラベル'), 'a-$&x-c');
    assert.throws(() => replaceOnce('a-b-b', 'b', 'x', 'ラベル'), /ラベル（b）が 2 か所ある/);
    assert.throws(() => replaceOnce('a', 'b', 'x', 'ラベル'), /ラベル（b）が 0 か所ある/);
  });
});

describe('決め方（decide.js）', () => {
  test('表の版が最新なら、何もしない（プレリリースの新しい版は数えない）。GitHub には何も書かない', async (t) => {
    const preview = (engine, url) => {
      const built = buildRelease(engine, newerVersion(engine.version), url);
      built.release.prerelease = true;
      return built;
    };
    const { api, github } = await startGitHub(t, { releasesFor: Object.fromEntries(ENGINES.map((e) => [e.name, (engine, url) => [preview(engine, url), currentRelease(engine, url)]])) });
    for (const engine of ENGINES) {
      const decision = await decide(engine, github);
      assert.equal(decision.action, text.ACTION.none, engine.name);
      assert.equal(decision.reason, text.REASON.latest, engine.name);
      assert.equal(decision.latest, engine.version, engine.name);
      assert.match(text.summaryLine(decision), new RegExp(`表の版 ${engine.version} が最新なので、何もしない`));
    }
    assert.deepEqual(writes(api), []);
  });

  test('正式な版が 1 つもなければ、何もしない（見つからないと出す）', async (t) => {
    const preview = (engine, url) => {
      const built = buildRelease(engine, newerVersion(engine.version), url);
      built.release.prerelease = true;
      return [built];
    };
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: preview } });
    const decision = await decide(AIVIS, github);
    assert.deepEqual([decision.action, decision.reason, decision.latest], [text.ACTION.none, text.REASON.latest, null]);
    assert.match(text.summaryLine(decision), /正式な版で一番大きい版：見つからない/);
  });

  test('出たばかりの版でも、待たずに取り込む（表の版より新しい版が 2 つあれば、出た日に関わらず、一番大きい版の PR を作る）', async (t) => {
    const [middle, newest] = [newerVersion(AIVIS.version), newerVersion(AIVIS.version, 2)];
    const releasesFor = { aivisspeech: (engine, url) => [buildRelease(engine, middle, url, { daysAgo: 10 }), buildRelease(engine, newest, url, { daysAgo: 0 }), currentRelease(engine, url)] };
    const { github } = await startGitHub(t, { releasesFor });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.equal(decision.latest, newest);
    assert.equal(decision.pr.branch, text.branchFor('aivisspeech', newest));
    assert.equal(decision.release.publishedAt, NOW);
    assert.ok(decision.pr.body.includes(`（${text.formatJst(NOW)} に出た）`));
    assert.ok(!decision.pr.body.includes('日たっている'));
  });

  test('決まりに当たらなければ、表と README を書き換え、プラグインの版を上げた PR を作ると決める（本文に配布物と決まりに当てた結果を書く）', async (t) => {
    const version = newerVersion(AIVIS.version);
    let built;
    const releasesFor = { aivisspeech: (engine, url) => [(built = buildRelease(engine, version, url)), currentRelease(engine, url)] };
    const { api, github } = await startGitHub(t, { releasesFor });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.equal(decision.pr.branch, `engine-update/aivisspeech-${version}`);
    assert.equal(decision.pr.title, `エンジンの表の AivisSpeech Engine を ${AIVIS.version} から ${version} に上げる`);
    assert.equal(decision.pr.commitMessage, `chore: エンジンの表の AivisSpeech Engine を ${version} に上げ、プラグインの版を ${NEXT_PLUGIN_VERSION} にする`);
    assert.deepEqual(decision.pr.close, []);
    assert.deepEqual(decision.pr.files.map((file) => file.path), ['scripts/engines/catalog.js', 'README.md', '.claude-plugin/plugin.json']);
    assert.deepEqual(decision.pr.pluginVersion, { from: PLUGIN_VERSION, to: NEXT_PLUGIN_VERSION });
    assert.equal(decision.pr.files[2].content, bumpPluginVersion(PLUGIN_JSON).content);
    const engine = loadCatalog(decision.pr.files[0].content).ENGINES.find((e) => e.name === AIVIS.name);
    assert.equal(engine.version, version);
    assert.ok(decision.pr.files[1].content.includes(`| \`aivisspeech\` | ${version} |`));
    for (const asset of built.release.assets.filter((a) => a.name.endsWith('.001'))) {
      assert.ok(decision.pr.body.includes(`\`${asset.name}\``), asset.name);
      assert.ok(decision.pr.body.includes(asset.digest.slice('sha256:'.length)), asset.name);
    }
    assert.ok(decision.pr.body.includes('リリースノートに、ライセンスやクレジットに関わる言葉はない'));
    assert.ok(decision.pr.body.includes('リリースノートに、声が増えた行はない'));
    assert.ok(decision.pr.body.includes(`- \`.claude-plugin/plugin.json\` のプラグインの版を ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION} に上げた（merge すると、使う人のプラグインの更新で届く）`));
    assert.ok(decision.pr.body.includes('engine-update-merge のワークフロー（`.github/workflows/engine-update-merge.yml`）が、この PR を merge してブランチを消す（issue #52）'));
    assert.ok(!decision.pr.body.includes('#52 で上げる'));
    assert.ok(decision.pr.body.endsWith(`${text.prMarker('aivisspeech', version)}\n`));
    assert.equal(
      text.summaryLine(decision),
      `AivisSpeech Engine：${AIVIS.version} から ${version} に上げる PR を作る（ブランチ engine-update/aivisspeech-${version}。プラグインの版は ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION}）`,
    );
    assert.deepEqual(writes(api), []);
  });

  test('配布物の分ける数だけが変わったときと、声が増えたときは、PR を作り、本文に書く', async (t) => {
    const version = newerVersion(VOICEVOX.version);
    const [platform] = Object.keys(VOICEVOX.assets);
    const voice = '* キャラクター「新しい声」を追加';
    const to = VOICEVOX.assets[platform].files.length + 1;
    const releasesFor = { voicevox: (engine, url) => [buildRelease(engine, version, url, { splits: { [platform]: to }, body: `${voice}\n* 不具合を修正` }), currentRelease(engine, url)] };
    const { github } = await startGitHub(t, { releasesFor });
    const decision = await decide(VOICEVOX, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.ok(decision.pr.body.includes('### 配布物の分ける数が変わった'));
    assert.ok(decision.pr.body.includes(`- ${platform}：${VOICEVOX.assets[platform].files.length} 個から ${to} 個`));
    assert.ok(decision.pr.body.includes('### 声が増えた'));
    assert.ok(decision.pr.body.includes(`> ${voice}`));
    assert.ok(decision.pr.body.includes('本物の人数とスタイル数は、この PR で動く本物のエンジンの確かめ（real-engine）の「4 確かめる」が、ログとジョブの概要に出す'));
  });

  test('説明の大きさ（sizes.download）が変わったときは、README で前の大きさが出てくる行を本文に出す。大きさが減ったときは、増え方を - で書く', async (t) => {
    const version = newerVersion(VOICEVOX.version);
    const { github } = await startGitHub(t, { releasesFor: { voicevox: (engine, url) => [buildRelease(engine, version, url, { sizeFactor: 1.2 })] } });
    const decision = await decide(VOICEVOX, github);
    const download = loadCatalog(decision.pr.files[0].content).ENGINES.find((e) => e.name === VOICEVOX.name).sizes.download;
    assert.notEqual(download, VOICEVOX.sizes.download);
    const lines = staleSizeLines(README, VOICEVOX.sizes.download, download);
    assert.ok(lines.length > 0);
    assert.ok(decision.pr.body.includes(`- README で、前の大きさ（${VOICEVOX.sizes.download}）が出てくる行（書き換えていない）：${lines.join('、')} 行目`));
    assert.ok(decision.pr.body.includes(`\`sizes.download\`（${VOICEVOX.sizes.download} → ${download}）`));

    const { github: smaller } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, newerVersion(AIVIS.version), url, { sizeFactor: 0.8 })] } });
    const shrunk = await decide(AIVIS, smaller);
    assert.match(shrunk.pr.body, /\| -20\.0% \|/);
    assert.ok(!shrunk.pr.body.includes('README で、前の大きさ'));
  });

  test('知らせる理由（名前の形、sha256、大きさ、ライセンスの言葉）があれば、PR を作らずに知らせると決める', async (t) => {
    const version = newerVersion(AIVIS.version);
    const [platform] = Object.keys(AIVIS.assets);
    const base = AIVIS.assets[platform].files[0].name.replace(/\.\d{3}$/, '').replace(AIVIS.version, version);
    const cases = {
      [PROBLEM.name]: { omit: [`${base}.txt`] },
      [PROBLEM.sha256]: { digests: { [`${base}.001`]: null } },
      [PROBLEM.size]: { sizeFactor: 1.3 },
      [PROBLEM.license]: { body: '* 初期の声のライセンスを変更' },
    };
    for (const [kind, options] of Object.entries(cases)) {
      const { github } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url, options)] } });
      const decision = await decide(AIVIS, github);
      assert.equal(decision.action, text.ACTION.notify, kind);
      assert.deepEqual([...new Set(decision.problems.map((problem) => problem.kind))], [kind], kind);
      assert.equal(decision.issue.title, `AivisSpeech Engine ${version} を自動で取り込めない（${text.PROBLEM_TITLES[kind]}）`, kind);
      assert.ok(decision.issue.body.includes(`### ${text.PROBLEM_TITLES[kind]}`), kind);
      assert.ok(decision.issue.body.endsWith(`${text.noticeMarker('aivisspeech', version)}\n`), kind);
      assert.match(text.summaryLine(decision), new RegExp(`${version} は自動で取り込めないので、issue で知らせる（${text.PROBLEM_TITLES[kind]}）`), kind);
    }
  });

  test('ライセンスの言葉が「by @」の付く PR の一覧の行にしかなければ、知らせずに PR を作る', async (t) => {
    const version = newerVersion(AIVIS.version);
    const body = '* 不具合を修正\n* chore: update licenses by @someone in https://github.com/x/y/pull/1';
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url, { body })] } });
    assert.equal((await decide(AIVIS, github)).action, text.ACTION.pr);
  });

  test('同じ版の知らせ（ラベルの付いた issue の本文に同じ印）があれば、開いていても閉じていても立てない。PR の本文の印は数えない', async (t) => {
    const version = newerVersion(AIVIS.version);
    const releasesFor = { aivisspeech: (engine, url) => [buildRelease(engine, version, url, { body: '* ライセンスを変更' })] };
    const marker = text.noticeMarker('aivisspeech', version);
    const issue = (state) => ({ number: 5, state, body: `本文\n\n${marker}\n`, labels: [{ name: text.LABEL }] });
    for (const state of ['open', 'closed']) {
      const others = [{ number: 3, state: 'open', body: 'ほかの知らせ', labels: [{ name: text.LABEL }] }, { number: 4, state: 'open', body: null, labels: [{ name: text.LABEL }] }];
      const { github } = await startGitHub(t, { releasesFor, issues: [...others, issue(state)] });
      const decision = await decide(AIVIS, github);
      assert.equal(decision.action, text.ACTION.none, state);
      assert.equal(decision.reason, text.REASON.notified, state);
      assert.deepEqual(decision.existing, { number: 5, state }, state);
      assert.match(text.summaryLine(decision), new RegExp(`${version} の知らせ #5（${lookup({ open: '開いている', closed: '閉じた' }, state, '')}）がもうあるので、立てない`));
    }
    const pullWithMarker = { ...autoPull(7, AIVIS, version), body: marker };
    const { github } = await startGitHub(t, { releasesFor, pulls: [pullWithMarker] });
    assert.equal((await decide(AIVIS, github)).action, text.ACTION.notify);
  });

  test('同じ版の PR があれば（開いていても閉じていても）、PR を作らない', async (t) => {
    const version = newerVersion(AIVIS.version);
    const releasesFor = { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] };
    for (const state of ['open', 'closed']) {
      const { github } = await startGitHub(t, { releasesFor, pulls: [autoPull(9, AIVIS, version, { state })] });
      const decision = await decide(AIVIS, github);
      assert.equal(decision.reason, text.REASON.prExists, state);
      assert.deepEqual(decision.existing, { number: 9, state }, state);
      assert.match(text.summaryLine(decision), new RegExp(`${version} の PR #9（.*）がもうあるので、作らない`));
    }
  });

  test('同じ版の PR が開いていて、同じエンジンの古い版の自動の PR も開いたままなら、閉じ直すと決める（同じ版の PR が閉じていれば閉じない）', async (t) => {
    const version = newerVersion(AIVIS.version);
    const releasesFor = { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] };
    const { github } = await startGitHub(t, { releasesFor, pulls: [autoPull(4, AIVIS, AIVIS.version), autoPull(9, AIVIS, version)] });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.close);
    assert.deepEqual([decision.existing, decision.close], [{ number: 9, state: 'open' }, [4]]);
    assert.equal(text.summaryLine(decision), `AivisSpeech Engine：${version} の PR #9（開いている）はもうあるが、開いている古い版の PR #4 が残っているので、新しい PR を案内して閉じる`);
    const { github: rejected } = await startGitHub(t, { releasesFor, pulls: [autoPull(4, AIVIS, AIVIS.version), autoPull(9, AIVIS, version, { state: 'closed' })] });
    assert.deepEqual([(await decide(AIVIS, rejected)).action, (await decide(AIVIS, rejected)).reason], [text.ACTION.none, text.REASON.prExists]);
  });

  test('同じ版のブランチだけが残っていれば（前の実行で PR を作るのに失敗したとき）、ブランチを作り直して PR を作ると決める', async (t) => {
    const version = newerVersion(AIVIS.version);
    const branch = text.branchFor('aivisspeech', version);
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] }, refs: [branch] });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.equal(decision.pr.recreateBranch, true);
    assert.equal(
      text.summaryLine(decision),
      `AivisSpeech Engine：${AIVIS.version} から ${version} に上げる PR を作る（ブランチ ${branch}。PR なしで残っていたブランチを作り直す。プラグインの版は ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION}）`,
    );
    const { github: clean } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] } });
    assert.equal((await decide(AIVIS, clean)).pr.recreateBranch, false);
  });

  test('同じエンジンの古い版の自動の PR が開いていれば、閉じる PR に入れる（ほかのリポジトリ、版でないブランチ、新しい版は入れない）', async (t) => {
    const [older, version, newer] = [AIVIS.version, newerVersion(AIVIS.version, 2), newerVersion(AIVIS.version, 3)];
    const pulls = [
      autoPull(11, AIVIS, older),
      autoPull(12, AIVIS, newerVersion(AIVIS.version)),
      autoPull(14, AIVIS, older, { repo: 'someone/claude-voice-reply' }),
      { ...autoPull(15, AIVIS, older), head: { ref: 'engine-update/aivisspeech-next', repo: { full_name: REPO } } },
      autoPull(16, AIVIS, newer),
      { ...autoPull(17, AIVIS, older), head: { ref: 'feature/something', repo: { full_name: REPO } } },
      autoPull(18, AIVIS, older, { state: 'closed' }),
    ];
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] }, pulls });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.deepEqual(decision.pr.close, [11, 12]);
    assert.match(text.summaryLine(decision), /開いている古い版の PR #11、#12 は、新しい PR を案内して閉じる/);
  });

  test('自動の PR は 1 つずつ出す：ほかのエンジンの自動の PR が開いていれば、PR を作らずに待つ（同じ版の PR がもうあるときは、そちらを出す）', async (t) => {
    const version = newerVersion(AIVIS.version);
    const releasesFor = { aivisspeech: freshReleases };
    const { api, github } = await startGitHub(t, { releasesFor, pulls: [autoPull(13, VOICEVOX, newerVersion(VOICEVOX.version))] });
    const decision = await decide(AIVIS, github);
    assert.deepEqual([decision.action, decision.reason, decision.waitingFor], [text.ACTION.none, text.REASON.waiting, { number: 13 }]);
    assert.equal(decision.latest, version);
    assert.equal(
      text.summaryLine(decision),
      `AivisSpeech Engine：${AIVIS.version} から ${version} に上げる PR は、ほかのエンジンの自動の PR #13 が開いているので、まだ作らない（自動の PR は 1 つずつ出す。その PR が merge されるか閉じられたあとの実行で作る）`,
    );
    assert.deepEqual(writes(api), []);
    // 同じ版の PR がもうあれば、待つことより先に、そちらを出す
    const { github: existing } = await startGitHub(t, { releasesFor, pulls: [autoPull(9, AIVIS, version), autoPull(13, VOICEVOX, newerVersion(VOICEVOX.version))] });
    assert.equal((await decide(AIVIS, existing)).reason, text.REASON.prExists);
  });

  test('自動の PR は 1 つずつ出す：同じエンジンの古い版の PR、閉じた PR、ほかのリポジトリ、engine-update/ でないブランチの PR では待たない', async (t) => {
    const pulls = [
      autoPull(11, AIVIS, AIVIS.version),
      autoPull(13, VOICEVOX, newerVersion(VOICEVOX.version), { state: 'closed' }),
      autoPull(14, VOICEVOX, newerVersion(VOICEVOX.version), { repo: 'someone/claude-voice-reply' }),
      { ...autoPull(15, VOICEVOX, newerVersion(VOICEVOX.version)), head: { ref: 'feature/engine-update/voicevox', repo: { full_name: REPO } } },
    ];
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: freshReleases }, pulls });
    const decision = await decide(AIVIS, github);
    assert.equal(decision.action, text.ACTION.pr);
    assert.deepEqual(decision.pr.close, [11]);
  });

  test('自動の PR は 1 つずつ出す：同じ実行で、表の先のエンジンの PR を作ると決めたら、あとのエンジンは待つ（先のエンジンが PR を作らなければ待たない）', async (t) => {
    const { api, github } = await startGitHub(t, { releasesFor: { aivisspeech: freshReleases, voicevox: freshReleases } });
    const [aivis, voicevox] = await decideBoth(github);
    assert.equal(aivis.action, text.ACTION.pr);
    assert.deepEqual([voicevox.action, voicevox.reason, voicevox.waitingFor], [text.ACTION.none, text.REASON.waiting, { planned: AIVIS.displayName }]);
    assert.equal(
      text.summaryLine(voicevox),
      `VOICEVOX ENGINE：${VOICEVOX.version} から ${newerVersion(VOICEVOX.version)} に上げる PR は、この実行で AivisSpeech Engine の PR を作るので、まだ作らない（自動の PR は 1 つずつ出す。その PR が merge されるか閉じられたあとの実行で作る）`,
    );
    assert.deepEqual(writes(api), []);
    // 先のエンジンが最新なら、あとのエンジンの PR を作る
    const { github: onlyVoicevox } = await startGitHub(t, { releasesFor: { voicevox: freshReleases } });
    assert.deepEqual((await decideBoth(onlyVoicevox)).map((d) => d.action), [text.ACTION.none, text.ACTION.pr]);
  });

  test('plugin.json の版が 数字.数字.数字 でなければ、PR を作るエンジンは決められなかったことにする（ほかのエンジンは決める）', async (t) => {
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: freshReleases } });
    const broken = PLUGIN_JSON.replace(`"version": "${PLUGIN_VERSION}"`, `"version": "${unparsableVersion(PLUGIN_VERSION)}"`);
    const decisions = await decideBoth(github, broken);
    assert.deepEqual(decisions.map((d) => [d.engine, d.action]), [['aivisspeech', text.ACTION.error], ['voicevox', text.ACTION.none]]);
    assert.equal(decisions[0].message, `plugin.json の版（${unparsableVersion(PLUGIN_VERSION)}）が 数字.数字.数字 でない`);
  });

  test('1 つのエンジンで決められなくても、ほかのエンジンは決める（決められなかったエンジンは error）', async (t) => {
    const { github } = await startGitHub(t, { failures: { [`GET /repos/${AIVIS.repository}/releases`]: 500 } });
    const decisions = await decideBoth(github);
    assert.deepEqual(decisions.map((d) => [d.engine, d.action]), [['aivisspeech', text.ACTION.error], ['voicevox', text.ACTION.none]]);
    assert.match(decisions[0].message, /GitHub の API（GET \/repos\/Aivis-Project\/AivisSpeech-Engine\/releases\?per_page=100）が 500 を返した：injected failure/);
    assert.match(text.summaryLine(decisions[0]), /AivisSpeech Engine：決められなかった（GitHub の API/);
  });

  test('候補より後に、タグが 数字.数字.数字 でない正式なリリースが出ていれば、warnings に書く', async (t) => {
    const odd = (engine, url) => buildRelease(engine, `v${newerVersion(engine.version)}`, url, { daysAgo: 1 });
    const { github } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [currentRelease(engine, url), odd(engine, url)] } });
    const decision = await decide(AIVIS, github);
    assert.deepEqual(decision.warnings, [`AivisSpeech Engine に、タグが 数字.数字.数字 でない正式なリリース（v${newerVersion(AIVIS.version)}）があり、版として読んでいない`]);
  });
});

describe('作り方（apply.js）', () => {
  /** decide で決めたこと（plan）を作る */
  async function planFor(github) {
    const decisions = await decideBoth(github);
    return { repo: REPO, baseSha: BASE_SHA, baseBranch: 'main', decisions };
  }
  const logs = () => {
    const lines = [];
    const log = (line) => lines.push(line);
    log.lines = lines;
    return log;
  };

  test('知らせは、ラベルがなければ作り、印を入れた issue を GITHUB_TOKEN で立てる', async (t) => {
    const version = newerVersion(AIVIS.version);
    const { api, github, app } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url, { body: '* 利用規約を変更' })] } });
    const plan = await planFor(github);
    const log = logs();
    const { results, failures } = await applyPlan({ plan, github, app, repo: REPO, log });
    assert.deepEqual(results, [{ engine: 'aivisspeech', action: text.ACTION.notify, number: 1, url: `https://github.com/${REPO}/issues/1` }]);
    assert.deepEqual(failures, []);
    assert.deepEqual(api.state.labels, [text.LABEL]);
    assert.equal(api.state.issues[0].title, `AivisSpeech Engine ${version} を自動で取り込めない（${text.PROBLEM_TITLES.license}）`);
    assert.deepEqual(api.state.issues[0].labels, [{ name: text.LABEL }]);
    assert.ok(api.state.issues[0].body.includes(text.noticeMarker('aivisspeech', version)));
    assert.ok(api.state.issues[0].body.includes('> * 利用規約を変更'));
    assert.deepEqual([...new Set(writes(api).map((request) => request.token))], [WORKFLOW_TOKEN]);
    assert.deepEqual(log.lines, [`AivisSpeech Engine：知らせ #1 を立てた（https://github.com/${REPO}/issues/1）`]);
  });

  test('PR は、決めたときのコミットを親にしてブランチを作り、ラベルを付け、古い版の PR に案内を書いて閉じる（App のトークンで）', async (t) => {
    const version = newerVersion(AIVIS.version);
    const { api, github, app } = await startGitHub(t, {
      releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] },
      pulls: [autoPull(4, AIVIS, AIVIS.version)],
      labels: [text.LABEL],
    });
    const plan = await planFor(github);
    const decision = plan.decisions[0];
    const log = logs();
    const { results, failures } = await applyPlan({ plan, github, app, repo: REPO, log });
    assert.deepEqual(results, [{ engine: 'aivisspeech', action: text.ACTION.pr, number: 5, url: `https://github.com/${REPO}/pull/5`, closed: [4] }]);
    assert.deepEqual(failures, []);
    assert.deepEqual(api.state.trees, [{ base_tree: `tree-of-${BASE_SHA}`, tree: decision.pr.files.map((file) => ({ path: file.path, mode: '100644', type: 'blob', content: file.content })) }]);
    assert.deepEqual(api.state.commits, [{ message: decision.pr.commitMessage, tree: 'tree-1', parents: [BASE_SHA] }]);
    assert.ok(api.state.refs.includes(decision.pr.branch));
    const pull = api.state.pulls.find((p) => p.number === 5);
    assert.deepEqual([pull.title, pull.head.ref, pull.base.ref, pull.body], [decision.pr.title, decision.pr.branch, 'main', decision.pr.body]);
    assert.deepEqual(pull.labels, [{ name: text.LABEL }]);
    assert.deepEqual(api.state.comments, [{ number: 4, body: `新しい版（${version}）の PR #5 を作ったので、この PR を閉じる（engine-update のワークフロー）。` }]);
    assert.equal(api.state.pulls.find((p) => p.number === 4).state, 'closed');
    // ラベルがあるかを見るのは GITHUB_TOKEN、PR まわりは App のトークン
    const tokenOf = Object.fromEntries(writes(api).map((request) => [`${request.method} ${request.path}`, request.token]));
    assert.deepEqual(new Set(Object.values(tokenOf)), new Set([APP_TOKEN]));
    assert.equal(api.requests.find((request) => request.path === `/repos/${REPO}/labels/${text.LABEL}`).token, WORKFLOW_TOKEN);
    assert.deepEqual(log.lines, [`AivisSpeech Engine：PR #5 を作った（https://github.com/${REPO}/pull/5）`, 'AivisSpeech Engine：古い版の PR #4 を閉じた']);
  });

  test('PR を作るのに失敗してブランチだけが残っても、次の実行で、ブランチを新しいコミットに付け替えて PR を作る', async (t) => {
    const version = newerVersion(AIVIS.version);
    const branch = text.branchFor('aivisspeech', version);
    const failures = { [`POST /repos/${REPO}/pulls`]: 502 };
    const { api, github, app } = await startGitHub(t, { releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] }, labels: [text.LABEL], failures });
    const first = await applyPlan({ plan: await planFor(github), github, app, repo: REPO, log: () => {} });
    assert.deepEqual(first.failures.map((f) => [f.engine, f.action]), [['aivisspeech', text.ACTION.pr]]);
    assert.deepEqual([api.state.refs, api.state.pulls], [[branch], []]);

    delete failures[`POST /repos/${REPO}/pulls`];
    const log = logs();
    const second = await applyPlan({ plan: await planFor(github), github, app, repo: REPO, log });
    assert.deepEqual(second.failures, []);
    assert.deepEqual(second.results.map((r) => [r.engine, r.action]), [['aivisspeech', text.ACTION.pr]]);
    // ブランチは作らずに（POST の refs は 1 回目だけ）、2 回目のコミットに付け替える
    assert.equal(api.requests.filter((request) => request.method === 'POST' && request.path === `/repos/${REPO}/git/refs`).length, 1);
    assert.deepEqual(api.state.refUpdates, [{ name: branch, sha: 'commit-2', force: true }]);
    assert.equal(api.state.pulls[0].head.ref, branch);
    assert.equal(api.requests.find((request) => request.method === 'PATCH' && request.path.includes('/git/refs/')).token, APP_TOKEN);
  });

  test('古い版の PR を閉じるのに失敗しても、次の実行で、開いている同じ版の PR を案内して閉じ直す（App のトークンで）', async (t) => {
    const version = newerVersion(AIVIS.version);
    const failures = { [`PATCH /repos/${REPO}/pulls/4`]: 502 };
    const { api, github, app } = await startGitHub(t, {
      releasesFor: { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] },
      pulls: [autoPull(4, AIVIS, AIVIS.version)],
      labels: [text.LABEL],
      failures,
    });
    const first = await applyPlan({ plan: await planFor(github), github, app, repo: REPO, log: () => {} });
    assert.deepEqual(first.failures.map((f) => [f.engine, f.action]), [['aivisspeech', text.ACTION.pr]]);
    assert.equal(api.state.pulls.find((p) => p.number === 4).state, 'open');

    delete failures[`PATCH /repos/${REPO}/pulls/4`];
    const plan = await planFor(github);
    assert.equal(plan.decisions[0].action, text.ACTION.close);
    const before = api.requests.length;
    const log = logs();
    const second = await applyPlan({ plan, github, app, repo: REPO, log });
    assert.deepEqual(second, { results: [{ engine: 'aivisspeech', action: text.ACTION.close, number: 5, closed: [4] }], failures: [] });
    assert.equal(api.state.pulls.find((p) => p.number === 4).state, 'closed');
    assert.deepEqual(api.state.comments.at(-1), { number: 4, body: `新しい版（${version}）の PR #5 を作ったので、この PR を閉じる（engine-update のワークフロー）。` });
    // 2 回目は、コメントと閉じるのだけ（ツリー、コミット、ブランチ、PR は作らない）。どちらも App のトークンで
    assert.deepEqual(api.requests.slice(before).map((request) => [request.method, request.path, request.token]), [
      ['POST', `/repos/${REPO}/issues/4/comments`, APP_TOKEN],
      ['PATCH', `/repos/${REPO}/pulls/4`, APP_TOKEN],
    ]);
    assert.deepEqual(log.lines, ['AivisSpeech Engine：古い版の PR #4 を閉じた']);
    const { failures: noToken } = await applyPlan({ plan, github, app: null, repo: REPO, log: () => {} });
    assert.deepEqual(noToken, [{ engine: 'aivisspeech', action: text.ACTION.close, message: 'App のトークン（APP_TOKEN）がない' }]);
  });

  test('App のトークンで PR にラベルを付けられなければ GITHUB_TOKEN で付け直し、それも通らなければ ::warning を出して続ける', async (t) => {
    const version = newerVersion(AIVIS.version);
    const releasesFor = { aivisspeech: (engine, url) => [buildRelease(engine, version, url)] };
    const labelPath = `POST /repos/${REPO}/issues/1/labels`;
    const cases = [
      { failures: { [`${labelPath} ${APP_TOKEN}`]: 403 }, labels: [{ name: text.LABEL }], warnings: 0 },
      { failures: { [labelPath]: 403 }, labels: [], warnings: 1 },
    ];
    for (const { failures, labels, warnings } of cases) {
      const { api, github, app } = await startGitHub(t, { releasesFor, failures, labels: [text.LABEL] });
      const log = logs();
      await applyPlan({ plan: await planFor(github), github, app, repo: REPO, log });
      assert.deepEqual(api.state.pulls[0].labels, labels);
      const warned = log.lines.filter((line) => line.startsWith('::warning'));
      assert.equal(warned.length, warnings);
      assert.ok(warned.every((line) => line.includes('ブランチの名前の頭（engine-update/）で、自動の PR だと分かる')));
    }
  });

  test('App のトークンがなければ、PR は作らずに失敗を記録し、GITHUB_TOKEN で立てられる知らせは立てる。作るものがなければ何もしない', async (t) => {
    const releasesFor = {
      aivisspeech: (engine, url) => [buildRelease(engine, newerVersion(AIVIS.version), url)],
      voicevox: (engine, url) => [buildRelease(engine, newerVersion(VOICEVOX.version), url, { body: '* 利用規約を変更' })],
    };
    const { api, github } = await startGitHub(t, { releasesFor });
    const plan = await planFor(github);
    assert.deepEqual(plan.decisions.map((d) => d.action), [text.ACTION.pr, text.ACTION.notify]);
    const log = logs();
    const { results, failures } = await applyPlan({ plan, github, app: null, repo: REPO, log });
    assert.deepEqual(results.map((r) => [r.engine, r.action]), [['voicevox', text.ACTION.notify]]);
    assert.deepEqual(failures, [{ engine: 'aivisspeech', action: text.ACTION.pr, message: 'App のトークン（APP_TOKEN）がない' }]);
    assert.ok(log.lines.includes('::error title=engine-update::AivisSpeech Engine：PR を作るのに失敗した（App のトークン（APP_TOKEN）がない）'));
    // 作ったのは、ラベルと知らせの issue だけ（GITHUB_TOKEN で）
    assert.deepEqual(writes(api).map((request) => [request.method, request.path, request.token]), [
      ['POST', `/repos/${REPO}/labels`, WORKFLOW_TOKEN],
      ['POST', `/repos/${REPO}/issues`, WORKFLOW_TOKEN],
    ]);
    const none = { ...plan, decisions: plan.decisions.filter((d) => d.action === text.ACTION.none) };
    assert.deepEqual(await applyPlan({ plan: none, github, app: null, repo: REPO, log: () => {} }), { results: [], failures: [] });
  });

  test('1 つのエンジンで PR を作るのに失敗しても、もう 1 つのエンジンの知らせは立て、失敗を記録する', async (t) => {
    const releasesFor = {
      aivisspeech: (engine, url) => [buildRelease(engine, newerVersion(AIVIS.version), url)],
      voicevox: (engine, url) => [buildRelease(engine, newerVersion(VOICEVOX.version), url, { body: '* 利用規約を変更' })],
    };
    const { api, github, app } = await startGitHub(t, { releasesFor, labels: [text.LABEL], failures: { [`POST /repos/${REPO}/pulls`]: 502 } });
    const log = logs();
    const { results, failures } = await applyPlan({ plan: await planFor(github), github, app, repo: REPO, log });
    assert.deepEqual(results.map((r) => [r.engine, r.action]), [['voicevox', text.ACTION.notify]]);
    assert.deepEqual(failures.map((f) => [f.engine, f.action]), [['aivisspeech', text.ACTION.pr]]);
    assert.match(failures[0].message, /GitHub の API（POST \/repos\/mg1986jp\/claude-voice-reply\/pulls）が 502 を返した/);
    assert.ok(log.lines.some((line) => line.startsWith('::error title=engine-update::AivisSpeech Engine：PR を作るのに失敗した（')));
    assert.equal(api.state.issues.length, 1);
  });
});

describe('GitHub の API の呼び方（github.js）', () => {
  test('失敗の応答の本文が JSON でなければ、本文の頭を理由に出す。404 は getOrNull で null、中身が空の応答は null。配布物を落とせなければ失敗にする', async (t) => {
    const { fail } = require('./fixtures/fake-github');
    const server = await startFakeGitHub(t, { files: { '/empty': Buffer.alloc(0), '/list.txt': Buffer.from('a\n') }, plan: { '/broken': fail(500) } });
    const github = createGitHub({ apiUrl: server.url });
    await assert.rejects(github.get('/broken'), /GitHub の API（GET \/broken）が 500 を返した：injected failure/);
    await assert.rejects(github.getAll('/broken'), /GitHub の API（GET \/broken）が 500 を返した：injected failure/);
    assert.equal(await github.getOrNull('/missing'), null);
    assert.equal(await github.get('/empty'), null);
    assert.equal(await github.downloadText(`${server.url}/list.txt`), 'a\n');
    await assert.rejects(github.downloadText(`${server.url}/missing`), /\/missing を落とせなかった：404/);
    assert.deepEqual(server.requests, ['/broken', '/broken', '/missing', '/empty', '/list.txt', '/missing']);
  });
});

describe('入り口（check-updates.js）', () => {
  /** 入り口に渡す環境変数（偽の GitHub の API につなぐ） */
  function envFor(api, dir, extra = {}) {
    return {
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: BASE_SHA,
      BASE_BRANCH: 'main',
      GITHUB_TOKEN: WORKFLOW_TOKEN,
      GITHUB_API_URL: api.url,
      GITHUB_OUTPUT: path.join(dir, 'output'),
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
      ...extra,
    };
  }
  const collect = () => {
    const lines = [];
    const log = (line) => lines.push(...String(line).split('\n'));
    log.lines = lines;
    return log;
  };
  /** 表の版より新しい版（PR を作ると決まる） */
  const fresh = (engine, url) => [buildRelease(engine, newerVersion(engine.version), url), currentRelease(engine, url)];

  test('decide：決めた結果と、PR で書き換える差分を出し、plan と出力を書く。GitHub には何も書かない', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startGitHub(t, { releasesFor: { aivisspeech: fresh } });
    const log = collect();
    const planFile = path.join(dir, 'plan.json');
    assert.equal(await main(['decide', '--plan', planFile], envFor(api, dir), log), 0);
    const version = newerVersion(AIVIS.version);
    assert.equal(log.lines[0], '試し（PR も issue も作らない）');
    const prLine = `AivisSpeech Engine：${AIVIS.version} から ${version} に上げる PR を作る（ブランチ engine-update/aivisspeech-${version}。プラグインの版は ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION}）`;
    assert.ok(log.lines.includes(prLine));
    assert.ok(log.lines.includes(`VOICEVOX ENGINE：表の版 ${VOICEVOX.version} が最新なので、何もしない（正式な版で一番大きい版：${VOICEVOX.version}）`));
    assert.ok(log.lines.includes('::group::AivisSpeech Engine の PR で書き換える差分'));
    assert.ok(log.lines.includes(`-    version: '${AIVIS.version}',`));
    assert.ok(log.lines.includes(`+    version: '${version}',`));
    assert.ok(log.lines.includes('--- a/README.md'));
    assert.ok(log.lines.includes('--- a/.claude-plugin/plugin.json'));
    assert.ok(log.lines.includes(`-  "version": "${PLUGIN_VERSION}",`));
    assert.ok(log.lines.includes(`+  "version": "${NEXT_PLUGIN_VERSION}",`));
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    assert.deepEqual(Object.keys(plan), ['repo', 'baseSha', 'baseBranch', 'decisions']);
    assert.deepEqual([plan.repo, plan.baseSha, plan.baseBranch], [REPO, BASE_SHA, 'main']);
    assert.deepEqual(plan.decisions.map((d) => d.action), [text.ACTION.pr, text.ACTION.none]);
    assert.equal(fs.readFileSync(path.join(dir, 'output'), 'utf8'), 'pr=true\nissue=false\n');
    const summary = fs.readFileSync(path.join(dir, 'summary'), 'utf8');
    assert.ok(summary.startsWith('## エンジンの新しい版（試し。PR も issue も作らない）'));
    assert.ok(summary.includes(`| AivisSpeech Engine | ${AIVIS.version} | ${version} | ${prLine.split('：').slice(1).join('：')} |`));
    assert.ok(summary.includes('<details><summary>AivisSpeech Engine の PR で書き換える差分</summary>'));
    assert.deepEqual(writes(api), []);
  });

  test('decide：2 つのエンジンに新しい版があれば、先のエンジンの PR の差分だけを出し、あとのエンジンは待つと出す', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startGitHub(t, { releasesFor: { aivisspeech: fresh, voicevox: fresh } });
    const log = collect();
    assert.equal(await main(['decide', '--plan', path.join(dir, 'plan.json')], envFor(api, dir), log), 0);
    const waiting = `VOICEVOX ENGINE：${VOICEVOX.version} から ${newerVersion(VOICEVOX.version)} に上げる PR は、この実行で AivisSpeech Engine の PR を作るので、まだ作らない（自動の PR は 1 つずつ出す。その PR が merge されるか閉じられたあとの実行で作る）`;
    assert.ok(log.lines.includes(waiting));
    assert.deepEqual(log.lines.filter((line) => line.startsWith('::group::')), ['::group::AivisSpeech Engine の PR で書き換える差分']);
    assert.equal(fs.readFileSync(path.join(dir, 'output'), 'utf8'), 'pr=true\nissue=false\n');
    const summary = fs.readFileSync(path.join(dir, 'summary'), 'utf8');
    assert.ok(summary.includes(`| VOICEVOX ENGINE | ${VOICEVOX.version} | ${newerVersion(VOICEVOX.version)} | ${waiting.split('：').slice(1).join('：')} |`));
    assert.deepEqual(writes(api), []);
  });

  test('decide：APPLY が true なら、このあと作ると出す。出力の環境変数がなければ書かない', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startGitHub(t, { releasesFor: { aivisspeech: fresh } });
    const log = collect();
    const env = { ...envFor(api, dir, { APPLY: 'true' }), GITHUB_OUTPUT: '' };
    assert.equal(await main(['decide', '--plan', path.join(dir, 'plan.json')], env, log), 0);
    assert.equal(log.lines[0], 'このあと、決めたとおりに作る');
    assert.match(log.lines[1], /に上げる PR を作る/);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['plan.json', 'summary']);
    assert.ok(fs.readFileSync(path.join(dir, 'summary'), 'utf8').startsWith('## エンジンの新しい版（このあと、決めたとおりに作る）'));
  });

  test('decide：古い版の PR を閉じ直すだけのときも、App のトークンが要ると出力に書く（pr=true）', async (t) => {
    const dir = makeWorkDir(t);
    const version = newerVersion(AIVIS.version);
    const { api } = await startGitHub(t, { releasesFor: { aivisspeech: fresh }, pulls: [autoPull(4, AIVIS, AIVIS.version), autoPull(9, AIVIS, version)] });
    const log = collect();
    assert.equal(await main(['decide', '--plan', path.join(dir, 'plan.json')], envFor(api, dir), log), 0);
    assert.ok(log.lines.includes(`AivisSpeech Engine：${version} の PR #9（開いている）はもうあるが、開いている古い版の PR #4 が残っているので、新しい PR を案内して閉じる`));
    assert.equal(fs.readFileSync(path.join(dir, 'output'), 'utf8'), 'pr=true\nissue=false\n');
    assert.ok(!log.lines.some((line) => line.startsWith('::group::')));
  });

  test('decide：決められなかったエンジンがあれば、::error を出し、出力を書いてから 1 を返す', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startGitHub(t, { failures: { [`GET /repos/${VOICEVOX.repository}/releases`]: 502 } });
    const log = collect();
    assert.equal(await main(['decide', '--plan', path.join(dir, 'plan.json')], envFor(api, dir), log), 1);
    assert.ok(log.lines.some((line) => line.startsWith('::error title=engine-update::VOICEVOX ENGINE：決められなかった（')));
    assert.equal(fs.readFileSync(path.join(dir, 'output'), 'utf8'), 'pr=false\nissue=false\n');
  });

  test('decide：タグの形が違う正式なリリースは、::warning で出す', async (t) => {
    const dir = makeWorkDir(t);
    const odd = (engine, url) => [currentRelease(engine, url), buildRelease(engine, 'v99.0.0', url, { daysAgo: 1 })];
    const { api } = await startGitHub(t, { releasesFor: { voicevox: odd } });
    const log = collect();
    assert.equal(await main(['decide', '--plan', path.join(dir, 'plan.json')], envFor(api, dir), log), 0);
    assert.ok(log.lines.includes('::warning title=engine-update::VOICEVOX ENGINE に、タグが 数字.数字.数字 でない正式なリリース（v99.0.0）があり、版として読んでいない'));
  });

  test('apply：plan のとおりに作る。作るものがなければ、そう出す', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startGitHub(t, { releasesFor: { aivisspeech: fresh } });
    const planFile = path.join(dir, 'plan.json');
    await main(['decide', '--plan', planFile], envFor(api, dir), () => {});
    const log = collect();
    assert.equal(await main(['apply', '--plan', planFile], envFor(api, dir, { APP_TOKEN }), log), 0);
    assert.deepEqual(log.lines, [`AivisSpeech Engine：PR #1 を作った（https://github.com/${REPO}/pull/1）`]);
    assert.equal(api.state.pulls[0].head.ref, `engine-update/aivisspeech-${newerVersion(AIVIS.version)}`);

    const empty = path.join(dir, 'empty.json');
    fs.writeFileSync(empty, JSON.stringify({ repo: REPO, baseSha: BASE_SHA, baseBranch: 'main', decisions: [] }));
    const quiet = collect();
    assert.equal(await main(['apply', '--plan', empty], envFor(api, dir), quiet), 0);
    assert.deepEqual(quiet.lines, ['作るものはない']);

    // 失敗が 1 つでもあれば、::error を出して 1 を返す（ジョブを失敗にする）
    const noToken = collect();
    assert.equal(await main(['apply', '--plan', planFile], envFor(api, dir), noToken), 1);
    assert.deepEqual(noToken.lines, ['::error title=engine-update::AivisSpeech Engine：PR を作るのに失敗した（App のトークン（APP_TOKEN）がない）']);
  });

  test('使い方が違うとき（なくした --wait-days を含む）、環境変数が足りないときは、::error を出して 1 を返す', async (t) => {
    const dir = makeWorkDir(t);
    const api = { url: 'http://127.0.0.1:9' };
    const env = envFor(api, dir);
    const cases = [
      [[], env, /使い方：/],
      [['toString', '--plan', 'x'], env, /使い方：/],
      [['decide', 'apply', '--plan', 'x'], env, /使い方：/],
      [['decide'], env, /--plan （書き出すファイル）がない/],
      [['apply'], env, /--plan （decide が書いたファイル）がない/],
      [['decide', '--plan', 'x', '--wait-days', '0'], env, /Unknown option '--wait-days'/],
      [['decide', '--plan', 'x'], { ...env, GITHUB_SHA: '' }, /環境変数 GITHUB_SHA がない/],
      [['decide', '--unknown'], env, /Unknown option/],
    ];
    for (const [argv, caseEnv, message] of cases) {
      const log = collect();
      assert.equal(await main(argv, caseEnv, log), 1, argv.join(' '));
      assert.match(log.lines.join('\n'), new RegExp(`::error title=engine-update::${message.source}`), argv.join(' '));
    }
  });

  test('差分は git diff の形で出し、同じなら空（改行は LF にそろえて比べる）', () => {
    const diff = diffOf('dir/file.txt', 'a\nb\n', 'a\nc\n');
    assert.match(diff, /^diff --git a\/dir\/file\.txt b\/dir\/file\.txt\n/);
    assert.ok(diff.includes('--- a/dir/file.txt\n+++ b/dir/file.txt\n'));
    assert.ok(diff.includes('-b\n+c\n'));
    assert.equal(diffOf('same.txt', 'x\n', 'x\n'), '');
    // 改行が CRLF でも、LF にそろえて比べる（行の終わりに CR を出さない。改行だけが違うなら空）
    assert.equal(diffOf('dir/file.txt', 'a\r\nb\r\n', 'a\r\nc\r\n'), diff);
    assert.equal(diffOf('same.txt', 'x\r\n', 'x\n'), '');
  });
});
