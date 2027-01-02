import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../../../../scripts/fixtures/test-short-id";

/**
 * The address of a note's newest words, in a browser and with the service, the database and the log that Cloud has: the
 * words get their time when they are typed and another one when Cloud saves them as a version.
 */
// The process has one sync connection, so this page runs in a process of its own.
if (process.env.NOTEBOOKS_HISTORY_ADDRESS_CHILD !== "1") {
  testFor("database", "nats")(
    "the address of a note's newest words, before and after they are a version",
    async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: { ...process.env, NOTEBOOKS_HISTORY_ADDRESS_CHILD: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
    },
    180_000,
  );
} else {
  test("reload, Back, a link and a second window lead to the same words", async () => {
    const Y = await import("yjs");
    const { bindProcessSync, unbindProcessSync } = await import("@k2b/cloud");
    const { createSync } = await import("@k2b/sync");
    const { jetstreamManager } = await import("@nats-io/jetstream");
    const server = await import("@k2b/cloud/server");
    const { oauthTokens } = await import("@k2b/cloud/services");
    spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
    // first, because it teaches Bun to read the page's components
    const { startNotePage } = await import("../head/note-page.browser-fixture");
    const { migrate } = await import("../../../../migrate");
    const notes = await import("../../../../service/notes");
    const { createYjsTopic, NODE_ID, toBase64 } = await import("../../../../service/yjs-sync");
    const { default: app } = await import("../../../../api");
    const connection = await connectTestNats();
    const namespace = testSyncNamespace("notebooks-history-address");
    const sync = createSync({ connection, namespace, application: "notebooks", defaults: { replicas: 1 } });
    bindProcessSync(sync);
    const people = ["Ada Renz", "Jonas Falk"].map((name) => ({ id: crypto.randomUUID(), name }));
    const [ada, jonas] = [people[0]!, people[1]!];
    spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async () => ({
      kind: "user",
      payload: {},
      user: {
        id: ada.id,
        uid: `address-${ada.id.slice(0, 8)}`,
        roles: [],
        provider: "local",
        profile: "user",
        givenname: "Ada",
        sn: "Renz",
        displayName: ada.name,
        mail: "ada@example.test",
        avatarHash: null,
        ipa: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
      },
      scopes: ["read", "write"],
    }));
    const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
    let accessId: string | undefined;
    const site = await startNotePage();
    const browser = await launchBrowser();

    /** Jonas types at the end of the note, as his browser sends it. Returns the time before and after. */
    const type = async (noteId: string, words: string) => {
      const before = Date.now();
      const current = await notes.noteDocuments.read(noteId);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, current!.state!);
      const vector = Y.encodeStateVector(doc);
      const text = doc.getText("codemirror");
      text.insert(text.length, words);
      await createYjsTopic().publish({
        tenantId: noteId,
        data: {
          kind: "sync",
          payload: toBase64(Y.encodeStateAsUpdate(doc, vector)),
          originNodeId: NODE_ID,
          originPeerId: "browser",
          actor: { kind: "user", id: jonas.id },
        },
      });
      const typed = text.toString();
      doc.destroy();
      return { before, after: Date.now(), text: typed };
    };
    /** Saves what is typed, as the worker for snapshots does, and returns the newest version. */
    const save = async (noteId: string) => {
      const current = (await notes.noteDocuments.read(noteId))!;
      const saved = await notes.save({
        noteId,
        yjsState: current.state!,
        contentMd: current.text!,
        createdBy: null,
        createVersion: true,
        streamCursor: current.cursor,
        restoreRevision: current.restoreRevision,
        contributors: [{ kind: "user", id: jonas.id, lastContributedAt: new Date() }],
      });
      if (!saved.ok) throw new Error(saved.error);
      const [newest] = await notes.listVersionTexts({ noteId, limit: 1 });
      expect(newest!.contentMd).toBe(current.text!);
      return newest!;
    };
    const errors: string[][] = [];
    const window = async () => {
      const tab = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" })).newPage();
      tab.setDefaultTimeout(20_000);
      errors.push(pageErrors(tab));
      await tab.route("**/overview/activity**", (route) => route.fulfill({ json: { data: [], nextCursor: null } }));
      return tab;
    };
    const first = (tab: Page) => tab.locator(".nb-history-list button[data-key]").first();
    /** The newest row is selected, its words stand in the page, and nothing says that a version is gone. */
    const shows = async (tab: Page, words: string, versionId: string | null) => {
      await tab.locator(".nb-history article").getByText(words, { exact: true }).waitFor();
      if (versionId) await tab.locator(`.nb-history-list [data-key="${versionId}"][aria-current]`).waitFor();
      else expect(await first(tab).getAttribute("data-key")).toStartWith("now-");
      expect(await first(tab).getAttribute("aria-current")).toBe("true");
      expect(await tab.locator(".nb-history").getByRole("status").innerText()).toBe("");
    };
    const addressSays = (tab: Page, at: string) => tab.waitForURL((url) => url.searchParams.get("history") === at);
    /** What the page still wanted to write into its address is written when a person leaves it. */
    const leave = async (tab: Page) => {
      await tab.goto("about:blank");
      await tab.goBack();
    };

    try {
      await sync.ready();
      await migrate();
      for (const { id, name } of people)
        await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
          VALUES (${id}::uuid, ${`address-${id.slice(0, 8)}`}, 'local', 'user', ${name})`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Harbour')`;
      const [access] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access (user_id, permission) VALUES (${ada.id}::uuid, 'write') RETURNING id`;
      accessId = access!.id;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${accessId}::uuid)`;

      // Cloud saves a version five minutes after the one before it at the earliest.
      for (const [last, age] of [
        ["ten minutes", 10 * 60_000],
        ["two days", 48 * 3_600_000],
      ] as const) {
        const created = await notes.create({
          data: { notebookId: notebook.id, contentMd: `# Harbour\n\nThe version from ${last} ago.\n` },
          creatorId: ada.id,
        });
        if (!created.ok) throw new Error(created.error);
        const note = created.data;
        const lastSaved = new Date(Date.now() - age).toISOString();
        await sql`UPDATE notebooks.note_versions SET created_at = ${lastSaved}::timestamptz WHERE note_id = ${note.id}::uuid`;
        await sql`UPDATE notebooks.notes SET created_at = ${lastSaved}::timestamptz, updated_at = ${lastSaved}::timestamptz,
          yjs_snapshot_at = ${lastSaved}::timestamptz WHERE id = ${note.id}::uuid`;
        const typed = await type(note.id, "\nTyped just now.\n");

        const address = site.serve({ text: typed.text });
        site.answers.service = (path) =>
          Promise.resolve(
            app.request(`/${notebook.shortId}/notes/${note.shortId}/${path}`, { headers: { authorization: "Bearer history-address" } }),
          );
        const tab = await window();
        await tab.goto(address);
        await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
        await tab.getByRole("button", { name: "More actions" }).click();
        await tab.getByRole("menuitem", { name: "Version history" }).click();

        // ── Before they are saved, the words have the time they were typed at, and their address has none. ──
        await shows(tab, "Typed just now.", null);
        const at = Date.parse((await first(tab).locator("time").getAttribute("datetime"))!);
        expect(at).toBeGreaterThanOrEqual(typed.before - 1000);
        expect(at).toBeLessThanOrEqual(typed.after + 1000);
        expect(await first(tab).innerText()).toContain(jonas.name);
        await addressSays(tab, "now");
        const copied = tab.url();
        await tab.reload();
        await shows(tab, "Typed just now.", null);
        await leave(tab);
        await shows(tab, "Typed just now.", null);
        expect(tab.url()).toBe(copied);
        const second = await window();
        await second.goto(copied);
        await shows(second, "Typed just now.", null);

        // ── Once they are a version and the page learns of it, the address names its time, without a new entry. ──
        const entries = await tab.evaluate(() => history.length);
        const version = await save(note.id);
        for (const page of [tab, second]) {
          await page.evaluate(() => {
            const event = { type: "note.updated", notebookId: "book01", note: { id: "note01" } };
            dispatchEvent(new CustomEvent("notebooks.workspace.event", { detail: { cursor: null, event, cover: () => {} } }));
          });
          await shows(page, "Typed just now.", version.id);
          await addressSays(page, version.createdAt);
        }
        expect(await tab.evaluate(() => history.length)).toBe(entries);
        await tab.reload();
        await shows(tab, "Typed just now.", version.id);
        await leave(tab);
        await shows(tab, "Typed just now.", version.id);
        // a link from before opens the newest state, and its address gets the time
        await second.goto(copied);
        await shows(second, "Typed just now.", version.id);
        await addressSays(second, version.createdAt);

        // ── Somebody types on: the time still leads to the version, and only the link without one to the newest words. ──
        const more = await type(note.id, "\nTyped even later.\n");
        expect(more.text).toContain("Typed just now.");
        await tab.reload();
        await tab.locator(`.nb-history-list [data-key="${version.id}"][aria-current]`).waitFor();
        expect(await tab.locator(".nb-history article").innerText()).not.toContain("Typed even later.");
        expect(await tab.locator(".nb-history").getByRole("status").innerText()).toBe("");
        await second.goto(copied);
        await shows(second, "Typed even later.", null);
        for (const page of [tab, second]) await page.context().close();
      }
      expect(errors.flat()).toEqual([]);
    } finally {
      await browser.close();
      site.stop();
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
      if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      for (const { id } of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
      await sync.drain();
      unbindProcessSync();
      const manager = await jetstreamManager(connection);
      for await (const stream of manager.streams.list())
        if (stream.config.metadata?.["sync.namespace"] === namespace) await manager.streams.delete(stream.config.name);
      await connection.drain();
    }
  }, 120_000);
}
