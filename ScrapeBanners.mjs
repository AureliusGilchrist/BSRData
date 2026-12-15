#!/usr/bin/env node
/**
 * ScrapeBanners — keeps the banner schedule (who comes out when) up to date
 * without anyone typing dates in. Text only.
 *
 *   node ScrapeBanners.mjs            update Banners/<year>/*.json
 *   node ScrapeBanners.mjs --dry-run  only report what would change
 *
 * Then run `node GenerateBannerIndex.mjs` to rebuild Banners/Index.json. The
 * Scrape workflow runs both every 2 hours and commits the result.
 *
 * SOURCES
 *   - The Spanish Fandom wiki (the same one the scrapers already read): every
 *     character card has "Release Date" with the China and Global dates, and
 *     "Banner" with how the character is obtained (Limitedchara,
 *     Crossoverchara, Standardchara). China runs ahead, so a character the
 *     wiki lists with a Global date that hasn't come yet is an upcoming banner.
 *   - AniGacha's game page, whose "current banner" box shows the banner that
 *     is on now with its start and end dates. That is where end dates come
 *     from; the wiki has none.
 *
 * WHAT IT CHANGES. Only limited and collaboration characters get banners
 * (standard characters are on the permanent banner).
 *   - A limited character with no banner gets a new file,
 *     Banners/<year>/<slug>-rate-up.json, dated from the wiki's Global date.
 *     Its picture is filled by LinkMedia at build time (gacha-banner.*).
 *   - A banner with no start date gets the wiki's Global date.
 *   - The banner AniGacha shows as current gets its end date if it has none.
 * It never changes a date that is already there (a hand-entered date wins:
 * Bambietta's, for one, was delayed by a day), never deletes a banner, and
 * reports every disagreement so someone can look.
 *
 * MATCHING. A wiki page is matched to a character slug through the pins in
 * Translations/Sources.json (es.pages) and the scraper's slugToEspPage in
 * Scraper/Main.go. A character that isn't on the site yet gets a slug made
 * from its wiki title; the banner remembers the title in `wikiPage`, and once
 * the character arrives under its real slug the banner is pointed at it.
 */

import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const BANNER_DIR = join(ROOT, 'Banners');
const WIKI_API = 'https://bleach-soul-resonance-esp.fandom.com/es/api.php';
const ANIGACHA = 'https://anigacha.com/bleach-soul-resonance/';
const USER_AGENT = 'AdnyeusArchive-banners/1.0 (fan site; text only)';
const DRY = process.argv.includes('--dry-run');
/** Banner kinds on the wiki that mean a limited (rate-up) banner. */
const LIMITED = new Set(['limitedchara', 'crossoverchara']);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* -------------------------------------------------------------------------- */
/* Fetching                                                                    */
/* -------------------------------------------------------------------------- */

async function getText(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT } });
      if (res.ok) return await res.text();
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw lastErr;
}

async function wiki(params) {
  const q = new URLSearchParams({ ...params, format: 'json', formatversion: '2' });
  return JSON.parse(await getText(`${WIKI_API}?${q}`));
}

/* -------------------------------------------------------------------------- */
/* The wiki's character cards                                                  */
/* -------------------------------------------------------------------------- */

/** "16/12/2026" → "2026-12-16"; anything else (e.g. "-/-/2026") → null. */
function wikiDate(text) {
  const m = String(text || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const [, d, mo, y] = m;
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? iso : null;
}

/** A template parameter's raw value: from "|Key=" up to the next top-level "|Other=". */
function param(wikitext, key) {
  const start = wikitext.search(new RegExp(`\\|\\s*${key}\\s*=`));
  if (start < 0) return '';
  let i = wikitext.indexOf('=', start) + 1;
  let depth = 0;
  const from = i;
  for (; i < wikitext.length; i++) {
    const two = wikitext.slice(i, i + 2);
    if (two === '[[' || two === '{{') { depth++; i++; continue; }
    if (two === ']]' || two === '}}') {
      if (depth === 0) break;
      depth--; i++; continue;
    }
    if (wikitext[i] === '|' && depth === 0) break;
  }
  return wikitext.slice(from, i).trim();
}

/** Every character card on the wiki: { title, rarity, kind, china, global }. */
async function wikiCards() {
  const templates = (await wiki({ action: 'query', list: 'allpages', apnamespace: '10', apprefix: 'Tarjeta de personaje', aplimit: '50' }))
    .query.allpages.map((p) => p.title);
  if (!templates.length) throw new Error('The wiki has no character card templates any more');
  const titles = new Set();
  for (const t of templates) {
    const res = await wiki({ action: 'query', list: 'embeddedin', eititle: t, einamespace: '0', eilimit: '500' });
    for (const p of res.query.embeddedin) titles.add(p.title);
  }
  const cards = [];
  const all = [...titles].sort();
  for (let i = 0; i < all.length; i += 40) {
    const res = await wiki({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: all.slice(i, i + 40).join('|') });
    for (const page of res.query.pages) {
      const text = page.revisions?.[0]?.slots?.main?.content || '';
      const release = param(text, 'Release Date');
      if (!release) continue;
      cards.push({
        title: page.title,
        rarity: param(text, 'Rareza').toUpperCase(),
        kind: param(text, 'Banner').toLowerCase(),
        china: wikiDate(release.match(/chinaicon[^\]]*\]\]([^<]*)/)?.[1]),
        global: wikiDate(release.match(/globalicon[^\]]*\]\]([^<]*)/)?.[1]),
      });
    }
  }
  return cards;
}

