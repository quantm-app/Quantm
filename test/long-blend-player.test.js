import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.js';
import * as mixmemory from '../src/js/mixmemory.js';
import * as mixlearn from '../src/js/mixlearn.js';

installBrowser();
const startup = mock.method(globalThis, 'setInterval', () => 0);
const { player } = await import('../src/js/player.js');
const { settings } = await import('../src/js/store.js');
const cues = await import('../src/js/cues.js');
startup.mock.restore();

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const grid = (bpm = 120, downbeat = 0.1 + 8 * 60 / bpm) => ({ bpm, period: 60 / bpm, offset: 0.1, downbeat, confidence: 0.9, phrase: true });
const SAME_KEY = { relation: 'same', clash: false, sure: true, confidence: 0.8 };

// A 240 s outgoing song into a 240 s incoming one, both at 120 BPM unless told otherwise; keys known to match.
function fixture(t, { inBpm = 120, inDownbeat = 20.1, outDownbeat = null, drop = null, drumsIn = 20, keys = SAME_KEY } = {}) {
  let id = 0;
  const timers = new Map();
  t.mock.method(globalThis, 'setInterval', fn => { timers.set(++id, fn); return id; });
  t.mock.method(globalThis, 'setTimeout', fn => { timers.set(++id, fn); return id; });
  t.mock.method(globalThis, 'clearInterval', key => timers.delete(key));
  t.mock.method(globalThis, 'clearTimeout', key => timers.delete(key));
  settings.speedMode = 'normal';
  settings.autoMix = true; settings.transitionStyle = 'blend';
  const p = new player.constructor();
  t.after(() => { p.fading = null; p.lock = null; p.tempoRelease = null; });
  cues._reset(); mixmemory.reset(); mixlearn.reset();
  const from = { id: 41, title: 'Outgoing', duration: 240000 };
  const to = { id: 42, title: 'Incoming', duration: 240000 };
  p.queue = [from, to]; p.index = 0; p.active = 0; p.loadId = 2;
  const [outgoing, incoming] = p.decks;
  for (const deck of p.decks) {
    Object.assign(deck.audio, { readyState: 4, paused: false, seeking: false, duration: 240, playbackRate: 1, currentTime: 0,
      buffered: { length: 1, start: () => 0, end: () => 240 },
      pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); },
      removeAttribute() {}, load() {} });
  }
  outgoing.track = from; incoming.track = to;
  p.beats.norm = p.normalizer = { ctx: { currentTime: 10 }, effect: false,
    addDeck: () => true, startDropCut() { return true; }, clearDropCut() {}, clearEchoOut() {},
    setFade() {}, fadeDeck() {}, holdBass() {}, swapBass() {}, setActive() {}, startTrack() {}, holdFade() {}, setEqualizer() {} };
  t.mock.method(p, 'updateMediaSession', () => {});
  t.mock.method(p, 'saveSession', () => {});
  t.mock.method(p, 'notify', () => {});
  t.mock.method(p, 'startListening', () => {});
  t.mock.method(p.beats, 'grid', () => null);
  t.mock.method(p, 'keyRelationTo', () => keys);
  const gIn = grid(inBpm, inDownbeat);
  mixmemory.learn(from.id, { grid: grid(120, outDownbeat ?? undefined) });
  mixmemory.learn(to.id, { grid: gIn });
  if (drop != null) mixmemory.rememberDrop(to.id, { grid: gIn, drop: { time: drop, confidence: 0.9 } });
  const structure = p.structureOf.bind(p);
  t.mock.method(p, 'structureOf', trackId => ({ ...structure(trackId), ...(trackId === to.id ? { drumsIn } : {}) }));
  return { p, from, to, outgoing, incoming, gIn };
}
const prepare = (p, to, incoming, gridIn, { stream = { track: {} }, ...extra } = {}) => p.prepared = { loadId: p.loadId, from: 0, auto: true, track: to, stream,
  preroll: { deck: incoming, track: to, done: true, grid: gridIn, startAt: 0, ...extra }, wrap: false };

