import type { AiConversationService, AiStoredMessage, aiProjects } from "@k2b/cloud/ai";
import type { BlockView } from "@k2b/cloud/blocks";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { dates, err, fail, i18n, ok } from "@k2b/stdlib";
import { z } from "zod";

/**
 * What a chat preview shows at most; the chat itself stays one click away. Results come from a bounded window of the
 * newest, so results that name another app's object cannot push the chat's own out of the table.
 */
export const CHAT_PREVIEW_LIMITS = Object.freeze({ answerChars: 1_500, messages: 20, results: 5, resultWindow: 25 });

export const ChatReadInputSchema = z
  .object({ id: z.string().min(1).max(100).describe("Exact ID from an assistant.chat ref returned by chat.search.") })
  .strict();

export const ChatReadDataSchema = z.object({
  id: z.string(),
  title: z.string(),
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  place: z.string().nullable(),
  lastUsedAt: z.string(),
  latestAnswer: z.string().nullable().describe("Gustav's latest answer, cut to 1,500 characters."),
  results: z
    .array(z.object({ title: z.string(), kind: z.enum(["file", "visualization"]), lastSeenAt: z.string() }))
    .describe("The newest results Gustav delivered in this chat: files and visualizations, at most 5."),
});

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      chat: "Chat",
      project: "Project",
      place: "Place",
      lastUsed: "Last used",
      latestAnswer: "Latest answer",
      results: "Results in this chat",
      what: "What",
      kind: "Kind",
      file: "File",
      visualization: "Visualization",
      userRequired: "Reading a chat requires a user account.",
      notFound: "Chat not found.",
      read: ({ title }: { title: string }) => `Read chat “${title}”.`,
    },
    de: {
      chat: "Chat",
      project: "Projekt",
      place: "Ort",
      lastUsed: "Zuletzt",
      latestAnswer: "Letzte Antwort",
      results: "Ergebnisse im Chat",
      what: "Was",
      kind: "Art",
      file: "Datei",
      visualization: "Darstellung",
      userRequired: "Zum Lesen eines Chats ist ein Benutzerkonto erforderlich.",
      notFound: "Chat nicht gefunden.",
      read: ({ title }) => `Chat „${title}“ gelesen.`,
    },
  },
});

type ChatReaderStore = Pick<AiConversationService, "getConversationByShortId" | "listMessagesPage" | "listConversationSources">;
type ChatReaderProjects = Pick<typeof aiProjects, "get">;
type ChatReaderContext = Pick<CapabilityExecutionContext, "actor" | "accessSubject" | "locale">;

/** Only what Gustav wrote: no tool calls, no tool results, no reasoning. */
const answerText = (message: AiStoredMessage): string =>
  message.message.role !== "assistant"
    ? ""
    : message.message.content
        .flatMap((part) => (typeof part === "string" ? [part] : part.type === "text" ? [part.text] : []))
        .join("\n\n")
        .trim();

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);

/**
 * Reads one of the person's own chats for a preview: its project and place, Gustav's latest answer, and the files and
 * visualizations the chat delivered. Another person's chat, and one that is gone, read as not found.
 */
export const readAssistantChat = async (
  input: z.infer<typeof ChatReadInputSchema>,
  context: ChatReaderContext,
  store: ChatReaderStore,
  projects: ChatReaderProjects,
  timeZone: string,
) => {
  const { t } = messages.resolve(context.locale ? [context.locale] : []);
  if (context.accessSubject.type !== "user") return fail(err.forbidden(t.userRequired));
  const ownerUserId = context.accessSubject.userId;
  const chat = await store.getConversationByShortId({ shortId: input.id, ownerUserId });
  if (!chat || chat.createdByUserId !== ownerUserId) return fail(err.notFound(t.notFound));
  const [page, sources, project] = await Promise.all([
    store.listMessagesPage({ conversationId: chat.id, limit: CHAT_PREVIEW_LIMITS.messages }),
    store.listConversationSources({ conversationId: chat.id, kinds: ["result"], limit: CHAT_PREVIEW_LIMITS.resultWindow }),
    // The project's name only while the person may still read the project.
    chat.projectId ? projects.get(chat.projectId, context) : null,
  ]);
  const latest = [...page.messages]
    .reverse()
    .map(answerText)
    .find((text) => text.length > 0);
  // Results that name another app's object wait for names read for the viewer; files and visualizations belong to the chat.
  const results = sources.sources
    .filter((source) => !source.ref)
    .slice(0, CHAT_PREVIEW_LIMITS.results)
    .map((source) => ({
      title: source.title.slice(0, 500),
      kind: source.path ? ("file" as const) : ("visualization" as const),
      lastSeenAt: source.lastSeenAt,
    }));
  const data: z.infer<typeof ChatReadDataSchema> = {
    id: chat.shortId,
    title: chat.title,
    project: project ? { id: project.shortId, name: project.name } : null,
    place: chat.place?.title ?? null,
    lastUsedAt: chat.lastUsedAt,
    latestAnswer: latest ? cut(latest, CHAT_PREVIEW_LIMITS.answerChars) : null,
    results,
  };
  return ok({
    data,
    view: chatReaderView(data, { locale: context.locale, timeZone }),
    summary: t.read({ title: chat.title }),
    refs: [{ type: "assistant.chat", id: chat.shortId, title: chat.title.slice(0, 500) }],
    links: [{ rel: "open" as const, href: `/app/assistant?conversation=${encodeURIComponent(chat.shortId)}` }],
  });
};

/** A chat preview as the search shows it: where it belongs, Gustav's latest answer, and what the chat delivered. */
export const chatReaderView = (data: z.infer<typeof ChatReadDataSchema>, options: { locale?: string; timeZone: string }): BlockView => {
  const { t } = messages.resolve(options.locale ? [options.locale] : []);
  return {
    version: 1,
    blocks: [
      {
        kind: "Detail",
        title: t.chat,
        items: [
          ...(data.project ? [{ label: t.project, value: data.project.name.slice(0, 500) }] : []),
          ...(data.place ? [{ label: t.place, value: data.place.slice(0, 500) }] : []),
          // Numeric like the search's own dates ("27.11.2026, 16:40").
          {
            label: t.lastUsed,
            value: `${dates.formatDate(data.lastUsedAt, { ...options, style: "numeric" })}, ${dates.formatTime(data.lastUsedAt, options)}`,
          },
        ],
      },
      ...(data.latestAnswer
        ? [
            {
              kind: "Section" as const,
              title: t.latestAnswer,
              children: [{ kind: "Text" as const, format: "markdown" as const, text: data.latestAnswer }],
            },
          ]
        : []),
      ...(data.results.length
        ? [
            {
              kind: "Table" as const,
              title: t.results,
              columns: [
                { path: ["title"], label: t.what },
                { path: ["kind"], label: t.kind },
                { path: ["lastSeenAt"], label: t.lastUsed, type: "date" as const },
              ],
              rows: data.results.map((result) => ({
                title: result.title,
                kind: result.kind === "file" ? t.file : t.visualization,
                lastSeenAt: result.lastSeenAt,
              })),
            },
          ]
        : []),
    ],
  };
};
