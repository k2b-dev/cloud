import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type CompiledCapabilities, compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import type {
  CapabilityDefinitions,
  CapabilityManifest,
  CapabilityPresentationTranslation,
} from "../../packages/cloud/src/contracts/capabilities";
import { packageDir, packageIds } from "../workspace";
import type { Finding, Rule } from "./rule";

/** Every shipped application speaks these locales; the base presentation covers English. */
const REQUIRED_LOCALES = ["de"] as const;

type Copy = { title?: string; description?: string } | undefined;
/** What a person can take in at a glance. Advice for authors, checked for the applications of this repository only. */
export const TEXT_LIMITS = { title: 40, description: 160 } as const;
type TextField = keyof typeof TEXT_LIMITS;
const TEXT_FIELDS = ["title", "description"] as const satisfies readonly TextField[];
/** Shipped languages of these texts; English is the base presentation. */
export const LANGUAGES = ["English", "German"] as const;
type Language = (typeof LANGUAGES)[number];

/**
 * Applications whose texts or old fields still wait for their own change: one application ID per line. The blank lines
 * between them let two pull requests remove neighbors without a conflict.
 */
const EXCEPTIONS = "scripts/checks/capability-presentation.baseline";
const GUIDE = "/en/docs/platform/capability-presentation#write-titles-and-descriptions-for-people";
const MIGRATION = "/en/docs/platform/capabilities#migrate-an-application";

const complete = (copy: Copy): boolean => Boolean(copy?.title && copy.description);

/** Every widget setting and choice label must have copy in each shipped locale. */
export const missingWidgetSettingLabels = (
  manifest: CapabilityManifest,
  translation: CapabilityPresentationTranslation | undefined,
): string[] =>
  manifest.queries.flatMap((query) =>
    (query.widget?.settings ?? []).flatMap((setting) => {
      const copy = translation?.queries?.[query.localId]?.widget?.settings?.[setting.name];
      const path = `queries.${query.localId}.widget.settings.${setting.name}`;
      return [
        ...(copy?.label ? [] : [`${path}.label`]),
        ...(setting.kind === "choice"
          ? setting.options.filter((option) => !copy?.options?.[option.value]).map((option) => `${path}.options.${option.value}`)
          : []),
      ];
    }),
  );

/**
 * The capability declaration an app passes to `app.start()`, read from `capabilities: <name>` in
 * `src/index.ts` and the module that name is imported from.
 */
export const declarationOf = (srcDir: string): { file: string; exportName: string } | null | Error => {
  const index = join(srcDir, "index.ts");
  if (!existsSync(index)) return null;
  const source = readFileSync(index, "utf8");
  const exportName = /\bcapabilities:\s*([A-Za-z_$][\w$]*)\b/.exec(source)?.[1];
  if (!exportName) return null;
  const specifier = new RegExp(`import\\s*\\{[^}]*\\b${exportName}\\b[^}]*\\}\\s*from\\s*["'](\\.[^"']+)["']`).exec(source)?.[1];
  if (!specifier) return new Error(`Cannot find the import of ${exportName}; declare capabilities in a module of this app.`);
  const file = [".ts", ".tsx", "/index.ts"].map((suffix) => resolve(srcDir, specifier + suffix)).find(existsSync);
  return file ? { file, exportName } : new Error(`Cannot resolve ${specifier} for ${exportName}.`);
};

export type LoadedDeclaration = { appId: string; file: string; definitions: CapabilityDefinitions; compiled: CompiledCapabilities };

/** The compiled declaration of an application, `null` for a package without one, or what keeps it from loading. */
export const loadDeclaration = async (workspaceRoot: string, appId: string): Promise<LoadedDeclaration | null | Finding> => {
  const src = join(workspaceRoot, packageDir(appId), "src");
  const declaration = declarationOf(src);
  if (!declaration) return null;
  if (declaration instanceof Error) return { file: join(src, "index.ts"), message: declaration.message };
  const loaded = (await import(declaration.file)) as Record<string, CapabilityDefinitions | undefined>;
  const definitions = loaded[declaration.exportName];
  if (!definitions) return { file: declaration.file, message: `${declaration.exportName} is not exported.` };
  return { appId, file: declaration.file, definitions, compiled: compileCapabilities(appId, definitions) };
};

export type DeprecatedField = "approval" | "review" | "sentences";

/** One Query or Action as people read it, with the deprecated fields its declaration still uses. */
export type CapabilityEntry = {
  id: string;
  kind: "query" | "action";
  texts: Record<Language, { title?: string; description?: string }>;
  deprecated: DeprecatedField[];
};

