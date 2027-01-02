import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import { capabilityReviewRememberScope, capabilityReviewView } from "@k2b/cloud/capabilities";
import { capabilityCallFromTool } from "@k2b/cloud/capabilities/server";
import {
  assertCapabilityReview,
  assertDiscussionContainersPage,
  assertResourceOpenLink,
  assertResourceView,
  compileCapabilityManifest,
} from "@k2b/cloud/capabilities/testing";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CapabilityActionCallReviewSchema,
  type CapabilityActionDefinition,
  CapabilityActionReviewDataSchema,
  type CapabilityActionReviewResult,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityResultSchema,
  discussionsIssues,
  typeViewIssues,
  type User,
} from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { audit } from "@k2b/cloud/services";
import * as settings from "@k2b/cloud/services/settings";
import * as grants from "@/service/space-grants";
import { decodeSpacesCapabilityCursor, spacesCapabilities } from "./capabilities";
import {
  CalendarDestinationListInputSchema,
  CommentCreateInputSchema,
  CommentListDataSchema,
  EventCreateInputSchema,
  EventListDataSchema,
  EventUpdateInputSchema,
  SpaceBrowseDataSchema,
  SpaceDetailDataSchema,
  SpaceListInputSchema,
  TaskChecklistCreateInputSchema,
  TaskChecklistListDataSchema,
  TaskChecklistUpdateInputSchema,
  TaskCreateInputSchema,
  TaskListDataSchema,
  TaskListInputSchema,
  TaskUpdateInputSchema,
  TemplateCreateInputSchema,
  TemplateListDataSchema,
  TemplateListInputSchema,
  TemplateUpdateInputSchema,
} from "./capability-contracts";
import type { SpaceAssignableUser, SpaceComment, SpaceItem, SpaceItemTemplate, SpaceTag } from "./contracts";
import { withAuthority } from "./permissions.test-fixture";
import { spacesService } from "./service";
import { type ResourceTable, spacesPublicResources } from "./service/public-resources";

/** A review as people read it: its view's text, then its consequences such as "Deadline: {at}". */
const reviewText = (result: unknown): string => {
  const data = result && typeof result === "object" && "data" in result ? (result as { data: unknown }).data : undefined;
  const review = CapabilityActionCallReviewSchema.parse(data);
  const view = review.view ? blocksText(bindView(review.view, {}).blocks, { locale: review.locale, timeZone: "UTC" }) : "";
  return [view, ...(review.consequences ?? []).map((consequence) => consequence.text)].join("\n");
};

const userId = "11111111-1111-4111-8111-111111111111";
const serviceAccountId = "22222222-2222-4222-8222-222222222222";
const spaceUuid = "33333333-3333-4333-8333-333333333333";
const otherSpaceUuid = "44444444-4444-4444-8444-444444444444";
const columnUuid = "55555555-5555-4555-8555-555555555555";
const itemUuid = "66666666-6666-4666-8666-666666666666";
const blockerUuid = "99999999-9999-4999-8999-999999999999";
const commentUuid = "77777777-7777-4777-8777-777777777777";
const tagUuid = "88888888-8888-4888-8888-888888888888";
const spaceId = "Spc001";
const otherSpaceId = "Spc002";
const columnId = "Col001";
const itemId = "Itm001";
const blockerId = "Itm002";
const commentId = "Com001";
const tagId = "Tag001";
const attachmentId = "Att001";
const templateUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const templateId = "Tpl001";
const createdAt = "2026-08-02T08:00:00.000Z";

test("task progress guards its stored note at the capability input", () => {
  const schema = spacesCapabilities.actions["task.progress"].input;
  expect(schema.safeParse({ itemId, content: "Caption:\\nText" }).success).toBeFalse();
  for (const content of ["Caption:\nText", "Split on `\\n`"]) {
    expect(schema.parse({ itemId, content: `  ${content}  ` })).toEqual({ itemId, content });
  }
});

test("declares remembered approval for bounded Space changes", () => {
  const rememberable = (Object.entries(spacesCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
    .filter(([, action]) => action.approval === "rememberable" || ("policy" in action && action.policy && "silent" in action.policy))
    .map(([localId]) => localId)
    .sort();
  expect(rememberable).toEqual([
    "calendar-invitation.import",
    "calendar-invitation.response.commit",
    "comment.create",
    "event.create",
    "event.invitation.commit",
    "event.update",
    "item.reference.add",
    "item.reference.remove",
    "item.tags.set",
    "reaction.add",
    "reaction.remove",
    "task.blocker.add",
    "task.blocker.remove",
    "task.checklist.create",
    "task.checklist.update",
    "task.claim",
    "task.create",
    "task.progress",
    "task.release",
    "task.set-completed",
    "task.update",
    "template.create",
    "template.update",
  ]);
});

const user = {
  id: userId,
  uid: "spaces-user",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Spaces",
  sn: "User",
  displayName: "Spaces User",
  mail: "spaces@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const userContext = withAuthority({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId },
  user,
  locale: "en",
  requestId: "spaces-capability-test-request",
  origin: "assistant",
  target: { type: "spaces.space", id: spaceId },
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext);

const serviceAccountContext = withAuthority({
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: serviceAccountId,
      name: "Spaces resource account",
      owner: { kind: "resource", ref: { type: "spaces.space", id: spaceUuid } },
      access: "own",
      managedBy: null,
      status: "active",
      appId: "spaces",
      resourceType: "space",
      resourceId: spaceUuid,
      createdBy: null,
      createdAt,
    },
    delegatedUser: null,
    scopes: ["read"],
  },
  accessSubject: { type: "service_account", serviceAccountId },
  user: null,
  locale: "en",
  requestId: "spaces-capability-test-request",
  origin: "assistant",
  target: { type: "spaces.space", id: spaceId },
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext);

const space = {
  id: spaceUuid,
  name: "Product",
  description: "Product planning",
  color: "#3b82f6",
  icalToken: "private-token",
  createdAt,
  updatedAt: createdAt,
};

const task: SpaceItem = {
  id: itemUuid,
  spaceId: spaceUuid,
  columnId: columnUuid,
  title: "Ship capability",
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
  priority: "high",
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: userId,
  createdAt,
  updatedAt: createdAt,
  assignees: [],
  tags: [],
};

const event: SpaceItem = {
  ...task,
  title: "Capability review",
  startsAt: "2026-08-02T10:00:00.000Z",
  endsAt: "2026-08-02T11:00:00.000Z",
  deadline: null,
};

const comment: SpaceComment = {
  id: commentUuid,
  itemId: itemUuid,
  recurrenceId: null,
  userId,
  userName: user.displayName,
  userAvatarHash: "presentation-only",
  content: "Ready for review",
  createdAt,
  updatedAt: createdAt,
  canEdit: true,
  canDelete: true,
};

const tag: SpaceTag = { id: tagUuid, spaceId: spaceUuid, name: "Launch", color: "#22c55e" };

const weeklyTemplate: SpaceItemTemplate = {
  id: templateUuid,
  spaceId: spaceUuid,
  kind: "task",
  name: "Weekly report",
  icon: "ti ti-report",
  title: "Weekly report {{week}}",
  description: null,
  priority: "medium",
  tags: [tag],
  assignees: [],
  assignCreator: true,
  checklist: ["Collect numbers", "Send"],
  estimatedDurationMinutes: null,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: null,
  timeOfDay: null,
  dateRule: { type: "weekdays", weekdays: ["WE", "TH"] },
  createdAt,
  updatedAt: createdAt,
};

afterEach(() => {
  mock.restore();
  setSystemTime();
});

test("checklist updates require a change and preserve explicit false", () => {
  expect(TaskChecklistUpdateInputSchema.safeParse({ itemId, entryId: "Chk001" }).success).toBeFalse();
  expect(TaskChecklistUpdateInputSchema.parse({ itemId, entryId: "Chk001", completed: false }).completed).toBeFalse();
  expect(TaskChecklistCreateInputSchema.safeParse({ itemId, label: "  " }).success).toBeFalse();
});

test("calendar destination pagination keeps the legacy default and bounds pages", () => {
  expect(CalendarDestinationListInputSchema.parse({})).toEqual({ limit: 100 });
  expect(CalendarDestinationListInputSchema.safeParse({ limit: 101 }).success).toBeFalse();
});

test("compact Space browsing preserves effective permission without administrative metadata", async () => {
  spyOn(spacesService.space, "listWithPermission").mockResolvedValue({
    items: [{ ...space, permission: "write" }],
    page: 1,
    perPage: 25,
    total: 1,
    hasNext: false,
  });
  const result = await spacesCapabilities.queries["space.browse"].run(
    SpaceListInputSchema.parse({ minimumPermission: "write" }),
    userContext,
  );
  expect(result.ok).toBeTrue();
  if (!result.ok) return;
  expect(capabilityResultSchema(SpaceBrowseDataSchema).safeParse(result.data).success).toBeTrue();
  expect(result.data.data[0]).toMatchObject({ id: spaceId, name: space.name, permission: "write" });
  expect(result.data.data[0]).not.toHaveProperty("createdAt");
  expect(result.data.data[0]).not.toHaveProperty("color");
});

test("a Space lookup finishes before grants are resolved and a later entry checks again", async () => {
  const started = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<typeof space>();
  spyOn(spacesService.space, "get").mockImplementation(async () => {
    started.resolve();
    return lookup.promise;
  });
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const detail = spyOn(spacesService.space, "getDetail").mockResolvedValue({
    ...space,
    columns: [],
    virtualColumns: [],
    tags: [],
    templates: [],
  });
  const read = () => spacesCapabilities.queries["space.read"].run({ id: spaceId }, userContext);
  const pending = read();
  await started.promise;
  expect(permission).not.toHaveBeenCalled();
  permission.mockResolvedValue(["none", "none"]);
  lookup.resolve(space);
  expect(await pending).toMatchObject({ ok: false, error: { status: 404 } });
  expect(detail).not.toHaveBeenCalled();
  permission.mockResolvedValue(["read", "read"]);
  expect((await read()).ok).toBe(true);
  expect(detail).toHaveBeenCalledWith({ id: spaceUuid });
  expect(permission).toHaveBeenCalledTimes(2);
});

test("checklist list projects only label and checkmark and rejects events", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const get = spyOn(spacesService.item, "get").mockResolvedValue(task);
  const list = spyOn(spacesService.item.checklist, "list").mockResolvedValue([
    { id: "Chk001", label: "Review", completed: false, createdAt, updatedAt: createdAt },
  ]);
  const result = await spacesCapabilities.queries["task.checklist.list"].run({ itemId, limit: 25 }, userContext);
  expect(result.ok).toBeTrue();
  if (!result.ok) return;
  expect(capabilityResultSchema(TaskChecklistListDataSchema).safeParse(result.data).success).toBeTrue();
  expect(result.data.data).toEqual([{ id: "Chk001", label: "Review", completed: false }]);
  get.mockResolvedValue(event);
  expect((await spacesCapabilities.queries["task.checklist.list"].run({ itemId, limit: 25 }, userContext)).ok).toBeFalse();
  expect(list).toHaveBeenCalledTimes(1);
});

test("full item pages fit the envelope and expose inactivity plus readable columns", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.column, "list").mockResolvedValue({
    items: [{ id: columnUuid, spaceId: spaceUuid, name: "In progress", color: null, isDone: false, rank: "1" }],
    page: 1,
    perPage: 100,
    total: 1,
    hasNext: false,
  });
  const list = spyOn(spacesService.item, "listFiltered").mockResolvedValue({
    items: Array.from({ length: 100 }, () => task),
    page: 1,
    pageSize: 100,
    total: 101,
    totalPages: 2,
  });
  const result = await spacesCapabilities.queries["task.list"].run(
    TaskListInputSchema.parse({ spaceId, limit: 100, activity: "inactive" }),
    userContext,
  );
  expect(result.ok).toBeTrue();
  if (!result.ok) return;
  expect(capabilityResultSchema(TaskListDataSchema).safeParse(result.data).success).toBeTrue();
  expect(result.data.refs).toHaveLength(100);
  expect(result.data.data[0]?.columnName).toBe("In progress");
  expect(result.data.page?.hasMore).toBeTrue();
  expect(list.mock.calls[0]?.[0].filter.activity).toBe("inactive");
});

test.each(["UTC", "Europe/Berlin"])(
  "task list derives overdue in the configured %s timezone even without a deadline filter",
  async (timeZone) => {
    setSystemTime(new Date("2026-10-09T08:00:00Z"));
    spyOn(settings, "get").mockResolvedValue(timeZone);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    spyOn(spacesService.column, "list").mockResolvedValue({ items: [], page: 1, perPage: 100, total: 0, hasNext: false });
    const past = { ...task, deadline: "2026-10-08T15:00:00Z" };
    const list = spyOn(spacesService.item, "listFiltered").mockResolvedValue({
      items: [
        past,
        { ...past, completedAt: "2026-10-08T16:00:00Z" },
        { ...past, deadline: "2026-10-09T06:00:00Z" },
        { ...past, deadline: "2026-10-08T22:30:00Z" },
        { ...past, deadline: null },
      ],
      total: 5,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    });
    const result = await spacesCapabilities.queries["task.list"].run(TaskListInputSchema.parse({ spaceId }), userContext);
    if (!result.ok) throw new Error("Expected task list");
    const envelope = capabilityResultSchema(TaskListDataSchema).parse(result.data);
    expect(envelope.data.map((item) => item.overdue)).toEqual([true, false, false, timeZone === "UTC", false]);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ dateConfig: expect.objectContaining({ timeZone }) }));
  },
);

test("checklist changes keep task ownership and reject read-only actors before writing", async () => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  const create = spyOn(spacesService.item.checklist, "create").mockResolvedValue({
    ok: true,
    data: { id: "Chk001", label: "Review", completed: false, createdAt, updatedAt: createdAt },
  });
  const action = spacesCapabilities.actions["task.checklist.create"];
  const input = TaskChecklistCreateInputSchema.parse({ itemId, label: "Review" });
  expect((await action.run(input, userContext)).ok).toBeFalse();
  expect(create).not.toHaveBeenCalled();
  permission.mockResolvedValue(["write", "write"]);
  const result = await action.run(input, userContext);
  expect(result.ok).toBeTrue();
  if (!result.ok) return;
  expect(result.data.data).toEqual({ id: "Chk001", label: "Review", completed: false });
  expect(create.mock.calls[0]?.[0]).toMatchObject({ itemId: itemUuid, data: { label: "Review" } });
  await action.run(TaskChecklistCreateInputSchema.parse({ itemId, label: "Review", completed: true }), userContext);
  expect(create.mock.calls[1]?.[0]).toMatchObject({ data: { label: "Review", completed: true } });
});

test("task list fits escaped maximum previews without skipping rows", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.column, "list").mockResolvedValue({ items: [], page: 1, perPage: 100, total: 0, hasNext: false });
  spyOn(spacesService.item, "listFiltered").mockResolvedValue({
    items: Array.from({ length: 100 }, () => ({
      ...task,
      title: "\u0001".repeat(200),
      description: "\u0001".repeat(1000),
      assignees: Array.from({ length: 11 }, () => ({
        id: userId,
        kind: "user" as const,
        displayName: "\u0001".repeat(100),
        avatarHash: null,
      })),
    })),
    page: 1,
    pageSize: 100,
    total: 100,
    totalPages: 1,
  });
  const result = await spacesCapabilities.queries["task.list"].run(TaskListInputSchema.parse({ spaceId, limit: 100 }), userContext);
  if (!result.ok) throw new Error("Expected bounded task page");
  expect(result.data.data).toHaveLength(100);
  expect(result.data.data[0]?.descriptionTruncated).toBeTrue();
  expect(result.data.data[0]?.assignees.length).toBeLessThan(3);
  expect(result.data.data[0]?.assigneeCount).toBe(11);
  expect(result.data.data[0]?.relationsTruncated).toBeTrue();
  expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
  expect(capabilityResultSchema(TaskListDataSchema).safeParse(result.data).success).toBeTrue();
});

test("item.read and reaction actions bound reactor names within the result budget", async () => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  // Profile names may hold 5,000 bytes; three of them on each of 20 emoji exceed the budget unbounded.
  const people = Array.from({ length: 3 }, () => ({ kind: "user" as const, id: userId, displayName: "\u0001".repeat(5000) }));
  const reactions = Array.from({ length: 20 }, (_, index) => ({
    emoji: String.fromCodePoint(0x1f600 + index),
    count: 4,
    own: true,
    people,
  }));
  spyOn(spacesService.item, "get").mockResolvedValue({ ...task, reactions });
  spyOn(spacesService.item.reactions, "add").mockResolvedValue({ ok: true, data: { reactions } });
  const read = await spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext);
  const added = await spacesCapabilities.actions["reaction.add"].run({ itemId, emoji: "👍" }, userContext);
  for (const [result, schema] of [
    [read, spacesCapabilities.queries["item.read"].data],
    [added, spacesCapabilities.actions["reaction.add"].data],
  ] as const) {
    if (!result.ok) throw new Error("Expected a bounded result");
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
    expect(capabilityResultSchema(schema).safeParse(result.data).success).toBeTrue();
  }
  if (read.ok) expect(read.data.data).toMatchObject({ relationsTruncated: true });
});

