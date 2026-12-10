#!/usr/bin/env node
/**
 * 声を選ぶ画面の係（#29）。画面（mod）が、画面を開いている間だけ起動しておき、1 行の JSON で命令を送る
 *
 *   node voice-picker.js [（セッション）]
 *
 * データフォルダは、環境変数 CLAUDE_PLUGIN_DATA（画面が渡す）。セッションは、画面を開いたタブのセッション。
 * 試し聞きは、そのタブの読み上げとして、読み上げの順番待ち（lib/speech-queue.js）に並ぶ。同じタブの読み上げは止めて差し替え、
 * ほかのタブの読み上げは、読み終わるまで待つ（声が重ならない）。セッションがないときは、ほかのタブの読み上げと同じく、順番を待つ。
 *
 * 命令（標準入力。1 行に 1 つの JSON）:
 *   { type: 'list' }            声の一覧を返す。1 回目は、エンジンを起動する（下の「エンジン」）。
 *                               そのあとも、エンジンの状態が変わるたびと OS の声の一覧が取れたときに、一覧を送り直す
 *   { type: 'preview', voice }  その声で、試し聞きの文（previewText()）を読む。前の試し聞きは、すぐに止める（合成の途中なら、HTTP の
 *                               要求を取りやめる）。PREVIEW_DELAY_MS 待ってから読み始め、その間に次の preview が来たら読まない
 *                               （上下の矢印を速く動かしたとき）。OS の声は、1 回目の list で声ごとに先に WAV に書いておき、
 *                               先に起動しておいた再生のプロセスで鳴らす（voices/os-preview.js。say などは鳴り始めるまでに約 2 秒かかるため）
 *   { type: 'stop' }            今の試し聞きを止める（読み始める前なら読まない）。画面は、焦点が声のない所（検索欄、‹ 戻る）に移ったときに送る。
 *                               答えは、止めた試し聞きの preview の答え（stopped か skipped）だけ
 *   { type: 'save', voice }     その声を選んだ声として書き（current-voice.json。lib/voice-settings.js の writeVoice()）、
 *                               読み上げがオフならオンにして、答えを返す。そのあと、読み上げに使うエンジンに、その声を前もって読み込ませ
 *                               （/initialize_speaker）、そのエンジンだけを残して、ほかのエンジンを止め、終わる
 *   { type: 'close' }           決めずに閉じた。保存してある声で読み上げに使うエンジンだけを残して、ほかのエンジンを止め、終わる。オン・オフは変えない
 *                               （オフなら、残したエンジンも、見張り役が自分で止める）
 *   標準入力が閉じたときも、close と同じにする（答えは書かない）
 * voice の形（一覧のどの声かを指す）:
 *   エンジンの声  { engine: （エンジンの名前）, styleId: （スタイル ID） }
 *   OS の声       { engine: 'os', osVoice: （声の名前） }
 *   一覧にない声（エンジンが動いていない、そのスタイルがない、OS にない声）は、試し聞きも保存もしない（error で答える）
 *
 * 答え（標準出力。1 行に 1 つの JSON）:
 *   { type: 'list', enabled, current, engines, os }
 *       enabled  読み上げがオンか
 *       current  選んでいる声（current-voice.json の中身。lib/voice-settings.js の readVoice()。選んでいなければ null）
 *       engines  表のエンジンごとに { engine, displayName, state, speakers }。表の順（AivisSpeech Engine が先）
 *                state は EngineState。speakers は、ready のときだけ中身がある（engine-voice.js の speakerList() の形）
 *       os       { state: 'loading' | 'ready' | 'failed', voices: [{ name, displayName, spokenName }] }
 *                （日本語の声。voices/index.js の listOsVoices()。displayName は画面に出す名前、spokenName は試し聞きで名乗る名前）
 *   { type: 'preview', voice, result }  試し聞きが終わった。result は PreviewResult
 *   { type: 'save', voice, notice, prompt }
 *                                       書いた。voice は書いた中身。notice は、読み上げをオンにしたときの 1 行（ENABLED_NOTICE）か null。
 *                                       prompt は、読み上げをオンにしたときの要約の指示（prompts/speak.md）か null。画面は、これを
 *                                       そのセッションの Claude に渡す（セッションの始めにオフで、指示を受け取っていないため。toggle.js と同じ）
 *   { type: 'done' }                    save か close の片付けが終わった。このあと係は終わる
 *   { type: 'error', request, message } 命令を受けられなかった（request は命令の type。読めない行なら null）。係は続ける
 *   データフォルダが渡されていないとき、声を選べない OS では、{ type: 'error', request: null, message } を書いて、すぐに終わる
 *
 * エンジン:
 *   1 回目の list で、表のエンジンを表の順に 1 つずつ起動する（engines/keeper-client.js の startEngines()。読み上げがオフでも起動する）。
 *   画面を開いている間は、見張り役につながったままにする（pick。オフでも、時間でも止まらない）。
 *   動いていて声の一覧が取れたエンジンには、最初の試し聞きが来るまでに、一覧の上から決めた数のキャラクターの声を、前もって読み込ませる
 *   （PRELOAD_SPEAKERS）。
 *   URL を環境変数で変えているエンジンは起動せず、その URL に声の一覧を問い合わせる（応答すれば ready）。
 *   save と close では、つながりを全部切り（起動の途中のものは取りやめる）、起動の取りやめが終わってから、残すエンジンのほかを止める
 *   （keepOnly()）。読み上げに使うエンジンは、voices/index.js の chosenEngine() で決める（VOICE_REPLY_ENGINE も効く）。
 *
 * シグナル（SIGTERM、SIGINT、SIGHUP）を受けたときは、試し聞きの声を止めて、すぐに終わる（エンジンを止めるのは、見張り役の時間に任せる。
 * つながりは OS が切るので、見張り役は、そこから止めるまでの時間を数える）。
 */
