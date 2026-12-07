import { expect, test } from "bun:test";
import { env } from "./env";

test("request acquisition timeout is finite, positive and fits the timer range", () => {
  const spec = env.$specs.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
  expect(spec.default).toBe(5_000);
  for (const value of ["1", "5000", "2147483647"]) expect(spec.schema.parse(value)).toBe(Number(value));
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", "2147483648"]) expect(spec.schema.safeParse(value).success).toBe(false);
});

test("SQL pool maximum keeps Bun's default and accepts only positive signed 32-bit integers", () => {
  const spec = env.$specs.CLOUD_DATABASE_POOL_MAX;
  expect(spec.default).toBe(10);
  for (const value of ["1", "2", "10", "2147483647"]) expect(spec.schema.parse(value)).toBe(Number(value));
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", "2147483648"]) expect(spec.schema.safeParse(value).success).toBe(false);
});

test("Sync replicas default to three and accept only explicit supported counts", async () => {
  const path = new URL("./env.ts", import.meta.url).pathname;
  for (const value of [undefined, "", "1", "3", "5", "0", "2", "abc"]) {
    // A minimal environment: the test infrastructure preload may have set defaults in this process.
    const vars: Record<string, string> = { PATH: process.env.PATH ?? "" };
    if (value !== undefined) vars.SYNC_REPLICAS = value;
    const child = Bun.spawn(
      [process.execPath, "--no-env-file", "-e", `import {env} from ${JSON.stringify(path)}; console.log(env.SYNC_REPLICAS)`],
      { env: vars, stdout: "pipe", stderr: "pipe" },
    );
    const [output, error, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (value === undefined || ["", "1", "3", "5"].includes(value)) {
      expect(status).toBe(0);
      expect(output.trim()).toBe(value || "3");
    } else {
      expect(status).not.toBe(0);
      expect(error).toContain("SYNC_REPLICAS");
    }
  }
});
