/**
 * テスト用: /voice-reply:setup のフック（scripts/setup.js）と入れる処理（scripts/setup-worker.js）を、偽の PC の上で動かす（node --require で読み込む）
 *
 * 環境変数 FAKE_SETUP（JSON）で、次を決める（読み込むときは、必ずすべてを渡す）:
 *   platform, arch         process.platform と process.arch
 *   release                os.release() の頭の数（Mac は Darwin の版）
 *   totalMemory            os.totalmem()（バイト）
 *   home                   os.homedir()（窓の説明で、エンジンのデータの場所をフルパスにする）
 *   freeBytes              fs.statfsSync() で分かるディスクの空き（バイト）。null なら statfsSync() が失敗する（古い Node のとき）
 *   tarStatus, tarVersion  tar --version（child_process.spawnSync()）の終了コードと出力
 *   routes                 fetch の行き先の表（route-fetch.js）。表にない行き先には、つながらない（本物の GitHub やエンジンにはつながない）
 *   spawnLog               child_process.spawn() に渡されたもの（command、args、options）を、1 行 1 つの JSON で書き足すファイル
 *   spawnEvent             spawn() で作った子プロセスが出すイベント（'spawn' か 'error'）
 *
 * child_process.spawn() は、本物の子プロセス（入れる処理、tar、エンジン）を起動せず、spawnLog に書くだけにする。
 */
'use strict';

const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const { fsError } = require('../helpers');
const { routedFetch } = require('./route-fetch');

const config = JSON.parse(process.env.FAKE_SETUP);

Object.defineProperty(process, 'platform', { value: config.platform });
Object.defineProperty(process, 'arch', { value: config.arch });
os.release = () => `${config.release}.0.0`;
os.totalmem = () => config.totalMemory;
os.homedir = () => config.home;

/** 空きが null かどうかごとの statfsSync() */
const STATFS = {
  true: () => {
    throw fsError('ENOSYS');
  },
  false: () => ({ bavail: config.freeBytes, bsize: 1 }),
};
fs.statfsSync = STATFS[String(config.freeBytes === null)];

childProcess.spawnSync = () => ({ status: config.tarStatus, stdout: config.tarVersion });

/** spawn() で作った子プロセスが出すイベント */
const SPAWN_EVENTS = {
  spawn: (child) => child.emit('spawn'),
  error: (child) => child.emit('error', new Error('spawn EAGAIN: injected by test')),
};
childProcess.spawn = (command, args, options) => {
  fs.appendFileSync(config.spawnLog, `${JSON.stringify({ command, args, options })}\n`);
  const child = new EventEmitter();
  child.unref = () => {};
  process.nextTick(() => SPAWN_EVENTS[config.spawnEvent](child));
  return child;
};

globalThis.fetch = routedFetch(config.routes);
