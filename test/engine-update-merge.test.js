/**
 * engine-update が作った自動の PR を、確かめがすべて通ったら merge する仕組み（.github/scripts/engine-update/auto-merge.js。issue #52）のテスト
 *
 * 本物の GitHub にはつながない。API は偽の GitHub の API（fixtures/fake-github-api.js）が返す。
 * プラグインの版は、本物の .claude-plugin/plugin.json の版から作る（テストに版を書くと、版を上げたときに落ちるため。issue #54 と同じ考え）。
 * .github/scripts/ は、カバレッジ（npm run test:coverage）では測らない（わけは test/measured-files.test.js）。
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く。test/helpers.js）。
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, describe } = require('node:test');
const { findEngine } = require('../scripts/engines/catalog');
const { startFakeGitHubApi } = require('./fixtures/fake-github-api');
const { makeWorkDir, lookup, newerVersion, unparsableVersion } = require('./helpers');

const SCRIPTS = path.join(__dirname, '..', '.github', 'scripts', 'engine-update');
const { main, decideMerge, mergePull, classifyChecks, commentOnce, REQUIRED_CHECKS, BOT_LOGIN, ACTIONS_APP_ID, VERDICT } = require(path.join(SCRIPTS, 'auto-merge'));
const { PLUGIN_PATH } = require(path.join(SCRIPTS, 'decide'));
const { createGitHub } = require(path.join(SCRIPTS, 'github'));
const text = require(path.join(SCRIPTS, 'text'));

const REPO = 'mg1986jp/claude-voice-reply';
const ROOT = path.join(__dirname, '..');
const WORKFLOW_TOKEN = 'workflow-token';
const APP_TOKEN = 'app-token';
/** PR の先頭のコミットと、ほかのコミット（40 桁の 16 進数） */
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98';
const AIVIS = findEngine('aivisspeech');
const BRANCH = text.branchFor(AIVIS.name, newerVersion(AIVIS.version));
const PLUGIN_JSON = fs.readFileSync(path.join(ROOT, PLUGIN_PATH), 'utf8');
/** main のプラグインの版と、自動の PR が上げた版 */
const PLUGIN_VERSION = JSON.parse(PLUGIN_JSON).version;
const NEXT_PLUGIN_VERSION = newerVersion(PLUGIN_VERSION);

/** プラグインの版が version の plugin.json */
const pluginAt = (version) => PLUGIN_JSON.replace(`"version": "${PLUGIN_VERSION}"`, `"version": "${version}"`);

/** engine-update が作った自動の PR（偽の GitHub の API に入れる形）。overrides で項目を変える */
const botPull = (overrides = {}) => ({
  number: 7,
  state: 'open',
  title: `エンジンの表の ${AIVIS.displayName} を上げる`,
  body: '',
  user: { login: BOT_LOGIN, type: 'Bot' },
  labels: [{ name: text.LABEL }],
  head: { ref: BRANCH, sha: HEAD_SHA, repo: { full_name: REPO } },
  base: { ref: 'main' },
  ...overrides,
});

/** チェックのジョブの URL */
const jobUrl = (id) => `https://github.com/${REPO}/actions/runs/1/job/${id}`;

/**
 * REQUIRED_CHECKS のチェック（GitHub Actions のもの）。conclusions と statuses は名前ごとの結果と状態（書かなければ success と completed）、
 * omit は除くチェックの名前
 */
function checksFor({ conclusions = {}, statuses = {}, omit = [] } = {}) {
  return REQUIRED_CHECKS.map((name, i) => ({
    id: 100 + i,
    name,
    status: lookup(statuses, name, 'completed'),
    conclusion: lookup(conclusions, name, 'success'),
    html_url: jobUrl(100 + i),
    app: { id: ACTIONS_APP_ID },
  })).filter((check) => !omit.includes(check.name));
}

/** 終わった確かめのワークフローの実行（workflow_run のイベントの workflow_run） */
const runFor = (overrides = {}) => ({
  name: 'real-engine',
  event: 'pull_request',
  conclusion: 'success',
  head_branch: BRANCH,
  head_sha: HEAD_SHA,
  head_repository: { full_name: REPO },
  ...overrides,
});

/**
 * 偽の GitHub の API を立てる。書かなければ、自動の PR が 1 つあり、チェックがすべて通り、PR のプラグインの版が main より新しい
 */
