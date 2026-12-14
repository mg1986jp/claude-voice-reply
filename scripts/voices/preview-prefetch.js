/**
 * 声を選ぶ画面（voice-picker.js）の、裏での用意。焦点が止まっていて、エンジンが空いているときだけ、焦点の近くのキャラクターの
 * 試し聞きを用意しておく（ゆっくり見ていくときに、初めてのキャラクターも、2 回目と同じようにすぐ鳴らすため）
 *
 *   const prefetcher = new PreviewPrefetcher()
 *   prefetcher.activity(（エンジンの名前））  そのエンジンで、試し聞きの声を作っているかを数えるもの（EngineActivity）。
 *                                          試し聞きの声（engine-voice.js の createWithStyle() の activity）に渡す
 *   prefetcher.focusMoved()                焦点が動いた（試し聞きか stop の命令が来た）。PREFETCH_DELAY_MS を数え直す
 *   prefetcher.setNearby(items)            焦点の近くの声を、用意する順に渡す（画面の nearby。焦点が動くたびに渡し直す）
 *   prefetcher.inFlight(key)               その声（`${エンジンの名前}:${スタイル ID}`）の段を進めている途中なら、その段が終わったら
 *                                          resolve する Promise（reject しない）。途中でなければ null。試し聞きが、同じ声を並べて作らずに、
 *                                          裏の段が終わるのを待つのに使う
 *   prefetcher.close()                     それ以上始めない（save、close）
 *   prefetcher.settled()                   進めている途中の段がすべて終わったら resolve する Promise（reject しない）。close() のあとに待つと、
 *                                          そのあとは、裏の用意がエンジンにモデルを読み込ませない（声を決めたあとに、読み込みの状態を見る前。#79）
 *
 * 用意すること（1 人ずつ。エンジンの声だけ。OS の声は、voices/os-preview.js が画面を開いたときに書いておく）:
 *   1. 試し聞きの 1 文目を取ってあれば（voices/preview-cache.js）、何もしない
 *   2. そのスタイルのモデルをエンジンが読み込んでいなければ（/is_initialized_speaker）、読み込ませる（/initialize_speaker）
 *   3. 試し聞きの 1 文目を作って、取っておく
 *   2 と 3 は別の段にし、段ごとに、始めてよいかを確かめ直す（読み込ませている間に焦点が動いて、その声が近くでなくなったら、作らない）。
 *   用意できた声も、setNearby() のたびに、取ってあるかを確かめ直す（取っておいた声は、大きさや古さで消えることがあり、
 *   エンジンがモデルを外すこともあるため）。用意できなかった声（作れない、取っておけない）は、画面を閉じるまで、もう用意しない
 *
 * 順番: items の順（画面が、焦点のすぐ下、すぐ上、2 つ下、2 つ上の順に送る）。エンジンごとに PREFETCH_LIMITS 人まで。
 *       setNearby() が来たら、まだ始めていない段は捨てて、新しい items から並べ直す
 *
 * いつ始めるか（段ごと）:
 *   - focusMoved() と setNearby() の最後から PREFETCH_DELAY_MS たっている（焦点が止まっている。矢印を続けて押している間は始めない）。
 *     画面は、試し聞きの命令のあとに nearby を送るので、試し聞きの命令で前の試し聞きを止めてエンジンが空いても、その間に、前の焦点の
 *     items で始めないよう、試し聞きの命令が来た時点で数え直す
 *   - どのエンジンでも、試し聞きの声を作っていない（EngineActivity。試し聞きの頼みが来てから、その試し聞きの最後の文を作り終えるまでは始めない。
 *     engine-voice.js の activity）。ほかのエンジンの試し聞きの間も始めないのは、エンジンどうしが CPU を取り合うため（2026-12-10 に、
 *     AivisSpeech Engine で初めてのキャラクターを試し聞きしている間に、VOICEVOX ENGINE で裏の 1 文目を作ると、鳴り始めるまでが
 *     約 3.1 秒から最長 4.5 秒に延びた）。
 *     そのため、試し聞きを鳴らしたキャラクターの近くの用意が始まるのは、その試し聞きの最後の文を作り終えてから（2026-12-10 に測って、
 *     試し聞きを始めてから VOICEVOX ENGINE で 2.7〜4.6 秒、AivisSpeech Engine で約 3.8 秒）。2〜3 秒ごとに次の行へ移っていくと、
 *     用意が始まる前に焦点が動くので、速くならない。文と文の間に始めないのは、AivisSpeech Engine がモデルを読み込んでいる間、
 *     ほかの問い合わせに答えず、試し聞きの次の文が遅れて途切れるため
 *   - そのエンジンで、ほかの段を進めていない（1 つのエンジンで、裏の段は同時に 1 つだけ。エンジンが違えば、並べて進める）
 *   - close() の前
 *   始めた段は、試し聞きが来ても止めない。エンジンは、HTTP の要求を取りやめても、頼まれた処理を最後まで続けるので、取りやめても
 *   エンジンは空かず、空いたことも分からなくなる。そこで最後まで待つ。そのあいだに来た試し聞きの要求は、エンジンで、その段の後ろに並ぶ
 *   （読み込ませている途中なら、最長で、1 人を読み込む時間だけ待つ。PREFETCH_LIMITS の説明）
 */
