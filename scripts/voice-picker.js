#!/usr/bin/env node
/**
 * 声を選ぶ画面の係（#29）。画面（mod）が、画面を開いている間だけ起動しておき、1 行の JSON で命令を送る
 *
 *   node voice-picker.js [（セッション）] [fullvoice]
 *
 * データフォルダは、環境変数 CLAUDE_PLUGIN_DATA（画面が渡す）。セッションは、画面を開いたタブのセッション。
 * 2 つ目の引数が fullvoice なら、/voice-reply:fullvoice の形で動き、まだ入っていない AivisHub の声も一覧に足す（#68。下の「AivisHub の声」）。
 * ないときは、/voice-reply:voice の形で動き、AivisHub には問い合わせない（一覧の答えの hub は null）。
 * 2 つの形の違いは、この引数で決める hub の有無だけで、ほかの命令と答えは同じ。
 * 試し聞きは、そのタブの読み上げとして、読み上げの順番待ち（lib/speech-queue.js）に並ぶ。同じタブの読み上げは止めて差し替え、
 * ほかのタブの読み上げは、読み終わるまで待つ（声が重ならない）。セッションがないときは、ほかのタブの読み上げと同じく、順番を待つ。
 *
 * 命令（標準入力。1 行に 1 つの JSON）:
 *   { type: 'list' }            声の一覧を返す。1 回目は、エンジンを起動する（下の「エンジン」）。
 *                               そのあとも、エンジンの状態が変わるたびと OS の声の一覧が取れたときに、一覧を送り直す
 *   { type: 'preview', voice }  その声で、試し聞きの文（previewText()）を読む（AivisHub の声は、AivisHub の試し聞きの音声を鳴らす）。前の試し聞きは、すぐに止める（合成の途中なら、HTTP の
 *                               要求を取りやめる）。すぐに鳴らせる声は、待たずに読み始める。その場で作る声は PREVIEW_DELAY_MS、
 *                               続けて押したときは BURST_WINDOW_MS 待ってから読み始め、その間に次の preview が来たら読まない（Previewer の説明）。
 *                               OS の声は、1 回目の list で声ごとに先に WAV に書いておく（voices/os-preview.js。say などは鳴り始めるまでに
 *                               約 2 秒かかるため）。エンジンの声は、作った 1 文目を取っておき、次からは作らずに鳴らす（voices/preview-cache.js）。
 *                               どちらも、先に起動しておいた再生のプロセス 1 つを使い回して鳴らす（lib/spare-players.js）
 *   { type: 'stop' }            今の試し聞きを止める（読み始める前なら読まない）。画面は、焦点が声のない所（検索欄、‹ Back）に移ったときに送る。
 *                               答えは、止めた試し聞きの preview の答え（stopped か skipped）だけ
 *   { type: 'nearby', voices }  焦点の近くの声（voice の配列。すぐ下、すぐ上、2 つ下、2 つ上の順）。焦点が止まっていて、エンジンが空いているときに、
 *                               この順に、エンジンの声の試し聞きを裏で用意しておく（voices/preview-prefetch.js）。画面は、焦点が動いたときと、
 *                               一覧が届いて焦点の近くの行が変わったときに送る。一覧にない声と OS の声は用意しない。答えはない
 *   { type: 'save', voice }     その声を選んだ声として書き（current-voice.json。lib/voice-settings.js の writeVoice()）、
 *                               読み上げがオフならオンにして、答えを返す。そのあと、読み上げに使うエンジンに、その声を前もって読み込ませ
 *                               （/initialize_speaker）、前に入れた声を消し、そのエンジンだけを残して、ほかのエンジンを止め、要るときだけエンジンを
 *                               立ち上げ直して、終わる（下の「声を決めたあと」）
 *   { type: 'install', voice }  AivisHub の声（voice の engine が hub）を DL して、エンジンに入れる（fullvoice の形だけ。下の「AivisHub の声」）。
 *                               待たずに受け、進み具合と結果は install の答えで返す。入れられるのは 1 度に 1 つ（入れている途中は error で答える）
 *   { type: 'cancel' }          入れている途中なら、取り消す（DL している途中なら、すぐにやめて、途中のファイルを消す）。エンジンに渡し始めたあとは
 *                               取り消せない（そのまま入れ終える）。入れていなければ何もしない。答えは、取り消したときの install の答えだけ
 *   { type: 'close' }           決めずに閉じた。保存してある声で読み上げに使うエンジンだけを残して、ほかのエンジンを止め、終わる。オン・オフは変えない
 *                               （オフなら、残したエンジンも、見張り役が自分で止める）。声を入れている途中なら、DL している途中は取り消して
 *                               途中のファイルを消し、エンジンに渡している途中は入れ終わるのを待ってから、片付ける
 *   標準入力が閉じたときも、close と同じにする（答えは書かない）
 * voice の形（一覧のどの声かを指す）:
 *   エンジンの声  { engine: （エンジンの名前）, styleId: （スタイル ID） }
 *   OS の声       { engine: 'os', osVoice: （声の名前） }
 *   AivisHub の声 { engine: 'hub', model: （モデルの UUID）, style: （一覧の styles の中の番号） }。試し聞きと入れる（install）だけ
 *                 （保存はしない。入れたあとは、エンジンの声として選ぶ）
 *   一覧にない声（エンジンが動いていない、そのスタイルがない、OS にない声、AivisHub の一覧にない声や、この PC で鳴らせる試し聞きの音声のない声）は、
 *   試し聞きも保存もしない（error で答える）
 *
 * 答え（標準出力。1 行に 1 つの JSON）:
 *   { type: 'list', enabled, current, engines, os, hub, lostVoice }
 *       enabled  読み上げがオンか
 *       current  選んでいる声（current-voice.json の中身。lib/voice-settings.js の readVoice()。選んでいなければ null）
 *       engines  表のエンジンごとに { engine, displayName, state, speakers }。表の順（AivisSpeech Engine が先）
 *                state は EngineState。speakers は、ready のときだけ中身がある（engine-voice.js の speakerList() の形）
 *       os       { state: 'loading' | 'ready' | 'failed', voices: [{ name, displayName, spokenName }] }
 *                （日本語の声。voices/index.js の listOsVoices()。displayName は画面に出す名前、spokenName は試し聞きで名乗る名前）
 *       hub      /voice-reply:voice の形では null。fullvoice の形では { engine, state, line, voices }
 *                engine  AivisHub の声を入れるエンジン（表で hub を持つもの）の名前。画面は、このエンジンの欄に並べる
 *                state   loading（一覧を取っている途中か、m4a を鳴らせるかを調べている途中か、エンジンの起動を待っている）、ready、
 *                        failed（一覧が取れず、取っておいた一覧もない）、
 *                        unavailable（エンジンが動いていないので、入っている声を見分けられない。並べない）
 *                line    画面に出す 1 行（古い一覧を使った、取れなかった。hub/models.js の loadHubModels()）か null
 *                voices  まだ入っていない声（hub/models.js の hubVoices()。types/index.d.ts の PickerHubVoice）。ready のときだけ中身がある
 *       lostVoice  選んでいた声がエンジンからなくなり、初期の声に戻したことの 1 行（英語。voices/lost-voice.js）。なければ null
 *   { type: 'preview', voice, result }  試し聞きが終わった。result は PreviewResult
 *   { type: 'save', voice, notice, prompt }
 *                                       書いた。voice は書いた中身。notice は、読み上げをオンにしたときの 1 行（ENABLED_NOTICE）か null。
 *                                       prompt は、読み上げをオンにしたときの要約の指示（prompts/speak.md）か null。画面は、これを
 *                                       そのセッションの Claude に渡す（セッションの始めにオフで、指示を受け取っていないため。toggle.js と同じ）
 *   { type: 'install', voice, state, ... }
 *                                       声を入れる進み具合と結果（state は InstallState）。voice は install の命令の voice
 *                                         downloading、verifying、installing  進み具合。downloaded と total に、DL した量と全部の大きさ（バイト）。
 *                                                                             installing はエンジンに渡している（取り消せない）
 *                                         done       入れ終えた。一覧を送り直してから書く（その声は hub から消え、エンジンの声に移っている）。
 *                                                    installed は、ライセンスの画面を開いたスタイルの、エンジンの声（{ engine, speakerUuid,
 *                                                    speakerName, styleId }。エンジンの声の一覧に見つからなければ null）。name は声の名前
 *                                         cancelled  取り消した
 *                                         failed     入れられなかった。reason は失敗の種類（hub/installer.js の InstallFailure。画面は、これで
 *                                                    英語の状態の言葉を決める）、message は、その「 - 」のあとに出す英語（詳しくと、次にすること）
 *                                       done と failed の recordError は、入れた記録を書こうとして書けなかったときの理由か null。
 *                                       done、cancelled、failed の leftover は、DL の途中のファイルを消せなかったときの、そのパスか null
 *   { type: 'cleanup', kept, restartFailed }
 *                                       声を決めたあとの片付けで、知らせることがあるときだけ、done の前に書く（うまくいったときは書かない）。
 *                                       kept は、消せなかった前の声（hub/old-voices.js の removeOldVoices() の kept）か null。
 *                                       restartFailed は、立ち上げ直そうとして動かなかったエンジンの表示名か null
 *   { type: 'done' }                    save か close の片付けが終わった。このあと係は終わる
 *   { type: 'error', request, message } 命令を受けられなかった（request は命令の type。読めない行なら null）。係は続ける
 *   データフォルダが渡されていないとき、声を選べない OS では、{ type: 'error', request: null, message } を書いて、すぐに終わる
 *
 * エンジン:
 *   1 回目の list で、表のエンジンを表の順に 1 つずつ起動する（engines/keeper-client.js の startEngines()。読み上げがオフでも起動する）。
 *   画面を開いている間は、見張り役につながったままにする（pick。オフでも、時間でも止まらない）。
 *   動いていて声の一覧が取れたエンジンでは、焦点の近くのキャラクターの試し聞きを、裏で用意する（nearby。開いたときに焦点が検索欄にあれば、
 *   一覧の上から。voices/preview-prefetch.js）。
 *   URL を環境変数で変えているエンジンは起動せず、その URL に声の一覧を問い合わせる（応答すれば ready）。
 *   save と close では、つながりを全部切り（起動の途中のものは取りやめる）、起動の取りやめが終わってから、残すエンジンのほかを止める
 *   （keepOnly()）。読み上げに使うエンジンは、voices/index.js の chosenEngine() で決める。
 *
 * AivisHub の声（fullvoice の形）:
 *   1 回目の list で、AivisHub の一覧を取る（hub/models.js。取っておいた一覧が 24 時間より新しければ、問い合わせない）。同時に、この PC で
 *   m4a を鳴らせるかを、再生のプロセスに聞く（lib/wav-player.js の canPlayM4a()）。鳴らせない m4a は、音声のないものと同じに扱うので、
 *   答えが届くまで、一覧を出さない（先に出すと、あとから行の印が変わるため。待つ上限は lib/wav-player.js が決め、過ぎたら鳴らせないものとして扱う）。
 *   エンジンの /speakers に話者がいる声（入っている声）は除く。試し聞きは、その声の行に焦点が来て鳴らすときだけ、AivisHub の
 *   試し聞きの音声を落として取っておき（hub/sample-audio.js）、ほかの試し聞きと同じ再生のプロセスで鳴らす。
 *   install で、その声を DL して自分の PC のエンジンに入れる（hub/installer.js。ディスクの空きを確かめ、DL し、大きさと checksum を照らし、
 *   エンジンに渡し、入れた記録を書き、/speakers に出たことを確かめる）。入れ終えたら、エンジンの声の一覧を取り直して、一覧を送り直す
 *
 * 声を決めたあと（save。#79。#finishSave()）:
 *   1. 決めた声を、エンジンに前もって読み込ませる。裏での用意の途中の段が終わるのも待つ（そのあとは、ほかのモデルを読み込ませない）
 *   2. 前に入れた声を消す（hub/old-voices.js。入れた記録にある声だけ。決めた声で短い文を作れること（OS の声なら WAV に書けること）を確かめ、
 *      ほかのタブの読み上げが終わるのを待ってから消す）。AivisSpeech の声でない声（VOICEVOX、OS の声）を決めたときも消す
 *   3. 見張り役とのつながりを切り、使うエンジンだけを残して、ほかを止める
 *   4. 決めた声のほかのモデルを AivisSpeech Engine が読み込んでいて（2 で見る）、そのエンジンを見張り役が起動していれば、立ち上げ直す
 *      （engines/keeper-client.js の restartEngine()。読み込んだモデルのメモリは、エンジンを止めるまで空かないため）。利用者が起動した
 *      エンジンは、立ち上げ直さない
 *   画面は、save の答えで閉じる（片付けは裏で続く）ので、消せなかった、立ち上げ直せなかったことは、cleanup の答えで返し、画面が会話に 1 行で出す。
 *   決めずに閉じたとき（close）は、声を消さず、立ち上げ直しもしない
 *
 * シグナル（SIGTERM、SIGINT、SIGHUP）を受けたときは、試し聞きの声を止め、声を入れている途中なら、途中のファイルを消して、すぐに終わる。
 * エンジンに渡し始めていた（POST を送った）ときは、終わったあとでエンジンが入れ終えるかもしれないので、入れた記録を書いてから終わる
 * （hub/installer.js の「入れた記録」。入れ終わるのは待たない。POST の時間切れは 3 分あり、その間、係が終わらなくなるため。
 * Windows では、外から SIGTERM で止められると、ここを通らずに終わるので書けない）
 * （エンジンを止めるのは、見張り役の時間に任せる。つながりは OS が切るので、見張り役は、そこから止めるまでの時間を数える）。
 */
