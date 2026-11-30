# voice-reply の開発の決まり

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

## カバレッジ

- push する前に、手元の PC で `npm run test:coverage` を流し、`scripts/` の行・分岐・関数がすべて100%であることを確かめる。100%を切ったら push しない。
- Mac と Windows の両方の確かめは、GitHub Actions に任せる（分岐の数え方が OS で変わるため、片方だけでは足りない）。チェック「test-coverage (mac)」と「test-coverage (windows)」の両方が通らないと、main に merge できない（main のルールセット）。もう1台の PC で流し直さなくてよい。
- チェックが落ちたら、Actions のログで落ちたテストか足りないカバレッジを見て直す。ルールセットを止めて merge しない。
- ジョブに「The job was not acquired by Runner of type hosted even after multiple attempts」と出て、ステップが1つも流れずに落ちたときは、マシンが空かなかっただけなので、`gh run rerun （実行の id） --failed` で落ちたジョブだけを流し直す。
- PR の「何を確かめたか」には、手元で流した OS の全体のカバレッジ（行・分岐・関数）と、Actions の両方のチェックが通ったことを書く。
- ワークフローのジョブの名前を変えるときは、ルールセットの必須のチェックの名前も合わせて変える。
- 起こりえない分岐は、プロダクトコードから消す。`node:coverage ignore` は使わない。
