import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './helpers/browser.js';

installBrowser();
const startup = mock.method(globalThis, 'setInterval', () => 0);
const { player } = await import('../src/js/player.js');
const { settings } = await import('../src/js/store.js');
startup.mock.restore();

// An ordinary blend whose incoming deck (decks[1], the current one) can be made to stall.
// `timers` holds each timer's callback (tests can fire one by hand); `advance(ms)` instead runs time forward on a virtual
// clock that honours every delay and interval, moving the audio clock, the decks' times and performance.now with it.
function fixture(t) {
  let id = 0, clock = 0, base = 10;
  const timers = new Map(), due = new Map(), calls = [], ramps = [], delays = new Map();
  const arm = (fn, delay, every) => { timers.set(++id, fn); due.set(id, { at: clock + delay, every }); delays.set(id, delay); return id; };
  t.mock.method(globalThis, 'setInterval', (fn, delay) => arm(fn, delay, delay));
  t.mock.method(globalThis, 'setTimeout', (fn, delay = 0) => arm(fn, delay, 0));
  t.mock.method(globalThis, 'clearInterval', key => { timers.delete(key); due.delete(key); });
  t.mock.method(globalThis, 'clearTimeout', key => { timers.delete(key); due.delete(key); });
  settings.speedMode = 'normal';
  settings.autoMix = true; settings.transitionStyle = 'blend';
  const p = new player.constructor();
  t.after(() => { p.fading = null; p.lock = null; p.tempoRelease = null; });
  const from = { id: 21, title: 'Outgoing', duration: 201000 };
  const to = { id: 22, title: 'Incoming', duration: 201000 };
  p.queue = [from, to]; p.index = 1; p.active = 1; p.loadId = 2;
  const [outgoing, incoming] = p.decks;
  for (const deck of p.decks) {
    Object.assign(deck.audio, { readyState: 4, paused: false, seeking: false, ended: false, duration: 201, playbackRate: 1,
      pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); },
      removeAttribute() {}, load() {} });
  }
  outgoing.audio.currentTime = 99;
  incoming.audio.currentTime = 75;
  outgoing.track = from; incoming.track = to;
  const ctx = { get currentTime() { return base + clock / 1000; }, set currentTime(v) { base = v - clock / 1000; } };
  const gain = { value: 0.5, cancelScheduledValues() { ramps.push('cancel'); }, setValueAtTime() {},
    linearRampToValueAtTime(v, at) { ramps.push(['ramp', v]); gain.rampEnd = at; } };
  p.normalizer = { ctx, decks: new Map([[outgoing.audio, { fade: { gain } }]]),
    setFade(a, value) { calls.push(['fade', a, value]); },
    fadeDeck(a, fadeIn, seconds) { calls.push(['fadeDeck', a, fadeIn, seconds, ctx.currentTime]); },
    swapBass(a, fadeIn, seconds) { calls.push(['swapBass', a, fadeIn, seconds]); },
    sweepLowpass() {}, clearLowpass() {}, clearDropCut() {}, clearEchoOut() {},
    holdBass(a, fadeIn, progress) { calls.push(['holdBass', a, progress]); },
    setActive() {}, startTrack() {}, holdFade() {}, setEqualizer() {} };
  t.mock.method(p, 'updateMediaSession', () => {});
  t.mock.method(p, 'saveSession', () => {});
  t.mock.method(p, 'openMixRating', () => {});
  const f = p.fading = { from, to, outgoing, incoming, seconds: 10, bass: true, bassWidth: 0.2, progress: 0, startedAt: null, style: 'blend',
    fromQueue: p.queue, fromIndex: 0 };
  f.onPlaying = () => { if (p.fading === f) p.beginFade(); };
  incoming.audio.addEventListener('playing', f.onPlaying, { once: true });
  f.fallback = setTimeout(() => { if (p.fading === f) p.beginFade(); }, 3000);
  p.mixOutcome = { choice: { style: 'blend' }, trackId: to.id, from, to, mixEnd: null, timer: null };
  const started = () => calls.filter(c => c[0] === 'fadeDeck').length;
  // virtual time: the outgoing song always plays; the incoming one only while `moving.incoming`
  const moving = { incoming: true, outgoing: true };
  const advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      let next = null;
      for (const [key, timer] of due) if (timer.at <= end && (!next || timer.at < due.get(next).at)) next = key;
      const to = next ? Math.max(clock, due.get(next).at) : end;
      const dt = (to - clock) / 1000;
      clock = to;
      if (moving.outgoing) outgoing.audio.currentTime += dt;
      if (moving.incoming && !incoming.audio.paused) incoming.audio.currentTime += dt;
      if (!next) return;
      const timer = due.get(next), fn = timers.get(next);
      if (timer.every) timer.at = clock + timer.every; else { due.delete(next); timers.delete(next); }
      fn();
    }
  };
  t.mock.method(performance, 'now', () => 1000 + clock);
  return { p, f, timers, delays, calls, ramps, ctx, started, outgoing, incoming, advance, moving, gain, holds: t.mock.method(p, 'holdBlendForStall') };
}

