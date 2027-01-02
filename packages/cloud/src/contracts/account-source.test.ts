import { expect, spyOn, test } from "bun:test";
import { z } from "zod";
import { capabilityHash, compileCapabilities } from "../_internal/capabilities";
import { resolveLiveCapabilityRegistryEntry } from "../_internal/registry";
import { compileCapabilityManifest } from "../capabilities/testing";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import * as source from "./account-source";
import { type CapabilityDefinitions, CapabilityManifestSchema } from "./capabilities";

const refused = async () => ({ ok: false as const, error: { code: "FORBIDDEN", message: "Core only", status: 403 as const } });
const signIn = {
  permission: "accounts:sign-in" as const,
  callers: ["core"] as readonly string[] | undefined,
  run: async () => ({ ok: true as const, data: { data: { outcome: "invalid" as const } } }),
};
const definitions = (): CapabilityDefinitions => ({
  protocolVersion: 3,
  actions: {
    verify: {
      title: "Verify sign-in",
      description: "Checks a sign-in attempt in the directory.",
      input: source.AccountSourceVerifyInputSchema,
      data: source.AccountSourceVerifyDataSchema,
      openWorld: false,
      destructive: false,
      idempotency: "none",
      run: refused,
      app: signIn,
    },
    "change-expired": {
      title: "Change expired password",
      description: "Replaces an expired password in the directory.",
      input: source.AccountSourceChangeExpiredInputSchema,
      data: source.AccountSourceChangeExpiredDataSchema,
      openWorld: false,
      destructive: false,
      idempotency: "none",
      run: refused,
      app: { ...signIn, run: async () => ({ ok: true as const, data: { data: { outcome: "ok" as const } } }) },
    },
  },
  accountSource: {
    title: "FreeIPA",
    signIn: { verify: "verify", changeExpired: "change-expired" },
    manageHref: "/app/freeipa/me",
    adminHref: "/app/freeipa/accounts/{accountId}",
  },
});

test("an account source declaration compiles with Core-only sign-in Actions and survives manifest parsing", () => {
  const manifest = compileCapabilityManifest("freeipa", definitions());
  expect(manifest.accountSource).toEqual(definitions().accountSource!);
  expect(manifest.actions.map((action) => [action.localId, action.appPermission, action.appCallers])).toEqual([
    ["change-expired", "accounts:sign-in", ["core"]],
    ["verify", "accounts:sign-in", ["core"]],
  ]);
  expect(source.accountSourceIssues(manifest)).toEqual([]);
  const read = CapabilityManifestSchema.parse(JSON.parse(JSON.stringify(manifest)));
  expect(read.accountSource).toEqual(manifest.accountSource);
  expect(read.actions[0]?.appCallers).toEqual(["core"]);
  const { accountSource: _declared, ...plain } = definitions();
  expect(compileCapabilityManifest("freeipa", plain)).not.toHaveProperty("accountSource");
});

test("startup refuses sign-in Actions that others may call, wrong schemas and malformed declarations", () => {
  const verify = definitions().actions!.verify!;
  for (const [change, message] of [
    [{ app: { ...signIn, callers: undefined } }, 'app.callers ["core"]'],
    [{ app: { ...signIn, callers: ["core", "mail"] } }, 'app.callers ["core"]'],
    [{ app: { ...signIn, permission: "geo:query" } }, 'app.permission "accounts:sign-in"'],
    [{ app: undefined }, 'app.permission "accounts:sign-in"'],
    [{ destructive: true, idempotency: "required", review: refused }, "not destructive"],
    [{ input: source.AccountSourceChangeExpiredInputSchema }, "account-source contract"],
    [{ idempotency: "required" }, 'idempotency "none"'],
  ] as const) {
    expect(() =>
      compileCapabilities("freeipa", { ...definitions(), actions: { ...definitions().actions, verify: { ...verify, ...change } } }),
    ).toThrow(message);
  }
  for (const accountSource of [
    { title: "FreeIPA", signIn: { verify: "missing" } },
    { title: " ", signIn: { verify: "verify" } },
    { title: "FreeIPA", signIn: { verify: "verify" }, adminHref: "/app/freeipa/{uid}" },
    { title: "FreeIPA", signIn: { verify: "verify" }, manageHref: "https://elsewhere.test/me" },
    { title: "FreeIPA", signIn: { verify: "verify", reset: "verify" } },
  ])
    expect(() => compileCapabilities("freeipa", { ...definitions(), accountSource } as CapabilityDefinitions)).toThrow();
});

