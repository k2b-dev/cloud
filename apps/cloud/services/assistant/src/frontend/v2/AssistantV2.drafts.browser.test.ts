import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { hoverInPlace, settled } from "../../../../../../../packages/ui/test/browser";
import { withoutText } from "../recording.browser-fixture";
import {
  FIXTURE_QUEUE,
  layoutProblems,
  open,
  panelViews,
  phone,
  type StoredDraft,
  shoot,
  until,
  wide,
} from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

/** One person has the same chat open twice: in two tabs, in two side panels, or on the computer and the phone's browser. */
const CHAT = "/app/assistant";
const PANEL = "/app/assistant/panel";
const pages = [
  { view: wide, address: CHAT },
  { view: phone, address: CHAT },
  { view: panelViews[0]!, address: PANEL },
];

const words = (text: string) => [{ type: "text", text }];
const textOf = (draft: StoredDraft) => draft.content.map((part) => (part as { text?: string }).text ?? "").join("");
const field = (page: Page) => page.locator(".assistant-chat-composer__column textarea").first();
const conflict = (page: Page) => page.getByText("Der gespeicherte Entwurf wurde geändert.");
/** The live message that a save on another device sends to this page. */
const hear = (page: Page, draft: StoredDraft) =>
  page.evaluate((event) => window.assistantV2DraftChanged(event), {
    type: "ai.draft_changed" as const,
    conversationId: FIXTURE_OPEN_ID,
    revision: draft.revision,
  });
const waitForField = (page: Page, text: string) =>
  page.waitForFunction(
    (expected) => document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value === expected,
    text,
  );

/** Two pages of the person; the second one writes while the first one stores another text. */
const twoTexts = async (at: (typeof pages)[number]) => {
  const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 4 };
  const first = await open(wide, CHAT, { draft });
  const second = await open(at.view, at.address, { draft });
  // The second page does not reach the server, so its text is not stored yet.
  await second.context.setOffline(true);
  await second.page.route("**/draft", (route) => route.abort());
  await field(second.page).fill("Bitte prüfe das Angebot bis Freitag.");
  await field(first.page).fill("Bitte prüfe die Rechnung.");
  await until(() => draft.revision === 5);
  await second.page.unroute("**/draft");
  await second.context.setOffline(false);
  await hear(second.page, draft);
  await conflict(second.page).waitFor();
  return { draft, first, second, close: () => Promise.all([first.context.close(), second.context.close()]) };
};

