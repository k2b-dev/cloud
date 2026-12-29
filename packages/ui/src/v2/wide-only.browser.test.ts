import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-wide-only.client";
import { measureV2Layout } from "./testing";

// A task for a wide screen only (test/v2-wide-only.client.tsx): `Pane wideOnly` shows its content on a wide screen and
// one sentence in its place on the phone, under the pane's head; `Button wideOnly` is there on a wide screen only.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-wide-only.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, which?: "text" | "center" | "note") => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (which) await page.evaluate((value) => Object.assign(window, { __k2WideCase: value }), which);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const sentence = "Tabellen richtest du am Computer ein.";

test("1440: the task's content and its deed are there, the sentence for the phone is not", async () => {
  await withPage(1440, async (page) => {
    await page.getByText("Name, Firma, E-Mail").waitFor();
    await page.getByRole("link", { name: "Tabelle einrichten" }).waitFor();
    await page.getByText("zuletzt heute").waitFor();
    await page.getByText(sentence).waitFor({ state: "hidden" });
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("390: the pane says one sentence under its head in place of its content, and the deed is not there", async () => {
  await withPage(390, async (page) => {
    const pane = page.getByRole("region", { name: "Felder" });
    await pane.getByText(sentence).waitFor();
    await pane.getByText("Name, Firma, E-Mail").waitFor({ state: "hidden" });
    // the pane keeps its head
    await pane.getByText("Felder", { exact: true }).first().waitFor();
    await page.getByRole("link", { name: "Tabelle einrichten" }).waitFor({ state: "hidden" });
    // words beside the deed give way as it does (`Text wideOnly`)
    await page.getByText("zuletzt heute").waitFor({ state: "hidden" });
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("a bar for the phone only (`Bar phoneOnly`) stands under the head there, and takes no room on a wide screen", async () => {
  for (const [width, height] of [
    [1440, 0],
    [390, 40],
  ] as const)
    await withPage(width, async (page) => {
      const words = page.getByText("zuletzt heute, am Telefon");
      await words.waitFor({ state: height ? "visible" : "hidden" });
      const slot = page.locator('[data-slot="status"]', { has: words });
      expect(await slot.evaluate((element) => Math.round(element.getBoundingClientRect().height))).toBe(height);
    });
});

test("390: loose words in the pane (as while it loads) give way with its content, also for assistive technology", async () => {
  await withPage(
    390,
    async (page) => {
      await page.getByText(sentence).waitFor();
      await page.getByText("Wird geladen …").waitFor({ state: "hidden" });
      const snapshot = await page.locator("body").ariaSnapshot();
      expect(snapshot).not.toContain("Wird geladen");
    },
    "text",
  );
});

test("1440: a centred start for a wide screen only stands as one without it: in the middle, its last section without a line", async () => {
  await withPage(
    1440,
    async (page) => {
      const look = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-split > .k2-pane")].map((pane) => {
          const lead = pane.querySelector<HTMLElement>(".k2-scroll > .k2-text")!;
          const section = pane.querySelector<HTMLElement>(".k2-scroll > .k2-sec")!;
          return {
            top: Math.round(lead.getBoundingClientRect().top - pane.getBoundingClientRect().top),
            line: getComputedStyle(section).borderBottomWidth,
          };
        }),
      );
      expect(look.length).toBe(2);
      expect(look[1]).toEqual(look[0]);
    },
    "center",
  );
});

test("390: a note with a title says it above its sentence, in the middle, with its way out; 1440 shows the content", async () => {
  await withPage(
    390,
    async (page) => {
      const pane = page.getByRole("region", { name: "Felder" });
      const title = pane.getByRole("heading", { name: "Tabellen richtest du am Computer ein" });
      await title.waitFor();
      await pane.getByText("Auf dem Telefon arbeitest du mit den Datensätzen.", { exact: false }).waitFor();
      expect(await pane.getByRole("link", { name: "Zur Tabelle" }).getAttribute("href")).toBe("#tabelle");
      await pane.getByText("Name, Firma, E-Mail").waitFor({ state: "hidden" });
      const centred = await title.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const column = element.closest(".k2-pane")!.getBoundingClientRect();
        return Math.abs(box.left - column.left - (column.right - box.right)) <= 1;
      });
      expect(centred).toBe(true);
      const motif = pane.locator(".k2-ill");
      expect(await motif.getAttribute("data-name")).toBe("preview");
      expect(await motif.evaluate((element) => element.getBoundingClientRect().width)).toBe(160);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    },
    "note",
  );
  await withPage(
    1440,
    async (page) => {
      await page.getByText("Name, Firma, E-Mail").waitFor();
      await page.getByRole("heading", { name: "Tabellen richtest du am Computer ein" }).waitFor({ state: "hidden" });
    },
    "note",
  );
});