'use strict';

const readline = require('node:readline');
const { setTimeout: sleep } = require('node:timers/promises');
const { ENGINES } = require('./engines/catalog');
const { StartResult, startEngines, keepOnly } = require('./engines/keeper-client');
const engineVoice = require('./voices/engine-voice');
const { getOsVoice, namedOsVoice, listOsVoices, chosenEngine } = require('./voices');
const { OsPreviewAudio } = require('./voices/os-preview');
const { SpeechQueue } = require('./lib/speech-queue');
const { getDataDir, getWorkDir, getAudioDir } = require('./lib/paths');
const { isEnabled, setEnabled } = require('./lib/state');
const { readVoice, writeVoice } = require('./lib/voice-settings');
const { readSpeakPrompt } = require('./lib/prompts');

/** 試し聞きを読み始めるまで待つ時間（上下の矢印を速く動かしたときに、通り過ぎた声を読まないため） */
const PREVIEW_DELAY_MS = 300;
/** セッションが渡されなかったときに、読み上げの順番待ちで使うセッション（どのタブとも違うので、ほかのタブの読み上げを待つ） */
const NO_SESSION = 'voice-picker';

/**
 * 画面を開いてから最初の試し聞きが来るまでに、前もって読み込ませる（/initialize_speaker）キャラクターの数（エンジンの名前ごと。一覧の上から。
 * ないエンジンは読み込ませない）。エンジンは、声のモデルを初めて使うときに読み込むので、読み込んでいない声の試し聞きは、1 文目が遅れる。
 * 画面は、開いたときに検索欄に焦点を置き、選んでいる声の行が一覧に出るまでそのままにする。そこで ↓ を押すと、一番上のキャラクター
 * （表の順で、AivisSpeech Engine の 1 人目）に移る。2026-12-09 に Mac で測った値:
 *   AivisSpeech Engine  キャラクターごとに 1 つのモデル（ファイルで約 250 MB。1 つ読み込めば、そのキャラクターのスタイルはすべて使える）。
 *                       読み込んでいないと、開いてすぐ ↓ で 1 人目を試し聞きしたとき、鳴り始めるまでが 3.47 秒かかった（読み込んであれば 1.50 秒）。
 *                       1 人目を前もって読み込ませると 1.79 秒になった。
 *                       ただし、読み込んでいる間（1 人 約 2〜3 秒）は、ほかの問い合わせも待たされる（1 つずつ処理する）。1 人目が読み込んで
 *                       あって 2 人目を読み込ませたときは、1 人目の試し聞きが 1.43 秒から 2.37 秒に遅れた。読み込ませるのは 1 人目だけにし、
 *                       最初の試し聞きが来たら、そのあとは読み込ませない（試し聞きを待たせない）
 *   VOICEVOX ENGINE     モデル（vvm）1 つに数人が入っていて、44 人を読み込むと 23 回、1 回 1.05〜1.44 秒、合わせて 25.4 秒かかり、
 *                       メモリが約 1.8 GB 増えた。読み込んでいないときに遅れるのは 1 文目の約 1 秒（1.54 秒と 0.56 秒）なので、読み込ませない
 *                       （選んでいる声のモデルは、見張り役が起動したあとに読み込ませている）
 */
