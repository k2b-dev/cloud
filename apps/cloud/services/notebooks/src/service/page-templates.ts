import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { isUniqueViolation } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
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
import { generateUniqueShortId } from "../lib/short-id";
import type { NotebookPermissions } from "../permissions";
import { builtInPageTemplates, findBuiltInPageTemplate, localizedBuiltInPageTemplate } from "../templates/pages";
import { notebookServiceMessages } from "./messages";
import * as notes from "./notes";
import { invalidated, workspaceTransaction } from "./workspace-events";

// ==========================
// Page templates of one notebook. The notebook owns them: reading the notebook lists them, writing it makes pages from
// them and saves, renames and deletes them. Callers share their notebook permission context; every
// rule below runs here, so the API, SSR, the CLI and capabilities enforce the same thing.
// ==========================

type DbPageTemplate = {
  id: string;
  short_id: string;
  notebook_id: string;
  name: string;
  content_md: string;
  updated_at: Date;
};

const NAME_INDEX = "idx_page_templates_notebook_name";

const messages = (locale?: string) => notebookServiceMessages.resolve(locale ? [locale] : []).t;

const summaryOf = (row: Pick<DbPageTemplate, "short_id" | "name" | "updated_at">): PageTemplateSummary => ({
  id: row.short_id,
  name: row.name,
  description: null,
  icon: "ti ti-template",
  builtIn: false,
  updatedAt: row.updated_at.toISOString(),
});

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
    };
  });

const notFound = (locale?: string) => fail({ code: "NOT_FOUND", message: messages(locale).pageTemplateNotFound, status: 404 });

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
  const rows = await sql<DbPageTemplate[]>`
    SELECT short_id, name, updated_at
    FROM notebooks.page_templates
    WHERE notebook_id = ${notebookId}::uuid
    ORDER BY lower(name), short_id
    LIMIT ${PAGE_TEMPLATE_LIMIT}
  `;
  return ok([...rows.map(summaryOf), ...builtInSummaries(params.locale)]);
};

const findOwn = async (notebookId: string, templateId: string): Promise<DbPageTemplate | null> => {
  const [row] = await sql<DbPageTemplate[]>`
    SELECT id, short_id, notebook_id, name, content_md, updated_at
    FROM notebooks.page_templates
    WHERE notebook_id = ${notebookId}::uuid AND short_id = ${templateId}
  `;
  return row ?? null;
};

/**
 * The Markdown a new page starts from, with its placeholders filled in. Making a page needs write access; a template
 * of another notebook is not found here.
 */
export const draft = async (params: {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  placeholders: PageTemplatePlaceholders;
  locale?: string;
}): Promise<Result<{ name: string; contentMd: string }>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(messages(params.locale).pageTemplateForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "write");
  const builtIn = isBuiltInPageTemplateId(params.templateId) ? findBuiltInPageTemplate(params.templateId) : null;
  const own = builtIn || isBuiltInPageTemplateId(params.templateId) ? null : await findOwn(notebookId, params.templateId);
  const source = builtIn ? localizedBuiltInPageTemplate(builtIn, params.locale) : own ? { name: own.name, content: own.content_md } : null;
  if (!source) return notFound(params.locale);
  // Filled-in placeholders may grow the text; the page it becomes keeps the page limit.
  if (renderedPageTemplateLength(source.content, params.placeholders) > PAGE_TEMPLATE_MAX_LENGTH)
    return fail(err.badInput(messages(params.locale).pageTemplateTooLarge));
  return ok({ name: source.name, contentMd: renderPageTemplate(source.content, params.placeholders) });
};

/** A page's current text; the page must belong to the template's notebook, so its links and files keep working. */
const pageContent = async (notebookId: string, noteId: string, locale?: string): Promise<Result<string>> => {
  const t = messages(locale);
  const note = await notes.getCurrentWithContent({ id: noteId });
  if (!note || note.notebookId !== notebookId) return fail({ code: "NOT_FOUND", message: t.pageTemplateSourceNotFound, status: 404 });
  const content = note.contentMd ?? "";
  if (content.length > PAGE_TEMPLATE_MAX_LENGTH) return fail(err.badInput(t.pageTemplateTooLarge));
  return ok(content);
};

const lockTemplateNotebook = async (tx: typeof sql, permissions: NotebookPermissions, target: string, locale?: string) => {
  const { rule } = permissions;
  // Serialize saves and recheck the grant after waiting for the notebook lock.
  await tx`SELECT id FROM notebooks.notebooks WHERE id = ${target}::uuid FOR UPDATE`;
  return permissions.forExecutor(tx).require(rule, target, "write", err.forbidden(messages(locale).pageTemplateForbidden));
};

