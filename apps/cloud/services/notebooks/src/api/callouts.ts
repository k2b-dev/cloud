import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { type AuthContext, getLocale, hasPermission, jsonResponse, requiresAuth, respond } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { dataColors } from "@k2b/ui/v2";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { CALLOUT_LOOK_LIMIT } from "../lib/callout-looks";
import type { NotebookMinimum } from "../permissions";
import { type Notebook, notebooksService } from "../service";
import type { NotebookActivityIdentity } from "../service/activity";
import { notebookApiMessages } from "./messages";
import { notebookV as v } from "./validator";

export const CalloutLookSchema = z.object({
  kind: z.string().describe("The word in one spelling: small, composed letters. It identifies the look in its notebook"),
  word: z.string().describe("The word as it was first written"),
  icon: z.string().describe("Tabler icon name without `ti-`"),
  color: z.string().describe(`One of ${dataColors.join(", ")}, or a colour code \`#rrggbb\``),
  colorTo: z.string().nullable().describe("Second colour of a gradient, or null"),
  angle: z
    .number()
    .int()
    .nullable()
    .describe("Direction of the gradient in degrees as in CSS: 0 points up, 90 to the right. Null without one"),
  showName: z.boolean().describe("Whether a box without a title shows its word"),
});

// The service checks the values, so every refusal names its reason in the caller's language.
const CalloutLookChangeSchema = z.strictObject({
  icon: z.string().optional().describe("Tabler icon name without `ti-`, such as chef-hat"),
  color: z
    .string()
    .optional()
    .describe(`One of ${dataColors.join(", ")}, or a colour code \`#rrggbb\`; stored as chosen`),
  colorTo: z.string().nullable().optional().describe("Second colour of a gradient; null removes the gradient with its direction"),
  angle: z.number().nullable().optional().describe("Direction of the gradient, a whole number from 0 to 359; only with a second colour"),
  showName: z.boolean().optional().describe("Whether a box without a title shows its word"),
});

const activityActor = (c: Context<AuthContext>): NotebookActivityIdentity => {
  const actor = c.get("actor");
  return actor.kind === "user" ? { kind: "user", id: actor.user.id } : { kind: "service_account", id: actor.serviceAccount.id };
};

/**
 * The notebook whose boxes a route reads or changes. Without the right to read it, the answer is the one for a notebook
 * that does not exist, so nobody learns from it that there is one.
 */
const findCalloutNotebook = async (c: Context<AuthContext>, requiredLevel: NotebookMinimum): Promise<Result<Notebook>> => {
  const { t } = notebookApiMessages.resolve([getLocale(c)]);
  const notebook = await notebooksService.notebook.getByShortId({ shortId: c.req.param("id")! });
  const permissions = c.get("notebookPermissions");
  const permission = notebook ? await permissions.context.level(permissions.rule, notebook.id) : "none";
  if (!notebook || !hasPermission(permission, "read")) return fail({ code: "NOT_FOUND", message: t.notebookNotFound, status: 404 });
  if (!hasPermission(permission, requiredLevel)) return fail(err.forbidden(t.accessDenied));
  return ok(notebook);
};

/** How the boxes of each kind look in one notebook. Mounted after normal API authentication and rate limits. */
export const calloutRoutes = new Hono<AuthContext>()
  .get(
    "/",
    describeRoute({
      tags: ["Notebooks:Boxes"],
      summary: "List looks of boxes",
      description: `The looks of the notebook's kinds of boxes (callouts such as \`> [!recipe]\`) that differ from their default, at most ${CALLOUT_LOOK_LIMIT}. A notebook you cannot read answers like one that does not exist.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(CalloutLookSchema), "Saved looks by kind"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found, or no access to it"),
      },
    }),
    async (c) => {
      const notebook = await findCalloutNotebook(c, "read");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.calloutLook.list({
          notebookId: notebook.data.id,
          permissions: c.get("notebookPermissions"),
          locale: getLocale(c),
        }),
      );
    },
  )
  .patch(
    "/:kind",
    describeRoute({
      tags: ["Notebooks:Boxes"],
      summary: "Change the look of a kind of box",
      description:
        "Changes the named fields for every box of this kind in the notebook, also in locked notes, whose text stays. Any spelling of the word names the kind. A look that equals the default is not stored. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CalloutLookSchema, "The whole look after the change"),
        400: jsonResponse(ErrorResponseSchema, "No such kind, icon or colour, an incomplete gradient, or nothing to change"),
        403: jsonResponse(ErrorResponseSchema, "You can read the notebook but not change it"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found, or no access to it"),
        409: jsonResponse(
          ErrorResponseSchema,
          `The notebook already has ${CALLOUT_LOOK_LIMIT} looks, or something changed at the same time. Try again`,
        ),
      },
    }),
    v("json", CalloutLookChangeSchema),
    async (c) => {
      const notebook = await findCalloutNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.calloutLook.change({
          notebookId: notebook.data.id,
          word: c.req.param("kind")!,
          change: c.req.valid("json"),
          actor: activityActor(c),
          permissions: c.get("notebookPermissions"),
          locale: getLocale(c),
        }),
      );
    },
  )
  .delete(
    "/:kind",
    describeRoute({
      tags: ["Notebooks:Boxes"],
      summary: "Reset the look of a kind of box",
      description: "Every box of this kind in the notebook has its default look again. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CalloutLookSchema, "The default look, which now applies"),
        400: jsonResponse(ErrorResponseSchema, "No such kind"),
        403: jsonResponse(ErrorResponseSchema, "You can read the notebook but not change it"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found, or no access to it"),
        409: jsonResponse(ErrorResponseSchema, "Something changed at the same time. Try again"),
      },
    }),
    async (c) => {
      const notebook = await findCalloutNotebook(c, "write");
      if (!notebook.ok) return respond(c, notebook);
      return respond(
        c,
        notebooksService.calloutLook.reset({
          notebookId: notebook.data.id,
          word: c.req.param("kind")!,
          actor: activityActor(c),
          permissions: c.get("notebookPermissions"),
          locale: getLocale(c),
        }),
      );
    },
  );
