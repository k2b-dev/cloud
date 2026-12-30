import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { browserName, settled } from "../../../../../../../packages/ui/test/browser";
import { open, panelViews, phone, wide } from "./AssistantV2.browser.test-fixture";
import { served, viewCode } from "./AssistantV2.served.test-fixture";

// The views beside the chat (a Code project, the settings, the list of Code, a Project) load their code after the chat
// works. Until then the server's picture stands, and nothing a person does in it is lost. Each test holds that code back
// or cuts it off, on the page the server drew and the islands of a production build.

const CODE = "/app/assistant/code/c_woche1";
const views = [
  { name: "code project", address: CODE, view: "assistant-code-project" },
  { name: "runs of a Code", address: `${CODE}?tab=runs&run=1`, view: "assistant-code-project" },
  { name: "settings", address: "/app/assistant?prefs=personalization", view: "assistant-prefs" },
  { name: "list of Code", address: "/app/assistant?code=1", view: "assistant-apps" },
  { name: "Project", address: "/app/assistant?project=Prj03", view: "assistant-project" },
] as const;
const PANEL = "/app/assistant/panel?code=1";
const pictures = [
  ...[wide, phone].flatMap((size) => views.map((entry) => ({ size, ...entry }))),
  ...panelViews.map((size) => ({ size, name: "list of Code in the panel", address: PANEL, view: "assistant-apps" })),
];

const gate = () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
};
/** The island took over the server's markup: its props left the page. */
const alive = (page: Page) =>
  page.waitForFunction(() => {
    const islands = [...document.querySelectorAll("solid-island")];
    return islands.length > 0 && islands.every((island) => island.firstChild?.nodeType !== Node.COMMENT_NODE);
  });
/**
 * WebKit at times draws no frame while the page's first script still loads, and a press by Playwright waits for frames.
 * So a press before that script goes to the element itself there.
 */
const press = (target: Locator, moment: "start" | "parts") =>
  browserName === "webkit" && moment === "start" ? target.evaluate((element: HTMLElement) => element.click()) : target.click();
const drawing = (page: Page, view: string) => page.locator(`[data-cloud-chart-key="${view}"]`);

/** Every element of the picture with its words and its place, without the drawing's own wrapper and script. */
const picture = async (page: Page) => {
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  // Only what is in view: a long list draws its rows below that as they come near.
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main *, .cloud-panel-page *")]
      .filter((element) => !element.matches("cloud-chart-drawing, script, solid-island, style, option") && element.getClientRects().length)
      .filter((element) => element.getBoundingClientRect().bottom <= innerHeight)
      .map((element) => {
        const box = element.getBoundingClientRect();
        const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.nodeValue);
        if (element instanceof HTMLTextAreaElement) own.splice(0, own.length, element.value);
        return `${element.localName} ${[box.x, box.y, box.width, box.height].map(Math.round).join(" ")} ${own.join("").trim()}`;
      }),
  );
};

/** The same element with the same words in the same place; a whole pixel is the rounding of a place between two. */
const same = (one: string, other: string) => {
  const [left, right] = [one.split(" "), other.split(" ")];
  return (
    left.length === right.length &&
    left.every((word, at) => (at > 0 && at < 5 ? Math.abs(+word - +(right[at] ?? 0)) <= 1 : word === right[at]))
  );
};
/** What another picture shows elsewhere or in other words. */
const moved = (first: string[], next: string[]) => [
  ...first.filter((entry) => !next.some((other) => same(entry, other))).map((entry) => `- ${entry}`),
  ...next.filter((entry) => !first.some((other) => same(entry, other))).map((entry) => `+ ${entry}`),
];

test("the server's picture of each view stands until its code is there, and nothing moves when it comes", async () => {
  for (const { size, name, address, view } of pictures) {
    const start = gate();
    const parts = gate();
    const data = gate();
    const h = await open(size, address, { served: served({ start: start.held, parts: parts.held }) });
    try {
      // The page reads the memories, the Skills and the usage limits by itself, as it always did; the picture is from before that.
      await h.page.route(/\/api\/ai\/(memories|skills|quotas)(\?|$)/, async (route) => {
        await data.held;
        await route.fallback();
      });
      await drawing(h.page, view).waitFor({ state: "attached" });
      // In WebKit the island runs first (see `press`); the drawing is the server's until the view's code is there.
      if (browserName === "webkit") start.release();
      const first = await picture(h.page);
      start.release();
      await alive(h.page);
      const waiting = await picture(h.page);
      expect(await drawing(h.page, view).count()).toBe(1);
      parts.release();
      await drawing(h.page, view).waitFor({ state: "detached" });
      const after = await picture(h.page);
      expect({ name, size: size.name, waiting: moved(first, waiting), after: moved(first, after) }).toEqual({
        name,
        size: size.name,
        waiting: [],
        after: [],
      });
      expect(h.errors).toEqual([]);
    } finally {
      start.release();
      parts.release();
      data.release();
      await h.context.close();
    }
  }
}, 240_000);