test("item.read of a fully populated task keeps reaction counts within the result budget", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue({ ...space, name: "\u0001".repeat(100) });
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const escaped = (length: number) => "\u0001".repeat(length);
  const people = Array.from({ length: 3 }, () => ({ kind: "user" as const, id: userId, displayName: escaped(200) }));
  spyOn(spacesService.item, "get").mockResolvedValue({
    ...task,
    title: escaped(200),
    description: escaped(5000),
    assignees: Array.from({ length: 100 }, () => ({ kind: "user" as const, id: userId, displayName: escaped(200), avatarHash: null })),
    tags: Array.from({ length: 100 }, () => ({ ...tag, name: escaped(100) })),
    reactions: Array.from({ length: 20 }, (_, index) => ({ emoji: String.fromCodePoint(0x1f600 + index), count: 4, own: false, people })),
  });
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  const read = await spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext);
  if (!read.ok) throw new Error("Expected a bounded item");
  expect(Buffer.byteLength(JSON.stringify(read.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
  expect(read.data.data).toMatchObject({
    relationsTruncated: true,
    reactions: expect.arrayContaining([{ emoji: "😀", count: 4, own: false, people: [] }]),
  });
});

test.each(["task.list", "event.list"] as const)("%s keeps a full page of maximum reactions within the result budget", async (id) => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.column, "list").mockResolvedValue({ items: [], page: 1, perPage: 100, total: 0, hasNext: false });
  const people = Array.from({ length: 3 }, () => ({ kind: "user" as const, id: userId, displayName: "\u0001".repeat(200) }));
  spyOn(spacesService.item, "listFiltered").mockResolvedValue({
    items: Array.from({ length: 100 }, () => ({
      ...(id === "task.list" ? task : event),
      description: "\u0001".repeat(1000),
      reactions: Array.from({ length: 20 }, (_, index) => ({ emoji: String.fromCodePoint(0x1f600 + index), count: 99, own: true, people })),
    })),
    page: 1,
    pageSize: 100,
    total: 100,
    totalPages: 1,
  });
  const query = spacesCapabilities.queries[id];
  const result = await query.run(query.input.parse({ spaceId, limit: 100 }), userContext);
  if (!result.ok) throw new Error("Expected bounded item page");
  expect(result.data.data).toHaveLength(100);
  // Lists carry counts only; item.read names the people.
  expect(result.data.data[0]?.reactions?.[0]).toEqual({ emoji: "😀", count: 99, own: true });
  expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
  expect(capabilityResultSchema(query.data).safeParse(result.data).success).toBeTrue();
});

test.each(["task.list", "event.list"] as const)("%s reports total assignees independently of the relation preview", async (id) => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.column, "list").mockResolvedValue({ items: [], page: 1, perPage: 100, total: 0, hasNext: false });
  const item = id === "task.list" ? task : event;
  spyOn(spacesService.item, "listFiltered").mockResolvedValue({
    items: [11, 2, 0].map((count) => ({
      ...item,
      assignees: Array.from({ length: count }, (_, index) => ({
        id: userId,
        kind: index === 0 ? ("service_account" as const) : ("user" as const),
        displayName: `Assignee ${index}`,
        avatarHash: null,
      })),
    })),
    page: 1,
    pageSize: 25,
    total: 3,
    totalPages: 1,
  });
  const query = spacesCapabilities.queries[id];
  const result = await query.run(query.input.parse({ spaceId }), userContext);
  if (!result.ok) throw new Error("Expected item page");
  const envelope = capabilityResultSchema(query.data).parse(result.data);
  expect(envelope.data[0]?.assignees[0]?.kind).toBe("service_account");
  expect(
    envelope.data.map(({ assignees, assigneeCount, relationsTruncated }) => ({
      assignees: assignees.length,
      assigneeCount,
      relationsTruncated,
    })),
  ).toEqual([
    { assignees: 3, assigneeCount: 11, relationsTruncated: true },
    { assignees: 2, assigneeCount: 2, relationsTruncated: false },
    { assignees: 0, assigneeCount: 0, relationsTruncated: false },
  ]);
});

test("blocker add returns a readable blocker ref matching its declared result schema", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.item, "get").mockImplementation(async ({ id }) => (id === blockerUuid ? { ...task, id: blockerUuid } : task));
  const dependency = { blocker: { id: blockerUuid, spaceId: spaceUuid, title: task.title, completedAt: null }, createdAt };
  const add = spyOn(spacesService.item.dependencies, "add").mockResolvedValue({ ok: true, data: dependency });
  spyOn(spacesPublicResources, "projectTaskDependencies").mockResolvedValue([
    { ...dependency, blocker: { ...dependency.blocker, id: blockerId, spaceId } },
  ]);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  const action = spacesCapabilities.actions["task.blocker.add"];
  const result = await action.run(action.input.parse({ itemId, blockerItemId: blockerId }), userContext);
  if (!result.ok) throw new Error("Expected saved blocker");
  expect(add).toHaveBeenCalledTimes(1);
  const envelope = capabilityResultSchema(action.data).parse(result.data);
  expect(envelope.data.blocker.ref).toEqual({ type: "spaces.item", id: blockerId });
});

test.each([
  ["item.read", () => spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext)],
  ["item.search", () => spacesCapabilities.queries["item.search"].run({ query: "Ship", tags: [], limit: 5 }, userContext)],
  [
    "item.link-candidate.search",
    () => spacesCapabilities.queries["item.link-candidate.search"].run({ query: "Ship", limit: 5 }, userContext),
  ],
  [
    "item.reference.find",
    () =>
      spacesCapabilities.queries["item.reference.find"].run({ ref: { type: "mail.conversation", id: "Conv01" }, limit: 5 }, userContext),
  ],
] as const)("%s bounds long item previews to its declared result schema", async (id, run) => {
  const item = { ...task, description: "d".repeat(5000) };
  spyOn(spacesService.item, "get").mockResolvedValue(item);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.space, "list").mockResolvedValue({ items: [space], page: 1, perPage: 25, total: 1, hasNext: false });
  spyOn(spacesService.item, "searchAcross").mockResolvedValue([{ item, space }]);
  spyOn(spacesService.item.references, "findItemIds").mockResolvedValue([itemUuid]);
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  const query = spacesCapabilities.queries[id];
  const result = await run();
  if (!result.ok) throw new Error("Expected readable item");
  expect(capabilityResultSchema(query.data).safeParse(result.data).success).toBeTrue();
});

test.each([
  [
    "task.create",
    () => spacesCapabilities.actions["task.create"].run({ columnId, title: task.title, description: "d".repeat(5000) }, userContext),
  ],
  ["task.update", () => spacesCapabilities.actions["task.update"].run({ itemId, description: "d".repeat(5000) }, userContext)],
  ["task.set-completed", () => spacesCapabilities.actions["task.set-completed"].run({ itemId, completed: true }, userContext)],
  [
    "event.create",
    () =>
      spacesCapabilities.actions["event.create"].run(
        { columnId, title: event.title, startsAt: event.startsAt!, endsAt: event.endsAt!, description: "d".repeat(5000) },
        userContext,
      ),
  ],
  ["event.update", () => spacesCapabilities.actions["event.update"].run({ itemId, description: "d".repeat(5000) }, userContext)],
  ["item.tags.set", () => spacesCapabilities.actions["item.tags.set"].run({ itemId, tagIds: [] }, userContext)],
] as const)("%s with a full description returns a valid reference preview", async (id, run) => {
  const item = { ...(id.startsWith("event.") ? event : task), description: "d".repeat(5000) };
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.item, "get").mockResolvedValue(item);
  spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: item });
  spyOn(spacesService.item, "update").mockResolvedValue({ ok: true, data: item });
  spyOn(spacesService.item, "setCompleted").mockResolvedValue({ ok: true, data: item });
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  const result = await run();
  if (!result.ok) throw new Error("Expected changed item");
  expect(capabilityResultSchema(spacesCapabilities.actions[id].data).safeParse(result.data).success).toBeTrue();
  expect(result.data.data.description).toHaveLength(5000);
});

test("item reference listing keeps all links within the result reference limit", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  const references = Array.from({ length: 100 }, (_, index) => ({
    ref: { type: "mail.conversation", id: `Conv${index.toString().padStart(2, "0")}` },
    label: `Conversation ${index}`,
    createdAt,
  }));
  spyOn(spacesService.item.references, "list").mockResolvedValue(references);

  const query = spacesCapabilities.queries["item.reference.list"];
  const result = await query.run(query.input.parse({ itemId }), userContext);
  if (!result.ok) throw new Error("Expected item references");
  expect(capabilityResultSchema(query.data).safeParse(result.data).success).toBeTrue();
  expect(result.data.data).toHaveLength(100);
  expect(result.data.data).toEqual(references);
  expect(result.data.refs).toHaveLength(100);
  expect(result.data.refs?.[0]).toMatchObject({ type: "spaces.item", id: itemId, title: task.title });
});

test("tasks blocked by one task paginate within the declared result schema", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  const dependent = { dependent: { id: itemUuid, spaceId: spaceUuid, title: task.title, completedAt: null }, createdAt };
  spyOn(spacesService.item.dependencies, "listBlocks").mockResolvedValue(Array.from({ length: 101 }, () => dependent));
  const listPage = spyOn(spacesService.item.dependencies, "listBlocksPage")
    .mockResolvedValueOnce({ items: Array.from({ length: 100 }, () => dependent), page: 1, perPage: 100, total: 101, hasNext: true })
    .mockResolvedValueOnce({ items: [dependent], page: 2, perPage: 100, total: 101, hasNext: false });
  spyOn(spacesPublicResources, "projectTaskDependents").mockImplementation(async (entries) =>
    entries.map((entry) => ({
      ...entry,
      dependent: { ...entry.dependent, id: itemId, spaceId },
    })),
  );
  const query = spacesCapabilities.queries["task.blocks.list"];
  const first = await query.run(query.input.parse({ itemId }), userContext);
  if (!first.ok) throw new Error("Expected dependent page");
  expect(capabilityResultSchema(query.data).safeParse(first.data).success).toBeTrue();
  expect(first.data.data).toHaveLength(100);
  if (!first.data.page?.hasMore) throw new Error("Expected dependent continuation");
  const second = await query.run(query.input.parse({ itemId, cursor: first.data.page.nextCursor }), userContext);
  if (!second.ok) throw new Error("Expected last dependent page");
  expect(capabilityResultSchema(query.data).safeParse(second.data).success).toBeTrue();
  expect(second.data.data).toHaveLength(1);
  expect(second.data.page).toEqual({ hasMore: false });
  expect(listPage).toHaveBeenLastCalledWith({ blockerItemId: itemUuid, page: 2, perPage: 100 });
});

test("checklist delete review resolves the label within the current task", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  spyOn(spacesService.item.checklist, "list").mockResolvedValue([
    { id: "Chk001", label: "Current label", completed: false, createdAt, updatedAt: createdAt },
  ]);
  const action = spacesCapabilities.actions["task.checklist.delete"];
  const review = await action.review({ itemId, entryId: "Chk001" }, userContext);
  expect(review.ok).toBeTrue();
  if (review.ok) expect(review.data.details).toContainEqual({ label: "Checklist entry", value: "Current label" });
  expect((await action.review({ itemId, entryId: "Chk002" }, userContext)).ok).toBeFalse();
});

describe("deleting an event of a series", () => {
  const series: SpaceItem = { ...event, recurrence: { rrule: "FREQ=WEEKLY", dtstart: event.startsAt!, exdate: [] } };
  const changed: SpaceItem = {
    ...event,
    startsAt: "2026-08-09T12:00:00.000Z",
    endsAt: "2026-08-09T13:00:00.000Z",
    recurringEventId: blockerUuid,
    recurrenceId: "2026-08-09T10:00:00.000Z",
  };
  const action = spacesCapabilities.actions["item.delete"];
  const prepare = (item: SpaceItem) => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "get").mockResolvedValue(item);
    spyOn(spacesService.item, "getRecurringOverride").mockResolvedValue(null);
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    return {
      remove: spyOn(spacesService.item, "remove").mockResolvedValue({ ok: true, data: undefined }),
      isRemovalOutdated: spyOn(spacesService.item, "isRemovalOutdated").mockResolvedValue(false),
      removeRecurrence: spyOn(spacesService.item, "removeRecurrence").mockResolvedValue({
        ok: true,
        data: { removed: true, seriesDeleted: false },
      }),
    };
  };
  const message = async (input: Parameters<typeof action.review>[0], context = userContext) => {
    const review = await action.review(input, context);
    return review.ok ? review.data.message : null;
  };
  const occurrence = { recurrenceId: "2026-08-09T10:00:00.000Z", scope: "this" as const };

  test("says that all events go away for a series, and only one for a changed event", async () => {
    prepare(series);
    expect(await message({ itemId })).toContain("with all its events, also the ones that were changed on their own");
    expect(await message({ itemId }, { ...userContext, locale: "de" })).toContain("mit allen Terminen endgültig löschen");
    expect(await message({ itemId, occurrence })).toContain("Permanently delete only the event “");
    expect(await message({ itemId, occurrence: { ...occurrence, scope: "following" } })).toContain("and all following events");
    prepare(changed);
    expect(await message({ itemId })).toContain("Permanently delete only the event “");
  });

  test("deletes only the named events of the series", async () => {
    const calls = prepare(series);
    const result = await action.run(action.input.parse({ itemId, occurrence }), userContext);
    expect(result).toMatchObject({ ok: true, data: { summary: expect.stringContaining("from its series") } });
    expect(calls.removeRecurrence).toHaveBeenCalledWith(expect.objectContaining({ id: itemUuid, data: occurrence }));
    expect(calls.remove).not.toHaveBeenCalled();
    const whole = await action.run(action.input.parse({ itemId }), userContext);
    expect(whole).toMatchObject({ ok: true, data: { summary: expect.stringContaining("with all its events") } });
  });

  test("names the series the event was read from, and refuses another one before anybody approves", async () => {
    const calls = prepare(series);
    const seen = { rrule: series.recurrence!.rrule, dtstart: series.recurrence!.dtstart };
    const named = { ...occurrence, expectedRecurrence: seen };
    expect((await action.review({ itemId, occurrence: named }, userContext)).ok).toBeTrue();
    expect((await action.run(action.input.parse({ itemId, occurrence: named }), userContext)).ok).toBeTrue();
    expect(calls.removeRecurrence).toHaveBeenCalledWith(expect.objectContaining({ data: named }));
    expect(calls.isRemovalOutdated).toHaveBeenCalledWith({ id: itemUuid, data: named });
    const conflict = { ok: false, error: { code: "RECURRENCE_CONFLICT", status: 409 } };
    calls.isRemovalOutdated.mockResolvedValue(true);
    expect(await action.review({ itemId, occurrence: named }, userContext)).toMatchObject(conflict);
    const refused = { ok: false as const, status: 409 as const, code: "RECURRENCE_CONFLICT" as const, error: "Repetition changed" };
    calls.removeRecurrence.mockResolvedValue(refused);
    expect(await action.run(action.input.parse({ itemId, occurrence: named }), userContext)).toMatchObject(conflict);
    // The series stopped since: the item is a single event now.
    prepare(event);
    expect(await action.review({ itemId, occurrence: named }, userContext)).toMatchObject(conflict);
    expect(await action.run(action.input.parse({ itemId, occurrence: named }), userContext)).toMatchObject(conflict);
  });

  test("refuses an occurrence for an item that is not part of a series", async () => {
    const calls = prepare(event);
    expect((await action.review({ itemId, occurrence }, userContext)).ok).toBeFalse();
    expect((await action.run(action.input.parse({ itemId, occurrence }), userContext)).ok).toBeFalse();
    expect(calls.removeRecurrence).not.toHaveBeenCalled();
    expect(calls.remove).not.toHaveBeenCalled();
  });
});

test("Space list and browse retain every row under escaped description budgets", async () => {
  spyOn(spacesService.space, "listWithPermission").mockResolvedValue({
    items: Array.from({ length: 100 }, () => ({
      ...space,
      name: "\u0001".repeat(100),
      description: "\u0001".repeat(500),
      permission: "read" as const,
    })),
    page: 1,
    perPage: 100,
    total: 101,
    hasNext: true,
  });
  for (const id of ["space.list", "space.browse"] as const) {
    const result = await spacesCapabilities.queries[id].run(SpaceListInputSchema.parse({ limit: 100 }), userContext);
    if (!result.ok) throw new Error("Expected Space page");
    expect(result.data.data).toHaveLength(100);
    expect(result.data.data[0]?.descriptionTruncated).toBeTrue();
    expect(result.data.page?.hasMore).toBeTrue();
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
  }
});