const PRELOAD_SPEAKERS = Object.freeze({ aivisspeech: 1 });

/** 試し聞きの文（#29 の 2026-12-09 の追記で決めた文） */
function previewText(name) {
  return `こんにちは、${name}です。この声で、Claude Code の返事を読み上げます。作業が終わったときも、この声でお知らせします。`;
}

/** 読み上げをオンにしたことを知らせる 1 行（文ではなく、ターミナルの表示の形。声を選ぶ画面の 1 行の知らせにそろえ、「見出し: 中身」と書く） */
const ENABLED_NOTICE = '読み上げ: オフ → オン';

/**
 * 一覧の、エンジンごとの状態
 *   starting       起動している途中（URL を変えているエンジンは、問い合わせている途中）
 *   ready          動いていて、声の一覧を出せる（見張り役が起動したものも、利用者が起動したものも）
 *   no-response    動いているはずだが、声の一覧を返さなかった（URL を変えているエンジンが応答しないときも）
 *   not-installed、port-in-use、failed、unavailable  起動しなかった、できなかった（engines/keeper-client.js の StartResult）
 */
const EngineState = Object.freeze({
  STARTING: 'starting',
  READY: 'ready',
  NO_RESPONSE: 'no-response',
  NOT_INSTALLED: StartResult.NOT_INSTALLED,
  PORT_IN_USE: StartResult.PORT_IN_USE,
  FAILED: StartResult.FAILED,
  UNAVAILABLE: StartResult.UNAVAILABLE,
});

/**
 * 試し聞きの結果
 *   finished  最後まで読んだ
 *   stopped   鳴り始めてから止めた（次の試し聞き、同じタブの新しい読み上げ、save、close）
 *   skipped   鳴る前に取りやめた（待っている間に次の試し聞きが来た、save か close になった。合成や、WAV を書いている途中、
 *             鳴らす準備の途中で止めたときも）
 *   failed    読めなかった（エンジンが応答しない、声を鳴らせないなど）
 */
const PreviewResult = Object.freeze({
  FINISHED: 'finished',
  STOPPED: 'stopped',
  SKIPPED: 'skipped',
  FAILED: 'failed',
});

/**
 * 試し聞き。いつも 1 つだけ読む（新しい試し聞きが来たら、前のものはすぐに止める）。
 * 試し聞きは、来たときに読み上げの順番待ちに登録する（lib/speech-queue.js の register()）。前の試し聞きと、同じタブの読み上げは、
 * そこで最新でなくなり、順番待ちをやめるか、自分の声を止める。そのあと PREVIEW_DELAY_MS 待ち、前の試し聞きがロックを返すのを待ってから、
 * ロックを取って読む（ほかのタブの読み上げの途中なら、読み終わるまで待つ）
 */
class Previewer {
  #session;
  #workDir;
  /** 今の試し聞き（{ voice, stopped, stop(), done }）。まだ一度も読んでいなければ null */
  #current = null;

  constructor(session, workDir) {
    this.#session = session;
    this.#workDir = workDir;
  }

  /**
   * 試し聞きを始める。前の試し聞きは、すぐに止める。読み終わったら（読まなかったときも）PreviewResult で resolve する。reject しない
   * @param {() => object} makeVoice  声を作る（読み始めるときに呼ぶ。speak() と kill() と、鳴らし始めたかの started を持つもの。
   *                                  engine-voice.js の声か、voices/os-preview.js の RenderedVoice）
   * @param {string} text            読む文
   */
  play(makeVoice, text) {
    this.#current?.stop();
    const previous = this.#current?.done ?? Promise.resolve();
    const run = {
      voice: null,
      stopped: false,
      stop() {
        this.stopped = true;
        this.voice?.kill();
      },
      done: null,
    };
    run.done = this.#run(run, previous, makeVoice, text);
    this.#current = run;
    return run.done;
  }

