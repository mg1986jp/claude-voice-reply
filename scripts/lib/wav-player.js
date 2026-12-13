/**
 * 音声のファイル（WAV と m4a）を鳴らす（声に依存しない。鳴らし方は OS ごとに違う）。読み上げの声は、いつも WAV。m4a は、AivisHub の
 * 試し聞きの音声だけ（hub/sample-audio.js）
 *
 *   createWavPlayer(platform)  OS に合う鳴らし方を返す。対応していない OS では null
 *   PLAY_SCRIPT、withoutComments(script)  Windows の再生のスクリプトと、渡す前にコメントを除く処理（テストで確かめるために出す）
 *
 * 返すものは、次の 5 つを持つ:
 *   canPlayM4a(): Promise<boolean>  この PC で m4a を鳴らせるか（reject しない）。createWavPlayer() のすぐあと、play() より前に、1 回だけ
 *                 呼ぶ（Windows では、再生のプロセスに聞く。鳴らしている間に聞くと、そのあとの stop が、聞いた行の後ろに隠れて読まれないため）。
 *                 Mac は、聞かずに true。再生のプロセスがもう終わっているとき、答える前に終わったとき、M4A_ANSWER_TIMEOUT_MS たっても答えないとき
 *                 （固まったものとして強制終了する）は false
 *   play(file): Promise<{ played, started }>  reject せず、次の 2 つで resolve する。同時に鳴らすのは 1 つ（前の play() が終わってから呼ぶ）
 *                 played   最後まで鳴らしたか（止められたときや失敗したときは false）
 *                 started  音を鳴らし始めたか（音を出す処理が実際に始まったか。false なら、まだ何も聞こえていない）
 *   stop(): void  鳴っている音を止める。再生のプロセスは残るので、そのあとの play() で、また鳴らせる。鳴らしていなければ何もしない
 *   close(): void もう鳴らさないことを伝え、再生のプロセスを終わらせる（鳴っている音も止まる）
 *   usable: boolean  まだ鳴らせるか（close() していない、再生のプロセスが終わっていない、強制終了していない、fatal が届いていない）
 *
 * 再生のプロセスとのやり取り（Mac と Windows で同じ。ただし、m4a と fatal は Windows だけ。どちらも 1 行ずつ、UTF-8）:
 *   標準入力   （音声のパス）   その音声を鳴らす（WAV か m4a かは、再生のプロセスが見分ける。やり取りは、どちらも同じ）
 *              stop             鳴っている音を止める
 *              m4a              m4a を鳴らせるかを聞く（canPlayM4a()）
 *              （閉じる）       鳴っている音を止めて、終わる。このプログラムが終わったとき（強制終了されたときも）は、OS が閉じる
 *   標準出力   ready            鳴らす用意ができた（起動したあとに 1 回だけ）
 *              started          鳴らし始めた
 *              played           最後まで鳴らした
 *              failed （理由）  鳴らせなかった。プロセスは終わらず、次の行を待つ
 *              fatal （理由）   音の後始末に失敗した。プロセスは、書いたあとすぐに自分で終わるので、終わるのを待たずに、もう使わない。
 *                               Windows のスクリプトだけが書く（Mac のスクリプトは書かない）
 *              stopped          stop を読んだ。stop 1 つに、いつも 1 つ返す（読んだときに、もう鳴らし終えていても）
 *              m4a yes か m4a no  m4a を鳴らせるか（m4a への答え）
 *   音声のパスを書くのは、ready が届いたあとで、stop の返事（stopped）を待っていないときだけ。鳴り終わりと stop がすれ違っても、
 *   前の音声への返事を、次の音声への返事と取り違えないため
 *
 * 強制終了（Mac は SIGKILL、Windows は TerminateProcess）は、プロセスが固まったときだけにする:
 *   stop を書いてから STOP_TIMEOUT_MS たっても stopped が届かないとき、起動してから上限（readyTimeoutMs）までに ready が届かないとき、
 *   m4a を鳴らせるかの答えが M4A_ANSWER_TIMEOUT_MS までに届かないとき（Windows だけ）
 *   Mac で、音を鳴らしている途中のプロセスを強制終了すると、音の仕組み（coreaudiod）に、終わったプロセスの音の流れが残る。
 *   短い間に続くと、それが積み重なって、Mac 全体の音が途切れ、coreaudiod の CPU が上がったままになる（#82。2026-12-12 に、
 *   試し聞きを 0.15〜0.3 秒おきに続けて止めて起きた）。自分で音を止めたプロセスと、ふつうに終わったプロセスの流れは残らない
 *
 * Windows: Windows PowerShell 5.1 を 1 つ起動したままにし、標準入力で受け取った音声を、順に鳴らす。WAV は waveOut（winmm.dll）、m4a は
 *          WinRT の Windows.Media.Playback.MediaPlayer で鳴らす（#80）。
 *          文ごとに PowerShell を起動すると、起動にかかる時間（0.2〜1 秒）が文と文の間に挟まり、1 回ごとに CPU を約 1.05 秒使うため
 *          （2026-12-13 に測った値）。
 *          WAV の鳴り終わりは、OS が付ける印（WHDR_DONE）で知る。鳴っている間も stop を読んで、waveOutReset() で止める。
 *          しばらく音を出していないと、音の装置が休み、次の音が流れ出すまで約 1 秒かかるので、音声の前に短い無音を鳴らして起こす。
 *          SoundPlayer の Play() は、鳴り終わりを知らせず、WAV の長さで見積もると、装置が休んだあとに前の文を切るので使わない
 *          （測った値は、PLAY_SCRIPT の上の説明）。
 *          WPF の MediaPlayer は使わない（2026-12-12 に測った値）。WAV を 1 回鳴らすごとに、音の仕組み（audiodg.exe）のハンドルが約 37 増え
 *          （SoundPlayer は約 10。どちらも、再生のプロセスを終えても戻らない）、開くのに時間がかかるので、文と文の間が約 370 ミリ秒空く
 *          （SoundPlayer は約 90 ミリ秒）。
 *          m4a は waveOut では鳴らせない。WinRT の MediaPlayer は、鳴り終わりを状態で知れて、途中でも止められる。ただし、Media Foundation が
 *          要るので、N エディションなどで Media Feature Pack がない PC では鳴らせない（canPlayM4a() で見分ける）
 * Mac:     osascript（JavaScript for Automation）を 1 つ起動したままにし、標準入力で受け取った音声（WAV も m4a も）を
 *          AVFoundation の AVAudioPlayer で順に鳴らす。音声ごとに再生のプロセスを起動すると、1 回ごとに約 1 秒、
 *          音を鳴らす準備と片付けの時間が文と文の間に挟まるため（起動したままなら、1 回ごとに増えるのは約 0.1 秒）。
 *          音を鳴らさずに 1.2〜3 秒たつと、OS が音の装置を止め、次に鳴らし始めるのに約 60 ミリ秒よけいにかかる
 *          （2026-12-10 に Intel の Mac で測ると、AVAudioPlayer の play の中で、待ちが 1.2 秒までは 5〜14 ミリ秒、3 秒では約 62 ミリ秒）。
 *          無音を鳴らし続ければ避けられるが、その間は Mac が自動でスリープしなくなるので、しない
 *
 * どちらも、作った時点で再生のプロセスを起動しておく（最初の WAV ができるまでの間に、起動の時間を済ませるため）。
 * 共通の作りは PersistentPlayer にまとめ、OS ごとに違うのは、起動するコマンド、スクリプト、ready を待つ上限、m4a を鳴らせるかを聞くかだけにする。
 */