async function startApi(t, { pulls = [botPull()], checks = checksFor(), headPlugin = NEXT_PLUGIN_VERSION, basePlugin = PLUGIN_VERSION, refs = [BRANCH], comments = [], failures = {} } = {}) {
  const api = await startFakeGitHubApi(t, {
    pulls,
    refs,
    comments,
    failures,
    checkRuns: { [HEAD_SHA]: checks },
    contents: { [`${PLUGIN_PATH}@${HEAD_SHA}`]: pluginAt(headPlugin), [`${PLUGIN_PATH}@main`]: pluginAt(basePlugin) },
  });
  const github = createGitHub({ token: WORKFLOW_TOKEN, apiUrl: api.url });
  const app = createGitHub({ token: APP_TOKEN, apiUrl: api.url });
  return { api, github, app };
}

const decideFor = (github, run = runFor()) => decideMerge({ github, repo: REPO, defaultBranch: 'main', run });
const writes = (api) => api.requests.filter((request) => request.method !== 'GET');
const PULL = { number: 7, sha: HEAD_SHA, branch: BRANCH };

/** ログを集める */
const collect = () => {
  const lines = [];
  const log = (line) => lines.push(...String(line).split('\n'));
  log.lines = lines;
  return log;
};

describe('merge するかの決め方（decideMerge）', () => {
  test('待つチェックが今の先頭ですべて通り、プラグインの版が main より新しければ、merge すると決める。GitHub には何も書かない', async (t) => {
    const { api, github } = await startApi(t);
    const decision = await decideFor(github);
    assert.deepEqual(decision, { verdict: VERDICT.merge, reason: `PR #7：${REQUIRED_CHECKS.length} つのチェックがすべて通り、プラグインの版は ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION} に上がる`, pull: PULL });
    assert.deepEqual(writes(api), []);
    // PR はブランチの名前で探し、チェックは GitHub Actions のものの新しいものだけを読み、plugin.json は PR の先頭と main で読む
    const reads = api.requests.map((request) => [request.path, request.query]);
    assert.deepEqual(reads, [
      [`/repos/${REPO}/pulls`, { state: 'open', head: `mg1986jp:${BRANCH}`, per_page: '100' }],
      [`/repos/${REPO}/commits/${HEAD_SHA}/check-runs`, { filter: 'latest', app_id: String(ACTIONS_APP_ID), per_page: '100' }],
      [`/repos/${REPO}/contents/${PLUGIN_PATH}`, { ref: HEAD_SHA }],
      [`/repos/${REPO}/contents/${PLUGIN_PATH}`, { ref: 'main' }],
    ]);
    assert.ok(api.requests.every((request) => request.token === WORKFLOW_TOKEN));
  });

  test('終わった確かめが、このリポジトリの engine-update/ のブランチの PR のものでなければ、PR を探さずに何もしない', async (t) => {
    const { api, github } = await startApi(t);
    // [説明, 変える項目, わけ]
    const cases = [
      ['main への push で動いた確かめ', { event: 'push', head_branch: 'main' }, 'PR で動いた確かめでない（push）'],
      ['フォークの PR', { head_repository: { full_name: 'someone/claude-voice-reply' } }, 'このリポジトリのブランチの PR でない'],
      ['リポジトリがない', { head_repository: null }, 'このリポジトリのブランチの PR でない'],
      ['engine-update/ でないブランチ', { head_branch: 'feature/engine-update' }, 'ブランチ（feature/engine-update）が engine-update/ で始まらない'],
      ['ブランチがない', { head_branch: null }, 'ブランチ（null）が engine-update/ で始まらない'],
    ];
    for (const [label, overrides, reason] of cases) {
      assert.deepEqual(await decideFor(github, runFor(overrides)), { verdict: VERDICT.skip, reason, pull: undefined }, label);
    }
    assert.deepEqual(api.requests, []);
  });

  test('ブランチの開いている PR が 1 つでなければ、何もしない（閉じた PR は数えない）', async (t) => {
    // [説明, PR, 数]
    const cases = [
      ['PR がない', [], 0],
      ['閉じた PR だけ', [botPull({ state: 'closed' })], 0],
      ['同じブランチの開いている PR が 2 つ', [botPull(), botPull({ number: 8 })], 2],
    ];
    for (const [label, pulls, count] of cases) {
      const { api, github } = await startApi(t, { pulls });
      const decision = await decideFor(github);
      assert.deepEqual([decision.verdict, decision.reason], [VERDICT.skip, `ブランチ ${BRANCH} の開いている PR が ${count} 個ある（1 個のときだけ merge する）`], label);
      assert.equal(api.requests.length, 1, label);
    }
  });

  test('自動で merge する PR でなければ、何もしない（作った人、ラベル、ブランチのあるリポジトリ、入れる先）', async (t) => {
    // [説明, PR の変える項目, わけ]
    const cases = [
      ['人が作った PR', { user: { login: 'someone', type: 'User' } }, `${BOT_LOGIN} が作った PR でない（someone）`],
      ['作った人がない', { user: null }, `${BOT_LOGIN} が作った PR でない（undefined）`],
      ['ラベルがない', { labels: [] }, `ラベル ${text.LABEL} が付いていない`],
      ['ほかのラベルだけ', { labels: [{ name: 'bug' }] }, `ラベル ${text.LABEL} が付いていない`],
      ['ラベルの並びがない', { labels: undefined }, `ラベル ${text.LABEL} が付いていない`],
      ['同じオーナーのほかのリポジトリのブランチ', { head: { ref: BRANCH, sha: HEAD_SHA, repo: { full_name: 'mg1986jp/other' } } }, 'このリポジトリのブランチでない'],
      ['main でないブランチに入れる', { base: { ref: 'develop' } }, 'main に入れる PR でない（develop）'],
    ];
    for (const [label, overrides, reason] of cases) {
      const { api, github } = await startApi(t, { pulls: [botPull(overrides)] });
      assert.deepEqual(await decideFor(github), { verdict: VERDICT.skip, reason: `PR #7 は自動で merge する PR でない（${reason}）`, pull: PULL }, label);
      assert.equal(api.requests.length, 1, label);
    }
  });

  test('終わった確かめのコミットが PR の今の先頭でなければ、チェックを読まずに何もしない（今の先頭の確かめが終わるのを待つ）', async (t) => {
    const { api, github } = await startApi(t);
    const decision = await decideFor(github, runFor({ head_sha: OTHER_SHA }));
    assert.deepEqual(decision, { verdict: VERDICT.skip, reason: `PR #7 の先頭（${HEAD_SHA}）が、終わった確かめのコミット（${OTHER_SHA}）と違う`, pull: PULL });
    assert.equal(api.requests.length, 1);
  });

  test('待つチェックのうち、終わっていないチェックか、まだないチェックがあれば、何もせずに待つ（落ちたチェックがあっても、すべて終わるまで書かない）', async (t) => {
    const [first, , third] = REQUIRED_CHECKS;
    const last = REQUIRED_CHECKS.at(-1);
    const otherApp = { ...checksFor().at(-1), id: 999, app: { id: ACTIONS_APP_ID + 1 } };
    // [説明, チェック, 待つチェック]
    const cases = [
      ['1 つまだない', checksFor({ omit: [last] }), [last]],
      ['1 つ動いている', checksFor({ statuses: { [first]: 'in_progress' }, conclusions: { [first]: null } }), [first]],
      ['1 つ待っていて、1 つ落ちた', checksFor({ statuses: { [first]: 'queued' }, conclusions: { [first]: null, [third]: 'failure' } }), [first]],
      ['同じ名前のチェックが、ほかの App のものしかない', [...checksFor({ omit: [last] }), otherApp], [last]],
      ['チェックが 1 つもない', [], REQUIRED_CHECKS],
    ];
    for (const [label, checks, pending] of cases) {
      const { api, github } = await startApi(t, { checks });
      assert.deepEqual(await decideFor(github), { verdict: VERDICT.wait, reason: `PR #7：終わっていないチェックがある（${pending.join('、')}）`, pull: PULL }, label);
      assert.deepEqual(writes(api), [], label);
    }
  });

  test('ジョブを動かし直したときは、同じ名前のチェックのうち、あとで作られたもの（id が大きいもの）を見る（並びの順に頼らない）', () => {
    const [name] = REQUIRED_CHECKS;
    const rest = checksFor({ omit: [name] });
    const failed = { id: 1, name, status: 'completed', conclusion: 'failure', html_url: jobUrl(1) };
    const passed = { id: 500, name, status: 'completed', conclusion: 'success', html_url: jobUrl(500) };
    assert.deepEqual(classifyChecks([failed, passed, ...rest]), { pending: [], failed: [] });
    assert.deepEqual(classifyChecks([passed, failed, ...rest]), { pending: [], failed: [] });
    const rerunFailed = { ...failed, id: 600, html_url: jobUrl(600) };
    assert.deepEqual(classifyChecks([rerunFailed, passed, ...rest]), { pending: [], failed: [{ name, conclusion: 'failure', url: jobUrl(600) }] });
    const rerunning = { id: 700, name, status: 'in_progress', conclusion: null };
    assert.deepEqual(classifyChecks([passed, rerunning, ...rest]), { pending: [name], failed: [] });
  });

  test('待つチェックがすべて終わって、成功でないものがあれば、merge せず、落ちたチェックの表をコメントにする（通ったチェックは載せない。GitHub には書かない）', async (t) => {
    const unsuccessful = ['failure', 'timed_out', 'cancelled', 'neutral', 'skipped', 'action_required', 'stale', 'startup_failure'];
    const checks = REQUIRED_CHECKS.slice(0, unsuccessful.length);
    assert.ok(checks.length < REQUIRED_CHECKS.length, '通ったチェックもある');
    const conclusions = Object.fromEntries(unsuccessful.map((conclusion, i) => [checks[i], conclusion]));
    const { api, github } = await startApi(t, { checks: checksFor({ conclusions }) });
    const decision = await decideFor(github);
    assert.equal(decision.verdict, VERDICT.failed);
    assert.equal(decision.reason, `PR #7：通らなかったチェックがある（${checks.map((name) => `${name}（${conclusions[name]}）`).join('、')}）`);
    assert.deepEqual(decision.pull, PULL);
    const names = ['失敗', '時間切れ', '止められた', '成功でも失敗でもない', '飛ばされた', '承認待ち', '古くなった', 'startup_failure'];
    const rows = checks.map((name, i) => `| [${name}](${jobUrl(100 + i)}) | ${names[i]} |`);
    const failed = checks.map((name, i) => ({ name, conclusion: conclusions[name], url: jobUrl(100 + i) }));
    assert.equal(decision.comment, text.checksFailedComment(HEAD_SHA, failed));
    assert.ok(decision.comment.startsWith(`先頭のコミット ${HEAD_SHA.slice(0, 7)} で、次の確かめが通らなかったので、自動では merge しない。\n\n| 確かめ | 結果 |\n| :- | :- |\n${rows.join('\n')}\n\n`));
    assert.ok(decision.comment.includes('落ちたジョブを動かし直す（Actions の画面の「Re-run failed jobs」）'));
    assert.ok(decision.comment.endsWith(`${text.mergeMarker(HEAD_SHA)}\n`));
    assert.deepEqual(writes(api), []);
  });

  test('プラグインの版が main の版より新しくなければ、merge せず、上げる版をコメントで案内する（main の版が読めなければ、新しくすると案内する）', async (t) => {
    const next = newerVersion(PLUGIN_VERSION);
    const fallback = '`.claude-plugin/plugin.json` の版を main の版より新しくするコミット';
    // [説明, PR の版, main の版, 案内の文]
    const cases = [
      ['同じ版（PR を作ったあとで、main で同じ版に上がった）', PLUGIN_VERSION, PLUGIN_VERSION, `\`.claude-plugin/plugin.json\` の版を ${next} にするコミット`],
      ['PR の版のほうが古い', PLUGIN_VERSION, NEXT_PLUGIN_VERSION, `\`.claude-plugin/plugin.json\` の版を ${newerVersion(NEXT_PLUGIN_VERSION)} にするコミット`],
      ['PR の版が比べられない', unparsableVersion(NEXT_PLUGIN_VERSION), PLUGIN_VERSION, `\`.claude-plugin/plugin.json\` の版を ${next} にするコミット`],
      ['main の版が比べられない', NEXT_PLUGIN_VERSION, unparsableVersion(PLUGIN_VERSION), fallback],
    ];
    for (const [label, head, base, fix] of cases) {
      const { api, github } = await startApi(t, { headPlugin: head, basePlugin: base });
      const decision = await decideFor(github);
      assert.deepEqual([decision.verdict, decision.reason], [VERDICT.versionNotNewer, `PR #7：プラグインの版（${head}）が main の版（${base}）より新しくない`], label);
      assert.ok(decision.comment.startsWith(`先頭のコミット ${HEAD_SHA.slice(0, 7)} の確かめはすべて通ったが、この PR のプラグインの版（${head}）が、main のプラグインの版（${base}）より新しくないので、自動では merge しない。`), label);
      assert.ok(decision.comment.includes(`${fix}をこの PR に足すと、確かめがまた動き、すべて通れば merge する。`), label);
      assert.ok(decision.comment.endsWith(`${text.mergeMarker(HEAD_SHA)}\n`), label);
      assert.deepEqual(writes(api), [], label);
    }
  });
});

