# Genres

Shows the genres of the track that is playing, in the player bar, with a click-through to the matching
**“The Sound of <genre>”** Spotify playlist.

A **v2** Spicetify extension: one file, no modular runtime, no `pkg`, no stdlib.

![Player bar with the genre line](docs/screenshots/player-bar.jpg)

## What it does

- On every track change it reads the genres for the artist — from Spotify first, because the client
  already knows them.
- Falls back to MusicBrainz (recording tags, then the artist's tags) and finally to stats.fm album genres.
- Shows up to four genres under the artist name, title-cased.
- Clicking a genre opens *The Sound of <genre>*; if no playlist matches, it opens a search page instead.
- Caches every answer for 30 days, so a repeated track is instant and offline-safe.
- Hides the row when no source has anything — it never invents a genre.

## Install

Requires [Spicetify](https://spicetify.app) **2.x** (the v2 extension system). This does **not** work on
the v3 modular runtime, and the original v3 module does not work on v2.

```bash
cp genres.js ~/.config/spicetify/Extensions/genres.js
spicetify config extensions genres.js
spicetify apply
```

Then **fully quit Spotify and reopen it**. Applying while the client runs patches the files but the
extension only loads at startup — that is, by far, the most common reason for "nothing shows up".

Windows: `%appdata%\spicetify\Extensions\`.

## Using it

| Area | What happens |
|---|---|
| Player bar, under the artist | The genre line appears once a source answers |
| Click a genre | Opens *The Sound of <genre>*, or a search page if there is no such playlist |
| Hover the row | Tooltip shows every genre, even when the line is truncated |
| Track change | The line clears and refills for the new track |
| No data anywhere | The line stays hidden |

## Sources, in order

| # | Source | What it returns | Cost |
|---|---|---|---|
| 1 | Spotify `queryArtistOverview` | the artist's own genre tags | instant, no external call |
| 2 | MusicBrainz recording | tags for that recording | ~1 request/second, rate-limited |
| 3 | MusicBrainz artist | tags for the artist entry | ~1 request/second |
| 4 | stats.fm album | album genres, coarser (`Pop`, `Electronic`) | one search + one album call |

Each answer is cached per artist + title for 30 days in Spicetify local storage (`genres:v1`).

## Meaning of numbers

The UI shows no counters. The only number that matters is the **four-tag cap**: up to four genres are
displayed, in the order the source returned them. Cached answers are dropped after 30 days.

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

## Data and privacy

| Outbound request | When | Why |
|---|---|---|
| Spotify GraphQL (`queryArtistOverview`) | every new track, first source | the artist's genres |
| `musicbrainz.org` | only if Spotify has nothing | recording / artist tags |
| `api.stats.fm` | only if both above have nothing | album genres |
| Spotify search (`api.spotify.com/v1/search`) | only when you click a genre | resolve *The Sound of …* |

Nothing else leaves the machine. No account, no analytics, no server of our own, no write access to
anything.

## Development

```bash
npm test        # syntax + tag/lookup tests against a mock Spicetify client
npm run verify  # publish gate: tests, version consistency, secret scan, single file, README, screenshot
```

| Suite | Covers |
|---|---|
| `test/genres.test.js` | MusicBrainz tag shapes, artist fallback, stats.fm album fallback, grid-area math |

The extension runs against a mock `Spicetify` in Node — no Spotify and no browser needed.

## Versioning

`1.3.1` is the current base build. `genres.js` carries `VERSION`, mirrored in `version.json` and the top
of `CHANGELOG.md`; the publish gate fails if they disagree.

## Credits

Ported from the Spicetify **v3 “Genres” module** by **Vexcited**, **Tetrax-10** and **Golevka2001** —
[code.vexcited.com/spicetify/genres](https://code.vexcited.com/spicetify/genres), MIT licensed. The
data-source idea, the “The Sound of <genre>” click-through and the grid-area placement are theirs.

This v2 port: **GeeNuTz**.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE).