'use strict';

const { spawn } = require('node:child_process');
const { WIN_POWERSHELL } = require('./windows');

/** 鳴らさなかったとき（close() したあと、再生のプロセスが終わったあと） */
const NOT_PLAYED = Object.freeze({ played: false, started: false });

/**
 * stop を書いてから、stopped を待つ上限。過ぎたら、再生のプロセスが固まったものとして、強制終了する。
 * 読み上げを止めるときは、声が止まるのを STOP_GRACE_MS（lib/speech-limit.js）まで待つので、それより短くする
 */
const STOP_TIMEOUT_MS = 1000;

/**
 * m4a を鳴らせるかの答えを待つ上限。ready が届いたときから数える（ready のあとに聞いたときは、聞いたときから）。過ぎたら、再生のプロセスが
 * 固まったものとして、強制終了し、鳴らせないものとして扱う。声を選ぶ画面は、答えが届くまで AivisHub の声を出さないので、読み込み中のままに
 * しないため。プロセスを残すと、固まっている間は、次の試し聞きが WAV でも鳴らない（次の試し聞きでは、lib/spare-players.js が起動し直す）。
 * 答えは、ふだん ready の 71〜111 ミリ秒あと（2026-12-13 に測った値）。PC を起動した直後などは、Media Foundation の DLL を読み込むのに
 * もっとかかることがあるので、その約 45 倍にする（短いと、鳴らせる PC の m4a まで「試し聞きなし」になる）。PowerShell の起動の遅さは、
 * ready を待つ上限（WIN_READY_TIMEOUT_MS）が見るので、ここには入れない
 */
const M4A_ANSWER_TIMEOUT_MS = 5000;

/**
 * 起動したままの再生のプロセス 1 つで、音声を順に鳴らす（Windows と Mac で共通の作り。やり取りの決まりは、ファイルの頭の説明）
 *
 * プロセスが終わったら（起動できなかったときも）、鳴らしている音声は鳴らせなかったことにし、このあとの play() は鳴らさない。
 * タイマーは unref() しない（プロセスが動いている間は、どのみち Node は終わらない。プロセスが終われば止める）
 */
class PersistentPlayer {
  #proc;
  /** もう鳴らせないか（プロセスが終わった、強制終了した、close() した、fatal が届いた） */
  #ended = false;
  /**
   * プロセスの返事（起動したあとの ready か、stop を書いたあとの stopped）を待つタイマー。待っていなければ null。
   * 待っている間は、音声のパスを書かない。2 つを同時に待つことはない（stop を書くのは、ready のあとにパスを書いてから）
   */
  #replyTimer = null;
  /** 鳴らしている音声: { file, resolve（play() の resolve）, sent（パスを書いたか） }。なければ null */
  #playing = null;
  /** 最後の play() の音声を、鳴らし始めたか（started が届いたか） */
  #started = false;
  /** プロセスの用意ができたか（ready が届いたか） */
  #ready = false;
  /** m4a を鳴らせるかを、再生のプロセスに聞くか（聞かない OS では、いつも鳴らせる） */
  #asksM4a;
  /** m4a を鳴らせるかの答えを待っている間だけ持つ、canPlayM4a() の resolve（待っていなければ null） */
  #onM4aAnswer = null;
  /** m4a を鳴らせるかの答えを待つタイマー（#awaitM4aAnswer()）。動いていなければ null */
  #m4aTimer = null;