describe("The person's text in a chat on two pages", () => {
  test("a text saved on one page appears on the other without a reload", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const first = await open(wide, CHAT, { draft });
    const second = await open(panelViews[0]!, PANEL, { draft });
    try {
      await field(first.page).fill("Wann kommt die Lieferung?");
      await until(() => draft.revision === 1);
      await hear(second.page, draft);
      await waitForField(second.page, "Wann kommt die Lieferung?");
      expect(await conflict(second.page).count()).toBe(0);
      // Its own message changes nothing on the page that wrote the text.
      await hear(first.page, draft);
      expect(await field(first.page).inputValue()).toBe("Wann kommt die Lieferung?");
      expect([...first.errors, ...second.errors]).toEqual([]);
    } finally {
      await Promise.all([first.context.close(), second.context.close()]);
    }
  }, 60_000);

  for (const at of pages) {
    test(`${at.view.name}: a field in which somebody writes keeps its text, and both texts are shown`, async () => {
      const { draft, second, close } = await twoTexts(at);
      try {
        expect(await field(second.page).inputValue()).toBe("Bitte prüfe das Angebot bis Freitag.");
        await second.page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        await settled(second.page);
        // The card says it all: the failed save from before is no news any more.
        expect(await second.page.getByText("Der Entwurf konnte nicht gespeichert werden", { exact: false }).count()).toBe(0);
        await shoot(second.page, `${at.view.name}-two-texts`);
        expect(await layoutProblems(second.page)).toEqual([]);
        // Writing goes on, and nothing is stored before the person decides.
        await field(second.page).fill("Bitte prüfe das Angebot bis Montag.");
        expect(textOf(draft)).toBe("Bitte prüfe die Rechnung.");
        await second.page.getByRole("button", { name: "Meinen Text behalten" }).click();
        await until(() => textOf(draft) === "Bitte prüfe das Angebot bis Montag.");
        await conflict(second.page).waitFor({ state: "detached" });
        expect(await field(second.page).inputValue()).toBe("Bitte prüfe das Angebot bis Montag.");
      } finally {
        await close();
      }
    }, 60_000);

    test(`${at.view.name}: the person takes the stored text instead`, async () => {
      const { draft, second, close } = await twoTexts(at);
      try {
        await second.page.getByRole("button", { name: "Gespeicherten Entwurf übernehmen" }).click();
        await waitForField(second.page, "Bitte prüfe die Rechnung.");
        await conflict(second.page).waitFor({ state: "detached" });
        expect(draft).toMatchObject({ content: words("Bitte prüfe die Rechnung."), revision: 5 });
      } finally {
        await close();
      }
    }, 60_000);
  }

  test("the same text on both pages is no conflict", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const first = await open(wide, CHAT, { draft });
    const second = await open(wide, CHAT, { draft });
    try {
      await field(first.page).fill("Danke!");
      await until(() => draft.revision === 1);
      await field(second.page).fill("Danke!");
      await hear(second.page, draft);
      // The next text starts from the stored version.
      await field(second.page).fill("Danke! Bis morgen.");
      await until(() => textOf(draft) === "Danke! Bis morgen.");
      expect(draft.revision).toBe(2);
      expect(await conflict(second.page).count()).toBe(0);
    } finally {
      await Promise.all([first.context.close(), second.context.close()]);
    }
  }, 60_000);

  test("the page says that the person may no longer write, and the text stays in the field", async () => {
    const draft: StoredDraft = { content: words("Der Anfang"), revision: 2 };
    const { context, page } = await open(wide, CHAT, { draft });
    try {
      expect(await field(page).inputValue()).toBe("Der Anfang");
      draft.refused = "Du kannst diesen Chat lesen, aber nicht mehr darin schreiben.";
      await field(page).fill("Der Anfang und noch mehr");
      await page.getByText(draft.refused).first().waitFor();
      expect(await field(page).inputValue()).toBe("Der Anfang und noch mehr");
      expect(draft).toMatchObject({ content: words("Der Anfang"), revision: 2 });
    } finally {
      await context.close();
    }
  }, 60_000);

  /** Holds the request that ends with `suffix` until `go()`, and lets the server take messages out of the draft. */
  const sending = async (page: Page, draft: StoredDraft, suffix: string) => {
    const sent: Array<{ content: unknown[]; queue: boolean }> = [];
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    let asked = false;
    await page.route("**/api/ai/conversations/*/draft/files/*", async (route) => {
      if (suffix === "/files/") {
        asked = true;
        await held;
      }
      const id = route.request().url().split("/").at(-1);
      await route.fulfill({ json: { file: { id, name: "Angebot.txt", mediaType: "text/plain", size: 4 } } });
    });
    await page.route("**/api/ai/conversations/*/turns", async (route) => {
      if (suffix === "/turns") {
        asked = true;
        await held;
      }
      const { draftRevision, queue = false } = route.request().postDataJSON();
      if (draftRevision !== draft.revision)
        return route.fulfill({ status: 409, json: { code: "draft_conflict", message: "Der Entwurf wurde geändert." } });
      sent.push({ content: draft.content, queue });
      Object.assign(draft, { content: [], revision: draft.revision + 1 });
      await route.fulfill({ json: { turn: { id: "turn9", status: "queued" }, message: null } });
    });
    return { sent, go: () => go(), asked: () => until(() => asked) };
  };
  const attach = async (page: Page) => {
    await page
      .locator("input[type=file]")
      .last()
      .setInputFiles([{ name: "Angebot.txt", mimeType: "text/plain", buffer: Buffer.from("Text") }]);
    await page.locator(".k2b-chat-composer__attachment").first().waitFor();
  };
  const quote = { type: "quote", messageId: "m2", from: "assistant", text: "Ich habe Rechnung und Angebot verglichen." };
  const quotes = (page: Page) => page.locator(".k2b-chat-composer__quote");

  // While others wait, a message joins the queue behind them.
  for (const queued of [false, true]) {
    const way = queued ? "a message for the queue" : "a message";
    test(`${way} that is refused comes back beside the text of another device, and both are shown`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const { context, page } = await open(wide, CHAT, { draft, queued });
      try {
        if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
        const { sent, go, asked } = await sending(page, draft, "/files/");
        await field(page).fill("Bitte prüfe das Angebot.");
        await attach(page);
        await field(page).press("Enter");
        await asked();
        Object.assign(draft, { content: words("Bitte prüfe die Rechnung."), revision: draft.revision + 1 });
        go();
        await conflict(page).waitFor();
        await page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        expect(await field(page).inputValue()).toBe("Bitte prüfe das Angebot.");
        expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(1);
        // Nothing is stored before the person decides.
        await page.waitForTimeout(2_500); // fixed wait: the field would save itself after 2 s
        expect(textOf(draft)).toBe("Bitte prüfe die Rechnung.");
        expect(sent).toEqual([]);
        await page.getByRole("button", { name: "Meinen Text behalten" }).click();
        await until(() => textOf(draft) === "Bitte prüfe das Angebot.");
      } finally {
        await context.close();
      }
    }, 60_000);

    for (const other of [true, false])
      test(`${way} that waits for a save ${other ? "does not go out over a text that another device stored meanwhile" : "goes out once the save is accepted"}`, async () => {
        const draft: StoredDraft = { content: [], revision: 0 };
        const { context, page } = await open(wide, CHAT, { draft, queued });
        try {
          if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
          const { sent } = await sending(page, draft, "");
          let release = () => {};
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          let saving = false;
          await page.route("**/draft", async (route) => {
            if (route.request().method() === "PUT" && !saving) {
              saving = true;
              await held;
            }
            await route.fallback();
          });
          await field(page).fill("Bitte prüfe das Angebot.");
          await until(() => saving);
          if (other) Object.assign(draft, { content: words("Bitte prüfe die Rechnung."), revision: draft.revision + 1 });
          await field(page).press("Enter");
          await waitForField(page, "");
          release();
          await page.waitForTimeout(2_500); // fixed wait: the field would save itself after 2 s
          expect({ stored: textOf(draft), sent, field: await field(page).inputValue(), cards: await conflict(page).count() }).toEqual(
            other
              ? { stored: "Bitte prüfe die Rechnung.", sent: [], field: "Bitte prüfe das Angebot.", cards: 1 }
              : { stored: "", sent: [{ content: words("Bitte prüfe das Angebot."), queue: queued }], field: "", cards: 0 },
          );
          if (other) await page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        } finally {
          await context.close();
        }
      }, 60_000);

    for (const file of [false, true])
      test(`${way}${file ? " with a file" : ""} takes its quotes out of the field, and a new quote stays`, async () => {
        const draft: StoredDraft = { content: [...words("Und die Anfahrt?"), quote], revision: 1 };
        const { context, page } = await open(wide, CHAT, { draft, queued });
        try {
          if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
          const { sent, go, asked } = await sending(page, draft, "/turns");
          await quotes(page).waitFor();
          if (file) await attach(page);
          await field(page).press("Enter");
          await asked();
          const own = page.locator('.k2b-chat-message[data-role="user"]').first();
          await hoverInPlace(own);
          await own.getByRole("button", { name: "Mehr" }).click();
          await page.getByRole("menuitem", { name: "Zitieren" }).click();
          await quotes(page).nth(1).waitFor();
          go();
          await until(() => sent.length === 1);
          expect(sent[0]!.content).toContainEqual(quote);
          expect(sent[0]!.queue).toBe(queued);
          await quotes(page).nth(1).waitFor({ state: "detached" });
          expect(await quotes(page).textContent()).toContain("Bitte prüfe die Rechnung 2026-118");
          await until(() => draft.content.length === 1);
          expect(JSON.stringify(draft.content)).not.toContain(quote.text);
          await page.getByRole("button", { name: "Zitat entfernen" }).click();
          await quotes(page).waitFor({ state: "detached" });
        } finally {
          await context.close();
        }
      }, 60_000);
  }

  /** The server stores the next save at once, and its answer waits until `go()`. */
  const slowSave = async (page: Page, draft: StoredDraft) => {
    const held = Promise.withResolvers<void>();
    let asked = false;
    await page.route("**/draft", async (route) => {
      if (route.request().method() !== "PUT" || asked) return route.fallback();
      asked = true;
      const { content } = route.request().postDataJSON();
      if (JSON.stringify(content) !== JSON.stringify(draft.content)) Object.assign(draft, { content, revision: draft.revision + 1 });
      const json = { ...draft, updatedAt: null };
      await held.promise;
      await route.fulfill({ json });
    });
    return { go: () => held.resolve(), asked: () => until(() => asked) };
  };
  const storeElsewhere = async (page: Page, draft: StoredDraft, text: string) => {
    Object.assign(draft, { content: words(text), revision: draft.revision + 1 });
    await hear(page, draft);
  };
  const shown = async (page: Page, draft: StoredDraft) => ({
    field: await field(page).inputValue(),
    stored: textOf(draft),
    cards: await conflict(page).count(),
  });
  type Recording = { id: string; operationId: string; status: string; disposition: string; text: string | null };
  /**
   * The server of a recording with the text "Danke dir.", which it puts behind the stored text. `answer` can hold back what
   * it says to that, and `taken` what it says to the upload. As in Core, a person has one recording at a time that waits.
   */
  const takeRecording = async (
    page: Page,
    draft: StoredDraft,
    { answer, taken, recordings = [] }: { answer?: Promise<unknown>; taken?: Promise<boolean>; recordings?: Recording[] } = {},
  ) => {
    const waiting = () => recordings.filter((recording) => recording.disposition === "pending");
    await page.route("**/dictations", async (route) => {
      if (route.request().method() !== "POST") return route.fulfill({ json: { items: waiting().map(withoutText), nextCursor: null } });
      const operationId = /name="operationId"\r\n\r\n([^\r]+)/.exec(route.request().postDataBuffer()!.toString("latin1"))![1]!;
      const known = recordings.find((recording) => recording.operationId === operationId);
      if (known) return route.fulfill({ json: withoutText(known) });
      if (waiting().length) return route.fulfill({ status: 409, json: { message: "Eine andere Aufnahme wartet." } });
      const recording = { id: "d1", operationId, status: "succeeded", disposition: "pending", text: "Danke dir." };
      recordings.push(recording);
      return (await (taken ?? true)) ? route.fulfill({ json: withoutText(recording) }) : route.abort();
    });
    await page.route("**/dictations/*", (route) =>
      route.fulfill({ json: recordings.find(({ id }) => route.request().url().endsWith(`/${id}`)) }),
    );
    await page.route("**/dictations/*/apply", async (route) => {
      const recording = recordings.find(({ id }) => route.request().url().includes(`/${id}/`))!;
      const { expectedRevision, content } = route.request().postDataJSON() as { expectedRevision: number; content: unknown[] };
      if (expectedRevision !== draft.revision)
        return route.fulfill({ status: 409, json: { code: "draft_conflict", message: "Der Entwurf wurde geändert." } });
      Object.assign(draft, {
        content: words([textOf({ content, revision: 0 }), recording.text].filter(Boolean).join("\n\n")),
        revision: draft.revision + 1,
      });
      recording.disposition = "applied";
      const json = { disposition: "applied", draft: { ...draft, updatedAt: null } };
      await answer;
      await route.fulfill({ json });
    });
  };
  const hearRecordings = (page: Page) =>
    page.evaluate(
      // The page tries a list that fails again, so nobody waits for its end here.
      (conversationId) => void window.assistantV2DraftChanged({ type: "ai.recordings_changed", conversationId }).catch(() => undefined),
      FIXTURE_OPEN_ID,
    );
  /** The page hears that a recording of the person changed, and has read the new list. */
  const hearRecording = async (page: Page) => {
    const read = page.waitForResponse((answer) => answer.url().endsWith("/dictations") && answer.request().method() === "GET");
    await hearRecordings(page);
    await read;
    await settled(page);
  };
  const insert = (page: Page) => page.locator(".assistant-dictation-ready").getByRole("button", { name: "Einfügen" });
  const startRecording = async (page: Page) => {
    await page.getByRole("button", { name: "Diktieren" }).click();
    await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
  };
  const all = (text: string) => ({ field: text, stored: text, cards: 0 });
  const typesOf = (draft: StoredDraft) => draft.content.map((part) => (part as { type: string }).type);

  test("words, a quote and a file that come during a save are stored by the next one", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const { context, page } = await open(wide, CHAT, { draft });
    try {
      await sending(page, draft, "");
      const save = await slowSave(page, draft);
      await field(page).fill("Bitte prüfe das Angebot.");
      await save.asked();
      await field(page).fill("Bitte prüfe das Angebot bis Freitag.");
      await attach(page);
      const own = page.locator('.k2b-chat-message[data-role="user"]').first();
      await hoverInPlace(own);
      await own.getByRole("button", { name: "Mehr" }).click();
      await page.getByRole("menuitem", { name: "Zitieren" }).click();
      await quotes(page).waitFor();
      save.go();
      await until(() => typesOf(draft).length === 3);
      expect(typesOf(draft).toSorted()).toEqual(["quote", "text", "upload"]);
      expect(draft.content).toContainEqual(words("Bitte prüfe das Angebot bis Freitag.")[0]);
      expect(await field(page).inputValue()).toBe("Bitte prüfe das Angebot bis Freitag.");
      expect(await conflict(page).count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const other of [true, false])
    test(`a recording ${other ? "does not replace what another device stored" : "leaves the words that were typed"} while the field is saved, and goes in with the next try`, async () => {
      const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 1 };
      const { context, page } = await open(wide, CHAT, { draft, recording: true });
      try {
        await takeRecording(page, draft);
        await startRecording(page);
        const save = await slowSave(page, draft);
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        await save.asked();
        if (other) await storeElsewhere(page, draft, "Bitte prüfe die Rechnung.");
        else await field(page).fill("Bitte prüfe das Angebot bis Freitag.");
        save.go();
        await page.getByText("Das Diktat konnte nicht eingefügt werden.").first().waitFor();
        const text = other ? "Bitte prüfe die Rechnung." : "Bitte prüfe das Angebot bis Freitag.";
        await until(() => textOf(draft) === text);
        await waitForField(page, text);
        await settled(page);
        expect(await shown(page, draft)).toEqual(all(text));
        await page.locator(".assistant-dictation-error").click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        await waitForField(page, `${text}\n\nDanke dir.`);
        expect(await shown(page, draft)).toEqual(all(`${text}\n\nDanke dir.`));
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a recording goes behind the words that are typed while it is inserted", async () => {
    const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 1 };
    const { context, page } = await open(wide, CHAT, { draft, recording: true });
    const answer = Promise.withResolvers<void>();
    try {
      await takeRecording(page, draft, { answer: answer.promise });
      await startRecording(page);
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      await until(() => textOf(draft).endsWith("Danke dir."));
      await field(page).fill("Bitte prüfe das Angebot bis Freitag.");
      answer.resolve();
      const text = "Bitte prüfe das Angebot bis Freitag.\n\nDanke dir.";
      await waitForField(page, text);
      await until(() => textOf(draft) === text);
      await settled(page);
      expect(await shown(page, draft)).toEqual(all(text));
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const status of ["succeeded", "failed"])
    test(`a recording of another window that ${status} leaves the one that runs here alone, and both texts arrive`, async () => {
      const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 1 };
      const { context, page } = await open(wide, CHAT, { draft, recording: true });
      const other: Recording = { id: "d9", operationId: "other", status, disposition: "pending", text: "Bis Freitag." };
      const recordings: Recording[] = [];
      const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      const failure = page.getByRole("alert").filter({ hasText: "Upload fehlgeschlagen" });
      const stop = page.getByRole("button", { name: "Aufnahme stoppen" });
      try {
        await takeRecording(page, draft, { recordings });
        await startRecording(page);
        recordings.push(other);
        await hearRecording(page);
        expect(await stop.count()).toBe(1);
        expect(await canLeave()).toBe(false);
        // Core takes no second recording while the first one waits, so the sound stays here.
        await stop.click();
        await failure.waitFor();
        expect(await canLeave()).toBe(false);
        const before = status === "succeeded" ? "Bitte prüfe das Angebot.\n\nBis Freitag." : "Bitte prüfe das Angebot.";
        if (status === "succeeded") {
          await insert(page).click();
          await waitForField(page, before);
        } else {
          other.disposition = "discarded";
          await hearRecording(page);
        }
        await failure.waitFor();
        await page.locator(".assistant-dictation-error").click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        await until(() => recordings.length === 2);
        if (status === "succeeded") await insert(page).click();
        await waitForField(page, `${before}\n\nDanke dir.`);
        await settled(page);
        expect(await shown(page, draft)).toEqual(all(`${before}\n\nDanke dir.`));
        expect(await failure.count()).toBe(0);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const arrives of [true, false])
    test(`a recording whose text is in the field before the answer to its upload ${arrives ? "arrives" : "gets lost"} is done`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const { context, page } = await open(wide, CHAT, { draft, recording: true });
      const taken = Promise.withResolvers<boolean>();
      const recordings: Recording[] = [];
      try {
        await takeRecording(page, draft, { taken: taken.promise, recordings });
        await startRecording(page);
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        await until(() => recordings.length === 1);
        await hearRecording(page);
        await waitForField(page, "Danke dir.");
        await page.getByRole("button", { name: "Diktieren" }).waitFor();
        const ended = arrives
          ? page.waitForEvent("requestfinished", (request) => request.url().endsWith("/dictations"))
          : page.waitForEvent("requestfailed", (request) => request.url().endsWith("/dictations"));
        taken.resolve(arrives);
        await ended;
        await settled(page);
        expect(await page.getByRole("button", { name: "Diktieren" }).count()).toBe(1);
        expect(await page.getByRole("alert").filter({ hasText: "Upload fehlgeschlagen" }).count()).toBe(0);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a transcription that failed and a list that cannot be read show one failure after the other", async () => {
    const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 1 };
    const { context, page, errors } = await open(wide, CHAT, { draft, recording: true });
    const failure = (text: string) => page.getByRole("alert").filter({ hasText: text });
    const broken = { id: "d9", operationId: "other", status: "failed", disposition: "pending", text: null };
    try {
      await takeRecording(page, draft, { recordings: [broken] });
      await hearRecording(page);
      await failure("Die Transkription ist fehlgeschlagen.").waitFor();
      await page.route("**/dictations", (route) => route.abort());
      const lost = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/dictations"));
      await hearRecordings(page);
      await lost;
      await failure("Der Diktatstatus konnte nicht geladen werden.").waitFor();
      // The page still works while the list cannot be read.
      await field(page).fill("Bitte prüfe das Angebot bis Freitag.");
      await until(() => textOf(draft) === "Bitte prüfe das Angebot bis Freitag.");
      await page.unroute("**/dictations");
      await takeRecording(page, draft, { recordings: [broken] });
      await hearRecording(page);
      await failure("Die Transkription ist fehlgeschlagen.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a message for the queue waits for the recording that belongs to it", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const { context, page } = await open(wide, CHAT, { draft, recording: true, busy: true });
    const queued: unknown[] = [];
    try {
      await takeRecording(page, draft);
      await page.route("**/turns", (route) => {
        queued.push(route.request().postDataJSON());
        Object.assign(draft, { content: [], revision: draft.revision + 1 });
        return route.fulfill({ json: { turn: null, message: null } });
      });
      await field(page).fill("Bitte prüfe das Angebot.");
      await startRecording(page);
      await field(page).press("Enter");
      await settled(page);
      expect(queued).toEqual([]);
      expect(await field(page).inputValue()).toBe("Bitte prüfe das Angebot.");
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      await insert(page).click();
      const text = "Bitte prüfe das Angebot.\n\nDanke dir.";
      await waitForField(page, text);
      expect(textOf(draft)).toBe(text);
      await settled(page);
      await field(page).press("Enter");
      await until(() => queued.length === 1);
      expect(queued[0]).toMatchObject({ queue: true });
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const during of ["the field is saved for it", "it is taken out"])
    test(`a message that comes back from the queue goes behind the words that are typed while ${during}`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const { context, page } = await open(wide, CHAT, { draft, queued: true });
      const back = FIXTURE_QUEUE[0]!;
      const saved = during === "the field is saved for it";
      try {
        const held = Promise.withResolvers<void>();
        let asked = false;
        await page.route("**/queue/*/take-back", async (route) => {
          const joined = [textOf(draft), back.text].filter(Boolean).join("\n\n");
          Object.assign(draft, { content: words(joined), revision: draft.revision + 1 });
          const json = { draft: { ...draft, updatedAt: null }, content: back.content, missingFiles: [] };
          asked = true;
          await held.promise;
          await route.fulfill({ json });
        });
        const queue = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        await queue.waitFor();
        if ((await queue.getAttribute("data-open")) === null) await queue.locator(".gq-head").click();
        const save = saved ? await slowSave(page, draft) : null;
        if (save) await field(page).fill("Und zwar");
        await queue.locator(".gq-deed--edit").first().click();
        await (save ? save.asked() : until(() => asked));
        await field(page).fill("Und zwar heute.");
        save?.go();
        held.resolve();
        const text = `Und zwar heute.\n\n${back.text}`;
        await waitForField(page, text);
        await until(() => textOf(draft) === text);
        expect(await shown(page, draft)).toEqual(all(text));
      } finally {
        await context.close();
      }
    }, 60_000);
});