test('the fallback timer does not start a blend while the incoming deck is not playing, then it starts on playing', t => {
  const { p, f, timers, calls, started, incoming } = fixture(t);
  incoming.audio.readyState = 1;
  timers.get(f.fallback)();
  assert.equal(started(), 0, 'no fade scheduled');
  assert.equal(f.startedAt, null);
  assert.equal(calls.some(c => c[0] === 'fade'), false, 'outgoing gain untouched (still full)');
  assert.ok(f.fallback && timers.has(f.fallback), 'rechecking on a short timer');
  timers.get(f.fallback)();
  assert.equal(started(), 0, 'still waiting while the outgoing song has audio');
  incoming.audio.readyState = 4;
  incoming.audio.dispatchEvent({ type: 'playing' });
  assert.equal(started(), 2, 'both decks fade once it plays');
  assert.notEqual(f.startedAt, null);
  assert.equal(p.fading, f);
});

test('the recheck timer starts the blend once the incoming deck is ready, without a playing event', t => {
  const { f, timers, started, incoming } = fixture(t);
  incoming.audio.readyState = 2;
  timers.get(f.fallback)();
  incoming.audio.readyState = 4;
  timers.get(f.fallback)();
  assert.equal(started(), 2);
});

test('the outgoing song running out before the incoming one is ready ends the blend as a normal song change', t => {
  const { p, f, timers, calls, incoming, outgoing } = fixture(t);
  incoming.audio.readyState = 1;
  timers.get(f.fallback)();
  outgoing.audio.ended = true;
  outgoing.audio.paused = true;
  timers.get(f.fallback)();
  assert.equal(p.fading, null);
  assert.equal(p.mixOutcome, null);
  assert.deepEqual(calls.filter(c => c[0] === 'fade').map(c => c[2]), [1, 1], 'both gains at normal level');
  assert.equal(timers.has(f.fallback), false);
  assert.equal(p.current, f.to, 'the incoming song stays the current one');
});

test('an incoming stall mid-blend restores the outgoing song, cancels automation and clears the outcome', t => {
  const { p, f, timers, calls, ramps, ctx, started, incoming, outgoing, advance } = fixture(t);
  p.beginFade();
  assert.equal(started(), 2);
  ctx.currentTime = 13;
  incoming.audio.readyState = 1;
  incoming.audio.dispatchEvent({ type: 'waiting' });
  assert.equal(f.startedAt, null);
  assert.equal(f.progress, 0);
  assert.equal(p.mixOutcome, null, 'a stalled mix is never learned');
  assert.deepEqual(ramps, ['cancel', ['ramp', 1]], 'outgoing ramps back to full, no click');
  assert.ok(calls.some(c => c[0] === 'fade' && c[1] === incoming.audio && c[2] === 0), 'incoming held silent');
  assert.ok(calls.some(c => c[0] === 'holdBass' && c[1] === outgoing.audio && c[2] === 0), 'bass automation reset');
  assert.equal(p.fading, f);
  // playback resumes: the handover is redone and completes
  incoming.audio.readyState = 4;
  incoming.audio.dispatchEvent({ type: 'playing' });
  assert.equal(started(), 2, 'not before the outgoing song is back at full level');
  advance(600);
  assert.equal(started(), 4, 'a fresh fade is scheduled');
  timers.get(f.timer)();
  assert.equal(p.fading, null);
  assert.equal(outgoing.audio.paused, true);
  assert.deepEqual(calls.filter(c => c[0] === 'fade').slice(-2).map(c => c[2]), [1, 1]);
});

