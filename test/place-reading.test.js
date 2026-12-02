/**
 * 作業の場所の読み方（scripts/lib/place-reading.js）のテスト
 *   node --test test/*.test.js
 *
 * パスはすべて偽のもの（例の値）。Mac の形と Windows の形の両方を、どちらの OS でも確かめる（パスの扱いは env.pathApi で決まる）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readPlace, joinPlaces, readAccount, readFolderName } = require('../scripts/lib/place-reading');

const MAC = { pathApi: path.posix, homePlacePath: '/Users/taro', realHomePlacePath: '/Users/taro' };
const WIN = { pathApi: path.win32, homePlacePath: 'C:\\Users\\taro', realHomePlacePath: 'C:\\Users\\taro' };
const CLOUD = '/Users/taro/Library/CloudStorage';
/** 濁点を分けた形（NFD）の「マイドライブ」。Mac のファイル名はこの形のことがある */
const MY_DRIVE_NFD = 'マイドライブ'.normalize('NFD');

test('Mac の形: ホームの下はホームのあとから、グーグルドライブは「グーグルドライブ、（アカウント）、」から、それ以外は一番上から読む', () => {
  // [説明, 場所のフォルダ, 読み方]
  const cases = [
    ['ホームの下（頭の記号を落とし、名前の中の記号はスペースにする）', '/Users/taro/_projects/voice-reply', 'projects、voice reply'],
    ['ホームの下の 1 段だけ', '/Users/taro/notes', 'notes'],
    ['ホームそのものは、読む名前がない', '/Users/taro', ''],
    ['頭のドットも記号として落とす', '/Users/taro/.claude', 'claude'],
    [
      'マイドライブ（gmail.com は @ の前だけ。数字は 1 桁ずつ。頭の「数字＋_」は外す）',
      `${CLOUD}/GoogleDrive-taro1234@gmail.com/マイドライブ/020_家族共有/010_写真`,
      'グーグルドライブ、taro 1 2 3 4、家族共有、写真',
    ],
    [
      'マイドライブ（会社のアカウントは @ の前と、@ のすぐあとから最初のドットまで）',
      `${CLOUD}/GoogleDrive-taro.yamada@example.co.jp/マイドライブ/COMPANY-A/600_経理`,
      'グーグルドライブ、taro yamada、example、COMPANY A、経理',
    ],
    ['マイドライブそのもの', `${CLOUD}/GoogleDrive-taro1234@gmail.com/マイドライブ`, 'グーグルドライブ、taro 1 2 3 4'],
    ['英語の My Drive', `${CLOUD}/GoogleDrive-taro1234@gmail.com/My Drive/notes`, 'グーグルドライブ、taro 1 2 3 4、notes'],
    ['濁点を分けた形（NFD）のマイドライブ', `${CLOUD}/GoogleDrive-taro1234@gmail.com/${MY_DRIVE_NFD}/メモ`, 'グーグルドライブ、taro 1 2 3 4、メモ'],
    ['共有ドライブ', `${CLOUD}/GoogleDrive-taro1234@gmail.com/共有ドライブ/チーム`, 'グーグルドライブ、taro 1 2 3 4、共有ドライブ、チーム'],
    ['英語の Shared drives', `${CLOUD}/GoogleDrive-taro1234@gmail.com/Shared drives/Team X`, 'グーグルドライブ、taro 1 2 3 4、共有ドライブ、Team X'],
    ['マイドライブでも共有ドライブでもない所は、アカウントのあとにそのまま読む', `${CLOUD}/GoogleDrive-taro1234@gmail.com/その他のパソコン/PC`, 'グーグルドライブ、taro 1 2 3 4、その他のパソコン、PC'],
    ['アカウントのフォルダそのもの', `${CLOUD}/GoogleDrive-taro1234@gmail.com`, 'グーグルドライブ、taro 1 2 3 4'],
    ['CloudStorage の下でも、グーグルドライブでなければホームの下として読む', `${CLOUD}/OneDrive-Personal/docs`, 'Library、CloudStorage、OneDrive Personal、docs'],
    ['Library の下でも、CloudStorage でなければホームの下として読む', '/Users/taro/Library/Preferences/app', 'Library、Preferences、app'],
    ['ホームの外は一番上から読む', '/opt/tools', 'opt、tools'],
    ['一番上そのものは、読む名前がない', '/', ''],
  ];
  for (const [label, dir, expected] of cases) {
    assert.equal(readPlace(dir, MAC), expected, label);
  }
});

