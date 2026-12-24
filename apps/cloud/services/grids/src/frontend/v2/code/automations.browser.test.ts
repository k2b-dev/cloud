import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { WERKSTATT_ACCESS, WERKSTATT_BASE } from "../_fixtures/bases";
import { WERKSTATT_CODE_ACCOUNT } from "../_fixtures/code";
import { v2Paths } from "../paths";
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

// A base's Code on Grids v2 (slice 10, mockup cloud-dev/code-ueberall v4, Grids): the page "Automationen" in the
// base's frame with the shared Code page of @k2b/cloud, its entry in the sidebar's group "Seiten", the empty state with
// the base's suggestions and the note while the Code's account lacks Edit on the base.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(async () => {
  await startV2Browser(process.env.GRIDS_V2_SHOTS);
  // Load the Code page once in setup, so its first assertion does not pay the cold start (#5929).
  const { context, tab, errors } = await openV2(wide, v2Paths.automations(WERKSTATT_BASE.id));
  try {
    await tab.locator(".cp-tb").nth(1).waitFor({ state: "visible" });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, launchHookMs);
afterAll(stopV2Browser);

const PAGE = v2Paths.automations(WERKSTATT_BASE.id);

/** The sidebar's group "Seiten": its links' names and addresses. */
const seiten = async (tab: Page) =>
  tab
    .getByRole("navigation")
    .filter({ has: tab.getByRole("link", { name: "SQL-Konsole" }) })
    .getByRole("link")
    .evaluateAll((links) =>
      links
        .filter(
          (link) =>
            (link.getAttribute("href") ?? "").includes("/-/seiten?") || (link.getAttribute("href") ?? "").endsWith("/-/automationen"),
        )
        .map((link) => ({
          name: link.getAttribute("aria-label") ?? (link.textContent ?? "").trim(),
          href: link.getAttribute("href"),
          current: link.getAttribute("aria-current"),
        })),
    );

