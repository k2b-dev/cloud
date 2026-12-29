import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled, touchTargetMin } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Scene } from "../../test/v2-select-search.fixture";
import { measureV2Layout, visibleCount } from "./testing";

// A Select that searches (select-search.tsx, test/v2-select-search.fixture.tsx): the field itself is the search. It
// loads a few of a hundred people, keeps each chosen one as a chip or as its text, and is a form control like any
// other. The server's picture is the woken one.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
const temp = mkdtempSync(resolve(tmpdir(), "ui-select-search-"));
const shots = process.env.UI_FEATURE_SHOTS;
let browser: Browser;
let client: string;
let server: (scene: Scene) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-select-search.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [client, browser] = await Promise.all([bundleV2Entry("v2-select-search.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

type Options = {
  scene?: Scene;
  width?: number;
  dark?: boolean;
  asleep?: (page: Page) => Promise<void>;
  touch?: boolean;
  /** The browser is never idle until the test says so (`idle`). */
  busy?: boolean;
};
/** Keeps what waits for an idle browser until `idle` runs it. */
const held = "<script>window.__k2Idle=[];window.requestIdleCallback=(run)=>window.__k2Idle.push(run)</script>";
const withPage = async ({ scene = "form", width = 1440, dark, asleep, touch, busy }: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const { html, script } = server(scene);
    await page.setContent(
      `<!doctype html><html lang="de"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}${busy ? held : ""}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-scene="${scene}">${html}</div></body></html>`,
    );
    await settled(page);
    await asleep?.(page);
    await page.addScriptTag({ content: client });
    if (scene === "entered") await page.getByRole("button", { name: "Neue Aufgabe" }).click();
    if (scene.startsWith("line")) await page.getByRole("button", { name: "Neuer Chat" }).click();
    // the behaviour takes over once the browser is idle
    if (scene !== "picker" && !busy)
      await page.waitForFunction(
        (count) => document.querySelectorAll("[data-search-select] input[id^=ui-sdk]").length >= count,
        scene.startsWith("line") ? 1 : scene === "entered" ? 3 : 7,
      );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const field = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
const box = (page: Page, name: string) => field(page, name).locator("xpath=ancestor::*[@data-search-select]");
const chips = (page: Page, name: string) => box(page, name).locator(".k2-chip-text").allTextContents();
const rows = (page: Page) => page.getByRole("option").locator(".k2-mi-label").allTextContents();
const list = (page: Page) => page.locator("[data-k2-part='Select.list']");
const opened = async (page: Page) => {
  await list(page).waitFor({ state: "visible" });
  await settled(page);
};
/** Sets the text at once, so one search answers it, and waits for that answer. */
const search = async (page: Page, name: string, text: string, first: string) => {
  await field(page, name).fill(text);
  await page.getByRole("option", { name: first, exact: true }).waitFor();
  await page.waitForFunction((words) => window.__k2Loads!.at(-1)!.startsWith(`${words}|`), text);
  await settled(page);
};
const data = (page: Page, name: string) => page.evaluate((key) => new FormData(document.querySelector("form")!).getAll(key), name);
const places = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-field, .k2-input, .k2-chip, .k2-chip-text, .k2-av, .k2-input-end, .k2-input > input")].map(
      (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        // the server writes a space after some class names
        return `${element.className.trim() || element.tagName}: ${[x, y, width, height].map((side) => side.toFixed(2)).join(" ")}`;
      },
    ),
  );

for (const scene of ["form", "empty", "many"] as const)
  for (const width of [1440, 390])
    test(`${scene}, ${width} px: the server draws the chosen people with their names, and waking moves nothing`, async () => {
      let before: string[] = [];
      let picture: Buffer | undefined;
      const still = async (page: Page) => {
        before = await places(page);
        picture = await page.screenshot();
        if (scene === "form") {
          expect(await page.locator(".k2-chip-text").first().textContent()).toBe("Ada Brandt");
          expect(await page.getByRole("combobox", { name: "Vertretung" }).inputValue()).toBe("Ben Conrad");
        }
      };
      await withPage({ scene, width, asleep: still }, async (page) => {
        expect(await places(page)).toEqual(before);
        expect((await page.screenshot()).equals(picture!)).toBe(true);
        await shot(page, `people-${scene}-${width}`);
        // an empty searching field is exactly as high as an Input
        const height = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!.height;
        expect(await height(box(page, "Ansprechperson"))).toBe(await height(page.locator("[data-k2-part='Input']").first()));
        if (scene !== "many") expect(await height(box(page, "Themen"))).toBe(await height(page.locator("[data-k2-part='Input']").first()));
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    }, 30_000);

test("people are searched: nothing opens or loads before the first letter, and a choice closes the list and empties the text", async () => {
  await withPage({ scene: "empty" }, async (page) => {
    const height = (await box(page, "Zuständig").boundingBox())!.height;
    const people = field(page, "Zuständig");
    // a magnifier leads the field, and no arrow promises a list
    expect(await box(page, "Zuständig").locator(".ti-search").count()).toBe(1);
    expect(await box(page, "Zuständig").locator(".ti-chevron-down").count()).toBe(0);
    await people.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await people.click();
    await box(page, "Zuständig").click({ position: { x: 20, y: 18 } });
    await settled(page);
    expect(await list(page).count()).toBe(0);
    expect(await people.getAttribute("aria-expanded")).toBe("false");
    expect(await page.evaluate(() => window.__k2Loads)).toBeUndefined();
    await people.pressSequentially("a");
    await opened(page);
    // eight at once, and one more asked for, so the list knows of others
    expect(await page.evaluate(() => window.__k2Loads)).toEqual(["a|9"]);
    expect(await rows(page)).toEqual([
      "Ada Alt",
      "Ada Brandt",
      "Ada Conrad",
      "Ada Dörr",
      "Ada Engel",
      "Ada Falk",
      "Ada Gruber",
      "Ada Haas",
    ]);
    expect(await list(page).locator(".k2-select-note").textContent()).toBe("Nur die ersten 8. Genauer suchen zeigt andere.");
    const own = (await box(page, "Zuständig").boundingBox())!;
    const popup = (await list(page).boundingBox())!;
    expect(Math.abs(popup.width - own.width)).toBeLessThan(1);
    await shot(page, "people-open");
    // without a letter there is no search: the list goes and nothing more is asked for
    await page.keyboard.press("Backspace");
    await list(page).waitFor({ state: "detached" });
    await search(page, "Zuständig", "clara h", "Clara Haas");
    expect(await rows(page)).toEqual(["Clara Haas"]);
    expect(await list(page).locator(".k2-select-note").count()).toBe(0);
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await chips(page, "Zuständig")).toEqual(["Clara Haas"]);
    expect(await people.inputValue()).toBe("");
    // the words say behind the chip that the field searches, the focus stays for the next name, nothing else loaded
    expect(await people.getAttribute("placeholder")).toBe("Personen suchen");
    expect(await people.evaluate((input) => input === document.activeElement)).toBe(true);
    expect(await page.evaluate(() => window.__k2Loads)).toEqual(["a|9", "clara h|9"]);
    // a chip in the same row leaves the field its height
    expect((await box(page, "Zuständig").boundingBox())!.height).toBe(height);
    await search(page, "Zuständig", "ada c", "Ada Conrad");
    await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
    await list(page).waitFor({ state: "detached" });
    expect(await chips(page, "Zuständig")).toEqual(["Clara Haas", "Ada Conrad"]);
    expect(await people.inputValue()).toBe("");
    expect(await people.evaluate((input) => input === document.activeElement)).toBe(true);
    expect(await data(page, "assignees")).toEqual(["p27", "p02"]);
    // found again, a second press takes it back
    await search(page, "Zuständig", "ada c", "Ada Conrad");
    expect(await page.getByRole("option", { name: "Ada Conrad", exact: true }).getAttribute("aria-selected")).toBe("true");
    await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
    expect(await chips(page, "Zuständig")).toEqual(["Clara Haas"]);
    expect(await page.evaluate(() => window.__k2SelectChanges)).toEqual(["assignees", "assignees", "assignees"]);
  });
}, 30_000);

test("a press on an option takes it, also when the next answer comes before the press ends", async () => {
  await withPage({ scene: "empty" }, async (page) => {
    await search(page, "Zuständig", "ada", "Ada Alt");
    await page.getByRole("option", { name: "Ada Alt", exact: true }).hover();
    await field(page, "Zuständig").pressSequentially(" a");
    await page.mouse.down();
    // the list answers the longer text while the button is down
    await page.getByRole("option").nth(1).waitFor({ state: "detached" });
    await page.mouse.up();
    expect(await chips(page, "Zuständig")).toEqual(["Ada Alt"]);
  });
});

test("Enter on a name that is chosen already never takes it out: the next match is marked, or none", async () => {
  await withPage({ scene: "empty" }, async (page) => {
    const said = (words: string) =>
      page.waitForFunction(
        (text) => [...document.querySelectorAll("[data-k2-news]")].some((news) => news.textContent?.includes(text)),
        words,
      );
    const marked = () => page.locator("[role='option'][data-highlighted] .k2-mi-label").allTextContents();
    await search(page, "Zuständig", "ada", "Ada Alt");
    expect(await marked()).toEqual(["Ada Alt"]);
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    await said("Ada Alt hinzugefügt");
    // the same letters and Enter once more add the next person
    await search(page, "Zuständig", "ada", "Ada Alt");
    expect(await marked()).toEqual(["Ada Brandt"]);
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    expect(await chips(page, "Zuständig")).toEqual(["Ada Alt", "Ada Brandt"]);
    // the only match is chosen: nothing is marked, and Enter leaves it
    await search(page, "Zuständig", "ada al", "Ada Alt");
    expect(await marked()).toEqual([]);
    await page.keyboard.press("Enter");
    expect(await chips(page, "Zuständig")).toEqual(["Ada Alt", "Ada Brandt"]);
    // the arrow reaches it, and then Enter takes it out as a press does
    await page.keyboard.press("ArrowDown");
    expect(await marked()).toEqual(["Ada Alt"]);
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt"]);
    await said("Ada Alt entfernt");
  });
}, 30_000);

for (const width of [1440, 390])
  test(`${width} px: a list that opens with the focus shows its first page at once, stays for more, and Escape ends it`, async () => {
    await withPage({ scene: "entered", width, touch: width === 390 }, async (page) => {
      const people = field(page, "Zuständig");
      const topics = field(page, "Themen");
      const height = (await box(page, "Zuständig").boundingBox())!.height;
      // a list, not a search: the arrow at its end and no magnifier, with a chip and without one
      for (const name of ["Zuständig", "Themen", "Leitung"]) {
        expect(await box(page, name).locator(".ti-search").count()).toBe(0);
        expect(await box(page, name).locator(".ti-chevron-down").count()).toBe(1);
      }
      expect(await list(page).count()).toBe(0);
      expect(await page.evaluate(() => window.__k2Loads)).toBeUndefined();
      await people.click();
      await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Loads)).toEqual(["|9"]);
      expect((await rows(page)).length).toBe(8);
      expect(await page.getByRole("option", { name: "Ada Brandt", exact: true }).getAttribute("aria-selected")).toBe("true");
      await shot(page, `entered-people-${width}`);
      // several at once, with an empty search again after each
      await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
      expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt", "Ada Conrad"]);
      await list(page).waitFor();
      await search(page, "Zuständig", "clara h", "Clara Haas");
      await page.keyboard.press("Enter");
      await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
      expect(await people.inputValue()).toBe("");
      expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt", "Ada Conrad", "Clara Haas"]);
      // nothing is marked now, so a second Enter changes nothing
      await page.keyboard.press("Enter");
      expect((await chips(page, "Zuständig")).length).toBe(3);
      // Escape ends only the list, and the field stays closed until someone asks again
      await page.keyboard.press("Escape");
      await list(page).waitFor({ state: "detached" });
      await settled(page);
      await page.getByRole("dialog", { name: "Neue Aufgabe" }).waitFor();
      expect(await people.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await list(page).count()).toBe(0);
      await page.keyboard.press("ArrowDown");
      await opened(page);
      // another field takes its place: one list at a time (the open one may lie over it, so the keys go there)
      await page.keyboard.press("Shift+Tab");
      expect(await topics.evaluate((input) => input === document.activeElement)).toBe(true);
      await page.getByRole("option", { name: "Papierlieferanten", exact: true }).waitFor();
      await settled(page);
      expect(await list(page).count()).toBe(1);
      expect(await rows(page)).toEqual(["Markteinführung", "Papierlieferanten", "Café im Erdgeschoss"]);
      await page.getByRole("option", { name: "Papierlieferanten", exact: true }).click();
      expect(await chips(page, "Themen")).toEqual(["Papierlieferanten"]);
      // a chip on the first line leaves the field its height
      await settled(page);
      expect((await box(page, "Themen").boundingBox())!.height).toBe(height);
      await shot(page, `entered-topics-${width}`);
    });
  }, 30_000);

for (const width of [1440, 390])
  test(`${width} px: a field of one line keeps its height with every choice, and its list begins with the chosen ones`, async () => {
    await withPage({ scene: "line", width, touch: width === 390 }, async (page) => {
      const people = field(page, "Personen");
      const dialog = page.getByRole("dialog", { name: "Neuer Chat" });
      const places = async () => {
        await settled(page);
        return Promise.all([
          dialog.boundingBox(),
          box(page, "Personen").boundingBox(),
          page.getByRole("textbox", { name: "Name" }).boundingBox(),
        ]);
      };
      const names = () => people.getAttribute("placeholder");
      const before = await places();
      expect(await names()).toBe("Personen auswählen");
      await people.click();
      await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
      const eight = ["Alt", "Brandt", "Conrad", "Dörr", "Engel", "Falk", "Gruber", "Haas"].map((family) => `Ada ${family}`);
      // the list stays open and nothing changes its place while a person picks
      for (const name of eight.toReversed()) await page.getByRole("option", { name, exact: true }).click();
      expect(await rows(page)).toEqual(eight);
      // the newest stands first: the line is cut at its end
      expect(await names()).toBe(eight.join(", "));
      // typing takes the place of the names, and a choice brings them back
      await search(page, "Personen", "clara h", "Clara Haas");
      await page.keyboard.press("Enter");
      await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
      expect(await people.inputValue()).toBe("");
      const nine = ["Clara Haas", ...eight];
      expect((await rows(page)).slice(0, 9)).toEqual(nine);
      // Backspace shows nothing it could take, so it takes nothing
      await page.keyboard.press("Backspace");
      expect(await names()).toBe(nine.join(", "));
      await shot(page, `line-open-${width}`);
      // the list is where a chosen one is taken out again, and it stays in its place there
      const eightLeft = nine.filter((name) => name !== "Ada Conrad");
      await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
      expect(await names()).toBe(eightLeft.join(", "));
      expect((await rows(page)).slice(0, 9)).toEqual(nine);
      // chosen again they are the newest in the field, while their row still stays
      await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
      expect(await names()).toBe(["Ada Conrad", ...eightLeft].join(", "));
      expect((await rows(page)).slice(0, 9)).toEqual(nine);
      await page.getByRole("option", { name: "Ada Conrad", exact: true }).click();
      await page.keyboard.press("Escape");
      await list(page).waitFor({ state: "detached" });
      expect(await places()).toEqual(before);
      const described = await people.evaluate((input) =>
        (input.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent),
      );
      expect(described).toEqual(["Sie sehen den Chat.", `8 ausgewählt ${eightLeft.join(", ")}`]);
      await shot(page, `line-closed-${width}`);
      // opened again, the chosen ones lead the list, all marked
      await page.keyboard.press("ArrowDown");
      await opened(page);
      expect((await rows(page)).slice(0, 8)).toEqual(eightLeft);
      expect(await list(page).locator('[aria-selected="true"]').count()).toBe(8);
    });
  }, 30_000);

test("a field of one line keeps the name and the face of someone taken out, and says only what changed", async () => {
  await withPage({ scene: "line-filled" }, async (page) => {
    const names = () => field(page, "Personen").getAttribute("placeholder");
    const row = (name: string) => page.getByRole("option", { name, exact: true });
    /** Presses the row; what is heard within a second after it, once the last words are gone. */
    const press = async (name: string) => {
      await page.evaluate(() => {
        for (const region of document.querySelectorAll("[data-k2-news]")) region.textContent = "";
      });
      await row(name).click();
      await page.waitForTimeout(600);
      return (await page.locator("[data-k2-news='polite']").allTextContents()).join("").trim();
    };
    await field(page, "Personen").click();
    await row("Ada Alt").waitFor();
    // the page gave no name for the second value: its code is no row
    expect((await rows(page)).slice(0, 2)).toEqual(["Jonas Falk", "Ada Alt"]);
    const face = await row("Jonas Falk").locator(".k2-av").innerHTML();
    for (const again of [false, true]) {
      if (again) {
        await page.keyboard.press("Escape");
        await list(page).waitFor({ state: "detached" });
        await field(page, "Personen").click();
        await row("Ada Alt").waitFor();
      }
      expect(await press("Jonas Falk")).toBe("Jonas Falk entfernt");
      expect(await names()).not.toContain("Jonas Falk");
      expect(await row("Jonas Falk").getAttribute("aria-selected")).toBe("false");
      expect(await row("Jonas Falk").locator(".k2-av").innerHTML()).toBe(face);
      expect(await press("Jonas Falk")).toBe("Jonas Falk hinzugefügt");
      expect(await names()).toContain("Jonas Falk");
      expect(await row("Jonas Falk").getAttribute("aria-selected")).toBe("true");
    }
    expect(await press("Ada Alt")).toBe("Ada Alt hinzugefügt");
    // the page takes no fourth one, so nobody hears that there is one
    expect(await press("Ada Brandt")).toBe("");
    expect(await row("Ada Brandt").getAttribute("aria-selected")).toBe("false");
  });
}, 30_000);

test("a list that opens with the focus: Tab opens the next field's, the arrow closes and opens it, one choice closes it", async () => {
  await withPage({ scene: "entered" }, async (page) => {
    const active = (name: string) => field(page, name).evaluate((input) => input === document.activeElement);
    await page.getByRole("textbox", { name: "Titel" }).focus();
    await page.keyboard.press("Tab");
    await page.getByRole("option", { name: "Papierlieferanten", exact: true }).waitFor();
    // nothing is marked, so Tab and Enter choose nothing unasked
    expect(await visibleCount(page.locator("[role='option'][data-highlighted]"))).toBe(0);
    await page.keyboard.press("Tab");
    await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
    expect(await active("Zuständig")).toBe(true);
    expect(await chips(page, "Themen")).toEqual([]);
    await page.keyboard.press("Tab");
    expect(await active("Leitung")).toBe(true);
    await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await field(page, "Leitung").inputValue()).toBe("Ada Alt");
    expect(await list(page).count()).toBe(0);
    // the arrow of a field nobody is in opens it; pressed again it closes
    const arrow = box(page, "Themen").locator(".k2-select-open");
    await arrow.click();
    await page.getByRole("option", { name: "Papierlieferanten", exact: true }).waitFor();
    await settled(page);
    expect(await list(page).count()).toBe(1);
    await arrow.click();
    await list(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await list(page).count()).toBe(0);
  });
}, 30_000);

