/**
 * decide.js が決めたとおりに、知らせの issue と、表を書き換えた PR を作る（issue #51）
 *
 * トークンの使い分け（issue #51 の「決めたこと」の 1 と 8）:
 *   - 知らせの issue とラベルは、ワークフローの GITHUB_TOKEN（issues: write）で作る。issue はほかのワークフローを動かさなくてよいため
 *   - PR は、GitHub App「mg1986jp-workflow-bot」のトークン（contents: write と pull-requests: write）で作る。GITHUB_TOKEN で作った PR では、
 *     確かめのワークフローが承認待ちになり、workflow_dispatch で動かしても必須のチェックとして数えられないため
 *
 * PR の作り方：決めたときのコミット（plan.baseSha。ワークフローが動いたコミット）を親にして、書き換えた catalog.js、README、plugin.json を
 * Git の API でコミットし、ブランチを作ってから PR を作る。main の今の先頭を親にすると、決めたあとで main に入った変更を、
 * 書き換えたファイルで消してしまうため。前の実行で PR を作るのに失敗して、同じ版のブランチだけが残っていたとき（pr.recreateBranch）は、
 * ブランチを作らずに、そのブランチを新しいコミットに付け替える（force）。
 */
'use strict';

const text = require('./text');

const { ACTION, LABEL } = text;

/** ラベルがなければ作る（GITHUB_TOKEN で） */
async function ensureLabel(github, repo) {
  if (await github.getOrNull(`/repos/${repo}/labels/${encodeURIComponent(LABEL)}`)) return;
  await github.post(`/repos/${repo}/labels`, { name: LABEL, color: text.LABEL_COLOR, description: text.LABEL_DESCRIPTION });
}

/** 知らせの issue を立てる（GITHUB_TOKEN で） */
async function openIssue(decision, { github, repo, log }) {
  await ensureLabel(github, repo);
  const issue = await github.post(`/repos/${repo}/issues`, { title: decision.issue.title, body: decision.issue.body, labels: [LABEL] });
  log(`${decision.displayName}：知らせ #${issue.number} を立てた（${issue.html_url}）`);
  return { engine: decision.engine, action: ACTION.notify, number: issue.number, url: issue.html_url };
}

/** PR にラベルを付ける。App のトークンで付けられなければ GITHUB_TOKEN で付け直し、それも通らなければ ::warning を出して続ける */
async function addLabel(number, { app, github, repo, log }) {
  const path = `/repos/${repo}/issues/${number}/labels`;
  try {
    await app.post(path, { labels: [LABEL] });
  } catch (appErr) {
    try {
      await github.post(path, { labels: [LABEL] });
    } catch (tokenErr) {
      log(`::warning title=engine-update::PR #${number} にラベル ${LABEL} を付けられなかった（${appErr.message}。${tokenErr.message}）。ブランチの名前の頭（${text.BRANCH_PREFIX}）で、自動の PR だと分かる`);
    }
  }
}

/** 同じエンジンの古い版の自動の PR（numbers）に、新しい版の PR（number）を案内する文を書いて閉じる（App のトークンで） */
async function closeOlderPulls(decision, number, numbers, { app, repo, log }) {
  for (const old of numbers) {
    await app.post(`/repos/${repo}/issues/${old}/comments`, { body: text.closeComment(decision.release.version, number) });
    await app.patch(`/repos/${repo}/pulls/${old}`, { state: 'closed' });
    log(`${decision.displayName}：古い版の PR #${old} を閉じた`);
  }
}

/** 表を書き換えた PR を作り、同じエンジンの古い版の自動の PR を、新しい PR を案内して閉じる（App のトークンで） */
async function openPullRequest(decision, context) {
  const { plan, app, github, repo, log } = context;
  const { pr } = decision;
  await ensureLabel(github, repo);
  const baseCommit = await app.get(`/repos/${repo}/git/commits/${plan.baseSha}`);
  const tree = await app.post(`/repos/${repo}/git/trees`, {
    base_tree: baseCommit.tree.sha,
    tree: pr.files.map((file) => ({ path: file.path, mode: '100644', type: 'blob', content: file.content })),
  });
  const commit = await app.post(`/repos/${repo}/git/commits`, { message: pr.commitMessage, tree: tree.sha, parents: [plan.baseSha] });
  if (pr.recreateBranch) {
    await app.patch(`/repos/${repo}/git/refs/heads/${pr.branch}`, { sha: commit.sha, force: true });
  } else {
    await app.post(`/repos/${repo}/git/refs`, { ref: `refs/heads/${pr.branch}`, sha: commit.sha });
  }
  const pull = await app.post(`/repos/${repo}/pulls`, { title: pr.title, head: pr.branch, base: plan.baseBranch, body: pr.body });
  await addLabel(pull.number, { app, github, repo, log });
  log(`${decision.displayName}：PR #${pull.number} を作った（${pull.html_url}）`);
  await closeOlderPulls(decision, pull.number, pr.close, context);
  return { engine: decision.engine, action: ACTION.pr, number: pull.number, url: pull.html_url, closed: pr.close };
}

/** 同じ版の PR はもうあり、前の実行で閉じられなかった古い版の自動の PR を、同じ版の PR を案内して閉じ直す（App のトークンで） */
async function closeLeftPulls(decision, context) {
  await closeOlderPulls(decision, decision.existing.number, decision.close, context);
  return { engine: decision.engine, action: ACTION.close, number: decision.existing.number, closed: decision.close };
}

/** 決めたことごとの作り方 */
const MAKERS = { [ACTION.pr]: openPullRequest, [ACTION.close]: closeLeftPulls, [ACTION.notify]: openIssue };
/** App のトークンが要る決めたこと（PR を作るのと閉じるのには pull-requests: write が要る） */
const NEEDS_APP = new Set([ACTION.pr, ACTION.close]);
/** 失敗したときの文に入れる、していたこと */
const DOING = { [ACTION.pr]: 'PR を作る', [ACTION.close]: '古い版の PR を閉じる', [ACTION.notify]: '知らせの issue を立てる' };

/**
 * plan（decide のあとで書いたもの）のとおりに作る。github は GITHUB_TOKEN、app は App のトークンで呼ぶもの（ないときは null）。
 * 失敗は、エンジンごと、決めたことごとに記録し、::error を出して残りを続ける（1 つのエンジンで失敗しても、もう 1 つのエンジンの PR と
 * 知らせは作る。App のトークンがなくても、GITHUB_TOKEN で立てられる知らせは立てる）。
 * { results: 作ったもの（{ engine, action, number, url }）の並び, failures: 失敗（{ engine, action, message }）の並び } を返す
 */
async function applyPlan({ plan, github, app, repo, log }) {
  const results = [];
  const failures = [];
  for (const decision of plan.decisions.filter((d) => Object.hasOwn(MAKERS, d.action))) {
    try {
      if (NEEDS_APP.has(decision.action) && !app) throw new Error('App のトークン（APP_TOKEN）がない');
      results.push(await MAKERS[decision.action](decision, { plan, app, github, repo, log }));
    } catch (err) {
      failures.push({ engine: decision.engine, action: decision.action, message: err.message });
      log(`::error title=engine-update::${decision.displayName}：${DOING[decision.action]}のに失敗した（${err.message}）`);
    }
  }
  return { results, failures };
}

module.exports = { applyPlan };
