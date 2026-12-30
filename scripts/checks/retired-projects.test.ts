import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkRetiredProjects, retiredProjectNames, rule } from "./retired-projects";

const root = "/fixture/packages/cloud/src/ai";
const lines = (source: string, name = "reader.ts") => retiredProjectNames(join(root, name), source).map((finding) => finding.line);

const FOUND: Record<string, string> = {
  "a query": "sql`SELECT name FROM ai.projects WHERE id = ${id}`",
  "an update": 'sql.unsafe("UPDATE ai.projects SET name = $1")',
  "a join with an alias": "sql`SELECT c.id FROM ai.conversations c JOIN ai.project_access AS a ON a.id = c.access_id`",
  "the link of a chat behind an alias": "sql`SELECT c.project_id FROM ai.conversations c`",
  "the link of a chat in a part of a query": "sql`AND c.project_id = ${id}::uuid`",
  "the link of a chat in the condition of a join": "sql`ON c.project_id = p.id`",
  "the link of a chat after distinct from": "sql`WHERE ${id} IS DISTINCT FROM c.project_id`",
  "the link of a chat beside a part of a date": "sql`SELECT extract(epoch FROM c.created_at), c.project_id`",
  "the link of a chat in a comma join": "sql`SELECT c.project_id FROM auth.users u, ai.conversations c`",
  "the link of a chat beside a table of another app": "sql`AND c.project_id IN (SELECT id FROM spaces.projects)`",
  "the field of a row": "type ConversationRow = { id: string; project_id: string | null };",
  "the field of a row that is read": "const conversation = { id: row.id, projectId: row.project_id };",
  "the field of a row in a condition": "if (row?.project_id) go();",
  "the field of a row taken apart": "const { project_id: projectId } = row;",
  "the field of a row by its text": 'const projectId = row["project_id"];',
  "an insert with an object": "sql`INSERT INTO ai.conversations ${sql({ project_id: id })}`",
  "an update with an object": "sql`UPDATE ai.conversations SET ${sql({ project_id: null })} WHERE id = ${id}`",
  "a table as a name in code": "const { project_files } = tables;",
  "a query inside another template": "sql`SELECT 1 ${archived ? sql`FROM ai.project_files` : sql``}`",
  "a name with a part filled in": "sql.unsafe(`DELETE FROM ai.project_${kind}`)",
  "a name put together in a template": 'sql.unsafe(`DELETE FROM ai.${"projects"}`)',
  "a name split over two lines of a template": "sql`SELECT * FROM ai\n  .projects`",
  "a name split over two strings": '"SELECT * FROM ai." +\n  "projects"',
  "quoted names": 'sql`SELECT * FROM "ai"."projects"`',
  "capital letters": "sql`select * from AI.PROJECT_KNOWLEDGE`",
  "a table without its schema": 'const tables = ["project_resource_refs"];',
  "a live update": "sql`PERFORM ai.enqueue_live_for_user(id, user_id, NULL, NULL, ARRAY['project-list'])`",
  "an import": 'import { aiProjects } from "@k2b/cloud/ai";',
  "a type": "type Row = AiProjectKnowledge;",
  "a constant": "text.slice(0, AI_PROJECT_NAME_MAX_CHARS);",
  "a removed input": "submitChatTurn({ expectedProjectId: null });",
  "a removed module": 'await import("./projects-routes");',
};
for (const [name, source] of Object.entries(FOUND))
  test(`reports ${name}`, () => {
    expect(lines(source)).toEqual([1]);
  });

test("reports the line where the text begins, and one finding for one text", () => {
  expect(lines("const a = 1;\n\nsql`SELECT project_id FROM ai.conversations JOIN ai.projects USING (id)`;")).toEqual([3]);
});

test("reads SQL, scripts and skills as text", () => {
  expect(lines("SELECT 1;\nSELECT *\nFROM ai\n  .projects;", "report.sql")).toEqual([3]);
  expect(lines('psql -c "SELECT count(*) FROM ai.projects"', "count.sh")).toEqual([1]);
  expect(lines("Read the table `ai.project_files`.", "SKILL.md")).toEqual([1]);
});

test("leaves the projects of Code, the word itself and similar names alone", () => {
  for (const source of [
    'import { CodeProject, type CodeProjectProps } from "@k2b/cloud/ssr";',
    'import { ownerProject } from "./owner-project";',
    'await capability("code.owner.project.read", { projectId });',
    'const text = "cld code pull saves a project; your projects are in ai/projects/list";',
    "type A = AiProjection | AiChatProjection;",
    'const names = ["read_project_knowledge", "search_project"];',
    "sql`DROP TABLE assistant.artifact_projects`",
    "sql`SELECT id FROM projects`",
    "const row = { projectId: project.id, projects: [] };",
    "// SELECT * FROM ai.projects\nconst projects = 1;",
    'const id = "project-list-item";',
  ])
    expect({ source, lines: lines(source) }).toEqual({ source, lines: [] });
});

test("skips tests and the files with a reason, and reports a reason that is not needed any more", () => {
  const workspace = mkdtempSync(join(tmpdir(), "retired-projects-"));
  try {
    const query = "sql`SELECT * FROM ai.projects`;";
    const write = (path: string, source: string) => {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), source);
    };
    for (const path of [
      "packages/a/new.ts",
      "packages/a/old.test.ts",
      "packages/a/old.test-fixture.ts",
      "apps/a/migrate.ts",
      "scripts/new.ts",
    ])
      write(path, query);
    write("skills/a/SKILL.md", "Read ai.projects.");
    write("apps/a/docs/upgrade.md", "ai.projects stays.");
    write("apps/a/clean.ts", "const a = 1;");
    const found = checkRetiredProjects(workspace, { "apps/a/migrate.ts": "creates them", "apps/a/clean.ts": "read them" });
    expect(found.map((finding) => finding.file?.slice(workspace.length + 1)).sort()).toEqual([
      "apps/a/clean.ts",
      "packages/a/new.ts",
      "scripts/new.ts",
      "skills/a/SKILL.md",
    ]);
    expect(found.find((finding) => finding.file?.endsWith("new.ts"))?.message).toContain("ALLOWED in scripts/checks/retired-projects.ts");
  } finally {
    rmSync(workspace, { recursive: true });
  }
});

test("the repository has no reader of the Projects", async () => {
  expect(await rule.run({ workspaceRoot: join(import.meta.dir, "../.."), fix: false, flags: new Set() })).toEqual([]);
});
