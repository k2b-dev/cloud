import { describe, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPackedConsumer, packedConsumerCommandError } from "./packed-consumer-command";

const blocked = "error: No version matching ^7.29.16 for @babel/traverse (blocked by minimum-release-age: 259200)";
const install = ["/usr/local/bin/bun", "install", "--ignore-scripts", "--registry=https://registry.npmjs.org"];

describe("packed consumer command failures", () => {
  for (const label of [undefined, "Install in fresh external repository"]) {
    test(`identifies an install age block with ${label ? "the Cloud label" : "the UI command label"}`, () => {
      const error = packedConsumerCommandError({ cmd: install, code: 1, stdout: "Resolving dependencies", stderr: blocked, label });
      expect(error.message).toStartWith("PACKED_CONSUMER_RELEASE_AGE_BLOCKED:");
      expect(error.message).toContain("Consumer validation is incomplete");
      expect(error.message).toContain("The check remains failed and the age policy is unchanged");
      expect(error.message).toContain(`${label ?? install.join(" ")} failed (1)`);
      expect(error.message).toEndWith(`Resolving dependencies\n${blocked}`);
    });
  }

  test("recognizes the explicit Bun diagnostic in stdout too", () => {
    expect(packedConsumerCommandError({ cmd: install, code: 1, stdout: blocked, stderr: "" }).message).toStartWith(
      "PACKED_CONSUMER_RELEASE_AGE_BLOCKED:",
    );
  });

  for (const stderr of [
    "error: No version matching ^7.29.16 for @babel/traverse",
    "error: Failed to download tarball: ConnectionRefused",
    "error: Package not found: @k2b/missing",
    "minimumReleaseAge = 259200",
  ]) {
    test(`preserves an ordinary install failure: ${stderr}`, () => {
      expect(packedConsumerCommandError({ cmd: install, code: 1, stdout: "output", stderr }).message).toBe(
        `${install.join(" ")} failed (1)\noutput\n${stderr}`,
      );
    });
  }

  test("does not reclassify a build or typecheck that prints the same text", () => {
    for (const cmd of [
      ["bun", "run", "build"],
      ["bun", "node_modules/typescript/bin/tsc", "--noEmit"],
    ]) {
      expect(packedConsumerCommandError({ cmd, code: 2, stdout: "", stderr: blocked, label: "Validate consumer" }).message).toBe(
        `Validate consumer failed (2)\n\n${blocked}`,
      );
    }
  });
});

describe("bounded external consumer installs", () => {
  for (const stallFirst of [false, true]) {
    for (const failure of ["", blocked, "error: Failed to download tarball: ConnectionRefused"]) {
      test(`${stallFirst ? "retries a stall once, then" : "first attempt"} ${failure || "succeeds"}`, async () => {
        const consumer = await mkdtemp(join(tmpdir(), "cloud-packed-install-test-"));
        const log = mock((_message: string) => {});
        try {
          await writeFile(join(consumer, "package.json"), '{"private":true}');
          const policy = "[install]\nminimumReleaseAge = 259200\n";
          await writeFile(join(consumer, "bunfig.toml"), policy);
          await mkdir(join(consumer, "node_modules"));
          await writeFile(join(consumer, "node_modules/partial"), "partial install");
          const executable = join(consumer, "fake-bun");
          await writeFile(
            executable,
            `#!${process.execPath}
const file = Bun.file("attempts");
const attempt = await file.exists() ? Number(await file.text()) + 1 : 1;
await Bun.write(file, String(attempt));
if (process.env.PACKED_TEST !== "isolated") throw new Error("lost consumer environment");
if (process.argv.slice(2).join(" ") !== "install --ignore-scripts --registry=https://registry.npmjs.org") throw new Error("changed install flags");
if (attempt === 1 && ${stallFirst}) {
  console.log("Resolving dependencies");
  await Bun.sleep(60_000);
}
if (attempt === 2 && await Bun.file("node_modules/partial").exists()) throw new Error("partial install survived the stall");
console.log("consumer output");
${failure ? `console.error(${JSON.stringify(failure)}); process.exit(3);` : ""}
`,
            { mode: 0o755 },
          );
          const operation = installPackedConsumer({
            cmd: [executable, ...install.slice(1)],
            cwd: consumer,
            env: { PACKED_TEST: "isolated" },
            label: "Install in fresh external repository",
            limitMs: 1500,
            log,
          });
          if (failure) {
            const error = await operation.then(
              () => undefined,
              (cause: unknown) => cause,
            );
            expect(error).toBeInstanceOf(Error);
            if (!(error instanceof Error)) throw new Error("install did not fail");
            expect(error.message).toContain("Install in fresh external repository failed (3)");
            expect(error.message).toContain(`consumer output\n\n${failure}`);
            expect(error.message.startsWith("PACKED_CONSUMER_RELEASE_AGE_BLOCKED:")).toBe(failure === blocked);
          } else {
            expect(await operation).toContain("consumer output\n");
          }
          expect(await readFile(join(consumer, "attempts"), "utf8")).toBe(stallFirst ? "2" : "1");
          expect(log.mock.calls.flat().filter((message) => message.includes("::warning"))).toHaveLength(stallFirst ? 1 : 0);
          expect(await readFile(join(consumer, "package.json"), "utf8")).toBe('{"private":true}');
          expect(await readFile(join(consumer, "bunfig.toml"), "utf8")).toBe(policy);
          expect(await Bun.file(join(consumer, "node_modules/partial")).exists()).toBe(!stallFirst);
        } finally {
          await rm(consumer, { recursive: true, force: true });
        }
      });
    }
  }
});
