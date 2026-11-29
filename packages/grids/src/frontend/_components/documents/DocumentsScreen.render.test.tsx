import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../ssr-test-plugin";

const { default: DocumentsScreen } = await import("./DocumentsScreen");
const { testFrame } = await import("./documents-frame.test-fixture");
const { DEFAULT_DOCUMENT_CATALOG_STATE } = await import("./document-catalog-url-state");
const { parseTemplateDocumentsState, templateDocumentsHref } = await import("./template-documents-state");

const invoice = {
  id: "DOC001",
  baseId: "BASE01",
  tableId: "TBL001",
  recordId: "REC001",
  templateId: "TPL001",
  workflowId: null,
  workflowRunId: null,
  number: "RE-2026-0182",
  filename: "Rechnung Küche Lindqvist.pdf",
  createdAt: "2026-11-27T10:00:00.000Z",
  tags: [],
  createdBy: "00000000-0000-4000-8000-00000000000a",
  // a German e-invoice: its profile names the buyer, the due date and the total it computed at issue
  renderer: { kind: "profile" as const, id: "de.zugferd.en16931", version: 1 },
  validationStatus: "unchecked" as const,
  invoice: { buyer: "Küche Lindqvist", dueDate: "2026-12-11", amount: "412.80", currency: "EUR" },
  artifacts: [
    {
      key: "pdf",
      filename: "Rechnung Küche Lindqvist.pdf",
      mimeType: "application/pdf",
      sizeBytes: 48_213,
      sha256: "a".repeat(64),
      downloadUrl: "/api/grids/documents/DOC001/artifacts/pdf",
    },
  ],
  primaryArtifactKey: "pdf",
  downloadUrl: "/api/grids/documents/DOC001/download",
  sourceRecordCount: null,
  dataSnapshot: null,
};

const shared = (items: (typeof invoice)[], open: typeof invoice | null = null) => ({
  frame: testFrame(),
  baseId: "BASE01",
  templates: [
    { id: "TPL001", tableId: "TBL001", name: "Invoice" },
    { id: "TPL002", tableId: "TBL001", name: "Work order" },
  ],
  counts: { total: 214, templates: { TPL001: 182, TPL002: 32 } },
  documentTemplateLevels: { TPL001: "write" as const },
  linkableWorkflowIds: [],
  initialBrowserPage: {
    items,
    path: [],
    cursor: null,
    hasMore: false,
    folders: [],
    people: { "00000000-0000-4000-8000-00000000000a": "Jonas Kern" },
  },
  initialDocument: open,
  now: "2026-11-27T10:00:00.000Z",
});

const table = {
  id: "TBL001",
  baseId: "BASE01",
  name: "Orders",
  description: null,
  icon: null,
  kind: "stored" as const,
  columns: [],
  displayConfig: { mode: "table" as const },
  auditPolicy: {},
  mutationPolicy: { mode: "all" as const },
  position: 0,
  disableDirectInsert: false,
  createdAt: "2026-08-02T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  deletedAt: null,
};

const templateScope = (path: string[] = []) => ({
  kind: "template" as const,
  table,
  template: {
    id: "TPL001",
    tableId: "TBL001",
    name: "Invoice",
    description: null,
    enabled: true,
    issuancePolicy: "repeatable" as const,
    position: 0,
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
    renderer: { kind: "html" as const },
  },
  editableTemplate: null,
  canWriteTemplate: true,
  initialRecordId: null,
  initialState: { q: "", path, document: null },
  months: [{ year: 2026, month: 11, count: 48 }],
  numberPreview: "RE-2026-0183",
  updatedByName: "Mira Solberg",
});

