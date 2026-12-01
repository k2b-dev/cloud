import { describe, expect, test } from "bun:test";
import { packedConsumerCommandError } from "./packed-consumer-command";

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
