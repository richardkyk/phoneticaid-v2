# Projects lifecycle

Projects lifecycle lets a user create a project from the overview or workspace switcher, rename it inline, duplicate it, switch between projects, delete it, and keep projects persisted across browser reloads.

## Sub-features

- `projects-create` creates a new project (`Untitled #1`) from the Projects overview or workspace project switcher and opens `/projects/<id>`.
- `projects-rename` renames the active project inline in the workspace header and updates the overview card.
- `projects-duplicate` copies an existing project's text and settings from the project card overflow menu (`More` -> `Duplicate`).
- `projects-switch` jumps between projects from the header switcher (`Switch project`) or the overview grid (`All projects`).
- `projects-delete` removes a project via `More` -> `Delete project` after accepting the confirmation dialog.

## How to get to it (user POV)

- Click `New project` in the top-right header or empty-state card on `/`.
- Click `Switch project` (chevron button beside the project title in the workspace header) -> `New project`, a recent project, or `All projects`.
- Click the project title button in the workspace header to edit the title inline.
- Click the PhoneticAid icon (`All projects`) at the top-left of the workspace header to return to `/`.
- Click `More` (`...`) on a project card on `/` -> `Duplicate` or `Delete project`.

## Driving it with verify-phoneticaid

Preconditions:

- `DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"`
- `launch` succeeded on a fresh Chrome profile (`/` displays `No projects yet`).
- `doctor` reports `"healthy": true` and `"browserErrors": []`.

- **Create project.** Click `New project` in the overview header. Run `"$DRIVER" click --role button --name "New project"` and `"$DRIVER" wait --selector '[data-page="0"]'`. URL changes to `/projects/<id>` and the header title button reads `Untitled #1`.
- **Rename project.** Click the title button, fill the inline text input, and blur it. Run `"$DRIVER" click --role button --name "Untitled #1"`, `"$DRIVER" fill --selector 'header input[type="text"]' --value "HSK Reading"`, and `"$DRIVER" click --selector '[data-page="0"] [data-grid]'`. The header button now reads `HSK Reading`.
- **Confirm on overview and duplicate.** Return to `/` and duplicate the card. Run `"$DRIVER" click --title "All projects"`, `"$DRIVER" wait --text "HSK Reading"`, `"$DRIVER" click --title "More"`, and `"$DRIVER" click --role menuitem --name "Duplicate"`. Two cards appear: `HSK Reading` and `HSK Reading (copy)`.
- **Confirm persistence across reload.** Reload `/` and inspect storage. Run `"$DRIVER" goto /`, `"$DRIVER" wait --text "HSK Reading (copy)"`, and `"$DRIVER" inspect`. `storage.projects` contains both `HSK Reading` and `HSK Reading (copy)`, and `browserErrors` is `[]`.
- **Delete duplicated project.** Open `More` on the copy card and accept the confirmation dialog. Run `"$DRIVER" click --title "More" --index 0` and `"$DRIVER" click --role menuitem --name "Delete project" --accept-dialog`. Only one project remains in `inspect`.
- **Proof.** Capture ARIA snapshot and screenshot on `/`. Run `"$DRIVER" snapshot --aria --path "$EVIDENCE_DIR/projects-lifecycle/overview.aria.txt"` and `"$DRIVER" screenshot --path "$EVIDENCE_DIR/projects-lifecycle/overview.png"`.

## Gotchas

- `ProjectsOverview` sorts cards by `lastUpdated` descending, so a freshly duplicated project appears at `--index 0`.
- `EditableTitle` commits changes on every keystroke (`onChange`) and exits edit mode on `onBlur` (clicking outside the input); pressing `Enter` alone does not blur the input.
- `Delete project` calls `window.confirm(...)`; always pass `--accept-dialog` on that `click` command or Chrome will block on the JS dialog.
- Navigating to `/projects/<missing-id>` redirects to `/` via route `beforeLoad`.
