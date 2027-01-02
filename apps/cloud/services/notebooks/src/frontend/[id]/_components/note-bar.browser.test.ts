import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import {
  JUMP_TO_PARTICIPANT_EVENT,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_RETRY_EVENT,
  PRESENCE_STATUS_EVENT,
  SYNC_STATE_EVENT,
  type SyncStateEventDetail,
} from "./detail/events";
import { NOW, type NotePage, startNotePage } from "./head/note-page.browser-fixture";

// The bar at the bottom of a note holds what a person can do with it: the writing tools, the people here, and "⋯".
let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
beforeAll(async () => {
  site = await startNotePage();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const text = [
  "# Harbour festival",
  "",
  "The crew meets at noon. #harbour #crew",
  "",
  "## Plan",
  "",
  "#### Before the gates open",
  "",
  "- Order lanterns",
  "- [ ] Ask the harbour office",
  "",
  "1. Book the stage",
  "",
  "> The pier stays free.",
  "",
  "```",
  "gate = 4",
  "```",
  "",
  "| Place | Hours |",
  "| --- | --- |",
  "| Pier | 12 |",
  "",
  "## Site",
  "",
  "The stage stands at the pier.",
].join("\n");
const note: NotePage = { text };

const open = async (width: number, page: NotePage = note, options: { held?: boolean; script?: boolean; clock?: boolean } = {}) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    javaScriptEnabled: options.script ?? true,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  // shorter than a test's own limit, so a step that hangs is named
  tab.setDefaultTimeout(20_000);
  const errors = pageErrors(tab);
  if (options.clock) {
    // The test can stop the page's timers, and it sees every connection the page opens.
    await tab.clock.install({ time: NOW });
    await tab.addInitScript(() => {
      const sockets: WebSocket[] = [];
      const Native = WebSocket;
      window.WebSocket = class extends Native {
        constructor(...args: ConstructorParameters<typeof Native>) {
          super(...args);
          sockets.push(this);
        }
      };
      Object.assign(window, { sockets });
    });
  }
  let release = () => {};
  if (options.held) {
    const gate = new Promise<void>((done) => {
      release = done;
    });
    await tab.route("**/harness.js", async (route) => {
      await gate;
      await route.continue();
    });
  }
  await tab.goto(site.serve(page), { waitUntil: options.held ? "commit" : "load" });
  const shown = page.as !== undefined || page.lockedAt !== undefined;
  const ready = async () => {
    await tab.locator(`.cm-content${shown ? "" : '[contenteditable="true"]'} .nb-head`).waitFor();
    await settled(tab);
  };
  if (!options.held && options.script !== false) await ready();
  return { tab, errors, release, ready, close: () => context.close() };
};
const more = (tab: Page) =>
  tab.locator('.nb-pill-page button[aria-label="More actions"], .nb-pill-page button[aria-label="Weitere Aktionen"]');
/** The entries of "⋯" in their order, without their keys; a disabled one says so. */
const entries = async (tab: Page) => {
  await more(tab).click();
  // the sidebar and a table have menus of their own
  const menu = tab.locator(`[id="${await more(tab).getAttribute("aria-controls")}"]`);
  await menu.getByRole("menuitem").first().waitFor();
  return menu.locator('[role^="menuitem"]').evaluateAll((items) =>
    items.map((item) => {
      const label = item.querySelector(".k2-mi-label")?.textContent ?? item.textContent ?? "";
      return item.getAttribute("aria-disabled") === "true" || item.hasAttribute("disabled") ? `${label.trim()} (off)` : label.trim();
    }),
  );
};
const tell = (tab: Page, type: string, detail: unknown) =>
  tab.evaluate(([type, detail]) => void window.dispatchEvent(new CustomEvent(type as string, { detail })), [type, detail] as const);
const person = (userId: string, displayName: string) => ({ userId, displayName, color: "#0f766e", peerCount: 1, joinedAt: NOW });
/** When the server took the next thing that is written, as the page knows it. */
const lastSaved = (tab: Page) =>
  tab.evaluate(
    (type) =>
      new Promise<string>((done) =>
        window.addEventListener(type, (event) => {
          const at = (event as CustomEvent<SyncStateEventDetail>).detail.lastSavedAt;
          if (at) done(at);
        }),
      ),
    SYNC_STATE_EVENT,
  );
const blur = (tab: Page) => tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

const list: NotePage = { ...note, text: `- Order lanterns\n- Book the stage\n\n${text}` };
// at every width where the bar leaves a tool or a word out, and with each kind of first line
for (const [width, page, style] of [
  ...[1440, 1100, 1024, 900, 800, 700, 620, 390, 320].map((width) => [width, note, "Heading 1"] as const),
  [1024, { ...note, dictation: true }, "Heading 1"],
  [620, { ...note, dictation: true }, "Heading 1"],
  [1440, list, "Bullet list"],
  [800, { ...list, locale: "de" }, "Aufzählung"],
  [1440, { ...note, text: `- [ ] Ask the harbour office\n\n${text}` }, "Checklist"],
  [1440, { ...note, text: `1. Book the stage\n\n${text}` }, "Numbered list"],
  [1440, { ...note, text: `> The pier stays free.\n\n${text}` }, "Quote"],
  [1440, { ...note, text: `\`\`\`\ngate = 4\n\`\`\`\n\n${text}` }, "Code block"],
  [1440, { ...note, text: `The crew meets at noon.\n\n${text}` }, "Normal text"],
] as [number, NotePage, string][])
  test(`${width}, ${style}${page.dictation ? ", dictation" : ""}: the bar and the tags stand in the first HTML, and nothing moves when the page comes alive`, async () => {
    const places = (tab: Page) =>
      tab.evaluate(() => {
        // the signs of the writing tools stand in the same order, drawn by the server and then by the editor
        const marks = [...document.querySelectorAll<HTMLElement>(".nb-pill .ti")];
        const parts = [
          ...document.querySelectorAll<HTMLElement>(".nb-pill, .nb-edit, .nb-book-link, .nb-head, .nb-props, .nb-tag, .nb-contents"),
        ];
        // the word of the text style, which the server draws as text beside its sign
        const words = [
          ".nb-room-words > :first-child",
          ".nb-pill .k2-btn-label[data-reserve] > span:not([aria-hidden], .k2-hidden-text)",
        ].flatMap((selector) =>
          [...document.querySelectorAll(selector)].map((element) => {
            const range = document.createRange();
            range.selectNode([...element.childNodes].find((node) => node instanceof Text)!);
            const { left, top, width, height } = range.getBoundingClientRect();
            return { name: `text style: ${range.toString()}`, box: [left, top, width, height] };
          }),
        );
        const shown = [...parts, ...marks]
          .filter((element) => element.checkVisibility({ visibilityProperty: true }) && element.getBoundingClientRect().width > 0)
          .map((element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            const name = element.matches(".ti") ? [...element.classList].find((one) => one.startsWith("ti-")) : element.classList.item(0);
            return { name, box: [left, top, width, height] };
          });
        return [...shown, ...words.filter(({ box }) => box[2]! > 0)];
      });
    const plain = await open(width, page, { script: false });
    const live = await open(width, page, { held: true });
    try {
      await plain.tab.locator(".nb-pill").waitFor();
      // The bar stands at the end of the HTML. The page's script is held back, so the page never loads; it stops
      // "loading" once the whole HTML is read.
      await live.tab.waitForFunction(() => document.readyState !== "loading");
      await live.tab.locator("#notebook-note-preview .nb-head").waitFor();
      await live.tab.evaluate(() => document.fonts.load("16px tabler-icons"));
      const before = await places(live.tab);
      const drawn = before.map(({ name }) => name);
      if (page.text === text) expect(drawn).toContain("nb-props");
      // the phone shows the writing tools once the note has the focus
      if (width > 600) expect(drawn).toContain(`text style: ${style}`);
      expect(await places(plain.tab)).toEqual(before);
      live.release();
      await live.ready();
      await blur(live.tab);
      await settled(live.tab);
      const after = await places(live.tab);
      expect(after.map(({ name }) => name)).toEqual(before.map(({ name }) => name));
      before.forEach(({ name, box }, index) =>
        box.forEach((value, side) =>
          expect({ name, side, near: Math.abs(after[index]!.box[side]! - value) < 0.5 }).toEqual({ name, side, near: true }),
        ),
      );
      expect(live.errors).toEqual([]);
    } finally {
      live.release();
      await plain.close();
      await live.close();
    }
  }, 60_000);

for (const [width, locale, dictation] of [
  [1440, "en", false],
  [1440, "de", false],
  [1024, "de", true],
  [900, "de", false],
  [700, "de", false],
  [430, "de", false],
  [390, "de", false],
  [390, "de", true],
  [375, "de", false],
  [360, "de", false],
  [320, "de", false],
] as const)
  test(`${width}, ${locale}${dictation ? ", dictation" : ""}: the bar keeps its width and its tools their place wherever the caret stands`, async () => {
    const { tab, errors, close } = await open(width, { ...note, locale, dictation });
    try {
      const seen: { at: string; style: string; bar: number[] }[] = [];
      for (const at of [
        // a line without a tag, which a press on it would open
        "The stage stands",
        "Before the gates",
        "Order lanterns",
        "Ask the harbour",
        "Book the stage",
        "The pier stays",
        "gate = 4",
        "Pier",
      ]) {
        const place =
          at === "Pier" ? tab.locator("td", { hasText: at }).first() : tab.locator(".cm-content .cm-line", { hasText: at }).first();
        await place.click();
        if (at === "Pier")
          await tab
            .locator(".nb-pill")
            .getByRole("button", { name: /^(Edit table|Tabelle bearbeiten)/ })
            .waitFor();
        await settled(tab);
        const bar = (await tab.locator(".nb-pill").boundingBox())!;
        // behind the name of the button, which only a screen reader says
        const label = tab.locator(".nb-pill .k2-btn-label[data-reserve]").first();
        const style = (await label.innerText()).split("\n").at(-1)!;
        // the word stands whole; a phone cuts only the longest, the name of a list, and the narrowest one the others too
        const cut = await label.evaluate((element) =>
          [...element.querySelectorAll("span:not([aria-hidden], .k2-hidden-text)")].some((word) => word.scrollWidth > word.clientWidth),
        );
        if (width > 600 || (width > 355 && !/Liste$/.test(style))) expect(cut, `${at}: "${style}" is cut`).toBe(false);
        // every button, by its place: none moves when another line has other tools
        const tools = await tab
          .locator(".nb-pill button, .nb-pill a")
          .evaluateAll((items) =>
            items
              .filter((item) => item.checkVisibility({ visibilityProperty: true }))
              .map((item) => Math.round(item.getBoundingClientRect().left)),
          );
        seen.push({ at, style, bar: [Math.round(bar.x), Math.round(bar.width), ...tools] });
      }
      expect(new Set(seen.map(({ bar }) => bar.join())).size, JSON.stringify(seen)).toBe(1);
      const names = new Set(seen.map(({ style }) => style));
      for (const style of locale === "de" ? ["Normaler Text", "Überschrift 4", "Zitat"] : ["Normal text", "Heading 4", "Quote"])
        expect([...names]).toContain(style);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

const READS = ["Add favorite", "Copy link", "Show in the network of notes", "Copy as text", "Copy Cloud ID", "Export", "Print"];
const KEEPS = [
  "Add favorite",
  "Copy link",
  "Version history",
  "Show in the network of notes",
  "Copy as text",
  "Copy Cloud ID",
  "Export",
  "Print",
];
for (const [who, page, state, expected] of [
  [
    "a writer",
    note,
    null,
    ["Add favorite", "Copy link", "Edit with AI", ...KEEPS.slice(2), "Duplicate", "Save as template…", "Formatted", "Markdown", "Delete"],
  ],
  ["a writer of a note that is only shown", { ...note, as: "viewer" }, null, [...KEEPS, "Duplicate", "Save as template…", "Delete"]],
  ["a writer of a locked note", { ...note, lockedAt: NOW }, "Locked", [...KEEPS, "Duplicate", "Save as template…", "Delete"]],
  ["a reader", { ...note, as: "reader" }, "Read only", READS],
] satisfies [string, NotePage, string | null, string[]][])
  test(`"⋯" for ${who} holds what this person can do with the note`, async () => {
    const { tab, errors, close } = await open(1440, page);
    try {
      expect(await entries(tab)).toEqual(expected);
      const states = tab.locator(".nb-pill .nb-state");
      expect(await states.allInnerTexts()).toEqual(state ? [state] : []);
      // the export opens below its entry, in reach of a finger too
      await tab.getByRole("menuitem", { name: "Export" }).click();
      await tab.getByRole("menuitem", { name: "Download as Markdown" }).waitFor();
      await tab.getByRole("menuitem", { name: "Export as PDF…" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`${width}: the faces in the bar open who is here, and a person who writes leads to their place`, async () => {
    const { tab, errors, close } = await open(width);
    try {
      if (width === 390) await blur(tab);
      const faces = tab.locator(".nb-pill .nb-people");
      await faces.waitFor({ state: "detached" });
      await tell(tab, PRESENCE_STATUS_EVENT, { status: "live" });
      await tell(tab, PRESENCE_EVENT, [person("me", "Mira Solberg"), person("u-ada", "Ada Renz"), person("u-ben", "Ben Falk")]);
      await tell(tab, PRESENCE_LOCATIONS_EVENT, { "u-ben": { writing: true, headingId: "plan", headingText: "Plan" } });
      await faces.click();
      const list = tab.locator(".nb-panel-people");
      await list.waitFor();
      // who writes comes first; the person's own face is not among them
      expect(await list.locator(".nb-nm").allInnerTexts()).toEqual(["Ben Falk", "Ada Renz"]);
      expect(await list.locator("button").count()).toBe(1);
      await tab.evaluate((type) => {
        window.addEventListener(type, (event) =>
          Object.assign(window, { jumped: (event as CustomEvent<{ userId: string }>).detail.userId }),
        );
      }, JUMP_TO_PARTICIPANT_EVENT);
      await list.getByRole("button", { name: /Ben Falk/ }).click();
      await list.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await tab.evaluate(() => (window as unknown as { jumped?: string }).jumped)).toBe("u-ben");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("an interrupted connection says that nobody is known now, shows who was seen last, and tries again on request", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    await tell(tab, PRESENCE_STATUS_EVENT, { status: "live" });
    await tell(tab, PRESENCE_EVENT, [person("u-ada", "Ada Renz")]);
    await tell(tab, PRESENCE_STATUS_EVENT, { status: "down" });
    await tell(tab, PRESENCE_EVENT, []);
    const button = tab.locator(".nb-pill").getByRole("button", { name: "Who is here is not known now" });
    await button.click();
    const list = tab.locator(".nb-panel-people");
    await list.getByText("the connection to the server is interrupted").waitFor();
    expect(await list.locator(".nb-nm").allInnerTexts()).toEqual(["Ada Renz"]);
    await tab.evaluate(
      ([retry, status]) =>
        window.addEventListener(retry!, () => window.dispatchEvent(new CustomEvent(status!, { detail: { status: "connecting" } }))),
      [PRESENCE_RETRY_EVENT, PRESENCE_STATUS_EVENT],
    );
    const retry = list.getByRole("button", { name: "Reconnect" });
    await retry.click();
    await list.locator('button[aria-busy="true"]').waitFor();
    await tell(tab, PRESENCE_STATUS_EVENT, { status: "live" });
    await tell(tab, PRESENCE_EVENT, []);
    await list.getByText("Whoever opens the note appears here.").waitFor();
    await tab.keyboard.press("Escape");
    await tab.locator(".nb-pill .nb-people").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const width of [1440, 390, 320])
  test(`${width}: without a connection the bar says since when nothing is saved, and Reconnect sends what was written`, async () => {
    const { tab, close } = await open(width, note, { clock: true });
    try {
      const saved = lastSaved(tab);
      await tab.locator(".cm-line", { hasText: "The stage stands" }).click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" Yes.");
      while (!site.text().includes("pier. Yes.")) await Bun.sleep(20);
      // the page knows of the save once the server told it
      await saved;
      site.connect(false);
      const status = tab.locator(".nb-pill .nb-pill-status");
      await status.getByRole("button", { name: "Reconnect" }).waitFor();
      expect(await status.getByRole("status").innerText()).toMatch(/^Offline · last saved \d/);
      const box = (await status.boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= width).toBe(true);
      await tab.keyboard.type(" More.");
      // the page half stays in reach, and its "⋯" offers nothing that needs the connection
      if (width === 1440) {
        expect(await entries(tab)).toContain("Edit with AI (off)");
        await tab.keyboard.press("Escape");
      }
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // The page tries again by itself after a while. From here its timers stand still, so it starts no try of its own,
      // and a try that is under way ends while the server still refuses it. Only the press can bring the words there.
      // The time to stop at is an hour after the page's clock began, which the test never reaches by itself.
      await tab.clock.pauseAt(Date.parse(NOW) + 3_600_000);
      await tab.waitForFunction(() => {
        const { sockets } = window as unknown as { sockets: WebSocket[] };
        return sockets.length > 0 && sockets.every((one) => one.readyState === WebSocket.CLOSED);
      });
      expect(site.text()).not.toContain("More.");
      site.connect(true);
      await status.getByRole("button", { name: "Reconnect" }).click();
      await status.getByRole("button").waitFor({ state: "detached" });
      while (!site.text().includes("Yes. More.")) await Bun.sleep(20);
    } finally {
      site.connect(true);
      await close();
    }
  }, 60_000);

for (const [width, code] of [
  [1440, "SESSION_EXPIRED"],
  [800, "ACCESS_REVOKED"],
  [390, "SESSION_EXPIRED"],
  [320, "NOTE_LOCKED"],
] as const)
  test(`${width}, ${code}: when the server takes no more, the bar says since when nothing is saved`, async () => {
    const { tab, close } = await open(width, { ...note, locale: "de" });
    try {
      const saved = lastSaved(tab);
      // the bar names the last save the page heard of, which can be a minute later than the first
      await tab.evaluate(
        (type) =>
          window.addEventListener(type, (event) => {
            const at = (event as CustomEvent<SyncStateEventDetail>).detail.lastSavedAt;
            if (at) Object.assign(window, { savedAt: at });
          }),
        SYNC_STATE_EVENT,
      );
      await tab.locator(".cm-line", { hasText: "The stage stands" }).click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" Yes.");
      while (!site.text().includes("pier. Yes.")) await Bun.sleep(20);
      await saved;
      site.refuse(code);
      await tab.keyboard.type(" More.");
      const state = tab.locator("[data-sync-ended] .nb-stop-state");
      await state.waitFor();
      const savedAt = await tab.evaluate(() => (window as unknown as { savedAt: string }).savedAt);
      const time = new Date(savedAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
      expect(await state.textContent()).toBe(`Nicht gespeichert · zuletzt gespeichert ${time}`);
      // the bar measures itself after it came: then the time stands whole in it
      await tab.waitForFunction(() => {
        const clip = document.querySelector("[data-sync-ended] .k2b-toolbar__label")!.getBoundingClientRect();
        const clock = document.querySelector("[data-sync-ended] .nb-stop-time")!.getBoundingClientRect();
        return (
          clock.width > 0 &&
          clock.left >= clip.left &&
          clock.right <= clip.right + 0.5 &&
          clock.top >= clip.top - 0.5 &&
          clock.bottom <= clip.bottom + 0.5
        );
      });
    } finally {
      await close();
    }
  }, 60_000);

test("the tags stand left of the contents, lead to their notes, and a writer adds one", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const tags = tab.locator(".cm-content").getByRole("group", { name: "Tags" });
    expect(await tags.locator("a").allInnerTexts()).toEqual(["#harbour", "#crew"]);
    expect(await tags.locator("a").first().getAttribute("href")).toContain("/app/notebooks/book01");
    const [row, contents] = [await tags.boundingBox(), await tab.locator(".cm-content .nb-contents").boundingBox()];
    expect(row!.x + row!.width).toBeLessThanOrEqual(contents!.x);
    expect(Math.abs(row!.y - contents!.y)).toBeLessThanOrEqual(40);
    await tags.getByRole("button", { name: "Tag" }).click();
    await tab.keyboard.type("stage ");
    while (!site.text().includes("#stage")) await Bun.sleep(20);
    await tags.getByText("#stage").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const as of ["reader", "viewer"] as const)
  test(`a ${as} sees the tags without a way to change them, and without the writing tools`, async () => {
    const { tab, close } = await open(1440, { ...note, as });
    try {
      const head = tab.locator(".cm-content .nb-props");
      expect(await head.locator("a").allInnerTexts()).toEqual(["#harbour", "#crew"]);
      expect(await head.locator("button").count()).toBe(0);
      expect(await tab.locator(".nb-pill .k2b-button:visible, .nb-pill-tools-room").count()).toBe(0);
    } finally {
      await close();
    }
  });
