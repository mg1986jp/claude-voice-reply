# voice-reply の開発の決まり

## 仕組み

フックを6種類・8つと、声を選ぶ画面の mod を1つ使います（`hooks/hooks.json`）。

| フック | スクリプト | 役割 |
| :- | :- | :- |
| SessionStart | `scripts/session-start.js` | 要約の指示（`prompts/speak.md`）を Claude に渡す。新しいセッション、再開、`/clear`、圧縮のたびに動く。選んでいた声がなくなって初期の声に戻していれば、`systemMessage` で1回だけ1行で知らせる（圧縮のときは出さない。`scripts/voices/lost-voice.js`）。取り残されたエンジン（Mac）も片付ける |
| UserPromptSubmit | `scripts/work-start.js` | 使う声のエンジンの見張り役に、作業が始まったと知らせる。止まっていれば、見張り役ごと裏で起動する。取り残されたエンジン（Mac）があれば、先に片付ける（バックグラウンドで動く。何も出力しない） |
| UserPromptExpansion（matcher `^voice-reply:toggle$`） | `scripts/toggle.js` | `/voice-reply:toggle` を、mod が受けなかったとき（v2.1.339 より古い版や、組織の設定で mod だけが動いていないとき）だけ受けて、オン・オフを切り替え、結果と指示を Claude に伝える。ふだんは、mod が同じスクリプトを `mod` の引数で起動する（下の「オン・オフの切り替え」）。オフでは、見張り役が動かしているエンジンを全部止める |
| UserPromptExpansion（matcher `^voice-reply:setup$`） | `scripts/setup.js` | `/voice-reply:setup` を受けて、読み上げエンジンの一覧・説明・進み具合を出す。`install` では、入れる処理（`scripts/setup-worker.js`）をフックから切り離して起動する。mod が起動する形（`setup.js mod （命令）`。#103）では、一覧・説明の項目・入れ始めの結果・軽い進み具合を、1 行の JSON で返す。Claude Code v2.1.339 以上では、mod（`hooks/voice-pane.ts`）が先に受けて、エンジンを入れる窓を開き、この `mod` の形を使うので、このフックは mod が受けないとき（v2.1.339 より古い版など）だけ動く |
| UserPromptExpansion（matcher `^voice-reply:(voice\|fullvoice)$`） | `scripts/voice-fallback.js` | `/voice-reply:voice` と `/voice-reply:fullvoice` を、mod が受けなかったとき（v2.1.333 より古い版や、組織の設定で mod だけが動いていないとき）だけ受けて、声を選ぶ画面を開けない理由を1行で返す（v2.1.333 から v2.1.338 は、mod が受けて、同じ1行を返す）。`claude -p` では mod が受けてペインを置けないわけを返す。`--bare` では、フックは動かず、mod も（組織が管理するプラグインでなければ）読み込まれず、スキルの自動の読み込みも省かれるため、この案内は出ない可能性がある（`--plugin-dir` で読み込んだときは、スキルが1行を返す。通常インストールしたプラグインのスキルが読み込まれるかは、公式の資料に書かれていない。v2.1.341 では読み込まれなかった） |
| PostToolUse | `scripts/record-touched-file.js` | Read・Edit・Write・NotebookEdit で扱ったファイルのパスと、直したか（Edit・Write・NotebookEdit）読んだか（Read）を書き留める（バックグラウンドで動く。matcher でこの4つに絞る） |
| Stop | `scripts/speak.js` | 返事を読み上げる（バックグラウンドで動く）。読む前に、書き留めたファイルから作業の場所を1つ決め、使う声のエンジンを用意する（起動の途中なら待つ）。読み終わったら、見張り役に作業が終わったと知らせる |
| SessionEnd | `scripts/session-end.js` | セッションが終わったとき（Claude Code を閉じた、`/clear`、`/resume` で移ったなど）に、すべての見張り役に作業が終わったと知らせる（Stop の読み上げが、Claude Code が終わるときに止められて、知らせが届かなかったときのため。async にしない。何も出力しない） |

| ファイル・フォルダ | 内容 |
| :- | :- |
| `prompts/` | Claude への指示。`speak.md` は要約の指示（セッションの始めと、オンにしたあとの次の返事のときに渡す）、`no-speak.md` は要約は付けなくてよいという指示（オフにしたときと、オンにしたがこの OS に対応する声がないときに渡す）。指示を直すときは、ここのファイルだけを直します。フックがしたことを知らせる文（切り替えた、切り替えられなかった など）は、スクリプトに書きます |
| `scripts/lib/` | 読む文章を作る処理、文に分ける処理（`sentences.js`）、音声（WAV と m4a）を鳴らす処理（`wav-player.js`）、OS の声の速さの倍率を読む処理（`os-speed.js`）、頭で名乗る文を組み立てる処理（`ai-name.js`）、大きなファイルを DL する処理（`download.js`。進み具合、60秒何も届かなければやめる、sha256、大きさを照らす、https だけの転送、外からやめる。エンジンを入れる処理と AivisHub の声を入れる処理が使う）、排他制御（差し替え・順番待ち）、読み上げの時間の上限、オン・オフの状態など |
| `scripts/lib/work-place.js`、`place-reading.js`、`touched-files.js` | 作業の場所を読む処理。`work-place.js` は触ったファイルから場所を1つ選び（直したファイルがいちばん多い場所。直したファイルがなければ、読んだファイルがいちばん多い場所。#97）、`place-reading.js` は場所を読む文字（最後のフォルダの名前だけ）に直す（どちらも OS に依存せず、パスの扱いとファイルを調べる処理を引数で受け取るので、テストでは偽のパスで確かめる）。`touched-files.js` は書き留めの書き足しと取り出し、最後に分かった場所の保存をする |
| `scripts/lib/terminal-copy-watcher.js` | 読み上げの間だけ、ターミナルでのコピーを見張る処理（Mac は `osascript`、Windows は Windows PowerShell の子プロセスで見張る）。ターミナルとして扱うアプリの一覧（`TERMINAL_APPS`）もここに置きます。アプリを足すときは、この一覧だけを直します |
| `scripts/voices/` | 声ごとの読み上げ処理（OS の声は `mac-say.js`、`windows-sapi.js`、エンジンの声は `engine-voice.js`）と、倍率から OS の声の速さ（`say -r` の値、Rate）を引く表、速さの設定から1秒に読む文字数を見積もる処理。どの声で読むかは `index.js` で決めます。エンジンの声は、どのエンジンも `engine-voice.js` で読み、エンジンごとの違い（環境変数の名前、初期の声、速さの見積もり）は `scripts/engines/catalog.js` の `voice` から引きます（エンジンの名前で分ける書き方を入れない）。読み上げに使うスタイルの種類（`talk` と `streaming_talk`）は、どのエンジンも同じなので、表には持たず `engine-voice.js` の決まりにしています（根拠はコードの説明）。速さ（`VOICE_REPLY_ENGINE_SPEED`）と文と文の間（`VOICE_REPLY_PAUSE`）も、どのエンジンにも効く1つの設定です（エンジンごとの環境変数は、`VOICE_REPLY_（接頭辞）_URL` だけ）。OS の声を足すときは、ここにファイルを足して `index.js` で選べるようにします。1秒に読む文字数（`charsPerSecond()`）を持たない声では、時間の上限を設けません。声を選ぶ画面の OS の声の試し聞きは、`os-preview.js` が画面を開いたときに声ごとに WAV に書いておき（OS の声の `render()`）、先に起動しておいた再生のプロセスで鳴らします（say などは鳴り始めるまでに約2秒かかるため。測った値はファイルの頭の説明）。エンジンの声の試し聞きは、作った1文目を `preview-cache.js` がデータフォルダの `preview-cache/` に取っておき、次からは作らずに鳴らします（見分けに使うもの、大きさの上限、消す決まりは、ファイルの頭の説明）。選んだ声がエンジンからなくなったときは、`lost-voice.js` が初期の声に戻して知らせを書きます |
| `scripts/engines/` | 読み上げエンジンを入れる処理（`/voice-reply:setup`）と、プラグインの更新で表の版が上がったときの入れ替え（`replacer.js`。版の読み方と比べ方は `versions.js` で、engine-update も使う）と、自動で起動して止める処理（見張り役。`keeper.js`、入り口は `scripts/engine-keeper.js`、呼ぶ側は `keeper-client.js`、取り残しの記録は `keeper-record.js`。起動したエンジンの扱いは、入れる処理と同じ `launched-engine.js`）。`catalog.js` はエンジンごとの違いの表（版、配布物と sha256、ポート、uuid、要るもの、外に送るもの、ライセンス、読み上げの違い（`voice`）など）、`platforms.js` は OS ごとの違い（tar、パスの長さの上限、手で起動するコマンドの形）。止めるまでの時間（`idleMinutes`）と起動を待つ上限（`startWaitSeconds`）も `catalog.js` に持つ。エンジンを足すときや版を上げるときは `catalog.js` だけを直し、共通の処理に、エンジンの名前で分ける書き方を入れない。文はすべて `setup-text.js` に置く |
| `skills/toggle/`、`skills/setup/`、`skills/voice/`、`skills/fullvoice/` | `/voice-reply:toggle`、`/voice-reply:setup`、`/voice-reply:voice`、`/voice-reply:fullvoice` コマンド。どれも、フックの結果を Claude が見せるだけで、Claude はシェルを使わない（4 つとも、ふだんは mod が先に受けるので、スキルとフックは mod が受けないとき（古い Claude Code など）だけ動く） |
| `scripts/hub/` | `/voice-reply:fullvoice`（#68）で、まだ入っていない AivisHub の声を、声を選ぶ画面に並べる処理。一覧を取って取っておく処理（`models.js`）、ライセンスの印と要点の表（`license-notes.js`。AivisHub の全文を読んで手で書く）、試し聞きの音声を落として取っておく処理（`sample-audio.js`）、声を DL してこの PC のエンジンに入れる処理（`installer.js`。ディスクの空き → DL → 大きさと checksum（SHA-256）を照らす → エンジンの `POST /aivm_models/install` → 入れた記録 `hub/installed.json` → `/speakers` に出たか。記録は、エンジンが入れたと答えたときと、答えが分からなかったとき（係がシグナルで終わるときも）に書く）、その記録の読み書き（`install-record.js`。`hub/installed.json.lock` の印を持って書く）、声を決めたあとに前に入れた声を消す処理（`old-voices.js`。「声を決めたあとの片付け」を参照）。2つのコマンドの違いは、係（`scripts/voice-picker.js`）が起動の引数で決める一覧の `hub` の有無だけにし、画面は `hub` があれば行を足すだけにする（同じことをするファイルを増やさない） |
| `hooks/voice-pane.ts`、`hooks/voice-pane-logic.ts`、`types/index.d.ts` | 声を選ぶ画面（#29）の mod。`/voice-reply:voice` と `/voice-reply:fullvoice` をスキルより先に受けてペインを開き（mod が足すコマンドの名前には「:」を使えないため）、係（`scripts/voice-picker.js`）を起動してやり取りする。`voice-pane.ts` は、描く・キー・焦点・係とのやり取りと、見出しの横で回す印のタイマー（`$.clock.every`）だけを持ち、判断（描く行の組み立て、行に描く名前、印を回すか、次の焦点、一覧が届いたあとの焦点と描く key、Esc で何をするか、ペインの幅、試し聞きと保存に送る声、出す文）は `voice-pane-logic.ts` の純粋な関数に置く（画面や係を用意せずに、場合分けを確かめられるようにするため）。`types/index.d.ts` は、mod が `$.state` に持つ値と係の答えの形の決まり（`plugin.json` の `types`）。描く木は、JSX も `h()` も使わず、要素の関数を直接呼んで作る（`Text({ dimColor: true, children: '…' })`、`Box({ flexDirection: 'column', children: [...] })`。JSX は Node で読めず、`h()` は、渡す props の型を `claude plugin validate` が確かめられないため）。Claude Code v2.1.339 以上で使う（係を起動する `$.process.open` は v2.1.336、一覧をスクロールさせる `overflowY="scroll"` は v2.1.337 から。一番下まで読んだかを知る `ui.scroll` は、v2.1.339 の型の定義で確かめた）。v2.1.333 から v2.1.338 は、mod を読み込むが機能が足りないので、mod が開く前に `$.session.version()` で版を確かめ、開かずに代わりのフックと同じ1行を返す（`voice-pane-logic.ts` の `PANE_MIN_VERSION`。版を上げるときは、`scripts/voice-fallback.js`、README、`skills/voice/SKILL.md` の版の文も合わせる）。v2.1.333 より古い版（矢印と Esc を受け取る ui.key がない）は、mod の仕組みがあっても、読み込むときの検査で ui.key を知らずにファイルごと断る（ふつうに入れたプラグインでは、そのわけはデバッグの記録にだけ出る。`--plugin-dir` で開くと会話にも出る）。そのときも読み上げのフックはふだんどおり動き、`/voice-reply:voice` と `/voice-reply:fullvoice` には代わりのフックとスキルが1行で答える |
| `hooks/setup-pane.ts`、`hooks/setup-pane-logic.ts` | エンジンを入れる窓（#103）の mod。`/voice-reply:setup` は `voice-pane.ts` が先に受け（`claude plugin validate` が、`hooks.json` の `modules` に書いたファイルの文字を読んで、受けるコマンドを確かめるため）、`setup-pane.ts` の `runSetupCommand()` を呼ぶ。窓のほかのフック（描く、キー、焦点、閉じる、`session.start`）は、`voice-pane.ts` の register から `registerSetupPane()` で足す。窓は 1 つで、上にエンジンの一覧（名前、版、状態）、横線、下に焦点のあるエンジンの説明（`setup.js mod list` の `sections`。お客さんが読む製品の仕様表で、見出しごとに、項目名と値の 2 列や箇条書きを並べる。入りきらないときは、下の欄だけをスクロールする）。Enter で入れ始め（`setup.js mod install`）、窓をすぐ閉じ、プロンプトの下の 1 行（`$.ui.status`）で進み具合を見張る（`setup.js mod progress` を 2 秒ごとに `$.process.run` で読む。開いている間ずっと動かしておく係は作らない）。入れ終わった・失敗したは、その 1 行と会話の 1 行で出す。読み込み直したとき（`session.start`）に入れている途中なら、見張りを始め直す。判断（引数の読み方、状態の言葉、Enter で何をするか、窓の組み立てと幅、見張りの進め方、1 行の文）は `setup-pane-logic.ts` の純粋な関数に置く。mod は時刻を読まない（前の回の結果かどうかは、頼む前の `state.json` の `startedAt` と比べ、始まるのを待つ上限は読んだ回数で数え、残り時間は入れる処理が書いた時刻で見積もる）。v2.1.339 より古い版では、`next(e)` でスキルとフック（`scripts/setup.js`）に任せる。`$.state` に持つ値は `types/index.d.ts` の `setup` と `setupSpin` |
| `hooks/pane-parts.ts` | 2 つの窓（声を選ぶ画面と、エンジンを入れる窓）が使い回す、`$` を使う部品（回る印のタイマー、窓の幅を中身に合わせる覚え、焦点を置く、スクロールを一番上に戻す、会話に 1 行出す、`scripts/` のスクリプトを `mod` の形で起動して答えを読む）。判断だけの部品（印のコマ、状態の行、折り返しと幅、次の焦点、答えの読み方、PgUp と PgDn の表）は `voice-pane-logic.ts` に置き、2 つの窓が使う。`claude plugin validate` は、`$` をオブジェクトのメソッドに渡すことと、`$.state` の atom を引数で受け取って書くことを断り、本物の Claude Code は、会話の知らせの名前を変数で渡すと断る。そのため、ここは `$` を受ける関数と、覚えを受け取って決めるだけの関数にし、atom を書く所、`$.ui.open`、知らせの名前は、各窓の mod に文字のまま書く |
| `scripts/voice-picker.js` | 声を選ぶ画面（#29）の係。画面を開いている間だけ動き、1行の JSON で命令（`list`、`preview`、`stop`、`nearby`、`save`、`install`、`cancel`、`close`）を受けて答える。エンジンを全部起動して声の一覧を出し、試し聞きを読み、選んだ声を書いて、前に入れた声を消し、使うエンジンだけを残し、要るときだけエンジンを立ち上げ直す（「声を決めたあとの片付け」を参照。命令と答えの形は、ファイルの頭の説明）。焦点の近くのキャラクター（画面が `nearby` で送る、上下2人ずつ。AivisSpeech Engine の声は近い2人まで）は、焦点が 500ms 動かず、どのエンジンでも試し聞きの声を作っていない（試し聞きの最後の文を作り終えた）ときだけ、裏でモデルを読み込ませ、試し聞きの1文目を作って取っておく（`scripts/voices/preview-prefetch.js`。エンジンごとに1つずつ進める。始めた段は止めないので、途中で動いた試し聞きはその後ろで待つ。前の、一番上のキャラクターだけを前もって読み込む作りは、これに置き換えた）。そのため、とどまれば隣のキャラクターも初めからすぐ鳴るが、2〜3秒おきに移っていくときは用意が間に合わず、速くならない（裏で始めた段の後ろで待つので、遅くなることもある）。試し聞きは、すぐに鳴らせる声（OS の声で WAV を書き終えたもの、エンジンの声で1文目を取ってあるもの）は待たずに、その場で作る声は 150ms、続けて押したとき（前の試し聞きから 300ms のうち）はどの声も 300ms 待ってから読む（`Previewer` の説明）。再生のプロセスは、先に起動しておいた1つ（`scripts/lib/spare-players.js`）を使い回す |