  /** 今の試し聞きを止め、ロックを返し終わるまで待つ（save と close の前。stop の命令では待たない） */
  async stop() {
    this.#current?.stop();
    await this.#current?.done;
  }

  async #run(run, previous, makeVoice, text) {
    try {
      return await this.#speakInTurn(run, previous, makeVoice, text);
    } catch {
      // 順番待ちのファイルを書けなかったときなど
      return PreviewResult.FAILED;
    }
  }

  /** 読み上げの順番待ちに並んでから読む。終わったら（例外のときも）ロックを返す */
  async #speakInTurn(run, previous, makeVoice, text) {
    const queue = new SpeechQueue(this.#session, this.#workDir);
    try {
      queue.register();
      await sleep(PREVIEW_DELAY_MS);
      await previous;
      // 待っている間に次の試し聞きが来たか、止められたら（save、close）、ロックを取らずに false が返る
      // （ほかのタブの読み上げを待っている途中でも、待つのをやめる）。ロックを取ったあとに止められていても、読まない
      if (!(await queue.acquire(() => run.stopped)) || run.stopped) return PreviewResult.SKIPPED;
      run.voice = makeVoice();
      // 同じタブの新しい読み上げか、次の試し聞きが来たら、自分の声を止める（ロックを失ったときも）
      queue.startWatching(() => run.stop());
      const outcome = await run.voice.speak(text);
      if (run.stopped) return run.voice.started ? PreviewResult.STOPPED : PreviewResult.SKIPPED;
      const failed = outcome === engineVoice.SpeakOutcome.FAILED || outcome === engineVoice.SpeakOutcome.FAILED_BEFORE_START;
      return failed ? PreviewResult.FAILED : PreviewResult.FINISHED;
    } finally {
      queue.release();
    }
  }
}

/** 声を選ぶ画面の係（ファイルの頭の説明） */
class VoicePicker {
  #env;
  #dataDir;
  #write;
  #previewer;
  /** 試し聞きが 1 度でも来たか（来たら、もう前もって読み込ませない。PRELOAD_SPEAKERS） */
  #previewed = false;
  /** OS の声の試し聞きを、先に WAV に書いておくもの */
  #osPreview;
  /** エンジンの名前ごとの { engine, state, speakers } */
  #engines = new Map(ENGINES.map((engine) => [engine.name, { engine, state: EngineState.STARTING, speakers: [] }]));
  #os = { state: 'loading', voices: [] };
  #started = false;
  /** save か close に入ったか（入ったら、main はほかの命令を読まない） */
  #finishing = false;
  /** 起動の取りやめ（startEngines() の signal） */
  #abort = new AbortController();
  /** startEngines() の結果の Promise（取りやめが終わるのを待つため） */
  #starts = [];

  /**
   * @param {{ env: object, dataDir: string, session: string, write: (message: object) => void }} options
   *   write は、答えを 1 つ書く
   */
  constructor({ env, dataDir, session, write }) {
    this.#env = env;
    this.#dataDir = dataDir;
    this.#write = write;
    this.#previewer = new Previewer(session, getWorkDir(dataDir));
    this.#osPreview = new OsPreviewAudio({ parentDir: getAudioDir(dataDir), makeVoice: (name) => namedOsVoice(env, name) });
  }

  /** save か close に入ったか */
  get finishing() {
    return this.#finishing;
  }

  /**
   * 命令を 1 つ受ける。save と close は、片付けが終わるまで待ってから resolve する（そのあと main は、ほかの命令を読まない）。
   * list と preview は待たずに resolve する（試し聞きの結果は、読み終わってから書く）。reject しない
   */
  async handle(message) {
    switch (message?.type) {
      case 'list':
        this.#list();
        return;
      case 'preview':
        this.#preview(message.voice);
        return;
      case 'stop':
        void this.#previewer.stop();
        return;
      case 'save':
        await this.#save(message.voice);
        return;
      case 'close':
        await this.close();
        return;
      default:
        this.#error(typeof message?.type === 'string' ? message.type : null, '知らない命令');
    }
  }

