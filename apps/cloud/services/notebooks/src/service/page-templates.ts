import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { isUniqueViolation, toPgTextArray } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { publishNoteCreated } from "../app-events";
import { coverOf, type NoteLook, parseNoteIcon } from "../lib/note-appearance";
import { deriveNoteTitle, withNoteTitle } from "../lib/note-title";
import {
  isBuiltInPageTemplateId,
  normalizePageTemplateName,
  PAGE_TEMPLATE_LIMIT,
  PAGE_TEMPLATE_MAX_LENGTH,
  type PageTemplatePlaceholders,
  type PageTemplateSummary,
  renderedPageTemplateLength,
  renderPageTemplate,
} from "../lib/page-templates";
import type { NotebookPermissions } from "../permissions";
import { builtInPageTemplates, findBuiltInPageTemplate, localizedBuiltInPageTemplate } from "../templates/pages";
import * as activity from "./activity";
import { type FileCopies, makeCopies, planCopies } from "./attachments";
import { liveNotes, openNotes } from "./live-notes";
import { notebookServiceMessages } from "./messages";
import * as notes from "./notes";
import { invalidated, noteCreated, noteDeleted, noteUpdated, workspaceTransaction } from "./workspace-events";

// ==========================
// Page templates of one notebook. The notebook owns them: reading the notebook lists them, writing it makes pages from
// them and saves, renames, changes and deletes them. Callers share their notebook permission context; every rule below
// runs here, so the API, SSR, the CLI and capabilities enforce the same thing.
//
// A template is a note with a mark (`notes.is_template`), edited like any note. Templates from before that are rows of
// `page_templates` with a name and a text. Both stand in one list and make notes the same way.
// ==========================

type Actor = activity.NotebookActivityIdentity;

type DbPageTemplate = {
  short_id: string;
  name: string;
  content_md: string;
  updated_at: Date;
};

type DbNoteTemplate = {
  id: string;
  short_id: string;
  title: string;
  icon: string | null;
  cover_kind: string | null;
  cover_value: string | null;
  updated_at: Date;
  target_id: string | null;
  target_short_id: string | null;
  target_title: string | null;
};

const NAME_INDEX = "idx_page_templates_notebook_name";

const messages = (locale?: string) => notebookServiceMessages.resolve(locale ? [locale] : []).t;

const storedSummary = (row: Pick<DbPageTemplate, "short_id" | "name" | "updated_at">): PageTemplateSummary => ({
  id: row.short_id,
  name: row.name,
  description: null,
  icon: "ti ti-template",
  builtIn: false,
  updatedAt: row.updated_at.toISOString(),
  isNote: false,
  target: null,
});

const noteSummary = (row: DbNoteTemplate): PageTemplateSummary => {
  const symbol = parseNoteIcon(row.icon);
  return {
    id: row.short_id,
    name: row.title,
    description: null,
    // A list shows signs, so an emoji stands only on the template itself.
    icon: symbol?.kind === "sign" ? `ti ti-${symbol.name}` : "ti ti-template",
    builtIn: false,
    updatedAt: row.updated_at.toISOString(),
    isNote: true,
    target: row.target_short_id ? { id: row.target_short_id, title: row.target_title ?? "" } : null,
  };
};

const builtInSummaries = (locale?: string): PageTemplateSummary[] =>
  builtInPageTemplates.map((template) => {
    const localized = localizedBuiltInPageTemplate(template, locale);
    return {
      id: template.id,
      name: localized.name,
      description: localized.description,
      icon: template.icon,
      builtIn: true,
      updatedAt: null,
      isNote: false,
      target: null,
    };
  });

const notFound = (locale?: string) => fail({ code: "NOT_FOUND", message: messages(locale).pageTemplateNotFound, status: 404 });

/** The templates of a notebook that are notes. A target in the trash counts as none until it is restored. */
const noteTemplates = (notebookId: string, templateId?: string, db: typeof sql | TransactionSQL = sql) => db<DbNoteTemplate[]>`
  SELECT n.id, n.short_id, n.title, n.icon, n.cover_kind, n.cover_value, n.updated_at,
    target.id AS target_id, target.short_id AS target_short_id, target.title AS target_title
  FROM ${openNotes()} n
  LEFT JOIN ${liveNotes()} target ON target.id = n.template_target_id AND target.notebook_id = n.notebook_id
  WHERE n.is_template AND n.notebook_id = ${notebookId}::uuid AND (${templateId ?? null}::text IS NULL OR n.short_id = ${templateId ?? null})
  ORDER BY lower(n.title), n.short_id
  LIMIT ${PAGE_TEMPLATE_LIMIT}`;

