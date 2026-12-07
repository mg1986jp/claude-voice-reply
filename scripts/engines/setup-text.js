/**
 * /voice-reply:setup が出す文（一覧、説明、入れ始め、進み具合）
 *
 * どの文にも、次に打つコマンドを、そのまま写して打てる形で出す（issue #38 の「コマンドの形」）:
 *   入っていないエンジン        「詳しく見る：/voice-reply:setup （エンジン名）」と「入れる：/voice-reply:setup （エンジン名） install」
 *   入れている途中のエンジン    「進み具合：/voice-reply:setup status」
 *   入っていて動いているエンジン  伝えること（表の afterInstall。声を選ぶコマンドは #29 ができてから足す）と、見張り役（engines/keeper.js）が
 *                                  動かしているか（自動で起動したもので、使わなくなってから何分で止めるか）、手で起動したもの（アプリなど）か
 *                                  （見張り役が動かしていれば、状態のことばも「自動で起動して動いている」にする）
 *   入っていて止まっているエンジン 選んだ声のエンジンなら、読み上げに要るときに見張り役が自動で起動すること。
 *                                  あわせて、ターミナル（Windows は PowerShell）で打つ、エンジンを手で起動するコマンド
 *                                  （手で起動したエンジンは、見張り役は止めない）
 * 入っているエンジンには、入れ終えたときに読み上げの声をどうしたか（state.json の voice。engines/initial-voice.js）も出す。
 * 声を書かなかったときは、そのエンジンの声で読みたいときの環境変数（VOICE_REPLY_ENGINE）を出す。
 * 入れ替え（プラグインの更新で表の版が上がったとき。engines/replacer.js）の様子も出す（replaceLines()）:
 *   自動では入れ替えない事情がある
 *                               入れ替えないことと、その理由（入れ替えられるときは、そのコマンドも。表の版より古くない版が入っていれば、
 *                               コマンドの見出しは、事情がないときと同じく、表の版に戻す（入れ直す）ことが分かる形。reinstallAction()）。事情は、URL を変えている、
 *                               手で起動したエンジンかほかのものがポートで動いている、今の設定では自動で起動しない。入っている版が
 *                               表の版より古くても、新しくても、比べられなくても、事情を出す（issue #58。事情があると、見張り役は入っている版を
 *                               起動しないので、入っている版で読むとは出さない）
 *   表の版より新しい版か、比べられない版が入っている（事情がないとき）
 *                               自動では入れ替えないこと（issue #58）。新しい版なら、多くは、新しいプラグインのセッションが入れ替えたあとに、
 *                               更新する前から開いているタブで setup を打ったときなので、起動し直せば新しいプラグインで動くことも出す。
 *                               表の版に入れ直すコマンドも出す（表を古い版に戻したときに使う）
 *   古い版が入っている（事情がないとき）
 *                               読み上げで使うときに、裏で入れ替えること（今すぐ入れ替えるコマンドも）
 *   入れ替えている途中          入れ替えている間も古い版で読むことと、進み具合のコマンド
 *   前提が足りない（blocked）   理由と、古い版で読み続けること
 *   失敗した                    理由と、古い版で読み続けること、いつやり直すか
 *   入れ替えた                  いつ、どの版から入れ替えたか。選んだ声が新しい版になく、ほかの声で読むときはその声。
 *                               古い版のフォルダを消せなかったときは、その理由
 *
 * エンジンの様子（EngineView）は setup.js が集める:
 *   engine      表のエンジン
 *   paths       engine-files.js の enginePaths()
 *   asset       この PC 向けの配布物（installer.js の assetFor()）。ないときは null
 *   installing  入れている途中か（入れ替えが、新しい版を起動して確かめている間も）
 *   installed   表の版が入っているか
 *   current     起動する版と置き場所（engine-files.js の runnableEngine()。入れ替え終わるまでは古い版。古いプラグインのタブでは、
 *               新しいプラグインのタブが入れ替えた、表の版より新しい版のこともある）。何も入っていなければ null
 *   replacing   入れ替えている途中か
 *   replace     入れ替えの状態（replace.json）。ないときは null
 *   replaceRetryAt  入れ替えに失敗したあと、次にやり直せる時刻（ミリ秒。replacer.js の retryAt()）。失敗していなければ null
 *   state       setup の状態（state.json）。ないときは null
 *   port        エンジンのポートで動いているもの（probe.js の PortState）
 *   keeper      見張り役の状態（keeper-client.js の keeperStatus()）。見張り役がいないときは null
 *   autoStart   自動で起動できるか（keeper-client.js の canAutoStart()。setup を打ったタブの環境変数で決まる）
 *   customUrl   エンジンの URL（VOICE_REPLY_（接頭辞）_URL）を初期値から変えているか（engine-voice.js の usesCustomUrl()。setup を打ったタブの環境変数で決まる）
 *   record      見張り役の記録（keeper-record.js の readRecord()）。ないときは null
 *   idleMinutes 使われなくなってから止めるまでの時間（分。keeper.js の keeperMinutes()。setup を打ったタブの環境変数で決まる）。
 *               見張り役が動いているときは、見張り役の状態の idleMinutes を先に使う
 *
 * エンジンごとの違いは表から引き、エンジンの名前で分ける書き方をしない。
 */