  /** 決めずに閉じる（close の命令と、標準入力が閉じたとき）。保存してある声で読み上げに使うエンジンだけを残す */
  async close() {
    this.#finishing = true;
    await this.#previewer.stop();
    const keep = chosenEngine(this.#env, readVoice(this.#dataDir));
    await this.#finish(keep?.engine.name ?? null, '声を選ぶ画面を閉じた（選んである声のエンジンのほかは止める）');
  }

  /** シグナルを受けたとき。試し聞きの声を止め、書いておいた WAV を消す（待たない） */
  stopPreview() {
    void this.#previewer.stop();
    void this.#osPreview.close();
  }

  #list() {
    if (!this.#started) {
      this.#started = true;
      this.#start();
    }
    this.#publish();
  }

  /** エンジンを起動し、OS の声の一覧を取る（1 回目の list。ファイルの頭の「エンジン」） */
  #start() {
    listOsVoices().then((voices) => {
      this.#os = voices === null ? { state: 'failed', voices: [] } : { state: 'ready', voices };
      this.#publish();
      if (voices !== null) this.#osPreview.prepare(voices.map((voice) => ({ name: voice.name, text: previewText(voice.spokenName) })));
    });
    const local = ENGINES.filter((engine) => !engineVoice.usesCustomUrl(engine, this.#env));
    const starts = startEngines(local, this.#dataDir, this.#env, this.#abort.signal);
    for (const engine of ENGINES) {
      // URL を変えているエンジンは起動せず、動いているものとして、その URL に声の一覧を問い合わせる
      const started = starts.get(engine.name) ?? Promise.resolve({ result: StartResult.RUNNING });
      this.#starts.push(started);
      started.then(({ result }) => this.#afterStart(engine, result));
    }
  }

  /** エンジンを起動し終わった（起動しなかったときも）。動いていれば、声の一覧を問い合わせる */
  async #afterStart(engine, result) {
    if (result === StartResult.CANCELLED) return;
    if (result !== StartResult.READY && result !== StartResult.RUNNING) {
      this.#setEngine(engine, result, []);
      return;
    }
    const speakers = await engineVoice.create(engine, this.#env).listSpeakers();
    if (speakers === null) {
      this.#setEngine(engine, EngineState.NO_RESPONSE, []);
      return;
    }
    this.#setEngine(engine, EngineState.READY, speakers);
    await this.#preload(engine, speakers);
  }

  /**
   * 一覧の上から PRELOAD_SPEAKERS の数のキャラクターの声を、1 つずつ前もって読み込ませる。試し聞きが来たあと、save か close に入ったあとは、
   * 次を始めない（読み込ませている途中のものは、取りやめられない。HTTP の要求を取りやめても、エンジンは読み込み続ける）。
   * もう読み込んである声は、エンジンがすぐに返す（skip_reinit。engine-voice.js の preload()）。読み込めなくても、試し聞きの 1 文目で
   * 読み込むので、失敗は知らせない。読み込ませるのは、キャラクターの最初のスタイル（一覧のキャラクターには、スタイルが必ず 1 つ以上ある。
   * engine-voice.js の speakerList()）
   */
  async #preload(engine, speakers) {
    for (const speaker of speakers.slice(0, PRELOAD_SPEAKERS[engine.name] ?? 0)) {
      if (this.#previewed || this.#finishing) return;
      await engineVoice.createWithStyle(engine, this.#env, speaker.styles[0].id).preload();
    }
  }

  #setEngine(engine, state, speakers) {
    this.#engines.set(engine.name, { engine, state, speakers });
    this.#publish();
  }

  /** 一覧を書く（save か close に入ったあとは書かない） */
  #publish() {
    if (this.#finishing) return;
    this.#write({
      type: 'list',
      enabled: isEnabled(this.#dataDir),
      current: readVoice(this.#dataDir),
      engines: [...this.#engines.values()].map(({ engine, state, speakers }) => ({
        engine: engine.name,
        displayName: engine.displayName,
        state,
        speakers,
      })),
      os: this.#os,
    });
  }

  /**
   * voice（ファイルの頭の「voice の形」）が指す、一覧の声。一覧にないときは null
   * @returns {{ engine: object, speaker: object, style: object } | { osVoice: { name: string, displayName: string, spokenName: string } } | null}
   */
  #find(voice) {
    if (voice?.engine === 'os') {
      const osVoice = this.#os.voices.find((item) => item.name === voice.osVoice);
      return osVoice === undefined ? null : { osVoice };
    }
    const entry = this.#engines.get(voice?.engine);
    if (entry?.state !== EngineState.READY) return null;
    for (const speaker of entry.speakers) {
      const style = speaker.styles.find((item) => item.id === voice.styleId);
      if (style !== undefined) return { engine: entry.engine, speaker, style };
    }
    return null;
  }

