import { describe, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilities } from "../../_internal/capabilities";
import {
  CapabilityActionManifestSchema,
  type CapabilityActionReviewData,
  CapabilityActionReviewDataSchema,
  type CapabilityDefinitions,
  type CapabilityManifest,
} from "../../contracts/capabilities";
import {
  CAPABILITY_ASK_REASONS,
  CAPABILITY_REACHES,
  type CapabilityActionPolicy,
  CapabilityActionPolicySchema,
} from "../../contracts/capability-calls";
import { AGENT_RULE_LEVELS, type AgentRule } from "./contracts";
import { type AgentDecision, agentOperation, decideForAgent } from "./rules";

type Setting = Pick<AgentRule, "level" | "revision">;
type Action = CapabilityManifest["actions"][number];

const newReview = (extra: object = {}): CapabilityActionReviewData => ({
  locale: "en",
  sentence: { action: "Water", running: "Watering", done: "Watered", confirm: "Water", decline: "Leave it" },
  slots: {},
  ...extra,
});
const oldReview: CapabilityActionReviewData = { message: "Water the plant?" };
/** Every answer that a call can have, and `null` for none. */
const REVIEWS = [null, oldReview, newReview(), ...CAPABILITY_ASK_REASONS.map((ask) => newReview({ ask }))];
const SETTINGS: (Setting | null)[] = [null, ...AGENT_RULE_LEVELS.flatMap((level) => [1, 2].map((revision) => ({ level, revision })))];
const POLICIES: CapabilityActionPolicy[] = [
  ...CAPABILITY_REACHES.flatMap((silent) => [
    { silent },
    { silent, chat: "automatic" as const },
    { silent, routines: false as const },
    { silent, chat: "automatic" as const, routines: false as const },
  ]),
  ...CAPABILITY_ASK_REASONS.map((ask) => ({ ask })),
];

/** One app that declares an action for each form that the contract allows, as its real manifest shows it. */
const manifest = (() => {
  const base = {
    title: "Example",
    description: "An example.",
    input: z.strictObject({}),
    data: z.strictObject({}),
    openWorld: false,
    run: async () => ok({ data: {} }),
  };
  const review = async () => ok(oldReview);
  const forms = [
    ...POLICIES.map((policy) => ({ policy, review })),
    ...[{}, { approval: "none" as const }].flatMap((approval) => [approval, { ...approval, review }]),
    { approval: "rememberable" as const, review },
  ];
  const actions = forms.flatMap((form) =>
    [{}, { unattended: false as const }].flatMap((people) =>
      [{}, { revision: 2 }].map((meaning) => ({
        ...base,
        destructive: false,
        idempotency: "required" as const,
        ...form,
        ...people,
        ...meaning,
      })),
    ),
  );
  const definitions: CapabilityDefinitions = {
    protocolVersion: 2,
    queries: { "query.one": base, "query.two": { ...base, revision: 2 } },
    actions: Object.fromEntries(actions.map((action, index) => [`action.n${index}`, action])),
  };
  return compileCapabilities("example", definitions).manifest;
})();

type Case = { query: boolean; action: Action | undefined; revision: number; setting: Setting | null; review: (typeof REVIEWS)[number] };

/** The four rules a second time, without the reasons. */
const byTheRules = ({ query, action, revision, setting, review }: Case) => {
  const policy = action && manifest.policies?.[action.localId];
  const reviewAsks = review && "sentence" in review ? review.ask : undefined;
  if (action?.unattended === false) return "never";
  const counts = setting && (setting.level !== "auto" || setting.revision === revision);
  const level = counts ? setting.level : query || (policy && "silent" in policy && !reviewAsks) ? "auto" : "ask";
  const access = reviewAsks === "changes_access" || (policy && "ask" in policy && policy.ask === "changes_access");
  const forgotten = action?.review && review === null;
  return level === "auto" && (access || forgotten) ? "ask" : level;
};

const cases: Case[] = [
  ...manifest.queries.map((query) => ({ query: true, action: undefined, revision: query.revision ?? 1, localId: query.localId })),
  ...manifest.actions.map((action) => ({ query: false, action, revision: action.revision ?? 1, localId: action.localId })),
].flatMap(({ localId: _, ...declared }) =>
  SETTINGS.flatMap((setting) => (declared.query ? [null] : REVIEWS).map((review) => ({ ...declared, setting, review }))),
);
const decide = ({ action, revision, setting, review }: Case): AgentDecision =>
  decideForAgent({
    operation: agentOperation(manifest, action?.localId ?? (revision === 1 ? "query.one" : "query.two"))!,
    setting,
    review,
  });

test("every declaration with every setting and every review follows the four rules", () => {
  expect(manifest.actions).toHaveLength((POLICIES.length + 5) * 4);
  const wrong = cases.filter((one) => decide(one).level !== byTheRules(one)).map((one) => ({ ...one, answer: decide(one) }));
  expect(wrong).toEqual([]);
});

describe("the reason", () => {
  test("says what stands above every setting", () => {
    for (const one of cases) {
      const { level, reason } = decide(one);
      expect(reason === "only_people").toBe(one.action?.unattended === false);
      if (reason === "changes_access") expect(level).toBe("ask");
    }
  });

  test("not_reviewed means exactly that a review without an objection would allow the call", () => {
    for (const one of cases.filter(({ review }) => review === null)) {
      const reviewed = decide({ ...one, review: newReview() });
      expect(decide(one).reason === "not_reviewed").toBe(Boolean(one.action?.review) && reviewed.level === "auto");
    }
  });

  test("tells a person when their auto no longer counts", () => {
    const outdated = cases.filter((one) => {
      const decision = decide(one);
      return decision.level === "ask" && decision.outdated;
    });
    expect(outdated.length).toBeGreaterThan(0);
    for (const { setting, revision } of outdated) expect(setting).toEqual({ level: "auto", revision: revision === 1 ? 2 : 1 });
  });
});

