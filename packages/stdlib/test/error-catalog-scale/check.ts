import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";

if (process.argv.includes("--help")) {
  console.log("Compile 256 calls against 2,000 error keys. Pass --small to compare the same calls against 64 keys.");
  process.exit(0);
}

// TypeScript 7.0.2 with one checker measured 19,316 instantiations (49,265 before the fix).
const budget = 25_000;
const size = process.argv.includes("--small") ? 64 : 2000;
const keys = Array.from({ length: size }, (_, i) => `"${i % 2 ? "limit" : "missing"}.${i}"`);
const calls = Array.from({ length: 256 }, (_, i) => {
  const params = i % 2 ? ", params: { max: 100 }" : "";
  return `const call${i} = (): Result => fail(err.badInput({ key: ${keys[i % 64]}${params} }));`;
});
const source = `
import { type ErrorCatalog, err, fail, type Result, type ServiceError } from "@k2b/stdlib";

type Key = ${keys.join(" | ")};
type Params = { [K in Key]: K extends \`limit.\${string}\` ? { max: number } : undefined };
declare module "@k2b/stdlib" {
  interface ErrorCatalog extends Params {}
}

${calls.join("\n")}

// A key that is a union of catalog keys keeps the known error contract (no NoInfer in the result).
declare const unionKey: ${keys[0]} | ${keys[2]};
export const unionError: ServiceError & { status: ServiceError["status"]; key: keyof ErrorCatalog } = err.notFound({ key: unionKey });
`;

// Each run compiles in its own directory, so parallel runs never collide and an aborted run blocks no later one.
const run = mkdtempSync(join(import.meta.dir, "run-"));
writeFileSync(join(run, "catalog.ts"), source);
writeFileSync(join(run, "tsconfig.json"), JSON.stringify({ extends: "../../../tsconfig.json", include: ["catalog.ts"] }));
try {
  const out = await $`tsc -p ${run} --noEmit --extendedDiagnostics --checkers 1`.nothrow().quiet();
  const diagnostics = out.stdout.toString() + out.stderr.toString();
  if (out.exitCode !== 0) throw new Error(`The catalog calls do not type-check.\n${diagnostics}`);
  const count = Number(/^Instantiations:\s+(\d+)$/m.exec(diagnostics)?.[1]);
  if (!(count <= budget)) throw new Error(`Expected at most ${budget} instantiations for ${size} keys.\n${diagnostics}`);
  console.log(diagnostics);
} finally {
  rmSync(run, { recursive: true, force: true });
}
