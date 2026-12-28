import { expect, test } from "bun:test";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { appAccess } from "../../contracts/app-access";
import { sql } from "../../runtime/clients";
import { actorCredentialScopeCeiling } from "../../server/credential-scope";
import * as settings from "../settings";
import { readAuthorityOfPerson } from "./person-access";

const app = { id: "person-access", access: appAccess.noGuests() };

databaseSuite()("reading as a person without a sign-in", () => {
  test("follows the account and its access to the application as they are now, and only ever reads", async () => {
    const name = `person-access-${crypto.randomUUID()}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${name}, 'ipa', 'user', 'Person Access', ${`${name}@example.test`}, 'Person', 'Access') RETURNING id`;
    const userId = user!.id;
    const enabled = "user.category.freeipa.enabled";
    try {
      const authority = await readAuthorityOfPerson(userId, app);
      expect(authority).toMatchObject({ accessSubject: { type: "user", userId }, scopes: ["read"] });
      expect(actorCredentialScopeCeiling(authority!, app.id)).toBe("read");

      expect(await readAuthorityOfPerson(crypto.randomUUID(), app)).toBeNull();
      expect(await readAuthorityOfPerson(userId, { id: app.id, access: appAccess.roles(["admin"]) })).toBeNull();

      await sql`INSERT INTO auth.user_ipa_data (user_id, locked_at) VALUES (${userId}::uuid, now())`;
      expect(await readAuthorityOfPerson(userId, app)).toBeNull();
      await sql`UPDATE auth.user_ipa_data SET locked_at = NULL WHERE user_id = ${userId}::uuid`;
      expect(await readAuthorityOfPerson(userId, app)).not.toBeNull();

      await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${userId}::uuid`;
      expect(await readAuthorityOfPerson(userId, app)).toBeNull();
      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${userId}::uuid`;

      await settings.set(enabled, false);
      expect(await readAuthorityOfPerson(userId, app)).toBeNull();
      await settings.set(enabled, true);
      expect(await readAuthorityOfPerson(userId, app)).not.toBeNull();
    } finally {
      await sql`DELETE FROM settings.entries WHERE key = ${enabled}`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
