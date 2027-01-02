import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { Awareness } from "y-protocols/awareness";
import { connectTestNats, createMigratedDatabase, testFor, testSyncNamespace } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";

/**
 * A row of a database is changed while another person has its note open and writes in it. The change goes through the
 * live text of the note, so neither side loses anything.
 *
 * Runs in a child process: the API module binds its middleware at import time.
 */
if (process.env.NOTEBOOKS_LIVE_DATABASE_CHILD !== "1") {
  testFor("database", "nats")(
    "a database changes a note that is open in the editor, and loses nothing",
    async () => {
      const database = await createMigratedDatabase("notebook_database_live");
      try {
        const child = Bun.spawn([process.execPath, "test", import.meta.path], {
          env: { ...process.env, DATABASE_URL: database.url, CLOUD_TEST_DATABASE_URL: database.url, NOTEBOOKS_LIVE_DATABASE_CHILD: "1" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
      } finally {
        await database.drop();
      }
    },
    180_000,
  );
} else {
  test("two people, one note", async () => {
    const Y = await import("yjs");
    const { bindProcessSync, unbindProcessSync } = await import("@k2b/cloud");
    const { createSync } = await import("@k2b/sync");
    const { jetstreamManager } = await import("@nats-io/jetstream");
    const server = await import("@k2b/cloud/server");
    const { oauthTokens } = await import("@k2b/cloud/services");
    spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
    const { migrate } = await import("../migrate");
    const { notebooksService } = await import("../service");
    const { changeProperty, readProperties, settleProperties } = await import("@k2b/editor/markdown/lib/property-block");
    const { createYjsProvider } = await import("../frontend/lib/yjs/provider");
    const { yjsSnapshotWorker } = await import("../service/yjs-snapshot-worker");
    const { drainNotebookConnections } = await import("../ws");
    spyOn(yjsSnapshotWorker, "queueSnapshotSave").mockResolvedValue(undefined);
    spyOn(server, "guardAppAccessSocket").mockImplementation(async (_c, _appId, events) => events);
    const { default: app } = await import("./index");

    const connection = await connectTestNats();
    const namespace = testSyncNamespace("notebooks-live-database");
    const sync = createSync({ connection, namespace, application: "notebooks", defaults: { replicas: 1 } });
    bindProcessSync(sync);
    const user: User = {
      id: crypto.randomUUID(),
      uid: `live-edit-${crypto.randomUUID().slice(0, 8)}`,
      roles: ["admin"],
      provider: "local",
      profile: "user",
      givenname: "Live",
      sn: "Editor",
      displayName: "Live Editor",
      mail: "live-edit@example.test",
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({ kind: "user", payload: {}, user, scopes: ["read", "write"] });
    const notebookId = crypto.randomUUID();
    const notebookShortId = testShortId();
    spyOn(server.auth.session, "resolveToken").mockResolvedValue("fixture-session");
    spyOn(server.auth.session, "authenticate").mockResolvedValue({
      user,
      data: { userId: user.id, sid: "fixture-session", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
    });
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const http = new Hono().route("/api/notebooks", app);
    const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: http.fetch, websocket });
    let provider: ReturnType<typeof createYjsProvider> | undefined;
    const waitFor = async (predicate: () => boolean) => {
      const deadline = performance.now() + 5_000;
      while (!predicate() && performance.now() < deadline) await Bun.sleep(10);
      expect(predicate()).toBe(true);
    };
    try {
      await sync.ready();
      await migrate();
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user')`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${notebookShortId}, 'Live database')`;
      expect(
        await notebooksService.notebook.access.grant({ notebookId, principal: { type: "user", userId: user.id }, permission: "admin" }),
      ).toMatchObject({ ok: true });
      await sql`INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position) VALUES
        (${notebookId}::uuid, 'status', 'Status', 'text', 0), (${notebookId}::uuid, 'price', 'Price', 'euro', 1)`;
      const parent = await notebooksService.note.create({ data: { notebookId, contentMd: "# Orders\n" }, creatorId: user.id });
      if (!parent.ok) throw new Error(parent.error);
      const created = await notebooksService.note.create({
        data: { notebookId, parentId: parent.data.id, contentMd: "# Boat\n\nfirst\n" },
        creatorId: user.id,
      });
      if (!created.ok) throw new Error(created.error);
      const database = `/${notebookShortId}/notes/${parent.data.shortId}/database`;
      const headers = { authorization: "Bearer live-edit", "content-type": "application/json" };
      /** One cell of the table, as the page sends it. */
      const cell = async (change: Record<string, string>) => {
        const response = await app.request(`${database}/rows/${created.data.shortId}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify(change),
        });
        return response.status;
      };
      const values = (from: string) => Object.fromEntries(readProperties(from).map(({ key, value }) => [key, value]));

      // The other person has the note open, with the real WebSocket server, retained log and browser provider.
      const ready = Promise.withResolvers<void>();
      const errors: string[] = [];
      provider = createYjsProvider({
        doc,
        awareness,
        noteId: created.data.shortId,
        appUrl: listener.url.origin,
        onReady: () => ready.resolve(),
        onFatal: (error) => errors.push(error.code),
      });
      provider.connect();
      await Promise.race([ready.promise, Bun.sleep(5_000)]);
      const text = doc.getText("codemirror");
      /** As the rows under the title write (`NoteEditor`). */
      const own = new Map<string, string>();
      const change = (changes: readonly { from: number; to: number; insert: string }[]) =>
        doc.transact(() => {
          for (const { from, to, insert } of changes.toSorted((a, b) => b.from - a.from)) {
            text.delete(from, to - from);
            text.insert(from, insert);
          }
        });
      const put = (key: string, written: string) => {
        own.set(key, written);
        change(changeProperty(text.toString(), key, written));
      };
      const settle = () => change(settleProperties(text.toString(), own));
      const sent = () => waitFor(() => !provider!.hasUnsentChanges());
      const stored = async () => (await notebooksService.note.getCurrentWithContent({ id: created.data.id }))?.contentMd ?? "";

      // Two properties at the same moment, one in the table and one in the note, while somebody types in the text.
      for (let round = 0; round < 5; round++) {
        const typed = `line ${round} `;
        const inTable = cell({ property: "status", written: `open ${round}` });
        put("price", String(round + 1.5));
        for (const letter of typed) text.insert(text.length, letter);
        expect(await inTable).toBe(200);
        await waitFor(() => values(text.toString()).status === `open ${round}`);
        settle();
        await sent();
        expect(values(text.toString())).toEqual({ status: `open ${round}`, price: round + 1.5 });
        expect(text.toString()).toContain(typed);
        expect(text.toString().match(/@_properties/g)).toHaveLength(1);
      }
      expect(text.toString()).toContain("# Boat\n\nfirst\nline 0 line 1 line 2 line 3 line 4 ");
      expect(await stored()).toBe(text.toString());

      // The same property: one of the two values stands, as a whole, and both sides show the same.
      const both = cell({ property: "status", written: "from the table" });
      put("status", "from the note");
      expect(await both).toBe(200);
      await sent();
      await waitFor(() => text.toString().includes("status: "));
      settle();
      await sent();
      await waitFor(() => ["from the table", "from the note"].includes(String(values(text.toString()).status)));
      expect(text.toString().match(/^status:/gm)).toHaveLength(1);
      expect(await stored()).toBe(text.toString());

      // Undo in the table takes back its own value only.
      put("status", "sent");
      await sent();
      expect(await cell({ property: "status", written: "open", ifWritten: "from the table" })).toBe(409);
      expect(values(await stored()).status).toBe("sent");
      expect(await cell({ property: "status", written: "open", ifWritten: "sent" })).toBe(200);
      await waitFor(() => values(text.toString()).status === "open");

      // A new title goes into the text while somebody writes below it.
      const titled = cell({ title: "Blue boat", ifTitle: "Boat" });
      text.insert(text.length, "\nlast words");
      expect(await titled).toBe(200);
      await waitFor(() => text.toString().includes("# Blue boat\n"));
      await sent();
      expect(text.toString()).toEndWith("last words");
      expect(await cell({ title: "Red boat", ifTitle: "Boat" })).toBe(409);
      expect(text.toString()).toBe(await stored());
      expect(errors).toEqual([]);
    } finally {
      provider?.dispose();
      await drainNotebookConnections();
      await listener.stop(true);
      awareness.destroy();
      doc.destroy();
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebookId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
      await sync.drain();
      unbindProcessSync();
      const manager = await jetstreamManager(connection);
      for await (const stream of manager.streams.list()) {
        if (stream.config.metadata?.["sync.namespace"] === namespace) await manager.streams.delete(stream.config.name);
      }
      await connection.drain();
    }
  }, 60_000);
}
