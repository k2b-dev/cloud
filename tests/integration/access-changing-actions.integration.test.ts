// Every action that changes who can see or change something, with the real manifest and the real review of its application.
// An agent has the setting `auto` for each of them, and still asks before a call that gives or takes access.
//
// The check `capability-access-changes` reads `action: "…"` from this file. It fails when an action is missing here.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";
import { suiteFor, testInfra, useMigratedDatabase } from "../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("access_changes");
  afterAll(() => database.drop());
}
await import("../../scripts/fixtures/authorization-preload");

import { contactsCapabilities } from "../../apps/cloud/services/contacts/src/capabilities";
import { aiCapabilities } from "../../apps/cloud/services/core/src/capabilities";
import * as codeChecks from "../../apps/cloud/services/core/src/code/authoring-check";
import { createCodeResourceContext } from "../../apps/cloud/services/core/src/code/permissions";
import { effectiveCodePolicy, readCodePolicySnapshot, updateCodePolicy } from "../../apps/cloud/services/core/src/code/policy";
import type { CodePolicyDefinition } from "../../apps/cloud/services/core/src/code/policy-contracts";
import { processCodePolicyPauseBatch } from "../../apps/cloud/services/core/src/code/policy-outbox";
import { codeRequestVersion } from "../../apps/cloud/services/core/src/code/requests";
import { CODE_SETTINGS, codeSettings } from "../../apps/cloud/services/core/src/code/settings";
import { codeBundleHash, codeSourceHash, readCode } from "../../apps/cloud/services/core/src/code/store";
import type { CodeCheckedVersionManifest } from "../../apps/cloud/services/core/src/code/version-contracts";
import {
  decideCodeVersion,
  requireCodeVersionApproval,
  setCodePaused,
  startCodeVersionApprovals,
  submitCodeVersion,
} from "../../apps/cloud/services/core/src/code/versions";
import { compileCapabilities, invokeCompiledCapability, reviewCompiledCapability } from "../../packages/cloud/src/_internal/capabilities";
import { agentOperation, decideForAgent } from "../../packages/cloud/src/ai/agents/rules";
import type { CapabilityDefinitions, CapabilityExecutionContext, CloudResourceRef } from "../../packages/cloud/src/contracts";
import { bindAppEvents } from "../../packages/cloud/src/events/app-events";
import { sql } from "../../packages/cloud/src/runtime/clients";
import { createAccess, type Principal, type RequestAuthority } from "../../packages/cloud/src/server";
import { loadCurrentUser } from "../../packages/cloud/src/services/session/user";
import { prepareAgents } from "../../scripts/fixtures/agents";
import { testShortId } from "../../scripts/fixtures/test-short-id";
import { type ExampleApp, exampleApp } from "../fixtures/example-app";

type Call = { target?: CloudResourceRef; refs?: Record<string, CloudResourceRef>; input: unknown };
type Prepared = {
  definitions: CapabilityDefinitions;
  /** Who tells the agent to do it. */
  by: string;
  call: Call;
  /** What the people concerned can reach now. It differs after the call exactly if the call changes access. */
  reach: () => Promise<unknown>;
};
type Case = { action: string; call: string; changesAccess: boolean; prepare: () => Promise<Prepared> };

