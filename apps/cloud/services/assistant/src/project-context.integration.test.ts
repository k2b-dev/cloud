import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiProjects, migrateCloudAi } from "@k2b/cloud/ai";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { testIdentity } from "./chat-code/test-identity";
import { loadAssistantProjectContextSnapshot } from "./project-context";

suiteFor("database", "valkey")("Project context", () => {
  test("the overview shares one grant across knowledge, files, references and skills", async () => {
    await migrateCloudAi();
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
      VALUES (${`assistant-overview-${crypto.randomUUID()}`},'local','user','Project reader') RETURNING id`;
    const identity = { ...testIdentity(user!.id), credentialKind: "session" as const, scopes: [] };
    const project = await aiProjects.create({ subject: identity, name: "Overview" });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(await loadAssistantProjectContextSnapshot(identity, project.shortId)).toMatchObject({
          projectId: project.shortId,
          knowledge: [],
          files: [],
          references: [],
          skills: { items: [] },
        });
      });
      // An unavailable app registry can also write a warning to the log.
      expect(statements.filter((statement) => !statement.startsWith("INSERT INTO logging.entries"))).toHaveLength(6);
      expect(statements.filter((statement) => statement.includes("GREATEST(s.at_least"))).toHaveLength(1);
      expect(
        await loadAssistantProjectContextSnapshot(
          { ...testIdentity(crypto.randomUUID()), credentialKind: "session", scopes: [] },
          project.shortId,
        ),
      ).toBeNull();
    } finally {
      await meter.close();
      await aiProjects.admin.delete(project.id);
      await sql`DELETE FROM auth.users WHERE id=${user!.id}::uuid`;
    }
  });
});
