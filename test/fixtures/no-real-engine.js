/**
 * テスト用: 本物の読み上げエンジン（表の port）と、本物の AivisHub につながせない。test/run.js が、環境変数 NODE_OPTIONS の --require で、
 * テストのどのプロセスにも、そこから起動する子プロセスにも読み込ませる
 *
 * 手元の PC（127.0.0.1、localhost、::1）の、表のエンジンのポートへのつなぎと、AivisHub の本物の場所（aivis-project.com とその下の
 * ホスト。一覧の API の api.aivis-project.com、試し聞きの音声の assets.aivis-project.com など。ポートは問わない）へのつなぎは、
 * つながずに失敗させ（ECONNREFUSED）、つなごうとした先とプロセス（スクリプトの名前と pid）を、環境変数 REAL_ENGINE_LOG のファイルに
 * 1 行ずつ書き足す。test/run.js は、テストが終わったら、このファイルに何も書かれていないことを確かめる（本物のエンジンが動いている PC でも、
 * テストが本物に声を作らせず、AivisHub に何も送らないため。AivisHub は、偽の AivisHub（fake-aivishub.js）に行き先を差し替える）。
 * fetch も http も https も、net.Socket の connect() でつなぐので（https の TLSSocket も net.Socket を受け継ぐ）、ここを差し替えれば、
 * どの道でもつながらない（名前を引く前に止めるので、DNS にも問い合わせない）。
 * 止めるポートは、engine-ports.js の ENGINE_PORTS（偽のサーバーが待ち受けないポートと同じ一覧）。偽のサーバー（偽のエンジン、偽の GitHub、
 * 偽の GitHub の API、偽の AivisHub）は表の外の空いているポートで（表のポートを引いたら選び直す。engine-ports.js）、見張り役は
 * ソケットのパスで待ち受けるので、ここでは止めない。fetch の行き先を偽物に書き換える道具（route-fetch.js）は、書き換えたあとの行き先につなぐので、ここでは止まらない。
 * CI の real-engine のジョブ（.github/scripts/real-engine/check.js）は、test/run.js を通らないので、本物のエンジンにつなぐ
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { ENGINE_PORTS } = require('./engine-ports');

const LOCAL_HOSTS = new Set([undefined, 'localhost', '127.0.0.1', '::1', '[::1]']);
/** AivisHub の本物の場所（catalog.js の hub の apiUrl と pageUrl、AivisHub が返す試し聞きの音声の URL）のドメイン */
const HUB_DOMAIN = 'aivis-project.com';
/** AivisHub の本物の場所か（HUB_DOMAIN そのものか、その下のホスト。大文字と小文字は区別しない） */
const isRealHub = (host) => typeof host === 'string' && `.${host.toLowerCase()}`.endsWith(`.${HUB_DOMAIN}`);
const connect = net.Socket.prototype.connect;

/** 本物のエンジンか AivisHub へのつなぎを、つながずに失敗させ（ECONNREFUSED）、つなごうとした先とプロセスを REAL_ENGINE_LOG に書き足す */
function refuse(socket, target) {
  const script = path.basename(process.argv[1] ?? 'node');
  fs.appendFileSync(process.env.REAL_ENGINE_LOG, `${target.host ?? 'localhost'}:${target.port}  ${script}（pid ${process.pid}）\n`);
  const error = Object.assign(new Error(`本物のエンジンか AivisHub（${target.host ?? 'localhost'}:${target.port}）にはつながない`), { code: 'ECONNREFUSED' });
  process.nextTick(() => socket.destroy(error));
  return socket;
}

net.Socket.prototype.connect = function connectUnlessRealEngine(...args) {
  // net.connect() は、引数をそろえた配列（[options, callback]）を 1 つ渡す。socket.connect(port, host) と呼ばれることもある
  const first = { true: () => args[0][0], false: () => args[0] }[String(Array.isArray(args[0]))]();
  // first が options（オブジェクト）なら、その port と host。ポートの数なら、2 つ目の引数が host
  const isOptions = typeof first === 'object' && first !== null;
  const target = { true: () => first, false: () => ({ port: first, host: args[1] }) }[String(isOptions)]();
  const toRealEngine = ENGINE_PORTS.has(Number(target.port)) && LOCAL_HOSTS.has(target.host);
  return { true: () => refuse(this, target), false: () => connect.apply(this, args) }[String(toRealEngine || isRealHub(target.host))]();
};