test('a longer blend that fails the pre-played tempo goes back to the whole usual plan: launch time, start position and span', t => {
  const { p, to, incoming } = fixture(t);
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  assert.ok(plan.long, 'planned long');
  assert.ok(plan.span > 24 && plan.choice.long === true);
  const usual = plan.long.usual, longAt = plan.at, longSpan = plan.span;
  assert.ok(usual.span <= 24 && usual.at !== longAt, `the usual blend: ${usual.span} s at ${usual.at}, long ${longSpan} s at ${longAt}`);
  const longStart = p.autoStartAt(to, 0);
  const pre = prepare(p, to, incoming, grid(126, 20.1)).preroll; // pre-playing hears 126 BPM: 5% off, not a close same-time match
  pre.startAt = longStart;
  p.checkCrossfade();
  assert.equal(plan.long, null);
  assert.equal(p.mixPlan, plan);
  assert.equal(plan.span, usual.span);
  assert.equal(plan.at, usual.at);
  assert.equal(plan.choice.long, false);
  assert.equal(pre.startAt, p.autoStartAt(to, 0), 'the next song starts where the usual blend wants it');
  assert.notEqual(pre.startAt, longStart);
  assert.equal(p.mixAt.at, usual.at, 'and the launch time is the usual one');
  assert.equal(p.fading, null, 'not before that time');
  // its own time comes: the ordinary blend is planned afresh (what an ordinary song would get), then launches with the usual span and start
  p.audio.currentTime = 205;
  p.checkCrossfade();
  const fresh = p.mixPlan;
  assert.notEqual(fresh, plan);
  assert.ok(!fresh.long && fresh.span <= 24);
  assert.equal(pre.startAt, p.autoStartAt(to, 0), 'the start still agrees with the plan');
  p.audio.currentTime = (fresh.at ?? 240 - fresh.span) + 0.05;
  p.checkCrossfade();
  assert.ok(p.fading);
  near(p.fading.seconds, fresh.span, 0.1);
  assert.ok(!p.mixOutcome.choice.long);
  assert.ok(Math.abs(incoming.audio.currentTime - pre.startAt) < 4 * grid(120).period * 2, `incoming at ${incoming.audio.currentTime}, wanted about ${pre.startAt}`);
});

test('too late to restore the launch time: the fallback still uses the usual span and start together, never a mix of both', t => {
  const { p, to, incoming } = fixture(t);
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  const usual = plan.long.usual, longStart = p.autoStartAt(to, 0);
  prepare(p, to, incoming, grid(126, 20.1)).preroll.startAt = longStart;
  p.audio.currentTime = plan.at + 0.05; // the long blend's own launch time: startCrossfade is the first to see the pre-played tempo
  p.startCrossfade();
  assert.ok(p.fading, 'it launches');
  near(p.fading.seconds, Math.min(usual.span, 240 - p.audio.currentTime));
  assert.ok(p.fading.seconds <= 24);
  assert.equal(p.mixOutcome.choice.long, false);
  const wantStart = p.autoStartAt(to, 0, usual.span);
  assert.ok(Math.abs(incoming.audio.currentTime - wantStart) < 8, `incoming at ${incoming.audio.currentTime}, usual start ${wantStart}, long start ${longStart}`);
  assert.ok(Math.abs(incoming.audio.currentTime - longStart) > 4, 'not the long blend\'s start');
});

