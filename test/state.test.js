/**
 * 読み上げのオン・オフ（scripts/lib/state.js）のテスト: データフォルダの disabled ファイルで決まる
 *   node --test test/*.test.js
 *
 * /voice-reply:toggle で切り替えたときのふるまいは、toggle.test.js で確かめる。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const { isEnabled, setEnabled } = require('../scripts/lib/state');

test('setEnabled(false) はデータフォルダ（なければ作る）に disabled を作ってオフにし、setEnabled(true) は disabled を消してオンにする', (t) => {
  const dataDir = path.join(h.makeWorkDir(t), 'data');
  const disabled = path.join(dataDir, 'disabled');
  assert.equal(isEnabled(dataDir), true, '初めはオン（データフォルダもない）');

  // [説明, 切り替える状態, そのあとの isEnabled(), disabled があるか]
  const steps = [
    ['オフにする: データフォルダを作り、disabled を作る', false, false, true],
    ['オフのまま、もう一度オフにしても例外にしない', false, false, true],
    ['オンにする: disabled を消す', true, true, false],
    ['オンのまま、もう一度オンにしても例外にしない（消す disabled がない）', true, true, false],
  ];
  for (const [label, enabled, expected, exists] of steps) {
    setEnabled(dataDir, enabled);
    assert.equal(isEnabled(dataDir), expected, label);
    assert.equal(fs.existsSync(disabled), exists, label);
  }
});