const byName = (a: PageTemplateSummary, b: PageTemplateSummary) => {
  const [left, right] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : 1;
};

/** The notebook's own templates by name, then the built-in ones. */
export const list = async (params: {
  notebookId: string;
  permissions: NotebookPermissions;
  locale?: string;
}): Promise<Result<PageTemplateSummary[]>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "read", err.forbidden(messages(params.locale).pageTemplateForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "read");
  const [stored, own] = await Promise.all([
    sql<DbPageTemplate[]>`
      SELECT short_id, name, updated_at
      FROM notebooks.page_templates
      WHERE notebook_id = ${notebookId}::uuid
      ORDER BY lower(name), short_id
      LIMIT ${PAGE_TEMPLATE_LIMIT}`,
    noteTemplates(notebookId),
  ]);
  return ok([
    ...[...stored.map(storedSummary), ...own.map(noteSummary)].sort(byName).slice(0, PAGE_TEMPLATE_LIMIT),
    ...builtInSummaries(params.locale),
  ]);
};

/** What the page of a template shows about it, or null where the note is none. Call only for people who may write. */
export const get = async (params: { notebookId: string; templateId: string }): Promise<PageTemplateSummary | null> => {
  const [row] = await noteTemplates(params.notebookId, params.templateId);
  return row ? noteSummary(row) : null;
};

const findStored = async (notebookId: string, templateId: string): Promise<DbPageTemplate | null> => {
  const [row] = await sql<DbPageTemplate[]>`
    SELECT short_id, name, content_md, updated_at
    FROM notebooks.page_templates
    WHERE notebook_id = ${notebookId}::uuid AND short_id = ${templateId}
  `;
  return row ?? null;
};

const admit = async (params: { notebookId: string; permissions: NotebookPermissions; locale?: string }): Promise<Result<string>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(messages(params.locale).pageTemplateForbidden));
  return allowed.ok ? ok(authorizedId(allowed.data, rule, "write")) : allowed;
};

type Source = {
  name: string;
  contentMd: string;
  look?: NoteLook;
  note?: { targetId: string | null; target: PageTemplateSummary["target"] };
};

/** A template's text as it is now, also words that were typed a moment ago. */
const readSource = async (notebookId: string, templateId: string, locale?: string): Promise<Source | null> => {
  if (isBuiltInPageTemplateId(templateId)) {
    const builtIn = findBuiltInPageTemplate(templateId);
    if (!builtIn) return null;
    const { name, content } = localizedBuiltInPageTemplate(builtIn, locale);
    return { name, contentMd: content };
  }
  const [row] = await noteTemplates(notebookId, templateId);
  if (!row) {
    const stored = await findStored(notebookId, templateId);
    return stored && { name: stored.name, contentMd: stored.content_md };
  }
  const note = await notes.getCurrentWithContent({ id: row.id });
  return (
    note && {
      name: row.title,
      contentMd: note.contentMd ?? "",
      look: { icon: row.icon, cover: coverOf(row.cover_kind, row.cover_value) },
      note: { targetId: row.target_id, target: noteSummary(row).target },
    }
  );
};

type UseTemplate = {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  placeholders: PageTemplatePlaceholders;
  locale?: string;
};

const fill = async (params: UseTemplate): Promise<Result<Source & { notebookId: string }>> => {
  const allowed = await admit(params);
  if (!allowed.ok) return allowed;
  const source = await readSource(allowed.data, params.templateId, params.locale);
  if (!source) return notFound(params.locale);
  // Filled-in placeholders may grow the text; the page it becomes keeps the page limit.
  if (renderedPageTemplateLength(source.contentMd, params.placeholders) > PAGE_TEMPLATE_MAX_LENGTH)
    return fail(err.badInput(messages(params.locale).pageTemplateTooLarge));
  return ok({ ...source, notebookId: allowed.data, contentMd: renderPageTemplate(source.contentMd, params.placeholders) });
};

/**
 * The Markdown a new page starts from, with its placeholders filled in, and the note it goes below. It changes nothing:
 * the files it names are the template's own. Making a page needs write access; a template of another notebook is not
 * found here.
 */
