import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import type { SpaceItem } from "../contracts";
import { newShortId } from "../lib/short-id";
import spacesApi from ".";

const suite = databaseSuite();

suite("Spaces task mutation routes", () => {
  test("serializes assignment deltas, refuses stale titles and replays creates by actor", async () => {
    const [space] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Task mutation routes') RETURNING id, short_id
    `;
    const accounts: string[] = [];
    const accessIds: string[] = [];
    try {
      const [column] = await sql<{ id: string; short_id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id, short_id
      `;
      const [tag] = await sql<{ id: string; short_id: string }[]>`
        INSERT INTO spaces.tags (short_id, space_id, name, color) VALUES (${newShortId()}, ${space!.id}::uuid, 'Original tag', '#2563eb') RETURNING id, short_id
      `;
      const tokens: string[] = [];
      for (let index = 0; index < 3; index++) {
        const [account] = await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind) VALUES (${`Task mutation ${newShortId()}`}, 'agent') RETURNING id
        `;
        accounts.push(account!.id);
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id
        `;
        accessIds.push(access!.id);
        await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
        const credential = await serviceAccountCredentials.createApiToken({
          serviceAccountId: account!.id,
          name: "task-mutations",
          scopes: ["read", "write"],
        });
        if (!credential.ok) throw new Error(credential.error.message);
        tokens.push(credential.data.token);
      }
      const request = (actor: number, method: string, path: string, body: unknown) =>
        spacesApi.request(`/${space!.short_id}/items${path}`, {
          method,
          headers: { authorization: `Bearer ${tokens[actor]!}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const input = {
        columnId: column!.short_id,
        title: "Original",
        requestKey: "uncertain-create",
        tagIds: [tag!.short_id],
        checklist: ["Review"],
      };
      const [first, repeated] = await Promise.all([request(0, "POST", "", input), request(0, "POST", "", input)]);
      expect(first.status).toBe(200);
      expect(repeated.status).toBe(200);
      const task = await first.json();
      expect(await repeated.json()).toEqual(task);
      const other = await request(1, "POST", "", input);
      expect(other.status).toBe(200);
      expect((await other.json()).id).not.toBe(task.id);
      const changedKey = await request(0, "POST", "", { ...input, title: "Different input" });
      expect(changedKey.status).toBe(409);
      expect(await changedKey.json()).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });

      const adds = await Promise.all([
        request(0, "PATCH", `/${task.id}`, { addAssigneeIds: [accounts[0]] }),
        request(1, "PATCH", `/${task.id}`, { addAssigneeIds: [accounts[1]] }),
      ]);
      expect(adds.map((response) => response.status)).toEqual([200, 200]);
      const addRemove = await Promise.all([
        request(0, "PATCH", `/${task.id}`, { removeAssigneeIds: [accounts[0]] }),
        request(1, "PATCH", `/${task.id}`, { addAssigneeIds: [accounts[2]] }),
      ]);
      expect(addRemove.map((response) => response.status)).toEqual([200, 200]);
      const read = await spacesApi.request(`/${space!.short_id}/items/${task.id}`, { headers: { authorization: `Bearer ${tokens[0]!}` } });
      expect((await read.json()).assignees.map((assignee: { id: string }) => assignee.id).sort()).toEqual(
        [accounts[1], accounts[2]].sort(),
      );

      expect((await request(0, "PATCH", `/${task.id}`, { title: "Changed", expectedTitle: "Original" })).status).toBe(200);
      const stale = await request(1, "PATCH", `/${task.id}`, { title: "Stale", expectedTitle: "Original", priority: "urgent" });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "TITLE_CONFLICT" });

      const edits = await Promise.all(
        ["First", "Second"].map((description, actor) => request(actor, "PATCH", `/${task.id}`, { description, expectedDescription: null })),
      );
      expect(edits.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(await edits.find((response) => response.status === 409)!.json()).toMatchObject({ code: "DESCRIPTION_CONFLICT" });
      const { description } = await edits.find((response) => response.ok)!.json();
      expect((await request(0, "PATCH", `/${task.id}`, { description: null, expectedDescription: description })).status).toBe(200);
      expect(await (await request(0, "POST", "", input)).json()).toEqual(task);

      await sql`DELETE FROM spaces.tags WHERE id = ${tag!.id}::uuid`;
      const [replacement] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Replacement', 2048) RETURNING id
      `;
      await sql`UPDATE spaces.items SET column_id = ${replacement!.id}::uuid WHERE space_id = ${space!.id}::uuid`;
      await sql`DELETE FROM spaces.columns WHERE id = ${column!.id}::uuid`;
      const afterRelationsRemoved = await request(0, "POST", "", input);
      expect(afterRelationsRemoved.status).toBe(200);
      expect(await afterRelationsRemoved.json()).toEqual(task);

      // Replaying a receipt still requires current access to the Space.
      await sql`DELETE FROM spaces.space_access WHERE space_id = ${space!.id}::uuid AND access_id = ${accessIds[0]}::uuid`;
      expect((await request(0, "POST", "", input)).status).toBe(403);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
      for (const id of accounts) {
        await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      }
    }
  });

  test("answers with a claimed task name who holds it in the language of the request", async () => {
    const accounts: string[] = [];
    const [space] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Languages') RETURNING id, short_id`;
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`language-${crypto.randomUUID()}`}, 'local', 'user', 'Ben Test') RETURNING id`;
    try {
      const [column] = await sql<{ id: string; short_id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id, short_id`;
      const [item] = await sql<{ id: string; short_id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Held') RETURNING id, short_id`;
      const [script] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
        VALUES ('Backup script', 'user_delegated', ${person!.id}::uuid) RETURNING id`;
      const [account] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind) VALUES (${`Languages ${newShortId()}`}, 'agent') RETURNING id`;
      accounts.push(script!.id, account!.id);
      const claim = { id: crypto.randomUUID(), actor: { kind: "service_account", id: script!.id }, claimedAt: "2026-10-01T08:00:00.000Z" };
      await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${item!.id}::uuid, ${claim}::jsonb)`;
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
      const credential = await serviceAccountCredentials.createApiToken({
        serviceAccountId: account!.id,
        name: "languages",
        scopes: ["read", "write"],
      });
      if (!credential.ok) throw new Error(credential.error.message);
      const path = `/${space!.short_id}/items/${item!.short_id}`;
      for (const [locale, name] of [
        ["en", "Ben Test via Backup script"],
        ["de", "Ben Test über Backup script"],
      ] as const)
        for (const [method, address, body] of [
          ["GET", path],
          ["GET", `/items/${item!.short_id}`],
          ["PATCH", path, { priority: "high" }],
          ["POST", `${path}/move`, { columnId: column!.short_id }],
          ["POST", `${path}/completed`, { completed: false }],
        ] as const) {
          const response = await spacesApi.request(address, {
            method,
            headers: {
              authorization: `Bearer ${credential.data.token}`,
              "accept-language": locale,
              "content-type": "application/json",
              "x-forwarded-for": crypto.randomUUID(),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
          expect(response.status, await response.clone().text()).toBe(200);
          const { claim: held } = (await response.json()) as SpaceItem;
          expect({ method, address, name: held?.displayName }).toEqual({ method, address, name });
        }
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
      for (const id of accounts) {
        await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      }
      await sql`DELETE FROM auth.users WHERE id = ${person!.id}::uuid`;
    }
  });
});
