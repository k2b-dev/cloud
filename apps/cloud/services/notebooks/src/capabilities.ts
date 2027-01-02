import { sql } from "@k2b/cloud";
import {
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  type CloudResourceView,
  capabilityPage,
  DiscussionContainersDataSchema,
  DiscussionContainersInputSchema,
  defineCapabilities,
  type MutationResult,
  type ResourceReadableInput,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { hasPermission, type PermissionLevel } from "@k2b/cloud/server";
import { type AuditActor, audit, coreSettings, serviceAccountUsesOwnGrants } from "@k2b/cloud/services";
import { noteBody } from "@k2b/editor/markdown/lib/property-block";
import { dates, err, fail, ok, type Result } from "@k2b/stdlib";
import type { z } from "zod";
import { annotationActions, annotationQueries } from "./annotation-capabilities";
import { notebooksEvents } from "./app-events";
import { notebookAutomationReview } from "./capability-action-reviews";
import {
  ActivityDataSchema,
  ActivityInputSchema,
  CommentBrowseDataSchema,
  CommentCreateInputSchema,
  CommentDataSchema,
  CommentDeleteDataSchema,
  CommentDeleteInputSchema,
  CommentListDataSchema,
  CommentListInputSchema,
  CommentReadInputSchema,
  CommentUpdateInputSchema,
  NotebookBrowseDataSchema,
  NotebookDataSchema,
  NotebookListDataSchema,
  NotebookListInputSchema,
  NotebookReadInputSchema,
  NoteChildrenInputSchema,
  NoteCreateInputSchema,
  NoteDetailDataSchema,
  NoteEditDataSchema,
  NoteEditInputSchema,
  NoteLinksDataSchema,
  NoteLinksInputSchema,
  NoteMoveInputSchema,
  NotePreviewDataSchema,
  NotePreviewInputSchema,
  NoteReadInputSchema,
  NoteRowsDataSchema,
  NoteRowsInputSchema,
  NoteSummaryDataSchema,
  NoteTreeDataSchema,
  NoteTreeInputSchema,
  PageTemplateListDataSchema,
  PageTemplateListInputSchema,
  RecentNotesDataSchema,
  RecentNotesInputSchema,
  TagListDataSchema,
  TagListInputSchema,
  TagNotesDataSchema,
  TagNotesInputSchema,
} from "./capability-contracts";
import { notebookCapabilityMessages } from "./capability-messages";
import { notebooksCapabilityPresentation } from "./capability-presentation";
import { NoteComposeInputSchema } from "./commands";
import { noteSignClass } from "./lib/note-appearance";
import { noteContentHash, summarizeNoteEditBlocks } from "./lib/note-edit";
import { noteProperties } from "./lib/note-properties";
import { noteReaderView } from "./note-reader-view";
import { capabilityPermissions, type NotebookMinimum, type NotebookPermissions } from "./permissions";
import { RECENT_NOTES_LIMIT, recentNotesView } from "./recent-notes-view";
import { NOTEBOOK_RESOURCE_TYPE, NOTEBOOKS_APP_ID, readableNotebookPrincipals } from "./service/access";
import * as activity from "./service/activity";
import { notebookActivityRow } from "./service/activity-timeline";
import { resolveNotebookApiKeyPermission } from "./service/api-key-permissions";
import { loadBookBlockPreview } from "./service/book";
import * as commentStore from "./service/comments";
import * as noteLinks from "./service/links";
import { readUnchecked as readDatabase } from "./service/note-database";
import * as notePropertyDefinitions from "./service/note-property-definitions";
import type { Notebook, NotebookWithPermission } from "./service/notebooks";
import * as notebookStore from "./service/notebooks";
import type { Note, NotePlacement } from "./service/notes";
import * as noteStore from "./service/notes";
import * as pageTemplateStore from "./service/page-templates";
import * as noteSearch from "./service/search";
import * as noteTags from "./service/tags";

const encodePageCursor = (page: number): string => Buffer.from(JSON.stringify({ v: 1, page }), "utf8").toString("base64url");

const encodeOffsetCursor = (offset: number): string => Buffer.from(JSON.stringify({ v: 2, offset }), "utf8").toString("base64url");
const decodeNotebookOffset = (cursor: string | undefined, limit: number, locale?: string): Result<number> => {
  if (cursor) {
    try {
      const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (
        typeof value === "object" &&
        value !== null &&
        "v" in value &&
        value.v === 2 &&
        "offset" in value &&
        typeof value.offset === "number" &&
        Number.isSafeInteger(value.offset) &&
        value.offset >= 0
      )
        return ok(value.offset);
    } catch {
      /* The legacy decoder returns the localized validation error. */
    }
  }
  const page = decodeNotebookCapabilityCursor(cursor, locale);
  return page.ok ? ok((page.data - 1) * limit) : page;
};

// Reserve 1 KiB for the outer invocation envelope and transport bookkeeping.
const ENVELOPE_DATA_BUDGET = 256 * 1024 - 1024;
export const notebookEnvelopeBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

export const decodeNotebookCapabilityCursor = (cursor: string | undefined, locale?: string): Result<number> => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  if (!cursor) return ok(1);
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { v?: unknown; page?: unknown };
    return value.v === 1 && Number.isSafeInteger(value.page) && Number(value.page) >= 1
      ? ok(Number(value.page))
      : fail(err.badInput(t.invalidCursor));
  } catch {
    return fail(err.badInput(t.invalidCursor));
  }
};

const encodeTreeCursor = (afterId: string): string => Buffer.from(JSON.stringify({ v: 1, afterId }), "utf8").toString("base64url");

export const decodeNotebookTreeCursor = (cursor: string | undefined, locale?: string): Result<string | undefined> => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  if (!cursor) return ok(undefined);
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { v?: unknown; afterId?: unknown };
    return value.v === 1 && typeof value.afterId === "string" && zUuid(value.afterId)
      ? ok(value.afterId)
      : fail(err.badInput(t.invalidTreeCursor));
  } catch {
    return fail(err.badInput(t.invalidTreeCursor));
  }
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const zUuid = (value: string | null | undefined): value is string => Boolean(value && UUID_PATTERN.test(value));

const permissionFromScopes = (scopes: string[]): PermissionLevel => resolveNotebookApiKeyPermission("admin", scopes);
const capabilityNotFound = (message: string): Result<never> => fail({ code: "NOT_FOUND", message, status: 404 });
const capabilityMessages = (context: CapabilityExecutionContext) =>
  notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []).t;

// Only a user-delegated credential acts as its user; every other service account is capped by its scopes.
const effectivePermission = (permission: Exclude<PermissionLevel, "none">, context: CapabilityExecutionContext) =>
  context.actor.kind === "service_account" && context.actor.serviceAccount.kind !== "user_delegated"
    ? resolveNotebookApiKeyPermission(permission, context.actor.scopes)
    : permission;

const scopedNotebookId = (context: CapabilityExecutionContext, required: PermissionLevel): Result<string | null> => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  if (context.actor.kind === "user") {
    return context.accessSubject.type === "user" ? ok(null) : fail(err.forbidden(t.accessDenied));
  }
  const account = context.actor.serviceAccount;
  if (account.kind === "user_delegated") {
    return context.accessSubject.type === "user" && context.user ? ok(null) : fail(err.forbidden(t.accessDenied));
  }
  // A standalone or agent account acts under its own grants, capped by its credential scopes.
  if (serviceAccountUsesOwnGrants(account.kind)) {
    return context.accessSubject.type === "service_account" &&
      context.accessSubject.serviceAccountId === account.id &&
      hasPermission(permissionFromScopes(context.actor.scopes), required)
      ? ok(null)
      : fail(err.forbidden(t.accessDenied));
  }
  if (
    account.appId !== NOTEBOOKS_APP_ID ||
    account.resourceType !== NOTEBOOK_RESOURCE_TYPE ||
    !zUuid(account.resourceId) ||
    context.accessSubject.type !== "service_account" ||
    !hasPermission(permissionFromScopes(context.actor.scopes), required)
  ) {
    return fail(err.forbidden(t.accessDenied));
  }
  return ok(account.resourceId);
};

const principalIds = (context: CapabilityExecutionContext) => ({
  userId: context.accessSubject.type === "user" ? context.accessSubject.userId : null,
  serviceAccountId: context.accessSubject.type === "service_account" ? context.accessSubject.serviceAccountId : null,
});

const activityActor = (context: CapabilityExecutionContext) =>
  context.actor.kind === "user"
    ? ({ kind: "user", id: context.actor.user.id } as const)
    : ({ kind: "service_account", id: context.actor.serviceAccount.id } as const);