describe('コメントの書き方（commentOnce）', () => {
  test('同じ先頭のコミットについて、まだ書いていなければ書き、書いてあれば書かない（ほかの人が書いた印も数え、ほかの PR の印は数えない）。先頭が変われば、また書く', async (t) => {
    const comments = [
      { number: 7, body: 'ほかのコメント' },
      { number: 7, body: null },
      { number: 8, body: text.mergeMarker(HEAD_SHA) },
      { number: 7, body: '（前のコメント）' },
    ];
    const { api, github } = await startApi(t, { comments });
    assert.equal(await commentOnce(github, REPO, PULL, `本文\n\n${text.mergeMarker(HEAD_SHA)}\n`), true);
    assert.deepEqual(api.state.comments.at(-1), { number: 7, body: `本文\n\n${text.mergeMarker(HEAD_SHA)}\n` });
    assert.equal(await commentOnce(github, REPO, PULL, `もう一度\n\n${text.mergeMarker(HEAD_SHA)}\n`), false);
    assert.equal(await commentOnce(github, REPO, { ...PULL, sha: OTHER_SHA }, `新しい先頭\n\n${text.mergeMarker(OTHER_SHA)}\n`), true);
    assert.deepEqual(writes(api).map((request) => [request.method, request.path, request.token]), [
      ['POST', `/repos/${REPO}/issues/7/comments`, WORKFLOW_TOKEN],
      ['POST', `/repos/${REPO}/issues/7/comments`, WORKFLOW_TOKEN],
    ]);
    // コメントの一覧は、続きのページもたどって探す（偽の API は 2 つずつ返す）
    assert.ok(api.requests.some((request) => request.method === 'GET' && request.query.page === '2'));
  });
});

