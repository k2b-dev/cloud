/**
 * What stands above a note's title and behind it, on the note's own page: the way to the note above, the cover, the
 * symbol and the offers, from the first HTML to the editor, by mouse, keyboard and finger.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { NoteLook } from "../../../../lib/note-appearance";
import type { PublicNotebookWorkspaceEvent } from "../../../../lib/workspace-events";
import { NOW, type NotePage, pinPageClock, startNotePage } from "../head/note-page.browser-fixture";

setDefaultTimeout(60_000);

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

const TEXT = "# Harbour festival\n\nThe crew keeps the paths free.\n\nSix stands.\n";
const PICTURE: NoteLook["cover"] = { kind: "image", value: "Att001" };
const ABOVE = { id: "note02", title: "Events", icon: "emoji:🎪" };
const attachments = ["Att001", "Att002"].map((id) => ({
  id,
  filename: `${id}.svg`,
  kind: "image" as const,
  mimeType: "image/svg+xml",
  sizeBytes: 2048,
  notebookId: "book01",
  createdBy: null,
  createdAt: NOW,
}));
const note = (page: Partial<NotePage> = {}): NotePage => ({ text: TEXT, head: { attachments }, ...page });

type Options = {
  /** The page's own code waits for `release`. */
  held?: boolean;
  /** Before the page opens. */
  before?: (tab: Page) => Promise<unknown>;
};
const openTab = async (width: number, address: string, { held, before }: Options = {}) => {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const errors = pageErrors(tab);
  await tab.addInitScript(pinPageClock, Date.parse(NOW));
  const gate = Promise.withResolvers<void>();
  if (held)
    await tab.route("**/harness.js", async (route) => {
      await gate.promise;
      await route.continue();
    });
  await before?.(tab);
  await tab.goto(address, { waitUntil: "commit" });
  const editor = async () => {
    await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
    await settled(tab);
  };
  const drawn = async () => {
    await tab.locator(".nb-head").first().waitFor();
    // WebKit paints no frame before the fonts are there
    await tab.evaluate(async () => {
      const text = document.body.innerText;
      await Promise.all(["16px Onest", "500 16px Onest", "600 16px Onest"].map((font) => document.fonts.load(font, text)));
      await document.fonts.load("16px tabler-icons");
    });
  };
  if (!held) await editor();
  return { tab, errors, release: gate.resolve, editor, drawn, close: () => context.close() };
};
const open = (width: number, page: NotePage = note(), options?: Options) => openTab(width, site.serve(page), options);

/** Where everything at the note's top stands, from the top left corner of the note. */
const places = (tab: Page) =>
  tab.evaluate(() => {
    const surface = document.querySelector(".nb-note")!.getBoundingClientRect();
    const place = ({ left, top, width, height }: DOMRect) => ({ left: left - surface.left, top: top - surface.top, width, height });
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      return element && place(element.getBoundingClientRect());
    };
    const text = (words: string) => {
      const walker = document.createTreeWalker(
        document.querySelector(".cm-content, .notebook-note-preview__content")!,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent!.includes(words)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        return place(range.getBoundingClientRect());
      }
      return null;
    };
    return {
      surface: surface.width,
      // without the room of its scroll bar
      port: document.querySelector(".nb-note .k2b-scroll-area")!.clientWidth,
      above: box(".nb-above"),
      // the picker shows covers, too
      cover: box(".nb-cover-wrap .nb-cover"),
      act: box(".nb-cover-act"),
      symbol: box(".nb-look .nb-pageicon"),
      title: box(".nb-title-line"),
      words: text("Harbour"),
      offers: box(".nb-offers > span"),
      line: box(".nb-title-meta"),
      body: text("The crew keeps"),
    };
  });
const offer = (tab: Page, name: "symbol" | "cover" | "property") => tab.locator(`.nb-offers [data-nb-look="${name}"]`);
const opacity = (tab: Page, selector: string) =>
  tab
    .locator(selector)
    .first()
    .evaluate((element) => Number(getComputedStyle(element).opacity));