const publicIds: Record<ResourceTable, Map<string, string>> = {
  spaces: new Map([
    [spaceUuid, spaceId],
    [otherSpaceUuid, otherSpaceId],
    ["00000000-0000-4000-8000-000000000003", "third1"],
  ]),
  columns: new Map([[columnUuid, columnId]]),
  items: new Map([
    [itemUuid, itemId],
    [blockerUuid, blockerId],
  ]),
  checklist: new Map(),
  comments: new Map([[commentUuid, commentId]]),
  tags: new Map([[tagUuid, tagId]]),
  wormholes: new Map(),
  templates: new Map([[templateUuid, templateId]]),
};

beforeEach(() => {
  spyOn(settings, "get").mockResolvedValue("UTC");
  spyOn(spacesService.column, "get").mockResolvedValue({
    id: columnUuid,
    spaceId: spaceUuid,
    name: "In progress",
    color: null,
    rank: "1024",
    isDone: false,
  });
  const requiredPublicId = (table: ResourceTable, internalId: string): string => {
    const value = publicIds[table].get(internalId);
    if (!value) throw new Error(`Missing ${table} public ID for ${internalId}`);
    return value;
  };
  spyOn(spacesPublicResources, "resolvePublicId").mockImplementation(async (table, value) => {
    for (const [internal, short] of publicIds[table]) if (short === value) return internal;
    return null;
  });
  spyOn(spacesPublicResources, "resolvePublicIds").mockImplementation(async (table, values) => {
    const resolved = values.map((value) => [...publicIds[table]].find(([, short]) => short === value)?.[0]);
    return resolved.every(Boolean) ? (resolved as string[]) : null;
  });
  spyOn(spacesPublicResources, "resolveSpacePublicIds").mockImplementation(async (table, internalSpaceId, values) => {
    if (internalSpaceId !== spaceUuid) return null;
    const resolved = values.map((value) => [...publicIds[table]].find(([, short]) => short === value)?.[0]);
    return resolved.every(Boolean) ? (resolved as string[]) : null;
  });
  spyOn(spacesPublicResources, "projectSpaces").mockImplementation(async (items) =>
    items.map((item) => ({ ...item, id: requiredPublicId("spaces", item.id) })),
  );
  spyOn(spacesPublicResources, "projectColumns").mockImplementation(async (items) =>
    items.map((item) => ({
      ...item,
      id: requiredPublicId("columns", item.id),
      spaceId: requiredPublicId("spaces", item.spaceId),
    })),
  );
  spyOn(spacesPublicResources, "projectTags").mockImplementation(async (items) =>
    items.map((item) => ({
      ...item,
      id: requiredPublicId("tags", item.id),
      spaceId: requiredPublicId("spaces", item.spaceId),
    })),
  );
  spyOn(spacesPublicResources, "projectItems").mockImplementation(async (items) =>
    items.map((item) => ({
      ...item,
      id: requiredPublicId("items", item.id),
      spaceId: requiredPublicId("spaces", item.spaceId),
      columnId: requiredPublicId("columns", item.columnId),
      tags: item.tags?.map((itemTag) => ({
        ...itemTag,
        id: requiredPublicId("tags", itemTag.id),
        spaceId: requiredPublicId("spaces", itemTag.spaceId),
      })),
    })),
  );
  spyOn(spacesPublicResources, "projectTemplates").mockImplementation(async (items) =>
    items.map((item) => ({
      ...item,
      id: requiredPublicId("templates", item.id),
      spaceId: requiredPublicId("spaces", item.spaceId),
      tags: item.tags.map((templateTag) => ({
        ...templateTag,
        id: requiredPublicId("tags", templateTag.id),
        spaceId: requiredPublicId("spaces", templateTag.spaceId),
      })),
    })),
  );
  spyOn(spacesPublicResources, "projectComments").mockImplementation(async (items) =>
    items.map((item) => ({
      ...item,
      id: requiredPublicId("comments", item.id),
      itemId: requiredPublicId("items", item.itemId),
    })),
  );
});

