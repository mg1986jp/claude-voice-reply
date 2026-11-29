/**
 * 読む文章を作る（OS や声に依存しない）
 *
 *   buildSpeechText(message)         返事から読む文章を作る（コードの外にある最後の <speak> の要約。
 *                                    なければ、コードの外のタグの文字と Markdown を除いた全文）
 *   extractLastTurnText(transcript)  transcript JSONL から直近ターンのアシスタントの文章を取り出す
 *   TextProcessor                    Markdown 除去・コードブロック置換
 */
'use strict';

const fs = require('node:fs');

// Python の str.splitlines() と同じ文字で行を区切る（改行文字は行に残す）
const LINE_WITH_END = /[^\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]*(?:\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029])?/g;

function splitLinesKeepEnds(text) {
  return (text.match(LINE_WITH_END) || []).filter((line) => line !== '');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 行が、コードブロックのどこにあるか */
const FENCE_OPEN = 'fence-open'; // コードブロックを開くフェンスの行
const IN_FENCE = 'in-fence'; // コードブロックの中の行と、閉じるフェンスの行
const OUTSIDE_FENCE = 'outside-fence'; // コードブロックの外の行

/**
 * 文章を行に分け、行ごとに、文章の中での位置と、コードブロックのどこにあるかを前から順に返す。
 * CommonMark 準拠の行単位のフェンス処理。``` と ~~~ の両方に対応し、閉じないフェンスは文章の最後までをコードブロックとする。
 * フェンスの見分け方は、ここだけに書く（TextProcessor のコードブロックの置き換えと、要約のタグを探すときのコードの範囲で使う）。
 * @returns {Generator<{ line: string, start: number, place: string }>}  line は改行文字を含む行、start は行の先頭の位置
 */
function* linesWithFencePlace(text) {
  let closingFence = null;
  let start = 0;
  for (const line of splitLinesKeepEnds(text)) {
    if (closingFence !== null) {
      if (closingFence.test(line.replace(/[\r\n]+$/, ''))) closingFence = null;
      yield { line, start, place: IN_FENCE };
    } else {
      const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        const char = escapeRegExp(match[1][0]);
        closingFence = new RegExp(`^ {0,3}${char}{${match[1].length},}[ \\t]*$`);
        yield { line, start, place: FENCE_OPEN };
      } else {
        yield { line, start, place: OUTSIDE_FENCE };
      }
    }
    start += line.length;
  }
}

/** Markdown 記法を除去し、読み上げに適したプレーンテキストに変換する */
class TextProcessor {
  process(text) {
    text = this.#removeTimestamp(text);
    text = this.#replaceCodeBlocks(text);
    text = this.#removeInsightDecoration(text);
    text = this.#replaceUrls(text);
    text = this.#shortenLongPaths(text);
    text = this.#removeTableSeparators(text);
    text = this.#cleanTableRows(text);
    text = this.#removeHeadings(text);
    text = this.#removeEmphasis(text);
    text = this.#removeInlineCode(text);
    text = this.#removeListMarkers(text);
    text = this.#removeBlockquotes(text);
    text = this.#compressBlankLines(text);
    return text.trim();
  }

