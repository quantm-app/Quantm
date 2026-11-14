import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../auth-store.js');

const io = (file, { available = true, decrypt = (v) => 'dec:' + v } = {}) => ({
  read: () => { if (file === null) throw new Error('ENOENT'); return file; },
  encryptionAvailable: () => available,
  decrypt
});

test('classifySaved: no file or invalid JSON is signed out', () => {
  assert.deepEqual(store.classifySaved(io(null)), { state: 'none' });
  assert.deepEqual(store.classifySaved(io('{nope')), { state: 'none' });
  assert.deepEqual(store.classifySaved(io('{"encrypted":false}')), { state: 'none' });
});

test('classifySaved: plain and encrypted files that read fine', () => {
  assert.deepEqual(store.classifySaved(io('{"token":"t","clientId":"c"}')), { state: 'ok', auth: { token: 't', clientId: 'c', userId: null, source: 'window' } });
  assert.deepEqual(store.classifySaved(io('{"encrypted":true,"token":"abc","clientId":"c"}')), { state: 'ok', auth: { token: 'dec:abc', clientId: 'c', userId: null, source: 'window' } });
});

test('classifySaved: an encrypted file the keychain cannot open is unreadable, not signed out', () => {
  const file = '{"encrypted":true,"token":"abc","clientId":"c"}';
  assert.deepEqual(store.classifySaved(io(file, { available: false })), { state: 'unreadable', reason: 'encryption-unavailable' });
  assert.deepEqual(store.classifySaved(io(file, { decrypt: () => { throw new Error('bad'); } })), { state: 'unreadable', reason: 'decrypt-failed' });
});

test('classifySaved: reading again works once the keychain is available', () => {
  const file = '{"encrypted":true,"token":"abc","clientId":"c"}';
  let available = false;
  const live = { read: () => file, encryptionAvailable: () => available, decrypt: (v) => 'dec:' + v };
  assert.equal(store.classifySaved(live).state, 'unreadable');
  available = true;
  assert.equal(store.classifySaved(live).state, 'ok');
});

test('classifySaved: userId and source are read; older files count as a window sign-in with no known account', () => {
  const ok = (json) => store.classifySaved(io(json)).auth;
  assert.deepEqual(ok('{"token":"t","clientId":"c","userId":42,"source":"manual"}'), { token: 't', clientId: 'c', userId: 42, source: 'manual' });
  assert.equal(ok('{"token":"t","clientId":"c"}').source, 'window');
  assert.equal(ok('{"token":"t","clientId":"c","userId":"x","source":"other"}').userId, null);
  assert.equal(ok('{"token":"t","clientId":"c","userId":"x","source":"other"}').source, 'window');
});

test('pickRenewedToken: only a different, non-empty oauth_token that applies to soundcloud.com', () => {
  const c = (over) => Object.assign({ name: 'oauth_token', domain: '.soundcloud.com', value: 'new' }, over);
  assert.equal(store.pickRenewedToken('old', [c()]), 'new');
  assert.equal(store.pickRenewedToken('new', [c()]), null);
  assert.equal(store.pickRenewedToken('old', [c({ value: '' })]), null);
  assert.equal(store.pickRenewedToken('old', [c({ name: 'other' })]), null);
  assert.equal(store.pickRenewedToken('old', [c({ domain: '.notsoundcloud.com.example' })]), null);
  assert.equal(store.pickRenewedToken('old', []), null);
  assert.equal(store.pickRenewedToken('old', null), null);
});

test('pickRenewedToken: with two cookies, the first equal to the current token does not hide the second', () => {
  const host = { name: 'oauth_token', domain: 'soundcloud.com', value: 'same' };
  const domain = { name: 'oauth_token', domain: '.soundcloud.com', value: 'fresh' };
  assert.equal(store.pickRenewedToken('same', [host, domain]), 'fresh');
  assert.equal(store.pickRenewedToken('same', [{ ...host, value: '' }, domain]), 'fresh');
});

test('pickRenewedToken: a cookie that belongs only to another subdomain is ignored', () => {
  const sub = { name: 'oauth_token', domain: 'api.soundcloud.com', value: 'other' };
  const sub2 = { name: 'oauth_token', domain: '.api.soundcloud.com', value: 'other' };
  assert.equal(store.pickRenewedToken('old', [sub, sub2]), null);
  assert.equal(store.pickRenewedToken('old', [sub, { name: 'oauth_token', domain: '.soundcloud.com', value: 'good' }]), 'good');
});

test('mayRenew: not again within 60 seconds', () => {
  assert.equal(store.mayRenew(1000, 0), true);
  assert.equal(store.mayRenew(30000, 1000), false);
  assert.equal(store.mayRenew(61000, 1000), true);
});

