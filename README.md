# BSRData

Data backing the [BSRCalc](https://github.com/AureliusGilchrist/BSRCalc) site
(Bleach: Soul Resonance build/tier calculator).

## Layout

One folder per kind of thing. Inside it, one file per record, named by its slug,
and an `!index.json` at the top that lists them.

```
Characters/
  !index.json
  aizen.json
  ichigo-ts.json
  …
Teams/
  !index.json
  ts-mono.json                 the comp: members, tier, rank
  …
Banners/
  !index.json
  gin-silver-flash.json
  …
Glossary/
  !index.json
  aizen.json                   that character's tooltip terms
  …
StampSets/
  !index.json
  duty-borne.json
  …
Contributors/
  !index.json
  requizan.json
  …
Translations/
  !index.json
  es/  !index.json  aizen.json  …
  ja/  pt/  zh/
Data/
  !index.json
  Bonds.json  Leaks.json  Rumors.json  TierList.json

Rotations/
  !index.json
  Characters/
    aizen/
      Normal Rotations.json
  Teams/
    bambi-team/
      P2W/
        Normal Rotations.json
        Boss 2 - Rotations.json
        Events Rotations.json
      F2P/
        Normal Rotations.json

Tools/       the scripts and Go programs below. Nothing in here is data.
Artwork/     art, models, voices. NOT in git, see "Media hosting"
```

## Rotations

A rotation file's **name** says what its rotations are for:

| file | shows up as |
| --- | --- |
| `Normal Rotations.json` | General |
| `Boss 1 - Rotations.json` | Co-op Bosses → Runuganga |
| `Boss 2 - Rotations.json` | Co-op Bosses → Yammy Llargo |
| `Boss 3 - Rotations.json` | Co-op Bosses → Sajin Komamura |
| `Boss 4 - Rotations.json` | Co-op Bosses → Ashisougi Jizo |
| `Events Rotations.json` | Events |
| `Frenzy Feast Rotations.json` | Frenzy Feast |

To give a team an Events rotation, add `Events Rotations.json` to its `P2W/` or
`F2P/` folder and run `node Tools/GenerateIndexes.mjs`. The fields are
explained in [`Tools/Examples/README.md`](Tools/Examples/README.md).

## Editing

- **Change something that's already there:** edit its file. Nothing to run,
  unless you changed a name, rank, tier or a team's members (those are copied
  into the index: run that folder's generator).
- **Add or delete a file:** run the generators (below). The scheduled scrape
  also runs them every 2 hours, as a backstop.
- **Never hand-edit an `!index.json`.** They are rebuilt from the files, and the
  generators check the files while they do it: a filename that doesn't match
  its slug, a date that doesn't parse, or a rotation file with a name the site
  doesn't know is reported instead of shipping.

A team's `group` field is the content it is for: `general` (Co-op / Guild Boss /
Events), `frenzy-feast` or `story`.

## Programs

All in `Tools/`:

- `Scraper/`: Go program that pulls character TEXT from the wikis and writes
  JSON. It downloads no images (`go run . -images` does, as a one-off).
- `Curate/`: Go program that rebuilds `Characters/!index.json`.
- `GenerateBannerIndex.mjs`: rebuilds `Banners/!index.json`.
- `GenerateTeamIndex.mjs`: rebuilds `Teams/!index.json`.
- `GenerateIndexes.mjs`: rebuilds every other `!index.json`.
- `LinkMedia.mjs`: fills character and banner image paths from the media site.
  The site's build runs it on its own copy of the data; nothing it fills is
  committed here.
- `ScrapeBanners.mjs`: dates and adds banners from the Spanish wiki and
  AniGacha (text only).
- `FillEnglishFromAniGacha.mjs`: gives a character started from the Spanish
  wiki its official English names and text, and any character with empty
  stamps its exclusive weapon/core stamps, Stamp 1/2/3 recommendation and own
  stamp set, from AniGacha (text only).
- `ScrapeTranslations.mjs`, `MachineTranslations.mjs`: the language switcher's
  text, see `Translations/README.md`.
- `MatchSharedPictures.mjs`: for a core passive with no picture of its own,
  finds the identical shared picture another character already has (from the
  Spanish wiki) and lists it in `Data/SharedPictures.json` for `LinkMedia.mjs`.
- `SyncMedia.mjs`: publishes `Artwork/` to the media site / fetches it back.
- `NameArtwork.mjs`: gives art in the game's own file names its role names too
  (copies; see "The game's own file names"). Publishing does this by itself.
- `PublishArtwork.mjs`: unpacks a zip from a link into `Artwork/` (the
  "Publish artwork" button).
