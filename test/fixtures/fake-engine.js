/**
 * テストの中で動く偽の AivisSpeech Engine（node:http）
 *
 *   const engine = await startFakeEngine(t, { speakers, plan, uuid, version, enginePorts })
 *     engine.url          つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない>）。テストが終わると閉じる
 *     engine.requests     届いた要求（届いた順）: { path, n（その path への何回目か）, speaker, text, query（本文の JSON） }
 *     engine.aborted      応えずにいる間に、つないだ側が取りやめた要求（requests と同じもの）
 *     engine.count(path)  その path に届いた要求の数
 *     engine.loaded       /initialize_speaker で読み込んだスタイル ID（文字列）
 *
 *   speakers  GET /speakers が返す一覧（初期値は まお／ノーマル だけ）
 *   uuid      GET /engine_manifest が返す uuid（初期値は AivisSpeech Engine の uuid）
 *   version   GET /version が返す版（初期値は、表の AivisSpeech Engine の版より 1 段古い版）
 *   userDict  GET /user_dict が返すもの（初期値は {}）
 *   plan      path ごとに「何回目の要求に、どう応えるか」の表。表にない回は、ふつうに応える
 *               { '/synthesis': { 2: fail(500) } }   2 回目だけ失敗を返す
 *               { '/version': { other: hold } }       いつも応えずに止めておく
 *   enginePorts  待ち受けないポート（has(port) を持つもの。初期値は ENGINE_PORTS）。表のポートを引いた場合を起こすテストだけが渡す
 *
 * ふつうの応え:
 *   GET  /version      version
 *   GET  /speakers     speakers
 *   GET  /engine_manifest  { uuid, name: 'Fake Engine' }
 *   POST /audio_query  { accent_phrases: [], speedScale: 1, text }（本物にはない text を入れて、synthesis に読む文章を伝える）
 *   POST /synthesis    「WAV:<audio_query の text>」というバイト列（本物の WAV ではない。偽の再生で、どの文かを見分けるため）
 *   POST /initialize_speaker  中身のない 204（声を前もって読み込んだことにする。そのスタイルを読み込んだものとして覚える）
 *   GET  /is_initialized_speaker  そのスタイルを /initialize_speaker で読み込んだか（true か false）
 *   GET  /user_dict    ユーザー辞書（userDict。初期値は {}）
 *
 *   closedUrl(enginePorts)  何も待ち受けていない URL（エンジンが動いていないとき。エンジンの表のポートは使わない）
 *
 * 待ち受けるポートは OS に選ばせるが、エンジンの表のポート（ENGINE_PORTS）を引いたら、閉じて選び直す。OS が選ぶポートの範囲
 * （Mac では 49152〜65535）には、表のポート（VOICEVOX ENGINE のポート）が入り、そこで待ち受けると、test/fixtures/no-real-engine.js が、
 * 偽のエンジンへのつなぎまで、本物へのつなぎとして止めてしまうため
 */
'use strict';

const http = require('node:http');
const { once } = require('node:events');
const { lookup, olderVersion } = require('../helpers');
const { ENGINES } = require('../../scripts/engines/catalog');

const [AIVISSPEECH] = ENGINES;
/** エンジンの表のポート（本物のエンジンのポート）。偽のエンジンは、ここでは待ち受けない */
const ENGINE_PORTS = new Set(ENGINES.map((engine) => engine.port));

/**
 * server を、127.0.0.1 の、OS が選んだ空いているポートで待ち受けさせ、そのポートを返す。
 * 選ばれたポートが enginePorts に入っていれば、閉じて選び直す（入っていなければ、そのまま使う）
 */
async function listenOutsideEnginePorts(server, enginePorts) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const next = {
    true: async () => {
      server.close();
      await once(server, 'close');
      return listenOutsideEnginePorts(server, enginePorts);
    },
    false: async () => port,
  };
  return next[String(enginePorts.has(port))]();
}

const DEFAULT_SPEAKERS = [{ name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: 888753760, type: 'talk' }] }];
/** AivisSpeech Engine の /engine_manifest の uuid（scripts/engines/catalog.js と同じ値） */
const AIVISSPEECH_UUID = '1b4a5014-d9fd-11ee-b97d-83c170a68ed3';

function sendJson(res, value) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** path ごとの、ふつうの応え */
const ANSWERS = {
  '/version': ({ res, version }) => sendJson(res, version),
  '/speakers': ({ res, speakers }) => sendJson(res, speakers),
  '/engine_manifest': ({ res, uuid }) => sendJson(res, { uuid, name: 'Fake Engine' }),
  '/audio_query': ({ res, record }) => sendJson(res, { accent_phrases: [], speedScale: 1, text: record.text }),
  '/synthesis': ({ res, record }) => {
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.end(Buffer.from(`WAV:${record.query.text}`, 'utf8'));
  },
  '/initialize_speaker': ({ res, record, engine }) => {
    engine.loaded.add(record.speaker);
    res.writeHead(204).end();
  },
  '/is_initialized_speaker': ({ res, record, engine }) => sendJson(res, engine.loaded.has(record.speaker)),
  '/user_dict': ({ res, userDict }) => sendJson(res, userDict),
};
const notFound = ({ res }) => res.writeHead(404).end();

/** plan に入れる応え: その status で失敗を返す */
const fail = (status) => ({ res }) => res.writeHead(status).end('injected failure');
/** plan に入れる応え: 応えずに止めておく。つないだ側が取りやめたら aborted に入れる */
const hold = ({ res, record, engine }) => res.on('close', () => engine.aborted.push(record));

/** 本文の JSON。JSON でなければ null */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function startFakeEngine(
  t,
  {
    speakers = DEFAULT_SPEAKERS,
    plan = {},
    uuid = AIVISSPEECH_UUID,
    version = olderVersion(AIVISSPEECH.version),
    userDict = {},
    enginePorts = ENGINE_PORTS,
  } = {},
) {
  const counts = {};
  const engine = {
    url: '',
    requests: [],
    aborted: [],
    loaded: new Set(),
    count: (target) => engine.requests.filter((request) => request.path === target).length,
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake-engine');
    const body = await readBody(req);
    counts[url.pathname] = lookup(counts, url.pathname, 0) + 1;
    const record = {
      path: url.pathname,
      n: counts[url.pathname],
      speaker: url.searchParams.get('speaker'),
      text: url.searchParams.get('text'),
      query: parseJson(body),
    };
    engine.requests.push(record);
    const calls = lookup(plan, url.pathname, {});
    const answer = lookup(calls, record.n, lookup(calls, 'other', lookup(ANSWERS, url.pathname, notFound)));
    answer({ res, record, engine, speakers, uuid, version, userDict });
  });
  engine.url = `http://127.0.0.1:${await listenOutsideEnginePorts(server, enginePorts)}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return engine;
}

/** 何も待ち受けていない URL（表の外の空いているポートを取って、すぐに閉じる）。enginePorts は startFakeEngine() と同じ */
async function closedUrl(enginePorts = ENGINE_PORTS) {
  const server = http.createServer();
  const port = await listenOutsideEnginePorts(server, enginePorts);
  server.close();
  await once(server, 'close');
  return `http://127.0.0.1:${port}`;
}

module.exports = { startFakeEngine, closedUrl, fail, hold, DEFAULT_SPEAKERS, AIVISSPEECH_UUID, ENGINE_PORTS };