const plan = (over) => store.renewPlan({
  cookieToken: 'dead', currentToken: 'dead', hasRefreshCookie: true, loginWindowOpen: false,
  source: 'window', lastPageAt: 0, lastFailedAt: 0, now: 100 * 60 * 1000, ...over
});

test('renewPlan: the same dead cookie with a refresh cookie loads the site', () => {
  assert.equal(plan({}), 'load-site');
  assert.equal(plan({ cookieToken: null }), 'load-site');
});

test('renewPlan: a new cookie value is adopted without a page load', () => {
  assert.equal(plan({ cookieToken: 'fresh' }), 'adopt-cookie');
  assert.equal(plan({ cookieToken: 'fresh', hasRefreshCookie: false }), 'adopt-cookie');
});

test('renewPlan: no refresh cookie (manual token) does nothing', () => {
  assert.equal(plan({ hasRefreshCookie: false }), 'none');
  assert.equal(plan({ hasRefreshCookie: false, cookieToken: null }), 'none');
});

test('renewPlan: nothing starts while the sign-in window is open', () => {
  assert.equal(plan({ loginWindowOpen: true }), 'wait');
  assert.equal(plan({ loginWindowOpen: true, cookieToken: 'fresh' }), 'wait');
});

test('renewPlan: a manual token is never renewed, even with a newer cookie and a refresh cookie', () => {
  assert.equal(plan({ source: 'manual' }), 'wait');
  assert.equal(plan({ source: 'manual', cookieToken: 'fresh' }), 'wait');
  assert.equal(plan({ source: undefined, cookieToken: 'fresh' }), 'adopt-cookie');
});

test('renewPlan: 60 seconds after a failed renewal, 10 minutes after a hidden-page success', () => {
  const now = 100 * 60 * 1000;
  assert.equal(plan({ lastFailedAt: now - 30000 }), 'wait');
  assert.equal(plan({ lastFailedAt: now - 61000 }), 'load-site');
  assert.equal(plan({ lastPageAt: now - 5 * 60 * 1000 }), 'wait');
  assert.equal(plan({ lastPageAt: now - 11 * 60 * 1000 }), 'load-site');
  // a cheap cookie switch is not limited by the hidden-page gap
  assert.equal(plan({ lastPageAt: now - 1000, cookieToken: 'fresh' }), 'adopt-cookie');
});

test('nextStamps: a skipped request changes nothing, so requests every 30 s cannot block renewal forever', () => {
  let stamps = { lastFailedAt: 0, lastPageAt: 0 };
  let now = 100 * 60 * 1000;
  // one real attempt that finds nothing
  let p = plan({ ...stamps, now, hasRefreshCookie: false });
  assert.equal(p, 'none');
  stamps = store.nextStamps(stamps, p, now, false);
  assert.equal(stamps.lastFailedAt, now);
  // a request every 30 seconds is skipped; the stamp stays at the attempt, so the 60 s cooldown still ends
  let renewedAt = null;
  for (let i = 1; i <= 6 && renewedAt === null; i++) {
    now += 30000;
    p = plan({ ...stamps, now, cookieToken: 'fresh' });
    stamps = store.nextStamps(stamps, p, now, false);
    if (p !== 'wait') renewedAt = i * 30;
  }
  assert.equal(renewedAt, 60);
});

test('nextStamps: a hidden page is stamped when it starts, so failed pages stay 10 minutes apart', () => {
  const now = 100 * 60 * 1000;
  const stamps = store.nextStamps({ lastFailedAt: 0, lastPageAt: 0 }, 'load-site', now, false);
  assert.equal(stamps.lastPageAt, now);
  assert.equal(stamps.lastFailedAt, 0);
  // the page failed, a request arrives 2 minutes later: no second page
  assert.equal(plan({ ...stamps, now: now + 2 * 60 * 1000 }), 'wait');
  assert.equal(plan({ ...stamps, now: now + 10 * 60 * 1000 }), 'load-site');
  // a failed cookie attempt starts the 60 s cooldown; a successful one does not
  assert.equal(store.nextStamps({ lastFailedAt: 0, lastPageAt: 0 }, 'adopt-cookie', now, false).lastFailedAt, now);
  assert.equal(store.nextStamps({ lastFailedAt: 5, lastPageAt: 0 }, 'adopt-cookie', now, true).lastFailedAt, 5);
});

const decide = (over) => store.adoptDecision({
  source: 'window', savedUserId: 42, validation: { status: 200, userId: 42 }, generation: 3, startedGeneration: 3, ...over
});

test('adoptDecision: the same account is adopted', () => {
  assert.deepEqual(decide({}), { adopt: true, reason: 'same-account' });
  assert.equal(decide({ source: undefined }).adopt, true); // older file: treated as a window sign-in
});

