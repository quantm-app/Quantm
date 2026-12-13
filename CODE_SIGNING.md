# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What gets signed

Windows releases of Quantm: the app itself (`Quantm.exe` and the files that ship with it), the installer (`Quantm-Setup-<version>.exe`) and the portable version (`Quantm-<version>-Portable.exe`).

Every signed file is built by GitHub Actions from this public repository, from a version tag, using the [release workflow](.github/workflows/release.yml). Nothing built on a personal computer is signed. Each signing request is approved by hand before it's signed.

## Team roles

- Committers and reviewers: [drumplayer1234](https://github.com/drumplayer1234)
- Approvers: [drumplayer1234](https://github.com/drumplayer1234)

## Privacy policy

Quantm has no servers, analytics or tracking, and everything it stores stays on your computer. The full policy, including what is sent to SoundCloud, GitHub, Discord and the import sources, how your sign-in is stored, and how to delete your data, is in [PRIVACY.md](PRIVACY.md).
