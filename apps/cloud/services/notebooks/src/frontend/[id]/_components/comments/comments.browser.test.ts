import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { LONG_AGENT_NAME, NOTE, NOW, startCommentsServer } from "./comments.browser-server";

// Where comments stand is layout: the margin's width rule, the column that never moves, the marks the server
// preview draws before the editor exists. Only a real engine computes them.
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
/** How many comments the page shows, each on its card or behind its face. */
const shown = (page: Page) =>
  page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>(".notebook-comments > [data-annotation-card][data-place]")];
    const faces = [...document.querySelectorAll<HTMLElement>(".notebook-comments-face")];
    return new Set([...cards.map((card) => card.dataset.annotationCard), ...faces.flatMap((face) => face.dataset.comments!.split(" "))])
      .size;
  });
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

  test("comments never move the text: it stands where it stands without them, at every width", async () => {
    for (const [width, expected] of [
      [2000, "cards"],
      [1440, "cards"],
      [1100, "faces"],
      [390, "faces"],
    ] as const) {
      const empty = await open("s=empty", width);
      const full = await open("s=base", width);
      try {
        expect(await columnLeft(full), `${width}`).toBe(await columnLeft(empty));
        expect((await full.locator(".notebook-comments > [data-annotation-card][data-place]").count()) > 0, `${width}`).toBe(
          expected === "cards",
        );
        expect((await full.locator(".notebook-comments-face").count()) > 0, `${width}`).toBe(expected === "faces");
        expect(await shown(full), `${width}`).toBe(5);
      } finally {
        await close(empty);
        await close(full);
      }
    }
  }, 120_000);

  test("a table is as wide as the note, with and without comments, and the card beside it waits behind a face", async () => {
    const seen = async (scenario: string) => {
      const page = await open(`s=${scenario}`);
      const found = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const text = box(".cm-content");
        const table = box(".k2b-ste-table table");
        return {
          left: Math.round(table.left - text.left),
          pastText: Math.round(table.right - text.right),
          margin: Math.round(box(".notebook-document-surface").right - box(".k2b-ste-addColumn").right),
          cards: document.querySelectorAll('.notebook-comments > [data-place="beside"]').length,
          faces: document.querySelectorAll(".notebook-comments-face").length,
        };
      });
      await close(page);
      return found;
    };
    const alone = await seen("tableAlone");
    expect(alone.pastText).toBeGreaterThan(100);
    // the page's margin of 48 px, and the plus in front of it
    expect(alone).toEqual({ left: 0, pastText: alone.pastText, margin: 48, cards: 0, faces: 0 });
    // the comment right above the table has a face, the one below it a card
    expect(await seen("table")).toEqual({ ...alone, cards: 1, faces: 1 });
  });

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
      expect(await shown(page)).toBe(6);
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
      expect(await shown(page)).toBe(6);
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
      expect(await shown(page)).toBe(6);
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
      expect(await page.locator(".notebook-comments__head").textContent()).toContain("Kommentare konnten nicht geladen werden");
      await page.locator(".notebook-comments__head").getByRole("button", { name: "Erneut versuchen" }).click();
      await settle(page);
      await settle(page);
      expect(await shown(page)).toBe(6);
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

  test("on a phone, a tapped passage or face opens the comment's card there, and the toolbar lists every open one", async () => {
    const page = await open("s=base", 390, 844);
    try {
      const card = page.locator('.notebook-comments > [data-place="open"]');
      const sheet = page.locator('[data-k2-part="Dialog"]');
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      expect(await card.textContent()).toContain("Im Kinderkurs");
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      await page.locator(".notebook-comments-face").first().click();
      await settle(page);
      expect(await card.count()).toBe(0);
      await page.locator(".notebook-comments-face").first().click();
      await settle(page);
      expect(await card.textContent()).toContain("Im Kinderkurs");
      await openCommentsOnPhone(page);
      await settle(page);
      await settle(page);
      expect(await sheet.locator("[data-annotation-card]").count()).toBe(5);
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

  test("with faces at the edge, the list opens as a dialog and a comment chosen there opens at its passage", async () => {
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
      expect(await page.locator('.notebook-comments > [data-place="open"][data-active]').textContent()).toContain("Sommerferien");
      // The chosen comment closes by itself; the list does not come back.
      await page.locator('.notebook-comments > [data-place="open"]').focus();
      await page.keyboard.press("Escape");
      await settle(page);
      expect(await page.locator('.notebook-comments > [data-place="open"]').count()).toBe(0);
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

  /** Another person changed the comments: the workspace tells the page, which reads them again. */
  const toldByOthers = async (page: Page) => {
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
  };
  for (const [where, query, width, form] of [
    ["beside the text", "s=base", 1440, "beside"],
    ["over the text", "s=base&panel", 1440, "open"],
  ] as const)
    test(`while somebody answers on a card ${where}, others comment and resolve, and the cursor and the words stay`, async () => {
      const page = await open(query, width);
      try {
        await page.locator(".cm-editor .cm-annotation", { hasText: "vier Wochen" }).click();
        await settle(page);
        const card = page.locator("[data-annotation-card][data-active]");
        expect(await card.getAttribute("data-place")).toBe(form);
        const reply = card.getByRole("textbox", { name: "Antworten" });
        await reply.click();
        const field = await reply.elementHandle();
        let words = "";
        const type = async (next: string, step: string) => {
          expect(await field!.evaluate((element) => element === document.activeElement), step).toBe(true);
          await page.keyboard.type(next);
          words += next;
          expect(await reply.inputValue(), step).toBe(words);
        };
        await type("Nur", "first words");
        const before = await shown(page);
        server.others.comment("jb", "Ruderverein Seewind", "Mit Bindestrich? ".repeat(12));
        await toldByOthers(page);
        expect(await shown(page)).toBe(before + 1);
        await type(" wenn", "another comment arrived above");
        server.others.resolve("cl", "das zehnte Lebensjahr vollendet hat");
        await toldByOthers(page);
        expect(await shown(page)).toBe(before);
        await type(" es", "another comment was resolved");
        server.others.resolve("jb", "innerhalb von vier Wochen");
        await toldByOthers(page);
        // the comment being answered stays although it is resolved, and says who did it
        expect(await card.textContent()).toContain("Jana Berger");
        await type(" passt", "the same comment was resolved");
      } finally {
        await close(page);
      }
    }, 60_000);

  const LEAVING = "Der Austritt ist zum Ende eines Quartals";
  /** A note whose first comment is long and open, and the reply field of a short one below it. */
  const belowLong = async () => {
    const page = await open("s=base", 1440, 1800);
    server.others.comment("jb", "Ruderverein Seewind", "Der Name steht so nicht im Register. ".repeat(28));
    await toldByOthers(page);
    const long = page.locator(".notebook-comments > [data-annotation-card]", { hasText: "nicht im Register" });
    await long.locator("p").first().click();
    await settle(page);
    expect(await long.getAttribute("data-folded")).toBeNull();
    const card = page.locator(".notebook-comments > [data-annotation-card]", { hasText: "Quartal ist für die Kasse" });
    const reply = card.getByRole("textbox", { name: "Antworten" });
    const top = async () => (await reply.boundingBox())!.y;
    /** Presses the mouse in the field and holds it there. Nothing may move until it is released. */
    const press = async () => {
      const box = (await reply.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await settle(page);
      expect(await reply.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await top()).toBe(box.y);
      return box;
    };
    /** The field has the cursor and the words, and its comment is the open one, here and in the text. */
    const holds = async (words: string, step: string) => {
      expect(await reply.evaluate((element) => element === document.activeElement), step).toBe(true);
      expect(await reply.inputValue(), step).toBe(words);
      expect(await card.getAttribute("data-active"), step).toBe("");
      expect(await page.locator("[data-annotation-card][data-active]").count(), step).toBe(1);
      const passages = await page
        .locator(".cm-content [data-annotation][data-active]")
        .evaluateAll((all) => all.map((one) => one.textContent));
      expect(passages.join(""), step).toBe(LEAVING);
    };
    return { page, long, card, reply, press, holds };
  };

  test("a press into the field of a comment below an open long one moves nothing before the release, and answers that comment", async () => {
    const { page, long, press, holds } = await belowLong();
    try {
      await press();
      // another person's comment waits for the release, too
      server.others.comment("ir", "Sitz in Uferstadt", "Uferstadt-Nord. ".repeat(12));
      await toldByOthers(page);
      await page.mouse.up();
      await settle(page);
      expect(await long.getAttribute("data-folded")).toBe("");
      await holds("", "released");
      await page.keyboard.type("Passt");
      await holds("Passt", "typed");
      server.others.reply("jb", LEAVING, "Eins");
      server.others.reply("pw", LEAVING, "Zwei");
      server.others.reply("ir", LEAVING, "Drei");
      await toldByOthers(page);
      await page.keyboard.type(" mir");
      await holds("Passt mir", "a third reply arrived");
      await page.keyboard.type(", wie es dort steht".repeat(14));
      await page.keyboard.press("Enter");
      await settle(page);
      await settle(page);
      await page.keyboard.type("Noch");
      await holds("Noch", "a long reply was sent");
      server.others.resolve("jb", LEAVING);
      await toldByOthers(page);
      await page.keyboard.type(" etwas");
      await holds("Noch etwas", "the comment was resolved");
    } finally {
      await close(page);
    }
  }, 60_000);

  test("a press that leaves the field before its release keeps the comment open, and its words stay when it closes", async () => {
    const { page, card, reply, press, holds } = await belowLong();
    try {
      const box = await press();
      await page.keyboard.type("Ja");
      // as somebody does who marks the words with the mouse and lets go beside the card
      await page.mouse.move(box.x - 60, box.y - 200, { steps: 4 });
      await page.mouse.up();
      await settle(page);
      await holds("Ja", "released elsewhere");
      await page.locator(".cm-content").click({ position: { x: 5, y: 5 } });
      await settle(page);
      expect(await card.getAttribute("data-active")).toBeNull();
      // closed, with words in its field: others can neither fold it nor take it away
      for (const words of ["Eins", "Zwei", "Drei"]) server.others.reply("jb", LEAVING, words);
      server.others.resolve("jb", LEAVING);
      await toldByOthers(page);
      expect(await reply.inputValue()).toBe("Ja");
      await reply.fill("");
      await holds("", "emptied");
      await settle(page);
      // the cursor alone holds it, until the press on its own button has ended
      const again = card.getByRole("button", { name: "Wieder öffnen" });
      const at = (await again.boundingBox())!;
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
      await settle(page);
      expect(await again.boundingBox()).toEqual(at);
      await page.mouse.up();
      await settle(page);
      await settle(page);
      expect(server.calls.filter((call) => call.path.endsWith("/resolve")).map((call) => call.body)).toEqual([{ resolved: false }]);
      expect(await card.getAttribute("data-resolved")).toBeNull();
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const [view, query] of [
    ["Read", "s=base&readonly"],
    ["the writing view", "s=base"],
  ] as const)
    for (const [width, form] of [
      [1700, "beside"],
      [1000, "open"],
      [390, "open"],
    ] as const)
      test(`Escape in a reply field closes the card and goes back to its passage, in ${view} at ${width} px`, async () => {
        const page = await open(query, width);
        try {
          const passage = page.locator(".cm-content .cm-annotation", { hasText: "vier Wochen" });
          const id = (await passage.getAttribute("data-annotation"))!;
          const card = page.locator(`.notebook-comments > [data-annotation-card="${id}"]`);
          const reply = card.getByRole("textbox", { name: "Antworten" });
          /** What has the focus: a comment's passage, the text, or something else. */
          const focused = () =>
            page.evaluate(() => {
              const element = document.activeElement as HTMLElement;
              return element.dataset.annotation ?? (element.matches(".cm-content") ? "text" : element.outerHTML.slice(0, 120));
            });
          const back = view === "Read" ? id : "text";
          for (const [before, words] of [
            ["", ""],
            ["", "Nur wenn"],
            ["Nur wenn", " es passt"],
          ] as const) {
            await passage.click();
            await settle(page);
            expect(await card.getAttribute("data-place")).toBe(form);
            await reply.click();
            expect(await reply.inputValue()).toBe(before);
            await page.keyboard.press("End");
            await page.keyboard.type(words);
            await page.keyboard.press("Escape");
            await settle(page);
            expect(await page.locator("[data-annotation-card][data-active]").count(), `after "${words}"`).toBe(0);
            expect(await page.locator('.notebook-comments > [data-place="open"]').count(), `after "${words}"`).toBe(0);
            expect(await focused(), `after "${words}"`).toBe(back);
          }
          // the mouse on the passage draws it anew, and the focus stays there
          await page.mouse.move(5, 5);
          await passage.hover();
          await settle(page);
          expect(await focused()).toBe(back);
          // ⌥⏎ goes to the comment again, where the words still are
          await page.keyboard.press("Alt+Enter");
          await settle(page);
          expect(await card.getAttribute("data-active")).toBe("");
          expect(await reply.inputValue()).toBe("Nur wenn es passt");
          await reply.click();
          await page.keyboard.press("Escape");
          await settle(page);
          expect(await focused()).toBe(back);
          if (view !== "Read") return;
          // Tab goes on behind the passage instead of at the top of the page
          await page.keyboard.press("Tab");
          expect(
            await passage.evaluate((element) => {
              const next = document.activeElement!;
              return next !== document.body && !!(element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
            }),
          ).toBe(true);
          // Somebody else resolves the comment being answered: it stays until it is closed, and its passage goes with it.
          await passage.click();
          await settle(page);
          await reply.fill("");
          server.others.resolve("jb", "innerhalb von vier Wochen");
          await toldByOthers(page);
          expect(await reply.evaluate((element) => element === document.activeElement)).toBe(true);
          await page.keyboard.press("Escape");
          await settle(page);
          expect(await card.count()).toBe(0);
          expect(await page.evaluate(() => document.activeElement!.matches("[role=textbox]:has(.cm-content)"))).toBe(true);
        } finally {
          await close(page);
        }
      }, 60_000);

  test("after a reply is sent the cursor stays in the field, and words typed meanwhile are the next reply", async () => {
    const page = await open("s=base");
    try {
      const answer = Promise.withResolvers<void>();
      await page.route("**/replies", async (route) => {
        await answer.promise;
        await route.continue();
      });
      await page.locator(".cm-editor .cm-annotation").first().click();
      await settle(page);
      const reply = page.locator("[data-annotation-card][data-active]").getByRole("textbox", { name: "Antworten" });
      await reply.click();
      await page.keyboard.type("Eins");
      await page.keyboard.press("Enter");
      await page.keyboard.type(" Zwei");
      const saved = page.waitForResponse("**/replies");
      answer.resolve();
      await saved;
      await settle(page);
      await settle(page);
      expect(await reply.inputValue()).toBe("Zwei");
      await page.keyboard.type(" Drei");
      expect(await reply.inputValue()).toBe("Zwei Drei");
      const sent = server.calls.filter((call) => call.path.endsWith("/replies")).map((call) => (call.body as { body: string }).body);
      expect(sent).toEqual(["Eins"]);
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

  test("with faces at the edge, each comment's card opens right below its own passage, or right above it at the window's end", async () => {
    const page = await open("s=base&panel", 1440);
    try {
      const faces = page.locator(".notebook-comments-face");
      for (const index of [0, (await faces.count()) - 1]) {
        await faces.nth(index).click();
        await settle(page);
        const gap = await page.evaluate(() => {
          const id = document.querySelector<HTMLElement>('.notebook-comments > [data-place="open"]')!.dataset.annotationCard!;
          const marks = [...document.querySelectorAll(`.cm-editor [data-annotation="${id}"]`)].flatMap((mark) => [
            ...mark.getClientRects(),
          ]);
          const card = document.querySelector('.notebook-comments > [data-place="open"]')!.getBoundingClientRect();
          const [top, bottom] = [Math.min(...marks.map((rect) => rect.top)), Math.max(...marks.map((rect) => rect.bottom))];
          return card.top > bottom ? card.top - bottom : top - card.bottom;
        });
        expect(gap, `face ${index}`).toBeGreaterThan(0);
        expect(gap, `face ${index}`).toBeLessThan(16);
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
    const headers = (page: Page) =>
      page.evaluate(() => {
        const card = document.querySelector<HTMLElement>("[data-annotation-card][data-active]")!;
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
      });
    // The card beside the text, the card over the text, and the smallest phone.
    for (const [query, width] of [
      ["s=longnames", 1440],
      ["s=longnames&panel", 1440],
      ["s=longnames", 320],
    ] as const) {
      const page = await open(query, width, 844);
      try {
        if (query === "s=longnames" && width === 1440) await page.locator("[data-annotation-card]", { hasText: "Mustersatzung" }).click();
        else await page.locator(".cm-editor [data-annotation]", { hasText: "zum Ende eines" }).first().click();
        await settle(page);
        await settle(page);
        const rows = await headers(page);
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

  test("in the narrowest card every line and every button stays inside, and a hint stands on a line of its own", async () => {
    /** What reaches past the padding of the open card, and how many lines its hint takes. */
    const inside = (page: Page) =>
      page.evaluate(() => {
        const card = document.querySelector<HTMLElement>(".notebook-comments > .notebook-comment[data-active]")!;
        const box = card.getBoundingClientRect();
        const [left, right] = [box.left + 11.5, box.right - 11.5];
        const past: string[] = [];
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          // words for a screen reader alone, as the names of the keys
          if (walker.currentNode.parentElement!.getBoundingClientRect().width <= 1) continue;
          // word by word: the space at the end of a line may hang over the edge, where nobody sees it
          for (const word of walker.currentNode.textContent!.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(walker.currentNode, word.index);
            range.setEnd(walker.currentNode, word.index + word[0].length);
            for (const part of range.getClientRects()) if (part.width && (part.right > right || part.left < left)) past.push(word[0]);
          }
        }
        for (const button of card.querySelectorAll("button")) {
          const { left: from, right: to } = button.getBoundingClientRect();
          if (to > right + 0.5 || from < left - 0.5) past.push(`button ${button.textContent}`);
        }
        const hints = [...card.querySelectorAll<HTMLElement>(".notebook-comment__row > .notebook-comment__hint")];
        return { width: Math.round(box.width), past, hints: hints.map((hint) => hint.offsetHeight) };
      });
    const page = await open("s=lastyear", 1440, 1400);
    try {
      const card = (words: string) => page.locator(".notebook-comments > [data-annotation-card]", { hasText: words });
      const see = async (step: string, hints: number) => {
        await settle(page);
        const found = await inside(page);
        expect(found.past, `${step} at ${found.width} px`).toEqual([]);
        expect(found.hints, `${step} at ${found.width} px`).toHaveLength(hints);
        for (const height of found.hints) expect(height, `${step} at ${found.width} px`).toBeLessThan(24);
        return found.width;
      };
      const every = async () => {
        let width = 0;
        for (const [words, hints] of [
          // a suggestion of the thread, one with the longest line of date and origin, and one in a reply
          ["Schaffen wir das", 1],
          ["Bis zu welchem Alter", 1],
          ["Mustersatzung", 1],
        ] as const) {
          await card(words).locator("p").first().click();
          width = await see(words, hints);
        }
        await card("Mustersatzung").getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Bearbeiten" }).click();
        await see("changing it", 2);
        await page.keyboard.press("Escape");
        await settle(page);
        await comment(page, "regelmäßiges Training", "Auch Wandern?");
        await see("writing one", 1);
        await page.keyboard.press("Escape");
        await settle(page);
        return width;
      };
      let narrow = await every();
      for (let width = 1440; narrow > 201; ) {
        width -= Math.ceil(narrow - 200);
        await page.setViewportSize({ width, height: 1400 });
        await settle(page);
        narrow = Math.round((await card("Schaffen wir das").boundingBox())!.width);
      }
      expect(await every()).toBe(narrow);
    } finally {
      await close(page);
    }
  }, 120_000);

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
