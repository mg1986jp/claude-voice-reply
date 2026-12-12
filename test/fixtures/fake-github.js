/**
 * テストの中で動く偽の GitHub（リリースの配布物を返すだけ。node:http）
 *
 *   const github = await startFakeGitHub(t, { files, plan })
 *     github.url          つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない。engine-ports.js>）。テストが終わると閉じる
 *     github.requests     届いた要求の path（届いた順）
 *
 *   files  path（/（オーナー）/（名前）/releases/download/（版）/（ファイル名））ごとの中身（Buffer）
 *   plan   path ごとの応え方。表にない path は、files の中身を返す（files にもなければ 404）
 *            { [path]: fail(500) }   その status で失敗を返す
 *            { [path]: redirect(location) }  location に転送する（302）
 *            { [path]: hold }        何も返さずに止めておく
 *            { [path]: cut }         中身の半分を送ってから、つないだ線を切る
 *
 * 中身は CHUNK_BYTES ずつ分けて送る（受け取る側に、何回かに分かれて届くようにするため）。
 * テストでは、fetch の行き先を差し替えて、https://github.com への要求をここに届ける（本物の GitHub にはつながない）。
 */
'use strict';

const http = require('node:http');
const { lookup } = require('../helpers');
const { listenOutsideEnginePorts } = require('./engine-ports');

const CHUNK_BYTES = 64 * 1024;

/** 中身を CHUNK_BYTES ずつに分ける */
function chunksOf(content) {
  return Array.from({ length: Math.ceil(content.length / CHUNK_BYTES) }, (_, i) => content.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
}

/** ふつうの応え: 中身を分けて送る */
const send = ({ res, content }) => {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length });
  for (const chunk of chunksOf(content)) res.write(chunk);
  res.end();
};
/** files にない path */
const notFound = ({ res }) => res.writeHead(404).end('Not Found');

/** plan に入れる応え: その status で失敗を返す */
const fail = (status) => ({ res }) => res.writeHead(status).end('injected failure');
/** plan に入れる応え: location に転送する */
const redirect = (location) => ({ res }) => res.writeHead(302, { Location: location }).end();
/** plan に入れる応え: 何も返さずに止めておく */
const hold = () => {};
/** plan に入れる応え: 中身の半分を送ってから、つないだ線を切る */
const cut = ({ res, content }) => {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length });
  res.write(content.subarray(0, Math.floor(content.length / 2)), () => res.socket.destroy());
};

async function startFakeGitHub(t, { files = {}, plan = {} } = {}) {
  const github = { url: '', requests: [] };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://fake-github');
    github.requests.push(pathname);
    const content = lookup(files, pathname, null);
    const answer = lookup(plan, pathname, lookup({ true: notFound, false: send }, String(content === null)));
    answer({ res, content });
  });
  // エンジンの表のポートの外で待ち受ける（engine-ports.js）
  github.url = `http://127.0.0.1:${await listenOutsideEnginePorts(server)}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return github;
}

module.exports = { startFakeGitHub, fail, redirect, hold, cut, CHUNK_BYTES };
