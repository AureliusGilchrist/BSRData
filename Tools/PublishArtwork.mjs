#!/usr/bin/env node
/**
 * PublishArtwork — unpack a zip of artwork from a link into Artwork/, ready
 * for `SyncMedia.mjs push`. It's the middle step of the "Publish artwork"
 * button (.github/workflows/PublishArtwork.yml), which lets anyone with write
 * access to this repo add art, 3D models or voice lines without a Cloudflare
 * key of their own.
 *
 *   node PublishArtwork.mjs <link>                 a zip of character folders
 *   node PublishArtwork.mjs <link> --character starrk   one character's files, loose
 *   node PublishArtwork.mjs --file some.zip [...]  a zip on this computer instead
 *   … --dry-run                                    only report
 *
 * THE ZIP. Each character's files go in a folder named after its slug, named
 * by role (art.png, portrait.png, boundary-1.png, skill-basic.png … — the
 * list is at the top of LinkMedia.mjs):
 *
 *   starrk/art.png
 *   starrk/boundary-1.png
 *   aizen/skin-3.webp
 *
 * The game's own file names work too, straight out of its archive
 * (stark-resurreccion/ui_pic_hero_xyhd_1450_h.png, …): each is kept, and
 * gets a copy under its role name when the folder has none (the list is in
 * Lib/GameArt.mjs). The "name #123456.png" duplicates an archive repeats are
 * skipped.
 *
 * A wrapping folder (Artwork/, Images/, or any single folder around them all)
 * is fine. For one character's files with no folder, give --character.
 * Names are lowercased and spaces become dashes ("Boundary 1.PNG" →
 * boundary-1.png). Files are added or replaced, never deleted.
 *
 * LINKS. Discord attachment links, Google Drive file links (shared as "Anyone
 * with the link"), Dropbox links and any direct https download work.
 *
 * It's careful with what it unpacks, since the zip can come from anyone with
 * a link: nothing outside Artwork/ can be written, only media file types are
 * accepted, sizes are checked against Cloudflare's limits, and if anything in
 * the zip is wrong, nothing is written at all.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { gameId, isArchiveCopy, roleCopies } from './Lib/GameArt.mjs';
import { applyRoleCopies, describePlan, planRoleCopies } from './NameArtwork.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOCAL_DIR = 'Artwork';
const USER_AGENT = 'AdnyeusArchive-PublishArtwork/1.0';

const MAX_ZIP_BYTES = 1024 * 1024 * 1024; // 1 GiB download
const MAX_FILE_BYTES = 25 * 1024 * 1024; // Cloudflare's per-file limit
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // unpacked, as a zip-bomb guard
const MAX_FILES = 5000;

const ALLOWED_EXTS = new Set([
  // images
  '.png', '.webp', '.jpg', '.jpeg', '.gif', '.avif', '.svg',
  // 3D models and their textures
  '.glb', '.gltf', '.bin', '.ktx2', '.fbx', '.obj', '.mtl',
  // audio and video
  '.ogg', '.mp3', '.wav', '.m4a', '.opus', '.flac', '.webm', '.mp4',
]);
/** OS and editor clutter, skipped silently. */
const JUNK = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);
const FOLDER_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|_shared)$/;
const PART_RE = /^[a-z0-9_][a-z0-9._-]*$/;

class UserError extends Error {}

/* -------------------------------------------------------------------------- */
/* Getting the zip                                                             */
/* -------------------------------------------------------------------------- */

/** Turn a sharing link into one that downloads the file itself. */
function directLink(input) {
  let u;
  try {
    u = new URL(String(input).trim());
  } catch {
    throw new UserError(`That isn't a web link: ${input}`);
  }
  if (u.protocol !== 'https:') throw new UserError('The link must start with https://');
  const host = u.hostname.toLowerCase();
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    if (u.pathname.includes('/folders/')) {
      throw new UserError("That's a Google Drive folder. Zip the files, upload the zip, and share the zip's link.");
    }
    const id = u.pathname.match(/\/d\/([\w-]+)/)?.[1] || u.searchParams.get('id');
    if (!id) throw new UserError("Couldn't find the file in that Google Drive link. Use the zip's Share → Copy link.");
    return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
  }
  if (host === 'dropbox.com' || host.endsWith('.dropbox.com')) {
    u.searchParams.set('dl', '1');
    return u.href;
  }
  return u.href;
}

