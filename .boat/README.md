# PR evidence for Trove

Every PR carries evidence from `boat-kit verify --pr <n>` in its description (boat-kit's README, in the agent-config repository, covers the tool). Push first: the sandboxes check the commit out from origin.

- **Tests.** The unit tests run on the head on x64 Linux with ffmpeg and OCR, then the tests against the real models, as CI does. Name test files to run only those: `boat-kit verify --pr 12 packages/core/src/query/parse.test.ts`. For a change to the build, the installer or what an installed Trove does, add `archive`: `boat-kit verify --pr 12 archive` also builds the x64 archives for glibc and musl and runs `test-linux.sh` on each, about six minutes more.
- **Commands.** For a change to what a search finds or what the CLI prints, pass `--scenario <file>`: commands to run, one per line, in two sandboxes at once, one on the merge base and one on the head. Each side first indexes the sample library with its own code, then runs the commands with `trove` on the PATH. The evidence diffs each command's output and exit code between the two, and adds a terminal recording of the head.
- **Screenshots.** For a change to the desktop interface, re-render the pictures on a Mac (`bun scripts/shot.tsx` in `apps/desktop`), commit and push them, then run `bun apps/desktop/scripts/pr-screenshots.ts <n>` after `verify`. It publishes the pictures the PR changes as the PR's Screenshots artifact, before and after side by side, and links it under the evidence summary. Run it again after a push that changes them. One picture stands for the others with the same change, and those are named: the same pixels changing in several pictures, as with a part many screens share, or the two appearances of a new or removed screen. A PR that changes `apps/desktop/src/theme.ts` shows one of each appearance. The sandboxes are Linux, where the toolkit takes no picture of a window, so this is not part of `verify`.
- **Windows** is not part of `verify`: `packages/cli/scripts/test-boat-windows.sh` runs the Windows workflow's checks in Windows Server 2025 on a Boat machine, from a checkout, pushed or not. Say in the PR what it printed.

## The scenario

A text file of shell commands; blank lines and `#` comments are skipped. Keep it out of the repository.

```sh
trove search "paying helpers back for out of pocket costs" --limit 3
trove search "a sailboat at sunset" --limit 3
trove search "Netherfield" --keyword --limit 5
trove search "caught in the rain on her way to Netherfield" --json | jq '.hits[] | {title, matchedIn, loc}'
```

- The sample library is two sources, read and embedded before the first command: `NGO`, the 28 documents of `packages/core/evals/corpus/ngo`, and `Clips`, from `packages/core/test-fixtures`: a picture of text (`sample-picture.jpg`), a drawing of a sailboat (`sample-photo.jpg`), a recording and a film in which the opening of Pride and Prejudice is read (`sample-speech.m4a`, `sample-film.mp4`) and a scanned page (`sample-scan.pdf`). Pictures, recordings, videos and transcripts are on.
- Name the searches the change affects, and one it must leave alone. A change to ranking shows best with `--limit 5`; a change to a field with `--json` through `jq`.
- Commands must not need input; stdin is empty. A command that changes the library (`trove add`, `trove config set`) changes it for the commands after it, and must wait for the indexing it starts.
- How long a search took is taken out of its first line. Other output that changes on every run shows up as a difference: `trove status` prints sizes and rates. Filter it with `grep`, `sed` or `jq` when it would hide the real change.
