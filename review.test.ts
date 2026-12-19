import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  ExtensionCommandContext,
  ExtensionDiffFile,
  ExtensionPane,
  ExtensionReviewPresentationScope,
  HunkExtensionAPI,
} from "hunkdiff/extension";
import { Queue, identify, toggle, dimLines } from "./queue";
import { loadProgress, reviewScope, saveProgress } from "./storage";
import { registerReview } from "./review";
import type { PaneModel } from "./pane";

const tmp: string[] = [];
function stateFile() {
  const dir = mkdtempSync(join(tmpdir(), "hunk-reviewed-"));
  tmp.push(dir);
  return join(dir, "progress.json");
}
afterEach(() => {
  for (const dir of tmp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function file(path: string, parts = ["first", "second"], offset = 0): ExtensionDiffFile {
  const hunks = parts.map((_, index) => ({
    index,
    header: "@@ -" + (index * 10 + 1 + offset) + " +" + (index * 10 + 1 + offset) + " @@",
  }));
  const patch = [
    "diff --git a/" + path + " b/" + path,
    ...hunks.map(({ header, index }) => header + "\n-old\n+" + parts[index]),
    "",
  ].join("\n");
  return {
    path,
    id: "id-" + path,
    hunks,
    patch,
    metadata: {},
    agent: null,
    stats: { additions: parts.length, deletions: parts.length },
  };
}

function setup(files: ExtensionDiffFile[], path = stateFile()) {
  let pane!: ExtensionPane;
  let selected = files[0]?.id;
  let index = 0;
  let focus: ExtensionReviewPresentationScope | null = null;
  let confirmed = true;
  let visible = files;
  const notifications: string[] = [];
  const events = new Map<string, Function>();
  const commands = new Map<string, Function>();
  const cli = new Map<string, Function>();
  const bindings = new Map<string, readonly string[]>();
  const host = {
    config: {},
    apiVersion: 33,
    registerPane(p: ExtensionPane) {
      pane = p;
    },
    registerCommand({ id, key }: { id: string; key?: string | readonly string[] }, fn: Function) {
      commands.set(id, fn);
      if (key) bindings.set(id, typeof key === "string" ? [key] : key);
    },
    registerCliCommand({ name }: { name: string }, fn: Function) {
      cli.set(name, fn);
    },
    registerLineHighlighter() {},
    on(event: string, fn: Function) {
      events.set(event, fn);
    },
  };
  registerReview(host as unknown as HunkExtensionAPI, ({ model }) => model, path);
  const ctx = {
    cwd: "/test",
    notify(message: string) {
      notifications.push(message);
    },
    navigation: {
      selectFile(id: string) {
        selected = id;
        index = 0;
      },
      selectHunk(id: string, n: number) {
        selected = id;
        index = n;
      },
    },
    statusLine: { set() {}, clear() {} },
    highlights: { refresh() {} },
    dialogs: {
      confirm: async () => confirmed,
      select: async ({ options }: { options: string[] }) => options[0],
    },
    review: {
      snapshot: () => ({
        generation: "a",
        files: files.map((f) => ({ fileKey: f.path, runtimeId: f.id })),
        notes: [] as unknown[],
      }),
      setPresentationScope(scope: ExtensionReviewPresentationScope) {
        focus = scope;
        return true;
      },
      clearPresentationScope() {
        focus = null;
      },
    },
    get selection() {
      return { files: visible, file: visible.find((f) => f.id === selected), hunkIndex: index };
    },
  };
  function load(current = files) {
    events.get("changeset_loaded")!({ changeset: { files: current, sourceLabel: "source" } }, ctx);
  }
  load();
  const model = pane.component({} as Parameters<typeof pane.component>[0]) as PaneModel;
  return {
    path,
    model,
    ctx,
    load,
    notifications,
    events,
    cli,
    bindings,
    get selected() {
      return selected;
    },
    get index() {
      return index;
    },
    get focus() {
      return focus;
    },
    confirm(value: boolean) {
      confirmed = value;
    },
    filter(list: ExtensionDiffFile[]) {
      visible = list;
    },
    run(id: string) {
      return commands.get(id)!(ctx as unknown as ExtensionCommandContext);
    },
  };
}

test("h is the primary hunk shortcut, H stays available and Space stays with Hunk", () => {
  const { bindings } = setup([file("a")]);
  expect(bindings.get("toggleHunk")).toEqual(["h", "H"]);
  expect(Array.from(bindings.values()).flat()).not.toContain("space");
});

test("saving a note leaves the hunk open until the reviewer checks it", () => {
  const app = setup([file("a"), file("b")]);
  app.run("toggleHunk");
  app.events.get("note_changed")!({
    kind: "created",
    note: { id: "n", fileKey: "a", resolution: "active", anchor: { ownerHunkIndex: 1 } },
  });
  expect(app.model.queue.counts.get("id-a")).toBe(1);
  expect(app.model.queue.order[0].checked).toEqual([true, false]);
  expect([app.selected, app.index]).toEqual(["id-a", 1]);
  app.run("toggleHunk");
  expect(app.model.queue.done).toBe(1);
  expect(app.selected).toBe("id-b");
});

test("x advances through pending files without reloading, X reveals, U restores and selects", () => {
  const files = ["a", "b", "c"].map((path) => file(path));
  const app = setup(files);
  expect(app.model.showAll).toBe(false);
  app.run("toggle");
  expect(app.selected).toBe("id-b");
  app.run("toggle");
  expect(app.selected).toBe("id-c");
  app.run("toggle");
  expect(app.model.queue.visible(files)).toHaveLength(0);
  app.run("toggleHidden");
  expect(app.model.showAll).toBe(true);
  app.run("undo");
  app.run("undo");
  expect(app.selected).toBe("id-b");
  expect(app.model.queue.done).toBe(1);
  expect(setup(files, app.path).selected).toBe("id-b");
});

test("wraps inside the filter and does not declare completion for filtered-out work", () => {
  const files = ["a", "b", "c"].map((path) => file(path));
  const app = setup(files);
  app.filter([files[0], files[2]]);
  app.ctx.navigation.selectFile("id-c");
  app.run("toggle");
  expect(app.selected).toBe("id-a");
  app.run("toggle");
  expect(app.model.queue.done).toBe(2);
  expect(app.notifications.at(-1)).toContain("filter");
});

test("< and > skip reviewed files, wrap in the filter and land on unfinished hunks", () => {
  const files = ["a", "b", "c", "d"].map((path) => file(path));
  const app = setup(files);
  app.run("toggleHunk");
  app.run("next");
  app.run("toggle");
  app.filter(files.slice(0, 3));
  app.run("previous");
  expect([app.selected, app.index]).toEqual(["id-a", 1]);
  app.run("previous");
  expect(app.selected).toBe("id-c");
  app.run("next");
  expect([app.selected, app.index]).toEqual(["id-a", 1]);
  app.filter(files.slice(0, 2));
  app.run("previous");
  expect(app.notifications.at(-1)).toContain("No other");
  expect(app.model.queue.done).toBe(1);
  expect(app.model.queue.next(null, files, -1)?.file.id).toBe("id-d");
});

test("expanded rows toggle one hunk, undo and preserve the selection of other files", async () => {
  const files = [file("a"), file("b")];
  const app = setup(files);
  const pane = {
    files,
    selectedFileId: app.selected,
    actions: { ...app.ctx.navigation, notify: app.ctx.notify },
  } as unknown as Parameters<PaneModel["toggle"]>[1];
  app.run("toggleHunks");
  expect(app.model.expanded.has("a")).toBe(true);
  app.model.toggle(app.model.queue.order[0], pane, 1);
  expect(app.model.queue.order[0].checked).toEqual([false, true]);
  expect(setup(files, app.path).model.queue.order[0].checked).toEqual([false, true]);
  await app.model.undo(pane);
  expect(app.index).toBe(1);
  expect(app.model.queue.order[0].count).toBe(0);
  app.model.toggle(app.model.queue.order[1], pane, 0);
  expect(app.selected).toBe("id-a");
  app.model.skip(pane);
  expect([app.selected, app.index]).toEqual(["id-b", 1]);
  app.model.toggleHunks(app.model.queue.order[0]);
  expect(app.model.expanded.has("a")).toBe(false);
});

test("skipped contents are reviewed until refresh while real binary patches persist", async () => {
  const skipped = { ...file("large", []), isTooLarge: true, patch: "" };
  const binary = { ...file("icon", []), isBinary: true, patch: "Binary file skipped: icon\n" };
  const tracked = {
    ...file("logo", []),
    isBinary: true,
    patch: "index 123..456\nBinary files differ\n",
  };
  const files = [skipped, binary, tracked];
  const app = setup(files);
  app.run("toggle");
  app.run("toggle");
  expect(app.notifications.at(-1)).toContain("skipped");
  app.run("toggle");
  expect(app.model.queue.done).toBe(3);
  expect([...loadProgress("/test", app.path).keys()]).toEqual(["logo"]);
  await app.run("clear");
  expect(app.model.queue.done).toBe(0);
  await app.run("undo");
  expect(app.model.queue.done).toBe(3);
  app.load();
  expect(app.model.queue.visible(files).map((e) => e.file.path)).toEqual(["large", "icon"]);
});

test("individual hunks survive line shifts, undo and refresh, changed files get priority", () => {
  const app = setup([file("a")]);
  app.run("toggleHunk");
  expect(app.index).toBe(1);
  const moved = setup([file("a", undefined, 41)], app.path);
  expect(moved.index).toBe(1);
  moved.run("toggleHunk");
  expect(moved.model.queue.done).toBe(1);
  moved.run("undo");
  expect(moved.index).toBe(1);
  moved.run("toggle");
  const updated = setup([file("b"), file("a", ["first", "changed"])], app.path);
  expect(updated.selected).toBe("id-a");
  expect(updated.index).toBe(1);
  expect(updated.model.queue.order[0].checked).toEqual([true, false]);
  updated.ctx.navigation.selectFile("id-b");
  updated.load([file("b"), file("a", ["first", "changed again"])]);
  expect(updated.selected).toBe("id-b");
});

test("finishing a changed file visits the next changed file before new work", () => {
  const files = [file("a"), file("b"), file("c")];
  const app = setup(files);
  app.run("toggle");
  app.run("toggle");
  const changed = setup([file("a", ["updated"]), files[2], file("b", ["updated"])], app.path);
  changed.run("toggle");
  expect(changed.selected).toBe("id-b");
  changed.run("toggle");
  expect(changed.selected).toBe("id-c");
});

test("jumping to a note respects filters and leaves progress unchanged", async () => {
  const files = [file("a"), file("b")];
  const app = setup(files);
  const original = app.ctx.review.snapshot;
  app.ctx.review.snapshot = () => ({
    ...original(),
    notes: [
      {
        id: "n",
        fileKey: "b",
        resolution: "active",
        summary: "Question",
        anchor: { ownerHunkIndex: 1 },
      },
    ],
  });
  app.filter([files[0]]);
  await app.run("notes");
  expect(app.selected).toBe("id-a");
  app.filter(files);
  await app.run("notes");
  expect(app.selected).toBe("id-b");
  expect(app.index).toBe(1);
  expect(app.model.queue.done).toBe(0);
});

test("identical hunks are independently reviewed, disappearing hunks require another look", () => {
  const a = file("a", ["same", "same"]);
  const q = new Queue([a], new Map());
  q.update([toggle(q.order[0], 1)]);
  expect(q.order[0].checked).toEqual([false, true]);
  const fewer = new Queue([file("a", ["same"])], new Map([["a", identify(a)]]));
  expect(fewer.order[0].checked).toEqual([false]);
  expect(fewer.done).toBe(0);
});

test("reset confirms, includes filtered paths, leaves unrelated progress intact and can be undone", async () => {
  const a = file("a"),
    b = file("b");
  const app = setup([a, b]);
  app.run("toggle");
  app.run("toggleHunk");
  saveProgress("/test", [{ path: "other", after: identify(file("other")) }], app.path);
  app.filter([a]);
  app.confirm(false);
  await app.run("clear");
  expect(loadProgress("/test", app.path).size).toBe(3);
  app.confirm(true);
  await app.run("clear");
  expect([...loadProgress("/test", app.path).keys()]).toEqual(["other"]);
  await app.run("undo");
  expect(loadProgress("/test", app.path).size).toBe(3);
  expect(app.model.queue.order[1].count).toBe(1);
});

test("focus retains pending files and safely falls back for files without hunks", () => {
  const app = setup([file("a"), file("b")]);
  app.run("focus");
  app.run("toggle");
  expect(app.focus?.files).toEqual([{ fileId: "id-b", hunkIndexes: [0, 1] }]);
  app.run("toggle");
  expect(app.focus).toBeNull();
  const binary = setup([file("logo", [])]);
  binary.run("focus");
  expect(binary.focus).toBeNull();
  binary.run("toggleHunk");
  expect(binary.model.queue.done).toBe(1);
});

test("dim only the checked hunk using old and new coordinates", () => {
  const app = setup([file("a")]);
  app.run("toggleHunk");
  expect(dimLines(app.model.queue.order[0])).toEqual([
    { side: "old", line: 1, range: [0, 3], tone: "dim" },
    { side: "new", line: 1, range: [0, 5], tone: "dim" },
  ]);
});

test("a large reviewed hunk stays checked without exceeding Hunk's highlight limit", () => {
  const large = file("generated.txt", [Array(2000).fill("line").join("\n+")]);
  const queue = new Queue([large], new Map([[large.path, identify(large)]]));
  expect(dimLines(queue.order[0])).toEqual([]);
  expect(queue.done).toBe(1);
});

test("CLI help succeeds before or after export and invalid arguments fail", async () => {
  const reviewed = setup([]).cli.get("reviewed")!;
  const output: string[] = [];
  const stdout = { write: async (text: string) => output.push(text) };
  for (const args of [[], ["--help"], ["-h"], ["export", "--help"], ["export", "-h"]]) {
    expect(await reviewed(args, { stdout })).toEqual({ kind: "exit", code: 0 });
    expect(output.pop()).toContain("Usage: hunk reviewed export");
  }
  for (const args of [["unknown"], ["export", "extra"], ["unknown", "--help"]]) {
    expect(await reviewed(args, { stdout })).toEqual({ kind: "exit", code: 2 });
  }
});

test("export includes active note counts and remaining hunk numbers without source text", () => {
  const app = setup([file("a"), file("b")]);
  app.run("toggle");
  app.run("toggleHunk");
  app.events.get("note_changed")!({
    kind: "created",
    note: { fileKey: "b", id: "1", resolution: "active", summary: "private" },
  });
  expect(app.model.queue.export()).toEqual([
    {
      path: "b",
      changedSinceReview: false,
      notes: 1,
      hunks: [{ number: 2, oldRange: undefined, newRange: undefined }],
    },
  ]);
  app.events.get("note_changed")!({ kind: "removed", note: { id: "1" } });
  expect(app.model.queue.export()[0].notes).toBe(0);
});

test("legacy progress reads correctly and distinct sessions merge without losing updates", () => {
  const path = stateFile();
  writeFileSync(path, JSON.stringify({ "/test": { legacy: "old" } }));
  const a = setup([file("a")], path),
    b = setup([file("b")], path),
    stale = setup([file("a")], path);
  a.run("toggle");
  b.run("toggle");
  stale.run("toggleHunk");
  const saved = loadProgress("/test", path);
  expect(saved.get("legacy")).toEqual({ hash: "old" });
  expect(saved.size).toBe(3);
  expect(stale.notifications.at(-1)).toContain("another window");
  expect(stale.model.queue.done).toBe(0);
  expect(readFileSync(path, "utf8")).not.toContain("first");
});

test("corrupted state is never overwritten", () => {
  const path = stateFile();
  writeFileSync(path, "incomplete");
  const app = setup([file("a")], path);
  app.run("toggle");
  expect(app.model.queue.done).toBe(0);
  expect(readFileSync(path, "utf8")).toBe("incomplete");
});

test("PR identity separates otherwise identical file paths and survives new commits", () => {
  const pr = {
    kind: "change-request" as const,
    provider: "GitHub",
    repository: "a/b",
    id: "#2",
    title: "New",
  };
  const scope = reviewScope("/repo", pr);
  expect(scope).not.toBe(reviewScope("/repo", null));
  expect(scope).not.toBe(reviewScope("/repo", { ...pr, id: "#3" }));
  expect(scope).toBe(reviewScope("/repo", { ...pr, head: "different" }));
});
