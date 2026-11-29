import { beforeAll, describe, expect } from "bun:test";
import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { testInfra } from "../../../../scripts/fixtures/test-infra";
import { projectPublicWorkspaceState } from "../frontend/_components/workspace/workspace-public-state";
import { loadGridsWorkspaceState } from "../frontend/_components/workspace/workspace-state";
import { postgresTest, testShortId, testUuid } from "../integration-test-utils";
import { migrate } from "../migrate";
import {
  browseDocumentsForBase,
  browseDocumentsForTemplate,
  countDocumentsByTemplate,
  documentCursorMatchesSort,
  listDocumentArchiveContents,
  listDocumentMonthsForTemplate,
  listDocumentsForBase,
  listDocumentsForWorkflow,
  loadDocumentCatalogFacets,
  loadDocumentWorkflowOrigins,
  loadPeopleNames,
} from "./document-browse";
import { provisionDocumentNumberSeries } from "./number-series";
import { insertTestWorkflow, insertTestWorkflowRun } from "./workflow-test-fixture";

beforeAll(async () => {
  if (testInfra.database) await migrate();
});

type Named = { id: string; shortId: string; name: string };

const named = (name: string): Named => ({ id: testUuid(), shortId: testShortId(), name });

const insertTable = async (baseId: string, table: Named) => {
  await sql`INSERT INTO grids.tables (id, short_id, base_id, name, position) VALUES (${table.id}::uuid, ${table.shortId}, ${baseId}::uuid, ${table.name}, 0)`;
};

const insertTemplate = async (tableId: string, template: Named) => {
  await sql`
    INSERT INTO grids.document_templates (id, short_id, table_id, name, source, renderer_kind, html, number_template, filename_template)
    VALUES (${template.id}::uuid, ${template.shortId}, ${tableId}::uuid, ${template.name}, 'from table T', 'html', '<p>x</p>', 'N-{{ series.value }}', '{{ document.number }}.pdf')
  `;
};

const insertRecord = async (baseId: string, tableId: string) => {
  const recordId = testUuid();
  const snapshotId = testUuid();
  await sql`INSERT INTO grids.records (id, short_id, table_id, data) VALUES (${recordId}::uuid, ${testShortId()}, ${tableId}::uuid, '{}'::jsonb)`;
  await sql`
    INSERT INTO grids.record_snapshots (id, short_id, base_id, table_id, record_id, root, graph)
    VALUES (${snapshotId}::uuid, ${testShortId()}, ${baseId}::uuid, ${tableId}::uuid, ${recordId}::uuid, '{"version":1}'::jsonb, '{}'::jsonb)
  `;
  return { recordId, snapshotId };
};

const insertWorkflowRun = async (baseId: string, workflow: Named) => {
  const runId = testUuid();
  const runShortId = testShortId();
  await insertTestWorkflowRun({ id: runId, shortId: runShortId, workflowId: workflow.id, baseId, state: "succeeded" });
  return { runId, runShortId };
};

type DocumentInput = {
  baseId: string;
  number: string;
  filename: string;
  mimeType: string;
  createdAt: string;
  record?: { templateId: string; tableId: string; recordId: string; snapshotId: string };
  runId?: string;
  zipEntries?: Array<{ document: string; key: string; path: string; sizeBytes: number }>;
  /** A German e-invoice: its frozen input snapshot and the totals its profile computed at issue. */
  invoice?: { snapshot: Record<string, unknown>; output: Record<string, unknown> };
};

