import {
  createPagination,
  ErrorResponseSchema,
  MessageResponseSchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
} from "@k2b/cloud/contracts";
import { type AuthContext, getLocale, hasPermission, jsonResponse, requiresAuth, respond } from "@k2b/cloud/server";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { NOTE_DELETE_ADMIN_ONLY } from "../lib/note-delete-permission";
import { NOTE_TRASHED_WITH_PARENT, TRASH_DAYS } from "../lib/trash";
import { type Notebook, notebooksService } from "../service";
import { notebookApiMessages } from "./messages";
import { ResourceShortIdSchema } from "./public-resources";
import { notebookV as v } from "./validator";

const TrashEntrySchema = z.object({
  id: ResourceShortIdSchema,
  title: z.string(),
  icon: z.string().nullable(),
  subnotes: z.number().int().nonnegative().describe("Notes below it that were deleted with it"),
  deletedAt: z.string(),
  deletedBy: z.string().nullable().describe("Name of the person or agent, if still known"),
  expiresAt: z.string().describe("When the note is deleted for good"),
});

const TrashedNoteSchema = z.object({
  id: ResourceShortIdSchema,
  title: z.string(),
  contentMd: z.string(),
  entry: TrashEntrySchema.describe("The deletion the note belongs to: itself, or the note above it that was deleted"),
  children: z.array(z.object({ id: ResourceShortIdSchema, title: z.string() })).describe("Notes directly below it"),
});

const RestoredNoteSchema = z.object({
  id: ResourceShortIdSchema,
  title: z.string(),
  notes: z.number().int().positive().describe("Restored notes, the note itself included"),
  movedToTop: z.boolean().describe("The note above it is gone or in the trash, so it stands on the top level now"),
});

const messages = (c: Context<AuthContext>) => notebookApiMessages.resolve([getLocale(c)]).t;
const notFound = (message: string) => fail({ code: "NOT_FOUND" as const, message, status: 404 as const });

/** A refused change of the trash in the request's language. */
export const trashFailure = (c: Context<AuthContext>, error: ServiceError) => {
  if (error.code === NOTE_DELETE_ADMIN_ONLY) return fail({ ...error, message: messages(c).noteDeleteAdminOnly });
  if (error.code === NOTE_TRASHED_WITH_PARENT) return fail({ ...error, message: messages(c).noteTrashedWithParent });
  if (error.status === 404) return notFound(messages(c).noteNotFound);
  if (error.status === 403) return fail(err.forbidden(messages(c).accessDenied));
  return fail(error);
};

/**
 * The notebook of a route, for people who may write in it: nobody else sees its trash. Without the right to read the
 * notebook the answer is the one for a notebook that does not exist.
 */
const trashNotebook = async (c: Context<AuthContext>): Promise<Result<Notebook>> => {
  const notebook = await notebooksService.notebook.getByShortId({ shortId: c.req.param("id")! });
  const permissions = c.get("notebookPermissions");
  const permission = notebook ? await permissions.context.level(permissions.rule, notebook.id) : "none";
  if (!notebook || !hasPermission(permission, "read")) return notFound(messages(c).notebookNotFound);
  return hasPermission(permission, "write") ? ok(notebook) : fail(err.forbidden(messages(c).accessDenied));
};

const changeResponses = {
  403: jsonResponse(ErrorResponseSchema, `Access denied, or code \`${NOTE_DELETE_ADMIN_ONLY}\` when only admins may delete notes`),
  404: jsonResponse(ErrorResponseSchema, "Note not in the trash, or no access to the notebook"),
  409: jsonResponse(ErrorResponseSchema, `Code \`${NOTE_TRASHED_WITH_PARENT}\`: the note was deleted with the note above it`),
};

/** The trash of a notebook. Mounted after normal API authentication and rate limits. */
export const trashRoutes = new Hono<AuthContext>()
  .get(
    "/",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List the trash",
      description: `List the deleted notes of a notebook, newest first. A note is deleted for good ${TRASH_DAYS} days after it was deleted. Requires write permission.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(TrashEntrySchema),
            notes: z.number().int().nonnegative().describe("All notes in the trash, including those below the listed ones"),
            pagination: PaginationResponseSchema,
          }),
          "Deleted notes",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found, or no access to it"),
      },
    }),
    v("query", PaginationQuerySchema),
    async (c) => {
      const notebook = await trashNotebook(c);
      if (!notebook.ok) return respond(c, notebook);
      const pagination = parsePagination(c.req.valid("query"));
      const page = await notebooksService.note.trash.list({
        notebookId: notebook.data.id,
        pagination: { limit: pagination.perPage, offset: pagination.offset },
      });
      return respond(c, ok({ data: page.items, notes: page.notes, pagination: createPagination(pagination, page.total) }));
    },
  )
  .get(
    "/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Read a note in the trash",
      description: "Read the text of a deleted note. It cannot be changed until it is restored. Requires write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(TrashedNoteSchema, "Deleted note"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not in the trash, or no access to the notebook"),
      },
    }),
    async (c) => {
      const notebook = await trashNotebook(c);
      if (!notebook.ok) return respond(c, notebook);
      const note = await notebooksService.note.trash.get({ notebookId: notebook.data.id, shortId: c.req.param("noteId")! });
      if (!note) return respond(c, notFound(messages(c).noteNotFound));
      const { internalId: _, ...trashed } = note;
      return respond(c, ok(trashed));
    },
  )
  .post(
    "/:noteId/restore",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Restore a note from the trash",
      description:
        "Put a deleted note and the notes deleted with it back where they stood, or on the top level if the note above is gone or in the trash. Requires the same permission as deleting.",
      ...requiresAuth,
      responses: { 200: jsonResponse(RestoredNoteSchema, "Restored note"), ...changeResponses },
    }),
    async (c) => {
      const notebook = await trashNotebook(c);
      if (!notebook.ok) return respond(c, notebook);
      const restored = await notebooksService.note.trash.restore({
        shortId: c.req.param("noteId")!,
        notebookId: notebook.data.id,
        permissions: c.get("notebookPermissions"),
        locale: getLocale(c),
      });
      return respond(c, restored.ok ? restored : trashFailure(c, restored.error));
    },
  )
  .delete(
    "/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Delete a note in the trash for good",
      description:
        "Delete a note in the trash and the notes deleted with it for good. This cannot be undone. Requires the same permission as deleting.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Note deleted for good"), ...changeResponses },
    }),
    async (c) => {
      const notebook = await trashNotebook(c);
      if (!notebook.ok) return respond(c, notebook);
      const deleted = await notebooksService.note.trash.deleteForGood({
        shortId: c.req.param("noteId")!,
        notebookId: notebook.data.id,
        permissions: c.get("notebookPermissions"),
      });
      if (!deleted.ok) return respond(c, trashFailure(c, deleted.error));
      return respond(c, ok({ message: messages(c).noteDeletedForGood({ count: deleted.data.notes }) }));
    },
  );
