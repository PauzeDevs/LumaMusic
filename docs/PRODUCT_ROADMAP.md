# LumaMusic product roadmap

Reviewed 12 December 2026 against the current `master` source tree. This document distinguishes implemented capabilities from gaps that still need engineering or device verification.

## Current product snapshot

LumaMusic already includes YouTube Music discovery and streaming, Android native playback, background playback service, Android Auto browsing and transport controls, queue management, local audio imports, persistent playlists/likes/history, playlist export parsing and matching, synced and enhanced-LRC lyrics, lyric source preferences, translation, sync adjustment, a five-band Audio Lab, data saver, crossfade controls, appearance settings, and monthly/yearly listening statistics.

## Capability status

| Area | Implemented on master | Remaining work |
| --- | --- | --- |
| Playback | NewPipe/InnerTube stream resolution, native Android playback path, bounded recovery, foreground service, Android Auto, queue and repeat/shuffle controls, native dual-deck crossfade for supported streams | Device-level regression on real Android hardware; verify interruptions, Bluetooth/headset routes, background/foreground, long sessions, and source expiry. Do not guess at fixes without reproducible logs. |
| Offline library | User-selected local audio is copied into app document storage and indexed in the local library, so imported files remain available offline | Add explicit storage accounting and removal controls. Do not cache or download YouTube Music streams; no source authorization for that is implemented. Add another remote source only when its terms/API explicitly permit offline storage. |
| Data use | Persistent data-saver preference and lower-bitrate format preference where the resolver exposes alternatives | Verify actual bytes/quality on device and avoid claiming a mobile-data-only mode or artwork throttling until implemented. |
| Audio | Five-band EQ, preamp/limiter controls, reverb/balance, source-aware capability reporting, crossfade settings | Verify audible DSP per playback route and keep unsupported paths in safe bypass. |
| Lyrics | LRCLIB and Lyrics.ovh provider paths, standard/enhanced LRC parsing, word timing, line seek, provider choice, translation and persistent sync offset | Improve immersive karaoke presentation, timing regression coverage, fallback clarity and accessibility. Licensed lyric sources only; no scraping or generated lyrics. |
| Discovery | Search for tracks, artists and playlists, plus featured discovery | Bounded continuation pagination across song, artist, album and playlist search; filtering and partial-category failure handling remain in place. |
| Playlist imports | CSV/TSV, JSON, M3U, PLS and plain text parsing, matching, bounded imports and error handling | Evaluate Spotify/Apple Music/Tidal exports one format at a time; imports must not imply that those services provide playable audio. |
| Listening history | Local monthly/yearly totals, timelines, genres and top tracks | Add opt-in sharing/export of a concise recap; retain local-first privacy. |
| Settings | Appearance, Audio Lab, modules and privacy controls | Add global settings search and deep links if a single settings index is introduced. |

## Delivery order

1. Run playback regression tests on a freshly built Android app and collect build-tagged logs for any failures.
2. Ship safe local-library storage accounting and per-track removal for imported files. Remote offline downloads remain blocked unless a provider explicitly permits them.
3. Finish the immersive, word-synced lyrics experience and test LRC edge cases.
4. Add opt-in shareable monthly/yearly listening recaps.
5. Validate search pagination and add provider import formats only when there is a reliable export contract.

## Engineering principles

- Reliability and honest capability reporting come before feature count.
- Preserve NewPipe/InnerTube extraction and the existing playback architecture.
- Keep listening history and library data local by default.
- Never claim lossless audio, offline rights, word timing, or platform support without verification.
- Do not ship a stable release automatically from a development commit.
