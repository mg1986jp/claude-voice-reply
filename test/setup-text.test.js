/**
 * /voice-reply:setup が出す文（scripts/engines/setup-text.js）のテスト: 一覧、説明、進み具合、入れ始めなどの文と、次に打つコマンド
 *   npm test
 *
 * エンジンの様子（EngineView）は、テストの中で組み立てる（setup.js が集めた様子と、同じ形）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { assetFor } = require('../scripts/engines/installer');
const { PortState } = require('../scripts/engines/probe');
const text = require('../scripts/engines/setup-text');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
// わざと作る古い版（表の版から作る。表の版を上げても、表の版より古い関係が保たれる）
const OLD = h.olderVersion(AIVISSPEECH.version);
// 古い版と表の版の間の版（前の版への入れ替えの記録に使う）
const BETWEEN = OLD.replace(/\.0$/, '.5');
// Intel の Mac が落とす配布物の名前（分かれているときは、説明の文と同じく「、」でつなぐ）
const MAC_X64_FILES = AIVISSPEECH.assets['darwin-x64'].files.map((file) => file.name).join('、');
const MAC = { platform: 'darwin', platformName: 'Mac', arch: 'x64', freeBytes: 7688.4e9, totalMemory: 64 * 1024 ** 3, home: '/Users/user', env: {} };
const WINDOWS = { platform: 'win32', platformName: 'Windows', arch: 'x64', freeBytes: null, totalMemory: 15.6 * 1024 ** 3, home: 'C:\\Users\\user', env: {} };

/** setup で入れたエンジンを、見張り役が自動で起動し、止めることの行（minutes は止めるまでの時間） */
const autoStartNote = (minutes) => `  選んだ声のエンジンなら、読み上げに要るときに自動で起動し、使わなくなってから ${minutes} 分で止める`;
/** 入っていて、見張り役のいないエンジンが動いているときの行 */
const MANUAL_RUNNING = '  手で起動したもの（アプリなど）なので、自動では止めない';
const AIVIS_AFTER = '  選んだ声が AivisSpeech の声のとき（声を選んでいないときも）、エンジンが動いている間は、その声で読む';
const AIVIS_DESCRIBE = '  詳しく見る：/voice-reply:setup aivisspeech';
const AIVIS_INSTALL = '  入れる：    /voice-reply:setup aivisspeech install';
/** フックの説明の「外に送るもの」の箇条書き（表の sends.items を 1 つずつ、下に続ける行と「。」でつないだもの） */
const AIVIS_SENDS = [
  'AivisSpeech Engine の動作の記録が、AivisHub へ送信されます（停止できません）。送信するとき：起動時、動作中の 1 時間ごと、停止時、' +
    '起動に失敗したとき。送信内容：インストール ID、OS・CPU・GPU の名称、メモリ容量、動作時間、音声を作成した回数（読み上げた文章は' +
    '送信されません）。起動に失敗したときは、エラーの詳細も送信されます（ファイルの場所が含まれることがあります）',
  '初期導入音声がない場合は AivisHub から DL し、古い場合は更新します',
  '初回起動時とアップデート後に、文章解析用のモデルを Hugging Face から DL します',
  'エラー情報は、外部のサービス（Sentry）に送信しません',
];

/**
 * エンジンの様子（fields で変える）。起動する版（current）は、fields で渡さなければ、表の版が入っている（installed）ときは表の版、
 * 入っていないときは null にする（setup.js の runnableEngine() と同じ）
 */
function viewOf(engine, machine, fields = {}) {
  const paths = enginePaths('/data', engine, machine.platform);
  const current = { true: { engine, paths }, false: null }[String(fields.installed === true)];
  return {
    engine,
    paths,
    asset: assetFor(engine, machine.platform, machine.arch),
    installing: false,
    installed: false,
    current,
    replacing: false,
    replace: null,
    replaceRetryAt: null,
    state: null,
    port: PortState.NONE,
    keeper: null,
    autoStart: true,
    customUrl: false,
    record: null,
    idleMinutes: engine.idleMinutes,
    startArgs: engine.args,
    ...fields,
  };
}

/** Mac で、setup で入れた AivisSpeech Engine を手で起動するコマンドの行 */
const macStartLines = (view) => [
  '  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
  `    '${view.paths.executable}' --port 10101 --disable_sentry`,
];

/** 一覧の、1 つのエンジンのところ（この PC の行と、空の行を除く） */
const listBlock = (view, machine = MAC) => text.listText([view], machine).split('\n').slice(2);

/** 手元の時刻で、2026年12月3日 h:m:s の ISO 8601 の文字列（formatTime は手元の時刻で書くため） */
const localIso = (h, m, s) => new Date(2026, 11, 3, h, m, s).toISOString();

test('一覧は、この PC のことと、エンジンごとの状態、要るもの、外に送るもの、次に打つコマンドを出す', () => {
  const voicevox = viewOf(VOICEVOX, MAC, { installed: true });
  assert.equal(
    text.listText([viewOf(AIVISSPEECH, MAC), voicevox], MAC),
    [
      'この PC：Mac（x64）、ディスクの空き 7688 GB、メモリ 64 GB',
      '',
      'AivisSpeech Engine（入っていない）',
      '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
      AIVIS_DESCRIBE,
      AIVIS_INSTALL,
      `VOICEVOX ENGINE（${VOICEVOX.version} を入れた・動いていない）`,
      '  macOS 15 以降、ディスクの空き 5 GB 以上、メモリ 約 1 GB。外には何も送らない',
      autoStartNote(10),
      '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む',
      '  詳しく見る：/voice-reply:setup voicevox',
      '  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
      `    '${voicevox.paths.executable}' --port 50021`,
    ].join('\n'),
  );
});

test('一覧の、この PC の行は、ディスクの空きが分からないときは「分からない」と出し、メモリは GB に丸める', () => {
  assert.equal(text.listText([], WINDOWS), 'この PC：Windows（x64）、ディスクの空き 分からない、メモリ 16 GB\n');
});

test('一覧は、エンジンの状態ごとに、状態のことばと、次に打つコマンド・伝えることを変える', () => {
  const requirement = '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）';
  const installedNone = viewOf(AIVISSPEECH, MAC, { installed: true });
  const installedOther = viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.OTHER });
  const ia32 = { ...MAC, arch: 'ia32' };
  // [説明, 様子, この PC のこと, 一覧の行]
  const cases = [
    ['配布物がない', viewOf(AIVISSPEECH, ia32), ia32, ['AivisSpeech Engine（この PC（Mac、ia32）向けの配布物がない）', requirement, AIVIS_DESCRIBE]],
    [
      '落としている途中',
      viewOf(AIVISSPEECH, MAC, { installing: true, state: { step: 'download', downloaded: 0.52e9, total: 1.894e9 } }),
      MAC,
      ['AivisSpeech Engine（入れている途中・落としている 0.52 GB / 1.89 GB（27%））', requirement, '  進み具合：/voice-reply:setup status'],
    ],
    [
      '落とし始める前（進み具合がまだない）',
      viewOf(AIVISSPEECH, MAC, { installing: true }),
      MAC,
      ['AivisSpeech Engine（入れている途中・落としている）', requirement, '  進み具合：/voice-reply:setup status'],
    ],
    [
      '展開している途中',
      viewOf(AIVISSPEECH, MAC, { installing: true, state: { step: 'extract' } }),
      MAC,
      ['AivisSpeech Engine（入れている途中・展開している）', requirement, '  進み具合：/voice-reply:setup status'],
    ],
    [
      '起動して確かめている途中',
      viewOf(AIVISSPEECH, MAC, { installing: true, state: { step: 'start' } }),
      MAC,
      ['AivisSpeech Engine（入れている途中・起動して、応答を待っている（初めての起動は数分かかることがある））', requirement, '  進み具合：/voice-reply:setup status'],
    ],
    [
      '入っていて、動いている',
      viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING }),
      MAC,
      [`AivisSpeech Engine（${AIVISSPEECH.version} を入れた・動いている）`, requirement, MANUAL_RUNNING, AIVIS_AFTER, AIVIS_DESCRIBE],
    ],
    [
      '入っていて、止まっている（手で起動するコマンドを出す）',
      installedNone,
      MAC,
      [`AivisSpeech Engine（${AIVISSPEECH.version} を入れた・動いていない）`, requirement, autoStartNote(30), AIVIS_AFTER, AIVIS_DESCRIBE, ...macStartLines(installedNone)],
    ],
    [
      '入っていて、止まっていて、今の設定では自動で起動しない（URL を変えているなど）',
      viewOf(AIVISSPEECH, MAC, { installed: true, autoStart: false }),
      MAC,
      [
        `AivisSpeech Engine（${AIVISSPEECH.version} を入れた・動いていない）`,
        requirement,
        '  今の設定では自動で起動しない（VOICE_REPLY_AIVIS_URL を初期値から変えているか、Mac で見張り役のソケットのパスが長すぎるため）。このエンジンを使うときは、手で起動する',
        AIVIS_AFTER,
        AIVIS_DESCRIBE,
        ...macStartLines(installedNone),
      ],
    ],
    [
      '入っていて、ポートをほかのものが使っている',
      installedOther,
      MAC,
      [
        `AivisSpeech Engine（${AIVISSPEECH.version} を入れた・ポート 10101 をほかのものが使っている）`,
        requirement,
        autoStartNote(30),
        AIVIS_AFTER,
        '  ポート 10101 を使っているものを止めてから、起動する',
        AIVIS_DESCRIBE,
        ...macStartLines(installedOther),
      ],
    ],
    [
      'このプラグインでは入れていないが、動いている（アプリなど）',
      viewOf(AIVISSPEECH, MAC, { port: PortState.RUNNING }),
      MAC,
      ['AivisSpeech Engine（このプラグインでは入れていない・動いている（アプリなど））', requirement, AIVIS_AFTER, AIVIS_DESCRIBE],
    ],
    [
      '入っていなくて、ポートをほかのものが使っている',
      viewOf(AIVISSPEECH, MAC, { port: PortState.OTHER }),
      MAC,
      [
        'AivisSpeech Engine（入っていない・ポート 10101 をほかのものが使っている）',
        requirement,
        '  ポート 10101 を使っているものを止めてから、入れる',
        AIVIS_DESCRIBE,
        AIVIS_INSTALL,
      ],
    ],
    [
      '入っていなくて、前回は入れられなかった',
      viewOf(AIVISSPEECH, MAC, { state: { status: 'failed' } }),
      MAC,
      ['AivisSpeech Engine（入っていない）', requirement, '  前回は入れられなかった（理由は /voice-reply:setup status で見られる）', AIVIS_DESCRIBE, AIVIS_INSTALL],
    ],
  ];
  for (const [label, view, machine, expected] of cases) assert.deepEqual(listBlock(view, machine), expected, label);
});

