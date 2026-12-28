import { afterAll, beforeAll, expect } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { wide } from "../../../../../test/v2-screen-browser";
import {
  addShellLink,
  createLeavingBrowser,
  field,
  PANE,
  type Text,
  testTexts,
  type Way,
  ways,
  write,
} from "./space-screen-leaving.fixture";

// The person leaves an item while the save of an earlier change is still running. The words of a subtask can be changed
// again by then, and the last ones wait for their turn in a page that is about to end. A title or a description takes
// no words before its save has ended. The table in the fixture says which test file covers what.

const { start, stop: stopBrowser, openSpace } = createLeavingBrowser();
beforeAll(start, launchHookMs);
afterAll(stopBrowser);

const save: Record<Text, (tab: Page) => Promise<void>> = {
  title: (tab) => tab.keyboard.press("Enter"),
  description: (tab) => tab.keyboard.press("ControlOrMeta+Enter"),
  subtask: (tab) => tab.keyboard.press("Enter"),
};
/** Whether keys would change a text now. */
const writing = (tab: Page) =>
  tab.evaluate(() => {
    const at = document.activeElement;
    return at instanceof HTMLTextAreaElement || (at instanceof HTMLElement && at.isContentEditable);
  });
const allWays: [string, Way][] = [
  ...Object.entries(ways),
  ["the browser's way back to the list", (tab) => tab.evaluate(() => void setTimeout(() => history.back()))],
];

for (const [way, go] of allWays)
  testTexts(`the last words of a text are stored after ${way} while the save before is still running`, async (text) => {
    const { openItem, stop, server, stored, arrives } = await openSpace(wide);
    const save1 = Promise.withResolvers<void>();
    server.until = save1.promise;
    const last = text === "subtask" ? "Second words" : "First words";
    try {
      const { tab } = await openItem();
      await addShellLink(tab);
      await write(tab, text, "First words");
      const sent = tab.waitForRequest((request) => request.method() === "PATCH");
      await save[text](tab);
      await sent;
      if (text === "subtask") await write(tab, text, "Second words");
      else {
        await field(tab, text).click({ force: true });
        expect(await writing(tab)).toBe(false);
      }
      expect(server.saves).toEqual([]);
      // The save before answers only when the way is taken: the item's page has ended, or the list shows it closed.
      await tab.evaluate(() => Object.assign(window, { stayed: true }));
      const closed = way === "closing the tab" ? tab.waitForEvent("close") : undefined;
      await go(tab);
      await (closed ?? tab.waitForFunction((pane) => !("stayed" in window) || !document.querySelector(pane), PANE));
      save1.resolve();
      expect(await arrives(() => stored(text), last)).toBe(last);
      expect(server.saves.length).toBe(text === "subtask" ? 2 : 1);
    } finally {
      save1.resolve();
      await stop();
    }
  });
