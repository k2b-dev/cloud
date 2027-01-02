import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, getDateConfig, getLocale, jsonResponse, requiresAuth, respond } from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { DATABASE_ROWS_MAX } from "../lib/database-block";
import { NOTE_TITLE_MAX_LENGTH } from "../lib/note-title";
import { notebooksService } from "../service";
import { activityActor, findNotebook, NotePropertySchema } from "./properties";
import { notebookV as v } from "./validator";

const RowSchema = z.object({
  id: z.string().describe("ID of the note that is this row"),
  title: z.string(),
  icon: z.string().nullable().describe("Symbol of the note, such as `emoji:📕` or `ti:book`"),
  locked: z.boolean().describe("The note is locked, so its row cannot be changed"),
  values: z
    .array(z.object({ key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }))
    .describe("Values of the note as they are stored, by the key of the property. A property without a value is missing"),
});
const PageSchema = z.object({
  title: z.string().describe("Title of the note whose database this is"),
  properties: z.array(NotePropertySchema).describe("Properties of the notebook; each can be a column"),
  rows: z.array(RowSchema),
  total: z.number().int().describe("All rows that you may see"),
  offset: z.number().int(),
});
const NewRowSchema = z.object({
  row: RowSchema,
  hash: z.string().describe("Hash of the text of the new note; deleting with it works only while the note is unchanged"),
});

const WrittenSchema = z.string().max(10_000);
const TitleSchema = z.string().max(NOTE_TITLE_MAX_LENGTH * 4);
const ChangeSchema = z.union([
  z.strictObject({
    property: z.string().min(1).max(64).describe("Key of a property of the notebook"),
    written: WrittenSchema.describe(
      "The value as it stands in the text of the note, such as `open`, `12.5`, `2027-01-15` or `true`; empty removes it",
    ),
    ifWritten: WrittenSchema.optional().describe("Change only while this is the value; otherwise 409"),
  }),
  z.strictObject({
    title: TitleSchema.refine((title) => title.trim() !== "", "Enter a title"),
    ifTitle: TitleSchema.optional().describe("Change only while this is the title; otherwise 409"),
  }),
]);
const RowsQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(DATABASE_ROWS_MAX).default(DATABASE_ROWS_MAX),
});

const creatorOf = (c: Context<AuthContext>): string | null => {
  const actor = activityActor(c);
  return actor.kind === "user" ? actor.id : null;
};
const asking = (c: Context<AuthContext>, notebookId: string) => ({
  notebookId,
  noteShortId: c.req.param("noteId")!,
  permissions: c.get("notebookPermissions"),
  locale: getLocale(c),
});

const refusals = {
  403: jsonResponse(ErrorResponseSchema, "You can read the notebook but not change it, or the note is locked"),
  404: jsonResponse(ErrorResponseSchema, "Notebook, note or property not found, or no access to it"),
  409: jsonResponse(ErrorResponseSchema, "Somebody has changed it since"),
};

/** The notes below a note as rows. Mounted after normal API authentication and rate limits. */
export const databaseRoutes = new Hono<AuthContext>()
  .get(
    "/",
    describeRoute({
      tags: ["Notebooks:Database"],
      summary: "Read the rows of a note's database",
      description: `The notes below this note, at any depth, with the values of their properties. The oldest come first. At most ${DATABASE_ROWS_MAX} in one answer.`,
      ...requiresAuth,
      responses: { 200: jsonResponse(PageSchema, "Rows, and the properties that can be columns"), 404: refusals[404] },
    }),
    v("query", RowsQuerySchema),
    async (c) => {
      const notebook = await findNotebook(c, "read");
      if (!notebook.ok) return respond(c, notebook);
      return respond(c, notebooksService.database.read({ ...asking(c, notebook.data.id), ...c.req.valid("query") }));
    },
  )
  .post(
    "/rows",
    describeRoute({
      tags: ["Notebooks:Database"],
      summary: "Add a row",
      description: "Creates a note directly below this note, with the title that the notebook gives a new note. Needs write access.",
      ...requiresAuth,
      responses: { 200: jsonResponse(NewRowSchema, "The new row"), 403: refusals[403], 404: refusals[404] },
    }),
    async (c) => {
      const notebook = await findNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.database.createRow({
          ...asking(c, notebook.data.id),
          actor: activityActor(c),
          creatorId: creatorOf(c),
          dateConfig: getDateConfig(c),
        }),
      );
    },
  )
  .patch(
    "/rows/:rowId",
    describeRoute({
      tags: ["Notebooks:Database"],
      summary: "Change a row",
      description:
        "Gives the note of a row another title or another value, through its live text as its editor does. A value that does not fit the kind of the property is kept and marked. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(RowSchema, "The row after the change"),
        400: jsonResponse(ErrorResponseSchema, "Nothing to change, or no title"),
        ...refusals,
      },
    }),
    v("json", ChangeSchema),
    async (c) => {
      const notebook = await findNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.database.changeRow({
          ...asking(c, notebook.data.id),
          actor: activityActor(c),
          createdBy: creatorOf(c),
          rowId: c.req.param("rowId")!,
          change: c.req.valid("json"),
        }),
      );
    },
  )
  .delete(
    "/rows/:rowId",
    describeRoute({
      tags: ["Notebooks:Database"],
      summary: "Take back a new row",
      description:
        "Deletes the note of a row while it still has the text of `hash` and no note below it. Needs the right to delete notes in this notebook.",
      ...requiresAuth,
      responses: { 200: jsonResponse(z.object({ id: z.string() }), "The deleted note"), ...refusals },
    }),
    v("query", z.object({ hash: z.string().min(1).max(100) })),
    async (c) => {
      const notebook = await findNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      const rowId = c.req.param("rowId")!;
      const removed = await notebooksService.database.takeBack({
        ...asking(c, notebook.data.id),
        rowId,
        hash: c.req.valid("query").hash,
      });
      return respond(c, removed.ok ? ok({ id: rowId }) : removed);
    },
  );