test('一覧は、見張り役が動かしているエンジンでは、見張り役の状態と、見張り役が使っている止めるまでの時間を出す（手で起動するコマンドは出さない）', () => {
  const requirement = '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）';
  const keeperLine = (minutes) => `  見張り役が自動で起動したもの。使わなくなってから ${minutes} 分で止める`;
  // [見張り役の状態, 状態のことば]
  const cases = [
    ['starting', '自動で起動している途中'],
    ['ready', '自動で起動して動いている'],
    ['stopping', '自動で起動したものを止めている途中'],
  ];
  for (const [state, note] of cases) {
    // 見張り役は、起動したときの環境変数で決めた 5 分を使っている（setup を打ったタブの値は 30 分）
    const view = viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING, keeper: { state, idleMinutes: 5 } });
    assert.deepEqual(listBlock(view), [`AivisSpeech Engine（${AIVISSPEECH.version} を入れた・${note}）`, requirement, keeperLine(5), AIVIS_AFTER, AIVIS_DESCRIBE], state);
  }
});

test('進み具合は、見張り役が動いていなくて、前回の自動の起動がうまくいかなかったときだけ、そのときの時刻と理由を出す', () => {
  const state = {
    status: 'done',
    version: AIVISSPEECH.version,
    port: 10101,
    startedAt: localIso(10, 4, 25),
    finishedAt: localIso(10, 5, 3),
    launched: true,
    installDir: `/data/engines/aivisspeech/${AIVISSPEECH.version}`,
    diskUsage: 877105636,
    voices: 2,
    sends: AIVISSPEECH.sends.summary,
  };
  const failed = { state: 'failed', endedAt: localIso(11, 20, 0), endReason: 'ポート 10101 をほかのものが使っていたので、起動しなかった' };
  const lastLine = '  前回の自動の起動（12月3日 11:20）：ポート 10101 をほかのものが使っていたので、起動しなかった';
  // [説明, 見張り役の状態, 見張り役の記録, 前回の自動の起動の行を出すか]
  const cases = [
    ['失敗して、見張り役がいない', null, failed, true],
    ['失敗したが、新しい見張り役が動いている', { state: 'starting', idleMinutes: 30 }, failed, false],
    ['止めるまでの時間で止まった', null, { ...failed, state: 'stopped', endReason: '30 分のあいだ使われなかった' }, false],
    ['記録がない', null, null, false],
  ];
  for (const [label, keeper, record, shown] of cases) {
    const lines = text.statusText([viewOf(AIVISSPEECH, MAC, { installed: true, state, keeper, record })], MAC).split('\n');
    assert.equal(lines.includes(lastLine), shown, label);
  }
});

test('Windows では、手で起動するコマンドを、PowerShell で打つ形で出す', () => {
  const view = viewOf(AIVISSPEECH, WINDOWS, { installed: true });
  assert.deepEqual(listBlock(view, WINDOWS).slice(-2), [
    '  手で起動する（PowerShell で打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
    `    & '${view.paths.executable}' --port 10101 --disable_sentry`,
  ]);
});

/** 説明の項目の名前の並び */
const labelsOf = (items) => items.map((item) => item.label);

test('説明は、入れるかを決めるのに要る順（要るもの、この PC、大きさ、外に送るもの、落とすもの、置く場所、初めての起動、エンジンのデータ、声、ライセンス、起動）に出し、空行のあとに次に打つコマンドを出す', () => {
  const view = viewOf(AIVISSPEECH, MAC);
  assert.equal(
    text.describeText(view, MAC),
    [
      `AivisSpeech Engine ${AIVISSPEECH.version}（入っていない）`,
      '  要るもの：macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB',
      '  この PC：Mac（x64）、ディスクの空き 7688 GB、メモリ 64 GB',
      `  大きさ：落とす ${AIVISSPEECH.sizes.download}（初めての起動で、さらに ${AIVISSPEECH.sizes.firstRun}）、展開後 ${AIVISSPEECH.sizes.extracted}`,
      '  外に送るもの：',
      ...AIVIS_SENDS.map((line) => `    - ${line}`),
      `  落とすもの：GitHub の Aivis-Project/AivisSpeech-Engine の ${AIVISSPEECH.version} のリリースから、${MAC_X64_FILES}。` +
        '落としたら、このプラグインに書いてある sha256 と照らす',
      `  置く場所：${view.paths.install}。展開が終わったら、落とした配布物は消す`,
      '  初めての起動：エンジンのデータがまだないときは、初期の声（まお、コハク）を AivisHub から、文章の解析に使うモデルを Hugging Face から落とす。初めての起動は 1〜2 分ほどかかる',
      '  エンジンのデータ：~/Library/Application Support/AivisSpeech-Engine（エンジンが決める場所。このプラグインをアンインストールしても残る）',
      '  声：初めての起動で、初期の声（まお、コハク）が入る。あとから AivisHub の声を足せる',
      '  ライセンス：',
      ...AIVISSPEECH.license.map((line) => `    - ${line}`),
      '  起動：ポート 10101 で待ち受ける（引数 --port 10101 --disable_sentry）。入れたら起動して確かめ、確かめたら止める',
      '',
      '入れる：/voice-reply:setup aivisspeech install',
    ].join('\n'),
  );
});

test('説明の項目（describeItems）は、文の説明と同じ中身を同じ順に、項目と値の組で返す。箇条書きは配列にし、手で起動するコマンドは command に分ける', () => {
  const view = viewOf(AIVISSPEECH, MAC, { installed: true });
  const items = text.describeItems(view, MAC);
  assert.deepEqual(labelsOf(items), ['要るもの', 'この PC', '大きさ', '外に送るもの', '落とすもの', '置く場所', '初めての起動', 'エンジンのデータ', '声', 'ライセンス', '起動', '手で起動する']);
  assert.deepEqual(items[0], { label: '要るもの', value: 'macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB' });
  assert.deepEqual(items[3], { label: '外に送るもの', value: AIVIS_SENDS });
  assert.deepEqual(items[9], { label: 'ライセンス', value: AIVISSPEECH.license });
  assert.deepEqual(items.at(-1), {
    label: '手で起動する',
    value: 'ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない',
    command: `'${view.paths.executable}' --port 10101 --disable_sentry`,
  });
  // 文の説明は、見出しの下に、この項目を同じ順に並べたもの（文の値は 1 行、箇条書きは「- 」の行、コマンドは次の行）
  const lines = text.describeText(view, MAC).split('\n');
  const itemLines = lines.slice(1, lines.indexOf(''));
  const heads = itemLines.filter((line) => /^ {2}\S/.test(line)).map((line) => line.trim().replace(/[（：].*$/, ''));
  assert.deepEqual(heads, labelsOf(items));
});

test('説明は、配布物がなければ大きさと落とすものと置く場所を出さず、初めての起動で落とすものがなければ、その項目と大きさの「初めての起動で」を出さない', () => {
  const ia32 = { ...WINDOWS, arch: 'ia32' };
  // [説明, エンジン, この PC, 項目の名前の並び]
  const cases = [
    ['配布物がなく、初めての起動で落とすものもない', VOICEVOX, ia32, ['要るもの', 'この PC', '外に送るもの', 'エンジンのデータ', '声', 'ライセンス', '起動']],
    ['配布物がなく、初めての起動で落とすものはある', AIVISSPEECH, ia32, ['要るもの', 'この PC', '外に送るもの', '初めての起動', 'エンジンのデータ', '声', 'ライセンス', '起動']],
    ['配布物があり、初めての起動で落とすものはない', VOICEVOX, MAC, ['要るもの', 'この PC', '大きさ', '外に送るもの', '落とすもの', '置く場所', 'エンジンのデータ', '声', 'ライセンス', '起動']],
  ];
  for (const [label, engine, machine, labels] of cases) assert.deepEqual(labelsOf(text.describeItems(viewOf(engine, machine), machine)), labels, label);
  assert.deepEqual(text.describeItems(viewOf(VOICEVOX, MAC), MAC)[2], { label: '大きさ', value: `落とす ${VOICEVOX.sizes.download}、展開後 ${VOICEVOX.sizes.extracted}` });
  const lines = text.describeText(viewOf(VOICEVOX, ia32), ia32).split('\n');
  assert.equal(lines[0], `VOICEVOX ENGINE ${VOICEVOX.version}（この PC（Windows、ia32）向けの配布物がない）`);
  assert.equal(lines[2], '  この PC：Windows（ia32）、ディスクの空き 分からない、メモリ 16 GB');
  assert.equal(lines.at(-1), '', '次に打つコマンドはない（「詳しく見る」は、説明の中では出さない）');
});

test('説明は、入っていて止まっているエンジンには、手で起動するコマンドを説明の項目の最後に出し、次に打つコマンドの所には出さない', () => {
  const view = viewOf(AIVISSPEECH, MAC, { installed: true });
  assert.deepEqual(text.describeText(view, MAC).split('\n').slice(-6), [
    '  起動：ポート 10101 で待ち受ける（引数 --port 10101 --disable_sentry）。入れたら起動して確かめ、確かめたら止める',
    '  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
    `    '${view.paths.executable}' --port 10101 --disable_sentry`,
    '',
    autoStartNote(30).trimStart(),
    AIVIS_AFTER.trimStart(),
  ]);
});