const authorizeNotebook = async (
  notebook: Notebook,
  context: CapabilityExecutionContext,
  required: NotebookMinimum = "read",
  permissions: NotebookPermissions = capabilityPermissions(context),
) => {
  const t = capabilityMessages(context);
  if (context.target && (context.target.type !== "notebooks.notebook" || context.target.id !== notebook.shortId))
    return capabilityNotFound(t.notebookNotFound);
  const scope = scopedNotebookId(context, required);
  if (!scope.ok) return scope;
  if (scope.data && scope.data !== notebook.id) return capabilityNotFound(t.notebookNotFound);
  const permission = await notebookStore.getPermission({ notebookId: notebook.id, permissions, requiredLevel: required });
  return permission !== "none" && hasPermission(permission, required)
    ? ok({ notebook, permission, permissions })
    : capabilityNotFound(t.notebookNotFound);
};

const requireNotebook = async (
  notebookId: string,
  context: CapabilityExecutionContext,
  required: NotebookMinimum = "read",
  permissions: NotebookPermissions = capabilityPermissions(context),
) => {
  const t = capabilityMessages(context);
  const scope = scopedNotebookId(context, required);
  if (!scope.ok) return scope;
  if (scope.data && scope.data !== notebookId) return capabilityNotFound(t.notebookNotFound);
  const notebook = await notebookStore.get({ id: notebookId });
  return notebook ? authorizeNotebook(notebook, context, required, permissions) : capabilityNotFound(t.notebookNotFound);
};

const requireNotebookByShortId = async (
  shortId: string,
  context: CapabilityExecutionContext,
  required: NotebookMinimum = "read",
  permissions: NotebookPermissions = capabilityPermissions(context),
) => {
  const t = capabilityMessages(context);
  const notebook = await notebookStore.getByShortId({ shortId });
  return notebook ? authorizeNotebook(notebook, context, required, permissions) : capabilityNotFound(t.notebookNotFound);
};

const requireNoteByShortId = async (
  shortId: string,
  context: CapabilityExecutionContext,
  required: NotebookMinimum = "read",
  permissions: NotebookPermissions = capabilityPermissions(context),
) => {
  const t = capabilityMessages(context);
  const note = await noteStore.getByShortId({ shortId });
  if (!note) return capabilityNotFound(t.noteNotFound);
  const access = await requireNotebook(note.notebookId, context, required, permissions);
  return access.ok ? ok({ note, ...access.data }) : capabilityNotFound(t.noteNotFound);
};

export const runNotebookActivity = async (input: z.output<typeof ActivityInputSchema>, context: CapabilityExecutionContext) => {
  const container = input.container ?? input.notebook;
  if (!container) return fail(err.badInput("A container is required"));
  const access = await requireNotebookByShortId(container, context);
  if (!access.ok) return access;
  const note = input.item ? await requireNoteByShortId(input.item, context, "read", access.data.permissions) : null;
  if (note && (!note.ok || note.data.note.notebookId !== access.data.notebook.id))
    return capabilityNotFound(capabilityMessages(context).noteNotFound);
  try {
    context.signal.throwIfAborted();
    const page = await activity.list({
      ...principalIds(context),
      notebookId: access.data.notebook.id,
      noteId: note?.ok ? note.data.note.id : undefined,
      timeline: true,
      before: input.before,
      after: input.after,
      cursor: input.cursor,
      limit: input.limit,
    });
    const data = page.items.map((event) => notebookActivityRow(event, { viewer: activityActor(context), locale: context.locale }));
    const result = (count: number) => ({
      data: data.slice(0, count),
      page: capabilityPage(count < data.length ? page.items[count - 1]!.cursor : page.nextCursor),
    });
    let count = data.length;
    while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
    return ok(result(count));
  } catch (error) {
    if (error instanceof activity.InvalidActivityCursorError) return fail(err.badInput(capabilityMessages(context).invalidCursor));
    throw error;
  }
};

const mapNotebook = (notebook: Notebook, permission: Exclude<PermissionLevel, "none">) => ({
  id: notebook.shortId,
  name: notebook.name,
  description: notebook.description,
  icon: notebook.icon,
  homepageNoteId: notebook.homepageNoteShortId,
  permission,
  createdAt: notebook.createdAt,
  updatedAt: notebook.updatedAt,
});

const mapNote = (note: Note, notebookShortId: string, parentShortId: string | null) => ({
  id: note.shortId,
  notebookId: notebookShortId,
  parentId: parentShortId,
  title: note.title,
  position: note.position,
  hasChildren: note.hasChildren,
  locked: note.lockedAt !== null,
  historyIncomplete: note.historyIncomplete,
  createdAt: note.createdAt,
  updatedAt: note.updatedAt,
});

const notebookHref = (notebook: Pick<Notebook, "shortId">) => `/app/notebooks/${notebook.shortId}`;
const noteHref = (notebook: Pick<Notebook, "shortId">, note: Pick<Note, "shortId">) =>
  `/app/notebooks/${notebook.shortId}/notes/${note.shortId}`;
const notebookRef = (notebook: Pick<Notebook, "shortId" | "name" | "description" | "icon">) => ({
  type: "notebooks.notebook" as const,
  id: notebook.shortId,
  title: notebook.name,
  ...(notebook.description ? { preview: notebook.description } : {}),
  icon: notebook.icon ?? "ti ti-notebook",
});
const noteRef = (note: Pick<Note, "shortId" | "title">, notebookName?: string) => ({
  type: "notebooks.note" as const,
  id: note.shortId,
  title: note.title,
  ...(notebookName ? { preview: notebookName } : {}),
  icon: "ti ti-file-text",
});
const commentRef = (comment: Pick<commentStore.NoteComment, "shortId" | "authorDisplayName" | "content">, noteTitle: string) => ({
  type: "notebooks.comment" as const,
  id: comment.shortId,
  title: comment.authorDisplayName,
  preview: `${noteTitle}: ${compactSnippet(comment.content)}`,
  icon: "ti ti-message",
});
const notebookApprovalScope = (notebook: Pick<Notebook, "shortId">): string => `notebook:${notebook.shortId}`;

const resolveParentShortId = async (note: Note): Promise<string | null> => {
  if (!note.parentId) return null;
  return (await noteStore.resolveIdsToShortIds({ ids: [note.parentId] })).get(note.parentId) ?? null;
};

const cleanSearchSnippet = (value: string | null): string | undefined =>
  value ? value.replaceAll("\uE000", "").replaceAll("\uE001", "").trim() || undefined : undefined;

const compactSnippet = (content: string | null): string | undefined => {
  const value = content && noteBody(content).replace(/\s+/g, " ").trim();
  return value ? value.slice(0, 240) : undefined;
};

type NoteEditOperation = z.infer<typeof NoteEditInputSchema>["operations"][number];

const noteEditOperationReview = (operation: NoteEditOperation, locale?: string): string => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  let target = "";
  if ("name" in operation) {
    target = t.blockTarget({ name: operation.name, type: operation.type, index: operation.index });
  } else if ("line" in operation) {
    target = t.lineTarget({ line: operation.line });
  } else if ("startLine" in operation) {
    target = t.linesTarget({ start: operation.startLine, end: operation.endLine });
  }

  let effect: string;
  switch (operation.kind) {
    case "set-content":
      effect = t.replaceCompleteNote;
      break;
    case "append":
      effect = operation.separator === "none" ? t.appendExactlyToNote : t.appendToNote;
      break;
    case "prepend":
      effect = t.prependToNote;
      break;
    case "insert-before-line":
      effect = t.insertBefore({ target });
      break;
    case "insert-after-line":
      effect = t.insertAfter({ target });
      break;
    case "replace-lines":
      effect = t.replaceTarget({ target });
      break;
    case "delete-lines":
      effect = t.deleteTarget({ target });
      break;
    case "replace-block":
      effect = t.replaceTargetWithHandle({ target, includeHandle: operation.includeHandle ?? false });
      break;
    case "append-block":
      effect = t.appendToTarget({ target });
      break;
    case "prepend-block":
      effect = t.prependToTarget({ target });
      break;
    case "set-property":
      effect =
        operation.value === null || operation.value === ""
          ? t.clearProperty({ name: operation.property })
          : t.setProperty({ name: operation.property, value: String(operation.value) });
      break;
  }
  return effect;
};

const noteEditOperationDetails = (operation: NoteEditOperation, index: number, locale?: string) => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  const effect = noteEditOperationReview(operation, locale);
  if (!("content" in operation)) return { label: t.operation({ index: index + 1 }), value: effect };
  const limit = 9_000;
  const truncated = operation.content.length > limit;
  const preview = truncated ? `${operation.content.slice(0, limit - 1)}…` : operation.content;
  return {
    label: t.operation({ index: index + 1 }),
    value: `${t.effectWithCharacters({ effect, count: operation.content.length })}${
      truncated ? t.previewTruncated({ limit: limit.toLocaleString(locale ?? "en") }) : ""
    }\n\n${preview}`,
    display: "block" as const,
  };
};

