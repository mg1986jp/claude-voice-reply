/**
 * /voice-reply:setup が出す文（scripts/engines/setup-text.js）のテスト: 一覧、説明、進み具合、入れ始めなどの文と、次に打つコマンド
 *   node --test test/*.test.js
 *
 * エンジンの様子（EngineView）は、テストの中で組み立てる（setup.js が集めた様子と、同じ形）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ENGINES } = require('../scripts/engines/catalog');
const { enginePaths } = require('../scripts/engines/engine-files');
const { assetFor } = require('../scripts/engines/installer');
const { PortState } = require('../scripts/engines/probe');
const text = require('../scripts/engines/setup-text');

const [AIVISSPEECH, VOICEVOX] = ENGINES;
const MAC = { platform: 'darwin', platformName: 'Mac', arch: 'x64', freeBytes: 7688.4e9, totalMemory: 64 * 1024 ** 3 };
const WINDOWS = { platform: 'win32', platformName: 'Windows', arch: 'x64', freeBytes: null, totalMemory: 15.6 * 1024 ** 3 };

/** setup で入れたエンジンを、見張り役が自動で起動し、止めることの行（minutes は止めるまでの時間） */
const autoStartNote = (minutes) => `  選んだ声のエンジンなら、読み上げに要るときに自動で起動し、使わなくなってから ${minutes} 分で止める`;
/** 入っていて、見張り役のいないエンジンが動いているときの行 */
const MANUAL_RUNNING = '  手で起動したもの（アプリなど）なので、自動では止めない';
const AIVIS_AFTER = '  選んだ声が AivisSpeech の声のとき（声を選んでいないときも）、エンジンが動いている間は、その声で読む（VOICE_REPLY_ENGINE が auto のとき）';
const AIVIS_DESCRIBE = '  詳しく見る：/voice-reply:setup aivisspeech';
const AIVIS_INSTALL = '  入れる：    /voice-reply:setup aivisspeech install';

/** エンジンの様子（fields で変える） */
function viewOf(engine, machine, fields = {}) {
  return {
    engine,
    paths: enginePaths('/data', engine, machine.platform),
    asset: assetFor(engine, machine.platform, machine.arch),
    installing: false,
    installed: false,
    state: null,
    port: PortState.NONE,
    keeper: null,
    autoStart: true,
    record: null,
    idleMinutes: engine.idleMinutes,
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
      '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。起動のたびに AivisHub へ起動の知らせを送る',
      AIVIS_DESCRIBE,
      AIVIS_INSTALL,
      'VOICEVOX ENGINE（0.26.2 を入れた・動いていない）',
      '  macOS 15 以降、ディスクの空き 5 GB 以上、メモリ 約 1 GB 弱。外には何も送らない',
      autoStartNote(10),
      '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む（VOICE_REPLY_ENGINE が auto のとき）',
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
  const requirement = '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。起動のたびに AivisHub へ起動の知らせを送る';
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
      ['AivisSpeech Engine（1.3.0 を入れた・動いている）', requirement, MANUAL_RUNNING, AIVIS_AFTER, AIVIS_DESCRIBE],
    ],
    [
      '入っていて、止まっている（手で起動するコマンドを出す）',
      installedNone,
      MAC,
      ['AivisSpeech Engine（1.3.0 を入れた・動いていない）', requirement, autoStartNote(30), AIVIS_AFTER, AIVIS_DESCRIBE, ...macStartLines(installedNone)],
    ],
    [
      '入っていて、止まっていて、今の設定では自動で起動しない（URL を変えているなど）',
      viewOf(AIVISSPEECH, MAC, { installed: true, autoStart: false }),
      MAC,
      [
        'AivisSpeech Engine（1.3.0 を入れた・動いていない）',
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
        'AivisSpeech Engine（1.3.0 を入れた・ポート 10101 をほかのものが使っている）',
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
  const requirement = '  macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB。起動のたびに AivisHub へ起動の知らせを送る';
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
    assert.deepEqual(listBlock(view), [`AivisSpeech Engine（1.3.0 を入れた・${note}）`, requirement, keeperLine(5), AIVIS_AFTER, AIVIS_DESCRIBE], state);
  }
});