  #removeTimestamp(text) {
    return text.replace(/^回答日時：.*$/gm, '');
  }

  /** コードブロックを「コードは省略します。」の 1 行に置き換える（フェンスの見分け方は linesWithFencePlace） */
  #replaceCodeBlocks(text) {
    const result = [];
    for (const { line, place } of linesWithFencePlace(text)) {
      if (place === FENCE_OPEN) {
        result.push('コードは省略します。\n');
      } else if (place === OUTSIDE_FENCE) {
        result.push(line);
      }
    }
    return result.join('');
  }

  #removeInsightDecoration(text) {
    return text.replace(/^.*[★].*Insight.*$/gm, '').replace(/─{3,}/g, '');
  }

  #replaceUrls(text) {
    return text.replace(/https?:\/\/[^\s)>\]]+/g, 'URLは省略します');
  }

  #shortenLongPaths(text) {
    // Python の \w は日本語も含むため、JS では \p{L}\p{N}_ で同じ範囲にする
    return text.replace(/(?<![.\p{L}\p{N}_])[~/](?:[^\s/]+\/){2,}[^\s/]*/gu, (p) => {
      const basename = p.replace(/\/+$/, '').split('/').pop();
      return basename ? `ファイル ${basename}` : '';
    });
  }

  #removeTableSeparators(text) {
    return text.replace(/^\|[\s\-:|]+\|$/gm, '');
  }

  #cleanTableRows(text) {
    return text.replace(/^\|(.+)\|$/gm, (_, inner) => inner.replaceAll('|', '、'));
  }

  #removeHeadings(text) {
    return text.replace(/^#{1,6}\s+/gm, '');
  }

  #removeEmphasis(text) {
    return text.replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1');
  }

  #removeInlineCode(text) {
    return text.replace(/`([^`]+)`/g, '$1');
  }

  #removeListMarkers(text) {
    // Python の \d は全角数字も含むため、JS では \p{Nd} を使う
    return text.replace(/^\s*[-*]\s+/gm, '').replace(/^\s*\p{Nd}+\.\s+/gmu, '');
  }

  #removeBlockquotes(text) {
    return text.replace(/^>\s*/gm, '');
  }

  #compressBlankLines(text) {
    return text.replace(/\n{3,}/g, '\n\n');
  }
}

/** transcript JSONL から直近ターンの全アシスタントテキストを抽出する。 */
function extractLastTurnText(transcriptPath) {
  if (!transcriptPath) return '';
  let raw;
  try {
    if (!fs.statSync(transcriptPath).isFile()) return '';
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return '';
  }

  const lines = raw.split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
  const textParts = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (entry === null || typeof entry !== 'object') continue;

    if (entry.type === 'assistant') {
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (let j = content.length - 1; j >= 0; j--) {
        const block = content[j];
        if (block?.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text);
        }
      }
    } else if (entry.type === 'user') {
      if ('toolUseResult' in entry) continue;
      break;
    }
  }

  return textParts.reverse().join('\n\n');
}

const SPEAK_OPEN = '<speak>';
const SPEAK_CLOSE = '</speak>';
const SPEAK_TAG = new RegExp(`${escapeRegExp(SPEAK_OPEN)}|${escapeRegExp(SPEAK_CLOSE)}`, 'g');

/**
 * text の index の文字が、前にある \ でエスケープされているか（前に続く \ の数が奇数か。\\ は \ の文字なので、偶数ならエスケープではない）。
 * from より前は数えない。
 */
function isEscapedAt(text, index, from = 0) {
  let backslashes = 0;
  for (let k = index - 1; k >= from && text[k] === '\\'; k -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/**
 * 1 つの段落（text の [paragraphStart, paragraphEnd)）の中のインラインコードの範囲（[始まり, 終わり) の並び。位置は文章の中での位置）。
 * CommonMark と同じく、次のように見分ける。
 * - バッククォートの並びは、同じ長さのバッククォートの並びで閉じる。閉じる並びがないものは、ただの文字として扱う
 * - インラインコードは、段落の中なら改行をまたげる。段落をまたいでは組にしない（閉じ忘れたバッククォートの影響を、ほかの段落に広げないため）
 * - コードの外で、前に \ が付いた（エスケープされた）バッククォートは、ただの文字。並びが 2 つ以上なら、残りの 1 つ短い並びが始まりになる
 * - コードの中の \ はただの文字なので、閉じる並びは、前に \ があっても閉じる
 */
function inlineCodeRanges(text, paragraphStart, paragraphEnd) {
  const runs = [...text.slice(paragraphStart, paragraphEnd).matchAll(/`+/g)].map((m) => {
    const start = paragraphStart + m.index;
    return { start, end: start + m[0].length, length: m[0].length };
  });
  // 並びごとに、そのあとで一番近い「同じ長さの並び」と「1 つ短い並び」の番号を、後ろから 1 回なめて求めておく（探し直さないため）
  const nextSameLength = new Array(runs.length);
  const nextOneShorter = new Array(runs.length);
  const nearest = new Map();
  for (let i = runs.length - 1; i >= 0; i--) {
    nextSameLength[i] = nearest.get(runs[i].length);
    nextOneShorter[i] = nearest.get(runs[i].length - 1);
    nearest.set(runs[i].length, i);
  }
  const ranges = [];
  let i = 0;
  while (i < runs.length) {
    // エスケープされた並びは、先頭の 1 つがただの文字になり、残りの 1 つ短い並びが始まりになる
    const escaped = isEscapedAt(text, runs[i].start, paragraphStart);
    const close = escaped ? nextOneShorter[i] : nextSameLength[i];
    if (close === undefined) {
      i += 1; // 閉じる並びがない（エスケープされた 1 つだけの並びも）: ただの文字
    } else {
      ranges.push([runs[i].start + (escaped ? 1 : 0), runs[close].end]);
      i = close + 1;
    }
  }
  return ranges;
}

/** 空行（CommonMark の決まりどおり、空白とタブだけの行）。段落の切れ目になる */
function isBlankLine(line) {
  return /^[ \t]*(?:\r\n|\r|\n)?$/.test(line);
}

