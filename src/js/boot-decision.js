// Which screen start-up shows. Only a 401 means SoundCloud rejected the sign-in; every other
// failure keeps it, so a blocked or unreadable sign-in never looks like a signed-out one.

export const EXPIRED_MESSAGE = 'Your SoundCloud login expired. Please sign in again.';

// text for the screen that keeps the sign-in (reason -> title and one plain sentence)
export const KEEP_SCREENS = {
  unreadable: { title: 'Could not read your sign-in', message: 'Quantm could not read your saved sign-in just now. It is still saved, so try again in a moment.' },
  'human-check': { title: 'SoundCloud wants a quick check', message: 'SoundCloud asked for a quick check and it was not completed. Your sign-in is kept.' },
  refused: { title: 'SoundCloud said not now', message: 'SoundCloud refused the request for now. Your sign-in is kept, so try again in a moment.' }
};

/** From auth.status(): continue to the app, show the login, or keep the unreadable sign-in */
export function statusDecision(status) {
  if (status && status.loggedIn) return { screen: 'continue' };
  if (status && status.unreadable) return { screen: 'keep', reason: 'unreadable' };
  return { screen: 'login', reason: 'no-saved-login' };
}

/** From the error store.init() threw */
export function errorDecision(error) {
  const status = error && error.status;
  if (status === 401) return { screen: 'login', reason: 'expired', message: EXPIRED_MESSAGE };
  if (status === 403) {
    const code = error.data && error.data.error;
    return { screen: 'keep', reason: code === 'human_check' || code === 'human_check_failed' ? 'human-check' : 'refused' };
  }
  // offline is not a logged-out state: keep the login and retry when the connection is back
  return { screen: 'offline' };
}
