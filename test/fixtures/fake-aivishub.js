/**
 * テストの中で動く偽の AivisHub（声のモデルの一覧と情報の API、声の DL、試し聞きの音声を返すだけ。node:http）
 *
 *   const hub = await startFakeAivisHub(t, { models, samples, details, files, plan })
 *     hub.url          つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない。engine-ports.js>）。テストが終わると閉じる
 *     hub.apiUrl       一覧の API の場所（hub.url の /v1。catalog.js の hub.apiUrl と同じ形）
 *     hub.requests     届いた要求の path と、一覧の要求ならページ（{ path, page }。届いた順）
 *
 *   models   一覧の API（/v1/aivm-models/search?limit=（件数）&page=（ページ））が返すモデル（AivisHub の答えの aivm_models の形）。
 *            limit 件ずつに分けて、total に全部の件数を入れて返す
 *   details  声の情報の API（/v1/aivm-models/（UUID））が返すもの（UUID ごと。hubDetails() で作る）。表にない UUID は 404
 *   files    DL する AIVMX の中身（UUID ごとの Buffer）。DL の入り口（/v1/aivm-models/（UUID）/download?model_type=AIVMX）は、本物と同じく
 *            307 で DOWNLOAD_ORIGIN の filePath(uuid) に転送し、そこで中身を返す（転送先は https の URL だけがたどられるので、
 *            DOWNLOAD_ORIGIN への要求も、fetch の行き先を差し替えて、ここに届ける）。表にない UUID と、model_type が AIVMX でない要求は 404
 *   samples  試し聞きの音声の path（/samples/a.wav など）ごとの中身（Buffer）。表にない path は 404
 *   plan     path ごとの応え方。表にない path は、上のとおりに返す
 *            { [path]: fail(500) }   その status で失敗を返す。fail(429, { 'Retry-After': '30' }) のように、ヘッダーも付けられる
 *            { [path]: redirect(location, 302) }  location に転送する（location が null なら、Location を付けない）。status の初期値は 307
 *            { [path]: hold }        応えずに止めておく
 *            { [path]: cut(content) }  200 で、中身の半分を送ってから、つないだ線を切る
 *            { [path]: stall(content) }  200 で、中身の半分を送ってから、何も送らずに止めておく
 *            { [path]: body(value) } 200 で、value を JSON にして返す（答えの形が違うとき）
 *            { [path]: trickle({ chunk, total, stats }) }  200 で、中身を chunk バイトずつ、受け手が読むのに合わせて（受け手の読みが
 *                                    追いつくのを待ってから次を書く）、合わせて total バイトまで返す（Content-Length は付けない）。
 *                                    受け手が途中でつなぎを切ったら、そこで返すのをやめる。返した大きさを stats.sent に、つなぎが
 *                                    閉じたら stats.closed に true を書く
 *
 * テストでは、AivisHub の本物の場所（https://api.aivis-project.com、https://assets.aivis-project.com（DOWNLOAD_ORIGIN））への要求を、
 * fetch の行き先を差し替えて、ここに届ける（test/fixtures/route-fetch.js）。本物の AivisHub にはつながない（test/fixtures/no-real-engine.js が止める）。
 */
'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const { lookup } = require('../helpers');
const { listenOutsideEnginePorts } = require('./engine-ports');

/** 一覧の API の path */
const SEARCH_PATH = '/v1/aivm-models/search';
/** 声の情報の API の path */
const detailsPath = (uuid) => `/v1/aivm-models/${uuid}`;
/** DL の入り口の path */
const downloadPath = (uuid) => `${detailsPath(uuid)}/download`;
/** DL の入り口の転送先（本当の置き場所）の、場所と path */
const DOWNLOAD_ORIGIN = 'https://assets.aivis-project.com';
const filePath = (uuid) => `/files/${uuid}.aivmx`;

/** plan に入れる応え: その status で失敗を返す */
const fail = (status, headers = {}) => ({ res }) => res.writeHead(status, headers).end('injected failure');
/** plan に入れる応え: location に転送する（null なら Location を付けない） */
const redirect = (location, status = 307) => ({ res }) =>
  res.writeHead(status, lookup({ null: {} }, String(location), { Location: location })).end();
/** plan に入れる応え: 応えずに止めておく */
const hold = () => {};
/** 中身の半分を送り、そのあとで next(res) をする応え */
const sendHalf = (content, next) => ({ res }) => {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length });
  res.write(content.subarray(0, Math.floor(content.length / 2)), () => next(res));
};
/** plan に入れる応え: 中身の半分を送ってから、つないだ線を切る */
const cut = (content) => sendHalf(content, (res) => res.socket.destroy());
/** plan に入れる応え: 中身の半分を送ってから、何も送らずに止めておく */
const stall = (content) => sendHalf(content, () => {});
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
/** 中身（試し聞きの音声か、DL する AIVMX）の応え（表にない path は 404） */
const contentAnswer = ({ res, content }) =>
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

/** DL の入り口の応え: model_type が AIVMX なら、本当の置き場所に転送する。ほかは 404 */
const downloadAnswer = (uuid) => ({ res, query }) =>
  lookup({ AIVMX: redirect(`${DOWNLOAD_ORIGIN}${filePath(uuid)}`) }, String(query.get('model_type')), fail(404))({ res });

async function startFakeAivisHub(t, { models = [], samples = {}, details = {}, files = {}, plan = {} } = {}) {
  const hub = { url: '', apiUrl: '', requests: [] };
  /** path ごとの、ふつうの応え（一覧、声の情報、DL の入り口）。表にない path は、中身の応え（contentAnswer） */
  const answers = Object.fromEntries([
    [SEARCH_PATH, searchAnswer],
    ...Object.entries(details).map(([uuid, value]) => [detailsPath(uuid), body(value)]),
    ...Object.keys(files).map((uuid) => [downloadPath(uuid), downloadAnswer(uuid)]),
  ]);
  const contents = { ...samples, ...Object.fromEntries(Object.entries(files).map(([uuid, content]) => [filePath(uuid), content])) };
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fake-aivishub');
    hub.requests.push({ path: pathname, page: lookup({ [SEARCH_PATH]: Number(searchParams.get('page')) }, pathname, null) });
    const answer = lookup(plan, pathname, lookup(answers, pathname, contentAnswer));
    answer({ res, query: searchParams, models, content: lookup(contents, pathname, null) });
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

/**
 * 声の情報の API の答えを作る。content は DL する AIVMX の中身（大きさと checksum は、ここから決める）。speakers は
 * [{ uuid, name, styles: [（スタイルの名前）] }]。file は AIVMX のファイルに足す項目（checksum を変えるときなど）、others は、そのほかの
 * ファイル（前の版の AIVMX など）で、AIVMX のファイルの前に置く
 */
function hubDetails({ uuid, name, content, speakers = [], version = '1.0.0', file = {}, others = [] }) {
  const aivmx = { model_type: 'AIVMX', version, file_size: content.length, checksum: crypto.createHash('sha256').update(content).digest('hex'), ...file };
  return {
    aivm_model_uuid: uuid,
    name,
    model_files: [{ model_type: 'AIVM', version, file_size: 1, checksum: '' }, ...others, aivmx],
    speakers: speakers.map((speaker) => ({ aivm_speaker_uuid: speaker.uuid, name: speaker.name, styles: speaker.styles.map((style) => ({ name: style })) })),
  };
}

module.exports = {
  startFakeAivisHub, hubModel, hubDetails, fail, body, trickle, redirect, hold, cut, stall, SEARCH_PATH, DOWNLOAD_ORIGIN, detailsPath, downloadPath, filePath,
};
