import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.js';
import { strictParam } from './helpers/audio-param.js';
import * as mixmemory from '../src/js/mixmemory.js';
import * as mixlearn from '../src/js/mixlearn.js';

installBrowser();
const startup = mock.method(globalThis, 'setInterval', () => 0);
const { player } = await import('../src/js/player.js');
const { settings } = await import('../src/js/store.js');
const cues = await import('../src/js/cues.js');
const { bassLevel, Normalizer } = await import('../src/js/normalizer.js');
startup.mock.restore();

const power = db => Math.pow(10, db / 10);
const toDb = p => 10 * Math.log10(p);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---- the curve ------------------------------------------------------------------------------

test('an ordinary bass swap: one deck always has its full bass, the other is killed, and the crossover keeps the summed power steady', () => {
  const width = 0.05, center = 0.5;
  for (let i = 0; i <= 1000; i++) {
    const t = i / 1000, up = bassLevel(true, t, width, center), down = bassLevel(false, t, width, center);
    assert.ok(up <= 0 && down <= 0);
    const sum = toDb(power(up) + power(down));
    assert.ok(Math.abs(sum) < 0.5, `summed bass power ${sum.toFixed(2)} dB at ${t}`);
    assert.ok(Math.max(up, down) > -3.02, `both basses cut together at ${t}: ${up}, ${down}`);
    if (Math.abs(t - center) > width / 2) {
      assert.ok(Math.max(up, down) > -0.01, 'outside the crossover one deck has full bass');
      assert.ok(Math.min(up, down) <= -25.9, 'and the other is killed');
    }
  }
  near(bassLevel(true, 0, width, center), -26, 1e-9);
  near(bassLevel(false, 1, width, center), -26, 1e-9);
  near(bassLevel(true, 1, width, center), 0, 1e-9);
  near(bassLevel(false, 0, width, center), 0, 1e-9);
  // the middle of the crossover is -3 dB each (half power), never the old -13 dB each
  near(bassLevel(true, center, width, center), -3.0103, 1e-3);
  near(bassLevel(false, center, width, center), -3.0103, 1e-3);
});

test('a double drop (or Lab blend, a custom handover centre) keeps the old dB slide that holds both basses partly in', () => {
  near(bassLevel(true, 0.5, 0.2, 0.5, true), -13);
  near(bassLevel(false, 0.5, 0.2, 0.5, true), -13);
});

async function normalizer(t) {
  const nodes = [];
  const param = () => strictParam({ value: 1, events: [], cancelScheduledValues() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
    setTargetAtTime() {}, setValueAtTime(v, at) { this.events.push({ v, at }); this.value = v; },
    setValueCurveAtTime(curve, at, seconds) { this.events.push({ curve, at, seconds }); } }, () => ctx.currentTime);
  const node = () => { const n = { outputs: [], gain: param(), frequency: param(), Q: param(), delayTime: param(), threshold: param(), knee: param(),
    ratio: param(), attack: param(), release: param(), fftSize: 0, getFloatTimeDomainData() {}, connect(next) { this.outputs.push(next); return next; }, disconnect() {} };
    nodes.push(n); return n; };
  const ctx = { nodes, currentTime: 1, sampleRate: 48000, destination: node(), createGain: node, createBiquadFilter: node, createDelay: node,
    createDynamicsCompressor: node, createAnalyser: node, createMediaElementSource: node, resume() {}, state: 'running' };
  t.mock.method(globalThis, 'setInterval', () => 0);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  globalThis.AudioContext = function () { return ctx; };
  t.after(() => { if (original) Object.defineProperty(globalThis, 'AudioContext', original); else delete globalThis.AudioContext; });
  const a = {}, b = {}, norm = new Normalizer(a);
  assert.equal(norm.init(), true);
  assert.equal(norm.addDeck(b), true);
  return { norm, a, b, out: norm.decks.get(a), into: norm.decks.get(b) };
}

