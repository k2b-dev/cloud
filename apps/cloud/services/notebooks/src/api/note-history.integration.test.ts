import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import type { DrawnVersion, HistoryView } from "../service/note-history";

// The process has one sync connection, so these requests run in a process of their own.
if (process.env.NOTEBOOKS_NOTE_HISTORY_CHILD !== "1") {
  testFor("database", "nats")(
    "the history of a note through HTTP",
    async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: { ...process.env, NOTEBOOKS_NOTE_HISTORY_CHILD: "1" },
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
    60_000,
  );
} else {
  test("rows, times, drawn versions and rights", async () => {
    const Y = await import("yjs");
    const { bindProcessSync, unbindProcessSync } = await import("@k2b/cloud");
    const { createSync } = await import("@k2b/sync");
    const { jetstreamManager } = await import("@nats-io/jetstream");
    const server = await import("@k2b/cloud/server");
    const { oauthTokens } = await import("@k2b/cloud/services");
    spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
    const { migrate } = await import("../migrate");
    const { notebooksService } = await import("../service");
    const { createYjsTopic, NODE_ID, toBase64 } = await import("../service/yjs-sync");
    const { default: app } = await import("./index");
    const connection = await connectTestNats();
    const namespace = testSyncNamespace("notebooks-note-history");
    const sync = createSync({ connection, namespace, application: "notebooks", defaults: { replicas: 1 } });
    bindProcessSync(sync);
    const makeUser = (name: string): User => ({
      id: crypto.randomUUID(),
      uid: `history-${name}-${crypto.randomUUID().slice(0, 8)}`,
      roles: [],
      provider: "local",
      profile: "user",
      givenname: name,
      sn: "History",
      displayName: name,
      mail: `${name}@example.test`,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    });
    const [writer, reader, stranger] = [makeUser("writer"), makeUser("reader"), makeUser("stranger")];
    let currentUser = writer;
    spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async () => ({
      kind: "user",
      payload: {},
      user: currentUser,
      scopes: ["read", "write"],
    }));
    const notebooks = [0, 1].map(() => ({ id: crypto.randomUUID(), shortId: testShortId() }));
    const [notebook, hidden] = [notebooks[0]!, notebooks[1]!];
    const accessIds: string[] = [];
    const request = (path: string, method = "GET") =>
      app.request(`/${notebook.shortId}/notes/${path}`, { method, headers: { authorization: "Bearer note-history" } });
    const read = async <T>(path: string): Promise<T> => {
      const response = await request(path);
      if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    const createNote = async (notebookId: string, contentMd: string) => {
      const result = await notebooksService.note.create({ data: { notebookId, contentMd }, creatorId: writer.id });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    };
    const encode = (content: string) => {
      const doc = new Y.Doc();
      doc.getText("codemirror").insert(0, content);
      return Buffer.from(Y.encodeStateAsUpdate(doc));
    };
    const START = Date.parse("2026-10-01T08:00:00.000Z");
    const timeOf = (index: number) => new Date(START + index * 3_600_000).toISOString();
    const textOf = (index: number) => `# Plan\n\nStart.\n\n## Costs\n\nRound ${index}`;
    try {
      await sync.ready();
      await migrate();
      for (const user of [writer, reader, stranger])
        await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user')`;
      for (const { id, shortId } of notebooks)
        await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id}::uuid, ${shortId}, 'History')`;
      for (const [user, permission, { id }] of [
        [writer, "write", notebook],
        [reader, "read", notebook],
        [writer, "write", hidden],
      ] as const) {
        const [access] = await sql<
          { id: string }[]
        >`INSERT INTO auth.access (user_id, permission) VALUES (${user.id}::uuid, ${permission}) RETURNING id`;
        accessIds.push(access!.id);
        await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${id}::uuid, ${access!.id}::uuid)`;
      }
      const secret = await createNote(hidden.id, "# Secret salaries\n\nText.");
      const other = await createNote(notebook.id, "# Other\n\nText.");
      const note = await createNote(notebook.id, "# Plan\n");
      await sql`DELETE FROM notebooks.note_versions WHERE note_id IN (${note.id}::uuid, ${other.id}::uuid)`;
      await sql`UPDATE notebooks.notes SET created_at = ${timeOf(0)}::timestamptz WHERE id = ${note.id}::uuid`;
      const ids: string[] = [];
      for (let index = 0; index < 45; index++) {
        const text = index === 1 ? `${textOf(1)}\n\n[there](note://${secret.shortId})` : textOf(index);
        // An old version may have its text only in its document.
        const [row] = await sql<{ id: string }[]>`INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_at)
          VALUES (${note.id}::uuid, ${encode(text)}, ${index === 2 ? null : text}, ${timeOf(index)}::timestamptz) RETURNING id`;
        ids.push(row!.id);
      }
      const [foreign] = await sql<{ id: string }[]>`INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_at)
        VALUES (${other.id}::uuid, ${encode("# Other")}, '# Other', ${timeOf(0)}::timestamptz) RETURNING id`;
      const history = `${note.shortId}/history`;

      // ── Words that are typed but not saved yet are the newest state. ──
      const anchored = await notebooksService.note.getAnchoredYjsState({ noteId: note.id });
      const doc = new Y.Doc();
      Y.applyUpdate(doc, anchored!.yjsState!);
      const vector = Y.encodeStateVector(doc);
      doc.getText("codemirror").insert(0, "# Plan\n\nJust typed\n\n");
      await createYjsTopic().publish({
        tenantId: note.id,
        data: {
          kind: "sync",
          payload: toBase64(Y.encodeStateAsUpdate(doc, vector)),
          originNodeId: NODE_ID,
          originPeerId: "browser",
          actor: { kind: "user", id: writer.id },
        },
      });
      const first = await read<HistoryView>(`${history}?at=now&mode=write`);
      expect(first).toMatchObject({ write: true, locked: false, shown: { key: first.rows[0]!.key, gone: false } });
      expect(first.rows[0]).toMatchObject({ versionId: null, current: true });
      expect(first.drawn?.html).toContain("Just typed");
      expect(first.rows.slice(1).map(({ key }) => key)).toEqual(ids.slice(25).reverse());
      expect(first.rows[1]!.changes).toEqual({ title: false, start: false, headings: ["Costs"], total: 1 });

      // ── A long history comes in pages without a gap, down to the version that created the note. ──
      const rows = first.rows.slice(1);
      for (let next = first.next; next; ) {
        const page = await read<HistoryView>(`${history}?after=${encodeURIComponent(next)}`);
        rows.push(...page.rows);
        next = page.next;
      }
      expect(rows.map(({ key }) => key)).toEqual([...ids].reverse());
      expect(rows.at(-1)).toMatchObject({ first: true, changes: null });
      expect(rows.at(-4)!.changes?.headings).toEqual(["Costs"]);
      expect((await request(`${history}?after=nowhere`)).status).toBe(400);

      // ── A time leads to its version, however old; one that is gone to the nearest. ──
      const old = await read<HistoryView>(`${history}?at=${timeOf(3)}&mode=book`);
      expect(old.shown).toEqual({ key: ids[3]!, gone: false });
      expect(old.drawn).toMatchObject({ key: ids[3]!, html: expect.stringContaining("Round 3") });
      await sql`DELETE FROM notebooks.note_versions WHERE id = ${ids[3]!}::uuid`;
      expect((await read<HistoryView>(`${history}?at=${new Date(Date.parse(timeOf(3)) + 60_000).toISOString()}`)).shown).toEqual({
        key: ids[4]!,
        gone: true,
      });
      expect((await read<HistoryView>(`${history}?at=V9`)).shown).toMatchObject({ gone: true });
      expect(await notebooksService.note.versions.time({ noteId: note.id, versionId: ids[5]! })).toBe(timeOf(5));
      expect(await notebooksService.note.versions.time({ noteId: note.id, versionId: foreign!.id })).toBeNull();

      // ── Several versions in one request; none of another note, and none that is gone. ──
      const drawn = await read<DrawnVersion[]>(`${history}/drawn?keys=${[ids[1], ids[2], ids[3], foreign!.id].join(",")}&mode=write`);
      expect(drawn.map(({ key }) => key).sort()).toEqual([ids[1]!, ids[2]!].sort());
      expect(drawn.find(({ key }) => key === ids[2])!.html).toContain("Round 2");
      expect(drawn.find(({ key }) => key === ids[1])!.html).toContain("Secret salaries");

      // ── A reader sees the same versions, without what they may not open, and changes nothing. ──
      currentUser = reader;
      const readers = await read<HistoryView>(`${history}?at=now&mode=book`);
      expect(readers.write).toBe(false);
      expect(readers.rows.map(({ key }) => key)).toEqual((await read<HistoryView>(history)).rows.map(({ key }) => key));
      const [guarded] = await read<DrawnVersion[]>(`${history}/drawn?keys=${ids[1]}&mode=book`);
      expect(guarded!.html).toContain("Round 1");
      expect(guarded!.html).not.toContain("Secret salaries");
      for (const action of ["restore", "copy"])
        expect((await request(`${note.shortId}/versions/${ids[1]}/${action}`, "POST")).status).toBe(403);
      currentUser = stranger;
      for (const path of [history, `${history}/drawn?keys=${ids[1]}&mode=book`]) expect((await request(path)).status).toBe(403);

      // ── A locked note says so; a note that left the notebook has no history here. ──
      currentUser = writer;
      await sql`UPDATE notebooks.notes SET locked_at = now() WHERE id = ${note.id}::uuid`;
      expect((await read<HistoryView>(history)).locked).toBe(true);
      await sql`UPDATE notebooks.notes SET notebook_id = ${hidden.id}::uuid WHERE id = ${note.id}::uuid`;
      expect((await request(history)).status).toBe(404);
    } finally {
      for (const { id } of notebooks) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
      for (const id of accessIds) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      for (const user of [writer, reader, stranger]) await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
      await sync.drain();
      unbindProcessSync();
      const manager = await jetstreamManager(connection);
      for await (const stream of manager.streams.list())
        if (stream.config.metadata?.["sync.namespace"] === namespace) await manager.streams.delete(stream.config.name);
      await connection.drain();
    }
  }, 60_000);
}
