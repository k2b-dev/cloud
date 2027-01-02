import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestAppSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "./lib/short-id";
import * as lifecycle from "./service/base-lifecycle";
import { type Ask, accountsAt, accountWorld, askWith, type Base, type Level, type Person } from "./service-accounts.test-fixture";
import { quoteIdentifier } from "./store/validation";

const suite = suiteFor("database", "clickhouse", "valkey", "nats");
setDefaultTimeout(120_000);

const event = { events: [{ kind: "backup.done" }] };

suite("Service accounts of a base and of an HTTP source", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  useRegisteredTestApp("pulse");
  const world = accountWorld();
  let anna: Person;
  let bea: Person;
  // A test runs the steps of a deletion itself. No worker does.
  const queued = spyOn(lifecycle, "submitBaseLifecycleJob").mockResolvedValue(undefined);
  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    bea = await world.addPerson("Bea");
  });
  afterAll(async () => {
    queued.mockRestore();
    await world.close();
  });

  /** A base without a store of its own, for everything but sending. */
  const controlOnly = (name: string) => world.addBase(anna, name, { clickhouse: false });
  const shareWith = async (base: Base, person: Person, permission: Level) =>
    expect(
      (await anna.api(`/bases/${base.shortId}/access`, "POST", { principal: { type: "user", userId: person.id }, permission })).status,
    ).toBe(201);
  const addSource = async (base: Base, values: { kind?: "http_ingest" | "metrics"; deleted?: boolean; shortId?: string } = {}) => {
    const { kind = "http_ingest", deleted = false, shortId = newShortId() } = values;
    await sql`INSERT INTO pulse.sources (short_id, base_id, kind, name, deleted)
      VALUES (${shortId}, ${base.id}::uuid, ${kind}::pulse.source_kind, 'Another source', ${deleted})`;
    return shortId;
  };
  const objects = (base: Base) =>
    [
      { type: "base", id: base.shortId, level: "read", higher: "admin" },
      { type: "source", id: base.source, level: "write", higher: "write" },
    ] as const;
  const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

  test("only a person who manages the base adds, changes and deletes accounts at it and at its source", async () => {
    const base = await controlOnly("Harbour");
    await shareWith(base, bea, "write");
    const stranger = await world.addPerson("Pia");
    const ofBase = await world.createAt(anna, "base", base.shortId, "admin", "Backup");
    const phone = askWith({ cookie: `pwa_session=${(await createTestAppSession(anna.id)).token}` });
    for (const { type, id, level, higher } of objects(base)) {
      const at = accountsAt(type, id);
      const made = await world.createAt(anna, type, id, level);
      const refusals = async (who: string, api: Ask, expected: number, onlyKeys = false) => {
        const answers = {
          ...(onlyKeys ? {} : { list: (await api(at)).status, change: (await api(`${at}/${made.id}`, "PATCH", { level: higher })).status }),
          add: (await api(at, "POST", { name: "Mine", level, key: null })).status,
          delete: (await api(`${at}/${made.id}`, "DELETE")).status,
        };
        expect({ type, who, answers: [...new Set(Object.values(answers))] }).toEqual({ type, who, answers: [expected] });
      };
      await refusals("somebody with Edit", bea.api, 403);
      // The routes do not say whether an object exists that somebody cannot see.
      await refusals("a stranger", stranger.api, 404);
      await refusals("an account that manages the base", ofBase.api, 403);
      // A key keeps working after the phone is removed, so adding and deleting need the web. The name and the level do not.
      await refusals("the app on a phone", phone, 403, true);
      expect((await phone(`${at}/${made.id}`, "PATCH", { name: "Renamed" })).status).toBe(200);

      const listed = (await (await anna.api(at)).json()) as { items: { id: string; name: string; level: string }[] };
      expect(listed.items.find((item) => item.id === made.id)).toMatchObject({ name: "Renamed", level });
      expect((await anna.api(`${at}/${made.id}`, "DELETE")).status).toBe(200);
      expect((await made.api("/bases")).status).toBe(401);
    }
    // A source has nothing to read or to manage for an account.
    for (const level of ["read", "admin"])
      expect((await anna.api(accountsAt("source", base.source), "POST", { name: "Reader", level, key: null })).status).toBe(400);
  });

  test("a sign-in that may read and write neither adds an account nor deletes the base", async () => {
    await withAdminOAuth(
      async ({ userId, oauthHeaders }) => {
        const base = await controlOnly("Ferry");
        await shareWith(base, { id: userId } as Person, "admin");
        const [writes, manages] = [askWith(await oauthHeaders("read write")), askWith(await oauthHeaders("read write admin"))];
        for (const { type, id, level } of objects(base))
          expect((await writes(accountsAt(type, id), "POST", { name: "Mine", level, key: null })).status).toBe(403);
        expect((await writes(`/bases/${base.shortId}`, "DELETE")).status).toBe(403);
        expect((await manages(accountsAt("source", base.source))).status).toBe(200);
        expect((await manages(`/bases/${base.shortId}`, "DELETE")).status).toBe(200);
      },
      { admin: false },
    );
  });

  test("no account is added while the base is not active, and none at a source that receives nothing", async () => {
    const base = await controlOnly("Lock");
    const fixed = await addSource(base, { shortId: "sRc27k" });
    const add = async (type: "base" | "source", id: string, level: Level) => {
      const response = await anna.api(accountsAt(type, id), "POST", { name: "Mine", level, key: null });
      return response.status;
    };
    for (const state of ["provisioning", "clearing", "failed"]) {
      await sql`UPDATE pulse.base_stores SET state = ${state} WHERE base_id = ${base.id}::uuid`;
      for (const { type, id, level } of objects(base))
        expect({ state, type, status: await add(type, id, level) }).toMatchObject({ status: 409 });
    }
    await sql`UPDATE pulse.base_stores SET state = 'active' WHERE base_id = ${base.id}::uuid`;
    expect(await add("source", fixed, "write")).toBe(201);
    // In other letters an ID is another one.
    for (const other of ["SRC27K", "src27k"]) expect(await add("source", other, "write")).toBe(404);
    for (const source of [await addSource(base, { kind: "metrics" }), await addSource(base, { deleted: true })])
      expect(await add("source", source, "write")).toBe(404);
  });

  test("the account of a source sends to this source and reads nothing, and its base changes nothing about it", async () => {
    const base = await world.addBase(anna, "Lighthouse");
    const second = await addSource(base);
    const [lamp, fog] = [
      await world.createAt(anna, "source", base.source, "write", "Lamp"),
      await world.createAt(anna, "source", second, "write", "Fog horn"),
    ];
    expect((await lamp.api("/ingest", "POST", event)).status).toBe(200);
    expect((await fog.api("/ingest", "POST", { events: [...event.events, ...event.events] })).status).toBe(200);
    const stored = await world.store.query(
      `SELECT source_id AS source, count() AS n FROM ${quoteIdentifier(base.database)}._events GROUP BY source_id ORDER BY n`,
    );
    expect(stored.map(({ source, n }) => [source === base.sourceId, Number(n)])).toEqual([
      [true, 1],
      [false, 2],
    ]);
    // It has no entry of access, and sees neither the base nor its own source.
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${lamp.id}::uuid`).toHaveLength(0);
    expect(await (await lamp.api("/bases")).json()).toEqual([]);
    for (const path of ["", "/sources", `/sources/${base.source}/history`, "/access"])
      expect({ path, status: (await lamp.api(`/bases/${base.shortId}${path}`)).status }).toEqual({ path, status: 403 });
    for (const path of [accountsAt("source", base.source), accountsAt("base", base.shortId)])
      expect((await lamp.api(path)).status).toBe(403);

    const change = async (enabled: boolean) =>
      expect((await anna.api(`/bases/${base.shortId}/sources/${base.source}`, "PATCH", { enabled })).status).toBe(200);
    await change(false);
    const refused = await lamp.api("/ingest", "POST", event);
    expect({ status: refused.status, code: await codeOf(refused) }).toEqual({ status: 409, code: "PULSE_SOURCE_DISABLED" });
    expect((await fog.api("/ingest", "POST", event)).status).toBe(200);
    await change(true);
    expect((await lamp.api("/ingest", "POST", event)).status).toBe(200);
  });

  test("with OAuth the account of a source sends only if the sign-in names a right to send", async () => {
    const base = await world.addBase(anna, "Beacon");
    const { id } = await world.createAt(anna, "source", base.source, "write");
    for (const [scopes, status] of [
      [["pulse:ingest"], 200],
      [["write"], 200],
      [["admin"], 200],
      [["read", "write"], 200],
      [["read"], 403],
      [["pulse:read"], 403],
      [["openid"], 403],
      [[], 403],
    ] as const)
      expect({ scopes, status: (await (await world.oauth(id, [...scopes]))("/ingest", "POST", event)).status }).toEqual({ scopes, status });
    // The same rights at another account do not make it an account of the source.
    const ofBase = await world.createAt(anna, "base", base.shortId, "admin", "Backup");
    for (const api of [ofBase.api, await world.oauth(ofBase.id, ["pulse:ingest", "write", "admin"])])
      expect((await api("/ingest", "POST", event)).status).toBe(403);
  });

  test("the routes of the API keys from before name the commands that took their place, in German and English", async () => {
    const base = await controlOnly("Pier");
    const { api } = await world.createAt(anna, "source", base.source, "write");
    for (const ask of [anna.api, api])
      for (const [method, path] of [
        ["GET", ""],
        ["POST", ""],
        ["DELETE", `/${crypto.randomUUID()}`],
      ] as const)
        for (const [language, word] of [
          ["en", "service accounts"],
          ["de", "Dienstkonten"],
        ] as const) {
          const response = await ask(
            `/bases/${base.shortId}/sources/${base.source}/api-keys${path}`,
            method,
            method === "POST" ? {} : undefined,
            { "accept-language": language },
          );
          expect(response.status).toBe(410);
          const { code, message } = (await response.json()) as { code: string; message: string };
          expect(code).toBe("API_KEYS_MOVED");
          for (const part of [
            word,
            "cld plugins install service-accounts",
            `cld service-accounts ls pulse.source ${base.source}`,
            "--profile",
          ])
            expect(message).toContain(part);
        }
  });

  describe("the end of a source and of a base", () => {
    const accountsLeft = async (ids: string[]) =>
      (await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts WHERE id IN ${sql(ids)} ORDER BY id`).map(({ id }) => id);

    test("a removed source ends its accounts, and those of its base stay", async () => {
      const base = await controlOnly("Dock");
      const ofSource = await world.createAt(anna, "source", base.source, "write");
      const ofBase = await world.createAt(anna, "base", base.shortId, "read", "Screen");
      expect((await anna.api(`/bases/${base.shortId}/sources/${base.source}`, "DELETE")).ok).toBe(true);
      expect(await accountsLeft([ofSource.id, ofBase.id])).toEqual([ofBase.id]);
      expect((await ofSource.api("/ingest", "POST", event)).status).toBe(401);
      expect((await ofBase.api(`/bases/${base.shortId}`)).status).toBe(200);
      expect((await anna.api(accountsAt("source", base.source))).status).toBe(404);
    });

    test("a base ends its accounts and those of all its sources when its deletion begins, and its access when it is gone", async () => {
      const base = await world.addBase(anna, "Shipyard");
      const other = await controlOnly("Museum");
      // A source that was removed before this release could keep its account.
      const removed = await addSource(base);
      const sources = [base.source, removed, ...(await Promise.all(Array.from({ length: 24 }, () => addSource(base))))];
      const made = await Promise.all(sources.map((source) => world.createAt(anna, "source", source, "write")));
      await sql`UPDATE pulse.sources SET deleted = true, enabled = false WHERE short_id = ${removed}`;
      const ofBase = await world.createAt(anna, "base", base.shortId, "write", "Import");
      expect((await world.share(anna, other, ofBase.id, "read")).status).toBe(201);
      const ids = [ofBase, ...made].map(({ id }) => id);
      const entries = await sql<{ id: string }[]>`SELECT access_id AS id FROM pulse.base_access WHERE base_id = ${base.id}::uuid`;
      expect(entries).toHaveLength(2);

      expect((await anna.api(`/bases/${base.shortId}`, "DELETE")).status).toBe(200);
      expect(await accountsLeft(ids)).toEqual([]);
      expect((await made[0]!.api("/ingest", "POST", event)).status).toBe(401);
      expect((await ofBase.api(`/bases/${other.shortId}`)).status).toBe(401);
      for (const { type, id, level } of objects(base))
        expect((await anna.api(accountsAt(type, id), "POST", { name: "Late", level, key: null })).status).toBe(404);
      // Until the data is gone, whoever manages the base can follow its deletion.
      expect((await anna.api(`/bases/${base.shortId}`)).status).toBe(200);

      const run = lifecycle.createBaseLifecycle(world.store);
      for (let step = 0; step < 100 && !(await run(base.id)).done; step++);
      expect(await sql`SELECT 1 FROM pulse.bases WHERE id = ${base.id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM auth.access WHERE id IN ${sql(entries.map(({ id }) => id))}`).toHaveLength(0);
    });

    // The row where the deletion and the new account wait for each other. Both may share the base while a source goes.
    const removals = {
      "the source": {
        at: (base: Base) => `/bases/${base.shortId}/sources/${base.source}`,
        row: (base: Base) => sql`SELECT 1 FROM pulse.sources WHERE short_id = ${base.source} FOR UPDATE`,
      },
      "the base": {
        at: (base: Base) => `/bases/${base.shortId}`,
        row: (base: Base) => sql`SELECT 1 FROM pulse.bases WHERE id = ${base.id}::uuid FOR UPDATE`,
      },
    };
    for (const [what, { at, row }] of Object.entries(removals))
      test.each([
        ["before", 404],
        ["after", 201],
      ] as const)(`a new account at the same moment leaves nothing, with the deletion of ${what} %s it`, async (order, expected) => {
        const base = await controlOnly("Jetty");
        const add = () => anna.api(accountsAt("source", base.source), "POST", { name: "Late", level: "write", key: { expiresAt: null } });
        const remove = () => anna.api(at(base), "DELETE");
        const answers = await inLockOrder((holder) => holder`${row(base)}`, order === "before" ? [remove, add] : [add, remove]);
        const [removed, added] = order === "before" ? answers : answers.toReversed();
        expect({ removed: removed!.ok, added: added!.status }).toEqual({ removed: true, added: expected });
        expect(
          await sql`SELECT 1 FROM auth.service_accounts WHERE owned_by_type = 'pulse.source' AND owned_by_id = ${base.source}`,
        ).toHaveLength(0);
      });

    // The deletion waits for the account, the change of the account for the third request, and that one for the deletion.
    // PostgreSQL looks for such a circle once, a second after a request begins to wait, and ends one of them.
    test("requests that block each other are answered with try again and save nothing", async () => {
      await withAdminOAuth(async ({ oauthHeaders }) => {
        const administrator = askWith(await oauthHeaders("read write admin"));
        const ending = (base: Base) => sql`SELECT 1 FROM pulse.bases WHERE id = ${base.id}::uuid AND deletion_started_at IS NOT NULL`;
        for (const { api = anna.api, method, at, body, code = "CONFLICT", saved } of [
          {
            method: "PATCH",
            at: (id: string) => `/bases/${id}`,
            body: { name: "Crossroads two" },
            saved: (base: Base) => sql`SELECT 1 FROM pulse.bases WHERE id = ${base.id}::uuid AND name = 'Crossroads two'`,
          },
          {
            method: "POST",
            at: (id: string) => `/bases/${id}/access`,
            body: { principal: { type: "user", userId: bea.id }, permission: "read" },
            saved: (base: Base) => sql`SELECT 1 FROM pulse.base_access JOIN auth.access ON access.id = access_id
              WHERE base_id = ${base.id}::uuid AND user_id = ${bea.id}::uuid`,
          },
          {
            api: administrator,
            method: "PUT",
            at: (id: string) => `/admin/bases/${id}/limits`,
            body: { limits: { queriesPerHour: 4321 } },
            code: "BASE_BUSY",
            saved: (base: Base) => sql`SELECT 1 FROM pulse.base_stores WHERE base_id = ${base.id}::uuid AND queries_per_hour = 4321`,
          },
          {
            api: administrator,
            method: "POST",
            at: () => "/admin/targets",
            body: (id: string) => ({ baseId: id, entry: "192.0.2.10" }),
            code: "BASE_BUSY",
            saved: (base: Base) => sql`SELECT 1 FROM pulse.base_internal_targets WHERE base_id = ${base.id}::uuid`,
          },
          {
            method: "DELETE",
            at: (id: string) => `/bases/${id}`,
            body: undefined,
            saved: ending,
          },
        ]) {
          const base = await controlOnly("Crossroads");
          const { id } = await world.createAt(anna, "base", base.shortId, "read");
          const asked: Promise<Response>[] = [];
          const allWait = async (seconds: number) => {
            const deadline = performance.now() + 10_000;
            for (;;) {
              const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND clock_timestamp() - query_start > ${`${seconds}s`}::interval
                AND (${seconds}::float8 = 0 OR wait_event <> 'advisory')`;
              if (row?.count === asked.length) return;
              if (performance.now() > deadline) throw new Error(`${row?.count} of ${asked.length} requests wait for the base`);
              await Bun.sleep(10);
            }
          };
          const holder = await sql.reserve();
          try {
            // The change of the account has asked its first question and stops here, before it holds the account.
            await holder`SELECT pg_advisory_lock(hashtextextended('auth.service_accounts.change:' || lower(${id}), 0))`;
            asked.push(anna.api(`${accountsAt("base", base.shortId)}/${id}`, "PATCH", { level: "write" }));
            await allWait(0);
            await holder`BEGIN`;
            await holder`SELECT 1 FROM pulse.bases WHERE id = ${base.id}::uuid FOR UPDATE`;
            asked.push(anna.api(`/bases/${base.shortId}`, "DELETE"));
            await allWait(0);
            asked.push(api(at(base.shortId), method, typeof body === "function" ? body(base.shortId) : body));
            await allWait(0);
            // It goes on, holds the account and waits for the base behind the other two.
            await holder`SELECT pg_advisory_unlock_all()`;
            await allWait(1.2);
          } finally {
            await holder`ROLLBACK`;
            await holder`SELECT pg_advisory_unlock_all()`;
            holder.release();
          }
          const [raised, removed, changed] = (await Promise.all(asked)) as [Response, Response, Response];
          const refused = [raised, removed, changed].filter(({ status }) => ![200, 201, 404].includes(status));
          expect({ method, refused: refused.length > 0 }).toEqual({ method, refused: true });
          for (const response of refused)
            expect({ method, status: response.status, code: await codeOf(response) }).toEqual({
              method,
              status: 409,
              code: response === changed ? code : "CONFLICT",
            });

          // Nothing was saved for a request that was refused, so a second try works.
          const ends = removed.ok || (method === "DELETE" && changed.ok);
          expect({ method, ends: (await ending(base)).length > 0 }).toEqual({ method, ends });
          expect({ method, saved: (await saved(base)).length > 0 }).toEqual({ method, saved: method === "DELETE" ? ends : changed.ok });
          const levels = await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE service_account_id = ${id}::uuid
            AND id IN (SELECT access_id FROM pulse.base_access WHERE base_id = ${base.id}::uuid)`;
          expect(levels.map(({ permission }) => permission)).toEqual(ends ? [] : [raised.ok ? "write" : "read"]);
          expect((await anna.api(`/bases/${base.shortId}`, "DELETE")).status).toBe(200);
          expect(await accountsLeft([id])).toEqual([]);
        }
      });
    });
  });
});
