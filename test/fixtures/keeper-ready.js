/**
 * テスト用: 見張り役が動いていて、status に答えることにする（node --require で読み込む）
 *
 * /voice-reply:setup のフック（scripts/setup.js）が、ポートで動いているエンジンを、見張り役が動かしているものとして扱うことを確かめるために使う。
 * 見張り役の待ち受けの場所は Mac と Windows で違い、フックは偽の PC（Mac）として動くので、偽の見張り役を待ち受けさせずに、
 * keeperStatus()（engines/keeper-client.js）の答えを決める。
 */
'use strict';

const keeperClient = require('../../scripts/engines/keeper-client');

keeperClient.keeperStatus = async () => ({ state: 'ready', working: 0, idleMinutes: 30 });
