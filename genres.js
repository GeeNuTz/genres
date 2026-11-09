// Genres — show the playing track's genres in the player bar, click through to "The Sound of <genre>".
//
// Port of the Spicetify v3 "Genres" module (MIT — Vexcited, Tetrax-10, Golevka2001:
// https://code.vexcited.com/spicetify/genres) to the v2 extension API, so it runs without
// the modular runtime. Genres come from MusicBrainz tags; the click target is a Spotify search.

(function Genres() {
  "use strict";

  if (!(window.Spicetify && Spicetify.Player && Spicetify.LocalStorage && Spicetify.Platform)) {
    Genres.tries = (Genres.tries || 0) + 1;
    if (Genres.tries > 100) return;
    setTimeout(Genres, 300);
    return;
  }

  const VERSION = "1.3.2";
  const TAG = "[Genres]";
  const CACHE_KEY = "genres:v1";
  const TTL = 30 * 86400000;
  const MAX_TAGS = 4;
  const ROW_CLASS = "genres-v2-row";

  const log = (...a) => console.log(TAG, ...a);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  let cache = {};
  try { cache = JSON.parse(Spicetify.LocalStorage.get(CACHE_KEY) || "{}") || {}; } catch {}

  function saveCache() {
    const now = Date.now();
    for (const k of Object.keys(cache)) if (!cache[k] || now - cache[k].at > TTL) delete cache[k];
    try { Spicetify.LocalStorage.set(CACHE_KEY, JSON.stringify(cache)); } catch {}
  }

  const cacheKey = (artist, track) => (artist + "\u0000" + track).toLowerCase();

  function prettify(name) {
    return String(name || "").trim().replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Recording tags first; artists often carry the genre when the recording has none.
  function tagsOf(recording) {
    const own = (recording && recording.tags) || [];
    if (own.length) return own.map((t) => t && t.name).filter(Boolean);
    const credit = (recording && recording["artist-credit"]) || [];
    const artist = credit[0] && credit[0].artist;
    return ((artist && artist.tags) || []).map((t) => t && t.name).filter(Boolean);
  }

  // MusicBrainz asks for one request per second per client; keep calls serialised.
  let chain = Promise.resolve();
  function queued(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  }

  async function getJson(url) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { headers: { Accept: "application/json" } });
        if (res.ok) return await res.json();
        if (res.status !== 429 && res.status !== 503) return null;
      } catch (e) { log("request failed", String(e)); }
      await wait(1000);
    }
    return null;
  }

  // Spotify's own artist overview carries genres and needs no third-party call. Drift proved this
  // client exposes them; it is the fastest and most accurate source for the artist's style.
  async function spotifyGenres(artistUri) {
    if (!artistUri || !Spicetify.GraphQL || !Spicetify.GraphQL.Request) return [];
    try {
      const def = Spicetify.GraphQL.Definitions && Spicetify.GraphQL.Definitions.queryArtistOverview;
      if (!def) return [];
      const res = await Spicetify.GraphQL.Request(def, { uri: artistUri, locale: "", includePrerelease: false });
      const items = (res && res.data && res.data.artistUnion && res.data.artistUnion.profile &&
        res.data.artistUnion.profile.genres && res.data.artistUnion.profile.genres.items) || [];
      return items.map((x) => x && x.name).filter(Boolean);
    } catch (e) { log("spotify genres failed", String(e)); return []; }
  }

  // stats.fm keeps genres on the album, not the track, and its artist.genres field is usually empty.
  // Used only when MusicBrainz has nothing: broader coverage, coarser labels ("Pop", "Electronic").
  async function statsFmGenres(artist, track, spotifyTrackId) {
    const q = encodeURIComponent((track + " " + artist).trim());
    const found = await queued(() => getJson("https://api.stats.fm/api/v1/search/elastic?type=track&limit=5&query=" + q));
    const items = (found && found.items && found.items.tracks) || [];
    const match = items.find((t) => {
      const ids = (t.externalIds && t.externalIds.spotify) || [];
      return !spotifyTrackId || ids.includes(spotifyTrackId);
    });
    const album = match && match.albums && match.albums[0];
    if (!album || !album.id) return [];
    const detail = await queued(() => getJson("https://api.stats.fm/api/v1/albums/" + album.id));
    const genres = (detail && detail.item && detail.item.genres) || [];
    return genres.filter((g) => g && g.toLowerCase() !== "music");
  }

  async function musicBrainzGenres(artist, track) {
    const search = await queued(() => {
      const url = new URL("https://musicbrainz.org/ws/2/recording?fmt=json&limit=1");
      url.searchParams.set("query", 'recording:"' + track + '" AND artist:"' + artist + '"');
      return getJson(url.toString());
    });
    const first = search && search.recordings && search.recordings[0];
    if (!first || !first.id) return [];
    await wait(1000);
    const rec = await queued(() => getJson(`https://musicbrainz.org/ws/2/recording/${first.id}?inc=tags+artists&fmt=json`));
    return rec ? [...new Set(tagsOf(rec).map(prettify))] : [];
  }

  // Artist-level tags: covers artists whose recordings are untagged but who exist in MusicBrainz.
  async function musicBrainzArtistGenres(artist) {
    const search = await queued(() => getJson("https://musicbrainz.org/ws/2/artist?fmt=json&limit=1&query=" + encodeURIComponent('artist:"' + artist + '"')));
    const first = search && search.artists && search.artists[0];
    if (!first || !first.id) return [];
    await wait(1000);
    const detail = await queued(() => getJson(`https://musicbrainz.org/ws/2/artist/${first.id}?inc=tags&fmt=json`));
    return ((detail && detail.tags) || []).map((t) => t && t.name).filter(Boolean);
  }

  async function fetchGenres(artist, track, spotifyTrackId, artistUri) {
    if (!artist || !track) return [];
    const k = cacheKey(artist, track);
    const hit = cache[k];
    if (hit && Date.now() - hit.at < TTL) return hit.genres;

    // 1) Spotify's own tags for the artist — instant, no rate limit, no third party.
    const own = await spotifyGenres(artistUri);
    let genres = [...new Set(own.map(prettify))];

    // 2) MusicBrainz: the recording, then the artist entry.
    if (!genres.length) genres = await musicBrainzGenres(artist, track).catch(() => []);
    if (!genres.length) genres = (await musicBrainzArtistGenres(artist).catch(() => [])).map(prettify);

    // 3) stats.fm: the album the track belongs to.
    if (!genres.length) {
      genres = [...new Set(await statsFmGenres(artist, track, spotifyTrackId).catch(() => []))];
      if (genres.length) log("fallback: stats.fm album genres used");
    }

    genres = [...new Set(genres)].slice(0, MAX_TAGS);
    cache[k] = { at: Date.now(), genres };
    saveCache();
    return genres;
  }

  // ---------------------------------------------------------------- UI
  function nowPlayingBar() {
    return document.querySelector('[data-testid="now-playing-bar"]') || document.querySelector("footer");
  }
  // The v3 module inserts a named grid area instead of appending a child, so the row lands under the
  // artist and above the quality badge instead of stealing the first cell.
  const GENRE_AREA = '"genres genres"';
  const QUALITY_AREA = '"quality quality"';
  function withGenreArea(template) {
    const [areas, props] = String(template || "").split("/").map((x) => x.trim());
    if (!areas) return template;
    if (areas.includes(GENRE_AREA)) return props ? areas + " / " + props : areas;
    const next = areas.includes(QUALITY_AREA)
      ? areas.replace(QUALITY_AREA, GENRE_AREA + " " + QUALITY_AREA)
      : areas + " " + GENRE_AREA;
    return props ? next + " / " + props : next;
  }
  function infoGrid() {
    const bar = nowPlayingBar();
    if (!bar) return null;
    const pool = [bar, ...bar.querySelectorAll("div")].slice(0, 60);
    for (const el of pool) {
      let t = "";
      try { t = getComputedStyle(el).getPropertyValue("grid-template"); } catch {}
      if (t && /"title|"quality/.test(t)) return el;
    }
    return null;
  }
  function trackInfoBox() {
    const known = document.querySelector(".main-trackInfo-container") ||
      document.querySelector(".main-nowPlayingWidget-trackInfo");
    if (known) return known;
    const bar = nowPlayingBar();
    if (!bar) return null;
    const artist = bar.querySelector('a[href^="/artist/"]');
    if (!artist) return null;
    // Climb until the container also holds the track title: that is the info column.
    let el = artist.parentElement;
    for (let i = 0; i < 6 && el && el !== bar; i++) {
      if (el.querySelector && el.querySelector('a[href^="/track/"], [data-testid="context-item-info-title"]')) return el;
      el = el.parentElement;
    }
    return artist.parentElement;
  }

  async function soundOfUri(genre) {
    try {
      const q = encodeURIComponent("The Sound of " + genre);
      const data = await Spicetify.CosmosAsync.get("https://api.spotify.com/v1/search?type=playlist&limit=1&q=" + q);
      const item = data && data.playlists && data.playlists.items && data.playlists.items[0];
      if (item && item.name && /the sound of/i.test(item.name)) return item.uri;
    } catch (e) { log("playlist search failed", String(e)); }
    return null;
  }

  async function openSoundOf(genre) {
    const uri = await soundOfUri(genre);
    try {
      if (uri) Spicetify.Platform.History.push("/playlist/" + uri.split(":").pop());
      else Spicetify.Platform.History.push("/search/" + encodeURIComponent("The Sound of " + genre));
    } catch (e) { log("navigate failed", String(e)); }
  }

  let lastGenres = [];
  let boxMissLogged = false;
  function render(genres) {
    lastGenres = genres || [];
    const box = trackInfoBox();
    if (!box) {
      if (!boxMissLogged) { boxMissLogged = true; log("now-playing info container not found — retrying"); }
      return;
    }
    boxMissLogged = false;
    const grid = infoGrid();
    if (grid) {
      const tpl = getComputedStyle(grid).getPropertyValue("grid-template");
      if (tpl && !tpl.includes(GENRE_AREA)) grid.style.setProperty("grid-template", withGenreArea(tpl));
    }
    let row = box.querySelector("." + ROW_CLASS);
    if (!row) {
      row = document.createElement("div");
      row.className = ROW_CLASS;
      row.style.gridArea = "genres";
      box.appendChild(row);
      log("genre row injected");
    }
    row.textContent = "";
    if (!genres || !genres.length) { row.style.display = "none"; return; }
    row.style.display = "";
    row.title = genres.join(", ");
    genres.forEach((g, i) => {
      if (i) { const sep = document.createElement("span"); sep.textContent = " · "; row.appendChild(sep); }
      const a = document.createElement("a");
      a.className = "genres-v2-item";
      a.textContent = g;
      a.href = "#";
      a.title = "Play “The Sound of " + g + "”";
      a.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); openSoundOf(g); });
      row.appendChild(a);
    });
  }

  // ---------------------------------------------------------------- wiring
  let seq = 0;
  async function onSongChange() {
    const item = Spicetify.Player.data && Spicetify.Player.data.item;
    if (!item) return;
    const track = item.name || "";
    const artist = (item.artists && item.artists[0] && item.artists[0].name) || "";
    const token = ++seq;
    const hit = cache[cacheKey(artist, track)];
    if (hit && Date.now() - hit.at < TTL) { render(hit.genres); return; }
    render([]);
    const trackId = item.uri ? item.uri.split(":").pop() : "";
    const artistUri = (item.artists && item.artists[0] && item.artists[0].uri) || "";
    const genres = await fetchGenres(artist, track, trackId, artistUri).catch(() => []);
    if (token === seq) render(genres);
  }

  const style = document.createElement("style");
  style.textContent = `
    .genres-v2-row{font-size:11px;line-height:1.3;letter-spacing:.01em;color:var(--spice-subtext);opacity:.85;
      margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
    .genres-v2-item{color:inherit;text-decoration:none;cursor:pointer;transition:color .12s ease;}
    .genres-v2-item:hover{color:var(--spice-text);text-decoration:underline;text-underline-offset:2px;}
  `;
  document.head.appendChild(style);

  Spicetify.Player.addEventListener("songchange", () => { onSongChange().catch((e) => log("song change", String(e))); });
  onSongChange().catch(() => {});
  // Spotify re-renders the player bar often; put the row back without re-fetching.
  setInterval(() => {
    const box = trackInfoBox();
    if (!box) return;
    if (!box.querySelector("." + ROW_CLASS)) render(lastGenres);
  }, 2000);

  window.GenresV2 = {
    version: VERSION,
    tagsOf,
    prettify,
    fetchGenres,
    spotifyGenres,
    musicBrainzGenres,
    musicBrainzArtistGenres,
    statsFmGenres,
    diagnose: async () => {
      const item = Spicetify.Player.data && Spicetify.Player.data.item;
      const artist = (item && item.artists && item.artists[0] && item.artists[0].name) || "";
      const artistUri = (item && item.artists && item.artists[0] && item.artists[0].uri) || "";
      const track = (item && item.name) || "";
      const trackId = item && item.uri ? item.uri.split(":").pop() : "";
      return {
        track, artist, artistUri,
        spotify: await spotifyGenres(artistUri).catch(() => []),
        musicbrainz: await musicBrainzGenres(artist, track).catch(() => []),
        musicbrainzArtist: await musicBrainzArtistGenres(artist).catch(() => []),
        statsfm: await statsFmGenres(artist, track, trackId).catch(() => []),
      };
    },
    clearCache: () => { cache = {}; saveCache(); },
    withGenreArea,
    probe: () => ({
      version: VERSION,
      bar: !!nowPlayingBar(),
      box: !!trackInfoBox(),
      row: !!document.querySelector("." + ROW_CLASS),
      genres: lastGenres,
    }),
    log,
  };
  log("loaded v" + VERSION);
})();
