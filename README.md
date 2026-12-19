# Hunk Reviewed

Press **`x`** to mark the current file as reviewed in [Hunk](https://github.com/modem-dev/hunk).
It leaves **Files to review** and the next unfinished file opens.

Pressed it too soon? **`U`** undoes the check and takes you back.
Use **`>`** to skip ahead or **`<`** to go back without changing your progress.

https://github.com/user-attachments/assets/27ff0e5b-28a9-4132-9276-ba353676c9f9

<details>
<summary>Watch the 59-second demo as a GIF</summary>

![Press x to review a file, U to undo, and > or < to navigate. The demo shows Focus mode, h to review a hunk, and how to revisit one change after leaving a note.](demo/review.gif)

</details>

[Install](#install) · [Shortcuts](#review-a-diff) · [Compare extensions](#how-it-compares) · [Customize](#customize)

## Install

You'll need [Hunk 0.23.0 or later](https://github.com/modem-dev/hunk#install) (extension API 27+) and Git.

```sh
hunk extension install mikeclarke/hunk-reviewed
hunk diff
```

Press `s` if the Files pane is hidden. If you're working from a clone, see
[Local development](#local-development) to load uncommitted changes.

## Review a diff

The Files pane starts with unfinished files. The shortcuts at the bottom are clickable
and follow your keybindings. Uppercase letters mean **Shift** plus the letter.

| Key | Action |
| --- | --- |
| `x` | Mark the file as reviewed and advance. On a reviewed file, reopen it. |
| `U` | Undo the last review action, including a reset. |
| `>` | Jump to the next unreviewed file, wrapping to the first. |
| `<` | Jump to the previous unreviewed file, wrapping to the last. |
| `X` | Show all files, including reviewed ones. Press again to hide them. |
| `F` | Toggle Focus mode to hide completed files in the diff too. |
| `h` | Review the current hunk and advance, or reopen a checked hunk. The last check completes the file. |

**Read the pane.** `[ ]` means unreviewed, `[–]` means partly reviewed and `[✓]` means done.
Click a filename to jump to it, a checkbox to change its status or a directory to collapse it.

**Revisit a file or focus on what's left.** After you review a few files, press `X` (Shift + x)
to see them checked in the pane. Click one to read it again. By default, reviewed lines dim
and stay available for search, navigation and notes. Press `F` to hide completed files from
the diff too. Focus ends when you finish, show all files or reload.
It needs extension API 29+ and a text hunk in every unfinished file.

**Review one hunk at a time.** A hunk is a block of changes in a file. Press `h` to check
one and jump to the next. The original `H` shortcut also works. Click a count like `▸1/3`
to see all three hunks and their line ranges. Click a range to jump there. Focus keeps
all hunks visible in partly reviewed files.

**Leave a note for your agent.** Press `c` on a line, type your request and save with
`Ctrl+S`. Saving a note leaves your progress unchanged. Press `h` when you're done with
the hunk or `x` when you're done with the whole file.

While Hunk is open, ask your agent to run this command from the repository root to read your notes.

```sh
hunk session comment list --repo "$PWD" --type user --json
```

**Find a note.** `✎2` means two active saved notes. Choose **Extensions → Jump to review note…**
to see their summaries and jump to a line in the current view.

The pane follows Hunk's file filter. The status line counts the whole diff. If no unfinished
files match the filter, the pane tells you how many remain elsewhere.

**Start over** with **Extensions → Reset review progress…**. Confirm to return all files in
this diff to the queue, including filtered files. Your code, notes and other files are
untouched. Undo history lasts until reload or exit.

## Review another round

Press `r` to refresh, run `hunk diff --watch` to follow edits, or reopen `hunk diff` later.
Files that changed after review return to the top under **Changed since review** with a `Δ`.
If one of three hunks changes, the other two stay checked. Refresh keeps your current
selection. Click the filename to jump straight to the changed hunk.

<details>
<summary>How Hunk Reviewed remembers progress</summary>

The extension compares hashes of changed lines and surrounding context. Whitespace counts.
A rebase that only moves a change keeps your progress. If hunks disappear or move into a
different order and there's no new hunk to visit, the file needs another check. Files without
text hunks use the whole patch. If Hunk supplies only a placeholder, such as a skipped binary
or an oversized file, the check lasts until reload because the contents can't be compared.
Files that need more than 2,000 line highlights stay at full brightness. Their checkboxes
and saved progress still work.

Progress is stored by review directory and file path in `~/.config/hunk/reviewed-files.json`
(or `$XDG_CONFIG_HOME/hunk/reviewed-files.json`). Pull requests have separate progress when
Hunk supplies a change request ID. Local branches in the same checkout share progress.

The file stores paths, identifiers and hashes without patch text. Concurrent sessions merge
edits to different files. If two sessions edit the same progress, refresh before retrying.
Reviewing a file leaves your working tree, GitHub's **Viewed** checkboxes and Hunk's
browser review untouched.

</details>

## How it compares

**Hunk Reviewed is built for reviews that take more than one sitting.** You can finish
two hunks, close Hunk and come back to the third. If the author edits the first hunk,
it goes back on your list too.

| Extension | Review unit | After quitting Hunk | How you work through a diff |
| --- | --- | --- | --- |
| **Hunk Reviewed** | File or hunk | Saves both locally | Hides completed files in the pane. Resumes at unfinished work, puts changed files first and lets you undo or export what's left. |
| [meldron/hunk-mark-read][read] | File or folder | Saves locally by default | Check a whole folder, dim read files or hide them from the diff. |
| [evantravers/hunk-mark-as-reviewed][mark] | File or hunk | Session only | Expand files in a hunk tree, hide reviewed files and use `<` / `>` to step through unfinished **hunks**. |
| [siargenius/hunk-review-sidebar][sidebar] | File or hunk | Session only | See note threads under hunks, jump to comments and optionally share live progress through a local JSON file. |
| [RubenFricke/hunk-viewed][ruben] | File or hunk | Session only | Advance through hunks and fold finished files to a single row. Keeps note cards visible when folding is possible. |
| [jacegodk/hunk-viewed][jace] | File | Saves locally for 30 days | Fold viewed files, work one file at a time or search unviewed files. |
| [babhishek21/hunk-goodies][goodies] | File | Saves locally for 30 days | Fold viewed files, stage changes and sync GitHub **Viewed** on supported PR reviews. |

Hunk's [review-triage example][triage] also lets you record a decision and a reason per
hunk for the current session. It's useful when you want to distinguish approval from
something that needs investigation.

Compared on **December 18, 2026** using this checkout and the linked source revisions.
“Session only” means review progress ends when you quit. Several extensions share shortcuts
or replace the Files pane. Hunk uses the first replacement it loads, so try them one at a time.

[read]: https://github.com/meldron/hunk-mark-read/tree/1a76ae85bbd26753314d29db3a89796f1fc63580
[mark]: https://github.com/evantravers/hunk-mark-as-reviewed/tree/8ca0c4654b629724c29febaeed34f466c6a9bb7c
[sidebar]: https://github.com/siargenius/hunk-review-sidebar/tree/88d5bbaeda5e386c6860a1bb534d026afa0b61c3
[ruben]: https://github.com/RubenFricke/hunk-viewed/tree/f06c7c514006fa36d1a62003a9340cf222b86f6f
[jace]: https://github.com/jacegodk/hunk-viewed/tree/6bd96646070a3f6c5ad096611b8af05156a59204
[goodies]: https://github.com/babhishek21/hunk-goodies/tree/ddceee010233de968e5377f26a6b1be9d054ebff
[triage]: https://github.com/modem-dev/hunk/tree/903dca8e93be7e5c63832af1dd5ff4d1ac89799c/examples/extensions/review-triage

## Export remaining work

Choose **Extensions → Export remaining review**. From the same directory, print the saved
snapshot or pass it to an agent.

```sh
hunk reviewed export
```

The JSON contains a timestamp, review source, totals, unfinished file paths, active note counts
and remaining hunk numbers and line ranges. It excludes code and note bodies. Each export
replaces the previous snapshot for this directory under `$XDG_STATE_HOME/hunk-reviewed/`
(default `~/.local/state/hunk-reviewed/`). Export again to update it.

## Customize

Set `showReviewed` to `true` to start with all files visible, or `dimReviewed` to `false` to
leave reviewed lines at full brightness. These are the defaults in `~/.config/hunk/config.toml`.

```toml
[extension.hunk-reviewed]
showReviewed = false
dimReviewed = true
```

<details>
<summary>Remap shortcuts or bind menu actions</summary>

Add the entries you want under `[keybindings]` in the same file.

```toml
[keybindings]
# Default shortcuts
"hunk-reviewed.toggle" = "x"
"hunk-reviewed.undo" = "U"
"hunk-reviewed.next" = ">"
"hunk-reviewed.previous" = "<"
"hunk-reviewed.toggleHidden" = "X"
"hunk-reviewed.focus" = "F"
"hunk-reviewed.toggleHunk" = ["h", "H"]

# Optional shortcuts for actions in the Extensions menu
"hunk-reviewed.toggleHunks" = "alt+h"
"hunk-reviewed.notes" = "alt+n"
"hunk-reviewed.export" = "ctrl+o"
"hunk-reviewed.clear" = "ctrl+g"
```

</details>

## Local development

From a project with changes, load your checkout for one session.

```sh
hunk diff --extension /path/to/hunk-reviewed
```

To use the checkout with plain `hunk diff`, add its absolute path to `~/.config/hunk/config.toml`.
Use one copy of the extension at a time. Restart Hunk after editing the extension.

```toml
[extensions]
paths = ["/path/to/hunk-reviewed"]
```

Hunk loads [`index.ts`](index.ts) directly and supplies React and OpenTUI. Run `bun test`
from this repository to exercise the review logic. No build step is required.

## License

[MIT](LICENSE)
