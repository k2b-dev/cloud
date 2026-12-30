import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { first, GARDEN, MINE, many, PLANS, PRICES, SPRING, thousands, usual } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { comeBack, type OpenFiles, openFiles, prepareShell, press, stand } from "./files-shell.fixture";

// What a person does in Files, in the real page with a server in memory behind it.

// Whole ways through the page, on machines that run much else.
setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const inFiles = async (
  files: FakeFiles,
  options: Parameters<typeof openFiles>[2],
  run: (page: OpenFiles & { tab: Page }) => Promise<void>,
) => {
  const page = await openFiles(browser, files, options);
  try {
    await run(page);
    expect(page.errors).toEqual([]);
  } finally {
    await page.context.close();
  }
};

const isPhone = (tab: Page) => tab.viewportSize()!.width < 600;
/** The entries as they show: the wide table, the rows of a phone, or the tiles. */
const main = (tab: Page) =>
  tab
    .locator('[data-scroll-preserve="files"]')
    .locator(`[data-k2-part="${isPhone(tab) ? "List" : "Table"}"], [data-k2-part="Tiles"]`)
    .first();
const entry = (tab: Page, id: string): Locator =>
  main(tab).locator(`a[href^="/app/files/${id}"], a[href="/api/files/entries/${id}/content"]`).first();
const names = (tab: Page) =>
  main(tab)
    .locator("tbody tr a")
    .evaluateAll((links) => links.map((link) => link.querySelector(".k2-hidden-text")?.textContent ?? link.textContent));
const focused = (tab: Page) =>
  tab.evaluate(() => document.activeElement?.closest("a")?.getAttribute("href") ?? document.activeElement?.tagName ?? null);
