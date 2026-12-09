/**
 * テスト用: 見張り役（scripts/engines/keeper.js）と、見張り役を呼ぶ部品（scripts/engines/keeper-client.js）を動かす用意
 *
 *   makeDataDir(t)                  データフォルダ（テストごとの一時フォルダ。テストが終わると消す）。
 *                                   Mac では、見張り役がこの中に待ち受けのソケット（engines/（名前）/keeper.sock）を作る。ソケットのパスの上限
 *                                   （103 バイト）に収まるよう、フォルダの名前を短くする。Windows は名前付きパイプで、パイプの名前に
 *                                   データフォルダのハッシュが入るので、テストごとに別のパイプになる
 *   installEngine(dataDir, engine)  setup で入れたことにする（state.json と、中身のない実行ファイルを置く）。エンジンの置き場所を返す
 *   startFakeKeeper(t, dataDir, engine, answers)
 *                                   偽の見張り役。本物と同じ場所で待ち受け、届いた命令を書き留めて、answers の応え方で応える。テストが終わると閉じる
 *     keeper.messages               届いた命令（届いた順）
 *     keeper.connections            届いた命令ごとのつながり（messages と同じ順）
 *     keeper.closed                 切れたつながりの命令（切れた順）
 *     keeper.close()                待ち受けを閉じ、つながりをすべて切る（見張り役が終わったことにする）。閉じ終えたら resolve する
 *     answers                       命令の type ごとの応え方（下の ANSWER の関数。(socket) => void）。表にない type は ANSWER.reply('ready')
 *
 * 応え方（ANSWER）:
 *   reply(state)  { state } の 1 行を送って閉じる（本物の status、begin、end、release、stop の答えと同じ形）
 *   send(state)   { state } の 1 行を送り、つながったままにする（本物の hold、pick と同じ形。あとで writeState() で状態を送れる）
 *   lines(text)   text をそのまま送って閉じる（JSON でない行、1 行に 2 つの答え、などを確かめる）
 *   silent        何も送らず、つながったままにする（答えが来ないときを確かめる）
 *   close         何も送らずに閉じる
 *
 *   writeState(socket, state)  つながったままの hold に、{ state } の 1 行を送る
 *
 * Mac として動かしている処理（process.platform を差し替えたテストのプロセスや、test/fixtures/fake-say.js を読み込んだ子プロセス）は、
 * Mac のソケットのパスにつなぐ。Windows でテストを流すときは、そのパスで待ち受けられない（待ち受けは名前付きパイプ）ので、
 * つなぐ先を差し替えて、偽の見張り役に向ける:
 *   macRoutes(dataDir)       表のすべてのエンジンの、Mac のソケットのパスから、偽の見張り役が待ち受ける場所への表（Mac では同じパス）
 *   routeSockets(t, routes)  テストのプロセスの net.createConnection のつなぐ先を、routes で差し替える（表にない先はそのまま）。
 *                            子プロセスでは、test/fixtures/socket-routes.js を読み込み、環境変数 FAKE_SOCKET_ROUTES に表を渡す
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { lookup } = require('../helpers');
const { ENGINES } = require('../../scripts/engines/catalog');
const { enginePaths } = require('../../scripts/engines/engine-files');

/**
 * 偽の見張り役が待ち受ける形を決める OS（Windows なら名前付きパイプ、それ以外はソケット）。
 * process.platform を差し替えるテストがあるので、テストを流している OS は、パスの区切り文字で見分ける
 */
const LISTEN_PLATFORM = lookup({ '\\': 'win32' }, path.sep, 'darwin');

/** データフォルダを作り、テストが終わったら消す（Mac のソケットのパスの上限に収まるよう、名前を短くする） */
function makeDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** setup で入れたことにする（入れ終えて確かめた state.json と、中身のない実行ファイル） */
function installEngine(dataDir, engine, platform = process.platform) {
  const paths = enginePaths(dataDir, engine, platform);
  fs.mkdirSync(paths.install, { recursive: true });
  fs.writeFileSync(paths.executable, '');
  fs.writeFileSync(paths.state, JSON.stringify({ engine: engine.name, version: engine.version, status: 'done', installDir: paths.install }));
  return paths;
}

const line = (value) => `${JSON.stringify(value)}\n`;
const writeState = (socket, state) => socket.write(line({ state }));

const ANSWER = {
  reply: (state) => (socket) => socket.end(line({ state })),
  send: (state) => (socket) => writeState(socket, state),
  lines: (text) => (socket) => socket.end(text),
  silent: () => {},
  close: (socket) => socket.destroy(),
};

async function startFakeKeeper(t, dataDir, engine, answers = {}) {
  const keeper = { messages: [], connections: [], closed: [] };
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    let pending = '';
    socket.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const text of lines) {
        const message = JSON.parse(text);
        keeper.messages.push(message);
        keeper.connections.push(socket);
        socket.once('close', () => keeper.closed.push(message));
        lookup(answers, message.type, ANSWER.reply('ready'))(socket);
      }
    });
  });
  const paths = enginePaths(dataDir, engine, LISTEN_PLATFORM);
  // Mac のソケットは、エンジンのフォルダの中に作る（エンジンを入れていなくても待ち受けられるよう、フォルダを作る）
  fs.mkdirSync(paths.base, { recursive: true });
  server.listen(paths.keeperSocket);
  await once(server, 'listening');
  keeper.close = () => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(() => resolve()));
  };
  t.after(() => {
    keeper.close();
  });
  return keeper;
}

function macRoutes(dataDir) {
  return Object.fromEntries(
    ENGINES.map((engine) => [enginePaths(dataDir, engine, 'darwin').keeperSocket, enginePaths(dataDir, engine, LISTEN_PLATFORM).keeperSocket]),
  );
}

function routeSockets(t, routes) {
  const realCreateConnection = net.createConnection;
  t.mock.method(net, 'createConnection', (address, ...rest) => realCreateConnection(lookup(routes, address, address), ...rest));
}

module.exports = { makeDataDir, installEngine, startFakeKeeper, ANSWER, writeState, macRoutes, routeSockets };
