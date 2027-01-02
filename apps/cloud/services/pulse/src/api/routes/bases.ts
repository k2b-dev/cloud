import { AccessEntrySchema, ErrorResponseSchema } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  err,
  fail,
  getLocale,
  jsonResponse,
  ok,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  respond,
  respondMessage,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { BASE_PAGE_MAX } from "../../contracts";
import { BaseSchemaReadSchema, SchemaReadInputSchema } from "../../schema-contracts";
import { pulseService } from "../../service";
import { retryBase } from "../../service/base-admin";
import { readStoreOutage } from "../../service/base-attention";
import { readBaseSchema } from "../../service/base-schema-read";
import { projectBases } from "../../service/public-resources";
import { RetentionStoreUnavailable } from "../../store/retention";
import {
  BasePageQuerySchema,
  BaseReadSchema,
  BaseSchema,
  CreateBaseSchema,
  GrantBaseAccessSchema,
  MessageSchema,
  UpdateBaseAccessSchema,
  UpdateBaseSchema,
} from "../schemas";
import { projectResult, requestAccessScope, requirePublicIdParam, requireUuidParam } from "../shared";

const SchemaErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  retryAfter: z.number().optional(),
  resetAt: z.string().optional(),
});

const routes = new Hono<AuthContext>()
  .onError((error, c) => {
    if (error instanceof RetentionStoreUnavailable)
      return c.json({ code: "STORE_UNAVAILABLE", message: "The data store is unavailable. Retry the retention preview." }, 503);
    throw error;
  })
  .get(
    "/bases",
    describeRoute({
      tags: ["Pulse"],
      summary: "List accessible Pulse bases",
      description:
        "One page of the bases the caller can read, newest change first: `limit` (100 at most and by default) and `offset` page through them, `q` searches names and descriptions. A page shorter than `limit` is the last.",
      responses: {
        200: jsonResponse(z.array(BaseSchema).max(BASE_PAGE_MAX), "One page of Pulse bases"),
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "A limit above 100 or an invalid offset"),
      },
    }),
    v("query", BasePageQuerySchema),
    async (c) => {
      const page = c.req.valid("query");
      return respond(
        c,
        projectResult(
          pulseService.base.list(requestAccessScope(c), { limit: page.limit ?? BASE_PAGE_MAX, offset: page.offset, query: page.q }),
          (items) => projectBases(items),
        ),
      );
    },
  )
  .post(
    "/bases",
    describeRoute({
      tags: ["Pulse"],
      summary: "Create a Pulse base",
      responses: { 201: jsonResponse(BaseSchema, "Created Pulse base") },
    }),
    v("json", CreateBaseSchema),
    async (c) =>
      respond(
        c,
        projectResult(pulseService.base.create({ ...c.req.valid("json"), user: requestAccessScope(c) }), (item) =>
          projectBases([item]).then(([value]) => value!),
        ),
        201,
      ),
  )
  .post(
    "/bases/:baseId/retry",
    describeRoute({
      tags: ["Pulse"],
      summary: "Retry a failed base operation",
      responses: { 200: jsonResponse(BaseSchema, "Pulse base") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const scope = requestAccessScope(c);
      const result = await retryBase(baseId.value, scope);
      if (!result.ok) return respond(c, result);
      return respond(
        c,
        projectResult(pulseService.base.get(baseId.value, scope), (item) => projectBases([item]).then(([value]) => value!)),
      );
    },
  )
  .get(
    "/bases/:baseId",
    describeRoute({
      tags: ["Pulse"],
      summary: "Read a Pulse base",
      description:
        "Returns the base with `outage`: whether its data store can take and answer data right now (no store configured, an instance outage or a failed base store), and since when.",
      responses: { 200: jsonResponse(BaseReadSchema, "Pulse base with its store outage") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const base = await pulseService.base.get(baseId.value, requestAccessScope(c));
      if (!base.ok) return respond(c, base);
      const [[item], outage] = await Promise.all([projectBases([base.data]), readStoreOutage(baseId.value)]);
      if (!item) return respond(c, fail(err.notFound("Pulse base")));
      // A base whose deletion started has no outage to report: its running delete is not one.
      return respond(c, ok({ ...item, outage: outage?.store ?? { unavailable: false, since: null } }));
    },
  )
  .patch(
    "/bases/:baseId",
    describeRoute({
      tags: ["Pulse"],
      summary: "Update a Pulse base",
      responses: { 200: jsonResponse(BaseSchema, "Updated Pulse base") },
    }),
    v("json", UpdateBaseSchema),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      // A shorter retention first previews what it removes: a few ClickHouse scans in sequence, each bounded to 30 s.
      setRequestTimeout(c, 240);
      const result = await pulseService.base
        .update({ baseId: baseId.value, user: requestAccessScope(c), ...c.req.valid("json") })
        .finally(() => setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS));
      if (
        !result.ok &&
        result.error.code === "PULSE_RETENTION_CONFIRMATION_REQUIRED" &&
        "preview" in result.error &&
        "previewedFrom" in result.error
      )
        return c.json(
          {
            code: result.error.code,
            message: result.error.message,
            preview: result.error.preview,
            previewedFrom: result.error.previewedFrom,
          },
          409,
        );
      return respond(
        c,
        projectResult(result, (item) => projectBases([item]).then(([value]) => value!)),
      );
    },
  )
  .delete(
    "/bases/:baseId",
    describeRoute({
      tags: ["Pulse"],
      summary: "Delete a Pulse base",
      responses: {
        200: jsonResponse(MessageSchema, "Deletion started"),
        409: jsonResponse(ErrorResponseSchema, "Somebody changes the access at the same moment"),
      },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      return respondMessage(
        c,
        pulseService.base.remove({ baseId: baseId.value, user: requestAccessScope(c) }),
        "Pulse base deletion started",
      );
    },
  )
  .post("/bases/:baseId/clear-data", async (c) => {
    const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
    if (!baseId.ok) return respond(c, baseId.result);
    return respondMessage(
      c,
      pulseService.base.clearData({ baseId: baseId.value, user: requestAccessScope(c) }),
      "Pulse data clear started",
    );
  })
  .get(
    "/bases/:baseId/schema",
    describeRoute({
      tags: ["Pulse"],
      summary: "Read the data kinds and event fields of a Pulse base",
      description:
        "Metric names, event kinds with attribute fields inferred from the newest events, and state keys. Pass kind for the newest entries of one kind. Confidential event data is never read. Cached for 5 minutes.",
      responses: {
        200: jsonResponse(BaseSchemaReadSchema, "Pulse data catalog"),
        400: jsonResponse(SchemaErrorBody, "Invalid kind"),
        403: jsonResponse(SchemaErrorBody, "Read access required"),
        422: jsonResponse(SchemaErrorBody, "Query time, memory or result limit reached"),
        429: jsonResponse(SchemaErrorBody, "Hourly quota reached; Retry-After indicates reset"),
        503: jsonResponse(SchemaErrorBody, "Pulse busy or store unavailable"),
      },
    }),
    v("query", SchemaReadInputSchema),
    async (c) => {
      // 5 s admission wait, then one 40 s lease shared by every statement.
      setRequestTimeout(c, 50);
      try {
        const result = await readBaseSchema({
          actor: c.get("actor"),
          accessSubject: c.get("accessSubject"),
          scope: ok(requestAccessScope(c)),
          baseId: c.req.param("baseId") ?? "",
          kind: c.req.valid("query").kind,
          signal: c.req.raw.signal,
        });
        if (result.ok) return c.json(result.data);
        const { code, message, retryAfter, resetAt } = result.error;
        if (retryAfter !== undefined) c.header("Retry-After", String(retryAfter));
        return c.json(
          { code, message, ...(retryAfter === undefined ? {} : { retryAfter }), ...(resetAt === undefined ? {} : { resetAt }) },
          result.error.status,
        );
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .get(
    "/bases/:baseId/access",
    describeRoute({
      tags: ["Pulse"],
      summary: "List Pulse base access entries",
      responses: { 200: jsonResponse(z.array(AccessEntrySchema), "Pulse base access entries") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      return respond(c, pulseService.base.access.list(baseId.value, requestAccessScope(c)));
    },
  )
  .post(
    "/bases/:baseId/access",
    describeRoute({
      tags: ["Pulse"],
      summary: "Grant Pulse base access",
      description:
        "Only the person who owns it can add a service account of a person. If its entry is paused and this person shares again, the entry is renewed with the new level.",
      responses: {
        201: jsonResponse(AccessEntrySchema, "Created or renewed access entry"),
        409: jsonResponse(ErrorResponseSchema, "The recipient already has access, or the base is not active or busy"),
      },
    }),
    v("json", GrantBaseAccessSchema),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      return respond(c, pulseService.base.access.grant({ baseId: baseId.value, user: requestAccessScope(c), ...c.req.valid("json") }), 201);
    },
  )
  .patch(
    "/bases/:baseId/access/:accessId",
    describeRoute({
      tags: ["Pulse"],
      summary: "Update Pulse access level",
      responses: {
        200: jsonResponse(MessageSchema, "Access updated"),
        409: jsonResponse(ErrorResponseSchema, "Nobody would manage the base any more, or the base is not active or busy"),
      },
    }),
    v("json", UpdateBaseAccessSchema),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const accessId = requireUuidParam(c.req.param("accessId"), "access ID");
      if (!accessId.ok) return respond(c, accessId.result);
      return respondMessage(
        c,
        pulseService.base.access.update({
          baseId: baseId.value,
          accessId: accessId.value,
          user: requestAccessScope(c),
          locale: getLocale(c),
          ...c.req.valid("json"),
        }),
        "Access updated",
      );
    },
  )
  .delete(
    "/bases/:baseId/access/:accessId",
    describeRoute({
      tags: ["Pulse"],
      summary: "Revoke Pulse base access",
      responses: {
        200: jsonResponse(MessageSchema, "Access revoked"),
        409: jsonResponse(ErrorResponseSchema, "Nobody would manage the base any more, or the base is not active or busy"),
      },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const accessId = requireUuidParam(c.req.param("accessId"), "access ID");
      if (!accessId.ok) return respond(c, accessId.result);
      return respondMessage(
        c,
        pulseService.base.access.revoke({
          baseId: baseId.value,
          accessId: accessId.value,
          user: requestAccessScope(c),
          locale: getLocale(c),
        }),
        "Access revoked",
      );
    },
  );

export default routes;
