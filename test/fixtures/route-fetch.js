/**
 * テスト用: fetch の行き先を差し替える（本物の GitHub やエンジンにつながないため）
 *
 *   const fetch = routedFetch(routes, blockedUrl)
 *     routes      origin（https://github.com、http://127.0.0.1:10101 など）から、行き先の URL（偽の GitHub、偽のエンジン）への表。
 *                 表は、テストの途中で書き換えてよい（エンジンを起動したことにして、行き先を偽のエンジンにする、など）
 *     blockedUrl  何も待ち受けていない URL（fake-engine.js の closedUrl()）。表にない origin への要求は、ここに送る（つながらずに失敗する）
 *
 * 行き先は、要求のたびに表から引く。差し替えた fetch を globalThis.fetch に入れるのは、使う側が行う。
 */
'use strict';

const { lookup } = require('../helpers');

function routedFetch(routes, blockedUrl, realFetch = globalThis.fetch) {
  return (input, options) => {
    const url = new URL(input);
    return realFetch(`${lookup(routes, url.origin, blockedUrl)}${url.pathname}${url.search}`, options);
  };
}

module.exports = { routedFetch };
