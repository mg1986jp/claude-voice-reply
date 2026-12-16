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
 *   dataDirs      OS ごとの、エンジンが自分のデータを置く場所（エンジンの既定のまま。このプラグインは場所を変えない）。説明と README に出すだけ。
 *                 窓の説明では、この PC のホームからのフルパスにして出す（platforms.js の fullPath()）
 *   logFiles      OS ごとの、エンジンが自分で書くログの場所。起動に失敗したときの文に、engine.log と並べて出す。
 *                 標準エラー出力にほとんど何も出さず、ログを自分で書くエンジンがあるため。ログを自分で書かないエンジンには、この項目を書かない
 *   firstRun      初めての起動で落とすもの（説明に出す）。ないときは null
 *   voices        声のこと（説明に出す）
 *   sends         外に送るもの。summary は一覧（フックの文）に出す 1 文。items は説明に出す箇条書きの 1 つずつ（です・ます）で、
 *                 text はその文、notes はその下に続ける行。startStop が true なら、notes のあとに、エンジンがいつ起動して、いつ止まるか
 *                 （このプラグインの動き。setup-text.js）を続ける（起動のたびに送るものの、送る回数が分かるように）。
 *                 AivisSpeech Engine が AivisHub へ送るものは、1.3.1 のソース（voicevox_engine/utility/aivishub_client.py）で確かめた
 *   license       ライセンスとクレジットの決まり（説明に出す）
 *   spec          窓の説明（お客さんが読む製品の仕様表）にだけ出す文（です・ます）
 *     minMemory     動作環境のメモリ
 *     firstRun      初回起動の、所要時間（time）と内容（contents）と、ストレージの使用量の「初回起動時の追加」に添える中身（size）。
 *                   初めての起動で落とすものがないエンジンは null
 *     voices        音声の、既定の音声（voice.defaultVoice）のあとに並べる行（[項目名, 値]）
 *     license       ライセンスの行（[項目名, 値]）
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

/**
 * VOICEVOX ENGINE に初めから入っている声の数（キャラクターとスタイル）。表の voices の文（.github/scripts/real-engine/check.js が、
 * 本物の /speakers の数と比べる）と、窓の説明の「収録音声」の両方に使う
 */
const VOICEVOX_VOICES = { characters: 44, styles: 128 };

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
      summary: '動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
      items: [
        {
          text: 'AivisSpeech Engine の動作の記録が、AivisHub へ送信されます（停止できません）',
          notes: [
            '送信するとき：起動時、動作中の 1 時間ごと、停止時、起動に失敗したとき',
            '送信内容：インストール ID、OS・CPU・GPU の名称、メモリ容量、動作時間、音声を作成した回数（読み上げた文章は送信されません）',
            '起動に失敗したときは、エラーの詳細も送信されます（ファイルの場所が含まれることがあります）',
          ],
          startStop: true,
        },
        { text: '初期導入音声がない場合は AivisHub から DL し、古い場合は更新します', notes: [] },
        { text: '初回起動時とアップデート後に、文章解析用のモデルを Hugging Face から DL します', notes: [] },
        { text: 'エラー情報は、外部のサービス（Sentry）に送信しません', notes: [] },
      ],
    },
    license: [
      '声のモデルごとにライセンスがある。初期の声（まお、コハク）は ACML 1.0（禁止事項に当たらなければ、個人・法人、営利・非営利を問わず使える）',
    ],
    spec: {
      minMemory: '8 GB 以上（16 GB 以上を推奨）',
      firstRun: { size: '音声と文章解析用モデル', time: '1〜2 分', contents: '初期導入音声（まお、コハク）と文章解析用モデルを DL します' },
      voices: [
        ['初期導入音声', 'まお、コハク'],
        ['追加', '/voice-reply:fullvoice から、AivisHub の音声を追加できます'],
      ],
      license: [
        ['初期導入音声', 'ACML 1.0（禁止事項に該当しない限り、個人・法人、商用・非商用を問わず利用できます）'],
        ['その他の音声', '音声ごとに異なります'],
      ],
    },
    afterInstall: [
      '選んだ声が AivisSpeech の声のとき（声を選んでいないときも）、エンジンが動いている間は、その声で読む',
    ],
    // 起動に約 10 秒（Windows では約 15 秒）かかり、起動と停止のたびに AivisHub へ動作の記録が行くので、作業の合間の休みでは止めない長さにする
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
    memory: '約 1 GB',
    dataDirs: {
      darwin: '~/Library/Application Support/voicevox-engine',
      win32: '%LOCALAPPDATA%\\voicevox-engine\\voicevox-engine',
    },
    firstRun: null,
    voices: `${VOICEVOX_VOICES.characters} 人・${VOICEVOX_VOICES.styles} スタイルの声が初めから入っている（足したり消したりはできない）`,
    sends: {
      summary: '外には何も送らない',
      items: [{ text: '外部への送信はありません', notes: [] }],
    },
    license: [
      '声はキャラクターごとに利用規約がある。どの声も、VOICEVOX を使ったことと「VOICEVOX:（キャラクター名）」のクレジットが要る',
      '読み上げの入った録画などを公開するときは、使う人がクレジットを書く',
    ],
    spec: {
      minMemory: '8 GB 以上（16 GB 以上を推奨）',
      firstRun: null,
      voices: [
        ['収録音声', `${VOICEVOX_VOICES.characters} キャラクター・${VOICEVOX_VOICES.styles} スタイル`],
        ['追加・削除', 'できません'],
      ],
      license: [
        ['利用規約', 'キャラクターごとの利用規約に従ってください'],
        ['クレジット', '「VOICEVOX:（キャラクター名）」の表記が必要です'],
        ['公開する場合', '読み上げ音声を含む動画などを公開する場合は、クレジットを表記してください'],
      ],
    },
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
