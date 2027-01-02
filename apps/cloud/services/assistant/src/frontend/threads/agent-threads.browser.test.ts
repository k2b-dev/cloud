import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { exampleThreads, LIST, PAGE_SIZE, ready, shoot, threadServer, visit } from "./agent-threads.browser.test-fixture";

// The list of an agent's threads and the way through them with ↑ and ↓. What only a browser knows stands in this file: the
// keys, the history, the scrolled rows and what the server draws. The edges and the focus frames have their own file.

const list = (page: Page) => page.getByRole("list", { name: /^(Threads|Vorgänge)$/ });
const row = (page: Page, title: string) => list(page).getByRole("link", { name: title });
/** The thread in the address. */
const openThread = (page: Page) => new URL(page.url()).pathname.slice(LIST.length + 1) || null;
const query = (page: Page) => new URL(page.url()).search;
const tabs = (page: Page) => page.getByRole("navigation", { name: "Open threads" }).getByRole("link").allInnerTexts();
const step = async (page: Page, key: "ArrowDown" | "ArrowUp", to: string | null) => {
  await page.keyboard.press(key);
  await page.waitForFunction(([path, id]) => location.pathname === (id ? `${path}/${id}` : path), [LIST, to] as const);
  if (to) await page.locator(".at-row[data-open]").waitFor();
};
/** The window gets the focus again, as after a look at another one. The list then reads its pages. */
const returnToWindow = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("focus")));

