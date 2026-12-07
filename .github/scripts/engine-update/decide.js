/**
 * エンジンごとに「何もしない」「PR を作る」「知らせる（issue）」を決める（issue #51）。GitHub は読むだけで、何も作らない
 *
 * 決め方（エンジンごとに、この順に見る）:
 *   1. 表の版より新しい候補の版（releases.js の pickLatest()）がなければ、何もしない（出てからの日数は待たない）
 *   2. 配布物（asset-plan.js）とリリースノート（notes.js）を照らし、知らせる理由があれば、知らせる。
 *      同じ版の知らせ（本文の印が同じ issue）が、開いているものにも閉じたものにもあれば、立てない
 *   3. 知らせる理由がなければ、PR を作る。同じ版の PR（開いているものも閉じたものも）があれば、作らない。
 *      ただし、同じ版の PR が開いていて、同じエンジンの古い版の自動の PR も開いたままなら（前の実行で閉じるのに失敗したとき）、閉じ直す。
 *      ほかのエンジンの自動の PR が開いているとき、この実行で先のエンジンの PR を作ると決めたときは、作らずに待つ（自動の PR は 1 つずつ出す。
 *      issue #52。どの PR もプラグインの版を、PR を作るときの版の 3 つ目の数を 1 つ上げた版にするので、2 つ開くと同じ版になり、
 *      あとから merge した PR の変更が、版を上げずに出てしまうため。待ったエンジンの PR は、先の PR が merge されたあとの実行で作る）。
 *      同じ版のブランチだけが残っていれば（前の実行で、ブランチを作ったあとに PR を作るのに失敗したとき）、ブランチを作り直して PR を作る。
 *      同じエンジンの古い版の自動の PR が開いていれば、新しい PR を作ったあとで閉じる（閉じる PR の番号を決めておく）
 *
 * PR では、catalog.js と README のほかに、プラグインの版（.claude-plugin/plugin.json）の 3 つ目の数を 1 つ上げる（issue #52 の「決めたこと」の 3）。
 *
 * 知らせる理由（PR を作らない）：配布物の名前の形が変わった、sha256 が取れない、配布物の大きさが大きく増えた、
 * リリースノートにライセンスやクレジットに関わる言葉がある。配布物の分ける数だけが変わったときと、声が増えたときは、PR を作って本文に書く。
 */
'use strict';

const { planAssets, downloadSizeText, PROBLEM } = require('./asset-plan');
const { scanNotes } = require('./notes');
const { pickLatest, oddTags, compareVersions, parseVersion } = require('./releases');
const { rewriteCatalog, rewriteReadme, staleSizeLines, bumpPluginVersion } = require('./rewrite');
const text = require('./text');

const { ACTION, REASON } = text;
const CATALOG_PATH = 'scripts/engines/catalog.js';
const README_PATH = 'README.md';
const PLUGIN_PATH = '.claude-plugin/plugin.json';

/** 同じ版の知らせがあるかを確かめて、知らせる決めを作る */
async function notifyDecision(found, { engine, release, problems, github, repo }) {
  const marker = text.noticeMarker(engine.name, release.version);
  const issues = await github.getAll(`/repos/${repo}/issues?state=all&labels=${text.LABEL}&per_page=100`);
  const existing = issues.find((issue) => !issue.pull_request && (issue.body ?? '').includes(marker));
  if (existing) return { ...found, release, action: ACTION.none, reason: REASON.notified, existing: { number: existing.number, state: existing.state } };
  return {
    ...found,
    release,
    action: ACTION.notify,
    problems,
    issue: {
      title: text.issueTitle(engine, release.version, problems),
      body: text.issueBody({ engine, release, version: release.version, problems }),
    },
  };
}

/** 同じエンジンの、開いている古い版の自動の PR の番号 */
function olderPulls(pulls, { engine, version, repo }) {
  const prefix = `${text.BRANCH_PREFIX}${engine.name}-`;
  return pulls
    .filter((pull) => pull.head?.repo?.full_name === repo && pull.head.ref.startsWith(prefix))
    .filter((pull) => {
      const pulledVersion = pull.head.ref.slice(prefix.length);
      return parseVersion(pulledVersion) !== null && compareVersions(pulledVersion, version) < 0;
    })
    .map((pull) => pull.number);
}

/** ほかのエンジンの、開いている自動の PR の番号（このリポジトリのブランチで、名前が engine-update/ で始まり、このエンジンのものでない） */
function otherEnginePulls(pulls, { engine, repo }) {
  return pulls
    .filter((pull) => pull.head?.repo?.full_name === repo && pull.head.ref.startsWith(text.BRANCH_PREFIX))
    .filter((pull) => !pull.head.ref.startsWith(`${text.BRANCH_PREFIX}${engine.name}-`))
    .map((pull) => pull.number);
}

/**
 * 同じ版の PR とブランチがあるかを確かめて、PR を作る決め（書き換えた catalog.js、README、plugin.json を含む）を作る。
 * plannedPull は、この実行で先のエンジンの PR を作ると決めたときの、そのエンジン（{ displayName }。ないときは null）
 */
