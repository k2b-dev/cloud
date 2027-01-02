import { describe, expect, test } from "bun:test";
import type { CloudCliContext, CloudCliFlags } from "@k2b/cloud/cli";
import gridsCli, { GRIDS_CLI_SUMMARY, GRIDS_GROUP_SUMMARIES, gridsCommands } from "./cli";
import { GRIDS_CLI_HELP_DE } from "./cli/help-de";

type FetchCall = {
  path: string;
  init?: RequestInit;
};

const jsonResponse = (value: unknown, status = 200) => Response.json(value, { status });

const createContext = (
  args: string[],
  flags: CloudCliFlags = {},
  responses: Response[] = [],
  options: { output?: "text" | "json" | "jsonl"; defaultBase?: string } = {},
) => {
  const calls: FetchCall[] = [];
  const lines: string[] = [];
  const jsonValues: unknown[] = [];
  const tables: unknown[][] = [];
  const defaults: Record<string, string | undefined> = { "grids.base": options.defaultBase };
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "http://cloud.test", token: "token", output: options.output ?? "text" },
    getDefault: async (key) => defaults[key],
    setDefault: async (key, value) => {
      defaults[key] = value;
    },
    createApiClient: (() => {
      throw new Error("not needed");
    }) as CloudCliContext["createApiClient"],
    fetch: async (path, init) => {
      calls.push({ path, init });
      const response = responses.shift();
      if (!response) throw new Error(`Unexpected fetch: ${path}`);
      return response;
    },
    readJson: async (response) => {
      const text = await response.text();
      const value = text ? JSON.parse(text) : null;
      if (!response.ok) throw new Error(typeof value?.message === "string" ? value.message : response.statusText);
      return value;
    },
    print: (value = "") => lines.push(value),
    write: async (value) => void lines.push(value),
    error: (value) => lines.push(value),
    json: (value) => jsonValues.push(value),
    jsonLine: (value) => jsonValues.push(value),
    table: (rows) => tables.push(rows),
  };
  return { ctx, calls, defaults, lines, jsonValues, tables };
};

describe("grids CLI", () => {
  test("offers the records and base access of the new Grids and none of the old Grids' commands", async () => {
    expect(gridsCommands.map((item) => item.path.join(" ")).every((path) => /^(records|access) /.test(path))).toBe(true);
    for (const path of gridsCommands.map((item) => item.path.join(" "))) {
      const { ctx, lines } = createContext([...path.split(" "), "help"]);
      expect(await gridsCli.run(ctx)).toBe(0);
      expect(lines[0]).toStartWith(`cld grids ${path}`);
    }
    for (const old of [
      ["bases", "ls"],
      ["records", "ls", "Bookshop:Authors"],
      ["gql", "run"],
      ["workflows", "ls"],
    ]) {
      const { ctx, calls } = createContext(old);
      expect(
        await Promise.resolve(ctx)
          .then((context) => gridsCli.run(context))
          .catch(() => 1),
      ).not.toBe(0);
      expect(calls).toEqual([]);
    }
  });

  test("renders help in English and German with unchanged command syntax", async () => {
    const texts = new Set([GRIDS_CLI_SUMMARY, ...Object.values(GRIDS_GROUP_SUMMARIES)]);
    for (const item of gridsCommands) {
      texts.add(item.summary);
      if (item.description) texts.add(item.description);
      for (const spec of [...Object.values(item.args ?? {}), ...Object.values(item.flags ?? {})])
        if (spec.description) texts.add(spec.description);
    }
    expect([...texts].filter((text) => !GRIDS_CLI_HELP_DE[text])).toEqual([]);
    expect(Object.keys(GRIDS_CLI_HELP_DE).filter((text) => !texts.has(text))).toEqual([]);
    expect(gridsCli.help?.("de")).toContain(GRIDS_CLI_HELP_DE[GRIDS_CLI_SUMMARY] ?? "missing");
  });
});

