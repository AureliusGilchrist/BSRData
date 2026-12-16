#!/usr/bin/env node
/**
 * LinkMedia — keep every character's image paths in step with the artwork on
 * the media site, so nothing has to scrape images from the web.
 *
 *   node LinkMedia.mjs                 read the live site's file list, update Characters/ and Banners/
 *   node LinkMedia.mjs --dry-run       only report what would change
 *   node LinkMedia.mjs --local         use the local Artwork/ folder instead of the live list
 *   node LinkMedia.mjs --files <list>  use a saved file list: one path per line
 *                                      ("Images/aizen/art.png", optionally
 *                                      followed by its md5), or a copy of
 *                                      media-manifest.json
 *   node LinkMedia.mjs --data <folder> update the Characters/ and Banners/ in that
 *                                      folder instead of the ones next to this file
 *
 * WHO RUNS IT. The links are NOT committed to this repo (the owner's choice,
 * 2026-12-15). The site repo's Deploy workflow runs this on its own copy of
 * the data for every build: the beta site with the media site's file list as
 * it is at that moment, the main site with the list saved when it was last
 * promoted (Web/STABLE_MEDIA_FILES in the site repo). So new artwork shows on
 * beta within minutes and reaches the main site only when someone promotes.
 *
 * WHAT IT FILLS. A character's files live in Artwork/<slug>/ (served at
 * /Images/<slug>/) and are named by role, the same names the roster already
 * uses. Any image extension works (.png, .webp, …).
 *
 *   art.png                      → art
 *   portrait.png, title-plate.png, core-hero.png, …
 *                                → assets.portrait, assets.titlePlate, … (every
 *                                  CharacterAssets field in the site's Types.ts)
 *   skin-2.png, skin-3.png, …    → assets.skins (appended; skin-1 is the default
 *                                  outfit, which no character lists)
 *   weapon-stamp.png, core-stamp.png → stamps.weaponArt, stamps.coreArt
 *   boundary-1.png … boundary-6.png  → boundaries[level 1…6].icon
 *   passive-1.png, passive-2.png, …  → corePassives[0, 1, …].icon
 *   skill-basic.png, skill-technique.png, skill-ultimate.png, skill-counter.png,
 *   skill-dodge.png, skill-entry.png, skill-bfs.png
 *                                → the icon of the skill of that kind; a second
 *                                  skill of the same kind uses skill-<kind>-2.png
 *
 * GAME NAMES. Art can also arrive under the game's own file names
 * (ui_pic_hero_xyhd_1450_h.png, ui_mingzuo_suipian1_1450.png, …; the list
 * and the role each stands for are in Lib/GameArt.mjs). Both kinds of name
 * work: a game-named file fills its role's field when the folder has no file
 * under the role name. Publishing also adds a role-named copy of each one
 * (NameArtwork.mjs), so normally the role name is what gets linked.
 *
 * SHARED PICTURES. Passives 2–4 mostly use pictures the game shares between
 * characters. When a folder has no file of its own for a role,
 * Data/SharedPictures.json can name another character's identical file
 * ("stark-resurreccion": { "passive-2": "/Images/bambietta-basterbine/passive-2.png" }),
 * which is used while the media site has it. MatchSharedPictures.mjs keeps
 * that file up to date from the Spanish wiki (Scrape.yml, every 2 hours).
 *
 * It only ever fills a path that is blank or points at a file the media site
 * doesn't have. A path that points at a real file is never changed, so
 * hand-picked icons (an Entry Skill showing skill-ultimate-3.png, say) stay.
 * Skill, boundary and passive ENTRIES come from the text scraper; this adds
 * their icons, it doesn't invent entries.
 *
 * NEW FOLDERS. A folder with no character file gets a starter
 * Characters/<slug>.json once it has its art.* file, or the game's
 * ui_pic_hero_xyhd_<number>_h.* (until then it's reported as waiting). Its name comes from Data/Leaks.json when a leak
 * matches the slug, else from the slug itself; edit it freely. A folder whose
 * name is one letter off an existing character's slug (starrk vs stark) is
 * reported instead of becoming a second copy of that character.
 *
 * BANNERS. A banner file in Banners/<year>/ whose `image` is blank, or points
 * at a file the media site doesn't have, gets its first featured character's
 * gacha-banner.* (Images/<slug>/gacha-banner.png). A full https:// address is
 * left alone.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE_EXTS, roleCopies } from './Lib/GameArt.mjs';

/** The BSRData folder (this script lives in its Tools/). */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ARGS = process.argv.slice(2);
/** The value after a `--name value` option, or undefined. */
function option(name) {
  const i = ARGS.indexOf(name);
  if (i < 0) return undefined;
  const value = ARGS[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
  return value;
}
/** The folder holding Characters/ and Banners/: this one, or --data <folder>. */
const DATA_ROOT = resolve(option('--data') || ROOT);
const CHAR_DIR = join(DATA_ROOT, 'Characters');
const BANNER_DIR = join(DATA_ROOT, 'Banners');
const LOCAL_DIR = 'Artwork';
const SITE_DIR = 'Images';
const DEFAULT_MEDIA_URL = 'https://adnyeus-media.adnyeus-archive.workers.dev';
const MANIFEST = 'media-manifest.json';
const USER_AGENT = 'AdnyeusArchive-LinkMedia/1.0';

const DODGE_PLACEHOLDER = '/Images/_shared/skill-dodge.svg';
/** Folders that hold shared art rather than one character's. */
const NOT_CHARACTERS = new Set(['bonds', 'sets']);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** CharacterAssets in Web/Source/Lib/Types.ts (skins handled separately). */
const ASSET_KEYS = [
  'portrait', 'nameplate', 'titlePlate', 'coreHero', 'boundarySplash', 'victorySplash',
  'gachaBanner', 'weaponGachaBanner', 'weaponBanner', 'coreBanner', 'foilCard',
  'showcaseArt', 'bossBanner', 'bloodwarBanner', 'combatBust', 'awakening', 'avatar',
];
const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Skill kind label → the word used in its icon's file name. */
function kindKey(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (k === 'basic attack' || k === 'basic') return 'basic';
  if (k === 'technique' || k === 'skill') return 'technique';
  if (k === 'counter' || k === 'counterattack') return 'counter';
  if (k === 'entry skill' || k === 'entry') return 'entry';
  if (k === 'battlefield skill' || k === 'bfs') return 'bfs';
  return k.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* -------------------------------------------------------------------------- */
/* The file list                                                               */
/* -------------------------------------------------------------------------- */

async function liveKeys(mediaUrl) {
  let res;
  try {
    res = await fetch(`${mediaUrl}/${MANIFEST}`, { headers: { 'user-agent': USER_AGENT }, cache: 'no-store' });
  } catch (err) {
    throw new Error(`Couldn't reach ${mediaUrl}: ${err.cause?.code || err.message}`);
  }
  if (!res.ok) throw new Error(`Couldn't read ${mediaUrl}/${MANIFEST}: HTTP ${res.status}`);
  const doc = await res.json();
  if (!doc || typeof doc.files !== 'object') throw new Error(`${MANIFEST} on ${mediaUrl} is malformed`);
  return Object.keys(doc.files);
}

/** A saved file list: one "Images/…" path per line, or a media-manifest.json copy. */
function savedKeys(file) {
  const text = readFileSync(file, 'utf8');
  let keys;
  if (text.trimStart().startsWith('{')) {
    const doc = JSON.parse(text);
    if (!doc || typeof doc.files !== 'object') throw new Error(`${file} is malformed`);
    keys = Object.keys(doc.files);
  } else {
    // One file per line: "Images/<path>", optionally followed by its md5
    // (the form the site's Deploy and Promote workflows save).
    keys = text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
  }
  // An empty list would look like every file had vanished.
  if (!keys.length) throw new Error(`${file} lists no files`);
  return keys;
}

function localKeys() {
  const keys = [];
  const base = join(ROOT, LOCAL_DIR);
  if (!existsSync(base)) throw new Error(`No ${LOCAL_DIR}/ folder here (run: node SyncMedia.mjs pull)`);
  (function walk(dir, rel) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`);
      else if (e.isFile()) keys.push(`${rel}/${e.name}`);
    }
  })(base, SITE_DIR);
  return keys;
}

/**
 * Index the file list: every "/Images/…" path, and for each top folder a map
 * of role (file name without extension) → its file names. A role with no file
 * of its own name gets the game-named file that stands for it
 * (ui_pic_hero_xyhd_1450_h.png for art, …: Lib/GameArt.mjs).
 */
function indexFiles(keys) {
  const paths = new Set();
  const folders = new Map();
  const names = new Map();
  for (const key of keys) {
    const parts = key.split('/');
    if (parts[0] !== SITE_DIR || parts.length < 3) continue;
    paths.add(`/${key}`);
    if (parts.length !== 3) continue; // only a folder's own files have roles
    const [, folder, name] = parts;
    const ext = extname(name).toLowerCase();
    if (!IMAGE_EXTS.includes(ext)) continue;
    const stem = name.slice(0, -ext.length).toLowerCase();
    if (!folders.has(folder)) folders.set(folder, new Map());
    const stems = folders.get(folder);
    if (!stems.has(stem)) stems.set(stem, []);
    stems.get(stem).push(name);
    if (!names.has(folder)) names.set(folder, []);
    names.get(folder).push(name);
  }
  for (const [folder, list] of names) {
    const stems = folders.get(folder);
    for (const { from, role } of roleCopies(list).copies) if (!stems.has(role)) stems.set(role, [from]);
  }
  return { paths, folders };
}

/* -------------------------------------------------------------------------- */
/* Characters                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * slug → file path. Reads the flat layout (Characters/<slug>.json) and the old
 * one (Characters/<year>/<slug>.json): the site's build runs this script on the
 * stable site's pinned data, which can be older than this script.
 */
function characterFiles() {
  const out = new Map();
  for (const e of readdirSync(CHAR_DIR, { withFileTypes: true })) {
    if (e.isFile()) {
      const slug = e.name.slice(0, -5);
      if (e.name.endsWith('.json') && SLUG_RE.test(slug)) out.set(slug, join(CHAR_DIR, e.name));
    } else if (e.isDirectory() && (/^\d{4}$/.test(e.name) || e.name === 'unknown')) {
      for (const f of readdirSync(join(CHAR_DIR, e.name))) {
        if (f.endsWith('.json') && f !== 'Index.json') out.set(f.slice(0, -5), join(CHAR_DIR, e.name, f));
      }
    }
  }
  return out;
}

/** True if the file writes &, < and > as Go's encoder does (a backslash-u0026 escape). */
const goEscapes = (raw) => /\\u00(26|3c|3e)/i.test(raw);

function encodeString(value, raw) {
  const s = JSON.stringify(value);
  return goEscapes(raw) ? s.replace(/[&<>]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`) : s;
}

/** A whole document in the house style: two-space indent, trailing newline. */
function serialize(doc, raw) {
  let out = `${JSON.stringify(doc, null, 2)}\n`;
  if (goEscapes(raw)) out = out.replace(/[&<>]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);
  if (raw.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
  return out;
}

/** Where each value sits in a JSON text: path ("a\0" + "0\0" + "b") → [start, end). */
function valueSpans(text) {
  const spans = new Map();
  let i = 0;
  const skip = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (path) => {
    skip();
    const start = i;
    if (text[i] === '{') {
      i++;
      skip();
      while (text[i] !== '}') {
        skip();
        const key = string();
        skip();
        i++; // :
        value([...path, key]);
        skip();
        if (text[i] === ',') i++;
        skip();
      }
      i++;
    } else if (text[i] === '[') {
      i++;
      skip();
      for (let n = 0; text[i] !== ']'; n++) {
        value([...path, n]);
        skip();
        if (text[i] === ',') i++;
        skip();
      }
      i++;
    } else if (text[i] === '"') {
      string();
    } else {
      while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
    }
    spans.set(path.join('\0'), [start, i]);
  };
  value([]);
  return spans;
}

/**
 * The file with `edits` applied. When every edit replaces a string that's
 * already there, only those strings change, so a hand-formatted file keeps
 * its layout. An edit that adds a key or list item rewrites the whole file in
 * the house style instead.
 */
function applyEdits(raw, doc, edits) {
  if (edits.every((e) => e.inPlace)) {
    const spans = valueSpans(raw);
    const located = edits.map((e) => ({ span: spans.get(e.path.join('\0')), text: encodeString(e.value, raw) }));
    if (located.every((l) => l.span)) {
      let out = raw;
      for (const { span, text } of located.sort((a, b) => b.span[0] - a.span[0])) {
        out = out.slice(0, span[0]) + text + out.slice(span[1]);
      }
      return out;
    }
  }
  return serialize(doc, raw);
}

/**
 * Fills one character document (mutating it) and returns its edits:
 * { path, value, inPlace, note }. inPlace means the value replaced a string
 * that was already in the file.
 */
function linkCharacter(doc, slug, files, problems) {
  const stems = files.folders.get(slug) || new Map();
  const edits = [];
  const isLive = (p) => !p.startsWith('/Images/') || files.paths.has(p);
  const label = (path) => path.map((p, n) => (typeof p === 'number' ? `[${p}]` : n ? `.${p}` : p)).join('');

  /** The /Images/ path for a role, keeping `current`'s extension when it has one. */
  function pick(stem, current) {
    const names = stems.get(stem);
    if (!names) {
      // No file of its own: another character's identical picture, if any.
      const borrowed = files.shared?.[slug]?.[stem];
      return typeof borrowed === 'string' && files.paths.has(borrowed) ? borrowed : null;
    }
    const ext = typeof current === 'string' ? extname(current).toLowerCase() : '';
    const rank = (n) => IMAGE_EXTS.indexOf(extname(n).toLowerCase());
    const name = names.find((n) => extname(n).toLowerCase() === ext) || [...names].sort((a, b) => rank(a) - rank(b))[0];
    return `/${SITE_DIR}/${slug}/${name}`;
  }

  function set(obj, key, path, value) {
    const cur = obj[key];
    edits.push({ path, value, inPlace: typeof cur === 'string', note: `${label(path)}: ${cur || '(blank)'} → ${value}` });
    obj[key] = value;
  }

  /** Set obj[key] from the first role that has a file, unless it's already fine. */
  function fill(obj, key, path, roles, { replaceIf } = {}) {
    const cur = obj[key];
    const curOk = typeof cur === 'string' && cur !== '' && isLive(cur);
    if (curOk && !(replaceIf && replaceIf(cur))) return false;
    for (const role of roles) {
      const found = pick(role, cur);
      if (found && found !== cur) {
        set(obj, key, path, found);
        return true;
      }
    }
    if (typeof cur === 'string' && cur !== '' && !curOk) {
      problems.push(`${slug}: ${label(path)} points at ${cur}, which isn't on the media site`);
    }
    return false;
  }

  /** An object field, created on the document only once something goes in it. */
  const lazy = (key) => {
    const existing = doc[key] && typeof doc[key] === 'object' && !Array.isArray(doc[key]) ? doc[key] : null;
    const obj = existing || {};
    return { obj, attach: () => existing || (doc[key] = obj) };
  };

  fill(doc, 'art', ['art'], ['art']);

  {
    const { obj: assets, attach } = lazy('assets');
    for (const key of ASSET_KEYS) if (fill(assets, key, ['assets', key], [kebab(key)])) attach();

    // Skins: skin-1 is the default outfit and isn't listed (every character
    // that has skins lists them from skin-2). Repair broken entries, then
    // append any skin-2, skin-3, … not listed yet.
    const prefix = `/${SITE_DIR}/${slug}/`;
    const ownStem = (p) => {
      const name = p.slice(prefix.length);
      if (!p.startsWith(prefix) || name.includes('/')) return null;
      return name.slice(0, name.length - extname(name).length).toLowerCase();
    };
    const skins = Array.isArray(assets.skins) ? assets.skins : null;
    const listed = new Set();
    (skins || []).forEach((p, i) => {
      if (typeof p !== 'string') return;
      const own = ownStem(p);
      if (own) listed.add(own);
      if (!isLive(p)) fill(skins, i, ['assets', 'skins', i], own ? [own] : []);
    });
    const extra = [...stems.keys()]
      .filter((s) => /^skin-\d+$/.test(s) && Number(s.slice(5)) >= 2 && !listed.has(s))
      .sort((a, b) => a.slice(5) - b.slice(5))
      .map((s) => pick(s));
    if (extra.length) {
      const list = skins || [];
      for (const p of extra) {
        edits.push({ path: ['assets', 'skins', list.length], value: p, inPlace: false, note: `assets.skins: + ${p}` });
        list.push(p);
      }
      if (!skins) assets.skins = list;
      attach();
    }
  }

  {
    const { obj: stamps, attach } = lazy('stamps');
    const a = fill(stamps, 'weaponArt', ['stamps', 'weaponArt'], ['weapon-stamp']);
    const b = fill(stamps, 'coreArt', ['stamps', 'coreArt'], ['core-stamp']);
    if (a || b) attach();
  }

  (Array.isArray(doc.boundaries) ? doc.boundaries : []).forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const level = Number.isInteger(b.level) ? b.level : i + 1;
    fill(b, 'icon', ['boundaries', i, 'icon'], [`boundary-${level}`]);
  });

  (Array.isArray(doc.corePassives) ? doc.corePassives : []).forEach((p, i) => {
    if (!p || typeof p !== 'object') return;
    fill(p, 'icon', ['corePassives', i, 'icon'], [`passive-${i + 1}`]);
  });

  const seen = new Map();
  (Array.isArray(doc.skills) ? doc.skills : []).forEach((s, i) => {
    if (!s || typeof s !== 'object') return;
    const key = kindKey(s.kind);
    const nth = (seen.get(key) || 0) + 1;
    seen.set(key, nth);
    const roles = [nth === 1 ? `skill-${key}` : `skill-${key}-${nth}`, `skill-${i + 1}`];
    const path = ['skills', i, 'icon'];
    if (key === 'dodge') {
      // A character's own dodge icon replaces the shared placeholder; with
      // none, a blank dodge gets the placeholder (as the scraper does).
      fill(s, 'icon', path, roles, { replaceIf: (cur) => cur === DODGE_PLACEHOLDER });
      if (!s.icon && files.paths.has(DODGE_PLACEHOLDER)) set(s, 'icon', path, DODGE_PLACEHOLDER);
    } else {
      fill(s, 'icon', path, roles);
    }
  });

  return edits;
}

/* -------------------------------------------------------------------------- */
/* Banners                                                                     */
/* -------------------------------------------------------------------------- */

function bannerFiles() {
  const out = [];
  if (!existsSync(BANNER_DIR)) return out;
  for (const e of readdirSync(BANNER_DIR, { withFileTypes: true })) {
    if (e.isFile()) {
      const slug = e.name.slice(0, -5);
      if (e.name.endsWith('.json') && SLUG_RE.test(slug)) out.push(join(BANNER_DIR, e.name));
    } else if (e.isDirectory() && /^\d{4}$/.test(e.name)) {
      for (const f of readdirSync(join(BANNER_DIR, e.name))) {
        if (f.endsWith('.json')) out.push(join(BANNER_DIR, e.name, f));
      }
    }
  }
  return out.sort();
}

/**
 * A banner's `image`, when it's blank or broken: its first featured
 * character's gacha-banner.*. Returns the edits (none or one), like
 * linkCharacter.
 */
function linkBanner(doc, files, problems) {
  const cur = doc.image;
  if (typeof cur === 'string' && /^https?:\/\//i.test(cur)) return [];
  const curOk = typeof cur === 'string' && cur !== '' && (!cur.startsWith('/Images/') || files.paths.has(cur));
  if (curOk) return [];
  const slug = (Array.isArray(doc.slugs) ? doc.slugs : []).find((s) => typeof s === 'string' && SLUG_RE.test(s));
  const names = slug ? files.folders.get(slug)?.get('gacha-banner') : null;
  if (!names) {
    if (typeof cur === 'string' && cur !== '') {
      problems.push(`banner ${doc.slug}: image points at ${cur}, which isn't on the media site`);
    }
    return [];
  }
  const rank = (n) => IMAGE_EXTS.indexOf(extname(n).toLowerCase());
  const value = `/${SITE_DIR}/${slug}/${[...names].sort((a, b) => rank(a) - rank(b))[0]}`;
  doc.image = value;
  return [{ path: ['image'], value, inPlace: typeof cur === 'string', note: `image: ${cur || '(blank)'} → ${value}` }];
}

/* -------------------------------------------------------------------------- */
/* New folders                                                                 */
/* -------------------------------------------------------------------------- */

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

const slugify = (name) =>
  String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function starterName(slug) {
  try {
    const flat = join(DATA_ROOT, 'Data', 'Leaks.json');
    const leaks = JSON.parse(readFileSync(existsSync(flat) ? flat : join(BANNER_DIR, 'Leaks.json'), 'utf8'));
    for (const leak of Array.isArray(leaks) ? leaks : []) {
      if (leak?.name && slugify(leak.name) === slug) return String(leak.name).trim();
    }
  } catch {
    /* no leaks file — fall back to the slug */
  }
  return slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/* -------------------------------------------------------------------------- */

/**
 * Data/SharedPictures.json: slug → role → another character's identical file.
 * Missing or unreadable (older pinned data) means none.
 */
function sharedPictures() {
  const file = join(DATA_ROOT, 'Data', 'SharedPictures.json');
  if (!existsSync(file)) return {};
  try {
    const table = JSON.parse(readFileSync(file, 'utf8'));
    return table && typeof table === 'object' && !Array.isArray(table) ? table : {};
  } catch (err) {
    console.log(`  note: Data/SharedPictures.json isn't valid JSON (${err.message}); no shared pictures used`);
    return {};
  }
}

async function main() {
  const dryRun = ARGS.includes('--dry-run');
  const useLocal = ARGS.includes('--local');
  const savedList = option('--files');
  const mediaUrl = (process.env.MEDIA_URL?.trim() || DEFAULT_MEDIA_URL).replace(/\/+$/, '');
  if (!existsSync(CHAR_DIR)) throw new Error(`No Characters/ folder in ${DATA_ROOT}`);

  // If the file list can't be read, change nothing: an empty list would look
  // like every file had vanished.
  const keys = savedList ? savedKeys(savedList) : useLocal ? localKeys() : await liveKeys(mediaUrl);
  const files = indexFiles(keys);
  files.shared = sharedPictures();
  const from =savedList ? savedList : useLocal ? `${LOCAL_DIR}/` : mediaUrl;
  console.log(`LinkMedia ← ${from}: ${keys.length} files in ${files.folders.size} folders`);
  if (DATA_ROOT !== ROOT) console.log(`  data: ${DATA_ROOT}`);

  const chars = characterFiles();
  const problems = [];
  const notes = [];
  let edited = 0;

  for (const [slug, file] of [...chars].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const raw = readFileSync(file, 'utf8');
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      problems.push(`${slug}: ${file} isn't valid JSON (${err.message}) — skipped`);
      continue;
    }
    const edits = linkCharacter(doc, slug, files, problems);
    if (!edits.length) continue;
    edited++;
    console.log(`  ${slug}:`);
    for (const e of edits) console.log(`    ${e.note}`);
    if (!dryRun) writeFileSync(file, applyEdits(raw, doc, edits));
  }

  let created = 0;
  for (const [folder, stems] of [...files.folders].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (chars.has(folder) || folder.startsWith('_') || NOT_CHARACTERS.has(folder)) continue;
    if (!SLUG_RE.test(folder)) {
      notes.push(`${SITE_DIR}/${folder}/ isn't a valid slug (lowercase letters, digits and dashes) — not a character`);
      continue;
    }
    const lookalike = [...chars.keys()].find((s) => editDistance(s, folder) <= 1);
    if (lookalike) {
      notes.push(
        `${SITE_DIR}/${folder}/ has no character file, but looks like the existing character "${lookalike}" — not creating a second one. Move its files into ${LOCAL_DIR}/${lookalike}/, or rename one of them.`,
      );
      continue;
    }
    if (!stems.has('art')) {
      notes.push(
        `${SITE_DIR}/${folder}/ is new — waiting for its art.* (or the game's ui_pic_hero_xyhd_<number>_h.*) file before adding the character`,
      );
      continue;
    }
    const doc = {
      slug: folder,
      name: starterName(folder),
      art: '',
      skills: [],
      boundaries: [],
      corePassives: [],
      builds: [],
      bondPriority: [],
      stamps: { weapon: { ascend1: [], ascend5: [] }, core: { ascend1: [], ascend5: [] } },
    };
    const edits = linkCharacter(doc, folder, files, problems);
    const flatLayout = existsSync(join(CHAR_DIR, '!index.json'));
    const file = flatLayout ? join(CHAR_DIR, `${folder}.json`) : join(CHAR_DIR, 'unknown', `${folder}.json`);
    created++;
    console.log(`  ${folder}: NEW character "${doc.name}" → Characters/${flatLayout ? '' : 'unknown/'}${folder}.json (${edits.length} image paths)`);
    if (!dryRun) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    }
  }

  let bannersEdited = 0;
  for (const file of bannerFiles()) {
    const raw = readFileSync(file, 'utf8');
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      problems.push(`${file} isn't valid JSON (${err.message}) — skipped`);
      continue;
    }
    if (!doc || typeof doc !== 'object') continue;
    const edits = linkBanner(doc, files, problems);
    if (!edits.length) continue;
    bannersEdited++;
    console.log(`  banner ${doc.slug}: ${edits[0].note}`);
    if (!dryRun) writeFileSync(file, applyEdits(raw, doc, edits));
  }

  for (const n of notes) console.log(`  note: ${n}`);
  if (problems.length) {
    console.log(`  ${problems.length} path(s) point at files the media site doesn't have (left as they are):`);
    for (const p of problems.slice(0, 20)) console.log(`    ${p}`);
    if (problems.length > 20) console.log(`    …and ${problems.length - 20} more`);
  }
  const changed = edited + created + bannersEdited > 0;
  console.log(
    `LinkMedia done: ${edited} character(s) updated, ${created} added, ${bannersEdited} banner(s) updated${dryRun ? ' (dry run — nothing written)' : ''}.`,
  );
  if (process.env.GITHUB_OUTPUT && !dryRun) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
