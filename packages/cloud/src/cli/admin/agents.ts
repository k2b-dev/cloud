/** `cld admin agents` — the way back to a shared agent that nobody manages any more. */
import { z } from "zod";
import { type UnmanagedAgent, UnmanagedAgentSchema } from "../../contracts/admin-agents";
import { resolveAccessPrincipal } from "../access";
import { arg, type CloudCliContext, cliText, command, confirmFlag, flag, printStructured } from "../index";
import { apiGet, apiJson } from "./shared";

const agentsRoot = "/api/admin/core/agents";
const unmanagedList = z.object({ items: z.array(UnmanagedAgentSchema) });

const kindWord = (ctx: CloudCliContext, kind: UnmanagedAgent["kind"]) =>
  cliText(ctx, { team: { en: "team", de: "Team" }, private_chats: { en: "private chats", de: "private Chats" } }[kind]);

export const agentCommands = [
  command("agents list", {
    summary: "List the shared agents that nobody who can sign in manages, neither directly nor through a group",
    flags: { unmanaged: flag.boolean({ description: "Only agents that nobody manages. There is no other list, so it is required" }) },
    async run({ ctx, flags }) {
      if (!flags.unmanaged)
        throw new Error(
          cliText(ctx, {
            en: "Pass --unmanaged. An administrator sees only the agents that nobody manages.",
            de: "Gib --unmanaged an. Die Administration sieht nur Agenten, die niemand verwaltet.",
          }),
        );
      const found = unmanagedList.parse(await apiGet(ctx, `${agentsRoot}/unmanaged`));
      if (printStructured(ctx, found)) return;
      ctx.table(found.items, [
        { key: "name", label: "Name" },
        { key: "id", label: "ID" },
        { key: "kind", label: cliText(ctx, { en: "Kind", de: "Art" }), value: (row) => kindWord(ctx, row.kind) },
      ]);
    },
  }),
  command("agents add-manager", {
    summary: "Let one person manage a shared agent that nobody manages; the audit log keeps who did it",
    args: { agent: arg.required({ valueLabel: "agent-id" }) },
    flags: {
      user: flag.string({ required: true, description: "This person gets “Manage”: id, uid, email, or exact display name" }),
      yes: confirmFlag("Let this person manage the agent"),
    },
    async run({ ctx, args, flags }) {
      if (!flags.yes)
        throw new Error(
          cliText(ctx, {
            en: "Letting somebody manage an agent requires --yes.",
            de: "Jemanden zum Verwalten eines Agenten einzutragen erfordert --yes.",
          }),
        );
      const person = await resolveAccessPrincipal(ctx, { user: flags.user });
      if (person.type !== "user") throw new Error("Expected a person.");
      const agent = UnmanagedAgentSchema.parse(
        await apiJson(ctx, "POST", `${agentsRoot}/${encodeURIComponent(args.agent)}/managers`, { userId: person.userId }),
      );
      if (!printStructured(ctx, { agent, userId: person.userId }))
        ctx.print(
          cliText(ctx, {
            en: `"${flags.user}" manages the agent "${agent.name}" (${agent.id}) now.`,
            de: `„${flags.user}“ verwaltet jetzt den Agenten „${agent.name}“ (${agent.id}).`,
          }),
        );
    },
  }),
];
