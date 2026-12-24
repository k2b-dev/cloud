import {
  type AuthContext,
  auth,
  getLocale,
  middleware,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";
import { type CodeContext, CodeDataError } from "../code/access";
import { approveAndUpdateCode } from "../code/activation";
import {
  CodeExplanationUnavailableError,
  codeAdminOwnerNames,
  decodeCodeAdminCursor,
  explainCodeVersion,
  listCodeAdminApprovals,
  listCodeAdminCodes,
  listCodeAdminDecided,
} from "../code/admin";
import { CodeAdminListInput } from "../code/admin-list-contracts";
import { CodeIdSchema } from "../code/contracts";
import { listUnusedCodeDatabases } from "../code/database-retention";
import { codePageReportContracts } from "../code/page-report-contracts";
import { listCodePageReports, resolveCodePageReport } from "../code/page-reports";
import { createCodeResourceContext } from "../code/permissions";
import { previewCodePolicy, readCodePolicy, requireCodePolicyAdmin, updateCodePolicy } from "../code/policy";
import { codePolicyContracts } from "../code/policy-contracts";
import { createCodeReviewComment, deleteCodeReviewComment, listCodeReviewComments } from "../code/review-comments";
import { CodeReviewDecisionSchema, codeReviewCommentContracts } from "../code/review-contracts";
import { CodeVersionBindingSchema, codeVersionContracts } from "../code/version-contracts";
import { CodeVersionDecisionError, CodeVersionError, decideCodeVersion, revokeCodeVersion, setCodePaused } from "../code/versions";

/** Browser routes for Administration › Code. They call the same C7/C8 services as the `core.code.*` capabilities. */
export const codeAdminContracts = {
  list: { input: CodeAdminListInput },
  approveAndUpdate: { input: z.object({ binding: CodeVersionBindingSchema, replaceVersionId: z.uuid() }).strict() },
  decide: {
    input: z
      .object({
        binding: CodeVersionBindingSchema,
        approved: z.boolean(),
        outcome: CodeReviewDecisionSchema.shape.outcome.optional(),
        comment: CodeReviewDecisionSchema.shape.comment,
      })
      .strict()
      .refine(
        (value) => value.outcome === undefined || value.approved === (value.outcome === "approved"),
        "Decision outcome disagrees with approved.",
      ),
  },
  commentCreate: codeReviewCommentContracts.create,
  commentDelete: codeReviewCommentContracts.delete,
  commentList: codeReviewCommentContracts.list,
  read: { input: z.object({}).strict() },
  explain: { input: z.object({ versionId: z.uuid() }).strict(), data: z.object({ text: z.string() }).strict() },
  pause: { input: z.object({ codeId: CodeIdSchema, paused: z.boolean() }).strict() },
  revoke: codeVersionContracts.revoke,
  preview: { input: codePolicyContracts.preview.input },
  reportList: codePageReportContracts.list,
  reportResolve: codePageReportContracts.resolve,
  update: { input: codePolicyContracts.update.input },
} as const;

export const createCodeAdminRoutes = () => {
  const router = new Hono<AuthContext>();
  router.use("*", middleware.noTransform(), auth.requireRole("admin"));
  const context = (c: Parameters<typeof auth.getAuthority>[0]): CodeContext => ({
    authority: auth.getAuthority(c),
    locale: getLocale(c),
    signal: c.req.raw.signal,
  });
  const run = async <T>(action: () => Promise<T>) => {
    try {
      return Response.json({ data: await action() }, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      if (error instanceof CodeVersionDecisionError)
        return Response.json(
          { code: error.code, message: error.message },
          { status: error.code === "NOT_FOUND" ? 404 : error.code === "BUSY" || error.code === "UNAVAILABLE" ? 409 : 403 },
        );
      if (error instanceof CodeVersionError) return Response.json({ code: error.code, message: error.message }, { status: 409 });
      if (error instanceof CodeDataError)
        return Response.json(
          { code: error.code, message: error.message },
          { status: error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 400 },
        );
      if (error instanceof z.ZodError)
        return Response.json({ code: "BAD_INPUT", message: "Invalid Code administration input." }, { status: 400 });
      throw error;
    }
  };
  return router
    .post(
      "/list",
      auth.readOnly,
      middleware.openapi({ tags: ["Code"], summary: "Continue a Code administration list from its cursor" }),
      v("json", codeAdminContracts.list.input),
      async (c) => {
        const input = c.req.valid("json");
        const ctx = context(c);
        switch (input.list) {
          case "code":
            if (!decodeCodeAdminCursor(input.cursor)) return c.json({ code: "BAD_INPUT", message: "Invalid Code cursor." }, 400);
            return run(() => listCodeAdminCodes(input, ctx));
          case "approvals":
            return run(() => listCodeAdminApprovals(ctx, input));
          case "decided":
            return run(() => listCodeAdminDecided(ctx, input));
          case "databases":
            return run(() => listUnusedCodeDatabases(ctx, input.cursor));
        }
      },
    )
    .post(
      "/comments/create",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Add a draft line comment or reply to a pending version" }),
      v("json", codeAdminContracts.commentCreate.input),
      (c) => run(() => createCodeReviewComment(c.req.valid("json"), context(c))),
    )
    .post(
      "/comments/delete",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Delete your own comment before the version decision" }),
      v("json", codeAdminContracts.commentDelete.input),
      (c) => run(() => deleteCodeReviewComment(c.req.valid("json"), context(c))),
    )
    .post(
      "/comments/list",
      auth.readOnly,
      middleware.openapi({ tags: ["Code"], summary: "Read a bounded page of version review comments as an administrator" }),
      v("json", codeAdminContracts.commentList.input),
      (c) => run(() => listCodeReviewComments(c.req.valid("json"), context(c))),
    )
    .post(
      "/approve-and-update",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Approve a version and replace the specified running version" }),
      v("json", codeAdminContracts.approveAndUpdate.input),
      (c) => {
        const input = c.req.valid("json");
        return run(() => approveAndUpdateCode(input.binding, input.replaceVersionId, createCodeResourceContext(context(c))));
      },
    )
    .post(
      "/decide",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Approve or reject one exact Code version as a Cloud administrator" }),
      v("json", codeAdminContracts.decide.input),
      (c) => {
        const input = c.req.valid("json");
        return run(async () =>
          decideCodeVersion(
            input.binding,
            { outcome: input.outcome ?? (input.approved ? "approved" : "rejected"), comment: input.comment },
            createCodeResourceContext(context(c)),
          ),
        );
      },
    )
    .post(
      "/explain",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Explain one Code version to its reviewer in plain language" }),
      v("json", codeAdminContracts.explain.input),
      async (c) => {
        // A model answers well past the default idle budget.
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
        try {
          return await run(() => explainCodeVersion(c.req.valid("json").versionId, context(c)));
        } catch (error) {
          if (error instanceof CodeExplanationUnavailableError)
            return Response.json({ code: "code_explanation_unavailable", message: "No explanation could be generated." }, { status: 503 });
          throw error;
        } finally {
          setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
        }
      },
    )
    .post(
      "/revoke",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Take back the approval of one approved Code version as a Cloud administrator" }),
      v("json", codeAdminContracts.revoke.input),
      // The same Core function as the Action core.code.version.revoke: it checks the administrator again under locks.
      (c) => run(() => revokeCodeVersion(c.req.valid("json"), context(c))),
    )
    .post(
      "/pause",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Pause or resume any Code as a Cloud administrator" }),
      v("json", codeAdminContracts.pause.input),
      (c) => {
        const input = c.req.valid("json");
        return run<{ state: "paused" | "active" }>(async () =>
          input.paused
            ? setCodePaused(input.codeId, true, createCodeResourceContext(context(c)))
            : setCodePaused(input.codeId, false, createCodeResourceContext(context(c))),
        );
      },
    )
    .post(
      "/reports/list",
      auth.readOnly,
      middleware.openapi({ tags: ["Code"], summary: "Read one page of the reports members filed on an automation's pages" }),
      v("json", codeAdminContracts.reportList.input),
      (c) => run(() => listCodePageReports(c.req.valid("json"), context(c))),
    )
    .post(
      "/reports/resolve",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Resolve one page report and tell the person who filed it" }),
      v("json", codeAdminContracts.reportResolve.input),
      (c) => run(() => resolveCodePageReport(c.req.valid("json"), context(c))),
    )
    .post(
      "/policy/read",
      auth.readOnly,
      middleware.openapi({ tags: ["Code"], summary: "Read the complete Code policy as a Cloud administrator" }),
      v("json", codeAdminContracts.read.input),
      (c) =>
        run(() => {
          const ctx = context(c);
          requireCodePolicyAdmin(ctx);
          return readCodePolicy(ctx);
        }),
    )
    .post(
      "/policy/preview",
      auth.readOnly,
      middleware.openapi({ tags: ["Code"], summary: "Preview which Code a policy change pauses" }),
      v("json", codeAdminContracts.preview.input),
      (c) =>
        run(async () => {
          const ctx = context(c);
          const preview = await previewCodePolicy(c.req.valid("json"), ctx);
          return {
            ...preview,
            owners: await codeAdminOwnerNames(
              preview.items.map((item) => item.codeId),
              ctx,
            ),
          };
        }),
    )
    .post(
      "/policy/update",
      auth.requireOAuthScope("write", "admin"),
      middleware.openapi({ tags: ["Code"], summary: "Replace the Code policy at a known revision" }),
      v("json", codeAdminContracts.update.input),
      (c) => run(() => updateCodePolicy(c.req.valid("json"), context(c))),
    );
};