/* -------------------------------------------------------------------------- */
/* AniGacha's current banner                                                   */
/* -------------------------------------------------------------------------- */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Nov 25 – Dec 16, 2026" / "Dec 16, 2026 – Jan 6, 2027" → { start, end } or null. */
export function parseRange(text) {
  const parts = String(text).replace(/&ndash;|&#8211;/g, '–').split(/\s+[–—-]\s+/);
  if (parts.length !== 2) return null;
  const one = (s) => {
    const m = s.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
    if (!m) return null;
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    return mo < 0 ? null : { mo: mo + 1, d: Number(m[2]), y: m[3] ? Number(m[3]) : null };
  };
  const a = one(parts[0]);
  const b = one(parts[1]);
  if (!a || !b || !b.y) return null;
  const ay = a.y ?? (a.mo > b.mo ? b.y - 1 : b.y);
  const iso = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { start: iso(ay, a.mo, a.d), end: iso(b.y, b.mo, b.d) };
}

/** The banner AniGacha shows as current: { title, start, end } or null. */
async function aniGachaCurrent() {
  const html = await getText(ANIGACHA);
  const box = html.match(/<section[^>]*class="current-banner"[\s\S]*?<\/section>/)?.[0];
  if (!box) return null;
  const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const title = strip(box.match(/banner-spotlight__title[^>]*>([\s\S]*?)<\/h2>/)?.[1] || '');
  const range = parseRange(strip(box.match(/banner-spotlight__range[^>]*>([\s\S]*?)<\/span>/)?.[1] || ''));
  return title && range ? { title, ...range } : null;
}

/* -------------------------------------------------------------------------- */
/* Our data                                                                    */
/* -------------------------------------------------------------------------- */

/** Wiki page title → our slug, from the two pin lists. */
function pins() {
  const map = new Map();
  try {
    const sources = JSON.parse(readFileSync(join(ROOT, 'Translations', 'Sources.json'), 'utf8'));
    for (const [slug, page] of Object.entries(sources?.es?.pages || {})) map.set(page, slug);
  } catch {
    /* no translations pins */
  }
  try {
    const go = readFileSync(join(ROOT, 'Scraper', 'Main.go'), 'utf8');
    const block = go.match(/var slugToEspPage = map\[string\]string\{([\s\S]*?)\n\}/)?.[1] || '';
    for (const m of block.matchAll(/"([a-z0-9-]+)"\s*:\s*"([^"]+)"/g)) if (!map.has(m[2])) map.set(m[2], m[1]);
  } catch {
    /* no scraper pins */
  }
  return map;
}

function roster() {
  const index = JSON.parse(readFileSync(join(ROOT, 'Characters', 'Index.json'), 'utf8'));
  const rows = Array.isArray(index) ? index : index.characters || [];
  return new Map(rows.map((r) => [r.slug, r.name]));
}

function bannerFiles() {
  const out = [];
  for (const e of readdirSync(BANNER_DIR, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^\d{4}$/.test(e.name)) continue;
    for (const f of readdirSync(join(BANNER_DIR, e.name))) {
      if (!f.endsWith('.json')) continue;
      const file = join(BANNER_DIR, e.name, f);
      const raw = readFileSync(file, 'utf8');
      out.push({ file, raw, doc: JSON.parse(raw) });
    }
  }
  return out;
}

const slugify = (s) =>
  String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The banner with its keys in the house order and the given fields set. */
function withFields(doc, fields) {
  const out = {};
  const order = ['slug', 'year', 'name', 'slugs', 'startDate', 'endDate', 'note', 'image', 'source', 'wikiPage'];
  const merged = { ...doc, ...fields };
  for (const k of order) if (merged[k] !== undefined) out[k] = merged[k];
  for (const k of Object.keys(merged)) if (!(k in out) && merged[k] !== undefined) out[k] = merged[k];
  return out;
}

const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

/* -------------------------------------------------------------------------- */

async function main() {
  const cards = await wikiCards();
  const limited = cards.filter((c) => LIMITED.has(c.kind) && c.global);
  console.log(`ScrapeBanners: ${cards.length} character cards on the wiki, ${limited.length} limited with a Global date`);

  const pinned = pins();
  const names = roster();
  const banners = bannerFiles();
  const notes = [];
  const writes = new Map(); // file → doc

  const update = (b, fields, why) => {
    b.doc = withFields(b.doc, fields);
    writes.set(b.file, b.doc);
    console.log(`  ${b.doc.slug}: ${why}`);
  };

  for (const card of limited) {
    const known = pinned.get(card.title);
    const slug = known && names.has(known) ? known : null;
    let banner =
      (slug && banners.find((b) => Array.isArray(b.doc.slugs) && b.doc.slugs.includes(slug))) ||
      banners.find((b) => b.doc.wikiPage === card.title);

    if (banner) {
      // A banner made before its character arrived: point it at the real slug.
      if (slug && banner.doc.wikiPage === card.title && !banner.doc.slugs?.includes(slug)) {
        update(banner, { slugs: [slug], name: `${names.get(slug)} SSR Rate-Up` }, `now features "${slug}", which has arrived`);
      }
      const start = banner.doc.startDate;
      if (!start || !DATE_RE.test(start)) {
        update(banner, { startDate: card.global }, `start date ${card.global} (wiki: Global release of ${card.title})`);
      } else if (start !== card.global) {
        notes.push(`${banner.doc.slug}: starts ${start}, but the wiki gives ${card.global} for ${card.title} (left as it is)`);
      }
      continue;
    }

    // No banner yet: make one.
    const charSlug = slug || slugify(card.title);
    const bannerSlug = `${charSlug}-rate-up`;
    if (!SLUG_RE.test(bannerSlug)) {
      notes.push(`${card.title}: can't make a banner slug from "${bannerSlug}"`);
      continue;
    }
    const year = card.global.slice(0, 4);
    const file = join(BANNER_DIR, year, `${bannerSlug}.json`);
    if (banners.some((b) => b.doc.slug === bannerSlug)) {
      notes.push(`${card.title}: a banner "${bannerSlug}" exists but features someone else`);
      continue;
    }
    const display = slug ? names.get(slug) : card.title;
    const doc = withFields({}, {
      slug: bannerSlug,
      year: Number(year),
      name: `${display} ${card.rarity === 'SSR' ? 'SSR ' : ''}Rate-Up`,
      slugs: [charSlug],
      startDate: card.global,
      // Where the date came from. Not `note`: the site shows a note to
      // readers, and this English line has no translation.
      source: `Added automatically: the Spanish wiki lists ${card.title}'s Global release on ${card.global}.`,
      wikiPage: card.title,
    });
    const entry = { file, raw: '', doc };
    banners.push(entry);
    writes.set(file, doc);
    console.log(`  ${bannerSlug}: NEW banner for ${card.title}, starting ${card.global}${slug ? '' : ' (character not on the site yet)'}`);
  }

  // End date of the banner on right now.
  let current = null;
  try {
    current = await aniGachaCurrent();
  } catch (err) {
    notes.push(`AniGacha's current banner couldn't be read (${err.message}); end dates not checked`);
  }
  if (current) {
    console.log(`ScrapeBanners: AniGacha's current banner is "${current.title}", ${current.start} → ${current.end}`);
    const match = banners
      .filter((b) => b.doc.startDate && Math.abs(dayDiff(b.doc.startDate, current.start)) <= 1)
      .sort((a, b) => Math.abs(dayDiff(a.doc.startDate, current.start)) - Math.abs(dayDiff(b.doc.startDate, current.start)));
    if (match.length === 1 || (match.length > 1 && dayDiff(match[0].doc.startDate, current.start) === 0 && dayDiff(match[1].doc.startDate, current.start) !== 0)) {
      const b = match[0];
      if (!b.doc.endDate) update(b, { endDate: current.end }, `end date ${current.end} (AniGacha's current banner)`);
      else if (b.doc.endDate !== current.end) notes.push(`${b.doc.slug}: ends ${b.doc.endDate}, but AniGacha shows ${current.end} (left as it is)`);
    } else if (!match.length) {
      notes.push(`AniGacha's current banner "${current.title}" (from ${current.start}) matches no banner here yet`);
    } else {
      notes.push(`AniGacha's current banner "${current.title}" could be any of: ${match.map((b) => b.doc.slug).join(', ')}`);
    }
  }

  for (const n of notes) console.log(`  note: ${n}`);
  if (!DRY) {
    for (const [file, doc] of writes) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    }
  }
  console.log(`ScrapeBanners done: ${writes.size} banner file(s) ${DRY ? 'would change (dry run)' : 'written'}.`);
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  try {
    await main();
  } catch (err) {
    console.error(`ScrapeBanners: ${err.message}`);
    process.exitCode = 1;
  }
}