test('a monitor notices an incoming deck whose time stops moving for about a second', t => {
  const { p, f, started, incoming, advance, moving } = fixture(t);
  moving.incoming = false;
  p.beginFade();
  advance(500);
  assert.notEqual(f.startedAt, null, 'half a second is not a stall');
  incoming.audio.currentTime += 0.5;
  advance(900);
  assert.notEqual(f.startedAt, null, 'time moved, the clock restarted');
  advance(400);
  assert.equal(f.startedAt, null, 'held after a second without progress');
  assert.equal(p.fading, f);
  assert.equal(started(), 2);
});

test('a stall with no outgoing audio left lets the incoming song take over at full level', t => {
  const { p, calls, incoming, outgoing } = fixture(t);
  p.beginFade();
  outgoing.audio.currentTime = 200.9;
  incoming.audio.readyState = 1;
  incoming.audio.dispatchEvent({ type: 'stalled' });
  assert.equal(p.fading, null);
  assert.equal(p.mixOutcome, null);
  assert.deepEqual(calls.filter(c => c[0] === 'fade').slice(-2).map(c => c[2]), [1, 1]);
});

test('a user pause mid-blend is not a stall: it freezes the blend and resuming continues it', t => {
  const { p, f, timers, ramps, started, ctx, incoming, outgoing } = fixture(t);
  p.beginFade();
  ctx.currentTime = 12;
  p.pause();
  assert.equal(f.startedAt, null);
  assert.ok(Math.abs(f.progress - 0.2) < 1e-9, 'progress kept');
  assert.equal(incoming.audio.paused, true);
  assert.equal(outgoing.audio.paused, true);
  // the stall watcher and a waiting event while paused do nothing
  timers.get(f.watch)();
  incoming.audio.readyState = 1;
  incoming.audio.dispatchEvent({ type: 'waiting' });
  assert.deepEqual(ramps, [], 'outgoing not restored');
  assert.ok(Math.abs(f.progress - 0.2) < 1e-9);
  incoming.audio.readyState = 4;
  p.play();
  assert.equal(started(), 4, 'the blend resumes from where it was');
  assert.ok(Math.abs(f.progress - 0.2) < 1e-9);
  assert.notEqual(f.startedAt, null);
});

test('a healthy blend starts from the fallback timer exactly as before', t => {
  const { p, f, timers, started } = fixture(t);
  timers.get(f.fallback)();
  assert.equal(started(), 2);
  assert.equal(f.seconds, 10);
  assert.equal(timers.has(f.timer), true);
  timers.get(f.timer)();
  assert.equal(p.fading, null);
});

// ---- recovery on a real clock (timers honour their delays, the audio clock moves) ---------------------------------------

const stallNow = ({ p, incoming }) => { p.beginFade(); incoming.audio.readyState = 1; incoming.audio.dispatchEvent({ type: 'waiting' }); };

test('the incoming song failing for good while the blend is on hold ends the fade and runs the normal failure handling', t => {
  const fx = fixture(t);
  const { p, f, timers, calls, started, advance, incoming, outgoing } = fx;
  const failed = t.mock.method(p, 'failLoad', () => {});
  stallNow(fx);
  assert.equal(f.startedAt, null, 'on hold');
  assert.ok(timers.has(f.watch) && timers.has(f.fallback));
  advance(300);
  incoming.audio.paused = true; // what an errored element reports
  incoming.audio.dispatchEvent({ type: 'error' });
  assert.equal(p.fading, null, 'the held fade is over');
  assert.equal(timers.has(f.watch), false, 'the stall watcher is gone');
  assert.equal(timers.has(f.fallback), false, 'the retry timer is gone');
  assert.equal(p.mixOutcome, null);
  assert.equal(outgoing.audio.paused, true, 'the outgoing deck is stopped, not left playing');
  assert.deepEqual(calls.filter(c => c[0] === 'fade').slice(-2).map(c => c[2]), [1, 1], 'both gains restored');
  assert.equal(failed.mock.callCount(), 1, 'the usual failure handling runs');
  assert.equal(started(), 2);
});

test('a waiting blend whose incoming deck was paused by something other than the listener keeps retrying and ends when the outgoing song is spent', t => {
  const fx = fixture(t);
  const { p, f, timers, advance, incoming, started } = fx;
  incoming.audio.readyState = 1;
  incoming.audio.paused = true;
  timers.get(f.fallback)();
  advance(2000);
  assert.equal(p.fading, f, 'still trying while the outgoing song has audio');
  assert.ok(timers.has(f.fallback), 'the retry is still armed');
  advance(120000);
  assert.equal(p.fading, null, 'the outgoing song ran out: a normal song change');
  assert.equal(started(), 0);
});