'use strict';

const { DEFAULT_VOICE_ENGINE, findEngine } = require('./catalog');
const { PortState } = require('./probe');
const { formatGb } = require('./installer');
const { platformOf } = require('./platforms');
const { isNewerVersion } = require('./versions');

const COMMAND = '/voice-reply:setup';
const STATUS_COMMAND = `${COMMAND} status`;

function describeCommand(engine) {
  return `${COMMAND} ${engine.name}`;
}

function installCommand(engine) {
  return `${COMMAND} ${engine.name} install`;
}

/**
 * 使われなくなってから止めるまでの時間（分）。見張り役が動いていれば、見張り役が使っている値（起動したときの環境変数で決まる）。
 * 動いていなければ、setup を打ったタブの環境変数で決まる値（view.idleMinutes）
 */
function idleMinutes(view) {
  return view.keeper?.idleMinutes ?? view.idleMinutes;
}

/** setup で入れたエンジンを、見張り役が自動で起動し、止めることの知らせ（入っていて、見張り役が動かしていないとき） */
function autoStartNote(view) {
  if (!view.autoStart) {
    // 入っていて、入れている途中でないので、残る理由は URL かソケットのパス（README の「自動で起動しないとき」）
    return (
      `今の設定では自動で起動しない（VOICE_REPLY_${view.engine.voice.envPrefix}_URL を初期値から変えているか、` +
      'Mac で見張り役のソケットのパスが長すぎるため）。このエンジンを使うときは、手で起動する'
    );
  }
  return `選んだ声のエンジンなら、読み上げに要るときに自動で起動し、使わなくなってから ${idleMinutes(view)} 分で止める`;
}

/** 見張り役の状態（KeeperState）ごとの、エンジンの様子のことば */
const KEEPER_NOTES = {
  starting: '自動で起動している途中',
  ready: '自動で起動して動いている',
  stopping: '自動で起動したものを止めている途中',
};

/** 入れている途中の段の名前 */
const STEP_NAMES = { download: '落とす', extract: '展開する', waiting: '古い版が止まるのを待つ', start: '起動する' };

/**
 * 「名前：コマンド」の行を、コマンドの頭がそろうように並べる（名前は全角の文字だけなので、1 文字を 2 桁と数えて空白で埋める）
 * @param {[string, string][]} pairs  [名前, コマンド] の並び
 * @param {string} indent             行の頭の空白
 */
function commandLines(pairs, indent = '  ') {
  const width = Math.max(...pairs.map(([label]) => [...label].length));
  return pairs.map(([label, command]) => `${indent}${label}：${' '.repeat((width - [...label].length) * 2)}${command}`);
}

/** 要るもの（OS の版、ディスクの空き、メモリ） */
function requirementText(engine, platform) {
  return `${engine.minOs[platform].name} 以降、ディスクの空き ${formatGb(engine.freeSpace)} 以上、メモリ ${engine.memory}`;
}

/** 落としている途中の量（例：0.52 GB / 1.9 GB（27%）） */
function downloadProgress(state) {
  const downloaded = Number(state?.downloaded) || 0;
  const total = Number(state?.total) || 0;
  if (total === 0) return '';
  return ` ${formatGb(downloaded)} / ${formatGb(total)}（${Math.floor((downloaded / total) * 100)}%）`;
}

