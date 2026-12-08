import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCliContext, CloudCliFlags } from "@k2b/cloud/cli";
import gridsCli, { GRIDS_CLI_SUMMARY, GRIDS_GROUP_SUMMARIES, gridsCommands } from "./cli";
import { accessCommands } from "./cli/access";
import { baseCrudCommands } from "./cli/bases";
import { customAppCommands } from "./cli/custom-apps";
import { documentCommands, documentTemplateCommands } from "./cli/documents";
import { evidenceCommands } from "./cli/evidence";
import { formCommands } from "./cli/forms";
import { GRIDS_CLI_HELP_DE } from "./cli/help-de";
import { navigationCommands } from "./cli/navigation";
import { publishedAppCommands } from "./cli/published-apps";
import { recordDiscussionCommands } from "./cli/record-discussion";
import { recordEventCommands } from "./cli/record-events";
import { recordCommands, snapshotCommands } from "./cli/records";
import { fieldCommands, tableCommands } from "./cli/schema";
import { baseTemplateCommands } from "./cli/templates";
import { v2RecordCommands } from "./cli/v2-records";
import { formulaCommands, gqlCommands, viewCommands } from "./cli/views-gql";
import { emailTemplateCommands, workflowCommands, workflowEmailCommands, workflowRunCommands } from "./cli/workflows";
import { WORKFLOW_REVISION_HEADER } from "./workflows/contracts";

const commandGroups = [
  baseCrudCommands,
  navigationCommands,
  baseTemplateCommands,
  accessCommands,
  customAppCommands,
  gqlCommands,
  formulaCommands,
  tableCommands,
  fieldCommands,
  recordCommands,
  viewCommands,
  formCommands,
  documentTemplateCommands,
  documentCommands,
  evidenceCommands,
  snapshotCommands,
  emailTemplateCommands,
  workflowCommands,
  workflowRunCommands,
  workflowEmailCommands,
  publishedAppCommands,
  recordDiscussionCommands,
  recordEventCommands,
  v2RecordCommands,
] as const;

type FetchCall = {
  path: string;
  init?: RequestInit;
};

const baseId = "bk001A";
const tableId = "auth1A";
const fieldId = "name1A";
const recordId = "rec001";
const viewId = "view1A";
const documentTemplateId = "doc01A";
const emailTemplateId = "mail1A";
const workflowId = "wf001A";
const runId = "wrun01";
const formId = "frm01A";
const snapshotId = "snap01";
const documentId = "run01A";
const documentLinkId = "link01";
const fileId = "file01";
const accessId = "23232323-2323-4232-8232-232323232323";
const auditQuestionId = "34343434-3434-4434-8434-343434343434";
const combinedTableId = "all01A";
const sourceTableId = "src01A";
const customAppId = "app01A";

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

