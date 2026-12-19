import { readFileSync } from "node:fs";
import type { ExtensionCommandContext, HunkExtensionAPI } from "hunkdiff/extension";
import type { Queue } from "./queue";
import { exportPath, writeJSON } from "./storage";

// The CLI runs in another process. Only publish a snapshot on explicit request.
export function exportReview(ctx: ExtensionCommandContext, queue: Queue, source: string) {
  const snapshot = ctx.review.snapshot();
  if (!snapshot) return ctx.notify("The review changed. Try exporting again.", "warning");
  queue.syncNotes(snapshot);
  writeJSON(exportPath(ctx.cwd), {
    exportedAt: new Date().toISOString(),
    source,
    total: queue.entries.size,
    reviewed: queue.done,
    remaining: queue.export(),
  });
  ctx.notify("Saved remaining work. Run hunk reviewed export in this directory.", "info");
}

export function registerExport(hunk: HunkExtensionAPI) {
  hunk.registerCliCommand(
    { name: "reviewed", summary: "Print the latest saved review queue", usage: "export" },
    async (args, ctx) => {
      if (args.length !== 1 || args[0] !== "export") {
        const flags = args[0] === "export" ? args.slice(1) : args;
        const help = flags.length === 1 && (flags[0] === "--help" || flags[0] === "-h");
        await ctx.stdout.write(
          "Usage: hunk reviewed export\nPrint the last snapshot saved with Extensions → Export remaining review.\n",
        );
        return { kind: "exit", code: !args.length || help ? 0 : 2 };
      }
      let contents: string;
      try {
        contents = readFileSync(exportPath(ctx.cwd), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await ctx.stderr.write(
          "No export for this directory. Choose Extensions → Export remaining review first.\n",
        );
        return { kind: "exit", code: 1 };
      }
      await ctx.stdout.write(contents);
      return { kind: "exit" };
    },
  );
}