test('進み具合は、入れ終わったエンジンの結果（かかった時間、置き場所、確かめたこと、外に送るもの）と、次に打つコマンドを出す', () => {
  const view = viewOf(AIVISSPEECH, MAC, {
    installed: true,
    state: {
      status: 'done',
      version: AIVISSPEECH.version,
      port: 10101,
      startedAt: localIso(10, 4, 25),
      finishedAt: localIso(10, 5, 3),
      launched: true,
      installDir: `/data/engines/aivisspeech/${AIVISSPEECH.version}`,
      diskUsage: 877105636,
      voices: 2,
      sends: AIVISSPEECH.sends.summary,
    },
  });
  assert.equal(
    text.statusText([view], MAC),
    [
      `AivisSpeech Engine：${AIVISSPEECH.version} を入れた`,
      '  12月3日 10:05 に終わった（かかった時間 38 秒）',
      `  置き場所：/data/engines/aivisspeech/${AIVISSPEECH.version}（0.88 GB）。ほかに、エンジンのデータを ~/Library/Application Support/AivisSpeech-Engine に置く`,
      '  ポート 10101 で起動して確かめ、確かめたら止めた。声は 2 人。いまは動いていない',
      '  外に送るもの：動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
      autoStartNote(30),
      AIVIS_AFTER,
      ...macStartLines(view),
    ].join('\n'),
  );
});

test('入っているエンジンには、入れ終えたときに読み上げの声をどうしたかを、一覧と進み具合に出す。書かなかったときは、声を選ぶ画面（/voice-reply:voice）で選べることも出す', () => {
  const after = '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む';
  const choose = '  VOICEVOX ENGINE の声で読みたいときは、/voice-reply:voice で選べる';
  const describe = '  詳しく見る：/voice-reply:setup voicevox';
  // [説明, state.json の voice, 出す行]
  const cases = [
    ['書いた', { result: 'written' }, ['  入れたとき、まだ声を選んでいなかったので、読み上げの声をこのエンジンの初期の声にした']],
    [
      'AivisSpeech Engine が動いていたので、書かなかった',
      { result: 'default-engine-running' },
      ['  入れたとき、AivisSpeech Engine が動いていたので、読み上げの声は変えなかった（今までの声のまま）', choose],
    ],
    ['声がもう選んであったので、書かなかった', { result: 'already-chosen' }, ['  声はもう選んであったので、読み上げの声は変えなかった', choose]],
    [
      '書けなかった（理由を出す）',
      { result: 'failed', error: 'EACCES: permission denied' },
      ['  読み上げの声を書けなかった（EACCES: permission denied）。読み上げは今までの声のまま', choose],
    ],
    ['記録がない（この版より前に入れた）', undefined, []],
    ['知らない結果（オブジェクトが元から持つ名前の toString でも、案内を出さない）', { result: 'toString' }, []],
  ];
  for (const [label, voice, lines] of cases) {
    const state = {
      status: 'done',
      version: VOICEVOX.version,
      port: 50021,
      startedAt: localIso(10, 4, 25),
      finishedAt: localIso(10, 6, 5),
      launched: true,
      installDir: `/data/engines/voicevox/${VOICEVOX.version}`,
      diskUsage: 2.1e9,
      voices: 44,
      sends: VOICEVOX.sends.summary,
      voice,
    };
    const stopped = viewOf(VOICEVOX, MAC, { installed: true, state });
    const running = viewOf(VOICEVOX, MAC, { installed: true, state, port: PortState.RUNNING });
    const start = ['  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：', `    '${stopped.paths.executable}' --port 50021`];
    /** 表の afterInstall の行より後ろ */
    const afterLines = (output) => output.slice(output.indexOf(after) + 1);
    assert.deepEqual(afterLines(listBlock(stopped)), [...lines, describe, ...start], `${label}: 一覧・止まっている`);
    assert.deepEqual(afterLines(listBlock(running)), [...lines, describe], `${label}: 一覧・動いている`);
    assert.deepEqual(afterLines(text.statusText([stopped], MAC).split('\n')), [...lines, ...start], `${label}: 進み具合・止まっている`);
    assert.deepEqual(afterLines(text.statusText([running], MAC).split('\n')), lines, `${label}: 進み具合・動いている`);
  }
});

test('進み具合は、エンジンごとの様子を、空の行で分けて出す', () => {
  const done = {
    status: 'done',
    version: VOICEVOX.version,
    port: 50021,
    startedAt: localIso(9, 39, 0),
    finishedAt: localIso(9, 40, 53),
    launched: false,
    installDir: `/data/engines/voicevox/${VOICEVOX.version}`,
    diskUsage: 2272988878,
    voices: 44,
    sends: '外には何も送らない',
  };
  const failed = (cleanupError) => ({ status: 'failed', version: AIVISSPEECH.version, step: 'download', startedAt: localIso(9, 0, 0), finishedAt: localIso(9, 0, 5), error: '落とせなかった。', cleanupError });
  const aivis = (fields) => viewOf(AIVISSPEECH, MAC, fields);
  // [説明, 様子, 進み具合の行]
  const cases = [
    ['入れている途中', aivis({ installing: true, state: { step: 'extract' } }), ['AivisSpeech Engine：入れている途中・展開している', '  もう一度見る：/voice-reply:setup status']],
    ['setup ではまだ入れていない', aivis({}), ['AivisSpeech Engine：setup ではまだ入れていない（入っていない）', AIVIS_DESCRIBE, AIVIS_INSTALL]],
    [
      'すでに動いていたものを確かめた（1 分より長くかかった）',
      viewOf(VOICEVOX, MAC, { installed: true, port: PortState.RUNNING, state: done }),
      [
        `VOICEVOX ENGINE：${VOICEVOX.version} を入れた`,
        '  12月3日 9:40 に終わった（かかった時間 1 分 53 秒）',
        `  置き場所：/data/engines/voicevox/${VOICEVOX.version}（2.27 GB）。ほかに、エンジンのデータを ~/Library/Application Support/voicevox-engine に置く`,
        '  ポート 50021 ですでに動いていたものを確かめた（止めていない）。声は 44 人。いまは動いている',
        '  外に送るもの：外には何も送らない',
        MANUAL_RUNNING,
        '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む',
      ],
    ],
    [
      '入れられなかった',
      aivis({ state: failed(null) }),
      [
        'AivisSpeech Engine：入れられなかった（落とす段で失敗した）',
        '  12月3日 9:00 に終わった（かかった時間 5 秒）',
        '  理由：落とせなかった。',
        '  途中のファイルは消した。読み上げは今までどおり続く',
        '  もう一度入れる：/voice-reply:setup aivisspeech install',
      ],
    ],
    [
      '入れられず、途中のファイルも消せなかった',
      aivis({ state: failed('EBUSY: resource busy') }),
      [
        'AivisSpeech Engine：入れられなかった（落とす段で失敗した）',
        '  12月3日 9:00 に終わった（かかった時間 5 秒）',
        '  理由：落とせなかった。',
        `  途中のファイルを消せなかった（EBUSY: resource busy）。${aivis({}).paths.base} の中の、${AIVISSPEECH.version} で始まるフォルダとファイルを消してから、もう一度入れる`,
        '  もう一度入れる：/voice-reply:setup aivisspeech install',
      ],
    ],
    [
      '入れている途中で、入れる処理が終わった（PC の再起動など）',
      aivis({ state: { status: 'installing', step: 'start' } }),
      ['AivisSpeech Engine：入れている途中で止まった（起動する段。PC の再起動などで、入れる処理が終わった）', '  もう一度入れる：/voice-reply:setup aivisspeech install'],
    ],
  ];
  for (const [label, view, expected] of cases) assert.equal(text.statusText([view], MAC), expected.join('\n'), label);
  const both = text.statusText([cases[0][1], cases[1][1]], MAC);
  assert.equal(both, [...cases[0][2], '', ...cases[1][2]].join('\n'));
});

test('入れ始め、入っている、入れている途中、動いている、ポートがふさがっているときの文は、次に打つコマンドか、伝えることを出す', () => {
  const installed = viewOf(AIVISSPEECH, MAC, { installed: true });
  // [説明, 文, 期待する文]
  const cases = [
    [
      '入れ始めた',
      text.installStartedText(VOICEVOX),
      [
        `VOICEVOX ENGINE ${VOICEVOX.version} を入れ始めた。フックから切り離したプロセスで、落とす（${VOICEVOX.sizes.download}）、照らす、展開する、起動して確かめる、止める、の順に進める。`,
        '  進み具合：/voice-reply:setup status',
      ],
    ],
    [
      'もう入っている',
      text.installedText(installed, MAC),
      [`AivisSpeech Engine ${AIVISSPEECH.version} は、もう入っている。何も落とさず、起動もしなかった。`, autoStartNote(30), AIVIS_AFTER, ...macStartLines(installed)],
    ],
    ['入れている途中', text.alreadyInstallingText(AIVISSPEECH), ['AivisSpeech Engine は、いま入れている途中。', '  進み具合：/voice-reply:setup status']],
    ['もう動いている', text.foundRunningText(viewOf(AIVISSPEECH, MAC)), ['AivisSpeech Engine は、もうポート 10101 で動いている。それを使うので、何も入れなかった。', AIVIS_AFTER]],
    [
      'ポートがふさがっている',
      text.portBusyText(VOICEVOX),
      [
        'ポート 50021 で、VOICEVOX ENGINE ではないものが応答した。何も入れずに止めた。',
        '  ポート 50021 を使っているものを止めてから、もう一度入れる',
        '  入れる：/voice-reply:setup voicevox install',
      ],
    ],
    [
      '前提が足りない',
      text.problemsText(AIVISSPEECH, ['OS が古い。', '空きが足りない。']),
      [
        'AivisSpeech Engine を入れられない。何も落としていない。',
        '  - OS が古い。',
        '  - 空きが足りない。',
        '  直したら、もう一度入れる：/voice-reply:setup aivisspeech install',
      ],
    ],
    [
      '使えない引数',
      text.usageText('aivisspeech start', ENGINES),
      [
        '「aivisspeech start」は使えない。使える形は次のとおり。',
        '  一覧：      /voice-reply:setup',
        '  詳しく見る：/voice-reply:setup aivisspeech',
        '  詳しく見る：/voice-reply:setup voicevox',
        '  入れる：    /voice-reply:setup aivisspeech install',
        '  入れる：    /voice-reply:setup voicevox install',
        '  進み具合：  /voice-reply:setup status',
      ],
    ],
  ];
  for (const [label, actual, expected] of cases) assert.equal(actual, expected.join('\n'), label);
});