test('the normalizer schedules the swap at bassCenter with the given crossover, and a double drop keeps its old curve', async t => {
  const { norm, a, b, out, into } = await normalizer(t);
  const lastCurve = param => param.events.findLast(e => e.curve).curve;
  const at = (curve, x) => curve[Math.round(x * (curve.length - 1))];
  norm.swapBass(b, true, 20, 0, 0.03, { bassCenter: 0.4 });
  norm.swapBass(a, false, 20, 0, 0.03, { bassCenter: 0.4 });
  const up = lastCurve(into.bass.gain), down = lastCurve(out.bass.gain);
  assert.ok(at(up, 0.3) <= -25 && at(down, 0.3) > -0.1, 'before bassCenter the outgoing deck owns the bass');
  assert.ok(at(up, 0.5) > -0.1 && at(down, 0.5) <= -25, 'after it the incoming deck does');
  for (let i = 0; i < up.length; i++) assert.ok(Math.abs(toDb(power(up[i]) + power(down[i]))) < 0.6, `bass power at point ${i}`);
  // a double drop passes its own centre: both stay at -13 dB mid-swap as before
  norm.swapBass(b, true, 20, 0, 0.2, { center: 0.5, corner: 90, keepBoth: true });
  norm.swapBass(a, false, 20, 0, 0.2, { center: 0.5, corner: 90, keepBoth: true });
  const ddUp = lastCurve(into.bass.gain), ddDown = lastCurve(out.bass.gain);
  near(at(ddUp, 0.5), -13, 1.5);
  near(at(ddDown, 0.5), -13, 1.5);
  // a paused blend holds the same curve's value: after the swap the incoming deck has its full bass
  norm.holdBass(b, true, 0.5, 0.03, { bassCenter: 0.4 });
  near(into.bass.gain.events.at(-1).v, 0, 1e-9);
});

// ---- where the player puts the swap ----------------------------------------------------------

const PERIOD = 60 / 128, BAR = 4 * PERIOD, LINE = 8 * BAR;
const grid = (extra = {}) => ({ bpm: 128, period: PERIOD, offset: 0.1, downbeat: 0.1 + 8 * PERIOD, confidence: 0.9, phrase: true, ...extra });

function fixture(t) {
  let id = 0;
  const timers = new Map(), calls = [];
  t.mock.method(globalThis, 'setInterval', fn => { timers.set(++id, fn); return id; });
  t.mock.method(globalThis, 'setTimeout', fn => { timers.set(++id, fn); return id; });
  t.mock.method(globalThis, 'clearInterval', key => timers.delete(key));
  t.mock.method(globalThis, 'clearTimeout', key => timers.delete(key));
  settings.speedMode = 'normal';
  settings.autoMix = true; settings.transitionStyle = 'blend';
  const p = new player.constructor();
  t.after(() => { p.fading = null; p.lock = null; p.tempoRelease = null; });
  cues._reset(); mixmemory.reset(); mixlearn.reset();
  const from = { id: 31, title: 'Outgoing', duration: 201000 };
  const to = { id: 32, title: 'Incoming', duration: 201000 };
  p.queue = [from, to]; p.index = 0; p.active = 0; p.loadId = 2;
  const [outgoing, incoming] = p.decks;
  for (const deck of p.decks) {
    Object.assign(deck.audio, { readyState: 4, paused: false, seeking: false, duration: 201, playbackRate: 1, currentTime: 0,
      buffered: { length: 1, start: () => 0, end: () => 201 },
      pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); }, removeAttribute() {}, load() {} });
  }
  outgoing.track = from; incoming.track = to;
  p.normalizer = { ctx: { currentTime: 10 }, effect: false, addDeck: () => true, startDropCut() { return true; }, clearDropCut() {}, clearEchoOut() {},
    setFade() {}, fadeDeck() {}, holdBass(...a) { calls.push(['hold', ...a]); }, swapBass(...a) { calls.push(['swap', ...a]); },
    setActive() {}, startTrack() {}, holdFade() {}, setEqualizer() {} };
  t.mock.method(p, 'updateMediaSession', () => {});
  t.mock.method(p, 'saveSession', () => {});
  t.mock.method(p, 'startListening', () => {});
  t.mock.method(p, 'notify', () => {});
  t.mock.method(p.beats, 'grid', () => null);
  const g = grid();
  mixmemory.learn(from.id, { grid: g });
  return { p, from, to, outgoing, incoming, calls, g };
}
const prepare = (p, to, incoming, gridIn) => p.prepared = { loadId: p.loadId, from: 0, auto: true, track: to, stream: { track: {} },
  preroll: { deck: incoming, track: to, done: true, grid: gridIn, startAt: 0 }, wrap: false };