test("a list that opens with the focus says that it failed, and one press asks again", async () => {
  await withPage({ scene: "entered" }, async (page) => {
    await page.evaluate(() => {
      window.__k2LoadFails = true;
    });
    await field(page, "Zuständig").click();
    const retry = list(page).getByRole("button", { name: "Erneut versuchen" });
    await retry.waitFor();
    await page.evaluate(() => {
      window.__k2LoadFails = false;
    });
    await retry.click();
    await page.getByRole("option", { name: "Ada Alt", exact: true }).waitFor();
    expect(await field(page, "Zuständig").evaluate((input) => input === document.activeElement)).toBe(true);
  });
}, 30_000);

test("a list of many options can be looked through, not only searched", async () => {
  await withPage({ scene: "long" }, async (page) => {
    await field(page, "Themen").click();
    await opened(page);
    expect((await rows(page)).length).toBe(50);
    expect(await list(page).locator(".k2-select-note").textContent()).toBe("Nur die ersten 50. Genauer suchen zeigt andere.");
  });
}, 30_000);

test("options the page has are a list: a press opens it, it stays for more, and a colour is the ground of its chip", async () => {
  await withPage({}, async (page) => {
    const topics = field(page, "Themen");
    expect(await box(page, "Themen").locator(".ti-chevron-down").count()).toBe(1);
    expect(await box(page, "Themen").locator(".ti-search").count()).toBe(0);
    await topics.click();
    await opened(page);
    expect(await rows(page)).toEqual(["Markteinführung", "Papierlieferanten", "Café im Erdgeschoss"]);
    await topics.pressSequentially("papier");
    await page.getByRole("option", { name: "Markteinführung", exact: true }).waitFor({ state: "detached" });
    expect(await rows(page)).toEqual(["Papierlieferanten"]);
    await page.keyboard.press("Enter");
    // the text is empty again, the list open with every option, and nothing is marked: Enter changes nothing
    await page.getByRole("option", { name: "Markteinführung", exact: true }).waitFor();
    await page.keyboard.press("Enter");
    expect(await topics.inputValue()).toBe("");
    expect(await chips(page, "Themen")).toEqual(["Markteinführung", "Papierlieferanten"]);
    expect(await topics.getAttribute("placeholder")).toBeNull();
    await settled(page);
    await shot(page, "topics-open");
    const grounds = await box(page, "Themen")
      .locator(".k2-chip")
      .evaluateAll((all) => {
        const probe = document.createElement("div");
        all[0]!.append(probe);
        const mixed = ["#2563eb", "#7c3aed"].map((colour) => {
          probe.style.background = `color-mix(in srgb, ${colour} 12%, var(--k2-surface))`;
          return getComputedStyle(probe).backgroundColor;
        });
        probe.remove();
        return { chips: all.map((chip) => getComputedStyle(chip).backgroundColor), mixed };
      });
    expect(grounds.chips).toEqual(grounds.mixed);
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await page.keyboard.press("ArrowDown");
    await opened(page);
  });
}, 30_000);