### 読み上げエンジンの入れ方（`/voice-reply:setup`）

- **入れる処理**：フック（`setup.js`）は、入っているか、ポートで何が動いているか、前提が足りるかを確かめてから、`setup-worker.js` をフックから切り離して起動し、すぐに答える。落とす、照らす、展開する、起動して確かめる、止める、は `setup-worker.js` が行う（`engines/installer.js`）。Claude Code を閉じても、入れる処理は続く
- **状態**：進み具合と結果は、データフォルダの `engines/（名前）/state.json` に書く。書くのは入れる処理（`setup-worker.js` のプロセス。`engines/installer.js` と `engines/initial-voice.js` を含む）だけで、別の名前で書いてから置き換える。同じエンジンを2つの処理で同時に入れないよう、入れている間は `install.lock`（処理の pid）を置く。入っているかは、実行ファイルがあることに加えて、`state.json` が表の版をその場所に入れて確かめ終えたこと（`done`）を示すかで見る（確かめ終える前に止まったエンジンは、次の `install` で入れ直す）
- **エンジンは止める**：入れる処理は、エンジンを起動して `/version`・`/engine_manifest`・`/speakers` を確かめたら止める（この実行で起動したエンジンは、`/version` の版が表の版かも確かめる）。動かすのは、選んだ声のエンジンだけにするため（使っていないエンジンが動きっぱなしで、メモリを使い続けないように）。選んだ声のエンジンは、見張り役が動かす（「エンジンの自動の起動と停止」を参照）
- **初期の声**：入れ終えたら、`setup-worker.js` が `scripts/engines/initial-voice.js` で、まだ声を選んでいない人（データフォルダに `current-voice.json` がない人）に、そのエンジンの初期の声（表の `voice.defaultStyleId`）を書く。ただし、表の `DEFAULT_VOICE_ENGINE` 以外のエンジンを入れたときに、`DEFAULT_VOICE_ENGINE` がそのとき応答していれば書かない（声を選んでいない人は、その声を聞いているため）。すでに選んでいる人の声は変えない（「選んだ声（`current-voice.json`）」を参照）。どうしたか（書いた、書かなかった、書けなかったときはその理由）は `state.json` の `voice` に書き足し、`setup-text.js` が status と一覧に出す（書かなかったときは、`/voice-reply:voice` で選べることも出す）。書けなくても、入れる処理は失敗にしない
- **エンジンの見分け方**：ポートの `/engine_manifest` の uuid を、表の uuid と比べる（同じなら、アプリなどが動かしているものでも、そのエンジンとして使う）
- **エンジンの出力**：起動したエンジンの標準出力は捨て、標準エラー出力だけを `engine.log` に書く。どちらのエンジンも、アクセスログ（読んだ文章が URL の中に入る）を標準出力に出すため。起動に失敗したときは、`engine.log` と、エンジンが自分で書くログ（表の `logFiles`。AivisSpeech Engine は標準エラー出力にほとんど何も出さず、自分のデータの `Logs` に書く）の両方を案内する
- **配布物の sha256**：GitHub の API（リリースのアセットの `digest`）から取って表に書き、落とした配布物で計算した値とも照らしてから書く
- **落とし方**：Node の `fetch` で落とすので、Mac で隔離の印（`com.apple.quarantine`）は付かず、Gatekeeper の確認は出ない（どちらのエンジンも Apple の公証を受けていない）。展開は OS に入っている tar（bsdtar）で行い、7z を読むツールは足さない

### エンジンの自動の起動と停止（見張り役）

- **見張り役**：エンジン1つにつき1つの Node のプロセス（`scripts/engine-keeper.js`、中身は `scripts/engines/keeper.js`）。エンジンを子として起動し、止めるのもいつも見張り役。フックや読み上げから切り離して起動する（`setup-worker.js` と同じ形）ので、Claude Code を閉じても残り、時間が来たらエンジンを止めて終わる。SIGTERM・SIGHUP・SIGINT を受けたときと、思いがけない失敗で落ちるときも、エンジンを止めてから終わる
- **命令**：Mac は Unix ドメインソケット（データフォルダの `engines/（名前）/keeper.sock`）、Windows は名前付きパイプ（`\\.\pipe\voice-reply-（データフォルダのパスの sha256 の頭12桁）-（名前）`。データフォルダごとに分けるため）で受ける。1つのつながりで1行の JSON を送り、1行の JSON で答える。`begin`（作業が始まった。入力を送った時刻を付ける）、`end`（作業が終わった。読み上げは返事が終わった時刻を付け、それより後に始まった作業（読み上げの途中に送った次の入力）は終わらせない）、`hold`（読み上げの間つながったまま。切れたら `end` と同じ。そのあとに始まった作業は終わらせない。返事が終わった時刻を付け、それより後に始まった作業（次の入力の `begin` が先に届いたとき）は、上書きも終わらせもしない）、`release`（このセッションはもう使わない。ほかのタブが作業中でなく、止めるまでの時間のうちに使ってもいなければ止める。そのエンジンを使ったことのないセッションからも受ける）、`stop`（止める）、`pick`（声を選ぶ画面を開いている間つながったまま。つながっている間は、読み上げがオフでも、使われない時間が過ぎても止めず、`stop` を受けても切れてから止める。作業中としては数えない）、`status`（状態を返す）。呼ぶ側の部品は `keeper-client.js` に置く（#29 用の、全部起動して `pick` でつなぐ `startEngines()` と、指定を残して止める `keepOnly()`、止めてから起動し直す `restartEngine()` も）。声を選ぶ画面から起動した見張り役（引数 `--for-picker`）は、読み上げがオフでも動く
- **時間の数え方**：作業が終わってから（どのセッションも作業中でなく、読み上げの途中でも、声を選ぶ画面を開いている途中でもなくなってから）、止めるまでの時間（表の `idleMinutes`、`VOICE_REPLY_ENGINE_IDLE_MINUTES` でまとめて変えられる）を壁時計で数える。作業中の知らせは、`VOICE_REPLY_ENGINE_MAX_WORK_MINUTES`（初期値60分）を過ぎたら外す（Esc で止めたときなど、`end` が届かないときのため）。Claude Code を閉じたときは、読み上げ（async の Stop フック）が `end` を送る前に止められることがある（`claude -p` で確かめた）ので、SessionEnd フックがそのセッションの `end` をもう一度送る。SessionEnd フックは、全部で1.5秒までしか待たれない（プラグインのフックの `timeout` では延ばせない）ので、重い処理を足さない
- **自分のエンジンか**：見張り役につながれば、見張り役が起動したもの。つながらずにポートで応答すれば、利用者が起動したもの（触らない）。setup で入れていて入れている途中でなく、`VOICE_REPLY_（接頭辞）_URL` を変えていないときだけ、自動で起動する。起動する前にポートを確かめ、何かが動いていれば起動しない（エンジンは、ポートを取るのが起動の準備のあとなので、先に起動すると、しばらくしてから失敗する）
- **取り残しの片付け（Mac）**：見張り役が強制終了されたときのため、起動したエンジンの pid、起動時刻（`ps -o lstart=`）、実行ファイルのパスを `engines/（名前）/keeper.json` に書く。SessionStart、入力を送ったとき（UserPromptSubmit）、読み上げ、見張り役の起動の前に、見張り役につながらず、記録と `ps` が同じエンジンだけを止める。終わったのを確かめられたときだけ、記録を「止めた」に書き換える（確かめられなければ pid を残し、次の片付けで止め直す）。入力を送ったときは、止まるのを待ってから起動を頼む（取り残しがポートで応答している間は、利用者のエンジンと見分けられず、起動を頼めないため。ここで片付ければ、その返事の読み上げは、片付けと起動し直しを待たずに済む）。Windows は、見張り役が落ちるとエンジンも終わる（ジョブ）ので、片付けは要らない
- **前もって読み込む**：起動し終えたら、使う声を `/initialize_speaker` で読み込む（どのエンジンも同じ処理。`engine-voice.js` の `preload()`。選んだ声がなくなっていれば、ここで初期の声に戻す。`voices/lost-voice.js`）
- **Windows の終わり方**：Windows では、`child.kill()` で止めても、終わりのシグナルは `SIGTERM` と出る。止めたのか、自分で終わったのかは、`launched-engine.js` の `stopRequested` で見分ける