/** One stored Document with a single primary artifact of the given media type. */
const insertDocument = async (input: DocumentInput): Promise<string> => {
  const id = testUuid();
  const fileId = testUuid();
  const key = input.mimeType.split("/")[1]!.replace(/[^a-z0-9]/g, "") || "file";
  const bytes = new TextEncoder().encode(`artifact ${input.number}`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await sql`
    INSERT INTO grids.files (id, short_id, filename, mime_type, size_bytes, sha256, bytes)
    VALUES (${fileId}::uuid, ${testShortId()}, ${input.filename}, ${input.mimeType}, ${bytes.byteLength}, ${sha256}, ${bytes})
  `;
  await sql`
    INSERT INTO grids.file_protected_references (file_id, owner_kind, owner_id, base_id, table_id, record_id)
    VALUES (${fileId}::uuid, 'document_artifact', ${id}::uuid, ${input.baseId}::uuid, ${input.record?.tableId ?? null}::uuid, ${input.record?.recordId ?? null}::uuid)
  `;
  const zip = input.zipEntries !== undefined;
  // a profile Document: an archive of the zip profile, or a German e-invoice with its snapshot and computed totals
  const profile = zip
    ? {
        id: "grids.zip",
        snapshot: { archive: "frozen" },
        output: { entries: input.zipEntries },
        validator: "grids-zip-v1",
        status: "valid",
      }
    : input.invoice
      ? { id: "de.zugferd.en16931", ...input.invoice, validator: "stdlib-0.36.1-input-rules", status: "unchecked" }
      : null;
  await sql`
    INSERT INTO grids.documents (
      id, short_id, template_id, snapshot_id, base_id, table_id, record_id, workflow_run_id, workflow_step_key,
      document_number, filename, primary_artifact_key, tags, template_snapshot, render_data,
      renderer_kind, renderer_version, template_revision, profile_id, profile_version, profile_snapshot, profile_output,
      snapshot_sha256, validator_version, validation_status, validation_report, issued_actor, created_at
    ) VALUES (
      ${id}::uuid, ${testShortId()}, ${input.record?.templateId ?? null}::uuid, ${input.record?.snapshotId ?? null}::uuid,
      ${input.baseId}::uuid, ${input.record?.tableId ?? null}::uuid, ${input.record?.recordId ?? null}::uuid,
      ${input.runId ?? null}::uuid, ${input.runId ? `step-${input.number}` : null},
      ${input.number}, ${input.filename}, ${key}, '{}'::text[], '{}'::jsonb, '{}'::jsonb,
      ${profile ? "profile" : "html"}, 'test-v1', ${sha256},
      ${profile?.id ?? null}, ${profile ? 1 : null}, ${profile?.snapshot ?? null}::jsonb,
      ${profile?.output ?? null}::jsonb,
      ${profile ? sha256 : null}, ${profile?.validator ?? null}, ${profile?.status ?? null}, ${profile ? {} : null}::jsonb,
      '{"kind":"system"}'::jsonb, ${input.createdAt}::timestamptz
    )
  `;
  await sql`INSERT INTO grids.document_artifacts (document_id, artifact_key, file_id) VALUES (${id}::uuid, ${key}, ${fileId}::uuid)`;
  return id;
};

const shortIdOf = async (documentId: string) => {
  const [row] = await sql<Array<{ short_id: string }>>`SELECT short_id FROM grids.documents WHERE id = ${documentId}::uuid`;
  return row!.short_id;
};

/**
 * Two Bases. Base A: tables Invoices and Payments, a template on each, two
 * workflows, and PDF, CSV and ZIP Documents from templates, workflows or both.
 * Base B mirrors one of each so every filter must stay inside its Base.
 */
const insertCatalog = async () => {
  const baseA = testUuid();
  const baseB = testUuid();
  await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${baseA}::uuid, ${testShortId()}, 'Catalog A'), (${baseB}::uuid, ${testShortId()}, 'Catalog B')`;
  const invoices = named("Invoices");
  const payments = named("Payments");
  const otherTable = named("Invoices");
  await insertTable(baseA, invoices);
  await insertTable(baseA, payments);
  await insertTable(baseB, otherTable);
  const invoicePdf = named("Invoice PDF");
  const receipt = named("Receipt");
  const otherTemplate = named("Invoice PDF");
  await insertTemplate(invoices.id, invoicePdf);
  await insertTemplate(payments.id, receipt);
  await insertTemplate(otherTable.id, otherTemplate);
  const monthly = named("Monthly export");
  const reminders = named("Reminders");
  const otherWorkflow = named("Monthly export");
  for (const [baseId, workflow] of [
    [baseA, monthly],
    [baseA, reminders],
    [baseB, otherWorkflow],
  ] as const) {
    await insertTestWorkflow({ id: workflow.id, shortId: workflow.shortId, baseId, name: workflow.name, source: "steps: []" });
  }
  const monthlyRun = await insertWorkflowRun(baseA, monthly);
  const reminderRun = await insertWorkflowRun(baseA, reminders);
  const otherRun = await insertWorkflowRun(baseB, otherWorkflow);
  const invoice = await insertRecord(baseA, invoices.id);
  const payment = await insertRecord(baseA, payments.id);
  const otherRecord = await insertRecord(baseB, otherTable.id);

  const invoiceBinding = { templateId: invoicePdf.id, tableId: invoices.id, ...invoice };
  const d1 = await insertDocument({
    baseId: baseA,
    number: "A-1",
    filename: "b-invoice.pdf",
    mimeType: "application/pdf",
    createdAt: "2026-09-01T08:00:00Z",
    record: invoiceBinding,
  });
  const d2 = await insertDocument({
    baseId: baseA,
    number: "A-2",
    filename: "a-invoice.pdf",
    mimeType: "application/pdf",
    createdAt: "2026-09-02T08:00:00Z",
    record: invoiceBinding,
    runId: monthlyRun.runId,
  });
  const d3 = await insertDocument({
    baseId: baseA,
    number: "A-3",
    filename: "c-receipt.pdf",
    mimeType: "application/pdf",
    createdAt: "2026-09-03T08:00:00Z",
    record: { templateId: receipt.id, tableId: payments.id, ...payment },
  });
  const d4 = await insertDocument({
    baseId: baseA,
    number: "A-4",
    filename: "export.csv",
    mimeType: "text/csv",
    createdAt: "2026-09-04T08:00:00Z",
    runId: monthlyRun.runId,
  });
  const entries = [
    { document: await shortIdOf(d1), key: "pdf", path: "invoices/b-invoice.pdf", sizeBytes: 11 },
    { document: await shortIdOf(d3), key: "pdf", path: "receipts/c-receipt.pdf", sizeBytes: 11 },
  ];
  const d5 = await insertDocument({
    baseId: baseA,
    number: "A-5",
    filename: "bundle.zip",
    mimeType: "application/zip",
    createdAt: "2026-09-05T08:00:00Z",
    runId: reminderRun.runId,
    zipEntries: entries,
  });
  // The archive's captured query row is a payment; its contents come from invoices and receipts.
  await sql`INSERT INTO grids.document_record_sources (document_id, table_id, record_id, version) VALUES (${d5}::uuid, ${payments.id}::uuid, ${payment.recordId}::uuid, 1)`;
  const otherDocument = await insertDocument({
    baseId: baseB,
    number: "B-1",
    filename: "a-other.pdf",
    mimeType: "application/pdf",
    createdAt: "2026-09-06T08:00:00Z",
    record: { templateId: otherTemplate.id, tableId: otherTable.id, ...otherRecord },
    runId: otherRun.runId,
  });
  return {
    baseA,
    baseB,
    invoices,
    payments,
    invoicePdf,
    receipt,
    monthly,
    reminders,
    otherWorkflow,
    monthlyRun,
    documents: { d1, d2, d3, d4, d5, otherDocument },
    entries,
  };
};

const ids = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id);

describe("Base document catalog", () => {
  postgresTest("combines workflow, template, direct table and file type filters inside one Base", async () => {
    const c = await insertCatalog();
    const { d1, d2, d3, d4, d5 } = c.documents;
    const list = (filters: Parameters<typeof listDocumentsForBase>[0]["filters"]) => listDocumentsForBase({ baseId: c.baseA, filters });

    expect(ids(await list({}))).toEqual([d5, d4, d3, d2, d1]);
    expect(ids(await list({ workflowId: c.monthly.shortId }))).toEqual([d4, d2]);
    expect(ids(await list({ workflowId: c.reminders.shortId }))).toEqual([d5]);
    expect(ids(await list({ templateId: c.invoicePdf.shortId }))).toEqual([d2, d1]);
    expect(ids(await list({ workflowId: c.monthly.shortId, templateId: c.invoicePdf.shortId }))).toEqual([d2]);
    expect(ids(await list({ tableId: c.invoices.shortId }))).toEqual([d2, d1]);
    // Direct association only: the ZIP's captured payment row does not bind it to Payments.
    expect(ids(await list({ tableId: c.payments.shortId }))).toEqual([d3]);
    expect(ids(await list({ mediaType: "application/zip" }))).toEqual([d5]);
    expect(ids(await list({ mediaType: "text/csv" }))).toEqual([d4]);
    expect(ids(await list({ mediaType: "application/pdf", workflowId: c.monthly.shortId }))).toEqual([d2]);
    expect(ids(await list({ mediaType: "text/csv", templateId: c.invoicePdf.shortId }))).toEqual([]);
    // Public IDs of another Base never match.
    expect(ids(await list({ workflowId: c.otherWorkflow.shortId }))).toEqual([]);
    const counted = await listDocumentsForBase({ baseId: c.baseA, filters: { workflowId: c.monthly.shortId }, limit: 1 });
    expect(counted).toMatchObject({ total: 2, hasMore: true });
    // the documents screen counts only a narrowed first page with more pages; later pages and an unnarrowed list
    // say nothing, and a narrowed page without more pages is its own count
    const workflow = { workflowId: c.monthly.shortId };
    const first = await browseDocumentsForBase({ baseId: c.baseA, mode: "list", filters: workflow, limit: 1 });
    expect(first).toMatchObject({ matchCount: 2, hasMore: true });
    const next = await browseDocumentsForBase({ baseId: c.baseA, mode: "list", filters: workflow, limit: 1, cursor: first.nextCursor });
    expect(next.matchCount).toBeUndefined();
    expect((await browseDocumentsForBase({ baseId: c.baseA, mode: "list", limit: 1 })).matchCount).toBeUndefined();
    expect((await browseDocumentsForBase({ baseId: c.baseA, mode: "list", filters: workflow })).matchCount).toBe(2);
    const issued = { templateId: c.invoicePdf.id, mode: "list" as const, path: ["2026", "09"], timeZone: "Europe/Berlin" };
    expect((await browseDocumentsForTemplate({ ...issued, limit: 1 })).matchCount).toBe(2);
    expect((await browseDocumentsForTemplate({ templateId: c.invoicePdf.id, mode: "list", limit: 1 })).matchCount).toBeUndefined();
  });

  postgresTest("sorts newest first by default, oldest first or by filename, with keyset pages per order", async () => {
    const c = await insertCatalog();
    const { d1, d2, d3, d4, d5 } = c.documents;
    const all = async (sort: "newest" | "oldest" | "name") => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await listDocumentsForBase({ baseId: c.baseA, sort, limit: 2, cursor });
        seen.push(...ids(page));
        cursor = page.nextCursor;
        if (cursor) expect(documentCursorMatchesSort(cursor, sort)).toBe(true);
      } while (cursor);
      return seen;
    };
    expect(await all("newest")).toEqual([d5, d4, d3, d2, d1]);
    expect(await all("oldest")).toEqual([d1, d2, d3, d4, d5]);
    // a-invoice, b-invoice, bundle.zip, c-receipt, export.csv
    expect(await all("name")).toEqual([d2, d1, d5, d3, d4]);
  });

  postgresTest("browse keeps every Document visible in folders and flattens for filters or a non-default sort", async () => {
    const c = await insertCatalog();
    const { d1, d2, d3, d4, d5 } = c.documents;
    const root = await browseDocumentsForBase({ baseId: c.baseA });
    expect(root.items).toEqual([]);
    expect(root.folders.reduce((sum, folder) => sum + folder.count, 0)).toBe(5);
    expect(root.folders.map((folder) => [folder.kind, folder.label, folder.count])).toEqual([
      ["template", "Invoice PDF", 2],
      ["workflow", "Monthly export", 1],
      ["template", "Receipt", 1],
      ["workflow", "Reminders", 1],
    ]);
    const filtered = await browseDocumentsForBase({
      baseId: c.baseA,
      path: root.folders[0]!.path,
      filters: { mediaType: "application/zip" },
    });
    expect(filtered.folders).toEqual([]);
    expect(filtered.path).toEqual([]);
    expect(ids(filtered)).toEqual([d5]);
    const sorted = await browseDocumentsForBase({ baseId: c.baseA, sort: "oldest" });
    expect(ids(sorted)).toEqual([d1, d2, d3, d4, d5]);
    // Workflow results list template and workflow-only Documents of the run alike.
    const run = await listDocumentsForWorkflow(c.monthlyRun.runId, {}, async () => true);
    expect(run.items.map((item) => item.id)).toEqual([d4, d2]);
  });

  postgresTest("reports filter values per Base and links workflow Documents to their runs", async () => {
    const c = await insertCatalog();
    const facets = await loadDocumentCatalogFacets(c.baseA);
    expect(facets).toEqual({
      workflows: [
        { id: c.monthly.shortId, name: "Monthly export" },
        { id: c.reminders.shortId, name: "Reminders" },
      ],
      templates: [
        { id: c.invoicePdf.shortId, name: "Invoice PDF" },
        { id: c.receipt.shortId, name: "Receipt" },
      ],
      tables: [
        { id: c.invoices.shortId, name: "Invoices" },
        { id: c.payments.shortId, name: "Payments" },
      ],
      mediaTypes: ["application/pdf", "application/zip", "text/csv"],
    });
    const other = await loadDocumentCatalogFacets(c.baseB);
    expect(other.workflows.map((workflow) => workflow.id)).toEqual([c.otherWorkflow.shortId]);
    expect(other.mediaTypes).toEqual(["application/pdf"]);
    const origins = await loadDocumentWorkflowOrigins([c.monthlyRun.runId]);
    expect(origins.get(c.monthlyRun.runId)).toEqual({ workflowId: c.monthly.shortId, runId: c.monthlyRun.runShortId });
  });

  postgresTest("counts the tabs of the documents screen per Base and template, its issued months, and names the people", async () => {
    const c = await insertCatalog();
    // five in Base A: two invoices, one receipt, two without a template (a workflow's CSV and its archive)
    expect(await countDocumentsByTemplate(c.baseA)).toEqual({
      total: 5,
      templates: { [c.invoicePdf.shortId]: 2, [c.receipt.shortId]: 1 },
    });
    expect((await countDocumentsByTemplate(c.baseB)).total).toBe(1);
    expect(await listDocumentMonthsForTemplate(c.invoicePdf.id, "Europe/Berlin")).toEqual([{ year: 2026, month: 9, count: 2 }]);
    const person = testUuid();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
      VALUES (${person}::uuid, ${person}, 'local', 'user', 'Mira Solberg', 'Mira', 'Solberg')`;
    expect(await loadPeopleNames([person, null, person])).toEqual({ [person]: "Mira Solberg" });
    expect(await loadPeopleNames([null])).toEqual({});
  });

  postgresTest("pages archive contents as provenance and reports none for other Documents", async () => {
    const c = await insertCatalog();
    const first = await listDocumentArchiveContents(c.documents.d5, 0, 1);
    expect(first).toEqual({
      items: [{ path: "invoices/b-invoice.pdf", sizeBytes: 11, documentId: c.entries[0]!.document, artifactKey: "pdf" }],
      total: 2,
      hasMore: true,
    });
    const second = await listDocumentArchiveContents(c.documents.d5, 1, 1);
    expect(second.items.map((item) => item.path)).toEqual(["receipts/c-receipt.pdf"]);
    expect(second.hasMore).toBe(false);
    expect(await listDocumentArchiveContents(c.documents.d5, 5, 10)).toEqual({ items: [], total: 2, hasMore: false });
    expect(await listDocumentArchiveContents(c.documents.d1, 0, 10)).toEqual({ items: [], total: 0, hasMore: false });
  });
});

