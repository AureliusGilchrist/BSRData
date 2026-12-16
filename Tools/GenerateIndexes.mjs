/**
 * Rebuild the "!index.json" of every data folder that doesn't have a generator
 * of its own (Characters: Curate, Banners: GenerateBannerIndex.mjs, Teams:
 * GenerateTeamIndex.mjs):
 *
 *   Rotations/!index.json     which rotation files each character and team has
 *   Glossary/!index.json      the slugs with glossary terms
 *   StampSets/!index.json     the stamp set ids
 *   Contributors/!index.json  the contributor slugs, in the order already there
 *   Data/!index.json          the files in Data/
 *   Translations/!index.json  the languages
 *
 * Run:  node BSRData/Tools/GenerateIndexes.mjs
 * Run it after adding, renaming or deleting a file in one of those folders.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES, readFolder } from './Lib/Rotations.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function write(folder, value) {
  fs.writeFileSync(path.join(root, folder, '!index.json'), `${JSON.stringify(value, null, 2)}\n`);
}

function slugsIn(folder) {
  return fs
    .readdirSync(path.join(root, folder))
    .filter((f) => f.endsWith('.json') && f !== '!index.json')
    .map((f) => {
      const slug = f.slice(0, -5);
      if (!SLUG_RE.test(slug)) throw new Error(`${folder}/${f}: filename must be kebab-case [a-z0-9-].`);
      return slug;
    })
    .sort();
}

function subfolders(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

const rotations = { characters: {}, teams: {} };
const base = path.join(root, 'Rotations');
for (const slug of subfolders(path.join(base, 'Characters'))) {
  if (!fs.existsSync(path.join(root, 'Characters', `${slug}.json`))) {
    throw new Error(`Rotations/Characters/${slug}/ has no Characters/${slug}.json to belong to.`);
  }
  const files = readFolder(path.join(base, 'Characters', slug), { character: slug }).map((f) => f.name);
  if (files.length) rotations.characters[slug] = files;
}
for (const id of subfolders(path.join(base, 'Teams'))) {
  if (!fs.existsSync(path.join(root, 'Teams', `${id}.json`))) {
    throw new Error(`Rotations/Teams/${id}/ has no Teams/${id}.json to belong to.`);
  }
  const entry = {};
  for (const route of subfolders(path.join(base, 'Teams', id))) {
    if (!ROUTES.includes(route)) throw new Error(`Rotations/Teams/${id}/${route}/: the folder must be P2W or F2P.`);
    const files = readFolder(path.join(base, 'Teams', id, route), { team: id, route }).map((f) => f.name);
    if (files.length) entry[route] = files;
  }
  if (Object.keys(entry).length) rotations.teams[id] = entry;
}
write('Rotations', rotations);

write('Glossary', slugsIn('Glossary'));
write('StampSets', slugsIn('StampSets'));

const people = slugsIn('Contributors');
let order = [];
try {
  order = JSON.parse(fs.readFileSync(path.join(root, 'Contributors', '!index.json'), 'utf8'));
} catch {
  /* no index yet */
}
write('Contributors', [...order.filter((s) => people.includes(s)), ...people.filter((s) => !order.includes(s))]);

write(
  'Data',
  fs.readdirSync(path.join(root, 'Data')).filter((f) => f.endsWith('.json') && f !== '!index.json').sort(),
);
write('Translations', subfolders(path.join(root, 'Translations')));

console.log(
  `Indexes: rotations for ${Object.keys(rotations.characters).length} character(s) and ` +
    `${Object.keys(rotations.teams).length} team(s); Glossary, StampSets, Contributors, Data, Translations.`,
);
