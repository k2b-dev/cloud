import { expect, test } from "bun:test";
import { rootTestDiagnostics } from "./typecheck";

test("the root tests count only their own diagnostics, each with its detail lines", () => {
  const output = [
    "packages/spaces/src/service/items.ts(3,22): error TS2307: Cannot find module '@/contracts' or its corresponding type declarations.",
    "tests/app-pwa-gateway.integration.test.ts(11,33): error TS2307: Cannot find module '../packages/gateway/src/trie' or its corresponding type declarations.",
    "tests/integration/mail.integration.test.ts(210,50): error TS2345: Argument of type '{ requestId: null; }' is not assignable to parameter of type 'Context'.",
    "  Property 'authority' is missing in type '{ requestId: null; }' but required in type 'Context'.",
    "packages/oauth/src/routes.ts(9,1): error TS2307: Cannot find module '@/contracts' or its corresponding type declarations.",
  ].join("\n");

  expect(rootTestDiagnostics(output)).toEqual([
    "tests/app-pwa-gateway.integration.test.ts(11,33): error TS2307: Cannot find module '../packages/gateway/src/trie' or its corresponding type declarations.",
    "tests/integration/mail.integration.test.ts(210,50): error TS2345: Argument of type '{ requestId: null; }' is not assignable to parameter of type 'Context'.\n  Property 'authority' is missing in type '{ requestId: null; }' but required in type 'Context'.",
  ]);
  expect(rootTestDiagnostics("")).toEqual([]);
});
