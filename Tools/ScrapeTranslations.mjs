#!/usr/bin/env node
/**
 * ScrapeTranslations.mjs: character text in other languages, for the site's
 * language switcher.
 *
 *   node ScrapeTranslations.mjs            scrape every character, write changes
 *   node ScrapeTranslations.mjs gin aizen  only these slugs
 *   node ScrapeTranslations.mjs --dry-run  report, write nothing
 *
 * Today the only text source is the Spanish Fandom wiki (Tools/TranslationSources.json).
 * For each character in Characters/!index.json it reads the page's
 * {{Tarjeta de personaje ...}} template through the MediaWiki API (wikitext,
 * no HTML scraping, no images) and writes
 *
 *   Translations/es/<slug>.json   that character's Spanish text
 *   Translations/es/!index.json   which slugs have a file, plus the source credit
 *
 * Character JSON is never touched: the site lays these files over the English
 * text at display time only, so the damage calculators keep parsing English.
 * Anything the wiki lacks (skill names, boundary names) falls back to English
 * on the site.
 *
 * A file is rewritten only when its content changes, so a run against an
 * unchanged wiki commits nothing.
 *
 * The wiki's text is CC BY-SA (Fandom). The site credits and links the page
 * under every translated section, which that licence requires.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'Translations');
const USER_AGENT = 'AdnyeusArchive-translations/1.0 (fan site; text only)';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const ONLY = new Set(args.filter((a) => !a.startsWith('--')));

const sources = JSON.parse(await fs.readFile(path.join(ROOT, 'Tools', 'TranslationSources.json'), 'utf8'));

/* ------------------------------------------------------------------------ */
/* Wikitext → the site's text format                                         */
/* ------------------------------------------------------------------------ */

/**
 * Split a template body on its top-level pipes. Pipes inside [[links]] and
 * nested {{templates}} belong to them, not to the parameter list.
 */
function splitTemplate(body) {
  const parts = [];
  let depthLink = 0;
  let depthTpl = 0;
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '[[') { depthLink++; cur += two; i++; continue; }
    if (two === ']]' && depthLink > 0) { depthLink--; cur += two; i++; continue; }
    if (two === '{{') { depthTpl++; cur += two; i++; continue; }
    if (two === '}}' && depthTpl > 0) { depthTpl--; cur += two; i++; continue; }
    if (body[i] === '|' && depthLink === 0 && depthTpl === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += body[i];
  }
  parts.push(cur);
  return parts;
}

/** The parameters of the page's character-card template, or null. */
export function readCardTemplate(wikitext) {
  const start = wikitext.search(/\{\{\s*Tarjeta de personaje/i);
  if (start < 0) return null;
  // Find the matching close braces.
  let depth = 0;
  let end = -1;
  for (let i = start; i < wikitext.length - 1; i++) {
    if (wikitext[i] === '{' && wikitext[i + 1] === '{') { depth++; i++; continue; }
    if (wikitext[i] === '}' && wikitext[i + 1] === '}') {
      depth--;
      i++;
      if (depth === 0) { end = i - 1; break; }
    }
  }
  if (end < 0) return null;
  const [name, ...rest] = splitTemplate(wikitext.slice(start + 2, end));
  const params = { _template: name.trim() };
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    params[part.slice(0, eq).trim()] = part.slice(eq + 1);
  }
  return params;
}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const HEAD_OPEN = '\u0001';
const HEAD_CLOSE = '\u0002';

/**
 * One template value as plain text in the site's format: lines joined by
 * " \n ", sub-headings as ~~Heading~~ (GlossaryText renders those), bullets
 * as "• ". Wiki colour markup is dropped: the site highlights numbers itself.
 */
export function cleanWikiText(raw) {
  if (!raw) return '';
  let s = raw;
  // Images and categories go; links keep their visible text.
  s = s.replace(/\[\[(?:Archivo|File|Imagen|Image|Categoría|Category):[^\]]*\]\]/gi, '');
  s = s.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1');
  s = s.replace(/\[\[([^\]]*)\]\]/g, '$1');
  s = s.replace(/'''''|'''|''/g, '');
  // Orange text marks a sub-heading ("Ataque especial:", "[Lanza perforante]").
  // Red and yellow wrap numbers and keywords in [brackets]: keep the inside.
  s = s.replace(/<font\b[^>]*color\s*=\s*"?([#\w]+)"?[^>]*>([\s\S]*?)<\/font>/gi, (_m, color, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').trim();
    if (/^orange$/i.test(color)) return HEAD_OPEN + text + HEAD_CLOSE;
    const bare = text.match(/^\[([\s\S]*)\]$/);
    return bare ? bare[1] : text;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  // Headings: drop the brackets and trailing colon ("[Lanza perforante]:").
  s = s.replace(new RegExp(`${HEAD_OPEN}\\s*\\[?([^${HEAD_CLOSE}]*?)\\]?\\s*:?\\s*${HEAD_CLOSE}\\s*:?`, 'g'), (_m, t) =>
    t ? `${HEAD_OPEN}${t.trim()}${HEAD_CLOSE} ` : '',
  );

  const lines = s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l) => l !== '');
  const out = [];
  for (let line of lines) {
    // A bullet that only introduces a heading loses the bullet.
    line = line.replace(/^·\s*(?=\u0001)/, '');
    line = line.replace(/^·\s*/, '• ');
    out.push(line);
  }
  // Join with the " \n " the English data uses; a heading starts a new block
  // (GlossaryText puts its own line breaks before it), so it needs no newline.
  let text = '';
  for (const line of out) {
    if (!text) text = line;
    else if (line.startsWith(HEAD_OPEN)) text += ' ' + line;
    else text += ' \n ' + line;
  }
  // A lone bullet is just decoration on a one-point list: drop it.
  if ((text.match(/• /g) ?? []).length === 1) text = text.replace('• ', '');
  return text
    .replace(new RegExp(`${HEAD_OPEN}([^${HEAD_CLOSE}]*)${HEAD_CLOSE}`, 'g'), (_m, t) => `~~${t}~~`)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

