import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../packages/ui/test/browser";
import {
  addressOf,
  back,
  backUntilLeft,
  base,
  type DocumentPages,
  documentPages,
  editorWayBack,
  expectSameList,
  finishLoading,
  frame,
  type List,
  leaveDetails,
  mount,
  openFromList,
  openLoaded,
  pressWayBack,
  row,
  rowNames,
  SORTED,
  scrolledList,
  scroller,
  search,
  shootInto,
  snapshot,
  visit,
  WIDTHS,
} from "./DocumentView.browser-fixture";
import { bases } from "./start/files-start.fixture";

// The way back from an open document (#7036): the list as it was, also when it is slow, fails or was scrolled meanwhile.

let pages: DocumentPages;
beforeAll(async () => {
  pages = await documentPages();
}, 120_000);
afterAll(() => pages?.close());
const open = (...args: Parameters<DocumentPages["open"]>) => pages.open(...args);
// With CLOUD_FILES_PAGES_SHOTS set to a folder, the pictures stay there.
const shoot = shootInto(process.env.CLOUD_FILES_PAGES_SHOTS);

/** Why a folder cannot be read after closing: what the server answers, what the person reads and where they can go. */
const FAILURES = [
  {
    name: "the folder is gone",
    pattern: "https://files.test/api/filesv2/bases/*/entries**",
    status: 404,
    body: { message: "x", code: "not_found" },
    message: "Dieses Verzeichnis fehlt.",
    way: "Zurück zu den Dateien",
  },
  {
    name: "the folder may not be read",
    pattern: "https://files.test/api/filesv2/bases/*/entries**",
    status: 403,
    body: { message: "x", code: "forbidden" },
    message: "Du hast keine Leseberechtigung für diesen Pfad.",
    way: "Zurück zu den Dateien",
  },
  {
    // as the server answers while the storage's file server is away; a missing and a forbidden one look the same
    name: "the storage is not in the list",
    pattern: "https://files.test/api/filesv2/bases",
    status: 200,
    body: { items: bases.filter((item) => item.id !== base.id), issues: [{ area: "cloud", code: "unavailable" }], editor: null },
    message: "Dieses Verzeichnis fehlt.",
    way: "Aktualisieren",
  },
  {
    name: "every request to Files fails",
    pattern: "https://files.test/api/filesv2/**",
    status: 503,
    body: { message: "x", code: "unavailable" },
    message: "Die Ablage ist derzeit nicht erreichbar.",
    way: "Erneut versuchen",
  },
  {
    name: "the sign-in has ended",
    pattern: "https://files.test/api/filesv2/**",
    status: 401,
    body: { message: "Authentication required" },
    message: "Deine Anmeldung ist abgelaufen.",
    way: "Anmelden",
  },
];
for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  describe(`at ${width} px, when the list is not simply there`, () => {
    for (const way of ["the way back", "Back in the browser"]) {
      const leave = (page: Page) => (way === "the way back" ? pressWayBack(page, phone) : backUntilLeft(page));

      test(`a slow list after ${way} shows that it is on its way, and a second press changes nothing`, async () => {
        const { page, context, errors } = await open(width, height);
        try {
          const list = await openLoaded(page, "Bericht.odt", phone);
          const held = Promise.withResolvers<void>();
          await page.route("https://files.test/api/filesv2/bases/*/entries**", async (route) => {
            await held.promise;
            await route.fallback();
          });
          await leave(page);
          await page.getByText("Dateien werden geladen").waitFor();
          const address = page.url();
          // the second press: the shell's bar stays free, and the editor's own button is covered but can still report
          if (phone) await page.locator(".layout-header-up").click();
          else
            await page
              .frameLocator(frame)
              .locator("body")
              .evaluate(() => parent.postMessage(JSON.stringify({ MessageId: "UI_Close" }), "*"));
          await settled(page);
          expect(page.url()).toBe(address);
          held.resolve();
          await expectSameList(page, "Bericht.odt", list, phone);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    }

    for (const failure of FAILURES) {
      test(`closing while ${failure.name} names that cause and offers "${failure.way}"`, async () => {
        const { page, context, errors } = await open(width, height);
        try {
          const list = await openLoaded(page, "Bericht.odt", phone);
          await page.route(failure.pattern, (route) =>
            route.fulfill({ status: failure.status, contentType: "application/json", body: JSON.stringify(failure.body) }),
          );
          await pressWayBack(page, phone);
          await page.getByText(failure.message).waitFor();
          expect(search(page)).not.toContain("view=edit");
          await shoot(page, `failure-${failure.status}`, width);
          const way = page.getByRole("link", { name: failure.way, exact: true });
          await way.waitFor();
          if (failure.way !== "Erneut versuchen") {
            expect(await page.getByRole("link", { name: "Erneut versuchen" }).count()).toBe(0);
            if (failure.way === "Anmelden") expect(await way.getAttribute("href")).toStartWith("/auth/login?redirectTo=%2Fapp%2Ffilesv2");
          } else {
            await page.unroute(failure.pattern);
            await way.click();
            // a phone comes back to the selected file's details, with the list behind them
            if (phone) {
              await page.getByRole("button", { name: "Bearbeiten", exact: true }).waitFor();
              await leaveDetails(page);
            }
            await row(page, "Bericht.odt").waitFor();
            expect(await rowNames(page)).toEqual(list.rows);
            expect(new URLSearchParams(search(page)).get("order")).toBe("desc");
          }
          expect(errors.filter((error) => !error.includes(String(failure.status)))).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    }

    // a mouse does not wait for the page: the further clicks land on what stands there by then
    for (const [presses, gap] of [
      [2, 60],
      [2, 200],
      [3, 90],
    ] as const) {
      test(`${presses} mouse clicks ${gap} ms apart on the way back keep the place in the list`, async () => {
        const { page, context, errors } = await open(width, height);
        try {
          for (const target of phone ? [editorWayBack(page, true), page.locator(".layout-header-up")] : [editorWayBack(page, false)]) {
            const list = await openLoaded(page, "Bericht.odt", phone);
            await page.route("https://files.test/api/filesv2/bases/*/entries**", async (route) => {
              await Bun.sleep(600);
              await route.fallback();
            });
            const box = (await target.boundingBox())!;
            for (let press = 0; press < presses; press++) {
              if (press) await page.waitForTimeout(gap);
              await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            }
            await expectSameList(page, "Bericht.odt", list, phone);
            await page.unroute("https://files.test/api/filesv2/bases/*/entries**");
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 90_000);
    }

    // what a phone does by itself with a page that stood in the background, and what a person does
    for (const interruption of ["a reload", "leaving for another application and coming back"]) {
      for (const way of ["the way back", "Back in the browser"]) {
        test(`after ${interruption}, ${way} returns to the place and the selected file`, async () => {
          const { page, context, errors } = await open(width, height);
          try {
            const list = await openLoaded(page, "Bericht.odt", phone);
            if (interruption === "a reload") await page.reload();
            else {
              await page.goto("https://files.test/elsewhere");
              await page.goBack();
            }
            await mount(page);
            await finishLoading(page);
            if (way === "the way back") await pressWayBack(page, phone);
            else {
              for (let press = 0; press < 12 && search(page).includes("view=edit"); press++) {
                await page.evaluate(() => history.back());
                await settled(page);
              }
              // WebKit loads the list's entry as a page of its own after a reload; the harness starts its island by hand
              if (!(await page.evaluate(() => "mountDocumentFiles" in window))) await mount(page);
            }
            await expectSameList(page, "Bericht.odt", list, phone);
            expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);
      }
    }
  });
}

/** Holds back every editor launch until `resolve()`. */
const holdEditor = async (page: Page) => {
  const held = Promise.withResolvers<void>();
  await page.route("https://files.test/api/filesv2/bases/*/editor", async (route) => {
    await held.promise;
    // the page may be gone by now
    await route.fallback().catch(() => {});
  });
  return held;
};
const toList = (page: Page, phone: boolean) => (phone ? leaveDetails(page) : Promise.resolve());
const keptPlace = (page: Page) => page.evaluate(() => (history.state as Record<string, unknown> | null)?.filesv2ListPlace ?? null);
/** Scrolls the list to another place than before. */
const scrollOn = async (page: Page, list: List) => {
  const top = await scroller(page).evaluate((element, from) => {
    element.scrollTop = from - 300;
    return element.scrollTop;
  }, list.top);
  await settled(page);
  // a list behind a phone's details would take no place at all
  expect(await scroller(page).evaluate((element) => element.clientHeight)).toBeGreaterThan(0);
  expect(Math.abs(top - list.top)).toBeGreaterThan(100);
  return top;
};
const expectPlace = (page: Page, top: number) =>
  page.waitForFunction((want) => Math.abs((document.querySelector(".filesv2-browser__scroll")?.scrollTop ?? -999) - want) <= 1, top);

/** Every way an opening can end without its document. Each leaves the person on the list. */
const ENDINGS: { name: string; phoneOnly?: boolean; end: (page: Page, phone: boolean) => Promise<void> }[] = [
  {
    name: "an error",
    end: async (page, phone) => {
      await openFromList(page, "Gesperrt.odt", phone);
      await page.getByText("Die Ablage ist nicht erreichbar.").filter({ visible: true }).first().waitFor();
      await toList(page, phone);
    },
  },
  {
    name: "Back while it loads",
    end: async (page, phone) => {
      const held = await holdEditor(page);
      await openFromList(page, "Bericht.odt", phone);
      await page.goBack();
      held.resolve();
      // Back leaves Files, and Forward brings the list again
      await page.waitForURL("https://files.test/elsewhere");
      await page.goForward();
      await mount(page);
      await toList(page, phone && search(page).includes("file="));
    },
  },
  {
    // only a phone's details offer a second one: the rows of the list are locked while a document loads
    name: "a second document chosen meanwhile, which fails",
    phoneOnly: true,
    end: async (page, phone) => {
      const held = await holdEditor(page);
      await openFromList(page, "Bericht.odt", phone);
      await toList(page, phone);
      await openFromList(page, "Gesperrt.odt", phone);
      held.resolve();
      await page.getByText("Die Ablage ist nicht erreichbar.").filter({ visible: true }).first().waitFor();
      await toList(page, phone);
    },
  },
  {
    name: "a reload while it loads",
    end: async (page, phone) => {
      const held = await holdEditor(page);
      await openFromList(page, "Bericht.odt", phone);
      await page.reload();
      held.resolve();
      await mount(page);
      await toList(page, phone);
    },
  },
];

for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  describe(`at ${width} px, the list's place`, () => {
    for (const ending of ENDINGS.filter((ending) => phone || !ending.phoneOnly)) {
      test(`after ${ending.name}, the list is left where the person leaves it`, async () => {
        const { page, context, errors } = await open(width, height);
        try {
          await page.goto("https://files.test/elsewhere");
          await visit(page, addressOf(SORTED));
          const list = await scrolledList(page, "Gesperrt.odt");
          await ending.end(page, phone);
          await row(page, "Gesperrt.odt").waitFor({ state: "attached" });
          expect(await keptPlace(page)).toBeNull();
          const top = await scrollOn(page, list);
          await page.goto("https://files.test/elsewhere");
          await page.goBack();
          await mount(page);
          await toList(page, phone && search(page).includes("file="));
          await expectPlace(page, top);
          expect(errors.filter((error) => !/40|503|Load failed|access control/.test(error))).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    }

    // a phone has to leave the file's details to scroll, which gives the opening up
    test.skipIf(phone)(
      "closing returns to where the person scrolled while the document loaded",
      async () => {
        const { page, context, errors } = await open(width, height);
        try {
          await visit(page, addressOf(SORTED));
          const list = await scrolledList(page, "Bericht.odt");
          const held = await holdEditor(page);
          await openFromList(page, "Bericht.odt", phone);
          const top = await scrollOn(page, list);
          held.resolve();
          await finishLoading(page);
          await pressWayBack(page, phone);
          await page.waitForFunction(() => !location.search.includes("view=edit"));
          await expectPlace(page, top);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      },
      60_000,
    );

    test("the way back after a document that fails on reload leaves the list where the person scrolls on", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        const list = await openLoaded(page, "Bericht.odt", phone);
        await page.reload();
        const initial = { ...snapshot(new URL(page.url())), editor: null, errorCode: "unavailable" };
        await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
        await page.waitForFunction(() => typeof window.mountDocumentFiles === "function");
        await page.evaluate((value) => window.mountDocumentFiles(value), initial);
        await back(page).click();
        await page.waitForFunction(() => !location.search.includes("view=edit"));
        await toList(page, phone);
        await expectPlace(page, list.top);
        const top = await scrollOn(page, list);
        await page.goto("https://files.test/elsewhere");
        await page.goBack();
        await mount(page);
        await toList(page, phone && search(page).includes("file="));
        await expectPlace(page, top);
        expect(errors.filter((error) => !/40|503/.test(error))).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  });
}
