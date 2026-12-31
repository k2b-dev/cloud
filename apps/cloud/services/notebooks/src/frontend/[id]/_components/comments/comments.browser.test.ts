import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { LONG_AGENT_NAME, NOTE, NOW, PROGRAMS, startCommentsServer } from "./comments.browser-server";

// Where comments stand is layout: the margin's width rule, the column that never moves, the marks the server
// preview draws before the editor exists. Only a real engine computes them.
/** With a folder here the comments of programs are also saved as pictures. */
const shots = process.env.NOTEBOOKS_SERVICE_ACCOUNT_SHOTS;
let browser: Browser;
let server: Awaited<ReturnType<typeof startCommentsServer>>;
beforeAll(async () => {
  server = await startCommentsServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

/**
 * The fake clock runs the app's timers; a reply from the harness can still start a card's short move or tint while the
 * page settles, which `settled` reports. Such a move ends by itself, so settling starts again a few times.
 */
const settle = async (page: Page) => {
  await page.clock.runFor(400);
  for (let attempt = 0; ; attempt++) {
    try {
      return await settled(page);
    } catch (error) {
      if (attempt >= 4 || !String(error).includes("kept animating")) throw error;
    }
  }
};
const open = async (query: string, width = 1440, height = 900, waitForEditor = true) => {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await page.clock.install({ time: NOW });
  await page.goto(`${server.url}/?${query}`, { waitUntil: waitForEditor ? "load" : "commit" });
  if (waitForEditor) {
    await page.waitForSelector(".cm-editor .cm-content");
    await settle(page);
  }
  return page;
};
const close = (page: Page) => page.context().close();
/** Starts a comment on a passage of the note and writes its words. */
const comment = async (page: Page, passage: string, words: string) => {
  await select(page, passage);
  await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
  await settle(page);
  await page.keyboard.type(words);
};
const save = async (page: Page) => {
  await page.keyboard.press("Control+Enter");
  await settle(page);
  await settle(page);
};
/** What the page sent to create or change a comment, in order. */
const writes = () => server.calls.filter((call) => call.method === "POST" || call.method === "PATCH");
const head = (page: Page) => page.locator(".notebook-comments__head").textContent();
// On a phone the comments are one entry of the pill's "⋮" while the note has focus (cloud-dev/notebooks-editor-pill v1).
const openCommentsOnPhone = async (page: Page) => {
  await page.locator(".cm-content").focus();
  await settle(page);
  await page.getByRole("button", { name: "Einfügen", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Kommentare/ }).click();
};
/** Boxes of the marked passages, by comment, and of the first letter of the note. */
const marks = (page: Page, scope: string) =>
  page.evaluate((scope) => {
    // A passage overlapping another is drawn in several pieces; its start is the leftmost piece on its first line.
    const boxes: Record<string, number[]> = {};
    for (const mark of document.querySelectorAll<HTMLElement>(`${scope} [data-annotation]`)) {
      const box = mark.getClientRects()[0];
      if (!box) continue;
      const id = mark.dataset.annotation!;
      const [left, top] = boxes[id] ?? [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
      if (box.top < top! - 2 || (Math.abs(box.top - top!) <= 2 && box.left < left!))
        boxes[id] = [Math.round(box.left), Math.round(box.top)];
    }
    return boxes;
  }, scope);
const select = async (page: Page, needle: string) => {
  const box = await page.evaluate((needle) => {
    for (const node of document.querySelectorAll(".cm-content .cm-line")) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const index = text.textContent!.indexOf(needle);
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + needle.length);
        const rect = range.getBoundingClientRect();
        return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 };
      }
    }
    throw new Error(`Not in the note: ${needle}`);
  }, needle);
  await page.mouse.move(box.left, box.y);
  await page.mouse.down();
  await page.mouse.move(box.right, box.y, { steps: 6 });
  await page.mouse.up();
  await settle(page);
};
const layout = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.querySelector(".notebook-comments-host")!).getPropertyValue("--notebook-comments-layout").trim(),
  );
const columnLeft = (page: Page) => page.evaluate(() => Math.round(document.querySelector(".cm-content")!.getBoundingClientRect().left));

