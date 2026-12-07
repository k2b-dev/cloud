import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import { AccountSourceVerifyDataSchema, AccountSourceVerifyInputSchema } from "../../packages/cloud/src/contracts/account-source";
import { defineCapabilities } from "../../packages/cloud/src/contracts/capabilities";
import { codeOwnerProjectInstall } from "../../packages/cloud/src/contracts/code-owner-project";
import { capabilityTargetGaps, rule } from "./capability-targets";

test("the shared owner-project contract exempts only its foreign owner and stays unavailable to Code", () => {
  const action = {
    ...codeOwnerProjectInstall,
    title: "Install owner Code",
    description: "Check and save a managed resource's first Code version.",
    destructive: false,
    openWorld: false,
    idempotency: "none" as const,
    run: () => ({ ok: true as const, data: { data: { codeId: "c_test", versionId: "11111111-1111-4111-8111-111111111111" } } }),
  };
  const gaps = (code: false | undefined, input = action.input) =>
    capabilityTargetGaps(
      compileCapabilities(
        "core",
        defineCapabilities({
          protocolVersion: 2,
          actions: { "code.owner.project.install": { ...action, code, input } },
        }),
      ).manifest,
    );
  expect(gaps(false)).toEqual([]);
  expect(gaps(undefined)).toEqual(["core.code.owner.project.install: owner.id"]);
  expect(gaps(false, action.input.extend({ codeId: z.string().describe("A different resource.") }))).toEqual([
    "core.code.owner.project.install: codeId",
  ]);
});

test("reports an intentionally wrong Action and allows declared targets and app-wide Actions", () => {
  const action = {
    title: "Rename",
    description: "Rename one item.",
    input: z.object({ itemId: z.string().describe("Stable item ID.") }).strict(),
    data: z.object({}).strict(),
    destructive: false,
    openWorld: false,
    idempotency: "none" as const,
    run: () => ({ ok: true as const, data: { data: {} } }),
  };
  const manifest = compileCapabilities(
    "fixture",
    defineCapabilities({
      protocolVersion: 2,
      types: { folder: { title: "Folder", description: "A folder." } },
      actions: {
        wrong: action,
        correct: { ...action, target: "folder" },
        create: { ...action, input: z.object({ title: z.string().describe("New folder name.") }).strict() },
        nested: {
          ...action,
          input: z.object({ child: z.object({ resource_id: z.string().describe("Resource ID.") }).describe("Resource.") }).strict(),
        },
        batch: {
          ...action,
          input: z.object({ children: z.array(z.object({ itemId: z.string().describe("Resource ID.") })).describe("Children.") }).strict(),
        },
        shared: {
          ...action,
          input: z
            .object({
              child: z
                .object({ itemId: z.string().describe("Resource ID.") })
                .strict()
                .meta({ id: "CapabilityTargetsSharedChild" })
                .describe("Child."),
            })
            .strict(),
        },
        union: {
          ...action,
          input: z
            .object({ child: z.union([z.object({ itemId: z.string().describe("Resource ID.") }), z.null()]).describe("Child.") })
            .strict(),
        },
      },
    }),
  ).manifest;
  expect(capabilityTargetGaps(manifest)).toEqual([
    "fixture.batch: children[].itemId",
    "fixture.nested: child.resource_id",
    "fixture.shared: child.itemId",
    "fixture.union: child.itemId",
    "fixture.wrong: itemId",
  ]);
});

test("reviewed input exceptions require code:false and exempt only the named field", () => {
  const action = {
    title: "Forget",
    description: "Forget one offline application.",
    input: z.object({ appId: z.string().describe("Offline application ID.") }).strict(),
    data: z.object({}).strict(),
    destructive: false,
    openWorld: false,
    idempotency: "none" as const,
    run: () => ({ ok: true as const, data: { data: {} } }),
  };
  const manifest = (definition: typeof action & { code?: false }) =>
    compileCapabilities("gateway-ops", defineCapabilities({ protocolVersion: 2, actions: { "app-status.forget": definition } })).manifest;
  expect(capabilityTargetGaps(manifest(action))).toEqual(["gateway-ops.app-status.forget: appId"]);
  expect(capabilityTargetGaps(manifest({ ...action, code: false }))).toEqual([]);
  expect(
    capabilityTargetGaps(
      manifest({
        ...action,
        code: false,
        input: action.input.extend({ itemId: z.string().describe("Another resource.") }),
      }),
    ),
  ).toEqual(["gateway-ops.app-status.forget: itemId"]);
  const policy = compileCapabilities(
    "core",
    defineCapabilities({
      protocolVersion: 2,
      actions: {
        "code.policy.update": {
          ...action,
          code: false,
          input: z
            .object({
              definition: z
                .object({
                  rules: z
                    .array(
                      z.object({
                        groupId: z.string().nullable().describe("Rule group selector."),
                      }),
                    )
                    .describe("Policy rows."),
                })
                .describe("Installation policy."),
            })
            .strict(),
        },
      },
    }),
  ).manifest;
  expect(capabilityTargetGaps(policy)).toEqual([]);
  const foreign = compileCapabilities(
    "chat",
    defineCapabilities({
      protocolVersion: 2,
      actions: {
        "discussion.post": {
          ...action,
          code: false,
          input: z
            .object({
              ref: z
                .object({ type: z.string().describe("Foreign resource Type."), id: z.string().describe("Foreign resource ID.") })
                .describe("Foreign item."),
            })
            .strict(),
        },
      },
    }),
  ).manifest;
  expect(capabilityTargetGaps(foreign)).toEqual([]);
  expect(capabilityTargetGaps({ ...foreign, appId: "other" })).toEqual(["other.discussion.post: ref.id"]);
});

