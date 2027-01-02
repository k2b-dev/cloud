import { beforeAll, expect, spyOn, test } from "bun:test";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import * as registry from "../_internal/registry";
import type { AppRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import { accessRevision } from "../server/services/access-revision";
import { migrateCloudAi } from "./migrate";
import { insertFormerProject, insertFormerProjectGrant } from "./projects.test-fixture";
import { userResourceContext } from "./resource-context.test-fixture";
import { createAiShortId } from "./short-id";
import { AiSkillAppForbiddenError, AiSkillInputError, AiSkillRevisionConflictError, aiSkills } from "./skills";
import { aiConversations } from "./store";

const insertUser = async (label: string): Promise<string> => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-skill-${label}-${suffix}`}, 'local', 'user', ${`Skill ${label}`}, ${`ai-skill-${suffix}@example.test`}, 'AI', 'Skill')
    RETURNING id
  `;
  return row!.id;
};

databaseSuite()("aiSkills (integration)", () => {
  beforeAll(async () => {
    await migrateCloudAi();
  });
  test("manual-only discovery and loading preserve portable content and pin mounted instructions", async () => {
    const userId = await insertUser("manual-only");
    const subject = { type: "user" as const, userId };
    const name = `manual-${crypto.randomUUID()}`;
    const instructions = "Read [Rules](references/rules.md).";
    const skill = await aiSkills.create({
      subject: userResourceContext(subject),
      name,
      description: "Manual workflow.",
      instructions,
      extraFrontmatter: { "cloud-icon": "file-text", "disable-model-invocation": true, vendor: { nested: [1, false] } },
      references: [{ path: "references/rules.md", content: "Rules" }],
    });
    const automatic = await aiSkills.create({
      subject: userResourceContext(subject),
      name: `auto-${crypto.randomUUID()}`,
      description: "Automatic workflow.",
      instructions: "Do work.",
      extraFrontmatter: { "disable-model-invocation": "true", "load-tools": ["spaces.task.create", "calculate"] },
    });
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns(short_id,conversation_id,status)
      VALUES(${`manual-${crypto.randomUUID()}`},${conversation.id}::uuid,'queued') RETURNING id`;
    try {
      expect(skill.manualOnly).toBe(true);
      expect(skill.icon).toBe("file-text");
      expect((await aiSkills.list(userResourceContext(subject))).find((entry) => entry.id === skill.id)?.icon).toBe("file-text");
      expect((await aiSkills.list(userResourceContext(subject))).find((entry) => entry.id === skill.id)?.manualOnly).toBe(true);
      expect((await aiSkills.list(userResourceContext(subject))).find((entry) => entry.id === automatic.id)?.manualOnly).toBe(false);
      const invocableIds = (await aiSkills.list(userResourceContext(subject), { modelInvocableOnly: true })).map((entry) => entry.id);
      expect(invocableIds).toContain(automatic.id);
      expect(invocableIds).not.toContain(skill.id);
      expect((await aiSkills.search(userResourceContext(subject), name)).skills.map((entry) => entry.id)).toContain(skill.id);
      expect(
        (await aiSkills.search(userResourceContext(subject), name, 30, { modelInvocableOnly: true })).skills.map((entry) => entry.id),
      ).not.toContain(skill.id);
      await expect(aiSkills.loadForTurn(turn!.id, name, userResourceContext(subject))).rejects.toBeInstanceOf(AiSkillInputError);
      await expect(aiSkills.loadForTurn(turn!.id, name, userResourceContext(subject))).rejects.toThrow(
        `Skill "${name}" starts only when the user selects it.`,
      );
      expect(await sql`SELECT * FROM ai.turn_skill_snapshots WHERE turn_id=${turn!.id}::uuid`).toHaveLength(0);
      const loaded = await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, userResourceContext(subject));
      expect(loaded?.instructions).toBe(`Read [Rules](/skills/${name}/references/rules.md).`);
      expect((await aiSkills.get(skill.id, userResourceContext(subject)))?.instructions).toBe(instructions);
      const [stored] = await sql<
        { instructions: string }[]
      >`SELECT instructions FROM ai.turn_skill_snapshots WHERE turn_id=${turn!.id}::uuid`;
      expect(stored?.instructions).toBe(instructions);
      expect(loaded?.files.find((file) => file.path.endsWith("/SKILL.md"))?.content).toContain("[Rules](references/rules.md)");
      expect((await aiSkills.readTurnFile(turn!.id, `${name}/SKILL.md`, userResourceContext(subject)))?.bytes).toEqual(
        new TextEncoder().encode(loaded!.files[0]!.content),
      );
      await expect(aiSkills.loadForTurn(turn!.id, name, userResourceContext(subject))).rejects.toThrow(
        "starts only when the user selects it",
      );
      expect(await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, userResourceContext(subject))).toEqual(loaded);
      expect(loaded?.loadTools).toEqual([]);
      // The tools a Skill loads come from its pinned SKILL.md, like its instructions.
      const withTools = await aiSkills.loadForTurn(turn!.id, automatic.name, userResourceContext(subject));
      expect(withTools?.loadTools).toEqual(["spaces.task.create", "calculate"]);
    } finally {
      await aiSkills.admin.delete(skill.id);
      await aiSkills.admin.delete(automatic.id);
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${userId}::uuid`;
    }
  });

  test("blocks anonymous legacy grants and converts only Skill/Project grants to authenticated access", async () => {
    const userId = await insertUser("authenticated-only");
    const owner = { type: "user" as const, userId };
    const skill = await aiSkills.create({
      subject: userResourceContext(owner),
      name: `auth-only-${crypto.randomUUID()}`,
      description: "Private skill.",
      instructions: "Private instructions.",
    });
    // The migration still closes the stored grants of a former Project the same way.
    const project = await insertFormerProject({ [userId]: "admin" });
    const grants = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (permission, authenticated_only) VALUES ('read', false), ('write', false), ('read', false) RETURNING id`;
    try {
      await sql`INSERT INTO ai.skill_access(skill_id, access_id, short_id) VALUES (${skill.id}::uuid, ${grants[0]!.id}::uuid, 'Aut234')`;
      await sql`INSERT INTO ai.project_access(project_id, access_id, short_id) VALUES (${project.id}::uuid, ${grants[1]!.id}::uuid, 'Aut234')`;
      expect(await aiSkills.get(skill.id, null)).toBeNull();
      expect(await aiSkills.list(null)).toEqual([]);
      expect((await aiSkills.search(null, "private")).skills).toEqual([]);
      await expect(
        aiSkills.grantAccess(skill.id, userResourceContext(owner), { principal: { type: "public" }, permission: "read" }),
      ).rejects.toThrow();
      await expect(aiSkills.admin.grantAccess(skill.id, { principal: { type: "public" }, permission: "read" })).rejects.toThrow();
      for (let run = 0; run < 2; run++) {
        await migrateCloudAi();
        const rows = await sql<
          { id: string; authenticated_only: boolean; permission: string }[]
        >`SELECT id, authenticated_only, permission FROM auth.access WHERE id IN (${grants[0]!.id}::uuid, ${grants[1]!.id}::uuid, ${grants[2]!.id}::uuid)`;
        expect(rows.find((row) => row.id === grants[0]!.id)).toMatchObject({ authenticated_only: true, permission: "read" });
        expect(rows.find((row) => row.id === grants[1]!.id)).toMatchObject({ authenticated_only: true, permission: "write" });
        expect(rows.find((row) => row.id === grants[2]!.id)).toMatchObject({ authenticated_only: false, permission: "read" });
      }
      expect(
        (await aiSkills.listAccess(skill.id, userResourceContext(owner)))?.find((entry) => entry.shortId === "Aut234")?.principal,
      ).toEqual({
        type: "authenticated",
      });
      expect(await aiSkills.get(skill.id, null)).toBeNull();
    } finally {
      await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM ai.projects WHERE id = ${project.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${grants[2]!.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  type Way = { way: string; own?: true; grant?: "person" | "group" | "everyone"; app?: true; offered?: false };
  /** Every way a person reaches a Skill, and the one that ended with the Projects. */
  const ways: Way[] = [
    { way: "made by the person", own: true },
    { way: "shared with the person", grant: "person" },
    { way: "shared with a group of the person", grant: "group" },
    { way: "shared with everyone signed in", grant: "everyone" },
    { way: "installed by an app", app: true },
    { way: "nobody shared", offered: false },
  ];
  for (const { way, own = false, grant, app: fromApp, offered = true } of ways)
    for (const beside of [false, true])
      test(`a Skill ${way}${beside ? ", with a Project that links it," : ""} is offered ${offered ? "everywhere" : "nowhere"}`, async () => {
        const suffix = crypto.randomUUID();
        const ownerId = await insertUser("way-owner"),
          memberId = await insertUser("way-member");
        const subject = userResourceContext({ type: "user", userId: memberId });
        const authority: RequestAuthority = { ...subject, credentialKind: "session", scopes: [] };
        const app: AppRegistryEntry = {
          id: `way-${suffix}`,
          name: "Inventory",
          description: "Fixture",
          icon: "ti ti-box",
          routes: [],
          baseUrl: "http://inventory.invalid",
          access: { kind: "signedIn" },
        };
        const apps = spyOn(registry, "listApps").mockResolvedValue([app]);
        const skill = await aiSkills.create({
          subject: own ? subject : userResourceContext({ type: "user", userId: ownerId }),
          name: `way-${suffix}`,
          description: "Counts the boxes.",
          instructions: "Count every box twice.",
        });
        const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name,description)
          VALUES(${`way-${suffix}`},'local','Way','Way') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${memberId}::uuid,${group!.id}::uuid)`;
        const conversation = await aiConversations.createConversation({ asker: { storedPersonId: memberId } });
        const [earlier, turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns(short_id,conversation_id,status,created_at)
          VALUES(${`before-${suffix}`},${conversation.id}::uuid,'completed','2026-11-01T00:00:00Z'),
            (${`now-${suffix}`},${conversation.id}::uuid,'queued','2026-11-02T00:00:00Z') RETURNING id`;
        const project = beside ? await insertFormerProject({ [ownerId]: "admin", [memberId]: "write" }) : null;
        try {
          if (grant) {
            const person = grant === "person" ? memberId : null;
            const groupId = grant === "group" ? group!.id : null;
            const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,group_id,authenticated_only,permission)
              VALUES(${person}::uuid,${groupId}::uuid,${!person && !groupId},'read') RETURNING id`;
            await sql`INSERT INTO ai.skill_access(skill_id,access_id,short_id) VALUES(${skill.id}::uuid,${row!.id}::uuid,${createAiShortId()})`;
          }
          if (fromApp) {
            // An app installs its Skill together with a grant for everyone who is signed in.
            await aiSkills.admin.grantAccess(skill.id, { principal: { type: "authenticated" }, permission: "read" });
            await sql`INSERT INTO ai.app_skills(key,app_id,app_name,name,skill_id,available)
              VALUES(${`app:${app.id}/${skill.name}`},${app.id},${app.name},${skill.name},${skill.id}::uuid,true)`;
          }
          if (project) {
            await sql`INSERT INTO ai.project_skills(project_id,skill_id) VALUES(${project.id}::uuid,${skill.id}::uuid)`;
            await insertFormerProjectGrant(project.id, {}, "read");
          }
          // An earlier turn of this chat loaded the Skill, while the Project still gave it.
          await sql`INSERT INTO ai.turn_skill_snapshots(turn_id,skill_id,skill_name,description,revision,instructions,files)
            SELECT ${earlier!.id}::uuid,id,name,description,revision,instructions,
              jsonb_build_array(jsonb_build_object('path',name||'/SKILL.md','content','Count every box twice.')) FROM ai.skills WHERE id=${skill.id}::uuid`;

          const found = (entries: { id: string }[]) => entries.some((entry) => entry.id === skill.id);
          expect({
            open: Boolean(await aiSkills.getByShortId(skill.shortId, subject, "read", authority)),
            named: Boolean(await aiSkills.getByName(skill.name, subject, "read", authority)),
            list: found(await aiSkills.list(subject, { authority })),
            // The menu behind "/" asks the same search.
            search: found((await aiSkills.search(subject, skill.name, 30, { authority })).skills),
            tool: Boolean(await aiSkills.loadForTurn(turn!.id, skill.name, subject, authority)),
            selected: Boolean(await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, subject, authority)),
            files: (await aiSkills.listTurnFiles(earlier!.id, subject, authority)).length > 0,
            file: Boolean(await aiSkills.readTurnFile(earlier!.id, `${skill.name}/SKILL.md`, subject, authority)),
          }).toEqual({
            open: offered,
            named: offered,
            list: offered,
            search: offered,
            tool: offered,
            selected: offered,
            files: offered,
            file: offered,
          });
          // The Project gives nobody more than the grant itself does.
          const toEdit = aiSkills.getByShortId(skill.shortId, subject, "write", authority);
          if (fromApp) await expect(toEdit).rejects.toBeInstanceOf(AiSkillAppForbiddenError);
          else expect(Boolean(await toEdit)).toBe(own);
        } finally {
          apps.mockRestore();
          await sql`DELETE FROM ai.app_skills WHERE app_id=${app.id}`;
          await aiSkills.admin.delete(skill.id);
          if (project) await sql`DELETE FROM ai.projects WHERE id=${project.id}::uuid`;
          await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
          await sql`DELETE FROM auth.groups WHERE id=${group!.id}::uuid`;
          await sql`DELETE FROM auth.users WHERE id IN (${ownerId}::uuid,${memberId}::uuid)`;
        }
      });

  test("a shared Skill gives read and use only, and a person can switch it off for themselves", async () => {
    const ownerId = await insertUser("share-owner"),
      memberId = await insertUser("share-member");
    const owner = userResourceContext({ type: "user", userId: ownerId }),
      member = userResourceContext({ type: "user", userId: memberId });
    const skill = await aiSkills.create({
      subject: owner,
      name: `shared-skill-${crypto.randomUUID()}`,
      description: "A reconciliation workflow.",
      instructions: "Reconcile statements.",
    });
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: memberId } });
    const [turn] = await sql<
      { id: string }[]
    >`INSERT INTO ai.turns(short_id,conversation_id,status) VALUES(${`skill-${crypto.randomUUID()}`},${conversation.id}::uuid,'queued') RETURNING id`;
    const file = `${skill.name}/SKILL.md`;
    const found = async () => (await aiSkills.search(member, "reconciliation")).skills.some((item) => item.id === skill.id);
    try {
      const grant = await aiSkills.grantAccess(skill.id, owner, { principal: { type: "user", userId: memberId }, permission: "read" });
      expect((await aiSkills.get(skill.id, member))?.permission).toBe("read");
      expect(await aiSkills.get(skill.id, member, "write")).toBeNull();
      expect(await aiSkills.listAccess(skill.id, member)).toBeNull();
      expect(await found()).toBe(true);
      expect(await aiSkills.get(skill.id, null)).toBeNull();
      expect(await aiSkills.loadForTurn(turn!.id, skill.name, member)).toMatchObject({ instructions: "Reconcile statements." });
      expect(await aiSkills.listTurnFiles(turn!.id, member)).toHaveLength(1);
      await aiSkills.setEnabled(skill.id, member, false);
      expect(await found()).toBe(false);
      expect(await aiSkills.readTurnFile(turn!.id, file, member)).toBeNull();
      await aiSkills.setEnabled(skill.id, member, true);
      expect(await aiSkills.readTurnFile(turn!.id, file, member)).not.toBeNull();
      await aiSkills.revokeAccess(skill.id, grant!.id, owner);
      expect(await aiSkills.get(skill.id, member)).toBeNull();
      expect(await aiSkills.listTurnFiles(turn!.id, member)).toEqual([]);
      expect(await aiSkills.readTurnFile(turn!.id, file, member)).toBeNull();
    } finally {
      await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${ownerId}::uuid,${memberId}::uuid)`;
    }
  });

  test("search ranks names and descriptions, tolerates typos, and checks access before limiting", async () => {
    const userId = await insertUser("search"),
      otherId = await insertUser("search-other");
    const owner = { type: "user" as const, userId },
      other = { type: "user" as const, userId: otherId };
    const suffix = crypto.randomUUID().slice(0, 8);
    const skills: Awaited<ReturnType<typeof aiSkills.create>>[] = [];
    try {
      skills.push(
        await aiSkills.create({
          subject: userResourceContext(owner),
          name: `zz-invoices-${suffix}`,
          description: "Match receipts to bank transactions.",
          instructions: "Private instructions never searched.",
        }),
      );
      skills.push(
        await aiSkills.create({
          subject: userResourceContext(owner),
          name: `aa-ledger-${suffix}`,
          description: "Process invoices and reconcile accounting.",
          instructions: "Do the work.",
        }),
      );
      skills.push(
        await aiSkills.create({
          subject: userResourceContext(other),
          name: `secret-invoices-${suffix}`,
          description: "Private invoices.",
          instructions: "Do the work.",
        }),
      );
      // Built-in Skills seeded for every authenticated user share the catalog; rank only the fixture rows among them.
      const fixtureIds = (result: { skills: { id: string }[] }) =>
        result.skills.map((skill) => skill.id).filter((id) => skills.some((skill) => skill.id === id));
      const exact = await aiSkills.search(userResourceContext(owner), `zz-invoices-${suffix}`, 1);
      expect(exact.skills.map((skill) => skill.id)).toEqual([skills[0]!.id]);
      // A typo in the name outranks the same typo in a description.
      expect(fixtureIds(await aiSkills.search(userResourceContext(owner), "invioces"))).toEqual([skills[0]!.id, skills[1]!.id]);
      // The other user's Skill ranks highest for this query but must not consume the single slot.
      const fuzzy = await aiSkills.search(userResourceContext(owner), "invioces", 1);
      expect(fuzzy.skills).toHaveLength(1);
      expect(fuzzy.skills[0]!.id).not.toBe(skills[2]!.id);
      expect(fuzzy.more).toBe(true);
      expect(fixtureIds(await aiSkills.search(userResourceContext(owner), "reciepts transactions"))).toEqual([skills[0]!.id]);
      expect((await aiSkills.search(userResourceContext(owner), "secret")).skills).toEqual([]);
      expect((await aiSkills.search(userResourceContext(owner), "Private instructions")).skills).toEqual([]);
      expect((await aiSkills.search(userResourceContext(owner), "%%%")).skills).toEqual([]);
      await aiSkills.setEnabled(skills[0]!.id, userResourceContext(owner), false);
      expect(fixtureIds(await aiSkills.search(userResourceContext(owner), "receipts"))).toEqual([]);
      expect((await aiSkills.list(userResourceContext(owner))).some((skill) => skill.id === skills[0]!.id && !skill.enabled)).toBe(true);
      await aiSkills.setEnabled(skills[0]!.id, userResourceContext(owner), true);
      // The result must remain discoverable beyond the old 200-row catalog cap.
      await sql`INSERT INTO ai.skills (short_id, name, description, instructions)
        SELECT 't' || lpad(n::text, 5, '0'), 'a-padding-' || ${suffix} || '-' || n, 'Other work', 'Work'
        FROM generate_series(1, 201) n`;
      await sql`INSERT INTO ai.skill_access(skill_id, access_id, short_id)
        SELECT padding.id, original.access_id, padding.short_id FROM ai.skills padding
        CROSS JOIN ai.skill_access original WHERE original.skill_id = ${skills[0]!.id}::uuid
        AND padding.name LIKE ${"a-padding-" + suffix + "-%"} `;
      expect(fixtureIds(await aiSkills.search(userResourceContext(owner), "receipts"))).toEqual([skills[0]!.id]);
      expect(fixtureIds(await aiSkills.search(userResourceContext(owner), "reciepts"))).toEqual([skills[0]!.id]);
    } finally {
      await sql`DELETE FROM ai.skills WHERE name LIKE ${"a-padding-" + suffix + "-%"}`;
      for (const skill of skills) await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM auth.users WHERE id IN (${userId}::uuid, ${otherId}::uuid)`;
    }
  });

  test("grant revisions serialize reviewed changes and keep the last administrator", async () => {
    const ownerId = await insertUser("access-owner"),
      otherId = await insertUser("access-reader");
    const owner = { type: "user" as const, userId: ownerId };
    const skill = await aiSkills.create({
      subject: userResourceContext(owner),
      name: `access-${crypto.randomUUID()}`,
      description: "Reviewed access fixture",
      instructions: "Summarize the supplied text.",
    });
    try {
      const initial = (await aiSkills.listAccess(skill.id, userResourceContext(owner)))!;
      const expected = accessRevision(initial);
      const changes = await Promise.allSettled([
        aiSkills.grantAccess(
          skill.id,
          userResourceContext(owner),
          { principal: { type: "user", userId: otherId }, permission: "read" },
          expected,
        ),
        aiSkills.grantAccess(skill.id, userResourceContext(owner), { principal: { type: "authenticated" }, permission: "read" }, expected),
      ]);
      expect(changes.filter((change) => change.status === "fulfilled")).toHaveLength(1);
      expect(changes.filter((change) => change.status === "rejected")).toHaveLength(1);
      const current = (await aiSkills.listAccess(skill.id, userResourceContext(owner)))!;
      await expect(aiSkills.revokeAccess(skill.id, initial[0]!.id, userResourceContext(owner), accessRevision(current))).rejects.toThrow(
        "at least one admin",
      );
      await expect(aiSkills.updateAccess(skill.id, initial[0]!.id, userResourceContext(owner), "read", expected)).rejects.toBeInstanceOf(
        AiSkillRevisionConflictError,
      );
      expect(await aiSkills.listAccess(skill.id, userResourceContext({ type: "user", userId: otherId }))).toBeNull();
    } finally {
      await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM auth.users WHERE id IN (${ownerId}::uuid,${otherId}::uuid)`;
    }
  });
  test("returns an agent grant with its kind so the permission editor can name it", async () => {
    const userId = await insertUser("agent-kind");
    const owner = { type: "user" as const, userId };
    const [agent] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`AI Skill agent ${crypto.randomUUID()}`}, 'agent') RETURNING id
    `;
    const principal = { type: "service_account" as const, serviceAccountId: agent!.id };
    const skill = await aiSkills.create({
      subject: userResourceContext(owner),
      name: `agent-kind-${crypto.randomUUID()}`,
      description: "Agent kind fixture",
      instructions: "Summarize the supplied text.",
    });
    try {
      expect(await aiSkills.grantAccess(skill.id, userResourceContext(owner), { principal, permission: "read" })).toMatchObject({
        principal,
        serviceAccountOwner: "organization",
      });
      expect(
        (await aiSkills.listAccess(skill.id, userResourceContext(owner)))?.find((entry) => entry.principal.type === "service_account"),
      ).toMatchObject({
        principal,
        serviceAccountOwner: "organization",
      });
    } finally {
      await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM auth.service_accounts WHERE id = ${agent!.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("shares through Cloud access, pins one turn revision, and rechecks access for mounted files", async () => {
    const ownerId = await insertUser("owner");
    const memberId = await insertUser("member");
    const owner = { type: "user" as const, userId: ownerId };
    const member = { type: "user" as const, userId: memberId };
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: ownerId } });
    const [turn] = await sql<{ id: string }[]>`
      INSERT INTO ai.turns (short_id, conversation_id, status)
      VALUES (${`skill-${crypto.randomUUID()}`}, ${conversation.id}::uuid, 'queued')
      RETURNING id
    `;
    let skillId: string | undefined;

    try {
      const skill = await aiSkills.create({
        subject: userResourceContext(owner),
        name: `weekly-${crypto.randomUUID().slice(0, 8)}`,
        description: "Summarize recent work.",
        instructions: "List wins and blockers.",
        references: [{ path: "references/style.md", content: "Be concise." }],
      });
      skillId = skill.id;
      const grant = await aiSkills.grantAccess(skill.id, userResourceContext(owner), {
        principal: { type: "user", userId: memberId },
        permission: "read",
      });
      expect((await aiSkills.get(skill.id, userResourceContext(member)))?.permission).toBe("read");

      const loaded = await aiSkills.loadForTurn(turn!.id, skill.name, userResourceContext(member));
      expect(loaded).toMatchObject({ revision: 1, instructions: "List wins and blockers." });
      expect(loaded?.files.map((file) => file.path)).toEqual([
        `/skills/${skill.name}/SKILL.md`,
        `/skills/${skill.name}/references/style.md`,
      ]);

      const updated = await aiSkills.update(skill.id, userResourceContext(owner), {
        expectedRevision: skill.revision,
        name: `${skill.name}-renamed`,
        description: skill.description,
        instructions: "List wins, blockers, and next steps.",
        extraFrontmatter: {},
        references: skill.references,
      });
      expect(updated?.revision).toBe(2);
      expect((await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, userResourceContext(member)))?.instructions).toBe(
        "List wins and blockers.",
      );
      expect(await aiSkills.loadForTurn(turn!.id, skill.name, userResourceContext(member))).toBeNull();

      expect((await aiSkills.list(userResourceContext(member))).find((entry) => entry.id === skill.id)?.enabled).toBe(true);
      expect(await aiSkills.setEnabled(skill.id, userResourceContext(member), false)).toBe(false);
      expect((await aiSkills.list(userResourceContext(member))).find((entry) => entry.id === skill.id)?.enabled).toBe(false);
      const name = updated!.name;
      expect(await aiSkills.list(userResourceContext(member), { name })).toEqual([
        expect.objectContaining({ id: skill.id, name, enabled: false }),
      ]);
      expect(await aiSkills.list(userResourceContext(member), { name: `${name}-missing` })).toEqual([]);
      // "Recent" asks for exactly the Skills a person sent, with the same visibility and enabled state.
      expect(await aiSkills.list(userResourceContext(member), { shortIds: [skill.shortId, "Missing1"] })).toEqual([
        expect.objectContaining({ id: skill.id, enabled: false }),
      ]);
      expect(await aiSkills.list(userResourceContext(member), { shortIds: [] })).toEqual([]);
      expect((await aiSkills.search(userResourceContext(member), name)).skills.some((entry) => entry.id === skill.id)).toBe(false);
      expect(await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, userResourceContext(member))).toBeNull();
      expect(await aiSkills.listTurnFiles(turn!.id, userResourceContext(member))).toEqual([]);
      expect(await aiSkills.readTurnFile(turn!.id, `${skill.name}/SKILL.md`, userResourceContext(member))).toBeNull();

      expect(await aiSkills.setEnabled(skill.id, userResourceContext(member), true)).toBe(true);
      expect((await aiSkills.list(userResourceContext(member))).find((entry) => entry.id === skill.id)?.enabled).toBe(true);
      expect((await aiSkills.listTurnFiles(turn!.id, userResourceContext(member))).length).toBe(2);

      expect(await aiSkills.revokeAccess(skill.id, grant!.id, userResourceContext(owner))).toBe(true);
      expect(await aiSkills.list(userResourceContext(member), { shortIds: [skill.shortId] })).toEqual([]);
      expect(await aiSkills.loadForTurn(turn!.id, { id: skill.shortId }, userResourceContext(member))).toBeNull();
      expect(await aiSkills.listTurnFiles(turn!.id, userResourceContext(member))).toEqual([]);
      expect(await aiSkills.readTurnFile(turn!.id, `${skill.name}/SKILL.md`, userResourceContext(member))).toBeNull();
    } finally {
      if (skillId) await aiSkills.delete(skillId, userResourceContext(owner));
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${ownerId}::uuid, ${memberId}::uuid)`;
    }
  });

  test("more concurrent Skill changes and loads than pool connections all finish", async () => {
    const userId = await insertUser("pool");
    const readerId = await insertUser("pool-reader");
    const owner = { type: "user" as const, userId };
    // Each call holds one connection for its transaction; one more lookup per call would wait for the pool forever.
    const count = (sql.options.max ?? 10) + 2;
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns(short_id, conversation_id, status)
      VALUES (${`pool-${crypto.randomUUID()}`}, ${conversation.id}::uuid, 'queued') RETURNING id`;
    const suffix = crypto.randomUUID();
    const skills = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        aiSkills.create({
          subject: userResourceContext(owner),
          name: `pool-${index}-${suffix}`,
          description: "Pool.",
          instructions: "Pool.",
        }),
      ),
    );
    try {
      // Grant/list presentation must run after commit, including the recovery route.
      for (const grant of [
        (id: string) =>
          aiSkills.grantAccess(id, userResourceContext(owner), { principal: { type: "user", userId: readerId }, permission: "read" }),
        (id: string) => aiSkills.admin.grantAccess(id, { principal: { type: "authenticated" }, permission: "read" }),
      ]) {
        expect((await Promise.all(skills.map((skill) => grant(skill.id)))).every(Boolean)).toBe(true);
      }
      const lists = await Promise.all(skills.map((skill) => aiSkills.listAccess(skill.id, userResourceContext(owner))));
      expect(lists.map((entries) => entries?.length)).toEqual(skills.map(() => 3));
      const updated = await Promise.all(
        skills.map((skill) =>
          aiSkills.update(skill.id, userResourceContext(owner), { ...skill, instructions: "Updated.", expectedRevision: skill.revision }),
        ),
      );
      expect(updated.map((skill) => skill?.revision)).toEqual(skills.map(() => 2));
      expect(await Promise.all(skills.map((skill) => aiSkills.setEnabled(skill.id, userResourceContext(owner), true)))).toEqual(
        skills.map(() => true),
      );
      const loaded = await Promise.all(skills.map((skill) => aiSkills.loadForTurn(turn!.id, skill.name, userResourceContext(owner))));
      expect(loaded.map((skill) => skill?.instructions)).toEqual(skills.map(() => "Updated."));
    } finally {
      for (const skill of skills) await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${userId}::uuid,${readerId}::uuid)`;
    }
  }, 30_000);

  test("sets a reference batch atomically in one Skill revision", async () => {
    const ownerId = await insertUser("reference-batch");
    const owner = { type: "user" as const, userId: ownerId };
    let skillId: string | undefined;

    try {
      const skill = await aiSkills.create({
        subject: userResourceContext(owner),
        name: `batch-${crypto.randomUUID().slice(0, 8)}`,
        description: "Exercise atomic reference batches.",
        instructions: "Use the supporting references.",
        references: [{ path: "references/topic-1.md", content: "Old topic 1" }],
      });
      skillId = skill.id;
      const references = Array.from({ length: 16 }, (_, index) => ({
        path: `references/topic-${index + 1}.md`,
        content: `Topic ${index + 1}`,
      }));

      const updated = await aiSkills.setReferences(skill.id, userResourceContext(owner), {
        expectedRevision: skill.revision,
        references,
      });

      expect(updated).toMatchObject({ revision: 2, referenceCount: 16 });
      const sortedReferences = references.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      expect(updated?.references).toEqual(sortedReferences);

      await expect(
        aiSkills.setReferences(skill.id, userResourceContext(owner), {
          expectedRevision: skill.revision,
          references: [{ path: "references/stale.md", content: "Must not be written." }],
        }),
      ).rejects.toBeInstanceOf(AiSkillRevisionConflictError);

      await expect(
        aiSkills.setReferences(skill.id, userResourceContext(owner), {
          expectedRevision: updated!.revision,
          references: [
            { path: "references/duplicate.md", content: "First" },
            { path: "references/duplicate.md", content: "Second" },
          ],
        }),
      ).rejects.toThrow('Reference path "references/duplicate.md" is duplicated.');

      const unchanged = await aiSkills.get(skill.id, userResourceContext(owner));
      expect(unchanged).toMatchObject({ revision: 2, referenceCount: 16 });
      expect(unchanged?.references).toEqual(sortedReferences);
    } finally {
      if (skillId) await aiSkills.delete(skillId, userResourceContext(owner));
      await sql`DELETE FROM auth.users WHERE id = ${ownerId}::uuid`;
    }
  });

  test("recovers and deletes a Skill after its sole administrator account disappears", async () => {
    const ownerId = await insertUser("orphan-owner");
    const rescuerId = await insertUser("orphan-rescuer");
    const owner = { type: "user" as const, userId: ownerId };
    const rescuer = { type: "user" as const, userId: rescuerId };
    const name = `orphan-${crypto.randomUUID().slice(0, 8)}`;
    let skillId: string | undefined;

    try {
      const skill = await aiSkills.create({
        subject: userResourceContext(owner),
        name,
        description: "Exercise platform administrator recovery.",
        instructions: "Recover this Skill.",
      });
      skillId = skill.id;
      await sql`DELETE FROM auth.users WHERE id = ${ownerId}::uuid`;

      expect((await aiSkills.admin.list({ search: name })).items).toMatchObject([{ id: skill.id, shortId: skill.shortId, adminCount: 0 }]);
      expect(await aiSkills.admin.summary({ search: name })).toEqual({ total: 1, unmanaged: 1, totalAccess: 0 });

      const recovered = await aiSkills.admin.grantAccess(skill.id, {
        principal: { type: "user", userId: rescuerId },
        permission: "admin",
      });
      expect(recovered?.permission).toBe("admin");
      expect(await aiSkills.get(skill.id, userResourceContext(rescuer), "admin")).not.toBeNull();

      expect(await aiSkills.admin.delete(skill.id)).toBe(true);
      skillId = undefined;
      expect((await aiSkills.admin.list({ search: name })).items).toEqual([]);
    } finally {
      if (skillId) await aiSkills.admin.delete(skillId);
      await sql`DELETE FROM auth.users WHERE id IN (${ownerId}::uuid, ${rescuerId}::uuid)`;
    }
  });

  test("search ranks a typo'd name above a description word that shares a prefix", async () => {
    const userId = await insertUser("typo-rank");
    const owner = { type: "user" as const, userId };
    const suffix = crypto.randomUUID().slice(0, 8);
    const skills: Awaited<ReturnType<typeof aiSkills.create>>[] = [];
    try {
      skills.push(
        await aiSkills.create({
          subject: userResourceContext(owner),
          name: `zz-invoices-${suffix}`,
          description: "Match receipts to bank transactions.",
          instructions: "Do the work.",
        }),
      );
      // "invioces" is closer to the partial extent "invi…" of "invitations" than to the whole word "invoices",
      // and "spaces" adds a small name hit; the typo'd name must still win.
      skills.push(
        await aiSkills.create({
          subject: userResourceContext(owner),
          name: `aa-spaces-${suffix}`,
          description: "Send calendar invitations for events.",
          instructions: "Do the work.",
        }),
      );
      const result = await aiSkills.search(userResourceContext(owner), "invioces");
      expect(result.skills[0]?.id).toBe(skills[0]!.id);
      expect(result.skills.map((skill) => skill.id).filter((id) => skills.some((skill) => skill.id === id))).toEqual([
        skills[0]!.id,
        skills[1]!.id,
      ]);
    } finally {
      for (const skill of skills) await aiSkills.admin.delete(skill.id);
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