describe("spaces capabilities", () => {
  test("returns final capability errors in the caller locale", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["none", "none"]);
    const result = await spacesCapabilities.queries["space.read"].run(
      { id: spaceId },
      { ...serviceAccountContext, locale: "de-CH", actor: { ...serviceAccountContext.actor, scopes: [] } },
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: "Der Space wurde nicht gefunden" },
    });
  });

  test("compiles calendar integration inputs into the registered manifest", () => {
    const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
    expect(manifest.queries.some((query) => query.localId === "calendar-invitation.preview")).toBeTrue();
    expect(manifest.actions.some((action) => action.localId === "calendar-invitation.import")).toBeTrue();
    expect(manifest.actions.some((action) => action.localId === "event.invitation.prepare")).toBeTrue();
  });

  test("lists only writable calendar destinations without accepting Mail ownership state", async () => {
    const list = spyOn(spacesService.space, "list").mockResolvedValue({
      items: [space],
      page: 1,
      perPage: 100,
      total: 1,
      hasNext: false,
    });

    const result = await spacesCapabilities.queries["calendar-destination.list"].run({ limit: 100 }, userContext);

    expect(list).toHaveBeenCalledWith({
      subject: userContext.accessSubject,
      requiredLevel: "write",
      pagination: { page: 1, perPage: 100 },
    });
    expect(result).toEqual({
      ok: true,
      data: {
        page: { hasMore: false },
        data: [
          {
            id: spaceId,
            ref: { type: "spaces.space", id: spaceId },
            name: space.name,
            color: space.color,
            links: [{ rel: "open", href: `/app/spaces/${spaceId}` }],
          },
        ],
        refs: [
          {
            type: "spaces.space",
            id: spaceId,
            title: space.name,
            preview: space.description,
            icon: "ti ti-layout-kanban",
          },
        ],
      },
    });
  });

  test("declares the complete bounded v1 surface and safety metadata", () => {
    expect(Object.keys(spacesCapabilities.types).sort()).toEqual(["comment", "item", "space"]);
    expect(Object.keys(spacesCapabilities.queries).sort()).toEqual([
      "calendar-destination.list",
      "calendar-invitation.preview",
      "calendar-invitation.response.prepare",
      "calendar.events",
      "calendar.list",
      "comment.list",
      "comment.read",
      "event.agenda",
      "event.list",
      "item.link-candidate.search",
      "item.read",
      "item.reference.find",
      "item.reference.list",
      "item.search",
      "space.activity",
      "space.assignee.list",
      "space.browse",
      "space.containers",
      "space.list",
      "space.read",
      "space.search",
      "task.blocker.list",
      "task.blocks.list",
      "task.checklist.list",
      "task.focus",
      "task.list",
      "task.work.read",
      "template.list",
      "template.read",
      "today",
    ]);
    expect(Object.keys(spacesCapabilities.actions).sort()).toEqual([
      "calendar-invitation.import",
      "calendar-invitation.response.commit",
      "comment.create",
      "comment.delete",
      "comment.update",
      "event.create",
      "event.invitation.commit",
      "event.invitation.prepare",
      "event.update",
      "item.delete",
      "item.reference.add",
      "item.reference.remove",
      "item.tags.set",
      "reaction.add",
      "reaction.remove",
      "task.blocker.add",
      "task.blocker.remove",
      "task.checklist.create",
      "task.checklist.delete",
      "task.checklist.update",
      "task.claim",
      "task.create",
      "task.progress",
      "task.release",
      "task.set-completed",
      "task.update",
      "template.create",
      "template.delete",
      "template.update",
    ]);
    expect(spacesCapabilities.queries["space.list"].description).toContain("Normal entry for Space-scoped work");
    expect(spacesCapabilities.queries["item.search"].description).toContain("Direct cross-Space entry");
    expect(spacesCapabilities.queries["item.link-candidate.search"].description).toContain("before item.reference.add");
    expect(spacesCapabilities.queries["calendar-invitation.preview"].description).toContain("Start a Mail-to-Spaces invitation flow");
    expect(
      Object.entries(spacesCapabilities.actions)
        .filter(([, action]) => "review" in action && action.review)
        .map(([id]) => id)
        .sort(),
    ).toEqual([
      "calendar-invitation.import",
      "calendar-invitation.response.commit",
      "comment.create",
      "comment.delete",
      "comment.update",
      "event.create",
      "event.invitation.commit",
      "event.update",
      "item.delete",
      "item.reference.add",
      "item.reference.remove",
      "item.tags.set",
      "reaction.add",
      "reaction.remove",
      "task.blocker.add",
      "task.blocker.remove",
      "task.checklist.create",
      "task.checklist.delete",
      "task.checklist.update",
      "task.claim",
      "task.create",
      "task.progress",
      "task.release",
      "task.set-completed",
      "task.update",
      "template.create",
      "template.delete",
      "template.update",
    ]);
    expect(spacesCapabilities.actions["task.create"]).toMatchObject({
      destructive: false,
      openWorld: false,
      idempotency: "required",
    });
    expect(spacesCapabilities.actions["comment.delete"]).toMatchObject({
      destructive: true,
      openWorld: false,
      idempotency: "required",
    });
  });

  test("exposes bounded assignable members through the existing write boundary", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const listAssignable = spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([
      {
        id: userId,
        kind: "user",
        displayName: user.displayName,
        avatarHash: null,
        uid: "spaces-user",
        description: "spaces-user · direct access",
      },
      {
        id: blockerUuid,
        kind: "service_account",
        serviceAccountOwner: "organization",
        serviceAccountKind: "agent",
        displayName: "Spaces agent",
        avatarHash: null,
        uid: "Spaces agent",
        description: "agent · direct access",
      },
    ]);

    const result = await spacesCapabilities.queries["space.assignee.list"].run({ spaceId, query: "Spaces", limit: 5 }, userContext);

    expect(listAssignable).toHaveBeenCalledWith({ spaceId: spaceUuid, search: "Spaces", limit: 5 });
    expect(result).toEqual({
      ok: true,
      data: {
        data: [
          {
            id: userId,
            kind: "user",
            displayName: user.displayName,
            description: "spaces-user · direct access",
          },
          {
            id: blockerUuid,
            kind: "service_account",
            serviceAccountOwner: "organization",
            serviceAccountKind: "agent",
            displayName: "Spaces agent",
            description: "agent · direct access",
          },
        ],
      },
    });
  });

  test("uses agent-oriented calendar creation wording", () => {
    expect(spacesCapabilities.actions["event.create"].title).toBe("Create calendar event");
    expect(spacesCapabilities.actions["event.create"].description).toContain("calendar event");
    expect(spacesCapabilities.actions["event.create"].idempotency).toBe("required");
    expect(spacesCapabilities.actions["calendar-invitation.import"].title).toBe("Import calendar invitation");
  });

  // The search of Spaces from the sidebar (head rule, 29.11.) must find a Space by its name first: Cloud's search ranks
  // the app's results by their priority alone, highest first and stable (packages/cloud/src/api/search.ts:97), and
  // tasks and events come with 8. A Space whose name is the query comes first; others keep their place behind the items.
  test("a Space whose name is the query ranks above the tasks and events that name it", async () => {
    const planning = { ...space, name: "Planning" };
    const other = { ...space, id: "00000000-0000-4000-8000-0000000000f2", name: "Planning archive" };
    publicIds.spaces.set(other.id, "SpaceArc");
    spyOn(spacesService.space, "listWithPermission").mockResolvedValue({
      items: [
        { ...other, permission: "read" },
        { ...planning, permission: "read" },
      ],
      page: 1,
      perPage: 5,
      total: 2,
      hasNext: false,
    });
    spyOn(spacesService.item, "searchAcross").mockResolvedValue([{ item: { ...task, title: "Weekly planning" }, space: planning }]);
    const views = async (name: "space.search" | "item.search") => {
      const result = await spacesCapabilities.queries[name].run({ query: " planning ", tags: [], limit: 5 }, userContext);
      if (!result.ok) throw new Error("search failed");
      return result.data.data;
    };
    // the providers' results in the order Cloud collects them, then its ranking (search.ts:97)
    const ranked = [...(await views("item.search")), ...(await views("space.search"))].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );
    expect(ranked.map((view) => view.title)).toEqual(["Planning", "Weekly planning", "Planning archive"]);
    publicIds.spaces.delete(other.id);
  });

  test("keeps Space and item search as focused Universal Search providers", async () => {
    const listSpaces = spyOn(spacesService.space, "listWithPermission").mockResolvedValue({
      items: [{ ...space, permission: "read" }],
      page: 1,
      perPage: 5,
      total: 1,
      hasNext: false,
    });
    const searchItems = spyOn(spacesService.item, "searchAcross").mockResolvedValue([{ item: task, space }]);

    const spaceResult = await spacesCapabilities.queries["space.search"].run({ query: "Product", tags: [], limit: 5 }, userContext);
    expect(spaceResult).toMatchObject({
      ok: true,
      data: { data: [{ ref: { type: "spaces.space", id: spaceId }, title: space.name }] },
    });
    expect(listSpaces).toHaveBeenCalledWith({
      subject: userContext.accessSubject,
      query: "Product",
      pagination: { page: 1, perPage: 5 },
    });
    expect(searchItems).not.toHaveBeenCalled();

    const itemResult = await spacesCapabilities.queries["item.search"].run({ query: "Ship", tags: ["todo"], limit: 5 }, userContext);
    expect(itemResult).toMatchObject({
      ok: true,
      data: { data: [{ ref: { type: "spaces.item", id: itemId }, title: task.title }] },
    });
    expect(searchItems).toHaveBeenCalledWith({
      subject: userContext.accessSubject,
      query: "Ship",
      kinds: "task",
      status: "open",
      priority: undefined,
      requiredLevel: "read",
      limit: 5,
    });
    expect(listSpaces).toHaveBeenCalledTimes(1);
  });

  test("prepares a draft invitation only after current event write access is rechecked", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const prepare = spyOn(spacesService.calendarInvitations, "prepareEventInvitationAttachment").mockResolvedValue({
      ok: true,
      data: {
        deliveryId: "88888888-8888-4888-8888-888888888888",
        itemId,
        mailboxId: "mail01",
        draftId: "draft1",
        sequence: 0,
        filename: "invitation.ics",
        contentType: "text/calendar; method=REQUEST; charset=utf-8",
        calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
      },
    });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
    const context = { ...userContext, idempotencyKey: "mail-calendar-test" } satisfies CapabilityExecutionContext;

    const result = await spacesCapabilities.actions["event.invitation.prepare"].run(
      {
        itemId,
        mailboxId: "mail01",
        draftId: "draft1",
        senderIdentityId: "ident1",
        organizer: { name: "Organizer", address: "organizer@example.test" },
        attendees: [{ name: null, address: "attendee@example.test" }],
      },
      context,
    );

    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: spaceUuid,
        itemId: itemUuid,
        requestAccess: expect.objectContaining({ authority: userContext.authority }),
        deliveryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        summary: `Prepared an invitation for “${event.title}”.`,
        refs: [
          { type: "spaces.item", id: itemId },
          { type: "mail.draft", id: "draft1" },
        ],
      },
    });
  });

  test("does not treat caller-provided Mail identifiers as Space authorization", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["none", "none"]);
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    const prepare = spyOn(spacesService.calendarInvitations, "prepareEventInvitationAttachment");
    const context = { ...userContext, idempotencyKey: "foreign-mail-identifiers" } satisfies CapabilityExecutionContext;

    const result = await spacesCapabilities.actions["event.invitation.prepare"].run(
      {
        itemId,
        mailboxId: "mail01",
        draftId: "draft1",
        senderIdentityId: "ident1",
        organizer: { name: "Organizer", address: "organizer@example.test" },
        attendees: [{ name: null, address: "attendee@example.test" }],
      },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { status: 404 } });
    expect(prepare).not.toHaveBeenCalled();
  });

  test("keeps task, event, comment, and output schemas strict", () => {
    expect(TaskCreateInputSchema.safeParse({ columnId, title: "Task", startsAt: "2026-08-02T10:00:00.000Z" }).success).toBeFalse();
    expect(TaskUpdateInputSchema.safeParse({ itemId }).success).toBeFalse();
    expect(TaskUpdateInputSchema.safeParse({ itemId, columnId }).success).toBeFalse();
    expect(
      EventCreateInputSchema.safeParse({
        columnId,
        title: "Event",
        startsAt: "2026-08-02T11:00:00.000Z",
        endsAt: "2026-08-02T10:00:00.000Z",
      }).success,
    ).toBeFalse();
    expect(EventUpdateInputSchema.safeParse({ itemId, startsAt: "2026-08-02T10:00:00.000Z" }).success).toBeFalse();
    expect(CommentCreateInputSchema.safeParse({ itemId, content: "x".repeat(5001) }).success).toBeFalse();
    expect(
      SpaceDetailDataSchema.safeParse({
        ...space,
        permission: "write",
        columns: [],
        tags: [],
      }).success,
    ).toBeFalse();
  });

  test("accepts only opaque v1 page cursors", () => {
    const cursor = Buffer.from(JSON.stringify({ v: 1, page: 3 }), "utf8").toString("base64url");
    expect(decodeSpacesCapabilityCursor(cursor)).toEqual({ ok: true, data: 3 });
    expect(decodeSpacesCapabilityCursor("not-a-cursor").ok).toBeFalse();
  });

  test("uses SQL-paginated space listing with the actor binding", async () => {
    const list = spyOn(spacesService.space, "listWithPermission").mockResolvedValue({
      items: [{ ...space, permission: "read" }],
      page: 2,
      perPage: 1,
      total: 3,
      hasNext: true,
    });
    const input = SpaceListInputSchema.parse({ limit: 1, cursor: encodePage(2) });

    const result = await spacesCapabilities.queries["space.list"].run(input, serviceAccountContext);

    expect(list).toHaveBeenCalledWith({
      subject: serviceAccountContext.accessSubject,
      requiredLevel: "read",
      query: undefined,
      pagination: { page: 2, perPage: 1 },
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [{ id: spaceId, permission: "read", ref: { type: "spaces.space", id: spaceId } }],
        refs: [{ type: "spaces.space", id: spaceId }],
        page: { hasMore: true },
      },
    });
  });

  test("projects Space detail tags without leaking internal IDs", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.space, "getDetail").mockResolvedValue({
      ...space,
      columns: [{ id: columnUuid, spaceId: spaceUuid, name: "Todo", color: null, rank: "1024", isDone: false }],
      virtualColumns: [],
      tags: [tag],
      templates: [],
    });

    const result = await spacesCapabilities.queries["space.read"].run({ id: spaceId }, userContext);

    expect(result).toMatchObject({
      ok: true,
      data: { data: { id: spaceId, columns: [{ id: columnId }], tags: [{ id: tagId }] }, summary: `Read Space “${space.name}”.` },
    });
  });

  test("includes bounded authenticated attachment links when reading a task", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    const listAttachments = spyOn(spacesService.item.attachments, "list").mockResolvedValue([
      {
        id: attachmentId,
        filename: "broken-dialog.webp",
        mimeType: "image/webp",
        sizeBytes: 42_000,
        kind: "image",
        createdAt,
      },
    ]);

    const result = await spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext);

    expect(listAttachments).toHaveBeenCalledWith({ itemId: itemUuid });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: {
          id: itemId,
          attachments: [
            {
              id: attachmentId,
              links: [
                {
                  rel: "preview",
                  href: `/api/spaces/${spaceId}/items/${itemId}/attachments/${attachmentId}/content`,
                },
                {
                  rel: "download",
                  href: `/api/spaces/${spaceId}/items/${itemId}/attachments/${attachmentId}/content?download=true`,
                },
              ],
            },
          ],
        },
        summary: `Read task “${task.title}”.`,
      },
    });
    expect(result.ok && capabilityResultSchema(spacesCapabilities.queries["item.read"].data).safeParse(result.data).success).toBeTrue();
  });

  test("reviews a calendar response with the public Space item link", async () => {
    spyOn(spacesService.calendarInvitations, "getCalendarResponseCommitContext").mockResolvedValue({
      ok: true,
      data: { itemId: itemUuid, spaceId: spaceUuid, title: event.title },
    });
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);

    const result = await spacesCapabilities.actions["calendar-invitation.response.commit"].review!(
      {
        mailboxId: "mail01",
        messageId: "msg001",
        participationStatus: "accepted",
        draftId: "draft1",
      },
      userContext,
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        approvalScope: `space:${spaceId}`,
        links: [{ rel: "open", href: `/app/spaces/${spaceId}?item=${itemId}` }],
      },
    });
  });

  for (const serviceAccountKind of ["standalone", "agent"] as const) {
    test(`review resolves a selected ${serviceAccountKind} beyond the first directory page`, async () => {
      spyOn(spacesService.item, "get").mockResolvedValue(task);
      spyOn(spacesService.space, "get").mockResolvedValue(space);
      spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
      const selected = {
        id: serviceAccountId,
        kind: "service_account" as const,
        serviceAccountKind,
        displayName: "Zebra helper",
        uid: "Zebra helper",
        avatarHash: null,
      };
      const directory: SpaceAssignableUser[] = [
        ...Array.from({ length: 100 }, (_, i) => ({
          ...selected,
          id: String(i),
          displayName: `Aardvark ${i}`,
          uid: `person-${i}`,
          kind: "user" as const,
        })),
        selected,
      ];
      const lookup = spyOn(spacesService.item, "listAssignableUsers").mockImplementation(async ({ ids, limit = 20 }) =>
        directory.filter((entry) => !ids || ids.includes(entry.id)).slice(0, limit),
      );
      const result = await spacesCapabilities.actions["task.update"].review({ itemId, assigneeIds: [serviceAccountId] }, userContext);
      expect(result).toMatchObject({
        ok: true,
        data: { ask: "involves_people" },
      });
      expect(reviewText(result)).toContain("Assignees: Zebra helper");
      expect(lookup).toHaveBeenCalledWith({ spaceId: spaceUuid, ids: [serviceAccountId], limit: 100 });
      expect(JSON.stringify(result)).not.toContain(serviceAccountId);
    });
  }

  test("review never labels an unavailable assignee with a raw UUID", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([]);
    const result = await spacesCapabilities.actions["task.update"].review({ itemId, assigneeIds: [serviceAccountId] }, userContext);
    expect(result).toMatchObject({
      ok: true,
      data: {
        ask: "involves_people",
      },
    });
    expect(reviewText(result)).toContain("Assignees: Unavailable assignee");
    expect(JSON.stringify(result)).not.toContain(serviceAccountId);
  });

  test("shows task text and deadlines directly in the action review", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);

    const result = await spacesCapabilities.actions["task.update"].review(
      {
        itemId,
        description: "First line\n\nSecond line",
        deadline: "2026-08-20T15:00:00.000Z",
        estimatedDurationMinutes: 90,
      },
      userContext,
    );

    expect(JSON.stringify(result)).toContain("2026-08-20T15:00:00.000Z");
    expect(JSON.stringify(result)).toContain("90 minutes");
    expect(result).toMatchObject({
      ok: true,
      data: { scope: `space:${spaceId}` },
    });
    // The description reads as Markdown under its label; the deadline is a consequence the reader's zone formats.
    expect(reviewText(result)).toContain("Description\nFirst line\n\nSecond line");
    expect(reviewText(result)).toContain("Deadline: {at}");
    const allDay = await spacesCapabilities.actions["task.update"].review!({ itemId, deadline: "2026-10-24" }, userContext);
    expect(allDay.ok && JSON.stringify(CapabilityActionCallReviewSchema.parse(allDay.data).consequences)).toContain("2026-10-24");
    const german = await spacesCapabilities.actions["task.update"].review!(
      { itemId, description: null, estimatedDurationMinutes: 90 },
      { ...userContext, locale: "de-CH" },
    );
    expect(JSON.stringify(german)).toContain("90 Minuten");
    expect(german).toMatchObject({
      ok: true,
      data: {
        locale: "de",
        sentence: { action: "Aufgabe {item} ändern" },
      },
    });
    expect(reviewText(german)).toContain("Beschreibung entfernen");
  });

  test("task policies allow unattended shared changes and retain per-call confirmation", async () => {
    spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([]);
    const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
    expect(manifest.policies?.["task.create"]).toEqual({ silent: "shared", chat: "automatic" });
    expect(manifest.policies?.["task.update"]).toEqual({ silent: "shared" });
    expect(manifest.actions.find((action) => action.localId === "task.create")?.approval).toBe("rememberable");
    expect(manifest.actions.find((action) => action.localId === "task.update")?.approval).toBe("rememberable");
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    for (const locale of ["en", "de-CH"]) {
      const plain = await spacesCapabilities.actions["task.create"].review({ columnId, title: "Task {title}" }, { ...userContext, locale });
      expect(plain).toMatchObject({ ok: true, data: { scope: `space:${spaceId}`, slots: { item: { title: "Task {title}" } } } });
      if (plain.ok) expect(capabilityReviewRememberScope(plain.data, "rememberable")).toBe(`space:${spaceId}`);
      for (const extra of [{ templateId }, { assigneeIds: [userId] }]) {
        const reviewed = await spacesCapabilities.actions["task.create"].review(
          { columnId, title: "Task", ...extra },
          { ...userContext, locale },
        );
        expect(reviewed).toMatchObject({ ok: true, data: { ask: "templateId" in extra ? "app_asks" : "involves_people" } });
        if (reviewed.ok) expect(capabilityReviewRememberScope(reviewed.data, "rememberable")).toBeUndefined();
      }
      const description = `First line\r\n${"a".repeat(4988)}`;
      const long = await spacesCapabilities.actions["task.create"].review(
        { columnId, title: "Task", description, deadline: "2026-08-20T15:00:00.000Z" },
        { ...userContext, locale },
      );
      expect(structuredClone(long)).toMatchObject({
        ok: true,
        data: {
          consequences: [{ slots: { at: { kind: "time", start: "2026-08-20T15:00:00.000Z", format: "date-time" } } }],
        },
      });
      expect(reviewText(long)).toContain(description);
      if (long.ok) {
        const view = capabilityReviewView(long.data, { timeZone: "Europe/Berlin" });
        expect(view).not.toEqual(capabilityReviewView(long.data, { timeZone: "UTC" }));
      }
    }
  });

  test("task review accepts CRLF, family emoji, and formatting characters without hiding the full text", async () => {
    const title = "👨‍👩‍👧 Fam\u00adily";
    const description = "First line\r\nFamily 👨‍👩‍👧 and soft\u00adhyphen";
    spyOn(spacesService.space, "get").mockResolvedValue({ ...space, name: title });
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "get").mockResolvedValue({ ...task, title });
    for (const reviewed of [
      await spacesCapabilities.actions["task.create"].review({ columnId, title, description }, userContext),
      await spacesCapabilities.actions["task.update"].review({ itemId, description }, userContext),
    ]) {
      expect(structuredClone(reviewed)).toMatchObject({
        ok: true,
        data: {},
      });
      expect(reviewText(reviewed)).toContain(description);
      if (reviewed.ok) {
        expect(capabilityReviewRememberScope(reviewed.data, "rememberable")).toBe(`space:${spaceId}`);
        expect(capabilityReviewView(reviewed.data, { timeZone: "UTC" }).details).toContainEqual(
          expect.objectContaining({ display: "block" }),
        );
      }
    }
  });

  test("explicit policies admit plain creation and links but ask for templates and assignees", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    for (const name of ["task.create", "event.create"] as const) {
      expect(spacesCapabilities.actions[name].policy).toEqual({ silent: "shared", chat: "automatic" });
    }
    for (const name of ["task.update", "item.tags.set", "item.reference.add"] as const) {
      expect(spacesCapabilities.actions[name].policy).toEqual({ silent: "shared" });
    }
    spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([]);
    const create = spacesCapabilities.actions["task.create"].review!;
    const plain = await create({ columnId: "Col001", title: "Prepare launch", deadline: "2026-10-20T09:00:00.000Z" }, userContext);
    expect(plain).toMatchObject({
      ok: true,
      data: {
        scope: `space:${spaceId}`,
        sentence: { action: "Create task {item}" },
      },
    });
    expect(reviewText(plain)).toContain("Deadline: ");
    expect(plain.ok && "ask" in plain.data).toBeFalse();
    for (const [input, ask] of [
      [{ columnId: "Col001", title: "Prepare launch", assigneeIds: [userId] }, "involves_people"],
      [{ columnId: "Col001", templateId: "Tpl001" }, "app_asks"],
    ] as const) {
      const reviewed = await create({ ...input, ...("assigneeIds" in input ? { assigneeIds: [...input.assigneeIds] } : {}) }, userContext);
      expect(reviewed).toMatchObject({ ok: true, data: { ask } });
    }
    for (const assignments of [{ assigneeIds: [] }, { addAssigneeIds: [userId] }, { removeAssigneeIds: [userId] }]) {
      spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([]);
      const review = await spacesCapabilities.actions["task.update"].review!({ itemId, ...assignments }, userContext);
      expect(review).toMatchObject({ ok: true, data: { ask: "involves_people" } });
    }
    const eventInput = {
      columnId: "Col001",
      title: "Review",
      startsAt: "2026-10-20T09:00:00.000Z",
      endsAt: "2026-10-20T10:00:00.000Z",
    };
    const event = await spacesCapabilities.actions["event.create"].review!(eventInput, { ...userContext, locale: "de" });
    expect(event).toMatchObject({ ok: true, data: { locale: "de", scope: `space:${spaceId}` } });
    expect(event.ok && "ask" in event.data).toBeFalse();
    expect(await spacesCapabilities.actions["event.create"].review!({ ...eventInput, templateId }, userContext)).toMatchObject({
      ok: true,
      data: { ask: "app_asks" },
    });
    expect(await spacesCapabilities.actions["event.create"].review!({ ...eventInput, assigneeIds: [userId] }, userContext)).toMatchObject({
      ok: true,
      data: { ask: "involves_people" },
    });
    const link = await spacesCapabilities.actions["item.reference.add"].review!(
      { itemId, reference: { ref: { type: "mail.message", id: "Mail01" }, label: "Incoming mail" } },
      userContext,
    );
    expect(link).toMatchObject({
      ok: true,
      data: { scope: `space:${spaceId}` },
    });
    expect(reviewText(link)).toContain("Incoming mail");
    expect(link.ok && "ask" in link.data).toBeFalse();
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    expect((await create({ columnId: "Col001", title: "Prepare launch" }, userContext)).ok).toBeFalse();
    expect((await spacesCapabilities.actions["event.create"].review!(eventInput, userContext)).ok).toBeFalse();
    expect((await spacesCapabilities.actions["task.update"].review!({ itemId, description: "New" }, userContext)).ok).toBeFalse();
    expect(
      (
        await spacesCapabilities.actions["item.reference.add"].review!(
          { itemId, reference: { ref: { type: "mail.message", id: "Mail01" }, label: "Mail" } },
          userContext,
        )
      ).ok,
    ).toBeFalse();
  });

  test("claiming, releasing, and noting task work can be remembered for the Space, a forced release cannot", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["admin", "admin"]);
    const claimId = "99999999-9999-4999-8999-999999999999";
    expect(await spacesCapabilities.actions["task.claim"].review!({ itemId, claimId }, userContext)).toMatchObject({
      ok: true,
      data: { message: `Claim task ${task.title} for this work.`, approvalScope: `space:${spaceId}` },
    });
    expect(
      await spacesCapabilities.actions["task.progress"].review!({ itemId, claimId, content: "Halfway there." }, userContext),
    ).toMatchObject({
      ok: true,
      data: {
        details: [
          { label: "Task", value: task.title },
          { label: "Progress note", value: "Halfway there.", display: "block" },
        ],
      },
    });
    const forced = await spacesCapabilities.actions["task.release"].review!({ itemId, claimId, force: true }, userContext);
    expect(forced.ok && "approvalScope" in forced.data).toBe(false);
  });

  test("shared tag and comment reviews retain complete content, scopes and access checks", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.space, "getDetail").mockResolvedValue({ ...space, columns: [], virtualColumns: [], tags: [tag], templates: [] });
    for (const locale of ["en", "de"] as const) {
      const tags = await spacesCapabilities.actions["item.tags.set"].review!({ itemId, tagIds: [tagId] }, { ...userContext, locale });
      const commentReview = await spacesCapabilities.actions["comment.create"].review!(
        { itemId, content: "Draft is ready." },
        { ...userContext, locale },
      );
      for (const [review, scope, content] of [
        [tags, `space:${spaceId}`, tag.name],
        [commentReview, `item:${itemId}`, "Draft is ready."],
      ] as const) {
        if (!review.ok) throw new Error("review failed");
        assertCapabilityReview(review.data);
        expect(review.data.locale).toBe(locale);
        expect(review.data.scope).toBe(scope);
        expect(JSON.stringify(review.data.view)).toContain(JSON.stringify(content).slice(1, -1));
        expect("ask" in review.data).toBe(false);
      }
    }
    permission.mockResolvedValue(["read", "read"]);
    expect((await spacesCapabilities.actions["item.tags.set"].review!({ itemId, tagIds: [] }, userContext)).ok).toBe(false);
    expect((await spacesCapabilities.actions["comment.create"].review!({ itemId, content: "Denied" }, userContext)).ok).toBe(false);
  });

  test("returns a scope from every rememberable action review", async () => {
    spyOn(spacesService.item.checklist, "list").mockResolvedValue([
      { id: "Chk001", label: "Review", completed: false, createdAt, updatedAt: createdAt },
    ]);
    const getItem = spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.space, "getDetail").mockResolvedValue({ ...space, columns: [], virtualColumns: [], tags: [tag], templates: [] });
    spyOn(spacesService.comment, "get").mockResolvedValue(comment);
    spyOn(spacesService.calendarInvitations, "getEventInvitationCommitContext").mockResolvedValue({
      ok: true,
      data: {
        deliveryId: "99999999-9999-4999-8999-999999999999",
        itemId: itemUuid,
        spaceId: spaceUuid,
        draftId: "draft1",
        title: event.title,
      },
    });
    spyOn(spacesService.calendarInvitations, "getCalendarResponseCommitContext").mockResolvedValue({
      ok: true,
      data: { itemId: itemUuid, spaceId: spaceUuid, title: event.title },
    });

    const results: CapabilityActionReviewResult[] = [
      await spacesCapabilities.actions["reaction.add"].review({ itemId, emoji: "👍" }, userContext),
      await spacesCapabilities.actions["reaction.remove"].review({ itemId, emoji: "👍" }, userContext),
      await spacesCapabilities.actions["task.checklist.create"].review({ itemId, label: "New" }, userContext),
      await spacesCapabilities.actions["task.checklist.update"].review({ itemId, entryId: "Chk001", completed: true }, userContext),
      await spacesCapabilities.actions["item.reference.add"].review!(
        { itemId, reference: { ref: { type: "notebooks.note", id: "Note01" }, label: "Release notes" } },
        userContext,
      ),
      await spacesCapabilities.actions["item.reference.remove"].review!(
        { itemId, ref: { type: "notebooks.note", id: "Note01" } },
        userContext,
      ),
      await spacesCapabilities.actions["item.tags.set"].review!({ itemId, tagIds: [tagId] }, userContext),
      await spacesCapabilities.actions["task.blocker.add"].review!({ itemId, blockerItemId: itemId }, userContext),
      await spacesCapabilities.actions["task.blocker.remove"].review!({ itemId, blockerItemId: itemId }, userContext),
      await spacesCapabilities.actions["task.update"].review({ itemId, title: "Updated task" }, userContext),
      await spacesCapabilities.actions["task.set-completed"].review!({ itemId, completed: true }, userContext),
      await spacesCapabilities.actions["comment.create"].review!({ itemId, content: "Ready." }, userContext),
      await spacesCapabilities.actions["task.create"].review({ columnId: "Col001", title: "New task" }, userContext),
      await spacesCapabilities.actions["task.claim"].review!({ itemId, claimId: "99999999-9999-4999-8999-999999999999" }, userContext),
      await spacesCapabilities.actions["task.release"].review!({ itemId, claimId: "99999999-9999-4999-8999-999999999999" }, userContext),
      await spacesCapabilities.actions["task.progress"].review!(
        { itemId, claimId: "99999999-9999-4999-8999-999999999999", content: "Halfway." },
        userContext,
      ),
    ];

    getItem.mockResolvedValue(event);
    results.push(
      await spacesCapabilities.actions["event.update"].review!({ itemId, title: "Updated event" }, userContext),
      await spacesCapabilities.actions["event.invitation.commit"].review!(
        { deliveryId: "99999999-9999-4999-8999-999999999999" },
        userContext,
      ),
      await spacesCapabilities.actions["calendar-invitation.response.commit"].review!(
        { mailboxId: "mail01", messageId: "msg001", participationStatus: "accepted", draftId: "draft1" },
        userContext,
      ),
      await spacesCapabilities.actions["event.create"].review!(
        { columnId: "Col001", title: "Review", startsAt: event.startsAt!, endsAt: event.endsAt! },
        userContext,
      ),
    );
    spyOn(spacesService.calendarInvitations, "previewCalendarInvitation").mockResolvedValue({
      ok: true,
      data: {
        invitation: {
          method: "request",
          uid: "planning@example.test",
          sequence: 0,
          status: "confirmed",
          title: event.title,
          description: null,
          location: null,
          url: null,
          startsAt: event.startsAt!,
          endsAt: event.endsAt!,
          allDay: false,
          recurrenceRule: null,
          organizer: null,
          attendees: [],
        },
        response: null,
        existing: null,
      },
    });
    results.push(
      await spacesCapabilities.actions["calendar-invitation.import"].review!(
        { mailboxId: "mail01", messageId: "msg001", calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", spaceId },
        userContext,
      ),
    );
    permission.mockResolvedValue(["admin", "admin"]);
    spyOn(spacesService.template, "get").mockResolvedValue(weeklyTemplate);
    results.push(
      await spacesCapabilities.actions["template.create"].review!(
        { kind: "task", name: "Weekly", title: "", assignCreator: false, allDay: false, dateRule: { type: "none" } },
        userContext,
      ),
      await spacesCapabilities.actions["template.update"].review!(
        { templateId, dateRule: { type: "weekdays", weekdays: ["WE"] } },
        userContext,
      ),
    );

    expect(results).toHaveLength(
      (Object.values(spacesCapabilities.actions) as CapabilityActionDefinition[]).filter(
        (action) => action.approval === "rememberable" || ("policy" in action && action.policy && "silent" in action.policy),
      ).length,
    );
    for (const [index, result] of results.entries()) {
      expect(result.ok).toBeTrue();
      if (result.ok) {
        assertCapabilityReview(result.data);
        const parsed = CapabilityActionReviewDataSchema.safeParse(result.data);
        expect("sentence" in result.data ? result.data.scope : result.data.approvalScope).toBeString();
        if (!parsed.success) throw new Error(`Review ${index} is invalid: ${JSON.stringify(parsed.error.issues)}`);
      }
    }
  });

  test("reviews an existing calendar import and names its authorized event in the preview", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.calendarInvitations, "previewCalendarInvitation").mockResolvedValue({
      ok: true,
      data: {
        invitation: {
          method: "request",
          uid: "planning@example.test",
          sequence: 1,
          status: "confirmed",
          title: event.title,
          description: null,
          location: null,
          url: null,
          startsAt: event.startsAt!,
          endsAt: event.endsAt!,
          allDay: false,
          recurrenceRule: null,
          organizer: null,
          attendees: [],
        },
        response: null,
        existing: {
          itemId: itemUuid,
          spaceId: spaceUuid,
          href: `/app/spaces/${spaceId}?item=${itemId}`,
          sequence: 1,
          method: "request",
        },
      },
    });

    const result = await spacesCapabilities.actions["calendar-invitation.import"].review!(
      {
        mailboxId: "mail01",
        messageId: "msg001",
        calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
      },
      userContext,
    );

    expect(result).toMatchObject({
      ok: true,
      data: { links: [{ rel: "open", href: `/app/spaces/${spaceId}?item=${itemId}` }] },
    });
    const preview = await spacesCapabilities.queries["calendar-invitation.preview"].run(
      { mailboxId: "mail01", messageId: "msg001", calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" },
      userContext,
    );
    expect(preview).toMatchObject({ ok: true, data: { refs: [{ type: "spaces.item", id: itemId, title: event.title }] } });
  });

  test("summarizes calendar preview and response preparation without extra lookups", async () => {
    const invitation = {
      method: "request" as const,
      uid: "planning@example.test",
      sequence: 1,
      status: "confirmed" as const,
      title: event.title,
      description: null,
      location: null,
      url: null,
      startsAt: event.startsAt!,
      endsAt: event.endsAt!,
      allDay: false,
      recurrenceRule: null,
      organizer: null,
      attendees: [],
    };
    const preview = spyOn(spacesService.calendarInvitations, "previewCalendarInvitation").mockResolvedValue({
      ok: true,
      data: { invitation, response: null, existing: null },
    });
    const prepare = spyOn(spacesService.calendarInvitations, "prepareCalendarResponse").mockResolvedValue({
      ok: true,
      data: {
        to: { name: "Organizer", address: "organizer@example.test" },
        subject: `Accepted: ${event.title}`,
        body: "Accepted",
        calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
      },
    });
    const input = { mailboxId: "mail01", messageId: "msg001", calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" };

    const previewResult = await spacesCapabilities.queries["calendar-invitation.preview"].run(input, userContext);
    const prepareResult = await spacesCapabilities.queries["calendar-invitation.response.prepare"].run(
      {
        ...input,
        attendee: { name: "Ada", address: "ada@example.test" },
        participationStatus: "accepted",
      },
      userContext,
    );

    expect(preview).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(previewResult).toMatchObject({ ok: true, data: { summary: `Previewed calendar invitation “${event.title}”.` } });
    expect(prepareResult).toMatchObject({
      ok: true,
      data: { summary: `Prepared calendar response “Accepted: ${event.title}” with status accepted.` },
    });
  });

  test("the account of a Space cannot read another Space without access", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue({ ...space, id: otherSpaceUuid });
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["none", "none"]);
    const detail = spyOn(spacesService.space, "getDetail");

    const result = await spacesCapabilities.queries["space.read"].run({ id: otherSpaceId }, serviceAccountContext);

    expect(detail).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Space not found", status: 404 } });
  });

  test("rejects task-event cross-kind updates before mutation and audits the denial", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const update = spyOn(spacesService.item, "update");
    const recordDenied = spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["task.update"].run({ itemId, title: "Wrong kind" }, userContext);

    expect(update).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    expect(recordDenied).toHaveBeenCalledWith(expect.objectContaining({ action: "spaces.capability.task.update" }));
  });

  test("creates a task through the existing service and audits the side effect", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: task });
    const recordAllowed = spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["task.create"].run({ columnId, title: task.title, priority: "high" }, userContext);

    expect(create).toHaveBeenCalledWith({
      spaceId: spaceUuid,
      data: { columnId: columnUuid, title: task.title, priority: "high", tagIds: [] },
      createdBy: userId,
      actor: { kind: "user", id: userId },
      access: userContext.authority,
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: { kind: "task", id: itemId },
        summary: `Created “${task.title}” in ${space.name}.`,
        refs: [
          { type: "spaces.space", id: spaceId },
          { type: "spaces.item", id: itemId },
        ],
      },
    });
    expect(recordAllowed).toHaveBeenCalledWith(expect.objectContaining({ action: "spaces.capability.task.create" }));
  });

  test("creates a task without columnId in the Space's first open column", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const firstOpen = spyOn(spacesService.column, "firstOpen").mockResolvedValue({
      id: columnUuid,
      spaceId: spaceUuid,
      name: "To do",
      color: null,
      rank: "1024",
      isDone: false,
    });
    const resolve = spyOn(spacesPublicResources, "resolveSpacePublicIds");
    const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: task });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const input = TaskCreateInputSchema.parse({ title: task.title });
    const review = await spacesCapabilities.actions["task.create"].review!(input, userContext);
    expect(review).toMatchObject({
      ok: true,
      data: {},
    });
    expect(reviewText(review)).toContain("Column: To do");
    const result = await spacesCapabilities.actions["task.create"].run(input, userContext);

    expect(result.ok).toBeTrue();
    expect(firstOpen).toHaveBeenCalledWith({ spaceId: spaceUuid });
    expect(resolve).not.toHaveBeenCalledWith("columns", expect.anything(), expect.anything());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: { columnId: columnUuid, title: task.title, tagIds: [] } }));
  });

  test("refuses a task without columnId in a Space without an open column, before approval and before writing", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.column, "firstOpen").mockResolvedValue(null);
    const create = spyOn(spacesService.item, "create");
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    const input = TaskCreateInputSchema.parse({ title: task.title });

    for (const result of [
      await spacesCapabilities.actions["task.create"].review!(input, userContext),
      await spacesCapabilities.actions["task.create"].run(input, userContext),
    ])
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "BAD_INPUT",
          message: "This Space has no open column for new tasks. Add a column that is not marked done, or name a column.",
        },
      });
    expect(await spacesCapabilities.actions["task.create"].review!(input, { ...userContext, locale: "de" })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("keine offene Spalte") },
    });
    expect(create).not.toHaveBeenCalled();
  });

  test("lists templates with proposals in the person's zone", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    spyOn(spacesService.template, "list").mockResolvedValue([weeklyTemplate]);

    const result = await spacesCapabilities.queries["template.list"].run(
      TemplateListInputSchema.parse({ spaceId, timeZone: "Europe/Berlin" }),
      { ...userContext, locale: "de" },
    );

    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(capabilityResultSchema(TemplateListDataSchema).safeParse(result.data).success).toBeTrue();
    const [summary] = result.data.data;
    expect(summary).toMatchObject({
      id: templateId,
      name: "Weekly report",
      icon: "ti ti-report",
      rule: "Mi oder Do · ganztägig",
      timeZone: "Europe/Berlin",
    });
    expect(summary?.proposals).toHaveLength(3);
    for (const date of summary?.proposals ?? []) expect([3, 4]).toContain(new Date(`${date}T12:00:00Z`).getUTCDay());
    expect(
      (
        await spacesCapabilities.queries["template.list"].run(
          TemplateListInputSchema.parse({ spaceId, timeZone: "Mars/Base" }),
          userContext,
        )
      ).ok,
    ).toBeFalse();
  });

  test("creates a task from a template for a chosen date; explicit fields win", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.template, "get").mockResolvedValue(weeklyTemplate);
    spyOn(spacesService.template, "draft").mockImplementation(async (params) => {
      expect(params).toMatchObject({ date: "2026-10-14", timeZone: "Europe/Berlin" });
      return {
        ok: true,
        data: {
          proposals: ["2026-10-14"],
          date: "2026-10-14",
          timeZone: "Europe/Berlin",
          item: {
            title: "Weekly report 42",
            priority: "medium",
            tagIds: [tagUuid],
            assigneeIds: [],
            assignCreator: true,
            checklist: ["Collect numbers", "Send"],
            deadline: "2026-10-14T15:00:00.000Z",
          },
        },
      };
    });
    const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: task });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const input = TaskCreateInputSchema.parse({
      columnId,
      templateId,
      date: "2026-10-14",
      timeZone: "Europe/Berlin",
      priority: "high",
    });
    const result = await spacesCapabilities.actions["task.create"].run(input, userContext);

    expect(create).toHaveBeenCalledWith({
      spaceId: spaceUuid,
      data: {
        title: "Weekly report 42",
        priority: "high",
        tagIds: [tagUuid],
        assigneeIds: [],
        assignCreator: true,
        checklist: ["Collect numbers", "Send"],
        deadline: "2026-10-14T15:00:00.000Z",
        columnId: columnUuid,
      },
      createdBy: userId,
      actor: { kind: "user", id: userId },
      access: userContext.authority,
    });
    expect(result).toMatchObject({
      ok: true,
      data: { summary: `Created “${task.title}” in ${space.name} from template “Weekly report” for Wed 10/14.` },
    });
  });

  test("an explicit deadline names the day the template text and the summary use", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.template, "get").mockResolvedValue(weeklyTemplate);
    const draft = spyOn(spacesService.template, "draft");
    const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: { ...task, title: "Weekly report 43" } });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["task.create"].run(
      TaskCreateInputSchema.parse({ columnId, templateId, deadline: "2026-10-23T10:00:00Z", timeZone: "Europe/Berlin" }),
      userContext,
    );

    expect(draft).toHaveBeenCalledWith(expect.objectContaining({ date: "2026-10-23", timeZone: "Europe/Berlin" }));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: "Weekly report 43",
          deadline: "2026-10-23T10:00:00Z",
          checklist: ["Collect numbers", "Send"],
        }),
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      data: { summary: `Created “Weekly report 43” in ${space.name} from template “Weekly report” for Fri 10/23.` },
    });
  });

  test("creates events from a template: its proposal, an explicit range, and all-day bounds", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const standup: SpaceItemTemplate = {
      ...weeklyTemplate,
      kind: "event",
      name: "Standup",
      title: "Standup {{weekday}}",
      tags: [],
      assignCreator: false,
      checklist: [],
      location: "Room 2",
      durationMinutes: 15,
      timeOfDay: "09:00",
      dateRule: { type: "weekdays", weekdays: ["MO"] },
    };
    const getTemplate = spyOn(spacesService.template, "get").mockResolvedValue(standup);
    const create = spyOn(spacesService.item, "create").mockImplementation(async ({ data }) => ({
      ok: true,
      data: { ...event, title: data.title },
    }));
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
    const run = (input: Record<string, unknown>) =>
      spacesCapabilities.actions["event.create"].run(
        EventCreateInputSchema.parse({ columnId, templateId, timeZone: "Europe/Berlin", ...input }),
        userContext,
      );

    const proposed = await run({ date: "2026-10-19" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: "Standup Monday",
          location: "Room 2",
          startsAt: "2026-10-19T07:00:00.000Z",
          endsAt: "2026-10-19T07:15:00.000Z",
          allDay: false,
        }),
      }),
    );
    expect(create.mock.lastCall?.[0].data).not.toHaveProperty("checklist");
    expect(proposed).toMatchObject({ ok: true, data: { summary: expect.stringContaining("for Mon 10/19.") } });

    // An explicit range wins over the proposal, and its day fills the text and the summary.
    const explicit = await run({ startsAt: "2026-10-20T13:00:00Z", endsAt: "2026-10-20T14:00:00Z" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: "Standup Tuesday",
          startsAt: "2026-10-20T13:00:00Z",
          endsAt: "2026-10-20T14:00:00Z",
          allDay: false,
        }),
      }),
    );
    expect(explicit).toMatchObject({ ok: true, data: { summary: expect.stringContaining("for Tue 10/20.") } });

    // An all-day template spans the person's local day.
    getTemplate.mockResolvedValue({ ...standup, allDay: true, timeOfDay: null, durationMinutes: null });
    await run({ date: "2026-10-19", timeZone: "America/New_York" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ startsAt: "2026-10-19T04:00:00.000Z", endsAt: "2026-10-20T04:00:00.000Z", allDay: true }),
      }),
    );
  });

  test("template inputs accept omitted or cleared icons and reject invalid icon classes", () => {
    const create = { kind: "task", name: "Report" };
    expect(TemplateCreateInputSchema.safeParse(create).success).toBeTrue();
    expect(TemplateCreateInputSchema.safeParse({ ...create, spaceId }).success).toBeFalse();
    for (const icon of [null, "ti ti-report", "ti ti-calendar-event", `ti ti-${"a".repeat(74)}`]) {
      expect(TemplateCreateInputSchema.safeParse({ ...create, icon }).success).toBeTrue();
      expect(TemplateUpdateInputSchema.safeParse({ templateId, icon }).success).toBeTrue();
    }
    for (const icon of ["", "ti-report", "ti ti-Report", "ti ti-report extra", `ti ti-${"a".repeat(75)}`]) {
      expect(TemplateCreateInputSchema.safeParse({ ...create, icon }).success).toBeFalse();
      expect(TemplateUpdateInputSchema.safeParse({ templateId, icon }).success).toBeFalse();
    }
  });

  test("writers and write-scoped agents change templates; read-only actors cannot", async () => {
    spyOn(settings, "get").mockResolvedValue("Europe/Berlin");
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.template, "get").mockResolvedValue(weeklyTemplate);
    const create = spyOn(spacesService.template, "create").mockResolvedValue({ ok: true, data: weeklyTemplate });
    const update = spyOn(spacesService.template, "update").mockResolvedValue({ ok: true, data: weeklyTemplate });
    const remove = spyOn(spacesService.template, "remove").mockResolvedValue({ ok: true, data: undefined });
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
    const agentId = crypto.randomUUID();
    const writeKey = withAuthority({
      ...serviceAccountContext,
      actor: {
        ...serviceAccountContext.actor,
        serviceAccount: {
          ...serviceAccountContext.actor.serviceAccount,
          id: agentId,
          owner: { kind: "organization" },
          access: "own",
          managedBy: null,
          appId: null,
          resourceType: null,
          resourceId: null,
        },
        scopes: ["read", "write"],
      },
      accessSubject: { type: "service_account" as const, serviceAccountId: agentId },
    });
    const createInput = TemplateCreateInputSchema.parse({ kind: "task", name: "Weekly", icon: "ti ti-report", tagIds: [tagId] });
    const updateInput = TemplateUpdateInputSchema.parse({ templateId, name: "Status report", icon: null });
    const attempt = async (context: CapabilityExecutionContext) => [
      (await spacesCapabilities.actions["template.create"].run(createInput, context)).ok,
      (await spacesCapabilities.actions["template.update"].run(updateInput, context)).ok,
      (await spacesCapabilities.actions["template.delete"].run({ templateId }, context)).ok,
    ];

    permission.mockResolvedValue(["read", "read"]);
    for (const context of [userContext, writeKey]) {
      expect(await attempt(context)).toEqual([false, false, false]);
      expect((await spacesCapabilities.actions["template.create"].review!(createInput, context)).ok).toBeFalse();
      expect((await spacesCapabilities.actions["template.update"].review!(updateInput, context)).ok).toBeFalse();
      expect((await spacesCapabilities.actions["template.delete"].review!({ templateId }, context)).ok).toBeFalse();
    }
    // A read-scoped credential cannot mutate even when its account has admin access.
    permission.mockResolvedValue(["admin", "admin"]);
    const readKey = withAuthority({ ...writeKey, actor: { ...writeKey.actor, scopes: ["read"] } });
    expect(await attempt(readKey)).toEqual([false, false, false]);
    expect((await spacesCapabilities.actions["template.create"].review!(createInput, readKey)).ok).toBeFalse();
    expect((await spacesCapabilities.actions["template.update"].review!(updateInput, readKey)).ok).toBeFalse();
    expect((await spacesCapabilities.actions["template.delete"].review!({ templateId }, readKey)).ok).toBeFalse();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    permission.mockResolvedValue(["write", "write"]);
    for (const context of [userContext, writeKey]) {
      expect(await attempt(context)).toEqual([true, true, true]);
      expect((await spacesCapabilities.actions["template.create"].review!(createInput, context)).ok).toBeTrue();
      expect((await spacesCapabilities.actions["template.update"].review!(updateInput, context)).ok).toBeTrue();
      expect((await spacesCapabilities.actions["template.delete"].review!({ templateId }, context)).ok).toBeTrue();
    }
    permission.mockResolvedValue(["admin", "admin"]);
    expect(await attempt(userContext)).toEqual([true, true, true]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: spaceUuid, data: expect.objectContaining({ tagIds: [tagUuid], icon: "ti ti-report" }) }),
    );
    expect(update).toHaveBeenCalledWith({ id: templateUuid, data: expect.objectContaining({ name: "Status report", icon: null }) });
    expect(remove).toHaveBeenCalledWith({ id: templateUuid });
    const review = await spacesCapabilities.actions["template.delete"].review!({ templateId }, userContext);
    expect(review).toMatchObject({ ok: true, data: { message: "Delete template “Weekly report”. Items created from it stay." } });

    // Fields of the other kind never reach the service.
    expect(TemplateCreateInputSchema.safeParse({ kind: "task", name: "Bad", location: "Room 2" }).success).toBeFalse();
    expect(TemplateCreateInputSchema.safeParse({ kind: "event", name: "Bad", checklist: ["x"] }).success).toBeFalse();
  });

  test("template changes and reviews reject a template outside the target Space", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue({ ...space, id: otherSpaceUuid });
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["admin", "admin"]);
    spyOn(spacesService.template, "get").mockResolvedValue({ ...weeklyTemplate, spaceId: otherSpaceUuid });
    const update = spyOn(spacesService.template, "update");
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    const input = TemplateUpdateInputSchema.parse({ templateId, name: "Status report" });

    expect(await spacesCapabilities.actions["template.update"].run(input, userContext)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(await spacesCapabilities.actions["template.update"].review!(input, userContext)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(update).not.toHaveBeenCalled();
  });

  test("refuses templates of another kind or Space and ambiguous dates", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const getTemplate = spyOn(spacesService.template, "get").mockResolvedValue(weeklyTemplate);
    const create = spyOn(spacesService.item, "create");
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);

    const asEvent = await spacesCapabilities.actions["event.create"].run(
      EventCreateInputSchema.parse({ columnId, templateId }),
      userContext,
    );
    expect(asEvent).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    getTemplate.mockResolvedValue({ ...weeklyTemplate, spaceId: otherSpaceUuid });
    const elsewhere = await spacesCapabilities.actions["task.create"].run(
      TaskCreateInputSchema.parse({ columnId, templateId }),
      userContext,
    );
    expect(elsewhere).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(create).not.toHaveBeenCalled();

    expect(TaskCreateInputSchema.safeParse({ columnId }).success).toBeFalse();
    expect(TaskCreateInputSchema.safeParse({ columnId, title: "x", date: "2026-10-14" }).success).toBeFalse();
    expect(
      TaskCreateInputSchema.safeParse({ columnId, templateId, date: "2026-10-14", deadline: "2026-10-14T10:00:00Z" }).success,
    ).toBeFalse();
    expect(EventCreateInputSchema.safeParse({ columnId, title: "x" }).success).toBeFalse();
    expect(
      EventCreateInputSchema.safeParse({
        columnId,
        templateId,
        date: "2026-10-14",
        startsAt: "2026-10-14T10:00:00Z",
        endsAt: "2026-10-14T11:00:00Z",
      }).success,
    ).toBeFalse();
  });

  test("writes the originating request id into every capability audit row", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: task });
    const recordAllowed = spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    await spacesCapabilities.actions["task.create"].run({ columnId, title: task.title }, userContext);

    expect(recordAllowed).toHaveBeenCalledWith(expect.objectContaining({ requestId: userContext.requestId }));
  });

  test("creates events through the plain item boundary; retry safety is platform-owned", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: event });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["event.create"].run(
      { columnId, title: event.title, startsAt: event.startsAt!, endsAt: event.endsAt! },
      { ...userContext, idempotencyKey: "mail-workflow-effect-1" },
    );

    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ idempotency: expect.anything() }));
    expect(result).toMatchObject({ ok: true, data: { data: { kind: "event", id: itemId } } });
  });

  test("sets item tags through the existing item update boundary", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    const update = spyOn(spacesService.item, "update").mockResolvedValue({ ok: true, data: { ...task, tags: [tag] } });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["item.tags.set"].run({ itemId, tagIds: [tagId] }, userContext);

    expect(update).toHaveBeenCalledWith({
      id: itemUuid,
      data: { tagIds: [tagUuid] },
      actor: { kind: "user", id: userId },
      locale: "en",
      access: userContext.authority,
      expectedSpaceId: spaceUuid,
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: { id: itemId, tags: [{ id: tagId }] },
        summary: `Added #${tag.name} to “${task.title}”.`,
        refs: [
          { type: "spaces.space", id: spaceId },
          { type: "spaces.item", id: itemId },
        ],
      },
    });
  });

  test("summarizes removal of a resource link without exposing its identifier", async () => {
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item.references, "remove").mockResolvedValue(true);
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const result = await spacesCapabilities.actions["item.reference.remove"].run(
      { itemId, ref: { type: "notebooks.note", id: "Note01" } },
      userContext,
    );

    expect(result).toMatchObject({ ok: true, data: { summary: `Removed a resource link from “${task.title}”.` } });
  });

  test("summarizes calendar imports and responses by their visible outcome", async () => {
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
    spyOn(spacesService.item, "get").mockResolvedValue(event);
    spyOn(spacesService.calendarInvitations, "importCalendarInvitation").mockResolvedValue({
      ok: true,
      data: { itemId: itemUuid, spaceId: spaceUuid, href: `/app/spaces/${spaceId}?item=${itemId}`, outcome: "created" },
    });
    spyOn(spacesService.calendarInvitations, "getCalendarResponseCommitContext").mockResolvedValue({
      ok: true,
      data: { itemId: itemUuid, spaceId: spaceUuid, title: event.title },
    });
    spyOn(spacesService.calendarInvitations, "commitCalendarResponse").mockResolvedValue({
      ok: true,
      data: { participationStatus: "accepted", state: "drafted", draftId: "draft1", updatedAt: createdAt },
    });
    spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    const imported = await spacesCapabilities.actions["calendar-invitation.import"].run(
      {
        mailboxId: "mail01",
        messageId: "msg001",
        calendar: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        conversation: { ref: { type: "mail.conversation", id: "Conv01" }, label: "Planning" },
      },
      userContext,
    );
    expect(imported).toMatchObject({ ok: true, data: { summary: `Added “${event.title}” to ${space.name}.` } });

    const response = await spacesCapabilities.actions["calendar-invitation.response.commit"].run(
      { mailboxId: "mail01", messageId: "msg001", participationStatus: "accepted", draftId: "draft1" },
      userContext,
    );
    expect(response).toMatchObject({
      ok: true,
      data: { summary: `Added your acceptance response for “${event.title}” to the mail draft.` },
    });
    if (imported.ok) {
      expect(
        capabilityResultSchema(spacesCapabilities.actions["calendar-invitation.import"].data).safeParse(imported.data).success,
      ).toBeTrue();
    }
    if (response.ok) {
      expect(
        capabilityResultSchema(spacesCapabilities.actions["calendar-invitation.response.commit"].data).safeParse(response.data).success,
      ).toBeTrue();
    }
  });

  test("reads comments through parent Space access without exposing avatar hashes", async () => {
    spyOn(spacesService.comment, "get").mockResolvedValue({ ...comment, canEdit: false, canDelete: false });
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);

    const result = await spacesCapabilities.queries["comment.read"].run({ id: commentId }, serviceAccountContext);

    expect(result).toMatchObject({
      ok: true,
      data: {
        data: { id: commentId, itemId, content: comment.content, canEdit: false, canDelete: false },
        summary: `Read a comment on “${task.title}”.`,
        refs: [
          { type: "spaces.comment", id: commentId },
          { type: "spaces.item", id: itemId },
        ],
      },
    });
    expect(result.ok && "userAvatarHash" in result.data.data).toBeFalse();
  });

  test("needs access to the item for a comment and passes on the end of the delete window", async () => {
    const recordDenied = spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    const create = spyOn(spacesService.comment, "create");
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);

    // This sign-in only reads, so there is no item for it to write to.
    const denied = await spacesCapabilities.actions["comment.create"].run({ itemId, content: "No author" }, serviceAccountContext);

    expect(create).not.toHaveBeenCalled();
    expect(denied).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    spyOn(spacesService.comment, "get").mockResolvedValue(comment);
    permission.mockResolvedValue(["write", "write"]);
    spyOn(spacesService.comment, "remove").mockResolvedValue({
      ok: false,
      error: "Comments can only be deleted within 10 minutes",
      status: 403,
    });

    const expired = await spacesCapabilities.actions["comment.delete"].run(
      { commentId },
      { ...userContext, idempotencyKey: "comment-delete-window" },
    );

    expect(expired).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
    expect(recordDenied).toHaveBeenCalledTimes(2);
  });

  test("keeps compact item and comment pages below the capability transport limit", () => {
    const tasks = Array.from({ length: 50 }, () => ({
      kind: "task" as const,
      id: itemId,
      ref: { type: "spaces.item" as const, id: itemId },
      spaceId,
      columnId,
      title: "t".repeat(200),
      descriptionPreview: "d".repeat(1000),
      descriptionTruncated: true,
      deadline: null,
      deadlineAllDay: false,
      overdue: false,
      estimatedDurationMinutes: null,
      activeBlockerCount: 0,
      priority: "urgent" as const,
      completedAt: null,
      assignees: Array.from({ length: 3 }, () => ({ id: userId, kind: "user", displayName: "a".repeat(100) })),
      assigneeCount: 11,
      tags: Array.from({ length: 3 }, () => ({ id: itemId, name: "n".repeat(50), color: "c".repeat(20) })),
      relationsTruncated: true,
      createdAt,
      updatedAt: createdAt,
      links: [{ rel: "open" as const, href: `/app/spaces/${spaceId}?item=${itemId}` }],
    }));
    const comments = Array.from({ length: 100 }, () => ({
      id: commentId,
      ref: { type: "spaces.comment" as const, id: commentId },
      itemId,
      recurrenceId: null,
      userId,
      userName: "Agent",
      content: "c".repeat(1000),
      contentTruncated: true,
      createdAt,
      updatedAt: createdAt,
      canEdit: true,
      canDelete: true,
    }));
    const events = tasks.map(
      ({
        kind: _kind,
        deadline: _deadline,
        deadlineAllDay: _deadlineAllDay,
        overdue: _overdue,
        estimatedDurationMinutes: _estimatedDurationMinutes,
        activeBlockerCount: _activeBlockerCount,
        priority: _priority,
        ...task
      }) => ({
        ...task,
        kind: "event" as const,
        location: "l".repeat(200),
        locationTruncated: true,
        url: `https://example.test/${"u".repeat(470)}`,
        urlTruncated: true,
        startsAt: createdAt,
        endsAt: createdAt,
        allDay: false,
        hasRecurrence: true,
      }),
    );
    const parsedTasks = TaskListDataSchema.parse(tasks);
    const parsedEvents = EventListDataSchema.parse(events);
    const parsedComments = CommentListDataSchema.parse(comments);
    expect(Buffer.byteLength(JSON.stringify({ data: parsedTasks }), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(Buffer.byteLength(JSON.stringify({ data: parsedEvents }), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(Buffer.byteLength(JSON.stringify({ data: parsedComments }), "utf8")).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(TaskListInputSchema.safeParse({ spaceId, limit: 101 }).success).toBeFalse();
  });
});

const encodePage = (page: number) => Buffer.from(JSON.stringify({ v: 1, page }), "utf8").toString("base64url");

test.each(["en", "de"])("task.update exposes refused claim-holder removal as CONFLICT (%s)", async (locale) => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  const message = "Task is claimed; release its current claim before changing ownership or completing it";
  const update = spyOn(spacesService.item, "update").mockResolvedValue({ ok: false, status: 409, error: message });
  expect(await spacesCapabilities.actions["task.update"].run({ itemId, assigneeIds: [] }, { ...userContext, locale })).toMatchObject({
    ok: false,
    error: {
      code: "CONFLICT",
      status: 409,
      message:
        locale === "en"
          ? message
          : "Die Aufgabe ist übernommen. Gib die aktuelle Übernahme frei oder verwende die zugehörige Kennung und Identität.",
    },
  });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: itemUuid, data: { assigneeIds: [] } }));
  expect(TaskUpdateInputSchema.safeParse({ itemId, assigneeIds: [], claimId: userId, force: true }).success).toBeFalse();
  expect(EventUpdateInputSchema.safeParse({ itemId, assigneeIds: [], claimId: userId, force: true }).success).toBeFalse();
});