const until = async (what: string, check: () => Promise<boolean> | boolean) => {
  const end = performance.now() + 8_000;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Waited in vain: ${what}`);
    await Bun.sleep(20);
  }
};
const focusOn = (tab: Page, id: string) => until(`the focus on ${id}`, async () => (await focused(tab))?.includes(id) ?? false);
const at = (tab: Page) => new URL(tab.url()).pathname + new URL(tab.url()).search;
const idNamed = (files: FakeFiles, name: string) =>
  [...files.entries.values()].find((each) => each.name === name)?.id ?? `no entry ${name}`;
const garden = `/app/files/${GARDEN}`;
const plans = `/app/files/${PLANS}`;

describe("Going through folders", () => {
  test("a click opens a folder, Back returns to the same place and focus, and a reload keeps them", async () => {
    const files = usual();
    for (let index = 0; index < 80; index++) files.add(GARDEN, `Zettel ${index}`, null, { id: idOf(0x500 + index) });
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await tab.locator(`a[href="${garden}"]`).first().waitFor();
      await entry(tab, PLANS).focus();
      for (let step = 0; step < 61; step++) await tab.keyboard.press("ArrowDown");
      await until(
        "a row far down with the focus",
        async () => (await focused(tab))?.startsWith("/app/files/0195a6c0-0000-7000-8000-0000000005") ?? false,
      );
      const chosen = (await focused(tab))!;
      const top = async () => (await tab.locator(`a[href="${chosen}"]`).last().boundingBox())?.y;
      await settled(tab);
      const before = await top();
      await tab.keyboard.press("Enter");
      await tab.waitForURL(`**${chosen}`);
      await tab.getByText("Der Ordner ist leer").waitFor();
      await tab.goBack();
      await until("the row with the focus again", async () => (await focused(tab)) === chosen);
      await settled(tab);
      expect(Math.abs(((await top()) ?? 0) - (before ?? -999))).toBeLessThan(2);
      await tab.goForward();
      await tab.getByText("Der Ordner ist leer").waitFor();
      expect(at(tab)).toBe(chosen);
      await tab.goBack();
      await until("the row with the focus", async () => (await focused(tab)) === chosen);
      await tab.reload();
      await tab.waitForSelector("body[data-ready]", { state: "attached" });
      await until("the row with the focus after a reload", async () => (await focused(tab)) === chosen);
      await settled(tab);
      expect(Math.abs(((await top()) ?? 0) - (before ?? -999))).toBeLessThan(2);
    });
  });

  test("of three folders opened quickly only the last one shows, also when the first answers last", async () => {
    const files = usual();
    const [one, two, three] = [1, 2, 3].map((number) => files.add(GARDEN, `Ordner ${number}`, null)) as [string, string, string];
    for (const id of [one, two, three]) files.add(id, `Inhalt von ${files.entries.get(id)!.name}.txt`, 10);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const waits = new Map([one, two, three].map((id) => [id, Promise.withResolvers<void>()]));
      files.before = ({ path }) => waits.get(path.split("/")[2] ?? "")?.promise;
      const length = await tab.evaluate(() => history.length);
      for (const id of [one, two, three]) {
        await press(entry(tab, id));
        await Bun.sleep(550);
      }
      waits.get(three)!.resolve();
      await tab.getByRole("link", { name: "Inhalt von Ordner 3.txt" }).waitFor();
      waits.get(one)!.resolve();
      waits.get(two)!.resolve();
      await Bun.sleep(300);
      expect(await names(tab)).toEqual(["Inhalt von Ordner 3.txt"]);
      expect(at(tab)).toBe(`/app/files/${three}`);
      expect(await tab.evaluate(() => history.length)).toBe(length + 1);
    });
  });

  test("a slow folder turns its own sign and leaves the list; Escape gives up", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      files.before = ({ path }) => (path.endsWith("/view") ? Promise.withResolvers<void>().promise : undefined);
      await press(entry(tab, PLANS));
      const turning = tab.locator('.k2-icon[data-name="loader-2"]');
      await turning.first().waitFor();
      expect(await tab.locator("tr", { has: turning }).count()).toBe(1);
      expect((await names(tab)).length).toBe(9);
      expect(at(tab)).toBe(garden);
      await tab.keyboard.press("Escape");
      await until("no sign turning", async () => (await turning.count()) === 0);
      expect(at(tab)).toBe(garden);
      // the same for a storage in the navigation
      await press(tab.locator(`nav a[href="/app/files/${PRICES}"]`).first());
      await turning.first().waitFor();
      expect(await tab.locator(`a[href="/app/files/${PRICES}"]`, { has: turning }).count()).toBe(1);
      expect((await names(tab)).length).toBe(9);
    });
  });

  test("without a connection the folder from before stays, and trying again opens the wanted one", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      files.before = ({ path }) => (path === `/entries/${PLANS}/view` ? "offline" : undefined);
      await press(entry(tab, PLANS));
      await tab.getByText("Öffnen fehlgeschlagen").waitFor();
      expect(at(tab)).toBe(garden);
      expect((await names(tab)).length).toBe(9);
      files.before = () => {};
      await press(tab.getByRole("button", { name: "Erneut versuchen" }));
      await tab.waitForURL(`**${plans}`);
      expect(await names(tab)).toEqual(["Frühjahr 2027", "Pflanzliste 2.xlsx"]);
      await until("no failure left", async () => (await tab.getByText("Öffnen fehlgeschlagen").count()) === 0);
    });
  });

  test("the first page without a connection offers to try again", async () => {
    const files = usual();
    files.before = ({ method }) => (method === "PAGE" ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await tab.getByText("Die Dateien konnten nicht geladen werden").waitFor();
      await press(tab.getByRole("button", { name: "Erneut versuchen" }));
      await entry(tab, PLANS).waitFor();
    });
  });

  test("a missing entry and one of somebody else look alike", async () => {
    const files = usual();
    const foreign = files.storage(idOf(0x900), "Fremd");
    const secret = files.add(foreign, "Geheim", null);
    files.lose(foreign);
    const seen: string[] = [];
    for (const id of [idOf(0xffff), foreign, secret])
      await inFiles(files, { path: `/app/files/${id}` }, async ({ tab }) => {
        await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
        const status = await tab.evaluate(
          () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).responseStatus,
        );
        seen.push(`${status ?? 404} ${await tab.title()} ${await tab.locator("body").innerText()}`);
      });
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).not.toContain("Geheim");
  });

  test("the address of a file shows its folder with the file marked", async () => {
    const files = usual();
    const id = idNamed(files, "Pachtvertrag.pdf");
    await inFiles(files, { path: `/app/files/${id}` }, async ({ tab }) => {
      await focusOn(tab, id);
      expect(await main(tab).locator("[aria-current], [data-current]").count()).toBeGreaterThan(0);
      expect((await names(tab)).length).toBe(9);
    });
  });

  test("a double click opens one folder and not the one that comes to stand there", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const box = (await entry(tab, PLANS).boundingBox())!;
      const point = [box.x + 20, box.y + box.height / 2] as const;
      await tab.mouse.click(...point);
      await tab.waitForURL(`**${plans}`, { timeout: 450 });
      await entry(tab, SPRING).waitFor({ timeout: 450 });
      await tab.mouse.click(...point);
      await Bun.sleep(400);
      expect(at(tab)).toBe(plans);
      await Bun.sleep(200);
      await tab.mouse.click(...point);
      await tab.waitForURL(`**/app/files/${SPRING}`);
    });
  });

  test("Backspace and the arrow go up, with the focus on the folder one comes from", async () => {
    await inFiles(usual(), { path: `/app/files/${SPRING}` }, async ({ tab }) => {
      await tab.keyboard.press("Backspace");
      await focusOn(tab, SPRING);
      expect(at(tab)).toBe(plans);
      await press(tab.getByRole("link", { name: "Hoch zu „Stadtgarten“" }));
      await focusOn(tab, PLANS);
      expect(at(tab)).toBe(garden);
      expect(await tab.title()).toBe("Stadtgarten");
    });
  });
});

describe("The list", () => {
  test("sorts by each column in both directions, and the address keeps it", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const order = (sort: "name" | "size" | "changed", direction: "asc" | "desc") =>
        files.items(GARDEN, { sort, direction }).map(({ name }) => name);
      expect(await names(tab)).toEqual(order("name", "asc"));
      expect(order("name", "asc").indexOf("Pflanzliste 2.xlsx")).toBeLessThan(order("name", "asc").indexOf("Pflanzliste 10.xlsx"));
      for (const [label, sort, direction] of [
        ["Größe", "size", "asc"],
        ["Größe", "size", "desc"],
        ["Geändert", "changed", "asc"],
        ["Name", "name", "asc"],
        ["Name", "name", "desc"],
      ] as const) {
        await press(main(tab).locator("thead").getByRole("link", { name: label, exact: true }));
        await until(`${sort} ${direction}`, async () => JSON.stringify(await names(tab)) === JSON.stringify(order(sort, direction)));
      }
      expect(at(tab)).toBe(`${garden}?direction=desc`);
      await tab.reload();
      await tab.waitForSelector("body[data-ready]", { state: "attached" });
      expect(await names(tab)).toEqual(order("name", "desc"));
      await press(entry(tab, PLANS));
      await tab.waitForURL(`**${plans}?direction=desc`);
    });
  });

  test("the end of 5,000 rows is one key away and stays in view", async () => {
    await inFiles(thousands(), { path: garden }, async ({ tab }) => {
      const id = (number: number) => idOf(0x10000 + number);
      await entry(tab, id(1)).focus();
      const started = performance.now();
      await tab.keyboard.press("End");
      await focusOn(tab, id(5000));
      const end = performance.now() - started;
      const inView = async (number: number) => {
        const box = await entry(tab, id(number)).boundingBox();
        return !!box && box.y > 56 && box.y + box.height <= 900;
      };
      await settled(tab);
      expect(await inView(5000)).toBe(true);
      await Bun.sleep(700);
      expect(await inView(5000)).toBe(true);
      await tab.keyboard.press("ArrowUp");
      await focusOn(tab, id(4999));
      await tab.keyboard.press("Home");
      await focusOn(tab, id(1));
      await tab.keyboard.press("ArrowDown");
      await focusOn(tab, id(2));
      const again = performance.now();
      await tab.keyboard.press("End");
      await focusOn(tab, id(5000));
      const loaded = performance.now() - again;
      await settled(tab);
      // Scrolling draws only a window of the rows.
      const frames = await main(tab).evaluate(async (table) => {
        let scroller: Element | null = table;
        while (scroller && (scroller.scrollHeight <= scroller.clientHeight + 200 || getComputedStyle(scroller).overflowY === "visible"))
          scroller = scroller.parentElement;
        const middle = async (step: number) => {
          const times: number[] = [];
          let last = performance.now();
          for (let frame = 0; frame < 60; frame++) {
            scroller!.scrollTop = step * frame;
            await new Promise(requestAnimationFrame);
            times.push(performance.now() - last);
            last = performance.now();
          }
          return times.sort((a, b) => a - b)[30]!;
        };
        // a quick turn of the wheel, and the bar pulled from the first row to the last
        const [wheel, bar] = [await middle(120), await middle(scroller!.scrollHeight / 60)];
        return { rows: table.querySelectorAll("tbody tr").length, wheel, bar };
      });
      console.info(
        `5,000 rows in ${browser.browserType().name()}: End while loading ${end.toFixed(0)} ms, End when loaded ${loaded.toFixed(0)} ms, a frame with the wheel ${frames.wheel.toFixed(0)} ms, a frame with the bar ${frames.bar.toFixed(0)} ms, ${frames.rows} rows drawn`,
      );
      expect(frames.rows).toBeLessThan(200);
    });
  });

  test("tiles show the same folder, open the same entries, and the choice stays in the address", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab, downloads }) => {
      await press(tab.getByRole("button", { name: "Als Kacheln zeigen" }));
      await tab.locator('[data-k2-part="Tiles"]').waitFor();
      expect(at(tab)).toBe(`${garden}?view=tiles`);
      const list = idNamed(files, "Gießplan.md");
      await press(entry(tab, list));
      await until("the download", () => downloads.length === 1);
      expect(downloads).toEqual([list]);
      await entry(tab, list).focus();
      await tab.keyboard.press("F2");
      await tab.getByRole("dialog").getByRole("textbox").waitFor();
      await tab.keyboard.press("Escape");
      await press(entry(tab, PLANS));
      await tab.waitForURL(`**${plans}?view=tiles`);
      await press(tab.getByRole("button", { name: "Als Liste zeigen" }));
      await until("the list", async () => (await names(tab)).length === 2);
      expect(at(tab)).toBe(plans);
    });
  });

  test("what others change waits until the person comes back, and keeps the focus, the place and every row that stays", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab, context }) => {
      const stays = idNamed(files, "Pachtvertrag.pdf");
      await entry(tab, stays).focus();
      await entry(tab, stays).evaluate((link) => link.setAttribute("data-kept", ""));
      const [before, reads] = [await names(tab), files.reads.length];
      files.add(GARDEN, "Aushang.pdf", 100);
      files.entries.delete(idNamed(files, "Vortrag Kompost.pptx"));
      files.tell(GARDEN);
      await Bun.sleep(500);
      expect(await names(tab)).toEqual(before);
      expect(files.reads.length).toBe(reads);
      // the window beside another one gets the focus
      await tab.evaluate(() => void window.dispatchEvent(new Event("focus")));
      await tab.getByRole("link", { name: "Aushang.pdf" }).waitFor();
      expect(await names(tab)).not.toContain("Vortrag Kompost.pptx");
      expect(await focused(tab)).toContain(stays);
      expect(await entry(tab, stays).getAttribute("data-kept")).toBe("");
      // the row with the focus goes: the next one takes it
      const order = files.items(GARDEN, { sort: "name", direction: "asc" });
      const next = order[order.findIndex(({ id }) => id === stays) + 1]!;
      files.entries.delete(stays);
      // nothing told the page of it, because it had no connection
      await context.setOffline(true);
      await context.setOffline(false);
      await focusOn(tab, next.id);
      await tab.getByText("8 Einträge").waitFor();
      // without a change, coming back to the window reads nothing
      await settled(tab);
      const now = files.reads.length;
      await tab.evaluate(() => void window.dispatchEvent(new Event("focus")));
      await Bun.sleep(300);
      expect(files.reads.length).toBe(now);
    });
  });

  test("nothing moves under a pointer that is down, and the second click of a double click does nothing", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab, downloads }) => {
      const wanted = idNamed(files, "Einladung Pflanztag.docx");
      const box = (await entry(tab, wanted).boundingBox())!;
      await tab.mouse.move(box.x + 10, box.y + box.height / 2);
      await tab.mouse.down();
      const reads = files.reads.length;
      files.add(GARDEN, "AAA zuerst", null);
      await comeBack(tab);
      await until("the list read again", () => files.reads.length > reads);
      await Bun.sleep(300);
      await settled(tab);
      expect((await entry(tab, wanted).boundingBox())!.y).toBe(box.y);
      await tab.mouse.up();
      await until("the download", () => downloads.length === 1);
      // The new row shows as soon as the button is up, under the second click.
      await until("the new row", async () => (await names(tab)).includes("AAA zuerst"));
      await tab.mouse.click(box.x + 10, box.y + box.height / 2);
      await Bun.sleep(300);
      expect(downloads).toEqual([wanted]);
    });
  });

  test("a menu works on the entry it was opened for, also when the list changes under it", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const wanted = idNamed(files, "Einladung Pflanztag.docx");
      await press(entry(tab, wanted), "click", { button: "right" });
      const rename = tab.getByRole("menuitem", { name: "Umbenennen" });
      await rename.waitFor();
      const reads = files.reads.length;
      files.add(GARDEN, "AAA zuerst", null);
      await comeBack(tab);
      await until("the list read again", () => files.reads.length > reads);
      await press(rename);
      await until("the new row", async () => (await names(tab)).includes("AAA zuerst"));
      const field = tab.getByRole("dialog").getByRole("textbox");
      expect(await field.inputValue()).toBe("Einladung Pflanztag.docx");
      await field.fill("Einladung.docx");
      await tab.keyboard.press("Enter");
      await tab.getByRole("link", { name: "Einladung.docx" }).waitFor();
      expect(files.writes).toEqual([{ method: "PATCH", path: `/entries/${wanted}`, body: { name: "Einladung.docx" } }]);
      const menus = await menusInTheMiddle(tab, "tbody tr[data-virtual-index]");
      expect(menus).toEqual(menus.map(() => [true]));
    });
  });
});

/** For each row, whether each "…" that shows stands in its middle. */
const menusInTheMiddle = (tab: Page, rows: string) =>
  tab.locator(rows).evaluateAll((found) =>
    found.map((row) => {
      const middle = (box: DOMRect) => box.y + box.height / 2;
      const signs = [...row.querySelectorAll('.k2-icon[data-name="dots"]')].map((sign) => sign.getBoundingClientRect());
      return signs.filter(({ width }) => width > 0).map((sign) => Math.abs(middle(sign) - middle(row.getBoundingClientRect())) <= 1);
    }),
  );

const openNew = async (tab: Page, ...labels: string[]) => {
  await press(tab.getByRole("button", { name: "Neu", exact: true }));
  for (const label of labels) await press(tab.getByRole("menuitem", { name: label }));
};
/** Chooses files after the press that asks for them: Cloud shows where files can come from, and the device is one place. */
const pick = async (tab: Page, press: () => Promise<unknown>, chosen: { name: string; mimeType: string; buffer: Buffer }[]) => {
  const chooser = tab.waitForEvent("filechooser");
  await press();
  const device = tab.locator("dialog[open] .k2b-dropzone");
  const shown = await Promise.race([device.waitFor().then(() => true), chooser.then(() => false)]);
  if (shown) await tab.keyboard.press("Enter");
  await (await chooser).setFiles(chosen);
};
const field = (tab: Page) => tab.getByRole("dialog").getByRole("textbox", { name: "Name" });

describe("New, upload, download and rename", () => {
  test("a new folder has a free name, says when it was taken meanwhile, and opens", async () => {
    const files = usual();
    files.add(GARDEN, "Neuer Ordner", null);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await openNew(tab, "Neuer Ordner");
      expect(await field(tab).inputValue()).toBe("Neuer Ordner 2");
      await field(tab).fill("a/b");
      await tab.keyboard.press("Enter");
      await tab.getByText("Ein Name darf keinen Schrägstrich enthalten.").waitFor();
      expect(files.writes).toEqual([]);
      // somebody else takes the name between the suggestion and the press
      files.add(GARDEN, "Ernte", null);
      await field(tab).fill("Ernte");
      await tab.keyboard.press("Enter");
      await tab.getByText("Diesen Namen gibt es in „Stadtgarten“ schon.").waitFor();
      expect(await field(tab).inputValue()).toBe("Ernte");
      await field(tab).fill("Ernte 2027");
      await press(tab.getByRole("dialog").getByRole("button", { name: "Anlegen" }));
      await tab.getByText("Der Ordner ist leer").waitFor();
      expect(at(tab)).toBe(`/app/files/${idNamed(files, "Ernte 2027")}`);
    });
  });

  test("a blank file of each kind gets its extension, and is marked with the focus", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      for (const [kind, name] of [
        ["Dokument", "Neues Dokument.docx"],
        ["Tabelle", "Neue Tabelle.xlsx"],
        ["Präsentation", "Neue Präsentation.pptx"],
        ["Notiz", "Neue Notiz.md"],
      ] as const) {
        await openNew(tab, "Leere Datei", kind);
        expect(await field(tab).inputValue()).toBe(name);
        await tab.keyboard.press("Enter");
        await tab.getByRole("link", { name }).waitFor();
        await focusOn(tab, idNamed(files, name));
      }
      expect(at(tab)).toBe(garden);
    });
  });

  test("Cancel stores nothing and gives the focus back", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await entry(tab, PLANS).focus();
      await tab.keyboard.press("F2");
      await field(tab).fill("Anders");
      await press(tab.getByRole("button", { name: "Abbrechen" }));
      await focusOn(tab, PLANS);
      expect(files.writes).toEqual([]);
    });
  });

  const choose = (tab: Page, chosen: { name: string; mimeType: string; buffer: Buffer }[]) =>
    pick(tab, () => openNew(tab, "Hochladen"), chosen);
  const file = (name: string, size = 20) => ({ name, mimeType: "text/plain", buffer: Buffer.alloc(size, "a") });

  test("uploaded files appear, a taken name asks for another one, and a broken upload can be repeated", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await choose(tab, [file("Notizen.txt"), file("Pachtvertrag.pdf")]);
      await tab.getByRole("link", { name: "Notizen.txt" }).waitFor();
      expect(await field(tab).inputValue()).toBe("Pachtvertrag 2.pdf");
      await field(tab).fill("Pachtvertrag.pdf");
      await tab.keyboard.press("Enter");
      // once under the title, and now at the field
      await until(
        "the reason at the field",
        async () => (await tab.getByText("Diesen Namen gibt es in „Stadtgarten“ schon.").count()) === 2,
      );
      await field(tab).fill("Pachtvertrag neu.pdf");
      await tab.keyboard.press("Enter");
      await tab.getByRole("link", { name: "Pachtvertrag neu.pdf" }).waitFor();
      files.before = ({ path }) => (path.endsWith("/files") ? "offline" : undefined);
      await choose(tab, [file("Später.txt")]);
      await tab.getByText("„Später.txt“ wurde nicht hochgeladen").first().waitFor();
      files.before = () => {};
      await press(tab.getByRole("button", { name: "Erneut versuchen" }));
      await tab.getByRole("link", { name: "Später.txt" }).waitFor();
    });
  });

  test("an upload goes to the folder it was chosen for, also when somebody goes on", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
      await choose(tab, [file("Notizen.txt")]);
      await tab.getByText("„Notizen.txt“ wird hochgeladen").waitFor();
      await press(entry(tab, PLANS));
      await tab.waitForURL(`**${plans}`);
      wait.resolve();
      await tab.getByText("„Notizen.txt“ hochgeladen").first().waitFor();
      expect(files.entries.get(idNamed(files, "Notizen.txt"))?.parent).toBe(GARDEN);
      expect(at(tab)).toBe(plans);
      expect(await names(tab)).not.toContain("Notizen.txt");
    });
  });

  test("the end of an upload takes no focus from a field somebody types in", async () => {
    const files = many();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
      await choose(tab, [file("Notizen.txt")]);
      await tab.getByText("„Notizen.txt“ wird hochgeladen").waitFor();
      const search = tab.getByRole("searchbox");
      await search.fill("Bien");
      wait.resolve();
      await tab.getByRole("link", { name: "Notizen.txt" }).waitFor();
      await settled(tab);
      await tab.keyboard.type("en");
      expect(await search.inputValue()).toBe("Bienen");
    });
  });

  test("leaving during an upload asks first, a download does not", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const asked: string[] = [];
      tab.on("dialog", (dialog) => {
        asked.push(dialog.type());
        void dialog.dismiss();
      });
      const wait = Promise.withResolvers<void>();
      files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
      await choose(tab, [file("Notizen.txt")]);
      await tab.getByText("„Notizen.txt“ wird hochgeladen").waitFor();
      const saved = tab.waitForEvent("download");
      await press(entry(tab, idNamed(files, "Pachtvertrag.pdf")));
      await saved;
      expect(asked).toEqual([]);
      await tab.evaluate(() => location.assign("/?away"));
      await until("the question", () => asked.length === 1);
      expect(asked).toEqual(["beforeunload"]);
      expect(at(tab)).toBe(garden);
      wait.resolve();
      await tab.getByRole("link", { name: "Notizen.txt" }).waitFor();
    });
  });

  test("an upload goes on while the person reads a storage they cannot write to", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
      await choose(tab, [file("Notizen.txt")]);
      await tab.getByText("„Notizen.txt“ wird hochgeladen").waitFor();
      await press(tab.locator(`nav a[href="/app/files/${PRICES}"]`).first());
      await tab.getByText("Nur ansehen").waitFor();
      wait.resolve();
      await tab.getByText("„Notizen.txt“ hochgeladen").first().waitFor();
      expect(files.entries.get(idNamed(files, "Notizen.txt"))?.parent).toBe(GARDEN);
    });
  });

  test("a click downloads a file; one that is gone says so and leaves the list", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab, downloads }) => {
      const [kept, lost] = [idNamed(files, "Pachtvertrag.pdf"), idNamed(files, "Gießplan.md")];
      const saved = tab.waitForEvent("download");
      await press(entry(tab, kept));
      expect((await saved).suggestedFilename()).toBe("Pachtvertrag.pdf");
      files.entries.delete(lost);
      await press(entry(tab, lost));
      await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
      await until("the row gone", async () => !(await names(tab)).includes("Gießplan.md"));
      expect(downloads).toEqual([kept]);
      expect(at(tab)).toBe(garden);
    });
  });
});

/** Drops a file on the page and says whether the page kept the browser from opening it in its place. */
const drop = (tab: Page, name: string) =>
  tab.evaluate((fileName) => {
    const data = new DataTransfer();
    data.items.add(new File(["text"], fileName));
    const at = document.querySelector("[data-k2-workspace]")!;
    return ["dragenter", "dragover", "drop"]
      .map((type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
      .map((event) => !at.dispatchEvent(event))
      .at(-1);
  }, name);

/** What the messages of the page say, each as one text. */
const toasts = (tab: Page) => tab.locator(".k2-toast .k2-toast-text").allInnerTexts();
const ARCHIVE = idOf(6);
const NO_LONGER = "Der Ordner existiert nicht mehr, oder du hast keinen Zugriff mehr darauf.";

describe("Rights", () => {
  test("a reader has no way to change anything", async () => {
    const files = usual();
    await inFiles(files, { path: `/app/files/${PRICES}` }, async ({ tab }) => {
      await tab.getByText("Nur ansehen").waitFor();
      expect(await tab.getByRole("button", { name: "Neu", exact: true }).count()).toBe(0);
      const row = main(tab).locator("tbody tr").first();
      await press(row.locator("a").first(), "click", { button: "right" });
      await tab.getByRole("menuitem", { name: "Herunterladen" }).waitFor();
      expect(await tab.getByRole("menuitem").allInnerTexts()).toEqual(["Herunterladen"]);
      await tab.keyboard.press("Escape");
      await row.locator("a").first().focus();
      for (const key of ["F2", "Delete", "Control+v"]) await tab.keyboard.press(key);
      expect(await drop(tab, "Fremd.txt")).toBe(true);
      await Bun.sleep(300);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(files.writes).toEqual([]);
    });
  });

  test("a writer who may only read from now on loses every way to change at once, also a name that is typed", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await entry(tab, PLANS).focus();
      await tab.keyboard.press("F2");
      await field(tab).fill("Halb getippt");
      files.add(GARDEN, "AAA zuerst.txt", 5);
      files.storages.find(({ id }) => id === GARDEN)!.permission = "read";
      files.send({ type: "storage.changed", storageId: GARDEN });
      await tab.getByText("Nur ansehen").waitFor();
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Neu", exact: true }).count()).toBe(0);
      await press(entry(tab, PLANS), "click", { button: "right" });
      await tab.getByRole("menuitem", { name: "Öffnen" }).waitFor();
      expect(await tab.getByRole("menuitem").allInnerTexts()).toEqual(["Öffnen"]);
      expect(await names(tab)).not.toContain("AAA zuerst.txt");
      expect(await toasts(tab)).toEqual(["Der neue Name wurde nicht gespeichert. „Stadtgarten“ kannst du nur noch ansehen."]);
      expect(files.writes).toEqual([]);
    });
  });

  /** The right for a storage becomes Read, or the storage is taken away. */
  const change = (files: FakeFiles, storage: string, to: "read" | "nothing") => {
    if (to === "read") files.storages.find(({ id }) => id === storage)!.permission = "read";
    else files.lose(storage);
    files.send({ type: "storage.changed", storageId: storage });
    if (to === "nothing") files.revoke(storage);
  };
  const signs = { read: "Nur ansehen", nothing: "oder du hast keinen Zugriff" };
  const inNav = (tab: Page, storage: string) => tab.locator(`nav a[href="/app/files/${storage}"]`).first();
  /** Uploads wait until the returned function is called. */
  const holdUploads = (files: FakeFiles) => {
    const wait = Promise.withResolvers<void>();
    files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
    return () => {
      files.before = () => {};
      wait.resolve();
    };
  };
  const inFolder = (files: FakeFiles, folder: string, names: readonly string[]) =>
    names.filter((name) => [...files.entries.values()].some((each) => each.parent === folder && each.name === name));

  for (const to of ["read", "nothing"] as const)
    test(`what belongs to one storage goes on when the person has another one open and loses it (${to})`, async () => {
      const three = ["Eins.txt", "Zwei.txt", "Drei.txt"];
      const files = usual();
      // Three files on their way into the storage from before, and two into the one that is lost.
      await inFiles(files, { path: garden }, async ({ tab }) => {
        const arrive = holdUploads(files);
        for (const name of three) await drop(tab, name);
        await press(inNav(tab, ARCHIVE));
        await tab.waitForURL(`**/${ARCHIVE}`);
        for (const name of ["Vier.txt", "Fünf.txt"]) await drop(tab, name);
        await tab.getByText("„Eins.txt“ wird hochgeladen").waitFor();
        change(files, ARCHIVE, to);
        await tab.getByText(signs[to]).first().waitFor();
        await tab.getByText("„Eins.txt“ wird hochgeladen (1 von 3)").waitFor();
        const why = to === "read" ? "„Archiv“ kannst du nur noch ansehen." : NO_LONGER;
        expect(await toasts(tab)).toEqual([`2 Dateien wurden nicht hochgeladen: „Vier.txt“, „Fünf.txt“. ${why}`]);
        arrive();
        await tab.getByText("3 Dateien hochgeladen").first().waitFor();
        expect(inFolder(files, GARDEN, three)).toEqual(three);
        expect(files.writes.length).toBe(3);
      });
      // The file on its way goes to the storage that is lost, and the one behind it to another one.
      const others = usual();
      await inFiles(others, { path: garden }, async ({ tab }) => {
        await press(inNav(tab, ARCHIVE));
        await tab.waitForURL(`**/${ARCHIVE}`);
        const arrive = holdUploads(others);
        await drop(tab, "Vier.txt");
        await press(inNav(tab, GARDEN));
        await tab.waitForURL(`**${garden}`);
        await drop(tab, "Eins.txt");
        await press(inNav(tab, ARCHIVE));
        await tab.waitForURL(`**/${ARCHIVE}`);
        change(others, ARCHIVE, to);
        await tab.getByText("„Eins.txt“ wird hochgeladen").waitFor();
        await tab.getByText("„Vier.txt“ wurde nicht hochgeladen.").first().waitFor();
        arrive();
        await tab.getByText("„Eins.txt“ hochgeladen").first().waitFor();
        expect(inFolder(others, GARDEN, ["Eins.txt"])).toEqual(["Eins.txt"]);
      });
      // A question for another name, a name that is typed, and files that are chosen: Back leaves them open.
      for (const [what, begin, finish] of [
        [
          "another name for a file",
          async (tab: Page, files: FakeFiles) => {
            await press(inNav(tab, GARDEN));
            await tab.waitForURL(`**${garden}`);
            const arrive = holdUploads(files);
            await drop(tab, "Pachtvertrag.pdf");
            await tab.goBack();
            arrive();
            await field(tab).waitFor();
          },
          async (tab: Page, files: FakeFiles) => {
            await tab.keyboard.press("Enter");
            await tab.getByText("„Pachtvertrag 2.pdf“ hochgeladen").first().waitFor();
            expect(inFolder(files, GARDEN, ["Pachtvertrag 2.pdf"]).length).toBe(1);
          },
        ],
        [
          "a new name",
          async (tab: Page) => {
            await press(inNav(tab, GARDEN));
            await entry(tab, PLANS).waitFor();
            // A key counts only once the entries have stood for a moment.
            await stand(tab);
            await entry(tab, PLANS).focus();
            await tab.keyboard.press("F2");
            await field(tab).fill("Beete neu");
            await tab.goBack();
          },
          async (tab: Page, files: FakeFiles) => {
            await tab.keyboard.press("Enter");
            await tab.getByText("In „Beete neu“ umbenannt").first().waitFor();
            expect(files.entries.get(PLANS)?.name).toBe("Beete neu");
          },
        ],
        [
          "files being chosen",
          async (tab: Page) => {
            await press(inNav(tab, GARDEN));
            await tab.waitForURL(`**${garden}`);
            await openNew(tab, "Hochladen");
            await tab.locator("dialog[open] .k2b-dropzone").waitFor();
            await tab.goBack();
          },
          async (tab: Page, files: FakeFiles) => {
            await pick(tab, async () => {}, [text("Gewählt.txt")]);
            await tab.getByText("„Gewählt.txt“ hochgeladen").first().waitFor();
            expect(inFolder(files, GARDEN, ["Gewählt.txt"]).length).toBe(1);
          },
        ],
      ] as const) {
        const files = usual();
        await inFiles(files, { path: `/app/files/${ARCHIVE}` }, async ({ tab }) => {
          await begin(tab, files);
          await tab.waitForURL(`**/${ARCHIVE}`);
          await until(`Archiv under ${what}`, async () => (await tab.title()) === "Archiv");
          change(files, ARCHIVE, to);
          await tab.getByText(signs[to]).first().waitFor();
          await Bun.sleep(300);
          expect({ what, open: await tab.getByRole("dialog").count(), said: await toasts(tab) }).toEqual({ what, open: 1, said: [] });
          await finish(tab, files);
        });
      }
    });

  test("a storage that opens slowly still opens when the one from before is lost meanwhile", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      let asked = false;
      files.before = ({ path }) => {
        if (path !== `/entries/${PRICES}/view`) return;
        asked = true;
        return wait.promise;
      };
      await press(inNav(tab, PRICES));
      await until("the storage on its way", () => asked);
      change(files, GARDEN, "nothing");
      await tab.getByText(signs.nothing).first().waitFor();
      wait.resolve();
      await tab.waitForURL(`**/${PRICES}`);
      await entry(tab, [...files.entries.values()].find(({ parent }) => parent === PRICES)!.id).waitFor();
      expect(await tab.title()).toBe("Saatgut und Preise");
    });
  });

  test("whoever loses the right hears in one message what did not happen, at 1440 and 390 px", async () => {
    for (const width of [1440, 390])
      for (const to of ["read", "nothing"] as const) {
        let files = usual();
        const why = to === "read" ? "„Stadtgarten“ kannst du nur noch ansehen." : NO_LONGER;
        const lose = async (tab: Page, said: string) => {
          change(files, GARDEN, to);
          await tab.getByText(signs[to]).first().waitFor();
          await until("the message", async () => (await toasts(tab)).length > 0);
          expect(await toasts(tab)).toEqual([`${said} ${why}`]);
          expect(await tab.getByRole("dialog").count()).toBe(0);
          expect(await tab.getByText("wird hochgeladen").count()).toBe(0);
        };
        // More files than the message names, and a name that is typed meanwhile.
        await inFiles(files, { path: garden, width }, async ({ tab }) => {
          holdUploads(files);
          for (const name of ["Eins.txt", "Zwei.txt", "Drei.txt", "Vier.txt"]) await drop(tab, name);
          await tab.getByText("„Eins.txt“ wird hochgeladen").waitFor();
          await openNew(tab, "Neuer Ordner");
          await field(tab).fill("Halb getippt");
          await lose(
            tab,
            "4 Dateien wurden nicht hochgeladen: „Eins.txt“, „Zwei.txt“, „Drei.txt“ und 1 weitere. Es wurde nichts angelegt.",
          );
        });
        files = usual();
        await inFiles(files, { path: garden, width }, async ({ tab }) => {
          await drop(tab, "Pachtvertrag.pdf");
          await field(tab).waitFor();
          await lose(tab, "„Pachtvertrag.pdf“ wurde nicht hochgeladen.");
        });
      }
  });

  test("a name that is on its way when the right is lost: a refusal is told, and what was stored is not called lost", async () => {
    for (const stored of [false, true]) {
      const files = usual();
      await inFiles(files, { path: garden }, async ({ tab }) => {
        const wait = Promise.withResolvers<void>();
        files.before = ({ method }) => (method === "PATCH" ? wait.promise : undefined);
        await entry(tab, PLANS).focus();
        await tab.keyboard.press("F2");
        await field(tab).fill("Beete neu");
        await tab.keyboard.press("Enter");
        await until("the request", () => files.writes.length === 1);
        change(files, GARDEN, "read");
        await tab.getByText(signs.read).waitFor();
        expect(await tab.getByRole("dialog").count()).toBe(0);
        expect(await toasts(tab)).toEqual([]);
        // Cloud took the name just before the right was lost, or it did not.
        if (stored) files.storages.find(({ id }) => id === GARDEN)!.permission = "write";
        wait.resolve();
        await until("the message", async () => (await toasts(tab)).length > 0);
        expect(await toasts(tab)).toEqual([stored ? "In „Beete neu“ umbenannt" : "Der neue Name wurde nicht gespeichert. FORBIDDEN"]);
      });
    }
  });

  test("a right that is lost while the page asks for a free name is told too", async () => {
    for (const [what, act, said] of [
      ["a new folder", (tab: Page) => openNew(tab, "Neuer Ordner"), "Es wurde nichts angelegt."],
      ["a file whose name is taken", (tab: Page) => drop(tab, "Pachtvertrag.pdf"), "„Pachtvertrag.pdf“ wurde nicht hochgeladen."],
    ] as const) {
      const files = usual();
      await inFiles(files, { path: garden }, async ({ tab }) => {
        const wait = Promise.withResolvers<void>();
        let asked = false;
        files.before = ({ path }) => {
          if (!path.endsWith("/free-name")) return;
          asked = true;
          return wait.promise;
        };
        const acted = act(tab);
        await until(`the question for ${what}`, () => asked);
        await acted;
        change(files, GARDEN, "read");
        await tab.getByText(signs.read).waitFor();
        wait.resolve();
        await until("the message", async () => (await toasts(tab)).length > 0);
        expect(await toasts(tab)).toEqual([`${said} „Stadtgarten“ kannst du nur noch ansehen.`]);
        expect(await tab.getByRole("dialog").count()).toBe(0);
      });
    }
  });

  test("a storage that is shared again, or for the first time, opens with the first click and when the person comes back", async () => {
    for (const before of ["taken away", "never shared"])
      for (const way of ["a click", "the window gets the focus", "the page is visible again"]) {
        const files = usual();
        const storage = files.storages.find(({ id }) => id === GARDEN)!;
        if (before === "never shared") files.lose(GARDEN);
        await inFiles(files, { path: garden }, async ({ tab }) => {
          if (before === "taken away") change(files, GARDEN, "nothing");
          await tab.getByText(signs.nothing).first().waitFor();
          await settled(tab);
          await Bun.sleep(300);
          // One return can come as both events.
          const come = () =>
            tab.evaluate((both) => {
              if (both) document.dispatchEvent(new Event("visibilitychange"));
              window.dispatchEvent(new Event("focus"));
            }, way !== "the window gets the focus");
          // Without access, each return asks once and learns nothing.
          for (let round = 1; round <= 2; round++) {
            const reads = files.reads.length;
            await come();
            await Bun.sleep(400);
            expect({ before, way, asked: files.reads.length - reads }).toEqual({ before, way, asked: 1 });
            expect(await tab.getByText(signs.nothing).count()).toBeGreaterThan(0);
          }
          files.storages.splice(1, 0, storage);
          files.send({ type: "storage.changed", storageId: GARDEN });
          if (way === "a click") {
            // The return shows the storage in the navigation, but its answer comes from before. So the click has to open it.
            files.before = ({ path }) => (path.endsWith("/view") ? 404 : undefined);
            await come();
            await inNav(tab, GARDEN).waitFor();
            await Bun.sleep(300);
            expect(await tab.getByText(signs.nothing).count()).toBeGreaterThan(0);
            files.before = () => {};
            await press(inNav(tab, GARDEN));
          } else await come();
          await entry(tab, PLANS).waitFor();
          expect(await tab.title()).toBe("Stadtgarten");
        });
      }
  });

  test("an open folder that somebody moves goes at once where the person sees nothing, and takes the rights of its new storage", async () => {
    for (const [storage, sign] of [
      [idOf(0x900), "oder du hast keinen Zugriff"],
      [PRICES, "Nur ansehen"],
    ] as const) {
      const files = usual();
      const inside = files.add(PLANS, "Nur hier drin.txt", 5);
      await inFiles(files, { path: plans }, async ({ tab }) => {
        await entry(tab, inside).waitFor();
        await tab.getByRole("button", { name: "Neu", exact: true }).waitFor();
        files.entries.get(PLANS)!.parent = storage;
        for (const moved of files.entries.values()) if (moved.id === PLANS || moved.parent === PLANS) moved.storage = storage;
        files.send({ type: "entries.changed", storageId: GARDEN, folders: [GARDEN], entries: [PLANS] });
        await tab.getByText(sign).first().waitFor();
        expect(await entry(tab, inside).count()).toBe(storage === PRICES ? 1 : 0);
        expect(await tab.getByRole("button", { name: "Neu", exact: true }).count()).toBe(0);
      });
    }
  });

  /** Somebody else moves "Beetpläne" to another storage, and puts a file into it. */
  const moveAway = (files: FakeFiles, storage: string) => {
    files.entries.get(PLANS)!.parent = storage;
    for (const moved of files.entries.values()) if (moved.id === PLANS || moved.parent === PLANS) moved.storage = storage;
    files.add(PLANS, "AAA danach.txt", 5);
    files.send({ type: "entries.changed", storageId: GARDEN, folders: [GARDEN], entries: [PLANS] });
  };

  for (const width of [1440, 390])
    test(`a folder that somebody moves to where the person only reads takes every way to change it at once, also while its rows wait, at ${width} px`, async () => {
      const phone = width < 600;
      const how = phone ? "tap" : "click";
      const menu = (tab: Page) => tab.getByRole("menuitem");
      for (const [what, begin, end] of [
        [
          "the menu of a file is open",
          async (tab: Page, inside: string) => {
            if (phone) await press(main(tab).getByRole("button", { name: "Aktionen für Nur hier drin.txt" }), "tap");
            else await press(entry(tab, inside), "click", { button: "right" });
            await menu(tab).filter({ hasText: "Umbenennen" }).waitFor();
          },
          (tab: Page) => tab.keyboard.press("Escape"),
        ],
        [
          "the menu of New is open",
          async (tab: Page) => {
            await press(tab.getByRole("button", { name: "Neu", exact: true }), how);
            await menu(tab).filter({ hasText: "Neuer Ordner" }).waitFor();
          },
          // It goes with New, and then nothing holds the list.
          async () => {},
        ],
        [
          "files are being chosen",
          async (tab: Page) => {
            await press(tab.getByRole("button", { name: "Neu", exact: true }), how);
            await press(menu(tab).filter({ hasText: "Hochladen" }), how);
            await tab.locator("dialog[open] .k2b-dropzone").waitFor();
          },
          async () => {},
        ],
        [
          "a button is down",
          async (tab: Page, inside: string) => {
            await tab.mouse.move(...(await middleOf(entry(tab, inside))));
            await tab.mouse.down();
          },
          (tab: Page) => tab.mouse.up(),
        ],
        ["the rows take long", async () => {}, async () => {}],
        ["the rows cannot be read", async () => {}, comeBack],
      ] as const) {
        const files = usual();
        const inside = files.add(PLANS, "Nur hier drin.txt", 5);
        await inFiles(files, { path: plans, width }, async ({ tab }) => {
          await stand(tab);
          await begin(tab, inside);
          const wait = Promise.withResolvers<void>();
          if (what === "the rows take long") files.before = ({ path }) => (path.endsWith("/view") ? wait.promise : undefined);
          if (what === "the rows cannot be read") files.before = ({ path }) => (path.endsWith("/view") ? "offline" : undefined);
          moveAway(files, PRICES);
          await tab.getByText("Nur ansehen").first().waitFor();
          if (what === "the rows cannot be read") await tab.getByText("vielleicht nicht aktuell").first().waitFor();
          const ways = {
            new: await tab.getByRole("button", { name: "Neu", exact: true }).count(),
            menu: await menu(tab)
              .filter({ hasText: /Umbenennen|Neuer Ordner|Hochladen|Leere Datei/ })
              .count(),
            dialog: await tab.locator("dialog[open]").count(),
            focus: (await focused(tab)) !== "BODY" || what.startsWith("the rows") || what === "a button is down",
            drop: await drop(tab, "Fremd.txt"),
          };
          expect({ what, ...ways }).toEqual({ what, new: 0, menu: 0, dialog: 0, focus: true, drop: true });
          expect(await entry(tab, inside).count()).toBe(1);
          expect({ what, said: await toasts(tab) }).toEqual({
            what,
            said: what === "files are being chosen" ? ["Es wurde nichts hochgeladen. „Beetpläne“ kannst du nur noch ansehen."] : [],
          });
          files.before = () => {};
          wait.resolve();
          await end(tab);
          await entry(tab, idNamed(files, "AAA danach.txt")).waitFor();
          expect(files.writes).toEqual([]);
        });
      }
    });

  test("a question about what the person may still see or do is asked again until Cloud answers", async () => {
    for (const [lost, sign] of [
      ["the folder", "oder du hast keinen Zugriff"],
      ["the right", "Nur ansehen"],
      ["the storage", "oder du hast keinen Zugriff"],
    ] as const) {
      const files = usual();
      const inside = files.add(PLANS, "Nur hier drin.txt", 5);
      await inFiles(files, { path: plans }, async ({ tab }) => {
        await entry(tab, inside).waitFor();
        let unanswered = 2;
        files.before = ({ path }) => {
          if (path !== (lost === "the folder" ? `/entries/${PLANS}` : "/storages") || unanswered === 0) return;
          return --unanswered ? 503 : "offline";
        };
        if (lost === "the folder") moveAway(files, idOf(0x900));
        else {
          if (lost === "the right") files.storages.find(({ id }) => id === GARDEN)!.permission = "read";
          else files.lose(PRICES);
          files.send({ type: "storage.changed", storageId: lost === "the right" ? GARDEN : PRICES });
        }
        if (lost === "the storage") await tab.locator(`nav a[href="/app/files/${PRICES}"]`).first().waitFor({ state: "detached" });
        else await tab.getByText(sign).first().waitFor();
        expect({ lost, unanswered }).toEqual({ lost, unanswered: 0 });
        expect(await entry(tab, inside).count()).toBe(lost === "the folder" ? 0 : 1);
      });
    }
  });

  test("an answer that was on its way when the person lost the storage brings nothing back", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const waits: (() => void)[] = [];
      files.before = ({ path }) => {
        if (!path.endsWith("/view")) return;
        const { promise, resolve } = Promise.withResolvers<void>();
        waits.push(resolve);
        return promise;
      };
      await comeBack(tab);
      await until("the first answer on its way", () => waits.length === 1);
      files.revoke(GARDEN);
      await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
      await until("another question", () => waits.length === 2);
      waits[0]!();
      await Bun.sleep(300);
      expect(await tab.locator("body").innerText()).not.toContain("Pachtvertrag");
      files.lose(GARDEN);
      waits[1]!();
      await Bun.sleep(300);
      expect(await tab.locator("body").innerText()).not.toContain("Pachtvertrag");
    });
  });

  test("a writer drops a file into the window", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await drop(tab, "Abgelegt.txt");
      await tab.getByRole("link", { name: "Abgelegt.txt" }).waitFor();
    });
  });

  for (const [what, said, prepare] of [
    [
      "while a name is typed",
      "Der neue Name wurde nicht gespeichert.",
      async (tab: Page) => {
        await entry(tab, PLANS).focus();
        await tab.keyboard.press("F2");
        await field(tab).fill("Halb getippt");
      },
    ],
    [
      "during an upload",
      "„Unterwegs.txt“ wurde nicht hochgeladen.",
      async (tab: Page, files: FakeFiles) => {
        files.before = ({ path }) => (path.endsWith("/files") ? Promise.withResolvers<void>().promise : undefined);
        await drop(tab, "Unterwegs.txt");
        await tab.getByText("„Unterwegs.txt“ wird hochgeladen").waitFor();
      },
    ],
  ] as const)
    test(`losing access ${what} takes everything away at once`, async () => {
      const files = usual();
      await inFiles(files, { path: garden }, async ({ tab }) => {
        await prepare(tab, files);
        files.lose(GARDEN);
        files.revoke(GARDEN);
        await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
        const text = await tab.locator("body").innerText();
        for (const gone of ["Pachtvertrag", "Beetpläne", "Halb getippt", "wird hochgeladen"]) expect(text).not.toContain(gone);
        expect(await toasts(tab)).toEqual([`${said} ${NO_LONGER}`]);
        expect(await tab.getByRole("dialog").count()).toBe(0);
        // What the browser keeps for Back is gone as well.
        expect(await tab.evaluate(() => JSON.stringify({ ...sessionStorage, state: history.state }))).not.toContain("Pachtvertrag");
        await press(tab.getByRole("link", { name: "Zu Meine Dateien" }));
        await tab.waitForURL("**/app/files");
      });
    });
});

describe("The navigation", () => {
  test("many storages can be searched, and an empty result cleared", async () => {
    await inFiles(many(), { path: `/app/files/${idOf(203)}` }, async ({ tab }) => {
      const nav = tab.locator('[data-k2-part="Nav"]').first();
      const links = nav.locator('a[href^="/app/files"]');
      expect(await links.count()).toBe(41);
      const labels = await links.allInnerTexts();
      expect(new Set(labels).size).toBe(41);
      const open = nav.locator('[aria-current="page"]');
      expect(
        await open.evaluate((link) => {
          const box = link.getBoundingClientRect();
          return document.elementFromPoint(box.left + 30, box.top + box.height / 2)?.closest("a") === link;
        }),
      ).toBe(true);
      const search = nav.getByRole("searchbox");
      await search.fill("bienen");
      await until("one storage", async () => (await links.count()) === 2);
      await search.fill("gibt es nicht");
      await press(nav.getByText("Keine Ablage gefunden"));
      await until("all storages", async () => (await links.count()) === 41);
      expect(await search.inputValue()).toBe("");
    });
  });

  test("a storage that is shared or renamed shows when the person comes back; one that is lost goes at once", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const nav = tab.locator('[data-k2-part="Nav"]').first();
      await nav.getByText("Vereinskasse").waitFor();
      const labels = await nav.locator("a").allInnerTexts();
      files.storage(idOf(0x700), "Werkzeugverleih", "read");
      files.storages.find(({ id }) => id === GARDEN)!.name = "Stadtgarten Nord";
      files.lose(PRICES);
      files.send({ type: "storage.changed", storageId: PRICES });
      await nav.getByText("Saatgut und Preise").waitFor({ state: "detached" });
      await Bun.sleep(300);
      expect(await nav.locator("a").allInnerTexts()).toEqual(labels.filter((label) => !label.includes("Saatgut")));
      expect(await tab.title()).toBe("Stadtgarten");
      await comeBack(tab);
      await nav.getByText("Werkzeugverleih").waitFor();
      await nav.getByText("Stadtgarten Nord").waitFor();
      await until("the title", async () => (await tab.title()) === "Stadtgarten Nord");
    });
  });
});

/** The first entry that stands whole in the list's window, and how far below the window's edge. */
const topEntry = (tab: Page) =>
  main(tab).evaluate((list) => {
    let area: Element | null = list;
    while (area && !(area.scrollHeight > area.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(area).overflowY)))
      area = area.parentElement;
    const edge = (area ?? document.documentElement).getBoundingClientRect().top;
    const head = list.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const entries = [...list.querySelectorAll<HTMLElement>("tbody tr, .k2-tile, .k2-row")].filter((row) => row.querySelector("a[href]"));
    const first = entries.find((row) => row.getBoundingClientRect().top >= edge + head - 1);
    return {
      id: first?.querySelector("a[href]")?.getAttribute("href") ?? null,
      y: Math.round(first?.getBoundingClientRect().top ?? -1),
      scrolled: Math.round(area?.scrollTop ?? 0),
    };
  });
const middleOf = async (what: Locator) => {
  const box = (await what.boundingBox())!;
  return [box.x + Math.min(30, box.width / 2), box.y + box.height / 2] as const;
};
/** The entry that a click at this point would hit. */
const under = (tab: Page, x: number, y: number) =>
  tab.evaluate(
    ([left, top]) =>
      document.elementFromPoint(left!, top!)?.closest("tr, .k2-tile, .k2-row")?.querySelector("a[href]")?.getAttribute("href") ?? null,
    [x, y],
  );
const scroll = async (tab: Page, by: number) => {
  await settled(tab);
  const before = (await topEntry(tab)).scrolled;
  // Playwright cannot swipe, and its WebKit turns no wheel on a phone.
  if (isPhone(tab)) await tab.locator('[data-scroll-preserve="files"]').evaluate((column, way) => column.scrollBy(0, way), by);
  else {
    const box = (await main(tab).boundingBox())!;
    await tab.mouse.move(box.x + 60, 500);
    await tab.mouse.wheel(0, by);
  }
  await until("the list scrolled", async () => (await topEntry(tab)).scrolled !== before);
  await Bun.sleep(250);
  await settled(tab);
};
const slips = (count: number, files = usual()) => {
  for (let index = 1; index <= count; index++)
    files.add(GARDEN, `Zettel ${index}.txt`, 100 + ((index * 37) % 5_000), { id: idOf(0x20000 + index) });
  return files;
};
const slip = (index: number) => idOf(0x20000 + index);
const text = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from("a") });
/** Starts an upload that ends when the returned function is called. */
const slowUpload = async (tab: Page, files: FakeFiles, name = "Neu dabei.txt") => {
  const wait = Promise.withResolvers<void>();
  files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
  await pick(tab, () => openNew(tab, "Hochladen"), [text(name)]);
  await tab.getByText(`„${name}“ wird hochgeladen`).waitFor();
  return async ({ elsewhere = false } = {}) => {
    const reads = files.reads.length;
    wait.resolve();
    await tab.getByText(`„${name}“ hochgeladen`).first().waitFor();
    if (!elsewhere) await until("the list read again", () => files.reads.length > reads);
  };
};

// What arrives, against what somebody is doing at that moment: in the list, as tiles, and in the list of a phone.
for (const [form, look, width] of [
  ["list", "", 1440],
  ["tiles", "?view=tiles", 1440],
  ["phone", "", 390],
] as const)
  describe(`What arrives while somebody does something, ${form}`, () => {
    const path = `${garden}${look}`;
    const phone = form === "phone";
    const how = phone ? "tap" : "click";
    /** A press at a point, by the finger on the phone. */
    const pressAt = (tab: Page, x: number, y: number) => (phone ? tab.touchscreen.tap(x, y) : tab.mouse.click(x, y));
    const inWindow = (tab: Page, box: { y: number; height: number } | null) =>
      !!box && box.y > 56 && box.y + box.height <= tab.viewportSize()!.height;
    const openMenu = async (tab: Page, id: string) => {
      if (form === "list") return press(entry(tab, id), "click", { button: "right" });
      if (phone) {
        const row = main(tab).locator(".k2-row", { has: tab.locator(`a[href*="${id}"]`) });
        return press(row.getByRole("button", { name: /^Aktionen für/ }), "tap");
      }
      const tile = main(tab).locator(".k2-tile", { has: tab.locator(`a[href*="${id}"]`) });
      await hoverInPlace(tile);
      await press(tile.getByRole("button", { name: /^Weitere Aktionen/ }));
    };

    test("while somebody scrolls: the end of an upload moves nothing, and the notice leads to the file", async () => {
      const files = slips(300);
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const end = await slowUpload(tab, files);
        await scroll(tab, 1500);
        const [before, box] = [await topEntry(tab), (await main(tab).boundingBox())!];
        const point = [box.x + 60, 500] as const;
        const aimed = (await under(tab, ...point))!;
        await end();
        await tab.getByRole("button", { name: "Anzeigen" }).waitFor();
        await settled(tab);
        const after = await topEntry(tab);
        // One entry more above: in the list the rows stand where they stood, tiles move on by one place in their row.
        if (form !== "tiles") expect(after).toMatchObject({ id: before.id, y: before.y });
        else expect(Math.abs(after.y - before.y)).toBeLessThan(2);
        if (form !== "tiles") {
          await stand(tab);
          await pressAt(tab, ...point);
          await until("the file", () => downloads.length > 0);
          expect(downloads.filter((id) => !aimed.includes(id))).toEqual([]);
        }
        await press(tab.getByRole("button", { name: "Anzeigen" }), how);
        await focusOn(tab, idNamed(files, "Neu dabei.txt"));
      });
    });

    test("an uploaded file comes into view from further down, when the person has done nothing since", async () => {
      const files = slips(300);
      await inFiles(files, { path, width }, async ({ tab }) => {
        await scroll(tab, 1500);
        // The list scrolls by itself for the entry that comes above.
        await (await slowUpload(tab, files))();
        const id = idNamed(files, "Neu dabei.txt");
        await focusOn(tab, id);
        await settled(tab);
        expect(inWindow(tab, await entry(tab, id).boundingBox())).toBe(true);
      });
    });

    test("the notice of an upload leads to the file from another folder, and says when the file is gone", async () => {
      const files = slips(300);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const show = tab.getByRole("button", { name: "Anzeigen" });
        for (const gone of [false, true]) {
          const name = gone ? "Kurz da.txt" : "Neu dabei.txt";
          const end = await slowUpload(tab, files, name);
          await press(entry(tab, PLANS), how);
          await tab.waitForURL(`**${plans}${look}`);
          await end({ elsewhere: true });
          const id = idNamed(files, name);
          if (gone) files.entries.delete(id);
          await press(show, how);
          if (gone) {
            await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
            expect(at(tab)).toBe(`${plans}${look}`);
            continue;
          }
          await tab.waitForURL(`**/app/files/${id}${look}`);
          await focusOn(tab, id);
          await settled(tab);
          expect(inWindow(tab, await entry(tab, id).boundingBox())).toBe(true);
          await tab.goto(`${new URL(tab.url()).origin}${path}`);
          await tab.waitForSelector("body[data-ready]", { state: "attached" });
        }
      });
    });

    test("a double press saves a file once and opens one folder, and a file that is gone says so", async () => {
      const files = usual();
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const twice = async (id: string) => {
          await stand(tab);
          const box = (await entry(tab, id).boundingBox())!;
          const point = [box.x + Math.min(20, box.width / 2), box.y + box.height / 2] as const;
          await pressAt(tab, ...point);
          await Bun.sleep(120);
          await pressAt(tab, ...point);
          await Bun.sleep(700);
        };
        const [kept, lost] = [idNamed(files, "Pachtvertrag.pdf"), idNamed(files, "Gießplan.md")];
        await twice(kept);
        expect(downloads).toEqual([kept]);
        files.entries.delete(lost);
        await press(entry(tab, lost), how);
        await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
        await entry(tab, lost).waitFor({ state: "detached" });
        expect(at(tab)).toBe(path);
        await twice(PLANS);
        expect(at(tab)).toBe(`${plans}${look}`);
        expect(downloads).toEqual([kept]);
      });
    });

    test("while others add, rename and delete: nothing moves for somebody who looks, presses and types, until they come back", async () => {
      const files = slips(40);
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const shown = () =>
          main(tab)
            .locator("tbody tr:has(a[href]), [role=listitem]")
            .evaluateAll((rows) => rows.map((row) => `${row.querySelector("a[href]")?.getAttribute("href")} ${row.textContent}`));
        const [pressed, before] = [idNamed(files, "Pachtvertrag.pdf"), [await shown(), await topEntry(tab)]];
        const others = async (round: number) => {
          files.add(GARDEN, `AAA ${round}.txt`, 5);
          files.entries.get(slip(round))!.name = `AAB ${round}.txt`;
          files.entries.delete(slip(10 + round));
          files.storages.find(({ id }) => id === PRICES)!.name = `Preise ${round}`;
          files.tell(GARDEN);
          files.send({ type: "storage.changed", storageId: GARDEN });
          await Bun.sleep(400);
          expect([await shown(), await topEntry(tab)]).toEqual(before);
        };
        await others(1);
        await pressAt(tab, ...(await middleOf(entry(tab, pressed))));
        await until("the file", () => downloads.length > 0);
        expect(downloads).toEqual([pressed]);
        await settled(tab);
        await others(2);
        await openMenu(tab, pressed);
        await press(tab.getByRole("menuitem", { name: "Umbenennen" }), how);
        await field(tab).fill("Halb getippt");
        await settled(tab);
        await others(3);
        expect(await field(tab).inputValue()).toBe("Halb getippt");
        expect(await field(tab).evaluate((input) => input === document.activeElement)).toBe(true);
        await tab.keyboard.press("Escape");
        await field(tab).waitFor({ state: "detached" });
        await others(4);
        await comeBack(tab);
        const order = files.items(GARDEN, { sort: "name", direction: "asc" });
        await until("what is there now", async () => {
          const now = await shown();
          // A list draws only the rows near its window.
          return (
            now.length > 5 && now.every((row, index) => row.includes(order[index]!.id) && row.includes(order[index]!.name.slice(0, 5)))
          );
        });
        if (!phone) await tab.locator("nav").getByText("Preise 4").first().waitFor();
      });
    });

    test("another look at the list, and the open storage once more, show what others have changed; without a change nothing is read", async () => {
      const files = slips(40);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const look = () => press(tab.getByRole("button", { name: /^Als (Kacheln|Liste) zeigen$/ }), how);
        // On the phone the storages are in the menu of Cloud's title, which does not run here.
        const again = phone ? look : () => press(tab.locator(`nav a[href^="${garden}"]`).first());
        for (const [index, act] of [look, again, look].entries()) {
          const id = files.add(GARDEN, `AAA ${index}.txt`, 5);
          files.tell(GARDEN);
          await Bun.sleep(300);
          expect(await entry(tab, id).count()).toBe(0);
          await act();
          await entry(tab, id).waitFor();
          await settled(tab);
        }
        // What came while the list was being read is not lost either.
        const wait = Promise.withResolvers<void>();
        files.before = ({ path: asked }) => (asked.endsWith("/view") ? wait.promise : undefined);
        const before = files.reads.length;
        await comeBack(tab);
        files.tell(GARDEN);
        await Bun.sleep(300);
        await look();
        wait.resolve();
        await until("two answers", () => files.reads.length === before + 2);
        await settled(tab);
        await Bun.sleep(300);
        const reads = files.reads.length;
        for (const act of [look, again]) await act();
        await Bun.sleep(300);
        expect(files.reads.length).toBe(reads);
      });
    });

    test("losing access while a button is down takes the entries away at once, and the press does nothing", async () => {
      const files = slips(40);
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        await stand(tab);
        await tab.mouse.move(...(await middleOf(entry(tab, idNamed(files, "Pachtvertrag.pdf")))));
        await tab.mouse.down();
        files.lose(GARDEN);
        files.revoke(GARDEN);
        files.send({ type: "storage.changed", storageId: GARDEN });
        await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
        await tab.locator(`nav a[href^="${garden}"]`).first().waitFor({ state: "detached" });
        expect(await tab.locator("body").innerText()).not.toContain("Zettel");
        await tab.mouse.up();
        await Bun.sleep(300);
        expect(downloads).toEqual([]);
        expect(await tab.evaluate(() => JSON.stringify({ ...sessionStorage, state: history.state }))).not.toContain("Zettel");
      });
    });

    test.skipIf(phone)("after a drag, or a press whose end the page does not hear, an upload and a folder still show", async () => {
      const files = slips(40);
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const drag = async () => {
          const [x, y] = await middleOf(entry(tab, idNamed(files, "Pachtvertrag.pdf")));
          await tab.mouse.move(x, y);
          await tab.mouse.down();
          await tab.mouse.move(x + 30, y + 30, { steps: 3 });
          await tab.mouse.move(x + 60, y + 60, { steps: 3 });
          await tab.mouse.up();
        };
        await stand(tab);
        const end = await slowUpload(tab, files, "AAA neu.txt");
        await drag();
        await end();
        await entry(tab, idNamed(files, "AAA neu.txt")).waitFor({ timeout: 2_000 });
        // The menu of the browser keeps the end of its press.
        await entry(tab, slip(5)).evaluate((link) =>
          link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 2, buttons: 2 })),
        );
        const wait = Promise.withResolvers<void>();
        files.before = ({ path: asked }) => (asked.endsWith("/view") ? wait.promise : undefined);
        await entry(tab, PLANS).evaluate((link) => (link as HTMLElement).click());
        wait.resolve();
        await Bun.sleep(400);
        expect(await entry(tab, SPRING).count()).toBe(0);
        await tab.mouse.move(700, 500);
        await entry(tab, SPRING).waitFor({ timeout: 2_000 });
        expect(downloads).toEqual([]);
      });
    });

    test("while a button is down: an upload that ends and a folder that is read again leave the entry under it", async () => {
      const files = slips(300);
      // Held for so long, a finger opens the menu of its row, so the phone's list is pressed with the mouse here. A finger
      // that is held for a shorter time has its own test in Files.presses-held.
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const end = await slowUpload(tab, files);
        await scroll(tab, 1200);
        await stand(tab);
        const box = (await main(tab).boundingBox())!;
        const point = [box.x + 60, 500] as const;
        const [aimed, before] = [await under(tab, ...point), await topEntry(tab)];
        await tab.mouse.move(...point);
        await tab.mouse.down();
        files.add(GARDEN, "AAA zuerst.txt", 5);
        await end();
        await comeBack(tab);
        await Bun.sleep(700);
        await settled(tab);
        expect(await under(tab, ...point)).toBe(aimed);
        expect(await topEntry(tab)).toEqual(before);
        await tab.mouse.up();
        await until("the download", () => downloads.length === 1);
        expect(aimed).toContain(downloads[0]!);
      });
    });

    test("while nobody does anything: the new file comes into view with the focus", async () => {
      const files = slips(300);
      await inFiles(files, { path, width }, async ({ tab }) => {
        await (await slowUpload(tab, files, "Zz ganz hinten.txt"))();
        const id = () => idNamed(files, "Zz ganz hinten.txt");
        await focusOn(tab, id());
        await settled(tab);
        expect(inWindow(tab, await entry(tab, id()).boundingBox())).toBe(true);
      });
    });

    test("with the focus on an entry: the folder read again keeps it, its element and its place; when it goes, its neighbor has it", async () => {
      const files = slips(300);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const [stays, next] = [slip(270), slip(271)];
        await entry(tab, slip(1)).focus();
        await tab.keyboard.press("End");
        await focusOn(tab, slip(300));
        if (form !== "tiles") for (let step = 0; step < 30; step++) await tab.keyboard.press("ArrowUp");
        else await entry(tab, stays).focus();
        await focusOn(tab, stays);
        await settled(tab);
        await entry(tab, stays).evaluate((link) => link.setAttribute("data-kept", ""));
        const before = (await entry(tab, stays).boundingBox())!;
        const reads = files.reads.length;
        files.add(GARDEN, "AAA zuerst.txt", 5);
        await comeBack(tab);
        await until("the list read again", () => files.reads.length > reads);
        await Bun.sleep(200);
        await settled(tab);
        expect(await focused(tab)).toContain(stays);
        expect(await entry(tab, stays).getAttribute("data-kept")).toBe("");
        expect(Math.abs((await entry(tab, stays).boundingBox())!.y - before.y)).toBeLessThan(form === "tiles" ? 300 : 2);
        files.entries.delete(stays);
        await comeBack(tab);
        await focusOn(tab, next);
      });
    });

    test("with an open menu or a name being typed: both stay as they are and work on their entry", async () => {
      const files = slips(20);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const wanted = slip(3);
        await openMenu(tab, wanted);
        const rename = tab.getByRole("menuitem", { name: "Umbenennen" });
        await rename.waitFor();
        const reads = files.reads.length;
        files.add(GARDEN, "AAA zuerst.txt", 5);
        await comeBack(tab);
        await until("the list read again", () => files.reads.length > reads);
        await Bun.sleep(200);
        expect(await entry(tab, idNamed(files, "AAA zuerst.txt")).count()).toBe(0);
        await press(rename, how);
        await entry(tab, idNamed(files, "AAA zuerst.txt")).waitFor();
        await field(tab).fill("Zettel drei.txt");
        files.add(GARDEN, "AAB danach.txt", 5);
        await comeBack(tab);
        await entry(tab, idNamed(files, "AAB danach.txt")).waitFor();
        expect(await field(tab).evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await field(tab).inputValue()).toBe("Zettel drei.txt");
        await tab.keyboard.press("Enter");
        await until("the new name", () => files.entries.get(wanted)?.name === "Zettel drei.txt");
        await focusOn(tab, wanted);
      });
    });

    // On a phone the search stands in the menu of the title, which belongs to the shell.
    test.skipIf(phone)("while somebody types in the search: a folder that opens leaves the focus there", async () => {
      const files = many();
      await inFiles(files, { path, width }, async ({ tab }) => {
        const wait = Promise.withResolvers<void>();
        files.before = ({ path: asked }) => (asked === `/entries/${PLANS}/view` ? wait.promise : undefined);
        await press(entry(tab, PLANS), how);
        const search = tab.locator('[data-k2-part="Nav"]').first().getByRole("searchbox");
        await press(search);
        await tab.keyboard.type("Bie");
        wait.resolve();
        await entry(tab, SPRING).waitFor();
        await settled(tab);
        await tab.keyboard.type("nen");
        await tab.keyboard.press("Backspace");
        expect(await search.inputValue()).toBe("Biene");
        expect(at(tab)).toBe(`${plans}${look}`);
      });
    });

    test("while a menu is open: the folder that opens waits for it, and a name being typed goes on in the new folder", async () => {
      const files = slips(20);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const wait = Promise.withResolvers<void>();
        files.before = ({ path: asked }) => (asked === `/entries/${PLANS}/view` ? wait.promise : undefined);
        const wanted = slip(3);
        await press(entry(tab, PLANS), how);
        await openMenu(tab, wanted);
        wait.resolve();
        await Bun.sleep(700);
        await entry(tab, wanted).waitFor();
        await press(tab.getByRole("menuitem", { name: "Umbenennen" }), how);
        await entry(tab, SPRING).waitFor();
        await field(tab).fill("Zettel drei.txt");
        await tab.keyboard.press("Enter");
        await until("the new name", () => files.entries.get(wanted)?.name === "Zettel drei.txt");
        await field(tab).waitFor({ state: "detached" });
        expect(at(tab)).toBe(`${plans}${look}`);
      });
    });

    test("while an order loads: a click on a file saves it once, and the order arrives", async () => {
      const files = usual();
      await inFiles(files, { path, width }, async ({ tab, downloads }) => {
        const wait = Promise.withResolvers<void>();
        files.before = ({ path: asked }) => (asked.endsWith("/view") ? wait.promise : undefined);
        await press(tab.getByRole("button", { name: "Mehr", exact: true }), how);
        await press(tab.getByRole("menuitemradio", { name: "Größe" }), how);
        const file = idNamed(files, "Pachtvertrag.pdf");
        await press(entry(tab, file), how);
        await until("the download", () => downloads.length === 1);
        wait.resolve();
        await until("the order", () => at(tab).includes("sort=size"));
        const order = files.items(GARDEN, { sort: "size", direction: "asc" }).map(({ id }) => id);
        const shown = await main(tab)
          .locator("tbody tr:has(a[href]), .k2-tile, .k2-row")
          .evaluateAll((rows) => rows.map((row) => row.querySelector("a[href]")?.getAttribute("href") ?? ""));
        expect(shown.length).toBe(order.length);
        shown.forEach((href, index) => expect(href).toContain(order[index]!));
        await Bun.sleep(600);
        expect(downloads).toEqual([file]);
        // and a key that is held down
        await entry(tab, file).focus();
        await tab.keyboard.down("Enter");
        await tab.keyboard.down("Enter");
        await tab.keyboard.down("Enter");
        await tab.keyboard.up("Enter");
        await Bun.sleep(500);
        expect(downloads).toEqual([file, file]);
      });
    });

    test("Back and a reload return to the same place, also through the sidebar and after another order", async () => {
      const files = slips(1000);
      await inFiles(files, { path, width }, async ({ tab }) => {
        const place = async () => {
          const { id, y } = await topEntry(tab);
          return `${id} ${y}`;
        };
        const back = async (what: string, wanted: string) => {
          await until(what, async () => (await place()) === wanted).catch(async () => expect(`${what}: ${await place()}`).toBe(wanted));
          await Bun.sleep(400);
          await settled(tab);
          expect(await place()).toBe(wanted);
        };
        await scroll(tab, 6000);
        const first = await place();
        // On a phone the way there is in the menu of the title, which belongs to the shell.
        if (!phone) {
          await press(tab.locator('nav a[href^="/app/files"]').first());
          await until("My files", async () => (await tab.title()) === "Meine Dateien");
          await tab.goBack();
          await back("the place after the sidebar", first);
        }
        await press(tab.getByRole("button", { name: "Mehr", exact: true }), how);
        await press(tab.getByRole("menuitemradio", { name: "Größe" }), how);
        await until("the order", () => at(tab).includes("sort=size"));
        await until("the top of the new order", async () => (await topEntry(tab)).scrolled === 0);
        await until("all entries", async () => files.reads.length > 2);
        await scroll(tab, 5000);
        const second = await place();
        await tab.reload();
        await tab.waitForSelector("body[data-ready]", { state: "attached" });
        await back("the place after a reload", second);
        await tab.goBack();
        await back("the place in the order before", first);
        // the focus comes back beside the place, also when somebody scrolled away from it
        const chosen = (await topEntry(tab)).id!;
        await main(tab).locator(`a[href="${chosen}"]`).focus();
        await scroll(tab, -2500);
        const third = await place();
        await tab.reload();
        await tab.waitForSelector("body[data-ready]", { state: "attached" });
        await until("the focus", async () => (await focused(tab)) === chosen);
        await back("the place away from the focus", third);
      });
    });

    test("End, Home and the arrows reach the right entries while more of them load", async () => {
      await inFiles(slips(1000), { path, width }, async ({ tab }) => {
        await entry(tab, slip(1)).focus();
        await tab.keyboard.press("End");
        await focusOn(tab, slip(1000));
        await settled(tab);
        expect(inWindow(tab, await entry(tab, slip(1000)).boundingBox())).toBe(true);
        await tab.keyboard.press(form === "tiles" ? "ArrowLeft" : "ArrowUp");
        await focusOn(tab, slip(999));
        await tab.keyboard.press("Home");
        await focusOn(tab, PLANS);
        await tab.keyboard.press("ArrowDown");
        await until("another entry", async () => !(await focused(tab))?.includes(PLANS));
        await tab.keyboard.press("ArrowUp");
        await focusOn(tab, PLANS);
      });
    });

    for (const confirm of ["Enter", phone ? "a finger" : "the mouse"])
      test(`a renamed entry comes into view at its new place, confirmed with ${confirm}`, async () => {
        // The first entry of all goes to the end: further down, the list would hold the row that has the focus by itself.
        // It takes this many to lose the row far away; tiles do so earlier, and drawing 5,000 takes long.
        const [files, id] = form === "tiles" ? [slips(400), slip(1)] : [thousands(), idOf(0x10001)];
        await inFiles(files, { path, width }, async ({ tab }) => {
          // The page brings the first 200, and each read up to 1,000 more.
          await until("the whole folder", () => files.reads.length >= Math.ceil((files.entries.size - 200) / 1_000));
          await settled(tab);
          if (phone) {
            await openMenu(tab, id);
            await press(tab.getByRole("menuitem", { name: "Umbenennen" }), how);
          } else {
            await entry(tab, id).focus();
            await tab.keyboard.press("F2");
          }
          await field(tab).fill("ZZZ zuletzt.csv");
          if (confirm === "Enter") await tab.keyboard.press("Enter");
          else await press(tab.getByRole("dialog").getByRole("button", { name: "Umbenennen" }), how);
          await until("the new place", async () => {
            const box = await entry(tab, id).boundingBox();
            return !!box && box.y > 300 && inWindow(tab, box) && ((await focused(tab))?.includes(id) ?? false);
          });
        });
      });
  });

describe("What could not be read", () => {
  test("the start page reads the storages again and opens My files", async () => {
    const files = usual();
    files.before = ({ path }) => (path === "/storages" ? "offline" : undefined);
    await inFiles(files, {}, async ({ tab }) => {
      await tab.getByText("Die Dateien konnten nicht geladen werden").waitFor();
      await tab.locator("nav").getByText("Die Ablagen konnten nicht geladen werden.").first().waitFor();
      expect(await tab.getByText("Dieses Konto hat keine eigenen Dateien").count()).toBe(0);
      files.before = () => {};
      await press(tab.locator('[data-k2-part="Failed"]').getByRole("button", { name: "Erneut versuchen" }));
      await entry(tab, idNamed(files, "Einladung Pflanztag.docx"))
        .waitFor()
        .catch(() => {});
      await until("My files", async () => (await tab.title()) === "Meine Dateien");
      expect(at(tab)).toBe("/app/files");
      expect(files.reads).not.toContain("none");
      expect(await tab.locator("nav").getByText("Die Ablagen konnten nicht geladen werden.").count()).toBe(0);
    });
  });

  test("an account without files of its own hears so only from the server", async () => {
    const files = usual();
    files.lose(MINE);
    await inFiles(files, {}, async ({ tab }) => {
      await tab.getByText("Dieses Konto hat keine eigenen Dateien").waitFor();
      await press(tab.locator(`nav a[href="${garden}"]`).first());
      await entry(tab, PLANS).waitFor();
      await tab.goBack();
      await tab.getByText("Dieses Konto hat keine eigenen Dateien").waitFor();
      expect(files.reads).not.toContain("none");
    });
  });

  test("the storages say so in the sidebar, beside a folder that opened", async () => {
    const files = usual();
    files.before = ({ path }) => (path === "/storages" ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await entry(tab, PLANS).waitFor();
      const nav = tab.locator('[data-k2-part="Nav"]').first();
      await nav.getByText("Die Ablagen konnten nicht geladen werden.").waitFor();
      files.before = () => {};
      await press(nav.getByText("Erneut versuchen"));
      await nav.getByText("Saatgut und Preise").waitFor();
      expect(await nav.getByText("Die Ablagen konnten nicht geladen werden.").count()).toBe(0);
    });
  });

  test("another order and the rest of a list say so in their own words, and each is read again", async () => {
    const files = slips(300);
    let rest = 0;
    files.before = ({ path }) => (path.endsWith("/view") && ++rest === 1 ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await tab.getByText("Der Rest dieser Liste konnte nicht geladen werden").waitFor();
      files.before = () => {};
      await press(tab.locator('[data-slot="below"]').getByRole("button", { name: "Erneut versuchen" }));
      await entry(tab, PLANS).focus();
      await tab.keyboard.press("End");
      await focusOn(tab, slip(300));
      await tab.keyboard.press("Home");
      files.before = ({ path }) => (path.endsWith("/view") ? "offline" : undefined);
      await press(main(tab).locator("thead").getByRole("link", { name: "Größe", exact: true }));
      await tab.getByText("Die Reihenfolge wurde nicht geändert").waitFor();
      expect(at(tab)).toBe(garden);
      files.before = () => {};
      await press(tab.locator('[data-slot="below"]').getByRole("button", { name: "Erneut versuchen" }));
      await until("the order", () => at(tab).includes("sort=size"));
    });
  });
});

describe("The whole way", () => {
  test("by keyboard alone: browse, create a folder, upload, download", async () => {
    const files = first();
    files.add(MINE, "Vorhanden", null, { id: idOf(0x800) });
    await inFiles(files, {}, async ({ tab }) => {
      // In Playwright's WebKit neither Tab nor Alt+Tab reached a link, so only Chromium goes the way there.
      if (browserName === "webkit") await entry(tab, idOf(0x800)).focus();
      else for (let step = 0; step < 40 && !(await focused(tab))?.includes(idOf(0x800)); step++) await tab.keyboard.press("Tab");
      await focusOn(tab, idOf(0x800));
      await tab.keyboard.press("Enter");
      await tab.getByText("Der Ordner ist leer").waitFor();
      await tab.keyboard.press("Backspace");
      await focusOn(tab, idOf(0x800));
      await tab.getByRole("button", { name: "Neu", exact: true }).focus();
      await tab.keyboard.press("Enter");
      await tab.getByRole("menuitem", { name: "Neuer Ordner" }).waitFor();
      for (let step = 0; step < 6; step++) {
        if (
          await tab
            .getByRole("menuitem", { name: "Neuer Ordner" })
            .evaluate((item) => item === document.activeElement || item.hasAttribute("data-highlighted"))
        )
          break;
        await tab.keyboard.press("ArrowDown");
      }
      await tab.keyboard.press("Enter");
      await field(tab).waitFor();
      await tab.keyboard.type("Von Hand");
      await tab.keyboard.press("Enter");
      await tab.getByText("Der Ordner ist leer").waitFor();
      await tab.getByRole("button", { name: "Hochladen" }).focus();
      await pick(tab, () => tab.keyboard.press("Enter"), [{ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") }]);
      await tab.getByRole("link", { name: "a.txt" }).waitFor();
      await focusOn(tab, idNamed(files, "a.txt"));
      // The focus came by itself: a key counts there once somebody could see it.
      await stand(tab);
      const saved = tab.waitForEvent("download");
      await tab.keyboard.press("Enter");
      expect((await saved).suggestedFilename()).toBe("a.txt");
    });
  });

  test("by touch on a phone: open, create a folder, upload, download, rename", async () => {
    const files = usual();
    await inFiles(files, { path: garden, width: 390 }, async ({ tab }) => {
      await settled(tab);
      const menus = await menusInTheMiddle(tab, ".k2-row");
      expect(menus).toEqual(menus.map(() => [true])); // one "…" in each row, beside both lines
      await press(tab.locator(`a[href="${plans}"]`).last(), "tap");
      await tab.waitForURL(`**${plans}`);
      await press(tab.getByRole("button", { name: "Neu", exact: true }), "tap");
      await press(tab.getByRole("menuitem", { name: "Neuer Ordner" }), "tap");
      await field(tab).fill("Unterwegs");
      await press(tab.getByRole("dialog").getByRole("button", { name: "Anlegen" }), "tap");
      await tab.getByText("Der Ordner ist leer").waitFor();
      const upload = tab.getByRole("button", { name: "Hochladen" });
      await pick(tab, () => press(upload, "tap"), [{ name: "foto.jpg", mimeType: "image/jpeg", buffer: Buffer.from("a") }]);
      const id = () => idNamed(files, "foto.jpg");
      await until("the file", () => [...files.entries.values()].some(({ name }) => name === "foto.jpg"));
      await tab.locator(`a[href="/api/files/entries/${id()}/content"]`).last().waitFor();
      await Bun.sleep(600);
      const saved = tab.waitForEvent("download");
      await press(tab.locator(`a[href="/api/files/entries/${id()}/content"]`).last(), "tap");
      expect((await saved).suggestedFilename()).toBe("foto.jpg");
      await press(tab.getByRole("button", { name: "Aktionen für foto.jpg" }), "tap");
      await press(tab.getByRole("menuitem", { name: "Umbenennen" }), "tap");
      await field(tab).fill("beet.jpg");
      await press(tab.getByRole("dialog").getByRole("button", { name: "Umbenennen" }), "tap");
      await until(
        "the new name",
        () => files.entries.get([...files.entries.values()].find(({ name }) => name === "beet.jpg")?.id ?? "") !== undefined,
      );
      await settled(tab);
    });
  });
});