const authorityOf = async (userId: string): Promise<RequestAuthority> => {
  const user = await loadCurrentUser({ userId });
  if (!user) throw new Error("The prepared person is missing");
  return { actor: { kind: "user", user }, accessSubject: { type: "user", userId }, credentialKind: "session", scopes: [] };
};
const contextOf = async (userId: string): Promise<CapabilityExecutionContext> => {
  const authority = await authorityOf(userId);
  return {
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: authority.actor.kind === "user" ? authority.actor.user : null,
    locale: "en",
    requestId: crypto.randomUUID(),
    origin: "assistant",
    signal: AbortSignal.timeout(30_000),
  };
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("actions that change access", () => {
  // Nothing is removed after a case: the whole database is dropped at the end.
  const agents = prepareAgents();
  let stopApprovals: (() => void) | undefined;
  const checker = spyOn(codeChecks, "verifyCodeSubmission").mockResolvedValue([]);
  const settings = spyOn(codeSettings, "get").mockImplementation(async (key) => CODE_SETTINGS[key].default);
  beforeAll(() => {
    bindAppEvents("contacts", contactsCapabilities);
    bindAppEvents("core", aiCapabilities);
    stopApprovals = startCodeVersionApprovals();
  });
  afterAll(() => {
    stopApprovals?.();
    checker.mockRestore();
    settings.mockRestore();
  });

  const compiled = (appId: string, definitions: CapabilityDefinitions) => compileCapabilities(appId, definitions);
  const invoke = async (
    appId: string,
    definitions: CapabilityDefinitions,
    kind: "query" | "action",
    localId: string,
    by: string,
    call: Call,
  ) => {
    const app = compiled(appId, definitions);
    const operation = (kind === "query" ? app.queries : app.actions).get(localId);
    if (!operation) throw new Error(`${appId} has no ${localId}`);
    const context = await contextOf(by);
    return invokeCompiledCapability({
      compiled: app,
      kind,
      localId,
      ...call,
      expectedSchemaHash: operation.manifest.schemaHash,
      onUnexpectedError: (error) => console.error(localId, error),
      context: kind === "action" ? { ...context, idempotencyKey: crypto.randomUUID() } : context,
    });
  };
  const canRead = (appId: string, definitions: CapabilityDefinitions, localId: string, input: unknown, people: string[]) =>
    Promise.all(people.map(async (person) => (await invoke(appId, definitions, "query", localId, person, { input })).ok));

  // Contacts: Anna reads one book and Ben the other one. Mia manages both.
  const book = async (grants: [Principal, "read" | "admin"][]) => {
    const shortId = testShortId();
    const [row] = await sql<{ id: string }[]>`INSERT INTO contacts.books (short_id, name) VALUES (${shortId}, 'Suppliers') RETURNING id`;
    for (const [principal, permission] of grants) {
      const access = await createAccess({ principal, permission });
      if (!access.ok) throw new Error(access.error.message);
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${row!.id}::uuid, ${access.data.id}::uuid)`;
    }
    return { id: row!.id, ref: { type: "contacts.book", id: shortId } };
  };
  const contactMove = async (sameReaders: boolean): Promise<Prepared> => {
    const [mia, anna, ben] = [
      await agents.addPerson("Mia Muster"),
      await agents.addPerson("Anna Example"),
      await agents.addPerson("Ben Example"),
    ];
    const user = (userId: string): Principal => ({ type: "user", userId });
    const from = await book([
      [user(mia), "admin"],
      [user(anna), "read"],
    ]);
    const to = await book([
      [user(mia), "admin"],
      [user(sameReaders ? anna : ben), "read"],
    ]);
    const contactId = testShortId();
    const [contact] = await sql<{ updated_at: Date }[]>`
      INSERT INTO contacts.contacts (short_id, book_id, label) VALUES (${contactId}, ${from.id}::uuid, 'Nora Beispiel') RETURNING updated_at`;
    return {
      definitions: contactsCapabilities,
      by: mia,
      call: {
        target: from.ref,
        refs: { targetBookId: to.ref },
        input: { contactId, expectedUpdatedAt: contact!.updated_at.toISOString() },
      },
      reach: () => canRead("contacts", contactsCapabilities, "contact.read", { id: contactId }, [mia, anna, ben]),
    };
  };

  const skillAccess = async (): Promise<Prepared> => {
    const [mia, ben] = [await agents.addPerson("Mia Muster"), await agents.addPerson("Ben Example")];
    const created = await invoke("core", aiCapabilities, "action", "ai.skill.create", mia, {
      input: { name: `notes-${testShortId().toLowerCase()}`, description: "How we write notes.", instructions: "Write short sentences." },
    });
    const id = created.ok ? created.data.refs?.[0]?.id : undefined;
    if (!id) throw new Error(`The Skill was not created: ${JSON.stringify(created)}`);
    const access = await invoke("core", aiCapabilities, "query", "ai.skill.access.read", mia, { input: { skillId: id } });
    if (!access.ok) throw new Error(access.error.message);
    const { accessRevision } = z.object({ accessRevision: z.string() }).parse(access.data.data);
    return {
      definitions: aiCapabilities,
      by: mia,
      call: {
        target: { type: "core.ai.skill", id },
        input: { principal: { type: "user", userId: ben }, permission: "read", expectedAccessRevision: accessRevision },
      },
      reach: () => canRead("core", aiCapabilities, "ai.skill.read", { id }, [mia, ben]),
    };
  };

  // Code: it may do only what is approved, so the right belongs to the Code of a person.
  const admin = async (name: string) => {
    const id = await agents.addPerson(name);
    await sql`UPDATE auth.users SET admin = true WHERE id = ${id}::uuid`;
    return id;
  };
  const codeContext = async (userId: string) => createCodeResourceContext({ authority: await authorityOf(userId), locale: "en" });
  const weekly: Pick<CodeCheckedVersionManifest, "entrypoints" | "policyRows"> = {
    entrypoints: [{ kind: "schedule", entrypoint: "weekly", cron: "0 8 * * 1", file: "code.ts", line: 1 }],
    policyRows: ["silent_shared"],
  };
  const codeVersion = async ({ entrypoints, policyRows } = weekly) => {
    const [mia, ben] = [await admin("Mia Muster"), await agents.addPerson("Ben Example")];
    const codeId = `c_${testShortId(10).toLowerCase()}`;
    await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title, created_by)
      VALUES (${codeId}, 'person', ${ben}::uuid, 'Weekly report', ${ben}::uuid)`;
    const sourceFiles = { "code.ts": "export const report = true;\n" };
    const bundle = "bundle";
    const manifest: CodeCheckedVersionManifest = {
      version: 1,
      entry: "code.ts",
      hashes: { source: codeSourceHash(sourceFiles, "code.ts"), bundle: codeBundleHash(bundle), sdk: "a".repeat(64) },
      entrypoints,
      ai: false,
      policyRows,
      permissions: [],
    };
    const context = await codeContext(ben);
    const submission = await submitCodeVersion({ codeId, sourceFiles, bundle, manifest, baseVersionId: null }, context);
    const { code } = await readCode(codeId, context);
    const approved = () =>
      sql
        .begin((tx) => requireCodeVersionApproval(code, submission.version.id, tx))
        .then(
          () => true,
          () => false,
        );
    return { mia, ben, ref: { type: "core.code", id: codeId }, binding: submission.binding, approved };
  };
  const codeApproval = async (): Promise<Prepared> => {
    const { mia, ref, binding, approved } = await codeVersion();
    const { codeId: _codeId, ...input } = binding;
    return { definitions: aiCapabilities, by: mia, call: { target: ref, input }, reach: approved };
  };
  const codeRevocation = async (): Promise<Prepared> => {
    const { mia, ref, binding, approved } = await codeVersion();
    await decideCodeVersion(binding, { outcome: "approved" }, await codeContext(mia));
    return { definitions: aiCapabilities, by: mia, call: { target: ref, input: { versionId: binding.versionId } }, reach: approved };
  };
  /** Sets whether Code may serve public pages, and pauses the Code that may no longer run, as Core does in the background. */
  const allowPublicPages = async (value: "admin" | "never", administrator: string) => {
    const { revision, definition } = await readCodePolicySnapshot();
    const rules = definition.rules.filter(({ groupId, row }) => groupId !== null || row !== "public_routes");
    await updateCodePolicy(
      { revision, definition: { preset: "custom", rules: [...rules, { groupId: null, row: "public_routes", value }] } },
      await codeContext(administrator),
    );
    const jobs = await sql<Parameters<typeof processCodePolicyPauseBatch>[0][]>`SELECT * FROM code.policy_pause_outbox ORDER BY revision`;
    for (const job of jobs) {
      await processCodePolicyPauseBatch(job);
      await sql`DELETE FROM code.policy_pause_outbox WHERE id = ${job.id}::uuid`;
    }
  };
  /** Paused Code with a page that needs no sign-in. The policy closes such a page, and a person who pauses does not. */
  const codeResume = async (pausedBy: "policy" | "person"): Promise<Prepared> => {
    const administrator = await admin("Cleo Example");
    await allowPublicPages("admin", administrator);
    const { mia, ben, ref, binding } = await codeVersion({
      entrypoints: [
        ...weekly.entrypoints,
        {
          kind: "route",
          entrypoint: "route:GET:/",
          route: { method: "GET", path: "/", public: true },
          cron: null,
          file: "code.ts",
          line: 2,
        },
      ],
      policyRows: ["silent_shared", "public_routes"],
    });
    await decideCodeVersion(binding, { outcome: "approved" }, await codeContext(mia));
    await sql`UPDATE code.codes SET active_version_id = ${binding.versionId}::uuid, state = 'active' WHERE id = ${ref.id}`;
    if (pausedBy === "person") await setCodePaused(ref.id, true, await codeContext(ben));
    else {
      await allowPublicPages("never", administrator);
      await allowPublicPages("admin", administrator);
    }
    return {
      definitions: aiCapabilities,
      by: ben,
      call: { target: ref, input: {} },
      // What a visitor without an account gets.
      reach: () =>
        codeRequestVersion(ref.id).then(
          ({ manifest }) => manifest.entrypoints.some(({ route }) => route?.public),
          ({ code }: { code: string }) => code,
        ),
    };
  };
  const codePolicy = async (): Promise<Prepared> => {
    const [mia, anna, ben] = [await admin("Mia Muster"), await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    const name = `writers-${testShortId().toLowerCase()}`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna}::uuid, ${group!.id}::uuid)`;
    const { revision, definition } = await readCodePolicySnapshot();
    const next: CodePolicyDefinition = {
      preset: "custom",
      rules: [...definition.rules, { groupId: group!.id, row: "silent_shared", value: "automatic" }],
    };
    const administrator = await codeContext(mia);
    return {
      definitions: aiCapabilities,
      by: mia,
      call: { input: { revision, definition: next } },
      reach: () =>
        Promise.all(
          [anna, ben].map(async (userId) => {
            const { rows } = await effectiveCodePolicy({ owner: { kind: "person", userId } }, administrator);
            return rows.find(({ row }) => row === "silent_shared")?.value;
          }),
        ),
    };
  };

  // The example application: Nora looks after the north bed and nobody after the south bed.
  const greenhouse = async (call: Call, reach: (app: ExampleApp) => unknown): Promise<Prepared> => {
    const app = exampleApp("full", { id: "example-app" });
    return { definitions: app.capabilities, by: await agents.addPerson("Mia Muster"), call, reach: async () => reach(app) };
  };
  /** Who sees each plant. */
  const plantReaders = ({ garden }: ExampleApp) =>
    garden.plants.map(({ id, bed }) => [id, garden.helpers.filter((helper) => helper.bed === bed).map(({ name }) => name)]);

  const CASES: Case[] = [
    { action: "contacts.contact.move", call: "to a book with another reader", changesAccess: true, prepare: () => contactMove(false) },
    { action: "contacts.contact.move", call: "to a book with the same readers", changesAccess: false, prepare: () => contactMove(true) },
    { action: "core.ai.skill.access.change", call: "that lets somebody use a Skill", changesAccess: true, prepare: skillAccess },
    { action: "core.code.version.approve", call: "that gives Code its rights", changesAccess: true, prepare: codeApproval },
    { action: "core.code.version.revoke", call: "that takes the rights from Code", changesAccess: true, prepare: codeRevocation },
    {
      action: "core.code.resume",
      call: "after the policy had closed a public page",
      changesAccess: true,
      prepare: () => codeResume("policy"),
    },
    {
      action: "core.code.resume",
      call: "after a person paused it and the page stayed open",
      changesAccess: false,
      prepare: () => codeResume("person"),
    },
    { action: "core.code.policy.update", call: "that lets a group do more with Code", changesAccess: true, prepare: codePolicy },
    {
      action: "example-app.bed.share",
      call: "with a new helper",
      changesAccess: true,
      prepare: () => greenhouse({ input: { id: "bed-south", helper: "Jonas Probe" } }, plantReaders),
    },
    {
      action: "example-app.plant.move",
      call: "to a bed that somebody looks after",
      changesAccess: true,
      prepare: () => greenhouse({ input: { id: "plant-tomato", bed: "bed-north" } }, plantReaders),
    },
    {
      action: "example-app.plant.move",
      call: "away from the bed that somebody looks after",
      changesAccess: true,
      prepare: () => greenhouse({ input: { id: "plant-fern", bed: "bed-south" } }, plantReaders),
    },
    {
      action: "example-app.plant.move",
      call: "to the bed where it is",
      changesAccess: false,
      prepare: () => greenhouse({ input: { id: "plant-tomato", bed: "bed-south" } }, plantReaders),
    },
  ];

  describe.each(CASES)("$action $call", ({ action, changesAccess, prepare }) => {
    test(changesAccess
      ? "asks because it changes access, whatever is set"
      : "runs alone, because nobody gains or loses access", async () => {
      const [, appId = "", localId = ""] = /^([^.]+)\.(.+)$/.exec(action) ?? [];
      const { definitions, by, call, reach } = await prepare();
      const app = compiled(appId, definitions);
      const operation = agentOperation(app.manifest, localId);
      if (!operation) throw new Error(`${appId} has no ${localId}`);

      const review = await reviewCompiledCapability({
        compiled: app,
        localId,
        ...call,
        expectedSchemaHash: app.actions.get(localId)!.manifest.schemaHash,
        context: await contextOf(by),
      });
      if (!review.ok) throw new Error(`${review.error.code} ${review.error.message}`);
      expect(decideForAgent({ operation, setting: { level: "auto", revision: operation.revision }, review: review.data })).toEqual(
        changesAccess ? { level: "ask", reason: "changes_access" } : { level: "auto", reason: "setting" },
      );

      // The answer is true: the call itself changes what somebody reaches, or it does not.
      const before = await reach();
      const result = await invoke(appId, definitions, "action", localId, by, call);
      if (!result.ok) throw new Error(`${result.error.code} ${result.error.message}`);
      if (changesAccess) expect(await reach()).not.toEqual(before);
      else expect(await reach()).toEqual(before);
    }, 60_000);
  });
});