test("work capabilities enforce access and the limit of the sign-in before touching work state", async () => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  const change = spyOn(spacesService.item.work, "change").mockResolvedValue({
    ok: true,
    data: { claim: null, progress: null, result: null },
  });
  const input = { itemId, content: "Verified tests; next run should review docs." };
  expect((await spacesCapabilities.actions["task.progress"].run(input, serviceAccountContext)).ok).toBe(false);
  expect(change).not.toHaveBeenCalled();
  const writable = withAuthority({ ...serviceAccountContext, actor: { ...serviceAccountContext.actor, scopes: ["write"] } });
  expect(await spacesCapabilities.actions["task.progress"].run(input, writable)).toMatchObject({
    ok: true,
    data: { refs: [{ type: "spaces.item", id: itemId, title: task.title }] },
  });
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      actor: { kind: "service_account", id: serviceAccountId },
      authority: writable.authority,
      itemId: itemUuid,
      spaceId: spaceUuid,
      content: input.content,
    }),
  );
  change.mockClear();
  permission.mockResolvedValue(["read", "read"]);
  expect((await spacesCapabilities.actions["task.progress"].run(input, userContext)).ok).toBe(false);
  expect(change).not.toHaveBeenCalled();
  expect(
    (await spacesCapabilities.actions["task.release"].run({ itemId, claimId: crypto.randomUUID(), force: true }, userContext)).ok,
  ).toBe(false);
  expect(change).not.toHaveBeenCalled();
  // Claims coordinate work and do not lock it: any writer may take one over.
  permission.mockResolvedValue(["write", "write"]);
  const observed = crypto.randomUUID();
  expect(await spacesCapabilities.actions["task.release"].run({ itemId, claimId: observed, force: true }, userContext)).toMatchObject({
    ok: true,
    data: { refs: [{ type: "spaces.item", id: itemId, title: task.title }] },
  });
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ operation: "release", claimId: observed, force: true }));
});

