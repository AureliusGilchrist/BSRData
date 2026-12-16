#!/usr/bin/env node
/**
 * MatchSharedPictures — finds the picture for a core passive that has none of
 * its own, so new characters' passives show a picture without anyone adding
 * files by hand.
 *
 *   node MatchSharedPictures.mjs                 every character
 *   node MatchSharedPictures.mjs stark-resurreccion
 *   node MatchSharedPictures.mjs --dry-run       report, write nothing
 *
 * WHY. Passive 1 is the character's own art (passive-1.png, from the game's
 * files). Passives 2–4 use a few pictures the game shares between characters,
 * which the media site already holds under other characters' folders
 * (bambietta-basterbine/passive-2.png, …). A new character's art drop has only
 * passive 1, so the others showed a blank "P".
 *
 * HOW. For a passive with no file of its own on the media site, this reads the
 * character's page on the Spanish wiki (the page ScrapeTranslations.mjs uses,
 * from Translations/es/<slug>.json) and downloads the wiki's picture for that
 * passive at the size the page shows it. The site's shared passive pictures
 * were downloaded from the wiki the same way, so a shared picture comes back
 * byte for byte identical: its checksum is looked up in the media site's file
 * list, among passive pictures only. A match goes in Data/SharedPictures.json:
 *
 *   { "stark-resurreccion": { "passive-2": "/Images/bambietta-basterbine/passive-2.png" } }
 *
 * A picture with no identical file (a passive with art of its own) is left
 * blank. LinkMedia.mjs uses this file when a character has no file of its own
 * for a role, and only while the file it names is on the media site, so a
 * character's own file always wins; its entry here is then dropped. Nothing is
 * uploaded and no character file is changed. Scrape.yml runs this every 2
 * hours; a character whose pictures are all matched is not fetched again.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE_EXTS } from './Lib/GameArt.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAR_DIR = join(ROOT, 'Characters');
const ES_DIR = join(ROOT, 'Translations', 'es');
const TABLE = join(ROOT, 'Data', 'SharedPictures.json');
const MEDIA_URL = (process.env.MEDIA_URL?.trim() || 'https://adnyeus-media.adnyeus-archive.workers.dev').replace(/\/+$/, '');
const USER_AGENT = 'AdnyeusArchive-pictures/1.0 (fan site)';
const WIKI_IMG = /<img[^>]+(?:data-src|src)="(https:\/\/static\.wikia\.nocookie\.net\/[^"]+)"/gi;
const WIKI_FILE = /\/images\/[0-9a-f]\/[0-9a-f]{2}\/([^/?]+\.(?:png|jpg|jpeg|webp|gif))/i;
/** The Go scraper's reEspPasiva: the wiki's core passive pictures. */
const WIKI_PASSIVE = /^Pasiv?[ac]\w*\.(?:png|jpg|jpeg|webp)$/i;
/** A shared picture on the media site: a passive picture in a character's folder. */
const SITE_PASSIVE = /^Images\/[a-z0-9][^/]*\/passive-\d+\.[a-z]+$/;

const ARGS = process.argv.slice(2);
const dryRun = ARGS.includes('--dry-run');
const only = new Set(ARGS.filter((a) => !a.startsWith('--')));

async function get(url, as = 'buffer') {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return as === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 2) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * The wiki's core passive pictures in page order, as the page shows them.
 * Repeats are kept: two passives can share a picture. A page that shows its
 * passives twice gives twice the count and is skipped by the caller.
 */
function wikiPassives(html) {
  const out = [];
  for (const m of html.matchAll(WIKI_IMG)) {
    const url = m[1].replace(/&amp;/g, '&');
    const f = url.match(WIKI_FILE);
    if (f && WIKI_PASSIVE.test(f[1])) out.push({ file: f[1], url });
  }
  return out;
}

