import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { packageDir, packageIds } from "../../../../../../scripts/workspace";

const source = join(import.meta.dir, "..");

test("No application imports retired executable Mail rule modules", async () => {
  const root = resolve(source, "../../../../..");
  const forbidden =
    /^(?:workflows(?:\/|\.|$)|service\/(?:workflows(?:\.|$)|workflow-(?!effect-order-schema)|incoming-automation|automatic-reply|auto-reply|automation-(?:effect-state|log-recording|assignment-state|activity)|command-legacy-effects))/;
  const violations: string[] = [];
  const scanned = new Set<string>();
  const glob = new Bun.Glob("{src,test,tests}/**/*.{ts,tsx}");
  for (const file of packageIds().flatMap((id) =>
    [...glob.scanSync(join(root, packageDir(id)))].map((path) => join(packageDir(id), path)),
  )) {
    scanned.add(file);
    const path = join(root, file);
    if (path === import.meta.path) continue;
    const text = await readFile(path, "utf8");
    for (const match of text.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)\s*["'](\.[^"']+)["']/g)) {
      const target = relative(source, resolve(dirname(path), match[1]!));
      if (forbidden.test(target)) violations.push(`${file}: ${match[1]}`);
    }
  }
  expect(scanned.has("packages/cloud/src/workflows/store/events.integration.test.ts")).toBeTrue();
  expect(scanned.has("apps/cloud/services/spaces/src/capabilities.ts")).toBeTrue();
  expect(scanned.has("apps/cloud/services/mail/src/service/commands.ts")).toBeTrue();
  expect(violations).toEqual([]);
});

test("Mail lifecycle starts retained services without a rule worker, timer or backfill pump", async () => {
  const entry = await readFile(join(source, "index.ts"), "utf8");
  const lifecycle = await readFile(join(source, "lifecycle.ts"), "utf8");
  const services = await readFile(join(source, "service/index.ts"), "utf8");
  expect(lifecycle).toContain("await retireMailRuleBroker(signal)");
  expect(lifecycle).toContain("await commandRuntime.start()");
  expect(entry + lifecycle + services).not.toMatch(/applicationAiRuntime|workflowRuntime|startIncomingAutomationBackfillRuntime/);
});
