import { describe, expect, test } from "bun:test";
import { serviceAccountOwnerWord } from "../access/service-account-facts";
import type { AccessEntry, Principal } from "../contracts";
import { createAccessCommands, resolveAccessPrincipal } from "./access";
import { type CloudCliContext, type CloudCliFlags, type CloudCliOutputMode, defineCliCommands } from "./index";

const userId = "11111111-1111-4111-8111-111111111111";
const accessId = "22222222-2222-4222-8222-222222222222";

const userEntry = (permission: AccessEntry["permission"]): AccessEntry => ({
  id: accessId,
  principal: { type: "user", userId },
  permission,
  displayName: "Valentin Kolb",
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** What the access API answers when it refuses a change. */
const refusal = (code: string, status = 403) => Response.json({ code, message: "The answer of the server" }, { status });

const createContext = (
  args: string[],
  flags: CloudCliFlags,
  fetchImpl: (path: string, init?: RequestInit) => Response | Promise<Response>,
  output: CloudCliOutputMode = "text",
) => {
  const lines: string[] = [];
  const tables: Record<string, unknown>[][] = [];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "http://example.test", token: "token", output },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: (() => {
      throw new Error("not needed");
    }) as CloudCliContext["createApiClient"],
    fetch: async (path, init) => fetchImpl(String(path), init),
    readJson: async (response) => {
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return response.json();
    },
    print: (value = "") => lines.push(value),
    write: async (value) => void lines.push(value),
    error: (value) => lines.push(value),
    json: (value) => lines.push(JSON.stringify(value, null, 2)),
    jsonLine: (value) => lines.push(JSON.stringify(value)),
    table: (rows) => void tables.push(rows),
  };
  return { ctx, lines, tables };
};

const serviceAccountEntry = (
  id: string,
  displayName: string,
  permission: AccessEntry["permission"],
  serviceAccountOwner?: AccessEntry["serviceAccountOwner"],
  serviceAccountAccess?: AccessEntry["serviceAccountAccess"],
): AccessEntry => ({
  id,
  principal: { type: "service_account", serviceAccountId: id },
  permission,
  displayName,
  serviceAccountOwner,
  serviceAccountAccess,
  createdAt: "2026-01-01T00:00:00.000Z",
});

const serviceAccountEntries = (): AccessEntry[] => [
  userEntry("read"),
  serviceAccountEntry("33333333-3333-4333-8333-333333333333", "Release bot", "write", "organization"),
  serviceAccountEntry("44444444-4444-4444-8444-444444444444", "CI export", "read", "organization"),
  serviceAccountEntry("55555555-5555-4555-8555-555555555555", "Roadmap API access", "write", "object"),
  serviceAccountEntry("77777777-7777-4777-8777-777777777777", "Personal CLI key", "read", "person", "owner"),
  serviceAccountEntry("66666666-6666-4666-8666-666666666666", "Unknown Service Account", "read"),
];

const tableSummary = (rows: Record<string, unknown>[] | undefined) =>
  rows?.map((row) => `${row.principal} | ${row.type} | ${row.permission}`);