test("agent service accounts claim, progress and comment through their direct grant within their scopes", async () => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  const change = spyOn(spacesService.item.work, "change").mockResolvedValue({
    ok: true,
    data: { claim: null, progress: null, result: null },
  });
  const createComment = spyOn(spacesService.comment, "create").mockResolvedValue({ ok: true, data: { ...comment, userId: null } });
  const agentId = crypto.randomUUID();
  const agent = withAuthority({
    ...serviceAccountContext,
    actor: {
      ...serviceAccountContext.actor,
      serviceAccount: {
        ...serviceAccountContext.actor.serviceAccount,
        id: agentId,
        owner: { kind: "organization" },
        access: "own",
        managedBy: null,
        appId: null,
        resourceType: null,
        resourceId: null,
      },
      scopes: ["read", "write"],
    },
    accessSubject: { type: "service_account" as const, serviceAccountId: agentId },
  });
  const claimId = crypto.randomUUID();

  expect((await spacesCapabilities.actions["task.claim"].run({ itemId, claimId }, agent)).ok).toBe(true);
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({ actor: { kind: "service_account", id: agentId }, authority: agent.authority }),
  );
  expect((await spacesCapabilities.actions["task.progress"].run({ itemId, claimId, content: "Halfway there." }, agent)).ok).toBe(true);
  expect((await spacesCapabilities.actions["comment.create"].run({ itemId, content: "Picked this up." }, agent)).ok).toBe(true);
  expect(createComment).toHaveBeenLastCalledWith(expect.objectContaining({ author: { kind: "service_account", id: agentId } }));
  expect(permission).toHaveBeenCalledWith(agent.accessSubject, [spaceUuid], expect.anything());

  change.mockClear();
  createComment.mockClear();
  // Scopes cap the grant, and without a grant nothing is reachable.
  const readOnly = withAuthority({ ...agent, actor: { ...agent.actor, scopes: ["read"] } });
  permission.mockResolvedValue(["admin", "admin"]);
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  spyOn(spacesService.column, "get").mockResolvedValue(null);
  const read = await spacesCapabilities.queries["item.read"].run({ id: itemId }, readOnly);
  expect(read.ok && read.data.data.container.permission).toBe("read");
  expect((await spacesCapabilities.actions["task.claim"].run({ itemId, claimId }, readOnly)).ok).toBe(false);
  expect((await spacesCapabilities.actions["comment.create"].run({ itemId, content: "No." }, readOnly)).ok).toBe(false);
  permission.mockResolvedValue(["none", "none"]);
  expect((await spacesCapabilities.actions["task.claim"].run({ itemId, claimId }, agent)).ok).toBe(false);
  expect((await spacesCapabilities.actions["comment.create"].run({ itemId, content: "No." }, agent)).ok).toBe(false);
  expect(change).not.toHaveBeenCalled();
  expect(createComment).not.toHaveBeenCalled();
});

