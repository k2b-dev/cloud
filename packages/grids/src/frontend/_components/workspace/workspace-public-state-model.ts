import type { DateContext } from "@k2b/stdlib";
import type { z } from "zod";
import type { projectCustomApp, projectCustomAppSummaries } from "../../../api/custom-apps";
import type { PublicDocumentCatalogFacets } from "../../../api/document-public-contracts";
import type { PublicDslQueryPreviewResponse } from "../../../api/gql-public";
import type { PublicRecordHistoryEntry } from "../../../api/public-audit";
import type {
  PublicBase,
  PublicField,
  PublicForm,
  PublicGridFile,
  PublicGridRecord,
  PublicTable,
  PublicView,
} from "../../../api/public-dto";
import type { PublicReferencedByPage } from "../../../api/referenced-by";
import type {
  PublicGridsWorkflowLauncherSchema,
  PublicGridsWorkflowRunSchema,
  PublicGridsWorkflowRunStatsSchema,
  PublicGridsWorkflowSchema,
  PublicGridsWorkflowStepRunSchema,
  PublicWorkflowTriggerRuntimeStateSchema,
} from "../../../api/workflow-public-contracts";
import type { RecordDisplayConfig, RecordQuery } from "../../../contracts";
import type { BaseNavigation } from "../../../navigation-contracts";
import type { CombinedRecordOrigin } from "../../../service";
import type { DocumentCatalogState } from "../documents/document-catalog-url-state";
import type {
  PublicDocument,
  PublicDocumentBrowseResponse,
  PublicDocumentTemplate,
  PublicDocumentTemplateSummary,
  PublicRecordSnapshotSummary,
} from "../documents/public-document-types";
import type { RecordsState } from "../records-view/query-url";
import type { GridsDocumentViewMode } from "../sidebar/GridsSettingsStore";
import type { WorkflowUrlState } from "../workflows/workflow-url-state";
import type { WorkspaceGroupBucket } from "./workspace-state-model";

export type PublicCustomApp = Awaited<ReturnType<typeof projectCustomApp>>;
type PublicCustomAppSummary = Awaited<ReturnType<typeof projectCustomAppSummaries>>[number];
export type PublicWorkflow = z.infer<typeof PublicGridsWorkflowSchema>;
export type PublicWorkflowLauncher = z.infer<typeof PublicGridsWorkflowLauncherSchema>;
export type PublicWorkflowRun = z.infer<typeof PublicGridsWorkflowRunSchema>;
export type PublicWorkflowStepRun = z.infer<typeof PublicGridsWorkflowStepRunSchema>;
export type PublicWorkflowRunStats = z.infer<typeof PublicGridsWorkflowRunStatsSchema>;
export type PublicWorkflowTriggerRuntimeState = z.infer<typeof PublicWorkflowTriggerRuntimeStateSchema>;

export type PublicWorkspaceCatalog = {
  customApps: PublicCustomAppSummary[];
  workflows: PublicWorkflow[];
  workflowLaunchers: PublicWorkflowLauncher[];
  workflowLevels: Record<string, "none" | "read" | "write" | "admin">;
  tables: PublicTable[];
  tableLevels: Record<string, "none" | "read" | "write" | "admin">;
  fieldsByTable: Record<string, PublicField[]>;
  viewsByTable: Record<string, PublicView[]>;
  formsByTable: Record<string, PublicForm[]>;
  documentTemplatesByTable: Record<string, PublicDocumentTemplateSummary[]>;
  documentTemplateLevels: Record<string, "none" | "read" | "write" | "admin">;
  sidebarForms: Array<{ form: PublicForm; table: PublicTable }>;
  sidebarDocumentTemplates: Array<{ template: PublicDocumentTemplateSummary; table: PublicTable }>;
  /** Live records per public table id, counted up to one past the cap ("10.000+"); without it a page shows no counts. */
  recordCounts?: Record<string, number>;
  /** The base's documents, counted up to one past the cap; without it the sidebar's "Dokumente" shows no count. */
  documentCount?: number;
};

type PublicRuntimeView = PublicView & { query: RecordQuery; displayConfig: RecordDisplayConfig };
export type PublicWorkspaceBulkLauncher = PublicWorkflowLauncher & { workflowRevision: number; workflowId: string };
export type PublicWorkspaceRecordLauncher = PublicWorkflowLauncher & {
  workflowRevision: number;
  workflowId: string;
  correctionPrefillFieldCount: number;
};

export type PublicWorkspaceRecordDetail = {
  recordId: string;
  relationLabels: Record<string, string>;
  filesByField: Record<string, PublicGridFile[]>;
  documents: { items: PublicDocument[]; cursor: string | null; hasMore: boolean };
  snapshots: PublicRecordSnapshotSummary[];
  auditEntries: PublicRecordHistoryEntry[];
  combinedOrigin: CombinedRecordOrigin | null;
  /** The first page of records that reference this one; `null` when the browser loads it. */
  referencedBy: PublicReferencedByPage | null;
};

