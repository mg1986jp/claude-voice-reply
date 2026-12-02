/**
 * 返事で触ったファイルから、作業の場所（フォルダ）を決める
 *
 * 触ったファイルは、その返事で Claude が読んだファイルと直したファイル（PostToolUse フックが書き留めたもの。lib/touched-files.js を参照）。
 * 場所の決め方:
 *   - git のリポジトリの中なら、リポジトリの一番上（上へたどって「.git」という名前があるフォルダ。.git はフォルダでもファイルでもよい）
 *   - リポジトリでなければ、そのファイルが入っているフォルダ
 *   - 数えないもの: 一時フォルダの中のファイル、Claude Code が自分の記憶を書く場所（~/.claude/projects）の中のファイル、
 *     場所がホームそのもの、またはホームより上になるファイル
 *   - 複数あるときは触った順に並べ、同じ場所は1回にする。リポジトリの外の場所どうしで、片方がもう片方の中にあれば、上の方にまとめる
 *
 * 2 つの形のパスを使い分ける:
 *   本当のパス（realPath）        数えないフォルダとホームと比べるときだけ使う（/tmp と /private/tmp のように、同じ場所の別の書き方をそろえるため）
 *   場所を決めるパス（placePath）  場所と .git の探し方と読み方に使う。Mac などは、渡されたパスを絶対パスにして NFC にそろえたもの（givenPath）。
 *                                  シンボリックリンクはたどらない。Mac のグーグルドライブのショートカットはシンボリックリンクで、たどると、
 *                                  通った道ではなく先の場所（共有されたフォルダなら、shortcut-targets-by-id の下の番号）を読んでしまうため。
 *                                  同じフォルダをショートカットとふつうの道の両方で触ると、2 つの場所になる。
 *                                  Windows は本当のパス（短い名前と大文字・小文字をそろえる。グーグルドライブのショートカットは .lnk のファイルで、
 *                                  パスの途中に入らないので、本当のパスにしても先の場所へ移らない）
 * ホームは、本当のパスと、場所と同じ作り方（場所を決めるパス）にしたものの両方で持つ。数えないフォルダとホームそのものを外すときは、
 * 本当のパス（home）。読み方でホームの下かを見るとき（lib/place-reading.js の readPlace()）は、場所と同じ作り方にしたもので、
 * まず OS が返すホームから作ったもの（homePlacePath）で見て、その下でなければ本当のパスのホームから作ったもの（realHomePlacePath）で見る。
 * 場所とホームの形が食い違わないようにするため。homePlacePath は、ホームがほかの場所へのリンクの PC や、ホームの名前が NFD の PC のため。
 * realHomePlacePath は、ホームがリンクの PC で、Claude がリンク先の形のパスを渡したときのため（Mac などでは NFC にそろえるので、
 * リンク先のフォルダの名前が NFD の PC でも、場所と形が食い違わない）。
 *
 * OS に依存しない。パスの扱い（区切り、大文字と小文字）と、ファイルを調べる処理（.git があるか、本当のパス、場所を決めるパス）は
 * env から受け取るので、テストでは偽のパスで確かめられる。本物の PC の env は systemPlaceEnv() で作る。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * child が parent の中にあれば、parent から下のフォルダの名前の並び（parent そのものなら空の並び）。中になければ null
 * @param {object} api path.win32 または path.posix
 */
