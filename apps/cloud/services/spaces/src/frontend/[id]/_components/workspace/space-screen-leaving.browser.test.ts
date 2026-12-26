import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { MAX_ITEM_TITLE_LENGTH } from "@/contracts";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { phone, wide } from "../../../../../test/v2-screen-browser";
import {
  addShellLink,
  createLeavingBrowser,
  field,
  openRow,
  PANE,
  pressLink,
  refresh,
  said,
  testTexts,
  type Way,
  ways,
  write,
} from "./space-screen-leaving.fixture";

// A person leaves an open item with the cursor still in a text they changed, by every way there is, while the server
// takes its time. The table in the fixture says which test file covers what.

const { start, stop: stopBrowser, openSpace } = createLeavingBrowser();
beforeAll(start, launchHookMs);
afterAll(stopBrowser);

for (const view of [wide, phone])
  testTexts(`${view.name}: the browser's way back from inside a changed text closes the item and saves the text once`, async (text) => {
    const { openItem, stop, server, stored, arrives } = await openSpace(view);
    try {
      const { tab, errors } = await openItem();
      await write(tab, text, "Written and left");
      await tab.evaluate(() => history.back());
      await tab.waitForURL((url) => !url.searchParams.has("item"));
      expect(await arrives(() => stored(text), "Written and left")).toBe("Written and left");
      await settled(tab);
      expect(errors).toEqual([]);
      expect(await tab.locator(PANE).count()).toBe(0);
      expect(server.saves.length).toBe(1);
    } finally {
      await stop();
    }
  });

testTexts("a changed text that the server refuses after the item was closed is told, and the words are still there", async (text) => {
  const { openItem, stop, server, stored, arrives } = await openSpace(wide);
  try {
    const { tab, errors } = await openItem();
    const old = stored(text);
    server.refuse = 503;
    await write(tab, text, "Written and left");
    await tab.evaluate(() => history.back());
    await tab.locator(PANE).waitFor({ state: "detached" });
    const toast = tab.locator(".k2-toast");
    const what = text === "subtask" ? "The subtask “Written and left”" : "Your text";
    await toast.getByText(`${what} in “Count stock on shelf B” was not saved: Spaces is unavailable`).waitFor();
    expect(stored(text)).toBe(old);
    server.refuse = 0;
    if (text === "subtask") await toast.getByRole("button", { name: "Try again" }).click();
    else {
      await openRow(tab);
      expect((await field(tab, text).textContent())?.trim()).toBe("Written and left");
      await tab.locator(`${PANE} [data-k2-part="Notice"]`).getByRole("button", { name: "Retry" }).click();
    }
    expect(await arrives(() => stored(text), "Written and left")).toBe("Written and left");
    expect(errors).toEqual([]);
  } finally {
    await stop();
  }
});

// The browser reports no change for words that were typed and taken back, so nothing but the field itself can end it.
for (const when of ["after the person went on", "before the person takes the letter back"])
  testTexts(`a letter typed and taken back sends nothing on leaving, when someone else changes the text ${when}`, async (text) => {
    const { openItem, stop, server, stored, change } = await openSpace(wide);
    const others = async (tab: Page) => {
      change(text, "Colleague words");
      await refresh(tab);
    };
    try {
      const { tab, errors } = await openItem();
      const sent: string[] = [];
      tab.on("request", (request) => {
        if (request.method() === "PATCH") sent.push(request.postData() ?? "");
      });
      const old = await said(tab, text);
      await field(tab, text).click();
      if (text === "description") await tab.locator(`${PANE} .it-desc .cm-content`).waitFor();
      await tab.keyboard.press("ControlOrMeta+End");
      await tab.keyboard.type("x");
      expect(await said(tab, text)).toBe(`${old}x`);
      if (when === "before the person takes the letter back") await others(tab);
      await tab.keyboard.press("Backspace");
      // While the cursor is in the text, nothing changes it under the person's hands.
      expect(await said(tab, text)).toBe(old);
      if (when === "after the person went on") {
        await tab.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await others(tab);
        expect(await said(tab, text)).toBe("Colleague words");
      }
      await tab.evaluate(() => history.back());
      await tab.locator(PANE).waitFor({ state: "detached" });
      await settled(tab);
      expect(sent).toEqual([]);
      expect(server.saves).toEqual([]);
      expect(stored(text)).toBe("Colleague words");
      expect(errors).toEqual([]);
    } finally {
      await stop();
    }
  });

test("a title that is too long to be saved when the item closes says so, and the words are still there", async () => {
  const { openItem, stop, server } = await openSpace(wide);
  const long = "Count ".repeat(MAX_ITEM_TITLE_LENGTH / 5).trim();
  try {
    const { tab, errors } = await openItem();
    await write(tab, "title", long);
    await tab.evaluate(() => history.back());
    await tab.locator(".k2-toast").getByText("Your text in “Count stock on shelf B” was not saved:").waitFor();
    await openRow(tab);
    expect(await field(tab, "title").textContent()).toBe(long);
    expect(server.saves).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await stop();
  }
}, 60_000);

// The press is quick, so it is tried with the button held for different times.
const tries: [string, Way[]][] = Object.entries(ways).map(([way, go]) =>
  way === "a link to another app"
    ? [`${way}, pressed for 0, 50 and 100 ms`, [0, 50, 100].map((held) => (tab) => pressLink(tab, held))]
    : [way, [go]],
);
for (const [way, rounds] of tries)
  testTexts(`a changed text is stored after ${way}`, async (text) => {
    const { openItem, stop, server, stored, arrives } = await openSpace(wide);
    const got: unknown[] = [];
    const words = rounds.map((_, index) => `Written and left ${index + 1}`);
    try {
      for (const [index, go] of rounds.entries()) {
        const { tab } = await openItem();
        await addShellLink(tab);
        await write(tab, text, words[index]!);
        await go(tab);
        got.push(await arrives(() => stored(text), words[index]!));
        await tab.close();
      }
      expect(got).toEqual(words);
      expect(server.saves.length).toBe(words.length);
    } finally {
      await stop();
    }
  });