/** 入れている途中の様子（例：落としている 0.52 GB / 1.9 GB（27%）） */
function installingLabel(state) {
  switch (state?.step) {
    case 'extract':
      return '展開している';
    case 'start':
      return '起動して、応答を待っている（初めての起動は数分かかることがある）';
    default:
      return `落としている${downloadProgress(state)}`;
  }
}

/** 入れ替えている途中の様子（古い版が止まるのを待っているときと、ほかは入れている途中と同じ） */
function replacingLabel(state) {
  if (state?.step === 'waiting') return '新しい版を落として展開した。古い版が止まるのを待っている（止まったら、起動して確かめる）';
  return installingLabel(state);
}

/** 入れ替えている途中か（表の版を確かめ終えて、起動する版が表の版になったあとは、入れ替えている途中とは出さない） */
function isReplacingView(view) {
  return view.replacing && view.current !== null && view.current.engine.version !== view.engine.version;
}

/** 入れ替えている間に、どの声で読むかの行 */
function replacingNote(view) {
  return (
    `  入れ替えている間も、${view.current.engine.version} で読む` +
    `（${view.engine.version} を起動して確かめる間（数十秒から数分）だけは、エンジンの声を使えず、OS の声で読む）`
  );
}

/** エンジンの URL を変える環境変数の名前 */
function urlEnvName(engine) {
  return `VOICE_REPLY_${engine.voice.envPrefix}_URL`;
}

/** エンジンのポートの様子のことば */
function portNote(view) {
  return {
    [PortState.RUNNING]: '動いている',
    [PortState.NONE]: '動いていない',
    [PortState.OTHER]: `ポート ${view.engine.port} をほかのものが使っている`,
  }[view.port];
}

/** 入っているエンジンの様子のことば（見張り役が動かしていれば、そのことば。いなければ、ポートの様子） */
function runningNote(view) {
  return KEEPER_NOTES[view.keeper?.state] ?? portNote(view);
}

/** 一覧と説明の見出しの、状態のことば */
function stateLabel(view, platformName, arch) {
  if (view.asset === null) return `この PC（${platformName}、${arch}）向けの配布物がない`;
  if (isReplacingView(view)) {
    return `${view.current.engine.version} を入れた・${view.engine.version} に入れ替えている途中・${replacingLabel(view.replace)}`;
  }
  if (view.installing) return `入れている途中・${installingLabel(view.state)}`;
  if (view.current !== null) return `${view.current.engine.version} を入れた・${runningNote(view)}`;
  if (view.port === PortState.RUNNING) return 'このプラグインでは入れていない・動いている（アプリなど）';
  if (view.port === PortState.OTHER) return `入っていない・${portNote(view)}`;
  return '入っていない';
}

/** setup で入れたエンジンを、手で起動するコマンドの行（コマンドは、写しやすいように 1 行に分けて出す。起動する版（view.current）のもの） */
function startCommandLines(view, machine) {
  const platform = platformOf(machine.platform);
  return [
    `  手で起動する（${platform.startWhere}。閉じるか Ctrl+C で止まる。手で起動したものは、自動では止めない）：`,
    `    ${platform.startCommand(view.current.paths.executable, view.engine.args)}`,
  ];
}

/** 行の頭に 2 桁の空白を足す */
function indented(lines) {
  return lines.map((line) => `  ${line}`);
}

/** そのエンジンの声で読ませる環境変数の行 */
const chooseByEnvLine = (engine) =>
  `  ${engine.displayName} の声で読みたいときは、VOICE_REPLY_ENGINE で選べる（例：VOICE_REPLY_ENGINE=${engine.name}）`;

/** 入れ終えたときに読み上げの声をどうしたか（state.json の voice.result）ごとの行 */
const VOICE_NOTES = {
  written: () => ['  入れたとき、まだ声を選んでいなかったので、読み上げの声をこのエンジンの初期の声にした'],
  'default-engine-running': (engine) => [
    `  入れたとき、${findEngine(DEFAULT_VOICE_ENGINE).displayName} が動いていたので、読み上げの声は変えなかった（今までの声のまま）`,
    chooseByEnvLine(engine),
  ],
  'already-chosen': (engine) => ['  声はもう選んであったので、読み上げの声は変えなかった', chooseByEnvLine(engine)],
  failed: (engine, voice) => [
    `  読み上げの声を書けなかった（${voice.error}）。読み上げは今までの声のまま`,
    chooseByEnvLine(engine),
  ],
};
/** 入れ終えたときに読み上げの声をどうしたかの行。記録がないとき（この版より前に入れたときなど）は空 */
function voiceNoteLines(view) {
  const voice = view.state?.voice;
  const note = Object.hasOwn(VOICE_NOTES, voice?.result) ? VOICE_NOTES[voice.result] : () => [];
  return note(view.engine, voice);
}