/** Who opens the documents screen in these tests: an admin of Base A, as the page's request carries them. */
const grantAdmin = async (baseId: string) => {
  const user = testUuid();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
    VALUES (${user}::uuid, ${`documents-ssr-${user}`}, 'local', 'user', 'Jonas Kern', 'Jonas', 'Kern')`;
  const [grant] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${user}::uuid, 'admin'::auth.permission_level) RETURNING id::text AS id`;
  await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${grant!.id}::uuid)`;
  return user;
};

describe("the documents screen's server render", () => {
  postgresTest(
    "reads a pinned number of statements for all documents and a template's tab, with and without an open document",
    async () => {
      const c = await insertCatalog();
      const user = await grantAdmin(c.baseA);
      // a template has its durable number series from its creation on; the raw catalog rows above leave it out
      for (const template of [c.invoicePdf, c.receipt]) await provisionDocumentNumberSeries(sql, template.id, "N-{{ series.value }}");
      // the template was changed last by the person who opens the page: the tab names them in its one people statement
      await sql`UPDATE grids.document_templates SET updated_by = ${user}::uuid WHERE id = ${c.invoicePdf.id}::uuid`;
      const [base] = await sql<Array<{ short_id: string }>>`SELECT short_id FROM grids.bases WHERE id = ${c.baseA}::uuid`;
      // one German e-invoice of the invoice template: whom it is for, when it is due and its computed total come with
      // its row, in the statements pinned below
      const invoiceRecord = await insertRecord(c.baseA, c.invoices.id);
      const issued = await insertDocument({
        baseId: c.baseA,
        number: "RE-2026-0182",
        filename: "RE-2026-0182.pdf",
        mimeType: "application/pdf",
        createdAt: "2026-09-08T08:00:00Z",
        record: { templateId: c.invoicePdf.id, tableId: c.invoices.id, ...invoiceRecord },
        invoice: {
          snapshot: { invoiceDate: "2026-09-08", dueDate: "2026-09-22", currency: "EUR", buyer: { name: "Küche Lindqvist" }, lines: [] },
          output: { currency: "EUR", netAmount: "346.89", taxAmount: "65.91", grossAmount: "412.80", taxGroups: [] },
        },
      });
      const open = await shortIdOf(issued);
      const root = `http://localhost/app/grids/${base!.short_id}`;
      // the page's SSR path (frontend/[baseId]/page.tsx): the workspace state, then its projection for the browser
      const render = async (href: string, template?: { table: string; template: string }) => {
        const state = await loadGridsWorkspaceState(
          {
            user: { id: user, memberofGroupIds: [] },
            baseShortId: base!.short_id,
            href,
            activeDocumentTableSlug: template?.table ?? null,
            activeDocumentTemplateSlug: template?.template ?? null,
            documentsRequested: !template,
            dateConfig: { locale: "de", timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
            locale: "de",
          },
          // the live cursor comes from NATS, not from Postgres
          { liveCursor: async () => null },
        );
        if (state.kind !== "ok") throw new Error(`documents page did not load: ${state.kind}`);
        return projectPublicWorkspaceState(state, "de");
      };
      const template = { table: c.invoices.shortId, template: c.invoicePdf.shortId };
      const meter = await meterSql();
      try {
        const counts: Record<string, number> = {};
        const seen: Record<string, string[]> = {};
        for (const [name, run] of [
          ["all", () => render(`${root}/documents`)],
          ["all-open", () => render(`${root}/documents?document=${open}`)],
          ["template", () => render(`${root}/document/${template.table}/${template.template}`, template)],
          ["template-open", () => render(`${root}/document/${template.table}/${template.template}?document=${open}`, template)],
        ] as const) {
          let page: Awaited<ReturnType<typeof render>> | undefined;
          seen[name] = await meter.during(async () => {
            page = await run();
          });
          counts[name] = seen[name]!.length;
          // what the screen shows comes from these statements
          if (page?.route.kind === "documents" || page?.route.kind === "documentTemplate") expect(page.route.documentCounts.total).toBe(6);
          if (page?.route.kind === "documentTemplate") expect(page.route.updatedByName).toBe("Jonas Kern");
          if (name.endsWith("-open")) expect(page && "initialDocument" in page.route && page.route.initialDocument?.id).toBe(open);
          // the facts of the e-invoice: on its row of the page, and on the opened one (read with its full row)
          const facts = { buyer: "Küche Lindqvist", dueDate: "2026-09-22", amount: "412.80", currency: "EUR" };
          if (page && "initialBrowserPage" in page.route)
            expect(page.route.initialBrowserPage.items.find((item) => item.id === open)?.invoice).toEqual(facts);
          if (name.endsWith("-open") && page && "initialDocument" in page.route) expect(page.route.initialDocument?.invoice).toEqual(facts);
          // a Document of another kind has none
          if (page && "initialBrowserPage" in page.route)
            expect(page.route.initialBrowserPage.items.find((item) => item.id !== open)?.invoice).toBeUndefined();
        }
        // pinned: the workspace (base, grants, catalog, revision, navigation, public ids) plus the screen's own reads: a
        // page, its counts per template, the facets; an open document adds its row and its files (projected with the
        // page), a template's tab its months, its number series and one people statement for the page and its editor
        const pinned = { all: 27, "all-open": 29, template: 31, "template-open": 33 };
        // the statements by name, when a count moves
        if (JSON.stringify(counts) !== JSON.stringify(pinned)) console.info(`documents SSR statements: ${JSON.stringify(seen, null, 1)}`);
        expect(counts).toEqual(pinned);
        // a narrowed first page with more pages: its rows, their files and one bounded count of the matches
        const narrowedPage = await meter.during(() =>
          browseDocumentsForBase({ baseId: c.baseA, mode: "list", filters: { workflowId: c.monthly.shortId }, limit: 1 }),
        );
        expect(narrowedPage).toHaveLength(3);
      } finally {
        await meter.close();
      }
    },
  );

  postgresTest("its reads of a Base's documents and a template's use an index, never a scan of all documents", async () => {
    const c = await insertCatalog();
    // the planner may scan a tiny table anyway: with scans off it shows the index it can use for each shape
    const plan = async (statement: string, id: string) =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL enable_seqscan = off`;
        const rows = await tx.unsafe<Array<{ "QUERY PLAN": unknown }>>(`EXPLAIN (FORMAT JSON) ${statement}`, [id]);
        return JSON.stringify(rows[0]?.["QUERY PLAN"]);
      });
    const plans = {
      // the tabs' counts (countDocumentsByTemplate)
      counts: await plan("SELECT template_id, count(*) FROM grids.documents WHERE base_id = $1::uuid GROUP BY template_id", c.baseA),
      // "Alle", newest first (browseDocumentsForBase, list mode)
      browseBase: await plan(
        "SELECT id FROM grids.documents WHERE base_id = $1::uuid ORDER BY created_at DESC, id DESC LIMIT 101",
        c.baseA,
      ),
      // a template's tab, newest first (browseDocumentsForTemplate, list mode)
      browseTemplate: await plan(
        "SELECT id FROM grids.documents WHERE template_id = $1::uuid ORDER BY created_at DESC, id DESC LIMIT 101",
        c.invoicePdf.id,
      ),
      // the issued months of a template (listDocumentMonthsForTemplate)
      months: await plan(
        "SELECT EXTRACT(YEAR FROM created_at AT TIME ZONE 'Europe/Berlin')::int AS year, count(*) FROM grids.documents WHERE template_id = $1::uuid GROUP BY year",
        c.invoicePdf.id,
      ),
    };
    const indexes = Object.fromEntries(
      Object.entries(plans).map(([shape, text]) => [shape, [...text.matchAll(/"Index Name":"([^"]+)/g)].map((found) => found[1])]),
    );
    console.info(`documents indexes: ${JSON.stringify(indexes)}`);
    expect(plans.counts).toContain("idx_grids_documents_base_");
    expect(plans.browseBase).toContain("idx_grids_documents_base_created");
    expect(plans.browseTemplate).toContain("idx_grids_documents_template");
    expect(plans.months).toContain("idx_grids_documents_template");
    for (const each of Object.values(plans)) expect(each).not.toContain('"Seq Scan"');
  });
});