export type PublicWorkspaceRecordsRoute = {
  kind: "records";
  activeTable: PublicTable;
  activeView: PublicRuntimeView | null;
  fields: PublicField[];
  formsForTable: PublicForm[];
  canReadTable: boolean;
  canWriteRecords: boolean;
  canManageActiveTable: boolean;
  canEditActiveView: boolean;
  otherTables: Array<{ id: string; name: string }>;
  initialState: RecordsState;
  initialData: {
    items?: PublicGridRecord[];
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
  initialSelectedRecord: PublicGridRecord | null;
  initialSelectedRecordDetail: PublicWorkspaceRecordDetail | null;
  documentTemplates: PublicDocumentTemplateSummary[];
  relationLabels: Record<string, string>;
  activeViewColumns: RecordQuery["columns"] | undefined;
  groupedExplode: boolean;
  activeRecordQuery: RecordQuery | null;
  displayConfig: RecordDisplayConfig;
  bulkSelectionLaunchers: PublicWorkspaceBulkLauncher[];
  recordActionLaunchers: PublicWorkspaceRecordLauncher[];
};

export type PublicWorkspaceQueryResultViewRoute = {
  kind: "queryResultView";
  activeTable: PublicTable;
  activeView: PublicView;
  fields: PublicField[];
  canManageActiveTable: boolean;
  canEditActiveView: boolean;
  initialCursor: string | null;
  initialResult: PublicDslQueryPreviewResponse | null;
  /** The base's saved queries (views whose source groups or aggregates), in catalog order: the tabs of the query screen. */
  savedQueryIds: string[];
  /** A changed source of this view that the address keeps (`q`), not saved yet: the editor opens with it. */
  initialDraft: string | null;
};

export type PublicWorkspaceWorkflowOverview = {
  filters: WorkflowUrlState;
  stats: PublicWorkflowRunStats;
  runs: { items: PublicWorkflowRun[]; nextCursor: string | null };
  launchers: PublicWorkflowLauncher[];
  triggerState: PublicWorkflowTriggerRuntimeState | null;
};

export type PublicWorkspaceWorkflowRunDetail = {
  run: PublicWorkflowRun;
  inputLabels: Record<string, string>;
  provenance: { workflowName: string | null; actorLabel: string | null; serviceAccountLabel: string | null; launcherName: string | null };
  steps: PublicWorkflowStepRun[];
  stepsTruncated: boolean;
  documents: { items: PublicDocument[]; total: number; hasMore: boolean; nextOffset: number | null };
};

export type PublicWorkspaceRoute =
  | {
      kind: "customApp";
      app: PublicCustomApp;
      initialSettingsOpen: boolean;
    }
  | PublicWorkspaceRecordsRoute
  | PublicWorkspaceQueryResultViewRoute
  | {
      kind: "workflows";
      activeWorkflow: PublicWorkflow | null;
      canRunActiveWorkflow: boolean;
      canManageActiveWorkflow: boolean;
      selectedRunId: string | null;
      initialOverview: PublicWorkspaceWorkflowOverview;
      initialSelectedRun: PublicWorkspaceWorkflowRunDetail | null;
    }
  | {
      kind: "query";
      initialQuery: string;
      initialCursor: string | null;
      initialPreview?: PublicDslQueryPreviewResponse | null;
      queryPath: string;
      /** The base's saved queries (views whose source groups or aggregates), in catalog order: the tabs of the query screen. */
      savedQueryIds: string[];
      currentSource?:
        | { kind: "table"; tableId: string; label: string; ref: string }
        | { kind: "view"; viewId: string; label: string; ref: string };
    }
  | {
      kind: "documentTemplate";
      table: PublicTable;
      template: PublicDocumentTemplateSummary;
      editableTemplate: PublicDocumentTemplate | null;
      canWriteTemplate: boolean;
      canManageTemplate: boolean;
      initialRecordId: string | null;
      initialDocumentViewMode: GridsDocumentViewMode;
      initialBrowserPage: PublicDocumentBrowseResponse;
    }
  | {
      kind: "documents";
      canWriteDocuments: boolean;
      initialCatalog: DocumentCatalogState;
      facets: PublicDocumentCatalogFacets;
      initialBrowserPage: PublicDocumentBrowseResponse;
    }
  | { kind: "overview" }
  | { kind: "empty" };

type WorkspaceFailureState =
  | { kind: "notFound"; title: string; message: string }
  | { kind: "accessDenied"; title: string; message: string }
  | { kind: "invalidQuery"; title: string; message: string }
  | { kind: "redirect"; href: string };

type PublicWorkspaceState =
  | WorkspaceFailureState
  | {
      kind: "ok";
      base: PublicBase;
      navigation?: BaseNavigation;
      initialNavigationExpansion?: string[];
      title: Array<{ title: string; href?: string }>;
      rememberPath: string;
      adminModeRequested: boolean;
      editModeToggleHref: string;
      canManageBase: boolean;
      canCreateTables: boolean;
      canUseEditMode: boolean;
      canUseQueryWorkspace: boolean;
      /** The live topic's position when the page was rendered; every live subscription of the page resumes after it. */
      liveCursor: string | null;
      workspaceRevision?: import("../../../service/workspace-revision").WorkspaceRevision;
      dateConfig?: DateContext;
      catalog: PublicWorkspaceCatalog;
      route: PublicWorkspaceRoute;
    };

export type PublicOkWorkspaceState = Extract<PublicWorkspaceState, { kind: "ok" }>;
