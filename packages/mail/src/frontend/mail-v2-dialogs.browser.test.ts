import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { summaryState } from "./_components/mail-summary-fixtures";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// The dialogs of Mail's v2 reader are v2 dialogs (`Dialog`, `confirm` of `@k2b/ui/v2`), not v1's forms: the summary,
// linking an existing task or event of Spaces (with the v2 `Lookup`), and "cannot send yet". They send what v1's did.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

/** Pins only the page's Date to the server's frozen instant, so SSR and hydration name the same day (timers run). */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

let server: Awaited<ReturnType<typeof startMailV2Server>>;
let browser: Browser;
beforeAll(async () => {
  server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW) });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

type Sent = { method: string; path: string; body: Record<string, unknown> };

/** Opens the demo conversation; the summary, the search of Spaces and linking answer as Mail's server does. */
const open = async (query = "", before?: (page: Page) => Promise<void>) => {
  const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  const sent: Sent[] = [];
  await before?.(page);
  await page.route(/\/conversations\/Demo01\/(summary|spaces\/items|spaces\/link)(\?.*)?$/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = (request.method() === "GET" ? {} : (request.postDataJSON() ?? {})) as Record<string, unknown>;
    sent.push({ method: request.method(), path: url.pathname, body });
    if (url.pathname.endsWith("/summary"))
      return route.fulfill({
        json: summaryState({ summary: body.summary === null ? null : String(body.summary), summaryRevision: 2, source: "person" }),
      });
    if (url.pathname.endsWith("/spaces/items"))
      return route.fulfill({
        json: [
          {
            ref: { app: "spaces", type: "task", id: "DemoTask2" },
            title: "Lieferung Eichenplatten annehmen",
            icon: "ti ti-checkbox",
            metadata: [{ label: "Space", value: "Werkstatt" }],
          },
        ],
      });
    return route.fulfill({ json: { ok: true } });
  });
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01${query}`);
  await waitForMailV2(page);
  await settled(page);
  return { page, errors, sent };
};

/** The open v2 dialog (never v1's, which has no `data-k2-part`). */
const dialog = (page: Page) => page.locator('[data-k2-part="Dialog"]');
const reader = (page: Page) => page.locator('[data-k2-part="Pane"][data-detail]');
const summaryEdit = (page: Page) =>
  reader(page).locator('[role="note"][aria-label="Zusammenfassung"]').getByRole("button", { name: "Bearbeiten" });
const editSummary = (page: Page) => summaryEdit(page).click();
/** Waits until the fixture got `count` calls of `method`. */
const calls = async (sent: Sent[], method: string, count: number) => {
  for (let tries = 0; sent.filter((call) => call.method === method).length < count && tries < 100; tries += 1) await Bun.sleep(50);
  const made = sent.filter((call) => call.method === method);
  expect(made.length).toBe(count);
  return made;
};

describe("Mail v2: the reader's dialogs are v2 dialogs", () => {
  test("island requests survive a browser network interruption", async () => {
    const page = await mailV2Page(browser, server);
    const errors = pageErrors(page);
    try {
      let interrupted = false;
      await page.route("**/_ssr/*.js", async (route) => {
        if (!interrupted) {
          interrupted = true;
          // Interrupt only once imports start: the document, styles and fonts have already loaded.
          await page.context().setOffline(true);
        }
        await route.fallback();
      });
      await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01`);
      await waitForMailV2(page);
      expect(interrupted).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const part of ["entry", "dependency"] as const)
    test(`a failed island ${part} reports the bootstrap error and failed request`, async () => {
      let blocked: string | undefined;
      const opening = open("", async (page) => {
        // The guard must name the rejected bootstrap, rather than a readiness timeout.
        await page.route("**/_ssr/*.js", async (route) => {
          const dependency = new URL(route.request().url()).pathname.includes("/chunk-");
          if (!blocked && dependency === (part === "dependency")) {
            blocked = route.request().url();
            return part === "entry" ? route.abort("failed") : route.fulfill({ status: 404 });
          }
          return route.fallback();
        });
      });
      let failure: unknown;
      try {
        const { page } = await opening;
        await page.close();
      } catch (error) {
        failure = error;
      }
      if (!(failure instanceof Error)) throw new Error("island_bootstrap_did_not_fail");
      if (!blocked) throw new Error("island_request_not_intercepted");
      expect(failure.message).toContain("Mail v2 islands:");
      expect(failure.message).toContain(
        part === "entry" ? "scripts and documents that failed to load:" : "scripts and documents answered with 400 and above:",
      );
      expect(failure.message).toContain(blocked);
    }, 60_000);

  test("an earlier summary seeds a new revision without changing the historical entry", async () => {
    const { page, sent } = await open("&earlierSummary=1");
    try {
      const earlier = reader(page).getByRole("button", { name: "Als neue Zusammenfassung bearbeiten" });
      await earlier.click({ timeout: 5000 });
      const field = dialog(page).locator("textarea");
      expect(await field.inputValue()).toContain("Brandt war bei der letzten Lieferung");
      await field.fill("");
      const save = dialog(page).getByRole("button", { name: "Zusammenfassung speichern" });
      expect(await save.isDisabled()).toBe(true);
      await field.fill("Neue Fassung");
      await save.click();
      expect((await calls(sent, "PUT", 1))[0]?.body).toEqual({ expectedSummaryRevision: 1, summary: "Neue Fassung" });
      expect(sent.some((call) => call.method === "PATCH")).toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the summary is written in a v2 dialog: Abbrechen sends nothing, saving sends the text", async () => {
    const { page, errors, sent } = await open();
    try {
      await editSummary(page);
      await dialog(page).getByRole("heading", { name: "Zusammenfassung bearbeiten" }).waitFor();
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      expect(await text.inputValue()).toContain("Eichenplatten");
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      expect(sent).toEqual([]);
      await editSummary(page);
      await text.fill("Brandt liefert in KW 49, Kanten geölt.");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page).waitFor({ state: "detached" });
      const [put] = await calls(sent, "PUT", 1);
      expect(put?.body).toMatchObject({ summary: "Brandt liefert in KW 49, Kanten geölt.", expectedSummaryRevision: 1 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: a summary the server refuses (too long, changed meanwhile) stays in the dialog, with the reason at
  // the field; saving again sends what is in the field now.
  test("a summary the server refuses stays editable in the open dialog, with the server's reason at the field", async () => {
    const { page, errors } = await open();
    try {
      const puts: { summary: string }[] = [];
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
        const body = route.request().postDataJSON() as { summary: string };
        puts.push(body);
        if (puts.length === 1) return route.fulfill({ status: 400, json: { message: "Die Zusammenfassung ist zu lang." } });
        return route.fulfill({ json: summaryState({ summary: body.summary, summaryRevision: 2, source: "person" }) });
      });
      await editSummary(page);
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      await text.fill("Viel zu lang");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page).getByText("Die Zusammenfassung ist zu lang.").waitFor();
      expect(await text.inputValue()).toBe("Viel zu lang");
      // no Retry beside the dialog: the dialog is the way to try again
      expect(await page.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      await text.fill("Kurz");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page).waitFor({ state: "detached" });
      expect(puts.map((put) => put.summary)).toEqual(["Viel zu lang", "Kurz"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /** Holds the first summary save until the test lets it answer, as a slow server would. */
  const holdFirstSave = async (page: Page, answer: (summary: string) => { status: number; json: unknown }) => {
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    const puts: string[] = [];
    await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
      const { summary } = route.request().postDataJSON() as { summary: string };
      puts.push(summary);
      if (puts.length === 1) await released;
      const { status, json } = answer(summary);
      await route.fulfill({ status, json });
    });
    return { release, puts };
  };

  // Review of #4213: what is saved is what the field shows; while a save runs, the field cannot change.
  test("while the summary saves, its field is locked, so what is stored is what was shown", async () => {
    const { page, errors } = await open();
    try {
      const { release, puts } = await holdFirstSave(page, (summary) => ({
        status: 200,
        json: summaryState({ summary, summaryRevision: 2, source: "person" }),
      }));
      await editSummary(page);
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      await text.fill("A");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await page.waitForFunction(
        () => document.querySelector('[data-k2-part="Dialog"] [data-busy], [data-k2-part="Dialog"] [aria-busy="true"]') !== null,
      );
      expect(await text.isEditable()).toBe(false);
      release();
      await dialog(page).waitFor({ state: "detached" });
      expect(puts).toEqual(["A"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: a save that runs keeps the dialog: Abbrechen, Escape and a press outside wait for its answer, so a
  // refusal still stands at the field with the text.
  test("while the summary saves, the dialog stays; a late refusal still shows at the field with the text", async () => {
    const { page, errors } = await open();
    try {
      const { release } = await holdFirstSave(page, () => ({ status: 400, json: { message: "Die Zusammenfassung ist zu lang." } }));
      await editSummary(page);
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      await text.fill("Viel zu lang");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click({ force: true });
      await page.keyboard.press("Escape");
      await page.mouse.click(8, 8);
      await settled(page);
      await dialog(page).waitFor({ state: "visible" });
      release();
      await dialog(page).getByText("Die Zusammenfassung ist zu lang.").waitFor();
      expect(await text.inputValue()).toBe("Viel zu lang");
      expect(await text.isEditable()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: the dialog closes as soon as the server stored the text, even while the view still catches up.
  test("the summary dialog closes once the text is stored, though the view's update still runs", async () => {
    const { page, errors } = await open();
    try {
      let stored = false;
      let release = () => {};
      const held = new Promise<void>((done) => {
        release = done;
      });
      await page.route(/\/workspace-(route|list|detail)/, async (route) => {
        if (stored) await held;
        await route.fallback();
      });
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
        const { summary } = route.request().postDataJSON() as { summary: string };
        stored = true;
        await route.fulfill({ json: summaryState({ summary, summaryRevision: 2, source: "person" }) });
      });
      await editSummary(page);
      await dialog(page).getByRole("textbox", { name: "Zusammenfassung" }).fill("Kurz");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page).waitFor({ state: "detached", timeout: 5_000 });
      release();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: a save the network loses keeps the dialog, the text and the focus in the field; the × waits too.
  test("a save the network loses keeps the dialog, the text and the focus in the field; × waits for the answer", async () => {
    const { page, errors } = await open();
    try {
      let release = () => {};
      const held = new Promise<void>((done) => {
        release = done;
      });
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
        await held;
        await route.abort("internetdisconnected");
      });
      await editSummary(page);
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      await text.fill("Offline geschrieben");
      await dialog(page).getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await dialog(page)
        .getByRole("button", { name: /Schließen|Close/ })
        .click({ force: true });
      await settled(page);
      await dialog(page).waitFor({ state: "visible" });
      release();
      await dialog(page).locator('[role="alert"]').waitFor();
      expect(await text.inputValue()).toBe("Offline geschrieben");
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Vorhandenes verknüpfen picks a task in the v2 lookup and links it", async () => {
    const { page, errors, sent } = await open();
    try {
      await reader(page).locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Verknüpfen", exact: true }).click();
      await page.getByRole("menuitem", { name: "Vorhandenes verknüpfen …" }).click();
      await dialog(page).getByRole("heading", { name: "Space-Element verknüpfen" }).waitFor();
      const link = dialog(page).getByRole("button", { name: "Space-Element verknüpfen" });
      // nothing chosen yet: nothing to link
      expect(await link.isDisabled()).toBe(true);
      await dialog(page)
        .getByRole("option", { name: /Lieferung Eichenplatten annehmen/ })
        .click();
      await link.click();
      await dialog(page).waitFor({ state: "detached" });
      const [post] = await calls(sent, "POST", 1);
      expect(post).toMatchObject({ path: "/api/mail/mailboxes/Box001/conversations/Demo01/spaces/link", body: { itemId: "DemoTask2" } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The approved state (mail-pilot-neu v7, 11): the reply's place says why, for an administrator with the way to fix it.
  test("a mailbox without a sender says so in the reply's place; a deed that needs one asks or tells who can help", async () => {
    const { page, errors } = await open("&sender=none&admin=1");
    try {
      const notice = reader(page).locator('[data-k2-part="Notice"][data-tone="warn"]').filter({ hasText: "Kein bestätigter Absender" });
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Es hat keine Absenderidentität.");
      // no composer offers a Send that cannot work
      expect(await reader(page).locator(".k2-composer-start").count()).toBe(0);
      await notice.getByRole("button", { name: "Absendereinstellungen öffnen" }).waitFor();
      // an internal note needs no sender
      await notice.getByRole("button", { name: "Interne Notiz" }).click();
      const box = reader(page).locator('[data-mail-reply-box="note"]');
      await box.waitFor();
      await page.route("**/conversations/Demo01/comments", (route) =>
        route.fulfill({
          json: {
            id: "Note01",
            conversationId: "Demo01",
            author: { displayName: "Eva" },
            createdAt: MAIL_V2_NOW,
            body: "Bitte zurückrufen",
            deletedAt: null,
            revision: 1,
            canEdit: true,
            canDelete: true,
          },
        }),
      );
      await box.locator("textarea").fill("Bitte zurückrufen");
      await box.getByRole("button", { name: "Notiz speichern", exact: true }).click();
      const saved = reader(page).locator(".note").filter({ hasText: "Bitte zurückrufen" });
      await saved.waitFor();
      await notice.waitFor();
      for (const band of [notice, saved, reader(page).locator(".brief")]) {
        expect(
          await band.evaluate((el) => {
            const thread = el.closest(".thread")!.getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            return [rect.left - thread.left, rect.right - thread.right, getComputedStyle(el).borderTopLeftRadius];
          }),
        ).toEqual([0, 0, "0px"]);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }

    const member = await open("&sender=none");
    try {
      const notice = reader(member.page)
        .locator('[data-k2-part="Notice"][data-tone="warn"]')
        .filter({ hasText: "Kein bestätigter Absender" });
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Eine Person mit Verwaltungszugriff");
      expect(await notice.getByRole("button", { name: "Absendereinstellungen öffnen" }).count()).toBe(0);
      expect(member.errors).toEqual([]);
    } finally {
      await member.page.close();
    }
  }, 60_000);

  test("a link the server refuses stays in the dialog with the choice, and linking again closes it", async () => {
    const { page, errors } = await open();
    try {
      let refused = false;
      await page.route("**/conversations/Demo01/spaces/link", (route) => {
        if (refused) return route.fallback();
        refused = true;
        return route.fulfill({ status: 409, json: { message: "Die Aufgabe ist archiviert." } });
      });
      await reader(page).locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Verknüpfen", exact: true }).click();
      await page.getByRole("menuitem", { name: "Vorhandenes verknüpfen …" }).click();
      const option = dialog(page).getByRole("option", { name: /Lieferung Eichenplatten annehmen/ });
      await option.click();
      const link = dialog(page).getByRole("button", { name: "Space-Element verknüpfen" });
      await link.click();
      await dialog(page).getByText("Die Aufgabe ist archiviert.").waitFor();
      expect(await link.isDisabled()).toBe(false);
      await link.click();
      await dialog(page).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("deleting the current summary requires confirmation and the revision that was shown", async () => {
    const { page, errors, sent } = await open();
    try {
      const current = reader(page).locator('[role="note"][aria-label="Zusammenfassung"]');
      const remove = current.getByRole("button", { name: "Löschen", exact: true });
      await remove.click();
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      expect(sent).toEqual([]);
      await remove.click();
      await dialog(page).getByRole("button", { name: "Zusammenfassung löschen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      const [put] = await calls(sent, "PUT", 1);
      expect(put?.body).toEqual({ summary: null, expectedSummaryRevision: 1 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a conflicting summary deletion keeps the visible text and the reason until cancelled", async () => {
    const { page, errors } = await open();
    try {
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", (route) =>
        route.fulfill({ status: 409, json: { message: "Die Zusammenfassung wurde inzwischen geändert." } }),
      );
      const current = reader(page).locator('[role="note"][aria-label="Zusammenfassung"]');
      await current.getByRole("button", { name: "Löschen", exact: true }).click();
      await dialog(page).getByRole("button", { name: "Zusammenfassung löschen" }).click();
      await dialog(page).getByText("Die Zusammenfassung wurde inzwischen geändert.").waitFor();
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      expect(await current.innerText()).toContain("Eichenplatten");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("closing the summary dialog gives the focus back to its edit button", async () => {
    const { page, errors } = await open();
    try {
      const focusedEdit = () => summaryEdit(page).evaluate((edit) => edit === document.activeElement);
      const chooseEdit = () => page.keyboard.press("Enter");
      await summaryEdit(page).focus();
      await chooseEdit();
      await dialog(page).waitFor();
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      await settled(page);
      expect(await focusedEdit()).toBe(true);
      await chooseEdit();
      await dialog(page).waitFor();
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await settled(page);
      expect(await focusedEdit()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: the dialog saves against the revision it opened with. A colleague's save that a live refresh brings
  // in meanwhile is a conflict the person sees, never something the retry overwrites. Last in the file: the live mail it
  // sends stays in the shared server's list.
  test("a retry after a colleague's save meanwhile sends the revision the dialog opened with, and the conflict shows", async () => {
    const { page, errors } = await open();
    try {
      const puts: { summary: string; expectedSummaryRevision: number }[] = [];
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
        const body = route.request().postDataJSON() as { summary: string; expectedSummaryRevision: number };
        puts.push(body);
        if (puts.length === 1) return route.fulfill({ status: 503, json: { message: "Der Dienst antwortet gerade nicht." } });
        // as Mail's server: only the stored revision (now the colleague's 2) may be written over
        if (body.expectedSummaryRevision !== 2)
          return route.fulfill({ status: 409, json: { message: "Die Zusammenfassung wurde inzwischen geändert." } });
        return route.fulfill({ json: summaryState({ summary: body.summary, summaryRevision: 3, source: "person" }) });
      });
      await editSummary(page);
      const text = dialog(page).getByRole("textbox", { name: "Zusammenfassung" });
      await text.fill("Mein Stand von vorhin");
      const save = dialog(page).getByRole("button", { name: "Zusammenfassung speichern" });
      await save.click();
      await dialog(page).getByText("Der Dienst antwortet gerade nicht.").waitFor();
      // a colleague saves revision 2; the live refresh brings it into the open conversation behind the dialog
      await page.route(/\/workspace-route(\?.*)?$/, async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as { conversationSummary: Record<string, unknown> | null };
        if (json.conversationSummary)
          json.conversationSummary = { ...json.conversationSummary, summary: "Lieferung auf KW 51 verschoben.", summaryRevision: 2 };
        await route.fulfill({ response, json });
      });
      server.arrive();
      await reader(page).getByText("Lieferung auf KW 51 verschoben.").waitFor();
      await save.click();
      await dialog(page).getByText("Die Zusammenfassung wurde inzwischen geändert.").waitFor();
      expect(puts.map((put) => put.expectedSummaryRevision)).toEqual([1, 1]);
      expect(await text.inputValue()).toBe("Mein Stand von vorhin");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4213: the dialog's code loads on its way; chosen on the summary while it is still cold, the dialog
  // opens once its code has come, and choosing it again meanwhile opens nothing twice. The browser's idle time is held,
  // so the code loads only on the choice.
  test("chosen while the summary dialog's code loads, Bearbeiten opens one dialog once the code has come", async () => {
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    const { page, errors } = await open("", async (page) => {
      await page.addInitScript(() => {
        window.requestIdleCallback = () => 0;
      });
    });
    try {
      // the page stands with its own code; what loads now is the dialog's code, held until the test lets it come
      await page.route("**/_ssr/chunk-*", async (route) => {
        await released;
        await route.fallback();
      });
      await editSummary(page);
      // chosen again while the code still waits
      await editSummary(page);
      release();
      await dialog(page).waitFor();
      await settled(page);
      expect(await dialog(page).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  // Review of #4213: chosen from the menu while its code is still cold, "Vorhandenes verknüpfen …" opens its dialog at
  // once with its title and placeholders; Abbrechen closes it, and once the code has come the search takes its place.
  test("Vorhandenes verknüpfen opens its dialog at once on a cold load, can be cancelled, and then searches", async () => {
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    const { page, errors } = await open("", async (page) => {
      await page.addInitScript(() => {
        window.requestIdleCallback = () => 0;
      });
    });
    try {
      // the page stands with its own code; what loads now is the dialog's code, held until the test lets it come
      await page.route("**/_ssr/chunk-*", async (route) => {
        await released;
        await route.fallback();
      });
      const chooseLink = async () => {
        await reader(page).locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Verknüpfen", exact: true }).click();
        await page.getByRole("menuitem", { name: "Vorhandenes verknüpfen …" }).click();
      };
      await chooseLink();
      await dialog(page).getByRole("heading", { name: "Space-Element verknüpfen" }).waitFor();
      expect(await dialog(page).locator('[data-k2-part="Lookup"]').count()).toBe(0);
      await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
      await dialog(page).waitFor({ state: "detached" });
      await chooseLink();
      await dialog(page).getByRole("heading", { name: "Space-Element verknüpfen" }).waitFor();
      release();
      await dialog(page).locator('[data-k2-part="Lookup"]').waitFor();
      await settled(page);
      expect(await dialog(page).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
});