### エンジンの入れ替え（`engines/replacer.js`）

- **気づくとき**：入力を送ったときと読み上げのとき（`keeper-client.js` の `beginWork()` と `holdEngine()`）に、入っている版と表の版を比べる。見張り役がいなければ、見張り役を起動する前に比べ（`replaceNeeded()`）、見張り役がもう動いていれば、入力と読み上げを遅くしないよう、`state.json` の版と表の版だけを比べる（`replaceNeededWhileRunning()`。表の版のほうが新しいときだけ、`replace.lock` とやり直せる時刻を見る）。入れ替えるのは、表の版が入っている版より新しいときだけ（`versions.js` の `isNewerVersion()`。版の数字で比べる）。表の版より新しい版か、比べられない版（`数字.数字.数字` でない）が入っているときは、入れ替えない（issue #58。2026-12-07 に持ち主と決めた。更新する前から開いているタブは古い表のまま動くので、ほかのタブが入れ替えた新しい版を古い版に戻し、入れ替えを繰り返して配布物を落とし続けないため。表を古い版に戻したときも自動では戻さず、`install` で入れ直してもらう。表の版はいつも `数字.数字.数字` なので、比べられないのは `state.json` が思いがけないときだけで、そのときは大きな配布物を聞かずに落とさない）。この守りが効くのは、そのタブのプラグインが 0.11.2 以降のときだけ（0.11.1 以前のタブは、表と違う版を表の版に入れ替えるので、新しい版を古い版に戻すことがある。プラグインを更新したら、開いているタブをすべて起動し直す）。SessionStart では比べず、使う声のエンジンでないエンジン（使っていないエンジン）は入れ替えない。利用者のエンジンがポートで動いているときと、`VOICE_REPLY_（接頭辞）_URL` を変えているときは比べない（2026-12-04 に持ち主と決めた）
- **入れ替える処理**：入れ替えが要れば、`setup-worker.js （名前） replace` をフックから切り離して起動し（`keeper-client.js` の `startReplace()`）、見張り役はそのまま起動する。表と違う版が入っているときの `/voice-reply:setup （名前） install` も、同じ処理を起動する（失敗して間をあけている間でも始める。表の版より新しい版が入っていても、表の版に入れ直す。表の版に戻すのは、これだけ）。入れ替えの処理（`replace()`）は、どちらの版が新しいかを確かめない。ただし、ポートで動いていても始めるのは、入っている版を見張り役が動かしているときだけ。利用者が起動したエンジンがポートで動いているとき、ほかのものがポートを使っているとき、`VOICE_REPLY_（接頭辞）_URL` を変えているときは始めない（`setup.js` の `startInstall()`）
- **起動する版**：`engine-files.js` の `runnableEngine()` が決める。表の版が入っていればそれ、入っていなければ、`state.json` が確かめ終えたことを示す表と違う版（入れ替え終わるまでの古い版。古いプラグインのセッションでは、ほかのタブが入れ替えた、表の版より新しい版）。見張り役（`scripts/engine-keeper.js`）と、自動で起動できるか（`canAutoStart()`）は、これを使う。古い版も、表の今の実行ファイルの名前と引数で起動する（版が変わっても、実行ファイルの名前と引数は変わらない前提）。表の版を上げるときに、実行ファイルの名前か引数が変わる版なら、古い版をどう起動するかを考え直す（古い版の名前と引数を state.json に書いておくなど）
- **状態**：入れ替えの進み具合と結果は `replace.json` に書く（形は `state.json` と同じで、`from`、`oldInstallDir`、`failures`、`voice`、`oldRemoveError` を書き足す）。`state.json` は、新しい版を確かめ終わるまで、古い版の記録のまま残す。入れ替えを2つの処理で同時に進めないよう、`replace.lock`（`acquireLockFile()`）を置く
- **流れ**：前提を確かめる（`findProblems()`。足りなければ `blocked` と書いて始めない）→ `install()` で新しい版を入れる（`state` を `replace.json` にした置き場所を渡す）。展開と起動の間で、古い版の見張り役がいなくなり、ポートが空くのを待ってから `install.lock` を取る（`install()` の `beforeStart`。新しい版は古い版と同じポートで起動するため。待つ時間の上限はない）。起動の確かめでは、この実行で起動したものだけを使う（`mustLaunch`）→ 確かめたら、`state.json` を新しい版の記録にし、古い版のフォルダを消してから、`install.lock` を放す
- **読み上げ**：落として展開している間と、古い版が止まるのを待っている間は、見張り役が古い版を起動して読む。新しい版を起動して確かめている間は、`install.lock` があるので自動では起動せず、OS の声で読む
- **失敗とやり直し**：失敗したら（`install()` が新しい版のファイルを消す）、古い版を残し、続けて失敗した回数を `failures` に書く。1回目のあとは次の起動の前にすぐやり直し、2回目のあとは1時間、3回目のあとは6時間、4回目からは24時間あける（`RETRY_DELAYS_MS`）。前提が足りないとき（`blocked`）は、10分あけて確かめ直す（`BLOCKED_RECHECK_MS`。見張り役が動いている間は、入力と読み上げのたびに比べるので、そのたびに入れ替えの処理を起動しないため）。入れ替えの途中で処理が止まったとき（PC の再起動など）は、次に比べたときに、落とすところからやり直す
- **選んだ声**：`current-voice.json` は書き換えない。新しい版にそのスタイルがなければ、読み上げが #39 の探し方（`engine-voice.js` の `styleChoices()`）で選び直すので、どの声で読むかを `replace.json` の `voice` に書き、一覧と status に出す（`engine-voice.js` の `resolveSavedStyle()`）
- **消すもの**：消すのは、`engines/（名前）/` の直下の古い版のフォルダだけ（`oldInstallDir`）。エンジンが自分のデータの場所に置くもの（AivisSpeech の声のモデルなど）には触らない。消せなかったときは `oldRemoveError` に書き、次に見張り役を起動する前に、古い版を見張り役が動かしていないことを確かめてから消し直す

### オン・オフの切り替え（`/voice-reply:toggle`。#102）

- **Claude を通さない**：mod（`hooks/voice-pane.ts` の `toggleSpeech()`）が、スキルより先にコマンドを受けて `scripts/toggle.js mod` を起動し、結果の1行（`Voice: on`、`Voice: off`）だけをコマンドの出力として出す。Claude は動かない。画面も開かない（2つしかないので、打つだけのほうが速い。2026-12-15 に持ち主と決めた）
- **Claude への伝え方**：指示（オンなら `prompts/speak.md`、オフなら `prompts/no-speak.md`）を、声を決めたときと同じく、`$.session.append` の `user` の知らせとして渡す（`tellClaude()`）。Claude が読むのは、次に何か送ったときの返事。画面には出ない
- **渡せなかったとき**：切り替えそのものはファイル（`disabled`）で決まるので、オフなら読まれない。オフでは要約が付き続けるだけ、オンでは要約が付かず本文の全体が読まれることがある（次のセッションの始めに、要約の指示が渡る）
- **場合分け**：1行の文は `hooks/voice-pane-logic.ts` の `toggleLine()` と `toggleFailedLine()`、フックで Claude に伝える文は `scripts/toggle.js` の `messageOf()` に置く

### 選んだ声（`current-voice.json`）

- **中身と読み方**：データフォルダの `current-voice.json` に、選んだ声（エンジン名、話者の UUID、スタイル ID、表示用の名前、OS の声の名前）を持つ。読むのは `scripts/lib/voice-settings.js` の `readVoice()` だけで、形が合わなければ、声を選んでいないものとして扱う。どの声で読むかは、このファイルだけで決める（声やスタイルを決める環境変数は持たない。#29 でなくした。速さの環境変数は残す）。ないときは、`DEFAULT_VOICE_ENGINE` の初期の声で読み、エンジンが動いていなければ OS の声で読む
- **書き方**：書く人が同時に書いても、書きかけを読まれず、選んだ声が消えないようにする。setup の worker は、別の名前に書いてからハードリンクで作る（`writeVoiceIfAbsent()`。すでにあれば上書きしない）。声を選ぶ画面（#29）の係（`scripts/voice-picker.js`）は、別の名前に書いてから rename で置き換える（`writeVoice()`。いつも上書きする）。なくなった声を初期の声に戻すとき（`scripts/voices/lost-voice.js`）は、書く直前に読み直し、なくなった声のままのときだけ置き換える（`writeVoiceIfSame()`。その間に画面で選んだ声を上書きしない）
- **ファイルの名前**：0.9.0 までは `voice.json` だった。中身が「今選んでいる声」の記録なので、0.10.0 で `current-voice.json` に変えた。使っている人はいない前提で、古い名前からは移さない
- **保存したスタイルがないとき**：同じ話者で同じ名前のスタイル、同じ話者の最初のスタイル、エンジンの初期の声、読み上げ用の最初のスタイルの順に探す（`scripts/voices/engine-voice.js` の `styleChoices()`）
- **選んだ声がなくなったとき**（#79）：声のモデルを足したり消したりできるエンジン（表の `hub` を持つもの）が自分の PC で動いていて、`/speakers` に、保存したスタイルも同じ話者もなく、初期の声はあるときだけ、`current-voice.json` を初期の声に戻す（`scripts/voices/lost-voice.js`。`/speakers` を取るたびに見るので、エンジンへの問い合わせは増えない）。知らせは `lost-voice.json` に置き、次のセッションの始めと、声を選ぶ画面に、1回ずつ出す。声を選び直したら消す

### 声を決めたあとの片付け（#79）

声を選ぶ画面で声を決めたあと、係（`scripts/voice-picker.js` の `#finishSave()`）が、画面を閉じたあとの裏で行う。決めたことの正本は #68 のコメントと #79。

- **消す声**：入れた記録（`hub/installed.json`）にある声のうち、決めた声と、消す直前の `current-voice.json` の声と、エンジンの初期のモデル（`is_default_model`）のほか全部（`scripts/hub/old-voices.js`）。入れたが決めなかった声も、ここで消える。記録にない声（まおとコハク、アプリで入れた声）は消さない。ほかの PC のエンジンの声も消さない
- **消す前に**：決めた声で短い文を作れること（`engine-voice.js` の `canSynthesize()`。OS の声は WAV に書けること）を確かめ、読み上げの順番待ち（`SpeechQueue`）に並んで、どのタブも読んでいなくなってから消す。順番を待っていた読み上げが、消えた声で読もうとしないよう、`voices/index.js` の `chooseVoice()` は、順番が来てから選んだ声を読み直す
- **読み込みの状態は、消す前に見る**：`GET /aivm_models` の `is_loaded` は、声を消すと一緒になくなるが、メモリは空かない（#68 の実測）。答えにはアイコンと音声も入っていて重い（2件で約29MB）ので、声を決めたときに1回だけ取る
- **立ち上げ直す条件**：決めた声のほかのモデルを読み込んでいて、見張り役が起動したエンジンのときだけ。エンジンには立ち上げ直す API がないので、見張り役に `stop` を送り、いなくなってから起動し直す（`keeper-client.js` の `restartEngine()`）。先に、画面の `pick` を切っておく（つながっている間は、見張り役が止めない）
- **知らせ方**：うまくいったときは何も出さない。消せなかった、立ち上げ直せなかったときだけ、係が `cleanup` の答えで返し、画面が会話に1行で出す（`voice-pane-logic.ts` の `cleanupNotices()`）。消せなかった声は記録に残り、次に声を決めたときに、もう一度消す

