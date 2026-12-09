import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { z } from "zod";
import {
  MessageDraftCreateDataSchema,
  MessageDraftCreateInputSchema,
  MessageDraftSendersDataSchema,
  MessageDraftSendersInputSchema,
  messageDraftsIssues,
} from "../contracts/message-drafts";
import * as settings from "../services/settings";
import { messageDraftProviders } from "./message-draft-providers";
import { compileCapabilityManifest } from "./testing";

// #4777: an app drafts a message for people through the messageDrafts role, without knowing which app provides it.
const now = Date.parse("2026-12-09T00:00:00Z");
const originalOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
let publicUrl: ReturnType<typeof spyOn<typeof settings, "get">>;
beforeEach(() => {
  setSystemTime(new Date(now));
  process.env.CLOUD_CORE_INTERNAL_ORIGIN = "http://core.test";
  publicUrl = spyOn(settings, "get").mockResolvedValue("https://cloud.example.test");
});
afterEach(() => {
  publicUrl.mockRestore();
  setSystemTime();
  if (originalOrigin === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
  else process.env.CLOUD_CORE_INTERNAL_ORIGIN = originalOrigin;
});

const unused = async () => ({ ok: false as const, error: { code: "NOT_FOUND", message: "Unused", status: 404 as const } });
const senders = (data: z.ZodType = MessageDraftSendersDataSchema, openWorld = false) => ({
  title: "List senders",
  description: "List senders.",
  input: MessageDraftSendersInputSchema,
  data,
  openWorld,
  run: unused,
});
const create = (idempotency: "required" | "none" = "required") => ({
  title: "Create draft",
  description: "Create a draft.",
  input: MessageDraftCreateInputSchema,
  data: MessageDraftCreateDataSchema,
  destructive: false,
  openWorld: false,
  idempotency,
  run: unused,
});
const provider = (appId: string, queries = { "draft.senders": senders() }, actions = { "draft.create": create() }) =>
  compileCapabilityManifest(appId, {
    protocolVersion: 2,
    queries,
    actions,
    messageDrafts: { senders: "draft.senders", create: "draft.create" },
  });
const catalogApp = (appId: string, manifest: ReturnType<typeof compileCapabilityManifest>) => ({
  appId,
  appName: appId,
  appIcon: "mail",
  appDescription: appId,
  manifest,
});

test("a provider that matches the contract compiles with its role", () => {
  const manifest = provider("post");
  expect(manifest.messageDrafts).toEqual({ senders: "draft.senders", create: "draft.create" });
  expect(messageDraftsIssues(manifest)).toEqual([]);
});

test("a role with another schema, an open world, or a create without idempotency is refused when it compiles", () => {
  expect(() => provider("post", { "draft.senders": senders(z.array(z.object({ id: z.string() }).strict())) })).toThrow(
    "messageDrafts does not match the message-drafts contract",
  );
  expect(() => provider("post", { "draft.senders": senders(MessageDraftSendersDataSchema, true) })).toThrow("openWorld: false");
  expect(() => provider("post", undefined, { "draft.create": create("none") })).toThrow("idempotency key");
  expect(() =>
    compileCapabilityManifest("post", {
      protocolVersion: 2,
      queries: { "draft.senders": senders() },
      messageDrafts: { senders: "draft.senders", create: "draft.create" },
    }),
  ).toThrow("No Query or Action named draft.create");
});

test("discovery returns the matching providers of the person catalog and skips a role with another schema", async () => {
  // A registry entry is checked once; a role whose Query changed its data schema no longer matches and is skipped.
  const changed = compileCapabilityManifest("other", {
    protocolVersion: 2,
    queries: { "draft.senders": senders(z.array(z.object({ id: z.string() }).strict())) },
    actions: { "draft.create": create() },
  });
  const apps = [
    catalogApp("post", provider("post")),
    catalogApp("other", { ...changed, messageDrafts: { senders: "draft.senders", create: "draft.create" } }),
    catalogApp("plain", compileCapabilityManifest("plain", { protocolVersion: 2, queries: { "draft.senders": senders() } })),
  ];
  const found = await messageDraftProviders(
    {
      cookie: "session=fixture",
      transport: async (request) => {
        expect(request.headers.get("cookie")).toBe("session=fixture");
        return Response.json({ protocolVersion: 2, apps, page: { hasMore: false } });
      },
    },
    { deadline: now + 60_000 },
  );
  expect(found.map((entry) => [entry.app.appId, entry.senders, entry.create])).toEqual([["post", "draft.senders", "draft.create"]]);
});

test("discovery is bounded like every role discovery", async () => {
  let calls = 0;
  const page = (next: string) => Response.json({ protocolVersion: 2, apps: [], page: { hasMore: true, nextCursor: next } });
  await expect(messageDraftProviders({ transport: async () => page(`cursor-${++calls}`) }, { deadline: now + 60_000 })).rejects.toThrow(
    "MESSAGE_DRAFT_CALL_BUDGET",
  );
  await expect(messageDraftProviders({ transport: async () => page("same") }, { deadline: now + 60_000 })).rejects.toThrow(
    "MESSAGE_DRAFT_CURSOR_LOOP",
  );
});