test('Windows の形: ドライブは「（文字）ドライブ」と読み、グーグルドライブは「（文字）ドライブ、グーグルドライブ、」から読む', () => {
  // [説明, 場所のフォルダ, 読み方]
  const cases = [
    ['ホームの下', 'C:\\Users\\taro\\_projects\\voice-reply', 'projects、voice reply'],
    ['ホームの下（大文字と小文字が違っても、ホームの下として読む）', 'c:\\users\\taro\\_projects\\voice-reply', 'projects、voice reply'],
    ['マイドライブ', 'G:\\マイドライブ\\020_家族共有\\010_写真', 'Gドライブ、グーグルドライブ、家族共有、写真'],
    ['マイドライブそのもの', 'G:\\マイドライブ', 'Gドライブ、グーグルドライブ'],
    ['英語の My Drive', 'H:\\My Drive\\COMPANY-A\\600_経理', 'Hドライブ、グーグルドライブ、COMPANY A、経理'],
    ['共有ドライブ（名前の中の「・」もスペースにする）', 'G:\\共有ドライブ\\チーム・資料', 'Gドライブ、グーグルドライブ、共有ドライブ、チーム 資料'],
    ['英語の Shared drives', 'G:\\Shared drives\\Team X', 'Gドライブ、グーグルドライブ、共有ドライブ、Team X'],
    ['グーグルドライブ以外のドライブ', 'D:\\data', 'Dドライブ、data'],
    ['ドライブの一番上（マイドライブの外）は、グーグルドライブとして読まない', 'G:\\', 'Gドライブ'],
    ['ホームの外の C ドライブ', 'C:\\tools\\bin', 'Cドライブ、tools、bin'],
    ['ネットワークの場所（ドライブの文字がない）は、サーバーと共有の名前から読む', '\\\\server\\share\\docs', 'server share、docs'],
  ];
  for (const [label, dir, expected] of cases) {
    assert.equal(readPlace(dir, WIN), expected, label);
  }
});

test('フォルダの名前: 頭の「数字＋_」を外し、名前の中の記号と空白は半角スペースに、頭と終わりの記号は落とす', () => {
  // [説明, 名前, 読み方]
  const cases = [
    ['頭の「数字＋_」を外す', '020_家族共有', '家族共有'],
    ['「数字＋_」だけの名前は、読む名前がない', '010_', ''],
    ['頭の「_」だけ（数字がない）は、記号として落とす', '_projects', 'projects'],
    ['途中の「_」はスペースにする', 'my_notes', 'my notes'],
    ['数字だけの名前はそのまま読む', '2024', '2024'],
    ['続いた記号と空白は 1 つのスペースにする', 'a -- b', 'a b'],
    ['全角の記号と全角の空白もスペースにする', '【重要】資料　まとめ', '重要 資料 まとめ'],
    ['長音（ー）は記号ではない', 'データ', 'データ'],
    ['頭と終わりの記号は落とす', '(old)', 'old'],
    ['記号だけの名前は、読む名前がない', '___', ''],
    ['濁点を分けた形（NFD）は、まとめた形（NFC）にそろえる', 'ドライブ'.normalize('NFD'), 'ドライブ'],
  ];
  for (const [label, name, expected] of cases) {
    assert.equal(readFolderName(name), expected, label);
  }
});

test('アカウント: gmail.com は @ の前だけ、それ以外は @ のすぐあとから最初のドットまでも読み、数字は 1 桁ずつ読ませる', () => {
  // [説明, アカウント, 読み方]
  const cases = [
    ['gmail.com', 'taro1234@gmail.com', 'taro 1 2 3 4'],
    ['gmail.com は大文字でも同じ', 'taro@GMail.COM', 'taro'],
    ['会社のアカウント', 'taro.yamada@example.co.jp', 'taro yamada、example'],
    ['@ のあとの名前の中の記号もスペースにする', 'taro@my-company.example', 'taro、my company'],
    ['@ のあとの数字も 1 桁ずつ読ませる', 'taro@co2.example.jp', 'taro、co 2'],
    ['記号のあとの数字も、スペースは 1 つにする', 'taro.12@example.com', 'taro 1 2、example'],
    ['@ がなければ、全体を 1 つの名前として読む', 'taro.yamada', 'taro yamada'],
    ['@ の前が記号だけなら、@ のあとだけを読む', '_@example.com', 'example'],
  ];
  for (const [label, account, expected] of cases) {
    assert.equal(readAccount(account), expected, label);
  }
});

test('いくつかの場所は、触った順に「と」でつなぎ、読む名前がない場所は飛ばす', () => {
  // [説明, 場所の読み方の並び, つないだもの]
  const cases = [
    ['なし', [], ''],
    ['1 つ', ['projects、voice reply'], 'projects、voice reply'],
    ['2 つ', ['projects、voice reply', 'claude'], 'projects、voice replyとclaude'],
    ['読む名前がない場所は飛ばす', ['', 'Gドライブ、グーグルドライブ', ''], 'Gドライブ、グーグルドライブ'],
    ['読む名前がない場所だけなら空文字', ['', ''], ''],
  ];
  for (const [label, readings, expected] of cases) {
    assert.equal(joinPlaces(readings), expected, label);
  }
});
