import { AI_SKILL_FILE_MOUNT } from "./file-mount";

export const AI_SKILL_NAME_MAX_CHARS = 64;
export const AI_SKILL_DESCRIPTION_MAX_CHARS = 1024;
export const AI_SKILL_INSTRUCTIONS_MAX_CHARS = 100_000;
export const AI_SKILL_INSTRUCTIONS_MAX_LINES = 500;
export const AI_SKILL_REFERENCE_MAX_CHARS = 100_000;
export const AI_SKILL_REFERENCE_MAX_ITEMS = 50;
export const AI_SKILL_REFERENCES_MAX_CHARS = 1_000_000;
export const AI_SKILL_EXTRA_FRONTMATTER_MAX_CHARS = 20_000;
/** Matches the load_tools request limit, so one Skill never asks for more than one load_tools call could. */
export const AI_SKILL_LOAD_TOOLS_MAX_ITEMS = 25;
/** Optional frontmatter field: tools that load_skill makes callable together with the Skill. It grants nothing. */
export const AI_SKILL_LOAD_TOOLS_FIELD = "load-tools";

export const AI_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const AI_SKILL_REFERENCE_PATH_PATTERN = /^references\/[a-z0-9][a-z0-9._-]*\.md$/;
const AI_SKILL_LOAD_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/;

export type AiSkillExtraFrontmatter = Record<string, unknown>;

export type AiSkillReferenceInput = {
  path: string;
  content: string;
};

export type AiSkillDocument = {
  name: string;
  description: string;
  instructions: string;
  extraFrontmatter: AiSkillExtraFrontmatter;
};

export const isAiSkillManualOnly = (extraFrontmatter: AiSkillExtraFrontmatter): boolean =>
  extraFrontmatter["disable-model-invocation"] === true;

/** Capability IDs or built-in tool names the Skill loads with itself; empty when the field is absent. */
export const aiSkillLoadTools = (extraFrontmatter: AiSkillExtraFrontmatter): string[] => {
  const value = extraFrontmatter[AI_SKILL_LOAD_TOOLS_FIELD];
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
};

const validateAiSkillLoadTools = (value: unknown): void => {
  if (value === undefined) return;
  const message = `SKILL.md frontmatter field "${AI_SKILL_LOAD_TOOLS_FIELD}" must list 1-${AI_SKILL_LOAD_TOOLS_MAX_ITEMS} unique capability IDs or built-in tool names, such as inventory.location.list.`;
  if (!Array.isArray(value) || value.length < 1 || value.length > AI_SKILL_LOAD_TOOLS_MAX_ITEMS) throw new Error(message);
  if (value.some((name) => typeof name !== "string" || !AI_SKILL_LOAD_TOOL_NAME_PATTERN.test(name))) throw new Error(message);
  if (new Set(value).size !== value.length) throw new Error(message);
};

export const mountAiSkillInstructionLinks = (name: string, instructions: string): string =>
  instructions.replace(/\]\((references\/[a-z0-9][a-z0-9._-]*\.md)\)/g, (_, path: string) => `](${AI_SKILL_FILE_MOUNT}/${name}/${path})`);

const assertJsonValue = (value: unknown, path: string): void => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    for (const [key, child] of Object.entries(value)) assertJsonValue(child, `${path}.${key}`);
    return;
  }
  throw new Error(`${path} must contain only YAML values that can be represented as JSON.`);
};

export const validateAiSkillName = (value: string): string => {
  const name = value.trim();
  if (!name || name.length > AI_SKILL_NAME_MAX_CHARS || !AI_SKILL_NAME_PATTERN.test(name)) {
    throw new Error("Skill name must use 1-64 lowercase letters, numbers, and single hyphens between words.");
  }
  return name;
};

export const validateAiSkillDescription = (value: string): string => {
  const description = value.trim();
  if (!description || description.length > AI_SKILL_DESCRIPTION_MAX_CHARS) {
    throw new Error(`Skill description must use 1-${AI_SKILL_DESCRIPTION_MAX_CHARS} characters.`);
  }
  return description;
};

export const validateAiSkillInstructions = (value: string): string => {
  const instructions = value.trim();
  const lines = instructions ? instructions.split(/\r?\n/).length : 0;
  if (!instructions) throw new Error("Skill instructions are required.");
  if (instructions.length > AI_SKILL_INSTRUCTIONS_MAX_CHARS) {
    throw new Error(`Skill instructions exceed ${AI_SKILL_INSTRUCTIONS_MAX_CHARS} characters.`);
  }
  if (lines > AI_SKILL_INSTRUCTIONS_MAX_LINES) {
    throw new Error(`SKILL.md must stay at or below ${AI_SKILL_INSTRUCTIONS_MAX_LINES} instruction lines.`);
  }
  return instructions;
};

export const validateAiSkillExtraFrontmatter = (value: AiSkillExtraFrontmatter = {}): AiSkillExtraFrontmatter => {
  for (const key of Object.keys(value)) {
    if (key === "name" || key === "description") {
      throw new Error(`SKILL.md frontmatter field "${key}" must not appear in extraFrontmatter; it would collide on export.`);
    }
  }
  assertJsonValue(value, "Skill frontmatter");
  validateAiSkillLoadTools(value[AI_SKILL_LOAD_TOOLS_FIELD]);
  if (JSON.stringify(value).length > AI_SKILL_EXTRA_FRONTMATTER_MAX_CHARS) {
    throw new Error(`Optional SKILL.md frontmatter exceeds ${AI_SKILL_EXTRA_FRONTMATTER_MAX_CHARS} characters.`);
  }
  return structuredClone(value);
};

export const validateAiSkillReferences = (references: readonly AiSkillReferenceInput[]): AiSkillReferenceInput[] => {
  if (references.length > AI_SKILL_REFERENCE_MAX_ITEMS) {
    throw new Error(`A skill can contain at most ${AI_SKILL_REFERENCE_MAX_ITEMS} reference files.`);
  }
  const seen = new Set<string>();
  let totalChars = 0;
  return references.map((reference) => {
    const path = reference.path.trim().replace(/\\/g, "/");
    if (!AI_SKILL_REFERENCE_PATH_PATTERN.test(path)) {
      throw new Error(`Reference path "${path}" must match references/<name>.md.`);
    }
    if (seen.has(path)) throw new Error(`Reference path "${path}" is duplicated.`);
    seen.add(path);
    const content = reference.content.replace(/\r\n/g, "\n");
    if (content.length > AI_SKILL_REFERENCE_MAX_CHARS) {
      throw new Error(`Reference "${path}" exceeds ${AI_SKILL_REFERENCE_MAX_CHARS} characters.`);
    }
    totalChars += content.length;
    if (totalChars > AI_SKILL_REFERENCES_MAX_CHARS) {
      throw new Error(`Skill references exceed ${AI_SKILL_REFERENCES_MAX_CHARS} total characters.`);
    }
    return { path, content };
  });
};
