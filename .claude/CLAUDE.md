# voice-reply の開発の決まり

## 仕組み

フックを4つ使います（`hooks/hooks.json`）。

| フック | スクリプト | 役割 |
| :- | :- | :- |
| SessionStart | `scripts/session-start.js` | 要約の指示（`prompts/speak.md`）を Claude に渡す。新しいセッション、再開、`/clear`、圧縮のたびに動く |
| UserPromptExpansion | `scripts/toggle.js` | `/voice-reply:toggle` を受けて、オン・オフを切り替える |
| PostToolUse | `scripts/record-touched-file.js` | Read・Edit・Write・NotebookEdit で扱ったファイルのパスを書き留める（バックグラウンドで動く。matcher でこの4つに絞る） |
| Stop | `scripts/speak.js` | 返事を読み上げる（バックグラウンドで動く）。読む前に、書き留めたファイルから作業の場所を決める |

| ファイル・フォルダ | 内容 |
| :- | :- |
| `prompts/` | Claude への指示。`speak.md` は要約の指示（セッションの始めと、オンにしたときに渡す）、`no-speak.md` は要約は付けなくてよいという指示（オフにしたときと、オンにしたがこの OS に対応する声がないときに渡す）。指示を直すときは、ここのファイルだけを直します。フックがしたことを知らせる文（切り替えた、切り替えられなかった など）は、スクリプトに書きます |
| `scripts/lib/` | 読む文章を作る処理、文に分ける処理（`sentences.js`）、WAV を鳴らす処理（`wav-player.js`）、OS の声の速さの倍率を読む処理（`os-speed.js`）、頭で名乗る文を組み立てる処理（`ai-name.js`）、排他制御（差し替え・順番待ち）、読み上げの時間の上限、オン・オフの状態など |
| `scripts/lib/work-place.js`、`place-reading.js`、`touched-files.js` | 作業の場所を読む処理。`work-place.js` は触ったファイルから場所を決め、`place-reading.js` は場所を読む文字に直す（どちらも OS に依存せず、パスの扱いとファイルを調べる処理を引数で受け取るので、テストでは偽のパスで確かめる）。`touched-files.js` は書き留めの書き足しと取り出し、最後に分かった場所の保存をする |
| `scripts/lib/terminal-copy-watcher.js` | 読み上げの間だけ、ターミナルでのコピーを見張る処理（Mac は `osascript`、Windows は Windows PowerShell の子プロセスで見張る）。ターミナルとして扱うアプリの一覧（`TERMINAL_APPS`）もここに置きます。アプリを足すときは、この一覧だけを直します |
| `scripts/voices/` | 声ごとの読み上げ処理（`mac-say.js`、`windows-sapi.js`、`aivisspeech.js`）と、倍率から OS の声の速さ（`say -r` の値、Rate）を引く表、速さの設定から1秒に読む文字数を見積もる処理。どの声で読むかは `index.js` で決めます。声を足すときは、ここにファイルを足して `index.js` で選べるようにします。1秒に読む文字数（`charsPerSecond()`）を持たない声では、時間の上限を設けません |
| `skills/toggle/` | `/voice-reply:toggle` コマンド |

### AivisSpeech の音の鳴らし方

- **音の鳴らし方**：音を鳴らすプロセス（Mac は `osascript`、Windows は Windows PowerShell）を1つ起動したままにして、文の音声を順に鳴らします。文ごとにプロセスを起動すると、そのたびに準備の時間がかかり、文と文の間が空くためです

### 読み上げの時間の上限の見積もり

README の「読み上げの時間の上限」にある上限（読み終わるまでの見積もりの2.5倍に30秒を足した時間）の、見積もりの出し方。