### エンジンの声の音の鳴らし方

- **音の鳴らし方**：音を鳴らすプロセス（Mac は `osascript`、Windows は Windows PowerShell）を1つ起動したままにして、文の音声を順に鳴らします。文ごとにプロセスを起動すると、そのたびに準備の時間がかかり、文と文の間が空くためです
- **音の止め方**：再生のプロセスを強制終了せずに、標準入力に `stop` と書いて音だけを止め、同じプロセスで次を鳴らす。やり取りの決まり（標準入力に音声のパスか `stop`、標準出力に `ready`・`started`・`played`・`stopped`・`failed （理由）`、標準入力が閉じたら音を止めて終わる）は、Mac と Windows、WAV と m4a で同じで、`scripts/lib/wav-player.js` の頭に書いてある。決まりを変えるときは、2つのスクリプト（`MAC_PLAY_SCRIPT`、`PLAY_SCRIPT`）を一緒に変える。ただし、標準入力の `m4a` とその答え（`m4a yes` か `m4a no`。下の「Windows で m4a を鳴らせない PC」）と、標準出力の `fatal （理由）` は、Windows だけ。`fatal` は、音の後始末に失敗して、プロセスがこのあとすぐに終わる合図で、受けたら、終わるのを待たずに、もう使えないことにする（`usable` が false になり、次に鳴らすときは起動し直す）。ふつうの `failed` では、同じプロセスを使い続ける
- **強制終了しない理由**（#82）：Mac で音を鳴らしている途中のプロセスを SIGKILL で止めると、coreaudiod に、終わったプロセスの音の流れが残る。試し聞きを0.15〜0.3秒おきに続けて切り替えると、それが積み重なって、Mac 全体の音が途切れた。Windows では、止めるたびに PowerShell を起動し直すことになり、1回ごとに CPU を約1.05秒使った（2026-12-13 に測った値）。強制終了するのは、プロセスが固まったときだけ：`stop` に1秒答えないとき、起動しても `ready` が来ないとき（Mac は5秒、Windows は15秒）、m4a を鳴らせるかの答えが5秒届かないとき（Windows だけ。下の「Windows で m4a を鳴らせない PC」）
- **鳴らしている間に `stop` を読む方法**：Mac は、JavaScript for Automation から `ObjC.bindFunction` で `poll(2)` を呼び、読むものがあるかを待たずに確かめる（2026-12-12 に、音を鳴らす部品を偽物にして確かめた。`stop` と書いてから、止まったと答えるまで約4〜6ミリ秒）。Windows は、自分で作った `StreamReader` の `ReadLineAsync()` で次の行を先に頼んでおき、終わったかだけを見る（`[Console]::In` の `ReadLineAsync()` と `Peek()` は、行が来るまで止まる）
- **Windows の WAV の鳴らし方**（#82）：waveOut（winmm.dll）で鳴らし、OS が付ける `WHDR_DONE` の印で鳴り終わりを知る。止めるときは `waveOutReset()` を呼ぶ。`Add-Type` は使わず、`DefineDynamicAssembly` で宣言だけをメモリの上に作る（`csc.exe` を動かさず、ファイルも書かない）。WAV は読み込んで、その写しを鳴らすので、鳴っている途中でも消せる（2026-12-13 に確かめた）。後始末（`waveOutReset()`・`waveOutUnprepareHeader()`・`waveOutClose()`）に失敗したときは、OS がまだメモリを使っているかもしれないので、片付けずに `fatal （関数の名前） （番号）` と書いて、プロセスを終わらせる（次に鳴らすときに起動し直す）
- **Windows の m4a の鳴らし方**（#80）：AivisHub の試し聞きの音声には m4a があり、waveOut では鳴らせないので、同じ再生のプロセスの中で、WinRT の `Windows.Media.Playback.MediaPlayer` で鳴らす。WAV か m4a かは、拡張子ではなく中身（4バイト目からの `ftyp`）で見分ける。`MediaPlayer` は1つを使い回す（1回ごとに作る形と比べて、audiodg.exe のハンドルの増えは1回約28で同じ、鳴り始めるまでは約20〜30ミリ秒速い。2026-12-13 に測った）。鳴り終わりと失敗の知らせは PowerShell 5.1 では受け取れないので、状態を見て知る。音の中身が壊れた m4a は、失敗にもならず、鳴り始めもしないまま止まるので、5秒で `failed` にする（待ち続けると、読み上げの順番待ちのロックを持ったままになる）
- **Windows で m4a を鳴らせない PC**（#80）：N エディションなどで Media Feature Pack がない PC では、m4a を、音声のないもの（「試し聞きなし」）と同じに扱う。見分けるのは再生のプロセスで、`fullvoice` の形の係が起動した直後に `m4a` と聞き、`MFStartup()` が成功し、`MediaPlayer` を作れたら `m4a yes` と答える。N エディションか、`mfplat.dll` があるかでは決めない（Media Feature Pack はあとから足せて、ないときに DLL がないか、関数が失敗を返すかは、Windows の版で違う可能性があるため）。ふだんの読み上げと `voice` の形では聞かない（WAV だけを鳴らすので、Media Foundation に頼らせない）。答えが届くまでは、AivisHub の声の一覧を出さない（`ready` から5秒たっても届かなければ、固まったものとして再生のプロセスを強制終了し、鳴らせないものとして扱い、一覧を出す。プロセスを残すと、固まっている間は、次の試し聞きが WAV でも鳴らないため。次の試し聞きでは、起動し直す）
- **Windows の音の装置が休んだあと**（#82。2026-12-13 に測った値）：音を出さない時間が約10秒以上続くと、装置が休み、次の音が流れ出すまで約0.9〜1.25秒かかる。そのため、再生のプロセスを起動したときと、5秒以上音を出していなかったときは、先に50ミリ秒の無音を `SoundPlayer` の `PlaySync()` で鳴らして起こし、その間も `stop` を見る
- **Windows のスクリプトの渡し方**（#80）：`PLAY_SCRIPT` は、コメントの行（`#` で始まる行）と空の行を除いてから、PowerShell の `-EncodedCommand` に渡す（`withoutComments()`）。コマンド行の上限（32,767 文字）に近づかないようにするため。行をまたぐ文字列は、スクリプトに書かない（中の `#` で始まる行と空の行も消えるため）
- **Windows で使わない鳴らし方**（#82）：`SoundPlayer` の `Play()`（非同期）で鳴らし、WAV の長さで鳴り終わりを見積もる形は使わない。装置が休んだあとは、`played` が約0.9秒早く届いて、次の文が前の文を切った（6回中6回）。装置が起きる途中の `stop` にも、最長で約0.85秒かかった（2026-12-13 に測った）。WPF の `MediaPlayer` は、1回鳴らすごとに audiodg.exe のハンドルが約37増え（`SoundPlayer` は約10）、文と文の間が約370ミリ秒空く（`SoundPlayer` は約90ミリ秒）ので使わない（2026-12-12 に測った）。WAV を `PlaySync()` で鳴らす形は、別のスレッドで動かしても `Stop()` で止まらないので使わない
- **試し聞きの再生のプロセス**：声を選ぶ画面の試し聞きは、先に起動しておいた1つ（`scripts/lib/spare-players.js`）を、画面を閉じるまで使い回す。声（`engine-voice.js`、`os-preview.js` の `RenderedVoice`）は、受け取ったプロセスを終わらせずに返す。ふだんの読み上げは、読むたびに起動し、読み終えたら終わらせる。前の音から1.2〜3秒たつと、OS が音の装置を止めるので、次に鳴らし始めるのに約60ミリ秒よけいにかかる。無音を鳴らして装置をつかんでおけば避けられるが、その間は Mac が自動でスリープしなくなるので、しない
- **続けて押したとき**：前の試し聞きから300ミリ秒のうちに来た試し聞きは、300ミリ秒待ってから鳴らす（`scripts/voice-picker.js` の `BURST_WINDOW_MS`）。「続けて押した」とみなす時間と、待つ時間は、いつも同じにする。待つ時間のほうが短いと、その間の速さで押したときに、1行ごとに鳴り始めては止まる
- **音声の形**：VOICEVOX ENGINE の WAV は 24,000 Hz・モノラル・16bit。Mac の鳴らし方（AVAudioPlayer）で鳴らせることは、音量を 0 にして確かめた（2026-12-03）。Windows では、前の鳴らし方（`SoundPlayer`）で、音の中身を 0 にした WAV と実際の音を、最後まで鳴らせることを確かめた（2026-12-03）。今の鳴らし方（waveOut）でも、音の中身を 0 にした WAV と実際の声で確かめた（2026-12-13。音の装置が休んだあとの1文目も、最後まで聞こえた）。AivisHub の試し聞きの m4a は、Windows の鳴らし方（WinRT の `MediaPlayer`）で、音量を 0 にして確かめた（2026-12-13）

### 読み上げの時間の上限の見積もり

README の「読み上げの時間の上限」にある上限（読み終わるまでの見積もりの2.5倍に30秒を足した時間）の、見積もりの出し方。

- **Mac の見積もり**：倍率ごとの段で測った速さ（101文字の文章を1秒に読む文字数）から見積もります。初期の段（`say -r 253`。0.3.0 までの `260` と同じ段）では、101文字の文章を1秒に7.29文字、本物の返事の要約を1秒に8文字ほどで読むので、段の速さに「8 ÷ 7.29」を掛けて、要約を読むときの速さに直します。初期値では、0.3.0 までと同じ1秒8文字です。400文字の上限は、一番遅い `0.5` と `0.6` で約4分44秒、一番速い `2.0` で約2分3秒です
- **Windows の見積もり**：Rate 3 のときに1秒に8文字とし、Rate が1上がるごとに1.116倍にします（Haruka で測った値）。400文字の上限は、一番遅い `0.5` で約5分31秒、一番速い `2.0` で約2分です
- **エンジンの声の速さの見積もり**：エンジンの初期の声で、speedScale と1秒に読む文字数の対応を測り、表の `voice.measuredSpeeds` に書きます（まおは 0.8 で 5.00文字、1.0 で 6.09文字、1.2 で 7.08文字、1.5 で 8.50文字。ずんだもんは 0.8〜1.5 の 0.1 刻み（0.9 を除く）で、0.8 で 4.73文字、1.0 で 5.91文字、1.4 で 8.27文字、1.5 で 8.89文字）。その間は直線でつないで見積もります。一番遅い測った速さより遅いときは、その値から speedScale に比例して下げ、一番速い測った速さより速いときは、その値で頭打ちにします。どちらも、実際より遅めに見積もる（上限が長くなる）向きです
- **エンジンの声の文と文の間**：速さは文と文の間が 0.1 秒（どちらのエンジンも初期値）のときに測ったもので、間（`VOICE_REPLY_PAUSE`）は見積もりに入れていません。間を長くすると1文あたり「（間 − 0.1）÷ speedScale」秒長くなります（初期の 0.4・速さ 1.4 で約 0.2 秒、一番長い 1.5・一番遅い 0.5 でも 2.8 秒）。上限は見積もりより30秒以上長いので、この分で上限に届くことはありません
- **見積もりの基準**：見積もりは、初期の声（Mac は Kyoko、Windows は Microsoft Haruka Desktop、AivisSpeech はまお（ノーマル）、VOICEVOX はずんだもん（ノーマル））で測った速さを基にしています

### 声を選ぶ画面のライセンスの画面

