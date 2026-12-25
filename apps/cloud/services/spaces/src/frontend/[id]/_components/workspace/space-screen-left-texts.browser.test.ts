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
  testTexts,
  texts,
  ways,
  write,
} from "./space-screen-leaving.fixture";

// What the next Space page says about a text whose page was gone before the answer: it compares, and never
// concludes what the server did. The table in the fixture says which test file covers what.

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

type Space = Awaited<ReturnType<typeof openSpace>>;
const MINE = "Written and left";
const NEWER = "Someone else was faster";
const change = ({ detail }: Space, text: Text, words: string | null) => {
  if (text === "subtask") detail.checklist = [{ ...detail.checklist[0]!, label: words ?? "" }];
  else detail.item = { ...detail.item, [text]: words };
};
/** What the server did with the save, which no page can know. Each outcome says the same about what stands there now. */
const outcomes = {
  "did not arrive": { ways: ["a link to another app"] },
  "was refused because someone else was faster": { ways: ["a link to another app", "a reload", "closing the tab"] },
  "was stored, then set back": { ways: ["a link to another app"] },
  "was stored, then changed": { ways: ["a reload"] },
} satisfies Record<string, { ways: (keyof typeof ways)[] }>;
/** Leaves an item with changed words and gives what the item has once the server is through with them. */
const leave = async (space: Space, text: Text, outcome: string, way: keyof typeof ways) => {
  const { openItem, server, stored, arrives } = space;
  const { tab } = await openItem();
  await addShellLink(tab);
  const old = stored(text);
  // The page is gone long before the answer.
  server.slow = 1000;
  await write(tab, text, MINE);
  if (outcome === "did not arrive") server.refuse = 503;
  if (outcome.startsWith("was refused")) {
    change(space, text, NEWER);
    // The words of a subtask have no check for a newer text, so the server refuses them for another reason.
    if (text === "subtask") server.refuse = 403;
  }
  await ways[way](tab);
  await arrives(() => server.saves.length, 1);
  server.refuse = 0;
  server.slow = 0;
  expect(stored(text) === MINE).toBe(outcome.startsWith("was stored"));
  if (outcome === "was stored, then set back") change(space, text, old);
  if (outcome === "was stored, then changed") change(space, text, NEWER);
  await tab.close();
  return stored(text);
};
const cases = Object.entries(outcomes).flatMap(([outcome, { ways: list }]) => list.map((way) => ({ outcome, way })));
for (const { outcome, way } of cases)
  testTexts(
    `a text that ${outcome}, after ${way}: the next Space page says what stands there now and still has the words`,
    texts,
    async (text) => {
      const space = await openSpace(wide);
      const { openList, stop, stored, arrives } = space;
      try {
        const now = await leave(space, text, outcome, way);
        const { tab, errors } = await openList(LATER);
        if (text === "subtask") {
          const say = `You left before the subtask “${MINE}” in “Count stock on shelf B” was confirmed: Now it says “${now}”, and Try again replaces it with yours.`;
          await toast(tab).getByText(say, { exact: true }).waitFor();
          await settled(tab);
          await shoot(tab, "spaces-left-subtask-toast.png");
          expect(stored(text)).toBe(now);
          await toast(tab).getByRole("button", { name: "Try again" }).click();
        } else {
          await toast(tab)
            .getByText("You left “Count stock on shelf B” before your text was confirmed: Now it says something else.", { exact: true })
            .waitFor();
          await settled(tab);
          await shoot(tab, `spaces-left-${text}-toast.png`);
          await toast(tab).getByRole("link", { name: "Open" }).click();
          const say = `You left before this ${text} was confirmed. Now it says “${now}”. Retry replaces it with yours.`;
          await notice(tab, text).getByText(say, { exact: true }).waitFor();
          await settled(tab);
          await shoot(tab, `spaces-left-${text}-notice.png`);
          expect((await field(tab, text).textContent())?.trim()).toBe(MINE);
          expect(stored(text)).toBe(now);
          await notice(tab, text).getByRole("button", { name: "Retry" }).click();
          await notice(tab, text).waitFor({ state: "detached" });
        }
        expect(await arrives(() => stored(text), MINE)).toBe(MINE);
        await decided(tab);
        expect(errors).toEqual([]);
      } finally {
        await stop();
      }
    },
  );

