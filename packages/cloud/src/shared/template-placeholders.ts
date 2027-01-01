import { i18n } from "@k2b/stdlib";
import { liquidTemplateVariables, renderLiquidTemplate, validateLiquidTemplate } from "./template-rendering";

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
      unfillableWhenEmpty: ({ empty, detail }: { empty: string; detail: string }) =>
        `Cloud cannot fill this template when ${empty} is empty: ${detail}`,
      unfillableWhenAllEmpty: ({ detail }: { detail: string }) =>
        `Cloud cannot fill this template when its placeholders are empty: ${detail}`,
    },
    de: {
      placeholders: ({ names, allowed }) =>
        allowed
          ? `Diese Vorlage kennt ${names} nicht. Sie kennt: ${allowed}.`
          : `Diese Vorlage kennt ${names} nicht. Sie hat keine Platzhalter.`,
      unreadable: ({ detail }) => `Cloud kann diese Vorlage nicht lesen: ${detail}`,
      unfillable: ({ detail }) => `Cloud kann diese Vorlage nicht füllen: ${detail}`,
      unfillableWhenEmpty: ({ empty, detail }) => `Cloud kann diese Vorlage nicht füllen, wenn ${empty} leer ist: ${detail}`,
      unfillableWhenAllEmpty: ({ detail }) => `Cloud kann diese Vorlage nicht füllen, wenn ihre Platzhalter leer sind: ${detail}`,
    },
  },
});

/** Why a template cannot be filled. `detail` comes from a check with sample values, never from the values of an email. */
export type TemplateProblem =
  | { kind: "placeholders"; names: string[]; allowed: readonly string[] }
  | { kind: "unreadable"; detail: string }
  | { kind: "unfillable"; empty: readonly string[] | "all"; detail: string };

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

/** A name itself, a part of it such as `TOKEN.size`, or the group it stands in such as `user` for `user.uid`. */
const isKnown = (name: string, allowed: readonly string[]) =>
  allowed.some(
    (candidate) =>
      name === candidate || name.startsWith(`${candidate}.`) || name.startsWith(`${candidate}[`) || candidate.startsWith(`${name}.`),
  );

/**
 * Why a template with these placeholders cannot be filled, or `null` when it can. The names come from the parsed
 * template, because a branch that is not taken hides an unknown one. Then the template is filled: with a value for
 * every placeholder, with none, and with each placeholder it uses empty in turn. Every placeholder stands for a text.
 * Without `allowed`, only the syntax is checked.
 */
export const templateProblem = (template: string, allowed: readonly string[] | undefined): TemplateProblem | null => {
  const valid = validateLiquidTemplate(template);
  if (!valid.ok) return { kind: "unreadable", detail: valid.error };
  if (!allowed) return null;
  const used = liquidTemplateVariables(template);
  const names = used.filter((name) => !isKnown(name, allowed));
  if (names.length > 0) return { kind: "placeholders", names, allowed };
  const samples: (readonly string[] | "all")[] = [
    [],
    "all",
    ...allowed.filter((name) => used.some((other) => isKnown(other, [name]))).map((name) => [name]),
  ];
  for (const empty of samples) {
    const values = Object.fromEntries(allowed.map((name) => [name, empty === "all" || empty.includes(name) ? "" : name]));
    try {
      renderLiquidTemplate(template, nestTemplateValues(values));
    } catch (error) {
      return { kind: "unfillable", empty, detail: error instanceof Error ? error.message : String(error) };
    }
  }
  return null;
};

const written = (names: readonly string[]) => names.map((name) => `{{ ${name} }}`).join(", ");

/** The problem in words, for the person who edits the template. It names placeholders only. */
export const templateProblemMessage = (problem: TemplateProblem, locale?: string): string => {
  const { t } = messages.resolve(locale ? [locale] : []);
  if (problem.kind === "placeholders") return t.placeholders({ names: written(problem.names), allowed: written(problem.allowed) });
  if (problem.kind === "unreadable") return t.unreadable(problem);
  if (problem.empty === "all") return t.unfillableWhenAllEmpty(problem);
  return problem.empty.length > 0
    ? t.unfillableWhenEmpty({ empty: written(problem.empty), detail: problem.detail })
    : t.unfillable(problem);
};
