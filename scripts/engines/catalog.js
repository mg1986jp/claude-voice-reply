/**
 * 読み上げエンジンの表（/voice-reply:setup で入れるエンジン）
 *
 * エンジンごとの違いは、すべてこの表に書く。入れる処理（engines/installer.js）、一覧と説明（engines/setup-text.js）、
 * フック（setup.js）は、この表から引くだけで、エンジンの名前で分ける書き方をしない。エンジンを足すときは、この表に足す。
 *
 * 項目:
 *   name          コマンドで使う名前（/voice-reply:setup （name））。データフォルダの engines/ の下のフォルダの名前にも使う
 *   displayName   画面に出す名前
 *   version       入れる版。試した版に固定する（版で読み方や速さが変わりうるため。上げるときは、プラグインの版を上げて試してから）
 *   repository    配布物を置いている GitHub のリポジトリ（オーナー/名前）。リリースのタグは version と同じ
 *   assets        OS と CPU（`${process.platform}-${process.arch}`）ごとの配布物。ない組み合わせには入れられない
 *     root        展開したときの一番上のフォルダの名前。この中身がエンジンのフォルダになる
 *     files       落とすファイル（リリースの .7z.txt に並んだ順。分かれているときは、この順につないで 1 つのアーカイブにする）。
 *                 size はバイト数、sha256 は GitHub の API が返す digest（手元で計算した値とも照らした）
 *   executable    OS ごとの、エンジンのフォルダの中の実行ファイル
 *   args          起動の引数（--port は port と同じ値にする）
 *   port          待ち受けるポート
 *   uuid          /engine_manifest が返す uuid。ポートで応答したのがこのエンジンかを見分ける
 *   minOs         OS ごとの、動く OS の版の下限。release は os.release() の頭の数（Mac は Darwin の版。Darwin 22 が macOS 13、24 が macOS 15）
 *   longestPath   エンジンのフォルダの中の一番長いパスの文字数（エンジンのフォルダのあとの区切りから数える）。
 *                 パスの長さに上限がある OS（Windows）で、置き場所が長すぎないかを、落とす前に確かめる
 *   freeSpace     入れるのに要るディスクの空き（バイト）。落とす前に確かめる。測った値（入れている途中に要る空き）に余裕を持たせたもの
 *   sizes         説明に出す大きさ（2026-12-02〜03 に測った値。画面のほかの大きさ（installer.js の formatGb()）と同じく、10 の 9 乗バイトを 1 GB と数える）。download は配布物、extracted は展開後、firstRun は初めての起動でさらに落とす量（ないときは null）。
 *                 extracted は、OS ごとに測った値のうち一番大きいものに合わせる（.github/scripts/real-engine/check.js が、表の値を超えないかを確かめる）
 *   memory        説明に出す、動かしている間のメモリ（2026-12-02〜03 に測った値）
 *   dataDirs      OS ごとの、エンジンが自分のデータを置く場所（エンジンの既定のまま。このプラグインは場所を変えない）。説明と README に出すだけ
 *   logFiles      OS ごとの、エンジンが自分で書くログの場所。起動に失敗したときの文に、engine.log と並べて出す。
 *                 標準エラー出力にほとんど何も出さず、ログを自分で書くエンジンがあるため。ログを自分で書かないエンジンには、この項目を書かない
 *   firstRun      初めての起動で落とすもの（説明に出す）。ないときは null
 *   voices        声のこと（説明に出す）
 *   sends         外に送るもの。summary は一覧に出す 1 文、details は説明に出す文
 *   license       ライセンスとクレジットの決まり（説明に出す）
 *   afterInstall  エンジンが入っているとき、動いているときに伝えること（一覧と status に出す）
 *   idleMinutes   見張り役（engines/keeper.js）が、使われなくなってからエンジンを止めるまでの時間（分）の初期値。
 *                 環境変数 VOICE_REPLY_ENGINE_IDLE_MINUTES で、どのエンジンもまとめて変えられる。
 *                 起動し直すのに時間と手間がかかるエンジンほど長くする（止めたあとの最初の返事は、起動を待つことになるため）
 *   startWaitSeconds  読み上げ（speak.js）が、起動の途中のエンジンを待つ上限（秒）。超えたら、OS の声で読み、
 *                 エンジンの起動は止めずに続ける（次の返事から、エンジンの声で読む）。待つ間は、ほかのタブの読み上げを待たせない
 *                 （読み上げの順番待ちに並ぶ前に待つ）
 *   voice         エンジンの声で読み上げるときの違い（voices/engine-voice.js が引く）
 *     envPrefix       環境変数の名前の一部。VOICE_REPLY_（envPrefix）_URL で、URL を変えられる
 *                     （速さ VOICE_REPLY_ENGINE_SPEED と、文と文の間 VOICE_REPLY_PAUSE は、どのエンジンにも効く 1 つの設定。初期値もどのエンジンも同じ）
 *     defaultStyleId  初期の声のスタイル ID（まだ声を選んでいない人に使う。setup で入れたときに current-voice.json に書く）
 *     defaultVoice    初期の声の名前（話者／スタイル。説明に出す）
 *     measuredSpeeds  speedScale と、1 秒に読む文字数の対応（初期の声で、本物の返事の要約を文ごとに作り、WAV の長さから測った値）。
 *                     読み上げの時間の上限の見積もりに使う。速さの間は直線でつなぐ（voices/engine-voice.js の estimateCharsPerSecond()）。
 *                     文と文の間が 0.1 秒（どちらのエンジンも、audio_query の postPhonemeLength の初期値）のときに測る。
 *                     間を長くすると 1 文あたり（間 − 0.1）÷ speedScale 秒長くなる（初期の 0.4 で、速さ 1.4 なら約 0.21 秒、
 *                     一番遅い 0.5 なら 0.6 秒。間 1.5・速さ 0.5 でも 2.8 秒）。時間の上限は 1 文ごとに「見積もり × 2.5 ＋ 30 秒」で、
 *                     見積もりより 30 秒以上長いので、この値のまま見積もる
 *   hub           声のモデルを配っている所（AivisSpeech Engine の AivisHub）。/voice-reply:fullvoice が、まだ入っていない声を
 *                 声を選ぶ画面に並べるときに使う（scripts/hub/）。声のモデルを配っている所がないエンジンには、この項目を書かない
 *     apiUrl          API の場所（末尾の / を付けない）。一覧（/aivm-models/search）は認証が要らない
 *     pageSize        一覧を 1 回に取る件数（API の上限）
 *     pageUrl         モデルのページの URL の頭（末尾の / を付けない。後ろに「/（モデルの UUID）」を付ける）。全文のないライセンス
 *                     （ACML など）は、画面に、このページで読めると出す
 */