'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const { setTimeout: sleep } = require('node:timers/promises');
const { ENGINES } = require('./engines/catalog');
const { StartResult, startEngines, keepOnly, restartEngine } = require('./engines/keeper-client');
const engineVoice = require('./voices/engine-voice');
const { getOsVoice, listOsVoices, chosenEngine } = require('./voices');
const { LostVoicePlace, createChosenVoice, takeLostVoiceLine, clearLostVoice } = require('./voices/lost-voice');
const { OsPreviewAudio, RenderedVoice } = require('./voices/os-preview');
const { PreviewCache } = require('./voices/preview-cache');
const { PreviewPrefetcher } = require('./voices/preview-prefetch');
const { SpeechQueue } = require('./lib/speech-queue');
const { SparePlayers } = require('./lib/spare-players');
const { loadHubModels, hubVoices, findSampleUrl } = require('./hub/models');
const { SampleAudio } = require('./hub/sample-audio');
const { InstallStep, installHubModel, partialFileOf } = require('./hub/installer');
const { removeOldVoices } = require('./hub/old-voices');
const { getDataDir, getWorkDir, getAudioDir, getPreviewCacheDir, getHubDir } = require('./lib/paths');
const { isEnabled, setEnabled } = require('./lib/state');
const { readVoice, writeVoice } = require('./lib/voice-settings');
const { readSpeakPrompt } = require('./lib/prompts');