- `internal/charstore/` and `Lib/Characters.mjs`: where character files live,
  for the Go and JavaScript tools. Keep the two in step.

## Perfect stamps

Each character JSON carries a `perfectStamps` array: the hand-authored, ideal
Stamp 1/2/3 rolls for that character. Nothing derives them — `bestStamp` is
prose for humans, and turning it into numbers would just be a script guessing.
Write them by hand, then run:

```powershell
node Tools/GeneratePerfectStamps.mjs
```

That scaffolds the empty array where it's missing, validates everything you've
written (bad stat key, illegal mainstat for the slot, unspent substat ticks…
all fail loudly), and compiles the aggregate the site bundles. The authoring
format and the full list of rules are in the header comment of
`Tools/GeneratePerfectStamps.mjs`. Shape, in brief:

```json
"perfectStamps": [
  {
    "slot": "stamp1",
    "mainStat": "thrustDmg",
    "level": 30,
    "substats": [
      { "stat": "ailmentPct", "ticks": 3 },
      { "stat": "critRate",   "ticks": 0 },
      { "stat": "atkPct",     "ticks": 0 },
      { "stat": "critDmg",    "ticks": 0 }
    ],
    "passive": "overdrive-assault",
    "setId": "duty-borne"
  }
]
```

The site shows them as "Perfect &lt;Character&gt; Stamp &lt;n&gt;" — in the Stamp
Creator's third panel and in My Roster's per-slot pickers. They're equip-only:
players can wear them but never save, edit or delete them.

## Local refresh

From this folder:

```powershell
cd Tools/Scraper; go run .; cd ../..        # new characters' text from the wikis
cd Tools/Curate; go run .; cd ../..         # rebuild Characters/!index.json
node Tools/ScrapeBanners.mjs                # add / date banners from the wiki and AniGacha
node Tools/GenerateBannerIndex.mjs          # rebuild + check Banners/!index.json
node Tools/GenerateTeamIndex.mjs            # rebuild + check Teams/!index.json
node Tools/GenerateIndexes.mjs              # rebuild + check all the other indexes
node Tools/LinkMedia.mjs --dry-run          # which image paths the site's build will fill
```

`../Build.ps1` runs these, then syncs everything into `Web/Public` and builds
the site.

## Automated refresh

`.github/workflows/Scrape.yml` runs every 2 hours: the text scraper, the
English text and stamps from AniGacha, curate, the banner schedule, the Spanish text, and the index generators. It commits
changes back to `main` and asks the site to rebuild its beta build. The site
fetches the JSON at runtime through jsDelivr and the media straight from the
media site.

**The banner schedule fills itself in.** `Tools/ScrapeBanners.mjs` reads each
character's Global release date and banner kind from the Spanish wiki: a
limited or collaboration character with no banner gets one
(`Banners/<slug>-rate-up.json`), and a banner with no start date gets the
wiki's. The banner on right now gets its end date from AniGacha's "current
banner" box. It never changes a date that's already there and never deletes a
banner; disagreements are printed in the run's log. Its picture is the
character's `gacha-banner.*`, linked at build time.

**Shared passive pictures fill themselves in.** Passives 2–4 mostly use a
few pictures the game shares between characters, and a new character's art
usually has only passive 1. `Tools/MatchSharedPictures.mjs` downloads the
wiki's picture for each passive that has no file of its own, finds the media
site's byte-identical copy (the site's shared pictures came from the wiki),
and records it in `Data/SharedPictures.json`. The site's build links it like
any other picture; a character's own file always wins.

**New characters get their English from AniGacha.** When the English wiki
hasn't written a character up, the Go scraper starts it from the Spanish wiki
and marks it `"_englishPending": true`. Its English is never a translation of
the Spanish (that kept the Spanish names of moves, states and stacks).
`Tools/FillEnglishFromAniGacha.mjs` waits until AniGacha (English, Global) has
the character's full kit, then writes the official names and text, numbers as
"base~max" like the other kits, keeps every icon, and replaces the mark with
`"_englishSource"` so later runs leave hand fixes alone
(`node Tools/FillEnglishFromAniGacha.mjs --force <slug>` fills it again). The
same run fills empty stamps: the character's exclusive weapon and core stamp
(A1 and A5 from AniGacha, A2–A4 in between and marked `estimated`), its
`bestStamp` (recommended set and Stamp 1/2/3 main stats), and that set in
`StampSets/`, owned by the character, when the set is new or has no owner.

Artwork links are not part of it: see "Linking files" below.

## Media hosting

Art, 3D models, voice lines and other audio are published to a **Cloudflare
Worker that serves only static files** — `adnyeus-media`, at
https://adnyeus-media.adnyeus-archive.workers.dev — not kept in this repo. No DNS
change or bucket is involved, and Cloudflare serves static-file requests free
and without a request limit.