  /**
   * @param {{ command: string, args: string[], options?: object, readyTimeoutMs: number, asksM4a: boolean }} settings
   *   command と args と options は、起動するコマンドとその引数と、spawn() の options に足すもの。readyTimeoutMs は、ready を待つ上限（ミリ秒）。
   *   asksM4a は、m4a を鳴らせるかを、再生のプロセスに聞くか
   */
  constructor({ command, args, options, readyTimeoutMs, asksM4a }) {
    this.#asksM4a = asksM4a;
    this.#proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], ...options });
    this.#awaitReply(readyTimeoutMs);
    let pending = '';
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) this.#read(line.trim());
    });
    const onExit = () => {
      this.#ended = true;
      this.#clearReplyTimer();
      this.#settle(false);
      this.#answerM4a(false);
    };
    this.#proc.on('error', onExit);
    this.#proc.on('close', onExit);
    this.#proc.stdin.on('error', () => {}); // プロセスが先に終了した場合の EPIPE を無視する
  }

  canPlayM4a() {
    if (!this.#asksM4a) return Promise.resolve(true);
    if (this.#ended) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.#onM4aAnswer = resolve;
      this.#writeLine('m4a');
      if (this.#ready) this.#awaitM4aAnswer();
    });
  }

  play(file) {
    if (this.#ended) return Promise.resolve(NOT_PLAYED);
    this.#started = false;
    return new Promise((resolve) => {
      this.#playing = { file, resolve, sent: false };
      this.#sendFile();
    });
  }

  stop() {
    if (this.#playing === null) return;
    if (!this.#playing.sent) {
      // まだパスを書いていない（ready か、前の stop の返事を待っている）。書くのをやめるだけで、鳴らない
      this.#settle(false);
      return;
    }
    if (this.#replyTimer !== null) return; // もう stop を書いて、返事を待っている
    this.#writeLine('stop');
    this.#awaitReply(STOP_TIMEOUT_MS);
  }

  get usable() {
    return !this.#ended;
  }

  close() {
    this.#ended = true;
    this.#proc.stdin.end();
  }

  /** プロセスが標準出力に書いた 1 行（前後の空白を除いたもの）を読む。知らない行は読み飛ばす */
  #read(message) {
    switch (message.split(' ', 1)[0]) {
      case 'started':
        this.#started = true;
        break;
      case 'played':
        this.#settle(true);
        break;
      case 'failed':
        this.#settle(false);
        break;
      case 'fatal':
        // プロセスは、このあとすぐに終わる。play() を終わらせる前に、もう鳴らせないことにする（呼んだ側が、終わりかけのプロセスで次を鳴らさないように）
        this.#ended = true;
        this.#settle(false);
        break;
      case 'm4a':
        this.#answerM4a(message === 'm4a yes');
        break;
      case 'ready':
      case 'stopped':
        this.#clearReplyTimer();
        if (message === 'ready') {
          this.#ready = true;
          if (this.#onM4aAnswer !== null) this.#awaitM4aAnswer();
        }
        // 止めた音声を終わらせる。まだ書いていない音声（stop が鳴り終わりとすれ違ったあとの、次の音声など）は、ここで書く
        if (this.#playing?.sent) this.#settle(false);
        this.#sendFile();
    }
  }

  /** 鳴らす音声のパスを書く。返事を待っている間は書かない（ready か stopped が届いたときに、もう一度呼ばれる） */
  #sendFile() {
    if (this.#playing === null || this.#replyTimer !== null) return;
    this.#playing.sent = true;
    this.#writeLine(this.#playing.file);
  }

  #writeLine(line) {
    this.#proc.stdin.write(`${line}\n`, 'utf8');
  }

  /**
   * プロセスの返事を待ち始める。timeoutMs までに届かなければ、固まったものとして強制終了する（Windows では、どのシグナルでも
   * TerminateProcess になる）。終わると close が来て、鳴らしている音声は鳴らせなかったことになる
   */
  #awaitReply(timeoutMs) {
    this.#replyTimer = setTimeout(() => {
      this.#replyTimer = null;
      this.#ended = true;
      this.#proc.kill('SIGKILL');
    }, timeoutMs);
  }

  /**
   * 返事を待つのをやめる。タイマーがないときは clearTimeout() を呼ばない
   * （Node のモックの時計は、古い版では止めるタイマーがないときの clearTimeout() で TypeError を投げるため。
   *  lib/speech-limit.js の SpeechLimitTimer と同じ）
   */
  #clearReplyTimer() {
    if (this.#replyTimer !== null) clearTimeout(this.#replyTimer);
    this.#replyTimer = null;
  }

  /**
   * m4a を鳴らせるかの答えを待つ時間を、ここから数え始める。上限を過ぎたら、固まったものとして強制終了し、鳴らせないものとして返す。
   * 音を鳴らしている途中で強制終了することはない（音声を鳴らすのは、答えを書いたあとなので）
   */
  #awaitM4aAnswer() {
    this.#m4aTimer = setTimeout(() => {
      this.#ended = true;
      this.#proc.kill('SIGKILL');
      this.#answerM4a(false);
    }, M4A_ANSWER_TIMEOUT_MS);
  }

  /** m4a を鳴らせるかの答えを、canPlayM4a() に返す。待っていなければ（聞いていない、上限を過ぎてから届いた）、何もしない */
  #answerM4a(playable) {
    if (this.#m4aTimer !== null) clearTimeout(this.#m4aTimer);
    this.#m4aTimer = null;
    this.#onM4aAnswer?.(playable);
    this.#onM4aAnswer = null;
  }

  /** 鳴らしている音声の play() を終わらせる。鳴らしている音声がなければ、何もしない */
  #settle(played) {
    const playing = this.#playing;
    this.#playing = null;
    if (playing !== null) playing.resolve({ played, started: this.#started });
  }
}

/**
 * Windows の PowerShell が、起動してから ready と書くまでを待つ上限。起動は、ふだん 0.2〜1 秒。PC を起動した直後などは、もっとかかることが
 * あるので、Mac より長くする（過ぎると、エンジンの声を OS の声で読み直すため、遅いだけのときに切り替えないように）
 */
const WIN_READY_TIMEOUT_MS = 15 * 1000;

