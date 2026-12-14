/**
 * 選んだ声（scripts/lib/voice-settings.js）のテスト: current-voice.json の読み方と、setup の worker の書き方（上書きしない）と、
 * 声を選ぶ画面の書き方（置き換える）と、なくなった声を初期の声に戻すときの書き方（変わっていなければ置き換える）
 *   npm test
 *
 * worker と画面が同時に書くときは、画面の書き方（writeVoice()。別の名前に書いてから rename で置き換える。lib/voice-settings.js の
 * 頭の説明）を、このテストの中で 2 つの段に分けて真似て、worker の書き方と入り混じっても、画面で選んだ声が残ることを確かめる
 * （一時ファイルの名前は pid で決まり、同じプロセスの中では worker と重なるので、真似るときは別の名前にする）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { readVoice, hasVoiceFile, writeVoiceIfAbsent, writeVoice, writeVoiceIfSame } = require('../scripts/lib/voice-settings');

const voiceFile = (dataDir) => path.join(dataDir, 'current-voice.json');
/** writeVoiceIfAbsent() と writeVoice() が使う一時ファイル */
const workerTemp = (dataDir) => path.join(dataDir, `current-voice.json.${process.pid}.tmp`);

/** setup の worker が書く声（VOICEVOX ENGINE の初期の声） */
const ZUNDAMON = { engine: 'voicevox', speakerUuid: 'zundamon-uuid', styleId: 3, speakerName: 'ずんだもん', styleName: 'ノーマル' };
/** 画面で選ぶ声 */
const CHOSEN = { engine: 'aivisspeech', speakerUuid: 'mao-uuid', styleId: 888753761, speakerName: 'まお', styleName: 'あまあま', osVoice: 'Kyoko' };

/** readVoice() が返す形（osVoice がないときは null） */
const asRead = (voice) => ({ osVoice: null, ...voice });

/**
 * 声を選ぶ画面の書き方（writeVoice()）を真似る。別の名前に書く段（write）と、rename で current-voice.json に置き換える段（rename）を
 * 分けて返す（一時ファイルは、worker と重ならない名前にする）
 */
function screenWriter(dataDir, voice) {
  const temp = path.join(dataDir, 'current-voice.json.screen.tmp');
  return {
    write: () => fs.writeFileSync(temp, `${JSON.stringify(voice)}\n`),
    rename: () => fs.renameSync(temp, voiceFile(dataDir)),
  };
}

test('readVoice() は、current-voice.json を、形が合うときだけ読む。ないとき、読めないとき、形が合わないときは null（声を選んでいない）', (t) => {
  assert.equal(readVoice(null), null, 'データフォルダが渡されない');
  assert.equal(readVoice(''), null, 'データフォルダが空の文字');
  assert.equal(readVoice(h.makeWorkDir(t)), null, 'current-voice.json がない');
  // [説明, current-voice.json の中身, 読んだ結果]
  const cases = [
    ['JSON でない', '{', null],
    ['null', 'null', null],
    ['engine が文字列でない', JSON.stringify({ engine: 1, styleId: 3 }), null],
    ['OS の声', JSON.stringify({ engine: 'os', osVoice: 'Kyoko', styleId: 3 }), { engine: 'os', osVoice: 'Kyoko' }],
    ['OS の声で、osVoice が文字列でない', JSON.stringify({ engine: 'os', osVoice: 1 }), { engine: 'os', osVoice: null }],
    ['エンジンの声', JSON.stringify(CHOSEN), CHOSEN],
    [
      'エンジンの声で、表示用の名前などが文字列でない（null にする。表にないエンジンの名前も、そのまま返す）',
      JSON.stringify({ engine: 'unknown', speakerUuid: 1, styleId: -5, speakerName: [], styleName: {}, osVoice: false }),
      { engine: 'unknown', speakerUuid: null, styleId: -5, speakerName: null, styleName: null, osVoice: null },
    ],
    ['エンジンの声で、スタイル ID がない', JSON.stringify({ engine: 'voicevox' }), null],
    ['エンジンの声で、スタイル ID が整数でない', JSON.stringify({ ...ZUNDAMON, styleId: 1.5 }), null],
    ['エンジンの声で、スタイル ID が文字列', JSON.stringify({ ...ZUNDAMON, styleId: '3' }), null],
  ];
  for (const [label, content, expected] of cases) {
    const dataDir = h.makeWorkDir(t);
    fs.writeFileSync(voiceFile(dataDir), content);
    assert.deepEqual(readVoice(dataDir), expected, label);
  }
});