/** 入れ替えに失敗したあとか、前提が足りなかったあとに、いつやり直すかの文（verb は「やり直す」か「また確かめる」） */
function retryText(view, verb) {
  const at = view.replaceRetryAt;
  if (at === null || at <= Date.now()) return `次に読み上げで使うときに、${verb}`;
  return `${formatTime(at)} より後に読み上げで使うときに、${verb}`;
}

/** 入れ替え終えたことの行（いつ、どの版から入れ替えたか、選んだ声をどう読むか、古い版のフォルダを消せたか） */
function replacedLines(view) {
  const { engine, replace } = view;
  if (replace?.status !== 'done' || replace.version !== engine.version || typeof replace.from !== 'string') return [];
  const voice = replace.voice?.result === 'changed' ? [`  選んだ声の${replace.voice.from}は ${engine.version} にないので、${replace.voice.to}で読む`] : [];
  const removeError =
    typeof replace.oldRemoveError === 'string'
      ? [`  ${replace.from} のフォルダ（${replace.oldInstallDir}）を消せなかった（${replace.oldRemoveError}）。次に読み上げで使うときに、消し直す`]
      : [];
  return [`  ${formatTime(replace.finishedAt)} に ${replace.from} から ${engine.version} に入れ替えた`, ...voice, ...removeError];
}

/** 入っている版（view.current）が、表の版より古いか。古ければ、install で表の版に入れ替える（古くなければ、reinstallAction()） */
const isOlderInstalled = (view) => isNewerVersion(view.engine.version, view.current.engine.version);

/**
 * 表の版より古くない版（新しい版か、比べられない版）が入っているときに、install ですること（issue #58）。
 * 新しい版なら表の版に「戻す」、比べられない版なら「入れ直す」。一覧・status・説明の、install のコマンドの見出しと、install に答える文で使い、
 * 表の版に戻す操作を、入れ替え（表の版のほうが新しいとき）と同じ言葉で出さない。
 *   verb   すること（例：1.3.1 に戻す）
 *   label  コマンドの見出し。戻すときは、表を古い版に戻したときだけ使うものだと分かるようにする
 */
function reinstallAction(view) {
  const { engine } = view;
  if (isNewerVersion(view.current.engine.version, engine.version)) {
    return { verb: `${engine.version} に戻す`, label: `${engine.version} に戻す（表の版に戻すときだけ）` };
  }
  return { verb: `${engine.version} に入れ直す`, label: `${engine.version} に入れ直す` };
}

/**
 * 表の版より新しい版か、比べられない版が入っているときの行（自動では入れ替えない。replacer.js の replaceNeeded() と issue #58）。
 * 自動では入れ替えない事情（URL を変えているなど）があるときは使わない（replaceLines() が事情を出す）
 */
function notReplacedLines(view) {
  const { engine } = view;
  const installed = view.current.engine.version;
  const reason = isNewerVersion(installed, engine.version)
    ? `  入っている ${installed} は、このプラグインの版で使う ${engine.version} より新しいので、自動では入れ替えない（${installed} で読む）。` +
      'プラグインを更新する前から開いているタブなら、Claude Code を起動し直すと、新しいプラグインで動く'
    : `  入っている ${installed} と、このプラグインの版で使う ${engine.version} の、どちらが新しいか比べられないので、自動では入れ替えない（${installed} で読む）`;
  return [reason, ...commandLines([[reinstallAction(view).label, installCommand(engine)]])];
}

/**
 * 入れ替えの行（ファイルの頭の説明を参照）。入っていないエンジンと、入れ替えのことがないエンジンは空
 * @param {object} view  エンジンの様子
 */
