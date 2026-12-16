// Scrapes official Set Stamp I/II/III artwork from anigacha.com into
// BSRData/Artwork/sets/<set-id>-{1,2,3}.webp.
//
// Off unless run with --images: artwork now comes from the media site (see
// "Media hosting" in README.md), not from scraping. As a one-off, run
// `node ScrapeSetStamps.mjs --images`, then publish with SyncMedia.mjs push.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_URL = 'https://anigacha.com/bleach-soul-resonance/set-stamps/';
const OUT_DIR = path.join(__dirname, '..', 'Artwork', 'sets');
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; BSRDataScraper/1.0)' };

async function main() {
  if (!process.argv.includes('--images')) {
    console.log('ScrapeSetStamps: off — artwork comes from the media site now. Run with --images to download set stamps into Artwork/sets.');
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const res = await fetch(PAGE_URL, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${PAGE_URL}: HTTP ${res.status}`);
  }
  const html = await res.text();
  const matches = html.match(/https:\/\/img\.anigacha\.com\/bleach-soul-resonance\/set\/[^"'\s>]+\.webp/g) ?? [];
  const urls = [...new Set(matches)].sort();
  if (urls.length === 0) {
    console.warn('ScrapeSetStamps: no set stamp image URLs found.');
    return;
  }

  let downloaded = 0;
  let skipped = 0;
  for (const url of urls) {
    const filename = path.basename(url);
    const outPath = path.join(OUT_DIR, filename);
    const imgRes = await fetch(url, { headers: HEADERS });
    if (!imgRes.ok) {
      console.warn(`ScrapeSetStamps: skipped ${filename} (HTTP ${imgRes.status})`);
      continue;
    }
    const buf = Buffer.from(await imgRes.arrayBuffer());
    const existingSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : -1;
    if (existingSize === buf.length) {
      skipped++;
      continue;
    }
    fs.writeFileSync(outPath, buf);
    downloaded++;
  }
  console.log(`ScrapeSetStamps: ${urls.length} image(s) checked (${downloaded} updated, ${skipped} up-to-date)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
