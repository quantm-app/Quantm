import test from 'node:test';
import assert from 'node:assert/strict';
import { phraseMix, longBlendFits, incomingClearsDrop, longPhraseMix, MAX_MIX_SECONDS, LONG_MIX_SECONDS, LONG_MIX_STRETCH } from '../src/js/automix.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const grid = (bpm = 127, extra = {}) => ({ bpm, period: 60 / bpm, offset: 0.1, downbeat: 0.1 + 8 * 60 / bpm, confidence: 0.9, phrase: true, ...extra });
const keys = (relation = 'same', extra = {}) => ({ relation, clash: relation === 'clash', sure: true, confidence: 0.8, ...extra });
const BAR = 4 * 60 / 127;

// everything a good pair has; each test spoils one thing
const good = (extra = {}) => ({ grid: grid(127), gridIn: grid(127), relation: keys('same'), genreStyle: null, base: 1,
  incoming: { downbeat: 12, drop: null, duration: 220 }, ...extra });

test('a pair with compatible keys, a close tempo and firm grids blends over 16 bars (~30 s at 127 BPM)', () => {
  const fit = longBlendFits(good());
  assert.equal(fit.ok, true);
  assert.equal(fit.askBars, 16);
  const plan = longPhraseMix({ grid: grid(127), dur: 240, now: 150, askBars: fit.askBars });
  assert.equal(plan.bars, 16);
  near(plan.span, 16 * BAR);
  assert.ok(plan.span > MAX_MIX_SECONDS, 'longer than the usual 24 s');
  assert.ok(plan.span <= LONG_MIX_SECONDS, 'under the hard cap');
  // the same song and no long blend: today's plan is the 8-bar one
  assert.equal(phraseMix({ grid: grid(127), dur: 240, now: 150 }).bars, 8);
});

test('neighbor and relative keys count, a clash or an unknown key does not', () => {
  assert.equal(longBlendFits(good({ relation: keys('neighbor') })).ok, true);
  assert.equal(longBlendFits(good({ relation: keys('relative') })).ok, true);
  assert.equal(longBlendFits(good({ relation: keys('energy-boost') })).ok, false);
  const clash = longBlendFits(good({ relation: keys('clash') }));
  assert.deepEqual([clash.ok, clash.why], [false, 'keys']);
  assert.equal(longBlendFits(good({ relation: null })).ok, false, 'unknown key');
  assert.equal(longBlendFits(good({ relation: keys('same', { sure: false }) })).ok, false, 'unsure key');
});

test('a tempo that needs a big stretch keeps the usual blend', () => {
  const stretched = longBlendFits(good({ gridIn: grid(127 * 1.06) }));
  assert.deepEqual([stretched.ok, stretched.why], [false, 'tempo']);
  assert.equal(longBlendFits(good({ gridIn: grid(127 * (1 + LONG_MIX_STRETCH / 2)) })).ok, true);
  assert.equal(longBlendFits(good({ gridIn: grid(63.5) })).ok, false, 'half time is not a same-time match');
});

test('shaky beat grids or an unheard downbeat keep the usual blend', () => {
  assert.equal(longBlendFits(good({ grid: grid(127, { confidence: 0.4 }) })).ok, false);
  assert.equal(longBlendFits(good({ gridIn: grid(127, { confidence: 0.4 }) })).ok, false);
  assert.equal(longBlendFits(good({ gridIn: grid(127, { phrase: false }) })).ok, false);
  assert.equal(longBlendFits(good({ grid: null })).ok, false);
});

test('a genre style (hip-hop quick cut, double drop, filter fade) keeps its own behavior', () => {
  for (const genreStyle of ['quickcut', 'doubledrop', 'filterfade']) assert.equal(longBlendFits(good({ genreStyle })).ok, false);
});

