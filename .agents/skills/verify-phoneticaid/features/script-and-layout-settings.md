# Script and layout settings

Script and layout settings let a user render text in Simplified or Traditional characters without mutating the typed source, change pinyin placement or turn pinyin off, switch page orientation and horizontal/vertical writing direction, and collapse or reopen the settings panel.

## Sub-features

- `settings-script-convert` switches `Characters` (`As typed` / `Simplified` / `Traditional`) via OpenCC without modifying the underlying saved text in `localStorage`.
- `settings-pinyin-position` changes pinyin placement (`Below` / `Above` / `Off` horizontally, default `Below`; `Right` / `Left` / `Off` vertically) and disables HSK/group controls when `Off`.
- `settings-orientation` switches `Orientation` between `Landscape` (default) and `Portrait`, updating page dimensions.
- `settings-writing-mode` switches `Direction` (`Left to right`, `Right to left`, `Vertical, right to left`, `Vertical, left to right`) and changes the `Columns` label to `Rows` in vertical modes.
- `settings-panel-toggle` hides and restores the right-hand `SettingsPanel` via the header button (`Hide settings` / `Show settings`).

## How to get to it (user POV)

- Open a workspace project at `/projects/<id>`.
- In the right-hand `Settings` panel:
  - Under `Text`: choose `Characters` (`As typed` -> `Traditional` / `Simplified`).
  - Under `Pinyin`: choose `Position` (`Below` -> `Above` / `Off`).
  - Under `Layout`: choose `Orientation` (`Landscape` -> `Portrait`) and `Direction` (`Left to right` -> `Vertical, right to left`).
- Click the top-right panel icon button (`Hide settings` / `Show settings`) in `AppHeader`.

## Driving it with verify-phoneticaid

Preconditions:

- `DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"`
- `launch` succeeded and `doctor` reports `"healthy": true`.
- A workspace project is open with Simplified text that differs in Traditional, such as `学习中文` (`学` -> `學`, `习` -> `習`).

- **Type source text.** From a new workspace, click cell 0 (`"$DRIVER" click --selector '[data-page="0"] [data-index="-1"]' --index 0`), run `"$DRIVER" type "学习中文"`, and wait for `[data-page="0"] [data-pinyin]`.
- **Switch display script to Traditional.** Click `As typed` and choose `Traditional`. Run `"$DRIVER" click --role button --name "As typed"`, `"$DRIVER" click --role menuitemradio --name "Traditional"`, and `"$DRIVER" wait --text "學"`. Run `"$DRIVER" inspect` and confirm `renderedChars` shows `"學習中文"` while `storage.projects[0].text` still stores `"学习中文"` and `storage.projects[0].script` is `"traditional"`.
- **Switch orientation and vertical writing direction.** Click `Landscape` -> `Portrait`, then `Left to right` -> `Vertical, right to left`. Run `"$DRIVER" click --role button --name "Landscape"`, `"$DRIVER" click --role menuitemradio --name "Portrait"`, `"$DRIVER" click --role button --name "Left to right"`, and `"$DRIVER" click --role menuitemradio --name "Vertical, right to left"`. Verify `Layout` now labels the line-count control `Rows`, and `inspect` reports `layout: "portrait"` and `writingMode: "vertical-rl"`.
- **Toggle settings panel.** Hide and reopen the settings panel. Run `"$DRIVER" click --title "Hide settings"`, confirm `Show settings` appears, then run `"$DRIVER" click --title "Show settings"`.
- **Proof.** Capture ARIA snapshot and screenshot in the converted vertical portrait view. Run `"$DRIVER" snapshot --aria --path "$EVIDENCE_DIR/script-and-layout-settings/vertical-traditional.aria.txt"` and `"$DRIVER" screenshot --path "$EVIDENCE_DIR/script-and-layout-settings/vertical-traditional.png"`.

## Gotchas

- Default orientation is `Landscape` and default pinyin position is `Below`.
- Converting to `Traditional` dynamically imports `opencc-js/cn2t` (~450 KB gzipped) on first use; wait for a single converted character (`wait --text "學"`, since each character renders in its own cell so `innerText` inserts line breaks between cells) before running `inspect` or taking a screenshot.
- When `Position` is set to `Off`, `HSK level` and `Group words` are wrapped in an `inert` container; clicking them while `Off` will intentionally do nothing.
- In vertical writing modes, `Position` options change from `Above`/`Below`/`Off` to `Right`/`Left`/`Off`, and `Columns` renames to `Rows`.