/**
 * Windows PowerShell 5.1 に -EncodedCommand で渡す再生のスクリプト（やり取りの決まりは、ファイルの頭の説明）
 *
 * - 標準入力は、自分で作った StreamReader で、UTF-8 として読む
 *   （PowerShell 5.1 は標準入力を OEM コードページ（日本語環境では cp932）で解釈するため、そのままだと日本語のパスが化ける）
 * - 次の 1 行を、いつも先に ReadLineAsync() で頼んでおく（$read）。鳴らしていない間は、$read.Result で、行が来るまで待つ。鳴らしている間は、
 *   $read が終わったかを見るだけで、待たない（[Console]::In の ReadLineAsync() と Peek() は、行が来るまで止まるので使わない）
 * - stop と、標準入力が閉じたことは、鳴らしている間に見つけても取り出さず、音を止めて戻る。stopped と書くのも、終わるのも、一番下のループだけ
 * - WAV か m4a かは、ファイルの中身で見分ける（4 バイト目から ftyp なら m4a。ほかは WAV として読み、WAV でもなければ failed）。鳴らす所
 *   （Invoke-Wave と Invoke-M4a）は、started だけを書き、最後まで鳴らしたかを返す。played と failed を書くのは、どちらも Invoke-Play だけ
 *   （WAV と m4a で、やり取りの決まりがずれないように）
 * - WAV は waveOut（winmm.dll）で鳴らす。WAV を全部読み込み、WAVEHDR と形式と音を、メモリの 1 続きの場所に写して渡す。鳴らし終えると、OS が
 *   WAVEHDR に WHDR_DONE の印を付けるので、5 ミリ秒おきに見て、付いたら played と書く。止めるときは waveOutReset() を呼ぶ
 * - DLL の関数を呼ぶための宣言は、DefineDynamicAssembly で、メモリの上にだけ作る。Add-Type は、起動のたびに csc.exe を動かしてファイルを
 *   書くので使わない（2026-12-13 に測ると、ready までが約 0.23 秒延びた）
 * - WAV は、読み込んだ写しを鳴らすので、鳴っている途中でも、played か stopped を書いたすぐあとでも、呼んだ側は消せる（2026-12-13 に確かめた）
 * - WAV でない、読めない、waveOut が鳴らせない形式のときは、鳴らさずに failed と書く。started は、waveOutWrite() で音を渡したあとに書く。
 *   ファイルが途中で切れていれば、ある分だけ鳴らす
 * - PCM でない形式は、あとに続く説明の長さ（cbSize）が、ファイルにある分に収まっているかも確かめる。waveOutOpen() は cbSize を信じて読むので、
 *   足りないまま渡すと、形式の外のメモリまで読まれることがあるため。形式が 16 バイトの WAV（PCM のほか、IEEE float にもある）は cbSize を
 *   持たないので、確かめずに受け入れる（足りない分を 0 で埋めるので、cbSize は 0 になり、追加の説明はないものとして読まれる）。
 *   17 バイトのものは、17 バイト目が cbSize の半分で、0 で埋めても cbSize が 0 になるとは限らないので、受け入れない
 * - 後始末（waveOutReset()、waveOutUnprepareHeader()、waveOutClose()）のどれかに失敗したら、fatal と、失敗した関数の名前と番号を書いて、
 *   プロセスを終わらせる（終了コード 1）。OS がまだ WAV のメモリを使っているかもしれないので、片付けずに終わる（片付けると、使っている途中の
 *   メモリを壊す）。開いたままの装置を抱えて次を鳴らすこともない。プロセスが終わればどちらも OS が片付け、次に鳴らすときに起動し直す。
 *   終わらせるのは exit で、[Environment]::Exit() は使わない。PowerShell 5.1 では、呼んでから終わるまでに約 2.25 秒かかり（exit は 0.1 秒ほど。
 *   2026-12-13 に測った値）、その間に受け取った WAV は鳴らず、stop のときは STOP_TIMEOUT_MS を過ぎて強制終了になる
 * - 音を出さない時間が約 10 秒以上続くと、音の装置が休み、次の音が流れ出すまで約 0.9〜1.25 秒かかる（2026-12-13 に測った値）。そのため、起動した
 *   ときと、5 秒以上（$wakeAfterMs）音を出していなかったときは、先に 50 ミリ秒の無音を鳴らして装置を起こす。無音は、SoundPlayer の PlaySync() で
 *   鳴らす（鳴り終わるまで戻らないので、戻れば装置が起きている）。PlaySync() は別のスレッドで呼び、戻るのを待つ間も stop を見る
 *   （起きる途中の装置に音を渡してしまうと、止めるにも、起きるまで待たされるため。測ると、stop から stopped まで、先に起こせば 1〜4 ミリ秒、
 *   起こさずに渡すと、WAV は最長で約 0.86 秒、m4a は最長で約 0.63 秒）
 * - WAV を SoundPlayer の Play()（非同期）で鳴らし、WAV の長さに余白を足した時間で鳴り終わりを見積もる形は使わない（2026-12-13 に測った値）。
 *   装置が休んだあとは、流れ出すのが遅れる分だけ played が約 0.9 秒早く届き、呼んだ側がすぐに次の文を鳴らすので、前の文が切れた（6 回中 6 回）。
 *   装置が起きる途中の stop にも、最長で約 0.85 秒かかった（STOP_TIMEOUT_MS を過ぎると、強制終了になる）
 * - WAV を SoundPlayer の PlaySync() で鳴らす形は、鳴り終わりは分かるが、別のスレッドで動かしても Stop() で止まらない（2026-12-12。stop のあと、
 *   WAV の終わりまで鳴り続けた）ので使わない
 * - m4a は、WinRT の MediaPlayer で鳴らす（#80）。鳴り終わりや失敗の知らせ（MediaEnded、MediaFailed）は PowerShell 5.1 では受け取れないので、
 *   5 ミリ秒おきに状態を見る。PlaybackState は、None → Opening → Paused → Playing →（鳴り終わると）Paused と移る（2026-12-13 に確かめた）。
 *   Playing になったら started、そのあと Paused になったら played と書く
 * - m4a を鳴らせないときの形は 3 つある（2026-12-13 に確かめた）。ファイルの作りが壊れている（途中で切れているなど）ときは、MediaSource の State が
 *   Failed になる。音の形式を鳴らせないときは、Opening のあと None に戻る。音の中身が壊れていると、Paused のまま進まず、失敗したとは分からない
 *   ので、$startLimitMs（ふだんは 0.1 秒ほどで Playing になる）を過ぎたら鳴らせなかったことにする（待ち続けると、読み上げの順番待ちの
 *   ロックを持ったままになり、ほかのタブの読み上げも止まるため）
 * - MediaPlayer は、1 つを使い回す。2026-12-13 に、無音の m4a を 30 回ずつ 2 度鳴らして比べると、audiodg.exe のハンドルの増えはどちらも
 *   1 回約 28 で同じだが、パスを渡してから Playing になるまでは、使い回すと中央 75〜78 ミリ秒、1 回ごとに作って片付けると 93〜105 ミリ秒。
 *   このプロセスのハンドルの増えも、1 回約 0.5 と約 2.6 で、使い回すほうが少ない
 * - m4a を鳴らせるかは、聞かれたとき（m4a の行）だけ、MFStartup() を呼び、MediaPlayer を作ってみて確かめる。N エディションなどで Media
 *   Feature Pack がない PC では、mfplat.dll がないか、MFStartup() が失敗を返す。どちらになるかは Windows の版で違う可能性があるので、DLL が
 *   あるかだけでは決めない。作った MediaPlayer は、そのまま使う（初めて m4a を鳴らすときに作ると、その間は stop を読めない）。
 *   聞かれなければ、起動したときには作らない（WAV だけを鳴らす読み上げに、m4a の用意の時間をかけないため）
 * スクリプトの中では、バッククォート、「$」に続く「{」、バックスラッシュを使わない（JavaScript のテンプレートの記号と重なるため）。
 * 渡すときに、コメントの行と空の行を除く（withoutComments()）ので、行をまたぐ文字列は書かない（中の # で始まる行と空の行も消えるため）
 */
