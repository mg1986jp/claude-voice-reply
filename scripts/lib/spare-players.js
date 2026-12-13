/**
 * 声を選ぶ画面（voice-picker.js）の試し聞きで使い回す、再生のプロセス（lib/wav-player.js）。OS の声もエンジンの声も、ここから受け取って鳴らす
 *
 * 再生のプロセスは、起動してから鳴らせるようになるまでに時間がかかり（Mac の osascript で約 0.4〜0.6 秒、Windows の PowerShell で 0.2〜1 秒）、
 * Windows では 1 回の起動で CPU を約 1.05 秒使う（2026-12-13 に測った値）。試し聞きのたびに起動すると、声ができてもプロセスを待ち
 * （2026-12-10 に測ると、VOICEVOX ENGINE の声で約 0.12 秒）、続けて押したときに PC が重くなる。そこで、1 つだけを先に起動しておき、
 * 画面を閉じるまで使い回す。
 * 試し聞きを止めるときも、プロセスは終わらせない（lib/wav-player.js の stop()）。
 * 試し聞きはいつも 1 つずつ鳴らす（voice-picker.js の Previewer）ので、1 つで足りる。
 *
 *   new SparePlayers(create)  create() は、再生のプロセスを 1 つ起動して返す（対応していない OS では null を返してよい）。初期値は createWavPlayer()
 *   fill()      鳴らせるプロセスがなければ、起動する。終わっていたら（usable が false。起動に失敗した、固まって強制終了した）、起動し直す
 *   canPlayM4a()  この PC で m4a を鳴らせるか（Promise。lib/wav-player.js の canPlayM4a()）。1 回目の fill() のすぐあとに、1 回だけ呼ぶ。
 *               対応していない OS では false
 *   take()      プロセスを渡す（鳴らせるものがなければ、起動してから）。受け取った側は、終わらせず（close() を呼ばず）、使い終わったら giveBack() で返す
 *   giveBack()  使い終わった。プロセスが終わっていたら、次の試し聞きを待たせないよう、ここで起動し直しておく
 *   close()     プロセスを終わらせる。このあとは起動しない（take() は、終わらせたものを渡す。play() は鳴らさずに終わる）
 */
'use strict';

const { createWavPlayer } = require('./wav-player');

class SparePlayers {
  #create;
  /** 使い回すプロセス。まだ起動していないとき、対応していない OS では null */
  #player = null;
  #closed = false;

  constructor(create = () => createWavPlayer()) {
    this.#create = create;
  }

  fill() {
    if (!this.#closed && !this.#player?.usable) this.#player = this.#create();
  }

  async canPlayM4a() {
    return (await this.#player?.canPlayM4a()) ?? false;
  }

  take() {
    this.fill();
    return this.#player;
  }

  giveBack() {
    this.fill();
  }

  close() {
    this.#closed = true;
    this.#player?.close();
  }
}

module.exports = { SparePlayers };
