import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchHookMs } from "../../../../../ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide } from "../_harness/lane-b.browser-page";

// Exporting a base and a new base from a file (mockup cloud-dev/grids-v2-neu v19, part 7) in a real browser at 1440
// and 390 px: the dialog carries the base's or the file's sign and facts in its head, the import shows each check as
// it runs and opens the base only when all are done, a failed import says why and that nothing was created, the rules
// of v2 and axe hold, and the worst case (long names, huge numbers) breaks nothing.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const dialog = "[role=dialog]";

describe("export of a base", () => {
  for (const view of [wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`shows the file it writes and what it holds (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/v2/export?variant=${variant}`);
        try {
          const head = tab.getByRole("dialog", { name: variant === "plain" ? "Werkstatt exportieren" : /exportieren$/ });
          await head.waitFor();
          await shoot(tab, `grids-v2-export-${variant}-light-${view.name}`);
          if (variant === "plain") {
            await expect(tab.locator(dialog).getByText("werkstatt-2026-11-30.sqlite")).toBeTruthy();
            expect(await tab.locator(`${dialog} .gt-meta`).textContent()).toBe("24 MB");
            expect(await tab.locator(`${dialog} .gt-lead`).textContent()).toBe(
              "Die Datei enthält alle 6 Tabellen mit Schema, Protokoll, Ansichten und Nummernkreisen. Rechte und Dateien sind nicht dabei.",
            );
            expect(await tab.getByRole("checkbox", { name: "Dateien als ZIP dazulegen (310 MB)" }).isChecked()).toBe(false);
          }
          // nothing in the dialog runs past its edge, also a file name without a place to break
          const overflow = await tab.evaluate((selector) => {
            const box = document.querySelector(selector)!.getBoundingClientRect();
            return [...document.querySelectorAll(`${selector} *`)].filter(
              (element) => element.getBoundingClientRect().right > box.right + 0.5,
            ).length;
          }, dialog);
          expect(overflow).toBe(0);
          await expectClean(tab, dialog);
          expect(await axeViolations(tab, dialog)).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("downloads with or without the files as the choice says", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/v2/export");
    try {
      await tab.getByRole("checkbox", { name: /Dateien als ZIP/ }).check();
      await tab.getByRole("button", { name: "Herunterladen" }).click();
      await tab.waitForFunction(() => document.body.dataset.download !== undefined);
      expect(JSON.parse((await tab.evaluate(() => document.body.dataset.download)) ?? "")).toEqual({ files: true });
      expect(await tab.locator(dialog).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});

describe("a new base from a file", () => {
  for (const view of [wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`shows every check as it runs and waits with "Base öffnen" (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/v2/import-running?variant=${variant}`);
        try {
          await tab.getByRole("dialog", { name: "Neue Base aus einer Datei" }).waitFor();
          await shoot(tab, `grids-v2-import-${variant}-light-${view.name}`);
          const checks = tab.locator(`${dialog} .gt-checks li`);
          expect(await checks.count()).toBe(4);
          if (variant === "plain") {
            expect(await checks.nth(1).innerText()).toContain("Alle 1.580 Datensätze und Verweise sind lesbar.");
            expect(await checks.nth(3).innerText()).toContain("Grids baut die Suche auf (410 von 642).");
            expect(await tab.locator(`${dialog} .gt-check[data-state=running]`).count()).toBe(1);
          }
          expect(await tab.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt (Kopie)");
          expect(await tab.getByRole("button", { name: "Base öffnen" }).isDisabled()).toBe(true);
          await expectClean(tab, dialog);
          expect(await axeViolations(tab, dialog)).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("opens the base under its new name once every check is done", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/v2/import-ready");
    try {
      const name = tab.getByRole("textbox", { name: "Name" });
      await name.fill("Werkstatt Süd");
      await tab.getByRole("button", { name: "Base öffnen" }).click();
      await tab.waitForFunction(() => document.body.dataset.opened !== undefined);
      expect(await tab.evaluate(() => document.body.dataset.opened)).toBe("Werkstatt Süd");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const view of [wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`a failed check stops the import and says nothing was created (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/v2/import-failed?variant=${variant}`);
        try {
          await tab.getByRole("dialog", { name: "Import abgebrochen" }).waitFor();
          await shoot(tab, `grids-v2-import-failed-${variant}-light-${view.name}`);
          if (variant === "plain")
            expect(await tab.locator(`${dialog} .gt-checks li`).nth(1).innerText()).toContain(
              "In RE-2026-00103 passt „Netto“ nicht zu „Positionen“.",
            );
          await expect(tab.getByText("Grids hat nichts angelegt.")).toBeTruthy();
          // the notice stands whole: its frame is drawn on all four sides, and its bottom edge lies inside the dialog's
          // scroller, never cut by it
          const frame = await tab.evaluate(() => {
            const notice = document.querySelector("[role=dialog] [data-k2-part=Notice]");
            if (!notice) return null;
            const style = getComputedStyle(notice);
            const box = notice.getBoundingClientRect();
            let clip = notice.parentElement;
            while (clip && !/(auto|hidden|scroll)/.test(getComputedStyle(clip).overflowY)) clip = clip.parentElement;
            return {
              widths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
              inside: clip
                ? box.bottom <= clip.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(clip).paddingBottom) + 0.5
                : true,
            };
          });
          expect(frame?.widths).toEqual(["1px", "1px", "1px", "1px"]);
          expect(frame?.inside).toBe(true);
          expect(await tab.getByRole("textbox", { name: "Name" }).count()).toBe(0);
          await tab.getByRole("button", { name: "Andere Datei" }).waitFor();
          await expectClean(tab, dialog);
          expect(await axeViolations(tab, dialog)).toEqual([]);
          await tab.getByRole("button", { name: "Andere Datei" }).click();
          expect(await tab.evaluate(() => document.body.dataset.otherFile)).toBe("true");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});