/**
 * The deprecated fields an Action declares, read from the declaration, because the manifest derives `approval` from a
 * new `policy`. The answer of a review is no field, but `policy` decides it: Cloud refuses a review with `message` and
 * `details` from an Action with `policy`, and any other review from an Action without one (`capabilityActionReviewIssues`).
 */
const deprecatedFields = (definitions: CapabilityDefinitions, localId: string): DeprecatedField[] => {
  const action = definitions.actions?.[localId];
  const { sentences, translations = {} } = definitions.presentation ?? {};
  return [
    ...(action?.approval !== undefined ? (["approval"] as const) : []),
    ...(action?.review && !action.policy ? (["review"] as const) : []),
    ...(sentences?.[localId] || Object.values(translations).some((translation) => translation.actions?.[localId]?.sentences)
      ? (["sentences"] as const)
      : []),
  ];
};

const byId = (left: { localId: string }, right: { localId: string }) =>
  left.localId < right.localId ? -1 : left.localId > right.localId ? 1 : 0;

/** Every declared Query, then every Action, each by its ID. Queries that Cloud generates and words itself are left out. */
export const capabilityEntries = ({ appId, definitions, compiled }: Omit<LoadedDeclaration, "file">): CapabilityEntry[] => {
  const { manifest, presentation } = compiled;
  const german = presentation?.translations.de;
  return [
    ...manifest.queries
      .filter((query) => !query.appOnly)
      .toSorted(byId)
      .map((query) => ({
        id: `${appId}.${query.localId}`,
        kind: "query" as const,
        texts: { English: query, German: german?.queries?.[query.localId] ?? {} },
        deprecated: [],
      })),
    ...manifest.actions.toSorted(byId).map((action) => ({
      id: `${appId}.${action.localId}`,
      kind: "action" as const,
      texts: { English: action, German: german?.actions?.[action.localId] ?? {} },
      deprecated: deprecatedFields(definitions, action.localId),
    })),
  ];
};

export type TextFinding =
  | { kind: "long"; ids: [string]; language: Language; field: TextField; text: string; length: number }
  | { kind: "repeated"; ids: string[]; language: Language; text: string }
  | { kind: "deprecated"; ids: [string]; field: DeprecatedField };

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Characters as a person counts them: an umlaut or an emoji is one, however it is encoded. */
const characters = (text: string): number => [...graphemes.segment(text)].length;

/** Texts that are too long, titles that occur twice in one language, and deprecated fields of one application. */
export const textFindings = (entries: readonly CapabilityEntry[]): TextFinding[] => {
  const long = entries.flatMap(({ id, texts }) =>
    LANGUAGES.flatMap((language) =>
      TEXT_FIELDS.flatMap((field): TextFinding[] => {
        const text = texts[language][field] ?? "";
        const length = characters(text);
        return length > TEXT_LIMITS[field] ? [{ kind: "long", ids: [id], language, field, text, length }] : [];
      }),
    ),
  );
  const repeated = LANGUAGES.flatMap((language) => {
    const titled = entries.flatMap(({ id, texts }) => {
      const text = texts[language].title?.trim();
      return text ? [{ id, text }] : [];
    });
    return [...Map.groupBy(titled, ({ text }) => text.toLowerCase()).values()]
      .filter((group) => group.length > 1)
      .map((group): TextFinding => ({ kind: "repeated", ids: group.map(({ id }) => id), language, text: group[0]!.text }));
  });
  const deprecated = entries.flatMap(({ id, deprecated }) =>
    deprecated.map((field): TextFinding => ({ kind: "deprecated", ids: [id], field })),
  );
  return [...long, ...repeated, ...deprecated];
};

const deprecatedAdvice: Record<DeprecatedField, string> = {
  approval: "still declares approval. Declare policy instead",
  review: "has no policy, so its review still answers with message and details. Declare policy and return the new review",
  sentences: "still declares presentation sentences. Return them from its review instead",
};

/** What the author has to do about a finding. */
export const textFindingMessage = (finding: TextFinding): string => {
  if (finding.kind === "deprecated")
    return `${finding.ids[0]} ${deprecatedAdvice[finding.field]}; the next major release removes the old form (docs: ${MIGRATION})`;
  if (finding.kind === "repeated")
    return `${finding.ids.join(" and ")} have the same ${finding.language} title "${finding.text}". Give each its own (docs: ${GUIDE})`;
  return `${finding.ids[0]}: the ${finding.language} ${finding.field} has ${finding.length} characters, the limit is ${TEXT_LIMITS[finding.field]}. Shorten "${finding.text}" (docs: ${GUIDE})`;
};

