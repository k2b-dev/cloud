import {
  type AuthContext,
  auth,
  getLocale,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  respond,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { pulseService } from "../../service";
import { projectPublicRelations, projectSources } from "../../service/public-resources";
import { ingestJsonBody, ingestResponses, ingestTimeout, respondIngest } from "../ingest-response";
import {
  CreateSourceApiKeySchema,
  CreateSourceSchema,
  FetchMinuteSchema,
  IngestBatchSchema,
  SOURCE_ALERTS_MAX,
  SOURCE_HISTORY_MAX,
  SOURCE_HOUR_MINUTES,
  SOURCE_PAGE_MAX,
  SourceAlertSchema,
  SourceApiKeySchema,
  SourceEventSchema,
  SourceFiguresSchema,
  SourcePageQuerySchema,
  SourceSchema,
  SourceScrapeSchema,
  UpdateSourceSchema,
} from "../schemas";
import {
  projectResult,
  requestAccessScope,
  requireBaseResourceParam,
  requirePublicIdParam,
  requireUserBackedActor,
  requireUuidParam,
} from "../shared";
import { localizedScrapeResult } from "../source-errors";

const sourceInputErrorResponse = jsonResponse(
  z.object({ code: z.string(), message: z.string() }),
  "Invalid input, including PULSE_SCRAPE_TARGET_BLOCKED for a disallowed internal target",
);

// Source mutations attempt one synchronous mirror insert after the control transaction commits.
const mirrorTimeout: MiddlewareHandler<AuthContext> = async (c, next) => {
  setRequestTimeout(c, 60);
  try {
    await next();
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

const routes = new Hono<AuthContext>()
  .post(
    "/bases/:baseId/sources/:sourceId/ingest",
    ingestTimeout,
    describeRoute({
      tags: ["Pulse"],
      summary: "Ingest Pulse data into an enabled source",
      responses: ingestResponses,
    }),
    ingestJsonBody,
    v("json", IngestBatchSchema, () => ({ code: "BAD_INPUT", message: "Invalid ingest batch. Check telemetry fields and types." })),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const scope = requestAccessScope(c);
      const gate = await pulseService.base.access.ingest(baseId.value, scope);
      if (!gate.ok) return respond(c, gate);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", gate.data);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respondIngest(
        c,
        await pulseService.ingest.batch({
          baseId: gate.data,
          scope,
          sourceId: sourceId.value,
          batch: c.req.valid("json"),
          idempotencyKey: c.req.header("idempotency-key"),
          requestBytes: new TextEncoder().encode(await c.req.text()).byteLength,
          locale: getLocale(c),
        }),
      );
    },
  )
  .get(
    "/bases/:baseId/sources/figures",
    describeRoute({
      tags: ["Pulse"],
      summary: "Read the figures of all of a base's sources",
      responses: { 200: jsonResponse(SourceFiguresSchema, "Figures of all sources of the base") },
    }),
    async (c) => {
      // Today's values can use the largest read profile (30 s) plus its HTTP margin.
      setRequestTimeout(c, 40);
      try {
        const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
        if (!baseId.ok) return respond(c, baseId.result);
        return await respond(c, await pulseService.source.figures(baseId.value, requestAccessScope(c), new Date(), c.req.raw.signal));
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .get(
    "/bases/:baseId/sources",
    describeRoute({
      tags: ["Pulse"],
      summary: "List Pulse sources for a base, one page at a time",
      responses: {
        200: jsonResponse(z.array(SourceSchema), "Pulse sources"),
        400: jsonResponse(z.object({ code: z.string(), message: z.string() }), "A limit above the page size or an invalid offset"),
      },
    }),
    v("query", SourcePageQuerySchema),
    async (c) => {
      // Counts can use the largest read profile (30 s) plus its HTTP margin.
      setRequestTimeout(c, 40);
      try {
        const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
        if (!baseId.ok) return respond(c, baseId.result);
        const page = c.req.valid("query");
        return await respond(
          c,
          projectResult(
            pulseService.source.list(baseId.value, requestAccessScope(c), {
              signal: c.req.raw.signal,
              limit: page.limit ?? SOURCE_PAGE_MAX,
              offset: page.offset,
              query: page.q,
            }),
            (items) => projectSources(items),
          ),
        );
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .post(
    "/bases/:baseId/sources",
    mirrorTimeout,
    describeRoute({
      tags: ["Pulse"],
      summary: "Create a Pulse source",
      responses: { 201: jsonResponse(SourceSchema, "Created Pulse source"), 400: sourceInputErrorResponse },
    }),
    v("json", CreateSourceSchema),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      return respond(
        c,
        localizedScrapeResult(
          projectResult(
            pulseService.source.create({
              baseId: baseId.value,
              user: requestAccessScope(c),
              actor: c.get("actor"),
              requestId: c.req.header("x-request-id"),
              ...c.req.valid("json"),
            }),
            (item) => projectSources([item]).then(([value]) => value!),
          ),
          getLocale(c),
        ),
        201,
      );
    },
  )
  .post(
    "/bases/:baseId/sources/:sourceId/scrape",
    // A manual scrape fetches the endpoint and then writes synchronously to ClickHouse like an ingest call.
    ingestTimeout,
    describeRoute({
      tags: ["Pulse"],
      summary: "Scrape a Pulse metrics source",
      responses: {
        200: jsonResponse(z.object({ metrics: z.number(), events: z.number(), states: z.number() }), "Scraped sample counts"),
        400: sourceInputErrorResponse,
      },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(
        c,
        localizedScrapeResult(
          pulseService.source.scrape({ baseId: baseId.value, sourceId: sourceId.value, user: requestAccessScope(c) }),
          getLocale(c),
        ),
      );
    },
  )
  .get(
    "/bases/:baseId/sources/:sourceId/scrapes",
    describeRoute({
      tags: ["Pulse"],
      summary: "List recent Pulse source scrape attempts",
      responses: { 200: jsonResponse(z.array(SourceScrapeSchema), "Recent source scrape attempts") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(
        c,
        projectResult(
          pulseService.source.scrapes({ baseId: baseId.value, sourceId: sourceId.value, user: requestAccessScope(c) }),
          projectPublicRelations,
        ),
      );
    },
  )
  .get(
    "/bases/:baseId/sources/:sourceId/minutes",
    describeRoute({
      tags: ["Pulse"],
      summary: "Read a Pulse source's last hour of fetches per minute",
      responses: {
        200: jsonResponse(
          z.array(FetchMinuteSchema).max(SOURCE_HOUR_MINUTES),
          `The last ${SOURCE_HOUR_MINUTES} minutes, oldest first: whether the fetches worked and the values they brought`,
        ),
      },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(c, await pulseService.source.hour({ baseId: baseId.value, sourceId: sourceId.value, user: requestAccessScope(c) }));
    },
  )
  .get(
    "/bases/:baseId/sources/:sourceId/alerts",
    describeRoute({
      tags: ["Pulse"],
      summary: "List the alert rules that concern a Pulse source",
      description:
        "A rule concerns the source when its SQL or parameters name the source's id, or when one of its keys is the source's target (the endpoint's host).",
      responses: { 200: jsonResponse(z.array(SourceAlertSchema).max(SOURCE_ALERTS_MAX), "Alert rules of the source, firing first") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(c, await pulseService.source.alerts({ baseId: baseId.value, sourceId: sourceId.value, user: requestAccessScope(c) }));
    },
  )
  .get(
    "/bases/:baseId/sources/:sourceId/history",
    describeRoute({
      tags: ["Pulse"],
      summary: "Read what happened to a Pulse source",
      description: "Who created or changed the source, and when it stopped delivering or delivered again, newest first.",
      responses: { 200: jsonResponse(z.array(SourceEventSchema).max(SOURCE_HISTORY_MAX), "The source's history, newest first") },
    }),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(c, await pulseService.source.history({ baseId: baseId.value, sourceId: sourceId.value, user: requestAccessScope(c) }));
    },
  )
  .get(
    "/bases/:baseId/sources/:sourceId/api-keys",
    describeRoute({
      tags: ["Pulse"],
      summary: "List Pulse HTTP ingest source API keys",
      responses: { 200: jsonResponse(z.array(SourceApiKeySchema), "Pulse source API keys") },
    }),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(c, pulseService.source.apiKeys.list({ baseId: baseId.value, sourceId: sourceId.value, user: user.data }));
    },
  )
  .post(
    "/bases/:baseId/sources/:sourceId/api-keys",
    // A resource API key outlives the phone: the mobile app cannot create one.
    auth.rejectAppSession,
    describeRoute({
      tags: ["Pulse"],
      summary: "Create a Pulse HTTP ingest source API key",
      responses: { 201: jsonResponse(z.object({ credential: SourceApiKeySchema, token: z.string() }), "Created source API key") },
    }),
    v("json", CreateSourceApiKeySchema),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(
        c,
        pulseService.source.apiKeys.create({
          baseId: baseId.value,
          sourceId: sourceId.value,
          user: user.data,
          ...c.req.valid("json"),
        }),
        201,
      );
    },
  )
  .delete("/bases/:baseId/sources/:sourceId/api-keys/:credentialId", async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
    if (!baseId.ok) return respond(c, baseId.result);
    const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
    if (!sourceId.ok) return respond(c, sourceId.result);
    const credentialId = requireUuidParam(c.req.param("credentialId"), "API key ID");
    if (!credentialId.ok) return respond(c, credentialId.result);
    return respond(
      c,
      pulseService.source.apiKeys.remove({
        baseId: baseId.value,
        sourceId: sourceId.value,
        credentialId: credentialId.value,
        user: user.data,
      }),
    );
  })
  .patch(
    "/bases/:baseId/sources/:sourceId",
    mirrorTimeout,
    describeRoute({
      tags: ["Pulse"],
      summary: "Update a Pulse source",
      responses: { 200: jsonResponse(SourceSchema, "Updated Pulse source"), 400: sourceInputErrorResponse },
    }),
    v("json", UpdateSourceSchema),
    async (c) => {
      const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
      if (!baseId.ok) return respond(c, baseId.result);
      const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
      if (!sourceId.ok) return respond(c, sourceId.result);
      return respond(
        c,
        localizedScrapeResult(
          projectResult(
            pulseService.source.update({
              baseId: baseId.value,
              sourceId: sourceId.value,
              user: requestAccessScope(c),
              actor: c.get("actor"),
              requestId: c.req.header("x-request-id"),
              ...c.req.valid("json"),
            }),
            (item) => projectSources([item]).then(([value]) => value!),
          ),
          getLocale(c),
        ),
      );
    },
  )
  .delete("/bases/:baseId/sources/:sourceId", mirrorTimeout, async (c) => {
    const baseId = await requirePublicIdParam(c.req.param("baseId"), "base ID", "bases");
    if (!baseId.ok) return respond(c, baseId.result);
    const sourceId = await requireBaseResourceParam(c.req.param("sourceId"), "source ID", "sources", baseId.value);
    if (!sourceId.ok) return respond(c, sourceId.result);
    return respond(
      c,
      pulseService.source.remove({
        baseId: baseId.value,
        sourceId: sourceId.value,
        user: requestAccessScope(c),
        actor: c.get("actor"),
        requestId: c.req.header("x-request-id"),
      }),
    );
  });

export default routes;
