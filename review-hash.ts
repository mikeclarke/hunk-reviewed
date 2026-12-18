import { createHash } from "node:crypto";

/**
 * Fingerprint what a reviewer reads in one file's diff, so a reviewed mark survives exactly the changes that leave
 * that reading intact.
 *
 * Same rule as `git patch-id`, which git uses to recognise one change after a rebase: every diff line counts,
 * including the unchanged context lines around each change, while hunk line numbers and the blob ids on the
 * `index` line do not. So a rebase that only moves a change keeps its mark, and one that alters the change or the
 * code right around it clears it. Unlike patch-id, whitespace counts: a spurious re-review costs seconds, a missed
 * one can let a real change through.
 *
 * A diff with no text hunks (a binary file, a mode change, a file too large to show) has nothing but its header,
 * where the `index` line is the only sign the contents changed, so it is fingerprinted whole.
 */
export function reviewHash(patch: string): string {
  const lines = patch.split("\n");
  const hasTextHunks = lines.some((line) => line.startsWith("@@"));
  const read = hasTextHunks
    ? lines.filter((line) => !line.startsWith("index ")).map((line) => (line.startsWith("@@") ? "@@" : line))
    : lines;
  return createHash("sha256").update(read.join("\n")).digest("hex").slice(0, 16);
}