test("a press before a view's code is there takes effect when it comes, once", async () => {
  // Before any code of the page runs, and while only the view's own code is missing.
  for (const size of [wide, phone])
    for (const moment of ["start", "parts"] as const) {
      const start = gate();
      const parts = gate();
      const h = await open(size, "/app/assistant?project=Prj03", { served: served({ start: start.held, parts: parts.held }) });
      try {
        const context = h.page.getByRole("navigation", { name: "Ansichten des Projekts" }).getByRole("button", { name: /^Kontext/ });
        await context.waitFor();
        if (moment === "parts") {
          start.release();
          await alive(h.page);
        }
        await press(context, moment);
        await press(context, moment);
        expect(await context.getAttribute("aria-current")).toBeNull();
        start.release();
        parts.release();
        await h.page.locator('.gp-tabs button[aria-current="page"]', { hasText: "Kontext" }).waitFor();
        await h.page.locator(".gp-context").waitFor();
        expect(h.errors).toEqual([]);
      } finally {
        start.release();
        parts.release();
        await h.context.close();
      }
    }
}, 120_000);

test("in a Project the last of several presses wins, also when a live update changes the count of its tab meanwhile", async () => {
  for (const size of [wide, phone])
    for (const update of [false, true]) {
      const start = gate();
      const parts = gate();
      const h = await open(size, "/app/assistant?project=Prj03", { served: served({ start: start.held, parts: parts.held }) });
      try {
        const live = Promise.withResolvers<() => void>();
        await h.page.routeWebSocket("**/api/ai/live*", (socket) => {
          socket.onMessage((raw) => {
            const { t, id, channel } = JSON.parse(String(raw));
            if (t !== "sub" || channel !== "user") return;
            const data = {
              type: "ai.invalidated",
              changeId: "0193b2f0-0000-7000-8000-000000000001",
              conversationId: null,
              projectId: "Prj03",
              domains: ["project-context"],
              at: "2026-11-26T09:30:00.000Z",
            };
            socket.send(JSON.stringify({ t: "ready", id, cursor: "1" }));
            live.resolve(() => socket.send(JSON.stringify({ t: "event", id, cursor: "2", data })));
          });
        });
        const file = (index: number) => ({
          id: `fi${index}`,
          shortId: `fi${index}`,
          projectId: "Prj03",
          path: `Belege/${index}.pdf`,
          mediaType: "application/pdf",
          size: 48_000,
          updatedAt: "2026-11-20T08:00:00.000Z",
        });
        await h.page.route("**/api/assistant/workspace/projects/*/context", (route) =>
          route.fulfill({
            json: {
              projectId: "Prj03",
              knowledge: [],
              files: [1, 2, 3, 4, 5].map(file),
              references: [],
              skills: { items: [], page: 1, hasNext: false },
            },
          }),
        );
        const tabs = h.page.getByRole("navigation", { name: "Ansichten des Projekts" });
        const context = tabs.getByRole("button", { name: /^Kontext/ });
        await tabs.getByRole("button", { name: "Kontext 4", exact: true }).waitFor();
        start.release();
        await alive(h.page);
        await context.click();
        await tabs.getByRole("button", { name: /^Chats/ }).click();
        await context.click();
        if (update) {
          const send = await live.promise;
          const read = h.page.waitForResponse("**/api/assistant/workspace/projects/*/context");
          send();
          await (await read).finished();
        }
        parts.release();
        await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
        await tabs.getByRole("button", { name: update ? "Kontext 5" : "Kontext 4", exact: true }).waitFor();
        await h.page.locator(".gp-context").waitFor();
        expect(await context.getAttribute("aria-current")).toBe("page");
        expect(h.errors).toEqual([]);
      } finally {
        start.release();
        parts.release();
        await h.context.close();
      }
    }
}, 120_000);

test("what a person typed, chose and scrolled in the settings before their code came stays, with the caret", async () => {
  for (const size of [wide, phone])
    for (const moment of ["start", "parts"] as const) {
      const start = gate();
      const parts = gate();
      const h = await open(size, "/app/assistant?prefs=personalization", { served: served({ start: start.held, parts: parts.held }) });
      try {
        const name = h.page.getByRole("textbox", { name: "So nennt dich Gustav" });
        const role = h.page.locator("main textarea").first();
        const learning = h.page.locator('main input[type="checkbox"]').last();
        await role.waitFor();
        if (moment === "parts") {
          start.release();
          await alive(h.page);
        }
        const learned = await learning.isChecked();
        await press(h.page.locator("main .k2-switch").last(), moment);
        await name.fill("Mira S.");
        await role.fill("Steinmetzin aus Ulm");
        await role.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(5, 5));
        // settled: the code is held back, so the server's picture stands still.
        const scrolled = await role.evaluate((field) => {
          for (let area = field.parentElement; area; area = area.parentElement)
            if (area.scrollHeight > area.clientHeight + 60 && getComputedStyle(area).overflowY !== "visible") {
              area.scrollTop = 40;
              area.setAttribute("data-test-scrolled", "");
              return area.scrollTop;
            }
          return 0;
        });
        start.release();
        parts.release();
        await drawing(h.page, "assistant-prefs").waitFor({ state: "detached" });
        await settled(h.page);
        // Once more typed at the caret: the field is the live one and the person never noticed.
        await h.page.keyboard.type("X");
        expect({
          size: size.name,
          moment,
          name: await name.inputValue(),
          role: await role.inputValue(),
          learning: await learning.isChecked(),
          scrolled: await role.evaluate((field) => {
            for (let area = field.parentElement; area; area = area.parentElement) if (area.scrollTop > 0) return area.scrollTop;
            return 0;
          }),
        }).toEqual({ size: size.name, moment, name: "Mira S.", role: "SteinXmetzin aus Ulm", learning: !learned, scrolled });
        // The form knows about it: the bar offers to save.
        await h.page.getByRole("button", { name: "Speichern" }).first().waitFor();
        expect(h.errors).toEqual([]);
      } finally {
        start.release();
        parts.release();
        await h.context.close();
      }
    }
}, 120_000);

