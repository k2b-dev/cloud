import { describe, expect, test } from "bun:test";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { viewForm } from "../blocks/view-form";
import type { CapabilityActionManifest, CapabilityActionReviewData } from "../contracts/capabilities";
import { CAPABILITY_ASK_REASONS, type CapabilityActionPolicy } from "../contracts/capability-calls";
import { reconcileProjectedAiChoices } from "./choice-state";
import { emptyProjection, reduceWireEvent } from "./client/projection";
import { createAiFormRoutes } from "./form-routes";
import { answeredFormBlocks } from "./form-state";
import { AiFormConflict, AiFormInvalid, conversationForms, createFormCapabilityConsent, resolveAiForm } from "./forms";
import { formAt, formHistory, formResult, formTarget, storedFormMessage } from "./forms.test-fixture";
import { AiClientToolResultSchema, AiFormInputSchema, AiTurnInputSchema } from "./http";
import { personalAiModelPolicy } from "./personal-agent";
import { buildBlocksFromMessages } from "./protocol";
import { messagesNeedChoiceContext, projectPublicAiStoredMessages } from "./public-projection";
import type { AiChatRequestContext } from "./request-context";
import { userResourceContext } from "./resource-context.test-fixture";

const reader = { locale: "en", timeZone: "UTC" };

