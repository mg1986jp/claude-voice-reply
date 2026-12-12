#!/usr/bin/env node
/**
 * engine-update が作った自動の PR を、確かめがすべて通ったら merge する（issue #52。.github/workflows/engine-update-merge.yml が動かす）
 *
 *   node .github/scripts/engine-update/auto-merge.js check
 *   node .github/scripts/engine-update/auto-merge.js merge
 *
 * check：確かめのワークフロー（test か real-engine）が終わるたびに動き、その PR を merge するかを決める（decideMerge()）。
 *        GitHub は GITHUB_TOKEN で読み、merge しないと決めたときだけ、わけを PR にコメントで書く（同じ先頭のコミットについて 1 回だけ）。
 *        merge すると決めたら、ワークフローの出力（GITHUB_OUTPUT）に merge=true と、PR の番号（number）、確かめた先頭のコミット（sha）、
 *        ブランチ（branch）を書く
 * merge：App のトークンで、check が確かめた先頭のコミットを sha に付けて merge する（mergePull()）。先頭が変わっていれば、GitHub が
 *        merge を断る（409）。merge したら、ブランチを消し、GITHUB_TOKEN で engine-update を動かす（待っていたほかのエンジンの PR を作るため）
 *
 * merge する PR（すべて当てはまるものだけ。issue #52 の「決めたこと」の 2）:
 *   - mg1986jp-workflow-bot（engine-update が PR を作る App）が作った
 *   - ラベル engine-update が付いている
 *   - ブランチの名前が engine-update/ で始まり、ブランチがこのリポジトリにある（フォークの PR でない）
 *   - main（既定のブランチ）に入れる
 * merge する条件:
 *   - 確かめのワークフローのチェック（REQUIRED_CHECKS）が、PR の今の先頭のコミットで、すべて終わって成功した
 *     （1 つでも終わっていなければ、何もせずに、次に確かめのワークフローが終わるのを待つ。test と real-engine は別のワークフローなので、
 *     両方が終わったあとの、2 つ目の終わりで merge する）
 *   - PR のプラグインの版（.claude-plugin/plugin.json）が、main のプラグインの版より新しい（新しくなければ、merge しても、その版を
 *     入れている人のプラグインの更新に、この変更が届かないため。engine-update は自動の PR を 1 つずつ出すが、PR を作ったあとで、
 *     手の PR で main のプラグインの版が上がったときに起こる）
 *
 * このワークフローは workflow_run で動き、Secrets を使える。PR のコードは取り出さず、動かさない（動かすのは main のこのファイル。
 * PR については、GitHub の API で、PR とチェックの結果と plugin.json を読むだけ）。
 *
 * 環境変数：
 *   GITHUB_REPOSITORY   このリポジトリ（オーナー/名前）
 *   GITHUB_EVENT_PATH   workflow_run のイベントの JSON（check で、終わった確かめのワークフローの実行を読む。GitHub Actions が入れる）
 *   DEFAULT_BRANCH      既定のブランチ（main）
 *   GITHUB_TOKEN        読むのと、コメントを書くのと、engine-update を動かすのに使う
 *   APP_TOKEN           merge と、ブランチを消すのに使う（merge のときだけ要る）
 *   PR_NUMBER、HEAD_SHA、HEAD_BRANCH   merge する PR（check の出力。merge のときだけ要る）
 *   GITHUB_API_URL      GitHub の API の URL（GitHub Actions が入れる。ないときは https://api.github.com）
 *   GITHUB_OUTPUT       GitHub Actions が入れる（ないときは書かない）
 *
 * このファイルは、利用者に届くプラグインのコードではないので、カバレッジ（npm run test:coverage）では測らない（test/measured-files.test.js）。
 */
'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');

const { PLUGIN_PATH } = require('./decide');
const { createGitHub, API_URL } = require('./github');
const { parseVersion, isNewerVersion } = require('../../../scripts/engines/versions');
const text = require('./text');

/** engine-update が PR を作る GitHub App のユーザー名 */
const BOT_LOGIN = 'mg1986jp-workflow-bot[bot]';
/** 確かめのワークフローのチェックを作る GitHub App（GitHub Actions）の番号。同じ名前のチェックをほかの App が作っても数えない */
const ACTIONS_APP_ID = 15368;
/**
 * merge する前に通っていなければならないチェック（ジョブの名前）。.github/workflows/test.yml の test-coverage（matrix の os が 2 つ）と
 * test-voice-pane（声を選ぶ画面を本物の Claude Code で動かす）、.github/workflows/real-engine.yml の real-engine（matrix の os と engine の組が
 * 6 つ）。ジョブの名前か matrix を変えたら、ここも変える
 */
