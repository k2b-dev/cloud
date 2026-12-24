import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { toPgUuidArray } from "@k2b/cloud/services";
import { createSync } from "@k2b/sync";
import { connectTestNats, suiteFor, testInfra, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { notebooksCapabilities } from "./capabilities";
import { withAuthority } from "./permissions.test-fixture";
import { notebooksService } from "./service";

// A note's current text comes through its shared document topic; the installation's zone is a cached Core setting.
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);
const syncNamespace = testSyncNamespace("note-preview");
let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
let sync: ReturnType<typeof createSync> | undefined;
beforeAll(async () => {
  if (!testInfra.database || !testInfra.nats || !testInfra.valkey) return;
  connection = await connectTestNats();
  sync = createSync({ connection, namespace: syncNamespace, application: "notebooks", defaults: { replicas: 1 } });
  bindProcessSync(sync);
  await sync.ready();
});
afterAll(async () => {
  if (!connection) return;
  await sync?.drain({ timeoutMs: 5_000 });
  unbindProcessSync();
  const { jetstreamManager } = await import("@nats-io/jetstream");
  const manager = await jetstreamManager(connection);
  for await (const stream of manager.streams.list()) {
    if (stream.config.metadata?.["sync.namespace"] === syncNamespace) await manager.streams.delete(stream.config.name);
  }
  await connection.drain();
});

const context = (id: string): CapabilityExecutionContext => {
  const user: User = {
    id,
    uid: id,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Reader",
    sn: "Person",
    displayName: "Reader Person",
    mail: "reader@example.test",
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  return withAuthority({
    user,
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: id },
    requestId: "note-preview-test",
    origin: "http",
    locale: "de",
    signal: new AbortController().signal,
  });
};

suite("Notebooks note preview", () => {
  test("the note reader shows its preview to readers of the notebook only, and nothing for a foreign or deleted note", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const shared = { id: crypto.randomUUID(), shortId: testShortId() };
    const foreign = { id: crypto.randomUUID(), shortId: testShortId() };
    const grants: string[] = [];
    const users = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile)
      VALUES (${`preview-reader-${suffix}`}, 'local', 'user'), (${`preview-stranger-${suffix}`}, 'local', 'user')
      RETURNING id`;
    const [readerId, strangerId] = users.map((row) => row.id) as [string, string];
    try {
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
        (${shared.id}::uuid, ${shared.shortId}, ${`Werkstatt ${suffix}`}), (${foreign.id}::uuid, ${foreign.shortId}, ${`Privat ${suffix}`})`;
      for (const [notebookId, userId] of [
        [shared.id, readerId],
        [foreign.id, strangerId],
      ] as const) {
        const [grant] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'read') RETURNING id`;
        grants.push(grant!.id);
        await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${grant!.id}::uuid)`;
      }
      const create = async (notebookId: string, contentMd: string) => {
        const created = await notebooksService.note.create({ data: { notebookId, contentMd }, exactContent: true, creatorId: null });
        if (!created.ok) throw new Error(created.error);
        return created.data;
      };
      const checklist = await create(shared.id, "# Checkliste\n\n#montage\n\n## Vorher\n- Lot prüfen\n## Danach\n- Abnahme");
      const secret = await create(foreign.id, "# Geheim\n\nNur für mich");
      const reader = notebooksCapabilities.queries["note.read"];
      const read = (id: string, userId: string) => reader.run(reader.input.parse({ id }), context(userId));

      const allowed = await read(checklist.shortId, readerId);
      if (!allowed.ok) throw new Error("Expected the reader to read the note");
      const view = bindView(allowed.data.view, allowed.data.data);
      validateBlocks(view.blocks, "preview", { appId: "notebooks", appPrefixes: ["/app/notebooks"], envelope: allowed.data });
      expect(view.blocks[0]).toMatchObject({
        kind: "Detail",
        title: "Notiz",
        items: [{ label: "Notizbuch", value: `Werkstatt ${suffix}` }, { label: "Geändert" }, { label: "Tags", value: "#montage" }],
      });
      expect(view.blocks[1]).toMatchObject({ kind: "Section", title: "Gliederung" });

      // Someone without a grant on the notebook, and a reader of another notebook, get no preview at all.
      for (const [id, userId] of [
        [checklist.shortId, strangerId],
        [secret.shortId, readerId],
      ] as const) {
        const refused = await read(id, userId);
        expect(refused.ok).toBeFalse();
        expect(JSON.stringify(refused)).not.toContain("Lot prüfen");
        expect(JSON.stringify(refused)).not.toContain("Nur für mich");
      }

      // A deleted note reads like one that never existed.
      await sql`DELETE FROM notebooks.notes WHERE id = ${checklist.id}::uuid`;
      const gone = await read(checklist.shortId, readerId);
      expect(gone.ok).toBeFalse();
      expect(JSON.stringify(gone)).not.toContain("Lot prüfen");
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ANY(${toPgUuidArray([shared.id, foreign.id])}::uuid[])`;
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(grants)}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray([readerId, strangerId])}::uuid[])`;
    }
  });
});