describe("grids records CLI", () => {
  const v2Base = "11111111-1111-4111-8111-111111111111";
  const records = `/api/grids/bases/${v2Base}/tables/rechnungen/records`;
  const row = { id: 12, revision: 3, state: "draft", titel: "Werkstatt Mai", betrag: 12_000, positionen: [{ menge: 2 }] };
  const bodyOf = (call: FetchCall | undefined) => JSON.parse(String(call?.init?.body));

  test("lists a page with the record's own fields and says where the next page starts", async () => {
    const page = { rows: [row], total: 3, matching: 3, groups: [], titles: {}, people: {} };
    const { ctx, calls, tables, lines } = createContext(["records", "ls", v2Base, "rechnungen"], { sort: "-betrag", limit: "1" }, [
      jsonResponse(page),
    ]);
    await gridsCli.run(ctx);
    expect(calls[0]?.path).toBe(`${records}/query`);
    expect(bodyOf(calls[0])).toEqual({ sort: { field: "betrag", direction: "desc" }, limit: 1, offset: 0 });
    expect(tables).toEqual([[{ id: "12", revision: "3", titel: "Werkstatt Mai", betrag: "12000", positionen: '[{"menge":2}]' }]]);
    expect(lines).toEqual(["1 of 3 records; next page: --offset 1."]);
  });

  test("shows, creates and changes a record at its revision", async () => {
    const show = createContext(["records", "show", v2Base, "rechnungen", "12"], {}, [jsonResponse({ record: row, people: {} })]);
    await gridsCli.run(show.ctx);
    expect(show.calls[0]?.path).toBe(`${records}/12`);
    expect(show.lines).toContain("revision: 3");

    const create = createContext(["records", "create", v2Base, "rechnungen"], { body: '{"titel":"Werkstatt Mai"}' }, [
      jsonResponse({ record: { ...row, revision: 0 } }),
    ]);
    await gridsCli.run(create.ctx);
    expect([create.calls[0]?.path, create.calls[0]?.init?.method, bodyOf(create.calls[0])]).toEqual([
      records,
      "POST",
      { values: { titel: "Werkstatt Mai" } },
    ]);
    expect(create.lines).toEqual(["Created record 12 (revision 0)."]);

    const update = createContext(["records", "update", v2Base, "rechnungen", "12"], { body: '{"betrag":12500}', revision: "3" }, [
      jsonResponse({ message: "The record changed meanwhile.", code: "RECORD_CHANGED", current: row }, 409),
    ]);
    await expect(gridsCli.run(update.ctx)).rejects.toThrow("The record changed meanwhile.");
    expect([update.calls[0]?.init?.method, bodyOf(update.calls[0])]).toEqual(["PATCH", { revision: 3, values: { betrag: 12_500 } }]);

    const list = createContext(["records", "create", v2Base, "rechnungen"], { body: "[1]" }, []);
    await expect(gridsCli.run(list.ctx)).rejects.toThrow("Values must be a JSON object keyed by field name.");
    expect(list.calls).toEqual([]);
  });

  test("finalises only with --yes, at the expected number, and previews the next number", async () => {
    const unconfirmed = createContext(["records", "finalize", v2Base, "rechnungen", "12"], { revision: "3" }, []);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Pass --yes to finalise the record and lock it for good.");
    expect(unconfirmed.calls).toEqual([]);

    const next = createContext(["records", "next-number", v2Base, "rechnungen"], {}, [jsonResponse({ number: "R-0042" })]);
    await gridsCli.run(next.ctx);
    expect([next.calls[0]?.path, next.lines]).toEqual([`${records}/next-number`, ["R-0042"]]);

    const finalise = createContext(
      ["records", "finalize", v2Base, "rechnungen", "12"],
      { revision: "3", "expect-number": "R-0042", yes: true },
      [jsonResponse({ record: { ...row, revision: 4, state: "final", nummer: "R-0042" } })],
    );
    await gridsCli.run(finalise.ctx);
    expect(bodyOf(finalise.calls[0])).toEqual({ revision: 3, values: {}, options: { finalize: true, expectNumber: "R-0042" } });
    expect(finalise.lines).toEqual(["Finalised record 12 (revision 4)."]);
  });

  test("reads a record's history newest first by its cursor", async () => {
    const entry = { id: 7, at: "2026-12-03T10:00:00Z", by: { id: "account:a", name: "Anna Roth", kind: "user" }, op: "update" };
    const { ctx, calls, tables, lines } = createContext(["records", "history", v2Base, "rechnungen", "12"], { before: "9" }, [
      jsonResponse({ entries: [{ ...entry, before: {}, after: {} }], next: 7 }),
    ]);
    await gridsCli.run(ctx);
    expect(calls[0]?.path).toBe(`${records}/12/history?order=newest&limit=20&before=9`);
    expect(tables).toEqual([[{ id: 7, at: entry.at, by: "Anna Roth", op: "update" }]]);
    expect(lines).toEqual(["next page: --before 7"]);
  });
});