/** 入れ替え（engines/replacer.js）の文のテストで使う、古い版の AivisSpeech Engine */
const OLD_AIVIS = { ...AIVISSPEECH, version: OLD };
const OLD_PATHS = enginePaths('/data', OLD_AIVIS, 'darwin');
/** 古い版が入っている AivisSpeech Engine の様子（fields で変える） */
const outdatedView = (fields = {}) => viewOf(AIVISSPEECH, MAC, { current: { engine: OLD_AIVIS, paths: OLD_PATHS }, ...fields });
const REPLACE_LATER = `  このプラグインの版では ${AIVISSPEECH.version} を使う。読み上げで使うときに、裏で自動で入れ替える（入れ替えている間は ${OLD} で読む）`;
const REPLACE_NOW = '  今すぐ入れ替える：/voice-reply:setup aivisspeech install';
const REPLACING_NOTE = `  入れ替えている間も、${OLD} で読む（${AIVISSPEECH.version} を起動して確かめる間（数十秒から数分）だけは、エンジンの声を使えず、OS の声で読む）`;
const PROGRESS = '  進み具合：/voice-reply:setup status';
const WAITING_LABEL = '新しい版を落として展開した。古い版が止まるのを待っている（止まったら、起動して確かめる）';
/** 手で起動した古い版が動いているときの、入れ替えの行（利用者が起動したエンジンには触らない） */
const MANUAL_NO_REPLACE = [
  `  手で起動したエンジンが動いている間は、自動では入れ替えない（このプラグインの版では ${AIVISSPEECH.version} を使う）。止めてから、次のコマンドで入れ替えられる`,
  '  止めてから入れ替える：/voice-reply:setup aivisspeech install',
];
/** 一覧の、伝えること（表の afterInstall）と「詳しく見る」の間の行（声のことと、入れ替えのこと） */
function notesOf(view) {
  const lines = listBlock(view);
  return lines.slice(lines.indexOf(AIVIS_AFTER) + 1, lines.indexOf(AIVIS_DESCRIBE));
}

test('一覧は、古い版が入っているときは、入っている版と、読み上げで使うときに入れ替えること、今すぐ入れ替えるコマンドを出す。手で起動するコマンドは古い版のもの', () => {
  assert.deepEqual(listBlock(outdatedView()), [
    `AivisSpeech Engine（${OLD} を入れた・動いていない）`,
    '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
    autoStartNote(30),
    AIVIS_AFTER,
    REPLACE_LATER,
    REPLACE_NOW,
    AIVIS_DESCRIBE,
    '  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
    `    '${OLD_PATHS.executable}' --port 10101 --disable_sentry`,
  ]);
});

test('一覧は、古い版が入っているとき、入れ替えの様子（前提が足りない、失敗した、入れ替えている途中）ごとに、伝えることを変える', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 3, 9, 0, 0) });
  const problem = 'ディスクの空きが足りない（今の空きは 2 GB、要るのは 3 GB 以上）。空きを作ってから、もう一度入れる。';
  const blocked = { version: AIVISSPEECH.version, status: 'blocked', problems: [problem] };
  const failed = { version: AIVISSPEECH.version, status: 'failed', error: 'fake.7z.001 を落とせなかった（HTTP 503）。' };
  const future = new Date(2026, 11, 3, 10, 0, 0).getTime();
  const past = new Date(2026, 11, 3, 8, 0, 0).getTime();
  const blockedLine = (when) => `  このプラグインの版では ${AIVISSPEECH.version} を使うが、入れ替えられない。${OLD} で読み続け、${when}読み上げで使うときに、また確かめる`;
  const failedLine = (when) => `  ${AIVISSPEECH.version} に入れ替えられなかった。${OLD} で読み続け、${when}読み上げで使うときに、やり直す`;
  const reason = '    理由：fake.7z.001 を落とせなかった（HTTP 503）。';
  // [説明, 様子に足すもの, 伝えることの行]
  const cases = [
    ['前の版への入れ替えの記録は見ない', { replace: { ...failed, version: BETWEEN } }, [REPLACE_LATER, REPLACE_NOW]],
    ['入れ替えている途中の記録が残っている（処理は止まっている）', { replace: { version: AIVISSPEECH.version, status: 'installing' } }, [REPLACE_LATER, REPLACE_NOW]],
    ['前提が足りない', { replace: blocked, replaceRetryAt: past }, [blockedLine('次に'), `    - ${problem}`]],
    ['前提が足りない（確かめ直すまで間をあけている）', { replace: blocked, replaceRetryAt: future }, [blockedLine('12月3日 10:00 より後に'), `    - ${problem}`]],
    ['前提が足りない（理由が読めない）', { replace: { ...blocked, problems: 'x' } }, [blockedLine('次に')]],
    ['失敗した', { replace: failed }, [failedLine('次に'), reason, REPLACE_NOW]],
    ['失敗した（やり直すまで間をあけている）', { replace: failed, replaceRetryAt: future }, [failedLine('12月3日 10:00 より後に'), reason, REPLACE_NOW]],
    ['入れ替えている途中', { replacing: true, replace: { step: 'waiting' } }, [REPLACING_NOTE, PROGRESS]],
  ];
  for (const [label, fields, expected] of cases) assert.deepEqual(notesOf(outdatedView(fields)), expected, label);
});

test('一覧の状態のことばは、入れ替えている途中なら、入っている版と、入れ替える版と、進み具合を出す（表の版が入っていて、古い版のフォルダを消しているだけのときは出さない）', () => {
  const label = (view) => listBlock(view)[0];
  // [説明, 様子, 状態のことば]
  const cases = [
    ['落としている', outdatedView({ replacing: true, replace: { step: 'download', downloaded: 0.5e9, total: 1e9 } }), `AivisSpeech Engine（${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中・落としている 0.5 GB / 1 GB（50%））`],
    ['展開している', outdatedView({ replacing: true, replace: { step: 'extract' } }), `AivisSpeech Engine（${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中・展開している）`],
    ['古い版が止まるのを待っている', outdatedView({ replacing: true, replace: { step: 'waiting' } }), `AivisSpeech Engine（${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中・${WAITING_LABEL}）`],
    ['古い版のフォルダを消しているだけ', viewOf(AIVISSPEECH, MAC, { installed: true, replacing: true }), `AivisSpeech Engine（${AIVISSPEECH.version} を入れた・動いていない）`],
    ['何も入っていない', viewOf(AIVISSPEECH, MAC, { replacing: true }), listBlock(viewOf(AIVISSPEECH, MAC))[0]],
  ];
  for (const [name, view, expected] of cases) assert.equal(label(view), expected, name);
});

test('一覧は、入れ替えで新しい版を起動して確かめている間（入れている途中の印がある）も、古い版で読むことと、進み具合のコマンドを出す', () => {
  const view = outdatedView({ replacing: true, installing: true, replace: { step: 'start' } });
  assert.deepEqual(listBlock(view).slice(1), [
    '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
    REPLACING_NOTE,
    PROGRESS,
    AIVIS_DESCRIBE,
  ]);
});

test('install の「もう動いている」の文は、古い版が入っているときだけ、止めてからもう一度 install を打てば表の版に入れ替えることを出す', () => {
  const head = 'AivisSpeech Engine は、もうポート 10101 で動いている。それを使うので、何も入れなかった。';
  const stopThenReplace = `  止めてから、もう一度 install を打てば ${AIVISSPEECH.version} に入れ替える`;
  assert.equal(text.foundRunningText(outdatedView({ port: PortState.RUNNING })), [head, stopThenReplace, AIVIS_AFTER].join('\n'), '古い版が入っている');
  const notOutdated = text.foundRunningText(viewOf(AIVISSPEECH, MAC, { port: PortState.RUNNING })).split('\n');
  assert.deepEqual(notOutdated, [head, AIVIS_AFTER], '何も入っていない');
  assert.equal(notOutdated.some((line) => line.includes('止めてから')), false, '何も入っていないときは、入れ替えの行を出さない');
});

test('一覧は、古い版を見張り役が動かしているときは、読み上げで使うときに入れ替えることを出す', () => {
  const keeper = { state: 'ready', working: 0, idleMinutes: 30 };
  assert.deepEqual(notesOf(outdatedView({ port: PortState.RUNNING, keeper })), [REPLACE_LATER, REPLACE_NOW]);
});

test('一覧と status は、古い版が入っていても自動では入れ替えないとき（URL を変えている、ほかのものがポートを使っている、今の設定では自動で起動しない）は、自動で入れ替えるとは出さず、入れ替えない理由を出す（前提が足りない・失敗したの記録があっても、また確かめる・やり直すとは出さない）', () => {
  const failed = { version: AIVISSPEECH.version, status: 'failed', error: '落とせなかった。' };
  const keeper = { state: 'ready', working: 0, idleMinutes: 30 };
  const customUrl = [`  このプラグインの版では ${AIVISSPEECH.version} を使うが、VOICE_REPLY_AIVIS_URL を初期値から変えているので、入れ替えない（${OLD} のまま）`];
  const other = [`  ポート 10101 をほかのものが使っている間は、自動では入れ替えない（このプラグインの版では ${AIVISSPEECH.version} を使う）`];
  const noAutoStart = [`  今の設定では自動で起動しないので、自動では入れ替えない（このプラグインの版では ${AIVISSPEECH.version} を使う）`, REPLACE_NOW];
  // [説明, 様子に足すもの, 入れ替えの行]
  const cases = [
    ['URL を変えている', { customUrl: true, autoStart: false }, customUrl],
    ['URL を変えている（失敗した記録がある）', { customUrl: true, autoStart: false, replace: failed }, customUrl],
    ['URL を変えている（見張り役が動かしている）', { customUrl: true, autoStart: false, port: PortState.RUNNING, keeper }, customUrl],
    ['URL を変えている（手で起動したものが動いている）', { customUrl: true, autoStart: false, port: PortState.RUNNING }, customUrl],
    ['ほかのものがポートを使っている', { port: PortState.OTHER }, other],
    ['ほかのものがポートを使っている（失敗した記録がある）', { port: PortState.OTHER, replace: failed }, other],
    ['今の設定では自動で起動しない', { autoStart: false }, noAutoStart],
    ['今の設定では自動で起動しない（失敗した記録がある）', { autoStart: false, replace: failed }, noAutoStart],
  ];
  for (const [label, fields, expected] of cases) {
    const view = outdatedView(fields);
    const list = listBlock(view);
    const status = text.statusText([view], MAC).split('\n');
    assert.deepEqual(list.filter((line) => expected.includes(line)), expected, `${label}: 一覧`);
    assert.deepEqual(status.filter((line) => expected.includes(line)), expected, `${label}: status`);
    assert.equal([...list, ...status].some((line) => /自動で入れ替える|やり直す|また確かめる/.test(line)), false, `${label}: 自動で入れ替える・やり直す・また確かめるとは出さない`);
  }
});

