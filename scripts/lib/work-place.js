/**
 * 返事で触ったファイルから、作業の場所（フォルダ）を 1 つ決める
 *
 * 触ったファイルは、その返事で Claude が読んだファイルと直したファイル（PostToolUse フックが書き留めたもの。lib/touched-files.js を参照）。
 * ファイルごとの場所:
 *   - git のリポジトリの中なら、リポジトリの一番上（上へたどって「.git」という名前があるフォルダ。.git はフォルダでもファイルでもよい）
 *   - リポジトリでなければ、そのファイルが入っているフォルダ
 *   - 数えないもの: 一時フォルダの中のファイル、Claude Code が自分の記憶を書く場所（~/.claude/projects）の中のファイル、
 *     場所がホームそのもの、またはホームより上になるファイル
 * 場所の選び方（#97。いくつもつないで読むと、本題を読み始めるまでに 1 分ほどかかることがあったため、1 つだけにする）:
 *   - 直したファイルがいちばん多い場所。直したファイルが 1 つもなければ（数えないものを除いて）、読んだファイルがいちばん多い場所
 *   - 同じファイルを何度触っても 1 つと数える。数が同じなら、最初に触った場所（読んだときも、触ったうちに入れる）
 *   - 片方がもう片方の中にある場所も、別の場所として数える（まとめると、上のフォルダのファイルを 1 つ読んだだけで、
 *     下のフォルダで直したファイルまで上の場所の分になり、いちばん多く直した場所にならないため）
 *
 * 2 つの形のパスを使い分ける:
 *   本当のパス（realPath）        数えないフォルダとホームと比べるときだけ使う（/tmp と /private/tmp のように、同じ場所の別の書き方をそろえるため）
 *   場所を決めるパス（placePath）  場所と .git の探し方と、読む名前に使う。Mac などは、渡されたパスを絶対パスにして NFC にそろえたもの（givenPath）。
 *                                  シンボリックリンクはたどらない。Mac のグーグルドライブのショートカットはシンボリックリンクで、たどると、
 *                                  通った道ではなく先の場所（共有されたフォルダなら、shortcut-targets-by-id の下の番号）を読んでしまうため。
 *                                  同じフォルダをショートカットとふつうの道の両方で触ると、別の場所として数える。
 *                                  Windows は本当のパス（短い名前と大文字・小文字をそろえる。グーグルドライブのショートカットは .lnk のファイルで、
 *                                  パスの途中に入らないので、本当のパスにしても先の場所へ移らない）
 *
 * OS に依存しない。パスの扱い（区切り、大文字と小文字）と、ファイルを調べる処理（.git があるか、本当のパス、場所を決めるパス）は
 * env から受け取るので、テストでは偽のパスで確かめられる。本物の PC の env は systemPlaceEnv() で作る。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * child が parent の中にあるか（parent そのものも、中にあるとする）
 * @param {object} api path.win32 または path.posix
 */
function isInside(parent, child, api) {
  const rel = api.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel);
}

