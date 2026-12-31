// biome-ignore assist/source/organizeImports: Gate test infrastructure before importing application services.
import { testFor } from "../../../../../scripts/fixtures/test-infra";
import { expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { spacesCapabilities } from "./capabilities";
import { newShortId } from "./lib/short-id";
import { withAuthority } from "./permissions.test-fixture";
import { dashboardSnapshot } from "./service/items";

testFor("database")("Today filters every snapshot query and authorizes the selected Space on every call", async () => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Widget settings fixture') RETURNING id`;
  const user: User = {
    id: row!.id,
    uid: "widget-settings-fixture",
    provider: "local",
    profile: "user",
    roles: ["user"],
    givenname: "Widget",
    sn: "Fixture",
    displayName: "Widget Fixture",
    mail: null,
    avatarHash: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  };
  const spaces: { id: string; shortId: string; name: string }[] = [];
  let accessId: string | undefined;
  try {
    const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${user.id}::uuid, 'read') RETURNING id`;
    accessId = access!.id;
    for (const name of ["First widget Space", "Second widget Space", "Private widget Space", "Empty widget Space"]) {
      const shortId = newShortId();
      const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
        VALUES (${shortId}, ${name}) RETURNING id`;
      spaces.push({ id: space!.id, shortId, name });
      if (name !== "Private widget Space")
        await sql`INSERT INTO spaces.space_access (space_id, access_id)
        VALUES (${space!.id}::uuid, ${accessId}::uuid)`;
      if (name === "Empty widget Space") continue;
      const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'Open') RETURNING id`;
      const [todo] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline, priority)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, ${`${name} todo`}, CURRENT_TIMESTAMP + INTERVAL '3 days', 'urgent') RETURNING id`;
      await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, ${`${name} event`}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '1 hour')`;
      await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${todo!.id}::uuid, ${user.id}::uuid)`;
    }
    const params = {
      reader: { kind: "user" as const, id: user.id, locale: "en" },
      todoLimit: 6,
      dateConfig: { locale: "en", timeZone: "UTC" },
    };
    const snapshot = await dashboardSnapshot(params);
    expect(snapshot).toMatchObject({ openTodoCount: 4, assignedToMeCount: 2, urgentCount: 2, todayCount: 2, upcomingCount: 2 });
    expect(snapshot.events).toHaveLength(2);
    expect(snapshot.todos).toHaveLength(2);
    const first = spaces[0]!;
    const selected = await dashboardSnapshot({ ...params, spaceId: first.id });
    expect(selected).toMatchObject({ openTodoCount: 2, assignedToMeCount: 1, urgentCount: 1, todayCount: 1, upcomingCount: 1 });
    expect(selected.events.map((item) => item.spaceId)).toEqual([first.id]);
    expect(selected.todos.map((item) => item.spaceId)).toEqual([first.id]);
    expect(await dashboardSnapshot({ ...params, spaceId: spaces[2]!.id })).toMatchObject({
      openTodoCount: 0,
      assignedToMeCount: 0,
      urgentCount: 0,
      todayCount: 0,
      upcomingCount: 0,
      events: [],
      todos: [],
    });

    const read = (space?: string, size?: DashboardWidgetSize, locale = "en") => {
      const context: CapabilityExecutionContext = withAuthority({
        actor: { kind: "user", user },
        accessSubject: { type: "user", userId: user.id },
        user,
        locale,
        requestId: "spaces-today",
        origin: "http",
        signal: new AbortController().signal,
        ...(size ? { widget: { size } } : {}),
      });
      return spacesCapabilities.queries.today.run(space ? { space } : {}, context);
    };
    const answer = async (...args: Parameters<typeof read>) => {
      const result = await read(...args);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const one = await answer(first.shortId, "large");
    expect(one.links).toEqual([{ rel: "open", href: `/app/spaces/${first.shortId}` }]);
    // a large tile draws its day above the list: the event starts now, so it stands in the bar and is the current row
    expect(one.view?.blocks.map((block) => block.kind)).toEqual(["Timeline", "List"]);
    const [bar, list] = one.view!.blocks;
    expect(bar?.kind === "Timeline" && bar.spans.map((span) => span.label)).toEqual([`${first.name} event`]);
    expect(list?.kind === "List" && list.items).toMatchObject([{ state: "current", space: first.name }, { space: first.name }]);
    expect(one.summary).toBe("1 appointment today");
    expect(one.data.events.map(({ spaceId }) => spaceId)).toEqual([first.shortId]);
    expect(one.data.events[0]?.startsAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(one.data.tasks.every(({ href }) => href.startsWith(`/app/spaces/${first.shortId}?item=`))).toBe(true);
    expect((await answer(first.shortId, "medium", "de-CH")).summary).toBe("1 Termin heute");
    expect((await answer(spaces[3]!.shortId, "large")).view?.blocks).toMatchObject([{ kind: "List", items: [] }]);

    const all = await answer(undefined, "large");
    expect(all.data.events).toHaveLength(2);
    expect(all.links).toEqual([{ rel: "open", href: "/app/spaces" }]);
    expect((await answer()).data).toEqual(all.data);
    for (const id of [newShortId(), "not-a-short-id", spaces[2]!.shortId])
      expect(await read(id, "large")).toMatchObject({ ok: false, error: { status: 403 } });

    const meter = await meterSql();
    try {
      await answer(undefined, "large");
      const across = await meter.during(() => answer(undefined, "large"));
      // the Spaces the person reaches, the counts, the events and the tasks
      expect(across.length).toBeLessThanOrEqual(4);
      expect((await meter.during(() => answer(undefined, "medium"))).length).toBe(across.length);
      // one Space adds its own check
      expect((await meter.during(() => answer(first.shortId, "large"))).length).toBeLessThanOrEqual(6);
    } finally {
      await meter.close();
    }
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    expect(await read(first.shortId, "large")).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await dashboardSnapshot({ ...params, spaceId: first.id })).toMatchObject({ openTodoCount: 0, events: [], todos: [] });
  } finally {
    for (const space of spaces) await sql`DELETE FROM spaces.spaces WHERE id = ${space.id}::uuid`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  }
});