test('a listener pause while a blend waits is not retried; play carries on', t => {
  const fx = fixture(t);
  const { p, f, timers, advance, incoming, started } = fx;
  incoming.audio.readyState = 1;
  timers.get(f.fallback)();
  p.pause();
  advance(1000);
  assert.equal(p.fading, f);
  assert.equal(timers.has(f.fallback), false, 'nothing re-arms while the listener has it paused');
  incoming.audio.readyState = 4;
  p.play();
  assert.equal(started(), 2, 'play starts the blend');
});

test('a stall with 5 s of outgoing audio left, then a 4.5 s wait: the recovery fade and bass swap last about 0.5 s, not 5 s', t => {
  const fx = fixture(t);
  const { p, f, calls, delays, advance, incoming, outgoing } = fx;
  f.seconds = 5;
  outgoing.audio.currentTime = 196;
  stallNow(fx);
  advance(4500);
  assert.equal(calls.filter(c => c[0] === 'fadeDeck').length, 2, 'still waiting');
  incoming.audio.readyState = 4;
  incoming.audio.dispatchEvent({ type: 'playing' });
  const [inFade, outFade] = calls.filter(c => c[0] === 'fadeDeck').slice(-2);
  const swaps = calls.filter(c => c[0] === 'swapBass').slice(-2);
  assert.equal(calls.filter(c => c[0] === 'fadeDeck').length, 4);
  for (const c of [inFade, outFade, ...swaps]) assert.ok(Math.abs(c[3] - 0.5) < 0.01, `a ${c[0]} of ${c[3]} s`);
  assert.ok(Math.abs(delays.get(f.timer) - 600) < 10, `the finish timer waits ${delays.get(f.timer)} ms`);
  assert.ok(Math.abs(f.seconds - 0.5) < 0.01, 'a later pause measures progress against the same length');
  assert.equal(p.fading, f);
});

test('a delayed first start with 5 s of outgoing audio left fades over what is left too, and a healthy start keeps its planned length', t => {
  const late = fixture(t);
  late.f.seconds = 5;
  late.outgoing.audio.currentTime = 196;
  late.incoming.audio.readyState = 1;
  late.timers.get(late.f.fallback)();
  late.advance(4500);
  late.incoming.audio.readyState = 4;
  late.advance(300);
  const fades = late.calls.filter(c => c[0] === 'fadeDeck');
  assert.equal(fades.length, 2);
  for (const c of [...fades, ...late.calls.filter(c => c[0] === 'swapBass')]) assert.ok(Math.abs(c[3] - 0.5) < 0.01, `${c[0]} of ${c[3]} s`);
  assert.ok(Math.abs(late.delays.get(late.f.timer) - 600) < 10);
  const healthy = fixture(t);
  healthy.p.beginFade();
  assert.deepEqual(healthy.calls.filter(c => c[0] === 'fadeDeck' || c[0] === 'swapBass').map(c => c[3]), [10, 10, 10, 10]);
  assert.equal(healthy.delays.get(healthy.f.timer), 10100);
});

test('a no-progress stall at readyState 4 holds once and restarts only after the incoming time has moved', t => {
  const fx = fixture(t);
  const { p, f, holds, started, advance, moving, incoming } = fx;
  moving.incoming = false;
  p.beginFade();
  advance(5000);
  assert.equal(holds.mock.callCount(), 1, 'one hold, not one a second');
  assert.equal(started(), 2, 'no restart while the media time stands still');
  assert.equal(f.startedAt, null);
  assert.equal(p.fading, f);
  moving.incoming = true;
  advance(100);
  assert.equal(started(), 2, 'a moment of movement is not enough');
  advance(600);
  assert.equal(started(), 4, 'the blend restarts once it has really moved');
  assert.notEqual(f.startedAt, null);
  advance(3000);
  assert.equal(holds.mock.callCount(), 1, 'and it holds up');
  assert.ok(incoming.audio.currentTime > 75.5);
});