test("the keys: arrows, Home and End move, Backspace takes the last chip, the arrow left reaches a chip, Tab leaves", async () => {
  await withPage({}, async (page) => {
    const people = field(page, "Zuständig");
    const marked = () =>
      people.evaluate(
        (input) => document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.getAttribute("aria-label") ?? null,
      );
    await people.pressSequentially("a");
    await opened(page);
    await page.keyboard.press("End");
    expect(await marked()).toBe("Ada Haas");
    await page.keyboard.press("Home");
    expect(await marked()).toBe("Ada Alt");
    await page.keyboard.press("ArrowDown");
    expect(await marked()).toBe("Ada Brandt");
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await page.keyboard.press("Backspace");
    expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt"]);
    await page.keyboard.press("ArrowLeft");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Ada Brandt");
    await page.keyboard.press("Delete");
    expect(await chips(page, "Zuständig")).toEqual([]);
    expect(await people.evaluate((input) => input === document.activeElement)).toBe(true);
    await people.pressSequentially("ben");
    await opened(page);
    await page.keyboard.press("Tab");
    await list(page).waitFor({ state: "detached" });
    // leaving takes nothing and leaves no text behind
    expect(await people.inputValue()).toBe("");
    expect(await chips(page, "Zuständig")).toEqual([]);
    expect(await field(page, "Team").evaluate((input) => input === document.activeElement)).toBe(true);
    // keys of an input method's composition choose nothing
    await field(page, "Team").pressSequentially("ben");
    await page.getByRole("option", { name: "Ben Alt", exact: true }).waitFor();
    await field(page, "Team").dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    expect(await chips(page, "Team")).toEqual(["Ada Alt"]);
  });
}, 30_000);

test("one person: typing takes the name's place, Escape puts it back, a choice closes, and it can be cleared", async () => {
  await withPage({}, async (page) => {
    const deputy = field(page, "Vertretung");
    expect(await deputy.inputValue()).toBe("Ben Conrad");
    await deputy.click();
    await settled(page);
    expect(await list(page).count()).toBe(0);
    await page.keyboard.type("greta");
    await page.getByRole("option", { name: "Greta Alt", exact: true }).waitFor();
    expect(await deputy.inputValue()).toBe("greta");
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    expect(await deputy.inputValue()).toBe("Ben Conrad");
    // an emptied name comes back the same way, though no list was open
    await deputy.click();
    await page.keyboard.press("Backspace");
    expect(await deputy.inputValue()).toBe("");
    await settled(page);
    expect(await list(page).count()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await deputy.inputValue()).toBe("Ben Conrad");
    await deputy.click();
    await page.keyboard.type("greta");
    await page.getByRole("option", { name: "Greta Alt", exact: true }).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await list(page).waitFor({ state: "detached" });
    expect(await deputy.inputValue()).toBe("Greta Brandt");
    expect(await deputy.evaluate((input) => input === document.activeElement)).toBe(true);
    expect(await data(page, "deputy")).toEqual(["p61"]);
    await box(page, "Vertretung").getByRole("button", { name: "Leeren" }).click();
    expect(await deputy.inputValue()).toBe("");
    expect(await data(page, "deputy")).toEqual([""]);
    // a required person has no way to none
    await search(page, "Ansprechperson", "ada a", "Ada Alt");
    await page.getByRole("option", { name: "Ada Alt", exact: true }).click();
    expect(await field(page, "Ansprechperson").inputValue()).toBe("Ada Alt");
    expect(await box(page, "Ansprechperson").getByRole("button", { name: "Leeren" }).count()).toBe(0);
  });
}, 30_000);

test("nothing found is one line, a failure says so once and can be tried again, a slow load shows its rows", async () => {
  await withPage({}, async (page) => {
    await field(page, "Zuständig").pressSequentially("xyz");
    await list(page).getByText("Niemand gefunden").waitFor();
    await settled(page);
    expect(await list(page).textContent()).toBe("Niemand gefunden");
    // assistive technology hears the same line
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[aria-live]")].some((region) => region.textContent?.trim() === "Niemand gefunden"),
    );
    expect((await list(page).boundingBox())!.height).toBeLessThan(48);
    await shot(page, "people-none");
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.__k2LoadFails = true;
    });
    await field(page, "Zuständig").pressSequentially("ben");
    await list(page).getByText("Laden fehlgeschlagen.").waitFor();
    expect(await list(page).textContent()).toBe("Laden fehlgeschlagen. Erneut versuchen");
    await shot(page, "people-failed");
    await page.evaluate(() => {
      window.__k2LoadFails = false;
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.getByRole("option", { name: "Ben Alt", exact: true }).waitFor();
    expect(await field(page, "Zuständig").inputValue()).toBe("ben");
    // this load ends only when the next search takes its place
    await page.evaluate(() => {
      window.__k2LoadMs = 60_000;
    });
    await field(page, "Zuständig").pressSequentially(" c");
    await list(page).locator(".k2-lookup-skel").waitFor();
    // Enter asks for the typed text and never takes a match of the earlier one
    await page.keyboard.press("Enter");
    expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt", "Maximiliane-Henriette von Hohenstein-Wittgenau zu Lauterbach"]);
    await page.evaluate(() => {
      window.__k2LoadMs = 10;
    });
    await field(page, "Zuständig").pressSequentially("o");
    await page.getByRole("option", { name: "Ben Conrad", exact: true }).waitFor();
    expect(await page.evaluate(() => window.__k2Aborted)).toContain("ben c");
    expect(await rows(page)).toEqual(["Ben Conrad"]);
  });
}, 30_000);

