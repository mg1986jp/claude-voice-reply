/**
 * GitHub の REST API を、Node の fetch で呼ぶ小さな部品（依存を足さないため。engine-update と、自動の PR の merge（auto-merge.js）で使う）
 *
 *   const github = createGitHub({ token, apiUrl })
 *     github.get(path)              GET して JSON を返す。2xx でなければ GitHubError を投げる
 *     github.getOrNull(path)        GET して JSON を返す。404 のときは null
 *     github.getAll(path)           一覧を、応答の Link ヘッダーの next をたどって、すべて返す
 *     github.post(path, body)       POST して JSON を返す
 *     github.patch(path, body)      PATCH して JSON を返す
 *     github.put(path, body)        PUT して JSON を返す（PR の merge）
 *     github.delete(path)           DELETE する（ブランチを消す。応答に本文がなければ null）
 *     github.downloadText(url)      リリースの配布物（.7z.txt）を落として、文字で返す。トークンは送らない
 *
 * path は「/repos/（オーナー）/（名前）/…」の形（apiUrl のあと）。トークンがないときは、トークンを付けずに呼ぶ（公開のものだけ読める）。
 * 失敗の文には、トークンを入れない。
 */
'use strict';

const API_URL = 'https://api.github.com';
const USER_AGENT = 'claude-voice-reply-engine-update';
/** 1 つの要求を待つ上限 */
const REQUEST_TIMEOUT_MS = 60 * 1000;

/** 2xx でない応答 */
class GitHubError extends Error {
  constructor(method, path, status, message) {
    super(`GitHub の API（${method} ${path}）が ${status} を返した：${message}`);
    this.status = status;
  }
}

/** 失敗の応答の本文から、理由の文を取り出す（JSON の message。JSON でなければ本文の頭） */
function reasonOf(text) {
  try {
    return JSON.parse(text).message ?? text.slice(0, 200);
  } catch {
    return text.slice(0, 200);
  }
}

/** Link ヘッダーから、次のページの URL を取り出す。ないときは null */
function nextLink(header) {
  return /<([^>]+)>;\s*rel="next"/.exec(header ?? '')?.[1] ?? null;
}

function createGitHub({ token = '', apiUrl = API_URL } = {}) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': USER_AGENT };
  if (token) headers.Authorization = `Bearer ${token}`;

  async function send(method, url, body) {
    const options = { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    if (body !== undefined) {
      options.headers = { ...headers, 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    return fetch(url, options);
  }

  async function call(method, path, body, { allow404 = false } = {}) {
    const res = await send(method, `${apiUrl}${path}`, body);
    const text = await res.text();
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new GitHubError(method, path, res.status, reasonOf(text));
    return text ? JSON.parse(text) : null;
  }

  async function getAll(path) {
    const items = [];
    let url = `${apiUrl}${path}`;
    while (url) {
      const res = await send('GET', url);
      const text = await res.text();
      if (!res.ok) throw new GitHubError('GET', path, res.status, reasonOf(text));
      items.push(...JSON.parse(text));
      url = nextLink(res.headers.get('link'));
    }
    return items;
  }

  async function downloadText(url) {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${url} を落とせなかった：${res.status}`);
    return text;
  }

  return {
    get: (path) => call('GET', path),
    getOrNull: (path) => call('GET', path, undefined, { allow404: true }),
    getAll,
    post: (path, body) => call('POST', path, body),
    patch: (path, body) => call('PATCH', path, body),
    put: (path, body) => call('PUT', path, body),
    delete: (path) => call('DELETE', path),
    downloadText,
  };
}

module.exports = { createGitHub, GitHubError, API_URL };