test('一覧は、手で起動した古い版が動いているときは、自動では入れ替えないことと、止めてから入れ替えるコマンドを出す（前提が足りない・失敗したの記録があっても、また確かめる・やり直すとは出さない）', () => {
  const blocked = { version: AIVISSPEECH.version, status: 'blocked', problems: ['ディスクの空きが足りない。'] };
  const failed = { version: AIVISSPEECH.version, status: 'failed', error: '落とせなかった。' };
  // [説明, 様子に足すもの]
  const cases = [
    ['記録がない', {}],
    ['前提が足りない', { replace: blocked }],
    ['失敗した', { replace: failed }],
  ];
  for (const [label, fields] of cases) {
    const view = outdatedView({ port: PortState.RUNNING, ...fields });
    assert.deepEqual(notesOf(view), MANUAL_NO_REPLACE, label);
    assert.equal(listBlock(view).some((line) => line.includes('自動で入れ替える')), false, `${label}: 自動で入れ替えるとは出さない`);
  }
});

/** 表の版より新しい版と、比べられない版（古いプラグインのタブから見た、新しいプラグインのタブが入れ替えた版。issue #58） */
const NEWER = h.newerVersion(AIVISSPEECH.version);
const UNPARSABLE = h.unparsableVersion(AIVISSPEECH.version);
/** AivisSpeech Engine の version が入っているときの様子 */
const installedView = (version, fields = {}) => {
  const engine = { ...AIVISSPEECH, version };
  return viewOf(AIVISSPEECH, MAC, { current: { engine, paths: enginePaths('/data', engine, 'darwin') }, ...fields });
};
const NEWER_LINES = [
  `  入っている ${NEWER} は、このプラグインの版で使う ${AIVISSPEECH.version} より新しいので、自動では入れ替えない（${NEWER} で読む）。` +
    'プラグインを更新する前から開いているタブなら、Claude Code を起動し直すと、新しいプラグインで動く',
  `  ${AIVISSPEECH.version} に戻す（表の版に戻すときだけ）：/voice-reply:setup aivisspeech install`,
];
const UNPARSABLE_LINES = [
  `  入っている ${UNPARSABLE} と、このプラグインの版で使う ${AIVISSPEECH.version} の、どちらが新しいか比べられないので、自動では入れ替えない（${UNPARSABLE} で読む）`,
  `  ${AIVISSPEECH.version} に入れ直す：/voice-reply:setup aivisspeech install`,
];

test('一覧は、表の版より新しい版が入っているときは、入っている版と、自動では入れ替えないこと、起動し直せば新しいプラグインで動くこと、表の版に戻すコマンドを出す。手で起動するコマンドは入っている版のもの（issue #58）', () => {
  const paths = enginePaths('/data', { ...AIVISSPEECH, version: NEWER }, 'darwin');
  assert.deepEqual(listBlock(installedView(NEWER)), [
    `AivisSpeech Engine（${NEWER} を入れた・動いていない）`,
    '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。動いている間、AivisHub へ動作の記録を送る（起動時、1 時間ごと、停止時。止める方法はない）',
    autoStartNote(30),
    AIVIS_AFTER,
    ...NEWER_LINES,
    AIVIS_DESCRIBE,
    '  手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
    `    '${paths.executable}' --port 10101 --disable_sentry`,
  ]);
});

test('一覧と status は、表の版より新しい版か、比べられない版が入っているときは、入れ替えの記録があっても、見張り役が動かしていても、自動では入れ替えないことと、表の版に入れ直すコマンドを出す（自動で入れ替える・やり直す・また確かめる・今すぐ入れ替えるとは出さない。issue #58）', () => {
  const finishedAt = localIso(8, 0, 0);
  const failed = { version: AIVISSPEECH.version, status: 'failed', error: '落とせなかった。', failures: 2, finishedAt };
  const blocked = { version: AIVISSPEECH.version, status: 'blocked', problems: ['ディスクの空きが足りない'], finishedAt };
  const keeper = { state: 'ready', working: 0, idleMinutes: 30 };
  // [説明, 入っている版, 様子に足すもの, 入れ替えの行]
  const cases = [
    ['新しい版', NEWER, {}, NEWER_LINES],
    ['新しい版（表の版への入れ替えに失敗した記録がある）', NEWER, { replace: failed, replaceRetryAt: Date.parse(finishedAt) }, NEWER_LINES],
    ['新しい版（前提が足りなかった記録がある）', NEWER, { replace: blocked }, NEWER_LINES],
    ['新しい版（見張り役が動かしている）', NEWER, { port: PortState.RUNNING, keeper }, NEWER_LINES],
    ['比べられない版', UNPARSABLE, {}, UNPARSABLE_LINES],
    ['比べられない版（失敗した記録がある）', UNPARSABLE, { replace: failed }, UNPARSABLE_LINES],
    ['比べられない版（見張り役が動かしている）', UNPARSABLE, { port: PortState.RUNNING, keeper }, UNPARSABLE_LINES],
  ];
  for (const [label, version, fields, expected] of cases) {
    const view = installedView(version, fields);
    const list = listBlock(view);
    const status = text.statusText([view], MAC).split('\n');
    assert.deepEqual(notesOf(view), expected, `${label}: 一覧`);
    assert.deepEqual(status.filter((line) => expected.includes(line)), expected, `${label}: status`);
    assert.equal([...list, ...status].some((line) => /自動で入れ替える|やり直す|また確かめる|今すぐ入れ替える/.test(line)), false, `${label}: 自動で入れ替えるなどとは出さない`);
  }
});

test('一覧と status は、表の版より新しい版か、比べられない版が入っていても、自動では入れ替えない事情（URL を変えている、ほかのものがポートを使っている、手で起動したものが動いている、今の設定では自動で起動しない）があれば、事情を出し、入っている版で読むとは出さない（issue #58）', () => {
  // [説明, 様子に足すもの, 事情の行（入っている版と、install のコマンドの見出しを受け取る）]
  const install = (heading) => `  ${heading}：/voice-reply:setup aivisspeech install`;
  const reasons = [
    ['URL を変えている', { customUrl: true, autoStart: false }, (version) => [`  このプラグインの版では ${AIVISSPEECH.version} を使うが、VOICE_REPLY_AIVIS_URL を初期値から変えているので、入れ替えない（${version} のまま）`]],
    ['ほかのものがポートを使っている', { port: PortState.OTHER }, () => [`  ポート 10101 をほかのものが使っている間は、自動では入れ替えない（このプラグインの版では ${AIVISSPEECH.version} を使う）`]],
    ['手で起動したものが動いている', { port: PortState.RUNNING }, (version, headings) => [MANUAL_NO_REPLACE[0], install(headings.manual)]],
    ['今の設定では自動で起動しない', { autoStart: false }, (version, headings) => [`  今の設定では自動で起動しないので、自動では入れ替えない（このプラグインの版では ${AIVISSPEECH.version} を使う）`, install(headings.noAutoStart)]],
  ];
  // [説明, 入っている版, install のコマンドの見出し（手で起動したものが動いているとき、自動で起動しないとき）]
  // 表の版より古くない版では、事情がないときと同じく、表の版に戻す（入れ直す）ことが分かる見出しにする。古い版は今までどおり
  const back = `${AIVISSPEECH.version} に戻す（表の版に戻すときだけ）`;
  const again = `${AIVISSPEECH.version} に入れ直す`;
  const versions = [
    ['古い版', OLD, { manual: '止めてから入れ替える', noAutoStart: '今すぐ入れ替える' }],
    ['新しい版', NEWER, { manual: `止めてから ${back}`, noAutoStart: back }],
    ['比べられない版', UNPARSABLE, { manual: `止めてから ${again}`, noAutoStart: again }],
  ];
  for (const [versionLabel, version, headings] of versions) {
    for (const [reasonLabel, fields, reasonLines] of reasons) {
      const label = `${versionLabel}、${reasonLabel}`;
      const expected = reasonLines(version, headings);
      const view = installedView(version, fields);
      const list = listBlock(view);
      const status = text.statusText([view], MAC).split('\n');
      assert.deepEqual(list.filter((line) => expected.includes(line)), expected, `${label}: 一覧`);
      assert.deepEqual(status.filter((line) => expected.includes(line)), expected, `${label}: status`);
      const readsInstalled = (line) => line.includes(`${version} で読む`) || /より新しいので|比べられないので/.test(line);
      assert.deepEqual([...list, ...status].filter(readsInstalled), [], `${label}: 入っている版で読むとは出さない`);
      const isInstall = (line) => line.endsWith('/voice-reply:setup aivisspeech install');
      assert.deepEqual([...list, ...status].filter(isInstall), [...expected, ...expected].filter(isInstall), `${label}: install のコマンドは、一覧と status の事情の行のものだけ`);
    }
  }
});