- **一番下まで読むまで入れない**（2026-12-12 に持ち主と決めた。ウェブの同意画面で、最後まで読むまで「次へ」が押せない作りと同じ）：ターミナルで全文が窓に収まらないときは、一番下まで読むまで Enter で入れない。読む前の Enter は何もしない（1画面進めることもしない）。下の案内は、読む前が `↓ Scroll to the end to agree · Esc to go back`、読んだあと（と収まっているとき）が `Enter to agree and install · Esc to go back`（読む前の文は、初めて使う人に、スクロールすることと、それが同意のためだということを伝える形にした。前の `↓ Read to the end` では伝わりにくいと、2026-12-12 の持ち主の確かめで分かったため）
- **一番下に来たかの決め方**：`ui.scroll` イベントで決める（キー、マウスのホイール、トラックパッドのどれで動かしても起きる）。`await next(e)` が止められずに答えたあとに、`offset + bodyRows >= contentRows` なら「読んだ」の印（`PaneState` の `licenseRead`）を立てる（`reachedEnd()`、`markLicenseRead()`）。キーの回数を数える作りにはしない（ホイールとトラックパッドで動かした分は `ui.key` に来ないため）。人が動かしたとき（`origin` が `person`）だけ見る。一覧を切り替えたときに mod が一番上を見せる `$.ui.scroll` は、切り替える前の中身で測られる可能性があるため
- **収まっているとき**：mod が折り返した全文の行数が、窓の行数（本文に使える行数 `e.props.scroll.bodyRows` から、見出しと空行、知らせ、キーの説明、その下の状態の行を引いたもの）以下なら、はじめから入れられる（`licenseFits()`。全文のないライセンスも、ふつうは収まる）。描くたびに決め直すので、窓が広がって収まったときも入れられる
- **印の持ち方**：そのライセンスの画面にいる間は消さない（取り消しや失敗でライセンスの画面に戻ったときも残す）。ほかの画面から入り直したら消す（`enterView()`）。`licenseRead` はなくてもよい欄にし、ないときは読んでいないことにする（atom の shape の札を変えずに、読み込み直せる）
- **判断は純粋な関数**：一番下か（`reachedEnd()`）、収まっているか（`licenseFits()`）、読んだことにできるか（`hasReadLicense()`）、入れられるか（`canStartInstall()`）は、`hooks/voice-pane-logic.ts` に置く（`ui.scroll` と `ui.key` は `claude plugin test` から本物の行数で起こせないため、node:test で確かめる）
- **Desktop と VS Code は変えない**：「Agree and install」のボタンが全文の一番下にあり、押すには一番下までスクロールするので、もう同じ形になっている
- **Claude Code の版**：`ui.scroll` は変更履歴に書かれておらず、v2.1.339 が書いた型の定義で確かめた（v2.1.337 と v2.1.338 は確かめられない）。そのため、画面に要る版（`PANE_MIN_VERSION`）を v2.1.339 にした

## 画面に出す文

使う人が目にする文（声を選ぶ画面、ターミナルに出す1行、README）の決まり。2026-12-11 と 2026-12-12 に持ち主と決めた（#78、#81）。同じ指摘を繰り返さないために書く。

- **声を選ぶ画面の文は、英語の短い形にする**（2026-12-12 に、持ち主が画面の文を1つずつ見て決めた）
  - 対象：画面の作りの文（欄の見出しの名前、見出しの下の案内、絞り込みの欄とボタン、声の情報の「Size:」「License:」、下の案内、一覧の上の知らせ、状態の行、失敗の行、ボタン）と、画面の外に出る文（ペインの題名、声を決めたあとの知らせ、開けないときの1行。`scripts/voice-fallback.js` の1行は、`TOO_OLD_LINE` と同じ文にそろえる。`skills/voice/SKILL.md` と `skills/fullvoice/SKILL.md` の、フックの結果が届かないときに見せる1行も同じ形にする）
  - 例：`AivisHub voices`、`Run /voice-reply:setup status`、`Filter by name`、`↑↓ to select · Enter to open · Esc to close`、`Loading…`、`Voice: まお (ノーマル)`。Desktop と VS Code では、Esc の所を `‹ Back` にし、ボタンの言葉と案内の言葉を重ねない（`Agree and install · ‹ Back to go back`）
  - 失敗の文は「何が起きたか - 詳しく. 次にすること.」の形にする（例：`✖ Download failed - HTTP 429. Retry in 30s.`、`Voice list: helper stopped. Close and reopen.`）。やり直しは、もう一度 Enter を押せばできるので `try again` と書き、行の中に Enter とは書かない。エンジンが返した理由やネットワークの失敗の理由など、外から来た文はそのまま入れる。声を入れる失敗の「何が起きたか」は画面の `INSTALL_FAILURE_LABELS` が出すので、係（`scripts/hub/installer.js` の message、`scripts/voice-picker.js` の install の error）は「詳しく. 次にすること.」だけを書く
  - AivisHub が 429 を返したら、答えの Retry-After（秒数か HTTP の日付。`scripts/lib/download.js` の `retryAfterSeconds()`）から待つ秒数を出す（`Retry in 30s.`）。分からなければ `Try again later.`
  - 失敗の行の下に足す行（入れた記録を書けなかった、途中のファイルを消せなかった、声の一覧に見つからない）は、`!` の印の黄色（warning）にし、赤の ✖ の失敗の行と見分ける
  - **日本語のまま残すもの**：欄の見出しに添えるかっこの中の言葉（`ENGINE_NOTES`、`OS_NOTES`、`HUB_NOTES`、「使える声がない」、「DL された回数の多い順」）、声の行の右の印（「試し聞きなし」「営利目的では使えない」「条件あり」）、AivisHub の声のスタイルの一覧の「営利目的では使えない」「条件あり (下の要点を守る)」と要点の行と Custom の行（`UNKNOWN_CUSTOM_LINE`）、声とスタイルの名前、ライセンスの画面の見出しと全文、試し聞きで読む文
  - 画面の文は、画面の側（`hooks/voice-pane-logic.ts` の定数と表）に置き、2か所に同じ文を書かない。選んだ声がなくなった知らせの1行だけは、セッションの始めのフックも出すので、係の側（`scripts/voices/lost-voice.js`）で作る

- **状態を表す短い行は、英語の短い形と印にする**：進み具合、終わった、取り消した、失敗した、の行
  - 印は、入れ終えたときが ✔、取り消したときと失敗したときが ✖、途中は回る印（`hooks/voice-pane-logic.ts` の `spinnerFrame()`。エンジンの起動のときと同じ間隔で回す）
  - 回る印は、行の頭に付ける。終わったら消して、文字を左に詰める（印の分の幅を空けておかない）。状態の行（`⠋ Downloading …`）も、欄の見出しで起動や一覧の読み込みの途中に回す印（`⠋ AivisSpeech`。`loadingPrefix()`）も同じ。ターミナルでは、回る印を頭に付ける形が多いため（2026-12-12 に持ち主と決めた）
  - 途中の状態の行は、いつも1行にし、段が進むたびに書き換える（`⠋ Downloading 120 MB / 251 MB` → `⠋ Verifying checksum` → `⠋ Installing to engine (cannot cancel)`）。終わった段を ✔ で残して行を増やさない（行が増えるたびに、ほかの行が動くため）。結果の行も、同じ1行の場所に出す
  - 言葉は、ターミナルでよく見る短い英語にする。例：`⠋ Downloading 120 MB / 251 MB`、`✔ Installed まお (Enter to select)`、`✖ Cancelled`、`✖ Download failed - HTTP 503. Try again later.`
  - 色は、入れ終えたとき（✔ の結果）が緑（success）、取り消したときと失敗したとき（✖）が赤（error）、結果の下に足す行（!）が黄色（warning）、途中の段は薄い字（dim）
  - 色が出ない画面（Desktop、VS Code）でも、✔ と ✖ の印で状態が分かるようにする
  - 状態の行の場所は、ライセンスの画面では一番下のキーの案内のすぐ下（`paneLayout()` の `foot`）。空行は挟まず、notes もその下に続ける。全文を読む → 案内を見て Enter か Esc を押す → その結果がすぐ下に出る、と読む順と起きる順をそろえるため（2026-12-12 に持ち主と決めた）
  - 状態の行は、出ているときだけ描き、場所を空けておかない（見出しの下に空けておいた場所が、Enter の前は穴のように見えたため）。出ている間は、その分だけ全文をスクロールする所が狭くなってよい
  - ほかの画面（入れ終えて移るスタイルの一覧の `✔ Installed …` など）では、見出しのすぐ下の塊に出す。見出し、状態の行、中身（検索欄と一覧の行、ライセンスの全文）の塊の間に、空行を1行ずつ入れる（状態の行がなければ、見出しと中身の間に1行）（`headLines()`）
- **日本語の文では、ダウンロードを「落とす」ではなく「DL」と書く**：例「DL された回数の多い順」「DL の途中のファイル」
- **声を選ぶ画面と、その画面の外に出る文のほかは、#81 で見直す**：`/voice-reply:setup` の文（`scripts/engines/installer.js` の SetupError、`setup-text.js`）、セッションの始めの知らせ、README の「落とす」など。それまでは日本語のままにし、新しく書く文と、直す文にだけ、この決まりを当てる

## 手元で試す

リポジトリを clone したフォルダを、`--plugin-dir` で読み込みます。

```text
claude --plugin-dir ./voice-reply
claude plugin validate ./voice-reply
```

1行目は、インストールせずにプラグインを読み込んで起動します。2行目は、プラグインとマーケットプレイスの設定を検証します。

- **データフォルダ**：`--plugin-dir` で読み込んだときは `~/.claude/plugins/data/voice-reply-inline`、マーケットプレイスから入れたときは `~/.claude/plugins/data/voice-reply-mg1986jp` を使う。`/voice-reply:setup` で試しに入れたエンジンは、`--plugin-dir` のほうの `engines/` に入る
- **`/voice-reply:setup` を試すとき**：`install` は本物の配布物を落とす（AivisSpeech Engine は約 0.22 GB、VOICEVOX ENGINE は約 1.9 GB）。入れ直すときは、`/voice-reply:toggle off` で見張り役のエンジンを止めてから、データフォルダの `engines/（名前）/（版）` を消す
- **自動の起動と停止を試すとき**：`VOICE_REPLY_ENGINE_IDLE_MINUTES=1` で、止めるまでの時間を短くできる。AivisSpeech Engine は起動のたびに AivisHub へ起動の知らせを送るので、試すときは VOICEVOX ENGINE を使う

## テストの流し方

テストは、clone したフォルダの中で流す。`npm test` はテストだけを流し、`npm run test:coverage` はテストを流してカバレッジ（テストで通った行・分岐・関数の割合）も測る。`npm run test:mod` は、声を選ぶ画面の mod のテスト（`hooks/*.test.tsx`）を、本物の Claude Code のテストの道具（`claude plugin test .`）で流す（カバレッジは測らない）。

```text
npm test
npm run test:coverage
npm run test:mod
```

`--` のあとに書いたオプションは、Node に渡る。たとえば、名前で絞って流す、lcov のファイルに書き出す。

```text
npm test -- --test-name-pattern="テストの名前の一部"
npm run test:coverage -- --test-reporter=lcov --test-reporter-destination=（書き出すファイル）
```

- 要るのは Node.js だけ（`npm run test:mod` は、Claude Code も要る）。テストは Node の標準の機能（`node:test` と `node:assert`）だけで書いていて、`package.json` に依存がないので、`npm install` は要らない。
- 声を選ぶ画面の判断（`hooks/voice-pane-logic.ts`）は、`test/voice-pane-logic.test.js` が Node の型を外す機能でそのまま `require` して確かめる（Node 22.18 から既定で動く。`npm test` の Node 24 以上で足りる）。
- 声を選ぶ画面の mod（`hooks/voice-pane.ts`）の動き（描く木、キー、焦点、係に送る命令、画面の状態、会話に出す知らせ）は、`test/voice-pane.test.js` が、偽の Claude Code（`test/fixtures/fake-claude-code.js`）の中で動かして確かめる。カバレッジもここで測り、100%にする。
  - mod は画面の状態をファイルの一番外の変数に持つので、テストごとに URL を変えて読み込み直す。1つのファイルとしてカバレッジを足し合わせるために、Node の `stripTypeScriptTypes()` を使う。試験的な機能なので、流すと `ExperimentalWarning` が1回出る（失敗ではない）。
  - 偽の Claude Code は、要素の使い方の間違い（`Box` や `Text` に渡せない props、`Text` の中の `Box` など）を断らない。それは `npm run test:mod` でだけ見つかるので、mod を変えたら両方を流す。
  - mod が新しく `$` の機能や要素を使うときは、`test/fixtures/fake-claude-code.js` にも足す。
- エンジンを入れる窓（`hooks/setup-pane.ts`、`hooks/setup-pane-logic.ts`）も、同じ形で確かめる。判断は `test/setup-pane-logic.test.js`（拡張子を書かない import を探せるよう、先に偽の Claude Code を読み込む）、mod の動き（窓、焦点とスクロール、Enter、プロンプトの下の 1 行の見張り、`session.start`）は `test/setup-pane.test.js`、本物の Claude Code での要素と `$` の呼び方（会話の知らせの名前、`$.ui.status`）は `hooks/setup-pane.test.tsx`。`setup.js` は起動せず、`$.process.run` の答えとして、テストの偽の `setup.js` が mod の形の答えを返す。
  - `setup-pane.ts` も変数に窓の状態を持つので、偽の Claude Code は、読み込んだ `voice-pane.ts` と同じ `?load=N` を付けて読み直し、カバレッジを 1 つのファイルとして足し合わせる。
  - 偽の Claude Code では、窓は開いている間だけ描く（声を選ぶ画面は、前からのテストに合わせて、いつも描く）。0 ミリ秒でない `$.clock.after`（結果の 1 行を消す）は `pane.later()` で、間隔ごとのタイマーは `pane.tickEvery()` で進める。
