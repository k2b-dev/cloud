import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { chain, DELAYS, drop, FORMS, folder, follow, openPresses, STOOD_MS, under, until } from "./files-presses.fixture";
import { GARDEN } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { comeBack, prepareShell, stand } from "./files-shell.fixture";

// After the rows have changed, a press on them counts only once they have been on the screen for 300 ms. Each way in which
// they can change, against a press right after the change, 200 ms and 400 ms later: by mouse, finger and key.

setDefaultTimeout(120_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Turn = { tab: Page; files: FakeFiles; point: readonly [number, number]; round: number; key: boolean };
/** Prepares the change and returns what lets it happen. */
type Change = (turn: Turn) => Promise<() => unknown>;

const holdViews = (files: FakeFiles) => {
  const wait = Promise.withResolvers<void>();
  files.before = ({ path }) => (path.endsWith("/view") ? wait.promise : undefined);
  return () => {
    files.before = () => {};
    wait.resolve();
  };
};
const order = async (tab: Page, label: string) => {
  await tab.getByRole("button", { name: "Mehr", exact: true }).press("Enter");
  await tab.getByRole("menuitemradio", { name: label }).press("Enter");
  await tab.getByRole("menu").waitFor({ state: "detached" });
};
const changes: Record<string, Change> = {
  async "a slow folder opens"({ tab, files, round }) {
    const arrive = holdViews(files);
    await follow(tab, folder(round + 1));
    return arrive;
  },
  async "another order arrives"({ tab, files, round }) {
    const arrive = holdViews(files);
    await order(tab, ["Größe", "Name", "Größe"][round]!);
    return arrive;
  },
  async "Back shows the folder before"({ tab, round }) {
    if (round === 0)
      for (let level = 1; level <= DELAYS.length; level++) {
        await follow(tab, folder(level));
        await tab.waitForURL(`**/app/files/${folder(level)}*`);
        await settled(tab);
      }
    return () => tab.evaluate(() => history.back());
  },
  async "coming back: somebody has added a file above"({ tab, files, round }) {
    return () => {
      files.add(GARDEN, `AA ${9 - round}.txt`, 5);
      return comeBack(tab);
    };
  },
  async "coming back: somebody has removed this file"({ tab, files, point, key }) {
    const focused = () => tab.evaluate(() => document.activeElement?.getAttribute("href")?.match(/[0-9a-f-]{36}/)?.[0]);
    const id = (key ? await focused() : await under(tab, point))!;
    return () => {
      files.entries.delete(id);
      return comeBack(tab);
    };
  },
  async "an upload ends, and Stop goes away"({ tab, files, round }) {
    const wait = Promise.withResolvers<void>();
    files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
    // At the end of the list, far below what a key press starts from.
    await drop(tab, `Zz ${round}.txt`);
    await tab.getByText(`„Zz ${round}.txt“ wird hochgeladen`).waitFor();
    return wait.resolve;
  },
  async "the view changes"({ tab }) {
    const view = tab.getByRole("button", { name: /^Als (Kacheln|Liste) zeigen$/ });
    await view.focus();
    return () => view.press("Enter");
  },
};
/** The change that takes the row under the list away: there the press is meant for its button. */
const BELOW = "an upload ends, and Stop goes away";
/** What moves the focus by itself. */
const FOCUS = ["a slow folder opens", "Back shows the folder before", "coming back: somebody has removed this file", BELOW];

for (const [form, look, width] of FORMS)
  describe(`A press after a change, ${form} at ${width} px`, () => {
    const phone = width < 600;
    const run = async (name: string, key: boolean) => {
      const files = chain();
      const page = await openPresses(browser, files, look, width);
      const { tab, changed } = page;
      let { point } = page;
      const lines: string[] = [];
      try {
        for (const [round, delay] of DELAYS.entries()) {
          if (key) {
            await tab.locator('[data-scroll-preserve="files"]').evaluate((column) => column.scrollTo(0, 0));
            await settled(tab);
            await tab.evaluate(() => {
              const links = [...document.querySelectorAll<HTMLElement>('[data-scroll-preserve="files"] a[href*="/content"]')];
              links.filter((link) => link.getClientRects().length)[2 + 1]!.focus();
            });
            await settled(tab);
          }
          const happen = await changes[name]!({ tab, files, point, round, key });
          if (!key && name === BELOW) {
            const box = (await tab.locator('[data-slot="below"] button').filter({ visible: true }).last().boundingBox())!;
            point = [box.x + box.width / 2, box.y + box.height / 2];
            await tab.evaluate(([x, y]) => Object.assign(window.__point, { x, y }), point);
          }
          if (!phone && !key) await tab.mouse.move(...point);
          // With the wait after a press this is longer than a double click, so each press is one of its own.
          await Bun.sleep(400);
          const what = key ? "focus" : "place";
          changed.clear();
          const happened = happen();
          // What the press is for shows itself by the request it makes.
          const seen: { id: string; view: boolean }[] = [];
          const answer = files.before;
          files.before = (request) => {
            const [, id, view] = (request.method === "GET" && request.path.match(/^\/entries\/([0-9a-f-]{36})(\/view)?$/)) || [];
            if (id) seen.push({ id, view: view !== undefined });
            return answer(request);
          };
          await until(`${name}: the change`, () => changed.has(what));
          await Bun.sleep(delay);
          const act = () => (key ? tab.keyboard.press("Enter") : phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
          await act();
          await happened;
          const { at, on, button, since } = await tab.evaluate(() => window.__press);
          const stood = at - since[what];
          let hit = on[what]?.match(/[0-9a-f-]{36}/)?.[0];
          await Bun.sleep(150);
          // A folder counts when it is one of those in this list: the page reads its own folder again by itself.
          const list = files.entries.get(hit ?? "")?.parent;
          const pressed = () =>
            seen.filter(({ id, view }) => !view || (list && files.entries.get(id)?.parent === list)).map(({ id }) => id);
          let asked = pressed();
          lines.push(`${delay} ms: ${Math.round(stood)} ms after the change, ${asked.length ? "acts" : "nothing"}`);
          if (stood < STOOD_MS) expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [] });
          else if (asked.length) expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [hit!] });
          // The rows may have changed once more after that, or the machine was slow to show them. The next press counts.
          // On a phone the button of a row's menu stands where Stop stood: that one opens the menu.
          else if (hit && (key || !button)) {
            await Bun.sleep(600);
            await settled(tab);
            await stand(tab);
            hit = key ? hit : (await under(tab, point))!;
            await act();
            await until(`${name}: the next press`, () => pressed().length > 0);
            asked = pressed();
            expect({ name, delay, asked }).toEqual({ name, delay, asked: [hit] });
            lines.push("the next one acts");
          }
          files.before = answer;
          const opened = asked.find((id) => files.entries.get(id)?.size === null);
          if (opened) {
            await tab.waitForURL(`**/${opened}*`);
            await tab.evaluate(() => history.back());
            await until("the folder from before", () =>
              tab.evaluate((id) => !!document.querySelector(`:is(tbody, [role=listitem]) a[href*="${id}"]`), opened),
            );
            await settled(tab);
          }
        }
        console.info(`${form} ${width} ${key ? "key" : phone ? "finger" : "mouse"} | ${name} | ${lines.join(" | ")}`);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context.close();
      }
    };
    for (const name of Object.keys(changes)) test(`by ${phone ? "finger" : "mouse"}: ${name}`, () => run(name, false));
    for (const name of FOCUS) test(`by key: ${name}`, () => run(name, true));

    test("a place far down that comes only with the rest of the folder", async () => {
      const files = chain();
      for (let index = 0; index < 700; index++) files.add(folder(1), `Ende ${index}.txt`, 100, { id: idOf(0x50000 + index) });
      const { tab, context, changed, point, errors, downloads } = await openPresses(browser, files, look, width);
      const press = () => (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
      const lines: string[] = [];
      try {
        await follow(tab, folder(1));
        await tab.waitForURL(`**/app/files/${folder(1)}*`);
        await settled(tab);
        // Far below the first page. Tiles are drawn only as far as somebody has scrolled.
        const column = tab.locator('[data-scroll-preserve="files"]');
        await until("the end of the folder", async () => {
          await column.evaluate((area) => area.scrollTo(0, area.scrollHeight));
          await settled(tab);
          return (await column.locator(`a[href*="${idOf(0x50000 + 699)}"]`).count()) > 0;
        });
        await column.evaluate((area) => area.scrollTo(0, area.scrollHeight * 0.8));
        await settled(tab);
        const place = (await under(tab, point))!;
        if (!phone) await tab.mouse.move(...point);
        for (const [round, delay] of DELAYS.entries()) {
          await tab.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            history.back();
          });
          await tab.waitForURL(`**/app/files/${GARDEN}*`);
          await settled(tab);
          const rest = Promise.withResolvers<void>();
          let views = 0;
          files.before = ({ path }) => (path.endsWith("/view") && views++ > 0 ? rest.promise : undefined);
          await tab.evaluate(() => history.forward());
          await until("the rest is asked for", () => views > 1);
          await Bun.sleep(600);
          const asked: string[] = [];
          files.before = ({ method, path }) =>
            void (method === "GET" && /^\/entries\/[^/]+$/.test(path) && asked.push(path.split("/")[2]!));
          changed.clear();
          rest.resolve();
          // settled: the press comes right after the list has gone to its place
          await until("the place", () => changed.has("place"));
          await Bun.sleep(delay);
          await press();
          const { at, since } = await tab.evaluate(() => window.__press);
          const stood = at - since.place;
          await Bun.sleep(150);
          lines.push(`${delay} ms: ${Math.round(stood)} ms after the change, ${asked.length ? "acts" : "nothing"}`);
          if (stood < STOOD_MS) expect({ delay, stood, asked }).toEqual({ delay, stood, asked: [] });
          if (asked.length === 0) {
            await Bun.sleep(600);
            await stand(tab);
            await press();
            await until("the next press", () => asked.length > 0);
          }
          expect({ delay, asked }).toEqual({ delay, asked: [place] });
          // On a slow machine WebKit starts the download late, and then takes it for the end of the way back.
          await until("the download", () => downloads.length > round);
          await Bun.sleep(600);
        }
        console.info(`${form} ${width} ${phone ? "finger" : "mouse"} | the place comes with the rest | ${lines.join(" | ")}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
