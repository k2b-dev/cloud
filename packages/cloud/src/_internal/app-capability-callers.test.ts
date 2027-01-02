import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { z } from "zod";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { dispatchCapability } from "../api/capabilities";
import * as executions from "../capabilities/executions";
import { type CapabilityAppExecutionContext, type CapabilityExecutionContext, defineCapabilities } from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import * as appKeys from "../services/app-keys";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import * as invocation from "../services/identity/invocation-token";
import * as settings from "../services/settings";
import { createAppCapabilityRoutes } from "./app-capabilities";
import { compileCapabilities, invokeCompiledCapability } from "./capabilities";

useUnitClients();
const now = new Date("2030-01-02T03:04:05Z");
const keyId = "22222222-2222-4222-8222-222222222222";
const pair = await generateKeyPair("RS256", { extractable: true });
const signer = {
  kid: "33333333-3333-4333-8333-333333333333",
  key: pair.privateKey,
  signUntil: new Date("2030-01-02T04:00:00Z"),
  issuer: "https://cloud.example.test",
};
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: signer.kid, alg: "RS256", use: "sig" }] });
const input = z.object({ text: z.string().max(100).describe("Text to check.") }).strict();
const data = z.object({ text: z.string() }).strict();
let ran = 0;
const compiled = compileCapabilities(
  "provider",
  defineCapabilities({
    protocolVersion: 3,
    actions: {
      check: {
        title: "Check",
        description: "Only Core calls this.",
        input,
        data,
        openWorld: false,
        destructive: false,
        idempotency: "none",
        run: (value) => {
          ran++;
          return { ok: true, data: { data: value } };
        },
        app: {
          permission: "accounts:sign-in",
          callers: ["core"],
          run: (value) => {
            ran++;
            return { ok: true, data: { data: value } };
          },
        },
      },
    },
  }),
);
const operation = compiled.actions.get("check")!.manifest;
const entry: CapabilityRegistryEntry = {
  appId: "provider",
  appName: "Provider",
  appIcon: "ti ti-box",
  appDescription: "Provider",
  endpoint: "http://provider.test/api/_internal/capabilities/v1",
  manifest: compiled.manifest,
};
const appContext = (appId: string): CapabilityAppExecutionContext => ({
  actor: { kind: "app", appId, keyId },
  accessSubject: { type: "none" },
  user: null,
  locale: "en",
  requestId: "callers-test",
  origin: "app",
  signal: new AbortController().signal,
});
beforeEach(() => {
  setSystemTime(now);
  ran = 0;
});
afterEach(() => setSystemTime());

test("the provider runs an operation with listed callers only for those applications", async () => {
  const call = (context: CapabilityAppExecutionContext | CapabilityExecutionContext) =>
    invokeCompiledCapability({
      compiled,
      kind: "action",
      localId: "check",
      input: { text: "x" },
      expectedSchemaHash: operation.schemaHash,
      context,
    });
  expect(await call(appContext("core"))).toEqual({ ok: true, data: { data: { text: "x" } } });
  expect(await call(appContext("mail"))).toMatchObject({ ok: false, error: { status: 403 } });
  const person = { ...appContext("core"), actor: { kind: "user", userId: "u" } } as unknown as CapabilityExecutionContext;
  expect(await call(person)).toMatchObject({ ok: false, error: { status: 403 } });
  expect(ran).toBe(1);
});

test("Core admits only listed callers, also when another app declares the permission, and never a person", async () => {
  const record = spyOn(executions, "recordCapabilityExecution").mockResolvedValue("recorded");
  try {
    for (const [caller, status] of [
      ["core", 200],
      ["mail", 403],
      [null, 403],
    ] as const) {
      let sent = 0;
      const response = await dispatchCapability({
        request: new Request("http://core.test/invoke"),
        kind: "actions",
        origin: "app",
        appId: "provider",
        capabilityId: "check",
        input: { text: "x" },
        ...(caller ? { appCaller: { appId: caller, keyId } } : {}),
        dependencies: {
          getCapability: async () => entry,
          getApp: async (id) => ({
            id,
            name: id,
            description: "Caller",
            icon: "ti ti-box",
            baseUrl: "http://app.test",
            invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
            routes: [],
            platformPermissions: ["accounts:sign-in"],
          }),
          checkAppCapabilityRate: async () => ({ limited: false, resetIn: 1000 }),
          withActiveSigner: async (_purpose, callback) => callback(signer, {} as never),
          fetch: async () => {
            sent++;
            return Response.json({ data: { text: "x" } });
          },
        },
      });
      expect([caller, response.status]).toEqual([caller, status]);
      expect(sent).toBe(status === 200 ? 1 : 0);
      if (status === 403)
        expect(await response.json()).toMatchObject({ code: expect.stringMatching(/NOT_ADMITTED|FORBIDDEN|UNAUTHORIZED/) });
    }
  } finally {
    record.mockRestore();
  }
});

test("the provider refuses a valid token for an unlisted caller before app code", async () => {
  const expected = {
    appId: "provider",
    kind: "action" as const,
    capabilityId: "check",
    permission: "accounts:sign-in",
    input: { text: "x" },
    schemaHash: operation.schemaHash,
  };
  const verifyReal = invocation.verifyAppCapabilityInvocation;
  const verify = spyOn(invocation, "verifyAppCapabilityInvocation").mockImplementation((token, binding) =>
    verifyReal(token, binding, { issuer: signer.issuer, key: jwks, now }),
  );
  const active = spyOn(appKeys, "getActiveAppKey").mockResolvedValue({ keyId } as never);
  const locale = spyOn(settings, "get").mockResolvedValue("en");
  try {
    const routes = new Hono().route("/", createAppCapabilityRoutes(compiled));
    for (const [appId, status] of [
      ["core", 200],
      ["mail", 403],
    ] as const) {
      const signed = await invocation.signAppCapabilityInvocation({
        app: { appId, keyId },
        ...expected,
        targetAppId: "provider",
        requestId: "test",
        signer,
      });
      const response = await routes.request("http://provider.test/actions/check", {
        method: "POST",
        headers: { authorization: `Bearer ${signed.token}` },
        body: JSON.stringify({ input: expected.input }),
      });
      expect([appId, response.status]).toEqual([appId, status]);
    }
    expect(ran).toBe(1);
  } finally {
    verify.mockRestore();
    active.mockRestore();
    locale.mockRestore();
  }
});