const noteTitle = (title: string): string => `“${title}”`;
const lineCount = (content: string): number => (content.length === 0 ? 0 : content.split(/\r?\n/).length);
const lines = (count: number): string => `${count} ${count === 1 ? "line" : "lines"}`;

export const noteEditCapabilitySummary = (operations: NoteEditOperation[], title: string, changed: boolean, locale?: string): string => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  if (!changed) return t.alreadyCurrent({ title });
  if (operations.length !== 1) return t.changesMade({ count: operations.length, title });
  const operation = operations[0]!;
  switch (operation.kind) {
    case "append":
    case "prepend":
      return t.added({ lines: t.lines({ count: lineCount(operation.content) }), title });
    case "insert-before-line":
    case "insert-after-line":
      return t.inserted({ lines: t.lines({ count: lineCount(operation.content) }), title });
    case "replace-lines":
      return t.replaced({ lines: t.lines({ count: operation.endLine - operation.startLine + 1 }), title });
    case "delete-lines":
      return t.deleted({ lines: t.lines({ count: operation.endLine - operation.startLine + 1 }), title });
    case "replace-block":
    case "append-block":
    case "prepend-block":
      return t.updatedBlock({ name: operation.name, title });
    case "set-content":
      return t.replacedContent({ title });
    case "set-property":
      return t.changedProperty({ name: operation.property, title });
  }
};

const runNotebookSearch = async (input: UniversalSearchInput, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const scope = scopedNotebookId(context, "read");
  if (!scope.ok) return ok({ data: [] });
  const page = await notebookStore.listWithPermission({
    ...principalIds(context),
    boundNotebookId: scope.data,
    requiredLevel: "read",
    pagination: { limit: input.limit, offset: 0 },
    query: input.query,
    ...(input.refs ? { shortIds: input.refs.filter((ref) => ref.type === "notebooks.notebook").map((ref) => ref.id) } : {}),
  });
  const data: CloudResourceView[] = page.items.map((notebook) => ({
    ref: { type: "notebooks.notebook", id: notebook.shortId },
    tag: "notebook",
    title: notebook.name,
    location: "Notebooks",
    preview: notebook.description ?? undefined,
    icon: notebook.icon ?? "ti ti-notebook",
    priority: 7,
    metadata: [{ label: t.type, value: t.notebook }],
    links: [{ rel: "open", href: notebookHref(notebook) }],
  }));
  return ok({ data });
};

const runNoteSearch = async (input: UniversalSearchInput, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const scope = scopedNotebookId(context, "read");
  if (!scope.ok) return ok({ data: [] });
  const target = input.scope ? await requireNotebookByShortId(input.scope.id, context) : null;
  if (target && !target.ok) return target;
  const hits = await noteSearch.searchAcross({
    ...principalIds(context),
    boundNotebookId: target?.data.notebook.id ?? scope.data,
    ...(input.refs ? { shortIds: input.refs.filter((ref) => ref.type === "notebooks.note").map((ref) => ref.id) } : {}),
    filters: { query: input.query },
    pagination: { page: 1, perPage: input.limit, offset: 0 },
  });
  const data: CloudResourceView[] = hits.hits.map(({ note, notebook, snippet }) => ({
    ref: { type: "notebooks.note", id: note.shortId },
    tag: "note",
    title: note.title,
    location:
      notebook.name
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, 200) || undefined,
    preview: cleanSearchSnippet(snippet) ?? compactSnippet(note.contentMd),
    icon: noteSignClass(note.icon, "ti ti-file-text"),
    priority: 8,
    metadata: [
      { label: t.type, value: t.note },
      { label: t.notebook, value: notebook.name },
    ],
    links: [{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }],
  }));
  return ok({ data });
};

/** The person's last changed notes; the dashboard draws them as a tile in the size it offers. */
const runRecentNotes = async (_input: z.infer<typeof RecentNotesInputSchema>, context: CapabilityExecutionContext) => {
  const t = capabilityMessages(context);
  const scope = scopedNotebookId(context, "read");
  if (!scope.ok) return scope;
  // Recent notes are a person's: an account acting under its own grants has none.
  if (!context.user || context.accessSubject.type !== "user") return fail(err.forbidden(t.recentUserRequired));
  const notes = await noteStore.recentForUser({
    userId: context.user.id,
    limit: RECENT_NOTES_LIMIT[context.widget?.size ?? "large"],
  });
  return ok({
    data: notes.map((note) => ({
      id: note.shortId,
      title: note.title,
      notebook: note.notebookName,
      updatedAt: new Date(note.updatedAt).toISOString(),
    })),
    view: recentNotesView(notes, {
      locale: context.locale,
      timeZone: dates.normalizeTimeZone((await coreSettings.get<string>("app.timezone"))?.trim(), "Europe/Berlin"),
    }),
  });
};

const runNotebookList = async (input: z.infer<typeof NotebookListInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookOffset(input.cursor, input.limit, context.locale);
  if (!cursor.ok) return cursor;
  const scope = scopedNotebookId(context, input.minimumPermission);
  if (!scope.ok) return scope;
  const page = await notebookStore.listWithPermission({
    ...principalIds(context),
    boundNotebookId: scope.data,
    requiredLevel: input.minimumPermission,
    pagination: { limit: input.limit, offset: cursor.data },
    query: input.query,
  });
  const data = page.items.map((notebook: NotebookWithPermission) => ({
    ...mapNotebook(notebook, effectivePermission(notebook.permission, context) as Exclude<PermissionLevel, "none">),
    ref: { type: "notebooks.notebook" as const, id: notebook.shortId },
    links: [{ rel: "open" as const, href: notebookHref(notebook) }],
  }));
  const result = (count: number) => ({
    data: data.slice(0, count),
    page: capabilityPage(cursor.data + count < page.total ? encodeOffsetCursor(cursor.data + count) : undefined),
    refs: page.items.slice(0, count).map(notebookRef),
  });
  let count = data.length;
  while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
  return ok(result(count));
};

const runNotebookRead = async (input: z.infer<typeof NotebookReadInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const access = await requireNotebookByShortId(input.id, context);
  if (!access.ok) return access;
  return ok({
    data: {
      ...mapNotebook(access.data.notebook, access.data.permission as Exclude<PermissionLevel, "none">),
      view: { title: access.data.notebook.name.slice(0, 500), permission: access.data.permission, context: t.notebook },
    },
    summary: t.readNotebook({ name: access.data.notebook.name }),
    refs: [notebookRef(access.data.notebook)],
    links: [{ rel: "open" as const, href: notebookHref(access.data.notebook) }],
  });
};

const runNotebookBrowse = async (input: z.infer<typeof NotebookListInputSchema>, context: CapabilityExecutionContext) => {
  const result = await runNotebookList(input, context);
  if (!result.ok) return result;
  return ok({
    ...result.data,
    data: result.data.data.map((item) => ({
      ref: item.ref,
      title: item.name,
      preview: item.description,
      permission: item.permission,
      homepageNoteId: item.homepageNoteId,
      links: item.links,
    })),
  });
};

const runNoteTree = async (
  input: z.infer<typeof NoteTreeInputSchema> & { parentId?: string },
  context: CapabilityExecutionContext,
  childrenOnly = false,
) => {
  const cursor = decodeNotebookTreeCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const access = await requireNotebookByShortId(input.notebookId, context);
  if (!access.ok) return access;
  let parentId: string | null | undefined;
  if (childrenOnly) {
    parentId = null;
    if (input.parentId) {
      const parent = await requireNoteByShortId(input.parentId, context, "read", access.data.permissions);
      if (!parent.ok) return parent;
      if (parent.data.notebook.id !== access.data.notebook.id) return capabilityNotFound(capabilityMessages(context).noteNotFound);
      parentId = parent.data.note.id;
    }
  }
  const limit = Math.min(input.limit, 100);
  const rows = await noteStore.listTreePage({
    notebookId: access.data.notebook.id,
    afterId: cursor.data,
    limit: limit + 1,
    ...(childrenOnly ? { parentId } : {}),
  });
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const shortIds = await noteStore.resolveIdsToShortIds({
    ids: pageRows.flatMap((note) => [note.id, ...(note.parentId ? [note.parentId] : [])]),
  });
  const data = pageRows.map((note) => ({
    id: note.shortId,
    ref: { type: "notebooks.note" as const, id: note.shortId },
    parentId: note.parentId ? (shortIds.get(note.parentId) ?? null) : null,
    title: note.title,
    position: note.position,
    hasChildren: note.hasChildren,
    links: [{ rel: "open" as const, href: noteHref(access.data.notebook, note) }],
  }));
  const result = (count: number) => ({
    data: data.slice(0, count),
    page: capabilityPage((hasMore || count < data.length) && count ? encodeTreeCursor(pageRows[count - 1]!.id) : undefined),
    refs: pageRows.slice(0, count).map((note) => noteRef(note, access.data.notebook.name)),
  });
  let count = data.length;
  while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
  return ok(result(count));
};