/** The button that has the focus, by what it does. */
const focused = (tab: Page) =>
  tab.evaluate(() => document.activeElement?.getAttribute("data-nb-look") ?? document.activeElement?.getAttribute("class"));
const until = async (holds: () => boolean) => {
  const deadline = performance.now() + 15_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error("The server never got there.");
    await Bun.sleep(20);
  }
};
/** As the live message of the notebook does, after someone else changed the note's look. */
const lookChanged = (tab: Page) =>
  tab.evaluate(() => {
    const event: PublicNotebookWorkspaceEvent = {
      v: 1,
      type: "note.updated",
      notebookId: "book01",
      note: { id: "note01", appearance: true },
    };
    window.dispatchEvent(new CustomEvent("notebooks.workspace.event", { detail: { cursor: null, event, cover: () => {} } }));
  });

const LOOKS: Record<string, Partial<NotePage>> = {
  nothing: {},
  symbol: { look: { icon: "emoji:🎡", cover: null } },
  cover: { look: { icon: null, cover: PICTURE } },
  "cover and symbol": { look: { icon: "emoji:🎡", cover: PICTURE } },
  "note above": { above: ABOVE },
  "note above and sign": { above: ABOVE, look: { icon: "ti:anchor", cover: null } },
  "note above, cover and sign": { above: ABOVE, look: { icon: "ti:anchor", cover: { kind: "gradient", value: "night" } } },
};