describe("issued chat forms", () => {
  test.each(["query", "action"] as const)("derives a %s only from the stored app's continuation, preserving fixed input", (kind) => {
    const history = formHistory("turn-1", "call-1", 1, kind === "query" ? { query: "art.query.inspect" } : { action: "art.action.save" });
    const result = resolveAiForm(history, formTarget, { locale: "de", timeZone: "UTC" }, formAt);
    expect(result.then.entry.kind).toBe(kind);
    expect(result.then.input).toEqual({ revision: 3, title: "New", count: 0.3 });
    expect(result.text).toBe('Eingegeben in Art · Edit item\nTitle: "New"\nCount: 0.3');
    expect(result.provenance).toMatchObject({ appId: "art", turnId: "turn-1", blockId: "item", values: formTarget.values, at: formAt });
  });
  test.each([
    ["en", "Europe/Berlin", "October 24, 2026", "October 24, 2026, 9:30 AM (Europe/Berlin, GMT+2)"],
    ["en", "UTC", "October 24, 2026", "October 24, 2026, 7:30 AM (UTC)"],
    ["en-GB", "America/New_York", "24 October 2026", "24 October 2026, 03:30 (America/New_York, GMT-4)"],
    ["de", "Asia/Kolkata", "24. Oktober 2026", "24. Oktober 2026, 13:00 (Asia/Kolkata, GMT+5:30)"],
  ])("the message in the person's name says a day and a time as they read them (%s, %s)", (locale, timeZone, day, time) => {
    const history = formHistory();
    const result = history[1]!.message;
    if (result.role !== "tool_result") throw new Error("The form's result is missing");
    result.result = {
      data: {},
      view: {
        version: 1,
        blocks: [
          {
            kind: "Form",
            id: "item",
            title: "Lend an item",
            submit: "Lend",
            then: { query: "art.query.inspect" },
            fields: [
              { kind: "date", name: "day", label: "Rental day" },
              { kind: "datetime", name: "pickup", label: "Pick-up" },
              { kind: "datetime", name: "back", label: "Back" },
            ],
          },
        ],
      },
    };
    const values = { day: "2026-10-24", pickup: "2026-10-24T07:30:00.000Z", back: null };
    const answer = resolveAiForm(history, { ...formTarget, values }, { locale, timeZone }, formAt);
    expect(answer.text.replaceAll("\u202f", " ").split("\n").slice(1)).toEqual([`Rental day: ${day}`, `Pick-up: ${time}`, "Back: null"]);
    // the app and the record of the answer keep the exact values
    expect(answer.then.input).toEqual(values);
    expect(answer.provenance.values).toEqual(values);
  });
  test.each([
    [{ title: "", count: 1 }, { title: "required" }],
    [{ title: "small", count: 1 }, { title: "pattern" }],
    [{ title: "New", count: "1" }, { count: "type" }],
    [{ title: "New", count: 20 }, { count: "too_large" }],
    [{ title: "New", count: 0.15 }, { count: "step" }],
    [{ title: "New", count: 1, revision: 99 }, { revision: "unknown_field" }],
    [null, { $form: "type" }],
  ])("validates submitted values server-side (%j)", (values, errors) => {
    try {
      resolveAiForm(formHistory(), { ...formTarget, values }, reader, formAt);
      throw new Error("Accepted invalid values");
    } catch (error) {
      expect(error).toBeInstanceOf(AiFormInvalid);
      expect(error).toMatchObject({ errors });
    }
  });
  test("rejects missing attribution, show output, foreign continuations, failed results and unavailable operations", () => {
    const history = formHistory();
    expect(conversationForms([history[1]!])).toEqual([]);
    const show = [storedFormMessage(1, { role: "tool_result", name: "show", callId: "call-1", result: formResult() })];
    expect(() => resolveAiForm(show, formTarget, reader, formAt)).toThrow("form_closed");
    const reused = [
      ...history,
      storedFormMessage(3, { role: "assistant", content: [{ type: "tool_call", id: "call-1", name: "show", args: {} }] }),
      storedFormMessage(4, { role: "tool_result", name: "show", callId: "call-1", result: formResult() }),
    ];
    expect(() => resolveAiForm(reused, formTarget, reader, formAt)).toThrow("form_closed");
    expect(() => resolveAiForm(formHistory("turn-1", "call-1", 1, { action: "other.action.save" }), formTarget, reader, formAt)).toThrow(
      "form_unavailable",
    );
    expect(() => resolveAiForm(history, { ...formTarget, catalog: [] }, reader, formAt)).toThrow("form_unavailable");
    const failed = formHistory();
    const last = failed[1]!;
    if (last.message.role !== "tool_result") throw new Error("Missing result");
    last.message.isError = true;
    expect(() => resolveAiForm(failed, formTarget, reader, formAt)).toThrow("form_closed");
    expect(AiFormInputSchema.safeParse({ ...formTarget, action: "other.action.save" }).success).toBe(false);
  });
  test("Cloud provenance cannot arrive through a normal turn or nested frontend result", () => {
    const form = resolveAiForm(formHistory(), formTarget, reader, formAt).provenance;
    expect(AiClientToolResultSchema.safeParse({ nested: [{ meta: { form } }] }).success).toBe(false);
    expect(AiClientToolResultSchema.safeParse({ nested: [{ type: "form", ...form }] }).success).toBe(false);
    expect(AiTurnInputSchema.safeParse({ input: "Hello", form }).success).toBe(false);
    expect(AiClientToolResultSchema.safeParse({ values: { title: "Ordinary result" } }).success).toBe(true);
    expect(AiClientToolResultSchema.safeParse({ type: "form", fields: [{ name: "title" }] }).success).toBe(true);
  });
  const actionCall = { callId: "form-call", appId: "art", name: "art.save" };
  const actionEntry = (
    policy: CapabilityActionPolicy | undefined,
    changes: Partial<Pick<CapabilityActionManifest, "approval" | "destructive" | "openWorld">> = {},
  ) => {
    const { entry } = resolveAiForm(formHistory("turn-1", "call-1", 1, { action: "art.action.save" }), formTarget, reader, formAt).then;
    return {
      ...entry,
      operation: { ...entry.operation, destructive: false, openWorld: false, ...changes },
      app: { ...entry.app, manifest: { ...entry.app.manifest, policies: policy ? { save: policy } : undefined } },
    };
  };
  test("a submitted form decides for its own first call when the Action asks for nothing", () => {
    const review = { ...reviewFixture(), scope: "art:all" };
    const entry = actionEntry({ silent: "you" }, { approval: "rememberable" });
    expect(entry.name).toBe(actionCall.name);
    const consent = createFormCapabilityConsent(actionCall, false);
    expect(consent(entry, review, "model-call")).toBe(false);
    expect(consent(entry, review, actionCall.callId)).toBe(true);
    expect(consent(entry, review, actionCall.callId)).toBe(false);
    expect(createFormCapabilityConsent(actionCall, true)(entry, review, actionCall.callId)).toBe(false);
    expect(createFormCapabilityConsent(undefined, false)(entry, review, actionCall.callId)).toBe(false);
    expect(createFormCapabilityConsent({ ...actionCall, name: "art.other" }, false)(entry, review, actionCall.callId)).toBe(false);
    expect(createFormCapabilityConsent(actionCall, false)(entry, null, actionCall.callId)).toBe(false);
    // What the form did not show is no decision of the person's, so the Action shows its review.
    expect(createFormCapabilityConsent({ ...actionCall, fixedInput: true }, false)(entry, review, actionCall.callId)).toBe(false);
    // A legacy Action that a person may remember is the same promise without a policy.
    expect(
      createFormCapabilityConsent(actionCall, false)(actionEntry(undefined, { approval: "rememberable" }), review, actionCall.callId),
    ).toBe(true);
  });
  test("deleting, sending and every other asking Action keep their own approval after a form", () => {
    const review = { ...reviewFixture(), scope: "art:all" };
    const consents = (entry: ReturnType<typeof actionEntry>, data: CapabilityActionReviewData = review) =>
      createFormCapabilityConsent(actionCall, false)(entry, data, actionCall.callId);
    for (const ask of CAPABILITY_ASK_REASONS) {
      expect(consents(actionEntry({ ask }))).toBe(false);
      // The live review of a normally silent Action, such as a new assignee.
      expect(consents(actionEntry({ silent: "shared", chat: "automatic" }, { approval: "rememberable" }), { ...review, ask })).toBe(false);
    }
    // Declared effects count even where no policy names them, or a wrong one contradicts them.
    for (const effect of [{ destructive: true }, { openWorld: true }]) {
      expect(consents(actionEntry(undefined, effect))).toBe(false);
      expect(consents(actionEntry(undefined, { ...effect, approval: "rememberable" }))).toBe(false);
      expect(consents(actionEntry({ silent: "you" }, { ...effect, approval: "rememberable" }))).toBe(false);
    }
    // Without a policy or an approval declaration, every call asks.
    expect(consents(actionEntry(undefined))).toBe(false);
    // A review that names no scope to remember asks every time, in both review formats.
    const rememberable = actionEntry(undefined, { approval: "rememberable" });
    expect(consents(rememberable, { message: "Release?", approvalScope: "art:all" })).toBe(true);
    expect(consents(rememberable, { message: "Release someone else's claim?" })).toBe(false);
    expect(consents(rememberable, reviewFixture())).toBe(false);
  });
  test("new forms supersede old ones; recorded values and public source turn survive reload and paging", () => {
    const older = formHistory();
    const newer = formHistory("turn-2", "call-2", 3);
    const answer = resolveAiForm(newer, { ...formTarget, turnId: "turn-2", toolCallId: "call-2" }, reader, formAt);
    const history = [
      ...older,
      ...newer,
      storedFormMessage(5, { role: "user", content: [{ type: "text", text: answer.text }] }, { form: answer.provenance }, "turn-3"),
    ];
    expect(conversationForms(history).map((entry) => entry.state.state)).toEqual(["superseded", "answered"]);
    expect(() => resolveAiForm(history, formTarget, reader, formAt)).toThrow("form_closed");
    expect(() => resolveAiForm(history, { ...formTarget, turnId: "turn-2", toolCallId: "call-2" }, reader, formAt)).toThrow("form_closed");
    const projected = projectPublicAiStoredMessages(
      history,
      "Chat01",
      new Map([
        ["turn-1", "Turn01"],
        ["turn-2", "Turn02"],
        ["turn-3", "Turn03"],
      ]),
    );
    expect(projected[4]?.meta?.form?.turnId).toBe("Turn02");
    expect(projected[3]?.meta?.resultForm).toMatchObject({ state: "answered", values: formTarget.values });
    const source = projected[3]!;
    const blocks = answeredFormBlocks(source.meta!.resultView!.blocks, source.meta!.resultForm);
    expect(viewForm(blocks)?.fields.map((field) => field.value)).toEqual(["New", 0.3]);
    expect(
      buildBlocksFromMessages(projected)
        .filter((block) => block.kind === "tool")
        .map((block) => block.form?.state),
    ).toEqual(["superseded", "answered"]);
    // The later source result without its answer is still answered when paged into an already settled snapshot.
    expect(reconcileProjectedAiChoices(projected.slice(2, 4))[1]?.meta?.resultForm?.state).toBe("answered");
    expect(messagesNeedChoiceContext(projected)).toBe(true);
    expect(messagesNeedChoiceContext([storedFormMessage(6, { role: "assistant", content: [{ type: "text", text: "Hello" }] })])).toBe(
      false,
    );
  });
  test("a saved form message updates another tab's source block exactly like a reload", () => {
    const source = formHistory();
    const answer = resolveAiForm(source, formTarget, reader, formAt);
    const stored = storedFormMessage(
      3,
      { role: "user", content: [{ type: "text", text: answer.text }] },
      { form: answer.provenance },
      "turn-2",
    );
    const ids = new Map([
      ["turn-1", "Trn234"],
      ["turn-2", "Trn235"],
    ]);
    const history = projectPublicAiStoredMessages(source, "Chat23", ids);
    const message = projectPublicAiStoredMessages([stored], "Chat23", ids, [...source, stored])[0]!;
    const fields = { v: 1 as const, conversationId: "Chat23", turnId: "Trn235", attempt: 1 };
    const running = reduceWireEvent(
      { ...emptyProjection(), messages: history },
      {
        ...fields,
        seq: 1,
        type: "turn_started",
        modelId: "fixture",
        providerModel: "fixture",
      },
    );
    const live = reduceWireEvent(running, { ...fields, seq: 2, type: "message_saved", message });
    const reload = projectPublicAiStoredMessages([...source, stored], "Chat23", ids);
    expect(live.messages[1]?.meta?.resultForm).toEqual(reload[1]?.meta?.resultForm);
    expect(live.messages[1]?.meta?.resultForm).toMatchObject({ state: "answered", values: formTarget.values });
  });
});

