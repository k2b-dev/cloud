import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { PermissionLevel } from "@k2b/cloud/server";
import { REQUEST_IDLE_TIMEOUT_SECONDS, type RequestAuthority } from "@k2b/cloud/server";
import type { SpaceItem } from "@/contracts";
import { testRequest } from "@/permissions.test-fixture";
import type { MailIntegrationRequest } from "@/service/mail-integration";
import * as grants from "@/service/space-grants";
import { KANBAN_PAGE_SIZE } from "../kanban/bucket-filter";

// Keep the Cloud and Spaces service fixtures inside their own process so
// package-wide test runs never replace the real modules used by other suites.
if (process.env.SPACES_WORKSPACE_STATE_CHILD !== "1") {
  test("Spaces workspace SSR state authorizes, snapshots, and projects public IDs", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, SPACES_WORKSPACE_STATE_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  }, 60_000);
} else {
  const authority: RequestAuthority = {
    actor: {
      kind: "service_account",
      serviceAccount: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Catalog reader",
        kind: "standalone",
        status: "active",
        delegatedUserId: null,
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
      delegatedUser: null,
      scopes: ["read"],
    },
    accessSubject: { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" },
    credentialKind: "oauth",
    scopes: ["read"],
  };

  const SPACE_ID = "11111111-1111-4111-8111-111111111111";
  const USER_ID = "22222222-2222-4222-8222-222222222222";
  const COLUMN_ID = "33333333-3333-4333-8333-333333333333";
  const TAG_ID = "88888888-8888-4888-8888-888888888888";
  const ITEM_ID = "44444444-4444-4444-8444-444444444444";
  const OVERRIDE_ID = "77777777-7777-4777-8777-777777777777";
  const OTHER_SPACE_ID = "66666666-6666-4666-8666-666666666666";
  const SPACE_SHORT_ID = "Space1";
  const COLUMN_SHORT_ID = "Col001";
  const ITEM_SHORT_ID = "Item01";
  const OVERRIDE_SHORT_ID = "Over01";
  const COMMENT_SHORT_ID = "Com001";
  const TAG_SHORT_ID = "Tag001";
  const calls: string[] = [];
  let permission: PermissionLevel = "read";
  let invitationFailed = false;
  let invitationRequest: MailIntegrationRequest | undefined;
  let stallInvitations = false;
  let referencesPending: Promise<never[]> | undefined;
  const invitationContext = { mailboxes: [], attendees: [], canCancel: false, lastDelivery: null };
  let memberPermission: PermissionLevel = "read";
  let itemSpaceId = SPACE_ID;
  let listedCommentRecurrenceId: string | null | undefined;
  let listedFilter: { tagIds?: string[]; columnIds?: string[] } | undefined;
  let listedFilters: Array<Record<string, unknown>> = [];
  let listedCalendarRanges: Array<{ from: string; to: string }> = [];
  let readOverdue: Array<{ spaceId?: string; type?: string }> = [];
  let readCompleted: Array<boolean | undefined> = [];

  const space = {
    id: SPACE_ID,
    name: "Delivery",
    description: null,
    color: "#3b82f6",
    icalToken: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const column = { id: COLUMN_ID, spaceId: SPACE_ID, name: "To Do", color: null, rank: "1024", isDone: false };
  const tag = { id: TAG_ID, spaceId: SPACE_ID, name: "Release", color: "#0ea5e9" };
  const item: SpaceItem = {
    id: ITEM_ID,
    spaceId: SPACE_ID,
    columnId: COLUMN_ID,
    title: "Ship SSR",
    description: null,
    location: null,
    url: null,
    startsAt: null,
    endsAt: null,
    allDay: false,
    deadline: null,
    deadlineAllDay: false,
    estimatedDurationMinutes: null,
    activeBlockerCount: 0,
    priority: null,
    recurrence: null,
    recurringEventId: null,
    recurrenceId: null,
    rank: "1024",
    completedAt: null,
    createdBy: USER_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  let loadedItem = item;
  let loadedOverride: SpaceItem | null = null;
  const comment = {
    id: "55555555-5555-4555-8555-555555555555",
    itemId: ITEM_ID,
    recurrenceId: null,
    userId: USER_ID,
    userName: "Ada",
    userAvatarHash: null,
    content: "Ready",
    createdAt: "2026-01-01T01:00:00.000Z",
    updatedAt: "2026-01-01T01:00:00.000Z",
    canEdit: true,
    canDelete: true,
  };

  mock.module("@k2b/cloud/services", () => ({
    logger: () => ({ warn: () => undefined }),
    // Only the queries of the names use these, and the service that asks them is a fixture here.
    serviceAccounts: {},
    toPgUuidArray: () => "{}",
    weatherService: {
      location: { cookie: { name: "weather", parse: () => null } },
      forecast: {
        get: async () => {
          calls.push("weather.get");
          return null;
        },
      },
      ui: { getTablerIcon: () => "ti ti-cloud" },
    },
  }));

  mock.module("@/service/live", () => ({
    spacesLive: {
      cursor: async () => {
        calls.push("cursor");
        return "7-1";
      },
    },
  }));

  const referenceCalls: Array<{ caller: unknown; authority: RequestAuthority | null }> = [];
  mock.module("@/service/resource-reference-views", () => ({
    resolveReferenceViews: async (_references: unknown, caller: unknown, currentAuthority: RequestAuthority | null) => {
      referenceCalls.push({ caller, authority: currentAuthority });
      return [];
    },
  }));

  mock.module("@/service/public-resources", () => ({
    spacesPublicResources: {
      resolvePublicId: async (table: string, shortId: string) => (table === "items" && shortId === ITEM_SHORT_ID ? ITEM_ID : null),
      projectSpaces: async (items: Array<{ id: string }>) => items.map((value) => ({ ...value, id: SPACE_SHORT_ID })),
      projectColumns: async (items: Array<{ id: string; spaceId: string }>) =>
        items.map((value) => ({ ...value, id: COLUMN_SHORT_ID, spaceId: SPACE_SHORT_ID })),
      projectTags: async (items: Array<{ id: string; spaceId: string }>) =>
        items.map((value) => ({ ...value, id: TAG_SHORT_ID, spaceId: SPACE_SHORT_ID })),
      projectSpaceDetail: async (detail: { columns: Array<{ id: string }>; tags: Array<{ id: string }> }) => ({
        ...detail,
        id: SPACE_SHORT_ID,
        columns: detail.columns.map((value) => ({ ...value, id: COLUMN_SHORT_ID, spaceId: SPACE_SHORT_ID })),
        tags: detail.tags.map((value) => ({ ...value, id: TAG_SHORT_ID, spaceId: SPACE_SHORT_ID })),
        templates: [],
      }),
      projectItems: async (items: SpaceItem[]) =>
        items.map((value) => ({
          ...value,
          id: value.id === OVERRIDE_ID ? OVERRIDE_SHORT_ID : ITEM_SHORT_ID,
          spaceId: SPACE_SHORT_ID,
          columnId: COLUMN_SHORT_ID,
          recurringEventId: value.recurringEventId ? ITEM_SHORT_ID : null,
        })),
      projectItemListResult: async (result: { items: SpaceItem[] }) => ({
        ...result,
        items: result.items.map((value) => ({
          ...value,
          id: value.id === OVERRIDE_ID ? OVERRIDE_SHORT_ID : ITEM_SHORT_ID,
          spaceId: SPACE_SHORT_ID,
          columnId: COLUMN_SHORT_ID,
          recurringEventId: value.recurringEventId ? ITEM_SHORT_ID : null,
        })),
      }),
      projectComments: async (items: Array<{ id: string; itemId: string }>) =>
        items.map((value) => ({ ...value, id: COMMENT_SHORT_ID, itemId: ITEM_SHORT_ID })),
      projectTaskDependencies: async (items: unknown[]) => items,
      projectTaskDependents: async (items: unknown[]) => items,
      projectWormholes: async (items: unknown[]) => items,
      projectCalendarItems: async (items: unknown[]) => items,
    },
  }));

  mock.module("@/service", () => ({
    spacesService: {
      calendarInvitations: {
        getEventInvitationContext: async (params: { request: MailIntegrationRequest }) => {
          calls.push("invitations.context");
          invitationRequest = params.request;
          if (stallInvitations)
            await new Promise((_, reject) => {
              const signal = params.request.signal!;
              if (signal.aborted) reject(signal.reason);
              else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          if (invitationFailed) throw new Error("Unavailable");
          return { ok: true, data: invitationContext };
        },
      },
      space: {
        get: async () => {
          calls.push("space.get");
          return space;
        },
        getDetail: async () => {
          calls.push("space.getDetail");
          return { ...space, columns: [column], virtualColumns: [], tags: [tag], templates: [] };
        },
      },
      item: {
        listFiltered: async (params: { filter?: { tagIds?: string[]; columnIds?: string[]; pageSize?: number } }) => {
          listedFilter = params.filter;
          listedFilters.push(params.filter ?? {});
          // An unfiltered count request sees the whole column.
          return params.filter?.pageSize === 1
            ? { items: [item], total: 4, page: 1, pageSize: 1, totalPages: 4 }
            : { items: [item], total: 1, page: 1, pageSize: 50, totalPages: 1 };
        },
        // The board reads all its columns in one batch; each column names its filter and, when filtered, its unfiltered one.
        listFilteredBatch: async (params: {
          lists: { filter: { tagIds?: string[]; columnIds?: string[]; pageSize?: number }; unfiltered?: { pageSize?: number } }[];
        }) =>
          params.lists.map((list) => {
            listedFilter = list.filter;
            listedFilters.push(list.filter, ...(list.unfiltered ? [list.unfiltered] : []));
            return {
              result: { items: [item], total: 1, page: 1, pageSize: 30, totalPages: 1 },
              // An unfiltered count request sees the whole column.
              ...(list.unfiltered ? { unfilteredTotal: 4 } : {}),
            };
          }),
        get: async (params: { id: string }) => {
          calls.push("item.get");
          if (params.id === OVERRIDE_ID) return loadedOverride;
          return { ...loadedItem, spaceId: itemSpaceId };
        },
        getRecurringOverride: async () => loadedOverride,
        seriesOfOverride: async (params: { id: string }) => (params.id === loadedOverride?.id ? loadedItem.recurrence : null),
        references: { list: async () => referencesPending ?? [] },
        links: { listWithPreviews: async () => [] },
        work: { read: async () => ({ claim: null, progress: null, result: null }) },
        attachments: { list: async () => [] },
        checklist: { list: async () => [] },
        history: async () => ({ entries: [], nextCursor: null }),
        dependencies: { list: async () => [], listBlocks: async () => [] },
        calendar: {
          list: async (params: { from: string; to: string; includeCompleted?: boolean }) => {
            listedCalendarRanges.push({ from: params.from, to: params.to });
            readCompleted.push(params.includeCompleted);
            return [];
          },
          // The overdue line above the calendar: one read with the calendar's filter.
          overdue: async (params: { spaceId?: string; type?: string }) => {
            readOverdue.push({ spaceId: params.spaceId, type: params.type });
            return { total: 2, firstTitle: "Countersign the contract" };
          },
        },
      },
      comment: {
        list: async (params: { recurrenceId?: string | null }) => {
          calls.push("comment.list");
          listedCommentRecurrenceId = params.recurrenceId;
          return { items: [comment], page: 1, perPage: 50, total: 1, hasNext: false };
        },
      },
      access: {
        list: async () => {
          calls.push("access.list");
          return {
            items: [
              {
                id: "99999999-9999-4999-8999-999999999999",
                principal: { type: "user" as const, userId: USER_ID },
                permission: "admin" as const,
                displayName: "Robin Example",
              },
            ],
            page: 1,
            perPage: 50,
            total: 1,
            hasNext: false,
          };
        },
        apiKeys: { list: async () => [] },
      },
      wormhole: {
        listUsable: async () => [],
        listConfigured: async () => ({ ok: true, data: [] }),
      },
    },
  }));

  spyOn(grants, "loadSpaceGrants").mockImplementation(async () => [permission, memberPermission]);
  const { loadSpaceItemDetail, loadSpacesViewSnapshot, loadSpacesWorkspaceState } = await import("./workspace-state");

  beforeEach(() => {
    calls.splice(0);
    permission = "read";
    invitationFailed = false;
    invitationRequest = undefined;
    stallInvitations = false;
    referencesPending = undefined;
    itemSpaceId = SPACE_ID;
    loadedItem = item;
    loadedOverride = null;
    listedCommentRecurrenceId = undefined;
    listedFilter = undefined;
    listedFilters = [];
    listedCalendarRanges = [];
    readOverdue = [];
    readCompleted = [];
  });

  describe("Spaces workspace SSR state", () => {
    test.each(["list", "table", "kanban", "calendar"] as const)("resolves %s from the request before rendering head tabs", async (view) => {
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=${view}`,
      });
      expect(state).toMatchObject({ kind: "ok", currentView: view });
    });

    test("resolves a remembered view on the server when the URL has no override", async () => {
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}`,
        cookieHeader: `settings-app-spaces=${encodeURIComponent(JSON.stringify({ spaces: { [SPACE_SHORT_ID]: { view: "table" } } }))}`,
      });
      expect(state).toMatchObject({ kind: "ok", currentView: "table", query: "" });
    });

    // #1177: the calendar opens in the day, week, month or year it was left in; the address still wins.
    const remembered = (settings: Record<string, unknown>) =>
      `settings-app-spaces=${encodeURIComponent(JSON.stringify({ spaces: { [SPACE_SHORT_ID]: settings } }))}`;
    test.each([
      ["?view=calendar", { view: "list", calendarView: "week" }, "calendar", "week"],
      ["", { view: "calendar", calendarView: "day" }, "calendar", "day"],
      ["?view=calendar&cv=month", { view: "calendar", calendarView: "week" }, "calendar", "month"],
      // The cookie is the person's own input: a view or calendar view it does not know opens the default.
      ["", { view: "gallery", calendarView: "decade" }, "list", "month"],
      ["?view=calendar", { view: "list", calendarView: "decade" }, "calendar", "month"],
      ["?view=calendar&cv=2weeks", { view: "list", calendarView: "week" }, "calendar", "2weeks"],
      ["?view=calendar&cv=3weeks", { view: "list", calendarView: "week" }, "calendar", "3weeks"],
      ["?view=calendar&cv=4weeks", { view: "list", calendarView: "week" }, "calendar", "4weeks"],
      ["?view=calendar&cv=list", { view: "list", calendarView: "week" }, "calendar", "list"],
      ["", { view: "calendar", calendarView: "3weeks" }, "calendar", "3weeks"],
    ] as const)("%s with %o remembered opens %s (calendar at %s)", async (query, settings, currentView, calendarView) => {
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}${query}`,
        cookieHeader: remembered(settings),
      });
      expect(state).toMatchObject({ kind: "ok", currentView });
      if (state.kind === "ok" && currentView === "calendar") expect(state.calendarView).toBe(calendarView);
    });

    test("a workspace opened through public access omits membership data", async () => {
      memberPermission = "none";
      try {
        const state = await loadSpacesWorkspaceState({
          request: testRequest(USER_ID),
          authority: null,
          user: { id: USER_ID, roles: ["user"] },
          spaceId: SPACE_ID,
          spaceShortId: SPACE_SHORT_ID,
          href: `/app/spaces/${SPACE_SHORT_ID}`,
        });
        // Public access alone reads the space but never shows who else has access.
        expect(state.kind).toBe("ok");
        expect(state).not.toHaveProperty("accessMembers");
      } finally {
        memberPermission = "read";
      }
    });

    test("opening an item never loads or exposes the Space membership list", async () => {
      const open = (memberAccess: PermissionLevel) => {
        memberPermission = memberAccess;
        return loadSpacesWorkspaceState({
          request: testRequest(USER_ID),
          authority: null,
          user: { id: USER_ID, roles: ["user"] },
          spaceId: SPACE_ID,
          spaceShortId: SPACE_SHORT_ID,
          href: `/app/spaces/${SPACE_SHORT_ID}?item=${ITEM_SHORT_ID}`,
        });
      };
      try {
        // Public access alone: the item opens, and the page neither reads nor sends who else has access.
        const publicOnly = await open("none");
        expect(publicOnly.kind).toBe("ok");
        expect(publicOnly).not.toHaveProperty("accessMembers");
        if (publicOnly.kind === "ok") expect(publicOnly.selectedItemDetail?.item.id).toBe(ITEM_SHORT_ID);
        expect(calls).not.toContain("access.list");

        // Members manage the Space through settings. The detail needs only its own data.
        calls.splice(0);
        const member = await open("read");
        expect(member.kind).toBe("ok");
        if (member.kind === "ok") expect(member.selectedItemDetail?.item.id).toBe(ITEM_SHORT_ID);
        expect(member).not.toHaveProperty("accessMembers");
        expect(calls).not.toContain("access.list");
      } finally {
        memberPermission = "read";
      }
    });

    test("captures the live cursor after authorization and before snapshot queries", async () => {
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}`,
      });

      expect(state.kind).toBe("ok");
      expect(calls.indexOf("space.get")).toBeLessThan(calls.indexOf("cursor"));
      expect(calls.indexOf("cursor")).toBeLessThan(calls.indexOf("space.getDetail"));
      if (state.kind === "ok") expect(state.eventCursor).toBe("7-1");
    });

    test("includes the selected item and bounded comments page in a deep-link snapshot", async () => {
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority,
        cookieHeader: "session=test",
        authorizationHeader: "Bearer test",
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?item=${ITEM_SHORT_ID}`,
      });

      expect(state.kind).toBe("ok");
      if (state.kind !== "ok") return;
      expect(state.selectedItemDetail?.item.id).toBe(ITEM_SHORT_ID);
      expect(state.selectedItemDetail?.comments.items[0]?.id).toBe(COMMENT_SHORT_ID);
      expect(state.selectedItemDetail?.commentTarget).toEqual({ itemId: ITEM_SHORT_ID, recurrenceId: null });
      expect(referenceCalls.at(-1)).toEqual({ caller: { cookie: "session=test", authorization: "Bearer test" }, authority });
      expect(state.selectedItemDetail?.recurringContext).toBeNull();
      expect(state.selectedItemDetail?.attachments).toEqual([]);
      expect(state.selectedItemDetail?.checklist).toEqual([]);
    });

    test("refreshes a view without loading item comments", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?item=${ITEM_SHORT_ID}`,
      });

      expect(snapshot.kind).toBe("list");
      expect(calls).not.toContain("comment.list");
    });

    test("resolves public filter IDs before querying and projects results back", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?tags=${TAG_SHORT_ID}&columns=${COLUMN_SHORT_ID}`,
      });

      expect(listedFilter).toMatchObject({ tagIds: [TAG_ID], columnIds: [COLUMN_ID] });
      expect(snapshot.kind).toBe("list");
      if (snapshot.kind === "list") expect(snapshot.itemsResult.items[0]?.id).toBe(ITEM_SHORT_ID);
    });

    test("groups only the list; the table keeps the selected sort across pages", async () => {
      const request = { authority: null, user: { id: USER_ID, roles: ["user" as const] }, spaceId: SPACE_ID, spaceShortId: SPACE_SHORT_ID };
      await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=list&groupBy=tag&sort=title`,
      });
      await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=table&groupBy=tag&sort=title`,
      });

      expect(listedFilters.map((filter) => filter.groupBy)).toEqual(["tag", "none"]);
    });

    // `urgency` orders only the board's Overdue column (review of #4983, finding 3): a list or table address that names it
    // reads and shows the list's default order, so the toolbar and the rows agree.
    test("a list or table address with the board's urgency order reads the default order", async () => {
      const request = { authority: null, user: { id: USER_ID, roles: ["user" as const] }, spaceId: SPACE_ID, spaceShortId: SPACE_SHORT_ID };
      listedFilters = [];
      await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=list&sort=urgency.asc`,
      });
      await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=table&sort=urgency.desc`,
      });
      await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=table&sort=title.desc`,
      });
      expect(listedFilters.map((filter) => [filter.sort, filter.sortDesc])).toEqual([
        ["deadline", false],
        ["deadline", true],
        ["title", true],
      ]);
    });

    test("narrows every Kanban column by the board filter and reports what the filter hides", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=kanban&assignedTo=me&tags=${TAG_SHORT_ID}&q=ship&status=all&sort=title&columns=${COLUMN_SHORT_ID}`,
      });

      expect(listedFilters).toEqual([
        expect.objectContaining({
          status: "active",
          assignedTo: "me",
          tagIds: [TAG_ID],
          search: "ship",
          columnIds: [COLUMN_ID],
          sort: "column",
          // each column's first page is the approved frame's (spaces-v2-mockup v6, "kanban")
          pageSize: KANBAN_PAGE_SIZE,
        }),
        expect.objectContaining({
          status: "active",
          assignedTo: "all",
          tagIds: undefined,
          search: undefined,
          columnIds: [COLUMN_ID],
          pageSize: 1,
        }),
      ]);
      expect(snapshot.kind).toBe("kanban");
      if (snapshot.kind === "kanban")
        expect(snapshot.buckets[0]).toMatchObject({ key: `column:${COLUMN_SHORT_ID}`, total: 1, unfilteredTotal: 4 });
    });

    test("an unfiltered Kanban board loads each column once and has no unfiltered count", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=kanban&status=all&sort=title`,
      });

      expect(listedFilters).toHaveLength(1);
      expect(snapshot.kind).toBe("kanban");
      if (snapshot.kind === "kanban") expect(snapshot.buckets[0]?.unfilteredTotal).toBeUndefined();
    });

    test("reads no weather: the calendar shows none (mockup v7), also for the days in the forecast", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=calendar&cv=week&cd=${new Date().toISOString().slice(0, 10)}`,
      });

      expect(snapshot.kind).toBe("calendar");
      expect(snapshot).not.toHaveProperty("weather");
      expect(calls).not.toContain("weather.get");
    });

    test("opens an old link to the removed timeline as the month of its day, without a tray", async () => {
      const snapshot = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=calendar&cv=timeline&cd=2026-10-08`,
        dateConfig: { timeZone: "Europe/Berlin", locale: "de" },
      });

      expect(snapshot).toMatchObject({ kind: "calendar", view: "month", date: "2026-10-07T22:00:00.000Z", tray: null });
      // The month loads five weeks before the week of its 1st and eleven after it, with the night after the last day.
      expect(listedCalendarRanges).toEqual([{ from: "2026-08-23T22:00:00.000Z", to: "2026-12-14T05:00:00.000Z" }]);
      expect(listedFilters).toEqual([]);
    });

    // Friday, December 25, 2026: the weeks open at Monday the 21st and cross New Year, the list looks ahead only.
    const weeksRange = { from: "2026-11-15T23:00:00.000Z", to: "2027-03-07T23:00:00.000Z" };
    test.each([
      ["2weeks", weeksRange, "2027-03-08T05:00:00.000Z"],
      ["3weeks", weeksRange, "2027-03-08T05:00:00.000Z"],
      ["4weeks", weeksRange, "2027-03-08T05:00:00.000Z"],
      ["list", { from: "2026-12-24T23:00:00.000Z", to: "2027-02-18T23:00:00.000Z" }, "2027-02-19T05:00:00.000Z"],
    ] as const)("the API answers %s with its own days, what is overdue and what was done", async (view, range, itemsTo) => {
      const request = {
        authority: null,
        user: { id: USER_ID, roles: ["user" as const] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=calendar&cv=${view}&cd=2026-12-25`,
        dateConfig: { timeZone: "Europe/Berlin", locale: "de" },
      };
      const snapshot = await loadSpacesViewSnapshot({ ...request, request: testRequest(USER_ID) });
      expect(snapshot).toMatchObject({
        kind: "calendar",
        view,
        date: "2026-12-24T23:00:00.000Z",
        range,
        tray: null,
        overdue: { total: 2 },
      });
      // The night after the last day belongs to it, as in the month.
      expect(listedCalendarRanges).toEqual([{ from: range.from, to: itemsTo }]);
      expect(readCompleted).toEqual([true]);
      expect(listedFilters).toEqual([]);

      // A block the reader scrolls to brings the days it was asked for and nothing around them.
      const block = { from: range.to, to: "2027-05-02T22:00:00.000Z" };
      const later = await loadSpacesViewSnapshot({ ...request, request: testRequest(USER_ID), calendarRange: block, includeTray: false });
      expect(later).toMatchObject({ kind: "calendar", view, range: block });
      expect(later).not.toHaveProperty("overdue");
    });

    test("loads the tray with the day view and with no other view", async () => {
      const request = {
        authority: null,
        user: { id: USER_ID, roles: ["user" as const] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=calendar&cv=day&cd=2026-10-08`,
        dateConfig: { timeZone: "Europe/Berlin", locale: "de" },
      };
      const day = await loadSpacesViewSnapshot({ ...request, request: testRequest(USER_ID) });
      expect(listedFilters.map((filter) => filter.deadlineFilter)).toEqual(["overdue", "none"]);
      expect(day).toMatchObject({ kind: "calendar", view: "day", tray: { overdue: { total: 1 }, undated: { total: 1 } } });
      // The line above the calendar names what is overdue in every step, because it stays while the step changes.
      expect(day).toMatchObject({ overdue: { total: 2, firstTitle: "Countersign the contract" } });
      expect(readOverdue).toEqual([{ spaceId: SPACE_ID, type: "all" }]);

      listedFilters = [];
      readOverdue = [];
      const week = await loadSpacesViewSnapshot({
        request: testRequest(USER_ID),
        ...request,
        href: request.href.replace("cv=day", "cv=week"),
      });
      expect(listedFilters).toEqual([]);
      expect(week).toMatchObject({
        kind: "calendar",
        view: "week",
        tray: null,
        overdue: { total: 2, firstTitle: "Countersign the contract" },
      });
      expect(readOverdue).toEqual([{ spaceId: SPACE_ID, type: "all" }]);
    });

    test("loads one generated occurrence with an occurrence-scoped comment target", async () => {
      permission = "write";
      const recurrenceId = "2026-07-17T09:00:00.000Z";
      loadedItem = {
        ...item,
        reactions: [{ emoji: "👍", count: 1, own: true, people: [] }],
        startsAt: "2026-07-01T09:00:00.000Z",
        endsAt: "2026-07-01T09:30:00.000Z",
        recurrence: {
          rrule: "FREQ=DAILY",
          dtstart: "2026-07-01T09:00:00.000Z",
          exdate: [],
        },
      };

      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        mailIntegrationAvailable: true,
        authority,
        user: { id: USER_ID, roles: ["user"] },
        cookieHeader: "session=test",
        authorizationHeader: "Bearer test",
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}?view=calendar&item=${ITEM_SHORT_ID}&occurrence=${encodeURIComponent(recurrenceId)}`,
      });

      expect(state.kind).toBe("ok");
      if (state.kind !== "ok") return;
      expect(calls).not.toContain("invitations.context");
      expect(state.selectedItemDetail?.recurringContext).toEqual({
        seriesItemId: ITEM_SHORT_ID,
        recurrenceId,
        startsAt: recurrenceId,
        endsAt: "2026-07-17T09:30:00.000Z",
        allDay: false,
        isOverride: false,
      });
      expect(state.selectedItemDetail?.item.reactions).toEqual([]);
      expect(state.selectedItemDetail?.commentTarget).toEqual({ itemId: ITEM_SHORT_ID, recurrenceId });
      expect(listedCommentRecurrenceId).toBe(recurrenceId);
    });

    test("resolves a stale series occurrence URL to its stored override", async () => {
      const recurrenceId = "2026-07-17T09:00:00.000Z";
      loadedItem = {
        ...item,
        reactions: [{ emoji: "👍", count: 1, own: true, people: [] }],
        startsAt: "2026-07-01T09:00:00.000Z",
        endsAt: "2026-07-01T09:30:00.000Z",
        recurrence: {
          rrule: "FREQ=DAILY",
          dtstart: "2026-07-01T09:00:00.000Z",
          exdate: [],
        },
      };
      loadedOverride = {
        ...loadedItem,
        id: OVERRIDE_ID,
        reactions: [{ emoji: "❤️", count: 1, own: true, people: [] }],
        startsAt: "2026-07-17T11:00:00.000Z",
        endsAt: "2026-07-17T11:30:00.000Z",
        recurrence: null,
        recurringEventId: ITEM_ID,
        recurrenceId,
      };

      const detail = await loadSpaceItemDetail({
        request: testRequest(USER_ID),
        authority,
        user: { id: USER_ID, roles: ["user"] },
        cookieHeader: "session=test",
        authorizationHeader: "Bearer test",
        spaceId: SPACE_ID,
        itemId: ITEM_ID,
        occurrenceId: recurrenceId,
      });

      expect(detail.kind).toBe("ok");
      if (detail.kind !== "ok") return;
      expect(referenceCalls.at(-1)).toEqual({ caller: { cookie: "session=test", authorization: "Bearer test" }, authority });
      expect(detail.detail.item.reactions).toEqual([{ emoji: "❤️", count: 1, own: true, people: [] }]);
      expect(detail.detail.item.id).toBe(OVERRIDE_SHORT_ID);
      // The details name the event by its date, so they also say how its series repeats.
      expect(detail.detail.seriesRecurrence).toEqual(loadedItem.recurrence);
      expect(detail.detail.recurringContext).toEqual({
        seriesItemId: ITEM_SHORT_ID,
        recurrenceId,
        startsAt: "2026-07-17T11:00:00.000Z",
        endsAt: "2026-07-17T11:30:00.000Z",
        allDay: false,
        isOverride: true,
      });
      expect(detail.detail.commentTarget).toEqual({ itemId: ITEM_SHORT_ID, recurrenceId });
    });

    test("a writable event detail carries invitation context, including a failed read without a retry", async () => {
      permission = "write";
      loadedItem = { ...item, startsAt: "2026-07-01T09:00:00.000Z", endsAt: "2026-07-01T10:00:00.000Z" };
      const read = (mailIntegrationAvailable = true) =>
        loadSpaceItemDetail({
          request: testRequest(USER_ID),
          mailIntegrationAvailable,
          authority: null,
          user: { id: USER_ID, roles: ["user"] },
          spaceId: SPACE_ID,
          itemId: ITEM_ID,
        });
      const success = await read();
      expect(success.kind).toBe("ok");
      if (success.kind === "ok") expect(success.detail.invitationContext).toEqual(invitationContext);
      invitationFailed = true;
      const failed = await read();
      if (failed.kind !== "ok") throw new Error("Expected event detail");
      expect(failed.detail.invitationContext).toBeNull();
      expect(calls.filter((call) => call === "invitations.context")).toHaveLength(2);
      permission = "read";
      const readonly = await read();
      if (readonly.kind !== "ok") throw new Error("Expected event detail");
      expect(readonly.detail.invitationContext).toBeUndefined();
      expect(calls.filter((call) => call === "invitations.context")).toHaveLength(2);
      permission = "write";
      await read(false);
      expect(calls.filter((call) => call === "invitations.context")).toHaveLength(2);
    });

    test("invitation options start beside detail reads and forward tracing and cancellation", async () => {
      permission = "write";
      loadedItem = { ...item, startsAt: "2026-07-01T09:00:00.000Z", endsAt: "2026-07-01T10:00:00.000Z" };
      let release!: (value: never[]) => void;
      referencesPending = new Promise((resolve) => {
        release = resolve;
      });
      const controller = new AbortController();
      const pending = loadSpaceItemDetail({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        itemId: ITEM_ID,
        mailIntegrationAvailable: true,
        mailRequest: { signal: controller.signal, requestId: "request-one", traceparent: "trace-one", tracestate: "state-one" },
      });
      try {
        for (let turn = 0; turn < 30 && !invitationRequest; turn++) await Promise.resolve();
        expect(invitationRequest).toMatchObject({ requestId: "request-one", traceparent: "trace-one", tracestate: "state-one" });
        expect(invitationRequest?.signal?.aborted).toBe(false);
        controller.abort();
        expect(invitationRequest?.signal?.aborted).toBe(true);
      } finally {
        release([]);
        await pending;
      }
    });

    test("an invitation deadline leaves the context not loaded for the island", async () => {
      permission = "write";
      loadedItem = { ...item, startsAt: "2026-07-01T09:00:00.000Z", endsAt: "2026-07-01T10:00:00.000Z" };
      stallInvitations = true;
      const deadline = new AbortController();
      const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
      const pending = loadSpaceItemDetail({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        itemId: ITEM_ID,
        mailIntegrationAvailable: true,
      });
      try {
        for (let turn = 0; turn < 30 && !invitationRequest; turn++) await Promise.resolve();
        expect(timeout).toHaveBeenCalledWith((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 5);
        deadline.abort(new DOMException("Timed out", "TimeoutError"));
        const detail = await pending;
        if (detail.kind !== "ok") throw new Error("Expected event detail");
        expect(detail.detail.invitationContext).toBeUndefined();
      } finally {
        deadline.abort();
        timeout.mockRestore();
        await pending;
      }
    });

    test("a real HTTP listener answers slow Mail within the SSR budget without resetting the connection", async () => {
      permission = "write";
      loadedItem = { ...item, startsAt: "2026-07-01T09:00:00.000Z", endsAt: "2026-07-01T10:00:00.000Z" };
      stallInvitations = true;
      const server = Bun.serve({
        port: 0,
        idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
        fetch: async (request) =>
          Response.json(
            await loadSpaceItemDetail({
              request: testRequest(USER_ID),
              authority: null,
              user: { id: USER_ID, roles: ["user"] },
              spaceId: SPACE_ID,
              itemId: ITEM_ID,
              mailIntegrationAvailable: true,
              mailRequest: { signal: request.signal },
            }),
          ),
      });
      try {
        const started = performance.now();
        const response = await fetch(server.url, { signal: AbortSignal.timeout(REQUEST_IDLE_TIMEOUT_SECONDS * 1000) });
        const detail = await response.json();
        expect(response.status).toBe(200);
        expect(detail.kind).toBe("ok");
        expect(detail.detail.invitationContext).toBeUndefined();
        expect(performance.now() - started).toBeLessThan((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2);
        expect(invitationRequest?.signal?.aborted).toBe(true);
      } finally {
        await server.stop(true);
      }
    }, 15_000);

    test("fails closed before reading cursor or snapshot data", async () => {
      permission = "none";
      const state = await loadSpacesWorkspaceState({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        spaceShortId: SPACE_SHORT_ID,
        href: `/app/spaces/${SPACE_SHORT_ID}`,
      });

      expect(state.kind).toBe("accessDenied");
      expect(calls).not.toContain("cursor");
      expect(calls).not.toContain("space.getDetail");
    });

    test("detail loading rejects missing access and cross-space item ids before comments", async () => {
      permission = "none";
      const denied = await loadSpaceItemDetail({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        itemId: ITEM_ID,
      });
      expect(denied.kind).toBe("accessDenied");
      expect(calls).not.toContain("item.get");

      calls.splice(0);
      permission = "read";
      itemSpaceId = OTHER_SPACE_ID;
      const mismatched = await loadSpaceItemDetail({
        request: testRequest(USER_ID),
        authority: null,
        user: { id: USER_ID, roles: ["user"] },
        spaceId: SPACE_ID,
        itemId: ITEM_ID,
      });
      expect(mismatched.kind).toBe("notFound");
      expect(calls).toContain("item.get");
      expect(calls).not.toContain("comment.list");
    });
  });
}
