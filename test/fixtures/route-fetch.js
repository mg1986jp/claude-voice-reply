/**
 * テスト用: fetch の行き先を差し替える（本物の GitHub やエンジンにつながないため）
 *
 *   const fetch = routedFetch(routes, realFetch)
 *     routes      origin（https://github.com、http://127.0.0.1:10101 など）から、行き先の URL（偽の GitHub、偽のエンジン）への表。
 *                 表は、テストの途中で書き換えてよい（エンジンを起動したことにして、行き先を偽のエンジンにする、など）。
 *                 表にない origin への要求は、どこにも送らずに、つながらない例外にする
 *     realFetch   表にある要求を送る fetch（初期値は、routedFetch() を呼んだときの globalThis.fetch）
 *   unreachableUrl(t)  何も待ち受けていないことにする URL（エンジンが動いていないとき）。テスト t が終わるまで globalThis.fetch を
 *                 差し替え、この URL への要求だけを、どこにも送らずに、つながらない例外にする（ほかの要求は、そのまま送る）
 *
 * routedFetch() の行き先は、要求のたびに表から引く。routedFetch() が返す fetch を globalThis.fetch に入れるのは、使う側が行う。
 *
 * つながらない例外は、本物の fetch が、何も待ち受けていない 127.0.0.1 のポートにつなごうとしたときに投げるものと同じ形にする
 * （test/route-fetch.test.js で、本物と比べる）。空いているポートを取って、閉じてから使うことはしない。閉じたあとに、同時に流れている
 * ほかのテストのサーバーが同じポートを取ると、つながらないはずの相手から答えが返るため（issue #89）。
 */
'use strict';

const { getSystemErrorMap } = require('node:util');
const { lookup } = require('../helpers');

/** 本物の fetch（1 つのテストで unreachableUrl() を何回呼んでも、差し替えた fetch を重ねないため） */
const REAL_FETCH = globalThis.fetch;
/** unreachableUrl() の URL。fetch の決まりで止められているポート（9）なので、差し替えを通らなくても、どこにもつながない */
const UNREACHABLE_URL = 'http://127.0.0.1:9';
/** URL にポートを書いていないときのポート */
const DEFAULT_PORTS = { 'http:': 80, 'https:': 443 };
/** ECONNREFUSED の番号（OS ごとに違う） */
const [REFUSED_ERRNO] = [...getSystemErrorMap()].find(([, [name]]) => name === 'ECONNREFUSED');

/** どこにも送らずに、つながらない例外にする（相手は、どのホストでも 127.0.0.1 だったことにする） */
async function refuse(input) {
  const url = new URL(input);
  const address = '127.0.0.1';
  const port = Number(url.port) || DEFAULT_PORTS[url.protocol];
  const cause = new Error(`connect ECONNREFUSED ${address}:${port}`);
  throw new TypeError('fetch failed', { cause: Object.assign(cause, { errno: REFUSED_ERRNO, code: 'ECONNREFUSED', syscall: 'connect', address, port }) });
}

function routedFetch(routes, realFetch = globalThis.fetch) {
  return (input, options) => {
    const url = new URL(input);
    const answers = { true: () => realFetch(`${routes[url.origin]}${url.pathname}${url.search}`, options), false: () => refuse(url) };
    return answers[String(Object.hasOwn(routes, url.origin))]();
  };
}

/** 上の説明のとおり */
function unreachableUrl(t) {
  t.mock.method(globalThis, 'fetch', (input, options) => lookup({ [UNREACHABLE_URL]: refuse }, new URL(input).origin, REAL_FETCH)(input, options));
  return UNREACHABLE_URL;
}

module.exports = { routedFetch, unreachableUrl };
