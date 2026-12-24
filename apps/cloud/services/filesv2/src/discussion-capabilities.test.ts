import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { assertDiscussionContainersPage } from "@k2b/cloud/capabilities/testing";
import { type CapabilityExecutionContext, DiscussionContainersDataSchema, DiscussionContainersInputSchema } from "@k2b/cloud/contracts";

import { stubConnections } from "../../../../../scripts/fixtures/platform";
import { testActor } from "../test/files-call";

// continuations are sealed with a key of the platform's secret
const secret = stubConnections();
afterAll(() => secret.mockRestore());

const calls: unknown[] = [];
let denied = false;
let bases = [{ id: "a" }, { id: "b" }];

const context: CapabilityExecutionContext = {
  actor: testActor,
  accessSubject: { type: "user", userId: "subject" },
  user: testActor.kind === "user" ? testActor.user : null,
  locale: "en",
  requestId: "test",
  origin: "app",
  signal: new AbortController().signal,
};
class FilesError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}
mock.module("./api/api-error", () => ({ apiError: (error: FilesError) => ({ code: error.code, status: error.status }) }));
mock.module("./files-call", () => ({
  capabilityCall: (value: unknown) => {
    calls.push(value);
    return value;
  },
}));
mock.module("./service", () => ({
  FilesError,
  filesService: {
    baseNames: async () => {
      if (denied) throw new FilesError("forbidden", 403);
      return bases;
    },
    discussionFolderPage: async (call: unknown, input: { baseId: string; after?: string }) => {
      expect(call).toBe(context);
      return {
        items: Array.from({ length: 4 }, (_, i) => ({
          ref: { type: "filesv2.folder", id: `${input.baseId}${input.after ?? ""}${i}` },
          title: `Folder ${i}`,
        })),
        next: input.after ? null : "source-next",
      };
    },
  },
}));
const { discussionQueries } = await import("./discussion-capabilities");
const query = discussionQueries["folder.containers"];
afterEach(() => {
  denied = false;
  bases = [{ id: "a" }, { id: "b" }];
  calls.length = 0;
});

test("container pagination preserves every row with changing limits, source pages and bases", async () => {
  let cursor: string | undefined;
  const ids = [];
  let pages = 0;
  do {
    const result = await query.run(DiscussionContainersInputSchema.parse({ limit: pages % 2 ? 3 : 1, cursor }), context);
    if (!result.ok) throw new Error("expected a page");
    expect(DiscussionContainersDataSchema.safeParse(result.data.data).success).toBe(true);
    assertDiscussionContainersPage(result.data);
    ids.push(...result.data.data.items.map((item) => item.ref.id));
    cursor = result.data.data.next ?? undefined;
    if (++pages > 16) throw new Error("Pagination did not progress");
  } while (cursor);
  expect(ids).toHaveLength(16);
  expect(new Set(ids).size).toBe(16);
  expect(calls.every((call) => call === context)).toBe(true);
});

test("empty filtered pages retain continuation and changed query or invalid cursor fails", async () => {
  const result = await query.run(DiscussionContainersInputSchema.parse({ query: "absent" }), context);
  if (!result.ok) throw new Error("expected a page");
  expect(result.data.data.items).toEqual([]);
  expect(result.data.data.next).not.toBeNull();
  assertDiscussionContainersPage(result.data);
  for (const input of [{ cursor: "invalid" }, { cursor: result.data.data.next, query: "changed" }])
    await expect(query.run(DiscussionContainersInputSchema.parse(input), context)).rejects.toMatchObject({
      code: "cursor_invalid",
      status: 409,
    });
});

test("caller permission denial remains a visible failure under the incoming identity", async () => {
  denied = true;
  await expect(query.run(DiscussionContainersInputSchema.parse({}), context)).rejects.toMatchObject({ code: "forbidden", status: 403 });
  expect(calls).toEqual([context]);
});

test("a continuation opens only for its reader, unchanged, while its storage is still theirs", async () => {
  const first = await query.run(DiscussionContainersInputSchema.parse({ limit: 1 }), context);
  if (!first.ok) throw new Error("expected a page");
  const next = first.data.data.next!;
  expect((await query.run(DiscussionContainersInputSchema.parse({ limit: 1, cursor: next }), context)).ok).toBe(true);
  // one bit of it changed
  const sealed = Buffer.from(next.slice("c1.".length), "base64url");
  sealed[sealed.length - 1]! ^= 1;
  const changed = `c1.${sealed.toString("base64url")}`;
  await expect(query.run(DiscussionContainersInputSchema.parse({ limit: 1, cursor: changed }), context)).rejects.toMatchObject({
    code: "cursor_invalid",
    status: 409,
  });
  // another reader
  const other = { ...context, accessSubject: { type: "user" as const, userId: "someone-else" } };
  await expect(query.run(DiscussionContainersInputSchema.parse({ limit: 1, cursor: next }), other)).rejects.toMatchObject({
    code: "cursor_invalid",
    status: 409,
  });
  // the storage it continues is no longer the reader's
  bases = [{ id: "b" }];
  await expect(query.run(DiscussionContainersInputSchema.parse({ limit: 1, cursor: next }), context)).rejects.toMatchObject({
    code: "cursor_invalid",
    status: 409,
  });
});
