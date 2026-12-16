# Translations

Character text in languages other than English. The site lays these files over
a copy of the English character for display only; the calculators always read
the English data in `Characters/`.

## Layout

```
Translations/
  !index.json           the languages
  <lang>/!index.json    the language's source and credit, character names, and
                        which slugs have a text file
  <lang>/<slug>.json    one character's skills, boundaries and core passives
```

Where each language's text comes from is in `Tools/TranslationSources.json`.

A field that is missing or empty falls back to English, so a partial file is fine.

`<slug>.json`:

```json
{
  "slug": "gin",
  "lang": "es",
  "source": { "title": "Ichimaru Gin", "url": "https://…", "revision": 1234 },
  "skills": { "Basic Attack": { "name": "…", "description": "…" } },
  "boundaries": { "1": { "name": "…", "description": "…" } },
  "corePassives": [{ "name": "…", "description": "…" }, null]
}
```

`skills` is keyed by the English skill kind, `boundaries` by level ("1"–"6"),
and `corePassives` follows the order of the English list (`null` where the
language has no text for that passive).

In machine-translated files (`source.machine: true`) each entry also has `en`:
a fingerprint (FNV-1a, 32-bit hex) of the English `name` and `description` it
was translated from. When the English changes, the fingerprint no longer
matches and the site shows the English text for that entry until it is
translated again, so an old translation never shows outdated numbers.

A Spanish file also has a `machine` group: `{ skills, boundaries, corePassives }`
in the same shape, machine-translated from the English and with the same `en`
fingerprints. The wiki writes no skill names and lists its own numbers, so the
site takes names and anything else the wiki lacks from `machine`, and the
calculators quote `machine` rather than the wiki.

## Languages

| Lang | Text | Names | Source |
|------|------|-------|--------|
| es | skills, boundaries, passives | from the wiki | [Wiki Bleach Soul Resonance ESP (Fandom)](https://bleach-soul-resonance-esp.fandom.com/es), CC BY-SA. The site credits it on every character page that shows its text. Skill, boundary and passive names, and the text the calculators quote, are a machine translation of the English data (the `machine` group). |
| pt | skills, boundaries, passives | written by hand | Machine translation of the English data, in Brazilian Portuguese. The site labels it as a machine translation on every character page. |
| ja | skills, boundaries, passives | written by hand | Machine translation of the English data (no public Japanese wiki with skill text was found). The site labels it as a machine translation on every character page. |
| zh | skills, boundaries, passives | written by hand | Machine translation of the English data (no openly licensed Chinese source was found). The site labels it as a machine translation on every character page. |

## Updating the machine translations (ja, zh, pt and es `machine`)

```
node Tools/MachineTranslations.mjs status [dir]      # list missing or outdated entries
node Tools/MachineTranslations.mjs apply <file.tsv|dir> ...
```

`status` compares every character's English text with the fingerprints in
`Translations/<lang>`, lists what is missing or outdated and in which language, and
(given a folder) writes `<dir>/<slug>.en.tsv` with the English to translate:
one `key<TAB>English` row per field. Keys are `s.<skill kind>.n|d`,
`b.<level>.n|d` and `p.<index>.n|d` (name or description); a newline in the
text is written as `\n`.

Translate each row into
`key<TAB>Japanese<TAB>Chinese<TAB>Portuguese<TAB>Spanish` and run `apply` on the
file; leave a column empty to leave that language alone. It writes an entry only when both its name and description are present,
and it rejects any translation whose numbers or `~~headings~~` differ from the
English, so write words such as "twice" or "first" in words, not digits. It
stamps the fingerprint, marks the file as machine-translated, and rebuilds the
language's `!index.json` (keeping the hand-written names).

## Updating the Spanish wiki text

```
node Tools/ScrapeTranslations.mjs            # every character
node Tools/ScrapeTranslations.mjs gin aizen  # just these
node Tools/ScrapeTranslations.mjs --dry-run  # report, write nothing
```

It reads the wiki's pages through the MediaWiki API, writes
`Translations/es/<slug>.json` (keeping its `machine` group), and rebuilds
`Translations/es/!index.json`. A
character without an entry in `Tools/TranslationSources.json` → `es.pages` is looked up through
the wiki's search and the match is logged; pin it there once it looks right.