test("a form checks, sends and resets it like any other control", async () => {
  await withPage({}, async (page) => {
    await page.getByRole("button", { name: "Speichern" }).click();
    // the required person is missing: nothing is sent, and the focus is in that field
    expect(await page.evaluate(() => window.__k2SelectSent)).toBeUndefined();
    expect(await field(page, "Ansprechperson").evaluate((input) => input === document.activeElement)).toBe(true);
    await search(page, "Ansprechperson", "ida", "Ida Alt");
    await page.keyboard.press("Enter");
    await field(page, "Zuständig").press("Backspace");
    await field(page, "Themen").pressSequentially("cafe");
    await page.getByRole("option", { name: "Café im Erdgeschoss", exact: true }).click();
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Speichern" }).click();
    expect(await page.evaluate(() => window.__k2SelectSent)).toEqual([
      ["title", "Messestand planen"],
      ["assignees", "p01"],
      ["team", "p00"],
      ["contact", "p80"],
      ["deputy", "p12"],
      ["topics", "launch"],
      ["topics", "cafe"],
      ["priority", "urgent"],
    ]);
    await box(page, "Vertretung").getByRole("button", { name: "Leeren" }).click();
    await field(page, "Zuständig").pressSequentially("ada");
    await page.getByRole("button", { name: "Zurücksetzen" }).click();
    await settled(page);
    expect(await chips(page, "Zuständig")).toEqual(["Ada Brandt", "Maximiliane-Henriette von Hohenstein-Wittgenau zu Lauterbach"]);
    expect(await field(page, "Zuständig").inputValue()).toBe("");
    expect(await field(page, "Vertretung").inputValue()).toBe("Ben Conrad");
    expect(await field(page, "Ansprechperson").inputValue()).toBe("");
    expect(await data(page, "assignees")).toEqual(["p01", "long"]);
    expect(await data(page, "deputy")).toEqual(["p12"]);
    expect(await data(page, "topics")).toEqual(["launch"]);
    // the caller holds the team: a reset leaves its value as it is
    expect(await data(page, "team")).toEqual(["p00"]);
  });
}, 30_000);

test("in a dialog Escape closes the list first and the dialog after it; a chip's button removes it and says so", async () => {
  await withPage({}, async (page) => {
    await page.getByRole("button", { name: "Personen hinzufügen" }).click();
    const dialog = page.getByRole("dialog", { name: "Personen hinzufügen" });
    await dialog.waitFor();
    await search(page, "Personen", "ada a", "Ada Alt");
    await page.getByRole("option", { name: "Ada Alt", exact: true }).click();
    await list(page).waitFor({ state: "detached" });
    await search(page, "Personen", "ben", "Ben Alt");
    await shot(page, "people-dialog");
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await dialog.waitFor({ state: "visible" });
    await dialog.getByRole("button", { name: "Entfernen: Ada Alt" }).click();
    expect(await chips(page, "Personen")).toEqual([]);
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-k2-news]")].some((news) => news.textContent?.includes("Ada Alt entfernt")),
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  });
}, 30_000);

test("long names end inside their chip, many chips make the field taller and never wider", async () => {
  await withPage({ scene: "many" }, async (page) => {
    const team = (await box(page, "Team").boundingBox())!;
    const title = (await page.locator("[data-k2-part='Input']").first().boundingBox())!;
    expect(team.width).toBe(title.width);
    expect(team.height).toBeGreaterThan(title.height);
    const long = box(page, "Team").locator(".k2-chip", { hasText: "Maximiliane" });
    expect((await long.boundingBox())!.width).toBeLessThanOrEqual(260);
    expect((await long.boundingBox())!.height).toBe(24);
    expect(await long.locator(".k2-chip-text").evaluate((text) => text.scrollWidth > text.clientWidth)).toBe(true);
    await search(page, "Team", "ad", "Ada Alt");
    await shot(page, "people-many");
  });
}, 30_000);

for (const dark of [false, true])
  test(`390 px${dark ? ", dark" : ""}: every target takes a finger, the text is 16 px, the list keeps inside the screen`, async () => {
    await withPage({ scene: "many", width: 390, dark, touch: true }, async (page) => {
      expect(await field(page, "Team").evaluate((input) => getComputedStyle(input).fontSize)).toBe("16px");
      const remove = box(page, "Team").locator(".k2-chip-x").first();
      // the button's own box and what its ::after adds around it
      const target = await remove.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const hits = (dx: number, dy: number) => document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy) === button;
        return [hits(-21, 0), hits(21, 0), hits(0, -21), hits(0, 21)];
      });
      expect(target).toEqual([true, true, true, true]);
      await field(page, "Team").tap();
      await search(page, "Team", "ad", "Ada Alt");
      for (const row of await page.getByRole("option").all())
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(touchTargetMin);
      const popup = (await list(page).boundingBox())!;
      expect(popup.x).toBeGreaterThanOrEqual(0);
      expect(popup.x + popup.width).toBeLessThanOrEqual(390);
      expect(popup.y + popup.height).toBeLessThanOrEqual(900);
      await shot(page, `people-390${dark ? "-dark" : ""}`);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 30_000);

test("a plain Select shows an option's icon in its list and in the closed field, without a search", async () => {
  await withPage({}, async (page) => {
    const priority = page.locator("[data-select]");
    expect(await priority.locator(".k2-mi-lead > .ti-alert-circle").count()).toBe(1);
    const before = await priority.boundingBox();
    await priority.click();
    await page.getByRole("option", { name: "Niedrig", exact: true }).waitFor();
    await settled(page);
    expect(await page.getByRole("option").locator(".k2-mi-lead").count()).toBe(4);
    await shot(page, "priority-open");
    await page.getByRole("option", { name: "Niedrig", exact: true }).click();
    expect(await priority.locator(".k2-mi-lead > .ti-arrow-down").count()).toBe(1);
    expect(await priority.innerText()).toBe("Niedrig");
    await settled(page);
    expect(await priority.boundingBox()).toEqual(before);
  });
}, 30_000);

test("what a person types before the page wakes is kept and searched", async () => {
  await withPage(
    { scene: "empty", asleep: (page) => page.locator("[data-search-select] input").first().pressSequentially("edda") },
    async (page) => {
      await page.getByRole("option", { name: "Edda Alt", exact: true }).waitFor();
      expect(await field(page, "Zuständig").inputValue()).toBe("edda");
      expect(await field(page, "Zuständig").evaluate((input) => input === document.activeElement)).toBe(true);
    },
  );
}, 30_000);

test("Picker opens on the value, keeps its list in place and returns focus", async () => {
  await withPage({ scene: "picker" }, async (page) => {
    const trigger = page.getByRole("button", { name: /Team/ });
    const face = await trigger.locator(".k2-av").boundingBox();
    await trigger.click();
    const panel = page.locator(".k2-picker");
    const input = panel.getByRole("combobox");
    const rows = panel.getByRole("option");
    await rows.first().waitFor();
    await settled(page);
    expect(await page.evaluate(() => window.__k2Loads)).toEqual(["|9"]);
    expect(await input.evaluate((el) => document.activeElement === el)).toBe(true);
    const chip = await panel.locator(".k2-chip .k2-av").boundingBox();
    expect(Math.abs(chip!.x - face!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(chip!.y + chip!.height / 2 - face!.y - face!.height / 2)).toBeLessThanOrEqual(1);
    const first = await rows.first().boundingBox();
    // What each frame shows, read once it is painted: the chips take new lines, the list under the pointer never moves.
    // A click can come between a frame and its reading. The panel takes its new place in the next frame, so until then
    // the page holds what nobody sees, and such a reading does not count.
    await page.evaluate(() => {
      const tops: number[] = [];
      const painted = new MessageChannel();
      let clicked = false;
      document.addEventListener("click", () => (clicked = true), true);
      painted.port1.onmessage = () => {
        const row = document.querySelector(".k2-picker [role=option]");
        if (row && !clicked) tops.push(row.getBoundingClientRect().top);
        requestAnimationFrame(() => {
          clicked = false;
          painted.port2.postMessage(0);
        });
      };
      painted.port2.postMessage(0);
      Object.assign(window, { __k2Tops: tops });
    });
    for (const index of [2, 3, 4]) await rows.nth(index).click();
    await settled(page);
    const tops = await page.evaluate(() => (window as typeof window & { __k2Tops: number[] }).__k2Tops);
    expect(tops.length).toBeGreaterThan(3);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    expect(await panel.locator(".k2-chip").count()).toBe(4);
    expect(Math.abs((await rows.first().boundingBox())!.y - first!.y)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Backspace");
    expect(await panel.locator(".k2-chip").count()).toBe(3);
    await input.fill("Finn");
    await rows.first().filter({ hasText: "Finn Alt" }).waitFor();
    await page.keyboard.press("Enter");
    expect(await input.inputValue()).toBe("");
    expect(await panel.locator(".k2-chip").last().textContent()).toContain("Finn Alt");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await settled(page);
    expect(await trigger.evaluate((el) => document.activeElement === el)).toBe(true);
    await trigger.evaluate((el) => {
      if (el.parentElement) el.parentElement.style.left = "90%";
    });
    await trigger.click();
    await rows.first().waitFor();
    await settled(page);
    const box = await panel.boundingBox();
    expect(box!.width).toBe(360);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1432);
    // A shadow does not part two dark surfaces: there the panel draws the hairline of every menu, at the same width.
    const edge = () =>
      panel.evaluate((el) => {
        const line = document.createElement("i");
        line.style.color = "var(--k2-line)";
        el.append(line);
        const color = getComputedStyle(line).color;
        line.remove();
        return getComputedStyle(el).boxShadow.includes(`${color} 0px 0px 0px 1px`);
      });
    expect(await edge()).toBe(false);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    expect(await edge()).toBe(true);
    expect((await panel.boundingBox())!.width).toBe(360);
    await page.mouse.click(10, 10);
    await panel.waitFor({ state: "hidden" });
  });
}, 30_000);

test("a Picker in a narrow window shows the option Enter takes to a mouse and the keys; a finger sees none", async () => {
  const marked = (page: Page) => page.locator(".k2-picker [role=option][data-highlighted]");
  const fill = (page: Page) => marked(page).evaluate((row) => getComputedStyle(row).backgroundColor);
  const none = "rgba(0, 0, 0, 0)";
  await withPage({ scene: "picker", width: 800 }, async (page) => {
    const rows = page.locator(".k2-picker [role=option]");
    await page.getByRole("button", { name: /Team/ }).focus();
    await page.keyboard.press("Enter");
    await rows.first().waitFor();
    await settled(page);
    expect(await fill(page)).not.toBe(none);
    await page.keyboard.press("ArrowDown");
    await settled(page);
    const name = await marked(page).locator(".k2-mi-label").textContent();
    expect(name).toBe(await rows.nth(1).locator(".k2-mi-label").textContent());
    expect(await fill(page)).not.toBe(none);
    await shot(page, "picker-keyboard-800");
    // what is marked is what Enter takes: Ada Brandt was chosen, so the mark's own person changes
    const chosen = () => page.locator(".k2-picker .k2-chip-text").allTextContents();
    const before = await chosen();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await chosen()).toEqual(before.includes(name!) ? before.filter((each) => each !== name) : [...before, name!]);
    // the pointer marks the row it stands on, as in a wide window
    await rows.nth(4).hover();
    await settled(page);
    expect(await rows.nth(4).getAttribute("data-highlighted")).not.toBeNull();
    expect(await fill(page)).not.toBe(none);
  });
  for (const width of [390, 800])
    await withPage({ scene: "picker", width, touch: true }, async (page) => {
      await page.getByRole("button", { name: /Team/ }).tap();
      await page.locator(".k2-picker [role=option]").first().waitFor();
      await settled(page);
      expect(await fill(page)).toBe(none);
      await shot(page, `picker-touch-${width}`);
    });
}, 30_000);