- **Mac の見積もり**：倍率ごとの段で測った速さ（101文字の文章を1秒に読む文字数）から見積もります。初期の段（`say -r 253`。0.3.0 までの `260` と同じ段）では、101文字の文章を1秒に7.29文字、本物の返事の要約を1秒に8文字ほどで読むので、段の速さに「8 ÷ 7.29」を掛けて、要約を読むときの速さに直します。初期値では、0.3.0 までと同じ1秒8文字です。400文字の上限は、一番遅い `0.5` と `0.6` で約4分44秒、一番速い `2.0` で約2分3秒です
- **Windows の見積もり**：Rate 3 のときに1秒に8文字とし、Rate が1上がるごとに1.116倍にします（Haruka で測った値）。400文字の上限は、一番遅い `0.5` で約5分31秒、一番速い `2.0` で約2分です
- **AivisSpeech の速さの見積もり**：speedScale と1秒に読む文字数の対応（0.8 で 5.00文字、1.0 で 6.09文字、1.2 で 7.08文字、1.5 で 8.50文字）を測り、その間は直線でつないで見積もります。0.8 より遅いときは 0.8 の値から speedScale に比例して下げ、1.5 より速いときは 1.5 の値で頭打ちにします。どちらも、実際より遅めに見積もる（上限が長くなる）向きです
- **AivisSpeech の文と文の間**：速さは文と文の間が 0.1 秒のときに測ったもので、間（`VOICE_REPLY_PAUSE`）は見積もりに入れていません。間を長くすると1文あたり「（間 − 0.1）÷ speedScale」秒長くなります（初期の 0.4・速さ 1.4 で約 0.2 秒、一番長い 1.5・一番遅い 0.5 でも 2.8 秒）。上限は見積もりより30秒以上長いので、この分で上限に届くことはありません
- **見積もりの基準**：見積もりは、初期の声（Mac は Kyoko、Windows は Microsoft Haruka Desktop、AivisSpeech はまお（ノーマル））で測った速さを基にしています

## 手元で試す

リポジトリを clone したフォルダを、`--plugin-dir` で読み込みます。

```text
claude --plugin-dir ./voice-reply
claude plugin validate ./voice-reply
```

1行目は、インストールせずにプラグインを読み込んで起動します。2行目は、プラグインとマーケットプレイスの設定を検証します。

## テストの流し方

テストは、clone したフォルダの中で流す。`npm test` はテストだけを流し、`npm run test:coverage` はテストを流してカバレッジ（テストで通った行・分岐・関数の割合）も測る。

```text
npm test
npm run test:coverage
```

`--` のあとに書いたオプションは、Node に渡る。たとえば、名前で絞って流す、lcov のファイルに書き出す。

```text
npm test -- --test-name-pattern="テストの名前の一部"
npm run test:coverage -- --test-reporter=lcov --test-reporter-destination=（書き出すファイル）
```

