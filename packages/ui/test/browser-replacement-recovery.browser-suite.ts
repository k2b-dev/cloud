import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, webkit } from "playwright";
import { browserName, launchBrowser } from "./browser";

let browser: Browser | undefined;
let directory: string | undefined;
let entered: string;
let replacementSettled: Promise<unknown> = Promise.resolve();
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "ui-replacement-"));
  const first = join(directory, "first");
  entered = join(directory, "stalled");
  const executable = join(directory, "browser");
  const native = (browserName === "webkit" ? webkit : chromium).executablePath();
  // The second launch stalls. Bun kills that exact process at the test deadline; launch three uses the real browser again.
  await writeFile(
    executable,
    `#!/bin/sh\nif [ ! -e ${quote(first)} ]; then\n  touch ${quote(first)}\nelif [ ! -e ${quote(entered)} ]; then\n  touch ${quote(entered)}\n  exec sleep 60\nfi\nexec ${quote(native)} "$@"\n`,
    { mode: 0o755 },
  );
  browser = await launchBrowser({ executablePath: executable });
  const context = await browser.newContext();
  const raw = context.browser();
  if (!raw) throw new Error("Expected a browser context");
  // Finish this close outside the injected timeout, so that test spends its deadline only in the second launch.
  await raw.close();
}, 30_000);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

test("a test that times out during its replacement launch", async () => {
  if (!browser) throw new Error("Expected the managed browser");
  const opening = browser.newPage();
  // Later tests wait for this killed launch's rejection, not a race with its cleanup/finally.
  replacementSettled = opening.catch(() => undefined);
  await opening;
}, 5_000);

test("a later test opens a page after the killed replacement settles", async () => {
  await replacementSettled;
  expect(existsSync(entered)).toBe(true);
  if (!browser) throw new Error("Expected the managed browser");
  const page = await browser.newPage();
  try {
    await page.setContent("<p>ready</p>");
    expect(await page.locator("p").textContent()).toBe("ready");
  } finally {
    await page.close();
  }
}, 30_000);
