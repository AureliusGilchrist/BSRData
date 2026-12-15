#!/usr/bin/env node
/**
 * MachineTranslations.mjs: character text that is a machine translation of the
 * English data (see Translations/README.md). Japanese, Chinese and Portuguese
 * have no openly usable source. Spanish has a wiki, whose text stays as it is;
 * its machine translation sits beside it in the file's `machine` group and fills
 * what the wiki lacks.
 *
 *   node MachineTranslations.mjs status [dir]   list entries that are missing or
 *                                               stale; with a dir, also write
 *                                               <dir>/<slug>.en.tsv to translate
 *   node MachineTranslations.mjs apply <file.tsv|dir> ...
 *                                               merge translated rows into
 *                                               Translations/<lang>
 *
 * An entry is one skill, boundary or core passive. Each translated entry keeps
 * `en`, the fingerprint of the English name + description it came from. When
 * the English changes the fingerprint stops matching: `status` lists it again
 * and the site shows the English until it is retranslated.
 *
 * TSV rows, one per field, newlines written as \n:
 *
 *   <slug>.en.tsv   key <TAB> English
 *   <slug>.tsv      key <TAB> Japanese <TAB> Chinese <TAB> Portuguese <TAB> Spanish
 *
 * Leave a column empty to leave that language alone.
 *
 * Keys: s.<skill kind>.n / .d, b.<boundary level>.n / .d, p.<passive index>.n / .d
 * (n = name, d = description). A file's slug is its name up to the first dot.
 *
 * `apply` refuses an entry whose numbers or ~~headings~~ don't match the
 * English one, so a translation can't change a value the calculators use.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'Translations');
/** In the order of the TSV columns. */
const LANGS = ['ja', 'zh', 'pt', 'es'];
/** Languages whose own text comes from a wiki (ScrapeTranslations.mjs). */
const WIKI = new Set(['es']);
const SOURCE = {
  ja: { name: '英語データの機械翻訳', machine: true },
  zh: { name: '英文数据的机器翻译', machine: true },
  pt: { name: 'Tradução automática dos dados em inglês', machine: true },
};

