# Changelog

## 1.0.0 — 2026-11-09

First v2 release. Port of the v3 module (MIT).

### Added
- Genre line under the artist in the player bar, up to four tags.
- MusicBrainz lookup: recording tags first, artist tags as fallback.
- 30-day cache in Spicetify local storage, serialised requests with retry/backoff.
- Click a genre to open “The Sound of <genre>”; falls back to a search page when no playlist matches.
