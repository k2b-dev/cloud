import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { BASE_CREATE_MS, BASE_CREATE_WAIT_MS } from "../../../v2/create-budget";
import { EMPTY_BASE, FIXTURE_NOW, WERKSTATT_ACCESS, WERKSTATT_BASE, WERKSTATT_RETENTION } from "../_fixtures/bases";
import { templatesFixture } from "../_fixtures/templates";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  expectResizableColumn,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// The pages of a base on Grids v2 (slice 4), in a real browser inside the Cloud shell: the first start, the base's
// home (cloud-dev/w4-grids-home v3, p-home) and its settings with the head of cloud-dev/grids-v2-neu v20 (part 8 B).
// The test stands in for /api/grids/bases and checks what the pages send.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const HOME = `/app/grids/${WERKSTATT_BASE.id}`;
const EMPTY = `/app/grids/${EMPTY_BASE.id}`;
const SETTINGS = `${HOME}/einstellungen`;
const ACCESS = `${SETTINGS}/zugriff`;

type Call = { method: string; path: string; body: unknown };

/** Answers the base API with `answer` and records each call. */
const api = async (tab: Page, answer: (call: Call) => { status?: number; json?: unknown }) => {
  const calls: Call[] = [];
  await tab.route(`${origin}/api/grids/bases**`, (route) => {
    const request = route.request();
    const call = { method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() as unknown };
    calls.push(call);
    const { status = 200, json = null } = answer(call);
    return route.fulfill({ status, json });
  });
  return calls;
};