const PLAY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
$ascii = [System.Text.Encoding]::ASCII
$marshal = [System.Runtime.InteropServices.Marshal]
# DLL の関数を呼ぶための宣言だけを、メモリの上に作る（Add-Type と違い、csc.exe を動かさず、ファイルも書かない）。DLL は、初めて呼んだときに読み込まれる
function Import-Native($dll, $functions) {
  $type = [AppDomain]::CurrentDomain.DefineDynamicAssembly([System.Reflection.AssemblyName]::new('VoiceReplyNative'), 'Run').DefineDynamicModule('VoiceReplyNative').DefineType('VoiceReplyNative', 'Public')
  foreach ($native in $functions) {
    $method = $type.DefinePInvokeMethod($native[0], $dll, 'Public, Static, PinvokeImpl', 'Standard', [uint32], [Type[]]$native[1..6], 'Winapi', 'Auto')
    $method.SetImplementationFlags('PreserveSig')
  }
  return $type.CreateType()
}
$winmm = Import-Native 'winmm.dll' @(
  @('waveOutOpen', [IntPtr], [uint32], [IntPtr], [IntPtr], [IntPtr], [uint32]),
  @('waveOutPrepareHeader', [IntPtr], [IntPtr], [uint32]),
  @('waveOutWrite', [IntPtr], [IntPtr], [uint32]),
  @('waveOutReset', [IntPtr]),
  @('waveOutUnprepareHeader', [IntPtr], [IntPtr], [uint32]),
  @('waveOutClose', [IntPtr])
)
# WAVEHDR の中の位置と大きさ（64bit と 32bit で違う）
$flagsAt = 2 * [IntPtr]::Size + 8
$headerSize = 4 * [IntPtr]::Size + 16
$doneFlag = 1
# 前に音を出してから、これより長くたっていたら、装置が休んでいるかもしれないので、先に無音を鳴らして起こす（ミリ秒）
$wakeAfterMs = 5000
# 起こすための無音（PCM 16bit、モノラル、8000 Hz、50 ミリ秒）。PlaySync() は、鳴り終わるまで（装置が起きるまで）戻らないので、別のスレッドで呼ぶ
$silence = [byte[]]::new(44 + 800)
$ascii.GetBytes('RIFF').CopyTo($silence, 0)
[BitConverter]::GetBytes([int]836).CopyTo($silence, 4)
$ascii.GetBytes('WAVEfmt ').CopyTo($silence, 8)
[BitConverter]::GetBytes([int]16).CopyTo($silence, 16)
[byte[]](1, 0, 1, 0, 0x40, 0x1F, 0, 0, 0x80, 0x3E, 0, 0, 2, 0, 16, 0) | ForEach-Object { $i = 20 } { $silence[$i++] = $_ }
$ascii.GetBytes('data').CopyTo($silence, 36)
[BitConverter]::GetBytes([int]800).CopyTo($silence, 40)
$waker = [System.Media.SoundPlayer]::new([System.IO.MemoryStream]::new($silence))
$waker.Load()
$wake = [Delegate]::CreateDelegate([Action], $waker, 'PlaySync')
$waking = $null
$quiet = [System.Diagnostics.Stopwatch]::StartNew()
# m4a を鳴らす MediaPlayer（m4a を鳴らせるかを聞かれたときか、初めて m4a を鳴らすときに作り、使い回す）
$player = $null
# m4a を渡してから、これより長く鳴り始めなければ、鳴らせなかったことにする（ミリ秒）
$startLimitMs = 5000

function Write-Message($message) {
  [Console]::Out.WriteLine($message)
  [Console]::Out.Flush()
}

function Test-StopRequested {
  return $read.IsCompleted -and ($null -eq $read.Result -or $read.Result -eq 'stop')
}

