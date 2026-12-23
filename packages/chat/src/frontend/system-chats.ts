import { createApiClient } from "@k2b/cloud/browser";
import { createSignal, onCleanup, onMount } from "solid-js";
import type { z } from "zod";
import type { ApiType } from "../api";
import {
  ConversationSchema,
  type ForResourceSchema,
  ResourceDiscussionSchema,
  ResourceLocationSchema,
  SystemChatPageSchema,
  type SystemChatParamSchema,
  ThreadListSchema,
  type ThreadQuerySchema,
  ThreadSchema,
} from "../service/contracts";

export type SystemChatPage = z.infer<typeof SystemChatPageSchema>;
export type ThreadQuery = z.input<typeof ThreadQuerySchema>;
export const containerIcon = (icon: string | null | undefined) =>
  icon && icon.trim() === icon && /^ti ti-[a-z0-9-]+$/.test(icon) && icon.length <= 80 ? icon : "ti ti-messages";

const client = () => createApiClient<ApiType>({ baseUrl: "/api/chat" });
const response = async <T>(result: Pick<Response, "ok" | "status" | "json">, schema: z.ZodType<T>): Promise<T> => {
  if (!result.ok) throw new Error(`Chat request failed: ${result.status}`);
  return schema.parse(await result.json());
};

export const loadSystemChats = async (query: { cursors?: SystemChatPage["cursors"] }, signal: AbortSignal) => {
  const page = await response(
    await client()["system-chats"].$get({ query: query.cursors ? { cursors: JSON.stringify(query.cursors) } : {} }, { init: { signal } }),
    SystemChatPageSchema,
  );
  return page;
};
export const openSystemChat = async (param: z.infer<typeof SystemChatParamSchema>) =>
  response(await client()["system-chats"][":resourceType"][":resourceId"].open.$post({ param }), ConversationSchema);
/** Where the discussion about a resource the host page shares is; reading creates nothing. */
export const locateResource = async (ref: z.infer<typeof ForResourceSchema>["ref"]) =>
  response(await client()["system-chats"]["for-resource"].$get({ query: { type: ref.type, id: ref.id } }), ResourceLocationSchema);
/** Starts or opens the discussion about a resource: its container's chat, or its item's thread there. */
export const openResourceDiscussion = async (ref: z.infer<typeof ForResourceSchema>["ref"]) =>
  response(await client()["system-chats"]["for-resource"].$post({ json: { ref } }), ResourceDiscussionSchema);
export const loadSystemThreads = async (id: string, query: ThreadQuery, signal: AbortSignal) =>
  response(
    await client().conversations[":conversation"].threads.$get({ param: { conversation: id }, query }, { init: { signal } }),
    ThreadListSchema,
  );
export const openResourceThread = async (id: string, input: z.infer<typeof ForResourceSchema>) =>
  response(
    await client().conversations[":conversation"].threads["for-resource"].$post({ param: { conversation: id }, json: input }),
    ThreadSchema,
  );

/** Shared by the desktop sidebar and phone list; no browser request before hydration. */
export function createSystemChatList() {
  const [page, setPage] = createSignal<SystemChatPage>();
  // "idle" until it starts in the browser, so the server and the first render there show the same
  const [status, setStatus] = createSignal<"idle" | "loading" | "ready" | "failed">("idle");
  const [more, setMore] = createSignal(false);
  let controller: AbortController | undefined;
  const load = async (append = false) => {
    controller?.abort();
    const request = new AbortController();
    controller = request;
    setStatus("loading");
    setMore(append);
    try {
      const previous = page();
      const next = await loadSystemChats(append ? { cursors: previous?.cursors ?? {} } : {}, request.signal);
      if (request.signal.aborted) return;
      if (append && previous) {
        const items = new Map(previous.items.map((item) => [`${item.ref.type}:${item.ref.id}`, item]));
        for (const item of next.items) items.set(`${item.ref.type}:${item.ref.id}`, item);
        next.items = [...items.values()];
      }
      setPage(next);
      setStatus("ready");
    } catch {
      if (!request.signal.aborted) setStatus("failed");
    }
  };
  onMount(() => void load());
  onCleanup(() => controller?.abort());
  return { page, status, more, load };
}
