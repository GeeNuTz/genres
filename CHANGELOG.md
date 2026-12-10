# Changelog

## [1.5.0] - 2026-12-10

### 🚀 Upgrades & New Features
- **The update dialog now follows the Listening Stats pattern.** Release notes are rendered from the changelog with
  their headings and bullets, the terminal command sits in a copyable block, "Open the release on GitHub" is a link
  at the bottom, and *Later* snoozes the prompt for three days.
- Esc, the ✕ button, and a click outside the dialog all dismiss it.

### 🐛 Bug Fixes & Corrections
- Release-note extraction used a hand-built regular expression that never matched a bracketed heading; it now scans
  the changelog for the heading containing the version.

### 🔌 Addons & Extensions
- Nothing new.

### 🛠️ Maintenance & Refactoring
- The Command/Copy helper uses `Spicetify.Platform.ClipboardAPI` when present, with the clipboard API as fallback.

### 🤝 Credits & Acknowledgments
- **Listening Stats (Xndr2)** — the dialog structure, the command-with-Copy block and the snooze behaviour are taken
  from its updater, which is the pattern this project now follows.

## [1.4.1] - 2026-12-10

### 🐛 Bug Fixes & Corrections
- **The update check no longer runs outside a browser.** It now returns immediately when `document.body` does not
  exist, which is the case in the test harness — the genre test that asserts "no network call when Spotify already
  knows the genre" was failing in CI because of one stray fetch.

### 🚀 Upgrades & New Features
- None in this release.

### 🔌 Addons & Extensions
- Nothing new.

### 🛠️ Maintenance & Refactoring
- Guard added in one place per file, before any scheduling.

### 🤝 Credits & Acknowledgments
- **GitHub Actions** — caught it on the first run after 1.2.0 / 1.4.0 shipped.

## [1.4.0] - 2026-12-10

### 🚀 Upgrades & New Features
- **Update card.** Genres checks its repository for a newer build on start and every six hours, then shows the
  version, the changelog highlights and **Update now** / **Later** / release page.
- **Clean hot swap.** `GenresV2.stop()` removes the player-bar row, the poll timer and the songchange listener, so
  *Update now* replaces the running instance instead of stacking a second one.

### 🐛 Bug Fixes & Corrections
- None in this release.

### 🔌 Addons & Extensions
- Nothing new.

### 🛠️ Maintenance & Refactoring
- The poll interval and the songchange listener are now stored, which is what makes the teardown possible.
- Repository is public, so the client can read its own version and changelog without a token.

### 🤝 Credits & Acknowledgments
- **Spicetify** — extension API and notification helper.
- **Listening Stats** — the update-card pattern this follows.

## [1.3.4] - 2026-11-29

### Changed
- **README screenshot replaced with a real capture.** The previous hero image was a mock; the new
  one is the actual player-bar line (title, artist, genre tags, Lossless) from the running client.
- No code change.

## [1.3.3] - 2026-11-11

### Fixed
- **Blank row on clients where 1.3.2 did nothing.** The load guard no longer requires
  `Spicetify.Platform`, `Spicetify.LocalStorage` or `Spicetify.GraphQL`; only `Spicetify.Player` is
  mandatory now. Storage falls back to the window's `localStorage` and then to memory, navigation
  degrades with a warning, and the artist-overview query is registered from its persisted hash when
  the client does not predefine it.
- The player bar is found through four selectors (`now-playing-bar` test id, `Root__now-playing-bar`,
  `main-nowPlayingBar-nowPlayingBar`, `footer`) instead of two.
- The genre row is no longer tied to the `title`/`quality` grid areas. When the info column is a flex
  column — older builds and some themes — the row is added as a full-width line instead of a grid item
  that can end up hidden.
- Track changes are also detected by a 1.5 s poll, not only by the `songchange` event.

### Changed
- Lookup requests time out after 8 s and MusicBrainz calls are spaced at 1.1 s, so one stalled request
  cannot block every later lookup.
- Empty answers are cached for a day instead of 30 days: a rate-limited or offline first attempt no
  longer blanks a track for a month.
- `GenresV2.probe()` now reports the Spicetify version, which optional APIs were detected, and whether
  the bar/container/grid/row were found — the fastest way to debug a machine-specific failure.
- `prettify()` is Unicode-aware.

## [1.3.2] - 2026-11-09

### Changed
- Genre row typography tightened so it reads as metadata, not a second artist line: 11 px, 1.3 line
  height, 85% opacity, 2 px top margin, ellipsis when it does not fit.
- Hover shows the full list in a tooltip and underlines only the hovered genre.

## [1.3.1] - 2026-11-09

### Added
- **MusicBrainz artist-tag fallback** — for artists whose recordings are untagged but who have an artist
  entry with tags.
- **`GenresV2.diagnose()`** — returns what each source says for the current track:
  `{ track, artist, spotify, musicbrainz, musicbrainzArtist, statsfm }`. No more guessing which path
  returned nothing.

## [1.3.0] - 2026-11-09

### Added
- **Spotify artist genres as the first source.** The client already exposes them through
  `queryArtistOverview` — that is what Drift's scan uses, and it is why some artists had genres there
  but nothing in this extension. No third-party request, no rate limit, instant.
- Source order is now Spotify → MusicBrainz (recording, then artist tags) → stats.fm (album).

## [1.2.0] - 2026-11-09

### Added
- **stats.fm fallback.** When MusicBrainz has no tags for a recording, the extension looks the album up
  on stats.fm and uses its genres (the generic `Music` tag is dropped).
- The track's Spotify ID is matched against stats.fm's external IDs, so a same-named song cannot
  contribute wrong genres.

### Why not replace MusicBrainz
Tested against the live API: stats.fm's `genres` field is empty on artists (even Taylor Swift) and
absent from tracks — genres live on the **album**, and read as `["Pop", "Music"]`. MusicBrainz has
finer tags per recording (`Ambient · Deep House · Downtempo · Electronic` for the track we compared).
So stats.fm is the safety net, not the source.

## [1.1.0] - 2026-11-09

### Fixed
- **Genres were landing above the title and shifting the whole player row.** Ported the v3 layout
  approach: the now-playing info container is a CSS grid, so the row now declares `grid-area: genres`
  and the grid template gets a `"genres genres"` line inserted before `"quality quality"` — under the
  artist, above the quality badge, without moving anything else.
- Falls back to appending when the container has no grid areas, so it still shows something.

## [1.0.1] - 2026-11-09

### Fixed
- Container detection on current clients: falls back to walking up from the artist link in the player
  bar when the old class names are gone.
- The row is restored every 2 s if Spotify re-renders the bar, without re-fetching genres.
- Console breadcrumbs: `genre row injected`, `now-playing info container not found — retrying`,
  so a silent failure is impossible to misread.

## [1.0.0] - 2026-11-09

First v2 release. Port of the v3 module (MIT).

### Added
- Genre line under the artist in the player bar, up to four tags.
- MusicBrainz lookup: recording tags first, artist tags as fallback.
- 30-day cache in Spicetify local storage, serialised requests with retry/backoff.
- Click a genre to open “The Sound of <genre>”; falls back to a search page when no playlist matches.
