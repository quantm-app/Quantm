import test from 'node:test';
import assert from 'node:assert/strict';
import { statusDecision, errorDecision, KEEP_SCREENS, EXPIRED_MESSAGE } from '../src/js/boot-decision.js';

const apiError = (status, data) => Object.assign(new Error('x'), { status, data });

test('a 401 at boot means the sign-in expired', () => {
  assert.deepEqual(errorDecision(apiError(401, {})), { screen: 'login', reason: 'expired', message: EXPIRED_MESSAGE });
});

test('a 403 at boot keeps the sign-in (human check)', () => {
  assert.deepEqual(errorDecision(apiError(403, { error: 'human_check', url: 'https://geo.captcha-delivery.com/x' })), { screen: 'keep', reason: 'human-check' });
  assert.deepEqual(errorDecision(apiError(403, { error: 'human_check_failed' })), { screen: 'keep', reason: 'human-check' });
});

test('any other 403 at boot keeps the sign-in too', () => {
  assert.deepEqual(errorDecision(apiError(403, null)), { screen: 'keep', reason: 'refused' });
  assert.deepEqual(errorDecision(apiError(403, { error: 'forbidden' })), { screen: 'keep', reason: 'refused' });
});

test('network errors and server errors show the offline screen', () => {
  assert.deepEqual(errorDecision(apiError(0, { error: 'network' })), { screen: 'offline' });
  assert.deepEqual(errorDecision(apiError(500, null)), { screen: 'offline' });
  assert.deepEqual(errorDecision(new Error('boom')), { screen: 'offline' });
});

test('status: signed in continues, unreadable keeps, nothing saved shows the login', () => {
  assert.deepEqual(statusDecision({ loggedIn: true }), { screen: 'continue' });
  assert.deepEqual(statusDecision({ loggedIn: false, unreadable: true }), { screen: 'keep', reason: 'unreadable' });
  assert.deepEqual(statusDecision({ loggedIn: false }), { screen: 'login', reason: 'no-saved-login' });
});

test('every keep reason has a title and a one-sentence message', () => {
  for (const reason of ['unreadable', 'human-check', 'refused']) {
    assert.ok(KEEP_SCREENS[reason].title && KEEP_SCREENS[reason].message);
  }
});