const runNoteRead = async (input: z.infer<typeof NoteReadInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const resolved = await requireNoteByShortId(input.id, context);
  if (!resolved.ok) return resolved;
  const note = await noteStore.getCurrentWithContent({ id: resolved.data.note.id });
  if (!note) return capabilityNotFound(t.noteNotFound);
  const content = note.contentMd ?? "";
  if (input.contentOffset > content.length) return fail(err.badInput(t.contentOffsetOutside));
  const end = Math.min(content.length, input.contentOffset + input.contentLimit);
  const blocks = summarizeNoteEditBlocks(content);
  const tags = noteTags.extractTags(content);
  const locale = context.locale ?? "en";
  const properties = await notePropertyDefinitions.listUnchecked(resolved.data.notebook.id);
  const values = noteProperties(content, properties, locale);
  const result = {
    data: {
      ...mapNote(note, resolved.data.notebook.shortId, await resolveParentShortId(note)),
      view: {
        title: note.title.slice(0, 500),
        context: t.noteInNotebook({ notebook: resolved.data.notebook.name }).replace(/\s+/g, " ").trim().slice(0, 200),
        permission: resolved.data.permission,
        container: {
          ref: { type: "notebooks.notebook", id: resolved.data.notebook.shortId },
          title: resolved.data.notebook.name.slice(0, 500),
        },
      },
      container: {
        ref: { type: "notebooks.notebook" as const, id: resolved.data.notebook.shortId },
        name: resolved.data.notebook.name.slice(0, 200),
        permission: resolved.data.permission,
      },
      content: content.slice(input.contentOffset, end),
      contentOffset: input.contentOffset,
      contentLength: content.length,
      contentHash: noteContentHash(content),
      contentComplete: input.contentOffset === 0 && end >= content.length,
      nextContentOffset: end < content.length ? end : null,
      lineCount: content.split("\n").length,
      tags: tags.slice(0, 500),
      tagsTruncated: tags.length > 500,
      properties: properties.map(({ key, name, kind }) => {
        const shown = values.find((value) => value.key === key);
        return { key, name, kind, value: shown?.value ?? null, fits: !shown?.unfit };
      }),
      blocks: blocks.slice(0, 500),
      blocksTruncated: blocks.length > 500,
    },
    // The preview a person sees, as the search shows it; `data` stays the bounded Markdown window for the model.
    view: noteReaderView({
      title: note.title,
      notebook: resolved.data.notebook.name,
      updatedAt: note.updatedAt,
      tags,
      properties: values,
      markdown: content,
      locale: context.locale,
      timeZone: dates.normalizeTimeZone((await coreSettings.get<string>("app.timezone"))?.trim(), "Europe/Berlin"),
    }),
    summary: t.readNote({ title: note.title }),
    refs: [
      {
        ...noteRef(note, resolved.data.notebook.name),
        context: t.noteInNotebook({ notebook: resolved.data.notebook.name }).replace(/\s+/g, " ").trim().slice(0, 200),
      },
      notebookRef(resolved.data.notebook),
    ],
    links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, note) }],
  };
  while (notebookEnvelopeBytes(result) > ENVELOPE_DATA_BUDGET) {
    if (result.data.blocks.length) {
      result.data.blocks = result.data.blocks.slice(0, Math.floor(result.data.blocks.length / 2));
      result.data.blocksTruncated = true;
    } else if (result.data.tags.length) {
      result.data.tags = result.data.tags.slice(0, Math.floor(result.data.tags.length / 2));
      result.data.tagsTruncated = true;
    } else {
      result.data.content = result.data.content.slice(0, Math.floor(result.data.content.length / 2));
      result.data.contentComplete = false;
      result.data.nextContentOffset = input.contentOffset + result.data.content.length;
      if (!result.data.content.length) break;
    }
  }
  return ok(result);
};

const runNoteLinks = async (input: z.infer<typeof NoteLinksInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireNoteByShortId(input.noteId, context);
  if (!resolved.ok) return resolved;
  const scope = scopedNotebookId(context, "read");
  if (!scope.ok) return scope;
  const rows = await noteLinks.listNoteRelations({
    noteId: resolved.data.note.id,
    ...principalIds(context),
    boundNotebookId: scope.data,
    direction: input.direction,
    pagination: { limit: input.limit + 1, offset: (cursor.data - 1) * input.limit },
  });
  const hasMore = rows.length > input.limit;
  const data = rows.slice(0, input.limit).map((entry) => ({
    direction: entry.direction,
    ref: { type: "notebooks.note" as const, id: entry.noteId },
    noteId: entry.noteId,
    title: entry.title,
    notebookId: entry.notebookId,
    notebookName: entry.notebookName,
    updatedAt: entry.updatedAt,
    links: [
      {
        rel: "open" as const,
        href: `/app/notebooks/${entry.notebookId}/notes/${entry.noteId}`,
      },
    ],
  }));
  return ok({
    data,
    page: capabilityPage(hasMore ? encodePageCursor(cursor.data + 1) : undefined),
    refs: data.map((entry) => ({
      type: "notebooks.note",
      id: entry.noteId,
      title: entry.title,
      preview: entry.notebookName,
      icon: "ti ti-file-text",
    })),
  });
};

const runNoteRows = async (input: z.infer<typeof NoteRowsInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookOffset(input.cursor, input.limit, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireNoteByShortId(input.noteId, context);
  if (!resolved.ok) return resolved;
  const { note, notebook } = resolved.data;
  const offset = cursor.data;
  const page = await readDatabase(notebook.id, { notes: { below: note.id }, offset, limit: input.limit });
  const data = page.rows.map((row) => ({
    ref: { type: "notebooks.note" as const, id: row.id },
    noteId: row.id,
    title: row.title,
    locked: row.locked,
    properties: page.properties.flatMap(({ key, name }) => {
      const value = row.values.find((entry) => entry.key === key)?.value;
      return value === undefined ? [] : [{ key, name, value }];
    }),
    links: [{ rel: "open" as const, href: `/app/notebooks/${notebook.shortId}/notes/${row.id}` }],
  }));
  const result = (count: number) => ({
    data: data.slice(0, count),
    page: capabilityPage(count > 0 && offset + count < page.total ? encodeOffsetCursor(offset + count) : undefined),
    refs: data.slice(0, count).map((entry) => ({ type: "notebooks.note", id: entry.noteId, title: entry.title, icon: "ti ti-file-text" })),
  });
  let count = data.length;
  while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
  return ok(result(count));
};

const mapComment = (comment: commentStore.NoteComment, notebook: Notebook, note: Note, permission: PermissionLevel) => ({
  canEdit: comment.canEdit && hasPermission(permission, "write"),
  canDelete: comment.canDelete && hasPermission(permission, "write"),
  id: comment.shortId,
  notebookId: notebook.shortId,
  noteId: note.shortId,
  authorUserId: comment.authorUserId,
  authorDisplayName: comment.authorDisplayName,
  content: comment.content,
  createdAt: comment.createdAt,
  updatedAt: comment.updatedAt,
});

const requireCommentByShortId = async (shortId: string, context: CapabilityExecutionContext, level: NotebookMinimum = "read") => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const comment = await commentStore.getByShortId({ shortId, viewerUserId: context.user?.id ?? null });
  if (!comment) return capabilityNotFound(t.commentNotFound);
  const note = await noteStore.get({ id: comment.noteId });
  if (!note) return capabilityNotFound(t.commentNotFound);
  const access = await requireNotebook(note.notebookId, context, level);
  return access.ok
    ? ok({ comment, note, notebook: access.data.notebook, permission: access.data.permission })
    : capabilityNotFound(t.commentNotFound);
};

const requireMutableComment = async (commentId: string, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  if (!context.user) return fail(err.forbidden(t.userRequired));
  const resolved = await requireCommentByShortId(commentId, context, "write");
  if (!resolved.ok) return resolved;
  if (!commentStore.canMutateComment(resolved.data.comment, context.user.id)) return fail(err.forbidden(t.commentMutationWindow));
  return resolved;
};

const runNotePreview = async (input: z.infer<typeof NotePreviewInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  if (!context.user) return fail(err.forbidden(t.previewUserRequired));
  const resolved = await requireNoteByShortId(input.noteId, context, input.markdown === undefined ? "read" : "write");
  if (!resolved.ok) return resolved;
  const result = await loadBookBlockPreview({
    permissions: resolved.data.permissions,
    notebookId: resolved.data.notebook.id,
    notebookShortId: resolved.data.notebook.shortId,
    noteShortId: resolved.data.note.shortId,
    userId: context.user.id,
    locale: context.locale ?? "en",
    bypassAccess: context.user.roles.includes("admin"),
    markdown: input.markdown,
  });
  if (result.kind === "denied") return fail(err.forbidden(t.previewDenied));
  if (result.kind === "not_found") return capabilityNotFound(t.noteNotFound);
  const { preview } = result;
  return ok({
    data: {
      valid: preview.diagnostics.length === 0,
      contentHash: noteContentHash(preview.markdown),
      blockCount: preview.blocks.length,
      headingCount: preview.headings.length,
      diagnostics: preview.diagnostics.slice(0, 50).map(({ line, message }) => ({ line, message: message.slice(0, 500) })),
      diagnosticsTruncated: preview.diagnostics.length > 50 || preview.diagnostics.some(({ message }) => message.length > 500),
    },
    refs: [noteRef(resolved.data.note, resolved.data.notebook.name)],
    links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
  });
};

