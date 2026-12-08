import { readFileSync } from "node:fs";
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
/** Lines of every directory write access in one source; in the helper, outside its imports and the functions that send its requests. */
export const directoryWrites = (source: string, file?: string): number[] => {
  const allowed = file === HELPER ? [...source.matchAll(HELPER_SENDERS)].map((match) => [match.index, match.index + match[0].length]) : [];
  return [...source.matchAll(WRITE)]
    .filter((match) => !allowed.some(([from, to]) => match.index >= from! && match.index < to!))
    .map((match) => source.slice(0, match.index).split("\n").length);
};

export const rule: Rule = {
  name: "directory-operations",
  description: "Core writes to the directory only through a directory operation that claims what it changes",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const root of ROOTS) {
      if (!isDirectory(join(workspaceRoot, root))) continue;
      for (const path of listFiles(join(workspaceRoot, root), FILES)) {
        const file = relative(workspaceRoot, path);
        if (isTestFile(path) || TRANSPORT.has(file)) continue;
        for (const line of directoryWrites(readFileSync(path, "utf8"), file))
          findings.push({
            file,
            line,
            message:
              "directory write outside a directory operation; use directoryOperation from account-source/operations.ts, or freeipa.client.read for a read",
          });
      }
    }
    return findings;
  },
};