export const draft = async (
  params: UseTemplate,
): Promise<Result<{ name: string; contentMd: string; look: NoteLook; target: PageTemplateSummary["target"] }>> => {
  const filled = await fill(params);
  return filled.ok
    ? ok({
        name: filled.data.name,
        contentMd: filled.data.contentMd,
        look: filled.data.look ?? { icon: null, cover: null },
        target: filled.data.note?.target ?? null,
      })
    : filled;
};

const lockTemplateNotebook = async (
  tx: TransactionSQL,
  permissions: NotebookPermissions,
  target: string,
  locale?: string,
): Promise<Result<string>> => {
  const { rule } = permissions;
  // Serialize changes and recheck the grant after waiting. The tree comes first, as in every change that takes both, and
  // words typed in the notebook meanwhile are still saved.
  await notes.lockTree(tx, target);
  await tx`SELECT id FROM notebooks.notebooks WHERE id = ${target}::uuid FOR NO KEY UPDATE`;
  const current = await permissions.forExecutor(tx).require(rule, target, "write", err.forbidden(messages(locale).pageTemplateForbidden));
  return current.ok ? ok(authorizedId(current.data, rule, "write")) : current;
};

/** The step that makes the note's own files in the transaction that makes the note, for somebody who still may. */
const copyStep =
  (params: { notebookId: string; permissions: NotebookPermissions; userId: string | null; ids: FileCopies["ids"] }) =>
  async (tx: TransactionSQL) => {
    const { rule } = params.permissions;
    const current = await params.permissions.forExecutor(tx).require(rule, params.notebookId, "write");
    if (!current.ok) return { ok: false as const, error: "Access denied", status: 403 as const };
    await makeCopies(tx, { notebookId: authorizedId(current.data, rule, "write"), ids: params.ids, userId: params.userId });
    return null;
  };

/**
 * All that a new note takes from a template, for `notes.create` and `createAtPath`: the filled-in text, symbol and
 * cover, the note it goes below, and its own copies of the template's files. Text, look and files commit together with
 * the note, so nothing half made stays.
 */
export const prepareNote = async (
  params: UseTemplate & { creatorId: string | null },
): Promise<Result<{ contentMd: string; targetId: string | null; from: Pick<Parameters<typeof notes.create>[0], "look" | "before"> }>> => {
  const filled = await fill(params);
  if (!filled.ok) return filled;
  const { notebookId, contentMd, look = { icon: null, cover: null }, note } = filled.data;
  if (!note) return ok({ contentMd, targetId: null, from: {} });
  const copies = await planCopies({ notebookId, contentMd, look });
  return ok({
    contentMd: copies.contentMd,
    targetId: note.targetId,
    from: {
      look: copies.look,
      before: copyStep({ notebookId, permissions: params.permissions, userId: params.creatorId, ids: copies.ids }),
    },
  });
};

/** A page's current text and look; the page must belong to the template's notebook, so its links and files keep working. */
const pageSource = async (notebookId: string, noteId: string, locale?: string) => {
  const t = messages(locale);
  const note = await notes.getCurrentWithContent({ id: noteId });
  if (!note || note.isTemplate || note.notebookId !== notebookId)
    return fail({ code: "NOT_FOUND", message: t.pageTemplateSourceNotFound, status: 404 });
  const contentMd = note.contentMd ?? "";
  if (contentMd.length > PAGE_TEMPLATE_MAX_LENGTH) return fail(err.badInput(t.pageTemplateTooLarge));
  return ok({ contentMd, look: { icon: note.icon ?? null, cover: note.cover ?? null }, parentId: note.parentId });
};

/** Whether another own template has this name, ignoring case. */
const nameTaken = async (tx: TransactionSQL, notebookId: string, name: string, except?: string): Promise<boolean> =>
  (
    await tx`
      SELECT 1 FROM notebooks.page_templates
        WHERE notebook_id = ${notebookId}::uuid AND lower(name) = lower(${name}) AND short_id <> ${except ?? ""}
      UNION ALL
      SELECT 1 FROM ${openNotes()} n
        WHERE n.is_template AND n.notebook_id = ${notebookId}::uuid AND lower(n.title) = lower(${name}) AND n.short_id <> ${except ?? ""}
      LIMIT 1`
  ).length > 0;

/** An error of a template rule inside `notes.create`, whose own failures carry no code. */
type Refusal = { error: Extract<Result<never>, { ok: false }> | null };