function New-M4aPlayer {
  $created = [Windows.Media.Playback.MediaPlayer, Windows.Media, ContentType = WindowsRuntime]::new()
  $created.AutoPlay = $false
  # 音量の表示やキーボードの再生キーに、この音を出さない
  $created.CommandManager.IsEnabled = $false
  return $created
}

# この PC で m4a を鳴らせるか。Media Foundation があれば、MediaPlayer を作ってみる（作れたら、そのまま鳴らすのに使う）
# 0x20070 は MF_VERSION、1 は MFSTARTUP_LITE（ネットワークの部品を用意しない）
function Test-M4aPlayable {
  try {
    $mediaFoundation = Import-Native 'mfplat.dll' @(, @('MFStartup', [uint32], [uint32]))
    if ($mediaFoundation::MFStartup(0x20070, 1) -ne 0) { return $false }
    $script:player = New-M4aPlayer
    return $true
  } catch {
    return $false
  }
}

function Test-M4a($bytes) {
  return $bytes.Length -ge 12 -and $ascii.GetString($bytes, 4, 4) -eq 'ftyp'
}

function Read-Wav($bytes) {
  if ($bytes.Length -lt 12 -or $ascii.GetString($bytes, 0, 4) -ne 'RIFF' -or $ascii.GetString($bytes, 8, 4) -ne 'WAVE') {
    throw [System.IO.InvalidDataException]::new()
  }
  $format = $null
  $at = [long]12
  while ($at + 8 -le $bytes.Length) {
    $id = $ascii.GetString($bytes, $at, 4)
    $size = [long][BitConverter]::ToUInt32($bytes, $at + 4)
    $start = $at + 8
    $available = [Math]::Min($size, $bytes.Length - $start)
    if ($id -eq 'fmt ') {
      if ($available -lt 16) { throw [System.IO.InvalidDataException]::new() }
      # PCM（1）でない形式は、16 バイトより長ければ、cbSize（2 バイト）と、cbSize バイトの説明が続く。そろっていなければ、渡さない
      # （17 バイトなら cbSize が半分しかない。18 バイト以上なら、説明が cbSize に足りないことがある）
      if ([BitConverter]::ToUInt16($bytes, $start) -ne 1 -and
          ($available -eq 17 -or ($available -ge 18 -and [BitConverter]::ToUInt16($bytes, $start + 16) -gt ($available - 18)))) {
        throw [System.IO.InvalidDataException]::new()
      }
      # WAVEFORMATEX の大きさ（18 バイト）に足りないときは、0 で埋める（16 バイトなら cbSize が 0 になり、追加の説明はないものとして読まれる）
      $format = [byte[]]::new([Math]::Max(18, $available))
      [Array]::Copy($bytes, $start, $format, 0, $available)
    } elseif ($id -eq 'data') {
      if ($null -eq $format) { throw [System.IO.InvalidDataException]::new() }
      $block = [Math]::Max(1, [BitConverter]::ToUInt16($format, 12))
      return @{ Bytes = $bytes; Format = $format; Start = [int]$start; Length = [int]($available - $available % $block) }
    }
    $at = $start + $size + ($size % 2)
  }
  throw [System.IO.InvalidDataException]::new()
}

function Start-Wake {
  $script:waking = [System.Threading.Tasks.Task]::Run($wake)
  $quiet.Restart()
}

# 音の装置が休んでいるかもしれなければ起こし、起きるまで待つ。起きたら $true、待っている間に止められたら $false を返す
function Wait-Awake {
  if ($waking.IsCompleted -and $quiet.ElapsedMilliseconds -gt $wakeAfterMs) { Start-Wake }
  while (-not $waking.IsCompleted) {
    if (Test-StopRequested) { return $false }
    Start-Sleep -Milliseconds 5
  }
  return -not (Test-StopRequested)
}

function Assert-Wave($code) {
  if ($code -ne 0) { throw [System.ComponentModel.Win32Exception]::new([int]$code, "waveOut $code") }
}

# 後始末に失敗したら、理由を書いて、プロセスを終わらせる（OS がまだ使っているかもしれないので、WAV のメモリは片付けない）
function Assert-Cleanup($name, $code) {
  if ($code -ne 0) {
    Write-Message "fatal $name $code"
    exit 1
  }
}

# WAV（Read-Wav が返したもの）を waveOut で鳴らす。最後まで鳴らしたら $true、止められたら $false を返す。鳴らせなければ例外を投げる
function Invoke-Wave($wav) {
  $device = [IntPtr]::Zero
  $memory = [IntPtr]::Zero
  $prepared = $false
  $stopped = $false
  try {
    # 1 続きの場所に、WAVEHDR、ハンドルの受け取り口、形式、音の順に置く
    $formatAt = $headerSize + [IntPtr]::Size
    $dataAt = $formatAt + $wav.Format.Length
    $memory = $marshal::AllocHGlobal($dataAt + $wav.Length)
    $marshal::Copy([byte[]]::new($formatAt), 0, $memory, $formatAt)
    $marshal::Copy($wav.Format, 0, [IntPtr]::Add($memory, $formatAt), $wav.Format.Length)
    $marshal::Copy($wav.Bytes, $wav.Start, [IntPtr]::Add($memory, $dataAt), $wav.Length)
    $marshal::WriteIntPtr($memory, [IntPtr]::Add($memory, $dataAt))
    $marshal::WriteInt32($memory, [IntPtr]::Size, $wav.Length)
    Assert-Wave ($winmm::waveOutOpen([IntPtr]::Add($memory, $headerSize), [uint32]::MaxValue, [IntPtr]::Add($memory, $formatAt), [IntPtr]::Zero, [IntPtr]::Zero, 0))
    $device = $marshal::ReadIntPtr($memory, $headerSize)
    Assert-Wave ($winmm::waveOutPrepareHeader($device, $memory, $headerSize))
    $prepared = $true
    Assert-Wave ($winmm::waveOutWrite($device, $memory, $headerSize))
    Write-Message 'started'
    # 鳴らし終えると、OS が WAVEHDR に WHDR_DONE の印を付ける
    while (($marshal::ReadInt32($memory, $flagsAt) -band $doneFlag) -eq 0) {
      Start-Sleep -Milliseconds 5
      if (Test-StopRequested) {
        $stopped = $true
        break
      }
    }
  } finally {
    if ($device -ne [IntPtr]::Zero) {
      Assert-Cleanup 'waveOutReset' ($winmm::waveOutReset($device))
      if ($prepared) { Assert-Cleanup 'waveOutUnprepareHeader' ($winmm::waveOutUnprepareHeader($device, $memory, $headerSize)) }
      Assert-Cleanup 'waveOutClose' ($winmm::waveOutClose($device))
      $quiet.Restart()
    }
    if ($memory -ne [IntPtr]::Zero) { $marshal::FreeHGlobal($memory) }
  }
  # try の中で返すと、後始末に失敗して exit したときに、返しかけた値が標準出力に出る
  return -not $stopped
}

