# Genres

Shows the genres of the track you are playing, right under the artist in the player bar. Click a genre
and it opens the matching **“The Sound of <genre>”** Spotify playlist.

A v2 Spicetify extension — no modular runtime, no `pkg`, no stdlib. Drop in one file.


## Install

Requires [Spicetify](https://spicetify.app) 2.x.

```bash
cp genres.js ~/.config/spicetify/Extensions/genres.js
spicetify config extensions genres.js
spicetify apply
```

Restart Spotify. Play something and the genre line appears under the artist name.

Windows: `%appdata%\spicetify\Extensions\`.

## How it works

1. On every track change it asks **Spotify** for the artist's genres (the same data Drift's scan uses) —
   instant, no third-party call.
2. If Spotify has none, it asks **MusicBrainz** for the recording by artist + title, then the artist's tags.
3. If that is empty too, it asks **stats.fm** for the album's genres (coarser, broader).
3. Up to four tags are shown, title-cased, cached for 30 days in Spicetify local storage.
4. Clicking a genre searches Spotify for `The Sound of <genre>` and navigates to the first playlist
   whose name matches, falling back to a search page when there is none.

**Limits, stated plainly:** MusicBrainz is a community database — niche or very new tracks may have no
tags, and some tags are broad (`rock`, `electronic`). Its public API allows roughly one request per
second, so requests are serialised and answers are cached hard; the first play of a track can take a
second or two to show a line.

Outbound requests go to `musicbrainz.org`, and to `api.stats.fm` only when MusicBrainz has no tags for
the track. Spotify's own search API is used for the click-through. No account, no analytics.

## Development

```bash
npm test        # syntax + the MusicBrainz/tag tests against a mock client
npm run verify  # publish gate: tests, version consistency, secret scan, single file, README
```

The file loads under a mock `Spicetify` in Node, so the tests need neither Spotify nor a browser.

## Credits

Ported from the Spicetify v3 **Genres** module by **Vexcited, Tetrax-10 and Golevka2001** —
[code.vexcited.com/spicetify/genres](https://code.vexcited.com/spicetify/genres), MIT.

This port keeps the same data source and click-through, but targets the v2 extension API so it runs on
Spicetify 2.46 without the module store.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE).
