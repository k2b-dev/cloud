import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import {
  at,
  entry,
  field,
  focused,
  focusOn,
  garden,
  idNamed,
  inFiles,
  main,
  middleOf,
  plans,
  scroll,
  slip,
  slips,
  slowUpload,
  topEntry,
  under,
  until,
} from "./files-behavior.fixture";
import { GARDEN, many, PLANS, PRICES, SPRING, thousands, usual } from "./files-scenes.fixture";
import { idOf } from "./files-server.fixture";
import { comeBack, prepareShell, press, stand } from "./files-shell.fixture";

// What reaches the page while a person does something in Files, in the real page with a server in memory behind it.

// Whole ways through the page, on machines that run much else.
setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
        await (await slowUpload(tab, files, "Zz ganz hinten.txt"))();
        const id = () => idNamed(files, "Zz ganz hinten.txt");
        await focusOn(tab, id());
        await settled(tab);
        expect(inWindow(tab, await entry(tab, id()).boundingBox())).toBe(true);
      });
    });

    test("with the focus on an entry: the folder read again keeps it, its element and its place; when it goes, its neighbor has it", async () => {
      const files = slips(300);
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab, downloads }) => {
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
      await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
      await inFiles(browser, slips(1000), { path, width }, async ({ tab }) => {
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
        await inFiles(browser, files, { path, width }, async ({ tab }) => {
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
