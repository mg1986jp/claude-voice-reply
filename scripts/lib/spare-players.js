/**
 * 先に起動しておく、再生のプロセス（lib/wav-player.js）の控え。声を選ぶ画面（voice-picker.js）の試し聞きで、OS の声もエンジンの声も、ここから受け取る
 *
 * 再生のプロセスは、起動してから鳴らせるようになるまでに時間がかかる（Mac の osascript で約 0.4〜0.6 秒、Windows の PowerShell で 0.2〜1 秒）。
 * 試し聞きのたびに起動すると、声ができてもプロセスを待つことがある（2026-12-10 に測ると、VOICEVOX ENGINE の声で約 0.12 秒待った）ので、
 * 先に起動しておいたものを渡す。試し聞きを止めるときは、音をすぐに止めるためにプロセスごと止めるので、1 つの試し聞きで 1 つを使い捨てる。
 *
 * 控えは COUNT 個。続けて押したときは、最初の行で 1 つを使う（voice-picker.js の Previewer）。そのときも、目当ての行で、鳴らせるようになった
 * 控えを使えるようにする（代わりに起動したものは、鳴らせるようになるまでに約 0.5 秒かかるため）。控え 1 つのメモリは、Mac で約 28 MB
 *
 * Mac では、控えは、起動してから HOLD_DEVICE_MS のあいだ、音の装置をつかんだままにする（lib/wav-player.js の holdDeviceMs）。
 * 装置を離してから 1.2〜3 秒たつと、次に鳴らし始めるのに、約 60 ミリ秒よけいにかかるため（2026-12-10 に測った値）。
 * つかんでいる間は、使っていないときの Mac のスリープを、OS（coreaudiod）が止めるので、時間を区切る。試し聞きで 1 つ使うたびに
 * 代わりを起動するので、最後の試し聞きから HOLD_DEVICE_MS のあいだは、つかんだままになる
 *
 *   new SparePlayers(create)  create() は、再生のプロセスを 1 つ起動して返す（対応していない OS では null を返してよい）。
 *                             渡さなければ、createWavPlayer() で、HOLD_DEVICE_MS のあいだ装置をつかむものを起動する
 *   fill()   控えを COUNT 個にする（close() のあとは何もしない）
 *   take()   一番先に起動した控えを渡し、代わりを起動する。控えがなければ、その場で起動して渡す。渡したものは、受け取った側が閉じる。
 *            終わった控え（usable が false。起動に失敗した、ready を待ちきれずに止めた）は、閉じて捨てる（渡すと、鳴らせずに試し聞きが失敗するため）
 *   close()  控えを全部終わらせる。このあとの take() は、その場で起動して渡す（代わりは起動しない）
 */
'use strict';

const { createWavPlayer } = require('./wav-player');

/** 控えの数 */
const COUNT = 2;
/** 控えが、起動してから音の装置をつかんでおく時間 */
const HOLD_DEVICE_MS = 60 * 1000;

class SparePlayers {
  #create;
  #spares = [];
  #closed = false;

  constructor(create = () => createWavPlayer(process.platform, { holdDeviceMs: HOLD_DEVICE_MS })) {
    this.#create = create;
  }

  fill() {
    while (!this.#closed && this.#spares.length < COUNT) this.#spares.push(this.#create());
  }

  take() {
    // 対応していない OS の控え（null）は、終わったものとして扱わない（null を渡す）
    while (this.#spares.length > 0 && this.#spares[0]?.usable === false) this.#spares.shift().close();
    const player = this.#spares.length > 0 ? this.#spares.shift() : this.#create();
    this.fill();
    return player;
  }

  close() {
    this.#closed = true;
    for (const player of this.#spares) player?.close();
    this.#spares = [];
  }
}

module.exports = { SparePlayers };
