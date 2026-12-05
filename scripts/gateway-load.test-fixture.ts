// Explicit nightly fixture: ordinary unit/integration discovery must never pull release images.
import { test } from "bun:test";
import { suiteFor } from "./fixtures/test-infra";
import { COMPARISON_TIMEOUT_MS, runComparison } from "./gateway-load";

suiteFor(
  "database",
  "nats",
  "valkey",
)("release versus main through gateway", () => {
  test("the same load and a Core replica swap stay within the measured release envelope", runComparison, COMPARISON_TIMEOUT_MS);
});
