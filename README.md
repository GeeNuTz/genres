# 📦 Genres

> Shows the genres of the track that is playing, in the player bar, with a click-through to the matching
> **“The Sound of &lt;genre&gt;”** Spotify playlist.

![Player bar with the genre line](docs/screenshots/player-bar.jpg)

A **v2** Spicetify extension: one file, no modular runtime, no `pkg`, no stdlib.

## 🚀 Key Features

- **Reads the client first.** On every track change it asks Spotify for the artist's genre tags — the
  fastest source, with no external call.
- **Three fallbacks deep.** MusicBrainz recording tags, then MusicBrainz artist tags, then stats.fm album
  genres. The line only appears when a source actually has something.
- **Up to four genres** under the artist name, title-cased, in the order the source returned them.
- **Click-through built in.** Clicking a genre opens *The Sound of &lt;genre&gt;*; if no playlist matches, it
  opens a search page instead.
- **30-day cache** per artist and title, so a repeated track is instant and offline-safe.
- **Hides when empty.** It never invents a genre or shows a placeholder.
- **Probes itself.** `GenresV2.probe()` and `GenresV2.diagnose()` report layout, optional APIs and what
  each source returned for the current track.

## 🖼️ Screenshots

| Player bar |
| :--- |
| <img src="docs/screenshots/player-bar.jpg" width="480" alt="Player bar with the genre line"> |

The genre line sits under the artist name; the capture shows title, artist, genre tags and Lossless.

## 🛠️ Architecture & Tech Stack

| Component | Technology | Purpose |
| :--- | :--- | :--- |
| Extension runtime | Spicetify 2.x (v2 extension system) | loads `genres.js` at Spotify startup |
| UI | player-bar DOM row | genre line under the artist, placed by grid area with an append fallback |
| Primary source | Spotify `queryArtistOverview` (GraphQL) | the artist's own genre tags from the running client |
| Fallback sources | MusicBrainz, stats.fm | recording and artist tags, then album genres |
| Cache | `Spicetify.LocalStorage` (`genres:v1`) | 30-day answers per artist and title |
| Diagnostics | `GenresV2.probe()` / `GenresV2.diagnose()` | optional APIs, bar and grid detection, last render, per-source answers |
| Tooling | Node.js ≥ 18 | tests and the publish gate |

## ⚙️ Quick Start & Installation

