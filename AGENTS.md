# Working on Trove

Commands, layout and checks are in [docs/development.md](docs/development.md). This file holds what keeps the
desktop interface consistent. Read it before changing anything under `apps/desktop/src/ui`.

## Words

[docs/copy.md](docs/copy.md) decides every string a person reads. Read it before writing or changing one.
It covers interface strings only. Pull request descriptions, commit messages, code comments and developer
docs use ordinary engineering terms, such as daemon, temp directory and fetch.

- Every sentence lives in `apps/desktop/src/i18n/en.ts` and a view reads it with `msg('area.thing', { name })`.
  Do not write a sentence, label or placeholder in a view. An entry is one whole sentence: choose between
  entries in the code, never glue halves together. A count is an entry with `one` and `other`, chosen by
  `count`; a list of names is `formatList()`.

- Use its vocabulary table. A thing has one name: folder, file, index, exclude, device, shortcut, update.
  If a new thing needs a name, add the row to the table in the same change.
- Write buttons, menu items and tabs in title case in the catalog. `caps()` in `apps/desktop/src/platform.ts`
  turns them into sentence case on Windows; `Button`, `Hint`, `Segmented` and `MenuItems` already call it.
  Everything else is sentence case.
- A word that differs by system is written in braces in the entry (`{machine}`, `{atLogin}`, `{fileManager}`,
  `{diskEncryption}`) and `msg` fills it in. A sentence that differs is an entry with `mac`, `windows` and
  `linux`. Keys come from `keys()` in `platform.ts`.
- A failure says what happened, then what to do: `Couldn't <verb>: <what the system said>`.
- A wording change that a user would notice goes in `CHANGELOG.md` under Unreleased, and in the doc that
  describes the screen (`docs/usage.md`, `docs/settings.md`, `docs/devices.md`).

## Look and behavior

- Sizes, gaps, radii, motion and colors come from `apps/desktop/src/theme.ts` (`TYPE`, `SPACE`, `RADIUS`,
  `MOTION`, the theme's colors). Do not write a font size, gap, radius, duration or hex color in a view. If
  a step is missing, add it to the scale.
- Build from `apps/desktop/src/ui/components.tsx` (`Button`, `Card`, `SettingRow`, `SectionTitle`, `Switch`,
  `Checkbox`, `StatusDot`, `Badge`, `Hint`, `Keys`, `EmptyState`, `ProgressBar`, `MenuItems`). Add a component
  there when two places need the same thing; do not restyle one in place.
- Green, amber and red only say a state. The accent is for the one primary action of a screen.
- Everything the pointer can do, the keys can do. A new control is reachable by Tab in Settings and has a
  `testId`. A new key in the panel is shown in the footer or the actions menu.
- The three systems show the same screens with the same words, apart from what `platform.ts` varies. A
  feature one system cannot have says so in its place (see `SHORTCUT_ELSEWHERE`); it does not vanish.
- Settings change at once, with no Save button. Setup offers nothing that is not also in Settings.

## Before deciding on a new screen or flow

Look at how well made apps do it (Mobbin, the system's own apps, Raycast) and say in the pull request which
ones informed it. When it can reasonably go more than one way, give the options and a recommendation, and
wait for the choice.

## Before a pull request

1. `bun run typecheck` and `bun test ./src` in `apps/desktop`. A new behavior has a test through the harness
   in `apps/desktop/src/testing`.
2. If a screen changed, re-render its pictures on a Mac with `bun scripts/shot.tsx <part of the name>` in
   `apps/desktop`, look at them, and commit them. Add a scene for a new screen or state. Revert a picture
   that changed without its screen changing.
3. Follow [.boat/README.md](.boat/README.md) for the evidence and the screenshots section of the description.
4. Say in the description what was not seen in a real window, and on which system.
