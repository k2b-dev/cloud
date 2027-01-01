import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { spacesService } from "../../service";
import * as mailIntegration from "../../service/mail-integration";
import * as overview from "../../service/overview";
import { spacesPublicResources } from "../../service/public-resources";
import * as grants from "../../service/space-grants";
import { defaultCalendarFilter } from "./_components/calendar/filter";
import * as workspaceState from "./_components/workspace/workspace-state";
import type { SpacesWorkspaceState } from "./_components/workspace/workspace-types";

const root = mkdtempSync(join(tmpdir(), "spaces-page-panel-context-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");
const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"] as const,
  provider: "local",
  profile: "user",
  givenname: "Test",
  sn: "Reader",
  displayName: "Test Reader",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const internalId = "22222222-2222-4222-8222-222222222222";
const now = "2026-10-18T08:00:00.000Z";
const state: Extract<SpacesWorkspaceState, { kind: "ok" }> = {
  kind: "ok",
  title: [{ title: "Launch" }],
  currentUserId: user.id,
  space: {
    id: "Space1",
    name: "Launch",
    description: null,
    color: "#3b82f6",
    icalToken: null,
    createdAt: now,
    updatedAt: now,
    columns: [],
    virtualColumns: [],
    tags: [],
    templates: [],
  },
  settings: { view: "list", hideSettings: false },
  currentView: "list",
  hasOverride: false,
  isAdmin: false,
  canWrite: false,
  query: "",
  icalBaseUrl: "https://cloud.test",
  eventCursor: null,
  snapshotDay: "2026-10-18",
  itemsResult: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 0 },
  kanbanBuckets: [],
  calendarView: "month",
  calendarDate: now,
  calendarFilter: defaultCalendarFilter,
  calendarRange: { from: now, to: "2026-11-18T08:00:00.000Z" },
  calendarItems: [],
  calendarTray: null,
  selectedItemDetail: null,
  wormholes: [],
};
let permission: "read" | "write";
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  permission = "read";
  spies.push(
    spyOn(grants, "loadSpaceGrants").mockImplementation(async () => [permission, permission]),
    spyOn(overview, "loadSpacesSidebar").mockResolvedValue({
      spaces: [],
      pinnedSpaceIds: [],
      recentSpaceIds: [],
      unlistedSpaceCount: 0,
      myWorkCount: 0,
    }),
    stubRailSnapshot(),
    spyOn(cloudServices, "get").mockResolvedValue("https://cloud.test"),
    spyOn(spacesPublicResources, "resolvePublicId").mockResolvedValue(internalId),
    spyOn(mailIntegration, "isMailInvitationIntegrationAvailable").mockResolvedValue(false),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
const request = (path = "/app/spaces/Space1") => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
    .use("*", async (c, next) => {
      const person = { ...user, roles: ["user"] as Array<"user">, provider: "local" as const, profile: "user" as const };
      c.set("user", person);
      c.set("actor", { kind: "user", user: person });
      c.set("accessSubject", { type: "user", userId: user.id });
      c.set("credentialKind", "oauth");
      c.set("credentialScopes", ["mail:read"]);
      c.set("runtime", {
        apps: [
          {
            id: "spaces",
            name: "Spaces",
            icon: "ti ti-box",
            description: "Fixture",
            routes: ["/app/spaces"],
            panel: { href: "/app/spaces/panel", label: "Spaces", icon: "ti ti-box" },
          },
        ],
      });
      await next();
    })
    .get("/app/spaces/:id", ...handler);
  return app.request(`https://cloud.test${path}`);
};

test("a page that shows a Space reports its public Space ID in shell data", async () => {
  spies.push(spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue(state));
  const response = await request();
  expect(response.status).toBe(200);
  const html = await response.text();
  const shell = JSON.parse(html.match(/id="cloud-shell-data" type="application\/json">([^<]*)/)![1]!);
  expect(shell.panel.context.scope).toEqual({ type: "spaces.space", id: state.space.id });
  expect(shell.panel.context.scope.id).not.toBe(internalId);
});

// The snapshot was taken two days before the deadline; the clock of the test run is long past it. The count of days
// holds for the whole day, also when less than a day and a half is left in its evening.
test.each([now, "2026-10-18T20:00:00.000Z"])(
  "an open task reads its due time against the snapshot's time %s, so the server and the first browser picture agree",
  async (snapshotAt) => {
    const item = {
      id: "Item01",
      spaceId: "Space1",
      columnId: "Col001",
      title: "Publish release",
      description: null,
      location: null,
      url: null,
      startsAt: null,
      endsAt: null,
      allDay: false,
      deadline: "2026-10-20T06:00:00.000Z",
      deadlineAllDay: false,
      estimatedDurationMinutes: null,
      activeBlockerCount: 0,
      priority: null,
      recurrence: null,
      recurringEventId: null,
      recurrenceId: null,
      rank: "1024",
      completedAt: null,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
      assignees: [],
      tags: [],
      claim: null,
    };
    spies.push(
      spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue({
        ...state,
        query: "item=Item01",
        snapshotAt,
        selectedItemDetail: {
          item,
          comments: { items: [], page: 1, perPage: 50, total: 0, hasNext: false },
          history: { rows: [], nextCursor: null },
          commentTarget: { itemId: item.id, recurrenceId: null },
          recurringContext: null,
          references: [],
          links: [],
          attachments: [],
          checklist: [],
          blockedBy: [],
          blocks: [],
        },
      }),
    );
    const html = await (await request("/app/spaces/Space1?item=Item01")).text();
    expect(html).toContain("Publish release");
    expect(html).toContain("in\u00a02\u00a0days");
    expect(html).not.toContain("Overdue");
  },
);

