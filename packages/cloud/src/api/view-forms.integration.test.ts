import { expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { valkeySuite } from "../../../../scripts/fixtures/test-infra";
import { person } from "../_internal/define-app.test-fixture";
import type { FormFieldError, ViewForm } from "../blocks";
import { resultForViewLevel } from "../blocks/view-level";
import type { CapabilityActionManifest } from "../contracts/capabilities";
import type { CapabilityActionPolicy } from "../contracts/capability-calls";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import { ViewFormReplySchema } from "../contracts/view-forms";
import type { AuthContext, RequestAuthority } from "../server";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { type CapabilityDispatchParams, createCapabilityRoutes } from "./capabilities";
import { issueViewForm } from "./issued-forms";
import { createSearchPreviewRoutes } from "./search-preview";
import { createViewFormRoutes } from "./view-forms";

const who = (sid: string): RequestAuthority => ({
  credentialKind: "session",
  actor: { kind: "user", user: person },
  accessSubject: { type: "user", userId: person.id },
  scopes: [],
  credentialProof: { kind: "session", userId: person.id, sid, authEpoch: 1, expiresAt: "2099-01-01T00:00:00Z" },
});
const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
  const user = who(c.req.header("session-id") ?? "first");
  c.set("actor", user.actor);
  c.set("user", person);
  c.set("credentialKind", "session");
  c.set("accessSubject", user.accessSubject);
  c.set("credentialProof", user.credentialProof);
  await next();
};
const form: ViewForm = {
  kind: "Form",
  id: "amount",
  title: "Amount",
  fields: [{ kind: "number", name: "amount", label: "Amount", required: true, min: 1 }],
  submit: "Save",
  input: { item: "i1" },
  then: { action: "demo.action.save" },
};
const reviewData = {
  locale: "en",
  sentence: { action: "Save this amount", running: "Saving", done: "Saved", confirm: "Save", decline: "Cancel" },
  slots: {},
  scope: "item:i1",
};
const op = { title: "Save", description: "Save an item", openWorld: false, dataSchema: {}, inputSchema: {}, schemaHash: "a".repeat(64) };
const app: CapabilityRegistryEntry = {
  appId: "demo",
  appName: "Demo",
  appIcon: "ti ti-box",
  appDescription: "Test",
  endpoint: "http://demo/api/_internal/capabilities/v1",
  manifest: {
    protocolVersion: 3,
    appId: "demo",
    manifestHash: "b".repeat(64),
    types: [{ localId: "item", title: "Item", description: "Item", reader: "read" }],
    queries: [
      { ...op, localId: "read" },
      { ...op, localId: "lookup", target: "item" },
    ],
    commands: [],
    actions: [{ ...op, localId: "save", target: "item", review: true, destructive: true, idempotency: "required" }],
    policies: { save: { ask: "cannot_undo" } },
  },
};
/** The same Action with another policy and other declared effects. */
const changed = (
  policy: CapabilityActionPolicy | undefined,
  effect: Partial<Pick<CapabilityActionManifest, "approval" | "destructive" | "openWorld" | "review">>,
): CapabilityRegistryEntry => ({
  ...app,
  manifest: {
    ...app.manifest,
    actions: app.manifest.actions.map((op) => ({ ...op, target: undefined, destructive: false, openWorld: false, ...effect })),
    policies: policy ? { save: policy } : undefined,
  },
});
const getApp = async () => ({
  id: "demo",
  name: "Demo",
  description: "",
  icon: "ti ti-box",
  baseUrl: "http://demo",
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
  routes: ["/app/demo"],
});
const issue = (then: ViewForm["then"] = form.then) =>
  issueViewForm(who("first"), "demo", { host: "widget", size: "small" }, [{ ...form, then }]);
function fixture(entry = app, respond?: (params: CapabilityDispatchParams) => Response) {
  const calls: CapabilityDispatchParams[] = [];
  const routes = new Hono<AuthContext>().use(authenticate).route(
    "/",
    createViewFormRoutes({
      getApp,
      getCapability: async () => entry,
      dispatch: async (params) => {
        calls.push(params);
        if (respond) return respond(params);
        return Response.json(
          params.review
            ? reviewData
            : { data: { private: "not presented" }, view: { version: 1, blocks: [{ kind: "Text", text: "Saved" }] } },
        );
      },
    }),
  );
  const send = async (body: unknown, session = "first") =>
    routes.request("/capabilities/v1/forms", {
      method: "POST",
      headers: { "content-type": "application/json", "session-id": session, "idempotency-key": "foreign" },
      body: JSON.stringify(body),
    });
  const submit = async (body: unknown, session?: string) => ViewFormReplySchema.parse(await (await send(body, session)).json());
  return { calls, send, submit };
}

