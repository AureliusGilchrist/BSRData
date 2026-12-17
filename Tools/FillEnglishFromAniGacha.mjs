#!/usr/bin/env node
/**
 * FillEnglishFromAniGacha — gives a new character its official English text
 * and its stamps, from AniGacha (anigacha.com, English, Global server).
 *
 *   node Tools/FillEnglishFromAniGacha.mjs                     every character that needs it
 *   node Tools/FillEnglishFromAniGacha.mjs stark-resurreccion  one character
 *   node Tools/FillEnglishFromAniGacha.mjs --dry-run           report, write nothing
 *   node Tools/FillEnglishFromAniGacha.mjs --force <slug>      re-fill text that was already filled
 *
 * WHY. A character the English wiki hasn't written up yet is started from the
 * Spanish wiki (Tools/Scraper, which marks it "_englishPending"). Its English
 * then had to be translated from the Spanish, which kept the Spanish names of
 * moves, states and stacks ("Disparo Supresivo", "Manada", "Bloqueo"): those
 * are not what the English game calls them. Its stamps stayed empty too.
 *
 * WHAT. For a character that needs English text (it has "_englishPending", or
 * it came from the Spanish wiki and has no English text at all), once AniGacha
 * has its page with every skill kind and six boundaries:
 *   - skills, core passives and boundaries are rewritten from AniGacha's
 *     English: names, descriptions, variants (`~~Name~~ gate \n text`) and
 *     every number as "base~max" ("95%~190% of ATK") the way the other kits
 *     write them. Icons, levels and every other field are kept.
 *   - "_englishPending" is dropped and "_englishSource" records the page, so
 *     later runs leave the text alone (hand fixes survive). --force re-fills.
 * For every character, whenever the field is empty:
 *   - stamps: the exclusive weapon and core stamp (AniGacha's weapon-stamps and
 *     core-stamps pages, matched by "Exclusive: <character>"), with the A1 and
 *     A5 lines from AniGacha's min/max and A2-A4 interpolated and marked
 *     "estimated", as for the other characters.
 *   - bestStamp: AniGacha's recommended set and the Stamp 1/2/3 main stats
 *     ("1: Thrust DMG > ATK%  •  2: Crit Rate  •  3: Ailment DMG Bonus").
 *   - StampSets/<set>.json: the recommended set, from AniGacha's set-stamps
 *     page (2-piece + 3-piece text), owned by this character when the set is
 *     new or has no owner yet. A set that already has an owner is untouched.
 *
 * Nothing is deleted, no picture is downloaded (scrapers are text-only) and a
 * character AniGacha doesn't have yet is skipped until it does. Scrape.yml runs
 * this after the Go scraper, every 2 hours.
 */

import fs from 'node:fs';
import path from 'node:path';
import { BSR_ROOT, listCharacterFiles } from './Lib/Characters.mjs';

const BASE_URL = 'https://anigacha.com/bleach-soul-resonance';
const SETS_DIR = path.join(BSR_ROOT, 'StampSets');
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; BSRDataScraper/2.0)' };

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const FORCE = args.includes('--force');
const ONLY = args.filter((a) => !a.startsWith('--'));

/* ------------------------------------------------------------------ */
/* Fetching                                                            */
/* ------------------------------------------------------------------ */

