/**
 * 作業の場所の読み方（scripts/lib/place-reading.js）のテスト
 *   npm test
 *
 * パスはすべて偽のもの（例の値）。Mac の形と Windows の形の両方を、どちらの OS でも確かめる（パスの扱いは env.pathApi で決まる）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readPlace, readFolderName } = require('../scripts/lib/place-reading');

const MAC = { pathApi: path.posix };
const WIN = { pathApi: path.win32 };
const CLOUD = '/Users/taro/Library/CloudStorage/GoogleDrive-taro1234@gmail.com';

test('場所の読み方: Mac の形も Windows の形も、最後のフォルダの名前だけを読み、そこまでの道のりは読まない', () => {
  // [説明, env, 場所のフォルダ, 読み方]
  const cases = [
    ['Mac: ホームの下', MAC, '/Users/taro/_projects/voice-reply', 'voice reply'],
    ['Mac: ホームの外', MAC, '/opt/tools', 'tools'],
    ['Mac: グーグルドライブの深い所（アカウントも、上のフォルダも読まない）', MAC, `${CLOUD}/マイドライブ/020_家族共有/010_写真`, '010 写真'],
    ['Mac: マイドライブそのもの', MAC, `${CLOUD}/マイドライブ`, 'マイドライブ'],
    ['Windows: ホームの下', WIN, 'C:\\Users\\taro\\_projects\\voice-reply', 'voice reply'],
    ['Windows: グーグルドライブの深い所（ドライブの文字も、上のフォルダも読まない）', WIN, 'G:\\マイドライブ\\020_家族共有\\010_写真', '010 写真'],
    ['Windows: ほかのドライブ', WIN, 'D:\\data', 'data'],
    ['Windows: ネットワークの場所', WIN, '\\\\server\\share\\docs', 'docs'],
    ['Windows: ドライブの一番上は、読む名前がない', WIN, 'D:\\', ''],
    ['記号だけの名前のフォルダは、読む名前がない（上のフォルダの名前も読まない）', MAC, '/Users/taro/notes/___', ''],
  ];
  for (const [label, env, dir, expected] of cases) {
    assert.equal(readPlace(dir, env), expected, label);
  }
});

test('フォルダの名前: 頭の番号も読み、名前の中の記号と空白は半角スペースに、頭と終わりの記号は落とす', () => {
  // [説明, 名前, 読み方]
  const cases = [
    ['頭の番号も読む（番号のあとの「_」はスペースにする）', '090_ハック', '090 ハック'],
    ['番号と「_」だけの名前は、番号を読む', '010_', '010'],
    ['数字だけの名前はそのまま読む', '2024', '2024'],
    ['頭の「_」は落とす', '_projects', 'projects'],
    ['頭のドットも記号として落とす', '.claude', 'claude'],
    ['途中の「_」と「-」はスペースにする', 'my_notes-old', 'my notes old'],
    ['続いた記号と空白は 1 つのスペースにする', 'a -- b', 'a b'],
    ['全角の記号と全角の空白もスペースにする', '【重要】資料　まとめ・控え', '重要 資料 まとめ 控え'],
    ['長音（ー）は記号ではない', 'データ', 'データ'],
    ['頭と終わりの記号は落とす', '(old)', 'old'],
    ['記号だけの名前は、読む名前がない', '___', ''],
    ['濁点を分けた形（NFD）は、まとめた形（NFC）にそろえる', 'ドライブ'.normalize('NFD'), 'ドライブ'],
  ];
  for (const [label, name, expected] of cases) {
    assert.equal(readFolderName(name), expected, label);
  }
});
