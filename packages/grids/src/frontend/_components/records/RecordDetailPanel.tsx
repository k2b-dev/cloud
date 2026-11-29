import { accessMemberEntries } from "@k2b/cloud/access/members";
import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import type { DateContext } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { DetailAccess, type DetailLinkItem, prompts, toast, useLocale } from "@k2b/ui";
import {
  type Action,
  Avatar,
  Button,
  Canvas,
  Dialog,
  Facts,
  Failed,
  Icon,
  Input,
  Loading,
  Menu,
  type MenuEntry,
  Pane,
  Prose,
} from "@k2b/ui/v2";
import { createEffect, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import type { PublicField as Field, PublicGridRecord as GridRecord } from "../../../api/public-dto";
import type { PublicRecordFinalizationReadiness, PublicRecordFinalizationRequest } from "../../../api/record-finalization";
import type { ColumnSpec, RecordMutationAudit, TableAuditPolicy } from "../../../contracts";
import { recordAuditRequirementFor } from "../../../record-audit-policy";
import { type CorrectionDraftIntent, correctionDraftIntent } from "../../../workflows/contracts";
import type { PublicDocumentTemplateSummary } from "../documents/public-document-types";
import { isUserEditable } from "../fields/field-prompt-schema";
import { fieldTypeIcon } from "../fields/field-type-meta";
import { kindMark } from "../frame/kind-marks";
import { compactFieldText } from "../records-view/RecordCell";
import { choiceTone } from "../records-view/record-cell-format";
import { FieldValue } from "../table/FieldValue";
import { resolveFieldDisplay } from "../table/field-display";
import { errorMessage } from "../utils/api-helpers";
import { createRetryToasts } from "../utils/feedback";
import type {
  PublicWorkspaceRecordDetail as WorkspaceRecordDetail,
  PublicWorkspaceRecordLauncher as WorkspaceRecordLauncher,
} from "../workspace/workspace-public-state-model";
import { recordMessages } from "./messages";
import { openRecordAuditDialog } from "./RecordAuditDialog";
import RecordDocumentsSection from "./RecordDocumentsSection";
import RecordFileField from "./RecordFileField";
import RecordHistorySection from "./RecordHistorySection";
import { hasRecordDetailValue } from "./RecordReadView";
import { RecordLinks } from "./RecordReferencedBy";
import { recordRows } from "./RecordRowsSection";
import { avatarImage, createRecordTimeline, TIMELINE_FOLD } from "./RecordTimeline";
import { openRecordUpsertDialog, RecordSaveConflictError } from "./RecordUpsertDialog";
import RecordVersions from "./RecordVersions";
import type { RecordAccess } from "./record-access";
import { CorrectionDraftInvocationError, createCorrectionDraft } from "./record-correction";
import { fieldDisplayFormatForView, recordDisplayTitle, recordTitleField } from "./record-display";
import type { Glance, ObjectHeadFact, ObjectHeadProblem } from "./record-head-model";
import { recordPageMessages } from "./record-page-messages";
import {
  choiceOptions,
  currentOption,
  daysUntil,
  isCode,
  isShortText,
  nextOption,
  optionValue,
  readsInLine,
  recordFacts,
  recordNumber,
  recordProblem,
} from "./record-page-model";

type Props = {
  baseId: string;
  tableId: string;
  tableName: string;
  fields: Field[];
  auditPolicy: TableAuditPolicy;
  /** Currently-displayed record. Controlled by RecordsView — when the
   *  user clicks a different row in the grid, the parent passes a new
   *  record here. null = panel renders nothing. */
  record: () => GridRecord | null;
  detail: () => WorkspaceRecordDetail | null;
  documentTemplates: PublicDocumentTemplateSummary[];
  /** "live" = edit/delete; "trash" = restore. Driven by the URL state's
   *  trash flag, lifted up to the parent. */
  mode: () => "live" | "trash";
  /** True if the user can edit/delete records on this table. */
  canWrite: boolean;
  canRunWorkflows: boolean;
  /** Pre-resolved labels for linked records (target id → display label).
   *  Built SSR-side; used by relation cells to render presentable
   *  values instead of raw UUIDs. */
  relationLabels?: Record<string, string>;
  fieldsByTable?: Record<string, Field[]>;
  viewColumns?: ColumnSpec[];
  dateConfig?: DateContext;
  /** Server time for the same history on the server and the first browser render. */
  now?: string;
  /** Close the panel (delegates URL writeback to RecordsView). */
  onClose: () => void;
  /** Emitted after a successful edit. RecordsView refetches the data
   *  resource so the grid reflects the new value. */
  onUpdated: (record: GridRecord) => void;
  /** Emitted after a successful delete or restore. RecordsView closes
   *  the panel + refetches. */
  onRemoved: () => void;
  recordActionLaunchers: WorkspaceRecordLauncher[];
  onOpenRecord: (recordId: string) => void;
  /** The way back to the list on the phone: the list's address without the open record. */
  back: Action;
  /** Who has access to the base, read-only; it loads once the first record opens. */
  access?: RecordAccess;
  /** The viewer, marked as "You" among the people with access. */
  currentUserId?: string;
  /** The records before and after this one in the list as it stands; they open in place. */
  previous?: Action;
  next?: Action;
  /** Where the table lives (its base), for the head's quiet line. */
  placeName?: string;
  /** The table's own symbol, the sign of its records. */
  tableIcon?: string | null;
};

const recordLauncherIntent = (launcher: WorkspaceRecordLauncher): CorrectionDraftIntent =>
  launcher.config.kind === "record" ? correctionDraftIntent(launcher.config) : "correction";

export default function RecordDetailPanel(props: Props) {
  const locale = useLocale();
  createEffect(() => props.access?.load());
  const t = () => recordMessages.resolve([locale()]).t;
  const retryToast = createRetryToasts();
  let disposed = false;
  let correctionOperation: { key: string; id: string } | null = null;
  let correctionRecordId: string | null = null;
  const record = () => props.record();
  const mode = () => props.mode();
  const intentLabel = (intent: CorrectionDraftIntent): string => (intent === "cancellation" ? t().cancellation : t().correction);
  const sharedRecordActionIntent = (): CorrectionDraftIntent | null => {
    const intents = new Set(props.recordActionLaunchers.map(recordLauncherIntent));
    return intents.size === 1 ? (intents.values().next().value ?? null) : null;
  };
  const finalizationQueryEnabled = () => {
    const rec = record();
    return Boolean(rec && props.canWrite && mode() === "live" && !rec.finalizedAt);
  };
  const finalizationQuery = query.create({
    source: record,
    enabled: finalizationQueryEnabled,
    load: async (rec, { abortSignal }) => {
      if (!rec) throw new Error(t().noRecordSelected);
      const response = await apiClient.records[":tableId"][":recordId"].finalization.$get(
        { param: { tableId: props.tableId, recordId: rec.id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().finalizationRefreshFailed));
      return response.json();
    },
  });
  const finalization = () =>
    !finalizationQueryEnabled() || finalizationQuery.stale() || finalizationQuery.error() ? null : (finalizationQuery.data() ?? null);

  const visibleFields = () => props.fields.filter((f) => !f.deletedAt);
  const formatDateTime = (value: string) =>
    new Intl.DateTimeFormat(props.dateConfig?.locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: props.dateConfig?.timeZone,
    }).format(new Date(value));

  async function refreshFinalization(rec: GridRecord): Promise<PublicRecordFinalizationReadiness> {
    if (record()?.id !== rec.id) throw new Error(t().selectedRecordChanged);
    await finalizationQuery.refresh();
    const refreshError = finalizationQuery.error();
    if (refreshError) throw refreshError;
    const readiness = finalization();
    if (!readiness) throw new Error(t().finalizationRefreshFailed);
    return readiness;
  }

  const reportFinalizationError = (error: Error) => {
    prompts.error(error.message);
    const rec = record();
    if (!rec) return;
    void refreshFinalization(rec).catch(() => prompts.error(t().actionRefreshFailed));
  };
  /** The change was saved, only the finalization state is stale, so Retry repeats the refresh, not the change. */
  const refreshAfterFinalizationMutation = (): void => {
    void (async () => {
      await finalizationQuery.refresh();
      if (finalizationQuery.error()) throw finalizationQuery.error();
    })().catch(() => retryToast(t().successRefreshFailed, { retryLabel: t().retry, retry: refreshAfterFinalizationMutation }));
  };

  // ---- Mutations ---------------------------------------------------------
  const [updating, setUpdating] = createSignal(false);
  const updateRecord = async (rec: GridRecord, payload: Record<string, unknown>, audit?: RecordMutationAudit, version = rec.version) => {
    setUpdating(true);
    try {
      const res = await apiClient.records[":tableId"][":recordId"].$patch(
        {
          param: { tableId: props.tableId, recordId: rec.id },
          json: { values: payload, audit },
        },
        { headers: { "If-Match": String(version) } },
      );
      if (res.status === 409) throw new RecordSaveConflictError(await errorMessage(res, t().updateFailed));
      if (!res.ok) throw new Error(await errorMessage(res, t().updateFailed));
      props.onUpdated(await res.json());
    } finally {
      setUpdating(false);
    }
  };

  const deleteMut = mutations.create<string, { rec: GridRecord; audit?: RecordMutationAudit }>({
    mutation: async ({ rec, audit }) => {
      const res = await apiClient.records[":tableId"][":recordId"].trash.$post({
        param: { tableId: props.tableId, recordId: rec.id },
        json: { audit },
      });
      if (res.status >= 400) throw new Error(await errorMessage(res, t().deleteFailed));
      return rec.id;
    },
    onSuccess: () => props.onRemoved(),
    onError: (e) => toast.error(e.message),
  });

  const restoreMut = mutations.create<string, { rec: GridRecord; audit?: RecordMutationAudit }>({
    mutation: async ({ rec, audit }) => {
      const res = await apiClient.records[":tableId"][":recordId"].restore.$post({
        param: { tableId: props.tableId, recordId: rec.id },
        json: { audit },
      });
      if (res.status >= 400) throw new Error(await errorMessage(res, t().restoreFailed));
      return rec.id;
    },
    onSuccess: () => props.onRemoved(),
    onError: (e) => toast.error(e.message),
  });

  const createCorrectionMut = mutations.create<
    { recordId: string; tableId: string; originalRecordId: string; intent: CorrectionDraftIntent },
    { rec: GridRecord; launcher: WorkspaceRecordLauncher; operationId: string }
  >({
    mutation: async ({ rec, launcher, operationId }, { abortSignal }) => {
      const result = await createCorrectionDraft({
        launcherId: launcher.id,
        expectedRevision: launcher.workflowRevision,
        recordId: rec.id,
        operationId,
        signal: abortSignal,
        locale: locale(),
      });
      if (result.tableId !== props.tableId) {
        throw new CorrectionDraftInvocationError(t().linkedDraftWrongTable, false);
      }
      return { ...result, originalRecordId: rec.id, intent: recordLauncherIntent(launcher) };
    },
    onSuccess: (result) => {
      correctionOperation = null;
      correctionRecordId = null;
      if (!disposed && record()?.id === result.originalRecordId) props.onOpenRecord(result.recordId);
      const label = intentLabel(result.intent);
      toast.success(t().linkedDraftReady({ intent: label }), {
        title: result.intent === "cancellation" ? t().cancellationCreated : t().correctionCreated,
      });
    },
    onError: (error) => {
      correctionRecordId = null;
      if (error instanceof CorrectionDraftInvocationError && !error.retrySameOperation) correctionOperation = null;
      toast.error(error.message);
    },
    onAbort: () => {
      correctionRecordId = null;
    },
  });

  createEffect(() => {
    const currentRecordId = record()?.id ?? null;
    if (correctionRecordId && currentRecordId !== correctionRecordId && createCorrectionMut.loading()) createCorrectionMut.abort();
  });

  onCleanup(() => {
    disposed = true;
    createCorrectionMut.abort();
  });

  const finalizeMut = mutations.create<GridRecord, GridRecord>({
    mutation: async (rec) => {
      const res = await apiClient.records[":tableId"][":recordId"].finalize.$post({
        param: { tableId: props.tableId, recordId: rec.id },
      });
      if (!res.ok) throw new Error(await errorMessage(res, t().finalizeFailed));
      return res.json();
    },
    onSuccess: (updated) => {
      props.onUpdated(updated);
    },
    onError: reportFinalizationError,
  });

  const requestFinalizationMut = mutations.create<
    PublicRecordFinalizationRequest,
    { rec: GridRecord; comment: string | null },
    { rec: GridRecord }
  >({
    onBefore: ({ rec }) => ({ rec }),
    mutation: async ({ rec, comment }) => {
      const response = await apiClient.records[":tableId"][":recordId"].finalization.request.$post({
        param: { tableId: props.tableId, recordId: rec.id },
        json: { comment },
      });
      if (!response.ok) throw new Error(await errorMessage(response, t().requestFinalizationFailed));
      return response.json();
    },
    onSuccess: (_request, context) => {
      if (context) props.onUpdated(context.rec);
      refreshAfterFinalizationMutation();
    },
    onError: reportFinalizationError,
  });

  const approveFinalizationMut = mutations.create<GridRecord, { rec: GridRecord; requestId: string; comment: string | null }>({
    mutation: async ({ rec, requestId, comment }) => {
      const response = await apiClient.records[":tableId"][":recordId"].finalization.approve.$post({
        param: { tableId: props.tableId, recordId: rec.id },
        json: { requestId, comment },
      });
      if (!response.ok) throw new Error(await errorMessage(response, t().approveFinalizationFailed));
      return response.json();
    },
    onSuccess: (updated) => {
      props.onUpdated(updated);
    },
    onError: reportFinalizationError,
  });

  const rejectFinalizationMut = mutations.create<
    PublicRecordFinalizationRequest,
    { rec: GridRecord; requestId: string; comment: string | null },
    { rec: GridRecord }
  >({
    onBefore: ({ rec }) => ({ rec }),
    mutation: async ({ rec, requestId, comment }) => {
      const response = await apiClient.records[":tableId"][":recordId"].finalization.reject.$post({
        param: { tableId: props.tableId, recordId: rec.id },
        json: { requestId, comment },
      });
      if (!response.ok) throw new Error(await errorMessage(response, t().rejectFinalizationFailed));
      return response.json();
    },
    onSuccess: (_request, context) => {
      if (context) props.onUpdated(context.rec);
      refreshAfterFinalizationMutation();
    },
    onError: reportFinalizationError,
  });

  const resolutionLoading = () =>
    approveFinalizationMut.loading() ||
    rejectFinalizationMut.loading() ||
    finalizationQuery.refreshing() ||
    finalizationQuery.stale() ||
    Boolean(finalizationQuery.error());

  // ---- Handlers ----------------------------------------------------------
  const handleEdit = async (rec: GridRecord) => {
    const usable = visibleFields().filter((f) => isUserEditable(f.type) || f.type === "relation");
    if (usable.length === 0) {
      prompts.error(t().noEditableFieldsAdd);
      return;
    }
    let audit: RecordMutationAudit | undefined;
    await openRecordUpsertDialog({
      mode: "edit",
      fields: visibleFields(),
      baseId: props.baseId,
      tableName: props.tableName,
      record: rec,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      onSubmit: (payload, version) => updateRecord(rec, payload, audit, version),
      reloadRecord: async () => {
        const response = await apiClient.records[":tableId"][":recordId"].$get({
          param: { tableId: props.tableId, recordId: rec.id },
          query: {},
        });
        if (!response.ok) throw new Error(await errorMessage(response, t().updateFailed));
        return response.json();
      },
      beforeSubmit: async (payload, baselineData) => {
        const changedFieldIds = Object.keys(payload).filter(
          (fieldId) => JSON.stringify(payload[fieldId]) !== JSON.stringify(baselineData[fieldId]),
        );
        const requirement = recordAuditRequirementFor(props.auditPolicy, "update", changedFieldIds);
        if (!requirement) {
          audit = undefined;
          return true;
        }
        const answer = await openRecordAuditDialog({
          operation: "update",
          requirement,
          recordTitle: recordDisplayTitle({
            fields: props.fields,
            record: rec,
            fieldsByTable: props.fieldsByTable,
            relationLabels: props.relationLabels,
            dateConfig: props.dateConfig,
            viewColumns: props.viewColumns,
          }),
        });
        if (!answer) return false;
        audit = answer;
        return true;
      },
    });
  };

  const handleDelete = async (rec: GridRecord) => {
    if (deleteMut.loading()) return;
    const title = recordDisplayTitle({
      fields: props.fields,
      record: rec,
      fieldsByTable: props.fieldsByTable,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      viewColumns: props.viewColumns,
    });
    const requirement = recordAuditRequirementFor(props.auditPolicy, "delete");
    const audit = requirement ? await openRecordAuditDialog({ operation: "delete", requirement, recordTitle: title }) : undefined;
    if (requirement && !audit) return;
    if (
      !requirement &&
      !(await prompts.confirm(t().movedToTrashDetail({ title, table: props.tableName }), {
        title: t().moveToTrashTitle,
        variant: "danger",
        confirmText: t().moveToTrash,
      }))
    ) {
      return;
    }
    deleteMut.mutate({ rec, audit: audit ?? undefined });
  };

  const handleRestore = async (rec: GridRecord) => {
    if (restoreMut.loading()) return;
    const requirement = recordAuditRequirementFor(props.auditPolicy, "restore");
    const audit = requirement
      ? await openRecordAuditDialog({
          operation: "restore",
          requirement,
          recordTitle: recordDisplayTitle({
            fields: props.fields,
            record: rec,
            fieldsByTable: props.fieldsByTable,
            relationLabels: props.relationLabels,
            dateConfig: props.dateConfig,
            viewColumns: props.viewColumns,
          }),
        })
      : undefined;
    if (requirement && !audit) return;
    restoreMut.mutate({ rec, audit: audit ?? undefined });
  };

  const handleCreateCorrection = async (rec: GridRecord, launcher: WorkspaceRecordLauncher) => {
    if (createCorrectionMut.loading()) return;
    const intent = recordLauncherIntent(launcher);
    const label = intentLabel(intent);
    const copySummary =
      launcher.correctionPrefillFieldCount === 0 ? t().noValuesCarried : t().valuesCarried({ count: launcher.correctionPrefillFieldCount });
    const confirmed = await prompts.confirm(
      t().createLinkedDraftConfirm({ intent: label, copy: copySummary, cancellation: intent === "cancellation" }),
      {
        title: launcher.name,
        icon: intent === "cancellation" ? "ti ti-file-off" : "ti ti-file-pencil",
        confirmText: intent === "cancellation" ? t().createCancellationDraft : t().createCorrectionDraft,
      },
    );
    if (!confirmed || disposed) return;
    const current = record();
    const currentLauncher = props.recordActionLaunchers.find((candidate) => candidate.id === launcher.id);
    if (
      !current ||
      current.id !== rec.id ||
      mode() !== "live" ||
      !current.finalizedAt ||
      !currentLauncher ||
      currentLauncher.updatedAt !== launcher.updatedAt ||
      currentLauncher.workflowRevision !== launcher.workflowRevision
    ) {
      return;
    }
    const key = `${launcher.id}:${rec.id}`;
    if (correctionOperation?.key !== key) correctionOperation = { key, id: crypto.randomUUID() };
    correctionRecordId = rec.id;
    createCorrectionMut.mutate({ rec, launcher: currentLauncher, operationId: correctionOperation.id });
  };

  const handleFinalize = async (rec: GridRecord) => {
    if (finalizeMut.loading()) return;
    let readiness = finalization();
    if (!readiness) {
      try {
        readiness = await refreshFinalization(rec);
      } catch (error) {
        prompts.error(error instanceof Error ? error.message : t().finalizationRefreshFailed);
        return;
      }
    }
    if (!readiness.enabled) {
      prompts.error(t().finalizationDisabled);
      return;
    }
    if (readiness.missing.length > 0) {
      prompts.error(
        t().completeBeforeFinalizing({ fields: readiness.missing.map((item) => `• ${item.fieldName}: ${item.message}`).join("\n") }),
      );
      return;
    }
    if (readiness.mode === "fourEyes") {
      const result = await prompts.form({
        title: t().requestFinalization,
        icon: "ti ti-user-check",
        confirmText: t().requestFinalization,
        fields: {
          info: {
            type: "info" as const,
            content: t().requestFinalizationInfo,
          },
          comment: {
            type: "text" as const,
            label: t().comment,
            description: t().reviewerContext,
            multiline: true,
            lines: 3,
            maxLength: 2_000,
          },
        },
      });
      if (result) requestFinalizationMut.mutate({ rec, comment: result.comment?.trim() || null });
      return;
    }
    const assigned = readiness.assignedOnFinalization.map((item) => item.fieldName);
    const confirmed = await prompts.confirm(
      `${recordDisplayTitle({ fields: props.fields, record: rec, fieldsByTable: props.fieldsByTable, relationLabels: props.relationLabels, dateConfig: props.dateConfig, viewColumns: props.viewColumns })}\n\n${assigned.length ? `${t().idsAssigned({ ids: assigned.join(", ") })}\n\n` : ""}${t().finalizationLockDetail}`,
      { title: t().finalizeRecordTitle, confirmText: t().finalize, variant: "danger" },
    );
    if (confirmed) finalizeMut.mutate(rec);
  };

  const resolveFinalizationRequest = async (rec: GridRecord, operation: "approve" | "reject") => {
    if (resolutionLoading()) return;
    const requestId = finalization()?.request?.id;
    if (!requestId) {
      prompts.error(t().requestChanged);
      return;
    }
    const result = await prompts.form({
      title: operation === "approve" ? t().approveTitle : t().rejectTitle,
      icon: operation === "approve" ? "ti ti-lock-check" : "ti ti-user-x",
      confirmText: operation === "approve" ? t().approveFinalize : t().rejectRequest,
      ...(operation === "approve" ? { variant: "danger" as const } : {}),
      fields: {
        info: {
          type: "info" as const,
          content: operation === "approve" ? t().approvalDetail : t().rejectionDetail,
        },
        comment: {
          type: "text" as const,
          label: t().comment,
          description: t().decisionContext,
          multiline: true,
          lines: 3,
          maxLength: 2_000,
        },
      },
    });
    if (!result) return;
    const input = { rec, requestId, comment: result.comment?.trim() || null };
    if (operation === "approve") approveFinalizationMut.mutate(input);
    else rejectFinalizationMut.mutate(input);
  };

  const editable = (rec: GridRecord) => props.canWrite && mode() === "live" && !rec.finalizedAt;
  const reviewPending = () => finalization()?.request?.status === "pending";
  const canResolveReview = () => reviewPending() && Boolean(finalization()?.canResolveRequest);
  const fourEyes = () => finalization()?.mode === "fourEyes";
  // While one of the menu's commands runs, its entries stay disabled.
  const menuBusy = () =>
    deleteMut.loading() || finalizeMut.loading() || requestFinalizationMut.loading() || rejectFinalizationMut.loading();
  // ── v2 render: the record as a page (mockup w4-grids-rest v3, section 4) ───────────────────────────
  const page = () => recordPageMessages.resolve([locale()]).t;
  const cloudId = useCloudIdCopy();
  const cloudIdText = () => cloudIdMessages.resolve([locale()]).t;
  const now = () => (props.now ? new Date(props.now) : new Date());
  const timeZone = () => props.dateConfig?.timeZone;
  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(props.dateConfig?.locale ?? locale(), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: props.dateConfig?.timeZone,
    }).format(new Date(value));
  const shown = () => visibleFields();
  const titleField = () => recordTitleField(shown());
  const formatOf = (field: Field) => fieldDisplayFormatForView(field, props.viewColumns);
  const facts = () => recordFacts(shown(), titleField()?.id);
  const factIds = () => new Set(facts().map((fact) => fact.field.id));
  const stateField = () => facts().find((fact) => fact.kind === "status")?.field;
  const dueField = () => facts().find((fact) => fact.kind === "due")?.field;
  /** What the record is, beside its label: every field that reads in one line and is no fact of the head. */
  const detailFields = (rec: GridRecord) =>
    shown().filter(
      (field) =>
        field.id !== titleField()?.id &&
        // the record's number stands in its head's line
        !(field.type === "id" && recordNumber(shown(), rec) === String(rec.data[field.id] ?? "")) &&
        !factIds().has(field.id) &&
        (readsInLine(field) || isShortText(field, rec.data[field.id]) || singleLink(field, rec) !== undefined) &&
        !["created_at", "updated_at", "created_by", "updated_by"].includes(field.type),
    );
  /** Long values people read stand open in sections of their own. */
  const longFields = (rec: GridRecord) =>
    shown().filter(
      (field) =>
        field.id !== titleField()?.id &&
        ["longtext", "json"].includes(field.type) &&
        !isShortText(field, rec.data[field.id]) &&
        hasRecordDetailValue(rec.data[field.id]),
    );
  const listFields = () => shown().filter((field) => field.type === "object_list");
  const fileFields = () => shown().filter((field) => field.type === "file");
  const fullValue = (field: Field, rec: GridRecord) => (
    <FieldValue
      field={field}
      value={rec.data[field.id]}
      record={rec}
      allFields={props.fields}
      baseId={props.baseId}
      fieldsByTable={props.fieldsByTable}
      relationLabels={props.relationLabels}
      dateConfig={props.dateConfig}
      format={formatOf(field)}
      mode="detail"
      empty="—"
      linkLookup
      showBarcodeOpenAction
    />
  );
  /** A linked record as one value: its name, and its address where the table it lives in is known. */
  const singleLink = (field: Field, rec: GridRecord): Glance | undefined => {
    if (field.type !== "relation") return undefined;
    const intent = resolveFieldDisplay({ field, value: rec.data[field.id], relationLabels: props.relationLabels, locale: locale() });
    if (intent.kind !== "relation" || intent.items.length !== 1) return undefined;
    const item = intent.items[0]!;
    const targetTableId = (field.config as { targetTableId?: string }).targetTableId;
    return {
      kind: "link",
      name: item.label,
      href:
        targetTableId && item.linkable !== false
          ? `/app/grids/${encodeURIComponent(props.baseId)}/table/${encodeURIComponent(targetTableId)}?record=${encodeURIComponent(item.id)}`
          : undefined,
    };
  };
  /** A value at a glance where Grids has one (a state, a person's face, an amount in its currency, a day, a code). */
  const glanceOf = (field: Field, rec: GridRecord): Glance => {
    const value = rec.data[field.id];
    if (!hasRecordDetailValue(value)) return { kind: "none" };
    // a state is its dot and word; a choice without a state colour is its word
    const option = field.type === "select" && !(field.config as { multiple?: unknown }).multiple ? currentOption(field, value) : undefined;
    if (option) return { kind: "state", label: option.label, tone: choiceTone(option.color) };
    // a person stands with their face; a group with its name
    if (field.type === "principal") {
      const intent = resolveFieldDisplay({ field, value, relationLabels: props.relationLabels, locale: locale() });
      const only = Array.isArray(value) && value.length === 1 ? (value[0] as { type?: unknown } | string) : undefined;
      const person = typeof only === "string" || (typeof only === "object" && only?.type === "user");
      if (intent.kind === "principal" && intent.text)
        return person ? { kind: "person", name: intent.text } : { kind: "text", text: intent.text };
    }
    const link = singleLink(field, rec);
    if (link) return link;
    if (isCode(field) && (typeof value === "string" || typeof value === "number")) return { kind: "code", text: String(value) };
    if (isShortText(field, value)) return { kind: "quote", text: value as string };
    // an amount in its currency's sign, a day with its weekday
    const text = compactFieldText({
      field,
      value,
      fieldsByTable: props.fieldsByTable ?? {},
      format: formatOf(field),
      dateConfig: props.dateConfig,
      locale: locale(),
      now: now(),
    });
    if (text !== null) return { kind: "text", text };
    return ["text", "email", "url", "phone", "number"].includes(field.type) && (typeof value === "string" || typeof value === "number")
      ? { kind: "text", text: String(value) }
      : { kind: "full" };
  };
  /** What the record is, label left: every field that reads in one line and is no fact of the head. */
  const detailFacts = (rec: GridRecord) => detailFields(rec).map((field) => ({ field, label: field.name, glance: glanceOf(field, rec) }));
  const title = (rec: GridRecord) =>
    recordDisplayTitle({
      fields: props.fields,
      record: rec,
      fieldsByTable: props.fieldsByTable,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      viewColumns: props.viewColumns,
    });
  /** The record's state as a word: in the bin, finalized, or a draft while finalization is on. */
  const stateWord = (rec: GridRecord) =>
    mode() === "trash" ? t().deleted : rec.finalizedAt ? t().finalized : finalization()?.enabled ? t().finalizationDraft : undefined;
  const dayDate = (value: string) =>
    new Intl.DateTimeFormat(props.dateConfig?.locale ?? locale(), {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      timeZone: timeZone(),
    }).format(new Date(value));
  const meta = (rec: GridRecord) =>
    [page().meta({ table: props.tableName, place: props.placeName }), stateWord(rec), page().createdOn({ date: dayDate(rec.createdAt) })]
      .filter(Boolean)
      .join(" · ");

  /** How near a due day is, in words: "in 3 Tagen", "morgen", "heute", "vor 2 Tagen". */
  const dueWords = (value: unknown) => {
    const days = daysUntil(value, now(), timeZone());
    if (days === undefined) return undefined;
    if (days === 0) return page().today;
    if (days === 1) return page().tomorrow;
    if (days === -1) return page().yesterday;
    return days > 0 ? page().inDays({ days }) : page().daysAgo({ days: -days });
  };
  const headFacts = (rec: GridRecord): ObjectHeadFact[] =>
    facts().map((fact) => ({
      label: fact.field.name,
      field: fact.field,
      glance: glanceOf(fact.field, rec),
      hint: fact.kind === "due" && hasRecordDetailValue(rec.data[fact.field.id]) ? dueWords(rec.data[fact.field.id]) : undefined,
    }));

  /** The one filled deed: the state's next option, while the record can be changed. */
  const followUp = (rec: GridRecord) => {
    const field = stateField();
    if (!field || !editable(rec) || !isUserEditable(field.type)) return undefined;
    const option = nextOption(field, rec.data[field.id]);
    return option ? { field, option } : undefined;
  };
  const runFollowUp = async (rec: GridRecord) => {
    const next = followUp(rec);
    if (!next || updating()) return;
    const requirement = recordAuditRequirementFor(props.auditPolicy, "update", [next.field.id]);
    const audit = requirement ? await openRecordAuditDialog({ operation: "update", requirement, recordTitle: title(rec) }) : undefined;
    if (requirement && !audit) return;
    try {
      await updateRecord(rec, { [next.field.id]: optionValue(rec.data[next.field.id], next.option) }, audit ?? undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t().updateFailed, { title: t().updateFailedTitle });
    }
  };

  const problem = (rec: GridRecord): ObjectHeadProblem | undefined => {
    const due = dueField();
    const state = stateField();
    const options = state ? choiceOptions(state) : [];
    const found = recordProblem({
      finalizationError: finalizationQueryEnabled() ? (finalizationQuery.error()?.message ?? null) : null,
      deleted: mode() === "trash",
      review: finalization()?.request ?? null,
      canResolveReview: canResolveReview(),
      resolutionDisabledReason: finalization()?.resolutionDisabledReason,
      due: due ? { field: due, value: rec.data[due.id] } : undefined,
      missing: finalization()?.enabled && !rec.finalizedAt ? finalization()?.missing.map((item) => item.fieldName) : undefined,
      done: Boolean(rec.finalizedAt) || (state !== undefined && currentOption(state, rec.data[state.id])?.id === options.at(-1)?.id),
      now: now(),
      timeZone: timeZone(),
    });
    if (!found) return undefined;
    switch (found.kind) {
      case "finalizationUnavailable":
        return {
          tone: "bad",
          title: page().finalizationUnavailable,
          text: found.message,
          action: { label: t().retry, icon: "refresh", onClick: () => void refreshFinalization(rec).catch(() => undefined) },
        };
      case "deleted":
        return {
          tone: "warn",
          title: page().deleted,
          text: props.canWrite ? page().deletedDetail : undefined,
          action: props.canWrite
            ? { label: t().restore, icon: "arrow-back-up", busy: restoreMut.loading(), onClick: () => void handleRestore(rec) }
            : undefined,
        };
      case "reviewPending":
        return {
          tone: "warn",
          title: page().reviewPending({ name: found.by, date: formatDateTime(found.at) }),
          text: found.reason ?? (found.canResolve ? undefined : page().reviewWaits),
          action: found.canResolve
            ? { label: t().reject, icon: "x", disabled: resolutionLoading(), onClick: () => void resolveFinalizationRequest(rec, "reject") }
            : undefined,
        };
      case "reviewRejected":
        return {
          tone: "warn",
          title: page().reviewRejected,
          text: [
            found.by && found.at ? page().reviewRejectedBy({ name: found.by, date: formatDateTime(found.at) }) : "",
            found.comment ?? "",
          ]
            .filter(Boolean)
            .join(" "),
          action:
            editable(rec) && finalization()?.enabled
              ? { label: fourEyes() ? t().requestFinalization : t().finalize, icon: "lock", onClick: () => void handleFinalize(rec) }
              : undefined,
        };
      case "missing":
        return {
          tone: "warn",
          title: page().missing({ count: found.fields.length }),
          text: found.fields.join(", "),
          action: editable(rec) ? { label: page().complete, icon: "pencil", onClick: () => void handleEdit(rec) } : undefined,
        };
      case "overdue":
        return {
          tone: "bad",
          title: page().overdue({ field: found.field.name, days: found.days }),
          text: editable(rec) ? page().overdueDetail : undefined,
          action: editable(rec) ? { label: t().edit, icon: "pencil", onClick: () => void handleEdit(rec) } : undefined,
        };
    }
  };

  /** Each relation value as a link row: the field, then the linked record; an empty relation stays a disabled row. */
  const outgoingLinks = (rec: GridRecord): DetailLinkItem[] =>
    shown()
      .filter((field) => field.type === "relation")
      .flatMap((field): DetailLinkItem[] => {
        const intent = resolveFieldDisplay({ field, value: rec.data[field.id], relationLabels: props.relationLabels, locale: locale() });
        const items = intent.kind === "relation" ? intent.items : [];
        const targetTableId = (field.config as { targetTableId?: string }).targetTableId;
        const icon = fieldTypeIcon(field.type, field.icon);
        if (items.length === 0 || !targetTableId)
          return [{ id: field.id, title: `${field.name} · —`, description: field.description ?? undefined, icon, disabled: true }];
        return items.map((item) => ({
          id: `${field.id}:${item.id}`,
          title: `${field.name} · ${item.label}`,
          description: field.description ?? undefined,
          icon,
          href: `/app/grids/${encodeURIComponent(props.baseId)}/table/${encodeURIComponent(targetTableId)}?record=${encodeURIComponent(item.id)}`,
        }));
      });

  /** Links stand only where there can be some: a relation field, or records that point here (or not known yet). */
  const mayHaveLinks = (rec: GridRecord) =>
    outgoingLinks(rec).length > 0 || props.detail()?.referencedBy === null || (props.detail()?.referencedBy?.items.length ?? 1) > 0;
  const [technicalOpen, setTechnicalOpen] = createSignal(false);
  /** The rarer commands on the record behind "…": finalization, its technical details, its Cloud ID, the bin. */
  const menuEntries = (rec: GridRecord): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    if (editable(rec)) {
      const finalizationEnabled = Boolean(finalization()?.enabled);
      if (canResolveReview()) {
        entries.push({ label: t().edit, icon: "pencil", disabled: menuBusy(), onClick: () => void handleEdit(rec) });
        entries.push({ label: t().reject, icon: "x", disabled: menuBusy(), onClick: () => void resolveFinalizationRequest(rec, "reject") });
      }
      if (finalizationEnabled && !reviewPending())
        entries.push({
          label: fourEyes() ? t().requestFinalization : t().finalize,
          icon: fourEyes() ? "user-check" : "lock",
          disabled: menuBusy(),
          onClick: () => void handleFinalize(rec),
        });
      if (finalizationEnabled && fourEyes() && !finalizationQuery.error())
        entries.push({
          label: t().refreshFinalization,
          icon: "refresh",
          onClick: () => void refreshFinalization(rec).catch(() => undefined),
        });
    }
    entries.push({ label: page().technical, icon: "info-circle", onClick: () => setTechnicalOpen(true) });
    if (mode() === "live" && cloudId.available())
      entries.push({ label: cloudIdText().copy, icon: "link", onClick: () => cloudId.copy({ type: "grids.record", id: rec.id }) });
    if (editable(rec))
      entries.push({ label: t().moveToTrash, icon: "trash", danger: true, disabled: menuBusy(), onClick: () => void handleDelete(rec) });
    return entries;
  };

  const correctionEntries = (rec: GridRecord): MenuEntry[] =>
    props.recordActionLaunchers.map((launcher) => ({
      label: launcher.name,
      icon: recordLauncherIntent(launcher) === "cancellation" ? "file-off" : "file-pencil",
      meta:
        launcher.correctionPrefillFieldCount === 0
          ? t().emptyLinkedDraft({ intent: intentLabel(recordLauncherIntent(launcher)) })
          : t().prefilledLinkedDraft({ intent: intentLabel(recordLauncherIntent(launcher)), count: launcher.correctionPrefillFieldCount }),
      onClick: () => void handleCreateCorrection(rec, launcher),
    }));
  const correctionLabel = () =>
    sharedRecordActionIntent() === "cancellation"
      ? t().createCancellation
      : sharedRecordActionIntent() === "correction"
        ? t().createCorrection
        : t().createFollowUp;

  /** The note field of the history: "Notiz" in the head leads to it, also on the phone where the history stands below. */
  let noteInput: HTMLInputElement | HTMLTextAreaElement | undefined;
  const writeNote = () => {
    noteInput?.scrollIntoView({ block: "center" });
    noteInput?.focus({ preventScroll: true });
  };
  const canNote = () => props.canWrite && mode() === "live" && !props.detail()?.combinedOrigin;
  const copyCode = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(page().copied);
    } catch {
      // the text it could not copy, so the person can take it by hand
      toast.error(text, { title: page().copyFailed });
    }
  };
  const attachmentCount = () =>
    fileFields().reduce((sum, field) => sum + (props.detail()?.filesByField[field.id]?.length ?? 0), 0) +
    (props.detail()?.documents?.items.length ?? 0);
  const mark = () => kindMark("table", props.tableIcon);

  return (
    <Show when={record()} keyed>
      {(rec) => {
        // the history of this record: its notes (its comments) and its changes (its audit entries), newest first
        const history = createRecordTimeline({
          get endpoint() {
            return `/api/grids/records/${encodeURIComponent(props.tableId)}/${encodeURIComponent(rec.id)}/comments`;
          },
          get notes() {
            return mode() === "live" && !props.detail()?.combinedOrigin;
          },
          get entries() {
            return props.detail()?.auditEntries ?? [];
          },
          get fields() {
            return props.fields;
          },
          get now() {
            return now();
          },
          get timeZone() {
            return timeZone();
          },
        });
        return (
          <RecordDocumentsSection
            tableId={props.tableId}
            tableName={props.tableName}
            recordId={rec.id}
            live={mode() === "live"}
            canWrite={props.canWrite}
            templates={props.documentTemplates}
            initialDocuments={props.detail()?.documents ?? { items: [], cursor: null, hasMore: false }}
            initialSnapshots={props.detail()?.snapshots ?? []}
          >
            {(documents) => (
              <Pane detail back={props.back} label={title(rec)} scrollKey={`grids-record-detail-${props.tableId}-${rec.id}`}>
                {/* The record is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-rest v3,
                    p-detail; styles in styles/record.port.css): the tinted head with its sign, name, one line, the deeds,
                    four facts and the one problem; what it is beside who did what. @k2b/ui gives the column, the controls,
                    the faces, the reading text and the states. */}
                <Canvas label={title(rec)} height="fill">
                  <div class="gd-record">
                    {(() => {
                      /** A value as the page reads it: a state's dot and word, a face and name, a code to copy … */
                      const value = (glance: Glance, field: Field, small: boolean) => {
                        switch (glance.kind) {
                          case "none":
                            return <span class="gd-muted">—</span>;
                          case "state":
                            return (
                              <span class="gd-state" data-tone={glance.tone}>
                                <span class="gd-dot" data-tone={glance.tone} />
                                {glance.label}
                              </span>
                            );
                          case "person":
                            return (
                              <>
                                <span class={small ? "gd-av18" : "gd-av22"}>
                                  <Avatar name={glance.name} image={glance.image} decorative />
                                </span>
                                {glance.name}
                              </>
                            );
                          case "link":
                            return (
                              <>
                                <span class="gd-av22">
                                  <Avatar name={glance.name} decorative />
                                </span>
                                <Show when={glance.href} fallback={<span class="gd-link">{glance.name}</span>}>
                                  {(href) => (
                                    <a class="gd-link" href={href()}>
                                      {glance.name}
                                    </a>
                                  )}
                                </Show>
                              </>
                            );
                          case "code":
                            return (
                              <>
                                <span class="gd-mono">{glance.text}</span>
                                <button
                                  type="button"
                                  class="gd-copy"
                                  aria-label={page().copy({ name: field.name })}
                                  onClick={() => void copyCode(glance.text)}
                                >
                                  <Icon name="copy" />
                                </button>
                              </>
                            );
                          case "quote":
                            return <span class="gd-quote">„{glance.text}“</span>;
                          case "text":
                            return <span class={field.type === "number" ? "gd-tab" : undefined}>{glance.text}</span>;
                          default:
                            return fullValue(field, rec);
                        }
                      };
                      const problemOf = () => problem(rec);
                      return (
                        <>
                          {/* the record scrolls in itself; on the phone its foot stays in thumb reach below it */}
                          <div class="gd-page">
                            <header class="gd-head">
                              <div class="gd-top">
                                <span class="gd-mark" aria-hidden="true">
                                  <Icon name={mark().icon} />
                                </span>
                                <div class="gd-name">
                                  <h1>{title(rec)}</h1>
                                  <p class="gd-ometa">
                                    <Show when={recordNumber(shown(), rec)}>
                                      {(number) => (
                                        <>
                                          <span class="gd-mono">{number()}</span>
                                          {" · "}
                                        </>
                                      )}
                                    </Show>
                                    {meta(rec)}
                                  </p>
                                </div>
                                <div class="gd-acts">
                                  {/* previous and next in the list as it stands; they open in place */}
                                  <span class="gd-wide">
                                    <Button
                                      icon="chevron-up"
                                      label={page().previous}
                                      href={props.previous?.href}
                                      onNavigate={props.previous?.onNavigate}
                                      disabled={!props.previous}
                                    />
                                  </span>
                                  <span class="gd-wide">
                                    <Button
                                      icon="chevron-down"
                                      label={page().next}
                                      href={props.next?.href}
                                      onNavigate={props.next?.onNavigate}
                                      disabled={!props.next}
                                    />
                                  </span>
                                  <Show when={canNote()}>
                                    <span class="gd-wide">
                                      <Button icon="note" onClick={writeNote}>
                                        {page().note}
                                      </Button>
                                    </span>
                                  </Show>
                                  <Show
                                    when={
                                      props.canRunWorkflows &&
                                      mode() === "live" &&
                                      rec.finalizedAt &&
                                      props.recordActionLaunchers.length > 0
                                    }
                                  >
                                    <span class="gd-wide">
                                      <Menu
                                        icon={sharedRecordActionIntent() === "cancellation" ? "file-off" : "file-pencil"}
                                        disabled={createCorrectionMut.loading()}
                                        items={correctionEntries(rec)}
                                      >
                                        {correctionLabel()}
                                      </Menu>
                                    </span>
                                  </Show>
                                  <Show when={editable(rec)}>
                                    <Show
                                      when={canResolveReview()}
                                      fallback={
                                        <>
                                          <span class="gd-wide">
                                            <Button icon="pencil" busy={updating() && !followUp(rec)} onClick={() => void handleEdit(rec)}>
                                              {t().edit}
                                            </Button>
                                          </span>
                                          {/* the phone keeps the name its room: the deed as its sign */}
                                          <span class="gd-narrow">
                                            <Button
                                              icon="pencil"
                                              label={t().edit}
                                              busy={updating() && !followUp(rec)}
                                              onClick={() => void handleEdit(rec)}
                                            />
                                          </span>
                                        </>
                                      }
                                    >
                                      <Button
                                        icon="lock-check"
                                        busy={approveFinalizationMut.loading()}
                                        disabled={resolutionLoading()}
                                        onClick={() => void resolveFinalizationRequest(rec, "approve")}
                                      >
                                        {t().approveFinalize}
                                      </Button>
                                    </Show>
                                  </Show>
                                  <Show when={props.canWrite && mode() === "trash"}>
                                    <Button icon="arrow-back-up" busy={restoreMut.loading()} onClick={() => void handleRestore(rec)}>
                                      {t().restore}
                                    </Button>
                                  </Show>
                                  {/* the one filled deed: the state's next step; on the phone it stands at the foot */}
                                  <Show when={followUp(rec)}>
                                    {(next) => (
                                      <span class="gd-wide">
                                        <Button
                                          variant="primary"
                                          icon="check"
                                          busy={updating()}
                                          label={page().setState({ field: next().field.name, option: next().option.label })}
                                          onClick={() => void runFollowUp(rec)}
                                        >
                                          {next().option.label}
                                        </Button>
                                      </span>
                                    )}
                                  </Show>
                                  <Menu label={t().moreActions} items={menuEntries(rec)} />
                                </div>
                              </div>
                              <Show when={headFacts(rec).length > 0}>
                                <dl class="gd-facts" aria-label={page().facts}>
                                  <For each={headFacts(rec)}>
                                    {(fact) => (
                                      <div>
                                        <dt>{fact.label}</dt>
                                        <dd classList={{ "gd-tab": fact.field.type === "number" }}>
                                          {value(fact.glance, fact.field, true)}
                                          <Show when={fact.hint}>
                                            <span class="gd-hint">{fact.hint}</span>
                                          </Show>
                                        </dd>
                                      </div>
                                    )}
                                  </For>
                                </dl>
                              </Show>
                              {/* the one problem, in amber while it waits and red while it is wrong, with its way out */}
                              <Show when={problemOf()}>
                                {(each) => (
                                  <p class="gd-warn" data-tone={each().tone}>
                                    <Icon name={each().tone === "bad" ? "alert-circle" : "alert-triangle"} />
                                    <span>
                                      <b>{each().title}</b>
                                      <Show when={each().text}>{(text) => <> {text()}</>}</Show>
                                    </span>
                                    <Show when={each().action}>
                                      {(action) => (
                                        <span class="gd-wact">
                                          <Button
                                            icon={action().icon}
                                            busy={action().busy}
                                            disabled={action().disabled}
                                            onClick={() => action().onClick()}
                                          >
                                            {action().label}
                                          </Button>
                                        </span>
                                      )}
                                    </Show>
                                  </p>
                                )}
                              </Show>
                            </header>
                            <div class="gd-body">
                              {/* what it is: its details label left, its long texts, its rows with their sum, its links */}
                              <div class="gd-main">
                                <Show when={detailFacts(rec).length > 0}>
                                  <section class="gd-sec" aria-label={page().details}>
                                    <h2>{page().details}</h2>
                                    <dl class="gd-fl">
                                      <For each={detailFacts(rec)}>
                                        {(fact) => (
                                          <>
                                            <dt>{fact.label}</dt>
                                            <dd>{value(fact.glance, fact.field, false)}</dd>
                                          </>
                                        )}
                                      </For>
                                    </dl>
                                  </section>
                                </Show>
                                <For each={longFields(rec)}>
                                  {(field) => (
                                    <section class="gd-sec" aria-label={field.name}>
                                      <h2>{field.name}</h2>
                                      <Show
                                        when={field.type === "longtext" && typeof rec.data[field.id] === "string"}
                                        fallback={fullValue(field, rec)}
                                      >
                                        <div class="gd-prose">
                                          <Prose markdown={rec.data[field.id] as string} />
                                        </div>
                                      </Show>
                                    </section>
                                  )}
                                </For>
                                <For each={listFields()}>
                                  {(field) => {
                                    const list = () =>
                                      recordRows({ field, value: rec.data[field.id], now: now(), timeZone: timeZone(), locale: locale() });
                                    return (
                                      <section class="gd-sec" aria-label={field.name}>
                                        <h2>
                                          {field.name} <em>{list().rows.length}</em>
                                          <Show when={editable(rec)}>
                                            <span class="gd-hend">
                                              <Button icon="pencil" onClick={() => void handleEdit(rec)}>
                                                {page().addRow({ name: field.name })}
                                              </Button>
                                            </span>
                                          </Show>
                                        </h2>
                                        <Show when={list().rows.length > 0} fallback={<p class="gd-muted">{page().rows({ count: 0 })}</p>}>
                                          <table class="gd-tbl">
                                            <thead>
                                              <tr>
                                                <For each={list().columns}>
                                                  {(column) => (
                                                    <th scope="col" classList={{ "gd-num": column.numeric }}>
                                                      {column.name}
                                                    </th>
                                                  )}
                                                </For>
                                              </tr>
                                            </thead>
                                            <tbody>
                                              <For each={list().rows}>
                                                {(row) => (
                                                  <tr>
                                                    <For each={list().columns}>
                                                      {(column) => (
                                                        <td classList={{ "gd-num": column.numeric }}>
                                                          {list().text(column, row[column.id])}
                                                        </td>
                                                      )}
                                                    </For>
                                                  </tr>
                                                )}
                                              </For>
                                            </tbody>
                                          </table>
                                          <Show when={list().total}>
                                            {(total) => (
                                              <div class="gd-sum">
                                                <span>
                                                  {page().total} <b>{total()}</b>
                                                </span>
                                              </div>
                                            )}
                                          </Show>
                                        </Show>
                                      </section>
                                    );
                                  }}
                                </For>
                                <Show when={mode() === "live" && !props.detail()?.combinedOrigin && mayHaveLinks(rec)}>
                                  {/* k2b-ui gap: linked and referencing records as rows with load more come with v2 list
                                    virtualization (lane MW); the shared links section keeps its pages meanwhile. */}
                                  <div class="gd-sec gd-v1">
                                    <RecordLinks
                                      baseId={props.baseId}
                                      tableId={props.tableId}
                                      recordId={rec.id}
                                      outgoing={outgoingLinks(rec)}
                                      ready={props.detail()?.recordId === rec.id}
                                      initialPage={props.detail()?.referencedBy}
                                      revision={props.detail()}
                                    />
                                  </div>
                                </Show>
                                <Show when={props.detail()?.combinedOrigin}>
                                  {(origin) => (
                                    <section class="gd-sec" aria-label={t().combinedSource}>
                                      <h2>{t().combinedSource}</h2>
                                      <dl class="gd-fl">
                                        <dt>{t().publishedFromLabel}</dt>
                                        <dd>{`${origin().source.baseName} · ${origin().source.tableName}`}</dd>
                                        <Show when={origin().deletedAt}>
                                          {(at) => (
                                            <>
                                              <dt>{t().deleted}</dt>
                                              <dd>{formatDate(at())}</dd>
                                            </>
                                          )}
                                        </Show>
                                        <dt>{t().access}</dt>
                                        <dd>{t().readonlyPublication}</dd>
                                      </dl>
                                    </section>
                                  )}
                                </Show>
                              </div>
                              {/* who and what happened: the history with its note field, then the attachments */}
                              <aside class="gd-side" aria-label={page().history}>
                                <section class="gd-sec" aria-label={page().history}>
                                  <h2>
                                    {page().history}
                                    <Show when={history.items().length > TIMELINE_FOLD}>
                                      <button type="button" class="gd-lnk" onClick={() => history.setAll(!history.all())}>
                                        {history.all() ? page().showFewer : page().showAll({ count: history.items().length })}
                                      </button>
                                    </Show>
                                  </h2>
                                  <Show when={history.permissions().canWrite}>
                                    <form
                                      class="gd-compose"
                                      onSubmit={(event) => {
                                        event.preventDefault();
                                        void history.send();
                                      }}
                                    >
                                      <Input
                                        label={page().noteField}
                                        placeholder={page().noteField}
                                        value={history.draft()}
                                        onInput={history.setDraft}
                                        disabled={history.sending()}
                                        maxLength={10_000}
                                        ref={(element) => {
                                          noteInput = element;
                                        }}
                                        end={
                                          <Button
                                            variant="ghost"
                                            type="submit"
                                            icon="send"
                                            label={page().sendNote}
                                            busy={history.sending()}
                                            disabled={!history.draft().trim()}
                                          />
                                        }
                                      />
                                    </form>
                                  </Show>
                                  <Switch>
                                    <Match when={history.state() === "loading"}>
                                      <Loading
                                        rows={Math.min(TIMELINE_FOLD, Math.max(1, (props.detail()?.auditEntries ?? []).length))}
                                        lines={2}
                                      />
                                    </Match>
                                    <Match when={history.state() === "failed"}>
                                      <Failed text={page().notesFailed} onRetry={() => void history.load()} />
                                    </Match>
                                    <Match when={history.state() === "ready"}>
                                      <ol class="gd-tl">
                                        <For each={history.shown()}>
                                          {(item) => (
                                            <li class="gd-tli">
                                              <Switch>
                                                <Match when={item.kind === "note" ? item.note : undefined}>
                                                  {(note) => (
                                                    <>
                                                      <Avatar
                                                        name={note().authorDisplayName || page().someone}
                                                        image={avatarImage(note().authorUserId, note().authorAvatarHash)}
                                                        decorative
                                                      />
                                                      <div class="gd-tlb">
                                                        <p>
                                                          <b>{note().authorDisplayName || page().someone}</b> {page().wroteNote}
                                                        </p>
                                                        {/* a note reads as Markdown on the entry's text edge, on its yellow */}
                                                        <div class="gd-note">
                                                          <Prose compact markdown={note().body ?? ""} />
                                                        </div>
                                                        <small>{history.when(note().createdAt)}</small>
                                                      </div>
                                                      <Show when={history.canManage(note())}>
                                                        <span class="gd-tlm">
                                                          <Menu label={page().noteActions} items={history.noteMenu(note())} />
                                                        </span>
                                                      </Show>
                                                    </>
                                                  )}
                                                </Match>
                                                <Match when={item.kind === "history" ? item : undefined}>
                                                  {(entry) => {
                                                    const person = () =>
                                                      entry().entry.userDisplayName ??
                                                      (entry().entry.userId === null ? page().system : page().someone);
                                                    return (
                                                      <>
                                                        <Show
                                                          when={entry().entry.userId !== null}
                                                          fallback={
                                                            <span class="gd-sys" aria-hidden="true">
                                                              <Icon name="route" />
                                                            </span>
                                                          }
                                                        >
                                                          <Avatar
                                                            name={person()}
                                                            image={avatarImage(entry().entry.userId, entry().entry.userAvatarHash)}
                                                            decorative
                                                          />
                                                        </Show>
                                                        <div class="gd-tlb">
                                                          <p>
                                                            <b>{person()}</b>
                                                            {history.sentence(entry())}
                                                          </p>
                                                          <small>{history.when(entry().at)}</small>
                                                        </div>
                                                      </>
                                                    );
                                                  }}
                                                </Match>
                                              </Switch>
                                            </li>
                                          )}
                                        </For>
                                      </ol>
                                    </Match>
                                  </Switch>
                                </section>
                                <Show when={fileFields().length > 0 || props.documentTemplates.length > 0}>
                                  {/* k2b-ui gap: attachments as Tiles media with upload by dropping (lane DP/Y2); the files keep
                                    their previews and every deed in their own drawing meanwhile, on the column's text edge. */}
                                  <section class="gd-sec gd-v1" aria-label={page().attachments}>
                                    <h2>
                                      {page().attachments}
                                      <Show when={attachmentCount() > 0}>
                                        <em>{attachmentCount()}</em>
                                      </Show>
                                    </h2>
                                    <For each={fileFields()}>
                                      {(field) => (
                                        <RecordFileField
                                          tableId={props.tableId}
                                          recordId={rec.id}
                                          field={field}
                                          canWrite={props.canWrite && mode() === "live" && !rec.finalizedAt}
                                          initialFiles={props.detail()?.filesByField[field.id] ?? []}
                                          onChanged={refreshAfterFinalizationMutation}
                                        />
                                      )}
                                    </For>
                                    {documents.documents}
                                  </section>
                                </Show>
                              </aside>
                            </div>
                          </div>
                          {/* the phone: the note and the next step at the foot, in thumb reach */}
                          <Show when={canNote() || followUp(rec)}>
                            <div class="gd-pfoot">
                              <Show when={canNote()}>
                                <span class="gd-pnote">
                                  <Button icon="note" onClick={writeNote}>
                                    {page().note}
                                  </Button>
                                </span>
                              </Show>
                              <Show when={followUp(rec)}>
                                {(next) => (
                                  <span class="gd-pnext">
                                    <Button
                                      variant="primary"
                                      icon="check"
                                      busy={updating()}
                                      label={page().setState({ field: next().field.name, option: next().option.label })}
                                      onClick={() => void runFollowUp(rec)}
                                    >
                                      {next().option.label}
                                    </Button>
                                  </span>
                                )}
                              </Show>
                            </div>
                          </Show>
                        </>
                      );
                    })()}
                  </div>
                </Canvas>
                {history.editDialog}
                <Dialog
                  title={page().technical}
                  open={technicalOpen()}
                  onOpenChange={setTechnicalOpen}
                  foot={<Button onClick={() => setTechnicalOpen(false)}>{page().close}</Button>}
                >
                  <Facts
                    items={[
                      { label: t().table, value: props.tableName },
                      { label: t().recordId, value: rec.id, mono: true, copy: rec.id },
                      { label: t().versionSection, value: String(rec.version) },
                      { label: t().created, value: formatDate(rec.createdAt) },
                      { label: t().updated, value: formatDate(rec.updatedAt) },
                    ]}
                  />
                  {/* k2b-ui gap: versions, the full history with its changes and access (people with avatars) wait for
                      Digest with people and Avatar.Stack (lane DP); their shared sections stay meanwhile. */}
                  <Canvas label={t().historySection}>
                    <Show when={mode() === "live" && !props.detail()?.combinedOrigin}>
                      <RecordVersions tableId={props.tableId} recordId={rec.id} />
                    </Show>
                    <RecordHistorySection
                      entries={props.detail()?.auditEntries ?? []}
                      fields={props.fields}
                      dateConfig={props.dateConfig}
                      now={props.now}
                    />
                    {documents.snapshots}
                  </Canvas>
                  <Show when={props.access}>
                    {(access) => (
                      <Canvas label={t().access}>
                        <DetailAccess
                          entries={accessMemberEntries(access().members, { currentUserId: props.currentUserId, locale: locale() })}
                          state={access().state}
                          onRetry={access().retry}
                          note={t().accessWholeBase}
                        />
                      </Canvas>
                    )}
                  </Show>
                </Dialog>
              </Pane>
            )}
          </RecordDocumentsSection>
        );
      }}
    </Show>
  );
}
