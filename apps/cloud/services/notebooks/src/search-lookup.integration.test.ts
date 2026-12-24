import { beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UniversalSearchDataSchema, UserSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { notebooksCapabilities } from "./capabilities";
import { migrate } from "./migrate";
import { withAuthority } from "./permissions.test-fixture";

const postgresTest = testFor("database");
beforeAll(async () => {
  if (testInfra.database) await migrate();
}, 30_000);

postgresTest("one lookup describes notebooks and notes, excludes deleted/revoked refs and keeps bounded SQL", async () => {
  const userId = crypto.randomUUID();
  const user = UserSchema.parse({
    id: userId,
    uid: `lookup-${userId}`,
    provider: "local",
    profile: "user",
    roles: ["user"],
    displayName: "Search reader",
    givenname: "Search",
    sn: "Reader",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  });
  const context: CapabilityExecutionContext = withAuthority({
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId },
    user,
    locale: "en",
    requestId: "lookup-test",
    origin: "app",
    signal: new AbortController().signal,
  });
  const notebookId = crypto.randomUUID();
  const notebookShortId = testShortId();
  const accessId = crypto.randomUUID();
  const notes = Array.from({ length: 19 }, () => ({ id: crypto.randomUUID(), shortId: testShortId() }));
  const refs = [
    { type: "notebooks.notebook", id: notebookShortId },
    ...notes.map((note) => ({ type: "notebooks.note", id: note.shortId })),
  ];
  try {
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${user.uid}, 'local', 'user')`;
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${notebookShortId}, 'Project notes')`;
    await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessId}::uuid, ${userId}::uuid, 'read')`;
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${accessId}::uuid)`;
    for (const note of notes)
      await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md) VALUES (${note.id}::uuid, ${note.shortId}, ${notebookId}::uuid, 'Meeting', 'Fictional meeting notes.')`;
    const query = notebooksCapabilities.queries["notebook.search"];
    expect(query.universalSearch.lookup).toBe(true);
    const read = async (count: number) => {
      const result = await query.run(
        {
          query: "ignored",
          tags: ["ignored"],
          scope: { type: "notebooks.notebook", id: testShortId() },
          limit: count,
          refs: refs.slice(0, count),
        },
        context,
      );
      if (!result.ok) throw new Error(result.error.message);
      return UniversalSearchDataSchema.parse(result.data.data);
    };
    const meter = await meterSql();
    try {
      expect(await meter.during(() => read(2))).toHaveLength(4);
      expect(await meter.during(() => read(20))).toHaveLength(4);
      const readRefs = (requested: typeof refs) => query.run({ query: "", tags: [], limit: requested.length, refs: requested }, context);
      expect(await meter.during(() => readRefs(refs.filter((ref) => ref.type === "notebooks.note")))).toHaveLength(2);
      expect(await meter.during(() => readRefs(refs.filter((ref) => ref.type === "notebooks.notebook")))).toHaveLength(2);
      const foreign = [
        { type: "other.note", id: notes[0]!.shortId },
        { type: "notebooks.foreign", id: notes[0]!.shortId },
      ];
      expect(await meter.during(() => readRefs(foreign))).toHaveLength(0);
      expect(await readRefs(foreign)).toMatchObject({ ok: true, data: { data: [] } });
    } finally {
      await meter.close();
    }
    const rows = await read(20);
    expect(rows).toHaveLength(20);
    const found = await notebooksCapabilities.queries["note.search"].run({ query: "", tags: [], limit: 100 }, context);
    if (!found.ok) throw new Error(found.error.message);
    expect(rows.filter((row) => row.ref.type === "notebooks.note")).toEqual(found.data.data);
    expect(rows.find((row) => row.ref.type === "notebooks.note")?.location).toBe("Project notes");
    expect(rows.find((row) => row.ref.type === "notebooks.note")?.tag).toBe("note");
    await sql`DELETE FROM notebooks.notes WHERE id = ${notes[0]!.id}::uuid`;
    expect(await read(20)).toHaveLength(19);
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    expect(await read(20)).toEqual([]);
  } finally {
    await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebookId}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
});
