# Third-party notices

LumaMusic's own code is covered by the PauzeX Proprietary License in
`LICENSE`. Third-party components remain under their own licences. This file
records the components with obligations that affect distribution; it is not
a complete dependency licence inventory (see `package-lock.json` for the
JavaScript tree).

## NewPipeExtractor (GPL-3.0) — action required before distribution

- Component: `com.github.teamnewpipe:NewPipeExtractor`
- Pinned version: `v0.27.1` (exact pin in
  `modules/newpipe-extractor/android/build.gradle`; do not use dynamic
  versions)
- Source: https://github.com/TeamNewPipe/NewPipeExtractor
- Licence: GNU General Public License v3.0

NewPipeExtractor is linked into the Android app as a library. The GPL-3.0 is
a copyleft licence: distributing a binary that includes GPL-3.0 code
generally requires offering the corresponding source of the combined work
under GPL-3.0 terms, which conflicts with distributing the same binary
solely under a proprietary licence that forbids redistribution and
modification.

This is recorded here rather than silently ignored. Before any public
release binary is distributed, the owner needs to choose one of:

1. Release the combined work under GPL-3.0-compatible terms, or
2. Remove/replace the NewPipeExtractor dependency with a
   permissively-licensed alternative, or
3. Obtain a separate licence from the NewPipeExtractor copyright holders.

Until that decision is made, debug-signed test APKs built by CI are for the
owner's own device testing, not public distribution.

## Other notable components

- Expo / React Native and the JavaScript dependencies in `package.json` are
  predominantly MIT-licensed (the rest are ISC/BSD/Apache-2.0/MPL-2.0 and
  similar; no GPL-only JavaScript packages); their licence texts ship in
  `node_modules`.
- AndroidX Media3 (`androidx.media3:*`, pinned in
  `modules/luma-audio-engine/android/build.gradle`) is Apache-2.0 (Google).
- `com.android.tools:desugar_jdk_libs_nio` is Apache-2.0 (Google).