/**
 * その場で作る声の試し聞きを、読み始めるまで待つ時間（Previewer の説明）。
 * 上下の矢印を 0.1 秒おきに押したときに、最初の行の声を作り始めない長さにする
 */
const PREVIEW_DELAY_MS = 150;
/**
 * 前の試し聞きが来てから、これより短い間に来た試し聞きは、続けて押したものとみなす。続けて押したときに、読み始めるまで待つ時間にも使う。
 * 2 つを同じにするのは、続けて押している間は、どの速さでも通り過ぎた行を鳴らさないため（待つ時間のほうが短いと、その間の速さ
 * （150 ミリ秒だったときの 0.15〜0.3 秒おき）で押したときに、1 行ごとに鳴り始めては止まる。#82）
 */
const BURST_WINDOW_MS = 300;
/** セッションが渡されなかったときに、読み上げの順番待ちで使うセッション（どのタブとも違うので、ほかのタブの読み上げを待つ） */
const NO_SESSION = 'voice-picker';
/**
 * 前に入れた声を消す前に、読み上げの順番待ちに並ぶときのセッション。どのタブとも違うので、この画面のタブの読み上げも、止めずに終わるのを待つ。
 * 係ごとに分けるのは、2 つの画面で同時に声を決めたときに、片方が並ぶのをやめないため
 */