describe('merge の仕方（mergePull）', () => {
  test('App のトークンで、確かめた先頭のコミットを sha に付けて merge コミットの方法で merge し、ブランチを消して、GITHUB_TOKEN で engine-update を動かす', async (t) => {
    const { api, github, app } = await startApi(t);
    const log = collect();
    assert.equal(await mergePull({ app, github, repo: REPO, defaultBranch: 'main', pull: PULL, log }), 0);
    assert.deepEqual(writes(api).map((request) => [request.method, request.path, request.token, request.body]), [
      ['PUT', `/repos/${REPO}/pulls/7/merge`, APP_TOKEN, { sha: HEAD_SHA, merge_method: 'merge' }],
      ['DELETE', `/repos/${REPO}/git/refs/heads/${BRANCH}`, APP_TOKEN, null],
      ['POST', `/repos/${REPO}/actions/workflows/engine-update.yml/dispatches`, WORKFLOW_TOKEN, { ref: 'main' }],
    ]);
    assert.deepEqual(api.state.merges, [{ number: 7, sha: HEAD_SHA, merge_method: 'merge' }]);
    assert.deepEqual(api.state.refs, []);
    assert.deepEqual(api.state.dispatches, [{ workflow: 'engine-update.yml', ref: 'main' }]);
    assert.deepEqual(log.lines, [
      `PR #7 を merge した（先頭のコミット ${HEAD_SHA}）`,
      `ブランチ ${BRANCH} を消した`,
      'engine-update を動かした（待っていたほかのエンジンの PR があれば、merge したあとの main から作る）',
    ]);
  });

  test('確かめたあとで先頭が変わり、GitHub が merge を断ったとき（409）は、コメントを書かず、ブランチも消さずに 0 を返す', async (t) => {
    const { api, github, app } = await startApi(t, { failures: { [`PUT /repos/${REPO}/pulls/7/merge`]: 409 } });
    const log = collect();
    assert.equal(await mergePull({ app, github, repo: REPO, defaultBranch: 'main', pull: PULL, log }), 0);
    assert.deepEqual(writes(api).map((request) => request.method), ['PUT']);
    assert.deepEqual(log.lines, [
      `PR #7：確かめたあとで先頭が変わったので、merge しない（GitHub の API（PUT /repos/${REPO}/pulls/7/merge）が 409 を返した：injected failure）。新しい先頭の確かめが終わったときに、また確かめる`,
    ]);
  });

  test('merge できなかったとき（405 など）は、わけをコメントで書いて 1 を返す。同じ先頭のコミットでは 2 回書かない。ブランチは消さず、engine-update も動かさない', async (t) => {
    const { api, github, app } = await startApi(t, { failures: { [`PUT /repos/${REPO}/pulls/7/merge`]: 405 } });
    const message = `GitHub の API（PUT /repos/${REPO}/pulls/7/merge）が 405 を返した：injected failure`;
    const first = collect();
    assert.equal(await mergePull({ app, github, repo: REPO, defaultBranch: 'main', pull: PULL, log: first }), 1);
    assert.deepEqual(first.lines, [`::error title=engine-update-merge::PR #7 を merge できなかった（${message}）。PR にコメントで書いた`]);
    const second = collect();
    assert.equal(await mergePull({ app, github, repo: REPO, defaultBranch: 'main', pull: PULL, log: second }), 1);
    assert.deepEqual(second.lines, [`::error title=engine-update-merge::PR #7 を merge できなかった（${message}）`]);
    assert.deepEqual(api.state.comments, [{ number: 7, body: text.mergeFailedComment(HEAD_SHA, message) }]);
    assert.ok(api.state.comments[0].body.includes('main とぶつかっているときは、PR の画面の「Resolve conflicts」で直す。'));
    assert.deepEqual([api.state.refs, api.state.dispatches], [[BRANCH], []]);
    assert.ok(writes(api).filter((request) => request.method === 'POST').every((request) => request.token === WORKFLOW_TOKEN));
  });

  test('ブランチを消せなくても、engine-update は動かして 1 を返す。engine-update を動かせなくても、1 を返す', async (t) => {
    // [説明, 偽の API の用意, 出るはずの ::error, 動かした数]
    const cases = [
      ['ブランチがもうない', { refs: [] }, `::error title=engine-update-merge::ブランチ ${BRANCH} を消せなかった（GitHub の API（DELETE /repos/${REPO}/git/refs/heads/${BRANCH}）が 422 を返した：Reference does not exist）。手で消す`, 1],
      [
        'engine-update を動かせない',
        { failures: { [`POST /repos/${REPO}/actions/workflows/engine-update.yml/dispatches`]: 403 } },
        `::error title=engine-update-merge::engine-update を動かせなかった（GitHub の API（POST /repos/${REPO}/actions/workflows/engine-update.yml/dispatches）が 403 を返した：injected failure）。待っていたほかのエンジンの PR は、次の決まった時刻に作る`,
        0,
      ],
    ];
    for (const [label, setup, error, dispatched] of cases) {
      const { api, github, app } = await startApi(t, setup);
      const log = collect();
      assert.equal(await mergePull({ app, github, repo: REPO, defaultBranch: 'main', pull: PULL, log }), 1, label);
      assert.deepEqual(api.state.merges.length, 1, label);
      assert.ok(log.lines.includes(error), label);
      assert.equal(api.state.dispatches.length, dispatched, label);
    }
  });
});

