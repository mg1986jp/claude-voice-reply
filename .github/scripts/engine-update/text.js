/**
 * engine-update が出す文（ログの 1 行、ジョブの概要、PR と issue のタイトルと本文、コミットのメッセージ）と、自動の PR と知らせの目印
 *
 * 目印（#52 の自動の merge（auto-merge.js）が、自動の PR を見分けるのに使う）:
 *   - ブランチの名前の頭 BRANCH_PREFIX（engine-update/（エンジン名）-（版））
 *   - ラベル LABEL（PR と知らせの issue の両方に付ける）
 *   - 本文の最後の見えない印（PR は engine-update-pr、知らせは engine-update-notice。同じ版の知らせを 2 回立てないために探す）
 */
'use strict';

const { formatGb } = require('../../../scripts/engines/installer');
const { total } = require('./asset-plan');

const BRANCH_PREFIX = 'engine-update/';
const LABEL = 'engine-update';
const LABEL_COLOR = '1d76db';
const LABEL_DESCRIPTION = 'エンジンの新しい版を取り込む自動の PR と、取り込めないときの知らせ';
/** 自動の merge が待つ確かめ（auto-merge.js の REQUIRED_CHECKS を変えたら、ここも変える） */
const MERGE_CHECKS = '確かめ（test-coverage の 2 つ、test-voice-pane、real-engine の 6 つ）';

/** 決めたこと（close は、同じ版の PR はもうあり、古い版の自動の PR を閉じ直すだけのとき） */
const ACTION = { none: 'none', pr: 'pr', close: 'close', notify: 'notify', error: 'error' };
/** 何もしない理由（waiting は、ほかのエンジンの自動の PR があるので、PR を作らずに待つとき。decide.js） */
const REASON = { latest: 'latest', prExists: 'pr-exists', notified: 'notified', waiting: 'waiting' };

/** 知らせる理由の見出し（asset-plan.js の PROBLEM の種類ごと） */
const PROBLEM_TITLES = {
  name: '配布物の名前の形が変わった',
  sha256: 'sha256 が取れない',
  size: '配布物の大きさが大きく増えた',
  license: 'リリースノートに、ライセンスやクレジットに関わる言葉がある',
};

/** PR と issue の状態（GitHub の state は open か closed だけ。merge した PR も closed） */
const STATE_NAMES = { open: '開いている', closed: '閉じた' };

const branchFor = (engineName, version) => `${BRANCH_PREFIX}${engineName}-${version}`;
const prMarker = (engineName, version) => `<!-- engine-update-pr: ${engineName} ${version} -->`;
const noticeMarker = (engineName, version) => `<!-- engine-update-notice: ${engineName} ${version} -->`;

/** 時刻（ミリ秒）を日本時間の「2026-12-05 05:51 JST」にする */
function formatJst(ms) {
  return `${new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ')} JST`;
}

/** 決めた結果の 1 行（ログとジョブの概要に出す） */
function summaryLine(decision) {
  const { displayName: name, current, latest } = decision;
  const lines = {
    [REASON.latest]: () => `${name}：表の版 ${current} が最新なので、何もしない（正式な版で一番大きい版：${latest ?? '見つからない'}）`,
    [REASON.prExists]: () => `${name}：${latest} の PR #${decision.existing.number}（${STATE_NAMES[decision.existing.state]}）がもうあるので、作らない`,
    [REASON.notified]: () => `${name}：${latest} の知らせ #${decision.existing.number}（${STATE_NAMES[decision.existing.state]}）がもうあるので、立てない`,
    [REASON.waiting]: () => {
      const { number, planned } = decision.waitingFor;
      const other = planned ? `この実行で ${planned} の PR を作る` : `ほかのエンジンの自動の PR #${number} が開いている`;
      return `${name}：${current} から ${latest} に上げる PR は、${other}ので、まだ作らない（自動の PR は 1 つずつ出す。その PR が merge されるか閉じられたあとの実行で作る）`;
    },
    [ACTION.pr]: () => {
      const close = decision.pr.close.length > 0 ? `。開いている古い版の PR ${decision.pr.close.map((n) => `#${n}`).join('、')} は、新しい PR を案内して閉じる` : '';
      const branch = decision.pr.recreateBranch ? `ブランチ ${decision.pr.branch}。PR なしで残っていたブランチを作り直す` : `ブランチ ${decision.pr.branch}`;
      const plugin = `プラグインの版は ${decision.pr.pluginVersion.from} から ${decision.pr.pluginVersion.to}`;
      return `${name}：${current} から ${latest} に上げる PR を作る（${branch}。${plugin}）${close}`;
    },
    [ACTION.close]: () =>
      `${name}：${latest} の PR #${decision.existing.number}（開いている）はもうあるが、開いている古い版の PR ${decision.close.map((n) => `#${n}`).join('、')} が残っているので、新しい PR を案内して閉じる`,
    [ACTION.notify]: () => `${name}：${latest} は自動で取り込めないので、issue で知らせる（${problemKinds(decision.problems)}）`,
    [ACTION.error]: () => `${name}：決められなかった（${decision.message}）`,
  };
  return lines[decision.reason ?? decision.action]();
}

