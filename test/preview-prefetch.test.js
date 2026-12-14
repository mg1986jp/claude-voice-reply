/**
 * 声を選ぶ画面の、試し聞きの裏での用意（scripts/voices/preview-prefetch.js）のテスト: 近い順、人数、待つ時間、試し聞きの声を作っている間、
 * エンジンごとに 1 つずつ、焦点が動いたとき、閉じたとき、読み込む段と作る段、用意できなかった声、進めている途中の段を待つ
 *   npm test
 *
 * エンジンも声も使わない。
 * - 声（items の voice()）は、このテストの偽物にする。どのメソッドも、呼ばれたら calls に入れて、テストが answer() で答えるまで待つ
 * - 待つ時間（setTimeout）は、node:test の偽の時計で進める（tick()）
 *
 * テストの中に条件分岐の文や三項演算子は書かない（分岐は表から引く）。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PreviewPrefetcher, EngineActivity, PREFETCH_DELAY_MS, PREFETCH_LIMITS } = require('../scripts/voices/preview-prefetch');

/** 進められる処理を、全部進める（偽の時計は setTimeout だけを進めるので、setImmediate は本物） */
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * 裏での用意を作る。返すもの:
 *   prefetcher
 *   item(engine, id)   setNearby() に渡す声（key は `${engine}:${id}`）。voice() は偽の声を作る（作った回数は made に数える）
 *   calls              偽の声のメソッドが呼ばれた順の記録: { key, method, text, settled }
 *   pending()          まだ答えていない呼び出し（`${key} ${method}`）
 *   answer(key, method, value)  その声の、まだ答えていないそのメソッドに value で答え、進められる処理を進める
 *   fail(key, method)           その呼び出しを reject する
 *   tick(ms)           偽の時計を ms 進め、進められる処理を進める
 */
function setUp(t, options) {
  // 同じテストの中で作り直すときは、前の偽の時計を戻してから進め直す
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prefetcher = new PreviewPrefetcher(options);
  const calls = [];
  const made = {};
  const call = (key, method, text) =>
    new Promise((resolve, reject) => {
      calls.push({ key, method, text, settled: false, resolve, reject });
    });
  const item = (engine, id) => {
    const key = `${engine}:${id}`;
    return {
      engine,
      key,
      text: `こんにちは、${id}です。`,
      voice: () => {
        made[key] = (made[key] ?? 0) + 1;
        return {
          canPlayAtOnce: (text) => call(key, 'canPlayAtOnce', text),
          isLoaded: () => call(key, 'isLoaded'),
          preload: () => call(key, 'preload'),
          storeFirstSentence: (text) => call(key, 'storeFirstSentence', text),
        };
      },
    };
  };
  const find = (key, method) => calls.find((entry) => entry.key === key && entry.method === method && !entry.settled);
  const settle = async (key, method, how) => {
    const entry = find(key, method);
    assert.ok(entry, `${key} ${method} が呼ばれている`);
    entry.settled = true;
    how(entry);
    await flush();
  };
  return {
    prefetcher,
    item,
    calls,
    made,
    pending: () => calls.filter((entry) => !entry.settled).map((entry) => `${entry.key} ${entry.method}`),
    answer: (key, method, value) => settle(key, method, (entry) => entry.resolve(value)),
    fail: (key, method) => settle(key, method, (entry) => entry.reject(new Error('injected by test'))),
    tick: async (ms) => {
      t.mock.timers.tick(ms);
      await flush();
    },
  };
}

/** その声を、取ってあると答えて終える（canPlayAtOnce() に true） */
const alreadyStored = (ctx, key) => ctx.answer(key, 'canPlayAtOnce', true);
/** その声を、読み込み済みで、1 文目を作って取っておけたと答えて終える */
async function storedNow(ctx, key) {
  await ctx.answer(key, 'canPlayAtOnce', false);
  await ctx.answer(key, 'isLoaded', true);
  await ctx.answer(key, 'storeFirstSentence', true);
}

test('決めた値: 待つ時間は 500ms、人数は AivisSpeech Engine が 2 人、VOICEVOX ENGINE が 4 人（上下 2 人ずつ）', () => {
  assert.equal(PREFETCH_DELAY_MS, 500);
  assert.deepEqual(PREFETCH_LIMITS, { aivisspeech: 2, voicevox: 4 });
});

