import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { browserName, launchHookMs, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, type View, wide } from "../../../../../test/v2-screen-browser";
import { spaceScreenProps } from "./space-screen.fixture";

// A person leaves an open item with the cursor still in a text they changed, by every way there is, while the server
// takes its time. The page comes from a server of its own, because only a real request can outlive its page.

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

/** Keeps a picture under SPACES_SCREENSHOTS (a path from the repository root) when it is set. */
const shoot = async (tab: Page, name: string) => {
  if (process.env.SPACES_SCREENSHOTS)
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};

const PANE = '[data-k2-part="Pane"][data-detail]';
const LIST = "/app/spaces/Space1?view=list";
const ITEM = `${LIST}&item=Item05`;
const OTHER_APP = "/app/other";
const at = "2026-10-01T09:00:00.000Z";

type Text = "title" | "description" | "subtask";
const texts: Text[] = ["title", "description", "subtask"];
const field = (tab: Page, text: Text) =>
  text === "title"
    ? tab.locator(`${PANE} .it-h1-edit`)
    : text === "description"
      ? tab.locator(`${PANE} .it-desc [role="textbox"]`)
      : tab.locator(`${PANE} .it-crow textarea`).first();

/** One item on a server that needs `slow` ms for a save, and gives a save up when the browser cancels it. */
const openSpace = async (view: View) => {
  const props = spaceScreenProps(`${ITEM}&description`);
  const detail = props.state.selectedItemDetail!;
  detail.checklist = [{ id: "Chk001", label: "Shelf B, top row", completed: false, createdAt: at, updatedAt: at }];
  const server = { slow: 300, saves: [] as Record<string, unknown>[], cancelled: 0, refuse: 0 };
  const stored = (text: Text) => (text === "subtask" ? detail.checklist[0]!.label : detail.item[text]);
  const path = "/api/spaces/Space1/items/Item05";
  const save = async (url: URL, request: Request) => {
    const body: Record<string, unknown> = await request.json();
    await Bun.sleep(server.slow);
    if (request.signal.aborted) {
      server.cancelled++;
      return new Response(null, { status: 499 });
    }
    server.saves.push(body);
    if (server.refuse) return Response.json({ message: "Spaces is unavailable" }, { status: server.refuse });
    if (url.pathname === `${path}/checklist/Chk001`) {
      detail.checklist = [{ ...detail.checklist[0]!, label: String(body.label) }];
      return Response.json(detail.checklist[0]);
    }
    for (const [text, code] of [
      ["title", "TITLE_CONFLICT"],
      ["description", "DESCRIPTION_CONFLICT"],
    ] as const) {
      const expected = body[text === "title" ? "expectedTitle" : "expectedDescription"];
      if (expected !== undefined && expected !== detail.item[text]) return Response.json({ code, message: "Changed" }, { status: 409 });
    }
    detail.item = { ...detail.item, ...body };
    return Response.json(detail.item);
  };
  let answered = Promise.withResolvers<true>();
  const served = screen.serve(async (url, request) => {
    if (url.pathname === OTHER_APP)
      return new Response("<!doctype html><title>Other</title><h1>Other app</h1>", { headers: { "content-type": "text/html" } });
    if (url.pathname === `${path}/detail`) return Response.json(detail);
    if (url.pathname === "/api/spaces/workspace/view")
      return Response.json({ kind: "list", currentView: "list", itemsResult: props.state.itemsResult });
    if (url.pathname.endsWith("/activity")) return Response.json({ data: [], nextCursor: null });
    if (url.pathname.endsWith("/wormholes")) return Response.json([]);
    if (request.method !== "PATCH") return undefined;
    const answer = await save(url, request);
    answered.resolve(true);
    answered = Promise.withResolvers();
    return answer;
  });
  /** Waits for saves until `read` gives `wanted`, or none comes for ten seconds; says what it gives then. */
  const arrives = async <Value>(read: () => Value, wanted: Value) => {
    while (read() !== wanted && (await Promise.race([answered.promise, Bun.sleep(10_000)])));
    return read();
  };
  const context = await screen.newContext(view);
  /** A tab that came from another app to the list. */
  const openList = async () => {
    const tab = await context.newPage();
    tab.setDefaultTimeout(10_000);
    const errors = pageErrors(tab);
    await tab.goto(`${served.origin}${OTHER_APP}`);
    await tab.goto(`${served.origin}${LIST}`);
    await tab.waitForSelector('body[data-ready="true"]');
    return { tab, errors };
  };
  /** The same tab with the item open. */
  const openItem = async () => {
    const { tab, errors } = await openList();
    await tab.getByRole("link", { name: /^Count stock on shelf B/ }).click();
    await field(tab, "title").waitFor();
    await settled(tab);
    return { tab, errors };
  };
  const stop = async () => {
    await context.close();
    served.stop();
  };
  return { openItem, openList, stop, server, stored, arrives, detail };
};
/** Writes `words` over the text and leaves the cursor in it. */
const write = async (tab: Page, text: Text, words: string) => {
  await field(tab, text).click();
  if (text === "description") await tab.locator(`${PANE} .it-desc .cm-content`).waitFor();
  await tab.keyboard.press("ControlOrMeta+A");
  await tab.keyboard.type(words);
};
/** The link of the shell to another app, as a plain link beside the island. */
const addShellLink = (tab: Page) =>
  tab.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.id = "other-app";
    link.textContent = "Other app";
    link.style.cssText = "position:fixed;left:0;bottom:0;z-index:9999;padding:12px;background:#fff";
    document.body.append(link);
  }, OTHER_APP);
