import { describe, expect, test } from "bun:test";
import { CAPABILITY_PROTOCOL_VERSION } from "../contracts/capabilities";
import type { AppRegistryEntry } from "../contracts/registry";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { assessRuntimeCompatibility } from "./runtime-compatibility";

const app = (id: string, syncVersion?: string): AppRegistryEntry => ({
  id,
  name: id,
  icon: "box",
  description: id,
  baseUrl: `http://${id}:3000`,
  routes: [`/${id}`],
  invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
  runtime: syncVersion ? { release: "sha-0123456789ab", syncVersion } : undefined,
});

describe("assessRuntimeCompatibility", () => {
  test("rejects a Redis (5.x) and NATS (6.x) runtime mix", () => {
    expect(assessRuntimeCompatibility([app("old", "5.9.1"), app("new", "6.2.0")])).toEqual([
      expect.objectContaining({ code: "mixed-sync-generation", severity: "error", appIds: ["old", "new"] }),
    ]);
  });

  test("warns about safe version drift", () => {
    expect(assessRuntimeCompatibility([app("a", "6.1.0"), app("b", "6.2.0")])).toEqual([
      expect.objectContaining({ code: "mixed-sync-version", severity: "warn" }),
    ]);
  });

  test("accepts matching and missing metadata", () => {
    expect(assessRuntimeCompatibility([app("a", "6.2.0"), app("b", "6.2.0"), app("old")])).toEqual([]);
  });

  test("names every running app that was built with another protocol version, with and without capabilities", () => {
    const manifestHash = "a".repeat(64);
    const apps = [
      app("now", "6.2.0"),
      { ...app("offers", "6.2.0"), capabilities: { protocolVersion: CAPABILITY_PROTOCOL_VERSION, manifestHash } },
      { ...app("silent", "6.2.0"), invocationVersion: undefined },
      { ...app("calls", "6.2.0"), invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION - 1 },
      { ...app("old", "6.2.0"), capabilities: { protocolVersion: CAPABILITY_PROTOCOL_VERSION - 1, manifestHash } },
    ];
    expect(assessRuntimeCompatibility(apps)).toEqual([
      expect.objectContaining({ code: "other-protocol-version", severity: "warn", appIds: ["silent", "calls", "old"] }),
    ]);
  });

  test("reports malformed versions without treating them as incompatible", () => {
    expect(assessRuntimeCompatibility([app("bad", "next")])).toEqual([
      expect.objectContaining({ code: "invalid-sync-version", severity: "warn", appIds: ["bad"] }),
    ]);
  });
});
