import { expect, test } from "bun:test";
import { AI_INFERENCE_SCOPE, apiKeyAnswer, isLegacyLimitedApiKey, isModelsOnlyApiKey } from "../contracts/shared";

test("models-only detection includes mixed scopes", () => {
  expect(isModelsOnlyApiKey({ scopes: [] })).toBe(false);
  expect(isModelsOnlyApiKey({ scopes: ["read", AI_INFERENCE_SCOPE] })).toBe(true);
});
test("P15: only keys that leave out part of read, write and admin show as legacy, limited", () => {
  expect(isLegacyLimitedApiKey({ scopes: ["read", "write", "admin"] })).toBe(false);
  expect(isLegacyLimitedApiKey({ scopes: ["admin", "read", "write", "files:read"] })).toBe(false);
  expect(isLegacyLimitedApiKey({ scopes: [AI_INFERENCE_SCOPE] })).toBe(false);
  expect(isLegacyLimitedApiKey({ scopes: ["read"] })).toBe(true);
  expect(isLegacyLimitedApiKey({ scopes: [] })).toBe(true);
});

test("a key without scopes is neither limited nor only for AI models, and an answer keeps the list that older clients read", () => {
  expect(isLegacyLimitedApiKey({ scopes: null })).toBe(false);
  expect(isModelsOnlyApiKey({ scopes: null })).toBe(false);
  expect(apiKeyAnswer({ id: "a", scopes: null }, "owner")).toEqual({ id: "a", scopes: [] });
  expect(apiKeyAnswer({ id: "a", scopes: null }, "own")).toEqual({ id: "a", scopes: ["read", "write", "admin"] });
  for (const scopes of [[], ["read"], [AI_INFERENCE_SCOPE]]) expect(apiKeyAnswer({ scopes }, "own")).toEqual({ scopes });
});
