import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ACCOUNT_CATEGORY_POLICY } from "../contracts/account-categories";
import adminCli from "./admin";
import type { CloudCliContext, CloudCliFlags, CloudCliTableColumn } from "./index";

type FetchCall = {
  path: string;
  init?: RequestInit;
};

const jsonResponse = (value: unknown, status = 200) => Response.json(value, { status });

const textResponse = (value: string, status = 200) => new Response(value, { status });

const createContext = (args: string[], flags: CloudCliFlags = {}, responses: Response[] = []) => {
  const calls: FetchCall[] = [];
  const lines: string[] = [];
  const tables: unknown[][] = [];
  const tableColumns: CloudCliTableColumn<Record<string, unknown>>[][] = [];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "http://cloud.test", token: "token", output: "text" },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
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
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value?.message === "string" ? value.message : response.statusText);
      return value;
    },
    print: (value = "") => lines.push(value),
    write: async (value) => void lines.push(value),
    error: (value) => lines.push(value),
    json: (value) => lines.push(JSON.stringify(value, null, 2)),
    jsonLine: (value) => lines.push(JSON.stringify(value)),
    table: (rows, columns) => {
      tables.push(rows);
      tableColumns.push(columns as CloudCliTableColumn<Record<string, unknown>>[]);
    },
  };
  return { ctx, calls, lines, tables, tableColumns };
};

