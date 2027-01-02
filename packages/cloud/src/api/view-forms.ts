import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { expectUserBackedActor } from "../_internal/acting-user";
import { readBoundedJson } from "../_internal/bounded-json";
import { isPersonVisibleCapabilityAction, isPersonVisibleCapabilityQuery } from "../_internal/capabilities";
import { withCapabilityRequestTimeout } from "../_internal/capability-timeout";
import { getApp, getCapability } from "../_internal/registry";
import { isUnknownActionOutcome } from "../ai/action-review";
import { bindView, checkFormValues, formInput, validateBlocks } from "../blocks";
import { capabilityCallFromTool, capabilityInvocationBody, capabilityValueDigest } from "../capabilities/calls";
import {
  CAPABILITY_MAX_REQUEST_BYTES,
  CAPABILITY_MAX_RESULT_BYTES,
  CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
  CapabilityActionReviewDataSchema,
  CapabilityErrorSchema,
  capabilityActionPolicy,
  capabilityResultSchema,
} from "../contracts/capabilities";
import { pageViewLevel } from "../contracts/capability-view-level";
import type { ViewFormReply } from "../contracts/view-forms";
import { preferredLocale } from "../server/locale";
import { type AuthContext, auth, type RequestAuthority, requiresAuth } from "../server/middleware";
import { formAsk } from "./action-ask";
import type { CapabilityDispatchParams, dispatchCapability } from "./capabilities";
import { issueViewForm, readIssuedForm } from "./issued-forms";

const submission = z.strictObject({ id: z.uuid(), values: z.unknown(), confirmation: z.uuid().optional() });
type Dependencies = {
  getCapability?: typeof getCapability;
  getApp?: typeof getApp;
  dispatch: typeof dispatchCapability;
};

/** The app decided against the request itself. A 5xx or unreadable answer has no reason worth showing. */
const refused = (response: Response, result: Awaited<ReturnType<typeof readBoundedJson>>): Extract<ViewFormReply, { status: "failed" }> => {
  const error = response.status < 500 && result.ok ? CapabilityErrorSchema.safeParse(result.data) : undefined;
  return { status: "failed", ...(error?.success ? { message: error.data.message } : {}) };
};