test("work results preserve full escaped content within the capability envelope", async () => {
  const { TaskWorkSchema } = await import("./work-contracts");
  const text = "\u0001".repeat(4999) + "x";
  const actor = { kind: "service_account" as const, id: serviceAccountId };
  const work = {
    claim: { id: crypto.randomUUID(), actor, claimedAt: createdAt },
    progress: { content: text, actor, at: createdAt },
    result: { content: text, actor, at: createdAt, commit: "a".repeat(64) },
  };
  const envelope = { data: work };
  expect(capabilityResultSchema(TaskWorkSchema).safeParse(envelope).success).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(envelope))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
});

test("item search confines results to an authorized Space context", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const search = spyOn(spacesService.item, "searchAcross").mockResolvedValue([]);
  const input = { query: "Ship", tags: [], limit: 5, scope: { type: "spaces.space", id: spaceId } };
  expect((await spacesCapabilities.queries["item.search"].run(input, userContext)).ok).toBe(true);
  expect(search.mock.calls[0]?.[0].spaceId).toBe(spaceUuid);
  permission.mockResolvedValue(["none", "none"]);
  expect((await spacesCapabilities.queries["item.search"].run(input, userContext)).ok).toBe(false);
  expect(
    (await spacesCapabilities.queries["item.search"].run({ ...input, scope: { ...input.scope, id: otherSpaceId } }, serviceAccountContext))
      .ok,
  ).toBe(false);
  expect(search).toHaveBeenCalledTimes(1);
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  spyOn(spacesService.space, "getDetail").mockResolvedValue({ ...space, columns: [], virtualColumns: [], tags: [], templates: [] });
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  spyOn(spacesService.comment, "get").mockResolvedValue(comment);
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    space: { reader: "space.read", read: async () => spacesCapabilities.queries["space.read"].run({ id: spaceId }, userContext) },
    item: { reader: "item.read", read: async () => spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext) },
    comment: { reader: "comment.read", read: async () => spacesCapabilities.queries["comment.read"].run({ id: commentId }, userContext) },
  };
  expect(Object.keys(cases).sort()).toEqual(Object.keys(spacesCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(spacesCapabilities.types)) {
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    assertResourceOpenLink(result.data);
  }
});

test("reaction actions enforce write permission, use actor identity and preserve coded service failures", async () => {
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  const get = spyOn(spacesService.item, "get").mockResolvedValue({
    ...task,
    reactions: [{ emoji: "👍", count: 1, own: true, people: [] }],
  });
  const permission = spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const add = spyOn(spacesService.item.reactions, "add").mockResolvedValue({ ok: true, data: { reactions: [] } });
  const remove = spyOn(spacesService.item.reactions, "remove").mockResolvedValue({ ok: true, data: { reactions: [] } });
  const input = { itemId, emoji: "👍🏽" };
  for (const operation of ["reaction.add", "reaction.remove"] as const) {
    expect((await spacesCapabilities.actions[operation].run(input, userContext)).ok).toBe(false);
    expect((await spacesCapabilities.actions[operation].review(input, userContext)).ok).toBe(false);
  }
  expect(add).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  permission.mockResolvedValue(["write", "write"]);
  expect((await spacesCapabilities.actions["reaction.add"].run(input, userContext)).ok).toBe(true);
  expect(add).toHaveBeenLastCalledWith({
    itemId: itemUuid,
    spaceId: spaceUuid,
    emoji: input.emoji,
    actor: { kind: "user", id: userId },
    reader: { kind: "user", id: userId, locale: "en" },
  });
  const agent = withAuthority({
    ...serviceAccountContext,
    actor: {
      ...serviceAccountContext.actor,
      scopes: ["read", "write"],
      serviceAccount: {
        ...serviceAccountContext.actor.serviceAccount,
        owner: { kind: "organization" },
        access: "own",
        managedBy: null,
        appId: null,
        resourceType: null,
        resourceId: null,
      },
    },
  });
  expect((await spacesCapabilities.actions["reaction.remove"].run(input, agent)).ok).toBe(true);
  expect(remove).toHaveBeenLastCalledWith({
    itemId: itemUuid,
    spaceId: spaceUuid,
    emoji: input.emoji,
    actor: { kind: "service_account", id: serviceAccountId },
    reader: { kind: "service_account", id: serviceAccountId, locale: "en" },
  });
  expect((await spacesCapabilities.actions["reaction.add"].run(input, serviceAccountContext)).ok).toBe(false);
  // A program with all rights of a person reacts for this person, and the reaction keeps the program.
  const delegated = withAuthority({
    ...agent,
    actor: { ...agent.actor, delegatedUser: user },
    accessSubject: { type: "user" as const, userId, delegatedByServiceAccountId: serviceAccountId },
    user,
  });
  expect((await spacesCapabilities.actions["reaction.add"].run(input, delegated)).ok).toBe(true);
  expect(add).toHaveBeenLastCalledWith({
    itemId: itemUuid,
    spaceId: spaceUuid,
    emoji: input.emoji,
    actor: { kind: "service_account", id: serviceAccountId },
    reader: { kind: "user", id: userId, locale: "en" },
  });
  add.mockResolvedValue({
    ok: false,
    error: { code: "REACTION_LIMIT_REACHED", status: 409, message: "An item can have at most 20 different emoji reactions" },
  });
  expect(await spacesCapabilities.actions["reaction.add"].run(input, userContext)).toMatchObject({
    ok: false,
    error: { code: "REACTION_LIMIT_REACHED", status: 409 },
  });
  spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
  const read = await spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext);
  expect(read).toMatchObject({ ok: true, data: { data: { reactions: [{ emoji: "👍", count: 1, own: true, people: [] }] } } });
  expect(get).toHaveBeenLastCalledWith({ id: itemUuid, viewer: { kind: "user", id: userId, locale: "en" } });
});

test("panel place refs select the owning app's public resource reader", () => {
  const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
  const ref = { type: "spaces.space", id: spaceId };
  const reader = resolveCapabilityResourceReader(manifest, ref);
  expect(reader?.localId).toBe("space.read");
  expect(spacesCapabilities.queries["space.read"].input.parse({ id: ref.id })).toEqual({ id: ref.id });
});

for (const [locale, taskContext, eventContext, due, done] of [
  ["en", "Task in Product", "Event in Product", "due Oct 30, 2026", "Done"],
  ["de", "Aufgabe in Product", "Termin in Product", "fällig 30. Okt. 2026", "Erledigt"],
] as const) {
  test(`item reader returns current card facts in ${locale}`, async () => {
    setSystemTime(new Date("2026-10-24T12:00:00Z"));
    spyOn(settings, "get").mockResolvedValue("America/Los_Angeles");
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    const get = spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
    const column = spyOn(spacesService.column, "get").mockResolvedValue({
      id: columnUuid,
      spaceId: spaceUuid,
      name: "Offen",
      color: null,
      rank: "1024",
      isDone: false,
    });
    const read = async (containerName = space.name) => {
      const result = await spacesCapabilities.queries["item.read"].run({ id: itemId }, { ...userContext, locale });
      if (!result.ok) throw new Error("Expected item read");
      expect(capabilityResultSchema(spacesCapabilities.queries["item.read"].data).safeParse(result.data).success).toBeTrue();
      expect(result.data.data.container).toMatchObject({
        ref: { type: "spaces.space", id: spaceId },
        name: containerName,
        permission: "read",
      });
      const view = assertResourceView(result.data, { type: "spaces.space", id: spaceId });
      expect(view).toMatchObject({ title: result.data.data.title, permission: "read", container: { title: containerName } });
      expect(view.context).toBe(result.data.refs![0]!.context);
      expect(view.status).toBe(result.data.refs![0]!.status);
      expect(view.done).toBe(Boolean(result.data.data.completedAt));
      return result.data.refs![0]!;
    };
    expect(await read()).toMatchObject({ context: taskContext, status: "Offen" });
    expect(column).toHaveBeenCalledWith({ id: columnUuid });
    get.mockResolvedValue({ ...task, deadline: "2026-10-30", deadlineAllDay: true });
    expect(await read()).toMatchObject({ context: `${taskContext} · ${due}`, status: "Offen" });
    // An instant uses the app zone, while the all-day deadline above stays on October 30.
    get.mockResolvedValue({ ...task, deadline: "2026-10-31T02:00:00Z", deadlineAllDay: false });
    expect(await read()).toMatchObject({ context: `${taskContext} · ${due}` });
    get.mockResolvedValue({ ...task, deadline: "2026-10-30", deadlineAllDay: true, completedAt: createdAt });
    expect(await read()).toMatchObject({ context: taskContext, status: done });
    get.mockResolvedValue({ ...event, startsAt: "2026-10-31T02:00:00Z", endsAt: "2026-10-31T03:00:00Z" });
    const eventRef = await read();
    expect(eventRef.context).toBe(`${eventContext} · ${locale === "en" ? "Oct 30, 2026" : "30. Okt. 2026"}, 19:00`);
    expect(eventRef).not.toHaveProperty("status");
    get.mockResolvedValue({ ...event, completedAt: createdAt });
    await read();
    get.mockResolvedValue({ ...event, allDay: true, startsAt: "2026-10-31T07:00:00Z", endsAt: "2026-11-01T07:00:00Z" });
    expect((await read()).context).toBe(`${eventContext} · ${locale === "en" ? "Oct 31, 2026" : "31. Okt. 2026"}`);
    spyOn(spacesService.space, "get").mockResolvedValue({ ...space, name: "x".repeat(200) });
    get.mockResolvedValue({ ...task, deadline: "2026-10-30", deadlineAllDay: true });
    const long = await read("x".repeat(200));
    expect(long.context).toHaveLength(200);
    expect(long.context).toEndWith(due);
    column.mockResolvedValue({ id: columnUuid, spaceId: spaceUuid, name: "x".repeat(100), color: null, rank: "1024", isDone: false });
    expect((await read("x".repeat(200))).status).toHaveLength(60);
    spyOn(spacesService.space, "get").mockResolvedValue({ ...space, name: "IT\n  planning" });
    expect((await read("IT\n  planning")).context).not.toContain("\n");
  });
}

test("space.activity bounds escaped actor labels and resumes without dropping bucket positions", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 1),
    cursor: `position-${index + 1}`,
    space: { id: spaceUuid, shortId: spaceId, name: space.name, color: space.color },
    item: { id: itemUuid, shortId: itemId, title: task.title },
    actor: { kind: "user" as const, id: serviceAccountId, displayName: "\u0001".repeat(5000), avatarHash: null },
    action: "task.updated",
    metadata: {},
    occurrenceCount: 1,
    createdAt,
    lastOccurredAt: createdAt,
  }));
  spyOn(spacesService.activity, "list").mockImplementation(async (input) => {
    const offset = input.cursor ? Number(input.cursor.replace("position-", "")) : 0;
    return { items: rows.slice(offset), nextCursor: null };
  });
  const operation = spacesCapabilities.queries["space.activity"];
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await operation.run(operation.input.parse({ space: spaceId, limit: 100, cursor }), userContext);
    if (!result.ok) throw new Error("Expected an activity page");
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
    expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    ids.push(...result.data.data.map((row) => row.id));
    cursor = result.data.page?.hasMore ? result.data.page.nextCursor : undefined;
    if (ids.length > rows.length) throw new Error("Activity cursor repeated a page");
  } while (cursor);
  expect(ids).toEqual(rows.map((row) => row.id));
});

test("space.activity stops before listing when the owning reader denies the container", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["none", "none"]);
  const list = spyOn(spacesService.activity, "list").mockResolvedValue({ items: [], nextCursor: null });
  const operation = spacesCapabilities.queries["space.activity"];
  const result = await operation.run(operation.input.parse({ space: spaceId }), userContext);
  expect(result.ok).toBeFalse();
  if (!result.ok) expect(result.error.status).toBe(404);
  expect(list).not.toHaveBeenCalled();
});

test("declares compatible discussions and standard reader views", () => {
  const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
  expect(discussionsIssues(manifest)).toEqual([]);
  for (const type of ["space", "item"]) expect(typeViewIssues(manifest, type)).toEqual([]);
  expect(manifest.discussions).toEqual({ item: "item", containers: "space.containers", activity: "space.activity" });
  expect(manifest.resourceTypes).toContainEqual({
    type: "space",
    view: true,
    readable: true,
    serviceAccountLevels: ["read", "write", "admin"],
  });
  expect(manifest.resourceTypes).toContainEqual({ type: "item", container: "space", view: true, readable: true });
});