const CLEANUP_SESSION = `voice-picker-cleanup-${process.pid}`;
/**
 * 前に入れた声を消す前に、ほかの読み上げが終わるのを待つ上限。読み上げの要約は 30 秒から 1 分くらい（prompts/speak.md）なので、その 1 つを待てる長さにする。
 * 過ぎたら消さずに残す（次に声を決めたときに消す）。待っている間に画面を開き直すと、この係が終わるまで一覧が出ないので、長くしすぎない
 */
const READING_WAIT_MS = 60 * 1000;
/** 起動の 2 つ目の引数。これなら /voice-reply:fullvoice の形で動く（ファイルの頭の説明） */
const FULLVOICE = 'fullvoice';
/** AivisHub の声の voice の engine（ファイルの頭の「voice の形」） */
const HUB = 'hub';
/** AivisHub の声を入れるエンジン（表で hub を持つもの） */
const HUB_ENGINE = ENGINES.find((engine) => engine.hub !== undefined);

/** 試し聞きの文（#29 の 2026-12-09 の追記で決めた文） */
function previewText(name) {
  return `こんにちは、${name}です。この声で、Claude Code の返事を読み上げます。作業が終わったときも、この声でお知らせします。`;
}

/** 読み上げをオンにしたことを知らせる 1 行（文ではなく、ターミナルの表示の形。声を選ぶ画面の 1 行の知らせにそろえ、「見出し: 中身」と書く） */
const ENABLED_NOTICE = 'Speech: off → on';

/**
 * 一覧にない声を試し聞きか保存しようとしたときの失敗（画面の 1 行の知らせ。英語の「何が起きたか - 詳しく. 次にすること.」の形。
 * 声を入れる失敗（install）の文は、画面が「✖ Install failed - 」のあとに出すので、「詳しく. 次にすること.」だけを書く）
 */
const NOT_LISTED_MESSAGE = 'Not in the list - the engine is not running, or the voice was removed. Reopen.';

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

/** 一覧の答えの hub の state（ファイルの頭の説明） */
const HubState = Object.freeze({
  LOADING: 'loading',
  READY: 'ready',
  FAILED: 'failed',
  UNAVAILABLE: 'unavailable',
});

