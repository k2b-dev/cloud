import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { type DateContext, err, fail, isServiceError, ok, type Result } from "@k2b/stdlib";
import { getRecordWritableFieldType } from "../field-types";
import { evaluateFormValidations, formValidationFieldsCompatible } from "../form-validations";
import { lockDurableHistoryMutationBoundary } from "./durable-history";
import { listByTable as listFields, materializeFieldDefault } from "./fields";
import { compileFilter, renderClause } from "./filter-compiler";
import { formMessagesFor } from "./form-messages";
import type { Form } from "./forms";
import { storedLocalCalculationSqlMap } from "./local-calculation-storage";
import { liveRecordParentJoinSql } from "./parent-checks";
import { notifyRecordEventOutbox } from "./record-event-outbox";
import { createInTransaction, updateInTransaction } from "./record-write";
import type { ExpansionViewer } from "./relation-access";
import { get as getTable } from "./tables";

type InlineCreateDraft = {
  tempId: string;
  data: Record<string, unknown>;
};
type InlineUpdateDraft = { recordId: string; version: number; data: Record<string, unknown> };

export type FormSubmission = {
  data: Record<string, unknown>;
  inlineCreates: Record<string, InlineCreateDraft[]>;
  inlineUpdates?: Record<string, InlineUpdateDraft[]>;
  idempotencyKey?: string;
};

/** Call only after resolving the authorized Form scope; writes recheck under row locks. */
export const isExclusiveFormChild = async (
  params: { parentId: string; parentTableId: string; relationFieldId: string; childId: string; childTableId: string },
  client: typeof sql = sql,
): Promise<boolean> => {
  const [linked] = await client<{ exclusive: boolean }[]>`
    SELECT NOT EXISTS (SELECT 1 FROM grids.record_links other WHERE other.to_record_id = ${params.childId}::uuid
      AND other.from_record_id <> ${params.parentId}::uuid) AS exclusive
    FROM grids.record_links link WHERE link.from_record_id = ${params.parentId}::uuid
      AND link.from_field_id = ${params.relationFieldId}::uuid AND link.to_record_id = ${params.childId}::uuid
      AND EXISTS (SELECT 1 FROM grids.tables source JOIN grids.tables target ON target.base_id = source.base_id
        WHERE source.id = ${params.parentTableId}::uuid AND target.id = ${params.childTableId}::uuid)
  `;
  return linked?.exclusive === true;
};

const hash = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_key: string, item: unknown) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : item,
      ),
    )
    .digest("hex");

export const MAX_INLINE_CREATES_PER_FIELD = 20;
export const MAX_INLINE_CREATES_PER_SUBMISSION = 50;

const validateInlineCreateBounds = (inlineCreates: FormSubmission["inlineCreates"], locale?: string): Result<void> => {
  const t = formMessagesFor(locale);
  let total = 0;
  for (const drafts of Object.values(inlineCreates)) {
    if (drafts.length > MAX_INLINE_CREATES_PER_FIELD) {
      return fail(err.badInput(t.inlineFieldLimit({ count: MAX_INLINE_CREATES_PER_FIELD })));
    }
    total += drafts.length;
    if (total > MAX_INLINE_CREATES_PER_SUBMISSION) {
      return fail(err.badInput(t.inlineSubmissionLimit({ count: MAX_INLINE_CREATES_PER_SUBMISSION })));
    }
  }
  return ok(undefined);
};

/** Whether an answer ticks a checkbox, in every encoding the boolean type takes from API and CLI clients. */
const ticks = (value: unknown): boolean => {
  const answer = getRecordWritableFieldType("boolean")?.validate(value, {}, true);
  return answer?.ok === true && answer.value === true;
};