'use strict';

/** 配布物を落とす先（GitHub）。リリースの配布物は `${GITHUB_URL}/（repository）/releases/download/（version）/（ファイル名）` */
const GITHUB_URL = 'https://github.com';

const GB = 1000 ** 3;

const ENGINES = [
  {
    name: 'aivisspeech',
    displayName: 'AivisSpeech Engine',
    version: '1.3.1',
    repository: 'Aivis-Project/AivisSpeech-Engine',
    assets: {
      'darwin-arm64': {
        root: 'macOS-arm64',
        files: [
          {
            name: 'AivisSpeech-Engine-macOS-arm64-1.3.1.7z.001',
            size: 222268450,
            sha256: '467d0414defed2ddc3896f6ddb07f07420299a7e93edb2653ad20573cb36fb96',
          },
        ],
      },
      'darwin-x64': {
        root: 'macOS-x64',
        files: [
          {
            name: 'AivisSpeech-Engine-macOS-x64-1.3.1.7z.001',
            size: 223309292,
            sha256: 'f1de541bcd49759bcc8e56e37829af5465b33e835441e39f8043fe370b3c3c41',
          },
        ],
      },
      'win32-x64': {
        root: 'Windows-x64',
        files: [
          {
            name: 'AivisSpeech-Engine-Windows-x64-1.3.1.7z.001',
            size: 232904630,
            sha256: '76fe463bb68910090b9310a24248fa8e927fadc298f84e3d83b011cfdcf7cd80',
          },
        ],
      },
    },
    executable: { darwin: 'run', win32: 'run.exe' },
    args: ['--port', '10101', '--disable_sentry'],
    port: 10101,
    uuid: '1b4a5014-d9fd-11ee-b97d-83c170a68ed3',
    minOs: {
      darwin: { release: 22, name: 'macOS 13' },
      win32: { release: 10, name: 'Windows 10' },
    },
    longestPath: 118,
    freeSpace: 3 * GB,
    // extracted は、2026-12-06 に .github/scripts/real-engine/check.js で測った値（Windows が 0.90 GB、Mac が 0.88 GB）
    sizes: { download: '約 0.23 GB', extracted: '約 0.9 GB', firstRun: '約 1.3 GB' },
    memory: '約 1.3〜2.7 GB',
    dataDirs: {
      darwin: '~/Library/Application Support/AivisSpeech-Engine',
      win32: '%APPDATA%\\AivisSpeech-Engine',
    },
    // 2026-12-03 に、Mac（Intel）と Windows 11 で確かめた場所
    logFiles: {
      darwin: '~/Library/Application Support/AivisSpeech-Engine/Logs/AivisSpeech-Engine.log',
      win32: '%APPDATA%\\AivisSpeech-Engine\\Logs\\AivisSpeech-Engine.log',
    },
    firstRun: '初期の声（まお、コハク）を AivisHub から、文章の解析に使うモデルを Hugging Face から落とす。初めての起動は 1〜2 分ほどかかる',
    voices: '初めての起動で、初期の声（まお、コハク）が入る。あとから AivisHub の声を足せる',
    sends: {
      summary: '起動のたびに AivisHub へ起動の知らせを送る',
      details: [
        '起動のたびに、AivisHub へ起動の知らせを送る（止める方法はない）。中身は、インストールの番号、OS・CPU・GPU の名前、メモリの量（ユーザー名やパスは入らない）',
        '初期の声がなければ落とし、古ければ更新する',
        '初めての起動と、版を上げたあとの起動で、文章の解析に使うモデル（BERT など）を Hugging Face から落とす',
        'エラーの記録を外のサービス（Sentry）に送る機能は、起動の引数（--disable_sentry）で止める',
      ],
    },
    license: [
      '声のモデルごとにライセンスがある。初期の声（まお、コハク）は ACML 1.0（禁止事項に当たらなければ、個人・法人、営利・非営利を問わず使える）',
    ],
    afterInstall: [
      '選んだ声が AivisSpeech の声のとき（声を選んでいないときも）、エンジンが動いている間は、その声で読む',
    ],
    // 起動に約 10 秒（Windows では約 15 秒）かかり、起動のたびに AivisHub へ起動の知らせが行くので、作業の合間の休みでは止めない長さにする
    idleMinutes: 30,
    // 2026-12-03 に Windows 11 で、1 つだけの起動は 15.2 秒、前もって読み込むのに約 4.3 秒かかった。
    // VOICEVOX ENGINE が動いている間に起動すると、約 39 秒遅れた（2026-12-04 に Windows で 2 回中 2 回。原因は確かめていない）。
    // 2026-12-04 に Windows で、手で起動した VOICEVOX ENGINE が動いている間に起動したら、/version の応答まで 58.4 秒、
    // 前もって読み込むのを含めて用意ができるまで 62.4 秒かかり、60 秒を超えたので、75 秒にする。
    // 両方を起動するときは、AivisSpeech Engine を先に起動する（engines/keeper-client.js の startEngines()）
    startWaitSeconds: 75,
    voice: {
      envPrefix: 'AIVIS',
      defaultStyleId: 888753760,
      defaultVoice: 'まお／ノーマル',
      // まお／ノーマルで、本物の返事の要約 402 文字を測った値（文と文の間は 0.1 秒）
      measuredSpeeds: [
        [0.8, 5.0],
        [1.0, 6.09],
        [1.2, 7.08],
        [1.5, 8.5],
      ],
    },
    // 2026-12-11 に、条件なしの一覧を 1 回に 30 件で取れることを確かめた（78 件を 3 回）
    hub: {
      apiUrl: 'https://api.aivis-project.com/v1',
      pageSize: 30,
      pageUrl: 'https://hub.aivis-project.com/aivm-models',
    },
  },
  {
    name: 'voicevox',
    displayName: 'VOICEVOX ENGINE',
    version: '0.26.2',
    repository: 'VOICEVOX/voicevox_engine',
    assets: {
      'darwin-arm64': {
        root: 'macos-arm64',
        files: [
          {
            name: 'voicevox_engine-macos-arm64-0.26.2.7z.001',
            size: 1894043993,
            sha256: '60aa5610682960aa74e4f1abc17a1d014c67cd569f116a37e65e6ed0bf6eb1fd',
          },
        ],
      },
      'darwin-x64': {
        root: 'macos-x64',
        files: [
          {
            name: 'voicevox_engine-macos-x64-0.26.2.7z.001',
            size: 1899374094,
            sha256: '61fc1ce075f190605016c543c9ca3e1e1b4cd0481d6d2407d050f15bfc1fee9f',
          },
        ],
      },
      'win32-x64': {
        root: 'windows-cpu',
        files: [
          {
            name: 'voicevox_engine-windows-cpu-0.26.2.7z.001',
            size: 1894232642,
            sha256: '55824ce0267a121c5d8f47c7d5d82a08b5c072f8417fddd20dc4096ac47aeaaa',
          },
        ],
      },
    },
    executable: { darwin: 'run', win32: 'run.exe' },
    args: ['--port', '50021'],
    port: 50021,
    uuid: '074fc39e-678b-4c13-8916-ffca8d505d1d',
    minOs: {
      darwin: { release: 24, name: 'macOS 15' },
      win32: { release: 10, name: 'Windows 10' },
    },
    longestPath: 96,
    freeSpace: 5 * GB,
    sizes: { download: '約 1.9 GB', extracted: '約 2.3 GB', firstRun: null },
    memory: '約 1 GB 弱',
    dataDirs: {
      darwin: '~/Library/Application Support/voicevox-engine',
      win32: '%LOCALAPPDATA%\\voicevox-engine\\voicevox-engine',
    },
    firstRun: null,
    voices: '44 人・128 スタイルの声が初めから入っている（足したり消したりはできない）',
    sends: {
      summary: '外には何も送らない',
      details: ['外には何も送らない'],
    },
    license: [
      '声はキャラクターごとに利用規約がある。どの声も、VOICEVOX を使ったことと「VOICEVOX:（キャラクター名）」のクレジットが要る',
      '読み上げの入った録画などを公開するときは、使う人がクレジットを書く',
    ],
    afterInstall: [
      '選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む',
    ],
    // 起動と前もって読み込むことで約 2.5 秒（Mac で測った値）と短く、外にも何も送らないので、早めに止めてメモリを空ける
    idleMinutes: 10,
    // 2026-12-03 に、Mac では起動に約 1.3 秒と前もって読み込むのに約 1.2 秒、Windows 11 では AivisSpeech Engine と同時の起動に 6.2 秒と
    // 前もって読み込むのに約 2.1 秒かかった。その数倍を見込む
    startWaitSeconds: 30,
    voice: {
      envPrefix: 'VOICEVOX',
      defaultStyleId: 3,
      defaultVoice: 'ずんだもん／ノーマル',
      // ずんだもん／ノーマルで、本物の返事の要約（文に分けたあとの 495 文字、14 文）を測った値（2026-12-03、文と文の間は 0.1 秒）。
      // 速さに対してほぼ直線で伸びる（0.8 の値は、1.0 の値に速さを掛けた値と同じ）ので、測ったすべての速さを入れる
      measuredSpeeds: [
        [0.8, 4.73],
        [1.0, 5.91],
        [1.1, 6.5],
        [1.2, 7.1],
        [1.3, 7.69],
        [1.4, 8.27],
        [1.5, 8.89],
      ],
    },
  },
];

/**
 * 声を選んでいないとき（current-voice.json がないとき）に使うエンジン。
 * 0.2.0 から、AivisSpeech Engine が応答すれば AivisSpeech の声で読んでいるので、それに合わせる
 */
const DEFAULT_VOICE_ENGINE = 'aivisspeech';

/** 名前からエンジンを引く。ないときは null */
function findEngine(name) {
  return ENGINES.find((engine) => engine.name === name) ?? null;
}

module.exports = { ENGINES, GITHUB_URL, DEFAULT_VOICE_ENGINE, findEngine };
