#!/usr/bin/env node
/**
 * SyncMedia — publish the Artwork folder (art now; 3D models, voice lines and
 * audio later) to the Cloudflare Worker the site serves it from, instead of
 * keeping it in git.
 *
 *   node --env-file=.cloudflare.env SyncMedia.mjs push   publish new + changed files
 *   node SyncMedia.mjs pull                              download files missing locally
 *
 *   push --dry-run        only report what would change
 *   push --allow-deletes  publish even though some live files have no local copy
 *   push --stage-only=DIR build the folder that would be published, don't publish
 *
 * Other people publish with the "Publish artwork" button on GitHub instead
 * (PublishArtwork.mjs), which needs no key on their side.
 *
 * The media site is an assets-only Worker ("adnyeus-media") on workers.dev:
 * no DNS, no bucket, and Cloudflare serves static-asset requests free and
 * without a request limit. Artwork/ holds one folder per character slug (plus
 * _shared, bonds and sets) and is served under /Images/, so
 * Artwork/aizen/art.png is at <MEDIA_URL>/Images/aizen/art.png — the same
 * "/Images/…" path the character JSON stores. After a publish, the site's
 * build runs LinkMedia.mjs to fill each character's image paths from it, in
 * its own copy of the data (nothing is committed).
 *
 * GAME NAMES. Art can arrive under the game's own file names
 * (ui_pic_hero_xyhd_1450_h.png, …; see Lib/GameArt.mjs). Before it compares
 * anything, push gives each one a copy under its role name (art.png, …) when
 * the folder has none, so both names are published (NameArtwork.mjs; with
 * --dry-run the copies are only listed). The "name #123456.png" duplicates a
 * game archive adds are left out.
 *
 * HOW A PUBLISH WORKS. Every deploy REPLACES the whole site with the folder it
 * uploads, so a push publishes all local media, not just the changes (Wrangler
 * only transfers files Cloudflare doesn't already have). That makes a partial
 * local copy dangerous: it would delete everything it lacks. So the live site
 * carries media-manifest.json — every file's path, size and MD5 — and push
 * refuses to publish when a live file is missing locally (run `pull` first).
 * The same manifest lets `pull` restore a fresh clone, or a CI runner, with no
 * credentials at all: it's all public.
 *
 * Credentials (push only, and only when there's something to publish):
 *   CLOUDFLARE_API_TOKEN   an API token made from the "Edit Cloudflare Workers"
 *                          template. Locally from the git-ignored
 *                          .cloudflare.env; in Actions from a repo secret.
 *   CLOUDFLARE_ACCOUNT_ID  optional locally (Wrangler finds it), set in Actions.
 *
 * No dependencies; Wrangler is fetched with npx when a publish runs.
 * Needs Node 20.6+ (for --env-file).
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isArchiveCopy } from './Lib/GameArt.mjs';
import { applyRoleCopies, describePlan, planRoleCopies } from './NameArtwork.mjs';

/** The BSRData folder (this script lives in its Tools/). */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The Worker's name, and the address it's served at. */
const WORKER_NAME = 'adnyeus-media';
const DEFAULT_MEDIA_URL = 'https://adnyeus-media.adnyeus-archive.workers.dev';

/**
 * The local folder, and the path it's served under. /Images/ is one of the
 * MEDIA_ROOTS the site's Web/Source/Lib/Data.ts sends to the media site.
 */
const LOCAL_DIR = 'Artwork';
const SITE_DIR = 'Images';

/** The site repo, whose "Update beta" workflow links new artwork into the beta site. */
const SITE_REPO = 'AureliusGilchrist/TheAdnyeusArchive';

const MANIFEST = 'media-manifest.json';

/** Junk that OSes and editors drop into folders — never published. */
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Response headers, applied by Cloudflare from this `_headers` file (which is
 * read at deploy time, never served).
 *  - CORS on everything: the build-card exporter draws art onto a canvas and
 *    3D-model loaders fetch() their files, and both need it.
 *  - Media is cached by browsers for a day. Art can change (a re-scrape, a
 *    fixed crop) and the site doesn't cache-bust media URLs, so not longer.
 *    The manifest keeps Cloudflare's default (always revalidate) so `pull`
 *    and `push` never compare against a stale copy.
 */
const HEADERS_FILE = [
  '/*',
  '  Access-Control-Allow-Origin: *',
  '  X-Content-Type-Options: nosniff',
  `/${SITE_DIR}/*`,
  '  Cache-Control: public, max-age=86400',
  '',
].join('\n');