# m4a を WinRT の MediaPlayer で鳴らす。返すものと例外は、Invoke-Wave と同じ
function Invoke-M4a($file) {
  if ($null -eq $player) { $script:player = New-M4aPlayer }
  $source = [Windows.Media.Core.MediaSource, Windows.Media, ContentType = WindowsRuntime]::CreateFromUri([System.Uri]::new($file))
  $opening = $false
  $started = $false
  try {
    $player.Source = $source
    $player.Play()
    $waited = [System.Diagnostics.Stopwatch]::StartNew()
    while ($true) {
      Start-Sleep -Milliseconds 5
      $state = $player.PlaybackSession.PlaybackState
      if ($state -ne 'None') { $opening = $true }
      # 開けなかったか、開き始めたあとで None に戻った（鳴らせない形式など）
      if ($source.State -eq 'Failed' -or ($opening -and $state -eq 'None')) { throw [System.IO.InvalidDataException]::new() }
      if ($started) {
        if ($state -eq 'Paused') { return $true }
      } elseif ($state -eq 'Playing') {
        $started = $true
        Write-Message 'started'
      } elseif ($waited.ElapsedMilliseconds -gt $startLimitMs) {
        throw [System.TimeoutException]::new()
      }
      if (Test-StopRequested) { return $false }
    }
  } finally {
    $player.Pause()
    $player.Source = $null
    $source.Dispose()
    if ($started) { $quiet.Restart() }
  }
}

# WAV か m4a かを中身で見分けて鳴らし、結果を書く。止められたときは、何も書かない（stopped は、一番下のループが書く）
function Invoke-Play($file) {
  try {
    $bytes = [System.IO.File]::ReadAllBytes($file)
    $wav = if (Test-M4a $bytes) { $null } else { Read-Wav $bytes }
    if (-not (Wait-Awake)) { return }
    $finished = if ($null -eq $wav) { Invoke-M4a $file } else { Invoke-Wave $wav }
    if ($finished) { Write-Message 'played' }
  } catch {
    $failure = $_.Exception.GetBaseException()
    Write-Message ('failed {0} 0x{1:X8}' -f $failure.GetType().Name, $failure.HResult)
  }
}

$read = $reader.ReadLineAsync()
Start-Wake
Write-Message 'ready'
while ($null -ne ($line = $read.Result)) {
  $read = $reader.ReadLineAsync()
  if ($line -eq 'stop') {
    Write-Message 'stopped'
  } elseif ($line -eq 'm4a') {
    Write-Message $(if (Test-M4aPlayable) { 'm4a yes' } else { 'm4a no' })
  } elseif ($line -ne '') {
    Invoke-Play $line
  }
}
`;

/**
 * PowerShell のスクリプトから、コメントの行（空白のあとが # で始まる行）と空の行を除く。-EncodedCommand は、スクリプトを UTF-16 の base64
 * （1 文字が約 2.7 文字）にしてコマンド行で渡すので、Windows のコマンド行の上限（32,767 文字）に近づかないように短くする。
 * 行の途中の # は、文字列の中の # と見分けずに済むよう、残す
 */
function withoutComments(script) {
  return script
    .split('\n')
    .filter((line) => !/^\s*(#|$)/.test(line))
    .join('\n');
}

/**
 * Mac の osascript が、起動してから ready と書くまでを待つ上限。
 * ready は、音を鳴らす仕組みを温め終えてから書く（Intel の Mac、Core i9-9980HK で測ると 0.5〜0.6 秒）。
 * 上限を過ぎたら osascript を強制終了して、鳴らせなかったことにする（鳴らし始めていなければ、エンジンの声は OS の声で読み直す）
 */
const MAC_READY_TIMEOUT_MS = 5000;

/**
 * osascript -l JavaScript -e に渡す再生のスクリプト（JavaScript for Automation。やり取りの決まりは、ファイルの頭の説明）
 *
 * - 起動したら、音を鳴らす仕組みを温めてから（無音を音量 0 で 20 ミリ秒鳴らす）、標準出力に ready と書く
 *   （温めないと、1 つ目だけ鳴り始めるまでに約 0.3 秒かかる）
 * - 標準入力は、読んだバイトが改行までそろってから文字にする（日本語の途中で区切られて届いても化けさせない）
 * - 鳴らしていない間は、行が来るまで availableData で待つ。鳴らしている間は、読むものがあるかを poll(2) で待たずに確かめ（待つ時間は 0）、
 *   あるときだけ読む（availableData だけでは、行が来るまで戻らず、鳴り終わりに気づけない）。poll(2) は、JavaScript for Automation から
 *   ObjC.bindFunction で呼ぶ。標準入力が閉じたことも、読むものがあるとして返る
 * - stop と、標準入力が閉じたことは、鳴らしている間に見つけても取り出さず、音を止めて戻る。stopped と書くのも、終わるのも、run() のループだけ
 * - AVAudioPlayer で読み込めたら、標準出力に started と書いて鳴らし、鳴らし終えたら played と書く
 * - 読み込めない（ない、音声のファイルでない）、鳴らせないときは、何も鳴らさずに failed <理由> と書き、次の行を待つ
 *
 * JavaScript for Automation の注意:
 *   - 標準出力には NSFileHandle で書く（console.log は標準エラーに出る）
 *   - NSError の受け取り口は $() にする（Ref() を渡すと osascript が落ちる）
 *   - NSData の length は、数ではなく文字列で返る
 *   - 鳴り終わりを待つ間は、poll(2) の待つ時間を使わず、delay() で待つ（playing が false に変わるのに、delay() が回す処理が要る可能性があるため）
 * String.raw で書くので、スクリプトの中では、バッククォートと「$」に続く「{」を使わない（文字列は + でつなぐ）
 */
const MAC_PLAY_SCRIPT = String.raw`
ObjC.import('Foundation');
ObjC.import('AVFoundation');
ObjC.bindFunction('poll', ['int', ['pointer', 'unsigned int', 'int']]);

