# hunk-reviewed

A [Hunk](https://github.com/modem-dev/hunk) extension that lets you mark files as reviewed, like GitHub's
"Viewed" checkbox.

| Key | Action |
| --- | --- |
| `x` | Toggle the selected file as reviewed, then jump to the next unreviewed file |
| `X` | Show or hide reviewed files (shown at the bottom of the file list by default) |
| Extensions menu → *Clear reviewed marks for this review* | Unmark every file in this review directory |

The status line shows progress, for example `12/41 reviewed`, with a ✓ once every file is done.

A reviewed mark belongs to the exact diff you reviewed: if a file's patch changes (a new commit, a different base,
an edited working tree), it becomes unreviewed again. Marks are stored per review directory in
`~/.config/hunk/reviewed-files.json`, so they survive restarts.

## Install

```sh
hunk extension install mikeclarke/hunk-reviewed
```

Requires Hunk with extension API 27 or newer.

## Configure

Rebind the keys by command id:

```toml
[keybindings]
"hunk-reviewed.toggle" = "x"
"hunk-reviewed.toggleHidden" = "X"
```

## Develop

```sh
hunk diff --extension ./index.ts
```
