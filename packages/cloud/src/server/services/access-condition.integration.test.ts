import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";

// A private database: the comparisons read the whole of auth.access, which parallel suites change.
const database = testInfra.database ? await useMigratedDatabase("access_condition") : undefined;
await import("../../../../../scripts/fixtures/authorization-preload");
const { seededRandom } = await import("../../contracts/avatar");
const { sql } = await import("../../runtime/clients");
const { toPgUuidArray } = await import("../../services/postgres");
const { buildAccessPrincipalCondition, getEffectivePermission, getEffectivePermissions, getMemberPermission, PERMISSION_LEVELS } =
  await import("./access");
type AccessSubject = import("./access").AccessSubject;
type PermissionLevel = import("./access").PermissionLevel;

setDefaultTimeout(60_000);
afterAll(() => database?.drop());

const columns = {
  userId: sql`entry.user_id`,
  groupId: sql`entry.group_id`,
  serviceAccountId: sql`entry.service_account_id`,
  authenticatedOnly: sql`entry.authenticated_only`,
};

/**
 * The condition as it was before it could use the indexes of auth.access, with a walk through the groups of its own. It
 * is the measure for the condition in use: whoever changes who finds what has to change this one as well.
 */
const conditionBefore = (subject: AccessSubject | null) => {
  const userId = subject?.type === "user" ? subject.userId : null;
  const serviceAccountId = subject?.type === "service_account" ? subject.serviceAccountId : null;
  const inherits = sql`NOT EXISTS (
    SELECT 1 FROM auth.service_accounts code_account WHERE code_account.id = ${serviceAccountId}::uuid AND code_account.kind = 'code'
  )`;
  return sql`(
    entry.service_account_id = ${serviceAccountId}::uuid
    OR ${inherits} AND entry.user_id = ${userId}::uuid
    OR ${inherits} AND entry.group_id IN (
      WITH RECURSIVE reached AS (
        SELECT membership.group_id AS id FROM auth.user_groups_v2 membership WHERE membership.user_id = ${userId}::uuid
        UNION
        SELECT membership.group_id FROM auth.service_account_groups membership
        JOIN auth.service_accounts account ON account.id = membership.service_account_id
        WHERE account.id = ${serviceAccountId}::uuid AND account.status = 'active' AND account.kind IN ('standalone', 'agent')
        UNION
        SELECT nested.parent_group_id FROM reached JOIN auth.group_groups_v2 nested ON nested.child_group_id = reached.id
      )
      SELECT id FROM reached
    )
    OR ${inherits} AND ${userId !== null} AND entry.authenticated_only = true
    OR ${inherits} AND entry.user_id IS NULL AND entry.group_id IS NULL AND entry.service_account_id IS NULL AND entry.authenticated_only = false
  )`;
};

type Entry = { id: string; permission: PermissionLevel };
const entriesOf = async (condition: ReturnType<typeof conditionBefore>) =>
  Array.from(await sql<Entry[]>`SELECT entry.id, entry.permission FROM auth.access entry WHERE ${condition} ORDER BY entry.id`);
const highest = (entries: readonly Entry[]) =>
  PERMISSION_LEVELS.findLast((level) => entries.some((entry) => entry.permission === level)) ?? "none";

const addPerson = async (profile: "user" | "guest" = "user") => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', ${profile}) RETURNING id`;
  return { type: "user" as const, userId: row!.id };
};
const addAccount = async (kind: "standalone" | "agent" | "code", status: "active" | "disabled" = "active") => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, status) VALUES (${crypto.randomUUID()}, ${kind}, ${status}) RETURNING id`;
  return { type: "service_account" as const, serviceAccountId: row!.id };
};
const addGroup = async (members: readonly AccessSubject[], children: readonly string[] = []) => {
  const name = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
  for (const member of members)
    if (member.type === "user")
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member.userId}::uuid, ${row!.id}::uuid)`;
    else
      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${member.serviceAccountId}::uuid, ${row!.id}::uuid)`;
  for (const child of children) await nest(row!.id, child);
  return row!.id;
};
const nest = (parent: string, child: string) =>
  sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid) ON CONFLICT DO NOTHING`;
