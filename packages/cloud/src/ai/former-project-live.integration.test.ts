import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { approvals } from "../services/approvals";
import { aiFileStore } from "./files-store";
import { AiInvalidationSchema } from "./live-events";
import { installReleaseLiveUpdates } from "./live-v0.102.test-fixture";
import { migrateCloudAi } from "./migrate";
import { insertFormerProject, insertFormerProjectGrant } from "./projects.test-fixture";
import { aiConversations } from "./store";

// Projects are gone, but their tables stay until their content is converted (#7308). The database is a clone with every
// schema of Cloud; the texts of the newest release make it the database before the update.
databaseSuite()("live updates after Projects", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  const people = {} as Record<"owner" | "member" | "nested", string>;
  const groups = {} as Record<"parent" | "child", string>;

  beforeAll(async () => {
    if (!testInfra.database) return;
    database = await useMigratedDatabase("ai_former_project_live");
    for (const name of ["owner", "member", "nested"] as const) people[name] = await insertPerson(name);
    for (const name of ["parent", "child"] as const) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name,description)
        VALUES(${`former-project-${name}`},'local',${name},${name}) RETURNING id`;
      groups[name] = row!.id;
    }
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groups.parent}::uuid,${groups.child}::uuid)`;
  }, 120_000);
  afterAll(async () => {
    await sql.close();
    await database?.drop();
  });
  beforeEach(async () => {
    await sql`DELETE FROM events.outbox`;
  });

  const insertPerson = async (name: string): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
      VALUES(${`former-project-${name}`},'local','user',${name}) RETURNING id`;
    return row!.id;
  };
  /** A Project that its owner, a group with a nested group, and everybody who is signed in may open. */
  const sharedProject = async () => {
    const project = await insertFormerProject({ [people.owner]: "admin", [people.member]: "write" });
    const group = await insertFormerProjectGrant(project.id, { groupId: groups.parent }, "read");
    const everyone = await insertFormerProjectGrant(project.id, {}, "read");
    return { ...project, group, everyone };
  };
  const chatIn = async (projectId: string | null, ownerUserId = people.owner) => {
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: ownerUserId } });
    if (projectId) await sql`UPDATE ai.conversations SET project_id=${projectId}::uuid WHERE id=${chat.id}::uuid`;
    return chat;
  };
  type Chat = Awaited<ReturnType<typeof chatIn>>;

  /** What waits to be sent about AI data: to whom, and with which content. */
  const updates = async () => {
    const rows = await sql<{ key: string; payload: { d?: unknown } }[]>`SELECT ordering_key AS key, payload FROM events.outbox
      WHERE app_id='core' AND kind='live' AND (payload->'d'->>'type'='ai.invalidated' OR ordering_key LIKE 'ai.conversation%') ORDER BY seq`;
    return rows;
  };
  /** The updates that `run` causes. */
  const updatesOf = async (run: () => Promise<unknown>) => {
    await sql`DELETE FROM events.outbox`;
    await run();
    return updates();
  };
  /** Every change of who may open the Project, and of the groups through which somebody may. */
  const changeRights = async (project: Awaited<ReturnType<typeof sharedProject>>) => {
    for (const permission of ["write", "read"])
      await sql`UPDATE auth.access SET permission=${permission}::auth.permission_level WHERE id=${project.group}::uuid`;
    const extra = await insertFormerProjectGrant(project.id, { userId: people.nested }, "read");
    await sql`DELETE FROM auth.access WHERE id=${extra}::uuid`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${people.nested}::uuid,${groups.child}::uuid)`;
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${people.nested}::uuid`;
    await sql`DELETE FROM auth.group_groups_v2 WHERE child_group_id=${groups.child}::uuid`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groups.parent}::uuid,${groups.child}::uuid)`;
  };

  /** The triggers of the Projects that are installed, as `<table> <trigger>`. */
  const projectTriggers = async () => {
    const rows = await sql<{ name: string }[]>`SELECT t.tgrelid::regclass::text || ' ' || t.tgname AS name
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND p.proname LIKE 'live_project_%' ORDER BY 1`;
    return rows.map((row) => row.name);
  };
  const RELEASE_TRIGGERS = [
    "ai.project_access ai_live_project_access_added",
    "ai.project_access ai_live_project_access_removed",
    "ai.project_files ai_live_project_files_changed",
    "ai.project_knowledge ai_live_project_knowledge_changed",
    "ai.project_resource_refs ai_live_project_resource_refs_changed",
    "ai.project_skills ai_live_project_skills_changed",
    "ai.projects ai_live_projects_changed",
    "ai.projects ai_live_projects_deleted",
    "auth.access ai_live_project_access_deleting",
    "auth.access ai_live_project_access_permission_changed",
    "auth.access ai_live_project_access_permission_changing",
    "auth.group_groups_v2 ai_live_project_group_group_added",
    "auth.group_groups_v2 ai_live_project_group_group_removed",
    "auth.user_groups_v2 ai_live_project_user_group_added",
    "auth.user_groups_v2 ai_live_project_user_group_removed",
  ];

  const projectTables = async () =>
    (
      await sql<{ name: string }[]>`SELECT c.oid::regclass::text AS name FROM pg_class c
        WHERE c.relnamespace='ai'::regnamespace AND c.relkind='r' AND c.relname LIKE 'project%' ORDER BY 1`
    ).map((row) => row.name);
  /** Every row of the Projects with the transaction that wrote it, the Project of every chat, and the rules of these tables. */
  const stored = async () => {
    const tables = await projectTables();
    const rows: Record<string, unknown[]> = {};
    for (const table of tables)
      rows[table] = await sql.unsafe(`SELECT t.xmin::text AS written, to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`);
    const chats = await sql`SELECT id, project_id FROM ai.conversations ORDER BY id`;
    const rules =
      await sql`SELECT conrelid::regclass::text AS "table", conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid::regclass::text = ANY(${`{${tables.join(",")}}`}::text[]) OR confrelid::regclass::text = ANY(${`{${tables.join(",")}}`}::text[])
      UNION ALL SELECT tablename, indexname, indexdef FROM pg_indexes
        WHERE schemaname='ai' AND (tablename LIKE 'project%' OR indexdef ~ '\\mproject_id\\M') ORDER BY 1, 2`;
    return { rows, chats: [...chats], rules: [...rules] };
  };
  /** Installs the database functions of the newest release, as its Core does at every start. */
  const startOlderCore = async () => {
    await installReleaseLiveUpdates();
    expect(await projectTriggers()).toEqual(RELEASE_TRIGGERS);
  };
  const startCurrentCore = async () => {
    const { runCoreSetup } = await import("../../../../apps/cloud/services/core/src/runtime-helpers");
    await runCoreSetup();
  };

  test("the update removes every trigger of the Projects and leaves all their rows, rules and links as they are", async () => {
    const project = await sharedProject();
    const closed = await insertFormerProject();
    const [skill] = await sql<{ id: string }[]>`INSERT INTO ai.skills(short_id,name,description,instructions)
      VALUES('SklFP1','former-project','Counts boxes.','Count them.') RETURNING id`;
    await sql`INSERT INTO ai.project_skills(project_id,skill_id) VALUES(${project.id}::uuid,${skill!.id}::uuid)`;
    for (const id of [project.id, project.id, closed.id, null]) await chatIn(id);
    await startOlderCore();
    const before = await stored();
    expect(Object.keys(before.rows)).toEqual([
      "ai.project_access",
      "ai.project_files",
      "ai.project_knowledge",
      "ai.project_resource_refs",
      "ai.project_skills",
      "ai.projects",
    ]);
    for (const [table, rows] of Object.entries(before.rows)) expect({ table, empty: rows.length === 0 }).toEqual({ table, empty: false });
    expect(before.chats.filter((chat) => chat.project_id !== null)).toHaveLength(3);
    expect(before.rules.map((rule) => rule.name)).toEqual(
      expect.arrayContaining(["conversations_project_id_fkey", "idx_ai_conversations_project_owner_updated"]),
    );

    await startCurrentCore();
    expect(await projectTriggers()).toEqual([]);
    expect(await stored()).toEqual(before);
    // The functions went with their triggers.
    const left = await sql`SELECT proname FROM pg_proc WHERE proname LIKE '%live%project%'`;
    expect([...left]).toEqual([]);
    // The next start changes nothing either.
    await startCurrentCore();
    expect(await stored()).toEqual(before);
  }, 120_000);

  test("no function, trigger, view, rule or policy of the database names a table of the Projects or the Project of a chat", async () => {
    const tables = (await projectTables()).map((name) => name.slice(3)).filter((name) => name !== "projects");
    const named = new RegExp(
      String.raw`\bproject_id\b|\b(?:${tables.join("|")})\b|\bai"?\."?projects\b|\b(?:from|join|into|update|table)\s+projects\b`,
      "i",
    );
    const naming = async () => {
      const texts = await sql<{ name: string; body: string }[]>`
        SELECT 'function ' || p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body
        FROM pg_proc p WHERE p.prokind <> 'a' AND p.pronamespace NOT IN ('pg_catalog'::regnamespace,'information_schema'::regnamespace)
        UNION ALL SELECT 'trigger ' || t.tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE NOT t.tgisinternal
        UNION ALL SELECT 'view ' || c.oid::regclass::text, pg_get_viewdef(c.oid) FROM pg_class c
          WHERE c.relkind IN ('v','m') AND c.relnamespace NOT IN ('pg_catalog'::regnamespace,'information_schema'::regnamespace)
        UNION ALL SELECT 'rule ' || r.rulename, pg_get_ruledef(r.oid) FROM pg_rewrite r JOIN pg_class c ON c.oid=r.ev_class
          WHERE c.relnamespace NOT IN ('pg_catalog'::regnamespace,'information_schema'::regnamespace)
        UNION ALL SELECT 'policy ' || policyname, concat_ws(' ', tablename, qual, with_check) FROM pg_policies
        ORDER BY 1`;
      expect(texts.length).toBeGreaterThan(100);
      return texts.filter((text) => named.test(text.body)).map((text) => text.name);
    };
    expect(await naming()).toEqual([]);
    // The same search finds what the newest release had.
    await startOlderCore();
    expect(await naming()).toEqual(
      expect.arrayContaining([
        "function ai.enqueue_live_for_conversation(uuid,text[])",
        "function ai.enqueue_live_for_project(uuid,text[])",
        "function ai.live_conversation_row_changed()",
        "function ai.live_project_group_membership_changed()",
        "trigger ai_live_projects_changed",
      ]),
    );
    await migrateCloudAi();
    expect(await naming()).toEqual([]);
  }, 60_000);

  /** Ways to change a chat, in the order in which one chat goes through them. */
  const changes: [string, (chat: Chat) => Promise<unknown>][] = [
    ["a new title", (chat) => sql`UPDATE ai.conversations SET title='Standplan' WHERE id=${chat.id}::uuid`],
    [
      "a file",
      (chat) =>
        aiFileStore.write({
          conversationId: chat.id,
          path: "/plan.txt",
          bytes: new TextEncoder().encode("Halle 4"),
          mediaType: "text/plain",
          origin: "user",
        }),
    ],
    [
      "a message",
      (chat) =>
        aiConversations.submitChatTurn({
          conversationId: chat.id,
          modelId: "mock",
          runConfig: { kind: "chat", input: "Wo steht der Stand?" },
          userMessage: { role: "user", content: [{ type: "text", text: "Wo steht der Stand?" }] },
        }),
    ],
    [
      "a question for its owner",
      async (chat) => {
        const turnId = (await aiConversations.getActiveTurn({ conversationId: chat.id }))!.turn.id;
        const request = await approvals.request({
          appId: "mail",
          action: "draft.send",
          requester: { kind: "assistant_turn", appId: "assistant", ref: `${turnId}/send` },
          subjectId: people.owner,
          approverUserId: people.owner,
          assurance: "standard",
          sentence: "Send this draft",
          input: {},
          expiresInMs: 600_000,
        });
        if (!request.ok) throw new Error("Missing approval");
        await aiConversations.savePendingTurnAction({
          approvalId: request.id,
          conversationId: chat.id,
          turnId,
          callId: "send",
          kind: "approval",
          status: "pending",
          name: "mail.draft.send",
          args: {},
          allowAlways: false,
          approvalScope: "draft",
          resolvedEvent: null,
        });
      },
    ],
    [
      "the end of its answer",
      async (chat) => {
        const turnId = (await aiConversations.getActiveTurn({ conversationId: chat.id }))!.turn.id;
        await aiConversations.completeTurn({ conversationId: chat.id, turnId, status: "completed" });
      },
    ],
    ["the archive", (chat) => aiConversations.archiveConversation({ conversationId: chat.id, asker: { storedPersonId: people.owner } })],
    ["the way back", (chat) => aiConversations.restoreConversation({ conversationId: chat.id, asker: { storedPersonId: people.owner } })],
    ["its end", (chat) => sql`DELETE FROM ai.conversations WHERE id=${chat.id}::uuid`],
  ];
  /** The updates about one chat, without what differs between any two chats. */
  const about = (chat: Chat, sent: Awaited<ReturnType<typeof updates>>) =>
    sent.map(({ key, payload }) => {
      if (payload.d) expect(AiInvalidationSchema.parse(payload.d).conversationId).toBe(chat.shortId);
      return JSON.stringify({ key, payload })
        .replaceAll(chat.id, "<id>")
        .replaceAll(chat.shortId, "<chat>")
        .replace(/"changeId":"[^"]+"/, '"changeId":"<change>"')
        .replace(/"at":"[^"]+"/, '"at":"<now>"');
    });

  test("a chat from a Project sends exactly what the same chat without one sends, while grants and groups change", async () => {
    const project = await sharedProject();
    const closed = await insertFormerProject();
    const deleted = await insertFormerProject({ [people.owner]: "admin" });
    const ordinary = await chatIn(null);
    const former = { open: await chatIn(project.id), closed: await chatIn(closed.id), deleted: await chatIn(deleted.id) };
    await sql`DELETE FROM ai.projects WHERE id=${deleted.id}::uuid`;
    for (const [name, change] of changes) {
      const expected = about(ordinary, await updatesOf(() => change(ordinary)));
      expect({ name, sent: expected.length > 0 }).toEqual({ name, sent: true });
      expect(expected.every((update) => update.includes(`"key":"u:${people.owner}"`) || update.includes('"key":"ai.conversation'))).toBe(
        true,
      );
      for (const [kind, chat] of Object.entries(former)) {
        // Who may open the Project, or is in a group that may, tells nobody anything.
        expect(await updatesOf(() => changeRights(project))).toEqual([]);
        expect({ name, kind, sent: about(chat, await updatesOf(() => change(chat))) }).toEqual({ name, kind, sent: expected });
      }
    }
  }, 60_000);

  test("a change of a Project tells nobody; its end changes its chats and says only that, to their owner", async () => {
    const project = await sharedProject();
    const chat = await chatIn(project.id);
    const ordinary = await chatIn(null);
    expect(
      await updatesOf(async () => {
        await sql`UPDATE ai.projects SET name='Umzug' WHERE id=${project.id}::uuid`;
        await sql`UPDATE ai.project_knowledge SET title='Regeln' WHERE project_id=${project.id}::uuid`;
        await sql`DELETE FROM ai.project_files WHERE project_id=${project.id}::uuid`;
        await sql`DELETE FROM ai.project_resource_refs WHERE project_id=${project.id}::uuid`;
        await sql`DELETE FROM ai.project_access WHERE access_id=${project.everyone}::uuid`;
      }),
    ).toEqual([]);
    // The database clears the link in the row of the chat. Like every change of such a row, this sends one update.
    const cleared = await updatesOf(() => sql`DELETE FROM ai.projects WHERE id=${project.id}::uuid`);
    const touched = await updatesOf(() => sql`UPDATE ai.conversations SET title=title WHERE id=${ordinary.id}::uuid`);
    expect(about(chat, cleared)).toEqual(about(ordinary, touched));
    expect(cleared).toHaveLength(1);
  });

  test("a person who shared a Project can be deleted, and nobody else is told", async () => {
    const leaving = await insertPerson("leaving");
    const project = await insertFormerProject({ [people.owner]: "admin", [leaving]: "read" });
    await chatIn(project.id, leaving);
    const sent = await updatesOf(() => sql`DELETE FROM auth.users WHERE id=${leaving}::uuid`);
    expect(sent.filter((update) => update.key.startsWith("u:"))).toEqual([]);
  });

  test("an older Core that starts again brings the old updates back without a failure, and the next current start ends them", async () => {
    const project = await sharedProject();
    const chat = await chatIn(project.id);
    await startOlderCore();
    const old = await updatesOf(async () => {
      await changeRights(project);
      await sql`UPDATE ai.conversations SET title='Alt' WHERE id=${chat.id}::uuid`;
    });
    expect(new Set(old.map((update) => update.key))).toContain(`u:${people.member}`);
    expect(old.at(-1)?.payload.d).toMatchObject({ conversationId: chat.shortId, projectId: project.shortId });
    // Nothing of this form is read as an update any more. A page then loads its state again.
    for (const { payload } of old) if (payload.d) expect(AiInvalidationSchema.safeParse(payload.d).success).toBe(false);

    await migrateCloudAi();
    expect(await projectTriggers()).toEqual([]);
    expect(await updatesOf(() => changeRights(project))).toEqual([]);
    const [update, ...more] = await updatesOf(() => sql`UPDATE ai.conversations SET title='Neu' WHERE id=${chat.id}::uuid`);
    expect(more).toEqual([]);
    expect(update?.key).toBe(`u:${people.owner}`);
    expect(AiInvalidationSchema.parse(update?.payload.d)).toMatchObject({
      conversationId: chat.shortId,
      domains: ["conversation-detail", "conversation-list"],
    });
  }, 60_000);

  test("the update waits for a write that still calls the old functions, and no write fails meanwhile", async () => {
    const project = await sharedProject();
    const chat = await chatIn(project.id);
    await startOlderCore();
    await sql`DELETE FROM events.outbox`;
    const permission = (db: typeof sql, value: string) =>
      db`UPDATE auth.access SET permission=${value}::auth.permission_level WHERE id=${project.group}::uuid`;
    let migrated = false;
    let migration: Promise<void> = Promise.resolve();
    let written = 0;
    let writing: Promise<void> = Promise.resolve();
    await sql.begin(async (tx) => {
      // Locks the table as every write does. The same value fires no trigger, so nothing of the Projects is read yet.
      await permission(tx, "read");
      migration = migrateCloudAi().finally(() => {
        migrated = true;
      });
      migration.catch(() => {});
      // Somebody goes on writing into a chat and joining a group all the time.
      writing = (async () => {
        while (!migrated) {
          await sql`UPDATE ai.conversations SET title=${`Schritt ${written}`} WHERE id=${chat.id}::uuid`;
          written += 1;
          await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${people.nested}::uuid,${groups.child}::uuid)`;
          await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${people.nested}::uuid`;
        }
      })();
      writing.catch(() => {});
      const waits = async () =>
        (
          await tx`SELECT 1 FROM pg_locks WHERE relation='auth.access'::regclass AND NOT granted
            AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`
        ).length > 0;
      while (!(await waits())) {
        if (migrated) throw new Error("The update did not wait for the open write");
        await Bun.sleep(10);
      }
      // The update waits for this transaction, and the transaction still calls the old functions.
      await permission(tx, "write");
    });
    await migration;
    await writing;
    expect(await projectTriggers()).toEqual([]);
    expect(written).toBeGreaterThan(0);
    // Each of these writes sent its one update, some still in the old form.
    const own = (await updates()).filter(({ payload }) => payload.d && Reflect.get(payload.d, "conversationId") === chat.shortId);
    expect(own).toHaveLength(written);
  }, 60_000);

  test("the migration of AI that finds nothing to remove waits for nobody who writes grants, groups or chats", async () => {
    await migrateCloudAi();
    await sql.begin(async (tx) => {
      // The lock of every INSERT, UPDATE and DELETE. Dropping or creating a trigger would wait for it.
      await tx`LOCK TABLE auth.access, auth.user_groups_v2, auth.group_groups_v2, ai.conversations IN ROW EXCLUSIVE MODE`;
      await migrateCloudAi();
    });
  }, 30_000);
});