async function download(link) {
  const url = directLink(link);
  let res;
  try {
    res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' });
  } catch (err) {
    throw new UserError(`Couldn't download the link: ${err.cause?.code || err.message}`);
  }
  if (!res.ok) {
    throw new UserError(
      `Downloading the link failed (HTTP ${res.status}). Discord links expire after about a day; Google Drive files must be shared as "Anyone with the link".`,
    );
  }
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_ZIP_BYTES) throw new UserError(`The zip is ${mb(declared)}; the limit is ${mb(MAX_ZIP_BYTES)}. Split it up.`);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > MAX_ZIP_BYTES) throw new UserError(`The zip is over ${mb(MAX_ZIP_BYTES)}. Split it up.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/* -------------------------------------------------------------------------- */
/* Reading the zip (stored and deflated entries, ZIP64 included)               */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 =
  zlib.crc32 ||
  ((buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  });

function readZip(buf) {
  const bad = (why) => new UserError(`That file isn't a readable zip (${why}). Make a normal .zip (Windows: right-click → Send to → Compressed folder).`);
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    if (/^\s*</.test(buf.subarray(0, 64).toString('latin1'))) {
      throw new UserError(
        'The link opened a web page, not the zip. Make sure it points at the .zip file itself and is shared publicly ("Anyone with the link").',
      );
    }
    throw bad('it doesn\'t start like a zip');
  }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('no end-of-archive record; was it cut off?');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) throw bad('missing ZIP64 locator');
    const z64 = Number(buf.readBigUInt64LE(loc + 8));
    if (z64 + 56 > buf.length || buf.readUInt32LE(z64) !== 0x06064b50) throw bad('bad ZIP64 record');
    count = Number(buf.readBigUInt64LE(z64 + 32));
    cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
  }
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad('damaged file list');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let compSize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const madeBy = buf.readUInt16LE(p + 4) >> 8;
    const external = buf.readUInt32LE(p + 38);
    let localOffset = buf.readUInt32LE(p + 42);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    const name = flags & 0x800 ? nameBytes.toString('utf8') : nameBytes.toString('latin1');
    for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; ) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = Number(buf.readBigUInt64LE(q))), (q += 8);
        if (compSize === 0xffffffff) (compSize = Number(buf.readBigUInt64LE(q))), (q += 8);
        if (localOffset === 0xffffffff) localOffset = Number(buf.readBigUInt64LE(q));
      }
      e += 4 + len;
    }
    const unixMode = madeBy === 3 ? external >>> 16 : 0;
    entries.push({ name, flags, method, crc, compSize, size, localOffset, symlink: (unixMode & 0o170000) === 0o120000 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entryData(buf, e) {
  const o = e.localOffset;
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) throw new UserError(`The zip is damaged at ${e.name}.`);
  const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
  const packed = buf.subarray(start, start + e.compSize);
  if (packed.length !== e.compSize) throw new UserError(`The zip is cut off at ${e.name}.`);
  let data;
  if (e.method === 0) data = packed;
  else if (e.method === 8) {
    try {
      data = zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, e.size) });
    } catch {
      throw new UserError(`${e.name} in the zip is damaged or bigger than it says.`);
    }
  } else {
    throw new UserError(`${e.name} uses a compression this can't read. Make a normal .zip (Windows: Send to → Compressed folder; 7-Zip: format zip, method Deflate).`);
  }
  if (data.length !== e.size || crc32(data) !== e.crc) throw new UserError(`${e.name} in the zip is damaged (checksum mismatch).`);
  return data;
}

/* -------------------------------------------------------------------------- */
/* Where each file goes                                                        */
/* -------------------------------------------------------------------------- */

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const md5 = (data) => createHash('md5').update(data).digest('hex');

/** Slugs that already mean something: character files and artwork folders. */
function knownSlugs() {
  const slugs = new Set();
  const chars = join(ROOT, 'Characters');
  if (existsSync(chars)) {
    for (const f of readdirSync(chars)) if (f.endsWith('.json') && f !== '!index.json') slugs.add(f.slice(0, -5));
  }
  if (existsSync(join(ROOT, LOCAL_DIR))) for (const d of readdirSync(join(ROOT, LOCAL_DIR))) slugs.add(d);
  return slugs;
}