/**
 * Saves a copy of a page of the notebook as a new template: its text, symbol, cover and files. New notes from it go
 * below the note the page stands below. With `name` the template's title becomes that name, which must be free;
 * without it the template keeps the page's title.
 */
export const create = async (params: {
  notebookId: string;
  permissions: NotebookPermissions;
  name?: string;
  noteId: string;
  createdBy: string | null;
  actor?: Actor;
  locale?: string;
}): Promise<Result<PageTemplateSummary>> => {
  const t = messages(params.locale);
  const allowed = await admit(params);
  if (!allowed.ok) return allowed;
  const notebookId = allowed.data;
  const name = params.name === undefined ? undefined : normalizePageTemplateName(params.name);
  if (name === null) return fail(err.badInput(t.pageTemplateNameInvalid));
  const source = await pageSource(notebookId, params.noteId, params.locale);
  if (!source.ok) return source;
  const copies = await planCopies({
    notebookId,
    contentMd: name === undefined ? source.data.contentMd : withNoteTitle(source.data.contentMd, name),
    look: source.data.look,
  });
  if (copies.contentMd.length > PAGE_TEMPLATE_MAX_LENGTH) return fail(err.badInput(t.pageTemplateTooLarge));
  const refusal: Refusal = { error: null };
  const refuse = (error: Extract<Result<never>, { ok: false }>) => {
    refusal.error = error;
    return { ok: false as const, error: error.error.message, status: 409 as const };
  };
  const created = await notes.create({
    data: { notebookId, contentMd: copies.contentMd },
    creatorId: params.createdBy,
    actor: params.actor,
    locale: params.locale,
    exactContent: true,
    look: copies.look,
    template: { targetId: source.data.parentId },
    before: async (tx) => {
      const current = await lockTemplateNotebook(tx, params.permissions, notebookId, params.locale);
      if (!current.ok) return refuse(current);
      const [count] = await tx<{ count: number }[]>`
        SELECT (SELECT COUNT(*) FROM notebooks.page_templates WHERE notebook_id = ${notebookId}::uuid)::int
          + (SELECT COUNT(*) FROM ${openNotes()} n WHERE n.is_template AND n.notebook_id = ${notebookId}::uuid)::int AS count`;
      if ((count?.count ?? 0) >= PAGE_TEMPLATE_LIMIT)
        return refuse(fail(err.conflict(t.pageTemplateLimit({ count: PAGE_TEMPLATE_LIMIT }))));
      if (name !== undefined && (await nameTaken(tx, notebookId, name)))
        return refuse(fail(err.conflict(t.pageTemplateNameTaken({ name }))));
      await makeCopies(tx, { notebookId, ids: copies.ids, userId: params.createdBy });
      return null;
    },
  });
  if (refusal.error) return refusal.error;
  const summary = created.ok ? await get({ notebookId, templateId: created.data.shortId }) : null;
  return summary ? ok(summary) : fail(err.internal(t.pageTemplateSaveFailed));
};

type ChangeTemplate = {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  /** The person or service account that makes the change, as in `notes.editContent`. */
  actor?: { kind: "user" | "service_account"; id: string };
  createdBy?: string | null;
  locale?: string;
};

/** Replaces the text of a template that is a note, as one change people who have it open see like any typing. */
const replaceText = async (params: ChangeTemplate, id: string, change: (text: string) => string): Promise<Result<void>> => {
  const t = messages(params.locale);
  const edited = await notes.noteDocuments.edit(
    id,
    { actor: params.actor ?? null, context: { createdBy: params.createdBy ?? null } },
    (current) => change(current.text),
  );
  if (edited.status === "notFound") return notFound(params.locale);
  if (edited.status === "unchanged" || (edited.status === "edited" && edited.saved.ok)) return ok();
  return fail(err.internal(t.pageTemplateSaveFailed));
};

