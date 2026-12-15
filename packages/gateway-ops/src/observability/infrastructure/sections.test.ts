import { expect, spyOn, test } from "bun:test";
import * as nats from "../nats/service";
import { readInfraSection, readInfraSectionWithin } from "./sections";

const standalone = { server: { id: "one", name: "standalone", ver: "2.14.0" }, data: {} };
const node = (id: string) => ({
  server: { id, name: id, ver: "2.14.0", cluster: "test" },
  data: { meta_cluster: { cluster_size: 2 } },
});
const processOf = (id: string) => ({ server: { id }, data: { mem: 123 } });

const withBroadcast = async (nodes: unknown[], processes: unknown[], run: (expire: () => void) => Promise<void>) => {
  const config = spyOn(nats, "natsDiagnosticsConfig").mockResolvedValue({
    admin: { servers: ["nats://system"] },
    application: { servers: ["nats://app"] },
  });
  const timer = Promise.withResolvers<void>();
  const roles: string[] = [];
  const connect = spyOn(nats.natsDiagnosticsDependencies, "connect").mockImplementation(async (_config, role) => ({
    request: async () => ({ json: () => ({ total: 0, offset: 0, limit: 1 }) }),
    requestMany: async (subject) =>
      (async function* () {
        for (const value of subject.endsWith(".VARZ") ? processes : nodes) yield { json: () => value };
        // Broadcasts stay open even when every node has answered.
        await timer.promise;
      })(),
    close: async () => {
      roles.push(role);
      if (role === "system") timer.resolve();
    },
  }));
  try {
    await run(timer.resolve);
    expect(roles.sort()).toEqual(["account-summary", "system"]);
  } finally {
    timer.resolve();
    connect.mockRestore();
    config.mockRestore();
  }
};

test("the overview finishes before the broadcast timers when both reports cover the standalone server or the advertised cluster", async () => {
  const ready = async () => {
    expect(await readInfraSectionWithin("nats", "en")).toMatchObject({ state: "ready", section: { status: "ok" } });
  };
  await withBroadcast([standalone], [processOf("one")], ready);
  await withBroadcast([node("one"), node("two")], [processOf("two"), processOf("one")], ready);
});

test("incomplete or mismatched reports stay pending and full diagnostics still collect late replies", async () => {
  const pending = async (expire: () => void) => {
    const read = readInfraSectionWithin("nats", "en");
    expect(await Promise.race([read, Bun.sleep(0).then(() => "waiting")])).toBe("waiting");
    expire();
    expect(await read).toMatchObject({ state: "ready", section: { status: "warn" } });
  };
  await withBroadcast([node("one")], [processOf("one")], pending);
  await withBroadcast([standalone], [processOf("other")], pending);
  await withBroadcast([standalone], [processOf("one")], async (expire) => {
    const read = readInfraSection("nats", "en");
    expect(await Promise.race([read, Bun.sleep(0).then(() => "waiting")])).toBe("waiting");
    expire();
    expect((await read).status).toBe("ok");
  });
});