/** Validate every entry and work out its path under Artwork/. Throws a list of problems. */
function plan(entries, character) {
  const problems = [];
  const renamed = [];
  const duplicates = [];
  let files = [];
  for (const e of entries) {
    const rawName = e.name.replace(/\\/g, '/');
    if (rawName.endsWith('/')) continue; // a folder entry
    const rawParts = rawName.split('/');
    // Checked before skipping dotfiles, so "../x" is refused rather than skipped.
    if (rawName.startsWith('/') || /^[a-z]:/i.test(rawName) || rawParts.some((x) => x === '' || x === '.' || x === '..')) {
      problems.push(`${e.name}: not a plain path inside the zip`);
      continue;
    }
    if (rawParts[0] === '__MACOSX' || rawParts.some((x) => x.startsWith('.')) || JUNK.has(rawParts.at(-1).toLowerCase())) continue;
    // "ui_pic_mingzhuo_1450_h #560710.png": a game archive's repeat of a file it also has.
    if (isArchiveCopy(rawParts.at(-1))) {
      duplicates.push(rawName);
      continue;
    }
    if (e.flags & 1) {
      problems.push(`${e.name}: password-protected zips aren't supported`);
      continue;
    }
    if (e.symlink) {
      problems.push(`${e.name}: is a link, not a file`);
      continue;
    }
    const parts = rawParts.map((x) => x.trim().toLowerCase().replace(/\s+/g, '-'));
    if (parts.join('/') !== rawParts.join('/')) renamed.push(`${rawName} → ${parts.join('/')}`);
    files.push({ entry: e, parts });
  }
  if (!files.length && !problems.length) throw new UserError('The zip has no files in it.');

  // Peel off wrapping folders: Artwork/ or Images/, any single folder that
  // holds everything one level down, or (with --character) the folder of the
  // character's own files.
  for (;;) {
    const tops = new Set(files.map((f) => f.parts[0]));
    if (tops.size !== 1 || !files.every((f) => f.parts.length >= 2)) break;
    const [top] = tops;
    const wrapper = top === 'artwork' || top === 'images' || files.every((f) => f.parts.length >= 3);
    if (!wrapper && !character) break;
    if (!wrapper && character && top !== character && knownSlugs().has(top)) {
      throw new UserError(`The zip's files are in a folder for "${top}", but the character box says "${character}". Fix one of them.`);
    }
    files = files.map((f) => ({ ...f, parts: f.parts.slice(1) }));
  }

  if (character) {
    const tops = [...new Set(files.map((f) => f.parts[0]))];
    if (tops.length > 1 && files.every((f) => f.parts.length > 1)) {
      throw new UserError(
        `The zip has several folders (${tops.slice(0, 4).join(', ')}). Leave the character box empty, or zip one character's files.`,
      );
    }
    files = files.map((f) => ({ ...f, parts: [character, ...f.parts] }));
  }

  const seen = new Map();
  let total = 0;
  for (const f of files) {
    const path = f.parts.join('/');
    const ext = extname(path);
    if (f.parts.length < 2) {
      problems.push(
        `${path}: loose file at the top of the zip. Put it in a folder named after the character's slug (e.g. starrk/${path}), or fill in the character box.`,
      );
      continue;
    }
    if (!FOLDER_RE.test(f.parts[0])) problems.push(`${path}: "${f.parts[0]}" isn't a slug (lowercase letters, digits and dashes, like ichigo-bankai)`);
    else if (!f.parts.every((x) => PART_RE.test(x))) problems.push(`${path}: use only letters, digits, dashes, dots and underscores in names`);
    else if (!ALLOWED_EXTS.has(ext)) problems.push(`${path}: ${ext || 'no extension'} isn't an accepted file type (${[...ALLOWED_EXTS].join(' ')})`);
    if (f.entry.size > MAX_FILE_BYTES) problems.push(`${path}: ${mb(f.entry.size)} is over Cloudflare's 25 MiB per-file limit (compress it)`);
    if (seen.has(path)) problems.push(`${path}: in the zip twice (${seen.get(path)} and ${f.entry.name})`);
    seen.set(path, f.entry.name);
    total += f.entry.size;
  }
  if (files.length > MAX_FILES) problems.push(`${files.length} files is more than ${MAX_FILES} in one go; split the zip`);
  if (total > MAX_TOTAL_BYTES) problems.push(`the zip unpacks to ${mb(total)}, over ${mb(MAX_TOTAL_BYTES)}; split it`);
  if (problems.length) {
    throw new UserError(`Nothing was published — the zip has ${problems.length} problem(s):\n${problems.map((x) => `  • ${x}`).join('\n')}`);
  }
  return { files, renamed, duplicates };
}