const actor = userResourceContext({ type: "user", userId: "11111111-1111-4111-8111-111111111111" }).actor;
const context = (signedInSession: boolean): AiChatRequestContext => ({
  actor,
  authority: {
    actor,
    accessSubject: { type: "user", userId: "11111111-1111-4111-8111-111111111111" },
    credentialKind: signedInSession ? "session" : "api_key",
    scopes: [],
  },
  userId: "11111111-1111-4111-8111-111111111111",
  signedInSession,
  modelPolicy: personalAiModelPolicy,
  toolApprovalContext: { actorUserId: "11111111-1111-4111-8111-111111111111" },
  toolApprovalChangeContext: { actorUserId: "11111111-1111-4111-8111-111111111111", actor, requestId: null },
});
const body = { turnId: "Trn234", toolCallId: "call-1", blockId: "item", values: formTarget.values };
describe("form HTTP boundary", () => {
  test.each([false, true])("only a signed-in human session may submit (%s)", async (signedInSession) => {
    let submits = 0;
    const routes = createAiFormRoutes({
      resolveContext: async () => context(signedInSession),
      submit: async (c) => {
        submits++;
        return c.json({ status: "done" });
      },
    });
    const response = await routes.request("/Chat01/forms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(signedInSession ? 200 : 403);
    expect(submits).toBe(signedInSession ? 1 : 0);
  });
  test.each([new AiFormInvalid({ title: "required" }), new AiFormConflict("form_closed"), new AiFormConflict("form_busy")])(
    "returns recoverable semantic failures (%s)",
    async (error) => {
      const routes = createAiFormRoutes({
        resolveContext: async () => context(true),
        submit: async () => {
          throw error;
        },
      });
      const response = await routes.request("/Chat01/forms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(await response.json()).toEqual(
        error instanceof AiFormInvalid
          ? { status: "invalid", errors: { title: "required" } }
          : { status: error.code === "form_busy" ? "failed" : "expired" },
      );
    },
  );
});