function replaceLines(view) {
  const { engine, current } = view;
  if (isReplacingView(view)) return [replacingNote(view), ...commandLines([['進み具合', STATUS_COMMAND]])];
  if (current === null) return [];
  if (current.engine.version === engine.version) return replacedLines(view);
  const installed = current.engine.version;
  const older = isOlderInstalled(view);
  // 自動では入れ替えない事情（URL を変えている、手で起動したエンジンかほかのものがポートで動いている、今の設定では自動で起動しない）が
  // あれば、入っている版が表の版より古くても、新しくても、比べられなくても、その事情を出す（issue #58。事情があると、見張り役は入っている版を
  // 起動しないので、入っている版で読むとは出さない）
  // URL を変えているエンジンには触らない（install でも入れ替えない）
  if (view.customUrl) {
    return [`  このプラグインの版では ${engine.version} を使うが、${urlEnvName(engine)} を初期値から変えているので、入れ替えない（${installed} のまま）`];
  }
  // 利用者が起動したエンジンには触らない（見張り役を起動しないので、入れ替えも始まらない。install も、止めるまでは入れ替えない）。
  // コマンドの見出しは、表の版より古くない版が入っていれば、事情がないときと同じく、表の版に戻す（入れ直す）ことが分かる形にする（issue #58）
  if (view.keeper === null && view.port === PortState.RUNNING) {
    const label = older ? '止めてから入れ替える' : `止めてから ${reinstallAction(view).label}`;
    return [
      `  手で起動したエンジンが動いている間は、自動では入れ替えない（このプラグインの版では ${engine.version} を使う）。止めてから、次のコマンドで入れ替えられる`,
      ...commandLines([[label, installCommand(engine)]]),
    ];
  }
  // ほかのものがポートを使っている間と、今の設定で自動では起動しないとき（ソケットのパスが長すぎる）は、見張り役を起動しないので、入れ替えも始まらない
  if (view.port === PortState.OTHER) {
    return [`  ポート ${engine.port} をほかのものが使っている間は、自動では入れ替えない（このプラグインの版では ${engine.version} を使う）`];
  }
  const now = [['今すぐ入れ替える', installCommand(engine)]];
  if (!view.autoStart) {
    // コマンドの見出しは、手で起動したものが動いているときと同じく、表の版より古くない版なら、表の版に戻す（入れ直す）ことが分かる形にする
    const command = older ? now : [[reinstallAction(view).label, installCommand(engine)]];
    return [`  今の設定では自動で起動しないので、自動では入れ替えない（このプラグインの版では ${engine.version} を使う）`, ...commandLines(command)];
  }
  // 表の版より新しい版か、比べられない版が入っていれば、自動では入れ替えない（replacer.js の replaceNeeded()）
  if (!older) return notReplacedLines(view);
  const replace = view.replace?.version === engine.version ? view.replace : null;
  if (replace?.status === 'blocked') {
    return [
      `  このプラグインの版では ${engine.version} を使うが、入れ替えられない。${installed} で読み続け、${retryText(view, 'また確かめる')}`,
      ...bullets(Array.isArray(replace.problems) ? replace.problems : []),
    ];
  }
  if (replace?.status === 'failed') {
    return [
      `  ${engine.version} に入れ替えられなかった。${installed} で読み続け、${retryText(view, 'やり直す')}`,
      `    理由：${replace.error}`,
      ...commandLines(now),
    ];
  }
  return [
    `  このプラグインの版では ${engine.version} を使う。読み上げで使うときに、裏で自動で入れ替える（入れ替えている間は ${installed} で読む）`,
    ...commandLines(now),
  ];
}

/**
 * 次に打つコマンドと、伝えることの行
 * @param {object} view     エンジンの様子
 * @param {object} machine  listText() と同じ
 * @param {{ withDescribe: boolean }} options  withDescribe は「詳しく見る」のコマンドも出すか
 */
