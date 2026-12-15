import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-action.client";
import type { ToastOptions } from "./toast";

// A toast's own button (test/v2-toast-action.client.tsx): a link to what a deed made ("Zum Ziel" after a move to another
// space, as Spaces' wormholes need) or a deed in words of its own; either closes the toast, and a toast keeps one action besides Close.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-toast-action.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, mode = "workspace", touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  page.setDefaultTimeout(2000);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  if (mode !== "workspace")
    await page.evaluate((mode) => {
      window.location.hash = mode;
    }, mode);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return page;
};

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("no box");
  return found;
};
// An action is a deed or a link, never both: the one would be dropped without a word.
test("an action with both an address and an onClick does not type-check", () => {
  const both: ToastOptions = {
    action: {
      label: "Zum Ziel",
      href: "#ziel",
      // @ts-expect-error a link takes no onClick
      onClick: () => {},
    },
  };
  expect(both.action?.label).toBe("Zum Ziel");
});

const gone = (page: Page) => page.waitForFunction(() => !document.querySelector(".k2-toast"));
const buttonsOf = (toast: Locator) =>
  toast.evaluate((element) => [...element.querySelectorAll(".k2-btn")].map((button) => `${button.localName} ${button.textContent}`));

for (const mode of ["workspace", "standalone", "region"])
  test(`the app dismisses only its Undo toast without running Undo (${mode})`, async () => {
    const page = await open(1440, mode);
    try {
      const id = await page.evaluate(() => {
        const id = window.__k2Toast("Karte entfernt", {
          undo: () => {
            window.__k2Deeds = ["undo"];
          },
        });
        window.__k2Toast("Bericht gespeichert");
        return id;
      });
      const removed = page.locator(".k2-toast", { hasText: "Karte entfernt" });
      const other = page.locator(".k2-toast", { hasText: "Bericht gespeichert" });
      await removed.waitFor();
      await other.waitFor();
      await page.evaluate((id) => {
        window.__k2Toast.dismiss(id);
        window.__k2Toast.dismiss(id);
        window.__k2Toast.dismiss("unknown");
      }, id);
      await removed.waitFor({ state: "detached" });
      expect(await page.getByRole("button", { name: "Rückgängig" }).count()).toBe(0);
      await other.waitFor({ state: "visible" });
      expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const width of [1440, 390])
  test(`at ${width} a toast's link leads to what the deed made, looks like its other buttons, and closes the toast`, async () => {
    const page = await open(width);
    try {
      await page.getByRole("button", { name: "Erstellen" }).click();
      const toast = page.locator(".k2-toast");
      await toast.waitFor();
      await settled(page);
      const deed = await box(toast.getByRole("button", { name: "Anzeigen" }));
      await toast.getByRole("button", { name: "Anzeigen" }).click();
      await gone(page);
      expect(await page.evaluate(() => window.__k2Deeds)).toEqual(["show"]);

      await page.getByRole("button", { name: "Verschieben" }).click();
      await toast.waitFor();
      await settled(page);
      const link = toast.getByRole("link", { name: "Zum Ziel" });
      expect(await link.getAttribute("href")).toBe("#ziel");
      expect(await buttonsOf(toast)).toEqual(["a Zum Ziel", "button "]);
      // the link stands where and as tall as a deed's button, in a toast of the usual height
      expect((await box(link)).height).toBe(deed.height);
      expect((await box(toast)).height).toBe(54);
      await link.click();
      await gone(page);
      expect(await page.evaluate(() => window.location.hash)).toBe("#ziel");
    } finally {
      await page.close();
    }
  });

test("a toast's link is reached by keys and followed with Enter, and Undo is the only action, and an empty address is a link", async () => {
  const page = await open(1440);
  try {
    await page.getByRole("button", { name: "Verschieben" }).click();
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await toast.getByRole("link", { name: "Zum Ziel" }).focus();
    await page.keyboard.press("Enter");
    await gone(page);
    expect(await page.evaluate(() => window.location.hash)).toBe("#ziel");

    await page.getByRole("button", { name: "Löschen" }).click();
    await toast.waitFor();
    expect(await buttonsOf(toast)).toEqual(["button Rückgängig", "button "]);
    await toast.getByRole("button", { name: "Rückgängig" }).click();
    await gone(page);
    expect(await page.evaluate(() => window.__k2Deeds)).toEqual(["undo"]);

    // an empty address is this page, and still a link, not a button that only closes the toast
    await page.getByRole("button", { name: "Prüfen" }).click();
    await toast.waitFor();
    expect(await buttonsOf(toast)).toEqual(["a Neu laden", "button "]);
    expect(await toast.getByRole("link", { name: "Neu laden" }).getAttribute("href")).toBe("");
  } finally {
    await page.close();
  }
});

// `keep` holds a toast whose Retry or Undo carries input that would otherwise be lost (Spaces: a comment's text whose
// dialog has closed). A report alone is never kept, keys reach and close a kept toast, and it goes with the page.
for (const width of [1440, 390])
  test(`at ${width} a kept toast with Retry stays past five seconds, F6 reaches it and Escape closes it without Retry; keep without Retry or Undo still goes`, async () => {
    const page = await open(width);
    try {
      // the page's own clock, so the five seconds pass at once
      await page.clock.install();
      await page.evaluate(() => {
        window.__k2Toast("Kommentar nicht gespeichert", {
          status: "bad",
          keep: true,
          retry: () => {
            window.__k2Deeds = [...(window.__k2Deeds ?? []), "retry"];
          },
        });
        window.__k2Toast("Bericht gespeichert", { status: "ok", keep: true });
      });
      const kept = page.locator(".k2-toast", { hasText: "Kommentar nicht gespeichert" });
      const report = page.locator(".k2-toast", { hasText: "Bericht gespeichert" });
      await kept.waitFor();
      await report.waitFor();
      await page.clock.runFor(6_000);
      await report.waitFor({ state: "detached" });
      await page.clock.runFor(60_000);
      await kept.waitFor({ state: "visible" });

      // keys alone: F6 from the page reaches the kept toast, Escape closes it and runs nothing
      await page.getByRole("button", { name: "Verschieben" }).focus();
      await page.keyboard.press("F6");
      await page.waitForFunction(() => document.activeElement?.closest(".k2-toast")?.textContent?.includes("Kommentar") === true);
      await page.keyboard.press("Escape");
      await gone(page);
      expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual([]);
    } finally {
      await page.close();
    }
  });

// A kept toast closes by pointer and touch too: its close button runs nothing and hands the focus back.
for (const width of [1440, 390])
  test(`at ${width} a kept toast has a close button that closes it without Retry and gives the focus back; a timed Undo has Close too`, async () => {
    const page = await open(width);
    try {
      const keep = () =>
        page.evaluate(() =>
          window.__k2Toast("Kommentar nicht gespeichert", {
            status: "bad",
            keep: true,
            retry: () => {
              window.__k2Deeds = [...(window.__k2Deeds ?? []), "retry"];
            },
          }),
        );
      // keys: from a control of the page into the toast and onto its close button; Enter closes it, runs nothing, and
      // the focus is back where it came from
      await keep();
      const kept = page.locator(".k2-toast", { hasText: "Kommentar nicht gespeichert" });
      await kept.waitFor();
      expect(await buttonsOf(kept)).toEqual(["button Erneut versuchen", "button "]);
      const close = kept.getByRole("button", { name: "Schließen" });
      // as tall as the text button beside it and on its line; on a wide screen the toast keeps its usual height (on the
      // phone its words may take a second line)
      await settled(page);
      const retryBox = await box(kept.getByRole("button", { name: "Erneut versuchen" }));
      const closeBox = await box(close);
      expect(closeBox.height).toBe(retryBox.height);
      expect(closeBox.y).toBe(retryBox.y);
      expect(closeBox.x).toBeGreaterThan(retryBox.x + retryBox.width);
      expect((await box(kept)).height).toBeGreaterThanOrEqual(54);
      await page.getByRole("button", { name: "Verschieben" }).focus();
      await page.keyboard.press("F6");
      await page.waitForFunction(() => document.activeElement?.closest(".k2-toast")?.textContent?.includes("Kommentar") === true);
      await close.focus();
      await page.keyboard.press("Enter");
      await gone(page);
      expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual([]);
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Verschieben");

      // a pointer: the toast goes and Retry does not run; a timed action can be closed too
      await keep();
      await page.evaluate(() => window.__k2Toast("Karte entfernt", { undo: () => {} }));
      const plain = page.locator(".k2-toast", { hasText: "Karte entfernt" });
      await kept.waitFor();
      await plain.waitFor();
      expect(await buttonsOf(plain)).toEqual(["button Rückgängig", "button "]);
      await close.click();
      await kept.waitFor({ state: "detached" });
      expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const mode of ["workspace", "standalone"])
  test(`a kept toast goes when the page does (${mode})`, async () => {
    const page = await open(1440, mode);
    try {
      await page.evaluate(() => window.__k2Toast("Link nicht gespeichert", { status: "bad", keep: true, retry: () => {} }));
      await page.locator(".k2-toast").waitFor();
      await page.evaluate(() => window.__k2Leave?.());
      await gone(page);
    } finally {
      await page.close();
    }
  });

// A phone's finger: Close and Retry each take a 44 px area, and the two areas never cover each other.
test("at 390 with touch, Close and Retry each take a 44 px area that does not cover the other's", async () => {
  const page = await open(390, "workspace", true);
  try {
    expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
    const keep = () =>
      page.evaluate(() =>
        window.__k2Toast("Kommentar nicht gespeichert", {
          status: "bad",
          keep: true,
          retry: () => {
            window.__k2Deeds = [...(window.__k2Deeds ?? []), "retry"];
          },
        }),
      );
    await keep();
    const kept = page.locator(".k2-toast", { hasText: "Kommentar nicht gespeichert" });
    await kept.waitFor();
    await settled(page);
    const close = await box(kept.getByRole("button", { name: "Schließen" }));
    const retry = await box(kept.getByRole("button", { name: "Erneut versuchen" }));
    const toast = await box(kept);
    /** The button a finger at this point presses, by its name. */
    const owner = (x: number, y: number) =>
      page.evaluate(
        ([x, y]) => {
          const button = document.elementFromPoint(x!, y!)?.closest(".k2-btn");
          return button ? (button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "") : null;
        },
        [x, y],
      );
    const middle = close.y + close.height / 2;
    const across = close.x + close.width / 2;
    // 12 px apart; Close ends 8 px before the toast's end
    expect(close.x - (retry.x + retry.width)).toBe(12);
    expect(toast.x + toast.width - (close.x + close.width)).toBe(8);
    // Close: 44 px high and 44 px wide, from the middle of the gap to the toast's end
    expect(await owner(across, middle - 21)).toBe("Schließen");
    expect(await owner(across, middle + 21)).toBe("Schließen");
    expect(await owner(across, middle - 23)).toBeNull();
    expect(await owner(across, middle + 23)).toBeNull();
    expect(await owner(close.x + close.width + 7, middle)).toBe("Schließen");
    expect(await owner(close.x - 5, middle)).toBe("Schließen");
    // Retry: the other half of the gap, and 44 px high as well
    expect(await owner(close.x - 7, middle)).toBe("Erneut versuchen");
    expect(await owner(retry.x + retry.width / 2, middle - 21)).toBe("Erneut versuchen");
    expect(await owner(retry.x + retry.width / 2, middle + 21)).toBe("Erneut versuchen");

    // real taps at the edges: beside Close it closes and runs nothing; beside Retry it tries again
    await page.touchscreen.tap(close.x - 5, middle + 20);
    await kept.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual([]);
    await keep();
    await kept.waitFor();
    await settled(page);
    await page.touchscreen.tap(close.x - 7, middle - 20);
    await kept.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__k2Deeds ?? [])).toEqual(["retry"]);
  } finally {
    await page.close();
  }
});

// Spaces #921: Ctrl+Z (⌘Z) takes the newest deed back while its toast stands, as the toast's Undo would.
for (const mode of ["workspace", "standalone", "region"]) {
  test(`Ctrl+Z presses the newest standing Undo, never while typing, in a dialog, or once the toast went (${mode})`, async () => {
    const page = await open(1440, mode);
    const deeds = () => page.evaluate(() => window.__k2Deeds ?? []);
    const show = (name: string, undo = true) =>
      page.evaluate(
        ({ name, undo }) => {
          const did = () => (window.__k2Deeds = [...(window.__k2Deeds ?? []), name]);
          return window.__k2Toast(`${name} gelöscht`, undo ? { undo: did } : { action: { label: "Anzeigen", onClick: did } });
        },
        { name, undo },
      );
    try {
      await show("Karte A");
      await show("Karte B");
      await page.locator(".k2-toast", { hasText: "Karte B gelöscht" }).waitFor();
      await page.keyboard.press("Control+z");
      await page.locator(".k2-toast", { hasText: "Karte B gelöscht" }).waitFor({ state: "detached" });
      expect(await deeds()).toEqual(["Karte B"]);
      await page.keyboard.press("Meta+z");
      await gone(page);
      expect(await deeds()).toEqual(["Karte B", "Karte A"]);
      // nothing stands any more, and a toast without Undo is no deed to take back
      await page.keyboard.press("Control+z");
      const report = await show("Bericht", false);
      await page.locator(".k2-toast", { hasText: "Bericht gelöscht" }).waitFor();
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+Shift+z");
      expect(await deeds()).toEqual(["Karte B", "Karte A"]);
      await page.evaluate((id) => window.__k2Toast.dismiss(id), report);
      await gone(page);

      // an Undo folded behind a newer report still answers
      await show("Karte D");
      const later = await show("Bericht", false);
      await page.locator(".k2-toast", { hasText: "Bericht gelöscht" }).waitFor();
      await page.keyboard.press("Control+z");
      await page.locator(".k2-toast", { hasText: "Karte D gelöscht" }).waitFor({ state: "detached" });
      expect(await deeds()).toEqual(["Karte B", "Karte A", "Karte D"]);
      await page.evaluate((id) => window.__k2Toast.dismiss(id), later);
      await gone(page);

      // a field keeps its own Undo, and so does a dialog over the page
      await show("Karte C");
      await page.evaluate(() => {
        const field = document.createElement("input");
        field.setAttribute("aria-label", "Notiz");
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        const button = document.createElement("button");
        button.textContent = "Im Dialog";
        dialog.append(button);
        document.body.append(field, dialog);
      });
      await page.getByRole("textbox", { name: "Notiz" }).focus();
      await page.keyboard.press("Control+z");
      await page.getByRole("button", { name: "Im Dialog" }).focus();
      await page.keyboard.press("Control+z");
      expect(await deeds()).toEqual(["Karte B", "Karte A", "Karte D"]);
      await page.locator(".k2-toast", { hasText: "Karte C gelöscht" }).waitFor();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("Control+z");
      await gone(page);
      expect(await deeds()).toEqual(["Karte B", "Karte A", "Karte D", "Karte C"]);
    } finally {
      await page.close();
    }
  });

  test(`Ctrl+Z that the app already used (defaultPrevented) presses no toast's Undo (${mode})`, async () => {
    const page = await open(1440, mode);
    const deeds = () => page.evaluate(() => window.__k2Deeds ?? []);
    try {
      await page.evaluate(() =>
        window.__k2Toast("Karte E gelöscht", { undo: () => (window.__k2Deeds = [...(window.__k2Deeds ?? []), "Karte E"]) }),
      );
      await page.locator(".k2-toast", { hasText: "Karte E gelöscht" }).waitFor();
      // a board of the app that takes Ctrl+Z back itself: no field, no dialog, only its own key handler
      await page.evaluate(() => {
        const board = document.createElement("div");
        board.tabIndex = 0;
        board.setAttribute("aria-label", "Tafel");
        board.addEventListener("keydown", (event) => {
          if (event.key.toLowerCase() === "z" && (event.ctrlKey || event.metaKey)) event.preventDefault();
        });
        document.body.append(board);
        board.focus();
      });
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Meta+z");
      expect(await deeds()).toEqual([]);
      await page.locator(".k2-toast", { hasText: "Karte E gelöscht" }).waitFor();
      // once the board lets the key go, the toast's Undo answers again
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("Control+z");
      await gone(page);
      expect(await deeds()).toEqual(["Karte E"]);
    } finally {
      await page.close();
    }
  });
}

for (const width of [1440, 390])
  test(`${width}: a repeated compact confirmation moves to the bottom for five fresh seconds without merging two Undo actions`, async () => {
    const page = await open(width);
    try {
      await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
      const first = await page.evaluate(() => window.__k2Toast("Kopiert", { status: "ok" }));
      const compact = page.locator(".k2-toast[data-compact]");
      await compact.waitFor();
      await page.clock.runFor(3000);
      await page.evaluate((first) => {
        for (const id of ["A", "B"]) window.__k2Toast("Karte entfernt", { undo: () => (window.__k2Deeds = [id]), keep: true });
        window.__k2Toast("Kopiert", { status: "ok" });
        window.__k2Toast.dismiss(first);
      }, first);
      await settled(page);
      const actions = page.locator(".k2-toast", { hasText: "Karte entfernt" });
      expect(await actions.count()).toBe(2);
      expect(await compact.count()).toBe(1);
      expect(await buttonsOf(compact)).toEqual([]);
      const recent = await box(compact);
      const prior = await box(actions.first());
      expect(recent.y - prior.y - prior.height).toBe(8);
      expect(recent.x + recent.width).toBe(width - (width === 390 ? 10 : 16));
      expect(recent.width).toBeLessThan(prior.width);
      await page.clock.runFor(3000);
      expect(await compact.isVisible()).toBe(true);
      await page.clock.runFor(2500);
      await compact.waitFor({ state: "detached" });
      await page.keyboard.press("Control+z");
      expect(await page.evaluate(() => window.__k2Deeds)).toEqual(["B"]);
    } finally {
      await page.close();
    }
  });
