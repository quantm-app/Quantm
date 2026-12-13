# Quantm privacy policy

Last updated: 2026-12-13

Quantm is a free, open-source desktop app for SoundCloud (Windows, macOS and Linux). This policy covers the Quantm desktop app published at https://github.com/quantm-app/Quantm. Quantm is unofficial and not affiliated with SoundCloud.

## The short version

- Quantm has **no servers of its own**, no accounts of its own, no analytics, no tracking and no ads. The developers never receive your data.
- Everything Quantm keeps is stored **on your computer**. Nothing it stores is uploaded anywhere.
- Quantm talks to SoundCloud on your behalf, with your own SoundCloud account, and to a few other services listed below only when you use the matching feature.

## Your SoundCloud sign-in

- You sign in to SoundCloud in a sign-in window inside Quantm (SoundCloud's own sign-in page), or by pasting a token yourself. Quantm never sees or stores your SoundCloud password.
- After you sign in, Quantm keeps your SoundCloud access token, the app id SoundCloud's website uses, and your SoundCloud user id in a file called `auth.json` in Quantm's data folder.
- The token is **encrypted** with your operating system's secure storage (Windows DPAPI, the macOS Keychain, or the Linux secret store) through Electron's `safeStorage`. **If your system has no secure storage available** (some Linux setups), Quantm stores the token **unencrypted** in that file instead, readable by anyone with access to your user account, and says so in its log. It does not send the token anywhere except to SoundCloud.
- When SoundCloud expires your session, Quantm may renew it by opening a SoundCloud page in a hidden window using the same sign-in session. A renewed token is only kept if it belongs to the same SoundCloud account.
- The sign-in window keeps SoundCloud's cookies in Quantm's own browser storage, like a web browser does.

## What Quantm sends, and to whom

Quantm only sends what each feature needs:

| Service | When | What is sent |
| --- | --- | --- |
| **SoundCloud** (soundcloud.com, api-v2.soundcloud.com, sndcdn.com, soundcloud.cloud) | Whenever you use Quantm signed in | Your access token and your requests: browsing, searching, playing, liking, following, reposting, playlists and comments. These are the same actions you could take on soundcloud.com, done with your account. Audio, artwork and waveforms are downloaded from SoundCloud's servers. Some label tracks use SoundCloud's copy-protection license server. |
| **DataDome** (captcha-delivery.com), SoundCloud's bot protection | Only if SoundCloud asks for a "human check" | The check runs in a separate Quantm window, like in a browser. Quantm keeps the resulting clearance cookie (up to a year) and sends it back to SoundCloud with requests. |
| **GitHub** (api.github.com, github.com) | Shortly after start-up and every 6 hours | A request for the latest Quantm release. When an update is downloaded, it comes from GitHub. No personal data is sent. |
| **Spotify** (open.spotify.com) | Only when you import a Spotify playlist | The public playlist link you paste. Quantm reads the public embed page. It never asks for or uses a Spotify login. |
| **Audius** (api.audius.co) and **Bandcamp** (bandcamp.com) | Only when an imported song isn't on SoundCloud, or when you play an Audius song | The song title and artist being searched for. Audius songs stream from Audius. |
| **Discord** | Only if "Discord status" is on (Settings → Playback) and Discord is running on your computer | See below. |

Quantm does not use analytics, telemetry, advertising or crash-reporting services. Crash reports are written to your disk only and are never uploaded.

## Sharing what you listen to on Discord (optional)

"Discord status" is **on by default** and can be turned off in Settings → Playback. When it is on and the Discord app is running, Quantm talks to Discord **on your own computer** (a local connection, not over the internet). Discord then shows on your profile, to whoever can see your Discord activity: the title and artist of the song you're playing, its artwork, the playback time, and buttons linking to the song and artist on SoundCloud. When nothing is playing it shows "Browsing" or the paused song (you can turn the idle status off). What Discord does with this is covered by Discord's privacy policy.

## What is stored on your computer

All of this lives in Quantm's data folder (`%APPDATA%\Quantm` on Windows, `~/Library/Application Support/Quantm` on macOS, `~/.config/Quantm` on Linux) and never leaves your computer:

- your sign-in (`auth.json`, see above) and SoundCloud cookies from the sign-in and human-check windows;
- settings, themes, playlists you made in Quantm, cue points and transitions, and a backup copy of these (`settings-backup.json`);
- your queue and where you left off;
- listening statistics (what you played and for how long), Auto mix's memory of songs and transitions, and your thumbs-up/down ratings;
- downloaded songs and their artwork, only for tracks whose artist allows downloads (`offline` folder);
- window size and position;
- logs: sign-in events (no passwords, tokens or cookies), human-check steps (cookie values and links removed), and crash logs with crash dump files.

Nothing is kept for any set time: it stays until you remove it.

## Deleting your data

- **Sign out** (Settings → Account) deletes `auth.json` and the sign-in window's cookies.
- **Remove all downloads** (Settings → Playback) deletes downloaded songs and artwork.
- Several features have their own reset (theme, Auto mix learning, equalizer).
- **To delete everything**, quit Quantm and delete its data folder (listed above). Uninstalling Quantm does **not** delete this folder, so you can reinstall without losing your settings; delete it yourself if you want everything gone.
- Data held by SoundCloud, Discord or the other services is controlled by them and their privacy policies (for example, removing your SoundCloud likes or connected apps is done on SoundCloud).

## Children

Quantm is a client for SoundCloud and has no age checks of its own. Use of SoundCloud is subject to SoundCloud's terms, including its age requirements.

## Changes

If what Quantm stores or sends changes, this file is updated in the same release, and the change is visible in the repository's history at https://github.com/quantm-app/Quantm/commits/main/PRIVACY.md.

## Contact

Questions or concerns: open an issue at https://github.com/quantm-app/Quantm/issues.