  #preview(voice) {
    this.#previewed = true;
    const found = this.#find(voice);
    if (found === null) {
      this.#error('preview', '一覧にない声 (エンジンが動いていない、その声がない)');
      return;
    }
    const text = previewText(found.osVoice === undefined ? found.speaker.name : found.osVoice.spokenName);
    const makeVoice =
      found.osVoice === undefined
        ? () => engineVoice.createWithStyle(found.engine, this.#env, found.style.id)
        : () => this.#osPreview.voice(found.osVoice.name, text);
    this.#previewer.play(makeVoice, text).then((result) => {
      this.#write({ type: 'preview', voice, result });
    });
  }

  /** 選んだ声を書く。書けなかったときは、error で答えて、画面を開いたままにする */
  async #save(voice) {
    const found = this.#find(voice);
    if (found === null) {
      this.#error('save', '一覧にない声 (エンジンが動いていない、その声がない)');
      return;
    }
    this.#finishing = true;
    await this.#previewer.stop();
    const record =
      found.osVoice === undefined
        ? {
            engine: found.engine.name,
            speakerUuid: found.speaker.uuid,
            styleId: found.style.id,
            speakerName: found.speaker.name,
            styleName: found.style.name,
            // エンジンが応答しないときに読む OS の声は、前に選んでいたものを引き継ぐ
            osVoice: readVoice(this.#dataDir)?.osVoice ?? null,
          }
        : { engine: 'os', osVoice: found.osVoice.name };
    const wasEnabled = isEnabled(this.#dataDir);
    try {
      writeVoice(this.#dataDir, record);
      if (!wasEnabled) setEnabled(this.#dataDir, true);
    } catch (err) {
      this.#finishing = false;
      this.#error('save', `書けなかった (${err.message})`);
      return;
    }
    this.#write({
      type: 'save',
      voice: record,
      notice: wasEnabled ? null : ENABLED_NOTICE,
      // 指示を読めないときは、渡さない（toggle.js と同じ）
      prompt: wasEnabled ? null : readSpeakPrompt() || null,
    });
    const keep = chosenEngine(this.#env, record)?.engine ?? null;
    if (keep !== null) await engineVoice.create(keep, this.#env, record).preload();
    await this.#finish(keep?.name ?? null, '声を選ぶ画面で、ほかのエンジンの声を選んだ');
  }

  /**
   * 見張り役とのつながりを全部切り、起動の取りやめが終わるのを待ってから、keepName のエンジンのほかを止める。
   * OS の声の試し聞きの WAV と、待たせている再生のプロセスも片付ける
   */
  async #finish(keepName, reason) {
    this.#abort.abort();
    const closing = this.#osPreview.close();
    await Promise.all(this.#starts);
    await keepOnly(this.#dataDir, keepName, reason);
    await closing;
  }

  #error(request, message) {
    this.#write({ type: 'error', request, message });
  }
}

/** 答えを 1 行の JSON で書く */
function writeLine(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** 1 行の JSON を読む。読めなければ null */
function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

async function main() {
  // 画面が先に閉じて、標準出力が書けなくなっても落ちない
  process.stdout.on('error', () => {});
  const env = process.env;
  const dataDir = getDataDir(env);
  if (!dataDir || getOsVoice(env) === null) {
    writeLine({
      type: 'error',
      request: null,
      message: dataDir ? 'この OS では、声を選べない' : 'Claude Code からプラグインのデータフォルダが渡されなかった',
    });
    return;
  }
  const picker = new VoicePicker({ env, dataDir, session: process.argv[2] || NO_SESSION, write: writeLine });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => {
      picker.stopPreview();
      process.exit(0);
    });
  }
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const message = parseLine(line);
    if (message === null) {
      writeLine({ type: 'error', request: null, message: '1 行の JSON として読めない' });
      continue;
    }
    await picker.handle(message);
    if (picker.finishing) break;
  }
  if (!picker.finishing) await picker.close();
  writeLine({ type: 'done' });
}

main()
  .catch(() => {
    // 思いがけない失敗。画面には、係が終わったこと（標準出力が閉じたこと）で伝わる
  })
  .finally(() => process.exit(0));