const runCommentList = async (input: z.infer<typeof CommentListInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookOffset(input.cursor, input.limit, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireNoteByShortId(input.noteId, context);
  if (!resolved.ok) return resolved;
  const page = await commentStore.listPage({
    notebookId: resolved.data.notebook.id,
    noteId: resolved.data.note.id,
    viewerUserId: context.user?.id ?? null,
    pagination: { page: 1, perPage: input.limit },
    offset: cursor.data,
  });
  const data = page.items.map((comment) => ({
    ...mapComment(comment, resolved.data.notebook, resolved.data.note, resolved.data.permission),
    ref: { type: "notebooks.comment" as const, id: comment.shortId },
  }));
  const result = (count: number) => ({
    data: data.slice(0, count),
    page: capabilityPage(page.hasNext || count < data.length ? encodeOffsetCursor(cursor.data + count) : undefined),
    refs: page.items.slice(0, count).map((comment) => commentRef(comment, resolved.data.note.title)),
    links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
  });
  let count = data.length;
  while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
  return ok(result(count));
};

const runCommentBrowse = async (input: z.infer<typeof CommentListInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookOffset(input.cursor, input.limit, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireNoteByShortId(input.noteId, context);
  if (!resolved.ok) return resolved;
  const page = await commentStore.listPage({
    notebookId: resolved.data.notebook.id,
    noteId: resolved.data.note.id,
    viewerUserId: context.user?.id ?? null,
    pagination: { page: 1, perPage: input.limit },
    offset: cursor.data,
  });
  const data = page.items.map((item) => ({
    ref: { type: "notebooks.comment" as const, id: item.shortId },
    authorDisplayName: item.authorDisplayName,
    createdAt: item.createdAt,
    preview: item.content.slice(0, 300),
    previewTruncated: item.content.length > 300,
    canEdit: item.canEdit && hasPermission(resolved.data.permission, "write"),
    canDelete: item.canDelete && hasPermission(resolved.data.permission, "write"),
  }));
  const result = (count: number) => ({
    data: data.slice(0, count),
    refs: page.items.slice(0, count).map((item) => commentRef(item, resolved.data.note.title)),
    page: capabilityPage(page.hasNext || count < data.length ? encodeOffsetCursor(cursor.data + count) : undefined),
    links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
  });
  let count = data.length;
  while (count > 1 && notebookEnvelopeBytes(result(count)) > ENVELOPE_DATA_BUDGET) count--;
  return ok(result(count));
};

const runCommentRead = async (input: z.infer<typeof CommentReadInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const resolved = await requireCommentByShortId(input.id, context);
  if (!resolved.ok) return resolved;
  return ok({
    data: mapComment(resolved.data.comment, resolved.data.notebook, resolved.data.note, resolved.data.permission),
    summary: t.readComment({ author: resolved.data.comment.authorDisplayName, title: resolved.data.note.title }),
    refs: [commentRef(resolved.data.comment, resolved.data.note.title), noteRef(resolved.data.note, resolved.data.notebook.name)],
    links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
  });
};

const runTagList = async (input: z.infer<typeof TagListInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const access = await requireNotebookByShortId(input.notebookId, context);
  if (!access.ok) return access;
  const rows = await noteTags.listForNotebook({
    notebookId: access.data.notebook.id,
    pagination: { limit: input.limit + 1, offset: (cursor.data - 1) * input.limit },
  });
  const hasMore = rows.length > input.limit;
  return ok({
    data: rows.slice(0, input.limit).map((entry) => ({
      ...entry,
      links: [{ rel: "open" as const, href: `/app/notebooks/${access.data.notebook.shortId}/tags/${encodeURIComponent(entry.tag)}` }],
    })),
    page: capabilityPage(hasMore ? encodePageCursor(cursor.data + 1) : undefined),
  });
};

const runTagNotes = async (input: z.infer<typeof TagNotesInputSchema>, context: CapabilityExecutionContext) => {
  const cursor = decodeNotebookCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const access = await requireNotebookByShortId(input.notebookId, context);
  if (!access.ok) return access;
  const result = await noteTags.listNotesForTag({
    notebookId: access.data.notebook.id,
    tag: input.tag,
    search: input.query,
    pagination: { limit: input.limit, offset: (cursor.data - 1) * input.limit },
  });
  const hasMore = cursor.data * input.limit < result.total;
  const data = result.items.map((item) => {
    const updatedAt = item.updatedAt as string | Date;
    return {
      id: item.shortId,
      ref: { type: "notebooks.note" as const, id: item.shortId },
      title: item.title,
      preview: item.preview,
      updatedAt: updatedAt instanceof Date ? updatedAt.toISOString() : updatedAt,
      links: [{ rel: "open" as const, href: noteHref(access.data.notebook, item) }],
    };
  });
  return ok({
    data,
    page: capabilityPage(hasMore ? encodePageCursor(cursor.data + 1) : undefined),
    refs: data.map((note) => ({
      type: "notebooks.note",
      id: note.id,
      title: note.title,
      ...(note.preview ? { preview: note.preview } : {}),
      icon: "ti ti-file-text",
    })),
  });
};

const capabilityAuditActor = (context: CapabilityExecutionContext): AuditActor =>
  context.actor.kind === "user"
    ? {
        userId: context.actor.user.id,
        uid: context.actor.user.uid,
        provider: context.actor.user.provider,
        roles: context.actor.user.roles,
      }
    : {
        uid: `service-account:${context.actor.serviceAccount.id}`,
        provider: "service_account",
        roles: context.actor.scopes,
      };

const actionAudit = (context: CapabilityExecutionContext, actionId: string, targetType: string, targetId: string) => ({
  action: `notebooks.capability.${actionId}`,
  actor: capabilityAuditActor(context),
  target: { type: targetType, id: targetId },
  requestId: context.requestId,
  metadata: { capability: `notebooks.${actionId}`, origin: context.origin },
});

const audited = async <T>(
  params: ReturnType<typeof actionAudit>,
  operation: () => Promise<CapabilityInvocationResult<T>>,
): Promise<CapabilityInvocationResult<T>> => {
  const result = await operation();
  return result.ok ? audit.recordResultAfterSideEffect({ ...params, result }) : audit.recordResult({ ...params, result });
};

const mutationError = <T>(result: Exclude<MutationResult<T>, { ok: true }>, locale?: string) => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  if (result.status === 403) return fail(err.forbidden(t.changeForbidden));
  if (result.status === 404) return capabilityNotFound(t.noteNotFound);
  if (result.status === 409) return fail(err.conflict(t.changeConflict));
  if (result.status === 500) return fail(err.internal(t.changeFailed));
  return fail(err.badInput(result.error));
};

const noteMutationResult = async (result: MutationResult<Note>, notebook: Notebook, summary: (note: Note) => string, locale?: string) => {
  if (!result.ok) return mutationError(result, locale);
  return ok({
    data: mapNote(result.data, notebook.shortId, await resolveParentShortId(result.data)),
    summary: summary(result.data),
    refs: [noteRef(result.data, notebook.name), notebookRef(notebook)],
    links: [{ rel: "open" as const, href: noteHref(notebook, result.data) }],
  });
};

/** `{{date}}` in the installation's zone, as notes made through capabilities title themselves, and the caller's name. */
const pageTemplatePlaceholders = async (context: CapabilityExecutionContext) => ({
  date: dates.formatDateKey(new Date(), await noteStore.defaultDateConfig()),
  author:
    context.actor.kind === "user"
      ? context.actor.user.displayName || context.actor.user.uid
      : (context.user?.displayName ?? context.actor.serviceAccount.name),
});

/** The filled-in template for a writable notebook, through the same service rule as the API. */
const draftPageTemplate = async (
  notebookId: string,
  templateId: string,
  permissions: NotebookPermissions,
  context: CapabilityExecutionContext,
): Promise<Result<{ name: string; contentMd: string }>> => {
  const drafted = await pageTemplateStore.draft({
    notebookId,
    templateId,
    permissions,
    placeholders: await pageTemplatePlaceholders(context),
    locale: context.locale,
  });
  return drafted.ok || drafted.error.status !== 404 ? drafted : capabilityNotFound(capabilityMessages(context).pageTemplateNotFound);
};

const runPageTemplateList = async (input: z.infer<typeof PageTemplateListInputSchema>, context: CapabilityExecutionContext) => {
  const access = await requireNotebookByShortId(input.notebookId, context);
  if (!access.ok) return access;
  const listed = await pageTemplateStore.list({
    notebookId: access.data.notebook.id,
    permissions: access.data.permissions,
    locale: context.locale,
  });
  if (!listed.ok) return listed;
  return ok({
    data: listed.data.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      builtIn: template.builtIn,
    })),
    refs: [notebookRef(access.data.notebook)],
  });
};

