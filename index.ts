/**
 * Mark files as reviewed, like GitHub's "Viewed" checkbox.
 *
 *   x  toggle the selected file as reviewed, then jump to the next unreviewed file
 *   X  show or hide reviewed files (shown at the bottom of the list by default)
 *
 * A file's reviewed mark is tied to its exact patch text: when the diff for that file changes (new commit,
 * different base, edited working tree), it counts as unreviewed again. Marks are stored per review directory in
 * ~/.config/hunk/reviewed-files.json, so they survive restarts.
 *
 * Commands: hunk-reviewed.toggle, hunk-reviewed.toggleHidden, hunk-reviewed.clear (rebind under [keybindings]).
 */
import type { ExtensionChangeset, ExtensionDiffFile, ExtensionStatusLineControls, HunkExtensionAPI } from "hunkdiff/extension";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const STATE_PATH = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hunk", "reviewed-files.json");
const CHANGED_EVENT = "reviewed:changed";

/** review directory → file path → hash of the patch that was reviewed */
type ReviewedState = Record<string, Record<string, string>>;

interface ChangedPayload {
  /** Path to select once the review has reloaded, if any. */
  readonly selectPath: string | null;
}

let state: ReviewedState = loadState();
let hideReviewed = false;
/** Every file of the latest loaded changeset before hiding, in Hunk's original order. */
let allFiles: readonly { path: string; hash: string }[] = [];
let reviewCwd = "";
/** The files Hunk is showing now, for mapping a path back to this generation's file id. */
let visibleFiles: readonly ExtensionDiffFile[] = [];

function loadState(): ReviewedState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as ReviewedState;
  } catch {
    return {};
  }
}

function saveState(): void {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_PATH);
}

function patchHash(file: { patch: string }): string {
  return createHash("sha256").update(file.patch).digest("hex").slice(0, 16);
}

function isReviewed(cwd: string, path: string, hash: string): boolean {
  return state[cwd]?.[path] === hash;
}

function setReviewed(cwd: string, file: ExtensionDiffFile, reviewed: boolean): void {
  const forCwd = (state[cwd] ??= {});
  if (reviewed) forCwd[file.path] = patchHash(file);
  else delete forCwd[file.path];
  if (Object.keys(forCwd).length === 0) delete state[cwd];
  saveState();
}

function renderStatus(statusLine: ExtensionStatusLineControls): void {
  const total = allFiles.length;
  if (total === 0) {
    statusLine.clear("count");
    return;
  }
  const done = allFiles.filter((f) => isReviewed(reviewCwd, f.path, f.hash)).length;
  statusLine.set({
    id: "count",
    alignment: "right",
    priority: 10,
    spans: [
      { text: `${done === total ? "✓ " : ""}${done}/${total} reviewed`, tone: done === total ? "added" : "accent" },
      ...(hideReviewed && done > 0 ? [{ text: ` (${done} hidden)`, tone: "muted" as const }] : []),
    ],
  });
}

function trackLoaded(changeset: ExtensionChangeset): void {
  visibleFiles = changeset.files;
}

export default function reviewed(hunk: HunkExtensionAPI) {
  // Unreviewed files first, reviewed last (or dropped while hidden). File objects pass through untouched, so
  // Hunk's parsed `metadata` survives.
  hunk.transformChangeset((changeset, ctx) => {
    reviewCwd = ctx.cwd;
    allFiles = changeset.files.map((file) => ({ path: file.path, hash: patchHash(file) }));
    const reviewedFiles: ExtensionDiffFile[] = [];
    const pending: ExtensionDiffFile[] = [];
    for (const file of changeset.files) {
      (isReviewed(ctx.cwd, file.path, patchHash(file)) ? reviewedFiles : pending).push(file);
    }
    // Never hide everything: an empty review is more confusing than a finished one.
    const files = hideReviewed && pending.length > 0 ? pending : [...pending, ...reviewedFiles];
    return { ...changeset, files };
  });

  hunk.on("changeset_loaded", ({ changeset }, ctx) => {
    trackLoaded(changeset);
    renderStatus(ctx.statusLine);
  });
  hunk.on("session_reload", ({ changeset }, ctx) => {
    trackLoaded(changeset);
    renderStatus(ctx.statusLine);
  });

  // Reloading re-runs the transform, which is what moves or hides the file. Commands can't reload, so they ask
  // this bus handler to.
  hunk.events.on<ChangedPayload>(CHANGED_EVENT, async ({ selectPath }, ctx) => {
    const result = await ctx.review.requestReload();
    if (!result.ok) {
      ctx.notify(`Couldn't refresh the review: ${result.detail}`, "warning");
      return;
    }
    renderStatus(ctx.statusLine);
    const target = selectPath === null ? undefined : visibleFiles.find((f) => f.path === selectPath);
    if (target) ctx.navigation.selectFile(target.id);
  });

  hunk.registerCommand({ id: "toggle", title: "Toggle file reviewed", key: "x" }, (ctx) => {
    const { file, files } = ctx.selection;
    if (!file) {
      ctx.notify("Select a file first", "warning");
      return;
    }
    const nowReviewed = !isReviewed(ctx.cwd, file.path, patchHash(file));
    setReviewed(ctx.cwd, file, nowReviewed);

    // After marking, move on to the next unreviewed file below this one (wrapping), like working through a PR.
    let selectPath: string | null = file.path;
    if (nowReviewed) {
      const start = files.findIndex((f) => f.id === file.id);
      const ordered = [...files.slice(start + 1), ...files.slice(0, start)];
      const next = ordered.find((f) => !isReviewed(ctx.cwd, f.path, patchHash(f)));
      selectPath = next?.path ?? null;
      if (!next) ctx.notify("All files reviewed", "info");
    }
    hunk.events.emit<ChangedPayload>(CHANGED_EVENT, { selectPath });
  });

  hunk.registerCommand({ id: "toggleHidden", title: "Show or hide reviewed files", key: "X" }, (ctx) => {
    hideReviewed = !hideReviewed;
    ctx.notify(hideReviewed ? "Hiding reviewed files" : "Showing reviewed files at the bottom", "info");
    hunk.events.emit<ChangedPayload>(CHANGED_EVENT, { selectPath: ctx.selection.file?.path ?? null });
  });

  hunk.registerCommand({ id: "clear", title: "Clear reviewed marks for this review" }, async (ctx) => {
    const ok = await ctx.dialogs.confirm({ title: "Clear reviewed marks?", body: "Every file in this review directory becomes unreviewed.", confirmLabel: "Clear" });
    if (!ok) return;
    delete state[ctx.cwd];
    saveState();
    hunk.events.emit<ChangedPayload>(CHANGED_EVENT, { selectPath: ctx.selection.file?.path ?? null });
  });
}
