'use strict';

// Pure helpers for the saved sign-in (no electron import, so tests can load this file):
// reading auth.json without mistaking "cannot read it right now" for "signed out", picking a renewed
// oauth_token, deciding whether a renewed token may replace the saved one, and the one-line-per-event
// sign-in log (userData/logs/auth.log). Nothing here ever writes a token, cookie value or client_id anywhere.

const path = require('path');

const MAX_LOG_BYTES = 64 * 1024; // then auth.log moves to auth.old.log and starts over
const RENEW_COOLDOWN_MS = 60 * 1000; // after a renewal that found nothing new, wait this long before trying again
const SITE_RENEW_MIN_GAP_MS = 10 * 60 * 1000; // hidden-page renewals start at least this far apart (a fresh token rejected again means something else is wrong)
const SITE_RENEW_TIMEOUT_MS = 20 * 1000; // how long the hidden SoundCloud page gets to issue a new oauth_token

/** A SoundCloud user id from a /me body: a positive whole number, else null. Not a secret, but never logged. */
function userIdFrom(data) {
  const id = data && typeof data === 'object' ? data.id : null;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * What auth.json holds. io: { read() -> file text (throws when missing), encryptionAvailable(), decrypt(base64) -> token }
 *   { state: 'none' }                       no file, not JSON, or no sign-in in it: signed out
 *   { state: 'ok', auth: { token, clientId, userId, source } }
 *                                           userId: the account the sign-in belongs to (null until a /me answered)
 *                                           source: 'window' | 'manual'; files from older versions have none and count as 'window'
 *   { state: 'unreadable', reason }         the file is there but the keychain can't open it right now:
 *                                           'encryption-unavailable' or 'decrypt-failed'. The file must stay as it is.
 */
function classifySaved(io) {
  let saved;
  try {
    saved = JSON.parse(io.read());
  } catch (e) {
    return { state: 'none' };
  }
  if (!saved || typeof saved !== 'object') return { state: 'none' };
  let token = saved.token;
  if (saved.encrypted) {
    if (!io.encryptionAvailable()) return { state: 'unreadable', reason: 'encryption-unavailable' };
    try {
      token = io.decrypt(saved.token);
    } catch (e) {
      return { state: 'unreadable', reason: 'decrypt-failed' };
    }
  }
  if (token && saved.clientId) {
    return { state: 'ok', auth: { token, clientId: saved.clientId, userId: userIdFrom({ id: saved.userId }), source: saved.source === 'manual' ? 'manual' : 'window' } };
  }
  return { state: 'none' };
}

/**
 * The oauth_token value to use. Only cookies that apply to https://soundcloud.com/ (host soundcloud.com or
 * domain .soundcloud.com) count, so api.soundcloud.com and notsoundcloud.com are ignored. Empty values and the
 * excluded token (the current or the rejected one, null for none) are dropped first, so a second cookie is still seen.
 */
function pickLoginToken(cookies, excludeToken) {
  if (!Array.isArray(cookies)) return null;
  const applies = (c) => !c.domain || c.domain === 'soundcloud.com' || c.domain === '.soundcloud.com';
  const found = cookies.find((c) => c && c.name === 'oauth_token' && typeof c.value === 'string' && c.value && c.value !== excludeToken && applies(c));
  return found ? found.value : null;
}

/** The oauth_token value to switch to during a renewal: same rules as pickLoginToken, the current token excluded */
function pickRenewedToken(currentToken, cookies) {
  return pickLoginToken(cookies, currentToken);
}

// a header value with a control character can make the request fail with an error that echoes the value
const hasControlChars = (value) => [...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

/** A manually entered token and client id, checked: { token, clientId } (clientId '' when none given) or null when unusable */
function checkManualInput(token, clientId) {
  if (typeof token !== 'string') return null;
  const t = token.trim();
  if (!t || t.length > 512 || /\s/.test(t) || hasControlChars(t)) return null;
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  if (id && (!/^[a-zA-Z0-9]{32}$/.test(id) || hasControlChars(id))) return null;
  return { token: t, clientId: id };
}

/** May a renewal be tried now? lastAttemptAt is 0 when none was tried yet */
function mayRenew(now, lastAttemptAt) {
  return !lastAttemptAt || now - lastAttemptAt >= RENEW_COOLDOWN_MS;
}

/**
 * What a 401 should try, in order. Pure: main.js supplies the facts.
 *   cookieToken      the login session's oauth_token (null/'' when none)
 *   currentToken     the token Quantm is using
 *   hasRefreshCookie the login session holds an oauth_refresh_token for soundcloud.com (existence only)
 *   loginWindowOpen  the sign-in window is open (it owns the session then)
 *   source           how the saved sign-in was made: a manual token is never renewed
 *   lastPageAt       when a hidden page was last started (0: never)
 *   lastFailedAt     when a renewal last produced nothing without a page (0: never)
 * Returns 'adopt-cookie' (try the cookie's token), 'load-site' (let soundcloud.com issue a new one in a hidden
 * page), 'none' (nothing to try: counts as a failed attempt) or 'wait' (skipped, not an attempt: no timestamp changes).
 */
function renewPlan({ cookieToken, currentToken, hasRefreshCookie, loginWindowOpen, source, lastPageAt, lastFailedAt, now }) {
  if (source === 'manual') return 'wait';
  if (loginWindowOpen) return 'wait';
  if (!mayRenew(now, lastFailedAt)) return 'wait';
  if (cookieToken && cookieToken !== currentToken) return 'adopt-cookie';
  if (hasRefreshCookie) return !lastPageAt || now - lastPageAt >= SITE_RENEW_MIN_GAP_MS ? 'load-site' : 'wait';
  return 'none';
}

/**
 * The cooldown timestamps after a renewal step. A skipped request ('wait') changes nothing, so requests every
 * 30 seconds cannot keep pushing the cooldown out. outcome: true (found), false (found nothing) or 'cancelled'
 * (the renewal was dropped by a sign-in change, quit or the sign-in window): a cancelled step changes nothing,
 * so it cannot use up the page gap or the cooldown. A hidden page that ran to its own result is stamped ONCE,
 * with the time it started (pass that time as `now`), success or not. Anything else that produced nothing
 * starts the 60 second cooldown.
 */
function nextStamps(prev, plan, now, outcome) {
  if (plan === 'wait' || outcome === 'cancelled') return { lastFailedAt: prev.lastFailedAt, lastPageAt: prev.lastPageAt };
  if (plan === 'load-site') return { lastFailedAt: prev.lastFailedAt, lastPageAt: now };
  return { lastFailedAt: outcome ? prev.lastFailedAt : now, lastPageAt: prev.lastPageAt };
}

/**
 * May a candidate token replace the saved one? Pure decision, in this order:
 *   generation   the sign-in changed (new sign-in, logout, quit) since the renewal began: 'stale'
 *   source       a manual token is never renewed: 'manual'
 *   validation   { status, userId } from a /me read with the candidate; anything but a 200 with an id: 'unverified'
 *   savedUserId  no known account to compare with: 'unverified'
 *   ids differ:  'other-account'
 */
function adoptDecision({ source, savedUserId, validation, generation, startedGeneration }) {
  if (generation !== startedGeneration) return { adopt: false, reason: 'stale' };
  if (source === 'manual') return { adopt: false, reason: 'manual' };
  const candidateId = validation && validation.status === 200 ? userIdFrom({ id: validation.userId }) : null;
  const savedId = userIdFrom({ id: savedUserId });
  if (!candidateId || !savedId) return { adopt: false, reason: 'unverified' };
  if (candidateId !== savedId) return { adopt: false, reason: 'other-account' };
  return { adopt: true, reason: 'same-account' };
}

const EVENTS = new Set([
  'signed-out:no-saved-login', 'signed-out:unreadable', 'rejected:401', 'blocked:403',
  'renewed:login-session', 'renewed:site-refresh', 'renew:none', 'renew:timeout', 'renew:unverified', 'renew:other-account', 'renew:stale',
  'signed-in:window', 'signed-in:manual', 'logout:user'
]);

// screens the page reports (auth:note); a fixed list, never free text
const NOTES = new Set(['login:no-saved-login', 'login:expired', 'keep:unreadable', 'keep:human-check', 'keep:refused']);
const isNote = (value) => typeof value === 'string' && NOTES.has(value);

// api-v2 path -> a fixed label (its first segment, if it is on this list). Nothing else from a URL reaches the log.
const ENDPOINTS = new Set(['me', 'resolve', 'tracks', 'users', 'playlists', 'stream', 'search', 'likes']);
function endpointLabel(resource) {
  const match = typeof resource === 'string' ? /^\/([a-z]+)(?:\/[\w.:-]*)*$/.exec(resource) : null;
  return match && ENDPOINTS.has(match[1]) ? match[1] : 'other';
}

const ERROR_CODES = new Set(['human_check', 'human_check_failed', 'forbidden']);
const errorLabel = (code) => (typeof code === 'string' && ERROR_CODES.has(code) ? code : 'other');
const UNREADABLE_REASONS = new Set(['encryption-unavailable', 'decrypt-failed']);

// the one detail each event may carry, always from a fixed set; events not listed carry none
const DETAILS = {
  'rejected:401': endpointLabel,
  'blocked:403': errorLabel,
  'signed-out:unreadable': (reason) => (UNREADABLE_REASONS.has(reason) ? reason : 'other')
};

/** One log line, or null for an event that is not on the list */
function formatLine(event, detail, version, now) {
  if (!EVENTS.has(event) && !(String(event).startsWith('screen:') && isNote(String(event).slice(7)))) return null;
  const extra = DETAILS[event] ? DETAILS[event](detail) : '';
  return `${new Date(now).toISOString()} [${version}] ${event}${extra ? ' ' + extra : ''}\n`;
}

/** Appends one line to <dir>/auth.log; fs is injected for tests. Never throws. */
function appendLog(fs, dir, line) {
  if (!line) return;
  const file = path.join(dir, 'auth.log');
  try {
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, path.join(dir, 'auth.old.log'));
    } catch (e) { /* no log yet */ }
    fs.appendFileSync(file, line);
  } catch (e) { /* logging must never break signing in */ }
}

module.exports = { classifySaved, userIdFrom, pickRenewedToken, pickLoginToken, checkManualInput, mayRenew, renewPlan, nextStamps, adoptDecision, formatLine, endpointLabel, errorLabel, appendLog, isNote, MAX_LOG_BYTES, RENEW_COOLDOWN_MS, SITE_RENEW_MIN_GAP_MS, SITE_RENEW_TIMEOUT_MS };