'use strict';

/**
 * 焦点が止まってから、裏の用意を始めるまで待つ時間（ミリ秒）。上下の矢印を続けて押している間は始めない長さにする。
 * 続けて押したとみなす間（voice-picker.js の BURST_WINDOW_MS、300 ミリ秒）より長くし、手で続けて押す間と、矢印を押したままにした
 * ときの間（システム設定の「リピート入力認識までの時間」と「キーのリピート」で決まり、Mac ごとに違う）を超えないようにする。
 * 始めた段は止められず、目当ての声がその後ろに並ぶので、続けて押している途中で始めないことを、始めるのが少し遅れることより重く見る。
 * 試し聞きを鳴らしたあとは、試し聞きの最後の文を作り終えるまで始めない（3 秒より長い）ので、この時間が効くのは、試し聞きを
 * 作らなかったとき（取ってある声を鳴らした、続けて押して飛ばした）だけ
 */
const PREFETCH_DELAY_MS = 500;

/**
 * エンジンごとの、裏で用意する人数の上限（items のうち、そのエンジンの声を前から数えて）。2026-12-10 に Intel の Mac で測った値:
 *   AivisSpeech Engine  キャラクターごとに 1 つのモデル（ファイルで約 250 MB）。1 人を読み込むのに 1.6〜2.1 秒、1 文目を作るのに約 0.8〜1 秒、
 *                       メモリが約 290 MB 増える（モデルを外しても、エンジンのメモリはすぐには減らない）。読み込んでいる間は、
 *                       ほかの問い合わせに答えない。試し聞きの最後の文を作り終えてから、すぐ下の 1 人を用意し終えるまで約 2.9 秒
 *                       （試し聞きを始めてから約 6.7 秒）、3 人目からは、さらに 1 人約 3 秒かかる
 *   VOICEVOX ENGINE     モデル（vvm）1 つに数人が入っていて、1 つ読み込むのに 1.05〜1.44 秒（44 人で 23 回、合わせて 25.4 秒、
 *                       メモリは約 1.8 GB 増えた）。読み込んであれば、1 文目を作るのに約 0.5 秒。すぐ下の 1 人を用意し終えるのは、
 *                       試し聞きを始めてから約 4.5 秒
 * AivisSpeech Engine は、近い順に 2 人まで（3 人目と 4 人目は、焦点が 12 秒より長くとどまらないと用意し終えず、そのために
 * 1 人約 290 MB を使うのは見合わない）。VOICEVOX ENGINE は、上下 2 人ずつの 4 人（同じモデルの人が多く、1 人を用意するのが短いため）
 */
const PREFETCH_LIMITS = Object.freeze({ aivisspeech: 2, voicevox: 4 });

/**
 * 段を 1 つ進めた結果
 *   finished  その声の用意が終わった（取ってあった、取っておいた）
 *   more      読み込ませた。次は作る段
 *   failed    用意できなかった（作れない、取っておけない）
 */
const StepResult = Object.freeze({ FINISHED: 'finished', MORE: 'more', FAILED: 'failed' });

/**
 * そのエンジンで、試し聞きの声を作っているか（作り終えていない試し聞きの声の数）。試し聞きの声（engine-voice.js の activity）が
 * begin() と end() を呼ぶ。0 になったら（空いたら）、登録したものを呼ぶ
 */
class EngineActivity {
  #count = 0;
  #listeners = new Set();

  /** 試し聞きの声を作り始める（頼みが来た） */
  begin() {
    this.#count += 1;
  }

  /** 試し聞きの声を作り終えた（止めたときも） */
  end() {
    this.#count = Math.max(0, this.#count - 1);
    if (this.#count === 0) for (const listener of [...this.#listeners]) listener();
  }

  /** 試し聞きの声を作っていないか */
  get idle() {
    return this.#count === 0;
  }

  /** 空いたら呼ぶものを登録する */
  onIdle(listener) {
    this.#listeners.add(listener);
  }
}

/** 裏での用意（ファイルの頭の説明） */
class PreviewPrefetcher {
  #delayMs;
  #limits;
  /** エンジンの名前ごとの EngineActivity */
  #activities = new Map();
  /** 用意する声（setNearby() の items のうち、PREFETCH_LIMITS に入るもの）。{ engine, key, text, voice } */
  #plan = [];
  /** 今の items で、用意が終わった声の key（取ってあった、取っておいた。setNearby() で空にする） */
  #finished = new Set();
  /** 今の items で、読み込ませる段を進めた声の key（読み込めなくても、次は作る段に進む。読み込ませ続けないため。setNearby() で空にする） */
  #loadTried = new Set();
  /** 用意できなかった声の key（画面を閉じるまで、もう用意しない） */
  #failed = new Set();
  /** 段を進めているエンジンの名前 */
  #running = new Set();
  /** 進めている途中の段（key から、その段が終わったら resolve する Promise） */
  #inFlight = new Map();
  /** PREFETCH_DELAY_MS を数えるタイマー（数えていないときは null） */
  #timer = null;
  /** 最後の setNearby() から PREFETCH_DELAY_MS たったか */
  #settled = false;
  #closed = false;