describe('入り口（auto-merge.js の main）', () => {
  /** 入り口に渡す環境変数（偽の GitHub の API につなぐ）。イベントの JSON は dir に書く */
  function envFor(api, dir, { event = { action: 'completed', workflow_run: runFor() }, ...extra } = {}) {
    const eventPath = path.join(dir, 'event.json');
    fs.writeFileSync(eventPath, JSON.stringify(event));
    return {
      GITHUB_REPOSITORY: REPO,
      DEFAULT_BRANCH: 'main',
      GITHUB_TOKEN: WORKFLOW_TOKEN,
      GITHUB_API_URL: api.url,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: path.join(dir, 'output'),
      ...extra,
    };
  }
  const startLine = `終わった確かめ：real-engine（success。ブランチ ${BRANCH}、コミット ${HEAD_SHA}）`;

  test('check：merge すると決めたら、出力に merge=true と、PR の番号・先頭のコミット・ブランチを書く。GitHub には何も書かない', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startApi(t);
    const log = collect();
    assert.equal(await main(['check'], envFor(api, dir), log), 0);
    assert.deepEqual(log.lines, [startLine, `PR #7：${REQUIRED_CHECKS.length} つのチェックがすべて通り、プラグインの版は ${PLUGIN_VERSION} から ${NEXT_PLUGIN_VERSION} に上がる`]);
    assert.equal(fs.readFileSync(path.join(dir, 'output'), 'utf8'), `merge=true\nnumber=7\nsha=${HEAD_SHA}\nbranch=${BRANCH}\n`);
    assert.deepEqual(writes(api), []);
    // 出力の環境変数がなければ、書かない
    const quiet = makeWorkDir(t);
    assert.equal(await main(['check'], { ...envFor(api, quiet), GITHUB_OUTPUT: '' }, () => {}), 0);
    assert.deepEqual(fs.readdirSync(quiet), ['event.json']);
  });

  test('check：merge しないと決めたら、わけをコメントで書き（同じ先頭のコミットでは 1 回だけ）、出力は書かずに 0 を返す', async (t) => {
    const dir = makeWorkDir(t);
    const [failedName] = REQUIRED_CHECKS;
    const { api } = await startApi(t, { checks: checksFor({ conclusions: { [failedName]: 'failure' } }) });
    const first = collect();
    assert.equal(await main(['check'], envFor(api, dir), first), 0);
    assert.deepEqual(first.lines, [startLine, `PR #7：通らなかったチェックがある（${failedName}（failure））`, 'PR #7 に、merge しないわけをコメントで書いた']);
    const second = collect();
    assert.equal(await main(['check'], envFor(api, dir, { event: { workflow_run: runFor({ name: 'test' }) } }), second), 0);
    assert.deepEqual(second.lines.slice(1), [`PR #7：通らなかったチェックがある（${failedName}（failure））`, 'PR #7 には、この先頭のコミットについて、もう書いてある']);
    assert.deepEqual(api.state.comments, [{ number: 7, body: text.checksFailedComment(HEAD_SHA, [{ name: failedName, conclusion: 'failure', url: jobUrl(100) }]) }]);
    assert.deepEqual(fs.readdirSync(dir), ['event.json']);
  });

  test('check：待つときと、何もしないときは、コメントも出力も書かずに 0 を返す', async (t) => {
    // [説明, 偽の API の用意, イベントの workflow_run, ログの 2 行目]
    const cases = [
      ['待つ', { checks: checksFor({ omit: [REQUIRED_CHECKS[0]] }) }, runFor(), `PR #7：終わっていないチェックがある（${REQUIRED_CHECKS[0]}）`],
      ['自動の PR でない', { pulls: [botPull({ labels: [] })] }, runFor(), `PR #7 は自動で merge する PR でない（ラベル ${text.LABEL} が付いていない）`],
      ['main への push', {}, runFor({ event: 'push', head_branch: 'main' }), 'PR で動いた確かめでない（push）'],
    ];
    for (const [label, setup, run, reason] of cases) {
      const dir = makeWorkDir(t);
      const { api } = await startApi(t, setup);
      const log = collect();
      assert.equal(await main(['check'], envFor(api, dir, { event: { workflow_run: run } }), log), 0, label);
      assert.equal(log.lines[1], reason, label);
      assert.deepEqual(writes(api), [], label);
      assert.deepEqual(fs.readdirSync(dir), ['event.json'], label);
    }
  });

  test('merge：環境変数の PR を、App のトークンで merge する', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startApi(t);
    const env = envFor(api, dir, { APP_TOKEN, PR_NUMBER: '7', HEAD_SHA, HEAD_BRANCH: BRANCH });
    const log = collect();
    assert.equal(await main(['merge'], env, log), 0);
    assert.deepEqual(api.state.merges, [{ number: 7, sha: HEAD_SHA, merge_method: 'merge' }]);
    assert.equal(api.requests.find((request) => request.method === 'PUT').token, APP_TOKEN);
    assert.equal(log.lines[0], `PR #7 を merge した（先頭のコミット ${HEAD_SHA}）`);
  });

  test('使い方が違うとき、環境変数が足りないとき、イベントが workflow_run でないとき、GitHub の API が失敗したときは、::error を出して 1 を返す', async (t) => {
    const dir = makeWorkDir(t);
    const { api } = await startApi(t, { basePlugin: PLUGIN_VERSION });
    const env = envFor(api, dir);
    const mergeEnv = { ...env, APP_TOKEN, PR_NUMBER: '7', HEAD_SHA, HEAD_BRANCH: BRANCH };
    const noPlugin = await startFakeGitHubApi(t, { pulls: [botPull()], checkRuns: { [HEAD_SHA]: checksFor() } });
    const noEvent = makeWorkDir(t);
    // [引数, 環境変数, ::error の文]
    const cases = [
      [[], env, /使い方：auto-merge\.js check\|merge（受け取ったもの：）/],
      [['toString'], env, /使い方：/],
      [['check', 'merge'], env, /使い方：/],
      [['check', '--plan', 'x'], env, /Unknown option '--plan'/],
      [['check'], { ...env, GITHUB_REPOSITORY: '' }, /環境変数 GITHUB_REPOSITORY がない/],
      [['check'], { ...env, DEFAULT_BRANCH: '' }, /環境変数 DEFAULT_BRANCH がない/],
      [['check'], { ...env, GITHUB_EVENT_PATH: '' }, /環境変数 GITHUB_EVENT_PATH がない/],
      [['check'], envFor(api, noEvent, { event: { action: 'opened' } }), /workflow_run のイベントでない/],
      [['check'], { ...env, GITHUB_API_URL: noPlugin.url }, new RegExp(`GitHub の API（GET /repos/${REPO}/contents/\\.claude-plugin/plugin\\.json\\?ref=${HEAD_SHA}）が 404 を返した`)],
      [['merge'], { ...mergeEnv, APP_TOKEN: '' }, /環境変数 APP_TOKEN がない/],
      [['merge'], { ...mergeEnv, PR_NUMBER: '' }, /環境変数 PR_NUMBER がない/],
      [['merge'], { ...mergeEnv, HEAD_SHA: '' }, /環境変数 HEAD_SHA がない/],
      [['merge'], { ...mergeEnv, HEAD_BRANCH: '' }, /環境変数 HEAD_BRANCH がない/],
      [['merge'], { ...mergeEnv, DEFAULT_BRANCH: '' }, /環境変数 DEFAULT_BRANCH がない/],
    ];
    for (const [argv, caseEnv, message] of cases) {
      const log = collect();
      assert.equal(await main(argv, caseEnv, log), 1, `${argv.join(' ')} ${message.source}`);
      assert.match(log.lines.join('\n'), new RegExp(`::error title=engine-update-merge::${message.source}`), `${argv.join(' ')} ${message.source}`);
    }
    assert.deepEqual(writes(api), []);
  });
});

