# voice-reply の開発の決まり

## テストの流し方

テストは、clone したフォルダの中で流す。`npm test` はテストだけを流し、`npm run test:coverage` はテストを流してカバレッジ（テストで通った行・分岐・関数の割合）も測る。

```text
npm test
npm run test:coverage
```

- 要るのは Node.js だけ。テストは Node の標準の機能（`node:test` と `node:assert`）だけで書いていて、`package.json` に依存がないので、`npm install` は要らない。
- `npm test` は、Node.js 22.8 以上で流す。`package.json` では `test/*.test.js` を引用符で囲み、Node に展開させている（Node が展開するのは 21 から）。Windows の npm は cmd.exe でスクリプトを流し、cmd.exe は `*` を展開しないため。
- `npm run test:coverage` は、Node.js 26.7 以上で流す。テストが一度も読み込まないファイルも表に出すオプション（`--test-coverage-include-all`）が、26.7.0 で入ったため。
- プラグイン本体は Node.js 18 以上で動くが、古い版でテストを動かす仕組み（テストのファイルを並べて Node に渡すスクリプトなど）は足さない。テストを流すのは開発する人だけなので、新しい版で流せば足りる。
- Windows の PowerShell から流すときも、`npm test` と `npm run test:coverage` のままで動く（npm はスクリプトを cmd.exe で流し、`*` は Node が展開する）。
- 待ち時間を確かめるテストがあるため、終わるまで20秒ほどかかる。すべて通ると、最後に `fail 0` と出る。
- `npm run test:coverage` は、`scripts/` の下のファイルごとに、行・分岐・関数の割合を表で出す。テストが一度も読み込まないファイルも、行 0% で表に出る（分岐と関数は 100% と出るので、行の割合で気づく）。どれか1つでも100%を切ると、テストがすべて通っていても失敗し（終了コード 1）、`ℹ Error: 99.71% line coverage does not meet threshold of 100%.` のように、足りない項目ごとに1行出る。結果はファイルには書き出さない。
- テストでは本物の声も音も出さない。声を出す子プロセス（`say`、PowerShell、`osascript`）は偽物にし、Mac として動いていることにするテストもあるので、Windows でも Mac 向けの処理まで確かめられる。
- AivisSpeech Engine は、テストの中で動く偽のエンジンを使う。本物のエンジンが動いている PC でも、本物にはつながない。
- PC に `VOICE_REPLY_*` や `AI_NAME` の環境変数を設定していても、テストはそれを受け継がない（テストに要る値だけを使う）。

## カバレッジ

- テストは `npm test` で流す。
- PR を出す前に、Mac と Windows の両方で `npm run test:coverage` を流し、`scripts/` の行・分岐・関数がすべて100%であることを確かめる（分岐の数え方が OS で変わるため、片方だけでは足りない）。100%を切ったら PR を出さない。
- PR の「何を確かめたか」に、両方の OS の全体のカバレッジ（行・分岐・関数）を書く。
- 起こりえない分岐は、プロダクトコードから消す。`node:coverage ignore` は使わない。