/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  const opts = { link: null, file: null, character: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--character') opts.character = (argv[++i] ?? '').trim().toLowerCase();
    else if (a === '--file') opts.file = argv[++i];
    else if (!a.startsWith('--') && !opts.link) opts.link = a;
    else throw new UserError(`Unknown argument: ${a}`);
  }
  if (!opts.link === !opts.file) throw new UserError('Usage: node PublishArtwork.mjs <link> [--character <slug>] [--dry-run]   (or --file <zip>)');
  if (opts.character && !FOLDER_RE.test(opts.character)) {
    throw new UserError(`"${opts.character}" isn't a slug: lowercase letters, digits and dashes, like ichigo-bankai.`);
  }
  return opts;
}

/**
 * The role-named copies a real run would make: for each folder, from what it
 * would hold once the zip is unpacked (its files now plus the zip's).
 */
function dryRunCopies(folders, out) {
  const copies = [];
  for (const folder of folders) {
    const dir = join(ROOT, LOCAL_DIR, folder);
    const names = new Set(existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : []);
    for (const { path } of out) {
      const parts = path.split('/');
      if (parts.length === 2 && parts[0] === folder) names.add(parts[1]);
    }
    const id = gameId([...names]);
    for (const c of roleCopies([...names]).copies) {
      copies.push({ folder, from: join(dir, c.from), to: join(dir, c.to), role: c.role, id, fromName: c.from, toName: c.to });
    }
  }
  return copies;
}

function summarize(lines) {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const zip = opts.file ? readFileSync(opts.file) : await download(opts.link);
  console.log(`Got the zip: ${mb(zip.length)}`);
  const { files, renamed, duplicates } = plan(readZip(zip), opts.character);

  // Unpack everything (checking every checksum) before writing anything.
  const out = files.map((f) => ({ path: f.parts.join('/'), data: entryData(zip, f.entry) }));
  const added = [];
  const replaced = [];
  let unchanged = 0;
  for (const { path, data } of out) {
    const dest = join(ROOT, LOCAL_DIR, ...path.split('/'));
    if (!existsSync(dest)) added.push(path);
    else if (md5(readFileSync(dest)) !== md5(data)) replaced.push(path);
    else unchanged++;
  }
  if (!opts.dryRun) {
    for (const { path, data } of out) {
      const dest = join(ROOT, LOCAL_DIR, ...path.split('/'));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    }
  }

  const folders = [...new Set(out.map((o) => o.path.split('/')[0]))].sort();
  // The game's file names: add a role-named copy of each (art.png for
  // ui_pic_hero_xyhd_<n>_h.png, …) where the folder has none.
  const copies = opts.dryRun ? dryRunCopies(folders, out) : planRoleCopies(join(ROOT, LOCAL_DIR), folders).plan;
  if (!opts.dryRun) applyRoleCopies(copies);
  const lines = [
    `### Artwork from the zip${opts.dryRun ? ' (dry run — nothing written)' : ''}`,
    '',
    `${added.length} new, ${replaced.length} replaced, ${unchanged} already the same — in ${folders.join(', ')}.`,
  ];
  if (added.length) lines.push('', '**New:**', ...added.map((p) => `- ${p}`));
  if (replaced.length) lines.push('', '**Replaced:**', ...replaced.map((p) => `- ${p}`));
  if (renamed.length) lines.push('', '**Renamed to the naming rules:**', ...renamed.map((r) => `- ${r}`));
  if (copies.length) {
    lines.push('', `**Role-named copies of the game's files** (the game's names are kept too):`, ...describePlan(copies).map((l) => `- ${l}`));
  }
  if (duplicates.length) lines.push('', `**Skipped, archive duplicates:** ${duplicates.join(', ')}`);
  const characters = join(ROOT, 'Characters');
  const hasFile = (slug) => existsSync(join(characters, `${slug}.json`));
  const fresh = folders.filter((f) => !f.startsWith('_') && !['bonds', 'sets'].includes(f) && !hasFile(f));
  if (fresh.length) {
    lines.push(
      '',
      `**No character file yet:** ${fresh.join(', ')} — one is started automatically once the folder has an art.* file (or the game's ui_pic_hero_xyhd_<number>_h.*).`,
    );
  }
  summarize(lines);
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof UserError) {
    summarize([`### Artwork not published`, '', err.message]);
  } else {
    console.error(err);
  }
  process.exitCode = 1;
}