Locally it all lives in **`Artwork/`** (git-ignored): one folder per
character slug, plus `_shared/`, `bonds/` and `sets/`. `Artwork/` is served
under `/Images/`, so `Artwork/aizen/art.png` is at
`<MEDIA_BASE>/Images/aizen/art.png` — the `/Images/…` path the character JSON
stores.

This keeps code and media apart. It does **not** make hosting game assets
legal: the rights holder can still send Cloudflare a takedown notice. What
it changes is the damage. A notice takes the media site down; it doesn't
take down this repo, its history, or the GitHub account.

### Naming files

Name each file by its role; any image extension works. These are the names
`Tools/LinkMedia.mjs` knows (the full list is at the top of that file):

| file in `Artwork/<slug>/` | fills |
| --- | --- |
| `art` | `art` |
| `portrait`, `nameplate`, `title-plate`, `core-hero`, `boundary-splash`, `victory-splash`, `gacha-banner`, `weapon-gacha-banner`, `weapon-banner`, `core-banner`, `foil-card`, `showcase-art`, `boss-banner`, `bloodwar-banner`, `combat-bust`, `awakening`, `avatar` | `assets.<camelCase>` |
| `skin-2`, `skin-3`, … (`skin-1` is the default outfit) | `assets.skins` |
| `weapon-stamp`, `core-stamp` | `stamps.weaponArt`, `stamps.coreArt` |
| `boundary-1` … `boundary-6` | each boundary's `icon` |
| `passive-1`, `passive-2`, … | each core passive's `icon` |
| `skill-basic`, `skill-technique`, `skill-ultimate`, `skill-counter`, `skill-dodge`, `skill-entry`, `skill-bfs` | that skill's `icon` (a second skill of a kind: `skill-<kind>-2`) |

### The game's own file names

