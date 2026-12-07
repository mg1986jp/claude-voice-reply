/**
 * エンジンの表（scripts/engines/catalog.js）と README を、文字の置き換えで書き換える（issue #51）
 *
 * 書き換えるのは、次のものだけ。展開しないと分からない値（root、longestPath、sizes.extracted、freeSpace）、起動して測る値
 * （memory、measuredSpeeds、firstRun、voices）、minOs、記録の行（「1.3.0 で測った値」など）は書き換えない。
 *   - catalog.js：そのエンジンの版、OS と CPU ごとの配布物（名前・大きさ・sha256）、説明の大きさ（sizes.download）
 *   - README.md：版の表の行と、手で起動するコマンドの例（Mac と Windows）の版
 *   - .claude-plugin/plugin.json：プラグインの版の 3 つ目の数を 1 つ上げる（issue #52 の「決めたこと」の 3。merge すると、使う人の
 *     プラグインの更新で届く。merge のあとに足すと確かめがもう一度動くので、PR を作るときに最初から入れる）
 *
 * 書き換えたあとで catalog.js を読み込み、書き換えたかった値になっていて、ほかの値（ほかのエンジンと、そのエンジンのほかの項目）が
 * 変わっていないかを確かめる。置き換える場所が 1 か所でないときや、値が合わないときは、書き換えずに失敗にする（表や README の形が
 * 変わったので、この部品を直す）。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { parseVersion } = require('../../../scripts/engines/versions');

/** text の中の from を to に置き換える。from がちょうど 1 か所でなければ失敗にする */
function replaceOnce(text, from, to, label) {
  const count = text.split(from).length - 1;
  if (count !== 1) throw new Error(`${label}（${from}）が ${count} か所ある（1 か所のはず）`);
  return text.replace(from, () => to);
}

