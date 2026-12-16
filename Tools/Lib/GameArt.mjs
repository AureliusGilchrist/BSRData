/**
 * The game's own file names for a character's art, and the role name each one
 * stands for.
 *
 * Artwork now arrives the way the game ships it, straight into
 * Artwork/<slug>/:
 *
 *   Artwork/stark-resurreccion/ui_pic_hero_xyhd_1450_h.png
 *   Artwork/stark-resurreccion/ui_mingzuo_suipian1_1450.png
 *   …
 *
 * where 1450 is the character's number in the game. The site and the
 * character JSON use the older role names (art.png, boundary-1.png, … the
 * table at the top of LinkMedia.mjs). Both names are kept:
 *
 *   - NameArtwork.mjs gives every game-named file a copy under its role name
 *     (SyncMedia.mjs push and PublishArtwork.mjs do the same before they
 *     publish), so the game's files stay as they are and the site's role
 *     paths (/Images/<slug>/art.png, …) still work.
 *   - LinkMedia.mjs reads either name, so a folder holding only the game's
 *     names is still linked, and still becomes a new character.
 *
 * A role file that is already there always wins: nothing here replaces or
 * deletes a file.
 *
 * Only names whose role is certain are listed. Each was matched to a
 * role-named file by picture (Stark's 1430 archive against the files the
 * site already had, and Ulquiorra (Resurrección)'s banners by size and
 * layout). Everything else in an archive (ui_skill_<id>_skill01…04, the
 * ui_skill_<id>_mz* boundary icons, ui_head_*, ui_pic_hero_couka_*, …) is
 * still published under its game name; it just fills no field until it gets
 * a role here or a hand-picked path in the character file.
 */

/**
 * [role, game name]. `{id}` is the character's number in the game; `{n}` is
 * a boundary level, 1 to 6. Matching ignores case and the file extension.
 */
export const GAME_ART_NAMES = [
  ['art', 'ui_pic_hero_xyhd_{id}_h'],
  ['portrait', 'ui_hero_tujian_{id}'],
  ['nameplate', 'ui_pic_mp_{id}'],
  ['title-plate', 'ui_pic_ch_{id}'],
  ['core-hero', 'ui_hero_jqk_{id}_h'],
  ['core-banner', 'ui_jqk_{id}'],
  ['core-stamp', 'ui_jqk_{id}a'],
  ['foil-card', 'ui_daka_kamian_{id}'],
  ['boundary-splash', 'ui_pic_mingzhuo_{id}_h'],
  ['victory-splash', 'ui_pic_hero_zdjs_{id}_h'],
  ['gacha-banner', 'ui_bg_chouka_{id}_juese01_h'],
  ['weapon-gacha-banner', 'ui_chouka_{id}_wuqi01_h'],
  ['weapon-banner', 'ui_weaponcard_{id}'],
  ['weapon-stamp', 'ui_weaponcard_{id}a'],
  ['boundary-{n}', 'ui_mingzuo_suipian{n}_{id}'],
  ['passive-1', 'ui_icon_jnpy_beidong_{id}'],
  ['skill-basic', 'ui_skill_{id}_atk01'],
];

/** Image extensions, most preferred first when a role has more than one file. */
export const IMAGE_EXTS = ['.png', '.webp', '.jpg', '.jpeg', '.avif', '.gif', '.svg'];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const PATTERNS = GAME_ART_NAMES.map(([role, name]) => {
  const groups = [];
  const source = escape(name).replace(/\\\{(id|n)\\\}/g, (_, g) => {
    groups.push(g);
    return g === 'id' ? '(\\d+)' : '([1-6])';
  });
  return { role, re: new RegExp(`^${source}$`), groups };
});

/** "ui_pic_mingzhuo_1450_h #560710.png": the copies a game archive repeats. */
const ARCHIVE_COPY_RE = /^(.+?) #\d+(\.[^.\s]+)$/;

/** The extension (".png") of a file name, lowercased, or "". */
export function extOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** A file name without its extension, lowercased. */
export function stemOf(name) {
  const ext = extOf(name);
  return (ext ? name.slice(0, -ext.length) : name).toLowerCase();
}

/**
 * The role a game file name stands for, as { role, id }, or null when it
 * isn't one of the game names above. Takes a stem or a whole file name.
 */
export function gameRole(name) {
  const stem = IMAGE_EXTS.includes(extOf(name)) ? stemOf(name) : name.toLowerCase();
  for (const { role, re, groups } of PATTERNS) {
    const m = stem.match(re);
    if (!m) continue;
    const got = Object.fromEntries(groups.map((g, i) => [g, m[i + 1]]));
    return { role: role.replace('{n}', got.n ?? ''), id: got.id };
  }
  return null;
}

/** True for the "name #123456.png" duplicates a game archive adds. */
export const isArchiveCopy = (name) => ARCHIVE_COPY_RE.test(name);

/**
 * For one folder's file names: the role each game-named image stands for,
 * where the folder has no file under that role name yet.
 *
 * Returns { copies: [{ from, to, role }], notes: [string] }. `from` is the
 * game file's name, `to` the role name with the same extension. A role with
 * game files from two different characters (two numbers) is left out and
 * noted: that folder holds someone else's files.
 */
export function roleCopies(names) {
  const taken = new Set();
  const byRole = new Map();
  for (const name of names) {
    if (!IMAGE_EXTS.includes(extOf(name)) || isArchiveCopy(name)) continue;
    const game = gameRole(name);
    if (!game) {
      taken.add(stemOf(name));
      continue;
    }
    if (!byRole.has(game.role)) byRole.set(game.role, []);
    byRole.get(game.role).push({ name, id: game.id });
  }
  const copies = [];
  const notes = [];
  const rank = (n) => IMAGE_EXTS.indexOf(extOf(n));
  for (const [role, found] of [...byRole].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (taken.has(role)) continue;
    const ids = [...new Set(found.map((f) => f.id))];
    if (ids.length > 1) {
      notes.push(`${role}: game files for more than one character (${found.map((f) => f.name).join(', ')}), so neither is used`);
      continue;
    }
    const best = found.map((f) => f.name).sort((a, b) => rank(a) - rank(b))[0];
    copies.push({ from: best, to: `${role}${extOf(best)}`, role });
  }
  return { copies, notes };
}

/**
 * The game's number for the character in a folder: the number most of its
 * game-named files carry, or null.
 */
export function gameId(names) {
  const counts = new Map();
  for (const name of names) {
    const id = gameRole(name)?.id;
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
