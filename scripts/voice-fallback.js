#!/usr/bin/env node
/**
 * UserPromptExpansion フック: /voice-reply:voice と /voice-reply:fullvoice を、声を選ぶ画面の mod（hooks/voice-pane.tsx）が
 * 受けなかったときに受けて、画面を開けない理由を 1 行で Claude に伝える（2 つのコマンドは同じ画面なので、同じ 1 行を返す）
 *
 * hooks/hooks.json で UserPromptExpansion に matcher「^voice-reply:(voice|fullvoice)$」で登録する。ふだんは mod がこのコマンドを先に受けて
 * ペインを開くので、スキル（skills/voice/、skills/fullvoice/）もこのフックも動かない。ここに来るのは、フックは動くのに mod が動いていないとき
 * （v2.1.333 より古い Claude Code。mod の仕組みがない版も、mod の仕組みはあっても ui.key を知らない版も、mod のファイルを読み込まない。
 * v2.1.333 から v2.1.336 は mod を読み込むが、画面に要る機能が足りないので、mod が開く前に版を確かめて、ここと同じ 1 行を返す。
 * ほかに、組織の設定で mod を止めているとき）だけ。
 * claude -p では mod が動き、ペインを置けないわけを mod が 1 行で返す。--bare では、このフックは動かず、mod も（組織が管理するプラグインで
 * なければ）読み込まれず、スキルの自動の読み込みも省かれるので、案内は出ない可能性がある（--plugin-dir で読み込んだときは、スキルが
 * 1 行を返す。通常インストールしたプラグインのスキルが読み込まれるかは、公式の資料に書かれていない。v2.1.341 では読み込まれなかった）。
 * 番号を打って選ぶ形などの代わりは作らない（#29 の 2026-12-09 の追記で決めた）。
 * どんなときも終了コード 0 で終わる。
 */
'use strict';

/**
 * 画面を開けない理由の 1 行。スキルが言い換えずにユーザーに見せる。hooks/voice-pane-logic.ts の TOO_OLD_LINE と同じ文
 * （英語の「何が起きたか - 次にすること.」の形。どちらの理由で mod が動いていないかは、フックからは分からないので、多いほう（古い版）を
 * 先に書き、もう 1 つをあとに書く）
 */
const MESSAGE =
  "Voice picker: requires Claude Code v2.1.337 or later - run claude update. If it still won't open, your organization may have disabled mods.";

process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'UserPromptExpansion', additionalContext: MESSAGE },
}));