describe("admin CLI", () => {
  test("account source listing is read-only and counts protected reports by source", async () => {
    const state = {
      sources: [{ id: "freeipa", maySetAdmin: true }],
      protectedReports: [{ id: "held", source: "freeipa", observedAt: "2030-01-02T03:04:05.000001Z" }],
      noneLeft: false,
      upgradePending: false,
    };
    const fixture = createContext(["accounts", "sources", "list"], {}, [jsonResponse(state)]);
    await adminCli.run(fixture.ctx);
    expect(fixture.calls).toEqual([{ path: "/api/admin/core/settings/account-sources", init: undefined }]);
    expect(fixture.tables[0]).toEqual([{ id: "freeipa", maySetAdmin: true, protected: 1 }]);
  });
  test("notification batch recipients expose outgoing mail identity and settlement status", async () => {
    const fixture = createContext(["notification-batches", "recipients", "batch"], {}, [
      jsonResponse({
        recipients: [
          {
            batchId: "batch",
            userId: "user",
            recipient: "reader@example.org",
            uid: "reader",
            displayName: "Reader",
            provider: "local",
            profile: "user",
            status: "sending",
            notificationId: "notification",
            outgoingMailId: "mail",
            outgoingMailStatus: "queued",
            attemptCount: 1,
            error: null,
          },
        ],
        pagination: { page: 1, perPage: 100, total: 1, totalPages: 1 },
      }),
    ]);
    await adminCli.run(fixture.ctx);
    expect(fixture.tables[0]?.[0]).toMatchObject({ status: "sending", mailId: "mail", mailStatus: "queued" });
    expect(fixture.tableColumns[0]?.map((column) => column.key)).toEqual(expect.arrayContaining(["mailId", "mailStatus"]));
  });

  test("Postgres output exposes scan counters and transaction ages without treating unavailable data as zero", async () => {
    const diagnostics = {
      available: true,
      schemas: 1,
      tables: 1,
      totalBytes: 1024,
      installedExtensions: 1,
      availableExtensions: 2,
      warnings: [],
      error: null,
      runtime: { deadlocks: 3, oldestTransactionSeconds: 120, oldestQuerySeconds: 5 },
      tableRows: [
        {
          schema: "app",
          name: "records",
          estimatedRows: 42,
          deadRows: 0,
          seqScans: 11,
          indexScans: 0,
          totalBytes: 1024,
          tableBytes: 512,
          indexBytes: 512,
          warnings: [],
        },
      ],
    };
    const summary = createContext(["postgres", "summary"], {}, [jsonResponse(diagnostics)]);
    await adminCli.run(summary.ctx);
    expect(summary.tables[0]?.[0]).toMatchObject({ deadlocks: 3, oldestTransaction: "2m", oldestQuery: "5s" });
    expect(summary.tableColumns[0]?.map((column) => column.key)).toEqual(
      expect.arrayContaining(["deadlocks", "oldestTransaction", "oldestQuery"]),
    );
    const tables = createContext(["postgres", "tables"], {}, [jsonResponse(diagnostics)]);
    await adminCli.run(tables.ctx);
    expect(tables.tables[0]?.[0]).toMatchObject({ table: "app.records", seqScans: 11, indexScans: 0 });
    expect(tables.tableColumns[0]?.map((column) => column.key)).toEqual(expect.arrayContaining(["seqScans", "indexScans"]));
    const unavailable = createContext(["postgres", "summary"], {}, [jsonResponse({ ...diagnostics, available: false })]);
    await adminCli.run(unavailable.ctx);
    expect(unavailable.tables[0]?.[0]).toMatchObject({ deadlocks: "-", oldestTransaction: "-", oldestQuery: "-" });
  });

  test("documentation configuration reads only its URL and writes only that setting", async () => {
    const read = createContext(["documentation", "get"], { json: true }, [jsonResponse({ url: "http://localhost:4187" })]);
    read.ctx.options.output = "json";
    await adminCli.run(read.ctx);
    expect(read.calls[0]?.path).toBe("/api/admin/core/settings/documentation");
    expect(JSON.parse(read.lines[0]!)).toEqual({ url: "http://localhost:4187" });
    const blocked = createContext(["documentation", "set"], { url: "http://localhost:4187" });
    await expect(adminCli.run(blocked.ctx)).rejects.toThrow("--yes");
    expect(blocked.calls).toHaveLength(0);
    const write = createContext(["documentation", "set"], { url: "http://localhost:4187", yes: true }, [jsonResponse({})]);
    await adminCli.run(write.ctx);
    expect(write.calls).toHaveLength(1);
    expect(write.calls[0]?.init?.method).toBe("PUT");
    expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual({ updates: { "app.documentation_url": "http://localhost:4187" } });
  });

  test("documentation failures are not reported as saved", async () => {
    const write = createContext(["documentation", "set"], { url: "javascript:alert(1)", yes: true }, [
      jsonResponse({ message: "Invalid values" }, 400),
    ]);
    await expect(adminCli.run(write.ctx)).rejects.toThrow("Invalid values");
    expect(write.lines).toHaveLength(0);
  });
  test("app sign-in configuration uses the same atomic settings path and requires confirmation", async () => {
    const config = { enabled: true, origin: "", adminPairing: false };
    const read = createContext(["app-sign-in", "config", "get"], {}, [jsonResponse(config)]);
    read.ctx.options.output = "json";
    await adminCli.run(read.ctx);
    expect(read.calls[0]?.path).toBe("/api/admin/core/settings/app-sign-in");
    expect(JSON.parse(read.lines[0]!)).toEqual(config);
    const write = createContext(["app-sign-in", "config", "set"], { config: JSON.stringify(config), yes: true }, [
      jsonResponse({ ok: true }),
    ]);
    await adminCli.run(write.ctx);
    expect(write.calls).toHaveLength(1);
    expect(write.calls[0]?.path).toBe("/api/admin/core/settings");
    expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual({
      updates: {
        "user.app_approval.enabled": true,
        "user.app_approval.origin": "",
        "user.app_approval.admin_pairing": false,
      },
    });
    const invalidFlags: CloudCliFlags[] = [{ config: JSON.stringify(config) }, { config: "{}", yes: true }];
    for (const flags of invalidFlags) {
      const denied = createContext(["app-sign-in", "config", "set"], flags);
      await expect(adminCli.run(denied.ctx)).rejects.toThrow();
      expect(denied.calls).toHaveLength(0);
    }
  });
  test("exports and saves the same request and notice options as Administration", async () => {
    const config = { requestsEnabled: false, actionNotice: '{% if action == "group.delete" %}Review shared folders.{% endif %}' };
    const read = createContext(["accounts", "administration", "get"], {}, [jsonResponse(config)]);
    read.ctx.options.output = "json";
    await adminCli.run(read.ctx);
    expect(read.calls[0]?.path).toBe("/api/admin/core/settings/account-administration");
    expect(JSON.parse(read.lines[0]!)).toEqual(config);
    const write = createContext(["accounts", "administration", "set"], { config: JSON.stringify(config), yes: true }, [
      jsonResponse({ ok: true }),
    ]);
    await adminCli.run(write.ctx);
    expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual({
      updates: { "user.account_requests.enabled": false, "user.action_notice": config.actionNotice },
    });
    const invalidCases: CloudCliFlags[] = [{ config: JSON.stringify(config) }, { config: "{}", yes: true }];
    for (const flags of invalidCases) {
      const denied = createContext(["accounts", "administration", "set"], flags);
      await expect(adminCli.run(denied.ctx)).rejects.toThrow();
      expect(denied.calls).toHaveLength(0);
    }
  });
  test("exports the complete account policy", async () => {
    const { ctx, calls, lines } = createContext(["accounts", "config", "get"], {}, [jsonResponse(DEFAULT_ACCOUNT_CATEGORY_POLICY)]);
    ctx.options.output = "json";
    await adminCli.run(ctx);
    expect(calls[0]?.path).toBe("/api/admin/core/settings/account-categories");
    expect(JSON.parse(lines[0]!)).toEqual(DEFAULT_ACCOUNT_CATEGORY_POLICY);
  });
  test("account policy writes require confirmation and complete valid input", async () => {
    const cases: CloudCliFlags[] = [{ config: JSON.stringify(DEFAULT_ACCOUNT_CATEGORY_POLICY) }, { config: "{}", yes: true }];
    for (const flags of cases) {
      const { ctx, calls } = createContext(["accounts", "config", "set"], flags);
      await expect(adminCli.run(ctx)).rejects.toThrow();
      expect(calls).toHaveLength(0);
    }
  });
  test("account policy uses the existing atomic settings API with no post-save request", async () => {
    const policy = structuredClone(DEFAULT_ACCOUNT_CATEGORY_POLICY);
    policy.guest.enabled = policy.freeipa.enabled = false;
    policy.login.label = "Firmenaccount";
    const { ctx, calls } = createContext(["accounts", "config", "set"], { config: JSON.stringify(policy), yes: true }, [
      new Response(null, { status: 204 }),
    ]);
    await adminCli.run(ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/admin/core/settings");
    expect(JSON.parse(String(calls[0]?.init?.body)).updates).toMatchObject({
      "user.category.login.label": "Firmenaccount",
      "user.category.freeipa.enabled": false,
      "user.category.guest.enabled": false,
    });
  });
  const linuxConfig = { enabled: true, rangeStart: 200000, rangeEnd: 299999, homeTemplate: "/home/{username}", loginShell: "/bin/bash" };

  test("exports Linux configuration without preview metadata", async () => {
    const { ctx, calls, lines } = createContext(["linux", "config", "get"], {}, [
      jsonResponse({ config: linuxConfig, items: [], nextCursor: null }),
    ]);
    ctx.options.output = "json";
    await adminCli.run(ctx);
    expect(calls[0]?.path).toBe("/api/admin/core/linux-identities");
    expect(JSON.parse(lines[0]!)).toEqual(linuxConfig);
  });

  test("preserves Linux preview pagination in JSONL", async () => {
    const page = { config: linuxConfig, items: [], nextCursor: "next" };
    const { ctx, calls, lines } = createContext(["linux", "preview"], { after: "cursor" }, [jsonResponse(page)]);
    ctx.options.output = "jsonl";
    await adminCli.run(ctx);
    expect(calls[0]?.path).toBe("/api/admin/core/linux-identities?after=cursor");
    expect(lines).toEqual([JSON.stringify(page)]);
  });

  test("passes Linux username and eligibility filters to the server", async () => {
    const { ctx, calls } = createContext(["linux", "preview"], { search: "alice", scope: "ready", after: "cursor" }, [
      jsonResponse({ items: [], nextCursor: null }),
    ]);
    await adminCli.run(ctx);
    expect(calls[0]?.path).toBe("/api/admin/core/linux-identities?after=cursor&search=alice&scope=ready");
  });

  test("requires explicit Linux configuration and range confirmation before writes", async () => {
    const cases: CloudCliFlags[] = [{ config: JSON.stringify(linuxConfig) }, { config: JSON.stringify(linuxConfig), yes: true }];
    for (const flags of cases) {
      const { ctx, calls } = createContext(["linux", "config", "set"], flags);
      await expect(adminCli.run(ctx)).rejects.toThrow();
      expect(calls).toHaveLength(0);
    }
  });

  test("saves full Linux configuration through its dedicated endpoint", async () => {
    const { ctx, calls } = createContext(
      ["linux", "config", "set"],
      { config: JSON.stringify(linuxConfig), yes: true, "range-reserved": true },
      [jsonResponse(linuxConfig)],
    );
    await adminCli.run(ctx);
    expect(calls[0]?.path).toBe("/api/admin/core/linux-identities/configuration");
    expect(calls[0]?.init?.method).toBe("PUT");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ config: linuxConfig, rangeReserved: true });
  });

  test("Linux exported unreadable metadata is read-only and replacement requires its own flag", async () => {
    for (const replace of [false, true]) {
      const { ctx, calls } = createContext(
        ["linux", "config", "set"],
        {
          config: JSON.stringify({ ...linuxConfig, unreadable: true }),
          yes: true,
          "range-reserved": true,
          ...(replace ? { "replace-unreadable": true } : {}),
        },
        [
          replace
            ? jsonResponse(linuxConfig)
            : jsonResponse({ code: "setting_unreadable", message: "Stored configuration is unreadable" }, 409),
        ],
      );
      if (replace) await adminCli.run(ctx);
      else await expect(adminCli.run(ctx)).rejects.toThrow("Stored configuration is unreadable");
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
        config: linuxConfig,
        rangeReserved: true,
        ...(replace ? { replaceUnreadable: true } : {}),
      });
    }
  });

  test("rejects invalid Linux configuration without a request", async () => {
    const { ctx, calls } = createContext(["linux", "config", "set"], {
      config: JSON.stringify({ ...linuxConfig, loginShell: "relative" }),
      yes: true,
      "range-reserved": true,
    });
    await expect(adminCli.run(ctx)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  test("reads Linux configuration from a file and rejects competing inputs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-linux-cli-"));
    const file = join(directory, "linux.json");
    try {
      await writeFile(file, JSON.stringify(linuxConfig));
      const { ctx, calls } = createContext(["linux", "config", "set"], { "config-file": file, yes: true, "range-reserved": true }, [
        jsonResponse(linuxConfig),
      ]);
      await adminCli.run(ctx);
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ config: linuxConfig, rangeReserved: true });
      const conflicting = createContext(["linux", "config", "set"], { config: "{}", "config-file": file, yes: true });
      await expect(adminCli.run(conflicting.ctx)).rejects.toThrow();
      expect(conflicting.calls).toHaveLength(0);
    } finally {
      await rm(file);
      await rm(directory, { recursive: true });
    }
  });

  test("can disable preparation without confirming an active range", async () => {
    const config = { ...linuxConfig, enabled: false };
    const { ctx, calls } = createContext(["linux", "config", "set"], { config: JSON.stringify(config), yes: true }, [jsonResponse(config)]);
    await adminCli.run(ctx);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ config, rangeReserved: false });
  });

  const legalDocuments = [
    { kind: "terms", path: "/legal/terms", mode: "local", content: "# Terms", url: "" },
    { kind: "privacy", path: "/legal/privacy", mode: "external", content: "", url: "https://example.org/privacy" },
    { kind: "imprint", path: "/impressum", mode: "local", content: "# Imprint", url: "" },
  ];

  test("lists the effective legal document sources", async () => {
    const { ctx, calls, tables } = createContext(["legal", "list"], {}, [jsonResponse({ items: legalDocuments })]);

    await adminCli.run(ctx);

    expect(calls[0]?.path).toBe("/api/admin/core/settings/legal");
    expect(tables[0]).toEqual([
      { document: "terms", source: "local", target: "/legal/terms" },
      { document: "privacy", source: "external", target: "https://example.org/privacy" },
      { document: "imprint", source: "local", target: "/impressum" },
    ]);
  });

  test("publishes legal Markdown through the atomic settings endpoint", async () => {
    const { ctx, calls, lines } = createContext(["legal", "set", "terms"], { content: "# Updated terms" }, [textResponse("", 204)]);

    await adminCli.run(ctx);

    expect(calls[0]?.path).toBe("/api/admin/core/settings");
    expect(calls[0]?.init?.method).toBe("PUT");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      updates: {
        "legal.terms.mode": "local",
        "legal.terms.content": "# Updated terms",
      },
    });
    expect(lines).toEqual(["Updated terms."]);
  });

  test("switches a legal document to an external URL", async () => {
    const { ctx, calls } = createContext(["legal", "set", "privacy"], { url: "https://example.org/privacy" }, [textResponse("", 204)]);

    await adminCli.run(ctx);

    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      updates: {
        "legal.privacy.mode": "external",
        "legal.privacy.url": "https://example.org/privacy",
      },
    });
  });

  test("guards a complete legal document reset", async () => {
    const guarded = createContext(["legal", "reset", "privacy"]);
    await expect(adminCli.run(guarded.ctx)).rejects.toThrow("without --yes");
    expect(guarded.calls).toHaveLength(0);

    const confirmed = createContext(["legal", "reset", "privacy"], { yes: true }, [textResponse("", 204)]);
    await adminCli.run(confirmed.ctx);

    expect(JSON.parse(String(confirmed.calls[0]?.init?.body))).toEqual({
      resets: ["legal.privacy.mode", "legal.privacy.content", "legal.privacy.url"],
    });
  });

  test("lists gateway routes with filters", async () => {
    const { ctx, calls, tables, tableColumns } = createContext(
      ["routes", "list"],
      { q: "api", app: "contacts", errors: true, sort: "errors" },
      [
        jsonResponse({
          generatedAt: "2026-06-29T10:00:00.000Z",
          instanceId: "gw-1",
          total: 2,
          routeCount: 1,
          items: [
            {
              prefix: "/app/contacts",
              appId: "contacts",
              count: 12,
              errors: 1,
              slow: 2,
              avgDurationMs: 18.5,
            },
          ],
        }),
      ],
    );

    await adminCli.run(ctx);

    // The default traffic window is part of the request now; route counts are
    // windowed rather than cumulative since the router booted.
    expect(calls[0]?.path).toBe("/api/gateway/routes?search=api&app=contacts&errors=true&sort=errors&range=24h");
    expect(tables[0]).toEqual([
      {
        prefix: "/app/contacts",
        app: "contacts",
        requests: 12,
        errors: 1,
        slow: 2,
        avgMs: "19ms",
      },
    ]);
    expect(tableColumns[0]?.map((column) => column.key)).toEqual(["prefix", "app", "requests", "errors", "slow", "avgMs"]);
  });

  test("reads raw Prometheus metrics", async () => {
    const { ctx, calls, lines } = createContext(["metrics", "read"], {}, [textResponse("# HELP cloud_up\ncloud_up 1\n")]);

    await adminCli.run(ctx);

    expect(calls[0]?.path).toBe("/metrics");
    expect(lines).toEqual(["# HELP cloud_up\ncloud_up 1"]);
  });

  test("creates metrics tokens with normalized expiry", async () => {
    const { ctx, calls, lines } = createContext(["metrics", "tokens", "create", "grafana"], { "expires-at": "never" }, [
      jsonResponse({
        token: "cld_metric_secret",
        credential: {
          id: "tok_1",
          name: "grafana",
          tokenPrefix: "cld_metric",
          expiresAt: null,
          lastUsedAt: null,
          createdAt: "2026-06-29T10:00:00.000Z",
        },
      }),
    ]);

    await adminCli.run(ctx);

    expect(calls[0]?.path).toBe("/api/gateway/metrics/tokens");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ name: "grafana", expiresAt: null });
    expect(lines[0]).toContain("Token: cld_metric_secret");
  });

  test("pages workflow runs and drills into one parent", async () => {
    const { ctx, calls } = createContext(
      ["workflows", "runs"],
      {
        parent: "00000000-0000-4000-8000-000000000001",
        state: "failed",
        mode: "dryRun",
        children: true,
        window: "7d",
        page: "3",
        limit: "25",
      },
      [jsonResponse({ items: [] })],
    );

    await adminCli.run(ctx);

    expect(calls[0]?.path).toBe(
      "/api/gateway/workflows/runs?parent=00000000-0000-4000-8000-000000000001&state=failed&mode=dryRun&children=true&window=7d&page=3&per_page=25",
    );
  });

  test("pages workflow finding queues", async () => {
    const effects = createContext(["workflows", "effects"], { app: "mail", page: "2", limit: "40" }, [jsonResponse({ items: [] })]);
    const events = createContext(["workflows", "events"], { app: "grids", page: "4", limit: "75" }, [jsonResponse({ items: [] })]);

    await adminCli.run(effects.ctx);
    await adminCli.run(events.ctx);

    expect(effects.calls[0]?.path).toBe("/api/gateway/workflows/effects?app=mail&page=2&limit=40");
    expect(events.calls[0]?.path).toBe("/api/gateway/workflows/events?app=grids&page=4&limit=75");
  });

  test("requires confirmation before canceling a workflow run", async () => {
    const runId = "00000000-0000-4000-8000-000000000001";
    const unconfirmed = createContext(["workflows", "cancel", runId]);
    await expect(adminCli.run(unconfirmed.ctx)).rejects.toThrow("without --yes");
    expect(unconfirmed.calls).toHaveLength(0);

    const confirmed = createContext(["workflows", "cancel", runId], { yes: true }, [jsonResponse({ canceled: true })]);
    await adminCli.run(confirmed.ctx);

    expect(confirmed.calls[0]?.path).toBe(`/api/gateway/workflows/runs/${runId}/cancel`);
    expect(confirmed.calls[0]?.init?.method).toBe("POST");
    expect(confirmed.lines).toEqual([`Cancellation requested for ${runId}.`]);
  });
});