test('setNearby() から 500ms たってから、渡された順（近い順）に始める。エンジンごとに 1 つずつ進め、エンジンが違えば並べて進める', async (t) => {
  const ctx = setUp(t);
  ctx.prefetcher.setNearby([ctx.item('voicevox', 3), ctx.item('aivisspeech', 1), ctx.item('voicevox', 2), ctx.item('aivisspeech', 2)]);
  await ctx.tick(PREFETCH_DELAY_MS - 1);
  assert.deepEqual(ctx.pending(), [], '500ms たつまでは始めない');
  await ctx.tick(1);
  assert.deepEqual(ctx.pending(), ['voicevox:3 canPlayAtOnce', 'aivisspeech:1 canPlayAtOnce'], 'エンジンごとに、先頭の 1 つ');
  assert.equal(ctx.calls[0].text, 'こんにちは、3です。', '試し聞きの文で確かめる');
  await alreadyStored(ctx, 'voicevox:3');
  assert.deepEqual(ctx.pending(), ['aivisspeech:1 canPlayAtOnce', 'voicevox:2 canPlayAtOnce'], '終わったら、同じエンジンの次を始める');
  await alreadyStored(ctx, 'aivisspeech:1');
  await alreadyStored(ctx, 'voicevox:2');
  await alreadyStored(ctx, 'aivisspeech:2');
  assert.deepEqual(ctx.pending(), [], '全部終えたら、何もしない');
});

test('人数は、エンジンごとに、渡された順で上限まで（上限のないエンジンは用意しない）', async (t) => {
  const ctx = setUp(t);
  const aivis = [1, 2, 3].map((id) => ctx.item('aivisspeech', id));
  const voicevox = [1, 2, 3, 4, 5].map((id) => ctx.item('voicevox', id));
  ctx.prefetcher.setNearby([...aivis, ...voicevox, ctx.item('other', 1)]);
  await ctx.tick(PREFETCH_DELAY_MS);
  for (const id of [1, 2]) await alreadyStored(ctx, `aivisspeech:${id}`);
  for (const id of [1, 2, 3, 4]) await alreadyStored(ctx, `voicevox:${id}`);
  assert.deepEqual(ctx.pending(), []);
  assert.deepEqual(Object.keys(ctx.made).sort(), ['aivisspeech:1', 'aivisspeech:2', 'voicevox:1', 'voicevox:2', 'voicevox:3', 'voicevox:4']);
});

test('focusMoved() と setNearby() のたびに、500ms を数え直す。焦点が動いたら（setNearby）、まだ始めていない声は捨てて、新しい順で並べ直す。始めた段は止めず、終わってから新しい順で進める', async (t) => {
  const ctx = setUp(t);
  ctx.prefetcher.setNearby([ctx.item('voicevox', 1), ctx.item('voicevox', 2)]);
  await ctx.tick(400);
  ctx.prefetcher.focusMoved();
  await ctx.tick(PREFETCH_DELAY_MS - 1);
  assert.deepEqual(ctx.pending(), [], 'focusMoved() から数え直す');
  await ctx.tick(1);
  assert.deepEqual(ctx.pending(), ['voicevox:1 canPlayAtOnce']);
  ctx.prefetcher.setNearby([ctx.item('voicevox', 5), ctx.item('voicevox', 2)]);
  await alreadyStored(ctx, 'voicevox:1');
  assert.deepEqual(ctx.pending(), [], '始めた段は終えるが、次は 500ms たつまで始めない');
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), ['voicevox:5 canPlayAtOnce'], '新しい順で進める');
  await alreadyStored(ctx, 'voicevox:5');
  await alreadyStored(ctx, 'voicevox:2');
  assert.equal(ctx.made['voicevox:1'], 1, '捨てた声は、もう用意しない');
});

test('試し聞きの声を作っている間は、どのエンジンでも始めない。作り終えたら（どのエンジンも空いたら）始める', async (t) => {
  const ctx = setUp(t);
  const voicevox = ctx.prefetcher.activity('voicevox');
  assert.equal(ctx.prefetcher.activity('voicevox'), voicevox, 'エンジンごとに 1 つ');
  voicevox.begin();
  ctx.prefetcher.setNearby([ctx.item('aivisspeech', 1), ctx.item('voicevox', 1)]);
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), [], 'VOICEVOX ENGINE の試し聞きの間は、AivisSpeech Engine の声も始めない');
  voicevox.end();
  await flush();
  assert.deepEqual(ctx.pending(), ['aivisspeech:1 canPlayAtOnce', 'voicevox:1 canPlayAtOnce'], '空いたら始める');
  // 進めている途中に試し聞きが来た: 進めている段は終えるが、次の段は始めない
  ctx.prefetcher.activity('aivisspeech').begin();
  await ctx.answer('aivisspeech:1', 'canPlayAtOnce', false);
  await ctx.answer('voicevox:1', 'canPlayAtOnce', false);
  assert.deepEqual(ctx.pending(), ['aivisspeech:1 isLoaded', 'voicevox:1 isLoaded'], '1 つの段の中は、そのまま続ける');
  await ctx.answer('aivisspeech:1', 'isLoaded', false);
  await ctx.answer('aivisspeech:1', 'preload', true);
  assert.deepEqual(ctx.pending(), ['voicevox:1 isLoaded'], '読み込ませる段を終えたら、作る段は、試し聞きが終わるまで始めない');
  ctx.prefetcher.activity('aivisspeech').end();
  await flush();
  assert.deepEqual(ctx.pending(), ['voicevox:1 isLoaded', 'aivisspeech:1 canPlayAtOnce'], '空いたら、作る段を始める');
});

