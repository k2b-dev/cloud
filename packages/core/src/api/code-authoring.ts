import { CodeBridgeRefusal } from "@k2b/cloud/api";
import { CODE_DATABASE_MESSAGES } from "@k2b/cloud/code";
import {
  type AuthContext,
  auth,
  getLocale,
  jsonResponse,
  middleware,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError } from "../code/access";
import { codeAuthoringServices } from "../code/authoring";
import {
  CODE_AUTHORING_REQUEST_BYTES,
  type CodeAuthoringError,
  CodeAuthoringErrorSchema,
  codeAuthoringContracts,
} from "../code/authoring-contracts";
import { CodeIdSchema } from "../code/contracts";
import { exportCodeDatabase } from "../code/database-export";
import { deleteUnusedCodeDatabase, unusedDatabaseInput } from "../code/database-retention";
import { CodeJobError } from "../code/job-errors";
import { resolveCodePermissions } from "../code/permissions";
import { codeAuthor } from "../code/store";
import { CodeVersionError } from "../code/versions";

/** One versioned failure for HTTP, CLI and chat. Unexpected exceptions keep their diagnostics in server logs. */
export function codeAuthoringFailure(error: unknown): { status: 400 | 403 | 404 | 409 | 503 | 500; body: CodeAuthoringError } {
  if (error instanceof CodeBridgeRefusal)
    return {
      status: 503,
      body: {
        version: 1,
        error: {
          code: error.code,
          message: CODE_DATABASE_MESSAGES[error.code] ?? "Code command is temporarily unavailable. Try again.",
          details: null,
        },
      },
    };
  if (error instanceof CodeVersionError)
    return {
      status: 409,
      body: { version: 1, error: { code: error.code, message: error.message, details: z.json().parse(error.details ?? null) } },
    };
  if (error instanceof CodeDataError)
    return {
      status: ["FORBIDDEN", "code_guests_cannot_author"].includes(error.code)
        ? 403
        : error.code === "NOT_FOUND"
          ? 404
          : error.code === "CONFLICT"
            ? 409
            : 400,
      body: { version: 1, error: { code: error.code, message: error.message, details: null } },
    };
  if (error instanceof CodeJobError)
    return { status: 503, body: { version: 1, error: { code: error.code, message: error.message, details: null } } };
  if (error instanceof CodeOwnerUnavailableError)
    return {
      status: 503,
      body: { version: 1, error: { code: "code_owner_unavailable", message: "Code owner unavailable. Retry the command.", details: null } },
    };
  return {
    status: 500,
    body: {
      version: 1,
      error: {
        code: "code_authoring_failed",
        message: "Code command failed. Read the current state before retrying a write.",
        details: null,
      },
    },
  };
}
/** Core authoring transport. Checks/tests use Runner jobs; production writes keep each owning service's guards. */
export function createCodeAuthoringRoutes() {
  const router = new Hono<AuthContext>();
  router.use("*", middleware.noTransform(), auth.requireRole("authenticated"));
  router.use(
    "*",
    bodyLimit({
      maxSize: CODE_AUTHORING_REQUEST_BYTES,
      onError: (c) =>
        c.json(
          { version: 1, error: { code: "code_job_request_limit", message: "Code request exceeds the checker budget.", details: null } },
          413,
        ),
    }),
  );
  function register<I, O>(
    name: string,
    contract: { input: z.ZodType<I>; data: z.ZodType<O> },
    service: (input: I, context: CodeContext) => Promise<O>,
    write = false,
  ) {
    router.post(
      `/${name}`,
      write ? auth.requireOAuthScope("write", "admin") : auth.readOnly,
      middleware.openapi({
        tags: ["Code"],
        summary: `Code ${name}`,
        requestBody: { required: true, ...jsonResponse(contract.input, "Code command input") },
        responses: {
          200: jsonResponse(contract.data, "Code command result"),
          403: jsonResponse(CodeAuthoringErrorSchema, "Code authoring is not allowed"),
          400: jsonResponse(CodeAuthoringErrorSchema, "Invalid Code input"),
          409: jsonResponse(CodeAuthoringErrorSchema, "Version or state conflict"),
          503: jsonResponse(CodeAuthoringErrorSchema, "Runner or owner unavailable"),
        },
      }),
      async (c) => {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
        try {
          if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
            throw new CodeDataError("BAD_INPUT", "Send application/json.");
          const context: CodeContext = {
            authority: auth.getAuthority(c),
            locale: getLocale(c),
            signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(REQUEST_IDLE_TIMEOUT_MAX_SECONDS * 1000)]),
          };
          if (["sdk", "check", "test", "simulate", "simulateEvent", "push", "submit", "resubmit"].includes(name)) codeAuthor(context);
          let input: I;
          try {
            input = contract.input.parse(await c.req.json());
          } catch {
            throw new CodeDataError("BAD_INPUT", "Invalid Code command input.");
          }
          return c.json(contract.data.parse(await service(input, context)));
        } catch (error) {
          const failure = codeAuthoringFailure(error);
          if (failure.status === 500)
            logger("core:code-authoring").error("Code authoring command failed", {
              command: name,
              error:
                name === "secretSet"
                  ? "private secret operation failed"
                  : error instanceof Error
                    ? { name: error.name, message: error.message, stack: error.stack }
                    : "unknown",
            });
          return c.json(failure.body, failure.status);
        } finally {
          setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
        }
      },
    );
  }
  router.post(
    "/database/delete",
    auth.requireOAuthScope("write", "admin"),
    middleware.openapi({ tags: ["Code"], summary: "Delete one confirmed unused Code database" }),
    v("json", unusedDatabaseInput),
    async (c) => {
      try {
        return c.json({
          data: await deleteUnusedCodeDatabase(
            c.req.valid("json"),
            await resolveCodePermissions(
              c.req.valid("json").codeId,
              {
                authority: auth.getAuthority(c),
                locale: getLocale(c),
                signal: c.req.raw.signal,
              },
              "execution",
            ),
          ),
        });
      } catch (error) {
        const failure = codeAuthoringFailure(error);
        return c.json(failure.body, failure.status);
      }
    },
  );
  router.get(
    "/database/:codeId/export",
    middleware.openapi({
      tags: ["Code"],
      summary: "Export a Code database as SQLite",
      responses: {
        200: {
          description: "Streamed SQLite snapshot",
          content: { "application/vnd.sqlite3": { schema: { type: "string", format: "binary" } } },
        },
      },
    }),
    async (c) => {
      setRequestTimeout(c, 120);
      try {
        const codeId = CodeIdSchema.safeParse(c.req.param("codeId"));
        if (!codeId.success) throw new CodeDataError("BAD_INPUT", "Invalid Code ID.");
        return await exportCodeDatabase(
          codeId.data,
          await resolveCodePermissions(
            codeId.data,
            {
              authority: auth.getAuthority(c),
              locale: getLocale(c),
              signal: c.req.raw.signal,
            },
            "read",
          ),
        );
      } catch (error) {
        const failure = codeAuthoringFailure(error);
        return c.json(failure.body, failure.status);
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  );
  register("review", codeAuthoringContracts.review, async (input, context) =>
    codeAuthoringServices.review(input, await resolveCodePermissions(input.codeId, context, "source")),
  );
  register(
    "reviewRequestAgain",
    codeAuthoringContracts.reviewRequestAgain,
    async (input, context) => codeAuthoringServices.reviewRequestAgain(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "reviewStop",
    codeAuthoringContracts.reviewStop,
    async (input, context) => codeAuthoringServices.reviewStop(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("reviewWait", codeAuthoringContracts.reviewWait, async (input, context) =>
    codeAuthoringServices.reviewWait(input, await resolveCodePermissions(input.codeId, context, "source")),
  );
  register(
    "withdraw",
    codeAuthoringContracts.withdraw,
    async (input, context) => codeAuthoringServices.withdraw(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("init", codeAuthoringContracts.init, codeAuthoringServices.init, true);
  register("ownerResolve", codeAuthoringContracts.ownerResolve, codeAuthoringServices.ownerResolve);
  register("show", codeAuthoringContracts.show, async (input, context) =>
    codeAuthoringServices.show(input, await resolveCodePermissions(input.codeId, context, "read")),
  );
  register("pull", codeAuthoringContracts.pull, async (input, context) =>
    codeAuthoringServices.pull(input, await resolveCodePermissions(input.codeId, context, "source")),
  );
  register(
    "sdk",
    codeAuthoringContracts.sdk,
    async (input, context) => codeAuthoringServices.sdk(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "check",
    codeAuthoringContracts.check,
    async (input, context) => codeAuthoringServices.check(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "test",
    codeAuthoringContracts.test,
    async (input, context) => codeAuthoringServices.test(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "simulateEvent",
    codeAuthoringContracts.simulateEvent,
    async (input, context) => codeAuthoringServices.simulateEvent(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "simulate",
    codeAuthoringContracts.simulate,
    async (input, context) => codeAuthoringServices.simulate(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "push",
    codeAuthoringContracts.push,
    async (input, context) => codeAuthoringServices.push(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "submit",
    codeAuthoringContracts.submit,
    async (input, context) => codeAuthoringServices.submit(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register(
    "resubmit",
    codeAuthoringContracts.resubmit,
    async (input, context) => codeAuthoringServices.resubmit(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("diff", codeAuthoringContracts.diff, async (input, context) =>
    codeAuthoringServices.diff(input, await resolveCodePermissions(input.codeId, context, "source")),
  );
  register(
    "activate",
    codeAuthoringContracts.activate,
    async (input, context) => codeAuthoringServices.activate(input, await resolveCodePermissions(input.codeId, context, "activation")),
    true,
  );
  register(
    "run",
    codeAuthoringContracts.run,
    async (input, context) => codeAuthoringServices.run(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("pullAll", codeAuthoringContracts.pullAll, codeAuthoringServices.pullAll);
  register("status", codeAuthoringContracts.status, async (input, context) =>
    codeAuthoringServices.status(input, await resolveCodePermissions(input.config.codeId, context, "read")),
  );
  register("runs", codeAuthoringContracts.runs, async (input, context) =>
    codeAuthoringServices.runs(input, await resolveCodePermissions(input.codeId, context, "read")),
  );
  register("runRead", codeAuthoringContracts.runRead, async (input, context) =>
    codeAuthoringServices.runRead(input, await resolveCodePermissions(input.codeId, context, "read")),
  );
  register(
    "pause",
    codeAuthoringContracts.pause,
    async (input, context) => codeAuthoringServices.pause(input, await resolveCodePermissions(input.codeId, context, "execution")),
    true,
  );
  register(
    "resume",
    codeAuthoringContracts.resume,
    async (input, context) => codeAuthoringServices.resume(input, await resolveCodePermissions(input.codeId, context, "execution")),
    true,
  );
  register("policyRead", codeAuthoringContracts.policyRead, codeAuthoringServices.policyRead);
  register("policyEffective", codeAuthoringContracts.policyEffective, codeAuthoringServices.policyEffective);
  register("policyPreview", codeAuthoringContracts.policyPreview, codeAuthoringServices.policyPreview);
  register("policyUpdate", codeAuthoringContracts.policyUpdate, codeAuthoringServices.policyUpdate, true);
  register(
    "secretSet",
    codeAuthoringContracts.secretSet,
    async (input, context) => codeAuthoringServices.secretSet(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("secretList", codeAuthoringContracts.secretList, async (input, context) =>
    codeAuthoringServices.secretList(input, await resolveCodePermissions(input.codeId, context, "read")),
  );
  register(
    "secretDelete",
    codeAuthoringContracts.secretDelete,
    async (input, context) => codeAuthoringServices.secretDelete(input, await resolveCodePermissions(input.codeId, context, "write")),
    true,
  );
  register("secretCheck", codeAuthoringContracts.secretCheck, async (input, context) =>
    codeAuthoringServices.secretCheck(input, await resolveCodePermissions(input.codeId, context, "read")),
  );
  return router;
}
