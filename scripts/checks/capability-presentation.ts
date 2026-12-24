import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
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

/**
 * Built-in applications present every capability to people in every shipped locale: each Type,
 * Query, Action, Command, and Universal Search tag has a translated title and description, and an
 * Action with sentences has them in every locale. The Assistant, approvals, search, and the
 * capability catalog show exactly these texts.
 */
export const rule: Rule = {
  name: "capability-presentation",
  description: "Built-in capability declarations translate every title and description into each shipped locale",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const appId of packageIds(workspaceRoot)) {
      const declaration = declarationOf(join(workspaceRoot, packageDir(appId), "src"));
      if (!declaration) continue;
      if (declaration instanceof Error) {
        findings.push({ file: join(workspaceRoot, packageDir(appId), "src", "index.ts"), message: declaration.message });
        continue;
      }
      const loaded = (await import(declaration.file)) as Record<string, CapabilityDefinitions | undefined>;
      const definitions = loaded[declaration.exportName];
      if (!definitions) {
        findings.push({ file: declaration.file, message: `${declaration.exportName} is not exported.` });
        continue;
      }
      const { manifest, presentation } = compileCapabilities(appId, definitions);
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
    return findings;
  },
};
