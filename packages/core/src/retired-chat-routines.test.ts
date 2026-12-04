import { expect, test } from "bun:test";
import { Hono } from "hono";
import { retireChatTaskSchedules } from "./retired-chat-routines";

test("every restart removes old timers, including recovery, without registering or processing work", async () => {
  const ids = new Set(["task:old-task", "core:ai-chat-tasks:recover"]);
  const removed: string[] = [];
  const scheduler = {
    list: async () => [...ids].map((id) => ({ id })),
    delete: async ({ id }: { id: string }) => {
      removed.push(id);
      ids.delete(id);
    },
  };
  await retireChatTaskSchedules(scheduler);
  await retireChatTaskSchedules(scheduler);
  expect(ids.size).toBe(0);
  expect(removed).toEqual(["task:old-task", "core:ai-chat-tasks:recover"]);
});

test("failed cleanup is reported and retried even after the definition disappears", async () => {
  const ids = new Set(["task:old-task", "core:ai-chat-tasks:recover"]);
  const removed: string[] = [];
  let fail = true;
  const scheduler = {
    list: async () => [...ids].map((id) => ({ id })),
    delete: async ({ id }: { id: string }) => {
      removed.push(id);
      ids.delete(id);
      if (id === "task:old-task" && fail) {
        fail = false;
        throw new Error("broker unavailable after definition removal");
      }
    },
  };
  await expect(retireChatTaskSchedules(scheduler)).rejects.toThrow("Retired chat schedule cleanup failed");
  expect(ids.size).toBe(0);
  await retireChatTaskSchedules(scheduler);
  await retireChatTaskSchedules(scheduler);
  expect(removed).toEqual(["task:old-task", "core:ai-chat-tasks:recover", "task:old-task"]);
});

test("Core no longer advertises routine types, readers or actions", async () => {
  const { aiCapabilities } = await import("./capabilities");
  expect(Object.keys(aiCapabilities.types ?? {})).not.toContain("ai.task");
  for (const name of [...Object.keys(aiCapabilities.queries ?? {}), ...Object.keys(aiCapabilities.actions ?? {})]) {
    expect(name).not.toMatch(/^ai\.(tasks\.|task\.)/);
  }
  expect(aiCapabilities.actions["ai.chat.send"]).toBeDefined();
});

test("the retained routine router exposes definition exports only", async () => {
  const { aiChatTaskExportRoutes } = await import("./ai-chat-task-export-routes");
  const endpoints = new Set(
    aiChatTaskExportRoutes.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`),
  );
  expect([...endpoints]).toEqual(["GET /tasks/export", "GET /admin/tasks/export"]);
  const router = new Hono().route("/", aiChatTaskExportRoutes).get("/unrelated", (c) => c.text("ok"));
  expect((await router.request("/unrelated")).status).toBe(200);
});

test("retirement observes shutdown between schedule IDs", async () => {
  const abort = new AbortController();
  const removed: string[] = [];
  await expect(
    retireChatTaskSchedules(
      {
        list: async () => [{ id: "first" }, { id: "second" }],
        delete: async ({ id }) => {
          removed.push(id);
          abort.abort();
        },
      },
      abort.signal,
    ),
  ).rejects.toThrow();
  expect(removed).toEqual(["first"]);
});

test("shutdown preserves collected cleanup failures for the interval error report", async () => {
  const abort = new AbortController();
  const removed: string[] = [];
  await expect(
    retireChatTaskSchedules(
      {
        list: async () => [{ id: "failed-id" }, { id: "unstarted-id" }],
        delete: async ({ id }) => {
          removed.push(id);
          abort.abort();
          throw new Error("cleanup failed");
        },
      },
      abort.signal,
    ),
  ).rejects.toThrow("failed-id: cleanup failed");
  expect(removed).toEqual(["failed-id"]);
});
