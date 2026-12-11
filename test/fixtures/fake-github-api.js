/**
 * テストの中で動く偽の GitHub の REST API（engine-update と、自動の PR の merge（auto-merge.js）の確かめに使う。node:http）
 *
 *   const api = await startFakeGitHubApi(t, { releases, refs, pulls, issues, labels, comments, checkRuns, contents, failures })
 *     api.url        つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない。engine-ports.js>）。テストが終わると閉じる
 *     api.requests   届いた要求（{ method, path, query, token, body }。届いた順）
 *     api.state      今の中身（refs、refUpdates、pulls、issues、labels、comments、trees、commits、merges、dispatches）。
 *                    テストが、作られたものを確かめる。refUpdates は、ブランチを付け替えた要求（{ name, sha, force }）の並び。
 *                    merges は merge の要求（{ number, sha, merge_method }）、dispatches はワークフローを動かした要求（{ workflow, ref }）の並び
 *
 *   releases  リポジトリ（オーナー/名前）ごとの、リリースの一覧（API が返す形）。一覧は PAGE_SIZE ずつ返し、続きは Link ヘッダーで知らせる
 *   refs      ブランチの名前の並び
 *   pulls     PR（{ number, state, head: { ref, repo: { full_name } }, body, labels }）
 *   issues    issue（{ number, state, body, labels: [{ name }] }）
 *   labels    ラベルの名前の並び
 *   comments  issue と PR のコメント（{ number, body }）
 *   checkRuns コミットの sha ごとの、チェック（check run。{ id, name, status, conclusion, html_url, app: { id } }）の並び。
 *             app_id を付けて読むと、その App のチェックだけを返す
 *   contents  「パス@ref」ごとの、ファイルの中身（文字）。ref はブランチの名前かコミットの sha
 *   failures  「メソッド パス」か「メソッド パス トークン」ごとの、わざと返す失敗の status（例：{ 'POST /repos/o/r/issues/7/labels app-token': 403 }）
 *
 * 1 つのリポジトリの中身だけを持つ（どのリポジトリへの要求も、同じ中身を見る。リリースだけはリポジトリごと）。
 * テストの中に条件分岐の文や三項演算子は書かない決まり（test/helpers.js）なので、分け方は表から引く。
 */
'use strict';

const http = require('node:http');
const { lookup } = require('../helpers');
const { listenOutsideEnginePorts } = require('./engine-ports');

/** 一覧を返す数（per_page を見ずに、この数ずつ返す。続きのページをたどる処理を確かめるため） */
const PAGE_SIZE = 2;