describe("app credential administration", () => {
  const credential = {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Production",
    status: "active",
    tokenPrefix: "cld_test",
    expiresAt: null,
  };
  test("creation requires confirmation and returns only the new token in text mode", async () => {
    const blocked = createContext(["app-credentials", "create", "inventory"], { name: "Production" });
    blocked.ctx.options.locale = "de-CH";
    await expect(adminCli.run(blocked.ctx)).rejects.toThrow("App-Schlüssel erstellen erfordert --yes.");
    expect(blocked.calls).toHaveLength(0);
    const write = createContext(
      ["app-credentials", "create", "inventory"],
      { name: "Production", yes: true, "expires-at": "2027-01-01T00:00:00Z" },
      [jsonResponse({ credential, token: "test-once-token" })],
    );
    await adminCli.run(write.ctx);
    expect(write.calls[0]?.path).toBe("/api/admin/identity/workloads/inventory/credentials");
    expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual({
      name: "Production",
      scopes: ["identity:invoke"],
      expiresAt: "2027-01-01T00:00:00Z",
    });
    expect(write.lines).toEqual(["test-once-token"]);
  });
  test("list preserves bounded pagination in structured output", async () => {
    const listing = { items: [credential], page: 2, perPage: 20, total: 21, hasNext: false };
    const read = createContext(["app-credentials", "list", "inventory"], { page: "2" }, [jsonResponse(listing)]);
    read.ctx.options.output = "json";
    await adminCli.run(read.ctx);
    expect(read.calls[0]?.path).toBe("/api/admin/identity/workloads/inventory/credentials?page=2&perPage=20");
    expect(JSON.parse(read.lines[0]!)).toEqual(listing);
  });
  test("enabling and disabling app workload access requires confirmation and targets the app", async () => {
    for (const action of ["enable", "disable"]) {
      const blocked = createContext(["app-credentials", action, "inventory"]);
      await expect(adminCli.run(blocked.ctx)).rejects.toThrow("requires --yes");
      expect(blocked.calls).toHaveLength(0);
      const write = createContext(["app-credentials", action, "inventory"], { yes: true }, [
        jsonResponse({ status: action === "enable" ? "active" : "disabled" }),
      ]);
      await adminCli.run(write.ctx);
      expect(write.calls[0]?.path).toBe("/api/admin/identity/workloads/inventory");
      expect(write.calls[0]?.init?.method).toBe("PATCH");
      expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual({ status: action === "enable" ? "active" : "disabled" });
    }
  });
  test("credential listings show when the app-wide workload account is disabled", async () => {
    const read = createContext(["app-credentials", "list", "inventory"], {}, [
      jsonResponse({
        items: [{ ...credential, serviceAccount: { status: "disabled" } }],
        page: 1,
        perPage: 20,
        total: 1,
        hasNext: false,
      }),
    ]);
    await adminCli.run(read.ctx);
    expect(read.tables[0]?.[0]).toMatchObject({ id: credential.id, status: "disabled" });
  });
  test("revoke targets one UUID and requires confirmation", async () => {
    const blocked = createContext(["app-credentials", "revoke", "inventory", credential.id]);
    blocked.ctx.options.locale = "de-CH";
    await expect(adminCli.run(blocked.ctx)).rejects.toThrow("App-Schlüssel widerrufen erfordert --yes.");
    expect(blocked.calls).toHaveLength(0);
    const write = createContext(["app-credentials", "revoke", "inventory", credential.id], { yes: true }, [
      jsonResponse({ revoked: true }),
    ]);
    write.ctx.options.locale = "de-CH";
    await adminCli.run(write.ctx);
    expect(write.lines).toEqual(["Schlüssel widerrufen."]);
    expect(write.calls[0]?.path).toBe(`/api/admin/identity/workloads/inventory/credentials/${credential.id}`);
    expect(write.calls[0]?.init?.method).toBe("DELETE");
  });
});