const pageCache = new Map();
async function fetchPage(url) {
  if (pageCache.has(url)) return pageCache.get(url);
  const res = await fetch(url, { headers: HEADERS, redirect: 'follow' });
  // The site's build adds data-astro-cid-* to every tag; drop them so the
  // markup reads the same from one AniGacha build to the next.
  const body = res.ok ? (await res.text()).replace(/\s+data-astro-cid-[a-z0-9]+(?:="[^"]*")?/g, '') : null;
  if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status} for ${url}`);
  pageCache.set(url, body);
  return body;
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

function decodeHtml(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Plain text of an HTML fragment on one line. */
function plain(html) {
  return decodeHtml(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Plain text that keeps AniGacha's <br> line breaks as the kits' " \n ". */
function lines(html) {
  return String(html ?? '')
    .split(/<br\s*\/?>/i)
    .map((part) => plain(part.replace(/<span class="skill-tag">\[([\s\S]*?)\]<\/span>/g, '$1')))
    .filter(Boolean)
    .join(' \n ');
}

/**
 * Slips AniGacha has made, fixed wherever they appear. Each is a typo or a
 * name it spells two ways; none changes meaning.
 */
const TEXT_FIXES = [
  [/\bFlamming\b/g, 'Flaming'],
  [/\babove O\b/g, 'above 0'],
  [/Basic Attack - Twin Blade Swing/g, 'Basic Attack - Dual-Blade Swing'],
  [/[^\S\n]+([.,;:])/g, '$1'],
  [/(\d) (st|nd|rd|th)\b/g, '$1$2'],
  [/[^\S\n]{2,}/g, ' '],
];

/**
 * Tidy one line of AniGacha text into the kits' wording:
 *  - its own long name ("Stark - Resurreccion gains") becomes the short one;
 *  - a multiplier missing its "of" ("equal to 92% ATK") gets it, so the
 *    damage calculator reads it like every other hit;
 *  - names that lost their apostrophe in the stamp pages ("Lets Go, Stark",
 *    "Starks") get it back, from the kit's own names.
 */
function tidy(text, ctx) {
  let t = String(text ?? '');
  for (const [re, to] of TEXT_FIXES) t = t.replace(re, to);
  if (ctx.longName && ctx.longName !== ctx.shortName) t = t.split(ctx.longName).join(ctx.shortName);
  t = t.replace(/(equal to\s+[\d.]+%(?:~[\d.]+%)?)\s+(ATK|Max HP)\b/g, '$1 of $2');
  for (const name of ctx.knownNames ?? []) {
    if (!name.includes("'")) continue;
    const bare = name.replace(/'/g, '');
    t = t.replace(new RegExp(`\\b${escapeRe(bare)}\\b`, 'g'), name);
  }
  if (ctx.shortName) t = t.replace(new RegExp(`\\b${escapeRe(ctx.shortName)}s\\b`, 'g'), `${ctx.shortName}'s`);
  return t.trim();
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* Base / Max merge                                                    */
/* ------------------------------------------------------------------ */

const VALUE_RE = /<span class="skill-value">([\s\S]*?)<\/span>/g;

/**
 * AniGacha prints a skill twice, at its Base and Max level. Same wording, with
 * different numbers: put them together as "base~max", the way the other kits
 * read ("196%~490% of ATK"). Equal numbers stay single. If the two panels are
 * worded differently, the Max one is used and a warning is printed.
 */
function mergeBaseMax(baseHtml, maxHtml, where) {
  if (maxHtml == null) return baseHtml;
  const baseVals = [];
  const maxVals = [];
  const baseTpl = baseHtml.replace(VALUE_RE, (_, v) => (baseVals.push(plain(v)), '\u0000'));
  const maxTpl = maxHtml.replace(VALUE_RE, (_, v) => (maxVals.push(plain(v)), '\u0000'));
  if (baseTpl !== maxTpl || baseVals.length !== maxVals.length) {
    console.warn(`FillEnglishFromAniGacha: ${where}: Base and Max are worded differently; using Max.`);
    return maxHtml;
  }
  let i = 0;
  return baseTpl.replace(/\u0000/g, () => {
    const b = baseVals[i];
    const m = maxVals[i];
    i++;
    if (b === m) return b;
    const bp = b.endsWith('%');
    const mp = m.endsWith('%');
    return bp && mp ? `${b}~${m}` : `${b.replace(/%$/, '')}~${m}`;
  });
}

/* ------------------------------------------------------------------ */
/* Character page                                                      */
/* ------------------------------------------------------------------ */

/** The HTML of <section ... id="id"> up to the next content section. */
function section(html, id) {
  const start = html.indexOf(`<section class="content-section" id="${id}"`);
  if (start < 0) return '';
  const next = html.indexOf('<section class="content-section"', start + 10);
  return html.slice(start, next < 0 ? undefined : next);
}

/** Split HTML into its top-level <article class="skill-card ..."> blocks. */
function skillCards(html) {
  return html
    .split(/<article class="skill-card/)
    .slice(1)
    .map((chunk) => chunk.slice(0, chunk.indexOf('</article>')));
}

function cardHeader(card) {
  return {
    indicator: plain(card.match(/<span class="skill-card-indicator">([\s\S]*?)<\/span>/)?.[1]),
    name: plain(card.match(/<h3>([\s\S]*?)<\/h3>/)?.[1]),
  };
}

/** The card's description HTML, Base and Max merged. */
function cardBody(card, where) {
  const desc = [...card.matchAll(/<p class="skill-description">([\s\S]*?)<\/p>/g)].map((m) => m[1]);
  const base = card.match(/<div class="skill-panel panel-base">\s*<p class="skill-description">([\s\S]*?)<\/p>/)?.[1];
  const max = card.match(/<div class="skill-panel panel-max">\s*<p class="skill-description">([\s\S]*?)<\/p>/)?.[1];
  if (base != null) return mergeBaseMax(base, max ?? null, where);
  return desc[0] ?? '';
}

const CONDITION_RE = /^(?:During|When|After|While|In|Upon|If|At|Before|Only|With)\b/i;

/**
 * Split a description into its parts. AniGacha separates parts with a blank
 * line; a part that is a variant opens with [Name] tags, then condition tags
 * ([During Los Lobos state]).
 */
function parts(bodyHtml) {
  return bodyHtml
    .split(/<br\s*\/?>\s*<br\s*\/?>/i)
    .map((chunk) => {
      let rest = chunk.trim();
      const tags = [];
      for (;;) {
        const m = rest.match(/^<span class="skill-tag">\[([\s\S]*?)\]<\/span>\s*/);
        if (!m) break;
        tags.push(plain(m[1]));
        rest = rest.slice(m[0].length);
      }
      rest = rest.replace(/^(?:<br\s*\/?>\s*)+/i, '');
      const names = tags.filter((t) => !CONDITION_RE.test(t));
      const conditions = tags.filter((t) => CONDITION_RE.test(t));
      return { name: names[0] ?? '', conditions, html: rest };
    })
    .filter((p) => p.name || p.conditions.length || plain(p.html));
}

const KIND_NAMES = {
  dodge: 'Dodge',
  counter: 'Counter',
  'basic attack': 'Basic Attack',
  technique: 'Technique',
  ultimate: 'Ultimate',
  'battlefield skill': 'Battlefield Skill',
  'entry skill': 'Entry Skill',
};

function kindOf(label) {
  return KIND_NAMES[String(label).trim().toLowerCase()] ?? String(label).trim();
}

/**
 * Parse the English kit. Returns null when the page is missing or incomplete
 * (no Basic Attack, Technique, Ultimate, Counter, or not six boundaries).
 */
function parseKit(html) {
  const title = plain(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]);
  const longName = title.replace(/\s+Build and Skill Guide.*$/i, '').trim();
  const shortName = longName.split(/\s+-\s+/)[0].trim();

  // Active skills: loose cards (Dodge, Counter) and groups (main card + subs).
  const skillsHtml = section(html, 'skills');
  const groups = [];
  const groupRe = /<section class="skill-group" data-group="([^"]+)">([\s\S]*?)<\/section>/g;
  const loose = skillsHtml.replace(groupRe, (_, key, inner) => {
    groups.push(inner);
    return '';
  });
  const skillDefs = [];
  for (const card of skillCards(loose)) {
    const { indicator, name } = cardHeader(card);
    skillDefs.push({ kind: kindOf(indicator), cards: [{ name, body: cardBody(card, name) }] });
  }
  for (const inner of groups) {
    const label = plain(inner.match(/<span class="skill-group-label">([\s\S]*?)<\/span>/)?.[1]);
    const cards = skillCards(inner).map((card) => {
      const { name } = cardHeader(card);
      return { name, body: cardBody(card, name) };
    });
    if (cards.length) skillDefs.push({ kind: kindOf(label), cards });
  }

  // Passives: the core passive, then Passive Boost 1-3.
  const passives = skillCards(section(html, 'passives')).map((card) => {
    const { name } = cardHeader(card);
    return { name, body: cardBody(card, name) };
  });

  // Boundaries 1-6.
  const boundaries = [...section(html, 'ascension').matchAll(/<p class="ascension-text">([\s\S]*?)<\/p>/g)].map((m) => m[1]);

  const kinds = new Set(skillDefs.map((s) => s.kind));
  const complete =
    ['Basic Attack', 'Technique', 'Ultimate', 'Counter'].every((k) => kinds.has(k)) &&
    boundaries.length === 6 &&
    passives.length >= 1;
  if (!complete) return null;

  // Every name in the kit, for restoring lost apostrophes elsewhere.
  const knownNames = new Set();
  for (const def of skillDefs)
    for (const card of def.cards) {
      knownNames.add(card.name);
      for (const p of parts(card.body)) if (p.name) knownNames.add(p.name);
    }
  for (const p of passives) knownNames.add(p.name);

  return { longName, shortName, skillDefs, passives, boundaries, knownNames: [...knownNames].filter(Boolean) };
}