const runNoteCreate = async (input: z.infer<typeof NoteCreateInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const access = await requireNotebookByShortId(context.target?.id ?? "", context, "write");
  if (!access.ok) return access;
  let parentId: string | undefined;
  if (input.parentId) {
    const parent = await requireNoteByShortId(input.parentId, context, "write", access.data.permissions);
    if (!parent.ok || parent.data.note.notebookId !== access.data.notebook.id) return capabilityNotFound(t.parentNotFound);
    parentId = parent.data.note.id;
  }
  let contentMd = input.content;
  if (input.templateId) {
    const drafted = await draftPageTemplate(access.data.notebook.id, input.templateId, access.data.permissions, context);
    if (!drafted.ok) return drafted;
    contentMd = drafted.data.contentMd;
  }
  return audited(actionAudit(context, "note.create", "notebook", access.data.notebook.id), async () =>
    noteMutationResult(
      await noteStore.create({
        data: {
          notebookId: access.data.notebook.id,
          parentId,
          position: input.position,
          contentMd,
        },
        creatorId: context.user?.id ?? null,
        actor: activityActor(context),
        locale: context.locale ?? "en",
      }),
      access.data.notebook,
      (note) =>
        note.title === "Untitled"
          ? t.createdUntitled({ notebook: access.data.notebook.name })
          : t.created({ title: note.title, notebook: access.data.notebook.name }),
      context.locale,
    ),
  );
};

const runCommentCreate = async (input: z.infer<typeof CommentCreateInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  if (!context.user) return fail(err.forbidden(t.userRequired));
  const resolved = await requireNoteByShortId(input.noteId, context, "write");
  if (!resolved.ok) return resolved;
  return audited(actionAudit(context, "comment.create", "note", resolved.data.note.id), async () => {
    const result = await commentStore.create({
      notebookId: resolved.data.notebook.id,
      noteId: resolved.data.note.id,
      authorUserId: context.user!.id,
      authorDisplayName: context.user!.displayName ?? context.user!.uid,
      content: input.content,
    });
    if (!result.ok) {
      if (result.error.status === 403) return fail(err.forbidden(t.commentChangeForbidden));
      if (result.error.status === 404) return capabilityNotFound(t.noteNotFound);
      if (result.error.status === 500) return fail(err.internal(t.commentChangeFailed));
      return fail(err.badInput(result.error.message));
    }
    return ok({
      data: mapComment(result.data, resolved.data.notebook, resolved.data.note, resolved.data.permission),
      summary: t.commentCreated({ title: resolved.data.note.title }),
      refs: [commentRef(result.data, resolved.data.note.title), noteRef(resolved.data.note, resolved.data.notebook.name)],
      links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
    });
  });
};

const runCommentUpdate = async (input: z.infer<typeof CommentUpdateInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const resolved = await requireMutableComment(input.commentId, context);
  if (!resolved.ok) return resolved;
  const { notebook, note } = resolved.data;
  return audited(actionAudit(context, "comment.update", "note", note.id), async () => {
    const result = await commentStore.update({
      notebookId: notebook.id,
      noteId: note.id,
      commentId: input.commentId,
      authorUserId: context.user!.id,
      content: input.content,
    });
    if (!result.ok) return commentMutationError(result.error.status, context.locale);
    return ok({
      data: mapComment(result.data, notebook, note, resolved.data.permission),
      summary: t.commentUpdated({ title: note.title }),
      refs: [commentRef(result.data, note.title)],
      links: [{ rel: "open" as const, href: noteHref(notebook, note) }],
    });
  });
};

const runCommentDelete = async (input: z.infer<typeof CommentDeleteInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const resolved = await requireMutableComment(input.commentId, context);
  if (!resolved.ok) return resolved;
  const { notebook, note } = resolved.data;
  return audited(actionAudit(context, "comment.delete", "note", note.id), async () => {
    const result = await commentStore.remove({
      notebookId: notebook.id,
      noteId: note.id,
      commentId: input.commentId,
      authorUserId: context.user!.id,
    });
    if (!result.ok) return commentMutationError(result.error.status, context.locale);
    return ok({
      data: { id: input.commentId, deleted: true as const },
      summary: t.commentDeleted({ title: note.title }),
      refs: [noteRef(note, notebook.name)],
      links: [{ rel: "open" as const, href: noteHref(notebook, note) }],
    });
  });
};

const commentMutationError = (status: number, locale?: string) => {
  const { t } = notebookCapabilityMessages.resolve(locale ? [locale] : []);
  if (status === 403) return fail(err.forbidden(t.commentMutationWindow));
  if (status === 404) return capabilityNotFound(t.commentNotFound);
  return fail(status >= 500 ? err.internal(t.commentChangeFailed) : err.badInput(t.commentChangeFailed));
};

const runNoteEdit = async (input: z.infer<typeof NoteEditInputSchema>, context: CapabilityExecutionContext) => {
  const resolved = await requireNoteByShortId(input.noteId, context, "write");
  if (!resolved.ok) return resolved;
  const operations = await notePropertyDefinitions.resolveEdits({
    notebookId: resolved.data.notebook.id,
    operations: input.operations,
    locale: context.locale,
  });
  if (!operations.ok) return operations;
  return audited(actionAudit(context, "note.edit", "note", resolved.data.note.id), async () => {
    const { noteId, blockLimit = 500, ...data } = input;
    const result = await noteStore.editContent({
      noteId: resolved.data.note.id,
      data: { ...data, operations: operations.data },
      createdBy: context.user?.id ?? null,
      actor: activityActor(context),
    });
    if (!result.ok) return mutationError(result, context.locale);
    const receipt = {
      data: {
        note: mapNote(result.data.note, resolved.data.notebook.shortId, await resolveParentShortId(result.data.note)),
        changed: result.data.changed,
        beforeHash: result.data.beforeHash,
        afterHash: result.data.afterHash,
        blocks: result.data.blocks.slice(0, blockLimit),
        blocksTruncated: result.data.blocks.length > blockLimit,
      },
      summary: noteEditCapabilitySummary(input.operations, result.data.note.title, result.data.changed, context.locale),
      refs: [noteRef(result.data.note, resolved.data.notebook.name), notebookRef(resolved.data.notebook)],
      links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, result.data.note) }],
    };
    while (receipt.data.blocks.length && notebookEnvelopeBytes(receipt) > ENVELOPE_DATA_BUDGET) {
      receipt.data.blocks = receipt.data.blocks.slice(0, Math.floor(receipt.data.blocks.length / 2));
      receipt.data.blocksTruncated = true;
    }
    return ok(receipt);
  });
};

const resolveMoveTarget = async (
  input: z.infer<typeof NoteMoveInputSchema>,
  note: Note,
  context: CapabilityExecutionContext,
  permissions: NotebookPermissions,
) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  let parentId: string | null | undefined = input.parentId;
  let placement: NotePlacement | undefined = input.position === undefined ? undefined : { position: input.position };
  let anchor: Note | undefined;
  const anchorId = input.before ?? input.after;
  if (anchorId) {
    const resolved = await requireNoteByShortId(anchorId, context, "write", permissions);
    if (!resolved.ok || resolved.data.note.notebookId !== note.notebookId) return capabilityNotFound(t.noteNotFound);
    anchor = resolved.data.note;
    if (anchor.id === note.id) return fail(err.badInput(t.anchorIsNote));
    placement = input.before ? { before: anchor.id } : { after: anchor.id };
  }
  let parent: Note | null = null;
  if (input.parentId) {
    const resolved = await requireNoteByShortId(input.parentId, context, "write", permissions);
    if (!resolved.ok || resolved.data.note.notebookId !== note.notebookId) return capabilityNotFound(t.parentNotFound);
    parent = resolved.data.note;
    parentId = parent.id;
  } else {
    const effectiveParentId = parentId === undefined ? (anchor ? anchor.parentId : note.parentId) : parentId;
    if (effectiveParentId) parent = await noteStore.get({ id: effectiveParentId });
  }
  if (anchor && parentId !== undefined && anchor.parentId !== parentId) return fail(err.badInput(t.anchorOutsideLevel));
  return ok({ parentId, placement, parentTitle: parent?.title ?? null, anchorTitle: anchor?.title });
};