test('a short outro bounds the blend: no room for 16 bars means the usual plan', () => {
  // the drums leave 40 s before the end: room for 16 bars (30 s)
  assert.equal(longPhraseMix({ grid: grid(127), dur: 240, now: 150, outroStart: 200, askBars: 16 }).bars, 16);
  // 15 s of outro: the long blend does not fit, so there is none (the player keeps phraseMix's own result)
  assert.equal(longPhraseMix({ grid: grid(127), dur: 240, now: 150, outroStart: 225, askBars: 16 }), null);
  assert.equal(phraseMix({ grid: grid(127), dur: 240, now: 150, outroStart: 225 }).bars, 8);
});

test('the incoming song bounds the blend: a drop inside it or too short a song keeps the usual blend', () => {
  // it enters about half a blend before its downbeat, so a drop before downbeat + half would land mid-blend
  assert.equal(longBlendFits(good({ incoming: { downbeat: 12, drop: 20, duration: 220 } })).ok, false);
  assert.equal(longBlendFits(good({ incoming: { downbeat: 12, drop: 12 + 16 * BAR, duration: 220 } })).ok, true);
  assert.equal(longBlendFits(good({ incoming: { downbeat: 12, drop: null, duration: 70 } })).ok, false);
});

test('learned taste: shorter preference blocks long blends, longer preference asks for 32 bars', () => {
  const short = longBlendFits(good({ base: 0.85 }));
  assert.deepEqual([short.ok, short.why], [false, 'learned']);
  assert.equal(longBlendFits(good({ base: 0.5 })).ok, false);
  assert.equal(longBlendFits(good({ base: 1 })).askBars, 16);
  assert.equal(longBlendFits(good({ base: 1.3 })).askBars, 32);
  // 32 bars only fits the hard cap at a fast tempo (45 s at 170 BPM); at 127 BPM (60 s) the ask falls back to 16
  const fast = longPhraseMix({ grid: grid(170), dur: 300, now: 200, askBars: 32 });
  assert.equal(fast.bars, 32);
  assert.ok(fast.span <= LONG_MIX_SECONDS && fast.span > MAX_MIX_SECONDS);
  const mid = longPhraseMix({ grid: grid(127), dur: 300, now: 200, askBars: 32 });
  assert.equal(mid.bars, 16);
  assert.ok(mid.span <= LONG_MIX_SECONDS);
});

test('a long blend is still a whole phrase on a phrase line, and keeps the look-ahead and the song ending', () => {
  for (const [bpm, ask, dur, now, outroStart] of [[127, 16, 240, 150, null], [127, 16, 240, 150, 200], [170, 32, 300, 200, null], [100, 16, 260, 170, null]]) {
    const g = grid(bpm), bar = 4 * g.period;
    const plan = longPhraseMix({ grid: g, dur, now, askBars: ask, outroStart });
    assert.ok(plan, `${bpm} BPM`);
    assert.ok([16, 32].includes(plan.bars), 'a whole 16 or 32 bar phrase');
    near(plan.span, plan.bars * bar);
    const lines = (plan.at - g.downbeat) / (8 * bar);
    near(lines, Math.round(lines), 1e-6);                 // starts on an 8-bar phrase line
    assert.ok(plan.at >= now, 'not in the past');
    assert.ok(plan.at + plan.span <= dur + 0.3, 'ends with the song at the latest');
    if (outroStart == null) assert.ok(dur - (plan.at + plan.span) <= Math.max(8 * bar, 20), 'ends near the song end');
    else assert.ok(Math.abs(plan.at - outroStart) <= 8 * bar, 'starts near where the drums leave');
  }
});

test('the existing plan for a song is unchanged when the long options are not used', () => {
  const g = grid(128);
  const a = phraseMix({ grid: g, dur: 240, now: 200 });
  const b = phraseMix({ grid: g, dur: 240, now: 200, minBars: 0, askBars: null, room: Infinity });
  assert.deepEqual(a, b);
  assert.ok(a.span <= MAX_MIX_SECONDS);
});

