import { AI_SHORT_ID_PATTERN, readAgentProfile } from "@k2b/cloud/ai";
import { AvatarConfigSchema, type CapabilityExecutionContext, CloudResourceReaderViewSchema } from "@k2b/cloud/contracts";
import { err, fail, ok } from "@k2b/stdlib";
import { z } from "zod";

const input = z.object({ id: z.string().regex(AI_SHORT_ID_PATTERN).describe("Agent ID from a core.agent ref.") }).strict();

const data = z
  .object({
    view: CloudResourceReaderViewSchema,
    id: z.string(),
    name: z.string(),
    description: z.string().describe("What the agent is for. Empty when nobody wrote it."),
    kind: z
      .enum(["personal", "team", "private_chats"])
      .describe("personal: the agent of one person. team: its people share its chats. private_chats: each person has their own chat."),
    avatar: AvatarConfigSchema.nullable().describe("The picture that somebody built for the agent, or null without one."),
  })
  .strict();

/** The type `core.agent`. Nothing starts an agent or writes to it through this type. */
export const agentTypes = {
  agent: {
    title: "Agent",
    description: "An agent that a person or a team works with.",
    icon: "ti ti-robot",
    reader: "agent.read",
  },
} as const;

export const agentQueries = {
  "agent.read": {
    title: "Read an agent",
    description:
      "Read name, description, kind and picture of one agent from a core.agent ref, and whether the caller may use or manage it. Never returns its settings, people or places.",
    input,
    data,
    openWorld: false,
    async run({ id }: z.infer<typeof input>, { authority, origin }: CapabilityExecutionContext) {
      const agent = authority ? await readAgentProfile(id, { authority, origin }) : null;
      if (!agent) return fail(err.notFound("Agent"));
      return ok({
        data: {
          view: { title: agent.name, permission: agent.level === "manage" ? ("admin" as const) : ("read" as const) },
          id: agent.id,
          name: agent.name,
          description: agent.summary,
          kind: agent.kind,
          avatar: agent.avatar,
        },
        refs: [{ type: "core.agent", id: agent.id }],
      });
    },
  },
};
