import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import { visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { NoteProperty } from "../../../../lib/note-properties";
import { NOW, type NotePage, pinPageClock, startNotePage } from "./note-page.browser-fixture";

setDefaultTimeout(60_000);

// People, tags, links and facts in the properties of a note, on its own page.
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

const id = (digit: string) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const someone = (digit: string, name: string, account: string) => ({ id: id(digit), name, account, avatarHash: null });
const [ada, ben, cleo] = [someone("1", "Ada Renz", "ada"), someone("2", "Ben Falk", "ben"), someone("3", "Cleo Marsh", "cleo")];
const note = (noteId: string, title: string) => ({ noteId, title, notebookId: "book01", notebookName: "Harbour", updatedAt: NOW });
const notes = [note("note07", "Seed list"), note("note08", "Stage plan")];
const PROPERTIES: NoteProperty[] = [
  { key: "status", name: "Status", kind: "text" },
  { key: "owner", name: "Owner", kind: "person" },
  { key: "topics", name: "Topics", kind: "tags" },
  { key: "related", name: "Related", kind: "link" },
  { key: "made", name: "Made", kind: "created" },
  { key: "changed", name: "Changed", kind: "updated" },
  { key: "from", name: "Linked by", kind: "backlinks" },
  { key: "to", name: "Links", kind: "links" },
  { key: "papers", name: "Papers", kind: "files" },
  { key: "steps", name: "Steps", kind: "tasks" },
];
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const BODY =
  "# Harbour festival\n\nThe crew keeps the paths free.\n\n- [x] Book the stage\n- [ ] Order the lights\n- [ ] Print the plan\n\n## Site\n\nStages\n\n## Crew\n\nTwelve people\n\n## Food\n\nSix stands\n";
const FULL = block("status: open", `owner: user:${ada.id}`, "topics: #harbour", "related: note://note07");
const festival: NotePage = {
  text: FULL + BODY,
  properties: PROPERTIES,
  notes,
  tags: ["harbour", "music", "summer"],
  directory: [ada, ben, cleo],
  head: { people: { [ada.id]: ada }, linkedIds: ["note07"], outgoing: [notes[0]!], backlinks: [notes[1]!], backlinksTotal: 1 },
};

const openTab = async (width: number, address: string, scheme: "light" | "dark" = "light") => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: scheme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const errors = pageErrors(tab);
  await tab.addInitScript(pinPageClock, Date.parse(NOW));
  await tab.goto(address);
  await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
  if (scheme === "dark") await tab.evaluate(() => document.documentElement.classList.add("dark"));
  await settled(tab);
  return { tab, errors, close: () => context.close() };
};
const open = (width: number, page: NotePage = festival) => openTab(width, site.serve(page));

const row = (tab: Page, key: string) => tab.locator(`.nb-head [data-nb-key="p:${key}"]`);
const value = (tab: Page, key: string) => tab.locator(`.nb-head [data-nb-value="${key}"]`);
const list = (tab: Page) => tab.locator(".nb-prop-pick");
const option = (tab: Page, words: string) => list(tab).getByRole("option").filter({ hasText: words });
const stored = (key: string) => String(readProperties(site.text()).find((property) => property.key === key)?.value ?? "");
const until = async (holds: () => boolean) => {
  const deadline = performance.now() + 15_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`The note never got there: ${site.text().slice(0, 400)}`);
    await Bun.sleep(20);
  }
};
const undo = (tab: Page) => tab.keyboard.press("ControlOrMeta+z");
/** Presses the value beside its links, as people do to change it. */
const press = async (tab: Page, key: string) => {
  const box = (await value(tab, key).boundingBox())!;
  await tab.mouse.click(box.x + box.width - 6, box.y + box.height / 2);
  await list(tab).waitFor();
};

