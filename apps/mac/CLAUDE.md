# apps/mac/ — the Apple app

Read this with the root `CLAUDE.md`. Pushes that touch only `apps/mac/` do not deploy the website. The Apple app has XCTest coverage in `apps/mac/UnstreamTests/`.

**Run `npm run verify:mac` before you push any change under `apps/mac/`, and say in the PR that it passed.** Nothing in CI compiles Swift, so this is the only check that catches a compile error or a failing test before it reaches `main`. It regenerates the project from `project.yml` (and stops if that changes the committed `.xcodeproj`: commit the result and rerun), builds and tests on macOS, and builds for the iOS Simulator (`scripts/verify-mac.sh`; about a minute). It needs a Mac with Xcode 26+ and XcodeGen. If your session has no Mac, say in the PR that it hasn't run, so it gets run on Brandon's Mac Studio before merging.

It replaced the GitHub Actions job `mac-build.yml` on 2026-12-26, which kept failing because GitHub had no Mac runner free. **Don't register a Mac as a self-hosted runner instead:** this repo is public, so a stranger's pull request could run code on it.

**The tests run inside a real launch of the app, and must never raise a macOS prompt.** A prompt blocks the test that triggered it until someone clicks, so an unattended run hangs (a keychain prompt held one for almost eight hours). The test build is unsigned, so the keychain items, Automation consent and other permissions your installed app holds don't carry over. `UnitTestHost.isActive` skips the app's startup during tests (menu bar item, Sparkle, welcome window, Apple events to Music), and `KeychainHelper` stops the run if a test reaches the keychain. Keep code under test free of the keychain, Apple events and permission requests, and put any new startup work behind the same guard.

**`apps/mac/`** — universal Apple app (macOS menu bar + iOS), SwiftUI. **`project.yml` is the XcodeGen definition and the source of truth for targets — edit it, not the `.xcodeproj`.**

## Mac app updates (Sparkle)

The Mac app ships as a direct GitHub release and updates itself with Sparkle 2 (SPM, filtered to macOS in `project.yml`). `api/shared/desktop-release.ts` is the single source of truth for the current release; `desktop-appcast.ts` renders it at `/appcast.xml`, and the legacy `/api/desktop/version` endpoint reads the same constant for installs older than 3.6.0. Two traps — detail in `apps/mac/docs/sparkle-updates.md`:

- **Sparkle compares `CFBundleVersion`, not the marketing version.** An appcast whose `sparkle:version` is `3.6.0` against an installed `CFBundleVersion` of `15` offers no update. Bump the build number on every release.
- **The sandbox needs three things at once**: `SUEnableInstallerLauncherService` in `Info-macOS.plist`, the `-spks`/`-spki` `mach-lookup` entitlement exceptions, and the app staying sandboxed. Break one and updates download fine then fail to install — which reads as success right up to the last step. The Developer ID `archive` + `-exportArchive` path also re-signs Sparkle's XPC helpers; don't hand-roll `codesign --deep`.

## Distribution: Sparkle only, no App Store (decided 2026-12-01)

The Mac app ships only as the Developer ID build described above, and the iOS app is not distributed at all: no Mac App Store, no App Store, no TestFlight. **Don't add App Store uploads, TestFlight builds or Xcode Cloud workflows.**

Xcode Cloud ran a "Default" workflow, configured in App Store Connect rather than in this repo, that archived both platforms on every push to `main`, web-only pushes included. The iOS archive sometimes uploaded a build to App Store Connect, which emailed the owner every time; the macOS archive failed on every run. Nothing used the output, so it was switched off. If "Xcode Cloud | Unstream" checks show up on commits again, turn the workflow off in App Store Connect (Apps → Unstream → Xcode Cloud → Manage Workflows) and remove the Xcode Cloud GitHub App's access to the repo. Don't fix the build.

It failed because it compiles the committed `Unstream.xcodeproj`, which falls behind `project.yml` whenever a Swift file is added without regenerating it. `npm run verify:mac` runs `xcodegen generate` first, so it builds what's actually in `project.yml`.

## Now-playing sources

`Platform/macOS/MediaObserver.swift` polls each player every 5 seconds, in order: Music, Spotify, Radiccio (AppleScript), Fidelia, Parachord (a WebSocket on port 9876), Plex (its HTTP API). The system Now Playing info can't be read: macOS 15.4 restricted it to Apple's own processes. A new player needs whatever it publishes itself.

**Fidelia has no AppleScript dictionary** (UNS-244). It is read through the MCP server built into it (`Services/FideliaService.swift`): JSON-RPC over HTTP at `127.0.0.1:38412/mcp` with a bearer token, which the person turns on in Fidelia ▸ Settings ▸ Agent and pastes into Unstream's Integrations settings, as with Plex. The reply's shape isn't published; `FideliaNowPlayingTests.swift` pins the one Fidelia 2.14.5 sent on a real Mac (`state`, then `track.title/artist/album/seconds`), and `parseNowPlaying` logs any 200 it can't read rather than reporting silence. No `initialize` is needed before a poll. The switch's name says "AI", but nothing here involves a model: Unstream sends one local HTTP request every 5 seconds while Fidelia runs.

## Copies of shared logic

The app cannot import the TypeScript in `api/shared/`, so it keeps its own copies. A fix here reaches users only with the app's next release.

| Copy here | Original | Full rule | Pinned by |
|---|---|---|---|
| The same-name identity check (`sameArtistByEvidence`) in `Unstream/UnstreamAPI.swift` | `api/shared/bandcamp-identity.ts` | `api/functions/CLAUDE.md`, "Search flow" | `UnstreamTests/BandcampIdentityTests.swift` |
| `Unstream/Models/PlatformCatalog.swift` | `api/shared/platform-registry.ts` | `api/CLAUDE.md`, "Platform registry" | `platform-registry-copies.test.ts` |

## What the backend expects of the app

All of these are written up in `api/functions/CLAUDE.md`:

- The app calls search Phase 2 only when Phase 1 answers `hasPendingEnrichment` ("Search flow").
- Saved artists sync through `saved-artists-sync.ts`, and the app cannot answer a two-step challenge, so the fan endpoints it calls still accept a first-factor session ("Auth on the server").
- The Apple Music library scan goes to `me-listening.ts` ("Listening signals"). ListenBrainz scrobbling is in the app only; the backend has no ListenBrainz code.
- A now-playing lookup is reported as `search_kind: now_playing`, and as the `streaming` metric for a claimed artist ("Admin tools", "Artist analytics").
