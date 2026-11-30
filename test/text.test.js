/**
 * 読む文章を作る処理（scripts/lib/text.js）のテスト: 要約のタグの読み方、Markdown の除き方、transcript からの取り出し方
 *   node --test test/*.test.js
 *
 * 公開している関数（buildSpeechText、TextProcessor、extractLastTurnText）だけを通して確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { buildSpeechText, TextProcessor, extractLastTurnText } = require('../scripts/lib/text');

/** コードブロックのフェンス（文字列の中に ``` を何度も書くと読みにくいため） */
const FENCE = '```';
const FENCE4 = '````';
/** バックスラッシュ 1 文字（いくつ並べたかを読み取りやすくするため、repeat で並べる） */
const BACKSLASH = '\\';

test('要約は、コードの外にある最後の <speak> から、そのあとの最初の </speak> まで（なければ最後まで）を読み、</speak> の後ろは読まない', () => {
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['ふつうの形: 要約だけを読む', '本文の説明です。\n\n- 項目1\n- 項目2\n\n<speak>要約です。</speak>', '要約です。'],
    ['</speak> の後ろに 1 文: その文は読まない', '本文の説明です。\n\n<speak>要約です。</speak>\n\nほかに気になることがあれば聞いてください。', '要約です。'],
    ['</speak> の後ろにコードブロックだけ: 読まない', `本文の説明です。\n\n<speak>要約です。</speak>\n\n${FENCE}bash\necho hi\n${FENCE}`, '要約です。'],
    ['本文の途中にコードの外の組があり、末尾にも要約: 最後の組を読む', '本文です。例えば <speak>途中の例</speak> のように書きます。\n\n<speak>末尾の要約です。</speak>', '末尾の要約です。'],
    ['本文の途中にインラインコードの組があり、末尾にも要約: 末尾の要約を読む', '本文です。例えば `<speak>途中の例</speak>` のように書きます。\n\n<speak>末尾の要約です。</speak>', '末尾の要約です。'],
    ['閉じ忘れ（途中で切れた要約）: <speak> から最後までを読む', '本文の説明です。\n\n<speak>要約が途中で終わる', '要約が途中で終わる'],
    ['要約の中の改行は、そのまま残す', '本文\n\n<speak>1行目。\n2行目。</speak>', '1行目。\n2行目。'],
    ['閉じるタグが 2 つ: 最初の </speak> までを読む', '<speak>A</speak>B</speak>', 'A'],
    ['要約のあとに閉じない <speak>: 最後の <speak> から最後までを読む', '本文\n\n<speak>要約です。</speak>\n\n<speak>続き', '続き'],
    ['<speak> が行の途中から始まっていても、要約として読む', '本文です。<speak>要約です。</speak>', '要約です。'],
    ['要約の中身は Markdown を除かず、前後の空白だけを除いて読む', '本文\n\n<speak>\n  **そのまま**読みます。  \n</speak>', '**そのまま**読みます。'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('コードブロックとインラインコードの中の <speak> と </speak> は、要約の印として数えない', () => {
  // [説明, 返事, 読み上げる文章]
  const cases = [
    [
      'インラインコードの中の組だけ（タグの話をしている返事）: 全文を読み、コードの中のタグは残す',
      'voice-reply は、返事の最後の `<speak>` と `</speak>` の間を読みます。タグがなければ全文を読みます。',
      'voice-reply は、返事の最後の <speak> と </speak> の間を読みます。タグがなければ全文を読みます。',
    ],
    ['インラインコードの中の </speak> だけ: 全文を読む', 'タグは `</speak>` で閉じます。本文はここまでです。', 'タグは </speak> で閉じます。本文はここまでです。'],
    ['コードブロックの中だけにタグ: 全文を読む（コードは省略する）', `例です。\n\n${FENCE}text\n<speak>例</speak>\n${FENCE}\n\nおわり。`, '例です。\n\nコードは省略します。\n\nおわり。'],
    ['ダブルバッククォートの中のタグは数えず、末尾の要約を読む', '例: ``<speak>`` と書く。\n\n<speak>要約です。</speak>', '要約です。'],
    ['閉じないバッククォートがほかの行にあっても、要約を読む（ただの文字として扱う）', '記号 ` が1つだけ。\n\n<speak>要約です。</speak>', '要約です。'],
    ['閉じないバッククォートが同じ行にあっても、要約を読む', '記号 ` のあと <speak>要約です。</speak>', '要約です。'],
    ['閉じないフェンスのあとの要約は、コードの中なので読まない（全文を読む）', `本文\n\n${FENCE}\ncode\n\n<speak>要約です。</speak>`, '本文\n\nコードは省略します。'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('コードの外で、前に \\ が付いた（エスケープされた）バッククォートは、インラインコードの始まりにしない（CommonMark と同じ）', () => {
  const summary = '<speak>要約です。</speak>\n\n';
  // [説明, 返事, 読み上げる文章]
  const cases = [
    [
      '\\` はただの文字なので、次のバッククォートから始まるインラインコードの中のタグは数えない',
      `${summary}記号 ${BACKSLASH}\` と \`<speak>例</speak>\` の説明です。`,
      '要約です。',
    ],
    ['\\ が 2 つ（\\ の文字）のあとのバッククォートは本物: 中のタグは数えない', `${summary}記号 ${BACKSLASH.repeat(2)}\`<speak>例</speak>\` の説明です。`, '要約です。'],
    ['\\ が 3 つなら、またエスケープ: タグはコードの外', `${summary}記号 ${BACKSLASH.repeat(3)}\`<speak>例</speak>\` の説明です。`, '例'],
    ['2 つの並びの先頭をエスケープ: 残りの 1 つの並びが始まりになり、1 つの並びで閉じる', `${summary}記号 ${BACKSLASH}\`\`<speak>例</speak>\` の説明です。`, '要約です。'],
    ['2 つの並びの先頭をエスケープ: 残りの 1 つの並びは、2 つの並びでは閉じない（タグはコードの外）', `${summary}記号 ${BACKSLASH}\`\`<speak>例</speak>\`\` の説明です。`, '例'],
    ['コードの中の \\ はただの文字: \\ のあとのバッククォートで閉じ、そのあとのタグはコードの外', `${summary}\`a${BACKSLASH}\` <speak>外</speak>`, '外'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('インラインコードは、段落（空行かフェンスの行で区切られた行のまとまり）の中なら改行をまたげ、段落はまたがない（CommonMark と同じ）', () => {
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['改行をまたぐインラインコードの中のタグは数えない', '<speak>要約です。</speak>\n\n例: `<speak>例\nです。</speak>`', '要約です。'],
    ['段落の中で改行をまたいで閉じたあとのタグは、コードの外', '本文 `a\nb` のあと <speak>要約です。</speak>', '要約です。'],
    ['段落をまたいで閉じ忘れたバッククォートは、ほかの段落と組にしない', '本文 ` が閉じない。\n\n<speak>要約です。</speak>\n\n後ろの ` も閉じない。', '要約です。'],
    ['空白とタブだけの行でも段落が切れる', '本文 ` が閉じない。\n \t\n<speak>要約です。</speak>\n \n後ろの ` も閉じない。', '要約です。'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('見出し・区切り線・下線の見出し・引用・項目の始まりの行は、空行がなくても段落を終わらせ、前の段落の閉じ忘れたバッククォートと組にしない（CommonMark と同じ）', () => {
  // 前の段落に、閉じ忘れたバッククォートがある。組にしてしまうと、後ろの要約がコードの中に入り「前」を読む
  const unclosed = '<speak>前</speak>\n本文 `\n';
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['ATX 見出し（CodeRabbit の例）', `${unclosed}# <speak>後</speak> \``, '後'],
    ['区切り線 ***', `${unclosed}***\n<speak>後</speak> \``, '後'],
    ['区切り線 - - -（箇条書きではなく区切り線）', `${unclosed}- - -\n<speak>後</speak> \``, '後'],
    ['下線の見出しの下線 ===', `${unclosed}===\n<speak>後</speak> \``, '後'],
    ['下線の見出しの下線 ---', `${unclosed}---\n<speak>後</speak> \``, '後'],
    ['引用の始まり', `${unclosed}> <speak>後</speak> \``, '後'],
    ['引用の中の > だけの行', '<speak>前</speak>\n> 本文 `\n>\n> <speak>後</speak> `', '後'],
    ['もっと深い引用（>>）の始まり', '<speak>前</speak>\n> 本文 `\n>> <speak>後</speak> `', '後'],
    ['箇条書きの項目の始まり', `${unclosed}- <speak>後</speak> \``, '後'],
    ['入れ子の箇条書きの項目の始まり', '<speak>前</speak>\n- 本文 `\n  - <speak>後</speak> `', '後'],
    ['1 で始まる番号付きの項目の始まり', `${unclosed}1. <speak>後</speak> \``, '後'],
    ['リストの中の 2 以降の項目', '<speak>前</speak>\n1. 本文 `\n2. <speak>後</speak> `', '後'],
    ['入れ子の箇条書きのあとの、外のリストの 2 以降の項目', '<speak>前</speak>\n1. a\n   - 本文 `\n2. <speak>後</speak> `', '後'],
    ['空行のあとの字下げされた続きの段落のあとの、2 以降の項目', '<speak>前</speak>\n1. a\n\n   本文 `\n2. <speak>後</speak> `', '後'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('区切った行やかたまりの中のインラインコードは今までどおり見分け、段落を終わらせない行では区切らない（CommonMark と同じ）', () => {
  const summary = '<speak>要約です。</speak>\n\n';
  // [説明, 返事, 読み上げる文章]
  //   どれも、インラインコードの中に <speak>x</speak> がある。コードとして見分けられないと「x」を読む
  const cases = [
    ['ATX 見出しの 1 行の中のインラインコード', '<speak>要約です。</speak>\n# 見出し `<speak>x</speak>`', '要約です。'],
    ['区切り線のあとの段落の中のインラインコード', '<speak>要約です。</speak>\n***\n`<speak>x</speak>`', '要約です。'],
    ['下線の見出しでは、前の段落の中で改行をまたいだインラインコードがそのまま組になる', `${summary}見出し \`<speak>x\n</speak>\`\n===`, '要約です。'],
    ['引用の中で改行をまたぐインラインコード', `${summary}> 例 \`<speak>x\n> </speak>\``, '要約です。'],
    ['引用の中で > のない次の行は、引用の段落の続き（区切らない）', `${summary}> 例 \`<speak>x\n</speak>\``, '要約です。'],
    ['箇条書きの項目の中で、続きの行へ改行をまたぐインラインコード', `${summary}- 例 \`<speak>x\n  </speak>\``, '要約です。'],
    ['1 で始まる番号付きの項目の中のインラインコード', `${summary}1. 例 \`<speak>x</speak>\``, '要約です。'],
    ['リストの中の 2 以降の項目の中のインラインコード', `${summary}1. a\n2. 例 \`<speak>x</speak>\``, '要約です。'],
    ['ふつうの段落の途中の「2. 」で始まる行は、段落の続き（区切らない）', `${summary}本文 \`<speak>x\n2. </speak>\``, '要約です。'],
    ['# のあとに空白がない行は見出しではなく、段落の続き', `${summary}本文 \`<speak>x\n#b </speak>\``, '要約です。'],
    ['中身のない * の行は、段落の続き', `${summary}本文 \`<speak>x\n*\n</speak>\``, '要約です。'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('ふつうの段落の途中（引用の深さが同じ行）では、1 以外で始まる番号付きの印と中身のない印は項目を始めず、後ろが見出し・区切り線・下線・引用に見えても段落の続きにする（CommonMark と同じ）', () => {
  // 前の段落に、閉じ忘れたバッククォートがある。段落の続きなら組になり、後ろのタグはコードの中に入って「前」を読む
  const unclosed = '<speak>前</speak>\n本文 `\n';
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['CodeRabbit の例（「2. 」のあとが見出しに見える）', '<speak>前</speak>\n\n本文 `\n2. # <speak>後</speak> `', '前'],
    ['「2. 」のあとが区切り線 *** に見える', `${unclosed}2. ***\n<speak>後</speak> \``, '前'],
    ['「2. 」のあとが下線 === に見える', `${unclosed}2. ===\n<speak>後</speak> \``, '前'],
    ['「2. 」のあとが下線 --- に見える', `${unclosed}2. ---\n<speak>後</speak> \``, '前'],
    ['「2. 」のあとが引用に見える', `${unclosed}2. > <speak>後</speak> \``, '前'],
    ['「2) 」のあとが見出しに見える', `${unclosed}2) # <speak>後</speak> \``, '前'],
    ['引用の段落の途中の「> 2. 」のあとが見出しに見える', '<speak>前</speak>\n> 本文 `\n> 2. # <speak>後</speak> `', '前'],
    ['段落の途中の中身のない「1.」と、そのあとの「2. #」', `${unclosed}1.\n2. # <speak>後</speak> \``, '前'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('> の足りない行（引用の深さが段落より浅い行）では、引用が閉じるので、どの項目の印でも項目を始め、前の段落と組にしない（CommonMark と同じ）', () => {
  // 前の引用の段落に、閉じ忘れたバッククォートがある。組にしてしまうと、後ろのタグがコードの中に入り「前」を読む
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['> のない「2. #」', '<speak>前</speak>\n> 本文 `\n2. # <speak>後</speak> `', '後'],
    ['> のない「2. 」', '<speak>前</speak>\n> 本文 `\n2. <speak>後</speak> `', '後'],
    ['> のない中身のない「1.」', '<speak>前</speak>\n> 本文 `\n1.\n> <speak>後</speak> `', '後'],
    ['> のない中身のない「*」', '<speak>前</speak>\n> 本文 `\n*\n> <speak>後</speak> `', '後'],
    ['>> の段落のあとの、浅い「> 2. 」', '<speak>前</speak>\n>> 本文 `\n> 2. <speak>後</speak> `', '後'],
    ['>> の段落のあとの、浅い中身のない「> 1.」', '<speak>前</speak>\n>> 本文 `\n> 1.\n>> <speak>後</speak> `', '後'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('段落の外・もっと深い引用の始まり・リストの中では、1 以外で始まる番号付きの印でも項目を始める（中身のない印だけの行のあとは、段落の外）', () => {
  // 項目の行かその次の行に、閉じ忘れたバッククォートがある。項目が始まらずに段落が続くと組になり、後ろのタグがコードの中に入って「前」を読む
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['もっと深い引用（>>）の始まりの「2. #」', '<speak>前</speak>\n> 本文\n>> 2. # 見出し `\n>> <speak>後</speak> `', '後'],
    ['見出しのあとの「2. #」', '<speak>前</speak>\n# 見出し\n2. # 本文 `\n<speak>後</speak> `', '後'],
    ['空行のあとの「2. #」', '<speak>前</speak>\n本文\n\n2. # 本文 `\n<speak>後</speak> `', '後'],
    ['「1. 」の項目のあとの「2. #」', '<speak>前</speak>\n1. 本文 `\n2. # <speak>後</speak> `', '後'],
    ['段落のない所の中身のない「1.」のあとの「2. #」', '<speak>前</speak>\n\n1.\n2. # 本文 `\n<speak>後</speak> `', '後'],
    ['段落のない所の中身のない「1.」のあとの「2. 」と「3. 」', '<speak>前</speak>\n\n1.\n2. 本文 `\n3. <speak>後</speak> `', '後'],
    ['段落のない所の中身のない「*」のあとの「2. #」', '<speak>前</speak>\n\n*\n2. # 本文 `\n<speak>後</speak> `', '後'],
    ['引用の中の中身のない「> 1.」のあとの「> 2. 」と「> 3. 」', '<speak>前</speak>\n> 1.\n> 2. 本文 `\n> 3. <speak>後</speak> `', '後'],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('要約が見つからないときと、要約が空のときは全文を読み、コードの外の <speak> と </speak> の文字だけを取り除く', () => {
  // [説明, 返事, 読み上げる文章]
  const cases = [
    ['</speak> だけ（<speak> がない）: タグの文字を取り除いた全文', '本文の説明です。\n\n要約です。</speak>', '本文の説明です。\n\n要約です。'],
    ['要約が空: <speak> より前の本文を読む', '本文の説明です。\n\n<speak></speak>', '本文の説明です。'],
    ['要約が空白だけ: <speak> より前の本文を読み、その本文にあるコードの外のタグも取り除く', '本文<speak>です。\n\n<speak>  </speak>', '本文です。'],
    ['要約が空: <speak> より前の本文にあるコードの中のタグは残す', '`<speak>` の話です。\n\n<speak></speak>', '<speak> の話です。'],
    ['タグがない: Markdown を除いた全文', '# 見出し\n\n**強調**です。', '見出し\n\n強調です。'],
    ['空の返事: 空', '', ''],
  ];
  for (const [label, message, expected] of cases) {
    assert.equal(buildSpeechText(message), expected, label);
  }
});

test('TextProcessor は、CommonMark と同じ行ごとのフェンスでコードブロックを見分け、「コードは省略します。」の 1 行に置き換える', () => {
  // [説明, 文章, 置き換えたあと]
  const cases = [
    ['``` で囲んだもの', `前\n${FENCE}js\nconst a = 1;\n${FENCE}\n後`, '前\nコードは省略します。\n後'],
    ['~~~ で囲んだもの', '前\n~~~\ncode\n~~~\n後', '前\nコードは省略します。\n後'],
    ['4 つ以上のフェンス: 中の ``` では閉じない', `前\n${FENCE4}md\n${FENCE}js\ncode\n${FENCE}\n${FENCE4}\n後`, '前\nコードは省略します。\n後'],
    ['開いたフェンスより短いフェンスでは閉じない', `前\n${FENCE4}\ncode\n${FENCE}\nまだコード\n${FENCE4}\n後`, '前\nコードは省略します。\n後'],
    ['開いたフェンスより長いフェンスでは閉じる', `前\n${FENCE}\ncode\n${FENCE4}\n後`, '前\nコードは省略します。\n後'],
    ['種類の違うフェンス（~~~ に対する ```）では閉じない', `前\n~~~\ncode\n${FENCE}\nまだコード\n~~~\n後`, '前\nコードは省略します。\n後'],
    ['行頭の空白は 3 つまでならフェンス', `前\n   ${FENCE}\ncode\n   ${FENCE}\n後`, '前\nコードは省略します。\n後'],
    ['行頭の空白が 4 つならフェンスではない（そのまま残す）', '前\n    ~~~\n    code\n    ~~~\n後', '前\n    ~~~\n    code\n    ~~~\n後'],
    // 次の行がフェンスなら「後」はコードとして消える。残るのは、インラインコードの記号を外したあとの文字
    ['情報文字列にバッククォートがある ``` の行はフェンスではない（あとの行も読む）', `前\n${FENCE}x\` は1行\n後`, '前\n``x は1行\n後'],
    ['閉じないフェンスは、最後までをコードブロックにする', `前\n${FENCE}\ncode\n後`, '前\nコードは省略します。'],
  ];
  for (const [label, text, expected] of cases) {
    assert.equal(new TextProcessor().process(text), expected, label);
  }
});

test('TextProcessor は、パスを長さにかかわらず置き換えず、そのまま残す', () => {
  // [説明, 文章]（パスを置き換えないので、文章がそのまま返る）
  const cases = [
    ['/ のあとに「名前/」が 2 回以上続く長いパスも、そのまま残す', '設定は /Users/someone/project/README.md にある'],
    ['末尾が / のパスも、そのまま残す', '出力は /tmp/voice-reply/out/ にできる'],
    ['~/ で始まる長いパスも、~ ごとそのまま残す', '保存先は ~/.claude/plugins/data/voice-reply/state です'],
    ['~/ のあとに「名前/」が 1 回だけの短いパスも、そのまま残す', '設定は ~/.claude/settings.json にある'],
  ];
  for (const [label, text] of cases) {
    assert.equal(new TextProcessor().process(text), text, label);
  }
});

test('TextProcessor は、表の区切りの行を消し、ほかの行は両端の | を外して、間の | を「、」にする', () => {
  // [説明, 文章, 置き換えたあと]
  const cases = [
    ['表: 区切りの行は消し、ほかの行は両端の | を外して、間の | を「、」にする', '| 名前 | 値 |\n| --- | :-: |\n| 速さ | 1.4 |', '名前 、 値 \n\n 速さ 、 1.4'],
  ];
  for (const [label, text, expected] of cases) {
    assert.equal(new TextProcessor().process(text), expected, label);
  }
});

/** transcript の 1 行（JSON の文字列） */
const line = (entry) => JSON.stringify(entry);
const userPrompt = (content) => line({ type: 'user', message: { role: 'user', content } });
const toolResult = () => line({ type: 'user', toolUseResult: { stdout: 'ok' }, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
const assistant = (...content) => line({ type: 'assistant', message: { role: 'assistant', content } });
const textBlock = (text) => ({ type: 'text', text });

test('extractLastTurnText() は、transcript の最後のユーザーの発言より後にある、アシスタントの文章を順に空行でつないで返す', (t) => {
  const dir = h.makeWorkDir(t);
  /** transcript の行を改行でつないで書き、そのパスを返す */
  const write = (name, lines) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, lines.join('\n'));
    return file;
  };
  // [説明, transcript のパスを作る関数, 返す文章]
  const cases = [
    ['パスが空なら、空文字', () => '', ''],
    ['ファイルがなければ、空文字', () => path.join(dir, 'missing.jsonl'), ''],
    ['ファイルでなければ（フォルダ）、空文字', () => dir, ''],
    ['空のファイルなら、空文字', () => write('empty.jsonl', []), ''],
    [
      '最後のユーザーの発言より後の文章だけを返す（前のターンの返事は返さない）',
      () => write('turns.jsonl', [userPrompt('前の質問'), assistant(textBlock('前の返事')), userPrompt('今の質問'), assistant(textBlock('今の返事'))]),
      '今の返事',
    ],
    [
      'ツールの結果（toolUseResult のある user）は発言として数えず、その前の文章も同じターンとして返す。1 行に文章が 2 つあれば順に返す',
      () => write('tools.jsonl', [
        userPrompt('質問'),
        assistant(textBlock('調べます。'), { type: 'tool_use', id: 'tool-1', name: 'Bash', input: {} }),
        toolResult(),
        assistant(textBlock('一つ目'), textBlock('二つ目')),
      ]),
      '調べます。\n\n一つ目\n\n二つ目',
    ],
    [
      'JSON でない行、null や数の行、message や content が配列でない行、文章でないブロック、ほかの種類の行は飛ばす',
      () => write('broken.jsonl', [
        userPrompt('質問'),
        '{壊れた行',
        'null',
        '42',
        line({ type: 'assistant' }),
        line({ type: 'assistant', message: { content: '配列でない' } }),
        assistant(),
        assistant(null, { type: 'text', text: 5 }, { type: 'thinking', thinking: '考え中' }),
        line({ type: 'system', content: 'お知らせ' }),
        assistant(textBlock('読む文章')),
      ]),
      '読む文章',
    ],
    [
      'ユーザーの発言がなければ、最初の行までさかのぼる。空白だけの行は飛ばし、\\r\\n と \\r の改行でも行に分ける',
      () => write('crlf.jsonl', [`${assistant(textBlock('一行目'))}\r`, '   ', `${assistant(textBlock('二行目'))}\r${assistant(textBlock('三行目'))}`]),
      '一行目\n\n二行目\n\n三行目',
    ],
  ];
  for (const [label, makePath, expected] of cases) {
    assert.equal(extractLastTurnText(makePath()), expected, label);
  }
});