/** The gate printed under a variant's name: its condition, else what it is. */
function gateFor(name, conditions, kind, kitText) {
  if (conditions.length) return conditions.join('; ');
  const m = kitText.match(
    new RegExp(`(Enhanced Special Attack|Special Attack|Enhanced Technique|Basic Attack|Technique|Ultimate|Counterattack|Counter|Battlefield Skill)\\s*-\\s*${escapeRe(name)}\\b`),
  );
  return m ? m[1] : kind;
}

/** Build the kit's skills, passives and boundaries in the character file's format. */
function buildText(kit) {
  const ctx = { longName: kit.longName, shortName: kit.shortName, knownNames: kit.knownNames };
  const kitText = tidy(
    kit.skillDefs.flatMap((d) => d.cards.map((c) => lines(c.body))).join(' ') + ' ' + kit.boundaries.map(lines).join(' '),
    ctx,
  );

  const skills = kit.skillDefs.map((def) => {
    const [main, ...subs] = def.cards;
    const chunks = [];
    const addParts = (card, isMain) => {
      parts(card.body).forEach((raw, i) => {
        const p = { ...raw, name: tidy(raw.name, ctx), conditions: raw.conditions.map((c) => tidy(c, ctx)) };
        const text = tidy(lines(p.html), ctx);
        if (isMain && i === 0 && !p.name) {
          // The skill's own text. A leading condition ("When Spiritual
          // Pressure is full") stays in front of it.
          chunks.push(p.conditions.length ? `(${p.conditions.join('; ')}) ${text}` : text);
          return;
        }
        const name = p.name || (i === 0 ? card.name : '');
        if (!name) {
          chunks.push(text);
          return;
        }
        chunks.push(`~~${name}~~ ${gateFor(name, p.conditions, def.kind, kitText)} \n ${text}`);
      });
    };
    addParts(main, true);
    for (const sub of subs) addParts(sub, false);
    return { kind: def.kind, name: main.name, description: chunks.join(' ') };
  });

  // The order the other kits use.
  const order = ['Basic Attack', 'Technique', 'Entry Skill', 'Ultimate', 'Counter', 'Battlefield Skill', 'Dodge'];
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length - 1);
  skills.sort((a, b) => rank(a.kind) - rank(b.kind));

  const corePassives = kit.passives.map((p) => ({ name: p.name, description: tidy(lines(p.body), ctx) }));
  const boundaries = kit.boundaries.map((b, i) => ({ level: i + 1, description: tidy(lines(b), ctx) }));
  return { skills, corePassives, boundaries };
}