const createModule = (
  state: { entries: AccessEntry[]; grants: Principal[]; updates: string[]; revokes: string[] },
  options: {
    allowAuthenticated?: boolean;
    allowServiceAccounts?: boolean;
    scopes?: readonly [string, ...string[]];
    /** Answers a grant or a change in place of the API. */
    refuse?: (change: "grant" | "update") => Response | undefined;
  } = {},
) =>
  defineCliCommands({
    name: "demo",
    summary: "Demo commands",
    commands: createAccessCommands({
      resourceLabel: "demo",
      resourceArgLabel: "demo",
      allowAuthenticated: options.allowAuthenticated,
      allowServiceAccounts: options.allowServiceAccounts,
      scopes: options.scopes,
      resolveResource: async (_ctx, args) => ({ id: args[0] ?? "default", label: args[0] ?? "default" }),
      list: async () => state.entries,
      grant: async (ctx, _resource, principal, permission, scope) => {
        const refused = options.refuse?.("grant");
        if (refused) return ctx.readJson(refused);
        state.grants.push(principal);
        const entry: AccessEntry = { ...userEntry(permission), id: "new-access", principal, ...(scope ? { scope } : {}) };
        state.entries.push(entry);
        return entry;
      },
      update: async (ctx, _resource, id, permission, scope) => {
        const refused = options.refuse?.("update");
        if (refused) return ctx.readJson(refused);
        state.updates.push(`${id}:${permission}${scope ? `:${scope}` : ""}`);
        state.entries = state.entries.map((entry) => (entry.id === id ? { ...entry, permission } : entry));
      },
      revoke: async (_ctx, _resource, id) => {
        state.revokes.push(id);
        state.entries = state.entries.filter((entry) => entry.id !== id);
      },
    }),
  });