const runNoteMove = async (input: z.infer<typeof NoteMoveInputSchema>, context: CapabilityExecutionContext) => {
  const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
  const resolved = await requireNoteByShortId(input.noteId, context, "write");
  if (!resolved.ok) return resolved;
  const target = await resolveMoveTarget(input, resolved.data.note, context, resolved.data.permissions);
  if (!target.ok) return target;
  const { parentId, placement, parentTitle } = target.data;
  return audited(actionAudit(context, "note.move", "note", resolved.data.note.id), async () =>
    noteMutationResult(
      await noteStore.move({ id: resolved.data.note.id, parentId, placement, locale: context.locale ?? "en" }),
      resolved.data.notebook,
      (note) =>
        placement
          ? parentTitle !== null
            ? t.placedUnder({ title: note.title, parent: parentTitle, n: note.position })
            : t.placedRoot({ title: note.title, n: note.position })
          : parentTitle !== null
            ? t.movedUnder({ title: note.title, parent: parentTitle })
            : t.movedRoot({ title: note.title }),
      context.locale,
    ),
  );
};

const readableNotebook = async (input: ResourceReadableInput) => {
  const notebook = await notebookStore.getByShortId({ shortId: input.id });
  return notebook ? readableNotebookPrincipals(notebook.id, input.principals) : [];
};
const readableNote = async (input: ResourceReadableInput) => {
  if (input.container?.type !== "notebooks.notebook") return [];
  const [[note], notebook] = await Promise.all([
    sql<{ notebook_id: string }[]>`SELECT notebook_id FROM notebooks.notes WHERE short_id = ${input.id}`,
    notebookStore.getByShortId({ shortId: input.container.id }),
  ]);
  return note && notebook && note.notebook_id === notebook.id ? readableNotebookPrincipals(notebook.id, input.principals) : [];
};

