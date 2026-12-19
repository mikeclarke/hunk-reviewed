import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionReviewDescriptor } from "hunkdiff/extension";

export interface Progress {
  hash: string;
  /** Missing for whole files saved by versions before hunk tracking. */
  hunks?: string[];
  partial?: boolean;
  changed?: boolean;
}
export type Records = Map<string, Progress>;
type Stored = Record<string, Record<string, Progress | string>>;
export type Change = { path: string; before?: Progress; after?: Progress };

export const statePath = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "hunk",
  "reviewed-files.json",
);

export function exportPath(cwd: string) {
  const id = createHash("sha256").update(cwd).digest("hex");
  return join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "hunk-reviewed",
    id + ".json",
  );
}

export function reviewScope(cwd: string, review: ExtensionReviewDescriptor | null) {
  if (review?.kind !== "change-request") return cwd;
  return JSON.stringify([cwd, review.provider, review.repository || review.url, review.id]);
}

export function writeJSON(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    try {
      unlinkSync(tmp);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function readState(path: string): Stored {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Invalid review progress file");
  return data;
}

function records(data: Stored, scope: string): Records {
  if (!Object.hasOwn(data, scope)) return new Map();
  const entries = data[scope];
  if (!entries || typeof entries !== "object" || Array.isArray(entries))
    throw new Error("Invalid review directory data");
  return new Map(
    Object.entries(entries).map(([path, value]) => {
      if (typeof value === "string") return [path, { hash: value }];
      if (
        !value ||
        typeof value.hash !== "string" ||
        (value.hunks !== undefined &&
          (!Array.isArray(value.hunks) || value.hunks.some((hash) => typeof hash !== "string")))
      ) {
        throw new Error("Invalid progress for " + path);
      }
      return [path, value];
    }),
  );
}

export function loadProgress(scope: string, path = statePath) {
  return records(readState(path), scope);
}

// Serialize the short read/merge/rename operation across terminals. Don't overwrite
// a newer action in another window, even when undoing or resetting multiple files.
export function saveProgress(scope: string, changes: Change[], path = statePath) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = path + ".lock";
  const until = Date.now() + 350;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= until) throw new Error("Another review is saving. Try again.");
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60000) unlinkSync(lock);
      } catch (race) {
        if ((race as NodeJS.ErrnoException).code !== "ENOENT") throw race;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const state = readState(path);
    const current = records(state, scope);
    for (const { path: name, before, after } of changes) {
      if (JSON.stringify(current.get(name)) !== JSON.stringify(before)) {
        throw new Error("Progress changed in another window. Refresh the diff and try again.");
      }
      if (after) current.set(name, after);
      else current.delete(name);
    }
    if (current.size) state[scope] = Object.fromEntries(current);
    else delete state[scope];
    writeJSON(path, state);
  } finally {
    unlinkSync(lock);
  }
}