/** The value after its role/type icon, e.g. "[[Archivo:x.png]]<br>Shinigami" → "Shinigami". */
function labelAfterIcon(raw) {
  const t = cleanWikiText(raw).split('\n').map((x) => x.trim()).filter(Boolean);
  return t.length ? t[t.length - 1] : '';
}

/** The higher-level variant ("… 2") when the wiki lists both, else the base. */
function pick(params, base, upgraded) {
  const hi = cleanWikiText(params[upgraded]);
  return hi || cleanWikiText(params[base]);
}

/** Template parameters → the translation record for one character. */
export function toTranslation(params) {
  const skills = {};
  const kinds = [
    ['Basic Attack', 'Normal Attack Effect', 'Normal Attack Effect 2'],
    ['Technique', 'Skill 2 Effect', 'Skill 2 Effect 2'],
    ['Ultimate', 'Ult Effect', 'Ult Effect 2'],
    ['Counter', 'Coun Effect', 'Coun Effect 2'],
    ['Dodge', 'dod Effect', 'dod Effect 2'],
    ['Battlefield Skill', 'Hab de campo', 'Hab de campo 2'],
    ['Entry Skill', 'Hab de entrada', 'Hab de entrada 2'],
  ];
  for (const [kind, base, hi] of kinds) {
    const description = pick(params, base, hi);
    if (description) skills[kind] = { description };
  }

  const boundaries = {};
  for (let lvl = 1; lvl <= 6; lvl++) {
    const description = cleanWikiText(params[lvl === 1 ? 'Dupe Effect' : `Dupe Effect ${lvl}`]);
    if (description) boundaries[String(lvl)] = { description };
  }

  const corePassives = [];
  for (let i = 1; i <= 8; i++) {
    const name = cleanWikiText(params[`Auto Skill ${i} Name2`]) || cleanWikiText(params[`Auto Skill ${i} Name`]);
    const description = pick(params, `Auto Skill ${i} Effect`, `Auto Skill ${i} Effect2`);
    if (!name && !description) {
      if (i > 4) break;
      continue;
    }
    corePassives[i - 1] = { name, description };
  }

  return {
    affiliation: labelAfterIcon(params.Affiliation) || undefined,
    skills,
    boundaries,
    // Holes (a missing passive 2) stay null so index i still lines up with
    // the English passive i.
    corePassives: Array.from(corePassives, (p) => p ?? null),
  };
}

/* ------------------------------------------------------------------------ */
/* Fetching                                                                  */
/* ------------------------------------------------------------------------ */