/** catalog.js の文字を、モジュールとして読み込む（一時フォルダに書いて require する。catalog.js はほかのファイルを読み込まない） */
function loadCatalog(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-update-'));
  try {
    const file = path.join(dir, 'catalog.js');
    fs.writeFileSync(file, source);
    const catalog = require(file);
    delete require.cache[file];
    return catalog;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 表の中の、そのエンジンの部分（{ start, end }）。name の行から、次のエンジンか表の終わりまで */
function engineBlock(source, name) {
  const marker = `\n    name: '${name}',\n`;
  const start = source.indexOf(marker);
  if (start < 0 || source.indexOf(marker, start + 1) >= 0) throw new Error(`catalog.js に、エンジン ${name} の始まりが 1 か所だけない`);
  const next = source.indexOf("\n  {\n    name: '", start + marker.length);
  const end = next >= 0 ? next : source.indexOf('\n];', start);
  return { start, end };
}

/** 配布物の並びを、表と同じ書き方にする（indent は files: の行の字下げ） */
function formatFiles(files, indent) {
  const [item, field] = [`${indent}  `, `${indent}    `];
  return files.map((file) => `${item}{\n${field}name: '${file.name}',\n${field}size: ${file.size},\n${field}sha256: '${file.sha256}',\n${item}},`).join('\n');
}

/** 書き換えたかった値（update）を、今の表（engines）に当てたもの */
function expectedEngines(engines, name, update) {
  return engines.map((engine) => {
    if (engine.name !== name) return engine;
    const assets = Object.fromEntries(Object.entries(engine.assets).map(([platform, asset]) => [platform, { ...asset, files: update.files[platform] }]));
    return { ...engine, version: update.version, assets, sizes: { ...engine.sizes, download: update.download } };
  });
}

/** 書き換えたあとの表（after）が、書き換える前の表（before）に update を当てたものと同じかを確かめる。違えば失敗にする */
function verifyCatalog(before, after, name, update) {
  const expected = { ...before, ENGINES: expectedEngines(before.ENGINES, name, update) };
  for (const key of ['ENGINES', 'GITHUB_URL', 'DEFAULT_VOICE_ENGINE']) {
    if (!isDeepStrictEqual(after[key], expected[key])) throw new Error(`書き換えた catalog.js の ${key} が、書き換えたかった値と合わない`);
  }
}

/**
 * catalog.js の、エンジン name の版・配布物・sizes.download を書き換えた文字を返す。
 * update は { version, files: { （OS と CPU）: [{ name, size, sha256 }] }, download }。表のすべての OS と CPU の files があること。
 * 改行は、LF にそろえてから書き換え、返すときに元の改行に戻す。Windows の git（core.autocrlf）が CRLF にして取り出した表でも、
 * 改行を含む目印で探せるようにするため（CRLF が 1 つでもあれば、すべての改行を CRLF にして返す）
 */
function rewriteCatalog(original, name, update) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const source = original.replaceAll('\r\n', '\n');
  const { start, end } = engineBlock(source, name);
  const before = loadCatalog(source);
  const engine = before.ENGINES.find((e) => e.name === name);
  let block = source.slice(start, end);
  block = replaceOnce(block, `version: '${engine.version}',`, `version: '${update.version}',`, `catalog.js の ${name} の版`);
  block = replaceOnce(block, `download: '${engine.sizes.download}'`, `download: '${update.download}'`, `catalog.js の ${name} の sizes.download`);
  for (const platform of Object.keys(engine.assets)) {
    const files = new RegExp(`('${RegExp.escape(platform)}': \\{\\n\\s+root: '[^']*',\\n(\\s+)files: \\[\\n)[\\s\\S]*?(\\n\\2\\],)`);
    if (!files.test(block)) throw new Error(`catalog.js の ${name} の ${platform} の files が、今の書き方で見つからない`);
    block = block.replace(files, (_all, head, indent, tail) => `${head}${formatFiles(update.files[platform], indent)}${tail}`);
  }
  const rewritten = source.slice(0, start) + block + source.slice(end);
  verifyCatalog(before, loadCatalog(rewritten), name, update);
  return rewritten.replaceAll('\n', eol);
}

/** README の、エンジンの版の表の行と、手で起動するコマンドの例（Mac と Windows）の版を書き換えた文字を返す */
function rewriteReadme(text, engine, version) {
  const replacements = [
    [`| \`${engine.name}\` | ${engine.version} |`, `| \`${engine.name}\` | ${version} |`, 'README の版の表の行'],
    [`/engines/${engine.name}/${engine.version}/`, `/engines/${engine.name}/${version}/`, 'README の Mac のコマンドの例'],
    [`\\engines\\${engine.name}\\${engine.version}\\`, `\\engines\\${engine.name}\\${version}\\`, 'README の Windows のコマンドの例'],
  ];
  return replacements.reduce((out, [from, to, label]) => replaceOnce(out, from, to, `${label}（${engine.displayName}）`), text);
}

/**
 * README で、前の sizes.download の大きさ（「約 1.9 GB」の「1.9 GB」）が出てくる行の番号（1 から）。
 * README のほかの文は書き換えないので、大きさが変わったときに、持ち主が見直す行として PR の本文に出す。大きさが同じなら空
 */
function staleSizeLines(text, before, after) {
  const size = /\d+(?:\.\d+)? GB/.exec(before)?.[0];
  if (!size || before === after) return [];
  return text
    .split('\n')
    .map((line, i) => ({ line, number: i + 1 }))
    .filter(({ line }) => line.includes(size))
    .map(({ number }) => number);
}

/**
 * plugin.json の文字の、プラグインの版の 3 つ目の数を 1 つ上げた文字と、前後の版を返す（{ content, from, to }）。
 * 版の行（"version": "（版）"）だけを置き換え、ほかの書き方（字下げ、並び、改行）は変えない。版が 数字.数字.数字 でないとき、
 * 版の行が 1 か所でないとき、書き換えたあとで版のほかの値が変わったときは、書き換えずに失敗にする
 */
function bumpPluginVersion(text) {
  const before = JSON.parse(text);
  const parts = parseVersion(before.version);
  if (parts === null) throw new Error(`plugin.json の版（${before.version}）が 数字.数字.数字 でない`);
  const to = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  const content = replaceOnce(text, `"version": "${before.version}"`, `"version": "${to}"`, 'plugin.json の版の行');
  if (!isDeepStrictEqual(JSON.parse(content), { ...before, version: to })) throw new Error('書き換えた plugin.json の、版のほかの値が変わった');
  return { content, from: before.version, to };
}

module.exports = { rewriteCatalog, rewriteReadme, staleSizeLines, bumpPluginVersion, loadCatalog, verifyCatalog, replaceOnce };
