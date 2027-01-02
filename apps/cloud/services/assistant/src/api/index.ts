import { aiConversations, isCloudAiFirecrawlConfigured, isConversationResourceCursor, readWebPageForPerson } from "@k2b/cloud/ai";
import {
  type AuthContext,
  auth,
  CodeOverviewError,
  err,
  fail,
  getLocale,
  getTimeZone,
  hasCredentialScope,
  ok,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  respond,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { getLocalizedRuntimeContext } from "@k2b/cloud/ssr/runtime";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { chatCodeApi } from "../chat-code/api";
import { loadAssistantChatContextSnapshot, loadAssistantChatSources } from "../chat-context";
import { SaveChatWorkspaceSchema } from "../chat-workspace";
import { loadAssistantChatWorkspace, saveAssistantChatWorkspace } from "../chat-workspace-service";
import { loadCodeStats, loadManagedCodePage } from "../code-list";
import { catalogPerApp } from "../code-place";
import { loadAssistantProjectContextSnapshot } from "../project-context";
import { loadAssistantSidebarSnapshot, openQuestionsCaller, placeAppsFromCatalog } from "../sidebar";
import { loadAssistantSidebarPreview } from "../sidebar-preview";

/** Chats belong to a person: null for an account with rights of its own and for the account of an object. */
const actorUser = (c: Context<AuthContext>) => auth.getCaller(c).person;

/** The platform's sources query: `kind` lists kinds separated by commas, `observed=true` leaves out Project context. */
const ChatSourcesQuery = z.object({
  q: z.string().trim().max(500).optional(),
  cursor: z
    .string()
    .min(1)
    .max(2_048)
    .refine((value) => isConversationResourceCursor(value, "conversation"), "Invalid source cursor")
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  kind: z
    .string()
    .max(64)
    .transform((value) => value.split(","))
    .pipe(z.array(z.enum(["result", "web", "file", "resource", "activity"])).min(1))
    .optional(),
  observed: z.enum(["true", "false"]).optional(),
});

const app = new Hono<AuthContext>()
  .use(rateLimit())
  .use("*", auth.requireRole("authenticated"))
  .use("*", auth.requireUser())
  .route("/chat-code", chatCodeApi)
  // Gustav › Code on v2: further pages of Code the person manages, and the stats of a further page of their own Code.
  .get("/code-list/managed", v("query", z.object({ cursor: z.string().min(1).max(2_048).optional() })), async (c) => {
    try {
      const page = await loadManagedCodePage(
        openQuestionsCaller(c),
        catalogPerApp(getLocale(c), auth.getAuthority(c)),
        getLocalizedRuntimeContext(c).apps,
        getTimeZone(c),
        c.req.valid("query").cursor,
      );
      return respond(c, ok(page));
    } catch (error) {
      // Core's overview names a bad cursor and its rate limit; anything else is "not now", and the list offers to retry.
      if (error instanceof CodeOverviewError && error.status === 400) return respond(c, fail(err.badInput("Invalid cursor")));
      if (error instanceof CodeOverviewError && error.status === 429) return respond(c, fail(err.tooManyRequests()));
      return respond(c, fail(err.unavailable("Code you manage could not be loaded. Try again.")));
    }
  })
  // A read sent as POST for its list of ids: a read-only credential may send it.
  .post("/code-list/stats", auth.readOnly, v("json", z.object({ codeIds: z.array(z.string().min(1).max(64)).min(1).max(50) })), async (c) =>
    respond(c, ok(await loadCodeStats(openQuestionsCaller(c), c.req.valid("json").codeIds, getTimeZone(c)))),
  )
  .get("/workspace/sidebar", async (c) => {
    const user = actorUser(c);
    if (!user) return respond(c, fail(err.forbidden("Assistant requires a user-backed actor")));
    return respond(
      c,
      ok(
        await loadAssistantSidebarSnapshot(
          { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
          { locale: getLocale(c), timeZone: getTimeZone(c), caller: openQuestionsCaller(c) },
          placeAppsFromCatalog(catalogPerApp(getLocale(c), auth.getAuthority(c))),
        ),
      ),
    );
  })
  .get("/workspace/conversations/:conversationId/preview", async (c) => {
    const user = actorUser(c);
    if (!user) return respond(c, fail(err.forbidden("Assistant requires a user-backed actor")));
    const preview = await loadAssistantSidebarPreview(
      { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
      c.req.param("conversationId"),
    );
    return preview ? respond(c, ok(preview)) : respond(c, fail(err.notFound("Conversation")));
  })
  .get("/workspace/conversations/:conversationId/context", async (c) => {
    const user = actorUser(c);
    if (!user) return respond(c, fail(err.forbidden("Assistant requires a user-backed actor")));
    const snapshot = await loadAssistantChatContextSnapshot(
      { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
      c.req.param("conversationId")!,
      { timeZone: getTimeZone(c), locale: getLocale(c) },
    );
    return snapshot ? respond(c, ok(snapshot)) : respond(c, fail(err.notFound("Conversation")));
  })
  .get("/workspace/conversations/:conversationId/tabs", async (c) => {
    const workspace = await loadAssistantChatWorkspace(auth.getAuthority(c), c.req.param("conversationId"));
    return workspace ? respond(c, ok(workspace)) : respond(c, fail(err.notFound("Conversation")));
  })
  .put("/workspace/conversations/:conversationId/tabs", v("json", SaveChatWorkspaceSchema), async (c) => {
    const result = await saveAssistantChatWorkspace(auth.getAuthority(c), c.req.param("conversationId")!, c.req.valid("json"));
    return result ? respond(c, ok(result)) : respond(c, fail(err.notFound("Conversation")));
  })
  .get("/workspace/conversations/:conversationId/sources", v("query", ChatSourcesQuery), async (c) => {
    const user = actorUser(c);
    if (!user) return respond(c, fail(err.forbidden("Assistant requires a user-backed actor")));
    const query = c.req.valid("query");
    const page = await loadAssistantChatSources(
      { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
      c.req.param("conversationId")!,
      {
        q: query.q,
        cursor: query.cursor,
        limit: query.limit,
        kinds: query.kind,
        observed: query.observed === "true",
      },
    );
    return page ? respond(c, ok(page)) : respond(c, fail(err.notFound("Conversation")));
  })
  .get("/workspace/web-reader", async (c) => respond(c, ok({ available: await isCloudAiFirecrawlConfigured() })))
  .post(
    "/workspace/conversations/:conversationId/web-reader",
    auth.readOnly,
    v("json", z.object({ url: z.string().min(1).max(2_048), confirmed: z.boolean().optional() }).strict()),
    async (c) => {
      const user = actorUser(c);
      if (!user) return respond(c, fail(err.forbidden("Assistant requires a user-backed actor")));
      const conversation = await aiConversations.getConversationByShortId({
        shortId: c.req.param("conversationId")!,
        ownerUserId: user.id,
      });
      if (!conversation) return respond(c, fail(err.notFound("Conversation")));
      setRequestTimeout(c, 120);
      try {
        const result = await readWebPageForPerson({
          actor: c.get("actor"),
          conversationId: conversation.id,
          ...c.req.valid("json"),
          recordProvenance: hasCredentialScope(auth.getAuthority(c), "assistant", "write", "admin"),
          signal: c.req.raw.signal,
        });
        return respond(c, ok(result));
      } finally {
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
      }
    },
  )
  .get("/workspace/projects/:projectId/context", async (c) => {
    const snapshot = await loadAssistantProjectContextSnapshot(auth.getAuthority(c), c.req.param("projectId")!, c.req.raw.signal);
    return snapshot ? respond(c, ok(snapshot)) : respond(c, fail(err.notFound("Project")));
  });

export default app;
export type ApiType = typeof app;