/** Cloudflare's free-plan limits for a static-files Worker. */
const MAX_FILES = 20000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CONCURRENCY = 8;
const USER_AGENT = 'AdnyeusArchive-SyncMedia/1.0';

/* -------------------------------------------------------------------------- */
/* Manifests                                                                   */
/* -------------------------------------------------------------------------- */

const md5 = (data) => createHash('md5').update(data).digest('hex');
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Every file in Artwork/, keyed by its site path: key → { md5, size, full }. */
async function localFiles() {
  const files = new Map();
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const e of entries) {
      if (IGNORED_NAMES.has(e.name) || e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        const body = await readFile(full);
        const key = `${SITE_DIR}/${relative(join(ROOT, LOCAL_DIR), full).split(sep).join('/')}`;
        files.set(key, { md5: md5(body), size: body.length, full });
      }
    }
  }
  await walk(join(ROOT, LOCAL_DIR));
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Build the manifest document for a set of local files. */
function manifestOf(files) {
  return {
    note: 'GENERATED by BSRData/SyncMedia.mjs on every publish — the list of media files on this site.',
    files: Object.fromEntries([...files].map(([key, f]) => [key, { md5: f.md5, size: f.size }])),
  };
}

/**
 * The live site's manifest as key → { md5, size }, or null when the site has
 * no manifest yet (never published). Any other failure throws: guessing
 * "empty" there could let a push delete everything.
 */
