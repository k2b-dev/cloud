import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "./workspace";

/** Answers like the npm registry: E404 for what it does not know. It writes down what it publishes. */
const npm = `#!/usr/bin/env bash
if [[ -n "\${OFFLINE:-}" ]]; then echo "npm error code ECONNRESET" >&2; exit 1; fi
case "$1 $2 $3" in
  "view example@$PUBLISHED version") echo "$PUBLISHED" ;;
  "view example dist-tags.latest") [[ -n "$PUBLISHED" ]] && echo "$PUBLISHED" || { echo "npm error code E404" >&2; exit 1; } ;;
  "view "*) echo "npm error code E404" >&2; exit 1 ;;
  "publish "*) shift 2; echo "$@" > "$CALLS" ;;
esac
`;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "npm-publish-test-"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "package"));
  writeFileSync(join(root, "bin/npm"), npm, { mode: 0o755 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Publishes this version while the registry has `latest`. */
const publish = (version: string, latest: string, { offline = "", ...manifest }: Record<string, unknown> = {}) => {
  writeFileSync(join(root, "package/package.json"), JSON.stringify({ name: "example", version, ...manifest }));
  const calls = join(root, "calls");
  const { exitCode, stdout, stderr } = Bun.spawnSync([join(workspaceRoot, ".github/npm-publish.sh"), join(root, "package")], {
    env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, PUBLISHED: latest, OFFLINE: String(offline), CALLS: calls },
    timeout: 30_000,
  });
  return { exitCode, output: `${stdout}${stderr}`, published: existsSync(calls) ? readFileSync(calls, "utf8").trim() : undefined };
};

test("a newer version and the first one become latest", () => {
  expect(publish("0.10.0", "0.9.9")).toMatchObject({ exitCode: 0, published: "--provenance --access public --tag latest" });
  expect(publish("0.1.0", "")).toMatchObject({ exitCode: 0, published: "--provenance --access public --tag latest" });
});

test("a release that finishes after a newer one does not take latest back", () => {
  expect(publish("0.9.9", "0.10.0")).toMatchObject({ exitCode: 0, published: "--provenance --access public --tag older" });
});

test("a prerelease is never latest", () => {
  expect(publish("1.0.0-rc.1", "0.9.0")).toMatchObject({ exitCode: 0, published: "--provenance --access public --tag next" });
});

test("a published version is left alone", () => {
  expect(publish("0.9.0", "0.9.0")).toMatchObject({ exitCode: 0, output: "example@0.9.0 is already published.\n", published: undefined });
});

test("a registry that does not answer is not a registry without the version", () => {
  const { exitCode, output, published } = publish("0.9.0", "0.8.0", { offline: "1" });
  expect({ exitCode, published }).toEqual({ exitCode: 1, published: undefined });
  expect(output).toContain("ECONNRESET");
});

test("an archive with a workspace version is refused", () => {
  // Bun resolves dependencies, but leaves fields such as overrides as they are.
  const { exitCode, output, published } = publish("0.9.0", "0.8.0", { overrides: { other: "workspace:*" } });
  expect({ exitCode, published }).toEqual({ exitCode: 1, published: undefined });
  expect(output).toContain("The archive still names a workspace version.");
});