for (const permission of ["read", "write", "admin", "none"] as const) {
  test(`standard Space and item views authorize ${permission} access`, async () => {
    spyOn(settings, "get").mockResolvedValue("UTC");
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(spacesService.space, "getDetail").mockResolvedValue({ ...space, columns: [], virtualColumns: [], tags: [], templates: [] });
    spyOn(grants, "loadSpaceGrants").mockResolvedValue([permission, permission]);
    spyOn(spacesService.item, "get").mockResolvedValue(task);
    spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
    spyOn(spacesService.column, "get").mockResolvedValue(null);
    const container = await spacesCapabilities.queries["space.read"].run({ id: spaceId }, { ...userContext, locale: "de" });
    const item = await spacesCapabilities.queries["item.read"].run({ id: itemId }, userContext);
    expect(container.ok).toBe(permission !== "none");
    expect(item.ok).toBe(permission !== "none");
    if (permission === "none") return;
    if (container.ok) expect(assertResourceView(container.data)).toEqual({ title: space.name, context: "Space", permission });
    if (item.ok) expect(assertResourceView(item.data, { type: "spaces.space", id: spaceId }).permission).toBe(permission);
  });
}

test("activity accepts the shared container and published space alias and rejects ambiguity", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
  const list = spyOn(spacesService.activity, "list").mockResolvedValue({ items: [], nextCursor: null });
  const operation = spacesCapabilities.queries["space.activity"];
  for (const input of [{ space: spaceId }, { container: spaceId }, { container: spaceId, space: spaceId }]) {
    const result = await operation.run(operation.input.parse(input), userContext);
    expect(result.ok && result.data.data).toEqual([]);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ spaceId: spaceUuid }));
  }
  expect(operation.input.safeParse({}).success).toBeFalse();
  expect(operation.input.safeParse({ container: otherSpaceId, space: spaceId }).success).toBeFalse();
  expect(operation.input.safeParse({ container: spaceId, timeZone: "Mars/Base" }).success).toBeFalse();
});

test("discussion containers continue from the same offset when the limit changes", async () => {
  const spaces = [space, { ...space, id: otherSpaceUuid }, { ...space, id: "00000000-0000-4000-8000-000000000003" }];
  const list = spyOn(spacesService.space, "listWithPermission").mockImplementation(async (input) => {
    const offset = input.pagination?.offset ?? 0;
    const perPage = input.pagination?.perPage ?? 50;
    return {
      items: spaces.slice(offset, offset + perPage).map((value) => ({ ...value, permission: "read" })),
      total: spaces.length,
      page: 1,
      perPage,
      hasNext: offset + perPage < spaces.length,
    };
  });
  const operation = spacesCapabilities.queries["space.containers"];
  const first = await operation.run(operation.input.parse({ query: "Product", limit: 1 }), userContext);
  if (!first.ok) throw new Error("Expected containers");
  expect(operation.data.safeParse(first.data.data).success).toBeTrue();
  expect(first.data.data).toEqual({ items: [{ ref: { type: "spaces.space", id: spaceId }, title: space.name }], next: expect.any(String) });
  if (!first.data.data.next) throw new Error("Expected a continuation cursor");
  expect(first.data.page).toEqual({ hasMore: true, nextCursor: first.data.data.next });
  assertDiscussionContainersPage(first.data);
  const last = await operation.run(operation.input.parse({ query: "Product", limit: 2, cursor: first.data.data.next }), userContext);
  if (!last.ok) throw new Error("Expected containers");
  expect(last.data.page).toEqual({ hasMore: false });
  expect(last.data.data).toEqual({
    items: [
      { ref: { type: "spaces.space", id: otherSpaceId }, title: space.name },
      { ref: { type: "spaces.space", id: "third1" }, title: space.name },
    ],
    next: null,
  });
  assertDiscussionContainersPage(last.data);
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: "Product", requiredLevel: "read", pagination: { perPage: 2, offset: 1 } }),
  );
  expect((await operation.run(operation.input.parse({ cursor: "invalid" }), userContext)).ok).toBeFalse();
});

test("Space actions declare a fixed container and flat tools lift it out of domain input", () => {
  const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
  for (const action of manifest.actions.filter((entry) => !entry.localId.startsWith("code.access."))) {
    expect(action.target).toBe(action.localId === "calendar-invitation.response.commit" ? undefined : "space");
    expect(action.inputSchema.properties).not.toHaveProperty("spaceId");
  }
  for (const localId of ["event.invitation.prepare", "event.invitation.commit", "calendar-invitation.response.commit"]) {
    expect(manifest.actions.find((action) => action.localId === localId)?.code).toBe(false);
  }
  const action = manifest.actions.find((action) => action.localId === "task.create")!;
  expect(capabilityCallFromTool("spaces", action, { space: spaceId, columnId, title: "A task" })).toEqual({
    capability: "spaces.task.create",
    target: { type: "spaces.space", id: spaceId },
    refs: {},
    input: { columnId, title: "A task" },
  });
  expect(TaskCreateInputSchema.safeParse({ spaceId, columnId, title: "A task" }).success).toBe(false);
});

test("task run and review reject an item outside the declared Space despite write access", async () => {
  spyOn(spacesService.item, "get").mockResolvedValue({ ...task, spaceId: otherSpaceUuid });
  spyOn(spacesService.space, "get").mockResolvedValue({ ...space, id: otherSpaceUuid });
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const update = spyOn(spacesService.item, "update");
  const input = { itemId, title: "Changed" };
  expect(await spacesCapabilities.actions["task.update"].run(input, userContext)).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(await spacesCapabilities.actions["task.update"].review(input, userContext)).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(update).not.toHaveBeenCalled();
});

test("a blocker must lie in the declared Space too", async () => {
  spyOn(spacesService.item, "get").mockImplementation(async ({ id }) =>
    id === itemUuid ? task : { ...task, id: blockerUuid, spaceId: otherSpaceUuid },
  );
  spyOn(spacesService.space, "get").mockImplementation(async ({ id }) => ({ ...space, id }));
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const add = spyOn(spacesService.item.dependencies, "add");
  const input = { itemId, blockerItemId: blockerId };
  expect((await spacesCapabilities.actions["task.blocker.add"].run(input, userContext)).ok).toBe(false);
  expect((await spacesCapabilities.actions["task.blocker.add"].review!(input, userContext)).ok).toBe(false);
  expect(add).not.toHaveBeenCalled();
});

test("invitation review and execution conceal denied access with the localized item error", async () => {
  spyOn(spacesService.calendarInvitations, "getEventInvitationCommitContext").mockResolvedValue({
    ok: false,
    error: { code: "NOT_FOUND", status: 404, message: "Event not found" },
  });
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const action = spacesCapabilities.actions["event.invitation.commit"];
  const input = { deliveryId: "99999999-9999-4999-8999-999999999999" };
  for (const [locale, message] of [
    ["en", "Item not found"],
    ["de", "Der Eintrag wurde nicht gefunden"],
  ] as const) {
    const context = { ...serviceAccountContext, locale };
    const hidden = { ok: false, error: { code: "NOT_FOUND", status: 404, message } } as const;
    expect(await action.review(input, context)).toEqual(hidden);
    expect(await action.run(input, context)).toEqual(hidden);
  }
});

test("invitation commit checks its Space before recording a draft", async () => {
  spyOn(spacesService.calendarInvitations, "getEventInvitationCommitContext").mockResolvedValue({
    ok: true,
    data: { deliveryId: "delivery", itemId: itemUuid, spaceId: otherSpaceUuid, draftId: "draft", title: event.title },
  });
  spyOn(spacesService.item, "get").mockResolvedValue({ ...event, spaceId: otherSpaceUuid });
  spyOn(spacesService.space, "get").mockResolvedValue({ ...space, id: otherSpaceUuid });
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const commit = spyOn(spacesService.calendarInvitations, "commitEventInvitationAttachment");
  expect((await spacesCapabilities.actions["event.invitation.commit"].run({ deliveryId: "delivery" }, userContext)).ok).toBe(false);
  expect(commit).not.toHaveBeenCalled();
});

test("task edits carry deltas and title preconditions and preserve the conflict code", async () => {
  spyOn(spacesService.item, "get").mockResolvedValue(task);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const update = spyOn(spacesService.item, "update").mockResolvedValue({
    ok: false,
    error: "Title changed; reload and review the current title",
    code: "TITLE_CONFLICT",
    status: 409,
  });
  const input = TaskUpdateInputSchema.parse({ itemId, title: "Next", expectedTitle: task.title, addAssigneeIds: [userId] });
  expect(await spacesCapabilities.actions["task.update"].run(input, userContext)).toMatchObject({
    ok: false,
    error: { code: "TITLE_CONFLICT", status: 409 },
  });
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { title: "Next", expectedTitle: task.title, addAssigneeIds: [userId] },
      access: userContext.authority,
    }),
  );
  expect(
    await spacesCapabilities.actions["task.update"].review({ itemId, title: "Next", expectedTitle: "Stale" }, userContext),
  ).toMatchObject({ ok: false, error: { code: "TITLE_CONFLICT" } });
});

test("event edits carry the repetition that was read and preserve the conflict code", async () => {
  const series: SpaceItem = { ...event, recurrence: { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: event.startsAt!, exdate: [] } };
  spyOn(spacesService.item, "get").mockResolvedValue(series);
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const update = spyOn(spacesService.item, "update").mockResolvedValue({
    ok: false,
    error: "Repetition changed; reload and review the current repetition",
    code: "RECURRENCE_CONFLICT",
    status: 409,
  });
  const action = spacesCapabilities.actions["event.update"];
  const input = action.input.parse({ itemId, recurrence: null, expectedRecurrence: { rrule: "COUNT=5;FREQ=WEEKLY" } });
  expect(await action.run(input, userContext)).toMatchObject({ ok: false, error: { code: "RECURRENCE_CONFLICT", status: 409 } });
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ data: { recurrence: null, expectedRecurrence: { rrule: "COUNT=5;FREQ=WEEKLY", exdate: [] } } }),
  );
  // The review says so before anybody approves.
  expect((await action.review(input, userContext)).ok).toBe(true);
  for (const expectedRecurrence of [null, { rrule: "FREQ=WEEKLY" }])
    expect(await action.review({ ...input, expectedRecurrence }, userContext)).toMatchObject({
      ok: false,
      error: { code: "RECURRENCE_CONFLICT" },
    });
});

test("task and event create keep separate capability idempotency scopes", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  const create = spyOn(spacesService.item, "create").mockResolvedValue({ ok: true, data: task });
  const context = { ...userContext, idempotencyKey: "one-key-two-actions" };
  await spacesCapabilities.actions["task.create"].run({ columnId, title: "Task" }, context);
  await spacesCapabilities.actions["event.create"].run(
    { columnId, title: "Event", startsAt: "2026-11-05T08:00:00.000Z", endsAt: "2026-11-05T09:00:00.000Z" },
    context,
  );
  const [taskCall, eventCall] = create.mock.calls;
  expect(taskCall?.[0].data.requestKey).toBeString();
  expect(eventCall?.[0].data.requestKey).toBeString();
  expect(taskCall?.[0].data.requestKey).not.toBe(eventCall?.[0].data.requestKey);
});

test("creation reviews preserve every supplied domain field and bound compact previews", async () => {
  spyOn(spacesService.space, "get").mockResolvedValue(space);
  spyOn(grants, "loadSpaceGrants").mockResolvedValue(["write", "write"]);
  spyOn(spacesService.space, "getDetail").mockResolvedValue({ ...space, columns: [], virtualColumns: [], tags: [], templates: [] });
  spyOn(spacesService.item, "listAssignableUsers").mockResolvedValue([
    { id: userId, kind: "user", uid: "spaces-user", displayName: "Spaces User", avatarHash: null },
  ]);
  const taskReview = await spacesCapabilities.actions["task.create"].review!(
    {
      columnId: "Col001",
      title: "Prepare",
      priority: "high",
      estimatedDurationMinutes: 90,
      assigneeIds: [userId],
      tagIds: [],
      references: [{ ref: { type: "mail.message", id: "Mail01" }, label: "Source" }],
    },
    userContext,
  );
  expect(taskReview.ok).toBeTrue();
  if (taskReview.ok) {
    assertCapabilityReview(taskReview.data);
    for (const value of ["high", "90 minutes", "Spaces User", "Source: mail.message:Mail01", "Col001"])
      expect(reviewText(taskReview)).toContain(value);
  }
  const eventReview = await spacesCapabilities.actions["event.create"].review!(
    {
      columnId: "Col001",
      title: "Review",
      startsAt: "2026-11-08T10:00:00Z",
      endsAt: "2026-11-08T11:00:00Z",
      location: "Office",
      url: "https://example.test/event",
      allDay: false,
      recurrence: { rrule: "FREQ=WEEKLY;COUNT=2", exdate: [] },
      description: "🦋".repeat(2000),
    },
    userContext,
  );
  expect(eventReview.ok).toBeTrue();
  if (eventReview.ok) {
    assertCapabilityReview(eventReview.data);
    for (const value of ["Office", "https://example.test/event", "FREQ=WEEKLY;COUNT=2", "All day: No"])
      expect(reviewText(eventReview)).toContain(value);
    const { view: _view, ...compact } = eventReview.data;
    expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThan(32 * 1024);
  }
});

for (const [locale, deadline, assignees, done] of [
  ["en", "Deadline", "Assignees", "Done"],
  ["de", "Fällig am", "Zugewiesene Personen", "Erledigt"],
] as const) {
  test(`task reader supplies an authorized preview in ${locale} using existing relations`, async () => {
    setSystemTime(new Date("2026-10-24T12:00:00Z"));
    spyOn(settings, "get").mockResolvedValue("America/Los_Angeles");
    spyOn(spacesService.space, "get").mockResolvedValue(space);
    spyOn(grants, "loadSpaceGrants").mockResolvedValue(["read", "read"]);
    spyOn(spacesService.item.attachments, "list").mockResolvedValue([]);
    const get = spyOn(spacesService.item, "get").mockResolvedValue({
      ...task,
      deadline: "2026-10-30",
      deadlineAllDay: true,
      assignees: [{ id: userId, kind: "user", displayName: "Ada Example", avatarHash: null }],
    });
    for (const completedAt of [null, createdAt]) {
      if (completedAt)
        get.mockResolvedValue({
          ...task,
          completedAt,
          deadline: "2026-10-30",
          deadlineAllDay: true,
          assignees: [{ id: userId, kind: "user", displayName: "Ada Example", avatarHash: null }],
        });
      const result = await spacesCapabilities.queries["item.read"].run({ id: itemId }, { ...userContext, locale });
      if (!result.ok) throw new Error("Expected readable task");
      const view = bindView(result.data.view, result.data.data);
      validateBlocks(view.blocks, "preview", { appId: "spaces", appPrefixes: ["/app/spaces"], envelope: result.data });
      expect(view.blocks).toEqual([
        {
          kind: "Detail",
          title: "Ship capability",
          items: [
            {
              label: "Status",
              value: completedAt ? "done" : "open",
              type: "status",
              states: {
                open: { label: completedAt ? (locale === "de" ? "Offen" : "Open") : "In progress", tone: "info" },
                done: { label: done, tone: "ok" },
              },
            },
            { label: deadline, value: locale === "de" ? "30. Okt. 2026" : "Oct 30, 2026" },
            { label: assignees, value: "Ada Example" },
            { label: "Space", value: "Product" },
          ],
        },
      ]);
    }
    // P4 Rundgang m01: a task without deadline or assignees leaves those facts out instead of a raw "None".
    get.mockResolvedValue({ ...task, completedAt: createdAt });
    const bare = await spacesCapabilities.queries["item.read"].run({ id: itemId }, { ...userContext, locale });
    if (!bare.ok) throw new Error("Expected readable task");
    const bareView = bindView(bare.data.view, bare.data.data);
    validateBlocks(bareView.blocks, "preview", { appId: "spaces", appPrefixes: ["/app/spaces"], envelope: bare.data });
    const detail = bareView.blocks[0] as { title: string; items: { label: string }[] };
    expect(detail.title).toBe("Ship capability");
    expect(detail.items.map((item) => item.label)).toEqual(["Status", "Space"]);
    expect(JSON.stringify(bareView.blocks)).not.toMatch(/"(None|Keine|Task|Aufgabe)"/);
  });
}

test("every Query people see says in English and German what it did once it finished", async () => {
  const { spacesCapabilityPresentation } = await import("./capability-presentation");
  const visible = Object.entries(spacesCapabilities.queries).filter(([, query]) => !("appOnly" in query && query.appOnly));
  const queries = spacesCapabilityPresentation.translations.de?.queries ?? {};
  const missing = visible.flatMap(([id]) => {
    const english = spacesCapabilityPresentation.doneTitles?.[id];
    const german = (queries as Record<string, { doneTitle?: string }>)[id]?.doneTitle;
    return english && german ? [] : [id];
  });
  expect(missing).toEqual([]);
});
