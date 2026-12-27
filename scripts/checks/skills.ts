import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDirectory } from "./files";
import type { Finding, Rule } from "./rule";

const expectedSkills = ["cloud-cli", "ssr", "stdlib"] as const;
/**
 * Skills a package ships in its npm tarball, in the same version as the code they describe. The SKILL.md of k2b-ui is
 * the one-page entry for projects without Cloud; cloud-ui is the entry for Cloud applications and points into the same
 * references.
 */
const packageSkills = [{ name: "k2b-ui", dir: "packages/ui/skills/k2b-ui", maxLines: 60 }] as const;

/** Every recipe of a package skill is listed in references/recipes.md and has its picture at 1440 and 390 px. */
const recipeFindings = (skillDir: string): Finding[] => {
  const recipesDir = join(skillDir, "recipes");
  if (!isDirectory(recipesDir)) return [];
  const index = join(skillDir, "references", "recipes.md");
  const listed = existsSync(index) ? readFileSync(index, "utf8") : "";
  const findings: Finding[] = [];
  const recipes = readdirSync(recipesDir).filter((name) => name.endsWith(".tsx"));
  // A picture or a description without its recipe teaches a screen that no longer exists.
  const imagesDir = join(skillDir, "images");
  for (const image of isDirectory(imagesDir) ? readdirSync(imagesDir) : [])
    if (!recipes.includes(`${image.replace(/-\d+\.png$/, "")}.tsx`))
      findings.push({ file: join(imagesDir, image), message: "Picture has no recipe in recipes/; delete it or add the recipe." });
  for (const match of listed.matchAll(/^## ([\w-]+\.tsx)/gm))
    if (!recipes.includes(match[1]!))
      findings.push({ file: index, message: `references/recipes.md describes ${match[1]}, which is not in recipes/.` });
  for (const entry of recipes) {
    const name = entry.replace(/\.tsx$/, "");
    if (!listed.includes(`## ${entry}`))
      findings.push({ file: join(recipesDir, entry), message: "Recipe is not described in references/recipes.md." });
    for (const width of [1440, 390])
      if (!existsSync(join(skillDir, "images", `${name}-${width}.png`)))
        findings.push({
          file: join(recipesDir, entry),
          message: `Recipe has no picture images/${name}-${width}.png; draw it with packages/ui/scripts/v2-preview.ts --png.`,
        });
  }
  return findings;
};

/**
 * Skills for application authors, in directory order. Each is one SKILL.md and keeps the guidance that only it owns:
 * cloud-dev the documentation sources and the server contract, cloud-ui the screens, pages and browser code. cloud-ui
 * names the files that @k2b/ui ships under skills/k2b-ui; each named file must exist there.
 */
const publishedSkillSet = [
  {
    name: "cloud-dev",
    required: [
      "https://cloud.k2b.dev/api/search",
      "https://cloud.k2b.dev/api/pages/",
      "cloud-dev-mcp",
      "https://cloud.k2b.dev/_fibel/mcp",
      "list_collections",
      "search_docs",
      "read_doc",
      "actor",
      "accessSubject",
      "createPermissionContext",
      "ctx.require",
      "authorizedId",
      "@k2b/sync",
      "@k2b/cloud/workflows",
      "cloud-ui",
    ],
  },
  {
    name: "cloud-ui",
    required: [
      "cloud-dev",
      "node_modules/@k2b/ui/skills/k2b-ui/",
      "packages/ui/skills/k2b-ui/",
      "skills/k2b-ui/references/rules.md",
      "@k2b/stdlib",
      "@k2b/ssr",
      "@k2b/ui",
      "query.create",
      "query.createInfinite",
      "mutation.create",
      "VirtualList",
    ],
  },
] as const;

/**
 * Skills for work on this repository only. `metadata: internal: true` keeps them out of `bunx skills add` and
 * `scripts/install-skills.sh`, and `scripts/check-changeset.ts` asks for no release entry. No other skill may carry it.
 */
const internalSkills = ["verify-cloud"] as const;

/** Keep repository skills as compact routers to their bundled references. */
const MAX_SKILL_LINES = 260;
const MAX_PUBLISHED_SKILL_LINES = 180;

/** Paths in documentation examples that intentionally do not exist on disk. */
const isPlaceholderPath = (path: string): boolean => /^(?:packages|apps\/cloud\/services)\/(?:my-app|inventory|<)/.test(path);

const parseFrontmatter = (source: string): Record<string, string> | null => {
  const match = source.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return null;

  const fields: Record<string, string> = {};
  const lines = match[1]!.split("\n");
  let currentKey: string | null = null;
  let currentValue = "";

  for (const rawLine of lines) {
    // Indented line → continuation of previous block scalar value
    if (currentKey && /^\s{2,}/.test(rawLine)) {
      currentValue += ` ${rawLine.trim()}`;
      continue;
    }

    // Flush previous key
    if (currentKey) {
      fields[currentKey] = currentValue.trim();
      currentKey = null;
      currentValue = "";
    }

    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();

    // Block scalar indicator (> or |)
    if (value === ">" || value === "|") {
      currentKey = key;
      currentValue = "";
    } else {
      fields[key] = value;
    }
  }

  // Flush last key
  if (currentKey) {
    fields[currentKey] = currentValue.trim();
  }

  return fields;
};

/**
 * Reference file names a document points at. Both link styles are in use:
 * a backticked bare name (`backend.md`) and a markdown link that may carry a
 * directory prefix ([Account](references/account.md)).
 */
const referencedDocs = (source: string): string[] => {
  const names = new Set<string>();
  for (const match of source.matchAll(/[`(](?:\.?\/?references\/)?([a-z0-9-]+\.md)[`)]/g)) {
    names.add(match[1]!);
  }
  return [...names];
};

/** Repo-relative packages/* and apps/* paths cited as evidence in a document. */
const citedRepoPaths = (source: string): string[] => {
  const paths = new Set<string>();
  for (const match of source.matchAll(/(?<![\w/-])(?:packages|apps)\/[a-zA-Z0-9._/-]+/g)) {
    paths.add(match[0].replace(/[.,)`]+$/, ""));
  }
  return [...paths];
};

const validateEvals = (violations: Finding[], file: string, skillName: string, requireExpectations = false): void => {
  if (!existsSync(file)) {
    violations.push({ file, message: `Missing evaluation cases for '${skillName}'.` });
    return;
  }

  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      skill_name?: unknown;
      evals?: unknown;
    };
    const evals = Array.isArray(parsed.evals) ? parsed.evals : [];
    const ids = new Set<number>();
    const validEvals = evals.every((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const { id, prompt, expected_output: expectedOutput, files, expectations } = entry as Record<string, unknown>;
      if (!Number.isInteger(id) || (id as number) < 1 || ids.has(id as number)) return false;
      ids.add(id as number);
      const validExpectations =
        !requireExpectations ||
        (Array.isArray(expectations) &&
          expectations.length > 0 &&
          expectations.every((expectation) => typeof expectation === "string" && expectation.trim().length > 0));
      const validFiles = !requireExpectations || (Array.isArray(files) && files.every((file) => typeof file === "string"));
      return (
        typeof prompt === "string" &&
        prompt.trim().length > 0 &&
        typeof expectedOutput === "string" &&
        expectedOutput.trim().length > 0 &&
        validFiles &&
        validExpectations
      );
    });

    if (parsed.skill_name !== skillName || evals.length < 6 || !validEvals) {
      violations.push({
        file,
        message: `Expected '${skillName}' with at least six valid evaluation cases and unique positive ids.`,
      });
    }
  } catch {
    violations.push({ file, message: "Evaluation file must contain valid JSON." });
  }
};

export const rule: Rule = {
  name: "skills",
  description: "The skills in skills/ and the package skills stay valid",
  run: async ({ workspaceRoot }) => {
    const skillsRoot = join(workspaceRoot, "skills");
    const publishedEvalsRoot = join(workspaceRoot, "apps/cloud/docs", "evals");
    const violations: Finding[] = [];

    if (!isDirectory(skillsRoot)) return [{ file: skillsRoot, message: "Missing skills directory at cloud/skills." }];

    const actualSkills = readdirSync(skillsRoot)
      .filter((entry) => isDirectory(join(skillsRoot, entry)))
      .sort();

    for (const expected of expectedSkills) {
      if (!actualSkills.includes(expected)) {
        violations.push({
          file: join(skillsRoot, expected),
          message: "Expected skill folder is missing.",
        });
      }
    }

    for (const actual of actualSkills) {
      if (![...expectedSkills, ...publishedSkillSet.map(({ name }) => name), ...internalSkills].some((name) => name === actual)) {
        violations.push({
          file: join(skillsRoot, actual),
          message: "Unexpected skill folder found (skill set is strict).",
        });
      }
    }

    const checked = [
      ...expectedSkills.map((skill) => ({ skill: skill as string, skillDir: join(skillsRoot, skill), maxLines: MAX_SKILL_LINES })),
      ...packageSkills.map(({ name, dir, maxLines }) => ({ skill: name as string, skillDir: join(workspaceRoot, dir), maxLines })),
    ];
    for (const { skillDir } of checked.slice(expectedSkills.length))
      if (!isDirectory(skillDir)) violations.push({ file: skillDir, message: "Expected package skill folder is missing." });
      else violations.push(...recipeFindings(skillDir));

    for (const { skill, skillDir, maxLines } of checked) {
      if (!isDirectory(skillDir)) continue;

      const skillMd = join(skillDir, "SKILL.md");
      if (!existsSync(skillMd)) {
        violations.push({ file: skillMd, message: "Missing SKILL.md." });
        continue;
      }

      const skillSource = readFileSync(skillMd, "utf8");
      const fields = parseFrontmatter(skillSource);
      if (!fields) {
        violations.push({
          file: skillMd,
          message: "SKILL.md must start with YAML frontmatter delimited by ---.",
        });
      } else {
        const keys = Object.keys(fields).sort();
        if (keys.join(",") !== "description,name") {
          violations.push({
            file: skillMd,
            message: "Frontmatter must contain only 'name' and 'description'.",
          });
        }

        if (fields.name !== skill) {
          violations.push({
            file: skillMd,
            message: `Frontmatter name must equal folder name ('${skill}').`,
          });
        }

        if (!fields.description || fields.description.length < 20) {
          violations.push({
            file: skillMd,
            message: "Frontmatter description is missing or too short.",
          });
        }
      }

      const body = skillSource.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
      if (body.length === 0) {
        violations.push({
          file: skillMd,
          message: "SKILL.md body must not be empty.",
        });
      }

      const skillLines = skillSource.split("\n").length;
      if (skillLines > maxLines) {
        violations.push({
          file: skillMd,
          message: `SKILL.md is ${skillLines} lines (max ${maxLines}). It routes to references; move detail into one.`,
        });
      }

      const referencesDir = join(skillDir, "references");
      if (!isDirectory(referencesDir)) {
        violations.push({
          file: referencesDir,
          message: "Missing references directory.",
        });
        continue;
      }

      const referenceFiles = readdirSync(referencesDir).filter(
        (entry) => entry.endsWith(".md") && statSync(join(referencesDir, entry)).isFile(),
      );
      if (referenceFiles.length === 0) {
        violations.push({
          file: referencesDir,
          message: "references directory must contain at least one file.",
        });
        continue;
      }

      const docs = new Map<string, string>([["SKILL.md", skillSource]]);
      for (const entry of referenceFiles) {
        const source = readFileSync(join(referencesDir, entry), "utf8");
        docs.set(entry, source);
      }

      // Every reference must be reachable from SKILL.md. Multi-hop is fine — a
      // reference may legitimately be linked only from another reference.
      const reachable = new Set<string>();
      const queue = ["SKILL.md"];
      while (queue.length > 0) {
        const current = queue.shift() as string;
        for (const name of referencedDocs(docs.get(current) ?? "")) {
          if (!docs.has(name) || reachable.has(name)) continue;
          reachable.add(name);
          queue.push(name);
        }
      }

      for (const entry of referenceFiles) {
        if (!reachable.has(entry)) {
          violations.push({
            file: join(referencesDir, entry),
            message: "Orphan reference: not reachable from SKILL.md. Link it or delete it.",
          });
        }
      }

      for (const [name, source] of docs) {
        const file = name === "SKILL.md" ? skillMd : join(referencesDir, name);

        for (const target of referencedDocs(source)) {
          // Ignore names that are not this skill's own references (e.g. *.help.md
          // examples in prose); only flag a miss that looks like a sibling doc.
          if (docs.has(target) || !/^[a-z-]+\.md$/.test(target)) continue;
          if (referenceFiles.includes(target)) continue;
          violations.push({
            file,
            message: `References '${target}', which does not exist in references/.`,
          });
        }

        for (const cited of citedRepoPaths(source)) {
          if (isPlaceholderPath(cited)) continue;
          if (existsSync(join(workspaceRoot, cited))) continue;
          violations.push({
            file,
            message: `Cites '${cited}', which does not exist. Fix or remove the path.`,
          });
        }
      }
    }

    for (const { name, required } of publishedSkillSet) {
      const publishedSkillDir = join(skillsRoot, name);
      if (!isDirectory(publishedSkillDir)) {
        violations.push({ file: publishedSkillDir, message: "Expected skill folder is missing." });
        continue;
      }

      const entries = readdirSync(publishedSkillDir).sort();
      if (entries.join(",") !== "SKILL.md") {
        violations.push({
          file: publishedSkillDir,
          message: "A skill for application authors must be self-contained and contain only SKILL.md.",
        });
      }

      const skillMd = join(publishedSkillDir, "SKILL.md");
      if (!existsSync(skillMd)) continue;

      const source = readFileSync(skillMd, "utf8");
      const fields = parseFrontmatter(source);
      const frontmatterKeys = fields ? Object.keys(fields).sort().join(",") : "";
      if (
        !fields ||
        frontmatterKeys !== "description,name" ||
        fields.name !== name ||
        !fields.description ||
        fields.description.length < 80 ||
        !/^description: >$/m.test(source)
      ) {
        violations.push({
          file: skillMd,
          message: `Published skill needs valid ${name} frontmatter and a useful description.`,
        });
      }

      const lineCount = source.split("\n").length;
      if (lineCount > MAX_PUBLISHED_SKILL_LINES) {
        violations.push({
          file: skillMd,
          message: `Published skill is ${lineCount} lines (max ${MAX_PUBLISHED_SKILL_LINES}); detailed knowledge belongs in Fibel.`,
        });
      }

      if (/\]\((?:\.\/)?references\//.test(source)) {
        violations.push({
          file: skillMd,
          message: "Published skill must not depend on bundled references; link the documentation.",
        });
      }

      for (const guidance of required) {
        if (!source.includes(guidance)) {
          violations.push({ file: skillMd, message: `Published skill is missing required guidance: '${guidance}'.` });
        }
      }

      // A file of a package skill that a published skill names (`k2b-ui/references/rules.md`) exists in that skill.
      for (const { name: packageSkill, dir } of packageSkills) {
        for (const match of source.matchAll(new RegExp(`\`${packageSkill}/([\\w./-]+)\``, "g"))) {
          if (existsSync(join(workspaceRoot, dir, match[1]!))) continue;
          violations.push({ file: skillMd, message: `Names '${match[0]}', which ${dir} does not ship.` });
        }
      }
    }

    for (const name of internalSkills) {
      const skillMd = join(skillsRoot, name, "SKILL.md");
      if (!existsSync(skillMd)) {
        violations.push({ file: skillMd, message: "Expected internal skill is missing." });
        continue;
      }
      const source = readFileSync(skillMd, "utf8");
      const fields = parseFrontmatter(source);
      if (fields?.name !== name || !fields.description || fields.description.length < 20)
        violations.push({ file: skillMd, message: `Internal skill needs the name '${name}' and a useful description.` });
      if (!/^---\n(?:(?!---\n).*\n)*metadata:\n {2}internal: true\n/.test(source))
        violations.push({
          file: skillMd,
          message: "Internal skill needs `metadata: internal: true`, or it is offered to everyone who installs the skills.",
        });
      const lineCount = source.split("\n").length;
      if (lineCount > MAX_PUBLISHED_SKILL_LINES)
        violations.push({ file: skillMd, message: `Internal skill is ${lineCount} lines (max ${MAX_PUBLISHED_SKILL_LINES}).` });
      for (const cited of new Set([...citedRepoPaths(source), ...(source.match(new RegExp(`skills/${name}/[\\w./-]+`, "g")) ?? [])]))
        if (!existsSync(join(workspaceRoot, cited))) violations.push({ file: skillMd, message: `Cites '${cited}', which does not exist.` });
    }

    for (const { name } of publishedSkillSet) validateEvals(violations, join(publishedEvalsRoot, name, "evals.json"), name, true);

    return violations;
  },
};