  /**
   * @param {{ delayMs?: number, limits?: Record<string, number> }} [options]  delayMs は PREFETCH_DELAY_MS、limits は PREFETCH_LIMITS
   */
  constructor({ delayMs = PREFETCH_DELAY_MS, limits = PREFETCH_LIMITS } = {}) {
    this.#delayMs = delayMs;
    this.#limits = limits;
  }

  /** そのエンジンの EngineActivity（初めて呼ばれたときに作る。空いたら、次の段を始められるか確かめる） */
  activity(engineName) {
    let activity = this.#activities.get(engineName);
    if (activity === undefined) {
      activity = new EngineActivity();
      activity.onIdle(() => this.#pump());
      this.#activities.set(engineName, activity);
    }
    return activity;
  }

  /**
   * 焦点の近くの声を、用意する順に渡す。まだ始めていない段は捨て、PREFETCH_DELAY_MS たってから、この順に始める
   * @param {{ engine: string, key: string, text: string, voice: () => object }[]} items
   *   engine はエンジンの名前、key は声の見分け（同じ声は同じ key）、text は試し聞きの文、voice() は、その声
   *   （engine-voice.js の createWithStyle() で、firstSentenceCache を渡したもの。activity は渡さない）を作る
   */
  setNearby(items) {
    if (this.#closed) return;
    const counts = new Map();
    this.#plan = items.filter((item) => {
      const count = counts.get(item.engine) ?? 0;
      if (count >= (this.#limits[item.engine] ?? 0)) return false;
      counts.set(item.engine, count + 1);
      return true;
    });
    this.#finished.clear();
    this.#loadTried.clear();
    this.#restartDelay();
  }

  /** 焦点が動いた。PREFETCH_DELAY_MS を数え直す（items は、次の setNearby() まで今のまま） */
  focusMoved() {
    if (this.#closed) return;
    this.#restartDelay();
  }

  /** それ以上始めない（進めている段は、エンジンが最後まで続ける） */
  close() {
    this.#closed = true;
    this.#plan = [];
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** 進めている途中の段が、すべて終わるまで待つ（close() のあとに呼ぶ。閉じる前だと、待っている間に次の段が始まることがある） */
  async settled() {
    await Promise.all(this.#inFlight.values());
  }

  /** PREFETCH_DELAY_MS を、今から数え直す */
  #restartDelay() {
    this.#settled = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#settled = true;
      this.#pump();
    }, this.#delayMs);
  }

  /** 始められる段を始める（ファイルの頭の「いつ始めるか」） */
  #pump() {
    if (this.#closed || !this.#settled) return;
    for (const item of this.#plan) {
      if (this.#finished.has(item.key) || this.#failed.has(item.key)) continue;
      if (this.#running.has(item.engine) || !this.#idle()) continue;
      this.#start(item);
    }
  }

  /** どのエンジンでも、試し聞きの声を作っていないか */
  #idle() {
    for (const activity of this.#activities.values()) if (!activity.idle) return false;
    return true;
  }

  /** その声の段を進めている途中なら、その段が終わったら resolve する Promise。途中でなければ null */
  inFlight(key) {
    return this.#inFlight.get(key) ?? null;
  }

  #start(item) {
    this.#running.add(item.engine);
    const step = this.#step(item)
      .then((result) => {
        if (result === StepResult.FINISHED) this.#finished.add(item.key);
        if (result === StepResult.FAILED) this.#failed.add(item.key);
      })
      .finally(() => {
        this.#inFlight.delete(item.key);
        this.#running.delete(item.engine);
        this.#pump();
      });
    this.#inFlight.set(item.key, step);
  }

  /** その声の段を 1 つ進める。StepResult で resolve する。reject しない */
  async #step(item) {
    try {
      const voice = item.voice();
      if (await voice.canPlayAtOnce(item.text)) return StepResult.FINISHED;
      if (!this.#loadTried.has(item.key) && (await voice.isLoaded()) === false) {
        this.#loadTried.add(item.key);
        await voice.preload();
        return StepResult.MORE;
      }
      return (await voice.storeFirstSentence(item.text)) ? StepResult.FINISHED : StepResult.FAILED;
    } catch {
      return StepResult.FAILED;
    }
  }
}

module.exports = { PreviewPrefetcher, EngineActivity, PREFETCH_DELAY_MS, PREFETCH_LIMITS };