test('recovering 100 ms after a hold does not cancel the outgoing restore ramp: the restart waits until it has ended', t => {
  const fx = fixture(t);
  const { p, f, calls, gain, ctx, advance, incoming, started } = fx;
  stallNow(fx);
  const rampEnd = gain.rampEnd;
  assert.ok(rampEnd > ctx.currentTime, 'the outgoing song is ramping back to full level');
  advance(100);
  incoming.audio.readyState = 4;
  incoming.audio.dispatchEvent({ type: 'playing' });
  assert.equal(started(), 2, 'not restarted through the ramp');
  advance(600);
  assert.equal(started(), 4);
  const outgoingStart = calls.filter(c => c[0] === 'fadeDeck' && c[1] === fx.outgoing.audio && c[4] > 0).pop();
  assert.ok(outgoingStart[4] >= rampEnd - 1e-9, `the outgoing fade was reset at ${outgoingStart[4]}, the ramp ends at ${rampEnd}`);
  assert.equal(p.fading, f);
});

test('a delayed blend with a finished looper fades over the outgoing audio left; unconsumed repeats add their length', t => {
  const done = fixture(t);
  done.f.delayed = true;
  done.f.looper = { finished: true, loops: 2, passes: 2, a: 190, b: 194, stop() {} };
  done.outgoing.audio.currentTime = 200;
  done.p.beginFade();
  const [inFade] = done.calls.filter(c => c[0] === 'fadeDeck');
  assert.ok(Math.abs(inFade[3] - 1) < 0.01, `a fade of ${inFade[3]} s with 1 s of outgoing audio left`);
  const more = fixture(t);
  more.f.delayed = true;
  more.f.looper = { finished: false, loops: 2, passes: 0, a: 190, b: 194, stop() {} };
  more.outgoing.audio.currentTime = 200;
  more.p.beginFade();
  const [moreFade] = more.calls.filter(c => c[0] === 'fadeDeck');
  assert.ok(Math.abs(moreFade[3] - 9) < 0.01, `a fade of ${moreFade[3]} s: 1 s left plus two 4 s repeats`);
  const half = fixture(t);
  half.f.delayed = true;
  half.f.looper = { finished: false, loops: 2, passes: 1, a: 190, b: 194, stop() {} };
  half.outgoing.audio.currentTime = 200;
  half.p.beginFade();
  assert.ok(Math.abs(half.calls.find(c => c[0] === 'fadeDeck')[3] - 5) < 0.01, 'only the repeat still to come counts');
});

test('a buffered resume at 80% keeps progress a fraction of the whole fade: pausing again reads 85%, and play schedules the last 15%', t => {
  const fx = fixture(t);
  const { p, f, calls, advance, incoming, outgoing } = fx;
  p.beginFade();
  advance(8000);
  p.pause();
  assert.ok(Math.abs(f.progress - 0.8) < 1e-6);
  outgoing.audio.currentTime = 199; // 2 s of outgoing audio left
  incoming.audio.readyState = 1;
  p.play();
  assert.equal(f.startedAt, null, 'waiting for the incoming song to buffer');
  incoming.audio.readyState = 4;
  incoming.audio.dispatchEvent({ type: 'playing' });
  const resumed = calls.filter(c => c[0] === 'fadeDeck').slice(-2);
  for (const c of resumed) assert.ok(Math.abs(c[3] - 2) < 0.01, `resumed over ${c[3]} s`);
  advance(500);
  p.pause();
  assert.ok(Math.abs(f.progress - 0.85) < 0.01, `progress ${f.progress}`);
  incoming.audio.readyState = 4;
  p.play();
  for (const c of calls.filter(c => c[0] === 'fadeDeck').slice(-2)) assert.ok(Math.abs(c[3] - 1.5) < 0.01, `the rest is ${c[3]} s`);
  assert.equal(p.fading, f);
});

test('a listener pause while a blend waits in the outgoing song\'s last 0.25 s: the pending retry leaves the fade alone and play resumes it', t => {
  const fx = fixture(t);
  const { p, f, timers, started, incoming, outgoing, moving } = fx;
  moving.outgoing = false;
  incoming.audio.readyState = 1;
  timers.get(f.fallback)();
  outgoing.audio.currentTime = 200.7;
  p.pause();
  outgoing.audio.currentTime = 200.76; // the paused deck's last few milliseconds drain before the pending retry fires
  timers.get(f.fallback)();
  assert.equal(p.fading, f, 'the retry did not end the fade');
  assert.notEqual(p.mixOutcome, null, 'the saved blend is kept');
  outgoing.audio.currentTime = 200;
  incoming.audio.readyState = 4;
  p.play();
  assert.equal(started(), 2, 'play starts the blend');
  assert.equal(p.fading, f);
});