test('install の「もう動いている」と「URL を変えている」の文は、表の版より古くない版が入っているときは、止めてから（URL を外してから）install を打つと、表の版に戻す（入れ直す）ことが分かるように出す（古い版のときの文は、上のテストで確かめる。issue #58）', () => {
  // [説明, 入っている版, すること, install のコマンドの見出し]
  const cases = [
    ['新しい版', NEWER, `${AIVISSPEECH.version} に戻す`, `${AIVISSPEECH.version} に戻す（表の版に戻すときだけ）`],
    ['比べられない版', UNPARSABLE, `${AIVISSPEECH.version} に入れ直す`, `${AIVISSPEECH.version} に入れ直す`],
  ];
  for (const [label, version, verb, heading] of cases) {
    assert.equal(
      text.foundRunningText(installedView(version, { port: PortState.RUNNING })),
      ['AivisSpeech Engine は、もうポート 10101 で動いている。それを使うので、何も入れなかった。', `  止めてから、もう一度 install を打てば ${heading}`, AIVIS_AFTER].join('\n'),
      `${label}: もう動いている`,
    );
    assert.equal(
      text.customUrlText(installedView(version, { customUrl: true })),
      [
        `AivisSpeech Engine は、VOICE_REPLY_AIVIS_URL を初期値から変えているので、${version} から ${AIVISSPEECH.version} に入れ替えなかった（URL を変えているエンジンには触らない）。何も落としていない。`,
        `  ${verb}ときは、VOICE_REPLY_AIVIS_URL を外してから、もう一度入れる`,
        `  ${heading}：/voice-reply:setup aivisspeech install`,
      ].join('\n'),
      `${label}: URL を変えている`,
    );
  }
});

test('一覧は、入れ替えたあと、いつ、どの版から入れ替えたかと、選んだ声を選び直したときはその声、古い版のフォルダを消せなかったときはその理由を出す', () => {
  const done = { version: AIVISSPEECH.version, status: 'done', from: OLD, oldInstallDir: OLD_PATHS.install, finishedAt: localIso(9, 5, 0), voice: { result: 'kept' }, oldRemoveError: null };
  const replaced = `  12月3日 9:05 に ${OLD} から ${AIVISSPEECH.version} に入れ替えた`;
  const changed = { result: 'changed', from: 'まお（あまあま）', to: 'まお（ノーマル）' };
  const view = (replace) => viewOf(AIVISSPEECH, MAC, { installed: true, replace });
  // [説明, 入れ替えの状態, 伝えることの行]
  const cases = [
    ['選んだ声がそのまま使える', done, [replaced]],
    ['選んだ声のスタイルがない', { ...done, voice: changed }, [replaced, `  選んだ声のまお（あまあま）は ${AIVISSPEECH.version} にないので、まお（ノーマル）で読む`]],
    ['選んだ声がこのエンジンの声でない', { ...done, voice: null }, [replaced]],
    [
      '古い版のフォルダを消せなかった',
      { ...done, oldRemoveError: 'EBUSY: resource busy or locked' },
      [replaced, `  ${OLD} のフォルダ（${OLD_PATHS.install}）を消せなかった（EBUSY: resource busy or locked）。次に読み上げで使うときに、消し直す`],
    ],
    ['入れ替えの記録がない', null, []],
    ['入れ替えに失敗した記録', { ...done, status: 'failed' }, []],
    ['前の版への入れ替えの記録', { ...done, version: OLD }, []],
    ['入れ替える前の版が読めない', { ...done, from: null }, []],
  ];
  for (const [label, replace, expected] of cases) assert.deepEqual(notesOf(view(replace)), expected, label);
});

test('進み具合は、入れ替えている途中なら、入っている版、入れ替える版、進み具合と、古い版で読むことを出す', () => {
  const view = outdatedView({ replacing: true, installing: true, replace: { step: 'start' } });
  assert.equal(
    text.statusText([view], MAC),
    [
      `AivisSpeech Engine：${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中・起動して、応答を待っている（初めての起動は数分かかることがある）`,
      REPLACING_NOTE,
      '  もう一度見る：/voice-reply:setup status',
    ].join('\n'),
  );
});

test('入れ替え始めたとき、すでに入れ替えている途中のときの文は、流れと、古い版で読むことと、進み具合のコマンドを出す', () => {
  assert.equal(
    text.replaceStartedText(outdatedView()),
    [
      `AivisSpeech Engine を ${OLD} から ${AIVISSPEECH.version} に入れ替え始めた。フックから切り離したプロセスで、落とす（${AIVISSPEECH.sizes.download}）、照らす、展開する、${OLD} が止まるのを待つ、起動して確かめる、止める、の順に進める。確かめ終わったら、${OLD} のフォルダを消す。`,
      REPLACING_NOTE,
      PROGRESS,
    ].join('\n'),
  );
  assert.equal(text.alreadyReplacingText(outdatedView({ replace: { step: 'waiting' } })), [`AivisSpeech Engine は、いま ${AIVISSPEECH.version} に入れ替えている途中（${WAITING_LABEL}）。`, PROGRESS].join('\n'));
  assert.equal(text.alreadyReplacingText(outdatedView()), [`AivisSpeech Engine は、いま ${AIVISSPEECH.version} に入れ替えている途中（落としている）。`, PROGRESS].join('\n'), '記録がまだない');
});

test('URL を変えているので古い版を入れ替えないときの文は、変えている環境変数と、入れ替えなかったことと、入れ替えるときにすることを出す', () => {
  assert.equal(
    text.customUrlText(outdatedView()),
    [
      `AivisSpeech Engine は、VOICE_REPLY_AIVIS_URL を初期値から変えているので、${OLD} から ${AIVISSPEECH.version} に入れ替えなかった（URL を変えているエンジンには触らない）。何も落としていない。`,
      '  入れ替えるときは、VOICE_REPLY_AIVIS_URL を外してから、もう一度入れる',
      '  入れる：/voice-reply:setup aivisspeech install',
    ].join('\n'),
  );
});

test('手で起動するコマンドは、一覧と説明の両方で、同じときだけ出す（配布物があり、setup で入れたものが入っていて、入れている途中でなく、見張り役がいなくて、ポートでエンジンが動いていないとき。ポートをほかのものが使っていても出す）', () => {
  const ia32 = { ...MAC, arch: 'ia32' };
  // [説明, 様子, この PC, 出すか]
  const cases = [
    ['入っていて、止まっている', viewOf(AIVISSPEECH, MAC, { installed: true }), MAC, true],
    ['入っていて、ポートをほかのものが使っている', viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.OTHER }), MAC, true],
    ['古い版が入っていて、入れ替えている途中（まだ古い版で読む）', outdatedView({ replacing: true }), MAC, true],
    ['入っていて、見張り役が動かしている', viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING, keeper: { state: 'ready', idleMinutes: 30 } }), MAC, false],
    ['入っていて、見張り役が起動している途中（ポートはまだ応えない）', viewOf(AIVISSPEECH, MAC, { installed: true, keeper: { state: 'starting', idleMinutes: 30 } }), MAC, false],
    ['入っていて、手で起動したものが動いている', viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING }), MAC, false],
    ['入れ替えで、新しい版を起動して確かめている（入れている途中の印がある）', outdatedView({ replacing: true, installing: true }), MAC, false],
    ['入っていない', viewOf(AIVISSPEECH, MAC), MAC, false],
    ['配布物がない（古い版だけが入っている）', viewOf(AIVISSPEECH, ia32, { current: { engine: OLD_AIVIS, paths: OLD_PATHS } }), ia32, false],
  ];
  for (const [label, view, machine, shows] of cases) {
    assert.equal(labelsOf(text.describeItems(view, machine)).at(-1) === '手で起動する', shows, `${label}: 説明`);
    assert.equal(listBlock(view, machine).some((line) => line.startsWith('  手で起動する（')), shows, `${label}: 一覧`);
  }
});

test('手で起動するコマンドは、様子の startArgs（URL を自分の PC の別のポートに変えているときは、そのポート）で、一覧・説明・進み具合に出す。説明の「起動」は表の引数のまま', () => {
  const view = viewOf(AIVISSPEECH, MAC, { installed: true, autoStart: false, customUrl: true, startArgs: ['--port', '10102', '--disable_sentry'] });
  const command = `'${view.paths.executable}' --port 10102 --disable_sentry`;
  assert.equal(listBlock(view).at(-1), `    ${command}`, '一覧');
  assert.equal(text.statusText([view], MAC).split('\n').at(-1), `    ${command}`, '進み具合');
  const items = text.describeItems(view, MAC);
  assert.equal(items.at(-1).command, command, '説明');
  assert.deepEqual(items.at(-2), { label: '起動', value: 'ポート 10101 で待ち受ける（引数 --port 10101 --disable_sentry）。入れたら起動して確かめ、確かめたら止める' }, '説明の「起動」');
});

test('engineStatus は、配布物、入れ替え、入れている途中、入っている版、ポートの様子から、エンジンの状態の種類を 1 つ返す（一覧の状態のことばと同じ分け方）', () => {
  const ia32 = { ...MAC, arch: 'ia32' };
  assert.deepEqual(text.EngineStatus, {
    NO_ASSET: 'noAsset',
    REPLACING: 'replacing',
    INSTALLING: 'installing',
    INSTALLED: 'installed',
    EXTERNAL: 'external',
    NOT_INSTALLED: 'notInstalled',
  });
  // [説明, 様子, 状態の種類, 入れ替えている途中か（isReplacingView）, 一覧の状態のことばの頭]
  const cases = [
    ['配布物がない（入れている途中でも）', viewOf(AIVISSPEECH, ia32, { installing: true }), 'noAsset', false, 'この PC（Mac、ia32）向けの配布物がない'],
    ['古い版から入れ替えている途中', outdatedView({ replacing: true }), 'replacing', true, `${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中`],
    [
      '古い版から入れ替えていて、新しい版を起動して確かめている（入れている途中の印もある）',
      outdatedView({ replacing: true, installing: true }),
      'replacing',
      true,
      `${OLD} を入れた・${AIVISSPEECH.version} に入れ替えている途中`,
    ],
    ['入れている途中', viewOf(AIVISSPEECH, MAC, { installing: true }), 'installing', false, '入れている途中'],
    ['表の版が入っている', viewOf(AIVISSPEECH, MAC, { installed: true }), 'installed', false, `${AIVISSPEECH.version} を入れた`],
    ['表の版が入っていて、古い版のフォルダを消している（入れ替えの印がある）', viewOf(AIVISSPEECH, MAC, { installed: true, replacing: true }), 'installed', false, `${AIVISSPEECH.version} を入れた`],
    ['古い版が入っている', outdatedView(), 'installed', false, `${OLD} を入れた`],
    ['このプラグインでは入れていないが、動いている', viewOf(AIVISSPEECH, MAC, { port: PortState.RUNNING }), 'external', false, 'このプラグインでは入れていない'],
    ['入っていない', viewOf(AIVISSPEECH, MAC), 'notInstalled', false, '入っていない'],
    ['入っていなくて、ポートをほかのものが使っている', viewOf(AIVISSPEECH, MAC, { port: PortState.OTHER }), 'notInstalled', false, '入っていない・ポート 10101'],
  ];
  for (const [label, view, status, replacing, labelHead] of cases) {
    assert.equal(text.engineStatus(view), status, label);
    assert.equal(text.isReplacingView(view), replacing, `${label}: isReplacingView`);
    assert.ok(text.describeText(view, ia32).split('\n')[0].includes(`（${labelHead}`), `${label}: ${text.describeText(view, ia32).split('\n')[0]}`);
  }
});

