import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { pinDate, wide } from "../../../../../test/v2-screen-browser";
import {
  addShellLink,
  createLeavingBrowser,
  field,
  LATER,
  LEFT_AT,
  PANE,
  type Text,
  texts,
  type Way,
  ways,
  write,
} from "./space-screen-leaving.fixture";

// What the next Space page says about a text whose page was gone before the answer: only what is certain. The table in
// the fixture says which test file covers what.

const { start, stop: stopBrowser, openSpace } = createLeavingBrowser();
beforeAll(start, launchHookMs);
afterAll(stopBrowser);

/** Keeps a picture under SPACES_SCREENSHOTS (a path from the repository root) when it is set. */
const shoot = async (tab: Page, name: string) => {
  if (process.env.SPACES_SCREENSHOTS)
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};
const notice = (tab: Page, text: Text) =>
  tab.locator(text === "title" ? `${PANE} .it-dhead [data-k2-part="Notice"]` : `${PANE} .it-desc [data-k2-part="Notice"]`);
const toast = (tab: Page) => tab.locator(".k2-toast");
/** The page has decided about every text that was left. */
const decided = (tab: Page) => tab.waitForFunction(() => localStorage.length === 0);

const lost: ["title" | "description", string, Way][] = [
  ["title", "a link to another app", ways["a link to another app"]],
  ["description", "closing the tab", ways["closing the tab"]],
];
for (const [text, way, go] of lost)
  test(`a ${text} that the server did not take after ${way} is told on the next Space page, and waits there`, async () => {
    const { openItem, openList, stop, server, stored, arrives } = await openSpace(wide);
    try {
      const { tab } = await openItem();
      await addShellLink(tab);
      const old = stored(text);
      server.refuse = 503;
      await write(tab, text, "Written and left");
      await go(tab);
      await arrives(() => server.saves.length, 1);
      server.refuse = 0;
      await tab.close();

      const { tab: next, errors } = await openList(LATER);
      await toast(next).getByText("was not saved: The page was closed before the server got the change.").waitFor();
      await settled(next);
      await shoot(next, `spaces-left-${text}-toast.png`);
      await toast(next).getByRole("link", { name: "Open" }).click();
      await notice(next, text).getByText(`This ${text}`).waitFor();
      expect((await field(next, text).textContent())?.trim()).toBe("Written and left");
      expect(stored(text)).toBe(old);
      await settled(next);
      await shoot(next, `spaces-left-${text}-notice.png`);
      await notice(next, text).getByRole("button", { name: "Retry" }).click();
      await notice(next, text).waitFor({ state: "detached" });
      expect(stored(text)).toBe("Written and left");
      await decided(next);
      expect(errors).toEqual([]);
    } finally {
      await stop();
    }
  }, 60_000);

test("the words of a subtask that the server did not take are told on the next Space page, and Try again saves them", async () => {
  const { openItem, openList, stop, server, stored, arrives } = await openSpace(wide);
  try {
    const { tab } = await openItem();
    await addShellLink(tab);
    server.refuse = 503;
    await write(tab, "subtask", "Written and left");
    await ways["a link to another app"](tab);
    await arrives(() => server.saves.length, 1);
    server.refuse = 0;
    const { tab: next } = await openList(LATER);
    await toast(next).getByText("The subtask “Written and left” in “Count stock on shelf B” was not saved").waitFor();
    await toast(next).getByRole("button", { name: "Try again" }).click();
    expect(await arrives(() => stored("subtask"), "Written and left")).toBe("Written and left");
  } finally {
    await stop();
  }
}, 60_000);

