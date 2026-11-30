# voice-reply の開発の決まり

## テストの流し方

- `npm test` は、Node.js 22.8 以上で流す。`package.json` では `test/*.test.js` を引用符で囲み、Node に展開させている（Node が展開するのは 21 から）。Windows の npm は cmd.exe でスクリプトを流し、cmd.exe は `*` を展開しないため。
- `npm run test:coverage` は、Node.js 26.7 以上で流す。テストが一度も読み込まないファイルも表に出すオプション（`--test-coverage-include-all`）が、26.7.0 で入ったため。
- プラグイン本体は Node.js 18 以上で動くが、古い版でテストを動かす仕組み（テストのファイルを並べて Node に渡すスクリプトなど）は足さない。テストを流すのは開発する人だけなので、新しい版で流せば足りる。

## カバレッジ

- テストは `npm test` で流す。
- PR を出す前に、Mac と Windows の両方で `npm run test:coverage` を流し、`scripts/` の行・分岐・関数がすべて100%であることを確かめる（分岐の数え方が OS で変わるため、片方だけでは足りない）。100%を切ったら PR を出さない。
- PR の「何を確かめたか」に、両方の OS の全体のカバレッジ（行・分岐・関数）を書く。
- 起こりえない分岐は、プロダクトコードから消す。`node:coverage ignore` は使わない。