export const submitForm = async (params: {
  form: Form;
  submission: FormSubmission;
  actorId: string | null;
  dateConfig: DateContext;
  /** Request-scoped values resolved by a trusted server surface. */
  fixedValues?: Record<string, unknown>;
  viewer?: ExpansionViewer;
  /** Trusted update target; public create-only routes must never populate it. */
  record?: { id: string; version: number };
}): Promise<Result<{ recordId: string }>> => {
  const t = formMessagesFor(params.dateConfig.locale);
  const key = params.submission.idempotencyKey;
  if (params.record && (!key || !Number.isSafeInteger(params.record.version) || params.record.version < 1)) {
    return fail(err.badInput(t.updateNeedsVersionAndKey));
  }
  if (!params.record && Object.values(params.submission.inlineUpdates ?? {}).some((items) => items.length)) {
    return fail(err.badInput(t.inlineUpdateNeedsRecord));
  }
  if (key !== undefined && (!key.trim() || key.length > 200 || key.includes("\0"))) return fail(err.badInput(t.invalidSubmissionKey));
  const receipt =
    key === undefined
      ? null
      : {
          scope: hash([params.form.tableId, params.form.id, params.actorId, params.viewer?.serviceAccountId ?? null]),
          key: hash(key),
          request: hash({
            data: params.submission.data,
            inlineCreates: params.submission.inlineCreates,
            inlineUpdates: params.submission.inlineUpdates ?? {},
            record: params.record ?? null,
            fixedValues: params.fixedValues ?? {},
          }),
        };
  const groups = Object.fromEntries(
    [...new Set([...Object.keys(params.submission.inlineCreates), ...Object.keys(params.submission.inlineUpdates ?? {})])].map(
      (fieldId) => [fieldId, [...(params.submission.inlineCreates[fieldId] ?? []), ...(params.submission.inlineUpdates?.[fieldId] ?? [])]],
    ),
  );
  const inlineCreateBounds = validateInlineCreateBounds(params.submission.inlineCreates, params.dateConfig.locale);
  if (!inlineCreateBounds.ok) return inlineCreateBounds;
  if (
    Object.values(groups).some((items) => items.length > MAX_INLINE_CREATES_PER_FIELD) ||
    Object.values(groups).reduce((sum, items) => sum + items.length, 0) > MAX_INLINE_CREATES_PER_SUBMISSION
  ) {
    return fail(err.badInput(t.inlineSubmissionLimit({ count: MAX_INLINE_CREATES_PER_SUBMISSION })));
  }
  const formFields = params.form.config.fields ?? [];
  const fields = await listFields(params.form.tableId);
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const entriesById = new Map(formFields.map((entry) => [entry.fieldId, entry]));
  const fieldName = (fieldId: string) => {
    const entry = entriesById.get(fieldId);
    if (entry?.kind === "user_input" && entry.label?.trim()) return entry.label.trim();
    return fieldsById.get(fieldId)?.name ?? t.unknownField;
  };

  const userInputIds = new Set<string>();
  const formValueIds = new Set<string>();
  for (const entry of formFields) {
    if (entry.kind === "user_input") userInputIds.add(entry.fieldId);
    else formValueIds.add(entry.fieldId);
  }
  for (const key of Object.keys(params.submission.data)) {
    if (Object.prototype.hasOwnProperty.call(params.fixedValues ?? {}, key)) {
      return fail(err.badInput(t.fieldFixed({ field: fieldName(key) })));
    }
    if (formValueIds.has(key)) return fail(err.badInput(t.fieldServerManaged({ field: fieldName(key) })));
    if (!userInputIds.has(key)) return fail(err.badInput(t.fieldNotInForm({ field: fieldName(key) })));
  }

  for (const key of Object.keys(groups)) {
    if (Object.prototype.hasOwnProperty.call(params.fixedValues ?? {}, key)) {
      return fail(err.badInput(t.fixedFieldCannotCreate({ field: fieldName(key) })));
    }
  }

  for (const key of Object.keys(params.fixedValues ?? {})) {
    if (!userInputIds.has(key)) return fail(err.badInput(t.fieldCannotBeFixed({ field: fieldName(key) })));
  }

  const payload: Record<string, unknown> = { ...params.submission.data, ...params.fixedValues };
  for (const entry of formFields) {
    if (entry.kind !== "user_input") continue;
    const field = fieldsById.get(entry.fieldId);
    if (payload[entry.fieldId] === undefined && entry.defaultValue !== undefined && entry.defaultValue !== null) {
      payload[entry.fieldId] = field
        ? materializeFieldDefault({ ...field, defaultValue: entry.defaultValue }, { dateConfig: params.dateConfig })
        : entry.defaultValue;
    }
    // A person's required checkbox answer must be true. Trusted bindings are
    // server-applied values and retain ordinary boolean storage validation.
    const requiresTick =
      field?.type === "boolean" &&
      (entry.required || field.required) &&
      !Object.prototype.hasOwnProperty.call(params.fixedValues ?? {}, entry.fieldId);
    const value = payload[entry.fieldId];
    if ((requiresTick && !ticks(value)) || (entry.required && (value === undefined || value === null || value === ""))) {
      return fail(err.badInput(t.fieldRequired({ field: fieldName(entry.fieldId) })));
    }
  }
  for (const entry of formFields) {
    if (entry.kind !== "form_value") continue;
    const field = fieldsById.get(entry.fieldId);
    payload[entry.fieldId] = field
      ? materializeFieldDefault({ ...field, defaultValue: entry.value }, { dateConfig: params.dateConfig })
      : entry.value;
  }

  for (const rule of params.form.config.validations ?? []) {
    const left = fieldsById.get(rule.leftFieldId);
    const right = fieldsById.get(rule.rightFieldId);
    if (
      !left ||
      !right ||
      !userInputIds.has(left.id) ||
      !userInputIds.has(right.id) ||
      !formValidationFieldsCompatible(left, right, rule.operator)
    ) {
      return fail(err.conflict(t.validationChanged));
    }
  }

  const validationFailure = evaluateFormValidations(params.form.config.validations, payload, fieldsById)[0];
  if (validationFailure) return fail(err.badInput(validationFailure.message));

  for (const [relationFieldId, drafts] of Object.entries(params.submission.inlineCreates)) {
    const tempIds = new Set<string>();
    for (const draft of drafts) {
      if (tempIds.has(draft.tempId)) {
        return fail(err.badInput(t.duplicateInlineDraft({ field: fieldName(relationFieldId) })));
      }
      tempIds.add(draft.tempId);
    }
  }

  const outboxIds: string[] = [];
  try {
    const recordId = await sql.begin(async (tx) => {
      if (receipt) {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`grids:form:${receipt.scope}:${receipt.key}`}, 0))`;
        const [stored] = await tx<{ request_hash: string; record_id: string; available: boolean }[]>`
          SELECT submission.request_hash, submission.record_id,
            EXISTS (SELECT 1 FROM grids.records record WHERE record.id = submission.record_id AND record.deleted_at IS NULL) AS available
          FROM grids.form_submissions submission WHERE scope_hash = ${receipt.scope} AND key_hash = ${receipt.key}
        `;
        if (stored) {
          if (stored.request_hash !== receipt.request) throw err.conflict(t.submissionChanged);
          if (!stored.available) throw err.conflict(t.submissionRemoved);
          return stored.record_id;
        }
      }
      if (params.record) {
        const tableIds = new Set([params.form.tableId]);
        for (const fieldId of Object.keys(groups)) {
          const field = fieldsById.get(fieldId);
          if (field?.type === "relation" && typeof field.config.targetTableId === "string") tableIds.add(field.config.targetTableId);
        }
        for (const tableId of [...tableIds].sort()) await lockDurableHistoryMutationBoundary(tx, tableId);
        const ids = [
          ...new Set([
            params.record.id,
            ...Object.values(params.submission.inlineUpdates ?? {}).flatMap((items) => items.map((item) => item.recordId)),
          ]),
        ];
        // A target-row lock also serializes incoming links through their FK. Check
        // membership only after acquiring it, so sharing cannot race the edit.
        const locked = await tx<{ id: string; table_id: string; version: number }[]>`
          SELECT id, table_id, version FROM grids.records WHERE id = ANY(${tx.array(ids, "UUID")}::uuid[])
            AND deleted_at IS NULL ORDER BY id FOR UPDATE
        `;
        const current = locked.find((row) => row.id === params.record!.id && row.table_id === params.form.tableId);
        if (!current || current.version !== params.record.version) throw err.conflict(t.recordChanged);
      }
      const selections = [];
      for (const entry of formFields) {
        if (entry.kind !== "user_input" || !entry.relationFilter) continue;
        const field = fieldsById.get(entry.fieldId);
        const targetId = field?.type === "relation" ? field.config.targetTableId : null;
        const source = await getTable(params.form.tableId, { client: tx });
        const target = typeof targetId === "string" ? await getTable(targetId, { client: tx }) : null;
        if (!field || !target || target.kind !== "stored" || target.baseId !== source?.baseId || entry.inlineCreate?.enabled) {
          throw err.badInput(t.relationFilterTarget);
        }
        const normalized = getRecordWritableFieldType("relation")!.validate(payload[field.id], field.config, false);
        if (!normalized.ok) throw err.badInput(t.relationSelectionUnavailable({ field: fieldName(field.id) }));
        const ids = Array.isArray(normalized.value) ? normalized.value.filter((id): id is string => typeof id === "string") : [];
        const targetFields = await listFields(target.id, false, tx);
        const filter = compileFilter(entry.relationFilter, targetFields, { timeZone: params.dateConfig.timeZone });
        if (!filter.ok) throw err.badInput(t.relationFilterInvalid({ field: fieldName(field.id) }));
        selections.push({ fieldId: field.id, tableId: target.id, ids: [...new Set(ids)], filter: filter.clause, fields: targetFields });
      }
      const selectedIds = [...new Set(selections.flatMap((selection) => selection.ids))].sort();
      if (selectedIds.length) {
        // Serialize eligibility checks with target changes; an old picker result is never authorization.
        const selectedTables = [...new Set(selections.map((selection) => selection.tableId))];
        await tx`SELECT id FROM grids.records WHERE id = ANY(${tx.array(selectedIds, "UUID")}::uuid[])
          AND table_id = ANY(${tx.array(selectedTables, "UUID")}::uuid[]) ORDER BY id FOR UPDATE`;
      }
      for (const selection of selections) {
        if (!selection.ids.length) continue;
        const predicate = renderClause(selection.filter, { computedFieldSql: storedLocalCalculationSqlMap(selection.fields) });
        const available = await tx<{ id: string }[]>`
          SELECT r.id FROM grids.records r ${liveRecordParentJoinSql("r", "rt", "rb")}
          WHERE r.table_id = ${selection.tableId}::uuid AND r.id = ANY(${tx.array(selection.ids, "UUID")}::uuid[])
            AND r.deleted_at IS NULL AND (${predicate})
        `;
        if (available.length !== selection.ids.length) {
          throw err.badInput(t.relationSelectionUnavailable({ field: fieldName(selection.fieldId) }));
        }
      }
      const updatedIds = new Set<string>();
      for (const [relationFieldId, drafts] of Object.entries(groups)) {
        if (drafts.length === 0) continue;
        const entry = entriesById.get(relationFieldId);
        const relationField = fieldsById.get(relationFieldId);
        if (entry?.kind !== "user_input" || !entry.inlineCreate?.enabled || !relationField || relationField.type !== "relation") {
          throw err.badInput(t.inlineCreateNotAllowed({ field: fieldName(relationFieldId) }));
        }
        const targetTableId = (relationField.config as { targetTableId?: unknown }).targetTableId;
        if (typeof targetTableId !== "string") throw err.badInput(t.relationTargetMissing({ field: fieldName(relationFieldId) }));
        const cardinality = (relationField.config as { cardinality?: "single" | "multiple" }).cardinality ?? "multiple";
        const inlineEntries = entry.inlineCreate.fields ?? [];
        const allowedFieldIds = new Set(inlineEntries.map((inlineEntry) => inlineEntry.fieldId));
        const targetFields = await listFields(targetTableId, false, tx);
        const targetFieldsById = new Map(targetFields.map((field) => [field.id, field]));

        for (const draft of drafts) {
          if ("tempId" in draft && !draft.tempId.startsWith("tmp_"))
            throw err.badInput(t.invalidInlineDraftId({ field: fieldName(relationFieldId) }));
          if ("recordId" in draft) {
            if (!Number.isSafeInteger(draft.version) || draft.version < 1 || updatedIds.has(draft.recordId))
              throw err.badInput(t.inlineUpdateInvalid);
            updatedIds.add(draft.recordId);
            if (
              !(await isExclusiveFormChild(
                {
                  parentId: params.record!.id,
                  parentTableId: params.form.tableId,
                  relationFieldId,
                  childId: draft.recordId,
                  childTableId: targetTableId,
                },
                tx,
              ))
            )
              throw err.badInput(t.inlineUpdateNotOwned);
          }
          for (const key of Object.keys(draft.data)) {
            if (!allowedFieldIds.has(key)) {
              throw err.badInput(t.inlineFieldNotAllowed({ field: fieldName(relationFieldId) }));
            }
          }
        }

        const currentIds = Array.isArray(payload[relationFieldId])
          ? (payload[relationFieldId] as unknown[]).filter((id): id is string => typeof id === "string")
          : typeof payload[relationFieldId] === "string"
            ? [payload[relationFieldId]]
            : [];
        const draftIds = drafts.flatMap((draft) => ("tempId" in draft ? [draft.tempId] : []));
        const existingIds = currentIds.filter((id) => !draftIds.includes(id));
        if (cardinality === "single" && (draftIds.length > 1 || (draftIds.length > 0 && existingIds.length > 0))) {
          throw err.badInput(t.singleRelationConflict({ field: fieldName(relationFieldId) }));
        }

        const replacements = new Map<string, string>();
        const rowIds = [...currentIds, ...draftIds.filter((id) => !currentIds.includes(id))];
        for (const draft of drafts) {
          if ("recordId" in draft && !existingIds.includes(draft.recordId)) throw err.badInput(t.inlineUpdateNotOwned);
          const row = rowIds.indexOf("recordId" in draft ? draft.recordId : draft.tempId) + 1;
          const rowMessage = (detail: string) => t.inlineRowFailed({ field: fieldName(relationFieldId), row, detail });
          const draftPayload: Record<string, unknown> = { ...draft.data };
          for (const inlineEntry of inlineEntries) {
            const targetField = targetFieldsById.get(inlineEntry.fieldId);
            if (!targetField) throw err.badInput(t.inlineConfigChanged({ field: fieldName(relationFieldId) }));
            if (
              draftPayload[inlineEntry.fieldId] === undefined &&
              inlineEntry.defaultValue !== undefined &&
              inlineEntry.defaultValue !== null
            ) {
              draftPayload[inlineEntry.fieldId] = materializeFieldDefault(
                { ...targetField, defaultValue: inlineEntry.defaultValue },
                { dateConfig: params.dateConfig },
              );
            }
            if (
              (inlineEntry.required || targetField.required) &&
              (targetField.type === "boolean"
                ? !ticks(draftPayload[inlineEntry.fieldId])
                : draftPayload[inlineEntry.fieldId] === undefined ||
                  draftPayload[inlineEntry.fieldId] === null ||
                  draftPayload[inlineEntry.fieldId] === "")
            ) {
              throw err.badInput(rowMessage(t.fieldRequired({ field: inlineEntry.label?.trim() || targetField.name })));
            }
          }
          if ("recordId" in draft) {
            const updated = await updateInTransaction(
              tx,
              targetTableId,
              draft.recordId,
              draftPayload,
              params.actorId,
              "form",
              draft.version,
              {
                dateConfig: params.dateConfig,
                locale: params.dateConfig.locale,
                viewer: params.viewer,
              },
            );
            if (!updated.ok) throw { ...updated.error, message: rowMessage(updated.error.message) };
            if (updated.data.outboxId) outboxIds.push(updated.data.outboxId);
            continue;
          }
          const created = await createInTransaction(tx, targetTableId, draftPayload, params.actorId, "form", {
            dateConfig: params.dateConfig,
            locale: params.dateConfig.locale,
            viewer: params.viewer,
          });
          if (!created.ok) throw { ...created.error, message: rowMessage(created.error.message) };
          replacements.set(draft.tempId, created.data.record.id);
          outboxIds.push(created.data.outboxId);
        }

        const sourceIds = currentIds.length > 0 ? [...currentIds] : [...draftIds];
        if (cardinality !== "single") {
          for (const draftId of draftIds) {
            if (!sourceIds.includes(draftId)) sourceIds.push(draftId);
          }
        }
        payload[relationFieldId] = sourceIds.map((id) => replacements.get(id) ?? id);
      }

      const writeOptions = { dateConfig: params.dateConfig, locale: params.dateConfig.locale, viewer: params.viewer };
      const created = params.record
        ? await updateInTransaction(
            tx,
            params.form.tableId,
            params.record.id,
            payload,
            params.actorId,
            "form",
            params.record.version,
            writeOptions,
          )
        : await createInTransaction(tx, params.form.tableId, payload, params.actorId, "form", {
            dateConfig: params.dateConfig,
            locale: params.dateConfig.locale,
            viewer: params.viewer,
          });
      if (!created.ok) throw created.error;
      if (created.data.outboxId) outboxIds.push(created.data.outboxId);
      if (receipt)
        await tx`
        INSERT INTO grids.form_submissions (scope_hash, key_hash, request_hash, table_id, record_id)
        VALUES (${receipt.scope}, ${receipt.key}, ${receipt.request}, ${params.form.tableId}::uuid, ${created.data.record.id}::uuid)
      `;
      return created.data.record.id;
    });

    for (const outboxId of outboxIds) notifyRecordEventOutbox(outboxId);
    return { ok: true, data: { recordId } };
  } catch (error) {
    if (isServiceError(error)) return fail(error);
    throw error;
  }
};
