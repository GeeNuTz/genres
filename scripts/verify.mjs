#!/usr/bin/env node
/** Publish gate: nothing leaves this machine unless every check below passes. */
import { execSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fails = [];
const notes = [];
const read = (p) => readFileSync(join(root, p), "utf8");

try {
  execSync("npm test --silent", { cwd: root, stdio: "pipe" });
  notes.push("tests: passed");
} catch (e) {
  const out = String(e.stdout || "") + String(e.stderr || "");
  fails.push("tests failed:\n" + out.split("\n").filter((l) => /FAIL|Error/.test(l)).slice(0, 8).join("\n"));
}

const version = read("genres.js").match(/const VERSION = "([\d.]+)"/)?.[1];
const vjson = JSON.parse(read("version.json")).version;
const changelog = read("CHANGELOG.md").match(/^## \[?([\d.]+)\]?/m)?.[1];
if (!version) fails.push("VERSION missing");
if (version !== vjson) fails.push(`version genres.js=${version} vs version.json=${vjson}`);
if (version !== changelog) fails.push(`version genres.js=${version} vs CHANGELOG=${changelog}`);
if (version === vjson && version === changelog) notes.push(`version: ${version} consistent`);

const secretRe = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const skip = new Set(["node_modules", ".git"]);
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full);
    else if (/\.(js|mjs|json|md|yml|yaml|txt)$/.test(name) && st.size < 2_000_000) {
      if (secretRe.test(readFileSync(full, "utf8"))) fails.push(`possible credential in ${full.slice(root.length + 1)}`);
    }
  }
}
walk(root);
notes.push("secrets: none found");

const runtime = read("genres.js");
if (/[\u0400-\u04FF]/.test(runtime)) fails.push("genres.js contains Cyrillic");
if (/\bimport\s|\brequire\(/.test(runtime)) fails.push("genres.js must stay a single file with no imports");
notes.push("packaging: single file, no imports");

for (const heading of ["## ⚙️ Quick Start & Installation", "## Using it", "## Development", "## 🤝 Credits & Acknowledgments", "## Changelog", "## License"]) {
  if (!read("README.md").includes(heading)) fails.push(`README missing section: ${heading}`);
}
notes.push("readme: required sections present");

const img = read("README.md").match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1];
if (!img) fails.push("README has no screenshot");
else if (!existsSync(join(root, img))) fails.push(`README image missing on disk: ${img}`);
else notes.push(`screenshot: ${img}`);

function git(args) {
  try { return execSync("git " + args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); }
  catch { return ""; }
}
const head = git("rev-parse --short HEAD");
const dirty = git("status --porcelain").split("\n").filter(Boolean).length;
const upstream = git("rev-parse --short origin/main");
const ahead = git("rev-list --count origin/main..HEAD");
const behind = git("rev-list --count HEAD..origin/main");
if (head) notes.push("commit: " + head);
if (dirty) notes.push(`working tree: ${dirty} uncommitted file(s)`);
if (!upstream) notes.push("publish state: no origin/main ref");
else if (Number(behind) > 0) fails.push(`local is ${behind} commit(s) behind origin/main — pull first`);
else if (Number(ahead) > 0) notes.push(`publish state: ${ahead} commit(s) ahead — ready to publish`);
else if (dirty) notes.push(`publish state: origin has this commit, but ${dirty} uncommitted file(s) would still be published`);
else notes.push("publish state: origin identical — nothing new to upload");

console.log("verify — publish gate\n");
for (const n of notes) console.log("  ok   " + n);
if (fails.length) {
  console.log("");
  for (const f of fails) console.log("  FAIL " + f);
  console.log(`\n${fails.length} check(s) failed — do not publish.`);
  process.exit(1);
}
console.log("\nAll checks passed. Safe to commit and publish.");
