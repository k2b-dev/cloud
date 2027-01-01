import type { AiAnswerStyle, AiMemoryView, AiUserPrefsView } from "@k2b/cloud/ai";
import { arg, command, confirmFlag, flag, readCliInput } from "@k2b/cloud/cli";
import { jsonRequest, printRows, printValue, queryString, readApi, requireConfirmation } from "./shared";

/**
 * The answer styles the server takes (`AI_ANSWER_STYLES`). The CLI imports types only from `@k2b/cloud/ai`: a value
 * from its index pulls server modules with dynamic imports into the CLI, which must bundle into one file.
 */
const ANSWER_STYLES = ["short", "balanced", "detailed"] as const satisfies readonly AiAnswerStyle[];

type PersonalizationSettings = Pick<AiUserPrefsView, "agent" | "memoryEnabled" | "memoryLearningEnabled" | "about">;

const settingsView = (prefs: AiUserPrefsView): PersonalizationSettings => ({
  agent: prefs.agent,
  memoryEnabled: prefs.memoryEnabled,
  memoryLearningEnabled: prefs.memoryLearningEnabled,
  about: prefs.about,
});

/** One table line per value: a role written over several lines prints on one. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim() || "-";

const printSettings = (ctx: Parameters<typeof printValue>[0], prefs: AiUserPrefsView): void => {
  const settings = settingsView(prefs);
  printValue(
    ctx,
    settings,
    [
      `Agent\t${settings.agent ? `${oneLine(settings.agent.name)} (${settings.agent.id})` : "-"}`,
      `Personalization\t${settings.memoryEnabled ? "on" : "off"}`,
      `Learning\t${settings.memoryLearningEnabled ? "on" : "off"}`,
      `Name\t${oneLine(settings.about.name)}`,
      `Role\t${oneLine(settings.about.role)}`,
      `Answer style\t${settings.about.answerStyle ?? "none"}`,
    ].join("\n"),
  );
};

const memoryPath = (memoryId: string): string => `/memories/${encodeURIComponent(memoryId)}`;

export const assistantPersonalizationCommands = [
  command("personalization list", {
    summary: "List or search what your default agent knows about you",
    flags: {
      search: flag.string({ aliases: ["q"], description: "Search memory content" }),
      limit: flag.int({ default: 20, min: 1, max: 50 }),
    },
    async run({ ctx, flags }) {
      const memories = await readApi<AiMemoryView[]>(ctx, `/memories${queryString({ q: flags.search, limit: flags.limit })}`);
      printRows(
        ctx,
        memories,
        memories.map((memory) => ({
          id: memory.shortId,
          kind: memory.kind,
          priority: memory.priority,
          source: memory.source,
          updated: memory.updatedAt,
          agent: memory.agent.name,
          content: memory.content,
        })),
        [{ key: "id" }, { key: "kind" }, { key: "priority" }, { key: "source" }, { key: "updated" }, { key: "agent" }, { key: "content" }],
      );
    },
  }),
  command("personalization add", {
    summary: "Add a pinned personal fact or preference",
    args: { kind: arg.required({ valueLabel: "fact-or-preference" }) },
    flags: { content: flag.input({ required: true, description: "Content text or --content-file" }) },
    async run({ ctx, args, flags }) {
      if (args.kind !== "fact" && args.kind !== "preference") throw new Error('Kind must be "fact" or "preference".');
      const content = await readCliInput(flags.content, { label: "personalization content", required: true, trimFinalNewline: true });
      const memory = await readApi<AiMemoryView>(ctx, "/memories", jsonRequest("POST", { kind: args.kind, content }));
      printValue(ctx, memory, `${memory.shortId}\t${memory.content}\t${oneLine(memory.agent.name)}`);
    },
  }),
  command("personalization update", {
    summary: "Update a personal fact or preference",
    args: { memory: arg.required({ valueLabel: "memory-id" }) },
    flags: {
      kind: flag.enum(["fact", "preference"] as const),
      content: flag.input({ description: "Content text or --content-file" }),
    },
    async run({ ctx, args, flags }) {
      const content = await readCliInput(flags.content, { label: "personalization content", trimFinalNewline: true });
      const changes = { ...(flags.kind ? { kind: flags.kind } : {}), ...(content !== undefined ? { content } : {}) };
      if (!Object.keys(changes).length) throw new Error("Supply --kind or --content.");
      const memory = await readApi<AiMemoryView>(ctx, memoryPath(args.memory), jsonRequest("PATCH", changes));
      printValue(ctx, memory, `Updated ${memory.shortId}.`);
    },
  }),
  ...(["pin", "unpin"] as const).map((action) =>
    command(`personalization ${action}`, {
      summary: `${action === "pin" ? "Pin" : "Unpin"} a personalization entry`,
      args: { memory: arg.required({ valueLabel: "memory-id" }) },
      async run({ ctx, args }) {
        const memory = await readApi<AiMemoryView>(
          ctx,
          memoryPath(args.memory),
          jsonRequest("PATCH", { priority: action === "pin" ? "pinned" : "normal" }),
        );
        printValue(ctx, memory, `${action === "pin" ? "Pinned" : "Unpinned"} ${memory.shortId}.`);
      },
    }),
  ),
  command("personalization forget", {
    summary: "Forget a personalization entry",
    args: { memory: arg.required({ valueLabel: "memory-id" }) },
    flags: { yes: confirmFlag("Confirm forgetting this personalization entry") },
    async run({ ctx, args, flags }) {
      requireConfirmation(flags.yes, "Forgetting personalization");
      const result = await readApi<{ deleted: true }>(ctx, memoryPath(args.memory), { method: "DELETE" });
      printValue(ctx, result, `Forgot ${args.memory}.`);
    },
  }),
  command("personalization status", {
    summary: "Show personalization, learning, and what Assistant knows about you",
    async run({ ctx }) {
      printSettings(ctx, await readApi<AiUserPrefsView>(ctx, "/prefs"));
    },
  }),
  command("personalization configure", {
    summary: "Configure personalization, learning, and what Assistant knows about you",
    flags: {
      use: flag.enum(["on", "off"] as const, { description: "Use saved facts, preferences, and workflow defaults in Assistant chats" }),
      learning: flag.enum(["on", "off"] as const, { description: "Learn durable personalization from private chats" }),
      name: flag.string({ description: 'What Assistant calls you (at most 80 characters); "" clears it' }),
      role: flag.string({ description: 'What you do (at most 500 characters); "" clears it' }),
      "answer-style": flag.enum([...ANSWER_STYLES, "none"] as const, { description: "How Assistant answers you; none clears it" }),
    },
    async run({ ctx, flags }) {
      const style = flags["answer-style"];
      const about = {
        ...(flags.name !== undefined ? { name: flags.name } : {}),
        ...(flags.role !== undefined ? { role: flags.role } : {}),
        ...(style ? { answerStyle: style === "none" ? null : style } : {}),
      };
      const aboutChanged = Object.keys(about).length > 0;
      if (!flags.use && !flags.learning && !aboutChanged) throw new Error("Supply --use, --learning, --name, --role, or --answer-style.");
      const prefs = await readApi<AiUserPrefsView>(
        ctx,
        "/prefs",
        jsonRequest("PUT", {
          ...(flags.use ? { memoryEnabled: flags.use === "on" } : {}),
          ...(flags.learning ? { memoryLearningEnabled: flags.learning === "on" } : {}),
          ...(aboutChanged ? { about } : {}),
        }),
      );
      printSettings(ctx, prefs);
    },
  }),
] as const;
