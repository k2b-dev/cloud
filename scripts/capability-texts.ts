/**
 * Prints the titles, descriptions and deprecated fields of Queries and Actions as a Markdown table for a pull request.
 *
 *   bun scripts/capability-texts.ts                 every application
 *   bun scripts/capability-texts.ts mail spaces     selected applications
 *   bun scripts/capability-texts.ts --count [app…]  only the number of findings per application
 *   bun scripts/capability-texts.ts --help          this text (also -h)
 *
 * The findings are those of `bun scripts/check.ts capability-presentation`, also for the applications that it
 * excepts. The order is fixed, so two runs can be compared.
 */
import {
  type CapabilityEntry,
  capabilityEntries,
  LANGUAGES,
  type LoadedDeclaration,
  loadDeclaration,
  TEXT_LIMITS,
  type TextFinding,
  textFindings,
} from "./checks/capability-presentation";
import { packageIds, workspaceRoot } from "./workspace";

const usage = `usage: bun scripts/capability-texts.ts [--count] [app...]

Prints every Query and Action of the named applications, or of all, as a Markdown table:
title and description in English and German, deprecated fields, and what is too long or occurs twice.

  --count     print only the number of findings per application
  -h, --help  print this text`;

/** Text as one table cell: on one line, with everything escaped that Markdown would read as markup. */
export const cell = (text: string): string =>
  text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\\`*_~|<>[\]&]/g, "\\$&");

const row = (cells: readonly (string | number)[]): string => `| ${cells.join(" | ")} |`;
const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]): string =>
  [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");

const deprecatedLabels = {
  approval: "`approval`",
  review: "`review` with `message` and `details`",
  sentences: "`sentences`",
} as const;

const note = (finding: TextFinding, id: string): string[] => {
  if (finding.kind === "deprecated") return [];
  if (finding.kind === "long")
    return [`${finding.language} ${finding.field}: ${finding.length} of ${TEXT_LIMITS[finding.field]} characters`];
  const others = finding.ids.filter((other) => other !== id).map((other) => `\`${other}\``);
  return [`${finding.language} title also at ${others.join(", ")}`];
};

/** One row per Query and Action, in the order of the entries. */
export const textTable = (apps: readonly (readonly CapabilityEntry[])[]): string =>
  table(
    [
      "Capability",
      "Kind",
      ...LANGUAGES.flatMap((language) => [`${language} title`, `${language} description`]),
      "Deprecated fields",
      "Too long or repeated",
    ],
    apps.flatMap((entries) => {
      const findings = textFindings(entries);
      return entries.map(({ id, kind, texts, deprecated }) => [
        `\`${id}\``,
        kind,
        ...LANGUAGES.flatMap((language) => [cell(texts[language].title ?? "(missing)"), cell(texts[language].description ?? "(missing)")]),
        deprecated.map((field) => deprecatedLabels[field]).join(", "),
        findings
          .filter((finding) => finding.ids.includes(id))
          .flatMap((finding) => note(finding, id))
          .join("; "),
      ]);
    }),
  );

/** The number of findings per application. A title that several capabilities share in one language counts once. */
export const countTable = (apps: readonly { appId: string; entries: readonly CapabilityEntry[] }[]): string =>
  table(
    ["App", "Queries", "Actions", "Long titles", "Long descriptions", "Repeated titles", "Deprecated fields", "Findings"],
    apps.map(({ appId, entries }) => {
      const findings = textFindings(entries);
      const count = (matches: (finding: TextFinding) => boolean) => findings.filter(matches).length;
      return [
        appId,
        entries.filter(({ kind }) => kind === "query").length,
        entries.filter(({ kind }) => kind === "action").length,
        count((finding) => finding.kind === "long" && finding.field === "title"),
        count((finding) => finding.kind === "long" && finding.field === "description"),
        count((finding) => finding.kind === "repeated"),
        count((finding) => finding.kind === "deprecated"),
        findings.length,
      ];
    }),
  );

const main = async (args: readonly string[]): Promise<number> => {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return 0;
  }
  const names = args.filter((arg) => !arg.startsWith("-"));
  const unknown = args.filter((arg) => arg.startsWith("-") && arg !== "--count");
  const ids = packageIds();
  unknown.push(...names.filter((name) => !ids.includes(name)));
  if (unknown.length > 0) {
    console.error(`unknown: ${unknown.join(", ")}\n\n${usage}`);
    return 2;
  }
  const apps: LoadedDeclaration[] = [];
  for (const loaded of await Promise.all(
    ids.filter((id) => names.length === 0 || names.includes(id)).map((id) => loadDeclaration(workspaceRoot, id)),
  )) {
    if (!loaded) continue;
    if (!("compiled" in loaded)) throw new Error(`${loaded.file}: ${loaded.message}`);
    apps.push(loaded);
  }
  if (apps.length === 0) {
    console.error(`${names.join(", ")} has no capabilities.`);
    return 1;
  }
  const listed = apps.map((app) => ({ appId: app.appId, entries: capabilityEntries(app) }));
  console.log(args.includes("--count") ? countTable(listed) : textTable(listed.map(({ entries }) => entries)));
  return 0;
};

// Loaded applications may keep connections or timers open, so the command ends itself.
if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
