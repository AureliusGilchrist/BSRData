/**
 * How rotation files are laid out, for the Node-side tooling. The site has the
 * same rules in Web/Source/Lib/RotationFiles.ts.
 *
 *   BSRData/Rotations/Characters/<character-slug>/Normal Rotations.json
 *   BSRData/Rotations/Teams/<team-id>/P2W/Normal Rotations.json
 *   BSRData/Rotations/Teams/<team-id>/F2P/Boss 2 - Rotations.json
 *
 * The file's NAME says what the rotations are for.
 */

import fs from 'node:fs';
import path from 'node:path';

export const ROUTES = ['P2W', 'F2P'];

const FIXED = ['Normal Rotations.json', 'Events Rotations.json', 'Frenzy Feast Rotations.json'];
const BOSS_RE = /^Boss ([1-9]) - Rotations\.json$/;

/** Sort position of a rotation file name, or -1 when the name isn't one. */
export function fileRank(name) {
  if (name === FIXED[0]) return 0;
  const boss = BOSS_RE.exec(name);
  if (boss) return Number(boss[1]);
  const i = FIXED.indexOf(name);
  return i > 0 ? 9 + i : -1;
}

/** The goal id the site files these rotations under. */
export function goalOf(name) {
  if (BOSS_RE.test(name)) return 'coop-boss';
  if (name === 'Events Rotations.json') return 'events';
  if (name === 'Frenzy Feast Rotations.json') return 'frenzy-feast';
  return 'general';
}

/** The rotation files in one folder, in display order, each parsed and checked. */
export function readFolder(dir, owner) {
  if (!fs.existsSync(dir)) return [];
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  for (const n of names) {
    if (fileRank(n) < 0) {
      throw new Error(
        `Rotations: "${path.join(dir, n)}" isn't a name the site knows. Use "Normal Rotations.json", ` +
          `"Boss 1 - Rotations.json" (to "Boss 9"), "Events Rotations.json" or "Frenzy Feast Rotations.json".`,
      );
    }
  }
  return names
    .sort((a, b) => fileRank(a) - fileRank(b))
    .map((name) => {
      const file = path.join(dir, name);
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        throw new Error(`Rotations: ${file} isn't valid JSON (${err.message}).`);
      }
      for (const [key, value] of Object.entries(owner)) {
        if (doc[key] !== value) {
          throw new Error(`Rotations: ${file} says ${key} "${doc[key]}": it is in the folder for "${value}".`);
        }
      }
      if (doc.rotations !== undefined && !Array.isArray(doc.rotations)) {
        throw new Error(`Rotations: ${file}: "rotations" must be a list.`);
      }
      return { name, doc };
    });
}
