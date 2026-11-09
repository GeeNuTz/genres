# Contributing

## Setup

```bash
git clone <repo>
cd <repo>
npm test
```

No build step: `genres.js` is loaded as-is by Spicetify.

## Trying a change in Spotify

```bash
cp genres.js ~/.config/spicetify/Extensions/genres.js
spicetify apply
flatpak kill com.spotify.Client   # or quit Spotify completely
```

Then reopen Spotify. If nothing appears, the console tells you which step failed:
`[Genres] loaded vX.Y.Z`, `genre row injected`, or `now-playing info container not found`.

## Before opening a PR

- `npm run verify` passes — it runs the tests and the publish gate (version consistency, secret scan,
  single-file rule, README sections, screenshot presence).
- No new network destination without a README privacy row.
- Genre lookups stay cached; never add a request per render or per second.
- One file, no imports, no bundler.

## Style

- Two spaces, double quotes, semicolons.
- Comments in English, and only where the reason is not obvious from the code.
- Any new source must degrade gracefully: return `[]`, never throw, never invent a genre.
