import type { DateContext } from "@k2b/stdlib";
import type { PublicDocumentCatalogFacets } from "../../../api/document-public-contracts";
import type {
  DocumentBrowseResponse,
  DocumentSummary,
  DocumentTemplate,
  DocumentTemplateSummary,
  DslQueryPreviewResponse,
  RecordDisplayConfig,
  RecordQuery,
  RecordSnapshotSummary,
} from "../../../contracts";
import type {
  Base,
  CombinedRecordOrigin,
  CustomApp,
  CustomAppSummary,
  Field,
  Form,
  GridFile,
  GridRecord,
  RecordHistoryEntry,
  Table,
  View,
  Workflow,
} from "../../../service";
import type { ReferencedByPage } from "../../../service/referenced-by";
import type {
  GridsWorkflowLauncher,
  GridsWorkflowRun,
  GridsWorkflowRunStats,
  GridsWorkflowStepRun,
  WorkflowTriggerRuntimeState,
} from "../../../workflows/contracts";
import type { DocumentCatalogState } from "../documents/document-catalog-url-state";
import type { RecordsState } from "../records-view/query-url";
import type { GridsDocumentViewMode } from "../sidebar/GridsSettingsStore";
import type { WorkflowUrlState } from "../workflows/workflow-url-state";

export type AuthUser = {
  id: string;
  memberofGroupIds: string[];
};

export type WorkspaceGroupBucket = {
  keys: unknown[];
  values: Record<string, unknown>;
};

export type WorkspaceCatalog = {
  customApps: CustomAppSummary[];
  workflows: Workflow[];
  workflowLaunchers: GridsWorkflowLauncher[];
  workflowLevels: Record<string, "none" | "read" | "write" | "admin">;
  tables: Table[];
  tableLevels: Record<string, "none" | "read" | "write" | "admin">;
  fieldsByTable: Record<string, Field[]>;
  viewsByTable: Record<string, View[]>;
  formsByTable: Record<string, Form[]>;
  documentTemplatesByTable: Record<string, DocumentTemplateSummary[]>;
  documentTemplateLevels: Record<string, "none" | "read" | "write" | "admin">;
  tableShortIds: Record<string, string>;
  sidebarForms: Array<{ form: Form; table: Table }>;
  sidebarDocumentTemplates: Array<{ template: DocumentTemplateSummary; table: Table }>;
  /** Live records per table, counted up to one past `RECORD_COUNT_CAP`. */
  recordCounts: Record<string, number>;
  /** The base's documents, counted up to one past `RECORD_COUNT_CAP`. */
  documentCount: number;
};

export type RuntimeView = View & {
  query: RecordQuery;
  displayConfig: RecordDisplayConfig;
};

export type WorkspaceBulkLauncher = GridsWorkflowLauncher & { workflowRevision: number; workflowShortId: string };
export type WorkspaceRecordLauncher = GridsWorkflowLauncher & {
  workflowRevision: number;
  workflowShortId: string;
  correctionPrefillFieldCount: number;
};

export type WorkspaceRecordsRoute = {
  kind: "records";
  activeTable: Table;
  activeView: RuntimeView | null;
  fields: Field[];
  formsForTable: Form[];
  canReadTable: boolean;
  canWriteRecords: boolean;
  canManageActiveTable: boolean;
  canEditActiveView: boolean;
  otherTables: Array<{ id: string; name: string }>;
  initialState: RecordsState;
  initialData: {
    items?: GridRecord[];
    relationLabels?: Record<string, string>;
    buckets?: WorkspaceGroupBucket[];
    aggregates?: Record<string, unknown>;
    nextCursor: string | null;
    explode?: boolean;
    filePreviews?: Record<
      string,
      Record<string, { fileId: string; fieldId: string; recordId: string; filename: string; mimeType: string; sizeBytes: number }>
    >;
  };
  /** Message of the server's failed records read; `initialData` is then empty. */
  initialError: string | null;
  initialSelectedRecord: GridRecord | null;
  initialSelectedRecordDetail: WorkspaceRecordDetail | null;
  documentTemplates: DocumentTemplateSummary[];
  relationLabels: Record<string, string>;
  activeViewColumns: RecordQuery["columns"] | undefined;
  groupedExplode: boolean;
  activeRecordQuery: RecordQuery | null;
  displayConfig: RecordDisplayConfig;
  bulkSelectionLaunchers: WorkspaceBulkLauncher[];
  recordActionLaunchers: WorkspaceRecordLauncher[];
};

export type WorkspaceQueryResultViewRoute = {
  kind: "queryResultView";
  activeTable: Table;
  activeView: View;
  fields: Field[];
  canManageActiveTable: boolean;
  canEditActiveView: boolean;
  initialCursor: string | null;
  initialResult: DslQueryPreviewResponse | null;
  /** The base's saved queries (views whose source groups or aggregates), in catalog order: the tabs of the query screen. */
  savedQueryIds: string[];
  /** A changed source of this view that the address keeps (`q`), not saved yet: the editor opens with it. */
  initialDraft: string | null;
};

export type WorkspaceRecordDetail = {
  recordId: string;
  relationLabels: Record<string, string>;
  filesByField: Record<string, GridFile[]>;
  documents: { items: DocumentSummary[]; nextCursor: string | null; hasMore: boolean };
  snapshots: RecordSnapshotSummary[];
  auditEntries: RecordHistoryEntry[];
  combinedOrigin: CombinedRecordOrigin | null;
  /** The first page of records that reference this one, so the Links section shows both directions at once. */
  referencedBy: ReferencedByPage | null;
};