test("Alle renders its tabs with counts, rows with the type's sign, and + Filter in the head while none is set", () => {
  const html = renderToString(() =>
    createComponent(DocumentsScreen, {
      ...shared([invoice]),
      scope: {
        kind: "all",
        canWriteDocuments: false,
        initialCatalog: { ...DEFAULT_DOCUMENT_CATALOG_STATE, view: "list" },
        facets: { workflows: [], templates: [{ id: "TPL001", name: "Invoice" }], tables: [], mediaTypes: ["application/pdf"] },
      },
    }),
  );
  expect(html).toContain("All");
  expect(html).toContain("214");
  expect(html).toContain('href="/app/grids/BASE01/document/TBL001/TPL001"');
  expect(html).toContain("RE-2026-0182");
  expect(html).toContain("Jonas Kern");
  // the ported row (mockup p-docs): the type's sign, the number in mono and the recipient, the state as a dot and its
  // word (an e-invoice says when it is due; "valid" says nothing), and the amount the profile computed
  expect(html).toContain('class="gd-mark"');
  expect(html).toContain('<span class="gd-mono">RE-2026-0182</span> · Küche Lindqvist');
  expect(html).toMatch(/class="gd-state"[^>]*>.*Due 12\/11/);
  expect(html).toContain('<span class="gd-amt">€412.80</span>');
  expect(html).not.toContain("Valid");
  expect(html).toContain('href="/app/grids/BASE01/documents?document=DOC001"');
  // nothing set: "+ Filter" stands in the head, no filter bar and no statement under it
  expect(html).toContain(">Filter<");
  expect(html).not.toContain('data-k2-part="FilterBar"');
  expect(html).not.toContain('data-k2-part="Loading"');
});

test("the open document of the address renders beside the list on the server: number, download, facts and its page", () => {
  const html = renderToString(() =>
    createComponent(DocumentsScreen, {
      ...shared([invoice], invoice),
      scope: {
        kind: "all",
        canWriteDocuments: false,
        initialCatalog: { ...DEFAULT_DOCUMENT_CATALOG_STATE, view: "list" },
        facets: { workflows: [], templates: [], tables: [], mediaTypes: [] },
      },
    }),
  );
  // the tinted head of the mockup: the sign, the number as the heading, four facts
  expect(html).toContain('<h1><span class="gd-mono">RE-2026-0182</span></h1>');
  // an e-invoice's four facts as the mockup's: state, amount, record, due date; its file's format joins the meta line
  expect([...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map((found) => found[1])).toEqual(["State", "Amount", "Record", "Due"]);
  expect(html).toContain("Invoice · Küche Lindqvist · by Jonas Kern · PDF · 48.2 KB");
  expect(html).toContain("Download");
  expect(html).toContain("First page of Rechnung Küche Lindqvist.pdf");
  expect(html).toContain("Page 1");
});

test("a template's tab says where it comes from; its rows carry the type's sign, and an empty tab offers to create one", () => {
  const filled = renderToString(() => createComponent(DocumentsScreen, { ...shared([invoice]), scope: templateScope() }));
  expect(filled).toContain('title="From Orders · next no. RE-2026-0183 · last changed by Mira Solberg"');
  expect(filled).toContain("<b>Orders</b>");
  expect(filled).toContain('class="gd-mark"');
  expect(filled).toContain('href="/app/grids/BASE01/document/TBL001/TPL001?document=DOC001"');
  const empty = renderToString(() => createComponent(DocumentsScreen, { ...shared([]), scope: templateScope() }));
  expect(empty).toContain("No documents from “Invoice” yet.");
  expect(empty).toContain("Create Invoice");
  // an issued month from the address stands as the filter bar's statement
  const filtered = renderToString(() => createComponent(DocumentsScreen, { ...shared([invoice]), scope: templateScope(["2026", "11"]) }));
  expect(filtered).toContain('data-k2-part="FilterBar"');
  expect(filtered).toContain("November 2026");
});

test("a template's address holds the search, the issued month (old folder links too) and the open document", () => {
  const read = (search: string) => parseTemplateDocumentsState(new URLSearchParams(search));
  expect(read("mode=folders&path=2026/11")).toEqual({ q: "", path: ["2026", "11"], document: null });
  expect(read("mode=folders&path=2026")).toEqual({ q: "", path: ["2026"], document: null });
  expect(read("path=2026/13/extra")).toEqual({ q: "", path: [], document: null });
  expect(read("q=R-12&document=DOC001")).toEqual({ q: "R-12", path: [], document: "DOC001" });
  expect(templateDocumentsHref("/t", { q: "", path: ["2026", "11"], document: "DOC001" })).toBe("/t?path=2026%2F11&document=DOC001");
  expect(templateDocumentsHref("/t", { q: "", path: [], document: null })).toBe("/t");
});
