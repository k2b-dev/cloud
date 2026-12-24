import { describe, expect, test } from "bun:test";
import { rootTestsFailure } from "./typecheck";

const packageDiagnostic =
  "apps/cloud/services/spaces/src/service/items.ts(3,22): error TS2307: Cannot find module '@/contracts' or its corresponding type declarations.";
const rootDiagnostic = [
  "tests/integration/mail.integration.test.ts(210,50): error TS2345: Argument of type '{ requestId: null; }' is not assignable to parameter of type 'Context'.",
  "  Property 'authority' is missing in type '{ requestId: null; }' but required in type 'Context'.",
].join("\n");

describe("the root tests typecheck", () => {
  test("passes a clean run", () => {
    expect(rootTestsFailure(0, "")).toBeNull();
  });

  test("passes when only application sources report diagnostics", () => {
    expect(rootTestsFailure(1, [packageDiagnostic, packageDiagnostic.replace("spaces", "oauth")].join("\n"))).toBeNull();
  });

  test("fails on a diagnostic in a root test, with its detail lines", () => {
    expect(rootTestsFailure(1, [packageDiagnostic, rootDiagnostic].join("\n"))).toBe(rootDiagnostic);
  });

  test("fails on a crash even when an application diagnostic came first", () => {
    const output = [packageDiagnostic, "panic: runtime error: invalid memory address", "goroutine 1 [running]:"].join("\n");
    expect(rootTestsFailure(134, output)).toBe(output);
  });

  test("fails on a configuration or global error next to application diagnostics", () => {
    const global = "error TS5058: The specified path does not exist: 'tests/tsconfig.json'.";
    const configuration = "tsconfig.base.json(4,5): error TS5023: Unknown compiler option 'bogus'.";
    expect(rootTestsFailure(1, [packageDiagnostic, global].join("\n"))).toBe(global);
    expect(rootTestsFailure(1, [packageDiagnostic, configuration].join("\n"))).toBe(configuration);
  });

  test("fails a failed run without output", () => {
    expect(rootTestsFailure(1, "")).toBe("no output");
    expect(rootTestsFailure(2, "")).toBe("no output");
  });
});
