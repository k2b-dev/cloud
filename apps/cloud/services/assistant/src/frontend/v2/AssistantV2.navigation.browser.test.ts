import { describe, expect, test } from "bun:test";
import { visibleCount } from "@k2b/ui/v2/testing";
import type { Locator, Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { FIXTURE_NOW as APPS_NOW } from "../code-overview.fixture";
import {
  large,
  layoutProblems,
  narrow,
  ORIGIN,
  open,
  openChatMenu,
  openDetail,
  phone,
  shoot,
  until,
  visibleSearchControls,
  waitForHistoryResults,
  wide,
} from "./AssistantV2.browser.test-fixture";
import { FIXTURE_NOW, FIXTURE_OPEN_ID, FIXTURE_PLACE_CHATS, fixtureConversations } from "./assistant-v2.fixture";

describe("Assistant on v2", () => {
  for (const view of [phone, wide])
    test(`${view.name}: Rights opens the secret dialogs on v2 (add, replace, change URL) and shows its notices`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=rights&state=secrets", {
        open: false,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        const row = pane.locator('section[aria-labelledby="cp-rx-secrets"] li.cp-grant').first();
        const dialog = page.getByRole("dialog");
        await pane.locator(".cp-rx").waitFor();
        await settled(page);
        const shootDialog = async (name: string) => {
          await dialog.waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-secret-${name}`);
          // a v2 Dialog with v2 fields; the v1 dialogs stay on the v1 page only
          expect(await page.locator('[data-k2-part="Dialog"]').count()).toBe(1);
          expect(await dialog.locator(".k2b-text-input, .cloud-code__secret-form").count()).toBe(0);
          // its main button is the Code page's blue primary, not Gustav's action
          const fill = (node: Element) => getComputedStyle(node).backgroundColor;
          expect(await dialog.locator('[data-variant="primary"]').evaluate(fill)).not.toBe(
            await pane.getByRole("button", { name: "Bearbeiten mit Gustav", exact: true }).first().evaluate(fill),
          );
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        };
        await pane.getByRole("button", { name: "Secret hinzufügen" }).click();
        await dialog.waitFor();
        // name, URL, path, header and value in mono; the value hidden behind its eye
        expect(await dialog.locator("[data-mono]").count()).toBe(5);
        expect(await dialog.getByRole("button", { name: "Passwort anzeigen" }).count()).toBe(1);
        await shootDialog("create");
        await row.getByRole("button", { name: "Ersetzen" }).click();
        await shootDialog("replace");
        await row.locator("button[aria-haspopup]").click();
        await page.getByRole("menuitem", { name: "URL ändern …" }).click();
        // a typical API address stays whole in its full-width field (about 34 mono characters on the phone)
        await dialog
          .locator('input[type="url"]')
          .fill(view === phone ? "https://api.lager-beispiel.de" : "https://api.buchhaltung-beispiel.de");
        expect(
          await dialog.locator('input[type="url"]').evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth),
        ).toBe(true);
        await dialog.locator('input[type="url"]').fill("https://api.neu-beispiel.de");
        await dialog.locator(".cp-diff").waitFor();
        await shootDialog("binding");
        expect(await layoutProblems(page)).toEqual([]);
        // What happened to a secret stands as a v2 notice at the top of the secrets.
        for (const state of ["secrets-unsubmitted", "secrets-refused"] as const) {
          await page.goto(new URL(`/app/assistant/code/c_woche1?tab=rights&state=${state}`, page.url()).href);
          const secrets = pane.locator('section[aria-labelledby="cp-rx-secrets"]');
          await secrets.waitFor();
          await secrets.scrollIntoViewIfNeeded();
          await settled(page);
          await shoot(page, `${view.name}-code-secret-${state}`);
          expect(await secrets.locator('[data-k2-part="Notice"]').count()).toBe(1);
          expect(await layoutProblems(page)).toEqual([]);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: a Project's chats load at the list's end in the port's row, and a failed page says so there with its retry`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj09", { state: "worst", open: false });
      try {
        const list = page.locator(".gp-chats");
        await list.locator("[data-virtual-index]").first().waitFor();
        // The port's row: 46 px and its line; where the Project is at most 600 px wide, the description stacks (50 px).
        const stacked = await page.locator(".gp").evaluate((gp) => gp.getBoundingClientRect().width <= 600);
        const row = stacked ? 51 : 47;
        // Bring the list's end into view until the second server page's last chat stands in it.
        const readTo = async (title: string) => {
          for (let step = 0; step < 40 && (await list.getByRole("link", { name: title, exact: true }).count()) === 0; step++) {
            await list.evaluate((element) => {
              const items = element.querySelectorAll("[data-virtual-index]");
              (element.querySelector(".k2-virtual-end") ?? items[items.length - 1])?.scrollIntoView({ block: "end" });
            });
            await page.waitForTimeout(100);
          }
        };
        await readTo("Projektchat 40");
        expect(await list.getByRole("link", { name: "Projektchat 40", exact: true }).count()).toBe(1);
        const shape = await list.evaluate((element) => {
          const items = [...element.querySelectorAll<HTMLElement>(".k2-virtual-item")];
          return {
            items: items.length,
            loaded: Number(items[0]?.getAttribute("aria-setsize") ?? 0),
            slots: [...new Set(items.map((item) => item.getBoundingClientRect().height))],
            rows: [...new Set(items.map((item) => item.querySelector(".gp-r")!.getBoundingClientRect().height))],
          };
        });
        // More pages follow, so the list's size is unknown; it draws only the rows near the view, not all it loaded.
        expect(shape.loaded).toBe(-1);
        expect(shape.items).toBeLessThan(60);
        expect(shape.slots).toEqual([row]);
        expect(shape.rows).toEqual([row]);
        // No button grows the list.
        expect(await page.getByRole("button", { name: /Weitere Chats laden/ }).count()).toBe(0);

        // The fourth page fails: the list's end says so with its retry; the retry brings the page.
        let fail = true;
        await page.route("**/api/ai/conversations/page?*", (route) => {
          const url = new URL(route.request().url());
          if (fail && url.searchParams.get("page") === "4") return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          return route.fallback();
        });
        await readTo("Projektchat 60");
        const failed = list.locator('.k2-virtual-end [data-k2-part="Failed"]');
        for (let step = 0; step < 40 && (await failed.count()) === 0; step++) {
          await list.evaluate((element) => element.querySelector(".k2-virtual-end")?.scrollIntoView({ block: "end" }));
          await page.waitForTimeout(100);
        }
        await failed.waitFor();
        fail = false;
        await failed.getByRole("button").click();
        await readTo("Projektchat 80");
        expect(await list.getByRole("link", { name: "Projektchat 80", exact: true }).count()).toBe(1);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test(`${phone.name}: a Project's stacked chat rows stand where they were first drawn; only the list's estimate corrects`, async () => {
    const { context, page, errors } = await open(phone, "/app/assistant?project=Prj09", { state: "worst", open: false });
    try {
      // The rows as they are first put into the page, before any observer or measurement of the browser ran: the picture
      // the server draws, since the server draws the same markup with the same styles.
      await context.addInitScript(() => {
        const seen = new MutationObserver(() => {
          const rows = [...document.querySelectorAll<HTMLElement>(".gp-chats .k2-virtual-item[data-virtual-index]")];
          if (rows.length === 0) return;
          seen.disconnect();
          Object.assign(window, {
            firstRows: rows.map((row) => {
              const rect = row.getBoundingClientRect();
              return { index: row.dataset.virtualIndex, top: rect.top, height: rect.height };
            }),
          });
        });
        seen.observe(document, { childList: true, subtree: true });
      });
      await page.reload();
      const list = page.locator(".gp-chats");
      await list.locator("[data-virtual-index]").first().waitFor();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await page.waitForTimeout(300);
      const { first, now, viewport } = await page.evaluate(() => ({
        first: (window as unknown as { firstRows: { index: string; top: number; height: number }[] }).firstRows,
        now: [...document.querySelectorAll<HTMLElement>(".gp-chats .k2-virtual-item[data-virtual-index]")].map((row) => {
          const rect = row.getBoundingClientRect();
          return { index: row.dataset.virtualIndex, top: rect.top, height: rect.height };
        }),
        viewport: window.innerHeight,
      }));
      // the Project is narrower than 600 px here, so its rows stack: 50 px and their line from the first picture on
      const shown = first.filter((row) => row.top < viewport);
      expect(shown.length).toBeGreaterThan(0);
      expect([...new Set(shown.map((row) => row.height))]).toEqual([51]);
      for (const row of shown) expect(now.find((after) => after.index === row.index)).toEqual(row);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, narrow, wide, large])
    test(`${view.name}: a Project shows its object head and views, its chats under the composer, and its instructions and files`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj03", { open: false });
      try {
        // Ported from mockup v2-assistant v2, screen 3: the Project's own head stands where the path bar stood.
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Buchhaltung 2026"]');
        await pane.getByRole("heading", { level: 1, name: "Buchhaltung 2026" }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-project`);
        // No path bar: the workspace keeps only its slot for the sidebar's toggle.
        expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
        // Its views, with what each holds from the server's read: three chats; two pieces of knowledge and two files.
        const views = pane.getByRole("navigation", { name: "Ansichten des Projekts" });
        expect((await views.getByRole("button").allTextContents()).map((label) => label.replace(/\s+/g, " ").trim())).toEqual([
          "Chats 3",
          "Kontext 4",
          "Einstellungen",
          ...(view === phone ? [] : ["Neuer Chat"]),
        ]);
        for (const title of ["Rechnung 2026-118 prüfen", "Mahnung an Kunde Berger formulieren", "Steuerberater: Fragen zur Umsatzsteuer"]) {
          expect(await pane.getByRole("link", { name: title }).count()).toBe(1);
          // Each chat's settings in its row's menu, as the mockup's ⋯.
          const menu = pane.getByRole("button", { name: `Aktionen für „${title}“` });
          expect(await menu.count()).toBe(1);
          expect(await menu.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
        }
        expect(await page.getByPlaceholder("Neuen Chat in Buchhaltung 2026 beginnen").count()).toBe(1);
        const side = pane.getByRole("complementary", { name: "Projektkontext" });
        await side.waitFor({ state: view === phone ? "hidden" : "visible" });
        if (view !== phone) {
          expect(await side.locator(".gp-shead h2").allTextContents()).toEqual(["Anweisungen", "Dateien2"]);
          expect(await side.getByRole("button", { name: "Oktober.pdf" }).count()).toBe(1);
          // "Neuer Chat" starts the Project's chat where it is written: in its composer.
          await views.getByRole("button", { name: "Neuer Chat" }).click();
          await page.waitForFunction(() => Boolean(document.activeElement?.closest(".gp-composer")));
        }
        // Context holds everything else of the Project (v1's column), so no way of it is lost.
        await views.getByRole("button", { name: /^Kontext/ }).click();
        await pane.getByRole("button", { name: "Mahnstufen und Fristen", exact: true }).waitFor();
        expect(await page.locator(".k2-fab:visible").count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Inside a page-high `Canvas` a state is drawn small unless it says `fill`: easy to forget in a new pane.
  for (const view of [wide, phone])
    for (const [screen, address, words] of [
      ["project", "/app/assistant?project=Prj03", "Hier erscheinen die Chats, die du in diesem Projekt beginnst."],
      ["code", "/app/assistant/code", "Sag Gustav, was regelmäßig für dich passieren soll"],
      ["skill", "/app/assistant?skill=gone01", "Der Skill konnte nicht geladen werden."],
    ] as const)
      test(`${view.name} ${screen}: the state of a whole pane is drawn at the size of a page`, async () => {
        const { context, page } = await open(view, address, { state: "empty", open: false, now: APPS_NOW });
        try {
          const state = page.locator(".k2-state", { hasText: words });
          await state.waitFor();
          await settled(page);
          await shoot(page, `${view.name}-state-${screen}`);
          expect(
            await state.evaluate((element) => {
              const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
              const [state, picture, sentence] = [element.getBoundingClientRect(), box(".k2-ill"), box(".k2-state-text")];
              const middle = (rect: DOMRect) => rect.left + rect.width / 2;
              return {
                picture: [Math.round(picture.width), Math.round(picture.height)],
                toSentence: Math.round(sentence.top - picture.bottom),
                centred: [picture, sentence].every((rect) => Math.abs(middle(rect) - middle(state)) < 1),
              };
            }),
          ).toEqual({ picture: [160, 120], toSentence: 0, centred: true });
          expect(await layoutProblems(page)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  /** break-ui: every screen with the worst realistic data and with none; each break is named, by screen and width. */
  const SCREENS = [
    { name: "apps", address: "/app/assistant/code", pane: "Code", states: ["worst", "empty"] },
    {
      name: "project",
      address: "/app/assistant?project=Prj09",
      pane: "Sanierung Altbau Hauptstraße 12 mit Denkmalschutzauflagen und Fördermitteln",
      states: ["worst"],
    },
    { name: "project-empty", address: "/app/assistant?project=Prj01", pane: "Werkstatt Angebote", states: ["empty"] },
    { name: "prefs", address: "/app/assistant?prefs=personalization", pane: "Personalisieren", states: ["worst", "empty"] },
    { name: "project-settings", address: "/app/assistant?project=Prj09&settings=1", pane: "Projekt-Einstellungen", states: ["worst"] },
  ] as const;
  for (const view of [phone, wide])
    test(`${view.name} break-ui: every Assistant screen holds its worst and its empty data`, async () => {
      const breaks: Record<string, string[]> = {};
      for (const screen of SCREENS)
        for (const state of screen.states) {
          // My apps & automations reads its own day; the page clock follows it, as in the apps test.
          const { context, page, errors, unanswered } = await open(view, screen.address, {
            state,
            open: false,
            ...(screen.name === "apps" ? { now: APPS_NOW } : {}),
          });
          try {
            const pane = page.locator(`[data-k2-part="Pane"][aria-label="${screen.pane}"]`).first();
            await pane.waitFor({ timeout: 10_000 }).catch(() => undefined);
            await settled(page);
            if (screen.name === "apps" && state === "worst" && view === wide) {
              const links = pane.locator("td.cp-pages a").first();
              // a list of links alone: the line comes with the pointer and the focus
              const line = () => links.evaluate((link) => getComputedStyle(link).textDecorationLine);
              expect(await line()).toBe("none");
              expect(await links.locator(".ti-external-link").count()).toBe(1);
              await page.keyboard.press("Tab");
              await links.focus();
              await settled(page);
              expect(await line()).toBe("underline");
              expect(
                await links.evaluate((link) => {
                  const bounds = link.getBoundingClientRect();
                  const cell = link.closest("td")!.getBoundingClientRect();
                  return bounds.width > 0 && bounds.left >= cell.left && bounds.right <= cell.right && bounds.bottom <= cell.bottom;
                }),
              ).toBe(true);
              expect(await pane.getByRole("link", { name: "+45 weitere Seiten", exact: true }).getAttribute("href")).toBe(
                "/app/grids/b_werk01/code",
              );
              expect(await pane.locator("td.cp-pages").first().getByRole("link").count()).toBe(6);
            }
            await shoot(page, `${view.name}-break-${screen.name}-${state}`);
            const found = [
              ...((await pane.count()) === 0 ? [`no pane "${screen.pane}"`] : []),
              ...(await layoutProblems(page)),
              ...errors,
              ...unanswered.map((entry) => `unanswered ${entry}`),
            ];
            if (found.length) breaks[`${screen.name} ${state}`] = found;
          } finally {
            await context.close();
          }
        }
      if (view === wide) {
        // All chats: the worst history of 500 chats, opened from the sidebar.
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { state: "worst" });
        try {
          await page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true }).click();
          await page.getByRole("dialog", { name: "Alle Chats" }).locator(".gc-r").first().waitFor();
          await settled(page);
          await shoot(page, `${view.name}-break-all-chats-worst`);
          const found = [...(await layoutProblems(page)), ...errors, ...unanswered.map((entry) => `unanswered ${entry}`)];
          if (found.length) breaks["all-chats worst"] = found;
        } finally {
          await context.close();
        }
      }
      expect(breaks).toEqual({});
    }, 240_000);

  test("on the phone the chat fills the screen and its composer stands in view", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant");
    try {
      // A chat's main action is its composer: nothing floats over it.
      expect(await page.locator(".k2-fab:visible").count()).toBe(0);
      // One search on the phone: the shell's bar; the head's field folds into it.
      expect(await visibleSearchControls(page)).toHaveLength(1);
      const composer = page.locator(".assistant-chat-composer");
      const rect = await composer.boundingBox();
      expect(rect && rect.y + rect.height <= phone.height).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("New chat at the top of the sidebar starts a chat", async () => {
    const { context, page, errors, created } = await open(wide, "/app/assistant");
    try {
      // HEAD RULE: no head row; search and New chat are the two symbols at the top of the sidebar.
      expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
      const nav = page.locator('[data-k2-part="Nav"]');
      await nav.getByRole("button", { name: "Alle Chats durchsuchen" }).waitFor({ state: "visible" });
      await nav.getByRole("button", { name: "Neuer Chat" }).click();
      await page.waitForURL(/conversation=New001/);
      expect(created()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed queue read keeps the draft and blocks submission until retry", async () => {
    const { page, context } = await open(wide, "/app/assistant", { busy: true });
    try {
      await page.route("**/queue", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
      await page.reload();
      const retry = page.getByRole("button", { name: "Erneut versuchen" }).first();
      await retry.waitFor();
      const field = page.locator(".assistant-chat-composer textarea").first();
      await field.fill("Entwurf");
      await field.press("Enter");
      expect(await field.inputValue()).toContain("Entwurf");
      await page.unroute("**/queue");
      await retry.click();
      await page.locator(".gq").waitFor();
      await page.route("**/Yes001/queue", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
      await page.locator('[data-k2-part="Nav"] a[href$="conversation=Yes001"]').first().click();
      await retry.waitFor();
      expect(await page.locator(".gq").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 60000);

  test("a message goes out from the composer in the v2 pane", async () => {
    const { context, page, errors, sent, posted } = await open(wide, "/app/assistant");
    try {
      const field = page.locator(".assistant-chat-composer textarea").first();
      await field.fill("Und die Anfahrt?");
      await field.press("Enter");
      await until(() => sent.length > 0);
      // The answer streams through Cloud's shared chat parts (tested with them); here the turn goes out with its text.
      expect(posted.some((entry) => entry.path.endsWith("/draft") && JSON.stringify(entry.body).includes("Und die Anfahrt?"))).toBe(true);
      expect(sent).toHaveLength(1);
      expect(await field.inputValue()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Waiting for you and Code replace each other on click, Back and Forward", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant?approvals=1", { waiting: true });
    try {
      const nav = page.locator('[data-k2-part="Nav"]');
      const code = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
      const waiting = page.locator('[data-k2-part="Pane"][aria-label="Wartet auf dich"]');
      await waiting.waitFor();
      await nav.locator('a[href="/app/assistant?code=1"]').click();
      await code.waitFor();
      expect(await waiting.count()).toBe(0);
      await page.goBack();
      await waiting.waitFor();
      expect(await code.count()).toBe(0);
      await page.goForward();
      await code.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Waiting for you keeps the v2 rules, and an approval is decided in place", async () => {
    for (const view of [wide, phone]) {
      const { context, page, errors, posted } = await open(view, "/app/assistant?approvals=1", { waiting: true });
      try {
        await shoot(page, `${view.name}-waiting`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await page.getByText("Version 2 von „Lagerliste exportieren“ einschalten").count()).toBe(1);
        expect(await page.getByRole("button", { name: "Chat wiederherstellen" }).count()).toBe(1);
        // Only the sidebar has the aggregate. Each group in the pane carries its own count.
        if (view === wide) {
          expect(await page.locator('[data-k2-part="Nav"] a[href="/app/assistant?approvals=1"] .k2-ni-count').textContent()).toBe("5");
          expect(await page.locator('[data-k2-part="StatusRow"]').count()).toBe(0);
        }
        if (view === wide) {
          await page.getByRole("button", { name: "Rückfrage zu Rechnung 2026-118 an Frau Berger senden" }).click();
          await until(() => posted.some((entry) => entry.path.startsWith("/api/approvals/")));
          expect(posted.some((entry) => entry.path.startsWith("/api/approvals/"))).toBe(true);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  // The chat's settings are a v2 dialog: its name, description and pin, how search finds it. A failed save keeps the
  // dialog with the reason; the saved chat says so, and the focus goes back to the chat's menu.
  test("the AI gateway retries an unreadable status and replaces the address when it is switched off", async () => {
    const { page, context } = await open(wide, "/app/assistant?prefs=api-access", { open: false, prefsFailed: true });
    try {
      let available = false;
      await page.route("**/api/ai/status", (route) =>
        available
          ? route.fulfill({ json: { openaiApi: { enabled: false }, classes: [], options: [] } })
          : route.fulfill({ status: 503, json: {} }),
      );
      await page.reload();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(new URL(page.url()).search).toBe("?prefs=api-access");
      const length = await page.evaluate(() => history.length);
      available = true;
      await retry.click();
      await page.waitForURL(/prefs=personalization$/);
      await page.getByRole("heading", { name: "Über dich" }).waitFor();
      expect(await page.evaluate(() => history.length)).toBe(length);
    } finally {
      await context.close();
    }
  }, 60000);
  test("chat index retry reads status without requesting a new run", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      let reads = 0;
      let writes = 0;
      await page.route("**/enrichment", (route) =>
        ++reads === 1
          ? route.fulfill({ status: 503, json: {} })
          : route.fulfill({ json: { status: { enrichedAt: FIXTURE_NOW, dirty: false, keywords: ["Montage"] }, runs: [] } }),
      );
      await page.route("**/reindex", (route) => {
        writes++;
        return route.fulfill({ json: {} });
      });
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chat bearbeiten …" }).click();
      const dialog = page.getByRole("dialog");
      // no run is there to keep: the failure stands in their place, one sentence under its motif, and no box
      const failed = dialog.locator(`[data-k2-part="Failed"]`, { hasText: "Der Indexstatus konnte nicht geladen werden." });
      await failed.waitFor();
      expect(await failed.locator("svg.k2-ill").getAttribute("data-name")).toBe("error");
      expect(await dialog.locator(`[data-k2-part="Notice"]`).count()).toBe(0);
      await failed.getByRole("button", { name: "Erneut versuchen" }).click();
      await dialog.getByText("Montage", { exact: true }).waitFor();
      expect(reads).toBe(2);
      expect(writes).toBe(0);
    } finally {
      await context.close();
    }
  }, 60000);

  test("a chat is renamed in its v2 settings from its row's menu, a failed save stays with its reason", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant");
    try {
      let saves = 0;
      await page.route(`${ORIGIN}/api/ai/conversations/*/enrichment`, (route) =>
        route.fulfill({
          json: {
            status: { enrichedAt: FIXTURE_NOW, dirty: false, keywords: ["Rechnung", "Angebot", "Montage"] },
            runs: [
              {
                id: "run1",
                status: "ok",
                trigger: "auto",
                modelId: "m",
                durationMs: 1840,
                keywordsCount: 3,
                titleUpdated: false,
                error: null,
                createdAt: FIXTURE_NOW,
              },
            ],
          },
        }),
      );
      await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}`, (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        saves++;
        // An unknown code first, then a chat that is gone: the server's words are English and stay out.
        if (saves === 1) return route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } });
        if (saves === 2) return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Conversation not found" } });
        const body = route.request().postDataJSON() as { title: string };
        const chat = fixtureConversations("usual").find((each) => each.id === FIXTURE_OPEN_ID)!;
        return route.fulfill({ json: { ...chat, title: body.title } });
      });
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chat bearbeiten …" }).click();
      const dialog = page.locator('[data-k2-part="Dialog"]');
      await dialog.getByRole("heading", { name: "Chat-Einstellungen" }).waitFor();
      // The chat's menu closed as the settings opened; it does not wait open behind them.
      await page.getByRole("menu").waitFor({ state: "detached" });
      const name = dialog.getByRole("textbox", { name: "Name" });
      await dialog.getByText("Rechnung", { exact: true }).waitFor();
      await settled(page);
      await shoot(page, "1440-chat-settings");
      expect(await dialog.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
      await name.fill("Rechnung 2026-118 geprüft");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      // The notice says the failure in the page's words: alone for a code it does not know, with the reason for one it does.
      const notice = dialog.locator('[data-k2-part="Notice"]');
      await notice.getByText("Der Chat konnte nicht gespeichert werden.", { exact: false }).waitFor();
      expect((await notice.textContent())?.trim()).toBe("Der Chat konnte nicht gespeichert werden. Deine Änderungen sind noch da.");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await notice.getByText("Diesen Chat gibt es nicht mehr.", { exact: false }).waitFor();
      expect(await notice.textContent()).not.toContain("not found");
      expect(await name.inputValue()).toBe("Rechnung 2026-118 geprüft");
      await settled(page);
      await shoot(page, "1440-chat-settings-failed");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(saves).toBe(3);
      await page.getByText("Chat gespeichert").first().waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Aktionen für ") ?? false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a Project's chat is archived from its settings after a red question that names the discarded queue", async () => {
    const { context, page, errors, posted } = await open(wide, "/app/assistant?project=Prj03", { open: false });
    try {
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Buchhaltung 2026"]');
      await pane.getByRole("button", { name: "Aktionen für „Rechnung 2026-118 prüfen“" }).click();
      await page.getByRole("menuitem", { name: "Rechnung 2026-118 prüfen bearbeiten" }).click();
      const dialog = page.locator('[data-k2-part="Dialog"]');
      await dialog.getByRole("heading", { name: "Chat-Einstellungen" }).waitFor();
      await dialog.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Chat archivieren" }).click();
      // Its queue is not known here, so the question says waiting messages go, and its button is red.
      const question = page.getByRole("alertdialog");
      await question.getByText("Wartende Nachrichten werden verworfen.", { exact: false }).waitFor();
      const yes = question.getByRole("button", { name: "Chat archivieren" });
      expect(await yes.getAttribute("data-danger")).toBe("");
      await yes.click();
      await question.waitFor({ state: "detached" });
      await page.getByText("Chat archiviert").first().waitFor();
      expect(posted.filter((entry) => /^\/api\/ai\/conversations\/[^/]+\/archive$/.test(entry.path))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a chat is archived after the question and the page leaves it", async () => {
    const { context, page, errors, posted } = await open(wide, "/app/assistant");
    try {
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Archivieren …" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Chat archivieren" }).click();
      await page.waitForURL((url) => !url.search.includes("conversation="));
      expect(posted.some((entry) => entry.path === "/api/ai/conversations/Tod003/archive")).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the sidebar's search symbol opens Cloud's search with the Assistant's chats as its scope, no field of its own", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant");
    try {
      expect(await page.getByRole("searchbox").count()).toBe(0);
      await page.locator('[data-k2-part="Nav"]').getByRole("button", { name: "Alle Chats durchsuchen" }).click();
      const searches = await page.waitForFunction(
        () =>
          (window as unknown as { assistantV2Searches: unknown[] }).assistantV2Searches.length > 0 &&
          (window as unknown as { assistantV2Searches: unknown[] }).assistantV2Searches,
      );
      expect(JSON.stringify(await searches.jsonValue())).toContain('"appId":"assistant"');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the shell's menu gets the sidebar's entries, chats with their deeds", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant");
    try {
      await shoot(page, "390-chat");
      // The shell's phone menu reads what the page provides; its own rendering is the shell's and tested there.
      const items = await page.evaluate(() => {
        type Item = { label: string; href?: string; actions?: { label: string }[]; children?: Item[] };
        const state = (window as unknown as { __cloudWorkspaceNavigation?: { label: string; navigation: { items: () => Item[] } } })
          .__cloudWorkspaceNavigation;
        const flat = (list: Item[]): Item[] => list.flatMap((item) => [item, ...flat(item.children ?? [])]);
        return state ? { label: state.label, items: flat(state.navigation.items()) } : null;
      });
      expect(items?.label).toBe("Gustav");
      const chat = items?.items.find((item) => item.label === "Urlaubsplanung Dezember");
      expect(chat?.href).toBe("/app/assistant?conversation=Yes001");
      expect(chat?.actions?.map((action) => action.label)).toContain("Chat bearbeiten …");
      expect(items?.items.some((item) => item.label === "Werkstatt Angebote")).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("measure: elements on the first picture, usual and the most open chats the sidebar lists", async () => {
    for (const state of ["usual", "huge"] as const) {
      const started = performance.now();
      const { context, page, errors } = await open(wide, "/app/assistant", { state });
      try {
        const ready = Math.round(performance.now() - started);
        // The end of the bounded list: "Weitere Chats …" in the picture.
        if (state === "huge") await page.getByRole("button", { name: "Weitere Chats …" }).scrollIntoViewIfNeeded();
        await shoot(page, `1440-measure-${state}`);
        const counts = await page.evaluate(() => ({
          all: document.querySelectorAll("*").length,
          nav: document.querySelectorAll('[data-k2-part="Nav"] *').length,
          loading: document.querySelectorAll('[data-k2-part="Loading"]').length,
        }));
        console.log(`measure ${state}: ready ${ready} ms, elements ${counts.all}, in the sidebar ${counts.nav}, loading ${counts.loading}`);
        expect(counts.loading).toBe(0);
        if (state === "huge") {
          expect(await page.getByRole("button", { name: "Weitere Chats …" }).count()).toBe(1);
          // The sidebar's bound keeps the page small: its 40 chats stay under 1,200 elements.
          expect(counts.all).toBeLessThan(1_200);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  // One pane at a time on the phone, as in v1: the one in front is the detail, and the other one gives way.
  test("on the phone a stored tab stays behind the chat on the first picture, and the composer stands in view", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant", { tabs: true });
    try {
      expect(await page.locator('[data-k2-part="Pane"][aria-label="Chat"]').getAttribute("data-detail")).toBe("");
      await page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]').waitFor({ state: "hidden" });
      const composer = await page.locator(".assistant-chat-composer").boundingBox();
      expect(composer && composer.y + composer.height <= phone.height).toBe(true);
      await shoot(page, "390-chat-with-tabs");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  const openInThisChat = async (page: Page, phoneMenu = false) => {
    if (phoneMenu) {
      // The phone has no sidebar: the shell's menu holds the open chat's row with its deeds (tested in the shell); the
      // deed runs as a tap there would run it.
      const ran = await page.evaluate(async () => {
        type Item = { id: string; label: string; active?: boolean; actions?: Item[]; children?: Item[] };
        const state = (
          window as unknown as {
            __cloudWorkspaceNavigation?: { navigation: { items: () => Item[]; activate: (id: string) => Promise<void> } };
          }
        ).__cloudWorkspaceNavigation;
        const flat = (list: Item[]): Item[] => list.flatMap((item) => [item, ...flat(item.children ?? [])]);
        const open = flat(state?.navigation.items() ?? []).find((item) => item.active && item.actions?.length);
        const deed = open?.actions?.find((action) => action.label === "In diesem Chat");
        if (!state || !deed) return false;
        await state.navigation.activate(deed.id);
        return true;
      });
      expect(ran).toBe(true);
      return;
    }
    await openChatMenu(page);
    await page.getByRole("menuitem", { name: "In diesem Chat" }).click();
  };

  for (const view of [wide, phone]) {
    test(view.name + ": In diesem Chat opens one overview without another workspace", async () => {
      const { context, page, errors } = await open(view, "/app/assistant");
      try {
        await openInThisChat(page, view === phone);
        const panel = page.locator(view === wide ? ".gv-pnl" : ".gv-sheet");
        await panel.getByText("In diesem Chat", { exact: true }).first().waitFor();
        expect(await page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]').count()).toBe(0);
        await openDetail(panel, "Kontext");
        await panel
          .getByText("Secrets und Freigaben", { exact: false })
          .or(panel.getByText("Secrets", { exact: false }))
          .first()
          .waitFor({ timeout: 5000 });
        await panel.locator(".gv-end").click();
        await panel.waitFor({ state: "hidden" });
        await page.locator(".assistant-chat-composer").waitFor({ state: "visible" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("All chats retries the failed second page without losing the first", async () => {
    const { page, context } = await open(wide, "/app/assistant", { state: "huge" });
    try {
      let attempts = 0;
      await page.route("**/conversations/page?*", (route) => {
        if (new URL(route.request().url()).searchParams.get("page") === "2" && ++attempts === 1)
          return route.fulfill({ status: 503, json: { message: "offline" } });
        return route.fallback();
      });
      await page.locator('[data-k2-part="Nav"]').getByText("Weitere Chats …", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Alle Chats" });
      const retry = dialog.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await dialog.locator(".gc-r").count()).toBeGreaterThan(0);
      await retry.click();
      await until(() => attempts === 2);
      await retry.waitFor({ state: "detached" });
    } finally {
      await context.close();
    }
  }, 60000);

  test("All chats holds a thousand chats in one list: scrolling asks for the next pages, and the rendered rows stay bounded", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant", { state: "huge" });
    try {
      // A long history: the sidebar's "Weitere Chats …" opens All chats.
      await page.locator('[data-k2-part="Nav"]').getByText("Weitere Chats …", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Alle Chats" });
      await dialog.locator(".gc-r").first().waitFor();
      const pages = () => calls.filter((call) => call.includes("/conversations/page?") && call.includes("perPage=20"));
      const highest = () => Math.max(0, ...pages().map((call) => Number(/[?&]page=(\d+)/.exec(call)?.[1] ?? 0)));
      // The feed fills its window (520 px and 600 px overscan each side) by itself; every scroll to the end asks for the
      // next page of twenty, never all of them.
      for (let round = 0; round < 3; round++) {
        const next = highest() + 1;
        const loaded = page.waitForResponse(
          (response) => response.url().includes("/conversations/page") && new RegExp(`[?&]page=${next}(&|$)`).test(response.url()),
        );
        await dialog.evaluate((root) => {
          const scroller = [...root.querySelectorAll<HTMLElement>("*")].find((element) => element.scrollHeight > element.clientHeight + 4);
          scroller?.scrollTo({ top: scroller.scrollHeight });
        });
        await loaded;
      }
      expect(highest()).toBeLessThan(10);
      expect(await dialog.locator(".gc-r").count()).toBeLessThanOrEqual(45);
      await dialog.getByText("1.000 Chats", { exact: true }).waitFor();
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, narrow])
    test(`${view.name}: All chats opens as a v2 dialog, searches, and restores an archived chat`, async () => {
      const { context, page, errors, unanswered, posted } = await open(view, "/app/assistant");
      try {
        await page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Alle Chats" });
        // Ported from mockup screen 6: the views Offen · Erledigt · Archiv, the search and one filter, chats by day.
        await dialog.locator(".gc-r").first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-all-chats`);
        const views = dialog.getByRole("navigation", { name: "Welche Chats" });
        expect((await views.getByRole("button").allTextContents()).map((label) => label.replace(/\d+/g, "").trim())).toEqual([
          "Offen",
          "Erledigt",
          "Archiv",
        ]);
        expect(await views.getByRole("button", { name: /^Offen/ }).getAttribute("aria-current")).toBe("page");
        // Every view says how many chats it holds, as the mockup does.
        await views.getByRole("button", { name: /^Archiv\s*\d/ }).waitFor();
        await views.getByRole("button", { name: /^Erledigt\s*\d/ }).waitFor();
        // One list without pages: Cloud's VirtualFeed renders the rows in view, the days head their first chat, and the
        // foot says how many chats the view holds.
        expect(await dialog.locator(".gc-r").count()).toBeGreaterThan(4);
        expect(await dialog.locator(".gc-day").count()).toBeGreaterThan(0);
        expect(await dialog.getByRole("button", { name: "Weiter" }).count()).toBe(0);
        // The views stand left, 24 px apart, as before: tabs, not a stretched segment.
        const tabs = await views.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect()));
        expect(Math.round(tabs[0]!.left - (await views.evaluate((nav) => nav.getBoundingClientRect().left)))).toBe(0);
        expect([Math.round(tabs[1]!.left - tabs[0]!.right), Math.round(tabs[2]!.left - tabs[1]!.right)]).toEqual([24, 24]);
        // The search narrows the page as the server does.
        // The search and the project menu beside it stand in one control height, the platform's.
        const toolHeights = () =>
          dialog.locator(".gc-tool").evaluate((tool) => {
            const search = tool.querySelector('.gc-search [data-k2-part="Input"]')!;
            const menu = [...tool.children].find((child) => !child.classList.contains("gc-search"))!;
            const trigger = menu.matches("button") ? menu : menu.querySelector("button")!;
            const height = (control: Element) => Math.round(control.getBoundingClientRect().height);
            return [height(search), height(trigger)] as const;
          });
        const [wideSearch, wideMenu] = await toolHeights();
        expect(wideSearch).toBe(wideMenu);
        await dialog.getByRole("searchbox").fill("Rechnung");
        await waitForHistoryResults(dialog, 1);
        expect(await dialog.locator(".gc-r").first().textContent()).toContain("Rechnung 2026-118 prüfen");
        // Nothing found: the motif and one sentence in the middle of the list's place.
        await dialog.getByRole("searchbox").fill("Gibt es nicht");
        const none = dialog.locator('[data-k2-part="Empty"]');
        await none.waitFor();
        expect(await none.locator("svg.k2-ill").getAttribute("data-name")).toBe("search");
        expect((await none.locator(".k2-state-text").textContent())?.trim()).toBe(
          "Keine Treffer für „Gibt es nicht“. Du kannst die Suche leeren.",
        );
        await settled(page);
        await shoot(page, `${view.name}-all-chats-none`);
        // Clearing the search from the sentence leaves the focus in the search field.
        await none.getByRole("button", { name: "die Suche leeren" }).click();
        expect(await dialog.getByRole("searchbox").evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await dialog.getByRole("searchbox").inputValue()).toBe("");
        // Archived chats are restored from their row.
        // Clearing is debounced; the feed may already have loaded more than one page when it completes.
        await waitForHistoryResults(dialog, fixtureConversations("usual").length);
        const archive = views.getByRole("button", { name: /^Archiv/ });
        await archive.click();
        await views
          .locator('button[aria-current="page"]')
          .filter({ hasText: /^Archiv/ })
          .waitFor();
        await dialog.getByRole("button", { name: "Chat wiederherstellen" }).first().waitFor({ state: "attached" });
        await settled(page);
        await shoot(page, `${view.name}-all-chats-archived`);
        await dialog.getByRole("button", { name: "Chat wiederherstellen" }).first().click();
        await until(() => posted.some((entry) => entry.path.endsWith("/restore")));
        expect(posted.some((entry) => entry.path.endsWith("/restore"))).toBe(true);
        // Below 1024 px v2's fields grow to the finger's height; the search grows with them (no height of its own), and
        // the project menu, stacked under it on the phone, keeps the platform's button height.
        await page.setViewportSize({ width: 390, height: 844 });
        await settled(page);
        const [phoneSearch, phoneMenu] = await toolHeights();
        expect(phoneSearch).toBeGreaterThan(wideSearch);
        expect(phoneSearch).toBeGreaterThanOrEqual(phoneMenu);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the learning history keeps the source chat and keyboard focus while inspecting changes`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?prefs=personalization");
      try {
        const run = {
          id: "learn-1",
          conversationId: FIXTURE_OPEN_ID,
          conversationTitle: "Angebot Küche",
          kind: "turn",
          status: "ok",
          modelId: "test-model",
          durationMs: 980,
          addedCount: 0,
          updatedCount: 1,
          mergedCount: 0,
          retiredCount: 0,
          inputTokens: 100,
          outputTokens: 20,
          accountedTokens: 120,
          changes: [{ action: "updated", kind: "preference", content: "Antworten als Liste", previousContent: "Antworten als Absatz" }],
          error: null,
          createdAt: FIXTURE_NOW,
        };
        await page.route("**/api/ai/memory-learning-runs?*", (route) =>
          route.fulfill({
            json: {
              runs: [run, { ...run, id: "learn-2", conversationId: null, conversationTitle: "Gelöschter Chat" }],
              total: 2,
              perPage: 20,
              nextCursor: null,
            },
          }),
        );
        const openHistory = page.getByRole("button", { name: "Lernaktivität", exact: true });
        await openHistory.click();
        const dialog = page.getByRole("dialog", { name: "Lernaktivität der Personalisierung" });
        const events = dialog.locator('[data-k2-part="Digest.Entry"]');
        const link = events.first().getByRole("link", { name: run.conversationTitle });
        await link.waitFor();
        expect(new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("conversation")).toBe(run.conversationId);
        expect(await events.last().getByRole("link").count()).toBe(0);
        const toggle = events.first().getByRole("button", { name: /Angebot Küche/ });
        await toggle.press("Enter");
        const changed = dialog.getByText("Antworten als Liste", { exact: true });
        await changed.waitFor();
        expect(await events.first().textContent()).toContain("Vorheriger Wert: Antworten als Absatz");
        expect(await toggle.evaluate((button) => document.activeElement === button)).toBe(true);
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await page.keyboard.press("Space");
        await changed.waitFor({ state: "detached" });
        expect(await toggle.getAttribute("aria-expanded")).toBe("false");
        expect(await toggle.evaluate((button) => document.activeElement === button)).toBe(true);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        expect(await openHistory.evaluate((button) => document.activeElement === button)).toBe(true);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, narrow])
    test(`${view.name}: Personalize opens Gustav's settings as a page whose tabs live in the address`, async () => {
      const { context, page, errors, unanswered, posted } = await open(view, "/app/assistant");
      try {
        await page.locator('[data-k2-part="Nav"]').getByText("Personalisieren", { exact: true }).click();
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Personalisieren"]');
        // Ported from mockup screen 4: the object head names the page; its tabs are links in the address.
        await pane.getByRole("heading", { level: 1, name: "Gustav-Einstellungen" }).waitFor();
        await until(() => page.url().includes("?prefs=personalization"));
        expect(new URL(page.url()).search).toBe("?prefs=personalization");
        await settled(page);
        await shoot(page, `${view.name}-prefs`);
        // The history button sits directly to the left of the second switch.
        await pane.getByRole("link", { name: "Skills 4" }).waitFor();
        expect(await pane.getByRole("searchbox", { name: "Erinnerungen durchsuchen" }).count()).toBe(0);
        const activity = pane.getByRole("button", { name: "Lernaktivität" });
        await activity.waitFor();
        await settled(page);
        const switches = await pane
          .locator('[data-k2-part="Check"][data-switch]')
          .evaluateAll((marks) => marks.map((mark) => mark.getBoundingClientRect().right));
        expect(switches).toHaveLength(2);
        expect(switches[0]).toBeCloseTo(switches[1]!, 0);
        const gap = await activity.evaluate((button) => {
          const toggle = button.closest("li")!.querySelector('[data-k2-part="Check"]')!.getBoundingClientRect();
          return toggle.left - button.getBoundingClientRect().right;
        });
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(16);
        // Mockup screen 4 leads with "Über dich": a changed name brings Cloud's bar, and Speichern sends the field alone.
        const callName = pane.getByRole("textbox", { name: "So nennt dich Gustav" });
        expect(await callName.inputValue()).toBe("Mira");
        await callName.fill("Mira Solberg");
        await pane.locator('[data-k2-part="UnsavedBar"]').getByRole("button", { name: "Speichern" }).click();
        await until(() => posted.some((entry) => entry.path === "/api/ai/prefs"));
        expect(posted.find((entry) => entry.path === "/api/ai/prefs")?.body).toEqual({
          about: { name: "Mira Solberg" },
        });
        await pane.locator('[data-k2-part="UnsavedBar"]').waitFor({ state: "detached" });
        // v2's Select shows the chosen style in its button.
        expect(await pane.getByRole("combobox", { name: "So soll Gustav antworten" }).textContent()).toContain("Kurz und direkt");
        // Personalization's switches save with Cloud's bar: a change brings it, Verwerfen takes it back.
        const use = pane.getByRole("switch", { name: "In Gustav-Chats verwenden" });
        expect(await use.isChecked()).toBe(true);
        await pane
          .locator('[data-k2-part="Check"]')
          .filter({ has: page.getByRole("switch", { name: "In Gustav-Chats verwenden" }) })
          .click();
        const bar = pane.locator('[data-k2-part="UnsavedBar"]');
        await bar.waitFor();
        await shoot(page, `${view.name}-prefs-unsaved`);
        await pane.getByRole("link", { name: "Chat" }).click();
        await pane.getByRole("switch", { name: "Nächste Nachricht vorschlagen" }).waitFor();
        await bar.waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        await pane.getByRole("link", { name: "Personalisierung" }).click();
        expect(await use.isChecked()).toBe(false);
        await bar.getByRole("button", { name: "Verwerfen" }).click();
        await bar.waitFor({ state: "detached" });
        expect(await use.isChecked()).toBe(true);
        await pane.getByRole("link", { name: "Chat" }).click();
        await until(() => page.url().includes("?prefs=chat"));
        expect(new URL(page.url()).search).toBe("?prefs=chat");
        await pane.getByRole("switch", { name: "Nächste Nachricht vorschlagen" }).waitFor();
        // Every tab draws its parts on the page, none of them only a dialog could hold.
        for (const tab of ["Skills", "System-Prompt", "Freigaben", "KI-Gateway", "Personalisierung"]) {
          await pane.getByRole("link", { name: tab }).click();
          await settled(page);
          await shoot(page, `${view.name}-prefs-${tab.toLowerCase()}`);
          if (tab === "System-Prompt") {
            const prompt = pane.locator(".gs-pre");
            await prompt.waitFor();
            const sizes = await prompt.evaluate((element) => {
              const area = element.closest(".gp-body--settings")!;
              return {
                fullText: element.scrollHeight <= element.clientHeight + 1,
                reachesBottom: element.getBoundingClientRect().bottom >= area.getBoundingClientRect().bottom,
                scrolls: area.scrollHeight > area.clientHeight,
              };
            });
            expect(sizes).toEqual({ fullText: true, reachesBottom: true, scrolls: true });
          }
          expect(await pane.textContent()).not.toContain("[object Object]");
        }
        await pane.getByRole("link", { name: "Chat" }).click();
        await until(() => page.url().includes("?prefs=chat"));
        await pane.getByRole("link", { name: "Personalisierung" }).click();
        await until(() => page.url().includes("?prefs=personalization"));
        // Back returns to the tab before.
        await page.goBack();
        await until(() => page.url().includes("?prefs=chat"));
        expect(new URL(page.url()).search).toBe("?prefs=chat");
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("phone: Gustav's settings and a Project's settings keep the v2 rules: one column, the words above the fields", async () => {
    for (const [name, address, heading] of [
      ["prefs", "/app/assistant?prefs=personalization", "Gustav-Einstellungen"],
      ["project-settings", "/app/assistant?project=Prj03&settings=1", "Buchhaltung 2026"],
    ] as const) {
      const { context, page, errors, unanswered } = await open(phone, address, { open: false });
      try {
        await page.getByRole("heading", { level: 1, name: heading }).waitFor();
        await settled(page);
        await shoot(page, `390-${name}`);
        if (name === "project-settings") {
          await page.locator('[data-k2-part="Select"]').first().scrollIntoViewIfNeeded();
          await shoot(page, "390-project-settings-model");
        }
        // One column on the phone: a section's words stand above its fields, never beside them.
        const columns = await page
          .locator(".gs-sec")
          .first()
          .evaluate((section) => getComputedStyle(section).gridTemplateColumns.split(" ").length);
        expect(columns).toBe(1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  // Both pages scroll inside a drawing that fills the pane, and the platform keeps the room for its bar there (#7501):
  // a padding of their own for it would make the page jump when the bar goes.
  for (const view of [wide, phone])
    for (const [name, address, field] of [
      ["Gustav's settings", "/app/assistant?prefs=personalization", "So nennt dich Gustav"],
      ["a Project's settings", "/app/assistant?project=Prj03&settings=1", "Name"],
    ] as const)
      test(`${view.name}: ${name} keep one room for the bar of unsaved changes, and nothing moves when it goes at the end`, async () => {
        const { context, page, errors, unanswered } = await open(view, address, { open: false });
        try {
          const input = page.locator(".gp-body--settings").getByRole("textbox", { name: field, exact: true }).first();
          await input.waitFor();
          await input.fill("Mira Solberg");
          const bar = page.locator('[data-k2-part="UnsavedBar"]');
          await bar.waitFor();
          await settled(page);
          const places = () =>
            page.evaluate(() => {
              const body = document.querySelector(".gp-body--settings")!;
              const drawing = body.closest('[data-k2-part="Canvas"]')!.getBoundingClientRect();
              return {
                last: Math.round([...body.querySelectorAll(".gs-sec")].at(-1)!.getBoundingClientRect().bottom),
                drawing: [drawing.top, drawing.bottom].map(Math.round),
                body: Math.round(body.getBoundingClientRect().bottom),
              };
            });
          const scroll = async (by: number) => {
            await page.locator(".gp-body--settings").evaluate((body, by) => body.scrollBy({ top: by, behavior: "instant" }), by);
            await settled(page);
          };
          const top = await places();
          await scroll(100_000);
          const end = await places();
          // the page reaches the bottom behind the bar, and its last part stands above the bar
          expect({ drawing: end.drawing, body: end.body }).toEqual({ drawing: top.drawing, body: top.drawing[1]! });
          expect(end.last).toBeLessThanOrEqual((await bar.boundingBox())!.y);
          // Below the drawing stands the list of what changed. It comes over the page at its end, to its place above the bar.
          const list = page.locator('[data-k2-part="Pane"]:has(.gp-body--settings) .k2-disc').last();
          await page.locator(".gp-body--settings").evaluate((body) => {
            const column = body.closest(".k2-scroll")!;
            column.scrollTop = column.scrollHeight;
          });
          await settled(page);
          expect((await places()).drawing).toEqual(top.drawing);
          const line = (await list.boundingBox())!;
          await shoot(page, `${view.name}-${field === "Name" ? "project-settings" : "prefs"}-unsaved-end`);
          expect(line.y).toBeGreaterThanOrEqual(end.last);
          // no second room of the page's own between its last part and the list
          expect(line.y - end.last).toBeLessThanOrEqual(12);
          expect(line.y + line.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
          await scroll(-200);
          expect((await places()).drawing).toEqual(top.drawing);
          expect((await list.boundingBox())!.y).toBeGreaterThanOrEqual(top.drawing[1]!);
          await shoot(page, `${view.name}-${field === "Name" ? "project-settings" : "prefs"}-unsaved-back`);
          // (twice: a list that draws only the rows in view corrects its height on the way)
          await scroll(100_000);
          await scroll(100_000);
          const before = await places();
          await bar.getByRole("button", { name: "Verwerfen" }).click();
          await bar.waitFor({ state: "detached" });
          await settled(page);
          expect(await places()).toEqual(before);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: older memories load at the list's end, only the rows in view are drawn, and a failed page keeps them and offers a retry`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { open: false });
      try {
        const offsets: number[] = [];
        let fail = true;
        await page.route("**/api/ai/memories?*", (route) => {
          const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
          offsets.push(offset);
          if (offset === 50 && fail) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          return route.fulfill({
            json: Array.from({ length: offset === 0 ? 50 : 5 }, (_, index) => ({
              id: `mem-${offset + index + 1}`,
              shortId: `mem${offset + index + 1}`,
              userId: "user-mira",
              kind: "fact",
              content: `Merksatz ${offset + index + 1}`,
              priority: "normal",
              source: "user",
              sourceConversationId: null,
              sourceMessageId: null,
              resourceRef: null,
              createdAt: FIXTURE_NOW,
              updatedAt: FIXTURE_NOW,
            })),
          });
        });
        await page.goto(new URL("/app/assistant?prefs=personalization", page.url()).href);
        const list = page.locator(".gs-memories");
        await list.getByText("Merksatz 1", { exact: true }).waitFor();
        await settled(page);
        const shape = await list.evaluate((element) => {
          const items = [...element.querySelectorAll<HTMLElement>(".k2-virtual-item")];
          return {
            // More pages follow, so no number stands as the total.
            total: items[0]!.getAttribute("aria-setsize"),
            drawn: items.length,
            slots: [...new Set(items.map((item) => Math.round(item.getBoundingClientRect().height)))].length,
            filled: items.every((item) => {
              const row = item.querySelector(".gs-r")!.getBoundingClientRect();
              return Math.abs(row.height - item.getBoundingClientRect().height) <= 1;
            }),
          };
        });
        // Adding a memory stands above the list, whose end is pages away.
        const add = (await page.getByRole("button", { name: "Erinnerung hinzufügen" }).boundingBox())!;
        expect(add.y + add.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
        await shoot(page, `${view.name}-prefs-memories`);
        expect(shape.total).toBe("-1");
        expect(shape.drawn).toBeLessThan(50);
        expect(shape.slots).toBe(1);
        expect(shape.filled).toBe(true);
        // The next page is read before the end; it fails, the list keeps its rows and says so at its end.
        const failed = list.locator('.k2-virtual-end [data-k2-part="Failed"]');
        const readTo = async (seen: () => Promise<number>) => {
          for (let step = 0; step < 40 && (await seen()) === 0; step++) {
            await list.evaluate((element) => {
              const items = element.querySelectorAll("[data-virtual-index]");
              (element.querySelector(".k2-virtual-end") ?? items[items.length - 1])?.scrollIntoView({ block: "end" });
            });
            await settled(page);
          }
        };
        await readTo(() => failed.count());
        await failed.waitFor();
        expect(await visibleCount(list.getByText("Merksatz 50", { exact: true }))).toBe(1);
        expect(await page.locator('[data-k2-part="Pane"] [data-k2-part="Notice"]').count()).toBe(0);
        fail = false;
        await failed.getByRole("button").click();
        await readTo(() => list.getByText("Merksatz 55", { exact: true }).count());
        expect(await visibleCount(list.getByText("Merksatz 55", { exact: true }))).toBe(1);
        expect(offsets).toEqual([0, 50, 50]);
        // No button grows the list.
        expect(await page.getByRole("button", { name: "Mehr anzeigen" }).count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: in dark, Gustav's settings keep the platform's colours for their switches and marks`, async () => {
      for (const [name, address, heading] of [
        ["prefs", "/app/assistant?prefs=personalization", "Gustav-Einstellungen"],
        ["project-settings", "/app/assistant?project=Prj03&settings=1", "Buchhaltung 2026"],
      ] as const) {
        const { context, page, errors, unanswered } = await open(view, address, { open: false, theme: "dark" });
        try {
          await page.getByRole("heading", { level: 1, name: heading }).waitFor();
          await settled(page);
          await shoot(page, `${view.name}-${name}-dark`);
          const seen = await page.evaluate(() => {
            const roots = [...document.querySelectorAll<HTMLElement>(".gs")];
            // the platform's blue where the settings stand, read outside any settings root
            const probe = document.createElement("i");
            probe.style.background = "var(--k2-blue)";
            roots[0]?.parentElement?.append(probe);
            const platform = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return {
              // no settings root re-points the platform's blue (the colour of every other mark and focus ring)
              blue: roots.every(
                (root) =>
                  getComputedStyle(root).getPropertyValue("--k2-blue") ===
                  getComputedStyle(root.parentElement!).getPropertyValue("--k2-blue"),
              ),
              platform,
              fills: [...document.querySelectorAll<HTMLElement>(".gs .k2-switch[data-checked]")].map(
                (mark) => getComputedStyle(mark).backgroundColor,
              ),
            };
          });
          expect(seen.blue).toBe(true);
          // the memories' switch is on, and filled as every v2 switch is
          if (name === "prefs") expect(seen.fills.length).toBeGreaterThan(0);
          expect(seen.fills.every((fill) => fill === seen.platform)).toBe(true);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 60_000);
  test("changing project views respects dirty settings and New chat focuses the mounted field", async () => {
    const { page, context } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const field = page.getByRole("textbox", { name: "Name", exact: true });
      await field.fill("Entwurf");
      for (const name of [/^Chats/, /^Kontext/, /^Neuer Chat/]) {
        await page.locator(".gp-tabs").getByRole("button", { name }).click();
        await page
          .getByRole("dialog", { name: "Ungespeicherte Änderungen" })
          .getByRole("button", { name: "Abbrechen", exact: true })
          .click();
        expect(await field.inputValue()).toBe("Entwurf");
        await page.waitForFunction(() => document.activeElement?.tagName === "INPUT");
        expect(page.url()).toContain("settings=1");
      }
      await page.locator(".gp-tabs").getByRole("button", { name: "Neuer Chat" }).click();
      await page.getByRole("dialog", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Verwerfen", exact: true }).click();
      await page.waitForFunction(() => Boolean(document.activeElement?.closest(".gp-composer")));
      expect(new URL(page.url()).search).toBe("?project=Prj03");
    } finally {
      await context.close();
    }
  }, 60000);
  test("phone Back commits the opened project address", async () => {
    const { page, context } = await open(phone, "/app/assistant?conversation=" + FIXTURE_OPEN_ID, { results: true });
    try {
      await page.locator('[data-k2-part="Back"]').getByRole("link", { name: "Buchhaltung 2026" }).click();
      await page.locator(".gp-chats").waitFor();
      expect(new URL(page.url()).search).toBe("?project=Prj03");
      await page.reload();
      await page.locator(".gp-chats").waitFor();
    } finally {
      await context.close();
    }
  }, 60000);

  test("a Project's settings open as a page from its head, save, and return to the Project", async () => {
    const { context, page, errors, unanswered, posted } = await open(wide, "/app/assistant?project=Prj03", { open: false });
    try {
      await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      const name = pane.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      expect(new URL(page.url()).search).toBe("?project=Prj03&settings=1");
      expect(await name.inputValue()).toBe("Buchhaltung 2026");
      await settled(page);
      await shoot(page, "1440-project-settings");
      // The default model is v2's Select, as wide as the name above it: one field width on the page.
      const width = (locator: Locator) => locator.evaluate((element) => Math.round(element.getBoundingClientRect().width));
      expect(await width(pane.locator('[data-k2-part="Select"]'))).toBe(await width(pane.locator('[data-k2-part="Input"]').first()));
      expect(await layoutProblems(page)).toEqual([]);
      await name.fill("Buchhaltung 2027");
      await pane.getByRole("button", { name: "Speichern" }).click();
      await until(() => posted.some((entry) => entry.path === "/api/ai/projects/Prj03"));
      expect(posted.find((entry) => entry.path === "/api/ai/projects/Prj03")?.body).toMatchObject({ name: "Buchhaltung 2027" });
      await until(() => !page.url().includes("settings=1"));
      expect(new URL(page.url()).search).toBe("?project=Prj03");
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("from one Project's settings page another Project opens as itself, and its settings read its own access", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const settings = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      await settings.getByRole("textbox", { name: "Name" }).waitFor();
      // The server's seed served this page: no read of its access.
      expect(calls.filter((call) => call.startsWith("GET /api/ai/projects/Prj03/access"))).toEqual([]);
      await page.locator('[data-k2-part="Nav"]').getByRole("link", { name: "Werkstatt Angebote" }).click();
      await until(() => new URL(page.url()).search === "?project=Prj01");
      await page.getByRole("button", { name: "Einstellungen", exact: true }).waitFor();
      expect(await settings.count()).toBe(0);
      await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
      expect(await settings.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt Angebote");
      await until(() => calls.some((call) => call.startsWith("GET /api/ai/projects/Prj01/access")));
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Back from another Project to a Project's settings shows only that Project's settings, and reads no other access", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const settings = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      const name = settings.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      await page.locator('[data-k2-part="Nav"]').getByRole("link", { name: "Werkstatt Angebote" }).click();
      await until(() => new URL(page.url()).search === "?project=Prj01");
      await page.getByRole("button", { name: "Einstellungen", exact: true }).waitFor();
      // Every name the settings page shows on its way back, picture by picture.
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { assistantV2SettingsNames: string[] }).assistantV2SettingsNames = seen;
        const look = () => {
          const field = document.querySelector<HTMLInputElement>('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"] input');
          if (field) seen.push(field.value);
          requestAnimationFrame(look);
        };
        look();
      });
      await page.goBack();
      await until(() => new URL(page.url()).search === "?project=Prj03&settings=1");
      await name.waitFor();
      expect(await name.inputValue()).toBe("Buchhaltung 2026");
      await settled(page);
      const seen = await page.evaluate(() => (window as unknown as { assistantV2SettingsNames: string[] }).assistantV2SettingsNames);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((value) => value !== "Buchhaltung 2026")).toEqual([]);
      expect(calls.filter((call) => call.startsWith("GET /api/ai/projects/Prj01/access"))).toEqual([]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("chats at places that could not be listed keep their folder with a failure line, and Try again lists them", async () => {
    const { context, page, errors, unanswered, calls, recoverPlaces } = await open(wide, "/app/assistant", { placesFailed: true });
    try {
      const sidebar = page.locator('[data-k2-workspace] [data-k2-part="Nav"]');
      await sidebar.getByRole("button", { name: /An Orten/ }).click();
      const failed = sidebar.getByRole("button", { name: "Chats an Orten konnten nicht geladen werden." });
      await failed.waitFor();
      recoverPlaces();
      const reads = calls.filter((call) => call.startsWith("GET /api/assistant/workspace/sidebar")).length;
      await failed.click();
      await until(() => calls.filter((call) => call.startsWith("GET /api/assistant/workspace/sidebar")).length > reads);
      await sidebar.getByText(FIXTURE_PLACE_CHATS[0]!.title).waitFor();
      expect(await failed.count()).toBe(0);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a person with only archived chats keeps All chats in the sidebar; a person without any chat does not get it", async () => {
    for (const archived of [true, false]) {
      const { context, page, errors } = await open(wide, "/app/assistant", { state: "empty", archived });
      try {
        const entry = page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true });
        expect(await entry.count()).toBe(archived ? 1 : 0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});