describe("Grids v2 › bases", () => {
  test("the context column has a full-height draggable separator", async () => {
    const { context, tab, errors } = await openV2(wide, HOME);
    try {
      await expectResizableColumn(tab, ".bh-feed");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("keeps the v2 rules and axe at 1440 and 390 px on every page", async () => {
    const pages: [string, string][] = [
      ["/app/grids", "bases-start"],
      [HOME, "bases-home"],
      [EMPTY, "bases-home-empty"],
      [SETTINGS, "bases-settings-allgemein"],
      [ACCESS, "bases-settings-zugriff"],
    ];
    for (const view of [wide, phone])
      for (const [address, name] of pages) {
        const { context, tab, errors } = await openV2(view, address);
        try {
          if (address === SETTINGS && view.touch) {
            await tab.getByText("334 MB von 1 GB · Dateien 310 MB", { exact: true }).scrollIntoViewIfNeeded();
          }
          await shoot(tab, `${name}-light-${view.name}`);
          await expectClean(tab);
          // k2b-ui gap: a v2 `Section` heads itself with h3 and v2 has no h2 between it and a page's own h1 (axe's
          // best-practice "heading-order"); everything else holds on the whole page
          expect((await axeViolations(tab, "#root")).filter((found) => !found.startsWith("heading-order:"))).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 180_000);

  test("the home shows the base's head and its tables, each a way into the table", async () => {
    const { context, tab, errors } = await openV2(wide, HOME);
    try {
      expect(await tab.getByRole("heading", { level: 1 }).innerText()).toBe("Werkstatt");
      expect(await tab.getByText("6 Tabellen · 4 Mitglieder").count()).toBe(1);
      const places = tab.getByRole("table", { name: "Tabellen" });
      expect(await places.getByRole("link").allInnerTexts()).toEqual([
        "Aufträge",
        "Kunden",
        "Rechnungen",
        "Zahlungen",
        "Ersatzteile",
        "Termine",
      ]);
      expect(await places.getByRole("link", { name: "Rechnungen" }).getAttribute("href")).toBe(`${HOME}/rechnungen`);
      const feed = tab.locator(".bh-feed").getByRole("listitem");
      expect(await feed.first().getAttribute("data-k2-part")).toBe("Digest.Entry");
      expect(await feed.first().locator("time").getAttribute("datetime")).toBe("2026-11-30T09:28:00.000Z");
      const latest = feed.first().getByRole("link", { name: /A-0418 Inspektion/ });
      expect(await latest.getAttribute("href")).toContain("/auftraege/418");
      expect(await feed.nth(2).innerText()).toContain("Automatisch");
      expect(await feed.nth(2).getByRole("img", { name: "Code von Werkstatt" }).count()).toBe(1);
      await settled(tab);
      const edges = await tab.locator(".bh-feed").evaluate((root) => {
        const left = root.getBoundingClientRect().left;
        const heading = root.querySelector("h2")!;
        const people = [...root.querySelectorAll('[role="listitem"]')];
        return {
          title: heading.getBoundingClientRect().left - left,
          text: people.map((item) => item.querySelector("strong")!.getBoundingClientRect().left - left),
          fits: people.every((item) => item.scrollWidth <= item.clientWidth + 1),
        };
      });
      expect(edges.title).toBe(12);
      expect(new Set(edges.text.map(Math.round))).toEqual(new Set([38]));
      expect(edges.fits).toBe(true);
      // what waits: the drafts of a table that finalises, with the way to them
      const waits = tab.getByText("3 Rechnungen sind noch nicht finalisiert, die älteste seit Fr., 27.11.");
      await waits.waitFor({ state: "visible" });
      const look = tab.getByRole("link", { name: "Ansehen" });
      expect(await look.getAttribute("href")).toBe(`${HOME}/rechnungen?state=draft&art=tabelle`);
      // "Ansehen" speaks in the line's own tone, without an underline until the pointer comes
      expect(
        await look.evaluate((link) => [
          getComputedStyle(link).color === getComputedStyle(link.closest("li")!).color,
          getComputedStyle(link).textDecorationLine,
        ]),
      ).toEqual([true, "none"]);
      // each table bears the mark of the view it opens with, in the list and in the navigation
      for (const [name, icon] of [
        ["Ersatzteile", "layout-grid"],
        ["Termine", "calendar"],
        ["Rechnungen", "table"],
      ] as const) {
        expect(
          await places
            .locator("tr")
            .filter({ has: tab.getByRole("link", { name, exact: true }) })
            .locator(`.ti-${icon}`)
            .count(),
        ).toBe(1);
        expect(
          await tab
            .getByRole("navigation")
            .getByRole("link", { name: new RegExp(`^${name}`) })
            .locator(`.ti-${icon}`)
            .count(),
        ).toBe(1);
      }
      // the base's trash stands at the foot of the navigation
      expect(await tab.getByRole("navigation").getByRole("link", { name: "Papierkorb", exact: true }).getAttribute("href")).toBe(
        `${HOME}/-/papierkorb`,
      );
      // "Neu" in the head offers a new table, and a page or an automation with the assistant
      await tab.getByRole("button", { name: "Neu", exact: true }).click();
      await tab.getByRole("menuitem", { name: /Seite oder Automation mit Gustav/ }).waitFor({ state: "visible" });
      await tab.getByText("Gustav schreibt den Code der Base. Er läuft als „Code von Werkstatt“.").waitFor({ state: "visible" });
      await shoot(tab, "bases-home-neu-light-1440");
      await tab.getByRole("menuitem", { name: "Tabelle" }).click();
      await tab.getByRole("dialog", { name: "Neue Tabelle" }).waitFor();
      await tab.keyboard.press("Escape");
      await tab.getByRole("dialog", { name: "Neue Tabelle" }).waitFor({ state: "detached" });
      await tab.getByRole("button", { name: "Mehr zu dieser Base" }).click();
      expect(await tab.getByRole("menuitem", { name: "Einstellungen" }).getAttribute("href")).toBe(SETTINGS);
      // the base goes to the trash from its "…" too, after a question
      await tab.getByRole("menuitem", { name: "In den Papierkorb" }).click();
      await tab.getByRole("alertdialog", { name: "Werkstatt löschen?" }).waitFor({ state: "visible" });
      expect(await tab.getByRole("menu").count()).toBe(0);
      await tab.keyboard.press("Escape");
      await tab.getByRole("alertdialog").waitFor({ state: "detached" });
      await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Mehr zu dieser Base");
      // the dark theme: the base's colour and the sign of Code take the theme's lighter data colours
      await tab.emulateMedia({ colorScheme: "dark" });
      await tab.evaluate(
        () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
      );
      await settled(tab);
      await shoot(tab, "bases-home-dark-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone]) {
    test(`${view.name}: the delete confirmation owns Escape even before its first focus leaves the menu, and returns focus to its trigger`, async () => {
      const { context, tab, errors } = await openV2(view, HOME);
      try {
        const calls = await api(tab, () => ({ json: {} }));
        await tab.getByRole("button", { name: "Mehr zu dieser Base" }).click();
        await tab.getByRole("menuitem", { name: "In den Papierkorb" }).waitFor();
        await tab.evaluate(() => {
          const focus = HTMLElement.prototype.focus;
          HTMLElement.prototype.focus = function (...args) {
            if (this.closest('[role="alertdialog"]')) return;
            focus.apply(this, args);
          };
        });
        await tab.getByRole("menuitem", { name: "In den Papierkorb" }).click();
        await tab.getByRole("alertdialog", { name: "Werkstatt löschen?" }).waitFor({ state: "visible" });
        // A phone sheet can still be drawn during its exit animation after the menu has closed.
        expect(await tab.getByRole("button", { name: "Mehr zu dieser Base" }).getAttribute("aria-expanded")).toBe("false");
        await tab.keyboard.press("Escape");
        await tab.getByRole("alertdialog").waitFor({ state: "detached" });
        await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Mehr zu dieser Base");
        expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: a pending delete stays visible and cannot ask or send a second time`, async () => {
      const { context, tab, errors } = await openV2(view, HOME);
      let finish: (() => void) | undefined;
      try {
        let deletes = 0;
        await tab.route(`${origin}/api/grids/bases/**`, async (route) => {
          deletes++;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          await route.fulfill({ status: 503, json: {} });
        });
        const trigger = tab.getByRole("button", { name: "Mehr zu dieser Base" });
        const table = tab.getByRole("table", { name: "Tabellen" });
        const before = await table.boundingBox();
        await trigger.click();
        await tab.getByRole("menuitem", { name: "In den Papierkorb" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Löschen", exact: true }).click();
        await tab.getByRole("status").getByText("Wird verschoben…", { exact: true }).waitFor();
        expect(await table.boundingBox()).toEqual(before);
        await trigger.click();
        const remove = tab.getByRole("menuitem", { name: "In den Papierkorb" });
        await remove.waitFor();
        expect(await remove.getAttribute("aria-disabled")).toBe("true");
        await remove.dispatchEvent("click");
        expect(await tab.getByRole("alertdialog").count()).toBe(0);
        expect(deletes).toBe(1);
        await tab.keyboard.press("Escape");
        await remove.waitFor({ state: "detached" });
        // Compare the failure transition with the same overlay state: opening a phone sheet can scroll its ancestors.
        const pending = await table.boundingBox();
        finish?.();
        await tab.locator('[data-k2-part="Toast"]').getByText("Die Base ließ sich nicht löschen.", { exact: true }).waitFor();
        await tab.getByText("Wird verschoben…", { exact: true }).waitFor({ state: "detached" });
        expect(await table.boundingBox()).toEqual(pending);
        expect(errors).toEqual([]);
      } finally {
        finish?.();
        await context.close();
      }
    }, 60_000);
  }

  test("on the phone a table is a row of two lines with its entries at the end, and what waits says it short", async () => {
    const { context, tab, errors } = await openV2(phone, HOME);
    try {
      const row = tab.locator(".bh-list tr").filter({ has: tab.getByRole("link", { name: "Rechnungen", exact: true }) });
      expect(await row.innerText()).toBe("Rechnungen\n214\nCode von Werkstatt · vor 1 Std.");
      await tab.getByText("3 Rechnungen noch nicht finalisiert.").waitFor({ state: "visible" });
      await tab.getByText("3 Rechnungen sind noch nicht finalisiert", { exact: false }).waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("at 1024 px the last changes stand under the tables, and nothing scrolls sideways", async () => {
    const { context, tab, errors } = await openV2({ width: 1024, height: 768, touch: false, name: "1024" }, HOME);
    try {
      await shoot(tab, "bases-home-light-1024");
      const list = await tab.locator(".bh-list").boundingBox();
      const feed = await tab.locator(".bh-feed").boundingBox();
      expect(feed!.y).toBeGreaterThanOrEqual(list!.y + list!.height - 1);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone, { width: 1024, height: 768, touch: false, name: "1024" }]) {
    test(`at ${view.name} a base with more than a screen scrolls to its last table and its last change`, async () => {
      const { context, tab, errors } = await openV2(view, `${HOME}?viele`);
      try {
        // a person reaches an entry when the first box around it that holds more than it shows scrolls (`auto`,
        // `scroll`, or the window); a box that cuts its overflow away (`hidden`, as a Canvas does) hides it for good,
        // although a script could still scroll it there
        const scrolls = (element: Element | null) => {
          if (!element) return false;
          // On wide screens the entire activity column may already fit alongside the scrolling table.
          const rect = element.getBoundingClientRect();
          if (element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return true;
          for (let box = element.parentElement; box; box = box.parentElement) {
            if (box === document.body || box === document.documentElement) return true;
            if (box.scrollHeight <= box.clientHeight + 1) continue;
            const overflow = getComputedStyle(box).overflowY;
            if (overflow === "auto" || overflow === "scroll") return true;
            if (overflow !== "visible") return false;
          }
          return false;
        };
        const reachable = (target: ReturnType<Page["locator"]>) =>
          target.elementHandle().then((element) =>
            tab.waitForFunction(scrolls, element, { timeout: 2_000 }).then(
              () => true,
              () => false,
            ),
          );
        const table = tab.getByRole("table", { name: "Tabellen" });
        const links = table.locator("a.bh-open");
        const first = table.getByRole("link", { name: "Tabelle 1", exact: true });
        const last = table.getByRole("link", { name: "Tabelle 200", exact: true });
        await first.waitFor();
        expect(await links.count()).toBeLessThan(100);
        expect(await table.getAttribute("aria-rowcount")).toBe("251");
        await table.evaluate((element) => element.scrollIntoView({ block: "end" }));
        await last.waitFor({ timeout: 5000 });
        expect(await reachable(last)).toBe(true);
        await last.scrollIntoViewIfNeeded();
        await settled(tab);
        await last.click({ trial: true });
        expect(await last.getAttribute("href")).toBe(`${HOME}/tabelle_200`);
        expect(await last.getAttribute("aria-description")).toBe("Gruppe 50");
        expect(await links.count()).toBeLessThan(100);
        expect(await table.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
        await table.evaluate((element) => element.scrollIntoView({ block: "start" }));
        await first.waitFor({ timeout: 5000 });
        expect(await first.getAttribute("aria-description")).toBe("Gruppe 1");
        expect(await reachable(tab.locator(".bh-feed").getByRole("listitem").last())).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("an empty base says what a table is for and makes the first one at the base's version", async () => {
    const { context, tab, errors } = await openV2(wide, EMPTY);
    try {
      const calls = await api(tab, () => ({ json: { id: "geraete", name: "Geräte", schemaVersion: 2 } }));
      expect(await tab.getByText("Noch keine Tabelle.").count()).toBe(1);
      expect(await tab.getByText("0 Tabellen · 4 Mitglieder").count()).toBe(1);
      await tab.getByRole("button", { name: "Tabelle anlegen", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Neue Tabelle" });
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      expect(await dialog.innerText()).toContain("Die Tabelle braucht einen Namen.");
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("Geräte");
      // the dialog was opened in place, so the address alone does not tell that the table is there
      await Promise.all([
        tab.waitForResponse((response) => response.request().method() === "POST"),
        dialog.getByRole("textbox", { name: "Name der Tabelle" }).press("Enter"),
      ]);
      await tab.waitForURL(`${origin}${EMPTY}`);
      expect(calls).toEqual([{ method: "POST", path: `/api/grids/bases/${EMPTY_BASE.id}/tables`, body: { version: 1, name: "Geräte" } }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a refused table says whether the base has changed or another change only got in the way", async () => {
    for (const [language, retryable, says] of [
      ["de", true, "Es wurde nichts geändert, weil eine andere Änderung dazwischenkam: Versuche es noch einmal."],
      ["en", true, "Nothing was changed because another change got in the way: try again."],
      ["en", false, "The base changed in the meantime. Reload the page and try again."],
    ] as const) {
      const { context, tab, errors } = await openV2(wide, `${HOME}?new=table&lang=${language}`, async (tab) => {
        await tab.route("**/api/grids/bases/*/tables", (route) =>
          route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Internal diagnostic", ...(retryable ? { retryable } : {}) } }),
        );
      });
      try {
        const dialog = tab.getByRole("dialog");
        await dialog.getByRole("textbox").fill("Lieferanten");
        await dialog.getByRole("textbox").press("Enter");
        expect(await dialog.getByRole("alert").innerText()).toContain(says);
        expect(errors.filter((error) => !error.includes("409"))).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a table on its way holds its dialog until the base answers, and a refusal lets it go again", async () => {
    const answer = Promise.withResolvers<void>();
    const { context, tab, errors } = await openV2(wide, `${HOME}?new=table`, async (tab) => {
      await tab.route("**/api/grids/bases/*/tables", async (route) => {
        await answer.promise;
        await route.fulfill({ status: 409, json: { code: "CONFLICT" } });
      });
    });
    try {
      const dialog = tab.getByRole("dialog", { name: "Neue Tabelle" });
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("Lieferanten");
      await Promise.all([tab.waitForRequest("**/api/grids/bases/*/tables"), dialog.getByRole("button", { name: "Anlegen" }).click()]);
      const cancel = dialog.getByRole("button", { name: "Abbrechen" });
      expect(await cancel.isDisabled()).toBe(true);
      await tab.keyboard.press("Escape");
      await settled(tab);
      await dialog.waitFor({ state: "visible" });
      answer.resolve();
      await dialog.getByRole("alert").waitFor();
      await cancel.click();
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      answer.resolve();
      await context.close();
    }
  }, 60_000);

  test("Neu › Seiten asks the assistant once; without a panel for it the base's Code page says how to start", async () => {
    const asked = () => (window as unknown as { asked: string[] }).asked;
    /** The shell's panel, which takes the question; without it the shell of this page offers none. */
    const panel = async (tab: Page) => {
      await tab.addInitScript(() => {
        const providers: string[] = [];
        Object.assign(window, { asked: providers });
        window.addEventListener("cloud.panel.request", (event) => {
          const { detail } = event as CustomEvent<{ provider: string; accepted: boolean }>;
          detail.accepted = true;
          providers.push(detail.provider);
        });
      });
    };
    const { context, tab, errors } = await openV2(wide, `${HOME}?new=page`, panel);
    try {
      expect(await tab.evaluate(asked)).toEqual(["assistant"]);
      // the address asked once: a reload shows the home alone
      expect(tab.url()).toBe(`${origin}${HOME}`);
      await tab.reload();
      await tab.getByRole("button", { name: /^Base wechseln/ }).waitFor();
      await settled(tab);
      expect(await tab.evaluate(asked)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const without = await openV2(wide, `${HOME}?new=page`);
    try {
      await without.tab.waitForURL(`${origin}${HOME}/-/automationen`);
      expect(without.errors).toEqual([]);
    } finally {
      await without.context.close();
    }
  }, 60_000);

  test("Neu says what is missing to a person who may not make tables or pages here", async () => {
    for (const what of ["table", "page"]) {
      const { context, tab, errors } = await openV2(wide, `${HOME}?new=${what}&as=read`);
      try {
        await tab.getByRole("region", { name: "Benachrichtigungen" }).getByText("Dafür musst du die Base verwalten.").waitFor();
        expect(tab.url()).toBe(`${origin}${HOME}?as=read`);
        expect(await tab.getByRole("dialog").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("Neu › Tabelle opens the dialog from the address; a name the base has is said before anything is sent", async () => {
    const { context, tab, errors } = await openV2(wide, `${HOME}?new=table`);
    try {
      const calls = await api(tab, () => ({ status: 409, json: { message: "The fields changed in the meantime.", code: "CONFLICT" } }));
      const dialog = tab.getByRole("dialog", { name: "Neue Tabelle" });
      await dialog.waitFor();
      await settled(tab);
      const top = async () => Math.round((await dialog.boundingBox())?.y ?? 0);
      const before = await top();
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("kunden");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      expect(await dialog.innerText()).toContain("In dieser Base gibt es schon eine Tabelle mit diesem Namen.");
      // the error under the name grows the dialog down; it keeps its top, as every dialog a person works in does
      await settled(tab);
      expect(await top()).toBe(before);
      expect(calls).toEqual([]);
      // the base changed meanwhile: the server refuses the old version and the dialog says to reload
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("Lieferanten");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      await dialog.getByText("Die Base hat sich inzwischen geändert.", { exact: false }).waitFor();
      expect(calls.map((call) => call.body)).toEqual([{ version: 12, name: "Lieferanten" }]);
      // closed, the address no longer asks for the dialog: a reload shows the home without it
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await tab.waitForURL(`${origin}${HOME}`);
      await tab.reload();
      await tab.getByRole("button", { name: /^Base wechseln/ }).waitFor();
      expect(await dialog.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Allgemein renames the base with the unsaved bar, and the head follows", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const calls = await api(tab, (call) => ({ json: { ...WERKSTATT_BASE, name: (call.body as { name: string }).name } }));
      const name = tab.getByRole("textbox", { name: "Name" });
      await name.fill("Werkstatt Nord");
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await bar.getByRole("button", { name: "Speichern" }).click();
      await bar.waitFor({ state: "detached" });
      expect(calls).toEqual([
        {
          method: "PATCH",
          path: `/api/grids/bases/${WERKSTATT_BASE.id}`,
          body: { name: "Werkstatt Nord", icon: "tool", color: "orange" },
        },
      ]);
      expect(await tab.getByRole("heading", { level: 1 }).innerText()).toBe("Werkstatt Nord");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Allgemein changes the base's colour; the head's sign and the sidebar follow the save", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const calls = await api(tab, (call) => ({ json: { ...WERKSTATT_BASE, ...(call.body as object) } }));
      const sign = tab.locator(".gv-ohead .gv-mark");
      const before = await sign.evaluate((element) => getComputedStyle(element).color);
      const colours = tab.getByRole("group", { name: "Farbe" });
      expect(await colours.getByRole("button", { pressed: true }).getAttribute("aria-label")).toBe("Orange");
      await colours.getByRole("button", { name: "Rot" }).click();
      expect(await colours.getByRole("button", { pressed: true }).getAttribute("aria-label")).toBe("Rot");
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await bar.getByRole("button", { name: "Speichern" }).click();
      await bar.waitFor({ state: "detached" });
      expect(calls.map((call) => call.body)).toEqual([{ name: "Werkstatt", icon: "tool", color: "red" }]);
      expect(await sign.evaluate((element) => getComputedStyle(element).color)).not.toBe(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Allgemein draws the mockup's sections: the base, what it holds, what it keeps and its deletion", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const headings = await tab.locator(".bs h2").allInnerTexts();
      expect(headings).toEqual(["Base", "Speicher", "Aufbewahrung", "Gefahrenbereich"]);
      const page = await tab.locator(".bs").innerText();
      expect(page).toContain("334 MB von 1 GB · Dateien 310 MB");
      expect(page).toContain("Rechnungen und Zahlungen 10 Jahre · 4 Tabellen ohne Frist");
      expect(page).toContain("Betriebsprüfung 2026 · alle Tabellen · seit 27.11. von Anna Roth");
      expect(page).toContain("Löschsperre");
      const icons = tab.getByRole("button", { name: /^Symbol / });
      const calls = await api(tab, (call) => ({ json: { ...WERKSTATT_BASE, ...(call.body as object) } }));
      await icons.click();
      await tab.getByRole("searchbox").fill("Truck");
      await tab.getByRole("gridcell", { name: "Truck", exact: true }).click();
      expect(await icons.innerText()).toContain("Truck");
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await bar.getByRole("button", { name: "Speichern" }).click();
      await bar.waitFor({ state: "detached" });
      expect(calls.map((call) => call.body)).toEqual([{ name: "Werkstatt", icon: "truck", color: "orange" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a hold is set with its reason for one table, and released with a reason; each is sent once and shown in place", async () => {
    const lindqvist = { id: "88888888-8888-4888-8888-888888888888", reason: "Rechtsstreit Lindqvist", table: "Kunden" };
    // what the server says after each change: which drafts a hold keeps is its to count
    const reread = [
      { holds: [...WERKSTATT_RETENTION.holds, { ...lindqvist, since: "2026-12-05T09:00:00.000Z", by: "Anna Roth" }], held: 4 },
      { holds: [{ ...lindqvist, since: "2026-12-05T09:00:00.000Z", by: "Anna Roth" }], held: 2 },
    ];
    for (const width of [wide, phone]) {
      const { context, tab, errors } = await openV2(width, SETTINGS);
      try {
        let reads = 0;
        const calls = await api(tab, (call) =>
          call.method === "GET"
            ? {
                json: {
                  summary: { ...WERKSTATT_RETENTION, holds: reread[reads]!.holds },
                  expired: { records: 10, held: reread[reads++]!.held },
                },
              }
            : call.method === "POST"
              ? {
                  json: {
                    ...(call.body as object),
                    baseId: WERKSTATT_BASE.id,
                    createdAt: "2026-12-05T09:00:00.000Z",
                    createdBy: "account:anna",
                    releasedAt: null,
                    releasedBy: null,
                    releaseReason: null,
                  },
                }
              : { json: { released: true } },
        );
        await tab.getByRole("button", { name: "Sperre setzen" }).click();
        const dialog = tab.getByRole("dialog", { name: "Sperre setzen" });
        // the reason is the hold's name: without one nothing is sent
        await dialog.getByRole("button", { name: "Sperre setzen" }).click();
        await dialog.getByText("Die Sperre braucht einen Grund.").waitFor();
        expect(calls).toEqual([]);
        await dialog.getByRole("textbox", { name: "Grund" }).fill("Rechtsstreit Lindqvist");
        await dialog.getByRole("combobox", { name: "Gilt für" }).click();
        await tab.getByRole("option", { name: "Kunden" }).click();
        await dialog.getByRole("button", { name: "Sperre setzen" }).click();
        await dialog.waitFor({ state: "detached" });
        const row = tab.locator(".bs-row").filter({ hasText: "Frist erreicht" });
        // the count follows the change, read once again with the summary
        await row.getByText("10 Entwürfe · 4 davon gesperrt").waitFor();
        expect(calls.map(({ method, path }) => ({ method, path }))).toEqual([
          { method: "POST", path: `/api/grids/bases/${WERKSTATT_BASE.id}/retention/holds` },
          { method: "GET", path: `/api/grids/bases/${WERKSTATT_BASE.id}/retention/summary` },
        ]);
        const sent = calls[0]!.body as { id: string; scope: unknown; reason: string };
        expect(sent.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(sent).toEqual({
          id: sent.id,
          reason: "Rechtsstreit Lindqvist",
          scope: { type: "table", table: "kunden", tableId: "a2222222-2222-4222-8222-222222222222" },
        });
        const holds = tab.locator(".bs-holds");
        await holds.getByText("Rechtsstreit Lindqvist · Kunden · seit 05.12. von Anna Roth").waitFor();

        // the release names its hold and needs a reason, which the history keeps
        await holds.getByRole("button", { name: "Aufheben Betriebsprüfung 2026" }).click();
        const release = tab.getByRole("dialog", { name: "„Betriebsprüfung 2026“ aufheben?" });
        await release.getByRole("button", { name: "Aufheben" }).click();
        await release.getByText("Sag, warum die Sperre endet.").waitFor();
        await release.getByRole("textbox", { name: "Grund" }).fill("Prüfung abgeschlossen");
        await release.getByRole("button", { name: "Aufheben" }).click();
        await release.waitFor({ state: "detached" });
        await row.getByText("10 Entwürfe · 2 davon gesperrt").waitFor();
        expect(calls.slice(2)).toEqual([
          {
            method: "DELETE",
            path: `/api/grids/bases/${WERKSTATT_BASE.id}/retention/holds/77777777-7777-4777-8777-777777777777`,
            body: { reason: "Prüfung abgeschlossen" },
          },
          { method: "GET", path: `/api/grids/bases/${WERKSTATT_BASE.id}/retention/summary`, body: null },
        ]);
        await holds.getByText("Betriebsprüfung 2026").waitFor({ state: "detached" });
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a late release answers for its own hold: it never closes the dialog opened after it, and its hold stays saving", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const second = {
        id: "88888888-8888-4888-8888-888888888888",
        reason: "Rechtsstreit Lindqvist",
        since: "2026-12-05T09:00:00.000Z",
        by: "Anna Roth",
      };
      let reads = 0;
      let answer!: () => void;
      const late = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await tab.route(`${origin}/api/grids/bases**`, async (route) => {
        const method = route.request().method();
        if (method === "DELETE") await late;
        return route.fulfill({
          json:
            method === "GET"
              ? // after the set both holds stand; after A's release only B
                {
                  summary: { ...WERKSTATT_RETENTION, holds: reads++ ? [second] : [...WERKSTATT_RETENTION.holds, second] },
                  expired: { records: 10, held: 2 },
                }
              : method === "DELETE"
                ? { released: true }
                : {
                    ...(route.request().postDataJSON() as object),
                    id: second.id,
                    baseId: WERKSTATT_BASE.id,
                    createdAt: second.since,
                    createdBy: "account:anna",
                    releasedAt: null,
                    releasedBy: null,
                    releaseReason: null,
                  },
        });
      });
      // a second hold to open after the first one's release
      await tab.getByRole("button", { name: "Sperre setzen" }).click();
      const set = tab.getByRole("dialog", { name: "Sperre setzen" });
      await set.getByRole("textbox", { name: "Grund" }).fill(second.reason);
      await set.getByRole("button", { name: "Sperre setzen" }).click();
      await set.waitFor({ state: "detached" });
      const holds = tab.locator(".bs-holds");
      // A is sent and on its way; the person closes its dialog and opens B's
      await holds.getByRole("button", { name: "Aufheben Betriebsprüfung 2026" }).click();
      const a = tab.getByRole("dialog", { name: "„Betriebsprüfung 2026“ aufheben?" });
      await a.getByRole("textbox", { name: "Grund" }).fill("Prüfung abgeschlossen");
      await a.getByRole("button", { name: "Aufheben" }).click();
      await a.getByRole("button", { name: "Abbrechen" }).click();
      await a.waitFor({ state: "detached" });
      // A's dialog opened again shows its release still on its way
      await holds.getByRole("button", { name: "Aufheben Betriebsprüfung 2026" }).click();
      expect(await a.getByRole("button", { name: "Aufheben" }).getAttribute("aria-busy")).toBe("true");
      await a.getByRole("button", { name: "Abbrechen" }).click();
      await a.waitFor({ state: "detached" });
      await holds.getByRole("button", { name: "Aufheben Rechtsstreit Lindqvist" }).click();
      const b = tab.getByRole("dialog", { name: "„Rechtsstreit Lindqvist“ aufheben?" });
      await b.getByRole("textbox", { name: "Grund" }).fill("Vergleich geschlossen");
      answer();
      await holds.getByText("Betriebsprüfung 2026").waitFor({ state: "detached" });
      await tab.locator('[data-k2-part="Toast"]').getByText("„Betriebsprüfung 2026“ ist aufgehoben.").waitFor();
      // B stays open with what was typed, and can be sent
      await b.waitFor({ state: "visible" });
      expect(await b.getByRole("textbox", { name: "Grund" }).inputValue()).toBe("Vergleich geschlossen");
      expect(await b.getByRole("button", { name: "Aufheben" }).getAttribute("aria-busy")).not.toBe("true");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("re-reads after two releases that answer in reverse order keep the later one", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const second = {
        id: "88888888-8888-4888-8888-888888888888",
        reason: "Rechtsstreit Lindqvist",
        since: "2026-12-05T09:00:00.000Z",
        by: "Anna Roth",
      };
      // after the set: both holds; after A's release (answered last): B alone; after B's release: none
      const answers = [
        { holds: [...WERKSTATT_RETENTION.holds, second], held: 4 },
        { holds: [second], held: 2 },
        { holds: [], held: 0 },
      ];
      let reads = 0;
      let answerA!: () => void;
      const lateA = new Promise<void>((resolve) => {
        answerA = resolve;
      });
      let deliveredA!: () => void;
      const deliveredLate = new Promise<void>((resolve) => {
        deliveredA = resolve;
      });
      await tab.route(`${origin}/api/grids/bases**`, async (route) => {
        const request = route.request();
        const method = request.method();
        if (method === "GET") {
          const read = reads++;
          if (read === 1) await lateA;
          await route.fulfill({
            json: { summary: { ...WERKSTATT_RETENTION, holds: answers[read]!.holds }, expired: { records: 10, held: answers[read]!.held } },
          });
          if (read === 1) deliveredA();
          return;
        }
        return route.fulfill({
          json:
            method === "DELETE"
              ? { released: true }
              : {
                  ...(request.postDataJSON() as object),
                  id: second.id,
                  baseId: WERKSTATT_BASE.id,
                  createdAt: second.since,
                  createdBy: "account:anna",
                  releasedAt: null,
                  releasedBy: null,
                  releaseReason: null,
                },
        });
      });
      const row = tab.locator(".bs-row").filter({ hasText: "Frist erreicht" });
      const holds = tab.locator(".bs-holds");
      await tab.getByRole("button", { name: "Sperre setzen" }).click();
      const set = tab.getByRole("dialog", { name: "Sperre setzen" });
      await set.getByRole("textbox", { name: "Grund" }).fill(second.reason);
      await set.getByRole("button", { name: "Sperre setzen" }).click();
      await row.getByText("10 Entwürfe · 4 davon gesperrt").waitFor();
      for (const [name, reason] of [
        ["Betriebsprüfung 2026", "Prüfung abgeschlossen"],
        [second.reason, "Vergleich geschlossen"],
      ]) {
        await holds.getByRole("button", { name: `Aufheben ${name}` }).click();
        const dialog = tab.getByRole("dialog", { name: `„${name}“ aufheben?` });
        await dialog.getByRole("textbox", { name: "Grund" }).fill(reason!);
        await dialog.getByRole("button", { name: "Aufheben" }).click();
        await dialog.waitFor({ state: "detached" });
      }
      // B's read answered first: no hold, no held draft
      await row.getByText("10 Entwürfe", { exact: true }).waitFor();
      answerA();
      await deliveredLate;
      await tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      // A's late read is superseded: it brings neither B back nor its count
      expect(await row.getByText("10 Entwürfe", { exact: true }).count()).toBe(1);
      expect(await holds.getByText(second.reason).count()).toBe(0);
      expect(reads).toBe(3);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a hold that cannot be set says why in its dialog and keeps what was typed", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      await api(tab, () => ({ status: 403, json: { error: { code: "FORBIDDEN", message: "x" } } }));
      await tab.getByRole("button", { name: "Sperre setzen" }).click();
      const dialog = tab.getByRole("dialog", { name: "Sperre setzen" });
      await dialog.getByRole("textbox", { name: "Grund" }).fill("Betriebsprüfung 2027");
      await dialog.getByRole("button", { name: "Sperre setzen" }).click();
      await dialog.getByText("Dafür musst du die Base verwalten.").waitFor();
      expect(await dialog.getByRole("textbox", { name: "Grund" }).inputValue()).toBe("Betriebsprüfung 2027");
      expect(await tab.locator(".bs-holds").innerText()).not.toContain("Betriebsprüfung 2027");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("what rsql and the retention tables cannot answer is said, the rest of the page stays", async () => {
    const { context, tab, errors } = await openV2(wide, `${SETTINGS}?stumm`);
    try {
      expect(await tab.getByText("Gerade nicht lesbar.").count()).toBe(2);
      expect(await tab.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Zugriff lists each grant with its face, what it is and its level, and what the levels allow", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, ACCESS);
      try {
        const list = tab.getByRole("list", { name: "Wer Zugriff hat" });
        const rows = await list.getByRole("listitem").allInnerTexts();
        expect(rows.map((row) => row.split("\n").filter(Boolean))).toEqual([
          ["AR", "Anna Roth", "Person", "Verwalten"],
          ["JW", "Jonas Weber", "Person", "Bearbeiten"],
          ["ML", "Mia Lindqvist", "Person", "Bearbeiten"],
          ["Buchhaltung", "Gruppe", "Ansehen"],
          ["Alle angemeldeten Personen", "Ansehen"],
        ]);
        expect(await tab.locator(".bs h2").allInnerTexts()).toEqual(["Wer Zugriff hat5", "Dienstkonten", "Was die Stufen dürfen"]);
        expect(await tab.locator(".bs").innerText()).toContain("Tabellen und Felder einrichten, Zugriff, Base löschen");
        // as the mockup: the rows stand flush with the section's column, small faces, the level in the row's ink
        const look = await list.evaluate((element) => {
          const column = element.parentElement!.getBoundingClientRect();
          const first = element.querySelector(".k2-row")!;
          const face = first.querySelector(".k2-row-lead > .k2-av")!.getBoundingClientRect();
          const level = first.querySelector(".k2-row-end")!;
          return {
            face: Math.round(face.width),
            left: Math.round(face.left - column.left),
            end: Math.round(column.right - level.getBoundingClientRect().right),
            ink: getComputedStyle(level.querySelector(".k2-text")!).color === getComputedStyle(first.querySelector(".k2-row-title")!).color,
          };
        });
        expect(look).toEqual({ face: 22, left: 0, end: 0, ink: true });
        // on the phone the tab's count is whole: the tabs' fade (the last 15 % of their row) lies past tabs that fit
        if (view === phone) {
          const count = await tab.getByRole("link", { name: /^Zugriff/ }).evaluate((link) => {
            const nav = link.closest("nav")!.getBoundingClientRect();
            return Math.round(nav.left + nav.width * 0.85 - link.getBoundingClientRect().right);
          });
          expect(count).toBeGreaterThan(0);
        }
        // the settings stand under the base's home: its entry is the current one
        if (view === wide)
          expect(await tab.getByRole("link", { name: "Übersicht", exact: true }).getAttribute("aria-current")).toBe("page");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a rename without Manage keeps the bar with the reason", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      await api(tab, () => ({ status: 403, json: { message: "Renaming a base needs Manage.", code: "FORBIDDEN" } }));
      await tab.getByRole("textbox", { name: "Name" }).fill("Werkstatt Nord");
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await bar.getByRole("button", { name: "Speichern" }).click();
      await bar.getByRole("alert").waitFor();
      expect(await bar.getByRole("alert").innerText()).toContain("Dafür musst du die Base verwalten.");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("deleting asks first, then moves the base to trash and goes back to Grids", async () => {
    const { context, tab, errors } = await openV2(wide, SETTINGS);
    try {
      const calls = await api(tab, () => ({}));
      const zone = tab.locator(".bs-sec[data-danger]");
      expect(await zone.innerText()).toContain("Sie liegt danach im Papierkorb.");
      await zone.getByRole("button", { name: "In den Papierkorb" }).click();
      const question = tab.getByRole("alertdialog", { name: "Werkstatt löschen?" });
      await question.getByRole("button", { name: "Abbrechen" }).click();
      await question.waitFor({ state: "detached" });
      expect(calls).toEqual([]);
      await zone.getByRole("button", { name: "In den Papierkorb" }).click();
      await question.getByRole("button", { name: "Löschen" }).click();
      await tab.waitForURL(`${origin}/app/grids`);
      expect(calls).toEqual([{ method: "DELETE", path: `/api/grids/bases/${WERKSTATT_BASE.id}`, body: null }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader sees the name and who has access, and changes neither", async () => {
    for (const address of [`${SETTINGS}?as=read`, `${ACCESS}?as=read`]) {
      const { context, tab, errors } = await openV2(wide, address);
      try {
        expect(await tab.getByRole("heading", { name: "Gefahrenbereich" }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: "In den Papierkorb" }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: "Zugriff bearbeiten" }).count()).toBe(0);
        if (address.includes("zugriff"))
          expect(await tab.getByText("Nur wer die Base verwaltet, kann ändern, wer Zugriff hat.").count()).toBe(1);
        else {
          expect(await tab.getByRole("textbox", { name: "Name" }).isDisabled()).toBe(true);
          expect(await tab.getByText("Nur wer die Base verwaltet, kann sie umbenennen.").count()).toBe(1);
          expect(await tab.getByRole("group", { name: "Farbe" }).getByRole("button", { name: "Rot" }).isDisabled()).toBe(true);
          expect(await tab.getByRole("button", { name: /^Symbol / }).isDisabled()).toBe(true);
          expect(await tab.getByRole("button", { name: "Sperre setzen" }).count()).toBe(0);
          expect(await tab.getByRole("button", { name: /^Aufheben/ }).count()).toBe(0);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("Zugriff counts the grants in its tab; the shared access dialog saves through the base API", async () => {
    const { context, tab, errors } = await openV2(wide, ACCESS);
    try {
      const tabs = tab.getByRole("navigation", { name: "Bereiche der Einstellungen" });
      expect(await tabs.getByRole("link", { name: /Zugriff/ }).innerText()).toContain("5");
      expect(await tabs.getByRole("link", { name: /Zugriff/ }).getAttribute("aria-current")).toBe("page");
      // a changed level goes to the base's access API, and the page reads the base and the stored list again
      let saved: "write" | "read" = "write";
      const calls = await api(tab, (call) => {
        if (call.path === `/api/grids/bases/${WERKSTATT_BASE.id}`) return { json: WERKSTATT_BASE };
        if (call.method === "GET")
          return { json: WERKSTATT_ACCESS.map((entry) => (entry.displayName === "Jonas Weber" ? { ...entry, permission: saved } : entry)) };
        saved = "read";
        return {};
      });
      await tab.getByRole("button", { name: "Zugriff bearbeiten" }).click();
      const dialog = tab.getByRole("dialog").first();
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Werkstatt");
      await dialog.getByText("Jonas Weber").waitFor();
      await dialog
        .locator('[data-k2-part="Row"]')
        .filter({ hasText: "Jonas Weber" })
        .getByRole("button", { name: /^(Bearbeiten|Ansehen|Verwalten)/ })
        .click();
      await tab.getByRole("menuitemradio", { name: /Ansehen/ }).click();
      // the page reads both again after the dialog closed, on its own time and side by side: the answer to a read comes
      // only after the route recorded it, so waiting for them leaves every call in `calls`
      const reread = Promise.all(
        [`/api/grids/bases/${WERKSTATT_BASE.id}`, `/api/grids/bases/${WERKSTATT_BASE.id}/access`].map((path) =>
          tab.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === path),
        ),
      );
      await dialog.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      await reread;
      const jonas = WERKSTATT_ACCESS.find((entry) => entry.displayName === "Jonas Weber")!;
      const made = calls.map(({ method, path, body }) => ({ method, path, body }));
      expect([...made.slice(0, 2), ...made.slice(2).sort((a, b) => a.path.length - b.path.length)]).toEqual([
        // the dialog starts from what is stored now
        { method: "GET", path: `/api/grids/bases/${WERKSTATT_BASE.id}/access`, body: null },
        { method: "PATCH", path: `/api/grids/bases/${WERKSTATT_BASE.id}/access/${jonas.id}`, body: { permission: "read" } },
        { method: "GET", path: `/api/grids/bases/${WERKSTATT_BASE.id}`, body: null },
        { method: "GET", path: `/api/grids/bases/${WERKSTATT_BASE.id}/access`, body: null },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name} px: a manager finds their agent in the access dialog, which offers it every level but Verwalten`, async () => {
      const { context, tab, errors } = await openV2(view, ACCESS);
      try {
        const principal = { type: "service_account" as const, serviceAccountId: "99999999-9999-4999-8999-999999999999" };
        // As Cloud describes the account of an agent in the search and in a stored entry.
        await tab.route(`${origin}/api/accounts/entities**`, (route) => {
          const query = new URL(route.request().url()).searchParams;
          const found = query.get("search") === "empfang" && query.get("shared_agents") === "true";
          const serviceAccount = {
            id: principal.serviceAccountId,
            name: "Empfang",
            serviceAccountOwner: "organization",
            serviceAccountAccess: "own",
            description: "Agent",
            managedByApp: true,
            appId: null,
            resourceType: null,
            resourceId: null,
          };
          return route.fulfill({
            json: { items: found ? [{ kind: "service_account", serviceAccount }] : [], pagination: { total: found ? 1 : 0 } },
          });
        });
        const entry = (permission: string) => ({
          id: "88888888-8888-4888-8888-888888888888",
          principal,
          permission,
          createdAt: FIXTURE_NOW,
          displayName: "Empfang",
          serviceAccountOwner: "organization",
          serviceAccountAccess: "own",
          serviceAccountDescription: "Agent",
          serviceAccountManagedByApp: true,
        });
        const calls = await api(tab, ({ method }) => ({
          json: method === "POST" ? entry("write") : method === "GET" ? [...WERKSTATT_ACCESS, entry("write")] : null,
        }));
        const dialog = tab.getByRole("dialog").first();
        const row = dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Empfang" });
        const level = row.getByRole("button", { name: /^(Bearbeiten|Ansehen|Verwalten)/ });
        const offered = async () => {
          await level.click();
          const levels = tab.getByRole("menuitemradio");
          await levels.first().waitFor();
          return (await levels.allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
        };
        await tab.getByRole("button", { name: "Zugriff bearbeiten" }).click();
        await dialog.getByRole("searchbox").fill("empfang");
        const found = dialog.getByRole("button", { name: /Empfang/ });
        await found.waitFor();
        expect(await found.innerText()).toContain("Agent");
        await settled(tab);
        await shoot(tab, `bases-agent-search-${view.name}`);
        await found.click();
        expect(await offered()).toEqual(["Ansehen", "Bearbeiten"]);
        await tab.getByRole("menuitemradio", { name: /^Bearbeiten/ }).click();
        await dialog.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Speichern" }).click();
        await dialog.waitFor({ state: "detached" });
        expect(calls[0]).toEqual({
          method: "POST",
          path: `/api/grids/bases/${WERKSTATT_BASE.id}/access`,
          body: { principal, permission: "write" },
        });
        // Opened again, the stored entry says the same.
        await tab.getByRole("main").getByText("Empfang", { exact: true }).first().waitFor();
        await tab.getByRole("button", { name: "Zugriff bearbeiten" }).click();
        await row.waitFor();
        expect(await row.innerText()).toContain("Agent");
        await settled(tab);
        await shoot(tab, `bases-agent-entry-${view.name}`);
        expect(await offered()).toEqual(["Ansehen", "Bearbeiten"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("the first start makes a base and opens it; the switcher makes one from any base", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const calls = await api(tab, () => ({ json: EMPTY_BASE }));
      expect(await tab.getByText("Leg deine erste Base an").count()).toBe(1);
      await tab.getByRole("button", { name: "Leere Base" }).click();
      const dialog = tab.getByRole("dialog", { name: "Neue Base" });
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      expect(await dialog.innerText()).toContain("Die Base braucht einen Namen.");
      expect(calls).toEqual([]);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Lager");
      await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
      await tab.waitForURL(`${origin}${EMPTY}`);
      expect(calls).toEqual([{ method: "POST", path: "/api/grids/bases", body: { name: "Lager" } }]);
      await tab.getByRole("button", { name: /^Base wechseln/ }).click();
      expect(await tab.getByRole("menuitemradio").allInnerTexts()).toEqual(["Lager", "Werkstatt"]);
      // the switcher's "Neue Base" leads to the base's home with the dialog in the address, as "Neu › Tabelle" does
      await tab.getByRole("menuitem", { name: "Neue Base" }).click();
      await tab.waitForURL(`${origin}${EMPTY}?new=base`);
      await tab.getByRole("dialog", { name: "Neue Base" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a template's card opens the dialog with it chosen, says what it makes and asks for its examples", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, "/app/grids");
      try {
        const calls = await api(tab, ({ body }) =>
          body !== null && typeof body === "object" && "template" in body && body.template === "inventar"
            ? { status: 400, json: {} }
            : { json: EMPTY_BASE },
        );
        const cards = tab.getByRole("list", { name: "Wege zum Start" }).getByRole("button");
        // the empty base, then every template in the order the page gets them
        expect((await cards.allInnerTexts()).map((text) => text.split("\n")[0])).toEqual([
          "Leere Base",
          ...templatesFixture.map((template) => template.title),
          // the way from an exported file stands last (mockup v5)
          "Aus einer Datei",
        ]);
        await shoot(tab, `bases-start-templates-light-${view.name}`);
        await tab.getByRole("button", { name: "Inventar" }).click();
        const dialog = tab.getByRole("dialog", { name: "Neue Base" });
        const choice = dialog.getByRole("radiogroup", { name: "Vorlage" });
        expect(await choice.getByRole("radio", { name: /^Inventar/ }).isChecked()).toBe(true);
        const examples = dialog.getByRole("switch", { name: "Mit Beispieldaten" });
        expect(await examples.isChecked()).toBe(true);
        expect(await dialog.innerText()).toContain("3 Gegenstände, 2 Bewegungen und 3 Ausleihen");
        // the facts of what it makes stand on a computer; the phone's sheet keeps to the choice
        expect(await dialog.getByText("Je Gegenstand nur eine offene Ausleihe").count()).toBe(view === wide ? 1 : 0);
        await dialog.getByRole("textbox", { name: "Name" }).fill("Werkstatt-Lager");
        await shoot(tab, `bases-new-template-light-${view.name}`);
        // the empty base makes nothing, so it asks nothing
        await choice.getByRole("radio", { name: /^Leere Base/ }).check();
        expect(await examples.count()).toBe(0);
        // the invoices as the server describes them: their tables, views, rules and examples
        await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
        expect(await choice.getByText("Kunden, Rechnungen, Mahnstand, Zahlungen", { exact: true }).count()).toBe(1);
        expect(await dialog.innerText()).toContain("3 Kunden, 4 Rechnungen, 0 Mahnstand und 2 Zahlungen");
        expect(await dialog.getByText("Jede Rechnung hat höchstens einen Mahnstand.", { exact: true }).count()).toBe(view === wide ? 1 : 0);
        await shoot(tab, `bases-new-invoices-light-${view.name}`);
        // A server refusal keeps the dialog open; another template can still be created.
        await choice.getByRole("radio", { name: /^Inventar/ }).check();
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await dialog.getByText("Die Base ließ sich nicht anlegen.").waitFor();
        expect(calls).toEqual([
          { method: "POST", path: "/api/grids/bases", body: { name: "Werkstatt-Lager", template: "inventar", examples: true } },
        ]);
        await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
        await dialog.getByText("Mit Beispieldaten").click();
        expect(await examples.isChecked()).toBe(false);
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await tab.waitForURL(`${origin}${EMPTY}/-/automationen`);
        expect(calls).toEqual([
          { method: "POST", path: "/api/grids/bases", body: { name: "Werkstatt-Lager", template: "inventar", examples: true } },
          { method: "POST", path: "/api/grids/bases", body: { name: "Werkstatt-Lager", template: "rechnungen", examples: false } },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("the address keeps the open dialog and its template: a reload shows it again from either way in, Abbrechen clears it", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const dialog = tab.getByRole("dialog", { name: "Neue Base" });
      const choice = dialog.getByRole("radiogroup", { name: "Vorlage" });
      // the first start's card
      await tab.getByRole("button", { name: "Inventar" }).click();
      await tab.waitForURL(`${origin}/app/grids?new=base&template=inventar`);
      await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
      await tab.waitForURL(`${origin}/app/grids?new=base&template=rechnungen`);
      await tab.reload();
      await dialog.waitFor();
      expect(await choice.getByRole("radio", { name: /^Rechnungen/ }).isChecked()).toBe(true);
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      await tab.waitForURL(`${origin}/app/grids`);
      await tab.reload();
      await tab.getByText("Leg deine erste Base an").waitFor();
      expect(await dialog.count()).toBe(0);
      // the switcher's way in: the base's home with the dialog in the address
      await tab.goto(`${origin}${HOME}?new=base`);
      await dialog.waitFor();
      expect(await choice.getByRole("radio", { name: /^Leere Base/ }).isChecked()).toBe(true);
      await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
      await tab.waitForURL(`${origin}${HOME}?new=base&template=rechnungen`);
      await tab.reload();
      await dialog.waitFor();
      expect(await choice.getByRole("radio", { name: /^Rechnungen/ }).isChecked()).toBe(true);
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await tab.waitForURL(`${origin}${HOME}`);
      await tab.reload();
      await tab.getByRole("button", { name: /^Base wechseln/ }).waitFor();
      expect(await dialog.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`at ${view.name} Anlegen while its request runs makes one base and nothing closes the dialog; a failure and its retry move nothing`, async () => {
      const { context, tab, errors } = await openV2(view, "/app/grids");
      try {
        const posts: unknown[] = [];
        const gate = () => {
          let resolve = () => {};
          const promise = new Promise<void>((done) => {
            resolve = done;
          });
          return { promise, resolve };
        };
        const gates = [gate(), gate()];
        await tab.route(`${origin}/api/grids/bases**`, async (route) => {
          posts.push(route.request().postDataJSON());
          // each create waits until the test lets it answer: the first fails, the second succeeds
          const index = posts.length - 1;
          await gates[index]?.promise;
          if (index === 0) return route.fulfill({ status: 500, json: { error: "failed" } });
          return route.fulfill({ status: 200, json: EMPTY_BASE });
        });
        await tab.getByRole("button", { name: "Leere Base" }).click();
        const dialog = tab.getByRole("dialog", { name: "Neue Base" });
        const name = dialog.getByRole("textbox", { name: "Name" });
        const cancel = dialog.getByRole("button", { name: "Abbrechen" });
        const close = dialog.getByRole("button", { name: /^(Schließen|Close)$/ });
        const create = dialog.getByRole("button", { name: "Anlegen" });
        await name.fill("Werkstatt");
        const places = async () => Promise.all([name, cancel, close, create].map(async (part) => await part.boundingBox()));
        const before = await places();
        await create.click();
        // a second and a double press while the first request runs make no second base
        await create.click({ force: true });
        await create.dblclick({ force: true });
        expect(posts).toHaveLength(1);
        // while it runs, nothing closes the dialog: its result needs it
        expect(await cancel.isDisabled()).toBe(true);
        expect(await close.isDisabled()).toBe(true);
        await tab.keyboard.press("Escape");
        await tab.mouse.click(8, 8);
        await dialog.waitFor({ state: "visible" });
        gates[0]?.resolve();
        // the failure is said in the foot, at the buttons (mockup v5), and moves neither the name nor a button
        await dialog.getByRole("status").getByText("Die Base ließ sich nicht anlegen.").waitFor();
        await settled(tab);
        expect(await places()).toEqual(before);
        await shoot(tab, `bases-new-failed-light-${view.name}`);
        expect(await name.inputValue()).toBe("Werkstatt");
        // the retry runs as long as the test holds it, its words gone and every place kept; Escape leaves the dialog
        // until the new base opens
        await create.click();
        await dialog.getByRole("status").getByText("Die Base ließ sich nicht anlegen.").waitFor({ state: "detached" });
        await settled(tab);
        expect(await places()).toEqual(before);
        await tab.keyboard.press("Escape");
        await dialog.waitFor({ state: "visible" });
        gates[1]?.resolve();
        await tab.waitForURL(`${origin}${EMPTY}`);
        expect(posts).toEqual([{ name: "Werkstatt" }, { name: "Werkstatt" }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a create the server never answers ends after the server's own budget and a margin; Grids looks whether the base came instead of a second create", async () => {
    for (const outcome of ["made", "not made", "look fails"] as const) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        const posts: unknown[] = [];
        let lists = 0;
        // the server publishes the base only after its own budget, within the dialog's margin
        let published = false;
        const madeAt = new Date(Date.parse(FIXTURE_NOW) + BASE_CREATE_MS + 5_000).toISOString();
        await tab.route(`${origin}/api/grids/bases**`, async (route) => {
          if (route.request().method() === "POST") {
            // the create never answers
            posts.push(route.request().postDataJSON());
            return;
          }
          lists += 1;
          if (outcome === "look fails" && lists === 1) return route.fulfill({ status: 503, json: { error: "unavailable" } });
          const found = outcome === "made" && published ? [{ ...EMPTY_BASE, name: "Werkstatt", updatedAt: madeAt }] : [];
          return route.fulfill({ status: 200, json: [{ ...WERKSTATT_BASE, name: "Lager" }, ...found] });
        });
        // the page's clock starts at the fixtures' moment, so the base "made" changed after the create began
        await tab.clock.install({ time: FIXTURE_NOW });
        await tab.getByRole("button", { name: "Leere Base" }).click();
        const dialog = tab.getByRole("dialog", { name: "Neue Base" });
        const name = dialog.getByRole("textbox", { name: "Name" });
        await name.fill("Werkstatt");
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await tab.clock.fastForward(BASE_CREATE_MS + 1_000);
        // past the server's budget the dialog still waits: the server's clock started later, and its base may still come
        await tab.keyboard.press("Escape");
        await dialog.waitFor({ state: "visible" });
        expect(lists).toBe(0);
        published = true;
        await tab.clock.fastForward(BASE_CREATE_WAIT_MS - BASE_CREATE_MS - 2_000);
        expect(lists).toBe(0);
        await tab.clock.fastForward(1_000);
        if (outcome === "made") {
          await tab.waitForURL(`${origin}${EMPTY}`);
        } else if (outcome === "not made") {
          await dialog.getByRole("status").getByText("Die Base ist nicht entstanden. Du kannst es noch einmal versuchen.").waitFor();
          expect(await dialog.getByRole("button", { name: "Anlegen" }).isDisabled()).toBe(false);
          expect(await dialog.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(false);
        } else {
          await dialog.getByRole("status").getByText("Grids konnte nicht nachsehen", { exact: false }).waitFor();
          // no second create: neither a button nor Enter in the name sends one, only a look again
          expect(await dialog.getByRole("button", { name: "Anlegen" }).count()).toBe(0);
          await name.press("Enter");
          await dialog.getByRole("button", { name: "Nachsehen" }).click();
          await dialog.getByRole("status").getByText("Die Base ist nicht entstanden.", { exact: false }).waitFor();
          expect(lists).toBe(2);
        }
        expect(posts).toEqual([{ name: "Werkstatt" }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);
});