const base = {
  id: baseId,
  name: "Bookshop",
  description: "Books and authors",
  documentDefaults: {},
  createdBy: null,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const basePage = { items: [base], total: 1, limit: 500, offset: 0 };

/** What `GET /api/grids/resolve` returns for an address. */
const resolved = (tableValue: unknown = null, recordValue: string | null = null) => ({
  base,
  table: tableValue,
  record: recordValue ? { id: recordValue } : null,
});

const table = {
  id: tableId,
  baseId,
  name: "Authors",
  kind: "stored" as const,
  description: null,
  icon: "ti ti-table",
  columns: [],
  displayConfig: { mode: "table" },
  mutationPolicy: { mode: "all" as const },
  position: 0,
  disableDirectInsert: false,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const combinedTable = {
  ...table,
  id: combinedTableId,
  name: "All authors",
  kind: "federated" as const,
  disableDirectInsert: true,
};

const field = {
  id: fieldId,
  tableId,
  name: "Name",
  description: null,
  icon: "ti ti-text",
  type: "text",
  config: {},
  position: 0,
  required: false,
  presentable: true,
  hideInTable: false,
  defaultValue: null,
  indexed: false,
  uniqueConstraint: false,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const combinedDraftView = {
  tableId: combinedTableId,
  revision: 2,
  status: "draft" as const,
  diagnostics: [],
  createdBy: null,
  publishedBy: null,
  createdAt: "2026-07-18T08:00:00.000Z",
  updatedAt: "2026-07-18T08:05:00.000Z",
  revisionToken: "1752825900.000000",
  publishedAt: null,
  sources: [
    {
      sourceTableId: null,
      position: 0,
      authorizedAt: "2026-07-17T12:00:00.000Z",
      revokedAt: null,
    },
  ],
  mappings: [],
};

const record = {
  id: recordId,
  tableId,
  data: { [fieldId]: "Ursula K. Le Guin" },
  version: 1,
  deletedAt: null,
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const view = {
  id: viewId,
  tableId,
  name: "Recent authors",
  description: null,
  icon: "ti ti-table-star",
  source: "from table Authors",
  ui: {},
  ownerUserId: null,
  position: 0,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const form = {
  id: formId,
  tableId,
  name: "Author intake",
  config: { fields: [{ kind: "user_input", fieldId }] },
  publicToken: null,
  isActive: true,
  ownerUserId: null,
  position: 0,
  isDefault: false,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const documentTemplate = {
  id: documentTemplateId,
  tableId,
  name: "Invoice",
  description: null,
  source: "from table Authors\nselect Name\nlimit 1",
  renderer: {
    kind: "html" as const,
    body: "<p>{{ record.id }}</p>",
    numberTemplate: "{{ template.id }}-{{ document.id }}",
    filenameTemplate: "{{ document.number }}.pdf",
  },
  enabled: true,
  position: 0,
  createdBy: null,
  updatedBy: null,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const emailTemplate = {
  id: emailTemplateId,
  baseId,
  name: "Reminder",
  description: null,
  subject: "Reminder",
  html: "<p>Hello</p>",
  enabled: true,
  position: 0,
  createdBy: null,
  updatedBy: null,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const workflow = {
  id: workflowId,
  baseId,
  name: "Send reminder",
  description: null,
  source: "steps:\n  - setVariable:\n      name: ok\n      value: true",
  plan: {
    schemaVersion: 2,
    languageId: "grids",
    languageVersion: 1,
    sourceHash: "source",
    manifestHash: "manifest",
    catalogHash: "catalog",
    inputs: [],
    triggers: [],
    steps: [],
    bindings: {},
  },
  diagnostics: [],
  enabled: true,
  position: 0,
  revision: 1,
  recordEventActiveSince: null,
  ownerUserId: null,
  deletedAt: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

const document = {
  id: documentId,
  templateId: documentTemplateId,
  baseId,
  tableId,
  recordId,
  number: "INV-20260707-0001",
  filename: "invoice.pdf",
  tags: ["invoice"],
  createdBy: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  renderer: { kind: "html" as const },
  validationStatus: null,
  artifacts: [
    {
      key: "pdf",
      filename: "invoice.pdf",
      mimeType: "application/pdf",
      sizeBytes: 3,
      sha256: "a".repeat(64),
    },
  ],
};

const documentLink = {
  id: documentLinkId,
  documentId,
  baseId,
  tableId,
  recordId,
  comment: "Customer download",
  createdBy: null,
  createdAt: "2026-07-07T00:00:00.000Z",
  expiresAt: "2026-08-06T00:00:00.000Z",
  revokedAt: null,
  revokedBy: null,
  lastAccessedAt: null,
  accessCount: 0,
};

const recordSnapshot = {
  id: snapshotId,
  baseId,
  tableId,
  recordId,
  root: { record },
  graph: { records: [record] },
  createdBy: null,
  createdAt: "2026-07-07T00:00:00.000Z",
};

const gridFile = {
  id: fileId,
  recordId,
  fieldId,
  position: 0,
  filename: "cover.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  sha256: "abc123",
  createdBy: null,
  createdAt: "2026-07-07T00:00:00.000Z",
};

const accessEntry = {
  id: accessId,
  principal: { type: "user" as const, userId: "abababab-abab-4aba-8bab-abababababab" },
  permission: "read" as const,
  displayName: "Ada Lovelace",
  createdAt: "2026-07-07T00:00:00.000Z",
};

const customApp = {
  id: customAppId,
  baseId,
  name: "Public catalog",
  definition: {},
  publishedDefinition: {},
  publishedCapabilities: {},
  publishedAt: "2026-07-07T00:00:00.000Z",
  createdAt: "2026-07-07T00:00:00.000Z",
  updatedAt: "2026-07-07T00:00:00.000Z",
};

describe("grids CLI conventions", () => {
  test("bases, tables, and records use the shared verbs without aliases for the old names", () => {
    const paths = new Set(gridsCommands.map((item) => item.path.join(" ")));
    for (const resource of ["bases", "tables", "records"]) {
      for (const verb of ["ls", "show", "add", "set", "rm"]) expect(paths).toContain(`${resource} ${verb}`);
      for (const verb of ["list", "get", "create", "update", "delete"]) expect(paths).not.toContain(`${resource} ${verb}`);
    }
    expect(paths).not.toContain("list");
    for (const path of ["bases rm", "tables rm", "records rm"]) {
      expect(gridsCommands.find((item) => item.path.join(" ") === path)?.flags?.yes).toBeDefined();
    }
  });

  test("keeps the --json shapes of the renamed commands", async () => {
    const listed = createContext(["bases", "ls"], { q: "Book" }, [jsonResponse(basePage)], { output: "json" });
    await gridsCli.run(listed.ctx);
    expect(listed.calls.map((call) => call.path)).toEqual(["/api/grids/bases?q=Book&limit=100&offset=0"]);
    expect(listed.jsonValues).toEqual([
      { ...basePage, items: basePage.items.map((item) => ({ ...item, permalink: `http://cloud.test/open/grids.base/~${item.id}` })) },
    ]);

    const show = createContext(["bases", "show", baseId], {}, [jsonResponse(resolved())], { output: "json" });
    await gridsCli.run(show.ctx);
    expect(show.jsonValues).toEqual([{ ...base, permalink: `http://cloud.test/open/grids.base/~${base.id}` }]);

    const removeBase = createContext(["bases", "rm", baseId], { yes: true }, [jsonResponse(resolved()), jsonResponse({ message: "ok" })], {
      output: "json",
    });
    await gridsCli.run(removeBase.ctx);
    expect(removeBase.calls.at(-1)).toMatchObject({ path: `/api/grids/bases/${baseId}`, init: { method: "DELETE" } });
    expect(removeBase.jsonValues).toEqual([{ deleted: baseId }]);

    const tableShow = createContext(["tables", "show", "Bookshop:Authors"], {}, [jsonResponse(resolved(table))], { output: "json" });
    await gridsCli.run(tableShow.ctx);
    expect(tableShow.calls.map((call) => call.path)).toEqual(["/api/grids/resolve?base=Bookshop&table=Authors"]);
    expect(tableShow.jsonValues).toEqual([{ ...table, permalink: `http://cloud.test/open/grids.table/~${table.id}` }]);

    const removeTable = createContext(
      ["tables", "rm", tableId],
      { yes: true },
      [jsonResponse(resolved(table)), jsonResponse({ message: "ok" })],
      {
        output: "json",
      },
    );
    await gridsCli.run(removeTable.ctx);
    expect(removeTable.calls.map((call) => call.path)).toEqual([`/api/grids/resolve?table=${tableId}`, `/api/grids/tables/${tableId}`]);
    expect(removeTable.jsonValues).toEqual([{ deleted: tableId }]);

    const recordShow = createContext(["records", "show", recordId], {}, [jsonResponse(resolved(table, recordId)), jsonResponse(record)], {
      output: "json",
    });
    await gridsCli.run(recordShow.ctx);
    expect(recordShow.calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?record=${recordId}`,
      `/api/grids/records/${tableId}/${recordId}`,
    ]);
    expect(recordShow.jsonValues).toEqual([{ ...record, permalink: `http://cloud.test/open/grids.record/~${record.id}` }]);

    const removeRecord = createContext(
      ["records", "rm", `Bookshop:Authors/${recordId}`],
      { yes: true },
      [jsonResponse(resolved(table, recordId)), new Response(null, { status: 204 })],
      { output: "json" },
    );
    await gridsCli.run(removeRecord.ctx);
    expect(removeRecord.calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=Bookshop&table=Authors&record=${recordId}`,
      `/api/grids/records/${tableId}/${recordId}/trash`,
    ]);
    expect(removeRecord.jsonValues).toEqual([{ deleted: recordId }]);

    const unconfirmed = createContext(["records", "rm", recordId]);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("--yes");
    expect(unconfirmed.calls).toEqual([]);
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
    const german = createContext(["records", "ls", "help"]);
    german.ctx.options.locale = "de-DE";
    await gridsCli.run(german.ctx);
    expect(german.lines[0]).toContain("Datensätze einer Tabelle auflisten");
    expect(german.lines[0]).toContain("cld grids records ls Bookshop:Authors --limit 20 --json");
    expect(german.lines[0]).toContain("--include-deleted");
    const english = createContext(["records", "ls", "help"]);
    await gridsCli.run(english.ctx);
    expect(english.lines[0]).toContain("List records in a table");
  });
});

describe("grids CLI", () => {
  test("verifies evidence packages locally and returns structured failures", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grids-cli-evidence-"));
    const packagePath = join(dir, "invalid.tar");
    try {
      await writeFile(packagePath, new Uint8Array(1024));
      const { ctx, calls, jsonValues } = createContext(["evidence", "verify", packagePath], {}, [], { output: "json" });

      const exitCode = await gridsCli.run(ctx);

      expect(exitCode).toBe(1);
      expect(calls).toEqual([]);
      expect(jsonValues).toEqual([
        expect.objectContaining({
          valid: false,
          package: expect.objectContaining({ path: packagePath }),
          issues: expect.arrayContaining([expect.objectContaining({ code: "manifest.missing" })]),
        }),
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("registers every command exported by its domain modules", async () => {
    const commands = commandGroups.flat();
    const paths = commands.map((item) => item.path.join(" "));

    expect(commands.length).toBeGreaterThan(0);
    expect(new Set(paths).size).toBe(paths.length);

    for (const path of paths) {
      const { ctx, lines } = createContext([...path.split(" "), "help"]);
      expect(await gridsCli.run(ctx)).toBe(0);
      expect(lines[0]).toStartWith(`cld grids ${path}`);
    }
  });

  test("sets and reads the default base by public id", async () => {
    const { ctx, calls, defaults, lines } = createContext(["use", "bk001A"], {}, [jsonResponse(resolved())]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual(["/api/grids/resolve?base=bk001A"]);
    expect(defaults["grids.base"]).toBe("bk001A");
    expect(lines).toEqual(["Using Grids base Bookshop (bk001A)."]);
  });

  test("reads and replaces shared navigation without retrying conflicts", async () => {
    const config = { revision: 2, groups: [{ id: "GROUP1", name: "Orders", entries: [{ type: "table", id: tableId }] }] };
    const get = createContext(["bases", "navigation", "get", baseId], {}, [jsonResponse(resolved()), jsonResponse(config)], {
      output: "json",
    });
    await gridsCli.run(get.ctx);
    expect(get.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/navigation`);
    expect(get.jsonValues).toEqual([config]);
    const set = createContext(["bases", "navigation", "set", baseId], { body: JSON.stringify(config) }, [
      jsonResponse(resolved()),
      jsonResponse({ ...config, revision: 3 }),
    ]);
    await gridsCli.run(set.ctx);
    expect(set.calls.at(-1)?.init?.method).toBe("PUT");
    expect(JSON.parse(String(set.calls.at(-1)?.init?.body))).toEqual(config);
    const conflict = createContext(["bases", "navigation", "set", baseId], { body: JSON.stringify(config) }, [
      jsonResponse(resolved()),
      jsonResponse({ message: "Reload navigation" }, 409),
    ]);
    await expect(gridsCli.run(conflict.ctx)).rejects.toThrow("Reload navigation");
    expect(conflict.calls).toHaveLength(2);
    const invalid = createContext(
      ["bases", "navigation", "set", baseId],
      { body: JSON.stringify({ ...config, groups: [{ ...config.groups[0], entries: [{ type: "table", id: "Unknown record" }] }] }) },
      [jsonResponse(resolved())],
    );
    await expect(gridsCli.run(invalid.ctx)).rejects.toThrow();
    expect(invalid.calls).toHaveLength(1);
  });

  test("shows and previews a Base retention floor through public ids", async () => {
    const policy = { baseId, minimumDays: 30, updatedAt: "2026-08-19T12:00:00.000Z" };
    const show = createContext(["bases", "retention", baseId], {}, [jsonResponse(resolved()), jsonResponse({ policy })], {
      output: "json",
    });

    await gridsCli.run(show.ctx);

    expect(show.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/retention-policy`);
    expect(show.jsonValues).toEqual([{ policy }]);

    const preview = {
      observedAt: "2026-08-19T12:05:00.000Z",
      minimumDays: 30,
      counts: { trashedRecords: 2, floorReached: 1, retainedUntilLater: 1, protectedFinalized: 0 },
      examples: [
        {
          recordId,
          tableId,
          deletedAt: "2026-08-18T12:05:00.000Z",
          notBefore: "2026-09-17T12:05:00.000Z",
        },
      ],
      truncated: false,
      files: {
        counts: { unreferenced: 1, floorReached: 0, retainedUntilLater: 1, sizeBytes: 18 },
        examples: [
          {
            fileId,
            filename: "evidence.txt",
            sizeBytes: 18,
            unreferencedAt: "2026-08-18T12:05:00.000Z",
            notBefore: "2026-09-17T12:05:00.000Z",
          },
        ],
        truncated: false,
      },
    };
    const impact = createContext(
      ["bases", "retention", "preview", baseId],
      { days: "30" },
      [jsonResponse(resolved()), jsonResponse(preview)],
      { output: "json" },
    );

    await gridsCli.run(impact.ctx);

    expect(impact.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/retention-policy/preview`);
    expect(impact.calls.at(-1)?.init?.method).toBe("POST");
    expect(JSON.parse(String(impact.calls.at(-1)?.init?.body))).toEqual({ minimumDays: 30 });
    expect(impact.jsonValues).toEqual([preview]);
  });

  test("lists and downloads unreferenced retained Files through public ids", async () => {
    const payload = {
      observedAt: "2026-08-19T12:05:00.000Z",
      minimumDays: 30,
      items: [
        {
          fileId,
          filename: "evidence.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
          status: "retained",
          unreferencedAt: "2026-08-18T12:05:00.000Z",
          notBefore: "2026-09-17T12:05:00.000Z",
        },
      ],
      pagination: { page: 2, per_page: 10, total: 11, total_pages: 2, has_next: false },
    };
    const list = createContext(
      ["bases", "retention", "files", "list", baseId],
      { days: "30", search: "evidence", status: "retained", page: "2", "per-page": "10" },
      [jsonResponse(resolved()), jsonResponse(payload)],
      { output: "json" },
    );
    await gridsCli.run(list.ctx);
    expect(list.calls.at(-1)?.path).toBe(
      `/api/grids/bases/${baseId}/retention-policy/files?minimumDays=30&search=evidence&status=retained&page=2&per_page=10`,
    );
    expect(list.jsonValues).toEqual([payload]);

    const dir = await mkdtemp(join(tmpdir(), "grids-retention-file-"));
    const out = join(dir, "evidence.txt");
    try {
      const download = createContext(["bases", "retention", "files", "download", baseId, fileId], { out }, [
        jsonResponse(resolved()),
        new Response("hello"),
      ]);
      await gridsCli.run(download.ctx);
      expect(download.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/retention-policy/files/${fileId}/content`);
      expect(await readFile(out, "utf8")).toBe("hello");
      expect(download.lines).toEqual([`Wrote ${out}.`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("lists trashed Records under a retention floor through public ids", async () => {
    const payload = {
      observedAt: "2026-08-19T12:05:00.000Z",
      minimumDays: 30,
      items: [
        {
          recordId,
          tableId,
          tableName: "Cases",
          status: "retained",
          deletedAt: "2026-08-18T12:05:00.000Z",
          notBefore: "2026-09-17T12:05:00.000Z",
        },
      ],
      pagination: { page: 2, per_page: 10, total: 11, total_pages: 2, has_next: false },
    };
    const list = createContext(
      ["bases", "retention", "records", "list", baseId],
      { days: "30", search: "Cases", status: "retained", page: "2", "per-page": "10" },
      [jsonResponse(resolved()), jsonResponse(payload)],
      { output: "json" },
    );
    await gridsCli.run(list.ctx);
    expect(list.calls.at(-1)?.path).toBe(
      `/api/grids/bases/${baseId}/retention-policy/records?minimumDays=30&search=Cases&status=retained&page=2&per_page=10`,
    );
    expect(list.jsonValues).toEqual([payload]);
  });

  test("sets a Base retention floor and confirms only shorter floors", async () => {
    const existing = { baseId, minimumDays: 30, updatedAt: "2026-08-19T12:00:00.000Z" };
    const longer = { ...existing, minimumDays: 60, updatedAt: "2026-08-19T12:10:00.000Z" };
    const update = createContext(
      ["bases", "retention", "set", baseId],
      { days: "60" },
      [jsonResponse(resolved()), jsonResponse({ policy: existing }), jsonResponse({ policy: longer })],
      { output: "json" },
    );

    await gridsCli.run(update.ctx);

    expect(update.calls.at(-1)?.init?.method).toBe("PUT");
    expect(JSON.parse(String(update.calls.at(-1)?.init?.body))).toEqual({ minimumDays: 60 });
    expect(update.jsonValues).toEqual([{ policy: longer }]);

    const shorter = createContext(["bases", "retention", "set", baseId], { days: "10" }, [
      jsonResponse(resolved()),
      jsonResponse({ policy: existing }),
    ]);
    await expect(gridsCli.run(shorter.ctx)).rejects.toThrow("Pass --yes to shorten the existing retention floor.");
    expect(shorter.calls.at(-1)?.init?.method).toBeUndefined();

    const confirmed = createContext(["bases", "retention", "set", baseId], { days: "10", yes: true }, [
      jsonResponse(resolved()),
      jsonResponse({ policy: existing }),
      jsonResponse({ policy: { ...existing, minimumDays: 10 } }),
    ]);
    await gridsCli.run(confirmed.ctx);
    expect(confirmed.calls.at(-1)?.init?.method).toBe("PUT");
  });

  test("requires confirmation before removing a Base retention floor", async () => {
    const unconfirmed = createContext(["bases", "retention", "remove", baseId]);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Pass --yes to remove the retention floor.");
    expect(unconfirmed.calls).toEqual([]);

    const confirmed = createContext(
      ["bases", "retention", "remove", baseId],
      { yes: true },
      [jsonResponse(resolved()), new Response(null, { status: 204 })],
      { output: "json" },
    );
    await gridsCli.run(confirmed.ctx);
    expect(confirmed.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/retention-policy`);
    expect(confirmed.calls.at(-1)?.init?.method).toBe("DELETE");
    expect(confirmed.jsonValues).toEqual([{ removed: true, baseId }]);
  });

  test("previews, starts, inspects, and cancels bounded File destruction", async () => {
    const preview = {
      observedAt: "2026-08-20T08:00:00.000Z",
      minimumDays: 30,
      counts: { total: 2, eligible: 1, retained: 1, held: 0, unknown: 0, eligibleBytes: 18 },
      items: [
        {
          fileId,
          tableId,
          tableName: "Authors",
          filename: "evidence.txt",
          sizeBytes: 18,
          unreferencedAt: "2026-07-01T08:00:00.000Z",
          notBefore: "2026-07-31T08:00:00.000Z",
        },
      ],
      truncated: false,
    };
    const run = {
      id: "DEST01",
      baseId,
      status: "queued",
      requestedByDisplayName: "Base Admin",
      requestedAt: "2026-08-20T08:01:00.000Z",
      startedAt: null,
      completedAt: null,
      counts: { total: 1, processed: 0, destroyed: 0, skipped: 0, failed: 0 },
      items: [
        {
          fileId,
          tableId,
          tableName: "Authors",
          filename: "evidence.txt",
          sizeBytes: 18,
          status: "pending",
          message: null,
        },
      ],
      error: null,
    };
    const overview = { preview, runs: [] };
    const show = createContext(["bases", "destruction", "preview", baseId], {}, [jsonResponse(resolved()), jsonResponse(overview)], {
      output: "json",
    });
    await gridsCli.run(show.ctx);
    expect(show.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/controlled-destruction`);
    expect(show.jsonValues).toEqual([preview]);

    const wrong = createContext(["bases", "destruction", "run", baseId], { confirm: "Wrong" }, [jsonResponse(resolved())]);
    await expect(gridsCli.run(wrong.ctx)).rejects.toThrow("--confirm must exactly match the base name: Bookshop");
    expect(wrong.calls).toHaveLength(1);

    const start = createContext(
      ["bases", "destruction", "run", baseId],
      { confirm: "Bookshop" },
      [jsonResponse(resolved()), jsonResponse(overview), jsonResponse(run, 201)],
      { output: "json" },
    );
    await gridsCli.run(start.ctx);
    expect(start.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/controlled-destruction`);
    expect(start.calls.at(-1)?.init?.method).toBe("POST");
    expect(JSON.parse(String(start.calls.at(-1)?.init?.body))).toEqual({
      fileIds: [fileId],
      confirmation: "Bookshop",
    });
    expect(start.jsonValues).toEqual([run]);

    const status = createContext(["bases", "destruction", "status", baseId, run.id], {}, [jsonResponse(resolved()), jsonResponse(run)], {
      output: "json",
    });
    await gridsCli.run(status.ctx);
    expect(status.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/controlled-destruction/${run.id}`);
    expect(status.jsonValues).toEqual([run]);

    const unconfirmed = createContext(["bases", "destruction", "cancel", baseId, run.id]);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Pass --yes to cancel remaining controlled destruction work.");
    expect(unconfirmed.calls).toEqual([]);
    const canceled = { ...run, status: "canceled" };
    const cancel = createContext(
      ["bases", "destruction", "cancel", baseId, run.id],
      { yes: true },
      [jsonResponse(resolved()), jsonResponse(canceled)],
      { output: "json" },
    );
    await gridsCli.run(cancel.ctx);
    expect(cancel.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/controlled-destruction/${run.id}/cancel`);
    expect(cancel.calls.at(-1)?.init?.method).toBe("POST");
    expect(cancel.jsonValues).toEqual([canceled]);
  });

  test("creates, filters, and confirms release of preservation holds", async () => {
    const hold = {
      id: "HOLD01",
      baseId,
      reason: "Annual review",
      scope: { type: "base" as const },
      status: "active",
      createdByDisplayName: "Base Admin",
      createdAt: "2026-08-19T16:00:00.000Z",
      releaseReason: null,
      releasedByDisplayName: null,
      releasedAt: null,
    };
    const page = {
      items: [hold],
      pagination: { page: 2, per_page: 10, total: 11, total_pages: 2, has_next: false },
    };
    const list = createContext(
      ["bases", "preservation-holds", "list", baseId],
      { status: "active", page: "2", "per-page": "10", search: " Review " },
      [jsonResponse(resolved()), jsonResponse(page)],
      { output: "json" },
    );
    await gridsCli.run(list.ctx);
    expect(list.calls.at(-1)?.path).toBe(
      `/api/grids/bases/${baseId}/preservation-holds?status=active&scope=all&q=Review&page=2&per_page=10`,
    );
    expect(list.jsonValues).toEqual([page]);

    const create = createContext(
      ["bases", "preservation-holds", "create", baseId],
      { reason: " Annual review " },
      [jsonResponse(resolved()), jsonResponse(hold)],
      { output: "json" },
    );
    await gridsCli.run(create.ctx);
    expect(create.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/preservation-holds`);
    expect(JSON.parse(String(create.calls.at(-1)?.init?.body))).toEqual({ reason: "Annual review", scope: { type: "base" } });
    expect(create.jsonValues).toEqual([hold]);

    const tableHold = {
      ...hold,
      id: "HOLD02",
      reason: "Author dispute",
      scope: { type: "table" as const, tableId, tableName: table.name },
    };
    const createTable = createContext(
      ["bases", "preservation-holds", "create", baseId],
      { scope: "table", table: table.name, reason: " Author dispute " },
      [jsonResponse(resolved()), jsonResponse(resolved(table)), jsonResponse(tableHold)],
      { output: "json" },
    );
    await gridsCli.run(createTable.ctx);
    expect(createTable.calls.at(-2)?.path).toBe(`/api/grids/resolve?base=${baseId}&table=Authors`);
    expect(JSON.parse(String(createTable.calls.at(-1)?.init?.body))).toEqual({
      reason: "Author dispute",
      scope: { type: "table", tableId },
    });

    const listTable = createContext(
      ["bases", "preservation-holds", "list", baseId],
      { status: "active", scope: "table", table: table.name },
      [
        jsonResponse(resolved()),
        jsonResponse(resolved(table)),
        jsonResponse({ ...page, items: [tableHold], pagination: { ...page.pagination, total: 1 } }),
      ],
      { output: "json" },
    );
    await gridsCli.run(listTable.ctx);
    expect(listTable.calls.at(-1)?.path).toBe(
      `/api/grids/bases/${baseId}/preservation-holds?status=active&scope=table&tableId=${tableId}&page=1&per_page=25`,
    );

    const historicalJsonl = createContext(
      ["bases", "preservation-holds", "list", baseId],
      { status: "released", scope: "table", table: tableId },
      [jsonResponse(resolved()), jsonResponse({ ...page, items: [tableHold] })],
      { output: "jsonl" },
    );
    await gridsCli.run(historicalJsonl.ctx);
    expect(historicalJsonl.calls).toHaveLength(2);
    expect(historicalJsonl.calls.at(-1)?.path).toBe(
      `/api/grids/bases/${baseId}/preservation-holds?status=released&scope=table&tableId=${tableId}&page=1&per_page=25`,
    );
    expect(historicalJsonl.jsonValues).toEqual([tableHold]);

    const internalTableRef = createContext(
      ["bases", "preservation-holds", "create", baseId],
      { scope: "table", table: accessId, reason: "Internal ref" },
      [jsonResponse(resolved())],
      { output: "json" },
    );
    await expect(gridsCli.run(internalTableRef.ctx)).rejects.toThrow("Table references do not accept UUIDs");
    expect(internalTableRef.calls).toHaveLength(1);

    const unconfirmed = createContext(["bases", "preservation-holds", "release", baseId, hold.id], {
      reason: "Review completed",
    });
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Pass --yes to release the preservation hold.");
    expect(unconfirmed.calls).toEqual([]);

    const released = { ...hold, status: "released", releaseReason: "Review completed", releasedAt: "2026-08-19T17:00:00.000Z" };
    const release = createContext(
      ["bases", "preservation-holds", "release", baseId, hold.id],
      { reason: " Review completed ", yes: true },
      [jsonResponse(resolved()), jsonResponse(released)],
      { output: "json" },
    );
    await gridsCli.run(release.ctx);
    expect(release.calls.at(-1)?.path).toBe(`/api/grids/bases/${baseId}/preservation-holds/${hold.id}/release`);
    expect(JSON.parse(String(release.calls.at(-1)?.init?.body))).toEqual({ reason: "Review completed" });
    expect(release.jsonValues).toEqual([released]);
  });

  test("forwards public field ids in table and view presentation updates", async () => {
    const tableBody = {
      columns: [{ fieldId }],
      displayConfig: { mode: "cards", cards: { imageFieldId: fieldId, fieldIds: [fieldId] } },
    };
    const tableUpdate = createContext(["tables", "set", baseId, "Authors"], { body: JSON.stringify(tableBody) }, [
      jsonResponse(resolved(table)),
      jsonResponse({ ...table, ...tableBody }),
    ]);
    await gridsCli.run(tableUpdate.ctx);
    expect(tableUpdate.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}`);
    expect(tableUpdate.calls.at(-1)?.init?.method).toBe("PATCH");
    expect(JSON.parse(String(tableUpdate.calls.at(-1)?.init?.body))).toEqual(tableBody);

    const viewBody = {
      ui: {
        columns: [{ fieldId }],
        groupedColumnOrder: [`group:0:${fieldId}:year`],
        hiddenGroupedColumns: [`agg:0:${fieldId}:sum`],
      },
    };
    const viewUpdate = createContext(["views", "update", baseId, "Authors", "Recent authors"], { body: JSON.stringify(viewBody) }, [
      jsonResponse(resolved(table)),
      jsonResponse([view]),
      jsonResponse({ ...view, ...viewBody }),
    ]);
    await gridsCli.run(viewUpdate.ctx);
    expect(viewUpdate.calls.at(-1)?.path).toBe(`/api/grids/views/${viewId}`);
    expect(viewUpdate.calls.at(-1)?.init?.method).toBe("PATCH");
    expect(JSON.parse(String(viewUpdate.calls.at(-1)?.init?.body))).toEqual(viewBody);
  });

  test("lists built-in base templates", async () => {
    const template = {
      id: "inventory",
      name: "Inventory",
      description: "Track equipment and loans.",
      highlights: ["Structured inventory", "Operational workflows", "Documents and Grids Apps"],
      icon: "ti ti-packages",
    };
    const { ctx, calls, tables } = createContext(["templates", "list"], {}, [jsonResponse([template])]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual(["/api/grids/templates"]);
    expect(tables[0]).toEqual([
      expect.objectContaining({ id: "inventory", name: "Inventory", highlights: expect.stringContaining("Operational workflows") }),
    ]);
  });

  test("instantiates a built-in template as the default base", async () => {
    const template = {
      id: "inventory",
      name: "Inventory",
      description: "Track equipment and loans.",
      highlights: ["Structured inventory", "Operational workflows", "Documents and Grids Apps"],
      icon: "ti ti-packages",
    };
    const { ctx, calls, defaults, lines } = createContext(
      ["templates", "instantiate", "Inventory"],
      { name: "Equipment", empty: true, use: true },
      [jsonResponse([template]), jsonResponse({ ...base, name: "Equipment" }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual(["/api/grids/templates", "/api/grids/templates/inventory"]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ name: "Equipment", withSampleData: false });
    expect(defaults["grids.base"]).toBe(base.id);
    expect(lines).toEqual(["Created Equipment (bk001A) from Inventory. Using it as default. http://cloud.test/open/grids.base/~bk001A"]);
  });

  test("lists restorable resources in a base trash", async () => {
    const deletedAt = "2026-07-08T00:00:00.000Z";
    const trash = {
      tables: [{ ...table, deletedAt }],
      fields: [{ ...field, deletedAt }],
      forms: [{ id: formId, tableId, name: "Author intake", deletedAt }],
    };
    const { ctx, calls, tables } = createContext(["bases", "trash", baseId], {}, [jsonResponse(resolved()), jsonResponse(trash)]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([`/api/grids/resolve?base=${baseId}`, `/api/grids/bases/${baseId}/trash`]);
    expect(tables[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "table", id: tableId }),
        expect.objectContaining({ kind: "field", id: fieldId, parent: tableId }),
        expect.objectContaining({ kind: "form", id: formId, parent: tableId }),
      ]),
    );
  });

  test("executes GQL against the selected base", async () => {
    const query = "from table Authors select Name limit 1";
    const { ctx, calls, tables } = createContext(
      ["gql", "run"],
      { query },
      [
        jsonResponse(resolved()),
        jsonResponse({
          ok: true,
          mode: "rows",
          columns: [{ key: "Name", label: "Name", type: "text", sqlType: "text" }],
          rows: [{ recordId, tableId, values: { Name: "Ursula K. Le Guin" } }],
          limit: 100,
          truncated: false,
        }),
      ],
      { defaultBase: "bk001A" },
    );

    const exitCode = await gridsCli.run(ctx);

    expect(exitCode).toBe(0);
    expect(calls.map((call) => call.path)).toEqual(["/api/grids/resolve?base=bk001A", `/api/grids/gql/by-base/${baseId}/execute`]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ query, pageSize: 100 });
    expect(tables[0]).toEqual([{ recordId, Name: "Ursula K. Le Guin" }]);
  });

  test("forwards typed GQL parameters without rounding decimal text", async () => {
    const parameters = { minimum: { decimal: "9007199254740993.01" } };
    for (const operation of ["run", "preview"]) {
      const { ctx, calls } = createContext(
        ["gql", operation, baseId],
        { query: "from table Authors", parameters: JSON.stringify(parameters) },
        [jsonResponse(resolved()), jsonResponse({ ok: false, diagnostics: [] })],
      );
      await gridsCli.run(ctx);
      expect(JSON.parse(String(calls[1]?.init?.body)).parameters).toEqual(parameters);
    }
  });

  test("prints compiled GQL as one structured JSONL value", async () => {
    const query = "from table Authors select Name";
    const payload = { ok: true as const, tableId, source: "from table #auth1A select #name1A" };
    const { ctx, calls, jsonValues, lines, tables } = createContext(
      ["gql", "compile-view", baseId],
      { query },
      [jsonResponse(resolved()), jsonResponse(payload)],
      { output: "jsonl" },
    );

    const exitCode = await gridsCli.run(ctx);

    expect(exitCode).toBe(0);
    expect(calls.map((call) => call.path)).toEqual([`/api/grids/resolve?base=${baseId}`, `/api/grids/gql/by-base/${baseId}/compile-view`]);
    expect(jsonValues).toEqual([payload]);
    expect(lines).toEqual([]);
    expect(tables).toEqual([]);
  });

  test("creates schema objects through resolved base and table references", async () => {
    const { ctx, calls, lines } = createContext(
      ["fields", "create", baseId, "Authors"],
      { name: "Birth year", type: "number", config: "{}" },
      [jsonResponse(resolved(table)), jsonResponse({ ...field, name: "Birth year", type: "number", config: {} }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/fields/by-table/${tableId}`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({ name: "Birth year", type: "number", config: {} });
    expect(lines).toEqual(["Created field Birth year (name1A)."]);
  });

  test("lists field type references for agents", async () => {
    const { ctx, tables } = createContext(["fields", "types"]);

    await gridsCli.run(ctx);

    expect(tables[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text", category: "value", writable: "yes" }),
        expect.objectContaining({ type: "relation", category: "link", writable: "yes" }),
        expect.objectContaining({ type: "formula", category: "computed", writable: "no" }),
        expect.objectContaining({ type: "html_template", category: "computed", writable: "no" }),
      ]),
    );
  });

  test("shows the HTML template field contract for agents", async () => {
    const { ctx, jsonValues } = createContext(["fields", "type", "html_template"], {}, [], { output: "json" });

    await gridsCli.run(ctx);

    expect(jsonValues[0]).toMatchObject({
      type: "html_template",
      category: "computed",
      recordWritable: false,
      recordValue: "(rendered HTML)",
    });
    expect(JSON.stringify(jsonValues[0])).toContain("record.data.FIELD1");
  });

  test("shows one field type reference as JSON", async () => {
    const { ctx, jsonValues } = createContext(["fields", "type", "select"], {}, [], { output: "json" });

    await gridsCli.run(ctx);

    expect(jsonValues[0]).toMatchObject({
      type: "select",
      category: "value",
      recordWritable: true,
      recordValue: '["open"]',
    });
  });

  test("prints record payload shape from live table fields", async () => {
    const selectField = {
      ...field,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "Country",
      type: "select",
      config: { options: [{ id: "uk", label: "United Kingdom" }] },
      required: true,
    };
    const formulaField = {
      ...field,
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      name: "Name length",
      type: "formula",
      config: { expression: "LEN(Name)" },
    };
    const { ctx, calls, jsonValues } = createContext(
      ["records", "shape", baseId, "Authors"],
      {},
      [jsonResponse(resolved(table)), jsonResponse([field, selectField, formulaField])],
      { output: "json" },
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/fields/by-table/${tableId}`,
    ]);
    expect(jsonValues[0]).toMatchObject({
      table: { id: tableId, name: "Authors" },
      payload: "Record create/update bodies are plain JSON objects keyed by field public id.",
      example: { [fieldId]: "Text value", [selectField.id]: ["uk"] },
      writableFields: expect.arrayContaining([
        expect.objectContaining({ id: fieldId, name: "Name", type: "text" }),
        expect.objectContaining({ id: selectField.id, name: "Country", type: "select", required: true, exampleValue: ["uk"] }),
      ]),
      readOnlyFields: [expect.objectContaining({ id: formulaField.id, name: "Name length", type: "formula" })],
    });
  });

  test("marks Combined table record shapes as read-only", async () => {
    const { ctx, jsonValues } = createContext(
      ["records", "shape", baseId, "All authors"],
      {},
      [jsonResponse(resolved(combinedTable)), jsonResponse([field])],
      { output: "json" },
    );

    await gridsCli.run(ctx);

    expect(jsonValues[0]).toMatchObject({
      table: { id: combinedTable.id, kind: "federated" },
      payload: "Combined tables are read-only. Query or export their canonical fields instead of sending record payloads.",
      example: {},
      writableFields: [],
      readOnlyFields: [expect.objectContaining({ id: fieldId, name: "Name" })],
    });
  });

  test("validates friendly Combined table mappings through resolved names", async () => {
    const sourceTable = { ...table, id: sourceTableId, name: "Regional authors" };
    const targetField = { ...field, tableId: combinedTable.id };
    const sourceField = { ...field, id: "26262626-2626-4262-8262-262626262626", tableId: sourceTable.id, name: "Display name" };
    const body = {
      sources: [{ base: "Bookshop", table: "Regional authors", mappings: [{ target: "Name", source: "Display name" }] }],
    };
    const { ctx, calls, lines } = createContext(["tables", "combined", "validate", baseId, "All authors"], { body: JSON.stringify(body) }, [
      jsonResponse(resolved(combinedTable)),
      jsonResponse([targetField]),
      jsonResponse(resolved()),
      jsonResponse(resolved(sourceTable)),
      jsonResponse([sourceField]),
      jsonResponse({ valid: true, diagnostics: [] }),
    ]);

    await gridsCli.run(ctx);

    expect(calls.at(-1)?.path).toBe(`/api/grids/tables/${combinedTable.id}/federation/validate`);
    expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual({
      sourceTableIds: [sourceTable.id],
      mappings: [
        {
          targetFieldId: targetField.id,
          sourceTableId: sourceTable.id,
          sourceFieldId: sourceField.id,
          config: {},
        },
      ],
    });
    expect(lines).toEqual(["Combined table configuration is valid."]);
  });

  test("uses permission-shaped management views for Combined get, draft, and publish", async () => {
    const current = {
      ...combinedDraftView,
      id: "29292929-2929-4292-8292-292929292929",
      revision: 1,
      status: "active" as const,
      publishedAt: "2026-07-17T12:00:00.000Z",
    };
    const get = createContext(
      ["tables", "combined", "get", baseId, "All authors"],
      {},
      [jsonResponse(resolved(combinedTable)), jsonResponse({ current, draft: combinedDraftView })],
      { output: "json" },
    );

    await gridsCli.run(get.ctx);

    expect(get.calls.at(-1)?.path).toBe(`/api/grids/tables/${combinedTableId}/federation`);
    expect(get.jsonValues[0]).toEqual({ current, draft: combinedDraftView });
    expect((get.jsonValues[0] as { draft: typeof combinedDraftView }).draft.sources[0]).toEqual({
      sourceTableId: null,
      position: 0,
      authorizedAt: "2026-07-17T12:00:00.000Z",
      revokedAt: null,
    });

    const body = { sourceTableIds: [], mappings: [] };
    const draft = createContext(
      ["tables", "combined", "draft", baseId, "All authors"],
      { body: JSON.stringify(body) },
      [jsonResponse(resolved(combinedTable)), jsonResponse({ current: null, draft: combinedDraftView }), jsonResponse(combinedDraftView)],
      { output: "json" },
    );

    await gridsCli.run(draft.ctx);

    expect(draft.calls.at(-1)?.path).toBe(`/api/grids/tables/${combinedTableId}/federation/draft`);
    expect(draft.calls.at(-1)?.init?.method).toBe("PUT");
    expect(JSON.parse(String(draft.calls.at(-1)?.init?.body))).toEqual({
      ...body,
      draftToken: combinedDraftView.revisionToken,
    });
    expect(draft.jsonValues[0]).toEqual(combinedDraftView);

    const published = { ...combinedDraftView, status: "active" as const, publishedAt: "2026-07-18T08:10:00.000Z" };
    const publish = createContext(
      ["tables", "combined", "publish", baseId, "All authors"],
      {},
      [jsonResponse(resolved(combinedTable)), jsonResponse(published)],
      { output: "json" },
    );

    await gridsCli.run(publish.ctx);

    expect(publish.calls.at(-1)?.path).toBe(`/api/grids/tables/${combinedTableId}/federation/publish`);
    expect(publish.calls.at(-1)?.init?.method).toBe("POST");
    expect(publish.jsonValues[0]).toEqual(published);
  });

  test("rejects internal Combined source-retention ids", async () => {
    const body = { sourceTableIds: [], retainedSourceIds: ["28282828-2828-4282-8282-282828282828"], mappings: [] };
    const { ctx, calls } = createContext(
      ["tables", "combined", "draft", baseId, "All authors"],
      { body: JSON.stringify(body) },
      [jsonResponse(resolved(combinedTable))],
      { output: "json" },
    );

    await expect(gridsCli.run(ctx)).rejects.toThrow("Invalid Combined table draft");
    expect(calls.map((call) => call.path)).toEqual([`/api/grids/resolve?base=${baseId}&table=All+authors`]);
  });

  test("lists Combined source candidates and source-admin publications", async () => {
    const sourceTable = { ...table, id: sourceTableId, name: "Regional authors" };
    const candidates = {
      items: [{ base: { id: base.id, name: base.name }, table: sourceTable, fieldCount: 3 }],
      total: 1,
      limit: 25,
      offset: 25,
    };
    const candidateContext = createContext(
      ["tables", "combined", "candidates", baseId, "All authors"],
      { q: "regional", "per-page": "25", page: "2" },
      [jsonResponse(resolved(combinedTable)), jsonResponse(candidates)],
      { output: "json" },
    );

    await gridsCli.run(candidateContext.ctx);

    expect(candidateContext.calls.at(-1)?.path).toBe(
      `/api/grids/tables/${combinedTableId}/federation/source-candidates?limit=25&offset=25&q=regional`,
    );
    expect(candidateContext.jsonValues[0]).toEqual({
      ...candidates,
      items: [
        {
          base: { id: base.id, name: base.name },
          table: { ...sourceTable, id: sourceTable.id },
          fieldCount: 3,
        },
      ],
    });

    const publications = [
      {
        targetBaseId: baseId,
        targetBaseName: base.name,
        targetTableId: combinedTableId,
        targetTableName: combinedTable.name,
        revision: 1,
        status: "active",
        publishedAt: "2026-07-17T12:00:00.000Z",
        revokedAt: null,
        mappings: [
          {
            sourceFieldId: fieldId,
            sourceFieldName: "Name",
            targetFieldId: fieldId,
            targetFieldName: "Name",
            targetFieldType: "text",
          },
        ],
      },
    ];
    const publicationContext = createContext(
      ["tables", "combined", "publications", baseId, "Regional authors"],
      {},
      [jsonResponse(resolved(sourceTable)), jsonResponse(publications)],
      { output: "json" },
    );

    await gridsCli.run(publicationContext.ctx);

    expect(publicationContext.calls.at(-1)?.path).toBe(`/api/grids/tables/${sourceTableId}/federation/publications`);
    expect(publicationContext.jsonValues[0]).toEqual(publications);
  });

  test("revokes a Combined publication from the source table with the target public-id flag", async () => {
    const sourceTable = { ...table, id: sourceTableId, name: "Regional authors" };
    const { ctx, calls, lines } = createContext(
      ["tables", "combined", "revoke", baseId, "Regional authors"],
      { "target-table": combinedTableId, yes: true },
      [jsonResponse(resolved(sourceTable)), new Response(null, { status: 204 })],
    );

    await gridsCli.run(ctx);

    expect(calls.at(-1)?.path).toBe(`/api/grids/tables/${combinedTableId}/federation/sources/${sourceTableId}/revoke`);
    expect(calls.at(-1)?.init?.method).toBe("POST");
    expect(lines).toEqual([`Revoked Regional authors from Combined table ${combinedTableId}.`]);
  });

  test("creates records with raw JSON payloads", async () => {
    const { ctx, calls, lines } = createContext(
      ["records", "add", baseId, "Authors"],
      { body: JSON.stringify({ [fieldId]: "Octavia Butler" }) },
      [jsonResponse(resolved(table)), jsonResponse({ ...record, data: { [fieldId]: "Octavia Butler" } }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/records/by-table/${tableId}`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ [fieldId]: "Octavia Butler" });
    expect(lines).toEqual([`Created record ${recordId}. http://cloud.test/open/grids.record/~${recordId}`]);
  });

  test("resumes bounded Record changes through public ids", async () => {
    const first = {
      items: [
        {
          baseId,
          tableId,
          recordId,
          type: "record.created",
          version: 1,
          deletedAt: null,
          occurredAt: "2026-08-21T10:00:00.000Z",
        },
        {
          baseId,
          tableId,
          recordId,
          type: "record.updated",
          version: 2,
          deletedAt: null,
          occurredAt: "2026-08-21T10:01:00.000Z",
        },
      ],
      cursor: "cursor-1",
      hasMore: true,
      retentionDays: 30,
    };
    const second = {
      items: [
        {
          baseId,
          tableId,
          recordId,
          type: "record.deleted",
          version: 3,
          deletedAt: "2026-08-21T10:02:00.000Z",
          occurredAt: "2026-08-21T10:02:00.000Z",
        },
      ],
      cursor: "cursor-2",
      hasMore: false,
      retentionDays: 30,
    };
    const changes = createContext(
      ["records", "changes", baseId],
      { table: "Authors", limit: "2", all: true, "max-events": "3" },
      [jsonResponse(resolved()), jsonResponse(resolved(table)), jsonResponse(first), jsonResponse(second)],
      { output: "json" },
    );

    await gridsCli.run(changes.ctx);

    expect(changes.calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/records/by-base/${baseId}/changes?tableId=${tableId}&limit=2`,
      `/api/grids/records/by-base/${baseId}/changes?tableId=${tableId}&cursor=cursor-1&limit=1`,
    ]);
    expect(changes.jsonValues).toEqual([{ ...second, items: [...first.items, ...second.items] }]);

    const invalid = createContext(["records", "changes", baseId], { "max-events": "1" });
    await expect(gridsCli.run(invalid.ctx)).rejects.toThrow("--max-events requires --all.");
    expect(invalid.calls).toEqual([]);
  });

  test("upserts externally identified records with retry and version headers", async () => {
    const payload = {
      recordId,
      tableId,
      version: 2,
      created: false,
      changed: true,
      replayed: false,
    };
    const { ctx, calls, lines } = createContext(
      ["records", "upsert-external", baseId, "Authors"],
      {
        body: JSON.stringify({ [fieldId]: "Octavia Butler" }),
        provider: "crm",
        "provider-account": "main",
        "resource-kind": "contact",
        "external-id": "003ABC",
        "idempotency-key": "sync-003ABC-v2",
        "if-version": "1",
      },
      [jsonResponse(resolved(table)), jsonResponse(payload)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/records/by-table/${tableId}/external`,
    ]);
    expect(calls[1]?.init?.method).toBe("PUT");
    expect(new Headers(calls[1]?.init?.headers).get("Idempotency-Key")).toBe("sync-003ABC-v2");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "003ABC" },
      values: { [fieldId]: "Octavia Butler" },
      ifVersion: 1,
    });
    expect(lines).toEqual([`Updated record ${recordId} at version 2.`]);
  });

  test("prints ordered external Record batch outcomes without reshaping JSONL", async () => {
    const body = {
      items: [
        {
          idempotencyKey: "contact-1-v1",
          externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "1" },
          values: { [fieldId]: "Octavia Butler" },
        },
        {
          idempotencyKey: "contact-2-v2",
          externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "2" },
          values: { [fieldId]: "Duplicate" },
          ifVersion: 1,
        },
      ],
    };
    const response = {
      items: [
        {
          index: 0,
          ok: true,
          recordId,
          tableId,
          version: 1,
          created: true,
          changed: true,
          replayed: false,
        },
        {
          index: 1,
          ok: false,
          error: { code: "CONFLICT", message: "Record version conflict", status: 409 },
        },
      ],
      complete: true,
    };
    const batch = createContext(
      ["records", "upsert-external-batch", baseId, "Authors"],
      { body: JSON.stringify(body) },
      [jsonResponse(resolved(table)), jsonResponse(response)],
      { output: "jsonl" },
    );

    await gridsCli.run(batch.ctx);

    expect(batch.calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/records/by-table/${tableId}/external/batch`,
    ]);
    expect(batch.calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(batch.calls[1]?.init?.body))).toEqual(body);
    expect(batch.jsonValues).toEqual(
      response.items.map((item) => (item.ok ? { ...item, permalink: `http://cloud.test/open/grids.record/~${item.recordId}` } : item)),
    );
  });

  test("shows and fully enables durable table history", async () => {
    const disabled = createContext(
      ["tables", "history", baseId, "Authors"],
      {},
      [jsonResponse(resolved(table)), jsonResponse({ enabled: false })],
      { output: "json" },
    );

    await gridsCli.run(disabled.ctx);

    expect(disabled.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/durable-history`);
    expect(disabled.jsonValues).toEqual([{ enabled: false }]);

    const activating = {
      enabled: true,
      status: "activating",
      activatedAt: "2026-07-20T10:00:00.000Z",
      baselineCompletedAt: null,
      baseline: { captured: 100, total: 125 },
    };
    const active = {
      ...activating,
      status: "active",
      baselineCompletedAt: "2026-07-20T10:01:00.000Z",
      baseline: { captured: 125, total: 125 },
    };
    const enabled = createContext(
      ["tables", "history", "enable", baseId, "Authors"],
      { yes: true },
      [jsonResponse(resolved(table)), jsonResponse(activating), jsonResponse(active)],
      { output: "json" },
    );

    await gridsCli.run(enabled.ctx);

    expect(enabled.calls.slice(1).map((call) => [call.path, call.init?.method])).toEqual([
      [`/api/grids/tables/${tableId}/durable-history/enable`, "POST"],
      [`/api/grids/tables/${tableId}/durable-history/continue`, "POST"],
    ]);
    expect(enabled.jsonValues).toEqual([active]);
  });

  test("shows and previews a table mutation policy through public ids", async () => {
    const show = createContext(["tables", "mutation-policy", baseId, "Authors"], {}, [jsonResponse(resolved(table))], {
      output: "json",
    });

    await gridsCli.run(show.ctx);

    expect(show.jsonValues).toEqual([{ mode: "all" }]);

    const impact = {
      items: [{ kind: "form", id: formId, name: "Author intake" }],
      total: 1,
      limit: 50,
      truncated: false,
      complete: true,
    };
    const preview = createContext(
      ["tables", "mutation-policy", "impact", baseId, "Authors"],
      { allow: "direct,form" },
      [jsonResponse(resolved(table)), jsonResponse(impact)],
      { output: "json" },
    );

    await gridsCli.run(preview.ctx);

    expect(preview.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/mutation-policy/impact`);
    expect(preview.calls.at(-1)?.init?.method).toBe("POST");
    expect(JSON.parse(String(preview.calls.at(-1)?.init?.body))).toEqual({
      policy: { mode: "selected", sources: ["direct", "form"] },
    });
    expect(preview.jsonValues).toEqual([impact]);
  });

  test("sets a table mutation policy and requires confirmation to freeze changes", async () => {
    const policy = { mode: "selected" as const, sources: ["direct" as const] };
    const update = createContext(
      ["tables", "mutation-policy", "set", baseId, "Authors"],
      { allow: "direct" },
      [jsonResponse(resolved(table)), jsonResponse({ policy })],
      { output: "json" },
    );

    await gridsCli.run(update.ctx);

    expect(update.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/mutation-policy`);
    expect(update.calls.at(-1)?.init?.method).toBe("PUT");
    expect(JSON.parse(String(update.calls.at(-1)?.init?.body))).toEqual({ policy });
    expect(update.jsonValues).toEqual([{ policy }]);

    const freeze = createContext(["tables", "mutation-policy", "set", baseId, "Authors"], { allow: "none" });
    await expect(gridsCli.run(freeze.ctx)).rejects.toThrow("Pass --yes with --allow none to freeze all record changes.");
    expect(freeze.calls).toHaveLength(0);

    const frozenPolicy = { mode: "selected" as const, sources: [] };
    const confirmedFreeze = createContext(
      ["tables", "mutation-policy", "set", baseId, "Authors"],
      { allow: "none", yes: true },
      [jsonResponse(resolved(table)), jsonResponse({ policy: frozenPolicy })],
      { output: "json" },
    );
    await gridsCli.run(confirmedFreeze.ctx);
    expect(JSON.parse(String(confirmedFreeze.calls.at(-1)?.init?.body))).toEqual({ policy: frozenPolicy, confirmFreeze: true });
    expect(confirmedFreeze.jsonValues).toEqual([{ policy: frozenPolicy }]);
  });

  test("manages table finalization and finalizes records through public ids", async () => {
    const disabledStatus = { enabled: false, durableHistory: "active" as const };
    const enabledStatus = {
      enabled: true,
      durableHistory: "active" as const,
      enabledAt: "2026-08-18T12:00:00.000Z",
      finalizedCount: 0,
      canDisable: true,
      mode: "direct" as const,
      approverGroupId: null,
      approverGroupName: null,
      policyRevision: 1,
    };
    const status = createContext(
      ["tables", "finalization", baseId, "Authors"],
      {},
      [jsonResponse(resolved(table)), jsonResponse(disabledStatus)],
      { output: "json" },
    );
    await gridsCli.run(status.ctx);
    expect(status.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/finalization`);
    expect(status.jsonValues).toEqual([disabledStatus]);

    const enable = createContext(
      ["tables", "finalization", "enable", baseId, "Authors"],
      { mode: "direct", yes: true },
      [jsonResponse(resolved(table)), jsonResponse(enabledStatus)],
      { output: "json" },
    );
    await gridsCli.run(enable.ctx);
    expect(enable.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/finalization/enable`);
    expect(enable.calls.at(-1)?.init?.method).toBe("POST");
    expect(JSON.parse(String(enable.calls.at(-1)?.init?.body))).toEqual({ mode: "direct" });
    expect(enable.jsonValues).toEqual([enabledStatus]);

    const approverGroupId = "45454545-4545-4454-8454-454545454545";
    const fourEyesStatus = {
      ...enabledStatus,
      mode: "fourEyes" as const,
      approverGroupId,
      approverGroupName: "Finance reviewers",
      policyRevision: 2,
    };
    const policy = createContext(
      ["tables", "finalization", "policy", baseId, "Authors"],
      { mode: "four-eyes", "approver-group": approverGroupId, yes: true },
      [jsonResponse(resolved(table)), jsonResponse(fourEyesStatus)],
      { output: "json" },
    );
    await gridsCli.run(policy.ctx);
    expect(policy.calls.at(-1)?.path).toBe(`/api/grids/tables/${tableId}/finalization/policy`);
    expect(policy.calls.at(-1)?.init?.method).toBe("PUT");
    expect(JSON.parse(String(policy.calls.at(-1)?.init?.body))).toEqual({ mode: "fourEyes", approverGroupId });

    const finalizedRecord = { ...record, finalizedAt: "2026-08-18T12:01:00.000Z", finalizedBy: null };
    const finalize = createContext(
      ["records", "finalize", baseId, "Authors", recordId],
      { yes: true },
      [jsonResponse(resolved(table, recordId)), jsonResponse(finalizedRecord)],
      { output: "json" },
    );
    await gridsCli.run(finalize.ctx);
    expect(finalize.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/finalize`);
    expect(finalize.calls.at(-1)?.init?.method).toBe("POST");
    expect(finalize.jsonValues).toEqual([{ ...finalizedRecord, permalink: `http://cloud.test/open/grids.record/~${finalizedRecord.id}` }]);

    const missingConfirmation = createContext(["records", "finalize", baseId, "Authors", recordId]);
    await expect(gridsCli.run(missingConfirmation.ctx)).rejects.toThrow("Pass --yes to permanently finalize the record.");
    expect(missingConfirmation.calls).toHaveLength(0);

    const request = {
      id: "req001",
      status: "pending",
      recordVersion: 1,
      requestedBy: "56565656-5656-4565-8565-565656565656",
      requestedByDisplayName: "Requester",
      requestComment: "Ready",
      requestedAt: "2026-08-18T12:02:00.000Z",
      resolvedBy: null,
      resolvedByDisplayName: null,
      resolutionComment: null,
      resolvedAt: null,
    };
    const requested = createContext(
      ["records", "finalization", "request", baseId, "Authors", recordId],
      { comment: "Ready" },
      [jsonResponse(resolved(table, recordId)), jsonResponse(request)],
      { output: "json" },
    );
    await gridsCli.run(requested.ctx);
    expect(requested.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/finalization/request`);
    expect(JSON.parse(String(requested.calls.at(-1)?.init?.body))).toEqual({ comment: "Ready" });

    const approved = createContext(
      ["records", "finalization", "approve", baseId, "Authors", recordId],
      { request: "req001", yes: true },
      [
        jsonResponse(resolved(table, recordId)),
        jsonResponse({
          enabled: true,
          mode: "fourEyes",
          finalized: false,
          finalizedAt: null,
          request,
          canResolveRequest: true,
          resolutionDisabledReason: null,
          missing: [],
          assignedOnFinalization: [],
        }),
        jsonResponse(finalizedRecord),
      ],
      { output: "json" },
    );
    await gridsCli.run(approved.ctx);
    expect(approved.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/finalization/approve`);
    expect(approved.calls.at(-1)?.init?.method).toBe("POST");
    expect(JSON.parse(String(approved.calls.at(-1)?.init?.body))).toEqual({ requestId: "req001", comment: null });

    const changedRequest = { ...request, id: "req002" };
    const staleApproval = createContext(
      ["records", "finalization", "approve", baseId, "Authors", recordId],
      { request: "req001", yes: true },
      [
        jsonResponse(resolved(table, recordId)),
        jsonResponse({
          enabled: true,
          mode: "fourEyes",
          finalized: false,
          finalizedAt: null,
          request: changedRequest,
          canResolveRequest: true,
          resolutionDisabledReason: null,
          missing: [],
          assignedOnFinalization: [],
        }),
      ],
    );
    await expect(gridsCli.run(staleApproval.ctx)).rejects.toThrow("That Finalization request is no longer pending");
    expect(staleApproval.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/finalization`);
  });

  test("lists durable record versions and downloads retained files", async () => {
    const revisionId = "rev001";
    const revisionPage = {
      status: {
        enabled: true,
        status: "active",
        activatedAt: "2026-07-20T10:00:00.000Z",
        baselineCompletedAt: "2026-07-20T10:01:00.000Z",
        baseline: { captured: 1, total: 1 },
      },
      items: [
        {
          id: revisionId,
          revision: 2,
          action: "updated",
          recordVersion: 2,
          data: { [fieldId]: "Octavia E. Butler" },
          files: [
            {
              id: fileId,
              fieldId,
              position: 0,
              filename: "cover.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
              sha256: "abc123",
            },
          ],
          changedFieldIds: [fieldId],
          deletedAt: null,
          actorDisplayName: "Ada",
          actorAvatarHash: null,
          createdAt: "2026-07-20T10:02:00.000Z",
          fields: [],
        },
      ],
      nextCursor: "rev000",
    };
    const listed = createContext(
      ["records", "versions", baseId, "Authors", recordId],
      { limit: "10", cursor: "rev010" },
      [jsonResponse(resolved(table, recordId)), jsonResponse(revisionPage)],
      { output: "json" },
    );

    await gridsCli.run(listed.ctx);

    expect(listed.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/versions?cursor=rev010&limit=10`);
    expect(listed.jsonValues).toEqual([revisionPage]);

    const dir = await mkdtemp(join(tmpdir(), "grids-cli-version-"));
    const out = join(dir, "cover.txt");
    try {
      const downloaded = createContext(["records", "versions", "download", baseId, "Authors", recordId, revisionId, fileId], { out }, [
        jsonResponse(resolved(table, recordId)),
        new Response("hello"),
      ]);

      await gridsCli.run(downloaded.ctx);

      expect(downloaded.calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}/versions/${revisionId}/files/${fileId}`);
      expect(await readFile(out, "utf8")).toBe("hello");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test.each(["ls", "query"])("records %s links only live results in JSONL", async (verb) => {
    const deleted = { ...record, id: "gone01", deletedAt: "2026-07-20T10:00:00.000Z" };
    const payload = { items: [record, deleted], nextCursor: null };
    const { ctx, jsonValues } = createContext(
      ["records", verb, baseId, "Authors"],
      verb === "ls" ? { "include-deleted": true } : { body: '{"includeDeleted":true}' },
      [jsonResponse(resolved(table)), jsonResponse(payload)],
      { output: "jsonl" },
    );
    await gridsCli.run(ctx);
    const linked = { ...record, permalink: `http://cloud.test/open/grids.record/~${record.id}` };
    if (verb === "ls") {
      expect(jsonValues).toMatchObject([{ id: record.id, permalink: linked.permalink }, { id: deleted.id }]);
      expect(jsonValues[1]).not.toHaveProperty("permalink");
    } else expect(jsonValues).toEqual([{ ...payload, items: [linked, deleted] }]);
  });

  test("loads a deleted record explicitly without a permalink", async () => {
    const { ctx, calls, jsonValues } = createContext(["records", "show", baseId, "Authors", recordId], { "deleted-only": true }, [
      jsonResponse(resolved(table, recordId)),
      jsonResponse({ ...record, deletedAt: "2026-07-20T10:00:00.000Z" }),
    ]);

    ctx.options.output = "json";
    await gridsCli.run(ctx);

    expect(calls.at(-1)?.path).toBe(`/api/grids/records/${tableId}/${recordId}?deletedOnly=true`);
    expect(jsonValues).toEqual([{ ...record, deletedAt: "2026-07-20T10:00:00.000Z" }]);
  });

  test("sends audit answers through update, trash, and restore contracts", async () => {
    const audit = { [auditQuestionId]: "Annual inventory review" };
    const update = createContext(
      ["records", "set", baseId, "Authors", recordId],
      { body: JSON.stringify({ [fieldId]: "Octavia Butler" }), audit: JSON.stringify(audit), "if-version": "3" },
      [jsonResponse(resolved(table, recordId)), jsonResponse({ ...record, data: { [fieldId]: "Octavia Butler" } })],
    );

    await gridsCli.run(update.ctx);

    expect(update.calls[1]?.path).toBe(`/api/grids/records/${tableId}/${recordId}`);
    expect(update.calls[1]?.init?.method).toBe("PATCH");
    expect(new Headers(update.calls[1]?.init?.headers).get("If-Match")).toBe("3");
    expect(JSON.parse(String(update.calls[1]?.init?.body))).toEqual({
      values: { [fieldId]: "Octavia Butler" },
      audit: { answers: audit },
    });

    const unguarded = createContext(
      ["records", "set", baseId, "Authors", recordId],
      { body: JSON.stringify({ [fieldId]: "Octavia Butler" }) },
      [jsonResponse(resolved(table, recordId)), jsonResponse({ ...record, data: { [fieldId]: "Octavia Butler" } })],
    );
    await gridsCli.run(unguarded.ctx);
    expect(new Headers(unguarded.calls[1]?.init?.headers).has("If-Match")).toBe(false);

    const invalidVersion = createContext(
      ["records", "set", baseId, "Authors", recordId],
      { body: JSON.stringify({ [fieldId]: "Octavia Butler" }), "if-version": "0" },
      [jsonResponse(resolved(table, recordId))],
    );
    await expect(gridsCli.run(invalidVersion.ctx)).rejects.toThrow(/if-version.*at least 1/i);

    const remove = createContext(["records", "rm", baseId, "Authors", recordId], { audit: JSON.stringify(audit), yes: true }, [
      jsonResponse(resolved(table, recordId)),
      new Response(null, { status: 204 }),
    ]);

    await gridsCli.run(remove.ctx);

    expect(remove.calls[1]?.path).toBe(`/api/grids/records/${tableId}/${recordId}/trash`);
    expect(remove.calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(remove.calls[1]?.init?.body))).toEqual({ audit: { answers: audit } });

    const restore = createContext(["records", "restore", baseId, "Authors", recordId], { audit: JSON.stringify(audit) }, [
      jsonResponse(resolved(table, recordId)),
      new Response(null, { status: 204 }),
    ]);

    await gridsCli.run(restore.ctx);

    expect(restore.calls[1]?.path).toBe(`/api/grids/records/${tableId}/${recordId}/restore`);
    expect(restore.calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(restore.calls[1]?.init?.body))).toEqual({ audit: { answers: audit } });
  });

  test("browses Combined audit entries with server-side filters and cursors", async () => {
    const payload = {
      items: [
        {
          id: "45454545-4545-4545-8545-454545454545",
          baseId,
          tableId: combinedTableId,
          recordId,
          userId: null,
          userDisplayName: null,
          action: "deleted",
          diff: null,
          context: {
            operation: "delete",
            answers: [{ label: "Deletion reason", type: "longtext", required: true, value: "Retired" }],
          },
          ip: null,
          userAgent: null,
          createdAt: "2026-07-20T10:00:00.000Z",
          source: { ref: "0", baseName: "Regional inventory", tableName: "Items" },
          recordDeletedAt: "2026-07-20T10:00:00.000Z",
        },
      ],
      sources: [{ ref: "0", baseName: "Regional inventory", tableName: "Items" }],
      nextCursor: "next-page",
    };
    const { ctx, calls, jsonValues } = createContext(
      ["records", "audit", "list", baseId, "All authors"],
      { action: "deleted", source: "0", cursor: "current-page", limit: "25" },
      [jsonResponse(resolved(combinedTable)), jsonResponse(payload)],
      { output: "json" },
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=All+authors`,
      `/api/grids/records/by-table/${combinedTableId}/audit?sourceRef=0&action=deleted&cursor=current-page&limit=25`,
    ]);
    expect(jsonValues).toEqual([payload]);
  });

  test("shows declared audit answers in the default Combined audit table", async () => {
    const payload = {
      items: [
        {
          id: "45454545-4545-4545-8545-454545454545",
          baseId,
          tableId: combinedTableId,
          recordId,
          userId: null,
          userDisplayName: null,
          action: "deleted",
          diff: { [fieldId]: { old: "Camera", new: null } },
          context: {
            operation: "delete",
            answers: [{ label: "Deletion reason", type: "longtext", required: true, value: "Retired" }],
          },
          ip: null,
          userAgent: null,
          createdAt: "2026-07-20T10:00:00.000Z",
          source: { ref: "0", baseName: "Regional inventory", tableName: "Items" },
          recordDeletedAt: "2026-07-20T10:00:00.000Z",
        },
      ],
      sources: [],
      nextCursor: null,
    };
    const { ctx, tables } = createContext(["records", "audit", "list", baseId, "All authors"], {}, [
      jsonResponse(resolved(combinedTable)),
      jsonResponse(payload),
    ]);

    await gridsCli.run(ctx);

    expect(tables[0]?.[0]).toMatchObject({
      answers: "Deletion reason: Retired",
      changes: 1,
    });
  });

  test("imports records atomically through the backend import endpoint", async () => {
    const body = [{ [fieldId]: "Octavia Butler" }];
    const { ctx, calls, tables } = createContext(["records", "import", baseId, "Authors"], { body: JSON.stringify(body) }, [
      jsonResponse(resolved(table)),
      jsonResponse({ items: [{ ...record, data: body[0] }] }, 201),
    ]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/records/by-table/${tableId}/import`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ items: body });
    expect(tables[0]?.[0]).toMatchObject({ id: recordId, [fieldId]: "Octavia Butler" });
  });

  test("exports records to a requested output file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grids-cli-export-"));
    const out = join(dir, "authors.json");
    try {
      const { ctx, calls, lines } = createContext(["records", "export", baseId, "Authors"], { format: "json", limit: "50", out }, [
        jsonResponse(resolved(table)),
        new Response("[]", { headers: { "Content-Type": "application/json" } }),
      ]);

      await gridsCli.run(ctx);

      expect(calls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors`,
        `/api/grids/records/by-table/${tableId}/export`,
      ]);
      expect(calls[1]?.init?.method).toBe("POST");
      expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ format: "json", query: { limit: 50 } });
      expect(lines).toEqual([`Wrote ${out}.`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("manages record file-field blobs", async () => {
    const {
      ctx: listCtx,
      calls: listCalls,
      tables,
    } = createContext(["records", "files", "list", baseId, "Authors", recordId, "Name"], {}, [
      jsonResponse(resolved(table, recordId)),
      jsonResponse([field]),
      jsonResponse({ items: [gridFile] }),
    ]);

    await gridsCli.run(listCtx);

    expect(listCalls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
      `/api/grids/fields/by-table/${tableId}`,
      `/api/grids/records/${tableId}/${recordId}/files/${fieldId}`,
    ]);
    expect(tables[0]?.[0]).toMatchObject({ id: fileId, filename: "cover.txt", mimeType: "text/plain" });

    const dir = await mkdtemp(join(tmpdir(), "grids-cli-file-"));
    const source = join(dir, "cover.txt");
    const out = join(dir, "cover-copy.txt");
    await writeFile(source, "hello");
    try {
      const {
        ctx: uploadCtx,
        calls: uploadCalls,
        lines: uploadLines,
      } = createContext(["records", "files", "upload", baseId, "Authors", recordId, "Name", source], {}, [
        jsonResponse(resolved(table, recordId)),
        jsonResponse([field]),
        jsonResponse(gridFile, 201),
      ]);

      await gridsCli.run(uploadCtx);

      expect(uploadCalls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
        `/api/grids/fields/by-table/${tableId}`,
        `/api/grids/records/${tableId}/${recordId}/files/${fieldId}`,
      ]);
      expect(uploadCalls[2]?.init?.method).toBe("POST");
      const form = uploadCalls[2]?.init?.body as FormData;
      const file = form.get("file") as File;
      expect(file.name).toBe("cover.txt");
      expect(await file.text()).toBe("hello");
      expect(uploadLines).toEqual([`Uploaded cover.txt (${fileId}).`]);

      const {
        ctx: downloadCtx,
        calls: downloadCalls,
        lines: downloadLines,
      } = createContext(["records", "files", "download", baseId, "Authors", recordId, "Name", fileId], { out }, [
        jsonResponse(resolved(table, recordId)),
        jsonResponse([field]),
        new Response("hello"),
      ]);

      await gridsCli.run(downloadCtx);

      expect(downloadCalls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
        `/api/grids/fields/by-table/${tableId}`,
        `/api/grids/records/${tableId}/${recordId}/files/${fieldId}/${fileId}/content`,
      ]);
      expect(await readFile(out, "utf8")).toBe("hello");
      expect(downloadLines).toEqual([`Wrote ${out}.`]);

      const {
        ctx: deleteCtx,
        calls: deleteCalls,
        lines: deleteLines,
      } = createContext(["records", "files", "delete", baseId, "Authors", recordId, "Name", fileId], { yes: true }, [
        jsonResponse(resolved(table, recordId)),
        jsonResponse([field]),
        new Response(null, { status: 204 }),
      ]);

      await gridsCli.run(deleteCtx);

      expect(deleteCalls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
        `/api/grids/fields/by-table/${tableId}`,
        `/api/grids/records/${tableId}/${recordId}/files/${fieldId}/${fileId}`,
      ]);
      expect(deleteCalls[2]?.init?.method).toBe("DELETE");
      expect(deleteLines).toEqual([`Removed attachment ${fileId} from the current record.`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("record create help points agents to the shape command", async () => {
    const { ctx, lines } = createContext(["records", "add", "help"]);

    await gridsCli.run(ctx);

    expect(lines[0]).toContain("cld grids records shape Bookshop:Authors --json");
    expect(lines[0]).toContain("Pass a JSON object keyed by field public id.");
  });

  test("prints agent-ready references for GQL, formulas, templates, and workflows", async () => {
    const gql = createContext(["gql", "reference"], {}, [], { output: "json" });
    const formulas = createContext(["formulas", "reference"], {}, [], { output: "json" });
    const documents = createContext(["document-templates", "reference"], {}, [], { output: "json" });
    const email = createContext(["email-templates", "reference"], {}, [], { output: "json" });
    const workflows = createContext(["workflows", "reference"], {}, [], { output: "json" });

    await gridsCli.run(gql.ctx);
    await gridsCli.run(formulas.ctx);
    await gridsCli.run(documents.ctx);
    await gridsCli.run(email.ctx);
    await gridsCli.run(workflows.ctx);

    expect(gql.jsonValues[0]).toMatchObject({ clauses: expect.arrayContaining(["from table <table-ref> [as alias]"]) });
    expect(formulas.jsonValues[0]).toMatchObject({
      functions: expect.arrayContaining([expect.objectContaining({ name: "LEN", signature: "LEN(text)" })]),
    });
    expect(documents.jsonValues[0]).toMatchObject({
      liquidData: expect.arrayContaining(["record.id", "document.number", "business.legalName"]),
    });
    expect(email.jsonValues[0]).toMatchObject({
      fields: expect.objectContaining({ html: "Liquid HTML email body. There is no plain-text fallback field." }),
    });
    const workflowReference = structuredClone(workflows.jsonValues[0]);
    expect(workflowReference).toMatchObject({
      language: expect.objectContaining({
        limits: expect.objectContaining({ maxSteps: 1_000, maxLoopItems: 10_000 }),
        inputs: expect.arrayContaining([expect.objectContaining({ kind: "record", config: expect.any(Object) })]),
        triggers: expect.arrayContaining([expect.objectContaining({ kind: "schedule", config: expect.any(Object) })]),
        actions: expect.arrayContaining([
          expect.objectContaining({ kind: "httpRequest", effect: "ambiguous-external", dryRun: "validate" }),
        ]),
      }),
      values: expect.objectContaining({
        dynamic: expect.stringContaining("${{ inputs.name }}"),
        dedicatedReferences: expect.stringContaining("record: inputs.item"),
      }),
      example: expect.stringContaining("value: ${{ now() }}"),
    });
    expect((email.jsonValues[0] as { example: { step: string } }).example.step).toContain("email: ${{ inputs.email }}");
  });

  test("checks formulas through the backend compiler", async () => {
    const { ctx, calls, tables } = createContext(["formulas", "check", baseId, "Authors"], { expression: "LEN(Name)" }, [
      jsonResponse(resolved(table)),
      jsonResponse({
        ok: true,
        diagnostics: [],
        fields: [field],
        rows: [{ recordId, values: { [fieldId]: "Ursula K. Le Guin" }, result: 18 }],
      }),
    ]);

    const exitCode = await gridsCli.run(ctx);

    expect(exitCode).toBe(0);
    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/formulas/by-table/${tableId}/check`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ expression: "LEN(Name)" });
    expect(tables[0]).toEqual([{ recordId, result: "18" }]);
  });

  test("creates GQL-backed views", async () => {
    const { ctx, calls, lines } = createContext(
      ["views", "create", baseId, "Authors"],
      { name: "Recent authors", source: "from table Authors" },
      [jsonResponse(resolved(table)), jsonResponse(view, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/views/by-table/${tableId}`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      name: "Recent authors",
      source: "from table Authors",
    });
    expect(lines).toEqual(["Created view Recent authors (view1A). http://cloud.test/open/grids.view/~view1A"]);
  });

  test("exposes forms and Apps in top-level help", async () => {
    const { ctx, lines } = createContext(["help"]);

    await gridsCli.run(ctx);

    expect(lines[0]).toContain("access");
    expect(lines[0]).toContain("formulas");
    expect(lines[0]).toContain("forms");
    expect(lines[0]).toContain("apps");
    expect(lines[0]).toContain("templates");
    expect(lines[0]).toContain("documents");
    expect(lines[0]).toContain("snapshots");
  });

  test("sets direct Base access", async () => {
    const { ctx, calls, lines } = createContext(
      ["access", "set", "base", baseId],
      { user: accessEntry.principal.userId, permission: "write" },
      [jsonResponse(resolved()), jsonResponse([accessEntry]), new Response(null, { status: 204 })],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/access/by-base/${baseId}`,
      `/api/grids/access/${accessId}`,
    ]);
    expect(calls[2]?.init?.method).toBe("PATCH");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ permission: "write" });
    expect(lines).toEqual([`Updated ${accessId} to write.`]);
  });

  test("grants public read access to a Grids App", async () => {
    const { ctx, calls, lines } = createContext(
      ["access", "grant", "app", baseId, "Public catalog"],
      { public: true, permission: "read" },
      [jsonResponse(resolved()), jsonResponse([customApp]), jsonResponse({ accessId }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/apps/by-base/${baseId}`,
      `/api/grids/access/by-custom-app/${customAppId}`,
    ]);
    expect(calls[2]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      principal: { type: "public" },
      permission: "read",
    });
    expect(lines).toEqual(["Granted read on Public catalog (app01A)."]);
  });

  test("documents resource-specific access principals", async () => {
    const { ctx, jsonValues } = createContext(["access", "reference"], {}, [], { output: "json" });

    await gridsCli.run(ctx);

    expect(jsonValues[0]).toMatchObject({
      resourceTypes: [
        {
          type: "base",
          permissions: ["read", "write", "admin", "none"],
          principals: ["user", "group", "service_account", "authenticated"],
        },
        { type: "app", permissions: ["read", "none"], principals: ["user", "group", "service_account", "authenticated", "public"] },
      ],
    });
  });

  for (const resourceType of ["base", "app"] as const) {
    for (const kind of ["standalone", "agent"] as const) {
      test(`grants ${resourceType} access to a named ${kind} account`, async () => {
        const serviceAccount = {
          id: "45454545-4545-4545-8545-454545454545",
          name: "Grids integration",
          kind,
          status: "active",
          delegatedUserId: null,
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
        const { ctx, calls } = createContext(
          ["access", "grant", resourceType, baseId, ...(resourceType === "app" ? [customAppId] : [])],
          { "service-account": serviceAccount.name, permission: "read" },
          [
            jsonResponse(resolved()),
            ...(resourceType === "app" ? [jsonResponse([{ id: customAppId, name: "Catalog" }])] : []),
            jsonResponse({ items: [{ kind: "service_account", serviceAccount }], pagination: { has_next: false } }),
            jsonResponse({ accessId }, 201),
          ],
        );

        await gridsCli.run(ctx);
        const search = new URL(calls.at(-2)!.path, "http://cloud.test");
        expect(search.pathname).toBe("/api/accounts/entities");
        expect(search.searchParams.get("kinds")).toBe("service_account");
        expect(search.searchParams.get("search")).toBe(serviceAccount.name);
        expect(calls.at(-1)?.path).toBe(
          resourceType === "base" ? `/api/grids/access/by-base/${baseId}` : `/api/grids/access/by-custom-app/${customAppId}`,
        );
        expect(calls.at(-1)?.init?.method).toBe("POST");
        expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual({
          principal: { type: "service_account", serviceAccountId: serviceAccount.id },
          permission: "read",
        });
      });
    }
  }

  test("creates custom forms for resolved tables", async () => {
    const { ctx, calls, lines } = createContext(
      ["forms", "create", baseId, "Authors"],
      { name: "Author intake", config: JSON.stringify(form.config), public: true },
      [jsonResponse(resolved(table)), jsonResponse({ ...form, publicToken: "pub_test" }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/forms/by-table/${tableId}`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      name: "Author intake",
      config: form.config,
      isPublic: true,
    });
    expect(lines).toEqual(["Created form Author intake (frm01A)."]);
  });

  test("submits forms through resolved table-scoped names", async () => {
    const { ctx, calls, lines } = createContext(
      ["forms", "submit", baseId, "Authors", "Author intake"],
      { body: JSON.stringify({ [fieldId]: "N. K. Jemisin" }) },
      [jsonResponse(resolved(table)), jsonResponse([form]), jsonResponse({ recordId }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/forms/by-table/${tableId}`,
      `/api/grids/forms/${formId}/submit`,
    ]);
    expect(calls[2]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ [fieldId]: "N. K. Jemisin" });
    expect(lines).toEqual([`Created record ${recordId}. http://cloud.test/open/grids.record/~${recordId}`]);
  });

  test("edits through a Form with explicit target, versions and retry key", async () => {
    const body = {
      version: 2,
      idempotencyKey: "edit-author-1",
      data: { [fieldId]: "Updated author" },
      inlineUpdates: { LINES1: [{ recordId: "CHILD1", version: 1, data: { TEXT01: "Updated line" } }] },
    };
    const { ctx, calls, lines } = createContext(
      ["forms", "submit", baseId, "Authors", "Author intake"],
      { body: JSON.stringify(body), record: recordId, yes: true },
      [jsonResponse(resolved(table)), jsonResponse([form]), jsonResponse({ recordId })],
    );
    await gridsCli.run(ctx);
    expect(calls.at(-1)?.path).toBe(`/api/grids/forms/${formId}/records/${recordId}`);
    expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual(body);
    expect(lines).toEqual([`Saved record ${recordId}.`]);
  });

  test("does not submit a Form edit without confirmation or a versioned payload", async () => {
    const denied = createContext(["forms", "submit"], { record: recordId });
    await expect(gridsCli.run(denied.ctx)).rejects.toThrow("Pass --yes");
    expect(denied.calls).toHaveLength(0);
    const stale = createContext(
      ["forms", "submit", baseId, "Authors", "Author intake"],
      { record: recordId, yes: true, body: JSON.stringify({ data: {} }) },
      [jsonResponse(resolved(table)), jsonResponse([form])],
    );
    await expect(gridsCli.run(stale.ctx)).rejects.toThrow("positive version");
    expect(stale.calls.every((call) => !call.init?.method || call.init.method === "GET")).toBe(true);
  });

  test("rejects form UUID references", async () => {
    const uuid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const { ctx } = createContext(["forms", "get", baseId], { table: "Authors", form: uuid }, [
      jsonResponse(resolved(table)),
      jsonResponse([form]),
    ]);

    await expect(gridsCli.run(ctx)).rejects.toThrow("form references do not accept UUIDs");
  });

  test("creates document templates for resolved tables", async () => {
    const { ctx, calls, lines } = createContext(
      ["document-templates", "create", baseId, "Authors"],
      {
        name: "Invoice",
        source: documentTemplate.source,
        html: documentTemplate.renderer.body,
        "number-template": documentTemplate.renderer.numberTemplate,
        "filename-template": documentTemplate.renderer.filenameTemplate,
      },
      [jsonResponse(resolved(table)), jsonResponse(documentTemplate, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/documents/templates/by-table/${tableId}`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      name: "Invoice",
      source: documentTemplate.source,
      renderer: documentTemplate.renderer,
    });
    expect(lines).toEqual(["Created document template Invoice (doc01A)."]);
  });

  test("resolves document template names through table-scoped admin lists", async () => {
    const { ctx, calls, jsonValues } = createContext(
      ["document-templates", "get", baseId, "Authors", "Invoice"],
      {},
      [jsonResponse(resolved(table)), jsonResponse([documentTemplate])],
      { output: "json" },
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/documents/templates/by-table/${tableId}/full`,
    ]);
    expect(jsonValues).toEqual([{ ...documentTemplate, id: documentTemplate.id }]);
  });

  test("generates stored documents from document templates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grids-cli-document-"));
    const out = join(dir, "invoice.pdf");
    try {
      const { ctx, calls, lines } = createContext(
        ["documents", "generate", baseId, "Authors", "Invoice"],
        { record: recordId, tag: ["invoice"], "idempotency-key": "invoice-001", out },
        [jsonResponse(resolved(table)), jsonResponse([documentTemplate]), new Response("PDF")],
      );

      await gridsCli.run(ctx);

      expect(calls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors`,
        `/api/grids/documents/templates/by-table/${tableId}?min=read`,
        `/api/grids/documents/templates/${documentTemplateId}/generate`,
      ]);
      expect(calls[2]?.init?.method).toBe("POST");
      expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
        recordId,
        tags: ["invoice"],
        idempotencyKey: "invoice-001",
      });
      expect(lines).toEqual([`Wrote ${out}.`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("lists installed renderers and Base Documents through the canonical endpoints", async () => {
    const renderer = { id: "de.zugferd.en16931", version: 1, title: "German E-Invoice", description: "" };
    const renderers = createContext(["documents", "renderers"], {}, [jsonResponse([renderer])]);
    await gridsCli.run(renderers.ctx);
    expect(renderers.calls.map((call) => call.path)).toEqual(["/api/grids/documents/renderers"]);
    expect(renderers.tables[0]?.[0]).toMatchObject({ id: renderer.id, version: 1 });

    const documents = createContext(["documents", "list", baseId], { limit: "25" }, [
      jsonResponse(resolved()),
      jsonResponse({ items: [document], cursor: "next", hasMore: true }),
    ]);
    await gridsCli.run(documents.ctx);
    expect(documents.calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/documents/by-base/${baseId}?sort=newest&limit=25`,
    ]);
    expect(documents.tables[0]?.[0]).toMatchObject({ id: documentId, number: document.number });
    expect(documents.lines).toContain("next cursor: next");

    const filtered = createContext(
      ["documents", "list", baseId],
      { workflow: "FLOW01", template: "TMPL01", "media-type": "application/zip", sort: "name", q: "bundle" },
      [jsonResponse(resolved()), jsonResponse({ items: [], cursor: null, hasMore: false })],
    );
    await gridsCli.run(filtered.ctx);
    expect(filtered.calls.at(-1)?.path).toBe(
      `/api/grids/documents/by-base/${baseId}?q=bundle&workflow=FLOW01&template=TMPL01&mediaType=application%2Fzip&sort=name`,
    );

    const contents = createContext(["documents", "contents", documentId], { limit: "2" }, [
      jsonResponse({
        items: [{ path: "a/x.pdf", sizeBytes: 3, documentId: "DOC002", artifactKey: "pdf", downloadUrl: "/x" }],
        total: 1,
        hasMore: false,
      }),
    ]);
    await gridsCli.run(contents.ctx);
    expect(contents.calls.map((call) => call.path)).toEqual([`/api/grids/documents/${documentId}/contents?limit=2`]);
    expect(contents.tables[0]?.[0]).toMatchObject({ path: "a/x.pdf", documentId: "DOC002" });
  });

  test("gets Documents and downloads a named artifact", async () => {
    const get = createContext(["documents", "get", documentId], {}, [jsonResponse(document)], { output: "json" });
    await gridsCli.run(get.ctx);
    expect(get.calls.map((call) => call.path)).toEqual([`/api/grids/documents/${documentId}`]);
    expect(get.jsonValues).toEqual([{ ...document, permalink: `http://cloud.test/open/grids.document/~${document.id}` }]);

    const dir = await mkdtemp(join(tmpdir(), "grids-cli-document-artifact-"));
    const out = join(dir, "factur-x.xml");
    try {
      const download = createContext(["documents", "download-artifact", documentId, "structured"], { out }, [new Response("<xml />")]);
      await gridsCli.run(download.ctx);
      expect(download.calls.map((call) => call.path)).toEqual([`/api/grids/documents/${documentId}/artifacts/structured`]);
      expect(await readFile(out, "utf8")).toBe("<xml />");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("requires an explicit stable retry key before generating a Document", async () => {
    const { ctx, calls } = createContext(["documents", "generate", baseId, "Authors", "Invoice"], { record: recordId }, [
      jsonResponse(resolved(table)),
      jsonResponse([documentTemplate]),
    ]);
    await expect(gridsCli.run(ctx)).rejects.toThrow("Missing stable retry key");
    expect(calls).toHaveLength(2);
  });

  test("previews unsaved document template drafts as data", async () => {
    const { ctx, calls, jsonValues } = createContext(
      ["document-templates", "preview-draft-data", baseId, "Authors"],
      {
        record: recordId,
        source: documentTemplate.source,
        html: documentTemplate.renderer.body,
        "number-template": documentTemplate.renderer.numberTemplate,
        "filename-template": documentTemplate.renderer.filenameTemplate,
      },
      [jsonResponse(resolved(table)), jsonResponse({ html: "<p>Rendered</p>", data: { record: { id: recordId } }, columns: [], rows: [] })],
      { output: "json" },
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/documents/templates/by-table/${tableId}/preview-data-draft`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      recordId,
      source: documentTemplate.source,
      renderer: documentTemplate.renderer,
    });
    expect(jsonValues[0]).toMatchObject({ html: "<p>Rendered</p>" });
  });

  test("previews saved document template drafts as PDFs with override output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grids-cli-draft-pdf-"));
    const out = join(dir, "draft.pdf");
    try {
      const { ctx, calls, lines } = createContext(
        ["document-templates", "preview-draft-pdf", baseId, "Authors", "Invoice"],
        { record: recordId, out, html: "<p>{{ record.id }}</p>" },
        [jsonResponse(resolved(table)), jsonResponse([documentTemplate]), new Response("PDF")],
      );

      await gridsCli.run(ctx);

      expect(calls.map((call) => call.path)).toEqual([
        `/api/grids/resolve?base=${baseId}&table=Authors`,
        `/api/grids/documents/templates/by-table/${tableId}/full`,
        `/api/grids/documents/templates/${documentTemplateId}/preview-draft`,
      ]);
      expect(calls[2]?.init?.method).toBe("POST");
      expect(JSON.parse(String(calls[2]?.init?.body))).toMatchObject({
        recordId,
        source: documentTemplate.source,
        renderer: {
          ...documentTemplate.renderer,
          body: "<p>{{ record.id }}</p>",
        },
      });
      expect(await readFile(out, "utf8")).toBe("PDF");
      expect(lines).toEqual([`Wrote ${out}.`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("lists generated Documents by template and exposes no mutable update command", async () => {
    const {
      ctx: listCtx,
      calls: listCalls,
      tables,
    } = createContext(["documents", "list-by-template", baseId, "Authors", "Invoice"], { tag: ["invoice"], limit: "25" }, [
      jsonResponse(resolved(table)),
      jsonResponse([documentTemplate]),
      jsonResponse({ items: [document], limit: 25 }),
    ]);

    await gridsCli.run(listCtx);

    expect(listCalls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors`,
      `/api/grids/documents/templates/by-table/${tableId}?min=read`,
      `/api/grids/documents/by-template/${documentTemplateId}?tags=invoice&limit=25`,
    ]);
    expect(tables[0]?.[0]).toMatchObject({ id: "run01A", filename: "invoice.pdf" });

    const update = createContext(["documents", "update", documentId], {}, []);
    await expect(gridsCli.run(update.ctx)).rejects.toThrow("Unknown grids command");
    expect(update.calls).toHaveLength(0);
  });

  test("creates public links for generated documents", async () => {
    const { ctx, calls, lines } = createContext(
      ["documents", "links", "create", documentId],
      { "expires-in": "7d", comment: "Customer download" },
      [jsonResponse({ link: documentLink, url: "https://cloud.test/d/doc-token" }, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([`/api/grids/documents/${documentId}/links`]);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ expiresIn: "7d", comment: "Customer download" });
    expect(lines).toEqual(["https://cloud.test/d/doc-token"]);
  });

  test("creates, lists, and reads manual record snapshots", async () => {
    const {
      ctx: createCtx,
      calls: createCalls,
      lines: createLines,
    } = createContext(["snapshots", "create", baseId, "Authors", recordId], {}, [
      jsonResponse(resolved(table, recordId)),
      jsonResponse({ snapshot: recordSnapshot }, 201),
    ]);

    await gridsCli.run(createCtx);

    expect(createCalls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
      `/api/grids/documents/snapshots/by-record/${tableId}/${recordId}`,
    ]);
    expect(createCalls[1]?.init?.method).toBe("POST");
    expect(createLines).toEqual([`Created snapshot ${snapshotId}.`]);

    const {
      ctx: listCtx,
      calls: listCalls,
      tables,
    } = createContext(["snapshots", "list", baseId, "Authors", recordId], {}, [
      jsonResponse(resolved(table, recordId)),
      jsonResponse({ items: [recordSnapshot] }),
    ]);

    await gridsCli.run(listCtx);

    expect(listCalls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}&table=Authors&record=${recordId}`,
      `/api/grids/documents/snapshots/by-record/${tableId}/${recordId}`,
    ]);
    expect(tables[0]?.[0]).toMatchObject({ id: snapshotId, recordId, tableId });

    const {
      ctx: getCtx,
      calls: getCalls,
      jsonValues,
    } = createContext(["snapshots", "get", snapshotId], {}, [jsonResponse(recordSnapshot)], {
      output: "json",
    });

    await gridsCli.run(getCtx);

    expect(getCalls.map((call) => call.path)).toEqual([`/api/grids/documents/snapshots/${snapshotId}`]);
    expect(jsonValues).toEqual([recordSnapshot]);
  });

  test("rejects document template UUID references", async () => {
    const uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { ctx } = createContext(["document-templates", "get", baseId, "Authors", uuid], {}, [
      jsonResponse(resolved(table)),
      jsonResponse([documentTemplate]),
    ]);

    await expect(gridsCli.run(ctx)).rejects.toThrow("document template references do not accept UUIDs");
  });

  test("creates workflow email templates", async () => {
    const { ctx, calls, lines } = createContext(
      ["email-templates", "create", baseId],
      { name: "Reminder", subject: "Reminder", html: "<p>Hello</p>" },
      [jsonResponse(resolved()), jsonResponse(emailTemplate, 201)],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([`/api/grids/resolve?base=${baseId}`, `/api/grids/email-templates/by-base/${baseId}`]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({ name: "Reminder", subject: "Reminder", html: "<p>Hello</p>" });
    expect(lines).toEqual(["Created email template Reminder (mail1A)."]);
  });

  test("rejects email template UUID references", async () => {
    const uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { ctx } = createContext(["email-templates", "get", baseId, uuid], {}, [jsonResponse(resolved()), jsonResponse([emailTemplate])]);

    await expect(gridsCli.run(ctx)).rejects.toThrow("email template references do not accept UUIDs");
  });

  test("validates workflow YAML through the backend", async () => {
    const { ctx, calls, lines } = createContext(["workflows", "validate", baseId], { source: workflow.source }, [
      jsonResponse(resolved()),
      jsonResponse({ ok: true, plan: workflow.plan }),
    ]);

    const exitCode = await gridsCli.run(ctx);

    expect(exitCode).toBe(0);
    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/workflows/by-base/${baseId}/validate`,
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ source: workflow.source });
    expect(lines).toEqual(["Workflow YAML is valid."]);
  });

  test("uses -f as workflow YAML file for workflow create", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grids-cli-workflow-"));
    const sourceFile = join(dir, "workflow.yml");
    await writeFile(sourceFile, workflow.source);
    try {
      const { ctx, calls, lines } = createContext(["workflows", "create", baseId], { name: "Send reminder", f: sourceFile }, [
        jsonResponse(resolved()),
        jsonResponse(workflow, 201),
      ]);

      await gridsCli.run(ctx);

      expect(calls.map((call) => call.path)).toEqual([`/api/grids/resolve?base=${baseId}`, `/api/grids/workflows/by-base/${baseId}`]);
      expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({ name: "Send reminder", source: workflow.source });
      expect(lines).toEqual(["Created workflow Send reminder (wf001A)."]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("sends the resolved workflow revision when updating", async () => {
    const updated = { ...workflow, name: "Updated reminder", revision: workflow.revision + 1 };
    const { ctx, calls, lines } = createContext(["workflows", "update", baseId, workflow.id], { name: updated.name }, [
      jsonResponse(resolved()),
      jsonResponse([workflow]),
      jsonResponse(updated),
    ]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/workflows/by-base/${baseId}`,
      `/api/grids/workflows/${workflowId}`,
    ]);
    expect(new Headers(calls[2]?.init?.headers).get(WORKFLOW_REVISION_HEADER)).toBe(String(workflow.revision));
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ name: updated.name });
    expect(lines).toEqual(["Updated workflow Updated reminder (wf001A)."]);
  });

  test("rejects workflow UUID references", async () => {
    const uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { ctx } = createContext(["workflows", "get", baseId, uuid], {}, [jsonResponse(resolved()), jsonResponse([workflow])]);

    await expect(gridsCli.run(ctx)).rejects.toThrow("workflow references do not accept UUIDs");
  });

  test("invokes workflows with JSON inputs", async () => {
    const { ctx, calls, lines } = createContext(
      ["workflows", "invoke", baseId, "Send reminder"],
      { inputs: JSON.stringify({ recordId }), "idempotency-key": "reminder-1" },
      [
        jsonResponse(resolved()),
        jsonResponse([workflow]),
        jsonResponse({ runId, workflowId, revision: 1, mode: "execute", channel: "api", created: true, status: "queued" }),
      ],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/workflows/by-base/${baseId}`,
      `/api/grids/workflows/${workflowId}/invoke/cli`,
    ]);
    expect(calls[2]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ mode: "execute", inputs: { recordId }, idempotencyKey: "reminder-1" });
    expect(lines).toEqual([`Created workflow run ${runId} (queued). http://cloud.test/open/grids.workflow-run/~${runId}`]);
  });

  test("manually invokes scheduled workflows through the same CLI endpoint", async () => {
    const scheduledWorkflow = {
      ...workflow,
      source: 'triggers:\n  schedule:\n    cron: "0 8 * * *"\nsteps:\n  - setVariable:\n      name: ok\n      value: true',
    };
    const { ctx, calls, lines } = createContext(
      ["workflows", "invoke", baseId, "Send reminder"],
      { "idempotency-key": "scheduled-manual-1" },
      [
        jsonResponse(resolved()),
        jsonResponse([scheduledWorkflow]),
        jsonResponse({ runId, workflowId, revision: 1, mode: "execute", channel: "api", created: true, status: "queued" }),
      ],
    );

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([
      `/api/grids/resolve?base=${baseId}`,
      `/api/grids/workflows/by-base/${baseId}`,
      `/api/grids/workflows/${workflowId}/invoke/cli`,
    ]);
    expect(calls[2]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ mode: "execute", inputs: {}, idempotencyKey: "scheduled-manual-1" });
    expect(lines).toEqual([`Created workflow run ${runId} (queued). http://cloud.test/open/grids.workflow-run/~${runId}`]);
  });

  test("lists workflow run steps", async () => {
    const step = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      runId,
      key: "steps.0",
      sourcePath: ["steps", 0],
      iterationPath: [],
      kind: "action",
      action: "setVariable",
      mode: "execute",
      // A step completes; "succeeded" is the run's word and never appears here.
      status: "completed",
      outcome: { state: "completed", output: { ok: true } },
      executionGeneration: 1,
      startedAt: "2026-07-07T00:00:00.000Z",
      finishedAt: "2026-07-07T00:00:01.000Z",
    };
    const { ctx, calls, tables } = createContext(["workflow-runs", "steps", runId], {}, [jsonResponse({ items: [step] })]);

    await gridsCli.run(ctx);

    expect(calls.map((call) => call.path)).toEqual([`/api/grids/workflows/runs/${runId}/steps`]);
    expect(tables[0]).toEqual([
      {
        key: "steps.0",
        path: "steps.0",
        iteration: "",
        kind: "action",
        action: "setVariable",
        status: "completed",
        attempt: 1,
        outcome: '{"state":"completed","output":{"ok":true}}',
      },
    ]);
  });

  test("requires confirmation before deleting workflow email templates", async () => {
    const { ctx } = createContext(["email-templates", "delete", baseId, "Reminder"], {}, []);

    await expect(gridsCli.run(ctx)).rejects.toThrow("Pass --yes to delete.");
  });
});

test("GQL JSONL rows link Records and preserve aggregate rows", async () => {
  const payload = {
    ok: true,
    rows: [{ recordId, tableId, values: { Name: "Example" } }, { values: { Count: 2 } }],
    columns: [],
    limit: 100,
    truncated: false,
  };
  const { ctx, jsonValues } = createContext(
    ["gql", "run"],
    { query: "from table Authors" },
    [jsonResponse(resolved()), jsonResponse(payload)],
    { output: "jsonl", defaultBase: baseId },
  );
  await gridsCli.run(ctx);
  expect(jsonValues).toEqual([
    { ...payload, rows: [{ ...payload.rows[0], permalink: `http://cloud.test/open/grids.record/~${recordId}` }, payload.rows[1]] },
  ]);
});

describe("grids v2 records CLI", () => {
  const v2Base = "11111111-1111-4111-8111-111111111111";
  const records = `/api/grids/v2/bases/${v2Base}/tables/rechnungen/records`;
  const row = { id: 12, revision: 3, state: "draft", titel: "Werkstatt Mai", betrag: 12_000, positionen: [{ menge: 2 }] };
  const bodyOf = (call: FetchCall | undefined) => JSON.parse(String(call?.init?.body));

  test("lists a page with the record's own fields and says where the next page starts", async () => {
    const page = { rows: [row], total: 3, matching: 3, groups: [], titles: {}, people: {} };
    const { ctx, calls, tables, lines } = createContext(["v2", "records", "ls", v2Base, "rechnungen"], { sort: "-betrag", limit: "1" }, [
      jsonResponse(page),
    ]);
    await gridsCli.run(ctx);
    expect(calls[0]?.path).toBe(`${records}/query`);
    expect(bodyOf(calls[0])).toEqual({ sort: { field: "betrag", direction: "desc" }, limit: 1, offset: 0 });
    expect(tables).toEqual([[{ id: "12", revision: "3", titel: "Werkstatt Mai", betrag: "12000", positionen: '[{"menge":2}]' }]]);
    expect(lines).toEqual(["1 of 3 records; next page: --offset 1."]);
  });

  test("shows, creates and changes a record at its revision", async () => {
    const show = createContext(["v2", "records", "show", v2Base, "rechnungen", "12"], {}, [jsonResponse({ record: row, people: {} })]);
    await gridsCli.run(show.ctx);
    expect(show.calls[0]?.path).toBe(`${records}/12`);
    expect(show.lines).toContain("revision: 3");

    const create = createContext(["v2", "records", "create", v2Base, "rechnungen"], { body: '{"titel":"Werkstatt Mai"}' }, [
      jsonResponse({ record: { ...row, revision: 0 } }),
    ]);
    await gridsCli.run(create.ctx);
    expect([create.calls[0]?.path, create.calls[0]?.init?.method, bodyOf(create.calls[0])]).toEqual([
      records,
      "POST",
      { values: { titel: "Werkstatt Mai" } },
    ]);
    expect(create.lines).toEqual(["Created record 12 (revision 0)."]);

    const update = createContext(["v2", "records", "update", v2Base, "rechnungen", "12"], { body: '{"betrag":12500}', revision: "3" }, [
      jsonResponse({ message: "The record changed meanwhile.", code: "RECORD_CHANGED", current: row }, 409),
    ]);
    await expect(gridsCli.run(update.ctx)).rejects.toThrow("The record changed meanwhile.");
    expect([update.calls[0]?.init?.method, bodyOf(update.calls[0])]).toEqual(["PATCH", { revision: 3, values: { betrag: 12_500 } }]);

    const list = createContext(["v2", "records", "create", v2Base, "rechnungen"], { body: "[1]" }, []);
    await expect(gridsCli.run(list.ctx)).rejects.toThrow("Values must be a JSON object keyed by field name.");
    expect(list.calls).toEqual([]);
  });

  test("finalises only with --yes, at the expected number, and previews the next number", async () => {
    const unconfirmed = createContext(["v2", "records", "finalize", v2Base, "rechnungen", "12"], { revision: "3" }, []);
    await expect(gridsCli.run(unconfirmed.ctx)).rejects.toThrow("Pass --yes to finalise the record and lock it for good.");
    expect(unconfirmed.calls).toEqual([]);

    const next = createContext(["v2", "records", "next-number", v2Base, "rechnungen"], {}, [jsonResponse({ number: "R-0042" })]);
    await gridsCli.run(next.ctx);
    expect([next.calls[0]?.path, next.lines]).toEqual([`${records}/next-number`, ["R-0042"]]);

    const finalise = createContext(
      ["v2", "records", "finalize", v2Base, "rechnungen", "12"],
      { revision: "3", "expect-number": "R-0042", yes: true },
      [jsonResponse({ record: { ...row, revision: 4, state: "final", nummer: "R-0042" } })],
    );
    await gridsCli.run(finalise.ctx);
    expect(bodyOf(finalise.calls[0])).toEqual({ revision: 3, values: {}, options: { finalize: true, expectNumber: "R-0042" } });
    expect(finalise.lines).toEqual(["Finalised record 12 (revision 4)."]);
  });

  test("reads a record's history newest first by its cursor", async () => {
    const entry = { id: 7, at: "2026-12-03T10:00:00Z", by: { id: "account:a", name: "Anna Roth", kind: "user" }, op: "update" };
    const { ctx, calls, tables, lines } = createContext(["v2", "records", "history", v2Base, "rechnungen", "12"], { before: "9" }, [
      jsonResponse({ entries: [{ ...entry, before: {}, after: {} }], next: 7 }),
    ]);
    await gridsCli.run(ctx);
    expect(calls[0]?.path).toBe(`${records}/12/history?order=newest&limit=20&before=9`);
    expect(tables).toEqual([[{ id: 7, at: entry.at, by: "Anna Roth", op: "update" }]]);
    expect(lines).toEqual(["next page: --before 7"]);
  });
});
