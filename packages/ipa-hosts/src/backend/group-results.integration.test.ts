import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { freeipa } from "@k2b/cloud/server/services";
import { settings } from "@k2b/cloud/services";
import { preserveTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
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

  // FreeIPA can hold a host or group the mirror has not taken yet; an accepted addition still has to reach the mirror
  const records: Record<string, Record<string, unknown>> = {
    host_show: { fqdn: [fqdn], description: ["Rechenknoten"], nshostlocation: ["Raum 2"], sshpubkeyfp: ["SHA256:abc (ssh-ed25519)"] },
    hostgroup_show: { cn: [hostgroup], description: ["Team"] },
  };
  const directory = (options: { unchanged?: boolean; unreadable?: string } = {}) =>
    rpc.mockImplementation(async ({ method }) => {
      if (method === options.unreadable) throw new Error("FreeIPA request timed out");
      const record = records[method];
      if (record) return { id: 0, error: null, result: { result: record } };
      const failures: [string, string][] = options.unchanged ? [[fqdn, "This entry is already a member"]] : [];
      return { id: 0, error: null, result: { result: {}, failed: { member: { host: failures, hostgroup: [] } } } };
    });
  const lastSync = async () =>
    (await sql<{ last: Date | null }[]>`SELECT max(synced_at) AS last FROM ipa_hosts.hosts`)[0]!.last?.toISOString() ?? null;

  test.each([
    ["host", "host_show"],
    ["host group", "hostgroup_show"],
  ])("add: a %s missing from the mirror is read from FreeIPA and the accepted membership is stored", async (_, method) => {
    if (method === "host_show") await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    else await sql`DELETE FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    directory();
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith(
      expect.objectContaining({ ipaSession: "fixture-session", method, args: [method === "host_show" ? fqdn : hostgroup] }),
    );
    const [host] = await sql<{ description: string; location: string; ssh_fingerprints: string[] }[]>`
      SELECT description, location, ssh_fingerprints FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    const [group] = await sql<{ description: string | null }[]>`SELECT description FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    if (method === "host_show") {
      expect(host).toEqual({ description: "Rechenknoten", location: "Raum 2", ssh_fingerprints: ["SHA256:abc (ssh-ed25519)"] });
    } else {
      expect(group).toEqual({ description: "Team" });
    }
  });

  test("add: a retry the directory reports as unchanged stores the membership and leaves the last sync time alone", async () => {
    await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    await sql`DELETE FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    directory({ unchanged: true });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
    // a read of one record is not a sync: the page's "last synced" and its overdue warning keep reading the sync
    expect(await lastSync()).toBeNull();
  });

  test("add: an unreadable missing record reports the accepted change, keeps the mirror valid and a retry completes it", async () => {
    await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    directory({ unreadable: "host_show" });
    const result = await hostAddToGroup("fixture-session", fqdn, hostgroup);
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(result.ok ? "" : result.error).toContain("next sync");
    expect(await mirrored()).toBe(false);
    directory({ unchanged: true });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
  });
});
