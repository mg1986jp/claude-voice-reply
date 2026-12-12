---
description: voice-reply の声を選ぶ画面を開く。読み上げエンジン（AivisSpeech Engine、VOICEVOX ENGINE）と OS の声を、上下の矢印で選び、焦点が当たった声で試し聞きする。Claude Code v2.1.339 以上の対話の画面で使う。
disable-model-invocation: true
---

このコマンドは、ふつうは voice-reply の mod が受けて画面を開くので、ここには来ない。ここに来たのは、mod が動いていないとき。フックから届いた1行（画面を開けなかったことと、そのわけ）を、言い換えず、前後に何も足さずに、そのままユーザーに見せる。ファイルの読み書きやコマンドの実行など、ほかの作業はしない。声を選ぶ代わりの方法も案内しない。

フックからの結果が届いていないときは、次の1行を、そのままユーザーに見せる（--bare では mod もフックも読み込まれないため。このコマンドは mod で動き、mod だけが動かないときは UserPromptExpansion フックが理由を返す）。

Voice picker: cannot open - mods are not loaded (e.g. with --bare). Run it in interactive Claude Code v2.1.339 or later, without --bare.
