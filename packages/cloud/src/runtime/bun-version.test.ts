import { expect, test } from "bun:test";
import { assertSupportedBun } from "./bun-version";

test("the native SQL acquisition contract requires stable Bun 1.4.4 or newer", () => {
  for (const version of ["1.3.99", "1.4.2", "1.4.3", "1.4.4-canary.1"])
    expect(() => assertSupportedBun(version)).toThrow("Cloud requires Bun >=1.4.4 for bounded SQL pool acquisition");
  for (const version of ["1.4.4", "1.4.5", "1.5.0", "2.0.0"]) expect(() => assertSupportedBun(version)).not.toThrow();
});
