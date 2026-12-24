import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { freeipa } from "@k2b/cloud/server/services";
import { settings } from "@k2b/cloud/services";
import { preserveTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { DIRECTORY_ACCEPTED } from "../contracts";
import { migrate } from "../migrate";
import { ipaHostsService } from "../service";
import { hostAddToGroup, hostRemoveFromGroup } from "./provider";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_host_groups");
  await migrate();
  afterAll(() => database.drop());
}

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
};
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
    // this file's own database: every record goes, also those stored under another spelling
    await sql`DELETE FROM ipa_hosts.hosts`;
    await sql`DELETE FROM ipa_hosts.hostgroups`;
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
  const readCall = (method: string, name: string) => ({
    url: "ipa.example.test",
    ipaSession: "fixture-session",
    method,
    args: [name],
    options: { all: true, no_members: true },
  });
  const accepted = { ok: false, status: 500, directoryAccepted: true, error: expect.stringContaining("next sync") } as const;
  const lastSyncs = async () =>
    (
      await sql<{ host: Date | null; hostgroup: Date | null }[]>`
        SELECT (SELECT max(synced_at) FROM ipa_hosts.hosts) AS host, (SELECT max(synced_at) FROM ipa_hosts.hostgroups) AS hostgroup`
    )[0];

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
    expect(rpc).toHaveBeenLastCalledWith(readCall(method, method === "host_show" ? fqdn : hostgroup));
    const [host] = await sql<{ description: string; location: string; ssh_fingerprints: string[] }[]>`
      SELECT description, location, ssh_fingerprints FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    const [group] = await sql<{ description: string | null }[]>`SELECT description FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    if (method === "host_show") {
      expect(host).toEqual({ description: "Rechenknoten", location: "Raum 2", ssh_fingerprints: ["SHA256:abc (ssh-ed25519)"] });
    } else {
      expect(group).toEqual({ description: "Team" });
    }
  });

  test("add: a retry the directory reports as unchanged stores the membership and leaves the last sync times alone", async () => {
    await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    await sql`DELETE FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    directory({ unchanged: true });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
    expect(rpc).toHaveBeenCalledWith(readCall("host_show", fqdn));
    expect(rpc).toHaveBeenCalledWith(readCall("hostgroup_show", hostgroup));
    // a read of one record is not a sync: the page's "last synced" and its overdue warning keep reading the sync
    expect(await lastSyncs()).toEqual({ host: null, hostgroup: null });
  });

  test("add: names typed in another spelling store the membership under FreeIPA's names, without second records", async () => {
    directory();
    expect(await hostAddToGroup("fixture-session", "Node.Example.Test.", "Team")).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith(readCall("host_show", "Node.Example.Test."));
    expect(rpc).toHaveBeenCalledWith(readCall("hostgroup_show", "Team"));
    expect(await mirrored()).toBe(true);
    // the mirror keeps its one record of each, as it was
    expect([...(await sql`SELECT fqdn, description FROM ipa_hosts.hosts`)]).toEqual([{ fqdn, description: null }]);
    expect([...(await sql`SELECT cn, description FROM ipa_hosts.hostgroups`)]).toEqual([{ cn: hostgroup, description: null }]);
    expect([...(await sql`SELECT host_fqdn, hostgroup_cn FROM ipa_hosts.host_hostgroups`)]).toEqual([
      { host_fqdn: fqdn, hostgroup_cn: hostgroup },
    ]);
  });

  test.each([
    ["host", "host_show"],
    ["host group", "hostgroup_show"],
  ])("add: an unreadable missing %s reports the accepted change, keeps the mirror valid and a retry completes it", async (_, method) => {
    if (method === "host_show") await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
    else await sql`DELETE FROM ipa_hosts.hostgroups WHERE cn=${hostgroup}`;
    directory({ unreadable: method });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual(accepted);
    expect(await mirrored()).toBe(false);
    directory({ unchanged: true });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
  });

  test("add: a database failure after FreeIPA accepted reports the accepted change, and a retry completes it", async () => {
    // a mirror write that fails the way a pool timeout or a deadlock with the sync would
    await sql`CREATE FUNCTION ipa_hosts.fixture_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture: mirror write refused'; END $$`.simple();
    await sql`CREATE TRIGGER fixture_refuse BEFORE INSERT ON ipa_hosts.host_hostgroups
      FOR EACH ROW EXECUTE FUNCTION ipa_hosts.fixture_refuse()`.simple();
    try {
      directory();
      expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual(accepted);
      expect(await mirrored()).toBe(false);
    } finally {
      await sql`DROP FUNCTION ipa_hosts.fixture_refuse() CASCADE`.simple();
    }
    directory({ unchanged: true });
    expect(await hostAddToGroup("fixture-session", fqdn, hostgroup)).toEqual({ ok: true });
    expect(await mirrored()).toBe(true);
  });

  test("add: the audit records a change FreeIPA accepted but the mirror lacks, with its stable code", async () => {
    const session = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile) VALUES('ada','ipa','user') RETURNING id`;
    try {
      await sql`DELETE FROM ipa_hosts.hosts WHERE fqdn=${fqdn}`;
      directory({ unreadable: "host_show" });
      const actor = { userId: user!.id, uid: "ada", roles: ["admin"], provider: "ipa" };
      const result = await ipaHostsService.host.addToGroup({ actor, fqdn, hostgroup });
      expect(result).toMatchObject({ ok: false, error: { code: DIRECTORY_ACCEPTED, status: 500 } });
      const events = await sql<{ outcome: string; metadata: Record<string, unknown> }[]>`
        SELECT outcome, metadata FROM audit.events WHERE action='ipa_hosts.host.add_to_group' AND actor_user_id=${user!.id}::uuid`;
      expect([...events]).toEqual([{ outcome: "failed", metadata: { hostgroup, directoryAccepted: true } }]);
    } finally {
      session.mockRestore();
      await sql`DELETE FROM audit.events WHERE actor_user_id=${user!.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${user!.id}::uuid`;
    }
  });

  test("an install from before, whose sync times may not be empty, gets columns that may on its next start", async () => {
    const nullable = async () => [
      ...(await sql<{ table: string; nullable: string }[]>`
          SELECT table_name AS table, is_nullable AS nullable FROM information_schema.columns
          WHERE table_schema = 'ipa_hosts' AND column_name = 'synced_at' ORDER BY table_name`),
    ];
    await sql`ALTER TABLE ipa_hosts.hosts ALTER COLUMN synced_at SET NOT NULL`.simple();
    await sql`ALTER TABLE ipa_hosts.hostgroups ALTER COLUMN synced_at SET NOT NULL`.simple();
    await migrate();
    const allowed = [
      { table: "hostgroups", nullable: "YES" },
      { table: "hosts", nullable: "YES" },
    ];
    expect(await nullable()).toEqual(allowed);
    // a start with nothing to change leaves them so
    await migrate();
    expect(await nullable()).toEqual(allowed);
  });
});