testTexts(
  "Retry of a title or a description that was left does not replace a text that its notice did not name",
  ["title", "description"],
  async (text) => {
    const space = await openSpace(wide);
    const { openList, stop, server, stored } = space;
    try {
      await leave(space, text, "did not arrive", "a link to another app");
      const { tab } = await openList(LATER);
      await toast(tab).getByRole("link", { name: "Open" }).click();
      await notice(tab, text).getByText(`You left before this ${text} was confirmed.`).waitFor();
      change(space, text, NEWER);
      await notice(tab, text).getByRole("button", { name: "Retry" }).click();
      await notice(tab, text).getByText(`Someone changed the ${text}`).waitFor();
      expect(stored(text)).toBe(NEWER);
      expect(server.saves.length).toBe(2);
      expect((await field(tab, text).textContent())?.trim()).toBe(MINE);
    } finally {
      await stop();
    }
  },
);

test("Try again of a subtask that was left does not replace words that its message did not name", async () => {
  const space = await openSpace(wide);
  const { openList, stop, server, stored, arrives } = space;
  try {
    await leave(space, "subtask", "did not arrive", "a link to another app");
    const { tab } = await openList(LATER);
    await toast(tab).getByText("Now it says “Shelf B, top row”,").waitFor();
    change(space, "subtask", NEWER);
    await toast(tab).getByRole("button", { name: "Try again" }).click();
    await toast(tab).getByText(`Now it says “${NEWER}”,`).waitFor();
    expect(stored("subtask")).toBe(NEWER);
    expect(server.saves.length).toBe(1);
    await toast(tab).filter({ hasText: NEWER }).getByRole("button", { name: "Try again" }).click();
    expect(await arrives(() => stored("subtask"), MINE)).toBe(MINE);
  } finally {
    await stop();
  }
}, 60_000);

test("a subtask that was left and is gone by now is told without a way to save it", async () => {
  const space = await openSpace(wide);
  try {
    await leave(space, "subtask", "did not arrive", "a link to another app");
    space.detail.checklist = [];
    const { tab } = await space.openList(LATER);
    await toast(tab)
      .getByText(`You left before the subtask “${MINE}” in “Count stock on shelf B” was confirmed: Now it is gone.`, { exact: true })
      .waitFor();
    expect(await toast(tab).getByRole("button", { name: "Try again" }).count()).toBe(0);
  } finally {
    await space.stop();
  }
}, 60_000);

for (const [status, reason] of [
  [404, "Item not found"],
  [403, "Access denied"],
] as const)
  testTexts(`a text that was left in an item that answers ${status} by now is told once`, texts, async (text) => {
    const space = await openSpace(wide);
    const { openList, stop, server } = space;
    try {
      await leave(space, text, "did not arrive", "a link to another app");
      server.closed = status;
      const { tab, errors } = await openList(LATER);
      const say = `You left “Count stock on shelf B” before your text was confirmed: ${reason}`;
      await toast(tab).getByText(say, { exact: true }).waitFor();
      expect(await toast(tab).getByRole("button", { name: "Try again" }).count()).toBe(0);
      expect(await toast(tab).getByRole("link", { name: "Open" }).count()).toBe(0);
      await decided(tab);
      expect(server.saves.length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await stop();
    }
  });

test("a title that its page saw refused was not saved, and the next Space page says so", async () => {
  const space = await openSpace(wide);
  const { openItem, openList, stop, server, stored } = space;
  try {
    const { tab } = await openItem();
    await addShellLink(tab);
    await write(tab, "title", MINE);
    change(space, "title", NEWER);
    await tab.keyboard.press("Enter");
    await notice(tab, "title").getByText("Someone changed the title").waitFor();
    await ways["a link to another app"](tab);
    await tab.waitForURL((url) => url.pathname === "/app/other");
    const { tab: next } = await openList(LATER);
    await toast(next).getByText("Your text in “Count stock on shelf B” was not saved: Someone changed the title.").waitFor();
    expect(stored("title")).toBe(NEWER);
    expect(server.saves.length).toBe(1);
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
    await notice(tab, "title").getByText(`You left before this title was confirmed. Now it says “${old}”.`).waitFor();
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