test('焦点が止まるのを待っている間に、試し聞きの声を作り終えても、500ms たつまでは始めない', async (t) => {
  const ctx = setUp(t);
  const activity = ctx.prefetcher.activity('voicevox');
  activity.begin();
  ctx.prefetcher.setNearby([ctx.item('voicevox', 1)]);
  activity.end();
  await flush();
  assert.deepEqual(ctx.pending(), []);
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), ['voicevox:1 canPlayAtOnce']);
});

test('読み込んでいないモデルは、読み込ませる段（preload）を進めてから、別の段で 1 文目を作る。読み込ませたあとと、読み込んであるか分からない（null）ときは、読み込ませずに作る', async (t) => {
  // [説明, isLoaded() の答え, 呼ぶメソッドの順]
  const cases = [
    ['読み込んでいない', false, ['canPlayAtOnce', 'isLoaded', 'preload', 'canPlayAtOnce', 'storeFirstSentence']],
    ['読み込んである', true, ['canPlayAtOnce', 'isLoaded', 'storeFirstSentence']],
    ['分からない', null, ['canPlayAtOnce', 'isLoaded', 'storeFirstSentence']],
  ];
  for (const [label, loaded, methods] of cases) {
    const ctx = setUp(t);
    ctx.prefetcher.setNearby([ctx.item('voicevox', 1)]);
    await ctx.tick(PREFETCH_DELAY_MS);
    const answers = { canPlayAtOnce: false, isLoaded: loaded, preload: true, storeFirstSentence: true };
    for (const method of methods) await ctx.answer('voicevox:1', method, answers[method]);
    assert.deepEqual(ctx.calls.map(({ method }) => method), methods, label);
    assert.deepEqual(ctx.calls.find(({ method }) => method === 'storeFirstSentence').text, 'こんにちは、1です。', `${label}: 試し聞きの文で作る`);
    assert.deepEqual(ctx.pending(), [], `${label}: 取っておけたら終わり`);
  }
});

test('用意できた声は、setNearby() のたびに、取ってあるかを確かめ直す（読み込ませる段も、もう一度進める）。用意できなかった声（取っておけない、例外）は、その prefetcher では、もう用意しない', async (t) => {
  const ctx = setUp(t);
  const items = [ctx.item('voicevox', 1), ctx.item('voicevox', 2), ctx.item('voicevox', 3)];
  ctx.prefetcher.setNearby(items);
  await ctx.tick(PREFETCH_DELAY_MS);
  await ctx.answer('voicevox:1', 'canPlayAtOnce', false);
  await ctx.answer('voicevox:1', 'isLoaded', false);
  await ctx.answer('voicevox:1', 'preload', true);
  await ctx.answer('voicevox:1', 'canPlayAtOnce', false);
  await ctx.answer('voicevox:1', 'storeFirstSentence', true);
  await ctx.answer('voicevox:2', 'canPlayAtOnce', false);
  await ctx.answer('voicevox:2', 'isLoaded', true);
  await ctx.answer('voicevox:2', 'storeFirstSentence', false);
  await ctx.fail('voicevox:3', 'canPlayAtOnce');
  assert.deepEqual(ctx.pending(), []);

  ctx.prefetcher.setNearby(items);
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), ['voicevox:1 canPlayAtOnce'], '用意できた声だけを確かめ直す');
  await ctx.answer('voicevox:1', 'canPlayAtOnce', false);
  assert.deepEqual(ctx.pending(), ['voicevox:1 isLoaded'], '取ってなければ（消えていれば）、読み込んであるかから確かめ直す');
  await ctx.answer('voicevox:1', 'isLoaded', true);
  await ctx.answer('voicevox:1', 'storeFirstSentence', true);
  assert.deepEqual(ctx.pending(), [], '用意できなかった声は、もう用意しない');

  // 画面を開き直した（新しい prefetcher）: 用意できなかった声も、また用意する
  const reopened = setUp(t);
  reopened.prefetcher.setNearby([reopened.item('voicevox', 2)]);
  await reopened.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(reopened.pending(), ['voicevox:2 canPlayAtOnce']);
});