function nextLines(view, machine, { withDescribe }) {
  const { engine } = view;
  const describe = withDescribe ? [['詳しく見る', describeCommand(engine)]] : [];
  const busy = (action) => (view.port === PortState.OTHER ? [`  ポート ${engine.port} を使っているものを止めてから、${action}`] : []);
  if (view.asset === null) return commandLines(describe);
  if (view.installing) return isReplacingView(view) ? [...replaceLines(view), ...commandLines(describe)] : commandLines([['進み具合', STATUS_COMMAND]]);
  // 入っている（表の版か、入れ替え終わるまでの古い版）
  const installed = view.current !== null;
  if (installed && view.keeper !== null) {
    return [
      `  見張り役が自動で起動したもの。使わなくなってから ${idleMinutes(view)} 分で止める`,
      ...indented(engine.afterInstall),
      ...voiceNoteLines(view),
      ...replaceLines(view),
      ...commandLines(describe),
    ];
  }
  if (view.port === PortState.RUNNING) {
    const manual = installed ? ['  手で起動したもの（アプリなど）なので、自動では止めない'] : [];
    return [...manual, ...indented(engine.afterInstall), ...voiceNoteLines(view), ...replaceLines(view), ...commandLines(describe)];
  }
  if (installed) {
    return [
      `  ${autoStartNote(view)}`,
      ...indented(engine.afterInstall),
      ...voiceNoteLines(view),
      ...replaceLines(view),
      ...busy('起動する'),
      ...commandLines(describe),
      ...startCommandLines(view, machine),
    ];
  }
  const failed = view.state?.status === 'failed' ? [`  前回は入れられなかった（理由は ${STATUS_COMMAND} で見られる）`] : [];
  return [...busy('入れる'), ...failed, ...commandLines([...describe, ['入れる', installCommand(engine)]])];
}

/**
 * 一覧（/voice-reply:setup）
 * @param {object[]} views  エンジンの様子（表の順）
 * @param {{ platform: string, platformName: string, arch: string, freeBytes: number|null, totalMemory: number }} machine  この PC のこと
 */
function listText(views, machine) {
  const free = machine.freeBytes === null ? '分からない' : formatGb(machine.freeBytes);
  const memory = `${Math.round(machine.totalMemory / 1024 ** 3)} GB`;
  const lines = [`この PC：${machine.platformName}（${machine.arch}）、ディスクの空き ${free}、メモリ ${memory}`, ''];
  for (const view of views) {
    lines.push(`${view.engine.displayName}（${stateLabel(view, machine.platformName, machine.arch)}）`);
    lines.push(`  ${requirementText(view.engine, machine.platform)}。${view.engine.sends.summary}`);
    lines.push(...nextLines(view, machine, { withDescribe: true }));
  }
  return lines.join('\n');
}

/** 箇条書きの行 */
function bullets(items, indent = '    ') {
  return items.map((item) => `${indent}- ${item}`);
}

/**
 * 説明（/voice-reply:setup （エンジン名））
 * @param {object} view     エンジンの様子
 * @param {object} machine  listText() と同じ
 */
function describeText(view, machine) {
  const { engine, asset, paths } = view;
  const lines = [`${engine.displayName} ${engine.version}（${stateLabel(view, machine.platformName, machine.arch)}）`];
  if (asset !== null) {
    const files = asset.files.map((file) => file.name).join('、');
    lines.push(
      `  落とすもの：GitHub の ${engine.repository} の ${engine.version} のリリースから、${files}（${engine.sizes.download}）。` +
        '落としたら、このプラグインに書いてある sha256 と照らす',
    );
    lines.push(`  置く場所：${paths.install}（展開後 ${engine.sizes.extracted}）。展開が終わったら、落とした配布物は消す`);
  }
  if (engine.firstRun !== null) lines.push(`  初めての起動：エンジンのデータがまだないときは、さらに ${engine.sizes.firstRun} を落とす。${engine.firstRun}`);
  lines.push(`  エンジンのデータ：${engine.dataDirs[machine.platform]}（エンジンが決める場所。このプラグインをアンインストールしても残る）`);
  lines.push(`  声：${engine.voices}`);
  lines.push(`  要るもの：${requirementText(engine, machine.platform)}`);
  lines.push('  外に送るもの：', ...bullets(engine.sends.details));
  lines.push('  ライセンス：', ...bullets(engine.license));
  lines.push(
    `  起動：ポート ${engine.port} で待ち受ける（引数 ${engine.args.join(' ')}）。入れたら起動して確かめ、確かめたら止める`,
  );
  lines.push('', ...nextLines(view, machine, { withDescribe: false }).map((line) => line.replace(/^ {2}/, '')));
  return lines.join('\n');
}