/** Saves a page of the notebook as a new template. Names are unique per notebook, ignoring case. */
export const create = async ({
  ...params
}: {
  notebookId: string;
  permissions: NotebookPermissions;
  name: string;
  noteId: string;
  createdBy: string | null;
  locale?: string;
}): Promise<Result<PageTemplateSummary>> => {
  const t = messages(params.locale);
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(messages(params.locale).pageTemplateForbidden));
  if (!allowed.ok) return allowed;
  const target = authorizedId(allowed.data, rule, "write");
  const name = normalizePageTemplateName(params.name);
  if (!name) return fail(err.badInput(t.pageTemplateNameInvalid));
  const content = await pageContent(target, params.noteId, params.locale);
  if (!content.ok) return content;
  const shortId = await generateUniqueShortId("page_template");
  try {
    return await workspaceTransaction(async (tx): Promise<Result<PageTemplateSummary>> => {
      const current = await lockTemplateNotebook(tx, params.permissions, target, params.locale);
      if (!current.ok) return current;
      const notebookId = authorizedId(current.data, rule, "write");
      const [count] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM notebooks.page_templates WHERE notebook_id = ${notebookId}::uuid
      `;
      if ((count?.count ?? 0) >= PAGE_TEMPLATE_LIMIT) return fail(err.conflict(t.pageTemplateLimit({ count: PAGE_TEMPLATE_LIMIT })));
      const [row] = await tx<DbPageTemplate[]>`
        INSERT INTO notebooks.page_templates (short_id, notebook_id, name, content_md, created_by)
        VALUES (${shortId}, ${notebookId}::uuid, ${name}, ${content.data}, ${params.createdBy}::uuid)
        RETURNING short_id, name, updated_at
      `;
      if (!row) return fail(err.internal(t.pageTemplateSaveFailed));
      await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
      return ok(summaryOf(row));
    });
  } catch (error) {
    if (isUniqueViolation(error, NAME_INDEX)) return fail(err.conflict(t.pageTemplateNameTaken({ name })));
    throw error;
  }
};

/** Renames an own template, or replaces its content with a page's current text. Built-in templates stay as they are. */
export const update = async ({
  ...params
}: {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  name?: string;
  noteId?: string;
  locale?: string;
}): Promise<Result<PageTemplateSummary>> => {
  const t = messages(params.locale);
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(messages(params.locale).pageTemplateForbidden));
  if (!allowed.ok) return allowed;
  const target = authorizedId(allowed.data, rule, "write");
  if (isBuiltInPageTemplateId(params.templateId)) {
    return findBuiltInPageTemplate(params.templateId) ? fail(err.badInput(t.pageTemplateBuiltIn)) : notFound(params.locale);
  }
  const name = params.name === undefined ? undefined : normalizePageTemplateName(params.name);
  if (name === null) return fail(err.badInput(t.pageTemplateNameInvalid));
  const content = params.noteId === undefined ? undefined : await pageContent(target, params.noteId, params.locale);
  if (content && !content.ok) return content;
  try {
    return await workspaceTransaction(async (tx): Promise<Result<PageTemplateSummary>> => {
      const current = await lockTemplateNotebook(tx, params.permissions, target, params.locale);
      if (!current.ok) return current;
      const notebookId = authorizedId(current.data, rule, "write");
      const [row] = await tx<DbPageTemplate[]>`
        UPDATE notebooks.page_templates SET
          name = COALESCE(${name ?? null}::text, name),
          content_md = COALESCE(${content?.data ?? null}::text, content_md),
          updated_at = now()
        WHERE notebook_id = ${notebookId}::uuid AND short_id = ${params.templateId}
        RETURNING short_id, name, updated_at
      `;
      if (!row) return notFound(params.locale);
      await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
      return ok(summaryOf(row));
    });
  } catch (error) {
    if (isUniqueViolation(error, NAME_INDEX)) return fail(err.conflict(t.pageTemplateNameTaken({ name: name ?? "" })));
    throw error;
  }
};

/** Deletes an own template; pages made from it stay as they are. */
export const remove = async ({
  ...params
}: {
  notebookId: string;
  templateId: string;
  permissions: NotebookPermissions;
  locale?: string;
}): Promise<Result<void>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(messages(params.locale).pageTemplateForbidden));
  if (!allowed.ok) return allowed;
  const target = authorizedId(allowed.data, rule, "write");
  if (isBuiltInPageTemplateId(params.templateId)) {
    return findBuiltInPageTemplate(params.templateId)
      ? fail(err.badInput(messages(params.locale).pageTemplateBuiltIn))
      : notFound(params.locale);
  }
  return workspaceTransaction(async (tx): Promise<Result<void>> => {
    const current = await lockTemplateNotebook(tx, params.permissions, target, params.locale);
    if (!current.ok) return current;
    const notebookId = authorizedId(current.data, rule, "write");
    const deleted = await tx`
      DELETE FROM notebooks.page_templates
      WHERE notebook_id = ${notebookId}::uuid AND short_id = ${params.templateId}
    `;
    if (deleted.count === 0) return notFound(params.locale);
    await invalidated({ notebookId, reason: "template", scopes: ["templates"] }, tx);
    return ok(undefined);
  });
};
