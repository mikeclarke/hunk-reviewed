import type {
  ExtensionCommandContext,
  ExtensionDiffFile,
  ExtensionLineHighlightControls,
  ExtensionPaneProps,
  ExtensionReviewNavigation,
  ExtensionReviewPresentationControls,
  ExtensionReviewDescriptor,
  ExtensionStatusLineControls,
  HunkExtensionAPI,
} from "hunkdiff/extension";
import { Queue, dimLines, nextHunk, toggle, type Entry } from "./queue";
import { loadProgress, reviewScope, saveProgress, type Change } from "./storage";
import type { PaneModel } from "./pane";
import { exportReview, registerExport } from "./export";

interface Action {
  files: readonly ExtensionDiffFile[];
  navigation: ExtensionReviewNavigation;
  presentation: ExtensionReviewPresentationControls;
  notify: ExtensionCommandContext["notify"];
  selected: string | null;
}

interface Undo {
  changes: Change[];
  fileId?: string;
  hunk?: number;
}

function select(nav: ExtensionReviewNavigation, entry: Entry, hunk = nextHunk(entry)) {
  if (hunk >= 0) nav.selectHunk(entry.file.id, hunk);
  else nav.selectFile(entry.file.id);
}

export function registerReview(
  hunk: HunkExtensionAPI,
  FilesPane: (props: ExtensionPaneProps & { model: PaneModel }) => unknown,
  statePath: string,
) {
  let scope = "",
    source = "",
    focus: string | null = null;
  let review: ExtensionReviewDescriptor | null = null;
  let loaded = false,
    filter = "",
    version = 0;
  let status: ExtensionStatusLineControls | undefined;
  let highlights: ExtensionLineHighlightControls | undefined;
  let queue = new Queue([], new Map());
  const history: Undo[] = [];
  const dim = hunk.config.dimReviewed !== false;
  const pendingPaint = new Set<string>();
  const listeners = new Set<() => void>();
  const model: PaneModel = {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    version: () => version,
    get queue() {
      return queue;
    },
    get canUndo() {
      return history.length > 0;
    },
    showAll: hunk.config.showReviewed === true,
    expanded: new Set(),
    toggleHunks(entry) {
      const path = entry.file.path;
      if (model.expanded.has(path)) model.expanded.delete(path);
      else model.expanded.add(path);
      publish();
    },
    toggle(entry, props, hunkIndex) {
      mark(paneAction(props), entry, hunkIndex);
    },
    reveal(props) {
      show(paneAction(props));
    },
    skip(props) {
      jump(paneAction(props), 1);
    },
    undo(props) {
      return undo(paneAction(props));
    },
  };

  function publish() {
    const total = queue.entries.size;
    const complete = total === queue.done;
    if (!total) status?.clear("count");
    else
      status?.set({
        id: "count",
        alignment: "right",
        priority: 10,
        spans: [
          {
            text: (complete ? "✓ " : "") + queue.done + "/" + total + " reviewed",
            tone: complete ? "added" : "accent",
          },
          ...(focus ? [{ text: " · Focus", tone: "muted" as const }] : []),
          ...(queue.notes.size
            ? [
                {
                  text: " · " + queue.notes.size + (queue.notes.size === 1 ? " note" : " notes"),
                  tone: "muted" as const,
                },
              ]
            : []),
        ],
      });
    version++;
    for (const notify of listeners) notify();
  }

  function paneAction(p: ExtensionPaneProps): Action {
    return {
      files: p.files,
      navigation: p.actions,
      presentation: p.actions,
      notify: p.actions.notify,
      selected: p.selectedFileId,
    };
  }

  function command(ctx: ExtensionCommandContext): Action {
    if (dim) {
      highlights = ctx.highlights;
      for (const fileId of pendingPaint) highlights.refresh("reviewed", { fileId });
      pendingPaint.clear();
    }
    if (!queue.noteFiles.size) {
      const snapshot = ctx.review.snapshot();
      if (snapshot) queue.syncNotes(snapshot);
    }
    return {
      files: ctx.selection.files,
      navigation: ctx.navigation,
      presentation: ctx.review,
      notify: ctx.notify,
      selected: ctx.selection.file?.id ?? null,
    };
  }

  // Scope only the optional focus mode. The usual queue leaves notes, search,
  // and file navigation available for the entire diff, even after completion.
  function applyFocus(action: Action) {
    if (!focus) return;
    const files = queue.order
      .filter((e) => !e.done)
      .map((e) => ({
        fileId: e.file.id,
        hunkIndexes: (e.file.hunks ?? []).map((h) => h.index),
      }));
    // API 29 cannot express an empty review or include a file without hunks.
    if (
      files.length &&
      files.every((f) => f.hunkIndexes.length) &&
      action.presentation.setPresentationScope({ generation: focus, files })
    )
      return;
    action.presentation.clearPresentationScope();
    focus = null;
    if (files.length)
      action.notify("Focus unavailable for this diff. All files remain accessible.", "warning");
  }

  function persist(action: Action, changes: Change[]) {
    try {
      const stable = changes.filter((c) => !queue.temporary.has(c.path));
      if (stable.length) saveProgress(scope, stable, statePath);
    } catch (error) {
      action.notify("Could not save review progress. " + String(error), "warning");
      return false;
    }
    queue.update(changes);
    const id =
      changes.length === 1
        ? queue.order.find((e) => e.file.path === changes[0].path)?.file.id
        : undefined;
    // Pane mouse actions do not carry a highlighter control before the first command.
    if (highlights) highlights.refresh("reviewed", id ? { fileId: id } : undefined);
    else if (dim && id) pendingPaint.add(id);
    applyFocus(action);
    return true;
  }

  function mark(action: Action, entry: Entry, hunkIndex?: number) {
    if (queue.entries.get(entry.file.id) !== entry) return;
    const id = entry.file.id;
    // Completing a changed file moves it out of its section. Resolve the
    // destination first, while the user-visible order is still intact.
    const next = queue.next(id, action.files);
    const change = toggle(entry, hunkIndex);
    if (!persist(action, [change])) return;
    history.push({ changes: [change], fileId: id, hunk: hunkIndex });
    publish();
    const current = queue.entries.get(id)!;
    if (current.done && queue.temporary.has(entry.file.path))
      action.notify(
        "Hunk skipped this file's contents. It will need review again after reload.",
        "info",
      );
    if (action.selected !== id) return;
    if (current.done) {
      if (next) select(action.navigation, next);
      else if (queue.done !== queue.entries.size)
        action.notify("No unreviewed files match this filter", "info");
    } else if (hunkIndex !== undefined && current.checked[hunkIndex]) {
      select(action.navigation, current, nextHunk(current, hunkIndex));
    }
  }

  function show(action: Action) {
    model.showAll = !model.showAll;
    if (model.showAll && focus) {
      action.presentation.clearPresentationScope();
      focus = null;
    }
    if (!model.showAll && action.selected && queue.entries.get(action.selected)?.done) {
      const next = queue.next(action.selected, action.files);
      if (next) select(action.navigation, next);
    }
    publish();
  }

  hunk.registerPane({
    id: "files",
    title: "Files to review",
    placement: "left",
    replaces: "hunk:files",
    width: { preferred: 34, min: 23, max: 64, fraction: 0.27 },
    // Hunk supplies the review descriptor here even if the pane is closed.
    available(context) {
      review = context.review;
      return true;
    },
    component: (props) => FilesPane({ ...props, model }),
  });

  hunk.on("changeset_loaded", ({ changeset }, ctx) => {
    const key = reviewScope(ctx.cwd, review);
    const resume = !loaded || key !== scope || source !== changeset.sourceLabel;
    if (resume) model.expanded.clear();
    loaded = true;
    scope = key;
    source = changeset.sourceLabel;
    status = ctx.statusLine;
    focus = null;
    highlights = undefined;
    pendingPaint.clear();
    history.length = 0;
    let saved;
    try {
      saved = loadProgress(scope, statePath);
    } catch (error) {
      ctx.notify("Could not load review progress. " + String(error), "warning");
    }
    queue = new Queue(changeset.files, saved ?? new Map());
    publish();
    if (resume && !filter && queue.order.some((e) => e.saved)) {
      const first = queue.order.find((e) => !e.done);
      if (first) select(ctx.navigation, first);
    }
  });
  hunk.on("filter_changed", (event) => {
    filter = event.filter;
  });
  hunk.on("note_created", ({ note }) => {
    queue.localNotes.set(note.id, note.fileId);
    if (queue.notes.has(note.id)) {
      queue.countNotes();
      publish();
    }
  });
  hunk.on("note_changed", ({ kind, note }) => {
    if (kind === "removed") {
      queue.notes.delete(note.id);
      queue.localNotes.delete(note.id);
    } else queue.notes.set(note.id, note);
    queue.countNotes();
    publish();
  });

  if (dim)
    hunk.registerLineHighlighter({
      id: "reviewed",
      highlight({ file }) {
        const entry = queue.entries.get(file.id);
        return entry && entry.file.patch === file.patch ? dimLines(entry) : [];
      },
    });

  function toggleSelected(ctx: ExtensionCommandContext, perHunk: boolean) {
    const action = command(ctx);
    const entry = action.selected ? queue.entries.get(action.selected) : undefined;
    if (!entry) return ctx.notify("Select a file first", "warning");
    const index = ctx.selection.hunkIndex;
    if (perHunk && entry.identity.hunks.length && index === null)
      return ctx.notify("Select a hunk first", "warning");
    mark(action, entry, perHunk ? (index ?? undefined) : undefined);
  }

  hunk.registerCommand({ id: "toggle", title: "Toggle reviewed status", key: "x" }, (ctx) =>
    toggleSelected(ctx, false),
  );
  hunk.registerCommand(
    { id: "toggleHunk", title: "Toggle reviewed status of this hunk", key: ["h", "H"] },
    (ctx) => toggleSelected(ctx, true),
  );
  hunk.registerCommand(
    { id: "toggleHidden", title: "Show or hide reviewed files", key: "X" },
    (ctx) => show(command(ctx)),
  );
  function jump(action: Action, direction: 1 | -1) {
    const next = queue.next(action.selected, action.files, direction);
    if (next) select(action.navigation, next);
    else action.notify("No other unreviewed files in view", "info");
  }
  hunk.registerCommand({ id: "next", title: "Next unreviewed file", key: ">" }, (ctx) =>
    jump(command(ctx), 1),
  );
  hunk.registerCommand({ id: "previous", title: "Previous unreviewed file", key: "<" }, (ctx) =>
    jump(command(ctx), -1),
  );
  hunk.registerCommand({ id: "toggleHunks", title: "Expand or collapse file hunks" }, (ctx) => {
    const id = ctx.selection.file?.id;
    const entry = id && queue.entries.get(id);
    if (!entry || entry.checked.length < 2)
      return ctx.notify("Select a file with multiple hunks", "info");
    if (entry.done && !model.showAll)
      return ctx.notify("Show all files to expand a reviewed file", "info");
    model.toggleHunks(entry);
  });
  hunk.registerCommand({ id: "notes", title: "Jump to review note…" }, async (ctx) => {
    const snapshot = ctx.review.snapshot();
    if (!snapshot) return;
    queue.syncNotes(snapshot);
    publish();
    const visible = new Set(ctx.selection.files.map((file) => file.id));
    const choices = new Map<string, () => void>();
    for (const note of snapshot.notes) {
      const id = queue.noteFiles.get(note.fileKey);
      if (note.resolution !== "active" || !id || !visible.has(id)) continue;
      const entry = queue.entries.get(id);
      if (!entry) continue;
      const { preferred, ownerHunkIndex } = note.anchor;
      const text = (entry.file.path + " — " + note.summary).replace(
        /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
        " ",
      );
      const label = choices.size + 1 + ". " + (entry.done ? "✓ " : "") + text;
      choices.set(label, () => {
        if (preferred) ctx.navigation.revealLine(id, preferred.side, preferred.line);
        else select(ctx.navigation, entry, ownerHunkIndex);
      });
    }
    if (!choices.size) return ctx.notify("No saved notes in view", "info");
    const choice = await ctx.dialogs.select({
      title: "Review notes · " + queue.done + "/" + queue.entries.size + " reviewed",
      options: [...choices.keys()],
    });
    if (choice && ctx.review.snapshot()?.stateRevision === snapshot.stateRevision)
      choices.get(choice)?.();
  });
  async function undo(action: Action) {
    const last = history.at(-1);
    if (!last) return action.notify("No review action to undo", "info");
    const changes = last.changes.map(({ path, before, after }) => ({
      path,
      before: after,
      after: before,
    }));
    const wasFocused = !!focus;
    if (!persist(action, changes)) return;
    history.pop();
    publish();
    const entry = last.fileId ? queue.entries.get(last.fileId) : undefined;
    if (!entry) return;
    if (!action.files.some((f) => f.id === entry.file.id)) {
      if (!wasFocused || filter)
        return action.notify("Undone. The file is outside the current view.", "info");
      // Wait for Hunk to commit the newly expanded presentation before selecting.
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (queue.entries.get(entry.file.id) !== entry) return;
    }
    if (!focus || !entry.done) select(action.navigation, entry, last.hunk);
  }
  hunk.registerCommand({ id: "undo", title: "Undo last review action", key: "U" }, (ctx) =>
    undo(command(ctx)),
  );
  hunk.registerCommand({ id: "clear", title: "Reset review progress…" }, async (ctx) => {
    const action = command(ctx);
    const changes = queue.order
      .filter((e) => e.saved)
      .map((e) => ({ path: e.file.path, before: e.saved }));
    if (!changes.length) return ctx.notify("No review progress to reset", "info");
    const n = changes.length;
    if (
      !(await ctx.dialogs.confirm({
        title: "Reset review progress?",
        body:
          "This will mark " +
          n +
          (n === 1 ? " file" : " files") +
          " in this diff as unreviewed" +
          (filter ? ", including filtered files" : "") +
          ". Your notes and code won't change.",
        confirmLabel: "Reset progress",
      })) ||
      !ctx.review.snapshot()
    )
      return;
    if (persist(action, changes)) {
      history.push({ changes });
      publish();
    }
  });
  if (hunk.apiVersion >= 29)
    hunk.registerCommand(
      { id: "focus", title: "Toggle focus on unreviewed diffs", key: "F" },
      (ctx) => {
        const action = command(ctx);
        if (focus) {
          action.presentation.clearPresentationScope();
          focus = null;
        } else {
          if (queue.done === queue.entries.size)
            return ctx.notify("No files left to review", "info");
          focus = ctx.review.snapshot()?.generation ?? null;
          if (!focus) return;
          model.showAll = false;
          applyFocus(action);
        }
        publish();
      },
    );
  registerExport(hunk);
  hunk.registerCommand({ id: "export", title: "Export remaining review" }, (ctx) => {
    exportReview(ctx, queue, source);
    publish();
  });
}