/** Presses the link and holds it for `held` ms. */
const pressLink = async (tab: Page, held: number) => {
  await tab.locator("#other-app").hover();
  await tab.mouse.down();
  if (held) await Bun.sleep(held);
  await tab.mouse.up();
};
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

type Way = (tab: Page) => Promise<unknown>;
const closeTab: Way = async (tab) => {
  // With "runBeforeUnload" Playwright's WebKit leaves the tab open.
  await tab.close({ runBeforeUnload: browserName !== "webkit" });
};
const ways: [string, Way[]][] = [
  ["a link to another app pressed for 0, 50 and 100 ms", [0, 50, 100].map((held) => (tab: Page) => pressLink(tab, held))],
  ["the browser's way back to another app", [(tab) => tab.evaluate(() => void setTimeout(() => history.go(-2)))]],
  ["a reload", [(tab) => tab.evaluate(() => void setTimeout(() => location.reload()))]],
  ["closing the tab", [closeTab]],
];
for (const text of texts)
  for (const [way, tries] of ways)
    test(`a changed ${text} is stored after ${way}`, async () => {
      const { openItem, stop, server, stored, arrives } = await openSpace(wide);
      const got: unknown[] = [];
      const words = tries.map((_, index) => `Written and left ${index + 1}`);
      try {
        for (const [index, go] of tries.entries()) {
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

const notice = (tab: Page, text: Text) =>
  tab.locator(text === "title" ? `${PANE} .it-dhead [data-k2-part="Notice"]` : `${PANE} .it-desc [data-k2-part="Notice"]`);
const toast = (tab: Page) => tab.locator(".k2-toast");

const refusals: [string, "title" | "description", Way][] = [
  ["a link to another app", "title", (tab) => pressLink(tab, 0)],
  ["closing the tab", "description", closeTab],
];
for (const [way, text, go] of refusals)
  test(`a ${text} that the server refused after ${way} is told on the next Space page, and waits there`, async () => {
    const { openItem, openList, stop, server, stored, detail, arrives } = await openSpace(wide);
    try {
      const { tab } = await openItem();
      await addShellLink(tab);
      await write(tab, text, "Written and left");
      detail.item = { ...detail.item, [text]: "Someone else was faster" };
      await go(tab);
      await arrives(() => server.saves.length, 1);
      await tab.close();

      const { tab: next, errors } = await openList();
      await toast(next).getByText(`was not saved: Someone changed the ${text}.`).waitFor();
      await settled(next);
      await shoot(next, `spaces-left-${text}-toast.png`);
      await toast(next).getByRole("link", { name: "Open" }).click();
      await notice(next, text).getByText(`Someone changed the ${text} to “Someone else was faster”.`).waitFor();
      expect((await field(next, text).textContent())?.trim()).toBe("Written and left");
      await toast(next).waitFor({ state: "detached" });
      await settled(next);
      await shoot(next, `spaces-left-${text}-notice.png`);
      // The person decides; nothing was replaced behind their back.
      expect(stored(text)).toBe("Someone else was faster");
      await notice(next, text).getByRole("button", { name: "Retry" }).click();
      await notice(next, text).waitFor({ state: "detached" });
      expect(stored(text)).toBe("Written and left");
      await next.reload();
      await next.waitForSelector('body[data-ready="true"]');
      await settled(next);
      expect(await next.evaluate(() => Object.keys(localStorage))).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await stop();
    }
  }, 60_000);

test("a text that was discarded after a refused save on leaving is not told again", async () => {
  const { openItem, stop, server, detail, arrives } = await openSpace(wide);
  try {
    const { tab } = await openItem();
    await addShellLink(tab);
    await write(tab, "title", "Written and left");
    detail.item = { ...detail.item, title: "Someone else was faster" };
    await pressLink(tab, 0);
    await arrives(() => server.saves.length, 1);
    // The item is open already when its text comes back: the notice says it, and no toast repeats it.
    await tab.goBack();
    await notice(tab, "title").getByText("Someone changed the title to “Someone else was faster”.").waitFor();
    expect(await toast(tab).count()).toBe(0);
    await notice(tab, "title").getByRole("button", { name: "Discard" }).click();
    await notice(tab, "title").waitFor({ state: "detached" });
    expect(await field(tab, "title").textContent()).toBe("Someone else was faster");
    expect(await tab.evaluate(() => Object.keys(localStorage))).toEqual([]);
    expect(server.saves.length).toBe(1);
  } finally {
    await stop();
  }
}, 60_000);

test("a save that is still on its way when the person is back is not called lost", async () => {
  const { openItem, stop, server, stored, arrives } = await openSpace(wide);
  try {
    server.slow = 1500;
    const { tab, errors } = await openItem();
    await write(tab, "title", "Written and left");
    await tab.reload();
    await tab.waitForSelector('body[data-ready="true"]');
    await arrives(() => stored("title"), "Written and left");
    expect(stored("title")).toBe("Written and left");
    // The second look, ten seconds after the first, finds the text saved.
    await tab.waitForFunction(() => localStorage.length === 0, undefined, { timeout: 15_000 });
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