const updateNote = async (
  params: ChangeTemplate & { name?: string; noteId?: string; targetId?: string | null },
  template: DbNoteTemplate,
  notebookId: string,
): Promise<Result<void>> => {
  const t = messages(params.locale);
  const { name } = params;
  const source = params.noteId === undefined ? undefined : await pageSource(notebookId, params.noteId, params.locale);
  if (source && !source.ok) return source;
  const copies = source && (await planCopies({ notebookId, ...source.data }));
  const prepared = await workspaceTransaction(async (tx): Promise<Result<void>> => {
    const current = await lockTemplateNotebook(tx, params.permissions, notebookId, params.locale);
    if (!current.ok) return current;
    if (name !== undefined && (await nameTaken(tx, notebookId, name, template.short_id)))
      return fail(err.conflict(t.pageTemplateNameTaken({ name })));
    if (params.targetId) {
      const [target] =
        await tx`SELECT 1 FROM ${liveNotes()} n WHERE n.id = ${params.targetId}::uuid AND n.notebook_id = ${notebookId}::uuid`;
      if (!target) return fail({ code: "NOT_FOUND", message: t.pageTemplateTargetNotFound, status: 404 });
    }
    if (copies) await makeCopies(tx, { notebookId, ids: copies.ids, userId: params.createdBy ?? null });
    const changed = await tx<{ id: string }[]>`
      UPDATE notebooks.notes SET
        template_target_id = CASE WHEN ${params.targetId !== undefined} THEN ${params.targetId ?? null}::uuid ELSE template_target_id END,
        icon = CASE WHEN ${copies !== undefined} THEN ${copies?.look.icon ?? null}::text ELSE icon END,
        cover_kind = CASE WHEN ${copies !== undefined} THEN ${copies?.look.cover?.kind ?? null}::text ELSE cover_kind END,
        cover_value = CASE WHEN ${copies !== undefined} THEN ${copies?.look.cover?.value ?? null}::text ELSE cover_value END
      WHERE id = ${template.id}::uuid AND is_template AND trashed_at IS NULL
      RETURNING id`;
    if (changed.length === 0) return notFound(params.locale);
    if (copies) await noteUpdated({ id: template.id, shortId: template.short_id, notebookId, appearance: true }, tx);
    await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
    return ok();
  });
  if (!prepared.ok || (name === undefined && !copies)) return prepared;
  // A replaced template keeps its name, like one from before.
  return replaceText(params, template.id, (text) => withNoteTitle(copies ? copies.contentMd : text, name ?? deriveNoteTitle(text)));
};

/**
 * Renames an own template, replaces its content with a page's current text, or sets the note its new notes go below
 * (`targetId`, null for the top level). Built-in templates stay as they are.
 */
export const update = async (
  params: ChangeTemplate & { name?: string; noteId?: string; targetId?: string | null },
): Promise<Result<PageTemplateSummary>> => {
  const t = messages(params.locale);
  const allowed = await admit(params);
  if (!allowed.ok) return allowed;
  const target = allowed.data;
  if (isBuiltInPageTemplateId(params.templateId)) {
    return findBuiltInPageTemplate(params.templateId) ? fail(err.badInput(t.pageTemplateBuiltIn)) : notFound(params.locale);
  }
  const name = params.name === undefined ? undefined : normalizePageTemplateName(params.name);
  if (name === null) return fail(err.badInput(t.pageTemplateNameInvalid));
  const [own] = await noteTemplates(target, params.templateId);
  if (own) {
    const updated = await updateNote({ ...params, name }, own, target);
    if (!updated.ok) return updated;
    const summary = await get({ notebookId: target, templateId: params.templateId });
    return summary ? ok(summary) : notFound(params.locale);
  }
  if (params.targetId !== undefined)
    return (await findStored(target, params.templateId)) ? fail(err.badInput(t.pageTemplateNoTarget)) : notFound(params.locale);
  const source = params.noteId === undefined ? undefined : await pageSource(target, params.noteId, params.locale);
  if (source && !source.ok) return source;
  try {
    return await workspaceTransaction(async (tx): Promise<Result<PageTemplateSummary>> => {
      const current = await lockTemplateNotebook(tx, params.permissions, target, params.locale);
      if (!current.ok) return current;
      const notebookId = current.data;
      if (name !== undefined && (await nameTaken(tx, notebookId, name, params.templateId)))
        return fail(err.conflict(t.pageTemplateNameTaken({ name })));
      const [row] = await tx<DbPageTemplate[]>`
        UPDATE notebooks.page_templates SET
          name = COALESCE(${name ?? null}::text, name),
          content_md = COALESCE(${source?.data.contentMd ?? null}::text, content_md),
          updated_at = now()
        WHERE notebook_id = ${notebookId}::uuid AND short_id = ${params.templateId}
        RETURNING short_id, name, updated_at
      `;
      if (!row) return notFound(params.locale);
      await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
      return ok(storedSummary(row));
    });
  } catch (error) {
    if (isUniqueViolation(error, NAME_INDEX)) return fail(err.conflict(t.pageTemplateNameTaken({ name: name ?? "" })));
    throw error;
  }
};

