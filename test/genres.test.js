// Loads genres.js in a fresh VM per scenario: the point is the fallbacks, not only the happy path.
// Every scenario gets its own Spicetify/DOM mock, so a client without GraphQL, LocalStorage or a
// grid-based player bar is exercised exactly like the friend's machine was.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "genres.js"), "utf8");
// compare against the manifest instead of a literal, so a release bump is one edit, not two
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
const fails = [];
const ok = (name, cond, detail) => { if (!cond) fails.push(name + (detail ? " — " + detail : "")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- tiny DOM
function descendants(node, out) {
  out = out || [];
  for (const c of node.children) { out.push(c); descendants(c, out); }
  return out;
}

function matches(node, selector) {
  return String(selector).split(",").some((part) => {
    const s = part.trim();
    if (!s) return false;
    const attr = s.match(/^\[([\w-]+)(?:([\^$*=]?)="([^"]*)")?\]$/);
    if (attr) {
      const val = node.getAttribute(attr[1]);
      if (val == null) return false;
      if (!attr[2]) return true;
      if (attr[2] === "=") return String(val) === attr[3];
      if (attr[2] === "^=") return String(val).startsWith(attr[3]);
      if (attr[2] === "$=") return String(val).endsWith(attr[3]);
      if (attr[2] === "*=") return String(val).includes(attr[3]);
      return false;
    }
    if (s[0] === ".") return String(node.className || "").split(/\s+/).includes(s.slice(1));
    if (/^[a-z][a-z0-9]*$/i.test(s)) return node.tagName === s.toUpperCase();
    return false;
  });
}

function el(tag, attrs) {
  const node = {
    tagName: String(tag || "div").toUpperCase(),
    style: { setProperty(k, v) { this[k] = v; } },
    children: [],
    className: (attrs && attrs.className) || "",
    id: (attrs && attrs.id) || "",
    title: "",
    href: "",
    dataset: {},
    attrs: Object.assign({}, attrs),
    parentElement: null,
    isConnected: true,
    _styles: {},
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    insertBefore(c, ref) {
      const i = this.children.indexOf(ref);
      c.parentElement = this;
      if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
      return c;
    },
    addEventListener() {},
    remove() {
      const p = this.parentElement;
      if (p) p.children = p.children.filter((x) => x !== this);
      this.isConnected = false;
    },
    getBoundingClientRect() { return { width: 200, height: 16 }; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) { return descendants(this).filter((n) => matches(n, sel)); },
  };
  let text = "";
  Object.defineProperty(node, "textContent", {
    configurable: true,
    get() { return text || node.children.map((c) => c.textContent).join(""); },
    set(v) { text = String(v); if (text === "") node.children = []; },
  });
  return node;
}

function makeDoc(body) {
  const head = el("head");
  body = body || el("body");
  const all = () => [body, head, ...descendants(body), ...descendants(head)];
  return {
    head, body, readyState: "complete",
    createElement: (t) => el(t),
    querySelector: (s) => all().find((n) => matches(n, s)) || null,
    querySelectorAll: (s) => all().filter((n) => matches(n, s)),
    addEventListener() {},
  };
}

function lsMock() {
  const m = new Map();
  return {
    map: m,
    get: (k) => (m.has(k) ? m.get(k) : null),
    set: (k, v) => { m.set(k, String(v)); },
    remove: (k) => { m.delete(k); },
  };
}

function load(env) {
  const sandbox = {
    window: { Spicetify: env.spicetify, localStorage: env.localStorage, location: { assign() {} } },
    document: env.document,
    getComputedStyle: (node) => ({ getPropertyValue: (p) => (node && node._styles && node._styles[p]) || "" }),
    navigator: { language: "en-US" },
    fetch: env.fetch,
    console: { log() {}, warn() {}, error: (...a) => console.error(...a) },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, AbortController,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: "genres.js" });
  return sandbox.window.GenresV2;
}

// MB/stats.fm stand-in: only what the lookup code asks for.
function musicbrainzFetch() {
  return async (url) => {
    const u = String(url);
    if (u.includes("musicbrainz.org/ws/2/recording?")) return { ok: true, json: async () => ({ recordings: [{ id: "rec-1" }] }) };
    if (u.includes("musicbrainz.org/ws/2/recording/rec-1")) return { ok: true, json: async () => ({ tags: [{ name: "house" }, { name: "deep house" }], "artist-credit": [] }) };
    if (u.includes("musicbrainz.org/ws/2/artist?")) return { ok: true, json: async () => ({ artists: [] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

async function main() {
  // ------------------------------------------------------------ 1. modern client
  {
    const scene = makeDoc();
    const bar = el("footer", { "data-testid": "now-playing-bar" });
    const box = el("div", { className: "main-trackInfo-container" });
    box._styles["grid-template"] = '"pretitle pretitle" "title title" "badges subtitle" "quality quality" / auto 1fr';
    const name = el("div");
    name.appendChild(el("a", { href: "/track/t1" }));
    name.appendChild(el("a", { href: "/artist/sp1" }));
    box.appendChild(name);
    bar.appendChild(box);
    scene.body.appendChild(bar);

    const storage = lsMock();
    const artistOverview = {};
    const spicetify = {
      Config: { version: "2.46.4" },
      Player: {
        data: { item: { uri: "spotify:track:t1", name: "Alright", artists: [{ name: "HD SN", uri: "spotify:artist:sp1" }] } },
        addEventListener() {},
      },
      LocalStorage: storage,
      Platform: { History: { push() {} } },
      GraphQL: {
        Definitions: { queryArtistOverview: artistOverview },
        Request: async (def, vars) => ({
          data: { artistUnion: { profile: { genres: { items: /sp1$/.test(vars.uri) ? [{ name: "uk garage" }] : [] } } } },
        }),
      },
      CosmosAsync: { get: async () => ({ playlists: { items: [{ name: "The Sound of House", uri: "spotify:playlist:abc" }] } }) },
    };

    const V = load({ spicetify, document: scene, localStorage: undefined, fetch: musicbrainzFetch() });
    await sleep(60);
    const p = V.probe();
    ok("modern: ready", V.ready === true);
    ok("modern: version matches package.json", V.version === PKG.version, V.version);
    ok("modern: spicetify version", p.spicetify === "2.46.4", p.spicetify);
    ok("modern: storage", p.providers.storage === "Spicetify.LocalStorage", p.providers.storage);
    ok("modern: graphql", p.providers.graphql === true);
    ok("modern: artist overview", p.providers.artistOverview === true);
    ok("modern: platform", p.providers.platform === true);
    ok("modern: bar", p.bar === true);
    ok("modern: box", p.box === true);
    ok("modern: grid", p.grid === true);
    ok("modern: row", p.row === true);
    ok("modern: grid area added", String(box.style["grid-template"]).includes('"genres genres"'), box.style["grid-template"]);

    const row = box.querySelector(".genres-v2-row");
    ok("modern: row in grid", !!row);
    if (row) {
      ok("modern: row uses grid area", row.style.gridArea === "genres", String(row.style.gridArea));
      ok("modern: row visible", row.style.display !== "none", String(row.style.display));
      ok("modern: row text", String(row.textContent).includes("Uk Garage"), String(row.textContent));
    }
    ok("modern: cache written", !!storage.map.get("genres:v1"));

    const cached = await V.fetchGenres("HD SN", "Alright", "t1", "spotify:artist:sp1");
    ok("modern: spotify genres", cached.join(",") === "Uk Garage", JSON.stringify(cached));
    ok("modern: probe genres", V.probe().genres.join(",") === "Uk Garage", JSON.stringify(V.probe().genres));
  }

  // ------------------------------------------------------------ 2. legacy client
  {
    const scene = makeDoc();
    const bar = el("div", { className: "Root__now-playing-bar" });
    const box = el("div", { className: "main-nowPlayingWidget-trackInfo" });
    box.appendChild(el("a", { href: "/track/z" }));
    box.appendChild(el("a", { href: "/artist/no" }));
    bar.appendChild(box);
    scene.body.appendChild(bar);

    const localStorageMock = {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
    };
    // No Spicetify.LocalStorage, no Platform, no GraphQL: the 1.3.2 load guard rejected this client.
    const spicetify = {
      Player: {
        data: { item: { uri: "spotify:track:z", name: "Some Track", artists: [{ name: "Some Artist", uri: "spotify:artist:no" }] } },
        addEventListener() {},
      },
    };

    const V = load({ spicetify, document: scene, localStorage: localStorageMock, fetch: musicbrainzFetch() });
    await sleep(60);
    const p = V.probe();
    ok("legacy: ready", V.ready === true);
    ok("legacy: no graphql", p.providers.graphql === false);
    ok("legacy: no overview def", p.providers.artistOverview === false);
    ok("legacy: no platform", p.providers.platform === false);
    ok("legacy: storage fallback", p.providers.storage === "localStorage", p.providers.storage);
    ok("legacy: bar found", p.bar === true);
    ok("legacy: box found", p.box === true, JSON.stringify(p));
    ok("legacy: grid absent", p.grid === false);

    const genres = await V.fetchGenres("Some Artist", "Some Track", "z", "spotify:artist:no");
    ok("legacy: musicbrainz tags", genres.join(",") === "House,Deep House", JSON.stringify(genres));
    ok("legacy: cache in localStorage", !!localStorageMock.getItem("genres:v1"));

    await sleep(1400); // the initial lookup is serialised behind the MusicBrainz spacing
    const row = box.querySelector(".genres-v2-row");
    ok("legacy: row injected", !!row);
    if (row) {
      ok("legacy: row is not a grid item", row.style.gridArea === "", String(row.style.gridArea));
      ok("legacy: row is a full-width line", row.style.flex === "1 0 100%" && row.style.width === "100%", row.style.flex);
      ok("legacy: row text", String(row.textContent).includes("House"), String(row.textContent));
    }
  }

  // ------------------------------------------------------------ 3. no player bar, corrupt cache
  {
    const scene = makeDoc();
    const spicetify = {
      Player: { data: { item: null }, addEventListener() {} },
      LocalStorage: { get: () => "{not json", set() {}, remove() {} },
    };
    const V = load({ spicetify, document: scene, localStorage: undefined, fetch: musicbrainzFetch() });
    await sleep(30);
    ok("broken: still ready", V.ready === true);
    ok("broken: bar absent", V.probe().bar === false);
    ok("broken: survives corrupt cache", V.probe().box === false);
  }

  // ------------------------------------------------------------ 4. pure helpers
  {
    const scene = makeDoc(el("body"));
    const spicetify = { Player: { data: { item: null }, addEventListener() {} } };
    const V = load({ spicetify, document: scene, localStorage: undefined, fetch: musicbrainzFetch() });

    ok("prettify spaces", V.prettify("drum and bass") === "Drum And Bass", V.prettify("drum and bass"));
    ok("prettify ampersand", V.prettify("r&b") === "R&B", V.prettify("r&b"));
    ok("prettify empty", V.prettify("") === "");
    ok("tagsOf own", V.tagsOf({ tags: [{ name: "a" }, { name: "b" }] }).join(",") === "a,b");
    ok("tagsOf artist fallback", V.tagsOf({ tags: [], "artist-credit": [{ artist: { tags: [{ name: "x" }] } }] }).join(",") === "x");
    ok("tagsOf empty", V.tagsOf({}).length === 0);

    const tpl = '"title title" "quality quality" / 1fr';
    const want = '"title title" "genres genres" "quality quality" / 1fr';
    ok("withGenreArea insert", V.withGenreArea(tpl) === want, V.withGenreArea(tpl));
    ok("withGenreArea append", V.withGenreArea('"title title" / 1fr') === '"title title" "genres genres" / 1fr', V.withGenreArea('"title title" / 1fr'));
    ok("withGenreArea idempotent", V.withGenreArea(want) === want);
  }

  // ------------------------------------------------------------ 5. locale retry
  {
    const scene = makeDoc();
    const bar = el("footer", { "data-testid": "now-playing-bar" });
    const box = el("div", { className: "main-trackInfo-container" });
    box.appendChild(el("a", { href: "/artist/sp9" }));
    bar.appendChild(box);
    scene.body.appendChild(bar);

    const spicetify = {
      Player: { data: { item: null }, addEventListener() {} },
      GraphQL: {
        Definitions: { queryArtistOverview: {} },
        Request: async (def, vars) => (vars.locale === ""
          ? { data: { artistUnion: { profile: { genres: { items: [{ name: "ambient" }] } } } } }
          : { errors: [{ message: "unsupported locale" }] }),
      },
    };
    const V = load({ spicetify, document: scene, localStorage: undefined, fetch: musicbrainzFetch() });
    const g = await V.fetchGenres("Some Artist", "Some Other Track", "", "spotify:artist:sp9");
    ok("locale retry: empty locale still works", g.join(",") === "Ambient", JSON.stringify(g));
  }

  if (fails.length) {
    console.error("FAIL:\n" + fails.join("\n"));
    process.exit(1);
  }
  console.log("PASS: genres — modern client, legacy fallbacks, no bar, cache, helpers");
  process.exit(0);
}

main().catch((e) => { console.error("FAIL: " + (e.stack || e)); process.exit(1); });
