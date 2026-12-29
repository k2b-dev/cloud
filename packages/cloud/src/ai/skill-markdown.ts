/**
 * Reads and writes the text of a SKILL.md. It stays apart from the rules in `skill-format.ts` because it brings the YAML
 * library, 100 KB in a browser: a page loads this module only when a person imports or exports a Skill's file.
 */
import { parseDocument, stringify } from "yaml";
import {
  type AiSkillDocument,
  validateAiSkillDescription,
  validateAiSkillExtraFrontmatter,
  validateAiSkillInstructions,
  validateAiSkillName,
} from "./skill-format";

/** Split SKILL.md into its frontmatter fields and body without validating either; local clients apply their own rules. */
export const splitAiSkillMarkdown = (source: string): { fields: Record<string, unknown>; body: string } => {
  const normalized = source.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) throw new Error("SKILL.md must start with YAML frontmatter.");
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) throw new Error("SKILL.md frontmatter must end with a line containing ---.");
  const document = parseDocument(normalized.slice(4, end), { prettyErrors: true });
  if (document.errors.length) throw new Error(`Invalid SKILL.md frontmatter: ${document.errors[0]!.message}`);
  const frontmatter = document.toJS({ maxAliasCount: 0 }) as unknown;
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    throw new Error("SKILL.md frontmatter must be a YAML object.");
  }
  return { fields: { ...(frontmatter as Record<string, unknown>) }, body: normalized.slice(end + 5) };
};

export const parseAiSkillMarkdown = (source: string): AiSkillDocument => {
  const { fields, body } = splitAiSkillMarkdown(source);
  if (typeof fields.name !== "string") throw new Error("SKILL.md frontmatter requires a string name.");
  if (typeof fields.description !== "string") throw new Error("SKILL.md frontmatter requires a string description.");
  const name = validateAiSkillName(fields.name);
  const description = validateAiSkillDescription(fields.description);
  delete fields.name;
  delete fields.description;
  return {
    name,
    description,
    instructions: validateAiSkillInstructions(body),
    extraFrontmatter: validateAiSkillExtraFrontmatter(fields),
  };
};

export const serializeAiSkillMarkdown = (skill: AiSkillDocument): string => {
  const name = validateAiSkillName(skill.name);
  const description = validateAiSkillDescription(skill.description);
  const instructions = validateAiSkillInstructions(skill.instructions);
  const extraFrontmatter = validateAiSkillExtraFrontmatter(skill.extraFrontmatter);
  const frontmatter = stringify({ name, description, ...extraFrontmatter }, { lineWidth: 0 }).trimEnd();
  return `---\n${frontmatter}\n---\n\n${instructions}\n`;
};