- 要るのは Node.js だけ。テストは Node の標準の機能（`node:test` と `node:assert`）だけで書いていて、`package.json` に依存がないので、`npm install` は要らない。
- `npm test` は、Node.js 22.8 以上で流す。`npm test` と `npm run test:coverage` は `test/run.js` を呼び、`test/run.js` が `node --test` を起動する。`test/run.js` は、`--` のあとのオプションをテストのファイルの指定（`test/*.test.js`）より前に並べ、ファイルの指定は展開せずに渡して Node に展開させる（Node が展開するのは 21 から）。シェルを通さずに起動するので、Mac と Windows で同じに動く。
- `package.json` のスクリプトは、テストのファイルの指定で終わらせない。npm は `--` のあとの引数をスクリプトの最後に付け足し、Node はファイルの指定より後ろにあるものをオプションとして読まないので、付け足したオプションが何も言われずに無視される（issue #21）。
- ファイルの指定なしの `node --test` は使わない。Node は、場所の指定がないと `test/` の下の `.js` をすべて拾い、`test/fixtures/` の偽物のスクリプトまでテストとして流して失敗する。
- `npm run test:coverage` は、Node.js 26.7 以上で流す。テストが一度も読み込まないファイルも表に出すオプション（`--test-coverage-include-all`）が、26.7.0 で入ったため。
- PR では、GitHub Actions（`.github/workflows/test.yml`）が Mac（`macos-latest`）と Windows（`windows-latest`）で `npm run test:coverage` を流す。Node の版は開発用の PC と同じ 26.13.1 に固定しているので、PC の Node を上げるときは、ワークフローの `node-version` も合わせて上げる。
- プラグイン本体は Node.js 18 以上で動くが、古い版でテストを動かす仕組み（テストのファイルを自分で探して並べ、Node に渡すスクリプトなど）は足さない。テストを流すのは開発する人だけなので、新しい版で流せば足りる。`test/run.js` はオプションの順番を並べ直すだけで、ファイルは Node に探させる。
- Windows の PowerShell から流すときも、`npm test` と `npm run test:coverage` のままで動く。`--` も、引用符で囲まずにそのまま書いてよい（PowerShell 7 で確かめた）。
- 名前で絞ると、当たるテストがないファイルも、ファイルごとに1件と数えられる（たとえば1件に絞ると、テストは1件だけ流れ、件数は `tests 18` と出る）。
- `--test-reporter` を指定すると、画面の表示（spec）は出なくなる。画面にも出したいときは、`--test-reporter=spec --test-reporter-destination=stdout` も並べる。書き出す先に clone したフォルダの中のパスを書くと、git の追跡していないファイルとして残るので、フォルダの外に書くか、使い終えたら消す。
- 待ち時間を確かめるテストがあるため、終わるまで20秒ほどかかる。すべて通ると、最後に `fail 0` と出る。
- `npm run test:coverage` は、`scripts/` の下のファイルごとに、行・分岐・関数の割合を表で出す。テストが一度も読み込まないファイルも、行 0% で表に出る（分岐と関数は 100% と出るので、行の割合で気づく）。どれか1つでも100%を切ると、テストがすべて通っていても失敗し（終了コード 1）、`ℹ Error: 99.71% line coverage does not meet threshold of 100%.` のように、足りない項目ごとに1行出る。結果はファイルには書き出さない（書き出すときは、上の lcov の例のように `--` のあとで指定する）。
- テストでは本物の声も音も出さない。声を出す子プロセス（`say`、PowerShell、`osascript`）は偽物にし、Mac として動いていることにするテストもあるので、Windows でも Mac 向けの処理まで確かめられる。
- AivisSpeech Engine は、テストの中で動く偽のエンジンを使う。本物のエンジンが動いている PC でも、本物にはつながない。
- PC に `VOICE_REPLY_*` や `AI_NAME` の環境変数を設定していても、テストはそれを受け継がない（テストに要る値だけを使う）。
- 作業の場所のテストのうち、本物の PC の決め方で確かめるもの（`speak.js` と `touched-files.js` のテストの一部）は、ホームの下の、ないパス（`~/voice-reply-test-place/notes/a.md`）を触ったことにする。ファイルは作らない。ホームそのものが git のリポジトリの PC では、場所がホームになって数えないため、これらのテストは落ちる。

## カバレッジ

- push する前に、手元の PC で `npm run test:coverage` を流し、`scripts/` の行・分岐・関数がすべて100%であることを確かめる。100%を切ったら push しない。
- Mac と Windows の両方の確かめは、GitHub Actions に任せる（分岐の数え方が OS で変わるため、片方だけでは足りない）。チェック「test-coverage (mac)」と「test-coverage (windows)」の両方が通らないと、main に merge できない（main のルールセット）。もう1台の PC で流し直さなくてよい。
- チェックが落ちたら、Actions のログで落ちたテストか足りないカバレッジを見て直す。ルールセットを止めて merge しない。
- ジョブに「The job was not acquired by Runner of type hosted even after multiple attempts」と出て、ステップが1つも流れずに落ちたときは、マシンが空かなかっただけなので、`gh run rerun （実行の id） --failed` で落ちたジョブだけを流し直す。
- PR の「何を確かめたか」には、手元で流した OS の全体のカバレッジ（行・分岐・関数）と、Actions の両方のチェックが通ったことを書く。
- ワークフローのジョブの名前を変えるときは、ルールセットの必須のチェックの名前も合わせて変える。
- 起こりえない分岐は、プロダクトコードから消す。`node:coverage ignore` は使わない。