test('声を作れないとき（voice() が例外を投げた）も、用意できなかった声として、ほかの声に進む', async (t) => {
  const ctx = setUp(t);
  const broken = { ...ctx.item('voicevox', 1), voice: () => {
    throw new Error('injected by test');
  } };
  ctx.prefetcher.setNearby([broken, ctx.item('voicevox', 2)]);
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), ['voicevox:2 canPlayAtOnce']);
});

test('close() のあとは始めない（数えている途中でも、試し聞きが終わっても、進めていた段が終わっても）。close() のあとの setNearby() と focusMoved() は何もしない', async (t) => {
  const ctx = setUp(t);
  ctx.prefetcher.close();
  ctx.prefetcher.setNearby([ctx.item('voicevox', 1)]);
  ctx.prefetcher.focusMoved();
  await ctx.tick(PREFETCH_DELAY_MS);
  assert.deepEqual(ctx.pending(), [], '数える前に閉じた');

  const counting = setUp(t);
  counting.prefetcher.setNearby([counting.item('voicevox', 1)]);
  await counting.tick(PREFETCH_DELAY_MS - 1);
  counting.prefetcher.close();
  await counting.tick(1);
  assert.deepEqual(counting.pending(), [], '数えている途中に閉じた');

  const running = setUp(t);
  const activity = running.prefetcher.activity('aivisspeech');
  running.prefetcher.setNearby([running.item('voicevox', 1), running.item('voicevox', 2)]);
  await running.tick(PREFETCH_DELAY_MS);
  activity.begin();
  running.prefetcher.close();
  await alreadyStored(running, 'voicevox:1');
  activity.end();
  await flush();
  assert.deepEqual(running.pending(), [], '進めていた段が終わっても、試し聞きが終わっても、次を始めない');
});

test('inFlight(key) は、その声の段を進めている途中なら、その段が終わったら resolve する Promise。途中でなければ null', async (t) => {
  const ctx = setUp(t);
  assert.equal(ctx.prefetcher.inFlight('voicevox:1'), null, '始める前');
  ctx.prefetcher.setNearby([ctx.item('voicevox', 1), ctx.item('voicevox', 2)]);
  await ctx.tick(PREFETCH_DELAY_MS);
  const waiting = ctx.prefetcher.inFlight('voicevox:1');
  assert.equal(ctx.prefetcher.inFlight('voicevox:2'), null, 'まだ始めていない声');
  let done = false;
  waiting.then(() => {
    done = true;
  });
  await ctx.answer('voicevox:1', 'canPlayAtOnce', false);
  await ctx.answer('voicevox:1', 'isLoaded', true);
  assert.equal(done, false, '段が終わるまで resolve しない');
  await ctx.answer('voicevox:1', 'storeFirstSentence', true);
  assert.equal(done, true, '段が終わったら resolve する');
  assert.equal(ctx.prefetcher.inFlight('voicevox:1'), null, '終わったあと');
  await ctx.fail('voicevox:2', 'canPlayAtOnce');
  assert.equal(ctx.prefetcher.inFlight('voicevox:2'), null, '用意できなかったときも、終わったら null');
});

test('settled() は、進めている途中の段が、どのエンジンのものも終わったら resolve する（失敗しても reject しない）。途中の段がなければ、すぐに resolve する', async (t) => {
  const ctx = setUp(t);
  await ctx.prefetcher.settled();
  ctx.prefetcher.setNearby([ctx.item('voicevox', 1), ctx.item('aivisspeech', 1)]);
  await ctx.tick(PREFETCH_DELAY_MS);
  ctx.prefetcher.close();
  let done = false;
  ctx.prefetcher.settled().then(() => {
    done = true;
  });
  await ctx.fail('voicevox:1', 'canPlayAtOnce');
  assert.equal(done, false, 'もう 1 つのエンジンの段が終わっていない');
  await ctx.answer('aivisspeech:1', 'canPlayAtOnce', false);
  assert.equal(done, false);
  await ctx.answer('aivisspeech:1', 'isLoaded', false);
  await ctx.answer('aivisspeech:1', 'preload', true);
  assert.equal(done, true);
  assert.deepEqual(ctx.pending(), [], '閉じたので、次の段は始めない');
});

test('EngineActivity: begin() の数だけ end() されたら空き（idle）になり、空いたときに、登録したものを呼ぶ。end() を多く呼んでも、数は 0 より減らない', () => {
  const activity = new EngineActivity();
  const idled = [];
  activity.onIdle(() => idled.push('idle'));
  assert.equal(activity.idle, true, '作る前');
  activity.begin();
  activity.begin();
  assert.equal(activity.idle, false);
  activity.end();
  assert.deepEqual([activity.idle, idled], [false, []], '1 つ残っている');
  activity.end();
  assert.deepEqual([activity.idle, idled], [true, ['idle']], '全部終わった');
  activity.end();
  activity.begin();
  assert.equal(activity.idle, false, '多く呼んだ end() は数えない');
});