describe("inline comments", () => {
  test("the server preview marks every passage where the editor marks it, so nothing moves when it mounts", async () => {
    for (const width of [2000, 1440]) {
      const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
      try {
        await page.clock.install({ time: NOW });
        // The editor's script waits until the preview is measured.
        const measured = Promise.withResolvers<void>();
        await page.route("**/editor.js", async (route) => {
          await measured.promise;
          await route.continue();
        });
        await page.goto(`${server.url}/?s=base`, { waitUntil: "commit" });
        await page.waitForSelector("#notebook-note-preview [data-annotation]");
        // settled: the server preview's first frame, before the editor mounts, is the subject.
        const before = await marks(page, "#notebook-note-preview");
        expect(Object.keys(before).length).toBe(5);
        measured.resolve();
        await page.waitForSelector(".cm-editor [data-annotation]");
        await settle(page);
        const after = await marks(page, ".cm-editor");
        for (const [id, [left, top]] of Object.entries(before)) {
          expect(Math.abs(after[id]![0]! - left!), `${width} ${id} left`).toBeLessThanOrEqual(1);
          expect(Math.abs(after[id]![1]! - top!), `${width} ${id} top`).toBeLessThanOrEqual(1);
        }
      } finally {
        await close(page);
      }
    }
  }, 60_000);

  test("the width alone decides the layout, never the comments: the text stands where it stands without them", async () => {
    for (const [width, expected] of [
      [2000, "wide"],
      [1440, "wide"],
      [1100, "compact"],
      [390, "phone"],
    ] as const) {
      const empty = await open("s=empty", width);
      const full = await open("s=base", width);
      try {
        expect(await layout(full), `${width}`).toBe(expected);
        expect(await layout(empty), `${width}`).toBe(expected);
        expect(await columnLeft(full), `${width}`).toBe(await columnLeft(empty));
        if (expected === "wide") {
          await settle(full);
          const margin = await full.evaluate(() => {
            const content = document.querySelector(".cm-content")!.getBoundingClientRect();
            const aside = document.querySelector(".notebook-comments")!.getBoundingClientRect();
            return { gap: aside.left - content.right, fits: aside.right <= document.documentElement.clientWidth };
          });
          expect(margin).toEqual({ gap: 24, fits: true });
        }
        if (expected === "compact") expect(await full.locator(".notebook-comments-dot").count()).toBeGreaterThan(0);
      } finally {
        await close(empty);
        await close(full);
      }
    }
  }, 120_000);

  test("opening a comment, its passage and the composer never move the text", async () => {
    const page = await open("s=base");
    try {
      const text = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".cm-line")].slice(0, 12).map((line) => Math.round(line.getBoundingClientRect().top)),
        );
      const before = await text();
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      expect(await page.locator("[data-annotation-card][data-active]").count()).toBe(1);
      expect(await text()).toEqual(before);
      await page.keyboard.press("Escape");
      await settle(page);
      await select(page, "regelmäßiges Training");
      await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await settle(page);
      expect(await text()).toEqual(before);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a comment is written at its passage, saved once, and kept with a retry when saving fails", async () => {
    const page = await open("s=base");
    try {
      await select(page, "regelmäßiges Training");
      const toolbar = page.locator(".k2b-selection-toolbar");
      expect(await toolbar.evaluate((element) => element.matches(":popover-open"))).toBe(true);
      await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await settle(page);
      // The passage is pre-marked in the writer's color while the comment is written.
      expect(await page.locator(".cm-annotation-draft").textContent()).toBe("regelmäßiges Training");
      await page.keyboard.type("fail once");
      await page.keyboard.press("Control+Enter");
      await settle(page);
      await settle(page);
      expect(await page.locator("[data-composer] [role=alert]").textContent()).toContain("Nicht gespeichert");
      // The text stays, and trying again sends it with the same key, so a save that did arrive is not made twice.
      await page.getByRole("button", { name: "Erneut versuchen" }).click();
      await settle(page);
      await settle(page);
      const posted = server.calls.filter((call) => call.method === "POST" && call.path === "/");
      expect(posted).toHaveLength(2);
      expect((posted[1]!.body as { idempotencyKey: string }).idempotencyKey).toBe(
        (posted[0]!.body as { idempotencyKey: string }).idempotencyKey,
      );
      expect(posted[1]!.body).toMatchObject({
        quote: "regelmäßiges Training",
        suffix: ", die Teilnahme an Regatten und ",
        body: "fail once",
      });
      expect(await page.locator("[data-annotation-card][data-active]").textContent()).toContain("fail once");
      expect(await page.locator(".notebook-comments__head").textContent()).toContain("6 offen");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a save whose answer got lost ends as one comment, although the note changed before the retry", async () => {
    const page = await open("s=base");
    try {
      await comment(page, "regelmäßiges Training", "answer lost");
      await save(page);
      expect(await page.locator("[data-composer] [role=alert]").textContent()).toContain("Nicht gespeichert");
      // Text before the passage moves it and changes nothing about the request that may have arrived.
      await page.locator(".cm-content").focus();
      await page.keyboard.press("Control+Home");
      await page.keyboard.insertText("Neu ");
      await settle(page);
      await page.getByRole("button", { name: "Erneut versuchen" }).click();
      await settle(page);
      await settle(page);
      const [first, second, ...more] = writes();
      expect(more).toEqual([]);
      expect(second).toEqual(first!);
      expect(await page.locator("[data-composer]").count()).toBe(0);
      expect(await page.locator("[data-annotation-card]", { hasText: "answer lost" }).count()).toBe(1);
      expect(await head(page)).toContain("6 offen");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("words written after a lost answer change that comment instead of adding a second one", async () => {
    const page = await open("s=base");
    try {
      await comment(page, "regelmäßiges Training", "answer lost");
      await save(page);
      await page.getByRole("textbox", { name: "Kommentar" }).fill("Auch Wanderfahrten nennen?");
      await save(page);
      const [first, second, third, ...more] = writes();
      expect(more).toEqual([]);
      expect(second).toEqual(first!);
      expect(third).toMatchObject({ method: "PATCH", body: { body: "Auch Wanderfahrten nennen?" } });
      expect(await page.locator("[data-annotation-card][data-active]").textContent()).toContain("Auch Wanderfahrten nennen?");
      expect(await head(page)).toContain("6 offen");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a refused comment starts over with a new key, and a list that fails afterwards does not undo the save", async () => {
    const page = await open("s=base");
    try {
      await comment(page, "regelmäßiges Training", "refused");
      await save(page);
      await page.getByRole("textbox", { name: "Kommentar" }).fill("list lost");
      await save(page);
      const keys = writes().map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
      expect(keys).toHaveLength(2);
      expect(keys[1]).not.toBe(keys[0]);
      // The comment is saved, so the composer closes; the list says that it could not load and brings it with its retry.
      expect(await page.locator("[data-composer]").count()).toBe(0);
      expect(await head(page)).toContain("Kommentare konnten nicht geladen werden");
      await page.locator(".notebook-comments__head").getByRole("button", { name: "Erneut versuchen" }).click();
      await settle(page);
      await settle(page);
      expect(await head(page)).toContain("6 offen");
      expect(writes()).toHaveLength(2);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("⌘⌥M comments the word at the caret, Escape cancels", async () => {
    const page = await open("s=base");
    try {
      // The caret inside "eingetragen", without a selection.
      const word = await page.evaluate(() => {
        for (const text of document.querySelectorAll(".cm-line")) {
          const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const index = node.textContent!.indexOf("eingetragen");
            if (index < 0) continue;
            const range = document.createRange();
            range.setStart(node, index + 4);
            range.setEnd(node, index + 5);
            const box = range.getBoundingClientRect();
            return { x: box.left, y: box.top + box.height / 2 };
          }
        }
        throw new Error("no word");
      });
      await page.mouse.click(word.x, word.y);
      await settle(page);
      await page.keyboard.press("Control+Alt+m");
      await settle(page);
      expect(await page.locator(".cm-annotation-draft").textContent()).toBe("eingetragen");
      await page.keyboard.press("Escape");
      await settle(page);
      expect(await page.locator(".cm-annotation-draft").count()).toBe(0);
      expect(await page.locator("[data-composer]").count()).toBe(0);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("people who may only read see passages and comments but no selection toolbar and no actions", async () => {
    const page = await open("s=base&readonly&reader");
    try {
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      const card = page.locator("[data-annotation-card][data-active]");
      expect(await card.textContent()).toContain("Im Kinderkurs");
      expect(await card.getByRole("button").count()).toBe(0);
      expect(await card.getByRole("textbox").count()).toBe(0);
      expect(await page.locator(".notebook-comments__hint").count()).toBe(0);
      await select(page, "regelmäßiges Training");
      expect(await page.locator(".k2b-selection-toolbar").evaluate((element) => element.matches(":popover-open"))).toBe(false);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("pointing at a passage highlights its comment, and a resolved comment leaves with an undo", async () => {
    const page = await open("s=base");
    try {
      await page.locator(".cm-editor .cm-annotation", { hasText: "innerhalb" }).first().hover();
      await settle(page);
      expect(await page.locator("[data-annotation-card][data-hover]").textContent()).toContain("Sommerferien");
      const card = page.locator("[data-annotation-card]", { hasText: "Sommerferien" });
      await card.hover();
      await card.getByRole("button", { name: "Als erledigt markieren" }).click();
      await settle(page);
      await settle(page);
      expect(await page.locator("[data-annotation-card]", { hasText: "Sommerferien" }).count()).toBe(0);
      expect(await page.locator(".notebook-comments__head").textContent()).toContain("1 erledigt");
      await page.getByRole("button", { name: "Rückgängig" }).click();
      await settle(page);
      await settle(page);
      expect(await page.locator("[data-annotation-card]", { hasText: "Sommerferien" }).count()).toBe(1);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a failed load says so in the margin's head with a way to try again, and the text stays editable", async () => {
    const page = await open("s=error");
    try {
      await settle(page);
      expect(await page.locator(".notebook-comments__head").textContent()).toContain("Kommentare konnten nicht geladen werden.");
      expect(await page.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
      await page.locator(".cm-line", { hasText: "Vereinsregister" }).click();
      await page.keyboard.type("!");
      expect(await page.locator(".cm-line", { hasText: "Vereinsregister" }).textContent()).toContain("!");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("on a phone, a tapped passage opens its comment in a sheet and the toolbar lists every open one", async () => {
    const page = await open("s=base", 390, 844);
    try {
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      await settle(page);
      const sheet = page.locator('[data-k2-part="Dialog"]');
      expect(await sheet.textContent()).toContain("Im Kinderkurs");
      await page.getByRole("button", { name: "Schließen" }).first().click();
      await settle(page);
      await settle(page);
      await openCommentsOnPhone(page);
      await settle(page);
      await settle(page);
      expect(await page.locator('[data-k2-part="Dialog"] [data-annotation-card]').count()).toBe(5);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("on a phone, a comment is written in the sheet with the caret in its field, and cancelling closes the sheet", async () => {
    const page = await open("s=base", 390, 844);
    try {
      await select(page, "regelmäßiges Training");
      await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await settle(page);
      await settle(page);
      const sheet = page.locator('[data-k2-part="Dialog"]');
      expect(await sheet.textContent()).toContain("Kommentar zu „regelmäßiges Training“");
      expect(await sheet.locator("textarea").evaluate((element) => element === document.activeElement)).toBe(true);
      await sheet.locator("textarea").fill("Keep my draft");
      await sheet.getByRole("button", { name: "Schließen" }).first().click();
      await sheet.waitFor({ state: "detached" });
      await select(page, "eingetragen");
      await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await sheet.locator("textarea").waitFor();
      expect(await sheet.locator("textarea").inputValue()).toBe("Keep my draft");
      expect(await sheet.textContent()).toContain("regelmäßiges Training");
      await sheet.getByRole("button", { name: "Abbrechen" }).click();
      await settle(page);
      await settle(page);
      expect(await sheet.count()).toBe(0);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("on a phone, a comment put aside asks before its note is left, and staying keeps it", async () => {
    const page = await open("s=base", 390, 844);
    try {
      const sheet = page.locator('[data-k2-part="Dialog"]');
      const held = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      expect(await held()).toBe(false);
      await select(page, "regelmäßiges Training");
      await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await sheet.locator("textarea").fill("My parked comment");
      await sheet.getByRole("button", { name: "Schließen" }).first().click();
      await sheet.waitFor({ state: "detached" });
      expect(await held()).toBe(true);
      await page.evaluate(() => {
        const link = document.createElement("a");
        link.href = "/app/notebooks/book01/notes/note02";
        document.body.append(link);
        link.click();
      });
      await settle(page);
      const question = page.getByText("Notiz verlassen? Nicht gespeicherte Änderungen gehen verloren.");
      await question.waitFor();
      await page.keyboard.press("Escape");
      await settle(page);
      await question.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe("/");
      await openCommentsOnPhone(page);
      await sheet.locator("textarea").waitFor();
      expect(await sheet.locator("textarea").inputValue()).toBe("My parked comment");
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const deleted of [false, true])
    test(`a parked phone draft follows edits and ${deleted ? "survives deletion without saving" : "saves the shifted passage"}`, async () => {
      const page = await open("s=base", 390, 844);
      const errors = pageErrors(page);
      try {
        const quote = "regelmäßiges Training";
        const sheet = page.locator('[data-k2-part="Dialog"]');
        await select(page, quote);
        await page.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
        await sheet.locator("textarea").fill("My parked comment");
        await sheet.getByRole("button", { name: "Schließen" }).first().click();
        await sheet.waitFor({ state: "detached" });
        await page.locator(".cm-content").focus();
        if (deleted) {
          await page.keyboard.press("Control+a");
          await page.keyboard.insertText("Rest");
        } else {
          await page.keyboard.press("Control+Home");
          await page.keyboard.insertText("Neu ");
          await page.keyboard.press("Control+End");
          await page.keyboard.press("Backspace");
          await page.keyboard.press("Control+Home");
        }
        await settle(page);
        await openCommentsOnPhone(page);
        await sheet.locator("textarea").waitFor();
        expect(await sheet.locator("textarea").inputValue()).toBe("My parked comment");
        if (deleted) {
          expect(await sheet.getByRole("alert").textContent()).toContain("Die markierte Stelle wurde gelöscht");
          expect(await page.locator(".cm-annotation-draft").count()).toBe(0);
          await page.keyboard.press("Control+Enter");
          expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(0);
          await sheet.getByRole("button", { name: "Abbrechen" }).click();
          await sheet.waitFor({ state: "detached" });
          await page.locator(".cm-content").focus();
          await page.keyboard.insertText("!");
        } else {
          expect(await page.locator(".cm-annotation-draft").textContent()).toBe(quote);
          const sent = page.waitForRequest((req) => req.method() === "POST" && req.url().includes("/annotations"));
          await sheet.locator("textarea").press("Control+Enter");
          expect((await sent).postDataJSON()).toMatchObject({ quote, offsetHint: NOTE.indexOf(quote) + 4, body: "My parked comment" });
        }
        await settle(page);
        expect(errors).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60000);

  test("on a phone, a comment resolved in the list is brought back by the toast's undo over the sheet", async () => {
    const page = await open("s=base", 390, 844);
    try {
      await openCommentsOnPhone(page);
      await settle(page);
      await settle(page);
      const sheet = page.locator('[data-k2-part="Dialog"]');
      const card = sheet.locator("[data-annotation-card]", { hasText: "Sommerferien" });
      await card.focus();
      await card.getByRole("button", { name: "Als erledigt markieren" }).click();
      await settle(page);
      await settle(page);
      expect(await card.count()).toBe(0);
      await page.getByRole("button", { name: "Rückgängig" }).click();
      await settle(page);
      await settle(page);
      expect(await page.locator("[data-annotation-card]", { hasText: "Sommerferien" }).count()).toBe(1);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("with dots beside the lines, the list opens as a dialog and a comment chosen there opens at its passage", async () => {
    const page = await open("s=base&panel&readonly", 1440);
    try {
      await page.getByRole("button", { name: "Kommentare, 5 offen" }).click();
      await settle(page);
      await settle(page);
      const dialog = page.locator('[data-k2-part="Dialog"]');
      expect(await dialog.locator("[data-annotation-card]").count()).toBe(5);
      await dialog.locator(".notebook-comment__text", { hasText: "Sommerferien" }).click();
      await settle(page);
      await settle(page);
      expect(await dialog.count()).toBe(0);
      expect(await page.locator(".notebook-comments-popover [data-annotation-card][data-active]").textContent()).toContain("Sommerferien");
      // The chosen comment closes by itself; the list does not come back.
      await page.locator(".notebook-comments-popover [data-annotation-card]").focus();
      await page.keyboard.press("Escape");
      await settle(page);
      expect(await page.locator(".notebook-comments-popover").count()).toBe(0);
      expect(await dialog.count()).toBe(0);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("Enter sends a reply, Shift+Enter starts a line, an input method's Enter sends nothing, and a card's menu keeps the card open", async () => {
    const page = await open("s=base");
    try {
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      const card = page.locator("[data-annotation-card][data-active]");
      await card.getByRole("button", { name: "Weitere Aktionen" }).click();
      await settle(page);
      await page.getByRole("menuitem", { name: "Link kopieren" }).click();
      await settle(page);
      expect(await card.count()).toBe(1);
      const reply = card.getByRole("textbox", { name: "Antworten" });
      await reply.click();
      await page.keyboard.type("Erste Zeile");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("zweite Zeile");
      expect(await reply.inputValue()).toBe("Erste Zeile\nzweite Zeile");
      expect(server.calls.filter((call) => call.path.endsWith("/replies"))).toHaveLength(0);
      // An Enter that confirms an input method's composition sends nothing: as Chromium and Firefox report it
      // (isComposing), and as Safari does (keyCode 229, isComposing false).
      for (const composing of [
        { isComposing: true, keyCode: 13 },
        { isComposing: false, keyCode: 229 },
      ])
        await reply.evaluate((field, form) => {
          const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: form.isComposing });
          Object.defineProperty(event, "keyCode", { get: () => form.keyCode });
          field.dispatchEvent(event);
        }, composing);
      await settle(page);
      expect(server.calls.filter((call) => call.path.endsWith("/replies"))).toHaveLength(0);
      expect(await reply.inputValue()).toBe("Erste Zeile\nzweite Zeile");
      await page.keyboard.press("Enter");
      await settle(page);
      await settle(page);
      const sent = server.calls.filter((call) => call.method === "POST" && call.path.endsWith("/replies"));
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toMatchObject({ body: "Erste Zeile\nzweite Zeile" });
      expect(await reply.inputValue()).toBe("");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a reply being typed survives a live reload of the comments", async () => {
    const page = await open("s=base");
    try {
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      const reply = page.locator("[data-annotation-card][data-active]").getByRole("textbox", { name: "Antworten" });
      await reply.click();
      await page.keyboard.type("Halbfertige Antwort");
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("notebooks.workspace.event", {
            detail: {
              cursor: null,
              event: { v: 1, type: "note.comments.changed", notebookId: "book01", noteId: "note01" },
              cover: () => {},
            },
          }),
        ),
      );
      await settle(page);
      await settle(page);
      expect(await reply.inputValue()).toBe("Halbfertige Antwort");
      expect(await reply.evaluate((element) => element === document.activeElement)).toBe(true);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("accepting a suggestion in Read shows the new text, and Escape from the composer returns to the passage", async () => {
    const page = await open("s=base&readonly");
    try {
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      await page.getByRole("button", { name: "Übernehmen" }).click();
      await settle(page);
      await settle(page);
      expect(await page.locator(".cm-content").textContent()).toContain("das achte Lebensjahr vollendet hat");
      expect(await page.locator(".cm-content").textContent()).not.toContain("das zehnte Lebensjahr");
    } finally {
      await close(page);
    }
    const editor = await open("s=base");
    try {
      await select(editor, "regelmäßiges Training");
      await editor.locator(".k2b-selection-toolbar").getByRole("button", { name: "Kommentieren" }).click();
      await settle(editor);
      await editor.keyboard.press("Escape");
      await settle(editor);
      expect(await editor.locator("[data-composer]").count()).toBe(0);
      expect(await editor.evaluate(() => !!document.activeElement?.closest(".cm-content"))).toBe(true);
    } finally {
      await close(editor);
    }
  }, 60_000);

  test("with dots beside the lines, each comment's popover stands below its own passage", async () => {
    const page = await open("s=base&panel", 1440);
    try {
      const dots = page.locator(".notebook-comments-dot");
      for (const index of [0, (await dots.count()) - 1]) {
        await dots.nth(index).click();
        await settle(page);
        const gap = await page.evaluate(() => {
          const id = document.querySelector<HTMLElement>(".notebook-comments-popover [data-annotation-card]")!.dataset.annotationCard!;
          const marks = [...document.querySelectorAll(`.cm-editor [data-annotation="${id}"]`)].flatMap((mark) => [
            ...mark.getClientRects(),
          ]);
          const bottom = Math.max(...marks.map((rect) => rect.bottom));
          return document.querySelector(".notebook-comments-popover")!.getBoundingClientRect().top - bottom;
        });
        expect(gap, `dot ${index}`).toBeGreaterThan(0);
        expect(gap, `dot ${index}`).toBeLessThan(16);
      }
    } finally {
      await close(page);
    }
  }, 60_000);

  test("on a phone, a failed load says so in the list with a way to try again", async () => {
    const page = await open("s=error", 390, 844);
    try {
      await openCommentsOnPhone(page);
      await settle(page);
      await settle(page);
      const sheet = page.locator('[data-k2-part="Dialog"]');
      expect(await sheet.locator(".k2-state-text").textContent()).toBe("Die Kommentare konnten nicht geladen werden. Erneut versuchen");
      expect(await sheet.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(1);
    } finally {
      await close(page);
    }
  }, 60_000);

  test("an agent's suggestion in a reply on my thread is accepted with one click and changes the text", async () => {
    const page = await open("s=review&readonly");
    try {
      const card = page.locator("[data-annotation-card]", { hasText: "Mustersatzung" });
      await card.click();
      await settle(page);
      expect(await card.textContent()).toContain("Review Agent");
      expect(await card.textContent()).toContain("über Assistant");
      expect(await card.locator(".notebook-comment__suggestion").textContent()).toContain("mit einer Frist von drei Monaten");
      await card.getByRole("button", { name: "Übernehmen" }).click();
      await settle(page);
      await settle(page);
      expect(await page.locator(".cm-content").textContent()).toContain("zum Ende eines Quartals mit einer Frist von drei Monaten möglich");
      expect(await page.locator(".notebook-comments__head").textContent()).toContain("1 erledigt");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a long name never pushes a comment header past its card: the name truncates, time and origin wrap", async () => {
    /** Every header of the open card; the agent's reply carries the long name and "über Assistant". */
    const headers = (page: Page, scope: string) =>
      page.evaluate((scope) => {
        const card = document.querySelector<HTMLElement>(`${scope} [data-annotation-card][data-active]`)!;
        const right = card.getBoundingClientRect().right;
        return [...card.querySelectorAll<HTMLElement>(".notebook-comment__who")].map((who) => {
          const name = who.querySelector("b")!;
          const meta = who.querySelector<HTMLElement>(".notebook-comment__time")!;
          return {
            name: name.textContent!,
            overflows: who.scrollWidth > who.clientWidth || who.getBoundingClientRect().right > right + 0.5,
            truncated: name.scrollWidth > name.clientWidth,
            nameWidth: Math.round(name.getBoundingClientRect().width),
            metaBelow: meta.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1,
            // Time and origin wrap as one: the "·" never starts a line.
            metaOneLine: meta.getClientRects().length === 1,
            meta: meta.textContent!.trim(),
          };
        });
      }, scope);
    // The narrowest margin (288px beside the column), the popover beside the dots, and the smallest phone.
    for (const [query, width, scope] of [
      ["s=longnames", 1440, ".notebook-comments"],
      ["s=longnames&panel", 1440, ".notebook-comments-popover"],
      ["s=longnames", 320, '[data-k2-part="Dialog"]'],
    ] as const) {
      const page = await open(query, width, 844);
      try {
        if (scope === ".notebook-comments") await page.locator("[data-annotation-card]", { hasText: "Mustersatzung" }).click();
        else await page.locator(".cm-editor [data-annotation]", { hasText: "zum Ende eines" }).first().click();
        await settle(page);
        await settle(page);
        const rows = await headers(page, scope);
        const agent = rows.find((row) => row.name === LONG_AGENT_NAME);
        expect(agent, `${query} ${width}`).toBeDefined();
        expect(
          rows.filter((row) => row.overflows),
          `${query} ${width}`,
        ).toEqual([]);
        expect(agent, `${query} ${width}`).toMatchObject({
          truncated: true,
          metaBelow: true,
          metaOneLine: true,
          meta: "vor 3 Min. · über Assistant",
        });
        expect(agent!.nameWidth, `${query} ${width}`).toBeGreaterThan(120);
        // A short name keeps time and origin beside it on one line.
        expect(rows.find((row) => row.name === "Du")?.metaBelow, `${query} ${width}`).toBe(false);
      } finally {
        await close(page);
      }
    }
  }, 120_000);

  for (const locale of ["de", "en"] as const)
    for (const width of [1440, 390])
      test(`${locale} at ${width}: a comment, an answer and a decision of a program name it, and "via Assistant" stays in one piece`, async () => {
        const german = locale === "de";
        const { backup, gone } = PROGRAMS[locale];
        const page = await open(`s=programs&lang=${locale}`, width, width === 390 ? 844 : 900);
        const shot = async (name: string) => {
          if (shots) await page.screenshot({ path: `${shots}/comments-${name}-${locale}-${width}.png`, animations: "disabled" });
        };
        try {
          const list = page.locator(width === 390 ? '[data-k2-part="Dialog"]' : ".notebook-comments");
          if (width === 390) {
            await page.locator(".cm-content").focus();
            await settle(page);
            await page.getByRole("button", { name: german ? "Einfügen" : "Insert", exact: true }).click();
            await page.getByRole("menuitem", { name: german ? /^Kommentare/ : /^Comments/ }).click();
          }
          await list.getByRole("button", { name: german ? "2 erledigt" : "2 resolved" }).click();
          await settle(page);
          await settle(page);
          const read = () =>
            list.evaluate((list) =>
              [...list.querySelectorAll<HTMLElement>("[data-annotation-card]")].map((card) => {
                const right = card.getBoundingClientRect().right;
                const lines = [
                  ...card.querySelectorAll<HTMLElement>(".notebook-comment__who, .notebook-comment__label, .notebook-comment__state"),
                ];
                return {
                  says: lines.map((line) => line.textContent!.replace(/\s+/g, " ").trim()),
                  tooWide: lines
                    .filter((line) => line.scrollWidth > line.clientWidth + 1 || line.getBoundingClientRect().right > right + 0.5)
                    .map((line) => line.textContent),
                  // Time and origin of an author, and the origin after a decision, are one line each.
                  broken: [...card.querySelectorAll(".notebook-comment__time, .notebook-comment__via")]
                    .filter((part) => new Set([...part.getClientRects()].map((rect) => Math.round(rect.top))).size !== 1)
                    .map((part) => part.textContent),
                  shortened: [...card.querySelectorAll<HTMLElement>(".notebook-comment__who b")]
                    .filter((name) => name.scrollWidth > name.clientWidth)
                    .map((name) => name.textContent),
                };
              }),
            );
          const fits = (cards: Awaited<ReturnType<typeof read>>) => {
            expect(cards.flatMap((card) => card.tooWide)).toEqual([]);
            expect(cards.flatMap((card) => card.broken)).toEqual([]);
            expect(cards.flatMap((card) => card.shortened)).not.toContain(backup);
          };
          const closed = await read();
          fits(closed);
          const said = closed.flatMap((card) => card.says).join("\n");
          for (const words of german
            ? [
                `Vorschlag · Abgelehnt von ${backup} · über MCP`,
                `Vorschlag übernommen von ${backup} · über Assistant`,
                `Erledigt von ${gone} · über MCP`,
              ]
            : [
                `Suggestion · Rejected by ${backup} · via MCP`,
                `Suggestion accepted by ${backup} · via Assistant`,
                `Resolved by ${gone} · via MCP`,
              ])
            expect(said).toContain(words);
          await shot("list");

          await list.locator("[data-annotation-card]", { hasText: german ? "Drei Vereine" : "Three clubs" }).click();
          await settle(page);
          await settle(page);
          await shot("open");
          const opened = await read();
          fits(opened);
          const answers = opened.flatMap((card) => card.says).filter((line) => line.includes("Assistant") && line.includes(backup));
          expect(answers.some((line) => line.endsWith(german ? "· über Assistant" : "· via Assistant"))).toBe(true);
          expect(opened.flatMap((card) => card.says).some((line) => line.includes(gone))).toBe(true);

          if (width === 390) {
            await list
              .getByRole("button", { name: german ? "Schließen" : "Close" })
              .last()
              .click();
            await settle(page);
            await page.locator(".cm-editor [data-annotation]", { hasText: "innerhalb von" }).first().click();
          } else await list.locator("[data-annotation-card]", { hasText: german ? "Der Bericht rechnet" : "The report counts" }).click();
          await settle(page);
          await settle(page);
          await shot("decision");
          const decided = await read();
          fits(decided);
          const decision = german ? `Vorschlag · Abgelehnt von ${backup} · über MCP` : `Suggestion · Rejected by ${backup} · via MCP`;
          expect(decided.flatMap((card) => card.says)).toContain(decision);
        } finally {
          await close(page);
        }
      }, 60_000);

  test("rejecting an agent's suggestion keeps the text, marks it rejected and can be undone", async () => {
    const page = await open("s=review");
    try {
      const card = page.locator("[data-annotation-card]", { hasText: "Mustersatzung" });
      await card.click();
      await settle(page);
      await card.getByRole("button", { name: "Ablehnen" }).click();
      await settle(page);
      await settle(page);
      expect(await card.locator(".notebook-comment__suggestion").textContent()).toContain("Abgelehnt");
      expect(await card.getByRole("button", { name: "Übernehmen" }).count()).toBe(0);
      expect(await page.locator(".cm-content").textContent()).toContain("mit einer Frist von sechs Wochen");
      await page.getByRole("button", { name: "Rückgängig" }).click();
      await settle(page);
      await settle(page);
      expect(await card.getByRole("button", { name: "Übernehmen" }).count()).toBe(1);
    } finally {
      await close(page);
    }
  }, 60_000);
});
