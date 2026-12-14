#!/usr/bin/env node
/**
 * /voice-reply:toggle [on|off] を受けて、読み上げのオン・オフを切り替える
 *
 *   引数なし  今と逆にする
 *   on / off  その状態にする
 *
 * 標準入力は、どちらの呼ばれ方でも { command_args }（コマンドのあとに打った文字）を持つ JSON。起動のしかたで、結果の出し方だけが変わる。
 *   toggle.js mod  mod（hooks/voice-pane.ts）が、コマンドを Claude に渡さずに受けて起動する（#102。ふだんはこちら）。結果を 1 行の JSON
 *                  （ToggleResult。hooks/voice-pane-logic.ts）で返し、mod が、結果の 1 行を出して、prompt を次の返事のときに Claude に渡す
 *   toggle.js      UserPromptExpansion フック（hooks/hooks.json の matcher「^voice-reply:toggle$」）。mod が受けなかったとき（v2.1.339 より古い
 *                  Claude Code や、組織の設定で mod を止めているとき）だけ動く。結果を additionalContext で Claude に伝え、スキル
 *                  （skills/toggle/）が Claude に一言で知らせさせる（コマンドの実行はブロックしない）
 * どちらも Claude にシェルを実行させないので、OS やシェル、許可の設定に左右されない。
 *
 * オフにしたときは、見張り役が動かしているエンジンを全部止める（engines/keeper-client.js の stopAll()。読み上げの途中なら、
 * 読み終わってから止まる）。利用者が起動したエンジンは止めない。止めるように頼めなかった見張り役も、オフになったことに自分で気づいて止まる。
 * オンにしたときは、読み上げ用の要約の指示（prompts/speak.md）もあわせて渡す。
 * そのセッションの始めにオフで、指示を受け取っていない場合があるため。
 * オフにしたときと、オンにしたがこの OS に対応する声がないときは、要約は付けなくてよいという指示（prompts/no-speak.md）を渡す。
 * フックでは、どちらの指示も、したことを知らせる文のあとに、空行をはさんで付ける。
 * どんなときも終了コード 0 で終わる。
 */
'use strict';

const fs = require('node:fs');
const { getDataDir } = require('./lib/paths');
const { isEnabled, setEnabled } = require('./lib/state');
const { readSpeakPrompt, readNoSpeakPrompt } = require('./lib/prompts');
const { getOsVoice } = require('./voices');
const { stopAll } = require('./engines/keeper-client');

/** mod が起動するときの引数（hooks/voice-pane.ts の toggleSpeech()） */
const MOD_ARG = 'mod';

/** 切り替えの結果の種類（hooks/voice-pane-logic.ts の ToggleResult の outcome と同じ文字） */
const Outcome = Object.freeze({
  /** 切り替えた（もうその状態だったときも） */
  SWITCHED: 'switched',
  /** オンにしたが、この OS に対応する声がない */
  NO_VOICE: 'noVoice',
  /** 使えない引数なので、変えなかった（detail は引数） */
  BAD_ARGUMENT: 'badArgument',
  /** 書けなくて、変えられなかった（detail はわけ） */
  FAILED: 'failed',
  /** データフォルダが渡されず、今の状態も分からない（enabled は null） */
  NO_DATA_DIR: 'noDataDir',
});

function readInput() {
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    return data !== null && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/** 引数から、切り替えたあとの状態を決める。使えない引数なら null。 */
function decideEnabled(args, current) {
  const arg = args.trim().toLowerCase();
  if (arg === '') return !current;
  if (arg === 'on') return true;
  if (arg === 'off') return false;
  return null;
}

/** したことを知らせる文に、Claude への指示を空行をはさんで付ける。指示が空なら、知らせる文だけにする */
function withPrompt(notice, prompt) {
  return prompt ? `${notice}\n\n${prompt}` : notice;
}

/**
 * 切り替えて、結果を返す。enabled は終わったあとの状態、detail は変えなかったわけ、prompt は Claude に渡す指示（なければ、どちらも null）
 * @returns {Promise<{ outcome: string, enabled: boolean | null, detail: string | null, prompt: string | null }>}
 */
async function toggle(input) {
  const result = (outcome, enabled, { detail = null, prompt = null } = {}) => ({ outcome, enabled, detail, prompt: prompt || null });
  const dataDir = getDataDir();
  if (!dataDir) return result(Outcome.NO_DATA_DIR, null);
  const current = isEnabled(dataDir);
  const args = typeof input.command_args === 'string' ? input.command_args : '';
  const next = decideEnabled(args, current);
  if (next === null) return result(Outcome.BAD_ARGUMENT, current, { detail: args.trim() });
  try {
    setEnabled(dataDir, next);
  } catch (err) {
    return result(Outcome.FAILED, current, { detail: err.message });
  }
  if (!next) {
    await stopAll(dataDir, '読み上げをオフにした');
    return result(Outcome.SWITCHED, false, { prompt: readNoSpeakPrompt() });
  }
  if (!getOsVoice()) return result(Outcome.NO_VOICE, true, { prompt: readNoSpeakPrompt() });
  return result(Outcome.SWITCHED, true, { prompt: readSpeakPrompt() });
}

/** フックで Claude に伝える文章。mod が出す 1 行は、hooks/voice-pane-logic.ts の toggleLine() が作る */
function messageOf({ outcome, enabled, detail, prompt }) {
  const state = enabled ? 'オン' : 'オフ';
  switch (outcome) {
    case Outcome.NO_DATA_DIR:
      return 'voice-reply の読み上げを切り替えられなかった（Claude Code からプラグインのデータフォルダが渡されなかった）。';
    case Outcome.BAD_ARGUMENT:
      return `voice-reply の読み上げの切り替えで、引数「${detail}」は使えない（使えるのは on と off、または引数なし）。読み上げは${state}のまま。`;
    case Outcome.FAILED:
      return `voice-reply の読み上げを切り替えられなかった（${detail}）。読み上げは${state}のまま。`;
    case Outcome.NO_VOICE:
      return withPrompt('voice-reply の読み上げをオンにした。ただし、この OS には対応する声がないため、読み上げは動かない。', prompt);
    default:
      return withPrompt(`voice-reply の読み上げを${state}にした。`, prompt);
  }
}

async function main() {
  const result = await toggle(readInput());
  const output = process.argv[2] === MOD_ARG
    ? result
    : { hookSpecificOutput: { hookEventName: 'UserPromptExpansion', additionalContext: messageOf(result) } };
  process.stdout.write(JSON.stringify(output));
}

main().catch(() => {
  // 何があってもコマンドの実行は止めない（mod は、答えがなければ、切り替えられたか分からないと知らせる）
});