test('versionGap は、入っている版が表の版より古ければ older、新しければ newer、比べられなければ unknown を返す。入っていないときと、表の版が入っているときは null', () => {
  // [説明, 様子, 違い]
  const cases = [
    ['入っていない', viewOf(AIVISSPEECH, MAC), null],
    ['表の版が入っている', viewOf(AIVISSPEECH, MAC, { installed: true }), null],
    ['古い版', outdatedView(), 'older'],
    ['新しい版', installedView(NEWER), 'newer'],
    ['比べられない版', installedView(UNPARSABLE), 'unknown'],
  ];
  for (const [label, view, gap] of cases) assert.equal(text.versionGap(view), gap, label);
});

// ---- 窓の説明（仕様表） ----

/** 仕様表の値（文。薄い色にせず、ふつうに折り返す） */
const specValue = (text) => ({ text, dim: false, breakAfter: null });
/** 仕様表の、項目名と値の行 */
const specItem = (label, ...texts) => ({ kind: 'item', label, values: texts.map(specValue) });
/** 仕様表の、パスの値（区切りのすぐ後ろで折り返す） */
const pathValue = (text, separator) => ({ text, dim: false, breakAfter: separator });
/** データの場所の行（フルパスと、薄い色の注記） */
const dataItem = (path, separator) => ({
  kind: 'item',
  label: 'データ',
  values: [pathValue(path, separator), { text: 'プラグインをアンインストールしても、データは残ります', dim: true, breakAfter: null }],
});
/** 「・」の箇条書きと、その下に続ける行（bullet なら「- 」の箇条書き） */
const specBullet = (text, ...lines) => ({ kind: 'bullet', text, lines });
const plainLine = (text) => ({ text, bullet: false });
const subBullet = (text) => ({ text, bullet: true });
const headingsOf = (sections) => sections.map((section) => section.heading);
const sectionOf = (sections, heading) => sections.find((section) => section.heading === heading);
const MANUAL_HEADING = '手動で起動する場合（通常は不要です）';
/** 手動で起動する場合の見出し（Mac の AivisSpeech Engine） */
const macManualSection = (executable) => ({
  heading: MANUAL_HEADING,
  rows: [
    { kind: 'text', text: 'ターミナルで次のコマンドを実行してください。手動で起動した場合は自動で停止しないため、停止するには Ctrl+C を押します' },
    { kind: 'command', text: `'${executable}' --port 10101 --disable_sentry` },
  ],
});
/** 外部への送信の、起動のたびに送るものの下に続ける、いつ起動して止まるかの行（minutes は止めるまでの時間） */
const startStopLines = (minutes) => [
  plainLine('エンジンが停止しているときに、次の操作をすると起動します'),
  subBullet('読み上げがオンの状態で、Claude にメッセージを送信したとき'),
  subBullet('声を選ぶ画面を開いたとき'),
  subBullet('インストール時の動作確認'),
  plainLine(`エンジンは ${minutes} 分間使用されないと停止し、次に必要になったときに再び起動します`),
];

test('窓の説明（describeSections）は、仕様表の見出しを、入れるかを決めるのに要る順（動作環境、お使いの PC、ストレージの使用量、外部への送信、DL 元、インストール先、初回起動、音声、ライセンス、起動と停止、手動で起動する場合）に、です・ますの文で返す（Mac の AivisSpeech Engine、入っていて止まっている）', () => {
  // 大きさは、表の版を上げると変わるので、決めた値にする（合計は、インストール後と初回起動時の追加の和）
  const engine = { ...AIVISSPEECH, sizes: { download: '約 0.25 GB', extracted: '約 1 GB', firstRun: '約 1.3 GB' } };
  const view = viewOf(engine, MAC, { installed: true });
  assert.deepEqual(text.describeSections(view, MAC), [
    { heading: '動作環境', rows: [specItem('OS', 'macOS 13 以降'), specItem('ストレージの空き', '3 GB 以上'), specItem('メモリ', '8 GB 以上（16 GB 以上を推奨）')] },
    { heading: 'お使いの PC', rows: [specItem('OS', 'macOS（Intel）'), specItem('ストレージの空き', '7,688 GB'), specItem('メモリ', '64 GB')] },
    {
      heading: 'ストレージの使用量',
      rows: [
        specItem('DL するファイル', '約 0.25 GB（一時的に使い、インストール後に削除します）'),
        specItem('インストール後', '約 1 GB'),
        specItem('初回起動時の追加', '約 1.3 GB（音声と文章解析用モデル）'),
        specItem('合計', '約 2.3 GB'),
      ],
    },
    {
      heading: '外部への送信',
      rows: [
        specBullet(
          'AivisSpeech Engine の動作の記録が、AivisHub へ送信されます（停止できません）',
          plainLine('送信するとき：起動時、動作中の 1 時間ごと、停止時、起動に失敗したとき'),
          plainLine('送信内容：インストール ID、OS・CPU・GPU の名称、メモリ容量、動作時間、音声を作成した回数（読み上げた文章は送信されません）'),
          plainLine('起動に失敗したときは、エラーの詳細も送信されます（ファイルの場所が含まれることがあります）'),
          ...startStopLines(30),
        ),
        specBullet('初期導入音声がない場合は AivisHub から DL し、古い場合は更新します'),
        specBullet('初回起動時とアップデート後に、文章解析用のモデルを Hugging Face から DL します'),
        specBullet('エラー情報は、外部のサービス（Sentry）に送信しません'),
      ],
    },
    {
      heading: 'DL 元',
      rows: [
        specItem('提供元', 'GitHub（Aivis-Project/AivisSpeech-Engine）'),
        specItem('バージョン', AIVISSPEECH.version),
        specItem('ファイル', ...AIVISSPEECH.assets['darwin-x64'].files.map((file) => file.name)),
        specItem('検証', 'SHA-256 で、ファイルが改ざんされていないことを確認します'),
      ],
    },
    {
      heading: 'インストール先',
      rows: [
        { kind: 'item', label: 'エンジン', values: [pathValue(view.paths.install, '/')] },
        dataItem('/Users/user/Library/Application Support/AivisSpeech-Engine', '/'),
      ],
    },
    {
      heading: '初回起動（インストール直後の 1 回だけ）',
      rows: [specItem('所要時間', '1〜2 分'), specItem('内容', '初期導入音声（まお、コハク）と文章解析用モデルを DL します')],
    },
    {
      heading: '音声',
      rows: [specItem('既定の音声', 'まお（ノーマル）'), specItem('初期導入音声', 'まお、コハク'), specItem('追加', '/voice-reply:fullvoice から、AivisHub の音声を追加できます')],
    },
    {
      heading: 'ライセンス',
      rows: [
        specItem('初期導入音声', 'ACML 1.0（禁止事項に該当しない限り、個人・法人、商用・非商用を問わず利用できます）'),
        specItem('その他の音声', '音声ごとに異なります'),
      ],
    },
    {
      heading: '起動と停止',
      rows: [
        specItem('ポート', '10101'),
        specItem('自動起動', '読み上げが必要なときに、自動で起動します'),
        specItem('自動停止', '30 分間使用されないと、自動で停止します'),
        specItem('メモリ使用量', '約 1.3〜2.7 GB（起動している間だけ）'),
      ],
    },
    macManualSection(view.paths.executable),
  ]);
});

test('窓の説明は、外に何も送らず、初回起動で落とすものがないエンジン（VOICEVOX ENGINE）では、送らないことの 1 行だけを出し、初回起動の見出しと、ストレージの使用量の「初回起動時の追加」を出さない', () => {
  const sections = text.describeSections(viewOf(VOICEVOX, MAC), MAC);
  assert.deepEqual(headingsOf(sections), ['動作環境', 'お使いの PC', 'ストレージの使用量', '外部への送信', 'DL 元', 'インストール先', '音声', 'ライセンス', '起動と停止']);
  assert.deepEqual(sectionOf(sections, 'ストレージの使用量').rows.map((row) => row.label), ['DL するファイル', 'インストール後', '合計']);
  assert.deepEqual(sectionOf(sections, '外部への送信').rows, [specBullet('外部への送信はありません')]);
  assert.deepEqual(sectionOf(sections, '音声').rows, [specItem('既定の音声', 'ずんだもん（ノーマル）'), specItem('収録音声', '44 キャラクター・128 スタイル'), specItem('追加・削除', 'できません')]);
  assert.deepEqual(sectionOf(sections, 'ライセンス').rows, [
    specItem('利用規約', 'キャラクターごとの利用規約に従ってください'),
    specItem('クレジット', '「VOICEVOX:（キャラクター名）」の表記が必要です'),
    specItem('公開する場合', '読み上げ音声を含む動画などを公開する場合は、クレジットを表記してください'),
  ]);
  assert.deepEqual(sectionOf(sections, '起動と停止').rows.slice(2), [specItem('自動停止', '10 分間使用されないと、自動で停止します'), specItem('メモリ使用量', '約 1 GB（起動している間だけ）')]);
});