/** 知らせる理由の見出しを、種類ごとに 1 つずつ並べる */
function problemKinds(problems) {
  return [...new Set(problems.map((problem) => problem.kind))].map((kind) => PROBLEM_TITLES[kind]).join('、');
}

/** 大きさの増え方（+1.3% など） */
function growth(before, after) {
  const percent = ((after / before - 1) * 100).toFixed(1);
  return `${percent.startsWith('-') ? '' : '+'}${percent}%`;
}

const prTitle = (engine, version) => `エンジンの表の ${engine.displayName} を ${engine.version} から ${version} に上げる`;
const commitMessage = (engine, version, pluginVersion) => `chore: エンジンの表の ${engine.displayName} を ${version} に上げ、プラグインの版を ${pluginVersion} にする`;

/** 自動の PR の本文（pluginVersion は、プラグインの版の { from, to }） */
function prBody({ engine, release, update, pluginVersion, splits, voiceLines, staleLines }) {
  const platforms = Object.keys(engine.assets);
  const fileRows = platforms.flatMap((platform) =>
    update.files[platform].map((file) => `| ${platform} | \`${file.name}\` | ${file.size.toLocaleString('en-US')} バイト | \`${file.sha256}\` |`),
  );
  const sizeRows = platforms.map((platform) => {
    const [before, after] = [total(engine.assets[platform].files), total(update.files[platform])];
    return `| ${platform} | ${formatGb(before)} | ${formatGb(after)} | ${growth(before, after)} |`;
  });
  const download = update.download === engine.sizes.download ? `（${update.download} のまま）` : `（${engine.sizes.download} → ${update.download}）`;
  const splitLine = splits.length > 0 ? '配布物の名前の形は今の版と同じで、分ける数だけが変わった（下の「配布物の分ける数が変わった」）' : '配布物の名前の形と分ける数は、今の版と同じ';
  const voiceLine = voiceLines.length > 0 ? 'リリースノートに、声が増えた行がある（下の「声が増えた」）' : 'リリースノートに、声が増えた行はない';
  const sections = [
    `engine-update のワークフロー（\`.github/workflows/engine-update.yml\`）が、[${engine.displayName} ${update.version}](${release.url})（${formatJst(release.publishedAt)} に出た）を見つけて作った PR。`,
    '## 何を変えたか',
    [
      `- \`scripts/engines/catalog.js\` の ${engine.displayName} の版を ${engine.version} から ${update.version} にし、配布物の名前・大きさ・sha256（GitHub の API が返す digest）と、説明の大きさ \`sizes.download\`${download}を書き換えた`,
      '- `README.md` の版の表の行と、手で起動するコマンドの例（Mac と Windows）の版を書き換えた',
      `- \`.claude-plugin/plugin.json\` のプラグインの版を ${pluginVersion.from} から ${pluginVersion.to} に上げた（merge すると、使う人のプラグインの更新で届く）`,
    ].join('\n'),
    ['| OS と CPU | 配布物 | 大きさ | sha256 |', '| :- | :- | -: | :- |', ...fileRows].join('\n'),
    ['| OS と CPU | 今の版の大きさの合計 | 新しい版の大きさの合計 | 増え方 |', '| :- | -: | -: | -: |', ...sizeRows].join('\n'),
    '## 決まりに当てた結果（issue #51）',
    [
      `- ${splitLine}`,
      '- sha256 は、すべての配布物で取れた',
      '- 配布物の大きさの合計は、どの OS と CPU でも、今の版より 25% を超えて増えていない',
      '- リリースノートに、ライセンスやクレジットに関わる言葉はない（「by @」が付く PR の一覧の行は外して当てた）',
      `- ${voiceLine}`,
    ].join('\n'),
  ];
  if (voiceLines.length > 0) {
    sections.push(
      '### 声が増えた',
      'リリースノートに、次の行がある。表の `voices` の人数とスタイル数は書き換えていない。本物の人数とスタイル数は、この PR で動く本物のエンジンの確かめ（real-engine）の「4 確かめる」が、ログとジョブの概要に出す（表の `voices` と違えば `::warning` が出る）。声ごとの利用規約とクレジットも見直す。',
      voiceLines.map((line) => `> ${line}`).join('\n>\n'),
    );
  }
  if (splits.length > 0) {
    sections.push(
      '### 配布物の分ける数が変わった',
      [
        ...splits.map((split) => `- ${split.platform}：${split.from} 個から ${split.to} 個`),
        '- 分けたファイルは、入れる処理（`scripts/engines/installer.js`）が順につないで 1 つのアーカイブにする。本物のエンジンの確かめ（real-engine）が、落として、つないで、展開できるかを確かめる',
      ].join('\n'),
    );
  }
  const checks = [
    '- この PR で動く test-coverage（mac、windows）、test-voice-pane（声を選ぶ画面のテスト）、本物のエンジンの確かめ（real-engine）の 6 つのジョブが通ること。real-engine は、新しい版の配布物を落として sha256 で照らし、展開後の大きさ・入れている途中に要る空き・一番長いパスが表の値を超えないかと、起動して読めるかを確かめる',
    '- 自動では書き換えていないもの：展開しないと分からない値（`root`、`longestPath`、`sizes.extracted`、`freeSpace`）、起動して測る値（`memory`、`measuredSpeeds`、`firstRun`、`voices`）、`minOs`、記録の行（「（前の版）で測った値」など）。real-engine で表の値を超えたものがあれば、手で直す',
  ];
  if (staleLines.length > 0) checks.push(`- README で、前の大きさ（${engine.sizes.download}）が出てくる行（書き換えていない）：${staleLines.join('、')} 行目`);
  checks.push(
    `- ${MERGE_CHECKS}が、この PR の先頭のコミットですべて通ると、engine-update-merge のワークフロー（\`.github/workflows/engine-update-merge.yml\`）が、この PR を merge してブランチを消す（issue #52）。どれかが落ちたら merge せず、落ちたチェックを、この PR にコメントで書く。直すコミットを足すと、確かめがまた動き、すべて通れば merge する。取り込まないときは、この PR を閉じる`,
  );
  sections.push('## 確かめること', checks.join('\n'), prMarker(engine.name, update.version));
  return `${sections.join('\n\n')}\n`;
}

