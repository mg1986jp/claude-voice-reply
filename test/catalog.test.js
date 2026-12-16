/**
 * 読み上げエンジンの表（scripts/engines/catalog.js）のテスト: 名前でエンジンを引けること、表の値が、入れる処理と入れ替える処理の前提を
 * 満たしていること
 *   npm test
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ENGINES, GITHUB_URL, findEngine } = require('../scripts/engines/catalog');
const { parseVersion } = require('../scripts/engines/versions');

test('findEngine は、コマンドで使う名前でエンジンを引き、表にない名前では null を返す', () => {
  assert.equal(findEngine('aivisspeech').displayName, 'AivisSpeech Engine');
  assert.equal(findEngine('voicevox').displayName, 'VOICEVOX ENGINE');
  // 大文字や空白は、フック（setup.js）が小文字にして前後の空白を除いてから渡すので、表では同じ名前と見なさない
  for (const name of ['AivisSpeech', 'voicevox ', 'status', '', undefined]) assert.equal(findEngine(name), null, String(name));
});

test('配布物を落とす先は GitHub', () => {
  assert.equal(GITHUB_URL, 'https://github.com');
});

test('どのエンジンも、表の値が入れる処理の前提を満たしている（起動の引数のポート、uuid、OS ごとの値、配布物）', () => {
  assert.deepEqual(
    ENGINES.map((engine) => engine.name),
    ['aivisspeech', 'voicevox'],
  );
  assert.equal(new Set(ENGINES.map((engine) => engine.port)).size, ENGINES.length, 'ポートはエンジンごとに違う');
  for (const engine of ENGINES) {
    const portArg = engine.args.indexOf('--port');
    assert.deepEqual(engine.args.slice(portArg, portArg + 2), ['--port', String(engine.port)], `${engine.name}: --port は port と同じ`);
    assert.match(engine.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, engine.name);
    for (const field of ['executable', 'minOs', 'dataDirs']) {
      assert.deepEqual(Object.keys(engine[field]).sort(), ['darwin', 'win32'], `${engine.name}: ${field} は Mac と Windows の値を持つ`);
    }
    assert.deepEqual(Object.keys(engine.assets).sort(), ['darwin-arm64', 'darwin-x64', 'win32-x64'], engine.name);
    for (const [target, asset] of Object.entries(engine.assets)) {
      assert.ok(asset.root.length > 0, `${engine.name} ${target}: root`);
      assert.ok(asset.files.length > 0, `${engine.name} ${target}: files`);
      for (const file of asset.files) {
        assert.ok(file.name.includes(engine.version), `${engine.name} ${target}: ${file.name} は版の配布物`);
        assert.ok(Number.isSafeInteger(file.size), `${engine.name} ${target}: size は整数`);
        assert.ok(file.size > 0, `${engine.name} ${target}: size は正`);
        assert.match(file.sha256, /^[0-9a-f]{64}$/, `${engine.name} ${target}: sha256`);
      }
    }
    assert.ok(engine.freeSpace > 0, `${engine.name}: freeSpace`);
    for (const field of [engine.sends.items, engine.license, engine.afterInstall, engine.spec.voices, engine.spec.license]) assert.ok(field.length > 0, engine.name);
  }
});

test('どのエンジンも、外に送るものの箇条書きは、文と、その下に続ける行の並び（窓の説明とフックの説明の両方が使う）', () => {
  for (const engine of ENGINES) {
    for (const item of engine.sends.items) {
      assert.ok(item.text.length > 0, `${engine.name}: text`);
      assert.ok(Array.isArray(item.notes), `${engine.name}: notes`);
    }
  }
});

test('どのエンジンも、大きさは「約 （数） GB」の形（窓の説明が、インストール後と初回起動時の追加を足して合計を出すため）', () => {
  for (const engine of ENGINES) {
    for (const size of [engine.sizes.download, engine.sizes.extracted, engine.sizes.firstRun].filter((one) => one !== null)) {
      assert.match(size, /^約 \d+(?:\.\d+)? GB$/, `${engine.name}: ${size}`);
    }
  }
});

test('どのエンジンも、初回起動で落とすものは、大きさ（sizes.firstRun。合計に足す）と仕様（spec.firstRun。初回起動の見出しと「初回起動時の追加」の行）の両方にあるか、両方にない', () => {
  for (const engine of ENGINES) assert.equal(engine.sizes.firstRun === null, engine.spec.firstRun === null, engine.name);
});

test('VOICEVOX ENGINE の声の数は、表の voices の文（real-engine の確かめが読む）と、窓の説明の収録音声で同じ', () => {
  const voicevox = ENGINES.find((engine) => engine.name === 'voicevox');
  const [, characters, styles] = /(\d+) 人・(\d+) スタイル/.exec(voicevox.voices);
  assert.deepEqual(voicevox.spec.voices[0], ['収録音声', `${characters} キャラクター・${styles} スタイル`]);
});

test('どのエンジンも、表の版は 数字.数字.数字（入れ替えるかを、入っている版と版の数字で比べて決めるため。issue #58）', () => {
  // 比べられない版だと、入っている版より新しいと言えず、プラグインを更新しても自動では入れ替わらない（engines/replacer.js の replaceNeeded()）
  for (const engine of ENGINES) assert.notEqual(parseVersion(engine.version), null, `${engine.name}: ${engine.version}`);
});

test('エンジンが自分で書くログは、書くエンジン（AivisSpeech Engine）だけが、Mac と Windows の場所を、エンジンのデータの中に持つ', () => {
  const withOwnLog = ENGINES.filter((engine) => 'logFiles' in engine);
  assert.deepEqual(
    withOwnLog.map((engine) => engine.name),
    ['aivisspeech'],
  );
  for (const engine of withOwnLog) {
    assert.deepEqual(Object.keys(engine.logFiles).sort(), ['darwin', 'win32'], engine.name);
    for (const [platform, logFile] of Object.entries(engine.logFiles)) {
      assert.ok(logFile.startsWith(engine.dataDirs[platform]), `${engine.name} ${platform}: ${logFile}`);
    }
  }
});
