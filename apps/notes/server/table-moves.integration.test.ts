import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import type { Browser } from "playwright";
import * as Y from "yjs";
import { launchBrowser, pageErrors } from "../../../packages/ui/test/browser";
import { createDisposableDatabase, databaseSuite } from "../../../scripts/fixtures/test-infra";
import { build } from "../scripts/build";
import { migrate } from "./database";
import { serveNotes } from "./runtime";

const TABLE = "Team\n\n| Name | City | Role |\n| --- | --- | --- |\n| Ann | Rome | Lead |\n| Bob | Oslo | Test |\n\nEnd";

databaseSuite()("Notes: a shared table", () => {
  let directory: string;
  let database: Awaited<ReturnType<typeof createDisposableDatabase>>;
  let runtime: Awaited<ReturnType<typeof serveNotes>>;
  let browser: Browser;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "notes-table-moves-"));
    const staticDirectory = join(directory, "dist");
    await build({ development: false, outdir: staticDirectory });
    database = await createDisposableDatabase("notes_table_moves");
    const db = new SQL(database.url);
    await migrate(db);
    const options = {
      storageBytes: 1024 ** 3,
      maxConnections: 20,
      maxOpenPads: 10,
      origin: "http://127.0.0.1",
      hostname: "127.0.0.1",
      port: 0,
      staticDirectory,
    };
    runtime = await serveNotes(db, options);
    options.origin = runtime.server.url.origin;
    browser = await launchBrowser();
  }, 60_000);
  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await runtime?.stop();
      await database?.drop();
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });

  test("somebody moves the column of a cell while another person types in it: the text stands once in its cell", async () => {
    const initial = new Y.Doc();
    initial.getText("text").insert(0, TABLE);
    const shared = await runtime.service.create(Y.encodeStateAsUpdate(initial), "192.0.2.1");
    initial.destroy();
    const open = async () => {
      const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block" });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors = pageErrors(page);
      await page.goto(`${runtime.server.url.origin}/p/${shared.editId}`);
      const cell = (r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
      await cell(1, 0).waitFor();
      return { context, page, errors, cell };
    };
    const ann = await open();
    const bob = await open();
    /** The note as the server has it. */
    const reads = async (text: string) => {
      const until = performance.now() + 10_000;
      for (;;) {
        const { content } = await runtime.service.read(shared.readId);
        if (content === text || performance.now() > until) return expect(content).toBe(text);
        await ann.page.waitForTimeout(25);
      }
    };

    await ann.cell(1, 0).click();
    await ann.page.keyboard.type("Ma");
    await reads(TABLE.replace("Ann", "Ma"));
    // The next letters and the move cross: neither side knows of the other.
    await ann.context.setOffline(true);
    await ann.page.keyboard.type("ri");
    await bob.cell(0, 0).click();
    await bob.page.keyboard.press("Alt+ArrowRight");
    const moved = (name: string) =>
      `Team\n\n| City | Name | Role |\n| --- | --- | --- |\n| Rome | ${name} | Lead |\n| Oslo | Bob | Test |\n\nEnd`;
    await reads(moved("Ma"));
    await ann.context.setOffline(false);
    await reads(moved("Mari"));
    await ann.page.keyboard.type("on");
    await reads(moved("Marion"));
    for (const { page, cell, errors, context } of [ann, bob]) {
      await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Marion"));
      expect((await cell(1, 1).innerText()).trim()).toBe("Marion");
      expect(await page.locator("textarea.k2b-ste-recovery").count()).toBe(0);
      expect(errors).toEqual([]);
      await context.close();
    }
  }, 60_000);
});
