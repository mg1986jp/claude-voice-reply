/**
 * テスト用: 本物の読み上げエンジン（表の port）につながせない。test/run.js が、環境変数 NODE_OPTIONS の --require で、
 * テストのどのプロセスにも、そこから起動する子プロセスにも読み込ませる
 *
 * 手元の PC（127.0.0.1、localhost、::1）の、表のエンジンのポートへのつなぎは、つながずに失敗させ（ECONNREFUSED）、
 * つなごうとした先とプロセス（スクリプトの名前と pid）を、環境変数 REAL_ENGINE_LOG のファイルに 1 行ずつ書き足す。
 * test/run.js は、テストが終わったら、このファイルに何も書かれていないことを確かめる（本物のエンジンが動いている PC でも、
 * テストが本物に声を作らせないため）。
 * fetch も http も、net.Socket の connect() でつなぐので、ここを差し替えれば、どの道でもつながらない。
 * 偽のエンジン（fake-engine.js）は表の外の空いているポートで（表のポートを引いたら選び直す）、見張り役はソケットのパスで待ち受けるので、
 * ここでは止めない。fetch の行き先を偽物に書き換える道具（route-fetch.js）は、書き換えたあとの行き先につなぐので、ここでは止まらない。
 * CI の real-engine のジョブ（.github/scripts/real-engine/check.js）は、test/run.js を通らないので、本物のエンジンにつなぐ
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ENGINES } = require('../../scripts/engines/catalog');

const PORTS = new Set(ENGINES.map((engine) => engine.port));
const LOCAL_HOSTS = new Set([undefined, 'localhost', '127.0.0.1', '::1', '[::1]']);
const connect = net.Socket.prototype.connect;

/** 本物のエンジンへのつなぎを、つながずに失敗させ（ECONNREFUSED）、つなごうとした先とプロセスを REAL_ENGINE_LOG に書き足す */
function refuse(socket, target) {
  const script = path.basename(process.argv[1] ?? 'node');
  fs.appendFileSync(process.env.REAL_ENGINE_LOG, `${target.host ?? 'localhost'}:${target.port}  ${script}（pid ${process.pid}）\n`);
  const error = Object.assign(new Error(`本物のエンジン（${target.port}）にはつながない`), { code: 'ECONNREFUSED' });
  process.nextTick(() => socket.destroy(error));
  return socket;
}

net.Socket.prototype.connect = function connectUnlessRealEngine(...args) {
  // net.connect() は、引数をそろえた配列（[options, callback]）を 1 つ渡す。socket.connect(port, host) と呼ばれることもある
  const first = { true: () => args[0][0], false: () => args[0] }[String(Array.isArray(args[0]))]();
  // first が options（オブジェクト）なら、その port と host。ポートの数なら、2 つ目の引数が host
  const isOptions = typeof first === 'object' && first !== null;
  const target = { true: () => first, false: () => ({ port: first, host: args[1] }) }[String(isOptions)]();
  const toRealEngine = PORTS.has(Number(target.port)) && LOCAL_HOSTS.has(target.host);
  return { true: () => refuse(this, target), false: () => connect.apply(this, args) }[String(toRealEngine)]();
};
