import { expect, test } from "bun:test";
import { join } from "node:path";

// v2-preview renders a screen on the server, where `useLocale` has no `<html lang>` to read and falls back to English.
// The screen's language therefore comes from `--locale` (default en-GB, the recipes' language).
// An explicit override changes library labels while the recipe keeps its English sample data.
const script = join(import.meta.dir, "v2-preview.ts");
const recipe = join(import.meta.dir, "../skills/k2b-ui/recipes/filtered-table.tsx");
const outline = (...args: string[]) =>
  Bun.spawnSync(["bun", script, recipe, "--text", ...args], { stdout: "pipe", stderr: "pipe" }).stdout.toString();

test("the outline uses English by default and respects an explicit locale", () => {
  const english = outline();
  expect(english).toContain("Status is Open or In progress");
  expect(english).not.toContain("Status ist Open");
  expect(outline("--locale", "de")).toContain("Status ist Open oder In progress");
}, 120_000);
