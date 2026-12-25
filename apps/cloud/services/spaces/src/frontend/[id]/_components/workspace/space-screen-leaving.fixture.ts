import { test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { browserName, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, pinDate, type View } from "../../../../../test/v2-screen-browser";
import { SPACE_NOW, spaceScreenProps } from "./space-screen.fixture";

// What the tests share in which a person leaves an open item with the cursor still in a text they changed. The page
// comes from a server of its own, because only a real request can outlive its page.
//
// | Field | Save before it | Way out | Server | Then | Test file |
// | --- | --- | --- | --- | --- | --- |
// | title, description, subtask | none | every way | takes it | stored once | leaving |
// | subtask | still running | every way | takes both | the last words are stored | leaving-twice |
// | title, description | still running | every way | takes it | stored; nobody can type before it ends | leaving-twice |
// | title, description, subtask | none | link | fails | told, waits, Retry | left-texts |
// | title, description, subtask | none | every way that ends the page | refuses it, someone was faster | the same | left-texts |
// | title, description, subtask | none | link | takes it, then it is set back | the same | left-texts |
// | title, description, subtask | none | reload | takes it, then it changes again | the same | left-texts |
// | title, description, subtask | none | link | fails, then the item is gone or closed to the person | told once | left-texts |
// | title | none | reload | takes it late | no word, the item has the text | left-texts |
// | title | refused while the page was there | link | - | "was not saved" | left-texts |

export const PANE = '[data-k2-part="Pane"][data-detail]';
const LIST = "/app/spaces/Space1?view=list";
const ITEM = `${LIST}&item=Item05`;
const OTHER_APP = "/app/other";
const at = "2026-10-01T09:00:00.000Z";
/** When a person leaves, and a minute later, when no save is still on its way. */
export const LEFT_AT = Date.parse(SPACE_NOW);
export const LATER = LEFT_AT + 60_000;

export type Text = "title" | "description" | "subtask";
export const texts: Text[] = ["title", "description", "subtask"];
/**
 * One test that does the same with each text at the same time, each in a browser context and on a server of its own.
 * Every one runs to its end, so none leaves its context behind, and a failure names its text.
 */
export const testTexts = <Name extends Text>(name: string, names: readonly Name[], run: (text: Name) => Promise<void>) =>
  test(name, async () => {
    const ends = await Promise.allSettled(names.map(run));
    const failed = ends.flatMap((end, index) =>
      end.status === "rejected" ? [new Error(`${names[index]}: ${end.reason}`, { cause: end.reason })] : [],
    );
    if (failed.length > 0) throw new AggregateError(failed, failed.map((error) => error.message).join("\n"));
  }, 60_000);
export const field = (tab: Page, text: Text) =>
  text === "title"
    ? tab.locator(`${PANE} .it-h1-edit`)
    : text === "description"
      ? tab.locator(`${PANE} .it-desc [role="textbox"]`)
      : tab.locator(`${PANE} .it-crow textarea`).first();

/** The browser of a test file, which starts and stops it in its own hooks. */
export const createLeavingBrowser = () => {
  const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
  /** One item on a server that needs `slow` ms for a save, and gives a save up when the browser cancels it. */
  const openSpace = async (view: View) => {
    const props = spaceScreenProps(`${ITEM}&description`);
    const detail = props.state.selectedItemDetail!;
    detail.checklist = [{ id: "Chk001", label: "Shelf B, top row", completed: false, createdAt: at, updatedAt: at }];
    const server = { slow: 300, saves: [] as Record<string, unknown>[], cancelled: 0, refuse: 0, closed: 0 };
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
      if (url.pathname === `${path}/detail`)
        return server.closed
          ? Response.json({ message: server.closed === 404 ? "Item not found" : "Access denied" }, { status: server.closed })
          : Response.json(detail);
      if (url.pathname === `${path}/comments/page`) return Response.json(detail.comments);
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
    const openList = async (now = LEFT_AT) => {
      const tab = await context.newPage();
      await pinDate(tab, now);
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
  return { start: screen.start, stop: screen.stop, openSpace };
};

/** Writes `words` over the text and leaves the cursor in it. */
export const write = async (tab: Page, text: Text, words: string) => {
  await field(tab, text).click();
  if (text === "description") await tab.locator(`${PANE} .it-desc .cm-content`).waitFor();
  await tab.keyboard.press("ControlOrMeta+A");
  await tab.keyboard.type(words);
};
/** The link of the shell to another app, as a plain link beside the island. */
export const addShellLink = (tab: Page) =>
  tab.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.id = "other-app";
    link.textContent = "Other app";
    link.style.cssText = "position:fixed;left:0;bottom:0;z-index:9999;padding:12px;background:#fff";
    document.body.append(link);
  }, OTHER_APP);
/** Presses the link and holds it for `held` ms. */
export const pressLink = async (tab: Page, held: number) => {
  await tab.locator("#other-app").hover();
  await tab.mouse.down();
  if (held) await Bun.sleep(held);
  await tab.mouse.up();
};

export type Way = (tab: Page) => Promise<unknown>;
export const ways = {
  "a link to another app": (tab) => pressLink(tab, 0),
  "the browser's way back to another app": (tab) => tab.evaluate(() => void setTimeout(() => history.go(-2))),
  "a reload": (tab) => tab.evaluate(() => void setTimeout(() => location.reload())),
  // With "runBeforeUnload" Playwright's WebKit leaves the tab open.
  "closing the tab": (tab) => tab.close({ runBeforeUnload: browserName !== "webkit" }),
} satisfies Record<string, Way>;