/** 自動の merge（auto-merge.js）が、merge しなかったわけを書くコメントの見えない印（同じ先頭のコミットについて 2 回書かないために探す） */
const mergeMarker = (sha) => `<!-- engine-update-merge: ${sha} -->`;

/** チェックの結果（check run の conclusion）の名前。表にない結果は、そのまま出す */
const CONCLUSION_NAMES = {
  failure: '失敗',
  cancelled: '止められた',
  timed_out: '時間切れ',
  action_required: '承認待ち',
  neutral: '成功でも失敗でもない',
  skipped: '飛ばされた',
  stale: '古くなった',
};

/** コメントの頭に書く、先頭のコミット（短い形） */
const shortSha = (sha) => sha.slice(0, 7);

/** コメントの終わりに書く、merge する決まりと印 */
function mergeCommentTail(sha) {
  return [
    `${MERGE_CHECKS}がすべて通ると、engine-update-merge のワークフロー（\`.github/workflows/engine-update-merge.yml\`）が merge する（issue #52）。このコメントは、この先頭のコミットについては 1 回だけ書く。`,
    mergeMarker(sha),
  ];
}

/** 確かめが落ちたときのコメント（failed は { name, conclusion, url } の並び） */
function checksFailedComment(sha, failed) {
  const rows = failed.map((check) => `| [${check.name}](${check.url}) | ${CONCLUSION_NAMES[check.conclusion] ?? check.conclusion} |`);
  return `${[
    `先頭のコミット ${shortSha(sha)} で、次の確かめが通らなかったので、自動では merge しない。`,
    ['| 確かめ | 結果 |', '| :- | :- |', ...rows].join('\n'),
    [
      '- 直すときは、直すコミットをこの PR に足す。確かめがまた動き、すべて通れば merge する',
      '- 一時的な失敗（配布物を落とせなかった、など）なら、落ちたジョブを動かし直す（Actions の画面の「Re-run failed jobs」）。すべて通れば merge する',
      '- 取り込まないときは、この PR を閉じる',
    ].join('\n'),
    ...mergeCommentTail(sha),
  ].join('\n\n')}\n`;
}