const REQUIRED_CHECKS = [
  'test-coverage (mac)',
  'test-coverage (windows)',
  'test-voice-pane',
  'real-engine (mac, aivisspeech)',
  'real-engine (mac, voicevox)',
  'real-engine (windows, aivisspeech)',
  'real-engine (windows, voicevox)',
  'real-engine (mac-x64, aivisspeech)',
  'real-engine (mac-x64, voicevox)',
];
/** merge した PR のあとで動かす engine-update のワークフローのファイル */
const ENGINE_UPDATE_WORKFLOW = 'engine-update.yml';

/** check で決めたこと */
const VERDICT = {
  /** 自動の PR でない、PR がない、先頭が変わったなど。何もしない */
  skip: 'skip',
  /** 終わっていないチェックがある。次に確かめのワークフローが終わるのを待つ */
  wait: 'wait',
  /** 落ちたチェックがある。merge せず、コメントで書く */
  failed: 'failed',
  /** チェックはすべて通ったが、プラグインの版が main の版より新しくない。merge せず、コメントで書く */
  versionNotNewer: 'version-not-newer',
  /** merge する */
  merge: 'merge',
};

/** 終わった確かめのワークフローの実行（workflow_run）が、このリポジトリの engine-update/ のブランチの PR のものでなければ、そのわけ */
function runProblem(run, repo) {
  if (run.event !== 'pull_request') return `PR で動いた確かめでない（${run.event}）`;
  if (run.head_repository?.full_name !== repo) return 'このリポジトリのブランチの PR でない';
  if (!run.head_branch?.startsWith(text.BRANCH_PREFIX)) return `ブランチ（${run.head_branch}）が ${text.BRANCH_PREFIX} で始まらない`;
  return null;
}

/**
 * PR が merge する PR（ファイルの頭の説明）でなければ、そのわけ。
 * ブランチの名前は見ない（runProblem() が確かめ、PR はそのブランチの名前で探すので、PR のブランチの名前は同じになる）
 */
function pullProblem(pull, { repo, defaultBranch }) {
  if (pull.user?.login !== BOT_LOGIN) return `${BOT_LOGIN} が作った PR でない（${pull.user?.login}）`;
  if (!(pull.labels ?? []).some((label) => label.name === text.LABEL)) return `ラベル ${text.LABEL} が付いていない`;
  if (pull.head.repo?.full_name !== repo) return 'このリポジトリのブランチでない';
  if (pull.base.ref !== defaultBranch) return `${defaultBranch} に入れる PR でない（${pull.base.ref}）`;
  return null;
}

/**
 * 先頭のコミットのチェック（check run の並び）を、REQUIRED_CHECKS ごとに分ける。
 * { pending: 終わっていないか、まだないチェックの名前, failed: 終わって成功しなかったチェック（{ name, conclusion, url }） } を返す。
 * 同じ名前のチェックが 2 つ以上あれば（ジョブを動かし直したとき）、あとで作られたもの（id が大きいもの）を見る
 */
function classifyChecks(checkRuns) {
  const latest = new Map();
  for (const check of checkRuns) {
    if (!latest.has(check.name) || latest.get(check.name).id < check.id) latest.set(check.name, check);
  }
  const pending = [];
  const failed = [];
  for (const name of REQUIRED_CHECKS) {
    const check = latest.get(name);
    if (!check || check.status !== 'completed') pending.push(name);
    else if (check.conclusion !== 'success') failed.push({ name, conclusion: check.conclusion, url: check.html_url });
  }
  return { pending, failed };
}

/** ref（ブランチかコミット）の plugin.json のプラグインの版 */
async function pluginVersionAt(github, repo, ref) {
  const file = await github.get(`/repos/${repo}/contents/${PLUGIN_PATH}?ref=${encodeURIComponent(ref)}`);
  return JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')).version;
}

