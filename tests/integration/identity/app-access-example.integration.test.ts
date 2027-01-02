// The example for `appAccess.resources()` in the documentation, taken from the page as it is. An application that copies
// it lets the key of an object in when the object is public. A query that passes `null` for the column `permission` does not.

import { afterAll, expect, test } from "bun:test";
import { bindResourceAppAccess } from "../../../packages/cloud/src/_internal/app-access-resources";
import { type AppAccessDeclaration, appAccess, compileAppAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import {
  buildAccessPrincipalCondition,
  getEffectivePermission,
  objectOfAccount,
  type PermissionLevel,
  type RequestAuthority,
} from "../../../packages/cloud/src/server";
import { canUseApp } from "../../../packages/cloud/src/services/app-access";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { suiteFor, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const page = new URL("../../../apps/cloud/docs/docs/en/identity/app-access.md", import.meta.url);

/** Runs the example with the real functions in place of its imports. */
const exampleAccess = async (): Promise<AppAccessDeclaration> => {
  const blocks = [...(await Bun.file(page).text()).matchAll(/```ts\n(.*?)```/gs)].map((match) => match[1] ?? "");
  const [example, ...others] = blocks.filter((block) => block.includes("appAccess.resources({"));
  if (!example || others.length) throw new Error("The page needs exactly one example for appAccess.resources()");
  const body = example.replace(/^import [\s\S]*? from ".*";$/gm, "").replace("export const access =", "const access =");
  const code = new Bun.Transpiler({ loader: "ts", deadCodeElimination: false }).transformSync(body);
  return new Function("appAccess", "buildAccessPrincipalCondition", "objectOfAccount", "workspaceAccess", `${code}\nreturn access;`)(
    appAccess,
    buildAccessPrincipalCondition,
    objectOfAccount,
    {},
  );
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("the documented example for entry by resource permissions", () => {
  test("the key of an object enters when the object is public, at any level, and only then", async () => {
    const database = await useMigratedDatabase("app_access_example");
    afterAll(() => database.drop());
    await sql`CREATE SCHEMA inventory`;
    await sql`CREATE TABLE inventory.workspaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), archived boolean NOT NULL DEFAULT false)`;
    await sql`CREATE TABLE inventory.workspace_access (
      workspace_id uuid NOT NULL REFERENCES inventory.workspaces(id), access_id uuid NOT NULL REFERENCES auth.access(id))`;

    const declaration = await exampleAccess();
    const app = { id: "inventory", access: compileAppAccess(declaration) };
    const unbind = bindResourceAppAccess(app.id, declaration);
    afterAll(unbind);

    /** A workspace with a key of its own, and what this key gets there. */
    const workspaceWithKey = async (publicLevel: PermissionLevel | null) => {
      const [workspace] = await sql<{ id: string }[]>`INSERT INTO inventory.workspaces DEFAULT VALUES RETURNING id`;
      const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Import', 'resource_bound', 'inventory', 'workspace', ${workspace!.id}) RETURNING id`;
      const accessIds: string[] = [];
      if (publicLevel) {
        const [share] = await sql<{ id: string }[]>`INSERT INTO auth.access (permission) VALUES (${publicLevel}) RETURNING id`;
        accessIds.push(share!.id);
        await sql`INSERT INTO inventory.workspace_access VALUES (${workspace!.id}::uuid, ${share!.id}::uuid)`;
      }
      const subject = { type: "service_account" as const, serviceAccountId: account!.id };
      // As Cloud loads it, with the owner that says at which object it stays.
      const loaded = await serviceAccounts.get({ id: account!.id });
      if (!loaded) throw new Error("The account of the workspace is missing");
      const authority: RequestAuthority = {
        actor: {
          kind: "service_account",
          delegatedUser: null,
          scopes: ["read"],
          serviceAccount: loaded,
        },
        accessSubject: subject,
        credentialKind: "api_key",
        scopes: ["read"],
      };
      return { level: await getEffectivePermission({ accessIds, subject }), enters: await canUseApp(authority, app) };
    };

    for (const level of ["read", "write", "admin"] as const)
      expect(await workspaceWithKey(level), `public with ${level}`).toEqual({ level: "read", enters: true });
    // The other workspaces are public by now, but the key stays at its own.
    expect(await workspaceWithKey(null)).toEqual({ level: "none", enters: false });
  });
});