describe("access CLI helper", () => {
  test("does not expose public grants unless the adapter allows them", async () => {
    const mod = createModule({ entries: [], grants: [], updates: [], revokes: [] });
    const { ctx, lines } = createContext(["access", "grant"], { help: true }, () => Response.json({}));

    await mod.run(ctx);

    const help = lines.join("\n");
    expect(help).toContain("--authenticated");
    expect(help).not.toContain("--public");
  });

  test("can hide unsupported authenticated-audience grants", async () => {
    const mod = createModule({ entries: [], grants: [], updates: [], revokes: [] }, { allowAuthenticated: false });
    const { ctx, lines } = createContext(["access", "grant"], { help: true }, () => Response.json({}));

    await mod.run(ctx);

    expect(lines.join("\n")).not.toContain("--authenticated");
  });

  test("set resolves a principal and updates an existing direct grant", async () => {
    const state = { entries: [userEntry("read")], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx } = createContext(["access", "set", "resource-a"], { user: "valentin.kolb", permission: "admin" }, (path) => {
      expect(path).toContain("/api/accounts/entities");
      return Response.json({
        items: [{ kind: "user", user: { id: userId, uid: "valentin.kolb", displayName: "Valentin Kolb", mail: "valentin@example.test" } }],
        pagination: { has_next: false },
      });
    });

    await mod.run(ctx);

    expect(state.grants).toEqual([]);
    expect(state.updates).toEqual([`${accessId}:admin`]);
  });

  test("emits access list output as JSONL when requested", async () => {
    const state = { entries: [userEntry("read")], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx, lines } = createContext(["access", "list", "resource-a"], {}, () => Response.json({}), "jsonl");

    await mod.run(ctx);

    expect(lines).toEqual([JSON.stringify({ resource: { id: "resource-a", label: "resource-a" }, entries: state.entries })]);
  });

  test("access list table shows the service accounts of the organization and of people and hides resource-bound ones", async () => {
    const state = { entries: serviceAccountEntries(), grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state, { allowServiceAccounts: true });
    const { ctx, tables } = createContext(["access", "list", "resource-a"], {}, () => Response.json({}));

    await mod.run(ctx);

    expect(tableSummary(tables[0])).toEqual([
      "Release bot | service account | write",
      "CI export | service account | read",
      "Personal CLI key | user-bound | read",
      "Unknown Service Account | service account | read",
      "Valentin Kolb | user | read",
    ]);
  });

  test("access list tells an account with all rights of its person from one with rights of its own", async () => {
    const entry = (
      id: number,
      name: string,
      owner: AccessEntry["serviceAccountOwner"],
      access: AccessEntry["serviceAccountAccess"] = "own",
    ) => serviceAccountEntry(`66666666-6666-4666-8666-66666666666${id}`, name, "read", owner, access);
    const entries = [
      entry(1, "A bot", "organization"),
      entry(2, "B key", "object"),
      entry(3, "C program", "person"),
      entry(4, "D personal key", "person", "owner"),
      entry(5, "E code", "code"),
    ];
    const mod = createModule({ entries, grants: [], updates: [], revokes: [] }, { allowServiceAccounts: true });
    const list = async (flags: CloudCliFlags) => {
      const { ctx, tables } = createContext(["access", "list", "resource-a"], flags, () => Response.json({}));
      await mod.run(ctx);
      return tableSummary(tables[0]);
    };
    const shown = ["C program | service account | read", "D personal key | user-bound | read", "E code | service account | read"];
    expect(await list({})).toEqual(["A bot | service account | read", ...shown]);
    expect(await list({ "include-service-accounts": true })).toEqual([
      "A bot | service account | read",
      "B key | resource-bound | read",
      ...shown,
    ]);
  });

  test("access list table includes resource-bound service accounts on request", async () => {
    const state = { entries: serviceAccountEntries(), grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state, { allowServiceAccounts: true });
    const { ctx, tables } = createContext(["access", "list", "resource-a"], { "include-service-accounts": true }, () => Response.json({}));

    await mod.run(ctx);

    expect(tableSummary(tables[0])).toEqual([
      "Release bot | service account | write",
      "Roadmap API access | resource-bound | write",
      "CI export | service account | read",
      "Personal CLI key | user-bound | read",
      "Unknown Service Account | service account | read",
      "Valentin Kolb | user | read",
    ]);
  });

  test("access list table calls an account by the word of the server, such as Agent, and keeps the sentence for Code out", async () => {
    // A shared agent owns its account. Its entry is no key of an object, so the list shows it without being asked.
    const ofAgent = { type: "core.agent", id: "desk" };
    const word = serviceAccountOwnerWord({
      kind: "resource_bound",
      owner: { kind: "resource", ref: ofAgent },
      access: "own",
      managedBy: { appId: "core", for: ofAgent },
    });
    const agent = serviceAccountEntry("33333333-3333-4333-8333-333333333333", "Front desk", "write", word, "own");
    const code = serviceAccountEntry("44444444-4444-4444-8444-444444444444", "Weekly report", "read", "code");
    const state = {
      entries: [
        { ...agent, serviceAccountDescription: "Agent", serviceAccountManagedByApp: true as const },
        { ...code, serviceAccountDescription: "Code of Weekly report" },
      ],
      grants: [] as Principal[],
      updates: [] as string[],
      revokes: [] as string[],
    };
    const mod = createModule(state, { allowServiceAccounts: true });
    const { ctx, lines, tables } = createContext(["access", "list", "resource-a"], {}, () => Response.json({}));

    await mod.run(ctx);

    expect(tableSummary(tables[0])).toEqual(["Front desk | Agent | write", "Weekly report | service account | read"]);
    // Nothing is left out.
    expect(lines).toEqual([]);
  });

  test("uuid principal refs are used directly instead of entity search", async () => {
    const state = { entries: [userEntry("read")], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx } = createContext(["access", "set", "resource-a"], { user: userId, permission: "write" }, () => {
      throw new Error("uuid refs should not call entity search");
    });

    await mod.run(ctx);

    expect(state.updates).toEqual([`${accessId}:write`]);
  });

  describe("an ID in capital letters finds the entry", () => {
    const id = "abcdef00-1111-4111-8111-abcdefabcdef";
    const recipients: [flag: string, principal: Principal][] = [
      ["user", { type: "user", userId: id }],
      ["group", { type: "group", groupId: id }],
      ["service-account", { type: "service_account", serviceAccountId: id }],
    ];
    const run = async (args: string[], flags: CloudCliFlags, principal: Principal) => {
      const entries = [{ ...userEntry("read"), principal }];
      const state = { entries, grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
      await createModule(state).run(createContext([...args, "resource-a"], flags, () => Response.json({})).ctx);
      return state;
    };

    test("set changes it and adds no second one", async () => {
      for (const [name, principal] of recipients) {
        const state = await run(["access", "set"], { [name]: id.toUpperCase(), permission: "write" }, principal);
        expect(state).toMatchObject({ updates: [`${accessId}:write`], grants: [] });
      }
    });

    test("revoke removes it", async () => {
      for (const [name, principal] of recipients) {
        const state = await run(["access", "revoke"], { [name]: id.toUpperCase(), yes: true }, principal);
        expect(state).toMatchObject({ revokes: [accessId], entries: [] });
      }
    });
  });

  test("set creates a grant when no direct grant exists", async () => {
    const state = { entries: [], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx } = createContext(["access", "set", "resource-a"], { user: "valentin.kolb", permission: "read" }, () =>
      Response.json({
        items: [{ kind: "user", user: { id: userId, uid: "valentin.kolb", displayName: "Valentin Kolb", mail: "valentin@example.test" } }],
        pagination: { has_next: false },
      }),
    );

    await mod.run(ctx);

    expect(state.grants).toEqual([{ type: "user", userId }]);
    expect(state.updates).toEqual([]);
  });

  describe("set and an entry that is paused", () => {
    const accountId = "33333333-3333-4333-8333-333333333333";
    const account = (atRest: boolean, scope?: string): AccessEntry => ({
      ...serviceAccountEntry(accountId, "Night script", "read", undefined),
      id: accessId,
      ...(atRest ? { atRest: true } : {}),
      ...(scope ? { scope } : {}),
    });
    const set = async (
      entry: AccessEntry,
      flags: CloudCliFlags,
      options: { output?: CloudCliOutputMode; locale?: string; refuse?: (change: "grant" | "update") => Response | undefined } = {},
    ) => {
      const state = { entries: [entry], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
      const { ctx, lines } = createContext(
        ["access", "set", "resource-a"],
        { permission: "write", ...flags },
        () => Response.json({}),
        options.output,
      );
      if (options.locale) ctx.options.locale = options.locale;
      await createModule(state, { scopes: ["mailbox", "assigned"], refuse: options.refuse }).run(ctx);
      return { state, lines };
    };

    test("by its account it is granted again, on the part that it covers", async () => {
      const { state, lines } = await set(account(true, "assigned"), { "service-account": accountId });
      expect(state.grants).toEqual([{ type: "service_account", serviceAccountId: accountId }]);
      expect(state.updates).toEqual([]);
      expect(state.entries.at(-1)?.scope).toBe("assigned");
      expect(lines.join("\n")).toStartWith("Granted write (assigned) on resource-a");

      const named = await set(account(true, "assigned"), { "service-account": accountId, scope: "mailbox" });
      expect(named.state.entries.at(-1)?.scope).toBe("mailbox");
    });

    test("by its ID the person who owns the account adds it again in the same way", async () => {
      const { state, lines } = await set(account(true, "assigned"), { "access-id": accessId });
      expect(state.grants).toEqual([{ type: "service_account", serviceAccountId: accountId }]);
      expect(state.updates).toEqual([]);
      expect(state.entries.at(-1)?.scope).toBe("assigned");
      expect(lines.join("\n")).toStartWith("Granted write (assigned) on resource-a");
    });

    test("by its ID somebody else changes only the level, and reads that it is still paused", async () => {
      for (const code of ["ACCOUNT_NOT_AVAILABLE", "ACCOUNT_OWNER_DOES_NOT_MANAGE"]) {
        const refuse = (change: "grant" | "update") => (change === "grant" ? refusal(code) : undefined);
        const { state, lines } = await set(account(true), { "access-id": accessId }, { refuse });
        expect(state.updates).toEqual([`${accessId}:write`]);
        expect(state.grants).toEqual([]);
        expect(lines).toEqual([
          `Updated ${accessId} to write on resource-a.`,
          expect.stringMatching(/still paused and gives no access.*`access set`/),
        ]);
        const german = await set(account(true), { "access-id": accessId }, { refuse, locale: "de" });
        expect(german.lines.at(-1)).toMatch(/^Dieser Eintrag ruht weiter und gibt keinen Zugriff\..*`access set`/);
        const json = await set(account(true), { "access-id": accessId }, { refuse, output: "json" });
        expect(JSON.parse(json.lines.join(""))).toMatchObject({ action: "updated", accessId, atRest: true });
        // Asked for the account itself, the refusal is the answer.
        await expect(set(account(true), { "service-account": accountId }, { refuse })).rejects.toThrow(/^(This|You can add your) /);
      }
      // Another failure is not taken for "still paused".
      await expect(set(account(true), { "access-id": accessId }, { refuse: () => refusal("CONFLICT", 409) })).rejects.toThrow("409");
    });

    test("an entry that belongs to an app itself is only changed, because no person can add that account", async () => {
      const ofApp: AccessEntry = { ...account(true), serviceAccountOwner: "object" };
      const { state, lines } = await set(ofApp, { "access-id": accessId });
      expect(state.grants).toEqual([]);
      expect(state.updates).toEqual([`${accessId}:write`]);
      expect(lines.at(-1)).toContain("still paused and gives no access");
    });

    test("an entry that counts is updated as before, in both forms", async () => {
      const forms: CloudCliFlags[] = [{ "service-account": accountId }, { "access-id": accessId }];
      for (const flags of forms) {
        const { state, lines } = await set(account(false), flags);
        expect(state.updates).toEqual([`${accessId}:write`]);
        expect(state.grants).toEqual([]);
        expect(lines).toHaveLength(1);
        const json = await set(account(false), flags, { output: "json" });
        expect(JSON.parse(json.lines.join(""))).toEqual({
          resource: { id: "resource-a", label: "resource-a" },
          accessId,
          permission: "write",
          action: "updated",
        });
      }
    });
  });

  test("the list says whose account it is, and which entries are paused", async () => {
    const own: AccessEntry = {
      ...serviceAccountEntry("33333333-3333-4333-8333-333333333333", "Night script", "read"),
      serviceAccountOwnerName: "Anna Example",
      atRest: true,
    };
    const listed = async (entries: AccessEntry[], output: CloudCliOutputMode = "text", locale?: string) => {
      const mod = createModule({ entries, grants: [], updates: [], revokes: [] });
      const { ctx, lines, tables } = createContext(["access", "list", "resource-a"], {}, () => Response.json({}), output);
      if (locale) ctx.options.locale = locale;
      await mod.run(ctx);
      return { lines, rows: tables[0] };
    };
    const { rows, lines } = await listed([userEntry("admin"), own]);
    expect(rows?.map(({ principal, owner, permission }) => [principal, owner, permission])).toEqual([
      ["Valentin Kolb", "", "admin"],
      ["Night script", "Anna Example", "read (paused)"],
    ]);
    expect(lines).toEqual([expect.stringMatching(/^Paused: .*belongs to a person/)]);
    expect((await listed([own], "text", "de")).lines).toEqual([expect.stringMatching(/^Ruht: .*Gehört das Dienstkonto einer Person/)]);
    expect(JSON.parse((await listed([own], "json")).lines.join("")).entries).toEqual([own]);
  });

  test("the list says how many entries it leaves out, also when it shows none", async () => {
    const ofObject = (id: string) => serviceAccountEntry(id, "Key of another object", "write", "object");
    const [first, second] = [ofObject("55555555-5555-4555-8555-555555555555"), ofObject("66666666-6666-4666-8666-666666666666")];
    const listed = async (entries: AccessEntry[], locale: string, flags: CloudCliFlags = {}, output: CloudCliOutputMode = "text") => {
      const { ctx, lines, tables } = createContext(["access", "list", "resource-a"], flags, () => Response.json({}), output);
      ctx.options.locale = locale;
      await createModule({ entries, grants: [], updates: [], revokes: [] }).run(ctx);
      return { lines, rows: tables[0]?.length ?? 0 };
    };
    for (const [entries, rows] of [
      [[userEntry("read"), first, second], 1],
      [[first, second], 0],
    ] as const) {
      expect(await listed([...entries], "en")).toEqual({
        rows,
        lines: [expect.stringMatching(/^2 entries of service accounts .* are not shown\..*`--include-service-accounts` shows them\.$/)],
      });
      expect(await listed([...entries], "de")).toEqual({
        rows,
        lines: [expect.stringMatching(/^2 Einträge von Dienstkonten.* sind nicht aufgeführt\..*`--include-service-accounts` zeigt sie\.$/)],
      });
      expect(await listed([...entries], "en", { "include-service-accounts": true })).toEqual({ rows: entries.length, lines: [] });
    }
    expect((await listed([first], "en")).lines).toEqual([expect.stringMatching(/^1 entry of a service account .* is not shown\./)]);
    expect((await listed([first], "de")).lines).toEqual([expect.stringMatching(/^1 Eintrag eines Dienstkontos.* ist nicht aufgeführt\./)]);
    expect((await listed([], "en")).lines).toEqual(["No direct grants."]);
    expect(JSON.parse((await listed([first], "en", {}, "json")).lines.join("")).entries).toEqual([first]);
  });

  describe("a refusal says what to do", () => {
    const accountId = "33333333-3333-4333-8333-333333333333";
    const grant = async (answer: Response, flags: CloudCliFlags = { "service-account": accountId }, locale = "en") => {
      const mod = createModule({ entries: [], grants: [], updates: [], revokes: [] }, { refuse: () => answer });
      const { ctx } = createContext(["access", "grant", "a"], { permission: "read", ...flags }, () =>
        Response.json({ items: [], pagination: { has_next: false } }),
      );
      ctx.options.locale = locale;
      try {
        await mod.run(ctx);
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
    };
    test.each([
      ["ACCOUNT_NOT_AVAILABLE", "Only the person who owns an account can add it", "kann nur diese Person hinzufügen"],
      ["ACCOUNT_USES_RIGHTS_OF_ITS_PERSON", "add an account that has only the access you give it", "füge ein Konto hinzu"],
      ["ACCOUNT_OWNER_DOES_NOT_MANAGE", "Ask someone who manages access here", "Bitte jemanden"],
      ["ACCOUNT_MANAGES_ONLY_ITS_OBJECT", "Choose a lower permission", "Wähle eine niedrigere Berechtigung"],
      ["ACCOUNT_ONLY_SIGNS_APP_IN", "nothing can be shared with it", "lässt sich nichts mit ihm teilen"],
    ])("%s", async (code, english, german) => {
      expect(await grant(refusal(code))).toContain(english);
      expect(await grant(refusal(code), undefined, "de")).toContain(german);
      expect(await grant(refusal(code), undefined, "de")).not.toContain("The answer of the server");
    });

    test("an account cannot manage, and every other answer stays as the server gave it", async () => {
      expect(await grant(refusal("BAD_INPUT", 400), { "service-account": accountId, permission: "admin" })).toBe(
        "This service account cannot manage access. Choose a lower permission.",
      );
      expect(await grant(refusal("BAD_INPUT", 400), { "service-account": accountId, permission: "admin" }, "de")).toContain(
        "kann den Zugriff nicht verwalten",
      );
      const toPerson = await grant(refusal("BAD_INPUT", 400), { user: userId, permission: "admin" });
      expect(toPerson).toContain("400");
      expect(toPerson).toContain("The answer of the server");
      expect(await grant(new Response("Bad gateway", { status: 502 }))).toBe("502 Bad gateway");
    });

    test("a name that finds nothing points to the list of the own accounts and to the entry", async () => {
      expect(await grant(refusal("unused"), { "service-account": "Night" })).toMatch(
        /no service account called "Night".*`cld account service-accounts list`.*--access-id/,
      );
      expect(await grant(refusal("unused"), { "service-account": "Night" }, "de")).toContain("kein Dienstkonto mit dem Namen „Night“");
    });
  });

  test("a resource with scopes grants, moves, and lists grants on part of it", async () => {
    const state = { entries: [] as AccessEntry[], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state, { scopes: ["mailbox", "assigned"] });
    const grant = createContext(["access", "grant", "resource-a"], { user: userId, permission: "read", scope: "assigned" }, () =>
      Response.json({}),
    );
    await mod.run(grant.ctx);
    expect(state.entries.map((entry) => entry.scope)).toEqual(["assigned"]);
    expect(grant.lines).toEqual(["Granted read (assigned) on resource-a to Valentin Kolb."]);

    const list = createContext(["access", "list", "resource-a"], {}, () => Response.json({}));
    state.entries.push({ ...userEntry("admin"), id: "owner", principal: { type: "user", userId: accessId }, displayName: "Owner" });
    await mod.run(list.ctx);
    expect(list.tables[0]?.map((row) => `${row.principal} | ${row.permission} | ${row.scope}`)).toEqual([
      "Owner | admin | mailbox",
      "Valentin Kolb | read | assigned",
    ]);

    // Without --scope a change keeps the grant's scope; the adapter decides what that means.
    const keep = createContext(["access", "set", "resource-a"], { "access-id": "new-access", permission: "write" }, () =>
      Response.json({}),
    );
    await mod.run(keep.ctx);
    const move = createContext(["access", "set", "resource-a"], { "access-id": "new-access", permission: "read", scope: "mailbox" }, () =>
      Response.json({}),
    );
    await mod.run(move.ctx);
    expect(state.updates).toEqual(["new-access:write", "new-access:read:mailbox"]);

    const invalid = createContext(["access", "grant", "resource-a"], { user: userId, permission: "read", scope: "folder" }, () =>
      Response.json({}),
    );
    await expect(mod.run(invalid.ctx)).rejects.toThrow("Scope must be one of: mailbox, assigned.");
  });

  test("a resource without scopes offers no --scope flag and lists no scope", async () => {
    const mod = createModule({ entries: [userEntry("read")], grants: [], updates: [], revokes: [] });
    const { ctx, lines } = createContext(["access", "grant"], { help: true }, () => Response.json({}));
    await mod.run(ctx);
    expect(lines.join("\n")).not.toContain("--scope");

    const list = createContext(["access", "list", "resource-a"], {}, () => Response.json({}));
    await mod.run(list.ctx);
    expect(list.tables[0]?.map((row) => Object.keys(row))).toEqual([["accessId", "principal", "type", "permission", "createdAt"]]);
  });

  test("revoke requires explicit confirmation", async () => {
    const state = { entries: [userEntry("read")], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx } = createContext(["access", "revoke", "resource-a"], { "access-id": accessId }, () => Response.json({}));

    await expect(mod.run(ctx)).rejects.toThrow("Refusing to revoke access without --yes.");
    expect(state.revokes).toEqual([]);
  });

  test("revoke rejects mixing access id and principal flags", async () => {
    const state = { entries: [userEntry("read")], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    const { ctx } = createContext(["access", "revoke", "resource-a"], { "access-id": accessId, user: userId, yes: true }, () =>
      Response.json({}),
    );

    await expect(mod.run(ctx)).rejects.toThrow("Pass either --access-id or one principal flag, not both.");
    expect(state.revokes).toEqual([]);
  });

  test("search principals respects an explicit service-account exclusion", async () => {
    const state = { entries: [], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state, { allowServiceAccounts: false });
    const { ctx } = createContext(["access", "search-principals", "svc"], { kind: "service_account" }, () => Response.json({}));

    await expect(mod.run(ctx)).rejects.toThrow("--kind must contain only: user, group.");
  });

  test("search principals includes service accounts by default", async () => {
    const state = { entries: [], grants: [] as Principal[], updates: [] as string[], revokes: [] as string[] };
    const mod = createModule(state);
    let requestedPath = "";
    const { ctx } = createContext(["access", "search-principals", "svc"], { kind: "service_account" }, (path) => {
      requestedPath = path;
      return Response.json({ items: [], pagination: { has_next: false } });
    });

    await mod.run(ctx);

    expect(requestedPath).toContain("kinds=service_account");
  });
});

test("human access lists localize missing principals without changing structured identities", async () => {
  const entry: AccessEntry = { ...userEntry("read"), displayName: undefined };
  const state = { entries: [entry], grants: [], updates: [], revokes: [] };
  const mod = createModule(state);
  const { ctx, tables } = createContext(["access", "list"], {}, () => Response.json({}));
  ctx.options.locale = "de";
  await mod.run(ctx);
  expect(tables[0]?.[0]?.principal).toBe("Unbekannte Person");
  expect(tables[0]?.[0]?.principal).not.toContain(userId);
  const json = createContext(["access", "list"], {}, () => Response.json({}), "json");
  await mod.run(json.ctx);
  expect(JSON.parse(json.lines[0]!).entries[0].principal.userId).toBe(userId);
});

test("a Code handle is resolved only in the supplied target and becomes a UUID principal", async () => {
  const calls: string[] = [];
  const ctx = {
    fetch: async (path: string) => {
      calls.push(path);
      return Response.json({
        items: [
          {
            kind: "service_account",
            serviceAccount: {
              id: "22222222-2222-4222-8222-222222222222",
              name: "Code von Werkstatt",
              serviceAccountOwner: "code",
              handle: "code-7k2q9m4xwt",
              status: "active",
            },
          },
        ],
        pagination: { hasNext: false },
      });
    },
    readJson: async (response: Response) => response.json(),
  } as unknown as CloudCliContext;
  const principal = await resolveAccessPrincipal(
    ctx,
    { serviceAccount: "code-7k2q9m4xwt" },
    { target: { type: "spaces.space", id: "space-1" } },
  );
  expect(principal).toEqual({ type: "service_account", serviceAccountId: "22222222-2222-4222-8222-222222222222" });
  const query = new URL(calls[0]!, "https://fixture.test").searchParams;
  expect(query.get("search")).toBe("code-7k2q9m4xwt");
  expect(query.get("target_type")).toBe("spaces.space");
  expect(query.get("target_id")).toBe("space-1");
});

for (const reason of ["no target", "empty target-scoped result (not a manager, missing, deleted or filtered account)"]) {
  test(`a Code handle refuses ${reason} with the surface's non-disclosing message`, async () => {
    let lookups = 0;
    const ctx = {
      options: { locale: "de" },
      fetch: async (path: string) => {
        lookups++;
        const query = new URL(path, "https://fixture.test").searchParams;
        expect(query.get("target_type")).toBe("spaces.space");
        expect(query.get("target_id")).toBe("space-1");
        return Response.json({ items: [], pagination: { hasNext: false } });
      },
      readJson: async (response: Response) => response.json(),
    } as unknown as CloudCliContext;
    await expect(
      resolveAccessPrincipal(
        ctx,
        { serviceAccount: "code-7k2q9m4xwt" },
        reason === "no target" ? {} : { target: { type: "spaces.space", id: "space-1" } },
      ),
    ).rejects.toThrow("Kein Dienstkonto mit dieser Kennung gefunden oder keine Berechtigung, es hier hinzuzufügen.");
    expect(lookups).toBe(reason === "no target" ? 0 : 1);
  });
}

test("group display labels resolve to the same UUID as their stable identifiers", async () => {
  const groupId = "99999999-9999-4999-8999-999999999999";
  const item = { kind: "group", group: { id: groupId, provider: "local", name: "bro-leitung", label: "büro Leitung", description: null } };
  for (const ref of [item.group.name, item.group.label]) {
    const { ctx } = createContext([], {}, () => Response.json({ items: [item], pagination: { has_next: false } }));
    expect(await resolveAccessPrincipal(ctx, { group: ref })).toEqual({ type: "group", groupId });
  }
});