test('進み具合は、見張り役が動いていなくて、前回の自動の起動がうまくいかなかったときだけ、そのときの時刻と理由を出す', () => {
  const state = {
    status: 'done',
    version: '1.3.0',
    port: 10101,
    startedAt: localIso(10, 4, 25),
    finishedAt: localIso(10, 5, 3),
    launched: true,
    installDir: '/data/engines/aivisspeech/1.3.0',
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

test('説明は、何を、どこに、どれだけ落とすか、外に送るもの、ライセンス、起動のしかたと、次に打つコマンドを出す', () => {
  const view = viewOf(AIVISSPEECH, MAC);
  assert.equal(
    text.describeText(view, MAC),
    [
      'AivisSpeech Engine 1.3.0（入っていない）',
      '  落とすもの：GitHub の Aivis-Project/AivisSpeech-Engine の 1.3.0 のリリースから、AivisSpeech-Engine-macOS-x64-1.3.0.7z.001（約 0.22 GB）。' +
        '落としたら、このプラグインに書いてある sha256 と照らす',
      `  置く場所：${view.paths.install}（展開後 約 0.88 GB）。展開が終わったら、落とした配布物は消す`,
      '  初めての起動：エンジンのデータがまだないときは、さらに 約 1.3 GB を落とす。初期の声（まお、コハク）を AivisHub から、文章の解析に使うモデルを Hugging Face から落とす。初めての起動は 1〜2 分ほどかかる',
      '  エンジンのデータ：~/Library/Application Support/AivisSpeech-Engine（エンジンが決める場所。このプラグインをアンインストールしても残る）',
      '  声：初めての起動で、初期の声（まお、コハク）が入る。あとから AivisHub の声を足せる',
      '  要るもの：macOS 13 以降、ディスクの空き 3 GB 以上、メモリ 約 1.3〜2.7 GB',
      '  外に送るもの：',
      ...AIVISSPEECH.sends.details.map((line) => `    - ${line}`),
      '  ライセンス：',
      ...AIVISSPEECH.license.map((line) => `    - ${line}`),
      '  起動：ポート 10101 で待ち受ける（引数 --port 10101 --disable_sentry）。入れたら起動して確かめ、確かめたら止める',
      '',
      '入れる：/voice-reply:setup aivisspeech install',
    ].join('\n'),
  );
});

test('説明は、配布物がなければ落とすものと置く場所を出さず、初めての起動で落とすものがなければその行を出さない', () => {
  const ia32 = { ...WINDOWS, arch: 'ia32' };
  const lines = text.describeText(viewOf(VOICEVOX, ia32), ia32).split('\n');
  assert.equal(lines[0], 'VOICEVOX ENGINE 0.26.2（この PC（Windows、ia32）向けの配布物がない）');
  assert.equal(lines[1], '  エンジンのデータ：%LOCALAPPDATA%\\voicevox-engine\\voicevox-engine（エンジンが決める場所。このプラグインをアンインストールしても残る）');
  assert.equal(lines.at(-1), '', '次に打つコマンドはない（「詳しく見る」は、説明の中では出さない）');
});

test('説明は、入っていて止まっているエンジンには、手で起動するコマンドを、行の頭の空白を 2 つ減らして出す', () => {
  const view = viewOf(AIVISSPEECH, MAC, { installed: true });
  assert.deepEqual(text.describeText(view, MAC).split('\n').slice(-5), [
    '',
    autoStartNote(30).trimStart(),
    AIVIS_AFTER.trimStart(),
    '手で起動する（ターミナルで打つ。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：',
    `  '${view.paths.executable}' --port 10101 --disable_sentry`,
  ]);
});

test('進み具合は、入れ終わったエンジンの結果（かかった時間、置き場所、確かめたこと、外に送るもの）と、次に打つコマンドを出す', () => {
  const view = viewOf(AIVISSPEECH, MAC, {
    installed: true,
    state: {
      status: 'done',
      version: '1.3.0',
      port: 10101,
      startedAt: localIso(10, 4, 25),
      finishedAt: localIso(10, 5, 3),
      launched: true,
      installDir: '/data/engines/aivisspeech/1.3.0',
      diskUsage: 877105636,
      voices: 2,
      sends: AIVISSPEECH.sends.summary,
    },
  });
  assert.equal(
    text.statusText([view], MAC),
    [
      'AivisSpeech Engine：1.3.0 を入れた',
      '  12月3日 10:05 に終わった（かかった時間 38 秒）',
      '  置き場所：/data/engines/aivisspeech/1.3.0（0.88 GB）。ほかに、エンジンのデータを ~/Library/Application Support/AivisSpeech-Engine に置く',
      '  ポート 10101 で起動して確かめ、確かめたら止めた。声は 2 人。いまは動いていない',
      '  外に送るもの：起動のたびに AivisHub へ起動の知らせを送る',
      autoStartNote(30),
      AIVIS_AFTER,
      ...macStartLines(view),
    ].join('\n'),
  );
});

test('入っているエンジンには、入れ終えたときに読み上げの声をどうしたかを、一覧と進み具合に出す。書かなかったときは、VOICE_REPLY_ENGINE で選べることも出す', () => {
  const after = '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む（VOICE_REPLY_ENGINE が auto のとき）';
  const choose = '  VOICEVOX ENGINE の声で読みたいときは、VOICE_REPLY_ENGINE で選べる（例：VOICE_REPLY_ENGINE=voicevox）';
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
      version: '0.26.2',
      port: 50021,
      startedAt: localIso(10, 4, 25),
      finishedAt: localIso(10, 6, 5),
      launched: true,
      installDir: '/data/engines/voicevox/0.26.2',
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
    version: '0.26.2',
    port: 50021,
    startedAt: localIso(9, 39, 0),
    finishedAt: localIso(9, 40, 53),
    launched: false,
    installDir: '/data/engines/voicevox/0.26.2',
    diskUsage: 2272988878,
    voices: 44,
    sends: '外には何も送らない',
  };
  const failed = (cleanupError) => ({ status: 'failed', version: '1.3.0', step: 'download', startedAt: localIso(9, 0, 0), finishedAt: localIso(9, 0, 5), error: '落とせなかった。', cleanupError });
  const aivis = (fields) => viewOf(AIVISSPEECH, MAC, fields);
  // [説明, 様子, 進み具合の行]
  const cases = [
    ['入れている途中', aivis({ installing: true, state: { step: 'extract' } }), ['AivisSpeech Engine：入れている途中・展開している', '  もう一度見る：/voice-reply:setup status']],
    ['setup ではまだ入れていない', aivis({}), ['AivisSpeech Engine：setup ではまだ入れていない（入っていない）', AIVIS_DESCRIBE, AIVIS_INSTALL]],
    [
      'すでに動いていたものを確かめた（1 分より長くかかった）',
      viewOf(VOICEVOX, MAC, { installed: true, port: PortState.RUNNING, state: done }),
      [
        'VOICEVOX ENGINE：0.26.2 を入れた',
        '  12月3日 9:40 に終わった（かかった時間 1 分 53 秒）',
        '  置き場所：/data/engines/voicevox/0.26.2（2.27 GB）。ほかに、エンジンのデータを ~/Library/Application Support/voicevox-engine に置く',
        '  ポート 50021 ですでに動いていたものを確かめた（止めていない）。声は 44 人。いまは動いている',
        '  外に送るもの：外には何も送らない',
        MANUAL_RUNNING,
        '  選んだ声が VOICEVOX の声のとき、エンジンが動いている間は、その声で読む（VOICE_REPLY_ENGINE が auto のとき）',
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
        `  途中のファイルを消せなかった（EBUSY: resource busy）。${aivis({}).paths.base} の中の、1.3.0 で始まるフォルダとファイルを消してから、もう一度入れる`,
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
        'VOICEVOX ENGINE 0.26.2 を入れ始めた。フックから切り離したプロセスで、落とす（約 1.9 GB）、照らす、展開する、起動して確かめる、止める、の順に進める。',
        '  進み具合：/voice-reply:setup status',
      ],
    ],
    [
      'もう入っている',
      text.installedText(installed, MAC),
      ['AivisSpeech Engine 1.3.0 は、もう入っている。何も落とさず、起動もしなかった。', autoStartNote(30), AIVIS_AFTER, ...macStartLines(installed)],
    ],
    ['入れている途中', text.alreadyInstallingText(AIVISSPEECH), ['AivisSpeech Engine は、いま入れている途中。', '  進み具合：/voice-reply:setup status']],
    ['もう動いている', text.foundRunningText(AIVISSPEECH), ['AivisSpeech Engine は、もうポート 10101 で動いている。それを使うので、何も入れなかった。', AIVIS_AFTER]],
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