describe("the way through the threads", () => {
  test("↑ and ↓ lead through the groups, and one tab moves along", async () => {
    await visit({}, async (page) => {
      await row(page, "Invoice without an order number").click();
      await step(page, "ArrowDown", "run-1");
      await step(page, "ArrowDown", "queue-1");
      await step(page, "ArrowDown", "today-1");
      await step(page, "ArrowDown", "today-2");
      await step(page, "ArrowUp", "today-1");
      expect(await tabs(page)).toEqual(["wait-2", "today-1"]);
      expect(await row(page, "Reply to Ben").getAttribute("aria-current")).toBe("true");
      // The two arrows in the head of the thread do the same.
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/today-2`);
      expect(await tabs(page)).toEqual(["wait-2", "today-2"]);
    });
  }, 30_000);

  test("the first thread has nothing above it, and nothing happens there", async () => {
    await visit({ at: "/pin-1" }, async (page) => {
      expect(await page.getByRole("navigation", { name: "Records" }).getByRole("link").count()).toBe(1);
      await step(page, "ArrowUp", "pin-1");
      await step(page, "ArrowDown", "wait-1");
    });
  }, 30_000);

  test("with a filter they lead only through its threads, and the address keeps it", async () => {
    const server = threadServer();
    server.change("today-5", { state: "failed" });
    await visit({ server, at: "?filter=failed" }, async (page) => {
      await row(page, "Opening hours").click();
      await step(page, "ArrowDown", "today-2");
      expect(query(page)).toBe("?filter=failed");
      await page.keyboard.press("ArrowDown");
      await settled(page);
      expect(openThread(page)).toBe("today-2");
    });
  }, 30_000);

  test("an answered thread moves to another group, and the next step goes on from where it stood", async () => {
    await visit({}, async (page, server) => {
      await row(page, "Offer for Example Kitchens").click();
      server.change("wait-1", { state: "running", group: "running", text: "Writes the offer" });
      await returnToWindow(page);
      await list(page).getByText("Writes the offer").waitFor();
      // It stands below the other thread that waits now.
      const titles = await list(page).getByRole("link").locator(".at-title").allInnerTexts();
      expect(titles.indexOf("Offer for Example Kitchens")).toBeGreaterThan(titles.indexOf("Invoice without an order number"));
      await step(page, "ArrowDown", "wait-2");
      await step(page, "ArrowUp", "wait-1");
    });
  }, 30_000);

  test("a new thread comes on top, and a thread that is gone is left out", async () => {
    await visit({}, async (page, server) => {
      await row(page, "Weekly figures for Clara").click();
      server.add({ id: "new-1", title: "Call David back", state: "waiting", group: "waiting" });
      server.remove("wait-1");
      await returnToWindow(page);
      await row(page, "Call David back").waitFor();
      await step(page, "ArrowUp", "new-1");
      await step(page, "ArrowDown", "pin-1");
      await step(page, "ArrowDown", "wait-2");
    });
  }, 30_000);

  test("the open thread itself can be gone, and the steps go on from its place", async () => {
    await visit({}, async (page, server) => {
      await row(page, "Compare three suppliers").click();
      server.remove("today-2");
      await returnToWindow(page);
      await row(page, "Compare three suppliers").waitFor({ state: "detached" });
      expect(openThread(page)).toBe("today-2");
      await step(page, "ArrowDown", "today-3");
      await step(page, "ArrowUp", "today-1");
    });
  }, 30_000);

  test("a field, a menu and the text of the thread keep their keys", async () => {
    await visit({ at: "/today-1" }, async (page) => {
      const stays = async () => {
        for (const key of ["ArrowDown", "ArrowUp", "ArrowDown"]) await page.keyboard.press(key);
        await settled(page);
        expect(openThread(page)).toBe("today-1");
      };
      await page.getByRole("searchbox", { name: "Search threads" }).focus();
      await stays();
      await page.getByRole("textbox", { name: "Message" }).focus();
      await stays();
      await page.getByRole("button", { name: "More" }).click();
      await page.getByRole("menu").waitFor({ state: "visible" });
      await stays();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await page.getByText("Line 3 of the thread.").click();
      await stays();
      // A press in the list gives the keys back, also on the row of the open thread.
      await row(page, "Reply to Ben").click();
      await step(page, "ArrowDown", "today-2");
    });
  }, 30_000);

  test("a click or a letter in the thread keeps its tab, and the next step opens another one", async () => {
    await visit({ at: "/wait-1" }, async (page) => {
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/wait-2`);
      expect(await tabs(page)).toEqual(["wait-1", "wait-2"]);
      await page.getByText("Line 2 of the thread.").click();
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/run-1`);
      expect(await tabs(page)).toEqual(["wait-1", "wait-2", "run-1"]);
      await page.getByRole("textbox", { name: "Message" }).pressSequentially("a");
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/queue-1`);
      expect(await tabs(page)).toEqual(["wait-1", "wait-2", "run-1", "queue-1"]);
    });
  }, 30_000);

  test("the last loaded thread leads into the next page, and its row comes into view", async () => {
    await visit({ width: 390, at: "/older-4" }, async (page, server) => {
      // 20 threads stand on the first page, and the phone shows the thread in place of the list, so nothing else loads.
      expect(exampleThreads()[PAGE_SIZE - 1]!.id).toBe("older-4");
      expect(server.asked).toEqual([]);
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/older-5`);
      expect(server.asked.length).toBe(1);
      await page.getByRole("link", { name: "Previous (↑)" }).click();
      await page.waitForURL(`**${LIST}/older-4`);
    });
  }, 30_000);

  test("a next page that fails says so, the thread stays, and the same arrow works again", async () => {
    await visit({ width: 390, at: "/older-4" }, async (page, server) => {
      server.mode = "refuse";
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.getByText("The next threads could not be loaded, so press the arrow again.").waitFor();
      expect(openThread(page)).toBe("older-4");
      server.mode = "answer";
      await page.getByRole("link", { name: "Next (↓)" }).click();
      await page.waitForURL(`**${LIST}/older-5`);
    });
  }, 30_000);

  test("a refresh of the list does not swallow a step into the next page", async () => {
    await visit({ width: 390, at: "/older-4" }, async (page, server) => {
      const answer = Promise.withResolvers<void>();
      server.held = answer.promise;
      const asked = page.waitForRequest("**/threads**");
      await returnToWindow(page);
      await asked;
      await page.getByRole("link", { name: "Next (↓)" }).click();
      answer.resolve();
      await page.waitForURL(`**${LIST}/older-5`);
      expect(server.asked[0]).not.toContain("cursor=");
      expect(server.asked.at(-1)).toContain("cursor=");
    });
  }, 30_000);

  test("a step to a thread out of sight brings its row into view, and the focus stays where it was", async () => {
    await visit({ at: "/older-3" }, async (page) => {
      const next = page.getByRole("link", { name: "Next (↓)" });
      await next.focus();
      for (const id of ["older-4", "older-5", "older-6", "older-7", "older-8", "older-9", "older-10", "older-11"])
        await step(page, "ArrowDown", id);
      await settled(page);
      const inView = await page.locator(".at-row[data-open]").evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        const at = document.elementFromPoint(element.getBoundingClientRect().left + 40, (top + bottom) / 2);
        return element.contains(at);
      });
      expect(inView).toBe(true);
      expect(await next.evaluate((element) => element === document.activeElement)).toBe(true);
    });
  }, 30_000);
});

describe("the address", () => {
  test("Back leads from a thread to the list in one step, Forward leads to it again, and a reload shows the same", async () => {
    await visit({ at: "?filter=open" }, async (page) => {
      await row(page, "Offer for Example Kitchens").click();
      await step(page, "ArrowDown", "wait-2");
      await page.reload();
      await ready(page);
      expect(openThread(page)).toBe("wait-2");
      expect(await page.getByRole("heading", { name: "Invoice without an order number" }).count()).toBe(1);
      await page.goBack();
      expect([openThread(page), query(page)]).toEqual([null, "?filter=open"]);
      await settled(page);
      expect(await page.locator(".at-row[data-open]").count()).toBe(0);
      await page.goForward();
      expect(openThread(page)).toBe("wait-2");
      await page.locator(".at-row[data-open]").waitFor();
    });
  }, 30_000);

  test("a filter and a search stand in the address, and a reload keeps them", async () => {
    await visit({}, async (page, server) => {
      await page.getByRole("link", { name: /^Failed/ }).click();
      await page.waitForURL("**?filter=failed");
      await row(page, "Offer for Example Kitchens").waitFor({ state: "detached" });
      expect(await list(page).getByRole("link").count()).toBe(1);
      await page.getByRole("link", { name: /^All/ }).click();
      await page.waitForURL(`**${LIST}`);
      await page.getByRole("searchbox", { name: "Search threads" }).pressSequentially("clara");
      await page.waitForURL("**?search=clara");
      await row(page, "Offer for Example Kitchens").waitFor({ state: "detached" });
      expect(await list(page).locator(".at-title").allInnerTexts()).toEqual(["Weekly figures for Clara", "Move the meeting with Clara"]);
      await page.reload();
      await ready(page);
      expect(await page.getByRole("searchbox", { name: "Search threads" }).inputValue()).toBe("clara");
      expect(await list(page).getByRole("link").count()).toBe(2);
      // One question for each pause in typing, not for each letter.
      expect(server.asked.filter((asked) => asked.includes("search=c")).length).toBeLessThanOrEqual(2);
    });
  }, 30_000);
});

describe("the states", () => {
  test("the page of the server and the first view of the browser say the same", async () => {
    for (const locale of ["en", "de"] as const)
      for (const at of ["", "/today-1?filter=open"])
        await visit({ locale, at }, async (page, server) => {
          // The first rows are enough: how many more the browser draws depends on the height of the window.
          const count = at ? 4 : 14;
          const served = (await page.evaluate(() => window.threadsPage.served!)).slice(0, count);
          expect(served).toHaveLength(count);
          expect(served[0]).toContain(locale === "en" ? "threads today" : "Vorgänge heute");
          const shown = await page.evaluate(() => window.threadsPage.parts!());
          expect(shown.slice(0, count)).toEqual(served);
          // The browser asks for the next page at most, and never again for the first one.
          expect(server.asked.filter((asked) => !asked.includes("cursor="))).toEqual([]);
          await shoot(page, `list-${locale}${at ? "-open" : ""}`);
        });
  }, 40_000);

  test("without threads it says what will stand in the list, and nothing can be filtered", async () => {
    await visit({ server: threadServer([]) }, async (page) => {
      expect(await page.getByRole("heading", { name: "No threads yet" }).count()).toBe(1);
      expect(await page.getByRole("searchbox").count()).toBe(0);
      await shoot(page, "empty");
    });
  }, 30_000);

  test("a search without a hit can be cleared, and the field gets the focus", async () => {
    await visit({ at: "?filter=open&search=granite" }, async (page) => {
      expect(await page.getByText("No thread matches “granite”.").count()).toBe(1);
      await shoot(page, "no-hit");
      await page.getByRole("button", { name: "clear the search" }).click();
      await page.waitForURL("**?filter=open");
      await row(page, "Offer for Example Kitchens").waitFor();
      const field = page.getByRole("searchbox", { name: "Search threads" });
      expect([await field.inputValue(), await field.evaluate((element) => element === document.activeElement)]).toEqual(["", true]);
    });
  }, 30_000);

  test("without the first page of the server it loads, and an error there can be tried again", async () => {
    const server = threadServer();
    server.mode = "refuse";
    const answer = Promise.withResolvers<void>();
    server.held = answer.promise;
    await visit({ server, first: false }, async (page) => {
      expect(await list(page).count()).toBe(0);
      await shoot(page, "loading");
      answer.resolve();
      const notice = page.getByText("The threads could not be loaded");
      await notice.waitFor();
      expect(await page.getByText("The server reported an error. Try again in a moment.").count()).toBe(1);
      await shoot(page, "error");
      server.mode = "answer";
      await page.getByRole("button", { name: "Try again" }).click();
      await row(page, "Offer for Example Kitchens").waitFor();
      expect(await notice.count()).toBe(0);
    });
  }, 30_000);

  test("an error keeps the rows that are there and says so", async () => {
    await visit({}, async (page, server) => {
      const first = () =>
        list(page)
          .locator(".at-title")
          .evaluateAll((titles) => titles.slice(0, 10).map((title) => title.textContent));
      const rows = await first();
      expect(rows).toHaveLength(10);
      server.mode = "cut";
      await returnToWindow(page);
      await page.getByText("The server cannot be reached. Check your connection and try again.").waitFor();
      expect(await page.getByText("The list shows what was loaded before.").count()).toBe(1);
      expect(await first()).toEqual(rows);
      await shoot(page, "error-with-rows");
      server.mode = "answer";
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByText("The threads could not be loaded").waitFor({ state: "detached" });
    });
  }, 30_000);

  test("somebody who loses the access while the list is open sees no thread any more", async () => {
    await visit({ at: "/wait-1" }, async (page, server) => {
      server.mode = "gone";
      await returnToWindow(page);
      await page.getByText("You cannot open this agent").waitFor();
      expect(await page.locator(".at-row").count()).toBe(0);
      expect(await page.getByRole("link", { name: "To your own agent" }).count()).toBe(1);
      await shoot(page, "gone");
    });
  }, 30_000);

  test("a live update of the person's chats brings the list up to date", async () => {
    await visit({}, async (page, server) => {
      server.add({ id: "new-1", title: "Call David back", state: "waiting", group: "waiting" });
      await page.evaluate(() => window.threadsPage.changed!());
      await row(page, "Call David back").waitFor();
      await page.getByRole("heading", { name: "10 threads today" }).waitFor();
    });
  }, 30_000);
});
