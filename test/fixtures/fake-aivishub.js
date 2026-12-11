/**
 * テストの中で動く偽の AivisHub（声のモデルの一覧の API と、試し聞きの音声を返すだけ。node:http）
 *
 *   const hub = await startFakeAivisHub(t, { models, samples, plan })
 *     hub.url          つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない。engine-ports.js>）。テストが終わると閉じる
 *     hub.apiUrl       一覧の API の場所（hub.url の /v1。catalog.js の hub.apiUrl と同じ形）
 *     hub.requests     届いた要求の path と、一覧の要求ならページ（{ path, page }。届いた順）
 *
 *   models   一覧の API（/v1/aivm-models/search?limit=（件数）&page=（ページ））が返すモデル（AivisHub の答えの aivm_models の形）。
 *            limit 件ずつに分けて、total に全部の件数を入れて返す
 *   samples  試し聞きの音声の path（/samples/a.wav など）ごとの中身（Buffer）。表にない path は 404
 *   plan     path ごとの応え方。表にない path は、上のとおりに返す
 *            { [path]: fail(500) }   その status で失敗を返す
 *            { [path]: body(value) } 200 で、value を JSON にして返す（答えの形が違うとき）
 *            { [path]: trickle({ chunk, total, stats }) }  200 で、中身を chunk バイトずつ、受け手が読むのに合わせて（受け手の読みが
 *                                    追いつくのを待ってから次を書く）、合わせて total バイトまで返す（Content-Length は付けない）。
 *                                    受け手が途中でつなぎを切ったら、そこで返すのをやめる。返した大きさを stats.sent に、つなぎが
 *                                    閉じたら stats.closed に true を書く
 *
 * テストでは、AivisHub の本物の場所（https://api.aivis-project.com、https://assets.aivis-project.com）への要求を、fetch の行き先を
 * 差し替えて、ここに届ける（test/fixtures/route-fetch.js）。本物の AivisHub にはつながない（test/fixtures/no-real-engine.js が止める）。
 */
'use strict';

const http = require('node:http');
const { lookup } = require('../helpers');
const { listenOutsideEnginePorts } = require('./engine-ports');

/** 一覧の API の path */
const SEARCH_PATH = '/v1/aivm-models/search';

/** plan に入れる応え: その status で失敗を返す */
const fail = (status) => ({ res }) => res.writeHead(status).end('injected failure');
/** plan に入れる応え: 200 で value を JSON にして返す */
const body = (value) => ({ res }) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};

/** plan に入れる応え: 中身を少しずつ返す（上の説明） */
const trickle = ({ chunk, total, stats }) => async ({ res }) => {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
  const piece = Buffer.alloc(chunk, 1);
  // events.once() は 'error' で reject するので、使わない（待っていない間の reject を残さない）
  const eventOf = (name) => new Promise((resolve) => res.once(name, resolve));
  const closed = eventOf('close');
  closed.then(() => {
    stats.closed = true;
  });
  while (stats.sent < total && !res.destroyed) {
    stats.sent += chunk;
    // 書いた分を受け手が読みきるか、つなぎが切れるまで待つ
    await lookup({ false: () => Promise.race([eventOf('drain'), closed]) }, String(res.write(piece)), () => Promise.resolve())();
  }
  res.end();
};

/** 一覧の API の応え: limit 件ずつに分けたうちの page ページ目 */
const searchAnswer = ({ res, query, models }) => {
  const limit = Number(query.get('limit'));
  const page = Number(query.get('page'));
  body({ total: models.length, aivm_models: models.slice((page - 1) * limit, page * limit) })({ res });
};
/** 試し聞きの音声の応え（表にない path は 404） */
const sampleAnswer = ({ res, content }) =>
  lookup(
    {
      true: () => res.writeHead(404).end('Not Found'),
      false: () => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length });
        res.end(content);
      },
    },
    String(content === null),
  )();

async function startFakeAivisHub(t, { models = [], samples = {}, plan = {} } = {}) {
  const hub = { url: '', apiUrl: '', requests: [] };
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fake-aivishub');
    hub.requests.push({ path: pathname, page: lookup({ [SEARCH_PATH]: Number(searchParams.get('page')) }, pathname, null) });
    const answer = lookup(plan, pathname, lookup({ [SEARCH_PATH]: searchAnswer }, pathname, sampleAnswer));
    answer({ res, query: searchParams, models, content: lookup(samples, pathname, null) });
  });
  // エンジンの表のポートの外で待ち受ける（engine-ports.js）
  hub.url = `http://127.0.0.1:${await listenOutsideEnginePorts(server)}`;
  hub.apiUrl = `${hub.url}/v1`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return hub;
}

/**
 * AivisHub の答えの 1 件（aivm_models の要素）を作る。speakers は [{ uuid, name, styles: [{ name, audio }] }]（audio は試し聞きの音声の
 * URL。null なら voice_samples を空にする）。file は AIVMX のファイルに足す項目（null なら、AIVMX のファイルを入れない）
 */
function hubModel({ uuid, name, downloads = 0, speakers = [], file = {}, category = 'voice' }) {
  const aivmx = { model_type: 'AIVMX', file_size: 250_000_000, version: '1.0.0', license_type: 'ACML 1.0', license_text: null, ...file };
  return {
    aivm_model_uuid: uuid,
    name,
    category,
    total_download_count: downloads,
    model_files: lookup({ true: [{ model_type: 'AIVM' }] }, String(file === null), [{ model_type: 'AIVM' }, aivmx]),
    speakers: speakers.map((speaker) => ({
      aivm_speaker_uuid: speaker.uuid,
      name: speaker.name,
      styles: speaker.styles.map((style) => ({
        name: style.name,
        voice_samples: lookup({ true: [] }, String(style.audio === null), [{ audio_url: style.audio, transcript: '試し聞きの文' }]),
      })),
    })),
  };
}

module.exports = { startFakeAivisHub, hubModel, fail, body, trickle, SEARCH_PATH };
