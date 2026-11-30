import type { WidgetBlock, WidgetResponse } from "@k2b/cloud/contracts";
import {
  AccessEntrySchema,
  ErrorResponseSchema,
  GrantAccessSchema,
  MessageResponseSchema,
  type PermissionLevel,
  ServiceAccountCredentialSchema,
  UpdateAccessSchema,
} from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  err,
  fail,
  getLocale,
  getWidgetRequest,
  jsonResponse,
  middleware,
  ok,
  type Result,
  rateLimit,
  respond,
  respondMessage,
  v,
} from "@k2b/cloud/server";
import { coreSettings, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { ImageMetadataError } from "@k2b/cloud/services/image-metadata";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { venueAccessScopeFor } from "../access-control";
import {
  DateOverrideInputSchema,
  FeedbackEntrySchema,
  FeedbackInputSchema,
  FreeSignupInputSchema,
  MAX_MENU_IMAGE_BYTES,
  MAX_PUBLIC_MENU_ITEMS,
  MAX_PUBLIC_SECTIONS,
  MENU_IMAGE_INVALID,
  MENU_ITEM_LIMIT,
  OpeningRuleInputSchema,
  PUBLIC_SECTION_LIMIT,
  PublicSectionInputSchema,
  PublicSectionOrderSchema,
  PublicSectionPatchSchema,
  PublicSectionSchema,
  PublicStatusSchema,
  ShiftAssignmentSchema,
  ShiftTemplateBatchInputSchema,
  ShiftTemplateInputSchema,
  ShiftTemplateSchema,
  TemplateSignupInputSchema,
  UpcomingSlotSchema,
  VENUE_PAGE_MAX,
  VenueDashboardQuerySchema,
  VenueDashboardSchema,
  VenueInputSchema,
  VenuePageQuerySchema,
  VenueResourceIdSchema,
  VenueSchema,
  VenueTemplateCreateInputSchema,
  VenueTemplateSummarySchema,
} from "../contracts";
import { venueMessages } from "../messages";
import { venueService } from "../service";
import { notifyShiftCancelled } from "../shift-notices";
import { formatVenueDateTime } from "../time-format";

const MENU_IMAGE_DESCRIPTION = `A menu item's \`image\` is a WebP, PNG, JPEG, or GIF data URL of at most ${MAX_MENU_IMAGE_BYTES} bytes, which the save stores as a public file and replaces with the file's permanent address, or such an address of this venue. Anyone with that address can see the image. An item saved again unchanged keeps an image address it already had; an item the save adds or changes with any other web address, and any other image value, answers 422 with code \`${MENU_IMAGE_INVALID}\`. A new image without a configured object store answers 503 with code \`storage_not_configured\` and stores nothing.`;
const STORAGE_MISSING_DESCRIPTION =
  "A new menu image needs the object store, which this Cloud has not configured (`storage_not_configured`)";

const VenueIdParamSchema = z.object({ id: VenueResourceIdSchema });
const AccessParamSchema = z.object({ id: VenueResourceIdSchema, accessId: z.string().uuid() });
const ApiKeyParamSchema = z.object({ id: VenueResourceIdSchema, credentialId: z.string().uuid() });
const ResourceParamSchema = z.object({ id: VenueResourceIdSchema, resourceId: VenueResourceIdSchema });
const TemplateParamSchema = z.object({ id: VenueResourceIdSchema, templateId: VenueResourceIdSchema });
const AssignmentParamSchema = z.object({ id: VenueResourceIdSchema, assignmentId: VenueResourceIdSchema });
const PublicVenueParamSchema = z.object({ id: VenueResourceIdSchema });
const TokenParamSchema = z.object({ token: z.string().min(16).max(128) });
const VenueTemplateParamSchema = z.object({ templateId: z.string().min(1).max(80) });
const TemplateWeeksInputSchema = TemplateSignupInputSchema.extend({ weeks: z.number().int().min(1).max(12).default(4) });
const VenueApiKeySchema = ServiceAccountCredentialSchema.extend({
  permission: z.enum(["none", "read", "write", "admin"]),
});
const CreateVenueApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime().nullable().optional(),
  permission: z.enum(["read", "write", "admin"]).default("read"),
});
const CreateVenueApiKeyResponseSchema = z.object({
  credential: VenueApiKeySchema,
  token: z.string(),
});
const VenueSettingsContextSchema = VenueDashboardSchema.pick({
  venue: true,
  openingRules: true,
  overrides: true,
  templates: true,
}).extend({
  accessEntries: z.array(AccessEntrySchema),
  apiKeys: z.array(VenueApiKeySchema),
});

type VenueApiKey = z.infer<typeof VenueApiKeySchema>;
type UserBackedActor = AuthContext["Variables"]["user"];

const VENUE_APP_ID = "venue";
const VENUE_RESOURCE_TYPE = "venue";