/**
 * 文章の中のコード（コードブロックとインラインコード）の範囲。[始まり, 終わり) の並びで、前から順に並ぶ。
 * インラインコードは、コードブロックの外の続いている行（空行かフェンスの行で区切られるまで）を 1 つの段落として探す。
 */
function codeRanges(text) {
  const ranges = [];
  let paragraph = null; // 今まとめている段落の { start, end }。段落の外では null
  const closeParagraph = () => {
    if (paragraph === null) return;
    // 1 つずつ足す（段落の中の範囲が多いと、push(...配列) は引数の数の上限に当たるため）
    for (const range of inlineCodeRanges(text, paragraph.start, paragraph.end)) ranges.push(range);
    paragraph = null;
  };
  for (const { line, start, place } of linesWithFencePlace(text)) {
    if (place !== OUTSIDE_FENCE) {
      closeParagraph();
      ranges.push([start, start + line.length]);
    } else if (isBlankLine(line)) {
      closeParagraph();
    } else {
      paragraph ??= { start, end: start };
      paragraph.end = start + line.length;
    }
  }
  closeParagraph();
  return ranges;
}

/**
 * コードの外にある <speak> と </speak> を、前から順に返す。
 * コードの中のタグは、タグそのものの話（プラグインの説明など）の一部なので数えない。
 * @returns {{ index: number, tag: string }[]}  index はタグの先頭の位置、tag は SPEAK_OPEN か SPEAK_CLOSE
 */
function findSpeakTagsOutsideCode(text) {
  const ranges = codeRanges(text);
  const tags = [];
  let r = 0; // タグもコードの範囲も前から順に並ぶので、範囲は 1 回なめるだけでよい
  for (const match of text.matchAll(SPEAK_TAG)) {
    while (r < ranges.length && ranges[r][1] <= match.index) r += 1;
    const inCode = r < ranges.length && ranges[r][0] <= match.index;
    if (!inCode) tags.push({ index: match.index, tag: match[0] });
  }
  return tags;
}

/**
 * 要約の範囲。コードの外にある最後の <speak> から、そのあとの最初の </speak> まで（</speak> がなければ文章の最後まで）。
 * ふつうの形、</speak> の後ろに文章がはみ出した形、閉じ忘れた形（途中で切れた形）を、この 1 つの決まりで扱う。
 * </speak> の後ろの文章は範囲に入れない。
 * @param {{ index: number, tag: string }[]} tags  findSpeakTagsOutsideCode() の結果
 * @returns {{ openAt: number, start: number, end: number } | null}  openAt は <speak> の位置、[start, end) が要約の中身。<speak> がなければ null
 */
function findSummaryRange(tags, textLength) {
  const openIndex = tags.findLastIndex(({ tag }) => tag === SPEAK_OPEN);
  if (openIndex === -1) return null;
  const openAt = tags[openIndex].index;
  // 最後の <speak> のあとにあるタグは、どれも </speak>。その最初のもので閉じる
  const close = tags[openIndex + 1];
  return { openAt, start: openAt + SPEAK_OPEN.length, end: close ? close.index : textLength };
}

/** 文章から、tags のタグの文字を取り除く（tags は前から順に並んでいること） */
function removeTags(text, tags) {
  let result = '';
  let from = 0;
  for (const { index, tag } of tags) {
    result += text.slice(from, index);
    from = index + tag.length;
  }
  return result + text.slice(from);
}

/** 全文として読む文章。コードの外のタグの文字を取り除いてから、Markdown を除く（コードの中のタグは、タグの話の一部なので残す） */
function fullTextWithoutTags(text, tags) {
  return new TextProcessor().process(removeTags(text, tags));
}

/**
 * 返事から読む文章を作る。
 * - 要約（findSummaryRange）があれば、その中身を trim して、そのまま読む（Markdown の除去はしない）
 * - 要約が空（空白だけ）なら、その <speak> より前の本文を全文として読む
 * - <speak> がなければ、返事の全文を読む
 * 全文として読むときは、コードの外の <speak> と </speak> の文字を取り除く。
 */
function buildSpeechText(message) {
  const tags = findSpeakTagsOutsideCode(message);
  const summary = findSummaryRange(tags, message.length);
  if (summary === null) return fullTextWithoutTags(message, tags);
  const summaryText = message.slice(summary.start, summary.end).trim();
  if (summaryText) return summaryText;
  return fullTextWithoutTags(
    message.slice(0, summary.openAt),
    tags.filter(({ index }) => index < summary.openAt),
  );
}

module.exports = { TextProcessor, buildSpeechText, extractLastTurnText };
