// Genres — show the playing track's genres in the player bar, click through to "The Sound of <genre>".
//
// Port of the Spicetify v3 "Genres" module (MIT — Vexcited, Tetrax-10, Golevka2001:
// https://code.vexcited.com/spicetify/genres) to the v2 extension API, so it runs without
// the modular runtime. Genres come from Spotify's artist overview, then MusicBrainz tags, then
// stats.fm album genres.
//
// Portability: Player is the only hard dependency. Storage, GraphQL, navigation and the player-bar
// markup are probed per client and degrade instead of aborting, because the same file has to run on
// Spicetify 2.3x and 2.4x, on old and new player bars, and on clients that do not predefine
// Spotify's persisted queries. Keep the fallbacks; do not turn them back into load-time checks.

(function Genres() {
  "use strict";

  const TAG = "[Genres]";
  const VERSION = "1.4.1";
  const CACHE_KEY = "genres:v1";
  const TTL = 30 * 86400000;
  const EMPTY_TTL = 86400000;
  const MAX_TAGS = 4;
  const ROW_CLASS = "genres-v2-row";
  const REQUEST_TIMEOUT = 8000;
  const MB_SPACING = 1100;
  const BOOT_EVERY = 300;
  const BOOT_TRIES = 200;
  const ARTIST_OVERVIEW_HASH = "9f8134ef565e78621f1e1793555bd6633c5ac144ae0f89604ed3ae3f80b3c8e6";

  const GENRE_AREA = '"genres genres"';
  const QUALITY_AREA = '"quality quality"';

  const log = (...a) => console.log(TAG, ...a);
  const warn = (...a) => console.warn(TAG, ...a);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  window.GenresV2 = window.GenresV2 || { version: VERSION };

  function boot() {
    const S = window.Spicetify;
    if (!S || !S.Player || !document || !document.head) {
      Genres.tries = (Genres.tries || 0) + 1;
      if (Genres.tries === 20) warn("waiting for Spicetify.Player (a Spicetify 2.x client)");
      if (Genres.tries > BOOT_TRIES) { warn("gave up after 60 s — is this a Spicetify 2.x client?"); return; }
      setTimeout(boot, BOOT_EVERY);
      return;
    }
    try { start(S); } catch (e) { console.error(TAG, "startup failed", e); }
  }

  function start(S) {
    // ---------------------------------------------------------------- plumbing
    function makeStore() {
      const LS = S.LocalStorage;
      if (LS && typeof LS.get === "function" && typeof LS.set === "function") {
        try {
          LS.set("genres:probe", "1");
          if (typeof LS.remove === "function") LS.remove("genres:probe");
          return {
            kind: "Spicetify.LocalStorage",
            get: (k) => { try { return LS.get(k); } catch { return null; } },
            set: (k, v) => { try { LS.set(k, v); return true; } catch { return false; } },
          };
        } catch {}
      }
      try {
        window.localStorage.setItem("genres:probe", "1");
        window.localStorage.removeItem("genres:probe");
        return {
          kind: "localStorage",
          get: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
          set: (k, v) => { try { window.localStorage.setItem(k, v); return true; } catch { return false; } },
        };
      } catch {}
      return { kind: "memory", get: () => null, set: () => false };
    }

    const store = makeStore();

    let cache = {};
    try {
      const raw = store.get(CACHE_KEY);
      cache = raw ? JSON.parse(raw) : {};
    } catch {}
    if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};

    const art = document.createElement("style");
    art.textContent = `
    .genres-v2-row{display:block;font-size:11px;line-height:1.3;letter-spacing:.01em;color:var(--spice-subtext);
      opacity:.85;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;
      min-width:0;box-sizing:border-box;}
    .genres-v2-item{color:inherit;text-decoration:none;cursor:pointer;transition:color .12s ease;}
    .genres-v2-item:hover{color:var(--spice-text);text-decoration:underline;text-underline-offset:2px;}
  `;
    document.head.appendChild(art);

    // ---------------------------------------------------------------- cache
    const cacheKey = (artist, track) => (artist + "\u0000" + track).toLowerCase();
    const entryTtl = (e) => (e && Array.isArray(e.genres) && e.genres.length ? TTL : EMPTY_TTL);
    const fresh = (e) => !!e && Array.isArray(e.genres) && Date.now() - (e.at || 0) < entryTtl(e);

    function saveCache() {
      const now = Date.now();
      for (const k of Object.keys(cache)) {
        const e = cache[k];
        if (!e || now - (e.at || 0) > entryTtl(e)) delete cache[k];
      }
      store.set(CACHE_KEY, JSON.stringify(cache));
    }

    // ---------------------------------------------------------------- text
    function prettify(name) {
      const s = String(name || "").trim();
      if (!s) return "";
      try {
        return s.replace(/(^|[^\p{L}])(\p{L})/gu, (m, lead, ch) => lead + ch.toUpperCase());
      } catch {
        return s.replace(/\b\w/g, (c) => c.toUpperCase());
      }
    }

    // Recording tags first; artists often carry the genre when the recording has none.
    function tagsOf(recording) {
      const own = (recording && recording.tags) || [];
      if (own.length) return own.map((t) => t && t.name).filter(Boolean);
      const credit = (recording && recording["artist-credit"]) || [];
      const artist = credit[0] && credit[0].artist;
      return ((artist && artist.tags) || []).map((t) => t && t.name).filter(Boolean);
    }

    // ---------------------------------------------------------------- network
    // MusicBrainz asks for one request per second per client; keep calls serialised.
    let chain = Promise.resolve();
    function queued(fn) {
      const run = chain.then(fn, fn);
      chain = run.catch(() => {});
      return run;
    }

    async function getJson(url) {
      for (let attempt = 0; attempt < 3; attempt++) {
        let timer = null;
        try {
          const init = { headers: { Accept: "application/json" } };
          if (typeof AbortController === "function") {
            const ctrl = new AbortController();
            init.signal = ctrl.signal;
            timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, REQUEST_TIMEOUT);
          }
          const res = await fetch(url, init);
          if (res.ok) return await res.json();
          if (res.status !== 429 && res.status !== 503) return null;
        } catch (e) {
          log("request failed", String(e));
        } finally {
          if (timer) clearTimeout(timer);
        }
        await wait(1000 * (attempt + 1));
      }
      return null;
    }

    let mbLast = 0;
    async function mbGet(url) {
      const gap = MB_SPACING - (Date.now() - mbLast);
      if (gap > 0) await wait(gap);
      mbLast = Date.now();
      return queued(() => getJson(url));
    }

    // Spotify's own artist overview carries genres and needs no third-party call. Some clients
    // define the persisted query, some only the definition class; register it from the hash when
    // the name is missing so the fast source still works on older Spicetify builds.
    let overviewDef;
    function artistOverviewDef() {
      if (overviewDef !== undefined) return overviewDef;
      overviewDef = null;
      const G = S.GraphQL;
      if (!G) return null;
      let D = G.Definitions;
      if (!D) { try { D = G.Definitions = {}; } catch { return null; } }
      if (typeof D !== "object") return null;
      if (D.queryArtistOverview) { overviewDef = D.queryArtistOverview; return overviewDef; }
      const sample = Object.values(D).find((v) => v && typeof v === "object" && v.constructor && v.constructor !== Object);
      try {
        overviewDef = sample ? new sample.constructor("queryArtistOverview", "query", ARTIST_OVERVIEW_HASH, null) : null;
      } catch {}
      if (!overviewDef) {
        overviewDef = {
          name: "queryArtistOverview",
          operationName: "queryArtistOverview",
          operation: "query",
          sha256Hash: ARTIST_OVERVIEW_HASH,
          value: null,
        };
      }
      try { D.queryArtistOverview = overviewDef; } catch {}
      return overviewDef;
    }

    function currentLocale() {
      try {
        if (S.Locale && typeof S.Locale.getLocale === "function") {
          const v = S.Locale.getLocale();
          if (v) return String(v);
        }
      } catch {}
      try { return String(navigator.language || "").replace("_", "-"); } catch { return ""; }
    }

    async function spotifyGenres(artistUri) {
      if (!artistUri) return [];
      const G = S.GraphQL;
      if (!G || typeof G.Request !== "function") return [];
      const def = artistOverviewDef();
      if (!def) return [];
      // The client locale is the polite value, but empty string is what older query definitions
      // accepted; keep it as a second attempt so a locale change cannot regress a working client.
      const locales = [];
      for (const loc of [currentLocale(), ""]) if (!locales.includes(loc)) locales.push(loc);
      for (const locale of locales) {
        try {
          const res = await G.Request(def, { uri: artistUri, locale, includePrerelease: false });
          if (res && Array.isArray(res.errors) && res.errors.length) {
            log("spotify genres errors", res.errors.slice(0, 2));
            continue;
          }
          const items = (res && res.data && res.data.artistUnion && res.data.artistUnion.profile &&
            res.data.artistUnion.profile.genres && res.data.artistUnion.profile.genres.items) || [];
          return items.map((x) => x && x.name).filter(Boolean);
        } catch (e) { log("spotify genres failed", String(e)); }
      }
      return [];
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
      const url = new URL("https://musicbrainz.org/ws/2/recording?fmt=json&limit=1");
      url.searchParams.set("query", 'recording:"' + track + '" AND artist:"' + artist + '"');
      const search = await mbGet(url.toString());
      const first = search && search.recordings && search.recordings[0];
      if (!first || !first.id) return [];
      const rec = await mbGet(`https://musicbrainz.org/ws/2/recording/${first.id}?inc=tags+artists&fmt=json`);
      return rec ? [...new Set(tagsOf(rec).map(prettify))] : [];
    }

    // Artist-level tags: covers artists whose recordings are untagged but who exist in MusicBrainz.
    async function musicBrainzArtistGenres(artist) {
      const search = await mbGet("https://musicbrainz.org/ws/2/artist?fmt=json&limit=1&query=" +
        encodeURIComponent('artist:"' + artist + '"'));
      const first = search && search.artists && search.artists[0];
      if (!first || !first.id) return [];
      const detail = await mbGet(`https://musicbrainz.org/ws/2/artist/${first.id}?inc=tags&fmt=json`);
      return ((detail && detail.tags) || []).map((t) => t && t.name).filter(Boolean);
    }

    async function fetchGenres(artist, track, spotifyTrackId, artistUri) {
      if (!artist || !track) return [];
      const k = cacheKey(artist, track);
      const hit = cache[k];
      if (fresh(hit)) return hit.genres;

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

      genres = [...new Set(genres.filter(Boolean))].slice(0, MAX_TAGS);
      // Empty answers expire after a day: a rate-limited or offline first attempt must not blank
      // the track for a month.
      cache[k] = { at: Date.now(), genres };
      saveCache();
      return genres;
    }

    // ---------------------------------------------------------------- UI
    function nowPlayingBar() {
      const selectors = [
        '[data-testid="now-playing-bar"]',
        ".Root__now-playing-bar",
        ".main-nowPlayingBar-nowPlayingBar",
        "footer",
      ];
      for (const sel of selectors) {
        let el = null;
        try { el = document.querySelector(sel); } catch {}
        if (el) return el;
      }
      return null;
    }

    // The v3 module inserts a named grid area instead of appending a child, so the row lands under
    // the artist and above the quality badge instead of stealing the first cell.
    function withGenreArea(template) {
      const [areas, props] = String(template || "").split("/").map((x) => x.trim());
      if (!areas) return template;
      if (areas.includes(GENRE_AREA)) return props ? areas + " / " + props : areas;
      const next = areas.includes(QUALITY_AREA)
        ? areas.replace(QUALITY_AREA, GENRE_AREA + " " + QUALITY_AREA)
        : areas + " " + GENRE_AREA;
      return props ? next + " / " + props : next;
    }

    function gridTemplateOf(el) {
      if (!el) return "";
      try {
        const cs = getComputedStyle(el);
        const tpl = String(cs.getPropertyValue("grid-template") || "").trim();
        if (tpl && tpl !== "none") return tpl;
        const areas = String(cs.getPropertyValue("grid-template-areas") || "").trim();
        if (areas && areas !== "none") return areas;
      } catch {}
      return "";
    }

    const isInfoGrid = (tpl) => /"(?:title|quality)\b/.test(tpl);

    function infoGrid(box) {
      const seen = new Set();
      const pool = [];
      if (box) {
        pool.push(box);
        if (box.parentElement) pool.push(box.parentElement);
      }
      const bar = nowPlayingBar();
      if (bar) pool.push(bar, ...Array.from(bar.querySelectorAll("div")).slice(0, 80));
      for (const el of pool) {
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if (isInfoGrid(gridTemplateOf(el))) return el;
      }
      return null;
    }

    function trackInfoBox() {
      const known = document.querySelector(".main-trackInfo-container") ||
        document.querySelector(".main-nowPlayingWidget-trackInfo") ||
        document.querySelector('[data-testid="context-item-info"]');
      if (known) return known;
      const bar = nowPlayingBar();
      if (!bar) return null;
      const artist = bar.querySelector('a[href^="/artist/"]') || bar.querySelector('[data-testid="context-item-info-artist"]');
      if (!artist) return null;
      // Climb until the container also holds the track title: that is the info column.
      let el = artist.parentElement;
      for (let i = 0; i < 8 && el && el !== bar; i++) {
        if (el.querySelector && el.querySelector('a[href^="/track/"], [data-testid="context-item-info-title"]')) return el;
        el = el.parentElement;
      }
      return artist.parentElement;
    }

    // Grid placement only when the container really is the title/quality grid. Older player bars
    // (and themes that replace the layout) use a flex column, where a grid-area value hides the row;
    // there it becomes a full-width line instead.
    function fitRow(box, row) {
      const grid = infoGrid(box);
      if (grid && grid === box) {
        const tpl = gridTemplateOf(grid);
        if (tpl && !tpl.includes(GENRE_AREA)) {
          try { grid.style.setProperty("grid-template", withGenreArea(tpl)); } catch {}
        }
        row.style.gridArea = "genres";
        row.style.flex = "";
        row.style.width = "";
        return;
      }
      row.style.gridArea = "";
      row.style.flex = "1 0 100%";
      row.style.width = "100%";
      row.style.minWidth = "0";
    }

    async function soundOfUri(genre) {
      if (!S.CosmosAsync || typeof S.CosmosAsync.get !== "function") return null;
      try {
        const q = encodeURIComponent("The Sound of " + genre);
        const data = await S.CosmosAsync.get("https://api.spotify.com/v1/search?type=playlist&limit=1&q=" + q);
        const item = data && data.playlists && data.playlists.items && data.playlists.items[0];
        if (item && item.name && /the sound of/i.test(item.name)) return item.uri;
      } catch (e) { log("playlist search failed", String(e)); }
      return null;
    }

    async function openSoundOf(genre) {
      const uri = await soundOfUri(genre);
      const path = uri ? "/playlist/" + uri.split(":").pop() : "/search/" + encodeURIComponent("The Sound of " + genre);
      const H = S.Platform && S.Platform.History;
      if (H && typeof H.push === "function") {
        try { H.push(path); return; } catch (e) { log("navigate failed", String(e)); }
      }
      warn("no Spicetify.Platform.History — open " + path + " manually");
    }

    let lastGenres = [];
    let missLogged = false;
    function render(genres) {
      lastGenres = Array.isArray(genres) ? genres.slice() : [];
      const box = trackInfoBox();
      if (!box) {
        if (!missLogged) {
          missLogged = true;
          warn("now-playing info container not found — run GenresV2.probe() and report the line above");
        }
        return;
      }
      missLogged = false;
      let row = box.querySelector("." + ROW_CLASS);
      if (!row) {
        row = document.createElement("div");
        row.className = ROW_CLASS;
        row.style.display = "none";
        box.appendChild(row);
        log("genre row injected");
      }
      fitRow(box, row);
      row.textContent = "";
      if (!lastGenres.length) { row.style.display = "none"; return; }
      row.style.display = "";
      row.title = lastGenres.join(", ");
      lastGenres.forEach((g, i) => {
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
    let currentUri = "";

    async function onSongChange() {
      const item = S.Player.data && S.Player.data.item;
      if (!item) return;
      const track = item.name || "";
      const artist = (item.artists && item.artists[0] && item.artists[0].name) || "";
      currentUri = item.uri || "";
      const token = ++seq;
      const hit = cache[cacheKey(artist, track)];
      if (fresh(hit)) { render(hit.genres); return; }
      render([]);
      const trackId = item.uri ? item.uri.split(":").pop() : "";
      const artistUri = (item.artists && item.artists[0] && item.artists[0].uri) || "";
      const genres = await fetchGenres(artist, track, trackId, artistUri).catch(() => []);
      if (token === seq) render(genres);
    }

    // Not every client fires "songchange" reliably (and some fire it before Player.data updates),
    // so a slow poll is the backstop; the cache keeps it from re-fetching.
    function tick() {
      try {
        const item = S.Player.data && S.Player.data.item;
        const uri = (item && item.uri) || "";
        if (uri !== currentUri) { onSongChange().catch((e) => log("song change", String(e))); return; }
        const box = trackInfoBox();
        if (box && !box.querySelector("." + ROW_CLASS)) render(lastGenres);
      } catch (e) { log("poll", String(e)); }
    }

    const onSongChangeListener = () => { onSongChange().catch((e) => log("song change", String(e))); };
    if (typeof S.Player.addEventListener === "function") {
      S.Player.addEventListener("songchange", onSongChangeListener);
    }
    const pollId = setInterval(tick, 1500);
    onSongChange().catch(() => {});

    // ---------------------------------------------------------------- public API
    const publicApi = {
      version: VERSION,
      ready: true,
      tagsOf,
      prettify,
      fetchGenres,
      spotifyGenres,
      musicBrainzGenres,
      musicBrainzArtistGenres,
      statsFmGenres,
      diagnose: async () => {
        const item = S.Player.data && S.Player.data.item;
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
      probe: () => {
        const box = trackInfoBox();
        const row = document.querySelector("." + ROW_CLASS);
        let rowRect = null;
        try {
          if (row && typeof row.getBoundingClientRect === "function") {
            const r = row.getBoundingClientRect();
            rowRect = { width: Math.round(r.width), height: Math.round(r.height) };
          }
        } catch {}
        return {
          version: VERSION,
          spicetify: (S.Config && S.Config.version) || "unknown",
          providers: {
            graphql: !!(S.GraphQL && typeof S.GraphQL.Request === "function"),
            artistOverview: !!artistOverviewDef(),
            platform: !!(S.Platform && S.Platform.History),
            storage: store.kind,
          },
          bar: !!nowPlayingBar(),
          box: !!box,
          grid: !!(box && infoGrid(box)),
          row: !!row,
          rowRect,
          genres: lastGenres.slice(),
        };
      },
      log,
      stop() {
        try { clearInterval(pollId); } catch {}
        try {
          if (typeof S.Player.removeEventListener === "function") S.Player.removeEventListener("songchange", onSongChangeListener);
        } catch {}
        try { const row = document.querySelector("." + ROW_CLASS); if (row) row.remove(); } catch {}
        try { delete window.GenresV2; } catch { window.GenresV2 = undefined; }
      },
    };
    Object.assign(window.GenresV2, publicApi);
    log("loaded v" + VERSION);
  }

  boot();
})();

// ---------------------------------------------------------------- update card
// Checks the repository for a newer build and asks what to do — "Update now" swaps
// this instance for the new one in the running client; "Later" hides that version.
// The daily systemd/launchd/Task-Scheduler timer writes the same file to disk, so the
// next launch is already current either way.
(function GenresUpdate() {
  "use strict";
  const TAG = "[Genres·update]";
  const REPO = "GeeNuTz/genres";
  const FILE = "genres.js";
  const NOTES = "CHANGELOG.md";
  const RAW = "https://raw.githubusercontent.com/" + REPO + "/main/";
  const PAGE = "https://github.com/" + REPO + "/releases";
  const CHECK_EVERY = 6 * 3600 * 1000;
  const KEY_SEEN = "genres:updateSeen:v2";
  const KEY_CHECKED = "genres:updateChecked:v2";

  const ls = {
    get(k) { try { return window.Spicetify?.LocalStorage?.get(k) ?? localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { if (window.Spicetify?.LocalStorage?.set) { window.Spicetify.LocalStorage.set(k, v); } else { localStorage.setItem(k, v); } } catch {} },
  };

  const ver = (v) => String(v).split(".").map((n) => parseInt(n, 10) || 0);
  function newer(a, b) {
    const x = ver(a), y = ver(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0;
    }
    return false;
  }

  async function text(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  }

  function notesFor(md, version) {
    const head = new RegExp("^## \\[?" + version.replace(/\./g, "\\.") + "\\]?[^\\n]*$", "m");
    const m = head.exec(md);
    if (!m) return [];
    const rest = md.slice(m.index + m[0].length);
    const next = rest.search(/^## /m);
    const body = next === -1 ? rest : rest.slice(0, next);
    return body.split("\n")
      .map((l) => l.replace(/^###\s*/, "").trim())
      .filter((l) => l && !/^[🚀🐛🔌🛠️🤝]/.test(l))
      .map((l) => l.replace(/^[-*]\s*/, "").replace(/\*\*/g, ""))
      .slice(0, 6);
  }

  function el(tag, style, textContent) {
    const n = document.createElement(tag);
    if (style) Object.assign(n.style, style);
    if (textContent != null) n.textContent = textContent;
    return n;
  }

  function show(version, notes) {
    const old = document.getElementById("genres-update-card");
    if (old) old.remove();

    const overlay = el("div", {
      position: "fixed", inset: "0", zIndex: 99999, display: "flex",
      alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.55)",
      fontFamily: "inherit",
    });
    overlay.id = "genres-update-card";

    const card = el("div", {
      width: "min(440px, 92vw)", background: "#14161c", color: "#f2f5f9",
      borderRadius: "14px", padding: "20px 22px", boxShadow: "0 24px 60px rgba(0,0,0,.55)",
      border: "1px solid rgba(255,255,255,.08)",
    });

    const title = el("div", { fontSize: "19px", fontWeight: "700", color: "#5cf2a8", marginBottom: "2px" },
      "Genres " + version + " is out");
    const sub = el("div", { opacity: ".7", fontSize: "12px", marginBottom: "12px" },
      "You are running " + (window.GenresV2?.version || "?") + ".");

    card.appendChild(title);
    card.appendChild(sub);

    if (notes.length) {
      const list = el("div", { fontSize: "13px", lineHeight: "1.5", marginBottom: "14px", color: "#cfd6e2" });
      for (const n of notes) {
        const row = el("div", { marginBottom: "5px" }, "• " + n);
        list.appendChild(row);
      }
      card.appendChild(list);
    }

    const buttons = el("div", { display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "6px" });

    const later = el("button", {
      padding: "7px 14px", borderRadius: "8px", border: "1px solid rgba(255,255,255,.18)",
      background: "transparent", color: "#cfd6e2", cursor: "pointer", fontSize: "13px",
    }, "Later");
    later.onclick = () => { ls.set(KEY_SEEN, version); overlay.remove(); };

    const openBtn = el("button", {
      padding: "7px 14px", borderRadius: "8px", border: "1px solid rgba(255,255,255,.18)",
      background: "transparent", color: "#cfd6e2", cursor: "pointer", fontSize: "13px",
    }, "Release notes");
    openBtn.onclick = () => { try { window.open(PAGE, "_blank"); } catch {} };

    const now = el("button", {
      padding: "7px 16px", borderRadius: "8px", border: "0", background: "#5cf2a8",
      color: "#08120c", cursor: "pointer", fontSize: "13px", fontWeight: "700",
    }, "Update now");
    now.onclick = async () => {
      now.textContent = "Updating…";
      now.disabled = true;
      try {
        const src = await text(RAW + FILE);
        try { window.GenresV2?.stop?.(); } catch {}
        (0, eval)(src);
        ls.set(KEY_SEEN, version);
        overlay.remove();
        try { window.Spicetify?.showNotification?.("Genres " + version + " loaded — the updater writes it to disk for next launch", false); } catch {}
      } catch (e) {
        now.textContent = "Update failed — try later";
        console.warn(TAG, "update failed", e);
        setTimeout(() => overlay.remove(), 2500);
      }
    };

    buttons.appendChild(openBtn);
    buttons.appendChild(later);
    buttons.appendChild(now);
    card.appendChild(buttons);
    overlay.appendChild(card);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
  }

  async function check() {
  if (typeof document === "undefined" || typeof document.createElement !== "function" || !document.body) return;
    const current = window.GenresV2?.version;
    if (!current) return;
    const last = parseInt(ls.get(KEY_CHECKED) || "0", 10) || 0;
    if (Date.now() - last < CHECK_EVERY) return;
    ls.set(KEY_CHECKED, String(Date.now()));
    try {
      const src = await text(RAW + FILE);
      const m = src.match(/VERSION\s*=\s*"([0-9.]+)"/);
      if (!m || !newer(m[1], current)) return;
      const version = m[1];
      if (ls.get(KEY_SEEN) === version) return;
      const notes = notesFor(await text(RAW + NOTES).catch(() => ""), version);
      show(version, notes);
    } catch (e) { console.warn(TAG, "check failed", e); }
  }

  try { window.GenresUpdateCheck = check; } catch {}
  setTimeout(check, 8000);
  setInterval(check, CHECK_EVERY);
})();