const getUserBackedActor = (c: Context<AuthContext>): UserBackedActor | null => {
  const actor = c.get("actor");
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};

const requireUserBackedActor = (c: Context<AuthContext>) => {
  const user = getUserBackedActor(c);
  if (!user) return fail(err.forbidden("Venues require a user-backed actor for this action"));
  return ok(user);
};

const getVenueAccessSubject = (c: Context<AuthContext>) => venueAccessScopeFor(c.get("actor"), c.get("accessSubject"));

const requireVenue = async (c: Context<AuthContext>, publicId: string, permission: PermissionLevel) => {
  const subject = getVenueAccessSubject(c);
  if (!subject.ok) return subject;
  return venueService.venues.resolve(publicId, subject.data, permission);
};

const resolveOwned = async (
  table: "openingRules" | "overrides" | "templates" | "assignments" | "sections",
  venueId: string,
  id: string,
) => {
  const internalId = await venueService.publicResources.resolveOwned(table, venueId, id);
  return internalId ? ok(internalId) : fail(err.notFound("Venue resource"));
};

const projectResult = async <T, U>(result: Result<T>, project: (value: T) => Promise<U>): Promise<Result<U>> =>
  result.ok ? ok(await project(result.data)) : result;

const readVenue = async (c: Context<AuthContext>, id: string) => requireVenue(c, id, "read");
const writeVenue = async (c: Context<AuthContext>, id: string) => requireVenue(c, id, "write");
const adminVenue = async (c: Context<AuthContext>, id: string) => requireVenue(c, id, "admin");

const listVenueApiKeys = async (venueId: string): Promise<VenueApiKey[]> => {
  const [keys, accessEntries] = await Promise.all([
    serviceAccountCredentials.listOverview({
      pagination: { page: 1, perPage: 500 },
      filter: {
        serviceAccountKind: "resource_bound",
        credentialStatus: "active",
        appId: VENUE_APP_ID,
        resourceType: VENUE_RESOURCE_TYPE,
        resourceId: venueId,
      },
    }),
    venueService.access.list(venueId),
  ]);

  const permissionByServiceAccountId = new Map(
    accessEntries
      .filter((entry) => entry.principal.type === "service_account")
      .map((entry) => [(entry.principal as { type: "service_account"; serviceAccountId: string }).serviceAccountId, entry.permission]),
  );

  return keys.items.map((item) => {
    const permission = permissionByServiceAccountId.get(item.serviceAccount.id) ?? "none";
    const { serviceAccount: _serviceAccount, owner: _owner, ...credential } = item;
    return { ...credential, permission };
  });
};

const root = new Hono<AuthContext>().onError((error, c) => {
  if (error instanceof ImageMetadataError)
    return respond(c, { ok: false, error: venueMessages.resolve([getLocale(c)]).t.malformedImage, status: 422, code: error.code });
  throw error;
});
// biome-ignore format: check-service-api-contracts requires a leading `.use(...)` line before route handlers.
root
  .use(rateLimit());

export const venueTodayWidgetHandler = async (c: Context<AuthContext>) => {
  const { locale, t } = venueMessages.resolve([getLocale(c)]);
  const userResult = requireUserBackedActor(c);
  if (!userResult.ok) return c.body(null, 403);
  const user = userResult.data;
  // The widget shows one venue: the first by name the person can read.
  const [venue] = await venueService.venues.discover(user, { limit: 1 });
  if (!venue) return c.body(null, 204);

  const dashboard = await venueService.dashboard(venue, user);
  const [publicVenue] = await venueService.publicResources.projectVenues([venue]);
  const status = venue.publicEnabled ? await venueService.status(venue, new Date(), false, getLocale(c)) : null;
  const nextShift = dashboard.myUpcomingShifts[0];
  const missing = dashboard.slots.reduce((sum, slot) => sum + slot.missingPeople, 0);

  // Small shows whether the venue is open, medium adds the open shifts, large the person's next shift. Medium has
  // room for the open shifts only beside the status line, so it leaves out today's hours.
  const { size } = getWidgetRequest(c);
  const blocks: WidgetBlock[] = [
    {
      kind: "status",
      tone: status?.open ? "ok" : "info",
      title: status?.statusLabel ?? t.widgetStatusUnavailable,
      message: size === "medium" ? undefined : (status?.todayLabel ?? t.widgetNoStatus),
      icon: status?.open ? "ti ti-door-gate-open" : "ti ti-door",
      grow: size === "small",
    },
  ];
  // today's shifts with their staff, where the venue plans people for them: the question "is every shift covered?"
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: venue.timezone }).format(new Date());
  const hour = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: venue.timezone }).format(new Date(iso));
  const todaySlots = dashboard.slots.filter((slot) => slot.date === today && slot.minPeople > 0);
  const short = todaySlots.find((slot) => slot.missingPeople > 0);
  if (size !== "small" && todaySlots.length > 0)
    blocks.splice(0, blocks.length, {
      kind: "list",
      items: todaySlots.slice(0, size === "large" ? 6 : 3).map((slot) => ({
        label: slot.template.title,
        meta: `${hour(slot.startsAt)}–${hour(slot.endsAt)}`,
        units: { filled: Math.min(slot.assignedCount, slot.minPeople, 24), total: Math.min(slot.minPeople, 24) },
        href: `/app/venue/${publicVenue!.id}`,
      })),
    });
  else if (size !== "small")
    blocks.push({
      kind: "stat",
      label: t.widgetOpenRegistrations,
      value: missing,
      sub: t.widgetRegistrationNeeded({ count: missing }),
      accent: missing > 0 ? { tone: "amber", icon: "ti ti-user-plus" } : { tone: "emerald", icon: "ti ti-check" },
    });
  if (size === "large")
    blocks.push(
      nextShift
        ? {
            kind: "list",
            items: [
              {
                icon: "ti ti-calendar-event",
                label: t.widgetNextShift,
                sub: formatVenueDateTime(nextShift.startsAt, venue.timezone, locale),
                href: `/app/venue/${publicVenue!.id}`,
              },
            ],
          }
        : { kind: "placeholder", title: t.widgetNoUpcoming, icon: "ti ti-calendar-off" },
    );
  const response: WidgetResponse = {
    title: venue.name,
    ...(short ? { headline: t.widgetShiftShort({ shift: short.template.title, count: short.missingPeople }) } : {}),
    icon: venue.icon || "ti ti-building-carousel",
    href: `/app/venue/${publicVenue!.id}`,
    meta: status?.statusLabel ?? t.widgetVenue,
    blocks,
  };
  return respond(c, ok(response));
};