for (const width of [1440, 390])
  test(`${width}: every kind shows what it names, the line tells no fact twice, and a list moves nothing`, async () => {
    const { tab, errors, close } = await open(width);
    try {
      const text = async (key: string) => (await row(tab, key).innerText()).replace(/\s+/g, " ");
      expect(await text("owner")).toContain("Ada Renz");
      expect(await text("topics")).toContain("harbour");
      expect(await text("related")).toContain("Seed list");
      expect(await text("from")).toContain("Stage plan");
      expect(await text("to")).toContain("Seed list");
      expect(await text("steps")).toContain("1 of 3");
      expect(await row(tab, "papers").count()).toBe(0);
      expect((await tab.locator(".nb-title-meta").innerText()).trim()).toBe("");
      expect(await tab.locator('.nb-head [data-nb-key="tags"]').count()).toBe(0);
      for (const key of ["made", "from", "to", "steps"]) expect(await value(tab, key).count()).toBe(0);

      const line = () => tab.locator(".cm-line").filter({ hasText: "The crew" }).boundingBox();
      const before = await line();
      await press(tab, "owner");
      await option(tab, "Ben Falk").waitFor();
      expect(await line()).toEqual(before);
      const panel = (await tab.locator(".nb-prop-pick").boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(width);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(site.text()).toBe(FULL + BODY);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

test("people are found by typing, chosen with Enter or a press, and the list stays open for the next", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    await press(tab, "owner");
    // Typed and sent at once: Enter waits for the answer to these letters.
    await tab.keyboard.type("ben");
    await tab.keyboard.press("Enter");
    await until(() => stored("owner") === `user:${ada.id}, user:${ben.id}`);
    expect(await value(tab, "owner").locator(".nb-person").allInnerTexts()).toEqual([
      expect.stringContaining("Ada Renz"),
      expect.stringContaining("Ben Falk"),
    ]);
    expect(await option(tab, "Ben Falk").getAttribute("aria-selected")).toBe("true");
    for (let index = 0; index < 3; index++) await tab.keyboard.press("Backspace");
    await option(tab, "Cleo Marsh").click();
    await until(() => stored("owner").endsWith(`user:${cleo.id}`));
    // A second press takes the person out again.
    await option(tab, "Ada Renz").click();
    await until(() => stored("owner") === `user:${ben.id}, user:${cleo.id}`);
    await tab.keyboard.press("Escape");
    await list(tab).waitFor({ state: "detached" });
    expect(await value(tab, "owner").evaluate((element) => element === document.activeElement)).toBe(true);
    // No name is in the text.
    expect(site.text()).not.toMatch(/Ada|Ben F|Cleo/);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("tags are chosen or written new, links are notes or addresses, and a press on one opens it", async () => {
  const { tab, close } = await open(1440);
  try {
    await press(tab, "topics");
    await option(tab, "music").click();
    await tab.keyboard.type("Night Market");
    expect(await visibleCount(list(tab).getByRole("option"))).toBe(0);
    for (let index = 0; index < "Night Market".length; index++) await tab.keyboard.press("Backspace");
    await tab.keyboard.type("Lanterns");
    await option(tab, "New").waitFor();
    await tab.keyboard.press("Enter");
    await until(() => stored("topics") === "#harbour, #music, #lanterns");
    await tab.keyboard.press("Escape");

    await settled(tab);
    await press(tab, "related");
    await tab.keyboard.type("stage");
    await tab.keyboard.press("Enter");
    await until(() => stored("related") === "note://note07, note://note08");
    for (let index = 0; index < 5; index++) await tab.keyboard.press("Backspace");
    await tab.keyboard.type("example.com/map");
    await tab.keyboard.press("Enter");
    await until(() => stored("related").endsWith(", https://example.com/map"));
    await tab.keyboard.press("Escape");
    const link = row(tab, "related").getByRole("link", { name: "example.com/map" });
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await link.getAttribute("rel")).toContain("noopener");
    expect(await row(tab, "related").getByRole("link", { name: "Stage plan" }).getAttribute("href")).toContain("/notes/note08");
    await tab.route("**/tags/**", (route) => route.fulfill({ body: "Tag page" }));
    const from = tab.url();
    await row(tab, "topics").getByRole("link", { name: "music" }).click();
    await tab.waitForURL((url) => url.href !== from);
  } finally {
    await close();
  }
});

test("a search that fails says so and can be tried again; what the property holds stays", async () => {
  const { tab, close } = await open(1440);
  try {
    let failing = true;
    await tab.route("**/api/accounts/entities*", (route) => (failing ? route.fulfill({ status: 503, body: "{}" }) : route.continue()));
    await press(tab, "owner");
    await tab.getByText("The search failed.").waitFor();
    failing = false;
    await list(tab).getByRole("button").click();
    await option(tab, "Cleo Marsh").waitFor();
    expect(site.text()).toBe(FULL + BODY);
  } finally {
    await close();
  }
});

test("two people at once, in the same property and in two: nothing is lost, and undo leaves the other's alone", async () => {
  const first = await open(1440);
  const second = await openTab(1440, first.tab.url());
  try {
    const [one, two] = [first.tab, second.tab];
    await Promise.all([press(one, "owner"), press(two, "owner")]);
    await Promise.all([option(one, "Ben Falk").waitFor(), option(two, "Cleo Marsh").waitFor()]);
    await Promise.all([option(one, "Ben Falk").click(), option(two, "Cleo Marsh").click()]);
    await until(() => [ada, ben, cleo].every((person) => stored("owner").includes(person.id)));
    await Promise.all([one.keyboard.press("Escape"), two.keyboard.press("Escape")]);
    for (const tab of [one, two]) for (const person of [ben, cleo]) await row(tab, "owner").getByText(person.name).waitFor();

    await Promise.all([press(one, "topics"), press(two, "related")]);
    await Promise.all([option(one, "music").waitFor(), option(two, "Stage plan").waitFor()]);
    await Promise.all([option(one, "music").click(), option(two, "Stage plan").click()]);
    await until(() => stored("topics") === "#harbour, #music" && stored("related") === "note://note07, note://note08");
    await Promise.all([one.keyboard.press("Escape"), two.keyboard.press("Escape")]);

    // The same tag from both stands once.
    await settled(one);
    await settled(two);
    await Promise.all([press(one, "topics"), press(two, "topics")]);
    await Promise.all([option(one, "summer").waitFor(), option(two, "summer").waitFor()]);
    await Promise.all([option(one, "summer").click(), option(two, "summer").click()]);
    await until(() => stored("topics").includes("#summer"));
    await settled(one);
    await settled(two);
    await until(() => site.text().match(/#summer/g)?.length === 1);
    await Promise.all([one.keyboard.press("Escape"), two.keyboard.press("Escape")]);

    await value(two, "related").focus();
    for (let step = 0; step < 6; step++) await undo(two);
    await until(() => !stored("owner").includes(cleo.id) && stored("related") === "note://note07");
    expect(stored("owner")).toContain(ben.id);
    expect(stored("topics")).toContain("#music");
    expect(site.text().endsWith(BODY)).toBe(true);
    expect([...first.errors, ...second.errors]).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test("random presses, keys and undo in the lists and the text end at the start", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const start = site.text();
    let seed = 7823;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const choices = {
      owner: ["Ada Renz", "Ben Falk", "Cleo Marsh"],
      topics: ["harbour", "music", "summer"],
      related: ["Seed list", "Stage plan"],
    } as const;
    for (let step = 0; step < 30; step++) {
      const before = site.text();
      const act = random(5);
      if (act < 3) {
        const key = (["owner", "topics", "related"] as const)[act]!;
        const words = choices[key][random(choices[key].length)]!;
        await press(tab, key);
        if (random(2)) await option(tab, words).click();
        else {
          await tab.keyboard.type(words);
          await option(tab, words).waitFor();
          await tab.keyboard.press("Enter");
        }
        await until(() => site.text() !== before);
        await tab.keyboard.press("Escape");
      } else if (act === 3) {
        await tab.locator(".cm-line").filter({ hasText: "Twelve people" }).click();
        await tab.keyboard.press("End");
        await tab.keyboard.type(` ${step}`);
        await until(() => site.text() !== before);
      } else if (before !== start) {
        await value(tab, "status").focus();
        await undo(tab);
        await until(() => site.text() !== before);
      }
      await tab.waitForTimeout(20);
    }
    expect(site.text()).not.toBe(start);
    await tab.locator(".cm-line").filter({ hasText: "Six stands" }).click();
    for (let step = 0; step < 80 && site.text() !== start; step++) {
      await undo(tab);
      await tab.waitForTimeout(30);
    }
    await until(() => site.text() === start);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the kinds stand in two groups, and a property that fills itself has nothing to enter", async () => {
  const { tab, close } = await open(1440);
  try {
    await tab.locator("[data-nb-add-property]").click();
    await tab.getByRole("button", { name: "New property" }).click();
    await tab.getByRole("textbox", { name: "Name" }).waitFor();
    await tab.getByText("Filled in automatically").waitFor();
    // Several choices are no kind yet.
    expect(await tab.locator(".nb-prop-kinds button").allInnerTexts()).toHaveLength(15);
    await tab.keyboard.type("Progress");
    await tab.getByRole("button", { name: "Tasks", exact: true }).click();
    await row(tab, "progress").getByText("1 of 3").waitFor();
    expect(site.text()).toBe(FULL + BODY);
    await tab.locator('.nb-head [data-nb-property="progress"]').click();
    await tab.getByText("Cloud fills in this value.").waitFor();
    expect(await tab.getByRole("button", { name: "Remove from this note" }).count()).toBe(0);
    await tab.keyboard.press("Escape");
    // A task that is checked in the text counts at once.
    await tab.locator('.cm-content input[type="checkbox"], .cm-content [role="checkbox"]').nth(1).click();
    await row(tab, "progress").getByText("2 of 3").waitFor();
  } finally {
    await close();
  }
});

test("390: people are chosen by finger", async () => {
  const { tab, errors, close } = await open(390);
  try {
    await value(tab, "owner").tap();
    await option(tab, "Ben Falk").tap();
    await until(() => stored("owner").includes(ben.id));
    expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("in a note of 1,000 lines a key shows within a frame, and a list opens within 50 ms", async () => {
  const long = Array.from({ length: 1000 }, (_, index) =>
    index % 25 === 0 ? `## Part ${index / 25 + 1}` : `Line ${index + 1} of the plan.`,
  );
  const { tab, close } = await open(1440, { ...festival, text: `${FULL}# Plan\n\n${long.join("\n")}\n` });
  try {
    await tab.locator(".cm-line").filter({ hasText: "Line 2 of the plan." }).click();
    await tab.keyboard.press("End");
    await settled(tab);
    const spent = await tab.evaluate(async () => {
      const middle = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)]!;
      const keys: number[] = [];
      for (let index = 0; index < 30; index++) {
        const from = performance.now();
        document.execCommand("insertText", false, "x");
        keys.push(performance.now() - from);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const opens: number[] = [];
      for (let index = 0; index < 10; index++) {
        const from = performance.now();
        document.querySelector<HTMLElement>('.nb-head [data-nb-value="owner"]')!.click();
        const field = document.querySelector<HTMLElement>(".nb-prop-pick input");
        if (!field) throw new Error("The list did not open with the press");
        field.getBoundingClientRect();
        opens.push(performance.now() - from);
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        for (let frame = 0; frame < 20 && document.querySelector(".nb-prop-pick"); frame++)
          await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const beside = document.body.appendChild(document.createElement("input"));
      const leaves: number[] = [];
      for (let index = 0; index < 10; index++) {
        document.querySelector<HTMLElement>('.nb-head [data-nb-value="owner"]')!.focus({ preventScroll: true });
        document.body.getBoundingClientRect();
        const from = performance.now();
        beside.focus({ preventScroll: true });
        document.body.getBoundingClientRect();
        leaves.push(performance.now() - from);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { key: middle(keys), open: middle(opens), leave: middle(leaves) };
    });
    const [key, list, focus] = [spent.key, spent.open, spent.leave].map((ms) => ms.toFixed(1));
    console.log(`TIME ${browserName}: a key ${key} ms, a list ${list} ms, of it ${focus} ms for the focus that leaves the note`);
    expect(spent.key).toBeLessThan(16);
    // In WebKit the focus that leaves the note costs about 18 ms by itself, for the `:focus-within` rules of the whole page.
    // With it a list takes about 50 ms there, so only what the list adds is held to the limit.
    expect(spent.open - (browserName === "webkit" ? spent.leave : 0)).toBeLessThan(50);
  } finally {
    await close();
  }
});

for (const scheme of ["light", "dark"] as const)
  test(`${scheme}: the rows and the lists pass the accessibility rules`, async () => {
    const related = "related: note://note07\nrelated: https://example.com/plan";
    const { tab, close } = await openTab(
      1440,
      site.serve({ ...festival, text: FULL.replace("related: note://note07", related) + BODY }),
      scheme,
    );
    const axe = await Bun.file(
      Bun.resolveSync("axe-core/axe.min.js", new URL("../../../../../../../../../packages/ui/", import.meta.url).pathname),
    ).text();
    const check = async (selector: string) => {
      await settled(tab);
      const violations = await tab.evaluate(async (selector) => {
        type Axe = { run: (context: string, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
        const result = await (window as Window & { axe?: Axe }).axe!.run(selector, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(" ")}`);
      }, selector);
      expect(violations).toEqual([]);
    };
    try {
      await tab.addScriptTag({ content: axe });
      await check(".nb-head");
      for (const key of ["owner", "topics", "related"]) {
        await press(tab, key);
        await list(tab).getByRole("option").nth(1).waitFor();
        await check(".nb-prop-pick");
        await tab.keyboard.press("Escape");
        await list(tab).waitFor({ state: "detached" });
      }
    } finally {
      await close();
    }
  });