function namesBelow(parent, child, api) {
  const rel = api.relative(parent, child);
  if (rel === '') return [];
  if (rel === '..' || rel.startsWith(`..${api.sep}`) || api.isAbsolute(rel)) return null;
  return rel.split(api.sep);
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
 * 場所の並びに、新しい場所を足した並びを返す。同じ場所は1回にする。
 * リポジトリの外の場所どうしで、片方がもう片方の中にあれば、上の方にまとめる（置く位置は、まとめた中で一番早く触った位置）
 */
function addPlace(places, place, api) {
  const inside = (a, b) => namesBelow(b.dir, a.dir, api) !== null;
  if (places.some((p) => api.relative(p.dir, place.dir) === '')) return places;
  if (place.inRepo) return [...places, place];
  if (places.some((p) => !p.inRepo && inside(place, p))) return places;
  const merged = (p) => !p.inRepo && inside(p, place);
  const first = places.findIndex(merged);
  if (first === -1) return [...places, place];
  return places.flatMap((p, i) => (i === first ? [place] : merged(p) ? [] : [p]));
}

/**
 * 触ったファイル（触った順）から、作業の場所を決める
 * @param {string[]} files 触ったファイルの絶対パス
 * @param {object} env
 *   pathApi      パスの扱い（path.win32 か path.posix）。Windows の path.win32 は、大文字と小文字を区別せずに比べる
 *   home         ホームフォルダ（本当のパス）。ホームそのものとそれより上を外すときに使う
 *   homePlacePath ホームフォルダを、場所を決めるパス（placePath）の形にしたもの。workPlaces() は使わず、lib/place-reading.js の
 *                readPlace() が、読み方でホームの下かを見るときに、まず使う
 *   realHomePlacePath 本当のパスのホーム（home）を、場所を決めるパスの形にしたもの。workPlaces() は使わず、lib/place-reading.js の
 *                readPlace() が、homePlacePath の下でないときに使う
 *   ignoredDirs  中のファイルを数えないフォルダ（本当のパス）。一時フォルダ、Claude Code が記憶を書く場所
 *   exists(p)    そのパスに何かあるか（.git を探すのに使う）
 *   realPath(p)  本当のパス（Windows の短い名前、大文字と小文字、Mac のリンクをそろえる）。数えないフォルダとホームと比べるときに使う
 *   placePath(p) 場所を決めるパス。場所と .git の探し方と読み方に使う（Mac などは givenPath、Windows は realPath。PLACE_PATHS を参照）
 * @returns {{ dir: string, inRepo: boolean }[]} 場所（触った順。dir は場所を決めるパス）
 */
function workPlaces(files, env) {
  const api = env.pathApi;
  let places = [];
  for (const file of files) {
    const real = env.realPath(file);
    if (env.ignoredDirs.some((dir) => namesBelow(dir, real, api) !== null)) continue;
    const folder = api.dirname(env.placePath(file));
    const repoTop = findRepoTop(folder, env, api);
    const place = { dir: repoTop ?? folder, inRepo: repoTop !== null };
    // ホームそのものと、それより上は数えない（ホームとは、本当のパスで比べる）
    if (namesBelow(env.realPath(place.dir), env.home, api) !== null) continue;
    places = addPlace(places, place, api);
  }
  return places;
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
 * パスの扱いごとの、場所を決めるパスの作り方（workPlaces() の env.placePath。ファイルの先頭のコメントを参照）。
 * OS ではなくパスの扱いで引く（パスの扱いと同じく、テストで OS を偽っても、パスは本物の OS の形のままのため）
 */
const PLACE_PATHS = new Map([
  [path.posix, givenPath],
  [path.win32, realPath],
]);

/**
 * この PC の env（workPlaces() に渡すもの）
 * パスの扱いは、本当のパスを作る Node の path（realPath() と os が使うもの）にそろえる（process.platform からは決めない。
 * テストで OS を偽っても、パスは本物の OS の形のままのため）。場所を決めるパスの作り方も、そのパスの扱いで決める。
 * ホームは、本当のパス（home）と、場所を決めるパスの形にしたもの 2 つ（OS が返すホームから作った homePlacePath と、
 * 本当のパスのホームから作った realHomePlacePath）を持つ（ファイルの先頭のコメントを参照）。
 * 数えないフォルダ: OS の一時フォルダ（Windows の Claude Code の作業用のフォルダもこの中）、Mac などでは /tmp も、
 * Claude Code が記憶を書く場所（CLAUDE_CONFIG_DIR、なければ ~/.claude の下の projects）
 */
function systemPlaceEnv(env = process.env, platform = process.platform) {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const ignoredDirs = [os.tmpdir(), path.join(configDir, 'projects')];
  if (platform !== 'win32') ignoredDirs.push('/tmp');
  const placePath = PLACE_PATHS.get(path);
  const home = realPath(os.homedir());
  return {
    pathApi: path,
    home,
    homePlacePath: placePath(os.homedir()),
    realHomePlacePath: placePath(home),
    ignoredDirs: ignoredDirs.map((dir) => realPath(dir)),
    exists: fs.existsSync,
    realPath,
    placePath,
  };
}

module.exports = { workPlaces, systemPlaceEnv, realPath, givenPath, namesBelow };