Requires [Spicetify](https://spicetify.app) 2.x with the v2 extension system.

```bash
cp genres.js ~/.config/spicetify/Extensions/genres.js
spicetify config extensions genres.js
spicetify apply
```

On Windows the extensions folder is `%appdata%\spicetify\Extensions\`.

Then **fully quit Spotify and reopen it**. Applying while the client runs patches the files, but the
extension only loads at startup.

## Using it

| Area | What happens |
|---|---|
| Player bar, under the artist | The genre line appears once a source answers |
| Click a genre | Opens *The Sound of &lt;genre&gt;*, or a search page if there is no such playlist |
| Hover the row | Tooltip shows every genre, even when the line is truncated |
| Track change | The line clears and refills for the new track |
| No data anywhere | The line stays hidden |

## Compatibility

Written against Spicetify 2.46.4 / Spotify 1.2.95, but it does not assume that build. `Spicetify.Player`
is the only hard requirement; everything else is probed and has a fallback:

| Assumption | If it does not hold |
|---|---|
| `Spicetify.LocalStorage` | falls back to the window's `localStorage`, then to a memory-only cache |
| `Spicetify.GraphQL` / `queryArtistOverview` | the fast source is skipped; MusicBrainz and stats.fm still answer |
| the client predefines the artist-overview query | it is registered from its persisted hash; if that is rejected, the fallbacks run |
| `Spicetify.Platform.History` | a genre click logs a warning instead of throwing |
| `[data-testid="now-playing-bar"]` | falls back to `.Root__now-playing-bar`, `.main-nowPlayingBar-nowPlayingBar`, `footer` |
| the info column's grid has `title`/`quality` areas | the row is appended as a full-width line instead of a grid item |
| the `songchange` event fires | a 1.5 s poll detects track changes too |

If the row does not appear, open DevTools (`Ctrl+Shift+I`) and run `GenresV2.probe()`. It reports the
Spicetify version, which optional APIs were detected, whether the bar, info container, grid and row were
found, the row's measured size (a zero height means the theme is clipping it) and what was last
rendered. `GenresV2.diagnose()` reports what each of the four sources returns for the current track.

## Sources, in order

| # | Source | What it returns | Cost |
|---|---|---|---|
| 1 | Spotify `queryArtistOverview` | the artist's own genre tags | instant, no external call |
| 2 | MusicBrainz recording | tags for that recording | ~1 request/second, rate-limited |
| 3 | MusicBrainz artist | tags for the artist entry | ~1 request/second |
| 4 | stats.fm album | album genres, coarser (`Pop`, `Electronic`) | one search + one album call |

Each answer is cached per artist and title for 30 days in Spicetify local storage (`genres:v1`). Up to
four genres are displayed, in the order the source returned them; the UI shows no counters.

## Known bugs and limits

- **Some tracks show nothing.** If Spotify, MusicBrainz and stats.fm all lack tags for an artist — common
  for small, self-released or brand-new artists — there is nothing to show. This is the data, not the UI.
- **The first play of a track can lag a second or two** when it falls through to MusicBrainz, which allows
  roughly one request per second.
- **The click-through can pick a user playlist.** It takes the first Spotify result whose name matches
  *The Sound of …*; an official-looking user playlist with that name wins over the editorial one.
- **Album-level fallback genres are blunt** (`Pop`, `Music` is dropped). They are shown only when nothing
  better exists, and they are not marked as approximate.
- **Odd row placement after a client update** is possible: the row is placed by the player bar's grid
  areas. If Spotify changes that grid, the row falls back to appending and may look misplaced.
- **The row is absent in the mini player** — it targets the main now-playing bar.
- **A theme can clip it.** The row is a normal child of the info column; a theme that sets a fixed
  height or `overflow: hidden` on that column can hide it. That is a theme problem, not a data problem.

## Data and privacy

| Outbound request | When | Why |
|---|---|---|
| Spotify GraphQL (`queryArtistOverview`) | every new track, first source | the artist's genres |
| `musicbrainz.org` | only if Spotify has nothing | recording / artist tags |
| `api.stats.fm` | only if both above have nothing | album genres |
| Spotify search (`api.spotify.com/v1/search`) | only when you click a genre | resolve *The Sound of …* |

Nothing else leaves the machine. No account, no analytics, no server of its own, no write access to
anything.

## Development

```bash
npm test        # syntax + tag/lookup tests against a mock Spicetify client
npm run verify  # publish gate: tests, version consistency, secret scan, single file, README, screenshot
```

| Suite | Covers |
|---|---|
| `test/genres.test.js` | modern client, legacy client without GraphQL/LocalStorage/Platform, missing bar, corrupt cache, tag and grid helpers |

The extension runs against a mock `Spicetify` in Node — no Spotify and no browser needed.

## Versioning

`genres.js` carries `VERSION`, mirrored in `version.json` and the top of `CHANGELOG.md`; the publish
gate fails if they disagree.

## 🤝 Credits & Acknowledgments

- **[Genres (v3 module)](https://code.vexcited.com/spicetify/genres)** — Vexcited, Tetrax-10 and
  Golevka2001. The original module this port is based on: the data-source idea, the *The Sound of
  &lt;genre&gt;* click-through and the grid-area placement. MIT.
- **[Spicetify](https://spicetify.app)** — the Spicetify project. Runtime and extension API. Used to
  load the extension and reach the player, platform and storage APIs.
- **[MusicBrainz](https://musicbrainz.org)** — MusicBrainz. Recording and artist tag fallback when
  Spotify has no genres.
- **[stats.fm](https://stats.fm)** — stats.fm. Album-genre fallback when both Spotify and MusicBrainz
  have nothing.

The v2 port and its changes are part of this repository.

## License

MIT — see [`LICENSE`](LICENSE).

## Changelog

Every release is listed in [`CHANGELOG.md`](CHANGELOG.md).