describe("grids access CLI", () => {
  const baseId = "11111111-1111-4111-8111-111111111111";
  const userId = "22222222-2222-4222-8222-222222222222";
  const accessId = "33333333-3333-4333-8333-333333333333";
  const base = { id: baseId, name: "Rechnungen", permission: "admin" };
  const access = `/api/grids/bases/${baseId}/access`;
  const entry = {
    id: accessId,
    principal: { type: "user", userId },
    permission: "write",
    createdAt: "2026-12-01T10:00:00Z",
    displayName: "Ada Roth",
  };

  test("lists the direct grants of a base by its ID", async () => {
    const { ctx, calls, tables } = createContext(["access", "list", baseId], {}, [jsonResponse(base), jsonResponse([entry])]);
    await gridsCli.run(ctx);
    expect(calls.map((call) => call.path)).toEqual([`/api/grids/bases/${baseId}`, access]);
    expect(tables).toHaveLength(1);
    expect(JSON.stringify(tables[0])).toContain("Ada Roth");
  });

  test("grants a level of the base's access dialog to a person named exactly", async () => {
    const people = { items: [{ kind: "user", user: { id: userId, uid: "ada", displayName: "Ada Roth" } }] };
    const { ctx, calls, lines } = createContext(["access", "grant", baseId], { user: "ada", permission: "write" }, [
      jsonResponse(base),
      jsonResponse(people),
      jsonResponse(entry),
    ]);
    await gridsCli.run(ctx);
    expect(calls[2]?.path).toBe(access);
    expect([calls[2]?.init?.method, JSON.parse(String(calls[2]?.init?.body))]).toEqual([
      "POST",
      { principal: { type: "user", userId }, permission: "write" },
    ]);
    expect(lines).toEqual([`Granted write on Rechnungen (${baseId}) to Ada Roth.`]);
  });

  test("changes a grant to Manage and revokes one only with --yes", async () => {
    const set = createContext(["access", "set", baseId], { "access-id": accessId, permission: "admin" }, [
      jsonResponse(base),
      jsonResponse([entry]),
      jsonResponse(null),
    ]);
    await gridsCli.run(set.ctx);
    expect([set.calls[2]?.path, set.calls[2]?.init?.method, JSON.parse(String(set.calls[2]?.init?.body))]).toEqual([
      `${access}/${accessId}`,
      "PATCH",
      { permission: "admin" },
    ]);

    const unconfirmed = createContext(["access", "revoke", baseId], { "access-id": accessId }, []);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Refusing to revoke access without --yes.");
    expect(unconfirmed.calls).toEqual([]);

    const revoke = createContext(["access", "revoke", baseId], { "access-id": accessId, yes: true }, [
      jsonResponse(base),
      jsonResponse(null),
    ]);
    await gridsCli.run(revoke.ctx);
    expect([revoke.calls[1]?.path, revoke.calls[1]?.init?.method]).toEqual([`${access}/${accessId}`, "DELETE"]);
    expect(revoke.lines).toEqual([`Revoked access for ${accessId} on Rechnungen (${baseId}).`]);
  });

  test("offers no public grant and no level the base does not know", async () => {
    const refused: [CloudCliFlags, string][] = [
      [{ public: true, permission: "read" }, "Unknown flag: --public"],
      [{ user: "ada", permission: "owner" }, "--permission must be one of: read, write, admin."],
    ];
    for (const [flags, message] of refused) {
      const { ctx, calls } = createContext(["access", "grant", baseId], flags, []);
      await expect(gridsCli.run(ctx)).rejects.toThrow(message);
      expect(calls).toEqual([]);
    }
  });
});
