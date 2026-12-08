import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDirectory, isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * Core changes the directory only through a directory operation (`directoryOperation` in
 * `packages/cloud/src/services/account-source/operations.ts`): it claims what it changes until it commits, so the owner
 * switch never hands a source over while a Core change of it is half done. The rule targets every way to reach FreeIPA's
 * write endpoints, not method names:
 * - the RPC client as a value: `freeipa.client` may only be read through `.read` and `.baseUrl`, so an alias, a
 *   parameter of its type, or `call` in any form (member access, destructuring, import, re-export) is found where the
 *   client leaves the namespace;
 * - the transport that sends any request (`withFreeIpaResponse`), and the endpoints' paths.
 * Reads use `freeipa.client.read`, whose methods are typed as reads.
 */
const HELPER = "packages/cloud/src/services/account-source/operations.ts";
/** In the helper, only the two functions that send its requests reach the directory, besides its imports. */
const HELPER_SENDERS = /^export const (?:directoryOperation|ownerPasswordChange)\b[\s\S]*?^};$|^import\b[^;]*;$/gm;
/** The client defines `call` and sends the RPC; the session module signs in. Every other file is scanned. */
const TRANSPORT = new Set([
  "packages/cloud/src/server/services/freeipa/client.ts",
  "packages/cloud/src/server/services/freeipa/session.ts",
]);
const ROOTS = ["packages/cloud/src", "packages/core/src"];
export const BASELINE = "scripts/checks/directory-operations.baseline";
const FILES = /\.(?:ts|tsx)$/;
const member = String.raw`\s*\??\.\s*`;
const WRITE = new RegExp(
  [
    // freeipa.client as anything but its reads: an alias, `typeof freeipa.client`, freeipa.client.call, ?.call
    String.raw`\bfreeipa${member}client\b(?!${member}(?:read|baseUrl)\b)`,
    String.raw`\bfreeipa\s*(?:\?\.)?\s*\[\s*["'\x60]client["'\x60]`,
    String.raw`\{[^{}]*\bclient\b[^{}]*\}\s*=\s*[\w$.]*\bfreeipa\b`,
    // client.call, client?.call, client["call"] on any other path to the client
    String.raw`\bclient(?:${member}call\b|\s*(?:\?\.)?\s*\[\s*["'\x60]call["'\x60]\s*\])`,
    // const { call } = …client; const { client: { call } } = …
    String.raw`\{[^{}]*\bcall\b[^{}]*\}\s*=\s*[\w$.]*\bclient\b`,
    String.raw`\bclient\s*:\s*\{[^{}]*\bcall\b`,
    // import { call } from ".../client"; export { call } from "./client"; export * from "./client"
    String.raw`\b(?:import|export)\s+\{[^}]*\bcall\b[^}]*\}\s*from\s*["'][^"']*\bclient["']`,
    String.raw`\bexport\s*\*\s*(?:as\s+\w+\s+)?from\s*["'][^"']*\bclient["']`,
    // import * as rpc from ".../freeipa/client"; typeof import(".../freeipa/client")
    String.raw`\bimport\s*\*\s*as\s+\w+\s+from\s*["'][^"']*freeipa\/client["']`,
    String.raw`\bimport\s*\(\s*["'][^"']*freeipa\/client["']\s*\)`,
    // the transport, which sends any request, and the endpoints themselves
    String.raw`(?<!export const )\bwithFreeIpaResponse\b`,
    String.raw`\/ipa\/session\/(?:json|change_password)\b`,
  ].join("|"),
  "g",
);
const header = [
  "# Directory writes outside a directory operation, per file: <count> <file>.",
  "# A file may only lose entries: run the write through directoryOperation (account-source/operations.ts).",
  "# `bun scripts/check.ts directory-operations --fix` lowers or removes entries; it never raises one.",
];

/** Lines of every directory write access in one source; in the helper, outside its imports and the functions that send its requests. */
export const directoryWrites = (source: string, file?: string): number[] => {
  const allowed = file === HELPER ? [...source.matchAll(HELPER_SENDERS)].map((match) => [match.index, match.index + match[0].length]) : [];
  return [...source.matchAll(WRITE)]
    .filter((match) => !allowed.some(([from, to]) => match.index >= from! && match.index < to!))
    .map((match) => source.slice(0, match.index).split("\n").length);
};

const readBaseline = (path: string): Map<string, number> => {
  const baseline = new Map<string, number>();
  if (!existsSync(path)) return baseline;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(\d+) (\S+)$/.exec(line);
    if (!match) throw new Error(`Invalid directory-operations baseline entry: ${line}`);
    baseline.set(match[2]!, Number(match[1]));
  }
  return baseline;
};

const writeBaseline = (path: string, baseline: ReadonlyMap<string, number>) =>
  writeFileSync(
    path,
    `${[
      ...header,
      ...[...baseline]
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, count]) => `${count} ${file}`),
    ].join("\n")}\n`,
  );

export const rule: Rule = {
  name: "directory-operations",
  description: "Core writes to the directory only through a directory operation that claims what it changes",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const counts = new Map<string, number[]>();
    for (const root of ROOTS) {
      if (!isDirectory(join(workspaceRoot, root))) continue;
      for (const path of listFiles(join(workspaceRoot, root), FILES)) {
        const file = relative(workspaceRoot, path);
        if (isTestFile(path) || TRANSPORT.has(file)) continue;
        const lines = directoryWrites(readFileSync(path, "utf8"), file);
        if (lines.length > 0) counts.set(file, lines);
      }
    }
    const findings: Finding[] = [];
    const lowered = new Map(baseline);
    for (const [file, lines] of counts) {
      const allowed = baseline.get(file) ?? 0;
      if (lines.length > allowed)
        findings.push({
          file,
          line: lines[allowed],
          message: `${lines.length} directory writes outside a directory operation, ${allowed} allowed; use directoryOperation from account-source/operations.ts, or freeipa.client.read for a read`,
        });
    }
    for (const [file, allowed] of baseline) {
      const count = counts.get(file)?.length ?? 0;
      if (count >= allowed) continue;
      lowered.set(file, count);
      if (!fix)
        findings.push({ file, message: `has ${count} of ${allowed} allowed directory writes; lower its entry in ${BASELINE} (--fix)` });
    }
    if (fix && [...lowered].some(([file, count]) => baseline.get(file) !== count)) writeBaseline(baselinePath, lowered);
    return findings;
  },
};
