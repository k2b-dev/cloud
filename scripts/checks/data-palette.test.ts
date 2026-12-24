import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./data-palette";

const palette = (names = ["blue", "emerald"], tones = { blue: ["#2563eb", "#60a5fa"], emerald: ["#047857", "#34d399"] }) =>
  `export const dataColors = [${names.map((name) => `"${name}"`).join(", ")}] as const;\n` +
  `export const dataColorTones: Readonly<Record<DataColor, X>> = {\n${Object.entries(tones)
    .map(([name, [light, dark]]) => `  ${name}: { light: "${light}", dark: "${dark}" },\n`)
    .join("")}};\n`;

const base = {
  "packages/ui/src/v2/palette.ts": palette(),
  "packages/cloud/src/contracts/capabilities.ts": `export const CAPABILITY_RESOURCE_COLORS = ["blue", "emerald"] as const;\n`,
  "packages/ui/src/surfaces/LinkCard.tsx": `export type LinkCardColor = "emerald" | "blue";\n`,
};

const findings = async (files: Record<string, string | undefined>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-data-palette-"));
  try {
    for (const [file, source] of Object.entries({ ...base, ...files })) {
      if (source === undefined) continue;
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), source);
    }
    return (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map(
      (finding) => `${relative(root, finding.file ?? "")}:${finding.line} ${finding.message.split(";")[0]}`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("one list in every copy passes, Grids' copies included", async () => {
  expect(
    await findings({
      "apps/cloud/services/grids/src/frontend/v2/bases/identity.ts":
        'const BASE_COLOR_HEX: Record<BaseColor, string> = {\n  blue: "#2563EB",\n  emerald: "#047857",\n};\n' +
        'const OPTION_COLOR_DARK: Record<BaseColor, string> = { blue: "#60a5fa", emerald: "#34d399" };\n' +
        'export const BASE_COLORS: readonly BaseColor[] = ["blue", "emerald"];\n',
      "apps/cloud/services/grids/src/v2/schema-sql.ts": "CONSTRAINT bases_color_chk CHECK (color IN ('blue', 'emerald'))",
    }),
  ).toEqual([]);
});

test("a copy with another name, order or tone is reported with its line", async () => {
  expect(
    await findings({
      "packages/cloud/src/contracts/capabilities.ts": `\nexport const CAPABILITY_RESOURCE_COLORS = ["emerald", "blue"] as const;\n`,
      "packages/ui/src/surfaces/LinkCard.tsx": `export type LinkCardColor = "blue" | "green";\n`,
      "apps/cloud/services/grids/src/frontend/v2/bases/identity.ts":
        'const BASE_COLOR_HEX: Record<BaseColor, string> = { blue: "#2563eb", emerald: "#059669" };\n' +
        'const OPTION_COLOR_DARK: Record<BaseColor, string> = { blue: "#60a5fa" };\n',
      "apps/cloud/services/grids/src/v2/schema-sql.ts": "\n\nCONSTRAINT bases_color_chk CHECK (color IN ('blue', 'emerald', 'rose'))",
    }),
  ).toEqual([
    "packages/cloud/src/contracts/capabilities.ts:2 `CAPABILITY_RESOURCE_COLORS` names emerald, blue",
    "packages/ui/src/surfaces/LinkCard.tsx:1 `LinkCardColor` names blue, green",
    "apps/cloud/services/grids/src/frontend/v2/bases/identity.ts:1 Grids' `BASE_COLOR_HEX` differs from the data palette's tones (emerald)",
    "apps/cloud/services/grids/src/frontend/v2/bases/identity.ts:2 Grids' `OPTION_COLOR_DARK` differs from the data palette's tones (emerald)",
    "apps/cloud/services/grids/src/v2/schema-sql.ts:3 Grids' `bases_color_chk` names blue, emerald, rose",
  ]);
});

test("a source of truth whose list is gone is reported; Grids' copies may go", async () => {
  expect(await findings({ "packages/ui/src/surfaces/LinkCard.tsx": "export type Other = string;\n" })).toEqual([
    "packages/ui/src/surfaces/LinkCard.tsx:1 No `LinkCardColor` union found",
  ]);
  expect(await findings({ "packages/ui/src/v2/palette.ts": undefined })).toEqual([
    "packages/ui/src/v2/palette.ts:1 No `dataColors` list or `dataColorTones` record found",
  ]);
});
