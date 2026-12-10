import type { SourceTakeoverStarter } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { accountSource } from "@k2b/cloud/services";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { readSourceSnapshot, SnapshotRefused } from "../backend/accounts/snapshot";
import { previewSourceSwitch, readSourceSwitch, SourceSwitchUnavailable, startSourceSwitch } from "../backend/accounts/switch";

const ErrorSchema = z.object({ code: z.string(), message: z.string().optional() });
const errors = {
  403: jsonResponse(ErrorSchema, "Administrator access required"),
  409: jsonResponse(ErrorSchema, "FreeIPA is not ready, or Core refused"),
  503: jsonResponse(ErrorSchema, "FreeIPA or Core is unavailable"),
};

const SwitchSchema = z.object({
  id: z.uuid(),
  state: z.enum(["running", "switched", "failed"]),
  attempt: z.int(),
  reason: z.string().nullable(),
  lastReason: z.string().nullable(),
  message: z.string().nullable(),
  report: z.unknown().nullable(),
  syncError: z.string().nullable(),
  createdAt: z.string(),
});

const StartSchema = z.object({
  /** The ticket from Core's confirmation page; leave it out to finish a takeover that already committed. */
  ticket: z.string().min(16).max(128).optional().meta({ writeOnly: true }),
});

/** Who starts the takeover, for the audit records: the Core account, and the service account when an agent acts. */
export const startedByOf = (
  actor:
    | { kind: "user"; user: { id: string } }
    | { kind: "service_account"; serviceAccount: { id: string }; delegatedUser: { id: string } | null },
): SourceTakeoverStarter => {
  if (actor.kind === "user") return { userId: actor.user.id, serviceAccountId: null };
  return { userId: actor.delegatedUser?.id ?? null, serviceAccountId: actor.serviceAccount.id };
};

/**
 * The takeover of Core's FreeIPA accounts by this application. Administrators, also agents, start it; what decides is
 * the ticket an administrator gets on Core's confirmation page after a recent browser sign-in.
 */
const source = new Hono<AuthContext>()
  .use("*", rateLimit(), auth.requireRole("admin"))
  .get(
    "/preview",
    describeRoute({
      tags: ["Account source"],
      summary: "Preview the takeover",
      description:
        "What a takeover of the directory as it is now would change in Core, its fingerprint, and its size against the limit of one attempt. Core's confirmation page issues a ticket for exactly this fingerprint.",
      responses: { 200: jsonResponse(z.object({ preview: z.unknown(), skipped: z.unknown(), confirm: z.string() }), "Preview"), ...errors },
    }),
    async (c) => {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
      try {
        const previewed = await previewSourceSwitch(
          { source: accountSource, read: (observedAt) => readSourceSnapshot(observedAt, c.req.raw.signal) },
          new Date().toISOString(),
        ).catch((error: unknown) => {
          if (error instanceof SnapshotRefused) return { ok: false as const, code: "directory_refused", message: error.message };
          throw error;
        });
        if (!previewed.ok) return c.json({ code: previewed.code, message: previewed.message }, 409);
        const confirm = `/admin/sources/freeipa/confirm?fp=${previewed.preview.fingerprint}`;
        return c.json({ preview: previewed.preview, skipped: previewed.skipped, confirm });
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .post(
    "/switch",
    describeRoute({
      tags: ["Account source"],
      summary: "Start the takeover",
      description:
        "Starts the takeover in the application and answers at once; follow it with the switch status. One takeover runs at a time.",
      responses: { 202: jsonResponse(SwitchSchema, "Started"), ...errors },
    }),
    v("json", StartSchema),
    async (c) => {
      const started = await startSourceSwitch(c.req.valid("json").ticket ?? null, startedByOf(c.get("actor"))).catch((error: unknown) => {
        if (error instanceof SourceSwitchUnavailable) return error;
        throw error;
      });
      if (started instanceof SourceSwitchUnavailable) return c.json({ code: "switch_unavailable", message: started.message }, 503);
      if (!started) return c.json({ code: "switch_running", message: "A takeover is already running." }, 409);
      return c.json(started, 202);
    },
  )
  .get(
    "/switch/:id",
    describeRoute({
      tags: ["Account source"],
      summary: "Status of a takeover",
      responses: { 200: jsonResponse(SwitchSchema, "The takeover"), 404: jsonResponse(ErrorSchema, "No such takeover"), ...errors },
    }),
    v("param", z.object({ id: z.uuid() })),
    async (c) => {
      const found = await readSourceSwitch(c.req.valid("param").id);
      return found ? c.json(found) : c.json({ code: "not_found" }, 404);
    },
  );

export default source;
