import { expect, test } from "bun:test";
import { join } from "node:path";

// v2-preview renders a screen on the server, where `useLocale` has no `<html lang>` to read and falls back to English.
// The screen's language therefore comes from `--locale` (default de, the recipes' language): without it a German recipe
// drew the filter bar in English ("Reset", "No groups") in the pictures that agents copy.
const script = join(import.meta.dir, "v2-preview.ts");
const recipe = join(import.meta.dir, "../skills/k2b-ui/recipes/filtered-table.tsx");
const outline = (...args: string[]) =>
  Bun.spawnSync(["bun", script, recipe, "--text", ...args], { stdout: "pipe", stderr: "pipe" }).stdout.toString();

test("the outline speaks the screen's language: German by default, English on request", () => {
  const german = outline();
  expect(german).toContain("Status ist Offen oder In Arbeit");
  expect(german).not.toContain("Status is Offen");
  expect(outline("--locale", "en")).toContain("Status is Offen or In Arbeit");
}, 120_000);
