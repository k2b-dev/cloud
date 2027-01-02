import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { browserName, settled } from "../../../../../../../packages/ui/test/browser";
import { open, panelViews, phone, wide } from "./AssistantV2.browser.test-fixture";
import { served, viewCode } from "./AssistantV2.served.test-fixture";
import { fixtureConversations } from "./assistant-v2.fixture";

// The views beside the chat (a Code project, the settings, the list of Code, a Project) load their code after the chat
// works. Until then the server's picture stands, and what a person types, sets, focuses and scrolls in it stays. Each test
// holds that code back or cuts it off, on the page the server drew and the islands of a production build.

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

test("a button pressed before a view's code is there does nothing, and works once the view stands", async () => {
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
        start.release();
        parts.release();
        await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
        await settled(h.page);
        expect(await context.getAttribute("aria-current")).toBeNull();
        expect(await h.page.locator(".gp-context").count()).toBe(0);
        await context.click();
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

const CHATS = /\/conversations\/page\?/;
const CONTEXT = /\/projects\/\w+\/context$/;
type PageProps = Parameters<ReturnType<typeof served>["document"]>[0];
type ProjectState = { chats?: NonNullable<PageProps["initialProjectChats"]>["items"]; files?: string[]; size?: number };
/**
 * A Project whose view waits for its code while the rest of the page works. The person sees `drawn`; `act` presses in it,
 * then a live update brings `later`, then the code comes.
 */
const waitingProject = async (
  size: typeof wide,
  drawn: ProjectState,
  act: (page: Page) => Promise<void>,
  later: ProjectState | null,
  look: (page: Page) => Promise<void>,
) => {
  const start = gate();
  const parts = gate();
  const code = served({ start: start.held, parts: parts.held });
  const contextOf = (paths: string[], size = 48_000) => ({
    projectId: "Prj03",
    knowledge: [],
    files: paths.map((path) => ({
      id: `file-${path}`,
      shortId: `file-${path}`,
      projectId: "Prj03",
      path,
      mediaType: "application/pdf",
      size,
      updatedAt: "2026-11-20T08:00:00.000Z",
    })),
    references: [],
    skills: { items: [], page: 1, hasNext: false },
  });
  const pageOf = (items: NonNullable<ProjectState["chats"]>) => ({ items, total: items.length, page: 1, perPage: 20, hasNext: false });
  const chats = drawn.chats ?? [];
  const files = drawn.files ?? ["Belege/Oktober.pdf"];
  const h = await open(size, "/app/assistant?project=Prj03", {
    served: {
      ...code,
      document: (props, url, head) =>
        code.document(
          {
            ...props,
            initialProjectChats: drawn.chats ? pageOf(chats) : props.initialProjectChats,
            initialProjectContext: contextOf(files),
          },
          url,
          head,
        ),
    },
  });
  try {
    const live = Promise.withResolvers<(domains: string[]) => void>();
    await h.page.routeWebSocket("**/api/ai/live*", (socket) => {
      socket.onMessage((raw) => {
        const { t, id, channel } = JSON.parse(String(raw));
        if (t !== "sub" || channel !== "user") return;
        socket.send(JSON.stringify({ t: "ready", id, cursor: "1" }));
        live.resolve((domains) =>
          socket.send(
            JSON.stringify({
              t: "event",
              id,
              cursor: "2",
              data: {
                type: "ai.invalidated",
                changeId: "0193b2f0-0000-7000-8000-000000000001",
                conversationId: null,
                projectId: "Prj03",
                domains,
                at: "2026-11-26T09:30:00.000Z",
              },
            }),
          ),
        );
      });
    });
    await h.page.route(CONTEXT, (route) => route.fulfill({ json: contextOf(later?.files ?? files, later?.size) }));
    if (later?.chats) await h.page.route(CHATS, (route) => route.fulfill({ json: pageOf(later.chats ?? []) }));
    start.release();
    await alive(h.page);
    await act(h.page);
    if (later) {
      const send = await live.promise;
      const read = h.page.waitForResponse(later.chats ? CHATS : CONTEXT);
      send([later.chats ? "conversation-list" : "project-context"]);
      await (await read).finished();
      // The page has taken the answer in before the view comes.
      await settled(h.page);
    }
    parts.release();
    await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
    await settled(h.page);
    await look(h.page);
    expect(h.errors).toEqual([]);
  } finally {
    start.release();
    parts.release();
    await h.context.close();
  }
};
/** What a Project shows with the focus: a chat's row, or a file by its path. */
const focusedIn = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    return (focused?.closest(".gp-side") ? focused.getAttribute("title") : focused?.closest(".gp-r")?.textContent) ?? null;
  });

