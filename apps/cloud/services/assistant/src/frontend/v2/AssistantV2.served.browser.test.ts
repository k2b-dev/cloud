import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { browserName, settled } from "../../../../../../../packages/ui/test/browser";
import { open, panelViews, phone, until, wide } from "./AssistantV2.browser.test-fixture";
import { served, viewCode } from "./AssistantV2.served.test-fixture";
import { fixtureConversations } from "./assistant-v2.fixture";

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
const projectTab = (page: Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Ansichten des Projekts" }).getByRole("button", { name, exact: true });

test("in a Project the last press wins, whatever was pressed before it and whatever a live update changed", async () => {
  for (const size of [wide, phone]) {
    const tabs = async (page: Page) => {
      for (const name of [/^Kontext/, /^Chats/, /^Kontext/]) await projectTab(page, name).click();
    };
    for (const later of [null, { files: ["Belege/Oktober.pdf", "Belege/November.pdf"] }])
      await waitingProject(size, {}, tabs, later, async (page) => {
        await page.locator(".gp-context").waitFor();
        expect(await projectTab(page, later ? "Kontext 2" : "Kontext 1").getAttribute("aria-current")).toBe("page");
      });
    // The tab would take the list with the menu away.
    for (const first of [/^Kontext/, /^Einstellungen/])
      await waitingProject(
        size,
        {},
        async (page) => {
          await projectTab(page, first).click();
          await page
            .locator(".gp-r", { hasText: "Rechnung 2026-118 prüfen" })
            .getByRole("button", { name: /^Aktionen/ })
            .click();
        },
        null,
        async (page) => {
          await page.getByRole("menuitem", { name: "Rechnung 2026-118 prüfen bearbeiten" }).waitFor();
          expect(await projectTab(page, /^Chats/).getAttribute("aria-current")).toBe("page");
        },
      );
  }
}, 240_000);

test("in a Project a press never goes to another chat or file of the same name", async () => {
  const conversation = fixtureConversations("usual")[0]!;
  const chat = (id: string, description: string) => ({ ...conversation, id, shortId: id, title: "Hallo", description, projectId: "Prj03" });
  const travel = chat("Hal001", "Reisekosten März");
  const reminder = chat("Hal002", "Mahnung Berger");
  const other = chat("Hal003", "Mahnung Berger");
  const menu = (page: Page) => page.locator(".gp-r", { hasText: "Mahnung Berger" }).getByRole("button", { name: /^Aktionen/ });
  for (const size of [wide, phone]) {
    // Sorted to the top: its own menu opens, and its place says so.
    await waitingProject(
      size,
      { chats: [travel, reminder] },
      (page) => menu(page).click(),
      { chats: [reminder, travel] },
      async (page) => {
        await page.getByRole("menuitem", { name: "Hallo bearbeiten" }).waitFor();
        expect(await menu(page).getAttribute("aria-expanded")).toBe("true");
        expect(await page.locator('.gp-r [aria-expanded="true"]').count()).toBe(1);
      },
    );
    // Gone, and another chat that says the same stands in its place.
    await waitingProject(
      size,
      { chats: [travel, reminder] },
      (page) => menu(page).click(),
      { chats: [travel, other] },
      async (page) => {
        await menu(page).waitFor();
        expect(await page.locator('.gp-r [aria-expanded="true"]').count()).toBe(0);
      },
    );
  }
  // Far down in a long list, where the view draws a row only after it scrolled there again.
  const many = Array.from({ length: 60 }, (_, index) => ({
    ...chat(`Hal1${String(index).padStart(2, "0")}`, `Vorgang ${index}`),
    title: `Chat ${index}`,
  }));
  for (const size of [wide, phone]) {
    let name: string | null = null;
    await waitingProject(
      size,
      { chats: many },
      async (page) => {
        const last = page
          .locator(".gp-r")
          .getByRole("button", { name: /^Aktionen/ })
          .last();
        name = await last.getAttribute("aria-label");
        await last.click();
      },
      null,
      async (page) => {
        await page.getByRole("menuitem", { name: /bearbeiten$/ }).waitFor();
        expect(
          await page.locator('.gp-r [aria-expanded="true"]').evaluateAll((menus) => menus.map((menu) => menu.getAttribute("aria-label"))),
        ).toEqual([name]);
      },
    );
    expect(name).not.toBeNull();
  }
  /** The file the person presses in the side column, and what the page asks for once the code is there. */
  const asked = async (drawn: string[], press: string, later: string[], opens: boolean, size?: number) => {
    const files: string[] = [];
    await waitingProject(
      wide,
      { files: drawn },
      async (page) => {
        await page.route("**/api/ai/projects/*/files/*", async (route) => {
          files.push(decodeURIComponent(route.request().url()).replace(/^.*file-/, ""));
          await route.fulfill({ json: { content: "", encoding: "base64", file: { mediaType: "application/pdf" } } });
        });
        await page.locator(`.gp-side button[title="${press}"]`).click();
      },
      { files: later, size },
      async (page) => {
        await page.locator(`.gp-side button[title="${later[0]}"]`, { hasText: size ? /50,8.KB/ : /46,9.KB/ }).waitFor();
        expect(await page.locator("dialog[open]").count()).toBe(opens ? 1 : 0);
        if (opens) await until(() => files.length > 0);
      },
    );
    return [...new Set(files)];
  };
  const [february, january] = ["Februar/Rechnung.pdf", "Januar/Rechnung.pdf"] as const;
  expect(await asked([february, january], january, [january, february], true)).toEqual([january]);
  expect(await asked(["Belege/Oktober.pdf"], "Belege/Oktober.pdf", ["Archiv/Oktober.pdf"], false)).toEqual([]);
  // The same file, changed meanwhile.
  expect(await asked(["Belege/Oktober.pdf"], "Belege/Oktober.pdf", ["Belege/Oktober.pdf"], true, 52_000)).toEqual(["Belege/Oktober.pdf"]);
}, 240_000);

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

test("every switch a person sets in the settings before their code comes stays, also when a button is pressed after it", async () => {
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
          if (activity) await dialog.waitFor();
          // An open dialog takes the switches behind it out of the page for their roles.
          const kept = await h.page
            .locator('main input[role="switch"]')
            .evaluateAll((boxes: HTMLInputElement[]) => boxes.map((box) => box.checked));
          expect({ size: size.name, moment, activity, kept, dialogs: await dialog.count() }).toEqual({
            size: size.name,
            moment,
            activity,
            kept: [false, false],
            dialogs: activity ? 1 : 0,
          });
        } finally {
          start.release();
          parts.release();
          await h.context.close();
        }
      }
}, 240_000);

test("in the tables of Code a press and the focus stay with their row", async () => {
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
  let copied: string[] = [];
  for (const size of [wide, phone])
    await inTable(
      size,
      `${CODE}?tab=routes`,
      "assistant-code-project",
      async (page) => {
        copied = [];
        await page.exposeFunction("testCopied", (text: string) => void copied.push(text));
        await page.evaluate(() =>
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: (text: string) => (window as unknown as { testCopied: (text: string) => Promise<void> }).testCopied(text) },
          }),
        );
        await page.locator("tr", { hasText: "/zahlung" }).getByRole("button", { name: "URL kopieren" }).click();
      },
      async () => {
        await until(() => copied.length > 0);
        expect(copied.map((address) => address.endsWith("/zahlung"))).toEqual([true]);
      },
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
