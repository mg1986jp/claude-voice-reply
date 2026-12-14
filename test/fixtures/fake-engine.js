/**
 * テストの中で動く偽の AivisSpeech Engine（node:http）
 *
 *   const engine = await startFakeEngine(t, { speakers, plan, uuid, version, installs, models, enginePorts })
 *     engine.url          つなぐ URL（http://127.0.0.1:<空いているポート。エンジンの表のポートは使わない>）。テストが終わると閉じる
 *     engine.requests     届いた要求（届いた順）: { method, path, n（その path への何回目か）, speaker, text, query（本文の JSON） }
 *     engine.aborted      応えずにいる間に、つないだ側が取りやめた要求（requests と同じもの）
 *     engine.count(path)  その path に届いた要求の数
 *     engine.loaded       /initialize_speaker で読み込んだスタイル ID（文字列）
 *     engine.models       入っている声のモデル（options の models。消す要求で減る）
 *     engine.received     /aivm_models/install に届いたファイル（届いた順）: { name（ファイルの名前）, content（中身の Buffer） }
 *
 *   speakers  GET /speakers が返す一覧（初期値は まお／ノーマル だけ）
 *   installs  /aivm_models/install が成功したら、GET /speakers の一覧に足す話者（初期値は []。入れた声が一覧に出ないことになる）
 *   models    入っている声のモデル（GET /aivm_models が返すもの。初期値は []）: { uuid, speakerUuid（その声の話者）, isDefault（エンジンの
 *             初期のモデルか。初期値は false） }。読み込んであるか（is_loaded）は、その話者のスタイルを読み込んだか（engine.loaded）で決まる
 *   uuid      GET /engine_manifest が返す uuid（初期値は AivisSpeech Engine の uuid）
 *   version   GET /version が返す版（初期値は、表の AivisSpeech Engine の版より 1 段古い版）
 *   userDict  GET /user_dict が返すもの（初期値は {}）
 *   plan      path ごとに「何回目の要求に、どう応えるか」の表。表にない回は、ふつうに応える
 *               { '/synthesis': { 2: fail(500) } }   2 回目だけ失敗を返す
 *               { '/version': { other: hold } }       いつも応えずに止めておく
 *               { '/aivm_models/install': { 1: json(422, { detail: '…' }) } }  その status で、JSON を返す
 *               { '/aivm_models/install': { 1: cut } }  要求を受け取り終えてから、応えずに、つないだ線を切る
 *   enginePorts  待ち受けないポート（has(port) を持つもの。初期値は engine-ports.js の ENGINE_PORTS）。表のポートを引いた場合を
 *                起こすテストだけが渡す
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
 *   POST /aivm_models/install  multipart の file を受け取り（received に入れ）、installs の話者を一覧に足して、204
 *   GET  /aivm_models  モデルの UUID ごとの { is_loaded, is_default_model, speakers: [{ speaker: { speaker_uuid } }] }（本物にはほかの欄もある）
 *   DELETE /aivm_models/（UUID）/uninstall  そのモデルと、その話者を消して、204。入っていなければ 404
 *
 * エンジンが動いていないことにする URL（どこにもつながずに、つながらない例外にする）は、route-fetch.js の unreachableUrl() で作る。
 *
 * 待ち受けるポートは OS に選ばせるが、エンジンの表のポートを引いたら、閉じて選び直す（engine-ports.js の listenOutsideEnginePorts()。
 * わけは、engine-ports.js の頭に書いた）
 */
'use strict';

const http = require('node:http');
const { lookup, olderVersion } = require('../helpers');
const { ENGINES } = require('../../scripts/engines/catalog');
const { ENGINE_PORTS, listenOutsideEnginePorts } = require('./engine-ports');

const [AIVISSPEECH] = ENGINES;

const DEFAULT_SPEAKERS = [{ name: 'まお', speaker_uuid: 'fake-mao', styles: [{ name: 'ノーマル', id: 888753760, type: 'talk' }] }];
/** AivisSpeech Engine の /engine_manifest の uuid（scripts/engines/catalog.js と同じ値） */
const AIVISSPEECH_UUID = '1b4a5014-d9fd-11ee-b97d-83c170a68ed3';

