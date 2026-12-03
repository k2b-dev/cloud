import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { gotenbergLogTail } from "./ci-gotenberg-diagnostics";

const jobSchema = z.object({
  services: z.object({ gotenberg: z.object({ env: z.record(z.string(), z.string()).optional(), options: z.string() }) }),
  steps: z.array(z.object({ run: z.string().optional(), if: z.string().optional(), env: z.record(z.string(), z.string()).optional() })),
});
test("both integration jobs collect only their Gotenberg service on failure", async () => {
  const workflow = z
    .object({ jobs: z.object({ integration: jobSchema, grids: jobSchema }) })
    .parse(Bun.YAML.parse(await Bun.file(new URL("../.github/workflows/ci.yml", import.meta.url)).text()));
  for (const job of [workflow.jobs.integration, workflow.jobs.grids]) {
    expect(job.services.gotenberg.env?.LOG_LEVEL).toBe("debug");
    expect(job.services.gotenberg.options).toBe("--log-opt max-size=1m --log-opt max-file=1");
    const step = job.steps.find((step) => step.run?.includes("scripts/ci-gotenberg-diagnostics.ts"));
    expect(step).toMatchObject({ if: "failure()", env: { GOTENBERG_CONTAINER: "${{ job.services.gotenberg.id }}" } });
    expect(step?.run).toBe('bun scripts/ci-gotenberg-diagnostics.ts "$GOTENBERG_CONTAINER"');
  }
});

test("diagnostics keep a bounded LibreOffice/unoconverter tail and omit request fields and command arguments", () => {
  const lines = [
    JSON.stringify({ logger: "api", msg: "Authorization: TOKEN", uri: "http://user:password@example.test" }),
    "raw environment SECRET=hidden",
    ...Array.from({ length: 240 }, (_, i) =>
      JSON.stringify({ ts: i, level: "debug", logger: "libreoffice-api.libreoffice", msg: `entry-${i}` }),
    ),
    JSON.stringify({
      ts: 240,
      logger: "api.formspdfenginesconvert.usrbinunoconverter",
      msg: "start unix process: /usr/bin/unoconverter --export DocumentOpenPassword=secret --output /tmp/input.pdf",
      env: { SECRET: "hidden" },
      authorization: "TOKEN",
    }),
    JSON.stringify({
      ts: 241,
      level: "debug",
      logger: "api.formspdfenginesconvert.usrbinunoconverter.stderr",
      msg: "Error: Existing listener not found.",
    }),
    JSON.stringify({
      ts: 242,
      level: "error",
      logger: "api",
      msg: "with LibreOffice: exit status 1",
      status: 500,
      latency_human: "11s",
      uri: "/secret",
      headers: { authorization: "TOKEN" },
    }),
    JSON.stringify({ ts: 243, logger: "libreoffice-api.libreoffice", msg: "password: TOPSECRET" }),
    JSON.stringify({ ts: 244, logger: "libreoffice-api.libreoffice", msg: "x".repeat(10_000) }),
  ];
  const output = gotenbergLogTail(lines.join("\n"));
  expect(output.split("\n")).toHaveLength(200);
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(200 * 2048);
  expect(output).not.toContain("entry-0");
  expect(output).toContain("entry-239");
  expect(output).toContain("[arguments omitted]");
  expect(output).toContain("Existing listener not found");
  expect(output).toContain("exit status 1");
  expect(output).toContain('"status":500');
  for (const secret of ["TOKEN", "secret", "hidden", "DocumentOpenPassword", "authorization", "TOPSECRET", '"env"'])
    expect(output).not.toContain(secret);
});

test.each([false, true])("the CLI targets the exact container and bounds unavailable Docker diagnostics: %s", async (unavailable) => {
  const directory = await mkdtemp(join(tmpdir(), "gotenberg-diagnostic-"));
  const container = "a".repeat(64);
  try {
    const calls = join(directory, "calls.jsonl");
    await writeFile(
      join(directory, "docker"),
      `#!${process.execPath}
import {appendFile} from "node:fs/promises";
await appendFile(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+"\\n");
${unavailable ? 'console.error("PRIVATE_DIAGNOSTIC_SECRET");process.exit(1);' : ""}
if(process.argv[2]==="inspect") console.log('{"status":"running","oomKilled":true,"exitCode":0,"restartCount":2}');
else console.log('{"logger":"libreoffice-api.libreoffice","msg":"LibreOffice socket available"}');
`,
      { mode: 0o755 },
    );
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "ci-gotenberg-diagnostics.ts"), container], {
      env: { ...process.env, PATH: directory },
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(code).toBe(0);
      if (unavailable) {
        expect(stderr).toContain("docker inspect unavailable");
        expect(stderr).toContain("docker logs unavailable");
        expect(stdout + stderr).not.toContain("PRIVATE_DIAGNOSTIC_SECRET");
      } else {
        expect(stderr).toBe("");
        expect(stdout).toContain('"oomKilled":true');
        expect(stdout).toContain('"restartCount":2');
        expect(stdout).toContain("LibreOffice socket available");
      }
      const commands: string[][] = (await readFile(calls, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(commands).toHaveLength(2);
      expect(commands[0]?.[0]).toBe("inspect");
      expect(commands[0]?.[1]).toBe("--format");
      expect(commands[0]?.[2]).not.toMatch(/\.Config|\.Env/);
      expect(commands[0]?.at(-1)).toBe(container);
      expect(commands[1]).toEqual(["logs", "--tail", "1000", container]);
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