/** An Auto mix blend started `offset` seconds off the outgoing song's bar line, with the incoming song playing */
function begin(t, offset = 0, curve = null) {
  const fx = fixture(t);
  if (curve) cues.setPair(31, 32, { curve });
  const { p, to, incoming, outgoing, g } = fx;
  p.audio.currentTime = 170;
  p.mixPlan = p.planMix(outgoing.audio, 201);
  prepare(p, to, incoming, grid());
  outgoing.audio.currentTime = g.downbeat + 12 * LINE + offset;
  p.startCrossfade();
  const start = outgoing.audio.currentTime;
  incoming.audio.dispatchEvent({ type: 'playing' });
  return { ...fx, f: p.fading, start, swaps: fx.calls.filter(c => c[0] === 'swap') };
}

test('an ordinary blend crosses the bass over about one beat, on a bar line of the outgoing song, even when the blend starts off the grid', t => {
  for (const offset of [0, 0.4, -0.5, 0.9]) {
    const { f, g, start, swaps } = begin(t, offset);
    assert.equal(swaps.length, 2);
    const opts = swaps[0].at(-1);
    assert.ok(opts.bassCenter != null, 'a snapped centre is given');
    const media = start + opts.bassCenter * f.seconds;
    const bars = (media - g.downbeat) / BAR;
    near(bars, Math.round(bars), 1e-6);
    // the crossover is one beat long (a quarter of a bar), never wider than the swap window
    near(swaps[0][5] * f.seconds, PERIOD, 1e-6);
    assert.ok(swaps[0][5] <= 0.25);
    assert.equal(swaps[0][5], swaps[1][5]);
    assert.equal(swaps[1].at(-1).bassCenter, opts.bassCenter, 'both decks swap at the same moment');
    assert.ok(Math.abs(opts.bassCenter - 0.5) * f.seconds <= BAR / 2 + 1e-9, 'moved by at most half a bar');
    // the curve built from it keeps one full bass at all times
    for (let i = 0; i <= 200; i++) {
      const x = i / 200, up = bassLevel(true, x, swaps[0][5], opts.bassCenter), down = bassLevel(false, x, swaps[0][5], opts.bassCenter);
      assert.ok(Math.abs(toDb(power(up) + power(down))) < 0.5);
    }
  }
});

test('with no reliable grid the swap stays at the middle of the blend: unsnapped, still a short power crossover', t => {
  const { p, f, g, calls } = begin(t, 0.4);
  const last = () => calls.filter(c => c[0] === 'swap').at(-1);
  assert.ok(last().at(-1).bassCenter != null);
  // a grid that is not trusted: no snap, and a snap left from an earlier start is dropped
  f.swapGrid = { ...g, confidence: 0.3 };
  f.startedAt = null; f.progress = 0;
  p.beginFade();
  assert.equal(last().at(-1).bassCenter, undefined, 'the normalizer then uses the middle');
  assert.ok(last()[5] > 0 && last()[5] <= 0.25, 'it keeps its crossover width');
  f.swapGrid = null;
  f.startedAt = null; f.progress = 0;
  p.beginFade();
  assert.equal(last().at(-1).bassCenter, undefined);
  // the crossover at the middle is still complementary
  for (let i = 0; i <= 200; i++) {
    const x = i / 200;
    assert.ok(Math.abs(toDb(power(bassLevel(true, x, last()[5])) + power(bassLevel(false, x, last()[5])))) < 0.5);
  }
});

test('a double drop or Lab blend never snaps: its own centre and old curve go to the normalizer untouched', t => {
  const { p, f, calls } = begin(t, 0.4);
  f.bassOpts = { center: 0.8, corner: 90, keepBoth: true, eq: 0.5 };
  f.swapGrid = null; // the player only sets swapGrid for ordinary blends
  f.startedAt = null; f.progress = 0;
  p.beginFade();
  assert.deepEqual(calls.filter(c => c[0] === 'swap').at(-1).at(-1), { center: 0.8, corner: 90, keepBoth: true, eq: 0.5 });
  near(bassLevel(true, 0.8, 0.2, 0.8, true), -13);
});

