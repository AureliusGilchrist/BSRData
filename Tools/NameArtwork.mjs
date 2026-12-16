#!/usr/bin/env node
/**
 * NameArtwork — give the game's own art files their role names too.
 *
 *   node Tools/NameArtwork.mjs             copy, in every Artwork/<slug>/ folder
 *   node Tools/NameArtwork.mjs --dry-run   only report
 *   node Tools/NameArtwork.mjs stark-resurreccion   only these folders
 *
 * Artwork now arrives under the game's names (ui_pic_hero_xyhd_1450_h.png,
 * ui_mingzuo_suipian1_1450.png, …; the list is in Lib/GameArt.mjs). For each
 * one whose role is known, this adds a copy under the role name the site uses
 * (art.png, boundary-1.png, …) when the folder has no file by that name yet.
 * The game's file stays as it is, so the folder holds both names.
 *
 * It never replaces or deletes anything: a role file that's already there
 * (hand-picked, or from an earlier upload) wins. SyncMedia.mjs push and
 * PublishArtwork.mjs run the same step before they publish, so running this
 * by hand is only needed to see the copies locally first.
 */

import { constants, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gameId, isArchiveCopy, roleCopies } from './Lib/GameArt.mjs';

/** The BSRData folder (this script lives in its Tools/). */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const ARTWORK_DIR = join(ROOT, 'Artwork');
/** Folders of shared art rather than one character's. */
const NOT_CHARACTERS = new Set(['bonds', 'sets']);

/**
 * What to copy in Artwork/ (or only in `only`, a list of folder names):
 * [{ folder, from, to, role, id }] with `from` and `to` full paths, plus notes.
 */
export function planRoleCopies(artworkDir = ARTWORK_DIR, only = null) {
  const plan = [];
  const notes = [];
  if (!existsSync(artworkDir)) return { plan, notes };
  for (const e of readdirSync(artworkDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.') || NOT_CHARACTERS.has(e.name)) continue;
    if (only && !only.includes(e.name)) continue;
    const dir = join(artworkDir, e.name);
    const names = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
    const { copies, notes: folderNotes } = roleCopies(names);
    const id = gameId(names);
    for (const c of copies) plan.push({ folder: e.name, from: join(dir, c.from), to: join(dir, c.to), role: c.role, id, fromName: c.from, toName: c.to });
    for (const n of folderNotes) notes.push(`${e.name}/ ${n}`);
    const dupes = names.filter(isArchiveCopy);
    if (dupes.length) notes.push(`${e.name}/ ${dupes.length} archive duplicate(s) left as they are and never published: ${dupes.join(', ')}`);
  }
  plan.sort((a, b) => (a.to < b.to ? -1 : 1));
  return { plan, notes };
}

/** Make the copies. Never overwrites: a file that appeared meanwhile is kept. */
export function applyRoleCopies(plan) {
  let made = 0;
  for (const c of plan) {
    try {
      copyFileSync(c.from, c.to, constants.COPYFILE_EXCL);
      made++;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  return made;
}

/** One line per folder: "stark-resurreccion (game no. 1450): art ← ui_pic_hero_xyhd_1450_h.png, …". */
export function describePlan(plan) {
  const byFolder = new Map();
  for (const c of plan) {
    if (!byFolder.has(c.folder)) byFolder.set(c.folder, []);
    byFolder.get(c.folder).push(c);
  }
  return [...byFolder].map(
    ([folder, copies]) =>
      `${folder}${copies[0].id ? ` (game no. ${copies[0].id})` : ''}: ${copies.map((c) => `${c.toName} ← ${c.fromName}`).join(', ')}`,
  );
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const only = args.filter((a) => !a.startsWith('--'));
  if (!existsSync(ARTWORK_DIR)) throw new Error('No Artwork/ folder here (run: node Tools/SyncMedia.mjs pull)');
  const missing = only.filter((f) => !existsSync(join(ARTWORK_DIR, f)));
  if (missing.length) throw new Error(`No such folder in Artwork/: ${missing.join(', ')}`);

  const { plan, notes } = planRoleCopies(ARTWORK_DIR, only.length ? only : null);
  for (const line of describePlan(plan)) console.log(`  ${line}`);
  for (const n of notes) console.log(`  note: ${n}`);
  const made = dryRun ? 0 : applyRoleCopies(plan);
  console.log(
    dryRun
      ? `NameArtwork: ${plan.length} role-named cop${plan.length === 1 ? 'y' : 'ies'} would be made (dry run — nothing written).`
      : `NameArtwork: made ${made} role-named cop${made === 1 ? 'y' : 'ies'}; the game's files are unchanged.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
