# Changelog

## 1.1.0 — 2026-11-09

### Fixed
- **Genres were landing above the title and shifting the whole player row.** Ported the v3 layout
  approach: the now-playing info container is a CSS grid, so the row now declares `grid-area: genres`
  and the grid template gets a `"genres genres"` line inserted before `"quality quality"` — under the
  artist, above the quality badge, without moving anything else.
- Falls back to appending when the container has no grid areas, so it still shows something.

## 1.0.1 — 2026-11-09

### Fixed
- Container detection on current clients: falls back to walking up from the artist link in the player
  bar when the old class names are gone.
- The row is restored every 2 s if Spotify re-renders the bar, without re-fetching genres.
- Console breadcrumbs: `genre row injected`, `now-playing info container not found — retrying`,
  so a silent failure is impossible to misread.

## 1.0.0 — 2026-11-09

First v2 release. Port of the v3 module (MIT).

### Added
- Genre line under the artist in the player bar, up to four tags.
- MusicBrainz lookup: recording tags first, artist tags as fallback.
- 30-day cache in Spicetify local storage, serialised requests with retry/backoff.
- Click a genre to open “The Sound of <genre>”; falls back to a search page when no playlist matches.