test('adoptDecision: a different account is refused', () => {
  assert.deepEqual(decide({ validation: { status: 200, userId: 43 } }), { adopt: false, reason: 'other-account' });
});

test('adoptDecision: an unknown saved account is refused', () => {
  assert.deepEqual(decide({ savedUserId: null }), { adopt: false, reason: 'unverified' });
  assert.deepEqual(decide({ savedUserId: undefined }), { adopt: false, reason: 'unverified' });
});

test('adoptDecision: a failed validation is refused (no answer, 403, 401, no id in the body)', () => {
  for (const validation of [null, { status: 403, userId: null }, { status: 401, userId: null }, { status: 500, userId: 42 }, { status: 200, userId: null }]) {
    assert.deepEqual(decide({ validation }), { adopt: false, reason: 'unverified' });
  }
});

test('adoptDecision: a manual token never renews, even from the same account', () => {
  assert.deepEqual(decide({ source: 'manual' }), { adopt: false, reason: 'manual' });
});

test('adoptDecision: a changed generation refuses, even for the same account', () => {
  assert.deepEqual(decide({ generation: 4 }), { adopt: false, reason: 'stale' });
  assert.deepEqual(decide({ generation: 4, source: 'manual' }), { adopt: false, reason: 'stale' });
});

test('userIdFrom: only a positive whole number', () => {
  assert.equal(store.userIdFrom({ id: 123 }), 123);
  for (const bad of [null, undefined, {}, { id: '123' }, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: NaN }, 'x']) assert.equal(store.userIdFrom(bad), null);
});

test('formatLine: the renewal events are on the list', () => {
  for (const event of ['renewed:login-session', 'renewed:site-refresh', 'renew:none', 'renew:timeout']) {
    assert.equal(store.formatLine(event, '', 'v', 0).includes(event), true);
  }
});

test('formatLine: timestamp, version, event and a safe detail', () => {
  const t = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(store.formatLine('signed-out:unreadable', 'decrypt-failed', '1.2.7', t), '2026-01-02T03:04:05.000Z [1.2.7] signed-out:unreadable decrypt-failed\n');
  assert.equal(store.formatLine('rejected:401', '/me', '1.2.7', t), '2026-01-02T03:04:05.000Z [1.2.7] rejected:401 me\n');
  assert.equal(store.formatLine('logout:user', undefined, '1.2.7', t), '2026-01-02T03:04:05.000Z [1.2.7] logout:user\n');
  assert.equal(store.formatLine('screen:keep:refused', '', '1.2.7', t).endsWith('screen:keep:refused\n'), true);
});

test('formatLine: unknown events are dropped', () => {
  assert.equal(store.formatLine('made-up', '', 'v', 0), null);
  assert.equal(store.formatLine('screen:free text', '', 'v', 0), null);
});

test('formatLine: the renewal refusal events are on the list', () => {
  for (const event of ['renew:unverified', 'renew:other-account', 'renew:stale']) assert.equal(store.formatLine(event, '', 'v', 0).includes(event), true);
});

test('formatLine: 401 paths become a fixed endpoint label, whatever the path holds', () => {
  const line = (detail) => store.formatLine('rejected:401', detail, 'v', 0).trim().split(' ').slice(2).join(' ');
  assert.equal(line('/me'), 'rejected:401 me');
  assert.equal(line('/users/123456/tracks'), 'rejected:401 users');
  assert.equal(line('/tracks/987654321'), 'rejected:401 tracks');
  assert.equal(line('/resolve'), 'rejected:401 resolve');
  assert.equal(line('/me/likes/tracks'), 'rejected:401 me');
  // hostile input: ids, UUIDs, tokens and queries never come through
  const hostile = [
    '/550e8400-e29b-41d4-a716-446655440000',
    '/x/2-123456-98765432-abcdefghijklmnopqrstuvwxyz0123456789',
    '/me?oauth_token=abc&client_id=xyz',
    '/weird/path/with/token-abc123',
    '550e8400-e29b-41d4-a716-446655440000',
    '', undefined, null, {}, 42
  ];
  for (const bad of hostile) assert.equal(line(bad), 'rejected:401 other');
});

test('formatLine: 403 error codes map to a fixed set', () => {
  const line = (detail) => store.formatLine('blocked:403', detail, 'v', 0).trim().split(' ').slice(2).join(' ');
  assert.equal(line('human_check'), 'blocked:403 human_check');
  assert.equal(line('human_check_failed'), 'blocked:403 human_check_failed');
  assert.equal(line('forbidden'), 'blocked:403 forbidden');
  for (const bad of ['550e8400-e29b-41d4-a716-446655440000', 'bad token 2-123456-98765432-abc', 'oauth_token=abc', { error: 'x' }, undefined]) {
    assert.equal(line(bad), 'blocked:403 other');
  }
});