const widgetRoutes = new Hono<AuthContext>().get("/today", auth.requireRole("authenticated"), venueTodayWidgetHandler);

const CalendarLinkSchema = z.object({ href: z.string() });

const calendarRoutes = new Hono<AuthContext>()
  .get("/my", auth.requireRole("authenticated"), auth.requireOAuthScope("write", "admin"), async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    return respond(c, ok({ href: await venueService.ical.url(await venueService.ical.getOrCreateToken(user.data.id)) }));
  })
  .post(
    "/my/renew",
    describeRoute({
      tags: ["Venues:Calendar"],
      summary: "Renew personal calendar link",
      description: "Replace the caller's personal iCal subscription link with a new one. The previous `.ics` URL answers 404 from then on.",
      responses: {
        200: jsonResponse(CalendarLinkSchema, "New calendar link"),
        403: jsonResponse(ErrorResponseSchema, "The caller is not a user"),
      },
    }),
    auth.requireRole("authenticated"),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      return respond(c, ok({ href: await venueService.ical.url(await venueService.ical.renewToken(user.data.id)) }));
    },
  )
  .get("/:token", v("param", TokenParamSchema), async (c) => {
    const raw = c.req.valid("param").token;
    const token = raw.endsWith(".ics") ? raw.slice(0, -4) : raw;
    const userId = await venueService.ical.getUserIdByToken(token);
    if (!userId) return respond(c, fail(err.notFound("Calendar")));
    const [baseUrl, locale] = await Promise.all([coreSettings.get<string>("app.url"), coreSettings.get<string>("app.locale")]);
    const content = await venueService.ical.generateUser(userId, baseUrl, locale);
    return c.text(content, 200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="venue-shifts.ics"',
    });
  });

const venueTemplateRoutes = new Hono<AuthContext>()
  .use(auth.requireRole("authenticated"))
  .get(
    "/",
    describeRoute({
      tags: ["Venues:Templates"],
      summary: "List built-in venue templates",
      responses: { 200: jsonResponse(z.array(VenueTemplateSummarySchema), "Templates") },
    }),
    (c) => respond(c, ok(venueService.venueTemplates.list(getLocale(c)))),
  )
  .post(
    "/:templateId",
    describeRoute({
      tags: ["Venues:Templates"],
      summary: "Create a venue from a built-in template",
      description:
        "Without a slug, the venue gets a free one derived from its name. A slug another venue uses answers 409, as when creating a blank venue.",
      responses: {
        201: jsonResponse(VenueSchema, "Created venue"),
        400: jsonResponse(ErrorResponseSchema, "Invalid template"),
        404: jsonResponse(ErrorResponseSchema, "Template not found"),
        409: jsonResponse(ErrorResponseSchema, "Venue slug already in use"),
      },
    }),
    v("param", VenueTemplateParamSchema),
    v("json", VenueTemplateCreateInputSchema),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const created = await venueService.venueTemplates.instantiate(
        c.req.valid("param").templateId,
        c.req.valid("json"),
        user.data,
        getLocale(c),
      );
      return respond(
        c,
        await projectResult(created, async (venue) => (await venueService.publicResources.projectVenues([venue]))[0]!),
        201,
      );
    },
  );