async function api(wiki, params) {
  const url = `${wiki}/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.ok) return await res.json();
      if (res.status < 500 && res.status !== 429) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
  throw new Error(`no answer from ${url}`);
}

async function fetchPage(wiki, title) {
  const j = await api(wiki, { action: 'parse', page: title, prop: 'wikitext|revid', redirects: '1' });
  if (!j.parse) return null;
  return { title: j.parse.title, revid: j.parse.revid, wikitext: j.parse.wikitext ?? '' };
}

/** A page for a character with no pinned title: the wiki's top search hit that has a card. */
async function resolvePage(wiki, englishName) {
  const bare = englishName.replace(/\s*\(.*\)\s*$/, '');
  const j = await api(wiki, { action: 'opensearch', search: bare, limit: '5', namespace: '0' });
  for (const title of j?.[1] ?? []) {
    const page = await fetchPage(wiki, title);
    if (page && readCardTemplate(page.wikitext)) return page;
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Writing                                                                   */
/* ------------------------------------------------------------------------ */

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Write only when the content changed. Returns true when it did. */
async function writeIfChanged(file, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  let old = null;
  try {
    old = await fs.readFile(file, 'utf8');
  } catch {
    /* new file */
  }
  if (old === text) return false;
  if (!DRY) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  return true;
}

function pageUrl(wiki, title) {
  return `${wiki}/wiki/${encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/')}`;
}

async function scrapeLanguage(lang, cfg, roster) {
  const dir = path.join(OUT, lang);
  const indexFile = path.join(dir, '!index.json');
  const oldIndex = (await readJson(indexFile)) ?? {};
  const have = new Set(oldIndex.characters ?? []);
  let changed = 0;
  let missing = 0;

  for (const row of roster) {
    if (ONLY.size && !ONLY.has(row.slug)) continue;
    let page = null;
    const pinned = cfg.pages?.[row.slug];
    try {
      if (pinned) {
        page = await fetchPage(cfg.wiki, pinned);
        if (!page) console.warn(`[${lang}] ${row.slug}: pinned page "${pinned}" is gone`);
      } else {
        page = await resolvePage(cfg.wiki, row.name);
        if (page) console.log(`[${lang}] ${row.slug}: found "${page.title}" by search. Pin it in Tools/TranslationSources.json once checked.`);
      }
    } catch (err) {
      // A network failure keeps the old file rather than dropping the character.
      console.warn(`[${lang}] ${row.slug}: fetch failed (${err.message}); keeping what we have`);
      continue;
    }
    const params = page && readCardTemplate(page.wikitext);
    if (!params) {
      missing++;
      if (pinned || page) console.warn(`[${lang}] ${row.slug}: no character card on the page`);
      continue;
    }
    const file = path.join(dir, `${row.slug}.json`);
    // MachineTranslations.mjs keeps its own text beside the wiki's: carry it over.
    const { machine } = (await readJson(file)) ?? {};
    const record = {
      slug: row.slug,
      lang,
      source: {
        title: page.title,
        url: pageUrl(cfg.wiki, page.title),
        revision: page.revid,
      },
      ...toTranslation(params),
      ...(machine ? { machine } : {}),
    };
    if (await writeIfChanged(file, record)) {
      changed++;
      console.log(`[${lang}] ${row.slug}: updated from "${page.title}" (rev ${page.revid})`);
    }
    have.add(row.slug);
    await new Promise((r) => setTimeout(r, 250)); // be gentle with the wiki
  }

  const index = {
    lang,
    source: { name: cfg.name, wiki: cfg.wiki, license: cfg.license, licenseUrl: cfg.licenseUrl },
    // Hand-written display names (slug → name). Spanish keeps the English
    // names, so this stays empty unless someone fills it in by hand.
    names: oldIndex.names ?? {},
    characters: [...have].filter((s) => roster.some((r) => r.slug === s)).sort(),
  };
  if (await writeIfChanged(indexFile, index)) changed++;
  console.log(`[${lang}] ${index.characters.length} characters with text, ${missing} without a page, ${changed} file(s) changed${DRY ? ' (dry run)' : ''}`);
}

const rosterFile = await readJson(path.join(ROOT, 'Characters', '!index.json'));
const roster = Array.isArray(rosterFile) ? rosterFile : (rosterFile?.characters ?? []);
if (!roster.length) {
  console.error('Characters/!index.json has no characters');
  process.exit(1);
}

for (const [lang, cfg] of Object.entries(sources)) {
  if (lang.startsWith('_') || !cfg?.wiki) continue;
  await scrapeLanguage(lang, cfg, roster);
}