- `npm run test:mod` は、mod（`hooks/voice-pane.ts`）を本物の Claude Code の中のテストの道具で動かす。要素の使い方や `$` の呼び方を、本物の Claude Code が断らないことを確かめるために流す（カバレッジには入らない）。係（`scripts/voice-picker.js`）は起動せず、テストが係の代わりに答える。ログインは要らない（ログインしていないホームと設定のフォルダで流して確かめた）。テストの道具から起こせないもの（ui.key、マウスのホイールとトラックパッドのスクロール、mod が `$.ui.focus` で置く焦点）は、`hooks/voice-pane.test.tsx` の頭の説明に書き、`test/voice-pane.test.js` で確かめる（ホイールとトラックパッドは Claude Code が動かすので、動いたあとの `ui.scroll` だけ）。
- `npm test` は、Node.js 24 以上で流す。テストで使う `RegExp.escape` が、24 で入ったため。`npm test` と `npm run test:coverage` は `test/run.js` を呼び、`test/run.js` が `node --test` を起動する。`test/run.js` は、`--` のあとのオプションをテストのファイルの指定（`test/*.test.js`）より前に並べ、ファイルの指定は展開せずに渡して Node に展開させる（Node が展開するのは 21 から）。シェルを通さずに起動するので、Mac と Windows で同じに動く。
- `package.json` のスクリプトは、テストのファイルの指定で終わらせない。npm は `--` のあとの引数をスクリプトの最後に付け足し、Node はファイルの指定より後ろにあるものをオプションとして読まないので、付け足したオプションが何も言われずに無視される（issue #21）。
- ファイルの指定なしの `node --test` は使わない。Node は、場所の指定がないと `test/` の下の `.js` をすべて拾い、`test/fixtures/` の偽物のスクリプトまでテストとして流して失敗する。
- `npm run test:coverage` は、Node.js 26.7 以上で流す。テストが一度も読み込まないファイルも表に出すオプション（`--test-coverage-include-all`）が、26.7.0 で入ったため。
- PR では、GitHub Actions（`.github/workflows/test.yml`）が Mac（`macos-latest`）と Windows（`windows-latest`）で `npm run test:coverage` を流す。Node の版は開発用の PC と同じ 26.13.1 に固定しているので、PC の Node を上げるときは、ワークフローの `node-version` も合わせて上げる。
- `npm run test:mod` は、同じワークフローの「test-voice-pane」のジョブが Linux で流す。Claude Code の版は、声を選ぶ画面に要る一番下の版（`hooks/voice-pane-logic.ts` の `PANE_MIN_VERSION`。今は v2.1.339）に固定し、その版で動くことを確かめる（mod の API とテストの道具が版で変わるため）。`PANE_MIN_VERSION` を上げるときは、手元でその版の `npm run test:mod` が通ることを確かめてから、ワークフローの版も合わせて上げる。手元の新しい版でも `npm run test:mod` を流す。
- プラグイン本体は Node.js 18 以上で動くが、古い版でテストを動かす仕組み（テストのファイルを自分で探して並べ、Node に渡すスクリプトなど）は足さない。テストを流すのは開発する人だけなので、新しい版で流せば足りる。`test/run.js` はオプションの順番を並べ直すだけで、ファイルは Node に探させる。
- Windows の PowerShell から流すときも、`npm test` と `npm run test:coverage` のままで動く。`--` も、引用符で囲まずにそのまま書いてよい（PowerShell 7 で確かめた）。
- 名前で絞ると、当たるテストがないファイルも、ファイルごとに1件と数えられる（たとえば1件に絞ると、テストは1件だけ流れ、`tests` の件数は、テストのファイルの数になる）。
- `--test-reporter` を指定すると、画面の表示（spec）は出なくなる。画面にも出したいときは、`--test-reporter=spec --test-reporter-destination=stdout` も並べる。書き出す先に clone したフォルダの中のパスを書くと、git の追跡していないファイルとして残るので、フォルダの外に書くか、使い終えたら消す。
- 待ち時間を確かめるテストがあるため、終わるまで30秒ほどかかる。すべて通ると、最後に `fail 0` と出る。
- `npm run test:coverage` は、`scripts/` の下のファイルと `hooks/` の下の `.ts`（声を選ぶ画面の mod と判断）ごとに、行・分岐・関数の割合を表で出す。テストが一度も読み込まないファイルも、行 0% で表に出る（分岐と関数は 100% と出るので、行の割合で気づく）。どれか1つでも100%を切ると、テストがすべて通っていても失敗し（終了コード 1）、`ℹ Error: 99.71% line coverage does not meet threshold of 100%.` のように、足りない項目ごとに1行出る。結果はファイルには書き出さない（書き出すときは、上の lcov の例のように `--` のあとで指定する）。
- テストでは本物の声も音も出さない。声を出す子プロセス（`say`、PowerShell、`osascript`）は偽物にし、Mac として動いていることにするテストもあるので、Windows でも Mac 向けの処理まで確かめられる。
- 読み上げエンジン（AivisSpeech Engine、VOICEVOX ENGINE）は、テストの中で動く偽のエンジンを使う。本物のエンジンが動いている PC でも、本物にはつながない。`speak.js` を起動するテストは、データフォルダに OS の声を選んでおく（エンジンの声で読むテストは、声を選ばずに偽のエンジンの URL を渡す）。
- 本物のエンジンと AivisHub につながせない道具（`test/fixtures/no-real-engine.js`）は、`test/run.js` が環境変数 `NODE_OPTIONS` の `--require` で、テストのどのプロセスにも、そこから起動する子プロセスにも読み込ませる（`npm test` と `npm run test:coverage`。テストのファイルで読み込ませない）。
  - 手元の PC の、本物のエンジンのポート（表の `port`）へのつなぎと、AivisHub の本物の場所（`aivis-project.com` とその下のホスト。一覧の API の `api.aivis-project.com`、試し聞きの音声の `assets.aivis-project.com` など）へのつなぎは、つながずに失敗させ（ECONNREFUSED）、つなごうとした先とプロセス（スクリプトの名前と pid）を、`test/run.js` が一時フォルダに作る記録（環境変数 `REAL_ENGINE_LOG`）に書く。
  - `test/run.js` は、テストが終わったら記録を読み、何か書かれていれば、テストがすべて通っていても、記録を出して失敗する（終了コード 1）。
  - 子プロセスを起動するテストは、環境変数を `process.env` から作る（`h.envWithoutVoiceReply()`）。一から作ると、`NODE_OPTIONS` と記録の場所が子プロセスに届かず、道具が入らない。
  - `node --test` を直に流すと、道具は入らない。1つのテストだけ流すときも、`npm test -- --test-name-pattern=…` で流す。
  - CI の real-engine のジョブ（`.github/scripts/real-engine/check.js` を直に動かす）は、`test/run.js` を通らないので、本物のエンジンにつなぐ。
  - 道具が止めること（と、止めない行き先は止めないこと）は、`test/no-real-engine.test.js` で確かめる。子の node に、どこにもつながせない偽物（`test/fixtures/connect-stub.js`）を先に読み込ませるので、道具が止め損なっても、外にはつながない。
  - 偽のサーバー（偽のエンジン、偽の GitHub、偽の GitHub の API、偽の AivisHub）は、`test/fixtures/engine-ports.js` の `listenOutsideEnginePorts()` で待ち受ける（`listen(0)` を直に書かない）。OS が選ぶポートの範囲（Mac と Windows では 49152〜65535）に表のポート（VOICEVOX ENGINE の 50021）が入り、そこで待ち受けると、道具が偽物へのつなぎまで止めるため（2026-12-11 に CI で2回落ちた。issue #74）。避けるポートは、道具が止めるポートと同じ一覧（`engine-ports.js` の `ENGINE_PORTS`）。`test/engine-ports.test.js` が、`test` と `.github` の下に、この道具のほかの `listen(0)` がないことを確かめる。
- `/voice-reply:fullvoice` のテストは、本物の AivisHub に何も送らない。AivisHub の一覧と試し聞きの音声は、偽の AivisHub（`test/fixtures/fake-aivishub.js`）から取る。`scripts/hub/` のテストは、偽の AivisHub の URL を直に渡す。係（`voice-picker.js`）を起動するテストは、fetch の行き先を差し替え（`test/fixtures/route-fetch.js`）、一覧の API（`https://api.aivis-project.com`）と試し聞きの音声（`https://assets.aivis-project.com`）への要求を、偽の AivisHub に届ける。
- `/voice-reply:setup` のテストは、本物の GitHub やエンジンにつながず、何も落とさない。fetch の行き先を差し替え（`test/fixtures/route-fetch.js`）、GitHub への要求は偽の GitHub（`test/fixtures/fake-github.js`）に、エンジンのポートへの要求は偽のエンジンに届け、それ以外の行き先は、どこにもつながずに、つながらない例外にする。tar とエンジンは偽の子プロセスにする。フック（`setup.js`）と入れる処理（`setup-worker.js`）は、偽の PC（`test/fixtures/fake-setup.js`。OS、CPU、ディスクの空き、メモリ、tar --version を決める）の上で起動する。
- 入れる処理の待ち時間の上限（落とす途中で何も届かない60秒、展開の30分、起動の10分、止めるときの15秒）は、`t.mock.timers` で進める。
- PC に `VOICE_REPLY_*` や `AI_NAME` の環境変数を設定していても、テストはそれを受け継がない（テストに要る値だけを使う）。
- 作業の場所のテストのうち、本物の PC の決め方で確かめるもの（`speak.js` と `touched-files.js` のテストの一部）は、ホームの下の、ないパス（`~/voice-reply-test-place/notes/a.md`）を触ったことにする。ファイルは作らない。ホームそのものが git のリポジトリの PC では、場所がホームになって数えないため、これらのテストは落ちる。

## カバレッジ

- 測るのは、`scripts/` の下のファイルと `hooks/` の下の `.ts`（`package.json` の `test:coverage` の `--test-coverage-include`）。測る対象に入っていないファイルは、テストが1つもなくても100%のまま通ってしまうので、`test/measured-files.test.js` が、リポジトリのプログラムのファイル（`.js`、`.ts`、`.tsx`、`.jsx` など）のどれもが、測る対象か、測らないファイルの一覧（そのテストの `NOT_MEASURED`。わけも書く）に入っていることを確かめる。
  - 落ちたら、新しいファイルを測る対象に入る形で置く。`hooks/` の下は、JSX を使わない `.ts` で書く（Node は `.tsx` と `.jsx` を読めず、測る対象に入れても、何も言わずに飛ばす）。`scripts/` の下では、`test-` で始まる名前、`.test.js` などで終わる名前、`test` というフォルダも使わない（Node がテストとみなして飛ばす）。
  - `.github/scripts/` は、利用者に届くプラグインのコードではないので、測らないと決めている。
- PR を作る前に、手元の PC で `npm run test:coverage` を流し、`scripts/` と `hooks/` の `.ts` の行・分岐・関数がすべて100%であることを確かめる。100%を切ったまま PR を作らない。PR を作ったあとの push も、100%を確かめてから行う（PR への push で、GitHub Actions のチェックが動くため）。
- 差分の合意を取る段階（プロダクトコードだけを先に push して、合意のあとでテストを書くとき）では、カバレッジが100%を切ったままブランチを push してよい。PR を作る前には100%にする。
- Mac と Windows の両方の確かめは、GitHub Actions に任せる（分岐の数え方が OS で変わるため、片方だけでは足りない）。チェック「test-coverage (mac)」「test-coverage (windows)」「test-voice-pane」（`npm run test:mod`）がすべて通らないと、main に merge できない（main のルールセット）。もう1台の PC で流し直さなくてよい。
- チェックが落ちたら、Actions のログで落ちたテストか足りないカバレッジを見て直す。ルールセットを止めて merge しない。
- ジョブに「The job was not acquired by Runner of type hosted even after multiple attempts」と出て、ステップが1つも流れずに落ちたときは、マシンが空かなかっただけなので、`gh run rerun （実行の id） --failed` で落ちたジョブだけを流し直す。
- PR の「何を確かめたか」には、手元で流した OS の全体のカバレッジ（行・分岐・関数）と、Actions の両方のチェックが通ったことを書く。
- ワークフローのジョブの名前を変えるときは、ルールセットの必須のチェックの名前も合わせて変える。test と real-engine のジョブの名前か matrix を変えるときは、自動の PR の merge が待つチェックの名前（`.github/scripts/engine-update/auto-merge.js` の `REQUIRED_CHECKS`）も合わせて変える（変えないと、自動の PR が、ないチェックを待ったまま merge されない）。
- 起こりえない分岐は、プロダクトコードから消す。`node:coverage ignore` は使わない。