/** 経った時間（例：1 分 12 秒） */
function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} 秒` : `${minutes} 分 ${seconds % 60} 秒`;
}

/** 日時（例：12月3日 9:41） */
function formatTime(iso) {
  const date = new Date(iso);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 進み具合と結果の、1 つのエンジンの行 */
function statusLines(view, machine) {
  const { engine, state } = view;
  if (isReplacingView(view)) {
    return [
      `${engine.displayName}：${view.current.engine.version} を入れた・${engine.version} に入れ替えている途中・${replacingLabel(view.replace)}`,
      replacingNote(view),
      ...commandLines([['もう一度見る', STATUS_COMMAND]]),
    ];
  }
  if (view.installing) {
    return [`${engine.displayName}：入れている途中・${installingLabel(state)}`, ...commandLines([['もう一度見る', STATUS_COMMAND]])];
  }
  if (state === null) {
    return [
      `${engine.displayName}：setup ではまだ入れていない（${stateLabel(view, machine.platformName, machine.arch)}）`,
      ...nextLines(view, machine, { withDescribe: true }),
    ];
  }
  const when = `${formatTime(state.finishedAt)} に終わった（かかった時間 ${formatDuration(Date.parse(state.finishedAt) - Date.parse(state.startedAt))}）`;
  if (state.status === 'done') {
    const how = state.launched ? '起動して確かめ、確かめたら止めた' : 'すでに動いていたものを確かめた（止めていない）';
    return [
      `${engine.displayName}：${state.version} を入れた`,
      `  ${when}`,
      `  置き場所：${state.installDir}（${formatGb(state.diskUsage)}）。ほかに、エンジンのデータを ${engine.dataDirs[machine.platform]} に置く`,
      `  ポート ${state.port} で${how}。声は ${state.voices} 人。いまは${runningNote(view)}`,
      `  外に送るもの：${state.sends}`,
      ...lastAutoStartLines(view),
      ...nextLines(view, machine, { withDescribe: false }),
    ];
  }
  if (state.status === 'failed') {
    const cleanup =
      typeof state.cleanupError === 'string'
        ? `  途中のファイルを消せなかった（${state.cleanupError}）。${view.paths.base} の中の、${state.version} で始まるフォルダとファイルを消してから、もう一度入れる`
        : '  途中のファイルは消した。読み上げは今までどおり続く';
    return [
      `${engine.displayName}：入れられなかった（${STEP_NAMES[state.step]}段で失敗した）`,
      `  ${when}`,
      `  理由：${state.error}`,
      cleanup,
      ...commandLines([['もう一度入れる', installCommand(engine)]]),
    ];
  }
  // 入れている途中の状態のまま、入れる処理が動いていない（PC を再起動したなど）
  return [
    `${engine.displayName}：入れている途中で止まった（${STEP_NAMES[state.step]}段。PC の再起動などで、入れる処理が終わった）`,
    ...commandLines([['もう一度入れる', installCommand(engine)]]),
  ];
}

/**
 * 見張り役が動いていないときの、前回の自動の起動がうまくいかなかったことの行（見張り役の記録の state が failed のとき）。
 * 理由は、見張り役が記録に書いた文（ポートでほかのものが動いていた、起動の途中で終わった など）
 */
function lastAutoStartLines(view) {
  const { record } = view;
  if (view.keeper !== null || record?.state !== 'failed') return [];
  return [`  前回の自動の起動（${formatTime(record.endedAt)}）：${record.endReason}`];
}

/** 進み具合と結果（/voice-reply:setup status） */
function statusText(views, machine) {
  return views.flatMap((view, i) => [...(i > 0 ? [''] : []), ...statusLines(view, machine)]).join('\n');
}

/** 入れ始めたときの文 */
function installStartedText(engine) {
  return [
    `${engine.displayName} ${engine.version} を入れ始めた。フックから切り離したプロセスで、` +
      `落とす（${engine.sizes.download}）、照らす、展開する、起動して確かめる、止める、の順に進める。`,
    ...commandLines([['進み具合', STATUS_COMMAND]]),
  ].join('\n');
}

/** 表の版がもう入っているときの文（何も落とさず、起動もしない） */
function installedText(view, machine) {
  const { engine } = view;
  return [
    `${engine.displayName} ${engine.version} は、もう入っている。何も落とさず、起動もしなかった。`,
    ...nextLines(view, machine, { withDescribe: false }),
  ].join('\n');
}

/** 古い版から入れ替え始めたときの文（/voice-reply:setup （エンジン名） install で、古い版が入っているとき） */
function replaceStartedText(view) {
  const { engine } = view;
  const old = view.current.engine.version;
  return [
    `${engine.displayName} を ${old} から ${engine.version} に入れ替え始めた。フックから切り離したプロセスで、` +
      `落とす（${engine.sizes.download}）、照らす、展開する、${old} が止まるのを待つ、起動して確かめる、止める、の順に進める。` +
      `確かめ終わったら、${old} のフォルダを消す。`,
    replacingNote(view),
    ...commandLines([['進み具合', STATUS_COMMAND]]),
  ].join('\n');
}

/**
 * URL を変えているので、表と違う版を入れ替えないときの文（/voice-reply:setup （エンジン名） install で、表と違う版が入っているとき）。
 * 表の版より古くない版（新しい版か、比べられない版）が入っていれば、URL を外してから入れると、表の版に戻す（入れ直す）ことが分かるようにする（issue #58）
 */
function customUrlText(view) {
  const { engine } = view;
  const { verb, label } = isOlderInstalled(view) ? { verb: '入れ替える', label: '入れる' } : reinstallAction(view);
  return [
    `${engine.displayName} は、${urlEnvName(engine)} を初期値から変えているので、${view.current.engine.version} から ${engine.version} に入れ替えなかった` +
      '（URL を変えているエンジンには触らない）。何も落としていない。',
    `  ${verb}ときは、${urlEnvName(engine)} を外してから、もう一度入れる`,
    ...commandLines([[label, installCommand(engine)]]),
  ].join('\n');
}

/** すでに入れ替えている途中のときの文 */
function alreadyReplacingText(view) {
  return [
    `${view.engine.displayName} は、いま ${view.engine.version} に入れ替えている途中（${replacingLabel(view.replace)}）。`,
    ...commandLines([['進み具合', STATUS_COMMAND]]),
  ].join('\n');
}

/** すでに入れている途中のときの文 */
function alreadyInstallingText(engine) {
  return [`${engine.displayName} は、いま入れている途中。`, ...commandLines([['進み具合', STATUS_COMMAND]])].join('\n');
}

/** エンジンがすでに動いていたときの文（何も入れない。表と違う版が入っていれば、止めてから入れ直せば表の版になることも出す） */
function foundRunningText(view) {
  const { engine } = view;
  // 表と違う版が入っているときは、止めてから入れ直せば表の版になることも伝える（一覧の「止めてから入れ替える」とそろえる）。
  // install は、表の版が入っていれば先に「もう入っている」を返すので、ここで起動する版（current）があれば、それは表と違う版。
  // 表の版より古くない版（新しい版か、比べられない版）なら、表の版に戻す（入れ直す）ことが分かるようにする（issue #58）
  const replace =
    view.current === null
      ? []
      : [`  止めてから、もう一度 install を打てば ${isOlderInstalled(view) ? `${engine.version} に入れ替える` : reinstallAction(view).label}`];
  return [
    `${engine.displayName} は、もうポート ${engine.port} で動いている。それを使うので、何も入れなかった。`,
    ...replace,
    ...engine.afterInstall.map((line) => `  ${line}`),
  ].join('\n');
}

/** ポートをほかのものが使っていたときの文（何も入れない） */
function portBusyText(engine) {
  return [
    `ポート ${engine.port} で、${engine.displayName} ではないものが応答した。何も入れずに止めた。`,
    `  ポート ${engine.port} を使っているものを止めてから、もう一度入れる`,
    ...commandLines([['入れる', installCommand(engine)]]),
  ].join('\n');
}

/** 前提が足りないときの文（何も入れない） */
function problemsText(engine, problems) {
  return [
    `${engine.displayName} を入れられない。何も落としていない。`,
    ...bullets(problems, '  '),
    ...commandLines([['直したら、もう一度入れる', installCommand(engine)]]),
  ].join('\n');
}

/** 使えない引数のときの文 */
function usageText(args, engines) {
  return [
    `「${args}」は使えない。使える形は次のとおり。`,
    ...commandLines([
      ['一覧', COMMAND],
      ...engines.map((engine) => ['詳しく見る', describeCommand(engine)]),
      ...engines.map((engine) => ['入れる', installCommand(engine)]),
      ['進み具合', STATUS_COMMAND],
    ]),
  ].join('\n');
}

module.exports = {
  listText,
  describeText,
  statusText,
  installStartedText,
  installedText,
  replaceStartedText,
  alreadyReplacingText,
  customUrlText,
  alreadyInstallingText,
  foundRunningText,
  portBusyText,
  problemsText,
  usageText,
};
