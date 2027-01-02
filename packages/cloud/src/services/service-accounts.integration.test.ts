import { expect, test } from "bun:test";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { serviceAccounts } from "./service-accounts";

const suite = databaseSuite();

suite("standalone service accounts (integration)", () => {
  test("creates accounts of the organization with a unique name and lists them apart from the accounts of objects", async () => {
    const suffix = crypto.randomUUID();
    const created: string[] = [];
    try {
      const agent = await serviceAccounts.createStandalone({ name: `Release agent ${suffix}` });
      expect(agent.ok).toBe(true);
      if (!agent.ok) return;
      created.push(agent.data.id);
      expect(agent.data).toMatchObject({
        owner: { kind: "organization" },
        access: "own",
        managedBy: null,
        status: "active",
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: null,
      });

      const integration = await serviceAccounts.createStandalone({ name: `Integration ${suffix}` });
      expect(integration.ok).toBe(true);
      if (!integration.ok) return;
      created.push(integration.data.id);
      // Cloud stored some of them as `standalone` before.
      await sql`UPDATE auth.service_accounts SET kind = 'standalone' WHERE id = ${integration.data.id}::uuid`;

      const duplicate = await serviceAccounts.createStandalone({ name: `release AGENT ${suffix}` });
      expect(duplicate.ok).toBe(false);
      if (!duplicate.ok) expect(duplicate.error.code).toBe("CONFLICT");

      const bound = await serviceAccounts.createResourceBound({
        name: `Release agent ${suffix}`,
        appId: "sa-test",
        resourceType: "fixture",
        resourceId: suffix,
      });
      expect(bound.ok).toBe(true);
      if (bound.ok) created.push(bound.data.id);

      const all = await serviceAccounts.listStandalone({ search: suffix });
      expect(all.total).toBe(2);
      expect(all.items.map((item) => item.owner)).toEqual([{ kind: "organization" }, { kind: "organization" }]);
      for (const item of all.items) expect(item).not.toHaveProperty("kind");

      // The database rejects a standalone account that smuggles a binding.
      await expect(
        (async () => {
          await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id) VALUES (${`Bad ${suffix}`}, 'agent', 'x', 'y', 'z')`;
        })(),
      ).rejects.toThrow();

      const disabled = await serviceAccounts.setStatus({ id: agent.data.id, status: "disabled" });
      expect(disabled.ok).toBe(true);
      const disabledOnly = await serviceAccounts.listStandalone({ status: "disabled", search: suffix });
      expect(disabledOnly.items.map((item) => item.id)).toEqual([agent.data.id]);
    } finally {
      for (const id of created) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
  });
});