Art can also go in exactly as the game ships it, e.g. `Artwork/stark-resurreccion/ui_pic_hero_xyhd_1450_h.png`
(`1450` is the character's number in the game). Drop the whole archive into the
character's folder: nothing needs renaming. Both kinds of name are kept:

- **Publishing adds the role name.** `SyncMedia.mjs push`, `Upload.ps1` and the
  Publish artwork button copy each game file below to its role name (`art.png`,
  …) when the folder has no file by that name, and publish both. The game's
  files are never renamed, and a role file that's already there is never
  replaced. `node Tools/NameArtwork.mjs` makes the copies locally without
  publishing (`--dry-run` lists them).
- **Linking reads either.** `LinkMedia.mjs` uses the game file when there's no
  role file, and a new folder becomes a character once it has `art.*` or the
  game's `ui_pic_hero_xyhd_<n>_h.*`.
- The `name #123456.png` duplicates that game archives contain are left out.

| game file (`<n>` = the character's number) | role |
| --- | --- |
| `ui_pic_hero_xyhd_<n>_h` | `art` |
| `ui_hero_tujian_<n>` | `portrait` |
| `ui_pic_mp_<n>` | `nameplate` |
| `ui_pic_ch_<n>` | `title-plate` |
| `ui_hero_jqk_<n>_h` | `core-hero` |
| `ui_jqk_<n>` / `ui_jqk_<n>a` | `core-banner` / `core-stamp` |
| `ui_daka_kamian_<n>` | `foil-card` |
| `ui_pic_mingzhuo_<n>_h` | `boundary-splash` |
| `ui_mingzuo_suipian1_<n>` … `ui_mingzuo_suipian6_<n>` | `boundary-1` … `boundary-6` |
| `ui_pic_hero_zdjs_<n>_h` | `victory-splash` |
| `ui_bg_chouka_<n>_juese01_h` | `gacha-banner` |
| `ui_chouka_<n>_wuqi01_h` | `weapon-gacha-banner` |
| `ui_weaponcard_<n>` / `ui_weaponcard_<n>a` | `weapon-banner` / `weapon-stamp` |
| `ui_icon_jnpy_beidong_<n>` | `passive-1` |
| `ui_skill_<n>_atk01` | `skill-basic` |

Other game files (`ui_skill_<n>_skill01`…`04`, the `ui_skill_<n>_mz*`
boundary icons, `ui_head_*`, `ui_pic_hero_couka_*`, …) are published under
their game names but fill nothing yet: no role for them has been confirmed.
Give one a role in `Tools/Lib/GameArt.mjs`, or point a field at it by hand.

### Publishing

**The button (anyone with write access to this repo, no key needed).** Zip
the files: each character's files in a folder named after its slug, or one
character's files loose. Upload the zip anywhere that gives a link: a Discord
attachment, Google Drive ("Anyone with the link"), Dropbox, or a direct
download. Then **Actions → Publish artwork → Run workflow**, paste the link
(and, for loose files, the slug), and run it. It checks every name, type and
size and publishes nothing if anything is wrong; files are added or
replaced, never deleted. To let someone else publish, add them under
*Settings → Collaborators* with write access.

**One command** (Windows, from the site repo folder that holds this one): `./Upload.ps1` fetches what you're missing, lists what would change, asks, then publishes. It never deletes. `./Upload.ps1 -DryRun` only lists.

**From your own computer** (needs the key in `.cloudflare.env`):

```powershell
node Tools/SyncMedia.mjs pull                                 # fetch files missing locally (do this first)
node Tools/SyncMedia.mjs push --dry-run                       # what would change
node --env-file=.cloudflare.env Tools/SyncMedia.mjs push      # publish new + changed
```

Each publish **replaces the whole media site** with `Artwork/`, so `push`
refuses to run when a live file has no local copy. It would delete it. Run
`pull` first. If the deletion really is what you want, add `--allow-deletes`
(the button never deletes). The live site's `media-manifest.json` lists every
file with its size and checksum; that's what both commands compare against.

New media is live right away, with no site rebuild. Changed media can take up
to a day to reach someone who has already seen the old version, because
browsers cache media for 24 hours.

Limits on Cloudflare's free plan: 20,000 files and 25 MiB per file.

### Linking files into the character JSON

`Tools/LinkMedia.mjs` reads the media site's file list and fills each character's
image paths, and each banner's `image`. **None of this is committed to this
repo** (the owner's choice, 2026-12-15). Instead the site repo's Deploy
workflow runs it on its own copy of the data for every build:

- **Beta** uses the file list as it is at build time. Every publish asks the
  site to rebuild beta (the button always; a local push when the GitHub CLI
  is installed and signed in), and the site's Reconcile workflow checks every
  10 minutes and rebuilds beta when the media site has files it hasn't
  linked. So new artwork shows on beta within minutes, whoever uploads it.
- **The live site** uses the list saved by the site's Promote workflow
  (`Web/STABLE_MEDIA_FILES` in the site repo, saved with the data box). New
  artwork reaches it only when someone promotes, and then all of it does.

The desktop and Android apps open the live site, so they show what it shows.

- It only fills a path that is **blank or points at a missing file**. A path
  to a real file is never changed, so hand-picked icons stay.
- It adds icons to skill / boundary / passive entries; it doesn't create
  entries. The text scraper does that.
- A **new folder** gets a starter `Characters/<slug>.json` once it
  has its `art.*` file (or the game's `ui_pic_hero_xyhd_<n>_h.*`); until then
  it's reported as waiting. A folder one
  letter off an existing slug (`starrk` vs `stark`) is reported instead of
  becoming a second character.
- A banner whose `image` is blank or missing gets its first featured
  character's `gacha-banner.*`.

`node Tools/LinkMedia.mjs --dry-run` shows what it would change; `--local` reads
`Artwork/` instead of the live site; `--files <list>` reads a saved list;
`--data <folder>` works on a copy of the data in another folder (the site's
build and `Build.ps1` use this, so this repo's files are never touched).
Run without `--dry-run` or `--data` it edits the files here: don't commit
that.

### One-time setup (done; kept for reference)

1. **API token.** https://dash.cloudflare.com/profile/api-tokens → *Create
   Token* → **Edit Cloudflare Workers** template → your account → *Continue to
   summary* → *Create Token*. It's shown once.
2. **Local copy of the token.** Paste it into `.cloudflare.env` (copy
   `.cloudflare.env.example`; the real file is git-ignored).
3. **This repo's Actions secrets.** `CLOUDFLARE_API_TOKEN` (the same token)
   and `CLOUDFLARE_ACCOUNT_ID`. Only the Publish artwork button uses them.
4. **First publish.** `node --env-file=.cloudflare.env Tools/SyncMedia.mjs push`.
5. **Site repo variable.** TheAdnyeusArchive → *Settings* → *Secrets and
   variables* → *Actions* → *Variables*: `MEDIA_BASE =
   https://adnyeus-media.adnyeus-archive.workers.dev`. Both the stable and beta
   builds read it; `Web/.env.tauri` has it for the desktop app.
6. **Media out of git.** Done in `c6d7d95` (`git rm -r --cached Images`). The
   files are still in this repo's **history** until it's rewritten (e.g.
   `git filter-repo --path Images --invert-paths` and a force push) — a
   separate, deliberate step.
