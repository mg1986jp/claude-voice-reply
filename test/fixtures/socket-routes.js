/**
 * テスト用: net.createConnection のつなぐ先を差し替える（node --require で読み込む）
 *
 *   FAKE_SOCKET_ROUTES  つなぐ先のパスから、本当につなぐ先への表（JSON。test/fixtures/keeper-env.js の macRoutes() で作る）
 *
 * Mac として動く子プロセス（test/fixtures/fake-say.js を読み込んだもの）がつなぐ Mac のソケットのパスを、テストのプロセスの
 * 偽の見張り役（Windows では名前付きパイプで待ち受ける）に向けるために使う。表にない先は、そのままつなぐ。
 */
'use strict';

const net = require('node:net');
const { lookup } = require('../helpers');

const routes = JSON.parse(process.env.FAKE_SOCKET_ROUTES);
const realCreateConnection = net.createConnection;

net.createConnection = (address, ...rest) => realCreateConnection(lookup(routes, address, address), ...rest);