test('formatLine: events without a detail set drop any detail given to them', () => {
  const line = store.formatLine('renew:none', '550e8400-e29b-41d4-a716-446655440000', 'v', 0);
  assert.ok(line.endsWith('renew:none\n'));
  assert.ok(store.formatLine('signed-out:unreadable', 'free text abc', 'v', 0).endsWith('unreadable other\n'));
});

test('isNote: only the fixed screen reasons', () => {
  assert.equal(store.isNote('keep:unreadable'), true);
  assert.equal(store.isNote('login:expired'), true);
  assert.equal(store.isNote('anything else'), false);
  assert.equal(store.isNote({}), false);
});

test('appendLog appends lines and rotates a log over the size cap', () => {
  const calls = [];
  let size = 10;
  const fs = {
    mkdirSync: () => calls.push('mkdir'),
    statSync: () => ({ size }),
    renameSync: (a, b) => calls.push('rename ' + a.split(/[\\/]/).pop() + '>' + b.split(/[\\/]/).pop()),
    appendFileSync: (f, line) => calls.push('append ' + line.trim())
  };
  store.appendLog(fs, 'dir', 'one\n');
  assert.deepEqual(calls, ['mkdir', 'append one']);
  calls.length = 0;
  size = store.MAX_LOG_BYTES + 1;
  store.appendLog(fs, 'dir', 'two\n');
  assert.deepEqual(calls, ['mkdir', 'rename auth.log>auth.old.log', 'append two']);
  assert.doesNotThrow(() => store.appendLog({ mkdirSync() { throw new Error('disk'); } }, 'dir', 'x\n'));
});

test('nextStamps: a cancelled renewal changes nothing, so it cannot use up the page gap or the cooldown', () => {
  const now = 100 * 60 * 1000;
  const prev = { lastFailedAt: 7, lastPageAt: 9 };
  for (const p of ['load-site', 'adopt-cookie', 'none']) {
    assert.deepEqual(store.nextStamps(prev, p, now, 'cancelled'), prev);
  }
  // the window was closed mid-page: a page can start again right away
  assert.equal(plan({ ...store.nextStamps({ lastFailedAt: 0, lastPageAt: 0 }, 'load-site', now, 'cancelled'), now }), 'load-site');
});

test('nextStamps: a hidden page is stamped once, with its start time, and a later failure does not move it', () => {
  const start = 100 * 60 * 1000;
  const stamped = store.nextStamps({ lastFailedAt: 0, lastPageAt: 0 }, 'load-site', start, false);
  assert.equal(stamped.lastPageAt, start);
  // a failed candidate check 15 s later is stamped as a plain failure (adopt-cookie), leaving the page time alone
  const after = store.nextStamps(stamped, 'adopt-cookie', start + 15000, false);
  assert.equal(after.lastPageAt, start);
});

test('pickLoginToken: only soundcloud.com cookies count, the excluded token is skipped, a second cookie is seen', () => {
  const c = (over) => ({ name: 'oauth_token', value: 'tok', domain: '.soundcloud.com', ...over });
  assert.equal(store.pickLoginToken([c()], null), 'tok');
  assert.equal(store.pickLoginToken([c({ domain: 'api.soundcloud.com' })], null), null);
  assert.equal(store.pickLoginToken([c({ domain: '.api.soundcloud.com' })], null), null);
  assert.equal(store.pickLoginToken([c({ domain: 'notsoundcloud.com' })], null), null);
  assert.equal(store.pickLoginToken([c({ value: '' })], null), null);
  assert.equal(store.pickLoginToken([c({ value: 'rejected' })], 'rejected'), null);
  assert.equal(store.pickLoginToken([c({ value: 'rejected', domain: 'soundcloud.com' }), c({ value: 'other' })], 'rejected'), 'other');
  assert.equal(store.pickLoginToken(null, null), null);
});

test('checkManualInput: control characters, whitespace and bad client ids are refused', () => {
  const id = 'a'.repeat(32);
  assert.deepEqual(store.checkManualInput('  abc  ', ''), { token: 'abc', clientId: '' });
  assert.deepEqual(store.checkManualInput('abc', ' ' + id + ' '), { token: 'abc', clientId: id });
  assert.equal(store.checkManualInput('ab\u0000c', ''), null);
  assert.equal(store.checkManualInput('ab\u0007c', ''), null);
  assert.equal(store.checkManualInput('ab\u007fc', ''), null);
  assert.equal(store.checkManualInput('ab c', ''), null);
  assert.equal(store.checkManualInput('', ''), null);
  assert.equal(store.checkManualInput('x'.repeat(513), ''), null);
  assert.equal(store.checkManualInput(5, ''), null);
  assert.equal(store.checkManualInput('abc', 'short'), null);
  assert.equal(store.checkManualInput('abc', id.slice(1) + '\u0001'), null);
});