describe('確かめのワークフローとの合わせ', () => {
  /** ワークフローのファイルを読む（Windows の git が CRLF にして取り出しても、LF にそろえて読む） */
  const workflow = (name) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8').replaceAll('\r\n', '\n');
  /** 「key: [a, b]」の並び */
  const listOf = (source, key) => new RegExp(`^\\s+${key}: \\[([^\\]]*)\\]$`, 'm').exec(source)[1].split(',').map((item) => item.trim());
  /** matrix の include の項目（{ os, engine, ... } の並び。コメントの行は除く） */
  function includeOf(source) {
    const block = /\n\s+include:\n([\s\S]*?)\n\s+steps:/.exec(source)[1];
    const lines = block.split('\n').filter((line) => !line.trim().startsWith('#'));
    return lines
      .join('\n')
      .split(/\n?\s+- /)
      .filter((entry) => entry.trim() !== '')
      .map((entry) => Object.fromEntries([...entry.matchAll(/(\w+): (\S+)/g)].map(([, key, value]) => [key, value])));
  }
  /** ファイルの頭の「name: （名前）」 */
  const nameOf = (source) => /^name: (\S+)$/m.exec(source)[1];

  /** ジョブの「name: （名前）」（すべて。書いてある順） */
  const jobNamesOf = (source) => [...source.matchAll(/^ {4}name: (.+)$/gm)].map(([, name]) => name);

  test('REQUIRED_CHECKS は、test.yml と real-engine.yml の、すべてのジョブの名前と matrix から作った名前と同じ', () => {
    const tests = workflow('test.yml');
    assert.deepEqual(jobNamesOf(tests), ['test-coverage (${{ matrix.os }})', 'test-voice-pane']);
    const testChecks = [...includeOf(tests).map((entry) => `test-coverage (${entry.os})`), 'test-voice-pane'];
    const real = workflow('real-engine.yml');
    assert.deepEqual(jobNamesOf(real), ['real-engine (${{ matrix.os }}, ${{ matrix.engine }})']);
    const crossed = listOf(real, 'os').flatMap((os) => listOf(real, 'engine').map((engine) => `real-engine (${os}, ${engine})`));
    const added = includeOf(real).filter((entry) => Object.hasOwn(entry, 'engine')).map((entry) => `real-engine (${entry.os}, ${entry.engine})`);
    const expected = [...testChecks, ...crossed, ...added];
    assert.equal(expected.length, 9);
    assert.deepEqual([...REQUIRED_CHECKS].sort(), expected.sort());

    // PR の本文とコメントに出す数も合っている
    const count = (job) => REQUIRED_CHECKS.filter((name) => name.startsWith(`${job} (`)).length;
    const summary = `確かめ（test-coverage の ${count('test-coverage')} つ、test-voice-pane、real-engine の ${count('real-engine')} つ）がすべて通ると、`;
    assert.ok(text.checksFailedComment(HEAD_SHA, []).includes(summary));
  });

  test('engine-update-merge.yml は、test と real-engine のワークフロー（name:）が終わったときに、engine-update/ のブランチでだけ動く', () => {
    const merge = workflow('engine-update-merge.yml');
    const listed = /\n {4}workflows:\n((?: {6}- .+\n)+)/.exec(merge)[1].split('\n').filter(Boolean).map((line) => line.replace(/^\s+- /, ''));
    assert.deepEqual(listed, [nameOf(workflow('test.yml')), nameOf(workflow('real-engine.yml'))]);
    assert.ok(merge.includes(`\n    types:\n      - completed\n`));
    assert.ok(merge.includes(`\n    branches:\n      - '${text.BRANCH_PREFIX}**'\n`));
    // merge は App のトークン、engine-update を動かすのは GITHUB_TOKEN（actions: write）
    assert.ok(merge.includes('\n  actions: write\n'));
    assert.ok(!/\n {2}contents: write\n/.test(merge));
  });
});