test('窓の説明の動作環境の OS は、この PC の OS の版の 1 行だけを出す（Windows は 64 ビットの配布物だけなので、そのことを添える）', () => {
  // [エンジン, PC, OS の行]
  const cases = [
    [AIVISSPEECH, MAC, 'macOS 13 以降'],
    [AIVISSPEECH, WINDOWS, 'Windows 10 以降（64 ビット）'],
    [VOICEVOX, MAC, 'macOS 15 以降'],
    [VOICEVOX, WINDOWS, 'Windows 10 以降（64 ビット）'],
  ];
  for (const [engine, machine, os] of cases) {
    const environment = sectionOf(text.describeSections(viewOf(engine, machine), machine), '動作環境');
    assert.deepEqual(environment.rows[0], specItem('OS', os), `${engine.name}・${machine.platformName}`);
  }
});

test('窓の説明のお使いの PC の OS は、OS の名前と CPU の名前（Apple シリコン、Intel、64 ビット）。名前のない CPU は、一覧の頭の行と同じく「（OS）（（CPU））」', () => {
  // [OS, CPU, PC の名前, OS の行]
  const cases = [
    ['darwin', 'arm64', 'Mac', 'macOS（Apple シリコン）'],
    ['darwin', 'x64', 'Mac', 'macOS（Intel）'],
    ['win32', 'x64', 'Windows', 'Windows（64 ビット）'],
    ['win32', 'arm64', 'Windows', 'Windows（arm64）'],
    ['darwin', 'ia32', 'Mac', 'Mac（ia32）'],
  ];
  for (const [platform, arch, platformName, os] of cases) {
    const machine = { ...MAC, platform, arch, platformName };
    const yours = sectionOf(text.describeSections(viewOf(AIVISSPEECH, machine), machine), 'お使いの PC');
    assert.deepEqual(yours.rows[0], specItem('OS', os), `${platform}-${arch}`);
  }
});

test('窓の説明のお使いの PC は、ストレージの空きとメモリの 4 桁以上の数を 3 桁ごとに区切り、空きが取れないときは「取得できませんでした」と出す', () => {
  // [空き（バイト）, メモリ（バイト）, 空きの行, メモリの行]。空きは 10 の 9 乗バイトを 1 GB（10 以上は整数、10 未満は小数 2 桁）、メモリは 1024 の 3 乗バイトを 1 GB に丸める
  const cases = [
    [7688.4e9, 64 * 1024 ** 3, '7,688 GB', '64 GB'],
    [12345.6e9, 1024 * 1024 ** 3, '12,346 GB', '1,024 GB'],
    [999.6e9, 15.6 * 1024 ** 3, '1,000 GB', '16 GB'],
    [12.5e9, 8 * 1024 ** 3, '13 GB', '8 GB'],
    [7.684e9, 8 * 1024 ** 3, '7.68 GB', '8 GB'],
    [null, 16 * 1024 ** 3, '取得できませんでした', '16 GB'],
  ];
  for (const [freeBytes, totalMemory, free, memory] of cases) {
    const machine = { ...MAC, freeBytes, totalMemory };
    const yours = sectionOf(text.describeSections(viewOf(AIVISSPEECH, machine), machine), 'お使いの PC');
    assert.deepEqual(yours.rows.slice(1), [specItem('ストレージの空き', free), specItem('メモリ', memory)], `${freeBytes}・${totalMemory}`);
  }
});

test('窓の説明のストレージの使用量の合計は、インストール後と初回起動時の追加の和（小数 2 桁まで。端の 0 は出さない）。初回起動で落とすものがなければ、インストール後の大きさ', () => {
  // [エンジン, インストール後, 初回起動時の追加, 合計]
  const cases = [
    [AIVISSPEECH, '約 0.9 GB', '約 1.3 GB', '約 2.2 GB'],
    [AIVISSPEECH, '約 1.95 GB', '約 0.1 GB', '約 2.05 GB'],
    [AIVISSPEECH, '約 2 GB', '約 1 GB', '約 3 GB'],
    [AIVISSPEECH, '約 0.1 GB', '約 0.2 GB', '約 0.3 GB'],
    [VOICEVOX, '約 2.3 GB', null, '約 2.3 GB'],
  ];
  for (const [base, extracted, firstRun, total] of cases) {
    const engine = { ...base, sizes: { ...base.sizes, extracted, firstRun } };
    const storage = sectionOf(text.describeSections(viewOf(engine, MAC), MAC), 'ストレージの使用量');
    assert.deepEqual(storage.rows.at(-1), specItem('合計', total), `${extracted} + ${firstRun}`);
  }
});

test('窓の説明のデータの場所は、表の場所を、この PC のホームからのフルパスにする（Mac は ~、Windows は %APPDATA% と %LOCALAPPDATA%）。パスは区切りのすぐ後ろで折り返せるようにし、エンジンを入れる場所も同じ', () => {
  // [エンジン, PC, データのフルパス, 区切り]
  const cases = [
    [AIVISSPEECH, MAC, '/Users/user/Library/Application Support/AivisSpeech-Engine', '/'],
    [AIVISSPEECH, WINDOWS, 'C:\\Users\\user\\AppData\\Roaming\\AivisSpeech-Engine', '\\'],
    [VOICEVOX, MAC, '/Users/user/Library/Application Support/voicevox-engine', '/'],
    [VOICEVOX, WINDOWS, 'C:\\Users\\user\\AppData\\Local\\voicevox-engine\\voicevox-engine', '\\'],
  ];
  for (const [engine, machine, dataPath, separator] of cases) {
    const view = viewOf(engine, machine);
    const installTo = sectionOf(text.describeSections(view, machine), 'インストール先');
    assert.deepEqual(
      installTo.rows,
      [{ kind: 'item', label: 'エンジン', values: [pathValue(view.paths.install, separator)] }, dataItem(dataPath, separator)],
      `${engine.name}・${machine.platformName}`,
    );
  }
});

test('窓の説明の Windows のデータの場所は、環境変数 APPDATA・LOCALAPPDATA があれば、その値を使う（ないときはホームの下）', () => {
  const env = { APPDATA: 'D:\\Profiles\\user\\Roaming', LOCALAPPDATA: 'D:\\Profiles\\user\\Local' };
  // [エンジン, 環境変数, データのフルパス]
  const cases = [
    [AIVISSPEECH, env, 'D:\\Profiles\\user\\Roaming\\AivisSpeech-Engine'],
    [VOICEVOX, env, 'D:\\Profiles\\user\\Local\\voicevox-engine\\voicevox-engine'],
    [AIVISSPEECH, { LOCALAPPDATA: env.LOCALAPPDATA }, 'C:\\Users\\user\\AppData\\Roaming\\AivisSpeech-Engine'],
    [VOICEVOX, { APPDATA: env.APPDATA }, 'C:\\Users\\user\\AppData\\Local\\voicevox-engine\\voicevox-engine'],
  ];
  for (const [engine, machineEnv, dataPath] of cases) {
    const machine = { ...WINDOWS, env: machineEnv };
    const installTo = sectionOf(text.describeSections(viewOf(engine, machine), machine), 'インストール先');
    assert.deepEqual(installTo.rows.at(-1), dataItem(dataPath, '\\'), `${engine.name}: ${JSON.stringify(machineEnv)}`);
  }
});

test('窓の説明は、この PC 向けの配布物がなければ、ストレージの使用量、DL 元、エンジンを入れる場所を出さない（データの場所は出す）', () => {
  const machine = { ...WINDOWS, arch: 'arm64' };
  const sections = text.describeSections(viewOf(AIVISSPEECH, machine), machine);
  assert.deepEqual(headingsOf(sections), ['動作環境', 'お使いの PC', '外部への送信', 'インストール先', '初回起動（インストール直後の 1 回だけ）', '音声', 'ライセンス', '起動と停止']);
  assert.deepEqual(sectionOf(sections, 'インストール先').rows, [dataItem('C:\\Users\\user\\AppData\\Roaming\\AivisSpeech-Engine', '\\')]);
});

test('窓の説明の手動で起動する場合は、setup で入れたエンジンが入っていて、入れている途中でないときだけ出す（動いているか、見張り役がいるかは問わない）。起動するのは入っている版', () => {
  const installed = viewOf(AIVISSPEECH, MAC, { installed: true });
  // [様子, 出す見出し]
  const cases = [
    ['入っていない', viewOf(AIVISSPEECH, MAC), []],
    ['初めて入れている途中', viewOf(AIVISSPEECH, MAC, { installing: true }), []],
    ['入れ替えで新しい版を確かめている途中', viewOf(AIVISSPEECH, MAC, { installed: true, installing: true }), []],
    ['入っていて止まっている', installed, [macManualSection(installed.paths.executable)]],
    ['見張り役が動かしている', viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING, keeper: { state: 'ready', idleMinutes: 5 } }), [macManualSection(installed.paths.executable)]],
    ['手で起動したものが動いている', viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING }), [macManualSection(installed.paths.executable)]],
    ['古い版が入っている', outdatedView(), [macManualSection(OLD_PATHS.executable)]],
  ];
  for (const [label, view, expected] of cases) {
    const sections = text.describeSections(view, MAC);
    assert.deepEqual(sections.filter((section) => section.heading === MANUAL_HEADING), expected, label);
  }
});

test('窓の説明の手動で起動する場合は、Windows では PowerShell で実行するコマンドを出す', () => {
  const view = viewOf(AIVISSPEECH, WINDOWS, { installed: true });
  assert.deepEqual(text.describeSections(view, WINDOWS).at(-1), {
    heading: MANUAL_HEADING,
    rows: [
      { kind: 'text', text: 'PowerShell で次のコマンドを実行してください。手動で起動した場合は自動で停止しないため、停止するには Ctrl+C を押します' },
      { kind: 'command', text: `& '${view.paths.executable}' --port 10101 --disable_sentry` },
    ],
  });
});

test('窓の説明の止めるまでの時間（外部への送信と、起動と停止）は、見張り役が動かしているときは、見張り役が使っている時間', () => {
  const view = viewOf(AIVISSPEECH, MAC, { installed: true, port: PortState.RUNNING, keeper: { state: 'ready', idleMinutes: 5 } });
  const sections = text.describeSections(view, MAC);
  assert.deepEqual(sectionOf(sections, '外部への送信').rows[0].lines.slice(3), startStopLines(5));
  assert.deepEqual(sectionOf(sections, '起動と停止').rows[2], specItem('自動停止', '5 分間使用されないと、自動で停止します'));
});
