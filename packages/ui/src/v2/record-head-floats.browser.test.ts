import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-floats.client";
import { measureV2Layout } from "./testing";

// The main deed of an open record shows once on the phone (test/v2-record-head-floats.client.tsx): where the
// workspace's floating button repeats it, its twin in the head (`Button floats`) leaves the head and its line, and
// the "…" holds every other deed; where the workspace has no floating button (an open group), the head keeps it. A twin
// that holds the focus as the page narrows to the phone hands it to the head's "…".

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-floats.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, which: "fab" | "none", scrolls = false) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.evaluate(
    ({ which, scrolls }) => {
      window.__floatsCase = which;
      window.__floatsScrolls = scrolls;
    },
    { which, scrolls },
  );
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return { page, errors };
};

/** The head's deeds in sight, the floating button's, and the twin in sight in the head or its line. */
const deeds = (page: import("playwright").Page) =>
  page.evaluate(() => {
    const seen = (element: Element) => element.getClientRects().length > 0;
    const top = document.querySelector<HTMLElement>(".k2-ohead-top")!;
    const end = [...top.querySelectorAll<HTMLElement>(":scope > .k2-ohead-end .k2-btn")].filter(seen);
    return {
      head: end.map((deed) => deed.getAttribute("aria-label") ?? deed.textContent?.trim() ?? ""),
      fab: [...document.querySelectorAll(".k2-ws > .k2-fab")].filter(seen).map((button) => button.textContent?.trim()),
      twins: [...document.querySelectorAll(":is(.k2-ohead-top, .k2-ohead-line) [data-floats]")].filter(seen).length,
    };
  });

test(`390 px with a floating button: the head shows its twin nowhere, and the "…" holds every other deed`, async () => {
  const { page, errors } = await open(390, "fab");
  try {
    const now = await deeds(page);
    expect(now.fab).toEqual(["Auf dem iPad unterschreiben"]);
    expect(now.twins).toBe(0);
    expect(now.head).not.toContain("Auf dem iPad unterschreiben");
    expect(now.head).toContain("Weitere Aktionen");
    // the keyboard never reaches the twin: through the head from its first deed to its last
    const reached: string[] = [];
    await page.locator(".k2-ohead-end .k2-btn").first().focus();
    for (let step = 0; step < 4; step++) {
      reached.push(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-floats") ?? "-"));
      await page.keyboard.press("Tab");
    }
    expect(reached).not.toContain("");
    // what the head does not show, the "…" holds; never the main deed, which floats
    await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").click();
    const entries = (await page.getByRole("menuitem").allTextContents()).map((entry) => entry.trim());
    await page.keyboard.press("Escape");
    expect([...now.head, ...entries]).toEqual(expect.arrayContaining(["Bearbeiten", "Vorschau als PDF", "Entwurf löschen"]));
    expect(entries).not.toContain("Auf dem iPad unterschreiben");
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("390 px without a floating button (an open group): the head keeps its main deed", async () => {
  const { page, errors } = await open(390, "none");
  try {
    const now = await deeds(page);
    expect(now.fab).toEqual([]);
    expect(now.twins).toBe(1);
    expect(now.head).toContain("Mitglied");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("390 px with a floating button: the line of a head that scrolled away shows no twin either", async () => {
  const { page, errors } = await open(390, "fab", true);
  try {
    await page.evaluate(async () => {
      const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      column.scrollTop = 800;
      await new Promise<void>((done) => column.addEventListener("scroll", () => done(), { once: true }));
    });
    await settled(page);
    const line = await page.evaluate(() => {
      const shown = document.querySelector(".k2-ohead-line");
      return {
        line: shown ? shown.getClientRects().length > 0 : false,
        twins: [...(shown?.querySelectorAll("[data-floats]") ?? [])].filter((twin) => twin.getClientRects().length > 0).length,
      };
    });
    expect(line).toEqual({ line: true, twins: 0 });
    expect((await deeds(page)).twins).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("1440 px: the head shows its main deed, also beside a floating button", async () => {
  const { page, errors } = await open(1440, "fab");
  try {
    const now = await deeds(page);
    expect(now.twins).toBe(1);
    expect(now.head).toContain("Auf dem iPad unterschreiben");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const which of ["fab", "none"] as const)
  test(`${which}: a twin with the focus as the page narrows to the phone ${which === "fab" ? "hands it to the head's “…”" : "keeps it"}`, async () => {
    const { page, errors } = await open(1024, which);
    try {
      await page.locator(".k2-ohead-top [data-floats]").focus();
      await page.setViewportSize({ width: 390, height: 800 });
      await settled(page);
      const focused = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return { label: active?.getAttribute("aria-label") ?? active?.textContent?.trim(), twin: active?.hasAttribute("data-floats") };
      });
      expect(focused).toEqual(which === "fab" ? { label: "Weitere Aktionen", twin: false } : { label: "Mitglied", twin: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

// The browser may hide the twin and drop its focus before any event says the page narrowed (as Chromium did in CI):
// the focus that fell to the page still goes to the head's "…" once the new layout stands. A twin the person left on
// purpose while it was drawn hands nothing on.
for (const left of ["hidden first", "left on purpose"] as const)
  test(`fab: a twin ${left} as the page narrows ${left === "hidden first" ? "hands its focus to the head's “…”" : "takes no focus anywhere"}`, async () => {
    const { page, errors } = await open(1024, "fab");
    try {
      await page.locator(".k2-ohead-top [data-floats]").focus();
      await page.evaluate((left) => {
        if (left === "left on purpose") (document.activeElement as HTMLElement | null)?.blur();
        else document.head.insertAdjacentHTML("beforeend", "<style>.k2-ohead-top [data-floats] { display: none; }</style>");
      }, left);
      await settled(page);
      await page.setViewportSize({ width: 390, height: 800 });
      await settled(page);
      const active = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
      expect(active).toBe(left === "hidden first" ? "Weitere Aktionen" : "BODY");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