test("the published verify schema itself requires the external ID with ok, so an independent provider schema must too", () => {
  type Branch = { properties?: { outcome?: { const?: string; enum?: string[] } }; required?: string[] };
  const okBranch = (dataSchema: Record<string, unknown>) =>
    ((dataSchema.anyOf ?? dataSchema.oneOf) as Branch[] | undefined)?.find((branch) => branch.properties?.outcome?.const === "ok");
  const manifest = compileCapabilityManifest("freeipa", definitions());
  const published = manifest.actions.find((action) => action.localId === "verify")!.dataSchema;
  expect(okBranch(published)?.required).toEqual(expect.arrayContaining(["outcome", "externalId"]));
  const read = CapabilityManifestSchema.parse(JSON.parse(JSON.stringify(manifest)));
  expect(okBranch(read.actions.find((action) => action.localId === "verify")!.dataSchema)?.required).toContain("externalId");

  const verify = definitions().actions!.verify!;
  const outcome = z.enum(["ok", "invalid", "password_expired", "locked", "expired", "unavailable"]).describe("Outcome.");
  const loose = z.object({ outcome, externalId: z.string().min(1).max(255).optional().describe("Entry.") }).strict();
  expect(() =>
    compileCapabilities("freeipa", { ...definitions(), actions: { ...definitions().actions, verify: { ...verify, data: loose } } }),
  ).toThrow("account-source contract");
  const independent = z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("ok").describe("Right."), externalId: z.string().min(1).max(64).describe("Entry.") }).strict(),
    z.object({ outcome: z.enum(["invalid", "locked"]).describe("Refused.") }).strict(),
  ]);
  const compiled = compileCapabilityManifest("freeipa", {
    ...definitions(),
    actions: { ...definitions().actions, verify: { ...verify, data: independent } },
  });
  expect(source.accountSourceIssues(compiled)).toEqual([]);
});

test("app.callers lists distinct application IDs and is part of the operation's schema binding", () => {
  const verify = definitions().actions!.verify!;
  const compile = (callers: readonly string[] | undefined) =>
    compileCapabilities("freeipa", {
      protocolVersion: 3,
      actions: { verify: { ...verify, app: { ...signIn, callers } } },
    }).actions.get("verify")!.manifest;
  for (const callers of [[], ["Core"], ["core", "core"], Array.from({ length: 17 }, (_, i) => `app-${i}`)])
    expect(() => compile(callers)).toThrow("app.callers");
  expect(compile(["core"]).schemaHash).not.toBe(compile(["core", "mail"]).schemaHash);
  expect(compile(undefined)).not.toHaveProperty("appCallers");
});

test("registry ignores an account source whose sign-in Action accepts other callers, and logs once per manifest", () => {
  const manifest = compileCapabilityManifest("freeipa", definitions());
  const verify = manifest.actions.find((action) => action.localId === "verify")!;
  delete verify.appCallers;
  verify.schemaHash = capabilityHash({
    inputSchema: verify.inputSchema,
    dataSchema: verify.dataSchema,
    appPermission: verify.appPermission,
  });
  const { manifestHash: _hash, ...base } = manifest;
  manifest.manifestHash = capabilityHash(base);
  const app = {
    id: "freeipa",
    name: "FreeIPA",
    icon: "ti ti-users",
    description: "Directory",
    baseUrl: "http://freeipa:3000",
    routes: ["/app/freeipa"],
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    capabilities: { protocolVersion: 3, manifestHash: manifest.manifestHash },
  };
  const log = spyOn(console, "error").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (let count = 0; count < 3; count++) {
      const entry = resolveLiveCapabilityRegistryEntry("capabilities/freeipa", { appId: "freeipa", manifest }, app);
      expect(entry?.manifest).not.toHaveProperty("accountSource");
      expect(entry?.manifest.actions.map((action) => action.localId)).toEqual(["change-expired", "verify"]);
    }
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
    warn.mockRestore();
  }
});

test("sign-in schemas bind the attempt, never let ok pass without the directory entry, and bound passwords", () => {
  const attempt = { attempt: "8f7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910", handle: "ada", externalId: "e-ada", password: "secret" };
  expect(source.AccountSourceVerifyInputSchema.safeParse(attempt).success).toBe(true);
  for (const change of [{ attempt: undefined }, { password: "" }, { password: "x".repeat(1025) }, { handle: "a:b" }, { extra: 1 }])
    expect(source.AccountSourceVerifyInputSchema.safeParse({ ...attempt, ...change }).success).toBe(false);
  expect(source.AccountSourceVerifyDataSchema.safeParse({ outcome: "ok" }).success).toBe(false);
  expect(source.AccountSourceVerifyDataSchema.safeParse({ outcome: "ok", externalId: "e-ada" }).success).toBe(true);
  expect(source.AccountSourceVerifyDataSchema.safeParse({ outcome: "unknown_user" }).success).toBe(false);
  expect(source.AccountSourceChangeExpiredInputSchema.safeParse({ ...attempt, newPassword: "next" }).success).toBe(true);
});
