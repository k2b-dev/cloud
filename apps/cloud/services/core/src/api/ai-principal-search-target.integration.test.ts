import { afterAll, beforeAll, expect, test } from "bun:test";
import { crypto as stdCrypto } from "@k2b/stdlib";
import { withAdminOAuth, withPersonalApiKey } from "../../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { sql } from "@k2b/cloud";
import { aiSkills, migrateCloudAi } from "@k2b/cloud/ai";
import { createCoreApiRouter } from "@k2b/cloud/api";
import { EntityListItemSchema } from "@k2b/cloud/contracts";
import { managesAiPrincipalSearchTarget } from "./ai-principal-search-target";

const unexpectedNotification = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  principalSearchTarget: managesAiPrincipalSearchTarget,
  notifications: {
    sendNewBrowserSignIn: unexpectedNotification,
    sendMagicLink: unexpectedNotification,
    sendIpaLoginHint: unexpectedNotification,
    sendPasswordReset: unexpectedNotification,
  },
});

suiteFor(
  "database",
  "nats",
  "valkey",
)("AI target Kennung lookup through the Core API", () => {
  const handle = `code-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const suffix = crypto.randomUUID();
  const skillShortId = stdCrypto.common.readableId(6);
  let accountId: string;
  let skill: { id: string; shortId: string };
  beforeAll(async () => {
    await migrateCloudAi();
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title)
      VALUES (${`code:app:lookup-${suffix}`},'code',${handle},'Lookup fixture') RETURNING id`;
    accountId = account!.id;
    const [row] = await sql<{ id: string; short_id: string }[]>`INSERT INTO ai.skills(short_id,name,description,instructions)
      VALUES (${skillShortId},'lookup-fixture','Lookup fixture','Test instructions') RETURNING id,short_id`;
    skill = { id: row!.id, shortId: row!.short_id };
  });
  afterAll(async () => {
    if (skill) await aiSkills.admin.delete(skill.id);
    if (accountId) await sql`DELETE FROM auth.service_accounts WHERE id=${accountId}::uuid`;
  });
  test("only the manager of a Skill finds the exact Kennung; names, unknown handles and missing targets reveal nothing", async () => {
    await withAdminOAuth(async ({ userId: adminId, sessionHeaders: adminHeaders, readHeaders: adminReads }) => {
      await withAdminOAuth(
        async ({ userId, sessionHeaders, oauthHeaders }) => {
          const lookup = async (search: string, id = skill.shortId, credential = sessionHeaders) => {
            const query = new URLSearchParams({
              search,
              target_type: "core.ai.skill",
              target_id: id,
              kinds: "service_account",
            });
            const response = await api.request(`/accounts/entities?${query}`, { headers: credential });
            expect(response.status).toBe(200);
            return EntityListItemSchema.array().parse((await response.json()).items);
          };
          expect(await lookup(handle)).toEqual([]);
          expect(await lookup(handle, skill.shortId, adminHeaders)).toMatchObject([
            { kind: "service_account", serviceAccount: { id: accountId, handle, serviceAccountOwner: "code" } },
          ]);
          expect(await lookup(handle, "absent", adminHeaders)).toEqual([]);
          const entry = await aiSkills.admin.grantAccess(skill.id, { principal: { type: "user", userId }, permission: "read" });
          expect(entry).not.toBeNull();
          expect(await lookup(handle)).toEqual([]);
          await aiSkills.admin.updateAccess(skill.id, entry!.id, "write");
          expect(await lookup(handle)).toEqual([]);
          await withPersonalApiKey(userId, async (program) => expect(await lookup(handle, skill.shortId, program)).toEqual([]));
          await aiSkills.admin.updateAccess(skill.id, entry!.id, "admin");
          expect(await lookup("Code von Lookup fixture")).toEqual([]);
          expect(await lookup("code-0000000000")).toEqual([]);
          expect(await lookup("code-7k2")).toEqual([]);
          expect(await lookup(handle, "absent")).toEqual([]);
          expect(await lookup(handle)).toMatchObject([
            { kind: "service_account", serviceAccount: { id: accountId, handle, serviceAccountOwner: "code" } },
          ]);
          // A program with all rights of the manager finds the same, as far as its sign-in allows.
          const found = await lookup(handle);
          await withPersonalApiKey(userId, async (program) => {
            expect(await lookup(handle, skill.shortId, program)).toEqual(found);
            expect(await lookup(handle, "absent", program)).toEqual([]);
          });
          expect(await lookup(handle, skill.shortId, await oauthHeaders("read"))).toEqual([]);
          expect(await lookup(handle, skill.shortId, await oauthHeaders("read admin"))).toEqual(found);
          await withPersonalApiKey(adminId, async (program) => {
            expect(await lookup(handle, skill.shortId, program)).toEqual(found);
            expect(await lookup(handle, "absent", program)).toEqual([]);
          });
          expect(await lookup(handle, skill.shortId, adminReads)).toEqual([]);
          // Exercise A1 through the real Administration save route, then reload the stored grant.
          const accessPath = `/admin/core/ai-skills/${skill.shortId}/access`;
          const grant = await api.request(accessPath, {
            method: "POST",
            headers: { ...adminHeaders, "content-type": "application/json" },
            body: JSON.stringify({ principal: { type: "service_account", serviceAccountId: accountId }, permission: "read" }),
          });
          expect(grant.status).toBe(201);
          expect(await grant.json()).toMatchObject({
            access: {
              principal: { type: "service_account", serviceAccountId: accountId },
              displayName: "Code of Lookup fixture",
              serviceAccountHandle: handle,
            },
          });
          const stored = await api.request(accessPath, { headers: adminHeaders });
          expect(stored.status).toBe(200);
          expect((await stored.json()).access).toContainEqual(
            expect.objectContaining({
              principal: { type: "service_account", serviceAccountId: accountId },
              permission: "read",
              serviceAccountOwner: "code",
              displayName: "Code of Lookup fixture",
              serviceAccountHandle: handle,
            }),
          );
          const localized = await api.request(accessPath, { headers: { ...adminHeaders, "x-cloud-locale": "de" } });
          expect(localized.status).toBe(200);
          expect((await localized.json()).access).toContainEqual(
            expect.objectContaining({ displayName: "Code von Lookup fixture", serviceAccountOwner: "code" }),
          );
        },
        { admin: false },
      );
    });
  });
});