const publicRoutes = new Hono<AuthContext>()
  .get(
    "/:id/status",
    describeRoute({
      tags: ["Public"],
      summary: "Get public venue status",
      responses: {
        200: jsonResponse(PublicStatusSchema, "Public venue status"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", PublicVenueParamSchema),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const status = await venueService.publicStatus(c.req.valid("param").id, new Date(), getLocale(c));
      return status
        ? respond(c, ok(await venueService.publicResources.projectPublicStatus(status)))
        : respond(c, fail(err.notFound("Venue")));
    },
  )
  .post(
    "/:id/feedback",
    rateLimit({ limitPerSecond: 1, windowSecs: 60, keyBy: "ip" }),
    v("param", PublicVenueParamSchema),
    v("json", FeedbackInputSchema),
    async (c) => {
      const venue = await venueService.venues.getByShortId(c.req.valid("param").id);
      if (!venue || !venue.publicEnabled) return respond(c, fail(err.notFound("Venue")));
      const created = await venueService.feedback.create(venue.id, c.req.valid("json"));
      return respond(
        c,
        await projectResult(created, async (entry) => (await venueService.publicResources.projectFeedbackEntries([entry]))[0]!),
        201,
      );
    },
  );

const venueRoutes = new Hono<AuthContext>()
  .use("/", middleware.noTransform())
  .use("/:id/dashboard", middleware.noTransform())
  // Access entries keep the live display names of people denied the venue next to its private notes.
  .use("/:id/settings-context", middleware.noTransform())
  .use("/:id/settings-context/*", middleware.noTransform())
  .use("/:id/dashboard/*", middleware.noTransform())
  .use("*", auth.requireRole("authenticated"))
  .get(
    "/",
    describeRoute({
      tags: ["Venues"],
      summary: "List accessible venues",
      description: `One page of the venues the caller can read, newest first: \`limit\` (${VENUE_PAGE_MAX} at most and by default) and \`offset\` page through them, \`q\` searches names and slugs. A page shorter than \`limit\` is the last.`,
      responses: { 200: jsonResponse(z.object({ venues: z.array(VenueSchema).max(VENUE_PAGE_MAX) }), "One page of accessible venues") },
    }),
    v("query", VenuePageQuerySchema),
    async (c) => {
      const subject = getVenueAccessSubject(c);
      if (!subject.ok) return respond(c, subject);
      const page = c.req.valid("query");
      const venues = await venueService.venues.list(subject.data, {
        limit: page.limit ?? VENUE_PAGE_MAX,
        offset: page.offset,
        query: page.q,
      });
      return respond(c, ok({ venues: await venueService.publicResources.projectVenues(venues) }));
    },
  )
  .post(
    "/",
    describeRoute({
      tags: ["Venues"],
      summary: "Create venue",
      responses: {
        201: jsonResponse(VenueSchema, "Created venue"),
        400: jsonResponse(ErrorResponseSchema, "Invalid venue"),
        422: jsonResponse(ErrorResponseSchema, "Malformed image"),
        409: jsonResponse(ErrorResponseSchema, "Venue slug already in use"),
      },
    }),
    v("json", VenueInputSchema),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const created = await venueService.venues.create(c.req.valid("json"), user.data);
      return respond(
        c,
        await projectResult(created, async (venue) => (await venueService.publicResources.projectVenues([venue]))[0]!),
        201,
      );
    },
  )
  .get("/:id/dashboard", v("param", VenueIdParamSchema), v("query", VenueDashboardQuerySchema), async (c) => {
    const venue = await readVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    return respond(
      c,
      ok(
        await venueService.publicResources.projectDashboard(
          await venueService.dashboard(venue.data, getUserBackedActor(c), c.req.valid("query")),
        ),
      ),
    );
  })
  .get(
    "/:id/settings-context",
    describeRoute({
      tags: ["Venues"],
      summary: "Load venue settings context",
      responses: { 200: jsonResponse(VenueSettingsContextSchema, "Venue settings context") },
    }),
    v("param", VenueIdParamSchema),
    async (c) => {
      const venue = await readVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const isAdmin = venue.data.permission === "admin";
      const [openingRules, overrides, templates, accessEntries, apiKeys] = await Promise.all([
        venueService.openingRules.list(venue.data.id),
        venueService.overrides.list(venue.data.id),
        venueService.templates.list(venue.data.id),
        isAdmin ? venueService.access.list(venue.data.id, venue.data.permission) : Promise.resolve([]),
        isAdmin ? listVenueApiKeys(venue.data.id) : Promise.resolve([]),
      ]);
      return respond(
        c,
        ok({
          venue: (await venueService.publicResources.projectVenues([venue.data]))[0]!,
          openingRules: await venueService.publicResources.projectOpeningRules(openingRules),
          overrides: await venueService.publicResources.projectOverrides(overrides),
          templates: await venueService.publicResources.projectTemplates(templates),
          accessEntries,
          apiKeys,
        }),
      );
    },
  )
  .get(
    "/:id/public-preview",
    describeRoute({
      tags: ["Venues"],
      summary: "Preview the public page",
      description:
        "What the public status route would return for this venue, also while its public page is switched off: status, hours, changed hours, staffed openings, and the sections visitors see. Requires admin permission.",
      responses: {
        200: jsonResponse(PublicStatusSchema, "The public page as visitors would see it"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const status = await venueService.status(venue.data, new Date(), true, getLocale(c));
      return respond(c, ok(await venueService.publicResources.projectPublicStatus(status)));
    },
  )
  .patch(
    "/:id",
    describeRoute({
      tags: ["Venues"],
      summary: "Update venue",
      responses: { 200: jsonResponse(VenueSchema, "Updated venue"), 422: jsonResponse(ErrorResponseSchema, "Malformed image") },
    }),
    v("param", VenueIdParamSchema),
    v("json", VenueInputSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const updated = await venueService.venues.update(venue.data.id, c.req.valid("json"));
      return respond(c, await projectResult(updated, async (value) => (await venueService.publicResources.projectVenues([value]))[0]!));
    },
  )
  .delete(
    "/:id",
    describeRoute({
      tags: ["Venues"],
      summary: "Delete venue",
      description: "Delete a venue and all venue-owned data. Requires admin permission.",
      responses: {
        200: jsonResponse(MessageResponseSchema, "Venue deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      return respondMessage(c, venueService.venues.delete(venue.data.id), "Venue deleted");
    },
  )
  .get("/:id/access", v("param", VenueIdParamSchema), async (c) => {
    const venue = await adminVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    return respond(c, ok({ entries: await venueService.access.list(venue.data.id, venue.data.permission) }));
  })
  .post("/:id/access", v("param", VenueIdParamSchema), v("json", GrantAccessSchema), async (c) => {
    const venue = await adminVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    const body = c.req.valid("json");
    const subject = getVenueAccessSubject(c);
    if (!subject.ok) return respond(c, subject);
    return respond(c, () => venueService.access.grant(venue.data.id, body.principal, body.permission, subject.data), 201);
  })
  .patch("/:id/access/:accessId", v("param", AccessParamSchema), v("json", UpdateAccessSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const subject = getVenueAccessSubject(c);
    if (!subject.ok) return respond(c, subject);
    const { permission } = c.req.valid("json");
    return respond(c, () => venueService.access.update(venue.data.id, param.accessId, permission, subject.data, getLocale(c)));
  })
  .delete("/:id/access/:accessId", v("param", AccessParamSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const subject = getVenueAccessSubject(c);
    if (!subject.ok) return respond(c, subject);
    return respond(c, () => venueService.access.revoke(venue.data.id, param.accessId, subject.data, getLocale(c)));
  })
  .get(
    "/:id/api-keys",
    describeRoute({
      tags: ["Venues"],
      summary: "List venue API keys",
      responses: {
        200: jsonResponse(z.object({ items: z.array(VenueApiKeySchema) }), "Venue API keys"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      return respond(c, ok({ items: await listVenueApiKeys(venue.data.id) }));
    },
  )
  .post(
    "/:id/api-keys",
    // A resource API key outlives the phone: the mobile app cannot create one.
    auth.rejectAppSession,
    describeRoute({
      tags: ["Venues"],
      summary: "Create venue API key",
      description: "Create a resource-bound API key for this venue. The raw token is returned once. Requires admin permission.",
      responses: {
        201: jsonResponse(CreateVenueApiKeyResponseSchema, "Venue API key created"),
        400: jsonResponse(ErrorResponseSchema, "Failed to create API key"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    v("json", CreateVenueApiKeySchema),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const data = c.req.valid("json");
      const subject = getVenueAccessSubject(c);
      if (!subject.ok) return respond(c, subject);

      return respond(
        c,
        async () => {
          const serviceAccount = await serviceAccounts.createResourceBound({
            name: `${venue.data.name} API key: ${data.name}`,
            appId: VENUE_APP_ID,
            resourceType: VENUE_RESOURCE_TYPE,
            resourceId: venue.data.id,
            createdBy: user.data.id,
          });
          if (!serviceAccount.ok) return serviceAccount;

          const cleanupServiceAccount = async () => {
            await serviceAccounts.delete({ id: serviceAccount.data.id });
          };

          const access = await venueService.access
            .grant(venue.data.id, { type: "service_account", serviceAccountId: serviceAccount.data.id }, data.permission, subject.data)
            .catch(async (error: unknown) => {
              await cleanupServiceAccount();
              throw error;
            });
          if (!access.ok) {
            await cleanupServiceAccount();
            return access;
          }

          const created = await serviceAccountCredentials.createResourceApiToken({
            serviceAccountId: serviceAccount.data.id,
            actor: user.data,
            name: data.name,
            expiresAt: data.expiresAt ?? null,
            scopes: [data.permission],
          });
          if (!created.ok) {
            await cleanupServiceAccount();
            return created;
          }

          return ok({
            credential: {
              ...created.data.credential,
              permission: access.data.permission,
            },
            token: created.data.token,
          });
        },
        201,
      );
    },
  )
  .delete(
    "/:id/api-keys/:credentialId",
    describeRoute({
      tags: ["Venues"],
      summary: "Revoke venue API key",
      responses: {
        200: jsonResponse(MessageResponseSchema, "Venue API key revoked"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "API key not found"),
      },
    }),
    v("param", ApiKeyParamSchema),
    async (c) => {
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const param = c.req.valid("param");
      const venue = await adminVenue(c, param.id);
      if (!venue.ok) return respond(c, venue);

      return respond(c, async () => {
        const keys = await listVenueApiKeys(venue.data.id);
        if (!keys.some((key) => key.id === param.credentialId)) return fail(err.notFound("API key"));
        const revoked = await serviceAccountCredentials.revoke({ credentialId: param.credentialId, actor: user.data });
        if (!revoked.ok) return revoked;
        return ok({ message: "API key revoked." });
      });
    },
  )
  .post("/:id/opening-rules", v("param", VenueIdParamSchema), v("json", OpeningRuleInputSchema), async (c) => {
    const venue = await adminVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    const created = await venueService.openingRules.create(venue.data.id, c.req.valid("json"));
    return respond(
      c,
      await projectResult(created, async (value) => (await venueService.publicResources.projectOpeningRules([value]))[0]!),
      201,
    );
  })
  .patch("/:id/opening-rules/:resourceId", v("param", ResourceParamSchema), v("json", OpeningRuleInputSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("openingRules", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    const updated = await venueService.openingRules.update(venue.data.id, resource.data, c.req.valid("json"));
    return respond(c, await projectResult(updated, async (value) => (await venueService.publicResources.projectOpeningRules([value]))[0]!));
  })
  .delete("/:id/opening-rules/:resourceId", v("param", ResourceParamSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("openingRules", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    return respond(c, () => venueService.openingRules.delete(venue.data.id, resource.data));
  })
  .post("/:id/overrides", v("param", VenueIdParamSchema), v("json", DateOverrideInputSchema), async (c) => {
    const venue = await adminVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    const saved = await venueService.overrides.upsert(venue.data.id, c.req.valid("json"));
    return respond(c, await projectResult(saved, async (value) => (await venueService.publicResources.projectOverrides([value]))[0]!), 201);
  })
  .patch("/:id/overrides/:resourceId", v("param", ResourceParamSchema), v("json", DateOverrideInputSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("overrides", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    const updated = await venueService.overrides.update(venue.data.id, resource.data, c.req.valid("json"));
    return respond(c, await projectResult(updated, async (value) => (await venueService.publicResources.projectOverrides([value]))[0]!));
  })
  .delete("/:id/overrides/:resourceId", v("param", ResourceParamSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("overrides", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    return respond(c, () => venueService.overrides.delete(venue.data.id, resource.data));
  })
  .post(
    "/:id/templates",
    describeRoute({
      tags: ["Venues"],
      summary: "Create a weekly or one-off shift",
      description:
        "Omitted or null date repeats weekly and requires weekday. A date plans one shift and derives weekday; a supplied weekday must agree. One-off dates must be from today through 366 days ahead in the venue time zone. Requires admin permission.",
      responses: { 201: jsonResponse(ShiftTemplateSchema, "Created shift"), 400: jsonResponse(ErrorResponseSchema, "Invalid shift") },
    }),
    v("param", VenueIdParamSchema),
    v("json", ShiftTemplateInputSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const created = await venueService.templates.create(venue.data.id, c.req.valid("json"));
      return respond(
        c,
        await projectResult(created, async (value) => (await venueService.publicResources.projectTemplates([value]))[0]!),
        201,
      );
    },
  )
  .post(
    "/:id/templates/batch",
    describeRoute({
      tags: ["Venues"],
      summary: "Create several weekly or one-off shifts",
      description:
        "Create up to seven weekly or one-off shifts in one transaction, for example the same shift on several weekdays or specific dates. One-off dates must be from today through 366 days ahead in the venue time zone. When one template is invalid, none is created. Requires admin permission.",
      responses: {
        201: jsonResponse(z.array(ShiftTemplateSchema), "Created shift templates, in request order"),
        400: jsonResponse(ErrorResponseSchema, "Invalid shift template"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    v("json", ShiftTemplateBatchInputSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const created = await venueService.templates.createMany(venue.data.id, c.req.valid("json").templates);
      return respond(c, await projectResult(created, (values) => venueService.publicResources.projectTemplates(values)), 201);
    },
  )
  .patch(
    "/:id/templates/:resourceId",
    describeRoute({
      tags: ["Venues"],
      summary: "Update a weekly or one-off shift",
      description:
        "Replace the shift settings without switching between weekly and one-off. Include the stored date for one-off shifts; changing it derives weekday and requires a date from today through 366 days ahead in the venue time zone. Requires admin permission.",
      responses: {
        200: jsonResponse(ShiftTemplateSchema, "Updated shift"),
        400: jsonResponse(ErrorResponseSchema, "Invalid shift"),
        404: jsonResponse(ErrorResponseSchema, "Shift not found"),
      },
    }),
    v("param", ResourceParamSchema),
    v("json", ShiftTemplateInputSchema),
    async (c) => {
      const param = c.req.valid("param");
      const venue = await adminVenue(c, param.id);
      if (!venue.ok) return respond(c, venue);
      const resource = await resolveOwned("templates", venue.data.id, param.resourceId);
      if (!resource.ok) return respond(c, resource);
      const updated = await venueService.templates.update(venue.data.id, resource.data, c.req.valid("json"));
      return respond(c, await projectResult(updated, async (value) => (await venueService.publicResources.projectTemplates([value]))[0]!));
    },
  )
  .delete("/:id/templates/:resourceId", v("param", ResourceParamSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("templates", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    return respond(c, () => venueService.templates.delete(venue.data.id, resource.data));
  })
  .post("/:id/templates/:templateId/signup", v("param", TemplateParamSchema), v("json", TemplateSignupInputSchema), async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const param = c.req.valid("param");
    const venue = await writeVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    if (venue.data.signupMode === "free") return respond(c, fail(err.badInput("Shift signup is disabled for this venue")));
    const template = await resolveOwned("templates", venue.data.id, param.templateId);
    if (!template.ok) return respond(c, template);
    const created = await venueService.assignments.signupTemplate(venue.data, template.data, c.req.valid("json"), user.data);
    return respond(
      c,
      await projectResult(created, async (value) => (await venueService.publicResources.projectAssignments([value]))[0]!),
      201,
    );
  })
  .post("/:id/templates/:templateId/signup-weeks", v("param", TemplateParamSchema), v("json", TemplateWeeksInputSchema), async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const param = c.req.valid("param");
    const venue = await writeVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    if (venue.data.signupMode === "free") return respond(c, fail(err.badInput("Shift signup is disabled for this venue")));
    const template = await resolveOwned("templates", venue.data.id, param.templateId);
    if (!template.ok) return respond(c, template);
    const body = c.req.valid("json");
    const created = await venueService.assignments.signupTemplateWeeks(venue.data, template.data, body.date, body.weeks, user.data);
    return respond(c, await projectResult(created, (values) => venueService.publicResources.projectAssignments(values)), 201);
  })
  .post("/:id/free-signup", v("param", VenueIdParamSchema), v("json", FreeSignupInputSchema), async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const venue = await writeVenue(c, c.req.valid("param").id);
    if (!venue.ok) return respond(c, venue);
    if (venue.data.signupMode === "templates") return respond(c, fail(err.badInput("Free signup is disabled for this venue")));
    const created = await venueService.assignments.signupFree(venue.data.id, c.req.valid("json"), user.data);
    return respond(
      c,
      await projectResult(created, async (value) => (await venueService.publicResources.projectAssignments([value]))[0]!),
      201,
    );
  })
  .delete("/:id/assignments/:assignmentId", v("param", AssignmentParamSchema), async (c) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const param = c.req.valid("param");
    const venue = await readVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const assignment = await resolveOwned("assignments", venue.data.id, param.assignmentId);
    if (!assignment.ok) return respond(c, assignment);
    const canAdmin = hasAdminPermission(venue.data.permission);
    const cancelled = await venueService.assignments.cancel(venue.data.id, assignment.data, user.data, canAdmin);
    if (!cancelled.ok) return respond(c, cancelled);
    await notifyShiftCancelled({ venue: venue.data, cancelled: cancelled.data, actor: user.data });
    return respond(c, ok());
  })
  .post(
    "/:id/sections",
    describeRoute({
      tags: ["Venues"],
      summary: "Create public section",
      description: `Requires admin permission. A venue stores at most ${MAX_PUBLIC_SECTIONS} sections and ${MAX_PUBLIC_MENU_ITEMS} menu items in all its menus together, drafts included; a section past either limit answers 422 with code \`${PUBLIC_SECTION_LIMIT}\` or \`${MENU_ITEM_LIMIT}\` and stores nothing. ${MENU_IMAGE_DESCRIPTION}`,
      responses: {
        201: jsonResponse(PublicSectionSchema, "Created public section"),
        400: jsonResponse(ErrorResponseSchema, "Invalid section"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        422: jsonResponse(
          ErrorResponseSchema,
          "Malformed image (`MALFORMED_IMAGE`), an image that is not allowed (`MENU_IMAGE_INVALID`), or the venue's section or menu item limit is reached",
        ),
        503: jsonResponse(ErrorResponseSchema, STORAGE_MISSING_DESCRIPTION),
      },
    }),
    v("param", VenueIdParamSchema),
    v("json", PublicSectionInputSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const created = await venueService.sections.create(venue.data.id, c.req.valid("json"), getLocale(c));
      return respond(
        c,
        await projectResult(created, async (value) => (await venueService.publicResources.projectSections([value]))[0]!),
        201,
      );
    },
  )
  .put(
    "/:id/sections/order",
    describeRoute({
      tags: ["Venues"],
      summary: "Reorder public sections",
      description:
        "Set the order of the venue's public sections in one transaction. `sectionIds` lists every section of the venue exactly once, first to last. A list that misses a section or repeats one changes nothing and answers 400; a section of another venue answers 404. Requires admin permission.",
      responses: {
        200: jsonResponse(z.array(PublicSectionSchema), "Every section of the venue in its new order"),
        400: jsonResponse(ErrorResponseSchema, "The list does not name every section exactly once"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Venue or section not found"),
      },
    }),
    v("param", VenueIdParamSchema),
    v("json", PublicSectionOrderSchema),
    async (c) => {
      const venue = await adminVenue(c, c.req.valid("param").id);
      if (!venue.ok) return respond(c, venue);
      const ids = await venueService.publicResources.resolveMany("sections", c.req.valid("json").sectionIds);
      if (!ids) return respond(c, fail(err.notFound("Public section")));
      const reordered = await venueService.sections.reorder(venue.data.id, ids);
      return respond(c, await projectResult(reordered, (values) => venueService.publicResources.projectSections(values)));
    },
  )
  .patch(
    "/:id/sections/:resourceId",
    describeRoute({
      tags: ["Venues"],
      summary: "Update public section",
      description: `Change only the fields in the body. Omitted fields keep their stored value: an edit keeps a draft (\`enabled: false\`) off the public page and keeps its position. Requires admin permission. A change that adds menu items past the venue's ${MAX_PUBLIC_MENU_ITEMS} in all menus together answers 422 with code \`${MENU_ITEM_LIMIT}\` and changes nothing; a change that adds none always saves. ${MENU_IMAGE_DESCRIPTION}`,
      responses: {
        422: jsonResponse(
          ErrorResponseSchema,
          "Malformed image (`MALFORMED_IMAGE`), an image that is not allowed (`MENU_IMAGE_INVALID`), or the venue's menu item limit is reached",
        ),
        503: jsonResponse(ErrorResponseSchema, STORAGE_MISSING_DESCRIPTION),
        200: jsonResponse(PublicSectionSchema, "Updated section"),
        400: jsonResponse(ErrorResponseSchema, "Invalid section"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Section not found"),
      },
    }),
    v("param", ResourceParamSchema),
    v("json", PublicSectionPatchSchema),
    async (c) => {
      const param = c.req.valid("param");
      const venue = await adminVenue(c, param.id);
      if (!venue.ok) return respond(c, venue);
      const resource = await resolveOwned("sections", venue.data.id, param.resourceId);
      if (!resource.ok) return respond(c, resource);
      const updated = await venueService.sections.update(venue.data.id, resource.data, c.req.valid("json"), getLocale(c));
      return respond(c, await projectResult(updated, async (value) => (await venueService.publicResources.projectSections([value]))[0]!));
    },
  )
  .delete("/:id/sections/:resourceId", v("param", ResourceParamSchema), async (c) => {
    const param = c.req.valid("param");
    const venue = await adminVenue(c, param.id);
    if (!venue.ok) return respond(c, venue);
    const resource = await resolveOwned("sections", venue.data.id, param.resourceId);
    if (!resource.ok) return respond(c, resource);
    return respond(c, () => venueService.sections.delete(venue.data.id, resource.data));
  });

const hasAdminPermission = (permission: PermissionLevel | undefined): boolean => permission === "admin";

const app = root
  .route("/widget", widgetRoutes)
  .route("/calendar", calendarRoutes)
  .route("/templates", venueTemplateRoutes)
  .route("/public", publicRoutes)
  .route("/venues", venueRoutes)
  .get(
    "/schema",
    describeRoute({
      tags: ["Meta"],
      summary: "Venue schemas",
      responses: {
        200: jsonResponse(
          z.object({
            venue: VenueSchema,
            dashboard: VenueDashboardSchema,
            slot: UpcomingSlotSchema,
            assignment: ShiftAssignmentSchema,
            feedback: FeedbackEntrySchema,
            access: AccessEntrySchema,
            message: MessageResponseSchema,
          }),
          "Schema references",
        ),
      },
    }),
    (c) => respond(c, ok({ message: "Venue API" })),
  );

export default app;
export type ApiType = typeof app;
