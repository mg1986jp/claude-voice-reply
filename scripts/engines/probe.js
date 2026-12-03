/**
 * エンジンのポートで、何が動いているかを見る（/engine_manifest の uuid で見分ける）
 *
 *   RUNNING  表のエンジンが応答した（uuid が表と同じ。このプラグインで入れたものでも、アプリなどが動かしているものでもよい）
 *   OTHER    ほかのものが応答した（uuid が違う、JSON でない、2xx でない）
 *   NONE     応答しない（つながらない、PROBE_TIMEOUT_MS のうちに応答しない）
 */
'use strict';

const PortState = Object.freeze({
  RUNNING: 'running',
  OTHER: 'other',
  NONE: 'none',
});

/** 問い合わせを待つ上限。動いているエンジンは数ミリ秒で応答し、動いていなければ（ポートが閉じていれば）すぐに失敗する */
const PROBE_TIMEOUT_MS = 1500;

/** エンジンの URL（自分の PC の、表のポート） */
function engineUrl(engine) {
  return `http://127.0.0.1:${engine.port}`;
}

/** エンジンのポートで、何が動いているか（PortState） */
async function probeEngine(engine, timeoutMs = PROBE_TIMEOUT_MS) {
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetch(`${engineUrl(engine)}/engine_manifest`, { signal });
  } catch {
    return PortState.NONE;
  }
  try {
    const manifest = await response.json();
    return response.ok && manifest?.uuid === engine.uuid ? PortState.RUNNING : PortState.OTHER;
  } catch {
    // JSON でない、本文を読み終える前に時間が来た
    return PortState.OTHER;
  }
}

module.exports = { PortState, engineUrl, probeEngine };