for (const width of [1440, 390])
  for (const [name, page] of Object.entries(LOOKS))
    test(`${width}, ${name}: the first HTML has every size, and nothing moves when the editor takes over`, async () => {
      const phone = width === 390;
      const { tab, errors, release, editor, drawn, close } = await open(width, note(page), { held: true });
      try {
        await drawn();
        const before = await places(tab);
        release();
        await editor();
        expect(await places(tab)).toEqual(before);
        const { cover, symbol, title, above, port, act } = before;
        const icon = page.look?.icon;
        expect(title!.height).toBe(phone ? 35 : 42);
        if (page.look?.cover) {
          expect(cover).toEqual({ left: 0, top: 0, width: port, height: phone ? 148 : 196 });
          expect(act!.top).toBe(14);
          expect(port - act!.left - act!.width).toBeCloseTo(16, 1);
        } else expect(cover).toBeNull();
        if (icon) {
          expect(symbol!.height).toBe((page.look?.cover ? (phone ? 60 : 68) : 44) + 8);
          if (page.look?.cover) expect(symbol!.top + symbol!.height / 2).toBe(cover!.height);
          // 4 px around it, so the symbol itself begins with the words
          expect(symbol!.left + 4).toBeCloseTo(before.words!.left, 0);
        } else expect(symbol).toBeNull();
        if (!icon && (cover || !page.above)) expect(title!.top).toBe((cover?.height ?? 0) + (phone ? 26 : 38));
        if (page.above) {
          expect(above!.left + (cover ? 0 : 8)).toBeCloseTo(before.words!.left, 0);
          if (cover) expect(above!.top).toBe(14);
          else expect(above!.top + above!.height).toBeLessThanOrEqual(symbol?.top ?? title!.top);
        } else expect(above).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });

for (const [name, answer] of Object.entries({
  "comes late": null,
  "never comes": { status: 404, body: "" },
  "is a tall strip": {
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="4000"><rect width="20" height="4000" fill="teal"/></svg>',
  },
}))
  test(`nothing moves with a cover whose picture ${name}`, async () => {
    const picture = Promise.withResolvers<void>();
    const { tab, drawn, close } = await open(1440, note({ look: { icon: "emoji:🎡", cover: PICTURE } }), {
      held: true,
      before: (tab) =>
        tab.route("**/attachments/Att001/content*", async (route) => {
          if (answer) return route.fulfill(answer);
          await picture.promise;
          await route.continue();
        }),
    });
    try {
      await drawn();
      const before = await places(tab);
      expect(before.cover!.height).toBe(196);
      picture.resolve();
      await tab.locator(".nb-cover-img").evaluate(
        (image: HTMLImageElement) =>
          image.complete ||
          new Promise((resolve) => {
            image.onload = resolve;
            image.onerror = resolve;
          }),
      );
      expect(await places(tab)).toEqual(before);
    } finally {
      await close();
    }
  });

const LONG =
  "The harbour festival and every stage, stand, path and person that it needs from early spring to the last day of autumn ".repeat(2);
for (const width of [1440, 820, 390])
  for (const [name, title] of Object.entries({
    "200 letters": LONG.slice(0, 200).trim(),
    "one long word": "Harbourfestivalorganisationcommitteemeetingminutesarchive".repeat(3),
    "one letter": "H",
  }))
    test(`${width}: a title of ${name} breaks for a writer as for a reader, and the offers take and move nothing`, async () => {
      const text = `# ${title}\n\nThe crew keeps the paths free.\n`;
      const reader = await open(width, note({ text, as: "reader" }), { held: true });
      const writer = await open(width, note({ text }));
      try {
        await reader.drawn();
        const { title: read } = await places(reader.tab);
        const { tab } = writer;
        const before = await places(tab);
        // as many lines; a word longer than the line leaves parts of a pixel between the two
        expect({ ...before.title, height: 0 }).toEqual({ ...read, height: 0 });
        expect(Math.abs(before.title!.height - read!.height)).toBeLessThan(name === "one long word" ? 1 : 0.01);
        expect(
          await tab.evaluate(() => {
            const port = document.querySelector(".nb-note .k2b-scroll-area")!;
            return { page: document.documentElement.scrollWidth <= innerWidth, note: port.scrollWidth <= port.clientWidth };
          }),
        ).toEqual({ page: true, note: true });
        if (width === 390) {
          expect(await tab.locator(".nb-offers").isVisible()).toBe(false);
          return;
        }
        expect(await opacity(tab, ".nb-offers > span")).toBe(0);
        await hoverInPlace(tab.locator(".nb-title-line"));
        await settled(tab);
        expect(await opacity(tab, ".nb-offers > span")).toBe(1);
        expect(await places(tab)).toEqual(before);
        // beside the last word, inside the note
        expect(before.offers!.left + before.offers!.width).toBeLessThanOrEqual(before.surface);
        expect(before.offers!.top).toBeGreaterThanOrEqual(before.title!.top + before.title!.height - 42);
      } finally {
        await reader.close();
        await writer.close();
      }
    });

test("one click on an offer opens its picker, also before the editor is there, and the focus stays with what changes", async () => {
  const { tab, errors, release, editor, drawn, close } = await open(1440, note(), { held: true });
  try {
    await drawn();
    await offer(tab, "symbol").click();
    release();
    await editor();
    const dialog = tab.getByRole("dialog", { name: "Choose a symbol" });
    await dialog.waitFor();
    // below its button, inside the note
    const [button, panel] = [(await offer(tab, "symbol").boundingBox())!, (await dialog.boundingBox())!];
    expect(panel.y).toBeGreaterThan(button.y + button.height);
    expect(panel.x).toBeCloseTo(button.x, 0);
    await tab.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await focused(tab)).toBe("symbol");
    expect(await opacity(tab, ".nb-offers > span")).toBe(1);

    // the cover by the keyboard alone
    const before = await places(tab);
    await offer(tab, "cover").focus();
    await tab.keyboard.press("Enter");
    const covers = tab.getByRole("dialog", { name: "Choose a cover" });
    await covers.waitFor();
    expect(await places(tab)).toEqual(before);
    await tab.keyboard.press("ArrowRight");
    await tab.keyboard.press("Enter");
    await covers.waitFor({ state: "detached" });
    await until(() => site.look().cover?.value === "sky");
    expect(await tab.locator(".nb-cover-act").evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await opacity(tab, ".nb-cover-act")).toBe(1);
    expect(await offer(tab, "cover").count()).toBe(0);

    // the same picker takes it away again, and the focus goes to the offer that came back
    await tab.keyboard.press("Enter");
    await covers.getByRole("button", { name: "Remove" }).click();
    await covers.waitFor({ state: "detached" });
    await until(() => site.look().cover === null);
    expect(await offer(tab, "cover").evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await places(tab)).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the button of the cover shows over the cover, and the offers over the title alone", async () => {
  const { tab, close } = await open(1440, note({ look: { icon: null, cover: PICTURE }, above: ABOVE }));
  try {
    const before = await places(tab);
    expect(await opacity(tab, ".nb-cover-act")).toBe(0);
    await hoverInPlace(tab.locator(".nb-look .nb-cover"));
    await settled(tab);
    expect(await opacity(tab, ".nb-cover-act")).toBe(1);
    expect(await opacity(tab, ".nb-offers > span")).toBe(0);
    await hoverInPlace(tab.locator(".nb-above"));
    await settled(tab);
    expect(await opacity(tab, ".nb-cover-act")).toBe(1);
    await hoverInPlace(tab.locator(".nb-title-line"));
    await settled(tab);
    expect(await opacity(tab, ".nb-cover-act")).toBe(0);
    expect(await opacity(tab, ".nb-offers > span")).toBe(1);
    expect(await tab.locator(".nb-offer").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).toEqual([
      "Add symbol",
      "Add property",
    ]);
    expect(await places(tab)).toEqual(before);
  } finally {
    await close();
  }
});

test("the title is written as before: letters, a new line and undo beside the offers", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const { words, title } = await places(tab);
    const surface = (await tab.locator(".nb-note").boundingBox())!;
    // behind the last letter, where the offers begin
    await tab.mouse.click(surface.x + words!.left + words!.width + 3, surface.y + title!.top + 20);
    await tab.keyboard.type(" 2027");
    await until(() => site.text().startsWith("# Harbour festival 2027\n"));
    await settled(tab);
    expect((await places(tab)).title).toEqual(title);
    await tab.keyboard.press("Enter");
    await tab.keyboard.type("Soon");
    await until(() => site.text().startsWith("# Harbour festival 2027\nSoon\n"));
    for (let times = 0; times < 20 && site.text() !== TEXT; times++) {
      await tab.keyboard.press("ControlOrMeta+z");
      await settled(tab);
    }
    await until(() => site.text() === TEXT);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const [name, page] of Object.entries({
  "without a title": note({ text: "Just words\n\nMore.\n" }),
  "in Markdown": note({ mode: "source" }),
}))
  test(`a note ${name} has the symbol and the cover in the menu of the bar`, async () => {
    const { tab, close } = await open(1440, page);
    try {
      expect(await tab.locator(".nb-offers").count()).toBe(0);
      await tab.locator('.nb-pill [data-slot="menu-trigger"]').last().click();
      await tab.getByRole("menuitem", { name: "Symbol" }).click();
      const dialog = tab.getByRole("dialog", { name: "Choose a symbol" });
      await dialog.waitFor();
      const [panel, surface] = [(await dialog.boundingBox())!, (await tab.locator(".nb-note").boundingBox())!];
      expect(panel.x).toBeGreaterThanOrEqual(surface.x + 48);
    } finally {
      await close();
    }
  });

test("the note above is a link: by keyboard, in a new tab with the middle button, and in place with a click", async () => {
  const address = site.serve(note({ above: ABOVE }), { note02: note({ text: "# Events\n\nAll of them.\n" }) });
  const { tab, errors, close } = await openTab(1440, address);
  try {
    const link = tab.getByRole("link", { name: "Note above: Events" });
    expect(await link.innerText()).toContain("Events");
    await link.focus();
    expect(await focused(tab)).toBe("nb-above");
    const [other] = await Promise.all([tab.context().waitForEvent("page"), link.click({ button: "middle" })]);
    await other.waitForURL("**/notes/note02*");
    await other.close();
    expect(tab.url()).toContain("/notes/note01");
    await link.click();
    await tab.waitForURL("**/notes/note02*");
    await tab.getByText("All of them.").waitFor();
    // the note at the top has none above it
    await tab.locator(".nb-above").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const width of [1440, 390])
  test(`${width}: a name that is too long ends before the button of the cover`, async () => {
    const above = { ...ABOVE, title: "Everything about the harbour and its festivals ".repeat(6).trim() };
    const { tab, close } = await open(width, note({ above, locale: "de", look: { icon: null, cover: PICTURE } }));
    try {
      const { above: link, act, surface } = await places(tab);
      expect(link!.left + link!.width).toBeLessThanOrEqual(act!.left);
      expect(act!.left + act!.width).toBeLessThanOrEqual(surface);
      expect(link!.height).toBe(28);
    } finally {
      await close();
    }
  });

for (const [name, page] of Object.entries({ "a reader": note({ as: "reader" }), "a locked note": note({ lockedAt: NOW }) }))
  test(`${name} shows the same head without a button`, async () => {
    const look: NoteLook = { icon: "emoji:🎡", cover: PICTURE };
    const writer = await open(1440, note({ look, above: ABOVE }), { held: true });
    await writer.drawn();
    const { act, offers, ...rest } = await places(writer.tab);
    await writer.close();
    const reader = await open(1440, { ...page, look, above: ABOVE }, { held: true });
    try {
      await reader.drawn();
      expect(act).not.toBeNull();
      expect(offers).not.toBeNull();
      expect(await places(reader.tab)).toEqual({ ...rest, act: null, offers: null });
      expect(await reader.tab.locator(".nb-look button, .nb-offers").count()).toBe(0);
      expect(await reader.tab.locator(".nb-above").count()).toBe(1);
    } finally {
      await reader.close();
    }
  });

test("a second person's symbol and cover show at once, and an open picker and the focus stay", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    await hoverInPlace(tab.locator(".nb-title-line"));
    await offer(tab, "cover").click();
    const dialog = tab.getByRole("dialog", { name: "Choose a cover" });
    await dialog.waitFor();
    await tab.waitForFunction(() => document.activeElement?.closest(".nb-pick"));
    site.restyle({ icon: "emoji:🎡", cover: null });
    await lookChanged(tab);
    await tab.locator("button.nb-pageicon").waitFor();
    expect(await offer(tab, "symbol").count()).toBe(0);
    expect(await dialog.evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
    await dialog.getByRole("button", { name: "Night" }).click();
    await until(() => site.look().cover?.value === "night");
    expect(site.look().icon).toBe("emoji:🎡");
    // and both taken away again
    site.restyle({ icon: null, cover: null });
    await lookChanged(tab);
    await offer(tab, "symbol").waitFor({ state: "attached" });
    await tab.locator(".nb-look .nb-cover").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("without the server the look goes back to what it was, and the page says so", async () => {
  const { tab, close } = await open(1440, note({ look: { icon: "emoji:🎡", cover: null } }));
  try {
    site.keepLook(true);
    await tab.getByRole("button", { name: "Change symbol" }).click();
    await tab.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await tab.getByText("The note's symbol or cover could not be saved. It shows as before.").waitFor();
    expect(await tab.locator("button.nb-pageicon").innerText()).toContain("🎡");
    expect(await offer(tab, "symbol").count()).toBe(0);
  } finally {
    await close();
  }
});

test("390: a finger changes the cover on the cover, and the menu of the bar has the symbol and the cover", async () => {
  const { tab, close } = await open(390, note({ look: { icon: null, cover: PICTURE } }));
  try {
    expect(await opacity(tab, ".nb-cover-act")).toBe(1);
    await tab.locator(".nb-cover-act").tap();
    const covers = tab.getByRole("dialog", { name: "Choose a cover" });
    await covers.getByRole("button", { name: "Remove" }).tap();
    await until(() => site.look().cover === null);
    await tab.locator('.nb-pill [data-slot="menu-trigger"]').last().tap();
    await tab.getByRole("menuitem", { name: "Cover" }).waitFor();
    await tab.getByRole("menuitem", { name: "Symbol" }).tap();
    await tab.getByRole("dialog", { name: "Choose a symbol" }).waitFor();
  } finally {
    await close();
  }
});

test("the sign picker works by keyboard, and a held Enter and a double click choose nothing", async () => {
  const { tab, close } = await open(1440, note({ locale: "de", look: { icon: "ti:truck", cover: null } }));
  try {
    const dialog = tab.getByRole("dialog", { name: "Symbol wählen" });
    await tab.getByRole("button", { name: "Symbol ändern" }).focus();
    for (let times = 0; times < 6; times++) await tab.keyboard.down("Enter");
    await tab.keyboard.up("Enter");
    await dialog.getByRole("button", { name: "Alle Symbole" }).dblclick();
    await dialog.getByRole("grid", { name: "Alle Symbole" }).waitFor();
    await settled(tab);
    expect(site.look().icon).toBe("ti:truck");
    await tab.keyboard.press("Escape");
    await tab.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    // the focus is back on the symbol, which opens the picker again
    expect(await focused(tab)).toBe("symbol");
    await tab.keyboard.press("Enter");
    const search = dialog.getByRole("searchbox", { name: "Suchen" });
    await search.waitFor();
    expect(await search.evaluate((element) => element === document.activeElement)).toBe(true);
    await tab.keyboard.type("truck load");
    await dialog.getByRole("gridcell", { name: "Truck loading" }).waitFor();
    await tab.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await until(() => site.look().icon === "ti:truck-loading");
    expect(await focused(tab)).toBe("symbol");
  } finally {
    await close();
  }
});

for (const tab of ["Emoji", "Zeichen"])
  test(`${tab}: the first Escape clears the word, the second one closes the panel`, async () => {
    const opened = await open(1440, note({ locale: "de", look: { icon: "ti:truck", cover: null } }));
    try {
      const page = opened.tab;
      await page.getByRole("button", { name: "Symbol ändern" }).click();
      const dialog = page.getByRole("dialog", { name: "Symbol wählen" });
      await dialog.getByText(tab, { exact: true }).first().click();
      const search = dialog.locator('input[type="search"], input[role="combobox"]').filter({ visible: true });
      await search.fill("paket");
      await settled(page);
      await page.keyboard.press("Escape");
      expect(await search.inputValue()).toBe("");
      expect(await search.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(site.look().icon).toBe("ti:truck");
    } finally {
      await opened.close();
    }
  });

test("the cover picker has the colours and the images of the note, and the arrows move between the colours", async () => {
  const { tab, close } = await open(1440, note({ locale: "de", look: { icon: "emoji:🎡", cover: null } }));
  try {
    await hoverInPlace(tab.locator(".nb-title-line"));
    await offer(tab, "cover").click();
    const dialog = tab.getByRole("dialog", { name: "Titelbild wählen" });
    await dialog.waitFor();
    expect(await dialog.locator(".nb-swatch").count()).toBe(8);
    await dialog.getByRole("button", { name: "Bild hochladen" }).waitFor();
    const at = () => tab.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(await at()).toBe("Ton der App");
    await tab.keyboard.press("ArrowRight");
    await tab.keyboard.press("ArrowDown");
    expect(await at()).toBe("Violett");
    await dialog.getByText("Anhänge", { exact: true }).click();
    expect(await dialog.locator(".nb-thumb").count()).toBe(2);
    await dialog.locator(".nb-thumb").first().click();
    await until(() => site.look().cover?.value === "Att001");
    await tab.locator(".nb-look .nb-cover-img").waitFor();
  } finally {
    await close();
  }
});

test("a click on an offer answers at once in a note of 1,000 lines", async () => {
  const lines = Array.from({ length: 1000 }, (_, line) => `Line ${line} of the plan.`).join("\n");
  const { tab, close } = await open(1440, note({ text: `# Harbour festival\n\n${lines}\n` }));
  try {
    const took = await offer(tab, "symbol").evaluate((button: HTMLElement) => {
      const start = performance.now();
      button.click();
      return performance.now() - start;
    });
    await tab.getByRole("dialog", { name: "Choose a symbol" }).waitFor();
    console.info(`${browserName}: a click on an offer took ${took.toFixed(1)} ms`);
    expect(took).toBeLessThan(50);
  } finally {
    await close();
  }
});