test("in a Project the focus stays with its chat or file and never goes to another one of the same name", async () => {
  const conversation = fixtureConversations("usual")[0]!;
  const chat = (id: string, description: string) => ({ ...conversation, id, shortId: id, title: "Hallo", description, projectId: "Prj03" });
  const travel = chat("Hal001", "Reisekosten März");
  const reminder = chat("Hal002", "Mahnung Berger");
  const other = chat("Hal003", "Mahnung Berger");
  const focusMenu = (page: Page) =>
    page
      .locator(".gp-r", { hasText: "Mahnung Berger" })
      .getByRole("button", { name: /^Aktionen/ })
      .focus();
  for (const size of [wide, phone]) {
    // Sorted to the top.
    await waitingProject(size, { chats: [travel, reminder] }, focusMenu, { chats: [reminder, travel] }, async (page) =>
      expect(await focusedIn(page)).toContain("Mahnung Berger"),
    );
    // Gone, and another chat that says the same stands in its place.
    await waitingProject(size, { chats: [travel, reminder] }, focusMenu, { chats: [travel, other] }, async (page) =>
      expect(await focusedIn(page)).toBeNull(),
    );
  }
  /** The file in the side column that has the focus afterwards, of one that had it in the drawing. */
  const file = async (drawn: string[], path: string, later: string[], size?: number): Promise<string | null> => {
    const focused = Promise.withResolvers<string | null>();
    await waitingProject(
      wide,
      { files: drawn },
      (page) => page.locator(`.gp-side button[title="${path}"]`).focus(),
      { files: later, size },
      async (page) => {
        await page.locator(`.gp-side button[title="${later[0]}"]`, { hasText: size ? /50,8.KB/ : /46,9.KB/ }).waitFor();
        focused.resolve(await focusedIn(page));
      },
    );
    return focused.promise;
  };
  const [february, january] = ["Februar/Rechnung.pdf", "Januar/Rechnung.pdf"] as const;
  expect(await file([february, january], january, [january, february])).toBe(january);
  expect(await file(["Belege/Oktober.pdf"], "Belege/Oktober.pdf", ["Archiv/Oktober.pdf"])).toBeNull();
  // The same file, changed meanwhile.
  expect(await file(["Belege/Oktober.pdf"], "Belege/Oktober.pdf", ["Belege/Oktober.pdf"], 52_000)).toBe("Belege/Oktober.pdf");
}, 240_000);