function sendJson(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** path ごとの、ふつうの応え */
const ANSWERS = {
  '/version': ({ res, version }) => sendJson(res, version),
  '/speakers': ({ res, speakers }) => sendJson(res, speakers),
  '/aivm_models/install': ({ res, listed, installs }) => {
    listed.speakers = [...listed.speakers, ...installs];
    res.writeHead(204).end();
  },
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
  '/aivm_models': (args) => listModels(args),
};
const notFound = ({ res }) => res.writeHead(404).end();

/** 声のモデルを消す要求の path */
const uninstallPath = (uuid) => `/aivm_models/${uuid}/uninstall`;
/** GET /aivm_models の応え: 入っているモデル。読み込んであるかは、その話者のスタイルを読み込んだかで決める */
const listModels = ({ res, engine, listed }) => {
  const loadedSpeakers = listed.speakers
    .filter(({ styles }) => styles.some(({ id }) => engine.loaded.has(String(id))))
    .map((speaker) => speaker.speaker_uuid);
  const infoOf = ({ speakerUuid, isDefault = false }) => ({
    is_loaded: loadedSpeakers.includes(speakerUuid),
    is_default_model: isDefault,
    speakers: [{ speaker: { speaker_uuid: speakerUuid } }],
  });
  sendJson(res, Object.fromEntries(engine.models.map((model) => [model.uuid, infoOf(model)])));
};
/** DELETE /aivm_models/（UUID）/uninstall の応え: そのモデルと、その話者を消す（入っているモデルの path だけが、この応えになる） */
const uninstallModel = ({ res, engine, listed, record }) => {
  const [removed] = engine.models.filter(({ uuid }) => uninstallPath(uuid) === record.path);
  engine.models = engine.models.filter((model) => model !== removed);
  listed.speakers = listed.speakers.filter((speaker) => speaker.speaker_uuid !== removed.speakerUuid);
  res.writeHead(204).end();
};

/** plan に入れる応え: その status で失敗を返す */
const fail = (status) => ({ res }) => res.writeHead(status).end('injected failure');
/** plan に入れる応え: その status で、value を JSON にして返す（エンジンの失敗の答えの { detail } など） */
const json = (status, value) => ({ res }) => sendJson(res, value, status);
/** plan に入れる応え: 要求を受け取り終えてから、応えずに、つないだ線を切る */
const cut = ({ res }) => res.socket.destroy();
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
  return Buffer.concat(chunks);
}

/** 本文の multipart の file（{ name, content }）の並び。multipart でなければ空 */
const FILES_OF = {
  true: async (body, type) => {
    const form = await new Response(body, { headers: { 'Content-Type': type } }).formData();
    return Promise.all(form.getAll('file').map(async (file) => ({ name: file.name, content: Buffer.from(await file.arrayBuffer()) })));
  },
  false: async () => [],
};
const filesOf = (body, type = '') => FILES_OF[String(type.startsWith('multipart/form-data'))](body, type);

async function startFakeEngine(
  t,
  {
    speakers = DEFAULT_SPEAKERS,
    plan = {},
    uuid = AIVISSPEECH_UUID,
    version = olderVersion(AIVISSPEECH.version),
    userDict = {},
    installs = [],
    models = [],
    enginePorts = ENGINE_PORTS,
  } = {},
) {
  const counts = {};
  const engine = {
    url: '',
    requests: [],
    aborted: [],
    received: [],
    loaded: new Set(),
    models,
    count: (target) => engine.requests.filter((request) => request.path === target).length,
  };
  /** GET /speakers が返す一覧（speakers。/aivm_models/install が入れ替える） */
  const listed = { speakers };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake-engine');
    const body = await readBody(req);
    engine.received.push(...(await filesOf(body, req.headers['content-type'])));
    counts[url.pathname] = lookup(counts, url.pathname, 0) + 1;
    const record = {
      method: req.method,
      path: url.pathname,
      n: counts[url.pathname],
      speaker: url.searchParams.get('speaker'),
      text: url.searchParams.get('text'),
      query: parseJson(body.toString('utf8')),
    };
    engine.requests.push(record);
    const calls = lookup(plan, url.pathname, {});
    // 入っているモデルを消す path は、モデルごとに違うので、要求のたびに表に足す
    const answers = { ...ANSWERS, ...Object.fromEntries(engine.models.map((model) => [uninstallPath(model.uuid), uninstallModel])) };
    const answer = lookup(calls, record.n, lookup(calls, 'other', lookup(answers, url.pathname, notFound)));
    answer({ res, record, engine, speakers: listed.speakers, listed, uuid, version, userDict, installs });
  });
  engine.url = `http://127.0.0.1:${await listenOutsideEnginePorts(server, enginePorts)}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return engine;
}

module.exports = { startFakeEngine, uninstallPath, fail, json, hold, cut, DEFAULT_SPEAKERS, AIVISSPEECH_UUID };