async function submit(
  request: Request,
  authority: RequestAuthority,
  body: z.infer<typeof submission>,
  deps: Dependencies,
): Promise<ViewFormReply> {
  const saved = await readIssuedForm(authority, body.id);
  if (!saved) return { status: "expired" };
  const { appId, form, placement } = saved.issued;
  const checked = checkFormValues(form, body.values);
  if (!checked.ok) return { status: "invalid", errors: checked.errors };
  const entry = await (deps.getCapability ?? getCapability)(appId);
  if (!entry || entry.appId !== appId) return { status: "failed" };
  const then = form.then;
  const action =
    "action" in then
      ? entry.manifest.actions.find((op) => isPersonVisibleCapabilityAction(op) && then.action === `${appId}.action.${op.localId}`)
      : undefined;
  const operation =
    "query" in then
      ? entry.manifest.queries.find((op) => isPersonVisibleCapabilityQuery(op) && then.query === `${appId}.query.${op.localId}`)
      : action;
  if (!operation || operation.stream || operation.appCallers) return { status: "expired" };
  const call = capabilityCallFromTool(appId, operation, formInput(form, checked.values));
  const invocation = capabilityInvocationBody(call);
  if (new TextEncoder().encode(JSON.stringify(invocation)).byteLength > CAPABILITY_MAX_REQUEST_BYTES) return { status: "failed" };
  const headers = new Headers(request.headers);
  headers.delete("idempotency-key");
  const params: CapabilityDispatchParams = {
    ...invocation,
    request: new Request(request.url, { headers, signal: request.signal }),
    authority,
    origin: "http",
    locale: preferredLocale(request.headers),
    viewLevel: pageViewLevel(request.headers),
    kind: action ? "actions" : "queries",
    appId,
    capabilityId: operation.localId,
    ...(placement.host === "widget" ? { widget: { size: placement.size } } : {}),
    // Use the very operation whose policy we checked, including during a rolling upgrade.
    dependencies: { getCapability: async (id) => (id === appId ? entry : null), getApp: deps.getApp },
  };
  const dispatch = deps.dispatch;
  const policy = action && capabilityActionPolicy(entry.manifest, action.localId);
  // The person confirmed the fields they saw; a fixed value goes along unseen.
  const fixedInput = Object.keys(form.input ?? {}).length > 0;
  const ask = action && formAsk(policy, action, { fixedInput });
  // Without a proposal there is nothing to approve, so an asking Action never runs from a form.
  if (action && !action.review && ask) return { status: "failed" };
  if (action?.review) {
    const digest = capabilityValueDigest([call, policy ?? ask ?? null, action.schemaHash, action.revision ?? 1]);
    const previous = saved.issued.review;
    if (body.confirmation && (previous?.token !== body.confirmation || previous.input !== digest)) return { status: "expired" };
    const response = await dispatch({ ...params, review: true });
    const result = await readBoundedJson(response, CAPABILITY_MAX_REVIEW_RESPONSE_BYTES, request.signal);
    if (!response.ok || !result.ok) return refused(response, result);
    const review = CapabilityActionReviewDataSchema.safeParse(result.data);
    if (!review.success) return { status: "failed" };
    // A concrete review can require confirmation even for a normally silent Action.
    const reason = formAsk(policy, action, { fixedInput, review: review.data });
    const proposal = "sentence" in review.data && reason ? { ...review.data, ask: reason } : review.data;
    const snapshot = capabilityValueDigest(proposal);
    if ((body.confirmation || reason) && (!body.confirmation || previous?.snapshot !== snapshot)) {
      const confirmation = await saved.review(digest, snapshot);
      if (!confirmation) return { status: "expired" };
      return {
        status: "review",
        confirmation,
        review: proposal,
        appName: entry.appName,
        appIcon: entry.appIcon,
        label: form.submit,
      };
    }
  } else if (body.confirmation) return { status: "expired" };
  request.signal.throwIfAborted();
  if (action?.idempotency === "required") {
    const request = new Request(params.request);
    request.headers.set("idempotency-key", body.id);
    params.request = request;
  }
  if (action && !(await saved.take())) return { status: "expired" };
  try {
    const response = await dispatch(params);
    const result = await readBoundedJson(response, CAPABILITY_MAX_RESULT_BYTES, request.signal);
    if (!response.ok || !result.ok) {
      if (!action) return refused(response, result);
      // Only the app's own answer about this request proves that nothing ran; a cancelled or repeated one does not.
      if (!result.ok || response.status >= 500 || response.status === 499 || isUnknownActionOutcome(result.data))
        return { status: "unknown" };
      // This attempt spent the form and its idempotency key. Let the person correct the same form under a new ID.
      return { ...refused(response, result), formId: await issueViewForm(authority, appId, placement, [form]) };
    }
    const parsed = capabilityResultSchema(z.unknown(), { consumer: true }).safeParse(result.data);
    if (!parsed.success) return { status: action ? "unknown" : "failed" };
    const answer = parsed.data;
    const done = { status: "done", summary: answer.summary } as const;
    if (!answer.view) return action || (await saved.take()) ? done : { status: "expired" };
    const app = await (deps.getApp ?? getApp)(appId);
    if (!app || app.id !== appId) return action ? done : { status: "failed" };
    const view = bindView(answer.view, answer.data);
    const blocks = validateBlocks(view.blocks, placement.host, {
      appId,
      appPrefixes: app.routes,
      envelope: answer,
      ...(placement.host === "widget" ? { widgetSize: placement.size } : {}),
    });
    if (!action && !(await saved.take())) return { status: "expired" };
    const formId = await issueViewForm(authority, appId, placement, blocks);
    return { ...done, view: { version: 1, blocks }, formId };
  } catch {
    return { status: action ? "unknown" : "failed" };
  }
}

/** Mounted after the capability router's authentication and workload guard. */
export function createViewFormRoutes(deps: Dependencies) {
  const path = "/capabilities/v1/forms";
  return new Hono<AuthContext>().post(
    path,
    describeRoute({
      tags: ["Capabilities"],
      summary: "Submit a form issued in a preview or a widget",
      ...requiresAuth,
      description:
        "Send the session-bound form ID and values. Confirm a reviewed Action with the returned confirmation and unchanged values.",
      responses: {
        200: { description: "Field errors, approval, updated view or submission status" },
        400: { description: "Invalid form submission" },
        401: { description: "Authentication required" },
        403: { description: "A signed-in person is required" },
        413: { description: "Submission too large" },
        415: { description: "JSON required" },
      },
    }),
    async (c) => {
      expectUserBackedActor(c);
      c.header("Cache-Control", "private, no-store");
      if (c.get("credentialKind") !== "session" || c.get("actor").kind !== "user") return c.json({ status: "expired" }, 403);
      if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        return c.json({ status: "failed" }, 415);
      const raw = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES, c.req.raw.signal);
      if (!raw.ok) return c.json({ status: "failed" }, raw.reason === "too_large" ? 413 : 400);
      const body = submission.safeParse(raw.data);
      if (!body.success) return c.json({ status: "failed" }, 400);
      return withCapabilityRequestTimeout(c, "query", async () => {
        const reply = await submit(c.req.raw, auth.getAuthority(c), body.data, deps).catch((): ViewFormReply => ({ status: "failed" }));
        return c.json(reply);
      });
    },
  );
}