const json = (res, status, body, headers = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
const notFound = (res) => json(res, 404, { message: 'Not Found' });

/** 一覧の page ページ目を返し、続きがあれば Link ヘッダーで知らせる */
function page(res, req, list, query) {
  const number = Number(lookup(query, 'page', '1'));
  const items = list.slice((number - 1) * PAGE_SIZE, number * PAGE_SIZE);
  const next = new URL(req.url, `http://${req.headers.host}`);
  next.searchParams.set('page', String(number + 1));
  const headers = lookup({ true: { Link: `<${next}>; rel="next"` } }, String(number * PAGE_SIZE < list.length), {});
  json(res, 200, items, headers);
}

const STATE_MATCHES = {
  all: () => true,
  open: (item) => item.state === 'open',
  closed: (item) => item.state === 'closed',
};
const byState = (query) => lookup(STATE_MATCHES, lookup(query, 'state', 'open'), STATE_MATCHES.open);

/** 本文のない応答（204） */
const noContent = (res) => res.writeHead(204).end();

/** app_id で読んだときは、その App のチェックだけを残す */
const byApp = (query) => lookup({ '': () => true }, lookup(query, 'app_id', ''), (check) => String(check.app.id) === query.app_id);

async function startFakeGitHubApi(t, { releases = {}, refs = [], pulls = [], issues = [], labels = [], comments = [], checkRuns = {}, contents = {}, failures = {} } = {}) {
  const state = {
    refs: [...refs],
    refUpdates: [],
    pulls: structuredClone(pulls),
    issues: structuredClone(issues),
    labels: [...labels],
    comments: structuredClone(comments),
    trees: [],
    commits: [],
    merges: [],
    dispatches: [],
  };
  const api = { url: '', requests: [], state };
  const numbers = [...state.pulls, ...state.issues].map((item) => item.number);
  let nextNumber = Math.max(0, ...numbers) + 1;
  const takeNumber = () => nextNumber++;
  const findItem = (number) => [...state.pulls, ...state.issues].find((item) => item.number === number);

  // [メソッド, パスの形, 応え方]。上から順に当て、最後はどれにも当たらない要求（404）
  const routes = [
    ['GET', /^\/repos\/([^/]+\/[^/]+)\/releases$/, ({ res, req, match, query }) => page(res, req, lookup(releases, match[1], []), query)],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/(.+)$/, ({ res, match }) =>
      lookup({ true: () => json(res, 200, { ref: `refs/heads/${match[1]}`, object: { sha: `sha-of-${match[1]}` } }) }, String(state.refs.includes(match[1])), () => notFound(res))()],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/git\/commits\/([^/]+)$/, ({ res, match }) => json(res, 200, { sha: match[1], tree: { sha: `tree-of-${match[1]}` } })],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/git\/trees$/, ({ res, body }) => {
      state.trees.push(body);
      json(res, 201, { sha: `tree-${state.trees.length}` });
    }],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/git\/commits$/, ({ res, body }) => {
      state.commits.push(body);
      json(res, 201, { sha: `commit-${state.commits.length}` });
    }],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/git\/refs$/, ({ res, body }) => {
      const name = body.ref.replace('refs/heads/', '');
      const create = () => {
        state.refs.push(name);
        json(res, 201, { ref: body.ref, object: { sha: body.sha } });
      };
      lookup({ true: () => json(res, 422, { message: 'Reference already exists' }) }, String(state.refs.includes(name)), create)();
    }],
    ['PATCH', /^\/repos\/[^/]+\/[^/]+\/git\/refs\/heads\/(.+)$/, ({ res, match, body }) => {
      const update = () => {
        state.refUpdates.push({ name: match[1], sha: body.sha, force: body.force });
        json(res, 200, { ref: `refs/heads/${match[1]}`, object: { sha: body.sha } });
      };
      lookup({ true: update }, String(state.refs.includes(match[1])), () => json(res, 422, { message: 'Reference does not exist' }))();
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/pulls$/, ({ res, req, query }) => {
      const head = lookup(query, 'head', '');
      const sameHead = lookup({ '': () => true }, head, (pull) => `${pull.head.repo.full_name.split('/')[0]}:${pull.head.ref}` === head);
      page(res, req, state.pulls.filter(byState(query)).filter(sameHead), query);
    }],
    ['POST', /^\/repos\/([^/]+\/[^/]+)\/pulls$/, ({ res, match, body }) => {
      const number = takeNumber();
      const pull = { number, state: 'open', title: body.title, body: body.body, head: { ref: body.head, repo: { full_name: match[1] } }, base: { ref: body.base }, labels: [], html_url: `https://github.com/${match[1]}/pull/${number}` };
      state.pulls.push(pull);
      json(res, 201, pull);
    }],
    ['PATCH', /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/, ({ res, match, body }) => {
      const pull = findItem(Number(match[1]));
      Object.assign(pull, body);
      json(res, 200, pull);
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/issues$/, ({ res, req, query }) => {
      const label = lookup(query, 'labels', '');
      const asIssues = [...state.issues, ...state.pulls.map((pull) => ({ ...pull, pull_request: {} }))];
      const hasLabel = lookup({ '': () => true }, label, (item) => item.labels.some((l) => l.name === label));
      page(res, req, asIssues.filter(byState(query)).filter(hasLabel), query);
    }],
    ['POST', /^\/repos\/([^/]+\/[^/]+)\/issues$/, ({ res, match, body }) => {
      const number = takeNumber();
      const issue = { number, state: 'open', title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })), html_url: `https://github.com/${match[1]}/issues/${number}` };
      state.issues.push(issue);
      json(res, 201, issue);
    }],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels$/, ({ res, match, body }) => {
      const item = findItem(Number(match[1]));
      item.labels.push(...body.labels.map((name) => ({ name })));
      json(res, 200, item.labels);
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/, ({ res, req, match, query }) =>
      page(res, req, state.comments.filter((comment) => comment.number === Number(match[1])), query)],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/, ({ res, match, body }) => {
      state.comments.push({ number: Number(match[1]), body: body.body });
      json(res, 201, { id: state.comments.length });
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/labels\/(.+)$/, ({ res, match }) => {
      const name = decodeURIComponent(match[1]);
      lookup({ true: () => json(res, 200, { name }) }, String(state.labels.includes(name)), () => notFound(res))();
    }],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/labels$/, ({ res, body }) => {
      state.labels.push(body.name);
      json(res, 201, body);
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/commits\/([^/]+)\/check-runs$/, ({ res, match, query }) => {
      const runs = lookup(checkRuns, match[1], []).filter(byApp(query));
      json(res, 200, { total_count: runs.length, check_runs: runs });
    }],
    ['GET', /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/, ({ res, match, query }) => {
      const key = `${match[1]}@${lookup(query, 'ref', '')}`;
      const found = () => json(res, 200, { path: match[1], encoding: 'base64', content: Buffer.from(contents[key]).toString('base64') });
      lookup({ true: found }, String(Object.hasOwn(contents, key)), () => notFound(res))();
    }],
    ['PUT', /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/merge$/, ({ res, match, body }) => {
      const pull = findItem(Number(match[1]));
      state.merges.push({ number: pull.number, ...body });
      Object.assign(pull, { state: 'closed', merged: true });
      json(res, 200, { sha: `merge-of-${body.sha}`, merged: true, message: 'Pull Request successfully merged' });
    }],
    ['DELETE', /^\/repos\/[^/]+\/[^/]+\/git\/refs\/heads\/(.+)$/, ({ res, match }) => {
      const remove = () => {
        state.refs = state.refs.filter((name) => name !== match[1]);
        noContent(res);
      };
      lookup({ true: remove }, String(state.refs.includes(match[1])), () => json(res, 422, { message: 'Reference does not exist' }))();
    }],
    ['POST', /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/([^/]+)\/dispatches$/, ({ res, match, body }) => {
      state.dispatches.push({ workflow: match[1], ...body });
      noContent(res);
    }],
    ['ANY', /.*/, ({ res }) => notFound(res)],
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake-github-api');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(lookup({ '': 'null' }, raw, raw));
    const token = lookup(req.headers, 'authorization', '').replace('Bearer ', '');
    const query = Object.fromEntries(url.searchParams);
    api.requests.push({ method: req.method, path: url.pathname, query, token, body });

    const key = `${req.method} ${url.pathname}`;
    const failure = lookup(failures, `${key} ${token}`, lookup(failures, key, 0));
    const [, pattern, answer] = routes.find(([method, path]) => (method === req.method || method === 'ANY') && path.test(url.pathname));
    const respond = lookup({ 0: answer }, failure, ({ res: r }) => json(r, failure, { message: 'injected failure' }));
    respond({ res, req, match: pattern.exec(url.pathname), query, body });
  });
  // エンジンの表のポートの外で待ち受ける（engine-ports.js）
  api.url = `http://127.0.0.1:${await listenOutsideEnginePorts(server)}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return api;
}

module.exports = { startFakeGitHubApi, PAGE_SIZE };