describe("Assistant quota administration", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const requestId = "00000000-0000-4000-8000-000000000002";
  const config = {
    enabled: true,
    revision: 3,
    unit: "EUR",
    background: { enabled: true, warnAt: 2.5, stopAt: 5 },
    rules: [
      {
        scope: "*",
        hours: 24,
        anchor: "2026-09-14T00:00:00Z",
        grants: [
          { principal: { type: "authenticated" }, limit: 0.125001 },
          { principal: { type: "group", groupId: id }, limit: null },
        ],
      },
    ],
  };

  test("quota configuration round trips through file input with revision and unlimited grants", async () => {
    const dir = await mkdtemp(join(tmpdir(), "quota-cli-"));
    try {
      const read = createContext(["ai", "quotas", "config", "get"], {}, [jsonResponse(config)]);
      read.ctx.options.output = "json";
      await adminCli.run(read.ctx);
      const file = join(dir, "config.json");
      await writeFile(file, read.lines[0]!);
      const write = createContext(["ai", "quotas", "config", "set"], { "config-file": file, yes: true }, [
        jsonResponse({ ...config, revision: 4 }),
      ]);
      write.ctx.options.output = "jsonl";
      await adminCli.run(write.ctx);
      expect(write.calls).toHaveLength(1);
      expect(write.calls[0]?.path).toBe("/api/admin/core/ai-quotas");
      expect(write.calls[0]?.init?.method).toBe("PUT");
      expect(JSON.parse(String(write.calls[0]?.init?.body))).toEqual(config);
      expect(JSON.parse(write.lines[0]!)).toEqual({ ...config, revision: 4 });
      expect(write.lines[0]).not.toContain("\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("quota writes reject missing confirmation, malformed rules and stale revisions", async () => {
    const unconfirmed = createContext(["ai", "quotas", "config", "set"], { config: JSON.stringify(config) });
    await expect(adminCli.run(unconfirmed.ctx)).rejects.toThrow("--yes");
    expect(unconfirmed.calls).toHaveLength(0);
    const invalid = createContext(["ai", "quotas", "config", "set"], {
      config: JSON.stringify({ ...config, rules: [...config.rules, ...config.rules] }),
      yes: true,
    });
    await expect(adminCli.run(invalid.ctx)).rejects.toThrow("Duplicate quota scope");
    expect(invalid.calls).toHaveLength(0);
    const conflict = createContext(["ai", "quotas", "config", "set"], { config: JSON.stringify(config), yes: true }, [
      jsonResponse({ message: "Revision conflict" }, 409),
    ]);
    await expect(adminCli.run(conflict.ctx)).rejects.toThrow("Revision conflict");
    expect(conflict.calls).toHaveLength(1);
    expect(conflict.lines).toHaveLength(0);
  });

  test("quota discovery retains pagination and supports service account balances", async () => {
    const page = { items: [{ type: "user", id, label: "User", lastUsed: null }], page: 2, perPage: 50, total: 51 };
    const users = createContext(["ai", "quotas", "users"], { search: "A & B", page: "2" }, [jsonResponse(page)]);
    users.ctx.options.output = "json";
    await adminCli.run(users.ctx);
    expect(users.calls[0]?.path).toBe("/api/admin/core/ai-quotas/users?search=A+%26+B&page=2");
    expect(JSON.parse(users.lines[0]!)).toEqual(page);
    const models = createContext(["ai", "quotas", "models"], {}, [jsonResponse({ models: [{ id: "chat", label: "Chat" }] })]);
    await adminCli.run(models.ctx);
    expect(models.calls[0]?.path).toBe("/api/admin/core/ai-quotas/models");
    expect(models.tables[0]).toEqual([{ id: "chat", label: "Chat", pricing: "unpriced" }]);
    const balance = createContext(["ai", "quotas", "balance"], { type: "service_account", id }, [
      jsonResponse({ enabled: false, balances: [], usage: [] }),
    ]);
    await adminCli.run(balance.ctx);
    expect(balance.calls[0]?.path).toBe(`/api/admin/core/ai-quotas/balance?type=service_account&id=${id}`);
  });

  test("reset preserves explicit retry identity and rejects unsafe input before any request", async () => {
    const invalidInputs: CloudCliFlags[] = [
      { id, scope: "*", "request-id": requestId },
      { id, scope: "*", yes: true },
      { id: "bad", scope: "*", "request-id": requestId, yes: true },
    ];
    for (const flags of invalidInputs) {
      const invalid = createContext(["ai", "quotas", "reset"], flags);
      await expect(adminCli.run(invalid.ctx)).rejects.toThrow();
      expect(invalid.calls).toHaveLength(0);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const reset = createContext(["ai", "quotas", "reset"], { id, scope: "*", "request-id": requestId, yes: true }, [
        jsonResponse({ enabled: true, balances: [], usage: [] }),
      ]);
      await adminCli.run(reset.ctx);
      expect(reset.calls[0]?.path).toBe("/api/admin/core/ai-quotas/reset");
      expect(reset.calls[0]?.init?.method).toBe("POST");
      expect(JSON.parse(String(reset.calls[0]?.init?.body))).toEqual({ type: "user", id, scope: "*", requestId });
    }
  });

  test("quota API authorization errors do not become successful output", async () => {
    const read = createContext(["ai", "quotas", "config", "get"], {}, [jsonResponse({ message: "Admin required" }, 403)]);
    await expect(adminCli.run(read.ctx)).rejects.toThrow("Admin required");
    expect(read.lines).toHaveLength(0);
  });

  test("quota report exposes filtered costs and balances through the admin CLI", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const report = { items: [{ id, cost: 0.125001, balances: [{ scope: "chat", used: 0.125001, limit: 1 }] }], total: 1 };
    const result = createContext(
      ["ai", "quotas", "report"],
      {
        range: "7d",
        until: "2026-09-16T00:00:00Z",
        search: "A & B",
        model: "chat",
        status: "available",
        sort: "cost",
        direction: "asc",
        page: "2",
        identity: id,
        "identity-type": "service_account",
      },
      [jsonResponse(report)],
    );
    result.ctx.options.output = "json";
    await adminCli.run(result.ctx);
    const url = new URL(result.calls[0]!.path, "http://cloud.test");
    expect(url.pathname).toBe("/api/admin/core/ai-quotas/report");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      view: "users",
      range: "7d",
      until: "2026-09-16T00:00:00Z",
      search: "A & B",
      model: "chat",
      status: "available",
      sort: "cost",
      direction: "asc",
      page: "2",
      identity: id,
      identityType: "service_account",
    });
    expect(JSON.parse(result.lines[0]!)).toEqual(report);
    const invalid = createContext(["ai", "quotas", "report"], { until: "not-a-date" });
    await expect(adminCli.run(invalid.ctx)).rejects.toThrow();
    expect(invalid.calls).toHaveLength(0);
  });
  test("model discovery and updates preserve exact prices and row revisions", async () => {
    const previous = { inputPerMillion: 0.25, outputPerMillion: 1.5 };
    const pricing = { inputPerMillion: 0.125001, outputPerMillion: 0, cacheReadPerMillion: 0.01 };
    const model = { id: "chat", label: "Chat", pricing: previous, revision: 7 };
    const models = { models: [model] };
    const read = createContext(["ai", "models", "list"], {}, [jsonResponse(models)]);
    read.ctx.options.output = "json";
    await adminCli.run(read.ctx);
    expect(read.calls[0]?.path).toBe("/api/admin/core/ai/models");
    expect(JSON.parse(read.lines[0]!)).toEqual(models);
    for (const next of [pricing, null]) {
      const write = createContext(["ai", "models", "update", "chat"], { input: JSON.stringify({ pricing: next }), yes: true }, [
        jsonResponse(model),
        jsonResponse({ ...model, pricing: next, revision: 8 }),
      ]);
      write.ctx.options.output = "json";
      await adminCli.run(write.ctx);
      expect(write.calls.map((call) => call.path)).toEqual(["/api/admin/core/ai/models/chat", "/api/admin/core/ai/models/chat"]);
      expect(write.calls[1]?.init?.method).toBe("PATCH");
      expect(JSON.parse(String(write.calls[1]?.init?.body))).toEqual({ pricing: next, revision: 7 });
      expect(JSON.parse(write.lines[0]!)).toEqual({ ...model, pricing: next, revision: 8 });
    }
  });

  test("model price updates validate before requests and do not hide conflicts", async () => {
    for (const flags of [
      { input: '{"pricing":null}' },
      { input: '{"pricing":{"inputPerMillion":-1,"outputPerMillion":1}}', yes: true },
      { input: '{"pricing":{"inputPerMillion":1}}', yes: true },
      { input: '{"pricing":{"inputPerMillion":0.0000001,"outputPerMillion":1}}', yes: true },
    ]) {
      const invalid = createContext(["ai", "models", "update", "chat"], { ...flags, yes: flags.yes ?? false });
      await expect(adminCli.run(invalid.ctx)).rejects.toThrow();
      expect(invalid.calls).toHaveLength(0);
    }
    const conflict = createContext(["ai", "models", "update", "chat"], { input: '{"pricing":null}', yes: true }, [
      jsonResponse({ id: "chat", revision: 7 }),
      jsonResponse({ code: "conflict", message: "Model configuration changed.", current: { id: "chat", revision: 8 } }, 409),
    ]);
    await expect(adminCli.run(conflict.ctx)).rejects.toThrow("Model configuration changed.");
    expect(conflict.calls).toHaveLength(2);
    expect(conflict.lines).toHaveLength(0);
  });

  test("background status is readable and release is explicit with server failures preserved", async () => {
    const state = { used: 4.5, reserved: 0, unknown: 0, stoppedAt: "2026-09-16T00:00:00Z" };
    const status = createContext(["ai", "quotas", "background", "status"], {}, [jsonResponse(state)]);
    status.ctx.options.output = "json";
    await adminCli.run(status.ctx);
    expect(status.calls[0]?.path).toBe("/api/admin/core/ai-quotas/background");
    expect(JSON.parse(status.lines[0]!)).toEqual(state);
    const denied = createContext(["ai", "quotas", "background", "release"]);
    await expect(adminCli.run(denied.ctx)).rejects.toThrow("--yes");
    expect(denied.calls).toHaveLength(0);
    const release = createContext(["ai", "quotas", "background", "release"], { yes: true }, [jsonResponse({ ...state, stoppedAt: null })]);
    await adminCli.run(release.ctx);
    expect(release.calls[0]?.path).toBe("/api/admin/core/ai-quotas/background/release");
    expect(release.calls[0]?.init?.method).toBe("POST");
    const stillBlocked = createContext(["ai", "quotas", "background", "release"], { yes: true }, [
      jsonResponse({ message: "Costs still exceed stop amount." }, 409),
    ]);
    await expect(adminCli.run(stillBlocked.ctx)).rejects.toThrow("Costs still exceed stop amount.");
    expect(stillBlocked.lines).toHaveLength(0);
  });
});