describe("Grids v2 › Automationen", () => {
  // One page per test: both widths in one test took 4.7 s of its 5 s in WebKit on the test VM and timed out in CI.
  test("the context column has a full-height draggable separator", async () => {
    const { context, tab, errors } = await openV2(wide, PAGE);
    try {
      await expectResizableColumn(tab, ".cp-ctx");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`long event fallback labels stay inside the overview column at ${view.name} px`, async () => {
      const { context, tab } = await openV2(view, PAGE);
      try {
        const table = tab.locator(".cp-tb").nth(1);
        await table
          .locator("tbody tr")
          .first()
          .locator("td")
          .evaluateAll((cells) => {
            for (const cell of cells.slice(0, 2))
              cell.textContent = "Wenn das Ereignis „Record saved (Grids v2)“ eintritt · Invoice template.";
          });
        expect(
          await table.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const pane = element.closest(".cp-sec")!.getBoundingClientRect();
            const name = element.querySelector("tbody td")!.getBoundingClientRect();
            return (
              box.right <= pane.right + 1 &&
              element.scrollWidth <= box.width + 1 &&
              name.width >= box.width * 0.35 &&
              name.width <= box.width * 0.75
            );
          }),
        ).toBe(true);
      } finally {
        await context.close();
      }
    });
  for (const view of [wide, phone]) {
    test(`template install failure keeps its retry at ${view.name} px`, async () => {
      const { context, tab, errors } = await openV2(view, `${PAGE}?s=vorlage`);
      try {
        expect(await tab.locator('.cp-new [data-k2-part="Notice"]').count()).toBe(1);
        await tab.route("**/template-code", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
        await tab.getByRole("button", { name: "Code installieren" }).click();
        await tab.getByText("Die Installation ist fehlgeschlagen.", { exact: false }).waitFor();
        expect(await tab.getByRole("button", { name: "Code installieren" }).isEnabled()).toBe(true);
        await shoot(tab, `template-code-pending-light-${view.name}`);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
  test("keeps the v2 rules and axe at 1440 and 390 px: with Code, without, a run refused at the base, for a reader", async () => {
    const pages: [string, string][] = [
      [PAGE, "automationen"],
      [`${PAGE}?s=leer`, "automationen-leer"],
      [`${PAGE}?s=verweigert`, "automationen-verweigert"],
      [`${PAGE}?s=verweigert&tab=rights`, "automationen-verweigert-rechte"],
      [`${PAGE}?s=ohnezugriff`, "automationen-ohnezugriff"],
      [`${PAGE}?as=read`, "automationen-leser"],
      [`${PAGE}?dot`, "automationen-dot"],
    ];
    for (const view of [wide, phone])
      for (const [address, name] of pages) {
        const { context, tab, errors } = await openV2(view, address);
        try {
          await shoot(tab, `${name}-light-${view.name}`);
          await expectClean(tab);
          expect((await axeViolations(tab, "#root")).filter((found) => !found.startsWith("heading-order:"))).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 240_000);

  test("the sidebar's group Seiten holds the Code's pages and Automationen, current on its page", async () => {
    const { context, tab, errors } = await openV2(wide, PAGE);
    try {
      expect(await seiten(tab)).toEqual([
        { name: "Rechnung ausstellen", href: v2Paths.codePage(WERKSTATT_BASE.id, "/code/c_w7f3a9/rechnung"), current: null },
        { name: "Mahnliste", href: v2Paths.codePage(WERKSTATT_BASE.id, "/code/c_w7f3a9/mahnliste"), current: null },
        { name: "Automationen", href: PAGE, current: "page" },
      ]);
      expect(await tab.getByRole("heading", { level: 1 }).first().innerText()).toContain("Werkstatt");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone]) {
    test(`a base page stays selected through navigation and opens separately at ${view.name}`, async () => {
      const href = "/code/c_w7f3a9/rechnung";
      const address = v2Paths.codePage(WERKSTATT_BASE.id, href);
      const table = v2Paths.table(WERKSTATT_BASE.id, "auftraege");
      const { context, tab, errors } = await openV2(view, PAGE, async (tab) => {
        const reply = { contentType: "text/html", body: "<main>Rechnung</main>" };
        await tab.route(origin + href, (route) => route.fulfill(reply));
        await tab.context().route(origin + href, (route) => route.fulfill(reply));
        await tab.route(origin + table, (route) => route.fulfill({ contentType: "text/html", body: "<main>Orders</main>" }));
      });
      try {
        if (view === wide) await tab.getByRole("navigation").getByRole("link", { name: "Rechnung ausstellen" }).click();
        else await tab.goto(origin + address);
        const frame = tab.frameLocator("iframe[title='Rechnung ausstellen']");
        await frame.getByText("Rechnung").waitFor();
        expect(tab.url()).toBe(origin + address);
        if (view === wide) expect((await seiten(tab)).find((link) => link.href === address)?.current).toBe("page");
        await expectClean(tab);
        const popup = context.waitForEvent("page", { timeout: 5000 });
        await tab.getByRole("link", { name: "Separat öffnen" }).click();
        const separate = await popup;
        await separate.waitForURL(origin + href);
        await separate.close();
        await tab.reload();
        await frame.getByText("Rechnung").waitFor();
        await settled(tab);
        await tab.goBack();
        await tab.waitForURL(origin + PAGE);
        await tab.locator(".cp-tb").nth(1).waitFor();
        await settled(tab);
        await tab.goForward();
        await frame.getByText("Rechnung").waitFor();
        await settled(tab);
        if (view === wide) {
          await tab
            .getByRole("link", { name: /Aufträge/ })
            .first()
            .click();
          await tab.waitForURL(origin + table);
          expect(await tab.getByRole("main").innerText()).toBe("Orders");
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  }

  test("a Code that needs someone marks Automationen with a dot and says so to a screen reader", async () => {
    const { context, tab, errors } = await openV2(wide, `${PAGE}?dot`);
    try {
      const entry = (await seiten(tab)).find((link) => link.href === PAGE);
      expect(entry?.name).toMatch(/^Automationen, .+/);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test.each([false, true])(
    "empty Code offers requests and the exact command (duplicate: %j)",
    async (duplicate) => {
      for (const view of [wide, phone]) {
        const { context, tab, errors } = await openV2(view, `${PAGE}?s=leer${duplicate ? "&duplicate-base" : ""}`, async (page) => {
          await page.addInitScript(() => {
            const asked: string[] = [];
            (window as unknown as { asked: string[] }).asked = asked;
            window.addEventListener("cloud.panel.request", (event) => {
              const detail = event.detail;
              if (detail.action === "open") asked.push(detail.provider);
            });
            const copied: string[] = [];
            (window as unknown as { copied: string[] }).copied = copied;
            Object.defineProperty(navigator, "clipboard", {
              value: { writeText: async (text: string) => void copied.push(text) },
              configurable: true,
            });
          });
        });
        try {
          // no pages yet: only Automationen stands in Seiten (the phone keeps the sidebar out of sight)
          if (view === wide) expect(await seiten(tab)).toEqual([{ name: "Automationen", href: PAGE, current: "page" }]);
          expect(await tab.getByRole("heading", { level: 2 }).innerText()).toBe("Noch kein Code für Werkstatt.");
          expect(await tab.getByText("Mit Code bekommt die Base eigene Seiten").count()).toBe(1);
          const suggestions = tab.getByRole("list", { name: "Vorschläge" }).getByRole("button");
          expect(await suggestions.count()).toBe(3);
          await suggestions.first().click();
          await tab.waitForFunction(() => (window as unknown as { asked: string[] }).asked.length === 1);
          expect(await tab.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual(["assistant"]);
          // the sentence shows the whole command, wrapped inside the pane; the copy button copies exactly that line
          const reference = `grids/${duplicate ? WERKSTATT_BASE.id : "werkstatt"}`;
          const line = `cld code init ${reference}`;
          const shown = tab.locator(".cp-new-cli .cp-mono");
          expect(await shown.innerText()).toBe(line);
          expect(await shown.evaluate((el) => getComputedStyle(el).overflowWrap)).toBe("normal");
          expect(await shown.evaluate((el) => getComputedStyle(el).wordBreak)).toBe("normal");
          const ownerWord = shown.locator(".cp-cli-word").last();
          expect(await ownerWord.innerText()).toBe(reference);
          expect(await ownerWord.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("nowrap");
          const within = (el: Element) => el.getBoundingClientRect().right <= (el.closest(".cp-new")?.getBoundingClientRect().right ?? 0);
          expect(await shown.evaluate(within)).toBe(true);
          await tab.getByRole("button", { name: "Ganzen Befehl kopieren" }).click();
          await tab.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length === 2);
          expect(await tab.evaluate(() => (window as unknown as { copied: string[] }).copied[1])).toBe(line);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    },
    120_000,
  );

  test("a reader sees the empty Code's sentence without the suggestions or the command", async () => {
    const { context, tab, errors } = await openV2(wide, `${PAGE}?s=leer&as=read`);
    try {
      expect(await tab.getByText("Mit Code bekommt die Base eigene Seiten").count()).toBe(1);
      expect(await tab.getByRole("list", { name: "Vorschläge" }).count()).toBe(0);
      expect(await tab.getByText("cld code init", { exact: false }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a run refused at the base: the head leads to Rights, where Zugriff geben opens the base's dialog with Edit proposed; Save grants it once", async () => {
    const { context, tab, errors } = await openV2(wide, `${PAGE}?s=verweigert`);
    try {
      const note = tab.getByText("„Code von Werkstatt“ hat keinen Zugriff auf Werkstatt.", { exact: false });
      expect(await note.count()).toBe(1);
      expect(await tab.getByRole("link", { name: "Zugriff geben" }).getAttribute("href")).toBe(`${PAGE}?tab=rights`);
      await tab.goto(`${origin}${PAGE}?s=verweigert&tab=rights`);
      const calls: { method: string; path: string; body: unknown }[] = [];
      await tab.route(`${origin}/api/grids/bases**`, (route) => {
        const request = route.request();
        calls.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() as unknown });
        if (request.method() === "GET") return route.fulfill({ json: WERKSTATT_ACCESS });
        return route.fulfill({
          json: {
            id: "77777777-7777-4777-8777-777777777777",
            principal: WERKSTATT_CODE_ACCOUNT.principal,
            permission: "write",
            displayName: WERKSTATT_CODE_ACCOUNT.display.displayName,
            createdAt: "2026-12-05T09:00:00.000Z",
          },
        });
      });
      await tab.getByRole("button", { name: "Zugriff geben" }).click();
      const dialog = tab.getByRole("dialog").first();
      await dialog.waitFor();
      const row = dialog.getByRole("listitem").filter({ hasText: "Code von Werkstatt" });
      expect(await row.innerText()).toContain("Neu");
      // the dialog reads the stored grants as it opens; nothing is written before Save
      expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([`GET /api/grids/bases/${WERKSTATT_BASE.id}/access`]);
      const reload = tab.waitForEvent("load");
      await dialog.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      // the page reads its state again, as a reload would
      await reload;
      expect(calls.slice(1)).toEqual([
        {
          method: "POST",
          path: `/api/grids/bases/${WERKSTATT_BASE.id}/access`,
          body: { principal: WERKSTATT_CODE_ACCOUNT.principal, permission: "write" },
        },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
