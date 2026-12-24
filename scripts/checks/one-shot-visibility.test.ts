import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE, oneShotAssertions, rule } from "./one-shot-visibility";

test("finds one-shot visibility assertions with their lines, not waits or plain reads", () => {
  const source = [
    'expect(await page.getByText("Saved").isVisible()).toBe(true);',
    "expect(",
    '  await page.getByRole("dialog").isHidden(),',
    ").toBeTrue();",
    'await page.getByText("Saved").waitFor({ state: "visible" });',
    'if (await page.getByText("Banner").isVisible()) await page.click("x");',
    'expect(await page.locator("a").count()).toBe(1); const shown = await page.locator("b").isVisible();',
  ].join("\n");
  expect(oneShotAssertions(source)).toEqual([1, 2]);
});

test("allows the baseline, reports new assertions and stale entries, ignores other files, and --fix only lowers", async () => {
  const root = await mkdtemp(join(tmpdir(), "one-shot-visibility-"));
  try {
    for (const dir of ["apps/cloud/services/notes/src", "scripts/checks"]) await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/cloud/services/notes"] } }));
    const one = 'expect(await page.getByText("x").isVisible()).toBe(true);\n';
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