async function liveManifest(mediaUrl) {
  let res;
  try {
    res = await fetch(`${mediaUrl}/${MANIFEST}`, {
      headers: { 'user-agent': USER_AGENT },
      cache: 'no-store',
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${mediaUrl}: ${err.cause?.code || err.message}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Couldn't read ${mediaUrl}/${MANIFEST}: HTTP ${res.status}`);
  const doc = await res.json();
  if (!doc || typeof doc.files !== 'object') throw new Error(`${MANIFEST} on ${mediaUrl} is malformed`);
  return new Map(Object.entries(doc.files));
}

/** Where a site path lives locally: Images/aizen/art.png → Artwork/aizen/art.png. */
function localPathOf(key) {
  const [top, ...rest] = key.split('/');
  if (top !== SITE_DIR || !rest.length) return null;
  return join(ROOT, LOCAL_DIR, ...rest);
}

/**
 * Ask GitHub to rebuild the beta site with the new files now, instead of at
 * the site's next 10-minute check (its Reconcile workflow). Uses the GitHub
 * CLI when it's installed and signed in with access to the site repo; without
 * it the scheduled check still picks the files up.
 */
function requestLink() {
  if (process.env.GITHUB_ACTIONS) return; // the Publish artwork workflow asks itself
  const run = spawnSync('gh', ['workflow', 'run', 'UpdateBeta.yml', '-R', SITE_REPO, '--ref', 'main'], {
    stdio: 'ignore',
    timeout: 30000,
  });
  if (run.status === 0) {
    console.log('Asked GitHub to rebuild the beta site with the new files now (TheAdnyeusArchive → Actions → Update beta).');
  } else {
    console.log('The beta site will show the new files within about 10 minutes.');
  }
}

/* -------------------------------------------------------------------------- */
/* Wrangler                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Run `npx wrangler@4 …`. On Windows npx is a .cmd shim, which Node won't
 * spawn without a shell, so npm's own npx-cli.js is run with this Node instead
 * (no shell, so paths with spaces need no quoting).
 */
function wrangler(args, env) {
  let cmd = 'npx';
  let argv = ['--yes', 'wrangler@4', ...args];
  if (process.platform === 'win32') {
    const npxCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (!existsSync(npxCli)) throw new Error(`Can't find npx at ${npxCli}`);
    cmd = process.execPath;
    argv = [npxCli, ...argv];
  }
  return new Promise((resolveRun, reject) => {
    const child = spawn(cmd, argv, { stdio: 'inherit', env: { ...process.env, ...env } });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolveRun() : reject(new Error(`wrangler exited with code ${code}`))));
  });
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The local files as push publishes them: with a role-named copy of every
 * game-named file that has none (written to Artwork/ when `write`, else only
 * added to the list), and without a game archive's "name #123456.png"
 * duplicates unless the live site already has them.
 */
async function publishableFiles({ write, live }) {
  const { plan } = planRoleCopies(join(ROOT, LOCAL_DIR));
  if (plan.length) {
    const made = write ? applyRoleCopies(plan) : 0;
    console.log(
      write
        ? `Made ${made} role-named cop${made === 1 ? 'y' : 'ies'} of the game's files (the game's files stay too):`
        : `${plan.length} role-named cop${plan.length === 1 ? 'y' : 'ies'} of the game's files would be made first:`,
    );
    for (const line of describePlan(plan)) console.log(`  ${line}`);
  }
  const local = await localFiles();
  const keyOf = (full) => `${SITE_DIR}/${relative(join(ROOT, LOCAL_DIR), full).split(sep).join('/')}`;
  for (const c of plan) {
    const key = keyOf(c.to);
    const src = local.get(keyOf(c.from));
    if (!local.has(key) && src) local.set(key, { ...src, full: c.from });
  }
  const skipped = [...local.keys()].filter((key) => isArchiveCopy(basename(key)) && !live?.has(key));
  for (const key of skipped) local.delete(key);
  if (skipped.length) console.log(`Leaving out ${skipped.length} archive duplicate(s): ${skipped.join(', ')}`);
  return new Map([...local].sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function push({ mediaUrl, dryRun, allowDeletes, stageOnly }) {
  const live = await liveManifest(mediaUrl);
  const local = await publishableFiles({ write: !dryRun && !stageOnly, live });
  const added = [];
  const changed = [];
  for (const [key, f] of local) {
    const have = live?.get(key);
    if (!have) added.push(key);
    else if (have.md5 !== f.md5 || have.size !== f.size) changed.push(key);
  }
  const removed = live ? [...live.keys()].filter((key) => !local.has(key)) : [];
  const total = [...local.values()].reduce((n, f) => n + f.size, 0);

  console.log(
    `push → ${mediaUrl}: ${local.size} local files (${mb(total)}) — ${added.length} new, ${changed.length} changed, ${removed.length} only on the live site${live ? '' : ' (site not published yet)'}`,
  );
  if (dryRun) {
    for (const key of added) console.log(`  + ${key}`);
    for (const key of changed) console.log(`  ~ ${key}`);
    for (const key of removed) console.log(`  - ${key}`);
    return 0;
  }
  if (removed.length && !allowDeletes) {
    console.error(
      `\nRefusing to publish: ${removed.length} file(s) on the live site have no local copy, and publishing replaces the whole site, so they'd be deleted. For example:`,
    );
    for (const key of removed.slice(0, 5)) console.error(`  - ${key}`);
    console.error('Run `node SyncMedia.mjs pull` first. If deleting them IS the intent, add --allow-deletes.');
    return 1;
  }
  if (live && !added.length && !changed.length && !removed.length && !stageOnly) {
    console.log('Live site is up to date — nothing to publish.');
    return 0;
  }
  if (local.size === 0) {
    console.error('No media files found locally — refusing to publish an empty site.');
    return 1;
  }
  // Cloudflare's free-plan limits for a static-files Worker. Caught here so a
  // too-big 3D model fails with its name, not halfway through an upload.
  const tooBig = [...local].filter(([, f]) => f.size > MAX_FILE_BYTES);
  if (tooBig.length || local.size > MAX_FILES) {
    if (local.size > MAX_FILES) console.error(`${local.size} files is over Cloudflare's ${MAX_FILES}-file limit.`);
    for (const [key, f] of tooBig) console.error(`${key} is ${mb(f.size)}, over Cloudflare's 25 MiB per-file limit.`);
    console.error('Nothing was published. Shrink or split those files (e.g. compress 3D models), then push again.');
    return 1;
  }
  if (!stageOnly && !process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    console.error('\nMissing CLOUDFLARE_API_TOKEN, so nothing was published.');
    console.error('Locally: put it in .cloudflare.env and run with --env-file=.cloudflare.env.');
    return 2;
  }

  // The folder that gets published: the media, the manifest, the headers. It's
  // built outside the repo so nothing else here (JSON, code, .git) can leak in,
  // and wrangler.jsonc sits beside it, not in it, so it isn't served either.
  const work = stageOnly ? resolve(stageOnly) : await mkdtemp(join(tmpdir(), 'syncmedia-'));
  const site = join(work, 'site');
  try {
    await rm(site, { recursive: true, force: true });
    await mkdir(site, { recursive: true });
    for (const [key, f] of local) {
      const dest = join(site, ...key.split('/'));
      await mkdir(dirname(dest), { recursive: true });
      await cp(f.full, dest);
    }
    await writeFile(join(site, MANIFEST), `${JSON.stringify(manifestOf(local), null, 1)}\n`);
    await writeFile(join(site, '_headers'), HEADERS_FILE);
    await writeFile(
      join(work, 'wrangler.jsonc'),
      `${JSON.stringify(
        {
          name: WORKER_NAME,
          compatibility_date: '2026-12-01',
          workers_dev: true,
          assets: { directory: './site' },
        },
        null,
        2,
      )}\n`,
    );
    if (stageOnly) {
      console.log(`Staged in ${site} — not published (--stage-only).`);
      return 0;
    }
    console.log(`Publishing ${WORKER_NAME}…`);
    await wrangler(['deploy', '--config', join(work, 'wrangler.jsonc')], {
      WRANGLER_SEND_METRICS: 'false',
      WRANGLER_HIDE_BANNER: 'true',
    });

    // Confirm the new manifest is what's being served before reporting success.
    const want = JSON.stringify(manifestOf(local).files);
    for (let i = 0; i < 12; i++) {
      const now = await liveManifest(mediaUrl).catch(() => null);
      if (now && JSON.stringify(Object.fromEntries(now)) === want) {
        console.log(`push done: ${local.size} files live at ${mediaUrl}`);
        requestLink();
        return 0;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    console.error(`Published, but ${mediaUrl}/${MANIFEST} doesn't show the new files yet. Check it in a minute.`);
    return 1;
  } finally {
    if (!stageOnly) await rm(work, { recursive: true, force: true });
  }
}

async function pull({ mediaUrl, dryRun }) {
  const [local, live] = await Promise.all([localFiles(), liveManifest(mediaUrl)]);
  if (!live) {
    console.error(`${mediaUrl} has no ${MANIFEST} — the media site hasn't been published yet.`);
    return 1;
  }
  const work = [...live].filter(([key]) => !local.has(key)).map(([key, meta]) => ({ key, ...meta }));
  const differ = [...live].filter(([key, meta]) => local.has(key) && local.get(key).md5 !== meta.md5).length;
  const bytes = work.reduce((n, w) => n + (w.size || 0), 0);
  console.log(
    `pull ← ${mediaUrl}: ${live.size} live files — ${work.length} missing locally (${mb(bytes)} to fetch), ${live.size - work.length} already present${differ ? `, ${differ} different locally (left alone)` : ''}`,
  );
  if (dryRun) {
    for (const w of work) console.log(`  + ${w.key}`);
    return 0;
  }

  let done = 0;
  const errors = [];
  let next = 0;
  async function worker() {
    while (next < work.length) {
      const w = work[next++];
      try {
        const url = `${mediaUrl}/${w.key.split('/').map(encodeURIComponent).join('/')}`;
        const res = await fetch(url, { headers: { 'user-agent': USER_AGENT } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = Buffer.from(await res.arrayBuffer());
        if (md5(body) !== w.md5) throw new Error('checksum mismatch');
        const dest = localPathOf(w.key);
        if (!dest) throw new Error(`not under ${SITE_DIR}/, skipped`);
        await mkdir(dirname(dest), { recursive: true });
        await writeFile(dest, body);
        if (++done % 100 === 0) console.log(`  …${done}/${work.length}`);
      } catch (err) {
        errors.push(w.key);
        console.error(`  ✗ ${w.key}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, work.length) }, worker));
  console.log(`pull done: ${done} downloaded${errors.length ? `, ${errors.length} FAILED` : ''}.`);
  return errors.length ? 1 : 0;
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.find((a) => !a.startsWith('--'));
  const opts = {
    // MEDIA_URL is only for pointing the script at a test copy of the site.
    mediaUrl: (process.env.MEDIA_URL?.trim() || DEFAULT_MEDIA_URL).replace(/\/+$/, ''),
    dryRun: args.includes('--dry-run'),
    allowDeletes: args.includes('--allow-deletes'),
    stageOnly: args.find((a) => a.startsWith('--stage-only='))?.slice('--stage-only='.length),
  };
  // The folder used to be Images/ (tracked in git). Catch an old copy before
  // a push would read "no local files" and refuse, or a pull duplicate it.
  if (existsSync(join(ROOT, 'Images')) && !existsSync(join(ROOT, LOCAL_DIR))) {
    console.error(`Found BSRData/Images but no BSRData/${LOCAL_DIR}. Rename Images to ${LOCAL_DIR}, then run this again.`);
    return 1;
  }
  if (command !== 'push' && command !== 'pull') {
    console.error('Usage: node --env-file=.cloudflare.env SyncMedia.mjs push [--dry-run] [--allow-deletes]');
    console.error('       node SyncMedia.mjs pull [--dry-run]');
    return 2;
  }
  try {
    return command === 'push' ? await push(opts) : await pull(opts);
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

process.exitCode = await main();
