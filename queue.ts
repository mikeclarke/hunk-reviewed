import type {
  ExtensionDiffFile,
  ExtensionLineHighlight,
  ExtensionReviewSnapshot,
  ExtensionReviewSnapshotNote,
} from "hunkdiff/extension";
import { reviewHash } from "./review-hash";
import type { Change, Progress, Records } from "./storage";

export type File = Omit<ExtensionDiffFile, "metadata" | "agent">;

export function identify(file: File) {
  // Split at actual hunk boundaries. Identical hunks need independent checkboxes.
  const chunks = file.patch.split(/^@@[^\n]*\n/m).slice(1);
  const occurrences = new Map<string, number>();
  const hunks =
    chunks.length === file.hunks?.length
      ? chunks.map((chunk) => {
          const key = reviewHash(chunk.replace(/\n$/, ""));
          const n = occurrences.get(key) ?? 0;
          occurrences.set(key, n + 1);
          return key + "." + n;
        })
      : [];
  return { hash: reviewHash(file.patch), hunks };
}

export function describe(file: File, identity: ReturnType<typeof identify>, saved?: Progress) {
  const same = identity.hash === saved?.hash;
  const done = same && !saved.partial;
  const changed = !!saved && (!same || !!saved.changed);
  const viewed = new Set(done ? identity.hunks : saved?.hunks);
  const checked = identity.hunks.map((key) => viewed.has(key));
  // A removal, reorder, or metadata change can leave no *new* hunk to visit.
  // Require an explicit fresh check instead of claiming full coverage.
  if (!done && checked.every(Boolean)) checked.fill(false);
  const count = checked.filter(Boolean).length;
  const added = file.isUntracked || file.changeType === "new";
  return { file, identity, saved, done, changed, added, checked, count };
}

export type Entry = ReturnType<typeof describe>;

export function directory(entry: Entry) {
  const { path } = entry.file;
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

// Keyboard traversal must follow the same folder order as the rendered list.
export function byDirectory(entries: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const dir = directory(entry);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(entry);
  }
  return groups;
}

export function toggle(entry: Entry, hunk?: number): Change {
  const { identity, saved: before, file } = entry;
  const path = file.path;
  if (hunk === undefined || !identity.hunks.length)
    return { path, before, after: entry.done ? undefined : identity };
  if (!identity.hunks[hunk]) throw new Error("Select a hunk first.");
  const hunks = identity.hunks.filter((_, i) =>
    i === hunk ? !entry.checked[i] : entry.checked[i],
  );
  const after =
    hunks.length === identity.hunks.length
      ? identity
      : hunks.length
        ? { hash: identity.hash, hunks, partial: true, changed: entry.changed }
        : undefined;
  return { path, before, after };
}

export function nextHunk(entry: Entry, after = -1) {
  const index = entry.checked.findIndex((v, i) => !v && i > after);
  return index === -1 ? entry.checked.indexOf(false) : index;
}

export class Queue {
  entries = new Map<string, Entry>();
  order: Entry[] = [];
  done = 0;
  // These placeholders can be identical for entirely different file contents.
  temporary = new Set<string>();
  notes = new Map<string, ExtensionReviewSnapshotNote>();
  noteFiles = new Map<string, string>();
  // Local composer events include runtime ids even before our first snapshot.
  localNotes = new Map<string, string>();
  counts = new Map<string, number>();

  constructor(files: readonly File[], saved: Records) {
    for (const file of files) {
      const placeholder = !file.patch.trim() || file.patch.startsWith("Binary file skipped: ");
      if (placeholder) this.temporary.add(file.path);
      const progress = placeholder ? undefined : saved.get(file.path);
      this.entries.set(file.id, describe(file, identify(file), progress));
    }
    this.sort();
  }

  private sort() {
    const entries = Array.from(this.entries.values());
    this.done = entries.filter((e) => e.done).length;
    this.order = [
      entries.filter((e) => e.changed),
      entries.filter((e) => !e.changed && !e.added),
      entries.filter((e) => !e.changed && e.added),
    ].flatMap((section) => Array.from(byDirectory(section).values()).flat());
  }

  update(changes: Change[]) {
    const values = new Map(changes.map((c) => [c.path, c.after]));
    for (const [id, entry] of this.entries)
      if (values.has(entry.file.path))
        this.entries.set(id, describe(entry.file, entry.identity, values.get(entry.file.path)));
    this.sort();
  }

  visible(files: readonly { id: string }[], showAll = false) {
    const ids = new Set(files.map((f) => f.id));
    return this.order.filter((e) => ids.has(e.file.id) && (showAll || !e.done));
  }

  next(id: string | null, files: readonly { id: string }[], direction: 1 | -1 = 1) {
    const list = this.visible(files, true);
    if (direction === -1) list.reverse();
    const start = list.findIndex((e) => e.file.id === id);
    for (let step = 1; step <= list.length; step++) {
      const entry = list[(start + step) % list.length];
      if (!entry.done && entry.file.id !== id) return entry;
    }
  }

  syncNotes(snapshot: ExtensionReviewSnapshot) {
    this.notes = new Map(snapshot.notes.map((n) => [n.id, n]));
    this.noteFiles = new Map(snapshot.files.map((f) => [f.fileKey, f.runtimeId]));
    this.countNotes();
  }

  countNotes() {
    this.counts.clear();
    for (const note of this.notes.values()) {
      const id = this.noteFiles.get(note.fileKey) ?? this.localNotes.get(note.id);
      if (id && note.resolution === "active") this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
    }
  }

  export() {
    return this.order
      .filter((e) => !e.done)
      .map((e) => ({
        path: e.file.path,
        changedSinceReview: e.changed,
        notes: this.counts.get(e.file.id) ?? 0,
        hunks: (e.file.hunks ?? [])
          .filter((h) => !e.checked[h.index])
          .map((h) => ({
            number: h.index + 1,
            oldRange: h.oldRange,
            newRange: h.newRange,
          })),
      }));
  }
}

// Emit source coordinates, not terminal rows. Context is mirrored by Hunk.
export function dimLines(entry: Entry): ExtensionLineHighlight[] {
  if (!entry.done && !entry.count) return [];
  const result: ExtensionLineHighlight[] = [];
  let hunk = -1,
    old = 0,
    fresh = 0;
  for (const line of entry.file.patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      hunk++;
      old = Number(header[1]);
      fresh = Number(header[2]);
      continue;
    }
    if (hunk < 0 || (!entry.done && !entry.checked[hunk]) || !/^[ +-]/.test(line)) continue;
    const side = line[0] === "-" ? "old" : "new";
    const number = side === "old" ? old : fresh;
    if (line.length > 1 && number > 0)
      result.push({ side, line: number, range: [0, line.length - 1], tone: "dim" });
    // Hunk rejects the entire set above 2,000 highlights per file.
    if (result.length > 2_000) return [];
    if (line[0] !== "+") old++;
    if (line[0] !== "-") fresh++;
  }
  return result;
}
