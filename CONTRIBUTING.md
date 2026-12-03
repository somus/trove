# Contributing to trove

Bug reports, ideas and pull requests are welcome.

## Reporting a bug

Open an issue with the bug template. The most useful things to include are the output of `trove status`,
your platform, the query or command, and what you expected. Check `trove.log` in the data directory for
errors; it can contain file paths, so read it before you paste from it. Never attach your index.

For a security problem, do not open an issue: see [SECURITY.md](SECURITY.md).

## Proposing a change

For anything larger than a fix, open an issue first and say what you want to change and why. The design
is still moving, and [docs/ROADMAP.md](docs/ROADMAP.md) says where. A short discussion saves you from
building something that conflicts with work under way.

A few things the project holds to, which a change should not break:

- Nothing leaves the device unless the user turned it on. No telemetry, and no new outbound connection
  without it being opt-in and listed in [docs/privacy.md](docs/privacy.md).
- Downloads are pinned to a version and checked against a SHA-256.
- Dependencies are added sparingly and pinned to an exact version.

## Setting up

[docs/development.md](docs/development.md) covers the requirements, the build, running from source and
the test tiers. In short:

```sh
bun install
bun run build:native    # macOS only
bun run typecheck
bun run test            # or `bun run test:unit` on Linux and Windows
```

## Pull requests

- Keep a pull request to one change, and say in its description what changed and how you checked it.
- Add or update tests for behaviour you change. Tests sit beside the code as `*.test.ts`.
- A change to ranking, the query parser or extraction needs eval results before and after, compared with
  `packages/core/evals/compare.ts` (see docs/development.md). Paste the comparison into the pull request.
- Update the docs a change makes wrong, and add a line to `CHANGELOG.md` under Unreleased for anything a
  user would notice.
- Match the style of the code around you: TypeScript, no semicolons, explicit control flow, comments that
  say why.
- CI must pass: typecheck and tests on macOS, and the engine and CLI tests on Linux.

By contributing you agree that your work is licensed under the MIT licence of this repository.
