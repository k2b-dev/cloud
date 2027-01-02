import { i18n } from "@k2b/stdlib";
import {
  type LiquidTemplateOptions,
  type LiquidTemplatePath,
  liquidPathSteps,
  liquidTemplatePaths,
  renderLiquidTemplate,
  validateLiquidTemplate,
} from "./template-rendering";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      placeholders: ({ names, allowed }: { names: string; allowed: string }) =>
        allowed
          ? `This template does not know ${names}. It knows: ${allowed}.`
          : `This template does not know ${names}. It has no placeholders.`,
      unreadable: ({ detail }: { detail: string }) => `Cloud cannot read this template: ${detail}`,
      unfillable: ({ detail }: { detail: string }) => `Cloud cannot fill this template: ${detail}`,
    },
    de: {
      placeholders: ({ names, allowed }) =>
        allowed
          ? `Diese Vorlage kennt ${names} nicht. Sie kennt: ${allowed}.`
          : `Diese Vorlage kennt ${names} nicht. Sie hat keine Platzhalter.`,
      unreadable: ({ detail }) => `Cloud kann diese Vorlage nicht lesen: ${detail}`,
      unfillable: ({ detail }) => `Cloud kann diese Vorlage nicht füllen: ${detail}`,
    },
  },
});

/** Why a template cannot be filled. `detail` comes from a check with sample values, never from the values of an email. */
export type TemplateProblem =
  | { kind: "placeholders"; names: string[]; allowed: readonly string[] }
  | { kind: "unreadable"; detail: string }
  | { kind: "unfillable"; detail: string };

/** `{ "user.uid": "eva" }` as `{ user: { uid: "eva" } }`, the shape in which a template reads `user.uid`. */
export const nestTemplateValues = (values: Readonly<Record<string, string>>): Record<string, unknown> => {
  const root: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(values)) {
    const parts = name.split(".");
    const last = parts.pop()!;
    let target = root;
    for (const part of parts) {
      const next = target[part];
      const group: Record<string, unknown> = typeof next === "object" && next !== null ? { ...next } : {};
      target[part] = group;
      target = group;
    }
    target[last] = value;
  }
  return root;
};

/** What Liquid can read from a text besides one of its characters. */
const TEXT_PARTS = new Set<unknown>(["size", "length"]);
/** What a template can read from the lists, loops and groups it makes from texts. */
const OWN_PARTS = new Set<unknown>(["size", "length", "first", "last", "name", "items", "index", "index0", "rindex", "rindex0"]);

type Path = LiquidTemplatePath["path"];

/** `name[other]`: the text of `other` picks the part, so it can be any. */
const isLookup = (part: Path[number]) => Array.isArray(part);

/**
 * Whether these names exist, decided without any value. A name is refused only when no value can have it. Every
 * placeholder stands for a text, so only its length and its characters can follow it.
 */
const knownNames = (allowed: readonly string[]) => {
  const placeholders = allowed.map((name) => liquidPathSteps(name.split(".")));
  const isPartOfText = ([part, ...rest]: Path): boolean => {
    if (part === undefined || isLookup(part)) return true;
    return typeof part === "number" ? part >= 0 && isPartOfText(rest) : TEXT_PARTS.has(part) && rest.length === 0;
  };
  const isPartOfGroup = ([part, ...rest]: Path): boolean =>
    part !== undefined && (isLookup(part) || (part === "size" && rest.length === 0));
  const groupParts = new Set<unknown>(placeholders.flatMap((parts) => parts.slice(1)));
  return {
    expected: (path: Path) =>
      placeholders.some((parts) => {
        const end = path.findIndex((part, index) => part !== parts[index]);
        // The placeholder itself, or the group it stands in, such as `user` for `user.uid`.
        if (end === -1) return true;
        return end === parts.length ? isPartOfText(path.slice(end)) : end > 0 && isPartOfGroup(path.slice(end));
      }),
    own: (path: Path) => path.slice(1).every((part) => typeof part !== "string" || OWN_PARTS.has(part) || groupParts.has(part)),
  };
};

/**
 * Why a template with these placeholders cannot be filled, or `null` when it can. The answer never depends on the
 * values of an email: the names come from the parsed template, also from a branch that is not taken, and
 * `fillTemplate` fails only at a limit. Without `allowed`, only the syntax is checked.
 */
export const templateProblem = (template: string, allowed: readonly string[] | undefined): TemplateProblem | null => {
  const valid = validateLiquidTemplate(template);
  if (!valid.ok) return { kind: "unreadable", detail: valid.error };
  if (!allowed) return null;
  const known = knownNames(allowed);
  const { expected, own } = liquidTemplatePaths(template);
  const unknown = [...expected.filter(({ path }) => !known.expected(path)), ...own.filter(({ path }) => !known.own(path))];
  const names = new Set(unknown.flatMap(({ written }) => written() ?? []));
  if (names.size > 0) return { kind: "placeholders", names: [...names], allowed };
  try {
    fillTemplate(template, nestTemplateValues(Object.fromEntries(allowed.map((name) => [name, name]))));
  } catch (error) {
    return { kind: "unfillable", detail: error instanceof Error ? error.message : String(error) };
  }
  return null;
};

/** Fill a template in which `templateProblem` finds nothing. What a value does not have leaves a gap. */
export const fillTemplate = (template: string, values: Record<string, unknown>, options: LiquidTemplateOptions = {}): string =>
  renderLiquidTemplate(template, values, { ...options, lenient: true });

const written = (names: readonly string[]) => names.map((name) => `{{ ${name} }}`).join(", ");

/** The problem in words, for the person who edits the template. It names placeholders only. */
export const templateProblemMessage = (problem: TemplateProblem, locale?: string): string => {
  const { t } = messages.resolve(locale ? [locale] : []);
  if (problem.kind === "placeholders") return t.placeholders({ names: written(problem.names), allowed: written(problem.allowed) });
  if (problem.kind === "unreadable") return t.unreadable(problem);
  return t.unfillable(problem);
};