export const notebooksCapabilities = defineCapabilities({
  events: notebooksEvents,
  protocolVersion: 2,
  commands: {
    "note.compose": {
      title: "New note",
      description: "Choose a notebook and write a note.",
      icon: "ti ti-note",
      input: NoteComposeInputSchema,
      path: "/app/notebooks",
    },
  },
  presentation: notebooksCapabilityPresentation,
  types: {
    annotation: {
      title: "Comment",
      description: "A comment on a passage of a note's text, with replies and an optional suggestion.",
      icon: "ti ti-message",
      reader: "annotation.read",
    },
    notebook: {
      title: "Notebook",
      description: "A permission-scoped collection of Markdown notes.",
      icon: "ti ti-notebook",
      reader: "notebook.read",
      access: { readable: readableNotebook, managers: (input) => listNotebookManagers(input) },
      pages: ["/app/notebooks/:id"],
    },
    note: {
      title: "Note",
      description: "A Markdown note in an accessible notebook.",
      icon: "ti ti-file-text",
      color: "violet",
      reader: "note.read",
      container: "notebook",
      access: { readable: readableNote, managers: (input) => listNotebookManagers(input, true) },
      pages: ["/app/notebooks/:notebook/notes/:id"],
    },
    comment: {
      title: "Page discussion post",
      description: "A post in the page discussion of one accessible note, not tied to a passage.",
      icon: "ti ti-message",
      reader: "comment.read",
    },
  },
  discussions: { item: "note", containers: "notebook.containers", activity: "notebook.activity" },
  queries: {
    "notebook.containers": {
      title: "List discussion containers",
      description: "List containers the caller can read, with opaque pagination.",
      input: DiscussionContainersInputSchema,
      data: DiscussionContainersDataSchema,
      openWorld: false,
      run: async (input, context) => {
        const result = await runNotebookList({ ...input, minimumPermission: "read" }, context);
        if (!result.ok) return result;
        return ok({
          data: {
            items: result.data.data.map((container) => ({ ref: container.ref, title: container.name.slice(0, 500) })),
            next: result.data.page?.hasMore ? result.data.page.nextCursor : null,
          },
          page: result.data.page,
        });
      },
    },
    ...annotationQueries,
    "notebook.activity": {
      title: "Read note activity",
      description:
        "Read a newest-first page of authorized note changes in one notebook, optionally for one note. Sentences use the caller's locale, one row per recorded edit bucket. Comments and deleted notes are omitted. Follow page.nextCursor with cursor; before and after are exclusive time bounds.",
      input: ActivityInputSchema,
      data: ActivityDataSchema,
      openWorld: false,
      run: runNotebookActivity,
    },
    "note.preview": {
      title: "Check note blocks",
      description:
        "Validate query, TOC and chart blocks using the same server preview as the editor. Returns compact diagnostics, not HTML or query rows. Requires a user-backed actor; saved content needs read access, drafts need write access. Does not save or validate all Markdown/table formulas.",
      input: NotePreviewInputSchema,
      data: NotePreviewDataSchema,
      openWorld: false,
      run: runNotePreview,
    },
    "notebook.search": {
      title: "Search notebooks",
      description:
        "Find accessible notebooks by name or description when no notebook is known. Use returned notebooks.notebook refs with notebook.read or their IDs with note.tree and tag.list.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "notebook", title: "Notebooks", description: "Show notebooks only.", aliases: ["notebooks"] }],
        lookup: true,
      },
      run: async (input: UniversalSearchInput, context: CapabilityExecutionContext) => {
        if (!input.refs) return runNotebookSearch(input, context);
        const lookup = { ...input, query: "", tags: [], scope: undefined, limit: input.refs.length };
        const [notebooks, notes] = await Promise.all([
          input.refs.some((ref) => ref.type === "notebooks.notebook") ? runNotebookSearch(lookup, context) : ok({ data: [] }),
          input.refs.some((ref) => ref.type === "notebooks.note") ? runNoteSearch(lookup, context) : ok({ data: [] }),
        ]);
        if (!notebooks.ok) return notebooks;
        if (!notes.ok) return notes;
        return ok({ data: [...notebooks.data.data, ...notes.data.data] });
      },
    },
    "note.search": {
      title: "Search notes",
      description:
        "Direct cross-notebook entry for finding Markdown notes by title or content. Use returned notebooks.note refs with note.read; use note.tree to browse one known notebook without full-text search.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "note", title: "Notes", description: "Show notes only.", aliases: ["notes", "markdown"] }],
        scopeTypes: ["notebook"],
      },
      run: runNoteSearch,
    },
    recent: {
      title: "Recent notes",
      description: "Your most recently changed notes, newest first, with their notebooks. At most 5.",
      input: RecentNotesInputSchema,
      data: RecentNotesDataSchema,
      openWorld: false,
      widget: { sizes: ["medium", "large"], defaultSize: "medium", suggest: true },
      run: runRecentNotes,
    },
    "notebook.list": {
      title: "List notebooks",
      description:
        "Normal entry for notebook-scoped work. List accessible notebooks with effective permission; use returned notebooks.notebook refs or IDs with notebook.read, note.tree, tag.list, or note.create.",
      input: NotebookListInputSchema,
      data: NotebookListDataSchema,
      openWorld: false,
      run: runNotebookList,
    },
    "notebook.browse": {
      title: "Choose a notebook",
      description:
        "Compact notebook selection with effective permission and homepage. Use minimumPermission write before creating notes. Use returned ref.id with note.children or note.create; notebook.read is only needed for administrative details.",
      input: NotebookListInputSchema,
      data: NotebookBrowseDataSchema,
      openWorld: false,
      run: runNotebookBrowse,
    },
    "notebook.read": {
      title: "Read notebook",
      description: "Read one notebooks.notebook ref returned by notebook.list or notebook.search, including its homepage note ID.",
      input: NotebookReadInputSchema,
      data: NotebookDataSchema,
      openWorld: false,
      run: runNotebookRead,
    },
    "note.tree": {
      title: "List note tree",
      description:
        "Browse the hierarchy of one known notebook without loading Markdown. Get notebookId from notebook.list or notebook.search; use returned notebooks.note refs with note.read. Each response returns at most 100 entries even for a larger requested limit; follow page.nextCursor for the rest. Prefer note.children to choose a local parent.",
      input: NoteTreeInputSchema,
      data: NoteTreeDataSchema,
      openWorld: false,
      run: runNoteTree,
    },
    "note.children": {
      title: "Browse child notes",
      description:
        "Browse immediate children without loading the whole tree. Omit parentId for roots; otherwise use a note from the same notebook. Follow page.nextCursor, open a child with note.read, or use its ID as note.create parentId.",
      input: NoteChildrenInputSchema,
      data: NoteTreeDataSchema,
      openWorld: false,
      run: (input, context) => runNoteTree(input, context, true),
    },
    "note.read": {
      title: "Read note",
      description:
        "Read one notebooks.note ref returned by note.search, note.tree, note.links, or tag.notes as a bounded Markdown window with hashes, tags, and named-block summaries. contentComplete means the entire source is present. Follow nextContentOffset while verifying contentHash is unchanged. Never replace a whole note with a partial window; prefer structural edits with ifContentHash.",
      input: NoteReadInputSchema,
      data: NoteDetailDataSchema,
      openWorld: false,
      run: runNoteRead,
    },
    "note.links": {
      title: "List note links and backlinks",
      description:
        "List incoming or outgoing links after one note is known. Get noteId from a notebooks.note ref; inaccessible targets are omitted and returned note refs can be opened with note.read.",
      input: NoteLinksInputSchema,
      data: NoteLinksDataSchema,
      openWorld: false,
      run: runNoteLinks,
    },
    "note.rows": {
      title: "Read the rows of a database",
      description:
        "Read the notes below one note, at any depth, with the values of their properties, as its database shows them in a table. Follow page.nextCursor for more rows. Change a value with set-property of note.edit on the note of the row.",
      input: NoteRowsInputSchema,
      data: NoteRowsDataSchema,
      openWorld: false,
      run: runNoteRows,
    },
    "comment.list": {
      title: "List page discussion",
      description:
        "List complete Markdown comments for one known note, newest first. A response may contain fewer than limit to fit the transport budget; always follow page.nextCursor. Prefer comment.browse to select comments before reading full bodies.",
      input: CommentListInputSchema,
      data: CommentListDataSchema,
      openWorld: false,
      run: runCommentList,
    },
    "comment.browse": {
      title: "Browse page discussion previews",
      description:
        "Select discussion context using short previews, newest first. Follow page.nextCursor; read the full text of any previewTruncated item with comment.read using ref.id.",
      input: CommentListInputSchema,
      data: CommentBrowseDataSchema,
      openWorld: false,
      run: runCommentBrowse,
    },
    "comment.read": {
      title: "Read page discussion post",
      description: "Read one notebooks.comment ref returned by comment.list after checking access to its parent note.",
      input: CommentReadInputSchema,
      data: CommentDataSchema,
      openWorld: false,
      run: runCommentRead,
    },
    "template.list": {
      title: "List page templates",
      description:
        "List the page templates of one known notebook: its own ones by name, then the built-in ones. Use a returned id as templateId with note.create.",
      input: PageTemplateListInputSchema,
      data: PageTemplateListDataSchema,
      openWorld: false,
      run: runPageTemplateList,
    },
    "tag.list": {
      title: "List notebook tags",
      description:
        "List tags and note counts in one known notebook. Get notebookId from notebook.list or notebook.search; use a returned tag value with tag.notes.",
      input: TagListInputSchema,
      data: TagListDataSchema,
      openWorld: false,
      run: runTagList,
    },
    "tag.notes": {
      title: "List notes by tag",
      description:
        "List notes carrying one tag in a known notebook. Get notebookId from notebook.list and tag from tag.list; use returned notebooks.note refs with note.read.",
      input: TagNotesInputSchema,
      data: TagNotesDataSchema,
      openWorld: false,
      run: runTagNotes,
    },
  },
  actions: {
    ...annotationActions,
    "comment.update": {
      target: "notebook",
      title: "Edit page discussion post",
      description: "Replace the current user's own comment within ten minutes of creation. Requires write access to the notebook.",
      input: CommentUpdateInputSchema,
      data: CommentDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        const resolved = await requireMutableComment(input.commentId, context);
        if (!resolved.ok) return resolved;
        return ok({
          message: t.commentUpdateReview({ title: resolved.data.note.title }),
          details: [{ label: t.comment, value: input.content, display: "block" as const }],
          links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
        });
      },
      run: runCommentUpdate,
    },
    "comment.delete": {
      target: "notebook",
      title: "Delete page discussion post",
      description: "Delete the current user's own comment within ten minutes of creation. Requires write access to the notebook.",
      input: CommentDeleteInputSchema,
      data: CommentDeleteDataSchema,
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        const resolved = await requireMutableComment(input.commentId, context);
        if (!resolved.ok) return resolved;
        return ok({
          message: t.commentDeleteReview({ title: resolved.data.note.title }),
          details: [{ label: t.comment, value: resolved.data.comment.content, display: "block" as const }],
          links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
        });
      },
      run: runCommentDelete,
    },
    "comment.create": {
      target: "notebook",
      title: "Add page discussion post",
      description: "Add Markdown discussion context to one writable note as the current user.",
      input: CommentCreateInputSchema,
      data: CommentDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      policy: { silent: "shared" },
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        if (!context.user) return fail(err.forbidden(t.userRequired));
        const resolved = await requireNoteByShortId(input.noteId, context, "write");
        if (!resolved.ok) return resolved;
        return ok(
          notebookAutomationReview("comment.create", context.locale, {
            title: resolved.data.note.title,
            details: [{ label: t.note, value: resolved.data.note.title }],
            markdown: input.content,
            links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
            scope: notebookApprovalScope(resolved.data.notebook),
          }),
        );
      },
      run: runCommentCreate,
    },
    "note.create": {
      target: "notebook",
      title: "Create note",
      description:
        "Create one Markdown note in an explicitly selected writable notebook, from content or from a templateId returned by template.list.",
      input: NoteCreateInputSchema,
      data: NoteSummaryDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      policy: { silent: "shared", chat: "automatic" },
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        const access = await requireNotebookByShortId(context.target?.id ?? "", context, "write");
        if (!access.ok) return access;
        let parentTitle = t.notebookRoot;
        if (input.parentId) {
          const parent = await requireNoteByShortId(input.parentId, context, "write", access.data.permissions);
          if (!parent.ok || parent.data.note.notebookId !== access.data.notebook.id) return capabilityNotFound(t.parentNotFound);
          parentTitle = parent.data.note.title;
        }
        const template = input.templateId
          ? await draftPageTemplate(access.data.notebook.id, input.templateId, access.data.permissions, context)
          : null;
        if (template && !template.ok) return template;
        const content = template?.data.contentMd ?? input.content ?? "";
        return ok(
          notebookAutomationReview("note.create", context.locale, {
            title: access.data.notebook.name,
            details: [
              { label: t.notebook, value: access.data.notebook.name },
              { label: t.parent, value: parentTitle },
              ...(input.position === undefined ? [] : [{ label: t.position, value: String(input.position) }]),
              ...(template ? [{ label: t.pageTemplate, value: template.data.name }] : []),
            ],
            // The saved review includes the complete text, including content from a template.
            markdown: content,
            links: [{ rel: "open" as const, href: notebookHref(access.data.notebook) }],
            scope: notebookApprovalScope(access.data.notebook),
            // A template adds text nobody wrote in the chat, so the person sees it first, as with a Space's templates.
            ...(template ? { ask: "app_asks" as const } : {}),
          }),
        );
      },
      run: runNoteCreate,
    },
    "note.edit": {
      target: "notebook",
      title: "Edit note",
      description: "Apply conflict-aware structural Markdown edits through the collaborative note service.",
      input: NoteEditInputSchema,
      data: NoteEditDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        const resolved = await requireNoteByShortId(input.noteId, context, "write");
        if (!resolved.ok) return resolved;
        return ok({
          message: t.editReview({ title: resolved.data.note.title }),
          details: input.operations.map((operation: NoteEditOperation, index: number) =>
            noteEditOperationDetails(operation, index, context.locale),
          ),
          links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
          approvalScope: notebookApprovalScope(resolved.data.notebook),
        });
      },
      run: runNoteEdit,
    },
    "note.move": {
      target: "notebook",
      title: "Move note",
      description:
        "Move a note to another parent and/or place it among its siblings; placing switches that level to a hand order that the sidebar and Book follow.",
      input: NoteMoveInputSchema,
      data: NoteSummaryDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: async (input, context) => {
        const { t } = notebookCapabilityMessages.resolve(context.locale ? [context.locale] : []);
        const resolved = await requireNoteByShortId(input.noteId, context, "write");
        if (!resolved.ok) return resolved;
        const target = await resolveMoveTarget(input, resolved.data.note, context, resolved.data.permissions);
        if (!target.ok) return target;
        const parentTitle = target.data.parentTitle ?? t.notebookRoot;
        const placement = input.before
          ? t.beforeNote({ title: target.data.anchorTitle! })
          : input.after
            ? t.afterNote({ title: target.data.anchorTitle! })
            : input.position === undefined
              ? undefined
              : String(input.position);
        return ok({
          message: t.moveReview({ title: resolved.data.note.title, parent: parentTitle }),
          details: [
            { label: t.note, value: resolved.data.note.title },
            { label: t.newParent, value: parentTitle },
            ...(placement === undefined ? [] : [{ label: t.newPosition, value: placement }]),
          ],
          links: [{ rel: "open" as const, href: noteHref(resolved.data.notebook, resolved.data.note) }],
          approvalScope: notebookApprovalScope(resolved.data.notebook),
        });
      },
      run: runNoteMove,
    },
  },
});

import { listNotebookManagers } from "./service/manager-recipients";