type WorkspaceEmptyRoute = {
  kind: "empty";
};

type WorkspaceDocumentsRoute = {
  kind: "documents";
  canWriteDocuments: boolean;
  initialCatalog: DocumentCatalogState;
  facets: PublicDocumentCatalogFacets;
  initialBrowserPage: DocumentBrowseResponse;
};

type WorkspaceWorkflowsRoute = {
  kind: "workflows";
  activeWorkflow: Workflow | null;
  canRunActiveWorkflow: boolean;
  canManageActiveWorkflow: boolean;
  selectedRunId: string | null;
  initialOverview: WorkspaceWorkflowOverview;
  initialSelectedRun: WorkspaceWorkflowRunDetail | null;
};

type WorkspaceWorkflowOverview = {
  filters: WorkflowUrlState;
  stats: GridsWorkflowRunStats;
  runs: { items: GridsWorkflowRun[]; nextCursor: string | null };
  launchers: GridsWorkflowLauncher[];
  triggerState: WorkflowTriggerRuntimeState | null;
};

export type WorkspaceWorkflowRunDetail = {
  run: GridsWorkflowRun;
  inputLabels: Record<string, string>;
  provenance: {
    workflowName: string | null;
    actorLabel: string | null;
    serviceAccountLabel: string | null;
    launcherName: string | null;
  };
  steps: GridsWorkflowStepRun[];
  stepsTruncated: boolean;
  documents: {
    items: DocumentSummary[];
    total: number;
    hasMore: boolean;
    nextOffset: number | null;
  };
};

type WorkspaceQueryRoute = {
  kind: "query";
  initialQuery: string;
  initialCursor: string | null;
  initialPreview?: DslQueryPreviewResponse | null;
  queryPath: string;
  /** The base's saved queries (views whose source groups or aggregates), in catalog order: the tabs of the query screen. */
  savedQueryIds: string[];
  currentSource?:
    | { kind: "table"; tableId: string; label: string; ref: string }
    | { kind: "view"; viewId: string; label: string; ref: string };
};

type WorkspaceDocumentTemplateRoute = {
  kind: "documentTemplate";
  table: Table;
  template: DocumentTemplateSummary;
  editableTemplate: DocumentTemplate | null;
  canWriteTemplate: boolean;
  canManageTemplate: boolean;
  initialRecordId: string | null;
  initialDocumentViewMode: GridsDocumentViewMode;
  initialBrowserPage: DocumentBrowseResponse;
};

type WorkspaceCustomAppRoute = {
  kind: "customApp";
  app: CustomApp;
  initialSettingsOpen: boolean;
};

export type GridsWorkspaceRoute =
  | WorkspaceCustomAppRoute
  | WorkspaceRecordsRoute
  | WorkspaceQueryResultViewRoute
  | WorkspaceWorkflowsRoute
  | WorkspaceQueryRoute
  | WorkspaceDocumentTemplateRoute
  | WorkspaceDocumentsRoute
  | WorkspaceEmptyRoute
  | { kind: "overview" };

export type GridsWorkspaceState =
  | { kind: "notFound"; title: string; message: string }
  | { kind: "accessDenied"; title: string; message: string }
  | { kind: "invalidQuery"; title: string; message: string }
  | { kind: "redirect"; href: string }
  | {
      kind: "ok";
      base: Base;
      baseShortId: string;
      title: Array<{ title: string; href?: string }>;
      rememberPath: string;
      adminModeRequested: boolean;
      editModeToggleHref: string;
      canManageBase: boolean;
      canCreateTables: boolean;
      canUseEditMode: boolean;
      canUseQueryWorkspace: boolean;
      liveCursor: string | null;
      workspaceRevision?: import("../../../service/workspace-revision").WorkspaceRevision;
      dateConfig?: DateContext;
      catalog: WorkspaceCatalog;
      route: GridsWorkspaceRoute;
    };

export type LoadWorkspaceParams = {
  user: AuthUser;
  baseShortId: string;
  href: string;
  activeTableSlug?: string | null;
  activeViewSlug?: string | null;
  activeWorkflowSlug?: string | null;
  activeDocumentTableSlug?: string | null;
  activeDocumentTemplateSlug?: string | null;
  documentsRequested?: boolean;
  activeCustomAppSlug?: string | null;
  initialDocumentViewMode?: GridsDocumentViewMode;
  dateConfig?: DateContext;
  locale?: string;
};

export type WorkspaceChrome = {
  url: URL;
  adminModeRequested: boolean;
  trashMode: boolean;
  rememberPath: string;
  editModeToggleHref: string;
  titleBase: Array<{ title: string; href?: string }>;
};

export type WorkspaceCommon = {
  params: LoadWorkspaceParams;
  base: Base;
  chrome: WorkspaceChrome;
  catalog: WorkspaceCatalog;
  canManageBase: boolean;
  canCreateTables: boolean;
  canUseEditMode: boolean;
  canUseQueryWorkspace: boolean;
  liveCursor: string | null;
};

export type OkWorkspaceState = Extract<GridsWorkspaceState, { kind: "ok" }>;
