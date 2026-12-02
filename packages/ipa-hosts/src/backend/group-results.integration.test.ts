import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { freeipa } from "@k2b/cloud/server/services";
import { settings } from "@k2b/cloud/services";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { preserveTestSettings } from "../../../cloud/src/services/settings/settings.test-fixture";
import { migrate } from "../migrate";
import { hostAddToGroup, hostRemoveFromGroup } from "./provider";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_host_groups");
  await migrate();
  afterAll(() => database.drop());
}

const config = { "freeipa.enable": true, "freeipa.url": "ipa.example.test" };
const fqdn = "node.example.test";
const hostgroup = "team";
const operations = [
  { name: "add", call: hostAddToGroup, method: "hostgroup_add_member", present: false, unchanged: "This entry is already a member" },
  { name: "remove", call: hostRemoveFromGroup, method: "hostgroup_remove_member", present: true, unchanged: "This entry is not a member" },
];

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA host group mutation results", () => {
  preserveTestSettings(Object.keys(config));
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  beforeEach(async () => {
    setSystemTime(new Date("2026-12-02T12:00:00Z"));
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    await sql`INSERT INTO ipa_hosts.hosts(fqdn) VALUES(${fqdn})`;
    await sql`INSERT INTO ipa_hosts.hostgroups(cn) VALUES(${hostgroup})`;
    rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
  });
  afterEach(async () => {
    rpc.mockRestore();
    setSystemTime();
    await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    await sql`DELETE FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
  });
  const mirrored = async () =>
    (await sql`SELECT 1 FROM ipa_hosts.host_hostgroups WHERE host_fqdn=${fqdn} AND hostgroup_cn=${hostgroup}`).length > 0;
  const seed = async (present: boolean) => {
    if (present) await sql`INSERT INTO ipa_hosts.host_hostgroups(host_fqdn,hostgroup_cn) VALUES(${fqdn},${hostgroup})`;
  };
  const respond = (message?: string) => {
    const failures: [string, string][] = message ? [[fqdn, message]] : [];
    const result = { result: {}, failed: { member: { host: failures, hostgroup: [] } } };
    rpc.mockResolvedValue({ id: 0, error: null, result });
  };

  for (const operation of operations) {
    test.each(["Insufficient access", "no such entry"])(`${operation.name}: %s keeps the mirror unchanged`, async (message) => {
      await seed(operation.present);
      respond(message);
      expect(await operation.call("fixture-session", fqdn, hostgroup)).toEqual({ ok: false, error: message, status: 400 });
      expect(await mirrored()).toBe(operation.present);
    });

    test(`${operation.name}: empty failure lists apply the successful result`, async () => {
      await seed(operation.present);
      respond();
      expect(await operation.call("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
      expect(await mirrored()).toBe(!operation.present);
      expect(rpc).toHaveBeenCalledWith({
        url: "ipa.example.test",
        ipaSession: "fixture-session",
        method: operation.method,
        args: [hostgroup],
        options: { host: fqdn },
      });
    });

    test(`${operation.name}: an unchanged directory result repairs the mirror and succeeds on retry`, async () => {
      await seed(operation.present);
      respond(operation.unchanged);
      expect(await operation.call("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
      expect(await mirrored()).toBe(!operation.present);
      expect(await operation.call("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
      expect(await mirrored()).toBe(!operation.present);
    });

    test(`${operation.name}: a whole-request rejection keeps its mapped status and the mirror`, async () => {
      await seed(operation.present);
      rpc.mockResolvedValue({
        id: 0,
        result: null,
        error: { code: 4301, message: "Request not permitted", name: "ACIError", kind: "rpc" },
      });
      expect(await operation.call("fixture-session", fqdn, hostgroup)).toEqual({ ok: false, error: "Request not permitted", status: 403 });
      expect(await mirrored()).toBe(operation.present);
    });
  }
});
