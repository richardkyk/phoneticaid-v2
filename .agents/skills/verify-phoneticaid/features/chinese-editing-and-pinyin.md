# Chinese editing and pinyin

Chinese editing and pinyin lets a user type Chinese text onto the document page grid, see automatic word-aware pinyin rendered beside each character, edit with keyboard keys and Undo/Redo, and retain the document across reloads.

## Sub-features

- `editor-type-chinese` inserts Chinese characters onto page 0 through the hidden editor `<textarea>` and renders each character cell (`[data-index]`).
- `editor-auto-pinyin` loads `public/hsk/words.txt` and `public/dict/readings.txt` and displays toned pinyin (`[data-pinyin]`) for characters whose pinyin is not hidden by the active HSK filter.
- `editor-backspace` removes characters before the caret and updates rendered cells and pinyin.
- `editor-undo-redo` reverts and reapplies edits via `Undo` and `Redo` buttons in `DocumentToolbar`.
- `editor-persist` flattens and persists the piece table in `localStorage['multi-project-piece-table']` and restores the document after reload.

## How to get to it (user POV)

- Open any project at `/projects/<id>` (or click `New project` on `/`).
- Type directly into the auto-focused page grid (or click a cell on page 0) to insert Chinese or mixed text.
- Under `Pinyin` -> `HSK level` (defaults to `HSK 3`), select `None` to show pinyin for all words including HSK 1-3 words.
- Press `Backspace` / `Enter` / arrow keys to edit.
- Click `Undo` or `Redo` in the right-hand settings panel toolbar (above `Text` / `Pinyin` / `Layout` / `Spacing`).

## Driving it with verify-phoneticaid

Preconditions:

- `DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"`
- `launch` succeeded and `doctor` reports `"healthy": true`.

- **Create and open workspace.** From `/`, click `New project`. Run `"$DRIVER" click --role button --name "New project"` and `"$DRIVER" wait --selector '[data-page="0"] [data-grid]'`.
- **Show pinyin for all HSK levels.** Change `HSK level` from the default `HSK 3` to `None`, then click the first cell on page 0 to restore editor focus. Run `"$DRIVER" click --role button --name "HSK 3"`, `"$DRIVER" click --role menuitemradio --name "None"`, and `"$DRIVER" click --selector '[data-page="0"] [data-index="-1"]' --index 0`.
- **Type Chinese text.** Insert `你好世界` and wait for pinyin cells. Run `"$DRIVER" type "你好世界"` and `"$DRIVER" wait --selector '[data-page="0"] [data-pinyin]'`.
- **Observe rendered characters and pinyin.** Run `"$DRIVER" inspect`. `renderedChars` equals `"你好世界"`, `renderedPinyin` lists 4 non-empty toned entries at indices `0..3` (`nǐ`, `hǎo`, `shì`, `jiè`), `storage.projects[0].text` equals `"你好世界"`, and `browserErrors` is `[]`.
- **Capture typed state proof.** Run `"$DRIVER" snapshot --aria --path "$EVIDENCE_DIR/chinese-editing-and-pinyin/typed.aria.txt"` and `"$DRIVER" screenshot --path "$EVIDENCE_DIR/chinese-editing-and-pinyin/typed.png"`.
- **Delete one character and undo/redo.** Press `Backspace`, verify `renderedChars` becomes `"你好世"`, then click `Undo` and `Redo`. Run `"$DRIVER" press Backspace`, `"$DRIVER" inspect`, `"$DRIVER" click --title "Undo"`, `"$DRIVER" inspect`, `"$DRIVER" click --title "Redo"`, and `"$DRIVER" inspect`. `Undo` restores `"你好世界"` and `Redo` returns to `"你好世"`.
- **Confirm persistence across reload.** Click `Undo` to restore `"你好世界"`, return to `/` (`"$DRIVER" click --title "All projects"`), reopen `"Untitled #1"` (`"$DRIVER" click --role link --name "Untitled #1"`), wait for `[data-page="0"] [data-pinyin]`, and run `"$DRIVER" inspect`. Both `renderedChars` and `storage.projects[0].text` still equal `"你好世界"`.
- **Capture post-reload proof.** Run `"$DRIVER" snapshot --aria --path "$EVIDENCE_DIR/chinese-editing-and-pinyin/reloaded.aria.txt"` and `"$DRIVER" screenshot --path "$EVIDENCE_DIR/chinese-editing-and-pinyin/reloaded.png"`.

## Gotchas

- New projects default to `HSK level: HSK 3`, which intentionally hides pinyin on HSK 1-3 words (such as `你好` and `世界`). Switch `HSK level` to `None` before asserting visible pinyin on common words, or type words above HSK 3.
- Clicking the center of `[data-page="0"] [data-grid]` places the caret in the middle of the line and pads leading spaces; click `[data-page="0"] [data-index="-1"]` with `--index 0` (or type immediately after `New project`) to start at index `0`.
- Pinyin depends on `useLexiconStore` finishing its async fetch of `/hsk/words.txt` and `/dict/readings.txt`; always wait for `[data-page="0"] [data-pinyin]` before asserting `renderedPinyin`.
- Never use `fill` on the hidden `<textarea>` directly — click the grid and use `type` so the editor's real focus and `onInput` path run.