/** The files that only this template shows. They were copied for it, so they go with it. */
const ownFiles = (tx: TransactionSQL, notebookId: string, id: string) => tx<{ short_id: string }[]>`
  SELECT a.short_id FROM notebooks.attachments a
  WHERE a.notebook_id = ${notebookId}::uuid
    AND (EXISTS (SELECT 1 FROM notebooks.note_attachments used WHERE used.attachment_id = a.id AND used.note_id = ${id}::uuid)
      OR EXISTS (SELECT 1 FROM ${openNotes()} n WHERE n.id = ${id}::uuid AND n.cover_kind = 'image' AND n.cover_value = a.short_id))
    AND NOT EXISTS (SELECT 1 FROM notebooks.note_attachments used WHERE used.attachment_id = a.id AND used.note_id <> ${id}::uuid)
    AND NOT EXISTS (
      SELECT 1 FROM notebooks.notes n
      WHERE n.notebook_id = a.notebook_id AND n.id <> ${id}::uuid AND n.cover_kind = 'image' AND n.cover_value = a.short_id)`;

/** Deletes an own template for good, with the files only it shows; pages made from it stay as they are. */
export const remove = async (params: {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  locale?: string;
}): Promise<Result<void>> => {
  const allowed = await admit(params);
  if (!allowed.ok) return allowed;
  const target = allowed.data;
  if (isBuiltInPageTemplateId(params.templateId)) {
    return findBuiltInPageTemplate(params.templateId)
      ? fail(err.badInput(messages(params.locale).pageTemplateBuiltIn))
      : notFound(params.locale);
  }
  return workspaceTransaction(async (tx): Promise<Result<void>> => {
    const current = await lockTemplateNotebook(tx, params.permissions, target, params.locale);
    if (!current.ok) return current;
    const notebookId = current.data;
    const [own] = await noteTemplates(notebookId, params.templateId, tx);
    if (own) {
      const files = await ownFiles(tx, notebookId, own.id);
      const deleted = await tx`DELETE FROM notebooks.notes WHERE id = ${own.id}::uuid AND is_template`;
      if (deleted.count === 0) return notFound(params.locale);
      if (files.length > 0)
        await tx`DELETE FROM notebooks.attachments
          WHERE notebook_id = ${notebookId}::uuid AND short_id = ANY(${toPgTextArray(files.map((file) => file.short_id))}::text[])`;
      await noteDeleted({ notebookId, noteId: own.id, shortId: own.short_id }, tx);
    } else {
      const deleted = await tx`
        DELETE FROM notebooks.page_templates
        WHERE notebook_id = ${notebookId}::uuid AND short_id = ${params.templateId}
      `;
      if (deleted.count === 0) return notFound(params.locale);
    }
    await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
    return ok(undefined);
  });
};

/**
 * Turns a template that is a note into a normal note: it joins the end of the level its new notes went to, with its
 * text, files, versions and comments.
 */
export const turnIntoNote = async (params: {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  actor: Actor;
  locale?: string;
}): Promise<Result<{ id: string }>> => {
  const allowed = await admit(params);
  if (!allowed.ok) return allowed;
  return workspaceTransaction(async (tx): Promise<Result<{ id: string }>> => {
    const current = await lockTemplateNotebook(tx, params.permissions, allowed.data, params.locale);
    if (!current.ok) return current;
    const notebookId = current.data;
    const [template] = await noteTemplates(notebookId, params.templateId, tx);
    if (!template) return notFound(params.locale);
    const position = await notes.appendPosition(tx, notebookId, template.target_id);
    const [note] = await tx<{ id: string; short_id: string; notebook_id: string; created_at: Date }[]>`
      UPDATE notebooks.notes
      SET is_template = false, template_target_id = NULL, parent_id = ${template.target_id}::uuid, position = ${position}::int, updated_at = now()
      WHERE id = ${template.id}::uuid AND is_template
      RETURNING id, short_id, notebook_id, created_at`;
    if (!note) return notFound(params.locale);
    await activity.record({ notebookId, noteId: note.id, actor: params.actor, action: "note.created" }, tx);
    await publishNoteCreated(tx, note);
    await noteCreated({ id: note.id, shortId: note.short_id, notebookId, createdAt: note.created_at.toISOString() }, tx);
    await invalidated({ notebookId, reason: "template", scopes: ["templates", "tree", "tags", "references"] }, tx);
    return ok({ id: note.short_id });
  });
};