const suite = valkeySuite();
suite("issued view submissions", () => {
  test("the mounted route rejects anonymous calls before reading or dispatching a form", async () => {
    const result = await createCapabilityRoutes().request("/capabilities/v1/forms", { method: "POST" });
    expect(result.status).toBe(401);
  });
  test("a preview issues a nested form and never accepts a replacement operation, target, or session", async () => {
    const routes = createSearchPreviewRoutes(
      {
        authenticate,
        getCapability: async () => app,
        getApp,
        dispatch: async () =>
          Response.json({
            data: {},
            view: { version: 1, blocks: [{ kind: "Section", title: "Edit", children: [form] }] },
          }),
      },
      8000,
    );
    const preview = await routes.request("/search/preview?type=demo.item&id=i1");
    const { formId: id } = z.object({ formId: z.uuid() }).parse(await preview.json());
    const { send, submit, calls } = fixture();
    const body = { id, values: { amount: 2 } };
    expect((await send({ ...body, then: { action: "demo.action.save" } })).status).toBe(400);
    expect(await submit(body, "other")).toEqual({ status: "expired" });
    expect(await submit({ id, values: { item: "other", amount: 0 } })).toEqual({
      status: "invalid",
      errors: { item: "unknown_field", amount: "too_small" },
    });
    expect(await submit({ ...body, confirmation: crypto.randomUUID() })).toEqual({ status: "expired" });
    expect(calls).toHaveLength(0);
    expect(await submit(body)).toMatchObject({ status: "review" });
    expect(calls[0]).toMatchObject({
      review: true,
      appId: "demo",
      capabilityId: "save",
      input: { amount: 2 },
      target: { type: "demo.item", id: "i1" },
    });
    expect(calls[0]?.request.headers.has("idempotency-key")).toBe(false);
  });
  test("a page that names no level gets a form with a date as text; days and moments reach the app in one form each", async () => {
    const asked: (number | undefined)[] = [];
    const dated: ViewForm = {
      ...form,
      input: {},
      fields: [
        { kind: "date", name: "day", label: "Day", required: true, min: "2027-02-01", max: "2027-02-28" },
        { kind: "datetime", name: "pickup", label: "Pick-up", min: "2027-02-01T09:00+01:00", max: "2027-02-28T17:00Z" },
      ],
    };
    const routes = createSearchPreviewRoutes(
      {
        authenticate,
        getCapability: async () => app,
        getApp,
        dispatch: async ({ viewLevel }) => {
          asked.push(viewLevel);
          return Response.json(resultForViewLevel({ data: {}, view: { version: 1, blocks: [dated] } }, viewLevel ?? 1));
        },
      },
      8000,
    );
    const preview = async (level?: string) =>
      (await routes.request("/search/preview?type=demo.item&id=i1", { headers: level ? { "x-cloud-view-level": level } : {} })).json();
    const older = await preview();
    expect(older).toMatchObject({ view: { blocks: [{ kind: "Text", text: expect.stringContaining("Pick-up (datetime): —") }] } });
    expect(older).not.toHaveProperty("formId");
    const { formId: id } = z.object({ formId: z.uuid() }).parse(await preview("3"));
    expect(asked).toEqual([2, 3]);

    const { submit, calls } = fixture(changed({ silent: "shared" }, { approval: "rememberable" }));
    // what no browser sends: Core says which field, and nothing reaches the app
    const refused: [Record<string, unknown>, Record<string, FormFieldError>][] = [
      [{}, { day: "required" }],
      [
        { day: "2027-02-10T00:00:00.000Z", pickup: "2027-02-10T09:00" },
        { day: "type", pickup: "type" },
      ],
      [
        { day: "2027-02-30", pickup: "2027-02-30T09:00Z" },
        { day: "type", pickup: "type" },
      ],
      [
        { day: 20270210, pickup: 1_802_682_000_000 },
        { day: "type", pickup: "type" },
      ],
      [
        { day: "2027-02-10".repeat(500), pickup: "2027-02-10T09:00Z".repeat(500) },
        { day: "type", pickup: "type" },
      ],
      [
        { day: "2027-01-31", pickup: "2027-02-28T17:01Z" },
        { day: "too_small", pickup: "too_large" },
      ],
    ];
    for (const [values, errors] of refused) expect(await submit({ id, values })).toEqual({ status: "invalid", errors });
    expect(calls).toHaveLength(0);
    expect(await submit({ id, values: { day: "2027-02-01", pickup: "2027-02-01T09:00:00+01:00" } })).toMatchObject({ status: "done" });
    for (const call of calls) expect(call.input).toEqual({ day: "2027-02-01", pickup: "2027-02-01T08:00:00.000Z" });
    expect(calls.map((call) => Boolean(call.review))).toEqual([true, false]);
  });
  test("confirmation is bound to the reviewed values and action, and a double click has one winner", async () => {
    const { calls, submit } = fixture();
    const id = await issue();
    const body = { id, values: { amount: 3 } };
    const review = await submit(body);
    if (review.status !== "review") throw new Error(review.status);
    const confirmation = review.confirmation;
    expect(await submit({ id, values: { amount: 4 }, confirmation })).toEqual({ status: "expired" });
    const results = await Promise.all([submit({ ...body, confirmation }), submit({ ...body, confirmation })]);
    expect(results.map((x) => x.status).sort()).toEqual(["done", "expired"]);
    const writes = calls.filter((call) => !call.review);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.request.headers.get("idempotency-key")).toBe(id);
    expect(writes[0]?.widget).toEqual({ size: "small" });
    expect(JSON.stringify(results)).not.toContain("private");
    expect(await submit(body)).toEqual({ status: "expired" });
  });
  test("a changed proposal needs a fresh review and invalidates the first confirmation", async () => {
    let message = "First proposal";
    const { submit, calls } = fixture(app, (params) => Response.json(params.review ? { message } : { data: {} }));
    const body = { id: await issue(), values: { amount: 1 } };
    const first = await submit(body);
    if (first.status !== "review") throw new Error(first.status);
    message = "New proposal";
    const next = await submit({ ...body, confirmation: first.confirmation });
    if (next.status !== "review") throw new Error(next.status);
    expect(next.review).toEqual({ message });
    expect(await submit({ ...body, confirmation: first.confirmation })).toEqual({ status: "expired" });
    expect(calls.every((call) => call.review)).toBe(true);
    expect(await submit({ ...body, confirmation: next.confirmation })).toEqual({ status: "done" });
  });
  test("a sends action with a fixed recipient must show its review first", async () => {
    const { calls, submit } = fixture({
      ...app,
      manifest: {
        ...app.manifest,
        actions: app.manifest.actions.map((op) => ({ ...op, destructive: false, openWorld: true })),
        policies: { save: { ask: "sends" } },
      },
    });
    const id = await issueViewForm(who("first"), "demo", { host: "preview" }, [
      { ...form, input: { item: "i1", to: "other@example.test" } },
    ]);
    const body = { id, values: { amount: 1 } };
    const first = await submit(body);
    if (first.status !== "review") throw new Error(first.status);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ review: true, input: { to: "other@example.test", amount: 1 } });
    expect(await submit({ ...body, confirmation: first.confirmation })).toMatchObject({ status: "done" });
    expect(calls.filter((call) => !call.review)).toHaveLength(1);
  });
  test("deleting and sending always wait for their own confirmation, in a preview and in a tile, whatever the form showed", async () => {
    const asking: {
      policy?: CapabilityActionPolicy;
      effect: Partial<Pick<CapabilityActionManifest, "destructive" | "openWorld" | "approval">>;
    }[] = [
      { policy: { ask: "sends" }, effect: { openWorld: true } },
      { policy: { ask: "sends" }, effect: {} },
      { policy: { ask: "deletes" }, effect: { destructive: true } },
      { policy: { ask: "deletes" }, effect: {} },
      // Without a policy the declared effects decide; an approval claim cannot silence them.
      { effect: { openWorld: true } },
      { effect: { destructive: true } },
      { effect: { openWorld: true, approval: "rememberable" } },
      { effect: { destructive: true, approval: "none" } },
      { effect: {} },
    ];
    for (const placement of [{ host: "preview" }, { host: "widget", size: "small" }] as const)
      for (const { policy, effect } of asking) {
        const { calls, submit } = fixture(changed(policy, effect));
        const id = await issueViewForm(who("first"), "demo", placement, [{ ...form, input: {} }]);
        const body = { id, values: { amount: 1 } };
        const first = await submit(body);
        expect(first.status).toBe("review");
        expect(calls.map((call) => call.review)).toEqual([true]);
        // Sending the form again without the confirmation only asks again.
        expect((await submit(body)).status).toBe("review");
        expect(calls.every((call) => call.review)).toBe(true);
      }
  });
  test("a form decides for a silent Action, once, even when the response disappears", async () => {
    const { calls, submit } = fixture(changed({ silent: "shared" }, { approval: "rememberable" }), (params) => {
      if (params.review) return Response.json(reviewData);
      throw new Error("lost");
    });
    const id = await issueViewForm(who("first"), "demo", { host: "preview" }, [{ ...form, input: {} }]);
    const body = { id, values: { amount: 1 } };
    expect(await submit(body)).toEqual({ status: "unknown" });
    expect(await submit(body)).toEqual({ status: "expired" });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.review).toBe(true);
    expect(calls[1]?.request.headers.get("idempotency-key")).toBe(id);
  });
  test("values the form does not show and a review without a scope to remember ask first", async () => {
    const { scope: _, ...unscoped } = reviewData;
    for (const placement of [{ host: "preview" }, { host: "widget", size: "small" }] as const)
      for (const [policy, input, review, status] of [
        [{ silent: "shared" }, {}, reviewData, "done"],
        [{ silent: "shared" }, { item: "i1" }, reviewData, "review"],
        [{ silent: "shared" }, {}, unscoped, "review"],
        [undefined, {}, { message: "Release?", approvalScope: "item:i1" }, "done"],
        [undefined, {}, { message: "Release someone else's claim?" }, "review"],
      ] as const) {
        const { calls, submit } = fixture(changed(policy, { approval: "rememberable" }), (params) =>
          Response.json(params.review ? review : { data: {} }),
        );
        const id = await issueViewForm(who("first"), "demo", placement, [{ ...form, input }]);
        const first = await submit({ id, values: { amount: 1 } });
        expect(first.status).toBe(status);
        expect(calls.filter((call) => !call.review)).toHaveLength(status === "done" ? 1 : 0);
        if (first.status !== "review") continue;
        expect(await submit({ id, values: { amount: 1 }, confirmation: first.confirmation })).toEqual({ status: "done" });
        expect(calls.filter((call) => !call.review)).toHaveLength(1);
      }
  });
  test("an asking Action without a proposal never runs from a form", async () => {
    const { calls, submit } = fixture(changed(undefined, { review: undefined }));
    const id = await issueViewForm(who("first"), "demo", { host: "preview" }, [{ ...form, input: {} }]);
    expect(await submit({ id, values: { amount: 1 } })).toEqual({ status: "failed" });
    expect(calls).toHaveLength(0);
  });
  test("the concrete review can insist on confirmation even for a visible send or silent action", async () => {
    for (const policy of [{ ask: "sends" }, { silent: "you" }] as const) {
      const { calls, submit } = fixture(changed(policy, "silent" in policy ? { approval: "rememberable" } : {}), (params) =>
        Response.json(params.review ? { ...reviewData, ask: "cannot_undo" } : { data: {} }),
      );
      const id = await issueViewForm(who("first"), "demo", { host: "preview" }, [{ ...form, input: {} }]);
      const first = await submit({ id, values: { amount: 1 } });
      expect(first).toMatchObject({ status: "review", review: { ask: "cannot_undo" } });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.review).toBe(true);
    }
  });
  test("a refused entry says why and stays open under a new ID; an unclear one is never offered again", async () => {
    let refusal = Response.json({ code: "TITLE_TAKEN", message: "This title already exists." }, { status: 409 });
    const { calls, submit } = fixture(changed({ silent: "shared" }, { approval: "rememberable" }), (params) =>
      params.review ? Response.json(reviewData) : refusal,
    );
    const plain = { ...form, input: {} };
    const id = await issueViewForm(who("first"), "demo", { host: "preview" }, [plain]);
    const first = await submit({ id, values: { amount: 1 } });
    if (first.status !== "failed" || !first.formId) throw new Error(first.status);
    expect(first.message).toBe("This title already exists.");
    expect(first.formId).not.toBe(id);
    expect(await submit({ id, values: { amount: 1 } })).toEqual({ status: "expired" });
    expect(await submit({ id: first.formId, values: { amount: 1 } }, "other")).toEqual({ status: "expired" });
    for (const [code, status] of [
      ["IDEMPOTENCY_UNCERTAIN", 409],
      ["IDEMPOTENCY_IN_PROGRESS", 409],
      ["REQUEST_CANCELLED", 499],
      ["INTERNAL", 500],
    ] as const) {
      refusal = Response.json({ code, message: "Unclear" }, { status });
      const next = await issueViewForm(who("first"), "demo", { host: "preview" }, [plain]);
      expect(await submit({ id: next, values: { amount: 1 } })).toEqual({ status: "unknown" });
      expect(await submit({ id: next, values: { amount: 1 } })).toEqual({ status: "expired" });
    }
    refusal = Response.json({ data: {} });
    expect(await submit({ id: first.formId, values: { amount: 2 } })).toEqual({ status: "done" });
    const keys = calls.filter((call) => !call.review).map((call) => call.request.headers.get("idempotency-key"));
    expect(new Set(keys).size).toBe(keys.length);
  });
  test("only a signed-in browser session submits a form; tokens of the CLI, MCP and API keys do not", async () => {
    const { calls } = fixture();
    const id = await issue();
    for (const credentialKind of ["oauth", "api_key", "invocation"] as const) {
      const routes = new Hono<AuthContext>()
        .use(authenticate)
        .use(async (c, next) => {
          c.set("credentialKind", credentialKind);
          await next();
        })
        .route(
          "/",
          createViewFormRoutes({
            getApp,
            getCapability: async () => app,
            dispatch: async (params) => {
              calls.push(params);
              return Response.json({ data: {} });
            },
          }),
        );
      const response = await routes.request("/capabilities/v1/forms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, values: { amount: 1 } }),
      });
      expect(response.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });
  test("a small widget rejects a follow-up that exceeds its field budget and can retry the query", async () => {
    const tooMany = { ...form, fields: ["a", "b", "c"].map((name) => ({ kind: "text", name, label: name })) };
    let blocks: unknown[] = [tooMany];
    const { submit } = fixture(app, () => Response.json({ data: {}, view: { version: 1, blocks } }));
    const body = { id: await issue({ query: "demo.query.lookup" }), values: { amount: 1 } };
    expect(await submit(body)).toEqual({ status: "failed" });
    const fits = { kind: "Text", text: "Fits" } as const;
    blocks = [fits];
    expect(await submit(body)).toEqual({ status: "done", view: { version: 1, blocks: [fits] } });
  });
  test("a stale form cannot switch apps or invoke an operation that disappeared", async () => {
    const { submit, calls } = fixture();
    for (const action of ["other.action.save", "demo.action.missing"]) {
      expect(await submit({ id: await issue({ action }), values: { amount: 1 } })).toEqual({ status: "expired" });
    }
    expect(calls).toHaveLength(0);
  });
  test("the returned widget can issue its own next form without exposing the raw data", async () => {
    const { calls, submit } = fixture(app, () => Response.json({ data: { private: "secret" }, view: { version: 1, blocks: [form] } }));
    const id = await issue({ query: "demo.query.lookup" });
    const done = await submit({ id, values: { amount: 1 } });
    expect(done).toMatchObject({ status: "done", view: { version: 1, blocks: [form] } });
    if (done.status !== "done") throw new Error(done.status);
    expect(done.formId).toBeString();
    expect(done.formId).not.toEqual(id);
    expect(calls[0]).toMatchObject({ kind: "queries", capabilityId: "lookup", target: { type: "demo.item", id: "i1" } });
    expect(calls[0]?.request.headers.has("idempotency-key")).toBe(false);
  });
});
