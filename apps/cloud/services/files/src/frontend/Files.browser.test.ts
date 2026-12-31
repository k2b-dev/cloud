import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import {
  at,
  drop,
  entry,
  field,
  focused,
  focusOn,
  garden,
  idNamed,
  inFiles,
  main,
  middleOf,
  names,
  openNew,
  pick,
  plans,
  slip,
  slips,
  text,
  until,
} from "./files-behavior.fixture";
import { first, GARDEN, MINE, many, PLANS, PRICES, SPRING, thousands, usual } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { comeBack, prepareShell, press, stand } from "./files-shell.fixture";

// What a person does in Files, in the real page with a server in memory behind it. What arrives while they do it stands in
// `Files.arrivals.browser.test.ts`.

// Whole ways through the page, on machines that run much else.
setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("Going through folders", () => {
  test("a click opens a folder, Back returns to the same place and focus, and a reload keeps them", async () => {
    const files = usual();
    for (let index = 0; index < 80; index++) files.add(GARDEN, `Zettel ${index}`, null, { id: idOf(0x500 + index) });
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
      await inFiles(browser, files, { path: `/app/files/${id}` }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: `/app/files/${id}` }, async ({ tab }) => {
      await focusOn(tab, id);
      expect(await main(tab).locator("[aria-current], [data-current]").count()).toBeGreaterThan(0);
      expect((await names(tab)).length).toBe(9);
    });
  });

  test("a double click opens one folder and not the one that comes to stand there", async () => {
    const files = usual();
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, usual(), { path: `/app/files/${SPRING}` }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, thousands(), { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab, downloads }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab, context }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab, downloads }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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

describe("New, upload, download and rename", () => {
  test("a new folder has a free name, says when it was taken meanwhile, and opens", async () => {
    const files = usual();
    files.add(GARDEN, "Neuer Ordner", null);
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
      // Several that fail for one reason are told together and go again together.
      const more = ["Später 2.txt", "Später 3.txt", "Später 4.txt", "Später 5.txt"];
      files.before = ({ path }) => (path.endsWith("/files") ? "offline" : undefined);
      await choose(
        tab,
        more.map((name) => file(name)),
      );
      await tab
        .getByText("4 Dateien wurden nicht hochgeladen: „Später 2.txt“, „Später 3.txt“, „Später 4.txt“ und 1 weitere.")
        .first()
        .waitFor();
      expect(await tab.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
      files.before = () => {};
      await press(tab.getByRole("button", { name: "Erneut versuchen" }));
      for (const name of more) await tab.getByRole("link", { name }).waitFor();
    });
  });

  test("an upload goes to the folder it was chosen for, also when somebody goes on", async () => {
    const files = usual();
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab, downloads }) => {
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

/** What the messages of the page say, each as one text. */
const toasts = (tab: Page) => tab.locator(".k2-toast .k2-toast-text").allInnerTexts();
/** The messages on the page, in any order. The first one of a page comes once the page has loaded what draws it. */
const expectMessage = async (tab: Page, ...messages: string[]) => {
  await until("the message", async () => (await toasts(tab)).length >= messages.length);
  expect((await toasts(tab)).sort()).toEqual(messages.sort());
};
const ARCHIVE = idOf(6);
const NO_LONGER = "Der Ordner existiert nicht mehr, oder du hast keinen Zugriff mehr darauf.";

describe("Rights", () => {
  test("a reader has no way to change anything", async () => {
    const files = usual();
    await inFiles(browser, files, { path: `/app/files/${PRICES}` }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
      await expectMessage(tab, "Der neue Name wurde nicht gespeichert. „Stadtgarten“ kannst du nur noch ansehen.");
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
      await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
        await expectMessage(tab, `2 Dateien wurden nicht hochgeladen: „Vier.txt“, „Fünf.txt“. ${why}`);
        arrive();
        await tab.getByText("3 Dateien hochgeladen").first().waitFor();
        expect(inFolder(files, GARDEN, three)).toEqual(three);
        expect(files.writes.length).toBe(3);
      });
      // The file on its way goes to the storage that is lost, and the one behind it to another one.
      const others = usual();
      await inFiles(browser, others, { path: garden }, async ({ tab }) => {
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
        await tab.getByText(signs[to]).first().waitFor();
        arrive();
        await tab.getByText("„Vier.txt“ wurde nicht hochgeladen.").first().waitFor();
        await tab.getByText("„Eins.txt“ hochgeladen").first().waitFor();
        expect(inFolder(others, GARDEN, ["Eins.txt"])).toEqual(["Eins.txt"]);
      });
      // Back leaves a question for another name and a name that is typed open. It closes the chooser for files, but that
      // stays when a storage that opens slowly arrives behind it.
      for (const [what, from, begin, finish] of [
        [
          "another name for a file",
          ARCHIVE,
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
          ARCHIVE,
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
          GARDEN,
          async (tab: Page, files: FakeFiles) => {
            const wait = Promise.withResolvers<void>();
            let asked = false;
            files.before = ({ path }) => {
              if (path !== `/entries/${ARCHIVE}/view`) return;
              asked = true;
              return wait.promise;
            };
            await press(inNav(tab, ARCHIVE));
            await until("the storage on its way", () => asked);
            await openNew(tab, "Hochladen");
            await tab.locator("dialog[open] .k2b-dropzone").waitFor();
            files.before = () => {};
            wait.resolve();
          },
          async (tab: Page, files: FakeFiles) => {
            await pick(tab, async () => {}, [text("Gewählt.txt")]);
            await tab.getByText("„Gewählt.txt“ hochgeladen").first().waitFor();
            expect(inFolder(files, GARDEN, ["Gewählt.txt"]).length).toBe(1);
          },
        ],
      ] as const) {
        const files = usual();
        await inFiles(browser, files, { path: `/app/files/${from}` }, async ({ tab }) => {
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

  test("the message comes also when the page has not loaded yet what draws it", async () => {
    const files = usual();
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
      await entry(tab, PLANS).focus();
      await tab.keyboard.press("F2");
      await field(tab).fill("Halb getippt");
      const late = Promise.withResolvers<void>();
      const scripts: string[] = [];
      await tab.route("**/*.js", async (route) => {
        scripts.push(route.request().url());
        await late.promise;
        await route.fallback();
      });
      change(files, GARDEN, "nothing");
      await tab.getByText(signs.nothing).first().waitFor();
      expect(await tab.getByRole("dialog").count()).toBe(0);
      await until("the script of the messages", () => scripts.length > 0);
      expect(await toasts(tab)).toEqual([]);
      late.resolve();
      await expectMessage(tab, `Der neue Name wurde nicht gespeichert. ${NO_LONGER}`);
    });
  });

  test("a storage that opens slowly still opens when the one from before is lost meanwhile", async () => {
    const files = usual();
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
        const lose = async (tab: Page, said: string, answer = () => {}) => {
          change(files, GARDEN, to);
          await tab.getByText(signs[to]).first().waitFor();
          answer();
          await expectMessage(tab, `${said} ${why}`);
          expect(await tab.getByRole("dialog").count()).toBe(0);
          expect(await tab.getByText("wird hochgeladen").count()).toBe(0);
        };
        // More files than the message names, and a name that is typed meanwhile.
        await inFiles(browser, files, { path: garden, width }, async ({ tab }) => {
          const answer = holdUploads(files);
          await drop(tab, "Eins.txt", "Zwei.txt", "Drei.txt", "Vier.txt");
          await tab.getByText("„Eins.txt“ wird hochgeladen").waitFor();
          await openNew(tab, "Neuer Ordner");
          await field(tab).fill("Halb getippt");
          await lose(
            tab,
            "4 Dateien wurden nicht hochgeladen: „Eins.txt“, „Zwei.txt“, „Drei.txt“ und 1 weitere. Der neue Eintrag wurde nicht angelegt.",
            answer,
          );
          expect(files.writes.length).toBe(1);
          if (width === 1440 || to === "nothing") return;
          // Only this message names the files, so it stays until somebody closes it.
          // fixed wait: a message that goes by itself is gone after five seconds
          await Bun.sleep(6_000);
          expect((await toasts(tab)).length).toBe(1);
          await press(tab.locator(".k2-toast").getByRole("button", { name: "Schließen" }), "tap");
          await until("no message", async () => (await toasts(tab)).length === 0);
        });
        files = usual();
        await inFiles(browser, files, { path: garden, width }, async ({ tab }) => {
          await drop(tab, "Pachtvertrag.pdf");
          await field(tab).waitFor();
          await lose(tab, "„Pachtvertrag.pdf“ wurde nicht hochgeladen.");
        });
      }
  });

  test("a file on its way when the right is lost: only the answer says whether it arrived", async () => {
    for (const to of ["read", "nothing"] as const) {
      const why = to === "read" ? "„Stadtgarten“ kannst du nur noch ansehen." : NO_LONGER;
      // Cloud has stored it, and its answer is late.
      let files = usual();
      await inFiles(browser, files, { path: garden }, async ({ tab }) => {
        const wait = Promise.withResolvers<void>();
        files.after = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
        await drop(tab, "Fertig.txt", "Danach.txt");
        await until("the file in Cloud", () => inFolder(files, GARDEN, ["Fertig.txt"]).length === 1);
        change(files, GARDEN, to);
        await tab.getByText(signs[to]).first().waitFor();
        await expectMessage(tab, `„Danach.txt“ wurde nicht hochgeladen. ${why}`);
        expect(await tab.getByText("„Fertig.txt“ wird hochgeladen").count()).toBe(1);
        wait.resolve();
        await expectMessage(tab, `„Danach.txt“ wurde nicht hochgeladen. ${why}`, "„Fertig.txt“ hochgeladen");
        expect(files.writes.length).toBe(1);
      });
      // Cloud refuses it, and says so late.
      files = usual();
      await inFiles(browser, files, { path: garden }, async ({ tab }) => {
        const answer = holdUploads(files);
        await drop(tab, "Eins.txt", "Zwei.txt");
        await until("the request", () => files.writes.length === 1);
        change(files, GARDEN, to);
        await expectMessage(tab, `„Zwei.txt“ wurde nicht hochgeladen. ${why}`);
        answer();
        await expectMessage(tab, `„Zwei.txt“ wurde nicht hochgeladen. ${why}`, `„Eins.txt“ wurde nicht hochgeladen. ${why}`);
        expect(await tab.getByText("wird hochgeladen").count()).toBe(0);
      });
    }
  });

  test("files for a folder that is not on the screen: the first refusal ends all of them, in one message", async () => {
    for (const to of ["read", "nothing"] as const) {
      const files = usual();
      await inFiles(browser, files, { path: plans }, async ({ tab }) => {
        const answer = holdUploads(files);
        await drop(tab, ...Array.from({ length: 200 }, (_, index) => `Datei ${index + 1}.txt`));
        await until("the request", () => files.writes.length === 1);
        await press(inNav(tab, GARDEN));
        await tab.waitForURL(`**${garden}`);
        change(files, GARDEN, to);
        await tab.getByText(signs[to]).first().waitFor();
        answer();
        const why = to === "read" ? "FORBIDDEN" : "Diese Datei oder dieser Ordner existiert nicht, oder du hast keinen Zugriff darauf.";
        await expectMessage(
          tab,
          `200 Dateien wurden nicht hochgeladen: „Datei 1.txt“, „Datei 2.txt“, „Datei 3.txt“ und 197 weitere. ${why}`,
        );
        await tab.getByText("wird hochgeladen").waitFor({ state: "detached" });
        await Bun.sleep(300);
        expect({ requests: files.writes.length, messages: (await toasts(tab)).length }).toEqual({ requests: 1, messages: 1 });
      });
    }
  });

  test("a choice of files that closes says nothing about the files that were dropped before", async () => {
    const files = usual();
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      files.before = ({ path }) => (path.endsWith("/files") && files.writes.length > 1 ? wait.promise : undefined);
      await drop(tab, "Eins.txt", "Zwei.txt", "Drei.txt");
      await until("the second file on its way", () => files.writes.length === 2);
      await openNew(tab, "Hochladen");
      await tab.locator("dialog[open] .k2b-dropzone").waitFor();
      change(files, GARDEN, "read");
      await tab.getByText(signs.read).waitFor();
      wait.resolve();
      await expectMessage(
        tab,
        "„Eins.txt“ hochgeladen",
        "2 Dateien wurden nicht hochgeladen: „Zwei.txt“, „Drei.txt“. Die Dateiauswahl wurde geschlossen. „Stadtgarten“ kannst du nur noch ansehen.",
      );
    });
  });

  test("a late answer never leads out of what the person has opened meanwhile", async () => {
    const files = usual();
    // A new folder, whose dialog closed with the right.
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
      const wait = Promise.withResolvers<void>();
      files.after = ({ path }) => (path.endsWith("/folders") ? wait.promise : undefined);
      await openNew(tab, "Neuer Ordner");
      await field(tab).fill("Kompost");
      await tab.keyboard.press("Enter");
      await until("the folder in Cloud", () => inFolder(files, GARDEN, ["Kompost"]).length === 1);
      change(files, GARDEN, "read");
      await tab.getByText(signs.read).waitFor();
      await press(inNav(tab, ARCHIVE));
      await tab.waitForURL(`**/${ARCHIVE}`);
      wait.resolve();
      await expectMessage(tab, "„Kompost“ angelegt");
      await Bun.sleep(300);
      expect({ at: at(tab), title: await tab.title() }).toEqual({ at: `/app/files/${ARCHIVE}`, title: "Archiv" });
    });
    // "Show" in the notice of an upload.
    const others = usual();
    await inFiles(browser, others, { path: garden }, async ({ tab }) => {
      const arrive = holdUploads(others);
      await drop(tab, "Notizen.txt");
      await tab.getByText("„Notizen.txt“ wird hochgeladen").waitFor();
      await press(inNav(tab, PRICES));
      await tab.waitForURL(`**/${PRICES}`);
      arrive();
      const wait = Promise.withResolvers<void>();
      let asked = false;
      others.after = ({ path }) => {
        if (path !== `/entries/${idNamed(others, "Notizen.txt")}`) return;
        asked = true;
        return wait.promise;
      };
      await press(tab.getByRole("button", { name: "Anzeigen" }));
      await until("the question where the file is", () => asked);
      await press(inNav(tab, ARCHIVE));
      await tab.waitForURL(`**/${ARCHIVE}`);
      wait.resolve();
      await Bun.sleep(400);
      expect({ at: at(tab), title: await tab.title() }).toEqual({ at: `/app/files/${ARCHIVE}`, title: "Archiv" });
    });
  });

  test("a name that is on its way when the right is lost: a refusal is told, and what was stored is not called lost", async () => {
    for (const stored of [false, true]) {
      const files = usual();
      await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
        await expectMessage(tab, stored ? "In „Beete neu“ umbenannt" : "Der neue Name wurde nicht gespeichert. FORBIDDEN");
      });
    }
  });

  test("a right that is lost while the page asks for a free name is told too", async () => {
    for (const to of ["read", "nothing"] as const)
      for (const [what, act, said] of [
        ["a new folder", (tab: Page) => openNew(tab, "Neuer Ordner"), "Der neue Eintrag wurde nicht angelegt."],
        ["a file whose name is taken", (tab: Page) => drop(tab, "Pachtvertrag.pdf"), "„Pachtvertrag.pdf“ wurde nicht hochgeladen."],
        [
          "two files whose names are taken",
          (tab: Page) => drop(tab, "Pachtvertrag.pdf", "Gießplan.md"),
          "2 Dateien wurden nicht hochgeladen: „Pachtvertrag.pdf“, „Gießplan.md“.",
        ],
      ] as const) {
        const files = usual();
        await inFiles(browser, files, { path: garden }, async ({ tab }) => {
          const wait = Promise.withResolvers<void>();
          let asked = false;
          // The name is free, and that answer comes only after the right is lost.
          files.after = ({ path }) => {
            if (!path.endsWith("/free-name")) return;
            asked = true;
            return wait.promise;
          };
          const acted = act(tab);
          await until(`the question for ${what}`, () => asked);
          await acted;
          change(files, GARDEN, to);
          await tab.getByText(signs[to]).first().waitFor();
          const message = `${said} ${to === "read" ? "„Stadtgarten“ kannst du nur noch ansehen." : NO_LONGER}`;
          await expectMessage(tab, message);
          wait.resolve();
          await Bun.sleep(300);
          await expectMessage(tab, message);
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
        await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
      await inFiles(browser, files, { path: plans }, async ({ tab }) => {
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
        await inFiles(browser, files, { path: plans, width }, async ({ tab }) => {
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
          if (what === "files are being chosen")
            await expectMessage(tab, "Die Dateiauswahl wurde geschlossen. „Beetpläne“ kannst du nur noch ansehen.");
          else expect({ what, said: await toasts(tab) }).toEqual({ what, said: [] });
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
      await inFiles(browser, files, { path: plans }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
        return () => {};
      },
    ],
    [
      "during an upload",
      "„Unterwegs.txt“ wurde nicht hochgeladen.",
      async (tab: Page, files: FakeFiles) => {
        const wait = Promise.withResolvers<void>();
        files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
        await drop(tab, "Unterwegs.txt");
        await tab.getByText("„Unterwegs.txt“ wird hochgeladen").waitFor();
        return wait.resolve;
      },
    ],
  ] as const)
    test(`losing access ${what} takes everything away at once`, async () => {
      const files = usual();
      await inFiles(browser, files, { path: garden }, async ({ tab }) => {
        const answer = await prepare(tab, files);
        files.lose(GARDEN);
        files.revoke(GARDEN);
        await tab.getByText("oder du hast keinen Zugriff").first().waitFor();
        const text = await tab.locator("body").innerText();
        for (const gone of ["Pachtvertrag", "Beetpläne", "Halb getippt"]) expect(text).not.toContain(gone);
        answer();
        await expectMessage(tab, `${said} ${NO_LONGER}`);
        expect(await tab.getByText("wird hochgeladen").count()).toBe(0);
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
    await inFiles(browser, many(), { path: `/app/files/${idOf(203)}` }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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

describe("What could not be read", () => {
  test("the start page reads the storages again and opens My files", async () => {
    const files = usual();
    files.before = ({ path }) => (path === "/storages" ? "offline" : undefined);
    await inFiles(browser, files, {}, async ({ tab }) => {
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
    await inFiles(browser, files, {}, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden }, async ({ tab }) => {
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
    await inFiles(browser, files, {}, async ({ tab }) => {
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
    await inFiles(browser, files, { path: garden, width: 390 }, async ({ tab }) => {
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
