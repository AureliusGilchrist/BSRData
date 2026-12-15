// Auto-discovers and scrapes Bleach: Soul Resonance Set Stamps, Characters,
// Skills, Weapon Stamps, Core Stamps, and Artwork from anigacha.com.
// Runs automatically inside Build.ps1 whenever -SkipScrape is NOT set.
// Strictly additive for characters: existing curated character JSONs are never overwritten.
//
// Text only: it no longer downloads images. Artwork is published to the media
// site (see "Media hosting" in README.md) and LinkMedia.mjs fills character
// image paths from it. New characters get blank art / stamp art for LinkMedia
// to fill; bonds, set stamps and auto-created banners keep their conventional
// /Images/... paths, which work once those files are published. Pass --images
// to download into Artwork/ as a one-off, the way it used to.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = 'https://anigacha.com/bleach-soul-resonance';
const CHARS_DIR = path.join(__dirname, 'Characters');
const BANNERS_DIR = path.join(__dirname, 'Banners');
const SETS_DIR = path.join(__dirname, 'StampSets');
const IMAGES_DIR = path.join(__dirname, 'Artwork'); // served at /Images/ on the site
const DOWNLOAD_IMAGES = process.argv.includes('--images');
const BONDS_FILE = path.join(__dirname, 'Data', 'Bonds.json');
const WEB_BONDS_FILE = path.join(__dirname, '..', 'Web', 'Source', 'Data', 'Bonds.json');
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; BSRDataScraper/2.0)' };

function decodeHtml(s) {
  return String(s || '')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

async function downloadIfChanged(url, outPath) {
  if (!url || !DOWNLOAD_IMAGES) return false;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  try {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    const existingSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : -1;
    if (existingSize === buf.length) return false;
    fs.writeFileSync(outPath, buf);
    return true;
  } catch {
    return false;
  }
}

function collectExistingCharacters() {
  const bySlug = new Map();
  const byNormName = new Map();
  if (!fs.existsSync(CHARS_DIR)) return { bySlug, byNormName };
  for (const entry of fs.readdirSync(CHARS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(CHARS_DIR, entry.name);
    for (const file of fs.readdirSync(sub)) {
      if (!file.endsWith('.json')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(sub, file), 'utf8').replace(/^\uFEFF/, ''));
        if (j.slug) {
          bySlug.set(j.slug, j);
          if (j.name) byNormName.set(normName(j.name), j.slug);
        }
      } catch {
        // ignore invalid JSON
      }
    }
  }
  return { bySlug, byNormName };
}

async function scrapeSetStamps() {
  const setsOutDir = path.join(IMAGES_DIR, 'sets');
  if (DOWNLOAD_IMAGES) fs.mkdirSync(setsOutDir, { recursive: true });
  fs.mkdirSync(SETS_DIR, { recursive: true });

  const html = await fetchText(`${BASE_URL}/set-stamps/`);
  const imgMatches = html.match(/https:\/\/img\.anigacha\.com\/bleach-soul-resonance\/set\/[^"'\s>]+\.webp/g) ?? [];
  const imgUrls = [...new Set(imgMatches)].sort();

  let imgUpdated = 0;
  for (const url of imgUrls) {
    const filename = path.basename(url);
    if (await downloadIfChanged(url, path.join(setsOutDir, filename))) imgUpdated++;
  }

  // Parse set blocks to auto-create any brand-new StampSets/*.json
  const setCards = html.split(/<article\b/i).slice(1);
  let setsCreated = 0;
  for (const block of setCards) {
    const idMatch = block.match(/\/set\/([a-z0-9-]+)-1\.webp/i);
    if (!idMatch) continue;
    const id = idMatch[1];
    const jsonPath = path.join(SETS_DIR, `${id}.json`);
    if (fs.existsSync(jsonPath)) continue;

    const nameMatch = block.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i);
    const name = nameMatch ? stripTags(nameMatch[1]) : id;
    const twoMatch = block.match(/2-Piece Effect([\s\S]*?)(?:3-Piece Effect|<\/article>)/i);
    const threeMatch = block.match(/3-Piece Effect([\s\S]*?)(?:<\/article>|<div[^>]+class="[^"]*set-pieces)/i);
    const twoText = twoMatch ? stripTags(twoMatch[1]) : '';
    const threeText = threeMatch ? stripTags(threeMatch[1]) : '';
    const combined = [twoText, threeText].filter(Boolean).join(' ').trim();
    if (!combined) continue;

    fs.writeFileSync(
      jsonPath,
      JSON.stringify({ id, name, ownerSlug: '', placeholder: false, threePiece: { text: combined } }, null, 2) + '\n',
      'utf8',
    );
    setsCreated++;
  }

  console.log(`ScrapeAniGacha [Sets]: ${imgUrls.length} icon(s) checked (${imgUpdated} updated), ${setsCreated} new set(s) created`);
}