/** dir が git のリポジトリの中なら、リポジトリの一番上。リポジトリでなければ null */
function findRepoTop(dir, env, api) {
  let current = dir;
  for (;;) {
    if (env.exists(api.join(current, '.git'))) return current;
    const parent = api.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * 触ったファイル（触った順）から、作業の場所を 1 つ決める（決め方は、ファイルの先頭のコメントを参照）
 * @param {{ file: string, edited: boolean }[]} files 触ったファイルの絶対パスと、直したか（false なら、読んだだけ）
 * @param {object} env
 *   pathApi      パスの扱い（path.win32 か path.posix）。Windows の path.win32 は、大文字と小文字を区別せずに比べる
 *   home         ホームフォルダ（本当のパス）。ホームそのものとそれより上を外すときに使う
 *   ignoredDirs  中のファイルを数えないフォルダ（本当のパス）。一時フォルダ、Claude Code が記憶を書く場所
 *   exists(p)    そのパスに何かあるか（.git を探すのに使う）
 *   realPath(p)  本当のパス（Windows の短い名前、大文字と小文字、Mac のリンクをそろえる）。数えないフォルダとホームと比べるときに使う
 *   placePath(p) 場所を決めるパス。場所と .git の探し方と、読む名前に使う（Mac などは givenPath、Windows は realPath。PLACE_PATHS を参照）
 * @returns {string | null} 場所のフォルダ（場所を決めるパス）。数えるファイルが 1 つもなければ null
 */
function workPlace(files, env) {
  const api = env.pathApi;
  /** 触った順の場所。touched は触ったファイル（直したものも入る）、edited はそのうち直したもの */
  const places = [];
  for (const { file, edited } of files) {
    const real = env.realPath(file);
    if (env.ignoredDirs.some((dir) => isInside(dir, real, api))) continue;
    const target = env.placePath(file);
    const folder = api.dirname(target);
    const dir = findRepoTop(folder, env, api) ?? folder;
    // ホームそのものと、それより上は数えない（ホームとは、本当のパスで比べる）
    if (isInside(env.realPath(dir), env.home, api)) continue;
    let place = places.find((p) => api.relative(p.dir, dir) === '');
    if (place === undefined) {
      place = { dir, touched: new Set(), edited: new Set() };
      places.push(place);
    }
    place.touched.add(target);
    if (edited) place.edited.add(target);
  }
  const counted = places.some((place) => place.edited.size > 0) ? 'edited' : 'touched';
  // 数が同じなら、先に触ったほうを残す
  const most = places.reduce((best, place) => (best === null || place[counted].size > best[counted].size ? place : best), null);
  return most === null ? null : most.dir;
}

/**
 * 本当のパス。ないファイル（消されたファイルなど）は、あるところまでさかのぼって本当のパスにし、残りの名前をつなぐ。
 * 一番上までさかのぼってもないとき（ないドライブなど）は、そのままのパスを返す
 * @param {(p: string) => string} realpath テストで差し替える
 */
function realPath(p, realpath = fs.realpathSync.native) {
  const resolved = path.resolve(p);
  const rest = [];
  let current = resolved;
  for (;;) {
    try {
      return path.join(realpath(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * 渡されたパス（Mac などの形）を、場所を決めるパスにする: 絶対パスにして、NFC にそろえる。本当のパスにはしない（シンボリックリンクをたどらない）。
 * NFC にそろえるのは、同じフォルダを NFC と NFD（Mac のファイル名の、濁点を分けた形）の両方の書き方で触っても、1 つの場所にするため
 * （本当のパスにすれば、Mac はディスクの上の形にそろえて返すが、ここでは本当のパスにしないので、自分でそろえる）
 */
function givenPath(p) {
  return path.posix.resolve(p).normalize('NFC');
}

/**
 * パスの扱いごとの、場所を決めるパスの作り方（workPlace() の env.placePath。ファイルの先頭のコメントを参照）。
 * OS ではなくパスの扱いで引く（パスの扱いと同じく、テストで OS を偽っても、パスは本物の OS の形のままのため）
 */
const PLACE_PATHS = new Map([
  [path.posix, givenPath],
  [path.win32, realPath],
]);

/**
 * この PC の env（workPlace() に渡すもの）
 * パスの扱いは、本当のパスを作る Node の path（realPath() と os が使うもの）にそろえる（process.platform からは決めない。
 * テストで OS を偽っても、パスは本物の OS の形のままのため）。場所を決めるパスの作り方も、そのパスの扱いで決める。
 * 数えないフォルダ: OS の一時フォルダ（Windows の Claude Code の作業用のフォルダもこの中）、Mac などでは /tmp も、
 * Claude Code が記憶を書く場所（CLAUDE_CONFIG_DIR、なければ ~/.claude の下の projects）
 */
function systemPlaceEnv(env = process.env, platform = process.platform) {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const ignoredDirs = [os.tmpdir(), path.join(configDir, 'projects')];
  if (platform !== 'win32') ignoredDirs.push('/tmp');
  return {
    pathApi: path,
    home: realPath(os.homedir()),
    ignoredDirs: ignoredDirs.map((dir) => realPath(dir)),
    exists: fs.existsSync,
    realPath,
    placePath: PLACE_PATHS.get(path),
  };
}

module.exports = { workPlace, systemPlaceEnv, realPath, givenPath, isInside };