type Target = AccessSubject | { type: "group"; groupId: string } | { type: "authenticated" } | { type: "public" };
const addEntry = async (target: Target, permission: PermissionLevel) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, group_id, service_account_id, authenticated_only, permission) VALUES (
      ${target.type === "user" ? target.userId : null}::uuid, ${target.type === "group" ? target.groupId : null}::uuid,
      ${target.type === "service_account" ? target.serviceAccountId : null}::uuid, ${target.type === "authenticated"}, ${permission}
    ) RETURNING id`;
  return row!.id;
};

const clear = async () => {
  await sql`DELETE FROM auth.access`;
  await sql`DELETE FROM auth.groups WHERE cn = name`;
};

databaseSuite()("Which access entries belong to a person", () => {
  beforeAll(clear);

  /** Everything that decides about one subject, compared with the condition before and with one another. */
  const compare = async (subject: AccessSubject | null, resources: readonly (readonly string[])[]) => {
    const before = await entriesOf(conditionBefore(subject));
    expect(await entriesOf(buildAccessPrincipalCondition({ subject, columns }))).toEqual(before);
    const wanted = resources.map((ids) => highest(before.filter((entry) => ids.includes(entry.id))));
    expect(await Promise.all(resources.map((accessIds) => getEffectivePermission({ accessIds: [...accessIds], subject })))).toEqual(wanted);
    // The batched form is a condition of its own, for one resource per position and for one resource and many readers.
    expect(await getEffectivePermissions({ resources: resources.map((accessIds) => ({ accessIds, subject })) })).toEqual(wanted);
    return { before, wanted };
  };

  test("finds what leads to the reader, and a denial in the same places", async () => {
    const [person, colleague, stranger, guest] = [await addPerson(), await addPerson(), await addPerson(), await addPerson("guest")];
    const [machine, agent, disabled, code, otherMachine] = [
      await addAccount("standalone"),
      await addAccount("agent"),
      await addAccount("standalone", "disabled"),
      await addAccount("code"),
      await addAccount("standalone"),
    ];
    const team = await addGroup([person, machine, disabled, code]);
    const department = await addGroup([colleague], [team]);
    const company = await addGroup([], [department]);
    const elsewhere = await addGroup([otherMachine]);
    // Two groups that contain each other, reached from one of them.
    const circle = await addGroup([colleague, agent]);
    const circleBack = await addGroup([guest], [circle]);
    await nest(circle, circleBack);

    const places: Record<string, Target> = {
      person,
      stranger,
      guest,
      machine,
      agent,
      disabled,
      code,
      team: { type: "group", groupId: team },
      department: { type: "group", groupId: department },
      company: { type: "group", groupId: company },
      elsewhere: { type: "group", groupId: elsewhere },
      circle: { type: "group", groupId: circle },
      circleBack: { type: "group", groupId: circleBack },
      signedIn: { type: "authenticated" },
      everyone: { type: "public" },
    };
    const granted: Record<string, string> = {};
    const denied: Record<string, string> = {};
    for (const [place, target] of Object.entries(places)) {
      granted[place] = await addEntry(target, "write");
      denied[place] = await addEntry(target, "none");
    }

    const readers: [string, AccessSubject | null, string[]][] = [
      ["person", person, ["person", "team", "department", "company", "signedIn", "everyone"]],
      ["colleague", colleague, ["department", "company", "circle", "circleBack", "signedIn", "everyone"]],
      ["stranger", stranger, ["stranger", "signedIn", "everyone"]],
      ["guest", guest, ["guest", "circle", "circleBack", "signedIn", "everyone"]],
      [
        "person through a service account",
        { ...stranger, delegatedByServiceAccountId: machine.serviceAccountId },
        ["stranger", "signedIn", "everyone"],
      ],
      ["machine", machine, ["machine", "team", "department", "company", "everyone"]],
      ["agent", agent, ["agent", "circle", "circleBack", "everyone"]],
      ["disabled account", disabled, ["disabled", "everyone"]],
      ["account of Code", code, ["code"]],
      ["nobody signed in", null, ["everyone"]],
    ];
    const names = Object.keys(places);
    for (const [reader, subject, wanted] of readers) {
      const found = (await compare(subject, [])).before.map((entry) => entry.id);
      expect({ reader, granted: names.filter((name) => found.includes(granted[name]!)) }).toEqual({
        reader,
        granted: names.filter((name) => wanted.includes(name)),
      });
      expect({ reader, denied: names.filter((name) => found.includes(denied[name]!)) }).toEqual({
        reader,
        denied: names.filter((name) => wanted.includes(name)),
      });

      // One resource per place, a denial alone, and a denial beside the grant, which raises it.
      const levels = names.map((name): PermissionLevel => (wanted.includes(name) ? "write" : "none"));
      expect({
        reader,
        levels: (
          await compare(
            subject,
            names.map((name) => [granted[name]!]),
          )
        ).wanted,
      }).toEqual({ reader, levels });
      expect({
        reader,
        levels: (
          await compare(
            subject,
            names.map((name) => [granted[name]!, denied[name]!]),
          )
        ).wanted,
      }).toEqual({ reader, levels });
      expect(
        new Set(
          (
            await compare(
              subject,
              names.map((name) => [denied[name]!]),
            )
          ).wanted,
        ),
      ).toEqual(new Set(["none"]));

      // Membership leaves out what everyone may read, for a person as for a machine.
      const member = await Promise.all(names.map((name) => getMemberPermission({ accessIds: [granted[name]!], subject })));
      expect({ reader, member }).toEqual({ reader, member: names.map((name, index) => (name === "everyone" ? "none" : levels[index]!)) });
    }

    // All readers at once, each decided by its own entries.
    const subjects = readers.flatMap(([, subject]) => (subject ? [subject] : []));
    for (const name of names)
      expect({ name, levels: await getEffectivePermissions({ accessIds: [granted[name]!, denied[name]!], subjects }) }).toEqual({
        name,
        levels: readers.flatMap(([, subject, wanted]) => (subject ? [wanted.includes(name) ? "write" : "none"] : [])),
      });
  });

  test("finds the same as before for people, machines, groups and entries at random", async () => {
    await clear();
    const random = seededRandom("which access entries belong to a person");
    const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
    const some = <T>(from: readonly T[], share: number) => from.filter(() => random() < share);

    const subjects: AccessSubject[] = [];
    for (let index = 0; index < 24; index++) subjects.push(await addPerson(index % 6 === 0 ? "guest" : "user"));
    for (let index = 0; index < 16; index++)
      subjects.push(await addAccount((["standalone", "agent", "code"] as const)[index % 3]!, index % 5 === 0 ? "disabled" : "active"));
    const groups: string[] = [];
    for (let index = 0; index < 30; index++) groups.push(await addGroup(some(subjects, 0.06), some(groups, 0.05)));
    // Back from an earlier group to a later one, so that circles of several groups come about.
    for (let index = 0; index < 8; index++) {
      const [parent, child] = [pick(groups), pick(groups)];
      if (parent !== child) await nest(parent, child);
    }

    const entries: string[] = [];
    for (let index = 0; index < 600; index++) {
      const kind = random();
      const target: Target =
        kind < 0.4
          ? pick(subjects)
          : kind < 0.9
            ? { type: "group", groupId: pick(groups) }
            : { type: kind < 0.95 ? "authenticated" : "public" };
      // An account of Code can hold no Manage.
      entries.push(
        await addEntry(target, pick(target.type === "service_account" ? (["none", "read", "write"] as const) : PERMISSION_LEVELS)),
      );
    }
    const resources = Array.from({ length: 40 }, () => some(entries, 0.01));

    const levels = new Map<AccessSubject, PermissionLevel[]>();
    for (const subject of [...subjects, null]) {
      const { wanted } = await compare(subject, resources);
      if (subject) levels.set(subject, wanted);
    }
    for (const [index, accessIds] of resources.entries()) {
      const wanted = subjects.map((subject) => levels.get(subject)![index]!);
      expect(await getEffectivePermissions({ accessIds, subjects })).toEqual(wanted);
      expect(
        await getEffectivePermissions({
          accessIds: sql`SELECT id FROM unnest(${toPgUuidArray(accessIds)}::uuid[]) AS entry(id)`,
          subjects,
        }),
      ).toEqual(wanted);
    }
    // The data decides nothing if everybody may do everything or nothing.
    expect(new Set([...levels.values()].flat())).toEqual(new Set(PERMISSION_LEVELS));
  });
});