/**
 * What decides here is known completely. When one of these lists changes, decide in `decideForAgent()` what the new entry
 * means for an agent, add it above, and only then change the list here.
 */
test("nobody adds a level, a reason or a form of a policy without a decision", () => {
  expect([...AGENT_RULE_LEVELS]).toEqual(["auto", "ask", "never"]);
  expect([...CAPABILITY_ASK_REASONS]).toEqual([
    "sends",
    "deletes",
    "cannot_undo",
    "involves_people",
    "changes_access",
    "keeps_working",
    "sensitive",
    "app_asks",
  ]);
  const reasons = [...CAPABILITY_ASK_REASONS];
  expect(z.toJSONSchema(CapabilityActionPolicySchema)).toMatchObject({
    anyOf: [
      {
        properties: {
          silent: { type: "string", enum: ["you", "draft", "shared"] },
          chat: { type: "string", const: "automatic" },
          routines: { type: "boolean", const: false },
        },
        required: ["silent"],
        additionalProperties: false,
      },
      { properties: { ask: { type: "string", enum: reasons } }, required: ["ask"], additionalProperties: false },
    ],
  });
  const { anyOf } = z
    .object({ anyOf: z.array(z.object({ properties: z.record(z.string(), z.unknown()) })) })
    .parse(z.toJSONSchema(CapabilityActionPolicySchema));
  expect(anyOf.map(({ properties }) => Object.keys(properties))).toEqual([["silent", "chat", "routines"], ["ask"]]);
  expect(CapabilityActionManifestSchema.shape.approval.unwrap().options).toEqual(["rememberable", "none"]);
});

describe("what this version of Cloud cannot read is never auto", () => {
  /** A value from a newer version, past the types. */
  const newer = <T>(value: unknown): T => value as T;
  const auto: Setting = { level: "auto", revision: 1 };
  const action = { kind: "action" as const, revision: 1, onlyPeople: false, policy: { silent: "you" as const }, reviewed: true };

  test.each([
    ["a reach", { operation: { ...action, policy: { silent: newer<"you">("everybody") } }, setting: auto, review: newReview() }],
    [
      "a field of a policy",
      {
        operation: { ...action, policy: newer<CapabilityActionPolicy>({ silent: "you", agents: false }) },
        setting: auto,
        review: newReview(),
      },
    ],
    [
      "a form of a policy",
      { operation: { ...action, policy: newer<CapabilityActionPolicy>("silent") }, setting: auto, review: newReview() },
    ],
    ["a reason in a policy", { operation: { ...action, policy: { ask: newer<"sends">("shares") } }, setting: auto, review: newReview() }],
    ["no text as a policy", { operation: { ...action, policy: newer<null>("") }, setting: auto, review: newReview() }],
    ["zero as a policy", { operation: { ...action, policy: newer<null>(0) }, setting: auto, review: newReview() }],
    ["a missing policy", { operation: { ...action, policy: newer<null>(undefined) }, setting: auto, review: newReview() }],
    ["a reason in a review", { operation: action, setting: auto, review: newReview({ ask: "shares" }) }],
    ["a field of a review", { operation: action, setting: auto, review: newReview({ agents: false }) }],
    ["a reason in the old form of a review", { operation: action, setting: auto, review: newer({ ...oldReview, ask: "changes_access" }) }],
    ["a review without a text", { operation: action, setting: auto, review: { message: "" } }],
    ["a review without its sentence", { operation: action, setting: auto, review: newer({ ...newReview(), sentence: undefined }) }],
    ["a form of a review", { operation: action, setting: auto, review: newer({ verdict: "fine" }) }],
    ["a missing review", { operation: action, setting: auto, review: newer(undefined) }],
    ["a form of a review of an action that has none", { operation: { ...action, reviewed: false }, setting: auto, review: newer("fine") }],
    ["a kind", { operation: { ...action, kind: newer<"action">("event") }, setting: auto, review: newReview() }],
  ] satisfies [string, Parameters<typeof decideForAgent>[0]][])("%s", (_, input) => {
    for (const setting of [input.setting, null]) expect(decideForAgent({ ...input, setting })).toEqual({ level: "ask", reason: "unknown" });
    const never = { level: "never", revision: 1 } as const;
    expect(decideForAgent({ ...input, setting: never })).toEqual({ level: "never", reason: "setting" });
  });
});

test("a level that this version of Cloud does not know is never auto", () => {
  const operation = { kind: "action" as const, revision: 1, onlyPeople: false, policy: { silent: "you" as const }, reviewed: true };
  const setting = { level: "mostly" as unknown as "auto", revision: 1 };
  expect(decideForAgent({ operation, setting, review: newReview() })).toEqual({ level: "ask", reason: "unknown" });
});

test("a review with everything that the contract allows is an answer, also after the route has read it", () => {
  const view = { version: 1, blocks: [{ kind: "Detail", title: "Details", items: [{ label: "Bed", value: "South bed" }] }] };
  const review = CapabilityActionReviewDataSchema.parse(newReview({ view, reach: "shared", scope: "bed:south", effects: 2 }));
  const operation = { kind: "action" as const, revision: 1, onlyPeople: false, policy: { silent: "shared" as const }, reviewed: true };
  expect(decideForAgent({ operation, setting: null, review })).toEqual({ level: "auto", reason: "silent" });
});

test("an app without the action or query has no declaration", () => {
  expect(agentOperation(manifest, "query.three")).toBeNull();
  expect(agentOperation(manifest, "constructor")).toBeNull();
});
