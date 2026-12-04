import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const diagnosticSchema = z.object({
  scope: z.string(),
  dropped: z.number(),
  pending: z.array(z.string()),
  entries: z.array(z.object({ atMs: z.number(), phase: z.string(), event: z.string() })),
});
const diagnostics = (output: string) =>
  output
    .split("\n")
    .filter((line) => line.startsWith("[assistant-cli-trace] "))
    .map((line) => diagnosticSchema.parse(JSON.parse(line.slice("[assistant-cli-trace] ".length))));

// Run the actual suites: this guards Bun's timeout/hook reporting, not just a buffer helper.
test.each([
  ["setup", "local-tools", "download streams into"],
  ["fsync", "local-call-recovery", "a stored result is reused"],
  ["download", "local-tools", "download streams into"],
  ["cleanup", "local-tools", "download streams into"],
])(
  "CLI failure trace survives a stalled %s",
  async (phase, suite, name) => {
    const directory = await mkdtemp(join(tmpdir(), "cli-trace-probe-"));
    try {
      const preload = join(directory, "stall.ts");
      await writeFile(
        preload,
        `import { spyOn } from "bun:test";
import * as fs from "node:fs/promises";
const phase = ${JSON.stringify(phase)};
const hang = () => new Promise(() => {});
if (phase === "setup") spyOn(fs, "mkdtemp").mockImplementation(hang);
if (phase === "cleanup") spyOn(fs, "rm").mockImplementation(hang);
if (phase === "fsync" || phase === "download") {
  const open = fs.open;
  spyOn(fs, "open").mockImplementation(async (...args) => {
    const file = await open(...args);
    spyOn(file, phase === "fsync" ? "sync" : "writeFile").mockImplementation(hang);
    return file;
  });
}
`,
      );
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "test",
          "--timeout",
          "2000",
          "--preload",
          preload,
          join(import.meta.dir, `${suite}.test.ts`),
          "-t",
          name,
        ],
        { env: { ...process.env, ASSISTANT_LOCAL_CLI_CHILD: "1" }, stdout: "pipe", stderr: "pipe" },
      );
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        const output = stdout + stderr;
        expect(code, output).toBe(1);
        expect(output).toContain("timed out");
        const records = diagnostics(output);
        expect(records, output).toHaveLength(1);
        const diagnostic = records[0];
        if (!diagnostic) throw new Error("missing failure trace");
        expect(diagnostic.entries.length).toBeLessThanOrEqual(128);
        expect(diagnostic.pending).toContain(phase === "fsync" || phase === "download" ? "body" : phase);
        expect(
          diagnostic.entries.some((entry) => entry.phase.includes(phase === "fsync" ? "sync" : phase === "download" ? "writeFile" : phase)),
        ).toBe(true);
      } finally {
        if (child.exitCode === null) child.kill();
        await child.exited;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  60_000,
);

test.each(["pass", "fail", "flood", "shared"])(
  "CLI trace is silent on success and bounded on failure: %s",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "cli-trace-result-"));
    try {
      const fixture = join(directory, "trace.test.ts");
      await writeFile(
        fixture,
        `import { beforeEach, afterEach } from "bun:test";
import { traceLocalCliTests } from ${JSON.stringify(join(import.meta.dir, "local-cli-trace.test-fixture.ts"))};
const diagnostic = traceLocalCliTests("fixture");
beforeEach(() => diagnostic.setup(async () => {}));
afterEach(() => diagnostic.cleanup(async () => {}));
diagnostic.test("result", async () => {
  for (let i=0;i<${mode === "flood" ? 200 : 1};i++) await diagnostic.phase("probe-"+i, async () => {});
  ${mode === "pass" ? "" : 'throw new Error("forced diagnostic failure");'}
});
`,
      );
      const child = Bun.spawn([process.execPath, "--no-env-file", "test", fixture], {
        env: { ...process.env, ASSISTANT_LOCAL_CLI_CHILD: mode === "shared" ? "0" : "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        const output = stdout + stderr;
        expect(code, output).toBe(mode === "pass" ? 0 : 1);
        const records = diagnostics(output);
        if (mode === "shared") {
          expect(output).toContain("ASSISTANT_CLI_TRACE_REQUIRES_CHILD");
          expect(records).toHaveLength(0);
          return;
        }
        expect(records).toHaveLength(mode === "pass" ? 0 : 1);
        if (mode === "pass") return;
        const diagnostic = records[0];
        if (!diagnostic) throw new Error("missing failure trace");
        expect(diagnostic.pending).toEqual([]);
        expect(diagnostic.entries.some(({ phase, event }) => phase === "body" && event === "reject")).toBe(true);
        if (mode === "flood") {
          expect(diagnostic.entries).toHaveLength(128);
          expect(diagnostic.dropped).toBeGreaterThan(0);
          expect(diagnostic.entries.some(({ phase }) => phase === "probe-0")).toBe(false);
          expect(diagnostic.entries.some(({ phase }) => phase === "probe-199")).toBe(true);
        } else expect(diagnostic.dropped).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill();
        await child.exited;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  60_000,
);