test('hasVoiceFile() は、current-voice.json があれば、中身が読めなくても true', (t) => {
  const dataDir = h.makeWorkDir(t);
  assert.equal(hasVoiceFile(dataDir), false);
  fs.writeFileSync(voiceFile(dataDir), '{');
  assert.equal(hasVoiceFile(dataDir), true);
});

test('writeVoiceIfAbsent() は、current-voice.json がなければ書いて true を返す（データフォルダがなければ作る）。一時ファイルは残さない', (t) => {
  const dataDir = path.join(h.makeWorkDir(t), 'data');
  assert.equal(writeVoiceIfAbsent(dataDir, ZUNDAMON), true);
  assert.equal(fs.readFileSync(voiceFile(dataDir), 'utf8'), `${JSON.stringify(ZUNDAMON, null, 2)}\n`);
  assert.deepEqual(readVoice(dataDir), asRead(ZUNDAMON));
  assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json']);
});

test('writeVoiceIfAbsent() は、current-voice.json があれば、中身が読めなくても上書きせずに false を返す', (t) => {
  // [説明, 前からある current-voice.json の中身]
  const cases = [
    ['選んだ声がある', JSON.stringify(CHOSEN)],
    ['読めない current-voice.json がある', '{'],
  ];
  for (const [label, content] of cases) {
    const dataDir = h.makeWorkDir(t);
    fs.writeFileSync(voiceFile(dataDir), content);
    assert.equal(writeVoiceIfAbsent(dataDir, ZUNDAMON), false, label);
    assert.equal(fs.readFileSync(voiceFile(dataDir), 'utf8'), content, `${label}: 変えない`);
    assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json'], `${label}: 一時ファイルを残さない`);
  }
});