test('a long or tight crossover gets enough curve samples that the Web Audio dB slide between them keeps the power steady', async t => {
  const { norm, a, b, out, into } = await normalizer(t);
  const lastCurve = param => param.events.findLast(e => e.curve).curve;
  // 48 s at 160 BPM (a beat is 0.375 s) and a 24 s key-clash blend at 128 BPM (0.6 of a beat)
  for (const [seconds, width] of [[48, 0.375 / 48], [24, 0.6 * (60 / 128) / 24]]) {
    norm.swapBass(b, true, seconds, 0, width, { bassCenter: 0.5 });
    norm.swapBass(a, false, seconds, 0, width, { bassCenter: 0.5 });
    const up = lastCurve(into.bass.gain), down = lastCurve(out.bass.gain);
    assert.ok(up.length > 96 && up.length <= 4096, `${up.length} points`);
    assert.equal(up.length, down.length);
    const slide = (c, x) => { const f = x * (c.length - 1), i = Math.min(c.length - 2, Math.floor(f)); return c[i] + (c[i + 1] - c[i]) * (f - i); };
    let worst = 0;
    for (let i = 0; i <= up.length * 8; i++) {
      const x = i / (up.length * 8);
      worst = Math.max(worst, Math.abs(toDb(power(slide(up, x)) + power(slide(down, x)))));
    }
    assert.ok(worst < 1, `${seconds} s blend: summed bass power off by ${worst.toFixed(2)} dB`);
  }
});

test('a resumed blend keeps a bass swap that has already begun instead of moving it', t => {
  const { p, outgoing } = fixture(t);
  outgoing.audio.currentTime = 100;
  const f = { swapGrid: grid(), outgoing: { audio: outgoing.audio }, swapRate: 1, seconds: 48, bassWidth: 0.025, progress: 0.48, bassOpts: { bassCenter: 0.46 } };
  p.snapBassSwap(f);
  assert.equal(f.bassOpts.bassCenter, 0.46, 'its crossover (0.4475 to 0.4725) had started before the pause');
  // one still ahead is re-snapped to a bar line
  Object.assign(f, { progress: 0.1, bassOpts: { bassCenter: 0.46 } });
  p.snapBassSwap(f);
  const media = 100 + (f.bassOpts.bassCenter - 0.1) * 48;
  near((media - grid().downbeat) / BAR, Math.round((media - grid().downbeat) / BAR), 1e-6);
});

test('a Producer curve on an ordinary blend: the DJ swap preset gets the power crossover, Early and Late swap the bass near their own centres', t => {
  const mid = begin(t, 0.4, { dj: 1, center: 0.5 });
  assert.notEqual(mid.swaps[0].at(-1).keepBoth, true);
  const c = mid.swaps[0].at(-1).bassCenter;
  near(bassLevel(true, c, mid.swaps[0][5], c), -3.0103, 0.2);
  for (const center of [0.3, 0.7]) {
    const { f, swaps, start, g } = begin(t, 0.4, { dj: 1, center });
    const opts = swaps[0].at(-1);
    assert.equal(opts.center, center);
    assert.ok(!opts.keepBoth);
    assert.ok(Math.abs(opts.bassCenter - center) * f.seconds <= BAR / 2 + 1e-9, 'within half a bar of its own centre');
    const bars = (start + opts.bassCenter * f.seconds - g.downbeat) / BAR;
    near(bars, Math.round(bars), 1e-6);
  }
});

test('a snap that would move the bass more than 10% of the blend is skipped: a short Early blend keeps its own centre, a 16 s blend still snaps', t => {
  const { p, outgoing } = fixture(t);
  const g = grid();
  const bar = g.downbeat + 100 * BAR;
  // 2 s blend, Early (0.3), starting 0.425 s past a bar: the nearest line would put the bass at 0.725
  outgoing.audio.currentTime = bar + 0.425;
  const short = { swapGrid: g, outgoing: { audio: outgoing.audio }, swapRate: 1, seconds: 2, bassWidth: 0.0586, progress: 0, bassOpts: { center: 0.3 } };
  p.snapBassSwap(short);
  assert.equal(short.bassOpts.bassCenter, undefined, 'no snap: the bass stays at the blend centre of 0.3');
  // a held centre that is still valid is kept
  Object.assign(short, { bassOpts: { center: 0.3, bassCenter: 0.3 } });
  p.snapBassSwap(short);
  assert.equal(short.bassOpts.bassCenter, 0.3);
  // 16 s blend: the same offset moves the bass by well under 10%
  const long = { swapGrid: g, outgoing: { audio: outgoing.audio }, swapRate: 1, seconds: 16, bassWidth: 0.03, progress: 0, bassOpts: { center: 0.5 } };
  p.snapBassSwap(long);
  assert.ok(long.bassOpts.bassCenter != null && Math.abs(long.bassOpts.bassCenter - 0.5) <= 0.1);
});