/* ------------------------------------------------------------------ */
/* Stamps                                                              */
/* ------------------------------------------------------------------ */

function articleCards(html) {
  return [...html.matchAll(/<article class="card" id="([^"]+)"([^>]*)>([\s\S]*?)<\/article>/g)].map((m) => {
    const attr = (name) => decodeHtml(m[2].match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '');
    let descriptions = [];
    try {
      descriptions = JSON.parse(attr('data-descriptions') || '[]');
    } catch {
      descriptions = [];
    }
    return {
      id: m[1],
      rarity: attr('data-rarity'),
      name: plain(m[3].match(/<h2 class="card-name">([\s\S]*?)<\/h2>/)?.[1]) || plain(m[3].match(/alt="([^"]+)"/)?.[1]),
      owner:
        plain(m[3].match(/<p class="stamp-exclusive"><strong>Exclusive:<\/strong>([\s\S]*?)<\/p>/)?.[1]) ||
        plain(m[3].match(/<span class="exclusive-owner">([\s\S]*?)<\/span>/)?.[1]),
      descriptions,
    };
  });
}

function round(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * A1-A5 lines from AniGacha's templates. A1 is its min, A5 its max; A2-A4
 * are evenly between and marked estimated, as for the other characters.
 */
function ascensionLines(card, ctx) {
  const out = { ascend1: [], ascend2: [], ascend3: [], ascend4: [], ascend5: [] };
  for (const d of card.descriptions) {
    const values = Array.isArray(d.values) ? d.values : [];
    for (let tier = 1; tier <= 5; tier++) {
      let line = String(d.template ?? '').replace(/\{(\d+)\}/g, (_, n) => {
        const v = values[Number(n)];
        if (!v) return `{${n}}`;
        return String(round(v.min + ((v.max - v.min) * (tier - 1)) / 4));
      });
      line = tidy(line, ctx);
      if (line && !/[.!?]$/.test(line)) line += '.';
      out[`ascend${tier}`].push(line);
    }
  }
  return { ...out, estimated: [2, 3, 4] };
}

function stampsEmpty(stamps) {
  if (!stamps || typeof stamps !== 'object') return true;
  const has = (s) => s && Array.isArray(s.ascend1) && s.ascend1.length > 0;
  return !stamps.weaponName && !stamps.coreName && !has(stamps.weapon) && !has(stamps.core);
}

/* ------------------------------------------------------------------ */
/* Recommended set and Stamp 1/2/3                                     */
/* ------------------------------------------------------------------ */

function parseRecommendedSet(html) {
  const sec = section(html, 'set-stamps');
  if (!sec) return null;
  const setName = plain(sec.match(/<h3 class="set-stamp-overview-title">([\s\S]*?)<\/h3>/)?.[1]);
  if (!setName) return null;
  const rows = [...sec.matchAll(/<div class="set-stamp-row"[\s\S]*?(?=<div class="set-stamp-row"|$)/g)].map((m) => m[0]);
  const mainStats = rows
    .map((row, i) => {
      const group = row.match(/Main Basic Stat<\/h4>\s*<ul class="set-stamp-list">([\s\S]*?)<\/ul>/)?.[1] ?? '';
      const picks = [...group.matchAll(/<li(?![^>]*set-stamp-fixed)[^>]*>([\s\S]*?)<\/li>/g)]
        .map((m) => plain(m[1]).replace(/\s*\/\s*/g, ' > ').replace(/\s+%/g, '%'))
        .filter(Boolean);
      return picks.length ? `${i + 1}: ${picks.join(' > ')}` : '';
    })
    .filter(Boolean)
    .join('  •  ');
  const subs = [...sec.matchAll(/<span class="substat-priority-text">([\s\S]*?)<\/span>\s*<\/li>/g)].map((m) => {
    const [stat, note] = plain(m[1]).split('|').map((s) => s.trim());
    const over = note?.match(/over\s+([\d.]+%)/i);
    return over ? `${stat} (over ${over[1]})` : stat;
  });
  return { setName, mainStats, subStatPriority: subs.join(' > ') };
}

function slugifySet(name) {
  return name
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function parseSetCard(html, setName) {
  const id = slugifySet(setName);
  for (const block of html.split(/<article\b/i).slice(1)) {
    const name = plain(block.match(/<h2 class="card-name"[^>]*>([\s\S]*?)<\/h2>/)?.[1]);
    if (slugifySet(name) !== id) continue;
    const effects = [...block.matchAll(/<h3[^>]*>\s*([23])-Piece Effect\s*<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) =>
      plain(m[2]).replace(/^\d-piece:\s*/i, ''),
    );
    if (!effects.length) return null;
    return { id, name, text: effects.join(' ') };
  }
  return null;
}

function readSets() {
  const byId = new Map();
  for (const f of fs.readdirSync(SETS_DIR)) {
    if (!f.endsWith('.json') || f === '!index.json') continue;
    const set = JSON.parse(fs.readFileSync(path.join(SETS_DIR, f), 'utf8').replace(/^﻿/, ''));
    byId.set(set.id, set);
  }
  return byId;
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

function hasEnglishText(char) {
  const filled = (list) => (Array.isArray(list) ? list : []).some((x) => x && String(x.description ?? '').trim());
  return filled((char.skills ?? []).filter((s) => s.kind !== 'Dodge')) || filled(char.corePassives);
}

function needsEnglish(char) {
  if (FORCE) return true;
  if (char._englishSource) return false;
  return Boolean(char._englishPending) || (Boolean(char._spanishSource) && !hasEnglishText(char));
}

/** Put new text over old entries, keeping each entry's other fields (icons). */
function overlay(oldList, newList, keyOf) {
  const old = Array.isArray(oldList) ? oldList : [];
  const used = new Set();
  return newList.map((entry, i) => {
    let j = old.findIndex((o, k) => !used.has(k) && keyOf(o) && keyOf(o) === keyOf(entry));
    if (j < 0 && i < old.length && !used.has(i) && !keyOf(old[i])) j = i;
    if (j < 0) j = old.findIndex((o, k) => !used.has(k) && keyOf(o) === keyOf(entry));
    const base = j >= 0 ? old[j] : { icon: '' };
    if (j >= 0) used.add(j);
    return { ...base, ...entry };
  });
}

/**
 * The order a character file's top-level keys are written in, the same as
 * Tools/internal/charstore's keyOrder, so the Go tools and this one don't
 * reshuffle each other's files. Keys not listed follow, alphabetically.
 */
const KEY_ORDER = [
  'slug', 'name', 'role', 'damageType', 'rarity', 'color', 'affiliation', 'releaseDate', 'limited',
  'art', 'assets', 'stats', 'weaponStats', 'skills', 'corePassives', 'boundaries',
  'recommendedStopBoundary', 'recommendedStopBoundaryF2P', 'recommendedStopBoundaryP2W',
  'bondPriority', 'bestStamp', 'builds', 'stamps', 'perfectStamps', 'tips', 'rationale', 'note',
  'source', 'wikiSource', '_spanishSource', '_spanishText', '_englishPending', '_englishSource',
];

function ordered(doc) {
  const keys = [
    ...KEY_ORDER.filter((k) => k in doc),
    ...Object.keys(doc).filter((k) => !KEY_ORDER.includes(k)).sort(),
  ];
  return Object.fromEntries(keys.map((k) => [k, doc[k]]));
}

/** Write JSON the way the other tools do: 2-space, trailing newline, original line endings. */
function writeJson(file, value) {
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let out = `${JSON.stringify(value, null, 2)}\n`;
  if (prev.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
  if (out === prev) return false;
  if (!DRY_RUN) fs.writeFileSync(file, out, 'utf8');
  return true;
}

async function main() {
  const entries = listCharacterFiles().filter((e) => !ONLY.length || ONLY.includes(e.slug));
  const sets = readSets();
  let changed = 0;

  for (const { slug, file } of entries) {
    const char = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    const wantText = needsEnglish(char);
    const wantStamps = stampsEmpty(char.stamps);
    const wantBest = !char.bestStamp && (wantText || wantStamps || char._englishSource);
    if (!wantText && !wantStamps && !wantBest) continue;

    const aniSlug = char._aniGachaSlug || slug;
    const url = `${BASE_URL}/characters/${aniSlug}`;
    const html = await fetchPage(url);
    if (!html) {
      console.log(`FillEnglishFromAniGacha: ${slug}: no AniGacha page yet (${url}); will try again next run.`);
      continue;
    }
    const kit = parseKit(html);
    if (!kit) {
      console.log(`FillEnglishFromAniGacha: ${slug}: AniGacha's page has no complete kit yet; will try again next run.`);
      continue;
    }
    const ctx = { longName: kit.longName, shortName: kit.shortName, knownNames: kit.knownNames };
    const notes = [];

    if (wantText) {
      const text = buildText(kit);
      char.skills = overlay(char.skills, text.skills, (s) => s?.kind);
      char.corePassives = overlay(char.corePassives, text.corePassives, () => '');
      char.boundaries = overlay(char.boundaries, text.boundaries, (b) => b?.level);
      delete char._englishPending;
      char._englishSource = url;
      notes.push(`English text (${text.skills.length} skills, ${text.corePassives.length} passives, ${text.boundaries.length} boundaries)`);
    }

    if (wantStamps) {
      const [weaponHtml, coreHtml] = await Promise.all([fetchPage(`${BASE_URL}/weapon-stamps/`), fetchPage(`${BASE_URL}/core-stamps/`)]);
      const own = (cards) => cards.find((c) => c.owner && c.owner.toLowerCase() === kit.longName.toLowerCase());
      const weapon = own(articleCards(weaponHtml ?? ''));
      const core = own(articleCards(coreHtml ?? ''));
      if (weapon || core) {
        const prev = char.stamps && typeof char.stamps === 'object' ? char.stamps : {};
        const empty = { ascend1: [], ascend5: [] };
        char.stamps = {
          ...prev,
          ...(weapon ? { weaponName: weapon.name, weaponRarity: weapon.rarity || 'SSR', weaponScope: prev.weaponScope ?? 'self' } : {}),
          ...(core ? { coreName: core.name, coreScope: prev.coreScope ?? 'self' } : {}),
          weapon: weapon ? ascensionLines(weapon, ctx) : prev.weapon ?? empty,
          core: core ? ascensionLines(core, ctx) : prev.core ?? empty,
        };
        notes.push(`stamps (${[weapon && `weapon "${weapon.name}"`, core && `core "${core.name}"`].filter(Boolean).join(', ')})`);
      } else {
        console.log(`FillEnglishFromAniGacha: ${slug}: AniGacha lists no exclusive stamps for "${kit.longName}" yet.`);
      }
    }

    const rec = parseRecommendedSet(html);
    if (rec) {
      const setId = slugifySet(rec.setName);
      let set = sets.get(setId);
      if (!set || !set.ownerSlug) {
        const setsHtml = await fetchPage(`${BASE_URL}/set-stamps/`);
        const card = parseSetCard(setsHtml ?? '', rec.setName);
        if (card) {
          const next = set
            ? { ...set, ownerSlug: slug }
            : { id: card.id, name: card.name, ownerSlug: slug, placeholder: false, threePiece: { text: tidy(card.text, ctx) } };
          if (writeJson(path.join(SETS_DIR, `${card.id}.json`), next)) {
            notes.push(`stamp set "${card.name}" (StampSets/${card.id}.json)`);
            changed++;
          }
          sets.set(card.id, next);
          set = next;
        }
      }
      if (wantBest && set) {
        char.bestStamp = {
          setName: `${set.name} (3)`,
          ...(rec.mainStats ? { mainStats: rec.mainStats } : {}),
          ...(rec.subStatPriority ? { subStatPriority: rec.subStatPriority } : {}),
          // AniGacha's own note is often unfinished ("More Sub Stats will be
          // updated soon"), so only the source is named here.
          notes: "Recommended by AniGacha's guide.",
        };
        notes.push(`Stamp 1/2/3 recommendation (${rec.mainStats || 'set only'})`);
      }
    }

    if (notes.length && writeJson(file, ordered(char))) {
      changed++;
      console.log(`FillEnglishFromAniGacha: ${slug}: ${DRY_RUN ? 'would fill' : 'filled'} ${notes.join('; ')}.`);
    }
  }

  console.log(`FillEnglishFromAniGacha: ${changed} file(s) ${DRY_RUN ? 'would change' : 'changed'}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
