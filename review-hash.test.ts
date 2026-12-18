import { describe, expect, test } from "bun:test";
import { reviewHash } from "./review-hash";

const patch = (opts: { index?: string; at?: string; before?: string; added?: string; after?: string } = {}) =>
  [
    "diff --git a/src/app.ts b/src/app.ts",
    `index ${opts.index ?? "1111111..2222222"} 100644`,
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    `@@ ${opts.at ?? "-10,6 +10,7"} @@ export function main() {`,
    ` ${opts.before ?? "  const config = load();"}`,
    "   const server = start(config);",
    "-  server.listen(3000);",
    `+${opts.added ?? "  server.listen(config.port);"}`,
    "+  log.info('started');",
    ` ${opts.after ?? "  return server;"}`,
    "",
  ].join("\n");

describe("reviewHash", () => {
  test("a rebase that only moves the change keeps the mark", () => {
    expect(reviewHash(patch({ index: "aaaaaaa..bbbbbbb", at: "-42,6 +42,7" }))).toBe(reviewHash(patch()));
  });

  test("a different change clears it", () => {
    expect(reviewHash(patch({ added: "  server.listen(8080);" }))).not.toBe(reviewHash(patch()));
  });

  test("changed code right around the change clears it", () => {
    expect(reviewHash(patch({ before: "  const config = loadOrDefault();" }))).not.toBe(reviewHash(patch()));
    expect(reviewHash(patch({ after: "  return wrap(server);" }))).not.toBe(reviewHash(patch()));
  });

  test("whitespace counts", () => {
    expect(reviewHash(patch({ added: "    server.listen(config.port);" }))).not.toBe(reviewHash(patch()));
  });

  test("a rename clears it", () => {
    expect(reviewHash(patch().replaceAll("src/app.ts", "src/main.ts"))).not.toBe(reviewHash(patch()));
  });

  test("a binary file is fingerprinted by its blob ids, its only content signal", () => {
    const binary = (index: string) =>
      ["diff --git a/logo.png b/logo.png", `index ${index} 100644`, "Binary files a/logo.png and b/logo.png differ", ""].join("\n");
    expect(reviewHash(binary("1111111..2222222"))).not.toBe(reviewHash(binary("1111111..3333333")));
    expect(reviewHash(binary("1111111..2222222"))).toBe(reviewHash(binary("1111111..2222222")));
  });
});