## 本物のエンジンの確かめ（`.github/workflows/real-engine.yml`）

偽のエンジンのテスト（`npm test`）とは別に、本物のエンジンを落として入れ、起動して読ませて確かめる（issue #50）。エンジンの版を上げるときに、新しい版で本当に読めるかを確かめるため。

- **確かめること**：`catalog.js` の2つのエンジンの表の版を、次の7つの段で確かめる（中身は `.github/scripts/real-engine/check.js`）
  1. 入れる：フック（`setup.js`）に「（名前） install」を渡し、setup と同じ流れで、落とす、sha256 で照らす、展開する、起動して確かめる、止める（`engines/installer.js`）
  2. 入れる処理が止めたエンジンの、プロセスとポートが残っていないか（2-1）。展開したもの（エンジンのフォルダ）の大きさと一番長いパスを測り、展開後の大きさが表の `sizes.extracted` を、入れている途中に一番多く使う量（その OS の配布物の大きさの合計 ＋ 展開後の大きさ）が表の `freeSpace` を、一番長いパスが表の `longestPath` を超えていないか（2-2。`sizes.extracted` は「約 2.3 GB」の形なので、測った大きさを同じ桁に丸めて比べる）
  3. 起動する（`engines/launched-engine.js`）
  4. `/version` が表の版か、`/engine_manifest` の uuid が表の uuid か、`/speakers` に表の初期の声（`voice.defaultStyleId`）があるか。`/speakers` の人数とスタイル数を数え、表の `voices` の文と違えば `::warning` を出す（失敗にはしない）。比べる値は `voices` の文の「（数） 人・（数） スタイル」か「初期の声（名前、名前）」から読むので、`voices` を書き換えるときは、この形を残す（どちらの形もなければ比べない）
  5. `/initialize_speaker` が通るか（`engine-voice.js` の `preload()`）
  6. 初期の声で1文を読ませ（`engine-voice.js` の `speak()`）、WAV の形（PCM・16ビット、サンプリング周波数とチャンネルが `/audio_query` の答えと同じか、長さ）を確かめる。音は鳴らさない（差し替えるのは `lib/wav-player.js` の `createWavPlayer` だけ）
  7. 止めて、プロセスとポートが残っていないか
- **実行環境**：Mac（`macos-latest`）、Windows（`windows-latest`）、Mac の Intel 向けの配布物（`darwin-x64`）の3つと、2つのエンジンの組み合わせで、6つのジョブ。GitHub の用意する Mac は Apple シリコンなので、Mac のジョブは arm64 の配布物を確かめる。Intel 向けの配布物は、Intel の Mac を使う人が落とすので、Apple シリコンの Mac で x64 の Node から Rosetta で動かして確かめる（壊れた配布物や起動できない版は見つけられるが、Intel の CPU でだけ起きる不具合は見つけられない。2026-12-05 に持ち主と決めた）
- **いつ動くか**：`scripts/engines/catalog.js` を変えた PR（engine-update が作る自動の PR を含む。「エンジンの新しい版の見つけ方」を参照）と、手で動かしたとき（`workflow_dispatch`）
- **手で動かす**：GitHub の Actions の画面で「real-engine」を選び、「Run workflow」でブランチを選んで動かす。ターミナルからは `gh workflow run real-engine.yml --ref （ブランチ）`。手で動かせるのは、このワークフローが main にあるときだけ（GitHub の決まり）
- **必須のチェックに入れていない理由**：`catalog.js` を変えた PR でだけ動くので、必須のチェックにすると、`catalog.js` を変えない PR が、このチェックを待ったまま（Expected のまま）merge できなくなるため。エンジンの版を上げる PR では、このチェックの6つのジョブが通ったことを確かめてから merge する（engine-update の自動の PR は、engine-update-merge のワークフローが確かめて merge する。「自動の PR の merge」を参照）
- **外に送るもの**：AivisSpeech Engine は、動いている間、AivisHub へ動作の記録を送り（送るのは、起動時、動作中の1時間ごと、停止時、起動に失敗したとき。中身は、インストール ID、OS・CPU・GPU の名称、メモリ容量、動作時間、音声を作成した回数で、読み上げた文章は送らない。起動に失敗したときは、エラーの詳細（ファイルの場所が含まれることがある）も送る。1.3.1 のソースの `voicevox_engine/utility/aivishub_client.py` で確かめた）、初めての起動で、初期の声（約 0.51 GB）を AivisHub から、文章の解析に使うモデル（約 0.8 GB）を Hugging Face から落とす。1つのジョブで2回起動する（入れる処理の確かめと、3の段）。実行環境からこれらを送り、落としてよいことは、2026-12-05 に持ち主と決めた
- **cache は使わない**：エンジンの版を上げる PR では、配布物もモデルも新しいので、cache は当たらないため（2026-12-05 に持ち主と決めた）
- **かかる時間**：2026-12-05 に測ったときは、ジョブ1つが1分〜4分だった（一番長いのは、Rosetta の AivisSpeech Engine で3分45秒。時間の多くは、VOICEVOX ENGINE の約 1.9 GB を落とすところ）。ジョブの上限は35分
- **起動を待つ上限**：入れる処理（1）と3の段は、どちらも `installer.js` の `START_TIMEOUT_MS`（10分）まで、エンジンが `/version` に応答するのを待つ（`check.js` は、この値を読み込んで使う）。利用者が入れるときも同じ10分。上限なので、早く応答すればそこで先に進む。2026-12-11 に、Windows の AivisSpeech Engine で、初めての起動の BERT の読み込みに約4分かかって、前の上限の5分を超えて落ち、流し直しても292秒かかったため、5分から10分にした（issue #74。環境変数で CI だけ延ばすことはしない。プラグインのコードが環境変数を読むと、利用者が `settings.json` の `env` に書いたときにも効いてしまい、不要な設定が増えるため）
- **通らなかったとき**：ログの `::error` の見出しに、通らなかった段の名前が出る。ログの終わりに、`state.json`、`engine.log`（エンジンの標準エラー出力。標準出力は、読んだ文章の入ったアクセスログが出るので、`launched-engine.js` が捨てている）、エンジンが自分で書くログ（表の `logFiles`）も出す。段ごとにかかった時間と、測った値（展開後の大きさ、入れている途中に要る空き、一番長いパス、人数とスタイル数）は、ログの終わりとジョブの概要に出る
- **起動にかかった秒数**：入れる処理が起動したエンジン（1-3）と、3の段で起動したエンジンの、起動から `/version` が応答するまでの秒数（応答を観測できなかったときは、段の終わりまでの秒数）を、通っても落ちても、待ち終えたところと、ログの終わりと、ジョブの概要に出す。1-3 は、`check.js` が入れる処理とは別に `/version` を問い合わせて測るので、問い合わせの合間に応答して止まったのを見逃すことがある。見逃したまま入れ終えた（done）ときは「応答した時刻は分からない」と出す。入れる処理が応答を確かめたあとに落ちた（`/speakers` の確かめなど）ときは見分けられないので、「応答しなかった」とは言い切らず、「応答を観測できなかった」と出す。この表示で、通ったか落ちたかは決めない
- **スクリプトの場所**：`.github/scripts/real-engine/` に置く。カバレッジ100%の決まりには入らない（プラグインのコードを読み込んで使うだけで、フックからは呼ばず、利用者に届くコードではないため。「カバレッジ」を参照）

## エンジンの新しい版の見つけ方（`.github/workflows/engine-update.yml`）

2つのエンジンの公式の GitHub のリリースに、表（`catalog.js`）の版より新しい版が出ていないかを決まった時刻に確かめ、出ていれば、表と README を書き換えた PR を自動で作る（issue #51。決め方は、issue #51 の「決めたこと」で 2026-12-06 に持ち主と決め、決めたこと 3 を 2026-12-07 に書き換えた）。PR では、プラグインの版（`.claude-plugin/plugin.json`）の3つ目の数も1つ上げる（issue #52）。PR では、本物のエンジンの確かめ（real-engine）、test-coverage、test-voice-pane が動き、すべて通れば、engine-update-merge のワークフローが自動で merge する（「自動の PR の merge」を参照）。