test("Picker retries in a phone sheet that keeps its height", async () => {
  await withPage({ scene: "picker", width: 390, touch: true }, async (page) => {
    await page.evaluate(() => {
      window.__k2LoadFails = true;
    });
    await page.getByRole("button", { name: /Team/ }).tap();
    const panel = page.locator(".k2-picker");
    const retry = panel.getByRole("button", { name: "Erneut versuchen" });
    await retry.waitFor();
    await settled(page);
    const height = (await panel.boundingBox())!.height;
    await page.evaluate(() => {
      window.__k2LoadFails = false;
    });
    await retry.tap();
    await panel.getByRole("option").first().waitFor();
    await settled(page);
    expect((await panel.boundingBox())!.height).toBe(height);
    expect((await panel.getByRole("option").first().boundingBox())!.height).toBe(44);
    for (const index of [2, 3, 4]) await panel.getByRole("option").nth(index).tap();
    await settled(page);
    expect((await panel.boundingBox())!.height).toBe(height);
    await panel.getByRole("combobox").fill("missing");
    await panel.getByText("Niemand gefunden").waitFor();
    expect((await panel.boundingBox())!.height).toBe(height);
  });
}, 30_000);

// Once the browser is idle the field's behaviour takes over, as a new element: between the start of a press and its end
// that would leave the `click` to nobody (#6872).
declare global {
  interface Window {
    __k2Idle?: (() => void)[];
  }
}
/** The browser is idle now: what waited for it runs. */
const idle = async (page: Page) => {
  await page.evaluate(() => {
    for (const run of window.__k2Idle!.splice(0)) run();
  });
  await settled(page);
};
const woken = (page: Page, name: string) => box(page, name).locator("input[id^=ui-sdk]");
const focused = (page: Page, name: string) => field(page, name).evaluate((input) => input === document.activeElement);
/** A point of the field beside its chips, where a press belongs to its text. */
const point = async (page: Page, name: string) => {
  const { x, y, height } = (await field(page, name).boundingBox())!;
  return { x: x + 5, y: y + height / 2 };
};
const down = async (page: Page, name: string, button: "left" | "right" = "left") => {
  const { x, y } = await point(page, name);
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
};

test("a press that begins before the field wakes opens its list once it ends, however long it was held", async () => {
  await withPage({ busy: true }, async (page) => {
    await down(page, "Themen");
    await idle(page);
    // the others woke; the pressed one waits
    await woken(page, "Zuständig").waitFor();
    expect(await woken(page, "Themen").count()).toBe(0);
    await page.mouse.up();
    await opened(page);
    expect(await woken(page, "Themen").count()).toBe(1);
    expect(await focused(page, "Themen")).toBe(true);
    expect(await list(page).count()).toBe(1);
  });
});

test("text typed while the button is down stays, and the list answers it", async () => {
  await withPage({ busy: true }, async (page) => {
    await down(page, "Themen");
    await page.keyboard.type("caf");
    await idle(page);
    await page.mouse.up();
    await opened(page);
    await woken(page, "Themen").waitFor();
    expect(await field(page, "Themen").inputValue()).toBe("caf");
    expect(await rows(page)).toEqual(["Café im Erdgeschoss"]);
    expect(await focused(page, "Themen")).toBe(true);
  });
});

test("a press that ends outside the field opens nothing, and the field wakes", async () => {
  await withPage({ busy: true }, async (page) => {
    await down(page, "Themen");
    await idle(page);
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await woken(page, "Themen").waitFor();
    await settled(page);
    expect(await list(page).count()).toBe(0);
    expect(await focused(page, "Themen")).toBe(true);
  });
});

test("a press whose end never reaches the page does not keep the field asleep, and another button holds nothing", async () => {
  // a finger that scrolls, another window that takes the pointer, a context menu
  for (const end of ["pointercancel", "blur", "contextmenu"] as const)
    await withPage({ busy: true }, async (page) => {
      await down(page, "Themen");
      await idle(page);
      expect(await woken(page, "Themen").count()).toBe(0);
      await page.evaluate((type) => {
        window.dispatchEvent(type === "blur" ? new FocusEvent(type) : new PointerEvent(type, { pointerId: 1 }));
      }, end);
      await woken(page, "Themen").waitFor();
    });
  await withPage({ busy: true }, async (page) => {
    await down(page, "Themen", "right");
    await idle(page);
    await woken(page, "Themen").waitFor();
  });
}, 30_000);

// The browser finds the target of a tap when the finger leaves, so it reaches the woken field.
test("a tap during which the field wakes opens the list", async () => {
  await withPage({ busy: true, touch: true }, async (page) => {
    await page.evaluate(() =>
      addEventListener(
        "touchstart",
        () => {
          for (const run of window.__k2Idle!.splice(0)) run();
        },
        true,
      ),
    );
    await field(page, "Themen").tap();
    await opened(page);
    await woken(page, "Themen").waitFor();
    expect(await focused(page, "Themen")).toBe(true);
    expect(await list(page).count()).toBe(1);
  });
});

// Only Chromium can hold a finger down from a test.
test.if(browserName === "chromium")("a finger that rests on the field while it wakes opens the list when it leaves", async () => {
  await withPage({ busy: true, touch: true }, async (page) => {
    const finger = await page.context().newCDPSession(page);
    await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await point(page, "Themen")] });
    await idle(page);
    await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await opened(page);
    await woken(page, "Themen").waitFor();
    expect(await focused(page, "Themen")).toBe(true);
    expect(await list(page).count()).toBe(1);
  });
});

type Moment = "pointerdown" | "touchstart" | "pointerup" | "touchend";
/** The dialog with its one field, not woken yet, and `when` of a touch as the moment the browser turns idle. */
const openTopics = async (page: Page, when: Moment | "held") => {
  await page.getByRole("button", { name: "Themen zuweisen" }).click();
  await field(page, "Themen").waitFor();
  await settled(page);
  if (when !== "held")
    await page.evaluate(
      (type) =>
        addEventListener(
          type,
          () => {
            for (const run of window.__k2Idle!.splice(0)) run();
          },
          true,
        ),
      when,
    );
};
const stillOpen = async (page: Page) => {
  await opened(page);
  await woken(page, "Themen").waitFor();
  expect(await page.getByRole("dialog").count()).toBe(1);
  expect(await focused(page, "Themen")).toBe(true);
  expect(await list(page).count()).toBe(1);
};

// A tap's `click` comes after the finger left. A field replaced before it takes the click with it, and a dialog around
// the field reads that as a press beside itself.
for (const width of [1440, 390])
  for (const when of ["pointerdown", "touchstart", "pointerup", "touchend"] as const)
    test(`${width} px: a tap on a field in a dialog that wakes at ${when} opens the list and keeps the dialog`, async () => {
      await withPage({ scene: "dialog", width, busy: true, touch: true }, async (page) => {
        await openTopics(page, when);
        await field(page, "Themen").tap();
        await stillOpen(page);
      });
    });

for (const width of [1440, 390])
  test.if(browserName === "chromium")(
    `${width} px: a finger that rests on a field in a dialog while it wakes keeps the dialog`,
    async () => {
      await withPage({ scene: "dialog", width, busy: true, touch: true }, async (page) => {
        await openTopics(page, "held");
        const finger = await page.context().newCDPSession(page);
        await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await point(page, "Themen")] });
        await idle(page);
        await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await stillOpen(page);
      });
    },
  );