const POLL_SECONDS = 0.005;
const WARM_UP_SAMPLES = 441;
const STDIN_POLL_FD = $.NSMutableData.dataWithData($.NSData.alloc.initWithBase64EncodedStringOptions($('AAAAAAEAAAA='), 0));

const stdin = $.NSFileHandle.fileHandleWithStandardInput;
const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
const lines = [];
let pending = $.NSMutableData.data;
let closed = false;

function writeLine(line) {
  stdout.writeData($(line + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}

function readInput() {
  const chunk = stdin.availableData;
  if (Number(chunk.length) === 0) {
    closed = true;
    return;
  }
  pending.appendData(chunk);
  const text = $.NSString.alloc.initWithDataEncoding(pending, $.NSUTF8StringEncoding);
  if (text.isNil()) return;
  const parts = text.js.split('\n');
  pending = $.NSMutableData.dataWithData($(parts.pop()).dataUsingEncoding($.NSUTF8StringEncoding));
  lines.push(...parts.map((line) => line.replace(/\r$/, '')).filter((line) => line !== ''));
}

function stopRequested() {
  if (!closed && $.poll(STDIN_POLL_FD.mutableBytes, 1, 0) > 0) readInput();
  return closed || lines[0] === 'stop';
}

function statusText(code) {
  const chars = [24, 16, 8, 0].map((shift) => (code >>> shift) & 0xff);
  return chars.every((c) => c >= 0x20 && c < 0x7f) ? "'" + String.fromCharCode(...chars) + "'" : String(code);
}

function silentWav(samples) {
  const bytes = [];
  const u16 = (n) => bytes.push(n & 0xff, (n >>> 8) & 0xff);
  const u32 = (n) => bytes.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const ascii = (text) => [...text].forEach((c) => bytes.push(c.charCodeAt(0)));
  ascii('RIFF'); u32(36 + samples * 2); ascii('WAVE');
  ascii('fmt '); u32(16); u16(1); u16(1); u32(22050); u32(44100); u16(2); u16(16);
  ascii('data'); u32(samples * 2);
  for (let i = 0; i < samples * 2; i++) bytes.push(0);
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let base64 = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    base64 += table[(n >>> 18) & 63] + table[(n >>> 12) & 63];
    base64 += i + 1 < bytes.length ? table[(n >>> 6) & 63] : '=';
    base64 += i + 2 < bytes.length ? table[n & 63] : '=';
  }
  return $.NSData.alloc.initWithBase64EncodedStringOptions($(base64), 0);
}

function warmUp() {
  const player = $.AVAudioPlayer.alloc.initWithDataError(silentWav(WARM_UP_SAMPLES), $());
  if (player.isNil()) return;
  player.volume = 0;
  if (!player.play) return;
  while (player.playing) delay(POLL_SECONDS);
}

function playFile(file) {
  const error = $();
  const player = $.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(file), error);
  if (player.isNil()) {
    writeLine(error.isNil() ? 'failed unknown error' : 'failed ' + error.domain.js + ' ' + statusText(error.code));
    return;
  }
  if (stopRequested()) return;
  if (!player.prepareToPlay || !player.play) {
    writeLine('failed play() returned false');
    return;
  }
  writeLine('started');
  while (player.playing) {
    if (stopRequested()) {
      player.stop;
      return;
    }
    delay(POLL_SECONDS);
  }
  writeLine('played');
}

function run() {
  warmUp();
  writeLine('ready');
  for (;;) {
    while (lines.length === 0 && !closed) readInput();
    if (closed) return;
    const line = lines.shift();
    if (line === 'stop') writeLine('stopped');
    else playFile(line);
  }
}
`;

/** OS に合う鳴らし方を返す。対応していない OS では null */
function createWavPlayer(platform = process.platform) {
  switch (platform) {
    case 'win32':
      return new PersistentPlayer({
        command: WIN_POWERSHELL,
        args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(withoutComments(PLAY_SCRIPT), 'utf16le').toString('base64')],
        options: { windowsHide: true },
        readyTimeoutMs: WIN_READY_TIMEOUT_MS,
        asksM4a: true,
      });
    case 'darwin':
      return new PersistentPlayer({
        command: 'osascript',
        args: ['-l', 'JavaScript', '-e', MAC_PLAY_SCRIPT],
        readyTimeoutMs: MAC_READY_TIMEOUT_MS,
        asksM4a: false,
      });
    default:
      return null;
  }
}

module.exports = { createWavPlayer, PLAY_SCRIPT, withoutComments };
