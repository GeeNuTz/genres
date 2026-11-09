// Loads genres.js against a mock Spicetify/DOM and checks the pure lookups plus a fetch round-trip.
const path = require("path");

const els = [];
function el(tag) {
  const e = {
    tagName: (tag || "div").toUpperCase(), style: {}, children: [], textContent: "", className: "",
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    addEventListener() {}, remove() {}, querySelector: () => null,
    set innerHTML(v) { this.children = []; }, get innerHTML() { return ""; },
  };
  els.push(e);
  return e;
}

const storage = new Map();
const spicetify = {
  Player: {
    data: { item: { name: "Alright", artists: [{ name: "HD SN" }] } },
    addEventListener() {},
  },
  LocalStorage: { get: (k) => storage.get(k) ?? null, set: (k, v) => storage.set(k, String(v)) },
  Platform: { History: { push() {} } },
  CosmosAsync: { get: async () => ({ playlists: { items: [{ name: "The Sound of House", uri: "spotify:playlist:abc" }] } }) },
  GraphQL: {
    Definitions: { queryArtistOverview: {} },
    Request: async (def, vars) => ({
      data: { artistUnion: { profile: { genres: { items: vars.uri.endsWith("sp1") ? [{ name: "uk garage" }] : [] } } } },
    }),
  },
  showNotification() {},
};

global.window = { Spicetify: spicetify };
global.Spicetify = spicetify;
global.document = {
  head: el("head"),
  createElement: el,
  querySelector: () => null,
  addEventListener() {},
};

const mbSearch = { recordings: [{ id: "rec-1" }] };
const mbRecording = { tags: [{ name: "house" }, { name: "deep house" }], "artist-credit": [] };
global.fetch = async (url) => {
  const u = String(url);
  if (u.includes("musicbrainz.org/ws/2/recording?") && u.includes("NoTags")) return { ok: true, json: async () => ({ recordings: [] }) };
  if (u.includes("musicbrainz.org/ws/2/recording?fmt=json")) return { ok: true, json: async () => mbSearch };
  if (u.includes("musicbrainz.org/ws/2/recording/rec-1")) return { ok: true, json: async () => mbRecording };
  if (u.includes("api.stats.fm/api/v1/search/elastic")) {
    return { ok: true, json: async () => ({ items: { tracks: [
      { id: 1, externalIds: { spotify: ["trk1"] }, albums: [{ id: 77 }] },
    ] } }) };
  }
  if (u.includes("api.stats.fm/api/v1/albums/77")) {
    return { ok: true, json: async () => ({ item: { genres: ["House", "Music"] } }) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const fails = [];
try {
  require(path.join(__dirname, "..", "genres.js"));
} catch (e) {
  console.error("FAIL: load threw " + (e.stack || e));
  process.exit(1);
}

const V = window.GenresV2;
if (!V) { console.error("FAIL: window.GenresV2 missing"); process.exit(1); }

if (V.prettify("drum and bass") !== "Drum And Bass") fails.push("prettify: " + V.prettify("drum and bass"));
if (V.tagsOf({ tags: [{ name: "a" }, { name: "b" }] }).join(",") !== "a,b") fails.push("tagsOf own tags");
if (V.tagsOf({ tags: [], "artist-credit": [{ artist: { tags: [{ name: "x" }] } }] }).join(",") !== "x") fails.push("tagsOf artist fallback");
if (V.tagsOf({}).length !== 0) fails.push("tagsOf empty");
const tpl = '"title title" "quality quality" / 1fr';
const want = '"title title" "genres genres" "quality quality" / 1fr';
if (V.withGenreArea(tpl) !== want) fails.push("withGenreArea: " + V.withGenreArea(tpl));
if (V.withGenreArea('"title title" / 1fr') !== '"title title" "genres genres" / 1fr') fails.push("withGenreArea append");
if (V.withGenreArea(want) !== want) fails.push("withGenreArea is not idempotent");

V.fetchGenres("Some Artist", "Some Track", "", "spotify:artist:sp1").then((fromSpotify) => {
  if (fromSpotify.join(",") !== "Uk Garage") fails.push("spotify source returned " + JSON.stringify(fromSpotify));
  return V.fetchGenres("HD SN", "NoTags", "trk1");
}).then((fallback) => {
  if (fallback.join(",") !== "House") fails.push("stats.fm fallback returned " + JSON.stringify(fallback));
  return V.fetchGenres("HD SN", "Alright", "");
}).then((genres) => {
  if (genres.length !== 2) fails.push("fetchGenres returned " + JSON.stringify(genres));
  if (genres[0] !== "House") fails.push("first genre " + genres[0]);
  if (!storage.get("genres:v1")) fails.push("cache not written");
  if (fails.length) { console.error("FAIL:\n" + fails.join("\n")); process.exit(1); }
  console.log("PASS: genres — Spotify first, MB tags, stats.fm fallback, cache");
  process.exit(0);
}).catch((e) => { console.error("FAIL: fetchGenres threw " + (e.stack || e)); process.exit(1); });