async function main() {
  const manifest = await get(`${MEDIA_URL}/media-manifest.json`, 'json');
  const files = manifest?.files;
  if (!files || !Object.keys(files).length) throw new Error('the media site sent no file list; nothing changed');
  const live = new Set(Object.keys(files).map((k) => `/${k}`));

  // Role files each folder has of its own: "gin" → Set {"passive-1", …}.
  const own = new Map();
  // Checksum → the passive pictures with it, first in name order first.
  const shared = new Map();
  for (const [key, info] of Object.entries(files)) {
    const parts = key.split('/');
    if (parts.length !== 3 || parts[0] !== 'Images') continue;
    const ext = extname(parts[2]).toLowerCase();
    if (!IMAGE_EXTS.includes(ext)) continue;
    if (!own.has(parts[1])) own.set(parts[1], new Set());
    own.get(parts[1]).add(parts[2].slice(0, -ext.length).toLowerCase());
    if (SITE_PASSIVE.test(key) && info?.md5) shared.set(info.md5, [...(shared.get(info.md5) || []), `/${key}`].sort());
  }

  const before = readJson(TABLE, {});
  const table = {};
  const notes = [];
  const slugs = readdirSync(CHAR_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('!'))
    .map((f) => f.slice(0, -5))
    .sort();

  for (const slug of slugs) {
    const doc = readJson(join(CHAR_DIR, `${slug}.json`), null);
    const count = Array.isArray(doc?.corePassives) ? doc.corePassives.length : 0;
    const have = own.get(slug) || new Set();
    const needed = [];
    for (let n = 2; n <= count; n++) if (!have.has(`passive-${n}`)) needed.push(`passive-${n}`);
    if (!needed.length) continue;

    // Keep earlier matches whose file is still on the site.
    const kept = {};
    for (const role of needed) {
      const p = before[slug]?.[role];
      if (p && live.has(p)) kept[role] = p;
    }
    const save = () => {
      if (Object.keys(kept).length) table[slug] = kept;
    };
    const missing = needed.filter((r) => !kept[r]);
    if (!missing.length || (only.size && !only.has(slug))) {
      save();
      continue;
    }

    const es = readJson(join(ES_DIR, `${slug}.json`), null);
    const m = es?.source?.url?.match(/^(https:\/\/[^/]+\/[a-z]{2})\/wiki\//);
    if (!m || !es.source.title) {
      notes.push(`${slug}: no Spanish wiki page known yet (Translations/es/${slug}.json): ${missing.join(', ')} left blank`);
      save();
      continue;
    }
    try {
      const params = new URLSearchParams({ action: 'parse', page: es.source.title, format: 'json', formatversion: '2', prop: 'text', redirects: '1' });
      const html = (await get(`${m[1]}/api.php?${params}`, 'json'))?.parse?.text || '';
      let pics = wikiPassives(html);
      // A page can show the same passives more than once (tabs for two
      // versions of the kit): fine when every copy is the same pictures.
      const sameBlocks =
        pics.length > count &&
        pics.length % count === 0 &&
        pics.every((p, i) => p.file === pics[i % count].file);
      if (sameBlocks) pics = pics.slice(0, count);
      if (pics.length !== count) {
        notes.push(`${slug}: the wiki shows ${pics.length} passive picture(s) for ${count} passive(s), so they can't be lined up: ${missing.join(', ')} left blank`);
        save();
        continue;
      }
      for (const role of missing) {
        const pic = pics[Number(role.split('-')[1]) - 1];
        const md5 = createHash('md5').update(await get(pic.url)).digest('hex');
        const hit = shared.get(md5)?.[0];
        if (hit) {
          kept[role] = hit;
          console.log(`  ${slug}: ${role} = ${hit} (the wiki's ${pic.file})`);
        } else {
          notes.push(`${slug}: ${role}: the wiki's ${pic.file} isn't a picture the media site has: left blank`);
        }
      }
    } catch (err) {
      notes.push(`${slug}: ${err.message} (tried again next run)`);
    }
    save();
  }

  const sorted = Object.fromEntries(Object.keys(table).sort().map((s) => [s, Object.fromEntries(Object.entries(table[s]).sort())]));
  const text = `${JSON.stringify(sorted, null, 2)}\n`;
  const changed = existsSync(TABLE) ? readFileSync(TABLE, 'utf8') !== text : Object.keys(sorted).length > 0;
  for (const n of notes) console.log(`  note: ${n}`);
  if (changed && !dryRun) writeFileSync(TABLE, text);
  console.log(`MatchSharedPictures: ${Object.keys(sorted).length} character(s) use shared pictures; ${changed ? (dryRun ? 'would update' : 'updated') : 'no change to'} Data/SharedPictures.json`);
}

main().catch((err) => {
  console.error(`MatchSharedPictures failed: ${err.message}`);
  process.exit(1);
});