test('writeVoiceIfAbsent() は、current-voice.json を作れないとき（すでにある、のほか）は例外を投げ、一時ファイルを残さない', (t) => {
  const dataDir = h.makeWorkDir(t);
  const restore = h.hookFs('linkSync', { [workerTemp(dataDir)]: { other: h.throws('EPERM') } });
  t.after(restore);
  assert.throws(() => writeVoiceIfAbsent(dataDir, ZUNDAMON), { code: 'EPERM' });
  restore();
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('前の worker が、current-voice.json を作ったあと一時ファイルを消す前に落ちて、一時ファイルが current-voice.json と同じ中身を指して残っていても、current-voice.json は変わらない', (t) => {
  // 同じ pid の worker が、残った一時ファイル（current-voice.json へのハードリンク）にそのまま書くと、current-voice.json の中身まで書き換わる
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(voiceFile(dataDir), `${JSON.stringify(CHOSEN)}\n`);
  fs.linkSync(voiceFile(dataDir), workerTemp(dataDir));
  assert.equal(writeVoiceIfAbsent(dataDir, ZUNDAMON), false, 'current-voice.json があるので書かない');
  assert.deepEqual(readVoice(dataDir), CHOSEN, '選んであった声のまま');
  assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json'], '残っていた一時ファイルも消す');

  // 一時ファイルだけが残っている（current-voice.json はない）ときは、消してから書く
  const leftoverOnly = h.makeWorkDir(t);
  fs.writeFileSync(workerTemp(leftoverOnly), 'old');
  assert.equal(writeVoiceIfAbsent(leftoverOnly, ZUNDAMON), true);
  assert.deepEqual(readVoice(leftoverOnly), asRead(ZUNDAMON));
  assert.deepEqual(fs.readdirSync(leftoverOnly), ['current-voice.json']);
});

test('writeVoice() は、current-voice.json がなければ書き、あれば（中身が読めなくても）置き換える（データフォルダがなければ作る）。一時ファイルは残さない', (t) => {
  /** データフォルダを作り、content の current-voice.json を置く */
  const place = (content) => (dataDir) => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(voiceFile(dataDir), content);
  };
  // [説明, 前からあるものを用意する関数（データフォルダを受け取る）]
  const cases = [
    ['データフォルダがない', () => {}],
    ['選んだ声がある', place(JSON.stringify(ZUNDAMON))],
    ['読めない current-voice.json がある', place('{')],
  ];
  for (const [label, prepare] of cases) {
    const dataDir = path.join(h.makeWorkDir(t), 'data');
    prepare(dataDir);
    assert.equal(writeVoice(dataDir, CHOSEN), undefined, label);
    assert.equal(fs.readFileSync(voiceFile(dataDir), 'utf8'), `${JSON.stringify(CHOSEN, null, 2)}\n`, label);
    assert.deepEqual(readVoice(dataDir), CHOSEN, label);
    assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json'], `${label}: 一時ファイルを残さない`);
  }
});

test('writeVoice() は、前の処理が残した同じ pid の一時ファイル（current-voice.json へのハードリンク）があっても、書いて置き換え、一時ファイルを残さない', (t) => {
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(voiceFile(dataDir), `${JSON.stringify(ZUNDAMON)}\n`);
  fs.linkSync(voiceFile(dataDir), workerTemp(dataDir));
  writeVoice(dataDir, CHOSEN);
  assert.deepEqual(readVoice(dataDir), CHOSEN);
  assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json']);
});

test('writeVoice() は、置き換えられないときは例外を投げ、current-voice.json を変えず、一時ファイルを残さない', (t) => {
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(voiceFile(dataDir), `${JSON.stringify(ZUNDAMON)}\n`);
  const restore = h.hookFs('renameSync', { [workerTemp(dataDir)]: { other: h.throws('EPERM') } });
  t.after(restore);
  assert.throws(() => writeVoice(dataDir, CHOSEN), { code: 'EPERM' });
  restore();
  assert.deepEqual(readVoice(dataDir), asRead(ZUNDAMON), '前の声のまま');
  assert.deepEqual(fs.readdirSync(dataDir), ['current-voice.json'], '一時ファイルを残さない');
});

test('writeVoiceIfSame() は、選んだ声が、前に読んだもののままなら置き換えて true、ほかの声に変わっていたら、書かずに false を返す。置き換えられないときは例外を投げる', (t) => {
  const restored = { ...CHOSEN, styleId: 888753760, styleName: 'ノーマル' };
  // [説明, 今の current-voice.json, 前に読んだ声, 返す値, 書いたあとの選んだ声]
  const cases = [
    ['同じ声', CHOSEN, CHOSEN, true, restored],
    ['ほかの声に変わった', ZUNDAMON, CHOSEN, false, asRead(ZUNDAMON)],
    ['スタイルだけが変わった', { ...CHOSEN, styleId: 888753762 }, CHOSEN, false, { ...CHOSEN, styleId: 888753762 }],
  ];
  for (const [label, current, expected, result, after] of cases) {
    const dataDir = h.makeWorkDir(t);
    fs.writeFileSync(voiceFile(dataDir), JSON.stringify(current));
    assert.equal(writeVoiceIfSame(dataDir, expected, restored), result, label);
    assert.deepEqual(readVoice(dataDir), after, label);
  }
  const dataDir = h.makeWorkDir(t);
  fs.writeFileSync(voiceFile(dataDir), JSON.stringify(CHOSEN));
  const restore = h.hookFs('renameSync', { [voiceFile(dataDir)]: { other: h.throws('EPERM') } }, { argIndex: 1 });
  t.after(restore);
  assert.throws(() => writeVoiceIfSame(dataDir, CHOSEN, restored), { code: 'EPERM' });
  restore();
  assert.deepEqual(readVoice(dataDir), CHOSEN);
});

test('setup の worker と声を選ぶ画面が同時に書いても、どちらの順でも、画面で選んだ声が残る', (t) => {
  // 画面が先: worker が一時ファイルを書いたあと、current-voice.json を作る直前に、画面が current-voice.json を置き換える → worker は上書きしない
  const screenFirst = h.makeWorkDir(t);
  const screen = screenWriter(screenFirst, CHOSEN);
  const restore = h.hookFs('linkSync', {
    [workerTemp(screenFirst)]: {
      1: (real, args) => {
        screen.write();
        screen.rename();
        return real(...args);
      },
    },
  });
  t.after(restore);
  assert.equal(writeVoiceIfAbsent(screenFirst, ZUNDAMON), false, '画面が先: worker は書かない');
  restore();
  assert.equal(restore.counts[workerTemp(screenFirst)], 1, '画面が置き換えたあとに、worker が current-voice.json を作ろうとした');
  assert.deepEqual(readVoice(screenFirst), CHOSEN, '画面が先: 画面で選んだ声が残る');
  assert.deepEqual(fs.readdirSync(screenFirst), ['current-voice.json'], '画面が先: 一時ファイルを残さない');

  // worker が先: 画面が一時ファイルを書いたあと、置き換える前に、worker が current-voice.json を作る → 画面が置き換える
  const workerFirst = h.makeWorkDir(t);
  const later = screenWriter(workerFirst, CHOSEN);
  later.write();
  assert.equal(writeVoiceIfAbsent(workerFirst, ZUNDAMON), true, 'worker が先: worker が書く');
  assert.deepEqual(readVoice(workerFirst), asRead(ZUNDAMON));
  later.rename();
  assert.deepEqual(readVoice(workerFirst), CHOSEN, 'worker が先: 画面で選んだ声が残る');
  assert.deepEqual(fs.readdirSync(workerFirst), ['current-voice.json'], 'worker が先: 一時ファイルを残さない');
});