/** Same as the site's Web/Source/Lib/TextHash.ts. */
function textHash(name, description) {
  const s = `${name ?? ''}\u0000${description ?? ''}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const readJson = async (f) => JSON.parse(await fs.readFile(f, 'utf8'));
const exists = (f) => fs.access(f).then(() => true, () => false);
const esc = (t) => t.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/\t/g, ' ');
const unesc = (t) => t.replace(/\\(n|\\)/g, (_, c) => (c === 'n' ? '\n' : '\\'));

async function characterFile(slug) {
  for (const year of await fs.readdir(path.join(ROOT, 'Characters'))) {
    const f = path.join(ROOT, 'Characters', year, `${slug}.json`);
    if (/^\d{4}$/.test(year) && (await exists(f))) return f;
  }
  return null;
}

/** A character's English entries: [{group, key, name, description}]. */
function entries(char) {
  const out = [];
  for (const s of char.skills ?? []) out.push({ group: 'skills', key: s.kind, name: s.name, description: s.description });
  for (const b of char.boundaries ?? [])
    out.push({ group: 'boundaries', key: String(b.level), name: b.name, description: b.description });
  (char.corePassives ?? []).forEach((p, i) =>
    out.push({ group: 'corePassives', key: i, name: p.name, description: p.description }),
  );
  return out.filter((e) => (e.name ?? '').trim() || (e.description ?? '').trim());
}

const PREFIX = { skills: 's', boundaries: 'b', corePassives: 'p' };
const GROUP = { s: 'skills', b: 'boundaries', p: 'corePassives' };

async function loadLang(lang, slug) {
  const f = path.join(OUT, lang, `${slug}.json`);
  if (await exists(f)) return readJson(f);
  return { slug, lang, source: { machine: true }, skills: {}, boundaries: {}, corePassives: [] };
}

/** Where a language's machine text lives: beside the wiki's, or the file itself. */
function machineText(lang, tr) {
  if (!WIKI.has(lang)) return tr;
  tr.machine ??= { skills: {}, boundaries: {}, corePassives: [] };
  return tr.machine;
}

const pick = (tr, group, key) => (group === 'corePassives' ? tr.corePassives[key] : tr[group][key]);

async function roster() {
  const idx = await readJson(path.join(ROOT, 'Characters', 'Index.json'));
  return (idx.characters ?? idx).map((r) => r.slug);
}

async function status(dir) {
  if (dir) await fs.mkdir(dir, { recursive: true });
  let total = 0;
  for (const slug of await roster()) {
    const file = await characterFile(slug);
    if (!file) continue;
    const char = await readJson(file);
    const trs = Object.fromEntries(await Promise.all(LANGS.map(async (l) => [l, await loadLang(l, slug)])));
    const rows = [];
    const behind = new Set();
    for (const e of entries(char)) {
      const hash = textHash(e.name, e.description);
      const todo = LANGS.filter((l) => pick(machineText(l, trs[l]), e.group, e.key)?.en !== hash);
      if (!todo.length) continue;
      for (const l of todo) behind.add(l);
      const k = `${PREFIX[e.group]}.${e.key}`;
      if (e.name) rows.push(`${k}.n\t${esc(e.name)}`);
      if (e.description) rows.push(`${k}.d\t${esc(e.description)}`);
    }
    if (!rows.length) continue;
    total += rows.length;
    console.log(`${slug}: ${rows.length} field(s) to translate (${[...behind].join(', ')})`);
    if (dir) await fs.writeFile(path.join(dir, `${slug}.en.tsv`), rows.join('\n') + '\n');
  }
  console.log(total ? `${total} field(s) in all` : 'Everything is translated and current.');
}

/** Numbers and ~~headings~~ a translation must keep. */
function shape(t) {
  const nums = (t.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(' ');
  const heads = (t.match(/~~[^~]+~~/g) ?? []).length;
  return `${nums} | ${heads}`;
}

async function apply(files) {
  const bySlug = new Map();
  for (const f of files) {
    const slug = path.basename(f).split('.')[0];
    const rows = bySlug.get(slug) ?? [];
    for (const line of (await fs.readFile(f, 'utf8')).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [key, ...texts] = line.split('\t');
      rows.push({ key, ...Object.fromEntries(LANGS.map((l, i) => [l, unesc(texts[i] ?? '')])) });
    }
    bySlug.set(slug, rows);
  }
  let bad = 0;
  for (const [slug, rows] of bySlug) {
    const file = await characterFile(slug);
    if (!file) {
      console.error(`${slug}: no such character`);
      bad++;
      continue;
    }
    const english = new Map(entries(await readJson(file)).map((e) => [`${PREFIX[e.group]}.${e.key}`, e]));
    for (const lang of LANGS) {
      const tr = await loadLang(lang, slug);
      const drafts = new Map();
      for (const r of rows) {
        const m = /^([sbp])\.(.+)\.([nd])$/.exec(r.key);
        const e = m && english.get(`${m[1]}.${m[2]}`);
        if (!e) {
          console.error(`${slug} ${r.key}: no such English entry`);
          bad++;
          continue;
        }
        const text = r[lang].trim();
        if (!text) continue;
        const src = m[3] === 'n' ? e.name : e.description;
        if (shape(src) !== shape(text)) {
          console.error(`${slug} ${r.key} [${lang}]: numbers/headings differ\n  en: ${shape(src)}\n  ${lang}: ${shape(text)}`);
          bad++;
          continue;
        }
        const d = drafts.get(`${m[1]}.${m[2]}`) ?? { e };
        d[m[3] === 'n' ? 'name' : 'description'] = text;
        drafts.set(`${m[1]}.${m[2]}`, d);
      }
      if (!drafts.size) continue;
      const text = machineText(lang, tr);
      for (const { e, name, description } of drafts.values()) {
        // A part of the English entry without a translation would show in
        // English next to translated text; only whole entries are written.
        if ((e.name && !name) || (e.description && !description)) {
          console.error(`${slug} ${PREFIX[e.group]}.${e.key} [${lang}]: incomplete, skipped`);
          bad++;
          continue;
        }
        const value = { name, description, en: textHash(e.name, e.description) };
        if (e.group === 'corePassives') {
          while (text.corePassives.length <= e.key) text.corePassives.push(null);
          text.corePassives[e.key] = value;
        } else text[e.group][e.key] = value;
      }
      if (!WIKI.has(lang)) tr.source = { machine: true };
      await fs.mkdir(path.join(OUT, lang), { recursive: true });
      await fs.writeFile(path.join(OUT, lang, `${slug}.json`), JSON.stringify(tr, null, 2) + '\n');
    }
  }
  for (const lang of LANGS) await writeIndex(lang);
  console.log(bad ? `${bad} problem(s); those entries were not written.` : 'Applied.');
  if (bad) process.exitCode = 1;
}

/** Index.json: keep the hand-written names, list every slug with a file. */
async function writeIndex(lang) {
  const f = path.join(OUT, lang, 'Index.json');
  const idx = (await exists(f)) ? await readJson(f) : { lang, names: {} };
  const slugs = (await fs.readdir(path.join(OUT, lang)))
    .filter((n) => n.endsWith('.json') && n !== 'Index.json')
    .map((n) => n.slice(0, -5))
    .sort();
  const out = { lang, source: SOURCE[lang] ?? idx.source, names: idx.names ?? {}, characters: slugs };
  await fs.writeFile(f, JSON.stringify(out, null, 2) + '\n');
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'status') await status(rest[0]);
else if (cmd === 'apply' && rest.length) {
  const files = [];
  for (const p of rest) {
    const st = await fs.stat(p);
    if (st.isDirectory()) {
      for (const n of await fs.readdir(p)) {
        if (n.endsWith('.tsv') && !n.endsWith('.en.tsv')) files.push(path.join(p, n));
      }
    } else {
      files.push(p);
    }
  }
  await apply(files);
} else {
  console.error('usage: node MachineTranslations.mjs status [dir] | apply <file.tsv|dir> ...');
  process.exitCode = 2;
}