/** 版の 3 つ目の数を 1 つ上げた版（数字.数字.数字 でなければ null） */
function nextPatch(version) {
  const parts = parseVersion(version);
  return parts && `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

/**
 * 終わった確かめのワークフローの実行（run）について、その PR を merge するかを決める。GitHub は読むだけ。
 * { verdict: VERDICT のどれか, reason: ログに出すわけ, pull: { number, sha, branch }（PR が見つかったとき）, comment: 書くコメント（failed と
 * versionNotNewer のとき） } を返す
 */
async function decideMerge({ github, repo, defaultBranch, run }) {
  const skip = (reason, pull) => ({ verdict: VERDICT.skip, reason, pull });
  const problem = runProblem(run, repo);
  if (problem) return skip(problem);

  const [owner] = repo.split('/');
  const pulls = await github.getAll(`/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${run.head_branch}`)}&per_page=100`);
  if (pulls.length !== 1) return skip(`ブランチ ${run.head_branch} の開いている PR が ${pulls.length} 個ある（1 個のときだけ merge する）`);
  const [found] = pulls;
  const pull = { number: found.number, sha: found.head.sha, branch: found.head.ref };
  const notTarget = pullProblem(found, { repo, defaultBranch });
  if (notTarget) return skip(`PR #${pull.number} は自動で merge する PR でない（${notTarget}）`, pull);
  // 終わった確かめが、今の先頭のコミットのものでなければ、今の先頭の確かめが終わるのを待つ（そのときにまた動く）
  if (pull.sha !== run.head_sha) return skip(`PR #${pull.number} の先頭（${pull.sha}）が、終わった確かめのコミット（${run.head_sha}）と違う`, pull);

  const { check_runs: checkRuns } = await github.get(`/repos/${repo}/commits/${pull.sha}/check-runs?filter=latest&app_id=${ACTIONS_APP_ID}&per_page=100`);
  const { pending, failed } = classifyChecks(checkRuns);
  if (pending.length > 0) return { verdict: VERDICT.wait, reason: `PR #${pull.number}：終わっていないチェックがある（${pending.join('、')}）`, pull };
  if (failed.length > 0) {
    const names = failed.map((check) => `${check.name}（${check.conclusion}）`).join('、');
    return { verdict: VERDICT.failed, reason: `PR #${pull.number}：通らなかったチェックがある（${names}）`, pull, comment: text.checksFailedComment(pull.sha, failed) };
  }

  const [head, base] = [await pluginVersionAt(github, repo, pull.sha), await pluginVersionAt(github, repo, defaultBranch)];
  if (!isNewerVersion(head, base)) {
    return {
      verdict: VERDICT.versionNotNewer,
      reason: `PR #${pull.number}：プラグインの版（${head}）が ${defaultBranch} の版（${base}）より新しくない`,
      pull,
      comment: text.versionNotNewerComment(pull.sha, { head, base, next: nextPatch(base) }),
    };
  }
  return { verdict: VERDICT.merge, reason: `PR #${pull.number}：${REQUIRED_CHECKS.length} つのチェックがすべて通り、プラグインの版は ${base} から ${head} に上がる`, pull };
}

/** 同じ先頭のコミットについてまだ書いていなければ、PR にコメントを書く（GITHUB_TOKEN で）。書いたら true */
async function commentOnce(github, repo, { number, sha }, body) {
  const marker = text.mergeMarker(sha);
  const comments = await github.getAll(`/repos/${repo}/issues/${number}/comments?per_page=100`);
  if (comments.some((comment) => (comment.body ?? '').includes(marker))) return false;
  await github.post(`/repos/${repo}/issues/${number}/comments`, { body });
  return true;
}

/**
 * check が決めた PR（pull）を、App のトークン（app）で merge し、ブランチを消して、GITHUB_TOKEN（github）で engine-update を動かす。
 * 終了コードを返す（merge できなかったとき、ブランチを消せなかったとき、engine-update を動かせなかったときは 1。先頭が変わって
 * GitHub が merge を断ったときは 0。変わった先頭の確かめが終わったときに、また動くため）
 */
