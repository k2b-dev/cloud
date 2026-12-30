/**
 * What `examples.test.ts` of the Skill `code-authoring` reads. The test and the rule `app-neutral-agents` share this file:
 * the rule leaves out exactly what the test holds against the apps, so nothing can stand between the two unseen.
 */

/** The Skill, below the folder of the built-in Skills. */
export const TESTED_SKILL = "code-authoring";
/** The folders whose Markdown files the test reads beside `SKILL.md`, without their subfolders. */
export const EXAMPLE_FOLDERS = ["references", "templates"] as const;

/** A code block: its marker, its language and its text. */
const BLOCK = /(?:<!-- (check: [^>]+?|fixture) -->\n)?```(tsx?|json)\n([\s\S]*?)```/g;
export const exampleBlocks = (text: string) =>
  [...text.matchAll(BLOCK)].map(({ 0: whole, 1: marker, 2: language = "", 3: body = "", index }) => ({
    whole,
    marker,
    language,
    body,
    index,
    /** The test runs it: code with a `check` line against the SDK, and a `fixture` against the example above it. */
    tested: language === "json" ? marker === "fixture" : marker?.startsWith("check: ") === true,
  }));

/** The file whose tables must have a row for each action of the apps. */
export const ACTION_TABLES = "references/capabilities.md";
/** A row of these tables: the capability, and when it runs. */
export const ACTION_ROW = /^\| `([a-z0-9.-]+)` \|.*\| ([a-zA-Z ]+) \|$/gm;