// A finger that rested or moved a little may send no `click`.
test("a touch press that ends without a click still lets the field wake", async () => {
  await withPage({ busy: true }, async (page) => {
    const finger = { pointerId: 7, pointerType: "touch", button: 0, bubbles: true };
    await field(page, "Themen").dispatchEvent("pointerdown", finger);
    await idle(page);
    expect(await woken(page, "Themen").count()).toBe(0);
    await field(page, "Themen").dispatchEvent("pointerup", finger);
    await woken(page, "Themen").waitFor();
  });
});

// These two keep their element when the browser is idle; only what stands in the list is loaded then.
test("a press on a plain Select or a Picker while the browser turns idle opens its list", async () => {
  await withPage({ busy: true }, async (page) => {
    const priority = page.getByRole("combobox", { name: "Priorität" });
    const { x, y } = (await priority.boundingBox())!;
    await page.mouse.move(x + 20, y + 10);
    await page.mouse.down();
    await idle(page);
    await page.mouse.up();
    await page.getByRole("option", { name: "Niedrig" }).waitFor();
  });
  await withPage({ scene: "picker", busy: true }, async (page) => {
    await page.getByRole("button", { name: /Team/ }).hover();
    await page.mouse.down();
    await idle(page);
    await page.mouse.up();
    await page.getByRole("option", { name: "Ada Alt" }).waitFor();
  });
}, 30_000);

// A field of one line chooses who gets into a chat (review of #7152: a press added a person whom nobody chose). A choice
// empties the text, and other rows come under the resting pointer: the second press of a double click means nobody there.
type Point = { x: number; y: number };
/** The hundred people of the fixture, by name. */
const everybody = ["Ada", "Ben", "Clara", "Dario", "Edda", "Finn", "Greta", "Henri", "Ida", "Jonas"].flatMap((given) =>
  ["Alt", "Brandt", "Conrad", "Dörr", "Engel", "Falk", "Gruber", "Haas", "Ilić", "Jung"].map((family) => `${given} ${family}`),
);
/** A press at this point; `count` is what the browser of a real mouse says for the second one of a double click: 2. */
const pressAt = async (page: Page, touch: boolean, { x, y }: Point, count = 1) => {
  if (touch) return page.touchscreen.tap(x, y);
  await page.mouse.move(x, y);
  await page.mouse.down({ clickCount: count });
  await page.mouse.up({ clickCount: count });
};
const middle = async (row: Locator): Promise<Point> => {
  await row.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await row.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};
/** Opens the list of the field and gives what it holds, in the order of choice, and the way to search in it. */
const enter = async (page: Page) => {
  const input = field(page, "Personen");
  await input.click();
  await page.getByRole("option").first().waitFor();
  const holds = async () =>
    ((await input.getAttribute("placeholder")) ?? "")
      .split(", ")
      .filter((each) => each !== "Personen auswählen")
      .toReversed();
  /** The middle of the only row that matches. */
  const find = async (text: string) => {
    await input.fill(text);
    const row = page.getByRole("option", { name: text, exact: true });
    await row.waitFor();
    await page.waitForFunction((words) => {
      const all = [...document.querySelectorAll('[role="option"]')];
      return all.length === 1 && all[0]!.getAttribute("aria-label") === words;
    }, text);
    await settled(page);
    return middle(row);
  };
  /** The list has started over with the first entries. */
  const again = async (text: string) => {
    await page.waitForFunction((words) => {
      const all = [...document.querySelectorAll('[role="option"]')];
      return all.length > 1 && all.some((row) => row.getAttribute("aria-label") !== words);
    }, text);
  };
  /** Searches for another text without touching the list, and waits until the page has the answer. */
  const answer = async (text: string) => {
    const asked = await page.evaluate(() => {
      window.__k2LoadMs = 0;
      return window.__k2Loads!.length;
    });
    await input.evaluate((element, words) => {
      if (!(element instanceof HTMLInputElement)) return;
      element.value = words;
      element.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }, text);
    await page.waitForFunction((before) => window.__k2Loads!.length > before, asked);
    await settled(page);
  };
  return { input, holds, find, again, answer };
};

for (const width of [1440, 390])
  test(`${width} px: a double click on what a search found takes it once, and nobody else`, async () => {
    const touch = width === 390;
    await withPage({ scene: "line", width, touch }, async (page) => {
      const { holds, find, again } = await enter(page);
      const expected: string[] = [];
      for (const answer of [0, 40, 400])
        for (const gap of [0, 80, 150, 300, "with the rows"] as const) {
          const name = everybody[61 + expected.length]!;
          await page.evaluate(() => {
            window.__k2LoadMs = 0;
          });
          const at = await find(name);
          await page.evaluate((ms) => {
            window.__k2LoadMs = ms;
          }, answer);
          await pressAt(page, touch, at);
          if (gap === "with the rows") await again(name);
          else if (gap) await page.waitForTimeout(gap);
          await pressAt(page, touch, at, 2);
          await again(name);
          await settled(page);
          expected.push(name);
          expect({ answer, gap, holds: await holds() }).toEqual({ answer, gap, holds: expected });
        }
    });
  }, 60_000);

// WebKit gives a tap beside the rows, such as on the line below them, to the nearest row. The test does it in both.
test("the second tap of a finger takes nobody, also when it lands beside the rows and the browser gives it to one", async () => {
  await withPage({ scene: "line", width: 390, touch: true }, async (page) => {
    const { holds, find, again } = await enter(page);
    const at = await find("Clara Haas");
    await pressAt(page, true, at);
    await again("Clara Haas");
    const given = await page.evaluate(
      ([clientX, clientY]) => {
        const init = { bubbles: true, cancelable: true, clientX, clientY };
        const row = document.querySelector('[role="option"][aria-selected="false"]')!;
        for (const type of ["pointerdown", "pointerup"])
          document.querySelector(".k2-select-note")!.dispatchEvent(new PointerEvent(type, { ...init, pointerType: "touch" }));
        row.dispatchEvent(new MouseEvent("click", { ...init, detail: 1 }));
        return row.getAttribute("aria-label");
      },
      [at.x, at.y],
    );
    expect(given).toBe("Ada Alt");
    await settled(page);
    expect(await holds()).toEqual(["Clara Haas"]);
  });
}, 30_000);

// A finger never lands twice on the same pixel. At the edge of a row its second tap can land on the next one.
test("the second tap of a finger takes nobody, also when it lands on the next row", async () => {
  await withPage({ scene: "line", width: 390, touch: true }, async (page) => {
    const { holds, find, again } = await enter(page);
    // the clock stands still, so the second tap is soon on a slow machine too
    await page.evaluate(() => {
      const now = performance.now();
      performance.now = () => now;
    });
    const expected: string[] = [];
    for (const [name, side] of [
      ["Clara Haas", 1],
      ["Ben Haas", -1],
    ] as const) {
      const { x, y } = await find(name);
      const { height } = (await page.getByRole("option", { name, exact: true }).boundingBox())!;
      const edge = y + (side * height) / 2;
      await pressAt(page, true, { x, y: edge - side * 6 });
      await again(name);
      await settled(page);
      await pressAt(page, true, { x: x + 3, y: edge + side * 8 });
      await settled(page);
      expected.push(name);
      expect(await holds()).toEqual(expected);
    }
  });
}, 30_000);

// A press can come before the next frame. A list that stands elsewhere until then lets it through to what lies below.
for (const width of [1440, 390])
  test(`${width} px: the open list never leaves its place when a choice empties the text`, async () => {
    await withPage({ scene: "line", width, touch: width === 390 }, async (page) => {
      const { find } = await enter(page);
      const at = await find("Clara Haas");
      const seen = await page.evaluate(async ({ x, y }) => {
        window.__k2LoadMs = 40;
        const covered = () => !!document.elementFromPoint(x, y)?.closest(".k2-menu");
        const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[role="option"]');
        row?.click();
        // at once, before the browser draws, and in each frame until the first entries are back
        const places = [covered()];
        for (let frame = 0; frame < 12; frame += 1) {
          await new Promise(requestAnimationFrame);
          places.push(covered());
        }
        return places;
      }, at);
      expect(seen).toEqual(seen.map(() => true));
    });
  }, 30_000);

for (const width of [1440, 390])
  test(`${width} px: whoever moves to other rows and presses them at once gets each of them`, async () => {
    const touch = width === 390;
    await withPage({ scene: "line", width, touch }, async (page) => {
      const { holds, find, again } = await enter(page);
      const first = await find("Ida Haas");
      await pressAt(page, touch, first);
      await again("Ida Haas");
      await settled(page);
      // two of the rows in view that do not stand where Ida Haas was pressed: there it would be a double click
      const rest = await page.evaluate((y) => {
        const view = document.querySelector("[data-k2-part='Select.list']")!.getBoundingClientRect();
        return [...document.querySelectorAll('[role="option"]')].flatMap((row) => {
          const box = row.getBoundingClientRect();
          const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const away = box.top >= view.top && box.bottom <= view.bottom && Math.abs(at.y - y) > box.height * 0.75;
          const name = row.getAttribute("aria-label")!;
          return away && name !== "Ida Haas" ? [{ name, at }] : [];
        });
      }, first.y);
      expect(rest.length).toBeGreaterThan(1);
      const [second, third] = [rest[0]!, rest.at(-1)!];
      await pressAt(page, touch, second.at);
      await pressAt(page, touch, third.at);
      expect(await holds()).toEqual(["Ida Haas", second.name, third.name]);
      // two presses on a row that stays where it is mean it twice
      await pressAt(page, touch, third.at);
      await pressAt(page, touch, third.at);
      expect(await holds()).toEqual(["Ida Haas", second.name, third.name]);
    });
  }, 30_000);

