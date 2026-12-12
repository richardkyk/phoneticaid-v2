# Reading aids and dictionary

Reading aids and dictionary let a user hide pinyin for known HSK words, hover a character to temporarily reveal hidden pinyin and open its CC-CEDICT dictionary card, and click a character's pinyin to pick an alternate reading.

## Sub-features

- `aids-hsk-hide` hides pinyin for words at or below the chosen HSK level (`HSK 1`..`HSK 6`, default `HSK 3`, or `All` to hide all pinyin) while keeping each cell's pinyin space.
- `aids-dictionary-card` shows the word's CC-CEDICT meanings after resting the pointer on a character cell for 300ms when `Dictionary` is enabled.
- `aids-reading-picker` opens the reading popover when clicking a character's `[data-pinyin]` cell, applies a picked reading, persists `pickedReadings`, and resets via `Use the usual reading`.
- `aids-word-groups` toggles faint word-group highlights (`Group words` switch `#word-groups`) for multi-character words showing pinyin.

## How to get to it (user POV)

- In the workspace right-hand `Settings` panel under `Pinyin`:
  - Open the `HSK level` dropdown (`None`, `HSK 1`..`HSK 6`, `All`; defaults to `HSK 3`).
  - Toggle `Group words` (`#word-groups`) or `Dictionary` (`#dictionary`, enabled by default).
- Rest the pointer over a Chinese character on the page for >300ms to view its dictionary card (and reveal hidden pinyin).
- Click a character's pinyin cell (`[data-pinyin]`) directly below/above/beside it to open the reading picker and choose another pronunciation.

## Driving it with verify-phoneticaid

Preconditions:

- `DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"`
- `launch` succeeded and `doctor` reports `"healthy": true`.
- A workspace project is open with `HSK level` set to `None` (so all pinyin cells show visibly) and polyphonic text typed at cell 0, such as `银行` (where `行` has readings `háng` and `xíng`).

- **Show all pinyin and type polyphonic word.** From a new workspace, run `"$DRIVER" click --role button --name "HSK 3"`, `"$DRIVER" click --role menuitemradio --name "None"`, `"$DRIVER" click --selector '[data-page="0"] [data-index="-1"]' --index 0`, `"$DRIVER" type "银行"`, and `"$DRIVER" wait --selector '[data-page="0"] [data-pinyin]'`.
- **Hover character for dictionary card.** Hover character `0` (`银`) and wait past the 300ms delay for the CC-CEDICT shard to load. Run `"$DRIVER" hover --selector '[data-page="0"] [data-index="0"]:not([data-pinyin])'`, `"$DRIVER" wait --ms 450`, and `"$DRIVER" wait --text "CC-CEDICT"`. A dictionary popover renders showing `银行` and English definitions (`bank`) with the `CC-CEDICT` footer.
- **Capture dictionary card proof.** Run `"$DRIVER" screenshot --path "$EVIDENCE_DIR/reading-aids-and-dictionary/dictionary-card.png"` and `"$DRIVER" snapshot --aria --path "$EVIDENCE_DIR/reading-aids-and-dictionary/dictionary-card.aria.txt"`.
- **Open reading picker and override reading.** Click the pinyin of character `1` (`行`). Run `"$DRIVER" click --selector '[data-page="0"] [data-pinyin][data-index="1"]'` and `"$DRIVER" wait --text "xíng"`. Click the alternate reading button `"$DRIVER" click --role button --name "xíng"`. Run `"$DRIVER" inspect` and confirm character `1`'s rendered pinyin updated to `xíng` and `storage.projects[0].pickedReadings` recorded the override.
- **Reset reading.** Click `[data-page="0"] [data-pinyin][data-index="1"]` again and click `"$DRIVER" click --role button --name "Use the usual reading"`. Run `"$DRIVER" inspect` and confirm the override is cleared.
- **Hide all pinyin via HSK filter.** Open the `HSK level` dropdown (`None`) and select `All`. Run `"$DRIVER" click --role button --name "None"` and `"$DRIVER" click --role menuitemradio --name "All"`. Run `"$DRIVER" inspect` and verify `[data-pinyin]` elements have empty text while `storage.projects[0].pinyinMode` is `"none"`.
- **Capture final proof.** Run `"$DRIVER" screenshot --path "$EVIDENCE_DIR/reading-aids-and-dictionary/hsk-hidden.png"`.

## Gotchas

- `HSK level` defaults to `HSK 3`; if you skip switching to `None`, common words like `银行` (HSK 3) have hidden pinyin until hovered or switched.
- `DictionaryCard` enforces a 300ms hover timer (`DELAY = 300`) and asynchronously fetches its shard from `/dict/meanings/<shard>.txt`; always wait >=450ms and `wait --text "CC-CEDICT"` before screenshotting.
- `DictionaryCard` stays hidden whenever text is actively selected or `ReadingPicker` is open.
- Clicking `[data-pinyin]` on the exact character whose `ReadingPicker` is already open closes the picker instead of reopening it.
- The `AI readings` `Check` button calls the remote translation/AI provider and requires configured provider credentials; do not mark it verified if credentials are absent.