test("a view whose code cannot load says so, and the next press loads it; the chat and its message stay", async () => {
  let cut = true;
  const h = await open(wide, "/app/assistant", { served: served({ cut: (file) => cut && file === viewCode.apps }) });
  try {
    await alive(h.page);
    const message = h.page.locator("textarea").first();
    await message.fill("Noch nicht gesendet");
    const code = h.page.locator('a[href*="code=1"]').first();
    await code.click();
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor();
    await h.page.getByText(/^Konnte nicht geladen werden\. Lade die Seite neu/).waitFor();
    cut = false;
    await h.page.locator("main, .cloud-panel-page").getByRole("button", { name: "Erneut versuchen" }).click();
    await h.page.locator(".cp-bar").waitFor();
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor({ state: "detached" });
    await h.page.goBack();
    await message.waitFor();
    expect(await message.inputValue()).toBe("Noch nicht gesendet");
  } finally {
    await h.context.close();
  }
}, 60_000);

test("a press in a drawing whose code could not load tries again and then takes effect", async () => {
  let cut = true;
  const h = await open(wide, "/app/assistant?project=Prj03", { served: served({ cut: (file) => cut && file === viewCode.project }) });
  try {
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor();
    const context = h.page.getByRole("navigation", { name: "Ansichten des Projekts" }).getByRole("button", { name: /^Kontext/ });
    cut = false;
    await context.click();
    await h.page.locator(".gp-context").waitFor();
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor({ state: "detached" });
  } finally {
    await h.context.close();
  }
}, 60_000);

test("the views load by themselves once the chat works, one after the other, and a press then waits for nothing", async () => {
  const asked: string[] = [];
  const parts = gate();
  const h = await open(wide, "/app/assistant", { served: served({ asked, parts: parts.held }) });
  try {
    await alive(h.page);
    const last = h.page.waitForResponse((response) => response.url().endsWith(viewCode.project));
    parts.release();
    await (await last).finished();
    const views: string[] = Object.values(viewCode);
    expect(asked.filter((file) => views.includes(file))).toEqual(views);
    const before = asked.length;
    await h.page.locator('a[href*="code=1"]').first().click();
    await h.page.locator(".cp-bar").waitFor();
    expect(asked.slice(before).filter((file) => views.includes(file))).toEqual([]);
  } finally {
    parts.release();
    await h.context.close();
  }
}, 60_000);

test("Back to a view whose code is still missing shows its place and then the view", async () => {
  for (const size of [wide, phone]) {
    const parts = gate();
    const h = await open(size, "/app/assistant?project=Prj03", { served: served({ parts: parts.held }) });
    try {
      await alive(h.page);
      const context = h.page.getByRole("navigation", { name: "Ansichten des Projekts" }).getByRole("button", { name: /^Kontext/ });
      await context.waitFor();
      await h.page.evaluate(() => {
        // The way every link of the page takes, without a menu of the phone in between.
        const link = document.querySelector<HTMLAnchorElement>('a[href*="code=1"], a[href*="conversation="]');
        if (!link) throw new Error("No link to another view");
        link.click();
      });
      await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
      await h.page.goBack();
      parts.release();
      await context.click();
      await h.page.locator(".gp-context").waitFor();
      expect(h.errors).toEqual([]);
    } finally {
      parts.release();
      await h.context.close();
    }
  }
}, 60_000);

test("the panel's list of Code stands from the server and works when its code is there", async () => {
  for (const size of panelViews) {
    const parts = gate();
    const h = await open(size, PANEL, { served: served({ parts: parts.held }) });
    try {
      await alive(h.page);
      const first = await picture(h.page);
      // Pressed before its code: it starts a chat once, when the code is there.
      await h.page.getByRole("button", { name: "Anlegen" }).click();
      expect(h.created()).toBe(0);
      expect(moved(first, await picture(h.page))).toEqual([]);
      parts.release();
      await h.page.locator("textarea").first().waitFor();
      expect(h.created()).toBe(1);
      expect(h.errors).toEqual([]);
    } finally {
      parts.release();
      await h.context.close();
    }
  }
}, 60_000);