- **いつ動くか**：毎週月曜の朝5時17分（日本時間。cron の `timezone` に `Asia/Tokyo` を書く）と、手で動かしたとき（`workflow_dispatch`）。月曜にするのは、何かあっても週末に持ち越さないため。17分にするのは、GitHub の決まった時刻の実行が毎時0分に混み、遅れたり取りこぼされたりするため（GitHub の文書の "High load times include the start of every hour."）
- **版の選び方**：下書きとプレリリースを除き、タグが `数字.数字.数字` のものの中で、版の数字が一番大きいものを選ぶ（`/releases/latest` と一覧の並びには頼らない）。出てからの日数は待たず、表の版より新しければ、次の実行ですぐ取り込む（2026-12-07 に持ち主が決めた。待つ日数は裏付けのない目安で、それより短い間隔で版が出続けると、ずっと取り込めなくなるため。壊れた版は、PR で動く real-engine で止まる）。候補より後に、タグが `数字.数字.数字` でない正式なリリースが出ていれば、ログに `::warning` を出す（タグの付け方が変わったことに気づくため）
- **書き換えるもの**：`catalog.js` のそのエンジンの版、OS と CPU ごとの配布物の名前・大きさ・sha256（GitHub の API が返す `digest`。落として計算した値との照らし合わせは real-engine が行う）、`sizes.download`（OS と CPU ごとの配布物の合計のうち一番大きいものを、今の文と同じ小数の桁で書く）。README の版の表の行と、手で起動するコマンドの例（Mac と Windows）の版。`plugin.json` のプラグインの版の3つ目の数を1つ上げる（PR を作るときの親のコミットの版から。merge すると、使う人のプラグインの更新で届く。merge のあとに上げると確かめがもう一度動くので、PR を作るときに同じコミットに入れる）。書き換えたあとで `catalog.js` を読み込み、ほかの値が変わっていないかを確かめる。`plugin.json` は、版の行だけを置き換え、ほかの値が変わっていないかを確かめる
- **書き換えないもの**：展開しないと分からない値（`root`、`longestPath`、`sizes.extracted`、`freeSpace`）、起動して測る値（`memory`、`measuredSpeeds`、`firstRun`、`voices`）、`minOs`、記録の行（「1.3.0 で測った値」など）。real-engine で表の値を超えたものがあれば、自動の PR に手でコミットを足して直す。`sizes.download` が変わったときは、README で前の大きさが出てくる行を、PR の本文に出す（README のほかの文は書き換えないため）
- **PR を作るとき**：知らせる理由がないとき。配布物の分ける数（`.7z.txt` に並ぶファイルの数）だけが変わったときと、VOICEVOX ENGINE にキャラクターが増えたとき（リリースノートの「キャラクター「…」を追加」「「…」の「…」スタイルを追加」の行）も PR を作り、本文に書く（声が増えたときは、該当の行を引用し、人数とスタイル数は real-engine が出すと書く）
- **知らせるとき（PR を作らない）**：配布物の名前の形が変わった（`.7z.txt` がない、並ぶ名前が `.001` から続く番号でない、並んだ配布物がない）、sha256 が取れない（`digest` が `sha256:` でない）、配布物の大きさの合計が今の版より25%を超えて増えた（`freeSpace` の余裕を超えるおそれ）、リリースノートにライセンスやクレジットに関わる言葉がある（`ライセンス|license|利用規約|規約|クレジット|credit|著作権|copyright|ACML|商用`。「by @」が付く PR の一覧の行は外して当てる）
- **知らせ方**：issue を、ワークフローの `GITHUB_TOKEN`（`issues: write`）で立てる。本文の最後に見えない印（`<!-- engine-update-notice: （エンジン名） （版） -->`）を入れ、立てる前に、ラベル `engine-update` の付いた issue を、開いているものと閉じたものの両方で探し、同じ印があれば立てない。取り込まないと決めたら、その issue を閉じれば、同じ版ではもう立てない
- **重ね防ぎ**：同じ版の PR（開いているものも閉じたものも）があれば、PR を作らない。同じ版のブランチだけが残っていれば（前の実行で、ブランチを作ったあとに PR を作るのに失敗したとき）、そのブランチを新しいコミットに付け替えて（作り直して）PR を作る（残っていたブランチの中身は使わない。止まったままにしないため）。同じエンジンの古い版の自動の PR が開いていれば、新しい PR を作ったあとで、新しい PR を案内する文を付けて閉じる。閉じるのに失敗したときは、次の実行で、開いている同じ版の PR を案内して閉じ直す（同じ版の PR が閉じていれば、取り込まないと決めたので触らない）。PR はエンジンごとに分ける（片方が通らなくても、もう片方を止めないため）
- **自動の PR の目印**（自動の merge も使う）：ブランチの名前 `engine-update/（エンジン名）-（版）`、ラベル `engine-update`、本文の最後の印（`<!-- engine-update-pr: （エンジン名） （版） -->`）。タイトルは「エンジンの表の（表示名）を（今の版）から（新しい版）に上げる」、コミットは `chore: エンジンの表の（表示名）を（新しい版）に上げ、プラグインの版を（上げた版）にする`。PR とコミットは App の名前（`mg1986jp-workflow-bot[bot]`）で出る
- **自動の PR は1つずつ出す**（issue #52）：ほかのエンジンの自動の PR（このリポジトリのブランチで、名前が `engine-update/` で始まるもの）が開いているときと、同じ実行で表の先のエンジンの PR を作ると決めたときは、PR を作らずに待つ（ログとジョブの概要に、待つわけを出す）。どの PR もプラグインの版を、親のコミットの版の3つ目の数を1つ上げた版にするので、2つ開くと同じ版になり、あとから merge した PR の変更が、版を上げずに出てしまうため（README の版の表の隣り合う行も、ぶつかる）。先の PR が merge されると、engine-update-merge が engine-update を動かし、待っていたエンジンの PR を、merge したあとの main から作る。先の PR を閉じたとき（取り込まないとき）は、次の決まった時刻に作る（すぐ作りたいときは、手で動かす）。先の PR の確かめが落ちて、開いたままのときも待つ（落ちた PR には、落ちたチェックのコメントが出るので、直して merge されるか、閉じるまで止まる。2026-12-07 に持ち主と決めた）
- **鍵**：PR は GitHub App「mg1986jp-workflow-bot」のトークンで作る（`actions/create-github-app-token`。リポジトリの Secrets の `CLIENT_ID`（App の設定ページの General にある Client ID。`Iv` で始まる文字で、App の番号（App ID）ではない）と `CLIENT_PRIVATE_KEY`（App の鍵の `.pem` の中身）。トークンの権限は `contents: write` と `pull-requests: write` に絞る）。`GITHUB_TOKEN` で作った PR では、確かめのワークフローが承認待ちになり、`workflow_dispatch` で動かしても必須のチェックとして数えられないため。App のトークンは、PR を作るか、古い版の PR を閉じるときだけ作る。App の鍵を使うのはこのワークフローだけで、PR で動く test と real-engine には渡さない。ワークフローの `GITHUB_TOKEN` の権限は `contents: read` と `issues: write` だけ
- **PR のコミットの親**：ワークフローが動いたコミット（`GITHUB_SHA`）。そのコミットの `catalog.js` と README を書き換え、Git の API でコミットしてブランチを作る（main の今の先頭を親にすると、決めたあとで main に入った変更を、書き換えたファイルで消してしまうため）
- **手で動かす**：GitHub の Actions の画面で「engine-update」を選び、「Run workflow」で動かす。ターミナルからは `gh workflow run engine-update.yml`。手で動かせるのは、このワークフローが main にあるときだけ（GitHub の決まり）。PR と issue を作るのは、決まった時刻と、main で「試し」を外して動かしたときだけ（ほかのブランチで動かしたときは、試しと同じ）
- **試し（dry-run）**：「Run workflow」で「試し」にチェックを入れる（ターミナルからは `gh workflow run engine-update.yml -f dry-run=true`）。決める段だけが動き、エンジンごとに決めた結果と、PR を作るエンジンは書き換える `catalog.js`、README、`plugin.json` の差分を、ログとジョブの概要に出す。PR も issue も作らず、App のトークンも作らない
- **手元で試す**：`GITHUB_REPOSITORY=mg1986jp/claude-voice-reply GITHUB_SHA=$(git rev-parse HEAD) BASE_BRANCH=main GITHUB_TOKEN=$(gh auth token) node .github/scripts/engine-update/check-updates.js decide --plan （書き出すファイル）`。GitHub は読むだけで、何も作らない（`apply` は手元では流さない）
- **公開リポジトリで止まること**：公開リポジトリでは、60日リポジトリに動きがないと、決まった時刻の実行を GitHub が止める（GitHub の文書。何が「動き」に入るかは書かれていない）。エンジンのリリースの間隔は60日を大きく超えることがある（1.2.0 から 1.3.0 は213日）ので、実際に起こりうる。止まったら、Actions の画面で「engine-update」を選び、「Enable workflow」を押す（ターミナルからは `gh workflow enable engine-update.yml`）
- **失敗したとき**：決まった時刻の実行が失敗すると、このワークフローのファイルの cron を最後に変えた人に、GitHub が知らせる。ログの `::error` に、決められなかったエンジンや、作るのに失敗したエンジンと理由が出る。1つのエンジンで決められなくても、作るのに失敗しても、もう1つのエンジンの PR と知らせは作る。App のトークンがなくても、`GITHUB_TOKEN` で立てられる知らせは立てる（どれも、ジョブは失敗のまま終わる）
- **スクリプトの場所**：`.github/scripts/engine-update/` に置く（入り口は `check-updates.js`、決め方は `decide.js`、作り方は `apply.js`、配布物の照らし方は `asset-plan.js`、リリースノートの照らし方は `notes.js`、版の選び方は `releases.js`、書き換えは `rewrite.js`、文と目印は `text.js`、API は `github.js`。自動の PR の merge は `auto-merge.js` で、「自動の PR の merge」を参照）。依存は足さない。判断の部分は `test/engine-update.test.js` で確かめる（`npm test` で流れる。偽の GitHub の API は `test/fixtures/fake-github-api.js`）。利用者に届くコードではないので、カバレッジ100%の決まりには入らない（「カバレッジ」を参照）

## 自動の PR の merge（`.github/workflows/engine-update-merge.yml`）

engine-update が作った自動の PR を、確かめがすべて通ったら、持ち主を待たずに merge する（issue #52。決め方は、issue #52 の「決めたこと」で持ち主と決めた。merge したあとですぐ engine-update を動かすことと、先の自動の PR が落ちたまま開いているときも待つことは、2026-12-07 に持ち主と決めた）。CodeRabbit の見直しは待たない。

- **merge する PR**：次のすべてに当てはまる PR だけ。ほかの PR は、確かめが通っても merge しない
  - `mg1986jp-workflow-bot[bot]`（engine-update が PR を作る App）が作った
  - ラベル `engine-update` が付いている
  - ブランチの名前が `engine-update/` で始まり、ブランチがこのリポジトリにある（フォークの PR でない）
  - main に入れる
- **merge する条件**：PR の今の先頭のコミットで、次の9つのチェック（GitHub Actions のもの）がすべて終わって成功し、PR のプラグインの版（`plugin.json`）が main のプラグインの版より新しいとき
  - test-coverage の2つ：`test-coverage (mac)`、`test-coverage (windows)`
  - 声を選ぶ画面のテスト：`test-voice-pane`
  - real-engine の6つ：`real-engine (mac, aivisspeech)`、`real-engine (mac, voicevox)`、`real-engine (windows, aivisspeech)`、`real-engine (windows, voicevox)`、`real-engine (mac-x64, aivisspeech)`、`real-engine (mac-x64, voicevox)`
  - real-engine は main の必須のチェックに入れていないので（「本物のエンジンの確かめ」を参照）、このワークフローが自分で確かめる。同じ名前のチェックが2つ以上あれば（ジョブを動かし直したとき）、あとのものを見る
  - プラグインの版を比べるのは、PR を作ったあとで、ほかの PR で main のプラグインの版が上がったときに、同じ版のまま merge しないため（merge すると、その版を入れている人のプラグインの更新に、この変更が届かない）
- **いつ動くか**：test と real-engine のワークフローが終わるたびに（`workflow_run` の `completed`。確かめが動いたブランチの名前が `engine-update/` で始まるときだけ）。2つは別のワークフローで、終わる順は決まらないので、どちらが終わったときも9つのチェックを読み直し、1つでも終わっていなければ何もしない（もう片方が終わったときに、また動く）。終わった確かめのコミットが PR の今の先頭でなければ、何もしない（今の先頭の確かめが終わったときに、また動く）。同じブランチについて2つ同時には動かない（`concurrency`）
- **merge の仕方**：GitHub App「mg1986jp-workflow-bot」のトークンで、merge コミットの方法で merge する（main のルールセットが merge コミットだけを許す）。確かめた先頭のコミットを `sha` に付けるので、確かめたあとで先頭が変わっていれば、GitHub が断る（409。そのときは何もせず、新しい先頭の確かめが終わるのを待つ）。merge したらブランチを消す（リポジトリの「merge したらブランチを消す」の設定は切ってあるため）。そのあとで engine-update を動かす（`workflow_dispatch`。待っていたほかのエンジンの PR を作るため。「エンジンの新しい版の見つけ方」の「自動の PR は1つずつ出す」を参照）
- **merge しないとき**：どれかのチェックが落ちた（9つがすべて終わったあとで、成功でないものがある）とき、プラグインの版が main の版より新しくないとき、merge が断られた（main とぶつかっているなど）ときは、merge せず、わけを PR にコメントで書く（落ちたときは、落ちたチェックと結果とジョブへのリンク）。コメントの最後に見えない印（`<!-- engine-update-merge: （先頭のコミット） -->`）を入れ、同じ先頭のコミットについては1回だけ書く。PR は開いたままにする
- **merge しなかった PR の直し方**：直すコミットを PR に足す（確かめがまた動き、すべて通れば merge する）。一時的な失敗なら、Actions の画面で落ちたジョブを動かし直す（「Re-run failed jobs」。通れば merge する）。取り込まないときは、PR を閉じる（閉じても、同じ版の PR があるので、engine-update は作り直さない）
- **鍵とトークン**：App のトークンは、merge すると決めたときだけ作る（権限は engine-update と同じく `contents: write` と `pull-requests: write`）。ワークフローの `GITHUB_TOKEN` の権限は、`contents: read`、`checks: read`、`pull-requests: write`（コメントを書く）、`actions: write`（engine-update を動かす）だけ。`GITHUB_TOKEN` で動かした `workflow_dispatch` は、ほかのイベントと違い、ワークフローを動かす（GitHub の決まり）
- **PR のコードは動かさない**：`workflow_run` で動くワークフローは、PR のブランチではなく main のファイルが動き、Secrets を使える。そのため、PR のコードは取り出さず、PR とチェックの結果と `plugin.json` を API で読むだけにする。PR の番号やブランチの名前は、`run:` に式で埋め込まない
- **main にあるときだけ動く**：`workflow_run` のワークフローは、ファイルが既定のブランチにあるときだけ動く（GitHub の決まり）。このワークフローを変える PR では、このワークフローは動かない（変えたものが動くのは、merge したあと）
- **失敗したとき**：ログの `::error` に、merge できなかったわけ、ブランチを消せなかったわけ、engine-update を動かせなかったわけが出る。ブランチを消せなかったときは手で消す。engine-update を動かせなかったときは、待っていたエンジンの PR は次の決まった時刻に作る（すぐ作りたいときは、手で動かす）
- **スクリプトの場所**：`.github/scripts/engine-update/auto-merge.js`（入り口は `node .github/scripts/engine-update/auto-merge.js check|merge`。文と印は `text.js`、API は `github.js` を engine-update と共に使う）。判断の部分は `test/engine-update-merge.test.js` で確かめる。利用者に届くコードではないので、カバレッジ100%の決まりには入らない（「カバレッジ」を参照）