// Only typing and the keys say what Enter takes. A browser may tell the row under a mouse of a move at any time, also when
// nobody moved it. It does so only now and then, so the tests send that report themselves, with every event it can have.
const tellOfMouse = (page: Page, { x, y }: Point) =>
  page.evaluate(
    ([clientX, clientY]) => {
      const row = document.elementFromPoint(clientX!, clientY!)?.closest('[role="option"]');
      const init = { bubbles: true, clientX, clientY };
      for (const type of ["pointerover", "pointerenter", "pointermove"])
        row?.dispatchEvent(new PointerEvent(type, { ...init, pointerType: "mouse" }));
      for (const type of ["mouseover", "mouseenter", "mousemove"]) row?.dispatchEvent(new MouseEvent(type, init));
      return row?.getAttribute("aria-label");
    },
    [x, y],
  );
/** What is marked on the page, and what a screen reader is told. */
const mark = (page: Page) =>
  page.evaluate(() => {
    const names = (rows: Iterable<Element | null>) => [...rows].map((row) => row?.getAttribute("aria-label"));
    const active = document.querySelector("[aria-activedescendant]")?.getAttribute("aria-activedescendant");
    return { marked: names(document.querySelectorAll("[data-highlighted]")), told: active ? names([document.getElementById(active)]) : [] };
  });
const only = (...names: string[]) => ({ marked: names, told: names });
/** A second press of Enter, and one that is held down. */
const enterAgain = async (page: Page) => {
  await page.keyboard.press("Enter");
  for (let held = 0; held < 3; held += 1) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
};

/** What the mouse did before the browser reports it. It rests on the row at `at`, and the list below it is short. */
const mouseWays = {
  "that did nothing before": async () => {},
  "after a turn of the wheel that scrolls nothing": async (page) => {
    await page.mouse.wheel(0, -40);
  },
  "after a turn of the wheel that scrolls": async (page) => {
    const top = () => list(page).evaluate((element) => element.scrollTop);
    await page.mouse.wheel(0, 36);
    await page.waitForFunction(() => document.querySelector("[data-k2-part='Select.list']")!.scrollTop > 0);
    expect(await top()).toBeGreaterThan(0);
  },
  "after a small move beside the short list": async (page, at) => {
    await page.mouse.move(at.x + 5, at.y + 2);
  },
  "after a small move on a row": async (page, at) => {
    await page.mouse.move(at.x + 3, at.y);
    await page.mouse.move(at.x, at.y + 2);
  },
} satisfies Record<string, (page: Page, at: Point) => Promise<unknown>>;
for (const width of [1440, 390])
  for (const [way, act] of Object.entries(mouseWays))
    test(`${width} px: a second Enter takes nobody under a mouse ${way}`, async () => {
      await withPage({ scene: "line", width }, async (page) => {
        // low enough for a list that scrolls
        await page.setViewportSize({ width, height: 420 });
        const { input, holds, find, again } = await enter(page);
        const at = await middle(page.getByRole("option", { name: "Ada Conrad", exact: true }));
        await page.mouse.move(at.x, at.y);
        const short = way.endsWith("beside the short list");
        if (!short) await act(page, at);
        const expected: string[] = [];
        for (const name of ["Clara Haas", "Ben Haas"]) {
          await find(name);
          if (short) await act(page, at);
          expect(await mark(page)).toEqual(only(name));
          await input.press("Enter");
          await again(name);
          expected.push(name);
          await settled(page);
          if (!short) await act(page, at);
          expect(await tellOfMouse(page, at)).toBeTruthy();
          await settled(page);
          expect(await mark(page)).toEqual(only());
          await enterAgain(page);
          expect(await holds()).toEqual(expected);
        }
        // the arrows begin at the top, not at the row under the mouse, and Enter takes the row they marked
        await input.press("ArrowDown");
        await input.press("ArrowDown");
        await input.press("ArrowDown");
        const third = (await rows(page))[2]!;
        await settled(page);
        await tellOfMouse(page, at);
        expect(await mark(page)).toEqual(only(third));
        await input.press("Enter");
        expect(await holds()).toEqual([...expected, third]);
        // a click takes the row that was clicked
        const clicked = page.getByRole("option", { name: "Ada Engel", exact: true });
        await clicked.click();
        expect(await holds()).toEqual([...expected, third, "Ada Engel"]);
        expect(await mark(page)).toEqual(only());
      });
    }, 30_000);

test("a list that opens under a resting mouse marks its own first match, and Enter takes that one", async () => {
  await withPage({ scene: "line" }, async (page) => {
    const { input, holds, again } = await enter(page);
    const at = await middle(page.getByRole("option", { name: "Ada Conrad", exact: true }));
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await page.mouse.move(at.x, at.y);
    await page.keyboard.press("ArrowDown");
    await opened(page);
    await input.fill("clara");
    await page.getByRole("option", { name: "Clara Alt", exact: true }).waitFor();
    await settled(page);
    expect(await tellOfMouse(page, at)).toBe("Clara Conrad");
    await settled(page);
    expect(await mark(page)).toEqual(only("Clara Alt"));
    await input.press("Enter");
    await again("Clara Alt");
    expect(await holds()).toEqual(["Clara Alt"]);
  });
}, 30_000);

