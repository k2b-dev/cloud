import { fillTemplate, templateProblem } from "../../shared/template-placeholders";
import { type LiquidTemplateOptions, renderLiquidTemplate } from "../../shared/template-rendering";
import { logger } from "../logging";
import { get } from ".";
import { SETTINGS_MAP } from "./defaults";

const log = logger("settings:templates");

/** Render a Liquid template with Cloud's legacy-compatible HTML escaping. */
export const renderTemplate = (template: string, vars: Record<string, unknown>): string => renderLiquidTemplate(template, vars);

/**
 * Fill the stored template of a setting. One that cannot be filled gives way to the text that Cloud ships with, so
 * that an email still goes out. The stored template stays as it is, and the settings page shows what is wrong with it.
 */
export const fillTemplateSetting = (
  key: string,
  template: string,
  values: Record<string, unknown>,
  options: LiquidTemplateOptions = {},
): string => {
  const def = SETTINGS_MAP.get(key);
  if (def?.kind !== "template") throw new Error(`Setting "${key}" is not a template`);
  const problem = templateProblem(template, def.templateVars);
  let reason: string | undefined = problem?.kind;
  if (!problem) {
    try {
      // Without `templateVars` nobody has checked the names, so a missing one stays an error.
      return def.templateVars ? fillTemplate(template, values, options) : renderLiquidTemplate(template, values, options);
    } catch {
      // The error itself stays out of the log: its text can contain a value.
      reason = "values";
    }
  }
  log.warn("A stored template cannot be filled; using the text that Cloud ships with", {
    setting: key,
    reason,
    ...(problem?.kind === "placeholders" ? { unknownPlaceholders: problem.names } : {}),
  });
  return renderLiquidTemplate(def.default, values, options);
};

/** Read and fill a template setting. Pass a value for exactly the names in its `templateVars`; an optional one may be empty. */
export const renderTemplateSetting = async (key: string, values: Record<string, unknown>): Promise<string> =>
  fillTemplateSetting(key, await get<string>(key), values);
