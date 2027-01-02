import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, getLocale, hasPermission, jsonResponse, requiresAuth, respond } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { PROPERTY_KINDS, PROPERTY_LIMIT, PROPERTY_NAME_MAX } from "../lib/note-properties";
import type { NotebookMinimum } from "../permissions";
import { type Notebook, notebooksService } from "../service";
import type { NotebookActivityIdentity } from "../service/activity";
import { notebookApiMessages } from "./messages";
import { notebookV as v } from "./validator";

const KindSchema = z
  .enum(PROPERTY_KINDS)
  .describe(
    "Kind of its values. `percent` stores 12 for 12 %, `date` a day such as 2027-01-15, `person` an account as user:<id>, `tags` a tag as #garden, `link` a note as note://<id> or a web address. `created`, `updated`, `backlinks`, `links`, `files` and `tasks` fill themselves and have no stored value",
  );

export const NotePropertySchema = z.object({
  key: z.string().describe("Fixed key, made from the first name. The notes store their values under it"),
  name: z.string().describe("Name as people see it, unique in the notebook regardless of upper and lower case"),
  kind: KindSchema,
});
const PropertyUsageSchema = z.object({
  notes: z.number().int().describe("Notes with a value in this property"),
  unfit: z.number().int().describe("Notes whose value does not fit the kind that was asked about"),
});

// The service checks the name, so its refusal says what is possible in the caller's language.
const NameSchema = z.string().max(1_000).describe(`1 to ${PROPERTY_NAME_MAX} characters`);
const CreatePropertySchema = z.strictObject({ name: NameSchema, kind: KindSchema });
const ChangePropertySchema = z
  .strictObject({ name: NameSchema.optional(), kind: KindSchema.optional() })
  .refine(({ name, kind }) => name !== undefined || kind !== undefined, "Name at least one of name and kind");
const UsageQuerySchema = z.object({
  kind: KindSchema.optional().describe("Count the values that do not fit this kind; without it, the present kind"),
});

const activityActor = (c: Context<AuthContext>): NotebookActivityIdentity => {
  const actor = c.get("actor");
  return actor.kind === "user" ? { kind: "user", id: actor.user.id } : { kind: "service_account", id: actor.serviceAccount.id };
};

/** Without the right to read the notebook, the answer is the one for a notebook that does not exist. */
const findPropertyNotebook = async (c: Context<AuthContext>, requiredLevel: NotebookMinimum): Promise<Result<Notebook>> => {
  const { t } = notebookApiMessages.resolve([getLocale(c)]);
  const notebook = await notebooksService.notebook.getByShortId({ shortId: c.req.param("id")! });
  const permissions = c.get("notebookPermissions");
  const permission = notebook ? await permissions.context.level(permissions.rule, notebook.id) : "none";
  if (!notebook || !hasPermission(permission, "read")) return fail({ code: "NOT_FOUND", message: t.notebookNotFound, status: 404 });
  if (!hasPermission(permission, requiredLevel)) return fail(err.forbidden(t.accessDenied));
  return ok(notebook);
};

const params = (c: Context<AuthContext>, notebook: Notebook) => ({
  notebookId: notebook.id,
  permissions: c.get("notebookPermissions"),
  locale: getLocale(c),
});

const refusals = {
  403: jsonResponse(ErrorResponseSchema, "You can read the notebook but not change it"),
  404: jsonResponse(ErrorResponseSchema, "Property or notebook not found, or no access to it"),
};

/** What the properties of a notebook's notes are. Mounted after normal API authentication and rate limits. */
export const propertyRoutes = new Hono<AuthContext>()
  .get(
    "/",
    describeRoute({
      tags: ["Notebooks:Properties"],
      summary: "List properties",
      description: `The properties that notes of this notebook can have, at most ${PROPERTY_LIMIT}, in their order. A note stores its values in its text; the note's \`set-property\` edit changes one.`,
      ...requiresAuth,
      responses: { 200: jsonResponse(z.array(NotePropertySchema), "Properties of the notebook"), 404: refusals[404] },
    }),
    async (c) => {
      const notebook = await findPropertyNotebook(c, "read");
      if (!notebook.ok) return respond(c, notebook);
      return respond(c, notebooksService.property.list(params(c, notebook.data)));
    },
  )
  .post(
    "/",
    describeRoute({
      tags: ["Notebooks:Properties"],
      summary: "Create a property",
      description:
        "Adds a property to the notebook. No note changes. A note that still holds a value under the new key, from a property that was deleted, shows it again. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotePropertySchema, "The new property with its key"),
        400: jsonResponse(ErrorResponseSchema, "No usable name or no such kind"),
        ...refusals,
        409: jsonResponse(ErrorResponseSchema, `The name exists already, or the notebook has ${PROPERTY_LIMIT} properties`),
      },
    }),
    v("json", CreatePropertySchema),
    async (c) => {
      const notebook = await findPropertyNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(c, notebooksService.property.create({ ...params(c, notebook.data), ...c.req.valid("json"), actor: activityActor(c) }));
    },
  )
  .get(
    "/:key/usage",
    describeRoute({
      tags: ["Notebooks:Properties"],
      summary: "Count the notes of a property",
      description:
        "How many notes of this notebook have a value in the property, and how many of these values do not fit a kind. Ask before you change the kind or delete the property. Needs write access.",
      ...requiresAuth,
      responses: { 200: jsonResponse(PropertyUsageSchema, "Numbers of notes"), ...refusals },
    }),
    v("query", UsageQuerySchema),
    async (c) => {
      const notebook = await findPropertyNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.property.usage({ ...params(c, notebook.data), key: c.req.param("key")!, kind: c.req.valid("query").kind }),
      );
    },
  )
  .patch(
    "/:key",
    describeRoute({
      tags: ["Notebooks:Properties"],
      summary: "Change a property",
      description:
        "Gives the property another name or kind in every note of the notebook. The key and the values in the notes stay; a value that does not fit the new kind is shown as it is written. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotePropertySchema, "The property after the change"),
        400: jsonResponse(ErrorResponseSchema, "No usable name, no such kind, or nothing to change"),
        ...refusals,
        409: jsonResponse(ErrorResponseSchema, "Another property has this name"),
      },
    }),
    v("json", ChangePropertySchema),
    async (c) => {
      const notebook = await findPropertyNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.property.change({
          ...params(c, notebook.data),
          ...c.req.valid("json"),
          key: c.req.param("key")!,
          actor: activityActor(c),
        }),
      );
    },
  )
  .delete(
    "/:key",
    describeRoute({
      tags: ["Notebooks:Properties"],
      summary: "Delete a property",
      description:
        "Takes the property away from every note of the notebook. The values stay in the text of the notes and show again when a property with the same key is created. Needs write access.",
      ...requiresAuth,
      responses: { 200: jsonResponse(NotePropertySchema, "The deleted property"), ...refusals },
    }),
    async (c) => {
      const notebook = await findPropertyNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.property.remove({ ...params(c, notebook.data), key: c.req.param("key")!, actor: activityActor(c) }),
      );
    },
  );
