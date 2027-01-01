import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { accountWorld, type Base, type Level, type Person, type Program, type Sort } from "./service-accounts.test-fixture";

const suite = suiteFor("database", "clickhouse", "valkey", "nats");
setDefaultTimeout(120_000);

suite("What service accounts reach in Pulse", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const world = accountWorld();
  const word = `Ledger${crypto.randomUUID().slice(0, 8)}`;
  let anna: Person;
  /** Home and Away get the level under test. Everybody reads Public, everybody edits Common, only Anna reaches Shut. */
  let bases: Record<"home" | "away" | "open" | "common" | "shut", Base>;

  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    const add = (name: string) => world.addBase(anna, `${name} ${word}`);
    bases = {
      home: await add("Home"),
      away: await add("Away"),
      open: await add("Public"),
      common: await add("Common"),
      shut: await add("Shut"),
    };
    for (const [base, permission] of [
      [bases.open, "read"],
      [bases.common, "write"],
    ] as const)
      expect((await anna.api(`/bases/${base.shortId}/access`, "POST", { principal: { type: "public" }, permission })).status).toBe(201);
  });
  afterAll(() => world.close());

  /** The bases that an answer gives away, by their name or by the mark in their data. */
  const named = (value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return Object.values(bases)
      .filter(({ name, mark }) => text.includes(name) || text.includes(mark))
      .map(({ name }) => name.split(" ")[0])
      .join(" ");
  };
  const ask = async (program: Program, path: string, body?: unknown) => {
    if (!program.api) return "no key";
    const response = await program.api(path, body === undefined ? "GET" : "POST", body);
    const text = await response.text();
    return response.status === 200 ? named(text) : `${response.status} ${named(text)}`.trim();
  };
  const count = async (program: Program, path: string) => {
    if (!program.api) return "no key";
    return ((await (await program.api(path)).json()) as unknown[]).length;
  };
  const run = async (program: Program, name: string, input: unknown, target?: Base) => {
    const result = await program.run("queries", name, input, target && { target: { type: "pulse.base", id: target.shortId } });
    return result.ok ? named(result.text) : `${result.status} ${named(result.text)}`.trim();
  };
  const metrics = { sql: "SELECT metric FROM series" };
  const inside = async (program: Program, base: Base) => {
    const path = `/bases/${base.shortId}`;
    return {
      base: await ask(program, path),
      sources: await ask(program, `${path}/sources`),
      history: await ask(program, `${path}/sources/${base.source}/history`),
      alerts: await ask(program, `${path}/alerts`),
      "one alert": await ask(program, `${path}/alerts/${base.alert}`),
      schema: await ask(program, `${path}/schema`),
      SQL: await ask(program, `${path}/sql`, metrics),
      "SQL limits": await ask(program, `${path}/sql/limits`),
      "base.read": await run(program, "base.read", { id: base.shortId }),
      "source.list": await run(program, "source.list", { baseId: base.shortId }),
      "source.read": await run(program, "source.read", { id: base.source }),
      "alert.list": await run(program, "alert.list", { baseId: base.shortId }),
      "alert.read": await run(program, "alert.read", { baseId: base.shortId, ruleId: base.alert }),
      "schema.read": await run(program, "schema.read", {}, base),
      "sql.run": await run(program, "sql.run", { baseId: base.shortId, ...metrics }),
    };
  };
  const lists = async (program: Program) => {
    const { home, shut } = bases;
    const foreign = { sql: `SELECT metric FROM \`${shut.database}\`.series` };
    return {
      bases: await ask(program, `/bases?q=${word}`),
      "how many bases": await count(program, `/bases?q=${word}`),
      sidebar: named(await program.nav()),
      "base.search": await run(program, "base.search", { query: word, tags: [], limit: 20 }),
      "base.list": await run(program, "base.list", { query: word }),
      "a search for the closed base": await run(program, "base.search", { query: `Shut ${word}`, tags: [], limit: 20 }),
      home: await inside(program, home),
      shut: await inside(program, shut),
      "SQL at home for a closed base": await ask(program, `/bases/${home.shortId}/sql`, foreign),
      "sql.run at home for a closed base": await run(program, "sql.run", { baseId: home.shortId, ...foreign }),
      "source of a closed base at home": await ask(program, `/bases/${home.shortId}/sources/${shut.source}/history`),
      "alert of a closed base at home": await ask(program, `/bases/${home.shortId}/alerts/${shut.alert}`),
      "who has access": await ask(program, `/bases/${home.shortId}/access`),
    };
  };

  /** What people without an entry of their own get, and what an entry at Home and Away adds. */
  const expected = (sort: Sort, level: Level | "none", scopes: string[] | null) => {
    const http = <T>(answer: T) => (sort === "Code" ? "no key" : answer);
    const reads = level !== "none";
    // An own account signs in with OAuth here, and Cloud asks every OAuth sign-in for "read" itself before SQL runs.
    const runsSql = !(sort === "own" && scopes?.includes("pulse:read"));
    const across = sort === "of a source" ? "" : reads ? "Home Away Public Common" : "Public Common";
    const base = (answer: string) => ({
      base: http(answer),
      sources: http(answer),
      history: http(answer),
      alerts: http(answer),
      "one alert": http(answer),
      schema: http(answer),
      SQL: http(runsSql ? answer : "403"),
      "SQL limits": http(answer === "403" ? "403" : ""),
      "base.read": answer,
      "source.list": answer,
      "source.read": answer,
      "alert.list": answer,
      "alert.read": answer,
      "schema.read": answer,
      "sql.run": answer,
    });
    return {
      bases: http(across),
      "how many bases": http(across ? across.split(" ").length : 0),
      sidebar: across,
      "base.search": across,
      "base.list": across,
      "a search for the closed base": "",
      home: base(reads ? "Home" : "403"),
      shut: base("403"),
      "SQL at home for a closed base": http(reads && runsSql ? "400" : "403"),
      "sql.run at home for a closed base": reads ? "400" : "403",
      "source of a closed base at home": http("404"),
      "alert of a closed base at home": http(reads ? "404" : "403"),
      "who has access": http(level === "admin" && !scopes ? "" : "403"),
    };
  };
  const highest: Partial<Record<Sort, Level[]>> = {
    own: ["read", "write"],
    "of a base": ["read", "write", "admin"],
    "of a base with the older type": ["read", "write"],
    "of an object in another app": ["read", "write"],
    "of the organization": ["read", "write", "admin"],
    Code: ["read", "write"],
  };

  for (const [sort, levels] of Object.entries(highest) as [Sort, Level[]][])
    test(`the account ${sort} reads what was shared with it and what is public, with every limit of its sign-in`, async () => {
      const person = await world.addPerson("Bea");
      const [account, entryIds] = [await world.addAccount(sort, { person: anna, base: bases.home }), [] as string[]];
      for (const level of ["none", ...levels] as const) {
        if (level === "read")
          for (const base of [bases.home, bases.away]) {
            const shared = await world.share(anna, base, account.id, "read");
            expect(shared.status).toBe(201);
            entryIds.push(((await shared.json()) as { id: string }).id);
          }
        else if (level !== "none")
          for (const [index, base] of [bases.home, bases.away].entries()) {
            // The account of a base manages only this base.
            const permission = sort === "of a base" && index === 1 ? "write" : level;
            const raised = await anna.api(`/bases/${base.shortId}/access/${entryIds[index]}`, "PATCH", { permission });
            expect(raised.status).toBe(200);
          }
        for (const scopes of [null, ["read"], ["pulse:read"]])
          expect({ level, scopes, ...(await lists(await world.signIn(account, person, scopes))) }).toEqual({
            level,
            scopes,
            ...expected(sort, level, scopes),
          });
        // A sign-in that says nothing about reading reads nothing, whatever the account may do.
        expect((await lists(await world.signIn(account, person, ["openid"]))).sidebar).toBe("");
      }
      const program = await world.signIn(account, person);
      for (const [index, base] of [bases.home, bases.away].entries())
        expect((await anna.api(`/bases/${base.shortId}/access/${entryIds[index]}`, "DELETE")).status).toBe(200);
      // The next request of a program that is still signed in gets no more than before the share.
      expect(await lists(program)).toEqual(expected(sort, "none", null));
    });

  test("a program with all rights of a person reads what this person reads", async () => {
    const [bea, account] = [await world.addPerson("Bea"), await world.addAccount("owner", { person: anna, base: bases.home })];
    const all = "Home Away Public Common Shut";
    for (const scopes of [null, ["read"], ["pulse:read"]]) {
      const program = await world.signIn(account, anna, scopes);
      expect((await lists(program)).bases).toBe(all);
      // Only the limits name neither the base nor its data.
      const { "SQL limits": limits, ...answers } = await inside(program, bases.shut);
      expect({ limits, answers: [...new Set(Object.values(answers))] }).toEqual({ limits: "", answers: ["Shut"] });
    }
    const ofBea = await world.addAccount("owner", { person: bea, base: bases.home });
    expect(await lists(await world.signIn(ofBea, bea))).toEqual(expected("owner", "none", null));
  });

  test("the account of a source sends to its source and reads nothing, also when a base was shared with it", async () => {
    const account = await world.addAccount("of a source", { person: anna, base: bases.home });
    const nothing = expected("of a source", "none", null);
    expect(await lists(await world.signIn(account, anna))).toEqual(nothing);
    for (const base of [bases.home, bases.away]) expect((await world.share(anna, base, account.id, "write")).status).toBe(201);
    for (const scopes of [null, ["read"], ["pulse:read"], ["admin"], ["pulse:ingest", "write"], ["pulse:ingest", "read", "write"]])
      expect({ scopes, ...(await lists(await world.signIn(account, anna, scopes))) }).toEqual({ scopes, ...nothing });
    const program = await world.signIn(account, anna, ["pulse:ingest", "write"]);
    const send = () => program.api!("/ingest", "POST", { events: [{ kind: "backup.done" }] });
    expect((await send()).status).toBe(200);
    expect((await program.api!(`/bases/${bases.home.shortId}/sources/${bases.home.source}/ingest`, "POST", { events: [] })).status).toBe(
      403,
    );
    const update = (enabled: boolean) => anna.api(`/bases/${bases.home.shortId}/sources/${bases.home.source}`, "PATCH", { enabled });
    expect((await update(false)).status).toBe(200);
    expect((await send()).status).toBe(409);
    expect((await update(true)).status).toBe(200);
    expect((await send()).status).toBe(200);
    // Every other account has no source to send to.
    for (const sort of ["owner", "own", "of a base", "of an object in another app", "of the organization"] as const) {
      const other = await world.signIn(await world.addAccount(sort, { person: anna, base: bases.home }), anna, ["pulse:ingest", "write"]);
      expect((await other.api!("/ingest", "POST", { events: [{ kind: "backup.done" }] })).status).toBe(403);
    }
  });

  test("the account with which an app signs in gets nothing through a share and sees only what is public", async () => {
    const account = await world.addAccount("of an app", { person: anna, base: bases.home });
    expect((await world.share(anna, bases.home, account.id, "read")).status).toBe(403);
    // An entry from before this rule counts for nothing either.
    const [entry] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${bases.home.id}::uuid, ${entry!.id}::uuid)`;
    for (const scopes of [["read"], ["pulse:read"], ["read", "write", "admin"]])
      expect(await lists(await world.signIn(account, anna, scopes))).toEqual(expected("of an app", "none", scopes));
    const shown = (await (await anna.api(`/bases/${bases.home.shortId}/access`)).json()) as { id: string; atRest?: true }[];
    expect(shown.find(({ id }) => id === entry!.id)?.atRest).toBe(true);
  });

  /** The status of each change that an account tries at a base, the weakest right first. Nothing is changed when it is refused. */
  const changes = async (program: Program, base: Base) => {
    const target = { type: "pulse.base", id: base.shortId };
    const rule = {
      name: `Rule ${crypto.randomUUID()}`,
      sql: "SELECT 1 AS value",
      params: {},
      comparison: "above",
      warn: 1,
      critical: null,
    };
    const alert = { ...rule, minDurationSeconds: 0, intervalSeconds: 300 };
    const expectedUpdatedAt = async () => ((await (await anna.api(`/bases/${base.shortId}`)).json()) as { updatedAt: string }).updatedAt;
    const http = async (path: string, method: string, body?: unknown) =>
      program.api ? (await program.api(`/bases/${base.shortId}${path}`, method, body)).status : "no key";
    return {
      "save an alert rule": (await program.run("actions", "alert.save", alert, { target })).status,
      "create a source": (await program.run("actions", "source.create", { kind: "http_ingest", name: "Made by a program" }, { target }))
        .status,
      "rename the base": await http("", "PATCH", { name: base.name }),
      "share the base": await http("/access", "POST", { principal: { type: "authenticated" }, permission: "read" }),
      "delete the base": await program.review("base.delete", { expectedUpdatedAt: await expectedUpdatedAt() }, target),
    };
  };
  const refused = {
    "save an alert rule": 403,
    "create a source": 403,
    "rename the base": 403,
    "share the base": 403,
    "delete the base": 403,
  };
  test("a change needs the level at the base and the limit of the sign-in", async () => {
    const base = await world.addBase(anna, `Workshop ${word}`);
    for (const sort of [
      "own",
      "of a base",
      "of a base with the older type",
      "of an object in another app",
      "of the organization",
      "Code",
    ] as const) {
      const http = (status: number) => (sort === "Code" ? "no key" : status);
      const none = { ...refused, "rename the base": http(403), "share the base": http(403) };
      const edits = { ...none, "save an alert rule": 200, "create a source": 200 };
      const manages = { ...edits, "rename the base": 200, "share the base": 201, "delete the base": 200 };
      const account = await world.addAccount(sort, { person: anna, base });
      expect(await changes(await world.signIn(account, anna), base)).toEqual(none);
      const shared = (await (await world.share(anna, base, account.id, "read")).json()) as { id: string };
      expect(await changes(await world.signIn(account, anna), base)).toEqual(none);
      const raise = (permission: Level) => anna.api(`/bases/${base.shortId}/access/${shared.id}`, "PATCH", { permission });
      expect((await raise("write")).status).toBe(200);
      expect(await changes(await world.signIn(account, anna), base)).toEqual(edits);
      for (const scopes of [["read"], ["pulse:read"]]) expect(await changes(await world.signIn(account, anna, scopes), base)).toEqual(none);
      if (sort === "own" || sort === "Code" || sort === "of an object in another app" || sort === "of a base with the older type") {
        // An account of a person with rights of its own and Code never manage a base. The account of an object manages only this object.
        expect((await raise("admin")).status).toBe(sort === "own" || sort === "Code" ? 400 : 403);
        expect(await changes(await world.signIn(account, anna), base)).toEqual(edits);
      } else {
        expect((await raise("admin")).status).toBe(200);
        // A sign-in that only reads and writes neither shares nor deletes, although the account manages the base.
        for (const scopes of [["read", "write"], ["pulse:write"]])
          expect(await changes(await world.signIn(account, anna, scopes), base)).toEqual(edits);
        expect(await changes(await world.signIn(account, anna), base)).toEqual(manages);
        for (const row of (await (await anna.api(`/bases/${base.shortId}/access`)).json()) as { id: string; principal: { type: string } }[])
          if (row.principal.type === "authenticated") await anna.api(`/bases/${base.shortId}/access/${row.id}`, "DELETE");
      }
      expect((await anna.api(`/bases/${base.shortId}/access/${shared.id}`, "DELETE")).status).toBe(200);
    }
    // The account of one base manages no other base.
    const elsewhere = await world.addAccount("of a base", { person: anna, base });
    expect((await world.share(anna, bases.away, elsewhere.id, "admin")).status).toBe(403);
  });

  test("what everybody may edit is only readable for accounts that belong to somebody or something", async () => {
    for (const [sort, status] of [
      ["own", 403],
      ["of a base", 403],
      ["of an object in another app", 403],
      ["Code", 403],
      ["of the organization", 200],
    ] as const) {
      const program = await world.signIn(await world.addAccount(sort, { person: anna, base: bases.home }), anna);
      const done = await changes(program, bases.common);
      expect({ sort, save: done["save an alert rule"], create: done["create a source"], delete: done["delete the base"] }).toEqual({
        sort,
        save: status,
        create: status,
        delete: 403,
      });
    }
  });

  test("only a person, their programs with all rights and accounts of the organization create a base", async () => {
    for (const [sort, status] of [
      ["owner", 200],
      ["of the organization", 200],
      ["own", 403],
      ["of a base", 403],
      ["of an object in another app", 403],
      ["of a source", 403],
      ["Code", 403],
      ["of an app", 403],
    ] as const) {
      const account = await world.addAccount(sort, { person: anna, base: bases.home });
      const scopes = sort === "of an app" ? ["read", "write", "admin"] : null;
      const program = await world.signIn(account, anna, scopes);
      expect({ sort, status: await program.review("base.create", { name: "Another base" }) }).toEqual({ sort, status });
      if (status === 403 && program.api) expect((await program.api("/bases", "POST", { name: "Another base" })).status).toBe(403);
      if (sort !== "of an app")
        expect(await (await world.signIn(account, anna, ["read"])).review("base.create", { name: "Another base" })).toBe(403);
    }
  });
});
