/**
 * AivisHub の声の一覧（/voice-reply:fullvoice。#68）
 *
 *   loadHubModels(hubDir, hub, now)  一覧を返す。hubDir の models.json に取っておき、取ってから MAX_AGE_MS たつまでは問い合わせない。
 *                                    たっていたら、一覧の API（hub.apiUrl の /aivm-models/search）に、1 回 hub.pageSize 件ずつ、
 *                                    順に問い合わせて全部を取り、取っておき直す。取れなければ、取っておいた一覧（古くても）を使い、
 *                                    1 行で知らせる。{ models, line } で resolve する（reject しない）
 *       models  声のモデルの一覧（下の「モデルの形」）。取れず、取っておいた一覧もなければ null
 *       line    画面に出す 1 行（英語。古い一覧を使った、取れなかった。.claude/CLAUDE.md の「画面に出す文」）。なければ null
 *   hubVoices(models, installedSpeakers, canPlayM4a, pageUrl)
 *                                    画面に出す形（types/index.d.ts の PickerHubVoice）にする。エンジンに入っている声
 *                                    （どれかの話者の UUID が installedSpeakers にあるモデル）は除く。DL された回数（downloads）の多い順に
 *                                    並べ、同じ回数なら名前の順にする（AivisHub が返す順には頼らない。#68）。ライセンスの印は
 *                                    hub/license-notes.js、試し聞きの音声を鳴らせるかは hub/sample-audio.js で決める。canPlayM4a は、この PC で
 *                                    m4a を鳴らせるか。pageUrl は、AivisHub のモデルのページの URL の頭（catalog.js の hub.pageUrl。後ろに
 *                                    モデルの UUID を付ける）
 *   findSampleUrl(models, uuid, styleIndex, canPlayM4a)
 *                                    そのモデルの、そのスタイルの試し聞きの音声の URL。モデルがない、音声がない、この PC で鳴らせないときは null
 *
 * エンジンに入っている声は、エンジンの /speakers の話者の UUID（speaker_uuid）で見分ける。AivisHub の話者の UUID
 * （aivm_speaker_uuid）と同じ値（2026-12-11 に、まおとコハクで確かめた）で、声を選ぶ画面の係が、もう取っているため。
 * 入っているモデルの一覧（GET /aivm_models）は、モデルごとにアイコンと試し聞きの音声が入っていて重い（2 件で約 29 MB）ので使わない。
 *
 * モデルの形（models.json に書く形。AivisHub の答えから、画面と試し聞きに使うものだけを残す。AIVMX のファイルがないモデルは除く）:
 *   { uuid, name, category, downloads, size, version, licenseType, licenseText, speakerUuids, styles: [{ name, sampleUrl }] }
 *     downloads  DL された回数（total_download_count）。0 以上の整数でなければ 0
 *     size, version, licenseType, licenseText  AIVMX のファイルの file_size、version、license_type、license_text（全文は Custom にしかない）
 *     styles   話者ごとのスタイルを、並んだ順につないだもの。話者が 2 人以上のモデルは、名前を「話者／スタイル」にする。
 *              sampleUrl は、そのスタイルの最初の試し聞きの音声（https の URL）。なければ null
 *
 * models.json は { format, fetchedAt, models } の形で書く。モデルの形を変えたら CACHE_FORMAT を上げる（前の形で取っておいた一覧は、
 * 取っておいた一覧がないものとして扱い、取り直す。取れなかったときも、前の形の一覧は使わない）。
 *
 * 利用規約で、運営を妨げる行為（第 9 条第 4 号）が禁止なので、一覧は取っておき、何度も取りに行かない（#68 で決めた）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { licenseNoteOf } = require('./license-notes');
const { isPlayableSample } = require('./sample-audio');

/** 取っておいた一覧を使う長さ。これより古ければ取り直す（#68 で決めた 24 時間） */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** 一覧の 1 回の問い合わせを待つ上限（2026-12-11 に、1 回 0.45 秒だった） */
const REQUEST_TIMEOUT_MS = 15 * 1000;
/** 取っておく一覧のファイル */
const CACHE_FILE = 'models.json';
/** 取っておく一覧の形の版（ファイルの頭の説明。2 で、DL された回数を足した） */
const CACHE_FORMAT = 2;
/** 同じ回数の声を並べる、名前の比べ方 */
const NAME_ORDER = new Intl.Collator('ja');