/** install の答えの state（ファイルの頭の説明）。進み具合は hub/installer.js の InstallStep と同じ文字 */
const InstallState = Object.freeze({
  DOWNLOADING: InstallStep.DOWNLOADING,
  VERIFYING: InstallStep.VERIFYING,
  INSTALLING: InstallStep.INSTALLING,
  DONE: 'done',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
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
 * そこで最新でなくなり、順番待ちをやめるか、自分の声を止める。そのあと、次の「待つ時間」だけ待ち、前の試し聞きがロックを返すのを
 * 待ってから、ロックを取って読む（ほかのタブの読み上げの途中なら、読み終わるまで待つ）。
 *
 * 待つ時間:
 *   すぐに鳴らせる声（声の canPlayAtOnce()。OS の声で WAV を書き終えたもの、エンジンの声で 1 文目を取ってあるもの）  待たない
 *   その場で作る声  PREVIEW_DELAY_MS。エンジンは、HTTP の要求を取りやめても、頼まれた声を作り続け、頼まれた順に 1 つずつ作る。
 *                   通り過ぎた行の声を作り始めると、目当ての声がその後ろに並ぶ（2026-12-10 に AivisSpeech Engine で、ほかの声を 1 つ
 *                   作っている途中に頼むと、1 文目ができるまでが 0.85 秒から 1.71 秒に延びた）
 *   続けて押したとき（前の試し聞きから BURST_WINDOW_MS のうち）  すぐに鳴らせる声でも BURST_WINDOW_MS。待たないと、通り過ぎた行の声が
 *                   それぞれ鳴りかけては止まる。続けて押したうちの最初の行は、続けて押すとはまだ分からないので、
 *                   すぐに鳴らせる声なら鳴り始める（次に押したときに止める）
 * その前に、裏でその声を用意している途中なら（voices/preview-prefetch.js の inFlight()）、その段が終わるのを待つ。同じ文を並べて作ると、
 * どちらも遅くなる（2026-12-10 に AivisSpeech Engine で、裏で 1 文目を作っている途中に試し聞きを始めると、鳴り始めるまでが
 * 1.1 秒から 2.2 秒に延びた）。待ち終えれば、取ってある 1 文目をすぐに鳴らせる
 * 待っている間に止められたら（次の試し聞き、save、close）、すぐに待つのをやめる（次の試し聞きを、前の試し聞きの待ちで遅らせない）
 */
class Previewer {
  #session;
  #workDir;
  /** 今の試し聞き（{ voice, stopped, signal, stop(), done }）。まだ一度も読んでいなければ null */
  #current = null;
  /** 前の試し聞きが来た時刻（Date.now()）。まだ来ていなければ null */
  #lastPlayAt = null;

  constructor(session, workDir) {
    this.#session = session;
    this.#workDir = workDir;
  }

  /**
   * 試し聞きを始める。前の試し聞きは、すぐに止める。読み終わったら（読まなかったときも）PreviewResult で resolve する。reject しない
   * @param {() => object} makeVoice  声を作る（すぐに呼ぶ。canPlayAtOnce() と speak() と kill() と、鳴らし始めたかの started を持つもの。
   *                                  engine-voice.js の声か、voices/os-preview.js の RenderedVoice）
   * @param {string} text            読む文
   * @param {Promise<void>|null} [prefetching]  裏でその声を用意している途中なら、その段が終わったら resolve する Promise（reject しない）
   */
  play(makeVoice, text, prefetching = null) {
    const now = Date.now();
    const burst = this.#lastPlayAt !== null && now - this.#lastPlayAt < BURST_WINDOW_MS;
    this.#lastPlayAt = now;
    this.#current?.stop();
    const previous = this.#current?.done ?? Promise.resolve();
    const abort = new AbortController();
    const run = {
      voice: makeVoice(),
      stopped: false,
      signal: abort.signal,
      stop() {
        this.stopped = true;
        abort.abort();
        this.voice.kill();
      },
      done: null,
    };
    run.done = this.#run(run, previous, text, burst, prefetching);
    this.#current = run;
    return run.done;
  }

  /** 今の試し聞きを止め、ロックを返し終わるまで待つ（save と close の前。stop の命令では待たない） */
  async stop() {
    this.#current?.stop();
    await this.#current?.done;
  }

  async #run(run, previous, text, burst, prefetching) {
    try {
      return await this.#speakInTurn(run, previous, text, burst, prefetching);
    } catch {
      // 順番待ちのファイルを書けなかったときなど。読まない声は止める（エンジンの声は、裏での用意に、声を作り終えたと知らせる）
      run.voice.kill();
      return PreviewResult.FAILED;
    }
  }

  /** 読み上げの順番待ちに並んでから読む。終わったら（例外のときも）ロックを返す */
  async #speakInTurn(run, previous, text, burst, prefetching) {
    const queue = new SpeechQueue(this.#session, this.#workDir);
    try {
      queue.register();
      // 裏でこの声を用意している途中なら、終わるのを待つ（止められたら、すぐにやめる）
      if (prefetching !== null) {
        await Promise.race([prefetching, new Promise((resolve) => run.signal.addEventListener('abort', resolve, { once: true }))]);
        if (run.stopped) return PreviewResult.SKIPPED;
      }
      // 待つ時間（Previewer の説明）。止められたら、sleep() は reject して、すぐに終わる
      if (burst || !(await run.voice.canPlayAtOnce(text))) {
        await sleep(burst ? BURST_WINDOW_MS : PREVIEW_DELAY_MS, undefined, { signal: run.signal }).catch(() => {});
      }
      if (run.stopped) return PreviewResult.SKIPPED;
      await previous;
      // 待っている間に次の試し聞きが来たか、止められたら（save、close）、ロックを取らずに false が返る
      // （ほかのタブの読み上げを待っている途中でも、待つのをやめる）。ロックを取ったあとに止められていても、読まない
      if (!(await queue.acquire(() => run.stopped)) || run.stopped) {
        // 止められずに順番を取れなかった（ほかの読み上げを待ちきれなかった）ときも、読まない声は止める
        // （エンジンの声は、裏での用意に、声を作り終えたと知らせる。知らせないと、画面を閉じるまで裏での用意が始まらない）
        run.voice.kill();
        return PreviewResult.SKIPPED;
      }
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
  /** OS の声の試し聞きを、先に WAV に書いておくもの */
  #osPreview;
  /** 先に起動しておき、試し聞きで使い回す再生のプロセス */
  #players = new SparePlayers();
  /** エンジンの声の試し聞きの 1 文目を、取っておくもの */
  #previewCache;
  /** 焦点の近くのキャラクターの試し聞きを、裏で用意するもの */
  #prefetcher = new PreviewPrefetcher();
  /** 見張り役が起動したエンジンの名前（利用者が起動したエンジンは、立ち上げ直さないため） */
  #keptByKeeper = new Set();
  /** 選んでいた声がなくなって初期の声に戻したことの 1 行（voices/lost-voice.js）。なければ null */
  #lostVoice = null;
  /** エンジンの名前ごとの { engine, state, speakers } */
  #engines = new Map(ENGINES.map((engine) => [engine.name, { engine, state: EngineState.STARTING, speakers: [] }]));
  #os = { state: 'loading', voices: [] };
  #started = false;
  /** save か close に入ったか（入ったら、main はほかの命令を読まない） */
  #finishing = false;
  /** fullvoice の形か（AivisHub の声を一覧に足すか） */
  #withHub;
  /**
   * AivisHub の一覧。loaded は取り終えたか、models は hub/models.js の loadHubModels() の models、line はその 1 行、canPlayM4a は、
   * この PC で m4a の試し聞きの音声を鳴らせるか
   */
  #hub = { loaded: false, models: null, line: null, canPlayM4a: false };
  /** AivisHub の試し聞きの音声を、落として取っておくもの */
  #samples;
  /** 入れている途中の声（{ voice, abort, done }。done は、片付けて答えを書き終えたら resolve する）。入れていなければ null */
  #install = null;
  /** 起動の取りやめ（startEngines() の signal） */
  #abort = new AbortController();
  /** startEngines() の結果の Promise（取りやめが終わるのを待つため） */
  #starts = [];

  /**
   * @param {{ env: object, dataDir: string, session: string, write: (message: object) => void, withHub?: boolean }} options
   *   write は、答えを 1 つ書く。withHub は fullvoice の形か（AivisHub の声を一覧に足す）
   */
  constructor({ env, dataDir, session, write, withHub = false }) {
    this.#env = env;
    this.#dataDir = dataDir;
    this.#write = write;
    this.#withHub = withHub;
    this.#samples = new SampleAudio(getHubDir(dataDir));
    this.#previewer = new Previewer(session, getWorkDir(dataDir));
    this.#previewCache = new PreviewCache(getPreviewCacheDir(dataDir));
    this.#osPreview = new OsPreviewAudio({
      parentDir: getAudioDir(dataDir),
      makeVoice: (name) => getOsVoice(env, name),
      players: this.#players,
    });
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
        this.#prefetcher.focusMoved();
        void this.#previewer.stop();
        return;
      case 'nearby':
        this.#nearby(message.voices);
        return;
      case 'install':
        this.#startInstall(message.voice);
        return;
      case 'cancel':
        // エンジンに渡し始めたあとは、hub/installer.js が signal を見ないので、取り消さずに入れ終える
        this.#install?.abort.abort();
        return;
      case 'save':
        await this.#save(message.voice);
        return;
      case 'close':
        await this.close();
        return;
      default:
        this.#error(typeof message?.type === 'string' ? message.type : null, 'Unknown request - the helper may be older than the picker. Close and reopen.');
    }
  }

  /** 決めずに閉じる（close の命令と、標準入力が閉じたとき）。保存してある声で読み上げに使うエンジンだけを残す */
  async close() {
    this.#finishing = true;
    this.#prefetcher.close();
    await this.#endInstall();
    await this.#previewer.stop();
    const keep = chosenEngine(readVoice(this.#dataDir));
    await this.#finish(keep?.name ?? null, '声を選ぶ画面を閉じた（選んである声のエンジンのほかは止める）');
  }

  /**
   * シグナルを受けたとき。試し聞きの声を止め、書いておいた WAV を消し、先に起動しておいた再生のプロセスを終わらせる（待たない）。
   * 声を入れている途中なら、取り消させて、途中のファイルを消す（すぐに終わるので、ここで消す）。エンジンに渡し始めていたときは、
   * 入れた記録を書く。書き終えたら（書くものがなければ、すぐに）resolve する。呼んだ側は、そのあとで終わる
   */
  async stopPreview() {
    const run = this.#install;
    const recorded = run?.recordNow?.();
    if (run !== null) {
      run.abort.abort();
      try {
        fs.rmSync(partialFileOf(this.#dataDir, run.voice.model), { force: true });
      } catch {
        // 消せなくても（Windows で開いているときなど）、次に同じ声を入れるときに書き直す
      }
    }
    this.#prefetcher.close();
    void this.#previewer.stop();
    void this.#osPreview.close();
    this.#players.close();
    await recorded;
  }

  #list() {
    if (!this.#started) {
      this.#started = true;
      this.#start();
    }
    this.#publish();
  }

  /**
   * 試し聞きの再生のプロセスを先に起動しておき、エンジンを起動し、OS の声の一覧を取る（1 回目の list。ファイルの頭の「エンジン」）。
   * fullvoice の形なら、AivisHub の一覧も取る（ファイルの頭の「AivisHub の声」）
   */
  #start() {
    this.#lostVoice = takeLostVoiceLine(this.#dataDir, LostVoicePlace.PICKER);
    this.#players.fill();
    if (this.#withHub) {
      Promise.all([loadHubModels(getHubDir(this.#dataDir), HUB_ENGINE.hub), this.#players.canPlayM4a()]).then(([{ models, line }, canPlayM4a]) => {
        this.#hub = { loaded: true, models, line, canPlayM4a };
        this.#publish();
      });
    }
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

  /**
   * エンジンを起動し終わった（起動しなかったときも）。動いていれば、声の一覧を問い合わせる。選んである声がその一覧になければ、
   * 初期の声に戻して、1 行で知らせる（voices/lost-voice.js）
   */
  async #afterStart(engine, result) {
    if (result === StartResult.CANCELLED) return;
    if (result !== StartResult.READY && result !== StartResult.RUNNING) {
      this.#setEngine(engine, result, []);
      return;
    }
    if (result === StartResult.READY) this.#keptByKeeper.add(engine.name);
    const speakers = await createChosenVoice(engine, this.#env, this.#dataDir, readVoice(this.#dataDir)).listSpeakers();
    this.#lostVoice ??= takeLostVoiceLine(this.#dataDir, LostVoicePlace.PICKER);
    if (speakers === null) {
      this.#setEngine(engine, EngineState.NO_RESPONSE, []);
      return;
    }
    this.#setEngine(engine, EngineState.READY, speakers);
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
      hub: this.#withHub ? this.#hubList() : null,
      lostVoice: this.#lostVoice,
    });
  }

  /** 一覧の答えの hub（fullvoice の形のとき。ファイルの頭の説明） */
  #hubList() {
    const { loaded, models, line, canPlayM4a } = this.#hub;
    const entry = this.#engines.get(HUB_ENGINE.name);
    const base = { engine: HUB_ENGINE.name, line, voices: [] };
    if (!loaded || entry.state === EngineState.STARTING) return { ...base, state: HubState.LOADING };
    if (models === null) return { ...base, state: HubState.FAILED };
    if (entry.state !== EngineState.READY) return { ...base, state: HubState.UNAVAILABLE };
    const installed = new Set(entry.speakers.map((speaker) => speaker.uuid));
    return { ...base, state: HubState.READY, voices: hubVoices(models, installed, canPlayM4a, HUB_ENGINE.hub.pageUrl) };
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
    // 前の試し聞きを止めてエンジンが空いても、前の焦点の近くの声を裏で用意し始めないよう、先に数え直させる
    this.#prefetcher.focusMoved();
    if (voice?.engine === HUB) {
      this.#previewHub(voice);
      return;
    }
    const found = this.#find(voice);
    if (found === null) {
      this.#error('preview', NOT_LISTED_MESSAGE);
      return;
    }
    const text = previewText(found.osVoice === undefined ? found.speaker.name : found.osVoice.spokenName);
    const makeVoice =
      found.osVoice === undefined
        ? () =>
            engineVoice.createWithStyle(found.engine, this.#env, found.style.id, {
              players: this.#players,
              firstSentenceCache: this.#previewCache,
              activity: this.#prefetcher.activity(found.engine.name),
            })
        : () => this.#osPreview.voice(found.osVoice.name, text);
    const prefetching = found.osVoice === undefined ? this.#prefetcher.inFlight(`${found.engine.name}:${found.style.id}`) : null;
    this.#previewer.play(makeVoice, text, prefetching).then((result) => {
      this.#write({ type: 'preview', voice, result });
    });
  }

  /**
   * AivisHub の声の試し聞き。AivisHub の試し聞きの音声を、落として取っておき（取ってあれば落とさずに）、先に起動しておいた再生のプロセスで鳴らす。
   * 一覧にない声と、この PC で鳴らせる音声のない声は、error で答える（画面は、音声のない声では preview を送らない）
   */
  #previewHub(voice) {
    const models = this.#withHub ? (this.#hub.models ?? []) : [];
    const url = findSampleUrl(models, voice.model, voice.style, this.#hub.canPlayM4a);
    if (url === null) {
      this.#error('preview', 'No preview - not in the AivisHub list, or it has no sample. Reopen.');
      return;
    }
    const makeVoice = () =>
      new RenderedVoice(
        () => this.#samples.file(url),
        this.#players,
        () => this.#samples.has(url),
      );
    this.#previewer.play(makeVoice, '').then((result) => {
      this.#write({ type: 'preview', voice, result });
    });
  }

  /**
   * 焦点の近くの声（nearby）を、裏で用意させる（voices/preview-prefetch.js）。一覧にない声と OS の声は除く。
   * 用意する声は、試し聞きと同じスタイルと文（そのまま、試し聞きの 1 文目として取っておく）
   */
  #nearby(voices) {
    if (!Array.isArray(voices)) {
      this.#error('nearby', 'Invalid request - voices is not an array. Close and reopen.');
      return;
    }
    const items = [];
    for (const voice of voices) {
      const found = this.#find(voice);
      if (found === null || found.osVoice !== undefined) continue;
      items.push({
        engine: found.engine.name,
        key: `${found.engine.name}:${found.style.id}`,
        text: previewText(found.speaker.name),
        voice: () => engineVoice.createWithStyle(found.engine, this.#env, found.style.id, { firstSentenceCache: this.#previewCache }),
      });
    }
    this.#prefetcher.setNearby(items);
  }

  /**
   * AivisHub の声を入れ始める（hub/installer.js。待たない）。fullvoice の形でない、入れている途中、一覧にない声は、error で答える
   * （画面は、message を「✖ Install failed - 」のあとに出すので、英語の「詳しく. 次にすること.」だけを書く）。
   * 進み具合と結果は install の答えで返す
   */
  #startInstall(voice) {
    if (!this.#withHub) {
      this.#error('install', 'this picker cannot install voices. Open it with /voice-reply:fullvoice.');
      return;
    }
    if (this.#install !== null) {
      this.#error('install', 'another voice is being installed; one at a time. Wait for it to finish.');
      return;
    }
    const known = voice?.engine === HUB && (this.#hub.models ?? []).some((model) => model.uuid === voice.model);
    if (!known || this.#engines.get(HUB_ENGINE.name).state !== EngineState.READY) {
      this.#error('install', 'not in the AivisHub list, or the engine is not running. Reopen.');
      return;
    }
    // recordNow は、エンジンに渡し始めたら、入れた記録をすぐ書く関数（シグナルで終わるときに呼ぶ。stopPreview()）
    const run = { voice, abort: new AbortController(), done: null, recordNow: null };
    const onProgress = ({ step, downloaded, total }) => this.#write({ type: 'install', voice, state: step, downloaded, total });
    run.done = installHubModel({
      uuid: voice.model,
      styleIndex: voice.style,
      engine: HUB_ENGINE,
      env: this.#env,
      dataDir: this.#dataDir,
      signal: run.abort.signal,
      onProgress,
      onSend: (recordNow) => {
        run.recordNow = recordNow;
      },
    }).then((result) => this.#afterInstall(run, result));
    this.#install = run;
  }

  /**
   * 入れ終えた（取り消した、失敗したときも）。入れ終えたら、エンジンの声の一覧を取り直して一覧を送り直し、焦点を置くエンジンの声を添えて答える
   */
  async #afterInstall(run, result) {
    try {
      if (result.outcome === 'done') {
        const speakers = await engineVoice.create(HUB_ENGINE, this.#env).listSpeakers();
        if (speakers !== null) this.#setEngine(HUB_ENGINE, EngineState.READY, speakers);
        this.#write({
          type: 'install',
          voice: run.voice,
          state: InstallState.DONE,
          installed: this.#installedVoice(result.target),
          name: result.name,
          recordError: result.recordError,
          leftover: result.leftover,
        });
      } else if (result.outcome === 'cancelled') {
        this.#write({ type: 'install', voice: run.voice, state: InstallState.CANCELLED, leftover: result.leftover });
      } else {
        this.#write({
          type: 'install',
          voice: run.voice,
          state: InstallState.FAILED,
          reason: result.reason,
          message: result.message,
          recordError: result.recordError,
          leftover: result.leftover,
        });
      }
    } finally {
      // 答えを書けなくても、次の声を入れられるようにする
      this.#install = null;
    }
  }

  /** 入れたあとに焦点を置く、エンジンの声（target は hub/installer.js の target）。エンジンの声の一覧に見つからなければ null */
  #installedVoice(target) {
    const speaker = this.#engines.get(HUB_ENGINE.name).speakers.find((item) => item.uuid === target?.speakerUuid);
    if (speaker === undefined) return null;
    const style = speaker.styles.find((item) => item.name === target.styleName) ?? speaker.styles[0];
    return { engine: HUB_ENGINE.name, speakerUuid: speaker.uuid, speakerName: speaker.name, styleId: style.id };
  }

  /** 声を入れている途中なら、取り消させて（エンジンに渡している途中なら、入れ終えるまで）待つ（close の前） */
  async #endInstall() {
    const run = this.#install;
    if (run === null) return;
    run.abort.abort();
    await run.done;
  }

  /** 選んだ声を書く。書けなかったときは、error で答えて、画面を開いたままにする */
  async #save(voice) {
    if (this.#install !== null) {
      this.#error('save', 'Cannot pick while installing - a voice is being installed. Pick after it finishes or is cancelled.');
      return;
    }
    const found = this.#find(voice);
    if (found === null) {
      this.#error('save', NOT_LISTED_MESSAGE);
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
      this.#error('save', `Could not save - ${err.message}. Check that the data folder is writable.`);
      return;
    }
    // 選び直したので、声がなくなった知らせは、もう出さない
    clearLostVoice(this.#dataDir);
    // 書けたら、裏の用意はそれ以上始めない（書けなかったときは、画面を開いたままなので続ける）
    this.#prefetcher.close();
    this.#write({
      type: 'save',
      voice: record,
      notice: wasEnabled ? null : ENABLED_NOTICE,
      // 指示を読めないときは、渡さない（toggle.js と同じ）
      prompt: wasEnabled ? null : readSpeakPrompt() || null,
    });
    await this.#finishSave(found, record);
  }

  /** 声を決めたあとの片付け（ファイルの頭の「声を決めたあと」）。found は #find() が返した声、record は書いた中身。reject しない */
  async #finishSave(found, record) {
    const keep = chosenEngine(record);
    if (keep !== null) await engineVoice.create(keep, this.#env, record).preload();
    await this.#prefetcher.settled();
    const restartable = keep?.name === HUB_ENGINE.name && this.#keptByKeeper.has(HUB_ENGINE.name);
    const { kept, otherLoaded } = await removeOldVoices({
      engine: HUB_ENGINE,
      env: this.#env,
      dataDir: this.#dataDir,
      chosen: record,
      running: this.#engines.get(HUB_ENGINE.name).state === EngineState.READY,
      checkLoaded: restartable,
      confirmNewVoice: () => this.#canRead(found),
      waitForTurn: () => this.#waitForReadings(),
    });
    await this.#finish(keep?.name ?? null, '声を選ぶ画面で、ほかのエンジンの声を選んだ');
    const restarted =
      !restartable ||
      !otherLoaded ||
      (await restartEngine(HUB_ENGINE, this.#dataDir, this.#env, '声を選ぶ画面で声を決めたので、使わない声のモデルの分のメモリを空けるために立ち上げ直す'));
    if (kept !== null || !restarted) this.#write({ type: 'cleanup', kept, restartFailed: restarted ? null : HUB_ENGINE.displayName });
  }

  /** 決めた声（#find() が返した声）で読めるかを、鳴らさずに確かめる。エンジンの声は、そのスタイルだけで短い文を作る。OS の声は、試し聞きを WAV に書く */
  #canRead(found) {
    if (found.osVoice !== undefined) return this.#osPreview.canRender(found.osVoice.name, previewText(found.osVoice.spokenName));
    return engineVoice.createWithStyle(found.engine, this.#env, found.style.id).canSynthesize();
  }

  /**
   * 読み上げの順番待ちに並び、どのタブも読んでいなくなるのを待つ。順番が来たら、順番を返す関数を返す（返すまで、ほかのタブは読み始めない）。
   * READING_WAIT_MS のうちに来なければ、並ぶのをやめて null を返す。reject しない
   */
  async #waitForReadings() {
    const queue = new SpeechQueue(CLEANUP_SESSION, getWorkDir(this.#dataDir));
    const deadline = Date.now() + READING_WAIT_MS;
    try {
      if (!(await queue.acquire(() => Date.now() >= deadline))) return null;
    } catch {
      // 順番待ちのファイルを書けなかった
      return null;
    }
    // 持っている間、生存の合図を書き続ける（途切れると、ほかのタブに取られる）
    queue.startWatching(() => {});
    return () => queue.release();
  }

  /**
   * 見張り役とのつながりを全部切り、起動の取りやめが終わるのを待ってから、keepName のエンジンのほかを止める。
   * OS の声の試し聞きの WAV と、先に起動しておいた再生のプロセスも片付ける
   */
  async #finish(keepName, reason) {
    this.#abort.abort();
    this.#players.close();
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
      message: dataDir ? 'Unsupported OS - voices cannot be picked on this OS.' : 'No data folder - Claude Code did not pass the plugin data folder. Update Claude Code.',
    });
    return;
  }
  const picker = new VoicePicker({
    env,
    dataDir,
    session: process.argv[2] || NO_SESSION,
    write: writeLine,
    withHub: process.argv[3] === FULLVOICE,
  });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => {
      picker.stopPreview().finally(() => process.exit(0));
    });
  }
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const message = parseLine(line);
    if (message === null) {
      writeLine({ type: 'error', request: null, message: 'Unreadable request - not one line of JSON. Close and reopen.' });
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