// Just the article: the site menu also says "Core Stamps", "Set Stamps", etc.,
// and its links were once saved as a character's stamp effects.
function pageContent(html) {
  const main = html.match(/<main\b[\s\S]*<\/main>/i)?.[0] ?? html;
  return main.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');
}

function parseCharacterPage(pageHtml, aniSlug, fallbackMeta) {
  const html = pageContent(pageHtml);
  const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const name = (titleMatch ? stripTags(titleMatch[1]) : '') || fallbackMeta.name || aniSlug;

  // Map role & damageType from metadata or page text
  const roleMap = { assault: 'Assault', tactic: 'Tactician', support: 'Support' }; // the site's labels
  const role = roleMap[(fallbackMeta.cls || '').toLowerCase()] || 'Assault';
  const dtRaw = (fallbackMeta.type || 'slash').toLowerCase();
  const damageType = dtRaw.charAt(0).toUpperCase() + dtRaw.slice(1);
  const rarity = fallbackMeta.rarity || 'SSR';

  // Extract main art URL
  const artMatch = html.match(new RegExp(`https://img\\.anigacha\\.com/bleach-soul-resonance/characters/${aniSlug}[^"'\\s>]*\\.webp`, 'i'));

  // The recommended stamp cards. The first in each group is the character's own.
  // Matched by their group, not by the words "Core Stamp", which the menu and
  // the review text use too.
  const stampGroup = (label) =>
    html.match(new RegExp(`aria-label="${label} stamps"([\\s\\S]*?)(?=class="stamp-group"|</section>|$)`, 'i'))?.[1] || '';
  const weaponBlock = stampGroup('Weapon');
  const coreBlock = stampGroup('Core');

  const stampName = (block) => block.match(/class="stamp-name"[^>]*>([\s\S]*?)<\/span>/i);
  const weaponNameMatch = stampName(weaponBlock);
  const coreNameMatch = stampName(coreBlock);
  const weaponImgMatch = weaponBlock.match(/https:\/\/img\.anigacha\.com\/bleach-soul-resonance\/[^"'\s>]+\.webp/i);
  const coreImgMatch = coreBlock.match(/https:\/\/img\.anigacha\.com\/bleach-soul-resonance\/[^"'\s>]+\.webp/i);

  const extractBullets = (block) => {
    const items = [...block.matchAll(/<li[^>]*>([\s\S]*?)<\/li>|<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => stripTags(m[1] || m[2]))
      .filter((t) => t.length > 8 && !/^Ascension\s*\d/i.test(t));
    return items.slice(0, 6);
  };

  const wLines = extractBullets(weaponBlock);
  const cLines = extractBullets(coreBlock);

  // Extract skills
  const skillsSection = html.match(/<h2[^>]*>\s*Skills[\s\S]*?(?=<h2[^>]*>|$)/i)?.[0] || '';
  const skillCards = skillsSection.split(/<article\b|<div[^>]+class="[^"]*skill-card/i).slice(1);
  const skills = [];
  for (const sc of skillCards) {
    const sName = stripTags(sc.match(/<h[34][^>]*>([\s\S]*?)<\/h[34]>/i)?.[1] || '');
    if (!sName) continue;
    const sKind = stripTags(sc.match(/class="[^"]*(?:badge|tag|kind)[^"]*"[^>]*>([\s\S]*?)<\//i)?.[1] || '') || 'Skill';
    const sDesc = stripTags(sc.replace(/<h[34][^>]*>[\s\S]*?<\/h[34]>/i, ''));
    skills.push({ name: sName, kind: sKind, description: sDesc });
  }

  // Extract recommended bonds (if present)
  const bondsSection = html.match(/<h2[^>]*>\s*Recommended Bonds[\s\S]*?(?=<h2[^>]*>|$)/i)?.[0] || '';
  const bondNames = [...bondsSection.matchAll(/<span[^>]*class="[^"]*bond-name[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);

  return {
    name,
    rarity,
    role,
    damageType,
    artUrl: artMatch?.[0],
    weaponImgUrl: weaponImgMatch?.[0],
    coreImgUrl: coreImgMatch?.[0],
    bondNames,
    record: {
      slug: aniSlug,
      name,
      rarity,
      role,
      damageType,
      art: artMatch && DOWNLOAD_IMAGES ? `/Images/${aniSlug}/art.png` : '',
      stats: {
        hp: rarity === 'SR' ? '1426' : '1623',
        atk: rarity === 'SR' ? '284' : '335',
        def: rarity === 'SR' ? '296' : '327',
        critRate: '5%',
        critDamage: '50%',
      },
      skills,
      corePassives: [],
      boundaries: [],
      // The site's build page reads bondPriority.length, so it must exist.
      bondPriority: [],
      stamps: {
        weaponName: weaponNameMatch ? stripTags(weaponNameMatch[1]) : `${name} Weapon`,
        coreName: coreNameMatch ? stripTags(coreNameMatch[1]) : `${name} Core`,
        weaponArt: weaponImgMatch && DOWNLOAD_IMAGES ? `/Images/${aniSlug}/weapon-stamp.png` : undefined,
        coreArt: coreImgMatch && DOWNLOAD_IMAGES ? `/Images/${aniSlug}/core-stamp.png` : undefined,
        weapon: {
          ascend1: wLines,
          ascend2: wLines,
          ascend3: wLines,
          ascend4: wLines,
          ascend5: wLines,
        },
        core: {
          ascend1: cLines,
          ascend2: cLines,
          ascend3: cLines,
          ascend4: cLines,
          ascend5: cLines,
        },
      },
    },
  };
}

const ANI_SLUG_ALIASES = new Map([
  ['grimmjow-resurreccion', 'grimmjow-pantera'],
  ['mayuri-kurotsuchi', 'mayuri'],
  ['stark', 'starrk'],
  ['ichigo-kurosaki-full-hollowfication', 'ichigo-vasto-lorde'],
  ['ichigo-kurosaki-dual-zangetsu', 'ichigo-ts'],
  ['kisuke-urahara-bankai', 'kisuke-bankai'],
  ['kensei-muguruma', 'kensei-bankai'],
  ['uryu-ishida-vollstandig', 'uryu-vollstandig'],
]);

async function scrapeNewCharacters(bondMap = new Map()) {
  const { bySlug, byNormName } = collectExistingCharacters();
  const listHtml = await fetchText(`${BASE_URL}/characters/`);
  const cards = listHtml.split(/<article\b/i).slice(1);

  let found = 0;
  let created = 0;
  const year = String(new Date().getFullYear());
  const yearDir = path.join(CHARS_DIR, year);

  for (const card of cards) {
    const hrefMatch = card.match(/href="\/bleach-soul-resonance\/characters\/([a-z0-9-]+)"/i);
    if (!hrefMatch) continue;
    found++;
    const aniSlug = hrefMatch[1];
    const mappedSlug = ANI_SLUG_ALIASES.get(aniSlug) || aniSlug;
    const meta = {
      rarity: card.match(/data-rarity="([^"]+)"/i)?.[1] || 'SSR',
      name: card.match(/data-name="([^"]+)"/i)?.[1] || aniSlug,
      cls: card.match(/data-class="([^"]+)"/i)?.[1] || 'assault',
      type: card.match(/data-type="([^"]+)"/i)?.[1] || 'slash',
    };

    const nn = normName(meta.name);
    if (bySlug.has(aniSlug) || bySlug.has(mappedSlug) || byNormName.has(nn)) {
      continue;
    }

    try {
      const charHtml = await fetchText(`${BASE_URL}/characters/${aniSlug}`);
      const parsed = parseCharacterPage(charHtml, aniSlug, meta);
      if (byNormName.has(normName(parsed.name))) continue;

      if (parsed.bondNames?.length) {
        parsed.record.bondPriority = parsed.bondNames.map((bName) => ({
          name: bName,
          description: bondMap.get(bName.toLowerCase())?.effect ?? '',
        }));
      }

      const imgDir = path.join(IMAGES_DIR, aniSlug);
      if (parsed.artUrl) await downloadIfChanged(parsed.artUrl, path.join(imgDir, 'art.png'));
      if (parsed.weaponImgUrl) await downloadIfChanged(parsed.weaponImgUrl, path.join(imgDir, 'weapon-stamp.png'));
      if (parsed.coreImgUrl) await downloadIfChanged(parsed.coreImgUrl, path.join(imgDir, 'core-stamp.png'));

      fs.mkdirSync(yearDir, { recursive: true });
      fs.writeFileSync(path.join(yearDir, `${aniSlug}.json`), JSON.stringify(parsed.record, null, 2) + '\n', 'utf8');

      // Automatically create an upcoming banner entry for newly scraped units
      const bannerYearDir = path.join(BANNERS_DIR, String(year));
      const bannerSlug = `${aniSlug}-rate-up`;
      const bannerPath = path.join(bannerYearDir, `${bannerSlug}.json`);
      if (!fs.existsSync(bannerPath)) {
        fs.mkdirSync(bannerYearDir, { recursive: true });
        const bannerRecord = {
          slug: bannerSlug,
          year: Number(year),
          name: `${parsed.name} Rate-Up`,
          slugs: [aniSlug],
          note: 'Auto-discovered from anigacha',
          image: `/Images/${aniSlug}/art.png`,
        };
        fs.writeFileSync(bannerPath, JSON.stringify(bannerRecord, null, 2) + '\n', 'utf8');
        console.log(`ScrapeAniGacha [Banners]: added ${bannerSlug}.json`);
      }

      created++;
      console.log(`ScrapeAniGacha [Characters]: added new character ${parsed.name} (${aniSlug})`);
    } catch (err) {
      console.warn(`ScrapeAniGacha [Characters]: failed ${aniSlug}: ${err.message}`);
    }
  }

  console.log(`ScrapeAniGacha [Characters]: ${found} listed on anigacha (${created} new character(s) added)`);
}

async function scrapeBonds() {
  const html = await fetchText(`${BASE_URL}/bonds/`);
  const rows = html.split(/<article\b[^>]*class="[^"]*bond-row[^"]*"/i).slice(1);
  const bonds = [];
  const bondsImgDir = path.join(IMAGES_DIR, 'bonds');

  for (const row of rows) {
    const imgMatch = row.match(/src="(https:\/\/img\.anigacha\.com\/bleach-soul-resonance\/bonds\/([a-z0-9-]+)\.webp)"/i);
    const nameMatch = row.match(/<h3[^>]*class="[^"]*bond-name[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const effectMatch = row.match(/<p[^>]*class="[^"]*bond-effect[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    if (!nameMatch) continue;

    const name = stripTags(nameMatch[1]);
    const effect = effectMatch ? stripTags(effectMatch[1]) : '';
    const id = imgMatch ? imgMatch[2] : slugify(name);
    const rarity = /\bSSR\b/i.test(name) ? 'SSR' : /\bSR\b/i.test(name) ? 'SR' : 'R';
    const localRel = imgMatch ? `/Images/bonds/${id}.webp` : undefined;

    if (imgMatch) {
      await downloadIfChanged(imgMatch[1], path.join(bondsImgDir, `${id}.webp`));
    }

    bonds.push({
      id,
      name,
      rarity,
      effect,
      ...(localRel ? { image: localRel } : {}),
    });
  }

  if (bonds.length > 0) {
    const payload = {
      note: 'GENERATED by BSRData/ScrapeAniGacha.mjs from anigacha.com/bleach-soul-resonance/bonds/',
      bonds,
    };
    fs.mkdirSync(path.dirname(BONDS_FILE), { recursive: true });
    fs.mkdirSync(path.dirname(WEB_BONDS_FILE), { recursive: true });
    const json = `${JSON.stringify(payload, null, 2)}\n`;
    fs.writeFileSync(BONDS_FILE, json, 'utf8');
    fs.writeFileSync(WEB_BONDS_FILE, json, 'utf8');
    console.log(`ScrapeAniGacha [Bonds]: scraped ${bonds.length} bond(s)`);
  }

  return new Map(bonds.map((b) => [b.name.toLowerCase(), b]));
}

async function main() {
  const bondMap = await scrapeBonds().catch((err) => {
    console.warn(`ScrapeAniGacha [Bonds]: ${err.message}`);
    return new Map();
  });
  await scrapeSetStamps();
  await scrapeNewCharacters(bondMap);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
