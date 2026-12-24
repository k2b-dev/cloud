import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE, hiddenPartCounts, rule } from "./visible-counts";

test("finds raw counts of rows, items and segments, not visible counts, other parts or counts that say why", () => {
  const source = [
    'expect(await page.locator(".k2-row").count()).toBe(3);',
    'await expect(page.getByRole("row")).toHaveCount(4);',
    'const drawn = await page.evaluate(() => document.querySelectorAll(".k2b-calendar-month__segment").length);',
    'expect(await page.locator(".k2-row:visible").count()).toBe(3);',
    'expect(await visibleCount(page.locator(".k2-row"))).toBe(3);',
    'expect(await page.locator(".k2-row").filter({ visible: true }).count()).toBe(3);',
    'expect(await page.locator(".k2-chip").count()).toBe(2);',
    "expect(await page.locator('[data-space-item-id=\"a\"]').count()).toBe(2);",
    "// all-forms: the phone list and the table are both in the DOM on purpose",
    'expect(await page.locator(".k2-row").count()).toBe(6);',
    'const row = page.locator(".k2-row").first(); expect(await row.locator(".k2-chip").count()).toBe(1);',
  ].join("\n");
  expect(hiddenPartCounts(source)).toEqual([1, 2, 3]);
});

test("allows the baseline, reports new counts and stale entries, ignores other files, and --fix only lowers", async () => {
  const root = await mkdtemp(join(tmpdir(), "visible-counts-"));
  try {
    for (const dir of ["apps/cloud/services/notes/src", "scripts/checks"]) await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/cloud/services/notes"] } }));
    const one = 'expect(await page.locator(".k2-row").count()).toBe(1);\n';
    await writeFile(join(root, "apps/cloud/services/notes/src/new.browser.test.ts"), `\n${one}`);
    await writeFile(join(root, "apps/cloud/services/notes/src/old.browser.test.ts"), one);
    await writeFile(join(root, "apps/cloud/services/notes/src/helper.ts"), one);
    await writeFile(join(root, BASELINE), "# header\napps/cloud/services/notes/src/old.browser.test.ts | 3\n");
    const run = (fix: boolean) => rule.run({ workspaceRoot: root, fix, flags: new Set() });

    expect((await run(false)).map((finding) => [finding.file, finding.line])).toEqual([
      ["apps/cloud/services/notes/src/new.browser.test.ts", 2],
      ["apps/cloud/services/notes/src/old.browser.test.ts", undefined],
    ]);
    expect((await run(true)).map((finding) => finding.file)).toEqual(["apps/cloud/services/notes/src/new.browser.test.ts"]);
    expect(await readFile(join(root, BASELINE), "utf8")).toContain("apps/cloud/services/notes/src/old.browser.test.ts | 1\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