type Space = Awaited<ReturnType<typeof openSpace>>;
const newer = "Someone else was faster";
const change = ({ detail }: Space, text: Text) => {
  if (text === "subtask") detail.checklist = [{ ...detail.checklist[0]!, label: newer }];
  else detail.item = { ...detail.item, [text]: newer };
};
const unknown: [Text, "refused" | "stored, then changed"][] = [
  ["title", "refused"],
  ["description", "refused"],
  ...texts.map((text): [Text, "stored, then changed"] => [text, "stored, then changed"]),
];
for (const [text, outcome] of unknown)
  test(`a ${text} that was ${outcome} by someone else leaves the newer one in place, without a word`, async () => {
    const space = await openSpace(wide);
    const { openItem, openList, stop, server, stored, arrives } = space;
    try {
      const { tab } = await openItem();
      await addShellLink(tab);
      await write(tab, text, "Written and left");
      if (outcome === "refused") change(space, text);
      await ways["a link to another app"](tab);
      await arrives(() => server.saves.length, 1);
      if (outcome !== "refused") {
        expect(stored(text)).toBe("Written and left");
        change(space, text);
      }
      const { tab: next, errors } = await openList(LATER);
      await decided(next);
      await next.getByRole("link", { name: /^Count stock on shelf B/ }).click();
      await field(next, text).waitFor();
      await settled(next);
      expect(await toast(next).count()).toBe(0);
      expect(await notice(next, text).count()).toBe(0);
      expect(stored(text)).toBe(newer);
      expect(errors).toEqual([]);
    } finally {
      await stop();
    }
  }, 60_000);

test("a title that comes back into the open item says so once, and is gone after Discard", async () => {
  const { openItem, stop, server, stored, arrives } = await openSpace(wide);
  try {
    const { tab } = await openItem();
    await addShellLink(tab);
    const old = stored("title");
    server.refuse = 503;
    await write(tab, "title", "Written and left");
    await ways["a link to another app"](tab);
    await arrives(() => server.saves.length, 1);
    await pinDate(tab, LATER);
    await tab.goBack();
    await notice(tab, "title").getByText("This title is not saved yet.").waitFor();
    expect(await toast(tab).count()).toBe(0);
    await notice(tab, "title").getByRole("button", { name: "Discard" }).click();
    await notice(tab, "title").waitFor({ state: "detached" });
    expect(await field(tab, "title").textContent()).toBe(old);
    await decided(tab);
    expect(server.saves.length).toBe(1);
  } finally {
    await stop();
  }
}, 60_000);

test("a save that is still on its way when the person is back is not called lost", async () => {
  const { openItem, stop, server, stored, arrives } = await openSpace(wide);
  try {
    server.slow = 3000;
    const { tab, errors } = await openItem();
    await write(tab, "title", "Written and left");
    await tab.clock.install({ time: LEFT_AT });
    const looked = tab.waitForResponse((response) => response.url().endsWith("/items/Item05/detail"));
    await tab.reload();
    await tab.waitForSelector('body[data-ready="true"]');
    await looked;
    await settled(tab);
    expect(await notice(tab, "title").count()).toBe(0);
    expect(await arrives(() => stored("title"), "Written and left")).toBe("Written and left");
    // The next look, once the save had its time, finds the text saved.
    await tab.clock.fastForward(31_000);
    await decided(tab);
    expect(await toast(tab).count()).toBe(0);
    expect(await notice(tab, "title").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await stop();
  }
}, 60_000);

test("a subtask whose new words the server refused after the item was closed says so, and Try again saves them", async () => {
  const { openItem, stop, server, stored, arrives } = await openSpace(wide);
  try {
    const { tab, errors } = await openItem();
    server.refuse = 503;
    await write(tab, "subtask", "Written and left");
    await tab.evaluate(() => history.back());
    await tab.locator(PANE).waitFor({ state: "detached" });
    await toast(tab).getByText("The subtask “Written and left” in “Count stock on shelf B” was not saved").waitFor();
    expect(stored("subtask")).toBe("Shelf B, top row");
    server.refuse = 0;
    await toast(tab).getByRole("button", { name: "Try again" }).click();
    expect(await arrives(() => stored("subtask"), "Written and left")).toBe("Written and left");
    expect(errors).toEqual([]);
  } finally {
    await stop();
  }
}, 60_000);
