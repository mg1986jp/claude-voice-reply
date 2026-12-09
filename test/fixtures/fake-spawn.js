/**
 * テスト用の偽の child_process.spawn（テストのファイルの中から install() で差し替える）
 *
 * 本物の子プロセスを起動しないので、声も音も出ない。
 * spawn を読み込んだ時点で受け取るモジュール（scripts/lib/wav-player.js、scripts/voices/ の声）は、install() のあとに読み込む。
 *
 *   const fake = install()
 *     fake.spawned           作った FakeChild（作った順）
 *     fake.onSpawn = (child) => { ... }   spawn されるたびに呼ぶ。偽の子プロセスの動きをここで決める
 *
 * FakeChild:
 *   command, args, options  spawn に渡されたもの
 *   input                   標準入力に書かれた文字列（書かれた順につなげたもの）
 *   kills                   kill() に渡されたシグナル（引数なしは SIGTERM）
 *   stdout                  ここに書くと、spawn した側に、子プロセスの標準出力として届く
 *   stderr                  ここに書くと、spawn した側に、子プロセスの標準エラー出力として届く
 *   finish(code, signal)    終わったことにする（exitCode と signalCode を決めて、本物と同じく exit、close の順に出す）
 *   unref()                 何もしない（切り離して起動する処理が呼ぶ。偽の子プロセスは、テストのプロセスを待たせない）
 *   イベント input          標準入力に書かれるたびに、書かれた文字列で出す
 *   イベント input-end      標準入力が閉じられたときに出す
 *
 * spawn に options.signal を渡すと、本物の spawn と同じく、取りやめたときに子プロセスを止め（kill()。SIGTERM）、
 * error（AbortError）を出す。spawn の前に取りやめていれば、すぐあとに止める。終わったら（exit）、取りやめを見るのをやめる。
 *
 * spawn した側が 'close' などを受け取れるのは spawn() から戻ったあとなので、onSpawn の中ですぐに終わらせるときは setImmediate() を使う。
 *
 * FakeChild は、ほかの偽物（fake-say.js の偽の osascript）でも使う。
 */
'use strict';

const childProcess = require('node:child_process');
const { EventEmitter, addAbortListener } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { lookup } = require('../helpers');

class FakeChild extends EventEmitter {
  constructor(command, args, options) {
    super();
    this.command = command;
    this.args = args;
    this.options = options;
    this.exitCode = null;
    this.signalCode = null;
    this.input = '';
    this.kills = [];
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        const text = String(chunk);
        this.input += text;
        callback();
        this.emit('input', text);
      },
      final: (callback) => {
        callback();
        this.emit('input-end');
      },
    });
  }

  unref() {}

  kill(signal = 'SIGTERM') {
    this.kills.push(signal);
    this.finish(null, signal);
    return true;
  }

  finish(code, signal = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
}

/** signal で取りやめたら、本物の spawn と同じく、子プロセスを止めてから error（AbortError）を出す（ファイルの頭の説明） */
function stopOnAbort(child, signal) {
  const watching = addAbortListener(signal, () => {
    child.kill();
    child.emit('error', Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' }));
  });
  child.once('exit', () => watching[Symbol.dispose]());
}

/** child_process.spawn を偽物に差し替える */
function install() {
  const fake = { spawned: [], onSpawn: () => {} };
  childProcess.spawn = (command, args, options) => {
    const child = new FakeChild(command, args, options);
    fake.spawned.push(child);
    lookup({ true: () => stopOnAbort(child, options.signal) }, String(options?.signal !== undefined), () => {})();
    fake.onSpawn(child);
    return child;
  };
  return fake;
}

module.exports = { install, FakeChild };
