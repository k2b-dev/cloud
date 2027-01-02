import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { installFirstPartyModules } from "../../../cli/test/fixtures/first-party";
import "../../../../../scripts/fixtures/authorization-preload";
import pulseApi from "./api";
import { accountWorld, type Base, type Level, type Person } from "./service-accounts.test-fixture";

const suite = suiteFor("database", "valkey", "nats");
setDefaultTimeout(120_000);

suite("Sharing a base with service accounts, and their names in the history", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const world = accountWorld();
  let anna: Person;
  let bea: Person;
  beforeAll(async () => {
    await world.open({ clickhouse: false });
    anna = await world.addPerson("Anna");
    bea = await world.addPerson("Bea");
  });
  afterAll(() => world.close());

  type Entry = {
    id: string;
    principal: { type: string; userId?: string; serviceAccountId?: string };
    permission: Level;
    atRest?: true;
    displayName?: string;
    serviceAccountOwnerName?: string;
  };
  const addBase = (by: Person, name: string) => world.addBase(by, name, { clickhouse: false });
  const entries = async (base: Base, by: Person) => {
    const response = await by.api(`/bases/${base.shortId}/access`);
    expect(response.status).toBe(200);
    return (await response.json()) as Entry[];
  };
  const entriesOf = async (base: Base, by: Person, accountId: string) =>
    (await entries(base, by)).filter((entry) => entry.principal.serviceAccountId === accountId);
  const give = (by: Person, base: Base, principal: unknown, permission: Level) =>
    by.api(`/bases/${base.shortId}/access`, "POST", { principal, permission });
  const change = (by: Person, base: Base, entry: string, permission: Level) =>
    by.api(`/bases/${base.shortId}/access/${entry}`, "PATCH", { permission });
  const take = (by: Person, base: Base, entry: string) => by.api(`/bases/${base.shortId}/access/${entry}`, "DELETE");

  test("the entry of an own account rests and ends with the entry through which its person manages the base", async () => {
    const base = await addBase(anna, "Greenhouse");
    expect((await give(anna, base, { type: "user", userId: bea.id }, "admin")).status).toBe(201);
    const account = await world.addAccount("own", { person: anna, base });
    const program = await world.signIn(account, anna);
    const reads = async () => (await program.api!(`/bases/${base.shortId}`)).status;
    expect((await world.share(anna, base, account.id, "admin")).status).toBe(400);
    expect((await world.share(anna, base, account.id, "write")).status).toBe(201);
    expect(await reads()).toBe(200);

    const ofAnna = (await entries(base, bea)).find((entry) => entry.principal.userId === anna.id)!;
    expect((await change(bea, base, ofAnna.id, "write")).status).toBe(200);
    expect(await entriesOf(base, bea, account.id)).toMatchObject([{ permission: "write", atRest: true }]);
    expect(await reads()).toBe(403);
    expect(await (await program.api!("/bases")).json()).toEqual([]);
    // Anna does not manage it, so nobody can share it with her account now.
    expect((await world.share(bea, base, account.id, "read")).status).toBe(403);

    expect((await change(bea, base, ofAnna.id, "admin")).status).toBe(200);
    expect((await entriesOf(base, bea, account.id))[0]?.atRest).toBeUndefined();
    expect(await reads()).toBe(200);

    // Anna manages the base another way now. That does not wake the entry, but sharing it again does, in the same entry.
    expect((await change(bea, base, ofAnna.id, "write")).status).toBe(200);
    expect((await give(bea, base, { type: "group", groupId: await world.addGroup(anna) }, "admin")).status).toBe(201);
    const [resting] = await entriesOf(base, bea, account.id);
    expect(resting?.atRest).toBe(true);
    expect(await reads()).toBe(403);
    // The base counts and names only those who have access now.
    const members = async () => {
      const shown = (await (await bea.api(`/bases/${base.shortId}`)).json()) as { memberCount: number; members: Entry[] };
      return { count: shown.memberCount, accounts: shown.members.filter(({ principal }) => principal.type === "service_account").length };
    };
    expect(await members()).toEqual({ count: 3, accounts: 0 });
    const renewed = await world.share(anna, base, account.id.toUpperCase(), "read");
    expect(renewed.status).toBe(201);
    expect(await renewed.json()).toMatchObject({ id: resting!.id, permission: "read" });
    const after = await entriesOf(base, bea, account.id);
    expect(after).toHaveLength(1);
    expect(after[0]?.atRest).toBeUndefined();
    expect(await reads()).toBe(200);
    expect((await members()).count).toBe(4);
    expect((await world.share(anna, base, account.id, "write")).status).toBe(409);

    // The entry on which it rests is deleted, and the entry of the account ends with it.
    const ofGroup = (await entries(base, bea)).find((entry) => entry.principal.type === "group")!;
    expect((await take(bea, base, ofGroup.id)).status).toBe(200);
    expect(await entriesOf(base, bea, account.id)).toEqual([]);
    expect(await reads()).toBe(403);
    expect((await change(bea, base, ofAnna.id, "admin")).status).toBe(200);
    expect(await reads()).toBe(403);
    expect((await world.share(anna, base, account.id, "read")).status).toBe(201);
    expect(await reads()).toBe(200);
  });

  test("only the person who owns an account adds it; for somebody else who manages the base it does not exist", async () => {
    const base = await addBase(anna, "Boathouse");
    expect((await give(anna, base, { type: "user", userId: bea.id }, "admin")).status).toBe(201);
    const account = await world.addAccount("own", { person: anna, base, name: "Night script" });
    const allRights = await world.addAccount("owner", { person: anna, base });
    const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
    const add = async (by: Person, id: string, level: Level = "read") => answer(await world.share(by, base, id, level));

    const unknown = await add(bea, crypto.randomUUID());
    expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const id of [account.id, account.id.toUpperCase(), allRights.id])
      for (const level of ["read", "write", "admin"] as const) expect(await add(bea, id, level)).toEqual(unknown);
    expect(await entriesOf(base, bea, account.id)).toEqual([]);
    expect(await add(anna, allRights.id)).toMatchObject({ status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });

    // A program with all rights of Anna adds it as Anna does. The list says whose account it is.
    const program = await world.signIn(allRights, anna);
    const added = await answer(await world.share({ ...anna, api: program.api! }, base, account.id, "read"));
    expect(added).toMatchObject({ status: 201, body: { displayName: "Night script", serviceAccountOwnerName: "Anna" } });
    const [entry] = await entriesOf(base, bea, account.id);
    expect(entry).toMatchObject({ permission: "read", serviceAccountOwnerName: "Anna" });

    // While the entry is paused, Bea cannot make it count again, also when Anna manages the base another way.
    const ofAnna = (await entries(base, bea)).find(({ principal }) => principal.userId === anna.id)!;
    expect((await change(bea, base, ofAnna.id, "write")).status).toBe(200);
    expect(await add(bea, account.id)).toEqual(unknown);
    expect((await give(bea, base, { type: "group", groupId: await world.addGroup(anna) }, "admin")).status).toBe(201);
    expect(await add(bea, account.id)).toEqual(unknown);
    expect((await entriesOf(base, bea, account.id))[0]?.atRest).toBe(true);
    expect(await add(anna, account.id, "write")).toMatchObject({ status: 201, body: { id: entry!.id, permission: "write" } });

    // Bea lowers and removes the entry, and then cannot add it back.
    expect((await change(bea, base, entry!.id, "read")).status).toBe(200);
    expect((await take(bea, base, entry!.id)).status).toBe(200);
    expect(await add(bea, account.id)).toEqual(unknown);
  });

  test("with cld the person adds their account, and somebody else reads the same refusal as for an unknown ID", async () => {
    const base = await addBase(anna, "Lighthouse");
    expect((await give(anna, base, { type: "user", userId: bea.id }, "admin")).status).toBe(201);
    const account = await world.addAccount("own", { person: anna, base, name: "Lamp script" });
    const home = await mkdtemp(join(tmpdir(), "cld-pulse-own-"));
    const app = new Hono<AuthContext>().route("/api/pulse", pulseApi);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    try {
      await installFirstPartyModules(home, ["pulse"]);
      const entry = new URL("../../../cli/src/index.ts", import.meta.url).pathname;
      /** `cld pulse access …` with a personal API key of this person. */
      const cldOf = async (person: Person) => {
        const { token } = await world.signIn(await world.addAccount("owner", { person, base }), person);
        return async (...args: string[]) => {
          const child = Bun.spawn({
            cmd: [
              ...[process.execPath, "run", entry, "--server", `http://127.0.0.1:${server.port}`, "--token", token!],
              ...["pulse", "access", ...args],
            ],
            cwd: home,
            env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          });
          const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
          return { code, out, err };
        };
      };
      const [asAnna, asBea] = [await cldOf(anna), await cldOf(bea)];
      const grant = (by: typeof asAnna, id: string) => by("grant", base.shortId, "--service-account", id, "--permission", "write");

      const [foreign, unknown] = await Promise.all([grant(asBea, account.id), grant(asBea, crypto.randomUUID())]);
      expect(foreign).toEqual(unknown);
      expect(foreign.code).not.toBe(0);
      expect(foreign.err).toContain("Only the person who owns an account can add it");
      expect(await grant(asAnna, account.id)).toMatchObject({ code: 0, err: "" });
      expect((await asBea("list", base.shortId)).out).toMatch(/OWNER[\s\S]*Lamp script +service account +Anna +write /);

      // By the ID of a paused entry, Bea changes only its level. Anna makes it count again.
      const ofAnna = (await entries(base, bea)).find(({ principal }) => principal.userId === anna.id)!;
      expect((await change(bea, base, ofAnna.id, "write")).status).toBe(200);
      expect((await give(bea, base, { type: "group", groupId: await world.addGroup(anna) }, "admin")).status).toBe(201);
      const [paused] = await entriesOf(base, bea, account.id);
      const set = (by: typeof asAnna) => by("set", base.shortId, "--access-id", paused!.id, "--permission", "read");
      expect(await set(asBea)).toMatchObject({ code: 0, out: expect.stringContaining("still paused") });
      expect(await entriesOf(base, bea, account.id)).toMatchObject([{ permission: "read", atRest: true }]);
      expect(await set(asAnna)).toMatchObject({ code: 0, out: expect.stringContaining("Granted read") });
      expect((await entriesOf(base, bea, account.id))[0]?.atRest).toBeUndefined();

      // The ID of the account in capital letters names the same entry, also to change and to remove it.
      const capitals = ["--service-account", account.id.toUpperCase()];
      expect(await asBea("set", base.shortId, ...capitals, "--permission", "write")).toMatchObject({ code: 0, err: "" });
      expect(await entriesOf(base, bea, account.id)).toMatchObject([{ id: paused!.id, permission: "write" }]);
      expect(await asBea("revoke", base.shortId, ...capitals, "--yes")).toMatchObject({ code: 0, err: "" });
      expect(await entriesOf(base, bea, account.id)).toEqual([]);
    } finally {
      await server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });

  test("nobody gets a second entry, also in two requests at the same moment", async () => {
    const base = await addBase(anna, "Workshop");
    const [carla, group] = [await world.addPerson("Carla"), await world.addGroup(bea)];
    const other = await addBase(anna, "Storehouse");
    const accounts = {
      own: await world.addAccount("own", { person: anna, base }),
      "of another base": await world.addAccount("of a base", { person: anna, base: other }),
      "of the organization": await world.addAccount("of the organization", { person: anna, base }),
      Code: await world.addAccount("Code", { person: anna, base }),
    };
    const principals = [
      { type: "user", userId: carla.id },
      { type: "group", groupId: group },
      { type: "authenticated" },
      { type: "public" },
      ...Object.values(accounts).map(({ id }) => ({ type: "service_account", serviceAccountId: id })),
    ];
    const mine = async (principal: object) =>
      (await entries(base, anna)).filter((entry) =>
        Object.entries(principal).every(([key, value]) => Object(entry.principal)[key] === value),
      );
    for (const principal of principals) {
      // The second request writes the IDs in capitals, as a program can.
      const capitals = Object.fromEntries(Object.entries(principal).map(([key, id]) => [key, key === "type" ? id : id.toUpperCase()]));
      const both = await Promise.all([give(anna, base, principal, "read"), give(anna, base, capitals, "read")]);
      expect({ principal, statuses: both.map(({ status }) => status).sort() }).toEqual({ principal, statuses: [201, 409] });
      for (const same of [principal, capitals]) {
        const again = await give(anna, base, same, "write");
        expect(again.status).toBe(409);
        expect(await again.json()).toMatchObject({ message: "This principal already has access to this base" });
      }
      expect(await mine(principal)).toMatchObject([{ permission: "read" }]);
    }

    // What stood twice before stays, and each row can be changed and removed alone.
    const [twin] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${carla.id}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${base.id}::uuid, ${twin!.id}::uuid)`;
    const ofCarla = { type: "user", userId: carla.id };
    expect(await mine(ofCarla)).toHaveLength(2);
    expect((await give(anna, base, ofCarla, "read")).status).toBe(409);
    expect((await take(anna, base, twin!.id)).status).toBe(200);
    expect(await mine(ofCarla)).toHaveLength(1);
    for (const entry of await mine(ofCarla)) expect((await take(anna, base, entry.id)).status).toBe(200);
    expect(await mine(ofCarla)).toHaveLength(0);
    expect((await give(anna, base, ofCarla, "read")).status).toBe(201);
  });

  test("an account of an object or a person does not keep a base manageable", async () => {
    const base = await addBase(anna, "Archive");
    const [ofAnna] = await entries(base, anna);
    const account = await world.addAccount("of a base", { person: anna, base });
    expect((await world.share(anna, base, account.id, "admin")).status).toBe(201);
    const last = await take(anna, base, ofAnna!.id);
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ code: "LAST_MANAGER" });
    const program = await world.addAccount("of the organization", { person: anna, base });
    expect((await world.share(anna, base, program.id, "admin")).status).toBe(201);
    expect((await take(anna, base, ofAnna!.id)).status).toBe(200);
  });

  test("the history of a source names the account that acted, in the language of the reader", async () => {
    const base = await addBase(anna, "Observatory");
    const history = async (source: string, locale: string) => {
      const response = await anna.api(`/bases/${base.shortId}/sources/${source}/history`, "GET", undefined, { "accept-language": locale });
      expect(response.status).toBe(200);
      return ((await response.json()) as { kind: string; actor: { kind: string; name: string } | null }[]).map(({ actor }) => actor);
    };
    const create = async (api: Person["api"], name: string) => {
      const response = await api(`/bases/${base.shortId}/sources`, "POST", { kind: "http_ingest", name });
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };
    const byAnna = await create(anna.api, "By Anna");
    expect(await history(byAnna, "en")).toEqual([{ kind: "user", name: "Anna" }]);
    const made: Record<string, string> = {};
    for (const [sort, name] of [
      ["owner", "Backup script"],
      ["own", "Sensor script"],
      ["of a base", "Import"],
      ["of the organization", `Nightly ${crypto.randomUUID()}`],
    ] as const) {
      const account = await world.addAccount(sort, { person: anna, base, name });
      if (sort !== "owner") expect((await world.share(anna, base, account.id, "write")).status).toBe(201);
      const program = await world.signIn(account, anna);
      made[sort] = await create(program.api!, `By ${name}`);
      const personal = sort === "owner" || sort === "own";
      const shown = {
        en: [{ kind: "service_account", name: personal ? `Anna via ${name}` : name }],
        de: [{ kind: "service_account", name: personal ? `Anna über ${name}` : name }],
      };
      expect(await history(made[sort]!, "en")).toEqual(shown.en);
      expect(await history(made[sort]!, "de")).toEqual(shown.de);
      const [stored] = await sql<{ actor: unknown }[]>`
        SELECT actor FROM pulse.base_activity WHERE base_id = ${base.id}::uuid AND data->>'sourceId' = ${made[sort]!}`;
      expect(stored?.actor).toEqual({ kind: "service_account", id: account.id });
      // A deleted account keeps its name.
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
      expect(await history(made[sort]!, "en")).toEqual(shown.en);
      expect(await history(made[sort]!, "de")).toEqual(shown.de);
    }
    // An older entry holds the name of that time. It is shown once Cloud knows nobody of that id.
    const old = { kind: "service_account", id: crypto.randomUUID(), name: "Old importer" };
    await sql`UPDATE pulse.base_activity SET actor = ${JSON.stringify(old)}::text::jsonb
      WHERE base_id = ${base.id}::uuid AND data->>'sourceId' = ${byAnna}`;
    expect(await history(byAnna, "en")).toEqual([{ kind: "service_account", name: "Old importer" }]);
  });
});
