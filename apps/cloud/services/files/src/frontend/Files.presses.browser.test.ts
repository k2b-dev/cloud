import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { chain, DELAYS, FORMS, FRAME_MS, folder, follow, openPresses, STOOD_MS, under, until } from "./files-presses.fixture";
import { GARDEN } from "./files-scenes.fixture";
import type { FakeFiles } from "./files-server.fixture";
import { prepareShell } from "./files-shell.fixture";

// A press counts only for something that has stood at its place, or had the focus, for 300 ms. Each way in which the
// rows can change, against a press right after the change, 200 ms and 400 ms later: by mouse, finger and key.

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
const drop = (tab: Page, name: string) =>
  tab.evaluate((fileName) => {
    const data = new DataTransfer();
    data.items.add(new File(["text"], fileName));
    for (const type of ["dragenter", "dragover", "drop"])
      document
        .querySelector("[data-k2-workspace]")!
        .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  }, name);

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
  async "somebody else adds a file above"({ files, round }) {
    return () => {
      files.add(GARDEN, `AA ${9 - round}.txt`, 5);
      files.tell(GARDEN);
    };
  },
  async "somebody else removes this file"({ tab, files, point, key }) {
    const focused = () => tab.evaluate(() => document.activeElement?.getAttribute("href")?.match(/[0-9a-f-]{36}/)?.[0]);
    const id = (key ? await focused() : await under(tab, point))!;
    return () => {
      files.entries.delete(id);
      files.tell(GARDEN);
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
  async "a failure goes away with its Retry"({ tab, files }) {
    files.before = ({ path }) => (path.endsWith("/view") ? "offline" : undefined);
    files.tell(GARDEN);
    await tab.locator('[data-slot="below"]').waitFor();
    return () => {
      files.before = () => {};
      files.tell(GARDEN);
    };
  },
  async "the view changes"({ tab }) {
    const view = tab.getByRole("button", { name: /^Als (Kacheln|Liste) zeigen$/ });
    await view.focus();
    return () => view.press("Enter");
  },
};
/** The changes that take the row under the list away: there the press is meant for its button. */
const BELOW = ["an upload ends, and Stop goes away", "a failure goes away with its Retry"];
/** What moves the focus by itself. */
const FOCUS = [
  "a slow folder opens",
  "Back shows the folder before",
  "somebody else removes this file",
  "an upload ends, and Stop goes away",
];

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
          if (!key && BELOW.includes(name)) {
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
          if (key) await tab.keyboard.press("Enter");
          else if (phone) await tab.touchscreen.tap(...point);
          else await tab.mouse.click(...point);
          await happened;
          const { at, on, button, since, noted } = await tab.evaluate(() => window.__press);
          const stood = at - since[what];
          const hit = on[what]?.match(/[0-9a-f-]{36}/)?.[0];
          await Bun.sleep(150);
          // A folder counts when it is one of those in this list: the page reads its own folder again by itself.
          const list = files.entries.get(hit ?? "")?.parent;
          const asked = seen.filter(({ id, view }) => !view || (list && files.entries.get(id)?.parent === list)).map(({ id }) => id);
          lines.push(`${delay} ms: ${Math.round(stood)} ms after the change, ${asked.length ? "acts" : "nothing"}`);
          if (stood < STOOD_MS) expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [] });
          // On a phone the button of a row's menu stands where Stop stood: that one opens the menu.
          else if (at - noted[what] > STOOD_MS + FRAME_MS && hit && (key || !button))
            expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [hit] });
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
  });
