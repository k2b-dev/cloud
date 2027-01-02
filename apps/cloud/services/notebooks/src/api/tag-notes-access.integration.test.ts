import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { z } from "zod";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { migrate } from "../migrate";
import { listNotesForTag, reindexTags } from "../service/tags";
import notebooksApi from ".";

setDefaultTimeout(30_000);

const ListSchema = z.object({ total: z.number(), items: z.array(z.object({ title: z.string() })) });

// The menu of a tag shows what this address says, so the server decides which notes a person learns about.
databaseSuite()("the notes with a tag", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const shared = { id: crypto.randomUUID(), shortId: testShortId() };
  const closed = { id: crypto.randomUUID(), shortId: testShortId() };
  const open = { id: crypto.randomUUID(), shortId: testShortId() };
  const userIds: string[] = [];
  const accountIds: string[] = [];
  const accessIds: string[] = [];
  let headers: { authorization: string };

  const list = (notebook: { shortId: string }, tag: string, signedIn = true) =>
    notebooksApi.request(`/${notebook.shortId}/tree/list?${new URLSearchParams({ view: "tag", tag })}`, signedIn ? { headers } : {});

  beforeAll(async () => {
    await migrate();
    const [reader] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${`tag-reader-${suffix}`}, 'local', 'user', 'Tag reader') RETURNING id
    `;
    userIds.push(reader!.id);
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${`Tag key ${suffix}`}, 'user_delegated', ${reader!.id}::uuid) RETURNING id
    `;
    accountIds.push(account!.id);
    const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "tags", scopes: ["read"] });
    if (!token.ok) throw new Error(token.error.message);
    headers = { authorization: `Bearer ${token.data.token}` };
    for (const [notebook, name] of [
      [shared, "Shared"],
      [closed, "Closed"],
      [open, "Open"],
    ] as const) {
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, ${name})`;
      const contentMd = "#Größe and #cafe\u0301";
      const [note] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md)
        VALUES (${testShortId()}, ${notebook.id}::uuid, ${`${name} note`}, ${contentMd}) RETURNING id
      `;
      await reindexTags({ noteId: note!.id, notebookId: notebook.id, contentMd });
    }
    const [read] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${reader!.id}::uuid, 'read') RETURNING id`;
    const [everyone] = await sql<{ id: string }[]>`INSERT INTO auth.access (permission) VALUES ('read') RETURNING id`;
    accessIds.push(read!.id, everyone!.id);
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${shared.id}::uuid, ${read!.id}::uuid), (${open.id}::uuid, ${everyone!.id}::uuid)`;
  });

  afterAll(async () => {
    for (const { id } of [shared, closed, open]) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
    for (const id of accessIds) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of accountIds) await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
    for (const id of accountIds) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("a reader gets those of a notebook they may read, whichever way the tag is written", async () => {
    for (const tag of ["größe", "GRÖßE", "#Größe", "caf\u00e9", "cafe\u0301"]) {
      const response = await list(shared, tag);
      expect(response.status, tag).toBe(200);
      const { total, items } = ListSchema.parse(await response.json());
      expect([total, items.map(({ title }) => title)], tag).toEqual([1, ["Shared note"]]);
    }
  });

  test("a notebook the person may not read says nothing, not even whether the tag exists", async () => {
    const answers = await Promise.all(["größe", "missing"].map(async (tag) => (await list(closed, tag)).text()));
    expect(answers[0]).toBe(answers[1]!);
    expect(answers[0]).not.toContain("Closed note");
    expect((await list(closed, "größe")).status).toBe(403);
  });

  test("nobody gets a list without signing in, also not of a notebook that is open to all", async () => {
    for (const notebook of [open, shared, closed]) {
      const response = await list(notebook, "größe", false);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(" note");
    }
  });

  test("the names that tag.notes took before the rule for tags still find their notes", async () => {
    const names = ["Delivery", "house/Garden_2", "a-b/9", "Z", "x_-", "n".repeat(128)];
    for (const name of names) {
      const contentMd = `Before #${name} behind`;
      const [note] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md)
        VALUES (${testShortId()}, ${closed.id}::uuid, ${`About ${name}`}, ${contentMd}) RETURNING id
      `;
      await reindexTags({ noteId: note!.id, notebookId: closed.id, contentMd });
    }
    for (const name of names)
      for (const asked of [name, name.toLowerCase(), name.toUpperCase()]) {
        const { total, items } = await listNotesForTag({ notebookId: closed.id, tag: asked, pagination: { limit: 10, offset: 0 } });
        expect([total, items.map(({ title }) => title)], asked).toEqual([1, [`About ${name}`]]);
      }
  });
});
