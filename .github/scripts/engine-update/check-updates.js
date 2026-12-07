#!/usr/bin/env node
/**
 * エンジンの新しい版を見つけ、表を書き換えた PR か、取り込めないときの知らせの issue を作る（issue #51。.github/workflows/engine-update.yml が動かす）
 *
 *   node .github/scripts/engine-update/check-updates.js decide --plan （書き出すファイル） [--wait-days （日数。初期値 7）]
 *   node .github/scripts/engine-update/check-updates.js apply --plan （decide が書いたファイル）
 *
 * decide：エンジンごとに「何もしない」「PR を作る」「知らせる」を決め（decide.js）、結果をログとジョブの概要に出し、決めたことを
 *         plan のファイルに書く。PR を作るエンジンは、書き換える catalog.js と README の差分も出す。GitHub は読むだけで、何も作らない
 *         （試しのときは、ワークフローがこの段だけを動かす）。ワークフローの出力（GITHUB_OUTPUT）に、PR を作るか古い PR を閉じるか
 *         （pr。App のトークンが要るか）と、知らせるか（issue）を true か false で書く
 * apply： plan のとおりに作る（apply.js）。失敗は ::error を出して残りを続け、1 つでも失敗があれば 1 を返す（ジョブを失敗にする）
 *
 * 環境変数：
 *   GITHUB_REPOSITORY   このリポジトリ（オーナー/名前）
 *   GITHUB_SHA          ワークフローが動いたコミット。PR のコミットの親にする（catalog.js と README は、このコミットのものを書き換える）
 *   BASE_BRANCH         PR を入れる先のブランチ（ワークフローが動いたブランチ）
 *   GITHUB_TOKEN        読むのと、知らせの issue とラベルを作るのに使う
 *   APP_TOKEN           PR を作るのと閉じるのに使う（apply で、PR を作るか閉じるときだけ要る）
 *   GITHUB_API_URL      GitHub の API の URL（GitHub Actions が入れる。ないときは https://api.github.com）
 *   GITHUB_OUTPUT、GITHUB_STEP_SUMMARY   GitHub Actions が入れる（ないときは書かない）
 *   APPLY               true のとき、decide のあとで apply が動く（ログに、試しかどうかを出すためだけに使う）
 *
 * このファイルは scripts/ の外に置くので、カバレッジ（npm run test:coverage は scripts/ の下だけを数える）には入らない。
 * 判断の部分は test/engine-update.test.js で確かめる。
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const { applyPlan } = require('./apply');
const { decideAll, CATALOG_PATH, README_PATH } = require('./decide');
const { createGitHub, API_URL } = require('./github');
const { loadCatalog } = require('./rewrite');
const text = require('./text');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_WAIT_DAYS = 7;

/** 足りない環境変数があれば失敗にする */
function required(env, name) {
  if (!env[name]) throw new Error(`環境変数 ${name} がない`);
  return env[name];
}

/** 待つ日数（空なら初期値）。0 以上の整数でなければ失敗にする */
function parseWaitDays(value) {
  if (value === undefined || value === '') return DEFAULT_WAIT_DAYS;
  if (!/^\d+$/.test(value)) throw new Error(`待つ日数（${value}）が 0 以上の整数でない`);
  return Number(value);
}

/**
 * 書き換える前と後の差分（git diff の形）。前と後を一時フォルダに書いて、git diff --no-index で比べる。
 * 見せるための差分なので、改行は LF にそろえてから比べる（Windows の git が CRLF にして取り出したときに、行の終わりに CR を出さないため）
 */
