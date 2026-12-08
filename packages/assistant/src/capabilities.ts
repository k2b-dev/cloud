import { defineCapabilities, UniversalSearchDataSchema, UniversalSearchInputSchema } from "@k2b/cloud/contracts";
import { coreSettings } from "@k2b/cloud/services";
import { dates } from "@k2b/stdlib";
import { chatAttachmentReadQuery } from "./chat-code/attachment-stream";
import { ChatReadDataSchema, ChatReadInputSchema, readAssistantChat } from "./chat-reader";
import { ChatComposeInputSchema } from "./commands";
import { searchAssistant, searchAssistantProjects } from "./search";
export const assistantCapabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    project: { title: "Project", description: "An accessible Assistant project with shared context and chats.", icon: "ti ti-folders" },
    chat: {
      title: "Chat",
      description: "An Assistant conversation owned by the current user.",
      icon: "ti ti-messages",
      reader: "chat.read",
    },
    message: { title: "Chat message", description: "A message in an accessible Assistant chat.", icon: "ti ti-message" },
  },
  queries: {
    "chat.file.read.v1": chatAttachmentReadQuery,
    "chat.read": {
      title: "Read chat",
      description:
        "Read one of your own assistant.chat refs returned by chat.search: its project, last use, Gustav's latest answer and the files and visualizations it delivered. Use chat.search with an assistant.chat scope to find older messages.",
      input: ChatReadInputSchema,
      data: ChatReadDataSchema,
      openWorld: false,
      run: async (input, context) => {
        const { aiConversations, aiProjects } = await import("@k2b/cloud/ai");
        // A capability carries no reader zone: the installation's (`app.timezone`), as in Mail's and Files' previews.
        const timeZone = dates.normalizeTimeZone((await coreSettings.get<string>("app.timezone"))?.trim(), "Europe/Berlin");
        return readAssistantChat(input, context, aiConversations, aiProjects, timeZone);
      },
    },
    "project.search": {
      title: "Search projects",
      description: "Find accessible Assistant projects by name or description. Returns projects, not their chats.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [
          {
            tag: "assistant-project",
            title: "Assistant projects",
            description: "Find accessible Assistant projects.",
            aliases: ["assistant-projects"],
          },
        ],
      },
      run: async (input, context) => {
        const { aiProjects } = await import("@k2b/cloud/ai");
        return searchAssistantProjects(input, context, aiProjects);
      },
    },
    "place.search": {
      title: "At places",
      description: "Find your private place chats by title or message content.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [
          { tag: "assistant-place", title: "At places", description: "Search your Assistant chats at places.", aliases: ["places"] },
          { tag: "chat", title: "Chats", description: "Search Assistant chat titles and messages.", aliases: ["chats", "assistant"] },
        ],
        scopeTypes: ["project"],
      },
      run: async (input, context) => {
        const { aiConversations, aiProjects } = await import("@k2b/cloud/ai");
        return searchAssistant(input, context, aiConversations, aiProjects, true);
      },
    },
    "chat.search": {
      title: "Search chats",
      description: "Find your Assistant chats by title or message content. With an assistant.chat scope, find messages in that chat.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "chat", title: "Chats", description: "Search Assistant chat titles and messages.", aliases: ["chats", "assistant"] }],
        scopeTypes: ["chat", "project"],
      },
      run: async (input, context) => {
        const { aiConversations, aiProjects } = await import("@k2b/cloud/ai");
        return searchAssistant(input, context, aiConversations, aiProjects);
      },
    },
  },
  commands: {
    "chat.compose": {
      title: "New chat",
      description: "Start a conversation with the Assistant.",
      icon: "ti ti-sparkles",
      input: ChatComposeInputSchema,
      path: "/app/assistant",
    },
  },
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        types: {
          project: { title: "Projekt", description: "Ein zugängliches Assistenten-Projekt mit gemeinsamem Kontext und Chats." },
          chat: { title: "Chat", description: "Eine Unterhaltung mit dem Assistenten, die dir gehört." },
          message: { title: "Chat-Nachricht", description: "Eine Nachricht in einem zugänglichen Assistenten-Chat." },
        },
        queries: {
          "chat.read": {
            title: "Chat lesen",
            description:
              "Einen eigenen assistant.chat aus chat.search lesen: Projekt, letzte Nutzung, Gustavs letzte Antwort und die Dateien und Darstellungen, die der Chat geliefert hat. Ältere Nachrichten findet chat.search mit einem assistant.chat-Bereich.",
          },
          "chat.file.read.v1": {
            title: "Chat-Anhang lesen",
            description:
              "Eine Datei aus deinem Gustav-Chat einmalig innerhalb von zehn Minuten übertragen. Chat- und Projektzugriff werden bei der Übertragung erneut geprüft.",
          },
          "project.search": {
            title: "Projekte durchsuchen",
            description: "Zugängliche Assistenten-Projekte nach Name oder Beschreibung finden. Liefert Projekte, nicht deren Chats.",
            searchTags: { "assistant-project": { title: "Assistenten-Projekte", description: "Zugängliche Assistenten-Projekte finden." } },
          },
          "place.search": {
            title: "An Orten",
            description: "Eigene private Ort-Chats anhand von Titel und Nachrichteninhalt finden.",
            searchTags: {
              "assistant-place": { title: "An Orten", description: "Eigene Assistenten-Chats an Orten durchsuchen." },
              chat: { title: "Chats", description: "Titel und Nachrichten in Assistenten-Chats durchsuchen." },
            },
          },
          "chat.search": {
            title: "Chats durchsuchen",
            description:
              "Eigene Assistenten-Chats anhand von Titel und Nachrichteninhalt finden. Im Chat-Kontext werden dessen Nachrichten durchsucht.",
            searchTags: { chat: { title: "Chats", description: "Titel und Nachrichten in Assistenten-Chats durchsuchen." } },
          },
        },
        commands: { "chat.compose": { title: "Neuer Chat", description: "Eine Unterhaltung mit dem Assistenten beginnen." } },
      },
    },
  },
});
