import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { ARCHIVE, first, GARDEN, PLANS, PRICES, usual } from "./files-scenes.fixture";
import { DIRECTORY, type FakeFiles } from "./files-server.fixture";
import { type OpenFiles, openFiles, prepareShell, press } from "./files-shell.fixture";
import { accessButton, levelOf, openNew, rowMenu, share } from "./storages.steps.fixture";

// What a person does with a whole storage: create it, share it, change it, delete it and bring it back.

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const inFiles = async (files: FakeFiles, options: Parameters<typeof openFiles>[2], run: (page: OpenFiles) => Promise<void>) => {
  const page = await openFiles(browser, files, options);
  try {
    await run(page);
    expect(page.errors).toEqual([]);
  } finally {
    await page.context.close();
  }
};
const garden = `/app/files/${GARDEN}`;
const dialog = (tab: Page) => tab.locator('[data-k2-part="Dialog"]').last();
const nameField = (tab: Page) => dialog(tab).getByRole("textbox", { name: "Name" });
const button = (tab: Page, name: string) => dialog(tab).getByRole("button", { name, exact: true });
const search = (tab: Page) => dialog(tab).locator('[data-k2-part="Lookup"] input');
const creations = (files: FakeFiles) => files.writes.filter(({ method, path }) => method === "POST" && path === "/storages");
const inSidebar = (tab: Page, id: string) => tab.locator(`nav a[href="/app/files/${id}"]`);
const until = async (what: string, check: () => Promise<boolean> | boolean) => {
  const end = performance.now() + 8_000;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Waited in vain: ${what}`);
    await Bun.sleep(20);
  }
};

describe("A new storage", () => {
  test("is created with its icon and everyone it is shared with in one request, and opens", async () => {
    const files = usual();
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await until("the focus on the name", () => nameField(tab).evaluate((field) => field === document.activeElement));
      expect(await button(tab, "Anlegen").isDisabled()).toBe(true);
      await nameField(tab).fill("  Werkstatt ");
      await press(dialog(tab).getByRole("button", { name: /Ordner/ }));
      await press(tab.getByRole("gridcell", { name: "Hammer" }));
      await share(tab, "Jonas Brandt");
      await share(tab, "Beetgruppe");
      await share(tab, "Beetwächter");
      await tab.keyboard.press("Escape");
      expect(await dialog(tab).count()).toBe(1);
      await press(levelOf(tab, "Jonas Brandt"));
      await press(tab.getByRole("menuitemradio", { name: /Ansehen/ }));
      await press(levelOf(tab, "Beetgruppe"));
      await press(tab.getByRole("menuitem", { name: "Entfernen" }));
      await press(button(tab, "Anlegen"));
      await tab.getByText("„Werkstatt“ angelegt und geteilt").waitFor();
      expect(creations(files).map(({ body }) => body)).toEqual([
        {
          name: "Werkstatt",
          icon: "hammer",
          key: expect.any(String),
          access: [
            { principal: { type: "user", userId: DIRECTORY.jonas.userId }, permission: "read" },
            { principal: { type: "service_account", serviceAccountId: DIRECTORY.watering.serviceAccountId }, permission: "write" },
          ],
        },
      ]);
      const made = files.storages.at(-1)!.id;
      await tab.waitForURL(`**/app/files/${made}`);
      await inSidebar(tab, made).locator('.k2-icon[data-name="hammer"]').first().waitFor();
    });
  });

  test("on a phone: when a sheet has left, the dialog under it takes the next tap", async () => {
    const files = first();
    await inFiles(files, { width: 390 }, async ({ tab }) => {
      // The sheets move here, as they do for most people.
      await tab.emulateMedia({ reducedMotion: "no-preference" });
      const back = () => until("only the dialog", async () => (await tab.locator("[role=dialog]").count()) === 1);
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await press(dialog(tab).getByRole("button", { name: /Ordner/ }), "tap");
      await press(tab.getByRole("gridcell", { name: "Hammer" }), "tap");
      await back();
      await press(dialog(tab).getByRole("button", { name: "Hinzufügen" }), "tap");
      const sheet = tab.locator("[role=dialog]").last();
      await sheet.locator('[data-k2-part="Lookup"] input').fill("Jonas");
      await press(sheet.getByRole("option", { name: /Jonas Brandt/ }), "tap");
      await tab.keyboard.press("Escape");
      await back();
      await press(button(tab, "Anlegen"), "tap");
      await tab.getByText("„Werkstatt“ angelegt und geteilt").waitFor();
      expect(creations(files).length).toBe(1);
    });
  });

  test("Enter in the search for people creates nothing, and takes only what was marked", async () => {
    const files = usual();
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await press(dialog(tab).getByRole("button", { name: "Hinzufügen" }));
      await search(tab).press("Enter");
      await search(tab).fill("niemand");
      await search(tab).press("Enter");
      await settled(tab);
      expect(await dialog(tab).getByRole("button", { name: "Bearbeiten", exact: true }).count()).toBe(0);
      await search(tab).fill("Ilse");
      await tab.getByRole("option", { name: /Ilse Okafor/ }).waitFor();
      await search(tab).press("ArrowDown");
      await tab.keyboard.press("Enter");
      await levelOf(tab, "Ilse Okafor").waitFor();
      expect(creations(files)).toEqual([]);
      expect(await nameField(tab).inputValue()).toBe("Werkstatt");
      await tab.keyboard.press("Escape");
      await nameField(tab).press("Enter");
      await tab.getByText("„Werkstatt“ angelegt und geteilt").waitFor();
      expect(creations(files).length).toBe(1);
    });
  });

  test("nobody is in the list twice, and with a group it says which permission counts", async () => {
    const files = usual();
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await share(tab, "Jonas Brandt");
      // The row of the search still stands there: a second press adds nobody.
      const again = dialog(tab).locator('[role="option"]', { hasText: "Jonas Brandt" }).first();
      if (await again.count()) await press(again);
      expect(await levelOf(tab, "Jonas Brandt").count()).toBe(1);
      const counts = dialog(tab).getByText("gilt das höhere Recht");
      expect(await counts.count()).toBe(0);
      await share(tab, "Beetgruppe");
      await counts.waitFor();
      await search(tab).fill("Mara");
      await settled(tab);
      expect(await dialog(tab).getByText("Mara Weiss").count()).toBe(0);
    });
  });

  test("the press after a lost answer finds the first storage and creates no second one", async () => {
    const files = usual();
    let lost = 0;
    files.after = ({ method, path }) => (method === "POST" && path === "/storages" && lost++ === 0 ? "offline" : undefined);
    await inFiles(files, {}, async ({ tab }) => {
      const before = files.storages.length;
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await share(tab, "Jonas Brandt");
      await tab.keyboard.press("Escape");
      await press(button(tab, "Anlegen"));
      await dialog(tab).getByText("Vielleicht gibt es die Ablage schon").waitFor();
      expect(await nameField(tab).inputValue()).toBe("Werkstatt");
      expect(await nameField(tab).isDisabled()).toBe(true);
      await press(button(tab, "Erneut versuchen"));
      await tab.getByText("„Werkstatt“ angelegt und geteilt").waitFor();
      expect(files.storages.length).toBe(before + 1);
      const [one, two] = creations(files).map(({ body }) => body);
      expect(two).toEqual(one);
    });
  });

  test("a refusal keeps everything that was typed and picked, and can be corrected", async () => {
    const files = usual();
    let refused = 0;
    files.before = ({ method, path }) => {
      if (method === "POST" && path === "/storages" && refused === 0)
        files.after = () => ({ status: 404, body: { code: "ACCESS_GONE", message: "Ein Konto gibt es nicht mehr." } });
      else files.after = () => {};
      if (method === "POST") refused++;
    };
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await share(tab, "Jonas Brandt");
      await tab.keyboard.press("Escape");
      await press(button(tab, "Anlegen"));
      await dialog(tab).getByText("Ein Konto gibt es nicht mehr.").waitFor();
      expect(await nameField(tab).inputValue()).toBe("Werkstatt");
      expect(await nameField(tab).isDisabled()).toBe(false);
      expect(await levelOf(tab, "Jonas Brandt").isEnabled()).toBe(true);
    });
  });

  test("may have the name of another one: the dialog says so, and the list tells them apart", async () => {
    const files = usual();
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("stadtgarten");
      await dialog(tab).getByText("So heißt schon eine andere Ablage").waitFor();
      await press(button(tab, "Anlegen"));
      await tab.getByText("„stadtgarten“ angelegt").waitFor();
      const same = async () =>
        (await tab.locator('nav a[href^="/app/files/"]').allTextContents()).filter((text) => /stadtgarten/i.test(text));
      await until("both storages in the sidebar", async () => (await same()).length > 1);
      const labels = await same();
      expect(new Set(labels).size).toBe(labels.length);
    });
  });

  test("stands as a row while there are few, and as a plus from three on; the first page offers it too", async () => {
    await inFiles(first(), {}, async ({ tab }) => {
      const all = tab.getByRole("button", { name: "Neue Ablage", exact: true });
      expect(await all.filter({ visible: true }).count()).toBe(2);
      expect(await tab.locator('nav [data-k2-part="Nav"], [data-k2-part="Nav"]').first().getByText("Neue Ablage").count()).toBe(1);
    });
    await inFiles(usual(), {}, async ({ tab }) => {
      expect(await tab.locator('[data-k2-part="Nav"]').first().getByText("Neue Ablage").filter({ visible: true }).count()).toBe(0);
      await openNew(tab);
    });
  });
});

describe("Who has access", () => {
  test("no display asks for it: the folder's one answer serves the head, the phone row and the dialog", async () => {
    for (const width of [1440, 390]) {
      const files = usual();
      await inFiles(files, { path: garden, width }, async ({ tab }) => {
        await accessButton(tab).waitFor();
        expect(await accessButton(tab).count()).toBe(1);
        await press(accessButton(tab));
        await dialog(tab).getByText("Die Rechte gelten für die ganze Ablage.").waitFor();
        for (const name of ["Jonas Brandt", "Ilse Okafor", "Beetgruppe"]) await dialog(tab).getByText(name).first().waitFor();
        expect(
          await dialog(tab)
            .getByText(/angemeldet/i)
            .count(),
        ).toBe(0);
        expect(files.asked.filter((request) => /access|entities/.test(request))).toEqual([]);
      });
    }
  });

  test("a change is stored, and the head shows it", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await press(tab.getByRole("button", { name: "Mehr", exact: true }));
      await press(tab.getByRole("menuitem", { name: "Zugriff" }));
      await press(levelOf(tab, "Ilse Okafor"));
      await press(tab.getByRole("menuitemradio", { name: /Verwalten/ }));
      await press(dialog(tab).getByRole("button", { name: /^Speichern/ }));
      await tab.getByText("Zugriff gespeichert").waitFor();
      expect(files.access.get(GARDEN)?.find((entry) => entry.displayName === "Ilse Okafor")?.permission).toBe("admin");
      expect(files.asked.filter((request) => /^GET .*access/.test(request))).toEqual([]);
    });
  });

  test("whoever is no manager sees their own role and nothing about others", async () => {
    for (const [storage, words] of [
      [PRICES, "Nur ansehen"],
      [ARCHIVE, "Du kannst bearbeiten"],
    ] as const)
      for (const width of [1440, 390]) {
        const files = usual();
        files.share(storage, "jonas", "admin");
        await inFiles(files, { path: `/app/files/${storage}`, width }, async ({ tab }) => {
          expect(await tab.getByText(words, { exact: true }).filter({ visible: true }).count()).toBe(1);
          expect(await tab.locator('[data-k2-part="Avatar.Stack"]').count()).toBe(0);
          expect(await tab.getByText(/Jonas Brandt|Mitglied/).count()).toBe(
            storage === ARCHIVE ? 0 : await tab.locator("td", { hasText: "Jonas Brandt" }).count(),
          );
          await press(tab.getByRole("button", { name: "Mehr", exact: true }));
          await tab.getByRole("menuitemradio").first().waitFor();
          expect(await tab.getByRole("menuitem", { name: /Zugriff|Name und Zeichen|Löschen/ }).count()).toBe(0);
          expect(files.asked.filter((request) => /access/.test(request))).toEqual([]);
        });
      }
  });

  test("My files is only for its person: no sharing, no other name, no deleting", async () => {
    await inFiles(usual(), {}, async ({ tab }) => {
      await tab.getByText("Nur du", { exact: true }).waitFor();
      expect(await tab.locator('nav a[href="/app/files"]').first().getAttribute("aria-haspopup")).toBeNull();
      await press(tab.getByRole("button", { name: "Mehr", exact: true }));
      await tab.getByRole("menuitemradio").first().waitFor();
      expect(await tab.getByRole("menuitem", { name: /Zugriff|Name und Zeichen|Löschen/ }).count()).toBe(0);
    });
  });

  test("whoever loses Manage loses the open dialog and hears why", async () => {
    for (const open of ["Zugriff", "Name und Zeichen"]) {
      const files = usual();
      await inFiles(files, { path: garden }, async ({ tab }) => {
        await press(tab.getByRole("button", { name: "Mehr", exact: true }));
        await press(tab.getByRole("menuitem", { name: open }));
        await dialog(tab).waitFor();
        files.become(GARDEN, "read");
        await tab.getByText("Du verwaltest „Stadtgarten“ nicht mehr.").waitFor();
        await until("no dialog", async () => (await tab.locator('[data-k2-part="Dialog"]').count()) === 0);
        await tab.getByText("Nur ansehen", { exact: true }).first().waitFor();
        expect(await accessButton(tab).count()).toBe(0);
      });
    }
  });
});

describe("Name, icon and deleting", () => {
  test("a new name and icon show at once, and Undo brings both back", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
      await nameField(tab).fill("Gemeinschaftsgarten");
      await press(dialog(tab).getByRole("button", { name: /Pflanze/ }));
      await press(tab.getByRole("gridcell", { name: "Haus" }));
      await press(button(tab, "Speichern"));
      await tab.getByText("Gespeichert").waitFor();
      await inSidebar(tab, GARDEN).first().getByText("Gemeinschaftsgarten").waitFor();
      await press(tab.getByRole("button", { name: /Rückgängig/ }));
      await inSidebar(tab, GARDEN).first().getByText("Stadtgarten", { exact: true }).waitFor();
      expect(files.writes.map(({ body }) => body)).toEqual([
        { name: "Gemeinschaftsgarten", icon: "building" },
        { name: "Stadtgarten", icon: "plant-2" },
      ]);
    });
  });

  test("a failed change keeps the dialog and what was typed", async () => {
    const files = usual();
    files.before = ({ method }) => (method === "PATCH" ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
      await nameField(tab).fill("Anders");
      await nameField(tab).press("Enter");
      await dialog(tab).getByText("Cloud antwortet nicht").waitFor();
      expect(await nameField(tab).inputValue()).toBe("Anders");
    });
  });

  test("deleting says how many files go, and Undo works after another page was opened", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      files.add(GARDEN, "Gerade eben.txt", 5);
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Löschen" }));
      await dialog(tab).getByText("Auch die 9 Dateien darin werden gelöscht. Du kannst die Ablage 30 Tage lang zurückholen.").waitFor();
      await press(button(tab, "Löschen"));
      await tab.getByText("„Stadtgarten“ gelöscht").waitFor();
      await tab.waitForURL("**/app/files");
      await until("the storage out of the sidebar", async () => (await inSidebar(tab, GARDEN).count()) === 0);
      await press(inSidebar(tab, PRICES).first());
      await tab.waitForURL(`**/app/files/${PRICES}`);
      await press(tab.getByRole("button", { name: /Rückgängig/ }));
      await tab.getByText("„Stadtgarten“ ist wieder da").waitFor();
      await inSidebar(tab, GARDEN).first().waitFor();
    });
  });

  test("Cancel deletes nothing", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Löschen" }));
      await press(dialog(tab).getByRole("button", { name: "Abbrechen" }));
      await settled(tab);
      expect(files.writes).toEqual([]);
    });
  });

  test("a manager who comes back to a deleted storage can restore it, others find nothing", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Löschen" }));
      await press(button(tab, "Löschen"));
      await tab.waitForURL("**/app/files");
      await tab.goBack();
      const said = tab.getByText("„Stadtgarten“ ist gelöscht. Du kannst die Ablage bis zum 17. April 2027 zurückholen.");
      await said.waitFor();
      await tab.reload();
      await tab.waitForSelector("body[data-ready]", { state: "attached" });
      await said.waitFor();
      await press(tab.getByRole("button", { name: "Wiederherstellen" }));
      await tab.locator(`a[href="/app/files/${PLANS}"]`).first().waitFor();
      Object.assign(files.storages.find(({ id }) => id === GARDEN)!, { deletedAt: "2027-03-18T10:00:00.000Z", permission: "write" });
      files.access.set(GARDEN, []);
      await tab.reload();
      await tab.getByText("existiert nicht, oder du hast keinen Zugriff darauf").waitFor();
      expect(await tab.getByRole("button", { name: "Wiederherstellen" }).count()).toBe(0);
    });
  });

  test("somebody who lost Manage meanwhile cannot take the deletion back, and hears it", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Löschen" }));
      await press(button(tab, "Löschen"));
      await tab.getByText("„Stadtgarten“ gelöscht").waitFor();
      files.storages.find(({ id }) => id === GARDEN)!.permission = "read";
      await press(tab.getByRole("button", { name: /Rückgängig/ }));
      await tab.getByText("existiert nicht, oder du hast keinen Zugriff darauf").first().waitFor();
      expect(files.storages.find(({ id }) => id === GARDEN)?.deletedAt).not.toBeNull();
    });
  });
});