test('a short intro cannot hide the incoming drop: the clamped start decides', t => {
  // 120 BPM, downbeat 4.1 s, drop at 22 s: the 32 s blend would start at 0 (clamped) and run through the drop
  const { p, outgoing } = fixture(t, { inDownbeat: 4.1, drop: 22, drumsIn: 0 });
  p.audio.currentTime = 185;
  assert.equal(p.planMix(outgoing.audio, 240).span, 0, 'no longer blend, so nothing is planned this early');
  p.audio.currentTime = 205;
  const plan = p.planMix(outgoing.audio, 240);
  assert.ok(!plan.long);
  assert.ok(!plan.choice.long);
  assert.ok(plan.span <= 24);
  // and with no drop in the way the same pair does blend long
  const clear = fixture(t, { inDownbeat: 4.1, drumsIn: 0 });
  clear.p.audio.currentTime = 185;
  assert.ok(clear.p.planMix(clear.p.audio, 240).long);
});

test('a known 30 second preview never blends long, whatever its metadata says', t => {
  // the stream is a snipped preview but the track says 240 s
  const a = fixture(t);
  a.p.audio.currentTime = 185;
  prepare(a.p, a.to, a.incoming, grid(120, 20.1), { stream: { track: {}, snipped: true } });
  assert.equal(a.p.planMix(a.p.audio, 240).span, 0, 'not even looked at early: an ordinary blend is not due yet');
  a.p.audio.currentTime = 205;
  const plain = a.p.planMix(a.p.audio, 240);
  assert.equal(plain.long, null);
  assert.ok(plain.span <= 24);
  // the loaded deck is 30 s long
  const b = fixture(t);
  b.incoming.audio.duration = 30;
  b.p.audio.currentTime = 185;
  prepare(b.p, b.to, b.incoming, grid(120, 20.1));
  assert.equal(b.p.planMix(b.p.audio, 240).span, 0);
  b.p.audio.currentTime = 205;
  assert.equal(b.p.planMix(b.p.audio, 240).long, null);
  // the outgoing song is the preview
  const c = fixture(t);
  c.p.deck.snipped = true;
  c.p.audio.currentTime = 205;
  assert.equal(c.p.planMix(c.p.audio, 240).long, null);
  // a long plan made before the preview was known is revalidated before launch
  const d = fixture(t);
  d.p.audio.currentTime = 185;
  const plan = d.p.planMix(d.p.audio, 240), usual = plan.long.usual;
  assert.ok(plan.long);
  prepare(d.p, d.to, d.incoming, grid(120, 20.1), { stream: { track: {}, snipped: true } });
  d.p.checkCrossfade();
  assert.equal(plan.long, null);
  assert.equal(plan.span, usual.span);
});

test('the early look for a longer blend leaves an ordinary blend exactly as it was', t => {
  // compatible keys but 120 -> 150 BPM: long eligibility fails, so nothing is committed early
  const a = fixture(t, { inBpm: 150 });
  a.p.audio.currentTime = 185;
  assert.equal(a.p.planMix(a.p.audio, 240).span, 0);
  assert.equal(a.p.mixPlan, null, 'no plan committed');
  a.p.audio.currentTime = 205;
  const late = a.p.planMix(a.p.audio, 240);
  // the same song without any long-blend interest (keys unknown)
  const b = fixture(t, { inBpm: 150, keys: null });
  b.p.audio.currentTime = 185;
  assert.equal(b.p.planMix(b.p.audio, 240).span, 0);
  b.p.audio.currentTime = 205;
  const base = b.p.planMix(b.p.audio, 240);
  assert.deepEqual([late.span, late.at, late.bars], [base.span, base.at, base.bars]);
  assert.equal(late.long, null);
});

