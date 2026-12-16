# How to write a rotation file

Nothing in this folder is loaded by the site. It's here to copy from.

## Where it goes

```
Rotations/Characters/<character-slug>/Normal Rotations.json
Rotations/Teams/<team-id>/P2W/Normal Rotations.json
Rotations/Teams/<team-id>/F2P/Boss 1 - Rotations.json
```

The file name picks the button it shows under in the Team Builder:

| file | button |
| --- | --- |
| `Normal Rotations.json` | General |
| `Boss 1 - Rotations.json` | Co-op Bosses → Runuganga (`ranuganga`) |
| `Boss 2 - Rotations.json` | Co-op Bosses → Yammy Llargo |
| `Boss 3 - Rotations.json` | Co-op Bosses → Sajin Komamura |
| `Boss 4 - Rotations.json` | Co-op Bosses → Ashisougi Jizo |
| `Events Rotations.json` | Events |
| `Frenzy Feast Rotations.json` | Frenzy Feast |

A button with no file behind it is greyed out and can't be clicked.

## What goes in it

[`Example - Rotations.json`](Example%20-%20Rotations.json) is a full one. At the top:

| field | |
| --- | --- |
| `team` or `character` | the folder it's in (`"ts-mono"`, `"aizen"`) |
| `route` | team files only: `"P2W"` or `"F2P"` |
| `video` | only in a team's Normal file: the guide video for the whole route |
| `summary` | only in a team's Normal file: a sentence about the whole route |
| `rotations` | the list |

And each rotation in the list:

| field | |
| --- | --- |
| `name` | its title |
| `tags` | `Burst`, `Sustain`, `Stall`, `PvP`, `Boss` |
| `steps` | one line of text per phase |
| `notes` | shown under the steps: what it does and when to pick it |
| `footnote` | shown small and centred at the bottom: caveats, what's unconfirmed |
| `video` | this rotation's own guide video; leave `""` to use the route's |
| `lineup` | slugs that have to be in the team for this version to show (`["rangiku"]`) |
| `unverified` | `true` if it hasn't been play-tested: the button stays locked |
| `iconSteps` | the icon version of the steps (see the example) |

In `iconSteps`, `slug` is who acts and `actions` is what they do. `kind` can be
`Basic Attack`, `Technique`, `Ultimate`, `Counter`, `Dodge`, `BFS`, `SpcAtk`,
`Cancel`, `Swap` (with the `slug` being swapped to) or `Repeat`, with an
`Enhanced ` prefix or a trailing number (`Technique 2`) where the kit has them.
`label` is the small text under the icon.

## After adding a file

```powershell
node Tools/GenerateTeamIndex.mjs
node Tools/GenerateIndexes.mjs
```
