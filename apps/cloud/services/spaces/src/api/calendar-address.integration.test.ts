import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "../lib/short-id";
import api from ".";

type Headers = Record<string, string>;

suiteFor(
  "database",
  "nats",
  "valkey",
)("the personal calendar address of a Space", () => {
  const call = (path: string, headers: Headers, method = "GET", body?: unknown) =>
    api.request(path, {
      method,
      headers: { ...headers, "x-forwarded-for": uniqueCallerAddress(), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  const grant = async (spaceId: string, to: { userId?: string; accountId?: string }, permission: string) => {
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${to.userId ?? null}::uuid, ${to.accountId ?? null}::uuid, ${permission}::auth.permission_level) RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
  };

  /** `icalToken` in every answer that carries a Space, as this credential reads it. */
  const seen = async (shortId: string, headers: Headers): Promise<unknown[]> => {
    const read = async (path: string) => {
      const response = await call(path, headers);
      expect(response.status, path).toBe(200);
      return response.json();
    };
    const list = (await read("/")) as { id: string; icalToken: unknown }[];
    const detail = (await read(`/${shortId}`)) as { icalToken: unknown };
    const resolved = (await read(`/resolve?space=${shortId}`)) as { space: { icalToken: unknown } };
    return [list.find((space) => space.id === shortId)?.icalToken, detail.icalToken, resolved.space.icalToken];
  };

  test("exists only after its person asked for it, and only that person's own credentials that may write see it", () =>
    withAdminOAuth(
      async ({ userId, sessionHeaders, readHeaders, writeHeaders }) => {
        const [space] = await sql<{ id: string; short_id: string; ical_token: string }[]>`
          INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Calendar address') RETURNING id, short_id, ical_token`;
        const { id, short_id: shortId } = space!;
        const [colleague] = await sql<{ id: string }[]>`
          INSERT INTO auth.users (uid, provider, profile) VALUES (${`calendar-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id`;
        const [agent] = await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind) VALUES ('Calendar agent', 'agent') RETURNING id`;
        const rows = () => sql`SELECT user_id FROM spaces.user_ical_tokens WHERE space_id = ${id}::uuid`;
        const nobody = [null, null, null];
        try {
          await grant(id, { userId }, "read");
          await grant(id, { userId: colleague!.id }, "admin");
          await grant(id, { accountId: agent!.id }, "admin");
          const keys = await personalApiKeys(userId, sessionHeaders.cookie!.replace("session_token=", ""));
          const theirs = await personalApiKeys(colleague!.id, await createTestSession(colleague!.id));
          const agentKey = await serviceAccountCredentials.createApiToken({
            serviceAccountId: agent!.id,
            name: "Agent",
            scopes: ["admin"],
          });
          if (!agentKey.ok) throw new Error(agentKey.error.message);
          const agentHeaders = { authorization: `Bearer ${agentKey.data.token}` };
          const phone = { cookie: `pwa_session=${(await createTestAppSession(userId)).token}` };

          // Reading makes none, and nobody gets the common secret from before.
          for (const headers of [sessionHeaders, writeHeaders, keys.full, theirs.full, agentHeaders])
            expect(await seen(shortId, headers)).toEqual(nobody);
          expect((await call(`/${shortId}/settings-context`, sessionHeaders)).status).toBe(200);
          expect(await rows()).toHaveLength(0);

          // Credentials without a person, that only read, or that end with the phone make none either.
          for (const headers of [agentHeaders, readHeaders, keys.read, phone])
            for (const deed of ["ical-token", "regenerate-ical-token"])
              expect((await call(`/${shortId}/${deed}`, headers, "POST")).status).toBe(403);
          expect(await rows()).toHaveLength(0);

          const make = async (deed: string, headers: Headers) => {
            const response = await call(`/${shortId}/${deed}`, headers, "POST");
            expect(response.status).toBe(200);
            return ((await response.json()) as { icalToken: string }).icalToken;
          };
          const mine = await make("ical-token", sessionHeaders);
          expect(mine).toMatch(/^[0-9a-f]{48}$/);
          expect(mine).not.toBe(space!.ical_token);
          // Asking again, from a second tab or another program of the person, keeps the address calendars already use.
          expect(await make("ical-token", writeHeaders)).toBe(mine);
          const other = await make("ical-token", theirs.full);
          expect(other).not.toBe(mine);

          for (const headers of [sessionHeaders, writeHeaders, keys.full, keys.write])
            expect(await seen(shortId, headers)).toEqual([mine, mine, mine]);
          for (const headers of [readHeaders, keys.read, agentHeaders]) expect(await seen(shortId, headers)).toEqual(nobody);
          expect(await seen(shortId, theirs.full)).toEqual([other, other, other]);
          const context = (await (await call(`/${shortId}/settings-context`, sessionHeaders)).json()) as { space: { icalToken: unknown } };
          expect(context.space.icalToken).toBe(mine);
          const changed = (await (await call(`/${shortId}`, theirs.full, "PATCH", { name: "Renamed" })).json()) as { icalToken: unknown };
          expect(changed.icalToken).toBe(other);
          const created = (await (await call("/", sessionHeaders, "POST", { name: "New Space", color: "#22c55e" })).json()) as {
            id: string;
            icalToken: unknown;
          };
          expect(created.icalToken).toBeNull();
          await sql`DELETE FROM spaces.spaces WHERE short_id = ${created.id}`;

          // Renewing is each person's own, also for someone who only reads the Space.
          const renewed = await make("regenerate-ical-token", sessionHeaders);
          expect(renewed).not.toBe(mine);
          expect(await seen(shortId, sessionHeaders)).toEqual([renewed, renewed, renewed]);
          expect(await seen(shortId, theirs.full)).toEqual([other, other, other]);

          // Without the permission there is no address to see or make.
          await sql`DELETE FROM auth.access a USING spaces.space_access sa
            WHERE sa.access_id = a.id AND sa.space_id = ${id}::uuid AND a.user_id = ${userId}::uuid`;
          for (const deed of ["ical-token", "regenerate-ical-token"])
            expect((await call(`/${shortId}/${deed}`, sessionHeaders, "POST")).status).toBe(403);

          await sql`DELETE FROM auth.users WHERE id = ${colleague!.id}::uuid`;
          expect((await rows()).map((row: { user_id: string }) => row.user_id)).toEqual([userId]);
          await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
          expect(await rows()).toHaveLength(0);
        } finally {
          await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
          await sql`DELETE FROM auth.service_accounts WHERE id = ${agent!.id}::uuid`;
          await sql`DELETE FROM auth.users WHERE id = ${colleague!.id}::uuid`;
        }
      },
      { admin: false },
    ));
});
