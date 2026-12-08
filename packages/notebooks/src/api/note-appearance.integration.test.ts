import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../scripts/fixtures/test-short-id";
import "../../../../scripts/fixtures/authorization-preload";
import { notebooksService } from "../service";
import * as workspaceEvents from "../service/workspace-events";
import notebooksApi from ".";

const suite = databaseSuite();
setDefaultTimeout(30_000);

const grant = async (notebookId: string, serviceAccountId: string, permission: "read" | "write") => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (service_account_id, permission) VALUES (${serviceAccountId}::uuid, ${permission}) RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${access!.id}::uuid)`;
};

/** Calls the real Notebooks API with a credential of an agent that holds `permission` on the notebook. */
const agentWith = async (notebookId: string, permission: "read" | "write", suffix: string, accounts: string[]) => {
  const [agent] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind) VALUES (${`Look ${permission} ${suffix}`}, 'agent') RETURNING id`;
  accounts.push(agent!.id);
  await grant(notebookId, agent!.id, permission);
  const created = await serviceAccountCredentials.createApiToken({
    serviceAccountId: agent!.id,
    name: `look ${permission}`,
    scopes: ["openid", "read", "write"],
  });
  if (!created.ok) throw new Error(created.error.message);
  const authorization = `Bearer ${created.data.token}`;
  return (path: string, init?: { method?: string; body?: unknown }) =>
    notebooksApi.request(path, {
      method: init?.method ?? "GET",
      headers: { authorization, ...(init?.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
};

const attach = async (notebookId: string, kind: "image" | "file") => {
  const shortId = testShortId();
  await sql`INSERT INTO notebooks.attachments (notebook_id, short_id, filename, mime_type, size_bytes, kind, content)
    VALUES (${notebookId}::uuid, ${shortId}, ${kind === "image" ? "lager.png" : "liste.pdf"},
      ${kind === "image" ? "image/png" : "application/pdf"}, 3, ${kind}, ${Buffer.from("abc")})`;
  return shortId;
};

suite("a note's symbol and cover", () => {
  test("the migration adds the look columns, and a cover needs its kind and value together", async () => {
    const columns = await sql<{ column_name: string; is_nullable: string }[]>`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'notebooks' AND table_name = 'notes' AND column_name IN ('icon', 'cover_kind', 'cover_value')
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "cover_kind", is_nullable: "YES" },
      { column_name: "cover_value", is_nullable: "YES" },
      { column_name: "icon", is_nullable: "YES" },
    ]);
    const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Lager')`;
    try {
      const insert = (kind: string | null, value: string | null) => sql`
        INSERT INTO notebooks.notes (notebook_id, short_id, title, cover_kind, cover_value)
        VALUES (${notebook.id}::uuid, ${testShortId()}, 'Wareneingang', ${kind}, ${value})`;
      await insert(null, null);
      await insert("gradient", "app");
      await expect(insert("color", null)).rejects.toThrow(/notes_cover_pair_chk/);
      await expect(insert(null, "gray")).rejects.toThrow(/notes_cover_pair_chk/);
      await expect(insert("pattern", "dots")).rejects.toThrow(/notes_cover_pair_chk/);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
    }
  });

  test("writers set and clear it through one route; readers, locked notes and unknown values are refused", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
    const other = { id: crypto.randomUUID(), shortId: testShortId() };
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name)
      VALUES (${notebook.id}::uuid, ${notebook.shortId}, ${`Lager ${suffix}`}), (${other.id}::uuid, ${other.shortId}, ${`Andere ${suffix}`})`;
    const accounts: string[] = [];
    try {
      const writer = await agentWith(notebook.id, "write", suffix, accounts);
      const reader = await agentWith(notebook.id, "read", suffix, accounts);
      const created = await notebooksService.note.create({
        data: { notebookId: notebook.id, contentMd: "# Wareneingang\n\nDer Wareneingang ist die erste Station.\n" },
        creatorId: null,
      });
      if (!created.ok) throw new Error(created.error);
      const note = created.data;
      const path = `/${notebook.shortId}/notes/${note.shortId}`;
      const look = (body: unknown, as = writer) => as(`${path}/appearance`, { method: "PATCH", body });

      // A sign and a cover colour: the answer is the note with its new look, and the note reads it back.
      const set = await look({ icon: "ti:truck-loading", cover: { kind: "gradient", value: "app" } });
      expect(set.status).toBe(200);
      expect(await set.json()).toMatchObject({ id: note.shortId, icon: "ti:truck-loading", cover: { kind: "gradient", value: "app" } });
      expect(await (await writer(path)).json()).toMatchObject({ icon: "ti:truck-loading", cover: { kind: "gradient", value: "app" } });

      // An omitted field stays; an emoji replaces the sign.
      expect(await (await look({ icon: "emoji:📦" })).json()).toMatchObject({
        icon: "emoji:📦",
        cover: { kind: "gradient", value: "app" },
      });

      // Unknown signs, two emoji, plain text, unknown colours and an empty change are refused without a change.
      for (const body of [
        { icon: "ti:no-such-sign-anywhere" },
        { icon: "emoji:📦📦" },
        { icon: "Lager" },
        { cover: { kind: "color", value: "teal" } },
        { cover: { kind: "image", value: "../etc" } },
        {},
      ])
        expect((await look(body)).status).toBe(400);
      // A cover image must be an image attachment of this notebook.
      expect((await look({ cover: { kind: "image", value: await attach(notebook.id, "file") } })).status).toBe(400);
      expect((await look({ cover: { kind: "image", value: await attach(other.id, "image") } })).status).toBe(400);
      expect(await (await writer(path)).json()).toMatchObject({ icon: "emoji:📦", cover: { kind: "gradient", value: "app" } });

      // Readers may look, never change.
      expect((await look({ icon: null }, reader)).status).toBe(403);

      // An image of the notebook is a cover; once the attachment is gone, the note reads without one.
      const image = await attach(notebook.id, "image");
      expect(await (await look({ cover: { kind: "image", value: image } })).json()).toMatchObject({
        cover: { kind: "image", value: image },
      });
      // The sidebar's rows carry the symbol in the statement that reads them.
      const sidebar = (await (await writer(`/${notebook.shortId}/tree/levels?levels=:0:20`)).json()) as {
        levels: { items: { id: string; icon: string | null }[] }[];
      };
      expect(sidebar.levels[0]?.items).toEqual([expect.objectContaining({ id: note.shortId, icon: "emoji:📦" })]);
      await sql`DELETE FROM notebooks.attachments WHERE notebook_id = ${notebook.id}::uuid AND short_id = ${image}`;
      expect(await (await writer(path)).json()).toMatchObject({ icon: "emoji:📦", cover: null });

      // The change reaches open pages as the note's own event, which names it.
      const published = spyOn(workspaceEvents, "noteUpdated");
      try {
        expect((await look({ icon: "ti:truck" })).status).toBe(200);
        expect(published).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, appearance: true }), expect.anything());
      } finally {
        published.mockRestore();
      }

      // null clears; a locked note keeps its look.
      expect(await (await look({ icon: null, cover: null })).json()).toMatchObject({ icon: null, cover: null });
      expect((await notebooksService.note.lock({ id: note.id, permission: "write" })).ok).toBe(true);
      expect((await look({ icon: "emoji:📦" })).status).toBe(403);
      expect(await (await writer(path)).json()).toMatchObject({ icon: null, cover: null });
    } finally {
      await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id IN (${notebook.id}::uuid, ${other.id}::uuid)`;
      await sql`DELETE FROM notebooks.notebooks WHERE id IN (${notebook.id}::uuid, ${other.id}::uuid)`;
      for (const id of accounts) {
        await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      }
    }
  });
});