test("the rule fails an intentionally wrong repository without an enforcement flag", async () => {
  const root = await mkdtemp(join(tmpdir(), "capability-target-rule-"));
  try {
    const src = join(root, "packages", "fixture", "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/fixture"] } }));
    await writeFile(join(src, "index.ts"), 'import { capabilities } from "./capabilities";\nconst app = { capabilities: capabilities };');
    // Use the installed schema library while keeping the fixture workspace disposable.
    await writeFile(
      join(src, "capabilities.ts"),
      `
      import { z } from ${JSON.stringify(import.meta.resolve("zod"))};
      export const capabilities = {
        protocolVersion: 2,
        actions: { wrong: {
          title: "Wrong", description: "An Action missing its target.",
          input: z.object({ itemId: z.string().describe("Item ID.") }).strict(),
          data: z.object({}).strict(),
          destructive: false, openWorld: false, idempotency: "none",
          run: () => ({ ok: true, data: { data: {} } }),
        } },
      };
    `,
    );
    expect(await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).toEqual([
      { file: join(src, "capabilities.ts"), message: "Action needs a target: fixture.wrong: itemId" },
    ]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("untargeted personal chat creation exempts only its optional Project context", () => {
  const action = {
    title: "Create a new chat",
    description: "Create an empty personal chat, optionally in a readable Project.",
    input: z.strictObject({
      title: z.string().describe("Chat title."),
      project: z
        .strictObject({ type: z.literal("core.ai.project").describe("Project type."), id: z.string().describe("Project ID.") })
        .optional()
        .describe("Optional readable Project."),
    }),
    data: z.strictObject({}),
    destructive: false,
    openWorld: false,
    idempotency: "required" as const,
    run: () => ({ ok: true as const, data: { data: {} } }),
  };
  const manifest = compileCapabilities("core", defineCapabilities({ protocolVersion: 2, actions: { "ai.chat.create": action } })).manifest;
  expect(capabilityTargetGaps(manifest)).toEqual([]);
  expect(capabilityTargetGaps({ ...manifest, appId: "other" })).toEqual(["other.ai.chat.create: project.id"]);
  const extra = compileCapabilities(
    "core",
    defineCapabilities({
      protocolVersion: 2,
      actions: { "ai.chat.create": { ...action, input: action.input.extend({ chatId: z.string().describe("Existing chat.") }) } },
    }),
  ).manifest;
  expect(capabilityTargetGaps(extra)).toEqual(["core.ai.chat.create: chatId"]);
});

test("owner-only Code declarations generate no target-rights Actions", () => {
  const manifest = compileCapabilities("third-party", defineCapabilities({ protocolVersion: 2, code: {} })).manifest;
  expect(manifest.actions).toEqual([]);
  expect(capabilityTargetGaps(manifest)).toEqual([]);
});

test("foreign calendar response correlation is a field-specific code:false exception", () => {
  const action = {
    title: "Record response",
    description: "Correlate a foreign Mail draft.",
    input: z
      .object({
        mailboxId: z.string().describe("Foreign mailbox ID."),
        messageId: z.string().describe("Foreign message ID."),
        draftId: z.string().describe("Foreign draft ID."),
      })
      .strict(),
    data: z.object({}).strict(),
    destructive: false,
    openWorld: false,
    idempotency: "none" as const,
    run: () => ({ ok: true as const, data: { data: {} } }),
  };
  const manifest = (code?: false) =>
    compileCapabilities(
      "spaces",
      defineCapabilities({
        protocolVersion: 2,
        actions: { "calendar-invitation.response.commit": { ...action, ...(code === false ? { code } : {}) } },
      }),
    ).manifest;
  expect(capabilityTargetGaps(manifest(false))).toEqual([]);
  expect(capabilityTargetGaps(manifest())).toEqual(["spaces.calendar-invitation.response.commit: mailboxId, messageId, draftId"]);
});

test("an account source exempts only the external ID of its declared sign-in check", () => {
  const verify = {
    title: "Check a sign-in",
    description: "Checks a password of the account.",
    input: AccountSourceVerifyInputSchema,
    data: AccountSourceVerifyDataSchema,
    destructive: false,
    openWorld: false,
    idempotency: "none" as const,
    run: () => ({ ok: true as const, data: { data: { outcome: "invalid" as const } } }),
    app: {
      permission: "accounts:sign-in",
      callers: ["core"],
      run: () => ({ ok: true as const, data: { data: { outcome: "invalid" as const } } }),
    },
  };
  const gaps = (declared: boolean) =>
    capabilityTargetGaps(
      compileCapabilities(
        "fixture",
        defineCapabilities({
          protocolVersion: 2,
          actions: { verify, lookup: verify },
          ...(declared ? { accountSource: { title: "Directory", signIn: { verify: "verify" } } } : {}),
        }),
      ).manifest,
    );
  expect(gaps(true)).toEqual(["fixture.lookup: externalId"]);
  expect(gaps(false)).toEqual(["fixture.lookup: externalId", "fixture.verify: externalId"]);
});