function diffOf(file, before, after) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-update-diff-'));
  try {
    for (const [side, content] of [['a', before], ['b', after]]) {
      fs.mkdirSync(path.dirname(path.join(dir, side, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, side, file), content.replaceAll('\r\n', '\n'));
    }
    const result = childProcess.spawnSync('git', ['diff', '--no-index', '--no-color', '--no-prefix', '--', `a/${file}`, `b/${file}`], { cwd: dir, encoding: 'utf8' });
    if (result.error || (result.status !== 0 && result.status !== 1)) throw new Error(`git diff が失敗した：${result.error?.message ?? result.stderr}`);
    return result.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** ジョブの概要（GITHUB_STEP_SUMMARY）に書く文 */
function summaryMarkdown({ decisions, diffs, waitDays, apply }) {
  const rows = decisions.map((d) => `| ${d.displayName} | ${d.current} | ${d.latest ?? '見つからない'} | ${text.summaryLine(d).split('：').slice(1).join('：')} |`);
  const lines = [
    `## エンジンの新しい版（待つ日数 ${waitDays} 日・${apply ? 'このあと、決めたとおりに作る' : '試し。PR も issue も作らない'}）`,
    '',
    '| エンジン | 表の版 | 正式な版で一番大きい版 | 決めたこと |',
    '| :- | :- | :- | :- |',
    ...rows,
  ];
  for (const { displayName, diff } of diffs) {
    lines.push('', `<details><summary>${displayName} の PR で書き換える差分</summary>`, '', '```diff', diff.trimEnd(), '```', '', '</details>');
  }
  return `${lines.join('\n')}\n`;
}

async function decideCommand(options, env, log) {
  const planFile = options.plan;
  if (!planFile) throw new Error('--plan （書き出すファイル）がない');
  const waitDays = parseWaitDays(options['wait-days']);
  const repo = required(env, 'GITHUB_REPOSITORY');
  const baseSha = required(env, 'GITHUB_SHA');
  const baseBranch = required(env, 'BASE_BRANCH');
  const apply = env.APPLY === 'true';
  const catalogSource = fs.readFileSync(path.join(REPO_ROOT, CATALOG_PATH), 'utf8');
  const readme = fs.readFileSync(path.join(REPO_ROOT, README_PATH), 'utf8');
  const github = createGitHub({ token: env.GITHUB_TOKEN, apiUrl: env.GITHUB_API_URL || API_URL });

  log(`待つ日数：${waitDays} 日。${apply ? 'このあと、決めたとおりに作る' : '試し（PR も issue も作らない）'}`);
  const decisions = await decideAll({ engines: loadCatalog(catalogSource).ENGINES, catalogSource, readme, github, repo, now: Date.now(), waitDays });
  const originals = { [CATALOG_PATH]: catalogSource, [README_PATH]: readme };
  const diffs = [];
  for (const decision of decisions) {
    log(text.summaryLine(decision));
    for (const warning of decision.warnings) log(`::warning title=engine-update::${warning}`);
    if (decision.action === text.ACTION.error) log(`::error title=engine-update::${text.summaryLine(decision)}`);
    if (decision.action !== text.ACTION.pr) continue;
    const diff = decision.pr.files.map((file) => diffOf(file.path, originals[file.path], file.content)).join('');
    diffs.push({ displayName: decision.displayName, diff });
    log(`::group::${decision.displayName} の PR で書き換える差分`);
    log(diff.trimEnd());
    log('::endgroup::');
  }

  fs.writeFileSync(planFile, `${JSON.stringify({ waitDays, repo, baseSha, baseBranch, decisions }, null, 2)}\n`);
  const has = (action) => decisions.some((decision) => decision.action === action);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `pr=${has(text.ACTION.pr) || has(text.ACTION.close)}\nissue=${has(text.ACTION.notify)}\n`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summaryMarkdown({ decisions, diffs, waitDays, apply }));
  return has(text.ACTION.error) ? 1 : 0;
}

async function applyCommand(options, env, log) {
  if (!options.plan) throw new Error('--plan （decide が書いたファイル）がない');
  const plan = JSON.parse(fs.readFileSync(options.plan, 'utf8'));
  const apiUrl = env.GITHUB_API_URL || API_URL;
  const github = createGitHub({ token: env.GITHUB_TOKEN, apiUrl });
  const app = env.APP_TOKEN ? createGitHub({ token: env.APP_TOKEN, apiUrl }) : null;
  const { results, failures } = await applyPlan({ plan, github, app, repo: plan.repo, log });
  if (results.length === 0 && failures.length === 0) log('作るものはない');
  return failures.length > 0 ? 1 : 0;
}

const COMMANDS = { decide: decideCommand, apply: applyCommand };

/** 入り口。終了コードを返す（失敗は ::error を出して 1） */
async function main(argv, env = process.env, log = console.log) {
  try {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { plan: { type: 'string' }, 'wait-days': { type: 'string' } } });
    const command = Object.hasOwn(COMMANDS, positionals[0] ?? '') ? COMMANDS[positionals[0]] : null;
    if (!command || positionals.length !== 1) throw new Error(`使い方：check-updates.js decide|apply --plan （ファイル） [--wait-days （日数）]（受け取ったもの：${argv.join(' ')}）`);
    return await command(values, env, log);
  } catch (err) {
    log(`::error title=engine-update::${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main, parseWaitDays, diffOf, DEFAULT_WAIT_DAYS };
