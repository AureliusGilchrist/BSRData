# Translations

Character text in languages other than English. The site lays these files over
a copy of the English character for display only; the calculators always read
the English data in `Characters/`.

## Layout

```
Translations/
  Sources.json          where each language's text comes from
  <lang>/Index.json     the language's source and credit, character names, and
                        which slugs have a text file
  <lang>/<slug>.json    one character's skills, boundaries and core passives
```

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

## Languages

| Lang | Text | Names | Source |
|------|------|-------|--------|
| es | skills, boundaries, passives | from the wiki | [Wiki Bleach Soul Resonance ESP (Fandom)](https://bleach-soul-resonance-esp.fandom.com/es), CC BY-SA. The site credits it on every character page that shows its text. |
| ja | none yet (English shown) | written by hand | No public Japanese wiki with skill text was found. |
| zh | none yet (English shown) | written by hand | No openly licensed Chinese source was found. |

## Updating Spanish

```
node ScrapeTranslations.mjs            # every character in Sources.json
node ScrapeTranslations.mjs gin aizen  # just these
node ScrapeTranslations.mjs --dry-run  # report, write nothing
```

It reads the wiki's pages through the MediaWiki API, writes
`Translations/es/<slug>.json`, and rebuilds `Translations/es/Index.json`. A
character without an entry in `Sources.json` → `es.pages` is looked up through
the wiki's search and the match is logged; pin it in `Sources.json` once it
looks right.
