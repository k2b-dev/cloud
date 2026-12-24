import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Rule } from "./rule";

/**
 * One palette of named data colours. `@k2b/ui` v2 owns it (`dataColors`, `dataColorTones` in palette.ts) and stays free
 * of Cloud, so the platform's resource colours (`CAPABILITY_RESOURCE_COLORS`), v1's `LinkCardColor` and Grids' bases
 * name the same colours in their own files. This rule keeps them one list: the same names in the same order (a union
 * type in any order), and where Grids still keeps tones of its own, the palette's tones. A source of truth whose list
 * is gone is a finding, so a move cannot hide the drift; Grids' own copies may go (they are meant to).
 */
const PALETTE = "packages/ui/src/v2/palette.ts";
const RESOURCE = "packages/cloud/src/contracts/capabilities.ts";
const LINK_CARD = "packages/ui/src/surfaces/LinkCard.tsx";
const GRIDS_IDENTITY = "apps/cloud/services/grids/src/frontend/v2/bases/identity.ts";
const GRIDS_SCHEMA = "apps/cloud/services/grids/src/v2/schema-sql.ts";

const lineAt = (source: string, index: number) => source.slice(0, index).split("\n").length;
const quoted = (text: string) => [...text.matchAll(/["']([a-z]+)["']/g)].map((match) => match[1]!);
/** `name: "#hex"` pairs of a record literal, in their order. */
const tones = (text: string) =>
  new Map([...text.matchAll(/\b([a-z]+):\s*["'](#[0-9a-f]{6})["']/gi)].map((match) => [match[1]!, match[2]!.toLowerCase()]));

type Read = { file: string; source: string; at: number; text: string };
const read = (root: string, file: string, pattern: RegExp): Read | undefined => {
  const path = join(root, file);
  if (!existsSync(path)) return undefined;
  const source = readFileSync(path, "utf8");
  const match = pattern.exec(source);
  return match ? { file: path, source, at: match.index, text: match[1]! } : undefined;
};

export const rule: Rule = {
  name: "data-palette",
  description: "The named data palette of @k2b/ui v2 and its copies (resource colours, LinkCard, Grids) name the same colours",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const missing = (file: string, what: string) =>
      findings.push({
        file: join(workspaceRoot, file),
        line: 1,
        message: `No ${what} found; the data-palette rule must compare it with ${PALETTE}.`,
      });
    const differs = (found: Read, what: string, got: readonly string[], want: readonly string[]) => {
      if (got.join() !== want.join())
        findings.push({
          file: found.file,
          line: lineAt(found.source, found.at),
          message: `${what} names ${got.join(", ") || "nothing"}; the data palette (${PALETTE}) names ${want.join(", ")}. Keep one list.`,
        });
    };

    const names = read(workspaceRoot, PALETTE, /export const dataColors = \[([^\]]*)\]/);
    const palette = read(workspaceRoot, PALETTE, /export const dataColorTones[^=]*=\s*\{([\s\S]*?)\n\};/);
    if (!names || !palette) {
      missing(PALETTE, "`dataColors` list or `dataColorTones` record");
      return findings;
    }
    const want = quoted(names.text);
    const steps = [...palette.text.matchAll(/\b([a-z]+):\s*\{\s*light:\s*"(#[0-9a-f]{6})",\s*dark:\s*"(#[0-9a-f]{6})"/gi)];
    const light = new Map(steps.map((step) => [step[1]!, step[2]!.toLowerCase()]));
    const dark = new Map(steps.map((step) => [step[1]!, step[3]!.toLowerCase()]));
    differs(palette, "`dataColorTones`", [...light.keys()], want);

    const resource = read(workspaceRoot, RESOURCE, /export const CAPABILITY_RESOURCE_COLORS = \[([^\]]*)\]/);
    if (resource) differs(resource, "`CAPABILITY_RESOURCE_COLORS`", quoted(resource.text), want);
    else missing(RESOURCE, "`CAPABILITY_RESOURCE_COLORS` list");

    const card = read(workspaceRoot, LINK_CARD, /export type LinkCardColor =([^;]*);/);
    if (card) differs(card, "`LinkCardColor`", quoted(card.text).sort(), [...want].sort());
    else missing(LINK_CARD, "`LinkCardColor` union");

    // Grids' own copies: compared while they are there
    const baseList = read(workspaceRoot, GRIDS_IDENTITY, /export const BASE_COLORS[^=]*=\s*\[([^\]]*)\]/);
    if (baseList) differs(baseList, "Grids' `BASE_COLORS`", quoted(baseList.text), want);
    for (const [pattern, label, tonesOf] of [
      [/const BASE_COLOR_HEX[^=]*=\s*\{([\s\S]*?)\};/, "Grids' `BASE_COLOR_HEX`", light],
      [/const OPTION_COLOR_DARK[^=]*=\s*\{([\s\S]*?)\};/, "Grids' `OPTION_COLOR_DARK`", dark],
    ] as const) {
      const own = read(workspaceRoot, GRIDS_IDENTITY, pattern);
      if (!own) continue;
      const got = tones(own.text);
      const drift = want.filter((name) => got.get(name) !== tonesOf.get(name));
      if (drift.length > 0 || got.size !== want.length)
        findings.push({
          file: own.file,
          line: lineAt(own.source, own.at),
          message: `${label} differs from the data palette's tones (${drift.join(", ") || "extra names"}); use dataColor(name) from @k2b/ui/v2.`,
        });
    }
    const check = read(workspaceRoot, GRIDS_SCHEMA, /bases_color_chk CHECK \(color IN \(([^)]*)\)\)/);
    if (check) differs(check, "Grids' `bases_color_chk`", quoted(check.text), want);
    return findings;
  },
};
