import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { first, GARDEN, longNames, many, PLANS, PRICES, SPRING, thousands, usual } from "./files-scenes.fixture";
import type { FakeFiles } from "./files-server.fixture";
import { axeViolations, openFiles, prepareShell, press } from "./files-shell.fixture";

// How the pages of Files look in the Cloud shell, wide and on the phone, in both languages.
// `CLOUD_FILES_SHOTS=<dir>` also saves a picture of each.
const shots = process.env.CLOUD_FILES_SHOTS;

let browser: Browser;
beforeAll(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Scene = {
  name: string;
  files: (locale: "de" | "en") => FakeFiles;
  path: string;
  then?: (tab: Page, files: FakeFiles, width: number) => Promise<void>;
};
const locked = () => Promise.withResolvers<void>();
const scenes: Scene[] = [
  { name: "first-use", files: first, path: "/app/files" },
  { name: "my-files", files: usual, path: "/app/files" },
  { name: "storage", files: usual, path: `/app/files/${GARDEN}` },
  { name: "folder", files: usual, path: `/app/files/${PLANS}` },
  { name: "tiles", files: usual, path: `/app/files/${GARDEN}?view=tiles` },
  { name: "empty-folder", files: usual, path: `/app/files/${SPRING}` },
  { name: "empty-storage", files: usual, path: "/app/files/0195a6c0-0000-7000-8000-000000000006" },
  { name: "view-only", files: usual, path: `/app/files/${PRICES}` },
  { name: "many-storages", files: many, path: "/app/files/0195a6c0-0000-7000-8000-0000000000cb" },
  { name: "long-names", files: longNames, path: `/app/files/${GARDEN}` },
  { name: "thousands", files: thousands, path: `/app/files/${GARDEN}` },
  { name: "not-found", files: usual, path: "/app/files/0195a6c0-0000-7000-8000-00000000ffff" },
  {
    name: "slow",
    files: usual,
    path: `/app/files/${GARDEN}`,
    async then(tab, files) {
      files.before = ({ path }) => (path.endsWith("/view") ? locked().promise : undefined);
      await press(tab.locator(`a[href="/app/files/${PLANS}"]`).first());
      await tab.locator('.k2-icon[data-name="loader-2"]').first().waitFor();
    },
  },
  {
    name: "broken",
    files: usual,
    path: `/app/files/${GARDEN}`,
    async then(tab, files) {
      files.before = ({ path }) => (path.endsWith("/view") ? "offline" : undefined);
      await press(tab.locator(`a[href="/app/files/${PLANS}"]`).first());
      await tab.locator('[data-k2-part="Notice"]').first().waitFor();
    },
  },
  {
    name: "uploading",
    files: usual,
    path: `/app/files/${GARDEN}`,
    async then(tab, files) {
      files.before = ({ path }) => (path.endsWith("/files") ? locked().promise : undefined);
      await press(tab.getByRole("button", { name: /^(Neu|New)$/ }));
      const chooser = tab.waitForEvent("filechooser");
      await press(tab.getByRole("menuitem", { name: /^(Hochladen|Upload)$/ }));
      await tab.locator("dialog[open] .k2b-dropzone").waitFor();
      await tab.keyboard.press("Enter");
      await (await chooser).setFiles([{ name: "Saatplan 2027.pdf", mimeType: "application/pdf", buffer: Buffer.from("made up") }]);
      await tab.locator('[data-slot="below"] .k2-bar').waitFor();
    },
  },
  {
    name: "storages-unread",
    files(locale) {
      const files = usual(locale);
      files.before = ({ path }) => (path === "/storages" ? "offline" : undefined);
      return files;
    },
    path: `/app/files/${GARDEN}`,
    async then(tab, _files, width) {
      // On the phone the title's menu says it, which belongs to the shell and does not run here.
      const unread = tab.getByText(/Die Ablagen konnten nicht geladen werden|The storages could not be loaded/).first();
      await unread.waitFor({ state: width < 1024 ? "attached" : "visible" });
    },
  },
];

describe("Files in the Cloud shell", () => {
  for (const { name, files: make, path, then } of scenes)
    test(`${name} keeps the layout rules, wide and on the phone`, async () => {
      for (const locale of ["de", "en"] as const)
        for (const width of [1440, 390]) {
          const files = make(locale);
          const { tab, context, errors } = await openFiles(browser, files, { path, width, locale });
          try {
            await then?.(tab, files, width);
            await settled(tab);
            if (shots) await tab.screenshot({ path: join(shots, `${name}-${locale}-${width}.png`) });
            const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
            const sideways = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            expect({ locale, width, problems: layout.problems, sideways, errors }).toEqual({
              locale,
              width,
              problems: [],
              sideways: 0,
              errors: [],
            });
            if (locale === "de") expect({ width, axe: await axeViolations(tab) }).toEqual({ width, axe: [] });
          } finally {
            await context.close();
          }
        }
    }, 120_000);
});