describe("admin service-accounts", () => {
  test("cld admin agents and its commands are gone, without an alias", async () => {
    for (const args of [["agents"], ["agents", "ls"], ["agents", "create", "Release bot"], ["service-accounts", "revoke", "Release bot"]]) {
      const former = createContext(args, { yes: true, profile: "p" });
      await expect(adminCli.run(former.ctx)).rejects.toThrow();
      expect(former.calls).toHaveLength(0);
    }
  });

  const account = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Release bot",
    status: "active",
    waitsForApp: false,
    owner: { kind: "organization" },
    managedBy: null,
    createdBy: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-09-26T00:00:00.000Z",
  };
  const oauthClient = {
    id: "55555555-5555-4555-8555-555555555555",
    clientId: "bot-client",
    name: "Service account: Release bot",
    scopes: ["openid", "profile", "email", "offline_access", "read", "write"],
  };
  type Saved = Parameters<NonNullable<CloudCliContext["profiles"]>["saveClientCredentials"]>[0];
  const withProfiles = (created: ReturnType<typeof createContext>, saved: Saved[], fail = false) => {
    created.ctx.profiles = {
      saveClientCredentials: async (input) => {
        if (fail) throw new Error("disk full");
        saved.push(input);
      },
    };
    return created;
  };

  test("create provisions the account and client, hands the secret to the profile store, and never prints it", async () => {
    const saved: Saved[] = [];
    const run = withProfiles(
      createContext(["service-accounts", "create", "Release bot"], { profile: "release-bot", yes: true }, [
        jsonResponse(account, 201),
        jsonResponse({ ...oauthClient, clientSecret: "top-secret-value" }, 201),
      ]),
      saved,
    );
    await adminCli.run(run.ctx);
    expect(run.calls.map((call) => [call.init?.method, call.path])).toEqual([
      ["POST", "/api/admin/identity/service-accounts"],
      ["POST", "/api/oauth/admin/clients"],
    ]);
    expect(JSON.parse(String(run.calls[0]?.init?.body))).toEqual({ name: "Release bot" });
    expect(JSON.parse(String(run.calls[1]?.init?.body))).toMatchObject({
      serviceAccountId: account.id,
      isPublic: false,
      allowedProfiles: [],
      redirectUris: [],
      scopes: ["openid", "profile", "email", "offline_access", "read", "write", "admin"],
    });
    expect(saved).toEqual([
      {
        name: "release-bot",
        server: "http://cloud.test",
        clientId: "bot-client",
        clientSecret: "top-secret-value",
        scope: "openid profile email offline_access read write",
        fd0: undefined,
      },
    ]);
    expect(run.lines.join("\n")).toContain("release-bot");
    expect(run.lines.join("\n")).not.toContain("top-secret-value");

    const json = withProfiles(
      createContext(["service-accounts", "create", "Release bot"], { profile: "release-bot", yes: true, fd0: true }, [
        jsonResponse(account, 201),
        jsonResponse({ ...oauthClient, clientSecret: "top-secret-value" }, 201),
      ]),
      saved,
    );
    json.ctx.options.output = "json";
    await adminCli.run(json.ctx);
    expect(saved[1]?.fd0).toEqual({ name: "cloud-release-bot-oauth-client-secret" });
    expect(json.lines.join("\n")).not.toContain("top-secret-value");
    expect(JSON.parse(json.lines[0]!)).toMatchObject({
      account: { id: account.id },
      client: { clientId: "bot-client" },
      profile: { secretStorage: "fd0" },
    });
  });

  test("create refuses without --yes or a profile store and disables the account when the client or profile fails", async () => {
    const noYes = createContext(["service-accounts", "create", "Release bot"], { profile: "p" });
    await expect(adminCli.run(noYes.ctx)).rejects.toThrow("--yes");
    expect(noYes.calls).toHaveLength(0);

    const noStore = createContext(["service-accounts", "create", "Release bot"], { profile: "p", yes: true });
    await expect(adminCli.run(noStore.ctx)).rejects.toThrow("cannot store profiles for service accounts");
    expect(noStore.calls).toHaveLength(0);

    const clientFails = withProfiles(
      createContext(["service-accounts", "create", "Release bot"], { profile: "p", yes: true }, [
        jsonResponse(account, 201),
        jsonResponse({ message: "Service account is not active" }, 400),
        jsonResponse({ ...account, status: "disabled" }),
      ]),
      [],
    );
    await expect(adminCli.run(clientFails.ctx)).rejects.toThrow("the account was disabled");
    expect(clientFails.calls[2]).toMatchObject({ path: `/api/admin/identity/service-accounts/${account.id}` });
    expect(clientFails.calls[2]?.init?.method).toBe("PATCH");

    const profileFails = withProfiles(
      createContext(["service-accounts", "create", "Release bot"], { profile: "p", yes: true }, [
        jsonResponse(account, 201),
        jsonResponse({ ...oauthClient, clientSecret: "top-secret-value" }, 201),
        jsonResponse({ ...account, status: "disabled" }),
      ]),
      [],
      true,
    );
    await expect(adminCli.run(profileFails.ctx)).rejects.toThrow("was disabled");
    expect(profileFails.calls[2]?.init?.method).toBe("PATCH");
  });

  test("list, disable and rotate-secret address accounts by id or exact name", async () => {
    const page = { items: [account], page: 1, perPage: 100, total: 1, hasNext: false };
    const list = createContext(["service-accounts", "list"], { status: "active" }, [jsonResponse(page)]);
    await adminCli.run(list.ctx);
    expect(list.calls[0]?.path).toBe("/api/admin/identity/service-accounts?status=active&page=1&perPage=100");
    expect(list.tables[0]).toEqual([account]);

    const disable = createContext(["service-accounts", "disable", "release BOT"], { yes: true }, [
      jsonResponse(page),
      jsonResponse({ ...account, status: "disabled" }),
    ]);
    await adminCli.run(disable.ctx);
    expect(disable.calls[0]?.path).toBe("/api/admin/identity/service-accounts?search=release+BOT&page=1&perPage=500");
    expect(disable.calls[1]).toMatchObject({ path: `/api/admin/identity/service-accounts/${account.id}`, init: { method: "PATCH" } });
    expect(disable.tables[0]).toContainEqual({ key: "Status", value: "disabled" });

    const ambiguous = createContext(["service-accounts", "disable", "Release bot"], { yes: true }, [
      jsonResponse({ ...page, items: [account, { ...account, id: "66666666-6666-4666-8666-666666666666" }] }),
    ]);
    await expect(adminCli.run(ambiguous.ctx)).rejects.toThrow("Several service accounts match");

    const saved: Saved[] = [];
    const rotate = withProfiles(
      createContext(["service-accounts", "rotate-secret", account.id], { profile: "release-bot", yes: true }, [
        jsonResponse(account),
        jsonResponse({ clients: [oauthClient] }),
        jsonResponse({ clientSecret: "rotated-secret" }),
      ]),
      saved,
    );
    await adminCli.run(rotate.ctx);
    expect(rotate.calls.map((call) => call.path)).toEqual([
      `/api/admin/identity/service-accounts/${account.id}`,
      `/api/oauth/admin/clients?serviceAccountId=${account.id}&per_page=50`,
      `/api/oauth/admin/clients/${oauthClient.id}/regenerate-secret`,
    ]);
    expect(saved[0]).toMatchObject({ name: "release-bot", clientId: "bot-client", clientSecret: "rotated-secret" });
    expect(rotate.lines.join("\n")).not.toContain("rotated-secret");
  });
});
