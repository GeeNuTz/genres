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
  const VERSION = "1.5.0";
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
  // ---------------------------------------------------------------- update card
  // Same shape as the Listening Stats updater dialog: title, release notes rendered from
  // CHANGELOG.md, the update command with a Copy button, a link to the release, and a
  // snooze ("Later"). "Update now" is this project's addition.
  (function UpdateCard() {
    "use strict";
    const RAW = "https://raw.githubusercontent.com/GeeNuTz/genres/main/";
    const PAGE = "https://github.com/GeeNuTz/genres/releases";
    const CHECK_EVERY = 6 * 3600 * 1000;
    const SNOOZE_MS = 3 * 86400000;
    const KEY_SEEN = "genres:updateCard:seen";
    const KEY_CHECKED = "genres:updateCard:checked";
    const KEY_SNOOZE = "genres:updateCard:snooze";
    const CMD = 'curl -fsSL https://raw.githubusercontent.com/GeeNuTz/genres/main/genres.js -o ~/.config/spicetify/Extensions/genres.js';
    const ls = {
      get(k) { try { return window.Spicetify?.LocalStorage?.get(k) ?? localStorage.getItem(k); } catch { return null; } },
      set(k, v) { try { if (window.Spicetify?.LocalStorage?.set) window.Spicetify.LocalStorage.set(k, v); else localStorage.setItem(k, v); } catch {} },
    };
    const parts = (v) => String(v).split(".").map((n) => parseInt(n, 10) || 0);
    function newer(a, b) {
      const x = parts(a), y = parts(b);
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

    // Minimal markdown: headings, bullets, paragraphs, inline code and bold.
    function inline(s) {
      const frag = document.createDocumentFragment();
      const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
      let last = 0, m;
      while ((m = re.exec(s))) {
        if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
        const tok = m[0];
        if (tok.startsWith("**")) {
          const b = document.createElement("strong");
          b.textContent = tok.slice(2, -2);
          frag.appendChild(b);
        } else {
          const c = document.createElement("code");
          c.textContent = tok.slice(1, -1);
          frag.appendChild(c);
        }
        last = m.index + tok.length;
      }
      if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
      return frag;
    }
    function renderNotes(md) {
      const host = document.createElement("div");
      host.className = "su-notes";
      for (const rawLine of md.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        const h = line.match(/^(#{2,4})\s+(.*)$/);
        const li = line.match(/^[-*]\s+(.*)$/);
        if (h) {
          const tag = h[1].length >= 4 ? "h4" : "h3";
          const node = document.createElement(tag);
          node.appendChild(inline(h[2]));
          host.appendChild(node);
        } else if (li) {
          let ul = host.lastElementChild;
          if (!ul || ul.tagName !== "UL") { ul = document.createElement("ul"); host.appendChild(ul); }
          const item = document.createElement("li");
          item.appendChild(inline(li[1]));
          ul.appendChild(item);
        } else {
          const p = document.createElement("p");
          p.appendChild(inline(line));
          host.appendChild(p);
        }
      }
      return host;
    }

    function styles() {
      if (document.getElementById("su-card-style")) return;
      const s = document.createElement("style");
      s.id = "su-card-style";
      s.textContent = `
        .su-update{position:fixed;inset:0;margin:auto;width:min(560px,calc(100vw - 48px));max-height:calc(100vh - 64px);
          padding:20px;border:0;border-radius:12px;background:#1b1d24;color:#eef1f6;
          box-shadow:0 24px 64px rgba(0,0,0,.55);display:flex;flex-direction:column;gap:12px;z-index:99999}
        .su-update::backdrop{background:rgba(0,0,0,.55)}
        .su-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
        .su-head h2{margin:0;font-size:20px;letter-spacing:-.02em;color:#5cf2a8}
        .su-close{background:transparent;border:0;color:#cfd6e2;cursor:pointer;font-size:18px;line-height:1;padding:4px 6px;border-radius:6px}
        .su-close:hover{background:rgba(255,255,255,.08)}
        .su-notes{flex:1 1 auto;min-height:0;overflow-y:auto;max-width:70ch;font-size:13px;line-height:1.55;color:#cfd6e2}
        .su-notes h3{margin:10px 0 4px;font-size:14px;color:#eef1f6}
        .su-notes h4{margin:8px 0 4px;font-size:13px;color:#eef1f6}
        .su-notes ul{margin:4px 0 8px;padding-left:18px}
        .su-notes li{margin:2px 0}
        .su-notes code{background:#242732;padding:1px 5px;border-radius:4px;font-size:12px}
        .su-muted{color:#8b93a3;font-size:12px;margin:0}
        .su-foot{display:grid;gap:8px;padding-top:12px;border-top:1px solid rgba(255,255,255,.1)}
        .su-cmd{display:flex;align-items:center;gap:8px;min-width:0}
        .su-cmd code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;padding:8px 10px;border-radius:6px;background:#242732;font-size:11px}
        .su-btn{border:1px solid rgba(255,255,255,.18);background:transparent;color:#cfd6e2;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:12px}
        .su-btn:hover{background:rgba(255,255,255,.06)}
        .su-primary{border:0;background:#5cf2a8;color:#08120c;font-weight:700}
        .su-actions{display:flex;gap:8px;justify-content:flex-end}
        .su-link{color:#5cf2a8;font-size:12px;text-decoration:none}
      `;
      document.head.appendChild(s);
    }

    function copy(value) {
      try {
        const api = window.Spicetify?.Platform?.ClipboardAPI;
        if (api?.copy) api.copy(value); else navigator.clipboard?.writeText(value);
        window.Spicetify?.showNotification?.("Copied. Paste it in a terminal.", false);
      } catch (e) {}
    }

    function show(version, notes) {
      styles();
      document.querySelector(".su-update")?.remove();
      const dlg = document.createElement("dialog");
      dlg.className = "su-update";

      const head = document.createElement("div");
      head.className = "su-head";
      const h2 = document.createElement("h2");
      h2.textContent = "Genres " + version + " is out";
      const close = document.createElement("button");
      close.className = "su-close";
      close.type = "button";
      close.setAttribute("aria-label", "Close");
      close.textContent = "✕";
      head.appendChild(h2); head.appendChild(close);

      const notesEl = notes && notes.trim() ? renderNotes(notes) : document.createElement("div");
      if (!notes || !notes.trim()) notesEl.textContent = "No notes for this release.";

      const foot = document.createElement("div");
      foot.className = "su-foot";
      const hint = document.createElement("p");
      hint.className = "su-muted";
      hint.textContent = "To update, run this in a terminal, then restart Spotify:";
      const cmdRow = document.createElement("div");
      cmdRow.className = "su-cmd";
      const code = document.createElement("code");
      code.textContent = CMD;
      const copyBtn = document.createElement("button");
      copyBtn.className = "su-btn";
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.onclick = () => copy(CMD);
      cmdRow.appendChild(code); cmdRow.appendChild(copyBtn);

      const link = document.createElement("a");
      link.className = "su-link";
      link.href = PAGE;
      link.target = "_blank";
      link.rel = "noreferrer noopener";
      link.textContent = "Open the release on GitHub";

      const actions = document.createElement("div");
      actions.className = "su-actions";
      const later = document.createElement("button");
      later.className = "su-btn";
      later.type = "button";
      later.textContent = "Later";
      const now = document.createElement("button");
      now.className = "su-btn su-primary";
      now.type = "button";
      now.textContent = "Update now";

      const dismiss = () => {
        ls.set(KEY_SEEN, version);
        ls.set(KEY_SNOOZE, String(Date.now() + SNOOZE_MS));
        try { dlg.close(); } catch {}
        dlg.remove();
      };
      close.onclick = dismiss;
      later.onclick = dismiss;
      dlg.addEventListener("cancel", (e) => { e.preventDefault(); dismiss(); });
      dlg.addEventListener("click", (e) => {
        const r = dlg.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
      });

      now.onclick = async () => {
        now.disabled = true;
        now.textContent = "Updating…";
        try {
          const src = await text(RAW + "genres.js");
          const api = window["GenresV2"];
          if (api && typeof api.stop === "function") {
            api.stop();
            (0, eval)(src);
            ls.set(KEY_SEEN, version);
            window.Spicetify?.showNotification?.("Genres " + version + " loaded", false);
            dlg.remove();
          } else {
            now.textContent = "Restart Spotify to finish";
            ls.set(KEY_SEEN, version);
            setTimeout(() => { try { dlg.close(); } catch {} dlg.remove(); }, 2200);
          }
        } catch (e) {
          now.textContent = "Update failed — try later";
          setTimeout(() => { now.disabled = false; now.textContent = "Update now"; }, 2500);
        }
      };

      actions.appendChild(later); actions.appendChild(now);
      foot.appendChild(hint); foot.appendChild(cmdRow); foot.appendChild(link); foot.appendChild(actions);
      dlg.appendChild(head); dlg.appendChild(notesEl); dlg.appendChild(foot);
      document.body.appendChild(dlg);
      try { dlg.showModal(); } catch { dlg.setAttribute("open", ""); }
    }

    async function check() {
      if (typeof document === "undefined" || typeof document.createElement !== "function" || !document.body) return;
      const last = parseInt(ls.get(KEY_CHECKED) || "0", 10) || 0;
      if (Date.now() - last < CHECK_EVERY) return;
      ls.set(KEY_CHECKED, String(Date.now()));
      const snoozeUntil = parseInt(ls.get(KEY_SNOOZE) || "0", 10) || 0;
      if (Date.now() < snoozeUntil) return;
      try {
        const src = await text(RAW + "genres.js");
        const m = src.match(/VERSION\s*=\s*"([0-9.]+)"/);
        if (!m || !newer(m[1], VERSION)) return;
        if (ls.get(KEY_SEEN) === m[1]) return;
        const md = await text(RAW + "CHANGELOG.md").catch(() => "");
        const lines = md.split("\n");
        const at = lines.findIndex((l) => /^## /.test(l) && l.indexOf(m[1]) !== -1);
        let section = "";
        if (at !== -1) {
          const rest = lines.slice(at + 1);
          const nextAt = rest.findIndex((l) => /^## /.test(l));
          section = (nextAt === -1 ? rest : rest.slice(0, nextAt)).join("\n");
        }
        show(m[1], section);
      } catch (e) {}
    }

    try { window.GenresUpdateCheck = check; } catch {}
    setTimeout(check, 10000);
    setInterval(check, CHECK_EVERY);
  })();

  })();