async function prDecision(found, { engine, release, assets, notes, catalogSource, readme, pluginJson, plannedPull, github, repo }) {
  const version = release.version;
  const branch = text.branchFor(engine.name, version);
  const [owner] = repo.split('/');
  const samePulls = await github.getAll(`/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=100`);
  if (samePulls.length > 0) {
    // 同じ版の PR が開いているのに、同じエンジンの古い版の自動の PR が開いたままなのは、前の実行で、新しい PR を作ったあとに
    // 古い PR を閉じるのに失敗したとき。開いている同じ版の PR を案内して、閉じ直す（同じ版の PR が閉じていれば、取り込まないと決めたので触らない）
    const open = samePulls.find((pull) => pull.state === 'open');
    const left = open ? olderPulls(await github.getAll(`/repos/${repo}/pulls?state=open&per_page=100`), { engine, version, repo }) : [];
    if (left.length > 0) return { ...found, release, action: ACTION.close, existing: { number: open.number, state: open.state }, close: left };
    return { ...found, release, action: ACTION.none, reason: REASON.prExists, existing: { number: samePulls[0].number, state: samePulls[0].state } };
  }
  // 自動の PR は 1 つずつ出す（ファイルの頭の説明の 3）。ほかのエンジンの自動の PR が開いているか、この実行で先のエンジンの PR を作るなら、待つ
  const openPulls = await github.getAll(`/repos/${repo}/pulls?state=open&per_page=100`);
  const [waitingNumber] = otherEnginePulls(openPulls, { engine, repo });
  if (waitingNumber !== undefined) return { ...found, release, action: ACTION.none, reason: REASON.waiting, waitingFor: { number: waitingNumber } };
  if (plannedPull) return { ...found, release, action: ACTION.none, reason: REASON.waiting, waitingFor: { planned: plannedPull.displayName } };
  // 同じ版の PR がないのに、同じ版のブランチがあるのは、前の実行で、ブランチを作ったあとに PR を作るのに失敗したとき。
  // そのまま止まらないよう、ブランチを、これから作るコミットに付け替えて（作り直して）PR を作る（残っていたブランチの中身は使わない）
  const recreateBranch = Boolean(await github.getOrNull(`/repos/${repo}/git/ref/heads/${branch}`));
  const close = olderPulls(openPulls, { engine, version, repo });

  const update = { version, files: assets.files, download: downloadSizeText(engine.sizes.download, assets.files) };
  const plugin = bumpPluginVersion(pluginJson);
  const files = [
    { path: CATALOG_PATH, content: rewriteCatalog(catalogSource, engine.name, update) },
    { path: README_PATH, content: rewriteReadme(readme, engine, version) },
    { path: PLUGIN_PATH, content: plugin.content },
  ];
  const staleLines = staleSizeLines(readme, engine.sizes.download, update.download);
  const pluginVersion = { from: plugin.from, to: plugin.to };
  return {
    ...found,
    release,
    action: ACTION.pr,
    pr: {
      branch,
      recreateBranch,
      pluginVersion,
      title: text.prTitle(engine, version),
      body: text.prBody({ engine, release, update, pluginVersion, splits: assets.splits, voiceLines: notes.voiceLines, staleLines }),
      commitMessage: text.commitMessage(engine, version, pluginVersion.to),
      files,
      close,
    },
  };
}

/** 1 つのエンジンについて決める（plannedPull は prDecision() を参照） */
async function decideEngine({ engine, catalogSource, readme, pluginJson, plannedPull = null, github, repo }) {
  const releases = await github.getAll(`/repos/${engine.repository}/releases?per_page=100`);
  const latest = pickLatest(releases);
  const found = {
    engine: engine.name,
    displayName: engine.displayName,
    current: engine.version,
    latest: latest?.tag_name ?? null,
    warnings: oddTags(releases, latest).map((tag) => `${engine.displayName} に、タグが 数字.数字.数字 でない正式なリリース（${tag}）があり、版として読んでいない`),
  };
  if (!latest || compareVersions(latest.tag_name, engine.version) <= 0) return { ...found, action: ACTION.none, reason: REASON.latest };

  const release = { version: latest.tag_name, url: latest.html_url, publishedAt: Date.parse(latest.published_at) };
  const assets = await planAssets({ engine, release: latest, downloadText: github.downloadText });
  const notes = scanNotes(latest.body);
  const problems = [...assets.problems, ...notes.licenseLines.map((line) => ({ kind: PROBLEM.license, platform: null, detail: line }))];
  if (problems.length > 0) return notifyDecision(found, { engine, release, problems, github, repo });
  return prDecision(found, { engine, release, assets, notes, catalogSource, readme, pluginJson, plannedPull, github, repo });
}

/**
 * すべてのエンジンについて、表の順に決める。1 つのエンジンで失敗しても、ほかのエンジンは決める（失敗したエンジンは ACTION.error）。
 * 先のエンジンの PR を作ると決めたら、あとのエンジンの PR は作らずに待つ（自動の PR は 1 つずつ出す。ファイルの頭の説明の 3）
 */
async function decideAll({ engines, ...context }) {
  const decisions = [];
  for (const engine of engines) {
    const plannedPull = decisions.find((decision) => decision.action === ACTION.pr) ?? null;
    try {
      decisions.push(await decideEngine({ engine, ...context, plannedPull }));
    } catch (err) {
      decisions.push({ engine: engine.name, displayName: engine.displayName, current: engine.version, latest: null, warnings: [], action: ACTION.error, message: err.message });
    }
  }
  return decisions;
}

module.exports = { decideEngine, decideAll, CATALOG_PATH, README_PATH, PLUGIN_PATH };