/** 確かめは通ったが、プラグインの版が main の版より新しくないときのコメント（next は、main の版の 3 つ目の数を 1 つ上げた版。作れないときは null） */
function versionNotNewerComment(sha, { head, base, next }) {
  const fix = next ? `\`.claude-plugin/plugin.json\` の版を ${next} にするコミット` : '`.claude-plugin/plugin.json` の版を main の版より新しくするコミット';
  return `${[
    `先頭のコミット ${shortSha(sha)} の確かめはすべて通ったが、この PR のプラグインの版（${head}）が、main のプラグインの版（${base}）より新しくないので、自動では merge しない。このまま merge すると、${base} を入れている人のプラグインの更新に、この変更が届かないため（この PR を作ったあとで、main でプラグインの版が上がったときに起こる）。`,
    `${fix}をこの PR に足すと、確かめがまた動き、すべて通れば merge する。`,
    ...mergeCommentTail(sha),
  ].join('\n\n')}\n`;
}

/** 確かめは通ったが、merge できなかったときのコメント（message は GitHub の API が返した理由） */
function mergeFailedComment(sha, message) {
  return `${[
    `先頭のコミット ${shortSha(sha)} の確かめはすべて通ったが、merge できなかった（${message}）。`,
    'main とぶつかっているときは、PR の画面の「Resolve conflicts」で直す。直したコミットを足すと、確かめがまた動き、すべて通れば merge する。',
    ...mergeCommentTail(sha),
  ].join('\n\n')}\n`;
}

/** 古い版の自動の PR を閉じるときに書く文 */
const closeComment = (version, number) => `新しい版（${version}）の PR #${number} を作ったので、この PR を閉じる（engine-update のワークフロー）。`;

/** 知らせの issue のタイトル */
const issueTitle = (engine, version, problems) => `${engine.displayName} ${version} を自動で取り込めない（${problemKinds(problems)}）`;

/** 知らせの issue の本文 */
function issueBody({ engine, release, version, problems }) {
  const sections = [
    `engine-update のワークフロー（\`.github/workflows/engine-update.yml\`）が、[${engine.displayName} ${version}](${release.url})（${formatJst(release.publishedAt)} に出た）を見つけたが、次の理由で、表を書き換えた PR を作らなかった（issue #51 の決まり）。表の版は ${engine.version} のまま。`,
    '## 理由',
  ];
  for (const kind of [...new Set(problems.map((problem) => problem.kind))]) {
    const items = problems.filter((problem) => problem.kind === kind);
    sections.push(`### ${PROBLEM_TITLES[kind]}`);
    if (kind === 'license') {
      sections.push('「by @」が付く PR の一覧の行は外して当てた。', items.map((item) => `> ${item.detail}`).join('\n>\n'));
    } else {
      sections.push(items.map((item) => `- ${item.platform}：${item.detail}`).join('\n'));
    }
  }
  sections.push(
    '## 持ち主がすること',
    [
      '1. リリースノートと配布物を見て、取り込むかを決める',
      '2. 取り込むときは、`scripts/engines/catalog.js` を手で書き換えた PR を作る（PR で、本物のエンジンの確かめ（real-engine）が動く）。決まりのほうが合わなくなったときは、`.github/scripts/engine-update/` を直す',
      '3. 取り込まないときは、この issue を閉じる。同じ版では、もう立てない（新しい版が出たら、また確かめる）',
    ].join('\n'),
    noticeMarker(engine.name, version),
  );
  return `${sections.join('\n\n')}\n`;
}

module.exports = {
  BRANCH_PREFIX, LABEL, LABEL_COLOR, LABEL_DESCRIPTION, ACTION, REASON, PROBLEM_TITLES,
  branchFor, prMarker, noticeMarker, formatJst, summaryLine, prTitle, commitMessage, prBody, closeComment, issueTitle, issueBody,
  mergeMarker, CONCLUSION_NAMES, checksFailedComment, versionNotNewerComment, mergeFailedComment,
};