// The open item's head says where it stands among the list's rows ("2 of 3") already in the server's picture, with the
// arrows that lead nowhere off, so the browser's first picture is the same and nothing appears later (SSR = first render).
// The board's order is not known on the server: its slot is there, empty, and keeps its width.
const task = (id: string, title: string, deadline: string) => ({
  id,
  spaceId: "Space1",
  columnId: "Col001",
  title,
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: user.id,
  createdAt: now,
  updatedAt: now,
  assignees: [],
  tags: [],
  claim: null,
});
const three = [
  task("Item01", "Publish release", "2026-10-20T10:00:00.000Z"),
  task("Item02", "Write the notes", "2026-10-21T10:00:00.000Z"),
  task("Item03", "Tell the team", "2026-10-22T10:00:00.000Z"),
];
const openOver = (view: "list" | "kanban", open: (typeof three)[number]) =>
  spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue({
    ...state,
    currentView: view,
    settings: { ...state.settings, view },
    query: `view=${view}&item=${open.id}`,
    snapshotAt: now,
    itemsResult: { items: three, total: 3, page: 1, pageSize: 50, totalPages: 1 },
    selectedItemDetail: {
      item: open,
      comments: { items: [], page: 1, perPage: 50, total: 0, hasNext: false },
      history: { rows: [], nextCursor: null },
      commentTarget: { itemId: open.id, recurrenceId: null },
      recurringContext: null,
      references: [],
      links: [],
      attachments: [],
      checklist: [],
      blockedBy: [],
      blocks: [],
    },
  });
for (const view of ["list", "kanban"] as const) {
  test(`an open task over ${view} renders the shared header without step arrows, unset facts or access data`, async () => {
    spies.push(openOver(view, three[1]!));
    const html = await (await request(`/app/spaces/Space1?view=${view}&item=Item02`)).text();
    const head = html.slice(html.indexOf('class="it-dhead"'), html.indexOf("</header>", html.indexOf('class="it-dhead"')));
    expect(head).toContain("Write the notes");
    // A reader sees what is set, not what could be.
    expect(head).toContain("<dt>Status</dt>");
    for (const unset of ["Estimate", "Depends on"]) expect(head).not.toContain(unset);
    expect(head).not.toContain('class="it-pos"');
    expect(head).not.toContain("Previous task");
    expect(head).not.toContain("Next task");
    expect(html).not.toContain('aria-label="Who has access"');
  });
}
test("the Space is named once: by its entry in the sidebar and the phone bar, not again in the head", async () => {
  spies.push(spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue(state));
  const html = await (await request()).text();
  // The views keep the head. Search and filters stand first in the list's own scroll at every width.
  const tabs = html.indexOf('data-k2-part="Tabs"');
  const start = html.lastIndexOf('data-slot="head"', tabs);
  const list = html.indexOf("data-scroll-preserve=", tabs);
  const filters = html.indexOf('class="k2-filters"', list);
  expect(start).toBeGreaterThan(-1);
  expect(tabs).toBeGreaterThan(start);
  expect(list).toBeGreaterThan(tabs);
  expect(filters).toBeGreaterThan(list);
  expect(html.indexOf('data-statements="below"', list)).toBeGreaterThan(filters);
  const head = html.slice(start, list);
  // Seen, the head never names it again; for assistive technology the page's one h1 says it, visually hidden (axe
  // page-has-heading-one), and that h1 is the only place in the head with its name.
  expect(head.match(/>Launch</g)).toHaveLength(1);
  expect(head).toMatch(/<h1 class="sr-only sp-h1"[^>]*>Launch<\/h1>/);
  // The phone bar names it: its menu carries the Space's name.
  expect(html).toContain('data-cloud-workspace-navigation>{"label":"Launch"');
});

test("a writable Space with a long query still renders its primary command link", async () => {
  permission = "write";
  spies.push(
    spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue({
      ...state,
      query: `view=list&q=${"x".repeat(1990)}`,
      canWrite: true,
    }),
    spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([]),
  );
  const response = await request();
  expect(response.status).toBe(200);
  const html = await response.text();
  // the main action of the phone is a command link, so it also works before the page is live
  const primary = html.match(/<a\b[^>]*k2-fab[^>]*>/)?.[0];
  expect(primary?.match(/\bhref="([^"]*)"/)?.[1]).toContain("command=spaces.task.compose");
});

for (const kind of ["notFound", "accessDenied"] as const)
  test(`${kind} does not report a Space scope`, async () => {
    spies.push(spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue({ kind, title: "Unavailable", message: "Unavailable" }));
    const response = await request();
    expect(response.status).toBe(kind === "notFound" ? 404 : 403);
    expect(await response.text()).not.toContain('"type":"spaces.space"');
  });

test("the Space page passes the same capped authority to discovery and reference readers", async () => {
  const load = spyOn(workspaceState, "loadSpacesWorkspaceState").mockResolvedValue(state);
  spies.push(load);
  expect((await request()).status).toBe(200);
  const authority = load.mock.calls[0]?.[0].authority;
  expect(authority).toMatchObject({
    actor: { kind: "user", user: { id: user.id } },
    accessSubject: { type: "user", userId: user.id },
    credentialKind: "oauth",
    scopes: ["mail:read"],
  });
  expect(mailIntegration.isMailInvitationIntegrationAvailable).toHaveBeenCalledWith(authority);
});
