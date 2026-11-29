import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { gridsService } from "../../../service";
import { loadGridsWorkspaceState } from "./workspace-state";

const loadWorkspaceState = (params: Parameters<typeof loadGridsWorkspaceState>[0]) =>
  loadGridsWorkspaceState(params, {
    loadRevision: async () => ({ revision: "fixture", resources: {} }),
    liveCursor: async () => null,
  });

const base = {
  id: "11111111-1111-4111-8111-111111111111",
  shortId: "BASE01",
  name: "Documents Base",
  description: null,
  documentDefaults: {},
  deletedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const documentTable = {
  id: "22222222-2222-4222-8222-222222222222",
  shortId: "TABL01",
  baseId: base.id,
  kind: "stored" as const,
  name: "Invoices",
  description: null,
  icon: null,
  columns: [],
  displayConfig: { mode: "table" as const },
  auditPolicy: {},
  position: 0,
  disableDirectInsert: false,
  deletedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const template = {
  id: "33333333-3333-4333-8333-333333333333",
  shortId: "TMPL01",
  tableId: documentTable.id,
  name: "Invoice",
  description: "Customer invoice.",
  source: `from table {${documentTable.shortId}}\nwhere record.id = '{{ record.id }}'\nlimit 1`,
  html: "<p>{{ record.id }}</p>",
  headerHtml: null,
  footerHtml: null,
  pageCss: null,
  enabled: true,
  position: 0,
  createdBy: null,
  updatedBy: null,
  deletedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const templateSummary = {
  id: template.id,
  shortId: template.shortId,
  tableId: template.tableId,
  name: template.name,
  description: template.description,
  enabled: template.enabled,
  position: template.position,
  createdAt: template.createdAt,
  updatedAt: template.updatedAt,
};

const document = {
  id: "66666666-6666-4666-8666-666666666666",
  shortId: "RUN001",
  baseId: base.id,
  tableId: documentTable.id,
  recordId: "55555555-5555-4555-8555-555555555555",
  filename: "invoice.pdf",
  templateId: template.id,
  workflowRunId: null,
  snapshotId: "77777777-7777-4777-8777-777777777777",
  documentNumber: "INV-001",
  tags: [],
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

let baseLevel: "none" | "read" | "write" | "admin" = "none";

describe("loadGridsWorkspaceState — document templates use Base access", () => {
  beforeEach(() => {
    baseLevel = "none";
    spyOn(gridsService.base, "getByShortId").mockImplementation(async () => base as never);
    spyOn(gridsService.base, "catalog").mockImplementation(
      async () =>
        ({
          tables: [],
          tableLevels: {},
          workflows: [],
          customApps: [],
          fieldsByTable: {},
          viewsByTable: {},
          formsByTable: {},
          formLevels: {},
          formTables: [],
          sidebarForms: [],
          documentTemplatesByTable: { [documentTable.id]: [template] },
          documentTemplateLevels: { [template.id]: baseLevel },
          documentTemplateTables: [documentTable],
          sidebarDocumentTemplates: [{ template, tableId: documentTable.id }],
        }) as never,
    );
    spyOn(gridsService.permission, "loadBaseGrantsForSubject").mockImplementation(async () => []);
    spyOn(gridsService.permission, "resolve").mockImplementation(() => baseLevel);
    spyOn(gridsService.table, "getByShortIdForBase").mockImplementation(
      async (_baseId, publicId) => (documentTable.shortId === publicId ? documentTable : null) as never,
    );
    spyOn(gridsService.document, "getTemplateByShortIdForTable").mockImplementation(
      async (_tableId, publicId) => (template.shortId === publicId ? template : null) as never,
    );
    spyOn(gridsService.document, "browseDocumentsForTemplate").mockImplementation(
      async () =>
        ({
          path: [],
          folders: [],
          items: [document],
          total: 1,
          limit: 100,
          hasMore: false,
          nextCursor: null,
        }) as never,
    );
    spyOn(gridsService.document, "summarizeTemplate").mockImplementation(() => templateSummary as never);
    // the one documents screen: the tabs' counts, the issued months, the people and the template's number series
    spyOn(gridsService.document, "countByTemplate").mockResolvedValue({ total: 0, templates: {} });
    spyOn(gridsService.document, "monthsForTemplate").mockResolvedValue([]);
    spyOn(gridsService.document, "peopleNames").mockResolvedValue({});
    spyOn(gridsService.document, "numberSeriesForTemplates").mockResolvedValue(new Map());
    spyOn(gridsService.view, "getByShortIdForTable").mockImplementation(async () => null);
    spyOn(gridsService.workflow.launcher, "listForBase").mockImplementation(async () => []);
  });

  afterEach(() => mock.restore());

  test("All documents derives workflow-document actions from Base write access", async () => {
    const browse = spyOn(gridsService.document, "browseDocumentsForBase").mockResolvedValue({ path: [], folders: [], items: [] });
    const facets = { workflows: [], templates: [], tables: [], mediaTypes: ["application/zip"] };
    spyOn(gridsService.document, "catalogFacets").mockResolvedValue(facets);
    for (const level of ["read", "write", "admin"] as const) {
      baseLevel = level;
      const state = await loadWorkspaceState({
        user: { id: "44444444-4444-4444-8444-444444444444", memberofGroupIds: [] },
        baseShortId: base.shortId,
        href: "http://localhost/app/grids/BASE01/documents?type=application%2Fzip&sort=oldest",
        documentsRequested: true,
      });
      expect(state.kind).toBe("ok");
      if (state.kind !== "ok") throw new Error("Missing document workspace");
      expect(state.route).toMatchObject({
        kind: "documents",
        canWriteDocuments: level !== "read",
        initialCatalog: { mediaType: "application/zip", sort: "oldest" },
        facets,
      });
    }
    expect(browse.mock.calls.at(-1)?.[0]).toMatchObject({ filters: { mediaType: "application/zip" }, sort: "oldest" });
  });

  test("a folder link from before the one documents screen opens the template's tab or the workflow filter", async () => {
    spyOn(gridsService.document, "browseDocumentsForBase").mockResolvedValue({ path: [], folders: [], items: [] });
    spyOn(gridsService.document, "catalogFacets").mockResolvedValue({ workflows: [], templates: [], tables: [], mediaTypes: [] });
    baseLevel = "read";
    const at = (search: string) =>
      loadWorkspaceState({
        user: { id: "44444444-4444-4444-8444-444444444444", memberofGroupIds: [] },
        baseShortId: base.shortId,
        href: `http://localhost/app/grids/BASE01/documents?${search}`,
        documentsRequested: true,
      });
    expect(await at(`path=${template.shortId}/2026`)).toEqual({
      kind: "redirect",
      href: `/app/grids/${base.shortId}/document/${documentTable.shortId}/${template.shortId}?path=2026`,
    });
    expect(await at("path=workflow:WFL001")).toEqual({ kind: "redirect", href: "/app/grids/BASE01/documents?workflow=WFL001" });
  });

  test("rejects a document template route without Base read access", async () => {
    const state = await loadWorkspaceState({
      user: {
        id: "44444444-4444-4444-8444-444444444444",
        memberofGroupIds: [],
      },
      baseShortId: base.shortId,
      href: `/app/grids/${base.shortId}/document/${documentTable.shortId}/${template.shortId}?record=REC001`,
      activeDocumentTableSlug: documentTable.shortId,
      activeDocumentTemplateSlug: template.shortId,
    });

    expect(state).toEqual({ kind: "accessDenied", title: "Access denied", message: "No access to this base" });
  });

  test("marks document template routes writable with Base write access", async () => {
    baseLevel = "write";

    const state = await loadWorkspaceState({
      user: {
        id: "44444444-4444-4444-8444-444444444444",
        memberofGroupIds: [],
      },
      baseShortId: base.shortId,
      href: `/app/grids/${base.shortId}/document/${documentTable.shortId}/${template.shortId}`,
      activeDocumentTableSlug: documentTable.shortId,
      activeDocumentTemplateSlug: template.shortId,
    });

    expect(state.kind).toBe("ok");
    if (state.kind !== "ok") return;
    expect(state.route.kind).toBe("documentTemplate");
    if (state.route.kind !== "documentTemplate") return;
    expect(state.route.canWriteTemplate).toBe(true);
    expect(state.route).toMatchObject({ months: [], documentCounts: { total: 0, templates: {} }, initialDocument: null });
  });
});
