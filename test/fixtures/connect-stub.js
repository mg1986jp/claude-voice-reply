/**
 * テスト用: どこにもつながせない（node --require で、no-real-engine.js より先に読み込ませる。test/no-real-engine.test.js）
 *
 * net.Socket の connect() を、つながずに失敗させ（ECONNREFUSED）、つなごうとした先を環境変数 CONNECT_STUB_LOG のファイルに 1 行ずつ
 * 書き足すものに差し替える。no-real-engine.js は、読み込んだときの connect() を「止めないときに呼ぶもの」として受け取るので、
 * これを先に読み込ませると、no-real-engine.js が止めなかったつなぎだけが、ここに書かれる（止め損なっても、外にはつながない）。
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');

net.Socket.prototype.connect = function connectNowhere(...args) {
  const first = { true: () => args[0][0], false: () => args[0] }[String(Array.isArray(args[0]))]();
  const target = { true: () => first, false: () => ({ port: first, host: args[1] }) }[String(typeof first === 'object' && first !== null)]();
  fs.appendFileSync(process.env.CONNECT_STUB_LOG, `${target.host ?? 'localhost'}:${target.port}\n`);
  process.nextTick(() => this.destroy(Object.assign(new Error('どこにもつながない'), { code: 'ECONNREFUSED' })));
  return this;
};