test('vocal handling that cuts a long blend down is not a long blend any more', t => {
  const a = fixture(t);
  a.p.audio.currentTime = 185;
  t.mock.method(a.p, 'vocalClash', () => ({ span: 16, at: 200, bars: 8, shift: 4 }));
  const plan = a.p.planMix(a.p.audio, 240);
  assert.equal(plan.span, 16);
  assert.ok(!plan.long);
  assert.ok(!plan.choice.long, 'so a thumbs down does not count against long blends');
  // the same pair without the vocal cut stays long and says so
  const b = fixture(t);
  b.p.audio.currentTime = 185;
  const kept = b.p.planMix(b.p.audio, 240);
  assert.equal(kept.choice.long, true);
  assert.ok(kept.long && kept.span > 24);
  // a launch that clips the blend to the usual length (little of the song left) is not long either
  b.p.audio.currentTime = 240 - 20;
  prepare(b.p, b.to, b.incoming, grid(120, 20.1));
  b.p.startCrossfade();
  assert.ok(b.p.fading.seconds <= 20 + 1e-6);
  assert.equal(b.p.mixOutcome.choice.long, false);
  // and one that runs the whole long blend is
  const c = fixture(t);
  c.p.audio.currentTime = 185;
  const full = c.p.planMix(c.p.audio, 240);
  prepare(c.p, c.to, c.incoming, grid(120, 20.1));
  c.p.audio.currentTime = full.at + 0.05;
  c.p.startCrossfade();
  assert.ok(c.p.fading.seconds > 24);
  assert.equal(c.p.mixOutcome.choice.long, true);
});

test('the threshold refresh only renews the fallback: a valid long plan keeps its blend and its incoming start', t => {
  const { p, to, incoming } = fixture(t, { inDownbeat: 12.1, outDownbeat: 12.1 });
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  assert.ok(plan.long);
  const { at, span } = plan, start = p.autoStartAt(to, 0);
  prepare(p, to, incoming, grid(120, 12.1)).preroll.startAt = start;
  p.audio.currentTime = 202.5; // the usual plan's own window has opened
  p.checkCrossfade();
  assert.equal(p.mixPlan, plan);
  assert.ok(plan.long, 'still long');
  assert.equal(plan.long.early, false);
  assert.deepEqual([plan.at, plan.span], [at, span]);
  assert.equal(p.prepared.preroll.startAt, start, 'incoming start unchanged');
  assert.ok(plan.long.usual.span <= 24);
});

test('a longer blend rejected early leaves the ordinary blend to be planned at its own time', t => {
  const { p, to, incoming } = fixture(t);
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  const early = plan.long.usual.at;
  prepare(p, to, incoming, grid(126, 20.1)); // rejected on the heard tempo
  p.checkCrossfade();
  assert.ok(!plan.long && plan.earlyUsual);
  p.audio.currentTime = 215; // its window opened long ago for a song this length: planned afresh now
  const fresh = p.planMix(p.audio, 240);
  assert.notEqual(fresh, plan);
  assert.ok(!fresh.earlyUsual && !fresh.long);
  const base = fixture(t, { keys: null });
  base.p.audio.currentTime = 215;
  const ordinary = base.p.planMix(base.p.audio, 240);
  assert.deepEqual([fresh.at, fresh.span], [ordinary.at, ordinary.span]);
  assert.ok(early !== undefined);
});

test('a playback speed change cannot stretch a planned long blend past the 48 s ceiling', t => {
  const { p, to, incoming } = fixture(t);
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  assert.ok(plan.long && plan.span <= 48 + 1e-9);
  p.audio.playbackRate = 0.5; // 32 media seconds would take 64
  prepare(p, to, incoming, grid(120, 20.1));
  p.checkCrossfade();
  assert.ok(!plan.long, 'the usual blend stands');
  assert.ok(plan.span / 0.5 <= 48);
});

test('a long blend clipped by a delayed start is not flagged long', t => {
  const { p, to, incoming, outgoing } = fixture(t);
  p.audio.currentTime = 185;
  const plan = p.planMix(p.audio, 240);
  prepare(p, to, incoming, grid(120, 20.1));
  p.audio.currentTime = plan.at + 0.05;
  p.startCrossfade();
  assert.equal(p.mixOutcome.choice.long, true);
  // the incoming deck buffers; playback resumes with 20 s of the outgoing song left
  p.fading.delayed = true;
  outgoing.audio.currentTime = 220;
  p.beginFade();
  assert.ok(p.fading.seconds <= 20 + 1e-6);
  assert.equal(p.mixOutcome.choice.long, false);
});