test("after a choice from the first entries nothing is marked, a second or held Enter changes nothing, and the arrows go on from there", async () => {
  await withPage({ scene: "line" }, async (page) => {
    const { input, holds, find, again } = await enter(page);
    for (let step = 0; step < 3; step += 1) await input.press("ArrowDown");
    expect(await mark(page)).toEqual(only("Ada Conrad"));
    await input.press("Enter");
    expect(await mark(page)).toEqual(only());
    await enterAgain(page);
    expect(await holds()).toEqual(["Ada Conrad"]);
    await input.press("ArrowDown");
    expect(await mark(page)).toEqual(only("Ada Dörr"));
    await input.press("Enter");
    await input.press("ArrowUp");
    expect(await mark(page)).toEqual(only("Ada Conrad"));
    // whoever goes back to somebody chosen takes them out
    await input.press("Enter");
    expect(await holds()).toEqual(["Ada Dörr"]);
    // the whole name of somebody chosen: nothing is marked, so Enter does not take them out
    await find("Ada Dörr");
    expect(await mark(page)).toEqual(only());
    await enterAgain(page);
    expect(await holds()).toEqual(["Ada Dörr"]);
    // a key held down before the answer came takes nobody from it
    await page.evaluate(() => {
      window.__k2LoadMs = 60;
    });
    await input.fill("clara");
    await page.keyboard.down("Enter");
    await page.getByRole("option", { name: "Clara Alt", exact: true }).waitFor();
    await settled(page);
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    expect(await holds()).toEqual(["Ada Dörr"]);
    await input.press("Enter");
    await again("Clara Alt");
    expect(await holds()).toEqual(["Ada Dörr", "Clara Alt"]);
  });
}, 30_000);

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} px${dark ? ", dark" : ""}: the row under the mouse has the light tone, and the marked one is stronger`, async () => {
      await withPage({ scene: "line", width, dark }, async (page) => {
        const { input } = await enter(page);
        const looks = (name: string) =>
          page.getByRole("option", { name, exact: true }).evaluate((row) => {
            const { backgroundColor, boxShadow } = getComputedStyle(row);
            return { backgroundColor, boxShadow };
          });
        const light = await list(page).evaluate((element) => {
          const probe = element.appendChild(document.createElement("i"));
          probe.style.background = "var(--k2-n100)";
          const { backgroundColor } = getComputedStyle(probe);
          probe.remove();
          return { backgroundColor, boxShadow: "none" };
        });
        await input.press("ArrowDown");
        await input.press("ArrowDown");
        await settled(page);
        const marked = await looks("Ada Brandt");
        expect(marked.backgroundColor).not.toBe(light.backgroundColor);
        expect(marked.boxShadow).not.toBe("none");
        await page.getByRole("option", { name: "Ada Dörr", exact: true }).hover();
        await settled(page);
        expect(await looks("Ada Dörr")).toEqual(light);
        expect(await looks("Ada Brandt")).toEqual(marked);
        expect((await looks("Ada Alt")).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        await shot(page, `line-tones-${width}${dark ? "-dark" : ""}`);
        // the same row
        await page.getByRole("option", { name: "Ada Brandt", exact: true }).hover();
        await settled(page);
        expect(await looks("Ada Brandt")).toEqual(marked);
      });
    }, 30_000);

// A screen reader or voice control sends a click with no press before it. It means the row, whatever was pressed before.
for (const width of [1440, 390])
  test(`${width} px: a click without a press always counts`, async () => {
    const touch = width === 390;
    await withPage({ scene: "line", width, touch }, async (page) => {
      const { input, holds, find, again } = await enter(page);
      const expected: string[] = [];
      const click = async (after: string, name: string) => {
        await page.getByRole("option", { name, exact: true }).evaluate((row) => {
          if (row instanceof HTMLElement) row.click();
        });
        expected.push(name);
        expect({ after, holds: await holds() }).toEqual({ after, holds: expected });
      };
      await click("nothing", "Ada Alt");
      await click("another one", "Ada Brandt");
      const pressed = async (name: string, twice: boolean) => {
        const at = await find(name);
        await pressAt(page, touch, at);
        if (twice) await pressAt(page, touch, at, 2);
        await again(name);
        await settled(page);
        expected.push(name);
        expect(await holds()).toEqual(expected);
      };
      await pressed("Ben Haas", false);
      await click("a press", "Ada Conrad");
      await pressed("Clara Haas", true);
      await click("a double click", "Ada Dörr");
      await click("a double click and a click", "Ada Engel");
      await pressed("Dario Haas", true);
      await page.keyboard.press("Escape");
      await list(page).waitFor({ state: "detached" });
      await page.keyboard.press("ArrowDown");
      await opened(page);
      await click("closing and opening the list", "Ada Falk");
      await pressed("Edda Haas", true);
      await find("Finn Haas");
      await click("a search", "Finn Haas");
      await again("Finn Haas");
      expect(await input.inputValue()).toBe("");
    });
  }, 30_000);

// The list keeps its rows while a button is down on one, so the browser alone decides what a click is.
test("while the main button is down an answer changes nothing in the list, and the press takes the row it began on", async () => {
  await withPage({ scene: "line" }, async (page) => {
    const { input, holds, find, again, answer } = await enter(page);
    const seen = async () => {
      await settled(page);
      return { rows: await rows(page), box: await list(page).boundingBox() };
    };
    let at = await find("Ada Falk");
    await page.mouse.move(at.x, at.y);
    const before = await seen();
    await page.evaluate(() => {
      const heard: string[] = [];
      Object.assign(window, { heard });
      new MutationObserver(() => {
        const words = [...document.querySelectorAll("[aria-live]")].map((region) => region.textContent).join("");
        if (words) heard.push(words);
      }).observe(document.body, { childList: true, characterData: true, subtree: true });
    });
    await page.mouse.down();
    await answer("");
    await answer("clara");
    expect(await seen()).toEqual(before);
    // only the one match that shows may still be read out
    const heard = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
    expect(heard.filter((words) => words !== "1 Treffer")).toEqual([]);
    await page.mouse.up();
    await again("Ada Falk");
    expect(await holds()).toEqual(["Ada Falk"]);
    // Enter during a press takes the row that is marked in what the person sees
    at = await find("Ben Haas");
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await answer("clara");
    await input.press("Enter");
    await page.mouse.move(at.x, 5);
    await page.mouse.up();
    await again("Ben Haas");
    expect(await holds()).toEqual(["Ada Falk", "Ben Haas"]);
  });
}, 30_000);

for (const button of ["right", "middle"] as const)
  test(`the ${button} button chooses nobody, also when other rows come before it is let go`, async () => {
    await withPage({ scene: "line" }, async (page) => {
      const { holds, find, answer } = await enter(page);
      const at = await find("Ada Falk");
      await page.mouse.move(at.x, at.y);
      await page.mouse.down({ button });
      await answer("");
      expect((await rows(page)).length).toBeGreaterThan(1);
      await page.mouse.up({ button });
      await settled(page);
      expect(await holds()).toEqual([]);
      // together with the main button it is the browser's own click that counts, on the row it began on
      const next = await find("Ben Haas");
      await page.mouse.move(next.x, next.y);
      await page.mouse.down({ button });
      await answer("");
      await page.mouse.down();
      await page.mouse.move(next.x, 5);
      await page.mouse.up();
      await page.mouse.up({ button });
      await settled(page);
      expect(await holds()).toEqual([]);
    });
  }, 30_000);

for (const by of ["the wheel", "a key", "the page"] as const)
  for (const answered of [false, true])
    test(`a list that ${by} scrolls during a press takes nobody${answered ? ", also when an answer comes" : ""}`, async () => {
      await withPage({ scene: "line" }, async (page) => {
        // a low window and six chosen ones, who lead the list, make it long enough to scroll
        await page.setViewportSize({ width: 1440, height: 480 });
        const { input, holds, find, again, answer } = await enter(page);
        const expected = everybody.slice(60, 66);
        for (const name of expected) {
          await find(name);
          await input.press("Enter");
          await again(name);
        }
        const row = page.getByRole("option", { name: "Greta Dörr", exact: true });
        await list(page).evaluate((element) => {
          element.scrollTop = 0;
        });
        await settled(page);
        const { x, y } = await middle(row);
        const top = (await row.boundingBox())!.y;
        const under = () =>
          page.evaluate((at) => document.elementFromPoint(at.x, at.y)?.closest('[role="option"]')?.getAttribute("aria-label"), { x, y });
        await page.mouse.move(x, y);
        await page.mouse.down();
        if (answered) await answer("clara");
        if (by === "the wheel") await page.mouse.wheel(0, 72);
        else if (by === "a key") await input.press("End");
        else
          await list(page).evaluate((element) => {
            element.scrollTop = 72;
          });
        await page.waitForFunction(
          (before) => Math.abs(document.querySelector('[aria-label="Greta Dörr"]')!.getBoundingClientRect().y - before) > 40,
          top,
        );
        expect(await under()).not.toBe("Greta Dörr");
        await page.mouse.up();
        await settled(page);
        expect(await holds()).toEqual(expected);
      });
    }, 30_000);

// Whatever ends a press, or hides its end from the page: the rows of the newest answer come.
const endings = {
  "let go beside the list": async (page) => {
    await page.mouse.move(700, 5);
    await page.mouse.up();
  },
  "let go outside the window": async (page) => {
    await page.mouse.move(700, -40);
    await page.mouse.up();
  },
  "a scroll or a drag": (page) => page.evaluate(() => void window.dispatchEvent(new PointerEvent("pointercancel"))),
  "a menu of the browser": (page) =>
    page.evaluate(() => void document.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))),
  "a mouse that comes back with no button down": (page) =>
    page.evaluate(() => void document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 0 }))),
  // the list closes with it
  "another window": async (page) => {
    await page.evaluate(() => void window.dispatchEvent(new Event("blur")));
    await list(page).waitFor({ state: "detached" });
    await page.keyboard.press("ArrowDown");
  },
  "a list that closes": async (page) => {
    await page.keyboard.press("Escape");
    await list(page).waitFor({ state: "detached" });
    await page.keyboard.press("ArrowDown");
  },
} satisfies Record<string, (page: Page) => Promise<void>>;
for (const [title, end] of Object.entries(endings))
  test(`the list keeps its rows no longer than the press: ${title}`, async () => {
    await withPage({ scene: "line" }, async (page) => {
      const { holds, find, answer } = await enter(page);
      const at = await find("Ada Falk");
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await answer("");
      await answer("clara");
      expect(await rows(page)).toEqual(["Ada Falk"]);
      await end(page);
      const given = title === "a list that closes" || title === "another window" ? "Ada" : "Clara";
      await page.waitForFunction((name) => {
        const all = [...document.querySelectorAll('[role="option"]')];
        return all.length === 8 && all.every((row) => row.getAttribute("aria-label")?.startsWith(name));
      }, given);
      await page.mouse.move(700, 5);
      await page.mouse.up();
      expect(await holds()).toEqual([]);
    });
  }, 30_000);

// Playwright holds a finger down in Chromium alone.
test.if(browserName === "chromium")(
  "a finger that rests while an answer comes takes its row, and one that scrolls takes nobody",
  async () => {
    await withPage({ scene: "line", width: 390, touch: true }, async (page) => {
      const { holds, find, again, answer } = await enter(page);
      const finger = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: Point) =>
        finger.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
      await touch("touchStart", await find("Ada Falk"));
      await answer("");
      expect(await rows(page)).toEqual(["Ada Falk"]);
      await touch("touchEnd");
      await again("Ada Falk");
      expect(await holds()).toEqual(["Ada Falk"]);
      await page.waitForTimeout(550);
      const at = await find("Ben Haas");
      await touch("touchStart", at);
      await answer("");
      for (const by of [20, 40, 60]) await touch("touchMove", { x: at.x, y: at.y + by });
      // the finger is still down, and the rows are there
      await again("Ben Haas");
      await touch("touchEnd");
      await settled(page);
      expect(await holds()).toEqual(["Ada Falk"]);
    });
  },
  30_000,
);

for (const width of [1440, 390])
  test(`${width} px: on a random way through the list every press changes the pressed row, and no other`, async () => {
    const touch = width === 390;
    // the same way every time
    let seed = 7152;
    const below = (count: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % count;
    };
    await withPage({ scene: "line", width, touch }, async (page) => {
      const { holds, find, again } = await enter(page);
      const chosen = new Set<string>();
      const toggle = (name: string) => {
        if (!chosen.delete(name)) chosen.add(name);
      };
      for (let step = 0; step < 24; step += 1) {
        let did: string;
        if (below(2)) {
          const label = everybody[below(100)]!;
          const gap = [0, 80, 150, 300][below(4)]!;
          await page.evaluate((ms) => {
            window.__k2LoadMs = ms;
          }, [0, 40, 120][below(3)]!);
          const at = await find(label);
          const twice = below(2) === 1;
          await pressAt(page, touch, at);
          if (twice) {
            if (gap) await page.waitForTimeout(gap);
            await pressAt(page, touch, at, 2);
          }
          await again(label);
          await settled(page);
          toggle(label);
          did = `${label}, ${twice ? `twice with ${gap} ms` : "once"}`;
          // rests until a new press in that place means the new row
          await page.waitForTimeout(550);
        } else {
          await settled(page);
          const row = page.getByRole("option").nth(below(Math.min(await visibleCount(page.getByRole("option")), 8)));
          did = (await row.getAttribute("aria-label"))!;
          await pressAt(page, touch, await middle(row));
          toggle(did);
        }
        expect({ step, did, holds: (await holds()).toSorted() }).toEqual({ step, did, holds: [...chosen].toSorted() });
      }
    });
  }, 90_000);