/** 一覧を 1 ページ取る。2xx でない、形が違うときは例外を投げる */
async function fetchPage(hub, page) {
  const url = `${hub.apiUrl}/aivm-models/search?limit=${hub.pageSize}&page=${page}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.aivm_models) || !Number.isInteger(body.total)) throw new Error('unexpected response format');
  return body;
}

/** 一覧を全部取る（1 ページ目の total から、何ページあるかを決め、順に取る） */
async function fetchAll(hub) {
  const first = await fetchPage(hub, 1);
  const models = [...first.aivm_models];
  const pages = Math.ceil(first.total / hub.pageSize);
  for (let page = 2; page <= pages; page++) models.push(...(await fetchPage(hub, page)).aivm_models);
  return models.map(toModel).filter((model) => model !== null);
}

/** https の URL なら、そのまま。ほかは null（試し聞きで、ほかの所から落とさないため） */
function httpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** AivisHub の答えの 1 件を、取っておく形（ファイルの頭の「モデルの形」）にする。AIVMX のファイルがなければ null */
function toModel(raw) {
  const file = (raw.model_files ?? []).find((item) => item.model_type === 'AIVMX');
  if (file === undefined) return null;
  const speakers = raw.speakers ?? [];
  const styles = speakers.flatMap((speaker) =>
    (speaker.styles ?? []).map((style) => ({
      name: speakers.length > 1 ? `${speaker.name}／${style.name}` : style.name,
      sampleUrl: httpsUrl(style.voice_samples?.[0]?.audio_url),
    })),
  );
  const downloads = raw.total_download_count;
  return {
    uuid: raw.aivm_model_uuid,
    name: raw.name,
    category: raw.category,
    downloads: Number.isInteger(downloads) && downloads >= 0 ? downloads : 0,
    size: file.file_size,
    version: file.version,
    licenseType: file.license_type,
    licenseText: file.license_text ?? null,
    speakerUuids: speakers.map((speaker) => speaker.aivm_speaker_uuid),
    styles,
  };
}

/** 取っておいた一覧（{ format, fetchedAt, models }）。ない、読めない、前の形（format が違う）ときは null */
function readCache(file) {
  try {
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    return cache?.format === CACHE_FORMAT && Array.isArray(cache.models) && Number.isFinite(Date.parse(cache.fetchedAt)) ? cache : null;
  } catch {
    return null;
  }
}

/** 一覧を取っておく（別の名前で書いてから置き換える。書けなくても、書くときの別の名前のファイルを消せなくても、取った一覧は使う） */
function writeCache(file, models, now) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify({ format: CACHE_FORMAT, fetchedAt: new Date(now).toISOString(), models }));
    fs.renameSync(temp, file);
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // 消せなくても（hubDir の親が普通のファイルのときなど）、取った一覧を使う（例外を loadHubModels() に返すと、取れなかったことになる）
    }
  }
}

/** 取った日（手元の時刻の年-月-日。古い一覧を使ったことを知らせる 1 行に出す） */
function localDate(iso) {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 一覧を返す（ファイルの頭の説明） */
async function loadHubModels(hubDir, hub, now = Date.now()) {
  const file = path.join(hubDir, CACHE_FILE);
  const cache = readCache(file);
  const age = cache === null ? Infinity : now - Date.parse(cache.fetchedAt);
  if (age >= 0 && age < MAX_AGE_MS) return { models: cache.models, line: null };
  try {
    const models = await fetchAll(hub);
    writeCache(file, models, now);
    return { models, line: null };
  } catch (err) {
    if (cache === null) return { models: null, line: `AivisHub list: failed to load - ${err.message}. Check your network and reopen.` };
    return { models: cache.models, line: `AivisHub list: failed to load - showing the list from ${localDate(cache.fetchedAt)}.` };
  }
}

/** DL された回数の多い順。同じ回数なら名前の順 */
function byDownloads(a, b) {
  return b.downloads - a.downloads || NAME_ORDER.compare(a.name, b.name);
}

/** 画面に出す形にする（ファイルの頭の説明） */
function hubVoices(models, installedSpeakers, canPlayM4a, pageUrl) {
  return models
    .filter((model) => !model.speakerUuids.some((uuid) => installedSpeakers.has(uuid)))
    .sort(byDownloads)
    .map((model) => ({
      uuid: model.uuid,
      name: model.name,
      pageUrl: `${pageUrl}/${encodeURIComponent(model.uuid)}`,
      size: model.size,
      version: model.version,
      licenseType: model.licenseType,
      licenseText: model.licenseText,
      ...licenseNoteOf(model),
      styles: model.styles.map((style, index) => ({ id: index, name: style.name, hasSample: isPlayableSample(style.sampleUrl, canPlayM4a) })),
    }));
}

/** 試し聞きの音声の URL（ファイルの頭の説明） */
function findSampleUrl(models, uuid, styleIndex, canPlayM4a) {
  const url = models.find((model) => model.uuid === uuid)?.styles[styleIndex]?.sampleUrl ?? null;
  return isPlayableSample(url, canPlayM4a) ? url : null;
}

module.exports = { MAX_AGE_MS, loadHubModels, hubVoices, findSampleUrl };
