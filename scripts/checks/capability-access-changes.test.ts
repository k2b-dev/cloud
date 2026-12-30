import { expect, test } from "bun:test";
import { z } from "zod";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import { type CapabilityActionPolicy, defineCapabilities } from "../../packages/cloud/src/contracts/capabilities";
import { accessChangeFindings, MAY_BE_OPEN, testedActions } from "./capability-access-changes";
import { ACTIONS, type AccessEntry } from "./capability-access-changes/actions";

const action = (policy?: CapabilityActionPolicy) => ({
  title: "Share a bed",
  description: "Share one bed of the fixture.",
  input: z.object({ id: z.string().describe("The bed.") }).strict(),
  data: z.object({}).strict(),
  destructive: false,
  openWorld: false,
  idempotency: "optional" as const,
  ...(policy
    ? {
        policy,
        review: () => ({
          ok: true as const,
          data: {
            locale: "en",
            sentence: { action: "Share a bed", running: "Sharing a bed", done: "Shared a bed", confirm: "Share", decline: "Cancel" },
            slots: {},
          },
        }),
      }
    : {}),
  run: () => ({ ok: true as const, data: { data: {} } }),
});

const messages = (entry: AccessEntry | undefined, policy?: CapabilityActionPolicy, options: { open?: string[]; tested?: string[] } = {}) =>
  accessChangeFindings({
    apps: [
      {
        appId: "fixture",
        file: "fixture.ts",
        manifest: compileCapabilities("fixture", defineCapabilities({ protocolVersion: 2, actions: { share: action(policy) } })).manifest,
      },
    ],
    list: entry ? { "fixture.share": entry } : {},
    mayBeOpen: new Set(options.open),
    tested: new Set(options.tested ?? ["fixture.share"]),
  }).map(({ message }) => message);
const entry = (answer: "always" | "sometimes" | "never", open?: string): AccessEntry => ({
  answer,
  why: "Lets a helper see the bed",
  ...(open ? { open } : {}),
});

test("an action that is missing in the list is a finding that names the question and the rule", () => {
  const [message, ...others] = messages(undefined);
  expect(others).toEqual([]);
  expect(message).toContain("fixture.share is not in scripts/checks/capability-access-changes/actions.ts");
  expect(message).toContain("Does a person, a group, a service account or a visitor see or change something afterwards");
  expect(message).toContain("#say-when-an-action-changes-access");
});

test("an action that does not exist is a finding", () => {
  const list = { "fixture.gone": entry("never") };
  expect(accessChangeFindings({ apps: [], list, mayBeOpen: new Set(), tested: new Set() }).map(({ message }) => message)).toEqual([
    "fixture.gone does not exist. Remove it, or correct its name.",
  ]);
});

test("always needs the policy, sometimes a policy with a review, and never another policy", () => {
  expect(messages(entry("always"), { ask: "changes_access" })).toEqual([]);
  expect(messages(entry("always"), { ask: "deletes" })[0]).toContain('Give it policy: { ask: "changes_access" }');
  expect(messages(entry("always"))[0]).toContain('Give it policy: { ask: "changes_access" }');

  expect(messages(entry("sometimes"), { silent: "shared" })).toEqual([]);
  expect(messages(entry("sometimes"))[0]).toContain("Give it a policy and a review()");

  expect(messages(entry("never"))).toEqual([]);
  expect(messages(entry("never"), { ask: "cannot_undo" })).toEqual([]);
  expect(messages(entry("never"), { ask: "changes_access" })[0]).toContain("never changes access by the list");
});

test("always and sometimes need a case in the test of the reviews, and never needs none", () => {
  expect(messages(entry("always"), { ask: "changes_access" }, { tested: [] })[0]).toBe(
    "fixture.share has no case. Add one with a call that changes access. Only this test sees whether the review() names the reason.",
  );
  expect(messages(entry("sometimes"), { silent: "shared" }, { tested: [] })[0]).toContain("and one with a call that does not");
  expect(messages(entry("never"), undefined, { tested: [] })).toEqual([]);
});

test("only the fixed actions may be open, and one that is done leaves them", () => {
  const open = entry("sometimes", "The app does not say it yet.");
  expect(messages(open, undefined, { open: ["fixture.share"], tested: [] })).toEqual([]);
  expect(messages(open, undefined, { tested: [] })[0]).toContain("fixture.share cannot be open");
  expect(messages(entry("never"), undefined, { open: ["fixture.share"] })).toEqual([
    "fixture.share is no longer open. Take it out of MAY_BE_OPEN.",
  ]);
});

test("the table of cases is read by the names of its actions", () => {
  expect([...testedActions('{ action: "contacts.contact.move", call: "x" }, { action: "core.code.version.approve" }')]).toEqual([
    "contacts.contact.move",
    "core.code.version.approve",
  ]);
});

test("every entry says in one sentence why, and every open one what is missing", () => {
  for (const [id, { why, open }] of Object.entries(ACTIONS)) {
    expect(`${id}: ${why}`).toMatch(/: \p{Lu}.{10,}[^\n]$/u);
    if (open !== undefined) expect(`${id}: ${open}`).toMatch(/: \p{Lu}.{10,}[^\n]$/u);
  }
  expect(
    Object.keys(ACTIONS)
      .filter((id) => ACTIONS[id]!.open !== undefined)
      .sort(),
  ).toEqual([...MAY_BE_OPEN].sort());
});
