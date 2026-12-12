# PhoneticAid verification map

This directory is the maintained source for verifying the user-facing behavior of PhoneticAid. Read this index before driving the app, then follow the matching feature recipe.

## Baseline preconditions

- Put Node 22+ and `pnpm` on `PATH` (e.g. `export PATH="$HOME/.nvm/versions/node/v24.15.0/bin:$HOME/Library/pnpm:$PATH"`).
- Launch an isolated verification session with `.agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs launch`, which starts Vite on an ephemeral port and headless Chrome with a disposable `--user-data-dir`.
- Capture `STATE_DIR` and `EVIDENCE_DIR` from the `launch` output.
- Run `.agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs doctor` and require `"healthy": true`, `"revMatch": true`, and `"browserErrors": []`.
- Never drive an app instance or browser profile that was not started by this verification run.

## Driving conventions

- Start every recipe from the empty baseline state (`/`, zero projects) unless its preconditions state otherwise.
- Prefer ARIA roles/names, `title` attributes, and stable `data-*` selectors (`[data-page]`, `[data-grid]`, `[data-index]`, `[data-pinyin]`) over pixel coordinates.
- Treat every command as literal and keep quoted names and selectors unchanged.
- Run all browser interactions through `DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"`.
- Always run `"$DRIVER" cleanup` when done (including after failures). Cleanup removes scratch state and processes, never `EVIDENCE_DIR`.

## Proof and skip reporting

- Capture both the action and the resulting state, not only the final screen.
- UI proof includes an ARIA snapshot (`snapshot --aria`) and a PNG screenshot (`screenshot`) with the app identity (`PhoneticAid` or workspace header) visible.
- Persistence proof requires reloading the page or navigating to `/` and reopening the project, plus checking `inspect` (`storage` and `renderedChars` / `renderedPinyin`).
- Record the feature ID and entry point used alongside the artifacts in `EVIDENCE_DIR`.
- If a precondition is unmet (for example, external translation/AI reading credentials are unavailable), report the attempted command and the unmet precondition instead of weakening or skipping the check silently.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, followed by four H2 sections in this order:

1. `Sub-features` lists short IDs with one line per behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-phoneticaid` starts with `Preconditions:` and pairs each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Projects lifecycle](./projects-lifecycle.md) covers creating, renaming, duplicating, switching, deleting, and persisting projects.
- [Chinese editing and pinyin](./chinese-editing-and-pinyin.md) covers typing Chinese text on the page grid, automatic pinyin rendering, editing, undo/redo, and persistence across reload.
- [Reading aids and dictionary](./reading-aids-and-dictionary.md) covers HSK pinyin hiding, hover reveal, CC-CEDICT dictionary cards, and overriding a character's reading via the reading picker.
- [Script and layout settings](./script-and-layout-settings.md) covers Simplified/Traditional display conversion, pinyin placement/hiding, page orientation, vertical writing direction, and toggling the settings panel.