test('a rated-down longer blend nudges the learned length shorter (stored format unchanged)', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) } });
  try {
    const learn = await import('../src/js/mixlearn.js?long=1');
    learn.reset();
    const bucket = learn.bucketFor(127, 'dance');
    const plain = learn.choose(bucket, () => 0.5);                   // params == base: a plain rating moves nothing
    learn.record({ ...plain, style: 'blend' }, 'bad');
    assert.equal(learn.choose(bucket, () => 0.5).base.length, 1);
    learn.record({ ...plain, style: 'blend', long: true }, 'bad');
    const after = learn.choose(bucket, () => 0.5).base.length;
    assert.ok(after < 1, `learned length ${after}`);
    assert.deepEqual(Object.keys(JSON.parse(store.get('quantm.mixlearn')).buckets.mid).sort(), ['bad', 'dj', 'good', 'length', 'stretch', 'styles']);
    // and a few of them make Auto mix stop offering long blends here
    for (let i = 0; i < 2; i++) learn.record({ ...learn.choose(bucket, () => 0.5), style: 'blend', long: true }, 'bad');
    assert.equal(longBlendFits(good({ base: learn.choose(bucket, () => 0.5).base.length })).ok, false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage;
  }
});

test('a short intro: the drop is judged from where the incoming song really starts (clamped at 0) and how far it advances', () => {
  // 120 BPM, 16 bars = 32 s: downbeat at 4 s, drop at 22 s. The blend starts at 0 (not -12) and plays through the drop.
  const intro = { downbeat: 4, drop: 22, duration: 220 };
  const fit = longBlendFits(good({ grid: grid(120), gridIn: grid(120, { downbeat: 4 }), incoming: intro }));
  assert.deepEqual([fit.ok, fit.why], [false, 'incoming drop']);
  assert.equal(incomingClearsDrop({ drop: 22, startAt: 0, span: 32 }), false);
  assert.equal(incomingClearsDrop({ drop: 28, startAt: 0, span: 32 }), false);
  assert.equal(incomingClearsDrop({ drop: 28, startAt: 0, span: 32, ratio: 0.9 }), true, 'a slower incoming song advances less');
  assert.equal(incomingClearsDrop({ drop: 40, startAt: 0, span: 32 }), true);
  assert.equal(incomingClearsDrop({ drop: null, startAt: 0, span: 32 }), true);
  assert.equal(incomingClearsDrop({ drop: 5, startAt: 30, span: 32 }), true, 'a drop behind the start is not in the blend');
  // a real start position (the player's own, e.g. a mix-in cue) wins over the downbeat guess
  const late = longBlendFits(good({ incoming: { downbeat: 12, drop: 50, duration: 220, startFor: () => 10 } }));
  assert.equal(late.ok, true);
  assert.equal(longBlendFits(good({ incoming: { downbeat: 12, drop: 50, duration: 220, startFor: () => 30 } })).ok, false);
});

test('a 32-bar ask that would drop mid-blend is shortened to the 16-bar phrase that clears the drop', () => {
  const g = grid(170, { downbeat: 30 });
  const incoming = { downbeat: 30, drop: 45, duration: 300 };
  const fit = longBlendFits(good({ grid: grid(170), gridIn: g, base: 1.3, incoming }));
  assert.deepEqual([fit.ok, fit.askBars], [true, 16]);
  assert.equal(longBlendFits(good({ grid: grid(170), gridIn: g, base: 1.3, incoming: { ...incoming, drop: 60 } })).askBars, 32);
  assert.equal(longBlendFits(good({ grid: grid(170), gridIn: g, base: 1.3, incoming, onlyBars: 32 })).ok, false, 'judged on exactly the blend found');
  // and when even 16 bars cross the drop there is no long blend
  assert.equal(longBlendFits(good({ grid: grid(170), gridIn: g, base: 1.3, incoming: { ...incoming, drop: 35 } })).ok, false);
});

test('a short incoming song (a 30 s preview) never gets a 16-bar blend', () => {
  assert.equal(longBlendFits(good({ incoming: { downbeat: 12, drop: null, duration: 30 } })).ok, false);
});