async function mergePull({ app, github, repo, defaultBranch, pull, log }) {
  try {
    await app.put(`/repos/${repo}/pulls/${pull.number}/merge`, { sha: pull.sha, merge_method: 'merge' });
  } catch (err) {
    if (err.status === 409) {
      log(`PR #${pull.number}：確かめたあとで先頭が変わったので、merge しない（${err.message}）。新しい先頭の確かめが終わったときに、また確かめる`);
      return 0;
    }
    const wrote = await commentOnce(github, repo, pull, text.mergeFailedComment(pull.sha, err.message));
    log(`::error title=engine-update-merge::PR #${pull.number} を merge できなかった（${err.message}）${wrote ? '。PR にコメントで書いた' : ''}`);
    return 1;
  }
  log(`PR #${pull.number} を merge した（先頭のコミット ${pull.sha}）`);
  let code = 0;
  try {
    await app.delete(`/repos/${repo}/git/refs/heads/${pull.branch}`);
    log(`ブランチ ${pull.branch} を消した`);
  } catch (err) {
    log(`::error title=engine-update-merge::ブランチ ${pull.branch} を消せなかった（${err.message}）。手で消す`);
    code = 1;
  }
  try {
    await github.post(`/repos/${repo}/actions/workflows/${ENGINE_UPDATE_WORKFLOW}/dispatches`, { ref: defaultBranch });
    log('engine-update を動かした（待っていたほかのエンジンの PR があれば、merge したあとの main から作る）');
  } catch (err) {
    log(`::error title=engine-update-merge::engine-update を動かせなかった（${err.message}）。待っていたほかのエンジンの PR は、次の決まった時刻に作る`);
    code = 1;
  }
  return code;
}

/** 足りない環境変数があれば失敗にする */
function required(env, name) {
  if (!env[name]) throw new Error(`環境変数 ${name} がない`);
  return env[name];
}

async function checkCommand(env, log) {
  const repo = required(env, 'GITHUB_REPOSITORY');
  const defaultBranch = required(env, 'DEFAULT_BRANCH');
  const { workflow_run: run } = JSON.parse(fs.readFileSync(required(env, 'GITHUB_EVENT_PATH'), 'utf8'));
  if (!run) throw new Error('workflow_run のイベントでない');
  const github = createGitHub({ token: env.GITHUB_TOKEN, apiUrl: env.GITHUB_API_URL || API_URL });

  log(`終わった確かめ：${run.name}（${run.conclusion}。ブランチ ${run.head_branch}、コミット ${run.head_sha}）`);
  const decision = await decideMerge({ github, repo, defaultBranch, run });
  log(decision.reason);
  if (decision.comment) {
    const wrote = await commentOnce(github, repo, decision.pull, decision.comment);
    log(wrote ? `PR #${decision.pull.number} に、merge しないわけをコメントで書いた` : `PR #${decision.pull.number} には、この先頭のコミットについて、もう書いてある`);
  }
  if (decision.verdict === VERDICT.merge && env.GITHUB_OUTPUT) {
    const { number, sha, branch } = decision.pull;
    fs.appendFileSync(env.GITHUB_OUTPUT, `merge=true\nnumber=${number}\nsha=${sha}\nbranch=${branch}\n`);
  }
  return 0;
}

async function mergeCommand(env, log) {
  const repo = required(env, 'GITHUB_REPOSITORY');
  const apiUrl = env.GITHUB_API_URL || API_URL;
  const pull = { number: Number(required(env, 'PR_NUMBER')), sha: required(env, 'HEAD_SHA'), branch: required(env, 'HEAD_BRANCH') };
  const app = createGitHub({ token: required(env, 'APP_TOKEN'), apiUrl });
  const github = createGitHub({ token: env.GITHUB_TOKEN, apiUrl });
  return mergePull({ app, github, repo, defaultBranch: required(env, 'DEFAULT_BRANCH'), pull, log });
}

const COMMANDS = { check: checkCommand, merge: mergeCommand };

/** 入り口。終了コードを返す（失敗は ::error を出して 1） */
async function main(argv, env = process.env, log = console.log) {
  try {
    const { positionals } = parseArgs({ args: argv, allowPositionals: true, options: {} });
    const command = Object.hasOwn(COMMANDS, positionals[0] ?? '') ? COMMANDS[positionals[0]] : null;
    if (!command || positionals.length !== 1) throw new Error(`使い方：auto-merge.js check|merge（受け取ったもの：${argv.join(' ')}）`);
    return await command(env, log);
  } catch (err) {
    log(`::error title=engine-update-merge::${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main, decideMerge, mergePull, classifyChecks, commentOnce, REQUIRED_CHECKS, BOT_LOGIN, ACTIONS_APP_ID, VERDICT };