const readExceptions = (workspaceRoot: string): string[] =>
  readFileSync(join(workspaceRoot, EXCEPTIONS), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

/** Findings of applications that are no exception, and exceptions that nothing needs anymore. */
export const exceptionFindings = (
  apps: readonly { appId: string; file: string; findings: readonly TextFinding[] }[],
  exceptions: readonly string[],
  exceptionsFile = EXCEPTIONS,
): Finding[] => [
  ...apps
    .filter(({ appId }) => !exceptions.includes(appId))
    .flatMap(({ file, findings }) => findings.map((finding) => ({ file, message: textFindingMessage(finding) }))),
  ...exceptions.flatMap((id) => {
    const app = apps.find(({ appId }) => appId === id);
    if (!app) return [{ file: exceptionsFile, message: `"${id}" is no application with capabilities. Correct or remove this entry.` }];
    return app.findings.length === 0
      ? [{ file: exceptionsFile, message: `${id} has no findings left. Remove its entry, so that the check protects its texts.` }]
      : [];
  }),
];

/**
 * Built-in applications present every capability to people in every shipped locale: each Type,
 * Query, Action, Command, and Universal Search tag has a translated title and description, and an
 * Action with sentences has them in every locale. The Assistant, approvals, search, and the
 * capability catalog show exactly these texts. Unless an application is an exception, its Queries and Actions also keep
 * to the text limits, have titles of their own and use no deprecated field.
 */
export const rule: Rule = {
  name: "capability-presentation",
  description:
    "Built-in capabilities have short, unique titles and descriptions in each shipped locale and no deprecated field; bun scripts/capability-texts.ts lists them",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const apps: { appId: string; file: string; findings: TextFinding[] }[] = [];
    for (const appId of packageIds(workspaceRoot)) {
      const declaration = await loadDeclaration(workspaceRoot, appId);
      if (!declaration) continue;
      if (!("compiled" in declaration)) {
        findings.push(declaration);
        continue;
      }
      const { manifest, presentation } = declaration.compiled;
      apps.push({ appId, file: declaration.file, findings: textFindings(capabilityEntries(declaration)) });
      for (const locale of REQUIRED_LOCALES) {
        const translation = presentation?.translations[locale];
        const missing = [
          ...manifest.types.filter((type) => !complete(translation?.types?.[type.localId])).map((type) => `type ${type.localId}`),
          ...manifest.queries.flatMap((query) => [
            ...(complete(translation?.queries?.[query.localId]) ? [] : [`query ${query.localId}`]),
            ...(query.universalSearch?.tags ?? [])
              .filter((tag) => !complete(translation?.queries?.[query.localId]?.searchTags?.[tag.tag]))
              .map((tag) => `search tag ${query.localId}#${tag.tag}`),
          ]),
          ...manifest.actions
            .filter((action) => !complete(translation?.actions?.[action.localId]))
            .map((action) => `action ${action.localId}`),
          ...manifest.commands
            .filter((command) => !complete(translation?.commands?.[command.localId]))
            .map((command) => `command ${command.localId}`),
        ];
        if (missing.length > 0) {
          findings.push({
            file: declaration.file,
            message: `presentation.translations.${locale} needs a title and description for: ${missing.join(", ")}`,
          });
        }
        const widgetLabels = missingWidgetSettingLabels(manifest, translation);
        if (widgetLabels.length > 0)
          findings.push({
            file: declaration.file,
            message: `presentation.translations.${locale} needs widget setting and option labels for: ${widgetLabels.join(", ")}`,
          });
        // An Action that words itself does so in every shipped locale, with the same sentences, so a receipt never mixes languages.
        const unworded = Object.entries(presentation?.sentences ?? {})
          .filter(([localId, base]) => {
            const translated = translation?.actions?.[localId]?.sentences;
            return !translated || Object.keys(base).some((key) => !(key in translated));
          })
          .map(([localId]) => localId);
        if (unworded.length > 0) {
          findings.push({
            file: declaration.file,
            message: `presentation.translations.${locale} needs the same sentences as the base locale for: ${unworded.join(", ")}`,
          });
        }
      }
    }
    return [...findings, ...exceptionFindings(apps, readExceptions(workspaceRoot), join(workspaceRoot, EXCEPTIONS))];
  },
};
