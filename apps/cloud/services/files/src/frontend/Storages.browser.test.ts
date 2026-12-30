import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { refuse } from "../service/messages";
import { ARCHIVE, first, GARDEN, longNames, PLANS, PRICES, usual } from "./files-scenes.fixture";
import { DIRECTORY, type FakeFiles, idOf, PLATFORM, type Reply, refused } from "./files-server.fixture";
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
const looksOf = (files: FakeFiles) => {
  const { name, icon } = files.storages.find(({ id }) => id === GARDEN)!;
  return { name, icon };
};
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

  for (const [what, second] of Object.entries({
    "accounts being changed": refused(refuse("de", "ACCESS_BUSY")),
    "too many requests": PLATFORM.tooMany,
    "an ended sign-in": PLATFORM.signedOut,
    "an error in Cloud": PLATFORM.broken,
    "no connection": "offline",
  } satisfies Record<string, Reply | "offline">))
    test(`a lost answer and then ${what}: the list stays as it was sent until the server says what there is`, async () => {
      const files = usual();
      let sent = 0;
      files.after = ({ method, path }) => (method === "POST" && path === "/storages" && ++sent === 1 ? "offline" : undefined);
      await inFiles(files, {}, async ({ tab }) => {
        const before = files.storages.length;
        await openNew(tab);
        await nameField(tab).fill("Werkstatt");
        await share(tab, "Jonas Brandt");
        await tab.keyboard.press("Escape");
        await press(button(tab, "Anlegen"));
        await button(tab, "Erneut versuchen").waitFor();
        // The storage is there by now, and Jonas has access. The second request does not reach it.
        files.after = ({ method, path }) => (method === "POST" && path === "/storages" ? second : undefined);
        await press(button(tab, "Erneut versuchen"));
        await until("the second answer", () => creations(files).length === 2);
        await until("the button again", () => button(tab, "Erneut versuchen").isEnabled());
        await dialog(tab).getByText("Vielleicht gibt es die Ablage schon").waitFor();
        expect(
          await dialog(tab)
            .getByText(/Rate limit|Authentication|Internal/)
            .count(),
        ).toBe(0);
        expect(await nameField(tab).isDisabled()).toBe(true);
        expect(await levelOf(tab, "Jonas Brandt").isDisabled()).toBe(true);
        files.after = () => {};
        await press(button(tab, "Erneut versuchen"));
        await tab.getByText("„Werkstatt“ angelegt und geteilt").waitFor();
        expect(files.storages.length).toBe(before + 1);
        const [one, two, three] = creations(files).map(({ body }) => body);
        expect([two, three]).toEqual([one, one]);
      });
    });

  test("whoever closes the dialog after a lost answer hears that the storage may exist", async () => {
    const files = usual();
    files.after = ({ method, path }) => (method === "POST" && path === "/storages" ? "offline" : undefined);
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await share(tab, "Jonas Brandt");
      await tab.keyboard.press("Escape");
      await press(button(tab, "Anlegen"));
      await button(tab, "Erneut versuchen").waitFor();
      await press(button(tab, "Abbrechen"));
      await tab.getByText("„Werkstatt“ wurde vielleicht angelegt").waitFor();
      // What to do about it stays until the person has seen it.
      const note = tab.locator('[data-k2-part="Notice"]', { hasText: "dann prüfe, wer Zugriff hat" });
      await note.waitFor();
      await press(note.getByRole("button", { name: "Verstanden" }));
      await until("no note", async () => (await note.count()) === 0);
      await inSidebar(tab, files.storages.at(-1)!.id).first().waitFor();
    });
  });

  test("a corrected list that comes after the storage opens the storage and says that the correction is not in it", async () => {
    const files = usual();
    // The first request is still on its way when the second one is refused, and is carried out after it.
    files.before = ({ method, path }) => (method === "POST" && path === "/storages" ? "offline" : undefined);
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await share(tab, "Jonas Brandt");
      await share(tab, "Ilse Okafor");
      await tab.keyboard.press("Escape");
      await press(button(tab, "Anlegen"));
      await button(tab, "Erneut versuchen").waitFor();
      files.before = () => {};
      files.after = ({ method, path }) => (method === "POST" && path === "/storages" ? refused(refuse("de", "ACCESS_GONE")) : undefined);
      await press(button(tab, "Erneut versuchen"));
      await dialog(tab).getByText("Jemand aus der Liste hat kein Konto mehr").waitFor();
      expect(await nameField(tab).isDisabled()).toBe(false);
      files.after = () => {};
      await press(levelOf(tab, "Jonas Brandt"));
      await press(tab.getByRole("menuitem", { name: "Entfernen" }));
      await press(button(tab, "Anlegen"));
      await tab.getByText("Der erste Versuch hatte die Ablage schon angelegt").waitFor();
      const note = tab.locator('[data-k2-part="Notice"]', { hasText: "Dein erster Versuch hat die Ablage „Werkstatt“ schon angelegt" });
      await note.waitFor();
      const made = files.storages.at(-1)!.id;
      await tab.waitForURL(`**/app/files/${made}`);
      expect(await tab.getByText("angelegt und geteilt").count()).toBe(0);
      expect(files.access.get(made)?.map(({ displayName }) => displayName)).toContain("Jonas Brandt");
      await press(note.getByRole("button", { name: "Zugriff prüfen" }));
      await dialog(tab).getByText("Jonas Brandt").first().waitFor();
      expect(await note.count()).toBe(0);
    });
  });

  test("a refusal keeps everything that was typed and picked, and can be corrected", async () => {
    const files = usual();
    let count = 0;
    files.before = ({ method, path }) => {
      if (method === "POST" && path === "/storages" && count === 0) files.after = () => refused(refuse("de", "ACCESS_GONE"));
      else files.after = () => {};
      if (method === "POST") count++;
    };
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await share(tab, "Jonas Brandt");
      await tab.keyboard.press("Escape");
      await press(button(tab, "Anlegen"));
      await dialog(tab).getByText("Jemand aus der Liste hat kein Konto mehr").waitFor();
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

  test("does not take itself for another one with this name while its answer is on the way", async () => {
    const files = usual();
    const answered = Promise.withResolvers<void>();
    files.after = async ({ method, path }) => {
      if (method !== "POST" || path !== "/storages") return;
      files.send({ type: "storage.changed", storageId: files.storages.at(-1)!.id });
      await answered.promise;
    };
    await inFiles(files, {}, async ({ tab }) => {
      await openNew(tab);
      await nameField(tab).fill("Werkstatt");
      await press(button(tab, "Anlegen"));
      await tab.locator("nav").getByText("Werkstatt", { exact: true }).first().waitFor();
      const hints = await dialog(tab).getByText("So heißt schon eine andere Ablage").count();
      answered.resolve();
      expect(hints).toBe(0);
      await tab.getByText("„Werkstatt“ angelegt").waitFor();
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

  test("an answer that got lost is looked up in the list, so that nobody has access unseen", async () => {
    for (const known of [true, false]) {
      const files = usual();
      const grants = () => files.writes.filter(({ method }) => method === "POST").length;
      files.after = ({ method, path }) =>
        path.endsWith("/access") && (method === "POST" ? grants() === 1 : !known) ? "offline" : undefined;
      await inFiles(files, { path: garden }, async ({ tab }) => {
        await press(accessButton(tab));
        await dialog(tab).getByRole("searchbox").fill("Deniz");
        await press(dialog(tab).getByRole("button", { name: /Deniz Aydın/ }));
        await press(dialog(tab).getByRole("button", { name: /^Speichern/ }));
        if (known) await tab.getByText("Zugriff gespeichert").waitFor();
        else {
          await dialog(tab).getByText("Änderung offen").first().waitFor();
          await press(dialog(tab).getByRole("button", { name: /^Verwerfen/ }));
          await press(dialog(tab).getByRole("button", { name: "Schließen" }).last());
          await tab.getByText("Der Zugriff wurde vielleicht nicht gespeichert").waitFor();
          const note = tab.locator('[data-k2-part="Notice"]', { hasText: "Prüfe, wer Zugriff auf „Stadtgarten“ hat." });
          files.after = () => {};
          await press(note.getByRole("button", { name: "Zugriff prüfen" }));
          await dialog(tab).getByText("Deniz Aydın").first().waitFor();
        }
        expect(files.access.get(GARDEN)?.filter(({ displayName }) => displayName === "Deniz Aydın").length).toBe(1);
        expect(grants()).toBe(1);
      });
    }
  });

  test("the note to check access goes with its storage and comes back with it, and stays while the list cannot be read", async () => {
    const files = usual();
    const lost = ({ method, path }: { method: string; path: string }) =>
      path.endsWith("/access") && (method === "POST" || method === "GET") ? ("offline" as const) : undefined;
    files.after = lost;
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await press(accessButton(tab));
      await dialog(tab).getByRole("searchbox").fill("Deniz");
      await press(dialog(tab).getByRole("button", { name: /Deniz Aydın/ }));
      await press(dialog(tab).getByRole("button", { name: /^Speichern/ }));
      await dialog(tab).getByText("Änderung offen").first().waitFor();
      await press(dialog(tab).getByRole("button", { name: /^Verwerfen/ }));
      await press(dialog(tab).getByRole("button", { name: "Schließen" }).last());
      const note = tab.locator('[data-k2-part="Notice"]', { hasText: "Prüfe, wer Zugriff auf „Stadtgarten“ hat." });
      await note.waitFor();
      files.elsewhere(GARDEN, { deletedAt: "2027-03-18T10:00:00.000Z", removedAt: "2027-04-17T10:00:00.000Z" });
      await tab.getByText("„Stadtgarten“ ist gelöscht.").waitFor();
      await until("no note", async () => (await note.count()) === 0);
      files.elsewhere(GARDEN, { deletedAt: null, removedAt: null });
      await note.waitFor();
      // No storage can be read now. That does not mean that this one is gone.
      const reads = () => files.asked.filter((request) => request === "GET /storages").length;
      const before = reads();
      files.after = (request) => (request.method === "GET" && request.path === "/storages" ? "offline" : lost(request));
      files.elsewhere(PRICES, { name: "Saatgut" });
      await until("a failed read", () => reads() > before);
      await settled(tab);
      // A list that nobody has seen settles nothing.
      await press(note.getByRole("button", { name: "Zugriff prüfen" }));
      await dialog(tab).waitFor();
      await until("the list asked for", () => files.asked.at(-1) === `GET /storages/${GARDEN}/access`);
      await tab.keyboard.press("Escape");
      await until("no dialog", async () => (await tab.locator('[data-k2-part="Dialog"]').count()) === 0);
      expect(await note.count()).toBe(1);
      files.after = () => {};
      await press(note.getByRole("button", { name: "Zugriff prüfen" }));
      await dialog(tab).getByText("Deniz Aydın").first().waitFor();
      await until("the note settled", async () => (await note.count()) === 0);
    });
  });

  test("a storage has one note however often an answer got lost, and only a list in an open dialog settles it", async () => {
    const files = usual();
    const list = `/storages/${GARDEN}/access`;
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const notes = tab.locator('[data-k2-part="Notice"]', { hasText: "Prüfe, wer Zugriff auf „Stadtgarten“ hat." });
      const add = async (name: string) => {
        files.after = ({ method, path }) => {
          if (path !== list || method !== "POST") return;
          files.after = (request) => (request.path === list ? "offline" : undefined);
          return "offline";
        };
        await press(accessButton(tab));
        await dialog(tab).getByText("Ilse Okafor").first().waitFor();
        await dialog(tab).getByRole("searchbox").fill(name);
        await press(dialog(tab).getByRole("button", { name: new RegExp(name) }));
        await press(dialog(tab).getByRole("button", { name: /^Speichern/ }));
        await dialog(tab).getByText("Änderung offen").first().waitFor();
        await press(dialog(tab).getByRole("button", { name: /^Verwerfen/ }));
        await press(dialog(tab).getByRole("button", { name: "Schließen" }).last());
        await notes.first().waitFor();
      };
      await add("Deniz Aydın");
      await add("Beetwächter");
      expect(await notes.count()).toBe(1);

      // The list comes when the person has closed the dialog again.
      const slow = Promise.withResolvers<void>();
      files.after = async ({ path }) => (path === list ? await slow.promise : undefined);
      await press(notes.getByRole("button", { name: "Zugriff prüfen" }));
      await dialog(tab).waitFor();
      const arrives = tab.waitForResponse((response) => response.url().endsWith(list));
      await tab.keyboard.press("Escape");
      await until("no dialog", async () => (await tab.locator('[data-k2-part="Dialog"]').count()) === 0);
      slow.resolve();
      await (await arrives).finished();
      await settled(tab);
      expect(await notes.count()).toBe(1);

      files.after = () => {};
      await press(notes.getByRole("button", { name: "Zugriff prüfen" }));
      for (const name of ["Deniz Aydın", "Beetwächter"]) await dialog(tab).getByText(name).first().waitFor();
      await until("no note", async () => (await notes.count()) === 0);
    });
  });

  test("whoever has a dialog open while another manager deletes the storage hears that it is deleted", async () => {
    for (const open of ["Zugriff", "Name und Zeichen"]) {
      const files = usual();
      await inFiles(files, { path: garden }, async ({ tab }) => {
        await press(tab.getByRole("button", { name: "Mehr", exact: true }));
        await press(tab.getByRole("menuitem", { name: open }));
        await dialog(tab).waitFor();
        files.elsewhere(GARDEN, { deletedAt: "2027-03-18T10:00:00.000Z", removedAt: "2027-04-17T10:00:00.000Z" });
        await tab.getByText("„Stadtgarten“ gelöscht").waitFor();
        await until("no dialog", async () => (await tab.locator('[data-k2-part="Dialog"]').count()) === 0);
        expect(await tab.getByText("Du verwaltest").count()).toBe(0);
      });
    }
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
        { name: "Stadtgarten", icon: "plant-2", replaces: { name: "Gemeinschaftsgarten", icon: "building" } },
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

  test("after a lost answer the name is sent again, also when it is back at the old one", async () => {
    const files = usual();
    let lost = 0;
    files.after = ({ method }) => (method === "PATCH" && lost++ === 0 ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
      await nameField(tab).fill("Anders");
      await press(button(tab, "Speichern"));
      await dialog(tab).getByText("Cloud antwortet nicht").waitFor();
      await nameField(tab).fill("Stadtgarten");
      await press(button(tab, "Speichern"));
      await tab.getByText("Gespeichert").waitFor();
      expect(files.writes.at(-1)?.body).toEqual({ name: "Stadtgarten" });
      expect(files.storages.find(({ id }) => id === GARDEN)?.name).toBe("Stadtgarten");
    });
  });

  for (const [mine, theirs] of [
    [{ name: "Gemeinschaftsgarten" }, { icon: "hammer" }],
    [{ icon: "building" }, { name: "Garten der Schule" }],
  ] as const)
    for (const stored of [true, false])
      test(`a lost answer about the ${Object.keys(mine)}, ${stored ? "" : "not "}stored: nothing of another manager is taken back`, async () => {
        const files = usual();
        let lost = 0;
        files[stored ? "after" : "before"] = ({ method }: { method: string }) =>
          method === "PATCH" && lost++ === 0 ? ("offline" as const) : undefined;
        await inFiles(files, { path: garden }, async ({ tab }) => {
          const before = looksOf(files);
          await rowMenu(tab, GARDEN);
          await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
          if ("name" in mine) await nameField(tab).fill(mine.name);
          else {
            await press(dialog(tab).getByRole("button", { name: /Pflanze/ }));
            await press(tab.getByRole("gridcell", { name: "Haus" }));
          }
          await press(button(tab, "Speichern"));
          await dialog(tab).getByText("Cloud antwortet nicht").waitFor();
          files.elsewhere(GARDEN, theirs);
          await ("name" in theirs
            ? inSidebar(tab, GARDEN).first().getByText(theirs.name)
            : inSidebar(tab, GARDEN).locator('.k2-icon[data-name="hammer"]').first()
          ).waitFor();
          await press(button(tab, "Speichern"));
          await tab.getByText("Gespeichert").waitFor();
          expect(looksOf(files)).toEqual({ ...before, ...mine, ...theirs });
          expect(files.writes.map(({ body }) => body)).toEqual([mine, mine]);
          const undo = tab.getByRole("button", { name: /Rückgängig/ });
          // The first attempt had replaced something, and its answer is lost: there is nothing that Undo could promise.
          if (stored) return expect(await undo.count()).toBe(0);
          await press(undo);
          await until("the old value", () => files.writes.length === 3);
          expect(looksOf(files)).toEqual({ ...before, ...theirs });
        });
      });

  for (const [mine, theirs] of [
    [{ name: "Gemeinschaftsgarten" }, { name: "Garten der Schule" }],
    [{ icon: "building" }, { icon: "hammer" }],
  ] as const)
    for (const lost of [false, true])
      test(`Undo brings back the ${Object.keys(mine)} that the server replaced, which the page never heard of${lost ? ", also after a lost answer" : ""}`, async () => {
        const files = usual();
        let sent = 0;
        // Another manager is faster, and the live update about it does not arrive.
        files.before = ({ method }) => {
          if (method !== "PATCH") return;
          if (lost && ++sent === 1) return "offline";
          if (looksOf(files).name === "Stadtgarten" && looksOf(files).icon === "plant-2")
            Object.assign(files.storages.find(({ id }) => id === GARDEN)!, theirs);
        };
        await inFiles(files, { path: garden }, async ({ tab }) => {
          const before = looksOf(files);
          await rowMenu(tab, GARDEN);
          await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
          if ("name" in mine) await nameField(tab).fill(mine.name);
          else {
            await press(dialog(tab).getByRole("button", { name: /Pflanze/ }));
            await press(tab.getByRole("gridcell", { name: "Haus" }));
          }
          await press(button(tab, "Speichern"));
          if (lost) {
            await dialog(tab).getByText("Cloud antwortet nicht").waitFor();
            await press(button(tab, "Speichern"));
          }
          await tab.getByText("Gespeichert").waitFor();
          expect(looksOf(files)).toEqual({ ...before, ...mine });
          await press(tab.getByRole("button", { name: /Rückgängig/ }));
          await until("the old value", () => files.writes.length === (lost ? 3 : 2));
          expect(looksOf(files)).toEqual({ ...before, ...theirs });
        });
      });

  test("Undo leaves alone what was changed again since, and says so", async () => {
    const files = usual();
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
      await nameField(tab).fill("Gemeinschaftsgarten");
      await press(button(tab, "Speichern"));
      await tab.getByText("Gespeichert").waitFor();
      files.elsewhere(GARDEN, { name: "Garten der Schule" });
      await press(tab.getByRole("button", { name: /Rückgängig/ }));
      await tab.getByText("Eine neuere Änderung bleibt bestehen").waitFor();
      expect(looksOf(files).name).toBe("Garten der Schule");
      await inSidebar(tab, GARDEN).first().getByText("Garten der Schule").waitFor();
    });
  });

  test("the storage that is being renamed is no other one with this name, a second one is", async () => {
    const files = usual();
    let lost = 0;
    files.after = ({ method }) => (method === "PATCH" && lost++ === 0 ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      const hint = dialog(tab).getByText("So heißt schon eine andere Ablage");
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Name und Zeichen" }));
      await nameField(tab).fill("Gemeinschaftsgarten");
      await press(button(tab, "Speichern"));
      await dialog(tab).getByText("Cloud antwortet nicht").waitFor();
      await inSidebar(tab, GARDEN).first().getByText("Gemeinschaftsgarten").waitFor();
      expect(await hint.count()).toBe(0);
      files.elsewhere(PRICES, { name: "Gemeinschaftsgarten" });
      await hint.waitFor();
    });
  });

  test("a second press after a lost answer finds the storage deleted, and Undo finds it restored", async () => {
    const files = usual();
    let lost = 0;
    files.after = ({ method }) => (method === "DELETE" && lost++ === 0 ? "offline" : undefined);
    await inFiles(files, { path: garden }, async ({ tab }) => {
      await rowMenu(tab, GARDEN);
      await press(tab.getByRole("menuitem", { name: "Löschen" }));
      await press(button(tab, "Löschen"));
      await press(tab.getByRole("button", { name: /Erneut versuchen/ }));
      await tab.getByText("„Stadtgarten“ gelöscht").waitFor();
      // Somebody else brings it back first.
      Object.assign(files.storages.find(({ id }) => id === GARDEN)!, { deletedAt: null, removedAt: null });
      await press(tab.getByRole("button", { name: /Rückgängig/ }).last());
      await tab.getByText("Diese Ablage ist schon wieder da").waitFor();
      expect(await tab.getByRole("button", { name: /Erneut versuchen/ }).count()).toBe(0);
      await inSidebar(tab, GARDEN).first().waitFor();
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

test("two long names without a space stay in every dialog, with the date that tells them apart and a free close button", async () => {
  const name = "Ablageordnung".repeat(10).slice(0, 120);
  for (const width of [1440, 390]) {
    const files = longNames();
    const [one, two] = [files.storage(idOf(301), name), files.storage(idOf(302), name, "admin", "2026-05-20T15:30:00.000Z")];
    files.share(two, "jonas", "read");
    await inFiles(files, { path: `/app/files/${two}`, width }, async ({ tab }) => {
      // How far the title runs out of the dialog or under its close button, in pixels.
      const over = () =>
        dialog(tab).evaluate((box) => {
          const title = box.querySelector(".k2-dialog-title")!;
          const range = document.createRange();
          range.selectNodeContents(title);
          const lines = [...range.getClientRects()];
          const inside = title.getBoundingClientRect();
          const close = box.querySelector('[data-slot="head"] button')?.getBoundingClientRect();
          const right = Math.max(...lines.map((line) => line.right));
          const bottom = Math.max(...lines.map((line) => line.bottom));
          return {
            text: title.textContent,
            wide: Math.max(0, box.scrollWidth - box.clientWidth, Math.round(right - inside.right)),
            under: close && right > close.left + 0.5 && bottom > close.top && lines[0]!.top < close.bottom ? 1 : 0,
            cut: Math.max(0, title.scrollHeight - title.clientHeight - 1),
          };
        });
      const said = async (text: string) => {
        await dialog(tab).getByText(text).first().waitFor();
        await settled(tab);
        const measured = await over();
        expect(measured).toMatchObject({ wide: 0, under: 0, cut: 0 });
        expect(measured.text).toContain(name);
        expect(measured.text).toContain("20.05.2026");
      };
      await press(tab.getByRole("button", { name: "Mehr", exact: true }));
      await press(tab.getByRole("menuitem", { name: "Zugriff" }));
      await said("Die Rechte gelten für die ganze Ablage.");
      await press(dialog(tab).getByRole("button", { name: "Schließen" }).first());
      await until("no dialog", async () => (await tab.locator('[data-k2-part="Dialog"]').count()) === 0);
      if (width === 1440) {
        await rowMenu(tab, two);
        await press(tab.getByRole("menuitem", { name: "Löschen" }));
        await said("Du kannst die Ablage 30 Tage lang zurückholen.");
        await press(button(tab, "Löschen"));
        await tab.waitForURL("**/app/files");
        await tab.goBack();
        await tab.getByRole("button", { name: "Wiederherstellen" }).waitFor();
        expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      }
      expect(files.storages.find(({ id }) => id === one)?.deletedAt).toBeNull();
    });
  }
});