test("the focus far down in a long list is there as the view comes, and what the person does next wins", async () => {
  const conversation = fixtureConversations("usual")[0]!;
  const chats = Array.from({ length: 60 }, (_, index) => {
    const id = `Hal1${String(index).padStart(2, "0")}`;
    return { ...conversation, id, shortId: id, title: `Chat ${index}`, description: `Vorgang ${index}`, projectId: "Prj03" };
  });
  /** What has the focus in the step in which the view comes; `next` takes it to the field of the message right then. */
  const swapped = (page: Page, next: boolean) =>
    page.evaluate((next) => {
      const view = document.querySelector('[data-cloud-chart-key="assistant-project"]');
      const at = window as unknown as { testFocus?: (string | null)[] };
      at.testFocus = [];
      new MutationObserver((_, observer) => {
        if (view?.isConnected) return;
        observer.disconnect();
        at.testFocus?.push(document.activeElement?.getAttribute("aria-label") ?? null);
        if (next) document.querySelector<HTMLElement>("main textarea")?.focus();
      }).observe(document.body, { childList: true, subtree: true });
    }, next);
  for (const size of [wide, phone])
    for (const next of [false, true]) {
      let name: string | null = null;
      await waitingProject(
        size,
        { chats },
        async (page) => {
          // The last row the server drew. The view draws it only once it stands at the same place.
          const last = page
            .locator(".gp-r")
            .getByRole("button", { name: /^Aktionen/ })
            .last();
          name = await last.getAttribute("aria-label");
          await last.focus();
          await swapped(page, next);
        },
        null,
        async (page) => {
          expect(await page.evaluate(() => (window as unknown as { testFocus?: (string | null)[] }).testFocus)).toEqual([name]);
          if (next) {
            await page.keyboard.type("Berger Mahnung ");
            expect(await page.locator("main textarea").first().inputValue()).toBe("Berger Mahnung ");
          } else expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(name);
          expect(await page.getByRole("menuitem").count()).toBe(0);
        },
      );
      expect(name).not.toBeNull();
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

test("every switch a person sets in the settings before their code comes stays, and a button pressed after it opens nothing", async () => {
  for (const size of [wide, phone])
    for (const moment of ["start", "parts"] as const)
      for (const activity of [false, true]) {
        const start = gate();
        const parts = gate();
        const h = await open(size, "/app/assistant?prefs=personalization", { served: served({ start: start.held, parts: parts.held }) });
        try {
          const switches = ["In Gustav-Chats verwenden", "Aus privaten Chats lernen"].map((name) =>
            h.page.getByRole("switch", { name, exact: true }),
          );
          const states = () => Promise.all(switches.map((entry) => entry.isChecked()));
          const colours = () =>
            h.page.locator("main .k2-switch").evaluateAll((marks) => marks.map((mark) => getComputedStyle(mark).backgroundColor));
          await switches[0]?.waitFor();
          if (moment === "parts") {
            start.release();
            await alive(h.page);
          }
          expect(await states()).toEqual([true, true]);
          // settled: the server's picture stands still.
          const on = await colours();
          for (const index of [0, 1]) await press(h.page.locator("main .k2-switch").nth(index), moment);
          expect(await states()).toEqual([false, false]);
          // settled: the code is held back, so the picture changes only what the browser itself does, and at once.
          expect((await colours()).map((colour, index) => colour === on[index])).toEqual([false, false]);
          if (activity) await press(h.page.getByRole("button", { name: "Lernaktivität" }), moment);
          start.release();
          parts.release();
          await drawing(h.page, "assistant-prefs").waitFor({ state: "detached" });
          await settled(h.page);
          const dialog = h.page.getByRole("dialog", { name: "Lernaktivität" });
          expect({ size: size.name, moment, activity, kept: await states(), dialogs: await dialog.count() }).toEqual({
            size: size.name,
            moment,
            activity,
            kept: [false, false],
            dialogs: 0,
          });
        } finally {
          start.release();
          parts.release();
          await h.context.close();
        }
      }
}, 240_000);

test("in the tables of Code the focus stays with its row", async () => {
  /** What the person does in the drawing of a view, and what the view shows then. */
  const inTable = async (
    size: typeof wide,
    address: string,
    view: string,
    act: (page: Page) => Promise<void>,
    look: (page: Page) => Promise<void>,
  ) => {
    const parts = gate();
    const h = await open(size, address, { served: served({ parts: parts.held }) });
    try {
      await alive(h.page);
      await drawing(h.page, view).waitFor({ state: "attached" });
      await act(h.page);
      parts.release();
      await drawing(h.page, view).waitFor({ state: "detached" });
      await settled(h.page);
      await look(h.page);
      expect(h.errors).toEqual([]);
    } finally {
      parts.release();
      await h.context.close();
    }
  };
  for (const size of [wide, phone])
    await inTable(
      size,
      `${CODE}?tab=routes`,
      "assistant-code-project",
      (page) => page.locator("tr", { hasText: "/zahlung" }).getByRole("button", { name: "URL kopieren" }).focus(),
      async (page) =>
        expect(
          await page.evaluate(() => [
            document.activeElement?.getAttribute("aria-label"),
            document.activeElement?.closest("tr")?.textContent,
          ]),
        ).toEqual([expect.stringContaining("URL kopieren"), expect.stringContaining("/zahlung")]),
    );
  const [list, runs] = ["tr a.cp-ttl", ".cp-rtable tr a"];
  const links = [
    ...[wide, phone].map((size) => ({ size, address: "/app/assistant?code=1", view: "assistant-apps", links: list, at: 1 })),
    ...panelViews.map((size) => ({ size, address: PANEL, view: "assistant-apps", links: list, at: 1 })),
    // A page of a Code, which the row draws once for a wide page and once for a narrow one.
    ...[wide, phone].map((size) => ({
      size,
      address: "/app/assistant?code=1",
      view: "assistant-apps",
      links: ".cp-pages a:visible",
      at: 0,
    })),
    // The last run of the drawing is far below the first picture: the person scrolled there.
    ...[wide, phone].flatMap((size) =>
      [1, -1].map((at) => ({ size, address: `${CODE}?tab=runs`, view: "assistant-code-project", links: runs, at })),
    ),
  ];
  for (const { size, address, view, links: selector, at } of links) {
    let href: string | null = null;
    await inTable(
      size,
      address,
      view,
      async (page) => {
        const link = page.locator(selector).nth(at);
        href = await link.getAttribute("href");
        await link.focus();
      },
      async (page) => {
        const focused = await page.evaluate(() => document.activeElement?.getAttribute("href") ?? null);
        expect({ size: size.name, address, at, focused }).toEqual({ size: size.name, address, at, focused: href });
      },
    );
    expect(href).not.toBeNull();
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

// Two loads can bring a view that failed: a press, and the one the page starts by itself once the chat works. Each test
// holds the other views' code back, so the page's own load comes to this view only when the test lets it.
const PROJECT = "/app/assistant?project=Prj03";

test("a press in a drawing whose code could not load tries again", async () => {
  let cut = true;
  const asked: string[] = [];
  const parts = gate();
  const h = await open(wide, PROJECT, { served: served({ asked, parts: parts.held, cut: (file) => cut && file === viewCode.project }) });
  try {
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor();
    const context = h.page.getByRole("navigation", { name: "Ansichten des Projekts" }).getByRole("button", { name: /^Kontext/ });
    // The page's own load comes first and fails too, so that only the press can still bring the code.
    const ahead = h.page.waitForEvent("requestfailed", (request) => request.url().endsWith(viewCode.project));
    parts.release();
    await ahead;
    expect(asked.filter((file) => file === viewCode.project)).toHaveLength(2);
    cut = false;
    await context.click();
    await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor({ state: "detached" });
    await context.click();
    await h.page.locator(".gp-context").waitFor();
  } finally {
    parts.release();
    await h.context.close();
  }
}, 60_000);

test("the notice about a view's code goes when the page loads it again by itself", async () => {
  let cut = true;
  const parts = gate();
  const h = await open(wide, PROJECT, { served: served({ parts: parts.held, cut: (file) => cut && file === viewCode.project }) });
  try {
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor();
    cut = false;
    parts.release();
    await drawing(h.page, "assistant-project").waitFor({ state: "detached" });
    await h.page.getByRole("button", { name: "Neu laden" }).waitFor({ state: "detached" });
  } finally {
    parts.release();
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
      // Pressed before its code, the button does nothing, also when the code is there.
      const create = h.page.getByRole("button", { name: "Anlegen" });
      await create.click();
      expect(moved(first, await picture(h.page))).toEqual([]);
      parts.release();
      await drawing(h.page, "assistant-apps").waitFor({ state: "detached" });
      await settled(h.page);
      expect(h.created()).toBe(0);
      await create.click();
      await h.page.locator("textarea").first().waitFor();
      expect(h.created()).toBe(1);
      expect(h.errors).toEqual([]);
    } finally {
      parts.release();
      await h.context.close();
    }
  }
}, 60_000);
