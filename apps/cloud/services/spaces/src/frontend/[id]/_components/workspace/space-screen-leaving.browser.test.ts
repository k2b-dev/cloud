import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { phone, wide } from "../../../../../test/v2-screen-browser";
import { addShellLink, createLeavingBrowser, PANE, pressLink, texts, type Way, ways, write } from "./space-screen-leaving.fixture";

// A person leaves an open item with the cursor still in a text they changed, by every way there is, while the server
// takes its time. The table in the fixture says which test file covers what.

const { start, stop: stopBrowser, openSpace } = createLeavingBrowser();
beforeAll(start, launchHookMs);
afterAll(stopBrowser);

for (const view of [wide, phone])
  for (const text of texts)
    test(`${view.name}: the browser's way back from inside a changed ${text} closes the item and saves the text once`, async () => {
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
    }, 60_000);

// The press is quick, so it is tried with the button held for different times.
const tries: [string, Way[]][] = Object.entries(ways).map(([way, go]) =>
  way === "a link to another app"
    ? [`${way}, pressed for 0, 50 and 100 ms`, [0, 50, 100].map((held) => (tab) => pressLink(tab, held))]
    : [way, [go]],
);
for (const text of texts)
  for (const [way, rounds] of tries)
    test(`a changed ${text} is stored after ${way}`, async () => {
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
    }, 60_000);
