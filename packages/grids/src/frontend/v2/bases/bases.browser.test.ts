import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../ui/test/browser";
import { EMPTY_BASE, WERKSTATT_ACCESS, WERKSTATT_BASE } from "../_fixtures/bases";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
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
// The test stands in for /api/grids/v2/bases and checks what the pages send.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const HOME = `/app/grids/v2/${WERKSTATT_BASE.id}`;
const EMPTY = `/app/grids/v2/${EMPTY_BASE.id}`;
const SETTINGS = `${HOME}/einstellungen`;
const ACCESS = `${SETTINGS}/zugriff`;

type Call = { method: string; path: string; body: unknown };

/** Answers the base API with `answer` and records each call. */
const api = async (tab: Page, answer: (call: Call) => { status?: number; json?: unknown }) => {
  const calls: Call[] = [];
  await tab.route(`${origin}/api/grids/v2/bases**`, (route) => {
    const request = route.request();
    const call = { method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() as unknown };
    calls.push(call);
    const { status = 200, json = null } = answer(call);
    return route.fulfill({ status, json });
  });
  return calls;
};

describe("Grids v2 › bases", () => {
  test("keeps the v2 rules and axe at 1440 and 390 px on every page", async () => {
    const pages: [string, string][] = [
      ["/app/grids/v2", "bases-start"],
      [HOME, "bases-home"],
      [EMPTY, "bases-home-empty"],
      [SETTINGS, "bases-settings-allgemein"],
      [ACCESS, "bases-settings-zugriff"],
    ];
    for (const view of [wide, phone])
      for (const [address, name] of pages) {
        const { context, tab, errors } = await openV2(view, address);
        try {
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
      // "Neu" in the head offers a new table
      await tab.getByRole("button", { name: "Neu", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Tabelle" }).click();
      await tab.getByRole("dialog", { name: "Neue Tabelle" }).waitFor();
      await tab.keyboard.press("Escape");
      await tab.getByRole("dialog", { name: "Neue Tabelle" }).waitFor({ state: "detached" });
      await tab.getByRole("button", { name: "Mehr zu dieser Base" }).click();
      expect(await tab.getByRole("menuitem", { name: "Einstellungen" }).getAttribute("href")).toBe(SETTINGS);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone a table with nothing new since Monday shows no count; one with new records shows +N", async () => {
    const { context, tab, errors } = await openV2(phone, HOME);
    try {
      const row = (name: string) => tab.locator(".gp-tbl tr").filter({ has: tab.getByRole("link", { name, exact: true }) });
      await row("Aufträge").locator(".gp-new").waitFor({ state: "visible" });
      await row("Ersatzteile").locator(".gp-new").waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an empty base says what a table is for and makes the first one at the base's version", async () => {
    const { context, tab, errors } = await openV2(wide, EMPTY);
    try {
      const calls = await api(tab, () => ({ json: { id: "geraete", name: "Geräte", schemaVersion: 2 } }));
      expect(await tab.getByRole("heading", { name: "Noch keine Tabelle" }).count()).toBe(1);
      expect(await tab.getByText("0 Tabellen · 4 Mitglieder").count()).toBe(1);
      await tab.getByRole("button", { name: "Tabelle", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Neue Tabelle" });
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      expect(await dialog.innerText()).toContain("Die Tabelle braucht einen Namen.");
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("Geräte");
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).press("Enter");
      await tab.waitForURL(`${origin}${EMPTY}`);
      expect(calls).toEqual([
        { method: "POST", path: `/api/grids/v2/bases/${EMPTY_BASE.id}/tables`, body: { version: 1, name: "Geräte" } },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Neu › Tabelle opens the dialog from the address; a name the base has is said before anything is sent", async () => {
    const { context, tab, errors } = await openV2(wide, `${HOME}?new=table`);
    try {
      const calls = await api(tab, () => ({ status: 409, json: { message: "The fields changed in the meantime.", code: "CONFLICT" } }));
      const dialog = tab.getByRole("dialog", { name: "Neue Tabelle" });
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("kunden");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      expect(await dialog.innerText()).toContain("In dieser Base gibt es schon eine Tabelle mit diesem Namen.");
      expect(calls).toEqual([]);
      // the base changed meanwhile: the server refuses the old version and the dialog says to reload
      await dialog.getByRole("textbox", { name: "Name der Tabelle" }).fill("Lieferanten");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      await dialog.getByText("Die Base hat sich inzwischen geändert.", { exact: false }).waitFor();
      expect(calls.map((call) => call.body)).toEqual([{ version: 12, name: "Lieferanten" }]);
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
          path: `/api/grids/v2/bases/${WERKSTATT_BASE.id}`,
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
      await tab.getByRole("combobox", { name: "Farbe" }).click();
      await tab.getByRole("option", { name: "Rot" }).click();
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
      const zone = tab.getByRole("group", { name: "Gefahrenbereich" });
      expect(await zone.innerText()).toContain("Verschiebt die Base mit ihren 6 Tabellen und allen Datensätzen darin in den Papierkorb.");
      await zone.getByRole("button", { name: "Base löschen" }).click();
      const question = tab.getByRole("alertdialog", { name: "Werkstatt löschen?" });
      await question.getByRole("button", { name: "Abbrechen" }).click();
      await question.waitFor({ state: "detached" });
      expect(calls).toEqual([]);
      await zone.getByRole("button", { name: "Base löschen" }).click();
      await question.getByRole("button", { name: "Löschen" }).click();
      await tab.waitForURL(`${origin}/app/grids/v2`);
      expect(calls).toEqual([{ method: "DELETE", path: `/api/grids/v2/bases/${WERKSTATT_BASE.id}`, body: null }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader sees the name and who has access, and changes neither", async () => {
    for (const address of [`${SETTINGS}?as=read`, `${ACCESS}?as=read`]) {
      const { context, tab, errors } = await openV2(wide, address);
      try {
        expect(await tab.getByRole("group", { name: "Gefahrenbereich" }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: "Zugriff bearbeiten" }).count()).toBe(0);
        if (address.includes("zugriff"))
          expect(await tab.getByText("Nur wer die Base verwaltet, kann ändern, wer Zugriff hat.").count()).toBe(1);
        else expect(await tab.getByRole("textbox", { name: "Name" }).isDisabled()).toBe(true);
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
      // a changed level goes to the base's access API, and the summary reads the stored list again
      const calls = await api(tab, (call) =>
        call.method === "GET"
          ? { json: WERKSTATT_ACCESS.map((entry) => (entry.displayName === "Jonas Weber" ? { ...entry, permission: "read" } : entry)) }
          : {},
      );
      await tab.getByRole("button", { name: "Zugriff bearbeiten" }).click();
      const dialog = tab.getByRole("dialog").first();
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Werkstatt");
      await dialog
        .locator('[data-k2-part="Row"]')
        .filter({ hasText: "Jonas Weber" })
        .getByRole("button", { name: /^(Bearbeiten|Ansehen|Verwalten)/ })
        .click();
      await tab.getByRole("menuitemradio", { name: /Ansehen/ }).click();
      // the summary reads the list again after the dialog closed, on its own time: the answer to that read comes only
      // after the route recorded it, so waiting for it leaves both calls in `calls`
      const reread = tab.waitForResponse(
        (response) =>
          response.request().method() === "GET" && new URL(response.url()).pathname === `/api/grids/v2/bases/${WERKSTATT_BASE.id}/access`,
      );
      await dialog.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      await reread;
      const jonas = WERKSTATT_ACCESS.find((entry) => entry.displayName === "Jonas Weber")!;
      expect(calls.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
        { method: "PATCH", path: `/api/grids/v2/bases/${WERKSTATT_BASE.id}/access/${jonas.id}`, body: { permission: "read" } },
        { method: "GET", path: `/api/grids/v2/bases/${WERKSTATT_BASE.id}/access`, body: null },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the first start makes a base and opens it; the switcher makes one from any base", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids/v2");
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
      expect(calls).toEqual([{ method: "POST", path: "/api/grids/v2/bases", body: { name: "Lager" } }]);
      await tab.getByRole("button", { name: /^Base wechseln/ }).click();
      expect(await tab.getByRole("menuitemradio").allInnerTexts()).toEqual(["Lager", "Werkstatt"]);
      await tab.getByRole("menuitem", { name: "Neue Base" }).click();
      await tab.getByRole("dialog", { name: "Neue Base" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a template's card opens the dialog with it chosen, says what it makes and asks for its examples", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, "/app/grids/v2");
      try {
        const calls = await api(tab, () => ({ json: EMPTY_BASE }));
        const cards = tab.getByRole("list", { name: "Wege zum Start" }).getByRole("button");
        expect((await cards.allInnerTexts()).map((text) => text.split("\n")[0])).toEqual([
          "Leere Base",
          "Rechnungen",
          "Inventar",
          "Belege",
          "Termine",
          "Projekte",
          "Kontakte und Deals",
        ]);
        await shoot(tab, `bases-start-templates-light-${view.name}`);
        await tab.getByRole("button", { name: "Inventar" }).click();
        const dialog = tab.getByRole("dialog", { name: "Neue Base" });
        const choice = dialog.getByRole("radiogroup", { name: "Vorlage" });
        expect(await choice.getByRole("radio", { name: /^Inventar/ }).isChecked()).toBe(true);
        const examples = dialog.getByRole("switch", { name: "Mit Beispieldaten" });
        expect(await examples.isChecked()).toBe(true);
        expect(await dialog.innerText()).toContain("24 Gegenstände, 40 Bewegungen und 6 Ausleihen");
        // the facts of what it makes stand on a computer; the phone's sheet keeps to the choice
        expect(await dialog.getByText("Je Gegenstand nur eine offene Ausleihe").count()).toBe(view === wide ? 1 : 0);
        await dialog.getByRole("textbox", { name: "Name" }).fill("Werkstatt-Lager");
        await shoot(tab, `bases-new-template-light-${view.name}`);
        // the empty base makes nothing, so it asks nothing
        await choice.getByRole("radio", { name: /^Leere Base/ }).check();
        expect(await examples.count()).toBe(0);
        // the invoices as the server describes them: their tables, views, rules and examples
        await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
        expect(await dialog.innerText()).toContain("3 Kunden, 4 Rechnungen und 2 Zahlungen");
        await shoot(tab, `bases-new-invoices-light-${view.name}`);
        // a template the server does not have yet (the mockup's Inventar) asks nothing and says it failed, as the
        // server's 400 would
        await choice.getByRole("radio", { name: /^Inventar/ }).check();
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await dialog.getByText("Die Base ließ sich nicht anlegen.").waitFor();
        expect(calls).toEqual([]);
        await choice.getByRole("radio", { name: /^Rechnungen/ }).check();
        await dialog.getByText("Mit Beispieldaten").click();
        expect(await examples.isChecked()).toBe(false);
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await tab.waitForURL(`${origin}${EMPTY}`);
        expect(calls).toEqual([
          { method: "POST", path: "/api/grids/v2/bases", body: { name: "Werkstatt-Lager", template: "rechnungen", examples: false } },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("Anlegen while its request runs makes one base; a failed create keeps the dialog open with its error and a retry makes it", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids/v2");
    try {
      const posts: unknown[] = [];
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route(`${origin}/api/grids/v2/bases**`, async (route) => {
        posts.push(route.request().postDataJSON());
        // the first create waits until the test lets it fail; the second one succeeds
        if (posts.length === 1) {
          await held;
          return route.fulfill({ status: 500, json: { error: "failed" } });
        }
        return route.fulfill({ status: 200, json: EMPTY_BASE });
      });
      await tab.getByRole("button", { name: "Leere Base" }).click();
      const dialog = tab.getByRole("dialog", { name: "Neue Base" });
      await dialog.getByRole("textbox", { name: "Name" }).fill("Werkstatt");
      const create = dialog.getByRole("button", { name: "Anlegen" });
      await create.click();
      // a second and a double press while the first request runs make no second base
      await create.click({ force: true });
      await create.dblclick({ force: true });
      expect(posts).toHaveLength(1);
      release();
      await dialog.getByText("Die Base ließ sich nicht anlegen.").waitFor();
      expect(await dialog.isVisible()).toBe(true);
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt");
      await create.click();
      await tab.waitForURL(`${origin}${EMPTY}`);
      expect(posts).toEqual([{ name: "Werkstatt" }, { name: "Werkstatt" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
